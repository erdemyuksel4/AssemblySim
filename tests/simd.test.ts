import { describe, it, expect } from 'vitest';
import { Assembler } from '../src/assembler/assembler.js';
import { CPU } from '../src/cpu/cpu.js';
import type { CpuArch } from '../src/cpu/isaSpec.js';
import type { Registers } from '../src/cpu/registers.js';

function enc(line: string, arch: CpuArch = 'x86_64'): number[] {
  const res = Assembler.assemble(line, { cpu: arch, syntax: 'nasm', strictSyntax: false, defaultOrigin: 0 });
  if (res.errors.length > 0) {
    throw new Error(`Derleme hatası (${line}): ${res.errors.map((e) => e.message).join('; ')}`);
  }
  return Array.from(res.bytes);
}

function run(code: string, arch: CpuArch = 'x86_64', maxSteps = 200) {
  const res = Assembler.assemble(code, { cpu: arch, syntax: 'nasm', strictSyntax: false, defaultOrigin: 0x1000 });
  if (res.errors.length > 0) {
    throw new Error(`Derleme hatası: ${res.errors.map((e) => e.message).join('; ')}`);
  }
  const cpu = new CPU(arch);
  cpu.loadCOM(Array.from(res.bytes), res.origin);
  for (let i = 0; i < maxSteps; i++) {
    const step = cpu.step();
    if (step.error) throw new Error(step.error);
    if (step.halted) break;
  }
  return { cpu, regs: cpu.regs, flags: cpu.flags, mem: cpu.mem };
}

function xmmFloat32(regs: Registers, idx: number): number[] {
  const dv = new DataView(regs.vec.buffer, idx * 32, 16);
  return [dv.getFloat32(0, true), dv.getFloat32(4, true), dv.getFloat32(8, true), dv.getFloat32(12, true)];
}

function xmmInt32(regs: Registers, idx: number): number[] {
  const dv = new DataView(regs.vec.buffer, idx * 32, 16);
  return [dv.getInt32(0, true), dv.getInt32(4, true), dv.getInt32(8, true), dv.getInt32(12, true)];
}

describe('MMX ve SSE1–SSE4.2', () => {
  it('MMX kodlama ve FPU paylaşımı + EMMS', () => {
    expect(enc('MOVD MM0, EAX', 'pentium')).toEqual([0x0F, 0x6E, 0xC0]);
    expect(enc('PADDD MM0, MM1', 'pentium')).toEqual([0x0F, 0xFE, 0xC1]);
    expect(enc('EMMS', 'pentium')).toEqual([0x0F, 0x77]);

    const { regs } = run(`
      ORG 1000h
      MOV EAX, 10
      MOVD MM0, EAX
      MOV EAX, 25
      MOVD MM1, EAX
      PADDD MM0, MM1
      MOVD EBX, MM0
      EMMS
      HLT
    `, 'pentium');
    expect(regs.ebx).toBe(35);
    expect(regs.fpuTag).toBe(0xFFFF);
  });

  it('SSE1 packed/scalar float32 aritmetik ve karşılaştırma', () => {
    expect(enc('ADDPS XMM0, XMM1')).toEqual([0x0F, 0x58, 0xC1]);
    expect(enc('ADDSS XMM0, XMM1')).toEqual([0xF3, 0x0F, 0x58, 0xC1]);
    expect(enc('SHUFPS XMM0, XMM1, 0xE4')).toEqual([0x0F, 0xC6, 0xC1, 0xE4]);

    const { regs, flags } = run(`
      ORG 1000h
      MOVUPS XMM0, [V1]
      MOVUPS XMM1, [V2]
      ADDPS XMM0, XMM1
      COMISS XMM0, XMM1
      HLT
      V1 DD 1.0, 2.0, 3.0, 4.0
      V2 DD 0.5, 1.5, 2.5, 3.5
    `);
    expect(xmmFloat32(regs, 0)).toEqual([1.5, 3.5, 5.5, 7.5]);
    expect(flags.zf).toBe(false);
    expect(flags.cf).toBe(false);
  });

  it('SSE2 paketli tamsayı, PSHUFD, PSLLD ve dönüşüm', () => {
    expect(enc('PADDD XMM0, XMM1')).toEqual([0x66, 0x0F, 0xFE, 0xC1]);
    expect(enc('PSHUFD XMM0, XMM1, 0x1B')).toEqual([0x66, 0x0F, 0x70, 0xC1, 0x1B]);
    expect(enc('PSLLD XMM0, 2')).toEqual([0x66, 0x0F, 0x72, 0xF0, 0x02]);

    const { regs } = run(`
      ORG 1000h
      MOVDQU XMM0, [A]
      MOVDQU XMM1, [B]
      PADDD XMM0, XMM1
      PSHUFD XMM2, XMM0, 0x1B
      PSLLD XMM2, 1
      HLT
      A DD 1, 2, 3, 4
      B DD 10, 20, 30, 40
    `);
    expect(xmmInt32(regs, 0)).toEqual([11, 22, 33, 44]);
    expect(xmmInt32(regs, 2)).toEqual([88, 66, 44, 22]);
  });

  it('SSE3/SSSE3/SSE4.1/SSE4.2 (0F 38 / 0F 3A) komutları', () => {
    expect(enc('PSHUFB XMM0, XMM1')).toEqual([0x66, 0x0F, 0x38, 0x00, 0xC1]);
    expect(enc('PMULLD XMM0, XMM1')).toEqual([0x66, 0x0F, 0x38, 0x40, 0xC1]);
    expect(enc('DPPS XMM0, XMM1, 0xF1')).toEqual([0x66, 0x0F, 0x3A, 0x40, 0xC1, 0xF1]);

    const { regs } = run(`
      ORG 1000h
      MOVDQU XMM0, [A]
      MOVDQU XMM1, [B]
      PMULLD XMM0, XMM1
      MOVUPS XMM2, [F1]
      MOVUPS XMM3, [F2]
      DPPS XMM2, XMM3, 0xF1
      HLT
      A DD 2, 3, 4, 5
      B DD 10, 10, 10, 10
      F1 DD 1.0, 2.0, 3.0, 4.0
      F2 DD 2.0, 3.0, 4.0, 5.0
    `);
    expect(xmmInt32(regs, 0)).toEqual([20, 30, 40, 50]);
    expect(xmmFloat32(regs, 2)[0]).toBeCloseTo(40.0, 5);
  });
});
