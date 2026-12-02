import { CpuArch, MemoryMode, getCpuSpec } from './isaSpec.js';

export interface DescriptorTableReg {
  base: bigint;
  limit: number;
}

export interface RegisterState {
  ax: number;
  bx: number;
  cx: number;
  dx: number;
  si: number;
  di: number;
  bp: number;
  sp: number;
  ip: number;
  cs: number;
  ds: number;
  es: number;
  ss: number;
  gprs?: BigUint64Array;
  rip?: bigint;
  fs?: number;
  gs?: number;
  cr0?: number;
  cr2?: number;
  cr3?: number;
  cr4?: number;
  dr0?: number;
  dr1?: number;
  dr2?: number;
  dr3?: number;
  dr6?: number;
  dr7?: number;
  gdtr?: DescriptorTableReg;
  idtr?: DescriptorTableReg;
  ldtr?: number;
  tr?: number;
  tsc?: bigint;
  /** x87 FPU durumu (T-8) */
  fpu?: FpuState;
  /** XMM/YMM yazmaçları: 16 × 32 bayt (T-8) */
  vec?: Uint8Array;
  mxcsr?: number;
  /** MSR haritası (Step Back için) */
  msrs?: Map<number, bigint>;
}

/** x87 FPU durumu: 8 fiziksel 80-bit yazmaç (R0..R7, her biri 10 bayt little-endian). */
export interface FpuState {
  raw: Uint8Array;
  top: number;
  cw: number;
  sw: number;
  tag: number;
  ip: bigint;
  dp: bigint;
  op: number;
}

export type Reg16 = 'AX' | 'BX' | 'CX' | 'DX' | 'SI' | 'DI' | 'BP' | 'SP' | 'IP' | 'CS' | 'DS' | 'ES' | 'SS' | 'FS' | 'GS' | 'R8W' | 'R9W' | 'R10W' | 'R11W' | 'R12W' | 'R13W' | 'R14W' | 'R15W';
export type Reg8 = 'AL' | 'AH' | 'BL' | 'BH' | 'CL' | 'CH' | 'DL' | 'DH' | 'SPL' | 'BPL' | 'SIL' | 'DIL' | 'R8B' | 'R9B' | 'R10B' | 'R11B' | 'R12B' | 'R13B' | 'R14B' | 'R15B';
export type Reg32 = 'EAX' | 'ECX' | 'EDX' | 'EBX' | 'ESP' | 'EBP' | 'ESI' | 'EDI' | 'EIP' | 'R8D' | 'R9D' | 'R10D' | 'R11D' | 'R12D' | 'R13D' | 'R14D' | 'R15D';
export type Reg64 = 'RAX' | 'RCX' | 'RDX' | 'RBX' | 'RSP' | 'RBP' | 'RSI' | 'RDI' | 'RIP' | 'R8' | 'R9' | 'R10' | 'R11' | 'R12' | 'R13' | 'R14' | 'R15';
export type SegmentReg = 'CS' | 'DS' | 'ES' | 'SS' | 'FS' | 'GS';

// Standard x86 GPR encoding order: 0=RAX, 1=RCX, 2=RDX, 3=RBX, 4=RSP, 5=RBP, 6=RSI, 7=RDI, 8..15=R8..R15
export class Registers {
  readonly gprs: BigUint64Array = new BigUint64Array(16);
  private _rip: bigint = 0n;

  // Segment registers (16-bit)
  cs: number = 0x0000;
  ds: number = 0x0000;
  es: number = 0x0000;
  ss: number = 0x0000;
  fs: number = 0x0000;
  gs: number = 0x0000;

  // Control, Debug, Descriptor Table, and Time-Stamp Counter registers
  cr0: number = 0;
  cr2: number = 0;
  cr3: number = 0;
  cr4: number = 0;
  dr0: number = 0;
  dr1: number = 0;
  dr2: number = 0;
  dr3: number = 0;
  dr6: number = 0;
  dr7: number = 0;
  gdtr: DescriptorTableReg = { base: 0n, limit: 0 };
  idtr: DescriptorTableReg = { base: 0n, limit: 0x3FF };
  ldtr: number = 0;
  tr: number = 0;
  tsc: bigint = 0n;

  // x87 FPU (T-8): fiziksel yazmaçlar R0..R7 (80-bit), TOP yığın göstergesi, denetim/durum/etiket sözcükleri
  readonly fpuRaw: Uint8Array = new Uint8Array(80);
  fpuTop: number = 0;
  fpuCw: number = 0x037F;
  fpuSw: number = 0;
  fpuTag: number = 0xFFFF;
  fpuIp: bigint = 0n;
  fpuDp: bigint = 0n;
  fpuOp: number = 0;

  // SSE/AVX (T-8): XMM0..15 = her YMM'nin alt 16 baytı; YMM 32 bayt
  readonly vec: Uint8Array = new Uint8Array(16 * 32);
  mxcsr: number = 0x1F80;
  readonly msrs: Map<number, bigint> = new Map();

  get msw(): number { return this.cr0 & 0xFFFF; }
  set msw(val: number) { this.cr0 = ((this.cr0 & 0xFFFF0000) | (val & 0xFFFF)) >>> 0; }

