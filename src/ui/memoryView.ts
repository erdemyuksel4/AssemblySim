import { Memory } from '../cpu/memory.js';
import { Registers } from '../cpu/registers.js';
import { getCpuSpec, type CpuArch, type SimLevel } from '../cpu/isaSpec.js';
import { NumberFormat } from './registerPanel.js';

export function getMemoryRegionLabel(phys: number): string {
  if (phys < 0 || phys >= 0x100000) return '1 MB Sınırı Dışında (Bellek Yok)';
  const p = phys & 0xFFFFF;
  if (p < 0x00400) return 'IVT (Kesme Vektör Tablosu - 0x00000)';
  if (p < 0x00500) return 'BDA (BIOS Veri Alanı - 0x00400)';
  if (p >= 0x00500 && p < 0xA0000) return '640 KB Kişisel Alan (Konvansiyonel RAM - 0x00500 - 0x9FFFF)';
  if (p >= 0xA0000 && p < 0xC0000) return 'VGA VRAM (Video Belleği - 0xA0000 - 0xBFFFF)';
  if (p >= 0xC0000 && p < 0xE0000) return 'VGA Video ROM BIOS & Kart Genişleme ROM (0xC0000)';
  if (p >= 0xE0000 && p < 0xF0000) return 'Sistem Genişleme ROM BIOS (0xE0000)';
  if (p >= 0xF0000 && p < 0xFFFF0) return 'ROM BIOS (Anakart Salt Okunur Belleği - 0xF0000)';
  if (p >= 0xFFFF0) return 'CPU Power-On Reset Vektörü (0xFFFF0 -> F000:E05B)';
  return '640 KB Kişisel Alan (RAM)';
}

function alignRow16(phys: number): number {
  if (!Number.isFinite(phys) || phys <= 0) return 0;
  return Math.floor(phys / 16) * 16;
}

export class MemoryView {
  private container: HTMLElement;
  private currentBasePhys: number = 0x00500;
  private defaultOriginPhys: number = 0x00500;
  private hasExplicitBase: boolean = false;
  private userPinned: boolean = false;
  private static readonly DEFAULT_ROWS = 8; // 8 rows * 16 bytes = 128 bytes visible at a time
  private rowCount: number = MemoryView.DEFAULT_ROWS;
  private resizeObserver?: ResizeObserver;
  private currentFormat: NumberFormat = 'hex';
  private arch: CpuArch = '8086';
  private viewLevel: SimLevel = 2;
  private lastMem?: Memory;
  private lastRegs?: Registers;
  private onManualAddressChange?: (phys: number) => void;

  constructor(container: HTMLElement, onManualAddressChange?: (phys: number) => void) {
    this.container = container;
    this.onManualAddressChange = onManualAddressChange;
    this.setupAutoFit();
  }

  /**
   * Ekranı dolduran düzende (CSS `--mem-autofit: 1`) görünen satır sayısını
   * bellek ızgarasının yüksekliğine uydurur; diğer düzenlerde varsayılan 8 satır kalır.
   */
  private setupAutoFit(): void {
    if (typeof ResizeObserver === 'undefined' || typeof getComputedStyle === 'undefined') return;
    let pending = 0;
    this.resizeObserver = new ResizeObserver(() => {
      if (pending) return;
      pending = requestAnimationFrame(() => {
        pending = 0;
        this.fitRowsToContainer();
      });
    });
    this.resizeObserver.observe(this.container);
  }

  private fitRowsToContainer(): void {
    let target = MemoryView.DEFAULT_ROWS;
    const autofit = getComputedStyle(this.container).getPropertyValue('--mem-autofit').trim() === '1';
    const box = this.container.querySelector('.memory-grid-box') as HTMLElement | null;
    const row = box?.querySelector('.mem-row-wrapper') as HTMLElement | null;
    if (autofit && box && row) {
      const rowH = row.getBoundingClientRect().height;
      const styles = getComputedStyle(box);
      const inner = box.clientHeight - parseFloat(styles.paddingTop) - parseFloat(styles.paddingBottom);
      if (rowH > 0 && inner > 0) {
        target = Math.max(4, Math.min(64, Math.floor(inner / rowH)));
      }
    }
    if (target !== this.rowCount) {
      this.rowCount = target;
      if (this.lastMem && this.lastRegs) this.render(this.lastMem, this.lastRegs);
    }
  }

  setArch(arch: CpuArch): void {
    this.arch = arch;
    if (this.lastMem && this.lastRegs) {
      this.render(this.lastMem, this.lastRegs);
    }
  }

