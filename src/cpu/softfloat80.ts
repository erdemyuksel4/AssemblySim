/**
 * x87 80-bit genişletilmiş kesinlikli kayan nokta (T-8).
 * Biçim: 1 işaret + 15 bit üs (bias 16383) + 64 bit mantis (açık tamsayı biti, bit 63).
 * Toplama/çıkarma/çarpma/bölme/karekök BigInt ile tam hesaplanıp denetim sözcüğündeki
 * yuvarlama moduna (RC) ve kesinliğe (PC) göre bit düzeyinde doğru yuvarlanır.
 * Aşkın işlevler (sin, cos, atan, log2, 2^x) JS double ile hesaplanır.
 */

export interface F80 {
  sign: number;   // 0 | 1
  exp: number;    // 0..0x7FFF (taraflı)
  mant: bigint;   // 64 bit
}

export type RoundMode = 0 | 1 | 2 | 3; // 0 en yakın-çift, 1 aşağı (-inf), 2 yukarı (+inf), 3 sıfıra

export const BIAS = 16383;
const MANT_BITS = 64n;
const INT_BIT = 1n << 63n;
const MANT_MASK = (1n << 64n) - 1n;

/** Kesinlik/istisna bayrakları (çağıran FPU durum sözcüğüne işler). */
export interface F80Exc {
  invalid?: boolean;
  denormal?: boolean;
  zeroDivide?: boolean;
  overflow?: boolean;
  underflow?: boolean;
  precision?: boolean;
  roundedUp?: boolean;
}

export const F80_ZERO: F80 = { sign: 0, exp: 0, mant: 0n };
export const F80_INDEFINITE: F80 = { sign: 1, exp: 0x7FFF, mant: 0xC000000000000000n };

export const isZero = (a: F80) => a.exp === 0 && a.mant === 0n;
export const isInf = (a: F80) => a.exp === 0x7FFF && (a.mant & ~INT_BIT & MANT_MASK) === 0n;
export const isNaN80 = (a: F80) => a.exp === 0x7FFF && (a.mant & ~INT_BIT & MANT_MASK) !== 0n;
export const isSNaN = (a: F80) => isNaN80(a) && (a.mant & (1n << 62n)) === 0n;
export const isDenormal = (a: F80) => a.exp === 0 && a.mant !== 0n;
/** 8087'nin desteklenmeyen biçimleri (ör. tamsayı biti 0 olan normal sayı) */
export const isUnsupported = (a: F80) => a.exp !== 0 && (a.mant & INT_BIT) === 0n;

export function quiet(a: F80): F80 {
  return { sign: a.sign, exp: 0x7FFF, mant: a.mant | (1n << 62n) | INT_BIT };
}

export function inf(sign: number): F80 {
  return { sign, exp: 0x7FFF, mant: INT_BIT };
}

export function neg(a: F80): F80 {
  return { ...a, sign: a.sign ^ 1 };
}

export function abs(a: F80): F80 {
  return { ...a, sign: 0 };
}

// --- Ham 10 bayt <-> F80 ---
export function fromBytes(b: Uint8Array | number[], off = 0): F80 {
  let mant = 0n;
  for (let i = 7; i >= 0; i--) mant = (mant << 8n) | BigInt(b[off + i] & 0xFF);
  const se = (b[off + 8] & 0xFF) | ((b[off + 9] & 0xFF) << 8);
  return { sign: (se >> 15) & 1, exp: se & 0x7FFF, mant };
}

export function toBytes(a: F80, out: Uint8Array | number[] = new Uint8Array(10), off = 0): Uint8Array | number[] {
  let m = a.mant & MANT_MASK;
  for (let i = 0; i < 8; i++) { out[off + i] = Number(m & 0xFFn); m >>= 8n; }
  const se = (a.sign << 15) | (a.exp & 0x7FFF);
  out[off + 8] = se & 0xFF;
  out[off + 9] = (se >> 8) & 0xFF;
  return out;
}

function bitLength(n: bigint): number {
  return n === 0n ? 0 : n.toString(2).length;
}