  // 64-bit GPR & RIP accessors (bigint)
  get rax(): bigint { return this.gprs[0]; }
  set rax(val: bigint) { this.gprs[0] = BigInt.asUintN(64, val); }
  get rcx(): bigint { return this.gprs[1]; }
  set rcx(val: bigint) { this.gprs[1] = BigInt.asUintN(64, val); }
  get rdx(): bigint { return this.gprs[2]; }
  set rdx(val: bigint) { this.gprs[2] = BigInt.asUintN(64, val); }
  get rbx(): bigint { return this.gprs[3]; }
  set rbx(val: bigint) { this.gprs[3] = BigInt.asUintN(64, val); }
  get rsp(): bigint { return this.gprs[4]; }
  set rsp(val: bigint) { this.gprs[4] = BigInt.asUintN(64, val); }
  get rbp(): bigint { return this.gprs[5]; }
  set rbp(val: bigint) { this.gprs[5] = BigInt.asUintN(64, val); }
  get rsi(): bigint { return this.gprs[6]; }
  set rsi(val: bigint) { this.gprs[6] = BigInt.asUintN(64, val); }
  get rdi(): bigint { return this.gprs[7]; }
  set rdi(val: bigint) { this.gprs[7] = BigInt.asUintN(64, val); }
  get r8(): bigint { return this.gprs[8]; }
  set r8(val: bigint) { this.gprs[8] = BigInt.asUintN(64, val); }
  get r9(): bigint { return this.gprs[9]; }
  set r9(val: bigint) { this.gprs[9] = BigInt.asUintN(64, val); }
  get r10(): bigint { return this.gprs[10]; }
  set r10(val: bigint) { this.gprs[10] = BigInt.asUintN(64, val); }
  get r11(): bigint { return this.gprs[11]; }
  set r11(val: bigint) { this.gprs[11] = BigInt.asUintN(64, val); }
  get r12(): bigint { return this.gprs[12]; }
  set r12(val: bigint) { this.gprs[12] = BigInt.asUintN(64, val); }
  get r13(): bigint { return this.gprs[13]; }
  set r13(val: bigint) { this.gprs[13] = BigInt.asUintN(64, val); }
  get r14(): bigint { return this.gprs[14]; }
  set r14(val: bigint) { this.gprs[14] = BigInt.asUintN(64, val); }
  get r15(): bigint { return this.gprs[15]; }
  set r15(val: bigint) { this.gprs[15] = BigInt.asUintN(64, val); }
  get rip(): bigint { return this._rip; }
  set rip(val: bigint) { this._rip = BigInt.asUintN(64, val); }

  // 32-bit GPR & EIP accessors (writing zero-extends bits 32..63)
  get eax(): number { return Number(this.gprs[0] & 0xFFFFFFFFn); }
  set eax(val: number) { this.gprs[0] = BigInt(val >>> 0); }
  get ecx(): number { return Number(this.gprs[1] & 0xFFFFFFFFn); }
  set ecx(val: number) { this.gprs[1] = BigInt(val >>> 0); }
  get edx(): number { return Number(this.gprs[2] & 0xFFFFFFFFn); }
  set edx(val: number) { this.gprs[2] = BigInt(val >>> 0); }
  get ebx(): number { return Number(this.gprs[3] & 0xFFFFFFFFn); }
  set ebx(val: number) { this.gprs[3] = BigInt(val >>> 0); }
  get esp(): number { return Number(this.gprs[4] & 0xFFFFFFFFn); }
  set esp(val: number) { this.gprs[4] = BigInt(val >>> 0); }
  get ebp(): number { return Number(this.gprs[5] & 0xFFFFFFFFn); }
  set ebp(val: number) { this.gprs[5] = BigInt(val >>> 0); }
  get esi(): number { return Number(this.gprs[6] & 0xFFFFFFFFn); }
  set esi(val: number) { this.gprs[6] = BigInt(val >>> 0); }
  get edi(): number { return Number(this.gprs[7] & 0xFFFFFFFFn); }
  set edi(val: number) { this.gprs[7] = BigInt(val >>> 0); }
  get r8d(): number { return Number(this.gprs[8] & 0xFFFFFFFFn); }
  set r8d(val: number) { this.gprs[8] = BigInt(val >>> 0); }
  get r9d(): number { return Number(this.gprs[9] & 0xFFFFFFFFn); }
  set r9d(val: number) { this.gprs[9] = BigInt(val >>> 0); }
  get r10d(): number { return Number(this.gprs[10] & 0xFFFFFFFFn); }
  set r10d(val: number) { this.gprs[10] = BigInt(val >>> 0); }
  get r11d(): number { return Number(this.gprs[11] & 0xFFFFFFFFn); }
  set r11d(val: number) { this.gprs[11] = BigInt(val >>> 0); }
  get r12d(): number { return Number(this.gprs[12] & 0xFFFFFFFFn); }
  set r12d(val: number) { this.gprs[12] = BigInt(val >>> 0); }
  get r13d(): number { return Number(this.gprs[13] & 0xFFFFFFFFn); }
  set r13d(val: number) { this.gprs[13] = BigInt(val >>> 0); }
  get r14d(): number { return Number(this.gprs[14] & 0xFFFFFFFFn); }
  set r14d(val: number) { this.gprs[14] = BigInt(val >>> 0); }
  get r15d(): number { return Number(this.gprs[15] & 0xFFFFFFFFn); }
  set r15d(val: number) { this.gprs[15] = BigInt(val >>> 0); }
  get eip(): number { return Number(this._rip & 0xFFFFFFFFn); }
  set eip(val: number) { this._rip = BigInt(val >>> 0); }

