import * as SF from '../cpu/softfloat80.js';
import { Parser, ParsedLine, ParsedDirective } from './parser.js';
import { Encoder, EncodeContext } from './encoder.js';
import { isFpuMnemonic, type OperandSize, type OperandSymbols } from './operands.js';
import { Lexer } from './lexer.js';
import {
  type AsmSyntax,
  type CpuArch,
  getCpuSpec,
  getDefaultSyntaxForCpu,
  isCpuAtLeast,
} from '../cpu/isaSpec.js';
import {
  validateLineForSyntax,
  detectAlternativeSyntax,
  type DetectedSyntaxHint,
} from './syntaxChecker.js';

export interface AssembleOptions {
  cpu?: CpuArch;
  syntax?: AsmSyntax;
  strictSyntax?: boolean;
  caseSensitiveLabels?: boolean;
  defaultOrigin?: number;
  /** 8086–80386 işlemcilerde harici 8087/287/387 eşlik işlemcisi takılı mı (varsayılan: true) */
  fpuCoprocessor?: boolean;
}

export interface ListingItem {
  line: number;
  addr: number;
  bytes: number[];
}

export interface AsmError {
  line: number;
  message: string;
}

export interface AsmResult {
  origin: number;
  bytes: Uint8Array;
  symbols: Map<string, number>;
  listing: ListingItem[];
  errors: AsmError[];
  detectedOtherSyntax?: DetectedSyntaxHint;
}

const ZERO_BYTE_DIRECTIVES = new Set([
  'ORG', 'EQU', 'PROC', 'ENDP', 'MODEL', 'STACK', 'DATA', 'CODE', 'ASSUME', 'END', 'SEGMENT', 'ENDS',
]);

/** Ondalıklı sabiti DD (float32), DQ (float64) ya da DT (80-bit) baytlarına çevirir. */
function floatBytes(text: string, size: number, lineNum: number): number[] {
  const out: number[] = [];
  if (size === 10) {
    out.push(...Array.from(SF.toBytes(SF.fromDecimalString(text, 64))));
    return out;
  }
  if (size !== 4 && size !== 8) {
    throw new Error(`Ondalıklı sabit (${text}) yalnızca DD, DQ veya DT ile tanımlanabilir, satır: ${lineNum}`);
  }
  const prec = size === 4 ? 24 : 53;
  let bits = SF.toIeee(SF.fromDecimalString(text, prec), size === 4 ? 8 : 11, size === 4 ? 23 : 52, 0);
  for (let i = 0; i < size; i++) { out.push(Number(bits & 0xFFn)); bits >>= 8n; }
  return out;
}

function unitSizeForDirective(dirType: string): number {
  switch (dirType) {
    case 'DT': return 10;
    case 'DQ': return 8;
    case 'DD': return 4;
    case 'DW': return 2;
    default: return 1;
  }
}

const DATA_LABEL_SIZES: Record<string, OperandSize> = {
  DB: 'BYTE', DW: 'WORD', DD: 'DWORD', DQ: 'QWORD', DT: 'TBYTE',
};

/**
 * İleri tanımlar için ön tarama: EQU sabitleri ve (MASM/TASM'da) veri etiketlerinin boyutu.
 * İki noktalı etiket (`X: DB 0`) kod etiketi sayılır. Hatalı satırlar burada atlanır; 1. geçiş raporlar.
 */
function collectOperandSymbols(lines: string[], syntax: AsmSyntax): OperandSymbols {
  const dataLabels = new Map<string, OperandSize>();
  const constants = new Map<string, bigint>();
  const masmLike = syntax === 'masm' || syntax === 'tasm';

  lines.forEach((line, i) => {
    try {
      const tokens = Lexer.tokenizeLine(line, i + 1);
      if (tokens.length < 2 || tokens[0].type !== 'IDENTIFIER') return;
      const name = tokens[0].text.toUpperCase();
      const keyword = tokens[1].text.toUpperCase();
      if (keyword === 'EQU') {
        const value = Parser.parseLine(line, i + 1).directive?.equBigValue;
        if (value !== undefined) constants.set(name, value);
      } else if (masmLike && Object.hasOwn(DATA_LABEL_SIZES, keyword)) {
        dataLabels.set(name, DATA_LABEL_SIZES[keyword]);
      }
    } catch {
      // 1. geçiş aynı hatayı satır numarasıyla bildirir
    }
  });

  return { dataLabels, constants };
}

