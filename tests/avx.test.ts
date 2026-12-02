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

function ymmFloat32(regs: Registers, idx: number): number[] {
  const dv = new DataView(regs.vec.buffer, idx * 32, 32);
  return Array.from({ length: 8 }, (_, i) => dv.getFloat32(i * 4, true));
}

describe('AVX / AVX2 / FMA / BMI1-2 / Sistem', () => {
  it('AVX 256-bit VADDPS ve 128-bit üst yarı sıfırlama', () => {
    expect(enc('VADDPS YMM0, YMM1, YMM2')).toEqual([0xC5, 0xF4, 0x58, 0xC2]);
    expect(enc('VZEROUPPER')).toEqual([0xC5, 0xF8, 0x77]);

    const { regs } = run(`
      ORG 1000h
      VMOVUPS YMM1, [A]
      VMOVUPS YMM2, [B]
      VADDPS YMM0, YMM1, YMM2
      VADDPS XMM1, XMM1, XMM2
      HLT
      A DD 1.0, 2.0, 3.0, 4.0, 5.0, 6.0, 7.0, 8.0
      B DD 0.5, 0.5, 0.5, 0.5, 0.5, 0.5, 0.5, 0.5
    `);
    expect(ymmFloat32(regs, 0)).toEqual([1.5, 2.5, 3.5, 4.5, 5.5, 6.5, 7.5, 8.5]);
    // 128-bit VADDPS XMM1 üst 128 biti sıfırlar!
    expect(ymmFloat32(regs, 1)).toEqual([1.5, 2.5, 3.5, 4.5, 0, 0, 0, 0]);
  });

  it('FMA VFMADD213PS ve F16C VCVTPS2PH/VCVTPH2PS', () => {
    const { regs } = run(`
      ORG 1000h
      VMOVUPS XMM0, [A]
      VMOVUPS XMM1, [B]
      VMOVUPS XMM2, [C]
      VFMADD213PS XMM0, XMM1, XMM2
      VCVTPS2PH XMM3, XMM0, 0
      VCVTPH2PS XMM4, XMM3
      HLT
      A DD 2.0, 3.0, 4.0, 5.0
      B DD 10.0, 10.0, 10.0, 10.0
      C DD 1.0, 2.0, 3.0, 4.0
    `);
    expect(ymmFloat32(regs, 0).slice(0, 4)).toEqual([21, 32, 43, 54]);
    expect(ymmFloat32(regs, 4).slice(0, 4)).toEqual([21, 32, 43, 54]);
  });

  it('BMI1/2, POPCNT, TZCNT, LZCNT, MOVBE, RDRAND', () => {
    const { regs, flags } = run(`
      ORG 1000h
      MOV EAX, 0xF0F0
      POPCNT EBX, EAX
      MOV ECX, 0x00001000
      TZCNT EDX, ECX
      LZCNT ESI, ECX
      MOV R8D, 0x12345678
      RORX R9D, R8D, 8
      BLSI R10D, ECX
      RDRAND R11D
      HLT
    `);
    expect(regs.ebx).toBe(8);
    expect(regs.edx).toBe(12);
    expect(regs.esi).toBe(19);
    expect(regs.r9 & 0xFFFFFFFFn).toBe(0x78123456n);
    expect(regs.r10 & 0xFFFFFFFFn).toBe(0x1000n);
    expect(flags.cf).toBe(true);
  });
});
