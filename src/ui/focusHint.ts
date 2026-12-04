/**
 * Odak uyarısı: klavye yalnızca odaktaki elemana gider (program girişi için CRT ekranı,
 * kod için editör). Kullanıcı odak anlamlı bir yerde değilken yazmaya çalışırsa tuşlar
 * sessizce kaybolur; bu modül o durumu tespit edip kısa bir uyarı ve tek tık çözüm sunar.
 */

/** Tuş "bir şey yazmaya/programı yönetmeye" yönelik mi? (kısayollar ve tek başına değiştirici tuşlar hariç) */
export function isTypingKey(e: Pick<KeyboardEvent, 'key' | 'ctrlKey' | 'altKey' | 'metaKey'>): boolean {
  if (e.ctrlKey || e.altKey || e.metaKey) return false;
  const k = e.key;
  if (!k) return false;
  if (k.length === 1) return true; // harf, rakam, noktalama, boşluk
  return k === 'Enter' || k === 'Backspace' || k === 'ArrowUp' || k === 'ArrowDown' || k === 'ArrowLeft' || k === 'ArrowRight';
}

function isEditable(el: Element): boolean {
  const tag = el.tagName?.toLowerCase?.();
  if (tag === 'textarea' || tag === 'select') return true;
  if (tag === 'input') {
    const type = ((el as HTMLInputElement).type || 'text').toLowerCase();
    return !['button', 'submit', 'reset', 'checkbox', 'radio', 'range', 'color', 'file', 'image'].includes(type);
  }
  if ((el as HTMLElement).isContentEditable) return true;
  return el.getAttribute?.('role') === 'textbox';
}

/** Klavyeyle gezinilen bileşenler (menü, liste, ağaç, sekmeler, diyalog): ok/harf tuşları burada anlamlıdır. */
const NAV_CONTAINER = '[role="menu"],[role="menubar"],[role="listbox"],[role="tree"],[role="grid"],[role="tablist"],[role="dialog"],[role="slider"],dialog';

/**
 * Bu tuşa basıldığında odak anlamlı bir yerde mi?
 * - Yazılabilir alanlar (editör, girişler) ve klavye gezintili bileşenler: evet.
 * - Sayfa gövdesi / odak yok: hayır.
 * - Düğme, bağlantı gibi diğer odaklanabilir elemanlar: gezinme tuşları (Enter, oklar, boşluk) anlamlı;
 *   harf/rakam yazmak anlamsız.
 */
export function isMeaningfulFocus(active: Element | null, key: string): boolean {
  if (!active || active === document.body || active === document.documentElement) return false;
  if (isEditable(active)) return true;
  if (active.closest?.(NAV_CONTAINER)) return true;
  const printable = key.length === 1 && key !== ' ';
  return !printable;
}

export interface FocusHintActions {
  /** Program şu an çalışıyor mu (tuş bekliyor olabilir)? */
  isRunning: () => boolean;
  focusScreen: () => void;
  focusEditor: () => void;
}

const HINT_ID = 'focus-hint-toast';
const VISIBLE_MS = 5000;
const MUTE_MS = 60_000;

export class FocusHint {
  private el: HTMLElement | null = null;
  private hideTimer: number | undefined;
  private mutedUntil = 0;
  private lastMode: 'run' | 'idle' | null = null;

  constructor(private actions: FocusHintActions) {}

  /** Odak dışı tuş basımında çağrılır; uyarıyı gösterir (görünürse süresini uzatır). */
  notify(): void {
    if (Date.now() < this.mutedUntil) return;
    const mode = this.actions.isRunning() ? 'run' : 'idle';
    const el = this.ensureEl();
    if (mode !== this.lastMode) this.render(el, mode);
    this.lastMode = mode;
    el.classList.add('is-visible');
    window.clearTimeout(this.hideTimer);
    this.hideTimer = window.setTimeout(() => this.hide(), VISIBLE_MS);
  }

  hide(): void {
    window.clearTimeout(this.hideTimer);
    this.el?.classList.remove('is-visible');
  }

  private ensureEl(): HTMLElement {
    if (this.el && this.el.isConnected) return this.el;
    const el = document.createElement('div');
    el.id = HINT_ID;
    el.className = 'focus-hint';
    el.setAttribute('role', 'status');
    el.setAttribute('aria-live', 'polite');
    el.addEventListener('click', (ev) => {
      const btn = (ev.target as HTMLElement).closest?.('[data-focus-hint]') as HTMLElement | null;
      if (!btn) return;
      const act = btn.dataset.focusHint;
      if (act === 'screen') this.actions.focusScreen();
      else if (act === 'editor') this.actions.focusEditor();
      else if (act === 'close') this.mutedUntil = Date.now() + MUTE_MS;
      this.hide();
    });
    // Uyarının üzerindeyken kaybolmasın
    el.addEventListener('mouseenter', () => window.clearTimeout(this.hideTimer));
    el.addEventListener('mouseleave', () => {
      this.hideTimer = window.setTimeout(() => this.hide(), VISIBLE_MS / 2);
    });
    document.body.appendChild(el);
    this.el = el;
    return el;
  }

  private render(el: HTMLElement, mode: 'run' | 'idle'): void {
    const text = mode === 'run'
      ? '<strong>Tuşlar programa gitmiyor.</strong> Program klavyeyi yalnızca ekran (CRT/terminal) odaktayken görür.'
      : '<strong>Klavye odağı boşta.</strong> Kod yazmak için editöre, programa tuş göndermek için ekrana tıklayın.';
    const buttons = mode === 'run'
      ? `<button type="button" class="focus-hint-btn primary" data-focus-hint="screen">Ekrana odaklan</button>
         <button type="button" class="focus-hint-btn" data-focus-hint="editor">Editöre</button>`
      : `<button type="button" class="focus-hint-btn primary" data-focus-hint="editor">Editöre odaklan</button>
         <button type="button" class="focus-hint-btn" data-focus-hint="screen">Ekrana</button>`;
    el.innerHTML = `
      <span class="focus-hint-icon" aria-hidden="true">⌨️</span>
      <span class="focus-hint-text">${text}</span>
      <span class="focus-hint-actions">${buttons}
        <button type="button" class="focus-hint-close" data-focus-hint="close" title="Bir dakika gösterme" aria-label="Kapat">×</button>
      </span>`;
  }
}