/**
 * Tam sonucu yuvarlar: değer = (-1)^sign × m × 2^e2 (m >= 0, sticky: m'nin altında sıfır olmayan bit var mı).
 * precBits: 64 / 53 / 24 (PC alanı).
 */
export function roundPack(sign: number, m: bigint, e2: number, sticky: boolean, rc: RoundMode, precBits = 64, exc: F80Exc = {}): F80 {
  if (m === 0n) {
    if (!sticky) return { sign, exp: 0, mant: 0n };
  }
  // Normalleştir: m'yi tam olarak precBits+? bit olacak şekilde değil, önce 64 bite hizala
  let len = bitLength(m);
  // değer = m × 2^e2; normal biçimde tamsayı biti 2^(exp-BIAS)
  let exp = e2 + len - 1 + BIAS; // m'nin en üst biti tamsayı biti olsun
  // Hedef: 64-bit mantis (üst bit = 63). Kesinlik precBits; alt (64-precBits) bit sıfır olur.
  let shift = len - precBits; // m'den atılacak bit sayısı (precBits hanelik mantis için)
  if (exp <= 0) {
    // Denormal bölge: üs 1'de sabitlenir, mantis sağa kayar (tamsayı biti 0)
    shift += 1 - exp;
    exp = 0;
    exc.underflow = true;
  }
  let kept: bigint;
  let roundBits = false;
  let half = false;
  let lowerSticky = sticky;
  if (shift > 0) {
    const sh = BigInt(shift);
    kept = m >> sh;
    const rem = m & ((1n << sh) - 1n);
    const halfVal = 1n << (sh - 1n);
    half = rem >= halfVal;
    lowerSticky = lowerSticky || (rem & (halfVal - 1n)) !== 0n;
    roundBits = rem !== 0n || sticky;
  } else {
    kept = m << BigInt(-shift);
    roundBits = sticky;
    half = false;
  }
  let inc = false;
  if (roundBits) {
    exc.precision = true;
    switch (rc) {
      case 0: inc = half && (lowerSticky || (kept & 1n) === 1n); break;
      case 1: inc = sign === 1; break;
      case 2: inc = sign === 0; break;
      case 3: inc = false; break;
    }
  }
  if (!roundBits) exc.underflow = exc.underflow && false;
  if (inc) {
    kept += 1n;
    exc.roundedUp = true;
    if (bitLength(kept) > precBits) {
      if (exp === 0 && shift > 0) {
        // denormal → normal sınırını geçti
      }
      kept >>= 1n;
      exp += 1;
    }
  }
  // Denormal ve yuvarlama sonrası normalleşme
  if (exp === 0) {
    const mant = kept << BigInt(64 - precBits);
    if ((mant & INT_BIT) !== 0n) return { sign, exp: 1, mant };
    return { sign, exp: 0, mant };
  }
  if (exp >= 0x7FFF) {
    exc.overflow = true;
    exc.precision = true;
    // Taşma: yuvarlama moduna göre sonsuz ya da en büyük sonlu sayı
    const toInf = rc === 0 || (rc === 1 && sign === 1) || (rc === 2 && sign === 0);
    if (toInf) return inf(sign);
    return { sign, exp: 0x7FFE, mant: ((1n << BigInt(precBits)) - 1n) << BigInt(64 - precBits) };
  }
  return { sign, exp, mant: kept << BigInt(64 - precBits) };
}

/** Sonlu sayıyı (m, e2) çiftine açar: değer = mant × 2^(exp - BIAS - 63) */
function unpack(a: F80): { m: bigint; e2: number } {
  if (a.exp === 0) return { m: a.mant, e2: 1 - BIAS - 63 };
  return { m: a.mant, e2: a.exp - BIAS - 63 };
}

function nanResult(a: F80, b: F80 | null, exc: F80Exc): F80 {
  if (isSNaN(a) || (b && isSNaN(b))) exc.invalid = true;
  if (isNaN80(a) && b && isNaN80(b)) {
    // Daha büyük anlamlı kısmı olan NaN seçilir
    return quiet((a.mant & MANT_MASK) >= (b.mant & MANT_MASK) ? a : b);
  }
  return quiet(isNaN80(a) ? a : b!);
}