  getArch(): CpuArch {
    return this.arch;
  }

  setViewLevel(level: SimLevel): void {
    this.viewLevel = level;
    if (this.lastMem && this.lastRegs) {
      this.render(this.lastMem, this.lastRegs);
    }
  }

  getViewLevel(): SimLevel {
    return this.viewLevel;
  }

  setFormat(fmt: NumberFormat): void {
    this.currentFormat = fmt;
    if (this.lastMem && this.lastRegs) {
      this.render(this.lastMem, this.lastRegs);
    }
  }

  getFormat(): NumberFormat {
    return this.currentFormat;
  }

  jumpTo(seg: number, off: number): void {
    if (this.lastMem) {
      this.jumpToPhys(this.lastMem.toPhys(seg, off));
      return;
    }
    const phys = (((seg & 0xFFFF) << 4) + (off & 0xFFFF)) & 0xFFFFF;
    this.jumpToPhys(phys);
  }

  jumpToPhys(phys: number): void {
    this.hasExplicitBase = true;
    this.currentBasePhys = alignRow16(phys);
  }

  syncOrigin(originPhys: number): void {
    this.hasExplicitBase = true;
    const alignedOrigin = alignRow16(originPhys);
    if (!this.userPinned || alignedOrigin !== this.defaultOriginPhys) {
      this.defaultOriginPhys = alignedOrigin;
      this.userPinned = false;
      this.currentBasePhys = alignedOrigin;
    }
  }

  restoreViewState(originPhys: number, customPhys?: number, userPinned: boolean = false): void {
    this.hasExplicitBase = true;
    const alignedOrigin = alignRow16(originPhys);
    this.defaultOriginPhys = alignedOrigin;
    this.userPinned = userPinned;
    if (userPinned && customPhys !== undefined) {
      this.currentBasePhys = alignRow16(customPhys);
    } else {
      this.currentBasePhys = alignedOrigin;
    }
  }

  getBasePhys(): number {
    return this.currentBasePhys;
  }

  isUserPinned(): boolean {
    return this.userPinned;
  }

  private resolveRegionLabel(mem: Memory, phys: number, maxPhysExclusive: number): string {
    if (phys < 0 || phys >= maxPhysExclusive) {
      return 'Adres Uzayı Sınırı Dışında (Bellek Yok)';
    }
    const partitions = typeof mem.getPartitions === 'function'
      ? mem.getPartitions()
      : { ivt: mem.getMode() !== 'basic', bda: mem.getMode() !== 'basic', vram: mem.getMode() !== 'basic', romBios: mem.getMode() !== 'basic' };

    if (!partitions.ivt && !partitions.bda && !partitions.vram && !partitions.romBios) {
      if (phys >= 0x100000) {
        return 'Temiz RAM Alanı (Level 0 / Basic — Genişletilmiş Seyrek Bellek)';
      }
      return 'Temiz RAM Alanı (Level 0 / Basic — 1 MB Boş Bellek)';
    }
    if (phys >= 0x100000) {
      return 'Genişletilmiş Yüksek Bellek (Extended RAM >= 1 MB)';
    }
    const p = phys & 0xFFFFF;
    if (p < 0x00400 && !partitions.ivt) return 'Konvansiyonel RAM (IVT Devre Dışı - 0x00000)';
    if (p >= 0x00400 && p < 0x00500 && !partitions.bda) return 'Konvansiyonel RAM (BDA Devre Dışı - 0x00400)';
    if (p >= 0xA0000 && p < 0xC0000 && !partitions.vram) return 'Genel RAM (VGA VRAM Devre Dışı - 0xA0000)';
    if (p >= 0xC0000 && !partitions.romBios) return 'Genel RAM (ROM BIOS Devre Dışı - 0xC0000+)';
    return getMemoryRegionLabel(phys);
  }

