import { Memory } from '../cpu/memory.js';

export type LogLevel = 'info' | 'success' | 'warn' | 'error' | 'stdout' | 'port';

/** Günlük kaydının işaret ettiği kaynak satır (tıklayınca editörde oraya gidilir). */
export interface LogSource {
  line: number;
  fileId?: string;
}

export interface LogEntry {
  id: number;
  time: string; // HH:MM:SS
  level: LogLevel;
  text: string;
  source?: LogSource;
}

export interface ConsoleOptions {
  memory?: Memory;
  onInput?: (input: string) => void;
  onVideoModeChange?: (mode: number) => void;
  autoSwitchOnError?: boolean;
  onSelectDiagnosticLine?: (line: number) => void;
  /** Kaynak satırı olan bir günlük kaydına tıklandı. */
  onSelectSourceLine?: (line: number, fileId?: string) => void;
  onRequestFocusCrtTab?: () => void;
  /** Metin (03h) ↔ grafik (13h) modu arasında geçildiğinde çağrılır. */
  onDisplayModeChange?: (mode: number) => void;
  /** Terminal panelindeki "Grafik ekranını göster" düğmesi. */
  onRequestGraphicsWindow?: () => void;
  /**
   * CRT ekranı (metin terminali ya da grafik ekranı) odaktayken basılan/bırakılan tuş.
   * true dönerse tuş programa iletilmiş sayılır (tarayıcı varsayılanı engellenir).
   */
  onScreenKey?: (e: KeyboardEvent, release: boolean) => boolean;
}

export interface LiveDiagnosticItem {
  line: number;
  message: string;
  fileName?: string;
}

export interface CanvasPixelChange {
  time: string;
  x: number;
  y: number;
  colorIdx: number;
  hexColor: string;
  rgbStr: string;
  physHex: string;
  offset: number;
}

// Standart 16-Renk CGA / RGB Paleti
const CGA_PALETTE = [
  '#000000', '#0000aa', '#00aa00', '#00aaaa',
  '#aa0000', '#aa00aa', '#aa5500', '#aaaaaa',
  '#555555', '#5555ff', '#55ff55', '#55ffff',
  '#ff5555', '#ff55ff', '#ffff55', '#ffffff'
];

// Standart 256-Renk VGA/DAC Paleti (Mode 13h - 320x200)
const VGA_256_RGB: [number, number, number][] = (() => {
  const palette: [number, number, number][] = [];
  const cgaHex = [
    0x000000, 0x0000aa, 0x00aa00, 0x00aaaa,
    0xaa0000, 0xaa00aa, 0xaa5500, 0xaaaaaa,
    0x555555, 0x5555ff, 0x55ff55, 0x55ffff,
    0xff5555, 0xff55ff, 0xffff55, 0xffffff
  ];
  for (const h of cgaHex) {
    palette.push([(h >> 16) & 0xff, (h >> 8) & 0xff, h & 0xff]);
  }
  for (let i = 0; i < 16; i++) {
    const val = Math.round((i / 15) * 255);
    palette.push([val, val, val]);
  }
  for (let r = 0; r < 6; r++) {
    for (let g = 0; g < 6; g++) {
      for (let b = 0; b < 6; b++) {
        palette.push([Math.round((r / 5) * 255), Math.round((g / 5) * 255), Math.round((b / 5) * 255)]);
      }
    }
  }
  while (palette.length < 256) {
    palette.push([0, 0, 0]);
  }
  return palette;
})();

/**
 * 100% Gerçek Canvas CRT Monitör (HTML Spans Yok, crt-row Yok)
 * Ekran daima DOM'da var olan <canvas id="myCanvas" width="800" height="600"> tuvalidir.
 * - Metin Modu (03h): 0xB8000 VRAM alanını ve donanımsal imleci doğrudan tuvale rasterize eder.
 * - Grafik Modu (13h): 0xA0000 VRAM alanını (320x200) doğrudan 800x600 tuvale keskin pikselleştirir.
 */
export class ConsoleView {
  private container: HTMLElement;
  private memory: Memory;
  private onInput?: (input: string) => void;
  private onVideoModeChange?: (mode: number) => void;
  private onDisplayModeChange?: (mode: number) => void;
  private onRequestGraphicsWindow?: () => void;
  private onScreenKey?: (e: KeyboardEvent, release: boolean) => boolean;
  private isWaiting: boolean = false;

  // Terminal görünümü (metin modu) ve dışarı taşınabilir grafik ekranı
  private screenWrapperEl: HTMLElement | null = null;
  private canvasEl: HTMLCanvasElement | null = null;
  private lastDisplayMode: number | null = null;
  private lastTerminalKey = '';
  private terminalFollow = true;

  // Donanımsal imleç yanıp sönme (blink) durumu ve VGA Raster Tarayıcı (60 Hz)
  private cursorBlink: boolean = true;
  private blinkTimer: ReturnType<typeof setInterval> | null = null;
  private vgaScanTimer: ReturnType<typeof setInterval> | null = null;
  private lastVramHash: number = 0;
  public vgaScanCount: number = 0;

  // Çizim tamponları (320x200 VRAM -> 800x600 Keskin Canvas)
  private canvasCtx: CanvasRenderingContext2D | null = null;
  private offscreenCanvas: HTMLCanvasElement | null = null;
  private offscreenCtx: CanvasRenderingContext2D | null = null;
  private offscreenImgData: ImageData | null = null;

  // Render optimizasyonu (requestAnimationFrame)
  private vramDirty: boolean = false;
  private animFrameId: number | null = null;

  // Canvas Tanılama ve Değişiklik Takip Sistemi
  private canvasHistory: CanvasPixelChange[] = [];
  private lastPixelChange: CanvasPixelChange | null = null;
  private recentChangeCount: number = 0;
  private bulkTimer: ReturnType<typeof setTimeout> | null = null;
  private activePixelCount: number = 0;
  private isHistoryOpen: boolean = false;
  private currentMonitorSize: 'normal' | 'large' | 'huge' = 'large';
  private errorState: string | null = null;

  // Sekme ve Tanılama Günlük Akışı (Milestone M3)
  private activeTab: 'crt' | 'logs' = 'crt';
  private logs: LogEntry[] = [];
  private nextLogId: number = 1;
  private unreadCount: number = 0;
  private activeLogFilter: 'all' | 'error' | 'warn' | 'system' | 'io' = 'all';
  private autoScrollLogs: boolean = true;
  public autoSwitchOnError: boolean = false;
  private liveDiagnostics: LiveDiagnosticItem[] = [];
  private onSelectDiagnosticLine?: (line: number) => void;
  private onSelectSourceLine?: (line: number, fileId?: string) => void;
  private onRequestFocusCrtTab?: () => void;

  // Canlı DOM Taşımalı Editör Sekmesi (CRT External Tab Mount)
  private crtViewEl: HTMLElement | null = null;
  private externalMountEl: HTMLElement | null = null;

  constructor(container: HTMLElement, options?: ConsoleOptions) {
    this.container = container;
    this.memory = options?.memory ?? new Memory();
    this.onInput = options?.onInput;
    this.onVideoModeChange = options?.onVideoModeChange;
    this.autoSwitchOnError = options?.autoSwitchOnError ?? false;
    this.onSelectDiagnosticLine = options?.onSelectDiagnosticLine;
    this.onSelectSourceLine = options?.onSelectSourceLine;
    this.onRequestFocusCrtTab = options?.onRequestFocusCrtTab;
    this.onDisplayModeChange = options?.onDisplayModeChange;
    this.onRequestGraphicsWindow = options?.onRequestGraphicsWindow;
    this.onScreenKey = options?.onScreenKey;

    this.render();
    this.startBlinkTimer();
  }

  /**
   * CRT görünümü sekmede taşınmış olsa bile hem [data-crt-pane="monitor"] hem #console-container üzerinde arama yapar.
   */
  private queryCrt<T extends HTMLElement = HTMLElement>(selector: string): T | null {
    if (this.crtViewEl) {
      if (typeof this.crtViewEl.matches === 'function' && this.crtViewEl.matches(selector)) {
        return this.crtViewEl as unknown as T;
      }
      const inCrt = this.crtViewEl.querySelector?.(selector) as T | null;
      if (inCrt) return inCrt;
    }
    return (this.container?.querySelector?.(selector) as T | null) ?? null;
  }

  isCrtMountedExternally(): boolean {
    return this.externalMountEl !== null;
  }