  // 16-bit GPR & IP accessors (preserve upper 48 bits)
  get ax(): number { return Number(this.gprs[0] & 0xFFFFn); }
  set ax(val: number) { this.gprs[0] = (this.gprs[0] & ~0xFFFFn) | BigInt(val & 0xFFFF); }
  get cx(): number { return Number(this.gprs[1] & 0xFFFFn); }
  set cx(val: number) { this.gprs[1] = (this.gprs[1] & ~0xFFFFn) | BigInt(val & 0xFFFF); }
  get dx(): number { return Number(this.gprs[2] & 0xFFFFn); }
  set dx(val: number) { this.gprs[2] = (this.gprs[2] & ~0xFFFFn) | BigInt(val & 0xFFFF); }
  get bx(): number { return Number(this.gprs[3] & 0xFFFFn); }
  set bx(val: number) { this.gprs[3] = (this.gprs[3] & ~0xFFFFn) | BigInt(val & 0xFFFF); }
  get sp(): number { return Number(this.gprs[4] & 0xFFFFn); }
  set sp(val: number) { this.gprs[4] = (this.gprs[4] & ~0xFFFFn) | BigInt(val & 0xFFFF); }
  get bp(): number { return Number(this.gprs[5] & 0xFFFFn); }
  set bp(val: number) { this.gprs[5] = (this.gprs[5] & ~0xFFFFn) | BigInt(val & 0xFFFF); }
  get si(): number { return Number(this.gprs[6] & 0xFFFFn); }
  set si(val: number) { this.gprs[6] = (this.gprs[6] & ~0xFFFFn) | BigInt(val & 0xFFFF); }
  get di(): number { return Number(this.gprs[7] & 0xFFFFn); }
  set di(val: number) { this.gprs[7] = (this.gprs[7] & ~0xFFFFn) | BigInt(val & 0xFFFF); }
  get r8w(): number { return Number(this.gprs[8] & 0xFFFFn); }
  set r8w(val: number) { this.gprs[8] = (this.gprs[8] & ~0xFFFFn) | BigInt(val & 0xFFFF); }
  get r9w(): number { return Number(this.gprs[9] & 0xFFFFn); }
  set r9w(val: number) { this.gprs[9] = (this.gprs[9] & ~0xFFFFn) | BigInt(val & 0xFFFF); }
  get r10w(): number { return Number(this.gprs[10] & 0xFFFFn); }
  set r10w(val: number) { this.gprs[10] = (this.gprs[10] & ~0xFFFFn) | BigInt(val & 0xFFFF); }
  get r11w(): number { return Number(this.gprs[11] & 0xFFFFn); }
  set r11w(val: number) { this.gprs[11] = (this.gprs[11] & ~0xFFFFn) | BigInt(val & 0xFFFF); }
  get r12w(): number { return Number(this.gprs[12] & 0xFFFFn); }
  set r12w(val: number) { this.gprs[12] = (this.gprs[12] & ~0xFFFFn) | BigInt(val & 0xFFFF); }
  get r13w(): number { return Number(this.gprs[13] & 0xFFFFn); }
  set r13w(val: number) { this.gprs[13] = (this.gprs[13] & ~0xFFFFn) | BigInt(val & 0xFFFF); }
  get r14w(): number { return Number(this.gprs[14] & 0xFFFFn); }
  set r14w(val: number) { this.gprs[14] = (this.gprs[14] & ~0xFFFFn) | BigInt(val & 0xFFFF); }
  get r15w(): number { return Number(this.gprs[15] & 0xFFFFn); }
  set r15w(val: number) { this.gprs[15] = (this.gprs[15] & ~0xFFFFn) | BigInt(val & 0xFFFF); }
  get ip(): number { return Number(this._rip & 0xFFFFn); }
  set ip(val: number) { this._rip = (this._rip & ~0xFFFFn) | BigInt(val & 0xFFFF); }

  // 8-bit Low & High getters/setters (preserve upper/adjacent bits)
  get al(): number { return Number(this.gprs[0] & 0xFFn); }
  set al(val: number) { this.gprs[0] = (this.gprs[0] & ~0xFFn) | BigInt(val & 0xFF); }
  get ah(): number { return Number((this.gprs[0] >> 8n) & 0xFFn); }
  set ah(val: number) { this.gprs[0] = (this.gprs[0] & ~0xFF00n) | (BigInt(val & 0xFF) << 8n); }

  get cl(): number { return Number(this.gprs[1] & 0xFFn); }
  set cl(val: number) { this.gprs[1] = (this.gprs[1] & ~0xFFn) | BigInt(val & 0xFF); }
  get ch(): number { return Number((this.gprs[1] >> 8n) & 0xFFn); }
  set ch(val: number) { this.gprs[1] = (this.gprs[1] & ~0xFF00n) | (BigInt(val & 0xFF) << 8n); }

