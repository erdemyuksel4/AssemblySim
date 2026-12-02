/**
 * Kılavuzun "Kesmeler" ve "Örnekler" bölümleri (solda liste, sağda ayrıntı).
 * InstructionDoc tarafından kullanılır; görsel sınıflar komut seti bölümüyle ortaktır.
 */
import { CPU_SPECS, isCpuAtLeast, type CpuArch } from '../cpu/isaSpec.js';
import {
  INTERRUPTS,
  INTERRUPT_CATEGORIES,
  formatVector,
  interruptKey,
  type InterruptCategory,
  type InterruptDetail,
  type InterruptSupport,
} from './interruptData.js';
import { CODE_EXAMPLES, EXAMPLE_CATEGORIES, type ExampleCategory } from './examplesData.js';

export interface ReferenceHelpers {
  escapeHtml(s: string): string;
  formatCode(s: string): string;
  generationBadge(minCpu?: CpuArch, removedIn64?: boolean): string;
}

export interface ReferenceItem {
  key: string;
  title: string;
  subtitle: string;
  summary: string;
  category: string;
  badges: string;
  /** Aramada taranan düz metin. */
  searchText: string;
  detail: string;
}

export interface ReferenceState {
  category: string;
  query: string;
  selected: string;
}

export interface ReferenceSectionConfig {
  /** DOM kimliklerinde kullanılan önek: "interrupts" | "examples". */
  id: 'interrupts' | 'examples';
  categories: ReadonlyArray<{ id: string; label: string }>;
  searchPlaceholder: string;
  emptyText: string;
  intro: string;
  items: ReferenceItem[];
}

const SUPPORT_LABELS: Record<InterruptSupport, [string, string]> = {
  sim: ['Simülatörde çalışır', 'var(--tint-green)'],
  partial: ['Basitleştirilmiş', 'var(--tint-amber)'],
  info: ['Yalnızca bilgi', 'var(--text-3)'],
};

function codeBlock(h: ReferenceHelpers, code: string, label: string, buttons: string): string {
  return `
    <div class="docs-example-box" style="background: #0f172a; border: 1px solid #1e293b; border-radius: 6px; overflow: hidden;">
      <div class="docs-example-header" style="display: flex; justify-content: space-between; align-items: center; background: #1e293b; border-bottom: 1px solid #334155; padding: 6px 12px; color: #cbd5e1; font-size: 11px; font-weight: 700;">
        <span>${label}</span>
        <div style="display: flex; gap: 6px;">
          <button type="button" class="btn-copy-code ref-copy-code" data-code="${h.escapeHtml(code)}" title="Kodu kopyala">Kopyala</button>
          ${buttons}
        </div>
      </div>
      <pre class="docs-example-code" style="margin: 0; padding: 12px 14px; background: #0f172a; color: #f8fafc; font-family: var(--font-mono); font-size: 12.5px; line-height: 1.65; overflow-x: auto; white-space: pre;"><code style="color: #f8fafc; background: transparent; font-family: inherit;">${h.formatCode(code)}</code></pre>
    </div>
  `;
}

function isInterruptAvailable(i: InterruptDetail, arch: CpuArch | 'all'): boolean {
  if (arch === 'all') return true;
  if (!isCpuAtLeast(arch, i.minCpu ?? '8086')) return false;
  return !(arch === 'x86_64' && i.removedIn64);
}

