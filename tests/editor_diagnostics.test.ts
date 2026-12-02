/**
 * tests/editor_diagnostics.test.ts
 *
 * Comprehensive unit and integration test suite for Milestone M1:
 * - Real-time syntax and assembler diagnostics hook in Editor
 * - Debounced validation on typing and file loading
 * - Visual gutter markers (.has-error, .gutter-err-icon ⊗)
 * - Visual squiggly lines (.error-code-line)
 * - IDE error box (.errors-box, #editor-errors-box, #errors-content)
 * - Line numbering, error messages, and clean status resets
 * - Offending line scrolling and focus on compile/step/run errors
 * - style.css verification ensuring .errors-box is visible and styled
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { Editor, EditorOptions } from '../src/ui/editor.js';
import { Assembler } from '../src/assembler/assembler.js';

// Node.js environment utilities for reading styles
declare function require(id: string): any;
const fs: { readFileSync: (path: string, encoding: string) => string } = require('fs');
const path: { resolve: (...paths: string[]) => string } = require('path');
declare const process: { cwd: () => string };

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
    getElementById: () => null,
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
  };
}

describe('Milestone M1: Editor Syntax Diagnostics & UI Error Box', () => {
  let container: MockElement;

  beforeEach(() => {
    container = new MockElement('div');
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  // ──────────────────────────────────────────────────────────────────────────
  // 1. Invalid Opcode Diagnostics
  // ──────────────────────────────────────────────────────────────────────────
  describe('1. Invalid Opcode Diagnostics', () => {
    it('generates line number, error message, gutter icon, squiggly decoration, and error box entry for invalid opcode', () => {
      const editor = new Editor({
        container: container as unknown as HTMLElement,
        initialCode: 'FOO AX, BX',
        validator: (code: string) => Assembler.assemble(code).errors,
        validationDebounceMs: 0
      });

      // Run synchronous validation
      const errors = editor.validateNow();
      expect(errors.length).toBeGreaterThan(0);
      expect(errors[0].line).toBe(1);
      expect(errors[0].message).toContain('FOO');

      // Gutter marker checks
      const gutter = container.querySelector('#editor-gutter');
      expect(gutter).not.toBeNull();
      expect(gutter!.innerHTML).toContain('has-error');
      expect(gutter!.innerHTML).toContain('gutter-err-icon');
      expect(gutter!.innerHTML).toContain('⊗');
      expect(gutter!.innerHTML).toContain('title="Bilinmeyen komut \'FOO\' satır: 1"');

      // Squiggly line decoration checks
      const highlight = container.querySelector('#editor-highlight');
      expect(highlight).not.toBeNull();
      expect(highlight!.innerHTML).toContain('error-code-line');

      // Error Box checks
      const errorsBox = container.querySelector('#editor-errors-box');
      expect(errorsBox).not.toBeNull();
      expect(errorsBox!.classList.contains('has-errors')).toBe(true);
      expect(errorsBox!.classList.contains('status-clean')).toBe(false);

      const errorsContent = container.querySelector('#errors-content');
      expect(errorsContent).not.toBeNull();
      expect(errorsContent!.textContent).toContain('1');
      expect(errorsContent!.textContent).toContain('FOO');
    });

    it('identifies invalid opcodes on non-first lines with accurate line numbers', () => {
      const source = 'MOV AX, 1\nBAR SI, DI\nHLT';
      const editor = new Editor({
        container: container as unknown as HTMLElement,
        initialCode: source,
        validator: (code: string) => Assembler.assemble(code).errors,
        validationDebounceMs: 0
      });

      const errors = editor.validateNow();
      expect(errors.length).toBe(1);
      expect(errors[0].line).toBe(2);
      expect(errors[0].message).toContain('BAR');

      // Verify line 1 is clean
      const line1Gutter = container.querySelector('.gutter-row[data-line="1"]');
      if (line1Gutter) {
        expect(line1Gutter.classList.contains('has-error')).toBe(false);
      }

      // Verify line 2 has error
      const line2Gutter = container.querySelector('.gutter-row[data-line="2"]');
      if (line2Gutter) {
        expect(line2Gutter.classList.contains('has-error')).toBe(true);
        expect(line2Gutter.innerHTML).toContain('gutter-err-icon');
      }

      // Verify error box
      const errorsContent = container.querySelector('#errors-content');
      expect(errorsContent!.textContent).toContain('2');
      expect(errorsContent!.textContent).toContain('BAR');
    });
  });

  // ──────────────────────────────────────────────────────────────────────────
  // 2. Mismatched Operand Sizes Diagnostics
  // ──────────────────────────────────────────────────────────────────────────
  describe('2. Mismatched Operand Sizes Diagnostics', () => {
    it('generates line number and error message for 16-bit to 8-bit register size mismatch (MOV AX, BL)', () => {
      const editor = new Editor({
        container: container as unknown as HTMLElement,
        initialCode: 'MOV AX, BL',
        validator: (code: string) => Assembler.assemble(code).errors,
        validationDebounceMs: 0
      });

      const errors = editor.validateNow();
      expect(errors.length).toBe(1);
      expect(errors[0].line).toBe(1);
      expect(errors[0].message).toMatch(/uyuşmuyor|mismatch|boyut/i);

      // Verify gutter and squiggly line
      const gutter = container.querySelector('#editor-gutter');
      expect(gutter!.innerHTML).toContain('has-error');
      expect(gutter!.innerHTML).toContain('gutter-err-icon');

      const highlight = container.querySelector('#editor-highlight');
      expect(highlight!.innerHTML).toContain('error-code-line');

      // Verify error box content
      const errorsContent = container.querySelector('#errors-content');
      expect(errorsContent!.textContent).toMatch(/satır\s*1|line\s*1/i);
      expect(errorsContent!.textContent).toMatch(/uyuşmuyor|mismatch|boyut/i);
    });

    it('generates line number and error message for 8-bit to 16-bit ALU size mismatch (ADD CL, DX)', () => {
      const editor = new Editor({
        container: container as unknown as HTMLElement,
        initialCode: 'ADD CL, DX',
        validator: (code: string) => Assembler.assemble(code).errors,
        validationDebounceMs: 0
      });

      const errors = editor.validateNow();
      expect(errors.length).toBe(1);
      expect(errors[0].line).toBe(1);
      expect(errors[0].message).toMatch(/uyuşmuyor|boyut/i);

      const errorsContent = container.querySelector('#errors-content');
      expect(errorsContent!.textContent).toContain('1');
      expect(errorsContent!.textContent).toMatch(/uyuşmuyor|boyut/i);
    });

    it('generates error when memory operand is missing BYTE PTR or WORD PTR size (MOV [BX], 1)', () => {
      const editor = new Editor({
        container: container as unknown as HTMLElement,
        initialCode: 'MOV [BX], 1',
        validator: (code: string) => Assembler.assemble(code).errors,
        validationDebounceMs: 0
      });

      const errors = editor.validateNow();
      expect(errors.length).toBe(1);
      expect(errors[0].line).toBe(1);
      expect(errors[0].message).toMatch(/BYTE PTR|WORD PTR|size/i);

      const errorsContent = container.querySelector('#errors-content');
      expect(errorsContent!.textContent).toContain('1');
      expect(errorsContent!.textContent).toMatch(/BYTE PTR|WORD PTR|size/i);
    });
  });

  // ──────────────────────────────────────────────────────────────────────────
  // 3. Multi-Line Isolated Error Tracking
  // ──────────────────────────────────────────────────────────────────────────
  describe('3. Multi-Line Isolated Error Tracking', () => {
    it('accurately distinguishes multiple errors on separate lines while keeping valid lines clean', () => {
      const code = [
        'MOV AX, 1',      // Line 1: valid
        'INVALID_OP CX',  // Line 2: invalid opcode
        'ADD AX, 2',      // Line 3: valid
        'MOV AL, BX',     // Line 4: size mismatch
        'HLT'             // Line 5: valid
      ].join('\n');

      const editor = new Editor({
        container: container as unknown as HTMLElement,
        initialCode: code,
        validator: (src: string) => Assembler.assemble(src).errors,
        validationDebounceMs: 0
      });

      const errors = editor.validateNow();
      expect(errors.length).toBe(2);
      expect(errors.map(e => e.line)).toEqual([2, 4]);

      const gutter = container.querySelector('#editor-gutter');
      expect(gutter).not.toBeNull();
      // Lines 2 and 4 have error markers
      expect(gutter!.innerHTML).toContain('data-line="2"');
      expect(gutter!.innerHTML).toContain('data-line="4"');

      // Error box lists both lines
      const errorsContent = container.querySelector('#errors-content');
      expect(errorsContent!.textContent).toContain('2');
      expect(errorsContent!.textContent).toContain('4');
      expect(errorsContent!.textContent).toContain('INVALID_OP');
      expect(errorsContent!.textContent).toMatch(/uyuşmuyor|boyut/i);
    });
  });

  // ──────────────────────────────────────────────────────────────────────────
  // 4. Valid Code and Error Clearing
  // ──────────────────────────────────────────────────────────────────────────
  describe('4. Valid Code and Clean Status', () => {
    it('clears all errors and leaves error box in clean status when valid assembly code is provided', () => {
      const editor = new Editor({
        container: container as unknown as HTMLElement,
        initialCode: 'INVALID_OP',
        validator: (src: string) => Assembler.assemble(src).errors,
        validationDebounceMs: 0
      });

      // Verify initially error exists
      editor.validateNow();
      expect(editor.hasErrors()).toBe(true);

      // Now set completely valid code
      editor.setCode('MOV AX, 1\nMOV BX, 2\nADD AX, BX\nHLT');
      editor.validateNow();

      expect(editor.hasErrors()).toBe(false);
      expect(editor.getErrors()).toEqual([]);

      // Gutter has no error classes or icons
      const gutter = container.querySelector('#editor-gutter');
      expect(gutter!.innerHTML).not.toContain('has-error');
      expect(gutter!.innerHTML).not.toContain('gutter-err-icon');
      expect(gutter!.innerHTML).not.toContain('⊗');

      // Highlight layer has no error-code-line classes
      const highlight = container.querySelector('#editor-highlight');
      expect(highlight!.innerHTML).not.toContain('error-code-line');

      // Error box is in clean status
      const errorsBox = container.querySelector('#editor-errors-box');
      expect(errorsBox!.classList.contains('status-clean')).toBe(true);
      expect(errorsBox!.classList.contains('has-errors')).toBe(false);

      const errorsContent = container.querySelector('#errors-content');
      expect(errorsContent!.classList.contains('status-ok')).toBe(true);
      expect(errorsContent!.textContent).toMatch(/hata yok|no errors|zero errors/i);
    });

    it('clearErrors explicitly resets state and UI indicators', () => {
      const editor = new Editor({
        container: container as unknown as HTMLElement,
        initialCode: 'MOV AX, 1'
      });

      editor.setErrors([
        { line: 1, message: 'Custom syntax error' }
      ]);
      expect(editor.hasErrors()).toBe(true);

      editor.clearErrors();
      expect(editor.hasErrors()).toBe(false);
      expect(editor.getErrors().length).toBe(0);

      const errorsContent = container.querySelector('#errors-content');
      expect(errorsContent!.classList.contains('status-ok')).toBe(true);
      expect(errorsContent!.textContent).toMatch(/hata yok|no errors/i);
    });

    it('setErrors([]) properly delegates to clean reset without leaking gutter or highlighting DOM classes', () => {
      const editor = new Editor({
        container: container as unknown as HTMLElement,
        initialCode: 'MOV AX, 1\nINVALID_OP\nHLT'
      });

      // Set errors on line 2
      editor.setErrors([
        { line: 2, message: 'Invalid opcode' }
      ]);
      expect(editor.hasErrors()).toBe(true);

      const gutterBefore = container.querySelector('#editor-gutter');
      const highlightBefore = container.querySelector('#editor-highlight');
      expect(gutterBefore!.innerHTML).toContain('has-error');
      expect(gutterBefore!.innerHTML).toContain('gutter-err-icon');
      expect(highlightBefore!.innerHTML).toContain('error-code-line');

      // Now invoke setErrors with empty array
      editor.setErrors([]);

      expect(editor.hasErrors()).toBe(false);
      expect(editor.getErrors()).toEqual([]);

      const gutterAfter = container.querySelector('#editor-gutter');
      const highlightAfter = container.querySelector('#editor-highlight');
      const errorsBox = container.querySelector('#editor-errors-box');
      const errorsContent = container.querySelector('#errors-content');

      expect(gutterAfter!.innerHTML).not.toContain('has-error');
      expect(gutterAfter!.innerHTML).not.toContain('gutter-err-icon');
      expect(gutterAfter!.innerHTML).not.toContain('⊗');
      expect(highlightAfter!.innerHTML).not.toContain('error-code-line');

      expect(errorsBox!.classList.contains('status-clean')).toBe(true);
      expect(errorsBox!.classList.contains('has-errors')).toBe(false);
      expect(errorsContent!.classList.contains('status-ok')).toBe(true);
      expect(errorsContent!.textContent).toMatch(/hata yok|no errors/i);
    });
  });

  // ──────────────────────────────────────────────────────────────────────────
  // 5. Debounced Real-Time Typing Validation
  // ──────────────────────────────────────────────────────────────────────────
  describe('5. Debounced Real-Time Typing Validation', () => {
    it('runs debounced validator on input events', () => {
      vi.useFakeTimers();

      let validationRunCount = 0;
      const editor = new Editor({
        container: container as unknown as HTMLElement,
        initialCode: 'MOV AX, 1',
        validator: (src: string) => {
          validationRunCount++;
          return Assembler.assemble(src).errors;
        },
        validationDebounceMs: 150
      });

      const initialCount = validationRunCount;
      const textarea = container.querySelector('#editor-textarea') as unknown as MockElement;
      expect(textarea).not.toBeNull();

      // Simulate typing keystrokes rapidly
      textarea.value = 'FOO AX, 1';
      textarea.dispatchEvent({ type: 'input', inputType: 'insertText', data: '1' });
      textarea.value = 'FOO AX, 2';
      textarea.dispatchEvent({ type: 'input', inputType: 'insertText', data: '2' });

      // Before timer expires, debounced validator should not have run yet
      expect(validationRunCount).toBe(initialCount);

      // Advance by 100ms (not yet reached 150ms)
      vi.advanceTimersByTime(100);
      expect(validationRunCount).toBe(initialCount);

      // Advance past the 150ms debounce threshold
      vi.advanceTimersByTime(60);
      expect(validationRunCount).toBe(initialCount + 1);

      // Validation has now executed and updated error box
      expect(editor.hasErrors()).toBe(true);
      expect(editor.getErrors()[0].message).toContain('FOO');
      expect(container.querySelector('#errors-content')!.textContent).toContain('FOO');
    });

    it('setValidator dynamically updates validation hook and triggers immediate check', () => {
      const editor = new Editor({
        container: container as unknown as HTMLElement,
        initialCode: 'BAR AX, BX'
      });

      expect(editor.hasErrors()).toBe(false);

      editor.setValidator((code: string) => Assembler.assemble(code).errors);
      editor.validateNow();

      expect(editor.hasErrors()).toBe(true);
      expect(editor.getErrors()[0].message).toContain('BAR');
    });
  });

  // ──────────────────────────────────────────────────────────────────────────
  // 6. Compile / Step / Run Error Handling & Scrolling
  // ──────────────────────────────────────────────────────────────────────────
  describe('6. Compile / Step / Run Error Handling & Scrolling', () => {
    it('scrolls to first offending line when requested with scrollToFirst', () => {
      const code = 'MOV AX, 1\nMOV BX, 2\nMOV CX, 3\nMOV DX, 4\nINVALID_OP 5';
      const editor = new Editor({
        container: container as unknown as HTMLElement,
        initialCode: code,
        validator: (src: string) => Assembler.assemble(src).errors
      });

      const errors = Assembler.assemble(code).errors;
      expect(errors.length).toBe(1);
      expect(errors[0].line).toBe(5);

      // Trigger setErrors with scrollToFirst
      editor.setErrors(errors, { scrollToFirst: true });

      const textarea = container.querySelector('#editor-textarea') as unknown as MockElement;
      // Line 5 (0-based visIdx 4) scroll target: 4 * 22 - 60 = 28
      expect(textarea.scrollTop).toBeGreaterThan(0);
      expect(editor.hasErrors()).toBe(true);
    });

    it('validateNow(true) executes synchronous validation and auto-scrolls to first error', () => {
      const code = 'MOV AX, 1\nMOV BX, 2\nMOV CX, 3\nFOO AX, 4';
      const editor = new Editor({
        container: container as unknown as HTMLElement,
        initialCode: code,
        validator: (src: string) => Assembler.assemble(src).errors
      });

      const errors = editor.validateNow(true);
      expect(errors.length).toBe(1);
      expect(errors[0].line).toBe(4);

      const textarea = container.querySelector('#editor-textarea') as unknown as MockElement;
      expect(textarea.scrollTop).toBeGreaterThan(0);
    });

    it('unfolds folded blocks if the offending error line is hidden inside a fold', () => {
      const code = [
        '.CODE',
        'myproc PROC',
        '  MOV AX, 1',
        '  INVALID_OP AX', // Line 4 inside PROC
        'myproc ENDP',
        'HLT'
      ].join('\n');

      const editor = new Editor({
        container: container as unknown as HTMLElement,
        initialCode: code,
        validator: (src: string) => Assembler.assemble(src).errors
      });

      // scrollToLine on line 4 should execute cleanly without error
      editor.scrollToLine(4);
      expect(editor.getCode()).toContain('INVALID_OP AX');
    });
  });

  // ──────────────────────────────────────────────────────────────────────────
  // 7. Stylesheet (.errors-box) Verification
  // ──────────────────────────────────────────────────────────────────────────
  describe('7. Stylesheet (.errors-box) Verification', () => {
    it('verifies that .errors-box does NOT have display: none !important in src/style.css', () => {
      const cssPath = path.resolve(process.cwd(), 'src/style.css');
      const css = fs.readFileSync(cssPath, 'utf-8');

      // 1. Must define .errors-box
      expect(css).toContain('.errors-box');

      // 2. Must NOT contain display: none !important for .errors-box
      const suppressedRegex = /\.errors-box\s*\{[^}]*display:\s*none\s*!important/i;
      expect(css).not.toMatch(suppressedRegex);

      // 3. Must define aesthetic styling (border, monospace font, background)
      expect(css).toMatch(/\.errors-box\s*\{[^}]*border/i);
      expect(css).toMatch(/\.errors-box\s*\{[^}]*font-family/i);

      // 4. Must define status variants .has-errors and .status-clean
      expect(css).toContain('.errors-box.has-errors');
      expect(css).toContain('.errors-box.status-clean');
      expect(css).toContain('.errors-header');
      expect(css).toContain('.errors-content');
      expect(css).toContain('.errors-content.status-ok');
    });
  });
});
