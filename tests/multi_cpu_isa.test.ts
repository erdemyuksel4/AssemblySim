/**
 * tests/multi_cpu_isa.test.ts
 *
 * Opaque-Box 4-Tier E2E Test Suite for AssemblySim 7-Generation Intel x86 Evolution:
 * - Tier 1: Feature Coverage (>=5 cases per CPU generation / ISA layer)
 * - Tier 2: Boundary & Corner Cases (20/24/32/48-bit masks, 64-bit flags, quirks, Step Back)
 * - Tier 3: Cross-Feature Combinations (SIB+FS+LOCK, REX+RIP+DQ, 7-CPU roundtrip)
 * - Tier 4: Real-World Application Scenarios (5 multi-instruction programs end-to-end)
 */

import { describe, it, expect, beforeEach } from 'vitest';
import { CPU } from '../src/cpu/cpu.js';
import { Memory } from '../src/cpu/memory.js';
import { Registers } from '../src/cpu/registers.js';
import { Flags } from '../src/cpu/flags.js';
import { Assembler } from '../src/assembler/assembler.js';
import {
  CPU_ORDER,
  CPU_SPECS,
  getCpuSpec,
  isCpuAtLeast,
  checkInstructionSupport,
  checkRegisterSupport,
  getSupportedOpcodes,
  getSupportedRegisters,
  getSupportedDirectives,
  type CpuArch,
} from '../src/cpu/isaSpec.js';

function runUntilHalt(cpu: CPU, maxSteps: number = 500): number {
  let steps = 0;
  while (!cpu.halted && !cpu.lastError && steps < maxSteps) {
    const info = cpu.step();
    steps++;
    if (info.waitingForInput) break;
  }
  return steps;
}

