import type { Operand, RegisterOperand, MemoryOperand, ImmediateOperand } from './operands.js';
import type { RawEncodeResult, RexNeed } from './encoder.js';
import { SIMD_TABLE, type SimdEntry, type SimdForm } from '../cpu/simdTable.js';

export interface SimdEncodeHelpers {
  modrm(regField: number, mem: MemoryOperand): {
    bytes: number[];
    rex: RexNeed;
    ripFixup?: { offsetInBody: number; targetAddr: number };
    addrBits?: 16 | 32 | 64;
  };
  resolveImm(op: ImmediateOperand): number;
  lineNum: number;
}

const isMm = (op: Operand | undefined): op is RegisterOperand => op?.kind === 'REGISTER' && op.regClass === 'mm';
const isXmm = (op: Operand | undefined): op is RegisterOperand => op?.kind === 'REGISTER' && op.regClass === 'xmm';
const isGpr = (op: Operand | undefined): op is RegisterOperand => op?.kind === 'REGISTER' && !op.regClass;
const isMem = (op: Operand | undefined): op is MemoryOperand => op?.kind === 'MEMORY';
const isImm = (op: Operand | undefined): op is ImmediateOperand => op?.kind === 'IMMEDIATE';

const BY_MNEMONIC = new Map<string, SimdEntry[]>();
for (const entry of SIMD_TABLE) {
  let list = BY_MNEMONIC.get(entry.mnemonic);
  if (!list) {
    list = [];
    BY_MNEMONIC.set(entry.mnemonic, list);
  }
  list.push(entry);
}

export function isSimdMnemonic(mnemonic: string): boolean {
  return BY_MNEMONIC.has(mnemonic.toUpperCase());
}

function gprBits(reg: RegisterOperand): 8 | 16 | 32 | 64 {
  if (reg.size === 'BYTE') return 8;
  if (reg.size === 'WORD') return 16;
  if (reg.size === 'DWORD') return 32;
  return 64;
}

function matchesForm(form: SimdForm, ops: Operand[], entry: SimdEntry): boolean {
  const [a, b, c] = ops;
  switch (form) {
    case 'none':
      return ops.length === 0;
    case 'mm_mm_m64':
      return ops.length === 2 && isMm(a) && (isMm(b) || isMem(b));
    case 'mm_m64_mm':
      return ops.length === 2 && (isMm(a) || isMem(a)) && isMm(b);
    case 'mm_r32_64':
      if (ops.length !== 2 || !isMm(a)) return false;
      if (isGpr(b)) return entry.rexW ? gprBits(b) === 64 : gprBits(b) === 32;
      return isMem(b);
    case 'r32_64_mm':
      if (ops.length !== 2 || !isMm(b)) return false;
      if (isGpr(a)) return entry.rexW ? gprBits(a) === 64 : gprBits(a) === 32;
      return isMem(a);
    case 'mm_imm8':
      return ops.length === 2 && isMm(a) && isImm(b);
    case 'mm_mm_m64_imm8':
      return ops.length === 3 && isMm(a) && (isMm(b) || isMem(b)) && isImm(c);
    case 'xmm_xmm_m128':
    case 'xmm_xmm_m64':
    case 'xmm_xmm_m32':
      return ops.length === 2 && isXmm(a) && (isXmm(b) || isMem(b));
    case 'xmm_m128_xmm':
    case 'xmm_m64_xmm':
    case 'xmm_m32_xmm':
      return ops.length === 2 && (isXmm(a) || isMem(a)) && isXmm(b);
    case 'xmm_xmm_m128_imm8':
    case 'xmm_xmm_m64_imm8':
    case 'xmm_xmm_m32_imm8':
      return ops.length === 3 && isXmm(a) && (isXmm(b) || isMem(b)) && isImm(c);
    case 'xmm_imm8':
      return ops.length === 2 && isXmm(a) && isImm(b);
    case 'xmm_r32_64':
      if (ops.length !== 2 || !isXmm(a)) return false;
      if (isGpr(b)) return entry.rexW ? gprBits(b) === 64 : gprBits(b) === 32;
      return isMem(b);
    case 'r32_64_xmm':
      if (ops.length !== 2 || !isXmm(b)) return false;
      if (isGpr(a)) return entry.rexW ? gprBits(a) === 64 : gprBits(a) === 32;
      return isMem(a);
    case 'r32_xmm':
      return ops.length === 2 && isGpr(a) && (gprBits(a) === 32 || gprBits(a) === 64) && isXmm(b);
    case 'r32_mm':
      return ops.length === 2 && isGpr(a) && (gprBits(a) === 32 || gprBits(a) === 64) && isMm(b);
    case 'xmm_mm_m64':
      return ops.length === 2 && isXmm(a) && (isMm(b) || isMem(b));
    case 'mm_xmm_m64':
      return ops.length === 2 && isMm(a) && (isXmm(b) || isMem(b));
    case 'm32_mxcsr':
      return ops.length === 1 && isMem(a);
    case 'pinsrw_mm':
      return ops.length === 3 && isMm(a) && (isGpr(b) || isMem(b)) && isImm(c);
    case 'pextrw_mm':
      return ops.length === 3 && isGpr(a) && isMm(b) && isImm(c);
    case 'pinsrw_xmm':
      return ops.length === 3 && isXmm(a) && (isGpr(b) || isMem(b)) && isImm(c);
    case 'pextrw_xmm':
      return ops.length === 3 && isGpr(a) && isXmm(b) && isImm(c);
    case 'pinsrb_xmm':
    case 'pinsrd_xmm':
      return ops.length === 3 && isXmm(a) && (isGpr(b) || isMem(b)) && isImm(c);
    case 'pextrb_xmm':
    case 'pextrd_xmm':
      return ops.length === 3 && (isGpr(a) || isMem(a)) && isXmm(b) && isImm(c);
  }
}

