/**
 * Komut kılavuzu için sözdizimi dönüştürücü (T-7c).
 * Kılavuz örnekleri Intel/MASM yazımındadır; bu modül aynı kodu
 * MASM, TASM, NASM ve GAS (simülatörün kabul ettiği .intel_syntax biçimi) ile
 * bilgi amaçlı AT&T yazımına çevirir.
 */
import type { AsmSyntax } from '../cpu/isaSpec.js';

export type ManualSyntax = AsmSyntax | 'att';

export const MANUAL_SYNTAX_LABELS: Record<ManualSyntax, string> = {
  masm: 'MASM',
  tasm: 'TASM',
  nasm: 'NASM',
  gas: 'GAS',
  att: 'AT&T',
};

/** Sekmenin altında gösterilen kısa fark açıklaması. */
export const MANUAL_SYNTAX_HINTS: Record<ManualSyntax, string> = {
  masm: 'Intel sırası (hedef, kaynak). Boyut BYTE PTR / WORD PTR ile, onaltılık sayılar 0FFh biçiminde.',
  tasm: 'MASM uyumlu modda MASM ile aynı yazılır; fark yalnızca IDEAL modda ve direktiflerde görülür.',
  nasm: 'PTR yazılmaz (BYTE [BX]); segment önekleri köşeli parantez içine alınır ([ES:DI]); OFFSET yerine etiket adı yazılır.',
  gas: "GNU as, .intel_syntax noprefix modunda: Intel sırası, küçük harf, 0x ile onaltılık, PTR yok. Gerçek GNU as'ta ORG yerine .org, DB/DW yerine .byte/.word yazılır; simülatör ORG/DB biçimini bekler.",
  att: 'Klasik AT&T: işlenen sırası ters (kaynak, hedef), yazmaçlar %ax, sabitler $0x10, bellek ofset(taban,indis,ölçek), boyut eki movb/movw. Simülatör bu yazımı derlemez.',
};

const REGS_8 = ['AL', 'AH', 'BL', 'BH', 'CL', 'CH', 'DL', 'DH', 'SPL', 'BPL', 'SIL', 'DIL'];
const REGS_16 = ['AX', 'BX', 'CX', 'DX', 'SI', 'DI', 'BP', 'SP', 'IP'];
const REGS_32 = ['EAX', 'EBX', 'ECX', 'EDX', 'ESI', 'EDI', 'EBP', 'ESP', 'EIP'];
const REGS_64 = ['RAX', 'RBX', 'RCX', 'RDX', 'RSI', 'RDI', 'RBP', 'RSP', 'RIP'];
const SEG_REGS = ['CS', 'DS', 'ES', 'SS', 'FS', 'GS'];
const MISC_REGS = ['CR0', 'CR2', 'CR3', 'CR4', 'MSW'];
for (let i = 8; i <= 15; i++) {
  REGS_64.push(`R${i}`);
  REGS_32.push(`R${i}D`);
  REGS_16.push(`R${i}W`);
  REGS_8.push(`R${i}B`);
}
const ALL_REGS = new Set([...REGS_8, ...REGS_16, ...REGS_32, ...REGS_64, ...SEG_REGS, ...MISC_REGS]);

const SIZE_SUFFIX: Record<string, string> = { BYTE: 'b', WORD: 'w', DWORD: 'l', QWORD: 'q', FWORD: 'l', TBYTE: 't' };

const BRANCH_MNEMONICS = /^(J[A-Z]{1,4}|JMP|CALL|LOOP[A-Z]*|JCXZ|JECXZ|JRCXZ)$/;

const DIRECTIVES_GAS: Record<string, string> = {
  ORG: '.org',
  DB: '.byte',
  DW: '.word',
  DD: '.long',
  DQ: '.quad',
};

function isReg(tok: string): boolean {
  return ALL_REGS.has(tok.toUpperCase());
}

/** 0FFh / 1010b / 'A' / 123 → sayı biçimini hedef sözdizimine çevirir. */
function convertNumber(tok: string, style: 'intel' | 'c'): string {
  const hex = /^([0-9][0-9A-F]*)H$/i.exec(tok);
  if (hex) {
    if (style === 'intel') return tok;
    const digits = hex[1].replace(/^0+(?=[0-9A-F])/i, '');
    return `0x${digits.toUpperCase()}`;
  }
  const bin = /^([01]+)B$/i.exec(tok);
  if (bin && style === 'c') return `0b${bin[1]}`;
  return tok;
}

