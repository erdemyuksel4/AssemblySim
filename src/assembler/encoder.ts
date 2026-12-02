import { ParsedInstruction } from './parser.js';
import {
  Operand,
  OperandSize,
  RegisterOperand,
  ImmediateOperand,
  MemoryOperand,
  OperandParser,
  SegRegName,
} from './operands.js';
import {
  type CpuArch,
  getCpuSpec,
  isCpuAtLeast,
  checkInstructionSupport,
  checkRegisterSupport,
} from '../cpu/isaSpec.js';
import { encodeFpu } from './encodeFpu.js';
import { encodeSimd, isSimdMnemonic } from './encodeSimd.js';
import { encodeAvxOrMisc, isAvxOrMiscMnemonic } from './encodeAvx.js';
import { isFpuMnemonic } from './operands.js';

export interface EncodeContext {
  currentAddr: number;
  symbols: Map<string, number>;
  isPass2: boolean;
  cpu?: CpuArch;
}

export interface EncodedInstruction {
  bytes: number[];
  length: number;
}

export interface RexNeed {
  W?: boolean;
  R?: boolean;
  X?: boolean;
  B?: boolean;
  force?: boolean; // e.g. SPL, BPL, SIL, DIL require bare 0x40 REX
}

export interface RawEncodeResult {
  /** Tüm öneklerden önce yazılan ayrı komut baytları (ör. FSTSW'deki 9B WAIT) */
  leadingBytes?: number[];
  /** SSE zorunlu öneki (66/F2/F3): diğer öneklerden sonra, REX'ten hemen önce */
  mandatoryPrefix?: number;
  /** VEX öneki (AVX): REX ve zorunlu önekin yerine geçer */
  vexBytes?: number[];
  opcodeBytes: number[];
  bodyBytes: number[];
  opBits?: 8 | 16 | 32 | 64;
  isStackOrBranchOp?: boolean; // default 64-bit in x86_64 without REX.W
  addrBits?: 16 | 32 | 64;
  rex?: RexNeed;
  ripFixup?: {
    offsetInBody: number;
    targetAddr: number;
  };
  usedHighByteReg?: string;
}

const SEG_PREFIX_BYTES: Record<SegRegName, number> = {
  ES: 0x26,
  CS: 0x2E,
  SS: 0x36,
  DS: 0x3E,
  FS: 0x64,
  GS: 0x65,
};

const CONDITION_CODE_MAP: Record<string, number> = {
  O: 0x0,
  NO: 0x1,
  B: 0x2, NAE: 0x2, C: 0x2,
  NB: 0x3, AE: 0x3, NC: 0x3,
  E: 0x4, Z: 0x4,
  NE: 0x5, NZ: 0x5,
  BE: 0x6, NA: 0x6,
  NBE: 0x7, A: 0x7,
  S: 0x8,
  NS: 0x9,
  P: 0xA, PE: 0xA,
  NP: 0xB, PO: 0xB,
  L: 0xC, NGE: 0xC,
  NL: 0xD, GE: 0xD,
  LE: 0xE, NG: 0xE,
  NLE: 0xF, G: 0xF,
};

function sizeToBits(size: OperandSize): 8 | 16 | 32 | 64 {
  switch (size) {
    case 'BYTE': return 8;
    case 'WORD': return 16;
    case 'DWORD': return 32;
    case 'QWORD': return 64;
    case 'FWORD': return 32;
    default: return 64; // TBYTE/XMMWORD/YMMWORD: FPU/SIMD kodlayıcıları kendi boyutunu kullanır
  }
}

function emitLe16(v: number | bigint): number[] {
  const n = Number(BigInt(v) & 0xFFFFn);
  return [n & 0xFF, (n >> 8) & 0xFF];
}

function emitLe32(v: number | bigint): number[] {
  const n = BigInt(v) & 0xFFFFFFFFn;
  return [
    Number(n & 0xFFn),
    Number((n >> 8n) & 0xFFn),
    Number((n >> 16n) & 0xFFn),
    Number((n >> 24n) & 0xFFn),
  ];
}

function emitLe64(v: bigint): number[] {
  const n = BigInt.asUintN(64, v);
  const out: number[] = [];
  for (let i = 0; i < 8; i++) {
    out.push(Number((n >> BigInt(i * 8)) & 0xFFn));
  }
  return out;
}

export class Encoder {
  static encode(
    inst: ParsedInstruction,
    ctx: EncodeContext,
    lineNum: number
  ): EncodedInstruction {
    const cpu: CpuArch = ctx.cpu ?? '8086';

    // 1. Validate instruction & prefix support for active CPU generation
    if (inst.prefixes) {
      for (const p of inst.prefixes) {
        const pc = checkInstructionSupport(p, cpu);
        if (!pc.ok && pc.error) throw new Error(pc.error);
      }
    }
    const ic = checkInstructionSupport(inst.mnemonic, cpu);
    if (!ic.ok && ic.error) {
      throw new Error(ic.error);
    }

    // 2. Validate operands against active CPU generation
    this.validateOperandsForCpu(inst.operands, cpu, inst.mnemonic);

    // 3. Encode instruction core
    const raw = this.encodeInstruction(inst, ctx, cpu, lineNum);
    const spec = getCpuSpec(cpu);
    const prefixes: number[] = [];

    // Legacy prefixes: LOCK / REP / REPE / REPNE
    if (inst.prefixBytes && inst.prefixBytes.length > 0) {
      prefixes.push(...inst.prefixBytes);
    }

    // Segment override prefix from memory operands
    let memAddrSize: 16 | 32 | 64 | undefined = raw.addrBits;
    for (const op of inst.operands) {
      if (op.kind === 'MEMORY') {
        if (op.segmentOverride) {
          prefixes.push(SEG_PREFIX_BYTES[op.segmentOverride]);
        }
        if (!memAddrSize && op.addrSize) {
          memAddrSize = op.addrSize;
        }
        break;
      }
    }

    // 0x67 Address-size override prefix
    if (memAddrSize) {
      if (cpu === 'x86_64' && memAddrSize === 32) {
        prefixes.push(0x67);
      } else if (spec.wordBits === 32 && memAddrSize === 16) {
        prefixes.push(0x67);
      }
    }

    // 0x66 Operand-size override & REX.W computation
    const rex: RexNeed = { ...(raw.rex || {}) };
    if (raw.opBits === 16 && spec.wordBits >= 32) {
      prefixes.push(0x66);
    } else if (raw.opBits === 64 && cpu === 'x86_64' && !raw.isStackOrBranchOp) {
      rex.W = true;
    }

    // SSE zorunlu öneki: REX'ten hemen önce
    if (raw.mandatoryPrefix !== undefined && !raw.vexBytes) {
      prefixes.push(raw.mandatoryPrefix);
    }

    // VEX öneki REX'in yerine geçer (REX bitleri VEX içine kodlanmıştır)
    if (raw.vexBytes) {
      prefixes.push(...raw.vexBytes);
    } else
    // Emit REX prefix (0x40..0x4F) in x86_64 when required, right before opcode
    if (cpu === 'x86_64') {
      const needRex = Boolean(rex.W || rex.R || rex.X || rex.B || rex.force);
      if (needRex) {
        if (raw.usedHighByteReg) {
          throw new Error(`'${raw.usedHighByteReg}' yüksek bayt yazmacı REX öneki gerektiren 64-bit komutlarda kullanılamaz! (Bunun yerine SPL/BPL/SIL/DIL veya R8B..R15B kullanın), satır: ${lineNum}`);
        }
        const rexByte =
          0x40 |
          (rex.W ? 0x08 : 0) |
          (rex.R ? 0x04 : 0) |
          (rex.X ? 0x02 : 0) |
          (rex.B ? 0x01 : 0);
        prefixes.push(rexByte);
      }
    }

    if (raw.leadingBytes && raw.leadingBytes.length) {
      prefixes.unshift(...raw.leadingBytes);
    }

    const body = [...raw.bodyBytes];
    const totalLength = prefixes.length + raw.opcodeBytes.length + body.length;

    // Patch RIP-relative disp32 now that exact total instruction byte length is known!
    if (raw.ripFixup) {
      const nextRip = ctx.currentAddr + totalLength;
      const disp32 = raw.ripFixup.targetAddr - nextRip;
      const dispBytes = emitLe32(disp32);
      const off = raw.ripFixup.offsetInBody;
      body[off] = dispBytes[0];
      body[off + 1] = dispBytes[1];
      body[off + 2] = dispBytes[2];
      body[off + 3] = dispBytes[3];
    }

    const finalBytes = [...prefixes, ...raw.opcodeBytes, ...body];
    return {
      bytes: finalBytes,
      length: finalBytes.length,
    };
  }

  private static validateOperandsForCpu(ops: Operand[], cpu: CpuArch, mnemonic?: string): void {
    const fpu = isFpuMnemonic(mnemonic);
    for (const op of ops) {
      if (op.kind === 'REGISTER') {
        const rc = checkRegisterSupport(op.name, cpu);
        if (!rc.ok && rc.error) throw new Error(rc.error);
      } else if (op.kind === 'MEMORY') {
        if (fpu) {
          // 8087: DWORD/QWORD/TBYTE bellek işlenenleri 8086'dan itibaren geçerli
        } else if (op.size === 'DWORD' && op.isFar && (mnemonic === 'CALL' || mnemonic === 'JMP')) {
          // CALL/JMP DWORD PTR [m]: 16-bit uzak dolaylı dal (seg:off), 8086'da geçerli
        } else if (op.size === 'DWORD' || op.size === 'FWORD') {
          if (!isCpuAtLeast(cpu, '80386')) {
            throw new Error(`'${op.size} PTR' boyut belirteci en az ${getCpuSpec('80386').label} gerektirir.`);
          }
        } else if (op.size === 'QWORD') {
          if (!isCpuAtLeast(cpu, 'pentium')) {
            throw new Error(`'QWORD PTR' boyut belirteci en az ${getCpuSpec('pentium').label} gerektirir.`);
          }
        }
        if (op.isRipRelative && cpu !== 'x86_64') {
          throw new Error(`RIP-bağıl adresleme yalnızca ${getCpuSpec('x86_64').label} mimarisinde desteklenir.`);
        }
        if (op.hasScaledIndex && !isCpuAtLeast(cpu, '80386')) {
          throw new Error(`Ölçekli SIB indeksleme en az ${getCpuSpec('80386').label} gerektirir.`);
        }
        if (op.segmentOverride) {
          const sc = checkRegisterSupport(op.segmentOverride, cpu);
          if (!sc.ok && sc.error) throw new Error(sc.error);
        }
        if (op.usedRegs) {
          for (const r of op.usedRegs) {
            const rc = checkRegisterSupport(r, cpu);
            if (!rc.ok && rc.error) throw new Error(rc.error);
          }
        }
      }
    }
  }

  private static isGpr(op: Operand): op is RegisterOperand {
    return op.kind === 'REGISTER' && !op.isSegment && !op.isControl && !op.isDebug && !op.isSystem;
  }

  private static checkRegPairRex(
    regFieldOp: RegisterOperand | number,
    rmRegOp?: RegisterOperand
  ): { rex: RexNeed; highByte?: string } {
    const rex: RexNeed = {};
    let highByte: string | undefined;

    if (typeof regFieldOp !== 'number') {
      if (regFieldOp.regIndex >= 8) rex.R = true;
      if (regFieldOp.requiresRex && regFieldOp.regIndex < 8) rex.force = true;
      if (regFieldOp.isHighByte) highByte = regFieldOp.name;
    } else if (regFieldOp >= 8) {
      rex.R = true;
    }

    if (rmRegOp) {
      if (rmRegOp.regIndex >= 8) rex.B = true;
      if (rmRegOp.requiresRex && rmRegOp.regIndex < 8) rex.force = true;
      if (rmRegOp.isHighByte) highByte = rmRegOp.name;
    }

    return { rex, highByte };
  }

  private static resolveImmBig(op: ImmediateOperand, ctx: EncodeContext, lineNum: number): bigint {
    let val = op.dispBig ?? BigInt(op.disp);
    if (op.bigValue !== undefined) {
      val += op.bigValue;
    } else if (op.value !== undefined) {
      val += BigInt(op.value);
    }
    if (op.label) {
      const lblUpper = op.label.toUpperCase();
      if (ctx.symbols.has(lblUpper)) {
        val += BigInt(ctx.symbols.get(lblUpper)!);
      } else if (ctx.isPass2) {
        throw new Error(`Tanımsız etiket '${op.label}' satır: ${lineNum}`);
      }
    }
    return val;
  }

  private static resolveImm(op: ImmediateOperand, ctx: EncodeContext, lineNum: number): number {
    return Number(this.resolveImmBig(op, ctx, lineNum));
  }

