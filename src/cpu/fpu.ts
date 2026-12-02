/**
 * x87 FPU yürütücüsü (T-8): D8–DF ESC işlem kodlarının tamamı.
 * Durum Registers içindedir (fpuRaw/fpuTop/fpuCw/fpuSw/fpuTag) ve Step Back ile geri alınır.
 */
import type { Registers } from './registers.js';
import type { Flags } from './flags.js';
import type { DecodedModRM } from './decoder.js';
import * as SF from './softfloat80.js';
import type { F80, F80Exc, RoundMode } from './softfloat80.js';

export interface FpuHost {
  regs: Registers;
  flags: Flags;
  readBytes(m: DecodedModRM, n: number, extraOffset?: number): number[];
  writeBytes(m: DecodedModRM, bytes: number[], extraOffset?: number): void;
  /** 16-bit (true) ya da 32-bit (false) ortam düzeni (FSTENV/FSAVE) */
  env16: boolean;
  /** FNSTSW AX */
  setAx(v: number): void;
}

export interface FpuResult {
  /** Maskelenmemiş FPU istisnası (#MF) */
  fault?: string;
}

// Durum sözcüğü bitleri
const IE = 1 << 0, DE = 1 << 1, ZE = 1 << 2, OE = 1 << 3, UE = 1 << 4, PE = 1 << 5, SFB = 1 << 6, ES = 1 << 7;
const C0 = 1 << 8, C1 = 1 << 9, C2 = 1 << 10, C3 = 1 << 14, B = 1 << 15;

const TAG_VALID = 0, TAG_ZERO = 1, TAG_SPECIAL = 2, TAG_EMPTY = 3;

export class Fpu {
  constructor(private h: FpuHost) {}

  private get r() { return this.h.regs; }

  // --- Denetim sözcüğü ---
  private rc(): RoundMode { return ((this.r.fpuCw >> 10) & 3) as RoundMode; }
  private prec(): number {
    const pc = (this.r.fpuCw >> 8) & 3;
    return pc === 0 ? 24 : pc === 2 ? 53 : 64;
  }

  // --- Yığın ---
  private top(): number { return this.r.fpuTop & 7; }
  private phys(i: number): number { return (this.top() + i) & 7; }
  private tagOf(p: number): number { return (this.r.fpuTag >> (p * 2)) & 3; }
  private setTag(p: number, t: number): void {
    this.r.fpuTag = (this.r.fpuTag & ~(3 << (p * 2))) | (t << (p * 2));
  }
  private classify(v: F80): number {
    if (SF.isZero(v)) return TAG_ZERO;
    if (v.exp === 0x7FFF || v.exp === 0 || SF.isUnsupported(v)) return TAG_SPECIAL;
    return TAG_VALID;
  }
  private readPhys(p: number): F80 { return SF.fromBytes(this.r.fpuRaw, p * 10); }
  private writePhys(p: number, v: F80): void {
    SF.toBytes(v, this.r.fpuRaw, p * 10);
    this.setTag(p, this.classify(v));
  }
  isEmpty(i: number): boolean { return this.tagOf(this.phys(i)) === TAG_EMPTY; }

  /** ST(i) okur; boşsa yığın boşalması → belirsiz değer */
  st(i: number): F80 {
    const p = this.phys(i);
    if (this.tagOf(p) === TAG_EMPTY) {
      this.stackFault(false);
      return SF.F80_INDEFINITE;
    }
    return this.readPhys(p);
  }
  setSt(i: number, v: F80): void { this.writePhys(this.phys(i), v); }

  push(v: F80): void {
    const nt = (this.top() - 1) & 7;
    if (this.tagOf(nt) !== TAG_EMPTY) {
      this.stackFault(true);
      v = SF.F80_INDEFINITE;
    }
    this.r.fpuTop = nt;
    this.writePhys(nt, v);
  }
  pop(): void {
    this.setTag(this.top(), TAG_EMPTY);
    this.r.fpuTop = (this.top() + 1) & 7;
  }

  private stackFault(overflow: boolean): void {
    this.r.fpuSw |= IE | SFB;
    if (overflow) this.r.fpuSw |= C1; else this.r.fpuSw &= ~C1;
  }

