/**
 * Tanıtım (hoş geldiniz) penceresi: AssemblySim'in neler yapabildiğini gösterir.
 * İlk açılışta otomatik çıkar; kullanıcı "Bir daha gösterme" kutusunu işaretleyene
 * kadar her açılışta gösterilir. Üst çubuktaki ✦ düğmesiyle her zaman açılabilir.
 */
import type { ManualSection } from './instructionDoc.js';

const STORAGE_KEY = 'assemblysim.welcome.hidden';
const OVERLAY_ID = 'topbar-modal-welcome';

export interface WelcomeOptions {
  onOpenManual?: (section: ManualSection) => void;
  onStartTour?: () => void;
}

/** Tek satırlık kısa özellik maddeleri (ikon, metin). */
const FEATURES: Array<[string, string]> = [
  ['🧬', "8086'dan x86-64'e 7 işlemci nesli"],
  ['⚙️', 'MASM · TASM · NASM · GAS desteği'],
  ['⏯️', 'Adım adım çalıştırma ve geri alma'],
  ['🔍', 'Canlı yazmaç ve bellek takibi'],
  ['🖥️', 'CRT ekran: metin ve grafik modu'],
  ['🔌', 'Port G/Ç, zamanlayıcı ve kesmeler'],
  ['📘', 'Komut kılavuzu ve 20+ hazır örnek'],
  ['🔗', 'Kısa linkle projeni paylaş'],
  ['🧩', 'Sürükle-bırak paneller ve temalar'],
];

/** Kullanıcı "Bir daha gösterme" demediyse true. */
export function shouldShowWelcome(): boolean {
  try {
    return typeof localStorage === 'undefined' || localStorage.getItem(STORAGE_KEY) !== '1';
  } catch {
    return true;
  }
}

function setWelcomeHidden(hidden: boolean): void {
  try {
    if (hidden) localStorage.setItem(STORAGE_KEY, '1');
    else localStorage.removeItem(STORAGE_KEY);
  } catch {
    /* depolama kapalıysa sessizce geç */
  }
}

export function showWelcome(options: WelcomeOptions = {}): void {
  document.querySelectorAll('.topbar-modal-overlay').forEach(el => el.remove());

  const previouslyFocused = document.activeElement as HTMLElement | null;
  const hidden = !shouldShowWelcome();

  const overlay = document.createElement('div');
  overlay.className = 'topbar-modal-overlay';
  overlay.id = OVERLAY_ID;

  const items = FEATURES
    .map(([ic, text]) => `<li><span class="welcome-item-icon" aria-hidden="true">${ic}</span>${text}</li>`)
    .join('');

  overlay.innerHTML = `
    <div class="topbar-modal-card welcome-modal" role="dialog" aria-modal="true" aria-labelledby="welcome-title">
      <button type="button" class="btn-modal-close welcome-close" id="btn-close-welcome" aria-label="Kapat">&times;</button>

      <div class="welcome-hero">
        <img class="welcome-logo" src="./favicon.svg" alt="" width="64" height="64" />
        <h2 class="welcome-title" id="welcome-title">Hoş geldiniz!</h2>
      </div>

      <ul class="welcome-list">${items}</ul>

      <div class="welcome-actions">
        <button type="button" class="topbar-btn topbar-btn-primary" id="btn-welcome-tour">▶ Kısa turu başlat</button>
        <button type="button" class="topbar-btn topbar-btn-secondary" id="btn-welcome-start">Hemen başla</button>
      </div>

      <div class="welcome-foot">
        <label class="welcome-dont-show">
          <input type="checkbox" id="welcome-dont-show" ${hidden ? 'checked' : ''} />
          Bir daha gösterme
        </label>
        <button type="button" class="welcome-link" id="btn-welcome-examples">Örneklere göz at →</button>
      </div>
    </div>
  `;

  document.body.appendChild(overlay);

  const close = () => {
    overlay.remove();
    previouslyFocused?.focus?.();
  };

  overlay.querySelector<HTMLInputElement>('#welcome-dont-show')?.addEventListener('change', (e) => {
    setWelcomeHidden((e.target as HTMLInputElement).checked);
  });
  overlay.querySelector('#btn-close-welcome')?.addEventListener('click', close);
  overlay.querySelector('#btn-welcome-start')?.addEventListener('click', close);
  overlay.querySelector('#btn-welcome-examples')?.addEventListener('click', () => {
    close();
    options.onOpenManual?.('examples');
  });
  overlay.querySelector('#btn-welcome-tour')?.addEventListener('click', () => {
    overlay.remove();
    options.onStartTour?.();
  });
  overlay.addEventListener('click', (e) => {
    if (e.target === overlay) close();
  });

  overlay.querySelector<HTMLButtonElement>('#btn-welcome-tour')?.focus();
}
