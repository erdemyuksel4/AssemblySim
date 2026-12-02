import { icon } from './icons.js';

/**
 * Grafik modu (13h) penceresi (T-7).
 * Program çizim moduna geçince açılan, modal olmayan, sürüklenebilir ve
 * köşesinden boyutlandırılabilir pencere. Açıkken IDE kullanılmaya devam eder
 * (adım adım çalıştırırken yazmaçlar ve bellek izlenebilir).
 * Konum ve boyut izleyicinin tarayıcısında hatırlanır.
 */

const RECT_KEY = 'asm-gfx-window-rect';
const MIN_W = 320;
const MIN_H = 240;

interface Rect { x: number; y: number; w: number; h: number; }

function readRect(): Rect | null {
  try {
    const raw = localStorage.getItem(RECT_KEY);
    if (!raw) return null;
    const r = JSON.parse(raw) as Rect;
    return [r.x, r.y, r.w, r.h].every((n) => Number.isFinite(n)) ? r : null;
  } catch {
    return null;
  }
}

function writeRect(r: Rect): void {
  try {
    localStorage.setItem(RECT_KEY, JSON.stringify(r));
  } catch {
    /* depolama kapalı */
  }
}

export interface GraphicsWindowOptions {
  /** Kullanıcı pencereyi kapattığında. */
  onClose?: () => void;
}

export class GraphicsWindow {
  private root: HTMLElement;
  private body: HTMLElement;
  private infoEl: HTMLElement;
  private open = false;
  private onClose?: () => void;

  constructor(opts: GraphicsWindowOptions = {}) {
    this.onClose = opts.onClose;

    this.root = document.createElement('section');
    this.root.className = 'gfx-window';
    this.root.hidden = true;
    this.root.setAttribute('role', 'dialog');
    this.root.setAttribute('aria-modal', 'false');
    this.root.setAttribute('aria-label', 'Grafik ekranı');
    this.root.innerHTML = `
      <header class="gfx-window-header" title="Taşımak için sürükleyin">
        <span class="gfx-window-dot" aria-hidden="true"></span>
        <span class="gfx-window-title">Grafik ekranı</span>
        <span class="gfx-window-info">320×200 · 256 renk (13h)</span>
        <span class="gfx-window-spacer"></span>
        <button type="button" class="gfx-window-btn" data-act="fit" title="Varsayılan boyut ve konum" aria-label="Varsayılan boyut ve konum">${icon('reset', { size: 14 })}</button>
        <button type="button" class="gfx-window-btn" data-act="full" title="Tam ekran" aria-label="Tam ekran"><svg class="ui-icon" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"/></svg></button>
        <button type="button" class="gfx-window-btn" data-act="close" title="Kapat (terminalden yeniden açılabilir)" aria-label="Kapat">${icon('close', { size: 14 })}</button>
      </header>
      <div class="gfx-window-body"></div>
      <div class="gfx-window-grip" aria-hidden="true"></div>
    `;
    this.body = this.root.querySelector('.gfx-window-body') as HTMLElement;
    this.infoEl = this.root.querySelector('.gfx-window-info') as HTMLElement;
    document.body.appendChild(this.root);

    this.bindHeader();
    this.bindResize();
    this.root.querySelector('[data-act="close"]')?.addEventListener('click', () => this.close(true));
    this.root.querySelector('[data-act="fit"]')?.addEventListener('click', () => this.applyRect(this.defaultRect(), true));
    this.root.querySelector('[data-act="full"]')?.addEventListener('click', () => {
      this.body.requestFullscreen?.().catch(() => { /* tarayıcı reddetti */ });
    });
    window.addEventListener('resize', () => {
      if (this.open) this.applyRect(this.currentRect(), false);
    });
  }

  isOpen(): boolean {
    return this.open;
  }

  setInfo(text: string): void {
    this.infoEl.textContent = text;
  }

  /** İçeriği (grafik ekranı) pencereye taşır ve gösterir. */
  show(content: HTMLElement): void {
    if (content.parentNode !== this.body) this.body.appendChild(content);
    if (!this.open) {
      this.open = true;
      this.root.hidden = false;
      this.applyRect(readRect() ?? this.defaultRect(), false);
    }
  }

  /** Pencereyi gizler; içeriği geri yerleştirmek çağıranın işidir. */
  close(byUser = false): void {
    if (!this.open) return;
    this.open = false;
    this.root.hidden = true;
    if (document.fullscreenElement === this.body) void document.exitFullscreen?.();
    if (byUser) this.onClose?.();
  }

  private defaultRect(): Rect {
    // Yazmaç/bellek sütununu kapatmamak için editör alanının sağ üst köşesine yerleş
    const w = Math.max(MIN_W, Math.min(480, Math.round(window.innerWidth * 0.34)));
    const h = Math.round(w * 0.75) + 36;
    const editor = document.querySelector('.editor-section')?.getBoundingClientRect();
    if (editor && editor.width > w) {
      return { x: editor.right - w - 16, y: editor.top + 48, w, h };
    }
    return { x: window.innerWidth - w - 24, y: 56, w, h };
  }

  private currentRect(): Rect {
    const r = this.root.getBoundingClientRect();
    return { x: r.left, y: r.top, w: r.width, h: r.height };
  }

  private applyRect(r: Rect, persist: boolean): void {
    const w = Math.max(MIN_W, Math.min(r.w, window.innerWidth - 16));
    const h = Math.max(MIN_H, Math.min(r.h, window.innerHeight - 16));
    const x = Math.max(8, Math.min(r.x, window.innerWidth - w - 8));
    const y = Math.max(8, Math.min(r.y, window.innerHeight - h - 8));
    Object.assign(this.root.style, { left: `${x}px`, top: `${y}px`, width: `${w}px`, height: `${h}px` });
    if (persist) writeRect({ x, y, w, h });
  }

  private drag(e: PointerEvent, el: HTMLElement, onMove: (dx: number, dy: number, start: Rect) => void): void {
    e.preventDefault();
    const start = this.currentRect();
    const sx = e.clientX;
    const sy = e.clientY;
    el.setPointerCapture(e.pointerId);
    this.root.classList.add('is-dragging');
    const move = (ev: PointerEvent) => onMove(ev.clientX - sx, ev.clientY - sy, start);
    const up = (ev: PointerEvent) => {
      if (el.hasPointerCapture(ev.pointerId)) el.releasePointerCapture(ev.pointerId);
      this.root.classList.remove('is-dragging');
      el.removeEventListener('pointermove', move);
      el.removeEventListener('pointerup', up);
      el.removeEventListener('pointercancel', up);
      writeRect(this.currentRect());
    };
    el.addEventListener('pointermove', move);
    el.addEventListener('pointerup', up);
    el.addEventListener('pointercancel', up);
  }

  private bindHeader(): void {
    const header = this.root.querySelector('.gfx-window-header') as HTMLElement;
    header.addEventListener('pointerdown', (e) => {
      if ((e.target as HTMLElement).closest('button')) return;
      this.drag(e, header, (dx, dy, s) => this.applyRect({ ...s, x: s.x + dx, y: s.y + dy }, false));
    });
    header.addEventListener('dblclick', (e) => {
      if ((e.target as HTMLElement).closest('button')) return;
      this.applyRect(this.defaultRect(), true);
    });
  }

  private bindResize(): void {
    const grip = this.root.querySelector('.gfx-window-grip') as HTMLElement;
    grip.addEventListener('pointerdown', (e) => {
      this.drag(e, grip, (dx, dy, s) => this.applyRect({ ...s, w: s.w + dx, h: s.h + dy }, false));
    });
  }
}
