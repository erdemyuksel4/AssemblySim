import { Token } from './lexer.js';
import { type CpuArch, isCpuAtLeast, getCpuSpec, checkRegisterSupport } from '../cpu/isaSpec.js';

export type OperandSize = 'BYTE' | 'WORD' | 'DWORD' | 'QWORD' | 'FWORD' | 'TBYTE' | 'XMMWORD' | 'YMMWORD';

/** FPU / SIMD yazmaç sınıfı (T-8). GPR, segment ve sistem yazmaçlarında tanımsızdır. */
export type VectorRegClass = 'st' | 'mm' | 'xmm' | 'ymm';

/** Boyut anahtar kelimelerinin eş anlamlıları (NASM/MASM yazımları) */
const SIZE_ALIASES: Record<string, OperandSize> = {
  BYTE: 'BYTE', WORD: 'WORD', DWORD: 'DWORD', QWORD: 'QWORD', FWORD: 'FWORD',
  TBYTE: 'TBYTE', TWORD: 'TBYTE',
  MMWORD: 'QWORD',
  XMMWORD: 'XMMWORD', OWORD: 'XMMWORD', DQWORD: 'XMMWORD',
  YMMWORD: 'YMMWORD', YWORD: 'YMMWORD',
  REAL4: 'DWORD', REAL8: 'QWORD', REAL10: 'TBYTE',
};

/** FPU/SIMD komutları DWORD/QWORD/TBYTE bellek işlenenlerini 8086'dan itibaren kullanabilir (8087 eşlik işlemcisi). */
export function isFpuMnemonic(mnemonic?: string): boolean {
  return Boolean(mnemonic && /^F/.test(mnemonic.toUpperCase()) && mnemonic.toUpperCase() !== 'FAR');
}
export type SegRegName = 'CS' | 'DS' | 'ES' | 'SS' | 'FS' | 'GS';

export interface RegisterOperand {
  kind: 'REGISTER';
  name: string;
  size: OperandSize;
  regIndex: number;
  isSegment: boolean;
  isControl?: boolean;
  isDebug?: boolean;
  isSystem?: boolean;
  isHighByte?: boolean;
  requiresRex?: boolean;
  regClass?: VectorRegClass;
}

export interface ImmediateOperand {
  kind: 'IMMEDIATE';
  value?: number;
  bigValue?: bigint;
  label?: string;
  disp: number;
  dispBig?: bigint;
  isOffset: boolean;
  size?: OperandSize;
  jumpHint?: 'SHORT' | 'NEAR';
}

export interface AddrRegRef {
  name: string;
  index: number; // 0..15
  bits: 32 | 64;
}

export interface ScaledIndexRef extends AddrRegRef {
  scale: 1 | 2 | 4 | 8;
  explicitScale: boolean;
}

export interface MemoryOperand {
  kind: 'MEMORY';
  size?: OperandSize;
  isFar?: boolean;
  jumpHint?: 'SHORT' | 'NEAR';
  addrSize?: 16 | 32 | 64;
  baseReg?: 'BX' | 'BP';
  indexReg?: 'SI' | 'DI';
  baseRegEx?: AddrRegRef;
  indexRegEx?: ScaledIndexRef;
  usedRegs?: string[];
  hasScaledIndex?: boolean;
  isRipRelative?: boolean;
  usedRelKeyword?: boolean;
  disp: number;
  dispBig?: bigint;
  label?: string;
  segmentOverride?: SegRegName;
  modrm?: {
    mod: number;
    rm: number;
    dispBytes: number;
  };
}

export interface FarPointerOperand {
  kind: 'FAR_POINTER';
  segment: ImmediateOperand;
  offset: ImmediateOperand;
}

export type Operand = RegisterOperand | ImmediateOperand | MemoryOperand | FarPointerOperand;

const REG8_LEGACY: Record<string, { idx: number; high?: boolean }> = {
  AL: { idx: 0 }, CL: { idx: 1 }, DL: { idx: 2 }, BL: { idx: 3 },
  AH: { idx: 4, high: true }, CH: { idx: 5, high: true }, DH: { idx: 6, high: true }, BH: { idx: 7, high: true },
};

const REG8_REX: Record<string, number> = {
  SPL: 4, BPL: 5, SIL: 6, DIL: 7,
  R8B: 8, R9B: 9, R10B: 10, R11B: 11, R12B: 12, R13B: 13, R14B: 14, R15B: 15,
};

const REG16_NAMES: Record<string, number> = {
  AX: 0, CX: 1, DX: 2, BX: 3, SP: 4, BP: 5, SI: 6, DI: 7,
  R8W: 8, R9W: 9, R10W: 10, R11W: 11, R12W: 12, R13W: 13, R14W: 14, R15W: 15,
};

const REG32_NAMES: Record<string, number> = {
  EAX: 0, ECX: 1, EDX: 2, EBX: 3, ESP: 4, EBP: 5, ESI: 6, EDI: 7,
  R8D: 8, R9D: 9, R10D: 10, R11D: 11, R12D: 12, R13D: 13, R14D: 14, R15D: 15,
};

