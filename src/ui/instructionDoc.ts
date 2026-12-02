import {
  CpuArch,
  CPU_ORDER,
  CPU_SPECS,
  isCpuAtLeast,
  type AsmSyntax,
  getSupportedSyntaxesForCpu,
} from '../cpu/isaSpec.js';
import {
  type ManualSyntax,
  MANUAL_SYNTAX_LABELS,
  MANUAL_SYNTAX_HINTS,
  convertExample,
  isMasmOnlyExample,
} from './syntaxConvert.js';
import {
  INSTRUCTIONS,
  CATEGORIES,
  InstructionDetail,
  ADDRESSING_MODES,
  ARCHITECTURE_GUIDE,
  FLAGS_GUIDE,
  MODERN_ADDRESSING_MODES,
  MODERN_ARCHITECTURE_GUIDE,
  MODERN_FLAGS_GUIDE,
} from './instructionData.js';
import {
  buildExampleSection,
  buildInterruptSection,
  renderReferenceSection,
  type ReferenceHelpers,
  type ReferenceState,
} from './referenceSections.js';
import { CODE_EXAMPLES } from './examplesData.js';

export type ManualSection = 'instructions' | 'interrupts' | 'examples' | 'addressing' | 'architecture' | 'flags';

export interface InstructionDocOptions {
  initialCpu?: CpuArch | 'all';
  /** Örneklerin ilk gösterileceği sözdizimi (genelde projenin sözdizimi). */
  initialSyntax?: AsmSyntax;
}

export interface InstructionDocCallbacks {
  onReturnToEditor: () => void;
  /** requires16Bit: kod yalnızca 16-bit gerçek modda çalışır (tam örnek programlar). */
  onInsertCodeToEditor?: (title: string, code: string, syntax?: AsmSyntax, requires16Bit?: boolean) => void;
  onSectionChange?: (section: ManualSection) => void;
  onCpuFilterChange?: (arch: CpuArch | 'all') => void;
}

const CPU_BADGE_LABELS: Record<CpuArch, string> = {
  '8086': '8086',
  '80186': '80186+',
  '80286': '80286+',
  '80386': '80386+',
  '80486': '80486+',
  'pentium': 'Pentium+',
  'x86_64': 'x86-64',
};

const CPU_BADGE_STYLES: Record<CpuArch, string> = {
  '8086': 'background: var(--surface-2); color: var(--text-2); border: 1px solid var(--line-strong);',
  '80186': 'background: color-mix(in srgb, var(--tint-sky) 10%, var(--surface-1)); color: var(--tint-sky); border: 1px solid color-mix(in srgb, var(--tint-sky) 30%, var(--surface-1));',
  '80286': 'background: color-mix(in srgb, var(--tint-blue) 10%, var(--surface-1)); color: var(--tint-blue); border: 1px solid color-mix(in srgb, var(--tint-blue) 30%, var(--surface-1));',
  '80386': 'background: color-mix(in srgb, var(--tint-blue) 10%, var(--surface-1)); color: var(--tint-blue); border: 1px solid color-mix(in srgb, var(--tint-blue) 30%, var(--surface-1));',
  '80486': 'background: color-mix(in srgb, var(--tint-green) 10%, var(--surface-1)); color: var(--tint-green); border: 1px solid color-mix(in srgb, var(--tint-green) 30%, var(--surface-1));',
  'pentium': 'background: color-mix(in srgb, var(--tint-amber) 10%, var(--surface-1)); color: var(--tint-amber); border: 1px solid color-mix(in srgb, var(--tint-amber) 30%, var(--surface-1));',
  'x86_64': 'background: color-mix(in srgb, var(--tint-violet) 10%, var(--surface-1)); color: var(--tint-violet); border: 1px solid color-mix(in srgb, var(--tint-violet) 30%, var(--surface-1));',
};

export class InstructionDoc {
  private container: HTMLElement;
  private callbacks: InstructionDocCallbacks;
  private activeSection: ManualSection = 'instructions';
  private activeCategory: string = 'all';
  private searchQuery: string = '';
  private selectedOpcode: string = 'MOV';
  private cpuFilter: CpuArch | 'all' = 'all';
  private exampleSyntax: ManualSyntax = 'masm';
  private interruptState: ReferenceState = { category: 'all', query: '', selected: '' };
  private exampleState: ReferenceState = { category: 'all', query: '', selected: '' };

  constructor(
    container: HTMLElement,
    callbacks: InstructionDocCallbacks,
    options?: InstructionDocOptions
  ) {
    this.container = container;
    this.callbacks = callbacks;
    this.cpuFilter = options?.initialCpu ?? 'all';
    this.exampleSyntax = options?.initialSyntax ?? 'masm';
    this.render();
  }

  /** Örnek kodların gösterileceği sözdizimini ayarlar (ör. proje sözdizimi değişince). */
  public setPreferredSyntax(syntax: AsmSyntax): void {
    if (this.exampleSyntax === syntax) return;
    this.exampleSyntax = syntax;
    this.renderDetail();
  }

  /** Seçili işlemcide kullanılabilen sözdizimleri + bilgi amaçlı AT&T. */
  private getAvailableSyntaxes(): ManualSyntax[] {
    const base: AsmSyntax[] = this.cpuFilter === 'all'
      ? ['masm', 'tasm', 'nasm', 'gas']
      : (['masm', 'tasm', 'nasm', 'gas'] as AsmSyntax[]).filter((s) => getSupportedSyntaxesForCpu(this.cpuFilter as CpuArch).includes(s));
    return [...base, 'att'];
  }

  private getActiveSyntax(): ManualSyntax {
    const avail = this.getAvailableSyntaxes();
    return avail.includes(this.exampleSyntax) ? this.exampleSyntax : avail[0];
  }

  public setCpuFilter(arch: CpuArch | 'all'): void {
    this.cpuFilter = arch;
    this.render();
  }

  public getCpuFilter(): CpuArch | 'all' {
    return this.cpuFilter;
  }

  public openInstruction(opcode: string): void {
    const normalized = opcode.trim().toUpperCase();
    const matched = this.findInstructionByOpcode(normalized);
    if (matched) {
      this.selectedOpcode = matched.opcode;
      if (!this.isInstructionSupported(matched, this.cpuFilter)) {
        this.cpuFilter = 'all';
      }
      if (this.activeCategory !== 'all' && matched.category !== this.activeCategory) {
        this.activeCategory = 'all';
      }
    } else {
      this.selectedOpcode = normalized;
    }
    this.activeSection = 'instructions';
    this.searchQuery = '';
    this.render();
  }

  public getSection(): ManualSection {
    return this.activeSection;
  }

  public openSection(section: ManualSection): void {
    this.activeSection = section;
    this.render();
    this.callbacks.onSectionChange?.(section);
  }