  private static encodeModRM(
    regField: number | RegisterOperand,
    rmOp: RegisterOperand | MemoryOperand,
    ctx: EncodeContext,
    cpu: CpuArch,
    lineNum: number
  ): {
    bytes: number[];
    rex: RexNeed;
    ripFixup?: { offsetInBody: number; targetAddr: number };
    highByte?: string;
    addrBits?: 16 | 32 | 64;
  } {
    const regIdx = typeof regField === 'number' ? regField : regField.regIndex;
    const rex: RexNeed = {};
    let highByte: string | undefined;

    if (typeof regField !== 'number') {
      if (regField.regIndex >= 8) rex.R = true;
      if (regField.requiresRex && regField.regIndex < 8) rex.force = true;
      if (regField.isHighByte) highByte = regField.name;
    } else if (regIdx >= 8) {
      rex.R = true;
    }

    // Register-direct ModRM (mod = 11b)
    if (rmOp.kind === 'REGISTER') {
      if (rmOp.regIndex >= 8) rex.B = true;
      if (rmOp.requiresRex && rmOp.regIndex < 8) rex.force = true;
      if (rmOp.isHighByte) highByte = rmOp.name;
      const modrm = 0xC0 | ((regIdx & 7) << 3) | (rmOp.regIndex & 7);
      return { bytes: [modrm], rex, highByte };
    }

    // Memory ModRM
    const mem = rmOp;
    const spec = getCpuSpec(cpu);
    const addrBits: 16 | 32 | 64 = mem.addrSize ?? (spec.wordBits === 64 ? 64 : spec.wordBits === 32 ? 32 : 16);

    // Resolve displacement / label
    let disp = mem.disp;
    if (mem.label) {
      const lblUpper = mem.label.toUpperCase();
      if (ctx.symbols.has(lblUpper)) {
        disp += ctx.symbols.get(lblUpper)!;
      } else if (ctx.isPass2) {
        throw new Error(`Tanımsız etiket '${mem.label}' satır: ${lineNum}`);
      }
    }

    // Case 1: 64-bit RIP-relative ([RIP + label + disp] or [REL label + disp])
    if (mem.isRipRelative) {
      const modrmByte = (0 << 6) | ((regIdx & 7) << 3) | 5;
      if (mem.label) {
        return {
          bytes: [modrmByte, 0, 0, 0, 0],
          rex,
          highByte,
          addrBits: 64,
          ripFixup: {
            offsetInBody: 1,
            targetAddr: disp,
          },
        };
      }
      // Constant [RIP + disp32] without label
      return {
        bytes: [modrmByte, ...emitLe32(disp)],
        rex,
        highByte,
        addrBits: 64,
      };
    }

    // Case 2: 16-bit addressing ([BX], [BP], [SI], [DI], [disp16])
    if (addrBits === 16) {
      const modrmInfo = OperandParser.computeModRM(
        mem.baseReg,
        mem.indexReg,
        disp,
        mem.label !== undefined
      );
      const modrmByte = (modrmInfo.mod << 6) | ((regIdx & 7) << 3) | (modrmInfo.rm & 7);
      const bytes = [modrmByte];
      if (modrmInfo.dispBytes === 1) {
        bytes.push(disp & 0xFF);
      } else if (modrmInfo.dispBytes === 2) {
        bytes.push(disp & 0xFF, (disp >> 8) & 0xFF);
      }
      return { bytes, rex, highByte, addrBits: 16 };
    }

    // Case 3: 32-bit and 64-bit addressing (with SIB when required)
    const base = mem.baseRegEx;
    const index = mem.indexRegEx;
    const hasLabel = mem.label !== undefined;

    // Direct [disp32] without base or index
    if (!base && !index) {
      if (cpu === 'x86_64') {
        // In x86-64, mod=00 rm=101 is [RIP+disp32], so absolute [disp32] uses SIB (rm=4, SIB=0x25)
        const modrmByte = (0 << 6) | ((regIdx & 7) << 3) | 4;
        const sibByte = (0 << 6) | (4 << 3) | 5; // 0x25
        return {
          bytes: [modrmByte, sibByte, ...emitLe32(disp)],
          rex,
          highByte,
          addrBits,
        };
      } else {
        // In 32-bit IA-32, mod=00 rm=101 is [disp32]
        const modrmByte = (0 << 6) | ((regIdx & 7) << 3) | 5;
        return {
          bytes: [modrmByte, ...emitLe32(disp)],
          rex,
          highByte,
          addrBits,
        };
      }
    }

    // SIB with index only ([index * scale + disp32], no base register)
    if (!base && index) {
      if (index.index >= 8) rex.X = true;
      const scaleBits = index.scale === 8 ? 3 : index.scale === 4 ? 2 : index.scale === 2 ? 1 : 0;
      const modrmByte = (0 << 6) | ((regIdx & 7) << 3) | 4;
      const sibByte = (scaleBits << 6) | ((index.index & 7) << 3) | 5;
      return {
        bytes: [modrmByte, sibByte, ...emitLe32(disp)],
        rex,
        highByte,
        addrBits,
      };
    }

    // Has base register (and optional index register)
    const baseIdx = base!.index;
    if (baseIdx >= 8) rex.B = true;
    const rawBase = baseIdx & 7;
    const needsSib = Boolean(index) || rawBase === 4; // ESP / RSP / R12 / R12D always need SIB!

    let mod: number;
    let dispBytesCount: 0 | 1 | 4;

    if (hasLabel) {
      mod = 2;
      dispBytesCount = 4;
    } else if (disp === 0 && rawBase !== 5) {
      // Note: EBP / RBP / R13 / R13D (rawBase === 5) cannot use mod=00 without disp8=0!
      mod = 0;
      dispBytesCount = 0;
    } else if (disp >= -128 && disp <= 127) {
      mod = 1;
      dispBytesCount = 1;
    } else {
      mod = 2;
      dispBytesCount = 4;
    }

    const bytes: number[] = [];
    if (needsSib) {
      const modrmByte = (mod << 6) | ((regIdx & 7) << 3) | 4;
      bytes.push(modrmByte);
      let scaleBits = 0;
      let rawIndex = 4; // 4 with REX.X=0 means no index
      if (index) {
        if (index.index >= 8) rex.X = true;
        rawIndex = index.index & 7;
        scaleBits = index.scale === 8 ? 3 : index.scale === 4 ? 2 : index.scale === 2 ? 1 : 0;
      }
      const sibByte = (scaleBits << 6) | (rawIndex << 3) | rawBase;
      bytes.push(sibByte);
    } else {
      const modrmByte = (mod << 6) | ((regIdx & 7) << 3) | rawBase;
      bytes.push(modrmByte);
    }

    if (dispBytesCount === 1) {
      bytes.push(disp & 0xFF);
    } else if (dispBytesCount === 4) {
      bytes.push(...emitLe32(disp));
    }

    return { bytes, rex, highByte, addrBits };
  }

