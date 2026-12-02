/**
 * MASM/TASM uyumluluğu: köşeli parantezsiz veri etiketi bellek operandıdır
 * (boyut DB/DW/DD tanımından), sabit ifadede parantez ve çarpma kullanılabilir.
 */
import { describe, it, expect } from 'vitest';
import { Assembler, type AssembleOptions } from '../src/assembler/assembler.js';
import { CPU } from '../src/cpu/cpu.js';

function run(code: string, options?: AssembleOptions) {
  const res = Assembler.assemble(code, options);
  expect(res.errors, JSON.stringify(res.errors)).toHaveLength(0);
  const cpu = new CPU();
  cpu.loadCOM(res.bytes, 0x100);
  for (let i = 0; i < 10000 && !cpu.halted; i++) {
    const r = cpu.step();
    if (r.error) throw new Error(r.error);
  }
  expect(cpu.halted).toBe(true);
  const addr = (name: string) => {
    const a = res.symbols.get(name);
    expect(a, name).toBeDefined();
    return a!;
  };
  return {
    cpu,
    res,
    addr,
    byte: (name: string, i = 0) => cpu.mem.readByte(cpu.regs.cs, addr(name) + i, false),
    word: (name: string, i = 0) => cpu.mem.readWord(cpu.regs.cs, addr(name) + i, false),
  };
}

function errorsOf(code: string, options?: AssembleOptions): string {
  return Assembler.assemble(code, options).errors.map(e => e.message).join('\n');
}

describe('Köşeli parantezsiz veri etiketi', () => {
  it('koddan sonra tanımlanan etikete MOV / INC / CMP uygulanır', () => {
    const p = run(`
      ORG 100H
      MOV AL, 7
      MOV SAYAC, AL
      MOV AX, 1234H
      MOV TOPLAM, AX
      INC SAYAC
      CMP SATIR, 0
      JNE SON
      MOV BX, TOPLAM
      MOV CL, SAYAC
SON:  HLT
      SAYAC  DB 0
      TOPLAM DW 0
      SATIR  DB 0
    `);
    expect(p.byte('SAYAC')).toBe(8);
    expect(p.word('TOPLAM')).toBe(0x1234);
    expect(p.cpu.regs.bx).toBe(0x1234);
    expect(p.cpu.regs.cl).toBe(8);
  });

  it('koddan önce tanımlanan etiket de içeriği okur', () => {
    const p = run(`
      ORG 100H
      JMP BASLA
      DEGER DW 0ABCDH
BASLA:
      MOV AX, DEGER
      HLT
    `);
    expect(p.cpu.regs.ax).toBe(0xABCD);
  });

  it('boyut tanımdan gelir: bellek–sabit işlemleri PTR istemez', () => {
    const p = run(`
      ORG 100H
      MOV B1, 5
      MOV W1, 1000H
      ADD W1, 234H
      SUB B1, 1
      DEC W1
      NEG B2
      SHL B3, 1
      PUSH W1
      POP DX
      HLT
      B1 DB 0
      KORUMA DB 0EEH
      W1 DW 0
      B2 DB 1
      B3 DB 3
    `);
    expect(p.byte('B1')).toBe(4);
    expect(p.byte('KORUMA')).toBe(0xEE);
    expect(p.word('W1')).toBe(0x1233);
    expect(p.cpu.regs.dx).toBe(0x1233);
    expect(p.byte('B2')).toBe(0xFF);
    expect(p.byte('B3')).toBe(6);
  });

  it('etiket+ofset, PTR ve segment öneki bellek operandıdır', () => {
    const p = run(`
      ORG 100H
      MOV AL, DIZI+2
      MOV BL, DIZI + 1 + 2 * 1
      MOV CX, WORD PTR DIZI
      MOV BYTE PTR DIZI+1, 99
      MOV DH, DS:DIZI
      HLT
      DIZI DB 10, 20, 30, 40
    `);
    expect(p.cpu.regs.al).toBe(30);
    expect(p.cpu.regs.bl).toBe(40);
    expect(p.cpu.regs.cx).toBe(0x140A);
    expect(p.byte('DIZI', 1)).toBe(99);
    expect(p.cpu.regs.dh).toBe(10);
  });

  it('OFFSET ve LEA adresi verir', () => {
    const p = run(`
      ORG 100H
      MOV SI, OFFSET DIZI
      LEA DI, DIZI+1
      LEA BX, UZAK
      MOV AL, [SI]
      HLT
      DIZI DB 55, 66
      UZAK DD 0
    `);
    expect(p.cpu.regs.si).toBe(p.addr('DIZI'));
    expect(p.cpu.regs.di).toBe(p.addr('DIZI') + 1);
    expect(p.cpu.regs.bx).toBe(p.addr('UZAK'));
    expect(p.cpu.regs.al).toBe(55);
  });

  it('CALL/JMP: DW değişkeni üzerinden dolaylı dallanır', () => {
    const p = run(`
      ORG 100H
      MOV HEDEF, OFFSET ALT
      CALL HEDEF
      MOV HEDEF, OFFSET SON
      JMP HEDEF
      MOV BX, 1
SON:  HLT
ALT:  MOV AX, 42
      RET
      HEDEF DW 0
    `);
    expect(p.cpu.regs.ax).toBe(42);
    expect(p.cpu.regs.bx).toBe(0);
  });

  it('EQU sabiti ve kod etiketi bellek operandı sayılmaz', () => {
    const p = run(`
      ORG 100H
      N EQU 9
      MOV AX, N
      MOV BX, KOD
KOD:  HLT
    `);
    expect(p.cpu.regs.ax).toBe(9);
    expect(p.cpu.regs.bx).toBe(p.addr('KOD'));
  });

  it('boyut uyuşmazlığı hata verir', () => {
    expect(errorsOf('ORG 100H\nMOV AX, B\nB DB 0')).toContain('Operand boyutları uyuşmuyor');
    expect(errorsOf('ORG 100H\nMOV W, AL\nW DW 0')).toContain('Operand boyutları uyuşmuyor');
    expect(errorsOf('ORG 100H\nXCHG AX, B\nB DB 0')).toContain('Operand boyutları uyuşmuyor');
    expect(errorsOf('ORG 100H\nTEST AX, B\nB DB 0')).toContain('Operand boyutları uyuşmuyor');
    expect(errorsOf('ORG 100H\nMOV DS, B\nB DB 0')).toContain('8-bit');
    expect(errorsOf('ORG 100H\nINC D\nD DD 0')).toContain('80386');
  });

  it('NASM sözdiziminde çıplak etiket adres olarak kalır', () => {
    const p = run('ORG 100H\nmov si, dizi\nhlt\ndizi db 1', { syntax: 'nasm' });
    expect(p.cpu.regs.si).toBe(p.addr('DIZI'));
  });
});

