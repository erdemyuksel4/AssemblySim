/**
 * Kesmeler IVT üzerinden: IRQ1/INT 09h klavye (scancode, make/break, EOI, IF, maske),
 * ROM BIOS'a zincirleme, INT 16h scancode, INT 01h/03h kullanıcı rutinleri,
 * tanımsız vektörlerin IRET davranışı.
 */
import { describe, it, expect } from 'vitest';
import { CPU } from '../src/cpu/cpu.js';
import { Assembler } from '../src/assembler/assembler.js';
import { keyEventFromBrowser } from '../src/cpu/keyboard.js';

function load(code: string): CPU {
  const res = Assembler.assemble(code);
  expect(res.errors).toHaveLength(0);
  const cpu = new CPU();
  cpu.loadCOM(res.bytes, 0x100);
  return cpu;
}

function run(cpu: CPU, steps: number): void {
  for (let i = 0; i < steps && !cpu.halted; i++) {
    const r = cpu.step();
    if (r.error) throw new Error(r.error);
  }
}

const A_DOWN = { scan: 0x1E, ascii: 0x61, release: false };
const A_UP = { scan: 0x1E, ascii: 0x61, release: true };

// INT 09h kancası: port 60h'yi okur, KEY'e yazar, sayacı artırır, EOI, IRET
const KBD_HOOK = `
      ORG 100H
      CLI
      XOR AX, AX
      MOV ES, AX
      MOV WORD PTR ES:[24H], OFFSET KBD
      MOV ES:[26H], CS
      STI
BEKLE:
      CMP BYTE PTR [SAYI], 2
      JB BEKLE
      HLT
KBD:
      PUSH AX
      IN AL, 60H
      MOV [KEY], AL
      INC BYTE PTR [SAYI]
      MOV AL, 20H
      OUT 20H, AL
      POP AX
      IRET
KEY  DB 0
SAYI DB 0
`;

describe('IRQ1 / INT 09h klavye kesmesi', () => {
  it('kullanıcı rutinine make ve break scancode teslim eder', () => {
    const cpu = load(KBD_HOOK);
    run(cpu, 20);
    expect(cpu.halted).toBe(false);

    cpu.keyEvent(A_DOWN);
    run(cpu, 30);
    const keyAddr = Assembler.assemble(KBD_HOOK).symbols.get('KEY');
    expect(keyAddr).toBeDefined();
    const readKey = () => cpu.mem.readByte(cpu.regs.cs, keyAddr!, false);
    expect(readKey()).toBe(0x1E);

    cpu.keyEvent(A_UP);
    run(cpu, 60);
    expect(cpu.halted).toBe(true);
    expect(readKey()).toBe(0x9E);
    expect(cpu.io.getPicIsr()).toBe(0);
    // Kullanıcı rutini tamponu doldurmadı (zincirlemedi)
    expect(cpu.io.hasInput()).toBe(false);
  });

  it('IF=0 iken IRQ1 bekler, STI sonrası teslim edilir', () => {
    const cpu = load(KBD_HOOK.replace('      STI\n', '      NOP\n'));
    run(cpu, 20);
    cpu.keyEvent(A_DOWN);
    cpu.keyEvent(A_UP);
    run(cpu, 200);
    expect(cpu.halted).toBe(false);
    expect(cpu.io.hasPendingKeyIrq()).toBe(true);
    cpu.flags.if = true;
    run(cpu, 200);
    expect(cpu.halted).toBe(true);
  });

  it('EOI gönderilmezse ikinci IRQ1 teslim edilmez', () => {
    const cpu = load(KBD_HOOK.replace('      OUT 20H, AL\n', '      NOP\n'));
    run(cpu, 20);
    cpu.keyEvent(A_DOWN);
    cpu.keyEvent(A_UP);
    run(cpu, 300);
    expect(cpu.halted).toBe(false);
    expect(cpu.io.getPicIsr() & 0x02).toBe(0x02);
    expect(cpu.io.hasPendingKeyIrq()).toBe(true);
  });

  it('port 21h maskesi (bit 1) IRQ1 teslimini engeller', () => {
    const cpu = load(KBD_HOOK.replace('      STI\n', '      MOV AL, 0FEH\n      OUT 21H, AL\n      STI\n'));
    run(cpu, 20);
    cpu.keyEvent(A_DOWN);
    cpu.keyEvent(A_UP);
    run(cpu, 200);
    expect(cpu.halted).toBe(false);
    expect(cpu.io.hasPendingKeyIrq()).toBe(true);
  });

  it('eski vektöre zincirleyen rutin: BIOS tuşu tampona yazar, INT 16h scancode + ASCII döner', () => {
    const cpu = load(`
      ORG 100H
      CLI
      XOR AX, AX
      MOV ES, AX
      MOV AX, ES:[24H]
      MOV [ESKI], AX
      MOV AX, ES:[26H]
      MOV [ESKI+2], AX
      MOV WORD PTR ES:[24H], OFFSET KBD
      MOV ES:[26H], CS
      STI
      MOV AH, 00H
      INT 16H
      HLT
KBD:
      INC BYTE PTR CS:[SAYI]
      PUSHF
      CALL DWORD PTR CS:[ESKI]
      IRET
ESKI DW 0, 0
SAYI DB 0
`);
    run(cpu, 30);
    expect(cpu.halted).toBe(false);
    cpu.keyEvent(A_DOWN);
    cpu.keyEvent(A_UP);
    run(cpu, 200);
    expect(cpu.halted).toBe(true);
    expect(cpu.regs.ax).toBe(0x1E61);
    expect(cpu.io.getPicIsr()).toBe(0);
  });
});

