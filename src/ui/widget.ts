import type { IdeWidgetId } from '../workspace/types.js';

export interface WidgetModeOption {
  id: string;
  label: string;
  description?: string;
}

export interface WidgetOptions {
  id: IdeWidgetId;
  title: string;
  icon?: string;
  modes?: WidgetModeOption[];
  defaultMode?: string;
  onModeChange?: (modeId: string) => void;
  onCollapseChange?: (collapsed: boolean) => void;
  onCloseChange?: (closed: boolean) => void;
}

export interface IdeWidget {
  readonly id: IdeWidgetId;
  getRootElement(): HTMLElement;
  getBodyElement(): HTMLElement;
  setMode(modeId: string, silent?: boolean): void;
  getMode(): string;
  setCollapsed(collapsed: boolean, silent?: boolean): void;
  isWidgetCollapsed(): boolean;
  setClosed(closed: boolean, silent?: boolean): void;
  isWidgetClosed(): boolean;
}

/**
 * Ortak IDE Widget temel sınıfı.
 * Tüm ana paneller (Editör, Konsol/CRT, Yazmaçlar, Bellek) bu sınıftan miras alır veya bu sınıfı sarmalar:
 * - Sürükle-bırak ile yer değiştirme (draggable header)
 * - Küçültme / Genişletme (— / ▢)
 * - Kapatma (×)
 * - 3 nokta (⋮) menüsü üzerinden widget modları arasında geçiş
 */
export class BaseWidget implements IdeWidget {
  readonly id: IdeWidgetId;
  protected title: string;
  protected icon: string;
  protected modes: WidgetModeOption[];
  protected currentMode: string;
  protected collapsed: boolean = false;
  protected closed: boolean = false;

  protected rootEl: HTMLElement;
  protected headerEl: HTMLElement;
  protected bodyEl: HTMLElement;
  private modeMenuOpen: boolean = false;

  private onModeChangeCb?: (modeId: string) => void;
  private onCollapseChangeCb?: (collapsed: boolean) => void;
  private onCloseChangeCb?: (closed: boolean) => void;

  constructor(parentEl: HTMLElement, options: WidgetOptions) {
    this.id = options.id;
    this.title = options.title;
    this.icon = options.icon ?? '🧩';
    this.modes = options.modes ?? [];
    this.currentMode = options.defaultMode ?? (this.modes[0]?.id ?? 'default');
    this.onModeChangeCb = options.onModeChange;
    this.onCollapseChangeCb = options.onCollapseChange;
    this.onCloseChangeCb = options.onCloseChange;

    this.rootEl = document.createElement('div');
    this.rootEl.className = 'ide-widget';
    this.rootEl.id = `ide-widget-${this.id}`;
    this.rootEl.setAttribute('data-widget-id', this.id);

    this.headerEl = document.createElement('div');
    this.headerEl.className = 'ide-widget-header';
    this.headerEl.setAttribute('draggable', 'true');

    this.bodyEl = document.createElement('div');
    this.bodyEl.className = 'ide-widget-body';

    this.rootEl.appendChild(this.headerEl);
    this.rootEl.appendChild(this.bodyEl);
    parentEl.appendChild(this.rootEl);

    this.renderHeader();
  }

  getRootElement(): HTMLElement {
    return this.rootEl;
  }

  getBodyElement(): HTMLElement {
    return this.bodyEl;
  }

  getTitle(): string {
    return this.title;
  }

  getIcon(): string {
    return this.icon;
  }

  getModes(): WidgetModeOption[] {
    return this.modes;
  }

  getMode(): string {
    return this.currentMode;
  }

  setMode(modeId: string, silent: boolean = false): void {
    if (this.modes.length > 0 && !this.modes.some((m) => m.id === modeId)) {
      return;
    }
    this.currentMode = modeId;
    this.modeMenuOpen = false;
    this.renderHeader();
    if (!silent) {
      this.onModeChangeCb?.(modeId);
    }
  }

  isWidgetCollapsed(): boolean {
    return this.collapsed;
  }

  setCollapsed(collapsed: boolean, silent: boolean = false): void {
    this.collapsed = collapsed;
    this.rootEl.classList.toggle('is-collapsed', collapsed);
    this.bodyEl.style.display = collapsed ? 'none' : '';
    this.renderHeader();
    if (!silent) {
      this.onCollapseChangeCb?.(collapsed);
    }
  }

  isWidgetClosed(): boolean {
    return this.closed;
  }

  getHeaderElement(): HTMLElement {
    return this.headerEl;
  }

  setClosed(closed: boolean, silent: boolean = false): void {
    this.closed = closed;
    this.rootEl.classList.toggle('is-closed', closed);
    this.rootEl.style.display = closed ? 'none' : '';
    this.modeMenuOpen = false;
    this.renderHeader();
    if (!silent) {
      this.onCloseChangeCb?.(closed);
    }
  }

  setOnModeChange(cb: (modeId: string) => void): void {
    this.onModeChangeCb = cb;
  }

  setOnCollapseChange(cb: (collapsed: boolean) => void): void {
    this.onCollapseChangeCb = cb;
  }

  setOnCloseChange(cb: (closed: boolean) => void): void {
    this.onCloseChangeCb = cb;
  }

  protected renderHeader(): void {
    const modeMenuItemsHtml = this.modes
      .map((m) => {
        const active = m.id === this.currentMode;
        return `
          <button type="button" class="ide-widget-mode-item ${active ? 'active' : ''}" data-mode-id="${this.escapeHtml(m.id)}" title="${this.escapeHtml(m.description || '')}">
            <span class="mode-check">${active ? '✓' : ''}</span>
            <span class="mode-label">${this.escapeHtml(m.label)}</span>
          </button>
        `;
      })
      .join('');

    const moreMenuHtml = this.modes.length > 0
      ? `
        <div class="ide-widget-more-wrap">
          <button type="button" class="ide-widget-action-btn widget-btn-more" title="Widget Modları" aria-label="Widget Modları">⋮</button>
          <div class="ide-widget-mode-menu ${this.modeMenuOpen ? 'open' : ''}">
            ${modeMenuItemsHtml}
          </div>
        </div>
      `
      : '';

    this.headerEl.innerHTML = `
      <div class="ide-widget-header-left" title="${this.escapeHtml(this.title)} — Sürükleyerek yerini değiştirin">
        <span class="ide-widget-drag-handle" aria-hidden="true">⋮⋮</span>
      </div>
      <div class="ide-widget-header-actions">
        ${moreMenuHtml}
      </div>
    `;

    this.bindHeaderEvents();
  }

  private bindHeaderEvents(): void {
    const moreBtn = this.headerEl.querySelector('.widget-btn-more');
    moreBtn?.addEventListener('click', (e) => {
      e.stopPropagation();
      this.modeMenuOpen = !this.modeMenuOpen;
      const menu = this.headerEl.querySelector('.ide-widget-mode-menu');
      menu?.classList.toggle('open', this.modeMenuOpen);
    });

    this.headerEl.querySelectorAll<HTMLButtonElement>('.ide-widget-mode-item').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const modeId = btn.getAttribute('data-mode-id');
        if (modeId) {
          this.setMode(modeId, false);
        }
      });
    });
  }

  private escapeHtml(str: string): string {
    return str
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }
}