  private static encodeInstruction(
    inst: ParsedInstruction,
    ctx: EncodeContext,
    cpu: CpuArch,
    lineNum: number
  ): RawEncodeResult {
    const mnemonic = inst.mnemonic.toUpperCase();
    const ops = inst.operands;

    // x87 FPU komutları (T-8)
    if (mnemonic === 'ESC' || (isFpuMnemonic(mnemonic) && mnemonic !== 'FAR')) {
      const fpu = encodeFpu(mnemonic, ops, {
        modrm: (reg, mem) => this.encodeModRM(reg, mem, ctx, cpu, lineNum),
        resolveImm: (op) => this.resolveImm(op, ctx, lineNum),
        lineNum,
      });
      if (fpu) return fpu;
    }

    // MMX / SSE SIMD komutları (T-8)
    if (isSimdMnemonic(mnemonic)) {
      const simd = encodeSimd(mnemonic, ops, {
        modrm: (reg, mem) => this.encodeModRM(reg, mem, ctx, cpu, lineNum),
        resolveImm: (op) => this.resolveImm(op, ctx, lineNum),
        lineNum,
      });
      if (simd) return simd;
    }

    // AVX / BMI / Sistem komutları (T-8)
    if (isAvxOrMiscMnemonic(mnemonic)) {
      const avx = encodeAvxOrMisc(mnemonic, ops, {
        modrm: (reg, mem) => this.encodeModRM(reg, mem, ctx, cpu, lineNum),
        resolveImm: (op) => this.resolveImm(op, ctx, lineNum),
        lineNum,
      });
      if (avx) return avx;
    }

    // Handle Jcc (JO..JG), SETcc (SETO..SETG), CMOVcc (CMOVO..CMOVG)
    if (mnemonic.startsWith('SET') && mnemonic.slice(3) in CONDITION_CODE_MAP) {
      return this.encodeSETcc(CONDITION_CODE_MAP[mnemonic.slice(3)], ops, ctx, cpu, lineNum);
    }
    if (mnemonic.startsWith('CMOV') && mnemonic.slice(4) in CONDITION_CODE_MAP) {
      return this.encodeCMOVcc(CONDITION_CODE_MAP[mnemonic.slice(4)], ops, ctx, cpu, lineNum);
    }
    if (mnemonic.startsWith('J') && mnemonic.slice(1) in CONDITION_CODE_MAP) {
      return this.encodeJcc(0x70 + CONDITION_CODE_MAP[mnemonic.slice(1)], ops, ctx, cpu, lineNum);
    }

    switch (mnemonic) {
      // Zero-operand general & flag ops
      case 'NOP': return { opcodeBytes: [0x90], bodyBytes: [] };
      case 'HLT': return { opcodeBytes: [0xF4], bodyBytes: [] };
      case 'CLC': return { opcodeBytes: [0xF8], bodyBytes: [] };
      case 'STC': return { opcodeBytes: [0xF9], bodyBytes: [] };
      case 'CMC': return { opcodeBytes: [0xF5], bodyBytes: [] };
      case 'CLD': return { opcodeBytes: [0xFC], bodyBytes: [] };
      case 'STD': return { opcodeBytes: [0xFD], bodyBytes: [] };
      case 'CLI': return { opcodeBytes: [0xFA], bodyBytes: [] };
      case 'STI': return { opcodeBytes: [0xFB], bodyBytes: [] };
      case 'LAHF': return { opcodeBytes: [0x9F], bodyBytes: [] };
      case 'SAHF': return { opcodeBytes: [0x9E], bodyBytes: [] };
      case 'XLAT': case 'XLATB': return { opcodeBytes: [0xD7], bodyBytes: [] };
      case 'WAIT': case 'FWAIT': return { opcodeBytes: [0x9B], bodyBytes: [] };
      case 'LOCK': return { opcodeBytes: [0xF0], bodyBytes: [] };
      case 'INT3': return { opcodeBytes: [0xCC], bodyBytes: [] };
      case 'INTO': return { opcodeBytes: [0xCE], bodyBytes: [] };
      case 'LEAVE': return { opcodeBytes: [0xC9], bodyBytes: [] };

      // BCD ops (8086..Pentium)
      case 'DAA': return { opcodeBytes: [0x27], bodyBytes: [] };
      case 'DAS': return { opcodeBytes: [0x2F], bodyBytes: [] };
      case 'AAA': return { opcodeBytes: [0x37], bodyBytes: [] };
      case 'AAS': return { opcodeBytes: [0x3F], bodyBytes: [] };
      case 'AAM': {
        const base = ops.length === 1 && ops[0].kind === 'IMMEDIATE' ? (ops[0].value ?? 10) : 10;
        return { opcodeBytes: [0xD4], bodyBytes: [base & 0xFF] };
      }
      case 'AAD': {
        const base = ops.length === 1 && ops[0].kind === 'IMMEDIATE' ? (ops[0].value ?? 10) : 10;
        return { opcodeBytes: [0xD5], bodyBytes: [base & 0xFF] };
      }

      // Sign-extension accumulators (CBW/CWDE/CDQE, CWD/CDQ/CQO)
      case 'CBW': return { opcodeBytes: [0x98], bodyBytes: [], opBits: 16 };
      case 'CWDE': return { opcodeBytes: [0x98], bodyBytes: [], opBits: 32 };
      case 'CDQE': return { opcodeBytes: [0x98], bodyBytes: [], opBits: 64 };
      case 'CWD': return { opcodeBytes: [0x99], bodyBytes: [], opBits: 16 };
      case 'CDQ': return { opcodeBytes: [0x99], bodyBytes: [], opBits: 32 };
      case 'CQO': return { opcodeBytes: [0x99], bodyBytes: [], opBits: 64 };

      // Stack all / flags / iret
      case 'PUSHA': return { opcodeBytes: [0x60], bodyBytes: [], opBits: 16 };
      case 'POPA': return { opcodeBytes: [0x61], bodyBytes: [], opBits: 16 };
      case 'PUSHAD': return { opcodeBytes: [0x60], bodyBytes: [], opBits: 32 };
      case 'POPAD': return { opcodeBytes: [0x61], bodyBytes: [], opBits: 32 };

      case 'PUSHF': return { opcodeBytes: [0x9C], bodyBytes: [], opBits: 16, isStackOrBranchOp: true };
      case 'POPF': return { opcodeBytes: [0x9D], bodyBytes: [], opBits: 16, isStackOrBranchOp: true };
      case 'PUSHFD': return { opcodeBytes: [0x9C], bodyBytes: [], opBits: 32, isStackOrBranchOp: true };
      case 'POPFD': return { opcodeBytes: [0x9D], bodyBytes: [], opBits: 32, isStackOrBranchOp: true };
      case 'PUSHFQ': return { opcodeBytes: [0x9C], bodyBytes: [], opBits: 64, isStackOrBranchOp: true };
      case 'POPFQ': return { opcodeBytes: [0x9D], bodyBytes: [], opBits: 64, isStackOrBranchOp: true };

      case 'IRET': return { opcodeBytes: [0xCF], bodyBytes: [] };
      case 'IRETD': return { opcodeBytes: [0xCF], bodyBytes: [], opBits: 32, isStackOrBranchOp: true };
      case 'IRETQ': return { opcodeBytes: [0xCF], bodyBytes: [], opBits: 64, rex: { W: true } };

      // String operations (8 / 16 / 32 / 64-bit)
      case 'MOVSB': return { opcodeBytes: [0xA4], bodyBytes: [] };
      case 'MOVSW': return { opcodeBytes: [0xA5], bodyBytes: [], opBits: 16 };
      case 'MOVSD': return { opcodeBytes: [0xA5], bodyBytes: [], opBits: 32 };
      case 'MOVSQ': return { opcodeBytes: [0xA5], bodyBytes: [], opBits: 64 };

      case 'CMPSB': return { opcodeBytes: [0xA6], bodyBytes: [] };
      case 'CMPSW': return { opcodeBytes: [0xA7], bodyBytes: [], opBits: 16 };
      case 'CMPSD': return { opcodeBytes: [0xA7], bodyBytes: [], opBits: 32 };
      case 'CMPSQ': return { opcodeBytes: [0xA7], bodyBytes: [], opBits: 64 };

      case 'STOSB': return { opcodeBytes: [0xAA], bodyBytes: [] };
      case 'STOSW': return { opcodeBytes: [0xAB], bodyBytes: [], opBits: 16 };
      case 'STOSD': return { opcodeBytes: [0xAB], bodyBytes: [], opBits: 32 };
      case 'STOSQ': return { opcodeBytes: [0xAB], bodyBytes: [], opBits: 64 };

      case 'LODSB': return { opcodeBytes: [0xAC], bodyBytes: [] };
      case 'LODSW': return { opcodeBytes: [0xAD], bodyBytes: [], opBits: 16 };
      case 'LODSD': return { opcodeBytes: [0xAD], bodyBytes: [], opBits: 32 };
      case 'LODSQ': return { opcodeBytes: [0xAD], bodyBytes: [], opBits: 64 };

      case 'SCASB': return { opcodeBytes: [0xAE], bodyBytes: [] };
      case 'SCASW': return { opcodeBytes: [0xAF], bodyBytes: [], opBits: 16 };
      case 'SCASD': return { opcodeBytes: [0xAF], bodyBytes: [], opBits: 32 };
      case 'SCASQ': return { opcodeBytes: [0xAF], bodyBytes: [], opBits: 64 };

      case 'INSB': return { opcodeBytes: [0x6C], bodyBytes: [] };
      case 'INSW': return { opcodeBytes: [0x6D], bodyBytes: [], opBits: 16 };
      case 'INSD': return { opcodeBytes: [0x6D], bodyBytes: [], opBits: 32 };
      case 'OUTSB': return { opcodeBytes: [0x6E], bodyBytes: [] };
      case 'OUTSW': return { opcodeBytes: [0x6F], bodyBytes: [], opBits: 16 };
      case 'OUTSD': return { opcodeBytes: [0x6F], bodyBytes: [], opBits: 32 };

      // 0x0F zero-operand system instructions
      case 'CLTS': return { opcodeBytes: [0x0F, 0x06], bodyBytes: [] };
      case 'INVD': return { opcodeBytes: [0x0F, 0x08], bodyBytes: [] };
      case 'WBINVD': return { opcodeBytes: [0x0F, 0x09], bodyBytes: [] };
      case 'UD2': return { opcodeBytes: [0x0F, 0x0B], bodyBytes: [] };
      case 'WRMSR': return { opcodeBytes: [0x0F, 0x30], bodyBytes: [] };
      case 'RDTSC': return { opcodeBytes: [0x0F, 0x31], bodyBytes: [] };
      case 'RDMSR': return { opcodeBytes: [0x0F, 0x32], bodyBytes: [] };
      case 'CPUID': return { opcodeBytes: [0x0F, 0xA2], bodyBytes: [] };
      case 'SYSCALL': return { opcodeBytes: [0x0F, 0x05], bodyBytes: [] };
      case 'SYSRET': return { opcodeBytes: [0x0F, 0x07], bodyBytes: [], rex: { W: true } };

      // 80186 ENTER / BOUND
      case 'ENTER': return this.encodeENTER(ops, ctx, lineNum);
      case 'BOUND': return this.encodeBOUND(ops, ctx, cpu, lineNum);

      // 80286 / 80486 descriptor & protection instructions
      case 'SLDT': return this.encodeGroup0F00(0, false, ops, ctx, cpu, lineNum);
      case 'STR':  return this.encodeGroup0F00(1, false, ops, ctx, cpu, lineNum);
      case 'LLDT': return this.encodeGroup0F00(2, false, ops, ctx, cpu, lineNum);
      case 'LTR':  return this.encodeGroup0F00(3, false, ops, ctx, cpu, lineNum);
      case 'VERR': return this.encodeGroup0F00(4, false, ops, ctx, cpu, lineNum);
      case 'VERW': return this.encodeGroup0F00(5, false, ops, ctx, cpu, lineNum);

      case 'SGDT': return this.encodeGroup0F01(0, true, ops, ctx, cpu, lineNum);
      case 'SIDT': return this.encodeGroup0F01(1, true, ops, ctx, cpu, lineNum);
      case 'LGDT': return this.encodeGroup0F01(2, true, ops, ctx, cpu, lineNum);
      case 'LIDT': return this.encodeGroup0F01(3, true, ops, ctx, cpu, lineNum);
      case 'SMSW': return this.encodeGroup0F01(4, false, ops, ctx, cpu, lineNum);
      case 'LMSW': return this.encodeGroup0F01(6, false, ops, ctx, cpu, lineNum);
      case 'INVLPG': return this.encodeGroup0F01(7, true, ops, ctx, cpu, lineNum);

      case 'LAR': return this.encodeRegRMOp([0x0F, 0x02], ops, ctx, cpu, lineNum);
      case 'LSL': return this.encodeRegRMOp([0x0F, 0x03], ops, ctx, cpu, lineNum);
      case 'ARPL': return this.encodeARPL(ops, ctx, cpu, lineNum);

      // Pointer loads (LDS, LES, LFS, LGS, LSS)
      case 'LDS': return this.encodePointerLoad([0xC5], ops, ctx, cpu, lineNum);
      case 'LES': return this.encodePointerLoad([0xC4], ops, ctx, cpu, lineNum);
      case 'LSS': return this.encodePointerLoad([0x0F, 0xB2], ops, ctx, cpu, lineNum);
      case 'LFS': return this.encodePointerLoad([0x0F, 0xB4], ops, ctx, cpu, lineNum);
      case 'LGS': return this.encodePointerLoad([0x0F, 0xB5], ops, ctx, cpu, lineNum);

      // Port I/O
      case 'IN': return this.encodeIN(ops, ctx, lineNum);
      case 'OUT': return this.encodeOUT(ops, ctx, lineNum);

      // Data movement & extensions
      case 'MOV': return this.encodeMOV(ops, ctx, cpu, lineNum, false);
      case 'MOVABS': return this.encodeMOV(ops, ctx, cpu, lineNum, true);
      case 'MOVZX': return this.encodeMovExtend(false, ops, ctx, cpu, lineNum);
      case 'MOVSX': return this.encodeMovExtend(true, ops, ctx, cpu, lineNum);
      case 'MOVSXD': return this.encodeMOVSXD(ops, ctx, cpu, lineNum);
      case 'LEA': return this.encodeLEA(ops, ctx, cpu, lineNum);

      // ALU
      case 'ADD': return this.encodeALU(0, 0x00, ops, ctx, cpu, lineNum);
      case 'OR':  return this.encodeALU(1, 0x08, ops, ctx, cpu, lineNum);
      case 'ADC': return this.encodeALU(2, 0x10, ops, ctx, cpu, lineNum);
      case 'SBB': return this.encodeALU(3, 0x18, ops, ctx, cpu, lineNum);
      case 'AND': return this.encodeALU(4, 0x20, ops, ctx, cpu, lineNum);
      case 'SUB': return this.encodeALU(5, 0x28, ops, ctx, cpu, lineNum);
      case 'XOR': return this.encodeALU(6, 0x30, ops, ctx, cpu, lineNum);
      case 'CMP': return this.encodeALU(7, 0x38, ops, ctx, cpu, lineNum);

      case 'INC': return this.encodeIncDec(0, 0x40, ops, ctx, cpu, lineNum);
      case 'DEC': return this.encodeIncDec(1, 0x48, ops, ctx, cpu, lineNum);

      case 'NOT': return this.encodeUnary(2, ops, ctx, cpu, lineNum);
      case 'NEG': return this.encodeUnary(3, ops, ctx, cpu, lineNum);
      case 'MUL': return this.encodeUnary(4, ops, ctx, cpu, lineNum);
      case 'IMUL': return this.encodeIMUL(ops, ctx, cpu, lineNum);
      case 'DIV': return this.encodeUnary(6, ops, ctx, cpu, lineNum);
      case 'IDIV': return this.encodeUnary(7, ops, ctx, cpu, lineNum);

      case 'TEST': return this.encodeTEST(ops, ctx, cpu, lineNum);
      case 'XCHG': return this.encodeXCHG(ops, ctx, cpu, lineNum);

      // Shifts, Rotates, Bit Ops
      case 'ROL': return this.encodeShift(0, ops, ctx, cpu, lineNum);
      case 'ROR': return this.encodeShift(1, ops, ctx, cpu, lineNum);
      case 'RCL': return this.encodeShift(2, ops, ctx, cpu, lineNum);
      case 'RCR': return this.encodeShift(3, ops, ctx, cpu, lineNum);
      case 'SHL': case 'SAL': return this.encodeShift(4, ops, ctx, cpu, lineNum);
      case 'SHR': return this.encodeShift(5, ops, ctx, cpu, lineNum);
      case 'SAR': return this.encodeShift(7, ops, ctx, cpu, lineNum);

      case 'SHLD': return this.encodeDoubleShift(0xA4, ops, ctx, cpu, lineNum);
      case 'SHRD': return this.encodeDoubleShift(0xAC, ops, ctx, cpu, lineNum);

      case 'BT':  return this.encodeBitTest(0xA3, 4, ops, ctx, cpu, lineNum);
      case 'BTS': return this.encodeBitTest(0xAB, 5, ops, ctx, cpu, lineNum);
      case 'BTR': return this.encodeBitTest(0xB3, 6, ops, ctx, cpu, lineNum);
      case 'BTC': return this.encodeBitTest(0xBB, 7, ops, ctx, cpu, lineNum);
      case 'BSF': return this.encodeRegRMOp([0x0F, 0xBC], ops, ctx, cpu, lineNum);
      case 'BSR': return this.encodeRegRMOp([0x0F, 0xBD], ops, ctx, cpu, lineNum);

      // 80486 / Pentium / x86-64 atomics & BSWAP
      case 'BSWAP': return this.encodeBSWAP(ops, lineNum);
      case 'CMPXCHG': return this.encodeRmReg0F(0xB0, 0xB1, ops, ctx, cpu, lineNum);
      case 'XADD': return this.encodeRmReg0F(0xC0, 0xC1, ops, ctx, cpu, lineNum);
      case 'CMPXCHG8B': return this.encodeCMPXCHG8B16B(false, ops, ctx, cpu, lineNum);
      case 'CMPXCHG16B': return this.encodeCMPXCHG8B16B(true, ops, ctx, cpu, lineNum);

      // Stack
      case 'PUSH': return this.encodePush(ops, ctx, cpu, lineNum);
      case 'POP': return this.encodePop(ops, ctx, cpu, lineNum);

      // Control transfer
      case 'CALL': return this.encodeCall(ops, ctx, cpu, lineNum);
      case 'RET': case 'RETN': return this.encodeRet(ops, ctx, lineNum);
      case 'RETF': return this.encodeRetf(ops, ctx, lineNum);
      case 'JMP': return this.encodeJMP(ops, ctx, cpu, lineNum);

      case 'JCXZ': return this.encodeCountJump('JCXZ', ops, ctx, cpu, lineNum);
      case 'JECXZ': return this.encodeCountJump('JECXZ', ops, ctx, cpu, lineNum);
      case 'JRCXZ': return this.encodeCountJump('JRCXZ', ops, ctx, cpu, lineNum);

      case 'LOOP': return this.encodeShortRel(0xE2, ops, ctx, lineNum);
      case 'LOOPE': case 'LOOPZ': return this.encodeShortRel(0xE1, ops, ctx, lineNum);
      case 'LOOPNE': case 'LOOPNZ': return this.encodeShortRel(0xE0, ops, ctx, lineNum);

      case 'INT': return this.encodeINT(ops, ctx, lineNum);

      default:
        throw new Error(`Bilinmeyen komut '${mnemonic}' satır: ${lineNum}`);
    }
  }