const REG64_NAMES: Record<string, number> = {
  RAX: 0, RCX: 1, RDX: 2, RBX: 3, RSP: 4, RBP: 5, RSI: 6, RDI: 7,
  R8: 8, R9: 9, R10: 10, R11: 11, R12: 12, R13: 13, R14: 14, R15: 15,
};

export const SEG_NAMES: Record<SegRegName, number> = {
  ES: 0, CS: 1, SS: 2, DS: 3, FS: 4, GS: 5,
};

const CR_NAMES: Record<string, number> = {
  CR0: 0, CR2: 2, CR3: 3, CR4: 4,
};

const DR_NAMES: Record<string, number> = {
  DR0: 0, DR1: 1, DR2: 2, DR3: 3, DR6: 6, DR7: 7,
};

const SYSTEM_REG_NAMES = new Set([
  'IP', 'EIP', 'RIP', 'FLAGS', 'EFLAGS', 'RFLAGS', 'MSW', 'GDTR', 'IDTR', 'LDTR', 'TR',
]);

const SIZE_KEYWORDS = new Set(Object.keys(SIZE_ALIASES));

function tryParseVectorRegister(u: string): RegisterOperand | null {
  let m = /^ST([0-7])?$/.exec(u);
  if (m) {
    const idx = m[1] ? Number(m[1]) : 0;
    return { kind: 'REGISTER', name: `ST${idx}`, size: 'TBYTE', regIndex: idx, isSegment: false, regClass: 'st' };
  }
  m = /^MM([0-7])$/.exec(u);
  if (m) return { kind: 'REGISTER', name: u, size: 'QWORD', regIndex: Number(m[1]), isSegment: false, regClass: 'mm' };
  m = /^XMM([0-9]|1[0-5])$/.exec(u);
  if (m) {
    const idx = Number(m[1]);
    return { kind: 'REGISTER', name: u, size: 'XMMWORD', regIndex: idx, isSegment: false, regClass: 'xmm', requiresRex: idx >= 8 };
  }
  m = /^YMM([0-9]|1[0-5])$/.exec(u);
  if (m) {
    const idx = Number(m[1]);
    return { kind: 'REGISTER', name: u, size: 'YMMWORD', regIndex: idx, isSegment: false, regClass: 'ymm', requiresRex: idx >= 8 };
  }
  return null;
}

function tryParseRegister(name: string): RegisterOperand | null {
  const u = name.toUpperCase();
  const vec = tryParseVectorRegister(u);
  if (vec) return vec;
  if (u in REG8_LEGACY) {
    const info = REG8_LEGACY[u];
    return {
      kind: 'REGISTER',
      name: u,
      size: 'BYTE',
      regIndex: info.idx,
      isSegment: false,
      isHighByte: Boolean(info.high),
    };
  }
  if (u in REG8_REX) {
    return {
      kind: 'REGISTER',
      name: u,
      size: 'BYTE',
      regIndex: REG8_REX[u],
      isSegment: false,
      requiresRex: true,
    };
  }
  if (u in REG16_NAMES) {
    const idx = REG16_NAMES[u];
    return {
      kind: 'REGISTER',
      name: u,
      size: 'WORD',
      regIndex: idx,
      isSegment: false,
      requiresRex: idx >= 8,
    };
  }
  if (u in REG32_NAMES) {
    const idx = REG32_NAMES[u];
    return {
      kind: 'REGISTER',
      name: u,
      size: 'DWORD',
      regIndex: idx,
      isSegment: false,
      requiresRex: idx >= 8,
    };
  }
  if (u in REG64_NAMES) {
    const idx = REG64_NAMES[u];
    return {
      kind: 'REGISTER',
      name: u,
      size: 'QWORD',
      regIndex: idx,
      isSegment: false,
      requiresRex: idx >= 8,
    };
  }
  if (u in SEG_NAMES) {
    return {
      kind: 'REGISTER',
      name: u,
      size: 'WORD',
      regIndex: SEG_NAMES[u as SegRegName],
      isSegment: true,
    };
  }
  if (u in CR_NAMES) {
    return {
      kind: 'REGISTER',
      name: u,
      size: 'DWORD',
      regIndex: CR_NAMES[u],
      isSegment: false,
      isControl: true,
    };
  }
  if (u in DR_NAMES) {
    return {
      kind: 'REGISTER',
      name: u,
      size: 'DWORD',
      regIndex: DR_NAMES[u],
      isSegment: false,
      isDebug: true,
    };
  }
  if (SYSTEM_REG_NAMES.has(u)) {
    return {
      kind: 'REGISTER',
      name: u,
      size: u === 'RIP' || u === 'RFLAGS' ? 'QWORD' : u === 'EIP' || u === 'EFLAGS' ? 'DWORD' : 'WORD',
      regIndex: 0,
      isSegment: false,
      isSystem: true,
    };
  }
  return null;
}