  mountCrtToExternalTab(mountEl: HTMLElement): void {
    const crtEl = (this.crtViewEl || this.container?.querySelector?.('[data-crt-pane="monitor"]')) as HTMLElement | null;
    if (!crtEl || !mountEl) return;

    this.crtViewEl = crtEl;
    this.externalMountEl = mountEl;

    // Sekmede her zaman görünür ve esnek yerleşimli tut
    crtEl.style.display = 'flex';
    crtEl.classList?.remove?.('hidden');
    crtEl.classList?.add?.('active');
    crtEl.classList?.add?.('crt-mounted-in-tab');

    // Birebir aynı DOM düğümünü (#myCanvas dahil) kopyalamadan taşı
    mountEl.appendChild(crtEl);

    // Alt konsol kutusunu kompakt günlük görünümüne geçir
    const logsView = this.container?.querySelector?.('[data-crt-pane="journal"]') as HTMLElement | null;
    if (logsView) {
      logsView.style.display = 'flex';
      logsView.classList?.remove?.('hidden');
      logsView.classList?.add?.('active');
    }
    const consoleBox = this.container?.querySelector?.('.console-box') as HTMLElement | null;
    consoleBox?.classList?.add?.('crt-detached-mode');

    const btnCrt = this.container?.querySelector?.('#btn-tab-crt') as HTMLElement | null;
    const btnLogs = this.container?.querySelector?.('#btn-tab-logs') as HTMLElement | null;
    if (btnCrt) {
      btnCrt.classList?.remove?.('active');
    }
    if (btnLogs) {
      btnLogs.classList?.add?.('active');
    }

    this.renderLiveDiagnostics();
    this.renderFilteredLogs();
    this.refreshCrtScreen();
  }

  unmountCrtFromExternalTab(): void {
    if (!this.externalMountEl) return;
    const crtEl = this.crtViewEl;
    this.externalMountEl = null;

    const consoleBox = (this.container?.querySelector?.('.console-box') || this.container) as HTMLElement | null;
    const logsView = this.container?.querySelector?.('[data-crt-pane="journal"]') as HTMLElement | null;

    if (crtEl && consoleBox) {
      crtEl.classList?.remove?.('crt-mounted-in-tab');
      if (logsView && logsView.parentNode === consoleBox && typeof consoleBox.insertBefore === 'function') {
        consoleBox.insertBefore(crtEl, logsView);
      } else {
        consoleBox.appendChild(crtEl);
      }
    }

    consoleBox?.classList?.remove?.('crt-detached-mode');
    this.switchTab(this.activeTab);
  }

  /**
   * Doğrudan bağlı olduğu 1 MB fiziksel RAM tamponunu döner.
   */
  getMemoryData(): Uint8Array {
    return this.memory.data;
  }

  /**
   * BDA (0040:0049h) adresindeki donanımsal video modunu döner.
   */
  get videoMode(): number {
    return this.memory.data[0x0449] || 0x03;
  }

  /**
   * Video modunu BDA (0x0449) üzerinde günceller ve konsola raporlar.
   */
  setVideoMode(mode: number): void {
    const cleanMode = mode & 0xFF;
    this.memory.data[0x0449] = cleanMode;
    this.onVideoModeChange?.(cleanMode);

    if (typeof console !== 'undefined' && console.log) {
      console.log(
        `%c[CANVAS VİDEO MODU]%c Mod değişti -> 0x${cleanMode.toString(16).toUpperCase().padStart(2, '0')} (${cleanMode === 0x13 ? 'Mode 13h (320x200 256 Renk Grafik)' : 'Mode 03h (80x25 Metin)'})`,
        'background: #8b5cf6; color: white; padding: 2px 6px; border-radius: 3px; font-weight: bold; font-size: 11px;',
        'color: #c084fc; font-family: monospace; font-size: 11px;'
      );
    }

    this.vramDirty = true;
    this.refreshCrtScreen();
  }

  /**
   * VRAM'e yazılan her baytı yakalayıp analiz eder ve raporlar.
   */
  recordVramChange(phys: number, val: number): void {
    // 0xA0000 - 0xAFA00 Mode 13h Grafik VRAM Alanı (64,000 bayt)
    if (phys >= 0xA0000 && phys < 0xA0000 + 64000) {
      const offset = phys - 0xA0000;
      const x = offset % 320;
      const y = Math.floor(offset / 320);
      const colorIdx = val & 0xFF;
      const [r, g, b] = VGA_256_RGB[colorIdx] || [0, 0, 0];
      const hexColor = colorIdx.toString(16).toUpperCase().padStart(2, '0');
      const rgbStr = `rgb(${r}, ${g}, ${b})`;
      const physHex = phys.toString(16).toUpperCase().padStart(5, '0');

      const changeRecord: CanvasPixelChange = {
        time: new Date().toLocaleTimeString(),
        x,
        y,
        colorIdx,
        hexColor,
        rgbStr,
        physHex,
        offset
      };

      this.lastPixelChange = changeRecord;
      this.canvasHistory.unshift(changeRecord);
      if (this.canvasHistory.length > 50) {
        this.canvasHistory.pop();
      }

      // 1. Tarayıcı Konsolu (DevTools Console) Raporlaması
      if (typeof console !== 'undefined' && console.log) {
        if (this.recentChangeCount < 30) {
          console.log(
            `%c[CANVAS DEĞİŞİKLİĞİ]%c (X: ${x}, Y: ${y}) pikseline 0x${hexColor} (${rgbStr}) yazıldı | Adres: 0x${physHex} | Ofset: ${offset}`,
            'background: #0284c7; color: #ffffff; padding: 2px 6px; border-radius: 3px; font-weight: bold; font-size: 11px;',
            'color: #38bdf8; font-family: monospace; font-size: 11px;'
          );
        }
      }

      // Çok hızlı döngülerde toplu özet log
      this.recentChangeCount++;
      if (!this.bulkTimer && typeof setTimeout !== 'undefined') {
        this.bulkTimer = setTimeout(() => {
          if (this.recentChangeCount > 30 && typeof console !== 'undefined' && console.log) {
            console.log(
              `%c[CANVAS TOPLU ÇİZİM]%c Toplam ${this.recentChangeCount} piksel değişikliği yapıldı. Son piksel: (X: ${this.lastPixelChange?.x}, Y: ${this.lastPixelChange?.y}) Renk: 0x${this.lastPixelChange?.hexColor}`,
              'background: #10b981; color: white; padding: 2px 6px; border-radius: 3px; font-weight: bold; font-size: 11px;',
              'color: #34d399; font-family: monospace; font-size: 11px;'
            );
          }
          this.recentChangeCount = 0;
          this.bulkTimer = null;
        }, 80);
      }

      this.updateDiagBar();
    }
  }

  /**
   * UI üzerindeki canlı Canvas Tanılama Çubuğunu günceller.
   */
  private updateDiagBar(): void {
    if (!this.container && !this.crtViewEl) return;

    const lastChangeEl = this.queryCrt('#crt-diag-last-change');
    if (lastChangeEl) {
      if (this.lastPixelChange) {
        lastChangeEl.innerHTML = `<span style="color: #38bdf8;">(X: ${this.lastPixelChange.x}, Y: ${this.lastPixelChange.y})</span> &rarr; Renk: <span style="display:inline-block;width:9px;height:9px;background:${this.lastPixelChange.rgbStr};border:1px solid #475569;border-radius:2px;vertical-align:middle;margin:0 3px;"></span>0x${this.lastPixelChange.hexColor} <span style="color:#64748b;">@ 0x${this.lastPixelChange.physHex}</span>`;
      } else {
        lastChangeEl.textContent = 'Henüz çizim yapılmadı';
      }
    }

    const pixelCountEl = this.queryCrt('#crt-diag-pixel-count');
    if (pixelCountEl) {
      pixelCountEl.textContent = `Aktif Piksel: ${this.activePixelCount} / 64,000`;
    }

    const btnHistory = this.queryCrt('#btn-toggle-canvas-history');
    if (btnHistory) {
      btnHistory.textContent = `Geçmiş (${this.canvasHistory.length})`;
    }

    if (this.isHistoryOpen) {
      this.renderHistoryList();
    }
  }

  private renderHistoryList(): void {
    const listEl = this.queryCrt('[data-crt-pane="canvas-history-list"]');
    if (!listEl) return;

    if (this.canvasHistory.length === 0) {
      listEl.innerHTML = '<span style="color: #64748b; font-style: italic;">Kayıtlı çizim işlemi bulunmuyor.</span>';
      return;
    }

    let html = '';
    for (let i = 0; i < Math.min(25, this.canvasHistory.length); i++) {
      const item = this.canvasHistory[i];
      html += `
        <div style="display: flex; align-items: center; justify-content: space-between; padding: 2px 0; border-bottom: 1px solid #1e293b; color: #94a3b8;">
          <span>
            <span style="color: #38bdf8; font-weight: 600;">[${item.time}]</span>
            (X: ${item.x}, Y: ${item.y}) &rarr; Renk:
            <span style="display: inline-block; width: 9px; height: 9px; background: ${item.rgbStr}; border: 1px solid #475569; border-radius: 2px; vertical-align: middle; margin: 0 3px;"></span>
            <span style="color: #f8fafc; font-weight: 600;">0x${item.hexColor}</span>
          </span>
          <span style="color: #64748b;">0x${item.physHex} (Ofset: ${item.offset})</span>
        </div>
      `;
    }
    listEl.innerHTML = html;
  }

