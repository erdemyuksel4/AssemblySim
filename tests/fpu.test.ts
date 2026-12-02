import { describe, expect, it } from 'vitest';
import { Assembler } from '../src/assembler/assembler.js';
import { CPU } from '../src/cpu/cpu.js';
import type { CpuArch } from '../src/cpu/isaSpec.js';

const hex = (bytes: ArrayLike<number>) => Array.from(bytes).map((b) => b.toString(16).toUpperCase().padStart(2, '0')).join(' ');

function enc(line: string, cpu: CpuArch = '8086'): string {
  const res = Assembler.assemble(line, { cpu, syntax: 'masm', strictSyntax: false, defaultOrigin: 0 });
  if (res.errors.length) throw new Error(String((res.errors[0] as { message?: string }).message ?? res.errors[0]));
  return hex(res.bytes);
}

function run(src: string, cpu: CpuArch = 'pentium', maxSteps = 2000) {
  const res = Assembler.assemble(src, { cpu, syntax: 'masm', strictSyntax: false, defaultOrigin: 0 });
  if (res.errors.length) throw new Error(String((res.errors[0] as { message?: string }).message ?? res.errors[0]));
  const c = new CPU(cpu);
  c.loadCOM(Array.from(res.bytes));
  for (let i = 0; i < maxSteps; i++) {
    const info = c.step();
    if (info.error && !info.halted) throw new Error(String(info.error));
    if (info.error) throw new Error(String(info.error));
    if (info.halted) break;
  }
  const sym = (name: string) => res.symbols.get(name.toUpperCase())!;
  const bytesAt = (name: string, n: number) => {
    const a = sym(name);
    return Array.from({ length: n }, (_, i) => c.mem.readByte(0, a + i, false));
  };
  return { cpu: c, sym, bytesAt };
}

const le = (bytes: number[]) => bytes.reduceRight((acc, b) => (acc << 8n) | BigInt(b), 0n);
const f64 = (bytes: number[]) => new DataView(new Uint8Array(bytes).buffer).getFloat64(0, true);

describe('x87 FPU — kodlama (Intel SDM / NASM ile aynı baytlar)', () => {
  it.each([
    ['FLD QWORD PTR [BX]', 'DD 07'],
    ['FLD DWORD PTR [BX]', 'D9 07'],
    ['FLD TBYTE PTR [SI]', 'DB 2C'],
    ['FSTP TBYTE PTR [SI]', 'DB 3C'],
    ['FILD WORD PTR [BX]', 'DF 07'],
    ['FILD QWORD PTR [BX]', 'DF 2F'],
    ['FISTP DWORD PTR [BX]', 'DB 1F'],
    ['FADD ST, ST(1)', 'D8 C1'],
    ['FADD ST(2), ST', 'DC C2'],
    ['FADDP ST(1), ST', 'DE C1'],
    ['FADD', 'DE C1'],
    ['FSUB ST(1), ST', 'DC E9'],
    ['FSUBR ST(1), ST', 'DC E1'],
    ['FDIVRP ST(1), ST', 'DE F1'],
    ['FDIVP ST(1), ST', 'DE F9'],
    ['FCOMPP', 'DE D9'],
    ['FCOM QWORD PTR [BX]', 'DC 17'],
    ['FIMUL WORD PTR [BX]', 'DE 0F'],
    ['FXCH ST(3)', 'D9 CB'],
    ['FSTSW AX', '9B DF E0'],
    ['FNSTSW AX', 'DF E0'],
    ['FSTCW WORD PTR [BX]', '9B D9 3F'],
    ['FLDCW WORD PTR [BX]', 'D9 2F'],
    ['FINIT', '9B DB E3'],
    ['FNINIT', 'DB E3'],
    ['FLDPI', 'D9 EB'],
    ['FSQRT', 'D9 FA'],
    ['FBSTP TBYTE PTR [BX]', 'DF 37'],
    ['FFREE ST(2)', 'DD C2'],
    ['ESC 1, [BX]', 'D8 0F'],
  ])('%s → %s', (src, bytes) => {
    expect(enc(src)).toBe(bytes);
  });

  it('P6 komutları: FCOMIP / FCMOVB / FUCOMI', () => {
    expect(enc('FCOMIP ST, ST(1)', 'pentium')).toBe('DF F1');
    expect(enc('FCMOVB ST, ST(2)', 'pentium')).toBe('DA C2');
    expect(enc('FUCOMI ST, ST(3)', 'pentium')).toBe('DB EB');
  });

  it('NASM yazımı st0/st1 kabul edilir', () => {
    const res = Assembler.assemble('fadd st0, st1', { cpu: '8086', syntax: 'nasm', strictSyntax: true, defaultOrigin: 0 });
    expect(res.errors).toEqual([]);
    expect(hex(res.bytes)).toBe('D8 C1');
  });
});

describe('x87 FPU — veri direktifleri', () => {
  it('DD/DQ/DT ondalıklı sabitleri doğru IEEE / 80-bit baytlarına çevirir', () => {
    const r = Assembler.assemble('A DD 1.5\nB DQ 0.1\nC DT 1.0\nD DQ -2.5e3', { cpu: 'pentium', syntax: 'masm', defaultOrigin: 0 });
    expect(r.errors).toEqual([]);
    const b = Array.from(r.bytes);
    expect(le(b.slice(0, 4))).toBe(0x3FC00000n);
    expect(le(b.slice(4, 12))).toBe(0x3FB999999999999An);
    expect(hex(b.slice(12, 22))).toBe('00 00 00 00 00 00 00 80 FF 3F');
    expect(f64(b.slice(22, 30))).toBe(-2500);
  });

  it('DT tamsayı paketli BCD olarak yazılır (MASM)', () => {
    const r = Assembler.assemble('X DT 1234', { cpu: '8086', syntax: 'masm', defaultOrigin: 0 });
    expect(hex(r.bytes)).toBe('34 12 00 00 00 00 00 00 00 00');
  });
});