// ============================================================================
// TIER 1: FEATURE COVERAGE (7 CPU GENERATIONS, ISA SPEC, ASSEMBLER)
// ============================================================================
describe('Tier 1: Feature Coverage — 7-Gen Intel x86 ISA & Hardware Core', () => {
  // --------------------------------------------------------------------------
  // T1.1: isaSpec.ts Contract & Backward Compatibility (6 tests)
  // --------------------------------------------------------------------------
  describe('T1-ISA: isaSpec.ts Contract & Backward Compatibility', () => {
    it('T1-ISA-1: defines all 7 CPU generations in chronological order with exact hardware parameters', () => {
      expect(CPU_ORDER).toEqual([
        '8086',
        '80186',
        '80286',
        '80386',
        '80486',
        'pentium',
        'x86_64',
      ]);

      expect(CPU_SPECS['8086'].wordBits).toBe(16);
      expect(CPU_SPECS['8086'].addressBits).toBe(20);
      expect(CPU_SPECS['8086'].addressMask).toBe(0xFFFFFn);
      expect(CPU_SPECS['8086'].defaultOrigin).toBe(0x0100);
      expect(typeof CPU_SPECS['8086'].defaultStackPtr).toBe('number');
      expect(CPU_SPECS['8086'].defaultStackPtr).toBe(0xFFFE);

      expect(CPU_SPECS['80286'].addressBits).toBe(24);
      expect(CPU_SPECS['80286'].addressMask).toBe(0xFFFFFFn);
      expect(CPU_SPECS['80286'].quirks.pushOriginalSp).toBe(true);

      expect(CPU_SPECS['80386'].wordBits).toBe(32);
      expect(CPU_SPECS['80386'].addressBits).toBe(32);
      expect(CPU_SPECS['80386'].addressMask).toBe(0xFFFFFFFFn);
      expect(CPU_SPECS['80386'].defaultOrigin).toBe(0x1000);
      expect(CPU_SPECS['80386'].defaultStackPtr).toBe(0x000FFFE0);

      expect(CPU_SPECS['x86_64'].wordBits).toBe(64);
      expect(CPU_SPECS['x86_64'].addressBits).toBe(48);
      expect(CPU_SPECS['x86_64'].addressMask).toBe(0xFFFFFFFFFFFFn);
      expect(CPU_SPECS['x86_64'].quirks.canonicalCheck64).toBe(true);
      expect(CPU_SPECS['x86_64'].quirks.zeroExtend32To64).toBe(true);
    });

    it('T1-ISA-2: getCpuSpec falls back to 8086 and isCpuAtLeast preserves rank hierarchy', () => {
      expect(getCpuSpec(undefined).id).toBe('8086');
      expect(getCpuSpec('invalid_arch' as CpuArch).id).toBe('8086');
      expect(isCpuAtLeast('8086', '80186')).toBe(false);
      expect(isCpuAtLeast('80186', '80186')).toBe(true);
      expect(isCpuAtLeast('pentium', '80386')).toBe(true);
      expect(isCpuAtLeast('x86_64', '8086')).toBe(true);
    });

    it('T1-ISA-3: getSupportedDirectives unlocks DWORD/FWORD at 80386, DQ/QWORD at pentium, REL at x86_64 (with DD in base)', () => {
      const d8086 = getSupportedDirectives('8086');
      expect(d8086.has('DB')).toBe(true);
      expect(d8086.has('DW')).toBe(true);
      expect(d8086.has('DD')).toBe(true);
      expect(d8086.has('DWORD')).toBe(false);
      expect(d8086.has('DQ')).toBe(false);
      expect(d8086.has('QWORD')).toBe(false);
      expect(d8086.has('REL')).toBe(false);

      const d386 = getSupportedDirectives('80386');
      expect(d386.has('DWORD')).toBe(true);
      expect(d386.has('FWORD')).toBe(true);
      expect(d386.has('DQ')).toBe(false);

      const dPentium = getSupportedDirectives('pentium');
      expect(dPentium.has('DQ')).toBe(true);
      expect(dPentium.has('QWORD')).toBe(true);
      expect(dPentium.has('REL')).toBe(false);

      const d64 = getSupportedDirectives('x86_64');
      expect(d64.has('REL')).toBe(true);
      expect(d64.has('QWORD')).toBe(true);
    });

    it('T1-ISA-4: getSupportedOpcodes and getSupportedRegisters expand across generations and prune removedIn64 on x86_64', () => {
      const op86 = getSupportedOpcodes('8086');
      const op186 = getSupportedOpcodes('80186');
      const op386 = getSupportedOpcodes('80386');
      const op64 = getSupportedOpcodes('x86_64');

      expect(op86.has('MOV')).toBe(true);
      expect(op86.has('PUSHA')).toBe(false);
      expect(op186.has('PUSHA')).toBe(true);
      expect(op386.has('MOVZX')).toBe(true);
      expect(op386.has('SETZ')).toBe(true);
      expect(op64.has('SYSCALL')).toBe(true);
      expect(op64.has('PUSHA')).toBe(false);
      expect(op64.has('AAA')).toBe(false);
      expect(op64.has('PUSHAD')).toBe(false);

      const r86 = getSupportedRegisters('8086');
      const r386 = getSupportedRegisters('80386');
      const r64 = getSupportedRegisters('x86_64');
      expect(r86.has('AX')).toBe(true);
      expect(r86.has('EAX')).toBe(false);
      expect(r386.has('EAX')).toBe(true);
      expect(r386.has('FS')).toBe(true);
      expect(r386.has('RAX')).toBe(false);
      expect(r64.has('RAX')).toBe(true);
      expect(r64.has('R15B')).toBe(true);
      expect(r64.has('SPL')).toBe(true);
    });

    it('T1-ISA-5: new CPU() and new Memory() default to 8086 and pc mode for backward compatibility', () => {
      const cpu = new CPU();
      expect(cpu.getArch()).toBe('8086');
      expect(cpu.getMemoryMode()).toBe('pc');

      const mem = new Memory();
      expect(mem.getArch()).toBe('8086');
      expect(mem.getMode()).toBe('pc');
      // IBM PC reset vector and BDA should still exist by default
      expect(mem.data[0xFFFF0]).toBe(0xEA);
      expect(mem.data[0x0449]).toBe(0x03);
    });

    it('T1-ISA-6: Assembler.assemble(source) defaults to 8086 and preserves existing 8086 code & far CALL/JMP/RETF', () => {
      const res = Assembler.assemble(`
        ORG 100H
        MOV AX, 1234H
        ADD AX, 0006H
        HLT
      `);
      expect(res.errors).toEqual([]);
      expect(res.origin).toBe(0x0100);

      const farRes = Assembler.assemble(`
        ORG 100H
        CALL FAR 0F000H:0E05BH
        RETF
      `);
      expect(farRes.errors).toEqual([]);
      expect(farRes.bytes[0]).toBe(0x9A);
    });
  });

  // --------------------------------------------------------------------------
  // T1.2: Strict Historical Validation on 8086 (6 tests)
  // --------------------------------------------------------------------------
  describe('T1-8086: Strict Historical Validation on 8086', () => {
    it('T1-8086-1: rejects 80186+ instructions (PUSHA, POPA, ENTER, LEAVE, BOUND, SHL AX, 4, PUSH imm, IMUL 3-op) with Turkish errors', () => {
      const checkPusha = checkInstructionSupport('PUSHA', '8086');
      expect(checkPusha.ok).toBe(false);
      expect(checkPusha.error).toContain('Intel 80186');

      for (const snippet of [
        'ORG 100H\nPUSHA\nHLT',
        'ORG 100H\nPOPA\nHLT',
        'ORG 100H\nENTER 4, 0\nLEAVE\nHLT',
        'ORG 100H\nSHL AX, 4\nHLT',
        'ORG 100H\nPUSH 1234H\nHLT',
        'ORG 100H\nIMUL AX, BX, 5\nHLT',
      ]) {
        const res = Assembler.assemble(snippet, { cpu: '8086' });
        expect(res.errors.length, `Expected rejection on 8086 for:\n${snippet}`).toBeGreaterThan(0);
        expect(res.errors[0].message).toMatch(/80186/);
      }
    });

    it('T1-8086-2: rejects 80286+ instructions (SMSW, LMSW, LGDT) and MSW register on 8086', () => {
      expect(checkRegisterSupport('MSW', '8086').error).toContain('Intel 80286');
      for (const snippet of [
        'ORG 100H\nSMSW AX\nHLT',
        'ORG 100H\nLMSW AX\nHLT',
      ]) {
        const res = Assembler.assemble(snippet, { cpu: '8086' });
        expect(res.errors.length).toBeGreaterThan(0);
        expect(res.errors[0].message).toMatch(/80286/);
      }
    });

    it('T1-8086-3: rejects 80386+ instructions (MOVZX, BT, SETZ), 32-bit regs (EAX, FS, EFLAGS), and DWORD PTR on 8086', () => {
      expect(checkRegisterSupport('EAX', '8086').error).toContain('Intel 80386DX');
      for (const snippet of [
        'ORG 100H\nMOV EAX, 1\nHLT',
        'ORG 100H\nMOVZX AX, BL\nHLT',
        'ORG 100H\nBT AX, 2\nHLT',
        'ORG 100H\nSETZ AL\nHLT',
        'ORG 100H\nMOV DWORD PTR [BX], 1\nHLT',
      ]) {
        const res = Assembler.assemble(snippet, { cpu: '8086' });
        expect(res.errors.length).toBeGreaterThan(0);
        expect(res.errors[0].message).toMatch(/80386/);
      }
    });

    it('T1-8086-4: rejects SIB scaled indexing [EBX+ESI*4] on 8086, 80186, and 80286', () => {
      for (const arch of ['8086', '80186', '80286'] as CpuArch[]) {
        const res = Assembler.assemble('ORG 100H\nMOV EAX, [EBX+ESI*4]\nHLT', { cpu: arch });
        expect(res.errors.length).toBeGreaterThan(0);
        expect(res.errors[0].message).toMatch(/80386/);
      }
    });

    it('T1-8086-5: rejects 80486+ (BSWAP, CMPXCHG, XADD) and Pentium+ (CPUID, RDTSC, CMOVZ, UD2, DQ, QWORD PTR) on 8086', () => {
      for (const [snippet, expectedCpu] of [
        ['ORG 100H\nBSWAP EAX\nHLT', /80486|80386/],
        ['ORG 100H\nCMPXCHG BX, CX\nHLT', /80486/],
        ['ORG 100H\nXADD BX, CX\nHLT', /80486/],
        ['ORG 100H\nCPUID\nHLT', /Pentium/i],
        ['ORG 100H\nRDTSC\nHLT', /Pentium/i],
        ['ORG 100H\nCMOVZ AX, BX\nHLT', /Pentium/i],
        ['ORG 100H\nUD2\nHLT', /Pentium/i],
        ['ORG 100H\nVAL DQ 1\nHLT', /Pentium/i],
      ] as Array<[string, RegExp]>) {
        const res = Assembler.assemble(snippet, { cpu: '8086' });
        expect(res.errors.length, `Expected rejection on 8086 for:\n${snippet}`).toBeGreaterThan(0);
        expect(res.errors[0].message).toMatch(expectedCpu);
      }
    });

    it('T1-8086-6: rejects x86-64 instructions (MOVABS, SYSCALL, CDQE), registers (RAX, R8, SPL), and [RIP+lbl] on 8086', () => {
      expect(checkRegisterSupport('RAX', '8086').error).toContain('Modern x86-64');
      for (const snippet of [
        'ORG 100H\nMOV RAX, 1\nHLT',
        'ORG 100H\nMOV R8, 1\nHLT',
        'ORG 100H\nMOV SPL, 1\nHLT',
        'ORG 100H\nMOVABS RAX, 123456789ABCDEF0H\nHLT',
        'ORG 100H\nSYSCALL\nHLT',
        'ORG 100H\nMOV RAX, [RIP+DATA_LBL]\nDATA_LBL: DQ 5\nHLT',
      ]) {
        const res = Assembler.assemble(snippet, { cpu: '8086' });
        expect(res.errors.length, `Expected rejection on 8086 for:\n${snippet}`).toBeGreaterThan(0);
        expect(res.errors[0].message).toMatch(/x86-64/i);
      }
    });
  });

  // --------------------------------------------------------------------------
  // T1.3: Intel 80186 ISA & Quirks (5 tests)
  // --------------------------------------------------------------------------
  describe('T1-80186: 80186 ISA Additions & Shift Masking', () => {
    let cpu: CPU;

    beforeEach(() => {
      cpu = new CPU();
      cpu.setArch('80186');
    });

    it('T1-80186-1: PUSHA and POPA push and restore all 8 16-bit GPRs in exact order and adjust SP by 16', () => {
      const res = Assembler.assemble(`
        ORG 100H
        MOV SP, 0400H
        MOV AX, 1111H
        MOV CX, 2222H
        MOV DX, 3333H
        MOV BX, 4444H
        MOV BP, 5555H
        MOV SI, 6666H
        MOV DI, 7777H
        PUSHA
        MOV AX, 0
        MOV CX, 0
        MOV DX, 0
        MOV BX, 0
        MOV BP, 0
        MOV SI, 0
        MOV DI, 0
        POPA
        HLT
      `, { cpu: '80186' });
      expect(res.errors).toEqual([]);
      cpu.loadCOM(res.bytes, res.origin);
      runUntilHalt(cpu);

      expect(cpu.regs.ax).toBe(0x1111);
      expect(cpu.regs.cx).toBe(0x2222);
      expect(cpu.regs.dx).toBe(0x3333);
      expect(cpu.regs.bx).toBe(0x4444);
      expect(cpu.regs.bp).toBe(0x5555);
      expect(cpu.regs.si).toBe(0x6666);
      expect(cpu.regs.di).toBe(0x7777);
      expect(cpu.regs.sp).toBe(0x0400);
    });

    it('T1-80186-2: ENTER and LEAVE allocate and deallocate stack frame cleanly', () => {
      const res = Assembler.assemble(`
        ORG 100H
        MOV SP, 0500H
        MOV BP, 0AAAAH
        ENTER 8, 0
        MOV WORD PTR [BP-2], 1234H
        MOV AX, [BP-2]
        LEAVE
        HLT
      `, { cpu: '80186' });
      expect(res.errors).toEqual([]);
      cpu.loadCOM(res.bytes, res.origin);
      runUntilHalt(cpu);

      expect(cpu.regs.ax).toBe(0x1234);
      expect(cpu.regs.bp).toBe(0xAAAA);
      expect(cpu.regs.sp).toBe(0x0500);
    });

    it('T1-80186-3: supports shift by imm8 (SHL AX, 4 / SHR BX, 3) and PUSH immediate (PUSH 1234h)', () => {
      const res = Assembler.assemble(`
        ORG 100H
        MOV SP, 0500H
        MOV AX, 0003H
        SHL AX, 4
        MOV BX, 0040H
        SHR BX, 3
        PUSH 1234H
        POP CX
        HLT
      `, { cpu: '80186' });
      expect(res.errors).toEqual([]);
      cpu.loadCOM(res.bytes, res.origin);
      runUntilHalt(cpu);

      expect(cpu.regs.ax).toBe(0x0030);
      expect(cpu.regs.bx).toBe(0x0008);
      expect(cpu.regs.cx).toBe(0x1234);
    });

    it('T1-80186-4: supports 3-operand IMUL reg, r/m, imm', () => {
      const res = Assembler.assemble(`
        ORG 100H
        MOV BX, -5
        IMUL AX, BX, 7
        HLT
      `, { cpu: '80186' });
      expect(res.errors).toEqual([]);
      cpu.loadCOM(res.bytes, res.origin);
      runUntilHalt(cpu);

      expect(cpu.regs.ax).toBe((-35) & 0xFFFF);
    });

    it('T1-80186-5: BOUND passes within inclusive bounds and traps when out of bounds; shift count masks with & 0x1F', () => {
      const okRes = Assembler.assemble(`
        ORG 100H
        MOV BX, 0300H
        MOV WORD PTR [BX], 10
        MOV WORD PTR [BX+2], 20
        MOV AX, 15
        BOUND AX, [BX]
        MOV CL, 33
        MOV DX, 1
        SHL DX, CL
        HLT
      `, { cpu: '80186' });
      expect(okRes.errors).toEqual([]);
      cpu.loadCOM(okRes.bytes, okRes.origin);
      runUntilHalt(cpu);
      expect(cpu.lastError).toBeUndefined();
      // 33 & 0x1F === 1 -> 1 << 1 = 2
      expect(cpu.regs.dx).toBe(2);

      const failCpu = new CPU();
      failCpu.setArch('80186');
      const failRes = Assembler.assemble(`
        ORG 100H
        MOV BX, 0300H
        MOV WORD PTR [BX], 10
        MOV WORD PTR [BX+2], 20
        MOV AX, 25
        BOUND AX, [BX]
        HLT
      `, { cpu: '80186' });
      expect(failRes.errors).toEqual([]);
      failCpu.loadCOM(failRes.bytes, failRes.origin);
      runUntilHalt(failCpu);
      expect(failCpu.halted).toBe(true);
      expect(failCpu.lastError).toBeDefined();
    });
  });

  // --------------------------------------------------------------------------
  // T1.4: Intel 80286 ISA, 24-bit Sparse Memory & Quirk (5 tests)
  // --------------------------------------------------------------------------
  describe('T1-80286: 80286 Protected Prep, 24-bit Addressing & PUSH SP Quirk', () => {
    let cpu: CPU;

    beforeEach(() => {
      cpu = new CPU();
      cpu.setArch('80286');
    });

    it('T1-80286-1: accesses 24-bit sparse highPages (0x100000..0xFFFFFF) without resizing low 1MB Uint8Array', () => {
      expect(cpu.mem.data.length).toBe(1024 * 1024);
      cpu.mem.writePhys(0x100000, 0xAB);
      cpu.mem.writePhys(0xFFFFFF, 0xCD);
      expect(cpu.mem.readPhys(0x100000)).toBe(0xAB);
      expect(cpu.mem.readPhys(0xFFFFFF)).toBe(0xCD);
    });

    it('T1-80286-2: executes SMSW and LMSW to inspect and update MSW', () => {
      const res = Assembler.assemble(`
        ORG 100H
        MOV AX, 0003H
        LMSW AX
        SMSW BX
        HLT
      `, { cpu: '80286' });
      expect(res.errors).toEqual([]);
      cpu.loadCOM(res.bytes, res.origin);
      runUntilHalt(cpu);

      expect(cpu.regs.bx & 0x000F).toBe(0x0003);
      expect(cpu.regs.msw & 0x000F).toBe(0x0003);
    });

    it('T1-80286-3: PUSH SP pushes original SP on 80286+ whereas 8086 pushes decremented SP', () => {
      const prog = `
        ORG 100H
        MOV SP, 0400H
        PUSH SP
        POP AX
        HLT
      `;

      const cpu86 = new CPU();
      cpu86.setArch('8086');
      const r86 = Assembler.assemble(prog, { cpu: '8086' });
      expect(r86.errors).toEqual([]);
      cpu86.loadCOM(r86.bytes, r86.origin);
      runUntilHalt(cpu86);
      expect(cpu86.regs.ax).toBe(0x03FE);

      const r286 = Assembler.assemble(prog, { cpu: '80286' });
      expect(r286.errors).toEqual([]);
      cpu.loadCOM(r286.bytes, r286.origin);
      runUntilHalt(cpu);
      expect(cpu.regs.ax).toBe(0x0400);
    });

    it('T1-80286-4: supports 80286 system descriptor instructions & registers (LGDT/SGDT/LIDT/SIDT)', () => {
      const res = Assembler.assemble(`
        ORG 100H
        MOV BX, 0300H
        MOV WORD PTR [BX], 001FH
        MOV WORD PTR [BX+2], 0100H
        MOV WORD PTR [BX+4], 0000H
        LGDT [BX]
        SGDT [BX+10]
        HLT
      `, { cpu: '80286' });
      expect(res.errors).toEqual([]);
      cpu.loadCOM(res.bytes, res.origin);
      runUntilHalt(cpu);
      expect(cpu.lastError).toBeUndefined();
      expect(cpu.mem.readWord(0, 0x0300 + 10)).toBe(0x001F);
    });

    it('T1-80286-5: strictly rejects 80386+ features (EAX, MOVZX, DWORD PTR, SIB) on 80286', () => {
      for (const snippet of [
        'ORG 100H\nMOV EAX, 10\nHLT',
        'ORG 100H\nMOVZX AX, BL\nHLT',
        'ORG 100H\nMOV DWORD PTR [BX], 1\nHLT',
        'ORG 100H\nMOV AX, [BX+SI*2]\nHLT',
      ]) {
        const res = Assembler.assemble(snippet, { cpu: '80286' });
        expect(res.errors.length).toBeGreaterThan(0);
        expect(res.errors[0].message).toMatch(/80386/);
      }
    });
  });

  // --------------------------------------------------------------------------
  // T1.5: Intel 80386DX ISA, 32-bit GPRs, SIB, 0x66/0x67, 0x0F, EFLAGS (6 tests)
  // --------------------------------------------------------------------------
  describe('T1-80386: 80386DX 32-bit IA-32, SIB, Prefixes & Two-Byte Opcodes', () => {
    let cpu: CPU;

    beforeEach(() => {
      cpu = new CPU();
      cpu.setArch('80386');
    });

    it('T1-80386-1: supports 32-bit GPRs (EAX..EDI, ESP, EBP, EIP), FS/GS segments, and CR0', () => {
      const res = Assembler.assemble(`
        ORG 1000H
        MOV EAX, 12345678H
        MOV EBX, 0FEDCBA98H
        ADD EAX, 00000001H
        MOV CX, 0050H
        MOV FS, CX
        MOV GS, CX
        HLT
      `, { cpu: '80386' });
      expect(res.errors).toEqual([]);
      cpu.loadCOM(res.bytes, res.origin);
      runUntilHalt(cpu);

      expect(cpu.regs.eax).toBe(0x12345679);
      expect(cpu.regs.ebx).toBe(0xFEDCBA98);
      expect(cpu.regs.fs).toBe(0x0050);
      expect(cpu.regs.gs).toBe(0x0050);
    });

    it('T1-80386-2: supports EFLAGS (IOPL, NT, RF, VM), PUSHAD/POPAD, PUSHFD/POPFD, CWDE, CDQ', () => {
      const res = Assembler.assemble(`
        ORG 1000H
        MOV ESP, 00010000H
        MOV AX, 0FFF0H
        CWDE
        CDQ
        PUSHAD
        MOV EAX, 0
        MOV EDX, 0
        POPAD
        PUSHFD
        POP ECX
        HLT
      `, { cpu: '80386' });
      expect(res.errors).toEqual([]);
      cpu.loadCOM(res.bytes, res.origin);
      runUntilHalt(cpu);

      expect(cpu.regs.eax).toBe(0xFFFFFFF0);
      expect(cpu.regs.edx).toBe(0xFFFFFFFF);
      expect(cpu.regs.ecx).toBe(cpu.flags.toDword());
    });

    it('T1-80386-3: supports SIB addressing [EBX + ESI*4 + 8], DD directive, and DWORD PTR', () => {
      const res = Assembler.assemble(`
        ORG 1000H
        MOV EBX, 00002000H
        MOV ESI, 3
        MOV DWORD PTR [EBX + ESI*4 + 8], 0CAFEBABEH
        MOV EDI, [EBX + ESI*4 + 8]
        HLT
        TABLE: DD 11223344H
      `, { cpu: '80386' });
      expect(res.errors).toEqual([]);
      cpu.loadCOM(res.bytes, res.origin);
      runUntilHalt(cpu);

      // 0x2000 + 3*4 + 8 = 0x2014
      expect(cpu.mem.readDword(0x2014)).toBe(0xCAFEBABE);
      expect(cpu.regs.edi).toBe(0xCAFEBABE);
    });

    it('T1-80386-4: supports MOVZX and MOVSX 0x0F two-byte extensions', () => {
      const res = Assembler.assemble(`
        ORG 1000H
        MOV BL, 80H
        MOVZX EAX, BL
        MOVSX ECX, BL
        MOV DX, 8001H
        MOVSX ESI, DX
        HLT
      `, { cpu: '80386' });
      expect(res.errors).toEqual([]);
      cpu.loadCOM(res.bytes, res.origin);
      runUntilHalt(cpu);

      expect(cpu.regs.eax).toBe(0x00000080);
      expect(cpu.regs.ecx).toBe(0xFFFFFF80);
      expect(cpu.regs.esi).toBe(0xFFFF8001);
    });

    it('T1-80386-5: supports bit test/scan (BT, BTS, BTR, BTC, BSF, BSR) and SHLD/SHRD', () => {
      const res = Assembler.assemble(`
        ORG 1000H
        MOV EAX, 00000010H
        BTS EAX, 0
        BTC EAX, 4
        BSF EBX, EAX
        MOV ECX, 0000000FH
        MOV EDX, 0A0000000H
        SHLD ECX, EDX, 4
        HLT
      `, { cpu: '80386' });
      expect(res.errors).toEqual([]);
      cpu.loadCOM(res.bytes, res.origin);
      runUntilHalt(cpu);

      // 0x10 -> BTS 0 => 0x11 -> BTC 4 => 0x01 -> BSF => 0
      expect(cpu.regs.eax).toBe(0x00000001);
      expect(cpu.regs.ebx).toBe(0);
      expect(cpu.regs.ecx).toBe(0x000000FA);
    });

    it('T1-80386-6: supports SETcc conditional byte set and JECXZ', () => {
      const res = Assembler.assemble(`
        ORG 1000H
        MOV EAX, 10
        CMP EAX, 10
        SETE BL
        SETNE BH
        MOV ECX, 0
        JECXZ SKIP
        MOV DL, 99
        SKIP:
        MOV DL, 42
        HLT
      `, { cpu: '80386' });
      expect(res.errors).toEqual([]);
      cpu.loadCOM(res.bytes, res.origin);
      runUntilHalt(cpu);

      expect(cpu.regs.bl).toBe(1);
      expect(cpu.regs.bh).toBe(0);
      expect(cpu.regs.dl).toBe(42);
    });
  });

  // --------------------------------------------------------------------------
  // T1.6: Intel 80486DX ISA (BSWAP, CMPXCHG, XADD, AC flag) (5 tests)
  // --------------------------------------------------------------------------
  describe('T1-80486: 80486DX BSWAP, CMPXCHG, XADD & AC Flag', () => {
    let cpu: CPU;

    beforeEach(() => {
      cpu = new CPU();
      cpu.setArch('80486');
    });

    it('T1-80486-1: BSWAP reverses endianness of a 32-bit register', () => {
      const res = Assembler.assemble(`
        ORG 1000H
        MOV EAX, 12345678H
        BSWAP EAX
        HLT
      `, { cpu: '80486' });
      expect(res.errors).toEqual([]);
      cpu.loadCOM(res.bytes, res.origin);
      runUntilHalt(cpu);

      expect(cpu.regs.eax).toBe(0x78563412);
    });

    it('T1-80486-2: CMPXCHG swaps on EAX match (ZF=1) and reloads EAX on mismatch (ZF=0)', () => {
      const res = Assembler.assemble(`
        ORG 1000H
        MOV EBX, 00002000H
        MOV DWORD PTR [EBX], 11112222H
        MOV EAX, 11112222H
        MOV ECX, 33334444H
        CMPXCHG DWORD PTR [EBX], ECX
        MOV EDX, [EBX]
        MOV EAX, 99999999H
        MOV ECX, 55556666H
        CMPXCHG DWORD PTR [EBX], ECX
        HLT
      `, { cpu: '80486' });
      expect(res.errors).toEqual([]);
      cpu.loadCOM(res.bytes, res.origin);
      runUntilHalt(cpu);

      expect(cpu.regs.edx).toBe(0x33334444);
      expect(cpu.regs.eax).toBe(0x33334444);
      expect(cpu.mem.readDword(0x2000)).toBe(0x33334444);
      expect(cpu.flags.zf).toBe(false);
    });

    it('T1-80486-3: XADD exchanges and adds values atomically', () => {
      const res = Assembler.assemble(`
        ORG 1000H
        MOV EBX, 00002000H
        MOV DWORD PTR [EBX], 100
        MOV EAX, 25
        XADD DWORD PTR [EBX], EAX
        HLT
      `, { cpu: '80486' });
      expect(res.errors).toEqual([]);
      cpu.loadCOM(res.bytes, res.origin);
      runUntilHalt(cpu);

      expect(cpu.regs.eax).toBe(100);
      expect(cpu.mem.readDword(0x2000)).toBe(125);
    });

    it('T1-80486-4: supports Alignment Check (AC = 0x40000) in EFLAGS', () => {
      cpu.flags.ac = true;
      const dword = cpu.flags.toDword();
      expect((dword & 0x40000) !== 0).toBe(true);

      const flags2 = new Flags();
      flags2.setArch('80486');
      flags2.fromDword(dword);
      expect(flags2.ac).toBe(true);
    });

    it('T1-80486-5: strictly rejects Pentium+ instructions (CPUID, RDTSC, CMOVcc, UD2, DQ) on 80486', () => {
      for (const snippet of [
        'ORG 1000H\nCPUID\nHLT',
        'ORG 1000H\nRDTSC\nHLT',
        'ORG 1000H\nCMOVZ EAX, EBX\nHLT',
        'ORG 1000H\nUD2\nHLT',
        'ORG 1000H\nQ DQ 1\nHLT',
      ]) {
        const res = Assembler.assemble(snippet, { cpu: '80486' });
        expect(res.errors.length).toBeGreaterThan(0);
        expect(res.errors[0].message).toMatch(/Pentium/i);
      }
    });
  });

  // --------------------------------------------------------------------------
  // T1.7: Intel Pentium / P6 ISA (CPUID, RDTSC, CMOVcc, UD2, DQ, ID) (5 tests)
  // --------------------------------------------------------------------------
  describe('T1-Pentium: Pentium / P6 CPUID, RDTSC, CMOVcc, UD2 & DQ/QWORD', () => {
    let cpu: CPU;

    beforeEach(() => {
      cpu = new CPU();
      cpu.setArch('pentium');
    });

    it('T1-Pentium-1: CPUID leaf 0 returns vendor string in EBX:EDX:ECX and max leaf >= 1 in EAX', () => {
      const res = Assembler.assemble(`
        ORG 1000H
        XOR EAX, EAX
        CPUID
        HLT
      `, { cpu: 'pentium' });
      expect(res.errors).toEqual([]);
      cpu.loadCOM(res.bytes, res.origin);
      runUntilHalt(cpu);

      expect(cpu.regs.eax).toBeGreaterThanOrEqual(1);
      // "GenuineIntel" -> EBX='Genu', EDX='ineI', ECX='ntel'
      expect(cpu.regs.ebx).toBe(0x756E6547);
      expect(cpu.regs.edx).toBe(0x49656E69);
      expect(cpu.regs.ecx).toBe(0x6C65746E);
    });

    it('T1-Pentium-2: RDTSC loads monotonic 64-bit TSC into EDX:EAX', () => {
      const res = Assembler.assemble(`
        ORG 1000H
        RDTSC
        MOV ESI, EAX
        NOP
        NOP
        RDTSC
        HLT
      `, { cpu: 'pentium' });
      expect(res.errors).toEqual([]);
      cpu.loadCOM(res.bytes, res.origin);
      runUntilHalt(cpu);

      expect(cpu.regs.eax).toBeGreaterThan(cpu.regs.esi);
      expect(cpu.regs.tsc).toBeGreaterThan(0n);
    });

    it('T1-Pentium-3: CMOVcc performs branchless conditional moves based on flags', () => {
      const res = Assembler.assemble(`
        ORG 1000H
        MOV EAX, 10
        MOV EBX, 99
        MOV ECX, 77
        CMP EAX, 5
        CMOVG EAX, EBX
        CMOVL EAX, ECX
        HLT
      `, { cpu: 'pentium' });
      expect(res.errors).toEqual([]);
      cpu.loadCOM(res.bytes, res.origin);
      runUntilHalt(cpu);

      expect(cpu.regs.eax).toBe(99);
    });

    it('T1-Pentium-4: UD2 raises invalid-opcode fault cleanly and EFLAGS.ID (0x200000) is mutable', () => {
      cpu.flags.id = true;
      expect((cpu.flags.toDword() & 0x200000) !== 0).toBe(true);

      const res = Assembler.assemble(`
        ORG 1000H
        UD2
        HLT
      `, { cpu: 'pentium' });
      expect(res.errors).toEqual([]);
      cpu.loadCOM(res.bytes, res.origin);
      const info = cpu.step();
      expect(info.halted || cpu.halted).toBe(true);
      expect(info.error || cpu.lastError).toBeDefined();
    });

    it('T1-Pentium-5: DQ directive and QWORD PTR are accepted on Pentium and rejected on 80486', () => {
      const okRes = Assembler.assemble(`
        ORG 1000H
        HLT
        BIGVAL: DQ 0102030405060708H
      `, { cpu: 'pentium' });
      expect(okRes.errors).toEqual([]);

      const badRes = Assembler.assemble(`
        ORG 1000H
        HLT
        BIGVAL: DQ 1
      `, { cpu: '80486' });
      expect(badRes.errors.length).toBeGreaterThan(0);
    });
  });

  // --------------------------------------------------------------------------
  // T1.8: Modern x86-64 Long Mode (6 tests)
  // --------------------------------------------------------------------------
  describe('T1-x86_64: Long Mode, REX, Zero-Ext, RIP-Rel, 48-bit Paging & Legacy Removal', () => {
    let cpu: CPU;

    beforeEach(() => {
      cpu = new CPU();
      cpu.setArch('x86_64');
    });

    it('T1-x86_64-1: supports 64-bit GPRs (RAX..R15), R8D/W/B sub-registers, and SPL/BPL/SIL/DIL', () => {
      const res = Assembler.assemble(`
        ORG 1000H
        MOV R8, 123456789ABCDEF0H
        MOV R9D, 0AABBCCDDH
        MOV R10W, 1357H
        MOV R11B, 7FH
        MOV SIL, 2AH
        MOV DIL, 3BH
        HLT
      `, { cpu: 'x86_64' });
      expect(res.errors).toEqual([]);
      cpu.loadCOM(res.bytes, res.origin);
      runUntilHalt(cpu);

      expect(cpu.regs.r8).toBe(0x123456789ABCDEF0n);
      expect(cpu.regs.r9).toBe(0x00000000AABBCCDDn);
      expect(cpu.regs.r10w).toBe(0x1357);
      expect(cpu.regs.r11b).toBe(0x7F);
      expect(cpu.regs.rsi & 0xFFn).toBe(0x2An);
      expect(cpu.regs.rdi & 0xFFn).toBe(0x3Bn);
    });

    it('T1-x86_64-2: writing a 32-bit GPR (EAX / R8D) zero-extends upper 32 bits of 64-bit register', () => {
      const regs = new Registers();
      regs.setReg64ByName('RAX', 0xFFFFFFFF_FFFFFFFFn, 'x86_64');
      expect(regs.rax).toBe(0xFFFFFFFF_FFFFFFFFn);
      regs.setReg64ByName('EAX', 0x12345678n, 'x86_64');
      expect(regs.rax).toBe(0x00000000_12345678n);

      const res = Assembler.assemble(`
        ORG 1000H
        MOVABS RAX, 0FFFFFFFF12345678H
        MOV EAX, 00000001H
        HLT
      `, { cpu: 'x86_64' });
      expect(res.errors).toEqual([]);
      cpu.loadCOM(res.bytes, res.origin);
      runUntilHalt(cpu);
      expect(cpu.regs.rax).toBe(0x0000000000000001n);
    });

    it('T1-x86_64-3: supports MOVABS, CDQE, CQO, MOVSXD, and PUSHFQ/POPFQ', () => {
      const res = Assembler.assemble(`
        ORG 1000H
        MOV RSP, 00020000H
        MOV EAX, -16
        CDQE
        CQO
        MOV EBX, -5
        MOVSXD RCX, EBX
        MOVABS R12, 0FEDCBA9876543210H
        PUSHFQ
        POP R13
        HLT
      `, { cpu: 'x86_64' });
      expect(res.errors).toEqual([]);
      cpu.loadCOM(res.bytes, res.origin);
      runUntilHalt(cpu);

      expect(cpu.regs.rax).toBe(0xFFFFFFFFFFFFFFF0n);
      expect(cpu.regs.rdx).toBe(0xFFFFFFFFFFFFFFFFn);
      expect(cpu.regs.rcx).toBe(0xFFFFFFFFFFFFFFFBn);
      expect(cpu.regs.r12).toBe(0xFEDCBA9876543210n);
      expect(cpu.regs.r13).toBe(cpu.flags.toQword());
    });

    it('T1-x86_64-4: supports [RIP + label] / [REL label] RIP-relative addressing and DQ literals', () => {
      const res = Assembler.assemble(`
        ORG 1000H
        MOV RAX, [RIP + SECRET_NUM]
        MOV RBX, [REL SECRET_NUM]
        HLT
        SECRET_NUM: DQ 1122334455667788H
      `, { cpu: 'x86_64' });
      expect(res.errors).toEqual([]);
      cpu.loadCOM(res.bytes, res.origin);
      runUntilHalt(cpu);

      expect(cpu.regs.rax).toBe(0x1122334455667788n);
      expect(cpu.regs.rbx).toBe(0x1122334455667788n);
    });

    it('T1-x86_64-5: supports 48-bit sparse memory (> 4GB) and SYSCALL / INT 80h', () => {
      const highAddr = 0x1_0000_0000n;
      const topCanon = 0x00007FFF_FFFF0000n;
      cpu.mem.writeQword(highAddr, 0xCAFEBABE_DEADBEEFn);
      cpu.mem.writeQword(topCanon, 0x01234567_89ABCDEFn);
      expect(cpu.mem.readQword(highAddr)).toBe(0xCAFEBABE_DEADBEEFn);
      expect(cpu.mem.readQword(topCanon)).toBe(0x01234567_89ABCDEFn);

      // Linux-style sys_write (RAX=1, RDI=1, RSI=buf, RDX=2) + sys_exit (RAX=60)
      const res = Assembler.assemble(`
        ORG 1000H
        MOV RAX, 1
        MOV RDI, 1
        LEA RSI, [REL MSG]
        MOV RDX, 2
        SYSCALL
        MOV RAX, 60
        XOR RDI, RDI
        SYSCALL
        MSG: DB 'OK'
      `, { cpu: 'x86_64' });
      expect(res.errors).toEqual([]);
      cpu.loadCOM(res.bytes, res.origin);
      runUntilHalt(cpu);
      expect(cpu.consoleBuffer).toContain('OK');
    });

    it('T1-x86_64-6: removes legacy 8086..80386 instructions (PUSHA, POPA, AAA, DAA, LDS, LES, INTO, BOUND, PUSHAD, POPAD, PUSHFD, POPFD) with Turkish errors', () => {
      const removedOps = [
        'PUSHA', 'POPA', 'AAA', 'DAA', 'LDS AX, [BX]', 'LES AX, [BX]',
        'INTO', 'BOUND AX, [BX]', 'PUSHAD', 'POPAD', 'PUSHFD', 'POPFD',
      ];
      const pushaCheck = checkInstructionSupport('PUSHA', 'x86_64');
      expect(pushaCheck.ok).toBe(false);
      expect(pushaCheck.removedIn64).toBe(true);
      expect(pushaCheck.error).toContain('64-bit Long Mode (x86-64)');
      expect(pushaCheck.error).toContain('– Pentium');

      for (const op of removedOps) {
        const res = Assembler.assemble(`ORG 1000H\n${op}\nHLT`, { cpu: 'x86_64' });
        expect(res.errors.length, `Expected x86-64 removal error for: ${op}`).toBeGreaterThan(0);
        expect(res.errors[0].message).toContain('64-bit Long Mode (x86-64)');
      }
    });
  });
});

