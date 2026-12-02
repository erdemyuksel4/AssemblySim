/**
 * Uygulama içi diyaloglar (T-7) — tarayıcının alert/confirm/prompt pencereleri yerine.
 * <dialog> tabanlıdır: odak hapsi, Esc ile kapatma ve arka plan kilidi tarayıcıdan gelir.
 * <dialog> desteklenmeyen ortamlarda (ör. test DOM'u) native pencerelere düşer.
 */

export interface DialogOptions {
  title?: string;
  confirmLabel?: string;
  cancelLabel?: string;
  /** Silme gibi geri alınamaz işlemler için kırmızı onay düğmesi. */
  danger?: boolean;
}

type DialogKind = 'alert' | 'confirm' | 'prompt';

function canUseDialog(): boolean {
  if (typeof document === 'undefined' || typeof document.createElement !== 'function') return false;
  try {
    const probe = document.createElement('dialog') as HTMLDialogElement;
    return typeof probe.showModal === 'function';
  } catch {
    return false;
  }
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function openDialog(kind: DialogKind, message: string, defaultValue: string, opts: DialogOptions): Promise<string | null> {
  return new Promise((resolve) => {
    const dialog = document.createElement('dialog') as HTMLDialogElement;
    dialog.className = 'app-dialog';
    const titleId = `app-dialog-title-${Date.now()}`;
    if (opts.title) dialog.setAttribute('aria-labelledby', titleId);
    dialog.setAttribute('aria-describedby', `${titleId}-msg`);

    const confirmLabel = opts.confirmLabel ?? (kind === 'alert' ? 'Tamam' : kind === 'prompt' ? 'Kaydet' : 'Onayla');
    const cancelLabel = opts.cancelLabel ?? 'Vazgeç';

    dialog.innerHTML = `
      <form method="dialog" class="app-dialog-form">
        ${opts.title ? `<h2 class="app-dialog-title" id="${titleId}">${escapeHtml(opts.title)}</h2>` : ''}
        <p class="app-dialog-message" id="${titleId}-msg">${escapeHtml(message)}</p>
        ${kind === 'prompt' ? `<input class="app-dialog-input" name="value" type="text" autocomplete="off" spellcheck="false" value="${escapeHtml(defaultValue)}" />` : ''}
        <div class="app-dialog-actions">
          ${kind !== 'alert' ? `<button type="submit" value="cancel" class="app-dialog-btn">${escapeHtml(cancelLabel)}</button>` : ''}
          <button type="submit" value="ok" class="app-dialog-btn ${opts.danger ? 'is-danger' : 'is-primary'}">${escapeHtml(confirmLabel)}</button>
        </div>
      </form>
    `;

    const input = dialog.querySelector('.app-dialog-input') as HTMLInputElement | null;
    const form = dialog.querySelector('form') as HTMLFormElement;

    // Metin kutusunda Enter → onay
    form.addEventListener('submit', (e) => {
      const submitter = (e as SubmitEvent).submitter as HTMLButtonElement | null;
      if (!submitter) {
        e.preventDefault();
        dialog.close('ok');
      }
    });

    dialog.addEventListener('close', () => {
      const ok = dialog.returnValue === 'ok';
      const value = kind === 'prompt' ? (ok ? input?.value ?? '' : null) : ok ? 'ok' : null;
      dialog.remove();
      resolve(value);
    });

    document.body.appendChild(dialog);
    dialog.showModal();

    if (input) {
      input.focus();
      input.select();
    } else {
      // Geri alınamaz işlemde odak güvenli tarafta (Vazgeç) başlar
      const focusTarget = opts.danger
        ? dialog.querySelector<HTMLButtonElement>('button[value="cancel"]')
        : dialog.querySelector<HTMLButtonElement>('button[value="ok"]');
      focusTarget?.focus();
    }
  });
}

export async function confirmDialog(message: string, opts: DialogOptions = {}): Promise<boolean> {
  if (!canUseDialog()) {
    return typeof window !== 'undefined' && typeof window.confirm === 'function' ? window.confirm(message) : true;
  }
  return (await openDialog('confirm', message, '', opts)) === 'ok';
}

export async function promptDialog(message: string, defaultValue = '', opts: DialogOptions = {}): Promise<string | null> {
  if (!canUseDialog()) {
    return typeof window !== 'undefined' && typeof window.prompt === 'function' ? window.prompt(message, defaultValue) : null;
  }
  return openDialog('prompt', message, defaultValue, opts);
}

export async function alertDialog(message: string, opts: DialogOptions = {}): Promise<void> {
  if (!canUseDialog()) {
    if (typeof window !== 'undefined' && typeof window.alert === 'function') window.alert(message);
    return;
  }
  await openDialog('alert', message, '', opts);
}