  // --- MOV & MOVABS ---
  private static encodeMOV(
    ops: Operand[],
    ctx: EncodeContext,
    cpu: CpuArch,
    lineNum: number,
    isMovabs: boolean
  ): RawEncodeResult {
    if (ops.length !== 2) throw new Error(`MOV 2 operand bekler, satır: ${lineNum}`);
    const dest = ops[0];
    const src = ops[1];

    if (isMovabs) {
      if (!this.isGpr(dest) || dest.size !== 'QWORD' || src.kind !== 'IMMEDIATE') {
        throw new Error(`MOVABS komutu 64-bit yazmaç ve 64-bit sabit bekler (örn: MOVABS RAX, 1122334455667788h), satır: ${lineNum}`);
      }
      const val64 = this.resolveImmBig(src, ctx, lineNum);
      return {
        opcodeBytes: [0xB8 + (dest.regIndex & 7)],
        bodyBytes: emitLe64(val64),
        opBits: 64,
        rex: { W: true, B: dest.regIndex >= 8 },
      };
    }

    // Control / Debug registers (MOV r, CRn / MOV CRn, r / DRn)
    if (dest.kind === 'REGISTER' && src.kind === 'REGISTER' && (dest.isControl || src.isControl || dest.isDebug || src.isDebug)) {
      const reqGprSize: OperandSize = cpu === 'x86_64' ? 'QWORD' : 'DWORD';
      if (dest.isControl && this.isGpr(src)) {
        if (src.size !== reqGprSize) throw new Error(`MOV ${dest.name} için ${reqGprSize === 'QWORD' ? '64-bit' : '32-bit'} genel yazmaç gereklidir, satır: ${lineNum}`);
        const modrm = 0xC0 | ((dest.regIndex & 7) << 3) | (src.regIndex & 7);
        return { opcodeBytes: [0x0F, 0x22], bodyBytes: [modrm], rex: { B: src.regIndex >= 8 } };
      }
      if (this.isGpr(dest) && src.isControl) {
        if (dest.size !== reqGprSize) throw new Error(`MOV ..., ${src.name} için ${reqGprSize === 'QWORD' ? '64-bit' : '32-bit'} genel yazmaç gereklidir, satır: ${lineNum}`);
        const modrm = 0xC0 | ((src.regIndex & 7) << 3) | (dest.regIndex & 7);
        return { opcodeBytes: [0x0F, 0x20], bodyBytes: [modrm], rex: { B: dest.regIndex >= 8 } };
      }
      if (dest.isDebug && this.isGpr(src)) {
        if (src.size !== reqGprSize) throw new Error(`MOV ${dest.name} için ${reqGprSize === 'QWORD' ? '64-bit' : '32-bit'} genel yazmaç gereklidir, satır: ${lineNum}`);
        const modrm = 0xC0 | ((dest.regIndex & 7) << 3) | (src.regIndex & 7);
        return { opcodeBytes: [0x0F, 0x23], bodyBytes: [modrm], rex: { B: src.regIndex >= 8 } };
      }
      if (this.isGpr(dest) && src.isDebug) {
        if (dest.size !== reqGprSize) throw new Error(`MOV ..., ${src.name} için ${reqGprSize === 'QWORD' ? '64-bit' : '32-bit'} genel yazmaç gereklidir, satır: ${lineNum}`);
        const modrm = 0xC0 | ((src.regIndex & 7) << 3) | (dest.regIndex & 7);
        return { opcodeBytes: [0x0F, 0x21], bodyBytes: [modrm], rex: { B: dest.regIndex >= 8 } };
      }
      throw new Error(`Geçersiz kontrol/hata ayıklama yazmacı aktarımı, satır: ${lineNum}`);
    }

    // Reject direct MOV to/from system registers (MSW, FLAGS, IP, etc.)
    if ((dest.kind === 'REGISTER' && dest.isSystem) || (src.kind === 'REGISTER' && src.isSystem)) {
      const sysName = dest.kind === 'REGISTER' && dest.isSystem ? dest.name : (src as RegisterOperand).name;
      throw new Error(`'${sysName}' sistem yazmacına doğrudan MOV ile erişilemez! Özel sistem komutunu (örn: SMSW/LMSW, PUSHF/POPF) kullanın, satır: ${lineNum}`);
    }

    // MOV reg, imm
    if (dest.kind === 'REGISTER' && src.kind === 'IMMEDIATE') {
      if (dest.isSegment) {
        throw new Error(`${dest.name}: segment yazmaçlarına doğrudan sayı (immediate) yüklenemez! Önce genel amaçlı bir yazmaca (örn: MOV AX, ${src.value ?? 'değer'}) yükleyip ardından MOV ${dest.name}, AX yapmalısınız, satır: ${lineNum}`);
      }
      const valBig = this.resolveImmBig(src, ctx, lineNum);
      const bits = sizeToBits(dest.size);
      const rex: RexNeed = {};
      if (dest.regIndex >= 8) rex.B = true;
      if (dest.requiresRex && dest.regIndex < 8) rex.force = true;

      if (bits === 8) {
        if (ctx.isPass2 && (valBig < -128n || valBig > 255n)) {
          throw new Error(`Değer 8-bit sınırını aşıyor (${valBig}), satır: ${lineNum}`);
        }
        return {
          opcodeBytes: [0xB0 + (dest.regIndex & 7)],
          bodyBytes: [Number(valBig & 0xFFn)],
          opBits: 8,
          rex,
          usedHighByteReg: dest.isHighByte ? dest.name : undefined,
        };
      }
      if (bits === 16) {
        if (ctx.isPass2 && (valBig < -32768n || valBig > 65535n)) {
          throw new Error(`Değer 16-bit sınırını aşıyor (${valBig}), satır: ${lineNum}`);
        }
        return {
          opcodeBytes: [0xB8 + (dest.regIndex & 7)],
          bodyBytes: emitLe16(valBig),
          opBits: 16,
          rex,
        };
      }
      if (bits === 32) {
        if (ctx.isPass2 && (valBig < -2147483648n || valBig > 4294967295n)) {
          throw new Error(`Değer 32-bit sınırını aşıyor (${valBig}), satır: ${lineNum}`);
        }
        return {
          opcodeBytes: [0xB8 + (dest.regIndex & 7)],
          bodyBytes: emitLe32(valBig),
          opBits: 32,
          rex,
        };
      }
      // 64-bit MOV r64, imm64 (REX.W + B8+rd io)
      rex.W = true;
      return {
        opcodeBytes: [0xB8 + (dest.regIndex & 7)],
        bodyBytes: emitLe64(valBig),
        opBits: 64,
        rex,
      };
    }

    // MOV reg, reg
    if (dest.kind === 'REGISTER' && src.kind === 'REGISTER') {
      if (dest.isSegment || src.isSegment) {
        if (dest.isSegment && src.isSegment) throw new Error(`Segmentten segmente MOV desteklenmez, satır: ${lineNum}`);
        if (dest.isSegment) {
          if (dest.name === 'CS') throw new Error(`CS (Code Segment) yazmacına doğrudan MOV ile değer atanamaz, satır: ${lineNum}`);
          if (src.size === 'BYTE') throw new Error(`Segment yazmacına 8-bit yazmaç atanamaz, satır: ${lineNum}`);
          const m = this.encodeModRM(dest.regIndex, src, ctx, cpu, lineNum);
          return { opcodeBytes: [0x8E], bodyBytes: m.bytes, rex: m.rex };
        } else {
          if (dest.size === 'BYTE') throw new Error(`Segment yazmacı 8-bit yazmaca aktarılamaz, satır: ${lineNum}`);
          const m = this.encodeModRM(src.regIndex, dest, ctx, cpu, lineNum);
          return { opcodeBytes: [0x8C], bodyBytes: m.bytes, opBits: sizeToBits(dest.size), rex: m.rex };
        }
      }
      if (dest.size !== src.size) throw new Error(`Operand boyutları uyuşmuyor (${dest.name} vs ${src.name}), satır: ${lineNum}`);
      const bits = sizeToBits(dest.size);
      const opcode = bits === 8 ? 0x88 : 0x89;
      const m = this.encodeModRM(src, dest, ctx, cpu, lineNum);
      return {
        opcodeBytes: [opcode],
        bodyBytes: m.bytes,
        opBits: bits,
        rex: m.rex,
        usedHighByteReg: m.highByte,
      };
    }

    // MOV reg, mem
    if (dest.kind === 'REGISTER' && src.kind === 'MEMORY') {
      if (dest.isSegment) {
        if (dest.name === 'CS') throw new Error(`CS (Code Segment) yazmacına doğrudan MOV ile değer atanamaz, satır: ${lineNum}`);
        if (src.size === 'BYTE') throw new Error(`Segment yazmacına 8-bit bellek operandı atanamaz, satır: ${lineNum}`);
        const m = this.encodeModRM(dest.regIndex, src, ctx, cpu, lineNum);
        return { opcodeBytes: [0x8E], bodyBytes: m.bytes, rex: m.rex, ripFixup: m.ripFixup, addrBits: m.addrBits };
      }
      if (src.size && src.size !== dest.size) {
        throw new Error(`Operand boyutları uyuşmuyor (${dest.name} vs ${src.size} PTR), satır: ${lineNum}`);
      }
      const bits = sizeToBits(dest.size);
      const opcode = bits === 8 ? 0x8A : 0x8B;
      const m = this.encodeModRM(dest, src, ctx, cpu, lineNum);
      return {
        opcodeBytes: [opcode],
        bodyBytes: m.bytes,
        opBits: bits,
        rex: m.rex,
        ripFixup: m.ripFixup,
        usedHighByteReg: m.highByte,
        addrBits: m.addrBits,
      };
    }

    // MOV mem, reg
    if (dest.kind === 'MEMORY' && src.kind === 'REGISTER') {
      if (src.isSegment) {
        if (dest.size === 'BYTE') throw new Error(`Segment yazmacı 8-bit bellek operandına aktarılamaz, satır: ${lineNum}`);
        const m = this.encodeModRM(src.regIndex, dest, ctx, cpu, lineNum);
        return { opcodeBytes: [0x8C], bodyBytes: m.bytes, rex: m.rex, ripFixup: m.ripFixup, addrBits: m.addrBits };
      }
      if (dest.size && dest.size !== src.size) {
        throw new Error(`Operand boyutları uyuşmuyor (${dest.size} PTR vs ${src.name}), satır: ${lineNum}`);
      }
      const bits = sizeToBits(src.size);
      const opcode = bits === 8 ? 0x88 : 0x89;
      const m = this.encodeModRM(src, dest, ctx, cpu, lineNum);
      return {
        opcodeBytes: [opcode],
        bodyBytes: m.bytes,
        opBits: bits,
        rex: m.rex,
        ripFixup: m.ripFixup,
        usedHighByteReg: m.highByte,
        addrBits: m.addrBits,
      };
    }

    // MOV mem, imm
    if (dest.kind === 'MEMORY' && src.kind === 'IMMEDIATE') {
      if (!dest.size) {
        throw new Error(`Operand size belirtilmedi (BYTE PTR, WORD PTR, DWORD PTR veya QWORD PTR kullanın), satır: ${lineNum}`);
      }
      const bits = sizeToBits(dest.size);
      if (bits === 64 && cpu !== 'x86_64') {
        throw new Error(`Belleğe 64-bit sabit yazımı (MOV QWORD PTR [mem], imm) yalnızca x86-64 mimarisinde desteklenir, satır: ${lineNum}`);
      }
      const valBig = this.resolveImmBig(src, ctx, lineNum);
      const m = this.encodeModRM(0, dest, ctx, cpu, lineNum);
      if (bits === 8) {
        return {
          opcodeBytes: [0xC6],
          bodyBytes: [...m.bytes, Number(valBig & 0xFFn)],
          opBits: 8,
          rex: m.rex,
          ripFixup: m.ripFixup,
          addrBits: m.addrBits,
        };
      }
      if (bits === 16) {
        return {
          opcodeBytes: [0xC7],
          bodyBytes: [...m.bytes, ...emitLe16(valBig)],
          opBits: 16,
          rex: m.rex,
          ripFixup: m.ripFixup,
          addrBits: m.addrBits,
        };
      }
      // 32-bit and 64-bit (sign-extended imm32 in x86_64)
      if (bits === 64 && ctx.isPass2 && (valBig < -2147483648n || valBig > 2147483647n)) {
        throw new Error(`MOV QWORD PTR [mem], imm32 komutunda sabit değer işaretli 32-bit sınırını aşıyor; önce MOVABS ile bir yazmaca yükleyin, satır: ${lineNum}`);
      }
      return {
        opcodeBytes: [0xC7],
        bodyBytes: [...m.bytes, ...emitLe32(valBig)],
        opBits: bits,
        rex: m.rex,
        ripFixup: m.ripFixup,
        addrBits: m.addrBits,
      };
    }

    throw new Error(`Desteklenmeyen MOV operand kombinasyonu, satır: ${lineNum}`);
  }

  // --- MOVZX / MOVSX ---
  private static encodeMovExtend(
    isSigned: boolean,
    ops: Operand[],
    ctx: EncodeContext,
    cpu: CpuArch,
    lineNum: number
  ): RawEncodeResult {
    if (ops.length !== 2) throw new Error(`${isSigned ? 'MOVSX' : 'MOVZX'} 2 operand bekler, satır: ${lineNum}`);
    const dest = ops[0];
    const src = ops[1];
    if (!this.isGpr(dest) || dest.size === 'BYTE') {
      throw new Error(`${isSigned ? 'MOVSX' : 'MOVZX'} hedefi 16/32/64-bit genel yazmaç olmalıdır, satır: ${lineNum}`);
    }
    const destBits = sizeToBits(dest.size);

    let srcSize: OperandSize | undefined;
    if (src.kind === 'REGISTER') {
      if (!this.isGpr(src)) throw new Error(`Geçersiz kaynak yazmaç, satır: ${lineNum}`);
      srcSize = src.size;
    } else if (src.kind === 'MEMORY') {
      srcSize = src.size ?? (destBits === 16 ? 'BYTE' : undefined);
      if (!srcSize) {
        throw new Error(`${isSigned ? 'MOVSX' : 'MOVZX'} bellek kaynağında boyut belirteci (BYTE PTR veya WORD PTR) gereklidir, satır: ${lineNum}`);
      }
    } else {
      throw new Error(`${isSigned ? 'MOVSX' : 'MOVZX'} kaynağı yazmaç veya bellek olmalıdır, satır: ${lineNum}`);
    }

    const srcBits = sizeToBits(srcSize);
    if ((srcBits !== 8 && srcBits !== 16) || srcBits >= destBits) {
      throw new Error(`${isSigned ? 'MOVSX' : 'MOVZX'} kaynak boyutu (${srcSize}) hedeften (${dest.size}) küçük (8 veya 16-bit) olmalıdır, satır: ${lineNum}`);
    }

    const op2 = isSigned ? (srcBits === 8 ? 0xBE : 0xBF) : (srcBits === 8 ? 0xB6 : 0xB7);
    const m = this.encodeModRM(dest, src as RegisterOperand | MemoryOperand, ctx, cpu, lineNum);
    return {
      opcodeBytes: [0x0F, op2],
      bodyBytes: m.bytes,
      opBits: destBits,
      rex: m.rex,
      ripFixup: m.ripFixup,
      usedHighByteReg: m.highByte,
      addrBits: m.addrBits,
    };
  }

  // --- MOVSXD r64, r/m32 ---
  private static encodeMOVSXD(
    ops: Operand[],
    ctx: EncodeContext,
    cpu: CpuArch,
    lineNum: number
  ): RawEncodeResult {
    if (ops.length !== 2) throw new Error(`MOVSXD 2 operand bekler, satır: ${lineNum}`);
    const dest = ops[0];
    const src = ops[1];
    if (!this.isGpr(dest) || dest.size !== 'QWORD') {
      throw new Error(`MOVSXD hedefi 64-bit genel yazmaç (RAX..R15) olmalıdır, satır: ${lineNum}`);
    }
    if (src.kind === 'REGISTER') {
      if (!this.isGpr(src) || src.size !== 'DWORD') {
        throw new Error(`MOVSXD kaynağı 32-bit yazmaç veya DWORD PTR bellek olmalıdır, satır: ${lineNum}`);
      }
    } else if (src.kind === 'MEMORY') {
      if (src.size && src.size !== 'DWORD') {
        throw new Error(`MOVSXD bellek kaynağı 32-bit (DWORD PTR) olmalıdır, satır: ${lineNum}`);
      }
    } else {
      throw new Error(`MOVSXD geçersiz kaynak operandı, satır: ${lineNum}`);
    }
    const m = this.encodeModRM(dest, src, ctx, cpu, lineNum);
    m.rex.W = true;
    return {
      opcodeBytes: [0x63],
      bodyBytes: m.bytes,
      opBits: 64,
      rex: m.rex,
      ripFixup: m.ripFixup,
      addrBits: m.addrBits,
    };
  }

  // --- LEA reg, mem ---
  private static encodeLEA(
    ops: Operand[],
    ctx: EncodeContext,
    cpu: CpuArch,
    lineNum: number
  ): RawEncodeResult {
    if (ops.length !== 2) throw new Error(`LEA 2 operand bekler, satır: ${lineNum}`);
    const dest = ops[0];
    const src = ops[1];
    if (!this.isGpr(dest) || dest.size === 'BYTE') {
      throw new Error(`LEA hedefi 16/32/64-bit genel yazmaç olmalıdır, satır: ${lineNum}`);
    }

    let memOp: MemoryOperand;
    if (src.kind === 'IMMEDIATE') {
      if (!src.label) {
        throw new Error(`LEA komutunda sayı sabiti kullanılamaz, bellek referansı veya etiket beklenir (örn: LEA ${dest.name}, [1234H]), satır: ${lineNum}`);
      }
      const wb = getCpuSpec(cpu).wordBits;
      memOp = {
        kind: 'MEMORY',
        addrSize: wb === 64 ? 64 : wb === 32 ? 32 : 16,
        disp: src.disp,
        dispBig: src.dispBig,
        label: src.label,
      };
    } else if (src.kind === 'MEMORY') {
      memOp = src;
    } else {
      throw new Error(`LEA geçersiz kaynak operand, satır: ${lineNum}`);
    }

    const m = this.encodeModRM(dest, memOp, ctx, cpu, lineNum);
    return {
      opcodeBytes: [0x8D],
      bodyBytes: m.bytes,
      opBits: sizeToBits(dest.size),
      rex: m.rex,
      ripFixup: m.ripFixup,
      addrBits: m.addrBits,
    };
  }

