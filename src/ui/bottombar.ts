import { WorkspaceManager } from '../workspace/workspaceManager.js';
import {
  CPU_ORDER,
  CPU_SPECS,
  SYNTAX_SPECS,
  getCpuSpec,
  isCpuAtLeast,
  getSupportedSyntaxesForCpu,
  getDefaultSyntaxForCpu,
  type CpuArch,
  type AsmSyntax,
} from '../cpu/isaSpec.js';
import type { DetectedSyntaxHint } from '../assembler/syntaxChecker.js';
import { focusFirstMenuItem, moveMenuFocus } from './menuKeys.js';

const CPU_DIFF_HINTS: Record<CpuArch, string> = {
  '8086': 'Temel 16-bit Real Mode (1 MB, 20-bit adres). İlk x86 çekirdeği.',
  '80186': '8086 farkı: PUSHA/POPA, ENTER/LEAVE, IMUL imm, BOUND ve anlık shift.',
  '80286': '80186 farkı: 24-bit adres (16 MB), Korumalı Mod temelleri, PUSH SP orijinal değer.',
  '80386': '80286 farkı: 32-bit IA-32 (EAX..ESP, 4 GB), SIB adresleme, MOVZX/MOVSX/BSF.',
  '80486': '80386 farkı: Dahili L1 önbellek, BSWAP, CMPXCHG, XADD ve AC bayrağı.',
  'pentium': '80486 farkı: Süperskaler boru hattı, CPUID, RDTSC ve CMPXCHG8B (64-bit).',
  'x86_64': 'Pentium farkı: 64-bit Long Mode (RAX..R15), REX öneki, RIP-göreli adresleme.',
};

const SYNTAX_DIFF_HINTS: Record<AsmSyntax, string> = {
  masm: 'MASM: .MODEL, .DATA, .CODE, PROC/ENDP, OFFSET, PTR ve DUP(...) kullanır.',
  tasm: 'TASM: MASM uyumlu + IDEAL modu ve esnek SEGMENT/ENDS sözdizimi.',
  nasm: 'NASM: BITS, SECTION, TIMES, $ / $$ ve BYTE [...] (OFFSET/PTR yok).',
  gas: 'GAS: .text/.data/.globl ve AT&T (%yazmaç) veya .intel_syntax kullanır.',
};

export interface HardwareToolsState {
  showFpuPanel: boolean;
  fpuCoprocessor: boolean;
  showSimdPanel: boolean;
}

export interface BottomBarCallbacks {
  onCpuArchChange?: (arch: CpuArch) => void;
  onSyntaxChange?: (syntax: AsmSyntax) => void;
  onToolsChange?: (tools: HardwareToolsState) => void;
}

export class BottomBar {
  private parentEl: HTMLElement;
  private workspace: WorkspaceManager;
  private callbacks: BottomBarCallbacks;
  private container!: HTMLElement;
  private syntaxWarning: DetectedSyntaxHint | null = null;
  private openDropdown: 'cpu' | 'syntax' | 'tools' | null = null;
  private hoveredCpu: CpuArch | null = null;
  private hoveredSyntax: AsmSyntax | null = null;
  private tools: HardwareToolsState = {
    showFpuPanel: false,
    fpuCoprocessor: false,
    showSimdPanel: false,
  };

  constructor(
    parentEl: HTMLElement,
    workspace: WorkspaceManager,
    callbacks: BottomBarCallbacks = {}
  ) {
    this.parentEl = parentEl;
    this.workspace = workspace;
    this.callbacks = callbacks;

    this.container = document.createElement('footer');
    this.container.className = 'vscode-bottombar';
    this.container.id = 'vscode-bottombar';
    this.parentEl.appendChild(this.container);
    this.bindMenuKeys();

    if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
      window.addEventListener('click', () => {
        if (this.openDropdown !== null) {
          this.openDropdown = null;
          this.hoveredCpu = null;
          this.hoveredSyntax = null;
          this.render();
        }
      });
    }