  private applyExc(e: F80Exc): void {
    let sw = this.r.fpuSw;
    if (e.invalid) sw |= IE;
    if (e.denormal) sw |= DE;
    if (e.zeroDivide) sw |= ZE;
    if (e.overflow) sw |= OE;
    if (e.underflow) sw |= UE;
    if (e.precision) sw |= PE;
    if (e.roundedUp) sw |= C1; else if (e.precision) sw &= ~C1;
    this.r.fpuSw = sw;
  }

  /** Bekleyen maskelenmemiş istisna var mı (ES/B ayarlanır)? */
  private checkUnmasked(): string | undefined {
    const pending = this.r.fpuSw & 0x3F & ~(this.r.fpuCw & 0x3F);
    if (pending) {
      this.r.fpuSw |= ES | B;
      return `#MF: Maskelenmemiş FPU istisnası (SW=${this.r.fpuSw.toString(16).toUpperCase()}h)`;
    }
    this.r.fpuSw &= ~(ES | B);
    return undefined;
  }

  private syncTopIntoSw(): void {
    this.r.fpuSw = (this.r.fpuSw & ~(7 << 11)) | ((this.top() & 7) << 11);
  }

  finit(): void {
    this.r.fpuCw = 0x037F;
    this.r.fpuSw = 0;
    this.r.fpuTag = 0xFFFF;
    this.r.fpuTop = 0;
    this.r.fpuIp = 0n;
    this.r.fpuDp = 0n;
    this.r.fpuOp = 0;
  }

  // --- Bellek biçimleri ---
  private loadReal(m: DecodedModRM, kind: 32 | 64 | 80, e: F80Exc): F80 {
    const bytes = this.h.readBytes(m, kind / 8);
    if (kind === 80) return SF.fromBytes(bytes);
    let bits = 0n;
    for (let i = bytes.length - 1; i >= 0; i--) bits = (bits << 8n) | BigInt(bytes[i]);
    const v = kind === 32 ? SF.fromIeee(bits, 8, 23) : SF.fromIeee(bits, 11, 52);
    if (SF.isSNaN(v)) { e.invalid = true; return SF.quiet(v); }
    if (SF.isDenormal(v)) e.denormal = true;
    return v;
  }

  private storeReal(m: DecodedModRM, v: F80, kind: 32 | 64 | 80, e: F80Exc): void {
    if (kind === 80) { this.h.writeBytes(m, Array.from(SF.toBytes(v))); return; }
    const bits = kind === 32 ? SF.toIeee(v, 8, 23, this.rc(), e) : SF.toIeee(v, 11, 52, this.rc(), e);
    const out: number[] = [];
    let b = bits;
    for (let i = 0; i < kind / 8; i++) { out.push(Number(b & 0xFFn)); b >>= 8n; }
    this.h.writeBytes(m, out);
  }

  private loadInt(m: DecodedModRM, bits: 16 | 32 | 64): F80 {
    const bytes = this.h.readBytes(m, bits / 8);
    let v = 0n;
    for (let i = bytes.length - 1; i >= 0; i--) v = (v << 8n) | BigInt(bytes[i]);
    return SF.fromBigInt(BigInt.asIntN(bits, v));
  }

  private storeInt(m: DecodedModRM, v: F80, bits: 16 | 32 | 64, truncate: boolean, e: F80Exc): void {
    const n = SF.roundToIntegerBig(v, truncate ? 3 : this.rc(), e);
    const min = -(1n << BigInt(bits - 1));
    const max = (1n << BigInt(bits - 1)) - 1n;
    let out: bigint;
    if (n === null || n < min || n > max) {
      e.invalid = true;
      e.precision = false;
      out = min; // tamsayı belirsiz değeri
    } else {
      out = n;
    }
    let u = BigInt.asUintN(bits, out);
    const bytes: number[] = [];
    for (let i = 0; i < bits / 8; i++) { bytes.push(Number(u & 0xFFn)); u >>= 8n; }
    this.h.writeBytes(m, bytes);
  }

