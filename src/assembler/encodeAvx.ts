import type { Operand, RegisterOperand, MemoryOperand, ImmediateOperand } from './operands.js';
import type { RawEncodeResult, RexNeed } from './encoder.js';

export interface AvxEncodeHelpers {
  modrm(regField: number, mem: MemoryOperand): {
    bytes: number[];
    rex: RexNeed;
    ripFixup?: { offsetInBody: number; targetAddr: number };
    addrBits?: 16 | 32 | 64;
  };
  resolveImm(op: ImmediateOperand): number;
  lineNum: number;
}

const isVec = (op: Operand | undefined): op is RegisterOperand =>
  op?.kind === 'REGISTER' && (op.regClass === 'xmm' || op.regClass === 'ymm');
const isGpr = (op: Operand | undefined): op is RegisterOperand =>
  op?.kind === 'REGISTER' && !op.regClass;
const isMem = (op: Operand | undefined): op is MemoryOperand => op?.kind === 'MEMORY';
const isImm = (op: Operand | undefined): op is ImmediateOperand => op?.kind === 'IMMEDIATE';

function buildVex(
  mmmmm: number, pp: number, L: boolean, W: boolean,
  vvvv: number, R: boolean, X: boolean, B: boolean,
): number[] {
  const r = R ? 0 : 1;
  const x = X ? 0 : 1;
  const b = B ? 0 : 1;
  const v = (~vvvv) & 0x0F;
  const l = L ? 1 : 0;
  if (mmmmm === 1 && !X && !B && !W) {
    return [0xC5, (r << 7) | (v << 3) | (l << 2) | (pp & 3)];
  }
  return [
    0xC4,
    (r << 7) | (x << 6) | (b << 5) | (mmmmm & 0x1F),
    ((W ? 1 : 0) << 7) | (v << 3) | (l << 2) | (pp & 3),
  ];
}

// AVX 3-operand (dst, src1, src2/m): [mmmmm, pp, opcode, scalar?]
const AVX_3OP: Record<string, [number, number, number, boolean?]> = {
  VADDPS: [1, 0, 0x58], VADDPD: [1, 1, 0x58], VADDSS: [1, 2, 0x58, true], VADDSD: [1, 3, 0x58, true],
  VSUBPS: [1, 0, 0x5C], VSUBPD: [1, 1, 0x5C], VSUBSS: [1, 2, 0x5C, true], VSUBSD: [1, 3, 0x5C, true],
  VMULPS: [1, 0, 0x59], VMULPD: [1, 1, 0x59], VMULSS: [1, 2, 0x59, true], VMULSD: [1, 3, 0x59, true],
  VDIVPS: [1, 0, 0x5E], VDIVPD: [1, 1, 0x5E], VDIVSS: [1, 2, 0x5E, true], VDIVSD: [1, 3, 0x5E, true],
  VMINPS: [1, 0, 0x5D], VMINPD: [1, 1, 0x5D], VMAXPS: [1, 0, 0x5F], VMAXPD: [1, 1, 0x5F],
  VANDPS: [1, 0, 0x54], VANDPD: [1, 1, 0x54], VORPS: [1, 0, 0x56], VORPD: [1, 1, 0x56],
  VXORPS: [1, 0, 0x57], VXORPD: [1, 1, 0x57],
  VPADDB: [1, 1, 0xFC], VPADDW: [1, 1, 0xFD], VPADDD: [1, 1, 0xFE], VPADDQ: [1, 1, 0xD4],
  VPSUBB: [1, 1, 0xF8], VPSUBW: [1, 1, 0xF9], VPSUBD: [1, 1, 0xFA], VPSUBQ: [1, 1, 0xFB],
  VPMULLD: [2, 1, 0x40], VPAND: [1, 1, 0xDB], VPOR: [1, 1, 0xEB], VPXOR: [1, 1, 0xEF],
};

// FMA 3-operand: [opcode, W(double), scalar?]
const FMA_3OP: Record<string, [number, boolean, boolean?]> = {
  VFMADD132PS: [0x98, false], VFMADD132PD: [0x98, true],
  VFMADD213PS: [0xA8, false], VFMADD213PD: [0xA8, true],
  VFMADD231PS: [0xB8, false], VFMADD231PD: [0xB8, true],
  VFMADD213SS: [0xA9, false, true], VFMADD213SD: [0xA9, true, true],
};

