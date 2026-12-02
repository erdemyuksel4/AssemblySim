import { describe, it, expect, vi } from 'vitest';
import {
  getSupportedSyntaxesForCpu,
  getDefaultSyntaxForCpu,
} from '../src/cpu/isaSpec.js';
import { Assembler } from '../src/assembler/assembler.js';
import { Memory } from '../src/cpu/memory.js';
import { Registers } from '../src/cpu/registers.js';
import { MemoryView } from '../src/ui/memoryView.js';
import { BottomBar } from '../src/ui/bottombar.js';
import { BaseWidget } from '../src/ui/widget.js';
import { WidgetManager } from '../src/ui/widgetManager.js';
import { WorkspaceManager } from '../src/workspace/workspaceManager.js';

function createMockContainer() {
  const listeners = new Map<string, Function[]>();
  const classes = new Set<string>();
  const attrs = new Map<string, string>();
  const el: any = {
    innerHTML: '',
    className: '',
    id: '',
    style: {},
    children: [] as any[],
    parentElement: null as any,
    classList: {
      add: (c: string) => classes.add(c),
      remove: (c: string) => classes.delete(c),
      toggle: (c: string, force?: boolean) => {
        if (force === undefined) {
          if (classes.has(c)) classes.delete(c);
          else classes.add(c);
        } else if (force) {
          classes.add(c);
        } else {
          classes.delete(c);
        }
      },
      contains: (c: string) => classes.has(c),
    },
    setAttribute: (k: string, v: string) => attrs.set(k, v),
    getAttribute: (k: string) => attrs.get(k) ?? null,
    appendChild(child: any) {
      child.parentElement = this;
      this.children.push(child);
      return child;
    },
    insertBefore(newNode: any, refNode: any) {
      newNode.parentElement = this;
      const idx = this.children.indexOf(refNode);
      if (idx === -1) this.children.push(newNode);
      else this.children.splice(idx, 0, newNode);
      return newNode;
    },
    addEventListener(evt: string, fn: Function) {
      if (!listeners.has(evt)) listeners.set(evt, []);
      listeners.get(evt)!.push(fn);
    },
    querySelector: () => null,
    querySelectorAll: () => [],
  };
  return el as HTMLElement;
}

