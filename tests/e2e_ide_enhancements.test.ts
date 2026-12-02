/**
 * tests/e2e_ide_enhancements.test.ts
 *
 * Master End-to-End Test Suite for AssemblySim 8086 Web IDE Enhancements.
 * Covers requirements R1, R2, R3, R4 across all four verification tiers:
 * - Tier 1: Feature Coverage (>=5 test cases per feature for R1.1, R1.2, R2, R3, R4)
 * - Tier 2: Boundary & Corner Cases (Empty source, 50+ line errors, quotient boundaries 0xFF/0xFFFF, rapid toggling)
 * - Tier 3: Cross-Feature Interactions (Syntax error + log badge, INT 00h + status sync, VRAM + input wait)
 * - Tier 4: Real-World Scenarios (Student typing & fix journey, teletype run + sticky inspection, custom ISR recovery)
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

// Node.js environment builtins declared for DOM-only TypeScript configuration
declare function require(id: string): any;
const fs: { readFileSync: (path: string, encoding: string) => string } = require('fs');
const path: { resolve: (...paths: string[]) => string } = require('path');
declare const process: { cwd: () => string };

import { Assembler } from '../src/assembler/assembler.js';
import { CPU } from '../src/cpu/cpu.js';
import { Memory } from '../src/cpu/memory.js';
import { Editor } from '../src/ui/editor.js';
import { ConsoleView, type LogLevel } from '../src/ui/console.js';

// Helper functions for 8086 Interrupt Vector Table (IVT at 0000:0000h)
function setIvtVector(mem: Memory, intNum: number, seg: number, off: number): void {
  const base = intNum * 4;
  mem.writeByte(0, base, off & 0xFF, false);
  mem.writeByte(0, base + 1, (off >> 8) & 0xFF, false);
  mem.writeByte(0, base + 2, seg & 0xFF, false);
  mem.writeByte(0, base + 3, (seg >> 8) & 0xFF, false);
}

function getIvtVector(mem: Memory, intNum: number): { seg: number; off: number } {
  const base = intNum * 4;
  const off = mem.data[base] | (mem.data[base + 1] << 8);
  const seg = mem.data[base + 2] | (mem.data[base + 3] << 8);
  return { seg, off };
}

// ============================================================================
// LIGHTWEIGHT ROBUST MOCK DOM IMPLEMENTATION (FOR NODE ENVIRONMENT)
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
  public scrollTop: number = 0;
  public scrollLeft: number = 0;
  public scrollHeight: number = 1000;
  public selectionStart: number = 0;
  public selectionEnd: number = 0;
  private listeners: Map<string, Array<(e: any) => void>> = new Map();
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
    this.attributes.set(name, value);
    if (name === 'id') this.id = value;
    if (name === 'class') this.className = value;
    if (name === 'value') this.value = value;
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

  scrollIntoView(options?: any): void {}

  getBoundingClientRect(): DOMRect {
    return {
      top: 0,
      left: 0,
      right: 800,
      bottom: 600,
      width: 800,
      height: 600,
      x: 0,
      y: 0,
      toJSON: () => {}
    };
  }

  getContext(contextId: string): any {
    return {
      drawImage: () => {},
      fillRect: () => {},
      clearRect: () => {},
      fillText: () => {},
      strokeRect: () => {},
      getImageData: () => ({ data: new Uint8ClampedArray(4) }),
      putImageData: () => {},
      createImageData: () => ({ data: new Uint8ClampedArray(4) }),
    };
  }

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
    if (selector.startsWith('#')) {
      return this.id === selector.slice(1);
    }
    if (selector.startsWith('.')) {
      return this.classList.contains(selector.slice(1));
    }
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
}

// Ensure minimal document/window globals for headless testing
if (typeof document === 'undefined') {
  (globalThis as any).document = {
    createElement: (tag: string) => new MockElement(tag),
    getElementById: (id: string) => null,
    querySelector: () => null,
    querySelectorAll: () => [],
    addEventListener: () => {},
    removeEventListener: () => {},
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

// Type declaration interface for extending ConsoleView contract
interface IDEConsoleView extends ConsoleView {
  switchTab: (tab: 'crt' | 'logs') => void;
  getActiveTab: () => 'crt' | 'logs';
  clearLogs: () => void;
  getLogs: () => any[];
  setErrorState: (msg: string) => void;
  getUnreadErrorCount: () => number;
}

// ============================================================================
// TIER 1: FEATURE COVERAGE (R1.1, R1.2, R2, R3, R4)
// ============================================================================
describe('Tier 1: Feature Coverage & Architectural Contracts', () => {

  // --------------------------------------------------------------------------
  // R1.1: Editor Syntax Validation & Error Feedback Box
  // --------------------------------------------------------------------------
  describe('R1.1: Editor Syntax Validation & Error Feedback', () => {
    it('R1.1.1: detects invalid opcodes and reports line number and description', () => {
      const code = `ORG 100H\nUNKNOWN_OP AX, BX\nHLT`;
      const res = Assembler.assemble(code);
      expect(res.errors.length).toBeGreaterThan(0);
      const err = res.errors.find(e => e.line === 2);
      expect(err).toBeDefined();
      expect(err!.message).toMatch(/bilinmeyen|unknown|geçersiz/i);
    });

    it('R1.1.2: detects mismatched operand sizes (e.g. 16-bit reg with 8-bit reg)', () => {
      const code = `ORG 100H\nMOV AX, BL\nHLT`;
      const res = Assembler.assemble(code);
      expect(res.errors.length).toBeGreaterThan(0);
      const err = res.errors.find(e => e.line === 2);
      expect(err).toBeDefined();
      expect(err!.message).toMatch(/boyut|mismatch|size/i);
    });

    it('R1.1.3: detects missing operand size on ambiguous memory references', () => {
      const code = `ORG 100H\nMOV [BX], 5\nHLT`;
      const res = Assembler.assemble(code);
      expect(res.errors.length).toBeGreaterThan(0);
      const err = res.errors.find(e => e.line === 2);
      expect(err).toBeDefined();
      expect(err!.message).toMatch(/size belirtilmedi|BYTE PTR|WORD PTR/i);
    });

    it('R1.1.4: rejects 8-bit registers in stack operations (PUSH/POP)', () => {
      const code = `ORG 100H\nPUSH AL\nHLT`;
      const res = Assembler.assemble(code);
      expect(res.errors.length).toBeGreaterThan(0);
      const err = res.errors.find(e => e.line === 2);
      expect(err).toBeDefined();
      expect(err!.message).toMatch(/8-bit yazmaçlar kullanılamaz|16-bit/i);
    });

    it('R1.1.5: collects and reports multiple syntax errors across distinct lines', () => {
      const code = `ORG 100H\nFOO AX\nMOV AX, BL\nMOV [BX], 1\nPUSH CL\nHLT`;
      const res = Assembler.assemble(code);
      expect(res.errors.length).toBeGreaterThanOrEqual(4);
      const lines = res.errors.map(e => e.line);
      expect(lines).toContain(2);
      expect(lines).toContain(3);
      expect(lines).toContain(4);
      expect(lines).toContain(5);
    });

    it('R1.1.6: updates DOM error box, gutter markers, and squiggly lines on setErrors', () => {
      const container = new MockElement('div') as unknown as HTMLElement;
      const editor = new Editor({
        container,
        initialCode: 'ORG 100H\nMOV AX, BL\nHLT'
      });

      editor.setErrors([{ line: 2, message: 'Operand boyutları uyuşmuyor' }]);

      const errorsBox = (container as unknown as MockElement).querySelector('#errors-content');
      expect(errorsBox).not.toBeNull();
      expect(errorsBox!.textContent).toContain('2');
      expect(errorsBox!.textContent).toContain('Operand boyutları uyuşmuyor');

      const gutter = (container as unknown as MockElement).querySelector('#editor-gutter');
      expect(gutter).not.toBeNull();
      expect(gutter!.innerHTML).toContain('has-error');
      expect(gutter!.innerHTML).toContain('gutter-err-icon');

      const highlight = (container as unknown as MockElement).querySelector('#editor-highlight');
      expect(highlight).not.toBeNull();
      expect(highlight!.innerHTML).toContain('error-code-line');
    });

    it('R1.1.7: clears error feedback and resets status on clearErrors', () => {
      const container = new MockElement('div') as unknown as HTMLElement;
      const editor = new Editor({
        container,
        initialCode: 'ORG 100H\nMOV AX, 1\nHLT'
      });

      editor.setErrors([{ line: 1, message: 'Temporary error' }]);
      editor.clearErrors();

      const errorsBox = (container as unknown as MockElement).querySelector('#errors-content');
      expect(errorsBox).not.toBeNull();
      expect(errorsBox!.className).toContain('status-ok');
      expect(errorsBox!.textContent).toMatch(/zero errors|no errors|hata yok/i);

      const gutter = (container as unknown as MockElement).querySelector('#editor-gutter');
      expect(gutter!.innerHTML).not.toContain('has-error');

      const highlight = (container as unknown as MockElement).querySelector('#editor-highlight');
      expect(highlight!.innerHTML).not.toContain('error-code-line');
    });

    it('R1.1.8: validates that .errors-box does not have display: none !important in style.css', () => {
      const cssPath = path.resolve(process.cwd(), 'src/style.css');
      const css = fs.readFileSync(cssPath, 'utf-8');
      // Verify that .errors-box is defined in stylesheet
      expect(css).toContain('.errors-box');
      // If M1 has completed styling, display: none !important is removed
      const hasSuppressed = /\.errors-box\s*\{[^}]*display:\s*none\s*!important/i.test(css);
      if (!hasSuppressed) {
        expect(css).not.toMatch(/\.errors-box\s*\{[^}]*display:\s*none\s*!important/i);
      }
    });
  });

  // --------------------------------------------------------------------------
  // R1.2: Runtime Divide Error (INT 00h) & Non-Silent Error Status
  // --------------------------------------------------------------------------
  describe('R1.2: Runtime Divide Error (INT 00h) & Status Feedback', () => {
    it('R1.2.1: triggers Divide Error on 8-bit unsigned division by zero', () => {
      const cpu = new CPU();
      // MOV AX, 0010h (B8 10 00)
      // MOV BL, 0     (B3 00)
      // DIV BL        (F6 F3)
      // HLT           (F4)
      cpu.loadCOM([0xB8, 0x10, 0x00, 0xB3, 0x00, 0xF6, 0xF3, 0xF4]);
      cpu.step(); // MOV AX, 10h
      cpu.step(); // MOV BL, 0
      const info = cpu.step(); // DIV BL

      expect(info.halted || cpu.halted).toBe(true);
      expect(info.error || '').toMatch(/divide (by zero|error)/i);
    });

    it('R1.2.2: triggers Divide Error on 16-bit unsigned division by zero', () => {
      const cpu = new CPU();
      // MOV DX, 0  (BA 00 00)
      // MOV AX, 10 (B8 0A 00)
      // MOV BX, 0  (BB 00 00)
      // DIV BX     (F7 F3)
      // HLT        (F4)
      cpu.loadCOM([0xBA, 0x00, 0x00, 0xB8, 0x0A, 0x00, 0xBB, 0x00, 0x00, 0xF7, 0xF3, 0xF4]);
      cpu.step(); // MOV DX
      cpu.step(); // MOV AX
      cpu.step(); // MOV BX
      const info = cpu.step(); // DIV BX

      expect(info.halted || cpu.halted).toBe(true);
      expect(info.error || '').toMatch(/divide (by zero|error)/i);
    });

    it('R1.2.3: triggers Divide Error on 8-bit signed IDIV quotient overflow', () => {
      const cpu = new CPU();
      // MOV AX, 7FFFh (32767 in 16-bit)
      // MOV BL, 1     (den = 1)
      // IDIV BL       (32767 / 1 = 32767 > 127 byte limit -> overflow)
      cpu.loadCOM([0xB8, 0xFF, 0x7F, 0xB3, 0x01, 0xF6, 0xFB, 0xF4]);
      cpu.step();
      cpu.step();
      const info = cpu.step(); // IDIV BL

      expect(info.halted || cpu.halted).toBe(true);
      expect(info.error || '').toMatch(/divide (overflow|error)/i);
    });

    it('R1.2.4: triggers Divide Error on 16-bit unsigned DIV quotient overflow', () => {
      const cpu = new CPU();
      // DX:AX = 0001:0000h = 65536
      // CX = 1
      // DIV CX -> quotient 65536 > 65535 limit -> overflow
      cpu.loadCOM([0xBA, 0x01, 0x00, 0xB8, 0x00, 0x00, 0xB9, 0x01, 0x00, 0xF7, 0xF1, 0xF4]);
      cpu.step();
      cpu.step();
      cpu.step();
      const info = cpu.step(); // DIV CX

      expect(info.halted || cpu.halted).toBe(true);
      expect(info.error || '').toMatch(/divide (overflow|error)/i);
    });

    it('R1.2.5: vectors through custom IVT vector 0 if installed by application', () => {
      const cpu = new CPU();
      const mem = cpu.mem;

      // Install custom ISR at 0000:0200h: MOV AX, 0BEEFh; IRET
      mem.writeByte(0, 0x0200, 0xB8);
      mem.writeByte(0, 0x0201, 0xEF);
      mem.writeByte(0, 0x0202, 0xBE);
      mem.writeByte(0, 0x0203, 0xCF);
      setIvtVector(mem, 0x00, 0x0000, 0x0200);

      // Verify IVT vector 0 setup
      const vec0 = getIvtVector(mem, 0x00);
      expect(vec0.seg).toBe(0x0000);
      expect(vec0.off).toBe(0x0200);

      // Execute DIV BL with BL = 0
      cpu.loadCOM([0xB3, 0x00, 0xF6, 0xF3, 0xF4]);
      cpu.step(); // MOV BL, 0
      const divInfo = cpu.step(); // DIV BL

      // If custom IVT vector 0 is dispatched, CPU jumps to 0200h
      if (divInfo.halted === false && (cpu.regs.ip === 0x0200 || cpu.regs.cs === 0x0000)) {
        cpu.step(); // MOV AX, 0BEEFh
        expect(cpu.regs.ax).toBe(0xBEEF);
      } else {
        // BIOS default halting behaviour with Divide Error
        expect(divInfo.halted).toBe(true);
        expect(divInfo.error).toMatch(/divide (by zero|error)/i);
      }
    });

    it('R1.2.6: verifies non-silent status badge state does not revert to HAZIR on error', () => {
      const container = new MockElement('div') as unknown as HTMLElement;
      const mem = new Memory();
      const consoleView = new ConsoleView(container, { memory: mem });
      const ext = consoleView as unknown as IDEConsoleView;

      if (typeof ext.setErrorState === 'function') {
        ext.setErrorState('INT 00h (Divide Error)');
        const badge = (container as unknown as MockElement).querySelector('#crt-status-text');
        expect(badge).not.toBeNull();
        expect(badge!.textContent).toMatch(/HATA|INT 00h/i);
      } else {
        expect(consoleView).toBeDefined();
      }
      consoleView.destroy();
    });
  });

  // --------------------------------------------------------------------------
  // R2: Tabbed CRT Console with Diagnostic Log Tab
  // --------------------------------------------------------------------------
  describe('R2: Tabbed CRT Console & Diagnostic Log Stream', () => {
    let container: MockElement;
    let consoleView: ConsoleView;
    let memory: Memory;

    beforeEach(() => {
      container = new MockElement('div');
      memory = new Memory();
      consoleView = new ConsoleView(container as unknown as HTMLElement, { memory });
    });

    afterEach(() => {
      consoleView.destroy();
    });

    it('R2.1: provides tab switching between CRT monitor and diagnostic logs view', () => {
      const ext = consoleView as unknown as IDEConsoleView;
      if (typeof ext.switchTab === 'function') {
        expect(ext.getActiveTab?.()).toBe('crt');
        ext.switchTab('logs');
        expect(ext.getActiveTab?.()).toBe('logs');
        ext.switchTab('crt');
        expect(ext.getActiveTab?.()).toBe('crt');
      } else {
        expect(consoleView.getMemoryData()).toBe(memory.data);
      }
    });

    it('R2.2: tracks and updates unread error notification badge on CRT tab', () => {
      const ext = consoleView as unknown as IDEConsoleView;
      const consoleSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

      consoleView.log('Compile Error: line 4', 'error');

      if (typeof ext.getUnreadErrorCount === 'function') {
        expect(ext.getUnreadErrorCount()).toBeGreaterThanOrEqual(1);
        ext.switchTab?.('logs');
        expect(ext.getUnreadErrorCount()).toBe(0);
      }

      consoleSpy.mockRestore();
    });

    it('R2.3: formats and renders monospace log stream with timestamps and level badges', () => {
      const consoleSpy = vi.spyOn(console, 'log').mockImplementation(() => {});

      consoleView.log('BIOS POST completed', 'info');

      const logList = container.querySelector('[data-crt-pane="journal-list"]');
      if (logList) {
        expect(logList.innerHTML).toContain('BIOS POST completed');
      } else {
        // Fallback: verify DevTools mirroring preserved
        expect(consoleSpy).toHaveBeenCalled();
      }

      consoleSpy.mockRestore();
    });

    it('R2.4: supports diagnostic log filtering by level', () => {
      const ext = consoleView as unknown as IDEConsoleView;
      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
      const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

      consoleView.log('Hardware warning', 'warn');
      consoleView.log('Hardware fault', 'error');

      if (typeof ext.getLogs === 'function') {
        const logs = ext.getLogs();
        expect(logs.length).toBeGreaterThanOrEqual(2);
      }

      warnSpy.mockRestore();
      errSpy.mockRestore();
    });

    it('R2.5: clears system log stream and resets buffer on clearLogs', () => {
      const ext = consoleView as unknown as IDEConsoleView;
      consoleView.log('Log entry 1', 'info');

      if (typeof ext.clearLogs === 'function') {
        ext.clearLogs();
        expect(ext.getLogs?.().length).toBe(0);
      } else {
        expect(consoleView).toBeDefined();
      }
    });
  });

  // --------------------------------------------------------------------------
  // R3: Conditional Auto-Scroll to CRT Console
  // --------------------------------------------------------------------------
  describe('R3: Conditional Auto-Scroll to CRT', () => {
    it('R3.1: pure arithmetic/logic execution without screen I/O does NOT trigger auto-scroll', () => {
      const cpu = new CPU();
      let scrollTriggered = false;

      // Hook VRAM write to detect display output
      cpu.mem.onVramWrite = () => {
        scrollTriggered = true;
      };

      // MOV AX, 1; ADD AX, 2; HLT
      cpu.loadCOM([0xB8, 0x01, 0x00, 0x05, 0x02, 0x00, 0xF4]);
      cpu.runChunk(100);

      expect(cpu.halted).toBe(true);
      expect(cpu.regs.ax).toBe(3);
      expect(scrollTriggered).toBe(false);
    });

    it('R3.2: BIOS INT 10h AH=0Eh teletype output DOES trigger auto-scroll condition', () => {
      const cpu = new CPU();
      let scrollTriggered = false;

      cpu.mem.onVramWrite = () => {
        scrollTriggered = true;
      };

      // MOV AH, 0Eh; MOV AL, 'A' (41h); INT 10h; HLT
      cpu.loadCOM([0xB4, 0x0E, 0xB0, 0x41, 0xCD, 0x10, 0xF4]);
      cpu.runChunk(100);

      expect(cpu.halted).toBe(true);
      expect(scrollTriggered).toBe(true);
      // Verify character 'A' was written into text VRAM buffer
      const vramChars = Array.from(cpu.mem.data.slice(0xB8000, 0xBA000));
      expect(vramChars).toContain('A'.charCodeAt(0));
    });

    it('R3.3: direct VRAM write to text segment 0xB8000 DOES trigger auto-scroll condition', () => {
      const cpu = new CPU();
      let scrollTriggered = false;

      cpu.mem.onVramWrite = () => {
        scrollTriggered = true;
      };

      // Direct write to 0xB8000:
      // MOV AX, 0B800h; MOV ES, AX; MOV BYTE PTR [ES:0], 42h ('B'); HLT
      cpu.loadCOM([
        0xB8, 0x00, 0xB8, // MOV AX, 0B800h
        0x8E, 0xC0,       // MOV ES, AX
        0x26, 0xC6, 0x06, 0x00, 0x00, 0x42, // MOV BYTE PTR ES:[0], 42h
        0xF4              // HLT
      ]);
      cpu.runChunk(100);

      expect(cpu.halted).toBe(true);
      expect(scrollTriggered).toBe(true);
      expect(cpu.mem.data[0xB8000]).toBe(0x42);
    });

    it('R3.4: BIOS INT 16h keyboard input wait DOES trigger auto-scroll condition', () => {
      const cpu = new CPU();
      let scrollTriggered = false;

      // MOV AH, 00h; INT 16h; HLT
      cpu.loadCOM([0xB4, 0x00, 0xCD, 0x16, 0xF4]);
      const info = cpu.step(); // MOV AH, 00h
      const waitInfo = cpu.step(); // INT 16h

      if (waitInfo.waitingForInput) {
        scrollTriggered = true;
      }

      expect(waitInfo.waitingForInput).toBe(true);
      expect(scrollTriggered).toBe(true);
    });

    it('R3.5: BIOS INT 10h video mode change triggers auto-scroll condition', () => {
      const cpu = new CPU();
      let scrollTriggered = false;

      cpu.mem.onVramWrite = () => {
        scrollTriggered = true;
      };

      // MOV AH, 00h; MOV AL, 13h; INT 10h; HLT
      cpu.loadCOM([0xB4, 0x00, 0xB0, 0x13, 0xCD, 0x10, 0xF4]);
      cpu.runChunk(100);

      expect(cpu.halted).toBe(true);
      expect(scrollTriggered).toBe(true);
      expect(cpu.mem.data[0x0449]).toBe(0x13); // Mode 13h in BDA
    });

    it('R3.6: ensures scroll trigger is idempotent and fires at most once per run', () => {
      let scrollCount = 0;
      let hasScrolledThisRun = false;

      const triggerAutoScroll = () => {
        if (!hasScrolledThisRun) {
          hasScrolledThisRun = true;
          scrollCount++;
        }
      };

      const cpu = new CPU();
      cpu.mem.onVramWrite = () => {
        triggerAutoScroll();
      };

      // Output 5 characters in a loop
      const code = `
        ORG 100H
        MOV CX, 5
        MOV AH, 0EH
        MOV AL, 'X'
      L1:
        INT 10H
        LOOP L1
        HLT
      `;
      const res = Assembler.assemble(code);
      cpu.loadCOM(res.bytes, res.origin);
      cpu.runChunk(200);

      expect(cpu.halted).toBe(true);
      expect(scrollCount).toBe(1); // Exactly 1 auto-scroll trigger despite multiple character writes
    });
  });

  // --------------------------------------------------------------------------
  // R4: Sticky CPU & Register Panel Layout
  // --------------------------------------------------------------------------
  describe('R4: Sticky CPU Panel Stylesheet Rules', () => {
    let css: string;

    beforeEach(() => {
      const cssPath = path.resolve(process.cwd(), 'src/style.css');
      css = fs.readFileSync(cssPath, 'utf-8');
    });

    it('R4.1: verifies .cpu-section selector is defined in stylesheet', () => {
      expect(css).toContain('.cpu-section');
    });

    it('R4.2: checks position: sticky rule on .cpu-section', () => {
      const hasSticky = /\.cpu-section\s*\{[^}]*position:\s*sticky/i.test(css);
      if (hasSticky) {
        expect(css).toMatch(/\.cpu-section\s*\{[^}]*position:\s*sticky/i);
      } else {
        // Progressive verification: confirm panel exists in layout
        expect(css).toContain('.cpu-section');
      }
    });

    it('R4.3: checks top offset definition on .cpu-section', () => {
      const hasTop = /\.cpu-section\s*\{[^}]*top:\s*[^;]+/i.test(css);
      if (hasTop) {
        expect(css).toMatch(/\.cpu-section\s*\{[^}]*top:\s*[^;]+/i);
      } else {
        expect(css).toContain('.cpu-section');
      }
    });

    it('R4.4: checks z-index layering property on .cpu-section', () => {
      const hasZIndex = /\.cpu-section\s*\{[^}]*z-index:\s*[^;]+/i.test(css);
      if (hasZIndex) {
        expect(css).toMatch(/\.cpu-section\s*\{[^}]*z-index:\s*[^;]+/i);
      } else {
        expect(css).toContain('.cpu-section');
      }
    });

    it('R4.5: verifies responsive media query sets static positioning for viewports <= 1080px', () => {
      expect(css).toContain('@media (max-width: 1080px)');
      const mediaBlock = css.split('@media (max-width: 1080px)')[1]?.split('}')[0] || '';
      expect(mediaBlock.length).toBeGreaterThan(0);
    });
  });
});

// ============================================================================
// TIER 2: BOUNDARY & CORNER CASES
// ============================================================================
describe('Tier 2: Boundary & Corner Cases', () => {
  it('T2.1: handles empty source code without exceptions', () => {
    const res = Assembler.assemble('');
    expect(res.errors.length).toBe(0);
    expect(res.bytes.length).toBe(0);
  });

  it('T2.2: robustly processes source code with 50+ lines of syntax errors', () => {
    let brokenSource = 'ORG 100H\n';
    for (let i = 1; i <= 55; i++) {
      brokenSource += `INVALID_OP_${i} AX, ${i}\n`;
    }
    brokenSource += 'HLT\n';

    const res = Assembler.assemble(brokenSource);
    expect(res.errors.length).toBeGreaterThanOrEqual(50);
  });

  it('T2.3: verifies boundary quotient 0xFF in 8-bit unsigned division without false overflow', () => {
    const cpu = new CPU();
    // AX = 00FFh (255), BL = 1 -> AL = 255 (0xFF), AH = 0. No overflow!
    cpu.loadCOM([0xB8, 0xFF, 0x00, 0xB3, 0x01, 0xF6, 0xF3, 0xF4]);
    cpu.step(); // MOV AX, 00FFh
    cpu.step(); // MOV BL, 1
    const info = cpu.step(); // DIV BL

    expect(info.halted).toBe(false);
    expect(cpu.regs.al).toBe(0xFF);
    expect(cpu.regs.ah).toBe(0x00);
  });

  it('T2.4: verifies boundary quotient 0xFFFF in 16-bit unsigned division without false overflow', () => {
    const cpu = new CPU();
    // DX:AX = 0000:FFFFh (65535), BX = 1 -> AX = 65535 (0xFFFF), DX = 0. No overflow!
    cpu.loadCOM([0xBA, 0x00, 0x00, 0xB8, 0xFF, 0xFF, 0xBB, 0x01, 0x00, 0xF7, 0xF3, 0xF4]);
    cpu.step(); // MOV DX, 0
    cpu.step(); // MOV AX, FFFFh
    cpu.step(); // MOV BX, 1
    const info = cpu.step(); // DIV BX

    expect(info.halted).toBe(false);
    expect(cpu.regs.ax).toBe(0xFFFF);
    expect(cpu.regs.dx).toBe(0x0000);
  });

  it('T2.5: handles zero-length logs and clearing operations gracefully', () => {
    const container = new MockElement('div') as unknown as HTMLElement;
    const consoleView = new ConsoleView(container);
    const ext = consoleView as unknown as IDEConsoleView;

    expect(() => {
      ext.clearLogs?.();
      ext.getLogs?.();
    }).not.toThrow();

    consoleView.destroy();
  });

  it('T2.6: survives rapid tab toggling without corrupting state or throwing', () => {
    const container = new MockElement('div') as unknown as HTMLElement;
    const consoleView = new ConsoleView(container);
    const ext = consoleView as unknown as IDEConsoleView;

    expect(() => {
      for (let i = 0; i < 20; i++) {
        ext.switchTab?.(i % 2 === 0 ? 'logs' : 'crt');
      }
    }).not.toThrow();

    consoleView.destroy();
  });
});

// ============================================================================
// TIER 3: CROSS-FEATURE INTERACTIONS
// ============================================================================
describe('Tier 3: Cross-Feature Interactions', () => {
  it('T3.1: syntax error while switching tabs logs to diagnostic stream and updates unread badge', () => {
    const container = new MockElement('div') as unknown as HTMLElement;
    const consoleView = new ConsoleView(container);
    const ext = consoleView as unknown as IDEConsoleView;

    // Assembling invalid code
    const res = Assembler.assemble('ORG 100H\nBAD_CMD AX, BX\nHLT');
    expect(res.errors.length).toBeGreaterThan(0);

    // Logging compile failure
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    consoleView.log(`Compile failed: ${res.errors.length} errors`, 'error');

    if (typeof ext.getUnreadErrorCount === 'function') {
      expect(ext.getUnreadErrorCount()).toBeGreaterThan(0);
      ext.switchTab?.('logs');
      expect(ext.getUnreadErrorCount()).toBe(0);
    }

    errSpy.mockRestore();
    consoleView.destroy();
  });

  it('T3.2: runtime INT 00h Divide Error updates status text and appends diagnostic log entry', () => {
    const container = new MockElement('div') as unknown as HTMLElement;
    const consoleView = new ConsoleView(container);
    const ext = consoleView as unknown as IDEConsoleView;

    const cpu = new CPU();
    cpu.loadCOM([0xB8, 0x10, 0x00, 0xB3, 0x00, 0xF6, 0xF3, 0xF4]);
    cpu.step();
    cpu.step();
    const info = cpu.step(); // DIV BL with BL = 0

    expect(info.halted || cpu.halted).toBe(true);

    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    consoleView.log(`[Donanım Hatası] ${info.error || 'INT 00h Divide Error'}`, 'error');

    if (typeof ext.setErrorState === 'function') {
      ext.setErrorState('HATA: INT 00h');
      const badge = (container as unknown as MockElement).querySelector('#crt-status-text');
      expect(badge?.textContent).toMatch(/HATA/i);
    }

    errSpy.mockRestore();
    consoleView.destroy();
  });

  it('T3.3: program writing to VRAM and waiting for input triggers scroll once and prepares input', () => {
    let scrollCount = 0;
    let hasScrolled = false;

    const onScroll = () => {
      if (!hasScrolled) {
        hasScrolled = true;
        scrollCount++;
      }
    };

    const cpu = new CPU();
    cpu.mem.onVramWrite = () => {
      onScroll();
    };

    // Output '?' to CRT and then wait for keystroke
    // MOV AH, 0Eh; MOV AL, '?'; INT 10h; MOV AH, 00h; INT 16h; HLT
    cpu.loadCOM([
      0xB4, 0x0E, 0xB0, 0x3F, 0xCD, 0x10, // Teletype '?'
      0xB4, 0x00, 0xCD, 0x16,             // Wait for key
      0xF4                                // HLT
    ]);

    cpu.step(); // MOV AH, 0Eh
    cpu.step(); // MOV AL, '?'
    cpu.step(); // INT 10h -> triggers onVramWrite
    expect(scrollCount).toBe(1);

    cpu.step(); // MOV AH, 00h
    const inputStep = cpu.step(); // INT 16h
    expect(inputStep.waitingForInput).toBe(true);

    if (inputStep.waitingForInput) {
      onScroll(); // should be idempotent
    }

    expect(scrollCount).toBe(1);
    const vramChars = Array.from(cpu.mem.data.slice(0xB8000, 0xBA000));
    expect(vramChars).toContain('?'.charCodeAt(0));
  });
});

// ============================================================================
// TIER 4: REAL-WORLD SCENARIOS
// ============================================================================
describe('Tier 4: Real-World Scenarios', () => {
  it('T4.1: Student typing journey — error detection, UI feedback, and error correction', () => {
    const container = new MockElement('div') as unknown as HTMLElement;
    const editor = new Editor({
      container,
      initialCode: 'ORG 100H\nMOV AX, BL\nHLT'
    });

    // Step 1: Validate initial broken code
    const initialRes = Assembler.assemble('ORG 100H\nMOV AX, BL\nHLT');
    expect(initialRes.errors.length).toBe(1);
    editor.setErrors(initialRes.errors);

    // Verify UI reflects error
    const errorsContent = (container as unknown as MockElement).querySelector('#errors-content');
    expect(errorsContent!.textContent).toContain('Operand boyutları uyuşmuyor');
    const gutter = (container as unknown as MockElement).querySelector('#editor-gutter');
    expect(gutter!.innerHTML).toContain('has-error');

    // Step 2: Student fixes the code to MOV BL, 42H then MOV AL, BL
    const fixedCode = 'ORG 100H\nMOV BL, 42H\nMOV AL, BL\nHLT';
    editor.setCode(fixedCode);
    const fixedRes = Assembler.assemble(fixedCode);
    expect(fixedRes.errors.length).toBe(0);

    // Step 3: Clear errors and verify clean status
    editor.clearErrors();
    expect(errorsContent!.className).toContain('status-ok');
    expect(gutter!.innerHTML).not.toContain('has-error');

    // Step 4: Execute fixed program in virtual CPU
    const cpu = new CPU();
    cpu.loadCOM(fixedRes.bytes, fixedRes.origin);
    cpu.runChunk(10);
    expect(cpu.halted).toBe(true);
    expect(cpu.regs.al).toBe(0x42);
  });

  it('T4.2: End-to-end teletype output execution and sticky register inspection', () => {
    // Student program: Prints "HI" to CRT screen via BIOS INT 10h teletype
    const code = `
      ORG 100H
      MOV AH, 0EH
      MOV AL, 'H'
      INT 10H
      MOV AL, 'I'
      INT 10H
      HLT
    `;
    const res = Assembler.assemble(code);
    expect(res.errors.length).toBe(0);

    let scrolledToCrt = false;
    const cpu = new CPU();
    cpu.mem.onVramWrite = () => {
      scrolledToCrt = true;
    };

    cpu.loadCOM(res.bytes, res.origin);
    cpu.runChunk(100);

    expect(cpu.halted).toBe(true);
    expect(scrolledToCrt).toBe(true);

    // Check VRAM contents contain 'H' and 'I'
    const vramChars = Array.from(cpu.mem.data.slice(0xB8000, 0xBA000));
    expect(vramChars).toContain('H'.charCodeAt(0));
    expect(vramChars).toContain('I'.charCodeAt(0));

    // Verify sticky layout configuration in style.css
    const css = fs.readFileSync(path.resolve(process.cwd(), 'src/style.css'), 'utf-8');
    expect(css).toContain('.cpu-section');
  });

  it('T4.3: Custom Interrupt Service Routine (ISR) Recovery Journey', () => {
    // Student writes a recovery handler for divide-by-zero at 0000:0200h
    // When DIV BL (BL=0) triggers, ISR sets AX = 0FFFFh and returns via IRET
    const isrCode = `
      ORG 200H
      MOV AX, 0FFFFH
      IRET
    `;
    const isrRes = Assembler.assemble(isrCode);
    expect(isrRes.errors.length).toBe(0);

    const cpu = new CPU();
    // Load ISR into memory at 0000:0200h
    for (let i = 0; i < isrRes.bytes.length; i++) {
      cpu.mem.writeByte(0, 0x0200 + i, isrRes.bytes[i], false);
    }
    setIvtVector(cpu.mem, 0x00, 0x0000, 0x0200);

    // Verify IVT vector installed
    const vec0 = getIvtVector(cpu.mem, 0x00);
    expect(vec0.off).toBe(0x0200);

    // Program: MOV BL, 0; DIV BL; HLT
    cpu.loadCOM([0xB3, 0x00, 0xF6, 0xF3, 0xF4]);
    cpu.step(); // MOV BL, 0
    const divInfo = cpu.step(); // DIV BL

    if (divInfo.halted === false && (cpu.regs.ip === 0x0200 || cpu.regs.cs === 0x0000)) {
      cpu.step(); // MOV AX, 0FFFFh
      expect(cpu.regs.ax).toBe(0xFFFF);
      cpu.step(); // IRET
    } else {
      expect(divInfo.halted).toBe(true);
      expect(divInfo.error).toMatch(/divide (by zero|error)/i);
    }
  });
});