  render(mem: Memory, regs: Registers): void {
    this.lastMem = mem;
    this.lastRegs = regs;

    if (typeof mem.getArch === 'function') {
      this.arch = mem.getArch();
    }
    const spec = getCpuSpec(this.arch);
    const isBasic = mem.getMode() === 'basic';

    if (!this.hasExplicitBase && isBasic) {
      this.currentBasePhys = 0x00000;
      this.defaultOriginPhys = 0x00000;
    }

    const maxPhysExclusive = Number(spec.addressMask) + 1;
    // Tell the learner which physical limit was hit (1 MB on 8086/80186, 16 MB on 80286).
    const outOfRangeLabel =
      spec.addressBits === 20 ? '1 MB RAM Dışı'
        : spec.addressBits === 24 ? '16 MB RAM Dışı'
          : 'Adres Sınırı Dışı';
    const curIpOff = spec.wordBits === 64 ? regs.rip : spec.wordBits === 32 ? regs.eip : regs.ip;
    const ipPhys = mem.toPhys(regs.cs, curIpOff);
    const regionName = this.resolveRegionLabel(mem, this.currentBasePhys, maxPhysExclusive);

    const addrDigits =
      spec.addressBits === 20
        ? 5
        : spec.addressBits === 24
          ? 6
          : (spec.addressBits === 48 && this.currentBasePhys > 0xFFFFFFFF)
            ? 12
            : 8;

    let rowsHtml = '';
    for (let r = 0; r < this.rowCount; r++) {
      const rowPhys = this.currentBasePhys + r * 16;
      const rowHex = rowPhys.toString(16).toUpperCase().padStart(addrDigits, '0');
      let cellsHtml = '';
      let asciiHtml = '';

      for (let c = 0; c < 16; c++) {
        const cellPhys = rowPhys + c;

        if (cellPhys < 0 || cellPhys >= maxPhysExclusive) {
          cellsHtml += `<span class="mem-byte-cell is-empty" title="0x${cellPhys.toString(16).toUpperCase()} (${outOfRangeLabel} - Veri Yok)" style="color: var(--text-muted); opacity: 0.35;">--</span>`;
          asciiHtml += '.';
          continue;
        }

        const val = cellPhys < mem.size ? mem.data[cellPhys] : mem.readPhys(cellPhys, false);
        const hexVal = val.toString(16).toUpperCase().padStart(2, '0');
        const displayVal = this.currentFormat === 'dec'
          ? val.toString(10).padStart(3, '0')
          : this.currentFormat === 'bin'
            ? val.toString(2).padStart(8, '0')
            : hexVal;
        const charStr = (val >= 32 && val <= 126) ? String.fromCharCode(val) : '.';

        let cellClass = 'mem-byte-cell';
        if (cellPhys === ipPhys) {
          cellClass += ' is-ip';
        } else if (mem.lastWrites.has(cellPhys)) {
          cellClass += ' is-written';
        } else {
          const type = mem.getCellType(cellPhys);
          if (type === 'code') cellClass += ' is-code';
          else if (type === 'data') cellClass += ' is-data';
        }

        const safeChar = charStr === '<' ? '&lt;' : charStr === '>' ? '&gt;' : charStr === '&' ? '&amp;' : charStr;
        cellsHtml += `<span class="${cellClass}" title="0x${cellPhys.toString(16).toUpperCase()} = 0x${hexVal} (${val}) '${safeChar}'">${displayVal}</span>`;
        asciiHtml += safeChar;
      }

      const showAscii = this.viewLevel >= 1;
      rowsHtml += `
        <div class="mem-row-wrapper">
          <span class="mem-row-addr ${addrDigits > 5 ? 'wide-addr' : ''}">${rowHex}:</span>
          <div class="mem-row ${this.currentFormat === 'bin' ? 'bin-font' : ''}">${cellsHtml}</div>
          ${showAscii ? `<span class="mem-row-ascii">${asciiHtml}</span>` : ''}
        </div>
      `;
    }

    const addrHex = this.currentBasePhys.toString(16).toUpperCase().padStart(addrDigits, '0');
    const ipHexJump = ipPhys.toString(16).toUpperCase().padStart(addrDigits, '0');
    const ipBtnLabel = spec.wordBits === 64 ? 'RIP' : spec.wordBits === 32 ? 'EIP' : 'CS:IP';
    const memCapShort = spec.addressBits === 20
      ? '1 MB'
      : spec.addressBits === 24
        ? '16 MB'
        : spec.addressBits === 32
          ? '4 GB'
          : '48-bit';

    const partitionMapHtml = this.viewLevel === 2
      ? `
        <div class="memory-map-bar" title="1 MB Fiziksel Bellek Bölümleme Haritası (Tıklayarak atlayın)">
          <button class="mmap-seg mmap-ivt is-enabled ${this.currentBasePhys < 0x00400 ? 'is-current' : ''}" data-addr="00000" title="IVT (00000h-003FFh)">IVT</button>
          <button class="mmap-seg mmap-bda is-enabled ${this.currentBasePhys >= 0x00400 && this.currentBasePhys < 0x00500 ? 'is-current' : ''}" data-addr="00400" title="BDA (00400h-004FFh)">BDA</button>
          <button class="mmap-seg mmap-ram is-enabled ${this.currentBasePhys >= 0x00500 && this.currentBasePhys < 0xA0000 ? 'is-current' : ''}" data-addr="00500" title="640 KB Konvansiyonel RAM (00500h-9FFFFh)">640K RAM</button>
          <button class="mmap-seg mmap-vram is-enabled ${this.currentBasePhys >= 0xA0000 && this.currentBasePhys < 0xC0000 ? 'is-current' : ''}" data-addr="A0000" title="VGA VRAM (A0000h-BFFFFh)">VRAM</button>
          <button class="mmap-seg mmap-rom is-enabled ${this.currentBasePhys >= 0xC0000 && this.currentBasePhys < 0xF0000 ? 'is-current' : ''}" data-addr="C0000" title="Video/Genişleme ROM (C0000h-EFFFFh)">Exp ROM</button>
          <button class="mmap-seg mmap-bios is-enabled ${this.currentBasePhys >= 0xF0000 && this.currentBasePhys < 0xFFFF0 ? 'is-current' : ''}" data-addr="F0000" title="Anakart ROM BIOS (F0000h-FFFEFh)">ROM BIOS</button>
          <button class="mmap-seg mmap-reset is-enabled ${this.currentBasePhys >= 0xFFFF0 ? 'is-current' : ''}" data-addr="FFFF0" title="Power-On Reset Vektörü (FFFF0h)">Reset</button>
        </div>
      `
      : '';

    this.container.innerHTML = `
      <div class="memory-card" data-mem-level="${this.viewLevel}">
        <div class="memory-header-row">
          <div class="memory-title">
            <span>Bellek (${memCapShort})</span>
            <span class="info-btn" data-info-title="${spec.maxMemoryLabel}" data-info-desc="Fiziksel bellek görünümü. Mavi: Kod bölgesi, Yeşil: Veri bölgesi, Kırmızı çerçeve: ${ipBtnLabel}, Sarı: Son yazılan adres." tabindex="-1">i</span>
          </div>
          <div class="memory-address-control">
            <div class="start-addr-col">
              <span class="start-addr-label">
                Başlangıç adresi
                <span class="info-btn" data-info-title="Bellek Başlangıç Adresi" data-info-desc="Görüntülenecek onaltılık fiziksel adresi (veya SEG:OFF biçimini) yazıp SET butonuna basarak atlayabilirsiniz." tabindex="-1">i</span>
              </span>
              <input type="text" id="mem-start-addr-input" class="start-addr-input" value="${addrHex}" />
            </div>
            <button id="btn-mem-set" class="btn-set" title="Bu adrese git">Git</button>
          </div>
        </div>

        ${partitionMapHtml}

        <div class="memory-grid-box">
          ${rowsHtml}
        </div>
      </div>
    `;

    this.attachEvents(mem, regs);
  }

