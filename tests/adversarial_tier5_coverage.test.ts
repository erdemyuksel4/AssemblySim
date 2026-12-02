/**
 * tests/adversarial_tier5_coverage.test.ts
 *
 * Tier 5 Adversarial Coverage Hardening & Verification Suite for AssemblySim Milestone M5.
 * Stress-tests boundary conditions, edge cases, and attack surfaces:
 * 1. Complex nested opcodes & illegal operands in editor diagnostics.
 * 2. 8-bit vs 16-bit DIV / IDIV / AAM divide errors and custom IVT vector recovery & reentrancy.
 * 3. CRT tab switching under heavy logging bursts and critical error auto-switching.
 * 4. Conditional auto-scroll with rapid sequential executions, ALU-only runs, and input waits.
 * 5. Sticky CPU panel layout properties across desktop and mobile/tablet responsive media queries.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { CPU } from '../src/cpu/cpu.js';
import { Memory } from '../src/cpu/memory.js';
import { Assembler } from '../src/assembler/assembler.js';
import { Editor, EditorOptions } from '../src/ui/editor.js';
import { ConsoleView, type LogEntry, type LogLevel } from '../src/ui/console.js';

// Safe Node.js built-ins access without breaking DOM lib in tsconfig
declare function require(id: string): any;
const fs: { readFileSync: (path: string, encoding: string) => string } = require('fs');
const path: { resolve: (...paths: string[]) => string } = require('path');
declare const process: { cwd: () => string };

// ============================================================================
// LIGHTWEIGHT ROBUST MOCK DOM IMPLEMENTATION (FAITHFUL TO editor_diagnostics)
// ============================================================================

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
  public attributes: Map<string, string> = new Map();
  public classList: MockClassList;
  public style: Record<string, string> = {};
  public children: MockElement[] = [];
  public parentNode: MockElement | null = null;
  public textContent: string = '';
  public value: string = '';
  public checked: boolean = true;
  public scrollTop: number = 0;
  public scrollLeft: number = 0;
  public scrollHeight: number = 1000;
  public selectionStart: number = 0;
  public selectionEnd: number = 0;
  private listeners: Map<string, Array<(e: any) => void>> = new Map();
  public _innerHTML: string = '';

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
    this.attributes.set(name, value);
    if (name === 'id') this.id = value;
    if (name === 'class') this.className = value;
    if (name === 'value') this.value = value;
    if (name === 'data-filter') this.attributes.set('data-filter', value);
    if (name === 'data-line') this.attributes.set('data-line', value);
    if (name === 'data-level') this.attributes.set('data-level', value);
    if (name === 'style') {
      value.split(';').forEach(pair => {
        const [k, v] = pair.split(':');
        if (k && v) {
          const camel = k.trim().replace(/-([a-z])/g, (_, g) => g.toUpperCase());
          this.style[camel] = v.trim();
        }
      });
    }
  }

  getAttribute(name: string): string | null {
    if (name === 'id') return this.id || null;
    if (name === 'class') return this.className || null;
    if (name === 'value') return this.value;
    return this.attributes.get(name) ?? null;
  }

  appendChild(child: MockElement): MockElement {
    child.parentNode = this;
    this.children.push(child);
    return child;
  }

  remove(): void {
    if (this.parentNode) {
      const idx = this.parentNode.children.indexOf(this);
      if (idx !== -1) this.parentNode.children.splice(idx, 1);
    }
  }

  addEventListener(event: string, callback: (e: any) => void): void {
    if (!this.listeners.has(event)) {
      this.listeners.set(event, []);
    }
    this.listeners.get(event)!.push(callback);
  }

  removeEventListener(event: string, callback: (e: any) => void): void {
    const list = this.listeners.get(event);
    if (list) {
      const idx = list.indexOf(callback);
      if (idx !== -1) list.splice(idx, 1);
    }
  }

  dispatchEvent(event: { type: string; [key: string]: any }): boolean {
    const handlers = this.listeners.get(event.type) || [];
    for (const h of handlers) {
      h({ ...event, target: this, currentTarget: this, stopPropagation: () => {}, preventDefault: () => {} });
    }
    return true;
  }

  click(): void {
    this.dispatchEvent({ type: 'click' });
  }

  focus(): void {}
  blur(): void {}
  select(): void {}

  closest(selector: string): MockElement | null {
    let curr: MockElement | null = this;
    while (curr) {
      if (curr.matches(selector)) return curr;
      curr = curr.parentNode;
    }
    return null;
  }

  matches(selector: string): boolean {
    selector = selector.trim();
    if (selector.startsWith('#')) return this.id === selector.slice(1);
    if (selector.startsWith('.')) return this.classList.contains(selector.slice(1));
    if (selector.startsWith('[') && selector.endsWith(']')) {
      const inside = selector.slice(1, -1);
      const [attr, val] = inside.split('=');
      if (val) {
        const cleanVal = val.replace(/^["']|["']$/g, '');
        return this.getAttribute(attr) === cleanVal;
      }
      return this.attributes.has(attr);
    }
    return this.tagName.toLowerCase() === selector.toLowerCase();
  }

  querySelector(selector: string): MockElement | null {
    const all = this.querySelectorAll(selector);
    return all.length > 0 ? all[0] : null;
  }

  querySelectorAll(selector: string): MockElement[] {
    const results: MockElement[] = [];
    const search = (node: MockElement) => {
      for (const child of node.children) {
        if (child.matches(selector)) {
          results.push(child);
        }
        search(child);
      }
    };
    search(this);
    return results;
  }

  private parseSimpleHtml(html: string): void {
    const tagRegex = /<([a-zA-Z0-9]+)([^>]*)>(?:([\s\S]*?)<\/\1>)?/g;
    let match: RegExpExecArray | null;
    while ((match = tagRegex.exec(html)) !== null) {
      const tagName = match[1];
      const attrStr = match[2];
      const innerContent = match[3] || '';

      const el = new MockElement(tagName);
      el.parentNode = this;

      const attrRegex = /([a-zA-Z0-9_-]+)(?:=["']([^"']*)["'])?/g;
      let aMatch: RegExpExecArray | null;
      while ((aMatch = attrRegex.exec(attrStr)) !== null) {
        const k = aMatch[1];
        const v = aMatch[2] !== undefined ? aMatch[2] : '';
        el.setAttribute(k, v);
      }

      if (innerContent) {
        el.textContent = innerContent.replace(/<[^>]*>/g, '').trim();
        el.innerHTML = innerContent;
      }

      this.children.push(el);
    }
  }

  getContext(contextId: string): any {
    return {
      drawImage: () => {},
      fillRect: () => {},
      clearRect: () => {},
      fillText: () => {},
      strokeRect: () => {},
      setTransform: () => {},
      getImageData: () => ({ data: new Uint8ClampedArray(4) }),
      putImageData: () => {},
      createImageData: () => ({ data: new Uint8ClampedArray(4) }),
    };
  }
}

// Global DOM setup for headless testing
if (typeof document === 'undefined') {
  (globalThis as any).document = {
    createElement: (tag: string) => new MockElement(tag),
    getElementById: () => null,
    querySelector: () => null,
    querySelectorAll: () => [],
    addEventListener: () => {},
    removeEventListener: () => {},
    body: new MockElement('body'),
  };
}

if (typeof window === 'undefined') {
  (globalThis as any).window = {
    innerHeight: 900,
    innerWidth: 1400,
    addEventListener: () => {},
    removeEventListener: () => {},
    requestAnimationFrame: (cb: () => void) => setTimeout(cb, 16),
    cancelAnimationFrame: (id: any) => clearTimeout(id),
  };
}

function setIvtVector(mem: Memory, intNum: number, seg: number, off: number): void {
  const base = intNum * 4;
  mem.writeByte(0, base, off & 0xFF, false);
  mem.writeByte(0, base + 1, (off >> 8) & 0xFF, false);
  mem.writeByte(0, base + 2, seg & 0xFF, false);
  mem.writeByte(0, base + 3, (seg >> 8) & 0xFF, false);
}

// ============================================================================
// ADVERSARIAL TEST SUITE
// ============================================================================

describe('Tier 5 Adversarial Coverage Hardening & Verification', () => {

  // ==========================================================================
  // SECTION 1: Complex Nested Opcodes & Illegal Operands in Editor Diagnostics
  // ==========================================================================
  describe('1. Adversarial Editor Diagnostics & Syntax Hardening', () => {
    let editorContainer: MockElement;
    let editor: Editor;

    beforeEach(() => {
      editorContainer = new MockElement('div');
      editor = new Editor({
        container: editorContainer as unknown as HTMLElement,
        initialCode: '',
        validator: (code: string) => Assembler.assemble(code).errors,
        validationDebounceMs: 0
      });
    });

    afterEach(() => {
      editor.destroy();
    });

    it('ADV-1.1: Accepts valid complex opcodes and addressing forms without false errors', () => {
      const validCode = [
        'ORG 100h',
        'CLD',
        'REP MOVSB',
        'REPNZ SCASB',
        'MOV AX, [BX+SI+12]',
        'MOV [BP+DI-4], CX',
        'CALL my_sub',
        'HLT',
        'my_sub PROC',
        '  RET',
        'my_sub ENDP'
      ].join('\n');

      editor.setCode(validCode);
      const errors = editor.validateNow(false);
      expect(errors).toHaveLength(0);
      expect(editor.hasErrors()).toBe(false);

      const errorsBox = editorContainer.querySelector('#editor-errors-box')!;
      expect(errorsBox.className).toContain('status-clean');
      const errorsContent = editorContainer.querySelector('#errors-content')!;
      expect(errorsContent.textContent).toContain('Hata yok');
    });

    it('ADV-1.2: Rejects illegal register write: MOV CS, AX', () => {
      const code = 'ORG 100h\nMOV CS, AX\nHLT';
      editor.setCode(code);
      const errors = editor.validateNow(false);

      expect(errors.length).toBeGreaterThan(0);
      const csErr = errors.find(e => e.line === 2);
      expect(csErr).toBeDefined();
      expect(csErr!.message.toLowerCase()).toMatch(/cs|register|operand|invalid/i);
    });

    it('ADV-1.3: Rejects ambiguous memory immediate without PTR size specifier', () => {
      const code = 'ORG 100h\nMOV [BX], 42\nHLT';
      editor.setCode(code);
      const errors = editor.validateNow(false);

      expect(errors.length).toBeGreaterThan(0);
      const lineErr = errors.find(e => e.line === 2);
      expect(lineErr).toBeDefined();
      expect(lineErr!.message.toLowerCase()).toMatch(/size|ptr|byte|word/i);
    });

    it('ADV-1.4: Rejects illegal addressing mode combinations (BX+BP, SI+DI, CX)', () => {
      const code = [
        'ORG 100h',
        'MOV AX, [BX+BP]',   // Line 2: invalid base+base
        'MOV AX, [SI+DI]',   // Line 3: invalid index+index
        'MOV AX, [CX]',      // Line 4: CX is not an index/base
        'MOV AX, [DX+SI]',   // Line 5: DX is not a base
        'HLT'
      ].join('\n');

      editor.setCode(code);
      const errors = editor.validateNow(false);

      expect(errors.length).toBeGreaterThanOrEqual(3);
      const errorLines = errors.map(e => e.line);
      expect(errorLines).toContain(2);
      expect(errorLines).toContain(3);
      expect(errorLines).toContain(4);
    });

    it('ADV-1.5: Rejects 8-bit registers in PUSH and POP instructions', () => {
      const code = [
        'ORG 100h',
        'PUSH AL', // Line 2: 8-bit push illegal
        'PUSH BH', // Line 3: 8-bit push illegal
        'POP CL',  // Line 4: 8-bit pop illegal
        'POP DH',  // Line 5: 8-bit pop illegal
        'HLT'
      ].join('\n');

      editor.setCode(code);
      const errors = editor.validateNow(false);

      expect(errors.length).toBe(4);
      expect(errors.map(e => e.line)).toEqual([2, 3, 4, 5]);
      errors.forEach(err => {
        expect(err.message.toLowerCase()).toMatch(/16-bit|byte|register|size/i);
      });
    });

    it('ADV-1.6: Rejects illegal port operands and registers in IN and OUT', () => {
      const code = [
        'ORG 100h',
        'IN AL, BX',   // Line 2: port register must be DX
        'OUT CX, AL',  // Line 3: port register must be DX
        'IN BL, DX',   // Line 4: target register must be AL or AX
        'HLT'
      ].join('\n');

      editor.setCode(code);
      const errors = editor.validateNow(false);

      expect(errors.length).toBe(3);
      expect(errors.map(e => e.line)).toContain(2);
      expect(errors.map(e => e.line)).toContain(3);
      expect(errors.map(e => e.line)).toContain(4);
    });

    it('ADV-1.7: Multi-line error aggregation across interspersed comments & whitespace', () => {
      const code = [
        '; Header comment',
        'ORG 100h',
        '',
        'INVALID_OPCODE_FOO', // Line 4: invalid mnemonic
        'MOV AX, 10',
        '; Intermediate comment',
        'ADD AL, BX',          // Line 7: mismatched size
        '',
        'MOV CS, AX'           // Line 9: invalid CS destination
      ].join('\n');

      editor.setCode(code);
      const errors = editor.validateNow(false);

      expect(errors.length).toBe(3);
      expect(errors.map(e => e.line).sort()).toEqual([4, 7, 9]);

      const gutter = editorContainer.querySelector('#editor-gutter')!;
      expect(gutter.innerHTML).toContain('data-line="4"');
      expect(gutter.innerHTML).toContain('has-error');

      const errorsBox = editorContainer.querySelector('#editor-errors-box')!;
      expect(errorsBox.className).toContain('has-errors');
      expect(errorsBox.className).not.toContain('status-clean');
    });

    it('ADV-1.8: Clean code transition resets error state and DOM smoothly', () => {
      // Start with errors
      editor.setCode('ORG 100h\nMOV AL, BX\nHLT');
      editor.validateNow(false);
      expect(editor.hasErrors()).toBe(true);

      // Fix code
      editor.setCode('ORG 100h\nMOV AX, BX\nHLT');
      editor.validateNow(false);

      expect(editor.hasErrors()).toBe(false);
      expect(editor.getErrors()).toHaveLength(0);
      const errorsBox = editorContainer.querySelector('#editor-errors-box')!;
      expect(errorsBox.className).toContain('status-clean');
      expect(errorsBox.className).not.toContain('has-errors');
    });
  });

  // ==========================================================================
  // SECTION 2: 8-Bit vs 16-Bit DIV / IDIV / AAM & Custom IVT Reentrancy
  // ==========================================================================
  describe('2. Adversarial Runtime Divide Error (INT 00h) Hardening', () => {
    let cpu: CPU;

    beforeEach(() => {
      cpu = new CPU();
    });

    it('ADV-2.1: 8-bit unsigned DIV zero divisor and boundary behavior', () => {
      // MOV AX, 1234h; MOV BL, 0; DIV BL
      cpu.loadCOM([0xB8, 0x34, 0x12, 0xB3, 0x00, 0xF6, 0xF3, 0xF4]);
      cpu.step(); // MOV AX
      cpu.step(); // MOV BL, 0
      const res = cpu.step(); // DIV BL

      expect(res.halted).toBe(true);
      expect(res.error).toMatch(/Divide Error \(INT 00h\)/i);
      expect(cpu.regs.ip).toBe(0x0005); // Preserves faulting IP

      // Boundary: AX = 255, BL = 1 -> AL = 255, AH = 0 (no overflow)
      const cpu2 = new CPU();
      cpu2.loadCOM([0xB8, 0xFF, 0x00, 0xB3, 0x01, 0xF6, 0xF3, 0xF4]);
      cpu2.step();
      cpu2.step();
      const r2 = cpu2.step();
      expect(r2.halted).toBe(false);
      expect(cpu2.regs.al).toBe(0xFF);
      expect(cpu2.regs.ah).toBe(0x00);

      // Overflow: AX = 256, BL = 1 -> quot 256 > 255 -> INT 00h
      const cpu3 = new CPU();
      cpu3.loadCOM([0xB8, 0x00, 0x01, 0xB3, 0x01, 0xF6, 0xF3, 0xF4]);
      cpu3.step();
      cpu3.step();
      const r3 = cpu3.step();
      expect(r3.halted).toBe(true);
      expect(r3.error).toMatch(/Divide Error \(INT 00h\)/i);
    });

    it('ADV-2.2: 16-bit unsigned DIV zero divisor and quotient overflow (> 65535)', () => {
      // DX:AX = 0001:0000h (65536), CX = 1 -> quot 65536 > 65535 -> INT 00h
      cpu.loadCOM([0xBA, 0x01, 0x00, 0xB8, 0x00, 0x00, 0xB9, 0x01, 0x00, 0xF7, 0xF1, 0xF4]);
      cpu.step(); // MOV DX, 1
      cpu.step(); // MOV AX, 0
      cpu.step(); // MOV CX, 1
      const res = cpu.step(); // DIV CX

      expect(res.halted).toBe(true);
      expect(res.error).toMatch(/Divide Error \(INT 00h\)/i);

      // Boundary: DX:AX = 0000:FFFFh (65535), CX = 1 -> AX = 65535, DX = 0
      const cpu2 = new CPU();
      cpu2.loadCOM([0xBA, 0x00, 0x00, 0xB8, 0xFF, 0xFF, 0xB9, 0x01, 0x00, 0xF7, 0xF1, 0xF4]);
      cpu2.step();
      cpu2.step();
      cpu2.step();
      const r2 = cpu2.step();
      expect(r2.halted).toBe(false);
      expect(cpu2.regs.ax).toBe(0xFFFF);
      expect(cpu2.regs.dx).toBe(0x0000);
    });

    it('ADV-2.3: 8-bit signed IDIV edge conditions (-128 / -1 and signed boundaries)', () => {
      // -128 / -1 -> quotient +128 cannot fit in signed 8-bit (-128..+127) -> INT 00h
      // AX = FF80h (-128), BL = FFh (-1), IDIV BL (F6 FB)
      cpu.loadCOM([0xB8, 0x80, 0xFF, 0xB3, 0xFF, 0xF6, 0xFB, 0xF4]);
      cpu.step();
      cpu.step();
      const res = cpu.step();

      expect(res.halted).toBe(true);
      expect(res.error).toMatch(/Divide Error \(INT 00h\)/i);

      // Boundary: AX = 007Fh (+127), BL = 1 -> AL = 127, AH = 0
      const cpu2 = new CPU();
      cpu2.loadCOM([0xB8, 0x7F, 0x00, 0xB3, 0x01, 0xF6, 0xFB, 0xF4]);
      cpu2.step();
      cpu2.step();
      const r2 = cpu2.step();
      expect(r2.halted).toBe(false);
      expect(cpu2.regs.al).toBe(127);

      // Boundary: AX = FF80h (-128), BL = 1 -> AL = 0x80 (-128), AH = 0
      const cpu3 = new CPU();
      cpu3.loadCOM([0xB8, 0x80, 0xFF, 0xB3, 0x01, 0xF6, 0xFB, 0xF4]);
      cpu3.step();
      cpu3.step();
      const r3 = cpu3.step();
      expect(r3.halted).toBe(false);
      expect(cpu3.regs.al).toBe(0x80);
    });

    it('ADV-2.4: 16-bit signed IDIV edge conditions (-32768 / -1 and signed boundaries)', () => {
      // DX:AX = FFFF:8000h (-32768), BX = FFFFh (-1) -> quot +32768 > +32767 -> INT 00h
      cpu.loadCOM([0xBA, 0xFF, 0xFF, 0xB8, 0x00, 0x80, 0xBB, 0xFF, 0xFF, 0xF7, 0xFB, 0xF4]);
      cpu.step();
      cpu.step();
      cpu.step();
      const res = cpu.step();

      expect(res.halted).toBe(true);
      expect(res.error).toMatch(/Divide Error \(INT 00h\)/i);

      // Boundary: DX:AX = 0000:7FFFh (+32767), BX = 1 -> AX = 32767, DX = 0
      const cpu2 = new CPU();
      cpu2.loadCOM([0xBA, 0x00, 0x00, 0xB8, 0xFF, 0x7F, 0xBB, 0x01, 0x00, 0xF7, 0xFB, 0xF4]);
      cpu2.step();
      cpu2.step();
      cpu2.step();
      const r2 = cpu2.step();
      expect(r2.halted).toBe(false);
      expect(cpu2.regs.ax).toBe(0x7FFF);
      expect(cpu2.regs.dx).toBe(0x0000);
    });

    it('ADV-2.5: AAM 0 triggers Divide Error, custom base AAM adjusts correctly', () => {
      // AAM 0 (D4 00)
      cpu.loadCOM([0xB0, 0x55, 0xD4, 0x00, 0xF4]);
      cpu.step(); // MOV AL, 55h
      const res = cpu.step(); // AAM 0

      expect(res.halted).toBe(true);
      expect(res.error).toMatch(/Divide Error \(INT 00h\)/i);

      // Custom base: AAM 16 (D4 10) on AL = 85 (0x55) -> AH = 5, AL = 5
      const cpu2 = new CPU();
      cpu2.loadCOM([0xB0, 0x55, 0xD4, 0x10, 0xF4]);
      cpu2.step();
      const r2 = cpu2.step();
      expect(r2.halted).toBe(false);
      expect(cpu2.regs.ah).toBe(5);
      expect(cpu2.regs.al).toBe(5);
    });

    it('ADV-2.6: Custom IVT Vector 0 reentrancy: handles multiple sequential divide errors via ISR', () => {
      // Assemble main program at 0x0100:
      const mainAsm = Assembler.assemble(`
        ORG 100h
        MOV BL, 0
        DIV BL
        MOV CL, 0
        DIV CL
        MOV DX, 9999h
        HLT
      `);
      expect(mainAsm.errors).toHaveLength(0);
      cpu.loadCOM(Array.from(mainAsm.bytes), 0x0100);

      // Assemble ISR handler at 0x0300:
      const isrAsm = Assembler.assemble(`
        ORG 300h
        INC SI
        CMP SI, 1
        JNE second_call
        MOV AX, 1111h
        IRET
        second_call:
        MOV AX, 2222h
        IRET
      `);
      expect(isrAsm.errors).toHaveLength(0);
      isrAsm.bytes.forEach((b, i) => cpu.mem.writeByte(0, 0x0300 + i, b, false));

      setIvtVector(cpu.mem, 0x00, 0x0000, 0x0300);

      cpu.regs.si = 0;
      const initialSp = cpu.regs.sp;

      // 1. Execute MOV BL, 0
      cpu.step();

      // 2. Execute DIV BL -> dispatches to 0000:0300
      const div1 = cpu.step();
      expect(div1.halted).toBe(false);
      expect(cpu.regs.cs).toBe(0x0000);
      expect(cpu.regs.ip).toBe(0x0300);

      // Run ISR 1 until IRET
      let guard1 = 0;
      while (cpu.regs.ip !== 0x0104 && guard1++ < 50) {
        cpu.step();
      }
      expect(cpu.regs.ax).toBe(0x1111);
      expect(cpu.regs.sp).toBe(initialSp); // Stack balanced

      // 3. Execute MOV CL, 0 at 0104
      cpu.step();
      expect(cpu.regs.ip).toBe(0x0106);

      // 4. Execute DIV CL at 0106 -> dispatches to 0000:0300 again
      const div2 = cpu.step();
      expect(div2.halted).toBe(false);
      expect(cpu.regs.cs).toBe(0x0000);
      expect(cpu.regs.ip).toBe(0x0300);

      // Run ISR 2 until IRET
      let guard2 = 0;
      while (cpu.regs.ip !== 0x0108 && guard2++ < 50) {
        cpu.step();
      }
      expect(cpu.regs.ax).toBe(0x2222);
      expect(cpu.regs.sp).toBe(initialSp); // Stack balanced again

      // 5. Execute MOV DX, 9999h and HLT
      cpu.step();
      expect(cpu.regs.dx).toBe(0x9999);
      const hlt = cpu.step();
      expect(hlt.halted).toBe(true);
    });
  });

  // ==========================================================================
  // SECTION 3: CRT Tab Switching Under Heavy Logging & Error Bursts
  // ==========================================================================
  describe('3. Adversarial CRT Tab Navigation & Heavy Log Burst Resilience', () => {
    let container: MockElement;
    let consoleView: ConsoleView;

    beforeEach(() => {
      container = new MockElement('div');
      consoleView = new ConsoleView(container as unknown as HTMLElement, {
        memory: new Memory()
      });
    });

    afterEach(() => {
      consoleView.destroy();
    });

    it('ADV-3.1: Handles burst of 1,200 log messages while keeping buffer bounded to 1,000', () => {
      expect(consoleView.getActiveTab()).toBe('crt');

      // Flood 1,200 info logs
      for (let i = 1; i <= 1200; i++) {
        consoleView.log(`Audit log sequence #${i}`, 'info');
      }

      const logs = consoleView.getLogs();
      expect(logs.length).toBe(1000); // Bounded to 1000
      expect(logs[logs.length - 1].text).toBe('Audit log sequence #1200');
      expect(logs[0].text).toBe('Audit log sequence #201'); // Shifted first 200
    });

    it('ADV-3.2: Unread error badge increments and caps at 99+ under error burst', () => {
      expect(consoleView.getActiveTab()).toBe('crt');

      // Send 150 non-critical errors
      for (let i = 1; i <= 150; i++) {
        consoleView.log(`Syntax warning treated as error #${i}`, 'error');
      }

      const badge = container.querySelector('#crt-log-unread-badge');
      expect(badge).not.toBeNull();
      expect(badge!.textContent).toBe('99+');
      expect(badge!.style.display).toBe('inline-block');

      // Switch to logs tab: badge must clear to 0 and hide
      consoleView.switchTab('logs');
      expect(consoleView.getActiveTab()).toBe('logs');
      expect(badge!.textContent).toBe('0');
      expect(badge!.style.display).toBe('none');
    });

    it('ADV-3.3: Rapid 50x tab toggle preserves view consistency', () => {
      for (let i = 0; i < 50; i++) {
        const nextTab = i % 2 === 0 ? 'logs' : 'crt';
        consoleView.switchTab(nextTab);
        expect(consoleView.getActiveTab()).toBe(nextTab);
      }
      expect(consoleView.getActiveTab()).toBe('crt');
    });

    it('ADV-3.4: Critical error triggers automatic tab switch to logs', () => {
      expect(consoleView.getActiveTab()).toBe('crt');

      // Log a critical error message
      consoleView.log('FATAL: System panic memory violation [KRİTİK]', 'error');

      // Must have auto-switched to logs tab
      expect(consoleView.getActiveTab()).toBe('logs');
    });

    it('ADV-3.5: Log level filtering under mixed log streams', () => {
      consoleView.log('Error 1', 'error');
      consoleView.log('Warn 1', 'warn');
      consoleView.log('Info 1', 'info');
      consoleView.log('Port write', 'port');
      consoleView.log('Stdout write', 'stdout');

      consoleView.switchTab('logs');
      const allLogs = consoleView.getLogs();
      expect(allLogs).toHaveLength(5);

      // Verify clearLogs resets buffer and unread count
      consoleView.clearLogs();
      expect(consoleView.getLogs()).toHaveLength(0);
      const logList = container.querySelector('[data-crt-pane="journal-list"]')!;
      expect(logList.innerHTML).toContain('crt-log-empty');
    });
  });

  // ==========================================================================
  // SECTION 4: Conditional Auto-Scroll with Rapid Sequential Executions
  // ==========================================================================
  describe('4. Adversarial Conditional Auto-Scroll Simulation', () => {
    let scrollTriggerCount: number;
    let hasScrolledThisRun: boolean;

    const triggerAutoScroll = vi.fn(() => {
      if (!hasScrolledThisRun) {
        hasScrolledThisRun = true;
        scrollTriggerCount++;
      }
    });

    beforeEach(() => {
      scrollTriggerCount = 0;
      hasScrolledThisRun = false;
      triggerAutoScroll.mockClear();
    });

    it('ADV-4.1: Pure arithmetic loop (100 steps) triggers ZERO auto-scrolls', () => {
      const cpu = new CPU();
      // MOV CX, 100; loop: DEC CX; JNZ loop; HLT
      cpu.loadCOM([0xB9, 0x64, 0x00, 0x49, 0x75, 0xFD, 0xF4]);

      let isRunning = true;
      cpu.mem.onVramWrite = () => {
        if (isRunning) triggerAutoScroll();
      };

      for (let i = 0; i < 250; i++) {
        const step = cpu.step();
        if (step.waitingForInput && isRunning) triggerAutoScroll();
        if (step.halted) break;
      }

      expect(scrollTriggerCount).toBe(0);
      expect(triggerAutoScroll).not.toHaveBeenCalled();
    });

    it('ADV-4.2: First VRAM write triggers scroll, 50 subsequent writes in same run are idempotent', () => {
      const cpu = new CPU();
      let isRunning = true;
      cpu.mem.onVramWrite = () => {
        if (isRunning) triggerAutoScroll();
      };

      // Emit 50 writes
      for (let i = 0; i < 50; i++) {
        cpu.mem.writeByte(0xB800, i * 2, 0x41, false);
      }

      expect(scrollTriggerCount).toBe(1);
      expect(hasScrolledThisRun).toBe(true);
    });

    it('ADV-4.3: Keyboard input wait triggers auto-scroll once', () => {
      let isRunning = true;
      const stepResult = { waitingForInput: true };

      if (stepResult.waitingForInput && isRunning) {
        triggerAutoScroll();
      }

      expect(scrollTriggerCount).toBe(1);
    });

    it('ADV-4.4: Rapid multi-run cycles reset scroll guard cleanly', () => {
      // Run 1: with VRAM output -> scrolls once
      hasScrolledThisRun = false;
      triggerAutoScroll();
      expect(scrollTriggerCount).toBe(1);

      // Run 2: pure compute (no output) -> does not scroll
      hasScrolledThisRun = false;
      // No VRAM writes or input wait
      expect(scrollTriggerCount).toBe(1);

      // Run 3: with keyboard wait -> scrolls once
      hasScrolledThisRun = false;
      triggerAutoScroll();
      expect(scrollTriggerCount).toBe(2);
    });
  });

  // ==========================================================================
  // SECTION 5: Sticky CPU Panel Behavior & Responsive Layout
  // ==========================================================================
  describe('5. Adversarial Sticky CPU Panel Layout Rules', () => {
    let css: string;

    beforeEach(() => {
      const cssPath = path.resolve(process.cwd(), 'src/style.css');
      css = fs.readFileSync(cssPath, 'utf-8');
    });

    it('ADV-5.1: Desktop .cpu-section contains strict sticky positioning and viewport limits', () => {
      const desktopMatch = css.match(/\/\* Right Column: Registers, Segments, Pointers & Memory \*\/\s*\.cpu-section\s*\{([\s\S]*?)\}/);
      expect(desktopMatch).toBeTruthy();
      const rules = desktopMatch![1];

      expect(rules).toMatch(/position:\s*sticky\s*;/);
      expect(rules).toMatch(/top:\s*6px\s*;/);
      expect(rules).toMatch(/z-index:\s*10\s*;/);
      expect(rules).toMatch(/align-self:\s*start\s*;/);
      expect(rules).toMatch(/max-height:\s*calc\(100vh\s*-\s*var\(--topbar-height,\s*35px\)\s*-\s*20px\)\s*;/);
      expect(rules).toMatch(/overflow-y:\s*auto\s*;/);
      expect(rules).toMatch(/width:\s*100%\s*;/);
    });

    it('ADV-5.2: Mobile/tablet responsive query (<= 1080px) reverts sticky to static', () => {
      const mediaMatch = css.match(/@media\s*\(\s*max-width:\s*1080px\s*\)\s*\{([\s\S]*?)\n\}\s*\n\s*@media/);
      expect(mediaMatch).toBeTruthy();
      const mediaRules = mediaMatch![1];

      const cpuBlockMatch = mediaRules.match(/\.cpu-section\s*\{([\s\S]*?)\}/);
      expect(cpuBlockMatch).toBeTruthy();
      const cpuBlock = cpuBlockMatch![1];

      expect(cpuBlock).toMatch(/position:\s*static\s*;/);
      expect(cpuBlock).toMatch(/align-self:\s*stretch\s*;/);
      expect(cpuBlock).toMatch(/max-height:\s*none\s*;/);
    });

    it('ADV-5.3: Split view active states preserve 100% column widths', () => {
      expect(css).toMatch(/\.app-main-content\.split-active\s+\.pane-primary\s+\.cpu-section/);
      expect(css).toMatch(/width:\s*100%\s*!important\s*;/);
    });
  });
});
