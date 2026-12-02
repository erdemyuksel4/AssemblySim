import type { Registers } from './registers.js';
import type { Flags } from './flags.js';
import type { DecodedModRM, RexPrefix } from './decoder.js';
import { hasCpuFeature, type CpuArch } from './isaSpec.js';

export interface VexPrefix {
  present: boolean;
  L: boolean;
  W: boolean;
  pp: number;
  mmmmm: number;
  vvvv: number;
  R: boolean;
  X: boolean;
  B: boolean;
}

export interface AvxExecHelpers {
  regs: Registers;
  flags: Flags;
  arch: CpuArch;
  vex: VexPrefix;
  rex: RexPrefix;
  getModRM(trailingImmBytes?: number): DecodedModRM;
  fetchByte(): number;
  readBytes(m: DecodedModRM, n: number): number[];
  writeBytes(m: DecodedModRM, bytes: number[]): void;
  readReg(idx: number, bits: 32 | 64): bigint;
  writeReg(idx: number, bits: 32 | 64, val: bigint): void;
}

function readVec(regs: Registers, idx: number, len: 16 | 32): Uint8Array {
  const off = (idx & 15) * 32;
  return regs.vec.slice(off, off + len);
}

function writeVec(regs: Registers, idx: number, data: Uint8Array, clearUpper: boolean): void {
  const off = (idx & 15) * 32;
  for (let i = 0; i < data.length; i++) regs.vec[off + i] = data[i];
  if (clearUpper) {
    for (let i = 16; i < 32; i++) regs.vec[off + i] = 0;
  }
}

function dv(b: Uint8Array): DataView {
  return new DataView(b.buffer, b.byteOffset, b.byteLength);
}

// IEEE-754 binary16 <-> float32
function f16ToF32(h: number): number {
  const s = (h & 0x8000) << 16;
  const e = (h >> 10) & 0x1F;
  const m = h & 0x3FF;
  const buf = new ArrayBuffer(4);
  const v = new DataView(buf);
  if (e === 0) {
    if (m === 0) { v.setUint32(0, s, true); return v.getFloat32(0, true); }
    let mm = m, ee = -14;
    while ((mm & 0x400) === 0) { mm <<= 1; ee--; }
    v.setUint32(0, s | ((ee + 127) << 23) | ((mm & 0x3FF) << 13), true);
    return v.getFloat32(0, true);
  }
  if (e === 31) {
    v.setUint32(0, s | 0x7F800000 | (m << 13), true);
    return v.getFloat32(0, true);
  }
  v.setUint32(0, s | ((e - 15 + 127) << 23) | (m << 13), true);
  return v.getFloat32(0, true);
}

function f32ToF16(x: number): number {
  const buf = new ArrayBuffer(4);
  const v = new DataView(buf);
  v.setFloat32(0, x, true);
  const bits = v.getUint32(0, true);
  const s = (bits >> 16) & 0x8000;
  const e = ((bits >> 23) & 0xFF) - 127 + 15;
  const m = bits & 0x7FFFFF;
  if (e <= 0) return s;
  if (e >= 31) return s | 0x7C00;
  return s | (e << 10) | (m >> 13);
}