/** Bir metin parçasındaki sayıları dönüştürür (tırnak içini atlar). */
function convertNumbersIn(text: string, style: 'intel' | 'c'): string {
  return text.replace(/'[^']*'|"[^"]*"|\b[0-9][0-9A-Fa-f]*[HhBb]?\b/g, (m) =>
    m.startsWith("'") || m.startsWith('"') ? m : convertNumber(m, style)
  );
}

/** Virgülleri yalnızca en üst düzeyde böler (köşeli parantez ve tırnak içini korur). */
function splitOperands(s: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let quote: string | null = null;
  let cur = '';
  for (const ch of s) {
    if (quote) {
      cur += ch;
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === "'" || ch === '"') { quote = ch; cur += ch; continue; }
    if (ch === '[' || ch === '(') depth++;
    if (ch === ']' || ch === ')') depth--;
    if (ch === ',' && depth === 0) { out.push(cur.trim()); cur = ''; continue; }
    cur += ch;
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}

/** Satırı kod ve yorum olarak ayırır (tırnak içindeki ';' korunur). */
function splitComment(line: string): [string, string] {
  let quote: string | null = null;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (quote) { if (ch === quote) quote = null; continue; }
    if (ch === "'" || ch === '"') { quote = ch; continue; }
    if (ch === ';') return [line.slice(0, i), line.slice(i + 1)];
  }
  return [line, ''];
}

interface MemOperand {
  size?: string;       // BYTE / WORD / ...
  segment?: string;    // ES ...
  inner: string;       // köşeli parantez içi (yoksa çıplak sembol)
  bracketed: boolean;
}

function parseMemory(op: string): MemOperand | null {
  let s = op.trim();
  let size: string | undefined;
  const sizeM = /^(BYTE|WORD|DWORD|QWORD|FWORD|TBYTE)\s+(?:PTR\s+)?(.*)$/i.exec(s);
  if (sizeM) { size = sizeM[1].toUpperCase(); s = sizeM[2].trim(); }
  let segment: string | undefined;
  const segOut = /^(CS|DS|ES|SS|FS|GS)\s*:\s*(.*)$/i.exec(s);
  if (segOut) { segment = segOut[1].toUpperCase(); s = segOut[2].trim(); }
  const br = /^\[(.*)\]$/.exec(s);
  if (br) {
    let inner = br[1].trim();
    const segIn = /^(CS|DS|ES|SS|FS|GS)\s*:\s*(.*)$/i.exec(inner);
    if (segIn) { segment = segIn[1].toUpperCase(); inner = segIn[2].trim(); }
    return { size, segment, inner, bracketed: true };
  }
  if (size || segment) return { size, segment, inner: s, bracketed: false };
  return null;
}

type Target = 'masm' | 'nasm' | 'gas' | 'att';

function lower(s: string): string {
  return s.replace(/'[^']*'|"[^"]*"|[^'"]+/g, (m) => (m.startsWith("'") || m.startsWith('"') ? m : m.toLowerCase()));
}

function formatIntelOperand(op: string, target: 'nasm' | 'gas'): string {
  const mem = parseMemory(op);
  let out: string;
  if (mem) {
    const seg = mem.segment ? `${mem.segment}:` : '';
    const inner = convertNumbersIn(mem.inner, 'c');
    const size = mem.size ? `${mem.size} ` : '';
    out = `${size}[${seg}${inner}]`;
  } else {
    out = convertNumbersIn(op.replace(/\bOFFSET\s+/i, ''), 'c');
    out = out.replace(/\b(SHORT|NEAR|FAR)\s+PTR\s+/i, '$1 ');
  }
  void target;
  return lower(out);
}

/** AT&T bellek işleneni: disp(base,index,scale) */
function formatAttMemory(mem: MemOperand): string {
  const seg = mem.segment ? `%${mem.segment.toLowerCase()}:` : '';
  if (!mem.bracketed) {
    return `${seg}${convertNumbersIn(mem.inner, 'c').toLowerCase()}`;
  }
  const terms = mem.inner.replace(/\s+/g, '').replace(/-/g, '+-').split('+').filter(Boolean);
  let base = '';
  let index = '';
  let scale = '';
  const disp: string[] = [];
  for (const t of terms) {
    const scaled = /^([A-Z0-9]+)\*([1248])$/i.exec(t) || /^([1248])\*([A-Z0-9]+)$/i.exec(t);
    if (scaled) {
      const [a, b] = [scaled[1], scaled[2]];
      if (isReg(a)) { index = a; scale = b; } else { index = b; scale = a; }
      continue;
    }
    if (isReg(t)) {
      if (!base) base = t; else index = t;
      continue;
    }
    disp.push(convertNumber(t.replace(/^-/, ''), 'c').replace(/^/, t.startsWith('-') ? '-' : ''));
  }
  const d = disp.join('+').replace(/\+-/g, '-').toLowerCase();
  if (!base && !index) return `${seg}${d || '0'}`;
  const parts = [base ? `%${base.toLowerCase()}` : ''];
  if (index) parts.push(`%${index.toLowerCase()}`);
  if (scale) parts.push(scale);
  return `${seg}${d}(${parts.join(',')})`;
}