  /**
   * Doğrudan fiziksel VRAM'e (0xB8000) karakter ve öznitelik yazar.
   */
  writeStringToVram(row: number, col: number, text: string, attr: number = 0x07): void {
    for (let i = 0; i < text.length; i++) {
      if (col + i >= 80) break;
      const offset = 0xB8000 + (row * 80 + col + i) * 2;
      this.memory.data[offset] = text.charCodeAt(i);
      this.memory.data[offset + 1] = attr & 0xFF;
    }
    this.vramDirty = true;
    this.scheduleRender();
  }

  destroy(): void {
    if (this.blinkTimer !== null) {
      clearInterval(this.blinkTimer);
      this.blinkTimer = null;
    }
    if (this.vgaScanTimer !== null) {
      clearInterval(this.vgaScanTimer);
      this.vgaScanTimer = null;
    }
    if (this.animFrameId !== null && typeof cancelAnimationFrame !== 'undefined') {
      cancelAnimationFrame(this.animFrameId);
      this.animFrameId = null;
    }
    if (this.bulkTimer !== null) {
      clearTimeout(this.bulkTimer);
      this.bulkTimer = null;
    }
  }

  setOnInput(callback: (input: string) => void): void {
    this.onInput = callback;
  }

  /**
   * VGA Ekran Kartı Modülü Periyodik Tarayıcısı (Saniyede ~30-60 kez):
   * A0000h VRAM bölgesindeki renk verilerini okuyarak değişiklik olduğunda monitöre yansıtır.
   */
  scanVramFrame(): boolean {
    this.vgaScanCount++;
    const u32 = new Uint32Array(this.memory.data.buffer, 0xA0000, 16000);
    let hash = 2166136261;
    let hasNonZeroGraphics = false;
    for (let i = 0; i < 16000; i++) {
      const v = u32[i];
      if (v !== 0) {
        hasNonZeroGraphics = true;
        hash = Math.imul(hash ^ v, 16777619) ^ i;
      }
    }
    if (hasNonZeroGraphics && this.videoMode !== 0x13) {
      this.memory.data[0x0449] = 0x13;
    }
    if (hash !== this.lastVramHash) {
      this.lastVramHash = hash;
      this.refreshCrtScreen();
      return true;
    }
    return false;
  }

  private startBlinkTimer(): void {
    if (this.blinkTimer !== null) {
      clearInterval(this.blinkTimer);
      this.blinkTimer = null;
    }
    if (this.vgaScanTimer !== null) {
      clearInterval(this.vgaScanTimer);
      this.vgaScanTimer = null;
    }
    if (typeof setInterval === 'function') {
      this.blinkTimer = setInterval(() => {
        this.cursorBlink = !this.cursorBlink;
        if (this.videoMode !== 0x13) {
          this.refreshCrtScreen();
        }
      }, 500);

      // VGA Raster Scan (saniyede ~30 kez A0000h VRAM bölgesini tarar)
      this.vgaScanTimer = setInterval(() => {
        this.scanVramFrame();
      }, 33);
    }
  }

  /**
   * Aktif sekme adını döner ('crt' veya 'logs').
   */
  getActiveTab(): 'crt' | 'logs' {
    return this.activeTab;
  }

  /**
   * CRT Monitör ve Sistem & Hata Günlüğü sekmeleri arasında geçiş yapar.
   */
  switchTab(tab: 'crt' | 'logs'): void {
    this.activeTab = tab;
    if (this.externalMountEl) {
      if (tab === 'crt') {
        this.onRequestFocusCrtTab?.();
        this.refreshCrtScreen();
      } else {
        this.unreadCount = 0;
        this.refreshTabBadge();
        this.renderLiveDiagnostics();
        this.renderFilteredLogs();
        this.scrollLogsToBottom();
      }
      return;
    }

    const crtView = (this.crtViewEl || this.container.querySelector?.('[data-crt-pane="monitor"]')) as HTMLElement | null;
    const logsView = this.container.querySelector?.('[data-crt-pane="journal"]') as HTMLElement | null;
    const btnCrt = this.container.querySelector?.('#btn-tab-crt') as HTMLElement | null;
    const btnLogs = this.container.querySelector?.('#btn-tab-logs') as HTMLElement | null;

    if (tab === 'crt') {
      if (crtView) {
        crtView.style.display = 'flex';
        crtView.classList?.remove?.('hidden');
        crtView.classList?.add?.('active');
      }
      if (logsView) {
        logsView.style.display = 'none';
        logsView.classList?.remove?.('active');
        logsView.classList?.add?.('hidden');
      }
      if (btnCrt) {
        btnCrt.classList?.add?.('active');
      }
      if (btnLogs) {
        btnLogs.classList?.remove?.('active');
      }
      this.refreshCrtScreen();
    } else {
      if (crtView) {
        crtView.style.display = 'none';
        crtView.classList?.remove?.('active');
        crtView.classList?.add?.('hidden');
      }
      if (logsView) {
        logsView.style.display = 'flex';
        logsView.classList?.remove?.('hidden');
        logsView.classList?.add?.('active');
      }
      if (btnCrt) {
        btnCrt.classList?.remove?.('active');
      }
      if (btnLogs) {
        btnLogs.classList?.add?.('active');
      }
      // Günlük sekmesine geçildiğinde okunmamış hata sayacı sıfırlanır ve rozet güncellenir
      this.unreadCount = 0;
      this.refreshTabBadge();
      this.renderLiveDiagnostics();
      this.renderFilteredLogs();
      this.scrollLogsToBottom();
    }
  }

  /**
   * Editördeki canlı sözdizimi hatalarını Sistem & Hata Günlüğü sekmesine yansıtır.
   * Hata yoksa hiçbir "Hata yok" kutusu göstermez.
   */
  setLiveDiagnostics(errors: { line: number; message: string }[], fileName?: string): void {
    this.liveDiagnostics = (errors || []).map(err => ({
      line: err.line,
      message: err.message,
      fileName
    }));
    this.renderLiveDiagnostics();
    this.refreshTabBadge();
    this.updateFilterCounts();
  }

  getLiveDiagnostics(): LiveDiagnosticItem[] {
    return [...this.liveDiagnostics];
  }

  private refreshTabBadge(): void {
    const unreadBadge = this.container.querySelector?.('#crt-log-unread-badge') as HTMLElement | null;
    if (!unreadBadge) return;
    const total = this.unreadCount + this.liveDiagnostics.length;
    if (total > 0) {
      unreadBadge.style.display = 'inline-block';
      unreadBadge.textContent = total > 99 ? '99+' : `${total}`;
    } else {
      unreadBadge.style.display = 'none';
      unreadBadge.textContent = '0';
    }
  }

  private renderLiveDiagnostics(): void {
    const diagBox = this.container.querySelector?.('#crt-live-diagnostics') as HTMLElement | null;
    const diagList = this.container.querySelector?.('[data-crt-pane="diagnostics-list"]') as HTMLElement | null;
    const diagCount = this.container.querySelector?.('#crt-live-diagnostics-count') as HTMLElement | null;
    if (!diagBox || !diagList) return;

    if (this.liveDiagnostics.length === 0) {
      diagBox.style.display = 'none';
      diagList.innerHTML = '';
      return;
    }

    diagBox.style.display = 'flex';
    if (diagCount) {
      diagCount.textContent = `${this.liveDiagnostics.length}`;
    }

    diagList.innerHTML = this.liveDiagnostics.map(err => {
      const filePrefix = err.fileName ? `[${this.escapeHtml(err.fileName)}] ` : '';
      return `<div class="crt-live-diag-row" data-line="${err.line}" title="Satır ${err.line} konumuna git" style="display: flex; align-items: baseline; gap: 8px; padding: 3px 8px; border-radius: 4px; background: rgba(239, 68, 68, 0.12); border-left: 3px solid #ef4444; cursor: pointer; font-size: 11px; font-family: 'JetBrains Mono', Consolas, monospace;">` +
        `<span style="color: #f87171; font-weight: 700; flex-shrink: 0;">⊗ Satır ${err.line}</span>` +
        `<span style="color: #fca5a5; flex: 1; word-break: break-word;">${filePrefix}${this.escapeHtml(err.message)}</span>` +
        `</div>`;
    }).join('');
  }

  /**
   * Okunmamış hata sayısını döner.
   */
  getUnreadErrorCount(): number {
    return this.unreadCount;
  }

  /**
   * Bellekte saklanan tüm günlük kayıtlarını döner.
   */
  getLogs(): LogEntry[] {
    return [...this.logs];
  }

  /**
   * Günlük geçmişini temizler ve listeyi boşaltır.
   */
  clearLogs(): void {
    this.logs = [];
    this.unreadCount = 0;
    this.refreshTabBadge();
    const logList = this.container.querySelector?.('[data-crt-pane="journal-list"]') as HTMLElement | null;
    if (logList) {
      logList.innerHTML = '<div class="crt-log-empty" style="color: #64748b; font-style: italic; padding: 12px 0;">Kayıtlı günlük girdisi bulunmuyor.</div>';
    }
    this.updateFilterCounts();
  }