export function add(a: F80, b: F80, rc: RoundMode, prec = 64, exc: F80Exc = {}): F80 {
  if (isNaN80(a) || isNaN80(b)) return nanResult(a, b, exc);
  if (isInf(a) || isInf(b)) {
    if (isInf(a) && isInf(b) && a.sign !== b.sign) { exc.invalid = true; return F80_INDEFINITE; }
    return isInf(a) ? a : b;
  }
  if (isDenormal(a) || isDenormal(b)) exc.denormal = true;
  if (isZero(a) && isZero(b)) {
    const sign = a.sign === b.sign ? a.sign : (rc === 1 ? 1 : 0);
    return { sign, exp: 0, mant: 0n };
  }
  if (isZero(a)) return roundPack(b.sign, unpack(b).m, unpack(b).e2, false, rc, prec, exc);
  if (isZero(b)) return roundPack(a.sign, unpack(a).m, unpack(a).e2, false, rc, prec, exc);
  const ua = unpack(a);
  const ub = unpack(b);
  const e = Math.min(ua.e2, ub.e2);
  // Aşırı üs farkında küçük işlenen yalnız sticky olarak etkiler
  let ma = ua.m;
  let mb = ub.m;
  let ea = ua.e2;
  let eb = ub.e2;
  let sticky = false;
  const LIMIT = 200;
  if (ea - eb > LIMIT) { mb = mb !== 0n ? 1n : 0n; eb = ea - LIMIT; sticky = false; }
  if (eb - ea > LIMIT) { ma = ma !== 0n ? 1n : 0n; ea = eb - LIMIT; }
  const base = Math.min(ea, eb);
  const va = (a.sign ? -1n : 1n) * (ma << BigInt(ea - base));
  const vb = (b.sign ? -1n : 1n) * (mb << BigInt(eb - base));
  const sum = va + vb;
  void e;
  if (sum === 0n) return { sign: rc === 1 ? 1 : 0, exp: 0, mant: 0n };
  const sign = sum < 0n ? 1 : 0;
  return roundPack(sign, sum < 0n ? -sum : sum, base, sticky, rc, prec, exc);
}

export function sub(a: F80, b: F80, rc: RoundMode, prec = 64, exc: F80Exc = {}): F80 {
  if (isNaN80(b)) return add(a, b, rc, prec, exc);
  return add(a, neg(b), rc, prec, exc);
}

export function mul(a: F80, b: F80, rc: RoundMode, prec = 64, exc: F80Exc = {}): F80 {
  if (isNaN80(a) || isNaN80(b)) return nanResult(a, b, exc);
  const sign = a.sign ^ b.sign;
  if (isInf(a) || isInf(b)) {
    if (isZero(a) || isZero(b)) { exc.invalid = true; return F80_INDEFINITE; }
    return inf(sign);
  }
  if (isDenormal(a) || isDenormal(b)) exc.denormal = true;
  if (isZero(a) || isZero(b)) return { sign, exp: 0, mant: 0n };
  const ua = unpack(a);
  const ub = unpack(b);
  return roundPack(sign, ua.m * ub.m, ua.e2 + ub.e2, false, rc, prec, exc);
}

export function div(a: F80, b: F80, rc: RoundMode, prec = 64, exc: F80Exc = {}): F80 {
  if (isNaN80(a) || isNaN80(b)) return nanResult(a, b, exc);
  const sign = a.sign ^ b.sign;
  if (isInf(a)) {
    if (isInf(b)) { exc.invalid = true; return F80_INDEFINITE; }
    return inf(sign);
  }
  if (isInf(b)) return { sign, exp: 0, mant: 0n };
  if (isZero(b)) {
    if (isZero(a)) { exc.invalid = true; return F80_INDEFINITE; }
    exc.zeroDivide = true;
    return inf(sign);
  }
  if (isDenormal(a) || isDenormal(b)) exc.denormal = true;
  if (isZero(a)) return { sign, exp: 0, mant: 0n };
  const ua = unpack(a);
  const ub = unpack(b);
  const SH = 140n;
  const num = ua.m << SH;
  const q = num / ub.m;
  const r = num % ub.m;
  return roundPack(sign, q, ua.e2 - ub.e2 - Number(SH), r !== 0n, rc, prec, exc);
}

