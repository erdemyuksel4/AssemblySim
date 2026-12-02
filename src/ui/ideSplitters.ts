/**
 * IDE ayırıcıları (T-7).
 * - Sütun ayırıcı: sol (Editör/Monitör) ve sağ (Yazmaçlar/Bellek) sütun genişlik oranı.
 * - Satır ayırıcı: her sütundaki iki widget arasındaki yükseklik oranı.
 * Yalnızca `.main-layout.ide-fill` (geniş ekran, 2 sütunlu ön ayarlar) etkindir; görünürlük CSS ile yönetilir.
 * Oranlar izleyicinin tarayıcısında (localStorage) hatırlanır; okunamazsa varsayılanlar kullanılır.
 */

const COL_KEY = 'asm-ide-col-ratio';
const PANEL_KEY = 'asm-ide-panel-height';
const MEM_KEY = 'asm-ide-memory-height';
const PANEL_MIN = 120;
const MEM_MIN = 90;
const ROW_KEY_PREFIX = 'asm-ide-row-ratio:';

const COL_MIN = 0.3;
const COL_MAX = 0.75;
const ROW_MIN = 0.15;
const ROW_MAX = 0.85;

/** Ön ayarlar arasında ekranı dolduran (2 sütunlu) düzenler. */
export const FILL_LAYOUT_PRESETS = new Set(['standard', 'tabbed-crt', 'focus-basic']);

function readNumber(key: string): number | null {
  try {
    const raw = localStorage.getItem(key);
    if (raw === null) return null;
    const n = Number(raw);
    return Number.isFinite(n) ? n : null;
  } catch {
    return null;
  }
}

function writeNumber(key: string, value: number | null): void {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, value.toFixed(4));
  } catch {
    /* depolama kapalıysa sessizce geç */
  }
}

const clamp = (v: number, min: number, max: number) => Math.max(min, Math.min(max, v));

function isWidgetVisible(el: Element | null): el is HTMLElement {
  if (!(el instanceof HTMLElement) || !el.classList.contains('ide-widget')) return false;
  if (el.classList.contains('is-closed') || el.classList.contains('is-collapsed')) return false;
  if (el.style.display === 'none') return false;
  // Konsol paneli gizlendiğinde (focus-basic) widget de boş kalır
  if (el.id === 'ide-widget-console' && el.closest('.main-layout')?.classList.contains('console-hidden')) return false;
  return true;
}

export class IdeSplitters {
  private layout: HTMLElement;
  private colSplitter: HTMLElement;
  private panelSplitter: HTMLElement;
  private rowSplitters: HTMLElement[] = [];

  constructor(layout: HTMLElement) {
    this.layout = layout;

    this.colSplitter = document.createElement('div');
    this.colSplitter.className = 'ide-col-splitter';
    this.colSplitter.setAttribute('role', 'separator');
    this.colSplitter.setAttribute('aria-orientation', 'vertical');
    this.colSplitter.title = 'Sütun genişliğini ayarlamak için sürükleyin (çift tık: sıfırla)';
    layout.appendChild(this.colSplitter);
    this.setupColumnDrag();

    const savedCol = readNumber(COL_KEY);
    if (savedCol !== null) this.applyColumnRatio(clamp(savedCol, COL_MIN, COL_MAX));

    // Alt panel (terminal) yüksekliği
    this.panelSplitter = document.createElement('div');
    this.panelSplitter.className = 'ide-panel-splitter';
    this.panelSplitter.setAttribute('role', 'separator');
    this.panelSplitter.setAttribute('aria-orientation', 'horizontal');
    this.panelSplitter.title = 'Terminal paneli yüksekliğini ayarlamak için sürükleyin (çift tık: sıfırla)';
    layout.appendChild(this.panelSplitter);
    this.setupPanelDrag();
    const savedPanel = readNumber(PANEL_KEY);
    if (savedPanel !== null) this.layout.style.setProperty('--ide-panel-h', `${Math.max(PANEL_MIN, savedPanel)}px`);

    // Bellek paneli yüksekliği (varsayılan ~10 satır)
    this.setupMemoryResizer();

    // Editör sütunundaki widget'lar arası ayırıcı (widget'lar sürüklenip aynı sütuna konursa)
    for (const section of Array.from(layout.querySelectorAll<HTMLElement>(':scope > .editor-section'))) {
      const splitter = document.createElement('div');
      splitter.className = 'ide-row-splitter';
      splitter.setAttribute('role', 'separator');
      splitter.setAttribute('aria-orientation', 'horizontal');
      splitter.title = 'Panel yüksekliğini ayarlamak için sürükleyin (çift tık: sıfırla)';
      splitter.dataset.section = section.classList.contains('cpu-section') ? 'cpu' : 'editor';
      // İlk widget'tan hemen sonra yerleştir
      const firstWidget = section.querySelector(':scope > .ide-widget');
      section.insertBefore(splitter, firstWidget ? firstWidget.nextSibling : null);
      this.rowSplitters.push(splitter);
      this.setupRowDrag(splitter);
    }

    this.refresh();
  }