  // --- ALU (ADD, OR, ADC, SBB, AND, SUB, XOR, CMP) ---
  private static encodeALU(
    ext: number,
    baseOpcode: number,
    ops: Operand[],
    ctx: EncodeContext,
    cpu: CpuArch,
    lineNum: number
  ): RawEncodeResult {
    if (ops.length !== 2) throw new Error(`Komut 2 operand bekler, satır: ${lineNum}`);
    const dest = ops[0];
    const src = ops[1];

    // reg, reg
    if (this.isGpr(dest) && this.isGpr(src)) {
      if (dest.size !== src.size) throw new Error(`Operand boyutları uyuşmuyor, satır: ${lineNum}`);
      const bits = sizeToBits(dest.size);
      const opcode = bits === 8 ? baseOpcode : (baseOpcode + 1);
      const m = this.encodeModRM(src, dest, ctx, cpu, lineNum);
      return { opcodeBytes: [opcode], bodyBytes: m.bytes, opBits: bits, rex: m.rex, usedHighByteReg: m.highByte };
    }

    // reg, mem
    if (this.isGpr(dest) && src.kind === 'MEMORY') {
      if (src.size && src.size !== dest.size) throw new Error(`Operand boyutları uyuşmuyor, satır: ${lineNum}`);
      const bits = sizeToBits(dest.size);
      const opcode = bits === 8 ? (baseOpcode + 2) : (baseOpcode + 3);
      const m = this.encodeModRM(dest, src, ctx, cpu, lineNum);
      return {
        opcodeBytes: [opcode],
        bodyBytes: m.bytes,
        opBits: bits,
        rex: m.rex,
        ripFixup: m.ripFixup,
        usedHighByteReg: m.highByte,
        addrBits: m.addrBits,
      };
    }

    // mem, reg
    if (dest.kind === 'MEMORY' && this.isGpr(src)) {
      if (dest.size && dest.size !== src.size) throw new Error(`Operand boyutları uyuşmuyor, satır: ${lineNum}`);
      const bits = sizeToBits(src.size);
      const opcode = bits === 8 ? baseOpcode : (baseOpcode + 1);
      const m = this.encodeModRM(src, dest, ctx, cpu, lineNum);
      return {
        opcodeBytes: [opcode],
        bodyBytes: m.bytes,
        opBits: bits,
        rex: m.rex,
        ripFixup: m.ripFixup,
        usedHighByteReg: m.highByte,
        addrBits: m.addrBits,
      };
    }

    // reg, imm
    if (this.isGpr(dest) && src.kind === 'IMMEDIATE') {
      const valBig = this.resolveImmBig(src, ctx, lineNum);
      const bits = sizeToBits(dest.size);
      if (dest.name === 'AL') {
        return { opcodeBytes: [baseOpcode + 4], bodyBytes: [Number(valBig & 0xFFn)], opBits: 8 };
      }
      if (dest.regIndex === 0 && bits >= 16) {
        const immBytes = bits === 16 ? emitLe16(valBig) : emitLe32(valBig);
        return { opcodeBytes: [baseOpcode + 5], bodyBytes: immBytes, opBits: bits };
      }
      const m = this.encodeModRM(ext, dest, ctx, cpu, lineNum);
      if (bits === 8) {
        return {
          opcodeBytes: [0x80],
          bodyBytes: [...m.bytes, Number(valBig & 0xFFn)],
          opBits: 8,
          rex: m.rex,
          usedHighByteReg: m.highByte,
        };
      }
      const immBytes = bits === 16 ? emitLe16(valBig) : emitLe32(valBig);
      return {
        opcodeBytes: [0x81],
        bodyBytes: [...m.bytes, ...immBytes],
        opBits: bits,
        rex: m.rex,
      };
    }

    // mem, imm
    if (dest.kind === 'MEMORY' && src.kind === 'IMMEDIATE') {
      if (!dest.size) {
        throw new Error(`Operand size belirtilmedi (BYTE PTR, WORD PTR, DWORD PTR veya QWORD PTR kullanın), satır: ${lineNum}`);
      }
      const bits = sizeToBits(dest.size);
      const valBig = this.resolveImmBig(src, ctx, lineNum);
      const m = this.encodeModRM(ext, dest, ctx, cpu, lineNum);
      if (bits === 8) {
        return {
          opcodeBytes: [0x80],
          bodyBytes: [...m.bytes, Number(valBig & 0xFFn)],
          opBits: 8,
          rex: m.rex,
          ripFixup: m.ripFixup,
          addrBits: m.addrBits,
        };
      }
      const immBytes = bits === 16 ? emitLe16(valBig) : emitLe32(valBig);
      return {
        opcodeBytes: [0x81],
        bodyBytes: [...m.bytes, ...immBytes],
        opBits: bits,
        rex: m.rex,
        ripFixup: m.ripFixup,
        addrBits: m.addrBits,
      };
    }

    throw new Error(`Desteklenmeyen operand kombinasyonu, satır: ${lineNum}`);
  }

  // --- INC / DEC ---
  private static encodeIncDec(
    ext: number,
    baseRegOpcode: number,
    ops: Operand[],
    ctx: EncodeContext,
    cpu: CpuArch,
    lineNum: number
  ): RawEncodeResult {
    if (ops.length !== 1) throw new Error(`INC/DEC 1 operand bekler, satır: ${lineNum}`);
    const op = ops[0];

    if (this.isGpr(op)) {
      const bits = sizeToBits(op.size);
      // 1-byte INC/DEC (0x40..0x4F) exists ONLY outside x86-64 (repurposed as REX in Long Mode!)
      if (cpu !== 'x86_64' && (bits === 16 || bits === 32) && op.regIndex < 8) {
        return { opcodeBytes: [baseRegOpcode + op.regIndex], bodyBytes: [], opBits: bits };
      }
      const opcode = bits === 8 ? 0xFE : 0xFF;
      const m = this.encodeModRM(ext, op, ctx, cpu, lineNum);
      return { opcodeBytes: [opcode], bodyBytes: m.bytes, opBits: bits, rex: m.rex, usedHighByteReg: m.highByte };
    }

    if (op.kind === 'MEMORY') {
      if (!op.size) throw new Error(`Operand size belirtilmedi, satır: ${lineNum}`);
      const bits = sizeToBits(op.size);
      const opcode = bits === 8 ? 0xFE : 0xFF;
      const m = this.encodeModRM(ext, op, ctx, cpu, lineNum);
      return { opcodeBytes: [opcode], bodyBytes: m.bytes, opBits: bits, rex: m.rex, ripFixup: m.ripFixup, addrBits: m.addrBits };
    }

    throw new Error(`Geçersiz INC/DEC operandı, satır: ${lineNum}`);
  }

  // --- Unary (NOT, NEG, MUL, DIV, IDIV) ---
  private static encodeUnary(
    ext: number,
    ops: Operand[],
    ctx: EncodeContext,
    cpu: CpuArch,
    lineNum: number
  ): RawEncodeResult {
    if (ops.length !== 1) throw new Error(`Komut 1 operand bekler, satır: ${lineNum}`);
    const op = ops[0];

    if (this.isGpr(op)) {
      const bits = sizeToBits(op.size);
      const opcode = bits === 8 ? 0xF6 : 0xF7;
      const m = this.encodeModRM(ext, op, ctx, cpu, lineNum);
      return { opcodeBytes: [opcode], bodyBytes: m.bytes, opBits: bits, rex: m.rex, usedHighByteReg: m.highByte };
    }

    if (op.kind === 'MEMORY') {
      if (!op.size) throw new Error(`Operand size belirtilmedi, satır: ${lineNum}`);
      const bits = sizeToBits(op.size);
      const opcode = bits === 8 ? 0xF6 : 0xF7;
      const m = this.encodeModRM(ext, op, ctx, cpu, lineNum);
      return { opcodeBytes: [opcode], bodyBytes: m.bytes, opBits: bits, rex: m.rex, ripFixup: m.ripFixup, addrBits: m.addrBits };
    }

    throw new Error(`Geçersiz operand, satır: ${lineNum}`);
  }

  // --- IMUL (1, 2, and 3-operand forms) ---
  private static encodeIMUL(
    ops: Operand[],
    ctx: EncodeContext,
    cpu: CpuArch,
    lineNum: number
  ): RawEncodeResult {
    if (ops.length === 1) {
      return this.encodeUnary(5, ops, ctx, cpu, lineNum);
    }

    // 2-operand: IMUL r, r/m (80386+) OR IMUL r, imm (80186+ shorthand for IMUL r, r, imm)
    if (ops.length === 2) {
      const dest = ops[0];
      const src = ops[1];
      if (!this.isGpr(dest) || dest.size === 'BYTE') {
        throw new Error(`Çok operandlı IMUL hedefi 16/32/64-bit yazmaç olmalıdır, satır: ${lineNum}`);
      }
      if (src.kind === 'IMMEDIATE') {
        if (!isCpuAtLeast(cpu, '80186')) {
          throw new Error(`Sabit çarpanlı IMUL komutu seçili işlemci mimarisinde (${getCpuSpec(cpu).label}) mevcut değildir! En az ${getCpuSpec('80186').label} gerektirir.`);
        }
        return this.encodeIMUL3(dest, dest, src, ctx, cpu, lineNum);
      }
      if (!isCpuAtLeast(cpu, '80386')) {
        throw new Error(`İki operandlı 'IMUL reg, r/m' formu seçili işlemci mimarisinde (${getCpuSpec(cpu).label}) mevcut değildir! En az ${getCpuSpec('80386').label} gerektirir.`);
      }
      if (src.kind !== 'REGISTER' && src.kind !== 'MEMORY') {
        throw new Error(`Geçersiz IMUL kaynağı, satır: ${lineNum}`);
      }
      if (src.kind === 'REGISTER' && (!this.isGpr(src) || src.size !== dest.size)) {
        throw new Error(`IMUL operand boyutları uyuşmuyor, satır: ${lineNum}`);
      }
      const m = this.encodeModRM(dest, src, ctx, cpu, lineNum);
      return {
        opcodeBytes: [0x0F, 0xAF],
        bodyBytes: m.bytes,
        opBits: sizeToBits(dest.size),
        rex: m.rex,
        ripFixup: m.ripFixup,
        addrBits: m.addrBits,
      };
    }

    // 3-operand: IMUL r, r/m, imm (80186+)
    if (ops.length === 3) {
      if (!isCpuAtLeast(cpu, '80186')) {
        throw new Error(`3 operandlı 'IMUL reg, r/m, imm' formu seçili işlemci mimarisinde (${getCpuSpec(cpu).label}) mevcut değildir! En az ${getCpuSpec('80186').label} gerektirir.`);
      }
      const [dest, src, imm] = ops;
      if (!this.isGpr(dest) || dest.size === 'BYTE') {
        throw new Error(`IMUL hedefi 16/32/64-bit yazmaç olmalıdır, satır: ${lineNum}`);
      }
      if ((src.kind !== 'REGISTER' && src.kind !== 'MEMORY') || imm.kind !== 'IMMEDIATE') {
        throw new Error(`Geçersiz 3-operandlı IMUL sözdizimi (beklenen: IMUL reg, r/m, imm), satır: ${lineNum}`);
      }
      if (src.kind === 'REGISTER' && (!this.isGpr(src) || src.size !== dest.size)) {
        throw new Error(`IMUL operand boyutları uyuşmuyor, satır: ${lineNum}`);
      }
      return this.encodeIMUL3(dest, src, imm, ctx, cpu, lineNum);
    }

    throw new Error(`IMUL 1, 2 veya 3 operand bekler, satır: ${lineNum}`);
  }

  private static encodeIMUL3(
    dest: RegisterOperand,
    src: RegisterOperand | MemoryOperand,
    imm: ImmediateOperand,
    ctx: EncodeContext,
    cpu: CpuArch,
    lineNum: number
  ): RawEncodeResult {
    const bits = sizeToBits(dest.size);
    const valBig = this.resolveImmBig(imm, ctx, lineNum);
    const m = this.encodeModRM(dest, src, ctx, cpu, lineNum);
    if (!imm.label && valBig >= -128n && valBig <= 127n) {
      return {
        opcodeBytes: [0x6B],
        bodyBytes: [...m.bytes, Number(valBig & 0xFFn)],
        opBits: bits,
        rex: m.rex,
        ripFixup: m.ripFixup,
        addrBits: m.addrBits,
      };
    }
    const immBytes = bits === 16 ? emitLe16(valBig) : emitLe32(valBig);
    return {
      opcodeBytes: [0x69],
      bodyBytes: [...m.bytes, ...immBytes],
      opBits: bits,
      rex: m.rex,
      ripFixup: m.ripFixup,
      addrBits: m.addrBits,
    };
  }

  // --- TEST ---
  private static encodeTEST(
    ops: Operand[],
    ctx: EncodeContext,
    cpu: CpuArch,
    lineNum: number
  ): RawEncodeResult {
    if (ops.length !== 2) throw new Error(`TEST 2 operand bekler, satır: ${lineNum}`);
    const dest = ops[0];
    const src = ops[1];

    if (this.isGpr(dest) && this.isGpr(src)) {
      if (dest.size !== src.size) throw new Error(`Operand boyutları uyuşmuyor, satır: ${lineNum}`);
      const bits = sizeToBits(dest.size);
      const opcode = bits === 8 ? 0x84 : 0x85;
      const m = this.encodeModRM(src, dest, ctx, cpu, lineNum);
      return { opcodeBytes: [opcode], bodyBytes: m.bytes, opBits: bits, rex: m.rex, usedHighByteReg: m.highByte };
    }

    if (this.isGpr(dest) && src.kind === 'MEMORY') {
      if (src.size && src.size !== dest.size) throw new Error(`Operand boyutları uyuşmuyor, satır: ${lineNum}`);
      const bits = sizeToBits(dest.size);
      const opcode = bits === 8 ? 0x84 : 0x85;
      const m = this.encodeModRM(dest, src, ctx, cpu, lineNum);
      return { opcodeBytes: [opcode], bodyBytes: m.bytes, opBits: bits, rex: m.rex, ripFixup: m.ripFixup, usedHighByteReg: m.highByte, addrBits: m.addrBits };
    }

    if (dest.kind === 'MEMORY' && this.isGpr(src)) {
      if (dest.size && dest.size !== src.size) throw new Error(`Operand boyutları uyuşmuyor, satır: ${lineNum}`);
      const bits = sizeToBits(src.size);
      const opcode = bits === 8 ? 0x84 : 0x85;
      const m = this.encodeModRM(src, dest, ctx, cpu, lineNum);
      return { opcodeBytes: [opcode], bodyBytes: m.bytes, opBits: bits, rex: m.rex, ripFixup: m.ripFixup, usedHighByteReg: m.highByte, addrBits: m.addrBits };
    }

    if (this.isGpr(dest) && src.kind === 'IMMEDIATE') {
      const valBig = this.resolveImmBig(src, ctx, lineNum);
      const bits = sizeToBits(dest.size);
      if (dest.name === 'AL') return { opcodeBytes: [0xA8], bodyBytes: [Number(valBig & 0xFFn)], opBits: 8 };
      if (dest.regIndex === 0 && bits >= 16) {
        const immBytes = bits === 16 ? emitLe16(valBig) : emitLe32(valBig);
        return { opcodeBytes: [0xA9], bodyBytes: immBytes, opBits: bits };
      }
      const m = this.encodeModRM(0, dest, ctx, cpu, lineNum);
      const immBytes = bits === 8 ? [Number(valBig & 0xFFn)] : bits === 16 ? emitLe16(valBig) : emitLe32(valBig);
      return {
        opcodeBytes: [bits === 8 ? 0xF6 : 0xF7],
        bodyBytes: [...m.bytes, ...immBytes],
        opBits: bits,
        rex: m.rex,
        usedHighByteReg: m.highByte,
      };
    }

    if (dest.kind === 'MEMORY' && src.kind === 'IMMEDIATE') {
      if (!dest.size) throw new Error(`Operand size belirtilmedi, satır: ${lineNum}`);
      const bits = sizeToBits(dest.size);
      const valBig = this.resolveImmBig(src, ctx, lineNum);
      const m = this.encodeModRM(0, dest, ctx, cpu, lineNum);
      const immBytes = bits === 8 ? [Number(valBig & 0xFFn)] : bits === 16 ? emitLe16(valBig) : emitLe32(valBig);
      return {
        opcodeBytes: [bits === 8 ? 0xF6 : 0xF7],
        bodyBytes: [...m.bytes, ...immBytes],
        opBits: bits,
        rex: m.rex,
        ripFixup: m.ripFixup,
        addrBits: m.addrBits,
      };
    }

    throw new Error(`Desteklenmeyen TEST operasyonu, satır: ${lineNum}`);
  }

