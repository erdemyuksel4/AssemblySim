import { Token, Lexer } from './lexer.js';
import { Operand, OperandParser, type OperandSymbols } from './operands.js';
import type { CpuArch } from '../cpu/isaSpec.js';

export type DirectiveType =
  | 'ORG'
  | 'DB'
  | 'DW'
  | 'DD'
  | 'DQ'
  | 'DT'
  | 'EQU'
  | 'PROC'
  | 'ENDP'
  | 'MODEL'
  | 'STACK'
  | 'DATA'
  | 'CODE'
  | 'ASSUME'
  | 'END'
  | 'TIMES'
  | 'SEGMENT'
  | 'ENDS';

export interface DupItem {
  count: number;
  values: (number | bigint | string)[];
}

export interface LabelItem {
  label: string;
}

export interface FloatItem {
  /** Ondalıklı sabit metni (işaret dahil), ör. "-3.14" */
  float: string;
}

export type DataItem = number | bigint | string | DupItem | LabelItem | FloatItem;

export interface ParsedInstruction {
  mnemonic: string;
  operands: Operand[];
  prefixBytes?: number[];
  prefixes?: string[];
}

export interface ParsedDirective {
  type: DirectiveType;
  items: DataItem[];
  orgValue?: number;
  equValue?: number;
  equBigValue?: bigint;
  timesTokens?: Token[];
  innerType?: 'DB' | 'DW' | 'DD' | 'DQ' | 'DT';
}

export interface ParsedLine {
  lineNumber: number;
  label?: string;
  directive?: ParsedDirective;
  instruction?: ParsedInstruction;
}

const LABELED_DIRECTIVES = new Set([
  'DB', 'DW', 'DD', 'DQ', 'DT', 'EQU', 'PROC', 'ENDP', 'SEGMENT', 'ENDS',
]);

const DATA_DIRECTIVES = new Set(['DB', 'DW', 'DD', 'DQ', 'DT']);

const PREFIX_MAP: Record<string, number> = {
  LOCK: 0xF0,
  REP: 0xF3,
  REPE: 0xF3,
  REPZ: 0xF3,
  REPNE: 0xF2,
  REPNZ: 0xF2,
};