export class Assembler {
  static assemble(source: string, options?: AssembleOptions): AsmResult {
    const cpu: CpuArch = options?.cpu ?? '8086';
    // No explicit syntax: start from the CPU default, but switch to a clearly
    // detected dialect (e.g. NASM TIMES/$$) instead of rejecting the program.
    let syntax: AsmSyntax = options?.syntax ?? getDefaultSyntaxForCpu(cpu);
    if (!options?.syntax) {
      const autoHint = detectAlternativeSyntax(source, syntax, cpu);
      if (autoHint) syntax = autoHint.syntax;
    }
    const strictSyntax: boolean = options?.strictSyntax ?? true;
    const detectedOtherSyntax = detectAlternativeSyntax(source, syntax, cpu);
    const lines = source.split(/\r?\n/);
    const symbols = new Map<string, number>();
    // Pre-populate standard built-in segment symbols (MASM/TASM compatibility)
    symbols.set('@DATA', 0x0000);
    symbols.set('@CODE', 0x0000);
    symbols.set('@STACK', 0x0000);
    const errors: AsmError[] = [];
    const listing: ListingItem[] = [];

    let origin = options?.defaultOrigin ?? 0x0000;
    const parsedLines: (ParsedLine | null)[] = [];

    // --- PASS 1: Parse, validate directives/ISA, collect labels, calculate addresses ---
    let currentAddr = origin;
    const operandSymbols = collectOperandSymbols(lines, syntax);

    for (let i = 0; i < lines.length; i++) {
      const lineNum = i + 1;
      const rawLine = lines[i];

      try {
        if (strictSyntax) {
          validateLineForSyntax(rawLine, lineNum, syntax, cpu);
        }
        const parsed = Parser.parseLine(rawLine, lineNum, cpu, operandSymbols);
        parsedLines.push(parsed);

        if (parsed.directive) {
          this.validateDirectiveForCpu(parsed.directive, cpu, options?.fpuCoprocessor);
        }

        if (
          parsed.instruction &&
          !isCpuAtLeast(cpu, '80486') &&
          options?.fpuCoprocessor === false &&
          isFpuMnemonic(parsed.instruction.mnemonic) &&
          parsed.instruction.mnemonic.toUpperCase() !== 'WAIT'
        ) {
          throw new Error(
            `'${parsed.instruction.mnemonic.toUpperCase()}' x87 FPU komutu için 80486DX+ seçin veya sağ alttaki '⚙ Araçlar' menüsünden 8087/287/387 Eşlik İşlemcisini açın, satır: ${lineNum}`
          );
        }

        // Handle ORG directive
        if (parsed.directive && parsed.directive.type === 'ORG') {
          if (parsed.directive.orgValue !== undefined) {
            origin = parsed.directive.orgValue;
            currentAddr = origin;
          }
        }

        // Register label or EQU value
        if (parsed.label) {
          const lblName = parsed.label.toUpperCase();
          if (parsed.directive && parsed.directive.type === 'EQU') {
            symbols.set(lblName, parsed.directive.equValue ?? 0);
          } else {
            if (symbols.has(lblName)) {
              errors.push({ line: lineNum, message: `Mükerrer etiket: '${parsed.label}'` });
            } else {
              symbols.set(lblName, currentAddr);
            }
          }
        }

        // Calculate size of directive or instruction
        if (parsed.directive) {
          const size = this.getDirectiveSize(parsed.directive, currentAddr, origin, symbols);
          currentAddr += size;
        } else if (parsed.instruction) {
          const ctx: EncodeContext = {
            currentAddr,
            symbols,
            isPass2: false,
            cpu,
          };
          const enc = Encoder.encode(parsed.instruction, ctx, lineNum);
          currentAddr += enc.length;
        }
      } catch (err: any) {
        errors.push({ line: lineNum, message: err.message || String(err) });
        parsedLines.push(null);
      }
    }

    if (errors.length > 0) {
      return {
        origin,
        bytes: new Uint8Array(0),
        symbols,
        listing: [],
        errors,
        detectedOtherSyntax,
      };
    }

    // --- PASS 2: Generate machine code bytes & listing ---
    currentAddr = origin;
    const emittedBytes: number[] = [];

    for (let i = 0; i < lines.length; i++) {
      const lineNum = i + 1;
      const parsed = parsedLines[i];
      if (!parsed) continue;

      const lineStartAddr = currentAddr;
      const lineBytes: number[] = [];

      try {
        if (parsed.directive) {
          if (parsed.directive.type === 'ORG') {
            if (parsed.directive.orgValue !== undefined) {
              currentAddr = parsed.directive.orgValue;
            }
          } else if (ZERO_BYTE_DIRECTIVES.has(parsed.directive.type)) {
            // Structural directive emits no machine code bytes
          } else {
            const dataBytes = this.generateDirectiveBytes(parsed.directive, symbols, lineNum, currentAddr, origin);
            lineBytes.push(...dataBytes);
            emittedBytes.push(...dataBytes);
            currentAddr += dataBytes.length;
          }
        } else if (parsed.instruction) {
          const ctx: EncodeContext = {
            currentAddr,
            symbols,
            isPass2: true,
            cpu,
          };
          const enc = Encoder.encode(parsed.instruction, ctx, lineNum);
          lineBytes.push(...enc.bytes);
          emittedBytes.push(...enc.bytes);
          currentAddr += enc.length;
        }

        if (lineBytes.length > 0) {
          listing.push({
            line: lineNum,
            addr: lineStartAddr,
            bytes: lineBytes,
          });
        }
      } catch (err: any) {
        errors.push({ line: lineNum, message: err.message || String(err) });
      }
    }

    return {
      origin,
      bytes: new Uint8Array(emittedBytes),
      symbols,
      listing,
      errors,
      detectedOtherSyntax,
    };
  }