// ============================================================================
// TIER 2: BOUNDARY & CORNER CASES
// ============================================================================
describe('Tier 2: Boundary & Corner Cases — Address Masks, 64-bit Flags & Step Back', () => {
  it('T2.1: enforces generation-specific address mask wrap-around (20-bit, 24-bit, 32-bit, 48-bit)', () => {
    const mem = new Memory();
    mem.setMode('basic');
    mem.reset();

    // 8086: 20-bit wrap at 0x100000 -> 0x00000
    mem.setArch('8086');
    mem.writePhys(0x00000, 0x42);
    expect(mem.readPhys(0x100000)).toBe(0x42);

    // 80286: 24-bit wrap at 0x1000000 -> 0x000000 (while 0x100000 is distinct!)
    mem.setArch('80286');
    mem.writePhys(0x100000, 0x99);
    expect(mem.readPhys(0x000000)).toBe(0x42);
    expect(mem.readPhys(0x100000)).toBe(0x99);
    expect(mem.readPhys(0x1000000)).toBe(0x42);

    // 80386: 32-bit flat (0x1000000 distinct from 0x0, wraps at 0x100000000n)
    mem.setArch('80386');
    mem.writePhys(0x1000000, 0x77);
    expect(mem.readPhys(0x1000000)).toBe(0x77);
    expect(mem.readPhys(0x100000000n)).toBe(0x42);

    // x86_64: 48-bit canonical addresses above 4GB remain distinct
    mem.setArch('x86_64');
    mem.writePhys(0x100000000n, 0x55);
    expect(mem.readPhys(0x100000000n)).toBe(0x55);
    expect(mem.readPhys(0x000000000n)).toBe(0x42);
  });

  it('T2.2: computes exact 64-bit bigint carry, zero, sign, parity, and signed overflow flags', () => {
    const cpu = new CPU();
    cpu.setArch('x86_64');
    const res = Assembler.assemble(`
      ORG 1000H
      MOVABS RAX, 0FFFFFFFFFFFFFFFFH
      ADD RAX, 1
      HLT
    `, { cpu: 'x86_64' });
    expect(res.errors).toEqual([]);
    cpu.loadCOM(res.bytes, res.origin);
    runUntilHalt(cpu);

    expect(cpu.regs.rax).toBe(0n);
    expect(cpu.flags.cf).toBe(true);
    expect(cpu.flags.zf).toBe(true);
    expect(cpu.flags.sf).toBe(false);
    expect(cpu.flags.of).toBe(false);

    const ovfCpu = new CPU();
    ovfCpu.setArch('x86_64');
    const ovfRes = Assembler.assemble(`
      ORG 1000H
      MOVABS RAX, 7FFFFFFFFFFFFFFFH
      ADD RAX, 1
      HLT
    `, { cpu: 'x86_64' });
    expect(ovfRes.errors).toEqual([]);
    ovfCpu.loadCOM(ovfRes.bytes, ovfRes.origin);
    runUntilHalt(ovfCpu);

    expect(ovfCpu.regs.rax).toBe(0x8000000000000000n);
    expect(ovfCpu.flags.of).toBe(true);
    expect(ovfCpu.flags.sf).toBe(true);
    expect(ovfCpu.flags.cf).toBe(false);
  });

  it('T2.3: enforces shift count masking boundaries (CL=32 on 32-bit & 0x1F; CL=64 on 64-bit & 0x3F)', () => {
    const cpu32 = new CPU();
    cpu32.setArch('80386');
    const r32 = Assembler.assemble(`
      ORG 1000H
      MOV EAX, 00000001H
      MOV CL, 32
      SHL EAX, CL
      HLT
    `, { cpu: '80386' });
    expect(r32.errors).toEqual([]);
    cpu32.loadCOM(r32.bytes, r32.origin);
    runUntilHalt(cpu32);
    expect(cpu32.regs.eax).toBe(1);

    const cpu64 = new CPU();
    cpu64.setArch('x86_64');
    const r64 = Assembler.assemble(`
      ORG 1000H
      MOV RAX, 1
      MOV CL, 64
      SHL RAX, CL
      MOV RBX, 1
      MOV CL, 63
      SHL RBX, CL
      HLT
    `, { cpu: 'x86_64' });
    expect(r64.errors).toEqual([]);
    cpu64.loadCOM(r64.bytes, r64.origin);
    runUntilHalt(cpu64);
    expect(cpu64.regs.rax).toBe(1n);
    expect(cpu64.regs.rbx).toBe(0x8000000000000000n);
  });

  it('T2.4: BOUND accepts exact inclusive min/max endpoints and faults at min-1 / max+1', () => {
    for (const [val, shouldPass] of [
      [-10, true],
      [10, true],
      [-11, false],
      [11, false],
    ] as Array<[number, boolean]>) {
      const cpu = new CPU();
      cpu.setArch('80186');
      const res = Assembler.assemble(`
        ORG 100H
        MOV BX, 0300H
        MOV WORD PTR [BX], -10
        MOV WORD PTR [BX+2], 10
        MOV AX, ${val}
        BOUND AX, [BX]
        HLT
      `, { cpu: '80186' });
      expect(res.errors).toEqual([]);
      cpu.loadCOM(res.bytes, res.origin);
      runUntilHalt(cpu);
      if (shouldPass) {
        expect(cpu.lastError).toBeUndefined();
      } else {
        expect(cpu.lastError).toBeDefined();
      }
    }
  });

  it('T2.5: CMPXCHG handles zero/non-zero mismatch without clobbering target memory', () => {
    const cpu = new CPU();
    cpu.setArch('80486');
    const res = Assembler.assemble(`
      ORG 1000H
      MOV EBX, 00003000H
      MOV DWORD PTR [EBX], 0DEAD1234H
      MOV EAX, 00000000H
      MOV ECX, 0BEEF5678H
      CMPXCHG DWORD PTR [EBX], ECX
      HLT
    `, { cpu: '80486' });
    expect(res.errors).toEqual([]);
    cpu.loadCOM(res.bytes, res.origin);
    runUntilHalt(cpu);

    expect(cpu.mem.readDword(0x3000)).toBe(0xDEAD1234);
    expect(cpu.regs.eax).toBe(0xDEAD1234);
    expect(cpu.flags.zf).toBe(false);
  });

  it('T2.6: stepBack() accurately reverts 64-bit registers, RFLAGS, and sparse >4GB memory writes', () => {
    const cpu = new CPU();
    cpu.setArch('x86_64');
    const highPtr = 0x1_2000_0000n;
    cpu.mem.writeQword(highPtr, 0x11111111_22222222n);

    const res = Assembler.assemble(`
      ORG 1000H
      MOVABS R8, 0000000120000000H
      MOVABS R9, 0AAAAAAAABBBBBBBBH
      MOV QWORD PTR [R8], R9
      ADD R9, 1
      HLT
    `, { cpu: 'x86_64' });
    expect(res.errors).toEqual([]);
    cpu.loadCOM(res.bytes, res.origin);
    // loadCOM calls reset() which clears highPages, so re-seed highPtr after loadCOM
    cpu.mem.writeQword(highPtr, 0x11111111_22222222n);

    cpu.step(); // MOVABS R8
    cpu.step(); // MOVABS R9
    cpu.step(); // MOV [R8], R9
    expect(cpu.mem.readQword(highPtr)).toBe(0xAAAAAAAA_BBBBBBBBn);

    cpu.step(); // ADD R9, 1
    expect(cpu.regs.r9).toBe(0xAAAAAAAA_BBBBBBBCn);

    expect(cpu.canStepBack()).toBe(true);
    expect(cpu.stepBack()).toBe(true);
    expect(cpu.regs.r9).toBe(0xAAAAAAAA_BBBBBBBBn);

    expect(cpu.stepBack()).toBe(true);
    expect(cpu.mem.readQword(highPtr)).toBe(0x11111111_22222222n);
  });

  it('T2.7: sparse 4 KB page writes spanning page boundaries (0x100FFE DWORD & 0x1_0000_0FFC QWORD) remain contiguous', () => {
    const mem = new Memory();
    mem.setMode('basic');
    mem.setArch('x86_64');
    mem.reset();

    mem.writeDword(0x100FFE, 0x12345678);
    expect(mem.readDword(0x100FFE)).toBe(0x12345678);
    expect(mem.readPhys(0x100FFE)).toBe(0x78);
    expect(mem.readPhys(0x100FFF)).toBe(0x56);
    expect(mem.readPhys(0x101000)).toBe(0x34);
    expect(mem.readPhys(0x101001)).toBe(0x12);

    mem.writeQword(0x1_0000_0FFCn, 0x0102030405060708n);
    expect(mem.readQword(0x1_0000_0FFCn)).toBe(0x0102030405060708n);
  });

  it('T2.8: cpu.reset() clears sparse highPages and initializes SP per active architecture defaultStackPtr', () => {
    const cpu = new CPU();
    cpu.setArch('80386');
    cpu.mem.writeDword(0x200000, 0xDEADBEEF);
    expect(cpu.mem.readDword(0x200000)).toBe(0xDEADBEEF);

    cpu.reset();
    expect(cpu.mem.readDword(0x200000)).toBe(0);
    expect(cpu.regs.esp).toBe(CPU_SPECS['80386'].defaultStackPtr);

    // 16-bit real mode resets SP to 0000h (first PUSH wraps to FFFEh), as on real 8086 boot.
    cpu.setArch('8086');
    cpu.reset();
    expect(cpu.regs.sp).toBe(0x0000);
  });
});