  render(): void {
    const cpuSupportedInstructions = this.getCpuSupportedInstructions();
    const setCountLabel =
      this.cpuFilter === 'all'
        ? `${INSTRUCTIONS.length}`
        : `${cpuSupportedInstructions.length}/${INSTRUCTIONS.length}`;

    this.container.innerHTML = `
      <div class="reference-doc-container">
        <!-- Top Navigation Bar -->
        <div class="reference-doc-topbar">
          <div class="reference-doc-breadcrumb">
            <button class="btn-back-editor" id="btn-back-editor">
              <span aria-hidden="true">←</span> Editöre dön
            </button>
            <span class="bc-sep" aria-hidden="true">/</span>
            <span class="bc-item highlight" id="ref-bc-active">${this.getBreadcrumbTitle(this.activeSection)}</span>
          </div>

          <div class="manual-section-nav">
            <button class="btn-sec-nav-pill ${this.activeSection === 'instructions' ? 'active' : ''}" data-section="instructions">Komut seti (${setCountLabel})</button>
            <button class="btn-sec-nav-pill ${this.activeSection === 'interrupts' ? 'active' : ''}" data-section="interrupts">Kesmeler</button>
            <button class="btn-sec-nav-pill ${this.activeSection === 'examples' ? 'active' : ''}" data-section="examples">Örnekler</button>
            <button class="btn-sec-nav-pill ${this.activeSection === 'addressing' ? 'active' : ''}" data-section="addressing">Adresleme modları</button>
            <button class="btn-sec-nav-pill ${this.activeSection === 'architecture' ? 'active' : ''}" data-section="architecture">İşlemci mimarisi</button>
            <button class="btn-sec-nav-pill ${this.activeSection === 'flags' ? 'active' : ''}" data-section="flags">Bayraklar ve atlamalar</button>
          </div>

          <!-- Sağ köşe: işlemci seçimi; kılavuz yalnızca bu işlemcinin komutlarını gösterir -->
          <div class="docs-cpu-filter-wrap" title="Kılavuzu seçilen işlemciye göre süz">
            <label for="manual-cpu-filter">İşlemci</label>
            <select id="manual-cpu-filter" class="docs-cpu-filter">
              <option value="all" ${this.cpuFilter === 'all' ? 'selected' : ''}>Tüm nesiller</option>
              ${CPU_ORDER.map(arch => `
                <option value="${arch}" ${this.cpuFilter === arch ? 'selected' : ''}>${this.escapeHtml(CPU_SPECS[arch].label)}</option>
              `).join('')}
            </select>
          </div>
        </div>

        <!-- Section 1: Instructions Master-Detail -->
        <div class="manual-section-content" id="section-instructions" style="${this.activeSection === 'instructions' ? 'display: block;' : 'display: none;'}">
          <!-- Search & Category Filter Toolbar -->
          <div class="docs-toolbar" style="padding: 12px 16px; background: var(--surface-2); border-bottom: 1px solid var(--border-color); display: flex; flex-direction: column; gap: 10px;">
            <div class="docs-search-wrap" style="position: relative; max-width: 600px;">
              <span class="docs-search-icon" style="position: absolute; left: 12px; top: 50%; transform: translateY(-50%); font-size: 14px; opacity: 0.6;">🔍</span>
              <input type="text" id="manual-search-input" class="docs-search-input" value="${this.escapeHtml(this.searchQuery)}" placeholder="Komut veya açıklama ara... (örn: MOV, MOVZX, PUSHA, SYSCALL, CMPXCHG, REL)" style="width: 100%; padding: 8px 36px 8px 34px; border: 1px solid var(--border-dark); border-radius: 6px; font-size: 13px;" />
              <button id="manual-search-clear" class="docs-search-clear" style="position: absolute; right: 10px; top: 50%; transform: translateY(-50%); background: none; border: none; font-size: 14px; cursor: pointer; display: ${this.searchQuery ? 'block' : 'none'};" title="Temizle">✕</button>
            </div>
            <div class="docs-categories-wrap" id="manual-categories-wrap" style="display: flex; flex-wrap: wrap; gap: 6px;">
              ${CATEGORIES.map(cat => `
                <button class="docs-cat-btn ${cat.id === this.activeCategory ? 'active' : ''}" data-cat="${cat.id}">
                  ${cat.label}
                </button>
              `).join('')}
            </div>
          </div>

          <!-- Master-Detail Grid -->
          <div class="docs-master-detail">
            <!-- Left List Panel -->
            <div class="docs-list-panel" id="manual-list-panel"></div>

            <!-- Right Detail Panel -->
            <div class="docs-detail-panel" id="manual-detail-panel"></div>
          </div>
        </div>

        <div class="manual-section-content" id="section-interrupts" style="${this.activeSection === 'interrupts' ? 'display: block;' : 'display: none;'}"></div>
        <div class="manual-section-content" id="section-examples" style="${this.activeSection === 'examples' ? 'display: block;' : 'display: none;'}"></div>

        <!-- Section 2: Addressing Modes -->
        <div class="manual-section-content" id="section-addressing" style="${this.activeSection === 'addressing' ? 'display: block;' : 'display: none;'} padding: 24px; max-width: 1200px; margin: 0 auto;">
          <div id="manual-addressing-container"></div>
        </div>

        <!-- Section 3: Architecture -->
        <div class="manual-section-content" id="section-architecture" style="${this.activeSection === 'architecture' ? 'display: block;' : 'display: none;'} padding: 24px; max-width: 1200px; margin: 0 auto;">
          <div id="manual-architecture-container"></div>
        </div>

        <!-- Section 4: Flags & Jump Matrix -->
        <div class="manual-section-content" id="section-flags" style="${this.activeSection === 'flags' ? 'display: block;' : 'display: none;'} padding: 24px; max-width: 1200px; margin: 0 auto;">
          <div id="manual-flags-container"></div>
        </div>
      </div>
    `;

    this.bindEvents();
    this.renderList();
    this.renderDetail();
    this.renderAddressingModes();
    this.renderArchitecture();
    this.renderFlags();
    this.renderInterrupts();
    this.renderExamples();
  }

  private referenceHelpers(): ReferenceHelpers {
    return {
      escapeHtml: (s) => this.escapeHtml(s),
      formatCode: (s) => this.formatExampleCode(s),
      generationBadge: (minCpu, removedIn64) => this.getGenerationBadgeHtml(minCpu, removedIn64),
    };
  }

  private renderInterrupts(): void {
    const host = this.container.querySelector('#section-interrupts') as HTMLElement | null;
    if (!host) return;
    const helpers = this.referenceHelpers();
    renderReferenceSection(host, helpers, buildInterruptSection(helpers, this.cpuFilter), this.interruptState,
      (detail) => this.bindReferenceButtons(detail));
  }

  private renderExamples(): void {
    const host = this.container.querySelector('#section-examples') as HTMLElement | null;
    if (!host) return;
    const helpers = this.referenceHelpers();
    const section = buildExampleSection(helpers, Boolean(this.callbacks.onInsertCodeToEditor));
    renderReferenceSection(host, helpers, section, this.exampleState,
      (detail) => this.bindReferenceButtons(detail));
  }

  private bindReferenceButtons(detail: HTMLElement): void {
    detail.querySelectorAll<HTMLButtonElement>('.ref-copy-code').forEach(btn => {
      btn.addEventListener('click', () => {
        const code = btn.getAttribute('data-code');
        if (!code) return;
        navigator.clipboard.writeText(code);
        const orig = btn.textContent;
        btn.textContent = '✓ Kopyalandı!';
        setTimeout(() => { btn.textContent = orig; }, 1500);
      });
    });
    detail.querySelectorAll<HTMLButtonElement>('.ref-use-example').forEach(btn => {
      btn.addEventListener('click', () => {
        const ex = CODE_EXAMPLES.find(e => e.id === btn.getAttribute('data-example'));
        if (!ex) return;
        this.callbacks.onInsertCodeToEditor?.(
          `ornek_${ex.id.replace(/-/g, '_')}.asm`,
          `; Örnek: ${ex.title}\n${ex.code}\n`,
          'masm',
          true,
        );
      });
    });
  }