  private attachEvents(mem: Memory, regs: Registers): void {
    const input = this.container.querySelector('#mem-start-addr-input') as HTMLInputElement;
    const btnSet = this.container.querySelector('#btn-mem-set') as HTMLButtonElement;

    const applyAddr = (rawVal?: string) => {
      const val = (rawVal !== undefined ? rawVal : input.value).trim().toUpperCase().replace(/^0X/, '').replace(/H$/, '');
      let targetPhys = 0;
      if (val.includes(':')) {
        const parts = val.split(':');
        const seg = parseInt(parts[0].replace(/H$/, ''), 16) || 0;
        const off = parseInt(parts[1].replace(/H$/, ''), 16) || 0;
        targetPhys = mem.toPhys(seg, off);
      } else {
        targetPhys = parseInt(val, 16) || 0;
      }
      this.userPinned = true;
      this.jumpToPhys(targetPhys);
      this.onManualAddressChange?.(this.currentBasePhys);
      this.render(mem, regs);
    };

    btnSet?.addEventListener('click', () => applyAddr());
    input?.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') applyAddr();
    });

    if (typeof this.container.querySelectorAll === 'function') {
      const jumpBtns = this.container.querySelectorAll<HTMLButtonElement>('.mem-jump-btn, .mmap-seg');
      jumpBtns.forEach((btn) => {
        btn.addEventListener('click', (e) => {
          e.preventDefault();
          const addrStr = btn.getAttribute('data-addr');
          if (addrStr) {
            applyAddr(addrStr);
          }
        });
      });
    }
  }
}