export function buildInterruptSection(h: ReferenceHelpers, arch: CpuArch | 'all'): ReferenceSectionConfig {
  const categoryLabel = (c: InterruptCategory) => INTERRUPT_CATEGORIES.find(x => x.id === c)?.label ?? c;
  const items: ReferenceItem[] = INTERRUPTS.filter(i => isInterruptAvailable(i, arch))
    .sort((a, b) => a.num - b.num)
    .map(i => {
      const vector = formatVector(i.num);
      const ivtAddr = (i.num * 4).toString(16).toUpperCase().padStart(4, '0');
      const [supportLabel, supportColor] = SUPPORT_LABELS[i.support];
      const support = `<span class="docs-item-cat-badge ref-support-${i.support}" style="color: ${supportColor};">${supportLabel}</span>`;
      const functions = i.functions?.length ? `
        <div class="docs-variations-section">
          <h4 class="docs-variations-title">İşlevler (${i.functions.length})</h4>
          <div style="overflow-x: auto;">
            <table class="ref-int-table">
              <thead><tr><th>Seçici</th><th>İşlev</th><th>Giriş</th><th>Çıkış</th></tr></thead>
              <tbody>
                ${i.functions.map(fn => `
                  <tr>
                    <td><code>${h.escapeHtml(fn.code)}</code></td>
                    <td>${h.escapeHtml(fn.name)}</td>
                    <td>${h.escapeHtml(fn.input ?? '—')}</td>
                    <td>${h.escapeHtml(fn.output ?? '—')}</td>
                  </tr>
                `).join('')}
              </tbody>
            </table>
          </div>
        </div>
      ` : '';
      const modeNote = (i.category === 'bios' || i.category === 'dos') && arch !== 'all' && isCpuAtLeast(arch, '80386')
        ? `<div class="docs-var-note">BIOS ve DOS servisleri gerçek (16-bit) mod servisleridir; ${h.escapeHtml(CPU_SPECS[arch].shortBadge)} korumalı / uzun modda gerçek donanımda doğrudan çağrılamaz.</div>`
        : '';
      return {
        key: interruptKey(i),
        title: `INT ${vector}`,
        subtitle: i.name,
        summary: i.summary,
        category: i.category,
        badges: h.generationBadge(i.minCpu, i.removedIn64),
        searchText: [`int ${vector}`, `int ${i.num}`, i.name, i.summary, i.trigger,
          ...(i.functions ?? []).map(fn => `${fn.code} ${fn.name}`)].join(' '),
        detail: `
          <div class="docs-detail-header" style="display: flex; justify-content: space-between; align-items: flex-start; gap: 10px; flex-wrap: wrap;">
            <div class="docs-detail-title-group">
              <h3 class="docs-detail-opcode">INT ${vector}</h3>
              <span class="docs-detail-fullname">${h.escapeHtml(i.name)}</span>
            </div>
            <div class="docs-detail-badges" style="display: flex; gap: 6px; align-items: center; flex-wrap: wrap;">
              ${h.generationBadge(i.minCpu, i.removedIn64)}
              <span class="docs-cat-badge-large">${h.escapeHtml(categoryLabel(i.category))}</span>
              ${support}
            </div>
          </div>
          <div class="docs-info-box">
            <div class="docs-info-label">Anlamı:</div>
            <div class="docs-info-val">${h.escapeHtml(i.summary)}</div>
          </div>
          <div class="docs-flags-box">
            <span class="docs-flags-label">⚡ Ne zaman oluşur:</span>
            <span class="docs-flags-val">${h.escapeHtml(i.trigger)}</span>
          </div>
          <div class="docs-flags-box">
            <span class="docs-flags-label">📍 Vektör adresi (gerçek mod IVT):</span>
            <span class="docs-flags-val">0000:${ivtAddr}h (${i.num} × 4)</span>
          </div>
          ${i.notes ? `<div class="docs-rules-box"><span class="docs-rules-icon">⚠️</span><div class="docs-rules-text">${h.escapeHtml(i.notes)}</div></div>` : ''}
          ${modeNote}
          ${functions}
          ${i.example ? `<div class="docs-variations-section"><h4 class="docs-variations-title">Kullanım örneği</h4>${codeBlock(h, i.example, 'Kod parçası:', '')}</div>` : ''}
        `,
      };
    });

  return {
    id: 'interrupts',
    categories: INTERRUPT_CATEGORIES,
    searchPlaceholder: 'Kesme veya işlev ara... (örn: 21h, klavye, AH=09h)',
    emptyText: 'Seçili işlemci veya arama ile eşleşen kesme bulunamadı.',
    intro: 'Kesme (INT n) çağrıldığında FLAGS, CS ve IP yığına atılır, IF ile TF sıfırlanır ve 0000:(n×4) adresindeki vektöre gidilir; rutin IRET ile döner.',
    items,
  };
}

export function buildExampleSection(h: ReferenceHelpers, canInsert: boolean): ReferenceSectionConfig {
  const categoryLabel = (c: ExampleCategory) => EXAMPLE_CATEGORIES.find(x => x.id === c)?.label ?? c;
  const items: ReferenceItem[] = CODE_EXAMPLES.map(ex => ({
    key: ex.id,
    title: ex.title,
    subtitle: '',
    summary: ex.summary,
    category: ex.category,
    badges: `<span class="docs-item-cat-badge">${h.escapeHtml(categoryLabel(ex.category))}</span>`,
    searchText: [ex.title, ex.summary, categoryLabel(ex.category), ex.code].join(' '),
    detail: `
      <div class="docs-detail-header" style="display: flex; justify-content: space-between; align-items: flex-start; gap: 10px; flex-wrap: wrap;">
        <div class="docs-detail-title-group">
          <h3 class="docs-detail-opcode ref-example-title">${h.escapeHtml(ex.title)}</h3>
        </div>
        <span class="docs-cat-badge-large">${h.escapeHtml(categoryLabel(ex.category))}</span>
      </div>
      <div class="docs-info-box">
        <div class="docs-info-label">Ne yapar:</div>
        <div class="docs-info-val">${h.escapeHtml(ex.summary)}</div>
      </div>
      <div class="docs-variations-section">
        <h4 class="docs-variations-title">Nasıl çalışır?</h4>
        <ol class="ref-steps">${ex.steps.map(s => `<li>${h.escapeHtml(s)}</li>`).join('')}</ol>
      </div>
      ${ex.keyboardHint ? `<div class="docs-var-note">⌨️ ${h.escapeHtml(ex.keyboardHint)}</div>` : ''}
      ${codeBlock(h, ex.code, 'Tam program (16-bit, MASM):', canInsert
        ? `<button type="button" class="btn-use-in-editor ref-use-example" data-example="${ex.id}" title="Yeni dosya olarak editöre aktar">Editöre aktar</button>`
        : '')}
    `,
  }));

  return {
    id: 'examples',
    categories: EXAMPLE_CATEGORIES,
    searchPlaceholder: 'Örnek ara... (örn: string, klavye, OUT, INT 10h)',
    emptyText: 'Arama ile eşleşen örnek bulunamadı.',
    intro: 'Belli başlı işlemlerin çalışır örnekleri. "Editöre aktar" ile açın, derleyip adım adım izleyin.',
    items,
  };
}

