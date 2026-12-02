/**
 * x87 FPU komut kodlayıcısı (T-8). Encoder.encodeInstruction bu modüle yönlendirir.
 * Kodlamalar Intel SDM Cilt 2 / 8087 kılavuzuyla aynıdır.
 */
import type { Operand, RegisterOperand, MemoryOperand, ImmediateOperand } from './operands.js';
import type { RawEncodeResult, RexNeed } from './encoder.js';

export interface FpuEncodeHelpers {
  /** reg alanı + bellek işleneni için ModRM/SIB/disp üretir */
  modrm(regField: number, mem: MemoryOperand): { bytes: number[]; rex: RexNeed; ripFixup?: { offsetInBody: number; targetAddr: number }; addrBits?: 16 | 32 | 64 };
  resolveImm(op: ImmediateOperand): number;
  lineNum: number;
}

type MemSize = 'WORD' | 'DWORD' | 'QWORD' | 'TBYTE';

const isSt = (op: Operand | undefined): op is RegisterOperand => op?.kind === 'REGISTER' && op.regClass === 'st';
const isMem = (op: Operand | undefined): op is MemoryOperand => op?.kind === 'MEMORY';

// Aritmetik grup: reg alanı (D8/DC/DA/DE)
const ARITH: Record<string, number> = { FADD: 0, FMUL: 1, FCOM: 2, FCOMP: 3, FSUB: 4, FSUBR: 5, FDIV: 6, FDIVR: 7 };
// DC/DE "ST(i), ST(0)" biçiminde SUB/SUBR ve DIV/DIVR alan kodları yer değiştirir
const ARITH_DC_REG: Record<string, number> = { FADD: 0, FMUL: 1, FSUB: 5, FSUBR: 4, FDIV: 7, FDIVR: 6 };

/** İşlenensiz / sabit kodlu komutlar. 'wait' true ise 9B ön eki eklenir (N'siz biçim). */
const FIXED: Record<string, { bytes: number[]; wait?: boolean }> = {
  FNOP: { bytes: [0xD9, 0xD0] },
  FCHS: { bytes: [0xD9, 0xE0] }, FABS: { bytes: [0xD9, 0xE1] }, FTST: { bytes: [0xD9, 0xE4] }, FXAM: { bytes: [0xD9, 0xE5] },
  FLD1: { bytes: [0xD9, 0xE8] }, FLDL2T: { bytes: [0xD9, 0xE9] }, FLDL2E: { bytes: [0xD9, 0xEA] }, FLDPI: { bytes: [0xD9, 0xEB] },
  FLDLG2: { bytes: [0xD9, 0xEC] }, FLDLN2: { bytes: [0xD9, 0xED] }, FLDZ: { bytes: [0xD9, 0xEE] },
  F2XM1: { bytes: [0xD9, 0xF0] }, FYL2X: { bytes: [0xD9, 0xF1] }, FPTAN: { bytes: [0xD9, 0xF2] }, FPATAN: { bytes: [0xD9, 0xF3] },
  FXTRACT: { bytes: [0xD9, 0xF4] }, FPREM1: { bytes: [0xD9, 0xF5] }, FDECSTP: { bytes: [0xD9, 0xF6] }, FINCSTP: { bytes: [0xD9, 0xF7] },
  FPREM: { bytes: [0xD9, 0xF8] }, FYL2XP1: { bytes: [0xD9, 0xF9] }, FSQRT: { bytes: [0xD9, 0xFA] }, FSINCOS: { bytes: [0xD9, 0xFB] },
  FRNDINT: { bytes: [0xD9, 0xFC] }, FSCALE: { bytes: [0xD9, 0xFD] }, FSIN: { bytes: [0xD9, 0xFE] }, FCOS: { bytes: [0xD9, 0xFF] },
  FCOMPP: { bytes: [0xDE, 0xD9] }, FUCOMPP: { bytes: [0xDA, 0xE9] },
  FNCLEX: { bytes: [0xDB, 0xE2] }, FCLEX: { bytes: [0xDB, 0xE2], wait: true },
  FNINIT: { bytes: [0xDB, 0xE3] }, FINIT: { bytes: [0xDB, 0xE3], wait: true },
  FNENI: { bytes: [0xDB, 0xE0] }, FENI: { bytes: [0xDB, 0xE0], wait: true },
  FNDISI: { bytes: [0xDB, 0xE1] }, FDISI: { bytes: [0xDB, 0xE1], wait: true },
  FNSETPM: { bytes: [0xDB, 0xE4] }, FSETPM: { bytes: [0xDB, 0xE4], wait: true },
  FWAIT: { bytes: [0x9B] },
};