// AVX 2-operand: [mmmmm, pp, opcodeLoad, opcodeStore?]
const AVX_2OP: Record<string, [number, number, number, number?]> = {
  VMOVAPS: [1, 0, 0x28, 0x29], VMOVUPS: [1, 0, 0x10, 0x11],
  VMOVAPD: [1, 1, 0x28, 0x29], VMOVUPD: [1, 1, 0x10, 0x11],
  VMOVDQA: [1, 1, 0x6F, 0x7F], VMOVDQU: [1, 2, 0x6F, 0x7F],
  VSQRTPS: [1, 0, 0x51], VSQRTPD: [1, 1, 0x51],
  VBROADCASTSS: [2, 1, 0x18], VBROADCASTSD: [2, 1, 0x19],
  VPBROADCASTB: [2, 1, 0x78], VPBROADCASTW: [2, 1, 0x79],
  VPBROADCASTD: [2, 1, 0x58], VPBROADCASTQ: [2, 1, 0x59],
  VCVTPH2PS: [2, 1, 0x13],
};

const BMI_SHIFT: Record<string, number> = { SARX: 2, SHLX: 1, SHRX: 3 }; // pp

export const AVX_AND_MISC_MNEMONICS: string[] = [
  'VZEROUPPER', 'VZEROALL',
  ...Object.keys(AVX_3OP), ...Object.keys(FMA_3OP), ...Object.keys(AVX_2OP),
  'VSHUFPS', 'VPSHUFD', 'VCVTPS2PH',
  'ANDN', 'BEXTR', 'BLSI', 'BLSMSK', 'BLSR', 'MULX', 'RORX', 'SARX', 'SHLX', 'SHRX',
  'POPCNT', 'LZCNT', 'TZCNT', 'MOVBE', 'ADCX', 'ADOX',
  'RDRAND', 'RDSEED', 'SYSENTER', 'SYSEXIT', 'RDPMC', 'XGETBV', 'SWAPGS',
  'PREFETCHW', 'PREFETCHT0', 'CLFLUSH', 'CLFLUSHOPT',
];

const MNEMONIC_SET = new Set(AVX_AND_MISC_MNEMONICS);
export function isAvxOrMiscMnemonic(m: string): boolean {
  return MNEMONIC_SET.has(m.toUpperCase());
}

function encodeModrmWithVex(
  mmmmm: number, pp: number, L: boolean, W: boolean, vvvv: number,
  regIdx: number, rmOp: Operand, opcode: number, h: AvxEncodeHelpers, extraImm?: number,
): RawEncodeResult {
  if (rmOp.kind === 'REGISTER') {
    const rmIdx = rmOp.regIndex;
    const vexBytes = buildVex(mmmmm, pp, L, W, vvvv, regIdx >= 8, false, rmIdx >= 8);
    const modrmByte = 0xC0 | ((regIdx & 7) << 3) | (rmIdx & 7);
    return { vexBytes, opcodeBytes: [opcode], bodyBytes: extraImm !== undefined ? [modrmByte, extraImm & 0xFF] : [modrmByte] };
  }
  const m = h.modrm(regIdx, rmOp as MemoryOperand);
  const vexBytes = buildVex(mmmmm, pp, L, W, vvvv, !!m.rex.R, !!m.rex.X, !!m.rex.B);
  const body = extraImm !== undefined ? [...m.bytes, extraImm & 0xFF] : m.bytes;
  return { vexBytes, opcodeBytes: [opcode], bodyBytes: body, ripFixup: m.ripFixup, addrBits: m.addrBits };
}

