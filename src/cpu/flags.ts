import { CpuArch, isCpuAtLeast } from './isaSpec.js';

export interface FlagsState {
  cf: boolean;
  pf: boolean;
  af: boolean;
  zf: boolean;
  sf: boolean;
  tf: boolean;
  if: boolean;
  df: boolean;
  of: boolean;
  iopl?: number;
  nt?: boolean;
  rf?: boolean;
  vm?: boolean;
  ac?: boolean;
  id?: boolean;
}

// Precomputed parity table for low 8 bits (1 if even number of 1s, 0 if odd)
export const PARITY_TABLE = new Uint8Array(256);
for (let i = 0; i < 256; i++) {
  let count = 0;
  for (let bit = 0; bit < 8; bit++) {
    if ((i >> bit) & 1) count++;
  }
  PARITY_TABLE[i] = (count % 2 === 0) ? 1 : 0;
}

export function computeParity(val: number): boolean {
  return PARITY_TABLE[val & 0xFF] === 1;
}

export class Flags {
  private arch: CpuArch = '8086';

  cf: boolean = false;
  pf: boolean = false;
  af: boolean = false;
  zf: boolean = false;
  sf: boolean = false;
  tf: boolean = false;
  if: boolean = true;  // By default interrupts enabled
  df: boolean = false; // 0 = forward (UP), 1 = backward (DOWN)
  of: boolean = false;

  // Extended EFLAGS / RFLAGS (286+ / 386+ / 486+ / Pentium+)
  iopl: number = 0;    // Bits 12..13 (80286+)
  nt: boolean = false; // Bit 14 (80286+)
  rf: boolean = false; // Bit 16 (80386+)
  vm: boolean = false; // Bit 17 (80386+)
  ac: boolean = false; // Bit 18 (80486+)
  id: boolean = false; // Bit 21 (Pentium+)

  setArch(arch: CpuArch): void {
    this.arch = arch;
  }

  reset(): void {
    this.cf = false;
    this.pf = false;
    this.af = false;
    this.zf = false;
    this.sf = false;
    this.tf = false;
    this.if = true;
    this.df = false;
    this.of = false;
    this.iopl = 0;
    this.nt = false;
    this.rf = false;
    this.vm = false;
    this.ac = false;
    this.id = false;
  }

  clone(): FlagsState {
    return {
      cf: this.cf,
      pf: this.pf,
      af: this.af,
      zf: this.zf,
      sf: this.sf,
      tf: this.tf,
      if: this.if,
      df: this.df,
      of: this.of,
      iopl: this.iopl,
      nt: this.nt,
      rf: this.rf,
      vm: this.vm,
      ac: this.ac,
      id: this.id,
    };
  }

  restore(state: FlagsState): void {
    this.cf = state.cf;
    this.pf = state.pf;
    this.af = state.af;
    this.zf = state.zf;
    this.sf = state.sf;
    this.tf = state.tf;
    this.if = state.if;
    this.df = state.df;
    this.of = state.of;
    this.iopl = state.iopl ?? 0;
    this.nt = state.nt ?? false;
    this.rf = state.rf ?? false;
    this.vm = state.vm ?? false;
    this.ac = state.ac ?? false;
    this.id = state.id ?? false;
  }

  // Packs lower 8 bits of flags for LAHF: SF:ZF:0:AF:0:PF:1:CF
  toLowByte(): number {
    let b = 0x02; // Bit 1 is always 1
    if (this.cf) b |= (1 << 0);
    if (this.pf) b |= (1 << 2);
    if (this.af) b |= (1 << 4);
    if (this.zf) b |= (1 << 6);
    if (this.sf) b |= (1 << 7);
    return b;
  }