function opcodeBytesFor(entry: SimdEntry): number[] {
  if (entry.map === '0F') return [0x0F, entry.opcode];
  if (entry.map === '0F38') return [0x0F, 0x38, entry.opcode];
  return [0x0F, 0x3A, entry.opcode];
}

function encodeRegRm(
  regIdx: number,
  rmOp: Operand,
  h: SimdEncodeHelpers,
  rexW = false,
): { bodyBytes: number[]; rex: RexNeed; ripFixup?: { offsetInBody: number; targetAddr: number }; addrBits?: 16 | 32 | 64 } {
  if (rmOp.kind === 'REGISTER') {
    const rmIdx = rmOp.regIndex;
    const modrmByte = 0xC0 | ((regIdx & 7) << 3) | (rmIdx & 7);
    const rex: RexNeed = {
      W: rexW,
      R: regIdx >= 8,
      X: false,
      B: rmIdx >= 8,
    };
    return { bodyBytes: [modrmByte], rex };
  }
  const m = h.modrm(regIdx, rmOp as MemoryOperand);
  if (rexW) m.rex.W = true;
  return { bodyBytes: m.bytes, rex: m.rex, ripFixup: m.ripFixup, addrBits: m.addrBits };
}

export function encodeSimd(mnemonic: string, ops: Operand[], h: SimdEncodeHelpers): RawEncodeResult | null {
  const upper = mnemonic.toUpperCase();
  if (upper === 'PAUSE') {
    if (ops.length !== 0) throw new Error(`'PAUSE' işlenen almaz, satır: ${h.lineNum}`);
    return { mandatoryPrefix: 0xF3, opcodeBytes: [0x90], bodyBytes: [] };
  }
  if ((upper === 'MOVSD' || upper === 'CMPSD') && ops.length === 0) {
    return null;
  }
  const candidates = BY_MNEMONIC.get(upper);
  if (!candidates) return null;

  const entry = candidates.find((c) => matchesForm(c.form, ops, c));
  if (!entry) {
    throw new Error(`'${mnemonic}' komutu için geçersiz işlenen biçimi, satır: ${h.lineNum}`);
  }

  const opcodeBytes = opcodeBytesFor(entry);
  const mandatoryPrefix = entry.prefix !== 0 ? entry.prefix : undefined;

  if (entry.form === 'none') {
    if (entry.extReg !== undefined) {
      return { mandatoryPrefix, opcodeBytes, bodyBytes: [0xC0 | ((entry.extReg & 7) << 3)] };
    }
    return { mandatoryPrefix, opcodeBytes, bodyBytes: [] };
  }

  if (entry.form === 'm32_mxcsr') {
    const m = h.modrm(entry.extReg ?? 0, ops[0] as MemoryOperand);
    return { mandatoryPrefix, opcodeBytes, bodyBytes: m.bytes, rex: m.rex, ripFixup: m.ripFixup, addrBits: m.addrBits };
  }

  if (entry.form === 'mm_imm8' || entry.form === 'xmm_imm8') {
    const dst = ops[0] as RegisterOperand;
    const imm = h.resolveImm(ops[1] as ImmediateOperand) & 0xFF;
    const rr = encodeRegRm(entry.extReg ?? 0, dst, h, !!entry.rexW);
    return { mandatoryPrefix, opcodeBytes, bodyBytes: [...rr.bodyBytes, imm], rex: rr.rex };
  }

  // reg = birinci işlenen, rm = ikinci işlenen (veya tersi store formlarında)
  const storeForm =
    entry.form === 'mm_m64_mm' ||
    entry.form === 'xmm_m128_xmm' ||
    entry.form === 'xmm_m64_xmm' ||
    entry.form === 'xmm_m32_xmm' ||
    entry.form === 'r32_64_mm' ||
    entry.form === 'r32_64_xmm' ||
    entry.form === 'pextrb_xmm' ||
    entry.form === 'pextrd_xmm';

  const regOp = (storeForm ? ops[1] : ops[0]) as RegisterOperand;
  const rmOp = storeForm ? ops[0] : ops[1];
  const rr = encodeRegRm(regOp.regIndex, rmOp, h, !!entry.rexW);

  const hasImm8 =
    entry.form === 'mm_mm_m64_imm8' ||
    entry.form === 'xmm_xmm_m128_imm8' ||
    entry.form === 'xmm_xmm_m64_imm8' ||
    entry.form === 'xmm_xmm_m32_imm8' ||
    entry.form === 'pinsrw_mm' ||
    entry.form === 'pextrw_mm' ||
    entry.form === 'pinsrw_xmm' ||
    entry.form === 'pextrw_xmm' ||
    entry.form === 'pinsrb_xmm' ||
    entry.form === 'pinsrd_xmm' ||
    entry.form === 'pextrb_xmm' ||
    entry.form === 'pextrd_xmm';

  const bodyBytes = hasImm8
    ? [...rr.bodyBytes, h.resolveImm(ops[2] as ImmediateOperand) & 0xFF]
    : rr.bodyBytes;

  return {
    mandatoryPrefix,
    opcodeBytes,
    bodyBytes,
    rex: rr.rex,
    ripFixup: rr.ripFixup,
    addrBits: rr.addrBits,
  };
}
