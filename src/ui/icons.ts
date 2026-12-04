/**
 * Satır içi SVG ikon seti (T-7).
 * 24×24 görünüm kutusu, `currentColor` ile çizilir; harici bağımlılık yoktur.
 * Kullanım: `${icon('play')}` → buton içine gömülebilir SVG metni.
 */

const PATHS = {
  play: '<path d="M7 4.5v15l12-7.5z"/>',
  pause: '<rect x="6" y="5" width="4" height="14" rx="1"/><rect x="14" y="5" width="4" height="14" rx="1"/>',
  stop: '<rect x="6" y="6" width="12" height="12" rx="1.5"/>',
  'step-over': '<path d="M4 15a8 8 0 0 1 14.5-4.6"/><path d="M19 5v5.5h-5.5"/><circle cx="12" cy="18.5" r="1.6"/>',
  'step-back': '<path d="M20 15a8 8 0 0 0-14.5-4.6"/><path d="M5 5v5.5h5.5"/><circle cx="12" cy="18.5" r="1.6"/>',
  reset: '<path d="M3.5 12a8.5 8.5 0 1 0 2.6-6.1"/><path d="M3.5 4v5h5"/>',
  build: '<path d="m14.5 6.5 3 3"/><path d="M4 20l8.5-8.5"/><path d="M13 4.5 19.5 11l-2.5 2.5L10.5 7z"/>',
  sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>',
  moon: '<path d="M20.5 14.5A8.5 8.5 0 0 1 9.5 3.5a8.5 8.5 0 1 0 11 11z"/>',
  folder: '<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  close: '<path d="M6 6l12 12M18 6 6 18"/>',
  'chevron-down': '<path d="m6 9 6 6 6-6"/>',
  'chevron-left': '<path d="m15 6-6 6 6 6"/>',
  'arrow-left': '<path d="M19 12H5"/><path d="m11 6-6 6 6 6"/>',
  more: '<circle cx="5" cy="12" r="1.3"/><circle cx="12" cy="12" r="1.3"/><circle cx="19" cy="12" r="1.3"/>',
  gauge: '<path d="M4.5 18a9 9 0 1 1 15 0"/><path d="m12 13 4-5"/>',
  hash: '<path d="M5 9h14M5 15h14M10 4 8 20M16 4l-2 16"/>',
  sparkles: '<path d="M10 3.5 11.8 8.2 16.5 10l-4.7 1.8L10 16.5l-1.8-4.7L3.5 10l4.7-1.8z"/><path d="M18 14.5l.9 2.1 2.1.9-2.1.9-.9 2.1-.9-2.1-2.1-.9 2.1-.9z"/>',
} as const;

export type IconName = keyof typeof PATHS;

/** Dolgulu çizilen ikonlar (diğerleri çizgi/stroke). */
const FILLED = new Set<IconName>(['play', 'pause', 'stop']);

export function icon(name: IconName, opts: { size?: number; className?: string } = {}): string {
  const size = opts.size ?? 16;
  const filled = FILLED.has(name);
  const paint = filled
    ? 'fill="currentColor" stroke="none"'
    : 'fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"';
  const cls = `ui-icon${opts.className ? ` ${opts.className}` : ''}`;
  return `<svg class="${cls}" width="${size}" height="${size}" viewBox="0 0 24 24" ${paint} aria-hidden="true" focusable="false">${PATHS[name]}</svg>`;
}