  // Unpacks lower 8 bits of flags from AH for SAHF
  fromLowByte(b: number): void {
    this.cf = (b & (1 << 0)) !== 0;
    this.pf = (b & (1 << 2)) !== 0;
    this.af = (b & (1 << 4)) !== 0;
    this.zf = (b & (1 << 6)) !== 0;
    this.sf = (b & (1 << 7)) !== 0;
  }

  // Packs flags into a 16-bit word (for PUSHF / IRET)
  toWord(arch: CpuArch = this.arch): number {
    let w = isCpuAtLeast(arch, '80286') ? 0x0002 : 0xF002;
    if (this.cf) w |= (1 << 0);
    if (this.pf) w |= (1 << 2);
    if (this.af) w |= (1 << 4);
    if (this.zf) w |= (1 << 6);
    if (this.sf) w |= (1 << 7);
    if (this.tf) w |= (1 << 8);
    if (this.if) w |= (1 << 9);
    if (this.df) w |= (1 << 10);
    if (this.of) w |= (1 << 11);
    if (isCpuAtLeast(arch, '80286')) {
      w |= (this.iopl & 3) << 12;
      if (this.nt) w |= (1 << 14);
    }
    return w;
  }

  // Unpacks flags from a 16-bit word (for POPF)
  fromWord(w: number, arch: CpuArch = this.arch): void {
    this.cf = (w & (1 << 0)) !== 0;
    this.pf = (w & (1 << 2)) !== 0;
    this.af = (w & (1 << 4)) !== 0;
    this.zf = (w & (1 << 6)) !== 0;
    this.sf = (w & (1 << 7)) !== 0;
    this.tf = (w & (1 << 8)) !== 0;
    this.if = (w & (1 << 9)) !== 0;
    this.df = (w & (1 << 10)) !== 0;
    this.of = (w & (1 << 11)) !== 0;
    if (isCpuAtLeast(arch, '80286')) {
      this.iopl = (w >> 12) & 3;
      this.nt = (w & (1 << 14)) !== 0;
    }
  }

  toDword(arch: CpuArch = isCpuAtLeast(this.arch, '80386') ? this.arch : '80386'): number {
    let d = this.toWord(arch);
    if (isCpuAtLeast(arch, '80386')) {
      if (this.rf) d |= (1 << 16);
      if (this.vm) d |= (1 << 17);
    }
    if (isCpuAtLeast(arch, '80486')) {
      if (this.ac) d |= (1 << 18);
    }
    if (isCpuAtLeast(arch, 'pentium')) {
      if (this.id) d |= (1 << 21);
    }
    return d >>> 0;
  }

  fromDword(v: number, arch: CpuArch = isCpuAtLeast(this.arch, '80386') ? this.arch : '80386'): void {
    this.fromWord(v & 0xFFFF, arch);
    if (isCpuAtLeast(arch, '80386')) {
      this.rf = (v & (1 << 16)) !== 0;
      this.vm = (v & (1 << 17)) !== 0;
    }
    if (isCpuAtLeast(arch, '80486')) {
      this.ac = (v & (1 << 18)) !== 0;
    }
    if (isCpuAtLeast(arch, 'pentium')) {
      this.id = (v & (1 << 21)) !== 0;
    }
  }

  toQword(): bigint {
    return BigInt(this.toDword('x86_64'));
  }

  fromQword(v: bigint): void {
    this.fromDword(Number(v & 0xFFFFFFFFn), 'x86_64');
  }

  evalCondition(cc: number): boolean {
    switch (cc & 0x0F) {
      case 0x0: return this.of;                        // O
      case 0x1: return !this.of;                       // NO
      case 0x2: return this.cf;                        // B / C / NAE
      case 0x3: return !this.cf;                       // NB / NC / AE
      case 0x4: return this.zf;                        // E / Z
      case 0x5: return !this.zf;                       // NE / NZ
      case 0x6: return this.cf || this.zf;             // BE / NA
      case 0x7: return !this.cf && !this.zf;           // A / NBE
      case 0x8: return this.sf;                        // S
      case 0x9: return !this.sf;                       // NS
      case 0xA: return this.pf;                        // P / PE
      case 0xB: return !this.pf;                       // NP / PO
      case 0xC: return this.sf !== this.of;            // L / NGE
      case 0xD: return this.sf === this.of;            // GE / NL
      case 0xE: return this.zf || (this.sf !== this.of); // LE / NG
      case 0xF: return !this.zf && (this.sf === this.of); // G / NLE
      default: return false;
    }
  }