/** Operand çözümünde gereken, kaynak genelinden toplanan sembol bilgisi */
export interface OperandSymbols {
  /** MASM/TASM veri etiketleri (büyük harf) → DB/DW/DD... tanımından gelen boyut */
  dataLabels?: ReadonlyMap<string, OperandSize>;
  /** EQU sabitleri (büyük harf) */
  constants?: ReadonlyMap<string, bigint>;
}

/** Hedefi her zaman göreli adres olan dallanmalar (koşullu atlama ve döngüler) */
function isRelativeBranch(mnemonic?: string): boolean {
  return Boolean(mnemonic && (/^LOOP/.test(mnemonic) || (/^J/.test(mnemonic) && mnemonic !== 'JMP')));
}

export class OperandParser {
  static parse(tokens: Token[], cpu: CpuArch = '8086', mnemonic?: string, syms: OperandSymbols = {}): Operand {
    if (tokens.length === 0) {
      throw new Error('Boş operand');
    }

    let tokenIdx = 0;
    let sizeOverride: OperandSize | undefined;
    let isFar = false;
    let jumpHint: 'SHORT' | 'NEAR' | undefined;
    let segOverride: SegRegName | undefined;

    const firstWord = tokens[0].text.toUpperCase();
    if (firstWord === 'FAR') {
      isFar = true;
      tokenIdx = (tokens.length > 1 && tokens[1].text.toUpperCase() === 'PTR') ? 2 : 1;
    } else if (firstWord === 'SHORT' || firstWord === 'NEAR') {
      jumpHint = firstWord as 'SHORT' | 'NEAR';
      tokenIdx = (tokens.length > 1 && tokens[1].text.toUpperCase() === 'PTR') ? 2 : 1;
    } else if (SIZE_KEYWORDS.has(firstWord)) {
      if (tokens.length > 1 && tokens[1].text.toUpperCase() === 'PTR') {
        sizeOverride = SIZE_ALIASES[firstWord];
        tokenIdx = 2;
      } else if (
        tokens.length > 1 &&
        (tokens[1].type === 'LBRACKET' || (tokens[1].text.toUpperCase() in SEG_NAMES))
      ) {
        sizeOverride = SIZE_ALIASES[firstWord];
        tokenIdx = 1;
      }
    }

    // ST(i) yazımı (MASM/TASM): ST ( 3 )
    if (
      tokens.length === 4 && tokens[0].text.toUpperCase() === 'ST' && tokens[1].type === 'LPAREN' &&
      tokens[2].type === 'NUMBER' && tokens[3].type === 'RPAREN'
    ) {
      const n = Number(tokens[2].value ?? tokens[2].text);
      if (!(n >= 0 && n <= 7)) throw new Error(`Geçersiz FPU yığın yazmacı ST(${tokens[2].text}); 0..7 olmalı`);
      return { kind: 'REGISTER', name: `ST${n}`, size: 'TBYTE', regIndex: n, isSegment: false, regClass: 'st' };
    }

    // Validate size specifier against active CPU architecture immediately
    // (FPU komutlarında DWORD/QWORD/TBYTE 8087 ile 8086'dan itibaren geçerlidir)
    if (isFpuMnemonic(mnemonic)) {
      // denetim yok
    } else if (sizeOverride === 'DWORD' && !isCpuAtLeast(cpu, '80386') && (mnemonic === 'CALL' || mnemonic === 'JMP')) {
      // 16-bit MASM/TASM: CALL/JMP DWORD PTR [m] = uzak dolaylı (seg:off) dal — 8086'da geçerli
      isFar = true;
    } else if (sizeOverride === 'DWORD' || sizeOverride === 'FWORD') {
      if (!isCpuAtLeast(cpu, '80386')) {
        const activeSpec = getCpuSpec(cpu);
        const minSpec = getCpuSpec('80386');
        throw new Error(`'${sizeOverride} PTR' boyut belirteci seçili işlemci mimarisinde (${activeSpec.label}) mevcut değildir! Bu özellik en az ${minSpec.label} gerektirir.`);
      }
    } else if (sizeOverride === 'QWORD') {
      if (!isCpuAtLeast(cpu, 'pentium')) {
        const activeSpec = getCpuSpec(cpu);
        const minSpec = getCpuSpec('pentium');
        throw new Error(`'QWORD PTR' boyut belirteci seçili işlemci mimarisinde (${activeSpec.label}) mevcut değildir! Bu özellik en az ${minSpec.label} gerektirir.`);
      }
    }

    // Segment override before brackets: CS:[...], FS:[...], etc.
    if (tokenIdx < tokens.length - 1 && tokens[tokenIdx + 1].type === 'COLON') {
      const segName = tokens[tokenIdx].text.toUpperCase();
      if (segName in SEG_NAMES) {
        segOverride = segName as SegRegName;
        tokenIdx += 2;
      }
    }

    const remaining = tokens.slice(tokenIdx);
    if (remaining.length === 0) {
      throw new Error('Boyut/segment belirtecinden sonra operand eksik');
    }

    // Far pointer immediate: seg:off (e.g. 1000h:0000h or 0F000h:0E05Bh)
    if (remaining[0].type !== 'LBRACKET') {
      const colonIdx = remaining.findIndex(t => t.type === 'COLON');
      if (colonIdx !== -1) {
        const segTokens = remaining.slice(0, colonIdx);
        const offTokens = remaining.slice(colonIdx + 1);
        if (segTokens.length === 0 || offTokens.length === 0) {
          throw new Error('Geçersiz far adres formatı (beklenen: segment:ofset)');
        }
        return {
          kind: 'FAR_POINTER',
          segment: this.parseImmediateExpression(segTokens, syms),
          offset: this.parseImmediateExpression(offTokens, syms),
        };
      }
    }

    // Single register check (when not bracketed)
    if (remaining.length === 1 && remaining[0].type === 'IDENTIFIER') {
      const reg = tryParseRegister(remaining[0].text);
      if (reg) {
        const regCheck = checkRegisterSupport(reg.name, cpu);
        if (!regCheck.ok && regCheck.error) {
          throw new Error(regCheck.error);
        }
        return reg;
      }
    }

    // Memory operand: enclosed in [...]
    if (remaining[0].type === 'LBRACKET') {
      return this.parseMemory(remaining, sizeOverride, segOverride, isFar, jumpHint, cpu);
    }

    // Check for OFFSET keyword
    if (remaining[0].text.toUpperCase() === 'OFFSET') {
      if (remaining.length < 2) {
        throw new Error('OFFSET sonrasında etiket veya ifade bekleniyor');
      }
      const expr = this.parseImmediateExpression(remaining.slice(1), syms);
      expr.isOffset = true;
      const wb = getCpuSpec(cpu).wordBits;
      expr.size = sizeOverride || (wb === 64 ? 'QWORD' : wb === 32 ? 'DWORD' : 'WORD');
      return expr;
    }

    // Immediate expression or label
    const imm = this.parseImmediateExpression(remaining, syms);

    // MASM/TASM: çıplak veri etiketi (X, X+2, ES:X, WORD PTR X) bellek içeriğidir; adres için OFFSET X
    const dataSize = imm.label ? syms.dataLabels?.get(imm.label.toUpperCase()) : undefined;
    if (dataSize && !isFar && !jumpHint && !isRelativeBranch(mnemonic)) {
      const isBranch = mnemonic === 'CALL' || mnemonic === 'JMP';
      // DB etiketine CALL/JMP doğrudan dallanma olarak kalır
      if (!isBranch || sizeOverride || dataSize !== 'BYTE') {
        // Adres yükleyen komutlarda tanımdan gelen boyut anlamsızdır
        const isAddressLoad = mnemonic === 'LEA' || mnemonic === 'LDS' || mnemonic === 'LES';
        const size = sizeOverride ?? (isAddressLoad ? undefined : dataSize);
        // 16-bit kodda DWORD değişken üzerinden CALL/JMP uzak dolaylıdır
        const farIndirect = isBranch && size === 'DWORD' && getCpuSpec(cpu).wordBits === 16;
        const at = remaining[0];
        const synth = (type: Token['type'], text: string, bigValue?: bigint): Token =>
          ({ type, text, bigValue, line: at.line, col: at.col });
        const disp = imm.dispBig ?? 0n;
        const magnitude = disp < 0n ? -disp : disp;
        return this.parseMemory(
          [
            synth('LBRACKET', '['),
            synth('IDENTIFIER', imm.label!),
            disp < 0n ? synth('MINUS', '-') : synth('PLUS', '+'),
            synth('NUMBER', String(magnitude), magnitude),
            synth('RBRACKET', ']'),
          ],
          size, segOverride, farIndirect, undefined, cpu
        );
      }
    }

    if (sizeOverride) imm.size = sizeOverride;
    if (jumpHint) imm.jumpHint = jumpHint;
    return imm;
  }