  // --- XCHG ---
  private static encodeXCHG(
    ops: Operand[],
    ctx: EncodeContext,
    cpu: CpuArch,
    lineNum: number
  ): RawEncodeResult {
    if (ops.length !== 2) throw new Error(`XCHG 2 operand bekler, satır: ${lineNum}`);
    const dest = ops[0];
    const src = ops[1];

    if (this.isGpr(dest) && this.isGpr(src)) {
      if (dest.size !== src.size) throw new Error(`Operand boyutları uyuşmuyor, satır: ${lineNum}`);
      const bits = sizeToBits(dest.size);
      if (bits >= 16 && dest.regIndex === 0 && src.regIndex !== 0) {
        return { opcodeBytes: [0x90 + (src.regIndex & 7)], bodyBytes: [], opBits: bits, rex: { B: src.regIndex >= 8 } };
      }
      if (bits >= 16 && src.regIndex === 0 && dest.regIndex !== 0) {
        return { opcodeBytes: [0x90 + (dest.regIndex & 7)], bodyBytes: [], opBits: bits, rex: { B: dest.regIndex >= 8 } };
      }
      const opcode = bits === 8 ? 0x86 : 0x87;
      const m = this.encodeModRM(src, dest, ctx, cpu, lineNum);
      return { opcodeBytes: [opcode], bodyBytes: m.bytes, opBits: bits, rex: m.rex, usedHighByteReg: m.highByte };
    }

    if (this.isGpr(dest) && src.kind === 'MEMORY') {
      if (src.size && src.size !== dest.size) throw new Error(`Operand boyutları uyuşmuyor, satır: ${lineNum}`);
      const bits = sizeToBits(dest.size);
      const m = this.encodeModRM(dest, src, ctx, cpu, lineNum);
      return { opcodeBytes: [bits === 8 ? 0x86 : 0x87], bodyBytes: m.bytes, opBits: bits, rex: m.rex, ripFixup: m.ripFixup, usedHighByteReg: m.highByte, addrBits: m.addrBits };
    }

    if (dest.kind === 'MEMORY' && this.isGpr(src)) {
      if (dest.size && dest.size !== src.size) throw new Error(`Operand boyutları uyuşmuyor, satır: ${lineNum}`);
      const bits = sizeToBits(src.size);
      const m = this.encodeModRM(src, dest, ctx, cpu, lineNum);
      return { opcodeBytes: [bits === 8 ? 0x86 : 0x87], bodyBytes: m.bytes, opBits: bits, rex: m.rex, ripFixup: m.ripFixup, usedHighByteReg: m.highByte, addrBits: m.addrBits };
    }

    throw new Error(`Desteklenmeyen XCHG operasyonu, satır: ${lineNum}`);
  }

  // --- Shifts & Rotates ---
  private static encodeShift(
    ext: number,
    ops: Operand[],
    ctx: EncodeContext,
    cpu: CpuArch,
    lineNum: number
  ): RawEncodeResult {
    if (ops.length !== 2) throw new Error(`Kaydırma/döndürme komutu 2 operand bekler, satır: ${lineNum}`);
    const dest = ops[0];
    const countOp = ops[1];

    let mode: 'ONE' | 'CL' | 'IMM8';
    let imm8 = 0;

    if (countOp.kind === 'REGISTER' && countOp.name === 'CL') {
      mode = 'CL';
    } else if (countOp.kind === 'IMMEDIATE') {
      const cnt = this.resolveImm(countOp, ctx, lineNum);
      if (!countOp.label && cnt === 1) {
        mode = 'ONE';
      } else {
        if (!isCpuAtLeast(cpu, '80186')) {
          throw new Error(`8086 mimarisinde kaydırma sayısı yalnızca 1 veya CL olabilir! Anlık değerli kaydırma (örn: SHL AX, ${cnt}) en az ${getCpuSpec('80186').label} gerektirir, satır: ${lineNum}`);
        }
        mode = 'IMM8';
        imm8 = cnt & 0xFF;
      }
    } else {
      throw new Error(`Kaydırma sayısı 1, CL veya 8-bit sabit olmalıdır, satır: ${lineNum}`);
    }

    if (!this.isGpr(dest) && dest.kind !== 'MEMORY') {
      throw new Error(`Geçersiz kaydırma hedefi, satır: ${lineNum}`);
    }
    if (dest.kind === 'MEMORY' && !dest.size) {
      throw new Error(`Operand size belirtilmedi, satır: ${lineNum}`);
    }

    const bits = sizeToBits(dest.size!);
    const opcode =
      mode === 'CL' ? (bits === 8 ? 0xD2 : 0xD3) :
      mode === 'ONE' ? (bits === 8 ? 0xD0 : 0xD1) :
      (bits === 8 ? 0xC0 : 0xC1);

    const m = this.encodeModRM(ext, dest, ctx, cpu, lineNum);
    const body = mode === 'IMM8' ? [...m.bytes, imm8] : m.bytes;
    return {
      opcodeBytes: [opcode],
      bodyBytes: body,
      opBits: bits,
      rex: m.rex,
      ripFixup: m.ripFixup,
      usedHighByteReg: m.highByte,
      addrBits: m.addrBits,
    };
  }

  // --- SHLD / SHRD (80386+) ---
  private static encodeDoubleShift(
    immOp2: number,
    ops: Operand[],
    ctx: EncodeContext,
    cpu: CpuArch,
    lineNum: number
  ): RawEncodeResult {
    if (ops.length !== 3) throw new Error(`SHLD/SHRD 3 operand bekler (hedef, kaynakYazmaç, sayı/CL), satır: ${lineNum}`);
    const [dest, src, countOp] = ops;
    if (!this.isGpr(src) || src.size === 'BYTE') {
      throw new Error(`SHLD/SHRD ikinci operandı 16/32/64-bit genel yazmaç olmalıdır, satır: ${lineNum}`);
    }
    if (!this.isGpr(dest) && dest.kind !== 'MEMORY') {
      throw new Error(`SHLD/SHRD birinci operandı yazmaç veya bellek olmalıdır, satır: ${lineNum}`);
    }
    if (dest.kind === 'REGISTER' && dest.size !== src.size) {
      throw new Error(`SHLD/SHRD operand boyutları uyuşmuyor, satır: ${lineNum}`);
    }

    const bits = sizeToBits(src.size);
    const m = this.encodeModRM(src, dest, ctx, cpu, lineNum);

    if (countOp.kind === 'REGISTER' && countOp.name === 'CL') {
      return {
        opcodeBytes: [0x0F, immOp2 + 1],
        bodyBytes: m.bytes,
        opBits: bits,
        rex: m.rex,
        ripFixup: m.ripFixup,
        addrBits: m.addrBits,
      };
    }
    if (countOp.kind === 'IMMEDIATE') {
      const cnt = this.resolveImm(countOp, ctx, lineNum) & 0xFF;
      return {
        opcodeBytes: [0x0F, immOp2],
        bodyBytes: [...m.bytes, cnt],
        opBits: bits,
        rex: m.rex,
        ripFixup: m.ripFixup,
        addrBits: m.addrBits,
      };
    }
    throw new Error(`SHLD/SHRD üçüncü operandı CL veya sabit sayı olmalıdır, satır: ${lineNum}`);
  }

  // --- BT / BTS / BTR / BTC (80386+) ---
  private static encodeBitTest(
    regOp2: number,
    immExt: number,
    ops: Operand[],
    ctx: EncodeContext,
    cpu: CpuArch,
    lineNum: number
  ): RawEncodeResult {
    if (ops.length !== 2) throw new Error(`Bit testi komutu 2 operand bekler, satır: ${lineNum}`);
    const [dest, bitOp] = ops;
    if (!this.isGpr(dest) && dest.kind !== 'MEMORY') {
      throw new Error(`Geçersiz bit testi hedefi, satır: ${lineNum}`);
    }
    if (dest.kind === 'REGISTER' && dest.size === 'BYTE') {
      throw new Error(`BT/BTS/BTR/BTC 8-bit yazmaçlarla kullanılamaz (16/32/64-bit kullanın), satır: ${lineNum}`);
    }

    if (this.isGpr(bitOp)) {
      if (dest.kind === 'REGISTER' && dest.size !== bitOp.size) {
        throw new Error(`Operand boyutları uyuşmuyor, satır: ${lineNum}`);
      }
      const bits = sizeToBits(bitOp.size);
      const m = this.encodeModRM(bitOp, dest, ctx, cpu, lineNum);
      return { opcodeBytes: [0x0F, regOp2], bodyBytes: m.bytes, opBits: bits, rex: m.rex, ripFixup: m.ripFixup, addrBits: m.addrBits };
    }

    if (bitOp.kind === 'IMMEDIATE') {
      const defaultBits = getCpuSpec(cpu).wordBits === 16 ? 16 : 32;
      const bits = dest.size ? sizeToBits(dest.size) : defaultBits;
      if (bits === 8) throw new Error(`BT/BTS/BTR/BTC 8-bit boyutta kullanılamaz, satır: ${lineNum}`);
      const imm = this.resolveImm(bitOp, ctx, lineNum) & 0xFF;
      const m = this.encodeModRM(immExt, dest, ctx, cpu, lineNum);
      return { opcodeBytes: [0x0F, 0xBA], bodyBytes: [...m.bytes, imm], opBits: bits, rex: m.rex, ripFixup: m.ripFixup, addrBits: m.addrBits };
    }

    throw new Error(`Bit indeksi yazmaç veya 8-bit sabit olmalıdır, satır: ${lineNum}`);
  }

  // --- Generic 0x0F reg, r/m (BSF, BSR, CMOVcc, LAR, LSL) ---
  private static encodeRegRMOp(
    opcodeBytes: number[],
    ops: Operand[],
    ctx: EncodeContext,
    cpu: CpuArch,
    lineNum: number
  ): RawEncodeResult {
    if (ops.length !== 2) throw new Error(`Komut 2 operand bekler, satır: ${lineNum}`);
    const [dest, src] = ops;
    if (!this.isGpr(dest) || dest.size === 'BYTE') {
      throw new Error(`Hedef 16/32/64-bit genel yazmaç olmalıdır, satır: ${lineNum}`);
    }
    if (src.kind !== 'REGISTER' && src.kind !== 'MEMORY') {
      throw new Error(`Kaynak yazmaç veya bellek olmalıdır, satır: ${lineNum}`);
    }
    const isSelectorOp = opcodeBytes.length === 2 && (opcodeBytes[1] === 0x02 || opcodeBytes[1] === 0x03);
    if (!isSelectorOp && src.kind === 'REGISTER' && (!this.isGpr(src) || src.size !== dest.size)) {
      throw new Error(`Operand boyutları uyuşmuyor, satır: ${lineNum}`);
    }
    const m = this.encodeModRM(dest, src, ctx, cpu, lineNum);
    return {
      opcodeBytes,
      bodyBytes: m.bytes,
      opBits: sizeToBits(dest.size),
      rex: m.rex,
      ripFixup: m.ripFixup,
      addrBits: m.addrBits,
    };
  }

  private static encodeCMOVcc(
    cc: number,
    ops: Operand[],
    ctx: EncodeContext,
    cpu: CpuArch,
    lineNum: number
  ): RawEncodeResult {
    return this.encodeRegRMOp([0x0F, 0x40 + cc], ops, ctx, cpu, lineNum);
  }

  private static encodeSETcc(
    cc: number,
    ops: Operand[],
    ctx: EncodeContext,
    cpu: CpuArch,
    lineNum: number
  ): RawEncodeResult {
    if (ops.length !== 1) throw new Error(`SETcc 1 operand bekler, satır: ${lineNum}`);
    const op = ops[0];
    if (op.kind === 'REGISTER') {
      if (!this.isGpr(op) || op.size !== 'BYTE') {
        throw new Error(`SETcc hedefi 8-bit yazmaç (örn: AL, BL, R8B) olmalıdır, satır: ${lineNum}`);
      }
    } else if (op.kind === 'MEMORY') {
      if (op.size && op.size !== 'BYTE') {
        throw new Error(`SETcc bellek hedefi 8-bit (BYTE PTR) olmalıdır, satır: ${lineNum}`);
      }
    } else {
      throw new Error(`Geçersiz SETcc operandı, satır: ${lineNum}`);
    }
    const m = this.encodeModRM(0, op, ctx, cpu, lineNum);
    return {
      opcodeBytes: [0x0F, 0x90 + cc],
      bodyBytes: m.bytes,
      opBits: 8,
      rex: m.rex,
      ripFixup: m.ripFixup,
      usedHighByteReg: m.highByte,
      addrBits: m.addrBits,
    };
  }