  // --- Karşılaştırma ---
  private setCompareCodes(c: -1 | 0 | 1 | 2): void {
    let sw = this.r.fpuSw & ~(C0 | C2 | C3);
    if (c === -1) sw |= C0;
    else if (c === 0) sw |= C3;
    else if (c === 2) sw |= C0 | C2 | C3;
    this.r.fpuSw = sw & ~C1;
  }

  private compare(a: F80, b: F80, unordered: boolean, e: F80Exc, toEflags: boolean): void {
    const c = SF.compare(a, b);
    if (c === 2) {
      if (!unordered || SF.isSNaN(a) || SF.isSNaN(b)) e.invalid = true;
    }
    if (toEflags) {
      const f = this.h.flags;
      f.zf = c === 0 || c === 2;
      f.pf = c === 2;
      f.cf = c === -1 || c === 2;
      f.of = false;
      f.sf = false;
      f.af = false;
      this.r.fpuSw &= ~C1;
    } else {
      this.setCompareCodes(c);
    }
  }

  private arith(op: number, a: F80, b: F80, e: F80Exc): F80 {
    const rc = this.rc();
    const p = this.prec();
    switch (op) {
      case 0: return SF.add(a, b, rc, p, e);
      case 1: return SF.mul(a, b, rc, p, e);
      case 4: return SF.sub(a, b, rc, p, e);
      case 5: return SF.sub(b, a, rc, p, e);
      case 6: return SF.div(a, b, rc, p, e);
      case 7: return SF.div(b, a, rc, p, e);
    }
    return a;
  }

  private fxam(): void {
    let sw = this.r.fpuSw & ~(C0 | C1 | C2 | C3);
    const p = this.phys(0);
    const v = this.readPhys(p);
    if (v.sign) sw |= C1;
    if (this.tagOf(p) === TAG_EMPTY) sw |= C3 | C0;
    else if (SF.isUnsupported(v)) { /* 000 */ }
    else if (SF.isNaN80(v)) sw |= C0;
    else if (SF.isInf(v)) sw |= C2 | C0;
    else if (SF.isZero(v)) sw |= C3;
    else if (SF.isDenormal(v)) sw |= C3 | C2;
    else sw |= C2;
    this.r.fpuSw = sw;
  }

  private transcendental(fn: (x: number) => number, x: F80, e: F80Exc): F80 {
    if (SF.isNaN80(x)) return SF.quiet(x);
    if (SF.isInf(x)) { e.invalid = true; return SF.F80_INDEFINITE; }
    e.precision = true;
    return SF.fromDouble(fn(SF.toDouble(x)));
  }

  // --- Ortam (FSTENV/FLDENV/FSAVE/FRSTOR) ---
  private envBytes(): number[] {
    this.syncTopIntoSw();
    const r = this.r;
    const w16 = (v: number) => [v & 0xFF, (v >> 8) & 0xFF];
    const w32 = (v: number | bigint) => {
      const n = Number(BigInt(v) & 0xFFFFFFFFn);
      return [n & 0xFF, (n >>> 8) & 0xFF, (n >>> 16) & 0xFF, (n >>> 24) & 0xFF];
    };
    if (this.h.env16) {
      return [...w16(r.fpuCw), ...w16(r.fpuSw), ...w16(r.fpuTag), ...w16(Number(r.fpuIp & 0xFFFFn)), ...w16(r.fpuOp & 0x7FF), ...w16(Number(r.fpuDp & 0xFFFFn)), ...w16(0)];
    }
    return [...w32(r.fpuCw | 0xFFFF0000), ...w32(r.fpuSw | 0xFFFF0000), ...w32(r.fpuTag | 0xFFFF0000), ...w32(r.fpuIp), ...w32(r.fpuOp & 0x7FF), ...w32(r.fpuDp), ...w32(0)];
  }

  private loadEnv(bytes: number[]): void {
    const r = this.r;
    const step = this.h.env16 ? 2 : 4;
    const rd = (i: number) => bytes[i * step] | (bytes[i * step + 1] << 8);
    r.fpuCw = rd(0);
    r.fpuSw = rd(1);
    r.fpuTag = rd(2);
    r.fpuTop = (r.fpuSw >> 11) & 7;
  }