  private bindEvents(): void {
    // Return to Editor
    const backBtn = this.container.querySelector('#btn-back-editor');
    backBtn?.addEventListener('click', () => {
      this.callbacks.onReturnToEditor();
    });

    // CPU Generation Filter
    const cpuFilterSelect = this.container.querySelector('#manual-cpu-filter') as HTMLSelectElement | null;
    cpuFilterSelect?.addEventListener('change', () => {
      const val = (cpuFilterSelect.value || 'all') as CpuArch | 'all';
      this.cpuFilter = val;
      this.callbacks.onCpuFilterChange?.(val);
      this.render();
    });

    // Section Pill Navigation
    const sectionBtns = this.container.querySelectorAll<HTMLButtonElement>('.btn-sec-nav-pill');
    sectionBtns.forEach(btn => {
      btn.addEventListener('click', () => {
        const sec = btn.getAttribute('data-section') as ManualSection;
        if (sec) {
          this.activeSection = sec;
          sectionBtns.forEach(b => b.classList.remove('active'));
          btn.classList.add('active');

          const allSecs = this.container.querySelectorAll<HTMLElement>('.manual-section-content');
          allSecs.forEach(s => s.style.display = 'none');
          const target = this.container.querySelector<HTMLElement>(`#section-${sec}`);
          if (target) target.style.display = 'block';
          this.callbacks.onSectionChange?.(sec);

          const bc = this.container.querySelector('#ref-bc-active');
          if (bc) {
            bc.textContent = this.getBreadcrumbTitle(sec);
          }
        }
      });
    });

    // Category Filter Selection
    const catWrap = this.container.querySelector('#manual-categories-wrap');
    catWrap?.addEventListener('click', (e) => {
      const btn = (e.target as HTMLElement).closest('.docs-cat-btn') as HTMLButtonElement;
      if (!btn) return;
      catWrap.querySelectorAll('.docs-cat-btn').forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
      this.activeCategory = btn.getAttribute('data-cat') || 'all';
      this.renderList();
    });

    // Search Input
    const searchInput = this.container.querySelector('#manual-search-input') as HTMLInputElement;
    const clearBtn = this.container.querySelector('#manual-search-clear') as HTMLButtonElement;
    if (searchInput && clearBtn) {
      searchInput.value = this.searchQuery;
      clearBtn.style.display = this.searchQuery ? 'block' : 'none';

      searchInput.addEventListener('input', () => {
        this.searchQuery = searchInput.value;
        clearBtn.style.display = this.searchQuery.trim() ? 'block' : 'none';
        this.renderList();
      });

      clearBtn.addEventListener('click', () => {
        searchInput.value = '';
        this.searchQuery = '';
        clearBtn.style.display = 'none';
        this.renderList();
        searchInput.focus();
      });
    }
  }

  private getBreadcrumbTitle(sec: ManualSection): string {
    const genPrefix =
      this.cpuFilter === 'all' ? 'x86' : CPU_SPECS[this.cpuFilter].shortBadge;
    switch (sec) {
      case 'instructions':
        return `📖 ${genPrefix} Komut Manueli`;
      case 'interrupts':
        return `⚡ ${genPrefix} Kesme Kılavuzu`;
      case 'examples':
        return '🧩 Örnek Programlar';
      case 'addressing':
        return `🎯 ${genPrefix} Adresleme Modları`;
      case 'architecture':
        return `📐 ${genPrefix} Mimarisi`;
      case 'flags':
        return `🏳️ ${this.getFlagsRegisterName()} & Atlama`;
    }
  }

  private getFlagsRegisterName(): string {
    if (this.cpuFilter === 'all') return 'FLAGS / EFLAGS / RFLAGS';
    if (this.cpuFilter === 'x86_64') return 'RFLAGS (64-bit)';
    if (isCpuAtLeast(this.cpuFilter, '80386')) return 'EFLAGS (32-bit)';
    return 'FLAGS (16-bit)';
  }

  private findInstructionByOpcode(normalizedUpper: string): InstructionDetail | undefined {
    const exact = INSTRUCTIONS.find(i => i.opcode.toUpperCase() === normalizedUpper);
    if (exact) return exact;
    return INSTRUCTIONS.find(i =>
      i.opcode
        .split('/')
        .map(part => part.trim().toUpperCase())
        .includes(normalizedUpper)
    );
  }

  private isInstructionSupported(inst: InstructionDetail, arch: CpuArch | 'all'): boolean {
    if (arch === 'all') return true;
    const minCpu = inst.minCpu ?? '8086';
    if (!isCpuAtLeast(arch, minCpu)) return false;
    if (arch === 'x86_64' && inst.removedIn64) return false;
    return true;
  }

  private getCpuSupportedInstructions(): InstructionDetail[] {
    return INSTRUCTIONS.filter(inst => this.isInstructionSupported(inst, this.cpuFilter));
  }

  private getFilteredInstructions(): InstructionDetail[] {
    const q = this.searchQuery.trim().toLowerCase();
    return INSTRUCTIONS.filter(inst => {
      if (!this.isInstructionSupported(inst, this.cpuFilter)) {
        return false;
      }
      if (this.activeCategory !== 'all' && inst.category !== this.activeCategory) {
        return false;
      }
      if (q) {
        const inOpcode = inst.opcode.toLowerCase().includes(q);
        const inName = inst.name.toLowerCase().includes(q);
        const inSummary = inst.summary.toLowerCase().includes(q);
        const inVariations = inst.variations.some(v =>
          v.syntax.toLowerCase().includes(q) ||
          v.description.toLowerCase().includes(q) ||
          v.example.toLowerCase().includes(q) ||
          (v.addressingMode && v.addressingMode.toLowerCase().includes(q))
        );
        return inOpcode || inName || inSummary || inVariations;
      }
      return true;
    });
  }

  private getCpuBadgeLabel(minCpu: CpuArch = '8086'): string {
    return CPU_BADGE_LABELS[minCpu] ?? '8086';
  }

  private getGenerationBadgeHtml(minCpu: CpuArch = '8086', removedIn64?: boolean): string {
    const label = this.getCpuBadgeLabel(minCpu);
    const palette = CPU_BADGE_STYLES[minCpu] ?? CPU_BADGE_STYLES['8086'];
    const baseStyle = `display: inline-flex; align-items: center; padding: 2px 7px; border-radius: 4px; font-size: 10.5px; font-weight: 700; line-height: 1.3; white-space: nowrap; ${palette}`;
    const minBadge = `<span class="docs-cpu-badge docs-cpu-badge--${minCpu}" style="${baseStyle}">${this.escapeHtml(label)}</span>`;
    if (!removedIn64) return minBadge;
    const removedStyle =
      'display: inline-flex; align-items: center; padding: 2px 7px; border-radius: 4px; font-size: 10.5px; font-weight: 700; line-height: 1.3; white-space: nowrap; background: color-mix(in srgb, var(--tint-rose) 10%, var(--surface-1)); color: var(--tint-rose); border: 1px solid color-mix(in srgb, var(--tint-rose) 30%, var(--surface-1));';
    return `${minBadge}<span class="docs-cpu-badge docs-cpu-badge-removed" style="${removedStyle}">x86-64'te Kaldırıldı</span>`;
  }