  get dl(): number { return Number(this.gprs[2] & 0xFFn); }
  set dl(val: number) { this.gprs[2] = (this.gprs[2] & ~0xFFn) | BigInt(val & 0xFF); }
  get dh(): number { return Number((this.gprs[2] >> 8n) & 0xFFn); }
  set dh(val: number) { this.gprs[2] = (this.gprs[2] & ~0xFF00n) | (BigInt(val & 0xFF) << 8n); }

  get bl(): number { return Number(this.gprs[3] & 0xFFn); }
  set bl(val: number) { this.gprs[3] = (this.gprs[3] & ~0xFFn) | BigInt(val & 0xFF); }
  get bh(): number { return Number((this.gprs[3] >> 8n) & 0xFFn); }
  set bh(val: number) { this.gprs[3] = (this.gprs[3] & ~0xFF00n) | (BigInt(val & 0xFF) << 8n); }

  get spl(): number { return Number(this.gprs[4] & 0xFFn); }
  set spl(val: number) { this.gprs[4] = (this.gprs[4] & ~0xFFn) | BigInt(val & 0xFF); }
  get bpl(): number { return Number(this.gprs[5] & 0xFFn); }
  set bpl(val: number) { this.gprs[5] = (this.gprs[5] & ~0xFFn) | BigInt(val & 0xFF); }
  get sil(): number { return Number(this.gprs[6] & 0xFFn); }
  set sil(val: number) { this.gprs[6] = (this.gprs[6] & ~0xFFn) | BigInt(val & 0xFF); }
  get dil(): number { return Number(this.gprs[7] & 0xFFn); }
  set dil(val: number) { this.gprs[7] = (this.gprs[7] & ~0xFFn) | BigInt(val & 0xFF); }

  get r8b(): number { return Number(this.gprs[8] & 0xFFn); }
  set r8b(val: number) { this.gprs[8] = (this.gprs[8] & ~0xFFn) | BigInt(val & 0xFF); }
  get r9b(): number { return Number(this.gprs[9] & 0xFFn); }
  set r9b(val: number) { this.gprs[9] = (this.gprs[9] & ~0xFFn) | BigInt(val & 0xFF); }
  get r10b(): number { return Number(this.gprs[10] & 0xFFn); }
  set r10b(val: number) { this.gprs[10] = (this.gprs[10] & ~0xFFn) | BigInt(val & 0xFF); }
  get r11b(): number { return Number(this.gprs[11] & 0xFFn); }
  set r11b(val: number) { this.gprs[11] = (this.gprs[11] & ~0xFFn) | BigInt(val & 0xFF); }
  get r12b(): number { return Number(this.gprs[12] & 0xFFn); }
  set r12b(val: number) { this.gprs[12] = (this.gprs[12] & ~0xFFn) | BigInt(val & 0xFF); }
  get r13b(): number { return Number(this.gprs[13] & 0xFFn); }
  set r13b(val: number) { this.gprs[13] = (this.gprs[13] & ~0xFFn) | BigInt(val & 0xFF); }
  get r14b(): number { return Number(this.gprs[14] & 0xFFn); }
  set r14b(val: number) { this.gprs[14] = (this.gprs[14] & ~0xFFn) | BigInt(val & 0xFF); }
  get r15b(): number { return Number(this.gprs[15] & 0xFFn); }
  set r15b(val: number) { this.gprs[15] = (this.gprs[15] & ~0xFFn) | BigInt(val & 0xFF); }

  resetCOM(): void {
    this.reset('8086', 'pc');
  }

  reset(arch: CpuArch = '8086', mode: MemoryMode = 'pc'): void {
    this.gprs.fill(0n);
    this._rip = 0n;
    this.cs = 0x0000;
    this.ds = 0x0000;
    this.es = 0x0000;
    this.ss = 0x0000;
    this.fs = 0x0000;
    this.gs = 0x0000;

    this.cr0 = 0;
    this.cr2 = 0;
    this.cr3 = 0;
    this.cr4 = 0;
    this.dr0 = 0;
    this.dr1 = 0;
    this.dr2 = 0;
    this.dr3 = 0;
    this.dr6 = 0;
    this.dr7 = 0;
    this.gdtr = { base: 0n, limit: 0 };
    this.idtr = { base: 0n, limit: 0x3FF };
    this.ldtr = 0;
    this.tr = 0;
    this.tsc = 0n;

    this.fpuRaw.fill(0);
    this.fpuTop = 0;
    this.fpuCw = 0x037F;
    this.fpuSw = 0;
    this.fpuTag = 0xFFFF;
    this.fpuIp = 0n;
    this.fpuDp = 0n;
    this.fpuOp = 0;
    this.vec.fill(0);
    this.mxcsr = 0x1F80;

    const spec = getCpuSpec(arch);
    if (mode === 'basic' || spec.wordBits >= 32) {
      this.gprs[4] = BigInt(spec.defaultStackPtr >>> 0);
    }
  }

  // Standard reg index (0..15) for 64-bit
  getReg64ByIndex(index: number): bigint {
    return this.gprs[index & 15];
  }

  setReg64ByIndex(index: number, val: bigint): void {
    this.gprs[index & 15] = BigInt.asUintN(64, val);
  }