describe('x87 FPU — çalıştırma', () => {
  it('(2.5 + 1.25) × 2 = 7.5', () => {
    const { bytesAt } = run(`
      FINIT
      FLD QWORD PTR [A]
      FADD QWORD PTR [B]
      FIMUL WORD PTR [K]
      FSTP QWORD PTR [R]
      HLT
      A DQ 2.5
      B DQ 1.25
      K DW 2
      R DQ 0
    `);
    expect(f64(bytesAt('R', 8))).toBe(7.5);
  });

  it('√2 ve π 80-bit olarak bit düzeyinde doğrudur', () => {
    const { bytesAt } = run(`
      FINIT
      FLD1
      FADD ST, ST
      FSQRT
      FSTP TBYTE PTR [S]
      FLDPI
      FSTP TBYTE PTR [P]
      HLT
      S DT 0.0
      P DT 0.0
    `);
    expect(hex(bytesAt('S', 10))).toBe('84 64 DE F9 33 F3 04 B5 FF 3F');
    expect(hex(bytesAt('P', 10))).toBe('35 C2 68 21 A2 DA 0F C9 00 40');
  });

  it('FISTP en yakın çifte yuvarlar; RC=sıfıra kesme FLDCW ile seçilir', () => {
    const { bytesAt } = run(`
      FINIT
      FLD QWORD PTR [H1]
      FISTP WORD PTR [O1]
      FLD QWORD PTR [H2]
      FISTP WORD PTR [O2]
      FLDCW WORD PTR [CW]
      FLD QWORD PTR [H2]
      FISTP WORD PTR [O3]
      HLT
      H1 DQ 2.5
      H2 DQ -3.5
      CW DW 0F7Fh
      O1 DW 0
      O2 DW 0
      O3 DW 0
    `);
    expect(le(bytesAt('O1', 2))).toBe(2n);
    expect(le(bytesAt('O2', 2))).toBe(0xFFFCn); // -4
    expect(le(bytesAt('O3', 2))).toBe(0xFFFDn); // -3 (kesme)
  });

  it('FCOM + FSTSW AX + SAHF ile dallanma', () => {
    const { cpu } = run(`
      FINIT
      FLD QWORD PTR [X]
      FCOMP QWORD PTR [Y]
      FSTSW AX
      SAHF
      JB KUCUK
      MOV CX, 2
      HLT
    KUCUK:
      MOV CX, 1
      HLT
      X DQ 1.0
      Y DQ 2.0
    `);
    expect(cpu.regs.cx).toBe(1);
  });

  it('FCOMI EFLAGS ayarlar (Pentium)', () => {
    const { cpu } = run(`
      FINIT
      FLD QWORD PTR [Y]
      FLD QWORD PTR [X]
      FCOMIP ST, ST(1)
      JA BUYUK
      MOV CX, 2
      HLT
    BUYUK:
      MOV CX, 1
      HLT
      X DQ 5.0
      Y DQ 2.0
    `, 'pentium');
    expect(cpu.regs.cx).toBe(1);
  });

  it('Boş yığından okuma: IE + SF (yığın boşalması), sonuç belirsiz NaN', () => {
    const { cpu } = run(`
      FINIT
      FADD ST, ST(1)
      HLT
    `);
    expect(cpu.regs.fpuSw & 0x41).toBe(0x41);
  });

  it('Maskelenmemiş sıfıra bölme #MF üretir', () => {
    expect(() => run(`
      FINIT
      FLDCW WORD PTR [CW]
      FLD1
      FLDZ
      FDIVP ST(1), ST
      HLT
      CW DW 037Bh
    `)).toThrow(/#MF/);
  });

  it('FSIN/FCOS/FPATAN double kesinliğinde doğrudur', () => {
    const { bytesAt } = run(`
      FINIT
      FLDPI
      FIDIV WORD PTR [SIX]
      FSIN
      FSTP QWORD PTR [R1]
      FLD1
      FLD1
      FPATAN
      FSTP QWORD PTR [R2]
      HLT
      SIX DW 6
      R1 DQ 0.0
      R2 DQ 0.0
    `);
    expect(f64(bytesAt('R1', 8))).toBeCloseTo(0.5, 14);
    expect(f64(bytesAt('R2', 8))).toBeCloseTo(Math.PI / 4, 14);
  });

  it('FBSTP paketli BCD yazar; FBLD geri okur', () => {
    const { bytesAt } = run(`
      FINIT
      FILD WORD PTR [N]
      FBSTP TBYTE PTR [B]
      FBLD TBYTE PTR [B]
      FISTP WORD PTR [M]
      HLT
      N DW -1234
      B DT 0
      M DW 0
    `);
    expect(hex(bytesAt('B', 10))).toBe('34 12 00 00 00 00 00 00 00 80');
    expect(le(bytesAt('M', 2))).toBe(BigInt.asUintN(16, -1234n));
  });

  it('Step Back FPU durumunu geri alır', () => {
    const res = Assembler.assemble('FINIT\nFLD1\nFLDZ\nHLT', { cpu: '8086', syntax: 'masm', defaultOrigin: 0 });
    const c = new CPU('pentium');
    c.loadCOM(Array.from(res.bytes));
    c.step(); c.step();
    const topAfterOne = c.regs.fpuTop;
    c.step();
    expect(c.regs.fpuTop).toBe((topAfterOne - 1) & 7);
    c.stepBack();
    expect(c.regs.fpuTop).toBe(topAfterOne);
  });
});