  private renderList(): void {
    const listPanel = this.container.querySelector('#manual-list-panel') as HTMLElement;
    if (!listPanel) return;

    const items = this.getFilteredInstructions();

    if (items.length === 0) {
      listPanel.innerHTML = `
        <div class="docs-empty-list" style="text-align: center; padding: 40px 16px; color: var(--text-muted);">
          <span style="font-size: 28px;">🔍</span>
          <p style="margin-top: 8px;">Seçili işlemci nesli veya arama kriteriyle eşleşen komut bulunamadı.</p>
        </div>
      `;
      return;
    }

    if (!items.some(i => i.opcode === this.selectedOpcode)) {
      this.selectedOpcode = items[0].opcode;
      this.renderDetail();
    }

    listPanel.innerHTML = items.map(inst => {
      const isSelected = inst.opcode === this.selectedOpcode;
      const minCpu = inst.minCpu ?? '8086';
      return `
        <div class="docs-list-item ${isSelected ? 'active' : ''}" data-opcode="${this.escapeHtml(inst.opcode)}">
          <div class="docs-item-header" style="display: flex; justify-content: space-between; align-items: flex-start; gap: 6px;">
            <span class="docs-item-opcode">${this.escapeHtml(inst.opcode)}</span>
            <div class="docs-item-badges" style="display: flex; gap: 4px; align-items: center; flex-wrap: wrap; justify-content: flex-end;">
              ${this.getGenerationBadgeHtml(minCpu, inst.removedIn64)}
              <span class="docs-item-cat-badge">${this.escapeHtml(this.getCategoryLabel(inst.category))}</span>
            </div>
          </div>
          <div class="docs-item-name">${this.escapeHtml(inst.name)}</div>
          <div class="docs-item-summary">${this.escapeHtml(inst.summary)}</div>
        </div>
      `;
    }).join('');

    listPanel.querySelectorAll('.docs-list-item').forEach(el => {
      el.addEventListener('click', () => {
        const opcode = el.getAttribute('data-opcode');
        if (opcode) {
          this.selectedOpcode = opcode;
          listPanel.querySelectorAll('.docs-list-item').forEach(i => i.classList.remove('active'));
          el.classList.add('active');
          this.renderDetail();
        }
      });
    });
  }