  /**
   * Hata durumunda otomatik günlük sekmesine geçiş ayarını günceller.
   */
  setAutoSwitchOnError(val: boolean): void {
    this.autoSwitchOnError = val;
  }

  log(text: string, level: LogLevel = 'info', critical: boolean = false, source?: LogSource): void {
    if (typeof console !== 'undefined') {
      if (level === 'error' && console.error) {
        console.error(`[AssemblySim] ${text}`);
      } else if (level === 'warn' && console.warn) {
        console.warn(`[AssemblySim] ${text}`);
      } else if (console.log) {
        console.log(`[AssemblySim] ${text}`);
      }
    }
    this.addLogEntry(text, level, critical, source);
  }

  appendStdout(charOrStr: string): void {
    if (typeof console !== 'undefined' && console.log) {
      console.log(`[AssemblySim STDOUT] ${charOrStr}`);
    }
    this.addLogEntry(charOrStr, 'stdout', false);
  }

  private addLogEntry(text: string, level: LogLevel, critical: boolean = false, source?: LogSource): void {
    const id = this.nextLogId++;
    const now = new Date();
    const pad = (n: number) => n.toString().padStart(2, '0');
    const time = `${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())}`;
    const entry: LogEntry = { id, time, level, text };
    if (source && source.line > 0) entry.source = source;
    this.logs.push(entry);
    if (this.logs.length > 1000) {
      this.logs.shift();
    }

    const isCritical = level === 'error' && (critical || this.autoSwitchOnError || text.includes('[KRİTİK]') || /critical|panic/i.test(text));

    if (level === 'error') {
      if (this.activeTab === 'crt') {
        this.unreadCount++;
        this.refreshTabBadge();
        if (isCritical) {
          this.switchTab('logs');
        }
      }
    }

    this.appendLogEntryToDom(entry);
    this.updateFilterCounts();
  }