  /** Widget kapatma/küçültme/yer değiştirme veya düzen değişiminden sonra çağrılır. */
  refresh(): void {
    for (const splitter of this.rowSplitters) {
      const section = splitter.parentElement;
      if (!section) continue;
      const prev = splitter.previousElementSibling;
      const next = splitter.nextElementSibling;
      const widgets = Array.from(section.querySelectorAll<HTMLElement>(':scope > .ide-widget'));
      const bothVisible = isWidgetVisible(prev) && isWidgetVisible(next);
      splitter.classList.toggle('is-hidden', !bothVisible);

      // Önce elle verilmiş boyutları temizle, sonra yalnızca iki widget görünürse uygula
      widgets.forEach((w) => { w.style.flex = ''; });
      if (!bothVisible) continue;

      const ratio = readNumber(ROW_KEY_PREFIX + (splitter.dataset.section ?? ''));
      if (ratio !== null) this.applyRowRatio(prev as HTMLElement, next as HTMLElement, clamp(ratio, ROW_MIN, ROW_MAX));
    }
  }

  private setupPanelDrag(): void {
    const splitter = this.panelSplitter;
    splitter.addEventListener('pointerdown', (e: PointerEvent) => {
      e.preventDefault();
      splitter.setPointerCapture(e.pointerId);
      splitter.classList.add('dragging');
      document.body.style.cursor = 'row-resize';
      document.body.style.userSelect = 'none';
      let last: number | null = null;
      const onMove = (ev: PointerEvent) => {
        const rect = this.layout.getBoundingClientRect();
        const max = Math.max(PANEL_MIN, rect.height - 220);
        last = Math.round(clamp(rect.bottom - ev.clientY - 6, PANEL_MIN, max));
        this.layout.style.setProperty('--ide-panel-h', `${last}px`);
      };
      const onUp = (ev: PointerEvent) => {
        if (splitter.hasPointerCapture(ev.pointerId)) splitter.releasePointerCapture(ev.pointerId);
        splitter.classList.remove('dragging');
        document.body.style.cursor = '';
        document.body.style.userSelect = '';
        splitter.removeEventListener('pointermove', onMove);
        splitter.removeEventListener('pointerup', onUp);
        splitter.removeEventListener('pointercancel', onUp);
        if (last !== null) writeNumber(PANEL_KEY, last);
      };
      splitter.addEventListener('pointermove', onMove);
      splitter.addEventListener('pointerup', onUp);
      splitter.addEventListener('pointercancel', onUp);
    });
    splitter.addEventListener('dblclick', () => {
      this.layout.style.removeProperty('--ide-panel-h');
      writeNumber(PANEL_KEY, null);
    });
  }

  /** Bellek ızgarasının altına tutamaç ekler; satır sayısı yüksekliğe uyar (MemoryView). */
  private setupMemoryResizer(): void {
    const body = this.layout.querySelector<HTMLElement>('#ide-widget-memory > .ide-widget-body');
    if (!body) return;
    const handle = document.createElement('div');
    handle.className = 'mem-resize-handle';
    handle.setAttribute('role', 'separator');
    handle.setAttribute('aria-orientation', 'horizontal');
    handle.title = 'Bellek paneli yüksekliğini ayarlamak için sürükleyin (çift tık: 10 satır)';
    handle.innerHTML = '<span></span>';
    body.appendChild(handle);

    const saved = readNumber(MEM_KEY);
    if (saved !== null) this.layout.style.setProperty('--mem-grid-h', `${Math.max(MEM_MIN, saved)}px`);

    handle.addEventListener('pointerdown', (e: PointerEvent) => {
      const grid = this.layout.querySelector<HTMLElement>('#memory-container .memory-grid-box');
      if (!grid) return;
      e.preventDefault();
      handle.setPointerCapture(e.pointerId);
      handle.classList.add('dragging');
      document.body.style.cursor = 'row-resize';
      document.body.style.userSelect = 'none';
      const startY = e.clientY;
      const startH = grid.getBoundingClientRect().height;
      let last: number | null = null;
      const onMove = (ev: PointerEvent) => {
        last = Math.round(clamp(startH + ev.clientY - startY, MEM_MIN, window.innerHeight * 0.8));
        this.layout.style.setProperty('--mem-grid-h', `${last}px`);
      };
      const onUp = (ev: PointerEvent) => {
        if (handle.hasPointerCapture(ev.pointerId)) handle.releasePointerCapture(ev.pointerId);
        handle.classList.remove('dragging');
        document.body.style.cursor = '';
        document.body.style.userSelect = '';
        handle.removeEventListener('pointermove', onMove);
        handle.removeEventListener('pointerup', onUp);
        handle.removeEventListener('pointercancel', onUp);
        if (last !== null) writeNumber(MEM_KEY, last);
      };
      handle.addEventListener('pointermove', onMove);
      handle.addEventListener('pointerup', onUp);
      handle.addEventListener('pointercancel', onUp);
    });
    handle.addEventListener('dblclick', () => {
      this.layout.style.removeProperty('--mem-grid-h');
      writeNumber(MEM_KEY, null);
    });
  }