  // --- CMPXCHG / XADD (0F B0/B1, 0F C0/C1) ---
  private static encodeRmReg0F(
    byteOp2: number,
    wordOp2: number,
    ops: Operand[],
    ctx: EncodeContext,
    cpu: CpuArch,
    lineNum: number
  ): RawEncodeResult {
    if (ops.length !== 2) throw new Error(`Komut 2 operand bekler, satır: ${lineNum}`);
    const [dest, src] = ops;
    if (!this.isGpr(src)) {
      throw new Error(`İkinci operand genel amaçlı yazmaç olmalıdır, satır: ${lineNum}`);
    }
    if (!this.isGpr(dest) && dest.kind !== 'MEMORY') {
      throw new Error(`Birinci operand yazmaç veya bellek olmalıdır, satır: ${lineNum}`);
    }
    if (dest.size && dest.size !== src.size) {
      throw new Error(`Operand boyutları uyuşmuyor, satır: ${lineNum}`);
    }
    const bits = sizeToBits(src.size);
    const m = this.encodeModRM(src, dest, ctx, cpu, lineNum);
    return {
      opcodeBytes: [0x0F, bits === 8 ? byteOp2 : wordOp2],
      bodyBytes: m.bytes,
      opBits: bits,
      rex: m.rex,
      ripFixup: m.ripFixup,
      usedHighByteReg: m.highByte,
      addrBits: m.addrBits,
    };
  }

  private static encodeBSWAP(ops: Operand[], lineNum: number): RawEncodeResult {
    if (ops.length !== 1 || !this.isGpr(ops[0])) {
      throw new Error(`BSWAP 1 adet 32-bit veya 64-bit genel yazmaç bekler, satır: ${lineNum}`);
    }
    const reg = ops[0];
    if (reg.size !== 'DWORD' && reg.size !== 'QWORD') {
      throw new Error(`BSWAP yalnızca 32-bit (EAX..EDI) veya 64-bit (RAX..R15) yazmaçlarla çalışır, satır: ${lineNum}`);
    }
    const bits = sizeToBits(reg.size);
    return {
      opcodeBytes: [0x0F, 0xC8 + (reg.regIndex & 7)],
      bodyBytes: [],
      opBits: bits,
      rex: { W: bits === 64, B: reg.regIndex >= 8 },
    };
  }

  private static encodeCMPXCHG8B16B(
    is16B: boolean,
    ops: Operand[],
    ctx: EncodeContext,
    cpu: CpuArch,
    lineNum: number
  ): RawEncodeResult {
    if (ops.length !== 1 || ops[0].kind !== 'MEMORY') {
      throw new Error(`${is16B ? 'CMPXCHG16B' : 'CMPXCHG8B'} bellek operandı bekler, satır: ${lineNum}`);
    }
    const m = this.encodeModRM(1, ops[0], ctx, cpu, lineNum);
    if (is16B) m.rex.W = true;
    return {
      opcodeBytes: [0x0F, 0xC7],
      bodyBytes: m.bytes,
      opBits: is16B ? 64 : 32,
      rex: m.rex,
      ripFixup: m.ripFixup,
      addrBits: m.addrBits,
    };
  }

  // --- ENTER / BOUND / ARPL / 0F 00 / 0F 01 ---
  private static encodeENTER(ops: Operand[], ctx: EncodeContext, lineNum: number): RawEncodeResult {
    if (ops.length !== 2 || ops[0].kind !== 'IMMEDIATE' || ops[1].kind !== 'IMMEDIATE') {
      throw new Error(`ENTER 2 sabit operand bekler (örn: ENTER 8, 0), satır: ${lineNum}`);
    }
    const alloc = this.resolveImm(ops[0], ctx, lineNum);
    const level = this.resolveImm(ops[1], ctx, lineNum);
    return {
      opcodeBytes: [0xC8],
      bodyBytes: [...emitLe16(alloc), level & 0xFF],
      isStackOrBranchOp: true,
    };
  }

  private static encodeBOUND(
    ops: Operand[],
    ctx: EncodeContext,
    cpu: CpuArch,
    lineNum: number
  ): RawEncodeResult {
    if (ops.length !== 2 || !this.isGpr(ops[0]) || ops[1].kind !== 'MEMORY') {
      throw new Error(`BOUND komutu 'BOUND yazmaç, [bellek]' formatında olmalıdır, satır: ${lineNum}`);
    }
    const dest = ops[0];
    if (dest.size !== 'WORD' && dest.size !== 'DWORD') {
      throw new Error(`BOUND yalnızca 16-bit veya 32-bit yazmaçla kullanılabilir, satır: ${lineNum}`);
    }
    const m = this.encodeModRM(dest, ops[1], ctx, cpu, lineNum);
    return { opcodeBytes: [0x62], bodyBytes: m.bytes, opBits: sizeToBits(dest.size), rex: m.rex, addrBits: m.addrBits };
  }

  private static encodeARPL(
    ops: Operand[],
    ctx: EncodeContext,
    cpu: CpuArch,
    lineNum: number
  ): RawEncodeResult {
    if (ops.length !== 2 || !this.isGpr(ops[1]) || ops[1].size !== 'WORD') {
      throw new Error(`ARPL ikinci operandı 16-bit yazmaç olmalıdır, satır: ${lineNum}`);
    }
    if (ops[0].kind !== 'REGISTER' && ops[0].kind !== 'MEMORY') {
      throw new Error(`ARPL birinci operandı yazmaç veya bellek olmalıdır, satır: ${lineNum}`);
    }
    const m = this.encodeModRM(ops[1], ops[0], ctx, cpu, lineNum);
    return { opcodeBytes: [0x63], bodyBytes: m.bytes, addrBits: m.addrBits };
  }

  private static encodeGroup0F00(
    ext: number,
    memOnly: boolean,
    ops: Operand[],
    ctx: EncodeContext,
    cpu: CpuArch,
    lineNum: number
  ): RawEncodeResult {
    if (ops.length !== 1) throw new Error(`Komut 1 operand bekler, satır: ${lineNum}`);
    const op = ops[0];
    if (memOnly && op.kind !== 'MEMORY') throw new Error(`Bu sistem komutu yalnızca bellek operandı kabul eder, satır: ${lineNum}`);
    if (op.kind !== 'REGISTER' && op.kind !== 'MEMORY') throw new Error(`Geçersiz operand, satır: ${lineNum}`);
    const m = this.encodeModRM(ext, op, ctx, cpu, lineNum);
    const opBits = op.kind === 'REGISTER' ? sizeToBits(op.size) : undefined;
    return { opcodeBytes: [0x0F, 0x00], bodyBytes: m.bytes, opBits, rex: m.rex, ripFixup: m.ripFixup, addrBits: m.addrBits };
  }

  private static encodeGroup0F01(
    ext: number,
    memOnly: boolean,
    ops: Operand[],
    ctx: EncodeContext,
    cpu: CpuArch,
    lineNum: number
  ): RawEncodeResult {
    if (ops.length !== 1) throw new Error(`Komut 1 operand bekler, satır: ${lineNum}`);
    const op = ops[0];
    if (memOnly && op.kind !== 'MEMORY') throw new Error(`Bu sistem komutu yalnızca bellek operandı kabul eder, satır: ${lineNum}`);
    if (op.kind !== 'REGISTER' && op.kind !== 'MEMORY') throw new Error(`Geçersiz operand, satır: ${lineNum}`);
    if (op.kind === 'REGISTER' && op.isSystem) {
      throw new Error(`'${op.name}' doğrudan operand olarak kullanılamaz; genel amaçlı yazmaç (örn: AX) kullanın, satır: ${lineNum}`);
    }
    const m = this.encodeModRM(ext, op, ctx, cpu, lineNum);
    const opBits = op.kind === 'REGISTER' ? sizeToBits(op.size) : undefined;
    return { opcodeBytes: [0x0F, 0x01], bodyBytes: m.bytes, opBits, rex: m.rex, ripFixup: m.ripFixup, addrBits: m.addrBits };
  }

  // --- PUSH / POP ---
  private static encodePush(
    ops: Operand[],
    ctx: EncodeContext,
    cpu: CpuArch,
    lineNum: number
  ): RawEncodeResult {
    if (ops.length !== 1) throw new Error(`PUSH 1 operand bekler, satır: ${lineNum}`);
    const op = ops[0];
    const wb = getCpuSpec(cpu).wordBits;

    if (op.kind === 'IMMEDIATE') {
      if (!isCpuAtLeast(cpu, '80186')) {
        throw new Error(`8086 mimarisinde doğrudan sabit sayı (PUSH imm) yığına atılamaz! Bu özellik en az ${getCpuSpec('80186').label} gerektirir, satır: ${lineNum}`);
      }
      const valBig = this.resolveImmBig(op, ctx, lineNum);
      if (!op.label && !op.size && valBig >= -128n && valBig <= 127n) {
        return { opcodeBytes: [0x6A], bodyBytes: [Number(valBig & 0xFFn)], isStackOrBranchOp: true };
      }
      const immBits = op.size === 'WORD' ? 16 : (wb === 16 ? 16 : 32);
      return {
        opcodeBytes: [0x68],
        bodyBytes: immBits === 16 ? emitLe16(valBig) : emitLe32(valBig),
        opBits: op.size === 'WORD' ? 16 : undefined,
        isStackOrBranchOp: true,
      };
    }

    if (op.kind === 'REGISTER') {
      if (op.isSegment) {
        if (op.name === 'FS') return { opcodeBytes: [0x0F, 0xA0], bodyBytes: [], isStackOrBranchOp: true };
        if (op.name === 'GS') return { opcodeBytes: [0x0F, 0xA8], bodyBytes: [], isStackOrBranchOp: true };
        if (cpu === 'x86_64') {
          throw new Error(`'PUSH ${op.name}' komutu 64-bit Long Mode (x86-64) mimarisinde kaldırılmıştır! (Yalnızca FS ve GS segmentleri PUSH edilebilir), satır: ${lineNum}`);
        }
        const segCodes = [0x06, 0x0E, 0x16, 0x1E];
        return { opcodeBytes: [segCodes[op.regIndex]], bodyBytes: [] };
      }
      if (!this.isGpr(op) || op.size === 'BYTE') {
        throw new Error(`8-bit yazmaçlar ve özel yazmaçlar (${op.name}) yığına PUSH edilemez! Yığında yalnızca 16-bit (mimariye göre 32/64-bit) genel amaçlı yazmaçlar ve segment yazmaçları kullanılabilir, satır: ${lineNum}`);
      }
      const bits = sizeToBits(op.size);
      if (cpu === 'x86_64' && bits === 32) {
        throw new Error(`64-bit Long Mode (x86-64) mimarisinde 32-bit yazmaç (${op.name}) doğrudan PUSH edilemez; 64-bit yazmaç kullanın, satır: ${lineNum}`);
      }
      return {
        opcodeBytes: [0x50 + (op.regIndex & 7)],
        bodyBytes: [],
        opBits: bits,
        isStackOrBranchOp: true,
        rex: { B: op.regIndex >= 8 },
      };
    }

    if (op.kind === 'MEMORY') {
      if (op.size === 'BYTE') {
        throw new Error(`Byte boyutu yığına PUSH edilemez, satır: ${lineNum}`);
      }
      if (cpu === 'x86_64' && op.size === 'DWORD') {
        throw new Error(`x86-64 mimarisinde 32-bit DWORD PTR yığına PUSH edilemez; QWORD PTR kullanın, satır: ${lineNum}`);
      }
      const m = this.encodeModRM(6, op, ctx, cpu, lineNum);
      return {
        opcodeBytes: [0xFF],
        bodyBytes: m.bytes,
        opBits: op.size ? sizeToBits(op.size) : undefined,
        isStackOrBranchOp: true,
        rex: m.rex,
        ripFixup: m.ripFixup,
        addrBits: m.addrBits,
      };
    }

    throw new Error(`Geçersiz PUSH operandı, satır: ${lineNum}`);
  }

  private static encodePop(
    ops: Operand[],
    ctx: EncodeContext,
    cpu: CpuArch,
    lineNum: number
  ): RawEncodeResult {
    if (ops.length !== 1) throw new Error(`POP 1 operand bekler, satır: ${lineNum}`);
    const op = ops[0];

    if (op.kind === 'REGISTER') {
      if (op.isSegment) {
        if (op.name === 'CS') throw new Error(`POP CS geçersizdir! CS yığından doğrudan POP edilemez, satır: ${lineNum}`);
        if (op.name === 'FS') return { opcodeBytes: [0x0F, 0xA1], bodyBytes: [], isStackOrBranchOp: true };
        if (op.name === 'GS') return { opcodeBytes: [0x0F, 0xA9], bodyBytes: [], isStackOrBranchOp: true };
        if (cpu === 'x86_64') {
          throw new Error(`'POP ${op.name}' komutu 64-bit Long Mode (x86-64) mimarisinde kaldırılmıştır! (Yalnızca FS ve GS segmentleri POP edilebilir), satır: ${lineNum}`);
        }
        const segCodes = [0x07, 0, 0x17, 0x1F];
        return { opcodeBytes: [segCodes[op.regIndex]], bodyBytes: [] };
      }
      if (!this.isGpr(op) || op.size === 'BYTE') {
        throw new Error(`8-bit yazmaçlar ve özel yazmaçlar (${op.name}) yığından POP edilemez! Yığında yalnızca 16-bit (mimariye göre 32/64-bit) genel amaçlı yazmaçlar ve segment yazmaçları kullanılabilir, satır: ${lineNum}`);
      }
      const bits = sizeToBits(op.size);
      if (cpu === 'x86_64' && bits === 32) {
        throw new Error(`64-bit Long Mode (x86-64) mimarisinde 32-bit yazmaç (${op.name}) doğrudan POP edilemez; 64-bit yazmaç kullanın, satır: ${lineNum}`);
      }
      return {
        opcodeBytes: [0x58 + (op.regIndex & 7)],
        bodyBytes: [],
        opBits: bits,
        isStackOrBranchOp: true,
        rex: { B: op.regIndex >= 8 },
      };
    }

    if (op.kind === 'MEMORY') {
      if (op.size === 'BYTE') {
        throw new Error(`Byte boyutu yığından POP edilemez, satır: ${lineNum}`);
      }
      const m = this.encodeModRM(0, op, ctx, cpu, lineNum);
      return {
        opcodeBytes: [0x8F],
        bodyBytes: m.bytes,
        opBits: op.size ? sizeToBits(op.size) : undefined,
        isStackOrBranchOp: true,
        rex: m.rex,
        ripFixup: m.ripFixup,
        addrBits: m.addrBits,
      };
    }

    throw new Error(`Geçersiz POP operandı, satır: ${lineNum}`);
  }