  private static parseMemory(
    tokens: Token[],
    size?: OperandSize,
    segOverride?: SegRegName,
    isFar?: boolean,
    jumpHint?: 'SHORT' | 'NEAR',
    cpu: CpuArch = '8086'
  ): MemoryOperand {
    if (tokens[0].type !== 'LBRACKET' || tokens[tokens.length - 1].type !== 'RBRACKET') {
      throw new Error('Bellek operandı köşeli parantez [...] içinde olmalıdır');
    }

    let inner = tokens.slice(1, -1);
    if (inner.length === 0) {
      throw new Error('Boş bellek parantezi []');
    }

    // Segment override inside brackets: [ES:0050h], [FS:EBX+4]
    if (inner.length >= 2 && inner[1].type === 'COLON') {
      const segName = inner[0].text.toUpperCase();
      if (segName in SEG_NAMES) {
        segOverride = segName as SegRegName;
        inner = inner.slice(2);
      }
    }

    if (segOverride) {
      const segCheck = checkRegisterSupport(segOverride, cpu);
      if (!segCheck.ok && segCheck.error) {
        throw new Error(segCheck.error);
      }
    }

    const usedRegs: string[] = [];
    if (segOverride) usedRegs.push(segOverride);

    let isRipRelative = false;
    let usedRelKeyword = false;

    // [REL label + disp]
    if (inner.length >= 1 && inner[0].type === 'IDENTIFIER' && inner[0].text.toUpperCase() === 'REL') {
      isRipRelative = true;
      usedRelKeyword = true;
      inner = inner.slice(1);
      if (inner.length === 0) {
        throw new Error('[REL ...] sonrasında etiket veya ofset bekleniyor');
      }
    }

    interface RegTerm {
      name: string;
      bits: 16 | 32 | 64;
      index: number;
      scale: number;
      explicitScale: boolean;
    }

    const regTerms: RegTerm[] = [];
    let dispBig = 0n;
    let label: string | undefined;
    let hasScaledIndex = false;

    let sign = 1n;
    let i = 0;

    const classifyAddrReg = (rawName: string): { name: string; bits: 16 | 32 | 64; index: number } | null => {
      const u = rawName.toUpperCase();
      if (u === 'RIP') {
        return { name: 'RIP', bits: 64, index: -1 };
      }
      if (u in REG64_NAMES) {
        return { name: u, bits: 64, index: REG64_NAMES[u] };
      }
      if (u in REG32_NAMES) {
        return { name: u, bits: 32, index: REG32_NAMES[u] };
      }
      if (u in REG16_NAMES) {
        return { name: u, bits: 16, index: REG16_NAMES[u] };
      }
      if (u in REG8_LEGACY || u in REG8_REX || u in SEG_NAMES || u in CR_NAMES || u in DR_NAMES || SYSTEM_REG_NAMES.has(u)) {
        const rc = checkRegisterSupport(u, cpu);
        if (!rc.ok && rc.error) throw new Error(rc.error);
        throw new Error(`Bellek adreslemede [${u}] yazmacı kullanılamaz!`);
      }
      return null;
    };

    while (i < inner.length) {
      const tok = inner[i];
      if (tok.type === 'PLUS') {
        sign = 1n;
        i++;
        continue;
      }
      if (tok.type === 'MINUS') {
        sign = -1n;
        i++;
        continue;
      }

      // Pattern A: NUMBER * REG (e.g. 4 * ESI)
      if (
        tok.type === 'NUMBER' &&
        i + 2 < inner.length &&
        inner[i + 1].type === 'MULTIPLY' &&
        inner[i + 2].type === 'IDENTIFIER'
      ) {
        const regInfo = classifyAddrReg(inner[i + 2].text);
        if (regInfo) {
          if (sign < 0n) {
            throw new Error(`Bellek adreslemede yazmaç çıkarılamaz (-${regInfo.name})`);
          }
          const scale = Number(tok.bigValue ?? BigInt(tok.value ?? 1));
          hasScaledIndex = true;
          usedRegs.push(regInfo.name);
          regTerms.push({
            name: regInfo.name,
            bits: regInfo.bits,
            index: regInfo.index,
            scale,
            explicitScale: true,
          });
          sign = 1n;
          i += 3;
          continue;
        }
      }

      if (tok.type === 'IDENTIFIER') {
        const regInfo = classifyAddrReg(tok.text);
        if (regInfo) {
          if (sign < 0n) {
            throw new Error(`Bellek adreslemede yazmaç çıkarılamaz (-${regInfo.name})`);
          }
          let scale = 1;
          let explicitScale = false;
          if (i + 2 < inner.length && inner[i + 1].type === 'MULTIPLY' && inner[i + 2].type === 'NUMBER') {
            scale = Number(inner[i + 2].bigValue ?? BigInt(inner[i + 2].value ?? 1));
            explicitScale = true;
            hasScaledIndex = true;
            i += 3;
          } else {
            i++;
          }

          usedRegs.push(regInfo.name);
          if (regInfo.name === 'RIP') {
            if (explicitScale) {
              throw new Error('RIP yazmacı ölçek çarpanı (*scale) ile kullanılamaz');
            }
            isRipRelative = true;
          } else {
            regTerms.push({
              name: regInfo.name,
              bits: regInfo.bits,
              index: regInfo.index,
              scale,
              explicitScale,
            });
          }
          sign = 1n;
          continue;
        }

        // Otherwise label inside brackets
        if (sign < 0n) {
          throw new Error(`Bellek adreslemede etiket çıkarılamaz (-${tok.text})`);
        }
        if (label) {
          throw new Error(`Bellek operandında birden fazla etiket kullanılamaz: ${label} ve ${tok.text}`);
        }
        label = tok.text;
        sign = 1n;
        i++;
        continue;
      }

      if (tok.type === 'NUMBER') {
        const v = tok.bigValue ?? BigInt(tok.value ?? 0);
        dispBig += sign * v;
        sign = 1n;
        i++;
        continue;
      }

      throw new Error(`Bellek adreslemede beklenmeyen ifade: '${tok.text}'`);
    }

    // 1. Validate RIP-relative addressing against active CPU
    if (isRipRelative) {
      if (cpu !== 'x86_64') {
        const activeSpec = getCpuSpec(cpu);
        const minSpec = getCpuSpec('x86_64');
        throw new Error(`RIP-bağıl ([RIP+...] / [REL ...]) bellek adresleme seçili işlemci mimarisinde (${activeSpec.label}) mevcut değildir! Bu adresleme modu yalnızca ${minSpec.label} gerektirir.`);
      }
      if (regTerms.length > 0) {
        throw new Error('RIP-bağıl adresleme başka taban/indeks yazmaçlarıyla birleştirilemez');
      }
      const dispNum = Number(BigInt.asIntN(32, dispBig));
      return {
        kind: 'MEMORY',
        size,
        isFar: isFar || undefined,
        jumpHint,
        addrSize: 64,
        usedRegs,
        isRipRelative: true,
        usedRelKeyword: usedRelKeyword || undefined,
        disp: dispNum,
        dispBig,
        label,
        segmentOverride: segOverride,
      };
    }

    // 2. Validate SIB scaled indexing against active CPU BEFORE checking 16-bit vs 32-bit
    if (hasScaledIndex && !isCpuAtLeast(cpu, '80386')) {
      const activeSpec = getCpuSpec(cpu);
      const minSpec = getCpuSpec('80386');
      throw new Error(`Ölçekli indeksleme (SIB: *2, *4, *8) seçili işlemci mimarisinde (${activeSpec.label}) mevcut değildir! Bu adresleme modu en az ${minSpec.label} gerektirir.`);
    }

    // 3. Validate all registers inside brackets against active CPU
    for (const rName of usedRegs) {
      const rc = checkRegisterSupport(rName, cpu);
      if (!rc.ok && rc.error) {
        throw new Error(rc.error);
      }
    }

    // Validate scale factors
    for (const rt of regTerms) {
      if (rt.scale !== 1 && rt.scale !== 2 && rt.scale !== 4 && rt.scale !== 8) {
        throw new Error(`Geçersiz SIB ölçek çarpanı (*${rt.scale}); yalnızca 1, 2, 4 veya 8 kullanılabilir.`);
      }
    }

    // No registers: direct [disp] / [label]
    if (regTerms.length === 0) {
      const wb = getCpuSpec(cpu).wordBits;
      const addrSize: 16 | 32 | 64 = wb === 64 ? 64 : wb === 32 ? 32 : 16;
      const dispNum = addrSize === 16
        ? Number(dispBig & 0xFFFFn)
        : Number(BigInt.asIntN(32, dispBig));
      const modrm = addrSize === 16
        ? this.computeModRM(undefined, undefined, Number(dispBig), label !== undefined)
        : undefined;
      return {
        kind: 'MEMORY',
        size,
        isFar: isFar || undefined,
        jumpHint,
        addrSize,
        usedRegs,
        disp: addrSize === 16 ? Number(dispBig) : dispNum,
        dispBig,
        label,
        segmentOverride: segOverride,
        modrm,
      };
    }

    // Ensure all registers in [...] share the same bit width
    const addrBits = regTerms[0].bits;
    for (const rt of regTerms) {
      if (rt.bits !== addrBits) {
        throw new Error(`Bellek adreslemede farklı genişlikteki yazmaçlar karıştırılamaz (${regTerms[0].name} ve ${rt.name}).`);
      }
    }

    // 16-bit addressing mode ([BX], [BP], [SI], [DI])
    if (addrBits === 16) {
      if (cpu === 'x86_64') {
        throw new Error(`64-bit Long Mode (x86-64) mimarisinde 16-bit bellek adresleme ([${regTerms[0].name}]) desteklenmez; 64-bit veya 32-bit yazmaç kullanın.`);
      }
      if (hasScaledIndex) {
        throw new Error(`16-bit yazmaçlarla ([${regTerms[0].name}]) ölçekli SIB indeksleme kullanılamaz; 32-bit (örn: [EBX+ESI*4]) yazmaç kullanın.`);
      }

      let baseReg: 'BX' | 'BP' | undefined;
      let indexReg: 'SI' | 'DI' | undefined;

      for (const rt of regTerms) {
        const u = rt.name;
        if (u === 'BX' || u === 'BP') {
          if (baseReg) throw new Error(`Bellek operandında birden fazla taban yazmacı kullanılamaz: ${baseReg} ve ${u}`);
          baseReg = u;
        } else if (u === 'SI' || u === 'DI') {
          if (indexReg) throw new Error(`Bellek operandında birden fazla indeks yazmacı kullanılamaz: ${indexReg} ve ${u}`);
          indexReg = u;
        } else {
          throw new Error(`8086 mimarisinde [${u}] ile bellek adresleme yapılamaz! Yalnızca [BX], [BP], [SI], [DI] ve bunların kombinasyonları geçerlidir.`);
        }
      }

      const dispNum = Number(dispBig);
      const modrm = this.computeModRM(baseReg, indexReg, dispNum, label !== undefined);
      return {
        kind: 'MEMORY',
        size,
        isFar: isFar || undefined,
        jumpHint,
        addrSize: 16,
        baseReg,
        indexReg,
        usedRegs,
        disp: dispNum,
        dispBig,
        label,
        segmentOverride: segOverride,
        modrm,
      };
    }

    // 32-bit or 64-bit addressing mode (with optional SIB)
    if (regTerms.length > 2) {
      throw new Error('Bellek adreslemede en fazla bir taban (base) ve bir ölçekli indeks (index) yazmacı kullanılabilir.');
    }

    let baseRegEx: AddrRegRef | undefined;
    let indexRegEx: ScaledIndexRef | undefined;

    if (regTerms.length === 1) {
      const r0 = regTerms[0];
      if (r0.explicitScale && r0.scale > 1) {
        if (r0.index === 4) {
          throw new Error(`'${r0.name}' yığın göstericisi SIB indeks yazmacı olarak ölçeklenemez!`);
        }
        indexRegEx = {
          name: r0.name,
          index: r0.index,
          bits: r0.bits as 32 | 64,
          scale: r0.scale as 1 | 2 | 4 | 8,
          explicitScale: true,
        };
      } else {
        baseRegEx = {
          name: r0.name,
          index: r0.index,
          bits: r0.bits as 32 | 64,
        };
      }
    } else {
      // 2 registers
      const [r0, r1] = regTerms;
      if (r0.explicitScale && r1.explicitScale && (r0.scale > 1 || r1.scale > 1)) {
        throw new Error('Bellek adreslemede iki ayrı ölçekli indeks yazmacı kullanılamaz.');
      }

      if (r0.explicitScale && !r1.explicitScale) {
        // [ESI*4 + EBX] -> base = r1, index = r0
        if (r0.index === 4) {
          throw new Error(`'${r0.name}' yığın göstericisi SIB indeks yazmacı olarak kullanılamaz!`);
        }
        baseRegEx = { name: r1.name, index: r1.index, bits: r1.bits as 32 | 64 };
        indexRegEx = { name: r0.name, index: r0.index, bits: r0.bits as 32 | 64, scale: r0.scale as 1 | 2 | 4 | 8, explicitScale: true };
      } else if (!r0.explicitScale && r1.explicitScale) {
        // [EBX + ESI*4] -> base = r0, index = r1
        if (r1.index === 4) {
          throw new Error(`'${r1.name}' yığın göstericisi SIB indeks yazmacı olarak kullanılamaz!`);
        }
        baseRegEx = { name: r0.name, index: r0.index, bits: r0.bits as 32 | 64 };
        indexRegEx = { name: r1.name, index: r1.index, bits: r1.bits as 32 | 64, scale: r1.scale as 1 | 2 | 4 | 8, explicitScale: true };
      } else {
        // Neither has explicit scale: [r0 + r1]
        if (r0.index === 4 && r1.index === 4) {
          throw new Error(`'${r0.name}' iki kez kullanılamaz; ESP/RSP indeks yazmacı olamaz!`);
        }
        if (r1.index === 4) {
          // Swap so ESP/RSP is base and r0 is index*1
          baseRegEx = { name: r1.name, index: r1.index, bits: r1.bits as 32 | 64 };
          indexRegEx = { name: r0.name, index: r0.index, bits: r0.bits as 32 | 64, scale: 1, explicitScale: false };
        } else {
          baseRegEx = { name: r0.name, index: r0.index, bits: r0.bits as 32 | 64 };
          indexRegEx = { name: r1.name, index: r1.index, bits: r1.bits as 32 | 64, scale: 1, explicitScale: false };
        }
      }
    }

    const dispNum = Number(BigInt.asIntN(32, dispBig));
    return {
      kind: 'MEMORY',
      size,
      isFar: isFar || undefined,
      jumpHint,
      addrSize: addrBits as 32 | 64,
      baseRegEx,
      indexRegEx,
      usedRegs,
      hasScaledIndex: hasScaledIndex || undefined,
      disp: dispNum,
      dispBig,
      label,
      segmentOverride: segOverride,
    };
  }

