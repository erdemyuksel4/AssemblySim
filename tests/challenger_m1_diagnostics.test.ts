/**
 * tests/challenger_m1_diagnostics.test.ts
 *
 * EMPIRICAL ADVERSARIAL CHALLENGER TEST SUITE for Milestone M1:
 * - CSS Visibility and Formatting of .errors-box (light and dark theme)
 * - CSS Specificity and Override Resistance for .errors-box, .has-error, .gutter-err-icon, .error-code-line
 * - Debounced Input, Rapid Keystrokes, Deletion, and Code Replacement (No Stale Errors)
 * - Multi-error, Comments, Blank Lines, Directives, and Compile/Step/Run Failure Flow
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { Editor, EditorOptions } from '../src/ui/editor.js';
import { Assembler } from '../src/assembler/assembler.js';

// Node.js environment utilities for style analysis
declare function require(id: string): any;
const fs: { readFileSync: (path: string, encoding: string) => string } = require('fs');
const path: { resolve: (...paths: string[]) => string } = require('path');
declare const process: { cwd: () => string };

// ============================================================================
// LIGHTWEIGHT MOCK DOM FOR NODE VITEST HARNESS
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

    // Support compound selectors like .gutter-row[data-line="2"] or div.errors-box
    const parts = selector.match(/([.#]?[a-zA-Z0-9_-]+|\[[^\]]+\])/g);
    if (!parts || parts.length === 0) return false;

    for (const part of parts) {
      if (part.startsWith('#')) {
        if (this.id !== part.slice(1)) return false;
      } else if (part.startsWith('.')) {
        if (!this.classList.contains(part.slice(1))) return false;
      } else if (part.startsWith('[') && part.endsWith(']')) {
        const inside = part.slice(1, -1);
        const eqIdx = inside.indexOf('=');
        if (eqIdx !== -1) {
          const attr = inside.slice(0, eqIdx).trim();
          const val = inside.slice(eqIdx + 1).trim().replace(/^["']|["']$/g, '');
          if (this.getAttribute(attr) !== val) return false;
        } else {
          if (!this.attributes.has(inside.trim())) return false;
        }
      } else {
        if (this.tagName.toLowerCase() !== part.toLowerCase()) return false;
      }
    }
    return true;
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

// Global window/document setup for Node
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

describe('Adversarial Challenger Suite: Milestone M1 (Editor Syntax Diagnostics & UI Error Box)', () => {
  let container: MockElement;

  beforeEach(() => {
    container = new MockElement('div');
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  // ==========================================================================
  // SECTION 1: CSS VISIBILITY & FORMATTING OF .errors-box
  // ==========================================================================
  describe('1. CSS Visibility & Formatting of .errors-box', () => {
    it('verifies src/style.css and docs/style.css have zero display:none rules suppressing .errors-box', () => {
      const srcCss = fs.readFileSync(path.resolve(process.cwd(), 'src/style.css'), 'utf-8');
      const docsCss = fs.readFileSync(path.resolve(process.cwd(), 'docs/style.css'), 'utf-8');

      for (const [name, css] of [['src/style.css', srcCss], ['docs/style.css', docsCss]]) {
        // Must contain .errors-box definition
        expect(css, `${name} must contain .errors-box`).toContain('.errors-box');

        // Must NOT contain display: none !important or display: none for .errors-box
        const suppressedRegex = /\.errors-box\s*\{[^}]*display\s*:\s*none/i;
        expect(css, `${name} must not hide .errors-box with display:none`).not.toMatch(suppressedRegex);

        // Must NOT contain visibility: hidden for .errors-box
        const hiddenRegex = /\.errors-box\s*\{[^}]*visibility\s*:\s*hidden/i;
        expect(css, `${name} must not hide .errors-box with visibility:hidden`).not.toMatch(hiddenRegex);

        // Must NOT contain opacity: 0 for .errors-box
        const opacityZeroRegex = /\.errors-box\s*\{[^}]*opacity\s*:\s*0\b/i;
        expect(css, `${name} must not hide .errors-box with opacity: 0`).not.toMatch(opacityZeroRegex);
      }
    });

    it('verifies modern IDE formatting (borders, padding, border-radius, typography) for .errors-box', () => {
      const srcCss = fs.readFileSync(path.resolve(process.cwd(), 'src/style.css'), 'utf-8');

      // Check essential formatting properties on .errors-box
      const errorsBoxMatch = srcCss.match(/\.errors-box\s*\{([^}]+)\}/);
      expect(errorsBoxMatch, 'Must find .errors-box rule block').not.toBeNull();
      const rules = errorsBoxMatch![1];

      expect(rules).toMatch(/margin-top\s*:/i);
      expect(rules).toMatch(/border\s*:/i);
      expect(rules).toMatch(/border-left\s*:\s*3px\s+solid/i);
      expect(rules).toMatch(/border-radius\s*:\s*6px/i);
      expect(rules).toMatch(/padding\s*:\s*8px\s+12px/i);
      expect(rules).toMatch(/font-family\s*:\s*var\(--font-mono\)/i);
      expect(rules).toMatch(/font-size\s*:\s*12px/i);

      // Check status-specific variants
      expect(srcCss).toMatch(/\.errors-box\.has-errors\s*\{[^}]*border-left\s*:\s*3px\s+solid\s+var\(--accent-red\)/i);
      expect(srcCss).toMatch(/\.errors-box\.status-clean\s*\{[^}]*border-left\s*:\s*3px\s+solid\s+var\(--accent-green\)/i);

      // Check errors-content max-height and auto scroll
      const contentMatch = srcCss.match(/\.errors-content\s*\{([^}]+)\}/);
      expect(contentMatch, 'Must find .errors-content rule block').not.toBeNull();
      expect(contentMatch![1]).toMatch(/max-height\s*:\s*140px/i);
      expect(contentMatch![1]).toMatch(/overflow-y\s*:\s*auto/i);
      expect(contentMatch![1]).toMatch(/white-space\s*:\s*pre-wrap/i);
    });

    it('verifies dark theme overrides exist and maintain contrast for .errors-box', () => {
      const srcCss = fs.readFileSync(path.resolve(process.cwd(), 'src/style.css'), 'utf-8');

      expect(srcCss).toContain('[data-theme="dark"] .errors-box');
      expect(srcCss).toContain('[data-theme="dark"] .errors-box.has-errors');
      expect(srcCss).toContain('[data-theme="dark"] .errors-box.status-clean');

      // Dark theme rules must not hide .errors-box
      const darkErrorsMatch = srcCss.match(/\[data-theme="dark"\]\s+\.errors-box\s*\{([^}]+)\}/);
      expect(darkErrorsMatch).not.toBeNull();
      expect(darkErrorsMatch![1]).not.toMatch(/display\s*:\s*none/i);
    });
  });

  // ==========================================================================
  // SECTION 2: CSS SPECIFICITY & OVERRIDE RESISTANCE
  // ==========================================================================
  describe('2. CSS Specificity & Override Resistance', () => {
    it('confirms no higher-specificity selector overrides #editor-errors-box or .errors-box visibility', () => {
      const srcCss = fs.readFileSync(path.resolve(process.cwd(), 'src/style.css'), 'utf-8');

      // Check all occurrences of #editor-errors-box or .errors-box in selectors
      const selectorRegex = /([^{}]+)\{([^}]+)\}/g;
      let match: RegExpExecArray | null;
      const relevantRules: Array<{ selector: string; body: string }> = [];

      while ((match = selectorRegex.exec(srcCss)) !== null) {
        const selector = match[1].trim();
        const body = match[2];
        if (selector.includes('errors-box') || selector.includes('editor-errors-box')) {
          relevantRules.push({ selector, body });
        }
      }

      // Ensure error-displaying rules keep the box visible, while clean/delegated states intentionally hide it
      expect(relevantRules.length).toBeGreaterThanOrEqual(6);
      for (const rule of relevantRules) {
        if (rule.selector === '.errors-box.status-clean' || rule.selector === '.errors-box.delegated-to-console') {
          expect(rule.body, `Rule for selector "${rule.selector}" should hide redundant/empty error box`).toMatch(/display\s*:\s*none/i);
        } else {
          expect(rule.body, `Rule for selector "${rule.selector}" must not hide error box`).not.toMatch(/display\s*:\s*none/i);
        }
      }
    });

    it('verifies gutter error marker (.has-error) coexists cleanly when line has active-ip-row and has-bp', () => {
      const editor = new Editor({
        container: container as unknown as HTMLElement,
        initialCode: 'MOV AX, 1\nINVALID_OP\nHLT',
        validator: (code: string) => Assembler.assemble(code).errors,
        validationDebounceMs: 0
      });

      // Line 2 has an error
      editor.validateNow();
      expect(editor.hasErrors()).toBe(true);

      // Simulate breakpoint on Line 2
      editor.toggleBreakpoint(2);
      expect(editor.isBreakpoint(2)).toBe(true);

      // Simulate active instruction pointer on Line 2
      editor.setActiveLine(2);

      // Verify gutter DOM on Line 2
      const line2Gutter = container.querySelector('.gutter-row[data-line="2"]');
      expect(line2Gutter).not.toBeNull();

      // ClassList must have all three states without collision
      expect(line2Gutter!.classList.contains('has-error')).toBe(true);
      expect(line2Gutter!.classList.contains('has-bp')).toBe(true);
      expect(line2Gutter!.classList.contains('active-ip-row')).toBe(true);

      // Error icon ⊗ and breakpoint dot and arrow must all be present in markup
      expect(line2Gutter!.innerHTML).toContain('gutter-err-icon');
      expect(line2Gutter!.innerHTML).toContain('⊗');
      expect(line2Gutter!.innerHTML).toContain('gutter-bp-dot');
      expect(line2Gutter!.innerHTML).toContain('gutter-arrow');

      // Highlighting layer must contain error-code-line
      const line2Highlight = container.querySelector('#editor-highlight');
      expect(line2Highlight!.innerHTML).toContain('error-code-line');
      expect(line2Highlight!.innerHTML).toContain('active-code-line');
    });
  });

  // ==========================================================================
  // SECTION 3: DEBOUNCED INPUT, RAPID EDITS & QUICK DELETION / REPLACEMENT
  // ==========================================================================
  describe('3. Debounced Input, Rapid Keystrokes & Quick Deletion / Replacement', () => {
    it('clears stale errors when user types invalid code and quickly deletes all text before timer expires', () => {
      vi.useFakeTimers();

      let validationRunCount = 0;
      const editor = new Editor({
        container: container as unknown as HTMLElement,
        initialCode: 'MOV AX, 1',
        validator: (src: string) => {
          validationRunCount++;
          return Assembler.assemble(src).errors;
        },
        validationDebounceMs: 120
      });

      const textarea = container.querySelector('#editor-textarea') as unknown as MockElement;

      // 1. Initial state is clean
      editor.validateNow();
      expect(editor.hasErrors()).toBe(false);
      const countAfterInit = validationRunCount;

      // 2. User types invalid instruction
      textarea.value = 'FOO_OP AX, BX';
      textarea.dispatchEvent({ type: 'input' });

      // 3. User immediately deletes all code (empty string "") after 40ms
      vi.advanceTimersByTime(40);
      textarea.value = '';
      textarea.dispatchEvent({ type: 'input' });

      // 4. Advance time by another 80ms (total 120ms from start, but only 80ms from last input)
      vi.advanceTimersByTime(80);
      // Debounce timer should NOT have fired yet since the last input was 80ms ago
      expect(validationRunCount).toBe(countAfterInit);

      // 5. Advance past the 120ms threshold from the last input
      vi.advanceTimersByTime(50);
      expect(validationRunCount).toBe(countAfterInit + 1);

      // 6. Verify empty code has 0 errors and status is clean
      expect(editor.hasErrors()).toBe(false);
      expect(editor.getErrors()).toEqual([]);

      const errorsBox = container.querySelector('#editor-errors-box');
      expect(errorsBox!.classList.contains('status-clean')).toBe(true);
      expect(errorsBox!.classList.contains('has-errors')).toBe(false);

      const errorsContent = container.querySelector('#errors-content');
      expect(errorsContent!.classList.contains('status-ok')).toBe(true);
      expect(errorsContent!.textContent).toMatch(/hata yok|no errors/i);

      // Gutter must have NO error classes
      const gutter = container.querySelector('#editor-gutter');
      expect(gutter!.innerHTML).not.toContain('has-error');
      expect(gutter!.innerHTML).not.toContain('gutter-err-icon');
    });

    it('clears stale errors when user types invalid code and rapidly replaces it with valid assembly', () => {
      vi.useFakeTimers();

      let validationRunCount = 0;
      const editor = new Editor({
        container: container as unknown as HTMLElement,
        initialCode: 'BAD_CMD_1',
        validator: (src: string) => {
          validationRunCount++;
          return Assembler.assemble(src).errors;
        },
        validationDebounceMs: 120
      });

      // Initially trigger validation to show error
      editor.validateNow();
      expect(editor.hasErrors()).toBe(true);
      expect(container.querySelector('#editor-errors-box')!.classList.contains('has-errors')).toBe(true);

      const textarea = container.querySelector('#editor-textarea') as unknown as MockElement;

      // User pastes or types valid code rapidly
      textarea.value = 'MOV AX, 0x1234\nMOV BX, 0x5678\nADD AX, BX\nHLT';
      textarea.dispatchEvent({ type: 'input' });

      // Before debounce fires (e.g. 50ms)
      vi.advanceTimersByTime(50);

      // Advance past debounce (total 130ms)
      vi.advanceTimersByTime(80);

      // Validator should have executed on the new valid code
      expect(editor.hasErrors()).toBe(false);
      expect(editor.getErrors()).toEqual([]);

      // Error box must transition cleanly from has-errors to status-clean
      const errorsBox = container.querySelector('#editor-errors-box');
      expect(errorsBox!.classList.contains('status-clean')).toBe(true);
      expect(errorsBox!.classList.contains('has-errors')).toBe(false);

      const errorsContent = container.querySelector('#errors-content');
      expect(errorsContent!.classList.contains('status-ok')).toBe(true);
      expect(errorsContent!.textContent).toContain('Hata yok.');
    });

    it('stress tests rapid keyboard burst (20 inputs at 25ms intervals) without leaving stale timer or race conditions', () => {
      vi.useFakeTimers();

      let validationRunCount = 0;
      const editor = new Editor({
        container: container as unknown as HTMLElement,
        initialCode: '',
        validator: (src: string) => {
          validationRunCount++;
          return Assembler.assemble(src).errors;
        },
        validationDebounceMs: 120
      });

      const textarea = container.querySelector('#editor-textarea') as unknown as MockElement;

      // Burst of 20 rapid keystrokes alternating valid and invalid lines
      for (let i = 0; i < 20; i++) {
        vi.advanceTimersByTime(25);
        textarea.value = i % 2 === 0 ? `MOV AX, ${i}` : `INVALID_OP_${i}`;
        textarea.dispatchEvent({ type: 'input' });
      }

      // During the rapid burst, validation should not have fired repeatedly
      expect(validationRunCount).toBe(0);

      // Now final text is set to clean valid code
      textarea.value = 'MOV AX, 100\nMOV BX, 200\nADD AX, BX\nHLT';
      textarea.dispatchEvent({ type: 'input' });

      // Advance debounce delay
      vi.advanceTimersByTime(130);

      // Exactly ONE validation run occurred after the burst ended
      expect(validationRunCount).toBe(1);
      expect(editor.hasErrors()).toBe(false);
      expect(container.querySelector('#editor-errors-box')!.classList.contains('status-clean')).toBe(true);
    });

    it('calling validateNow() immediately cancels pending debounce timer and prevents duplicate execution', () => {
      vi.useFakeTimers();

      let runCount = 0;
      const editor = new Editor({
        container: container as unknown as HTMLElement,
        initialCode: 'MOV AX, 1',
        validator: (src: string) => {
          runCount++;
          return Assembler.assemble(src).errors;
        },
        validationDebounceMs: 200
      });

      const textarea = container.querySelector('#editor-textarea') as unknown as MockElement;
      textarea.value = 'INVALID_INSTRUCTION';
      textarea.dispatchEvent({ type: 'input' }); // Starts 200ms timer

      // Immediately call validateNow() synchronously (e.g. user pressed Compile/Step/Run)
      const errors = editor.validateNow();
      expect(errors.length).toBeGreaterThan(0);
      expect(runCount).toBe(1);

      // Advance time past 250ms — debounce timer must NOT fire a second time
      vi.advanceTimersByTime(250);
      expect(runCount).toBe(1);
    });

    it('destroy() cancels any active validation timer', () => {
      vi.useFakeTimers();

      let runCount = 0;
      const editor = new Editor({
        container: container as unknown as HTMLElement,
        initialCode: 'MOV AX, 1',
        validator: () => {
          runCount++;
          return [];
        },
        validationDebounceMs: 150
      });

      editor.runDebouncedValidation();
      editor.destroy();

      vi.advanceTimersByTime(300);
      expect(runCount).toBe(0);
    });
  });

  // ==========================================================================
  // SECTION 4: MULTIPLE ERRORS, COMMENTS, BLANK LINES & COMPILE/STEP/RUN FLOW
  // ==========================================================================
  describe('4. Multiple Errors, Comments, Blank Lines & Action Stoppage', () => {
    it('accurately identifies multiple errors on distinct lines with intervening comments and blank lines', () => {
      const complexCode = [
        '; ======================================', // Line 1: comment
        '; Multi-error Test Program',             // Line 2: comment
        '; ======================================', // Line 3: comment
        '',                                        // Line 4: blank line
        '   MOV AX, 1',                            // Line 5: valid instruction
        '   ; Check first invalid opcode below',   // Line 6: comment
        '   FOO_CMD AX, BX',                       // Line 7: ERROR (invalid opcode)
        '',                                        // Line 8: blank line
        '   MOV CX, 2',                            // Line 9: valid instruction
        '   ; Check size mismatch below',          // Line 10: comment
        '   MOV AL, BX',                           // Line 11: ERROR (size mismatch)
        '',                                        // Line 12: blank line
        '   ; Check missing pointer size below',   // Line 13: comment
        '   MOV [BX], 42',                         // Line 14: ERROR (missing BYTE/WORD PTR)
        '',                                        // Line 15: blank line
        '   HLT',                                  // Line 16: valid instruction
        '; End of file'                            // Line 17: comment
      ].join('\n');

      const editor = new Editor({
        container: container as unknown as HTMLElement,
        initialCode: complexCode,
        validator: (src: string) => Assembler.assemble(src).errors,
        validationDebounceMs: 0
      });

      const errors = editor.validateNow();
      expect(errors.length).toBe(3);

      const errorLines = errors.map(e => e.line);
      expect(errorLines).toEqual([7, 11, 14]);

      // Check error messages
      expect(errors.find(e => e.line === 7)!.message).toMatch(/FOO_CMD|bilinmeyen/i);
      expect(errors.find(e => e.line === 11)!.message).toMatch(/uyuşmuyor|boyut/i);
      expect(errors.find(e => e.line === 14)!.message).toMatch(/BYTE PTR|WORD PTR|size/i);

      // Verify Gutter: Only lines 7, 11, 14 have .has-error
      const gutter = container.querySelector('#editor-gutter');
      expect(gutter).not.toBeNull();

      for (let l = 1; l <= 17; l++) {
        const row = container.querySelector(`.gutter-row[data-line="${l}"]`);
        if (!row) continue;
        if ([7, 11, 14].includes(l)) {
          expect(row.classList.contains('has-error'), `Line ${l} must have .has-error`).toBe(true);
          expect(row.innerHTML, `Line ${l} must have ⊗`).toContain('⊗');
        } else {
          expect(row.classList.contains('has-error'), `Line ${l} must NOT have .has-error`).toBe(false);
          expect(row.innerHTML, `Line ${l} must NOT have ⊗`).not.toContain('⊗');
        }
      }

      // Verify Error Box Content has all 3 errors with bilingual line prefix
      const errorsContent = container.querySelector('#errors-content');
      expect(errorsContent).not.toBeNull();
      const text = errorsContent!.textContent;
      expect(text).toContain('Satır 7 (Line 7):');
      expect(text).toContain('Satır 11 (Line 11):');
      expect(text).toContain('Satır 14 (Line 14):');
    });

    it('handles files containing only comments and whitespace without producing errors', () => {
      const commentsOnly = [
        '; Microprocessor 8086 Note',
        '; Section 1: Microprocessors and Computer',
        '   ; Indented comment',
        '       ',
        '; End of notes'
      ].join('\n');

      const editor = new Editor({
        container: container as unknown as HTMLElement,
        initialCode: commentsOnly,
        validator: (src: string) => Assembler.assemble(src).errors,
        validationDebounceMs: 0
      });

      const errors = editor.validateNow();
      expect(errors.length).toBe(0);
      expect(editor.hasErrors()).toBe(false);

      const errorsBox = container.querySelector('#editor-errors-box');
      expect(errorsBox!.classList.contains('status-clean')).toBe(true);
      expect(errorsBox!.classList.contains('has-errors')).toBe(false);

      const errorsContent = container.querySelector('#errors-content');
      expect(errorsContent!.classList.contains('status-ok')).toBe(true);
      expect(errorsContent!.textContent).toMatch(/hata yok|no errors/i);
    });

    it('auto-scrolls to the first error line when multiple errors occur during compile/step/run', () => {
      const code = [
        'MOV AX, 1',      // 1
        'MOV BX, 2',      // 2
        'MOV CX, 3',      // 3
        'MOV DX, 4',      // 4
        'MOV SI, 5',      // 5
        'INVALID_OP_1',   // 6 (First error)
        'MOV DI, 6',      // 7
        'INVALID_OP_2',   // 8 (Second error)
        'HLT'             // 9
      ].join('\n');

      const editor = new Editor({
        container: container as unknown as HTMLElement,
        initialCode: code,
        validator: (src: string) => Assembler.assemble(src).errors
      });

      // Synchronous validation with scrollToFirst: true
      const errors = editor.validateNow(true);
      expect(errors.length).toBe(2);
      expect(errors[0].line).toBe(6);

      const textarea = container.querySelector('#editor-textarea') as unknown as MockElement;
      // Line 6 (0-based visIdx 5): targetScroll = 5 * 22 - 60 = 50px
      expect(textarea.scrollTop).toBe(50);
    });

    it('simulates Compile / Step / Run failure preventing CPU execution when syntax errors exist', () => {
      // Simulate App's handleCompileWorkspace, handleNext, handleRun flow
      const loggedMessages: Array<{ text: string; level: string }> = [];
      const mockConsoleView = {
        log: (text: string, level: string = 'info') => {
          loggedMessages.push({ text, level });
        }
      };

      const invalidCode = 'ORG 100H\nUNKNOWN_INSTRUCTION AX\nHLT';

      const editor = new Editor({
        container: container as unknown as HTMLElement,
        initialCode: invalidCode,
        validator: (src: string) => Assembler.assemble(src).errors
      });

      // Mock App compile function
      let isCompiled = false;
      const handleCompileWorkspace = (): boolean => {
        const res = Assembler.assemble(editor.getCode());
        if (res.errors.length > 0) {
          editor.setErrors(res.errors, { scrollToFirst: true });
          mockConsoleView.log(`❌ Derleme Hatası: ${res.errors.length} hata bulundu.`, 'error');
          res.errors.forEach(err => {
            mockConsoleView.log(`  • Satır ${err.line}: ${err.message}`, 'error');
          });
          isCompiled = false;
          return false;
        }
        editor.clearErrors();
        isCompiled = true;
        return true;
      };

      // Mock Step Handler
      let stepExecuted = false;
      const handleNext = () => {
        if (!isCompiled) {
          const ok = handleCompileWorkspace();
          if (!ok) {
            mockConsoleView.log("❌ Adım (Step) durduruldu: Kodda derleme/sözdizimi hataları var.", "error");
            return;
          }
        }
        stepExecuted = true;
      };

      // Mock Run Handler
      let runExecuted = false;
      const handleRun = () => {
        if (!isCompiled) {
          const ok = handleCompileWorkspace();
          if (!ok) {
            mockConsoleView.log("❌ Çalıştırma (Run) durduruldu: Kodda derleme/sözdizimi hataları var.", "error");
            return;
          }
        }
        runExecuted = true;
      };

      // 1. Attempt Step on invalid code
      handleNext();
      expect(stepExecuted).toBe(false);
      expect(isCompiled).toBe(false);
      expect(loggedMessages.some(m => m.text.includes('Adım (Step) durduruldu'))).toBe(true);
      expect(editor.hasErrors()).toBe(true);

      // 2. Attempt Run on invalid code
      handleRun();
      expect(runExecuted).toBe(false);
      expect(isCompiled).toBe(false);
      expect(loggedMessages.some(m => m.text.includes('Çalıştırma (Run) durduruldu'))).toBe(true);

      // 3. Fix code to valid assembly
      editor.setCode('ORG 100H\nMOV AX, 1\nHLT');
      handleCompileWorkspace();
      expect(isCompiled).toBe(true);
      expect(editor.hasErrors()).toBe(false);

      // 4. Now Step and Run succeed
      handleNext();
      expect(stepExecuted).toBe(true);

      handleRun();
      expect(runExecuted).toBe(true);
    });

    it('identifies Pass 2 undefined symbol errors (JMP MISSING_LABEL) and shows them in error box', () => {
      const code = 'MOV AX, 1\nJMP UNDEFINED_TARGET\nHLT';
      const editor = new Editor({
        container: container as unknown as HTMLElement,
        initialCode: code,
        validator: (src: string) => Assembler.assemble(src).errors,
        validationDebounceMs: 0
      });

      const errors = editor.validateNow();
      expect(errors.length).toBe(1);
      expect(errors[0].line).toBe(2);
      expect(errors[0].message).toMatch(/tanımsız etiket|undefined|bulunamadı|UNDEFINED_TARGET/i);

      const errorsContent = container.querySelector('#errors-content');
      expect(errorsContent!.textContent).toContain('Satır 2 (Line 2):');
      expect(errorsContent!.textContent).toMatch(/UNDEFINED_TARGET/i);
    });

    it('ignores illegal instruction patterns when embedded inside comments or string literals', () => {
      const code = [
        '; INVALID_OP AX, BX',
        '; MOV AX, BL',
        'MOV AX, 42 ; Inline comment with FOO BAR BAZ',
        'HLT'
      ].join('\n');

      const editor = new Editor({
        container: container as unknown as HTMLElement,
        initialCode: code,
        validator: (src: string) => Assembler.assemble(src).errors,
        validationDebounceMs: 0
      });

      const errors = editor.validateNow();
      expect(errors.length).toBe(0);
      expect(editor.hasErrors()).toBe(false);
      expect(container.querySelector('#editor-errors-box')!.classList.contains('status-clean')).toBe(true);
    });

    it('accurately updates error line numbering when a middle line is deleted', () => {
      // Line 1: valid, Line 2: error 1, Line 3: valid, Line 4: error 2
      const initial = 'MOV AX, 1\nERR_ONE\nMOV BX, 2\nERR_TWO\nHLT';
      const editor = new Editor({
        container: container as unknown as HTMLElement,
        initialCode: initial,
        validator: (src: string) => Assembler.assemble(src).errors,
        validationDebounceMs: 0
      });

      let errors = editor.validateNow();
      expect(errors.map(e => e.line)).toEqual([2, 4]);

      // Now delete line 2 (ERR_ONE) entirely
      const updated = 'MOV AX, 1\nMOV BX, 2\nERR_TWO\nHLT';
      editor.setCode(updated);
      errors = editor.validateNow();

      // ERR_TWO is now on Line 3
      expect(errors.length).toBe(1);
      expect(errors[0].line).toBe(3);
      expect(errors[0].message).toContain('ERR_TWO');

      const errorsContent = container.querySelector('#errors-content');
      expect(errorsContent!.textContent).toContain('Satır 3 (Line 3):');
      expect(errorsContent!.textContent).not.toContain('ERR_ONE');
    });

    it('switches error states correctly when switching between erroneous and clean files via openFile', () => {
      const editor = new Editor({
        container: container as unknown as HTMLElement,
        initialCode: 'INVALID_OP_FILE_A',
        validator: (src: string) => Assembler.assemble(src).errors,
        validationDebounceMs: 0
      });

      // File A has errors
      editor.validateNow();
      expect(editor.hasErrors()).toBe(true);
      expect(container.querySelector('#editor-errors-box')!.classList.contains('has-errors')).toBe(true);

      // Switch to File B (clean)
      editor.openFile('file-b', 'MOV AX, 100\nHLT');
      editor.validateNow();
      expect(editor.hasErrors()).toBe(false);
      expect(container.querySelector('#editor-errors-box')!.classList.contains('status-clean')).toBe(true);

      // Switch back to File A
      editor.openFile('file-a', 'INVALID_OP_FILE_A');
      editor.validateNow();
      expect(editor.hasErrors()).toBe(true);
      expect(container.querySelector('#editor-errors-box')!.classList.contains('has-errors')).toBe(true);
    });

    it('empirically confirms BUG in setErrors([]): premature this.errors.clear() skips gutter and highlight cleanup', () => {
      const editor = new Editor({
        container: container as unknown as HTMLElement,
        initialCode: 'MOV AX, 1\nINVALID_OP\nHLT'
      });

      // 1. Set error on line 2
      editor.setErrors([{ line: 2, message: 'Invalid opcode' }]);
      expect(editor.hasErrors()).toBe(true);
      expect(container.querySelector('#editor-gutter')!.innerHTML).toContain('has-error');
      expect(container.querySelector('#editor-highlight')!.innerHTML).toContain('error-code-line');

      // 2. Call setErrors([])
      editor.setErrors([]);

      // 3. Empirically verify the bug:
      // In src/ui/editor.ts:807, this.errors.clear() runs before this.clearErrors().
      // In clearErrors(), const hadErrors = this.errors.size > 0 evaluates to 0 > 0 (false).
      // Therefore, this.updateGutter() and this.updateHighlighting() are never called!
      const gutterHtml = container.querySelector('#editor-gutter')!.innerHTML;
      const highlightHtml = container.querySelector('#editor-highlight')!.innerHTML;

      const hasErrorInGutter = gutterHtml.includes('has-error');
      const hasErrorInHighlight = highlightHtml.includes('error-code-line');

      // Gutter and highlight must no longer retain stale error classes
      expect(hasErrorInGutter).toBe(false);
      expect(hasErrorInHighlight).toBe(false);
    });
  });
});