    this.render();
  }

  setSyntaxWarning(hint?: DetectedSyntaxHint | null): void {
    const next = hint ?? null;
    const same =
      (this.syntaxWarning === null && next === null) ||
      (this.syntaxWarning !== null &&
        next !== null &&
        this.syntaxWarning.syntax === next.syntax &&
        this.syntaxWarning.reason === next.reason);
    if (same) return;
    this.syntaxWarning = next;
    this.render();
  }

  setToolsState(tools: HardwareToolsState): void {
    this.tools = { ...tools };
    this.render();
  }

  render(): void {
    const proj = this.workspace.getProject();
    const currentArch: CpuArch = proj.cpuArch || '8086';
    const spec = getCpuSpec(currentArch);
    const supportedSyntaxes = getSupportedSyntaxesForCpu(currentArch);
    const currentSyntax: AsmSyntax =
      proj.asmSyntax && supportedSyntaxes.includes(proj.asmSyntax)
        ? proj.asmSyntax
        : getDefaultSyntaxForCpu(currentArch);

    const previewCpu = this.hoveredCpu ?? currentArch;
    const previewSyntax = this.hoveredSyntax ?? currentSyntax;

    const cpuItemsHtml = CPU_ORDER.map((arch) => {
      const s = CPU_SPECS[arch];
      const active = arch === currentArch;
      return `
        <button type="button" role="menuitemradio" aria-checked="${active ? 'true' : 'false'}" class="bottombar-dropdown-item ${active ? 'active' : ''}" data-cpu="${arch}">
          <span class="dd-check">${active ? '✓' : ''}</span>
          <span>${this.escapeHtml(s.shortBadge)}</span>
        </button>
      `;
    }).join('');

    const syntaxItemsHtml = supportedSyntaxes.map((syn) => {
      const s = SYNTAX_SPECS[syn];
      const active = syn === currentSyntax;
      return `
        <button type="button" role="menuitemradio" aria-checked="${active ? 'true' : 'false'}" class="bottombar-dropdown-item ${active ? 'active' : ''}" data-syntax="${syn}">
          <span class="dd-check">${active ? '✓' : ''}</span>
          <span>${this.escapeHtml(s.shortLabel)}</span>
        </button>
      `;
    }).join('');

    const warningHtml = this.syntaxWarning && this.syntaxWarning.syntax !== currentSyntax
      ? `
        <button
          id="bottom-syntax-warning"
          class="bottombar-syntax-warning"
          data-target-syntax="${this.syntaxWarning.syntax}"
          title="Kodda ${SYNTAX_SPECS[this.syntaxWarning.syntax].shortLabel} sözdizimi (${this.escapeHtml(this.syntaxWarning.reason)}) algılandı. Tıklayarak ${SYNTAX_SPECS[this.syntaxWarning.syntax].shortLabel} sözdizimine geçin."
        >
          <span class="warning-icon">⚠️</span>
          <span>${SYNTAX_SPECS[this.syntaxWarning.syntax].shortLabel} algılandı · Geç</span>
        </button>
      `
      : '';

    this.container.innerHTML = `
      <div class="bottombar-left">
        <div class="bottombar-item bottombar-select-wrap ${this.openDropdown === 'cpu' ? 'is-open' : ''}" id="bottom-cpu-wrap">
          <span class="bottombar-label">İşlemci</span>
          <button type="button" id="bottom-cpu-btn" class="bottombar-select bottombar-dropdown-trigger" aria-haspopup="menu" aria-expanded="${this.openDropdown === 'cpu' ? 'true' : 'false'}" aria-controls="bottom-cpu-menu" aria-label="İşlemci nesli">
            <span>${this.escapeHtml(spec.shortBadge)}</span>
            <span class="dd-caret">▾</span>
          </button>
          <div class="bottombar-dropdown-menu ${this.openDropdown === 'cpu' ? 'open' : ''}" id="bottom-cpu-menu" role="menu" aria-label="İşlemci nesli">
            ${cpuItemsHtml}
          </div>
          <div class="bottombar-hover-tooltip" id="bottom-cpu-tooltip">
            <strong>${this.escapeHtml(getCpuSpec(previewCpu).label)}</strong>
            <span>${this.escapeHtml(CPU_DIFF_HINTS[previewCpu])}</span>
          </div>
        </div>

        <span class="bottombar-sep">|</span>

        <div class="bottombar-item bottombar-select-wrap ${this.openDropdown === 'syntax' ? 'is-open' : ''}" id="bottom-syntax-wrap">
          <span class="bottombar-label">Sözdizimi</span>
          <button type="button" id="bottom-syntax-btn" class="bottombar-select bottombar-dropdown-trigger" aria-haspopup="menu" aria-expanded="${this.openDropdown === 'syntax' ? 'true' : 'false'}" aria-controls="bottom-syntax-menu" aria-label="Assembly sözdizimi">
            <span>${this.escapeHtml(SYNTAX_SPECS[currentSyntax].shortLabel)}</span>
            <span class="dd-caret">▾</span>
          </button>
          <div class="bottombar-dropdown-menu ${this.openDropdown === 'syntax' ? 'open' : ''}" id="bottom-syntax-menu" role="menu" aria-label="Sözdizimi">
            ${syntaxItemsHtml}
          </div>
          <div class="bottombar-hover-tooltip" id="bottom-syntax-tooltip">
            <strong>${this.escapeHtml(SYNTAX_SPECS[previewSyntax].label)}</strong>
            <span>${this.escapeHtml(SYNTAX_DIFF_HINTS[previewSyntax])}</span>
          </div>
        </div>

        ${warningHtml}
      </div>

      <div class="bottombar-right">
        <span class="bottombar-part-summary" title="${this.escapeHtml(spec.maxMemoryLabel)}">
          IBM PC Bellek · ${this.escapeHtml(spec.maxMemoryLabel)}
        </span>
        <span class="bottombar-sep">|</span>
        <div class="bottombar-item bottombar-select-wrap ${this.openDropdown === 'tools' ? 'is-open' : ''}" id="bottom-tools-wrap">
          <button type="button" id="bottom-tools-btn" class="bottombar-select bottombar-dropdown-trigger" aria-haspopup="menu" aria-expanded="${this.openDropdown === 'tools' ? 'true' : 'false'}" aria-controls="bottom-tools-menu" title="Ek donanım ve yazmaç panelleri">
            <span>⚙ Araçlar${(this.tools.showFpuPanel || this.tools.showSimdPanel || (!isCpuAtLeast(currentArch, '80486') && this.tools.fpuCoprocessor)) ? ' •' : ''}</span>
            <span class="dd-caret">▾</span>
          </button>
          <div class="bottombar-dropdown-menu bottombar-dropdown-menu--right ${this.openDropdown === 'tools' ? 'open' : ''}" id="bottom-tools-menu" role="menu" aria-label="Ek Donanım ve Araçlar">
            <button type="button" role="menuitemcheckbox" aria-checked="${this.tools.showFpuPanel ? 'true' : 'false'}" class="bottombar-dropdown-item ${this.tools.showFpuPanel ? 'active' : ''}" data-tool="showFpuPanel">
              <span class="dd-check">${this.tools.showFpuPanel ? '✓' : ''}</span>
              <span>x87 FPU Paneli (ST0–ST7)</span>
            </button>
            <button type="button" role="menuitemcheckbox" aria-checked="${(isCpuAtLeast(currentArch, '80486') || this.tools.fpuCoprocessor) ? 'true' : 'false'}" class="bottombar-dropdown-item ${(isCpuAtLeast(currentArch, '80486') || this.tools.fpuCoprocessor) ? 'active' : ''} ${isCpuAtLeast(currentArch, '80486') ? 'is-disabled' : ''}" data-tool="fpuCoprocessor" ${isCpuAtLeast(currentArch, '80486') ? 'title="80486DX ve sonrasında FPU işlemciye dahildir"' : 'title="8086–80386 için harici 8087/287/387 eşlik işlemcisini tak/çıkar"'}>
              <span class="dd-check">${(isCpuAtLeast(currentArch, '80486') || this.tools.fpuCoprocessor) ? '✓' : ''}</span>
              <span>${isCpuAtLeast(currentArch, '80486') ? 'x87 FPU (Dahili)' : '8087/287/387 Eşlik İşlemcisi'}</span>
            </button>
            <button type="button" role="menuitemcheckbox" aria-checked="${this.tools.showSimdPanel ? 'true' : 'false'}" class="bottombar-dropdown-item ${this.tools.showSimdPanel ? 'active' : ''} ${!isCpuAtLeast(currentArch, 'pentium') ? 'is-disabled' : ''}" data-tool="showSimdPanel" ${!isCpuAtLeast(currentArch, 'pentium') ? 'title="MMX/SSE/AVX için Pentium+ veya x86-64 seçin"' : ''}>
              <span class="dd-check">${this.tools.showSimdPanel ? '✓' : ''}</span>
              <span>SIMD Paneli (${currentArch === 'x86_64' ? 'YMM/XMM' : 'XMM'})</span>
            </button>
          </div>
        </div>
      </div>
    `;

    this.bindEvents();
  }

  /** Kurucuda bir kez bağlanır: kapsayıcı render'lar arasında kalıcıdır. */
  private bindMenuKeys(): void {
    this.container.addEventListener('keydown', (e: KeyboardEvent) => {
      if (this.openDropdown === null) return;
      const menuSel = this.openDropdown === 'cpu' ? '#bottom-cpu-menu' : this.openDropdown === 'syntax' ? '#bottom-syntax-menu' : '#bottom-tools-menu';
      const btnSel = this.openDropdown === 'cpu' ? '#bottom-cpu-btn' : this.openDropdown === 'syntax' ? '#bottom-syntax-btn' : '#bottom-tools-btn';
      const menu = this.container.querySelector(menuSel);
      if (e.key === 'Escape') {
        this.openDropdown = null;
        this.render();
        this.container.querySelector<HTMLElement>(btnSel)?.focus();
        e.stopPropagation();
        return;
      }
      if (moveMenuFocus(e, menu)) e.preventDefault();
    });
  }

  private bindEvents(): void {
    const cpuBtn = this.container.querySelector('#bottom-cpu-btn');
    cpuBtn?.addEventListener('click', (e) => {
      e.stopPropagation();
      this.openDropdown = this.openDropdown === 'cpu' ? null : 'cpu';
      this.hoveredCpu = null;
      this.render();
      if ((e as MouseEvent).detail === 0 && this.openDropdown === 'cpu') {
        focusFirstMenuItem(this.container.querySelector('#bottom-cpu-menu'));
      }
    });

    const syntaxBtn = this.container.querySelector('#bottom-syntax-btn');
    syntaxBtn?.addEventListener('click', (e) => {
      e.stopPropagation();
      this.openDropdown = this.openDropdown === 'syntax' ? null : 'syntax';
      this.hoveredSyntax = null;
      this.render();
      if ((e as MouseEvent).detail === 0 && this.openDropdown === 'syntax') {
        focusFirstMenuItem(this.container.querySelector('#bottom-syntax-menu'));
      }
    });

    const cpuTooltip = this.container.querySelector('#bottom-cpu-tooltip');
    this.container.querySelectorAll<HTMLButtonElement>('#bottom-cpu-menu .bottombar-dropdown-item').forEach((item) => {
      const arch = item.getAttribute('data-cpu') as CpuArch | null;
      if (!arch) return;
      item.addEventListener('mouseenter', () => {
        this.hoveredCpu = arch;
        if (cpuTooltip) {
          cpuTooltip.innerHTML = `<strong>${this.escapeHtml(getCpuSpec(arch).label)}</strong><span>${this.escapeHtml(CPU_DIFF_HINTS[arch])}</span>`;
        }
      });
      item.addEventListener('click', (e) => {
        e.stopPropagation();
        this.openDropdown = null;
        this.hoveredCpu = null;
        if (arch in CPU_SPECS) {
          this.callbacks.onCpuArchChange?.(arch);
        }
      });
    });

    const syntaxTooltip = this.container.querySelector('#bottom-syntax-tooltip');
    this.container.querySelectorAll<HTMLButtonElement>('#bottom-syntax-menu .bottombar-dropdown-item').forEach((item) => {
      const syn = item.getAttribute('data-syntax') as AsmSyntax | null;
      if (!syn) return;
      item.addEventListener('mouseenter', () => {
        this.hoveredSyntax = syn;
        if (syntaxTooltip) {
          syntaxTooltip.innerHTML = `<strong>${this.escapeHtml(SYNTAX_SPECS[syn].label)}</strong><span>${this.escapeHtml(SYNTAX_DIFF_HINTS[syn])}</span>`;
        }
      });
      item.addEventListener('click', (e) => {
        e.stopPropagation();
        this.openDropdown = null;
        this.hoveredSyntax = null;
        if (syn in SYNTAX_SPECS) {
          this.callbacks.onSyntaxChange?.(syn);
        }
      });
    });

    const warnBtn = this.container.querySelector('#bottom-syntax-warning') as HTMLButtonElement | null;
    warnBtn?.addEventListener('click', () => {
      const target = warnBtn.getAttribute('data-target-syntax') as AsmSyntax | null;
      if (target && target in SYNTAX_SPECS) {
        this.syntaxWarning = null;
        this.callbacks.onSyntaxChange?.(target);
      }
    });

    const toolsBtn = this.container.querySelector('#bottom-tools-btn');
    toolsBtn?.addEventListener('click', (e) => {
      e.stopPropagation();
      this.openDropdown = this.openDropdown === 'tools' ? null : 'tools';
      this.render();
      if ((e as MouseEvent).detail === 0 && this.openDropdown === 'tools') {
        focusFirstMenuItem(this.container.querySelector('#bottom-tools-menu'));
      }
    });

    this.container.querySelectorAll<HTMLButtonElement>('#bottom-tools-menu .bottombar-dropdown-item').forEach((item) => {
      const key = item.getAttribute('data-tool') as keyof HardwareToolsState | null;
      if (!key) return;
      item.addEventListener('click', (e) => {
        e.stopPropagation();
        const arch: CpuArch = this.workspace.getProject().cpuArch || '8086';
        if (key === 'fpuCoprocessor' && isCpuAtLeast(arch, '80486')) return;
        if (key === 'showSimdPanel' && !isCpuAtLeast(arch, 'pentium')) return;
        this.tools = { ...this.tools, [key]: !this.tools[key] };
        if (key === 'fpuCoprocessor' && this.tools.fpuCoprocessor) {
          this.tools.showFpuPanel = true;
        }
        this.callbacks.onToolsChange?.({ ...this.tools });
        this.render();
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
