import { CpuArch, getCpuSpec, isCpuAtLeast, hasCpuFeature } from './isaSpec.js';
import { Registers } from './registers.js';
import { Flags, computeParity } from './flags.js';
import { Memory } from './memory.js';
import { Decoder, DecodedModRM, RexPrefix, SegRegName } from './decoder.js';
import { IOPortManager } from './io.js';
import { Fpu } from './fpu.js';
import { executeSimd, type SimdExecHelpers } from './simd.js';
import { executeVex } from './avx.js';
import { VirtualFileSystem } from './vfs.js';
import { handleDosInt21, handleExtraBiosInt, type DosContext } from './dos.js';

export interface StepResult {
  halted: boolean;
  error?: string;
  ipBefore: number;
  ipAfter: number;
  ripBefore?: bigint;
  ripAfter?: bigint;
  consoleText?: string;
  waitingForInput?: boolean;
  intNumber?: number;
}

class CpuFaultError extends Error {
  constructor(public readonly faultCode: string, message: string) {
    super(message);
  }
}

function toSignedBigInt(val: bigint, bits: number): bigint {
  const mask = (1n << BigInt(bits)) - 1n;
  const signBit = 1n << BigInt(bits - 1);
  const u = val & mask;
  return (u & signBit) !== 0n ? (u - (mask + 1n)) : u;
}

export class Executor {
  private mem: Memory;
  private regs: Registers;
  private flags: Flags;
  readonly io: IOPortManager;
  readonly vfs: VirtualFileSystem = new VirtualFileSystem();
  private arch: CpuArch = '8086';
  private fpuCoprocessor: boolean = true;
  callDepth: number = 0;

  // Internal teletype cursor for Basic Mode (avoids dirtying BDA 0x0450/0x0451)
  private basicCursorCol: number = 0;
  private basicCursorRow: number = 0;

  constructor(mem: Memory, regs: Registers, flags: Flags, io?: IOPortManager, arch: CpuArch = '8086') {
    this.mem = mem;
    this.regs = regs;
    this.flags = flags;
    this.io = io || new IOPortManager();
    this.arch = arch;
    this.initMsrs();
  }

  private initMsrs(): void {
    this.regs.msrs.clear();
    this.regs.msrs.set(0x10, 0n); // IA32_TIME_STAMP_COUNTER
    this.regs.msrs.set(0xC0000080, this.arch === 'x86_64' ? 0x0501n : 0n); // IA32_EFER (SCE + LME + LMA)
    this.regs.msrs.set(0xC0000081, 0n); // IA32_STAR
    this.regs.msrs.set(0xC0000082, 0n); // IA32_LSTAR
    this.regs.msrs.set(0xC0000084, 0n); // IA32_FMASK
  }

  setArch(arch: CpuArch): void {
    this.arch = arch;
    this.initMsrs();
  }

  getArch(): CpuArch {
    return this.arch;
  }

  setFpuCoprocessor(enabled: boolean): void {
    this.fpuCoprocessor = enabled;
  }

  reset(): void {
    this.callDepth = 0;
    this.timerBaseMs = undefined;
    this.timerTicksDelivered = 0;
    this.basicCursorCol = 0;
    this.basicCursorRow = 0;
    this.vfs.reset();
    this.initMsrs();
  }

  // ---------------------------------------------------------------
  // 8253 PIT Channel 0 -> IRQ0 -> INT 08h (authentic IBM PC timing)
  // ---------------------------------------------------------------
  static readonly PIT_HZ = 1193182 / 65536;
  static readonly TICKS_PER_DAY = 0x1800B0;
  private timerBaseMs?: number;
  private timerTicksDelivered = 0;