  // Standard reg index (0..15) for 32-bit
  getReg32ByIndex(index: number): number {
    return Number(this.gprs[index & 15] & 0xFFFFFFFFn);
  }

  setReg32ByIndex(index: number, val: number, arch: CpuArch = 'x86_64'): void {
    const i = index & 15;
    const u32 = BigInt(val >>> 0);
    if (getCpuSpec(arch).quirks.zeroExtend32To64) {
      this.gprs[i] = u32;
    } else {
      this.gprs[i] = (this.gprs[i] & ~0xFFFFFFFFn) | u32;
    }
  }

  // Standard reg index (0..15) for 16-bit (preserves upper 48 bits)
  getReg16ByIndex(index: number): number {
    return Number(this.gprs[index & 15] & 0xFFFFn);
  }

  setReg16ByIndex(index: number, val: number): void {
    const i = index & 15;
    this.gprs[i] = (this.gprs[i] & ~0xFFFFn) | BigInt(val & 0xFFFF);
  }

  // Standard reg index (0..7 without REX, 0..15 with REX) for 8-bit
  getReg8ByIndex(index: number, hasRex: boolean = false): number {
    if (!hasRex) {
      const idx = index & 7;
      if (idx < 4) {
        return Number(this.gprs[idx] & 0xFFn);
      }
      return Number((this.gprs[idx - 4] >> 8n) & 0xFFn);
    }
    return Number(this.gprs[index & 15] & 0xFFn);
  }

  setReg8ByIndex(index: number, val: number, hasRex: boolean = false): void {
    const b = BigInt(val & 0xFF);
    if (!hasRex) {
      const idx = index & 7;
      if (idx < 4) {
        this.gprs[idx] = (this.gprs[idx] & ~0xFFn) | b;
      } else {
        const gprIdx = idx - 4;
        this.gprs[gprIdx] = (this.gprs[gprIdx] & ~0xFF00n) | (b << 8n);
      }
      return;
    }
    const i = index & 15;
    this.gprs[i] = (this.gprs[i] & ~0xFFn) | b;
  }

  // Segment register index: 00=ES, 01=CS, 10=SS, 11=DS, 100=FS, 101=GS
  getSegRegByIndex(index: number): number {
    switch (index & 7) {
      case 0: return this.es;
      case 1: return this.cs;
      case 2: return this.ss;
      case 3: return this.ds;
      case 4: return this.fs;
      case 5: return this.gs;
      default: return 0;
    }
  }

  setSegRegByIndex(index: number, val: number): void {
    const v = val & 0xFFFF;
    switch (index & 7) {
      case 0: this.es = v; break;
      case 1: this.cs = v; break;
      case 2: this.ss = v; break;
      case 3: this.ds = v; break;
      case 4: this.fs = v; break;
      case 5: this.gs = v; break;
    }
  }

  getCrByIndex(index: number): number {
    switch (index & 7) {
      case 0: return this.cr0;
      case 2: return this.cr2;
      case 3: return this.cr3;
      case 4: return this.cr4;
      default: return 0;
    }
  }

  setCrByIndex(index: number, val: number): void {
    const v = val >>> 0;
    switch (index & 7) {
      case 0: this.cr0 = v; break;
      case 2: this.cr2 = v; break;
      case 3: this.cr3 = v; break;
      case 4: this.cr4 = v; break;
    }
  }

  getDrByIndex(index: number): number {
    switch (index & 7) {
      case 0: return this.dr0;
      case 1: return this.dr1;
      case 2: return this.dr2;
      case 3: return this.dr3;
      case 6: return this.dr6;
      case 7: return this.dr7;
      default: return 0;
    }
  }

  setDrByIndex(index: number, val: number): void {
    const v = val >>> 0;
    switch (index & 7) {
      case 0: this.dr0 = v; break;
      case 1: this.dr1 = v; break;
      case 2: this.dr2 = v; break;
      case 3: this.dr3 = v; break;
      case 6: this.dr6 = v; break;
      case 7: this.dr7 = v; break;
    }
  }