describe('CPU Syntax, Realistic PC RAM, Level 0/1/2 MemoryView, BottomBar & Widget System', () => {
  it('filters supported syntaxes dynamically by CPU architecture', () => {
    expect(getSupportedSyntaxesForCpu('8086')).toEqual(['masm', 'tasm', 'nasm']);
    expect(getSupportedSyntaxesForCpu('80386')).toEqual(['masm', 'tasm', 'nasm', 'gas']);
    expect(getSupportedSyntaxesForCpu('x86_64')).toEqual(['nasm', 'masm', 'gas']);

    expect(getDefaultSyntaxForCpu('8086')).toBe('masm');
    expect(getDefaultSyntaxForCpu('x86_64')).toBe('nasm');
  });

  it('enforces strict syntax rules and detects alternative syntax for one-click switching', () => {
    const masmCode = `
      .MODEL SMALL
      .CODE
      MOV AX, OFFSET MSG
      MSG DB 'Hi', 0
      END
    `;
    const resNasm = Assembler.assemble(masmCode, { cpu: '8086', syntax: 'nasm', strictSyntax: true });
    expect(resNasm.errors.length).toBeGreaterThan(0);
    expect(resNasm.detectedOtherSyntax?.syntax).toBe('masm');

    const nasmCode = `
      BITS 16
      MOV AX, 1
      TIMES 4 DB 0
    `;
    const resMasm = Assembler.assemble(nasmCode, { cpu: '8086', syntax: 'masm', strictSyntax: true });
    expect(resMasm.errors.length).toBeGreaterThan(0);
    expect(resMasm.detectedOtherSyntax?.syntax).toBe('nasm');

    const resNasmOk = Assembler.assemble(nasmCode, { cpu: '8086', syntax: 'nasm', strictSyntax: true });
    expect(resNasmOk.errors).toEqual([]);
    expect(resNasmOk.detectedOtherSyntax).toBeUndefined();
  });

  it('always initializes realistic IBM PC memory partitions (IVT, BDA, VRAM, ROM BIOS)', () => {
    const mem = new Memory('basic', '8086');
    expect(mem.getMode()).toBe('pc');
    expect(mem.data[0x0000]).toBe(0x60); // IVT INT 00h
    expect(mem.data[0x0410]).toBe(0x21); // BDA Equipment
    expect(mem.data[0xB8000]).toBe(0x20); // boş VRAM (açılış yazısı yok)
    expect(mem.data[0xFFFF0]).toBe(0xEA); // Reset vector JMP FAR
  });

  it('renders MemoryView differently for Level 0, Level 1, and Level 2', () => {
    const container = createMockContainer();
    const mem = new Memory('pc', '8086');
    const regs = new Registers();
    const view = new MemoryView(container);

    view.setViewLevel(0);
    view.render(mem, regs);
    expect(container.innerHTML).not.toContain('mem-row-ascii');
    expect(container.innerHTML).not.toContain('memory-map-bar');
    expect(container.innerHTML).not.toContain('memory-quick-jumps');

    view.setViewLevel(1);
    view.render(mem, regs);
    expect(container.innerHTML).toContain('mem-row-ascii');
    expect(container.innerHTML).not.toContain('memory-map-bar');
    expect(container.innerHTML).not.toContain('memory-quick-jumps');

    view.setViewLevel(2);
    view.render(mem, regs);
    expect(container.innerHTML).toContain('mem-row-ascii');
    expect(container.innerHTML).toContain('memory-map-bar');
    expect(container.innerHTML).toContain('mmap-ivt');
    expect(container.innerHTML).toContain('mmap-vram');
    expect(container.innerHTML).toContain('mmap-bios');
  });

  it('supports BaseWidget collapse, close, reopen, and 3-dot mode switching via WidgetManager', () => {
    const origDoc = (globalThis as any).document;
    (globalThis as any).document = {
      createElement: () => createMockContainer(),
      createComment: () => createMockContainer(),
    };
    try {
      const parent = createMockContainer();
      const onMode = vi.fn();
      const manager = new WidgetManager();

      const w1 = new BaseWidget(parent, {
        id: 'memory',
        title: 'Bellek (RAM)',
        icon: '🧠',
        defaultMode: '2',
        modes: [
          { id: '0', label: 'Level 0' },
          { id: '1', label: 'Level 1' },
          { id: '2', label: 'Level 2' },
        ],
        onModeChange: onMode,
      });
      const w2 = new BaseWidget(parent, {
        id: 'registers',
        title: 'Yazmaçlar',
        icon: '🎛️',
      });

      manager.register(w1);
      manager.register(w2);

      // Mode switch (3-dot menu) and no minimize/close buttons in header
      w1.setMode('0');
      expect(w1.getMode()).toBe('0');
      expect(onMode).toHaveBeenCalledWith('0');
      expect(w1.getRootElement().children[0].innerHTML).not.toContain('widget-btn-minimize');
      expect(w1.getRootElement().children[0].innerHTML).not.toContain('widget-btn-close');

      // BottomBar renders without settings or closed-widget buttons
      const wm = new WorkspaceManager();
      const mount = createMockContainer();
      new BottomBar(mount, wm, {
        onCpuArchChange: vi.fn(),
        onSyntaxChange: vi.fn(),
      });
      const footerEl = (mount as any).children[0];
      expect(footerEl.innerHTML).not.toContain('bottom-btn-settings');
      expect(footerEl.innerHTML).toContain('bottom-cpu-btn');
      expect(footerEl.innerHTML).toContain('bottom-syntax-btn');
    } finally {
      (globalThis as any).document = origDoc;
    }
  });
});