function isqrt(n: bigint): bigint {
  if (n < 2n) return n;
  let x = 1n << BigInt(Math.ceil(bitLength(n) / 2));
  while (true) {
    const y = (x + n / x) >> 1n;
    if (y >= x) return x;
    x = y;
  }
}

export function sqrt(a: F80, rc: RoundMode, prec = 64, exc: F80Exc = {}): F80 {
  if (isNaN80(a)) return nanResult(a, null, exc);
  if (isZero(a)) return a;
  if (a.sign) { exc.invalid = true; return F80_INDEFINITE; }
  if (isInf(a)) return a;
  if (isDenormal(a)) exc.denormal = true;
  const ua = unpack(a);
  let m = ua.m;
  let e = ua.e2;
  if ((e & 1) !== 0) { m <<= 1n; e -= 1; }
  const SH = 140n; // çift
  const n = m << SH;
  const r = isqrt(n);
  return roundPack(0, r, (e - Number(SH)) / 2, r * r !== n, rc, prec, exc);
}

/** Karşılaştırma: -1 küçük, 0 eşit, 1 büyük, 2 sırasız (NaN) */
export function compare(a: F80, b: F80): -1 | 0 | 1 | 2 {
  if (isNaN80(a) || isNaN80(b)) return 2;
  if (isZero(a) && isZero(b)) return 0;
  if (isInf(a) || isInf(b)) {
    const va = isInf(a) ? (a.sign ? -1 : 1) : 0;
    const vb = isInf(b) ? (b.sign ? -1 : 1) : 0;
    if (isInf(a) && isInf(b)) return va === vb ? 0 : va < vb ? -1 : 1;
    if (isInf(a)) return va < 0 ? -1 : 1;
    return vb < 0 ? 1 : -1;
  }
  const d = sub(a, b, 0, 64, {});
  if (isZero(d)) return 0;
  return d.sign ? -1 : 1;
}

// --- Dönüşümler ---
export function fromBigInt(v: bigint): F80 {
  if (v === 0n) return { sign: 0, exp: 0, mant: 0n };
  const sign = v < 0n ? 1 : 0;
  const m = v < 0n ? -v : v;
  return roundPack(sign, m, 0, false, 0, 64, {});
}

/** Tamsayıya yuvarla (RC) — FIST/FRNDINT için. */
export function roundToIntegerBig(a: F80, rc: RoundMode, exc: F80Exc = {}): bigint | null {
  if (isNaN80(a) || isInf(a)) return null;
  if (isZero(a)) return 0n;
  const { m, e2 } = unpack(a);
  if (e2 >= 0) return (a.sign ? -1n : 1n) * (m << BigInt(e2));
  const sh = BigInt(-e2);
  if (sh > 200n) {
    exc.precision = true;
    if (rc === 1 && a.sign) return -1n;
    if (rc === 2 && !a.sign) return 1n;
    return 0n;
  }
  let q = m >> sh;
  const rem = m & ((1n << sh) - 1n);
  const half = 1n << (sh - 1n);
  if (rem !== 0n) {
    exc.precision = true;
    let inc = false;
    switch (rc) {
      case 0: inc = rem > half || (rem === half && (q & 1n) === 1n); break;
      case 1: inc = a.sign === 1; break;
      case 2: inc = a.sign === 0; break;
      case 3: inc = false; break;
    }
    if (inc) q += 1n;
  }
  return a.sign ? -q : q;
}

export function roundToIntegral(a: F80, rc: RoundMode, exc: F80Exc = {}): F80 {
  if (isNaN80(a)) return nanResult(a, null, exc);
  if (isInf(a) || isZero(a)) return a;
  const v = roundToIntegerBig(a, rc, exc)!;
  if (v === 0n) return { sign: a.sign, exp: 0, mant: 0n };
  return fromBigInt(v);
}