  getByName(name: string): number {
    const u = name.toUpperCase();
    switch (u) {
      case 'AX': return this.ax;
      case 'BX': return this.bx;
      case 'CX': return this.cx;
      case 'DX': return this.dx;
      case 'SI': return this.si;
      case 'DI': return this.di;
      case 'BP': return this.bp;
      case 'SP': return this.sp;
      case 'IP': return this.ip;
      case 'CS': return this.cs;
      case 'DS': return this.ds;
      case 'ES': return this.es;
      case 'SS': return this.ss;
      case 'FS': return this.fs;
      case 'GS': return this.gs;
      case 'AL': return this.al;
      case 'AH': return this.ah;
      case 'BL': return this.bl;
      case 'BH': return this.bh;
      case 'CL': return this.cl;
      case 'CH': return this.ch;
      case 'DL': return this.dl;
      case 'DH': return this.dh;
      case 'SPL': return this.spl;
      case 'BPL': return this.bpl;
      case 'SIL': return this.sil;
      case 'DIL': return this.dil;
      case 'R8B': return this.r8b;
      case 'R9B': return this.r9b;
      case 'R10B': return this.r10b;
      case 'R11B': return this.r11b;
      case 'R12B': return this.r12b;
      case 'R13B': return this.r13b;
      case 'R14B': return this.r14b;
      case 'R15B': return this.r15b;
      case 'R8W': return this.r8w;
      case 'R9W': return this.r9w;
      case 'R10W': return this.r10w;
      case 'R11W': return this.r11w;
      case 'R12W': return this.r12w;
      case 'R13W': return this.r13w;
      case 'R14W': return this.r14w;
      case 'R15W': return this.r15w;
      case 'EAX': return this.eax;
      case 'EBX': return this.ebx;
      case 'ECX': return this.ecx;
      case 'EDX': return this.edx;
      case 'ESI': return this.esi;
      case 'EDI': return this.edi;
      case 'EBP': return this.ebp;
      case 'ESP': return this.esp;
      case 'EIP': return this.eip;
      case 'R8D': return this.r8d;
      case 'R9D': return this.r9d;
      case 'R10D': return this.r10d;
      case 'R11D': return this.r11d;
      case 'R12D': return this.r12d;
      case 'R13D': return this.r13d;
      case 'R14D': return this.r14d;
      case 'R15D': return this.r15d;
      case 'MSW': return this.msw;
      case 'CR0': return this.cr0;
      case 'CR2': return this.cr2;
      case 'CR3': return this.cr3;
      case 'CR4': return this.cr4;
      case 'DR0': return this.dr0;
      case 'DR1': return this.dr1;
      case 'DR2': return this.dr2;
      case 'DR3': return this.dr3;
      case 'DR6': return this.dr6;
      case 'DR7': return this.dr7;
      case 'LDTR': return this.ldtr;
      case 'TR': return this.tr;
      case 'RAX': return Number(this.rax);
      case 'RBX': return Number(this.rbx);
      case 'RCX': return Number(this.rcx);
      case 'RDX': return Number(this.rdx);
      case 'RSI': return Number(this.rsi);
      case 'RDI': return Number(this.rdi);
      case 'RBP': return Number(this.rbp);
      case 'RSP': return Number(this.rsp);
      case 'RIP': return Number(this.rip);
      case 'R8': return Number(this.r8);
      case 'R9': return Number(this.r9);
      case 'R10': return Number(this.r10);
      case 'R11': return Number(this.r11);
      case 'R12': return Number(this.r12);
      case 'R13': return Number(this.r13);
      case 'R14': return Number(this.r14);
      case 'R15': return Number(this.r15);
      default: throw new Error(`Unknown register: ${name}`);
    }
  }

