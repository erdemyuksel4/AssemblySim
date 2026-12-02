export type TokenType =
  | 'IDENTIFIER'
  | 'NUMBER'
  | 'STRING'
  | 'COMMA'
  | 'COLON'
  | 'LBRACKET'
  | 'RBRACKET'
  | 'PLUS'
  | 'MINUS'
  | 'MULTIPLY'
  | 'LPAREN'
  | 'RPAREN'
  | 'FLOAT';

export interface Token {
  type: TokenType;
  text: string;
  value?: number;
  bigValue?: bigint;
  line: number;
  col: number;
}

export function parseBigNumber(text: string): bigint | null {
  const raw = text.trim();
  const t = raw.toUpperCase();

  // Character literal: 'A' or "A"
  if ((raw.startsWith("'") && raw.endsWith("'")) || (raw.startsWith('"') && raw.endsWith('"'))) {
    if (raw.length === 3) return BigInt(raw.charCodeAt(1));
  }

  // Strip optional numeric underscores when token begins with sign or digit
  const cleaned = /^[+-]?[0-9]/.test(t) ? t.replace(/_/g, '') : t;

  // Binary: e.g. 101B, 11010110B, 0b1010
  if (/^[+-]?[01]+B$/.test(cleaned)) {
    const neg = cleaned.startsWith('-');
    const digits = cleaned.replace(/^[+-]/, '').slice(0, -1);
    const val = BigInt('0b' + digits);
    return neg ? -val : val;
  }
  if (/^[+-]?0B[01]+$/.test(cleaned)) {
    const neg = cleaned.startsWith('-');
    const digits = cleaned.replace(/^[+-]/, '').slice(2);
    const val = BigInt('0b' + digits);
    return neg ? -val : val;
  }

  // Hexadecimal: e.g. 100H, 0FFH, 0000000100002000H, 0x100
  if (/^[+-]?[0-9][0-9A-F]*H$/.test(cleaned)) {
    const neg = cleaned.startsWith('-');
    const digits = cleaned.replace(/^[+-]/, '').slice(0, -1);
    const val = BigInt('0x' + digits);
    return neg ? -val : val;
  }
  if (/^[+-]?0X[0-9A-F]+$/.test(cleaned)) {
    const neg = cleaned.startsWith('-');
    const digits = cleaned.replace(/^[+-]/, '').slice(2);
    const val = BigInt('0x' + digits);
    return neg ? -val : val;
  }

  // Octal: e.g. 77O, 77Q
  if (/^[+-]?[0-7]+[OQ]$/.test(cleaned)) {
    const neg = cleaned.startsWith('-');
    const digits = cleaned.replace(/^[+-]/, '').slice(0, -1);
    const val = BigInt('0o' + digits);
    return neg ? -val : val;
  }

  // Decimal: e.g. 123, -5, +10
  if (/^[+-]?[0-9]+$/.test(cleaned)) {
    return BigInt(cleaned);
  }

  return null;
}

export function parseNumber(text: string): number | null {
  const big = parseBigNumber(text);
  if (big === null) return null;
  return Number(big);
}

export class Lexer {
  static tokenizeLine(lineText: string, lineNum: number): Token[] {
    const tokens: Token[] = [];
    let i = 0;
    const len = lineText.length;

    while (i < len) {
      const ch = lineText[i];

      // Whitespace
      if (ch === ' ' || ch === '\t' || ch === '\r') {
        i++;
        continue;
      }

      // Comment
      if (ch === ';') {
        break; // Ignore rest of line
      }

      // Single-character tokens
      if (ch === ',') { tokens.push({ type: 'COMMA', text: ',', line: lineNum, col: i + 1 }); i++; continue; }
      if (ch === ':') { tokens.push({ type: 'COLON', text: ':', line: lineNum, col: i + 1 }); i++; continue; }
      if (ch === '[') { tokens.push({ type: 'LBRACKET', text: '[', line: lineNum, col: i + 1 }); i++; continue; }
      if (ch === ']') { tokens.push({ type: 'RBRACKET', text: ']', line: lineNum, col: i + 1 }); i++; continue; }
      if (ch === '+') { tokens.push({ type: 'PLUS', text: '+', line: lineNum, col: i + 1 }); i++; continue; }
      if (ch === '-') { tokens.push({ type: 'MINUS', text: '-', line: lineNum, col: i + 1 }); i++; continue; }
      if (ch === '*') { tokens.push({ type: 'MULTIPLY', text: '*', line: lineNum, col: i + 1 }); i++; continue; }
      if (ch === '(') { tokens.push({ type: 'LPAREN', text: '(', line: lineNum, col: i + 1 }); i++; continue; }
      if (ch === ')') { tokens.push({ type: 'RPAREN', text: ')', line: lineNum, col: i + 1 }); i++; continue; }

      // String literal: '...' or "..."
      if (ch === "'" || ch === '"') {
        const quote = ch;
        const startCol = i + 1;
        let str = '';
        i++; // skip open quote
        while (i < len && lineText[i] !== quote) {
          str += lineText[i];
          i++;
        }
        if (i < len && lineText[i] === quote) {
          i++; // skip close quote
        }
        // If length is 1, it can also be treated as a number
        if (str.length === 1) {
          const code = str.charCodeAt(0);
          tokens.push({
            type: 'NUMBER',
            text: `'${str}'`,
            value: code,
            bigValue: BigInt(code),
            line: lineNum,
            col: startCol,
          });
        } else {
          tokens.push({ type: 'STRING', text: str, line: lineNum, col: startCol });
        }
        continue;
      }

      // Identifier or number (supports @DATA, @CODE, labels starting with @ or ., Turkish unicode chars, etc.)
      const startCol = i + 1;
      let word = '';
      while (i < len && /[a-zA-Z0-9_$.?@\u00C0-\u017F]/.test(lineText[i])) {
        word += lineText[i];
        i++;
      }

      // Ondalıklı sabit üssü: 1.5e-3 (işaret karakteri kelimeye dahil değildir)
      if (/^\d+\.\d*[eE]$/.test(word) && i < len && (lineText[i] === '+' || lineText[i] === '-')) {
        word += lineText[i];
        i++;
        while (i < len && /[0-9]/.test(lineText[i])) {
          word += lineText[i];
          i++;
        }
      }
      if (/^\d+\.\d*(?:[eE][+-]?\d+)?$/.test(word)) {
        tokens.push({ type: 'FLOAT', text: word, line: lineNum, col: startCol });
        continue;
      }

      if (word.length > 0) {
        const bigVal = parseBigNumber(word);
        if (bigVal !== null) {
          tokens.push({
            type: 'NUMBER',
            text: word,
            value: Number(bigVal),
            bigValue: bigVal,
            line: lineNum,
            col: startCol,
          });
        } else {
          tokens.push({ type: 'IDENTIFIER', text: word, line: lineNum, col: startCol });
        }
        continue;
      }

      const unhandled = lineText[i];
      i++;
      throw new Error(`Geçersiz karakter '${unhandled}', satır: ${lineNum}, sütun: ${startCol}`);
    }

    return tokens;
  }
}