  private static validateDirectiveForCpu(directive: ParsedDirective, cpu: CpuArch, fpuCoprocessor?: boolean): void {
    const checkType = directive.type === 'TIMES' ? (directive.innerType ?? 'DB') : directive.type;
    if (checkType === 'DQ' && !isCpuAtLeast(cpu, 'pentium') && fpuCoprocessor !== true) {
      const activeSpec = getCpuSpec(cpu);
      const minSpec = getCpuSpec('pentium');
      throw new Error(`'DQ' (64-bit Quadword) veri direktifi seçili işlemci mimarisinde (${activeSpec.label}) mevcut değildir! Bu direktif en az ${minSpec.label} gerektirir.`);
    }
  }

  private static evaluateTimesCount(
    directive: ParsedDirective,
    currentAddr: number,
    origin: number,
    symbols: Map<string, number>
  ): number {
    const tokens = directive.timesTokens || [];
    if (tokens.length === 0) return 0;

    let pos = 0;

    const parsePrimary = (): number => {
      if (pos >= tokens.length) return 0;
      const tok = tokens[pos];

      if (tok.type === 'LPAREN') {
        pos++;
        const val = parseAddSub();
        if (pos < tokens.length && tokens[pos].type === 'RPAREN') {
          pos++;
        }
        return val;
      }

      if (tok.type === 'NUMBER' && tok.value !== undefined) {
        pos++;
        return tok.value;
      }

      if (tok.type === 'IDENTIFIER') {
        const text = tok.text.toUpperCase();
        pos++;
        if (text === '$') return currentAddr;
        if (text === '$$') return origin;
        if (symbols.has(text)) return symbols.get(text)!;
        return 0;
      }

      pos++;
      return 0;
    };

    const parseMul = (): number => {
      let val = parsePrimary();
      while (pos < tokens.length && tokens[pos].type === 'MULTIPLY') {
        pos++;
        val = val * parsePrimary();
      }
      return val;
    };

    const parseAddSub = (): number => {
      let val = parseMul();
      while (pos < tokens.length && (tokens[pos].type === 'PLUS' || tokens[pos].type === 'MINUS')) {
        const op = tokens[pos].type;
        pos++;
        const nextVal = parseMul();
        if (op === 'PLUS') val += nextVal;
        else val -= nextVal;
      }
      return val;
    };

    const result = parseAddSub();
    return Math.max(0, result);
  }