  // Computes 8086 16-bit ModRM parameters
  static computeModRM(
    baseReg?: 'BX' | 'BP',
    indexReg?: 'SI' | 'DI',
    disp: number = 0,
    hasLabel: boolean = false
  ): { mod: number; rm: number; dispBytes: number } {
    if (!baseReg && !indexReg) {
      return { mod: 0, rm: 6, dispBytes: 2 };
    }

    let rm = 0;
    if (baseReg === 'BX' && indexReg === 'SI') rm = 0;
    else if (baseReg === 'BX' && indexReg === 'DI') rm = 1;
    else if (baseReg === 'BP' && indexReg === 'SI') rm = 2;
    else if (baseReg === 'BP' && indexReg === 'DI') rm = 3;
    else if (!baseReg && indexReg === 'SI') rm = 4;
    else if (!baseReg && indexReg === 'DI') rm = 5;
    else if (baseReg === 'BP' && !indexReg) {
      if (disp === 0 && !hasLabel) {
        return { mod: 1, rm: 6, dispBytes: 1 };
      }
      rm = 6;
    } else if (baseReg === 'BX' && !indexReg) {
      rm = 7;
    } else {
      throw new Error(`Geçersiz 16-bit adresleme kombinasyonu: base=${baseReg}, index=${indexReg}`);
    }

    if (hasLabel) {
      return { mod: 2, rm, dispBytes: 2 };
    }

    if (disp === 0 && !(baseReg === 'BP' && !indexReg)) {
      return { mod: 0, rm, dispBytes: 0 };
    }

    if (disp >= -128 && disp <= 127) {
      return { mod: 1, rm, dispBytes: 1 };
    }

    return { mod: 2, rm, dispBytes: 2 };
  }

