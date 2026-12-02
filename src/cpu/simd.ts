import type { Registers } from './registers.js';
import type { Flags } from './flags.js';
import type { DecodedModRM, RexPrefix } from './decoder.js';
import { hasCpuFeature, type CpuArch } from './isaSpec.js';
import { SIMD_TABLE, type SimdEntry, type SimdMap, type SimdPrefix } from './simdTable.js';

export interface SimdExecHelpers {
  regs: Registers;
  flags: Flags;
  arch: CpuArch;
  rex: RexPrefix;
  mandatoryPrefix: SimdPrefix;
  getModRM(trailingImmBytes?: number): DecodedModRM;
  fetchByte(): number;
  readBytes(m: DecodedModRM, n: number): number[];
  writeBytes(m: DecodedModRM, bytes: number[]): void;
  readReg(idx: number, bits: 32 | 64): bigint;
  writeReg(idx: number, bits: 32 | 64, val: bigint): void;
}

// --- MMX (8 × 64-bit, FPU fiziksel yazmaçlarıyla paylaşımlı) ---
function readMmBytes(regs: Registers, idx: number): Uint8Array {
  const off = (idx & 7) * 10;
  return regs.fpuRaw.slice(off, off + 8);
}

function writeMmBytes(regs: Registers, idx: number, data: Uint8Array): void {
  const off = (idx & 7) * 10;
  for (let i = 0; i < 8; i++) regs.fpuRaw[off + i] = data[i] ?? 0;
  regs.fpuRaw[off + 8] = 0xFF;
  regs.fpuRaw[off + 9] = 0xFF;
  regs.fpuTop = 0;
  regs.fpuTag = 0x0000;
}

// --- XMM (16 × 128-bit = YMM alt yarısı) ---
function readXmmBytes(regs: Registers, idx: number): Uint8Array {
  const off = (idx & 15) * 32;
  return regs.vec.slice(off, off + 16);
}

function writeXmmBytes(regs: Registers, idx: number, data: Uint8Array): void {
  const off = (idx & 15) * 32;
  for (let i = 0; i < 16; i++) regs.vec[off + i] = data[i] ?? 0;
}

function dv(b: Uint8Array): DataView {
  return new DataView(b.buffer, b.byteOffset, b.byteLength);
}

// MXCSR yardımcıları: DAZ (bit 6), RC (bit 13-14), FTZ (bit 15)
function daz32(x: number, mxcsr: number): number {
  if ((mxcsr & (1 << 6)) && x !== 0 && Math.abs(x) < 1.17549435e-38) return x < 0 ? -0 : 0;
  return x;
}
function ftz32(x: number, mxcsr: number): number {
  const r = Math.fround(x);
  if ((mxcsr & (1 << 15)) && r !== 0 && Math.abs(r) < 1.17549435e-38) return r < 0 ? -0 : 0;
  return r;
}
function roundWithMxcsr(x: number, mxcsr: number, modeOverride?: number): number {
  const rc = modeOverride !== undefined ? (modeOverride & 3) : ((mxcsr >> 13) & 3);
  if (rc === 0) return Math.round(x);
  if (rc === 1) return Math.floor(x);
  if (rc === 2) return Math.ceil(x);
  return Math.trunc(x);
}

function cmpFloat(a: number, b: number, imm: number): boolean {
  const p = imm & 7;
  const unord = Number.isNaN(a) || Number.isNaN(b);
  switch (p) {
    case 0: return !unord && a === b;       // EQ
    case 1: return !unord && a < b;         // LT
    case 2: return !unord && a <= b;        // LE
    case 3: return unord;                   // UNORD
    case 4: return unord || a !== b;        // NEQ
    case 5: return unord || !(a < b);       // NLT
    case 6: return unord || !(a <= b);      // NLE
    case 7: return !unord;                  // ORD
  }
  return false;
}

function setComiFlags(flags: Flags, a: number, b: number): void {
  if (Number.isNaN(a) || Number.isNaN(b)) {
    flags.zf = true; flags.pf = true; flags.cf = true;
  } else if (a > b) {
    flags.zf = false; flags.pf = false; flags.cf = false;
  } else if (a < b) {
    flags.zf = false; flags.pf = false; flags.cf = true;
  } else {
    flags.zf = true; flags.pf = false; flags.cf = false;
  }
  flags.of = false; flags.sf = false; flags.af = false;
}

function satS8(v: number): number { return v > 127 ? 127 : v < -128 ? -128 : v; }
function satU8(v: number): number { return v > 255 ? 255 : v < 0 ? 0 : v; }
function satS16(v: number): number { return v > 32767 ? 32767 : v < -32768 ? -32768 : v; }
function satU16(v: number): number { return v > 65535 ? 65535 : v < 0 ? 0 : v; }

function readRmSimd(h: SimdExecHelpers, m: DecodedModRM, size: number, isMm: boolean): Uint8Array {
  if (m.isReg) {
    if (isMm) return readMmBytes(h.regs, m.rm & 7);
    const full = readXmmBytes(h.regs, m.rm | (h.rex.B ? 8 : 0));
    return size < 16 ? full.slice(0, size) : full;
  }
  return new Uint8Array(h.readBytes(m, size));
}

function writeRmSimd(h: SimdExecHelpers, m: DecodedModRM, data: Uint8Array, isMm: boolean): void {
  if (m.isReg) {
    if (isMm) writeMmBytes(h.regs, m.rm & 7, data);
    else writeXmmBytes(h.regs, m.rm | (h.rex.B ? 8 : 0), data);
  } else {
    h.writeBytes(m, Array.from(data));
  }
}

// Hızlı eşleme tablosu: key = `${prefix}:${map}:${opcode}`
const DISPATCH = new Map<string, SimdEntry[]>();
for (const entry of SIMD_TABLE) {
  const key = `${entry.prefix}:${entry.map}:${entry.opcode}`;
  let list = DISPATCH.get(key);
  if (!list) {
    list = [];
    DISPATCH.set(key, list);
  }
  list.push(entry);
}