/** IEEE754 binary64 → F80 (tam) */
export function fromDouble(d: number): F80 {
  const buf = new DataView(new ArrayBuffer(8));
  buf.setFloat64(0, d, true);
  const bits = buf.getBigUint64(0, true);
  return fromIeee(bits, 11, 52);
}

/** IEEE754 binary32 → F80 (tam) */
export function fromFloat(f: number): F80 {
  const buf = new DataView(new ArrayBuffer(4));
  buf.setFloat32(0, f, true);
  return fromIeee(BigInt(buf.getUint32(0, true)), 8, 23);
}

export function fromIeee(bits: bigint, expBits: number, fracBits: number): F80 {
  const sign = Number((bits >> BigInt(expBits + fracBits)) & 1n);
  const e = Number((bits >> BigInt(fracBits)) & ((1n << BigInt(expBits)) - 1n));
  const frac = bits & ((1n << BigInt(fracBits)) - 1n);
  const bias = (1 << (expBits - 1)) - 1;
  const maxE = (1 << expBits) - 1;
  if (e === maxE) {
    if (frac === 0n) return inf(sign);
    return { sign, exp: 0x7FFF, mant: INT_BIT | (frac << BigInt(63 - fracBits)) };
  }
  if (e === 0) {
    if (frac === 0n) return { sign, exp: 0, mant: 0n };
    return roundPack(sign, frac, 1 - bias - fracBits, false, 0, 64, {});
  }
  return { sign, exp: e - bias + BIAS, mant: INT_BIT | (frac << BigInt(63 - fracBits)) };
}

/** F80 → IEEE (binary32/64) bit deseni, RC ile yuvarlayarak */
export function toIeee(a: F80, expBits: number, fracBits: number, rc: RoundMode, exc: F80Exc = {}): bigint {
  const total = 1 + expBits + fracBits;
  const signBit = BigInt(a.sign) << BigInt(total - 1);
  const bias = (1 << (expBits - 1)) - 1;
  const maxE = (1 << expBits) - 1;
  if (isNaN80(a)) {
    if (isSNaN(a)) exc.invalid = true;
    const frac = ((a.mant & ~INT_BIT & MANT_MASK) >> BigInt(63 - fracBits)) | (1n << BigInt(fracBits - 1));
    return signBit | (BigInt(maxE) << BigInt(fracBits)) | frac;
  }
  if (isInf(a)) return signBit | (BigInt(maxE) << BigInt(fracBits));
  if (isZero(a)) return signBit;
  const { m, e2 } = unpack(a);
  // Hedef biçimde yuvarla: önce kesinlik (fracBits+1), sonra üs aralığı
  const len = bitLength(m);
  let e = e2 + len - 1 + bias; // taraflı hedef üs
  let shift = len - (fracBits + 1);
  if (e <= 0) { shift += 1 - e; e = 0; }
  let kept: bigint;
  let rem = 0n;
  let sh = 0n;
  if (shift > 0) {
    sh = BigInt(shift);
    kept = m >> sh;
    rem = m & ((1n << sh) - 1n);
  } else {
    kept = m << BigInt(-shift);
  }
  if (rem !== 0n) {
    exc.precision = true;
    const half = 1n << (sh - 1n);
    let inc = false;
    switch (rc) {
      case 0: inc = rem > half || (rem === half && (kept & 1n) === 1n); break;
      case 1: inc = a.sign === 1; break;
      case 2: inc = a.sign === 0; break;
      case 3: inc = false; break;
    }
    if (inc) {
      kept += 1n;
      if (e === 0) {
        if (kept >= (1n << BigInt(fracBits))) e = 1;
      } else if (kept >= (1n << BigInt(fracBits + 1))) {
        kept >>= 1n;
        e += 1;
      }
    }
    if (e === 0) exc.underflow = true;
  }
  if (e >= maxE) {
    exc.overflow = true;
    exc.precision = true;
    const toInf = rc === 0 || (rc === 1 && a.sign === 1) || (rc === 2 && a.sign === 0);
    if (toInf) return signBit | (BigInt(maxE) << BigInt(fracBits));
    return signBit | (BigInt(maxE - 1) << BigInt(fracBits)) | ((1n << BigInt(fracBits)) - 1n);
  }
  const fracOut = kept & ((1n << BigInt(fracBits)) - 1n);
  return signBit | (BigInt(e) << BigInt(fracBits)) | fracOut;
}