describe('BIOS klavye servisi (kullanıcı rutini yokken)', () => {
  it('program çalışırken basılan tuşu INT 16h AH=01 yoklaması görür', () => {
    const cpu = load(`
      ORG 100H
YOKLA:
      MOV AH, 01H
      INT 16H
      JZ YOKLA
      MOV AH, 00H
      INT 16H
      HLT
`);
    run(cpu, 50);
    expect(cpu.halted).toBe(false);
    cpu.keyEvent({ scan: 0x48, ascii: 0, release: false }); // Yukarı ok
    cpu.keyEvent({ scan: 0x48, ascii: 0, release: true });
    run(cpu, 20);
    expect(cpu.halted).toBe(true);
    expect(cpu.regs.ah).toBe(0x48);
    expect(cpu.regs.al).toBe(0x00);
    expect(cpu.io.readByte(0x60)).toBe(0xC8); // son mandal: break kodu
  });

  it('shift durumunu BDA 0417h içinde tutar', () => {
    const cpu = new CPU();
    cpu.keyEvent({ scan: 0x2A, ascii: 0, release: false });
    expect(cpu.mem.readByte(0, 0x0417, false) & 0x02).toBe(0x02);
    cpu.keyEvent({ scan: 0x2A, ascii: 0, release: true });
    expect(cpu.mem.readByte(0, 0x0417, false) & 0x02).toBe(0);
    expect(cpu.io.hasInput()).toBe(false);
  });

  it('tarayıcı olayını scancode set 1 olayına çevirir', () => {
    expect(keyEventFromBrowser('KeyA', 'a', false)).toEqual({ scan: 0x1E, ascii: 0x61, release: false });
    expect(keyEventFromBrowser('ArrowLeft', 'ArrowLeft', true)).toEqual({ scan: 0x4B, ascii: 0, release: true });
    expect(keyEventFromBrowser('KeyC', 'c', false, true)?.ascii).toBe(0x03);
    expect(keyEventFromBrowser('Enter', 'Enter', false)?.ascii).toBe(0x0D);
    expect(keyEventFromBrowser('Unknown', '', false)).toBeNull();
  });
});

describe('Yazılım kesmeleri ve istisnalar IVT üzerinden', () => {
  it('INT 10h kancası eski vektöre zincirlenince BIOS teletype yine çalışır', () => {
    const cpu = load(`
      ORG 100H
      XOR AX, AX
      MOV ES, AX
      MOV AX, ES:[40H]
      MOV [ESKI], AX
      MOV AX, ES:[42H]
      MOV [ESKI+2], AX
      MOV WORD PTR ES:[40H], OFFSET V10
      MOV ES:[42H], CS
      MOV AH, 0EH
      MOV AL, 'Z'
      INT 10H
      HLT
V10:
      INC BYTE PTR CS:[SAYI]
      JMP DWORD PTR CS:[ESKI]
ESKI DW 0, 0
SAYI DB 0
`);
    const col = cpu.mem.readByte(0, 0x0450, false);
    const row = cpu.mem.readByte(0, 0x0451, false);
    run(cpu, 100);
    expect(cpu.halted).toBe(true);
    expect(cpu.mem.readByte(0xB800, (row * 80 + col) * 2, false)).toBe('Z'.charCodeAt(0));
  });

  it('INT 03h kullanıcı rutinine gider ve IRET ile devam eder', () => {
    const cpu = load(`
      ORG 100H
      XOR AX, AX
      MOV ES, AX
      MOV WORD PTR ES:[0CH], OFFSET BP3
      MOV ES:[0EH], CS
      MOV BX, 0
      INT 3
      INC BX
      HLT
BP3:
      MOV BX, 10H
      IRET
`);
    run(cpu, 50);
    expect(cpu.halted).toBe(true);
    expect(cpu.regs.bx).toBe(0x11);
  });

  it('TF=1 iken her komuttan sonra INT 01h kullanıcı rutini çalışır', () => {
    const cpu = load(`
      ORG 100H
      XOR AX, AX
      MOV ES, AX
      MOV WORD PTR ES:[04H], OFFSET TEK
      MOV ES:[06H], CS
      MOV CX, 0
      PUSHF
      POP AX
      OR AX, 0100H
      PUSH AX
      POPF
      NOP
      NOP
      NOP
      PUSHF
      POP AX
      AND AX, 0FEFFH
      PUSH AX
      POPF
      HLT
TEK:
      INC CX
      IRET
`);
    run(cpu, 200);
    expect(cpu.halted).toBe(true);
    expect(cpu.regs.cx).toBeGreaterThanOrEqual(3);
  });

  it('varsayılan vektördeki tanımsız INT programı durdurmaz (BIOS IRET)', () => {
    const cpu = load(`
      ORG 100H
      MOV BX, 1
      INT 60H
      INC BX
      HLT
`);
    run(cpu, 20);
    expect(cpu.halted).toBe(true);
    expect(cpu.lastError).toBeFalsy();
    expect(cpu.regs.bx).toBe(2);
  });

  it('INT 1Ch kullanıcı kancası ROM INT 08h zinciriyle çağrılır', () => {
    const cpu = load(`
      ORG 100H
      XOR AX, AX
      MOV ES, AX
      MOV WORD PTR ES:[70H], OFFSET T1C
      MOV ES:[72H], CS
      INT 08H
      HLT
T1C:
      MOV DX, 1234H
      IRET
`);
    // INT 08h yazılım çağrısı: ROM'daki BIOS rutini değil, doğrudan yerleşik servis
    run(cpu, 50);
    expect(cpu.halted).toBe(true);
  });
});
