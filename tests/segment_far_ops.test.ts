import { describe, it, expect } from 'vitest';
import { Assembler } from '../src/assembler/assembler.js';
import { CPU } from '../src/cpu/cpu.js';

describe('Segment Registers & Far Control Transfer (JMP/CALL/RETF)', () => {
  it('encodes and executes direct JMP seg:off (0xEA) updating CS and IP', () => {
    const res = Assembler.assemble(`
      ORG 100h
      JMP 1000h:0200h
    `);
    expect(res.errors).toHaveLength(0);
    expect(Array.from(res.bytes)).toEqual([0xEA, 0x00, 0x02, 0x00, 0x10]);

    const cpu = new CPU();
    cpu.loadCOM(res.bytes, 0x100);
    const info = cpu.step();

    expect(cpu.regs.cs).toBe(0x1000);
    expect(cpu.regs.ip).toBe(0x0200);
    expect(info.changedRegs).toContain('CS');
    expect(info.changedRegs).toContain('IP');
  });

  it('encodes and executes JMP FAR PTR seg:off (0xEA)', () => {
    const res = Assembler.assemble(`
      ORG 100h
      JMP FAR PTR 2000h:0050h
    `);
    expect(res.errors).toHaveLength(0);
    expect(Array.from(res.bytes)).toEqual([0xEA, 0x50, 0x00, 0x00, 0x20]);

    const cpu = new CPU();
    cpu.loadCOM(res.bytes, 0x100);
    cpu.step();

    expect(cpu.regs.cs).toBe(0x2000);
    expect(cpu.regs.ip).toBe(0x0050);
  });

  it('encodes and executes indirect JMP FAR [mem] (FF /5) updating CS and IP', () => {
    const res = Assembler.assemble(`
      ORG 100h
      MOV BX, 0500h
      JMP FAR [BX]
    `);
    expect(res.errors).toHaveLength(0);

    const cpu = new CPU();
    cpu.loadCOM(res.bytes, 0x100);
    // Write far pointer 3000h:0400h at DS:0500h (IP low/high, CS low/high)
    cpu.mem.writeWord(0x0000, 0x0500, 0x0400, false);
    cpu.mem.writeWord(0x0000, 0x0502, 0x3000, false);

    cpu.step(); // MOV BX, 0500h
    const info = cpu.step(); // JMP FAR [BX]

    expect(cpu.regs.cs).toBe(0x3000);
    expect(cpu.regs.ip).toBe(0x0400);
    expect(info.changedRegs).toContain('CS');
  });

  it('encodes and executes direct CALL seg:off (0x9A) and RETF (0xCB)', () => {
    const mainRes = Assembler.assemble(`
      ORG 100h
      CALL 1000h:0000h
      MOV BX, 1234h
      HLT
    `);
    expect(mainRes.errors).toHaveLength(0);
    expect(Array.from(mainRes.bytes.slice(0, 5))).toEqual([0x9A, 0x00, 0x00, 0x00, 0x10]);

    const subRes = Assembler.assemble(`
      ORG 0000h
      MOV AX, 0BEEFh
      RETF
    `);
    expect(subRes.errors).toHaveLength(0);
    expect(subRes.bytes[subRes.bytes.length - 1]).toBe(0xCB);

    const cpu = new CPU();
    cpu.loadCOM(mainRes.bytes, 0x100);
    cpu.regs.sp = 0xFFFE;
    cpu.mem.loadBytes(0x1000, 0x0000, subRes.bytes, 'code');

    cpu.step(); // CALL 1000h:0000h
    expect(cpu.regs.cs).toBe(0x1000);
    expect(cpu.regs.ip).toBe(0x0000);

    cpu.step(); // MOV AX, 0BEEFh
    expect(cpu.regs.ax).toBe(0xBEEF);

    cpu.step(); // RETF
    expect(cpu.regs.cs).toBe(0x0000);
    expect(cpu.regs.ip).toBe(0x0105);

    cpu.step(); // MOV BX, 1234h
    expect(cpu.regs.bx).toBe(0x1234);
  });

  it('encodes and executes indirect CALL FAR [mem] (FF /3) and RETF imm16 (0xCA)', () => {
    const mainRes = Assembler.assemble(`
      ORG 100h
      PUSH AX
      CALL FAR PTR [0600h]
      HLT
    `);
    expect(mainRes.errors).toHaveLength(0);

    const subRes = Assembler.assemble(`
      ORG 0000h
      MOV DX, 0CAFEh
      RETF 2
    `);
    expect(subRes.errors).toHaveLength(0);
    expect(Array.from(subRes.bytes.slice(-3))).toEqual([0xCA, 0x02, 0x00]);

    const cpu = new CPU();
    cpu.loadCOM(mainRes.bytes, 0x100);
    cpu.regs.sp = 0xFFFE;
    cpu.mem.writeWord(0x0000, 0x0600, 0x0000, false); // offset
    cpu.mem.writeWord(0x0000, 0x0602, 0x2000, false); // segment
    cpu.mem.loadBytes(0x2000, 0x0000, subRes.bytes, 'code');

    cpu.step(); // PUSH AX -> SP = FFFC
    expect(cpu.regs.sp).toBe(0xFFFC);

    cpu.step(); // CALL FAR PTR [0600h] -> SP = FFF8
    expect(cpu.regs.cs).toBe(0x2000);
    expect(cpu.regs.ip).toBe(0x0000);
    expect(cpu.regs.sp).toBe(0xFFF8);

    cpu.step(); // MOV DX, 0CAFEh
    expect(cpu.regs.dx).toBe(0xCAFE);

    cpu.step(); // RETF 2 -> pops IP, CS and adds 2 to SP -> SP = FFFE
    expect(cpu.regs.cs).toBe(0x0000);
    expect(cpu.regs.sp).toBe(0xFFFE);
  });
});