export function toDouble(a: F80): number {
  const bits = toIeee(a, 11, 52, 0);
  const buf = new DataView(new ArrayBuffer(8));
  buf.setBigUint64(0, bits, true);
  return buf.getFloat64(0, true);
}

export function toFloat32Bits(a: F80, rc: RoundMode, exc: F80Exc = {}): number {
  return Number(toIeee(a, 8, 23, rc, exc));
}

export function toFloat64Bits(a: F80, rc: RoundMode, exc: F80Exc = {}): bigint {
  return toIeee(a, 11, 52, rc, exc);
}

/** Sabitler (FLDPI vb.) — 66 bit kesinlikli değerlerden RC'ye göre yuvarlanır (gerçek 8087 davranışı). */
const CONST_66: Record<string, { m: bigint; e2: number }> = {
  // değer = m × 2^e2 ; m 66 bit
  PI: { m: 0x3243F6A8885A308D3n, e2: -64 },       // π
  L2T: { m: 0x35269E12F346E2BF9n, e2: -64 },      // log2(10)
  L2E: { m: 0x2E2A8ECA5705FC2EEn, e2: -65 },      // log2(e)
  LG2: { m: 0x268826A13EF3FDE62n, e2: -67 },      // log10(2)
  LN2: { m: 0x2C5C85FDF473DE6AFn, e2: -66 },      // ln(2)
};

export function constant(name: 'PI' | 'L2T' | 'L2E' | 'LG2' | 'LN2', rc: RoundMode): F80 {
  const c = CONST_66[name];
  return roundPack(0, c.m, c.e2, false, rc, 64, {});
}

export const ONE: F80 = { sign: 0, exp: BIAS, mant: INT_BIT };

/** Kalan (FPREM: kesme, FPREM1: IEEE en yakın). Kısmi azaltma 63 biti aşarsa C2=1 döner. */
export function remainder(a: F80, b: F80, ieee: boolean, exc: F80Exc = {}): { r: F80; q: bigint; partial: boolean } {
  if (isNaN80(a) || isNaN80(b)) return { r: nanResult(a, b, exc), q: 0n, partial: false };
  if (isInf(a) || isZero(b)) { exc.invalid = true; return { r: F80_INDEFINITE, q: 0n, partial: false }; }
  if (isZero(a) || isInf(b)) return { r: a, q: 0n, partial: false };
  const ua = unpack(a);
  const ub = unpack(b);
  const expDiff = (ua.e2 + bitLength(ua.m)) - (ub.e2 + bitLength(ub.m));
  if (expDiff >= 64) {
    // Kısmi azaltma: üssü 32..63 bit azalt
    const n = expDiff - 32 - ((expDiff - 32) % 32 === 0 ? 0 : 0);
    const reduceBy = Math.max(32, n);
    // a - trunc(a / (b·2^k)) · b·2^k
    const scaledB = { m: ub.m, e2: ub.e2 + (expDiff - reduceBy) };
    const base = Math.min(ua.e2, scaledB.e2);
    const A = ua.m << BigInt(ua.e2 - base);
    const B = scaledB.m << BigInt(scaledB.e2 - base);
    const q = A / B;
    const R = A - q * B;
    return { r: R === 0n ? { sign: a.sign, exp: 0, mant: 0n } : roundPack(a.sign, R, base, false, 0, 64, exc), q, partial: true };
  }
  const base = Math.min(ua.e2, ub.e2);
  const A = ua.m << BigInt(ua.e2 - base);
  const B = ub.m << BigInt(ub.e2 - base);
  let q = A / B;
  let R = A - q * B;
  let sign = a.sign;
  if (ieee) {
    const twice = R * 2n;
    if (twice > B || (twice === B && (q & 1n) === 1n)) {
      q += 1n;
      R = B - R;
      sign ^= 1;
    }
  }
  const r = R === 0n ? { sign: a.sign, exp: 0, mant: 0n } : roundPack(sign, R, base, false, 0, 64, exc);
  return { r, q, partial: false };
}