  private static getDirectiveSize(
    directive: ParsedDirective,
    currentAddr: number = 0,
    origin: number = 0,
    symbols: Map<string, number> = new Map()
  ): number {
    if (ZERO_BYTE_DIRECTIVES.has(directive.type)) return 0;

    const mult = directive.type === 'TIMES'
      ? unitSizeForDirective(directive.innerType ?? 'DB')
      : unitSizeForDirective(directive.type);

    let singleItemsSize = 0;
    for (const item of directive.items) {
      if (typeof item === 'number' || typeof item === 'bigint') {
        singleItemsSize += mult;
      } else if (typeof item === 'string') {
        singleItemsSize += item.length * mult;
      } else if (typeof item === 'object') {
        if ('count' in item && item.count !== undefined) {
          let dupElemLen = 0;
          for (const v of item.values) {
            dupElemLen += typeof v === 'string' ? v.length * mult : mult;
          }
          singleItemsSize += item.count * (dupElemLen || mult);
        } else if ('label' in item) {
          singleItemsSize += mult;
        } else if ('float' in item) {
          singleItemsSize += mult;
        }
      }
    }

    if (directive.type === 'TIMES') {
      const count = this.evaluateTimesCount(directive, currentAddr, origin, symbols);
      return count * (singleItemsSize || mult);
    }

    return singleItemsSize;
  }

  private static generateDirectiveBytes(
    directive: ParsedDirective,
    symbols: Map<string, number>,
    lineNum: number,
    currentAddr: number = 0,
    origin: number = 0
  ): number[] {
    const bytes: number[] = [];
    const mult = directive.type === 'TIMES'
      ? unitSizeForDirective(directive.innerType ?? 'DB')
      : unitSizeForDirective(directive.type);

    const emitVal = (val: number | bigint) => {
      const big = typeof val === 'bigint' ? val : BigInt(Math.trunc(val));
      if (mult === 10) {
        // DT tamsayı: MASM/TASM paketli BCD (18 hane + işaret baytı)
        bytes.push(...SF.toPackedBcd(SF.fromBigInt(big), 0));
        return;
      }
      const u = BigInt.asUintN(mult * 8, big);
      for (let b = 0; b < mult; b++) {
        bytes.push(Number((u >> BigInt(b * 8)) & 0xFFn));
      }
    };

    const emitStr = (str: string) => {
      for (let i = 0; i < str.length; i++) {
        emitVal(str.charCodeAt(i));
      }
    };

    const emitItemsOnce = () => {
      for (const item of directive.items) {
        if (typeof item === 'number' || typeof item === 'bigint') {
          emitVal(item);
        } else if (typeof item === 'string') {
          emitStr(item);
        } else if (typeof item === 'object') {
          if ('count' in item && item.count !== undefined) {
            for (let c = 0; c < item.count; c++) {
              for (const v of item.values) {
                if (typeof v === 'string') emitStr(v);
                else emitVal(v);
              }
            }
          } else if ('float' in item) {
            bytes.push(...floatBytes(item.float, mult, lineNum));
          } else if ('label' in item) {
            const lblUpper = item.label.toUpperCase();
            if (symbols.has(lblUpper)) {
              emitVal(symbols.get(lblUpper)!);
            } else {
              throw new Error(`Tanımsız etiket '${item.label}' satır: ${lineNum}`);
            }
          }
        }
      }
    };

    if (directive.type === 'TIMES') {
      const count = this.evaluateTimesCount(directive, currentAddr, origin, symbols);
      for (let c = 0; c < count; c++) {
        emitItemsOnce();
      }
      return bytes;
    }

    emitItemsOnce();
    return bytes;
  }
}