  setByName(name: string, val: number): void {
    const u = name.toUpperCase();
    switch (u) {
      case 'AX': this.ax = val & 0xFFFF; break;
      case 'BX': this.bx = val & 0xFFFF; break;
      case 'CX': this.cx = val & 0xFFFF; break;
      case 'DX': this.dx = val & 0xFFFF; break;
      case 'SI': this.si = val & 0xFFFF; break;
      case 'DI': this.di = val & 0xFFFF; break;
      case 'BP': this.bp = val & 0xFFFF; break;
      case 'SP': this.sp = val & 0xFFFF; break;
      case 'IP': this.ip = val & 0xFFFF; break;
      case 'CS': this.cs = val & 0xFFFF; break;
      case 'DS': this.ds = val & 0xFFFF; break;
      case 'ES': this.es = val & 0xFFFF; break;
      case 'SS': this.ss = val & 0xFFFF; break;
      case 'FS': this.fs = val & 0xFFFF; break;
      case 'GS': this.gs = val & 0xFFFF; break;
      case 'AL': this.al = val & 0xFF; break;
      case 'AH': this.ah = val & 0xFF; break;
      case 'BL': this.bl = val & 0xFF; break;
      case 'BH': this.bh = val & 0xFF; break;
      case 'CL': this.cl = val & 0xFF; break;
      case 'CH': this.ch = val & 0xFF; break;
      case 'DL': this.dl = val & 0xFF; break;
      case 'DH': this.dh = val & 0xFF; break;
      case 'SPL': this.spl = val & 0xFF; break;
      case 'BPL': this.bpl = val & 0xFF; break;
      case 'SIL': this.sil = val & 0xFF; break;
      case 'DIL': this.dil = val & 0xFF; break;
      case 'R8B': this.r8b = val & 0xFF; break;
      case 'R9B': this.r9b = val & 0xFF; break;
      case 'R10B': this.r10b = val & 0xFF; break;
      case 'R11B': this.r11b = val & 0xFF; break;
      case 'R12B': this.r12b = val & 0xFF; break;
      case 'R13B': this.r13b = val & 0xFF; break;
      case 'R14B': this.r14b = val & 0xFF; break;
      case 'R15B': this.r15b = val & 0xFF; break;
      case 'R8W': this.r8w = val & 0xFFFF; break;
      case 'R9W': this.r9w = val & 0xFFFF; break;
      case 'R10W': this.r10w = val & 0xFFFF; break;
      case 'R11W': this.r11w = val & 0xFFFF; break;
      case 'R12W': this.r12w = val & 0xFFFF; break;
      case 'R13W': this.r13w = val & 0xFFFF; break;
      case 'R14W': this.r14w = val & 0xFFFF; break;
      case 'R15W': this.r15w = val & 0xFFFF; break;
      case 'EAX': this.eax = val >>> 0; break;
      case 'EBX': this.ebx = val >>> 0; break;
      case 'ECX': this.ecx = val >>> 0; break;
      case 'EDX': this.edx = val >>> 0; break;
      case 'ESI': this.esi = val >>> 0; break;
      case 'EDI': this.edi = val >>> 0; break;
      case 'EBP': this.ebp = val >>> 0; break;
      case 'ESP': this.esp = val >>> 0; break;
      case 'EIP': this.eip = val >>> 0; break;
      case 'R8D': this.r8d = val >>> 0; break;
      case 'R9D': this.r9d = val >>> 0; break;
      case 'R10D': this.r10d = val >>> 0; break;
      case 'R11D': this.r11d = val >>> 0; break;
      case 'R12D': this.r12d = val >>> 0; break;
      case 'R13D': this.r13d = val >>> 0; break;
      case 'R14D': this.r14d = val >>> 0; break;
      case 'R15D': this.r15d = val >>> 0; break;
      case 'MSW': this.msw = val & 0xFFFF; break;
      case 'CR0': this.cr0 = val >>> 0; break;
      case 'CR2': this.cr2 = val >>> 0; break;
      case 'CR3': this.cr3 = val >>> 0; break;
      case 'CR4': this.cr4 = val >>> 0; break;
      case 'DR0': this.dr0 = val >>> 0; break;
      case 'DR1': this.dr1 = val >>> 0; break;
      case 'DR2': this.dr2 = val >>> 0; break;
      case 'DR3': this.dr3 = val >>> 0; break;
      case 'DR6': this.dr6 = val >>> 0; break;
      case 'DR7': this.dr7 = val >>> 0; break;
      case 'LDTR': this.ldtr = val & 0xFFFF; break;
      case 'TR': this.tr = val & 0xFFFF; break;
      case 'RAX': this.rax = BigInt(Math.trunc(val)); break;
      case 'RBX': this.rbx = BigInt(Math.trunc(val)); break;
      case 'RCX': this.rcx = BigInt(Math.trunc(val)); break;
      case 'RDX': this.rdx = BigInt(Math.trunc(val)); break;
      case 'RSI': this.rsi = BigInt(Math.trunc(val)); break;
      case 'RDI': this.rdi = BigInt(Math.trunc(val)); break;
      case 'RBP': this.rbp = BigInt(Math.trunc(val)); break;
      case 'RSP': this.rsp = BigInt(Math.trunc(val)); break;
      case 'RIP': this.rip = BigInt(Math.trunc(val)); break;
      case 'R8': this.r8 = BigInt(Math.trunc(val)); break;
      case 'R9': this.r9 = BigInt(Math.trunc(val)); break;
      case 'R10': this.r10 = BigInt(Math.trunc(val)); break;
      case 'R11': this.r11 = BigInt(Math.trunc(val)); break;
      case 'R12': this.r12 = BigInt(Math.trunc(val)); break;
      case 'R13': this.r13 = BigInt(Math.trunc(val)); break;
      case 'R14': this.r14 = BigInt(Math.trunc(val)); break;
      case 'R15': this.r15 = BigInt(Math.trunc(val)); break;
      default: throw new Error(`Unknown register: ${name}`);
    }
  }

  getReg64ByName(name: string): bigint {
    const u = name.toUpperCase();
    switch (u) {
      case 'RAX': return this.rax;
      case 'RCX': return this.rcx;
      case 'RDX': return this.rdx;
      case 'RBX': return this.rbx;
      case 'RSP': return this.rsp;
      case 'RBP': return this.rbp;
      case 'RSI': return this.rsi;
      case 'RDI': return this.rdi;
      case 'R8': return this.r8;
      case 'R9': return this.r9;
      case 'R10': return this.r10;
      case 'R11': return this.r11;
      case 'R12': return this.r12;
      case 'R13': return this.r13;
      case 'R14': return this.r14;
      case 'R15': return this.r15;
      case 'RIP': return this._rip;
      case 'TSC': return this.tsc;
      default: return BigInt(this.getByName(u) >>> 0);
    }
  }

  setReg64ByName(name: string, val: bigint, arch: CpuArch = 'x86_64'): void {
    const u = name.toUpperCase();
    const u64 = BigInt.asUintN(64, val);
    const u32 = u64 & 0xFFFFFFFFn;
    const zeroExt = getCpuSpec(arch).quirks.zeroExtend32To64;

    const write32 = (idx: number) => {
      if (zeroExt) {
        this.gprs[idx] = u32;
      } else {
        this.gprs[idx] = (this.gprs[idx] & ~0xFFFFFFFFn) | u32;
      }
    };

    switch (u) {
      case 'RAX': this.rax = u64; break;
      case 'RCX': this.rcx = u64; break;
      case 'RDX': this.rdx = u64; break;
      case 'RBX': this.rbx = u64; break;
      case 'RSP': this.rsp = u64; break;
      case 'RBP': this.rbp = u64; break;
      case 'RSI': this.rsi = u64; break;
      case 'RDI': this.rdi = u64; break;
      case 'R8': this.r8 = u64; break;
      case 'R9': this.r9 = u64; break;
      case 'R10': this.r10 = u64; break;
      case 'R11': this.r11 = u64; break;
      case 'R12': this.r12 = u64; break;
      case 'R13': this.r13 = u64; break;
      case 'R14': this.r14 = u64; break;
      case 'R15': this.r15 = u64; break;
      case 'RIP': this._rip = u64; break;
      case 'TSC': this.tsc = u64; break;
      case 'EAX': write32(0); break;
      case 'ECX': write32(1); break;
      case 'EDX': write32(2); break;
      case 'EBX': write32(3); break;
      case 'ESP': write32(4); break;
      case 'EBP': write32(5); break;
      case 'ESI': write32(6); break;
      case 'EDI': write32(7); break;
      case 'R8D': write32(8); break;
      case 'R9D': write32(9); break;
      case 'R10D': write32(10); break;
      case 'R11D': write32(11); break;
      case 'R12D': write32(12); break;
      case 'R13D': write32(13); break;
      case 'R14D': write32(14); break;
      case 'R15D': write32(15); break;
      case 'EIP':
        if (zeroExt) {
          this._rip = u32;
        } else {
          this._rip = (this._rip & ~0xFFFFFFFFn) | u32;
        }
        break;
      default:
        this.setByName(u, Number(u32));
        break;
    }
  }