  private nowMs(): number {
    return (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();
  }

  /**
   * Services a pending IRQ0. Returns true if control was transferred to a
   * user-installed handler (INT 08h or INT 1Ch hook) instead of the next instruction.
   */
  /** Gerçek modda kesmeye giriş: FLAGS, CS, IP yığına; IF=TF=0; CS:IP ← IVT[n]. */
  private enterInterrupt(n: number, returnIp: bigint): void {
    const spec = getCpuSpec(this.arch);
    const bits: 16 | 32 = spec.wordBits === 32 ? 32 : 16;
    const vecIp = this.mem.readWord(0, n * 4, false);
    const vecCs = this.mem.readWord(0, n * 4 + 2, false);
    this.pushN(BigInt(bits === 32 ? this.flags.toDword(this.arch) : this.flags.toWord(this.arch)), bits);
    this.flags.if = false;
    this.flags.tf = false;
    this.pushN(BigInt(this.regs.cs), bits);
    this.pushN(returnIp, bits);
    this.regs.cs = vecCs;
    this.setIp(BigInt(vecIp));
  }

  /** IVT[n] kullanıcı rutinine mi bakıyor (ROM BIOS F000 değil, boş değil)? */
  private isUserVector(n: number): boolean {
    if (this.mem.getMode() !== 'pc') return false;
    const ip = this.mem.readWord(0, n * 4, false);
    const cs = this.mem.readWord(0, n * 4 + 2, false);
    if (this.mem.getCellType(n * 4) === 'code') return false;
    return cs !== 0xF000 && (cs !== 0 || ip !== 0);
  }

  /** Donanım kesmeleri (8259A): IRQ0 zamanlayıcı, IRQ1 klavye. */
  private serviceHardwareIrqs(): boolean {
    if (this.serviceTimerIrq()) return true;
    return this.serviceKeyboardIrq();
  }

  /** IRQ1: kullanıcının INT 09h rutini varsa bekleyen tuş olayını teslim eder. */
  private serviceKeyboardIrq(): boolean {
    if (!this.io.hasPendingKeyIrq()) return false;
    if (this.mem.getMode() !== 'pc' || getCpuSpec(this.arch).wordBits > 32) return false;
    if (!this.isUserVector(0x09)) {
      // Program vektörü geri yükledi: kalan olayları ROM BIOS işler
      while (this.io.hasPendingKeyIrq()) {
        this.io.takePendingKeyIrq();
        this.io.biosKeyboardService();
      }
      return false;
    }
    if (!this.flags.if || !this.io.canDeliverIrq(1)) return false;
    this.io.takePendingKeyIrq();
    this.io.beginIrq(1);
    this.enterInterrupt(0x09, this.getIp());
    return true;
  }

  private serviceTimerIrq(): boolean {
    if (this.mem.getMode() !== 'pc') return false;
    if (this.arch === 'x86_64') return false;

    const now = this.nowMs();
    if (this.timerBaseMs === undefined) {
      this.timerBaseMs = now;
      this.timerTicksDelivered = 0;
      const d = new Date();
      const secs = d.getHours() * 3600 + d.getMinutes() * 60 + d.getSeconds() + d.getMilliseconds() / 1000;
      const t = Math.floor(secs * Executor.PIT_HZ) % Executor.TICKS_PER_DAY;
      this.mem.writeWord(0, 0x046C, t & 0xFFFF, false);
      this.mem.writeWord(0, 0x046E, (t >>> 16) & 0xFFFF, false);
      return false;
    }
    const due = Math.floor((now - this.timerBaseMs) * Executor.PIT_HZ / 1000);
    if (due <= this.timerTicksDelivered) return false;
    if (!this.flags.if || !this.io.canDeliverIrq(0)) return false;
    this.timerTicksDelivered = due;

    const vecIp = (n: number) => this.mem.readWord(0, n * 4, false);
    const vecCs = (n: number) => this.mem.readWord(0, n * 4 + 2, false);
    const isUserVec = (n: number) => vecCs(n) !== 0xF000 && (vecCs(n) !== 0 || vecIp(n) !== 0);
    const enter = (n: number) => {
      this.push(this.flags.toWord(this.arch));
      this.flags.if = false;
      this.flags.tf = false;
      this.push(this.regs.cs);
      this.push(this.regs.ip);
      this.regs.cs = vecCs(n);
      this.regs.ip = vecIp(n);
    };

    if (isUserVec(0x08)) { enter(0x08); return true; }

    let t = (this.mem.readWord(0, 0x046C, false) | (this.mem.readWord(0, 0x046E, false) << 16)) >>> 0;
    t++;
    if (t >= Executor.TICKS_PER_DAY) {
      t = 0;
      this.mem.writeByte(0, 0x0470, 1, false);
    }
    this.mem.writeWord(0, 0x046C, t & 0xFFFF, false);
    this.mem.writeWord(0, 0x046E, (t >>> 16) & 0xFFFF, false);

    if (isUserVec(0x1C)) { enter(0x1C); return true; }
    return false;
  }

  private getIp(): bigint {
    const wb = getCpuSpec(this.arch).wordBits;
    if (wb === 64) return this.regs.rip;
    if (wb === 32) return BigInt(this.regs.eip);
    return BigInt(this.regs.ip);
  }

  private setIp(ip: bigint): void {
    const wb = getCpuSpec(this.arch).wordBits;
    if (wb === 64) {
      this.regs.rip = BigInt.asUintN(64, ip);
    } else if (wb === 32) {
      this.regs.rip = ip & 0xFFFFFFFFn;
    } else {
      this.regs.ip = Number(ip & 0xFFFFn);
    }
  }

  private maskIp(ip: bigint): bigint {
    const wb = getCpuSpec(this.arch).wordBits;
    if (wb === 64) return BigInt.asUintN(64, ip);
    if (wb === 32) return ip & 0xFFFFFFFFn;
    return ip & 0xFFFFn;
  }

  private formatLoc(csVal: number, ipVal: bigint): string {
    const wb = getCpuSpec(this.arch).wordBits;
    if (wb === 64) {
      return `0x${BigInt.asUintN(64, ipVal).toString(16).toUpperCase().padStart(16, '0')}`;
    }
    if (wb === 32) {
      return `${csVal.toString(16).toUpperCase().padStart(4, '0')}:${Number(ipVal & 0xFFFFFFFFn).toString(16).toUpperCase().padStart(8, '0')}`;
    }
    return `${csVal.toString(16).toUpperCase().padStart(4, '0')}:${Number(ipVal & 0xFFFFn).toString(16).toUpperCase().padStart(4, '0')}`;
  }

  private toLinear(segName: SegRegName, offset64: bigint, accessBytes: number = 1): bigint {
    const spec = getCpuSpec(this.arch);
    if (this.arch === 'x86_64') {
      if (spec.quirks.canonicalCheck64) {
        if (!this.mem.isCanonical64(offset64) || (accessBytes > 1 && !this.mem.isCanonical64(BigInt.asUintN(64, offset64 + BigInt(accessBytes - 1))))) {
          throw new CpuFaultError('#GP(0)', `Non-canonical 64-bit address 0x${BigInt.asUintN(64, offset64).toString(16).toUpperCase()}`);
        }
      }
      const segBase = (segName === 'FS' || segName === 'GS') ? (BigInt(this.regs.getByName(segName)) << 4n) : 0n;
      return (segBase + offset64) & 0xFFFFFFFFFFFFn;
    }
    if (spec.wordBits === 32) {
      const segVal = this.regs.getByName(segName);
      const o = offset64 & 0xFFFFFFFFn;
      if (segVal === 0) return o;
      return ((BigInt(segVal) << 4n) + o) & 0xFFFFFFFFn;
    }
    const segVal = this.regs.getByName(segName);
    return BigInt(this.mem.toPhys(segVal, Number(offset64 & 0xFFFFn)));
  }

  private readMemN(segName: SegRegName, offset64: bigint, bits: 8 | 16 | 32 | 64, track: boolean = true): bigint {
    const spec = getCpuSpec(this.arch);
    if (spec.wordBits === 16) {
      const segVal = this.regs.getByName(segName);
      const off16 = Number(offset64 & 0xFFFFn);
      if (bits === 8) return BigInt(this.mem.readByte(segVal, off16, track));
      if (bits === 16) return BigInt(this.mem.readWord(segVal, off16, track));
      if (bits === 32) return BigInt(this.mem.readDword(segVal, off16, track) >>> 0);
      return this.mem.readQword(segVal, off16, track);
    }
    const lin = this.toLinear(segName, offset64, bits / 8);
    if (bits === 8) return BigInt(this.mem.readByteLinear(lin, track));
    if (bits === 16) return BigInt(this.mem.readWordLinear(lin, track));
    if (bits === 32) return BigInt(this.mem.readDwordLinear(lin, track) >>> 0);
    return this.mem.readQwordLinear(lin, track);
  }

  private writeMemN(segName: SegRegName, offset64: bigint, bits: 8 | 16 | 32 | 64, val: bigint, track: boolean = true): void {
    const spec = getCpuSpec(this.arch);
    if (spec.wordBits === 16) {
      const segVal = this.regs.getByName(segName);
      const off16 = Number(offset64 & 0xFFFFn);
      if (bits === 8) { this.mem.writeByte(segVal, off16, Number(val & 0xFFn), track); return; }
      if (bits === 16) { this.mem.writeWord(segVal, off16, Number(val & 0xFFFFn), track); return; }
      if (bits === 32) { this.mem.writeDword(segVal, off16, Number(val & 0xFFFFFFFFn), track); return; }
      this.mem.writeQword(segVal, off16, BigInt.asUintN(64, val), track);
      return;
    }
    const lin = this.toLinear(segName, offset64, bits / 8);
    if (bits === 8) { this.mem.writeByteLinear(lin, Number(val & 0xFFn), track); return; }
    if (bits === 16) { this.mem.writeWordLinear(lin, Number(val & 0xFFFFn), track); return; }
    if (bits === 32) { this.mem.writeDwordLinear(lin, Number(val & 0xFFFFFFFFn), track); return; }
    this.mem.writeQwordLinear(lin, BigInt.asUintN(64, val), track);
  }

  /** Bellek işleneninden n bayt okur (FPU/SIMD için; Step Back bellek kaydı korunur). */
  readOperandBytes(m: DecodedModRM, n: number, extra = 0): number[] {
    const out: number[] = [];
    const base = m.offset64 ?? BigInt(m.offset);
    for (let i = 0; i < n; i++) {
      out.push(Number(this.readMemN(m.baseSegment, base + BigInt(i + extra), 8, true)));
    }
    return out;
  }

  writeOperandBytes(m: DecodedModRM, bytes: number[], extra = 0): void {
    const base = m.offset64 ?? BigInt(m.offset);
    for (let i = 0; i < bytes.length; i++) {
      this.writeMemN(m.baseSegment, base + BigInt(i + extra), 8, BigInt(bytes[i] & 0xFF), true);
    }
  }

  private makeFpu(env16: boolean): Fpu {
    return new Fpu({
      regs: this.regs,
      flags: this.flags,
      env16,
      readBytes: (m, n, extra) => this.readOperandBytes(m, n, extra),
      writeBytes: (m, b, extra) => this.writeOperandBytes(m, b, extra),
      setAx: (v) => { this.regs.ax = v & 0xFFFF; },
    });
  }

  // Backward-compatible 8/16-bit helpers
  readRM8(modrm: DecodedModRM, hasRex: boolean = false): number {
    if (modrm.isReg) {
      return this.regs.getReg8ByIndex(modrm.rm, hasRex);
    }
    return Number(this.readMemN(modrm.baseSegment, modrm.offset64 ?? BigInt(modrm.offset), 8, true));
  }

  writeRM8(modrm: DecodedModRM, val: number, hasRex: boolean = false): void {
    if (modrm.isReg) {
      this.regs.setReg8ByIndex(modrm.rm, val, hasRex);
    } else {
      this.writeMemN(modrm.baseSegment, modrm.offset64 ?? BigInt(modrm.offset), 8, BigInt(val & 0xFF), true);
    }
  }

  readRM16(modrm: DecodedModRM): number {
    if (modrm.isReg) {
      return this.regs.getReg16ByIndex(modrm.rm);
    }
    return Number(this.readMemN(modrm.baseSegment, modrm.offset64 ?? BigInt(modrm.offset), 16, true));
  }

  writeRM16(modrm: DecodedModRM, val: number): void {
    if (modrm.isReg) {
      this.regs.setReg16ByIndex(modrm.rm, val);
    } else {
      this.writeMemN(modrm.baseSegment, modrm.offset64 ?? BigInt(modrm.offset), 16, BigInt(val & 0xFFFF), true);
    }
  }

  private readReg(idx: number, bits: 8 | 16 | 32 | 64, hasRex: boolean): bigint {
    if (bits === 8) return BigInt(this.regs.getReg8ByIndex(idx, hasRex));
    if (bits === 16) return BigInt(this.regs.getReg16ByIndex(idx));
    if (bits === 32) return BigInt(this.regs.getReg32ByIndex(idx) >>> 0);
    return this.regs.getReg64ByIndex(idx);
  }

  private writeReg(idx: number, bits: 8 | 16 | 32 | 64, val: bigint, hasRex: boolean): void {
    if (bits === 8) { this.regs.setReg8ByIndex(idx, Number(val & 0xFFn), hasRex); return; }
    if (bits === 16) { this.regs.setReg16ByIndex(idx, Number(val & 0xFFFFn)); return; }
    if (bits === 32) { this.regs.setReg32ByIndex(idx, Number(val & 0xFFFFFFFFn), this.arch); return; }
    this.regs.setReg64ByIndex(idx, BigInt.asUintN(64, val));
  }

  private readRM(m: DecodedModRM, bits: 8 | 16 | 32 | 64, hasRex: boolean): bigint {
    if (m.isReg) return this.readReg(m.rm, bits, hasRex);
    return this.readMemN(m.baseSegment, m.offset64 ?? BigInt(m.offset), bits, true);
  }

  private writeRM(m: DecodedModRM, bits: 8 | 16 | 32 | 64, val: bigint, hasRex: boolean): void {
    if (m.isReg) {
      this.writeReg(m.rm, bits, val, hasRex);
    } else {
      this.writeMemN(m.baseSegment, m.offset64 ?? BigInt(m.offset), bits, val, true);
    }
  }

  // Backward-compatible 16-bit stack helpers
  push(val16: number): void {
    this.pushN(BigInt(val16 & 0xFFFF), 16);
  }

  pop(): number {
    return Number(this.popN(16));
  }

  private pushN(val: bigint, bits: 16 | 32 | 64): void {
    const wb = getCpuSpec(this.arch).wordBits;
    const step = BigInt(bits / 8);
    if (wb === 64) {
      this.regs.rsp = BigInt.asUintN(64, this.regs.rsp - step);
      this.writeMemN('SS', this.regs.rsp, bits, val, true);
    } else if (wb === 32) {
      const nextEsp = (BigInt(this.regs.esp) - step) & 0xFFFFFFFFn;
      this.regs.gprs[4] = (this.regs.gprs[4] & ~0xFFFFFFFFn) | nextEsp;
      this.writeMemN('SS', nextEsp, bits, val, true);
    } else {
      this.regs.sp = (this.regs.sp - Number(step)) & 0xFFFF;
      this.writeMemN('SS', BigInt(this.regs.sp), bits, val, true);
    }
  }

  private popN(bits: 16 | 32 | 64): bigint {
    const wb = getCpuSpec(this.arch).wordBits;
    const step = BigInt(bits / 8);
    if (wb === 64) {
      const spVal = this.regs.rsp;
      const val = this.readMemN('SS', spVal, bits, true);
      this.regs.rsp = BigInt.asUintN(64, spVal + step);
      return val;
    } else if (wb === 32) {
      const spVal = BigInt(this.regs.esp);
      const val = this.readMemN('SS', spVal, bits, true);
      const nextEsp = (spVal + step) & 0xFFFFFFFFn;
      this.regs.gprs[4] = (this.regs.gprs[4] & ~0xFFFFFFFFn) | nextEsp;
      return val;
    } else {
      const spVal = this.regs.sp;
      const val = this.readMemN('SS', BigInt(spVal), bits, true);
      this.regs.sp = (spVal + Number(step)) & 0xFFFF;
      return val;
    }
  }

  /**
   * Authentic 8086 Divide Error (INT 00h) handling (extended for 32/64-bit).
   */
  private triggerDivideError(cs: number, initialIp: number | bigint, currIp: number | bigint): StepResult {
    const init64 = typeof initialIp === 'bigint' ? initialIp : BigInt(initialIp);
    const curr64 = typeof currIp === 'bigint' ? currIp : BigInt(currIp);

    const off = this.mem.readWord(0, 0x00, false);
    const seg = this.mem.readWord(0, 0x02, false);

    const isCodeAt0 = this.mem.getCellType(0) === 'code';
    const isCustom = !isCodeAt0 && (seg !== 0xF000 || off !== 0x1060) && (seg !== 0 || off !== 0);

    if (isCustom && getCpuSpec(this.arch).wordBits === 16) {
      this.push(this.flags.toWord(this.arch));
      this.flags.if = false;
      this.flags.tf = false;
      this.push(this.regs.cs);
      this.push(Number(curr64 & 0xFFFFn));
      this.regs.cs = seg;
      this.regs.ip = off;
      return {
        halted: false,
        ipBefore: Number(init64 & 0xFFFFFFFFn),
        ipAfter: off,
        ripBefore: init64,
        ripAfter: BigInt(off),
        intNumber: 0x00,
        consoleText: `[INT 00h Divide Error -> ${seg.toString(16).padStart(4, '0')}:${off.toString(16).padStart(4, '0')}]`
      };
    }

    this.setIp(init64);
    const csStr = cs.toString(16).padStart(4, '0');
    const ipStr = getCpuSpec(this.arch).wordBits === 16
      ? Number(init64 & 0xFFFFn).toString(16).padStart(4, '0')
      : Number(init64 & 0xFFFFFFFFn).toString(16).padStart(8, '0');
    return {
      halted: true,
      error: `Divide Error (INT 00h) at ${csStr}:${ipStr} - Division by zero or divide overflow`,
      intNumber: 0x00,
      ipBefore: Number(init64 & 0xFFFFFFFFn),
      ipAfter: Number(init64 & 0xFFFFFFFFn),
      ripBefore: init64,
      ripAfter: init64,
    };
  }

  private triggerInvalidOpcode(cs: number, initialIp: bigint, detail: string): StepResult {
    const spec = getCpuSpec(this.arch);
    if (spec.quirks.udFaultOnInvalidOp && spec.wordBits <= 32) {
      const vecOff = this.mem.readWord(0, 0x06 * 4, false);
      const vecSeg = this.mem.readWord(0, 0x06 * 4 + 2, false);
      const isCodeAtVec = this.mem.getCellType(0x18) === 'code';
      const isCustom = !isCodeAtVec && vecSeg !== 0xF000 && (vecSeg !== 0 || vecOff !== 0);
      if (isCustom) {
        const pushBits: 16 | 32 = spec.wordBits === 32 ? 32 : 16;
        this.pushN(BigInt(pushBits === 32 ? this.flags.toDword(this.arch) : this.flags.toWord(this.arch)), pushBits);
        this.flags.if = false;
        this.flags.tf = false;
        this.pushN(BigInt(this.regs.cs), pushBits);
        this.pushN(initialIp, pushBits);
        this.regs.cs = vecSeg;
        this.setIp(BigInt(vecOff));
        return {
          halted: false,
          ipBefore: Number(initialIp & 0xFFFFFFFFn),
          ipAfter: vecOff,
          ripBefore: initialIp,
          ripAfter: BigInt(vecOff),
          intNumber: 0x06,
          consoleText: `[INT 06h #UD -> ${vecSeg.toString(16).padStart(4, '0')}:${vecOff.toString(16).padStart(4, '0')}]`
        };
      }
    }
    this.setIp(initialIp);
    return {
      halted: true,
      error: detail,
      intNumber: 0x06,
      ipBefore: Number(initialIp & 0xFFFFFFFFn),
      ipAfter: Number(initialIp & 0xFFFFFFFFn),
      ripBefore: initialIp,
      ripAfter: initialIp,
    };
  }

  private triggerBoundException(cs: number, initialIp: bigint, currIp: bigint): StepResult {
    const vecOff = this.mem.readWord(0, 0x05 * 4, false);
    const vecSeg = this.mem.readWord(0, 0x05 * 4 + 2, false);
    const isCodeAtVec = this.mem.getCellType(0x14) === 'code';
    const isCustom = !isCodeAtVec && vecSeg !== 0xF000 && (vecSeg !== 0 || vecOff !== 0);
    const spec = getCpuSpec(this.arch);
    if (isCustom && spec.wordBits <= 32) {
      const pushBits: 16 | 32 = spec.wordBits === 32 ? 32 : 16;
      this.pushN(BigInt(pushBits === 32 ? this.flags.toDword(this.arch) : this.flags.toWord(this.arch)), pushBits);
      this.flags.if = false;
      this.flags.tf = false;
      this.pushN(BigInt(this.regs.cs), pushBits);
      this.pushN(currIp, pushBits);
      this.regs.cs = vecSeg;
      this.setIp(BigInt(vecOff));
      return {
        halted: false,
        ipBefore: Number(initialIp & 0xFFFFFFFFn),
        ipAfter: vecOff,
        ripBefore: initialIp,
        ripAfter: BigInt(vecOff),
        intNumber: 0x05,
      };
    }
    this.setIp(initialIp);
    return {
      halted: true,
      error: `#BR (INT 05h): BOUND range exceeded @ ${this.formatLoc(cs, initialIp)}`,
      intNumber: 0x05,
      ipBefore: Number(initialIp & 0xFFFFFFFFn),
      ipAfter: Number(initialIp & 0xFFFFFFFFn),
      ripBefore: initialIp,
      ripAfter: initialIp,
    };
  }

  private getCursorPos(): { col: number; row: number } {
    if (this.mem.getMode() === 'basic') {
      return { col: this.basicCursorCol, row: this.basicCursorRow };
    }
    return {
      col: this.mem.readByte(0, 0x0450, false),
      row: this.mem.readByte(0, 0x0451, false),
    };
  }

  private setCursorPos(col: number, row: number): void {
    if (this.mem.getMode() === 'basic') {
      this.basicCursorCol = col;
      this.basicCursorRow = row;
    } else {
      this.mem.writeByte(0, 0x0450, col, false);
      this.mem.writeByte(0, 0x0451, row, false);
    }
    this.io.setCrtcCursorOffset(row * 80 + col);
  }

  // Executes one instruction at CS:IP / EIP / RIP
  executeStep(): StepResult {
    const trap = this.flags.tf;
    const res = this.executeStepCore();
    // Tek adım tuzağı (TF): komuttan sonra INT 01h — yalnızca kullanıcı rutini varsa
    if (trap && !res.halted && !res.waitingForInput && res.intNumber === undefined &&
        getCpuSpec(this.arch).wordBits <= 32 && this.isUserVector(0x01)) {
      this.enterInterrupt(0x01, this.getIp());
      res.intNumber = 0x01;
      res.consoleText = res.consoleText ?? '[INT 01h Single Step]';
    }
    return res;
  }

  private executeStepCore(): StepResult {
    if (this.serviceHardwareIrqs()) {
      const ipNow = this.getIp();
      return {
        halted: false,
        ipBefore: Number(ipNow & 0xFFFFFFFFn),
        ipAfter: Number(ipNow & 0xFFFFFFFFn),
        ripBefore: ipNow,
        ripAfter: ipNow,
      };
    }

    const spec = getCpuSpec(this.arch);
    const cs = this.regs.cs;
    const initialIp = this.getIp();
    let currIp = initialIp;

    try {
      let insnBytes = 0;
      const fetchByte = (): number => {
        if (insnBytes >= 15) {
          throw new CpuFaultError('#UD', `Instruction length exceeded 15 bytes @ ${this.formatLoc(cs, initialIp)}`);
        }
        let b: number;
        if (spec.wordBits === 16) {
          b = this.mem.readByte(cs, Number(currIp & 0xFFFFn), true);
          currIp = (currIp + 1n) & 0xFFFFn;
        } else if (spec.wordBits === 32) {
          const codeBase = cs === 0 ? 0n : (BigInt(cs & 0xFFFF) << 4n);
          const lin = (codeBase + (currIp & 0xFFFFFFFFn)) & 0xFFFFFFFFn;
          b = this.mem.readByteLinear(lin, true);
          currIp = (currIp + 1n) & 0xFFFFFFFFn;
        } else {
          if (spec.quirks.canonicalCheck64 && !this.mem.isCanonical64(currIp)) {
            throw new CpuFaultError('#GP(0)', `Non-canonical RIP 0x${currIp.toString(16).toUpperCase()}`);
          }
          b = this.mem.readByteLinear(currIp, true);
          currIp = BigInt.asUintN(64, currIp + 1n);
        }
        insnBytes++;
        return b;
      };

      const peekByte = (): number => {
        if (spec.wordBits === 16) return this.mem.readByte(cs, Number(currIp & 0xFFFFn), true);
        if (spec.wordBits === 32) {
          const codeBase = cs === 0 ? 0n : (BigInt(cs & 0xFFFF) << 4n);
          const lin = (codeBase + (currIp & 0xFFFFFFFFn)) & 0xFFFFFFFFn;
          return this.mem.readByteLinear(lin, true);
        }
        return this.mem.readByteLinear(currIp, true);
      };

      const fetchWord = (): number => {
        const lo = fetchByte();
        const hi = fetchByte();
        return (hi << 8) | lo;
      };

      const fetchDword = (): number => {
        const b0 = fetchByte();
        const b1 = fetchByte();
        const b2 = fetchByte();
        const b3 = fetchByte();
        return (b0 | (b1 << 8) | (b2 << 16) | (b3 << 24)) >>> 0;
      };

      const fetchQword = (): bigint => {
        const lo = BigInt(fetchDword());
        const hi = BigInt(fetchDword());
        return BigInt.asUintN(64, (hi << 32n) | lo);
      };

      const fetchRel8 = (): bigint => {
        const b = fetchByte();
        return BigInt((b & 0x80) ? (b - 256) : b);
      };

      const fetchRel16 = (): bigint => {
        const w = fetchWord();
        return BigInt((w & 0x8000) ? (w - 65536) : w);
      };

      const fetchRel32 = (): bigint => {
        const d = fetchDword() >> 0;
        return BigInt(d);
      };

      const fetchImmForOp = (bits: 16 | 32 | 64): bigint => {
        if (bits === 16) return BigInt(fetchWord());
        if (bits === 32) return BigInt(fetchDword() >>> 0);
        // 64-bit immediates in ALU/C7 are 32-bit sign-extended (except MOVABS B8..BF)
        const d = fetchDword() >> 0;
        return BigInt.asUintN(64, BigInt(d));
      };

      const fetchImm8SignExt = (bits: 16 | 32 | 64): bigint => {
        const s = fetchRel8();
        const mask = (1n << BigInt(bits)) - 1n;
        return s & mask;
      };

      // Prefix decoding
      let segOverride: SegRegName | undefined;
      let repPrefix: 'REP' | 'REPNZ' | undefined;
      let mandatoryPrefix: 0 | 0x66 | 0xF2 | 0xF3 = 0;
      let has0x66 = false;
      let has0x67 = false;
      let hasLock = false;
      const rex: RexPrefix = { present: false, W: false, R: false, X: false, B: false };
      const vex = { present: false, L: false, W: false, pp: 0, mmmmm: 1, vvvv: 0, R: false, X: false, B: false };

      let opcode = fetchByte();

      while (true) {
        if (opcode === 0x26) segOverride = 'ES';
        else if (opcode === 0x2E) segOverride = 'CS';
        else if (opcode === 0x36) segOverride = 'SS';
        else if (opcode === 0x3E) segOverride = 'DS';
        else if (opcode === 0x64) {
          if (!isCpuAtLeast(this.arch, '80386')) {
            return this.triggerInvalidOpcode(cs, initialIp, `#UD: FS: segment öneki (0x64) en az 80386DX gerektirir @ ${this.formatLoc(cs, initialIp)}`);
          }
          segOverride = 'FS';
        } else if (opcode === 0x65) {
          if (!isCpuAtLeast(this.arch, '80386')) {
            return this.triggerInvalidOpcode(cs, initialIp, `#UD: GS: segment öneki (0x65) en az 80386DX gerektirir @ ${this.formatLoc(cs, initialIp)}`);
          }
          segOverride = 'GS';
        } else if (opcode === 0x66) {
          if (!isCpuAtLeast(this.arch, '80386')) {
            return this.triggerInvalidOpcode(cs, initialIp, `#UD: 0x66 operand-size öneki en az 80386DX gerektirir @ ${this.formatLoc(cs, initialIp)}`);
          }
          has0x66 = true;
          if (mandatoryPrefix === 0) mandatoryPrefix = 0x66;
        } else if (opcode === 0x67) {
          if (!isCpuAtLeast(this.arch, '80386')) {
            return this.triggerInvalidOpcode(cs, initialIp, `#UD: 0x67 address-size öneki en az 80386DX gerektirir @ ${this.formatLoc(cs, initialIp)}`);
          }
          has0x67 = true;
        } else if (opcode === 0xF0) {
          hasLock = true;
        } else if (opcode === 0xF3) {
          repPrefix = 'REP';
          mandatoryPrefix = 0xF3;
        } else if (opcode === 0xF2) {
          repPrefix = 'REPNZ';
          mandatoryPrefix = 0xF2;
        } else {
          break;
        }
        opcode = fetchByte();
      }

      // REX prefix (0x40..0x4F) in x86_64 ONLY
      if (this.arch === 'x86_64') {
        while (opcode >= 0x40 && opcode <= 0x4F) {
          rex.present = true;
          rex.W = (opcode & 0x08) !== 0;
          rex.R = (opcode & 0x04) !== 0;
          rex.X = (opcode & 0x02) !== 0;
          rex.B = (opcode & 0x01) !== 0;
          opcode = fetchByte();
        }
      }

      // VEX prefix (0xC4 3-byte / 0xC5 2-byte). 16/32-bit modda mod==11 ise VEX, değilse LES/LDS.
      if ((opcode === 0xC4 || opcode === 0xC5) && (this.arch === 'x86_64' || (peekByte() & 0xC0) === 0xC0)) {
        if (!hasCpuFeature(this.arch, 'AVX')) {
          return this.triggerInvalidOpcode(cs, initialIp, `#UD: VEX öneki (0x${opcode.toString(16).toUpperCase()}) bu işlemcide desteklenmiyor @ ${this.formatLoc(cs, initialIp)}`);
        }
        vex.present = true;
        if (opcode === 0xC4) {
          const b1 = fetchByte();
          const b2 = fetchByte();
          vex.R = ((b1 >> 7) & 1) === 0;
          vex.X = ((b1 >> 6) & 1) === 0;
          vex.B = ((b1 >> 5) & 1) === 0;
          vex.mmmmm = b1 & 0x1F;
          vex.W = ((b2 >> 7) & 1) !== 0;
          vex.vvvv = ((~b2 >> 3) & 0x0F);
          vex.L = ((b2 >> 2) & 1) !== 0;
          vex.pp = b2 & 0x03;
        } else {
          const b1 = fetchByte();
          vex.R = ((b1 >> 7) & 1) === 0;
          vex.X = false;
          vex.B = false;
          vex.mmmmm = 1;
          vex.W = false;
          vex.vvvv = ((~b1 >> 3) & 0x0F);
          vex.L = ((b1 >> 2) & 1) !== 0;
          vex.pp = b1 & 0x03;
        }
        mandatoryPrefix = ([0, 0x66, 0xF3, 0xF2] as const)[vex.pp];
        rex.R = vex.R;
        rex.X = vex.X;
        rex.B = vex.B;
        rex.W = vex.W;
        opcode = fetchByte();
      }

      // Compute effective operand size and address size
      let addrSize: 16 | 32 | 64;
      let opSize: 16 | 32 | 64;
      let stackOpSize: 16 | 32 | 64;

      if (this.arch === 'x86_64') {
        addrSize = has0x67 ? 32 : 64;
        opSize = rex.W ? 64 : (has0x66 ? 16 : 32);
        stackOpSize = (has0x66 && !rex.W) ? 16 : 64;
      } else if (spec.wordBits === 32) {
        addrSize = has0x67 ? 16 : 32;
        opSize = has0x66 ? 16 : 32;
        stackOpSize = opSize;
      } else {
        addrSize = 16;
        opSize = 16;
        stackOpSize = 16;
      }

      const getModRM = (trailingImmBytes: number = 0): DecodedModRM => {
        if (insnBytes >= 15) {
          throw new CpuFaultError('#UD', `Instruction length exceeded 15 bytes @ ${this.formatLoc(cs, initialIp)}`);
        }
        const m = Decoder.decodeModRMEx(this.mem, this.regs, cs, currIp, {
          arch: this.arch,
          addrSize,
          rex,
          segmentOverride: segOverride,
          trailingImmBytes,
        });
        insnBytes += m.bytesRead;
        if (insnBytes > 15) {
          throw new CpuFaultError('#UD', `Instruction length exceeded 15 bytes @ ${this.formatLoc(cs, initialIp)}`);
        }
        currIp = this.maskIp(currIp + BigInt(m.bytesRead));
        return m;
      };

      const adjustRipAfterImm = (m: DecodedModRM, immBytes: number): void => {
        if (m.isRipRelative && immBytes > 0) {
          const eff = m.offset64 + BigInt(immBytes);
          m.offset64 = addrSize === 32 ? (eff & 0xFFFFFFFFn) : BigInt.asUintN(64, eff);
          m.offset = Number(m.offset64 & 0xFFFFFFFFn);
        }
      };

      let halted = false;
      let waitingForInput = false;
      let consoleText: string | undefined;

      const opMask = (1n << BigInt(opSize)) - 1n;
      const addrMask = addrSize === 64 ? 0xFFFFFFFFFFFFFFFFn : addrSize === 32 ? 0xFFFFFFFFn : 0xFFFFn;

      const getCountReg = (): bigint => {
        if (addrSize === 64) return this.regs.rcx;
        if (addrSize === 32) return BigInt(this.regs.ecx >>> 0);
        return BigInt(this.regs.cx);
      };
      const setCountReg = (val: bigint): void => {
        if (addrSize === 64) this.regs.rcx = BigInt.asUintN(64, val);
        else if (addrSize === 32) this.regs.setReg32ByIndex(1, Number(val & 0xFFFFFFFFn), this.arch);
        else this.regs.cx = Number(val & 0xFFFFn);
      };
      const getIndexPtr = (idx: 6 | 7): bigint => {
        if (addrSize === 64) return this.regs.getReg64ByIndex(idx);
        if (addrSize === 32) return BigInt(this.regs.getReg32ByIndex(idx) >>> 0);
        return BigInt(this.regs.getReg16ByIndex(idx));
      };
      const setIndexPtr = (idx: 6 | 7, val: bigint): void => {
        if (addrSize === 64) this.regs.setReg64ByIndex(idx, BigInt.asUintN(64, val));
        else if (addrSize === 32) this.regs.setReg32ByIndex(idx, Number(val & 0xFFFFFFFFn), this.arch);
        else this.regs.setReg16ByIndex(idx, Number(val & 0xFFFFn));
      };

      const fetchRelForOp = (): bigint => {
        if (opSize === 16) return fetchRel16();
        return fetchRel32();
      };

      // VEX komutları (AVX / AVX2 / FMA / F16C / BMI1-2)
      if (vex.present) {
        const ok = executeVex(opcode, {
          regs: this.regs,
          flags: this.flags,
          arch: this.arch,
          vex,
          rex,
          getModRM,
          fetchByte,
          readBytes: (m, n) => this.readOperandBytes(m, n),
          writeBytes: (m, b) => this.writeOperandBytes(m, b),
          readReg: (idx, bits) => this.readReg(idx, bits, rex.present),
          writeReg: (idx, bits, val) => this.writeReg(idx, bits, val, rex.present),
        });
        if (!ok) {
          return this.triggerInvalidOpcode(cs, initialIp, `#UD: Bilinmeyen VEX komutu 0x${opcode.toString(16).toUpperCase().padStart(2, '0')} @ ${this.formatLoc(cs, initialIp)}`);
        }
        this.setIp(currIp);
        return {
          halted,
          ipBefore: Number(initialIp & 0xFFFFFFFFn),
          ipAfter: Number(currIp & 0xFFFFFFFFn),
          ripBefore: initialIp,
          ripAfter: currIp,
          consoleText,
          waitingForInput,
        };
      }

      // Reject instructions removed in x86-64 (VEX C4/C5 zaten yukarıda ayrıştırıldı)
      if (this.arch === 'x86_64' && !vex.present) {
        const removedOpcodes64 = new Set([
          0x06, 0x07, 0x0E, 0x16, 0x17, 0x1E, 0x1F,
          0x27, 0x2F, 0x37, 0x3F,
          0x60, 0x61, 0x62, 0x82, 0x9A,
          0xCE, 0xD4, 0xD5, 0xEA,
        ]);
        if (removedOpcodes64.has(opcode)) {
          return this.triggerInvalidOpcode(cs, initialIp, `#UD: Opcode 0x${opcode.toString(16).toUpperCase().padStart(2, '0')} 64-bit Long Mode (x86-64) mimarisinde kaldırılmıştır @ ${this.formatLoc(cs, initialIp)}`);
        }
      }

      if (opcode === 0x0F) {
        if (!isCpuAtLeast(this.arch, '80286')) {
          return this.triggerInvalidOpcode(cs, initialIp, `#UD: İki baytlı 0x0F komut uzayı en az Intel 80286 gerektirir @ ${this.formatLoc(cs, initialIp)}`);
        }
        const op2 = fetchByte();

        const makeSimdHelpers = (): SimdExecHelpers => ({
          regs: this.regs,
          flags: this.flags,
          arch: this.arch,
          rex,
          mandatoryPrefix,
          getModRM,
          fetchByte,
          readBytes: (m, n) => this.readOperandBytes(m, n),
          writeBytes: (m, b) => this.writeOperandBytes(m, b),
          readReg: (idx, bits) => this.readReg(idx, bits, rex.present),
          writeReg: (idx, bits, val) => this.writeReg(idx, bits, val, rex.present),
        });

        switch (op2) {
          // 0x0F 0x38 / 0x0F 0x3A: Üç baytlı SSE/AVX/BMI haritaları
          case 0x38: {
            const op3 = fetchByte();
            if (op3 === 0xF0 || op3 === 0xF1) { // MOVBE
              if (!hasCpuFeature(this.arch, 'MOVBE')) return this.triggerInvalidOpcode(cs, initialIp, `#UD: MOVBE desteklenmiyor @ ${this.formatLoc(cs, initialIp)}`);
              const m = getModRM();
              if (m.isReg) return this.triggerInvalidOpcode(cs, initialIp, `#UD: MOVBE bellek gerektirir`);
              const sz = rex.W ? 8 : (opSize === 16 ? 2 : 4);
              const rIdx = m.reg | (rex.R ? 8 : 0);
              if (op3 === 0xF0) {
                const b = this.readOperandBytes(m, sz).reverse();
                let v = 0n;
                for (let i = 0; i < sz; i++) v |= BigInt(b[i]) << BigInt(i * 8);
                this.writeReg(rIdx, (sz * 8) as 16 | 32 | 64, v, rex.present);
              } else {
                const v = this.readReg(rIdx, (sz * 8) as 16 | 32 | 64, rex.present);
                const b: number[] = [];
                for (let i = sz - 1; i >= 0; i--) b.push(Number((v >> BigInt(i * 8)) & 0xFFn));
                this.writeOperandBytes(m, b);
              }
              break;
            }
            if (op3 === 0xF6 && (mandatoryPrefix === 0x66 || mandatoryPrefix === 0xF3)) { // ADCX / ADOX
              const m = getModRM();
              const bits: 32 | 64 = rex.W ? 64 : 32;
              const mask = bits === 64 ? 0xFFFFFFFFFFFFFFFFn : 0xFFFFFFFFn;
              const rIdx = m.reg | (rex.R ? 8 : 0);
              const rmIdx = m.rm | (rex.B ? 8 : 0);
              const a = this.readReg(rIdx, bits, rex.present);
              const b = m.isReg ? this.readReg(rmIdx, bits, rex.present) : this.readMemN(m.baseSegment, m.offset64 ?? BigInt(m.offset), bits, true);
              const cin = (mandatoryPrefix === 0x66 ? this.flags.cf : this.flags.of) ? 1n : 0n;
              const sum = (a & mask) + (b & mask) + cin;
              const cout = (sum >> BigInt(bits)) !== 0n;
              this.writeReg(rIdx, bits, sum & mask, rex.present);
              if (mandatoryPrefix === 0x66) this.flags.cf = cout; else this.flags.of = cout;
              break;
            }
            if (executeSimd('0F38', op3, makeSimdHelpers())) break;
            return this.triggerInvalidOpcode(cs, initialIp, `#UD: Bilinmeyen 0x0F 0x38 0x${op3.toString(16).toUpperCase().padStart(2, '0')} @ ${this.formatLoc(cs, initialIp)}`);
          }
          case 0x3A: {
            const op3 = fetchByte();
            if (executeSimd('0F3A', op3, makeSimdHelpers())) break;
            return this.triggerInvalidOpcode(cs, initialIp, `#UD: Bilinmeyen 0x0F 0x3A 0x${op3.toString(16).toUpperCase().padStart(2, '0')} @ ${this.formatLoc(cs, initialIp)}`);
          }

          // 0x0F 0x00: SLDT / STR / LLDT / LTR / VERR / VERW (80286+)
          case 0x00: {
            const m = getModRM();
            if (m.reg === 0) { // SLDT
              this.writeRM(m, m.isReg ? opSize : 16, BigInt(this.regs.ldtr), rex.present);
            } else if (m.reg === 1) { // STR
              this.writeRM(m, m.isReg ? opSize : 16, BigInt(this.regs.tr), rex.present);
            } else if (m.reg === 2) { // LLDT
              this.regs.ldtr = Number(this.readRM(m, 16, rex.present));
            } else if (m.reg === 3) { // LTR
              this.regs.tr = Number(this.readRM(m, 16, rex.present));
            } else if (m.reg === 4 || m.reg === 5) { // VERR / VERW
              const sel = Number(this.readRM(m, 16, rex.present));
              this.flags.zf = sel !== 0;
            } else {
              return this.triggerInvalidOpcode(cs, initialIp, `#UD: Geçersiz 0x0F 0x00 /${m.reg} @ ${this.formatLoc(cs, initialIp)}`);
            }
            break;
          }

          // 0x0F 0x01: SGDT / SIDT / LGDT / LIDT / SMSW / LMSW (80286+), INVLPG (80486+)
          case 0x01: {
            const m = getModRM();
            const addrBytes = this.arch === 'x86_64' ? 8 : 4;
            if (m.isReg && m.reg === 2 && m.rm === 0) {
              this.regs.eax = hasCpuFeature(this.arch, 'AVX') ? 0x07 : 0x03;
              this.regs.edx = 0;
            } else if (m.isReg && m.reg === 7 && m.rm === 0 && this.arch === 'x86_64') {
              const gs = this.regs.gs;
              const krn = Number(this.regs.msrs.get(0xC0000102) ?? 0n) & 0xFFFF;
              this.regs.msrs.set(0xC0000102, BigInt(gs));
              this.regs.gs = krn;
            } else if (m.reg === 0) { // SGDT
              if (m.isReg) return this.triggerInvalidOpcode(cs, initialIp, `#UD: SGDT register operand @ ${this.formatLoc(cs, initialIp)}`);
              this.writeMemN(m.baseSegment, m.offset64, 16, BigInt(this.regs.gdtr.limit), true);
              if (addrBytes === 8) this.writeMemN(m.baseSegment, m.offset64 + 2n, 64, this.regs.gdtr.base, true);
              else this.writeMemN(m.baseSegment, m.offset64 + 2n, 32, this.regs.gdtr.base & 0xFFFFFFFFn, true);
            } else if (m.reg === 1) { // SIDT
              if (m.isReg) return this.triggerInvalidOpcode(cs, initialIp, `#UD: SIDT register operand @ ${this.formatLoc(cs, initialIp)}`);
              this.writeMemN(m.baseSegment, m.offset64, 16, BigInt(this.regs.idtr.limit), true);
              if (addrBytes === 8) this.writeMemN(m.baseSegment, m.offset64 + 2n, 64, this.regs.idtr.base, true);
              else this.writeMemN(m.baseSegment, m.offset64 + 2n, 32, this.regs.idtr.base & 0xFFFFFFFFn, true);
            } else if (m.reg === 2) { // LGDT
              if (m.isReg) return this.triggerInvalidOpcode(cs, initialIp, `#UD: LGDT register operand @ ${this.formatLoc(cs, initialIp)}`);
              const limit = Number(this.readMemN(m.baseSegment, m.offset64, 16, true));
              const base = addrBytes === 8
                ? this.readMemN(m.baseSegment, m.offset64 + 2n, 64, true)
                : this.readMemN(m.baseSegment, m.offset64 + 2n, 32, true);
              this.regs.gdtr = { limit, base };
            } else if (m.reg === 3) { // LIDT
              if (m.isReg) return this.triggerInvalidOpcode(cs, initialIp, `#UD: LIDT register operand @ ${this.formatLoc(cs, initialIp)}`);
              const limit = Number(this.readMemN(m.baseSegment, m.offset64, 16, true));
              const base = addrBytes === 8
                ? this.readMemN(m.baseSegment, m.offset64 + 2n, 64, true)
                : this.readMemN(m.baseSegment, m.offset64 + 2n, 32, true);
              this.regs.idtr = { limit, base };
            } else if (m.reg === 4) { // SMSW
              this.writeRM(m, m.isReg ? opSize : 16, BigInt(this.regs.msw), rex.present);
            } else if (m.reg === 6) { // LMSW
              const v = Number(this.readRM(m, 16, rex.present));
              this.regs.msw = (this.regs.msw & ~0x0F) | (v & 0x0F);
            } else if (m.reg === 7) { // INVLPG (80486+)
              if (!isCpuAtLeast(this.arch, '80486')) {
                return this.triggerInvalidOpcode(cs, initialIp, `#UD: INVLPG en az 80486DX gerektirir @ ${this.formatLoc(cs, initialIp)}`);
              }
              if (m.isReg) {
                return this.triggerInvalidOpcode(cs, initialIp, `#UD: INVLPG register operand @ ${this.formatLoc(cs, initialIp)}`);
              }
            } else if (m.isReg && m.reg === 2 && m.rm === 0) {
              // XGETBV (0F 01 D0)
              this.regs.eax = hasCpuFeature(this.arch, 'AVX') ? 0x07 : 0x03;
              this.regs.edx = 0;
            } else if (m.isReg && m.reg === 7 && m.rm === 0 && this.arch === 'x86_64') {
              // SWAPGS (0F 01 F8)
              const gs = this.regs.gs;
              const krn = Number(this.regs.msrs.get(0xC0000102) ?? 0n) & 0xFFFF;
              this.regs.msrs.set(0xC0000102, BigInt(gs));
              this.regs.gs = krn;
            } else {
              return this.triggerInvalidOpcode(cs, initialIp, `#UD: Geçersiz 0x0F 0x01 /${m.reg} @ ${this.formatLoc(cs, initialIp)}`);
            }
            break;
          }

          // 0x0F 0x02: LAR, 0x0F 0x03: LSL (80286+)
          case 0x02: {
            const m = getModRM();
            const sel = Number(this.readRM(m, 16, rex.present));
            if (sel !== 0) {
              this.flags.zf = true;
              this.writeReg(m.reg, opSize, 0x00009300n, rex.present);
            } else {
              this.flags.zf = false;
            }
            break;
          }
          case 0x03: {
            const m = getModRM();
            const sel = Number(this.readRM(m, 16, rex.present));
            if (sel !== 0) {
              this.flags.zf = true;
              this.writeReg(m.reg, opSize, opSize === 16 ? 0xFFFFn : 0xFFFFFFFFn, rex.present);
            } else {
              this.flags.zf = false;
            }
            break;
          }

          // 0x0F 0x05: SYSCALL (x86_64)
          case 0x05: {
            if (this.arch !== 'x86_64') {
              return this.triggerInvalidOpcode(cs, initialIp, `#UD: SYSCALL yalnızca x86-64 Long Mode'da desteklenir @ ${this.formatLoc(cs, initialIp)}`);
            }
            const lstar = this.regs.msrs.get(0xC0000082) ?? 0n;
            if (lstar !== 0n) {
              this.regs.rcx = currIp;
              this.regs.r11 = this.flags.toQword();
              currIp = lstar;
              break;
            }
            // Linux x86-64 ABI emulation
            const sysNum = this.regs.rax;
            if (sysNum === 60n || sysNum === 231n) { // sys_exit / sys_exit_group
              halted = true;
              consoleText = `[SYSCALL exit(${this.regs.rdi})]`;
            } else if (sysNum === 1n) { // sys_write(fd=RDI, buf=RSI, count=RDX)
              const count = Number(this.regs.rdx > 4096n ? 4096n : this.regs.rdx);
              let ptr = this.regs.rsi;
              let out = '';
              for (let i = 0; i < count; i++) {
                const b = Number(this.readMemN('DS', ptr + BigInt(i), 8, true));
                this.writeTeletype(b);
                out += String.fromCharCode(b);
              }
              this.regs.rax = BigInt(count);
              consoleText = out;
            } else if (sysNum === 0n) { // sys_read(fd=RDI, buf=RSI, count=RDX)
              const count = Number(this.regs.rdx > 4096n ? 4096n : this.regs.rdx);
              if (!this.io.hasInput() && count > 0) {
                currIp = initialIp;
                waitingForInput = true;
                consoleText = '[SYSCALL read: Girdi bekleniyor...]';
              } else {
                let ptr = this.regs.rsi;
                let readCount = 0;
                while (this.io.hasInput() && readCount < count) {
                  const ch = this.io.popInput()!;
                  this.writeMemN('DS', ptr + BigInt(readCount), 8, BigInt(ch), true);
                  readCount++;
                }
                this.regs.rax = BigInt(readCount);
              }
            } else {
              this.regs.rax = 0n;
            }
            break;
          }

          // 0x0F 0x06: CLTS (80286+)
          case 0x06: {
            this.regs.cr0 = (this.regs.cr0 & ~(1 << 3)) >>> 0;
            break;
          }

          // 0x0F 0x07: SYSRET (x86_64)
          case 0x07: {
            if (this.arch !== 'x86_64') {
              return this.triggerInvalidOpcode(cs, initialIp, `#UD: SYSRET yalnızca x86-64 Long Mode'da desteklenir @ ${this.formatLoc(cs, initialIp)}`);
            }
            currIp = this.regs.rcx;
            this.flags.fromQword(this.regs.r11);
            break;
          }

          // 0x0F 0x08 / 0x09: INVD / WBINVD (80486+)
          case 0x08:
          case 0x09: {
            if (!isCpuAtLeast(this.arch, '80486')) {
              return this.triggerInvalidOpcode(cs, initialIp, `#UD: INVD/WBINVD en az 80486DX gerektirir @ ${this.formatLoc(cs, initialIp)}`);
            }
            break;
          }

          // 0x0F 0x0B: UD2 (Pentium+)
          case 0x0B: {
            if (!isCpuAtLeast(this.arch, 'pentium')) {
              return this.triggerInvalidOpcode(cs, initialIp, `#UD: UD2 en az Pentium gerektirir @ ${this.formatLoc(cs, initialIp)}`);
            }
            return this.triggerInvalidOpcode(cs, initialIp, `#UD: UD2 (Undefined Instruction) @ ${this.formatLoc(cs, initialIp)}`);
          }

          // 0x0F 0x20..0x23: MOV r, CRn/DRn & MOV CRn/DRn, r (80386+)
          case 0x20:
          case 0x21:
          case 0x22:
          case 0x23: {
            if (!isCpuAtLeast(this.arch, '80386')) {
              return this.triggerInvalidOpcode(cs, initialIp, `#UD: CRn/DRn erişimi en az 80386DX gerektirir @ ${this.formatLoc(cs, initialIp)}`);
            }
            const m = getModRM();
            const regBits: 32 | 64 = this.arch === 'x86_64' ? 64 : 32;
            const rmIdx = m.rm & 15;
            const crDrIdx = m.reg & 7;
            if (op2 === 0x20) { // MOV r, CRn
              if (crDrIdx !== 0 && crDrIdx !== 2 && crDrIdx !== 3 && crDrIdx !== 4) {
                return this.triggerInvalidOpcode(cs, initialIp, `#UD: Geçersiz CR${crDrIdx} @ ${this.formatLoc(cs, initialIp)}`);
              }
              this.writeReg(rmIdx, regBits, BigInt(this.regs.getCrByIndex(crDrIdx) >>> 0), true);
            } else if (op2 === 0x22) { // MOV CRn, r
              if (crDrIdx !== 0 && crDrIdx !== 2 && crDrIdx !== 3 && crDrIdx !== 4) {
                return this.triggerInvalidOpcode(cs, initialIp, `#UD: Geçersiz CR${crDrIdx} @ ${this.formatLoc(cs, initialIp)}`);
              }
              this.regs.setCrByIndex(crDrIdx, Number(this.readReg(rmIdx, regBits, true) & 0xFFFFFFFFn));
            } else if (op2 === 0x21) { // MOV r, DRn
              if (crDrIdx === 4 || crDrIdx === 5) {
                return this.triggerInvalidOpcode(cs, initialIp, `#UD: Geçersiz DR${crDrIdx} @ ${this.formatLoc(cs, initialIp)}`);
              }
              this.writeReg(rmIdx, regBits, BigInt(this.regs.getDrByIndex(crDrIdx) >>> 0), true);
            } else { // 0x23 MOV DRn, r
              if (crDrIdx === 4 || crDrIdx === 5) {
                return this.triggerInvalidOpcode(cs, initialIp, `#UD: Geçersiz DR${crDrIdx} @ ${this.formatLoc(cs, initialIp)}`);
              }
              this.regs.setDrByIndex(crDrIdx, Number(this.readReg(rmIdx, regBits, true) & 0xFFFFFFFFn));
            }
            break;
          }

          // 0x0F 0x30: WRMSR, 0x0F 0x31: RDTSC, 0x0F 0x32: RDMSR (Pentium+)
          case 0x30: {
            if (!isCpuAtLeast(this.arch, 'pentium')) {
              return this.triggerInvalidOpcode(cs, initialIp, `#UD: WRMSR en az Pentium gerektirir @ ${this.formatLoc(cs, initialIp)}`);
            }
            const msrId = this.regs.ecx >>> 0;
            const val = (BigInt(this.regs.edx >>> 0) << 32n) | BigInt(this.regs.eax >>> 0);
            if (msrId === 0x10) {
              this.regs.tsc = val;
            }
            this.regs.msrs.set(msrId, val);
            break;
          }
          case 0x31: {
            if (!isCpuAtLeast(this.arch, 'pentium')) {
              return this.triggerInvalidOpcode(cs, initialIp, `#UD: RDTSC en az Pentium gerektirir @ ${this.formatLoc(cs, initialIp)}`);
            }
            const tscVal = this.regs.tsc;
            this.regs.setReg32ByIndex(0, Number(tscVal & 0xFFFFFFFFn), this.arch); // EAX
            this.regs.setReg32ByIndex(2, Number((tscVal >> 32n) & 0xFFFFFFFFn), this.arch); // EDX
            break;
          }
          case 0x32: {
            if (!isCpuAtLeast(this.arch, 'pentium')) {
              return this.triggerInvalidOpcode(cs, initialIp, `#UD: RDMSR en az Pentium gerektirir @ ${this.formatLoc(cs, initialIp)}`);
            }
            const msrId = this.regs.ecx >>> 0;
            const val = msrId === 0x10 ? this.regs.tsc : (this.regs.msrs.get(msrId) ?? 0n);
            this.regs.setReg32ByIndex(0, Number(val & 0xFFFFFFFFn), this.arch);
            this.regs.setReg32ByIndex(2, Number((val >> 32n) & 0xFFFFFFFFn), this.arch);
            break;
          }

          // 0x0F 0x40..0x4F: CMOVcc r, r/m (Pentium+)
          case 0x40: case 0x41: case 0x42: case 0x43:
          case 0x44: case 0x45: case 0x46: case 0x47:
          case 0x48: case 0x49: case 0x4A: case 0x4B:
          case 0x4C: case 0x4D: case 0x4E: case 0x4F: {
            if (!isCpuAtLeast(this.arch, 'pentium')) {
              return this.triggerInvalidOpcode(cs, initialIp, `#UD: CMOVcc en az Pentium gerektirir @ ${this.formatLoc(cs, initialIp)}`);
            }
            const m = getModRM();
            const src = this.readRM(m, opSize, rex.present);
            if (this.flags.evalCondition(op2 & 0x0F)) {
              this.writeReg(m.reg, opSize, src, rex.present);
            } else if (this.arch === 'x86_64' && opSize === 32) {
              // Hardware rule: 32-bit CMOVcc zero-extends upper 32 bits even when condition is false
              this.regs.setReg32ByIndex(m.reg, this.regs.getReg32ByIndex(m.reg), 'x86_64');
            }
            break;
          }

          // 0x0F 0x80..0x8F: Jcc rel16/rel32 (80386+)
          case 0x80: case 0x81: case 0x82: case 0x83:
          case 0x84: case 0x85: case 0x86: case 0x87:
          case 0x88: case 0x89: case 0x8A: case 0x8B:
          case 0x8C: case 0x8D: case 0x8E: case 0x8F: {
            if (!isCpuAtLeast(this.arch, '80386')) {
              return this.triggerInvalidOpcode(cs, initialIp, `#UD: Yakın koşullu atlama (0x0F 0x80..8F) en az 80386DX gerektirir @ ${this.formatLoc(cs, initialIp)}`);
            }
            const rel = (has0x66 && !rex.W) ? fetchRel16() : fetchRel32();
            if (this.flags.evalCondition(op2 & 0x0F)) {
              currIp = this.maskIp(currIp + rel);
            }
            break;
          }

          // 0x0F 0x90..0x9F: SETcc r/m8 (80386+)
          case 0x90: case 0x91: case 0x92: case 0x93:
          case 0x94: case 0x95: case 0x96: case 0x97:
          case 0x98: case 0x99: case 0x9A: case 0x9B:
          case 0x9C: case 0x9D: case 0x9E: case 0x9F: {
            if (!isCpuAtLeast(this.arch, '80386')) {
              return this.triggerInvalidOpcode(cs, initialIp, `#UD: SETcc en az 80386DX gerektirir @ ${this.formatLoc(cs, initialIp)}`);
            }
            const m = getModRM();
            this.writeRM8(m, this.flags.evalCondition(op2 & 0x0F) ? 1 : 0, rex.present);
            break;
          }

          // 0x0F 0xA0/A1/A8/A9: PUSH/POP FS/GS (80386+)
          case 0xA0:
            if (!isCpuAtLeast(this.arch, '80386')) return this.triggerInvalidOpcode(cs, initialIp, `#UD: PUSH FS en az 80386DX gerektirir @ ${this.formatLoc(cs, initialIp)}`);
            this.pushN(BigInt(this.regs.fs), stackOpSize);
            break;
          case 0xA1:
            if (!isCpuAtLeast(this.arch, '80386')) return this.triggerInvalidOpcode(cs, initialIp, `#UD: POP FS en az 80386DX gerektirir @ ${this.formatLoc(cs, initialIp)}`);
            this.regs.fs = Number(this.popN(stackOpSize) & 0xFFFFn);
            break;
          case 0xA8:
            if (!isCpuAtLeast(this.arch, '80386')) return this.triggerInvalidOpcode(cs, initialIp, `#UD: PUSH GS en az 80386DX gerektirir @ ${this.formatLoc(cs, initialIp)}`);
            this.pushN(BigInt(this.regs.gs), stackOpSize);
            break;
          case 0xA9:
            if (!isCpuAtLeast(this.arch, '80386')) return this.triggerInvalidOpcode(cs, initialIp, `#UD: POP GS en az 80386DX gerektirir @ ${this.formatLoc(cs, initialIp)}`);
            this.regs.gs = Number(this.popN(stackOpSize) & 0xFFFFn);
            break;

          // 0x0F 0xA2: CPUID (Pentium+)
          case 0xA2: {
            if (!isCpuAtLeast(this.arch, 'pentium')) {
              return this.triggerInvalidOpcode(cs, initialIp, `#UD: CPUID en az Pentium gerektirir @ ${this.formatLoc(cs, initialIp)}`);
            }
            const leaf = this.regs.eax >>> 0;
            let eaxOut = 0, ebxOut = 0, ecxOut = 0, edxOut = 0;
            if (leaf === 0) {
              eaxOut = hasCpuFeature(this.arch, 'AVX2') ? 7 : 1;
              ebxOut = 0x756E6547; // "Genu"
              edxOut = 0x49656E69; // "ineI"
              ecxOut = 0x6C65746E; // "ntel"
            } else if (leaf === 1) {
              const f = spec.features;
              eaxOut = this.arch === 'x86_64' ? 0x00000F41 : 0x00000513;
              ebxOut = this.arch === 'x86_64' ? 0x00010800 : 0;
              ecxOut =
                (f.has('SSE3') ? (1 << 0) : 0) |
                (f.has('SSSE3') ? (1 << 9) : 0) |
                (f.has('FMA') ? (1 << 12) : 0) |
                (f.has('CMPXCHG16B') ? (1 << 13) : 0) |
                (f.has('SSE4_1') ? (1 << 19) : 0) |
                (f.has('SSE4_2') ? (1 << 20) : 0) |
                (f.has('MOVBE') ? (1 << 22) : 0) |
                (f.has('POPCNT') ? (1 << 23) : 0) |
                (f.has('AVX') ? (1 << 28) : 0) |
                (f.has('F16C') ? (1 << 29) : 0) |
                (f.has('RDRAND') ? (1 << 30) : 0);
              edxOut =
                (f.has('FPU') ? (1 << 0) : 0) |
                (f.has('TSC') ? (1 << 4) : 0) |
                (f.has('MSR') ? (1 << 5) : 0) |
                (f.has('CX8') ? (1 << 8) : 0) |
                (f.has('CMOV') ? (1 << 15) : 0) |
                (f.has('MMX') ? (1 << 23) : 0) |
                (f.has('SSE') ? (1 << 25) : 0) |
                (f.has('SSE2') ? (1 << 26) : 0);
            } else if (leaf === 7 && (this.regs.ecx >>> 0) === 0) {
              const f = spec.features;
              ebxOut =
                (f.has('BMI1') ? (1 << 3) : 0) |
                (f.has('AVX2') ? (1 << 5) : 0) |
                (f.has('BMI2') ? (1 << 8) : 0);
            } else if (leaf === 0x80000000) {
              eaxOut = this.arch === 'x86_64' ? 0x80000004 : 0;
            } else if (leaf === 0x80000001 && this.arch === 'x86_64') {
              edxOut = (1 << 29) | (1 << 11); // LM (Long Mode) + SYSCALL/SYSRET
            } else if (leaf >= 0x80000002 && leaf <= 0x80000004 && this.arch === 'x86_64') {
              const brand = 'AssemblySim x86-64 Processor                    '.slice(0, 48);
              const part = brand.slice((leaf - 0x80000002) * 16, (leaf - 0x80000002 + 1) * 16);
              const read4 = (s: string, off: number) =>
                ((s.charCodeAt(off) | (s.charCodeAt(off + 1) << 8) | (s.charCodeAt(off + 2) << 16) | (s.charCodeAt(off + 3) << 24)) >>> 0);
              eaxOut = read4(part, 0);
              ebxOut = read4(part, 4);
              ecxOut = read4(part, 8);
              edxOut = read4(part, 12);
            }
            this.regs.setReg32ByIndex(0, eaxOut, this.arch);
            this.regs.setReg32ByIndex(3, ebxOut, this.arch);
            this.regs.setReg32ByIndex(1, ecxOut, this.arch);
            this.regs.setReg32ByIndex(2, edxOut, this.arch);
            break;
          }

          // 0x0F 0xA3 / 0xAB / 0xB3 / 0xBB: BT / BTS / BTR / BTC r/m, r (80386+)
          case 0xA3:
          case 0xAB:
          case 0xB3:
          case 0xBB: {
            if (!isCpuAtLeast(this.arch, '80386')) {
              return this.triggerInvalidOpcode(cs, initialIp, `#UD: Bit komutları (BT/BTS/BTR/BTC) en az 80386DX gerektirir @ ${this.formatLoc(cs, initialIp)}`);
            }
            const m = getModRM();
            const bitVal = this.readReg(m.reg, opSize, rex.present);
            if (m.isReg) {
              const bitIdx = Number(bitVal & BigInt(opSize - 1));
              const cur = this.readRM(m, opSize, rex.present);
              const bitMask = 1n << BigInt(bitIdx);
              this.flags.cf = (cur & bitMask) !== 0n;
              if (op2 === 0xAB) this.writeRM(m, opSize, cur | bitMask, rex.present);
              else if (op2 === 0xB3) this.writeRM(m, opSize, cur & ~bitMask, rex.present);
              else if (op2 === 0xBB) this.writeRM(m, opSize, cur ^ bitMask, rex.present);
            } else {
              const signedBit = toSignedBigInt(bitVal, opSize);
              const byteOffset = signedBit >> 3n;
              const bitInByte = Number(signedBit & 7n);
              const targetOff = (m.offset64 + byteOffset) & addrMask;
              const b = Number(this.readMemN(m.baseSegment, targetOff, 8, true));
              this.flags.cf = ((b >> bitInByte) & 1) !== 0;
              if (op2 === 0xAB) this.writeMemN(m.baseSegment, targetOff, 8, BigInt(b | (1 << bitInByte)), true);
              else if (op2 === 0xB3) this.writeMemN(m.baseSegment, targetOff, 8, BigInt(b & ~(1 << bitInByte)), true);
              else if (op2 === 0xBB) this.writeMemN(m.baseSegment, targetOff, 8, BigInt(b ^ (1 << bitInByte)), true);
            }
            break;
          }

          // 0x0F 0xBA /4..7: BT / BTS / BTR / BTC r/m, imm8 (80386+)
          case 0xBA: {
            if (!isCpuAtLeast(this.arch, '80386')) {
              return this.triggerInvalidOpcode(cs, initialIp, `#UD: BT/BTS/BTR/BTC imm8 en az 80386DX gerektirir @ ${this.formatLoc(cs, initialIp)}`);
            }
            const m = getModRM(1);
            const imm = fetchByte();
            const bitIdx = imm & (opSize - 1);
            const cur = this.readRM(m, opSize, rex.present);
            const bitMask = 1n << BigInt(bitIdx);
            this.flags.cf = (cur & bitMask) !== 0n;
            if (m.reg === 4) {
              // BT: only CF updated
            } else if (m.reg === 5) {
              this.writeRM(m, opSize, cur | bitMask, rex.present);
            } else if (m.reg === 6) {
              this.writeRM(m, opSize, cur & ~bitMask, rex.present);
            } else if (m.reg === 7) {
              this.writeRM(m, opSize, cur ^ bitMask, rex.present);
            } else {
              return this.triggerInvalidOpcode(cs, initialIp, `#UD: Geçersiz 0x0F 0xBA /${m.reg} @ ${this.formatLoc(cs, initialIp)}`);
            }
            break;
          }

          // 0x0F 0xA4 / 0xA5: SHLD, 0x0F 0xAC / 0xAD: SHRD (80386+)
          case 0xA4:
          case 0xA5:
          case 0xAC:
          case 0xAD: {
            if (!isCpuAtLeast(this.arch, '80386')) {
              return this.triggerInvalidOpcode(cs, initialIp, `#UD: SHLD/SHRD en az 80386DX gerektirir @ ${this.formatLoc(cs, initialIp)}`);
            }
            const hasImm = op2 === 0xA4 || op2 === 0xAC;
            const m = getModRM(hasImm ? 1 : 0);
            const rawCount = hasImm ? fetchByte() : this.regs.cl;
            const countMask = opSize === 64 ? 0x3F : 0x1F;
            const count = rawCount & countMask;
            if (count > 0) {
              const dest = this.readRM(m, opSize, rex.present);
              const src = this.readReg(m.reg, opSize, rex.present);
              const effCount = opSize === 16 ? (count % 16) : count;
              const signBit = 1n << BigInt(opSize - 1);
              let res = dest;
              if (op2 === 0xA4 || op2 === 0xA5) { // SHLD
                if (effCount > 0 && effCount <= opSize) {
                  this.flags.cf = ((dest >> BigInt(opSize - effCount)) & 1n) !== 0n;
                  res = ((dest << BigInt(effCount)) | (src >> BigInt(opSize - effCount))) & opMask;
                } else if (count <= opSize) {
                  this.flags.cf = ((dest >> BigInt(opSize - count)) & 1n) !== 0n;
                  res = src & opMask;
                }
              } else { // SHRD
                if (effCount > 0 && effCount <= opSize) {
                  this.flags.cf = ((dest >> BigInt(effCount - 1)) & 1n) !== 0n;
                  res = ((dest >> BigInt(effCount)) | (src << BigInt(opSize - effCount))) & opMask;
                } else if (count <= opSize) {
                  this.flags.cf = ((dest >> BigInt(count - 1)) & 1n) !== 0n;
                  res = src & opMask;
                }
              }
              this.flags.zf = res === 0n;
              this.flags.sf = (res & signBit) !== 0n;
              this.flags.pf = computeParity(Number(res & 0xFFn));
              if (count === 1) {
                this.flags.of = ((res ^ dest) & signBit) !== 0n;
              }
              this.writeRM(m, opSize, res, rex.present);
            }
            break;
          }

          // 0x0F 0xAF: IMUL r, r/m (80386+)
          case 0xAF: {
            if (!isCpuAtLeast(this.arch, '80386')) {
              return this.triggerInvalidOpcode(cs, initialIp, `#UD: İki operandlı IMUL en az 80386DX gerektirir @ ${this.formatLoc(cs, initialIp)}`);
            }
            const m = getModRM();
            const a = toSignedBigInt(this.readReg(m.reg, opSize, rex.present), opSize);
            const b = toSignedBigInt(this.readRM(m, opSize, rex.present), opSize);
            const exact = a * b;
            const trunc = toSignedBigInt(exact, opSize);
            this.flags.cf = exact !== trunc;
            this.flags.of = this.flags.cf;
            this.writeReg(m.reg, opSize, exact & opMask, rex.present);
            break;
          }

          // 0x0F 0xB0 / 0xB1: CMPXCHG r/m, r (80486+)
          case 0xB0:
          case 0xB1: {
            if (!isCpuAtLeast(this.arch, '80486')) {
              return this.triggerInvalidOpcode(cs, initialIp, `#UD: CMPXCHG en az 80486DX gerektirir @ ${this.formatLoc(cs, initialIp)}`);
            }
            const bits: 8 | 16 | 32 | 64 = op2 === 0xB0 ? 8 : opSize;
            const mask = (1n << BigInt(bits)) - 1n;
            const m = getModRM();
            const dest = this.readRM(m, bits, rex.present);
            const src = this.readReg(m.reg, bits, rex.present);
            const acc = this.readReg(0, bits, rex.present);
            const diff = (acc - dest) & mask;
            this.flags.updateSubN(acc, dest, diff, bits);
            if (acc === dest) {
              this.writeRM(m, bits, src, rex.present);
            } else {
              this.writeReg(0, bits, dest, rex.present);
            }
            break;
          }

          // 0x0F 0xB2 / 0xB4 / 0xB5: LSS / LFS / LGS r, m (80386+)
          case 0xB2:
          case 0xB4:
          case 0xB5: {
            if (!isCpuAtLeast(this.arch, '80386')) {
              return this.triggerInvalidOpcode(cs, initialIp, `#UD: LSS/LFS/LGS en az 80386DX gerektirir @ ${this.formatLoc(cs, initialIp)}`);
            }
            const m = getModRM();
            if (m.isReg) return this.triggerInvalidOpcode(cs, initialIp, `#UD: LSS/LFS/LGS register operand @ ${this.formatLoc(cs, initialIp)}`);
            const offVal = this.readMemN(m.baseSegment, m.offset64, opSize, true);
            const segVal = Number(this.readMemN(m.baseSegment, (m.offset64 + BigInt(opSize / 8)) & addrMask, 16, true));
            this.writeReg(m.reg, opSize, offVal, rex.present);
            if (op2 === 0xB2) this.regs.ss = segVal;
            else if (op2 === 0xB4) this.regs.fs = segVal;
            else this.regs.gs = segVal;
            break;
          }

          // 0x0F 0xB6 / 0xB7: MOVZX r, r/m8 | r/m16 (80386+)
          case 0xB6:
          case 0xB7: {
            if (!isCpuAtLeast(this.arch, '80386')) {
              return this.triggerInvalidOpcode(cs, initialIp, `#UD: MOVZX en az 80386DX gerektirir @ ${this.formatLoc(cs, initialIp)}`);
            }
            const m = getModRM();
            const srcBits: 8 | 16 = op2 === 0xB6 ? 8 : 16;
            const val = this.readRM(m, srcBits, rex.present);
            this.writeReg(m.reg, opSize, val, rex.present);
            break;
          }

          // 0x0F 0x0D / 0x18: PREFETCH* (no-op)
          case 0x0D:
          case 0x18:
            getModRM();
            break;

          // 0x0F 0x33 / 0x34 / 0x35: RDPMC / SYSENTER / SYSEXIT
          case 0x33:
            if (!isCpuAtLeast(this.arch, 'pentium')) return this.triggerInvalidOpcode(cs, initialIp, `#UD: RDPMC en az Pentium gerektirir`);
            this.regs.eax = Number(this.regs.tsc & 0xFFFFFFFFn);
            this.regs.edx = Number((this.regs.tsc >> 32n) & 0xFFFFFFFFn);
            break;
          case 0x34:
          case 0x35:
            if (!isCpuAtLeast(this.arch, 'pentium')) return this.triggerInvalidOpcode(cs, initialIp, `#UD: SYSENTER/SYSEXIT en az Pentium gerektirir`);
            break;

          // 0x0F 0xB8: POPCNT (F3 0F B8)
          case 0xB8: {
            if (mandatoryPrefix !== 0xF3 || !hasCpuFeature(this.arch, 'POPCNT')) {
              return this.triggerInvalidOpcode(cs, initialIp, `#UD: POPCNT desteklenmiyor @ ${this.formatLoc(cs, initialIp)}`);
            }
            const m = getModRM();
            const bits: 16 | 32 | 64 = rex.W ? 64 : (opSize === 16 ? 16 : 32);
            const mask = bits === 64 ? 0xFFFFFFFFFFFFFFFFn : bits === 32 ? 0xFFFFFFFFn : 0xFFFFn;
            const src = (m.isReg ? this.readReg(m.rm | (rex.B ? 8 : 0), bits, rex.present) : this.readMemN(m.baseSegment, m.offset64 ?? BigInt(m.offset), bits, true)) & mask;
            let cnt = 0;
            let v = src;
            while (v !== 0n) { cnt += Number(v & 1n); v >>= 1n; }
            this.writeReg(m.reg | (rex.R ? 8 : 0), bits, BigInt(cnt), rex.present);
            this.flags.zf = cnt === 0;
            this.flags.cf = false; this.flags.of = false; this.flags.sf = false; this.flags.pf = false; this.flags.af = false;
            break;
          }

          // 0x0F 0xBC / 0xBD: BSF / BSR r, r/m (80386+) ve F3 ile TZCNT / LZCNT
          case 0xBC:
          case 0xBD: {
            if (!isCpuAtLeast(this.arch, '80386')) {
              return this.triggerInvalidOpcode(cs, initialIp, `#UD: BSF/BSR en az 80386DX gerektirir @ ${this.formatLoc(cs, initialIp)}`);
            }
            const m = getModRM();
            const src = this.readRM(m, opSize, rex.present);
            if (mandatoryPrefix === 0xF3) {
              // TZCNT (BC) / LZCNT (BD)
              if (src === 0n) {
                this.writeReg(m.reg, opSize, BigInt(opSize), rex.present);
                this.flags.cf = true;
                this.flags.zf = false;
              } else {
                let cnt = 0;
                if (op2 === 0xBC) {
                  for (let i = 0; i < opSize; i++) {
                    if ((src >> BigInt(i)) & 1n) { cnt = i; break; }
                  }
                } else {
                  for (let i = opSize - 1; i >= 0; i--) {
                    if ((src >> BigInt(i)) & 1n) { cnt = (opSize - 1) - i; break; }
                  }
                }
                this.writeReg(m.reg, opSize, BigInt(cnt), rex.present);
                this.flags.cf = false;
                this.flags.zf = cnt === 0;
              }
              break;
            }
            if (src === 0n) {
              this.flags.zf = true;
            } else {
              this.flags.zf = false;
              let bitIdx = 0;
              if (op2 === 0xBC) {
                for (let i = 0; i < opSize; i++) {
                  if ((src >> BigInt(i)) & 1n) { bitIdx = i; break; }
                }
              } else {
                for (let i = opSize - 1; i >= 0; i--) {
                  if ((src >> BigInt(i)) & 1n) { bitIdx = i; break; }
                }
              }
              this.writeReg(m.reg, opSize, BigInt(bitIdx), rex.present);
            }
            break;
          }

          // 0x0F 0xBE / 0xBF: MOVSX r, r/m8 | r/m16 (80386+)
          case 0xBE:
          case 0xBF: {
            if (!isCpuAtLeast(this.arch, '80386')) {
              return this.triggerInvalidOpcode(cs, initialIp, `#UD: MOVSX en az 80386DX gerektirir @ ${this.formatLoc(cs, initialIp)}`);
            }
            const m = getModRM();
            const srcBits: 8 | 16 = op2 === 0xBE ? 8 : 16;
            const raw = this.readRM(m, srcBits, rex.present);
            const signed = toSignedBigInt(raw, srcBits);
            this.writeReg(m.reg, opSize, signed & opMask, rex.present);
            break;
          }

          // 0x0F 0xC0 / 0xC1: XADD r/m, r (80486+)
          case 0xC0:
          case 0xC1: {
            if (!isCpuAtLeast(this.arch, '80486')) {
              return this.triggerInvalidOpcode(cs, initialIp, `#UD: XADD en az 80486DX gerektirir @ ${this.formatLoc(cs, initialIp)}`);
            }
            const bits: 8 | 16 | 32 | 64 = op2 === 0xC0 ? 8 : opSize;
            const mask = (1n << BigInt(bits)) - 1n;
            const m = getModRM();
            const dest = this.readRM(m, bits, rex.present);
            const src = this.readReg(m.reg, bits, rex.present);
            const sum = (dest + src) & mask;
            this.flags.updateAddN(dest, src, sum, bits);
            this.writeReg(m.reg, bits, dest, rex.present);
            this.writeRM(m, bits, sum, rex.present);
            break;
          }

          // 0x0F 0xC7 /1: CMPXCHG8B (Pentium+) / CMPXCHG16B (x86_64 + REX.W)
          case 0xC7: {
            if (!isCpuAtLeast(this.arch, 'pentium')) {
              return this.triggerInvalidOpcode(cs, initialIp, `#UD: CMPXCHG8B en az Pentium gerektirir @ ${this.formatLoc(cs, initialIp)}`);
            }
            const m = getModRM();
            if (m.isReg && (m.reg === 6 || m.reg === 7) && hasCpuFeature(this.arch, 'RDRAND')) {
              const bits: 16 | 32 | 64 = rex.W ? 64 : (opSize === 16 ? 16 : 32);
              const hi = BigInt((Math.random() * 0x100000000) >>> 0);
              const lo = BigInt((Math.random() * 0x100000000) >>> 0);
              const rnd = ((hi << 32n) | lo) & (bits === 64 ? 0xFFFFFFFFFFFFFFFFn : bits === 32 ? 0xFFFFFFFFn : 0xFFFFn);
              this.writeReg(m.rm | (rex.B ? 8 : 0), bits, rnd, rex.present);
              this.flags.cf = true;
              this.flags.zf = false; this.flags.of = false; this.flags.sf = false; this.flags.pf = false; this.flags.af = false;
              break;
            }
            if ((m.reg & 7) !== 1 || m.isReg) {
              return this.triggerInvalidOpcode(cs, initialIp, `#UD: Geçersiz 0x0F 0xC7 /${m.reg & 7} @ ${this.formatLoc(cs, initialIp)}`);
            }
            if (this.arch === 'x86_64' && rex.W) {
              const memLo = this.readMemN(m.baseSegment, m.offset64, 64, true);
              const memHi = this.readMemN(m.baseSegment, (m.offset64 + 8n) & addrMask, 64, true);
              if (this.regs.rax === memLo && this.regs.rdx === memHi) {
                this.flags.zf = true;
                this.writeMemN(m.baseSegment, m.offset64, 64, this.regs.rbx, true);
                this.writeMemN(m.baseSegment, (m.offset64 + 8n) & addrMask, 64, this.regs.rcx, true);
              } else {
                this.flags.zf = false;
                this.regs.rax = memLo;
                this.regs.rdx = memHi;
              }
            } else {
              const memVal = this.readMemN(m.baseSegment, m.offset64, 64, true);
              const cur = (BigInt(this.regs.edx >>> 0) << 32n) | BigInt(this.regs.eax >>> 0);
              if (cur === memVal) {
                this.flags.zf = true;
                const repVal = (BigInt(this.regs.ecx >>> 0) << 32n) | BigInt(this.regs.ebx >>> 0);
                this.writeMemN(m.baseSegment, m.offset64, 64, repVal, true);
              } else {
                this.flags.zf = false;
                this.regs.setReg32ByIndex(0, Number(memVal & 0xFFFFFFFFn), this.arch);
                this.regs.setReg32ByIndex(2, Number((memVal >> 32n) & 0xFFFFFFFFn), this.arch);
              }
            }
            break;
          }

          // 0x0F 0xC8..0xCF: BSWAP r32/r64 (80486+)
          case 0xC8: case 0xC9: case 0xCA: case 0xCB:
          case 0xCC: case 0xCD: case 0xCE: case 0xCF: {
            if (!isCpuAtLeast(this.arch, '80486')) {
              return this.triggerInvalidOpcode(cs, initialIp, `#UD: BSWAP en az 80486DX gerektirir @ ${this.formatLoc(cs, initialIp)}`);
            }
            const regIdx = (rex.B ? 8 : 0) | (op2 & 7);
            if (opSize === 64) {
              const v = this.regs.getReg64ByIndex(regIdx);
              let swapped = 0n;
              for (let i = 0; i < 8; i++) {
                swapped |= ((v >> BigInt(i * 8)) & 0xFFn) << BigInt((7 - i) * 8);
              }
              this.regs.setReg64ByIndex(regIdx, swapped);
            } else {
              const v = this.regs.getReg32ByIndex(regIdx) >>> 0;
              const swapped = (((v & 0xFF) << 24) | ((v & 0xFF00) << 8) | ((v >>> 8) & 0xFF00) | ((v >>> 24) & 0xFF)) >>> 0;
              this.regs.setReg32ByIndex(regIdx, swapped, this.arch);
            }
            break;
          }

          default:
            if (executeSimd('0F', op2, makeSimdHelpers())) break;
            return this.triggerInvalidOpcode(cs, initialIp, `#UD: Geçersiz iki baytlı opcode 0x0F 0x${op2.toString(16).toUpperCase().padStart(2, '0')} @ ${this.formatLoc(cs, initialIp)}`);
        }

        this.setIp(currIp);
        return {
          halted,
          ipBefore: Number(initialIp & 0xFFFFFFFFn),
          ipAfter: Number(currIp & 0xFFFFFFFFn),
          ripBefore: initialIp,
          ripAfter: currIp,
          consoleText,
          waitingForInput,
        };
      }

      // x87 FPU ESC işlem kodları (D8–DF)
      if (opcode >= 0xD8 && opcode <= 0xDF) {
        if (!isCpuAtLeast(this.arch, '80486') && !this.fpuCoprocessor) {
          return this.triggerInvalidOpcode(cs, initialIp, `#UD: x87 FPU eşlik işlemcisi (8087/287/387) takılı değil @ ${this.formatLoc(cs, initialIp)}`);
        }
        const m = getModRM();
        const res = this.makeFpu(opSize === 16).execute(opcode, m, initialIp);
        if (res.fault) throw new CpuFaultError(res.fault.split(':')[0], res.fault);
        this.setIp(currIp);
        return {
          halted,
          ipBefore: Number(initialIp & 0xFFFFFFFFn),
          ipAfter: Number(currIp & 0xFFFFFFFFn),
          ripBefore: initialIp,
          ripAfter: currIp,
        };
      }

      // Main 1-byte opcode switch
      switch (opcode) {
        // NOP (or XCHG RAX/EAX, R8/R8D if REX.B in x86_64)
        case 0x90: {
          if (this.arch === 'x86_64' && rex.B) {
            const tmp = this.readReg(0, opSize, true);
            const other = this.readReg(8, opSize, true);
            this.writeReg(0, opSize, other, true);
            this.writeReg(8, opSize, tmp, true);
          }
          break;
        }

        // HLT
        case 0xF4:
          halted = true;
          break;

        // --- MOV Instructions ---
        case 0x88: { // MOV r/m8, r8
          const m = getModRM();
          const src = this.regs.getReg8ByIndex(m.reg, rex.present);
          this.writeRM8(m, src, rex.present);
          break;
        }
        case 0x89: { // MOV r/m, r
          const m = getModRM();
          const src = this.readReg(m.reg, opSize, rex.present);
          this.writeRM(m, opSize, src, rex.present);
          break;
        }
        case 0x8A: { // MOV r8, r/m8
          const m = getModRM();
          const src = this.readRM8(m, rex.present);
          this.regs.setReg8ByIndex(m.reg, src, rex.present);
          break;
        }
        case 0x8B: { // MOV r, r/m
          const m = getModRM();
          const src = this.readRM(m, opSize, rex.present);
          this.writeReg(m.reg, opSize, src, rex.present);
          break;
        }
        case 0x8C: { // MOV r/m16, Sreg
          const m = getModRM();
          const sregVal = this.regs.getSegRegByIndex(m.reg & 7);
          this.writeRM(m, m.isReg ? opSize : 16, BigInt(sregVal), rex.present);
          break;
        }
        case 0x8E: { // MOV Sreg, r/m16
          const m = getModRM();
          const val = Number(this.readRM(m, 16, rex.present));
          this.regs.setSegRegByIndex(m.reg & 7, val);
          break;
        }
        case 0xA0: { // MOV AL, [moffs8]
          const off = addrSize === 64 ? fetchQword() : addrSize === 32 ? BigInt(fetchDword()) : BigInt(fetchWord());
          const s = segOverride || 'DS';
          this.regs.al = Number(this.readMemN(s, off, 8, true));
          break;
        }
        case 0xA1: { // MOV AX/EAX/RAX, [moffs]
          const off = addrSize === 64 ? fetchQword() : addrSize === 32 ? BigInt(fetchDword()) : BigInt(fetchWord());
          const s = segOverride || 'DS';
          const val = this.readMemN(s, off, opSize, true);
          this.writeReg(0, opSize, val, rex.present);
          break;
        }
        case 0xA2: { // MOV [moffs8], AL
          const off = addrSize === 64 ? fetchQword() : addrSize === 32 ? BigInt(fetchDword()) : BigInt(fetchWord());
          const s = segOverride || 'DS';
          this.writeMemN(s, off, 8, BigInt(this.regs.al), true);
          break;
        }
        case 0xA3: { // MOV [moffs], AX/EAX/RAX
          const off = addrSize === 64 ? fetchQword() : addrSize === 32 ? BigInt(fetchDword()) : BigInt(fetchWord());
          const s = segOverride || 'DS';
          const val = this.readReg(0, opSize, rex.present);
          this.writeMemN(s, off, opSize, val, true);
          break;
        }
        case 0xB0: case 0xB1: case 0xB2: case 0xB3:
        case 0xB4: case 0xB5: case 0xB6: case 0xB7: { // MOV r8, imm8
          const regIdx = (rex.B ? 8 : 0) | (opcode & 7);
          const imm = fetchByte();
          this.regs.setReg8ByIndex(regIdx, imm, rex.present);
          break;
        }
        case 0xB8: case 0xB9: case 0xBA: case 0xBB:
        case 0xBC: case 0xBD: case 0xBE: case 0xBF: { // MOV r, imm (imm64 for REX.W)
          const regIdx = (rex.B ? 8 : 0) | (opcode & 7);
          const imm = opSize === 64 ? fetchQword() : opSize === 32 ? BigInt(fetchDword()) : BigInt(fetchWord());
          this.writeReg(regIdx, opSize, imm, rex.present);
          break;
        }
        case 0xC6: { // MOV r/m8, imm8 (C6 /0)
          const m = getModRM(1);
          const imm = fetchByte();
          if ((m.reg & 7) === 0) {
            this.writeRM8(m, imm, rex.present);
          } else {
            return this.triggerInvalidOpcode(cs, initialIp, `Invalid opcode extension C6 /${m.reg & 7} @ ${this.formatLoc(cs, initialIp)}`);
          }
          break;
        }
        case 0xC7: { // MOV r/m, imm (C7 /0)
          const immBytes = opSize === 16 ? 2 : 4;
          const m = getModRM(immBytes);
          const imm = fetchImmForOp(opSize);
          if ((m.reg & 7) === 0) {
            this.writeRM(m, opSize, imm, rex.present);
          } else {
            return this.triggerInvalidOpcode(cs, initialIp, `Invalid opcode extension C7 /${m.reg & 7} @ ${this.formatLoc(cs, initialIp)}`);
          }
          break;
        }

        // LEA reg, mem
        case 0x8D: {
          const m = getModRM();
          if (m.isReg) {
            return this.triggerInvalidOpcode(cs, initialIp, `LEA with register operand is invalid @ ${this.formatLoc(cs, initialIp)}`);
          }
          this.writeReg(m.reg, opSize, m.offset64 & opMask, rex.present);
          break;
        }

        // --- ARPL (80286..pentium) / MOVSXD (x86_64) ---
        case 0x63: {
          if (this.arch === 'x86_64') {
            const m = getModRM();
            const raw32 = this.readRM(m, 32, rex.present);
            if (rex.W) {
              const signed = toSignedBigInt(raw32, 32);
              this.writeReg(m.reg, 64, BigInt.asUintN(64, signed), rex.present);
            } else {
              this.writeReg(m.reg, 32, raw32, rex.present);
            }
          } else if (isCpuAtLeast(this.arch, '80286')) {
            const m = getModRM();
            const dest = Number(this.readRM(m, 16, false));
            const src = this.regs.getReg16ByIndex(m.reg & 7);
            if ((dest & 3) < (src & 3)) {
              this.flags.zf = true;
              this.writeRM16(m, (dest & ~3) | (src & 3));
            } else {
              this.flags.zf = false;
            }
          } else {
            return this.triggerInvalidOpcode(cs, initialIp, `#UD: ARPL en az 80286 gerektirir @ ${this.formatLoc(cs, initialIp)}`);
          }
          break;
        }

        // --- ADD ---
        case 0x00: {
          const m = getModRM();
          const a = BigInt(this.readRM8(m, rex.present));
          const b = BigInt(this.regs.getReg8ByIndex(m.reg, rex.present));
          const res = (a + b) & 0xFFn;
          this.flags.updateAddN(a, b, res, 8);
          this.writeRM8(m, Number(res), rex.present);
          break;
        }
        case 0x01: {
          const m = getModRM();
          const a = this.readRM(m, opSize, rex.present);
          const b = this.readReg(m.reg, opSize, rex.present);
          const res = (a + b) & opMask;
          this.flags.updateAddN(a, b, res, opSize);
          this.writeRM(m, opSize, res, rex.present);
          break;
        }
        case 0x02: {
          const m = getModRM();
          const a = BigInt(this.regs.getReg8ByIndex(m.reg, rex.present));
          const b = BigInt(this.readRM8(m, rex.present));
          const res = (a + b) & 0xFFn;
          this.flags.updateAddN(a, b, res, 8);
          this.regs.setReg8ByIndex(m.reg, Number(res), rex.present);
          break;
        }
        case 0x03: {
          const m = getModRM();
          const a = this.readReg(m.reg, opSize, rex.present);
          const b = this.readRM(m, opSize, rex.present);
          const res = (a + b) & opMask;
          this.flags.updateAddN(a, b, res, opSize);
          this.writeReg(m.reg, opSize, res, rex.present);
          break;
        }
        case 0x04: {
          const a = BigInt(this.regs.al);
          const b = BigInt(fetchByte());
          const res = (a + b) & 0xFFn;
          this.flags.updateAddN(a, b, res, 8);
          this.regs.al = Number(res);
          break;
        }
        case 0x05: {
          const a = this.readReg(0, opSize, rex.present);
          const b = fetchImmForOp(opSize);
          const res = (a + b) & opMask;
          this.flags.updateAddN(a, b, res, opSize);
          this.writeReg(0, opSize, res, rex.present);
          break;
        }

        // --- ADC ---
        case 0x10: {
          const m = getModRM();
          const a = BigInt(this.readRM8(m, rex.present));
          const b = BigInt(this.regs.getReg8ByIndex(m.reg, rex.present));
          const cIn = this.flags.cf ? 1n : 0n;
          const res = (a + b + cIn) & 0xFFn;
          this.flags.updateAddN(a, b, res, 8, cIn);
          this.writeRM8(m, Number(res), rex.present);
          break;
        }
        case 0x11: {
          const m = getModRM();
          const a = this.readRM(m, opSize, rex.present);
          const b = this.readReg(m.reg, opSize, rex.present);
          const cIn = this.flags.cf ? 1n : 0n;
          const res = (a + b + cIn) & opMask;
          this.flags.updateAddN(a, b, res, opSize, cIn);
          this.writeRM(m, opSize, res, rex.present);
          break;
        }
        case 0x12: {
          const m = getModRM();
          const a = BigInt(this.regs.getReg8ByIndex(m.reg, rex.present));
          const b = BigInt(this.readRM8(m, rex.present));
          const cIn = this.flags.cf ? 1n : 0n;
          const res = (a + b + cIn) & 0xFFn;
          this.flags.updateAddN(a, b, res, 8, cIn);
          this.regs.setReg8ByIndex(m.reg, Number(res), rex.present);
          break;
        }
        case 0x13: {
          const m = getModRM();
          const a = this.readReg(m.reg, opSize, rex.present);
          const b = this.readRM(m, opSize, rex.present);
          const cIn = this.flags.cf ? 1n : 0n;
          const res = (a + b + cIn) & opMask;
          this.flags.updateAddN(a, b, res, opSize, cIn);
          this.writeReg(m.reg, opSize, res, rex.present);
          break;
        }
        case 0x14: {
          const a = BigInt(this.regs.al);
          const b = BigInt(fetchByte());
          const cIn = this.flags.cf ? 1n : 0n;
          const res = (a + b + cIn) & 0xFFn;
          this.flags.updateAddN(a, b, res, 8, cIn);
          this.regs.al = Number(res);
          break;
        }
        case 0x15: {
          const a = this.readReg(0, opSize, rex.present);
          const b = fetchImmForOp(opSize);
          const cIn = this.flags.cf ? 1n : 0n;
          const res = (a + b + cIn) & opMask;
          this.flags.updateAddN(a, b, res, opSize, cIn);
          this.writeReg(0, opSize, res, rex.present);
          break;
        }

        // --- SUB ---
        case 0x28: {
          const m = getModRM();
          const a = BigInt(this.readRM8(m, rex.present));
          const b = BigInt(this.regs.getReg8ByIndex(m.reg, rex.present));
          const res = (a - b) & 0xFFn;
          this.flags.updateSubN(a, b, res, 8);
          this.writeRM8(m, Number(res), rex.present);
          break;
        }
        case 0x29: {
          const m = getModRM();
          const a = this.readRM(m, opSize, rex.present);
          const b = this.readReg(m.reg, opSize, rex.present);
          const res = (a - b) & opMask;
          this.flags.updateSubN(a, b, res, opSize);
          this.writeRM(m, opSize, res, rex.present);
          break;
        }
        case 0x2A: {
          const m = getModRM();
          const a = BigInt(this.regs.getReg8ByIndex(m.reg, rex.present));
          const b = BigInt(this.readRM8(m, rex.present));
          const res = (a - b) & 0xFFn;
          this.flags.updateSubN(a, b, res, 8);
          this.regs.setReg8ByIndex(m.reg, Number(res), rex.present);
          break;
        }
        case 0x2B: {
          const m = getModRM();
          const a = this.readReg(m.reg, opSize, rex.present);
          const b = this.readRM(m, opSize, rex.present);
          const res = (a - b) & opMask;
          this.flags.updateSubN(a, b, res, opSize);
          this.writeReg(m.reg, opSize, res, rex.present);
          break;
        }
        case 0x2C: {
          const a = BigInt(this.regs.al);
          const b = BigInt(fetchByte());
          const res = (a - b) & 0xFFn;
          this.flags.updateSubN(a, b, res, 8);
          this.regs.al = Number(res);
          break;
        }
        case 0x2D: {
          const a = this.readReg(0, opSize, rex.present);
          const b = fetchImmForOp(opSize);
          const res = (a - b) & opMask;
          this.flags.updateSubN(a, b, res, opSize);
          this.writeReg(0, opSize, res, rex.present);
          break;
        }

        // --- SBB ---
        case 0x18: {
          const m = getModRM();
          const a = BigInt(this.readRM8(m, rex.present));
          const b = BigInt(this.regs.getReg8ByIndex(m.reg, rex.present));
          const bIn = this.flags.cf ? 1n : 0n;
          const res = (a - b - bIn) & 0xFFn;
          this.flags.updateSubN(a, b, res, 8, bIn);
          this.writeRM8(m, Number(res), rex.present);
          break;
        }
        case 0x19: {
          const m = getModRM();
          const a = this.readRM(m, opSize, rex.present);
          const b = this.readReg(m.reg, opSize, rex.present);
          const bIn = this.flags.cf ? 1n : 0n;
          const res = (a - b - bIn) & opMask;
          this.flags.updateSubN(a, b, res, opSize, bIn);
          this.writeRM(m, opSize, res, rex.present);
          break;
        }
        case 0x1A: {
          const m = getModRM();
          const a = BigInt(this.regs.getReg8ByIndex(m.reg, rex.present));
          const b = BigInt(this.readRM8(m, rex.present));
          const bIn = this.flags.cf ? 1n : 0n;
          const res = (a - b - bIn) & 0xFFn;
          this.flags.updateSubN(a, b, res, 8, bIn);
          this.regs.setReg8ByIndex(m.reg, Number(res), rex.present);
          break;
        }
        case 0x1B: {
          const m = getModRM();
          const a = this.readReg(m.reg, opSize, rex.present);
          const b = this.readRM(m, opSize, rex.present);
          const bIn = this.flags.cf ? 1n : 0n;
          const res = (a - b - bIn) & opMask;
          this.flags.updateSubN(a, b, res, opSize, bIn);
          this.writeReg(m.reg, opSize, res, rex.present);
          break;
        }
        case 0x1C: {
          const a = BigInt(this.regs.al);
          const b = BigInt(fetchByte());
          const bIn = this.flags.cf ? 1n : 0n;
          const res = (a - b - bIn) & 0xFFn;
          this.flags.updateSubN(a, b, res, 8, bIn);
          this.regs.al = Number(res);
          break;
        }
        case 0x1D: {
          const a = this.readReg(0, opSize, rex.present);
          const b = fetchImmForOp(opSize);
          const bIn = this.flags.cf ? 1n : 0n;
          const res = (a - b - bIn) & opMask;
          this.flags.updateSubN(a, b, res, opSize, bIn);
          this.writeReg(0, opSize, res, rex.present);
          break;
        }

        // --- CMP ---
        case 0x38: {
          const m = getModRM();
          const a = BigInt(this.readRM8(m, rex.present));
          const b = BigInt(this.regs.getReg8ByIndex(m.reg, rex.present));
          const res = (a - b) & 0xFFn;
          this.flags.updateSubN(a, b, res, 8);
          break;
        }
        case 0x39: {
          const m = getModRM();
          const a = this.readRM(m, opSize, rex.present);
          const b = this.readReg(m.reg, opSize, rex.present);
          const res = (a - b) & opMask;
          this.flags.updateSubN(a, b, res, opSize);
          break;
        }
        case 0x3A: {
          const m = getModRM();
          const a = BigInt(this.regs.getReg8ByIndex(m.reg, rex.present));
          const b = BigInt(this.readRM8(m, rex.present));
          const res = (a - b) & 0xFFn;
          this.flags.updateSubN(a, b, res, 8);
          break;
        }
        case 0x3B: {
          const m = getModRM();
          const a = this.readReg(m.reg, opSize, rex.present);
          const b = this.readRM(m, opSize, rex.present);
          const res = (a - b) & opMask;
          this.flags.updateSubN(a, b, res, opSize);
          break;
        }
        case 0x3C: {
          const a = BigInt(this.regs.al);
          const b = BigInt(fetchByte());
          const res = (a - b) & 0xFFn;
          this.flags.updateSubN(a, b, res, 8);
          break;
        }
        case 0x3D: {
          const a = this.readReg(0, opSize, rex.present);
          const b = fetchImmForOp(opSize);
          const res = (a - b) & opMask;
          this.flags.updateSubN(a, b, res, opSize);
          break;
        }

        // --- Group 1: 0x80, 0x81, 0x82, 0x83 ---
        case 0x80:
        case 0x81:
        case 0x82:
        case 0x83: {
          const isByte = opcode === 0x80 || opcode === 0x82;
          const immBytes = isByte ? 1 : (opcode === 0x83 ? 1 : (opSize === 16 ? 2 : 4));
          const m = getModRM(immBytes);
          const bits: 8 | 16 | 32 | 64 = isByte ? 8 : opSize;
          const mask = (1n << BigInt(bits)) - 1n;

          let imm: bigint;
          if (isByte) {
            imm = BigInt(fetchByte());
          } else if (opcode === 0x81) {
            imm = fetchImmForOp(opSize);
          } else {
            imm = fetchImm8SignExt(opSize);
          }

          const a = this.readRM(m, bits, rex.present);
          let res = 0n;
          switch (m.reg & 7) {
            case 0: // ADD
              res = (a + imm) & mask;
              this.flags.updateAddN(a, imm, res, bits);
              this.writeRM(m, bits, res, rex.present);
              break;
            case 1: // OR
              res = (a | imm) & mask;
              this.flags.updateLogicN(res, bits);
              this.writeRM(m, bits, res, rex.present);
              break;
            case 2: { // ADC
              const cIn = this.flags.cf ? 1n : 0n;
              res = (a + imm + cIn) & mask;
              this.flags.updateAddN(a, imm, res, bits, cIn);
              this.writeRM(m, bits, res, rex.present);
              break;
            }
            case 3: { // SBB
              const bIn = this.flags.cf ? 1n : 0n;
              res = (a - imm - bIn) & mask;
              this.flags.updateSubN(a, imm, res, bits, bIn);
              this.writeRM(m, bits, res, rex.present);
              break;
            }
            case 4: // AND
              res = (a & imm) & mask;
              this.flags.updateLogicN(res, bits);
              this.writeRM(m, bits, res, rex.present);
              break;
            case 5: // SUB
              res = (a - imm) & mask;
              this.flags.updateSubN(a, imm, res, bits);
              this.writeRM(m, bits, res, rex.present);
              break;
            case 6: // XOR
              res = (a ^ imm) & mask;
              this.flags.updateLogicN(res, bits);
              this.writeRM(m, bits, res, rex.present);
              break;
            case 7: // CMP
              res = (a - imm) & mask;
              this.flags.updateSubN(a, imm, res, bits);
              break;
          }
          break;
        }

        // --- INC / DEC r16/r32 (0x40..0x4F, non-x86_64) ---
        case 0x40: case 0x41: case 0x42: case 0x43:
        case 0x44: case 0x45: case 0x46: case 0x47: {
          const regIdx = opcode & 7;
          const a = this.readReg(regIdx, opSize, false);
          const res = (a + 1n) & opMask;
          this.flags.updateIncN(a, res, opSize);
          this.writeReg(regIdx, opSize, res, false);
          break;
        }
        case 0x48: case 0x49: case 0x4A: case 0x4B:
        case 0x4C: case 0x4D: case 0x4E: case 0x4F: {
          const regIdx = opcode & 7;
          const a = this.readReg(regIdx, opSize, false);
          const res = (a - 1n) & opMask;
          this.flags.updateDecN(a, res, opSize);
          this.writeReg(regIdx, opSize, res, false);
          break;
        }

        // --- Group 4 (FE): 8-bit INC/DEC ---
        case 0xFE: {
          const m = getModRM();
          const a = BigInt(this.readRM8(m, rex.present));
          if ((m.reg & 7) === 0) {
            const res = (a + 1n) & 0xFFn;
            this.flags.updateIncN(a, res, 8);
            this.writeRM8(m, Number(res), rex.present);
          } else if ((m.reg & 7) === 1) {
            const res = (a - 1n) & 0xFFn;
            this.flags.updateDecN(a, res, 8);
            this.writeRM8(m, Number(res), rex.present);
          } else {
            return this.triggerInvalidOpcode(cs, initialIp, `Unsupported FE /${m.reg & 7} @ ${this.formatLoc(cs, initialIp)}`);
          }
          break;
        }

        // --- Group 5 (FF): INC/DEC/CALL/JMP/PUSH ---
        case 0xFF: {
          const m = getModRM();
          const ext = m.reg & 7;
          if (ext === 0) { // INC r/m
            const a = this.readRM(m, opSize, rex.present);
            const res = (a + 1n) & opMask;
            this.flags.updateIncN(a, res, opSize);
            this.writeRM(m, opSize, res, rex.present);
          } else if (ext === 1) { // DEC r/m
            const a = this.readRM(m, opSize, rex.present);
            const res = (a - 1n) & opMask;
            this.flags.updateDecN(a, res, opSize);
            this.writeRM(m, opSize, res, rex.present);
          } else if (ext === 2) { // CALL near indirect r/m
            const target = this.readRM(m, stackOpSize, rex.present);
            this.callDepth++;
            this.pushN(currIp, stackOpSize);
            currIp = this.maskIp(target);
          } else if (ext === 3) { // CALL far indirect m16:16 / m16:32 / m16:64
            if (m.isReg) {
              return { halted: true, error: `Invalid CALL FAR register operand @ ${this.formatLoc(cs, initialIp)}`, ipBefore: Number(initialIp & 0xFFFFFFFFn), ipAfter: Number(initialIp & 0xFFFFFFFFn) };
            }
            if (opSize === 16 && spec.wordBits === 16) {
              const segVal = this.regs.getByName(m.baseSegment);
              const targetIp = this.mem.readWord(segVal, m.offset, true);
              const targetCs = this.mem.readWord(segVal, (m.offset + 2) & 0xFFFF, true);
              this.callDepth++;
              this.push(this.regs.cs);
              this.push(Number(currIp & 0xFFFFn));
              this.regs.cs = targetCs;
              currIp = BigInt(targetIp);
            } else {
              const targetIp = this.readMemN(m.baseSegment, m.offset64, opSize, true);
              const targetCs = Number(this.readMemN(m.baseSegment, (m.offset64 + BigInt(opSize / 8)) & addrMask, 16, true));
              this.callDepth++;
              this.pushN(BigInt(this.regs.cs), stackOpSize);
              this.pushN(currIp, stackOpSize);
              this.regs.cs = targetCs;
              currIp = this.maskIp(targetIp);
            }
          } else if (ext === 4) { // JMP near indirect r/m
            const target = this.readRM(m, stackOpSize, rex.present);
            currIp = this.maskIp(target);
          } else if (ext === 5) { // JMP far indirect m16:16 / m16:32 / m16:64
            if (m.isReg) {
              return { halted: true, error: `Invalid JMP FAR register operand @ ${this.formatLoc(cs, initialIp)}`, ipBefore: Number(initialIp & 0xFFFFFFFFn), ipAfter: Number(initialIp & 0xFFFFFFFFn) };
            }
            if (opSize === 16 && spec.wordBits === 16) {
              const segVal = this.regs.getByName(m.baseSegment);
              const targetIp = this.mem.readWord(segVal, m.offset, true);
              const targetCs = this.mem.readWord(segVal, (m.offset + 2) & 0xFFFF, true);
              this.regs.cs = targetCs;
              currIp = BigInt(targetIp);
            } else {
              const targetIp = this.readMemN(m.baseSegment, m.offset64, opSize, true);
              const targetCs = Number(this.readMemN(m.baseSegment, (m.offset64 + BigInt(opSize / 8)) & addrMask, 16, true));
              this.regs.cs = targetCs;
              currIp = this.maskIp(targetIp);
            }
          } else if (ext === 6) { // PUSH r/m
            if (m.isReg && m.rm === 4 && !spec.quirks.pushOriginalSp) {
              const step = BigInt(stackOpSize / 8);
              const newSp = BigInt((this.regs.sp - Number(step)) & 0xFFFF);
              this.pushN(newSp, stackOpSize);
            } else {
              const val = this.readRM(m, stackOpSize, rex.present);
              this.pushN(val, stackOpSize);
            }
          } else {
            return this.triggerInvalidOpcode(cs, initialIp, `Unsupported FF /${ext} @ ${this.formatLoc(cs, initialIp)}`);
          }
          break;
        }

        // --- JMP near/short/far ---
        case 0xEB: {
          const rel = fetchRel8();
          currIp = this.maskIp(currIp + rel);
          break;
        }
        case 0xE9: {
          const rel = fetchRelForOp();
          currIp = this.maskIp(currIp + rel);
          break;
        }
        case 0xEA: { // JMP FAR ptr16:16/32 (rejected in x86_64 above)
          const targetIp = opSize === 16 ? BigInt(fetchWord()) : BigInt(fetchDword());
          const targetCs = fetchWord();
          this.regs.cs = targetCs;
          currIp = this.maskIp(targetIp);
          break;
        }

        // --- Jcc (70..7F) ---
        case 0x70: case 0x71: case 0x72: case 0x73:
        case 0x74: case 0x75: case 0x76: case 0x77:
        case 0x78: case 0x79: case 0x7A: case 0x7B:
        case 0x7C: case 0x7D: case 0x7E: case 0x7F: {
          const rel = fetchRel8();
          if (this.flags.evalCondition(opcode & 0x0F)) {
            currIp = this.maskIp(currIp + rel);
          }
          break;
        }

        case 0xE3: { // JCXZ / JECXZ / JRCXZ
          const rel = fetchRel8();
          if (getCountReg() === 0n) {
            currIp = this.maskIp(currIp + rel);
          }
          break;
        }

        // --- LOOP instructions ---
        case 0xE0: { // LOOPNE / LOOPNZ
          const rel = fetchRel8();
          const c = (getCountReg() - 1n) & addrMask;
          setCountReg(c);
          if (c !== 0n && !this.flags.zf) currIp = this.maskIp(currIp + rel);
          break;
        }
        case 0xE1: { // LOOPE / LOOPZ
          const rel = fetchRel8();
          const c = (getCountReg() - 1n) & addrMask;
          setCountReg(c);
          if (c !== 0n && this.flags.zf) currIp = this.maskIp(currIp + rel);
          break;
        }
        case 0xE2: { // LOOP
          const rel = fetchRel8();
          const c = (getCountReg() - 1n) & addrMask;
          setCountReg(c);
          if (c !== 0n) currIp = this.maskIp(currIp + rel);
          break;
        }

        // --- Logic: AND, OR, XOR, TEST ---
        case 0x20: {
          const m = getModRM();
          const res = BigInt(this.readRM8(m, rex.present) & this.regs.getReg8ByIndex(m.reg, rex.present));
          this.flags.updateLogicN(res, 8);
          this.writeRM8(m, Number(res), rex.present);
          break;
        }
        case 0x21: {
          const m = getModRM();
          const res = this.readRM(m, opSize, rex.present) & this.readReg(m.reg, opSize, rex.present);
          this.flags.updateLogicN(res, opSize);
          this.writeRM(m, opSize, res, rex.present);
          break;
        }
        case 0x22: {
          const m = getModRM();
          const res = BigInt(this.regs.getReg8ByIndex(m.reg, rex.present) & this.readRM8(m, rex.present));
          this.flags.updateLogicN(res, 8);
          this.regs.setReg8ByIndex(m.reg, Number(res), rex.present);
          break;
        }
        case 0x23: {
          const m = getModRM();
          const res = this.readReg(m.reg, opSize, rex.present) & this.readRM(m, opSize, rex.present);
          this.flags.updateLogicN(res, opSize);
          this.writeReg(m.reg, opSize, res, rex.present);
          break;
        }
        case 0x24: {
          const res = BigInt(this.regs.al & fetchByte());
          this.flags.updateLogicN(res, 8);
          this.regs.al = Number(res);
          break;
        }
        case 0x25: {
          const res = this.readReg(0, opSize, rex.present) & fetchImmForOp(opSize);
          this.flags.updateLogicN(res, opSize);
          this.writeReg(0, opSize, res, rex.present);
          break;
        }

        case 0x08: {
          const m = getModRM();
          const res = BigInt(this.readRM8(m, rex.present) | this.regs.getReg8ByIndex(m.reg, rex.present));
          this.flags.updateLogicN(res, 8);
          this.writeRM8(m, Number(res), rex.present);
          break;
        }
        case 0x09: {
          const m = getModRM();
          const res = this.readRM(m, opSize, rex.present) | this.readReg(m.reg, opSize, rex.present);
          this.flags.updateLogicN(res, opSize);
          this.writeRM(m, opSize, res, rex.present);
          break;
        }
        case 0x0A: {
          const m = getModRM();
          const res = BigInt(this.regs.getReg8ByIndex(m.reg, rex.present) | this.readRM8(m, rex.present));
          this.flags.updateLogicN(res, 8);
          this.regs.setReg8ByIndex(m.reg, Number(res), rex.present);
          break;
        }
        case 0x0B: {
          const m = getModRM();
          const res = this.readReg(m.reg, opSize, rex.present) | this.readRM(m, opSize, rex.present);
          this.flags.updateLogicN(res, opSize);
          this.writeReg(m.reg, opSize, res, rex.present);
          break;
        }
        case 0x0C: {
          const res = BigInt(this.regs.al | fetchByte());
          this.flags.updateLogicN(res, 8);
          this.regs.al = Number(res);
          break;
        }
        case 0x0D: {
          const res = this.readReg(0, opSize, rex.present) | fetchImmForOp(opSize);
          this.flags.updateLogicN(res, opSize);
          this.writeReg(0, opSize, res, rex.present);
          break;
        }

        case 0x30: {
          const m = getModRM();
          const res = BigInt(this.readRM8(m, rex.present) ^ this.regs.getReg8ByIndex(m.reg, rex.present));
          this.flags.updateLogicN(res, 8);
          this.writeRM8(m, Number(res), rex.present);
          break;
        }
        case 0x31: {
          const m = getModRM();
          const res = this.readRM(m, opSize, rex.present) ^ this.readReg(m.reg, opSize, rex.present);
          this.flags.updateLogicN(res, opSize);
          this.writeRM(m, opSize, res, rex.present);
          break;
        }
        case 0x32: {
          const m = getModRM();
          const res = BigInt(this.regs.getReg8ByIndex(m.reg, rex.present) ^ this.readRM8(m, rex.present));
          this.flags.updateLogicN(res, 8);
          this.regs.setReg8ByIndex(m.reg, Number(res), rex.present);
          break;
        }
        case 0x33: {
          const m = getModRM();
          const res = this.readReg(m.reg, opSize, rex.present) ^ this.readRM(m, opSize, rex.present);
          this.flags.updateLogicN(res, opSize);
          this.writeReg(m.reg, opSize, res, rex.present);
          break;
        }
        case 0x34: {
          const res = BigInt(this.regs.al ^ fetchByte());
          this.flags.updateLogicN(res, 8);
          this.regs.al = Number(res);
          break;
        }
        case 0x35: {
          const res = this.readReg(0, opSize, rex.present) ^ fetchImmForOp(opSize);
          this.flags.updateLogicN(res, opSize);
          this.writeReg(0, opSize, res, rex.present);
          break;
        }

        case 0x84: {
          const m = getModRM();
          const res = BigInt(this.readRM8(m, rex.present) & this.regs.getReg8ByIndex(m.reg, rex.present));
          this.flags.updateLogicN(res, 8);
          break;
        }
        case 0x85: {
          const m = getModRM();
          const res = this.readRM(m, opSize, rex.present) & this.readReg(m.reg, opSize, rex.present);
          this.flags.updateLogicN(res, opSize);
          break;
        }
        case 0xA8: {
          const res = BigInt(this.regs.al & fetchByte());
          this.flags.updateLogicN(res, 8);
          break;
        }
        case 0xA9: {
          const res = this.readReg(0, opSize, rex.present) & fetchImmForOp(opSize);
          this.flags.updateLogicN(res, opSize);
          break;
        }

        // --- Group 3 (F6 / F7) ---
        case 0xF6: {
          const m = getModRM();
          const ext = m.reg & 7;
          let imm = 0;
          if (ext === 0 || ext === 1) {
            imm = fetchByte();
            adjustRipAfterImm(m, 1);
          }
          const a = this.readRM8(m, rex.present);
          if (ext === 0 || ext === 1) {
            this.flags.updateLogic(a & imm, false);
          } else if (ext === 2) {
            this.writeRM8(m, (~a) & 0xFF, rex.present);
          } else if (ext === 3) {
            const res = (-a) & 0xFF;
            this.flags.updateNeg(a, res, false);
            this.writeRM8(m, res, rex.present);
          } else if (ext === 4) {
            const prod = this.regs.al * a;
            this.regs.ax = prod & 0xFFFF;
            const carry = (this.regs.ax & 0xFF00) !== 0;
            this.flags.cf = carry;
            this.flags.of = carry;
          } else if (ext === 5) {
            const s1 = (this.regs.al & 0x80) ? (this.regs.al - 256) : this.regs.al;
            const s2 = (a & 0x80) ? (a - 256) : a;
            const prod = s1 * s2;
            this.regs.ax = prod & 0xFFFF;
            const carry = prod < -128 || prod > 127;
            this.flags.cf = carry;
            this.flags.of = carry;
          } else if (ext === 6) {
            if (a === 0) return this.triggerDivideError(cs, initialIp, currIp);
            const quot = Math.floor(this.regs.ax / a);
            const rem = this.regs.ax % a;
            if (quot > 0xFF) return this.triggerDivideError(cs, initialIp, currIp);
            this.regs.al = quot & 0xFF;
            this.regs.ah = rem & 0xFF;
          } else if (ext === 7) {
            if (a === 0) return this.triggerDivideError(cs, initialIp, currIp);
            const num = (this.regs.ax & 0x8000) ? (this.regs.ax - 65536) : this.regs.ax;
            const den = (a & 0x80) ? (a - 256) : a;
            const quot = Math.trunc(num / den);
            const rem = num % den;
            if (quot < -128 || quot > 127) return this.triggerDivideError(cs, initialIp, currIp);
            this.regs.al = quot & 0xFF;
            this.regs.ah = rem & 0xFF;
          }
          break;
        }
        case 0xF7: {
          const m = getModRM();
          const ext = m.reg & 7;
          let imm = 0n;
          if (ext === 0 || ext === 1) {
            const immBytes = opSize === 16 ? 2 : 4;
            imm = fetchImmForOp(opSize);
            adjustRipAfterImm(m, immBytes);
          }
          const a = this.readRM(m, opSize, rex.present);
          if (ext === 0 || ext === 1) { // TEST
            this.flags.updateLogicN(a & imm, opSize);
          } else if (ext === 2) { // NOT
            this.writeRM(m, opSize, (~a) & opMask, rex.present);
          } else if (ext === 3) { // NEG
            const res = (-a) & opMask;
            this.flags.updateNegN(a, res, opSize);
            this.writeRM(m, opSize, res, rex.present);
          } else if (ext === 4) { // MUL
            const acc = this.readReg(0, opSize, rex.present);
            const prod = acc * a;
            const lo = prod & opMask;
            const hi = (prod >> BigInt(opSize)) & opMask;
            this.writeReg(0, opSize, lo, rex.present);
            this.writeReg(2, opSize, hi, rex.present);
            this.flags.cf = hi !== 0n;
            this.flags.of = hi !== 0n;
          } else if (ext === 5) { // IMUL
            const acc = toSignedBigInt(this.readReg(0, opSize, rex.present), opSize);
            const s2 = toSignedBigInt(a, opSize);
            const prod = acc * s2;
            const lo = prod & opMask;
            const hi = (prod >> BigInt(opSize)) & opMask;
            this.writeReg(0, opSize, lo, rex.present);
            this.writeReg(2, opSize, hi, rex.present);
            const trunc = toSignedBigInt(prod, opSize);
            this.flags.cf = prod !== trunc;
            this.flags.of = this.flags.cf;
          } else if (ext === 6) { // DIV
            if (a === 0n) return this.triggerDivideError(cs, initialIp, currIp);
            const lo = this.readReg(0, opSize, rex.present);
            const hi = this.readReg(2, opSize, rex.present);
            const num = (hi << BigInt(opSize)) | lo;
            const quot = num / a;
            const rem = num % a;
            if (quot > opMask) return this.triggerDivideError(cs, initialIp, currIp);
            this.writeReg(0, opSize, quot, rex.present);
            this.writeReg(2, opSize, rem, rex.present);
          } else if (ext === 7) { // IDIV
            if (a === 0n) return this.triggerDivideError(cs, initialIp, currIp);
            const lo = this.readReg(0, opSize, rex.present);
            const hi = this.readReg(2, opSize, rex.present);
            const num = toSignedBigInt((hi << BigInt(opSize)) | lo, opSize * 2);
            const den = toSignedBigInt(a, opSize);
            const quot = num / den;
            const rem = num % den;
            const minSigned = -(1n << BigInt(opSize - 1));
            const maxSigned = (1n << BigInt(opSize - 1)) - 1n;
            if (quot < minSigned || quot > maxSigned) {
              return this.triggerDivideError(cs, initialIp, currIp);
            }
            this.writeReg(0, opSize, quot & opMask, rex.present);
            this.writeReg(2, opSize, rem & opMask, rex.present);
          }
          break;
        }

        // --- IMUL r, r/m, imm (0x69, 0x6B — 80186+) ---
        case 0x69:
        case 0x6B: {
          if (!isCpuAtLeast(this.arch, '80186')) {
            return this.triggerInvalidOpcode(cs, initialIp, `#UD: 3-operand IMUL (0x${opcode.toString(16)}) en az 80186 gerektirir @ ${this.formatLoc(cs, initialIp)}`);
          }
          const immBytes = opcode === 0x6B ? 1 : (opSize === 16 ? 2 : 4);
          const m = getModRM(immBytes);
          const src = toSignedBigInt(this.readRM(m, opSize, rex.present), opSize);
          const immRaw = opcode === 0x6B ? fetchImm8SignExt(opSize) : fetchImmForOp(opSize);
          const immSigned = toSignedBigInt(immRaw, opSize);
          const exact = src * immSigned;
          const trunc = toSignedBigInt(exact, opSize);
          this.flags.cf = exact !== trunc;
          this.flags.of = this.flags.cf;
          this.writeReg(m.reg, opSize, exact & opMask, rex.present);
          break;
        }

        // --- Shifts & Rotates (C0, C1, D0, D1, D2, D3) ---
        case 0xC0:
        case 0xC1:
        case 0xD0:
        case 0xD1:
        case 0xD2:
        case 0xD3: {
          const isImm8 = opcode === 0xC0 || opcode === 0xC1;
          if (isImm8 && !spec.quirks.shiftImm8) {
            return this.triggerInvalidOpcode(cs, initialIp, `#UD: Anlık değerli kaydırma/döndürme (0xC0/0xC1) en az 80186 gerektirir @ ${this.formatLoc(cs, initialIp)}`);
          }
          const isByte = opcode === 0xC0 || opcode === 0xD0 || opcode === 0xD2;
          const bits: 8 | 16 | 32 | 64 = isByte ? 8 : opSize;
          const mask = (1n << BigInt(bits)) - 1n;
          const signBit = 1n << BigInt(bits - 1);

          const m = getModRM(isImm8 ? 1 : 0);
          const rawCount = isImm8 ? fetchByte() : (opcode === 0xD0 || opcode === 0xD1) ? 1 : this.regs.cl;
          const countMask = bits === 64 ? 0x3F : 0x1F;
          const count = spec.quirks.maskShiftCount ? (rawCount & countMask) : rawCount;

          if (count > 0) {
            let val = this.readRM(m, bits, rex.present);
            const ext = m.reg & 7;

            for (let i = 0; i < count; i++) {
              switch (ext) {
                case 0: { // ROL
                  const high = (val & signBit) !== 0n ? 1n : 0n;
                  val = ((val << 1n) | high) & mask;
                  this.flags.cf = high === 1n;
                  if (count === 1) this.flags.of = (((val & signBit) !== 0n ? 1n : 0n) !== high);
                  break;
                }
                case 1: { // ROR
                  const low = val & 1n;
                  val = (val >> 1n) | (low === 1n ? signBit : 0n);
                  this.flags.cf = low === 1n;
                  if (count === 1) {
                    const high = (val & signBit) !== 0n;
                    const nextHigh = (val & (signBit >> 1n)) !== 0n;
                    this.flags.of = high !== nextHigh;
                  }
                  break;
                }
                case 2: { // RCL
                  const high = (val & signBit) !== 0n ? 1n : 0n;
                  val = ((val << 1n) | (this.flags.cf ? 1n : 0n)) & mask;
                  this.flags.cf = high === 1n;
                  if (count === 1) this.flags.of = (((val & signBit) !== 0n ? 1n : 0n) !== high);
                  break;
                }
                case 3: { // RCR
                  const low = val & 1n;
                  val = (val >> 1n) | (this.flags.cf ? signBit : 0n);
                  this.flags.cf = low === 1n;
                  if (count === 1) {
                    const high = (val & signBit) !== 0n;
                    const nextHigh = (val & (signBit >> 1n)) !== 0n;
                    this.flags.of = high !== nextHigh;
                  }
                  break;
                }
                case 4: { // SHL / SAL
                  const high = (val & signBit) !== 0n;
                  val = (val << 1n) & mask;
                  this.flags.cf = high;
                  if (count === 1) this.flags.of = ((val & signBit) !== 0n) !== high;
                  break;
                }
                case 5: { // SHR
                  const low = (val & 1n) !== 0n;
                  const origMsb = (val & signBit) !== 0n;
                  val = val >> 1n;
                  this.flags.cf = low;
                  if (count === 1) this.flags.of = origMsb;
                  break;
                }
                case 7: { // SAR
                  const low = (val & 1n) !== 0n;
                  const high = val & signBit;
                  val = (val >> 1n) | high;
                  this.flags.cf = low;
                  if (count === 1) this.flags.of = false;
                  break;
                }
                default:
                  return this.triggerInvalidOpcode(cs, initialIp, `Unsupported shift op /${ext} @ ${this.formatLoc(cs, initialIp)}`);
              }
            }

            if (ext === 4 || ext === 5 || ext === 7) {
              this.flags.zf = val === 0n;
              this.flags.sf = (val & signBit) !== 0n;
              this.flags.pf = computeParity(Number(val & 0xFFn));
            }
            this.writeRM(m, bits, val, rex.present);
          }
          break;
        }

        // --- XCHG ---
        case 0x86: {
          const m = getModRM();
          const a = this.readRM8(m, rex.present);
          const b = this.regs.getReg8ByIndex(m.reg, rex.present);
          this.writeRM8(m, b, rex.present);
          this.regs.setReg8ByIndex(m.reg, a, rex.present);
          break;
        }
        case 0x87: {
          const m = getModRM();
          const a = this.readRM(m, opSize, rex.present);
          const b = this.readReg(m.reg, opSize, rex.present);
          this.writeRM(m, opSize, b, rex.present);
          this.writeReg(m.reg, opSize, a, rex.present);
          break;
        }
        case 0x91: case 0x92: case 0x93: case 0x94:
        case 0x95: case 0x96: case 0x97: {
          const regIdx = (rex.B ? 8 : 0) | (opcode & 7);
          const tmp = this.readReg(0, opSize, rex.present);
          this.writeReg(0, opSize, this.readReg(regIdx, opSize, rex.present), rex.present);
          this.writeReg(regIdx, opSize, tmp, rex.present);
          break;
        }

        // --- PUSH / POP ---
        case 0x50: case 0x51: case 0x52: case 0x53:
        case 0x54: case 0x55: case 0x56: case 0x57: {
          const regIdx = (rex.B ? 8 : 0) | (opcode & 7);
          if (regIdx === 4 && !spec.quirks.pushOriginalSp) {
            // 8086 / 80186 hardware quirk: PUSH SP pushes decremented SP
            const newSp = BigInt((this.regs.sp - 2) & 0xFFFF);
            this.pushN(newSp, stackOpSize);
          } else {
            this.pushN(this.readReg(regIdx, stackOpSize, rex.present), stackOpSize);
          }
          break;
        }
        case 0x58: case 0x59: case 0x5A: case 0x5B:
        case 0x5C: case 0x5D: case 0x5E: case 0x5F: {
          const regIdx = (rex.B ? 8 : 0) | (opcode & 7);
          this.writeReg(regIdx, stackOpSize, this.popN(stackOpSize), rex.present);
          break;
        }
        case 0x8F: { // POP r/m
          const m = getModRM();
          if ((m.reg & 7) === 0) {
            const val = this.popN(stackOpSize);
            this.writeRM(m, stackOpSize, val, rex.present);
          } else {
            return this.triggerInvalidOpcode(cs, initialIp, `Unsupported 8F /${m.reg & 7} @ ${this.formatLoc(cs, initialIp)}`);
          }
          break;
        }
        case 0x68: { // PUSH imm16/32 (80186+)
          if (!isCpuAtLeast(this.arch, '80186')) {
            return this.triggerInvalidOpcode(cs, initialIp, `#UD: PUSH imm16/32 (0x68) en az 80186 gerektirir @ ${this.formatLoc(cs, initialIp)}`);
          }
          const imm = stackOpSize === 16 ? BigInt(fetchWord()) : BigInt.asUintN(stackOpSize, BigInt(fetchDword() >> 0));
          this.pushN(imm, stackOpSize);
          break;
        }
        case 0x6A: { // PUSH imm8 (80186+)
          if (!isCpuAtLeast(this.arch, '80186')) {
            return this.triggerInvalidOpcode(cs, initialIp, `#UD: PUSH imm8 (0x6A) en az 80186 gerektirir @ ${this.formatLoc(cs, initialIp)}`);
          }
          const imm = fetchImm8SignExt(stackOpSize);
          this.pushN(imm, stackOpSize);
          break;
        }
        case 0x06: this.pushN(BigInt(this.regs.es), stackOpSize); break;
        case 0x07: this.regs.es = Number(this.popN(stackOpSize) & 0xFFFFn); break;
        case 0x0E: this.pushN(BigInt(this.regs.cs), stackOpSize); break;
        case 0x16: this.pushN(BigInt(this.regs.ss), stackOpSize); break;
        case 0x17: this.regs.ss = Number(this.popN(stackOpSize) & 0xFFFFn); break;
        case 0x1E: this.pushN(BigInt(this.regs.ds), stackOpSize); break;
        case 0x1F: this.regs.ds = Number(this.popN(stackOpSize) & 0xFFFFn); break;

        // PUSHA / PUSHAD (0x60) & POPA / POPAD (0x61) — 80186..pentium
        case 0x60: {
          if (!isCpuAtLeast(this.arch, '80186')) {
            return this.triggerInvalidOpcode(cs, initialIp, `#UD: PUSHA komutu seçili işlemci mimarisinde (${spec.label}) mevcut değildir! En az Intel 80186 gerektirir.`);
          }
          const bits: 16 | 32 = opSize === 32 ? 32 : 16;
          const oldSp = this.readReg(4, bits, false);
          for (let i = 0; i < 8; i++) {
            this.pushN(i === 4 ? oldSp : this.readReg(i, bits, false), bits);
          }
          break;
        }
        case 0x61: {
          if (!isCpuAtLeast(this.arch, '80186')) {
            return this.triggerInvalidOpcode(cs, initialIp, `#UD: POPA komutu seçili işlemci mimarisinde (${spec.label}) mevcut değildir! En az Intel 80186 gerektirir.`);
          }
          const bits: 16 | 32 = opSize === 32 ? 32 : 16;
          for (let i = 7; i >= 0; i--) {
            const v = this.popN(bits);
            if (i !== 4) this.writeReg(i, bits, v, false);
          }
          break;
        }

        // BOUND r, m (0x62 — 80186..pentium)
        case 0x62: {
          if (!isCpuAtLeast(this.arch, '80186')) {
            return this.triggerInvalidOpcode(cs, initialIp, `#UD: BOUND komutu en az Intel 80186 gerektirir @ ${this.formatLoc(cs, initialIp)}`);
          }
          const m = getModRM();
          if (m.isReg) {
            return this.triggerInvalidOpcode(cs, initialIp, `#UD: BOUND register operand @ ${this.formatLoc(cs, initialIp)}`);
          }
          const bits: 16 | 32 = opSize === 32 ? 32 : 16;
          const idxVal = toSignedBigInt(this.readReg(m.reg, bits, false), bits);
          const lower = toSignedBigInt(this.readMemN(m.baseSegment, m.offset64, bits, true), bits);
          const upper = toSignedBigInt(this.readMemN(m.baseSegment, (m.offset64 + BigInt(bits / 8)) & addrMask, bits, true), bits);
          if (idxVal < lower || idxVal > upper) {
            return this.triggerBoundException(cs, initialIp, currIp);
          }
          break;
        }

        // ENTER imm16, imm8 (0xC8) / LEAVE (0xC9) — 80186+
        case 0xC8: {
          if (!isCpuAtLeast(this.arch, '80186')) {
            return this.triggerInvalidOpcode(cs, initialIp, `#UD: ENTER komutu en az Intel 80186 gerektirir @ ${this.formatLoc(cs, initialIp)}`);
          }
          const allocSize = BigInt(fetchWord());
          const nestingLevel = fetchByte() & 0x1F;
          this.pushN(this.readReg(5, stackOpSize, false), stackOpSize); // push BP/EBP/RBP
          const frameTemp = this.readReg(4, stackOpSize, false);
          if (nestingLevel > 0) {
            let bp = this.readReg(5, stackOpSize, false);
            const step = BigInt(stackOpSize / 8);
            for (let i = 1; i < nestingLevel; i++) {
              bp = (bp - step) & ((1n << BigInt(stackOpSize)) - 1n);
              this.pushN(this.readMemN('SS', bp, stackOpSize, true), stackOpSize);
            }
            this.pushN(frameTemp, stackOpSize);
          }
          this.writeReg(5, stackOpSize, frameTemp, false);
          this.writeReg(4, stackOpSize, (frameTemp - allocSize) & ((1n << BigInt(stackOpSize)) - 1n), false);
          break;
        }
        case 0xC9: {
          if (!isCpuAtLeast(this.arch, '80186')) {
            return this.triggerInvalidOpcode(cs, initialIp, `#UD: LEAVE komutu en az Intel 80186 gerektirir @ ${this.formatLoc(cs, initialIp)}`);
          }
          const bpVal = this.readReg(5, stackOpSize, false);
          this.writeReg(4, stackOpSize, bpVal, false);
          this.writeReg(5, stackOpSize, this.popN(stackOpSize), false);
          break;
        }

        // PUSHF/PUSHFD/PUSHFQ & POPF/POPFD/POPFQ
        case 0x9C: {
          if (stackOpSize === 64) this.pushN(this.flags.toQword(), 64);
          else if (stackOpSize === 32) this.pushN(BigInt(this.flags.toDword(this.arch)), 32);
          else this.pushN(BigInt(this.flags.toWord(this.arch)), 16);
          break;
        }
        case 0x9D: {
          const val = this.popN(stackOpSize);
          if (stackOpSize === 64) this.flags.fromQword(val);
          else if (stackOpSize === 32) this.flags.fromDword(Number(val & 0xFFFFFFFFn), this.arch);
          else this.flags.fromWord(Number(val & 0xFFFFn), this.arch);
          break;
        }

        // CALL / RET / IRET
        case 0xE8: {
          const rel = (has0x66 && !rex.W) ? fetchRel16() : (spec.wordBits === 16 ? fetchRel16() : fetchRel32());
          this.callDepth++;
          this.pushN(currIp, stackOpSize);
          currIp = this.maskIp(currIp + rel);
          break;
        }
        case 0x9A: {
          const targetIp = opSize === 16 ? BigInt(fetchWord()) : BigInt(fetchDword());
          const targetCs = fetchWord();
          this.callDepth++;
          this.pushN(BigInt(this.regs.cs), stackOpSize);
          this.pushN(currIp, stackOpSize);
          this.regs.cs = targetCs;
          currIp = this.maskIp(targetIp);
          break;
        }
        case 0xC3: {
          if (this.callDepth > 0) {
            this.callDepth--;
            currIp = this.maskIp(this.popN(stackOpSize));
          } else {
            halted = true;
            currIp = initialIp;
            consoleText = '[Program RET komutuyla başarıyla sonlandı]';
          }
          break;
        }
        case 0xC2: {
          const imm = BigInt(fetchWord());
          if (this.callDepth > 0) {
            this.callDepth--;
            currIp = this.maskIp(this.popN(stackOpSize));
            const curSp = this.readReg(4, stackOpSize, false);
            this.writeReg(4, stackOpSize, curSp + imm, false);
          } else {
            halted = true;
            currIp = initialIp;
            consoleText = '[Program RET komutuyla başarıyla sonlandı]';
          }
          break;
        }
        case 0xCB: {
          if (this.callDepth > 0) this.callDepth--;
          currIp = this.maskIp(this.popN(stackOpSize));
          this.regs.cs = Number(this.popN(stackOpSize) & 0xFFFFn);
          break;
        }
        case 0xCA: {
          const imm = BigInt(fetchWord());
          if (this.callDepth > 0) this.callDepth--;
          currIp = this.maskIp(this.popN(stackOpSize));
          this.regs.cs = Number(this.popN(stackOpSize) & 0xFFFFn);
          const curSp = this.readReg(4, stackOpSize, false);
          this.writeReg(4, stackOpSize, curSp + imm, false);
          break;
        }
        case 0xCF: { // IRET / IRETD / IRETQ
          currIp = this.maskIp(this.popN(stackOpSize));
          this.regs.cs = Number(this.popN(stackOpSize) & 0xFFFFn);
          const flVal = this.popN(stackOpSize);
          if (stackOpSize === 64) {
            this.flags.fromQword(flVal);
            // x86-64 IRETQ also pops RSP and SS
            const newRsp = this.popN(64);
            const newSs = Number(this.popN(64) & 0xFFFFn);
            this.regs.rsp = newRsp;
            this.regs.ss = newSs;
          } else if (stackOpSize === 32) {
            this.flags.fromDword(Number(flVal & 0xFFFFFFFFn), this.arch);
          } else {
            this.flags.fromWord(Number(flVal & 0xFFFFn), this.arch);
          }
          break;
        }

        // --- Flag Operations ---
        case 0xF8: this.flags.cf = false; break;
        case 0xF9: this.flags.cf = true; break;
        case 0xF5: this.flags.cf = !this.flags.cf; break;
        case 0xFC: this.flags.df = false; break;
        case 0xFD: this.flags.df = true; break;
        case 0xFA: this.flags.if = false; break;
        case 0xFB: this.flags.if = true; break;

        // --- Data Conversions & Specials ---
        case 0x98: { // CBW / CWDE / CDQE
          if (opSize === 64) {
            const signed = toSignedBigInt(BigInt(this.regs.eax >>> 0), 32);
            this.regs.rax = BigInt.asUintN(64, signed);
          } else if (opSize === 32) {
            const signed = (this.regs.ax & 0x8000) ? (this.regs.ax | 0xFFFF0000) : this.regs.ax;
            this.regs.setReg32ByIndex(0, signed >>> 0, this.arch);
          } else {
            this.regs.ah = (this.regs.al & 0x80) ? 0xFF : 0x00;
          }
          break;
        }
        case 0x99: { // CWD / CDQ / CQO
          if (opSize === 64) {
            this.regs.rdx = (this.regs.rax & (1n << 63n)) !== 0n ? 0xFFFFFFFFFFFFFFFFn : 0n;
          } else if (opSize === 32) {
            this.regs.setReg32ByIndex(2, (this.regs.eax & 0x80000000) ? 0xFFFFFFFF : 0, this.arch);
          } else {
            this.regs.dx = (this.regs.ax & 0x8000) ? 0xFFFF : 0x0000;
          }
          break;
        }
        case 0x9F: this.regs.ah = this.flags.toLowByte(); break;
        case 0x9E: this.flags.fromLowByte(this.regs.ah); break;
        case 0xD7: { // XLAT / XLATB
          const s = segOverride || 'DS';
          const base = addrSize === 64 ? this.regs.rbx : addrSize === 32 ? BigInt(this.regs.ebx >>> 0) : BigInt(this.regs.bx);
          const targetOff = (base + BigInt(this.regs.al)) & addrMask;
          this.regs.al = Number(this.readMemN(s, targetOff, 8, true));
          break;
        }
        case 0x9B: { // WAIT / FWAIT: bekleyen maskelenmemiş FPU istisnası → #MF
          const w = this.makeFpu(opSize === 16).wait();
          if (w.fault) throw new CpuFaultError('#MF', w.fault);
          break;
        }

        // --- BCD Adjust (rejected in x86_64 above) ---
        case 0x27: {
          let al = this.regs.al;
          const oldAl = al;
          const oldCf = this.flags.cf;
          if ((al & 0x0F) > 9 || this.flags.af) {
            al = (al + 6) & 0xFF;
            this.flags.af = true;
          } else {
            this.flags.af = false;
          }
          if (oldAl > 0x99 || oldCf) {
            al = (al + 0x60) & 0xFF;
            this.flags.cf = true;
          } else {
            this.flags.cf = false;
          }
          this.regs.al = al;
          this.flags.zf = al === 0;
          this.flags.sf = (al & 0x80) !== 0;
          this.flags.pf = computeParity(al);
          break;
        }
        case 0x2F: {
          let al = this.regs.al;
          const oldAl = al;
          const oldCf = this.flags.cf;
          if ((al & 0x0F) > 9 || this.flags.af) {
            al = (al - 6) & 0xFF;
            this.flags.af = true;
          } else {
            this.flags.af = false;
          }
          if (oldAl > 0x99 || oldCf) {
            al = (al - 0x60) & 0xFF;
            this.flags.cf = true;
          } else {
            this.flags.cf = false;
          }
          this.regs.al = al;
          this.flags.zf = al === 0;
          this.flags.sf = (al & 0x80) !== 0;
          this.flags.pf = computeParity(al);
          break;
        }
        case 0x37: {
          if ((this.regs.al & 0x0F) > 9 || this.flags.af) {
            this.regs.al = (this.regs.al + 6) & 0x0F;
            this.regs.ah = (this.regs.ah + 1) & 0xFF;
            this.flags.af = true;
            this.flags.cf = true;
          } else {
            this.regs.al = this.regs.al & 0x0F;
            this.flags.af = false;
            this.flags.cf = false;
          }
          break;
        }
        case 0x3F: {
          if ((this.regs.al & 0x0F) > 9 || this.flags.af) {
            this.regs.al = (this.regs.al - 6) & 0x0F;
            this.regs.ah = (this.regs.ah - 1) & 0xFF;
            this.flags.af = true;
            this.flags.cf = true;
          } else {
            this.regs.al = this.regs.al & 0x0F;
            this.flags.af = false;
            this.flags.cf = false;
          }
          break;
        }
        case 0xD4: {
          const base = fetchByte();
          if (base === 0) return this.triggerDivideError(cs, initialIp, currIp);
          this.regs.ah = Math.floor(this.regs.al / base) & 0xFF;
          this.regs.al = (this.regs.al % base) & 0xFF;
          this.flags.zf = this.regs.al === 0;
          this.flags.sf = (this.regs.al & 0x80) !== 0;
          this.flags.pf = computeParity(this.regs.al);
          break;
        }
        case 0xD5: {
          const base = fetchByte();
          this.regs.al = ((this.regs.ah * base) + this.regs.al) & 0xFF;
          this.regs.ah = 0;
          this.flags.zf = this.regs.al === 0;
          this.flags.sf = (this.regs.al & 0x80) !== 0;
          this.flags.pf = computeParity(this.regs.al);
          break;
        }

        // --- Pointer Loading (LDS, LES) ---
        case 0xC5: {
          const m = getModRM();
          if (m.isReg) return this.triggerInvalidOpcode(cs, initialIp, `Invalid LDS operand @ ${this.formatLoc(cs, initialIp)}`);
          const offVal = this.readMemN(m.baseSegment, m.offset64, opSize, true);
          const seg = Number(this.readMemN(m.baseSegment, (m.offset64 + BigInt(opSize / 8)) & addrMask, 16, true));
          this.writeReg(m.reg, opSize, offVal, false);
          this.regs.ds = seg;
          break;
        }
        case 0xC4: {
          const m = getModRM();
          if (m.isReg) return this.triggerInvalidOpcode(cs, initialIp, `Invalid LES operand @ ${this.formatLoc(cs, initialIp)}`);
          const offVal = this.readMemN(m.baseSegment, m.offset64, opSize, true);
          const seg = Number(this.readMemN(m.baseSegment, (m.offset64 + BigInt(opSize / 8)) & addrMask, 16, true));
          this.writeReg(m.reg, opSize, offVal, false);
          this.regs.es = seg;
          break;
        }

        // --- String Operations (A4..A7, AA..AF) ---
        case 0xA4:
        case 0xA5: {
          const bits: 8 | 16 | 32 | 64 = opcode === 0xA4 ? 8 : opSize;
          const step = BigInt(bits / 8) * (this.flags.df ? -1n : 1n);
          const s = segOverride || 'DS';
          const doOne = () => {
            const si = getIndexPtr(6);
            const di = getIndexPtr(7);
            const val = this.readMemN(s, si, bits, true);
            this.writeMemN('ES', di, bits, val, true);
            setIndexPtr(6, (si + step) & addrMask);
            setIndexPtr(7, (di + step) & addrMask);
          };
          if (repPrefix === 'REP') {
            let cnt = getCountReg();
            while (cnt > 0n) {
              doOne();
              cnt = (cnt - 1n) & addrMask;
              setCountReg(cnt);
            }
          } else {
            doOne();
          }
          break;
        }
        case 0xA6:
        case 0xA7: {
          const bits: 8 | 16 | 32 | 64 = opcode === 0xA6 ? 8 : opSize;
          const mask = (1n << BigInt(bits)) - 1n;
          const step = BigInt(bits / 8) * (this.flags.df ? -1n : 1n);
          const s = segOverride || 'DS';
          const doOne = () => {
            const si = getIndexPtr(6);
            const di = getIndexPtr(7);
            const a = this.readMemN(s, si, bits, true);
            const b = this.readMemN('ES', di, bits, true);
            this.flags.updateSubN(a, b, (a - b) & mask, bits);
            setIndexPtr(6, (si + step) & addrMask);
            setIndexPtr(7, (di + step) & addrMask);
          };
          if (repPrefix === 'REP') {
            let cnt = getCountReg();
            while (cnt > 0n) {
              doOne();
              cnt = (cnt - 1n) & addrMask;
              setCountReg(cnt);
              if (!this.flags.zf) break;
            }
          } else if (repPrefix === 'REPNZ') {
            let cnt = getCountReg();
            while (cnt > 0n) {
              doOne();
              cnt = (cnt - 1n) & addrMask;
              setCountReg(cnt);
              if (this.flags.zf) break;
            }
          } else {
            doOne();
          }
          break;
        }
        case 0xAA:
        case 0xAB: {
          const bits: 8 | 16 | 32 | 64 = opcode === 0xAA ? 8 : opSize;
          const step = BigInt(bits / 8) * (this.flags.df ? -1n : 1n);
          const doOne = () => {
            const di = getIndexPtr(7);
            const val = this.readReg(0, bits, false);
            this.writeMemN('ES', di, bits, val, true);
            setIndexPtr(7, (di + step) & addrMask);
          };
          if (repPrefix === 'REP') {
            let cnt = getCountReg();
            while (cnt > 0n) {
              doOne();
              cnt = (cnt - 1n) & addrMask;
              setCountReg(cnt);
            }
          } else {
            doOne();
          }
          break;
        }
        case 0xAC:
        case 0xAD: {
          const bits: 8 | 16 | 32 | 64 = opcode === 0xAC ? 8 : opSize;
          const step = BigInt(bits / 8) * (this.flags.df ? -1n : 1n);
          const s = segOverride || 'DS';
          const doOne = () => {
            const si = getIndexPtr(6);
            const val = this.readMemN(s, si, bits, true);
            this.writeReg(0, bits, val, false);
            setIndexPtr(6, (si + step) & addrMask);
          };
          if (repPrefix === 'REP') {
            let cnt = getCountReg();
            while (cnt > 0n) {
              doOne();
              cnt = (cnt - 1n) & addrMask;
              setCountReg(cnt);
            }
          } else {
            doOne();
          }
          break;
        }
        case 0xAE:
        case 0xAF: {
          const bits: 8 | 16 | 32 | 64 = opcode === 0xAE ? 8 : opSize;
          const mask = (1n << BigInt(bits)) - 1n;
          const step = BigInt(bits / 8) * (this.flags.df ? -1n : 1n);
          const doOne = () => {
            const di = getIndexPtr(7);
            const a = this.readReg(0, bits, false);
            const b = this.readMemN('ES', di, bits, true);
            this.flags.updateSubN(a, b, (a - b) & mask, bits);
            setIndexPtr(7, (di + step) & addrMask);
          };
          if (repPrefix === 'REP') {
            let cnt = getCountReg();
            while (cnt > 0n) {
              doOne();
              cnt = (cnt - 1n) & addrMask;
              setCountReg(cnt);
              if (!this.flags.zf) break;
            }
          } else if (repPrefix === 'REPNZ') {
            let cnt = getCountReg();
            while (cnt > 0n) {
              doOne();
              cnt = (cnt - 1n) & addrMask;
              setCountReg(cnt);
              if (this.flags.zf) break;
            }
          } else {
            doOne();
          }
          break;
        }

        // --- String I/O (INSB/INSW/INSD 0x6C/6D, OUTSB/OUTSW/OUTSD 0x6E/6F — 80186+) ---
        case 0x6C:
        case 0x6D: {
          if (!isCpuAtLeast(this.arch, '80186')) {
            return this.triggerInvalidOpcode(cs, initialIp, `#UD: INSB/INSW komutu en az Intel 80186 gerektirir @ ${this.formatLoc(cs, initialIp)}`);
          }
          const bits: 8 | 16 | 32 = opcode === 0x6C ? 8 : (opSize === 16 ? 16 : 32);
          const step = BigInt(bits / 8) * (this.flags.df ? -1n : 1n);
          const port = this.regs.dx;
          const doOne = () => {
            const di = getIndexPtr(7);
            const val = bits === 8 ? BigInt(this.io.readByte(port)) : bits === 16 ? BigInt(this.io.readWord(port)) : BigInt(this.io.readDword(port));
            this.writeMemN('ES', di, bits, val, true);
            setIndexPtr(7, (di + step) & addrMask);
          };
          if (repPrefix === 'REP') {
            let cnt = getCountReg();
            while (cnt > 0n) { doOne(); cnt = (cnt - 1n) & addrMask; setCountReg(cnt); }
          } else {
            doOne();
          }
          break;
        }
        case 0x6E:
        case 0x6F: {
          if (!isCpuAtLeast(this.arch, '80186')) {
            return this.triggerInvalidOpcode(cs, initialIp, `#UD: OUTSB/OUTSW komutu en az Intel 80186 gerektirir @ ${this.formatLoc(cs, initialIp)}`);
          }
          const bits: 8 | 16 | 32 = opcode === 0x6E ? 8 : (opSize === 16 ? 16 : 32);
          const step = BigInt(bits / 8) * (this.flags.df ? -1n : 1n);
          const s = segOverride || 'DS';
          const port = this.regs.dx;
          const doOne = () => {
            const si = getIndexPtr(6);
            const val = Number(this.readMemN(s, si, bits, true));
            if (bits === 8) this.io.writeByte(port, val);
            else if (bits === 16) this.io.writeWord(port, val);
            else this.io.writeDword(port, val);
            setIndexPtr(6, (si + step) & addrMask);
          };
          if (repPrefix === 'REP') {
            let cnt = getCountReg();
            while (cnt > 0n) { doOne(); cnt = (cnt - 1n) & addrMask; setCountReg(cnt); }
          } else {
            doOne();
          }
          break;
        }

        // --- Port I/O (IN / OUT) ---
        case 0xE4: {
          const port = fetchByte();
          const val = this.io.readByte(port);
          this.regs.al = val;
          consoleText = `[IN Port 0x${port.toString(16).toUpperCase().padStart(2, '0')}] -> 0x${val.toString(16).toUpperCase().padStart(2, '0')}`;
          break;
        }
        case 0xE5: {
          const port = fetchByte();
          if (opSize >= 32) {
            const val = this.io.readDword(port);
            this.regs.setReg32ByIndex(0, val, this.arch);
            consoleText = `[IN Port 0x${port.toString(16).toUpperCase().padStart(2, '0')}] -> 0x${val.toString(16).toUpperCase().padStart(8, '0')}`;
          } else {
            const val = this.io.readWord(port);
            this.regs.ax = val;
            consoleText = `[IN Port 0x${port.toString(16).toUpperCase().padStart(2, '0')}] -> 0x${val.toString(16).toUpperCase().padStart(4, '0')}`;
          }
          break;
        }
        case 0xE6: {
          const port = fetchByte();
          const val = this.regs.al;
          this.io.writeByte(port, val);
          const charDesc = (val >= 32 && val <= 126) ? ` ('${String.fromCharCode(val)}')` : '';
          consoleText = `[OUT Port 0x${port.toString(16).toUpperCase().padStart(2, '0')}] <- 0x${val.toString(16).toUpperCase().padStart(2, '0')}${charDesc}`;
          break;
        }
        case 0xE7: {
          const port = fetchByte();
          if (opSize >= 32) {
            const val = this.regs.eax >>> 0;
            this.io.writeDword(port, val);
            consoleText = `[OUT Port 0x${port.toString(16).toUpperCase().padStart(2, '0')}] <- 0x${val.toString(16).toUpperCase().padStart(8, '0')}`;
          } else {
            const val = this.regs.ax;
            this.io.writeWord(port, val);
            consoleText = `[OUT Port 0x${port.toString(16).toUpperCase().padStart(2, '0')}] <- 0x${val.toString(16).toUpperCase().padStart(4, '0')}`;
          }
          break;
        }
        case 0xEC: {
          const port = this.regs.dx;
          const val = this.io.readByte(port);
          this.regs.al = val;
          consoleText = `[IN Port DX (0x${port.toString(16).toUpperCase().padStart(4, '0')})] -> 0x${val.toString(16).toUpperCase().padStart(2, '0')}`;
          break;
        }
        case 0xED: {
          const port = this.regs.dx;
          if (opSize >= 32) {
            const val = this.io.readDword(port);
            this.regs.setReg32ByIndex(0, val, this.arch);
            consoleText = `[IN Port DX (0x${port.toString(16).toUpperCase().padStart(4, '0')})] -> 0x${val.toString(16).toUpperCase().padStart(8, '0')}`;
          } else {
            const val = this.io.readWord(port);
            this.regs.ax = val;
            consoleText = `[IN Port DX (0x${port.toString(16).toUpperCase().padStart(4, '0')})] -> 0x${val.toString(16).toUpperCase().padStart(4, '0')}`;
          }
          break;
        }
        case 0xEE: {
          const port = this.regs.dx;
          const val = this.regs.al;
          this.io.writeByte(port, val);
          const charDesc = (val >= 32 && val <= 126) ? ` ('${String.fromCharCode(val)}')` : '';
          consoleText = `[OUT Port DX (0x${port.toString(16).toUpperCase().padStart(4, '0')})] <- 0x${val.toString(16).toUpperCase().padStart(2, '0')}${charDesc}`;
          break;
        }
        case 0xEF: {
          const port = this.regs.dx;
          if (opSize >= 32) {
            const val = this.regs.eax >>> 0;
            this.io.writeDword(port, val);
            consoleText = `[OUT Port DX (0x${port.toString(16).toUpperCase().padStart(4, '0')})] <- 0x${val.toString(16).toUpperCase().padStart(8, '0')}`;
          } else {
            const val = this.regs.ax;
            this.io.writeWord(port, val);
            consoleText = `[OUT Port DX (0x${port.toString(16).toUpperCase().padStart(4, '0')})] <- 0x${val.toString(16).toUpperCase().padStart(4, '0')}`;
          }
          break;
        }

        // --- INT n (0xCD) ---
        case 0xCD: {
          const intNum = fetchByte();
          const ivtIp = this.mem.readWord(0, intNum * 4, false);
          const ivtCs = this.mem.readWord(0, intNum * 4 + 2, false);
          // ROM BIOS içinden (CS=F000) çağrılan INT n yerleşik servisi çalıştırır;
          // yalnızca INT 1Ch kullanıcı kancası ROM'dan da IVT üzerinden çağrılır.
          const fromRom = this.regs.cs === 0xF000 && intNum !== 0x1C;
          if (spec.wordBits <= 32 && !fromRom && ivtCs !== 0xF000 && (ivtCs !== 0 || ivtIp !== 0)) {
            this.pushN(BigInt(spec.wordBits === 32 ? this.flags.toDword(this.arch) : this.flags.toWord(this.arch)), stackOpSize);
            this.flags.if = false;
            this.flags.tf = false;
            this.pushN(BigInt(this.regs.cs), stackOpSize);
            this.pushN(currIp, stackOpSize);
            this.regs.cs = ivtCs;
            currIp = BigInt(ivtIp);
            consoleText = `[INT ${intNum.toString(16).toUpperCase()}h -> ${ivtCs.toString(16).padStart(4, '0')}:${ivtIp.toString(16).padStart(4, '0')}]`;
            break;
          }

          if (intNum === 0x80 && isCpuAtLeast(this.arch, '80386')) {
            // Linux x86 32-bit syscall ABI
            const sysNum = this.regs.eax >>> 0;
            if (sysNum === 1) { // sys_exit(EBX)
              halted = true;
              consoleText = `[INT 80h exit(${this.regs.ebx})]`;
            } else if (sysNum === 4) { // sys_write(fd=EBX, buf=ECX, count=EDX)
              const count = Math.min(4096, this.regs.edx >>> 0);
              const ptr = BigInt(this.regs.ecx >>> 0);
              let out = '';
              for (let i = 0; i < count; i++) {
                const b = Number(this.readMemN('DS', ptr + BigInt(i), 8, true));
                this.writeTeletype(b);
                out += String.fromCharCode(b);
              }
              this.regs.setReg32ByIndex(0, count, this.arch);
              consoleText = out;
            } else if (sysNum === 3) { // sys_read(fd=EBX, buf=ECX, count=EDX)
              const count = Math.min(4096, this.regs.edx >>> 0);
              if (!this.io.hasInput() && count > 0) {
                currIp = initialIp;
                waitingForInput = true;
                consoleText = '[INT 80h read: Girdi bekleniyor...]';
              } else {
                const ptr = BigInt(this.regs.ecx >>> 0);
                let readCount = 0;
                while (this.io.hasInput() && readCount < count) {
                  const ch = this.io.popInput()!;
                  this.writeMemN('DS', ptr + BigInt(readCount), 8, BigInt(ch), true);
                  readCount++;
                }
                this.regs.setReg32ByIndex(0, readCount, this.arch);
              }
            } else {
              this.regs.setReg32ByIndex(0, 0, this.arch);
            }
          } else if (intNum === 0x10) {
            const ah = this.regs.ah;
            if (ah === 0x00) {
              const rawMode = this.regs.al;
              const noClear = (rawMode & 0x80) !== 0;
              const mode = rawMode & 0x7F;
              if (this.mem.getMode() === 'pc') {
                this.mem.writeByte(0, 0x0449, mode, false);
              }
              if (mode === 0x13) {
                if (this.mem.getMode() === 'pc') this.mem.writeWord(0, 0x044A, 40, false);
                if (!noClear) {
                  for (let i = 0; i < 64000; i++) this.mem.writeByte(0xA000, i, 0, false);
                }
                this.io.setCrtcCursorOffset(0);
                this.mem.onVramWrite?.(0xA0000, 0);
                consoleText = `[INT 10h: Video Modu 13h (320x200 256 Renk Grafik) ayarlandı]`;
              } else {
                if (this.mem.getMode() === 'pc') this.mem.writeWord(0, 0x044A, 80, false);
                if (!noClear && mode !== 0x03) {
                  for (let i = 0; i < 2000; i++) {
                    const vramPhys = 0xB8000 + i * 2;
                    this.mem.writeByte(0, vramPhys, 0x20, false);
                    this.mem.writeByte(0, vramPhys + 1, 0x07, false);
                  }
                }
                if (this.mem.getMode() === 'pc') {
                  for (let p = 0; p < 8; p++) this.mem.writeWord(0, 0x0450 + p * 2, 0, false);
                } else {
                  this.basicCursorCol = 0;
                  this.basicCursorRow = 0;
                }
                this.io.setCrtcCursorOffset(0);
                this.mem.onVramWrite?.(0xB8000, 0x20);
                consoleText = `[INT 10h: Video Modu 0x${mode.toString(16).padStart(2, '0').toUpperCase()} ayarlandı]`;
              }
            } else if (ah === 0x01) {
              if (this.mem.getMode() === 'pc') this.mem.writeWord(0, 0x0460, this.regs.cx, false);
              consoleText = `[INT 10h AH=01h: İmleç Şekli ${this.regs.ch}:${this.regs.cl}]`;
            } else if (ah === 0x02) {
              const page = this.regs.bh & 0x07;
              const row = Math.min(24, Math.max(0, this.regs.dh));
              const col = Math.min(79, Math.max(0, this.regs.dl));
              if (this.mem.getMode() === 'pc') {
                this.mem.writeByte(0, 0x0450 + page * 2, col, false);
                this.mem.writeByte(0, 0x0451 + page * 2, row, false);
              } else {
                this.basicCursorCol = col;
                this.basicCursorRow = row;
              }
              this.io.setCrtcCursorOffset(row * 80 + col);
            } else if (ah === 0x03) {
              const page = this.regs.bh & 0x07;
              const col = this.mem.getMode() === 'pc' ? this.mem.readByte(0, 0x0450 + page * 2, false) : this.basicCursorCol;
              const row = this.mem.getMode() === 'pc' ? this.mem.readByte(0, 0x0451 + page * 2, false) : this.basicCursorRow;
              this.regs.dl = col;
              this.regs.dh = row;
              this.regs.cx = this.mem.getMode() === 'pc' ? (this.mem.readWord(0, 0x0460, false) || 0x0607) : 0x0607;
            } else if (ah === 0x06 || ah === 0x07) {
              const lines = this.regs.al;
              const attr = this.regs.bh;
              const r1 = Math.min(24, this.regs.ch);
              const c1 = Math.min(79, this.regs.cl);
              const r2 = Math.min(24, this.regs.dh);
              const c2 = Math.min(79, this.regs.dl);
              if (lines === 0 || lines >= (r2 - r1 + 1)) {
                for (let r = r1; r <= r2; r++) {
                  for (let c = c1; c <= c2; c++) {
                    const off = 0xB8000 + (r * 80 + c) * 2;
                    this.mem.writeByte(0, off, 0x20, false);
                    this.mem.writeByte(0, off + 1, attr, false);
                  }
                }
              } else if (ah === 0x06) {
                for (let r = r1; r <= r2 - lines; r++) {
                  for (let c = c1; c <= c2; c++) {
                    const srcOff = 0xB8000 + ((r + lines) * 80 + c) * 2;
                    const destOff = 0xB8000 + (r * 80 + c) * 2;
                    this.mem.writeByte(0, destOff, this.mem.readByte(0, srcOff, false), false);
                    this.mem.writeByte(0, destOff + 1, this.mem.readByte(0, srcOff + 1, false), false);
                  }
                }
                for (let r = r2 - lines + 1; r <= r2; r++) {
                  for (let c = c1; c <= c2; c++) {
                    const off = 0xB8000 + (r * 80 + c) * 2;
                    this.mem.writeByte(0, off, 0x20, false);
                    this.mem.writeByte(0, off + 1, attr, false);
                  }
                }
              } else {
                for (let r = r2; r >= r1 + lines; r--) {
                  for (let c = c1; c <= c2; c++) {
                    const srcOff = 0xB8000 + ((r - lines) * 80 + c) * 2;
                    const destOff = 0xB8000 + (r * 80 + c) * 2;
                    this.mem.writeByte(0, destOff, this.mem.readByte(0, srcOff, false), false);
                    this.mem.writeByte(0, destOff + 1, this.mem.readByte(0, srcOff + 1, false), false);
                  }
                }
                for (let r = r1; r < r1 + lines; r++) {
                  for (let c = c1; c <= c2; c++) {
                    const off = 0xB8000 + (r * 80 + c) * 2;
                    this.mem.writeByte(0, off, 0x20, false);
                    this.mem.writeByte(0, off + 1, attr, false);
                  }
                }
              }
            } else if (ah === 0x08) {
              const page = this.regs.bh & 0x07;
              const col = this.mem.getMode() === 'pc' ? this.mem.readByte(0, 0x0450 + page * 2, false) : this.basicCursorCol;
              const row = this.mem.getMode() === 'pc' ? this.mem.readByte(0, 0x0451 + page * 2, false) : this.basicCursorRow;
              const off = 0xB8000 + (row * 80 + col) * 2;
              this.regs.al = this.mem.readByte(0, off, false);
              this.regs.ah = this.mem.readByte(0, off + 1, false);
            } else if (ah === 0x09 || ah === 0x0A) {
              const page = this.regs.bh & 0x07;
              const col = this.mem.getMode() === 'pc' ? this.mem.readByte(0, 0x0450 + page * 2, false) : this.basicCursorCol;
              const row = this.mem.getMode() === 'pc' ? this.mem.readByte(0, 0x0451 + page * 2, false) : this.basicCursorRow;
              const count = this.regs.cx;
              for (let i = 0; i < count; i++) {
                const curPos = row * 80 + col + i;
                if (curPos >= 2000) break;
                const off = 0xB8000 + curPos * 2;
                this.mem.writeByte(0, off, this.regs.al, false);
                if (ah === 0x09) this.mem.writeByte(0, off + 1, this.regs.bl, false);
              }
            } else if (ah === 0x0E) {
              this.writeTeletype(this.regs.al);
              consoleText = String.fromCharCode(this.regs.al);
            } else if (ah === 0x0C) {
              let x = this.regs.cx;
              let y = this.regs.dx;
              if (x >= 320) x = x % 320;
              if (y >= 200) y = y % 200;
              if (x >= 0 && x < 320 && y >= 0 && y < 200) {
                const offset = y * 320 + x;
                const isXor = (this.regs.al & 0x80) !== 0;
                let color = this.regs.al & 0xFF;
                if (isXor) {
                  const oldColor = this.mem.readByte(0xA000, offset, false);
                  color = oldColor ^ (this.regs.al & 0x7F);
                }
                this.mem.writeByte(0xA000, offset, color, true);
              }
            } else if (ah === 0x0D) {
              const x = this.regs.cx;
              const y = this.regs.dx;
              if (x >= 0 && x < 320 && y >= 0 && y < 200) {
                this.regs.al = this.mem.readByte(0xA000, y * 320 + x, false);
              } else {
                this.regs.al = 0;
              }
            } else {
              const dosCtx: DosContext = {
                regs: this.regs, flags: this.flags, mem: this.mem, io: this.io, vfs: this.vfs,
                arch: this.arch, wordBits: spec.wordBits,
                writeTeletype: (ch, attr) => this.writeTeletype(ch, attr),
                getCursorPos: () => this.getCursorPos(),
                setCursorPos: (c, r) => this.setCursorPos(c, r),
              };
              if (!handleExtraBiosInt(0x10, dosCtx)) {
                consoleText = `[INT 10h AH=${ah.toString(16).padStart(2, '0')}h]`;
              }
            }
          } else if (intNum === 0x11) {
            this.regs.ax = (this.mem.getMode() === 'pc' ? this.mem.readWord(0, 0x0410, false) : 0) || 0x0021;
            consoleText = `[INT 11h: Donanım Listesi AX=0x${this.regs.ax.toString(16).toUpperCase().padStart(4, '0')}]`;
          } else if (intNum === 0x12) {
            this.regs.ax = (this.mem.getMode() === 'pc' ? this.mem.readWord(0, 0x0413, false) : 0) || 640;
            consoleText = `[INT 12h: Bellek Boyutu AX=${this.regs.ax} KB (0x${this.regs.ax.toString(16).toUpperCase()})]`;
          } else if (intNum === 0x13) {
            const ah = this.regs.ah;
            if (ah === 0x00) {
              this.flags.cf = false;
              this.regs.ah = 0x00;
              consoleText = `[INT 13h AH=00h: Disk Sürücüsü Sıfırlandı]`;
            } else if (ah === 0x01) {
              this.flags.cf = false;
              this.regs.al = 0x00;
            } else if (ah === 0x02) {
              const count = this.regs.al;
              const destSeg = this.regs.es;
              const destOff = this.regs.bx;
              const cyl = this.regs.ch;
              const head = this.regs.dh;
              const sec = Math.max(1, this.regs.cl & 0x3F);
              const baseLba = (cyl * 2 + head) * 18 + (sec - 1);
              for (let s = 0; s < count; s++) {
                this.io.readSectorToRam(this.mem, baseLba + s, destSeg, (destOff + s * 512) & 0xFFFF);
              }
              this.flags.cf = false;
              this.regs.ah = 0x00;
              consoleText = `[INT 13h AH=02h: ${count} Sektör Diskten 640 KB RAM'e Okundu -> ${destSeg.toString(16).padStart(4, '0')}:${destOff.toString(16).padStart(4, '0')}]`;
            } else if (ah === 0x03) {
              const count = this.regs.al;
              const srcSeg = this.regs.es;
              const srcOff = this.regs.bx;
              const cyl = this.regs.ch;
              const head = this.regs.dh;
              const sec = Math.max(1, this.regs.cl & 0x3F);
              const baseLba = (cyl * 2 + head) * 18 + (sec - 1);
              for (let s = 0; s < count; s++) {
                this.io.writeSectorFromRam(this.mem, baseLba + s, srcSeg, (srcOff + s * 512) & 0xFFFF);
              }
              this.flags.cf = false;
              this.regs.ah = 0x00;
              consoleText = `[INT 13h AH=03h: ${count} Sektör 640 KB RAM'den Diske Yazıldı <- ${srcSeg.toString(16).padStart(4, '0')}:${srcOff.toString(16).padStart(4, '0')}]`;
            } else if (ah === 0x08) {
              this.regs.dl = 1;
              this.regs.dh = 1;
              this.regs.ch = 79;
              this.regs.cl = 18;
              this.regs.bl = 0x04;
              this.regs.ah = 0x00;
              this.flags.cf = false;
            } else if (ah === 0x15) {
              this.regs.ah = 0x01;
              this.flags.cf = false;
            } else {
              this.flags.cf = false;
              this.regs.ah = 0x00;
            }
          } else if (intNum === 0x14) {
            const ah = this.regs.ah;
            if (ah === 0x00 || ah === 0x03) { this.regs.ah = 0x60; this.regs.al = 0x00; }
            else if (ah === 0x01) { this.regs.ah = 0x60; consoleText = `[COM TX: '${String.fromCharCode(this.regs.al)}']`; }
            else if (ah === 0x02) { this.regs.ah = 0x00; this.regs.al = 0x00; }
          } else if (intNum === 0x15) {
            const dosCtx: DosContext = {
              regs: this.regs, flags: this.flags, mem: this.mem, io: this.io, vfs: this.vfs,
              arch: this.arch, wordBits: spec.wordBits,
              writeTeletype: (ch, attr) => this.writeTeletype(ch, attr),
              getCursorPos: () => this.getCursorPos(),
              setCursorPos: (c, r) => this.setCursorPos(c, r),
            };
            if (!handleExtraBiosInt(0x15, dosCtx)) {
              if (this.regs.ah === 0xC0) this.regs.ah = 0x00;
              this.flags.cf = false;
            }
          } else if (intNum === 0x16) {
            const ah = this.regs.ah;
            if (ah === 0x00 || ah === 0x10) {
              if (this.io.hasInput()) {
                const key = this.io.popKey()!;
                const ch = key & 0xFF;
                this.regs.al = ch;
                this.regs.ah = (key >> 8) & 0xFF;
                consoleText = `[INT 16h Tuş: '${String.fromCharCode(ch)}' (0x${ch.toString(16).toUpperCase()})]`;
              } else {
                currIp = initialIp;
                waitingForInput = true;
                consoleText = '[INT 16h: Tuş girdisi bekleniyor...]';
              }
            } else if (ah === 0x01 || ah === 0x11) {
              if (this.io.hasInput()) {
                this.flags.zf = false;
                const key = this.io.peekKey()!;
                this.regs.al = key & 0xFF;
                this.regs.ah = (key >> 8) & 0xFF;
              } else {
                this.flags.zf = true;
              }
            } else {
              const dosCtx: DosContext = {
                regs: this.regs, flags: this.flags, mem: this.mem, io: this.io, vfs: this.vfs,
                arch: this.arch, wordBits: spec.wordBits,
                writeTeletype: (ch, attr) => this.writeTeletype(ch, attr),
                getCursorPos: () => this.getCursorPos(),
                setCursorPos: (c, r) => this.setCursorPos(c, r),
              };
              if (!handleExtraBiosInt(0x16, dosCtx)) {
                consoleText = `[Unhandled INT 16h AH=${ah.toString(16).padStart(2, '0')}h]`;
              }
            }
          } else if (intNum === 0x17) {
            if (this.regs.ah === 0x00) consoleText = `[LPT PRN: '${String.fromCharCode(this.regs.al)}']`;
            this.regs.ah = 0x90;
          } else if (intNum === 0x18) {
            halted = true;
            consoleText = "[IBM PC 5150: ROM CASSETTE BASIC C1.10 (C) 1981 IBM CORP]";
          } else if (intNum === 0x19) {
            this.regs.cs = 0x0000;
            currIp = 0x7C00n;
            this.regs.dl = 0x00;
            consoleText = "[INT 19h: Bootstrap Loader -> Yeniden Başlatıldı (0000:7C00h)]";
          } else if (intNum === 0x1A) {
            const ah = this.regs.ah;
            if (ah === 0x00) {
              const ticksLo = this.mem.readWord(0, 0x046C, false);
              const ticksHi = this.mem.readWord(0, 0x046E, false);
              this.regs.cx = ticksHi;
              this.regs.dx = ticksLo;
              this.regs.al = this.mem.readByte(0, 0x0470, false);
              if (this.mem.getMode() === 'pc') this.mem.writeByte(0, 0x0470, 0, false);
              consoleText = `[INT 1Ah AH=00h: Saat Ticks CX:DX=${ticksHi}:${ticksLo}]`;
            } else if (ah === 0x01 && this.mem.getMode() === 'pc') {
              this.mem.writeWord(0, 0x046E, this.regs.cx, false);
              this.mem.writeWord(0, 0x046C, this.regs.dx, false);
              this.mem.writeByte(0, 0x0470, 0, false);
            } else if (ah === 0x02) {
              this.regs.ch = 0x12; this.regs.cl = 0x00; this.regs.dh = 0x00; this.regs.dl = 0x00;
              this.flags.cf = false;
            } else if (ah === 0x04) {
              this.regs.ch = 0x19; this.regs.cl = 0x81; this.regs.dh = 0x01; this.regs.dl = 0x01;
              this.flags.cf = false;
            }
          } else if (intNum === 0x20) {
            halted = true;
            consoleText = "[Program terminated via INT 20h]";
          } else if (intNum === 0x21) {
            const out = handleDosInt21({
              regs: this.regs, flags: this.flags, mem: this.mem, io: this.io, vfs: this.vfs,
              arch: this.arch, wordBits: spec.wordBits,
              writeTeletype: (ch, attr) => this.writeTeletype(ch, attr),
              getCursorPos: () => this.getCursorPos(),
              setCursorPos: (c, r) => this.setCursorPos(c, r),
            });
            if (out.waitingForInput) { currIp = initialIp; waitingForInput = true; }
            if (out.halted) halted = true;
            if (out.consoleText) consoleText = out.consoleText;
          } else if (intNum === 0x08) {
            // ROM BIOS INT 08h: saat sayacı (0040:006Ch) + IRQ0 EOI
            let t = (this.mem.readWord(0, 0x046C, false) | (this.mem.readWord(0, 0x046E, false) << 16)) >>> 0;
            t++;
            if (t >= Executor.TICKS_PER_DAY) { t = 0; this.mem.writeByte(0, 0x0470, 1, false); }
            this.mem.writeWord(0, 0x046C, t & 0xFFFF, false);
            this.mem.writeWord(0, 0x046E, (t >>> 16) & 0xFFFF, false);
            this.io.endOfInterrupt(0);
          } else if (intNum === 0x09) {
            // ROM BIOS INT 09h: port 60h'deki tuşu tampona yaz + IRQ1 EOI
            this.io.biosKeyboardService();
            consoleText = '[INT 09h: BIOS klavye rutini]';
          } else if (intNum === 0x1C || intNum === 0x02 || intNum === 0x01 || intNum === 0x03 || intNum === 0x04) {
            // Varsayılan BIOS rutini yalnızca IRET'tir
          } else if (intNum === 0x2F || intNum === 0x33) {
            handleExtraBiosInt(intNum, {
              regs: this.regs, flags: this.flags, mem: this.mem, io: this.io, vfs: this.vfs,
              arch: this.arch, wordBits: spec.wordBits,
              writeTeletype: (ch, attr) => this.writeTeletype(ch, attr),
              getCursorPos: () => this.getCursorPos(),
              setCursorPos: (c, r) => this.setCursorPos(c, r),
            });
          } else {
            // IVT'deki varsayılan ROM rutini (F000:E6F2) yalnızca IRET yapar
            consoleText = `[INT ${intNum.toString(16).toUpperCase().padStart(2, '0')}h: vektör varsayılan BIOS rutininde (IRET)]`;
          }
          break;
        }
        case 0xCC: { // INT 3
          if (spec.wordBits <= 32 && this.isUserVector(0x03)) {
            this.enterInterrupt(0x03, currIp);
            currIp = this.getIp();
            consoleText = '[INT 03h Breakpoint -> kullanıcı rutini]';
            break;
          }
          halted = true;
          consoleText = "[Breakpoint hit]";
          break;
        }
        case 0xCE: { // INTO (8086..pentium, rejected in x86_64 above)
          if (this.flags.of) {
            const ivtIp = this.mem.readWord(0, 0x04 * 4, false);
            const ivtCs = this.mem.readWord(0, 0x04 * 4 + 2, false);
            if (ivtCs !== 0xF000 && (ivtCs !== 0 || ivtIp !== 0)) {
              this.pushN(BigInt(spec.wordBits === 32 ? this.flags.toDword(this.arch) : this.flags.toWord(this.arch)), stackOpSize);
              this.flags.if = false;
              this.flags.tf = false;
              this.pushN(BigInt(this.regs.cs), stackOpSize);
              this.pushN(currIp, stackOpSize);
              this.regs.cs = ivtCs;
              currIp = BigInt(ivtIp);
            } else {
              return { halted: true, error: `Overflow Trap (INT 04h / INTO) @ ${this.formatLoc(cs, initialIp)}`, intNumber: 0x04, ipBefore: Number(initialIp & 0xFFFFFFFFn), ipAfter: Number(initialIp & 0xFFFFFFFFn) };
            }
          }
          break;
        }

        default:
          return this.triggerInvalidOpcode(
            cs,
            initialIp,
            `Geçersiz opcode 0x${opcode.toString(16).toUpperCase().padStart(2, '0')} @ ${this.formatLoc(cs, initialIp)}`
          );
      }

      // Silence unused variable lint for LOCK prefix if no bus contention
      void hasLock;

      this.setIp(currIp);
      return {
        halted,
        ipBefore: Number(initialIp & 0xFFFFFFFFn),
        ipAfter: Number(currIp & 0xFFFFFFFFn),
        ripBefore: initialIp,
        ripAfter: currIp,
        consoleText,
        waitingForInput,
      };
    } catch (err) {
      if (err instanceof CpuFaultError) {
        this.setIp(initialIp);
        return {
          halted: true,
          error: `${err.faultCode}: ${err.message}`,
          ipBefore: Number(initialIp & 0xFFFFFFFFn),
          ipAfter: Number(initialIp & 0xFFFFFFFFn),
          ripBefore: initialIp,
          ripAfter: initialIp,
        };
      }
      throw err;
    }
  }

  /**
   * Authentic 1981 IBM PC BIOS Teletype writer.
   * Outputs character directly to CGA Text Mode VRAM (0xB8000),
   * handling CR, LF, BS, and hardware scrolling at line 24.
   * In Basic Mode, uses internal cursor coordinates to keep BDA (0x0450/0x0451) clean.
   */
  public writeTeletype(ch: number, attr: number = 0x07): void {
    let { col, row } = this.getCursorPos();

    if (ch === 0x0D) {
      col = 0;
    } else if (ch === 0x0A) {
      row++;
    } else if (ch === 0x08) {
      if (col > 0) col--;
    } else if (ch === 0x07) {
      // Audio beep
    } else {
      const off = 0xB8000 + (row * 80 + col) * 2;
      this.mem.writeByte(0, off, ch, true);
      this.mem.writeByte(0, off + 1, attr, true);
      col++;
      if (col >= 80) {
        col = 0;
        row++;
      }
    }

    if (row >= 25) {
      for (let r = 0; r < 24; r++) {
        for (let c = 0; c < 80; c++) {
          const srcOff = 0xB8000 + ((r + 1) * 80 + c) * 2;
          const destOff = 0xB8000 + (r * 80 + c) * 2;
          this.mem.writeByte(0, destOff, this.mem.readByte(0, srcOff, false), false);
          this.mem.writeByte(0, destOff + 1, this.mem.readByte(0, srcOff + 1, false), false);
        }
      }
      for (let c = 0; c < 80; c++) {
        const off = 0xB8000 + (24 * 80 + c) * 2;
        this.mem.writeByte(0, off, 0x20, false);
        this.mem.writeByte(0, off + 1, 0x07, false);
      }
      row = 24;
    }

    this.setCursorPos(col, row);
  }
}
