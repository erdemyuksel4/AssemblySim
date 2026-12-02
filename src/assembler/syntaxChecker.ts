import {
  type AsmSyntax,
  type CpuArch,
  SYNTAX_SPECS,
  getSupportedSyntaxesForCpu,
} from '../cpu/isaSpec.js';

export interface DetectedSyntaxHint {
  syntax: AsmSyntax;
  reason: string;
}

function stripCommentAndStrings(line: string): string {
  let out = '';
  let inSingle = false;
  let inDouble = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === "'" && !inDouble) {
      inSingle = !inSingle;
      out += ' ';
      continue;
    }
    if (ch === '"' && !inSingle) {
      inDouble = !inDouble;
      out += ' ';
      continue;
    }
    if (!inSingle && !inDouble && ch === ';') {
      break;
    }
    out += (inSingle || inDouble) ? ' ' : ch;
  }
  return out.trim();
}

export function validateLineForSyntax(
  rawLine: string,
  lineNum: number,
  syntax: AsmSyntax,
  _cpu: CpuArch
): void {
  const clean = stripCommentAndStrings(rawLine);
  if (!clean) return;

  const upper = clean.toUpperCase();
  const syntaxName = SYNTAX_SPECS[syntax].shortLabel;

  // GAS-only constructs check (rejected in MASM, TASM, NASM)
  // Note: .DATA is shared by MASM/TASM and GAS, so it is not a GAS-only marker.
  if (syntax !== 'gas') {
    if (/^\.(GLOBL|GLOBAL|INTEL_SYNTAX|ATT_SYNTAX|TEXT|BSS|BYTE|WORD|LONG|QUAD)\b/.test(upper)) {
      throw new Error(`${syntaxName} sözdiziminde GAS direktifi kullanılamaz, satır: ${lineNum}`);
    }
    if (/(^|[\s,])%[ER]?(AX|BX|CX|DX|SI|DI|BP|SP|IP|R[89]|R1[0-5])\b/.test(upper)) {
      throw new Error(`${syntaxName} sözdiziminde AT&T/GAS '%' yazmaç öneki kullanılamaz, satır: ${lineNum}`);
    }
  }

  if (syntax === 'masm' || syntax === 'tasm') {
    if (/^(?:\w+:\s*)?TIMES\b/.test(upper)) {
      throw new Error(`${syntaxName} sözdiziminde 'TIMES' direktifi kullanılamaz (NASM sözdizimidir; MASM/TASM'da DUP kullanın), satır: ${lineNum}`);
    }
    if (/^BITS\s+(16|32|64)\b/.test(upper)) {
      throw new Error(`${syntaxName} sözdiziminde 'BITS' direktifi kullanılamaz (NASM sözdizimidir), satır: ${lineNum}`);
    }
    if (/^SECTION\s+\./.test(upper)) {
      throw new Error(`${syntaxName} sözdiziminde 'SECTION' direktifi kullanılamaz (NASM sözdizimidir; .DATA / .CODE kullanın), satır: ${lineNum}`);
    }
    if (/^(?:\w+:?\s+)?RES[BWDQ]\b/.test(upper)) {
      throw new Error(`${syntaxName} sözdiziminde 'RESB/RESW/RESD/RESQ' kullanılamaz (NASM sözdizimidir; DB/DW ? kullanın), satır: ${lineNum}`);
    }
    if (/\$\$/.test(clean)) {
      throw new Error(`${syntaxName} sözdiziminde '$$' sembolü kullanılamaz (NASM sözdizimidir), satır: ${lineNum}`);
    }
    if (/^(GLOBAL|EXTERN)\b/.test(upper)) {
      throw new Error(`${syntaxName} sözdiziminde '${upper.split(/\s+/)[0]}' direktifi kullanılamaz (NASM sözdizimidir), satır: ${lineNum}`);
    }
  }

  if (syntax === 'nasm') {
    if (/^\.(MODEL|STACK|DATA|CODE)\b/.test(upper) || /^(MODEL|STACK|ASSUME)\b/.test(upper)) {
      const tok = upper.split(/\s+/)[0];
      throw new Error(`NASM sözdiziminde '${tok}' direktifi kullanılamaz (MASM/TASM sözdizimidir), satır: ${lineNum}`);
    }
    if (/^END\s*$/.test(upper) || /^END\s+\w+\s*$/.test(upper)) {
      throw new Error(`NASM sözdiziminde 'END' direktifi kullanılamaz (MASM/TASM sözdizimidir), satır: ${lineNum}`);
    }
    if (/\bPROC\b/.test(upper) || /\bENDP\b/.test(upper) || /\bENDS\b/.test(upper)) {
      throw new Error(`NASM sözdiziminde 'PROC/ENDP/ENDS' kullanılamaz (MASM/TASM sözdizimidir), satır: ${lineNum}`);
    }
    if (/\bOFFSET\b/.test(upper)) {
      throw new Error(`NASM sözdiziminde 'OFFSET' anahtar kelimesi kullanılamaz (doğrudan etiket adını yazın), satır: ${lineNum}`);
    }
    if (/\bPTR\b/.test(upper)) {
      throw new Error(`NASM sözdiziminde 'PTR' anahtar kelimesi kullanılamaz (ör. 'BYTE PTR' yerine 'BYTE' yazın), satır: ${lineNum}`);
    }
    if (/\bDUP\s*\(/.test(upper)) {
      throw new Error(`NASM sözdiziminde 'DUP(...)' kullanılamaz (bunun yerine 'TIMES' kullanın), satır: ${lineNum}`);
    }
  }

  if (syntax === 'gas') {
    if (/^\.(MODEL|STACK|CODE)\b/.test(upper) || /^(ASSUME|END)\b/.test(upper) || /\b(PROC|ENDP|OFFSET|PTR)\b/.test(upper) || /\bDUP\s*\(/.test(upper)) {
      throw new Error(`GAS sözdiziminde MASM/TASM direktif veya anahtar kelimeleri kullanılamaz, satır: ${lineNum}`);
    }
    if (/^TIMES\b/.test(upper) || /^BITS\s+(16|32|64)\b/.test(upper) || /^SECTION\s+\./.test(upper) || /\$\$/.test(clean)) {
      throw new Error(`GAS sözdiziminde NASM direktifleri kullanılamaz, satır: ${lineNum}`);
    }
  }
}

export function detectAlternativeSyntax(
  source: string,
  activeSyntax: AsmSyntax,
  cpu: CpuArch
): DetectedSyntaxHint | undefined {
  const supported = getSupportedSyntaxesForCpu(cpu);
  const scores: Record<AsmSyntax, number> = {
    masm: 0,
    tasm: 0,
    nasm: 0,
    gas: 0,
  };
  const reasons: Record<AsmSyntax, string> = {
    masm: '',
    tasm: '',
    nasm: '',
    gas: '',
  };

  const lines = source.split(/\r?\n/);
  for (const rawLine of lines) {
    const clean = stripCommentAndStrings(rawLine);
    if (!clean) continue;
    const upper = clean.toUpperCase();

    // NASM markers
    if (/^(?:\w+:\s*)?TIMES\b/.test(upper)) {
      scores.nasm += 3;
      reasons.nasm ||= 'TIMES direktifi';
    }
    if (/^BITS\s+(16|32|64)\b/.test(upper)) {
      scores.nasm += 3;
      reasons.nasm ||= 'BITS direktifi';
    }
    if (/^SECTION\s+\./.test(upper)) {
      scores.nasm += 3;
      reasons.nasm ||= 'SECTION direktifi';
    }
    if (/\$\$/.test(clean)) {
      scores.nasm += 2;
      reasons.nasm ||= '$$ sembolü';
    }
    if (/^(?:\w+:?\s+)?RES[BWDQ]\b/.test(upper)) {
      scores.nasm += 3;
      reasons.nasm ||= 'RESB/RESW/RESD direktifi';
    }

    // TASM specific marker
    if (/^IDEAL\b/.test(upper)) {
      scores.tasm += 5;
      reasons.tasm ||= 'IDEAL modu';
    }

    // MASM / TASM markers
    if (/^\.(MODEL|STACK|DATA|CODE)\b/.test(upper)) {
      scores.masm += 3;
      scores.tasm += 2;
      reasons.masm ||= '.MODEL/.DATA/.CODE direktifi';
      reasons.tasm ||= '.MODEL/.DATA/.CODE direktifi';
    }
    if (/^(ASSUME|END)\b/.test(upper) || /\b(PROC|ENDP|ENDS)\b/.test(upper)) {
      scores.masm += 2;
      scores.tasm += 2;
      reasons.masm ||= 'PROC/ENDP/ASSUME/END yapısı';
      reasons.tasm ||= 'PROC/ENDP/ASSUME/END yapısı';
    }
    if (/\b(OFFSET|PTR)\b/.test(upper) || /\bDUP\s*\(/.test(upper)) {
      scores.masm += 2;
      scores.tasm += 2;
      reasons.masm ||= 'OFFSET/PTR/DUP sözdizimi';
      reasons.tasm ||= 'OFFSET/PTR/DUP sözdizimi';
    }

    // GAS markers
    if (/^\.(GLOBL|GLOBAL|INTEL_SYNTAX|ATT_SYNTAX|TEXT|BSS|BYTE|WORD|LONG|QUAD)\b/.test(upper)) {
      scores.gas += 3;
      reasons.gas ||= 'GAS noktalı direktifi';
    }
    if (/(^|[\s,])%[ER]?(AX|BX|CX|DX|SI|DI|BP|SP|IP|R[89]|R1[0-5])\b/.test(upper)) {
      scores.gas += 3;
      reasons.gas ||= 'GAS %yazmaç öneki';
    }
  }

  let best: AsmSyntax | null = null;
  let bestScore = 0;

  for (const candidate of supported) {
    if (candidate === activeSyntax) continue;
    // Do not suggest MASM when TASM is active (or vice versa) on shared directives unless IDEAL is used
    if ((activeSyntax === 'masm' && candidate === 'tasm' && scores.tasm <= scores.masm) ||
        (activeSyntax === 'tasm' && candidate === 'masm')) {
      continue;
    }
    if (scores[candidate] > bestScore) {
      bestScore = scores[candidate];
      best = candidate;
    }
  }

  if (best && bestScore >= 2) {
    return {
      syntax: best,
      reason: reasons[best],
    };
  }
  return undefined;
}