  // --- CALL / RET / RETF / JMP ---
  private static encodeCall(
    ops: Operand[],
    ctx: EncodeContext,
    cpu: CpuArch,
    lineNum: number
  ): RawEncodeResult {
    if (ops.length !== 1) throw new Error(`CALL 1 operand bekler, satır: ${lineNum}`);
    const op = ops[0];
    const wb = getCpuSpec(cpu).wordBits;

    if (op.kind === 'FAR_POINTER') {
      if (cpu === 'x86_64') {
        throw new Error(`Doğrudan FAR CALL (0x9A) komutu 64-bit Long Mode (x86-64) mimarisinde kaldırılmıştır, satır: ${lineNum}`);
      }
      const seg = this.resolveImm(op.segment, ctx, lineNum) & 0xFFFF;
      const off = this.resolveImm(op.offset, ctx, lineNum);
      if (wb === 16) {
        return { opcodeBytes: [0x9A], bodyBytes: [...emitLe16(off), ...emitLe16(seg)] };
      }
      return { opcodeBytes: [0x9A], bodyBytes: [...emitLe32(off), ...emitLe16(seg)], opBits: 32 };
    }

    if (op.kind === 'IMMEDIATE') {
      const target = this.resolveImm(op, ctx, lineNum);
      if (wb === 16) {
        const rel16 = (target - (ctx.currentAddr + 3)) & 0xFFFF;
        return { opcodeBytes: [0xE8], bodyBytes: emitLe16(rel16) };
      }
      const rel32 = target - (ctx.currentAddr + 5);
      return { opcodeBytes: [0xE8], bodyBytes: emitLe32(rel32), isStackOrBranchOp: true };
    }

    if (this.isGpr(op) && op.size !== 'BYTE') {
      const m = this.encodeModRM(2, op, ctx, cpu, lineNum);
      return { opcodeBytes: [0xFF], bodyBytes: m.bytes, opBits: sizeToBits(op.size), isStackOrBranchOp: true, rex: m.rex };
    }

    if (op.kind === 'MEMORY') {
      const regExt = op.isFar ? 3 : 2;
      const m = this.encodeModRM(regExt, op, ctx, cpu, lineNum);
      return { opcodeBytes: [0xFF], bodyBytes: m.bytes, isStackOrBranchOp: true, rex: m.rex, ripFixup: m.ripFixup, addrBits: m.addrBits };
    }

    throw new Error(`Geçersiz CALL hedefi, satır: ${lineNum}`);
  }

  private static encodeRet(ops: Operand[], ctx: EncodeContext, lineNum: number): RawEncodeResult {
    if (ops.length === 0) return { opcodeBytes: [0xC3], bodyBytes: [], isStackOrBranchOp: true };
    if (ops.length === 1 && ops[0].kind === 'IMMEDIATE') {
      const imm = this.resolveImm(ops[0], ctx, lineNum);
      return { opcodeBytes: [0xC2], bodyBytes: emitLe16(imm), isStackOrBranchOp: true };
    }
    throw new Error(`Geçersiz RET operandı, satır: ${lineNum}`);
  }

  private static encodeRetf(ops: Operand[], ctx: EncodeContext, lineNum: number): RawEncodeResult {
    if (ops.length === 0) return { opcodeBytes: [0xCB], bodyBytes: [] };
    if (ops.length === 1 && ops[0].kind === 'IMMEDIATE') {
      const imm = this.resolveImm(ops[0], ctx, lineNum);
      return { opcodeBytes: [0xCA], bodyBytes: emitLe16(imm) };
    }
    throw new Error(`Geçersiz RETF operandı, satır: ${lineNum}`);
  }

  private static encodeJMP(
    ops: Operand[],
    ctx: EncodeContext,
    cpu: CpuArch,
    lineNum: number
  ): RawEncodeResult {
    if (ops.length !== 1) throw new Error(`JMP 1 operand bekler, satır: ${lineNum}`);
    const op = ops[0];
    const wb = getCpuSpec(cpu).wordBits;

    if (op.kind === 'FAR_POINTER') {
      if (cpu === 'x86_64') {
        throw new Error(`Doğrudan FAR JMP (0xEA) komutu 64-bit Long Mode (x86-64) mimarisinde kaldırılmıştır, satır: ${lineNum}`);
      }
      const seg = this.resolveImm(op.segment, ctx, lineNum) & 0xFFFF;
      const off = this.resolveImm(op.offset, ctx, lineNum);
      if (wb === 16) {
        return { opcodeBytes: [0xEA], bodyBytes: [...emitLe16(off), ...emitLe16(seg)] };
      }
      return { opcodeBytes: [0xEA], bodyBytes: [...emitLe32(off), ...emitLe16(seg)], opBits: 32 };
    }

    if (op.kind === 'IMMEDIATE') {
      const target = this.resolveImm(op, ctx, lineNum);
      if (op.jumpHint === 'SHORT') {
        const rel8 = target - (ctx.currentAddr + 2);
        if (ctx.isPass2 && (rel8 < -128 || rel8 > 127)) {
          throw new Error(`JMP SHORT hedefi menzil dışında (rel=${rel8}, -128..127), satır: ${lineNum}`);
        }
        return { opcodeBytes: [0xEB], bodyBytes: [rel8 & 0xFF], isStackOrBranchOp: true };
      }
      if (wb === 16) {
        const rel16 = (target - (ctx.currentAddr + 3)) & 0xFFFF;
        return { opcodeBytes: [0xE9], bodyBytes: emitLe16(rel16) };
      }
      const rel32 = target - (ctx.currentAddr + 5);
      return { opcodeBytes: [0xE9], bodyBytes: emitLe32(rel32), isStackOrBranchOp: true };
    }

    if (this.isGpr(op) && op.size !== 'BYTE') {
      const m = this.encodeModRM(4, op, ctx, cpu, lineNum);
      return { opcodeBytes: [0xFF], bodyBytes: m.bytes, opBits: sizeToBits(op.size), isStackOrBranchOp: true, rex: m.rex };
    }

    if (op.kind === 'MEMORY') {
      const regExt = op.isFar ? 5 : 4;
      const m = this.encodeModRM(regExt, op, ctx, cpu, lineNum);
      return { opcodeBytes: [0xFF], bodyBytes: m.bytes, isStackOrBranchOp: true, rex: m.rex, ripFixup: m.ripFixup, addrBits: m.addrBits };
    }

    throw new Error(`Geçersiz JMP operandı, satır: ${lineNum}`);
  }

  // --- Jcc / JCXZ / JECXZ / JRCXZ / LOOP ---
  private static encodeJcc(
    shortOpcode: number,
    ops: Operand[],
    ctx: EncodeContext,
    cpu: CpuArch,
    lineNum: number
  ): RawEncodeResult {
    if (ops.length !== 1 || ops[0].kind !== 'IMMEDIATE') {
      throw new Error(`Koşullu atlama komutu 1 etiket/hedef bekler, satır: ${lineNum}`);
    }
    const op = ops[0];
    const target = this.resolveImm(op, ctx, lineNum);

    if (op.jumpHint === 'NEAR') {
      if (!isCpuAtLeast(cpu, '80386')) {
        throw new Error(`Yakın koşullu atlama (Jcc NEAR rel16/32) en az ${getCpuSpec('80386').label} gerektirir, satır: ${lineNum}`);
      }
      const rel32 = target - (ctx.currentAddr + 6);
      return {
        opcodeBytes: [0x0F, 0x80 + (shortOpcode & 0x0F)],
        bodyBytes: emitLe32(rel32),
        isStackOrBranchOp: true,
      };
    }

    const rel = target - (ctx.currentAddr + 2);
    if (ctx.isPass2 && (rel < -128 || rel > 127)) {
      throw new Error(`Jump out of range (rel=${rel}, -128..127 sınırını aşıyor; 80386+ üzerinde NEAR kullanabilirsiniz) satır: ${lineNum}`);
    }
    return {
      opcodeBytes: [shortOpcode],
      bodyBytes: [rel & 0xFF],
      isStackOrBranchOp: true,
    };
  }

  private static encodeCountJump(
    kind: 'JCXZ' | 'JECXZ' | 'JRCXZ',
    ops: Operand[],
    ctx: EncodeContext,
    cpu: CpuArch,
    lineNum: number
  ): RawEncodeResult {
    if (ops.length !== 1 || ops[0].kind !== 'IMMEDIATE') {
      throw new Error(`${kind} 1 hedef etiket bekler, satır: ${lineNum}`);
    }
    const wb = getCpuSpec(cpu).wordBits;
    const addrBits: 16 | 32 | 64 = kind === 'JCXZ' ? 16 : kind === 'JECXZ' ? 32 : 64;
    if (kind === 'JECXZ' && wb === 16) {
      // On 16-bit CPU (though gated to 80386+ in isaSpec), no 32-bit addr override needed on >=386
    }
    const needs67 = (cpu === 'x86_64' && addrBits === 32) || (wb === 32 && addrBits === 16);
    const instLen = needs67 ? 3 : 2;
    const target = this.resolveImm(ops[0], ctx, lineNum);
    const rel = target - (ctx.currentAddr + instLen);
    if (ctx.isPass2 && (rel < -128 || rel > 127)) {
      throw new Error(`${kind} hedefi menzil dışında (rel=${rel}, -128..127), satır: ${lineNum}`);
    }
    return {
      opcodeBytes: [0xE3],
      bodyBytes: [rel & 0xFF],
      addrBits,
      isStackOrBranchOp: true,
    };
  }

  private static encodeShortRel(
    opcode: number,
    ops: Operand[],
    ctx: EncodeContext,
    lineNum: number
  ): RawEncodeResult {
    if (ops.length !== 1 || ops[0].kind !== 'IMMEDIATE') {
      throw new Error(`Döngü komutu 1 hedef etiket bekler, satır: ${lineNum}`);
    }
    const target = this.resolveImm(ops[0], ctx, lineNum);
    const rel = target - (ctx.currentAddr + 2);
    if (ctx.isPass2 && (rel < -128 || rel > 127)) {
      throw new Error(`Jump out of range (rel=${rel}, -128..127 sınırını aşıyor) satır: ${lineNum}`);
    }
    return {
      opcodeBytes: [opcode],
      bodyBytes: [rel & 0xFF],
      isStackOrBranchOp: true,
    };
  }

  // --- LDS / LES / LFS / LGS / LSS ---
  private static encodePointerLoad(
    opcodeBytes: number[],
    ops: Operand[],
    ctx: EncodeContext,
    cpu: CpuArch,
    lineNum: number
  ): RawEncodeResult {
    if (ops.length !== 2) throw new Error(`Komut 2 operand bekler, satır: ${lineNum}`);
    const [dest, src] = ops;
    if (!this.isGpr(dest) || dest.size === 'BYTE') {
      throw new Error(`Hedef 16/32/64-bit genel yazmaç olmalıdır, satır: ${lineNum}`);
    }
    if (src.kind !== 'MEMORY') {
      throw new Error(`Kaynak bellek göstericisi olmalıdır, satır: ${lineNum}`);
    }
    const m = this.encodeModRM(dest, src, ctx, cpu, lineNum);
    return {
      opcodeBytes,
      bodyBytes: m.bytes,
      opBits: sizeToBits(dest.size),
      rex: m.rex,
      ripFixup: m.ripFixup,
      addrBits: m.addrBits,
    };
  }

  // --- IN / OUT ---
  private static encodeIN(ops: Operand[], ctx: EncodeContext, lineNum: number): RawEncodeResult {
    if (ops.length !== 2) throw new Error(`IN 2 operand bekler (örn: IN AL, 20h veya IN AX, DX), satır: ${lineNum}`);
    const [dest, src] = ops;
    if (dest.kind !== 'REGISTER' || (dest.name !== 'AL' && dest.name !== 'AX' && dest.name !== 'EAX')) {
      throw new Error(`IN komutunda hedef sadece AL, AX veya EAX olabilir, satır: ${lineNum}`);
    }
    const bits = sizeToBits(dest.size);
    const isWide = bits >= 16;

    if (src.kind === 'REGISTER' && src.name === 'DX') {
      return { opcodeBytes: [isWide ? 0xED : 0xEC], bodyBytes: [], opBits: bits };
    }
    if (src.kind === 'IMMEDIATE') {
      const port = this.resolveImm(src, ctx, lineNum);
      if (port < 0 || port > 0xFF) {
        throw new Error(`Port numarası 0-255 aralığında olmalıdır (0x00-0xFF), satır: ${lineNum}`);
      }
      return { opcodeBytes: [isWide ? 0xE5 : 0xE4], bodyBytes: [port & 0xFF], opBits: bits };
    }
    throw new Error(`Geçersiz IN port operandı, satır: ${lineNum}`);
  }

  private static encodeOUT(ops: Operand[], ctx: EncodeContext, lineNum: number): RawEncodeResult {
    if (ops.length !== 2) throw new Error(`OUT 2 operand bekler (örn: OUT 20h, AL veya OUT DX, AX), satır: ${lineNum}`);
    const [dest, src] = ops;
    if (src.kind !== 'REGISTER' || (src.name !== 'AL' && src.name !== 'AX' && src.name !== 'EAX')) {
      throw new Error(`OUT komutunda kaynak sadece AL, AX veya EAX olabilir, satır: ${lineNum}`);
    }
    const bits = sizeToBits(src.size);
    const isWide = bits >= 16;

    if (dest.kind === 'REGISTER' && dest.name === 'DX') {
      return { opcodeBytes: [isWide ? 0xEF : 0xEE], bodyBytes: [], opBits: bits };
    }
    if (dest.kind === 'IMMEDIATE') {
      const port = this.resolveImm(dest, ctx, lineNum);
      if (port < 0 || port > 0xFF) {
        throw new Error(`Port numarası 0-255 aralığında olmalıdır (0x00-0xFF), satır: ${lineNum}`);
      }
      return { opcodeBytes: [isWide ? 0xE7 : 0xE6], bodyBytes: [port & 0xFF], opBits: bits };
    }
    throw new Error(`Geçersiz OUT port operandı, satır: ${lineNum}`);
  }

  // --- INT ---
  private static encodeINT(ops: Operand[], ctx: EncodeContext, lineNum: number): RawEncodeResult {
    if (ops.length !== 1 || ops[0].kind !== 'IMMEDIATE') {
      throw new Error(`INT kesme numarası bekler, satır: ${lineNum}`);
    }
    const num = this.resolveImm(ops[0], ctx, lineNum);
    if (num === 3) {
      return { opcodeBytes: [0xCC], bodyBytes: [] };
    }
    return { opcodeBytes: [0xCD], bodyBytes: [num & 0xFF] };
  }
}