  /**
   * Sabit ifade: + - * ve parantez. Sonuçta en fazla bir etiket kalabilir (yalnızca toplanarak);
   * çarpılan, çıkarılan ya da ikinci bir etiketin EQU sabiti olması gerekir.
   */
  private static parseImmediateExpression(tokens: Token[], syms: OperandSymbols = {}): ImmediateOperand {
    interface Term { value: bigint; label?: string }
    let pos = 0;

    const constantOf = (label: string) => syms.constants?.get(label.toUpperCase());
    const toConstant = (term: Term, reason: string): bigint => {
      if (term.label === undefined) return term.value;
      const c = constantOf(term.label);
      if (c === undefined) throw new Error(`Sabit ifadede '${term.label}' etiketi ${reason}`);
      return term.value + c;
    };

    const primary = (): Term => {
      const tok = tokens[pos++];
      if (!tok) throw new Error('Sabit ifade eksik');
      if (tok.type === 'NUMBER') return { value: tok.bigValue ?? BigInt(tok.value ?? 0) };
      if (tok.type === 'IDENTIFIER') return { value: 0n, label: tok.text };
      if (tok.type === 'PLUS') return primary();
      if (tok.type === 'MINUS') return { value: -toConstant(primary(), 'çıkarılamaz') };
      if (tok.type === 'LPAREN') {
        const inner = sum();
        if (tokens[pos]?.type !== 'RPAREN') throw new Error("Sabit ifadede ')' eksik");
        pos++;
        return inner;
      }
      throw new Error(`Sabit ifadede beklenmeyen sembol: '${tok.text}'`);
    };

    const product = (): Term => {
      let left = primary();
      while (tokens[pos]?.type === 'MULTIPLY') {
        pos++;
        const right = primary();
        left = { value: toConstant(left, 'çarpılamaz') * toConstant(right, 'çarpılamaz') };
      }
      return left;
    };

    const sum = (): Term => {
      let left = product();
      while (tokens[pos]?.type === 'PLUS' || tokens[pos]?.type === 'MINUS') {
        const minus = tokens[pos++].type === 'MINUS';
        const right = product();
        if (minus) {
          left = { value: left.value - toConstant(right, 'çıkarılamaz'), label: left.label };
        } else if (left.label === undefined || right.label === undefined) {
          left = { value: left.value + right.value, label: left.label ?? right.label };
        } else if (constantOf(right.label) !== undefined) {
          left = { value: left.value + toConstant(right, ''), label: left.label };
        } else if (constantOf(left.label) !== undefined) {
          left = { value: toConstant(left, '') + right.value, label: right.label };
        } else {
          throw new Error(`İfadede birden fazla etiket kullanılamaz: ${left.label} ve ${right.label}`);
        }
      }
      return left;
    };

    const { value: total, label } = sum();
    const rest = tokens[pos];
    if (rest) {
      if (label && rest.type === 'IDENTIFIER') {
        throw new Error(`İfadede birden fazla etiket kullanılamaz: ${label} ve ${rest.text}`);
      }
      throw new Error(`Sabit ifadede beklenmeyen sembol: '${rest.text}'`);
    }

    const isConstant = label === undefined;
    return {
      kind: 'IMMEDIATE',
      value: isConstant ? Number(total) : undefined,
      bigValue: isConstant ? total : undefined,
      label,
      disp: isConstant ? 0 : Number(total),
      dispBig: isConstant ? 0n : total,
      isOffset: false,
    };
  }
}