  private applyColumnRatio(ratio: number): void {
    this.layout.style.setProperty('--ide-ratio', String(ratio));
    this.layout.style.setProperty('--ide-left', `${ratio}fr`);
    this.layout.style.setProperty('--ide-right', `${1 - ratio}fr`);
  }

  private resetColumnRatio(): void {
    this.layout.style.removeProperty('--ide-ratio');
    this.layout.style.removeProperty('--ide-left');
    this.layout.style.removeProperty('--ide-right');
  }

  private applyRowRatio(prev: HTMLElement, next: HTMLElement, ratio: number): void {
    prev.style.flex = `${ratio} 1 0px`;
    next.style.flex = `${1 - ratio} 1 0px`;
  }

  private setupColumnDrag(): void {
    const splitter = this.colSplitter;
    splitter.addEventListener('pointerdown', (e: PointerEvent) => {
      e.preventDefault();
      splitter.setPointerCapture(e.pointerId);
      splitter.classList.add('dragging');
      document.body.style.cursor = 'col-resize';
      document.body.style.userSelect = 'none';
      let last: number | null = null;

      const onMove = (ev: PointerEvent) => {
        const rect = this.layout.getBoundingClientRect();
        if (rect.width <= 0) return;
        last = clamp((ev.clientX - rect.left) / rect.width, COL_MIN, COL_MAX);
        this.applyColumnRatio(last);
      };
      const onUp = (ev: PointerEvent) => {
        if (splitter.hasPointerCapture(ev.pointerId)) splitter.releasePointerCapture(ev.pointerId);
        splitter.classList.remove('dragging');
        document.body.style.cursor = '';
        document.body.style.userSelect = '';
        splitter.removeEventListener('pointermove', onMove);
        splitter.removeEventListener('pointerup', onUp);
        splitter.removeEventListener('pointercancel', onUp);
        if (last !== null) writeNumber(COL_KEY, last);
      };
      splitter.addEventListener('pointermove', onMove);
      splitter.addEventListener('pointerup', onUp);
      splitter.addEventListener('pointercancel', onUp);
    });

    splitter.addEventListener('dblclick', () => {
      this.resetColumnRatio();
      writeNumber(COL_KEY, null);
    });
  }

  private setupRowDrag(splitter: HTMLElement): void {
    const key = ROW_KEY_PREFIX + (splitter.dataset.section ?? '');

    splitter.addEventListener('pointerdown', (e: PointerEvent) => {
      const prev = splitter.previousElementSibling as HTMLElement | null;
      const next = splitter.nextElementSibling as HTMLElement | null;
      if (!isWidgetVisible(prev) || !isWidgetVisible(next)) return;
      e.preventDefault();
      splitter.setPointerCapture(e.pointerId);
      splitter.classList.add('dragging');
      document.body.style.cursor = 'row-resize';
      document.body.style.userSelect = 'none';
      let last: number | null = null;

      const onMove = (ev: PointerEvent) => {
        const top = prev.getBoundingClientRect().top;
        const bottom = next.getBoundingClientRect().bottom;
        const total = bottom - top - splitter.getBoundingClientRect().height;
        if (total <= 0) return;
        last = clamp((ev.clientY - top) / total, ROW_MIN, ROW_MAX);
        this.applyRowRatio(prev, next, last);
      };
      const onUp = (ev: PointerEvent) => {
        if (splitter.hasPointerCapture(ev.pointerId)) splitter.releasePointerCapture(ev.pointerId);
        splitter.classList.remove('dragging');
        document.body.style.cursor = '';
        document.body.style.userSelect = '';
        splitter.removeEventListener('pointermove', onMove);
        splitter.removeEventListener('pointerup', onUp);
        splitter.removeEventListener('pointercancel', onUp);
        if (last !== null) writeNumber(key, last);
      };
      splitter.addEventListener('pointermove', onMove);
      splitter.addEventListener('pointerup', onUp);
      splitter.addEventListener('pointercancel', onUp);
    });

    splitter.addEventListener('dblclick', () => {
      writeNumber(key, null);
      this.refresh();
    });
  }
}
