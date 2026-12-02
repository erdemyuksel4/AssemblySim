import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { ConsoleView, type LogEntry, type LogLevel } from '../src/ui/console.js';
import { Memory } from '../src/cpu/memory.js';

// Minimal mock DOM for testing ConsoleView in headless Node environments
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
  public scrollHeight: number = 1000;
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
    if (name === 'data-filter') this.attributes.set('data-filter', value);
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

  matches(selector: string): boolean {
    selector = selector.trim();
    if (selector.startsWith('#')) return this.id === selector.slice(1);
    if (selector.startsWith('.')) return this.classList.contains(selector.slice(1));
    const attrMatch = selector.match(/^(?:([a-zA-Z0-9]+))?\[([a-zA-Z0-9_-]+)(?:=["']([^"']*)["'])?\]$/);
    if (attrMatch) {
      const [, tag, attr, val] = attrMatch;
      if (tag && this.tagName.toLowerCase() !== tag.toLowerCase()) return false;
      if (val !== undefined) return this.getAttribute(attr) === val;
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
    let i = 0;
    while (i < html.length) {
      const openTagStart = html.indexOf('<', i);
      if (openTagStart === -1) break;
      if (html.startsWith('<!--', openTagStart)) {
        const commentEnd = html.indexOf('-->', openTagStart);
        i = commentEnd === -1 ? html.length : commentEnd + 3;
        continue;
      }
      if (html[openTagStart + 1] === '/') {
        i = html.indexOf('>', openTagStart) + 1;
        continue;
      }
      const openTagEnd = html.indexOf('>', openTagStart);
      if (openTagEnd === -1) break;

      const tagContent = html.slice(openTagStart + 1, openTagEnd).trim();
      const isSelfClosing = tagContent.endsWith('/') || /^(?:input|img|br|hr|meta|link)/i.test(tagContent);
      const cleanTag = isSelfClosing && tagContent.endsWith('/') ? tagContent.slice(0, -1).trim() : tagContent;
      const spaceIdx = cleanTag.search(/\s/);
      const tagName = (spaceIdx === -1 ? cleanTag : cleanTag.slice(0, spaceIdx)).toLowerCase();
      const attrStr = spaceIdx === -1 ? '' : cleanTag.slice(spaceIdx);

      const el = new MockElement(tagName);
      el.parentNode = this;

      const attrRegex = /([a-zA-Z0-9_-]+)(?:=["']([^"']*)["'])?/g;
      let aMatch: RegExpExecArray | null;
      while ((aMatch = attrRegex.exec(attrStr)) !== null) {
        const k = aMatch[1];
        const v = aMatch[2] !== undefined ? aMatch[2] : '';
        el.setAttribute(k, v);
      }

      if (isSelfClosing) {
        this.children.push(el);
        i = openTagEnd + 1;
        continue;
      }

      // Find matching closing tag with depth tracking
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
        } else if (!nextContent.endsWith('/') && !/^(?:input|img|br|hr|meta|link)/i.test(nextContent)) {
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
        el.textContent = innerContent.replace(/<[^>]*>/g, '').trim();
        el.innerHTML = innerContent;
        i = searchIdx;
      } else {
        i = openTagEnd + 1;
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

describe('Milestone M3: Tabbed CRT Console with Diagnostic Log Tab', () => {
  let container: MockElement;
  let memory: Memory;
  let consoleView: ConsoleView;

  beforeEach(() => {
    container = new MockElement('div');
    memory = new Memory();
    consoleView = new ConsoleView(container as unknown as HTMLElement, { memory });
  });

  afterEach(() => {
    consoleView.destroy();
  });

  // ==========================================================================
  // 1. Initial State & DOM Structure
  // ==========================================================================
  describe('1. Initial State & DOM Structure', () => {
    it('initializes with activeTab === crt and correct tab button states', () => {
      expect(consoleView.getActiveTab()).toBe('crt');

      const btnCrt = container.querySelector('#btn-tab-crt');
      const btnLogs = container.querySelector('#btn-tab-logs');

      expect(btnCrt).not.toBeNull();
      expect(btnLogs).not.toBeNull();
      expect(btnCrt!.classList.contains('active')).toBe(true);
      expect(btnLogs!.classList.contains('active')).toBe(false);
    });

    it('renders both CRT monitor view and Logs view with proper initial visibility', () => {
      const crtView = container.querySelector('[data-crt-pane="monitor"]');
      const logsView = container.querySelector('[data-crt-pane="journal"]');

      expect(crtView).not.toBeNull();
      expect(logsView).not.toBeNull();
      expect(crtView!.style.display).not.toBe('none');
      expect(logsView!.style.display).toBe('none');
    });

    it('contains all required CRT elements inside [data-crt-pane="monitor"]', () => {
      const crtView = container.querySelector('[data-crt-pane="monitor"]');
      expect(crtView).not.toBeNull();

      expect(crtView!.querySelector('#myCanvas')).not.toBeNull();
      expect(crtView!.querySelector('#crt-canvas-diag-bar')).not.toBeNull();
      expect(crtView!.querySelector('#crt-canvas-history-panel')).not.toBeNull();
      // Ayrı giriş kutusu yok: klavye doğrudan ekrana (odak) gider
      expect(crtView!.querySelector('#console-input-field')).toBeNull();
    });

    it('contains all required log elements inside #crt-journal-view', () => {
      const logsView = container.querySelector('[data-crt-pane="journal"]');
      expect(logsView).not.toBeNull();

      expect(logsView!.querySelector('[data-crt-pane="journal-list"]')).not.toBeNull();
      expect(logsView!.querySelector('.crt-log-toolbar')).not.toBeNull();
      expect(logsView!.querySelector('#btn-clear-logs')).not.toBeNull();
      expect(logsView!.querySelector('#crt-log-autoscroll-check')).not.toBeNull();

      // Check 5 filter buttons
      const filterBtns = logsView!.querySelectorAll('.log-filter-btn');
      expect(filterBtns.length).toBe(5);
    });

    it('initializes unread error badge hidden with count 0', () => {
      const badge = container.querySelector('#crt-log-unread-badge');
      expect(badge).not.toBeNull();
      expect(badge!.style.display).toBe('none');
      expect(consoleView.getUnreadErrorCount()).toBe(0);
    });
  });

  // ==========================================================================
  // 2. Tab Switching Mechanics
  // ==========================================================================
  describe('2. Tab Switching Mechanics', () => {
    it('switches between CRT monitor and Diagnostic Logs view via switchTab()', () => {
      consoleView.switchTab('logs');
      expect(consoleView.getActiveTab()).toBe('logs');

      const crtView = container.querySelector('[data-crt-pane="monitor"]');
      const logsView = container.querySelector('[data-crt-pane="journal"]');
      const btnCrt = container.querySelector('#btn-tab-crt');
      const btnLogs = container.querySelector('#btn-tab-logs');

      expect(crtView!.style.display).toBe('none');
      expect(logsView!.style.display).toBe('flex');
      expect(btnLogs!.classList.contains('active')).toBe(true);
      expect(btnCrt!.classList.contains('active')).toBe(false);

      // Switch back to CRT
      consoleView.switchTab('crt');
      expect(consoleView.getActiveTab()).toBe('crt');
      expect(crtView!.style.display).toBe('flex');
      expect(logsView!.style.display).toBe('none');
      expect(btnCrt!.classList.contains('active')).toBe(true);
      expect(btnLogs!.classList.contains('active')).toBe(false);
    });

    it('switches tabs when tab buttons are clicked in DOM', () => {
      const btnLogs = container.querySelector('#btn-tab-logs');
      const btnCrt = container.querySelector('#btn-tab-crt');

      expect(consoleView.getActiveTab()).toBe('crt');

      btnLogs!.click();
      expect(consoleView.getActiveTab()).toBe('logs');

      btnCrt!.click();
      expect(consoleView.getActiveTab()).toBe('crt');
    });

    it('survives rapid tab toggling without throwing or losing state', () => {
      for (let i = 0; i < 30; i++) {
        consoleView.switchTab(i % 2 === 0 ? 'logs' : 'crt');
      }
      expect(consoleView.getActiveTab()).toBe('crt');
    });
  });

  // ==========================================================================
  // 3. Log Ingestion, Timestamping & Badges
  // ==========================================================================
  describe('3. In-App Logging & DevTools Mirroring', () => {
    it('records log entries in memory with correct timestamp and level', () => {
      const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});

      consoleView.log('System boot initialised', 'info');
      const logs = consoleView.getLogs();

      expect(logs.length).toBe(1);
      expect(logs[0].text).toBe('System boot initialised');
      expect(logs[0].level).toBe('info');
      expect(logs[0].time).toMatch(/^\d{2}:\d{2}:\d{2}$/);
      expect(logSpy).toHaveBeenCalledWith('[AssemblySim] System boot initialised');

      logSpy.mockRestore();
    });

    it('mirrors warn level to console.warn and error level to console.error', () => {
      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
      const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

      consoleView.log('VRAM Warning: High offset', 'warn');
      expect(warnSpy).toHaveBeenCalledWith('[AssemblySim] VRAM Warning: High offset');

      consoleView.log('Compile Error at line 12', 'error');
      expect(errorSpy).toHaveBeenCalledWith('[AssemblySim] Compile Error at line 12');

      warnSpy.mockRestore();
      errorSpy.mockRestore();
    });

    it('records and formats appendStdout calls with [STDOUT] badge', () => {
      const stdoutSpy = vi.spyOn(console, 'log').mockImplementation(() => {});

      consoleView.appendStdout('Hello 8086 World\n');

      expect(stdoutSpy).toHaveBeenCalledWith('[AssemblySim STDOUT] Hello 8086 World\n');
      const logs = consoleView.getLogs();
      const stdoutEntry = logs.find(l => l.level === 'stdout');
      expect(stdoutEntry).toBeDefined();
      expect(stdoutEntry!.text).toBe('Hello 8086 World\n');

      stdoutSpy.mockRestore();
    });

    it('renders colored level badges in #crt-journal-list', () => {
      const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
      const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});

      consoleView.log('Info msg', 'info');
      consoleView.log('Warn msg', 'warn');
      consoleView.log('Error msg', 'error');
      consoleView.log('Port msg', 'port');

      const logList = container.querySelector('[data-crt-pane="journal-list"]');
      expect(logList).not.toBeNull();
      expect(logList!.innerHTML).toContain('[BİLGİ]');
      expect(logList!.innerHTML).toContain('[UYARI]');
      expect(logList!.innerHTML).toContain('[HATA]');
      expect(logList!.innerHTML).toContain('[PORT]');

      errSpy.mockRestore();
      warnSpy.mockRestore();
      logSpy.mockRestore();
    });
  });

  // ==========================================================================
  // 4. Unread Error Badge & Auto-Switch
  // ==========================================================================
  describe('4. Unread Error Notification Badge & Auto-Switch', () => {
    it('increments unread count and displays badge when error occurs on CRT tab', () => {
      const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

      expect(consoleView.getActiveTab()).toBe('crt');
      expect(consoleView.getUnreadErrorCount()).toBe(0);

      consoleView.log('Compiler Error: line 5', 'error');
      expect(consoleView.getUnreadErrorCount()).toBe(1);

      const badge = container.querySelector('#crt-log-unread-badge');
      expect(badge!.style.display).not.toBe('none');
      expect(badge!.textContent).toBe('1');

      consoleView.log('Runtime Error: segment fault', 'error');
      expect(consoleView.getUnreadErrorCount()).toBe(2);
      expect(badge!.textContent).toBe('2');

      errSpy.mockRestore();
    });

    it('non-error levels (info, warn, stdout, port) do NOT increment unread badge', () => {
      const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

      consoleView.log('Info event', 'info');
      consoleView.log('Warning event', 'warn');
      consoleView.appendStdout('stdout data');
      consoleView.log('Port event', 'port');

      expect(consoleView.getUnreadErrorCount()).toBe(0);
      const badge = container.querySelector('#crt-log-unread-badge');
      expect(badge!.style.display).toBe('none');

      logSpy.mockRestore();
      warnSpy.mockRestore();
    });

    it('resets unread error count and hides badge when switching to logs tab', () => {
      const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

      consoleView.log('Error 1', 'error');
      consoleView.log('Error 2', 'error');
      expect(consoleView.getUnreadErrorCount()).toBe(2);

      // User switches to logs tab
      consoleView.switchTab('logs');
      expect(consoleView.getUnreadErrorCount()).toBe(0);

      const badge = container.querySelector('#crt-log-unread-badge');
      expect(badge!.style.display).toBe('none');
      expect(badge!.textContent).toBe('0');

      errSpy.mockRestore();
    });

    it('does not increment unread count if user is already on logs tab', () => {
      const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

      consoleView.switchTab('logs');
      expect(consoleView.getActiveTab()).toBe('logs');

      consoleView.log('Realtime log error', 'error');
      expect(consoleView.getUnreadErrorCount()).toBe(0);

      errSpy.mockRestore();
    });

    it('auto-switches to logs tab on critical error or when autoSwitchOnError is true', () => {
      const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

      // 1. Critical flag parameter
      consoleView.switchTab('crt');
      expect(consoleView.getActiveTab()).toBe('crt');

      consoleView.log('[KRİTİK] CPU Panic: Hardware Fault', 'error', true);
      expect(consoleView.getActiveTab()).toBe('logs');

      // 2. autoSwitchOnError config
      consoleView.switchTab('crt');
      consoleView.setAutoSwitchOnError(true);
      consoleView.log('Any error triggers auto-switch', 'error');
      expect(consoleView.getActiveTab()).toBe('logs');

      errSpy.mockRestore();
    });
  });

  // ==========================================================================
  // 5. Diagnostic Log Filtering
  // ==========================================================================
  describe('5. Diagnostic Filtering', () => {
    beforeEach(() => {
      const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
      const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

      consoleView.log('POST success', 'success');
      consoleView.log('General info', 'info');
      consoleView.log('Clock warning', 'warn');
      consoleView.log('Divide overflow', 'error');
      consoleView.log('[OUT 0x61]', 'port');
      consoleView.appendStdout('output string');

      logSpy.mockRestore();
      warnSpy.mockRestore();
      errSpy.mockRestore();
    });

    it('updates filter button counts dynamically', () => {
      const btnAll = container.querySelector('button[data-filter="all"]');
      const btnErr = container.querySelector('button[data-filter="error"]');
      const btnWarn = container.querySelector('button[data-filter="warn"]');
      const btnSys = container.querySelector('button[data-filter="system"]');
      const btnIo = container.querySelector('button[data-filter="io"]');

      expect(btnAll?.textContent).toContain('6');
      expect(btnErr?.textContent).toContain('1');
      expect(btnWarn?.textContent).toContain('1');
      expect(btnSys?.textContent).toContain('2'); // success + info
      expect(btnIo?.textContent).toContain('2'); // port + stdout
    });

    it('filters log rows in DOM when filter button is clicked', () => {
      const btnErr = container.querySelector('button[data-filter="error"]');
      btnErr?.click();

      const logList = container.querySelector('[data-crt-pane="journal-list"]');
      expect(logList?.innerHTML).toContain('Divide overflow');
      expect(logList?.innerHTML).not.toContain('Clock warning');
      expect(logList?.innerHTML).not.toContain('General info');

      const btnAll = container.querySelector('button[data-filter="all"]');
      btnAll?.click();
      expect(logList?.innerHTML).toContain('Divide overflow');
      expect(logList?.innerHTML).toContain('Clock warning');
      expect(logList?.innerHTML).toContain('General info');
    });
  });

  // ==========================================================================
  // 6. Log Clearing & Controls
  // ==========================================================================
  describe('6. Log Clearing & Controls', () => {
    it('clears in-memory logs and resets list on clearLogs()', () => {
      const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
      consoleView.log('Log A', 'info');
      consoleView.log('Log B', 'info');
      expect(consoleView.getLogs().length).toBe(2);

      consoleView.clearLogs();
      expect(consoleView.getLogs().length).toBe(0);

      const logList = container.querySelector('[data-crt-pane="journal-list"]');
      expect(logList?.innerHTML).toContain('Kayıtlı günlük girdisi bulunmuyor');
      logSpy.mockRestore();
    });

    it('clears logs when #btn-clear-logs is clicked', () => {
      const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
      consoleView.log('Log entry', 'info');

      const clearLogsBtn = container.querySelector('#btn-clear-logs');
      clearLogsBtn?.click();

      expect(consoleView.getLogs().length).toBe(0);
      logSpy.mockRestore();
    });

    it('header #btn-console-clear clears logs on logs tab and CRT screen on crt tab', () => {
      const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
      consoleView.log('Test log', 'info');

      // On logs tab -> clears logs
      consoleView.switchTab('logs');
      const headerClearBtn = container.querySelector('#btn-console-clear');
      headerClearBtn?.click();
      expect(consoleView.getLogs().length).toBe(0);

      // On crt tab -> clears VRAM
      consoleView.switchTab('crt');
      memory.data[0xB8000] = 0x55;
      headerClearBtn?.click();
      expect(memory.data[0xB8000]).toBe(0x20); // reset to space

      logSpy.mockRestore();
    });
  });

  // ==========================================================================
  // 7. Bounded Buffer & Ring Buffer
  // ==========================================================================
  describe('7. Bounded Buffer & Ring Buffer', () => {
    it('bounds log history to 1000 items to avoid memory bloat', () => {
      const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});

      for (let i = 0; i < 1050; i++) {
        consoleView.log(`Entry #${i}`, 'info');
      }

      const logs = consoleView.getLogs();
      expect(logs.length).toBe(1000);
      expect(logs[logs.length - 1].text).toBe('Entry #1049');
      expect(logs[0].text).toBe('Entry #50');

      logSpy.mockRestore();
    });
  });

  // ==========================================================================
  // 8. Live Editor Diagnostics Integration
  // ==========================================================================
  describe('8. Live Editor Diagnostics Integration', () => {
    it('hides live diagnostics panel when there are no errors and displays clickable errors when present', () => {
      const diagBox = container.querySelector('#crt-live-diagnostics');
      const diagList = container.querySelector('[data-crt-pane="diagnostics-list"]');
      const badge = container.querySelector('#crt-log-unread-badge');

      // Initially hidden with no errors
      consoleView.setLiveDiagnostics([], 'main.asm');
      expect(diagBox?.style.display).toBe('none');
      expect(badge?.style.display).toBe('none');

      // Populate live syntax errors
      consoleView.setLiveDiagnostics([
        { line: 3, message: "Bilinmeyen komut 'MVO' satır: 3" },
        { line: 5, message: 'Operand boyutları uyuşmuyor, satır: 5' }
      ], 'main.asm');

      expect(consoleView.getLiveDiagnostics().length).toBe(2);
      expect(diagBox?.style.display).toBe('flex');
      expect(diagList?.innerHTML).toContain('Satır 3');
      expect(diagList?.innerHTML).toContain('[main.asm]');
      expect(diagList?.innerHTML).toContain('Operand boyutları uyuşmuyor');
      expect(badge?.style.display).toBe('inline-block');
      expect(badge?.textContent).toBe('2');

      // Clearing errors hides panel and badge again
      consoleView.setLiveDiagnostics([], 'main.asm');
      expect(diagBox?.style.display).toBe('none');
      expect(badge?.style.display).toBe('none');
    });
  });
});