  clone(): RegisterState {
    return {
      ax: this.ax,
      bx: this.bx,
      cx: this.cx,
      dx: this.dx,
      si: this.si,
      di: this.di,
      bp: this.bp,
      sp: this.sp,
      ip: this.ip,
      cs: this.cs,
      ds: this.ds,
      es: this.es,
      ss: this.ss,
      gprs: new BigUint64Array(this.gprs),
      rip: this._rip,
      fs: this.fs,
      gs: this.gs,
      cr0: this.cr0,
      cr2: this.cr2,
      cr3: this.cr3,
      cr4: this.cr4,
      dr0: this.dr0,
      dr1: this.dr1,
      dr2: this.dr2,
      dr3: this.dr3,
      dr6: this.dr6,
      dr7: this.dr7,
      gdtr: { base: this.gdtr.base, limit: this.gdtr.limit },
      idtr: { base: this.idtr.base, limit: this.idtr.limit },
      ldtr: this.ldtr,
      tr: this.tr,
      tsc: this.tsc,
      fpu: {
        raw: this.fpuRaw.slice(),
        top: this.fpuTop,
        cw: this.fpuCw,
        sw: this.fpuSw,
        tag: this.fpuTag,
        ip: this.fpuIp,
        dp: this.fpuDp,
        op: this.fpuOp,
      },
      vec: this.vec.slice(),
      mxcsr: this.mxcsr,
      msrs: new Map(this.msrs),
    };
  }

  restore(state: RegisterState): void {
    if (state.gprs) {
      this.gprs.set(state.gprs);
    } else {
      this.gprs.fill(0n);
      this.ax = state.ax;
      this.bx = state.bx;
      this.cx = state.cx;
      this.dx = state.dx;
      this.si = state.si;
      this.di = state.di;
      this.bp = state.bp;
      this.sp = state.sp;
    }
    if (state.rip !== undefined) {
      this._rip = state.rip;
    } else {
      this._rip = BigInt(state.ip & 0xFFFF);
    }
    this.cs = state.cs;
    this.ds = state.ds;
    this.es = state.es;
    this.ss = state.ss;
    if (state.fs !== undefined) this.fs = state.fs;
    if (state.gs !== undefined) this.gs = state.gs;
    if (state.cr0 !== undefined) this.cr0 = state.cr0;
    if (state.cr2 !== undefined) this.cr2 = state.cr2;
    if (state.cr3 !== undefined) this.cr3 = state.cr3;
    if (state.cr4 !== undefined) this.cr4 = state.cr4;
    if (state.dr0 !== undefined) this.dr0 = state.dr0;
    if (state.dr1 !== undefined) this.dr1 = state.dr1;
    if (state.dr2 !== undefined) this.dr2 = state.dr2;
    if (state.dr3 !== undefined) this.dr3 = state.dr3;
    if (state.dr6 !== undefined) this.dr6 = state.dr6;
    if (state.dr7 !== undefined) this.dr7 = state.dr7;
    if (state.gdtr) this.gdtr = { base: state.gdtr.base, limit: state.gdtr.limit };
    if (state.idtr) this.idtr = { base: state.idtr.base, limit: state.idtr.limit };
    if (state.ldtr !== undefined) this.ldtr = state.ldtr;
    if (state.tr !== undefined) this.tr = state.tr;
    if (state.tsc !== undefined) this.tsc = state.tsc;
    if (state.fpu) {
      this.fpuRaw.set(state.fpu.raw);
      this.fpuTop = state.fpu.top;
      this.fpuCw = state.fpu.cw;
      this.fpuSw = state.fpu.sw;
      this.fpuTag = state.fpu.tag;
      this.fpuIp = state.fpu.ip;
      this.fpuDp = state.fpu.dp;
      this.fpuOp = state.fpu.op;
    }
    if (state.vec) this.vec.set(state.vec);
    if (state.mxcsr !== undefined) this.mxcsr = state.mxcsr;
    if (state.msrs) {
      this.msrs.clear();
      for (const [k, v] of state.msrs) this.msrs.set(k, v);
    }
  }
}
