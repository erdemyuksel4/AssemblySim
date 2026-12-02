/**
 * tests/divide_error_int00.test.ts
 *
 * Dedicated Automated Unit Test Suite for Milestone M2:
 * Authentic 8086 Divide Error (INT 00h) & Non-Silent Runtime Error Feedback.
 *
 * Verifies:
 * 1. 8-bit unsigned DIV (0xF6 /6) zero divisor & quotient overflow (> 0xFF)
 * 2. 16-bit unsigned DIV (0xF7 /6) zero divisor & quotient overflow (> 0xFFFF)
 * 3. 8-bit signed IDIV (0xF6 /7) zero divisor & quotient overflow (< -128 or > 127)
 * 4. 16-bit signed IDIV (0xF7 /7) zero divisor & quotient overflow (< -32768 or > 32767)
 * 5. AAM (0xD4) base = 0 Divide Error
 * 6. Authentic default BIOS halt error message format, intNumber: 0x00, and register preservation
 * 7. Custom IVT vector 0 handler dispatch, stack frame (FLAGS, CS, IP), IF/TF clearing, and IRET recovery
 * 8. ConsoleView setErrorState / clearErrorState, status badge text & styling preservation against setRunningState(false)
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { CPU } from '../src/cpu/cpu.js';
import { Memory } from '../src/cpu/memory.js';
import { ConsoleView } from '../src/ui/console.js';

// Helper to install IVT vector
function setIvtVector(mem: Memory, intNum: number, seg: number, off: number): void {
  const base = intNum * 4;
  mem.writeByte(0, base, off & 0xFF, false);
  mem.writeByte(0, base + 1, (off >> 8) & 0xFF, false);
  mem.writeByte(0, base + 2, seg & 0xFF, false);
  mem.writeByte(0, base + 3, (seg >> 8) & 0xFF, false);
}

// Lightweight mock DOM for Node environment
class MockClassList {
  private classes: Set<string> = new Set();
  constructor(initial: string = '') {
    initial.split(/\s+/).filter(Boolean).forEach(c => this.classes.add(c));
  }
  add(...names: string[]): void {
    names.forEach(n => this.classes.add(n));
  }
  remove(...names: string[]): void {
    names.forEach(n => this.classes.delete(n));
  }
  contains(name: string): boolean {
    return this.classes.has(name);
  }
  toString(): string {
    return Array.from(this.classes).join(' ');
  }
}

class MockElement {
  public tagName: string;
  public id: string = '';
  public classList: MockClassList;
  public style: Record<string, string> = {};
  public children: MockElement[] = [];
  public parentNode: MockElement | null = null;
  public textContent: string = '';
  private _innerHTML: string = '';

  constructor(tagName: string = 'div') {
    this.tagName = tagName.toUpperCase();
    this.classList = new MockClassList();
  }

  get className(): string {
    return this.classList.toString();
  }

  set className(val: string) {
    this.classList = new MockClassList(val);
  }

  get innerHTML(): string {
    return this._innerHTML;
  }

  set innerHTML(html: string) {
    this._innerHTML = html;
    this.children = [];
    this.parseSimpleHtml(html);
  }

  setAttribute(name: string, value: string): void {
    if (name === 'id') this.id = value;
    if (name === 'class') this.className = value;
  }

  appendChild(child: MockElement): MockElement {
    child.parentNode = this;
    this.children.push(child);
    return child;
  }

  querySelector(selector: string): MockElement | null {
    if (selector.startsWith('#')) {
      const targetId = selector.slice(1);
      if (this.id === targetId) return this;
      for (const child of this.children) {
        const found = child.querySelector(selector);
        if (found) return found;
      }
    }
    return null;
  }

  private parseSimpleHtml(html: string): void {
    const tagRegex = /<([a-zA-Z0-9]+)([^>]*)>(?:([\s\S]*?)<\/\1>)?/g;
    let match: RegExpExecArray | null;
    while ((match = tagRegex.exec(html)) !== null) {
      const el = new MockElement(match[1]);
      el.parentNode = this;
      const attrRegex = /([a-zA-Z0-9_-]+)(?:=["']([^"']*)["'])?/g;
      let aMatch: RegExpExecArray | null;
      while ((aMatch = attrRegex.exec(match[2])) !== null) {
        el.setAttribute(aMatch[1], aMatch[2] || '');
      }
      if (match[3]) {
        el.textContent = match[3].replace(/<[^>]*>/g, '');
      }
      this.children.push(el);
    }
  }
}

describe('Milestone M2: Authentic 8086 Divide Error (INT 00h)', () => {

  // ==========================================================================
  // 1. 8-Bit Unsigned DIV (0xF6 /6)
  // ==========================================================================
  describe('8-Bit Unsigned DIV (0xF6 /6)', () => {
    it('M2.1.1: triggers Divide Error on division by zero (BL = 0)', () => {
      const cpu = new CPU();
      // MOV AX, 002Ah (42) -> B8 2A 00
      // MOV BL, 00h        -> B3 00
      // DIV BL             -> F6 F3
      // HLT                -> F4
      cpu.loadCOM([0xB8, 0x2A, 0x00, 0xB3, 0x00, 0xF6, 0xF3, 0xF4]);
      cpu.step(); // MOV AX, 42
      cpu.step(); // MOV BL, 0
      const res = cpu.step(); // DIV BL

      expect(res.halted).toBe(true);
      expect(cpu.halted).toBe(true);
      expect(res.error).toBeDefined();
      expect(res.error).toMatch(/Divide Error \(INT 00h\)/i);
      expect(res.error).toContain('Division by zero or divide overflow');
    });

    it('M2.1.2: triggers Divide Error on quotient overflow (AX = 0100h, BL = 1)', () => {
      const cpu = new CPU();
      // AX = 256, BL = 1 -> quotient = 256 > 0xFF byte limit
      cpu.loadCOM([0xB8, 0x00, 0x01, 0xB3, 0x01, 0xF6, 0xF3, 0xF4]);
      cpu.step();
      cpu.step();
      const res = cpu.step(); // DIV BL

      expect(res.halted).toBe(true);
      expect(res.error).toMatch(/Divide Error \(INT 00h\)/i);
      expect(res.error).toContain('Division by zero or divide overflow');
    });

    it('M2.1.3: permits maximum boundary quotient 0xFF without false overflow (AX = 00FFh, BL = 1)', () => {
      const cpu = new CPU();
      // AX = 255, BL = 1 -> AL = 255 (0xFF), AH = 0 (no overflow)
      cpu.loadCOM([0xB8, 0xFF, 0x00, 0xB3, 0x01, 0xF6, 0xF3, 0xF4]);
      cpu.step();
      cpu.step();
      const res = cpu.step(); // DIV BL

      expect(res.halted).toBe(false);
      expect(cpu.halted).toBe(false);
      expect(cpu.regs.al).toBe(0xFF);
      expect(cpu.regs.ah).toBe(0x00);
    });

    it('M2.1.4: computes standard division and remainder correctly (AX = 0064h / 100, BL = 7)', () => {
      const cpu = new CPU();
      // 100 / 7 = 14 (0x0E), remainder 2
      cpu.loadCOM([0xB8, 0x64, 0x00, 0xB3, 0x07, 0xF6, 0xF3, 0xF4]);
      cpu.step();
      cpu.step();
      const res = cpu.step(); // DIV BL

      expect(res.halted).toBe(false);
      expect(cpu.regs.al).toBe(14);
      expect(cpu.regs.ah).toBe(2);
    });
  });

  // ==========================================================================
  // 2. 16-Bit Unsigned DIV (0xF7 /6)
  // ==========================================================================
  describe('16-Bit Unsigned DIV (0xF7 /6)', () => {
    it('M2.2.1: triggers Divide Error on 16-bit division by zero (BX = 0)', () => {
      const cpu = new CPU();
      // DX:AX = 0000:0020h, BX = 0 -> DIV BX
      cpu.loadCOM([0xBA, 0x00, 0x00, 0xB8, 0x20, 0x00, 0xBB, 0x00, 0x00, 0xF7, 0xF3, 0xF4]);
      cpu.step(); // MOV DX, 0
      cpu.step(); // MOV AX, 20h
      cpu.step(); // MOV BX, 0
      const res = cpu.step(); // DIV BX

      expect(res.halted).toBe(true);
      expect(res.error).toMatch(/Divide Error \(INT 00h\)/i);
      expect(res.error).toContain('Division by zero or divide overflow');
    });

    it('M2.2.2: triggers Divide Error on quotient overflow (DX:AX = 0001:0000h = 65536, BX = 1)', () => {
      const cpu = new CPU();
      // 65536 / 1 = 65536 > 0xFFFF limit -> overflow
      cpu.loadCOM([0xBA, 0x01, 0x00, 0xB8, 0x00, 0x00, 0xBB, 0x01, 0x00, 0xF7, 0xF3, 0xF4]);
      cpu.step();
      cpu.step();
      cpu.step();
      const res = cpu.step(); // DIV BX

      expect(res.halted).toBe(true);
      expect(res.error).toMatch(/Divide Error \(INT 00h\)/i);
    });

    it('M2.2.3: permits maximum boundary quotient 0xFFFF without false overflow', () => {
      const cpu = new CPU();
      // DX:AX = 0000:FFFFh (65535), BX = 1 -> AX = 65535, DX = 0
      cpu.loadCOM([0xBA, 0x00, 0x00, 0xB8, 0xFF, 0xFF, 0xBB, 0x01, 0x00, 0xF7, 0xF3, 0xF4]);
      cpu.step();
      cpu.step();
      cpu.step();
      const res = cpu.step(); // DIV BX

      expect(res.halted).toBe(false);
      expect(cpu.regs.ax).toBe(0xFFFF);
      expect(cpu.regs.dx).toBe(0x0000);
    });
  });

  // ==========================================================================
  // 3. 8-Bit Signed IDIV (0xF6 /7)
  // ==========================================================================
  describe('8-Bit Signed IDIV (0xF6 /7)', () => {
    it('M2.3.1: triggers Divide Error on 8-bit IDIV division by zero (BL = 0)', () => {
      const cpu = new CPU();
      // MOV AX, 0010h, MOV BL, 0, IDIV BL (F6 FB)
      cpu.loadCOM([0xB8, 0x10, 0x00, 0xB3, 0x00, 0xF6, 0xFB, 0xF4]);
      cpu.step();
      cpu.step();
      const res = cpu.step(); // IDIV BL

      expect(res.halted).toBe(true);
      expect(res.error).toMatch(/Divide Error \(INT 00h\)/i);
    });

    it('M2.3.2: triggers Divide Error on positive signed overflow (AX = 7FFFh = 32767, BL = 1)', () => {
      const cpu = new CPU();
      // 32767 / 1 = 32767 > +127 -> overflow
      cpu.loadCOM([0xB8, 0xFF, 0x7F, 0xB3, 0x01, 0xF6, 0xFB, 0xF4]);
      cpu.step();
      cpu.step();
      const res = cpu.step();

      expect(res.halted).toBe(true);
      expect(res.error).toMatch(/Divide Error \(INT 00h\)/i);
    });

    it('M2.3.3: triggers Divide Error on -128 / -1 overflow (AX = FF80h, BL = FFh)', () => {
      const cpu = new CPU();
      // -128 / -1 = +128 > +127 (cannot be represented in signed 8-bit)
      cpu.loadCOM([0xB8, 0x80, 0xFF, 0xB3, 0xFF, 0xF6, 0xFB, 0xF4]);
      cpu.step();
      cpu.step();
      const res = cpu.step();

      expect(res.halted).toBe(true);
      expect(res.error).toMatch(/Divide Error \(INT 00h\)/i);
    });

    it('M2.3.4: permits valid boundary quotients +127 and -128 without overflow', () => {
      const cpu = new CPU();
      // AX = 007Fh (+127), BL = 1 -> AL = 127 (7Fh), AH = 0
      cpu.loadCOM([0xB8, 0x7F, 0x00, 0xB3, 0x01, 0xF6, 0xFB, 0xF4]);
      cpu.step();
      cpu.step();
      const r1 = cpu.step();
      expect(r1.halted).toBe(false);
      expect(cpu.regs.al).toBe(127);

      // AX = FF80h (-128), BL = 1 -> AL = 0x80 (-128), AH = 0
      cpu.loadCOM([0xB8, 0x80, 0xFF, 0xB3, 0x01, 0xF6, 0xFB, 0xF4]);
      cpu.step();
      cpu.step();
      const r2 = cpu.step();
      expect(r2.halted).toBe(false);
      expect(cpu.regs.al).toBe(0x80);
    });
  });

  // ==========================================================================
  // 4. 16-Bit Signed IDIV (0xF7 /7)
  // ==========================================================================
  describe('16-Bit Signed IDIV (0xF7 /7)', () => {
    it('M2.4.1: triggers Divide Error on 16-bit IDIV division by zero', () => {
      const cpu = new CPU();
      // DX:AX = 0000:0010h, BX = 0 -> IDIV BX (F7 FB)
      cpu.loadCOM([0xBA, 0x00, 0x00, 0xB8, 0x10, 0x00, 0xBB, 0x00, 0x00, 0xF7, 0xFB, 0xF4]);
      cpu.step();
      cpu.step();
      cpu.step();
      const res = cpu.step();

      expect(res.halted).toBe(true);
      expect(res.error).toMatch(/Divide Error \(INT 00h\)/i);
    });

    it('M2.4.2: triggers Divide Error on positive signed overflow (> 32767)', () => {
      const cpu = new CPU();
      // DX:AX = 0001:0000h (65536), BX = 1 -> quot 65536 > 32767 -> overflow
      cpu.loadCOM([0xBA, 0x01, 0x00, 0xB8, 0x00, 0x00, 0xBB, 0x01, 0x00, 0xF7, 0xFB, 0xF4]);
      cpu.step();
      cpu.step();
      cpu.step();
      const res = cpu.step();

      expect(res.halted).toBe(true);
      expect(res.error).toMatch(/Divide Error \(INT 00h\)/i);
    });

    it('M2.4.3: triggers Divide Error on -32768 / -1 overflow', () => {
      const cpu = new CPU();
      // DX:AX = FFFF:8000h (-32768), BX = FFFFh (-1) -> quot +32768 > 32767 -> overflow
      cpu.loadCOM([0xBA, 0xFF, 0xFF, 0xB8, 0x00, 0x80, 0xBB, 0xFF, 0xFF, 0xF7, 0xFB, 0xF4]);
      cpu.step();
      cpu.step();
      cpu.step();
      const res = cpu.step();

      expect(res.halted).toBe(true);
      expect(res.error).toMatch(/Divide Error \(INT 00h\)/i);
    });

    it('M2.4.4: permits valid boundary quotients +32767 and -32768 without overflow', () => {
      const cpu = new CPU();
      // DX:AX = 0000:7FFFh (+32767), BX = 1 -> AX = 32767 (7FFFh), DX = 0
      cpu.loadCOM([0xBA, 0x00, 0x00, 0xB8, 0xFF, 0x7F, 0xBB, 0x01, 0x00, 0xF7, 0xFB, 0xF4]);
      cpu.step();
      cpu.step();
      cpu.step();
      const r1 = cpu.step();
      expect(r1.halted).toBe(false);
      expect(cpu.regs.ax).toBe(0x7FFF);
      expect(cpu.regs.dx).toBe(0x0000);

      // DX:AX = FFFF:8000h (-32768), BX = 1 -> AX = 0x8000 (-32768), DX = 0
      cpu.loadCOM([0xBA, 0xFF, 0xFF, 0xB8, 0x00, 0x80, 0xBB, 0x01, 0x00, 0xF7, 0xFB, 0xF4]);
      cpu.step();
      cpu.step();
      cpu.step();
      const r2 = cpu.step();
      expect(r2.halted).toBe(false);
      expect(cpu.regs.ax).toBe(0x8000);
      expect(cpu.regs.dx).toBe(0x0000);
    });
  });

  // ==========================================================================
  // 5. AAM (0xD4) Base 0 Divide Error
  // ==========================================================================
  describe('AAM (0xD4) Base 0 Divide Error', () => {
    it('M2.5.1: triggers Divide Error when AAM divisor base is 0 (D4 00)', () => {
      const cpu = new CPU();
      // MOV AL, 2Ah (42), AAM 00h (D4 00)
      cpu.loadCOM([0xB0, 0x2A, 0xD4, 0x00, 0xF4]);
      cpu.step(); // MOV AL, 2Ah
      const res = cpu.step(); // AAM 0

      expect(res.halted).toBe(true);
      expect(res.error).toMatch(/Divide Error \(INT 00h\)/i);
    });

    it('M2.5.2: executes standard AAM 10 (0x0A) normally without error', () => {
      const cpu = new CPU();
      // MOV AL, 2Ah (42 decimal), AAM 0Ah (D4 0A) -> AH = 4, AL = 2
      cpu.loadCOM([0xB0, 0x2A, 0xD4, 0x0A, 0xF4]);
      cpu.step();
      const res = cpu.step();

      expect(res.halted).toBe(false);
      expect(cpu.regs.ah).toBe(4);
      expect(cpu.regs.al).toBe(2);
      expect(cpu.flags.zf).toBe(false);
    });
  });

  // ==========================================================================
  // 6. Custom IVT Vector 0 Handler Execution & Stack Mechanics
  // ==========================================================================
  describe('Custom IVT Vector 0 ISR Dispatch & Recovery', () => {
    it('M2.6.1: dispatches to custom IVT vector 0 handler, pushes stack frame, clears IF/TF, and returns via IRET', () => {
      const cpu = new CPU();

      // Load COM binary at standard origin 0x0100h:
      // MOV BL, 0 (B3 00)
      // DIV BL    (F6 F3)
      // MOV CX, 42h (B9 42 00)
      // HLT       (F4)
      cpu.loadCOM([0xB3, 0x00, 0xF6, 0xF3, 0xB9, 0x42, 0x00, 0xF4], 0x0100);

      // Install custom ISR at 0000:0200h:
      // MOV AX, 0BEEFh (B8 EF BE)
      // IRET           (CF)
      cpu.mem.writeByte(0, 0x0200, 0xB8);
      cpu.mem.writeByte(0, 0x0201, 0xEF);
      cpu.mem.writeByte(0, 0x0202, 0xBE);
      cpu.mem.writeByte(0, 0x0203, 0xCF);

      // Register custom vector 0 -> 0000:0200h
      setIvtVector(cpu.mem, 0x00, 0x0000, 0x0200);

      // Ensure flags IF and TF were set to verify interrupt clearing
      cpu.flags.if = true;
      cpu.flags.tf = true;

      const spBefore = cpu.regs.sp;

      cpu.step(); // MOV BL, 0
      const divStep = cpu.step(); // DIV BL -> triggers custom IVT vector 0

      // Must NOT halt because custom handler is dispatched
      expect(divStep.halted).toBe(false);
      expect(cpu.halted).toBe(false);

      // Jumped to custom ISR at 0000:0200h
      expect(cpu.regs.cs).toBe(0x0000);
      expect(cpu.regs.ip).toBe(0x0200);

      // Stack frame: 3 words pushed (FLAGS, CS, return IP)
      expect(cpu.regs.sp).toBe((spBefore - 6) & 0xFFFF);

      // Hardware clears IF and TF on interrupt entry
      expect(cpu.flags.if).toBe(false);
      expect(cpu.flags.tf).toBe(false);

      // Step 1 of ISR: MOV AX, 0BEEFh
      cpu.step();
      expect(cpu.regs.ax).toBe(0xBEEF);

      // Step 2 of ISR: IRET -> pops IP, CS, FLAGS
      cpu.step();
      expect(cpu.regs.sp).toBe(spBefore);
      expect(cpu.flags.if).toBe(true);
      expect(cpu.flags.tf).toBe(true);

      // Return IP resumes at next instruction (MOV CX, 42h at 0104h)
      expect(cpu.regs.ip).toBe(0x0104);

      // Step instruction after IRET
      cpu.step(); // MOV CX, 42h
      expect(cpu.regs.cx).toBe(0x0042);
    });

    it('M2.6.2: authentic default handler halts with exact error formatting and intNumber', () => {
      const cpu = new CPU();
      // MOV AX, 10; MOV BL, 0; DIV BL
      cpu.loadCOM([0xB8, 0x0A, 0x00, 0xB3, 0x00, 0xF6, 0xF3, 0xF4]);
      cpu.step();
      cpu.step();
      const info = cpu.step(); // DIV BL

      expect(info.halted).toBe(true);
      expect(info.error).toContain('Divide Error (INT 00h) at 0000:0005 - Division by zero or divide overflow');
      expect(info.ipBefore).toBe(0x0005);
      expect(info.ipAfter).toBe(0x0005);
    });
  });

  // ==========================================================================
  // 7. ConsoleView Error State & Non-Silent Badge Feedback
  // ==========================================================================
  describe('ConsoleView Error State & Non-Silent Badge Feedback', () => {
    let container: MockElement;
    let mem: Memory;
    let consoleView: ConsoleView;

    beforeEach(() => {
      container = new MockElement('div');
      mem = new Memory();
      consoleView = new ConsoleView(container as unknown as HTMLElement, { memory: mem });
    });

    afterEach(() => {
      consoleView.destroy();
    });

    it('M2.7.1: setErrorState sets #crt-status-text to HATA: INT 00h and applies error styling', () => {
      consoleView.setErrorState('Divide Error (INT 00h) at 0000:0005 - Division by zero or divide overflow');

      const badge = container.querySelector('#crt-status-text');
      expect(badge).not.toBeNull();
      expect(badge!.textContent).toBe('HATA: INT 00h');
      expect(badge!.className).toContain('status-error');
      expect(badge!.style.color).toBe('#ef4444');
    });

    it('M2.7.2: setRunningState(false) does NOT revert status badge to HAZIR while in error state', () => {
      consoleView.setErrorState('Divide Error (INT 00h)');
      const badge = container.querySelector('#crt-status-text')!;
      expect(badge.textContent).toBe('HATA: INT 00h');

      // Attempt to stop/revert running state
      consoleView.setRunningState(false);

      // Badge must stay in error state!
      expect(badge.textContent).toBe('HATA: INT 00h');
      expect(badge.className).toContain('status-error');
    });

    it('M2.7.3: clearErrorState restores HAZIR and removes error class and style', () => {
      consoleView.setErrorState('Divide Error (INT 00h)');
      consoleView.clearErrorState();

      const badge = container.querySelector('#crt-status-text')!;
      expect(badge.textContent).toBe('HAZIR');
      expect(badge.className).not.toContain('status-error');
      expect(badge.style.color).toBe('#94a3b8');

      // Now setRunningState(false) works normally
      consoleView.setRunningState(false);
      expect(badge.textContent).toBe('HAZIR');
    });

    it('M2.7.4: handles generic non-INT00 error messages with HATA badge', () => {
      consoleView.setErrorState('Sözdizimi hatası: Bilinmeyen komut');
      const badge = container.querySelector('#crt-status-text')!;
      expect(badge.textContent).toBe('HATA');
      expect(badge.className).toContain('status-error');
    });
  });
});