  /** Bir ESC komutunu çalıştırır. opcode: D8..DF, m: ModRM */
  execute(opcode: number, m: DecodedModRM, ip: bigint): FpuResult {
    const r = this.r;
    const e: F80Exc = {};
    const grp = opcode & 7;
    const reg = m.reg & 7;
    const rmi = m.rm & 7;
    const isControl = (grp === 1 && !m.isReg && (reg === 4 || reg === 5 || reg === 6 || reg === 7))
      || (grp === 3 && m.isReg && (rmi === 2 || rmi === 3) && reg === 4)
      || (grp === 5 && !m.isReg && (reg === 4 || reg === 6 || reg === 7))
      || (grp === 7 && m.isReg && reg === 4);
    if (!isControl) {
      r.fpuIp = ip;
      r.fpuOp = ((opcode & 7) << 8) | (((m.isReg ? 3 : 0) << 6) | (reg << 3) | rmi);
      if (!m.isReg) r.fpuDp = m.offset64;
    }

    if (!m.isReg) {
      switch (grp) {
        case 0: // D8: m32real aritmetik
        case 4: { // DC: m64real aritmetik
          const v = this.loadReal(m, grp === 0 ? 32 : 64, e);
          if (reg === 2 || reg === 3) {
            this.compare(this.st(0), v, false, e, false);
            if (reg === 3) this.pop();
          } else {
            this.setSt(0, this.arith(reg, this.st(0), v, e));
          }
          break;
        }
        case 2: // DA: m32int
        case 6: { // DE: m16int
          const v = this.loadInt(m, grp === 2 ? 32 : 16);
          if (reg === 2 || reg === 3) {
            this.compare(this.st(0), v, false, e, false);
            if (reg === 3) this.pop();
          } else {
            this.setSt(0, this.arith(reg, this.st(0), v, e));
          }
          break;
        }
        case 1: // D9
          switch (reg) {
            case 0: this.push(this.loadReal(m, 32, e)); break;
            case 2: this.storeReal(m, this.st(0), 32, e); break;
            case 3: this.storeReal(m, this.st(0), 32, e); this.pop(); break;
            case 4: this.loadEnv(this.h.readBytes(m, this.h.env16 ? 14 : 28)); return {};
            case 5: { const b = this.h.readBytes(m, 2); r.fpuCw = b[0] | (b[1] << 8); return {}; }
            case 6: this.h.writeBytes(m, this.envBytes()); r.fpuCw |= 0x3F; return {};
            case 7: this.h.writeBytes(m, [r.fpuCw & 0xFF, (r.fpuCw >> 8) & 0xFF]); return {};
            default: return { fault: '#UD: Geçersiz D9 /1' };
          }
          break;
        case 3: // DB
          switch (reg) {
            case 0: this.push(this.loadInt(m, 32)); break;
            case 1: this.storeInt(m, this.st(0), 32, true, e); this.pop(); break;
            case 2: this.storeInt(m, this.st(0), 32, false, e); break;
            case 3: this.storeInt(m, this.st(0), 32, false, e); this.pop(); break;
            case 5: this.push(this.loadReal(m, 80, e)); break;
            case 7: this.storeReal(m, this.st(0), 80, e); this.pop(); break;
            default: return { fault: `#UD: Geçersiz DB /${reg}` };
          }
          break;
        case 5: // DD
          switch (reg) {
            case 0: this.push(this.loadReal(m, 64, e)); break;
            case 1: this.storeInt(m, this.st(0), 64, true, e); this.pop(); break;
            case 2: this.storeReal(m, this.st(0), 64, e); break;
            case 3: this.storeReal(m, this.st(0), 64, e); this.pop(); break;
            case 4: { // FRSTOR
              const envLen = this.h.env16 ? 14 : 28;
              const bytes = this.h.readBytes(m, envLen + 80);
              this.loadEnv(bytes.slice(0, envLen));
              for (let i = 0; i < 8; i++) {
                const p = (r.fpuTop + i) & 7;
                const tag = this.tagOf(p);
                r.fpuRaw.set(bytes.slice(envLen + i * 10, envLen + i * 10 + 10), p * 10);
                this.setTag(p, tag);
              }
              return {};
            }
            case 6: { // FNSAVE
              const env = this.envBytes();
              const regsOut: number[] = [];
              for (let i = 0; i < 8; i++) {
                const p = (r.fpuTop + i) & 7;
                regsOut.push(...Array.from(r.fpuRaw.slice(p * 10, p * 10 + 10)));
              }
              this.h.writeBytes(m, [...env, ...regsOut]);
              this.finit();
              return {};
            }
            case 7: this.syncTopIntoSw(); this.h.writeBytes(m, [r.fpuSw & 0xFF, (r.fpuSw >> 8) & 0xFF]); return {};
            default: return { fault: '#UD: Geçersiz DD /5' };
          }
          break;
        case 7: // DF
          switch (reg) {
            case 0: this.push(this.loadInt(m, 16)); break;
            case 1: this.storeInt(m, this.st(0), 16, true, e); this.pop(); break;
            case 2: this.storeInt(m, this.st(0), 16, false, e); break;
            case 3: this.storeInt(m, this.st(0), 16, false, e); this.pop(); break;
            case 4: this.push(SF.fromPackedBcd(this.h.readBytes(m, 10))); break;
            case 5: this.push(this.loadInt(m, 64)); break;
            case 6: this.h.writeBytes(m, SF.toPackedBcd(this.st(0), this.rc(), e)); this.pop(); break;
            case 7: this.storeInt(m, this.st(0), 64, false, e); this.pop(); break;
          }
          break;
      }
    } else {
      const i = rmi;
      switch (grp) {
        case 0: // D8 ST(0), ST(i)
          if (reg === 2 || reg === 3) {
            this.compare(this.st(0), this.st(i), false, e, false);
            if (reg === 3) this.pop();
          } else {
            this.setSt(0, this.arith(reg, this.st(0), this.st(i), e));
          }
          break;
        case 4: // DC ST(i), ST(0) — SUB/SUBR ve DIV/DIVR yer değiştirmiş
        case 6: { // DE ...P
          if (grp === 6 && reg === 3) {
            if (i !== 1) return { fault: '#UD: Geçersiz DE D8+i' };
            this.compare(this.st(0), this.st(1), false, e, false); // FCOMPP
            this.pop(); this.pop();
            break;
          }
          if (reg === 2 || reg === 3) { // DC D0/D8 (belgelenmemiş FCOM/FCOMP)
            this.compare(this.st(0), this.st(i), false, e, false);
            if (reg === 3) this.pop();
            break;
          }
          // DC/DE: hedef ST(i); E0=SUBR, E8=SUB, F0=DIVR, F8=DIV (ST(i) op ST(0))
          const map: Record<number, number> = { 0: 0, 1: 1, 4: 5, 5: 4, 6: 7, 7: 6 };
          this.setSt(i, this.arith(map[reg], this.st(i), this.st(0), e));
          if (grp === 6) this.pop();
          break;
        }
        case 1: // D9
          switch (reg) {
            case 0: { const v = this.st(i); this.push(v); break; }
            case 1: { // FXCH
              const a = this.st(0); const b2 = this.st(i);
              this.setSt(0, b2); this.setSt(i, a);
              r.fpuSw &= ~C1;
              break;
            }
            case 2: if (i !== 0) return { fault: '#UD' }; break; // FNOP
            case 3: { this.setSt(i, this.st(0)); this.pop(); break; } // FSTP1 (belgelenmemiş)
            case 4:
              switch (i) {
                case 0: this.setSt(0, SF.neg(this.st(0))); r.fpuSw &= ~C1; break; // FCHS
                case 1: this.setSt(0, SF.abs(this.st(0))); r.fpuSw &= ~C1; break; // FABS
                case 4: this.compare(this.st(0), SF.F80_ZERO, false, e, false); break; // FTST
                case 5: this.fxam(); break;
                default: return { fault: '#UD: Geçersiz D9 E0+i' };
              }
              break;
            case 5: {
              const consts: Record<number, () => F80> = {
                0: () => SF.ONE, 1: () => SF.constant('L2T', this.rc()), 2: () => SF.constant('L2E', this.rc()),
                3: () => SF.constant('PI', this.rc()), 4: () => SF.constant('LG2', this.rc()), 5: () => SF.constant('LN2', this.rc()),
                6: () => SF.F80_ZERO,
              };
              const f = consts[i];
              if (!f) return { fault: '#UD: Geçersiz D9 E8+i' };
              this.push(f());
              r.fpuSw &= ~C1;
              break;
            }
            case 6:
              switch (i) {
                case 0: { // F2XM1: 2^x - 1, -1<=x<=1
                  const x = this.st(0);
                  this.setSt(0, this.transcendental((v) => Math.expm1(v * Math.LN2), x, e));
                  break;
                }
                case 1: { // FYL2X: ST1 = ST1 × log2(ST0), pop
                  const x = this.st(0); const y = this.st(1);
                  let res: F80;
                  if (SF.isZero(x)) { e.zeroDivide = true; res = SF.inf(y.sign ^ 1); }
                  else if (x.sign) { e.invalid = true; res = SF.F80_INDEFINITE; }
                  else res = SF.mul(y, SF.fromDouble(Math.log2(SF.toDouble(x))), this.rc(), 64, e);
                  e.precision = true;
                  this.setSt(1, res); this.pop();
                  break;
                }
                case 2: { // FPTAN
                  const x = this.st(0);
                  if (Math.abs(SF.toDouble(x)) >= 2 ** 63) { r.fpuSw |= C2; break; }
                  r.fpuSw &= ~C2;
                  this.setSt(0, this.transcendental(Math.tan, x, e));
                  this.push(SF.ONE);
                  break;
                }
                case 3: { // FPATAN: ST1 = atan2(ST1, ST0), pop
                  const x = this.st(0); const y = this.st(1);
                  e.precision = true;
                  this.setSt(1, SF.fromDouble(Math.atan2(SF.toDouble(y), SF.toDouble(x))));
                  this.pop();
                  break;
                }
                case 4: { // FXTRACT
                  const x = this.st(0);
                  if (SF.isZero(x)) { e.zeroDivide = true; this.setSt(0, SF.inf(1)); this.push(x); break; }
                  const { exponent, significand } = SF.extract(x);
                  this.setSt(0, exponent);
                  this.push(significand);
                  break;
                }
                case 5: // FPREM1
                case 8: { // (D9 F8) FPREM — aşağıda
                  break;
                }
                case 6: r.fpuTop = (this.top() - 1) & 7; r.fpuSw &= ~C1; break; // FDECSTP
                case 7: r.fpuTop = (this.top() + 1) & 7; r.fpuSw &= ~C1; break; // FINCSTP
              }
              if (i === 5) this.doPrem(true, e);
              break;
            case 7:
              switch (i) {
                case 0: this.doPrem(false, e); break; // FPREM
                case 1: { // FYL2XP1
                  const x = this.st(0); const y = this.st(1);
                  e.precision = true;
                  this.setSt(1, SF.mul(y, SF.fromDouble(Math.log1p(SF.toDouble(x)) / Math.LN2), this.rc(), 64, e));
                  this.pop();
                  break;
                }
                case 2: this.setSt(0, SF.sqrt(this.st(0), this.rc(), this.prec(), e)); break; // FSQRT
                case 3: { // FSINCOS
                  const x = this.st(0);
                  if (Math.abs(SF.toDouble(x)) >= 2 ** 63) { r.fpuSw |= C2; break; }
                  r.fpuSw &= ~C2;
                  const d = SF.toDouble(x);
                  e.precision = true;
                  this.setSt(0, SF.fromDouble(Math.sin(d)));
                  this.push(SF.fromDouble(Math.cos(d)));
                  break;
                }
                case 4: this.setSt(0, SF.roundToIntegral(this.st(0), this.rc(), e)); break; // FRNDINT
                case 5: { // FSCALE
                  const n = SF.roundToIntegerBig(this.st(1), 3, {});
                  this.setSt(0, SF.scale(this.st(0), n === null ? 0 : Number(n), this.rc(), e));
                  break;
                }
                case 6: case 7: { // FSIN / FCOS
                  const x = this.st(0);
                  if (Math.abs(SF.toDouble(x)) >= 2 ** 63) { r.fpuSw |= C2; break; }
                  r.fpuSw &= ~C2;
                  this.setSt(0, this.transcendental(i === 6 ? Math.sin : Math.cos, x, e));
                  break;
                }
              }
              break;
        }
          break;
        case 2: // DA
          if (reg === 5 && i === 1) { // FUCOMPP
            this.compare(this.st(0), this.st(1), true, e, false);
            this.pop(); this.pop();
          } else if (reg <= 3) { // FCMOVB/E/BE/U
            const f = this.h.flags;
            const cond = [f.cf, f.zf, f.cf || f.zf, f.pf][reg];
            if (cond) this.setSt(0, this.st(i));
          } else {
            return { fault: '#UD: Geçersiz DA reg' };
          }
          break;
        case 3: // DB
          if (reg <= 3) { // FCMOVNB/NE/NBE/NU
            const f = this.h.flags;
            const cond = [!f.cf, !f.zf, !(f.cf || f.zf), !f.pf][reg];
            if (cond) this.setSt(0, this.st(i));
          } else if (reg === 4) {
            if (i === 2) r.fpuSw &= ~(0x3F | SFB | ES | B); // FNCLEX
            else if (i === 3) this.finit(); // FNINIT
            // E0 FENI, E1 FDISI, E4 FSETPM: 287+'da etkisiz
            return {};
          } else if (reg === 5 || reg === 6) { // FUCOMI / FCOMI
            this.compare(this.st(0), this.st(i), reg === 5, e, true);
          } else {
            return { fault: '#UD: Geçersiz DB reg' };
          }
          break;
        case 5: // DD
          switch (reg) {
            case 0: this.setTag(this.phys(i), TAG_EMPTY); break; // FFREE
            case 2: this.setSt(i, this.st(0)); break; // FST ST(i)
            case 3: this.setSt(i, this.st(0)); this.pop(); break; // FSTP ST(i)
            case 4: this.compare(this.st(0), this.st(i), true, e, false); break; // FUCOM
            case 5: this.compare(this.st(0), this.st(i), true, e, false); this.pop(); break; // FUCOMP
            default: return { fault: '#UD: Geçersiz DD reg' };
          }
          break;
        case 7: // DF
          if (reg === 4 && i === 0) { this.syncTopIntoSw(); this.h.setAx(r.fpuSw); return {}; } // FNSTSW AX
          if (reg === 0) { this.setTag(this.phys(i), TAG_EMPTY); this.pop(); break; } // FFREEP
          if (reg === 5 || reg === 6) { // FUCOMIP / FCOMIP
            this.compare(this.st(0), this.st(i), reg === 5, e, true);
            this.pop();
            break;
          }
          return { fault: '#UD: Geçersiz DF reg' };
      }
    }

    this.applyExc(e);
    this.syncTopIntoSw();
    const fault = this.checkUnmasked();
    return fault ? { fault } : {};
  }

