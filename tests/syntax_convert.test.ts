import { describe, expect, it } from 'vitest';
import { Assembler } from '../src/assembler/assembler.js';
import { INSTRUCTIONS } from '../src/ui/instructionData.js';
import { convertExample, isMasmOnlyExample } from '../src/ui/syntaxConvert.js';
import { type AsmSyntax, type CpuArch, CPU_ORDER, getSupportedSyntaxesForCpu, isCpuAtLeast } from '../src/cpu/isaSpec.js';

const maxCpu = (a: CpuArch, b: CpuArch): CpuArch => (isCpuAtLeast(a, b) ? a : b);

function wrap(example: string): string {
  return `ORG 100H\n\n${example}\n\nHLT\n`;
}

function assembles(src: string, cpu: CpuArch, syntax: AsmSyntax): string[] {
  try {
    return Assembler.assemble(src, { cpu, syntax, strictSyntax: true, defaultOrigin: 0 }).errors.map((e) => String((e as { message?: string }).message ?? e));
  } catch (err) {
    return [String(err)];
  }
}

/** Sözdizimini destekleyen en düşük işlemci (örneğin kendi gereksinimiyle birlikte). */
function cpuFor(syntax: AsmSyntax, need: CpuArch): CpuArch | null {
  for (const arch of CPU_ORDER) {
    if (isCpuAtLeast(arch, need) && getSupportedSyntaxesForCpu(arch).includes(syntax)) return arch;
  }
  return null;
}

describe('Komut kılavuzu sözdizimi dönüştürücü', () => {
  it('temel Intel → AT&T dönüşümleri', () => {
    expect(convertExample('MOV AX, 1234H', 'att')).toBe('mov $0x1234, %ax');
    expect(convertExample('MOV BYTE PTR [BX], 0AAH', 'att')).toBe('movb $0xaa, (%bx)');
    expect(convertExample('MOV AX, [BX+SI+10H]', 'att')).toBe('mov 0x10(%bx,%si), %ax');
    expect(convertExample('MOV EAX, [EBX+ECX*4+8]', 'att')).toBe('mov 8(%ebx,%ecx,4), %eax');
    expect(convertExample('INT 21H', 'att')).toBe('int $0x21');
    expect(convertExample('JMP ETIKET', 'att')).toBe('jmp etiket');
    expect(convertExample('MOV AL, ES:[DI]  ; yorum', 'att')).toBe('mov %es:(%di), %al  # yorum');
  });

  it('temel Intel → NASM dönüşümleri', () => {
    expect(convertExample('MOV BYTE PTR [BX], 0AAH', 'nasm')).toBe('mov byte [bx], 0xaa');
    expect(convertExample('MOV AL, ES:[DI]', 'nasm')).toBe('mov al, [es:di]');
    expect(convertExample('MOV SI, OFFSET DIZI', 'nasm')).toBe('mov si, dizi');
  });

  it('MASM\'de derlenen her kılavuz örneği NASM ve GAS biçiminde de derlenir', () => {
    const failures: string[] = [];
    let checked = 0;
    for (const inst of INSTRUCTIONS) {
      for (const v of inst.variations) {
        const need = maxCpu(v.minCpu ?? '8086', inst.minCpu ?? '8086');
        const masmCpu = cpuFor('masm', need);
        if (!masmCpu || isMasmOnlyExample(v.example) || assembles(wrap(v.example), masmCpu, 'masm').length) continue;
        for (const syntax of ['nasm', 'gas'] as AsmSyntax[]) {
          const cpu = cpuFor(syntax, need);
          if (!cpu) continue;
          checked++;
          const converted = convertExample(wrap(v.example), syntax);
          const errs = assembles(converted, cpu, syntax);
          if (errs.length) failures.push(`${inst.opcode} [${v.syntax}] ${syntax}@${cpu}: ${errs[0]}\n${converted}`);
        }
      }
    }
    expect(checked).toBeGreaterThan(100);
    expect(failures).toEqual([]);
  });
});