  // Updates flags for ADD / ADC: dest = a + b (+ carry)
  updateAdd(a: number, b: number, res: number, is16bit: boolean, cIn: number = 0): void {
    const mask = is16bit ? 0xFFFF : 0xFF;
    const signBit = is16bit ? 0x8000 : 0x80;
    const fullRes = a + b + cIn;

    this.cf = fullRes > mask;
    this.zf = (res & mask) === 0;
    this.sf = (res & signBit) !== 0;
    this.pf = PARITY_TABLE[res & 0xFF] === 1;
    this.af = ((a & 0x0F) + (b & 0x0F) + cIn) > 0x0F;

    const signA = (a & signBit) !== 0;
    const signB = (b & signBit) !== 0;
    const signRes = (res & signBit) !== 0;
    this.of = (signA === signB) && (signA !== signRes);
  }

  // Updates flags for SUB / SBB / CMP: dest = a - b (- borrow)
  updateSub(a: number, b: number, res: number, is16bit: boolean, bIn: number = 0): void {
    const mask = is16bit ? 0xFFFF : 0xFF;
    const signBit = is16bit ? 0x8000 : 0x80;

    const fullDiff = a - b - bIn;
    this.cf = fullDiff < 0;
    this.zf = (res & mask) === 0;
    this.sf = (res & signBit) !== 0;
    this.pf = PARITY_TABLE[res & 0xFF] === 1;
    this.af = ((a & 0x0F) - (b & 0x0F) - bIn) < 0;

    const signA = (a & signBit) !== 0;
    const signB = (b & signBit) !== 0;
    const signRes = (res & signBit) !== 0;
    this.of = (signA !== signB) && (signA !== signRes);
  }

  // INC updates all flags except CF!
  updateInc(a: number, res: number, is16bit: boolean): void {
    const mask = is16bit ? 0xFFFF : 0xFF;
    const signBit = is16bit ? 0x8000 : 0x80;

    this.zf = (res & mask) === 0;
    this.sf = (res & signBit) !== 0;
    this.pf = PARITY_TABLE[res & 0xFF] === 1;
    this.af = (a & 0x0F) === 0x0F;
    this.of = is16bit ? (a === 0x7FFF) : (a === 0x7F);
  }

  // DEC updates all flags except CF!
  updateDec(a: number, res: number, is16bit: boolean): void {
    const mask = is16bit ? 0xFFFF : 0xFF;
    const signBit = is16bit ? 0x8000 : 0x80;

    this.zf = (res & mask) === 0;
    this.sf = (res & signBit) !== 0;
    this.pf = PARITY_TABLE[res & 0xFF] === 1;
    this.af = (a & 0x0F) === 0;
    this.of = is16bit ? (a === 0x8000) : (a === 0x80);
  }

  // Updates flags for AND, OR, XOR, TEST: CF=0, OF=0, AF=0/undefined, SF, ZF, PF updated
  updateLogic(res: number, is16bit: boolean): void {
    const mask = is16bit ? 0xFFFF : 0xFF;
    const signBit = is16bit ? 0x8000 : 0x80;

    this.cf = false;
    this.of = false;
    this.af = false;
    this.zf = (res & mask) === 0;
    this.sf = (res & signBit) !== 0;
    this.pf = PARITY_TABLE[res & 0xFF] === 1;
  }

