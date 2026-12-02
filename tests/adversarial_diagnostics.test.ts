import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { Editor } from '../src/ui/editor.js';
import { Assembler } from '../src/assembler/assembler.js';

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

describe('Challenger Stress & Adversarial Suite for M1', () => {
  let container: MockElement;

  beforeEach(() => {
    container = new MockElement('div');
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  // ──────────────────────────────────────────────────────────────────────────
  // Challenge 1: setErrors([]) vs clearErrors() DOM cleanup
  // ──────────────────────────────────────────────────────────────────────────
  it('TEST-CHALLENGE-1: setErrors([]) must completely remove DOM error classes and icons', () => {
    const editor = new Editor({
      container: container as unknown as HTMLElement,
      initialCode: 'MOV AX, 1\nINVALID_OP\nHLT'
    });

    // 1. Introduce an error on line 2
    editor.setErrors([{ line: 2, message: 'Bilinmeyen komut' }]);

    const gutterBefore = container.querySelector('#editor-gutter');
    expect(gutterBefore!.innerHTML).toContain('has-error');
    expect(gutterBefore!.innerHTML).toContain('gutter-err-icon');
    expect(gutterBefore!.innerHTML).toContain('⊗');

    const highlightBefore = container.querySelector('#editor-highlight');
    expect(highlightBefore!.innerHTML).toContain('error-code-line');

    // 2. Now call setErrors([])
    editor.setErrors([]);

    // 3. Inspect DOM
    const gutterAfter = container.querySelector('#editor-gutter');
    const highlightAfter = container.querySelector('#editor-highlight');
    const errorsBoxAfter = container.querySelector('#editor-errors-box');
    const errorsContentAfter = container.querySelector('#errors-content');

    expect(errorsBoxAfter!.classList.contains('status-clean')).toBe(true);
    expect(errorsBoxAfter!.classList.contains('has-errors')).toBe(false);
    expect(errorsContentAfter!.classList.contains('status-ok')).toBe(true);

    // CRITICAL EMPIRICAL CHECK:
    // Did setErrors([]) clear the gutter and highlight DOM classes?
    const hasErrorInGutter = gutterAfter!.innerHTML.includes('has-error');
    const hasErrIconInGutter = gutterAfter!.innerHTML.includes('gutter-err-icon');
    const hasErrLineInHighlight = highlightAfter!.innerHTML.includes('error-code-line');

    expect(hasErrorInGutter).toBe(false);
    expect(hasErrIconInGutter).toBe(false);
    expect(hasErrLineInHighlight).toBe(false);
  });

  // ──────────────────────────────────────────────────────────────────────────
  // Challenge 2: Boundary line numbers (0, negative, extremely large)
  // ──────────────────────────────────────────────────────────────────────────
  it('TEST-CHALLENGE-2: Handles out-of-boundary line numbers without throwing or crashing', () => {
    const editor = new Editor({
      container: container as unknown as HTMLElement,
      initialCode: 'MOV AX, 1\nHLT'
    });

    expect(() => {
      editor.setErrors([
        { line: 0, message: 'Line zero error' },
        { line: -99, message: 'Negative line error' },
        { line: 999999, message: 'Astronomical line error' }
      ], { scrollToFirst: true });
    }).not.toThrow();

    expect(editor.hasErrors()).toBe(true);
    expect(editor.getErrors().length).toBe(3);

    // Error box should display all three errors
    const content = container.querySelector('#errors-content');
    expect(content!.textContent).toContain('0');
    expect(content!.textContent).toContain('-99');
    expect(content!.textContent).toContain('999999');

    // clearErrors should restore cleanly
    expect(() => editor.clearErrors()).not.toThrow();
    expect(editor.hasErrors()).toBe(false);
  });

  // ──────────────────────────────────────────────────────────────────────────
  // Challenge 3: Zero-character input and comments-only input
  // ──────────────────────────────────────────────────────────────────────────
  it('TEST-CHALLENGE-3: Zero-character input and comments-only input', () => {
    const editor = new Editor({
      container: container as unknown as HTMLElement,
      initialCode: '',
      validator: (code: string) => Assembler.assemble(code).errors,
      validationDebounceMs: 0
    });

    // 1. Zero-character
    const errsEmpty = editor.validateNow();
    expect(errsEmpty).toEqual([]);
    expect(editor.hasErrors()).toBe(false);
    expect(container.querySelector('#editor-errors-box')!.classList.contains('status-clean')).toBe(true);

    // 2. Comments only
    editor.setCode('; Just a comment line\n; Another comment line');
    const errsComment = editor.validateNow();
    expect(errsComment).toEqual([]);
    expect(editor.hasErrors()).toBe(false);

    // 3. Blank lines with whitespace
    editor.setCode('   \n\t\n   ');
    const errsBlank = editor.validateNow();
    expect(errsBlank).toEqual([]);
    expect(editor.hasErrors()).toBe(false);
  });

  // ──────────────────────────────────────────────────────────────────────────
  // Challenge 4: Ambiguous syntax, illegal addressing modes, operand count errors
  // ──────────────────────────────────────────────────────────────────────────
  it('TEST-CHALLENGE-4: Ambiguous syntax, illegal addressing modes, and operand counts', () => {
    const editor = new Editor({
      container: container as unknown as HTMLElement,
      initialCode: 'start MOV AX, 1', // Label without colon
      validator: (code: string) => Assembler.assemble(code).errors,
      validationDebounceMs: 0
    });

    const errs = editor.validateNow();
    // Assembler should flag 'start' as unknown command or syntax error
    expect(errs.length).toBeGreaterThan(0);
    expect(errs[0].line).toBe(1);
    expect(editor.hasErrors()).toBe(true);

    // Illegal 8086 addressing mode: [AX] is not allowed as memory pointer
    editor.setCode('MOV [AX], 1');
    const errsIllegalMode = editor.validateNow();
    expect(errsIllegalMode.length).toBeGreaterThan(0);
    expect(errsIllegalMode[0].line).toBe(1);
    expect(errsIllegalMode[0].message).toMatch(/8086 mimarisinde|adresleme/i);

    // Illegal memory-to-memory move
    editor.setCode('MOV BYTE PTR [BX], BYTE PTR [SI]');
    const errsMemToMem = editor.validateNow();
    expect(errsMemToMem.length).toBeGreaterThan(0);

    // Missing operand
    editor.setCode('ADD AX');
    const errsMissingOp = editor.validateNow();
    expect(errsMissingOp.length).toBeGreaterThan(0);

    // Too many operands
    editor.setCode('MOV AX, BX, CX');
    const errsTooMany = editor.validateNow();
    expect(errsTooMany.length).toBeGreaterThan(0);

    // Complex memory operand syntax (valid)
    editor.setCode('MOV AX, [BX+SI+4]');
    const errsValidComplex = editor.validateNow();
    expect(errsValidComplex.length).toBe(0);
    expect(editor.hasErrors()).toBe(false);
  });

  // ──────────────────────────────────────────────────────────────────────────
  // Challenge 5: Validator throwing unhandled exception
  // ──────────────────────────────────────────────────────────────────────────
  it('TEST-CHALLENGE-5: Validator throwing exception is caught and shown as fallback error', () => {
    const editor = new Editor({
      container: container as unknown as HTMLElement,
      initialCode: 'MOV AX, 1',
      validator: () => {
        throw new Error('Fatal Assembler Core Crash');
      },
      validationDebounceMs: 0
    });

    expect(() => {
      const errs = editor.validateNow();
      expect(errs.length).toBe(1);
      expect(errs[0].line).toBe(1);
      expect(errs[0].message).toContain('Fatal Assembler Core Crash');
    }).not.toThrow();

    expect(editor.hasErrors()).toBe(true);
    expect(container.querySelector('#errors-content')!.textContent).toContain('Fatal Assembler Core Crash');
  });

  // ──────────────────────────────────────────────────────────────────────────
  // Challenge 6: Rapid code mutations and debounce timer stability
  // ──────────────────────────────────────────────────────────────────────────
  it('TEST-CHALLENGE-6: 100 rapid mutations do not leak timers or produce unhandled rejections', () => {
    vi.useFakeTimers();

    let calls = 0;
    const editor = new Editor({
      container: container as unknown as HTMLElement,
      initialCode: 'MOV AX, 0',
      validator: (code) => {
        calls++;
        return Assembler.assemble(code).errors;
      },
      validationDebounceMs: 120
    });

    const textarea = container.querySelector('#editor-textarea') as unknown as MockElement;

    // Simulate 100 rapid keystrokes within 50ms total
    for (let i = 1; i <= 100; i++) {
      textarea.value = `MOV AX, ${i}\n${i % 2 === 0 ? 'INVALID_OP' : 'HLT'}`;
      textarea.dispatchEvent({ type: 'input', inputType: 'insertText', data: `${i}` });
      vi.advanceTimersByTime(1);
    }

    // Still within debounce window, validator shouldn't have run 100 times
    expect(calls).toBe(0);

    // Advance past debounce window (120ms)
    vi.advanceTimersByTime(130);

    // Exactly 1 validation execution should occur for the latest state
    expect(calls).toBe(1);
    // 100 is even, so INVALID_OP was in code -> error must be shown
    expect(editor.hasErrors()).toBe(true);
    expect(editor.getErrors()[0].message).toContain('INVALID_OP');

    // Destroy should cancel any pending timers
    editor.destroy();
  });

  // ──────────────────────────────────────────────────────────────────────────
  // Challenge 7: Code folding with error line inside fold
  // ──────────────────────────────────────────────────────────────────────────
  it('TEST-CHALLENGE-7: Error inside folded region auto-unfolds when scrollToLine is invoked', () => {
    const code = [
      'myproc PROC',
      '  MOV AX, 1',
      '  MOV BX, 2',
      '  BAD_CMD CX', // Line 4
      'myproc ENDP',
      'HLT'
    ].join('\n');

    const editor = new Editor({
      container: container as unknown as HTMLElement,
      initialCode: code,
      validator: (c) => Assembler.assemble(c).errors
    });

    // Fold visible line 0 (myproc PROC)
    editor.toggleFoldAtVisibleLine(0);

    // Validate with scrollToFirst
    const errs = editor.validateNow(true);
    expect(errs.length).toBe(1);
    expect(errs[0].line).toBe(4);

    // Offending line 4 should be unfolded and visible in full code
    expect(editor.getCode()).toContain('BAD_CMD CX');
    const gutter = container.querySelector('#editor-gutter');
    expect(gutter!.innerHTML).toContain('has-error');
  });

  // ──────────────────────────────────────────────────────────────────────────
  // Challenge 8: Multiple errors on the same line
  // ──────────────────────────────────────────────────────────────────────────
  it('TEST-CHALLENGE-8: setErrors handles multiple error entries on the same line', () => {
    const editor = new Editor({
      container: container as unknown as HTMLElement,
      initialCode: 'MOV AX, 1\nFOO BAR BAZ\nHLT'
    });

    editor.setErrors([
      { line: 2, message: 'First error on line 2' },
      { line: 2, message: 'Second error on line 2' }
    ]);

    expect(editor.hasErrors()).toBe(true);
    const content = container.querySelector('#errors-content');
    // Content box must list both error details
    expect(content!.textContent).toContain('First error on line 2');
    expect(content!.textContent).toContain('Second error on line 2');
  });

  // ──────────────────────────────────────────────────────────────────────────
  // Challenge 9: File switching via openFile preserves clean state or validates
  // ──────────────────────────────────────────────────────────────────────────
  it('TEST-CHALLENGE-9: Switching files updates editor and runs validation for target file', () => {
    vi.useFakeTimers();

    const editor = new Editor({
      container: container as unknown as HTMLElement,
      initialCode: 'MOV AX, 1',
      validator: (c) => Assembler.assemble(c).errors,
      validationDebounceMs: 50
    });

    // File 1 is valid
    editor.validateNow();
    expect(editor.hasErrors()).toBe(false);

    // Switch to File 2 with syntax errors
    editor.openFile('file2', 'INVALID_OP AX');
    vi.advanceTimersByTime(60);

    expect(editor.hasErrors()).toBe(true);
    expect(editor.getErrors()[0].message).toContain('INVALID_OP');

    // Switch back to File 1 (clean)
    editor.openFile('file1', 'MOV AX, 1\nHLT');
    vi.advanceTimersByTime(60);

    expect(editor.hasErrors()).toBe(false);
    expect(container.querySelector('#editor-errors-box')!.classList.contains('status-clean')).toBe(true);
  });
});