export class Parser {
  static parseLine(
    lineText: string,
    lineNumber: number,
    cpu: CpuArch = '8086',
    syms?: OperandSymbols
  ): ParsedLine {
    const tokens = Lexer.tokenizeLine(lineText, lineNumber);
    if (tokens.length === 0) {
      return { lineNumber };
    }

    let tokenIdx = 0;
    let label: string | undefined;

    // Pattern 1: IDENTIFIER :
    if (tokens.length >= 2 && tokens[0].type === 'IDENTIFIER' && tokens[1].type === 'COLON') {
      label = tokens[0].text;
      tokenIdx = 2;
    }
    // Pattern 2: IDENTIFIER followed by directive (e.g. DIZI DB ..., VAL DQ 1, MAIN PROC)
    else if (
      tokens.length >= 2 &&
      tokens[0].type === 'IDENTIFIER' &&
      LABELED_DIRECTIVES.has(tokens[1].text.toUpperCase())
    ) {
      label = tokens[0].text;
      tokenIdx = 1;
    }

    if (tokenIdx >= tokens.length) {
      return { lineNumber, label };
    }

    const keyword = tokens[tokenIdx].text.toUpperCase();
    tokenIdx++;

    // ORG directive
    if (keyword === 'ORG') {
      if (tokenIdx >= tokens.length) {
        throw new Error(`ORG direktifinde başlangıç adresi eksik, satır: ${lineNumber}`);
      }
      const numTok = tokens[tokenIdx];
      if (numTok.type !== 'NUMBER' || numTok.value === undefined) {
        throw new Error(`ORG için geçersiz adres değeri, satır: ${lineNumber}`);
      }
      return {
        lineNumber,
        label,
        directive: {
          type: 'ORG',
          items: [],
          orgValue: numTok.value,
        },
      };
    }

    // EQU directive (supports optional +/- sign)
    if (keyword === 'EQU') {
      if (!label) {
        throw new Error(`EQU direktifi bir etiket adı gerektirir, satır: ${lineNumber}`);
      }
      const remaining = tokens.slice(tokenIdx);
      if (remaining.length === 0) {
        throw new Error(`EQU değeri eksik, satır: ${lineNumber}`);
      }
      let sign = 1n;
      let valIdx = 0;
      if (remaining[0].type === 'MINUS') {
        sign = -1n;
        valIdx = 1;
      } else if (remaining[0].type === 'PLUS') {
        valIdx = 1;
      }
      if (valIdx >= remaining.length || remaining[valIdx].type !== 'NUMBER') {
        throw new Error(`EQU sabit bir sayı değeri bekler, satır: ${lineNumber}`);
      }
      const numTok = remaining[valIdx];
      const big = sign * (numTok.bigValue ?? BigInt(numTok.value ?? 0));
      const num = Number(big);
      return {
        lineNumber,
        label,
        directive: {
          type: 'EQU',
          items: [num],
          equValue: num,
          equBigValue: big,
        },
      };
    }

    // PROC / ENDP / SEGMENT / ENDS
    if (keyword === 'PROC' || keyword === 'ENDP' || keyword === 'SEGMENT' || keyword === 'ENDS') {
      return {
        lineNumber,
        label: keyword === 'ENDP' || keyword === 'ENDS' ? undefined : label,
        directive: {
          type: keyword as DirectiveType,
          items: [],
        },
      };
    }

    // Structural MASM/TASM/NASM/GAS directives
    if (['.MODEL', '.STACK', '.DATA', '.CODE', '.TEXT', '.BSS', '.GLOBL', '.GLOBAL', '.INTEL_SYNTAX', 'MODEL', 'STACK', 'ASSUME', 'END', 'BITS', 'SECTION', 'GLOBAL', 'EXTERN'].includes(keyword)) {
      const dirType = (keyword.startsWith('.') ? keyword.slice(1) : keyword) as DirectiveType;
      return {
        lineNumber,
        label,
        directive: {
          type: (['MODEL', 'STACK', 'DATA', 'CODE', 'ASSUME', 'END'].includes(dirType) ? dirType : 'END') as DirectiveType,
          items: [],
        },
      };
    }

    // Data directives: DB, DW, DD, DQ
    if (DATA_DIRECTIVES.has(keyword)) {
      const items = this.parseDataItems(tokens.slice(tokenIdx), lineNumber);
      return {
        lineNumber,
        label,
        directive: {
          type: keyword as DirectiveType,
          items,
        },
      };
    }

    // TIMES directive (e.g. TIMES 510-($-$$) DB 0)
    if (keyword === 'TIMES') {
      const remaining = tokens.slice(tokenIdx);
      const dbIdx = remaining.findIndex(t => DATA_DIRECTIVES.has(t.text.toUpperCase()));
      if (dbIdx === -1) {
        throw new Error(`TIMES sonrasında DB, DW, DD veya DQ direktifi bekleniyor, satır: ${lineNumber}`);
      }
      const timesTokens = remaining.slice(0, dbIdx);
      const innerKeyword = remaining[dbIdx].text.toUpperCase() as 'DB' | 'DW' | 'DD' | 'DQ' | 'DT';
      const items = this.parseDataItems(remaining.slice(dbIdx + 1), lineNumber);
      return {
        lineNumber,
        label,
        directive: {
          type: 'TIMES',
          items,
          timesTokens,
          innerType: innerKeyword,
        },
      };
    }

    // Instruction prefixes: LOCK, REP, REPE, REPZ, REPNE, REPNZ
    const prefixBytes: number[] = [];
    const prefixes: string[] = [];
    let mnemonic = keyword;

    while (mnemonic in PREFIX_MAP) {
      if (tokenIdx >= tokens.length) {
        if (mnemonic === 'LOCK' && prefixBytes.length === 0) {
          // Standalone LOCK instruction on its own line
          return {
            lineNumber,
            label,
            instruction: {
              mnemonic: 'LOCK',
              operands: [],
            },
          };
        }
        throw new Error(`Önek '${mnemonic}' sonrasında komut bekleniyor, satır: ${lineNumber}`);
      }
      prefixBytes.push(PREFIX_MAP[mnemonic]);
      prefixes.push(mnemonic);
      mnemonic = tokens[tokenIdx].text.toUpperCase();
      tokenIdx++;
    }

    const operandTokensList: Token[][] = [];
    let currentOpTokens: Token[] = [];

    for (let i = tokenIdx; i < tokens.length; i++) {
      const tok = tokens[i];
      if (tok.type === 'COMMA') {
        if (currentOpTokens.length > 0) {
          operandTokensList.push(currentOpTokens);
          currentOpTokens = [];
        } else {
          throw new Error(`Beklenmeyen virgül ',', satır: ${lineNumber}`);
        }
      } else {
        currentOpTokens.push(tok);
      }
    }
    if (currentOpTokens.length > 0) {
      operandTokensList.push(currentOpTokens);
    }

    const operands: Operand[] = [];
    for (const opTokens of operandTokensList) {
      operands.push(OperandParser.parse(opTokens, cpu, mnemonic, syms));
    }

    return {
      lineNumber,
      label,
      instruction: {
        mnemonic,
        operands,
        prefixBytes: prefixBytes.length > 0 ? prefixBytes : undefined,
        prefixes: prefixes.length > 0 ? prefixes : undefined,
      },
    };
  }