  // Updates flags for NEG: dest = 0 - a
  updateNeg(a: number, res: number, is16bit: boolean): void {
    const mask = is16bit ? 0xFFFF : 0xFF;
    this.cf = (a & mask) !== 0;
    this.updateSub(0, a, res, is16bit, 0);
  }

  // 8/16/32/64-bit BigInt arithmetic flag helpers
  updateAddN(a: bigint, b: bigint, res: bigint, bits: 8 | 16 | 32 | 64, cIn: bigint = 0n): void {
    const mask = (1n << BigInt(bits)) - 1n;
    const signBit = 1n << BigInt(bits - 1);
    const ua = a & mask;
    const ub = b & mask;
    const ures = res & mask;

    this.cf = (ua + ub + cIn) > mask;
    this.zf = ures === 0n;
    this.sf = (ures & signBit) !== 0n;
    this.pf = PARITY_TABLE[Number(ures & 0xFFn)] === 1;
    this.af = ((ua & 0xFn) + (ub & 0xFn) + cIn) > 0xFn;

    const signA = (ua & signBit) !== 0n;
    const signB = (ub & signBit) !== 0n;
    const signRes = (ures & signBit) !== 0n;
    this.of = (signA === signB) && (signA !== signRes);
  }

  updateSubN(a: bigint, b: bigint, res: bigint, bits: 8 | 16 | 32 | 64, bIn: bigint = 0n): void {
    const mask = (1n << BigInt(bits)) - 1n;
    const signBit = 1n << BigInt(bits - 1);
    const ua = a & mask;
    const ub = b & mask;
    const ures = res & mask;

    this.cf = (ua - ub - bIn) < 0n;
    this.zf = ures === 0n;
    this.sf = (ures & signBit) !== 0n;
    this.pf = PARITY_TABLE[Number(ures & 0xFFn)] === 1;
    this.af = ((ua & 0xFn) - (ub & 0xFn) - bIn) < 0n;

    const signA = (ua & signBit) !== 0n;
    const signB = (ub & signBit) !== 0n;
    const signRes = (ures & signBit) !== 0n;
    this.of = (signA !== signB) && (signA !== signRes);
  }

  updateIncN(a: bigint, res: bigint, bits: 8 | 16 | 32 | 64): void {
    const mask = (1n << BigInt(bits)) - 1n;
    const signBit = 1n << BigInt(bits - 1);
    const ua = a & mask;
    const ures = res & mask;

    this.zf = ures === 0n;
    this.sf = (ures & signBit) !== 0n;
    this.pf = PARITY_TABLE[Number(ures & 0xFFn)] === 1;
    this.af = (ua & 0xFn) === 0xFn;
    this.of = ua === (signBit - 1n);
  }

  updateDecN(a: bigint, res: bigint, bits: 8 | 16 | 32 | 64): void {
    const mask = (1n << BigInt(bits)) - 1n;
    const signBit = 1n << BigInt(bits - 1);
    const ua = a & mask;
    const ures = res & mask;

    this.zf = ures === 0n;
    this.sf = (ures & signBit) !== 0n;
    this.pf = PARITY_TABLE[Number(ures & 0xFFn)] === 1;
    this.af = (ua & 0xFn) === 0n;
    this.of = ua === signBit;
  }

  updateLogicN(res: bigint, bits: 8 | 16 | 32 | 64): void {
    const mask = (1n << BigInt(bits)) - 1n;
    const signBit = 1n << BigInt(bits - 1);
    const ures = res & mask;

    this.cf = false;
    this.of = false;
    this.af = false;
    this.zf = ures === 0n;
    this.sf = (ures & signBit) !== 0n;
    this.pf = PARITY_TABLE[Number(ures & 0xFFn)] === 1;
  }

  updateNegN(a: bigint, res: bigint, bits: 8 | 16 | 32 | 64): void {
    const mask = (1n << BigInt(bits)) - 1n;
    this.updateSubN(0n, a & mask, res, bits, 0n);
  }
}