const FCMOV: Record<string, [number, number]> = {
  FCMOVB: [0xDA, 0xC0], FCMOVE: [0xDA, 0xC8], FCMOVBE: [0xDA, 0xD0], FCMOVU: [0xDA, 0xD8],
  FCMOVNB: [0xDB, 0xC0], FCMOVNE: [0xDB, 0xC8], FCMOVNBE: [0xDB, 0xD0], FCMOVNU: [0xDB, 0xD8],
  FCMOVAE: [0xDB, 0xC0], FCMOVZ: [0xDA, 0xC8], FCMOVNZ: [0xDB, 0xC8], FCMOVA: [0xDB, 0xD0], FCMOVNA: [0xDA, 0xD0],
};

/** Bu modülün kodladığı tüm komut adları (isaSpec / sözdizimi renklendirmesi için) */
export const FPU_MNEMONICS: string[] = [
  ...Object.keys(ARITH), 'FADDP', 'FMULP', 'FSUBP', 'FSUBRP', 'FDIVP', 'FDIVRP', 'FCOMPP',
  'FIADD', 'FIMUL', 'FICOM', 'FICOMP', 'FISUB', 'FISUBR', 'FIDIV', 'FIDIVR',
  'FLD', 'FST', 'FSTP', 'FILD', 'FIST', 'FISTP', 'FISTTP', 'FBLD', 'FBSTP',
  'FXCH', 'FFREE', 'FFREEP', 'FUCOM', 'FUCOMP', 'FCOMI', 'FCOMIP', 'FUCOMI', 'FUCOMIP',
  'FLDCW', 'FSTCW', 'FNSTCW', 'FSTSW', 'FNSTSW', 'FLDENV', 'FSTENV', 'FNSTENV', 'FSAVE', 'FNSAVE', 'FRSTOR',
  ...Object.keys(FIXED), ...Object.keys(FCMOV), 'ESC',
];

function memSizeOf(mem: MemoryOperand, mnemonic: string, allowed: MemSize[], lineNum: number): MemSize {
  const s = mem.size as MemSize | undefined;
  if (!s) {
    throw new Error(`'${mnemonic}' bellek işleneni için boyut belirtilmeli (${allowed.map((a) => `${a} PTR`).join(' / ')}), satır: ${lineNum}`);
  }
  if (!allowed.includes(s)) {
    throw new Error(`'${mnemonic}' komutu ${s} boyutunda bellek işleneni almaz (geçerli: ${allowed.join(', ')}), satır: ${lineNum}`);
  }
  return s;
}

function withMem(prefixBytes: number[], opcode: number, reg: number, mem: MemoryOperand, h: FpuEncodeHelpers): RawEncodeResult {
  const enc = h.modrm(reg, mem);
  const res: RawEncodeResult = {
    leadingBytes: prefixBytes.length ? prefixBytes : undefined,
    opcodeBytes: [opcode],
    bodyBytes: enc.bytes,
    rex: enc.rex,
    addrBits: enc.addrBits,
  };
  if (enc.ripFixup) res.ripFixup = enc.ripFixup;
  return res;
}

function fixed(bytes: number[]): RawEncodeResult {
  return { opcodeBytes: bytes.slice(0, 1), bodyBytes: bytes.slice(1) };
}