  private static toScalarValue(big: bigint): number | bigint {
    if (big >= -0x80000000n && big <= 0xFFFFFFFFn) {
      return Number(big);
    }
    return big;
  }

  private static parseDataItems(tokens: Token[], lineNumber: number): DataItem[] {
    const items: DataItem[] = [];
    let i = 0;

    while (i < tokens.length) {
      let sign = 1n;
      if (tokens[i].type === 'MINUS') {
        sign = -1n;
        i++;
      } else if (tokens[i].type === 'PLUS') {
        i++;
      }

      if (i >= tokens.length) {
        throw new Error(`Veri direktifinde eksik değer, satır: ${lineNumber}`);
      }

      const tok = tokens[i];

      if (tok.type === 'STRING') {
        items.push(tok.text);
        i++;
      } else if (tok.type === 'FLOAT') {
        items.push({ float: (sign < 0n ? '-' : '') + tok.text });
        i++;
      } else if (tok.type === 'NUMBER' && tok.value !== undefined) {
        const rawBig = sign * (tok.bigValue ?? BigInt(tok.value));
        if (sign === 1n && i + 1 < tokens.length && tokens[i + 1].text.toUpperCase() === 'DUP') {
          const count = Number(rawBig);
          i += 2;
          if (i >= tokens.length || tokens[i].type !== 'LPAREN') {
            throw new Error(`DUP sonrasında '(' bekleniyor, satır: ${lineNumber}`);
          }
          i++;

          const dupValues: (number | bigint | string)[] = [];
          while (i < tokens.length && tokens[i].type !== 'RPAREN') {
            let innerSign = 1n;
            if (tokens[i].type === 'MINUS') {
              innerSign = -1n;
              i++;
            } else if (tokens[i].type === 'PLUS') {
              i++;
            }
            if (i >= tokens.length) break;
            const innerTok = tokens[i];
            if (innerTok.type === 'NUMBER' && innerTok.value !== undefined) {
              const ib = innerSign * (innerTok.bigValue ?? BigInt(innerTok.value));
              dupValues.push(this.toScalarValue(ib));
            } else if (innerTok.type === 'STRING') {
              dupValues.push(innerTok.text);
            } else if (innerTok.text === '?') {
              dupValues.push(0);
            } else if (innerTok.type !== 'COMMA') {
              throw new Error(`DUP içinde geçersiz sembol: ${innerTok.text}, satır: ${lineNumber}`);
            }
            i++;
          }
          if (i >= tokens.length || tokens[i].type !== 'RPAREN') {
            throw new Error(`DUP parantezi ')' kapatılmadı, satır: ${lineNumber}`);
          }
          i++;
          items.push({ count, values: dupValues });
        } else {
          items.push(this.toScalarValue(rawBig));
          i++;
        }
      } else if (tok.type === 'IDENTIFIER' && tok.text !== '?') {
        items.push({ label: tok.text });
        i++;
      } else if (tok.text === '?') {
        items.push(0);
        i++;
      } else {
        throw new Error(`Veri direktifinde beklenmeyen sembol: ${tok.text}, satır: ${lineNumber}`);
      }

      if (i < tokens.length) {
        if (tokens[i].type === 'COMMA') {
          i++;
        } else {
          throw new Error(`Veri elemanları arasında ',' bekleniyor, satır: ${lineNumber}`);
        }
      }
    }

    return items;
  }
}