  private doPrem(ieee: boolean, e: F80Exc): void {
    const r = this.r;
    const { r: rem, q, partial } = SF.remainder(this.st(0), this.st(1), ieee, e);
    this.setSt(0, rem);
    let sw = r.fpuSw & ~(C0 | C1 | C2 | C3);
    if (partial) {
      sw |= C2;
    } else {
      if (q & 1n) sw |= C1;
      if (q & 2n) sw |= C3;
      if (q & 4n) sw |= C0;
    }
    r.fpuSw = sw;
  }

  /** FWAIT/WAIT: bekleyen maskelenmemiş istisna varsa #MF */
  wait(): FpuResult {
    const fault = this.checkUnmasked();
    return fault ? { fault } : {};
  }

  // --- IDE için yardımcılar ---
  /** ST(i) değerini double olarak (boşsa null) */
  peek(i: number): number | null {
    if (this.isEmpty(i)) return null;
    return SF.toDouble(this.readPhys(this.phys(i)));
  }
}

/** Yazmaç panelinde göstermek için: ST(i) double değeri, boşsa null */
export function readStForDisplay(regs: Registers, i: number): number | null {
  const p = (regs.fpuTop + i) & 7;
  if (((regs.fpuTag >> (p * 2)) & 3) === TAG_EMPTY) return null;
  return SF.toDouble(SF.fromBytes(regs.fpuRaw, p * 10));
}