/** Ölçekle: a × 2^trunc(b) */
export function scale(a: F80, n: number, rc: RoundMode, exc: F80Exc = {}): F80 {
  if (isNaN80(a) || isInf(a) || isZero(a)) return a;
  const ua = unpack(a);
  const clamped = Math.max(-70000, Math.min(70000, n));
  return roundPack(a.sign, ua.m, ua.e2 + clamped, false, rc, 64, exc);
}

/** FXTRACT: üs (F80) ve anlamlı kısım [1,2) */
export function extract(a: F80): { exponent: F80; significand: F80 } {
  const ua = unpack(a);
  const len = bitLength(ua.m);
  const e = ua.e2 + len - 1;
  const sig = roundPack(a.sign, ua.m, -(len - 1), false, 0, 64, {});
  return { exponent: fromBigInt(BigInt(e)), significand: sig };
}

/** BCD (18 hane + işaret baytı) */
export function fromPackedBcd(bytes: number[]): F80 {
  let v = 0n;
  for (let i = 8; i >= 0; i--) {
    const b = bytes[i];
    v = v * 100n + BigInt(((b >> 4) & 0xF) * 10 + (b & 0xF));
  }
  const r = fromBigInt(v);
  if (bytes[9] & 0x80) return { ...r, sign: 1 };
  return r;
}

export function toPackedBcd(a: F80, rc: RoundMode, exc: F80Exc = {}): number[] {
  const v = roundToIntegerBig(a, rc, exc);
  const out = new Array(10).fill(0);
  if (v === null || v > 999999999999999999n || v < -999999999999999999n) {
    exc.invalid = true;
    // BCD belirsiz değeri
    return [0, 0, 0, 0, 0, 0, 0, 0xC0, 0xFF, 0xFF];
  }
  let x = v < 0n ? -v : v;
  for (let i = 0; i < 9; i++) {
    const two = Number(x % 100n);
    x /= 100n;
    out[i] = ((Math.floor(two / 10)) << 4) | (two % 10);
  }
  out[9] = v < 0n || (a.sign === 1) ? 0x80 : 0;
  return out;
}

/**
 * Ondalık sabiti ("3.14159", "-1.5e-3", "2.") tam olarak 80-bit'e çevirir (en yakına yuvarlama).
 * precBits verilirse (ör. 24 / 53) o kesinliğe yuvarlanır; DD/DQ için toIeee ile birlikte kullanılır.
 */
export function fromDecimalString(text: string, precBits = 64): F80 {
  const m = /^([+-])?(\d*)(?:\.(\d*))?(?:[eE]([+-]?\d+))?$/.exec(text.trim());
  if (!m || (!m[2] && !m[3])) throw new Error(`Geçersiz ondalık sayı: ${text}`);
  const sign = m[1] === '-' ? 1 : 0;
  const intPart = m[2] || '';
  const fracPart = m[3] || '';
  const exp10 = (m[4] ? Number(m[4]) : 0) - fracPart.length;
  const digits = BigInt((intPart + fracPart).replace(/^0+(?=\d)/, '') || '0');
  if (digits === 0n) return { sign, exp: 0, mant: 0n };
  if (exp10 >= 0) {
    return roundPack(sign, digits * 10n ** BigInt(exp10), 0, false, 0, precBits, {});
  }
  const den = 10n ** BigInt(-exp10);
  const SH = BigInt(Math.max(0, precBits + 8 + den.toString(2).length - digits.toString(2).length));
  const num = digits << SH;
  const q = num / den;
  const r = num % den;
  return roundPack(sign, q, -Number(SH), r !== 0n, 0, precBits, {});
}