  private renderDetail(): void {
    const detailPanel = this.container.querySelector('#manual-detail-panel') as HTMLElement;
    if (!detailPanel) return;

    const inst = INSTRUCTIONS.find(i => i.opcode === this.selectedOpcode);
    if (!inst) {
      detailPanel.innerHTML = `<div class="docs-no-selection" style="padding: 40px; text-align: center; color: var(--text-muted);">Lütfen soldaki listeden bir komut seçin.</div>`;
      return;
    }

    const minCpu = inst.minCpu ?? '8086';
    const minSpec = CPU_SPECS[minCpu];
    const compatWarning = this.buildCompatibilityWarning(inst);
    const syn = this.getActiveSyntax();
    const showCode = (example: string) => convertExample(example, syn);
    const masmOnlyHere = (example: string) => (syn === 'nasm' || syn === 'gas' || syn === 'att') && isMasmOnlyExample(example);

    detailPanel.innerHTML = `
      <div class="docs-detail-content">
        <!-- Main Header -->
        <div class="docs-detail-header" style="display: flex; justify-content: space-between; align-items: flex-start; gap: 10px; flex-wrap: wrap;">
          <div class="docs-detail-title-group">
            <h3 class="docs-detail-opcode">${this.escapeHtml(inst.opcode)}</h3>
            <span class="docs-detail-fullname">${this.escapeHtml(inst.name)}</span>
          </div>
          <div class="docs-detail-badges" style="display: flex; gap: 6px; align-items: center; flex-wrap: wrap;">
            ${this.getGenerationBadgeHtml(minCpu, inst.removedIn64)}
            <span class="docs-cat-badge-large">${this.escapeHtml(this.getCategoryLabel(inst.category))}</span>
          </div>
        </div>

        ${compatWarning}

        <!-- Description Box -->
        <div class="docs-info-box">
          <div class="docs-info-label">Açıklama:</div>
          <div class="docs-info-val">${this.escapeHtml(inst.summary)}</div>
        </div>

        <!-- Flags Box -->
        <div class="docs-flags-box">
          <span class="docs-flags-label">🏳️ Etkilenen Bayraklar:</span>
          <span class="docs-flags-val">${this.escapeHtml(inst.flags)}</span>
        </div>

        <!-- Special Hardware Rules Box if present -->
        ${inst.rules ? `
          <div class="docs-rules-box">
            <span class="docs-rules-icon">⚠️</span>
            <div class="docs-rules-text"><strong>${this.escapeHtml(this.getCpuBadgeLabel(minCpu))} Donanım Kuralı &amp; Not:</strong><br/>${this.escapeHtml(inst.rules).replace(/\n/g, '<br/>')}</div>
          </div>
        ` : ''}

        <!-- Variations Section -->
        <div class="docs-variations-section">
          <div class="docs-variations-head">
            <h4 class="docs-variations-title">Kullanım varyasyonları (${inst.variations.length})</h4>
            <div class="docs-syntax-switch" role="tablist" aria-label="Örnek kod sözdizimi">
              ${this.getAvailableSyntaxes().map((s) => `<button type="button" role="tab" class="docs-syntax-tab ${s === syn ? 'active' : ''}" aria-selected="${s === syn ? 'true' : 'false'}" data-syntax="${s}">${MANUAL_SYNTAX_LABELS[s]}</button>`).join('')}
            </div>
          </div>
          <p class="docs-syntax-hint">${this.escapeHtml(MANUAL_SYNTAX_HINTS[syn])}</p>
          <div class="docs-variations-grid">
            ${inst.variations.map((v, idx) => `
              <div class="docs-var-card">
                <div class="docs-var-header">
                  <div class="docs-var-syntax-wrap">
                    <span class="docs-var-syntax">${this.escapeHtml(v.syntax)}</span>
                    ${v.minCpu ? this.getGenerationBadgeHtml(v.minCpu) : ''}
                    ${v.addressingMode ? `<span class="docs-addressing-mode-badge" title="Adresleme Modu">🎯 ${this.escapeHtml(v.addressingMode)}</span>` : ''}
                  </div>
                  <span class="docs-var-badge">Varyasyon #${idx + 1}</span>
                </div>
                <p class="docs-var-desc">${this.escapeHtml(v.description)}</p>
                <div class="docs-example-box" style="background: #0f172a; border: 1px solid #1e293b; border-radius: 6px; overflow: hidden;">
                  <div class="docs-example-header" style="display: flex; justify-content: space-between; align-items: center; background: #1e293b; border-bottom: 1px solid #334155; padding: 6px 12px; color: #cbd5e1; font-size: 11px; font-weight: 700;">
                    <span>Örnek Kullanım:</span>
                    <div style="display: flex; gap: 6px;">
                      <button class="btn-copy-code" data-code="${this.escapeHtml(showCode(v.example))}" title="Kodu kopyala">Kopyala</button>
                      ${this.callbacks.onInsertCodeToEditor && syn !== 'att' && !masmOnlyHere(v.example) ? `
                        <button class="btn-use-in-editor" data-opcode="${this.escapeHtml(inst.opcode)}" data-origin="${minSpec.defaultOrigin.toString(16).toUpperCase()}H" data-code="${this.escapeHtml(v.example)}" data-syntax="${syn}" title="${MANUAL_SYNTAX_LABELS[syn]} sözdizimiyle yeni dosya olarak editöre aktar">Editöre aktar</button>
                      ` : ''}
                    </div>
                  </div>
                  <pre class="docs-example-code" style="margin: 0; padding: 12px 14px; background: #0f172a; color: #f8fafc; font-family: var(--font-mono); font-size: 12.5px; line-height: 1.65; overflow-x: auto; white-space: pre-wrap;"><code style="color: #f8fafc; background: transparent; font-family: inherit;">${this.formatExampleCode(showCode(v.example), syn === 'att' ? '#' : ';')}</code></pre>
                  ${masmOnlyHere(v.example) ? `<div class="docs-syntax-note">Bu örnek segment adlarını değer olarak kullanan MASM/TASM yapısıdır; ${MANUAL_SYNTAX_LABELS[syn]} düz (flat) modelinde birebir karşılığı yoktur. Gösterilen kod yalnızca yaklaşık karşılıktır.</div>` : ''}
                </div>
                ${v.note ? `<div class="docs-var-note">💡 <em>${this.escapeHtml(v.note)}</em></div>` : ''}
              </div>
            `).join('')}
          </div>
        </div>
      </div>
    `;

    // Sözdizimi sekmeleri
    detailPanel.querySelectorAll<HTMLButtonElement>('.docs-syntax-tab').forEach(btn => {
      btn.addEventListener('click', () => {
        const s = btn.getAttribute('data-syntax') as ManualSyntax | null;
        if (!s || s === this.exampleSyntax) return;
        this.exampleSyntax = s;
        const scroll = detailPanel.scrollTop;
        this.renderDetail();
        detailPanel.scrollTop = scroll;
        detailPanel.querySelector<HTMLButtonElement>(`.docs-syntax-tab[data-syntax="${s}"]`)?.focus();
      });
    });

    // Copy button events
    detailPanel.querySelectorAll<HTMLButtonElement>('.btn-copy-code').forEach(btn => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const code = btn.getAttribute('data-code');
        if (code) {
          navigator.clipboard.writeText(code);
          const orig = btn.textContent;
          btn.textContent = '✓ Kopyalandı!';
          setTimeout(() => { btn.textContent = orig; }, 1500);
        }
      });
    });

    // Use in editor button events
    detailPanel.querySelectorAll<HTMLButtonElement>('.btn-use-in-editor').forEach(btn => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const opcode = btn.getAttribute('data-opcode') || 'example';
        const originAttr = btn.getAttribute('data-origin');
        const activeOrigin =
          this.cpuFilter !== 'all'
            ? `${CPU_SPECS[this.cpuFilter].defaultOrigin.toString(16).toUpperCase()}H`
            : (originAttr || '100H');
        const code = btn.getAttribute('data-code');
        const syntax = (btn.getAttribute('data-syntax') || 'masm') as AsmSyntax;
        if (code && this.callbacks.onInsertCodeToEditor) {
          const masmCode = `ORG ${activeOrigin}\n\n; Örnek: ${opcode} Komutu Kullanımı (${MANUAL_SYNTAX_LABELS[syntax]})\n${code}\n\nHLT\n`;
          const formattedCode = convertExample(masmCode, syntax);
          this.callbacks.onInsertCodeToEditor(`${opcode.toLowerCase().replace(/[^a-z0-9]+/g, '_')}_${syntax}.asm`, formattedCode, syntax);
        }
      });
    });
  }

  private buildCompatibilityWarning(inst: InstructionDetail): string {
    const minCpu = inst.minCpu ?? '8086';
    if (this.cpuFilter === 'all') {
      if (inst.removedIn64) {
        return `
          <div class="docs-gen-warning-box" style="background: color-mix(in srgb, var(--tint-rose) 10%, var(--surface-1)); border: 1px solid color-mix(in srgb, var(--tint-rose) 30%, var(--surface-1)); color: var(--tint-rose); padding: 10px 14px; border-radius: 6px; margin-bottom: 12px; font-size: 12.5px; line-height: 1.5;">
            ⚠️ <strong>x86-64 Uyumluluk Notu:</strong> Bu komut <strong>${this.escapeHtml(CPU_SPECS[minCpu].shortBadge)} – Pentium</strong> aralığında desteklenir ancak <strong>x86-64 Long Mode</strong> mimarisinde donanımsal olarak kaldırılmıştır.
          </div>
        `;
      }
      return '';
    }

    if (!isCpuAtLeast(this.cpuFilter, minCpu)) {
      return `
        <div class="docs-gen-warning-box" style="background: color-mix(in srgb, var(--tint-amber) 10%, var(--surface-1)); border: 1px solid color-mix(in srgb, var(--tint-amber) 30%, var(--surface-1)); color: var(--tint-amber); padding: 10px 14px; border-radius: 6px; margin-bottom: 12px; font-size: 12.5px; line-height: 1.5;">
          ⚠️ <strong>Nesil Uyumsuzluğu:</strong> Seçili mimari (<strong>${this.escapeHtml(CPU_SPECS[this.cpuFilter].label)}</strong>) bu komutu desteklemez. En az <strong>${this.escapeHtml(CPU_SPECS[minCpu].label)}</strong> gerektirir.
        </div>
      `;
    }

    if (this.cpuFilter === 'x86_64' && inst.removedIn64) {
      return `
        <div class="docs-gen-warning-box" style="background: color-mix(in srgb, var(--tint-rose) 10%, var(--surface-1)); border: 1px solid color-mix(in srgb, var(--tint-rose) 30%, var(--surface-1)); color: var(--tint-rose); padding: 10px 14px; border-radius: 6px; margin-bottom: 12px; font-size: 12.5px; line-height: 1.5;">
          ⛔ <strong>x86-64'te Kaldırıldı:</strong> Bu komut 64-bit Long Mode'da donanımsal olarak desteklenmez.
        </div>
      `;
    }

    return '';
  }

  private renderAddressingModes(): void {
    const container = this.container.querySelector('#manual-addressing-container');
    if (!container) return;

    const allModes = [...ADDRESSING_MODES, ...MODERN_ADDRESSING_MODES];
    const visibleModes =
      this.cpuFilter === 'all'
        ? allModes
        : allModes.filter(m => isCpuAtLeast(this.cpuFilter as CpuArch, m.minCpu ?? '8086'));
    const futureModes =
      this.cpuFilter === 'all'
        ? []
        : allModes.filter(m => !isCpuAtLeast(this.cpuFilter as CpuArch, m.minCpu ?? '8086'));

    const heading =
      this.cpuFilter === 'all'
        ? `🎯 x86 Ailesinde ${allModes.length} Veri Adresleme Modu (8086 → x86-64)`
        : !isCpuAtLeast(this.cpuFilter, '80386')
          ? `🎯 ${CPU_SPECS[this.cpuFilter].shortBadge} — 7 Temel 16-bit Adresleme Modu`
          : this.cpuFilter === 'x86_64'
            ? `🎯 x86-64 Long Mode — ${visibleModes.length} Adresleme Modu (SIB + RIP-Bağıl Dahil)`
            : `🎯 ${CPU_SPECS[this.cpuFilter].shortBadge} — ${visibleModes.length} Adresleme Modu (32-bit SIB Dahil)`;

    const intro =
      this.cpuFilter === 'all'
        ? '8086 temel 7 modundan 80386 32-bit SIB ölçekli indekslemeye ve x86-64 RIP-bağıl adreslemeye kadar tüm veri erişim biçimleri:'
        : `${CPU_SPECS[this.cpuFilter].label} mimarisinde bir komutun kaynak veya hedef veriye ulaşmak için kullanabileceği ${visibleModes.length} standart adresleme modu:`;

    container.innerHTML = `
      <div class="theory-article">
        <h2 style="font-size: 22px; font-weight: 700; margin-bottom: 8px; color: var(--text-primary);">${this.escapeHtml(heading)}</h2>
        <p style="color: var(--text-secondary); margin-bottom: 20px;">
          ${this.escapeHtml(intro)}
        </p>

        <div style="display: grid; grid-template-columns: repeat(auto-fit, minmax(320px, 1fr)); gap: 16px;">
          ${visibleModes.map(m => `
            <div style="background: var(--surface-1); color: var(--text-1); border: 1px solid var(--border-color); border-radius: 8px; padding: 16px; box-shadow: 0 1px 4px rgba(0,0,0,0.04);">
              <div style="display: flex; justify-content: space-between; align-items: flex-start; gap: 8px; margin-bottom: 8px;">
                <span style="font-weight: 700; font-size: 15px; color: var(--text-1);">${this.escapeHtml(m.modeName)}</span>
                <div style="display: flex; gap: 4px; align-items: center; flex-wrap: wrap;">
                  ${this.getGenerationBadgeHtml(m.minCpu ?? '8086')}
                </div>
              </div>
              <p style="font-size: 13px; color: var(--text-2); margin-bottom: 10px;">${this.escapeHtml(m.summary)}</p>
              ${m.formula ? `<div style="font-family: monospace; font-size: 12px; background: var(--surface-2); color: var(--text-1); padding: 6px 10px; border-radius: 4px; margin-bottom: 8px;"><strong>Formül:</strong> ${this.escapeHtml(m.formula)}</div>` : ''}
              <div style="font-size: 12px; color: var(--text-1); margin-bottom: 4px;"><strong>İzin Verilen Yazmaçlar:</strong> ${this.escapeHtml(m.registersAllowed)}</div>
              <div style="font-size: 12px; color: var(--text-1); margin-bottom: 8px;"><strong>Varsayılan Segment:</strong> ${this.escapeHtml(m.defaultSegment)}</div>
              <pre style="background: #0f172a; color: #f8fafc; font-family: var(--font-mono); font-size: 12px; line-height: 1.6; padding: 10px 12px; border-radius: 6px; margin: 0 0 6px 0; overflow-x: auto; white-space: pre-wrap;"><code>${this.formatExampleCode(m.example)}</code></pre>
              <small style="color: var(--text-3); font-size: 11px;">💡 ${this.escapeHtml(m.notes)}</small>
            </div>
          `).join('')}
        </div>

        ${futureModes.length > 0 ? `
          <div class="docs-gen-warning-box" style="margin-top: 20px; background: var(--surface-2); border: 1px solid var(--line-strong); border-radius: 8px; padding: 14px 16px; color: var(--text-2);">
            <strong style="display: block; margin-bottom: 6px;">🔭 Sonraki İşlemci Nesillerinde Eklenen Adresleme Modları:</strong>
            <ul style="font-size: 13px; padding-left: 20px; margin: 0; line-height: 1.6;">
              ${futureModes.map(fm => `
                <li><strong>${this.escapeHtml(fm.modeName)}</strong> (${this.escapeHtml(this.getCpuBadgeLabel(fm.minCpu ?? '8086'))}): ${this.escapeHtml(fm.summary)}</li>
              `).join('')}
            </ul>
          </div>
        ` : ''}
      </div>
    `;
  }

  private renderArchitecture(): void {
    const container = this.container.querySelector('#manual-architecture-container');
    if (!container) return;

    const activeSpec = this.cpuFilter === 'all' ? null : CPU_SPECS[this.cpuFilter];
    const showLegacyRealMode =
      this.cpuFilter === 'all' || !isCpuAtLeast(this.cpuFilter, '80386');
    const visibleRegGroups = MODERN_ARCHITECTURE_GUIDE.registerEvolution.filter(g =>
      this.cpuFilter === 'all' ? true : isCpuAtLeast(this.cpuFilter, g.minCpu)
    );
    const visibleAddrEvo = MODERN_ARCHITECTURE_GUIDE.addressingEvolution.filter(a =>
      this.cpuFilter === 'all' ? true : isCpuAtLeast(this.cpuFilter, a.minCpu)
    );
    const showZeroExtend = this.cpuFilter === 'all' || this.cpuFilter === 'x86_64';

    const titleText = activeSpec
      ? `📐 ${activeSpec.label} — Mimari & Yazmaç Yapısı`
      : `📐 ${MODERN_ARCHITECTURE_GUIDE.title}`;

    container.innerHTML = `
      <div class="theory-article">
        <h2 style="font-size: 22px; font-weight: 700; margin-bottom: 6px; color: var(--text-primary);">${this.escapeHtml(titleText)}</h2>
        <p style="color: var(--text-secondary); margin-bottom: 18px;">
          ${this.escapeHtml(activeSpec
            ? `Kelime Genişliği: ${activeSpec.wordBits}-bit · Adres Yolu: ${activeSpec.addressBits}-bit · Maksimum Adres Uzayı: ${activeSpec.maxMemoryLabel} · Varsayılan ORG: 0x${activeSpec.defaultOrigin.toString(16).toUpperCase()}`
            : MODERN_ARCHITECTURE_GUIDE.subtitle)}
        </p>

        <!-- 7-Generation CPU Timeline -->
        <h3 style="font-size: 16px; font-weight: 700; color: var(--text-primary); margin: 14px 0 10px 0;">🏛️ 7 Nesilli Intel x86 Evrim Çizelgesi (Tıklayarak Filtrele)</h3>
        <div class="docs-timeline-grid" style="display: grid; grid-template-columns: repeat(auto-fit, minmax(240px, 1fr)); gap: 12px; margin-bottom: 22px;">
          ${MODERN_ARCHITECTURE_GUIDE.timeline.map(item => {
            const spec = CPU_SPECS[item.arch];
            const isActive = this.cpuFilter === item.arch;
            return `
              <div class="docs-timeline-card ${isActive ? 'active' : ''}" data-arch="${item.arch}" style="cursor: pointer; background: ${isActive ? 'var(--accent-soft)' : 'var(--surface-1)'}; color: var(--text-1); border: ${isActive ? '2px solid var(--accent)' : '1px solid var(--border-color)'}; border-radius: 8px; padding: 12px; transition: all 0.15s ease;">
                <div style="display: flex; justify-content: space-between; align-items: center; gap: 6px; margin-bottom: 6px;">
                  <strong style="font-size: 13.5px; color: var(--text-1);">${this.escapeHtml(spec.shortBadge)}</strong>
                  <span style="font-size: 11px; font-weight: 700; color: var(--text-3);">${spec.year} · ${spec.addressBits}-bit Adres</span>
                </div>
                <div style="font-size: 12px; font-weight: 600; color: var(--tint-blue); margin-bottom: 4px;">${this.escapeHtml(item.modeName)}</div>
                <div style="font-size: 11.5px; color: var(--text-2); margin-bottom: 6px;"><strong>Adres Uzayı:</strong> ${this.escapeHtml(spec.maxMemoryLabel)}</div>
                <ul style="font-size: 11.5px; color: var(--text-2); padding-left: 16px; margin: 0; line-height: 1.45;">
                  ${item.highlights.map(h => `<li>${this.escapeHtml(h)}</li>`).join('')}
                </ul>
              </div>
            `;
          }).join('')}
        </div>

        <!-- Bus & Addressing Model Grid -->
        <div style="display: grid; grid-template-columns: repeat(auto-fit, minmax(280px, 1fr)); gap: 16px; margin-bottom: 20px;">
          ${showLegacyRealMode ? `
            <div style="background: var(--surface-1); color: var(--text-1); border: 1px solid var(--border-color); border-radius: 8px; padding: 16px;">
              <h4 style="font-weight: 700; color: var(--tint-blue); margin-bottom: 8px;">🚌 8086 Veri Yolu Mimarisi</h4>
              <ul style="font-size: 13px; list-style: disc; padding-left: 20px; line-height: 1.6; color: var(--text-2);">
                <li><strong>Adres Yolu (Address Bus):</strong> ${this.escapeHtml(ARCHITECTURE_GUIDE.busSystem.addressBus)}</li>
                <li><strong>Veri Yolu (Data Bus):</strong> ${this.escapeHtml(ARCHITECTURE_GUIDE.busSystem.dataBus)}</li>
                <li><strong>Kontrol Yolu (Control Bus):</strong> ${this.escapeHtml(ARCHITECTURE_GUIDE.busSystem.controlBus)}</li>
              </ul>
            </div>

            <div style="background: var(--surface-1); color: var(--text-1); border: 1px solid var(--border-color); border-radius: 8px; padding: 16px;">
              <h4 style="font-weight: 700; color: var(--tint-green); margin-bottom: 8px;">🧠 20-Bit Fiziksel Adresleme (Gerçek Mod)</h4>
              <p style="font-size: 13px; line-height: 1.6; color: var(--text-2);">
                16-bit Gerçek Modda 1 MB RAM'e ulaşabilmek için <strong>Segment:Offset</strong> mimarisi kullanılır:
              </p>
              <div style="background: var(--surface-2); color: var(--text-1); border: 1px solid var(--line-strong); padding: 8px 12px; font-family: monospace; font-size: 13px; border-radius: 4px; margin-top: 8px; font-weight: 700;">
                Fiziksel Adres = (Segment × 16) + Offset<br/>
                Örn: CS:IP = 1000h:0100h → (1000h × 10h) + 0100h = 10100h
              </div>
            </div>
          ` : ''}

          ${visibleAddrEvo.map(a => `
            <div style="background: var(--surface-1); color: var(--text-1); border: 1px solid var(--border-color); border-radius: 8px; padding: 16px;">
              <div style="display: flex; justify-content: space-between; align-items: center; gap: 6px; margin-bottom: 8px;">
                <h4 style="font-weight: 700; color: var(--text-1); margin: 0;">🧭 ${this.escapeHtml(a.modeTitle)}</h4>
                ${this.getGenerationBadgeHtml(a.minCpu)}
              </div>
              <p style="font-size: 12.5px; color: var(--text-2); line-height: 1.55; margin-bottom: 8px;">${this.escapeHtml(a.description)}</p>
              <div style="background: var(--surface-2); color: var(--text-1); border: 1px solid var(--line-strong); padding: 7px 10px; font-family: monospace; font-size: 12px; border-radius: 4px; font-weight: 700;">
                ${this.escapeHtml(a.formula)}
              </div>
            </div>
          `).join('')}
        </div>

        <!-- Register Hierarchy & Evolution -->
        <div style="background: var(--surface-1); color: var(--text-1); border: 1px solid var(--border-color); border-radius: 8px; padding: 16px; margin-bottom: 16px;">
          <h3 style="font-size: 16px; font-weight: 700; color: var(--text-1); margin-bottom: 8px;">🧱 ${this.escapeHtml(ARCHITECTURE_GUIDE.nestedRegisters.title)}</h3>
          <pre style="background: #0f172a; color: #f8fafc; font-family: var(--font-mono); font-size: 12px; line-height: 1.5; padding: 12px; border-radius: 6px; overflow-x: auto; margin-bottom: 10px;"><code>${this.escapeHtml(ARCHITECTURE_GUIDE.nestedRegisters.diagram)}</code></pre>
          <p style="font-size: 13px; color: var(--text-2); margin: 0;">💡 ${this.escapeHtml(ARCHITECTURE_GUIDE.nestedRegisters.rule)}</p>
        </div>

        ${visibleRegGroups.length > 0 ? `
          <div style="display: grid; grid-template-columns: repeat(auto-fit, minmax(280px, 1fr)); gap: 14px; margin-bottom: 16px;">
            ${visibleRegGroups.map(g => `
              <div style="background: var(--surface-1); color: var(--text-1); border: 1px solid var(--border-color); border-radius: 8px; padding: 14px;">
                <div style="display: flex; justify-content: space-between; align-items: center; gap: 6px; margin-bottom: 8px;">
                  <strong style="font-size: 13.5px; color: var(--text-1);">${this.escapeHtml(g.title)}</strong>
                  ${this.getGenerationBadgeHtml(g.minCpu)}
                </div>
                <div style="display: flex; flex-wrap: wrap; gap: 5px; margin-bottom: 8px;">
                  ${g.registers.map(r => `<span style="font-family: monospace; font-size: 11.5px; background: var(--surface-2); color: var(--text-1); padding: 2px 6px; border-radius: 4px; border: 1px solid var(--line-strong); font-weight: 700;">${this.escapeHtml(r)}</span>`).join('')}
                </div>
                <p style="font-size: 12.5px; color: var(--text-2); line-height: 1.5; margin-bottom: 6px;">${this.escapeHtml(g.description)}</p>
                <small style="font-size: 11.5px; color: var(--tint-sky);">⚡ ${this.escapeHtml(g.rule)}</small>
              </div>
            `).join('')}
          </div>
        ` : ''}

        ${showZeroExtend ? `
          <div class="docs-gen-warning-box" style="background: color-mix(in srgb, var(--tint-violet) 10%, var(--surface-1)); border: 1px solid color-mix(in srgb, var(--tint-violet) 30%, var(--surface-1)); border-radius: 8px; padding: 16px; color: var(--tint-violet);">
            <h4 style="font-weight: 700; margin: 0 0 6px 0;">⚡ ${this.escapeHtml(MODERN_ARCHITECTURE_GUIDE.zeroExtensionRule.title)}</h4>
            <p style="font-size: 13px; line-height: 1.55; margin-bottom: 10px;">${this.escapeHtml(MODERN_ARCHITECTURE_GUIDE.zeroExtensionRule.description)}</p>
            <pre style="background: #0f172a; color: #f8fafc; font-family: var(--font-mono); font-size: 12px; line-height: 1.6; padding: 10px 12px; border-radius: 6px; margin: 0; overflow-x: auto; white-space: pre-wrap;"><code>${this.formatExampleCode(MODERN_ARCHITECTURE_GUIDE.zeroExtensionRule.example)}</code></pre>
          </div>
        ` : ''}
      </div>
    `;

    // Interactive timeline cards
    container.querySelectorAll('.docs-timeline-card').forEach(card => {
      card.addEventListener('click', () => {
        const arch = card.getAttribute('data-arch') as CpuArch | null;
        if (arch) {
          this.cpuFilter = this.cpuFilter === arch ? 'all' : arch;
          this.callbacks.onCpuFilterChange?.(this.cpuFilter);
          this.render();
        }
      });
    });
  }

  private renderFlags(): void {
    const container = this.container.querySelector('#manual-flags-container');
    if (!container) return;

    const activeFlagsName = this.getFlagsRegisterName();
    const visibleExtendedFlags = MODERN_FLAGS_GUIDE.extendedFlags.filter(f =>
      this.cpuFilter === 'all' ? true : isCpuAtLeast(this.cpuFilter, f.minCpu)
    );
    const showModernRules =
      this.cpuFilter === 'all' || isCpuAtLeast(this.cpuFilter, '80386');
    const combinedRules = showModernRules
      ? [...FLAGS_GUIDE.goldenRules, ...MODERN_FLAGS_GUIDE.modernGoldenRules]
      : FLAGS_GUIDE.goldenRules;

    const titlePrefix =
      this.cpuFilter === 'all'
        ? MODERN_FLAGS_GUIDE.title
        : `${activeFlagsName} — ${FLAGS_GUIDE.title}`;

    container.innerHTML = `
      <div class="theory-article">
        <h2 style="font-size: 22px; font-weight: 700; margin-bottom: 8px; color: var(--text-primary);">🏳️ ${this.escapeHtml(titlePrefix)}</h2>
        <p style="color: var(--text-secondary); margin-bottom: 16px;">
          x86 bayrak yazmacı 8086'daki 16-bit <strong>FLAGS</strong> yapısından 80386'da 32-bit <strong>EFLAGS</strong>'e ve x86-64'te 64-bit <strong>RFLAGS</strong>'e evrilmiştir:
        </p>

        <!-- FLAGS -> EFLAGS -> RFLAGS Progression Strip -->
        <div style="display: grid; grid-template-columns: repeat(auto-fit, minmax(240px, 1fr)); gap: 12px; margin-bottom: 20px;">
          ${MODERN_FLAGS_GUIDE.progression.map(p => {
            const isAvailable = this.cpuFilter === 'all' || isCpuAtLeast(this.cpuFilter, p.minCpu);
            return `
              <div style="background: ${isAvailable ? 'var(--surface-1)' : 'var(--surface-2)'}; opacity: ${isAvailable ? '1' : '0.6'}; color: var(--text-1); border: 1px solid var(--border-color); border-radius: 8px; padding: 12px;">
                <div style="display: flex; justify-content: space-between; align-items: center; gap: 6px; margin-bottom: 6px;">
                  <strong style="font-size: 13.5px; color: var(--text-1);">${this.escapeHtml(p.name)}</strong>
                  ${this.getGenerationBadgeHtml(p.minCpu)}
                </div>
                <p style="font-size: 12px; color: var(--text-2); line-height: 1.5; margin: 0;">${this.escapeHtml(p.summary)}</p>
              </div>
            `;
          }).join('')}
        </div>

        <h3 style="font-size: 16px; font-weight: 700; color: var(--text-primary); margin: 16px 0 8px 0;">📊 Durum Bayrakları (Status Flags - Aritmetik/Mantık Sonuçları)</h3>
        <div style="display: grid; grid-template-columns: repeat(auto-fit, minmax(280px, 1fr)); gap: 12px; margin-bottom: 20px;">
          ${FLAGS_GUIDE.statusFlags.map(f => `
            <div style="background: var(--surface-1); color: var(--text-1); border: 1px solid var(--border-color); border-radius: 6px; padding: 12px;">
              <div style="display: flex; justify-content: space-between; align-items: center;">
                <strong style="font-size: 15px; color: var(--text-1);">${this.escapeHtml(f.flag)}</strong>
                <span style="font-size: 11px; font-weight: 600; background: color-mix(in srgb, var(--tint-blue) 10%, var(--surface-1)); color: var(--tint-blue); padding: 2px 6px; border-radius: 4px;">Bit ${f.bit}</span>
              </div>
              <p style="font-size: 12px; color: var(--text-2); line-height: 1.5; margin-top: 6px;">${this.escapeHtml(f.desc)}</p>
            </div>
          `).join('')}
        </div>

        <h3 style="font-size: 16px; font-weight: 700; color: var(--text-primary); margin: 16px 0 8px 0;">⚙️ Kontrol Bayrakları (Control Flags - İşlemci Davranışı)</h3>
        <div style="display: grid; grid-template-columns: repeat(auto-fit, minmax(280px, 1fr)); gap: 12px; margin-bottom: 20px;">
          ${FLAGS_GUIDE.controlFlags.map(f => `
            <div style="background: var(--surface-1); color: var(--text-1); border: 1px solid var(--border-color); border-radius: 6px; padding: 12px;">
              <div style="display: flex; justify-content: space-between; align-items: center;">
                <strong style="font-size: 15px; color: var(--text-1);">${this.escapeHtml(f.flag)}</strong>
                <span style="font-size: 11px; font-weight: 600; background: color-mix(in srgb, var(--tint-amber) 14%, var(--surface-1)); color: var(--tint-amber); padding: 2px 6px; border-radius: 4px;">Bit ${f.bit}</span>
              </div>
              <p style="font-size: 12px; color: var(--text-2); line-height: 1.5; margin-top: 6px;">${this.escapeHtml(f.desc)}</p>
            </div>
          `).join('')}
        </div>

        ${visibleExtendedFlags.length > 0 ? `
          <h3 style="font-size: 16px; font-weight: 700; color: var(--text-primary); margin: 16px 0 8px 0;">🛡️ Genişletilmiş Sistem Bayrakları (80286 → Pentium / x86-64)</h3>
          <div style="display: grid; grid-template-columns: repeat(auto-fit, minmax(280px, 1fr)); gap: 12px; margin-bottom: 20px;">
            ${visibleExtendedFlags.map(f => `
              <div style="background: var(--surface-1); color: var(--text-1); border: 1px solid var(--border-color); border-radius: 6px; padding: 12px;">
                <div style="display: flex; justify-content: space-between; align-items: center; gap: 6px;">
                  <strong style="font-size: 14.5px; color: var(--text-1);">${this.escapeHtml(f.flag)}</strong>
                  <div style="display: flex; gap: 4px; align-items: center;">
                    ${this.getGenerationBadgeHtml(f.minCpu)}
                    <span style="font-size: 11px; font-weight: 600; background: color-mix(in srgb, var(--tint-violet) 12%, var(--surface-1)); color: var(--tint-violet); padding: 2px 6px; border-radius: 4px;">Bit ${this.escapeHtml(f.bits)}</span>
                  </div>
                </div>
                <p style="font-size: 12px; color: var(--text-2); line-height: 1.5; margin-top: 6px;">${this.escapeHtml(f.desc)}</p>
              </div>
            `).join('')}
          </div>
        ` : ''}

        <h3 style="font-size: 16px; font-weight: 700; color: var(--text-primary); margin: 16px 0 8px 0;">💡 Bayrak Altın Kuralları</h3>
        <div style="background: color-mix(in srgb, var(--tint-amber) 10%, var(--surface-1)); border: 1px solid color-mix(in srgb, var(--tint-amber) 25%, var(--surface-1)); border-radius: 6px; padding: 14px;">
          <ul style="font-size: 13px; list-style: disc; padding-left: 20px; line-height: 1.6; color: var(--tint-amber);">
            ${combinedRules.map(rule => `<li>${this.escapeHtml(rule)}</li>`).join('')}
          </ul>
        </div>
      </div>
    `;
  }

  private getCategoryLabel(catId: string): string {
    const cat = CATEGORIES.find(c => c.id === catId);
    return cat ? cat.label : catId;
  }

  private formatExampleCode(str: string, commentMark: string = ';'): string {
    return str
      .split('\n')
      .map(line => {
        const commentIdx = line.indexOf(commentMark);
        const codePart = commentIdx >= 0 ? line.slice(0, commentIdx) : line;
        const commentPart = commentIdx >= 0 ? line.slice(commentIdx) : '';

        const match = codePart.match(/^(\s*)([A-Za-z0-9_.:]+)(.*)$/);
        let formattedCode = '';
        if (match) {
          const [, leadingWs, firstToken, rest] = match;
          formattedCode = `${this.escapeHtml(leadingWs)}<span class="ex-opcode" style="color: #38bdf8; font-weight: 700;">${this.escapeHtml(firstToken)}</span><span class="ex-operand" style="color: #f8fafc;">${this.escapeHtml(rest)}</span>`;
        } else {
          formattedCode = `<span class="ex-operand" style="color: #f8fafc;">${this.escapeHtml(codePart)}</span>`;
        }

        const formattedComment = commentPart
          ? `<span class="ex-comment" style="color: #86efac;">${this.escapeHtml(commentPart)}</span>`
          : '';

        return formattedCode + formattedComment;
      })
      .join('\n');
  }

  private escapeHtml(str: string): string {
    return str
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#039;');
  }
}