  private escapeHtml(str: string): string {
    return str
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  private formatLogEntryHtml(entry: LogEntry): string {
    const badgeMap: Record<LogLevel, { text: string; bg: string; color: string; border: string }> = {
      error:   { text: '[HATA]',   bg: 'rgba(239, 68, 68, 0.18)', color: '#f87171', border: '#ef4444' },
      warn:    { text: '[UYARI]',  bg: 'rgba(245, 158, 11, 0.18)', color: '#fbbf24', border: '#f59e0b' },
      success: { text: '[BAŞARI]', bg: 'rgba(34, 197, 94, 0.18)',  color: '#4ade80', border: '#22c55e' },
      info:    { text: '[BİLGİ]',  bg: 'rgba(56, 189, 248, 0.18)', color: '#38bdf8', border: '#0284c7' },
      port:    { text: '[PORT]',   bg: 'rgba(192, 132, 252, 0.18)', color: '#c084fc', border: '#a855f7' },
      stdout:  { text: '[STDOUT]', bg: 'rgba(45, 212, 191, 0.18)', color: '#2dd4bf', border: '#14b8a6' },
    };

    const b = badgeMap[entry.level] || badgeMap.info;
    const escapedText = this.escapeHtml(entry.text);
    const isError = entry.level === 'error';
    const isWarn = entry.level === 'warn';
    const rowBg = isError ? 'rgba(239, 68, 68, 0.08)' : isWarn ? 'rgba(245, 158, 11, 0.05)' : 'transparent';
    const rowBorder = isError ? 'border-left: 3px solid #ef4444;' : isWarn ? 'border-left: 3px solid #f59e0b;' : '';
    const textColor = isError ? '#fca5a5' : isWarn ? '#fde047' : '#e2e8f0';

    const src = entry.source;
    const srcAttrs = src
      ? ` data-src-line="${src.line}"${src.fileId ? ` data-src-file="${this.escapeHtml(src.fileId)}"` : ''} role="button" tabindex="0" title="Editörde satır ${src.line}'e git"`
      : '';
    const srcLink = src
      ? `<span class="crt-log-src" style="flex-shrink: 0; font-size: 10px; color: #60a5fa; text-decoration: underline; user-select: none;">↗ Satır ${src.line}</span>`
      : '';
    return `<div class="crt-log-row crt-log-${entry.level}${src ? ' crt-log-link' : ''}" data-level="${entry.level}"${srcAttrs} style="${src ? 'cursor: pointer; ' : ''}display: flex; align-items: baseline; gap: 8px; padding: 2px 6px; border-radius: 4px; background: ${rowBg}; ${rowBorder} font-size: 11px; line-height: 1.5; font-family: 'JetBrains Mono', Consolas, monospace;">` +
      `<span class="crt-log-time" style="color: #64748b; font-size: 10px; flex-shrink: 0; user-select: none;">[${entry.time}]</span>` +
      `<span class="crt-log-badge crt-log-badge-${entry.level}" style="flex-shrink: 0; font-size: 9.5px; font-weight: 700; padding: 1px 5px; border-radius: 3px; background: ${b.bg}; color: ${b.color}; border: 1px solid ${b.border}; user-select: none;">${b.text}</span>` +
      `<span class="crt-log-text crt-log-text-${entry.level}" style="flex: 1; color: ${textColor}; word-break: break-all; white-space: pre-wrap;">${escapedText}</span>` +
      srcLink +
      `</div>`;
  }

  private matchesActiveFilter(level: LogLevel): boolean {
    if (this.activeLogFilter === 'all') return true;
    if (this.activeLogFilter === 'error') return level === 'error';
    if (this.activeLogFilter === 'warn') return level === 'warn';
    if (this.activeLogFilter === 'system') return level === 'info' || level === 'success';
    if (this.activeLogFilter === 'io') return level === 'port' || level === 'stdout';
    return true;
  }

  private appendLogEntryToDom(entry: LogEntry): void {
    const logList = this.container.querySelector?.('[data-crt-pane="journal-list"]') as HTMLElement | null;
    if (!logList) return;

    if (!this.matchesActiveFilter(entry.level)) {
      return;
    }

    const emptyPlaceholder = logList.querySelector?.('.crt-log-empty');
    if (emptyPlaceholder) {
      emptyPlaceholder.remove?.();
    }
    if (logList.innerHTML && logList.innerHTML.includes('crt-log-empty')) {
      logList.innerHTML = '';
    }

    const rowHtml = this.formatLogEntryHtml(entry);

    if (typeof document !== 'undefined' && !(logList as any).parseSimpleHtml && logList.insertAdjacentHTML) {
      logList.insertAdjacentHTML('beforeend', rowHtml);
    } else if ((logList as any).parseSimpleHtml && logList.appendChild) {
      // Headless / mock DOM test optimization: append row without quadratic re-parsing
      const row = (typeof document !== 'undefined' && document.createElement ? document.createElement('div') : null) as any;
      if (row) {
        row.className = `crt-log-row crt-log-${entry.level}`;
        row.setAttribute?.('data-level', entry.level);
        row.innerHTML = rowHtml;
        logList.appendChild(row);
      }
      (logList as any)._innerHTML = ((logList as any)._innerHTML || '') + rowHtml;
    } else {
      logList.innerHTML = (logList.innerHTML ? logList.innerHTML : '') + rowHtml;
    }

    if (this.autoScrollLogs) {
      this.scrollLogsToBottom();
    }
  }

  private renderFilteredLogs(): void {
    const logList = this.container.querySelector?.('[data-crt-pane="journal-list"]') as HTMLElement | null;
    if (!logList) return;

    const filtered = this.logs.filter(e => this.matchesActiveFilter(e.level));
    if (filtered.length === 0) {
      logList.innerHTML = '<div class="crt-log-empty" style="color: #64748b; font-style: italic; padding: 12px 0;">Kayıtlı günlük girdisi bulunmuyor.</div>';
    } else {
      logList.innerHTML = filtered.map(e => this.formatLogEntryHtml(e)).join('');
    }
    this.updateFilterCounts();
  }

  private updateFilterCounts(): void {
    if (!this.container) return;
    const counts = {
      all: this.logs.length,
      error: this.logs.filter(l => l.level === 'error').length,
      warn: this.logs.filter(l => l.level === 'warn').length,
      system: this.logs.filter(l => l.level === 'info' || l.level === 'success').length,
      io: this.logs.filter(l => l.level === 'port' || l.level === 'stdout').length,
    };

    const filterBtns = this.container.querySelectorAll?.('.log-filter-btn');
    if (filterBtns) {
      const labels: Record<string, string> = {
        all: `Tümü (${counts.all})`,
        error: `Hatalar (${counts.error})`,
        warn: `Uyarılar (${counts.warn})`,
        system: `Sistem (${counts.system})`,
        io: `G/Ç (${counts.io})`,
      };
      for (let i = 0; i < filterBtns.length; i++) {
        const btn = filterBtns[i] as HTMLElement;
        const filter = btn.getAttribute?.('data-filter');
        if (filter && labels[filter]) {
          btn.textContent = labels[filter];
        }
      }
    }
  }

  private scrollLogsToBottom(): void {
    const logList = this.container.querySelector?.('[data-crt-pane="journal-list"]') as HTMLElement | null;
    if (logList) {
      logList.scrollTop = logList.scrollHeight || 999999;
    }
  }

  isWaitingForInput(): boolean {
    return this.isWaiting;
  }

  setErrorState(errorMsg: string): void {
    this.errorState = errorMsg;
    const badge = this.container.querySelector?.('#crt-status-text') as HTMLElement | null;
    if (badge) {
      const lower = errorMsg.toLowerCase();
      let text = 'HATA';
      if (lower.includes('int 00') || lower.includes('divide')) {
        text = 'HATA: INT 00h';
      } else if (errorMsg.startsWith('HATA')) {
        text = errorMsg;
      }
      badge.textContent = text;
      badge.classList?.add?.('status-error');
      if (badge.style) {
        badge.style.color = '#ef4444';
      }
    }
  }

  clearErrorState(): void {
    this.errorState = null;
    const badge = this.container.querySelector?.('#crt-status-text') as HTMLElement | null;
    if (badge) {
      badge.textContent = 'HAZIR';
      badge.classList?.remove?.('status-error');
      if (badge.style) {
        badge.style.color = '#94a3b8';
      }
    }
  }

  getErrorState(): string | null {
    return this.errorState;
  }

  setRunningState(running: boolean): void {
    if (this.isWaiting) return;
    if (this.errorState && !running) return;
    const badge = this.container.querySelector?.('#crt-status-text') as HTMLElement | null;
    if (badge) {
      badge.textContent = running ? 'ÇALIŞIYOR' : 'HAZIR';
      if (running) {
        badge.classList?.remove?.('status-error');
        if (badge.style) {
          badge.style.color = '#38bdf8';
        }
      } else {
        badge.classList?.remove?.('status-error');
        if (badge.style) {
          badge.style.color = '#94a3b8';
        }
      }
    }
  }

  setWaitingForInput(waiting: boolean, hint?: string): void {
    this.isWaiting = waiting;
    const badge = this.queryCrt('#crt-status-text');
    if (badge) {
      if (waiting) {
        badge.textContent = hint || 'GİRDİ BEKLENİYOR';
      } else if (!this.errorState) {
        badge.textContent = 'HAZIR';
      }
    }

    if (waiting) {
      this.refreshCrtScreen();
      // Kullanıcı editörde (veya başka bir alanda) yazıyorsa odağı çalma; değilse ekranı odakla
      const active = (typeof document !== 'undefined' ? document.activeElement : null) as HTMLElement | null;
      const tag = active?.tagName;
      const userIsTyping = !!active && (tag === 'TEXTAREA' || tag === 'INPUT' || tag === 'SELECT' || active.isContentEditable);
      if (!userIsTyping) {
        this.focusScreen();
      }
    }
  }

  /**
   * Monitör ekranını ve donanımsal VRAM alanlarını (0xB8000 ve 0xA0000) temizler.
   */
  clear(): void {
    const isBasicMode = typeof this.memory.getMode === 'function' && this.memory.getMode() === 'basic';

    // 1. Text VRAM temizle (0xB8000 - 0xB8FA0, 2000 karakter hücresi)
    if (isBasicMode) {
      this.memory.data.fill(0, 0xB8000, 0xB8000 + 4000);
    } else {
      for (let i = 0; i < 2000; i++) {
        const off = 0xB8000 + i * 2;
        this.memory.data[off] = 0x20;     // ' ' boşluk
        this.memory.data[off + 1] = 0x07; // 0x07 açık gri / siyah
      }
    }

    // 2. Grafik VRAM temizle (0xA0000 - 0xAFA00, 64000 bayt)
    this.memory.data.fill(0, 0xA0000, 0xA0000 + 64000);

    // 3. BDA imleç ve video modunu sıfırla (yalnızca PC modunda BDA yazılır)
    if (!isBasicMode) {
      this.memory.data[0x0450] = 0; // col 0
      this.memory.data[0x0451] = 0; // row 0
      this.memory.data[0x0449] = 0x03; // 80x25 metin modu
    }

    this.activePixelCount = 0;
    this.lastPixelChange = null;
    this.canvasHistory = [];

    if (typeof console !== 'undefined' && console.log) {
      console.log(
        '%c[CANVAS TEMİZLENDİ]%c 0xA0000 Grafik VRAM ve 0xB8000 Metin VRAM sıfırlandı.',
        'background: #ef4444; color: white; padding: 2px 6px; border-radius: 3px; font-weight: bold; font-size: 11px;',
        'color: #f87171; font-family: monospace; font-size: 11px;'
      );
    }

    this.refreshCrtScreen();
  }

  /**
   * Bellek içeriği değiştiğinde CRT ekranını günceller.
   */
  updateVram(memoryAll?: Uint8Array): void {
    if (memoryAll && memoryAll !== this.memory.data) {
      const copyLen = Math.min(memoryAll.length, this.memory.data.length);
      this.memory.data.set(memoryAll.subarray(0, copyLen));
    }

    // 0xA0000 grafik VRAM'inde çizilmiş piksel var mı tam kontrol et
    if (this.videoMode !== 0x13) {
      const u32 = new Uint32Array(this.memory.data.buffer, 0xA0000, 16000);
      for (let i = 0; i < 16000; i++) {
        if (u32[i] !== 0) {
          this.memory.data[0x0449] = 0x13;
          if (typeof console !== 'undefined' && console.log) {
            console.log('%c[CANVAS OTO-MOD]%c 0xA0000 VRAM alanında veri algılandı, Mode 13h otomatik aktifleşti.', 'background: #3b82f6; color: white; padding: 2px 6px; border-radius: 3px; font-weight: bold;', 'color: #60a5fa;');
          }
          break;
        }
      }
    }

    this.vramDirty = true;
    this.scheduleRender();
  }

  private scheduleRender(): void {
    if (typeof window === 'undefined' || typeof requestAnimationFrame === 'undefined') {
      this.refreshCrtScreen();
      return;
    }

    if (this.animFrameId !== null) return;
    this.animFrameId = window.requestAnimationFrame(() => {
      this.animFrameId = null;
      if (this.vramDirty) {
        this.vramDirty = false;
        this.refreshCrtScreen();
      }
    });
  }

  private render(): void {
    if (!this.container) return;

    const isGraphics = this.videoMode === 0x13;
    const modeLabel = isGraphics ? '13h grafik' : '80×25 metin';

    this.container.innerHTML = `
      <div class="console-box" style="display: flex; flex-direction: column; height: 100%; background: #0c1017; border-radius: 8px; overflow: hidden; border: 1px solid #1e293b; box-sizing: border-box;">
        <!-- Monitör Donanım Başlığı ve Sekme Kontrolleri -->
        <div class="console-header-bar">
          <!-- Sol Sekmeler: CRT Monitör ve Sistem & Hata Günlüğü -->
          <div class="console-header-left">
            <button id="btn-tab-crt" class="console-tab-btn active" title="CRT monitör ekranı">
              <span style="display: inline-block; width: 7px; height: 7px; border-radius: 50%; background: #22c55e; box-shadow: 0 0 6px #22c55e;"></span>
              <span>Terminal</span>
              <span id="crt-monitor-title" class="crt-mode-badge">${modeLabel}</span>
            </button>
            <button id="btn-tab-logs" class="console-tab-btn" title="Sistem ve hata günlüğü">
              <span>Sistem &amp; Hata Günlüğü</span>
              <span id="crt-log-unread-badge" class="crt-unread-badge" style="display: none; margin-left: 4px; font-size: 9px; font-weight: 700; padding: 1px 6px; border-radius: 9999px; background: #ef4444; color: #ffffff; box-shadow: 0 0 8px rgba(239, 68, 68, 0.6);">0</span>
            </button>
          </div>

          <!-- Sağ Kontroller: Boyut Seçici, Durum Metni, Temizle -->
          <div style="display: flex; align-items: center; gap: 8px;">
            <!-- Monitör Boyut Seçici -->
            <div class="crt-size-selector">
              <span class="crt-size-label">Boyut</span>
              <button id="btn-size-normal" class="btn-crt-size" title="Standart Boyut (640x480)">Standart</button>
              <button id="btn-size-large" class="btn-crt-size active" title="Büyük Boyut (840x630)">Büyük</button>
              <button id="btn-size-huge" class="btn-crt-size" title="Geniş Boyut (1060x795)">Geniş</button>
              <button id="btn-size-fullscreen" class="btn-crt-size btn-crt-fullscreen" title="Monitörü Tam Ekran Yap">⛶ Tam Ekran</button>
            </div>

            <span id="crt-status-text" class="crt-status-text">HAZIR</span>
            <button id="btn-console-clear" class="crt-header-btn" title="Ekranı / Günlüğü Temizle">Temizle</button>
          </div>
        </div>

        <!-- GÖRÜNÜM 1: CRT Monitör Ekranı ([data-crt-pane="monitor"]) -->
        <div data-crt-pane="monitor" class="crt-view-container active" style="display: flex; flex-direction: column; flex: 1 1 auto; overflow: hidden;">
          <!-- Canlı Canvas Tanılama ve Değişiklik Raporu Çubuğu -->
          <div id="crt-canvas-diag-bar" style="display: flex; align-items: center; justify-content: space-between; padding: 4px 12px; height: 28px; min-height: 28px; flex-shrink: 0; background: #0f172a; border-bottom: 1px solid #1e293b; font-size: 10.5px; font-family: 'JetBrains Mono', Consolas, monospace; color: #94a3b8; user-select: none; box-sizing: border-box;">
            <div style="display: flex; align-items: center; gap: 8px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; flex: 1;">
              <span style="display: inline-block; width: 7px; height: 7px; border-radius: 50%; background: #38bdf8; box-shadow: 0 0 6px #38bdf8;"></span>
              <span style="color: #38bdf8; font-weight: 700; letter-spacing: 0.3px;">CANVAS RAPORU:</span>
              <span id="crt-diag-last-change" style="color: #f1f5f9; font-weight: 500;">Henüz çizim yapılmadı</span>
            </div>
            <div style="display: flex; align-items: center; gap: 10px; flex-shrink: 0;">
              <span id="crt-diag-pixel-count" style="color: #cbd5e1; font-weight: 600;">Aktif Piksel: 0 / 64,000</span>
              <button id="btn-toggle-canvas-history" style="padding: 2px 8px; font-size: 9.5px; font-weight: 700; background: #1e293b; color: #38bdf8; border: 1px solid #0284c7; border-radius: 4px; cursor: pointer;">Geçmiş (0)</button>
            </div>
          </div>

          <!-- Açılır Değişiklik Geçmişi Listesi -->
          <div id="crt-canvas-history-panel" style="display: none; max-height: 120px; overflow-y: auto; background: #030712; border-bottom: 1px solid #1e293b; padding: 6px 12px; font-size: 9.5px; font-family: 'JetBrains Mono', monospace; box-sizing: border-box;">
            <div data-crt-pane="canvas-history-list" style="display: flex; flex-direction: column; gap: 3px;"></div>
          </div>

          <!-- Metin modu terminali (80x25 VRAM, B8000h) -->
          <pre id="crt-text-terminal" class="crt-text-terminal" tabindex="0" aria-label="Metin modu ekranı (80×25)"></pre>

          <!-- Grafik modu bilgisi: çizim ayrı pencerede gösterilir -->
          <div id="crt-gfx-notice" class="crt-gfx-notice">
            <span>Grafik modu (13h, 320×200) etkin — çizim ayrı pencerede gösteriliyor.</span>
            <button type="button" id="btn-show-gfx-window" class="crt-header-btn">Grafik ekranını göster</button>
          </div>

          <!-- CRT Ekranı: DAİMA VE BİZZAT <canvas id="myCanvas"> ELEMANIDIR -->
          <div class="crt-screen-wrapper" tabindex="0" aria-label="Grafik ekranı — klavye girişi için tıklayın" style="flex: 1 1 auto; position: relative; background: radial-gradient(circle at center, #0b1120 0%, #020617 100%); padding: 14px; overflow: hidden; display: flex; align-items: center; justify-content: center; box-sizing: border-box;">
            <canvas id="myCanvas" class="crt-graphics-canvas" width="1600" height="1200" style="width: 100%; max-width: 840px; height: auto; aspect-ratio: 4/3; object-fit: contain; image-rendering: auto; display: block; background: #000000; border: 3px solid #38bdf8; border-radius: 8px; box-shadow: 0 0 30px rgba(56, 189, 248, 0.35);"></canvas>
          </div>

        </div>

        <!-- GÖRÜNÜM 2: Sistem & Hata Günlüğü (data-crt-pane="journal") -->
        <div data-crt-pane="journal" class="crt-view-container" style="display: none; flex-direction: column; flex: 1 1 auto; overflow: hidden; background: #090d16; box-sizing: border-box;">
          <!-- Filtre Araç Çubuğu -->
          <div class="crt-log-toolbar" style="display: flex; align-items: center; justify-content: space-between; padding: 4px 12px; height: 32px; min-height: 32px; flex-shrink: 0; background: #0f172a; border-bottom: 1px solid #1e293b; box-sizing: border-box;">
            <div class="crt-log-filter-group" style="display: flex; align-items: center; gap: 4px;">
              <button class="log-filter-btn active" data-filter="all">Tümü (0)</button>
              <button class="log-filter-btn" data-filter="error">Hatalar (0)</button>
              <button class="log-filter-btn" data-filter="warn">Uyarılar (0)</button>
              <button class="log-filter-btn" data-filter="system">Sistem (0)</button>
              <button class="log-filter-btn" data-filter="io">G/Ç (0)</button>
            </div>

            <div style="display: flex; align-items: center; gap: 10px;">
              <label class="log-autoscroll-label" style="display: flex; align-items: center; gap: 4px; font-size: 10px; color: #94a3b8; cursor: pointer; user-select: none;">
                <input type="checkbox" id="crt-log-autoscroll-check" checked style="cursor: pointer;" />
                <span>Oto-Kaydır</span>
              </label>
              <button id="btn-clear-logs" class="btn-clear-logs" title="Günlüğü Temizle" style="padding: 2px 8px; font-size: 10px; font-weight: 600; background: #1f2937; border: 1px solid #374151; color: #cbd5e1; border-radius: 3px; cursor: pointer;">Günlüğü Temizle</button>
            </div>
          </div>

          <!-- Canlı Editör Sözdizimi Tanılama Kutusu (Live Diagnostics) -->
          <div id="crt-live-diagnostics" style="display: none; flex-direction: column; gap: 4px; padding: 6px 12px; background: rgba(239, 68, 68, 0.08); border-bottom: 1px solid rgba(239, 68, 68, 0.25); flex-shrink: 0; box-sizing: border-box;">
            <div style="display: flex; align-items: center; justify-content: space-between; font-size: 10px; font-weight: 700; color: #ef4444;">
              <span>CANLI SÖZDİZİMİ HATALARI (<span id="crt-live-diagnostics-count">0</span>)</span>
            </div>
            <div data-crt-pane="diagnostics-list" style="display: flex; flex-direction: column; gap: 3px; max-height: 90px; overflow-y: auto;"></div>
          </div>

          <!-- Kaydırılabilir Monospace Günlük Listesi -->
          <div data-crt-pane="journal-list" class="crt-journal-list" style="flex: 1 1 auto; overflow-y: auto; padding: 8px 12px; background: #060910; color: #e2e8f0; font-family: 'JetBrains Mono', Consolas, monospace; font-size: 11px; line-height: 1.6; display: flex; flex-direction: column; gap: 2px; box-sizing: border-box;">
            <div class="crt-log-empty" style="color: #64748b; font-style: italic; padding: 12px 0;">Kayıtlı günlük girdisi bulunmuyor.</div>
          </div>
        </div>
      </div>
    `;

    this.crtViewEl = this.container.querySelector?.('[data-crt-pane="monitor"]') as HTMLElement | null;
    this.screenWrapperEl = this.container.querySelector?.('.crt-screen-wrapper') as HTMLElement | null;
    this.canvasEl = this.container.querySelector?.('#myCanvas') as HTMLCanvasElement | null;
    this.bindEvents();
    this.bindTerminalEvents();
    this.refreshCrtScreen();
  }

  /** Grafik ekranı (canvas kabı); grafik penceresine taşınabilir. */
  getScreenElement(): HTMLElement | null {
    return this.screenWrapperEl;
  }

  /** Taşınmış grafik ekranını CRT görünümüne geri koyar. */
  restoreScreenElement(): void {
    const screen = this.screenWrapperEl;
    const crt = this.crtViewEl;
    if (!screen || !crt || screen.parentNode === crt) return;
    crt.appendChild(screen);
    this.refreshCrtScreen();
  }

  /** Şu an grafik modunda mı (13h)? */
  isGraphicsMode(): boolean {
    return this.videoMode === 0x13;
  }

  private bindTerminalEvents(): void {
    const term = this.queryCrt('#crt-text-terminal');
    term?.addEventListener?.('scroll', () => {
      // Kullanıcı yukarı kaydırdıysa otomatik takibi bırak; en alta dönünce sürdür
      this.terminalFollow = term.scrollTop + term.clientHeight >= term.scrollHeight - 4;
    });
    this.queryCrt('#btn-show-gfx-window')?.addEventListener?.('click', () => this.onRequestGraphicsWindow?.());

    // Klavye yalnızca ekran odaktayken programa gider (metin terminali / grafik ekranı).
    // Ekran grafik penceresine ya da CRT sekmesine taşınsa da dinleyiciler elemanla gider.
    const screens = [term, this.screenWrapperEl].filter((el): el is HTMLElement => !!el);
    for (const el of screens) {
      el.addEventListener?.('keydown', (e: Event) => this.handleScreenKey(e as KeyboardEvent, false));
      el.addEventListener?.('keyup', (e: Event) => this.handleScreenKey(e as KeyboardEvent, true));
    }
  }

  private handleScreenKey(e: KeyboardEvent, release: boolean): void {
    // IDE kısayolları ekrandayken de çalışır: F5 (çalıştır/durdur), F10 (adım), F12, Ctrl+S
    if (e.key === 'F5' || e.key === 'F10' || e.key === 'F12') return;
    if ((e.ctrlKey || e.metaKey) && e.key?.toLowerCase?.() === 's') return;
    if (e.metaKey) return;
    if (this.onScreenKey?.(e, release)) {
      e.preventDefault();
      e.stopPropagation();
    }
  }

  /** Klavye ekran elemanında mı? */
  isScreenFocused(): boolean {
    if (typeof document === 'undefined') return false;
    const active = document.activeElement;
    return !!active && (active === this.screenWrapperEl || active === this.queryCrt('#crt-text-terminal'));
  }

  /** Görünür ekranı (grafik modunda grafik ekranı, değilse metin terminali) odaklar. */
  focusScreen(): void {
    const el = this.isGraphicsMode() ? this.screenWrapperEl : this.queryCrt('#crt-text-terminal');
    (el as HTMLElement | null)?.focus?.({ preventScroll: true } as FocusOptions);
  }

  /**
   * 80x25 metin VRAM'ini terminal gibi gösterir: yalnızca kullanılan satırlar (imlece kadar),
   * IDE terminal yazı boyutunda; renk öznitelikleri korunur, imleç satırı görünür tutulur.
   */
  private renderTextTerminal(): void {
    const term = this.queryCrt('#crt-text-terminal');
    if (!term) return;
    const data = this.memory.data;
    const cursorCol = Math.min(79, data[0x0450] || 0);
    const cursorRow = Math.min(24, data[0x0451] || 0);

    let lastRow = cursorRow;
    for (let row = 24; row > lastRow; row--) {
      let used = false;
      for (let col = 0; col < 80 && !used; col++) {
        const ch = data[0xB8000 + (row * 80 + col) * 2];
        if (ch !== 0 && ch !== 32) used = true;
      }
      if (used) { lastRow = row; break; }
    }

    // Değişmediyse DOM'a dokunma
    let key = `${cursorRow}:${cursorCol}:${lastRow}:`;
    let hash = 2166136261;
    for (let i = 0; i < (lastRow + 1) * 160; i++) hash = Math.imul(hash ^ data[0xB8000 + i], 16777619);
    key += hash;
    if (key === this.lastTerminalKey) return;
    this.lastTerminalKey = key;

    const esc = (c: string) => (c === '<' ? '&lt;' : c === '>' ? '&gt;' : c === '&' ? '&amp;' : c);
    const lines: string[] = [];
    for (let row = 0; row <= lastRow; row++) {
      let html = '';
      let runAttr = -1;
      let runText = '';
      const flush = () => {
        if (!runText) return;
        if (runAttr === 0x07 || runAttr === 0) {
          html += runText;
        } else {
          const fg = CGA_PALETTE[runAttr & 0x0F] || '#ffffff';
          const bgIdx = (runAttr >> 4) & 0x07;
          const bg = bgIdx ? `background:${CGA_PALETTE[bgIdx]};` : '';
          html += `<span style="color:${fg};${bg}">${runText}</span>`;
        }
        runText = '';
      };
      // Satır sonundaki boşlukları at (imleç bu satırdaysa imlece kadar tut)
      let end = 79;
      while (end >= 0) {
        const o = 0xB8000 + (row * 80 + end) * 2;
        const ch = data[o];
        const bg = (data[o + 1] >> 4) & 0x07;
        if ((ch !== 0 && ch !== 32) || bg !== 0) break;
        end--;
      }
      if (row === cursorRow) end = Math.max(end, cursorCol);
      for (let col = 0; col <= end; col++) {
        const o = 0xB8000 + (row * 80 + col) * 2;
        const code = data[o];
        const attr = data[o + 1] || 0x07;
        const ch = code === 0 || code === 32 ? ' ' : code < 32 || code > 126 ? '•' : String.fromCharCode(code);
        if (row === cursorRow && col === cursorCol) {
          flush();
          html += `<span class="term-cursor">${esc(ch)}</span>`;
          runAttr = -1;
          continue;
        }
        if (attr !== runAttr) { flush(); runAttr = attr; }
        runText += esc(ch);
      }
      flush();
      lines.push(html);
    }
    term.innerHTML = lines.join('\n');
    if (this.terminalFollow) term.scrollTop = term.scrollHeight;
  }

  private refreshCrtScreen(): void {
    const titleEl = this.queryCrt('#crt-monitor-title');
    if (titleEl) {
      titleEl.textContent = this.videoMode === 0x13
        ? '13h grafik'
        : '80×25 metin';
    }

    const mode = this.videoMode === 0x13 ? 0x13 : 0x03;
    const crtView = this.crtViewEl ?? this.queryCrt('[data-crt-pane="monitor"]');
    crtView?.classList?.toggle?.('is-graphics', mode === 0x13);
    crtView?.classList?.toggle?.('is-text', mode !== 0x13);
    if (mode !== this.lastDisplayMode) {
      const first = this.lastDisplayMode === null;
      this.lastDisplayMode = mode;
      this.lastTerminalKey = '';
      if (!first || mode === 0x13) this.onDisplayModeChange?.(mode);
    }
    if (mode !== 0x13) this.renderTextTerminal();

    const canvas = (this.queryCrt<HTMLCanvasElement>('#myCanvas') || this.queryCrt<HTMLCanvasElement>('#crt-graphics-canvas') || this.canvasEl);
    if (!canvas) return;

    if (!this.canvasCtx || this.canvasCtx.canvas !== canvas) {
      this.canvasCtx = canvas.getContext?.('2d') ?? null;
    }
    if (!this.canvasCtx) return;

    if (this.videoMode === 0x13) {
      this.paintGraphicsCanvas(canvas);
    } else {
      this.paintTextCanvas(canvas);
    }

    this.updateDiagBar();
  }

  /**
   * 80x25 Metin Modunu doğrudan 800x600 tuval üzerine çizer.
   * (HTML spans yok, DOM çöplüğü yok!)
   */
  private paintTextCanvas(canvas: HTMLCanvasElement): void {
    const ctx = this.canvasCtx;
    if (!ctx) return;

    const cellW = 10; // 80 cols * 10 = 800px
    const cellH = 24; // 25 rows * 24 = 600px

    // Arka planı temizle
    ctx.setTransform?.(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = '#000000';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    // Metin düzeni 800x600 mantıksal koordinatlarda; fiziksel tuvale ölçekle
    ctx.setTransform?.(canvas.width / 800, 0, 0, canvas.height / 600, 0, 0);

    ctx.font = '16px "JetBrains Mono", Consolas, monospace';
    ctx.textBaseline = 'top';

    const cursorCol = Math.min(79, this.memory.data[0x0450] || 0);
    const cursorRow = Math.min(24, this.memory.data[0x0451] || 0);

    for (let row = 0; row < 25; row++) {
      for (let col = 0; col < 80; col++) {
        const offset = 0xB8000 + (row * 80 + col) * 2;
        const charCode = this.memory.data[offset] ?? 32;
        const attr = this.memory.data[offset + 1] ?? 0x07;

        const fg = attr & 0x0F;
        const bgAttr = (attr >> 4) & 0x07;
        const fgColor = CGA_PALETTE[fg] || '#ffffff';
        const bgColor = bgAttr === 0 ? null : (CGA_PALETTE[bgAttr] || null);

        const x = col * cellW;
        const y = row * cellH;

        if (bgColor) {
          ctx.fillStyle = bgColor;
          ctx.fillRect(x, y, cellW, cellH);
        }

        if (charCode !== 0 && charCode !== 32) {
          const char = (charCode < 32 || charCode > 126) ? '•' : String.fromCharCode(charCode);
          ctx.fillStyle = fgColor;
          ctx.fillText(char, x + 1, y + 4);
        }

        // Donanımsal imleç
        if (row === cursorRow && col === cursorCol && this.cursorBlink) {
          ctx.fillStyle = fgColor;
          ctx.fillRect(x, y + cellH - 3, cellW, 3);
        }
      }
    }
  }

  /**
   * Mode 13h Grafik Modunu doğrudan 800x600 tuval üzerine rasterize eder.
   */
  private paintGraphicsCanvas(canvas: HTMLCanvasElement): void {
    const ctx = this.canvasCtx;
    if (!ctx) return;

    // 1. Sanal 320x200 VRAM ImageData tamponunu hazırla
    if (!this.offscreenCanvas && typeof document !== 'undefined') {
      this.offscreenCanvas = document.createElement('canvas');
      this.offscreenCanvas.width = 320;
      this.offscreenCanvas.height = 200;
      this.offscreenCtx = this.offscreenCanvas.getContext('2d');
    }

    if (this.offscreenCtx && !this.offscreenImgData && typeof this.offscreenCtx.createImageData === 'function') {
      this.offscreenImgData = this.offscreenCtx.createImageData(320, 200);
    }

    let activeCount = 0;
    if (this.offscreenCtx && this.offscreenImgData) {
      const data = this.offscreenImgData.data;

      // 0xA0000 fiziksel grafik VRAM'inden oku
      for (let i = 0; i < 64000; i++) {
        const colorIdx = this.memory.data[0xA0000 + i];
        if (colorIdx !== 0) {
          activeCount++;
        }
        const [r, g, b] = VGA_256_RGB[colorIdx] || [0, 0, 0];

        const pixelOffset = i * 4;
        data[pixelOffset] = r;
        data[pixelOffset + 1] = g;
        data[pixelOffset + 2] = b;
        data[pixelOffset + 3] = 255;
      }

      this.offscreenCtx.putImageData(this.offscreenImgData, 0, 0);

      // 2. 320x200 sanal VRAM'i 800x600 ana canvas'a pürüzsüz & kristal keskinlikte çiz
      // Not: Tuval 1600x1200 olmalı -> yatay 5x, dikey 6x TAM SAYI ölçek.
      // (800x600'de yatay 2.5x olduğu için pikseller 2-3-2-3 px genişlikte düşüyordu.)
      ctx.setTransform?.(1, 0, 0, 1, 0, 0);
      ctx.imageSmoothingEnabled = false;
      ctx.drawImage(this.offscreenCanvas!, 0, 0, canvas.width, canvas.height);
    } else {
      // Mock fallback
      if (typeof ctx.createImageData === 'function') {
        const imgData = ctx.createImageData(canvas.width, canvas.height);
        ctx.putImageData?.(imgData, 0, 0);
      }
    }

    this.activePixelCount = activeCount;

    // 3. Render Raporu
    if (typeof console !== 'undefined' && console.log) {
      console.log(
        `%c[CANVAS RENDER]%c #myCanvas (800x600) güncellendi. Aktif piksel: ${activeCount} / 64,000`,
        'background: #f59e0b; color: #000000; padding: 2px 6px; border-radius: 3px; font-weight: bold; font-size: 11px;',
        'color: #fbbf24; font-family: monospace; font-size: 11px;'
      );
      if (activeCount === 0) {
        console.warn('[CANVAS UYARI] VRAM (0xA0000) tamamen 00 (boş/siyah). #myCanvas üzerinde hiçbir piksel görünmez.');
      }
    }
  }

  private bindEvents(): void {
    // Sekme Geçiş Butonları (Milestone M3)
    const btnTabCrt = this.container.querySelector?.('#btn-tab-crt');
    btnTabCrt?.addEventListener?.('click', () => this.switchTab('crt'));

    const btnTabLogs = this.container.querySelector?.('#btn-tab-logs');
    btnTabLogs?.addEventListener?.('click', () => this.switchTab('logs'));

    // Günlük Filtreleme Butonları
    const filterBtns = this.container.querySelectorAll?.('.log-filter-btn');
    if (filterBtns) {
      for (let i = 0; i < filterBtns.length; i++) {
        const btn = filterBtns[i] as HTMLElement;
        btn.addEventListener?.('click', () => {
          const filter = btn.getAttribute?.('data-filter') as 'all' | 'error' | 'warn' | 'system' | 'io';
          if (filter) {
            this.activeLogFilter = filter;
            for (let j = 0; j < filterBtns.length; j++) {
              const b = filterBtns[j] as HTMLElement;
              b.classList?.remove?.('active');
            }
            btn.classList?.add?.('active');
            this.renderFilteredLogs();
          }
        });
      }
    }

    // Günlük Temizle Butonu
    const clearLogsBtn = this.container.querySelector?.('#btn-clear-logs');
    clearLogsBtn?.addEventListener?.('click', () => this.clearLogs());

    // Oto-Kaydırma Onay Kutusu
    const autoScrollCheck = this.container.querySelector?.('#crt-log-autoscroll-check') as HTMLInputElement | null;
    autoScrollCheck?.addEventListener?.('change', (e: any) => {
      this.autoScrollLogs = !!(e?.target?.checked ?? autoScrollCheck.checked);
    });

    // Kaynak satırı olan günlük kaydına tıklayınca (veya Enter) editörde o satıra git
    const journalList = this.container.querySelector?.('[data-crt-pane="journal-list"]');
    const openSource = (e: Event) => {
      const row = (e.target as HTMLElement | null)?.closest?.('[data-src-line]') as HTMLElement | null;
      if (!row) return;
      const line = parseInt(row.getAttribute('data-src-line') || '0', 10);
      if (line <= 0) return;
      const fileId = row.getAttribute('data-src-file') || undefined;
      if (this.onSelectSourceLine) this.onSelectSourceLine(line, fileId);
      else this.onSelectDiagnosticLine?.(line);
    };
    journalList?.addEventListener?.('click', openSource);
    journalList?.addEventListener?.('keydown', (e: Event) => {
      const k = (e as KeyboardEvent).key;
      if (k === 'Enter' || k === ' ') { e.preventDefault?.(); openSource(e); }
    });

    // Canlı sözdizimi hata satırına tıklayınca editörde ilgili satıra git
    const liveDiagList = this.container.querySelector?.('[data-crt-pane="diagnostics-list"]');
    liveDiagList?.addEventListener?.('click', (e: Event) => {
      const target = (e.target as HTMLElement | null)?.closest?.('.crt-live-diag-row') as HTMLElement | null;
      if (!target) return;
      const line = parseInt(target.getAttribute('data-line') || '0', 10);
      if (line > 0) {
        this.onSelectDiagnosticLine?.(line);
      }
    });

    // Başlık Temizle Butonu: CRT sekmesinde VRAM'i, Günlük sekmesinde logları temizler
    const clearBtn = this.container.querySelector?.('#btn-console-clear');
    clearBtn?.addEventListener?.('click', () => {
      if (this.activeTab === 'logs') {
        this.clearLogs();
      } else {
        this.clear();
      }
    });

    // Geçmiş Aç/Kapa Butonu
    const historyBtn = this.container.querySelector?.('#btn-toggle-canvas-history');
    const historyPanel = this.container.querySelector?.('#crt-canvas-history-panel') as HTMLElement | null;
    historyBtn?.addEventListener?.('click', () => {
      this.isHistoryOpen = !this.isHistoryOpen;
      if (historyPanel) {
        historyPanel.style.display = this.isHistoryOpen ? 'block' : 'none';
      }
      if (this.isHistoryOpen) {
        this.renderHistoryList();
      }
    });

    // Klavye girişi yalnızca ekran odaktayken (bkz. bindTerminalEvents / onScreenKey)

    // Boyut Değiştirme Butonları (Standart / Büyük / Geniş)
    const setSize = (size: 'normal' | 'large' | 'huge') => {
      this.currentMonitorSize = size;
      const canvas = this.queryCrt<HTMLCanvasElement>('#myCanvas');
      const screenWrapper = this.queryCrt('.crt-screen-wrapper');
      if (!canvas || !screenWrapper) return;

      const btnNormal = this.container.querySelector?.('#btn-size-normal') as HTMLElement | null;
      const btnLarge = this.container.querySelector?.('#btn-size-large') as HTMLElement | null;
      const btnHuge = this.container.querySelector?.('#btn-size-huge') as HTMLElement | null;

      [btnNormal, btnLarge, btnHuge].forEach(b => b?.classList.remove('active'));

      if (size === 'normal') {
        canvas.style.maxWidth = '640px';
        btnNormal?.classList.add('active');
      } else if (size === 'large') {
        canvas.style.maxWidth = '840px';
        btnLarge?.classList.add('active');
      } else if (size === 'huge') {
        canvas.style.maxWidth = '1060px';
        btnHuge?.classList.add('active');
      }
    };

    this.container.querySelector?.('#btn-size-normal')?.addEventListener?.('click', () => setSize('normal'));
    this.container.querySelector?.('#btn-size-large')?.addEventListener?.('click', () => setSize('large'));
    this.container.querySelector?.('#btn-size-huge')?.addEventListener?.('click', () => setSize('huge'));

    // Tam Ekran Butonu
    this.container.querySelector?.('#btn-size-fullscreen')?.addEventListener?.('click', () => {
      const consoleBox = this.container.querySelector?.('.console-box') as HTMLElement | null;
      if (!consoleBox) return;
      if (!document.fullscreenElement) {
        consoleBox.requestFullscreen?.().catch(() => {});
      } else {
        document.exitFullscreen?.().catch(() => {});
      }
    });
  }
}