/** 64-bit veya 128-bit paketli tamsayı / mantık / karşılaştırma çekirdeği */
function execPackedInt(mn: string, dst: Uint8Array, src: Uint8Array, bytesLen: number): boolean {
  const d = dv(dst);
  const s = dv(src);
  switch (mn) {
    case 'PAND':  for (let i = 0; i < bytesLen; i++) dst[i] &= src[i]; return true;
    case 'PANDN': for (let i = 0; i < bytesLen; i++) dst[i] = (~dst[i]) & src[i]; return true;
    case 'POR':   for (let i = 0; i < bytesLen; i++) dst[i] |= src[i]; return true;
    case 'PXOR':  for (let i = 0; i < bytesLen; i++) dst[i] ^= src[i]; return true;
    case 'PADDB': for (let i = 0; i < bytesLen; i++) dst[i] = (dst[i] + src[i]) & 0xFF; return true;
    case 'PSUBB': for (let i = 0; i < bytesLen; i++) dst[i] = (dst[i] - src[i]) & 0xFF; return true;
    case 'PADDUSB': for (let i = 0; i < bytesLen; i++) dst[i] = satU8(dst[i] + src[i]); return true;
    case 'PSUBUSB': for (let i = 0; i < bytesLen; i++) dst[i] = satU8(dst[i] - src[i]); return true;
    case 'PADDSB': for (let i = 0; i < bytesLen; i++) d.setInt8(i, satS8(d.getInt8(i) + s.getInt8(i))); return true;
    case 'PSUBSB': for (let i = 0; i < bytesLen; i++) d.setInt8(i, satS8(d.getInt8(i) - s.getInt8(i))); return true;
    case 'PAVGB': for (let i = 0; i < bytesLen; i++) dst[i] = (dst[i] + src[i] + 1) >> 1; return true;
    case 'PMAXUB': for (let i = 0; i < bytesLen; i++) dst[i] = Math.max(dst[i], src[i]); return true;
    case 'PMINUB': for (let i = 0; i < bytesLen; i++) dst[i] = Math.min(dst[i], src[i]); return true;
    case 'PMAXSB': for (let i = 0; i < bytesLen; i++) d.setInt8(i, Math.max(d.getInt8(i), s.getInt8(i))); return true;
    case 'PMINSB': for (let i = 0; i < bytesLen; i++) d.setInt8(i, Math.min(d.getInt8(i), s.getInt8(i))); return true;
    case 'PABSB': for (let i = 0; i < bytesLen; i++) dst[i] = Math.abs(s.getInt8(i)) & 0xFF; return true;
    case 'PCMPEQB': for (let i = 0; i < bytesLen; i++) dst[i] = dst[i] === src[i] ? 0xFF : 0; return true;
    case 'PCMPGTB': for (let i = 0; i < bytesLen; i++) dst[i] = d.getInt8(i) > s.getInt8(i) ? 0xFF : 0; return true;

    case 'PADDW': for (let i = 0; i < bytesLen; i += 2) d.setUint16(i, d.getUint16(i, true) + s.getUint16(i, true), true); return true;
    case 'PSUBW': for (let i = 0; i < bytesLen; i += 2) d.setUint16(i, d.getUint16(i, true) - s.getUint16(i, true), true); return true;
    case 'PADDUSW': for (let i = 0; i < bytesLen; i += 2) d.setUint16(i, satU16(d.getUint16(i, true) + s.getUint16(i, true)), true); return true;
    case 'PSUBUSW': for (let i = 0; i < bytesLen; i += 2) d.setUint16(i, satU16(d.getUint16(i, true) - s.getUint16(i, true)), true); return true;
    case 'PADDSW': for (let i = 0; i < bytesLen; i += 2) d.setInt16(i, satS16(d.getInt16(i, true) + s.getInt16(i, true)), true); return true;
    case 'PSUBSW': for (let i = 0; i < bytesLen; i += 2) d.setInt16(i, satS16(d.getInt16(i, true) - s.getInt16(i, true)), true); return true;
    case 'PAVGW': for (let i = 0; i < bytesLen; i += 2) d.setUint16(i, (d.getUint16(i, true) + s.getUint16(i, true) + 1) >> 1, true); return true;
    case 'PMAXSW': for (let i = 0; i < bytesLen; i += 2) d.setInt16(i, Math.max(d.getInt16(i, true), s.getInt16(i, true)), true); return true;
    case 'PMINSW': for (let i = 0; i < bytesLen; i += 2) d.setInt16(i, Math.min(d.getInt16(i, true), s.getInt16(i, true)), true); return true;
    case 'PMAXUW': for (let i = 0; i < bytesLen; i += 2) d.setUint16(i, Math.max(d.getUint16(i, true), s.getUint16(i, true)), true); return true;
    case 'PMINUW': for (let i = 0; i < bytesLen; i += 2) d.setUint16(i, Math.min(d.getUint16(i, true), s.getUint16(i, true)), true); return true;
    case 'PABSW': for (let i = 0; i < bytesLen; i += 2) d.setUint16(i, Math.abs(s.getInt16(i, true)), true); return true;
    case 'PMULLW': for (let i = 0; i < bytesLen; i += 2) d.setInt16(i, (d.getInt16(i, true) * s.getInt16(i, true)) & 0xFFFF, true); return true;
    case 'PMULHW': for (let i = 0; i < bytesLen; i += 2) d.setInt16(i, (d.getInt16(i, true) * s.getInt16(i, true)) >> 16, true); return true;
    case 'PMULHUW': for (let i = 0; i < bytesLen; i += 2) d.setUint16(i, (d.getUint16(i, true) * s.getUint16(i, true)) >>> 16, true); return true;
    case 'PCMPEQW': for (let i = 0; i < bytesLen; i += 2) d.setUint16(i, d.getUint16(i, true) === s.getUint16(i, true) ? 0xFFFF : 0, true); return true;
    case 'PCMPGTW': for (let i = 0; i < bytesLen; i += 2) d.setUint16(i, d.getInt16(i, true) > s.getInt16(i, true) ? 0xFFFF : 0, true); return true;

    case 'PADDD': for (let i = 0; i < bytesLen; i += 4) d.setUint32(i, (d.getUint32(i, true) + s.getUint32(i, true)) >>> 0, true); return true;
    case 'PSUBD': for (let i = 0; i < bytesLen; i += 4) d.setUint32(i, (d.getUint32(i, true) - s.getUint32(i, true)) >>> 0, true); return true;
    case 'PMULLD': for (let i = 0; i < bytesLen; i += 4) d.setInt32(i, Math.imul(d.getInt32(i, true), s.getInt32(i, true)), true); return true;
    case 'PMAXSD': for (let i = 0; i < bytesLen; i += 4) d.setInt32(i, Math.max(d.getInt32(i, true), s.getInt32(i, true)), true); return true;
    case 'PMINSD': for (let i = 0; i < bytesLen; i += 4) d.setInt32(i, Math.min(d.getInt32(i, true), s.getInt32(i, true)), true); return true;
    case 'PMAXUD': for (let i = 0; i < bytesLen; i += 4) d.setUint32(i, Math.max(d.getUint32(i, true), s.getUint32(i, true)), true); return true;
    case 'PMINUD': for (let i = 0; i < bytesLen; i += 4) d.setUint32(i, Math.min(d.getUint32(i, true), s.getUint32(i, true)), true); return true;
    case 'PABSD': for (let i = 0; i < bytesLen; i += 4) d.setUint32(i, Math.abs(s.getInt32(i, true)) >>> 0, true); return true;
    case 'PCMPEQD': for (let i = 0; i < bytesLen; i += 4) d.setUint32(i, d.getUint32(i, true) === s.getUint32(i, true) ? 0xFFFFFFFF : 0, true); return true;
    case 'PCMPGTD': for (let i = 0; i < bytesLen; i += 4) d.setUint32(i, d.getInt32(i, true) > s.getInt32(i, true) ? 0xFFFFFFFF : 0, true); return true;
    case 'PMADDWD':
      for (let i = 0; i < bytesLen; i += 4) {
        const p0 = d.getInt16(i, true) * s.getInt16(i, true);
        const p1 = d.getInt16(i + 2, true) * s.getInt16(i + 2, true);
        d.setInt32(i, (p0 + p1) | 0, true);
      }
      return true;

    case 'PADDQ': for (let i = 0; i < bytesLen; i += 8) d.setBigUint64(i, d.getBigUint64(i, true) + s.getBigUint64(i, true), true); return true;
    case 'PSUBQ': for (let i = 0; i < bytesLen; i += 8) d.setBigUint64(i, d.getBigUint64(i, true) - s.getBigUint64(i, true), true); return true;
    case 'PCMPEQQ': for (let i = 0; i < bytesLen; i += 8) d.setBigUint64(i, d.getBigUint64(i, true) === s.getBigUint64(i, true) ? 0xFFFFFFFFFFFFFFFFn : 0n, true); return true;
    case 'PCMPGTQ': for (let i = 0; i < bytesLen; i += 8) d.setBigUint64(i, d.getBigInt64(i, true) > s.getBigInt64(i, true) ? 0xFFFFFFFFFFFFFFFFn : 0n, true); return true;
    case 'PMULUDQ':
      for (let i = 0; i < bytesLen; i += 8) {
        d.setBigUint64(i, BigInt(d.getUint32(i, true)) * BigInt(s.getUint32(i, true)), true);
      }
      return true;
    case 'PMULDQ':
      for (let i = 0; i < bytesLen; i += 8) {
        d.setBigInt64(i, BigInt(d.getInt32(i, true)) * BigInt(s.getInt32(i, true)), true);
      }
      return true;

    case 'PUNPCKLBW': {
      const half = bytesLen >> 1;
      const out = new Uint8Array(bytesLen);
      for (let i = 0; i < half; i++) { out[i * 2] = dst[i]; out[i * 2 + 1] = src[i]; }
      dst.set(out); return true;
    }
    case 'PUNPCKHBW': {
      const half = bytesLen >> 1;
      const out = new Uint8Array(bytesLen);
      for (let i = 0; i < half; i++) { out[i * 2] = dst[half + i]; out[i * 2 + 1] = src[half + i]; }
      dst.set(out); return true;
    }
    case 'PUNPCKLWD': {
      const half = bytesLen >> 1;
      const out = new Uint8Array(bytesLen); const ov = dv(out);
      for (let i = 0; i < half; i += 2) { ov.setUint16(i * 2, d.getUint16(i, true), true); ov.setUint16(i * 2 + 2, s.getUint16(i, true), true); }
      dst.set(out); return true;
    }
    case 'PUNPCKHWD': {
      const half = bytesLen >> 1;
      const out = new Uint8Array(bytesLen); const ov = dv(out);
      for (let i = 0; i < half; i += 2) { ov.setUint16(i * 2, d.getUint16(half + i, true), true); ov.setUint16(i * 2 + 2, s.getUint16(half + i, true), true); }
      dst.set(out); return true;
    }
    case 'PUNPCKLDQ': {
      const half = bytesLen >> 1;
      const out = new Uint8Array(bytesLen); const ov = dv(out);
      for (let i = 0; i < half; i += 4) { ov.setUint32(i * 2, d.getUint32(i, true), true); ov.setUint32(i * 2 + 4, s.getUint32(i, true), true); }
      dst.set(out); return true;
    }
    case 'PUNPCKHDQ': {
      const half = bytesLen >> 1;
      const out = new Uint8Array(bytesLen); const ov = dv(out);
      for (let i = 0; i < half; i += 4) { ov.setUint32(i * 2, d.getUint32(half + i, true), true); ov.setUint32(i * 2 + 4, s.getUint32(half + i, true), true); }
      dst.set(out); return true;
    }
    case 'PUNPCKLQDQ': {
      const out = new Uint8Array(16);
      out.set(dst.slice(0, 8), 0); out.set(src.slice(0, 8), 8);
      dst.set(out); return true;
    }
    case 'PUNPCKHQDQ': {
      const out = new Uint8Array(16);
      out.set(dst.slice(8, 16), 0); out.set(src.slice(8, 16), 8);
      dst.set(out); return true;
    }
    case 'PACKSSWB': {
      const half = bytesLen >> 1;
      const out = new Uint8Array(bytesLen); const ov = dv(out);
      for (let i = 0; i < half; i++) ov.setInt8(i, satS8(d.getInt16(i * 2, true)));
      for (let i = 0; i < half; i++) ov.setInt8(half + i, satS8(s.getInt16(i * 2, true)));
      dst.set(out); return true;
    }
    case 'PACKUSWB': {
      const half = bytesLen >> 1;
      const out = new Uint8Array(bytesLen);
      for (let i = 0; i < half; i++) out[i] = satU8(d.getInt16(i * 2, true));
      for (let i = 0; i < half; i++) out[half + i] = satU8(s.getInt16(i * 2, true));
      dst.set(out); return true;
    }
    case 'PACKSSDW': {
      const half = bytesLen >> 1;
      const out = new Uint8Array(bytesLen); const ov = dv(out);
      for (let i = 0; i < half / 2; i++) ov.setInt16(i * 2, satS16(d.getInt32(i * 4, true)), true);
      for (let i = 0; i < half / 2; i++) ov.setInt16(half + i * 2, satS16(s.getInt32(i * 4, true)), true);
      dst.set(out); return true;
    }
    case 'PSHUFB': {
      const out = new Uint8Array(bytesLen);
      const mask = bytesLen - 1;
      for (let i = 0; i < bytesLen; i++) {
        out[i] = (src[i] & 0x80) ? 0 : dst[src[i] & mask];
      }
      dst.set(out); return true;
    }
    case 'PHADDW': case 'PHSUBW': {
      const sign = mn === 'PHSUBW' ? -1 : 1;
      const out = new Uint8Array(bytesLen); const ov = dv(out);
      const half = bytesLen >> 1;
      for (let i = 0; i < half; i += 2) ov.setInt16(i, (d.getInt16(i * 2, true) + sign * d.getInt16(i * 2 + 2, true)) & 0xFFFF, true);
      for (let i = 0; i < half; i += 2) ov.setInt16(half + i, (s.getInt16(i * 2, true) + sign * s.getInt16(i * 2 + 2, true)) & 0xFFFF, true);
      dst.set(out); return true;
    }
    case 'PHADDD': case 'PHSUBD': {
      const sign = mn === 'PHSUBD' ? -1 : 1;
      const out = new Uint8Array(bytesLen); const ov = dv(out);
      const half = bytesLen >> 1;
      for (let i = 0; i < half; i += 4) ov.setInt32(i, (d.getInt32(i * 2, true) + sign * d.getInt32(i * 2 + 4, true)) | 0, true);
      for (let i = 0; i < half; i += 4) ov.setInt32(half + i, (s.getInt32(i * 2, true) + sign * s.getInt32(i * 2 + 4, true)) | 0, true);
      dst.set(out); return true;
    }
    case 'PMADDUBSW': {
      const out = new Uint8Array(bytesLen); const ov = dv(out);
      for (let i = 0; i < bytesLen; i += 2) {
        const v = dst[i] * s.getInt8(i) + dst[i + 1] * s.getInt8(i + 1);
        ov.setInt16(i, satS16(v), true);
      }
      dst.set(out); return true;
    }
    case 'PSADBW': {
      const out = new Uint8Array(bytesLen); const ov = dv(out);
      for (let blk = 0; blk < bytesLen; blk += 8) {
        let sum = 0;
        for (let i = 0; i < 8; i++) sum += Math.abs(dst[blk + i] - src[blk + i]);
        ov.setUint16(blk, sum, true);
      }
      dst.set(out); return true;
    }
  }
  return false;
}

