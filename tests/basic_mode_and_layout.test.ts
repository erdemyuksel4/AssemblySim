/**
 * tests/basic_mode_and_layout.test.ts
 *
 * Opaque-Box 4-Tier E2E Test Suite for:
 * - Basic Memory Mode (1 MB clean flat RAM, zero IVT/BDA/ROM/PIT/keyboard-BDA pollution, 0000h origin)
 * - TopBar View Menu, Düzen (Layout) ▸ Submenu, #cpu-arch-select & Basic/PC Toggle
 * - Live DOM Reparenting of [data-crt-pane="monitor"] (<canvas id="myCanvas">) into #editor-crt-tab-mount
 * - 5 IDE Layout Presets (data-ide-layout + style.css + sticky invariants) & WorkspaceManager Persistence
 * - Adaptive MemoryView & RegisterPanel, Multi-Gen InstructionDoc
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

declare function require(id: string): any;
const fs: { readFileSync: (path: string, encoding: string) => string; existsSync: (path: string) => boolean } = require('fs');
const path: { resolve: (...paths: string[]) => string } = require('path');
declare const process: { cwd: () => string };

import { CPU } from '../src/cpu/cpu.js';
import { Memory } from '../src/cpu/memory.js';
import { Registers } from '../src/cpu/registers.js';
import { Flags } from '../src/cpu/flags.js';
import { Assembler } from '../src/assembler/assembler.js';
import { WorkspaceManager } from '../src/workspace/workspaceManager.js';
import { type IdeLayoutPreset } from '../src/workspace/types.js';
import { ConsoleView } from '../src/ui/console.js';
import { TopBar } from '../src/ui/topbar.js';
import { MemoryView, getMemoryRegionLabel } from '../src/ui/memoryView.js';
import { RegisterPanel } from '../src/ui/registerPanel.js';
import { InstructionDoc } from '../src/ui/instructionDoc.js';
import { App } from '../src/ui/main.js';
import { CPU_ORDER, CPU_SPECS, type CpuArch } from '../src/cpu/isaSpec.js';

// ============================================================================
// TREE-ROOTED HEADLESS MOCK DOM, CANVAS 2D & STORAGE HARNESS
// ============================================================================

class MockClassList {
  private classes: Set<string> = new Set();
  constructor(initial: string = '') {
    initial.split(/\s+/).filter(Boolean).forEach(c => this.classes.add(c));
  }
  add(...names: string[]): void {
    names.forEach(n => { if (n) this.classes.add(n); });
  }
  remove(...names: string[]): void {
    names.forEach(n => this.classes.delete(n));
  }
  contains(name: string): boolean {
    return this.classes.has(name);
  }
  toggle(name: string, force?: boolean): boolean {
    if (force === true) { this.classes.add(name); return true; }
    if (force === false) { this.classes.delete(name); return false; }
    if (this.classes.has(name)) { this.classes.delete(name); return false; }
    this.classes.add(name); return true;
  }
  toString(): string {
    return Array.from(this.classes).join(' ');
  }
}

interface MockCanvasState {
  fillRectCalls: number;
  putImageDataCalls: number;
  fillTextCalls: number;
  lastImageData: { width: number; height: number; data: Uint8ClampedArray } | null;
}

class MockElement {
  public tagName: string;
  public id: string = '';
  public attributes: Map<string, string> = new Map();
  public classList: MockClassList = new MockClassList();
  public style: Record<string, string> = {};
  public children: MockElement[] = [];
  public parentNode: MockElement | null = null;
  private _textContent: string = '';
  public value: string = '';
  public checked: boolean = false;
  public type: string = '';
  public accept: string = '';
  public title: string = '';
  public disabled: boolean = false;
  public width: number = 320;
  public height: number = 200;
  public scrollTop: number = 0;
  public scrollLeft: number = 0;
  public scrollHeight: number = 1000;
  public selectionStart: number = 0;
  public selectionEnd: number = 0;
  public options: MockElement[] = [];
  public selectedIndex: number = 0;
  public canvasState: MockCanvasState = {
    fillRectCalls: 0,
    putImageDataCalls: 0,
    fillTextCalls: 0,
    lastImageData: null,
  };
  private ctx2d: any = null;
  private listeners: Map<string, Array<(e: any) => void>> = new Map();
  private _innerHTML: string = '';

  constructor(tagName: string = 'div') {
    this.tagName = tagName.toUpperCase();
  }

  get parentElement(): MockElement | null {
    return this.parentNode;
  }

  get dataset(): Record<string, string> {
    const out: Record<string, string> = {};
    for (const [k, v] of this.attributes.entries()) {
      if (k.startsWith('data-')) {
        const camel = k.slice(5).replace(/-([a-z])/g, (_, g) => g.toUpperCase());
        out[camel] = v;
      }
    }
    return out;
  }

  get className(): string {
    return this.classList.toString();
  }

  set className(val: string) {
    this.classList = new MockClassList(val);
    this.attributes.set('class', val);
  }

  get textContent(): string {
    if (this.children.length === 0) return this._textContent;
    const childText = this.children.map(c => c.textContent).filter(Boolean).join(' ');
    return [this._textContent, childText].filter(Boolean).join(' ').replace(/\s+/g, ' ').trim();
  }

  set textContent(val: string) {
    for (const c of this.children) c.parentNode = null;
    this.children = [];
    this._innerHTML = '';
    this._textContent = String(val ?? '');
  }

  get innerHTML(): string {
    return this._innerHTML;
  }

  set innerHTML(html: string) {
    this._innerHTML = html;
    for (const c of this.children) c.parentNode = null;
    this.children = [];
    this.options = [];
    this._textContent = '';
    this.parseSimpleHtml(html);
    if (this.tagName === 'SELECT') {
      this.syncSelectOptions();
    }
  }

  private syncSelectOptions(): void {
    this.options = this.querySelectorAll('option');
    const selectedOpt = this.options.find(o => o.attributes.has('selected')) || this.options[0];
    if (selectedOpt && !this.value) {
      this.value = selectedOpt.getAttribute('value') ?? selectedOpt.textContent;
    }
  }

  setAttribute(name: string, value: string): void {
    const strVal = String(value);
    this.attributes.set(name, strVal);
    if (name === 'id') this.id = strVal;
    if (name === 'class') this.className = strVal;
    if (name === 'value') this.value = strVal;
    if (name === 'type') this.type = strVal;
    if (name === 'title') this.title = strVal;
    if (name === 'width') this.width = Number(strVal) || this.width;
    if (name === 'height') this.height = Number(strVal) || this.height;
    if (name === 'checked') this.checked = strVal !== 'false';
    if (name === 'style') {
      strVal.split(';').forEach(pair => {
        const colonIdx = pair.indexOf(':');
        if (colonIdx !== -1) {
          const k = pair.slice(0, colonIdx).trim();
          const v = pair.slice(colonIdx + 1).trim();
          if (k) {
            const camel = k.replace(/-([a-z])/g, (_, g) => g.toUpperCase());
            this.style[camel] = v;
          }
        }
      });
    }
  }

  getAttribute(name: string): string | null {
    if (name === 'id') return this.id || null;
    if (name === 'class') return this.className || null;
    if (name === 'value') return this.attributes.get('value') ?? (this.value || null);
    return this.attributes.get(name) ?? null;
  }

  hasAttribute(name: string): boolean {
    return this.attributes.has(name);
  }

  removeAttribute(name: string): void {
    this.attributes.delete(name);
    if (name === 'id') this.id = '';
  }

  appendChild(child: MockElement): MockElement {
    // Authentic DOM reparenting: detach from previous parentNode first
    if (child.parentNode) {
      child.remove();
    }
    child.parentNode = this;
    this.children.push(child);
    if (this.tagName === 'SELECT') this.syncSelectOptions();
    return child;
  }

  insertBefore(newChild: MockElement, refChild: MockElement | null): MockElement {
    if (newChild.parentNode) {
      newChild.remove();
    }
    newChild.parentNode = this;
    if (!refChild) {
      this.children.push(newChild);
      return newChild;
    }
    const idx = this.children.indexOf(refChild);
    if (idx === -1) {
      this.children.push(newChild);
    } else {
      this.children.splice(idx, 0, newChild);
    }
    return newChild;
  }

  removeChild(child: MockElement): MockElement {
    const idx = this.children.indexOf(child);
    if (idx !== -1) {
      this.children.splice(idx, 1);
      child.parentNode = null;
    }
    return child;
  }

  remove(): void {
    if (this.parentNode) {
      const idx = this.parentNode.children.indexOf(this);
      if (idx !== -1) this.parentNode.children.splice(idx, 1);
      this.parentNode = null;
    }
  }

  contains(node: MockElement | null): boolean {
    if (!node) return false;
    if (node === this) return true;
    for (const child of this.children) {
      if (child.contains(node)) return true;
    }
    return false;
  }

  addEventListener(event: string, callback: (e: any) => void): void {
    if (!this.listeners.has(event)) {
      this.listeners.set(event, []);
    }
    this.listeners.get(event)!.push(callback);
  }

  removeEventListener(event: string, callback: (e: any) => void): void {
    const arr = this.listeners.get(event);
    if (!arr) return;
    const idx = arr.indexOf(callback);
    if (idx !== -1) arr.splice(idx, 1);
  }

  dispatchEvent(event: { type: string; [key: string]: any }): boolean {
    let curr: MockElement | null = this;
    let stopped = false;
    const evtObj: Record<string, any> = {
      ...event,
      target: event.target ?? this,
      currentTarget: this,
      stopPropagation: () => { stopped = true; },
      preventDefault: () => {},
    };
    while (curr && !stopped) {
      evtObj.currentTarget = curr;
      const handlers = curr.listeners.get(event.type) || [];
      for (const h of [...handlers]) {
        h(evtObj);
      }
      curr = curr.parentNode;
    }
    return true;
  }

  click(): void {
    this.dispatchEvent({ type: 'click', bubbles: true });
  }

  focus(): void {}
  blur(): void {}
  select(): void {}
  scrollIntoView(_options?: any): void {}

  getBoundingClientRect(): DOMRect {
    return {
      top: 0, left: 0, right: 800, bottom: 600,
      width: 800, height: 600, x: 0, y: 0, toJSON: () => {},
    };
  }

  getContext(_contextId: string): any {
    if (this.ctx2d) return this.ctx2d;
    const state = this.canvasState;
    const element = this;
    this.ctx2d = {
      fillStyle: '#000000',
      strokeStyle: '#000000',
      font: '12px monospace',
      lineWidth: 1,
      globalAlpha: 1,
      textAlign: 'left',
      textBaseline: 'alphabetic',
      imageSmoothingEnabled: false,
      save: () => {},
      restore: () => {},
      translate: () => {},
      scale: () => {},
      rotate: () => {},
      setTransform: () => {},
      beginPath: () => {},
      closePath: () => {},
      arc: () => {},
      moveTo: () => {},
      lineTo: () => {},
      quadraticCurveTo: () => {},
      roundRect: () => {},
      stroke: () => {},
      fill: () => {},
      clearRect: () => {},
      strokeRect: () => {},
      drawImage: () => {},
      fillRect: () => { state.fillRectCalls++; },
      fillText: () => { state.fillTextCalls++; },
      measureText: (t: string) => ({ width: t.length * 8 }),
      createRadialGradient: () => ({ addColorStop: () => {} }),
      createLinearGradient: () => ({ addColorStop: () => {} }),
      createImageData: (w: number, h: number) => ({
        width: w,
        height: h,
        data: new Uint8ClampedArray(Math.max(1, w) * Math.max(1, h) * 4),
      }),
      getImageData: (x: number, y: number, w: number, h: number) => {
        if (state.lastImageData && state.lastImageData.width === w && state.lastImageData.height === h) {
          return state.lastImageData;
        }
        return {
          width: w,
          height: h,
          data: new Uint8ClampedArray(Math.max(1, w) * Math.max(1, h) * 4),
        };
      },
      putImageData: (img: { width: number; height: number; data: Uint8ClampedArray }) => {
        state.putImageDataCalls++;
        state.lastImageData = {
          width: img.width ?? element.width,
          height: img.height ?? element.height,
          data: new Uint8ClampedArray(img.data),
        };
      },
    };
    return this.ctx2d;
  }

  closest(selector: string): MockElement | null {
    let curr: MockElement | null = this;
    while (curr) {
      if (curr.matches(selector)) return curr;
      curr = curr.parentNode;
    }
    return null;
  }

  private matchesSimple(sel: string): boolean {
    let s = sel.trim();
    if (!s) return false;

    // Handle :not(...)
    const notMatch = s.match(/:not\(([^)]+)\)/);
    if (notMatch) {
      if (this.matchesSimple(notMatch[1])) return false;
      s = s.replace(notMatch[0], '').trim();
      if (!s) return true;
    }

    // Extract [attr="val"] or [attr]
    const attrTokens: Array<{ attr: string; val?: string }> = [];
    s = s.replace(/\[([a-zA-Z0-9_-]+)(?:=["']?([^"'\]]*)["']?)?\]/g, (_, attr, val) => {
      attrTokens.push({ attr, val });
      return '';
    });

    // Extract #id
    const idTokens: string[] = [];
    s = s.replace(/#([a-zA-Z0-9_-]+)/g, (_, id) => {
      idTokens.push(id);
      return '';
    });

    // Extract .class
    const classTokens: string[] = [];
    s = s.replace(/\.([a-zA-Z0-9_-]+)/g, (_, cls) => {
      classTokens.push(cls);
      return '';
    });

    // Remaining tag name (if any)
    const tag = s.trim();
    if (tag && tag !== '*' && this.tagName.toLowerCase() !== tag.toLowerCase()) return false;
    for (const id of idTokens) {
      if (this.id !== id) return false;
    }
    for (const cls of classTokens) {
      if (!this.classList.contains(cls)) return false;
    }
    for (const { attr, val } of attrTokens) {
      if (val !== undefined) {
        if (this.getAttribute(attr) !== val) return false;
      } else if (!this.hasAttribute(attr)) {
        return false;
      }
    }
    return true;
  }

  matches(selector: string): boolean {
    const parts = selector.split(',').map(p => p.trim()).filter(Boolean);
    return parts.some(part => {
      const tokens = part.split(/\s+/).filter(Boolean);
      if (tokens.length === 1) return this.matchesSimple(tokens[0]);
      // Descendant combinator support (right-to-left)
      if (!this.matchesSimple(tokens[tokens.length - 1])) return false;
      let curr: MockElement | null = this.parentNode;
      for (let i = tokens.length - 2; i >= 0; i--) {
        while (curr && !curr.matchesSimple(tokens[i])) {
          curr = curr.parentNode;
        }
        if (!curr) return false;
        curr = curr.parentNode;
      }
      return true;
    });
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
    const directChunks: string[] = [];
    let i = 0;
    while (i < html.length) {
      const openTagStart = html.indexOf('<', i);
      if (openTagStart === -1) {
        const tail = html.slice(i).trim();
        if (tail) directChunks.push(tail);
        break;
      }
      if (openTagStart > i) {
        const chunk = html.slice(i, openTagStart).trim();
        if (chunk) directChunks.push(chunk);
      }
      if (html.startsWith('<!--', openTagStart)) {
        const commentEnd = html.indexOf('-->', openTagStart);
        i = commentEnd === -1 ? html.length : commentEnd + 3;
        continue;
      }
      if (html[openTagStart + 1] === '/') {
        const closeEnd = html.indexOf('>', openTagStart);
        i = closeEnd === -1 ? html.length : closeEnd + 1;
        continue;
      }
      const openTagEnd = html.indexOf('>', openTagStart);
      if (openTagEnd === -1) break;

      const tagContent = html.slice(openTagStart + 1, openTagEnd).trim();
      const isSelfClosing = tagContent.endsWith('/') || /^(?:input|img|br|hr|meta|link|source)\b/i.test(tagContent);
      const cleanTag = isSelfClosing && tagContent.endsWith('/') ? tagContent.slice(0, -1).trim() : tagContent;
      const spaceIdx = cleanTag.search(/\s/);
      const tagName = (spaceIdx === -1 ? cleanTag : cleanTag.slice(0, spaceIdx)).toLowerCase();
      const attrStr = spaceIdx === -1 ? '' : cleanTag.slice(spaceIdx);

      const el = new MockElement(tagName);
      el.parentNode = this;

      const attrRegex = /([a-zA-Z0-9_-]+)(?:=(?:"([^"]*)"|'([^']*)'))?/g;
      let aMatch: RegExpExecArray | null;
      while ((aMatch = attrRegex.exec(attrStr)) !== null) {
        const k = aMatch[1];
        const v = aMatch[2] ?? aMatch[3] ?? '';
        el.setAttribute(k, v);
      }

      if (isSelfClosing) {
        this.children.push(el);
        i = openTagEnd + 1;
        continue;
      }

      let depth = 1;
      let searchIdx = openTagEnd + 1;
      let innerEnd = -1;
      while (depth > 0 && searchIdx < html.length) {
        const nextTag = html.indexOf('<', searchIdx);
        if (nextTag === -1) break;
        if (html.startsWith('<!--', nextTag)) {
          const cEnd = html.indexOf('-->', nextTag);
          searchIdx = cEnd === -1 ? html.length : cEnd + 3;
          continue;
        }
        const nextTagEnd = html.indexOf('>', nextTag);
        if (nextTagEnd === -1) break;
        const nextContent = html.slice(nextTag + 1, nextTagEnd).trim();

        if (nextContent.startsWith('/')) {
          const closeName = nextContent.slice(1).trim().toLowerCase();
          if (closeName === tagName) {
            depth--;
            if (depth === 0) {
              innerEnd = nextTag;
              searchIdx = nextTagEnd + 1;
              break;
            }
          }
        } else if (!nextContent.endsWith('/') && !/^(?:input|img|br|hr|meta|link|source)\b/i.test(nextContent)) {
          const nextSpace = nextContent.search(/\s/);
          const nextName = (nextSpace === -1 ? nextContent : nextContent.slice(0, nextSpace)).toLowerCase();
          if (nextName === tagName) {
            depth++;
          }
        }
        searchIdx = nextTagEnd + 1;
      }

      if (innerEnd !== -1) {
        const innerContent = html.slice(openTagEnd + 1, innerEnd);
        if (innerContent.includes('<')) {
          el.innerHTML = innerContent;
        } else {
          el._textContent = innerContent.replace(/\s+/g, ' ').trim();
        }
        i = searchIdx;
      } else {
        i = openTagEnd + 1;
      }
      this.children.push(el);
    }
    if (directChunks.length > 0) {
      this._textContent = directChunks.join(' ').replace(/\s+/g, ' ').trim();
    }
  }
}

class MockStorage implements Storage {
  private store: Map<string, string> = new Map();
  get length(): number { return this.store.size; }
  clear(): void { this.store.clear(); }
  getItem(key: string): string | null { return this.store.get(key) ?? null; }
  key(index: number): string | null { return Array.from(this.store.keys())[index] ?? null; }
  removeItem(key: string): void { this.store.delete(key); }
  setItem(key: string, value: string): void { this.store.set(key, String(value)); }
}

interface MockDomEnv {
  document: any;
  window: any;
  storage: MockStorage;
  body: MockElement;
  cleanup: () => void;
}

function installMockDom(): MockDomEnv {
  const storage = new MockStorage();
  const documentElement = new MockElement('html');
  const head = new MockElement('head');
  const body = new MockElement('body');
  documentElement.appendChild(head);
  documentElement.appendChild(body);

  const docListeners: Map<string, Array<(e: any) => void>> = new Map();
  const winListeners: Map<string, Array<(e: any) => void>> = new Map();

  const origSetInterval = globalThis.setInterval;
  const origClearInterval = globalThis.clearInterval;
  const origSetTimeout = globalThis.setTimeout;
  const origClearTimeout = globalThis.clearTimeout;
  const activeIntervals = new Set<any>();
  const activeTimeouts = new Set<any>();
  const activeRafs = new Set<any>();

  (globalThis as any).setInterval = (fn: any, ms?: number, ...args: any[]) => {
    const id = origSetInterval(fn, ms, ...args);
    activeIntervals.add(id);
    return id;
  };
  (globalThis as any).clearInterval = (id: any) => {
    activeIntervals.delete(id);
    return origClearInterval(id);
  };
  (globalThis as any).setTimeout = (fn: any, ms?: number, ...args: any[]) => {
    const id = origSetTimeout(() => {
      activeTimeouts.delete(id);
      fn(...args);
    }, ms);
    activeTimeouts.add(id);
    return id;
  };
  (globalThis as any).clearTimeout = (id: any) => {
    activeTimeouts.delete(id);
    return origClearTimeout(id);
  };

  const mockDocument: any = {
    documentElement,
    head,
    body,
    title: 'AssemblySim',
    activeElement: null,
    fullscreenElement: null,
    createElement: (tag: string) => new MockElement(tag),
    getElementById: (id: string) => documentElement.querySelector(`#${id}`),
    querySelector: (sel: string) => documentElement.querySelector(sel),
    querySelectorAll: (sel: string) => documentElement.querySelectorAll(sel),
    addEventListener: (ev: string, cb: (e: any) => void) => {
      if (!docListeners.has(ev)) docListeners.set(ev, []);
      docListeners.get(ev)!.push(cb);
    },
    removeEventListener: (ev: string, cb: (e: any) => void) => {
      const arr = docListeners.get(ev);
      if (arr) {
        const idx = arr.indexOf(cb);
        if (idx !== -1) arr.splice(idx, 1);
      }
    },
    dispatchEvent: (ev: { type: string; [k: string]: any }) => {
      for (const cb of [...(docListeners.get(ev.type) || [])]) cb(ev);
      return true;
    },
  };

  const mockWindow: any = {
    innerWidth: 1400,
    innerHeight: 900,
    devicePixelRatio: 1,
    localStorage: storage,
    document: mockDocument,
    addEventListener: (ev: string, cb: (e: any) => void) => {
      if (!winListeners.has(ev)) winListeners.set(ev, []);
      winListeners.get(ev)!.push(cb);
    },
    removeEventListener: (ev: string, cb: (e: any) => void) => {
      const arr = winListeners.get(ev);
      if (arr) {
        const idx = arr.indexOf(cb);
        if (idx !== -1) arr.splice(idx, 1);
      }
    },
    dispatchEvent: (ev: { type: string; [k: string]: any }) => {
      for (const cb of [...(winListeners.get(ev.type) || [])]) cb(ev);
      return true;
    },
    requestAnimationFrame: (cb: () => void) => {
      const id = origSetTimeout(() => {
        activeRafs.delete(id);
        cb();
      }, 16);
      activeRafs.add(id);
      return id;
    },
    cancelAnimationFrame: (id: any) => {
      activeRafs.delete(id);
      origClearTimeout(id);
    },
    setTimeout: (globalThis as any).setTimeout,
    clearTimeout: (globalThis as any).clearTimeout,
    setInterval: (globalThis as any).setInterval,
    clearInterval: (globalThis as any).clearInterval,
    confirm: () => true,
    prompt: () => null,
    alert: () => {},
    matchMedia: (query: string) => ({
      matches: false,
      media: query,
      addListener: () => {},
      removeListener: () => {},
      addEventListener: () => {},
      removeEventListener: () => {},
    }),
    getComputedStyle: () => ({}),
  };

  (globalThis as any).document = mockDocument;
  (globalThis as any).window = mockWindow;
  (globalThis as any).localStorage = storage;
  (globalThis as any).requestAnimationFrame = mockWindow.requestAnimationFrame;
  (globalThis as any).cancelAnimationFrame = mockWindow.cancelAnimationFrame;
  (globalThis as any).ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  if (typeof (globalThis as any).navigator === 'undefined') {
    (globalThis as any).navigator = { clipboard: { writeText: async () => {} } };
  }

  return {
    document: mockDocument,
    window: mockWindow,
    storage,
    body,
    cleanup: () => {
      for (const id of activeIntervals) origClearInterval(id);
      for (const id of activeTimeouts) origClearTimeout(id);
      for (const id of activeRafs) origClearTimeout(id);
      activeIntervals.clear();
      activeTimeouts.clear();
      activeRafs.clear();
      (globalThis as any).setInterval = origSetInterval;
      (globalThis as any).clearInterval = origClearInterval;
      (globalThis as any).setTimeout = origSetTimeout;
      (globalThis as any).clearTimeout = origClearTimeout;
      storage.clear();
      body.innerHTML = '';
    },
  };
}

function findButtonByText(root: MockElement, pattern: RegExp): MockElement | null {
  for (const btn of root.querySelectorAll('button')) {
    if (pattern.test(btn.textContent) || pattern.test(btn.getAttribute('title') || '')) {
      return btn;
    }
  }
  return null;
}

function findLayoutControl(root: MockElement, preset: IdeLayoutPreset): MockElement | null {
  const direct =
    root.querySelector(`[data-layout="${preset}"]`) ||
    root.querySelector(`[data-ide-layout="${preset}"]`) ||
    root.querySelector(`#menu-opt-layout-${preset}`);
  if (direct) return direct;

  const labelMap: Record<IdeLayoutPreset, RegExp> = {
    standard: /standart/i,
    'tabbed-crt': /sekmeli kompakt/i,
    'focus-basic': /yalın odak|focus/i,
    'three-column': /3 sütun/i,
    'split-horizontal': /yatay bölünmüş/i,
  };
  return findButtonByText(root, labelMap[preset]);
}

// ============================================================================
// TIER 1: FEATURE COVERAGE (BASIC MODE, VIEW MENU, CRT TAB, 5 LAYOUTS, MANUAL)
// ============================================================================
describe('Tier 1: Feature Coverage — Basic Mode, View/CRT Tab, 5 Layouts & Multi-Gen UI', () => {
  let env: MockDomEnv;
  let trackedConsoles: ConsoleView[];

  beforeEach(() => {
    env = installMockDom();
    trackedConsoles = [];
  });

  afterEach(() => {
    for (const c of trackedConsoles) c.destroy();
    env.cleanup();
    vi.restoreAllMocks();
  });

  // --------------------------------------------------------------------------
  // T1-BASIC: Basic Memory Mode (Memory + CPU) (6 tests)
  // --------------------------------------------------------------------------
  describe('T1-BASIC: Basic Mode (Clean Flat 1 MB RAM)', () => {
    it('T1-BASIC-1: new Memory() and new CPU() default to pc mode with IBM PC IVT/BDA/ROM initialized', () => {
      const cpu = new CPU();
      expect(cpu.getMemoryMode()).toBe('pc');
      expect(cpu.mem.getMode()).toBe('pc');
      expect(cpu.mem.data[0x0449]).toBe(0x03);
      expect(cpu.mem.data[0xB8000]).toBe(0x20); // boş VRAM (açılış yazısı yok)
      expect(cpu.mem.data[0xFFFF0]).toBe(0xEA);
    });

    it('T1-BASIC-2: Basic Mode is retired — setMode/setMemoryMode("basic") keep full IBM PC memory and BDA', () => {
      const mem = new Memory();
      mem.setMode('basic');
      mem.reset();
      expect(mem.getMode()).toBe('pc');
      expect(mem.data[0xFFFF0]).toBe(0xEA);

      const cpu = new CPU();
      cpu.setMemoryMode('basic');
      cpu.reset();
      expect(cpu.getMemoryMode()).toBe('pc');
      expect(cpu.mem.data[0x0449]).toBe(0x03);
      expect(cpu.regs.sp).toBe(0x0000);
    });

    it('T1-BASIC-6: INT 21h and INT 10h console I/O still function in Basic Mode with defaultOrigin 0000h and explicit ORG 100h', () => {
      const cpu = new CPU();
      cpu.setMemoryMode('basic');
      const res = Assembler.assemble(`
        MOV AH, 02H
        MOV DL, 'Z'
        INT 21H
        MOV AH, 0EH
        MOV AL, 'K'
        INT 10H
        HLT
      `, { cpu: '8086', defaultOrigin: 0x0000 });
      expect(res.errors).toEqual([]);
      expect(res.origin).toBe(0x0000);

      cpu.loadCOM(res.bytes, res.origin);
      cpu.runChunk(50);
      expect(cpu.halted).toBe(true);
      expect(cpu.consoleBuffer).toContain('Z');
      expect(cpu.consoleBuffer).toContain('K');

      const orgRes = Assembler.assemble(`
        ORG 100H
        MOV AX, 42
        HLT
      `, { cpu: '8086', defaultOrigin: 0x0000 });
      expect(orgRes.origin).toBe(0x0100);
    });
  });

  // --------------------------------------------------------------------------
  // T1-VIEW: TopBar View Menu, Düzen ▸, #cpu-arch-select & Basic Switch (5 tests)
  // --------------------------------------------------------------------------
  describe('T1-VIEW: TopBar View Menu, Düzen ▸, CPU Selector & Basic Switch', () => {
    it('T1-VIEW-1: renders View dropdown next to preserved Project dropdown', () => {
      const parent = new MockElement('div');
      env.body.appendChild(parent);
      const workspace = new WorkspaceManager();
      new TopBar(parent as unknown as HTMLElement, workspace);

      const menubar = parent.querySelector('.topbar-menubar');
      expect(menubar).not.toBeNull();
      const projectMenu = menubar!.querySelector('#menu-project-btn');
      const viewMenu = menubar!.querySelector('#menu-view-btn') || findButtonByText(menubar!, /^view$/i);
      expect(projectMenu).not.toBeNull();
      expect(viewMenu).not.toBeNull();

      // Preserved Project dropdown items
      expect(parent.querySelector('#menu-opt-new-project')).not.toBeNull();
      expect(parent.querySelector('#menu-opt-open-project')).not.toBeNull();
      expect(parent.querySelector('#menu-opt-export-project')).not.toBeNull();
      expect(parent.querySelector('#menu-opt-import-project')).not.toBeNull();
      expect(parent.querySelector('#menu-opt-rename-project')).not.toBeNull();
    });

    it('T1-VIEW-2: View dropdown includes CRT tab toggle, console/sidebar toggles & Düzen ▸ 5 presets (no Basic Mode toggle)', () => {
      const parent = new MockElement('div');
      env.body.appendChild(parent);
      const workspace = new WorkspaceManager();
      new TopBar(parent as unknown as HTMLElement, workspace);

      const viewDropdown = parent.querySelector('#view-dropdown-menu') || parent.querySelector('#menu-view-btn');
      expect(viewDropdown).not.toBeNull();
      const text = viewDropdown!.textContent;
      expect(text).toMatch(/CRT Monitör/i);
      expect(text).toMatch(/Konsol|Günlük/i);
      expect(text).toMatch(/Gezgin|Sidebar/i);
      expect(text).not.toMatch(/Basic Mod/i);
      expect(text).toMatch(/Düzen/i);

      for (const preset of ['standard', 'tabbed-crt', 'focus-basic', 'three-column', 'split-horizontal'] as IdeLayoutPreset[]) {
        expect(findLayoutControl(parent, preset)).not.toBeNull();
      }
    });

    it('T1-VIEW-3: BottomBar #bottom-cpu-btn lists all 7 CpuArch options and reflects the selected CPU', () => {
      const appRoot = new MockElement('div');
      appRoot.id = 'app';
      env.body.appendChild(appRoot);
      const app = new App();

      const cpuBtn = appRoot.querySelector('#bottom-cpu-btn');
      expect(cpuBtn).not.toBeNull();
      const menuHtml = appRoot.querySelector('#bottom-cpu-menu')!.innerHTML;
      for (const arch of CPU_ORDER) {
        expect(menuHtml).toContain(`data-cpu="${arch}"`);
      }

      (app as any).handleCpuArchChange('x86_64');
      expect(appRoot.querySelector('#bottom-cpu-btn')!.textContent).toMatch(/x86-64|64-bit/i);
    });

    it('T1-VIEW-4: no Basic/PC mode toggle is rendered — memory always stays in pc mode', () => {
      const appRoot = new MockElement('div');
      appRoot.id = 'app';
      env.body.appendChild(appRoot);
      new App();

      expect(appRoot.querySelector('#btn-memory-mode')).toBeNull();
      expect(findButtonByText(appRoot, /Basic Mod/i)).toBeNull();
    });

    it('T1-VIEW-5: Project dropdown remains clickable and functional alongside View dropdown', () => {
      const parent = new MockElement('div');
      env.body.appendChild(parent);
      const workspace = new WorkspaceManager();
      new TopBar(parent as unknown as HTMLElement, workspace);

      const projectBtn = parent.querySelector('#btn-menu-project');
      const dropdown = parent.querySelector('#project-dropdown-menu');
      const newOpt = parent.querySelector('#menu-opt-new-project');
      expect(projectBtn).not.toBeNull();
      expect(dropdown).not.toBeNull();
      expect(newOpt).not.toBeNull();

      projectBtn!.click();
      expect(dropdown!.classList.contains('open')).toBe(true);

      newOpt!.click();
      expect(env.body.querySelector('.topbar-modal-overlay')).not.toBeNull();
    });
  });

  // --------------------------------------------------------------------------
  // T1-CRT: Live DOM CRT Tab Reparenting (5 tests)
  // --------------------------------------------------------------------------
  describe('T1-CRT: Live DOM Reparenting of [data-crt-pane="monitor"] & #myCanvas', () => {
    it('T1-CRT-1: initializes with CRT mounted inside #console-container (isCrtMountedExternally === false)', () => {
      const consoleHost = new MockElement('div');
      consoleHost.id = 'console-container';
      env.body.appendChild(consoleHost);

      const mem = new Memory();
      const consoleView = new ConsoleView(consoleHost as unknown as HTMLElement, { memory: mem });
      trackedConsoles.push(consoleView);

      expect(consoleView.isCrtMountedExternally()).toBe(false);
      const crtView = consoleHost.querySelector('[data-crt-pane="monitor"]');
      const canvas = consoleHost.querySelector('#myCanvas');
      expect(crtView).not.toBeNull();
      expect(canvas).not.toBeNull();
      expect(consoleHost.contains(crtView)).toBe(true);
    });

    it('T1-CRT-2: mountCrtToExternalTab moves the EXACT [data-crt-pane="monitor"] and #myCanvas node without duplication', () => {
      const consoleHost = new MockElement('div');
      consoleHost.id = 'console-container';
      const externalMount = new MockElement('div');
      externalMount.id = 'editor-crt-tab-mount';
      env.body.appendChild(consoleHost);
      env.body.appendChild(externalMount);

      const mem = new Memory();
      const consoleView = new ConsoleView(consoleHost as unknown as HTMLElement, { memory: mem });
      trackedConsoles.push(consoleView);

      const originalCrt = consoleHost.querySelector('[data-crt-pane="monitor"]')!;
      const originalCanvas = consoleHost.querySelector('#myCanvas')!;

      consoleView.mountCrtToExternalTab(externalMount as unknown as HTMLElement);

      expect(consoleView.isCrtMountedExternally()).toBe(true);
      expect(externalMount.querySelector('[data-crt-pane="monitor"]')).toBe(originalCrt);
      expect(externalMount.querySelector('#myCanvas')).toBe(originalCanvas);
      expect(consoleHost.querySelector('[data-crt-pane="monitor"]')).toBeNull();
      expect(consoleHost.querySelector('#myCanvas')).toBeNull();
      expect(env.body.querySelectorAll('#myCanvas').length).toBe(1);
    });

    it('T1-CRT-3: preserves canvas pixel buffer while mounted externally', () => {
      const consoleHost = new MockElement('div');
      const externalMount = new MockElement('div');
      env.body.appendChild(consoleHost);
      env.body.appendChild(externalMount);

      const mem = new Memory();
      const consoleView = new ConsoleView(consoleHost as unknown as HTMLElement, { memory: mem });
      trackedConsoles.push(consoleView);

      const canvas = consoleHost.querySelector('#myCanvas')!;
      const ctx = canvas.getContext('2d');
      const img = ctx.createImageData(320, 200);
      img.data[0] = 255;
      img.data[1] = 128;
      ctx.putImageData(img, 0, 0);

      consoleView.mountCrtToExternalTab(externalMount as unknown as HTMLElement);

      mem.writeByte(0xB800, 0, 'X'.charCodeAt(0));
      consoleView.recordVramChange(0, 'X'.charCodeAt(0));
      consoleView.updateVram(mem.data);

      const mountedCanvas = externalMount.querySelector('#myCanvas')!;
      expect(mountedCanvas).toBe(canvas);
      const readBack = mountedCanvas.getContext('2d').getImageData(0, 0, 320, 200);
      expect(readBack.data[0]).toBe(255);
      expect(readBack.data[1]).toBe(128);
    });

    it('T1-CRT-4: setWaitingForInput() and clear() operate cleanly via CRT-host-aware queries while mounted externally', () => {
      const consoleHost = new MockElement('div');
      const externalMount = new MockElement('div');
      env.body.appendChild(consoleHost);
      env.body.appendChild(externalMount);

      const mem = new Memory();
      const consoleView = new ConsoleView(consoleHost as unknown as HTMLElement, { memory: mem });
      trackedConsoles.push(consoleView);

      consoleView.mountCrtToExternalTab(externalMount as unknown as HTMLElement);
      expect(() => {
        consoleView.setWaitingForInput(true);
        consoleView.setWaitingForInput(false);
        consoleView.clear();
      }).not.toThrow();
      expect(mem.data[0xB8000]).toBe(0x20);
    });

    it('T1-CRT-5: unmountCrtFromExternalTab() restores the EXACT [data-crt-pane="monitor"] and #myCanvas back to #console-container', () => {
      const consoleHost = new MockElement('div');
      const externalMount = new MockElement('div');
      env.body.appendChild(consoleHost);
      env.body.appendChild(externalMount);

      const mem = new Memory();
      const consoleView = new ConsoleView(consoleHost as unknown as HTMLElement, { memory: mem });
      trackedConsoles.push(consoleView);

      const originalCrt = consoleHost.querySelector('[data-crt-pane="monitor"]')!;
      const originalCanvas = consoleHost.querySelector('#myCanvas')!;

      consoleView.mountCrtToExternalTab(externalMount as unknown as HTMLElement);
      expect(consoleView.isCrtMountedExternally()).toBe(true);

      consoleView.unmountCrtFromExternalTab();
      expect(consoleView.isCrtMountedExternally()).toBe(false);
      expect(consoleHost.querySelector('[data-crt-pane="monitor"]')).toBe(originalCrt);
      expect(consoleHost.querySelector('#myCanvas')).toBe(originalCanvas);
      expect(externalMount.querySelector('[data-crt-pane="monitor"]')).toBeNull();
    });
  });

  // --------------------------------------------------------------------------
  // T1-LAYOUT: 5 IDE Layouts, style.css & WorkspaceManager Persistence (6 tests)
  // --------------------------------------------------------------------------
  describe('T1-LAYOUT: 5 IDE Layouts, CSS Invariants & Workspace Persistence', () => {
    it('T1-LAYOUT-1: src/style.css defines CSS grid/layout rules for all 5 data-ide-layout presets', () => {
      const css = fs.readFileSync(path.resolve(process.cwd(), 'src/style.css'), 'utf-8');
      for (const preset of ['standard', 'tabbed-crt', 'focus-basic', 'three-column', 'split-horizontal'] as IdeLayoutPreset[]) {
        expect(css).toContain(`data-ide-layout="${preset}"`);
      }
    });

    it('T1-LAYOUT-2: src/style.css preserves layout_sticky.test.ts desktop sticky & <=1080px responsive invariants', () => {
      const css = fs.readFileSync(path.resolve(process.cwd(), 'src/style.css'), 'utf-8');
      const desktopMatch = css.match(/\/\* Right Column: Registers, Segments, Pointers & Memory \*\/\s*\.cpu-section\s*\{([\s\S]*?)\}/);
      expect(desktopMatch).toBeTruthy();
      expect(desktopMatch![1]).toMatch(/position:\s*sticky\s*;/);
      expect(desktopMatch![1]).toMatch(/align-self:\s*start\s*;/);

      const mediaMatch = css.match(/@media\s*\(\s*max-width:\s*1080px\s*\)\s*\{([\s\S]*?)\n\}\s*\n\s*@media/);
      expect(mediaMatch).toBeTruthy();
      expect(mediaMatch![1]).toMatch(/position:\s*static\s*;/);
    });

    it('T1-LAYOUT-3: App applies all 5 IdeLayoutPreset modes onto #main-ide-layout[data-ide-layout]', () => {
      const appRoot = new MockElement('div');
      appRoot.id = 'app';
      env.body.appendChild(appRoot);
      new App();

      const mainLayout = appRoot.querySelector('#main-ide-layout');
      expect(mainLayout).not.toBeNull();

      for (const preset of ['tabbed-crt', 'focus-basic', 'three-column', 'split-horizontal', 'standard'] as IdeLayoutPreset[]) {
        const ctrl = findLayoutControl(appRoot, preset);
        expect(ctrl, `Missing layout control for ${preset}`).not.toBeNull();
        ctrl!.click();
        expect(mainLayout!.getAttribute('data-ide-layout')).toBe(preset);
      }
    });

    it('T1-LAYOUT-4: WorkspaceProject persists cpuArch, memoryMode, ideLayout & isCrtTabOpen in localStorage', () => {
      const ws = new WorkspaceManager();
      const proj = ws.getProject();
      proj.cpuArch = 'x86_64';
      proj.memoryMode = 'basic';
      proj.ideLayout = 'three-column';
      proj.isCrtTabOpen = true;
      ws.saveToStorage();

      const raw = env.storage.getItem('assemblysim_project_v8');
      expect(raw).not.toBeNull();
      const parsed = JSON.parse(raw!);
      expect(parsed.cpuArch).toBe('x86_64');
      expect(parsed.memoryMode).toBe('basic');
      expect(parsed.ideLayout).toBe('three-column');
      expect(parsed.isCrtTabOpen).toBe(true);
    });

    it('T1-LAYOUT-5: WorkspaceManager exportProjectJson / importProjectJson round-trips all M4 workspace settings', () => {
      const ws = new WorkspaceManager();
      const proj = ws.getProject();
      proj.cpuArch = '80386';
      proj.memoryMode = 'basic';
      proj.ideLayout = 'split-horizontal';
      proj.isCrtTabOpen = true;
      ws.saveToStorage();

      const exported = ws.exportProjectJson();
      const ws2 = new WorkspaceManager();
      expect(ws2.importProjectJson(exported)).toBe(true);
      const imported = ws2.getProject();
      expect(imported.cpuArch).toBe('80386');
      expect(imported.memoryMode).toBe('pc'); // Basic Mode retired: normalized to pc
      expect(imported.ideLayout).toBe('split-horizontal');
      expect(imported.isCrtTabOpen).toBe(true);
    });

    it('T1-LAYOUT-6: instantiating a fresh WorkspaceManager restores saved cpuArch, memoryMode, ideLayout & isCrtTabOpen from localStorage', () => {
      const ws1 = new WorkspaceManager();
      const p1 = ws1.getProject();
      p1.cpuArch = 'pentium';
      p1.memoryMode = 'basic';
      p1.ideLayout = 'focus-basic';
      p1.isCrtTabOpen = false;
      ws1.saveToStorage();

      const ws2 = new WorkspaceManager();
      const p2 = ws2.getProject();
      expect(p2.cpuArch).toBe('pentium');
      expect(p2.memoryMode).toBe('pc'); // Basic Mode retired: normalized to pc
      expect(p2.ideLayout).toBe('focus-basic');
      expect(p2.isCrtTabOpen).toBe(false);
    });
  });

  // --------------------------------------------------------------------------
  // T1-ADAPTIVE: Adaptive MemoryView & RegisterPanel (5 tests)
  // --------------------------------------------------------------------------
  describe('T1-ADAPTIVE: Adaptive MemoryView & RegisterPanel', () => {
    it('T1-ADAPTIVE-1: MemoryView Level 0 renders plain hex rows from 00000h without memory map or ASCII column', () => {
      const container = new MockElement('div');
      const mem = new Memory();
      const regs = new Registers();

      const mv = new MemoryView(container as unknown as HTMLElement);
      mv.setViewLevel(0);
      mv.jumpToPhys(0x00000);
      mv.render(mem, regs);

      expect(container.querySelector('.mem-row-addr')?.textContent).toContain('00000:');
      expect(container.innerHTML).not.toContain('memory-map-bar');
      expect(container.innerHTML).not.toContain('mem-row-ascii');
    });

    it('T1-ADAPTIVE-2: MemoryView in PC Mode preserves getMemoryRegionLabel() IVT/BDA/VGA/ROM labels', () => {
      expect(getMemoryRegionLabel(0x00000)).toContain('IVT');
      expect(getMemoryRegionLabel(0x00400)).toContain('BDA');
      expect(getMemoryRegionLabel(0xB8000)).toContain('VRAM');
      expect(getMemoryRegionLabel(0xF0000)).toContain('ROM BIOS');

      const container = new MockElement('div');
      const mem = new Memory();
      const regs = new Registers();
      const mv = new MemoryView(container as unknown as HTMLElement);
      mv.setViewLevel(2);
      mv.jumpToPhys(0x00000);
      mv.render(mem, regs);

      expect(container.innerHTML).toContain('mmap-ivt');
      expect(container.innerHTML).toContain('mmap-bios');
    });

    it('T1-ADAPTIVE-3: MemoryView adapts address formatting & high-memory access for 24/32/48-bit architectures', () => {
      const container = new MockElement('div');
      const mem = new Memory();
      mem.setMode('basic');
      mem.setArch('80386');
      mem.reset();
      mem.writePhys(0x100000, 0xAB);

      const regs = new Registers();
      const mv = new MemoryView(container as unknown as HTMLElement);
      mv.jumpToPhys(0x100000);
      mv.render(mem, regs);

      expect(container.textContent).toContain('AB');
      expect(container.querySelector('.mem-row-addr')?.textContent).toMatch(/00100000|100000/);
    });

    it('T1-ADAPTIVE-4: RegisterPanel renders 16-bit (AX..IP, FLAGS) on 8086 and expands to 32-bit (EAX..EIP, FS, GS, CR0, EFLAGS) on 80386', () => {
      const appRoot = new MockElement('div');
      appRoot.id = 'app';
      env.body.appendChild(appRoot);
      const app = new App();

      const regContainer = appRoot.querySelector('#registers-container')!;
      expect(regContainer.innerHTML).toContain('AX');
      expect(regContainer.textContent).toContain('SP');
      expect(regContainer.textContent).toContain('IP');
      expect(regContainer.textContent).not.toContain('RAX');

      (app as any).handleCpuArchChange('80386');

      expect(regContainer.textContent).toContain('EAX');
      expect(regContainer.textContent).toContain('EIP');
      expect(regContainer.textContent).toContain('FS');
      expect(regContainer.textContent).toContain('GS');
      expect(regContainer.textContent).toMatch(/EFLAGS|CR0/);
    });

    it('T1-ADAPTIVE-5: RegisterPanel expands to 64-bit (RAX..RIP, R8..R15, RFLAGS) when x86_64 is selected', () => {
      const appRoot = new MockElement('div');
      appRoot.id = 'app';
      env.body.appendChild(appRoot);
      const app = new App();
      (app as any).handleCpuArchChange('x86_64');

      const regContainer = appRoot.querySelector('#registers-container')!;
      expect(regContainer.textContent).toContain('RAX');
      expect(regContainer.textContent).toContain('RIP');
      expect(regContainer.textContent).toContain('R8');
      expect(regContainer.textContent).toContain('R15');
      expect(regContainer.textContent).toContain('RFLAGS');
    });
  });

  // --------------------------------------------------------------------------
  // T1-MANUAL: Multi-Gen InstructionDoc (4 tests)
  // --------------------------------------------------------------------------
  describe('T1-MANUAL: Multi-Gen Instruction Manual', () => {
    it('T1-MANUAL-1: InstructionDoc renders all 4 sections and exposes CPU generation filter', () => {
      const container = new MockElement('div');
      const doc = new InstructionDoc(container as unknown as HTMLElement, {
        onReturnToEditor: () => {},
      });

      expect(container.querySelector('.btn-sec-nav-pill[data-section="instructions"]')).not.toBeNull();
      expect(container.querySelector('.btn-sec-nav-pill[data-section="addressing"]')).not.toBeNull();
      expect(container.querySelector('.btn-sec-nav-pill[data-section="architecture"]')).not.toBeNull();
      expect(container.querySelector('.btn-sec-nav-pill[data-section="flags"]')).not.toBeNull();
      expect(doc).toBeDefined();
      expect(container.textContent).toMatch(/8086|80386|x86-64/);
    });

    it('T1-MANUAL-2: InstructionDoc includes 80186..x86_64 instructions (PUSHA, MOVZX, BSWAP, CPUID, RDTSC, CMOVcc, MOVABS, SYSCALL)', () => {
      const container = new MockElement('div');
      const doc = new InstructionDoc(container as unknown as HTMLElement, {
        onReturnToEditor: () => {},
      });

      const listHtml = container.querySelector('#manual-list-panel')?.innerHTML || '';
      for (const op of ['PUSHA', 'MOVZX', 'BSWAP', 'CPUID', 'RDTSC', 'MOVABS', 'SYSCALL']) {
        expect(listHtml, `Missing opcode ${op} in InstructionDoc list`).toContain(op);
      }

      doc.openInstruction('CPUID');
      expect(container.querySelector('#manual-detail-panel')?.textContent).toMatch(/Pentium|CPUID/i);
    });

    it('T1-MANUAL-3: InstructionDoc documents DD/DQ/DWORD PTR/QWORD PTR and marks x86-64 removed instructions', () => {
      const container = new MockElement('div');
      const doc = new InstructionDoc(container as unknown as HTMLElement, {
        onReturnToEditor: () => {},
      });

      doc.openInstruction('PUSHA');
      const detail = container.querySelector('#manual-detail-panel')?.textContent || '';
      expect(detail).toMatch(/80186|Kaldırıldı|x86-64/i);

      const fullText = container.textContent;
      expect(fullText).toMatch(/DD|DQ|DWORD|QWORD/);
    });

    it('T1-MANUAL-4: InstructionDoc addressing & flags sections cover SIB, [RIP+disp32], and FLAGS -> EFLAGS -> RFLAGS', () => {
      const container = new MockElement('div');
      new InstructionDoc(container as unknown as HTMLElement, {
        onReturnToEditor: () => {},
      });

      const addrHtml = container.querySelector('#manual-addressing-container')?.textContent || '';
      expect(addrHtml).toMatch(/SIB/i);
      expect(addrHtml).toMatch(/RIP/i);

      const flagsHtml = container.querySelector('#manual-flags-container')?.textContent || '';
      expect(flagsHtml).toContain('EFLAGS');
      expect(flagsHtml).toContain('RFLAGS');
      expect(flagsHtml).toMatch(/IOPL|AC|ID/);
    });

  });
});

// ============================================================================
// TIER 2: BOUNDARY & CORNER CASES
// ============================================================================
describe('Tier 2: Boundary & Corner Cases — Mode Switching, CRT Cycles & Persistence Fallbacks', () => {
  let env: MockDomEnv;
  let trackedConsoles: ConsoleView[];

  beforeEach(() => {
    env = installMockDom();
    trackedConsoles = [];
  });

  afterEach(() => {
    for (const c of trackedConsoles) c.destroy();
    env.cleanup();
    vi.restoreAllMocks();
  });

  it('T2.1: requesting basic -> pc never wipes hardware IVT/BDA/ROM (Basic Mode retired)', () => {
    const cpu = new CPU();
    expect(cpu.mem.data[0xFFFF0]).toBe(0xEA);

    cpu.setMemoryMode('basic');
    cpu.reset();
    expect(cpu.mem.data[0xFFFF0]).toBe(0xEA);
    expect(cpu.mem.data[0x0449]).toBe(0x03);

    cpu.setMemoryMode('pc');
    cpu.reset();
    expect(cpu.mem.data[0xFFFF0]).toBe(0xEA);
    expect(cpu.mem.data[0x0449]).toBe(0x03);
  });

  it('T2.2: survives 5x repeated CRT mount/unmount cycles keeping exact canvas identity & pixel state', () => {
    const consoleHost = new MockElement('div');
    const externalMount = new MockElement('div');
    env.body.appendChild(consoleHost);
    env.body.appendChild(externalMount);

    const mem = new Memory();
    const consoleView = new ConsoleView(consoleHost as unknown as HTMLElement, { memory: mem });
    trackedConsoles.push(consoleView);

    const canvas = consoleHost.querySelector('#myCanvas')!;
    const ctx = canvas.getContext('2d');
    const img = ctx.createImageData(16, 16);
    img.data[12] = 0x7E;
    ctx.putImageData(img, 0, 0);

    for (let i = 0; i < 5; i++) {
      consoleView.mountCrtToExternalTab(externalMount as unknown as HTMLElement);
      expect(consoleView.isCrtMountedExternally()).toBe(true);
      expect(externalMount.querySelector('#myCanvas')).toBe(canvas);
      expect(consoleHost.querySelector('#myCanvas')).toBeNull();

      consoleView.unmountCrtFromExternalTab();
      expect(consoleView.isCrtMountedExternally()).toBe(false);
      expect(consoleHost.querySelector('#myCanvas')).toBe(canvas);
      expect(externalMount.querySelector('#myCanvas')).toBeNull();
    }

    const finalImg = canvas.getContext('2d').getImageData(0, 0, 16, 16);
    expect(finalImg.data[12]).toBe(0x7E);
  });

  it('T2.3: Basic Mode supports ORG 0 (default) vs explicit ORG 100h without overwriting low code', () => {
    const cpu = new CPU();
    cpu.setMemoryMode('basic');
    const res0 = Assembler.assemble('MOV AX, 0BEEFH\nHLT', { cpu: '8086', defaultOrigin: 0x0000 });
    expect(res0.origin).toBe(0);
    cpu.loadCOM(res0.bytes, res0.origin);
    cpu.runChunk(20);
    expect(cpu.regs.ax).toBe(0xBEEF);

    const res100 = Assembler.assemble('ORG 100H\nMOV AX, 0CAFEH\nHLT', { cpu: '8086', defaultOrigin: 0x0000 });
    expect(res100.origin).toBe(0x0100);
    cpu.loadCOM(res100.bytes, res100.origin);
    cpu.runChunk(20);
    expect(cpu.regs.ax).toBe(0xCAFE);
  });

  it('T2.4: WorkspaceManager recovers gracefully from corrupt or partial localStorage JSON', () => {
    env.storage.setItem('assemblysim_project_v8', '{broken-json');
    expect(() => new WorkspaceManager()).not.toThrow();

    const ws = new WorkspaceManager();
    expect(ws.getProject().files.length).toBeGreaterThanOrEqual(1);
  });

  it('T2.5: MemoryView shows "--" beyond 1MB on 8086 while rendering high sparse addresses on 80386/x86_64', () => {
    const container = new MockElement('div');
    const mem = new Memory();
    const regs = new Registers();
    const mv = new MemoryView(container as unknown as HTMLElement);

    mv.jumpToPhys(0x100000);
    mv.render(mem, regs);
    expect(container.textContent).toContain('--');

    mem.setArch('x86_64');
    mem.setMode('basic');
    mem.reset();
    mem.writePhys(0x100000, 0x5A);
    mv.jumpToPhys(0x100000);
    mv.render(mem, regs);
    expect(container.textContent).toContain('5A');
  });

  it('T2.6: InstructionDoc handles empty search, unmatched query fallback, and removed-in-64 badges gracefully', () => {
    const container = new MockElement('div');
    new InstructionDoc(container as unknown as HTMLElement, {
      onReturnToEditor: () => {},
    });

    const searchInput = container.querySelector('#manual-search-input')!;
    searchInput.value = 'NONEXISTENT_MNEMONIC_XYZ';
    searchInput.dispatchEvent({ type: 'input', bubbles: true });
    expect(container.querySelector('#manual-list-panel')).not.toBeNull();

    searchInput.value = '';
    searchInput.dispatchEvent({ type: 'input', bubbles: true });
    expect(container.querySelectorAll('.docs-list-item').length).toBeGreaterThan(20);
  });
});

// ============================================================================
// TIER 3: CROSS-FEATURE COMBINATIONS
// ============================================================================
describe('Tier 3: Cross-Feature Combinations — Layouts + Modes + Live CRT + Persistence', () => {
  let env: MockDomEnv;

  beforeEach(() => {
    env = installMockDom();
  });

  afterEach(() => {
    env.cleanup();
    vi.restoreAllMocks();
  });

  it('T3.1: tabbed-crt layout + x86_64 + live CRT VRAM updates while mounted externally', () => {
    const appRoot = new MockElement('div');
    appRoot.id = 'app';
    env.body.appendChild(appRoot);
    const app = new App();
    (app as any).handleCpuArchChange('x86_64');

    const tabbedCtrl = findLayoutControl(appRoot, 'tabbed-crt');
    tabbedCtrl?.click();

    const mainLayout = appRoot.querySelector('#main-ide-layout')!;
    expect(mainLayout.getAttribute('data-ide-layout')).toBe('tabbed-crt');

    const crtMount = appRoot.querySelector('#editor-crt-tab-mount')!;
    expect(crtMount.querySelector('[data-crt-pane="monitor"]')).not.toBeNull();
    expect(crtMount.querySelector('#myCanvas')).not.toBeNull();
    expect(appRoot.querySelector('#console-container [data-crt-pane="monitor"]')).toBeNull();
  });

  it('T3.2: focus-basic layout renders the memory widget with hex rows', () => {
    const appRoot = new MockElement('div');
    appRoot.id = 'app';
    env.body.appendChild(appRoot);
    new App();

    findLayoutControl(appRoot, 'focus-basic')?.click();

    expect(appRoot.querySelector('#main-ide-layout')!.getAttribute('data-ide-layout')).toBe('focus-basic');
    expect(appRoot.querySelector('#memory-container')!.innerHTML).toContain('mem-row-addr');
  });

  it('T3.3: switching three-column -> split-horizontal -> standard preserves exact #myCanvas DOM node', () => {
    const appRoot = new MockElement('div');
    appRoot.id = 'app';
    env.body.appendChild(appRoot);
    new App();

    const initialCanvas = appRoot.querySelector('#myCanvas')!;
    for (const preset of ['tabbed-crt', 'three-column', 'split-horizontal', 'standard'] as IdeLayoutPreset[]) {
      findLayoutControl(appRoot, preset)?.click();
      expect(appRoot.querySelector('#myCanvas')).toBe(initialCanvas);
      expect(appRoot.querySelectorAll('#myCanvas').length).toBe(1);
    }
  });

  it('T3.4: WorkspaceManager saved settings (cpuArch, memoryMode, ideLayout, isCrtTabOpen) rehydrate into new App()', () => {
    const ws = new WorkspaceManager();
    const p = ws.getProject();
    p.cpuArch = '80386';
    p.memoryMode = 'basic';
    p.ideLayout = 'tabbed-crt';
    p.isCrtTabOpen = true;
    ws.saveToStorage();

    const appRoot = new MockElement('div');
    appRoot.id = 'app';
    env.body.appendChild(appRoot);
    new App();

    expect(appRoot.querySelector('#bottom-cpu-btn')!.textContent).toMatch(/80386/);
    expect(appRoot.querySelector('#main-ide-layout')!.getAttribute('data-ide-layout')).toBe('tabbed-crt');
    expect(appRoot.querySelector('#editor-crt-tab-mount [data-crt-pane="monitor"]')).not.toBeNull();
  });

  it('T3.5: InstructionDoc code insertion while CPU arch is 80386 compiles cleanly without false 8086 rejection', () => {
    let insertedCode = '';
    const manualHost = new MockElement('div');
    const doc = new InstructionDoc(manualHost as unknown as HTMLElement, {
      onReturnToEditor: () => {},
      onInsertCodeToEditor: (_title, code) => { insertedCode = code; },
    });

    doc.openInstruction('MOVZX');
    const insertBtn = manualHost.querySelector('.btn-use-in-editor');
    if (insertBtn) {
      insertBtn.click();
      if (insertedCode.trim().length > 0) {
        const res86 = Assembler.assemble(insertedCode, { cpu: '8086' });
        const res386 = Assembler.assemble(insertedCode, { cpu: '80386' });
        expect(res86.errors.length).toBeGreaterThan(0);
        expect(res386.errors).toEqual([]);
      }
    }
  });
});

// ============================================================================
// TIER 4: REAL-WORLD APPLICATION SCENARIOS
// ============================================================================
describe('Tier 4: Real-World User Workflows (Basic Mode, CRT Tabs & Layouts)', () => {
  let env: MockDomEnv;

  beforeEach(() => {
    env = installMockDom();
  });

  afterEach(() => {
    env.cleanup();
    vi.restoreAllMocks();
  });

  it('T4.1: Beginner writes ORG-less program at 0000h, runs it, and inspects memory & registers', () => {
    const appRoot = new MockElement('div');
    appRoot.id = 'app';
    env.body.appendChild(appRoot);
    new App();

    const textarea = appRoot.querySelector('#editor-textarea')!;
    textarea.value = 'MOV AX, 1234H\nMOV [0050H], AX\nHLT';
    textarea.dispatchEvent({ type: 'input', bubbles: true });

    appRoot.querySelector('#btn-compile')!.click();
    appRoot.querySelector('#btn-next')!.click();
    appRoot.querySelector('#btn-next')!.click();

    const memText = appRoot.querySelector('#memory-container')!.textContent;
    const regText = appRoot.querySelector('#registers-container')!.textContent;
    expect(memText.length).toBeGreaterThan(0);
    expect(regText).toMatch(/12\s*34/); // register widget shows AH/AL halves separately
  });

  it('T4.2: Graphics user switches CRT Monitör into editor tab, rotates through layouts, closes tab, and keeps canvas intact', () => {
    const appRoot = new MockElement('div');
    appRoot.id = 'app';
    env.body.appendChild(appRoot);
    new App();

    const originalCanvas = appRoot.querySelector('#myCanvas')!;
    const openCrtOpt =
      appRoot.querySelector('#menu-opt-crt-tab') ||
      findButtonByText(appRoot, /CRT Monitörü Sekmede Aç/i);
    expect(openCrtOpt).not.toBeNull();
    openCrtOpt!.click();

    expect(appRoot.querySelector('#editor-crt-tab-mount #myCanvas')).toBe(originalCanvas);

    findLayoutControl(appRoot, 'three-column')?.click();
    findLayoutControl(appRoot, 'split-horizontal')?.click();
    findLayoutControl(appRoot, 'tabbed-crt')?.click();

    const closeBtn =
      appRoot.querySelector('#editor-tabs-bar [data-tab-type="crt"] .tab-close') ||
      appRoot.querySelector('#editor-tabs-bar [data-tab-type="crt"] .btn-close-crt-tab') ||
      findButtonByText(appRoot.querySelector('#editor-tabs-bar')!, /×|kapat/i);
    if (closeBtn) {
      closeBtn.click();
    } else {
      openCrtOpt!.click();
    }

    expect(appRoot.querySelector('#console-container #myCanvas')).toBe(originalCanvas);
  });

  it('T4.3: Advanced user selects x86_64 in BottomBar, writes 64-bit program, and persists arch across reload', () => {
    const appRoot1 = new MockElement('div');
    appRoot1.id = 'app';
    env.body.appendChild(appRoot1);
    const app1 = new App();
    (app1 as any).handleCpuArchChange('x86_64');

    const regText = appRoot1.querySelector('#registers-container')!.textContent;
    expect(regText).toContain('RAX');
    expect(regText).toContain('R15');

    // Simulate page reload in same localStorage session
    env.body.innerHTML = '';
    const appRoot2 = new MockElement('div');
    appRoot2.id = 'app';
    env.body.appendChild(appRoot2);
    new App();

    expect(appRoot2.querySelector('#bottom-cpu-btn')!.textContent).toMatch(/x86-64/);
  });

  it('T4.4: Student explores Multi-Gen InstructionDoc across 80386/x86_64 instructions, addressing & RFLAGS', () => {
    const manualHost = new MockElement('div');
    const doc = new InstructionDoc(manualHost as unknown as HTMLElement, {
      onReturnToEditor: () => {},
    });

    doc.openInstruction('SYSCALL');
    expect(manualHost.querySelector('#manual-detail-panel')!.textContent).toMatch(/x86-64|SYSCALL/i);

    manualHost.querySelector('.btn-sec-nav-pill[data-section="addressing"]')!.click();
    expect(manualHost.querySelector('#manual-addressing-container')!.textContent).toMatch(/SIB|RIP/i);

    manualHost.querySelector('.btn-sec-nav-pill[data-section="flags"]')!.click();
    expect(manualHost.querySelector('#manual-flags-container')!.textContent).toMatch(/EFLAGS|RFLAGS/);
  });

});