export function executeVex(opcode: number, h: AvxExecHelpers): boolean {
  const { vex, regs, flags } = h;
  const len: 16 | 32 = vex.L ? 32 : 16;
  const clearUpper = !vex.L;

  // VZEROUPPER / VZEROALL
  if (vex.mmmmm === 1 && vex.pp === 0 && opcode === 0x77) {
    const count = vex.L ? 16 : 16;
    for (let i = 0; i < count; i++) {
      const off = i * 32;
      if (vex.L) regs.vec.fill(0, off, off + 32);
      else regs.vec.fill(0, off + 16, off + 32);
    }
    return true;
  }

  // BMI1 / BMI2 GPR komutları
  if (vex.mmmmm === 2 && vex.pp === 0 && opcode === 0xF2) { // ANDN
    if (!hasCpuFeature(h.arch, 'BMI1')) return false;
    const m = h.getModRM();
    const bits: 32 | 64 = vex.W ? 64 : 32;
    const a = regs.getReg64ByIndex(vex.vvvv);
    const b = m.isReg ? h.readReg(m.rm | (vex.B ? 8 : 0), bits) : dv(new Uint8Array(h.readBytes(m, bits / 8))).getBigUint64(0, true);
    const mask = bits === 64 ? 0xFFFFFFFFFFFFFFFFn : 0xFFFFFFFFn;
    const res = ((~a) & b) & mask;
    h.writeReg(m.reg | (vex.R ? 8 : 0), bits, res);
    flags.zf = res === 0n;
    flags.sf = (res >> BigInt(bits - 1)) !== 0n;
    flags.cf = false; flags.of = false;
    return true;
  }
  if (vex.mmmmm === 2 && vex.pp === 0 && opcode === 0xF3) { // BLSR / BLSMSK / BLSI
    if (!hasCpuFeature(h.arch, 'BMI1')) return false;
    const m = h.getModRM();
    const bits: 32 | 64 = vex.W ? 64 : 32;
    const mask = bits === 64 ? 0xFFFFFFFFFFFFFFFFn : 0xFFFFFFFFn;
    const s = (m.isReg ? h.readReg(m.rm | (vex.B ? 8 : 0), bits) : dv(new Uint8Array(h.readBytes(m, bits / 8))).getBigUint64(0, true)) & mask;
    let res = 0n;
    if (m.reg === 1) res = (s & (s - 1n)) & mask;
    else if (m.reg === 2) res = (s ^ (s - 1n)) & mask;
    else if (m.reg === 3) res = (s & (-s)) & mask;
    else return false;
    h.writeReg(vex.vvvv, bits, res);
    flags.zf = res === 0n; flags.cf = s === 0n;
    flags.sf = (res >> BigInt(bits - 1)) !== 0n; flags.of = false;
    return true;
  }
  if (vex.mmmmm === 2 && opcode === 0xF7) { // BEXTR (pp=0) / SHLX (pp=1) / SARX (pp=2) / SHRX (pp=3)
    const m = h.getModRM();
    const bits: 32 | 64 = vex.W ? 64 : 32;
    const mask = bits === 64 ? 0xFFFFFFFFFFFFFFFFn : 0xFFFFFFFFn;
    const src = (m.isReg ? h.readReg(m.rm | (vex.B ? 8 : 0), bits) : dv(new Uint8Array(h.readBytes(m, bits / 8))).getBigUint64(0, true)) & mask;
    const ctrl = h.readReg(vex.vvvv, bits);
    let res = 0n;
    if (vex.pp === 0) {
      const start = Number(ctrl & 0xFFn);
      const lenB = Number((ctrl >> 8n) & 0xFFn);
      res = lenB === 0 || start >= bits ? 0n : ((src >> BigInt(start)) & ((1n << BigInt(Math.min(lenB, bits))) - 1n));
      flags.zf = res === 0n; flags.cf = false; flags.of = false;
    } else {
      const sh = BigInt(Number(ctrl) & (bits === 64 ? 63 : 31));
      if (vex.pp === 1) res = (src << sh) & mask;
      else if (vex.pp === 3) res = src >> sh;
      else res = (BigInt.asIntN(bits, src) >> sh) & mask;
    }
    h.writeReg(m.reg | (vex.R ? 8 : 0), bits, res);
    return true;
  }
  if (vex.mmmmm === 2 && vex.pp === 3 && opcode === 0xF6) { // MULX
    if (!hasCpuFeature(h.arch, 'BMI2')) return false;
    const m = h.getModRM();
    const bits: 32 | 64 = vex.W ? 64 : 32;
    const mask = bits === 64 ? 0xFFFFFFFFFFFFFFFFn : 0xFFFFFFFFn;
    const a = (bits === 64 ? regs.rdx : BigInt(regs.edx >>> 0)) & mask;
    const b = (m.isReg ? h.readReg(m.rm | (vex.B ? 8 : 0), bits) : dv(new Uint8Array(h.readBytes(m, bits / 8))).getBigUint64(0, true)) & mask;
    const prod = a * b;
    h.writeReg(vex.vvvv, bits, prod & mask);
    h.writeReg(m.reg | (vex.R ? 8 : 0), bits, (prod >> BigInt(bits)) & mask);
    return true;
  }
  if (vex.mmmmm === 3 && vex.pp === 3 && opcode === 0xF0) { // RORX
    if (!hasCpuFeature(h.arch, 'BMI2')) return false;
    const m = h.getModRM(1);
    const imm = h.fetchByte();
    const bits: 32 | 64 = vex.W ? 64 : 32;
    const mask = bits === 64 ? 0xFFFFFFFFFFFFFFFFn : 0xFFFFFFFFn;
    const s = (m.isReg ? h.readReg(m.rm | (vex.B ? 8 : 0), bits) : dv(new Uint8Array(h.readBytes(m, bits / 8))).getBigUint64(0, true)) & mask;
    const sh = BigInt(imm & (bits === 64 ? 63 : 31));
    const res = sh === 0n ? s : (((s >> sh) | (s << (BigInt(bits) - sh))) & mask);
    h.writeReg(m.reg | (vex.R ? 8 : 0), bits, res);
    return true;
  }

  // Vektör AVX/AVX2/FMA/F16C komutları
  const m = h.getModRM();
  const dstIdx = m.reg | (vex.R ? 8 : 0);
  const rmIdx = m.rm | (vex.B ? 8 : 0);
  const src1 = readVec(regs, vex.vvvv, len);
  const readSrc2 = (sz: number = len): Uint8Array =>
    m.isReg ? readVec(regs, rmIdx, len).slice(0, sz) : new Uint8Array(h.readBytes(m, sz));

  // Load/Store
  if (vex.mmmmm === 1 && (opcode === 0x28 || opcode === 0x10 || opcode === 0x6F)) {
    writeVec(regs, dstIdx, readSrc2(len), clearUpper); return true;
  }
  if (vex.mmmmm === 1 && (opcode === 0x29 || opcode === 0x11 || opcode === 0x7F)) {
    const src = readVec(regs, dstIdx, len);
    if (m.isReg) writeVec(regs, rmIdx, src, clearUpper);
    else h.writeBytes(m, Array.from(src));
    return true;
  }

  // Broadcast
  if (vex.mmmmm === 2 && vex.pp === 1 && (opcode === 0x18 || opcode === 0x19 || opcode === 0x78 || opcode === 0x79 || opcode === 0x58 || opcode === 0x59)) {
    const elemSz = opcode === 0x78 ? 1 : opcode === 0x79 ? 2 : (opcode === 0x18 || opcode === 0x58) ? 4 : 8;
    const elem = readSrc2(elemSz);
    const out = new Uint8Array(len);
    for (let i = 0; i < len; i += elemSz) out.set(elem, i);
    writeVec(regs, dstIdx, out, clearUpper);
    return true;
  }

  // F16C
  if (vex.mmmmm === 2 && vex.pp === 1 && opcode === 0x13) { // VCVTPH2PS
    const cnt = len === 32 ? 8 : 4;
    const src = dv(readSrc2(cnt * 2));
    const out = new Uint8Array(len); const ov = dv(out);
    for (let i = 0; i < cnt; i++) ov.setFloat32(i * 4, f16ToF32(src.getUint16(i * 2, true)), true);
    writeVec(regs, dstIdx, out, clearUpper); return true;
  }
  if (vex.mmmmm === 3 && vex.pp === 1 && opcode === 0x1D) { // VCVTPS2PH
    h.fetchByte();
    const cnt = len === 32 ? 8 : 4;
    const src = dv(readVec(regs, dstIdx, len));
    const out = new Uint8Array(cnt * 2); const ov = dv(out);
    for (let i = 0; i < cnt; i++) ov.setUint16(i * 2, f32ToF16(src.getFloat32(i * 4, true)), true);
    if (m.isReg) { const p = new Uint8Array(16); p.set(out, 0); writeVec(regs, rmIdx, p, true); }
    else h.writeBytes(m, Array.from(out));
    return true;
  }

  // FMA (0F38: 98/A8/B8 packed, A9 scalar)
  if (vex.mmmmm === 2 && vex.pp === 1 && (opcode === 0x98 || opcode === 0xA8 || opcode === 0xB8 || opcode === 0xA9)) {
    const isScalar = opcode === 0xA9;
    const isDouble = vex.W;
    const src2 = readSrc2(len);
    const a = dv(readVec(regs, dstIdx, len));
    const b = dv(src1);
    const c = dv(src2);
    const out = new Uint8Array(len); const ov = dv(out);
    const stride = isDouble ? 8 : 4;
    const cnt = isScalar ? 1 : len / stride;
    if (isScalar) out.set(src1);
    for (let i = 0; i < cnt; i++) {
      const va = isDouble ? a.getFloat64(i * 8, true) : a.getFloat32(i * 4, true);
      const vb = isDouble ? b.getFloat64(i * 8, true) : b.getFloat32(i * 4, true);
      const vc = isDouble ? c.getFloat64(i * 8, true) : c.getFloat32(i * 4, true);
      const res = opcode === 0x98 ? va * vc + vb : opcode === 0xA8 ? va * vb + vc : opcode === 0xA9 ? va * vb + vc : vb * vc + va;
      if (isDouble) ov.setFloat64(i * 8, res, true); else ov.setFloat32(i * 4, Math.fround(res), true);
    }
    writeVec(regs, dstIdx, out, clearUpper); return true;
  }

  // Float / Packed Int 3-op (mmmmm=1 veya 2)
  const src2 = readSrc2(len);
  const s1v = dv(src1); const s2v = dv(src2);
  const out = new Uint8Array(len); const ov = dv(out);

  if (vex.mmmmm === 1 && (opcode === 0x58 || opcode === 0x5C || opcode === 0x59 || opcode === 0x5E || opcode === 0x5D || opcode === 0x5F || opcode === 0x51)) {
    const isScalar = vex.pp >= 2;
    const isDouble = vex.pp === 1 || vex.pp === 3;
    const stride = isDouble ? 8 : 4;
    const cnt = isScalar ? 1 : len / stride;
    if (isScalar) out.set(src1);
    for (let i = 0; i < cnt; i++) {
      const a = isDouble ? s1v.getFloat64(i * 8, true) : s1v.getFloat32(i * 4, true);
      const b = isDouble ? s2v.getFloat64(i * 8, true) : s2v.getFloat32(i * 4, true);
      const r = opcode === 0x58 ? a + b : opcode === 0x5C ? a - b : opcode === 0x59 ? a * b : opcode === 0x5E ? a / b : opcode === 0x5D ? Math.min(a, b) : opcode === 0x5F ? Math.max(a, b) : Math.sqrt(b);
      if (isDouble) ov.setFloat64(i * 8, r, true); else ov.setFloat32(i * 4, Math.fround(r), true);
    }
    writeVec(regs, dstIdx, out, clearUpper); return true;
  }
  if (vex.mmmmm === 1 && (opcode === 0x54 || opcode === 0x56 || opcode === 0x57 || opcode === 0xDB || opcode === 0xEB || opcode === 0xEF)) {
    for (let i = 0; i < len; i++) {
      out[i] = (opcode === 0x54 || opcode === 0xDB) ? (src1[i] & src2[i]) : (opcode === 0x56 || opcode === 0xEB) ? (src1[i] | src2[i]) : (src1[i] ^ src2[i]);
    }
    writeVec(regs, dstIdx, out, clearUpper); return true;
  }
  if (vex.mmmmm === 1 && vex.pp === 1 && (opcode === 0xFC || opcode === 0xFD || opcode === 0xFE || opcode === 0xD4 || opcode === 0xF8 || opcode === 0xF9 || opcode === 0xFA || opcode === 0xFB)) {
    const sub = opcode >= 0xF8 && opcode <= 0xFB;
    const w = (opcode === 0xFC || opcode === 0xF8) ? 1 : (opcode === 0xFD || opcode === 0xF9) ? 2 : (opcode === 0xFE || opcode === 0xFA) ? 4 : 8;
    for (let i = 0; i < len; i += w) {
      if (w === 1) out[i] = (src1[i] + (sub ? -src2[i] : src2[i])) & 0xFF;
      else if (w === 2) ov.setUint16(i, s1v.getUint16(i, true) + (sub ? -s2v.getUint16(i, true) : s2v.getUint16(i, true)), true);
      else if (w === 4) ov.setUint32(i, (s1v.getUint32(i, true) + (sub ? -s2v.getUint32(i, true) : s2v.getUint32(i, true))) >>> 0, true);
      else ov.setBigUint64(i, s1v.getBigUint64(i, true) + (sub ? -s2v.getBigUint64(i, true) : s2v.getBigUint64(i, true)), true);
    }
    writeVec(regs, dstIdx, out, clearUpper); return true;
  }
  if (vex.mmmmm === 2 && vex.pp === 1 && opcode === 0x40) { // VPMULLD
    for (let i = 0; i < len; i += 4) ov.setInt32(i, Math.imul(s1v.getInt32(i, true), s2v.getInt32(i, true)), true);
    writeVec(regs, dstIdx, out, clearUpper); return true;
  }
  if (vex.mmmmm === 1 && vex.pp === 1 && opcode === 0x70) { // VPSHUFD
    const imm = h.fetchByte();
    for (let lane = 0; lane < len; lane += 16) {
      for (let i = 0; i < 4; i++) ov.setUint32(lane + i * 4, s2v.getUint32(lane + ((imm >> (i * 2)) & 3) * 4, true), true);
    }
    writeVec(regs, dstIdx, out, clearUpper); return true;
  }

  return false;
}