function execShift(mn: string, dst: Uint8Array, cnt: bigint, bytesLen: number): boolean {
  const d = dv(dst);
  const c = Number(cnt > 64n ? 64n : cnt);
  if (mn === 'PSLLW') { for (let i = 0; i < bytesLen; i += 2) d.setUint16(i, c >= 16 ? 0 : (d.getUint16(i, true) << c) & 0xFFFF, true); return true; }
  if (mn === 'PSRLW') { for (let i = 0; i < bytesLen; i += 2) d.setUint16(i, c >= 16 ? 0 : d.getUint16(i, true) >>> c, true); return true; }
  if (mn === 'PSRAW') { for (let i = 0; i < bytesLen; i += 2) d.setInt16(i, d.getInt16(i, true) >> Math.min(c, 15), true); return true; }
  if (mn === 'PSLLD') { for (let i = 0; i < bytesLen; i += 4) d.setUint32(i, c >= 32 ? 0 : (d.getUint32(i, true) << c) >>> 0, true); return true; }
  if (mn === 'PSRLD') { for (let i = 0; i < bytesLen; i += 4) d.setUint32(i, c >= 32 ? 0 : d.getUint32(i, true) >>> c, true); return true; }
  if (mn === 'PSRAD') { for (let i = 0; i < bytesLen; i += 4) d.setInt32(i, d.getInt32(i, true) >> Math.min(c, 31), true); return true; }
  if (mn === 'PSLLQ') { for (let i = 0; i < bytesLen; i += 8) d.setBigUint64(i, c >= 64 ? 0n : BigInt.asUintN(64, d.getBigUint64(i, true) << BigInt(c)), true); return true; }
  if (mn === 'PSRLQ') { for (let i = 0; i < bytesLen; i += 8) d.setBigUint64(i, c >= 64 ? 0n : d.getBigUint64(i, true) >> BigInt(c), true); return true; }
  if (mn === 'PSLLDQ') {
    const sh = Number(cnt > 16n ? 16n : cnt);
    const out = new Uint8Array(16);
    for (let i = sh; i < 16; i++) out[i] = dst[i - sh];
    dst.set(out); return true;
  }
  if (mn === 'PSRLDQ') {
    const sh = Number(cnt > 16n ? 16n : cnt);
    const out = new Uint8Array(16);
    for (let i = 0; i < 16 - sh; i++) out[i] = dst[i + sh];
    dst.set(out); return true;
  }
  return false;
}

