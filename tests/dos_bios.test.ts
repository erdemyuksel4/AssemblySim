import { describe, it, expect } from 'vitest';
import { Assembler } from '../src/assembler/assembler.js';
import { CPU } from '../src/cpu/cpu.js';

function run8086(code: string, maxSteps = 500) {
  const res = Assembler.assemble(code, { cpu: '8086', syntax: 'masm', strictSyntax: false, defaultOrigin: 0x0100 });
  if (res.errors.length > 0) {
    throw new Error(`Derleme hatası: ${res.errors.map((e) => e.message).join('; ')}`);
  }
  const cpu = new CPU('8086');
  cpu.loadCOM(Array.from(res.bytes), res.origin);
  for (let i = 0; i < maxSteps; i++) {
    const step = cpu.step();
    if (step.error) throw new Error(step.error);
    if (step.halted) break;
  }
  return { cpu, regs: cpu.regs, flags: cpu.flags, mem: cpu.mem };
}

describe('DOS INT 21h ve BIOS servisleri', () => {
  it('VFS dosya oluşturma, yazma, seek, okuma ve kapatma (3Ch/40h/42h/3Fh/3Eh)', () => {
    const res = Assembler.assemble(`
      ORG 100h
      MOV AH, 3Ch
      MOV CX, 0
      MOV DX, OFFSET FNAME
      INT 21h
      MOV BX, AX
      MOV AH, 40h
      MOV CX, 5
      MOV DX, OFFSET MSG
      INT 21h
      MOV AH, 42h
      MOV AL, 0
      XOR CX, CX
      XOR DX, DX
      INT 21h
      MOV AH, 3Fh
      MOV CX, 5
      MOV DX, OFFSET BUF
      INT 21h
      MOV AH, 3Eh
      INT 21h
      MOV AH, 4Ch
      MOV AL, 0
      INT 21h
      FNAME DB 'TEST.TXT', 0
      MSG   DB 'HELLO'
      BUF   DB 5 DUP(0)
    `, { cpu: '8086', syntax: 'masm', strictSyntax: false, defaultOrigin: 0x100 });
    expect(res.errors).toEqual([]);
    const cpu = new CPU('8086');
    cpu.loadCOM(Array.from(res.bytes), res.origin);
    for (let i = 0; i < 200; i++) {
      const s = cpu.step();
      if (s.error) throw new Error(s.error);
      if (s.halted) break;
    }
    const bufAddr = res.symbols.get('BUF')!;
    const text = Array.from({ length: 5 }, (_, i) => String.fromCharCode(cpu.mem.readByte(0, bufAddr + i, false))).join('');
    expect(text).toBe('HELLO');
  });

  it('VFS dosya okuma/yazma ve MCB ayırma (48h/49h) + bilinmeyen işlev CF=1', () => {
    const res = Assembler.assemble(`
      ORG 100h
      MOV AH, 3Ch
      MOV CX, 0
      MOV DX, OFFSET FNAME
      INT 21h
      MOV BX, AX
      MOV AH, 40h
      MOV CX, 3
      MOV DX, OFFSET DATA
      INT 21h
      MOV AH, 3Eh
      INT 21h
      MOV AH, 48h
      MOV BX, 16
      INT 21h
      MOV SI, AX
      MOV ES, AX
      MOV AH, 49h
      INT 21h
      MOV AH, 7Fh
      INT 21h
      HLT
      FNAME DB 'A.BIN', 0
      DATA  DB 'ABC'
    `, { cpu: '8086', syntax: 'masm', strictSyntax: false, defaultOrigin: 0x100 });
    expect(res.errors).toEqual([]);
    const cpu = new CPU('8086');
    cpu.loadCOM(Array.from(res.bytes), res.origin);
    for (let i = 0; i < 200; i++) {
      const s = cpu.step();
      if (s.error) throw new Error(s.error);
      if (s.halted) break;
    }
    expect(cpu.regs.si).toBeGreaterThanOrEqual(0x2000);
    expect(cpu.flags.cf).toBe(true); // bilinmeyen 7Fh CF=1 döndürür, durdurmaz
    expect(cpu.regs.ax).toBe(1);
    const f = cpu.vfs.files.get('C:\\A.BIN');
    expect(f ? Array.from(f.data) : []).toEqual([65, 66, 67]);
  });

  it('BIOS INT 10h 0Fh, INT 15h 88h, INT 33h fare', () => {
    const { regs, flags } = run8086(`
      ORG 100h
      MOV AH, 0Fh
      INT 10h
      PUSH AX
      MOV AH, 88h
      INT 15h
      MOV SI, AX
      XOR AX, AX
      INT 33h
      POP BX
      HLT
    `);
    expect(regs.bl).toBe(0x03);
    expect(regs.si).toBe(0x3C00);
    expect(flags.cf).toBe(false);
    expect(regs.ax).toBe(0xFFFF);
  });
});