export function encodeAvxOrMisc(mnemonic: string, ops: Operand[], h: AvxEncodeHelpers): RawEncodeResult | null {
  const mn = mnemonic.toUpperCase();
  if (!MNEMONIC_SET.has(mn)) return null;
  const err = (msg: string) => new Error(`${msg}, satır: ${h.lineNum}`);
  const [a, b, c] = ops;

  // İşlenensiz sistem komutları
  if (mn === 'SYSENTER') return { opcodeBytes: [0x0F, 0x34], bodyBytes: [] };
  if (mn === 'SYSEXIT')  return { opcodeBytes: [0x0F, 0x35], bodyBytes: [] };
  if (mn === 'RDPMC')    return { opcodeBytes: [0x0F, 0x33], bodyBytes: [] };
  if (mn === 'XGETBV')   return { opcodeBytes: [0x0F, 0x01, 0xD0], bodyBytes: [] };
  if (mn === 'SWAPGS')   return { opcodeBytes: [0x0F, 0x01, 0xF8], bodyBytes: [] };
  if (mn === 'VZEROUPPER') return { vexBytes: [0xC5, 0xF8], opcodeBytes: [0x77], bodyBytes: [] };
  if (mn === 'VZEROALL')   return { vexBytes: [0xC5, 0xFC], opcodeBytes: [0x77], bodyBytes: [] };

  // RDRAND / RDSEED / CLFLUSH* / PREFETCH*
  if (mn === 'RDRAND' || mn === 'RDSEED') {
    if (ops.length !== 1 || !isGpr(a)) throw err(`'${mn}' tek GPR yazmaç alır`);
    const ext = mn === 'RDRAND' ? 6 : 7;
    return {
      opcodeBytes: [0x0F, 0xC7],
      bodyBytes: [0xC0 | (ext << 3) | (a.regIndex & 7)],
      rex: { W: a.size === 'QWORD', B: a.regIndex >= 8 },
    };
  }
  if (mn === 'CLFLUSH' || mn === 'CLFLUSHOPT') {
    if (ops.length !== 1 || !isMem(a)) throw err(`'${mn}' bellek işleneni alır`);
    const m = h.modrm(7, a);
    return { mandatoryPrefix: mn === 'CLFLUSHOPT' ? 0x66 : undefined, opcodeBytes: [0x0F, 0xAE], bodyBytes: m.bytes, rex: m.rex, ripFixup: m.ripFixup, addrBits: m.addrBits };
  }
  if (mn === 'PREFETCHW' || mn === 'PREFETCHT0') {
    if (ops.length !== 1 || !isMem(a)) throw err(`'${mn}' bellek işleneni alır`);
    const m = h.modrm(mn === 'PREFETCHW' ? 1 : 1, a);
    return { opcodeBytes: [0x0F, mn === 'PREFETCHW' ? 0x0D : 0x18], bodyBytes: m.bytes, rex: m.rex, ripFixup: m.ripFixup, addrBits: m.addrBits };
  }

  // POPCNT / LZCNT / TZCNT / MOVBE / ADCX / ADOX
  if (mn === 'POPCNT' || mn === 'LZCNT' || mn === 'TZCNT') {
    if (ops.length !== 2 || !isGpr(a) || (!isGpr(b) && !isMem(b))) throw err(`'${mn}' biçimi: ${mn} r, r/m`);
    const opc = mn === 'POPCNT' ? 0xB8 : mn === 'TZCNT' ? 0xBC : 0xBD;
    const is64 = a.size === 'QWORD';
    if (isGpr(b)) {
      return { mandatoryPrefix: 0xF3, opcodeBytes: [0x0F, opc], bodyBytes: [0xC0 | ((a.regIndex & 7) << 3) | (b.regIndex & 7)], rex: { W: is64, R: a.regIndex >= 8, B: b.regIndex >= 8 } };
    }
    const m = h.modrm(a.regIndex, b);
    if (is64) m.rex.W = true;
    return { mandatoryPrefix: 0xF3, opcodeBytes: [0x0F, opc], bodyBytes: m.bytes, rex: m.rex, ripFixup: m.ripFixup, addrBits: m.addrBits };
  }
  if (mn === 'MOVBE') {
    if (ops.length !== 2) throw err('MOVBE 2 işlenen alır');
    if (isGpr(a) && isMem(b)) {
      const m = h.modrm(a.regIndex, b);
      if (a.size === 'QWORD') m.rex.W = true;
      return { opcodeBytes: [0x0F, 0x38, 0xF0], bodyBytes: m.bytes, rex: m.rex, ripFixup: m.ripFixup, addrBits: m.addrBits };
    }
    if (isMem(a) && isGpr(b)) {
      const m = h.modrm(b.regIndex, a);
      if (b.size === 'QWORD') m.rex.W = true;
      return { opcodeBytes: [0x0F, 0x38, 0xF1], bodyBytes: m.bytes, rex: m.rex, ripFixup: m.ripFixup, addrBits: m.addrBits };
    }
    throw err('MOVBE bir GPR ve bir bellek işleneni alır');
  }
  if (mn === 'ADCX' || mn === 'ADOX') {
    if (ops.length !== 2 || !isGpr(a) || (!isGpr(b) && !isMem(b))) throw err(`'${mn}' biçimi: ${mn} r, r/m`);
    const pref = mn === 'ADCX' ? 0x66 : 0xF3;
    const is64 = a.size === 'QWORD';
    if (isGpr(b)) {
      return { mandatoryPrefix: pref, opcodeBytes: [0x0F, 0x38, 0xF6], bodyBytes: [0xC0 | ((a.regIndex & 7) << 3) | (b.regIndex & 7)], rex: { W: is64, R: a.regIndex >= 8, B: b.regIndex >= 8 } };
    }
    const m = h.modrm(a.regIndex, b);
    if (is64) m.rex.W = true;
    return { mandatoryPrefix: pref, opcodeBytes: [0x0F, 0x38, 0xF6], bodyBytes: m.bytes, rex: m.rex, ripFixup: m.ripFixup, addrBits: m.addrBits };
  }

  // BMI1 / BMI2
  if (mn === 'ANDN' || mn === 'BEXTR' || mn === 'MULX') {
    if (ops.length !== 3 || !isGpr(a) || !isGpr(b) || (!isGpr(c) && !isMem(c))) throw err(`'${mn}' biçimi: ${mn} r1, r2, r/m`);
    const W = a.size === 'QWORD';
    const pp = mn === 'MULX' ? 3 : 0;
    const opc = mn === 'ANDN' ? 0xF2 : mn === 'BEXTR' ? 0xF7 : 0xF6;
    const vvvv = mn === 'MULX' ? b.regIndex : b.regIndex;
    // BEXTR: r/m, r2 -> reg=a, vvvv=c? No, Intel SDM: ANDN r1, r2, r/m -> reg=r1, vvvv=r2, rm=r/m; BEXTR r1, r/m, r2 -> handled same here if r1, r2, r/m; MULX r1, r2, r/m -> reg=r1, vvvv=r2, rm=r/m
    return encodeModrmWithVex(2, pp, false, W, vvvv, a.regIndex, c, opc, h);
  }
  if (mn === 'BLSI' || mn === 'BLSMSK' || mn === 'BLSR') {
    if (ops.length !== 2 || !isGpr(a) || (!isGpr(b) && !isMem(b))) throw err(`'${mn}' biçimi: ${mn} r, r/m`);
    const ext = mn === 'BLSR' ? 1 : mn === 'BLSMSK' ? 2 : 3;
    return encodeModrmWithVex(2, 0, false, a.size === 'QWORD', a.regIndex, ext, b, 0xF3, h);
  }
  if (mn in BMI_SHIFT) {
    if (ops.length !== 3 || !isGpr(a) || (!isGpr(b) && !isMem(b)) || !isGpr(c)) throw err(`'${mn}' biçimi: ${mn} r1, r/m, r2`);
    return encodeModrmWithVex(2, BMI_SHIFT[mn], false, a.size === 'QWORD', c.regIndex, a.regIndex, b, 0xF7, h);
  }
  if (mn === 'RORX') {
    if (ops.length !== 3 || !isGpr(a) || (!isGpr(b) && !isMem(b)) || !isImm(c)) throw err('RORX biçimi: RORX r, r/m, imm8');
    return encodeModrmWithVex(3, 3, false, a.size === 'QWORD', 0, a.regIndex, b, 0xF0, h, h.resolveImm(c));
  }

  // AVX 3-operand / FMA
  if (mn in AVX_3OP || mn in FMA_3OP) {
    if (ops.length !== 3 || !isVec(a) || !isVec(b) || (!isVec(c) && !isMem(c))) throw err(`'${mn}' 3 vektör işleneni alır`);
    const L = a.regClass === 'ymm';
    if (mn in AVX_3OP) {
      const [mmmmm, pp, opc] = AVX_3OP[mn];
      return encodeModrmWithVex(mmmmm, pp, L, false, b.regIndex, a.regIndex, c, opc, h);
    }
    const [opc, W] = FMA_3OP[mn];
    return encodeModrmWithVex(2, 1, L, W, b.regIndex, a.regIndex, c, opc, h);
  }
  if (mn === 'VSHUFPS' || mn === 'VPSHUFD') {
    if (mn === 'VSHUFPS' && ops.length === 4 && isVec(a) && isVec(b) && (isVec(c) || isMem(c)) && isImm(ops[3])) {
      return encodeModrmWithVex(1, 0, a.regClass === 'ymm', false, b.regIndex, a.regIndex, c, 0xC6, h, h.resolveImm(ops[3]));
    }
    if (mn === 'VPSHUFD' && ops.length === 3 && isVec(a) && (isVec(b) || isMem(b)) && isImm(c)) {
      return encodeModrmWithVex(1, 1, a.regClass === 'ymm', false, 0, a.regIndex, b, 0x70, h, h.resolveImm(c));
    }
    throw err(`'${mn}' için geçersiz işlenenler`);
  }
  if (mn === 'VCVTPS2PH') {
    if (ops.length !== 3 || (!isVec(a) && !isMem(a)) || !isVec(b) || !isImm(c)) throw err('VCVTPS2PH biçimi: xmm/m, xmm/ymm, imm8');
    return encodeModrmWithVex(3, 1, b.regClass === 'ymm', false, 0, b.regIndex, a, 0x1D, h, h.resolveImm(c));
  }

  // AVX 2-operand
  if (mn in AVX_2OP) {
    if (ops.length !== 2) throw err(`'${mn}' 2 işlenen alır`);
    const [mmmmm, pp, opcLoad, opcStore] = AVX_2OP[mn];
    if (isVec(a) && (isVec(b) || isMem(b))) {
      return encodeModrmWithVex(mmmmm, pp, a.regClass === 'ymm', false, 0, a.regIndex, b, opcLoad, h);
    }
    if (opcStore !== undefined && isMem(a) && isVec(b)) {
      return encodeModrmWithVex(mmmmm, pp, b.regClass === 'ymm', false, 0, b.regIndex, a, opcStore, h);
    }
    throw err(`'${mn}' için geçersiz işlenenler`);
  }

  return null;
}