/** 0F / 0F 38 / 0F 3A haritasından gelen SIMD komutunu yürütür. Eşleşirse true döner. */
export function executeSimd(map: SimdMap, opcode: number, h: SimdExecHelpers): boolean {
  const candidates = DISPATCH.get(`${h.mandatoryPrefix}:${map}:${opcode}`);
  if (!candidates || candidates.length === 0) return false;

  // FPU çakışması: 0x0F 0x77 EMMS için ModRM yoktur
  if (map === '0F' && opcode === 0x77 && h.mandatoryPrefix === 0) {
    if (!hasCpuFeature(h.arch, 'MMX')) return false;
    h.regs.fpuTag = 0xFFFF;
    return true;
  }

  // 0F AE: SFENCE/LFENCE/MFENCE/LDMXCSR/STMXCSR
  if (map === '0F' && opcode === 0xAE && h.mandatoryPrefix === 0) {
    const m = h.getModRM();
    const entry = candidates.find((c) => c.extReg === m.reg && hasCpuFeature(h.arch, c.feature));
    if (!entry) return false;
    if (entry.mnemonic === 'LDMXCSR') {
      if (m.isReg) return false;
      const b = h.readBytes(m, 4);
      h.regs.mxcsr = (b[0] | (b[1] << 8) | (b[2] << 16) | (b[3] << 24)) >>> 0;
    } else if (entry.mnemonic === 'STMXCSR') {
      if (m.isReg) return false;
      const v = h.regs.mxcsr >>> 0;
      h.writeBytes(m, [v & 0xFF, (v >> 8) & 0xFF, (v >> 16) & 0xFF, (v >> 24) & 0xFF]);
    }
    return true;
  }

  // Birincil aday seçimi (extReg ve rexW kontrolü gerekebilir)
  const hasImm = candidates.some((c) => c.form.includes('imm8'));
  const m = h.getModRM(hasImm ? 1 : 0);
  const entry = candidates.find((c) => {
    if (!hasCpuFeature(h.arch, c.feature)) return false;
    if (c.extReg !== undefined && c.extReg !== m.reg) return false;
    if (c.rexW !== undefined && c.rexW !== h.rex.W) return false;
    return true;
  });
  if (!entry) return false;

  const mn = entry.mnemonic;
  const regIdx = m.reg | (h.rex.R ? 8 : 0);
  const rmIdx = m.rm | (h.rex.B ? 8 : 0);
  const isMmForm = entry.form.startsWith('mm_') || entry.form.endsWith('_mm') || entry.form === 'pinsrw_mm' || entry.form === 'pextrw_mm';
  const mxcsr = h.regs.mxcsr;

  // --- Veri Transferi ---
  if (mn === 'MOVD' || mn === 'MOVQ') {
    if (entry.form === 'mm_r32_64') {
      const v = h.readReg(rmIdx, h.rex.W ? 64 : 32); // readBytes below if mem
      const out = new Uint8Array(8);
      const val = m.isReg ? v : dv(new Uint8Array(h.readBytes(m, h.rex.W ? 8 : 4))).getBigUint64(0, true);
      dv(out).setBigUint64(0, h.rex.W ? val : (val & 0xFFFFFFFFn), true);
      writeMmBytes(h.regs, regIdx, out);
      return true;
    }
    if (entry.form === 'r32_64_mm') {
      const mm = readMmBytes(h.regs, regIdx);
      const val = dv(mm).getBigUint64(0, true);
      if (m.isReg) h.writeReg(rmIdx, h.rex.W ? 64 : 32, h.rex.W ? val : (val & 0xFFFFFFFFn));
      else h.writeBytes(m, Array.from(mm.slice(0, h.rex.W ? 8 : 4)));
      return true;
    }
    if (entry.form === 'xmm_r32_64') {
      const out = new Uint8Array(16);
      const sz = h.rex.W ? 8 : 4;
      const val = m.isReg ? h.readReg(rmIdx, h.rex.W ? 64 : 32) : (sz === 8 ? dv(new Uint8Array(h.readBytes(m, 8))).getBigUint64(0, true) : BigInt(dv(new Uint8Array(h.readBytes(m, 4))).getUint32(0, true)));
      dv(out).setBigUint64(0, h.rex.W ? val : (val & 0xFFFFFFFFn), true);
      writeXmmBytes(h.regs, regIdx, out);
      return true;
    }
    if (entry.form === 'r32_64_xmm') {
      const xmm = readXmmBytes(h.regs, regIdx);
      if (m.isReg) {
        const val = dv(xmm).getBigUint64(0, true);
        h.writeReg(rmIdx, h.rex.W ? 64 : 32, h.rex.W ? val : (val & 0xFFFFFFFFn));
      } else {
        h.writeBytes(m, Array.from(xmm.slice(0, h.rex.W ? 8 : 4)));
      }
      return true;
    }
    if (entry.form === 'mm_mm_m64') { writeMmBytes(h.regs, regIdx, readRmSimd(h, m, 8, true)); return true; }
    if (entry.form === 'mm_m64_mm') { writeRmSimd(h, m, readMmBytes(h.regs, regIdx), true); return true; }
    if (entry.form === 'xmm_xmm_m64') {
      const out = new Uint8Array(16);
      out.set(readRmSimd(h, m, 8, false), 0);
      writeXmmBytes(h.regs, regIdx, out);
      return true;
    }
    if (entry.form === 'xmm_m64_xmm') {
      const src = readXmmBytes(h.regs, regIdx).slice(0, 8);
      if (m.isReg) { const out = new Uint8Array(16); out.set(src, 0); writeXmmBytes(h.regs, rmIdx, out); }
      else h.writeBytes(m, Array.from(src));
      return true;
    }
  }

  if (mn === 'MOVAPS' || mn === 'MOVUPS' || mn === 'MOVAPD' || mn === 'MOVUPD' || mn === 'MOVDQA' || mn === 'MOVDQU' || mn === 'LDDQU') {
    if (entry.form === 'xmm_xmm_m128') { writeXmmBytes(h.regs, regIdx, readRmSimd(h, m, 16, false)); return true; }
    writeRmSimd(h, m, readXmmBytes(h.regs, regIdx), false); return true;
  }
  if (mn === 'MOVSS') {
    if (entry.form === 'xmm_xmm_m32') {
      const dst = m.isReg ? readXmmBytes(h.regs, regIdx) : new Uint8Array(16);
      dst.set(readRmSimd(h, m, 4, false), 0);
      writeXmmBytes(h.regs, regIdx, dst);
    } else {
      const src = readXmmBytes(h.regs, regIdx).slice(0, 4);
      if (m.isReg) { const dst = readXmmBytes(h.regs, rmIdx); dst.set(src, 0); writeXmmBytes(h.regs, rmIdx, dst); }
      else h.writeBytes(m, Array.from(src));
    }
    return true;
  }
  if (mn === 'MOVSD') {
    if (entry.form === 'xmm_xmm_m64') {
      const dst = m.isReg ? readXmmBytes(h.regs, regIdx) : new Uint8Array(16);
      dst.set(readRmSimd(h, m, 8, false), 0);
      writeXmmBytes(h.regs, regIdx, dst);
    } else {
      const src = readXmmBytes(h.regs, regIdx).slice(0, 8);
      if (m.isReg) { const dst = readXmmBytes(h.regs, rmIdx); dst.set(src, 0); writeXmmBytes(h.regs, rmIdx, dst); }
      else h.writeBytes(m, Array.from(src));
    }
    return true;
  }
  if (mn === 'MOVLPS' || mn === 'MOVHPS') {
    const off = mn === 'MOVLPS' ? 0 : 8;
    if (entry.form === 'xmm_xmm_m64') {
      const dst = readXmmBytes(h.regs, regIdx);
      dst.set(readRmSimd(h, m, 8, false), off);
      writeXmmBytes(h.regs, regIdx, dst);
    } else {
      h.writeBytes(m, Array.from(readXmmBytes(h.regs, regIdx).slice(off, off + 8)));
    }
    return true;
  }
  if (mn === 'MOVMSKPS') {
    const src = dv(readXmmBytes(h.regs, rmIdx));
    let mask = 0;
    for (let i = 0; i < 4; i++) if (src.getUint32(i * 4, true) & 0x80000000) mask |= (1 << i);
    h.writeReg(regIdx, h.rex.W ? 64 : 32, BigInt(mask));
    return true;
  }
  if (mn === 'MOVMSKPD') {
    const src = readXmmBytes(h.regs, rmIdx);
    const mask = ((src[7] >> 7) & 1) | (((src[15] >> 7) & 1) << 1);
    h.writeReg(regIdx, h.rex.W ? 64 : 32, BigInt(mask));
    return true;
  }
  if (mn === 'PMOVMSKB') {
    const bytes = isMmForm ? readMmBytes(h.regs, rmIdx) : readXmmBytes(h.regs, rmIdx);
    let mask = 0;
    for (let i = 0; i < bytes.length; i++) if (bytes[i] & 0x80) mask |= (1 << i);
    h.writeReg(regIdx, h.rex.W ? 64 : 32, BigInt(mask));
    return true;
  }

  // --- Shift imm8 ---
  if (entry.form === 'mm_imm8' || entry.form === 'xmm_imm8') {
    const imm = h.fetchByte();
    const dst = isMmForm ? readMmBytes(h.regs, rmIdx) : readXmmBytes(h.regs, rmIdx);
    execShift(mn, dst, BigInt(imm), dst.length);
    if (isMmForm) writeMmBytes(h.regs, rmIdx, dst); else writeXmmBytes(h.regs, rmIdx, dst);
    return true;
  }
  if ((mn.startsWith('PSLL') || mn.startsWith('PSRL') || mn.startsWith('PSRA')) && !entry.form.includes('imm8')) {
    const dst = isMmForm ? readMmBytes(h.regs, regIdx) : readXmmBytes(h.regs, regIdx);
    const src = readRmSimd(h, m, isMmForm ? 8 : 16, isMmForm);
    execShift(mn, dst, dv(src).getBigUint64(0, true), dst.length);
    if (isMmForm) writeMmBytes(h.regs, regIdx, dst); else writeXmmBytes(h.regs, regIdx, dst);
    return true;
  }

  // --- Paketli tamsayı / mantık ---
  if (isMmForm && (entry.form === 'mm_mm_m64')) {
    const dst = readMmBytes(h.regs, regIdx);
    const src = readRmSimd(h, m, 8, true);
    if (execPackedInt(mn, dst, src, 8)) { writeMmBytes(h.regs, regIdx, dst); return true; }
  }
  if (!isMmForm && entry.form === 'xmm_xmm_m128') {
    const dst = readXmmBytes(h.regs, regIdx);
    const src = readRmSimd(h, m, 16, false);
    if (execPackedInt(mn, dst, src, 16)) { writeXmmBytes(h.regs, regIdx, dst); return true; }
  }

  // --- PSHUF* / PALIGNR / PINSR* / PEXTRW ---
  if (mn === 'PSHUFW' || mn === 'PSHUFD' || mn === 'PSHUFLW' || mn === 'PSHUFHW') {
    const imm = h.fetchByte();
    const is64 = mn === 'PSHUFW';
    const src = readRmSimd(h, m, is64 ? 8 : 16, is64);
    const dst = is64 ? new Uint8Array(8) : readXmmBytes(h.regs, regIdx);
    const sv = dv(src); const ddv = dv(dst);
    if (mn === 'PSHUFD') {
      for (let i = 0; i < 4; i++) ddv.setUint32(i * 4, sv.getUint32(((imm >> (i * 2)) & 3) * 4, true), true);
    } else {
      const base = mn === 'PSHUFHW' ? 8 : 0;
      if (mn === 'PSHUFHW') dst.set(src.slice(0, 8), 0);
      if (mn === 'PSHUFLW') dst.set(src.slice(8, 16), 8);
      for (let i = 0; i < 4; i++) ddv.setUint16(base + i * 2, sv.getUint16(base + ((imm >> (i * 2)) & 3) * 2, true), true);
    }
    if (is64) writeMmBytes(h.regs, regIdx, dst); else writeXmmBytes(h.regs, regIdx, dst);
    return true;
  }
  if (mn === 'PALIGNR') {
    const imm = h.fetchByte();
    const dst = readXmmBytes(h.regs, regIdx);
    const src = readRmSimd(h, m, 16, false);
    const combined = new Uint8Array(32);
    combined.set(src, 0); combined.set(dst, 16);
    const out = new Uint8Array(16);
    for (let i = 0; i < 16; i++) out[i] = imm + i < 32 ? combined[imm + i] : 0;
    writeXmmBytes(h.regs, regIdx, out);
    return true;
  }
  if (mn === 'PINSRW' || mn === 'PINSRB' || mn === 'PINSRD') {
    const imm = h.fetchByte();
    const dst = isMmForm ? readMmBytes(h.regs, regIdx) : readXmmBytes(h.regs, regIdx);
    const ddv = dv(dst);
    const rawVal = m.isReg ? Number(h.readReg(rmIdx, 32)) : Number(dv(new Uint8Array(h.readBytes(m, mn === 'PINSRB' ? 1 : mn === 'PINSRW' ? 2 : 4))).getUint32(0, true) >>> 0);
    if (mn === 'PINSRB') dst[imm & 15] = rawVal & 0xFF;
    else if (mn === 'PINSRW') ddv.setUint16((imm & (isMmForm ? 3 : 7)) * 2, rawVal & 0xFFFF, true);
    else ddv.setUint32((imm & 3) * 4, rawVal >>> 0, true);
    if (isMmForm) writeMmBytes(h.regs, regIdx, dst); else writeXmmBytes(h.regs, regIdx, dst);
    return true;
  }
  if (mn === 'PEXTRW' || mn === 'PEXTRB' || mn === 'PEXTRD') {
    const imm = h.fetchByte();
    if (mn === 'PEXTRW') {
      const src = isMmForm ? readMmBytes(h.regs, rmIdx) : readXmmBytes(h.regs, rmIdx);
      const val = dv(src).getUint16((imm & (isMmForm ? 3 : 7)) * 2, true);
      h.writeReg(regIdx, h.rex.W ? 64 : 32, BigInt(val));
      return true;
    }
    const src = readXmmBytes(h.regs, regIdx);
    const val = mn === 'PEXTRB' ? src[imm & 15] : dv(src).getUint32((imm & 3) * 4, true);
    if (m.isReg) h.writeReg(rmIdx, h.rex.W ? 64 : 32, BigInt(val >>> 0));
    else if (mn === 'PEXTRB') h.writeBytes(m, [val & 0xFF]);
    else h.writeBytes(m, [val & 0xFF, (val >> 8) & 0xFF, (val >> 16) & 0xFF, (val >> 24) & 0xFF]);
    return true;
  }
  if (mn === 'PTEST') {
    const a = readXmmBytes(h.regs, regIdx);
    const b = readRmSimd(h, m, 16, false);
    let andZero = true, andNotZero = true;
    for (let i = 0; i < 16; i++) {
      if ((a[i] & b[i]) !== 0) andZero = false;
      if (((~a[i]) & b[i]) !== 0) andNotZero = false;
    }
    h.flags.zf = andZero; h.flags.cf = andNotZero;
    h.flags.of = false; h.flags.sf = false; h.flags.pf = false; h.flags.af = false;
    return true;
  }

  // --- Kayan Nokta Aritmetiği (PS/SS/PD/SD) ---
  const dst = readXmmBytes(h.regs, regIdx);
  const ddv = dv(dst);
  const isFloat32 = mn.endsWith('PS') || mn.endsWith('SS');
  const isScalar = mn.endsWith('SS') || mn.endsWith('SD');
  const srcBytes = readRmSimd(h, m, isScalar ? (isFloat32 ? 4 : 8) : 16, false);
  const sdv = dv(srcBytes);

  if (mn === 'COMISS' || mn === 'UCOMISS') { setComiFlags(h.flags, daz32(ddv.getFloat32(0, true), mxcsr), daz32(sdv.getFloat32(0, true), mxcsr)); return true; }
  if (mn === 'COMISD' || mn === 'UCOMISD') { setComiFlags(h.flags, ddv.getFloat64(0, true), sdv.getFloat64(0, true)); return true; }

  const count = isScalar ? 1 : (isFloat32 ? 4 : 2);
  const stride = isFloat32 ? 4 : 8;
  const getF = (v: DataView, i: number) => isFloat32 ? daz32(v.getFloat32(i * stride, true), mxcsr) : v.getFloat64(i * stride, true);
  const setF = (v: DataView, i: number, x: number) => isFloat32 ? v.setFloat32(i * stride, ftz32(x, mxcsr), true) : v.setFloat64(i * stride, x, true);

  if (mn.startsWith('ADD') && !mn.startsWith('ADDSUB')) { for (let i = 0; i < count; i++) setF(ddv, i, getF(ddv, i) + getF(sdv, i)); writeXmmBytes(h.regs, regIdx, dst); return true; }
  if (mn.startsWith('SUB')) { for (let i = 0; i < count; i++) setF(ddv, i, getF(ddv, i) - getF(sdv, i)); writeXmmBytes(h.regs, regIdx, dst); return true; }
  if (mn.startsWith('MUL')) { for (let i = 0; i < count; i++) setF(ddv, i, getF(ddv, i) * getF(sdv, i)); writeXmmBytes(h.regs, regIdx, dst); return true; }
  if (mn.startsWith('DIV')) { for (let i = 0; i < count; i++) setF(ddv, i, getF(ddv, i) / getF(sdv, i)); writeXmmBytes(h.regs, regIdx, dst); return true; }
  if (mn.startsWith('SQRT')) { for (let i = 0; i < count; i++) setF(ddv, i, Math.sqrt(getF(sdv, i))); writeXmmBytes(h.regs, regIdx, dst); return true; }
  if (mn.startsWith('RCP')) { for (let i = 0; i < count; i++) setF(ddv, i, 1 / getF(sdv, i)); writeXmmBytes(h.regs, regIdx, dst); return true; }
  if (mn.startsWith('RSQRT')) { for (let i = 0; i < count; i++) setF(ddv, i, 1 / Math.sqrt(getF(sdv, i))); writeXmmBytes(h.regs, regIdx, dst); return true; }
  if (mn.startsWith('MIN')) { for (let i = 0; i < count; i++) setF(ddv, i, Math.min(getF(ddv, i), getF(sdv, i))); writeXmmBytes(h.regs, regIdx, dst); return true; }
  if (mn.startsWith('MAX')) { for (let i = 0; i < count; i++) setF(ddv, i, Math.max(getF(ddv, i), getF(sdv, i))); writeXmmBytes(h.regs, regIdx, dst); return true; }

  if (mn === 'ANDPS' || mn === 'ANDPD') { for (let i = 0; i < 16; i++) dst[i] &= srcBytes[i]; writeXmmBytes(h.regs, regIdx, dst); return true; }
  if (mn === 'ANDNPS' || mn === 'ANDNPD') { for (let i = 0; i < 16; i++) dst[i] = (~dst[i]) & srcBytes[i]; writeXmmBytes(h.regs, regIdx, dst); return true; }
  if (mn === 'ORPS' || mn === 'ORPD') { for (let i = 0; i < 16; i++) dst[i] |= srcBytes[i]; writeXmmBytes(h.regs, regIdx, dst); return true; }
  if (mn === 'XORPS' || mn === 'XORPD') { for (let i = 0; i < 16; i++) dst[i] ^= srcBytes[i]; writeXmmBytes(h.regs, regIdx, dst); return true; }

  if (mn === 'CMPPS' || mn === 'CMPSS' || mn === 'CMPPD' || mn === 'CMPSD') {
    const imm = h.fetchByte();
    for (let i = 0; i < count; i++) {
      const ok = cmpFloat(getF(ddv, i), getF(sdv, i), imm);
      if (isFloat32) ddv.setUint32(i * 4, ok ? 0xFFFFFFFF : 0, true);
      else ddv.setBigUint64(i * 8, ok ? 0xFFFFFFFFFFFFFFFFn : 0n, true);
    }
    writeXmmBytes(h.regs, regIdx, dst); return true;
  }

  if (mn === 'SHUFPS' || mn === 'SHUFPD') {
    const imm = h.fetchByte();
    const out = new Uint8Array(16); const ov = dv(out);
    if (mn === 'SHUFPS') {
      ov.setUint32(0, ddv.getUint32((imm & 3) * 4, true), true);
      ov.setUint32(4, ddv.getUint32(((imm >> 2) & 3) * 4, true), true);
      ov.setUint32(8, sdv.getUint32(((imm >> 4) & 3) * 4, true), true);
      ov.setUint32(12, sdv.getUint32(((imm >> 6) & 3) * 4, true), true);
    } else {
      ov.setBigUint64(0, ddv.getBigUint64((imm & 1) * 8, true), true);
      ov.setBigUint64(8, sdv.getBigUint64(((imm >> 1) & 1) * 8, true), true);
    }
    writeXmmBytes(h.regs, regIdx, out); return true;
  }
  if (mn === 'UNPCKLPS' || mn === 'UNPCKHPS' || mn === 'UNPCKLPD' || mn === 'UNPCKHPD') {
    const out = new Uint8Array(16); const ov = dv(out);
    if (mn === 'UNPCKLPS') {
      ov.setUint32(0, ddv.getUint32(0, true), true); ov.setUint32(4, sdv.getUint32(0, true), true);
      ov.setUint32(8, ddv.getUint32(4, true), true); ov.setUint32(12, sdv.getUint32(4, true), true);
    } else if (mn === 'UNPCKHPS') {
      ov.setUint32(0, ddv.getUint32(8, true), true); ov.setUint32(4, sdv.getUint32(8, true), true);
      ov.setUint32(8, ddv.getUint32(12, true), true); ov.setUint32(12, sdv.getUint32(12, true), true);
    } else if (mn === 'UNPCKLPD') {
      ov.setBigUint64(0, ddv.getBigUint64(0, true), true); ov.setBigUint64(8, sdv.getBigUint64(0, true), true);
    } else {
      ov.setBigUint64(0, ddv.getBigUint64(8, true), true); ov.setBigUint64(8, sdv.getBigUint64(8, true), true);
    }
    writeXmmBytes(h.regs, regIdx, out); return true;
  }

  // --- SSE3 Yatay & Duplikasyon ---
  if (mn === 'HADDPS' || mn === 'HSUBPS') {
    const sign = mn === 'HSUBPS' ? -1 : 1;
    const out = new Uint8Array(16); const ov = dv(out);
    ov.setFloat32(0, ftz32(getF(ddv, 0) + sign * getF(ddv, 1), mxcsr), true);
    ov.setFloat32(4, ftz32(getF(ddv, 2) + sign * getF(ddv, 3), mxcsr), true);
    ov.setFloat32(8, ftz32(getF(sdv, 0) + sign * getF(sdv, 1), mxcsr), true);
    ov.setFloat32(12, ftz32(getF(sdv, 2) + sign * getF(sdv, 3), mxcsr), true);
    writeXmmBytes(h.regs, regIdx, out); return true;
  }
  if (mn === 'HADDPD' || mn === 'HSUBPD') {
    const sign = mn === 'HSUBPD' ? -1 : 1;
    const out = new Uint8Array(16); const ov = dv(out);
    ov.setFloat64(0, ddv.getFloat64(0, true) + sign * ddv.getFloat64(8, true), true);
    ov.setFloat64(8, sdv.getFloat64(0, true) + sign * sdv.getFloat64(8, true), true);
    writeXmmBytes(h.regs, regIdx, out); return true;
  }
  if (mn === 'ADDSUBPS') {
    for (let i = 0; i < 4; i++) setF(ddv, i, getF(ddv, i) + (i % 2 === 0 ? -getF(sdv, i) : getF(sdv, i)));
    writeXmmBytes(h.regs, regIdx, dst); return true;
  }
  if (mn === 'ADDSUBPD') {
    ddv.setFloat64(0, ddv.getFloat64(0, true) - sdv.getFloat64(0, true), true);
    ddv.setFloat64(8, ddv.getFloat64(8, true) + sdv.getFloat64(8, true), true);
    writeXmmBytes(h.regs, regIdx, dst); return true;
  }
  if (mn === 'MOVSHDUP') {
    const out = new Uint8Array(16); const ov = dv(out);
    ov.setUint32(0, sdv.getUint32(4, true), true); ov.setUint32(4, sdv.getUint32(4, true), true);
    ov.setUint32(8, sdv.getUint32(12, true), true); ov.setUint32(12, sdv.getUint32(12, true), true);
    writeXmmBytes(h.regs, regIdx, out); return true;
  }
  if (mn === 'MOVSLDUP') {
    const out = new Uint8Array(16); const ov = dv(out);
    ov.setUint32(0, sdv.getUint32(0, true), true); ov.setUint32(4, sdv.getUint32(0, true), true);
    ov.setUint32(8, sdv.getUint32(8, true), true); ov.setUint32(12, sdv.getUint32(8, true), true);
    writeXmmBytes(h.regs, regIdx, out); return true;
  }
  if (mn === 'MOVDDUP') {
    const out = new Uint8Array(16);
    out.set(srcBytes.slice(0, 8), 0); out.set(srcBytes.slice(0, 8), 8);
    writeXmmBytes(h.regs, regIdx, out); return true;
  }

  // --- SSE4.1 DPPS / DPPD / ROUND* / BLEND* ---
  if (mn === 'DPPS' || mn === 'DPPD') {
    const imm = h.fetchByte();
    let sum = 0;
    for (let i = 0; i < count; i++) if ((imm >> (4 + i)) & 1) sum += getF(ddv, i) * getF(sdv, i);
    for (let i = 0; i < count; i++) setF(ddv, i, ((imm >> i) & 1) ? sum : 0);
    writeXmmBytes(h.regs, regIdx, dst); return true;
  }
  if (mn === 'ROUNDPS' || mn === 'ROUNDSS' || mn === 'ROUNDPD' || mn === 'ROUNDSD') {
    const imm = h.fetchByte();
    const rc = (imm & 4) ? ((mxcsr >> 13) & 3) : (imm & 3);
    for (let i = 0; i < count; i++) setF(ddv, i, roundWithMxcsr(getF(sdv, i), mxcsr, rc));
    writeXmmBytes(h.regs, regIdx, dst); return true;
  }
  if (mn === 'BLENDPS' || mn === 'BLENDPD' || mn === 'PBLENDW') {
    const imm = h.fetchByte();
    if (mn === 'BLENDPS') { for (let i = 0; i < 4; i++) if ((imm >> i) & 1) ddv.setUint32(i * 4, sdv.getUint32(i * 4, true), true); }
    else if (mn === 'BLENDPD') { for (let i = 0; i < 2; i++) if ((imm >> i) & 1) ddv.setBigUint64(i * 8, sdv.getBigUint64(i * 8, true), true); }
    else { for (let i = 0; i < 8; i++) if ((imm >> i) & 1) ddv.setUint16(i * 2, sdv.getUint16(i * 2, true), true); }
    writeXmmBytes(h.regs, regIdx, dst); return true;
  }

  // --- Dönüşümler ---
  if (mn === 'CVTSI2SS' || mn === 'CVTSI2SD') {
    const val = m.isReg ? h.readReg(rmIdx, h.rex.W ? 64 : 32) : (h.rex.W ? dv(new Uint8Array(h.readBytes(m, 8))).getBigInt64(0, true) : BigInt(dv(new Uint8Array(h.readBytes(m, 4))).getInt32(0, true)));
    const signed = h.rex.W ? BigInt.asIntN(64, val) : BigInt.asIntN(32, val);
    if (mn === 'CVTSI2SS') ddv.setFloat32(0, Math.fround(Number(signed)), true);
    else ddv.setFloat64(0, Number(signed), true);
    writeXmmBytes(h.regs, regIdx, dst); return true;
  }
  if (mn === 'CVTSS2SI' || mn === 'CVTTSS2SI' || mn === 'CVTSD2SI' || mn === 'CVTTSD2SI') {
    const trunc = mn.startsWith('CVTT');
    const is32f = mn.includes('SS');
    const f = is32f ? sdv.getFloat32(0, true) : sdv.getFloat64(0, true);
    const iv = BigInt(trunc ? Math.trunc(f) : roundWithMxcsr(f, mxcsr));
    h.writeReg(regIdx, h.rex.W ? 64 : 32, iv); return true;
  }
  if (mn === 'CVTSS2SD') { ddv.setFloat64(0, sdv.getFloat32(0, true), true); writeXmmBytes(h.regs, regIdx, dst); return true; }
  if (mn === 'CVTSD2SS') { ddv.setFloat32(0, Math.fround(sdv.getFloat64(0, true)), true); writeXmmBytes(h.regs, regIdx, dst); return true; }
  if (mn === 'CVTPS2PD') { for (let i = 0; i < 2; i++) ddv.setFloat64(i * 8, sdv.getFloat32(i * 4, true), true); writeXmmBytes(h.regs, regIdx, dst); return true; }
  if (mn === 'CVTPD2PS') { const out = new Uint8Array(16); const ov = dv(out); for (let i = 0; i < 2; i++) ov.setFloat32(i * 4, Math.fround(sdv.getFloat64(i * 8, true)), true); writeXmmBytes(h.regs, regIdx, out); return true; }
  if (mn === 'CVTDQ2PS') { for (let i = 0; i < 4; i++) ddv.setFloat32(i * 4, Math.fround(sdv.getInt32(i * 4, true)), true); writeXmmBytes(h.regs, regIdx, dst); return true; }
  if (mn === 'CVTPS2DQ' || mn === 'CVTTPS2DQ') {
    const trunc = mn === 'CVTTPS2DQ';
    for (let i = 0; i < 4; i++) { const f = sdv.getFloat32(i * 4, true); ddv.setInt32(i * 4, (trunc ? Math.trunc(f) : roundWithMxcsr(f, mxcsr)) | 0, true); }
    writeXmmBytes(h.regs, regIdx, dst); return true;
  }
  if (mn === 'CVTDQ2PD') { for (let i = 0; i < 2; i++) ddv.setFloat64(i * 8, sdv.getInt32(i * 4, true), true); writeXmmBytes(h.regs, regIdx, dst); return true; }
  if (mn === 'CVTPD2DQ' || mn === 'CVTTPD2DQ') {
    const trunc = mn === 'CVTTPD2DQ';
    const out = new Uint8Array(16); const ov = dv(out);
    for (let i = 0; i < 2; i++) { const f = sdv.getFloat64(i * 8, true); ov.setInt32(i * 4, (trunc ? Math.trunc(f) : roundWithMxcsr(f, mxcsr)) | 0, true); }
    writeXmmBytes(h.regs, regIdx, out); return true;
  }

  return false;
}
