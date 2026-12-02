import { describe, it, expect } from 'vitest';
import { Assembler } from '../src/assembler/assembler.js';
import { CPU } from '../src/cpu/cpu.js';
import type { CpuArch } from '../src/cpu/isaSpec.js';

function compileAndStep(code: string, cpuArch: CpuArch, steps = 5): CPU {
  const res = Assembler.assemble(code, { cpu: cpuArch, syntax: 'nasm', strictSyntax: false, defaultOrigin: cpuArch === '8086' || cpuArch === '80186' || cpuArch === '80286' ? 0x100 : 0x1000 });
  if (res.errors.length > 0) {
    throw new Error(`[${cpuArch}] Derleme hatası: ${res.errors.map((e) => e.message).join('; ')}`);
  }
  const cpu = new CPU(cpuArch);
  cpu.loadCOM(Array.from(res.bytes), res.origin);
  for (let i = 0; i < steps; i++) {
    const s = cpu.step();
    if (s.error) throw new Error(`[${cpuArch}] Çalışma hatası: ${s.error}`);
    if (s.halted) break;
  }
  return cpu;
}

describe('ISA Kapsam Doğrulaması (8086 → x86-64)', () => {
  it('8086 + 8087 FPU komutları derlenip adım çalıştırılır', () => {
    const cpu = compileAndStep(`
      ORG 100h
      FINIT
      FLD1
      FLDPI
      FADDP ST(1), ST(0)
      HLT
    `, '8086', 10);
    expect(cpu.halted).toBe(true);
  });

  it('80186 / 80286 / 80386 / 80486 nesil komutları', () => {
    compileAndStep('ORG 100h\nPUSHA\nPOPA\nHLT', '80186', 10);
    compileAndStep('ORG 100h\nSMSW AX\nFSETPM\nHLT', '80286', 10);
    compileAndStep('ORG 1000h\nBSF EAX, EBX\nFINIT\nFLDPI\nFSIN\nHLT', '80386', 10);
    compileAndStep('ORG 1000h\nMOV EAX, 0x12345678\nBSWAP EAX\nHLT', '80486', 10);
  });

  it('Pentium MMX / SSE1 / P6 komutları', () => {
    const cpu = compileAndStep(`
      ORG 1000h
      CPUID
      MOVD MM0, EAX
      EMMS
      ADDPS XMM0, XMM1
      FINIT
      FLD1
      FLDPI
      FCOMI ST(0), ST(1)
      HLT
    `, 'pentium', 20);
    expect(cpu.halted).toBe(true);
  });

  it('x86-64 SSE2–4.2 / AVX2 / FMA / BMI1-2 / sistem komutları', () => {
    const cpu = compileAndStep(`
      ORG 1000h
      PADDD XMM0, XMM1
      PSHUFB XMM0, XMM1
      PMULLD XMM0, XMM1
      VADDPS YMM0, YMM1, YMM2
      VFMADD213PS XMM0, XMM1, XMM2
      POPCNT RAX, RBX
      TZCNT RCX, RDX
      LZCNT RSI, RDI
      RORX R8, R9, 4
      RDRAND R10
      XGETBV
      HLT
    `, 'x86_64', 25);
    expect(cpu.halted).toBe(true);
  });

  it('8086-80386 eşlik işlemcisi kapalıyken FPU reddedilir, açılınca DQ/DT dahil çalışır; 80486+ dahili FPU hep açıktır', () => {
    const resOff = Assembler.assemble('ORG 100h\nFINIT\nFLD1\nHLT', {
      cpu: '8086', syntax: 'masm', strictSyntax: true, fpuCoprocessor: false, defaultOrigin: 0x100,
    });
    expect(resOff.errors.length).toBeGreaterThan(0);

    const resOn = Assembler.assemble('ORG 100h\nFINIT\nFLD QWORD PTR [X]\nFSTP QWORD PTR [Y]\nHLT\nX DQ 2.5\nY DQ 0.0', {
      cpu: '8086', syntax: 'masm', strictSyntax: true, fpuCoprocessor: true, defaultOrigin: 0x100,
    });
    expect(resOn.errors).toEqual([]);
    const cpu86 = new CPU('8086');
    cpu86.setFpuCoprocessor(true);
    cpu86.loadCOM(Array.from(resOn.bytes), resOn.origin);
    for (let i = 0; i < 20; i++) {
      const s = cpu86.step();
      expect(s.error).toBeUndefined();
      if (s.halted) break;
    }
    expect(cpu86.halted).toBe(true);

    // 80486DX'te eşlik işlemcisi seçeneği false bile olsa dahili FPU çalışır
    const res486 = Assembler.assemble('ORG 1000h\nFINIT\nFLDPI\nHLT', {
      cpu: '80486', syntax: 'nasm', strictSyntax: true, fpuCoprocessor: false, defaultOrigin: 0x1000,
    });
    expect(res486.errors).toEqual([]);
  });

  it('Tüm sözdizimleri (MASM/TASM/NASM/GAS) sıkı modda gerçek kod derleyip çalıştırır', () => {
    const cases: Array<{ cpu: CpuArch; syntax: 'masm' | 'tasm' | 'nasm' | 'gas'; code: string }> = [
      { cpu: '8086', syntax: 'masm', code: 'ORG 100h\nMOV AX, 5\nADD AX, 7\nHLT' },
      { cpu: '8086', syntax: 'tasm', code: 'ORG 100h\nMOV AX, 5\nADD AX, 7\nHLT' },
      { cpu: '80386', syntax: 'nasm', code: 'ORG 1000h\nMOV EAX, 12\nBSWAP EAX\nHLT' }, // BSWAP needs 80486; use BSF
      { cpu: 'x86_64', syntax: 'gas', code: '.text\n.globl _start\n_start:\nMOV RAX, 42\nPOPCNT RBX, RAX\nHLT' },
    ];
    cases[2].code = 'ORG 1000h\nMOV EBX, 8\nBSF EAX, EBX\nHLT';
    for (const c of cases) {
      const res = Assembler.assemble(c.code, { cpu: c.cpu, syntax: c.syntax, strictSyntax: true, defaultOrigin: 0x1000 });
      expect(res.errors, `${c.cpu}/${c.syntax}`).toEqual([]);
      const cpu = new CPU(c.cpu);
      cpu.loadCOM(Array.from(res.bytes), res.origin);
      for (let i = 0; i < 20; i++) {
        const s = cpu.step();
        expect(s.error, `${c.cpu}/${c.syntax}`).toBeUndefined();
        if (s.halted) break;
      }
      expect(cpu.halted).toBe(true);
    }
  });
});