describe('Sabit ifadede parantez ve çarpma', () => {
  it('parantezli ve öncelikli ifadeler hesaplanır', () => {
    const p = run(`
      ORG 100H
      MOV DI, (12 * 80 + 34) * 2
      MOV SI, 12 * 160 + 68
      MOV AX, 2 * (3 + 4) * 5 - 1
      MOV BX, -(2 + 3)
      MOV CL, ((7))
      MOV DX, 100 - 2 * 3
      HLT
    `);
    expect(p.cpu.regs.di).toBe(1988);
    expect(p.cpu.regs.si).toBe(1988);
    expect(p.cpu.regs.ax).toBe(69);
    expect(p.cpu.regs.bx).toBe(0xFFFB);
    expect(p.cpu.regs.cl).toBe(7);
    expect(p.cpu.regs.dx).toBe(94);
  });

  it('EQU sabitleri (sonradan tanımlansa da) ifadede kullanılır', () => {
    const p = run(`
      ORG 100H
      MOV DI, (SATIR * 80 + SUTUN) * 2
      MOV AX, SATIR + SUTUN
      MOV SI, OFFSET DIZI + 2 * 2
      HLT
      SATIR EQU 12
      SUTUN EQU 34
      DIZI DB 8 DUP(0)
    `);
    expect(p.cpu.regs.di).toBe(1988);
    expect(p.cpu.regs.ax).toBe(46);
    expect(p.cpu.regs.si).toBe(p.addr('DIZI') + 4);
  });

  it('hatalı ifadeler Türkçe hata verir', () => {
    expect(errorsOf('MOV AX, (2 + 3')).toContain("')'");
    expect(errorsOf('MOV AX, 2 *')).toContain('Sabit ifade');
    expect(errorsOf('MOV AX, 2 3')).toContain('Sabit ifadede beklenmeyen sembol');
    expect(errorsOf('MOV AX, L * 2\nL: HLT')).toContain('çarpılamaz');
    expect(errorsOf('MOV AX, 10 - L\nL: HLT')).toContain('çıkarılamaz');
  });
});