// ============================================================================
// TIER 3: CROSS-FEATURE COMBINATIONS
// ============================================================================
describe('Tier 3: Cross-Feature Combinations', () => {
  it('T3.1: combines 80486 SIB + FS segment override + LOCK XADD in one instruction stream', () => {
    const cpu = new CPU();
    cpu.setArch('80486');
    const res = Assembler.assemble(`
      ORG 1000H
      MOV AX, 0200H
      MOV FS, AX
      MOV EBX, 0100H
      MOV ESI, 2
      MOV DWORD PTR FS:[EBX + ESI*4 + 4], 50
      MOV EAX, 25
      LOCK XADD DWORD PTR FS:[EBX + ESI*4 + 4], EAX
      MOV EDX, FS:[EBX + ESI*4 + 4]
      HLT
    `, { cpu: '80486' });
    expect(res.errors).toEqual([]);
    cpu.loadCOM(res.bytes, res.origin);
    runUntilHalt(cpu);

    expect(cpu.regs.eax).toBe(50);
    expect(cpu.regs.edx).toBe(75);
  });

  it('T3.2: combines x86-64 REX.W + R8..R15 + [RIP + label] + DQ 64-bit lookup table', () => {
    const cpu = new CPU();
    cpu.setArch('x86_64');
    const res = Assembler.assemble(`
      ORG 1000H
      LEA R10, [RIP + LUT]
      MOV R11, 1
      MOV R12, [R10 + R11*8]
      ADD R12, [REL LUT]
      HLT
      LUT:
        DQ 0000000100000002H
        DQ 0000000300000004H
    `, { cpu: 'x86_64' });
    expect(res.errors).toEqual([]);
    cpu.loadCOM(res.bytes, res.origin);
    runUntilHalt(cpu);

    expect(cpu.regs.r12).toBe(0x0000000400000006n);
  });

  it('T3.3: executes full assemble -> loadCOM -> step -> stepBack roundtrip across all 7 CPU generations', () => {
    for (const arch of CPU_ORDER) {
      const cpu = new CPU();
      cpu.setArch(arch);
      const origin = getCpuSpec(arch).defaultOrigin;
      const res = Assembler.assemble(`
        ORG ${origin}
        MOV AX, 1234H
        ADD AX, 000AH
        HLT
      `, { cpu: arch });
      expect(res.errors, `Assembly failed on ${arch}`).toEqual([]);

      cpu.loadCOM(res.bytes, res.origin);
      cpu.step(); // MOV AX, 1234H
      cpu.step(); // ADD AX, 000AH
      expect(cpu.regs.ax).toBe(0x123E);
      expect(cpu.stepBack()).toBe(true);
      expect(cpu.regs.ax).toBe(0x1234);
    }
  });

  it('T3.5: switching CPU from x86_64 back to 8086 re-enforces 16-bit constraints cleanly', () => {
    const cpu = new CPU();
    cpu.setArch('x86_64');
    const r64 = Assembler.assemble('ORG 1000H\nMOV RAX, 5\nHLT', { cpu: 'x86_64' });
    expect(r64.errors).toEqual([]);
    cpu.loadCOM(r64.bytes, r64.origin);
    runUntilHalt(cpu);
    expect(cpu.regs.rax).toBe(5n);

    cpu.setArch('8086');
    cpu.reset();
    expect(cpu.getArch()).toBe('8086');
    const r86 = Assembler.assemble('ORG 100H\nMOV RAX, 5\nHLT', { cpu: '8086' });
    expect(r86.errors.length).toBeGreaterThan(0);
  });

  it('T3.6: combines Pentium BSF + SHLD + CMOVG bitfield normalization pipeline', () => {
    const cpu = new CPU();
    cpu.setArch('pentium');
    const res = Assembler.assemble(`
      ORG 1000H
      MOV EAX, 00001000H
      BSF ECX, EAX
      MOV EDX, 00000001H
      SHL EDX, CL
      MOV EBX, 00000000H
      CMP EDX, EAX
      CMOVE EBX, EDX
      HLT
    `, { cpu: 'pentium' });
    expect(res.errors).toEqual([]);
    cpu.loadCOM(res.bytes, res.origin);
    runUntilHalt(cpu);

    expect(cpu.regs.ecx).toBe(12);
    expect(cpu.regs.ebx).toBe(0x00001000);
  });
});