function formatAttOperand(op: string, isBranch: boolean): { text: string; size?: string } {
  const mem = parseMemory(op);
  if (mem) {
    const text = formatAttMemory(mem);
    return { text: isBranch ? `*${text}` : text, size: mem.size };
  }
  const t = op.trim();
  if (isReg(t)) return { text: `${isBranch ? '*' : ''}%${t.toLowerCase()}` };
  const noOffset = t.replace(/\bOFFSET\s+/i, '');
  const branchTarget = t.replace(/^(SHORT|NEAR\s+PTR|FAR\s+PTR|NEAR|FAR)\s+/i, '');
  if (isBranch) return { text: convertNumbersIn(branchTarget, 'c').toLowerCase() };
  // Sabit veya OFFSET etiket → $ öneki
  if (/^[0-9'"-]/.test(noOffset) || /\bOFFSET\b/i.test(t)) {
    return { text: `$${convertNumbersIn(noOffset, 'c').toLowerCase()}` };
  }
  // Çıplak sembol (MASM'de değişken = bellek)
  return { text: noOffset.toLowerCase() };
}

function convertCode(code: string, target: Target): string {
  const trimmed = code.trim();
  if (!trimmed) return code;
  const indent = /^\s*/.exec(code)?.[0] ?? '';

  // Etiket
  let label = '';
  let rest = trimmed;
  const lab = /^([A-Za-z_.@?$][\w.@?$]*)\s*:\s*(.*)$/.exec(trimmed);
  if (lab && !isReg(lab[1]) && !/^(CS|DS|ES|SS|FS|GS)$/i.test(lab[1])) {
    label = lab[1];
    rest = lab[2];
  }
  const labelOut = label ? (target === 'masm' ? `${label}:` : `${label.toLowerCase()}:`) : '';
  if (!rest) return indent + labelOut;

  // Önekler (REP, LOCK...)
  const prefixes: string[] = [];
  let m: RegExpExecArray | null;
  while ((m = /^(REP|REPE|REPZ|REPNE|REPNZ|LOCK)\s+(.*)$/i.exec(rest))) {
    prefixes.push(m[1]);
    rest = m[2];
  }

  const sp = /^(\S+)\s*(.*)$/.exec(rest)!;
  let mnemonic = sp[1];
  const operandText = sp[2];
  const upperMn = mnemonic.toUpperCase();

  if (target !== 'masm') {
    const mark = target === 'att' ? '#' : ';';
    const note = (text: string) => `${indent}${mark} ${text}`;
    const upperRest = rest.toUpperCase();

    // MASM/TASM yapı direktifleri
    const proc = /^([A-Za-z_][\w]*)\s+PROC\b/i.exec(rest);
    if (proc) return `${indent}${proc[1].toLowerCase()}:   ${mark} (MASM: ${rest.trim()})`;
    const endp = /^([A-Za-z_][\w]*)\s+ENDP\b/i.exec(rest);
    if (endp) return note(`${endp[1].toLowerCase()} yordamının sonu (MASM: ENDP)`);
    if (/^[A-Za-z_][\w]*\s+(SEGMENT|ENDS)\b/i.test(rest) || /^(ASSUME|END)\b/i.test(upperRest) || /^\.(MODEL|STACK)\b/i.test(upperRest)) {
      return note(`${rest.trim()}  — MASM/TASM'a özgü, bu sözdiziminde gerekmez`);
    }
    if (/^\.(DATA|CODE)\b/i.test(upperRest)) {
      const sec = /^\.DATA/i.test(upperRest) ? '.data' : '.text';
      return target === 'nasm' ? `${indent}section ${sec}` : note(`${rest.trim()}  — GAS'ta ${sec} bölümü`);
    }

    // DUP → TIMES:  AD DB 10 DUP(0)
    const dup = /^([A-Za-z_][\w]*)\s+(DB|DW|DD|DQ)\s+(\w+)\s+DUP\s*\(([^)]*)\)\s*$/i.exec(rest);
    if (dup && target !== 'att') {
      const [, name, dir, count, val] = dup;
      const v = val.trim() === '?' ? '0' : convertNumbersIn(val.trim(), 'c');
      return `${indent}${name.toLowerCase()}: times ${convertNumbersIn(count, 'c')} ${dir.toLowerCase()} ${v}`;
    }
    if (dup) {
      const [, name, dir, count, val] = dup;
      return `${indent}${name.toLowerCase()}: .fill ${convertNumbersIn(count, 'c')}, ${({ DB: 1, DW: 2, DD: 4, DQ: 8 } as Record<string, number>)[dir.toUpperCase()]}, ${val.trim() === '?' ? '0' : convertNumbersIn(val.trim(), 'c')}`;
    }
  }

  // Veri tanımı: AD DB ...  (ad + direktif)
  const dataDef = /^([A-Za-z_][\w]*)\s+(DB|DW|DD|DQ|EQU)\s+(.*)$/i.exec(rest);
  if (dataDef && target !== 'masm') {
    const [, name, dir, vals] = dataDef;
    const d = dir.toUpperCase();
    if (target === 'nasm' || target === 'gas') return `${indent}${labelOut}${name.toLowerCase()} ${d.toLowerCase()} ${convertNumbersIn(vals, 'c')}`;
    if (d === 'EQU') return `${indent}.equ ${name.toLowerCase()}, ${convertNumbersIn(vals, 'c')}`;
    return `${indent}${name.toLowerCase()}: ${DIRECTIVES_GAS[d]} ${convertNumbersIn(vals, 'c').replace(/'/g, '"')}`;
  }

  if (target === 'masm') return code;

  // Direktifler
  if (DIRECTIVES_GAS[upperMn] && !isReg(upperMn)) {
    if (target === 'nasm' || target === 'gas') return `${indent}${labelOut}${upperMn.toLowerCase()} ${convertNumbersIn(operandText, 'c')}`.trimEnd();
    return `${indent}${labelOut}${DIRECTIVES_GAS[upperMn]} ${convertNumbersIn(operandText, 'c').replace(/'/g, '"')}`.trimEnd();
  }

  const ops = operandText ? splitOperands(operandText) : [];
  const isBranch = BRANCH_MNEMONICS.test(upperMn);
  const pre = prefixes.length ? prefixes.map((p) => p.toLowerCase()).join(' ') + ' ' : '';

  if (target === 'nasm' || target === 'gas') {
    const outOps = ops.map((o) => formatIntelOperand(o, target));
    const line = `${pre}${mnemonic.toLowerCase()}${outOps.length ? ' ' + outOps.join(', ') : ''}`;
    return `${indent}${labelOut ? labelOut + ' ' : ''}${line}`;
  }

  // AT&T
  const far = ops.length === 1 && /^FAR\s+PTR\b/i.test(ops[0]);
  const att = ops.map((o) => formatAttOperand(o, isBranch));
  let suffix = '';
  const sized = att.find((a) => a.size);
  if (sized?.size && SIZE_SUFFIX[sized.size] && !att.some((a, i) => isReg(ops[i]))) {
    suffix = SIZE_SUFFIX[sized.size];
  }
  if (far && (upperMn === 'JMP' || upperMn === 'CALL')) mnemonic = upperMn === 'JMP' ? 'ljmp' : 'lcall';
  if (upperMn === 'RETF') mnemonic = 'lret';
  const ordered = att.map((a) => a.text).reverse();
  const line = `${pre}${mnemonic.toLowerCase()}${suffix}${ordered.length ? ' ' + ordered.join(', ') : ''}`;
  return `${indent}${labelOut ? labelOut + ' ' : ''}${line}`;
}

/** Intel/MASM yazımındaki örnek kodu hedef sözdizimine çevirir. */
export function convertExample(code: string, target: ManualSyntax): string {
  if (target === 'masm' || target === 'tasm') return code;
  const commentMark = target === 'att' ? '#' : ';';
  return code
    .split('\n')
    .map((line) => {
      const [codePart, comment] = splitComment(line);
      const converted = codePart.trim() ? convertCode(codePart.replace(/\s+$/, ''), target as Target) : codePart.replace(/\s+$/, '');
      if (!comment) return converted;
      const pad = codePart.length > 0 && /\s$/.test(codePart) ? codePart.match(/\s*$/)![0] : (converted ? ' ' : '');
      return `${converted}${pad}${commentMark}${comment}`;
    })
    .join('\n');
}

/**
 * Segment adlarını değer olarak kullanan (SEGMENT/ENDS yapılı) örnekler yalnız MASM/TASM'a özgüdür;
 * NASM/GAS düz modelinde birebir karşılığı yoktur.
 */
export function isMasmOnlyExample(code: string): boolean {
  return /^\s*[A-Za-z_]\w*\s+SEGMENT\b/im.test(code);
}
