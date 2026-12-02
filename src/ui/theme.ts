/**
 * Açık / koyu tema yönetimi (T-7).
 * - Kullanıcı seçimi yoksa sistem tercihi (prefers-color-scheme) izlenir.
 * - Seçim localStorage'da hatırlanır; depolama kapalıysa sessizce sistem tercihine düşer.
 * - Çözülen tema her zaman <html data-theme="light|dark"> olarak yazılır; böylece
 *   eski `[data-theme="dark"]` kuralları da sistem tercihiyle birlikte çalışır.
 */

export type ResolvedTheme = 'light' | 'dark';
export type ThemePreference = ResolvedTheme | 'system';

const STORAGE_KEY = 'asm-theme';
const listeners = new Set<(theme: ResolvedTheme) => void>();
let mediaQuery: MediaQueryList | null = null;

function hasDom(): boolean {
  return typeof document !== 'undefined' && !!document.documentElement;
}

function systemTheme(): ResolvedTheme {
  try {
    if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
      return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
    }
  } catch {
    /* yok say */
  }
  return 'light';
}

export function getThemePreference(): ThemePreference {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw === 'light' || raw === 'dark') return raw;
  } catch {
    /* yok say */
  }
  return 'system';
}

export function getResolvedTheme(): ResolvedTheme {
  const pref = getThemePreference();
  return pref === 'system' ? systemTheme() : pref;
}

function apply(): void {
  if (!hasDom()) return;
  const theme = getResolvedTheme();
  const root = document.documentElement;
  if (root.getAttribute('data-theme') !== theme) {
    root.setAttribute('data-theme', theme);
  }
  listeners.forEach((fn) => fn(theme));
}

export function setThemePreference(pref: ThemePreference): void {
  try {
    if (pref === 'system') localStorage.removeItem(STORAGE_KEY);
    else localStorage.setItem(STORAGE_KEY, pref);
  } catch {
    /* depolama kapalı: yalnızca bu oturumda uygula */
  }
  apply();
}

/** Açık ↔ koyu arasında geçiş yapar ve seçimi kalıcı kılar. */
export function toggleTheme(): ResolvedTheme {
  const next: ResolvedTheme = getResolvedTheme() === 'dark' ? 'light' : 'dark';
  // Seçim sistem tercihiyle aynıysa "sistem"e dön; böylece sistem değişince takip sürer
  setThemePreference(next === systemTheme() ? 'system' : next);
  return next;
}

export function onThemeChange(fn: (theme: ResolvedTheme) => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function initTheme(): void {
  apply();
  if (mediaQuery || typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
  try {
    mediaQuery = window.matchMedia('(prefers-color-scheme: dark)');
    mediaQuery.addEventListener?.('change', () => {
      if (getThemePreference() === 'system') apply();
    });
  } catch {
    mediaQuery = null;
  }
}