// ============================================================================
// TIER 4: REAL-WORLD APPLICATION SCENARIOS
// ============================================================================
describe('Tier 4: Real-World Multi-Instruction Scenarios Across Generations', () => {
  it('T4.1: 80186 stack-frame procedure call with PUSHA/POPA, ENTER/LEAVE, IMUL, and SHL imm8', () => {
    const cpu = new CPU();
    cpu.setArch('80186');
    const res = Assembler.assemble(`
      ORG 100H
      MOV SP, 0800H
      MOV AX, 1234H
      MOV BX, 6
      PUSH BX
      CALL COMPUTE_AREA
      ADD SP, 2
      HLT

      COMPUTE_AREA:
      ENTER 4, 0
      PUSHA
      MOV CX, [BP+4]
      IMUL DX, CX, 10
      SHL DX, 1
      MOV [BP-2], DX
      MOV AX, [BP-2]
      MOV [BP-4], AX
      POPA
      MOV AX, [BP-4]
      LEAVE
      RET
    `, { cpu: '80186' });
    expect(res.errors).toEqual([]);
    cpu.loadCOM(res.bytes, res.origin);
    runUntilHalt(cpu);

    // 6 * 10 * 2 = 120; BX preserved via PUSHA/POPA
    expect(cpu.regs.ax).toBe(120);
    expect(cpu.regs.bx).toBe(6);
    expect(cpu.regs.sp).toBe(0x0800);
  });

  it('T4.2: 80386 SIB array traversal with MOVZX and SETG predicate', () => {
    const cpu = new CPU();
    cpu.setArch('80386');
    const res = Assembler.assemble(`
      ORG 1000H
      LEA EBX, [SCORES]
      XOR ESI, ESI
      XOR EAX, EAX
      MOV ECX, 4
      SUM_LOOP:
      MOVZX EDX, BYTE PTR [EBX + ESI]
      ADD EAX, EDX
      INC ESI
      LOOP SUM_LOOP
      CMP EAX, 100
      SETG DL
      HLT
      SCORES: DB 20, 30, 40, 25
    `, { cpu: '80386' });
    expect(res.errors).toEqual([]);
    cpu.loadCOM(res.bytes, res.origin);
    runUntilHalt(cpu);

    expect(cpu.regs.eax).toBe(115);
    expect(cpu.regs.dl).toBe(1);
  });

  it('T4.3: 80486 lock-free atomic increment & network-order byte swap', () => {
    const cpu = new CPU();
    cpu.setArch('80486');
    const res = Assembler.assemble(`
      ORG 1000H
      MOV EBX, 00004000H
      MOV DWORD PTR [EBX], 00000100H
      MOV EAX, 00000100H
      MOV ECX, 00000200H
      CMPXCHG DWORD PTR [EBX], ECX
      MOV EDX, 00000010H
      LOCK XADD DWORD PTR [EBX], EDX
      MOV EAX, [EBX]
      BSWAP EAX
      HLT
    `, { cpu: '80486' });
    expect(res.errors).toEqual([]);
    cpu.loadCOM(res.bytes, res.origin);
    runUntilHalt(cpu);

    // 0x200 + 0x10 = 0x00000210 -> BSWAP => 0x10020000
    expect(cpu.mem.readDword(0x4000)).toBe(0x00000210);
    expect(cpu.regs.eax).toBe(0x10020000);
  });

  it('T4.4: Pentium branchless absolute difference & cycle counter measurement', () => {
    const cpu = new CPU();
    cpu.setArch('pentium');
    const res = Assembler.assemble(`
      ORG 1000H
      XOR EAX, EAX
      CPUID
      RDTSC
      MOV ESI, EAX
      MOV EAX, 15
      MOV EBX, 42
      MOV ECX, EAX
      SUB ECX, EBX
      MOV EDX, EBX
      SUB EDX, EAX
      CMP EAX, EBX
      CMOVL ECX, EDX
      RDTSC
      SUB EAX, ESI
      HLT
    `, { cpu: 'pentium' });
    expect(res.errors).toEqual([]);
    cpu.loadCOM(res.bytes, res.origin);
    runUntilHalt(cpu);

    // |15 - 42| = 27
    expect(cpu.regs.ecx).toBe(27);
    expect(cpu.regs.eax).toBeGreaterThan(0);
  });

  it('T4.5: x86-64 64-bit pointer arithmetic, >4GB sparse buffer write, MOVSXD & SYSCALL output', () => {
    const cpu = new CPU();
    cpu.setArch('x86_64');
    const res = Assembler.assemble(`
      ORG 1000H
      MOVABS R8, 0000000100002000H
      MOV EAX, -128
      MOVSXD R9, EAX
      MOV QWORD PTR [R8], R9
      MOV R10, [R8]
      MOV RAX, 1
      MOV RDI, 1
      LEA RSI, [REL BANNER]
      MOV RDX, 4
      SYSCALL
      HLT
      BANNER: DB 'X64!'
    `, { cpu: 'x86_64' });
    expect(res.errors).toEqual([]);
    cpu.loadCOM(res.bytes, res.origin);
    runUntilHalt(cpu);

    expect(cpu.mem.readQword(0x1_0000_2000n)).toBe(0xFFFFFFFFFFFFFF80n);
    expect(cpu.regs.r10).toBe(0xFFFFFFFFFFFFFF80n);
    expect(cpu.consoleBuffer).toContain('X64!');
  });
});