export function encodeFpu(mnemonic: string, ops: Operand[], h: FpuEncodeHelpers): RawEncodeResult | null {
  const ln = h.lineNum;
  const err = (msg: string) => new Error(`${msg}, satır: ${ln}`);
  const [a, b] = ops;

  if (FIXED[mnemonic]) {
    if (ops.length) throw err(`'${mnemonic}' işlenen almaz`);
    const f = FIXED[mnemonic];
    return fixed(f.wait ? [0x9B, ...f.bytes] : f.bytes);
  }

  // ESC n, r/m  — 8086 eşlik işlemcisi kaçışı: opcode = D8 + (n >> 3), reg = n & 7
  if (mnemonic === 'ESC') {
    if (ops.length !== 2 || a.kind !== 'IMMEDIATE') throw err("ESC biçimi: ESC 0..63, bellek veya yazmaç");
    const n = h.resolveImm(a);
    if (n < 0 || n > 63) throw err('ESC kodu 0..63 aralığında olmalı');
    const opc = 0xD8 + (n >> 3);
    if (b.kind === 'MEMORY') return withMem([], opc, n & 7, b, h);
    if (b.kind === 'REGISTER') return fixed([opc, 0xC0 | ((n & 7) << 3) | (b.regIndex & 7)]);
    throw err('ESC ikinci işleneni bellek ya da yazmaç olmalı');
  }

  // FADD / FMUL / FSUB / FSUBR / FDIV / FDIVR / FCOM / FCOMP
  if (mnemonic in ARITH) {
    const reg = ARITH[mnemonic];
    const isCompare = reg === 2 || reg === 3;
    if (ops.length === 0) {
      // MASM: FADD = FADDP ST(1), ST ; FCOM = FCOM ST(1)
      if (isCompare) return fixed([0xD8, (reg === 2 ? 0xD0 : 0xD8) | 1]);
      return fixed([0xDE, 0xC0 | (ARITH_DC_REG[mnemonic] << 3) | 1]);
    }
    if (ops.length === 1 && isMem(a)) {
      const s = memSizeOf(a, mnemonic, ['DWORD', 'QWORD'], ln);
      return withMem([], s === 'DWORD' ? 0xD8 : 0xDC, reg, a, h);
    }
    if (ops.length === 1 && isSt(a)) {
      // FCOM ST(i) / FADD ST(i) (= FADD ST, ST(i))
      return fixed([0xD8, 0xC0 | (reg << 3) | a.regIndex]);
    }
    if (ops.length === 2 && isSt(a) && isSt(b)) {
      if (isCompare) throw err(`'${mnemonic}' tek ST(i) işleneni alır`);
      if (a.regIndex === 0) return fixed([0xD8, 0xC0 | (reg << 3) | b.regIndex]);
      if (b.regIndex === 0) return fixed([0xDC, 0xC0 | (ARITH_DC_REG[mnemonic] << 3) | a.regIndex]);
      throw err(`'${mnemonic}' işlenenlerinden biri ST(0) olmalı`);
    }
    throw err(`'${mnemonic}' için geçersiz işlenen biçimi`);
  }

  // FADDP / FMULP / FSUBP / FSUBRP / FDIVP / FDIVRP
  const pMatch = /^F(ADD|MUL|SUB|SUBR|DIV|DIVR)P$/.exec(mnemonic);
  if (pMatch) {
    const base = `F${pMatch[1]}`;
    const field = ARITH_DC_REG[base];
    let i = 1;
    if (ops.length === 2 && isSt(a) && isSt(b) && b.regIndex === 0) i = a.regIndex;
    else if (ops.length === 1 && isSt(a)) i = a.regIndex;
    else if (ops.length !== 0) throw err(`'${mnemonic}' biçimi: ${mnemonic} ST(i), ST`);
    return fixed([0xDE, 0xC0 | (field << 3) | i]);
  }

  // Tamsayı aritmetiği: FIADD … FIDIVR m16/m32
  const iMatch = /^FI(ADD|MUL|COM|COMP|SUB|SUBR|DIV|DIVR)$/.exec(mnemonic);
  if (iMatch) {
    if (ops.length !== 1 || !isMem(a)) throw err(`'${mnemonic}' bir tamsayı bellek işleneni alır`);
    const s = memSizeOf(a, mnemonic, ['WORD', 'DWORD'], ln);
    return withMem([], s === 'WORD' ? 0xDE : 0xDA, ARITH[`F${iMatch[1]}`], a, h);
  }

  switch (mnemonic) {
    case 'FLD':
      if (ops.length === 1 && isSt(a)) return fixed([0xD9, 0xC0 | a.regIndex]);
      if (ops.length === 1 && isMem(a)) {
        const s = memSizeOf(a, mnemonic, ['DWORD', 'QWORD', 'TBYTE'], ln);
        if (s === 'DWORD') return withMem([], 0xD9, 0, a, h);
        if (s === 'QWORD') return withMem([], 0xDD, 0, a, h);
        return withMem([], 0xDB, 5, a, h);
      }
      break;
    case 'FST':
      if (ops.length === 1 && isSt(a)) return fixed([0xDD, 0xD0 | a.regIndex]);
      if (ops.length === 1 && isMem(a)) {
        const s = memSizeOf(a, mnemonic, ['DWORD', 'QWORD'], ln);
        return withMem([], s === 'DWORD' ? 0xD9 : 0xDD, 2, a, h);
      }
      break;
    case 'FSTP':
      if (ops.length === 1 && isSt(a)) return fixed([0xDD, 0xD8 | a.regIndex]);
      if (ops.length === 1 && isMem(a)) {
        const s = memSizeOf(a, mnemonic, ['DWORD', 'QWORD', 'TBYTE'], ln);
        if (s === 'DWORD') return withMem([], 0xD9, 3, a, h);
        if (s === 'QWORD') return withMem([], 0xDD, 3, a, h);
        return withMem([], 0xDB, 7, a, h);
      }
      break;
    case 'FILD':
      if (ops.length === 1 && isMem(a)) {
        const s = memSizeOf(a, mnemonic, ['WORD', 'DWORD', 'QWORD'], ln);
        if (s === 'WORD') return withMem([], 0xDF, 0, a, h);
        if (s === 'DWORD') return withMem([], 0xDB, 0, a, h);
        return withMem([], 0xDF, 5, a, h);
      }
      break;
    case 'FIST':
      if (ops.length === 1 && isMem(a)) {
        const s = memSizeOf(a, mnemonic, ['WORD', 'DWORD'], ln);
        return withMem([], s === 'WORD' ? 0xDF : 0xDB, 2, a, h);
      }
      break;
    case 'FISTP':
      if (ops.length === 1 && isMem(a)) {
        const s = memSizeOf(a, mnemonic, ['WORD', 'DWORD', 'QWORD'], ln);
        if (s === 'WORD') return withMem([], 0xDF, 3, a, h);
        if (s === 'DWORD') return withMem([], 0xDB, 3, a, h);
        return withMem([], 0xDF, 7, a, h);
      }
      break;
    case 'FISTTP':
      if (ops.length === 1 && isMem(a)) {
        const s = memSizeOf(a, mnemonic, ['WORD', 'DWORD', 'QWORD'], ln);
        if (s === 'WORD') return withMem([], 0xDF, 1, a, h);
        if (s === 'DWORD') return withMem([], 0xDB, 1, a, h);
        return withMem([], 0xDD, 1, a, h);
      }
      break;
    case 'FBLD':
    case 'FBSTP':
      if (ops.length === 1 && isMem(a)) {
        if (a.size && a.size !== 'TBYTE') throw err(`'${mnemonic}' 10 baytlık (TBYTE) paketli BCD işleneni alır`);
        return withMem([], 0xDF, mnemonic === 'FBLD' ? 4 : 6, a, h);
      }
      break;
    case 'FXCH':
      if (ops.length === 0) return fixed([0xD9, 0xC9]);
      if (ops.length === 1 && isSt(a)) return fixed([0xD9, 0xC8 | a.regIndex]);
      if (ops.length === 2 && isSt(a) && isSt(b)) {
        const i = a.regIndex === 0 ? b.regIndex : b.regIndex === 0 ? a.regIndex : -1;
        if (i < 0) throw err("FXCH işlenenlerinden biri ST(0) olmalı");
        return fixed([0xD9, 0xC8 | i]);
      }
      break;
    case 'FFREE':
      if (ops.length === 1 && isSt(a)) return fixed([0xDD, 0xC0 | a.regIndex]);
      break;
    case 'FFREEP':
      if (ops.length === 1 && isSt(a)) return fixed([0xDF, 0xC0 | a.regIndex]);
      break;
    case 'FUCOM':
    case 'FUCOMP': {
      const base = mnemonic === 'FUCOM' ? 0xE0 : 0xE8;
      if (ops.length === 0) return fixed([0xDD, base | 1]);
      if (ops.length === 1 && isSt(a)) return fixed([0xDD, base | a.regIndex]);
      break;
    }
    case 'FCOMI':
    case 'FCOMIP':
    case 'FUCOMI':
    case 'FUCOMIP': {
      const map: Record<string, [number, number]> = {
        FCOMI: [0xDB, 0xF0], FCOMIP: [0xDF, 0xF0], FUCOMI: [0xDB, 0xE8], FUCOMIP: [0xDF, 0xE8],
      };
      const [op, base] = map[mnemonic];
      let i = 1;
      if (ops.length === 2 && isSt(a) && isSt(b) && a.regIndex === 0) i = b.regIndex;
      else if (ops.length === 1 && isSt(a)) i = a.regIndex;
      else if (ops.length !== 0) throw err(`'${mnemonic}' biçimi: ${mnemonic} ST, ST(i)`);
      return fixed([op, base | i]);
    }
    case 'FLDCW':
    case 'FSTCW':
    case 'FNSTCW':
      if (ops.length === 1 && isMem(a)) {
        if (a.size && a.size !== 'WORD') throw err(`'${mnemonic}' 16-bit (WORD) bellek işleneni alır`);
        return withMem(mnemonic === 'FSTCW' ? [0x9B] : [], 0xD9, mnemonic === 'FLDCW' ? 5 : 7, a, h);
      }
      break;
    case 'FSTSW':
    case 'FNSTSW': {
      const pre = mnemonic === 'FSTSW' ? [0x9B] : [];
      if (ops.length === 1 && a.kind === 'REGISTER' && a.name === 'AX') return fixed([...pre, 0xDF, 0xE0]);
      if (ops.length === 1 && isMem(a)) return withMem(pre, 0xDD, 7, a, h);
      break;
    }
    case 'FLDENV':
    case 'FSTENV':
    case 'FNSTENV':
      if (ops.length === 1 && isMem(a)) return withMem(mnemonic === 'FSTENV' ? [0x9B] : [], 0xD9, mnemonic === 'FLDENV' ? 4 : 6, a, h);
      break;
    case 'FSAVE':
    case 'FNSAVE':
    case 'FRSTOR':
      if (ops.length === 1 && isMem(a)) return withMem(mnemonic === 'FSAVE' ? [0x9B] : [], 0xDD, mnemonic === 'FRSTOR' ? 4 : 6, a, h);
      break;
  }

  if (FCMOV[mnemonic]) {
    const [op, base] = FCMOV[mnemonic];
    let i = -1;
    if (ops.length === 2 && isSt(a) && isSt(b) && a.regIndex === 0) i = b.regIndex;
    else if (ops.length === 1 && isSt(a)) i = a.regIndex;
    if (i < 0) throw err(`'${mnemonic}' biçimi: ${mnemonic} ST, ST(i)`);
    return fixed([op, base | i]);
  }

  if (FPU_MNEMONICS.includes(mnemonic)) throw err(`'${mnemonic}' için geçersiz işlenen biçimi`);
  return null;
}