/** Bölümü verilen kaba çizer ve arama / kategori / seçim olaylarını bağlar. */
export function renderReferenceSection(
  host: HTMLElement,
  h: ReferenceHelpers,
  config: ReferenceSectionConfig,
  state: ReferenceState,
  onDetailRendered?: (detail: HTMLElement) => void,
): void {
  const p = `manual-${config.id}`;
  host.innerHTML = `
    <div class="docs-toolbar" style="padding: 12px 16px; border-bottom: 1px solid var(--border-color); display: flex; flex-direction: column; gap: 10px;">
      <p class="ref-intro">${h.escapeHtml(config.intro)}</p>
      <input type="text" id="${p}-search" class="docs-search-input ref-search" value="${h.escapeHtml(state.query)}" placeholder="${h.escapeHtml(config.searchPlaceholder)}" aria-label="${h.escapeHtml(config.searchPlaceholder)}" />
      <div id="${p}-categories" style="display: flex; flex-wrap: wrap; gap: 6px;">
        ${config.categories.map(c => `<button type="button" class="docs-cat-btn ref-cat-btn ${c.id === state.category ? 'active' : ''}" data-ref-cat="${c.id}">${h.escapeHtml(c.label)}</button>`).join('')}
      </div>
    </div>
    <div class="docs-master-detail">
      <div class="docs-list-panel" id="${p}-list"></div>
      <div class="docs-detail-panel" id="${p}-detail"></div>
    </div>
  `;

  const list = host.querySelector(`#${p}-list`) as HTMLElement | null;
  const detail = host.querySelector(`#${p}-detail`) as HTMLElement | null;
  if (!list || !detail) return;

  const filtered = (): ReferenceItem[] => {
    const q = state.query.trim().toLocaleLowerCase('tr');
    return config.items.filter(item =>
      (state.category === 'all' || item.category === state.category) &&
      (!q || item.searchText.toLocaleLowerCase('tr').includes(q)));
  };

  const renderDetail = () => {
    const item = filtered().find(i => i.key === state.selected);
    detail.innerHTML = item ? `<div class="docs-detail-content">${item.detail}</div>` : '';
    onDetailRendered?.(detail);
  };

  const renderList = () => {
    const items = filtered();
    if (!items.some(i => i.key === state.selected)) {
      state.selected = items[0]?.key ?? '';
    }
    list.innerHTML = items.length === 0
      ? `<div class="docs-empty-list" style="text-align: center; padding: 40px 16px; color: var(--text-muted);">${h.escapeHtml(config.emptyText)}</div>`
      : items.map(item => `
        <div class="docs-list-item ref-list-item ${item.key === state.selected ? 'active' : ''}" data-key="${h.escapeHtml(item.key)}" role="button" tabindex="0">
          <div class="docs-item-header" style="display: flex; justify-content: space-between; align-items: flex-start; gap: 6px;">
            <span class="docs-item-opcode">${h.escapeHtml(item.title)}</span>
            <div class="docs-item-badges" style="display: flex; gap: 4px; align-items: center;">${item.badges}</div>
          </div>
          ${item.subtitle ? `<div class="docs-item-name">${h.escapeHtml(item.subtitle)}</div>` : ''}
          <div class="docs-item-summary">${h.escapeHtml(item.summary)}</div>
        </div>
      `).join('');

    list.querySelectorAll<HTMLElement>('.ref-list-item').forEach(el => {
      const select = () => {
        state.selected = el.getAttribute('data-key') || '';
        list.querySelectorAll('.ref-list-item').forEach(x => x.classList.remove('active'));
        el.classList.add('active');
        renderDetail();
        detail.scrollTop = 0;
      };
      el.addEventListener('click', select);
      el.addEventListener('keydown', (e: KeyboardEvent) => {
        if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); select(); }
      });
    });
    renderDetail();
  };

  const search = host.querySelector(`#${p}-search`) as HTMLInputElement | null;
  search?.addEventListener('input', () => {
    state.query = search.value;
    renderList();
  });

  const catButtons = host.querySelectorAll<HTMLButtonElement>('.ref-cat-btn');
  catButtons.forEach(btn => {
    btn.addEventListener('click', () => {
      state.category = btn.getAttribute('data-ref-cat') || 'all';
      catButtons.forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
      renderList();
    });
  });

  renderList();
}
