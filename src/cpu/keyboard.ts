/**
 * IBM PC/XT klavyesi (scancode set 1) modeli.
 *
 * Tarayıcının KeyboardEvent.code değerini gerçek donanım scancode'una çevirir ve
 * BIOS INT 09h'nin yaptığı gibi scancode + shift durumundan ASCII üretir.
 * Bırakma (break) kodu = make kodu | 0x80.
 */

export interface KeyEvent {
  /** Make scancode (0x01..0x58). */
  scan: number;
  /** BIOS'un tampona yazacağı ASCII (0 = genişletilmiş tuş: ok, F1 vb.). */
  ascii: number;
  /** true → tuş bırakıldı (port 60h'de scan | 0x80). */
  release: boolean;
}

interface KeyDef { scan: number; normal: number; shift: number; }

const K = (scan: number, normal: string | number = 0, shift: string | number = normal): KeyDef => ({
  scan,
  normal: typeof normal === 'string' ? normal.charCodeAt(0) : normal,
  shift: typeof shift === 'string' ? shift.charCodeAt(0) : shift,
});

/** KeyboardEvent.code → scancode set 1 (US yerleşimi). */
const CODE_MAP: Record<string, KeyDef> = {
  Escape: K(0x01, 0x1B), Digit1: K(0x02, '1', '!'), Digit2: K(0x03, '2', '@'), Digit3: K(0x04, '3', '#'),
  Digit4: K(0x05, '4', '$'), Digit5: K(0x06, '5', '%'), Digit6: K(0x07, '6', '^'), Digit7: K(0x08, '7', '&'),
  Digit8: K(0x09, '8', '*'), Digit9: K(0x0A, '9', '('), Digit0: K(0x0B, '0', ')'), Minus: K(0x0C, '-', '_'),
  Equal: K(0x0D, '=', '+'), Backspace: K(0x0E, 0x08), Tab: K(0x0F, 0x09, 0),
  KeyQ: K(0x10, 'q', 'Q'), KeyW: K(0x11, 'w', 'W'), KeyE: K(0x12, 'e', 'E'), KeyR: K(0x13, 'r', 'R'),
  KeyT: K(0x14, 't', 'T'), KeyY: K(0x15, 'y', 'Y'), KeyU: K(0x16, 'u', 'U'), KeyI: K(0x17, 'i', 'I'),
  KeyO: K(0x18, 'o', 'O'), KeyP: K(0x19, 'p', 'P'), BracketLeft: K(0x1A, '[', '{'), BracketRight: K(0x1B, ']', '}'),
  Enter: K(0x1C, 0x0D), NumpadEnter: K(0x1C, 0x0D), ControlLeft: K(0x1D), ControlRight: K(0x1D),
  KeyA: K(0x1E, 'a', 'A'), KeyS: K(0x1F, 's', 'S'), KeyD: K(0x20, 'd', 'D'), KeyF: K(0x21, 'f', 'F'),
  KeyG: K(0x22, 'g', 'G'), KeyH: K(0x23, 'h', 'H'), KeyJ: K(0x24, 'j', 'J'), KeyK: K(0x25, 'k', 'K'),
  KeyL: K(0x26, 'l', 'L'), Semicolon: K(0x27, ';', ':'), Quote: K(0x28, "'", '"'), Backquote: K(0x29, '`', '~'),
  ShiftLeft: K(0x2A), Backslash: K(0x2B, '\\', '|'), IntlBackslash: K(0x2B, '\\', '|'),
  KeyZ: K(0x2C, 'z', 'Z'), KeyX: K(0x2D, 'x', 'X'), KeyC: K(0x2E, 'c', 'C'), KeyV: K(0x2F, 'v', 'V'),
  KeyB: K(0x30, 'b', 'B'), KeyN: K(0x31, 'n', 'N'), KeyM: K(0x32, 'm', 'M'), Comma: K(0x33, ',', '<'),
  Period: K(0x34, '.', '>'), Slash: K(0x35, '/', '?'), ShiftRight: K(0x36), NumpadMultiply: K(0x37, '*'),
  AltLeft: K(0x38), AltRight: K(0x38), Space: K(0x39, ' '), CapsLock: K(0x3A),
  F1: K(0x3B), F2: K(0x3C), F3: K(0x3D), F4: K(0x3E), F5: K(0x3F), F6: K(0x40), F7: K(0x41),
  F8: K(0x42), F9: K(0x43), F10: K(0x44), NumLock: K(0x45), ScrollLock: K(0x46),
  Home: K(0x47), ArrowUp: K(0x48), PageUp: K(0x49), NumpadSubtract: K(0x4A, '-'),
  ArrowLeft: K(0x4B), Numpad5: K(0x4C, '5'), ArrowRight: K(0x4D), NumpadAdd: K(0x4E, '+'),
  End: K(0x4F), ArrowDown: K(0x50), PageDown: K(0x51), Insert: K(0x52), Delete: K(0x53),
  Numpad7: K(0x47, '7'), Numpad8: K(0x48, '8'), Numpad9: K(0x49, '9'), Numpad4: K(0x4B, '4'),
  Numpad6: K(0x4D, '6'), Numpad1: K(0x4F, '1'), Numpad2: K(0x50, '2'), Numpad3: K(0x51, '3'),
  Numpad0: K(0x52, '0'), NumpadDecimal: K(0x53, '.'), NumpadDivide: K(0x35, '/'),
  F11: K(0x57), F12: K(0x58),
};

/** ASCII → scancode (terminal satır girişi ve testler için ters tablo). */
const ASCII_TO_SCAN: Map<number, number> = (() => {
  const m = new Map<number, number>();
  for (const d of Object.values(CODE_MAP)) {
    if (d.normal && !m.has(d.normal)) m.set(d.normal, d.scan);
    if (d.shift && !m.has(d.shift)) m.set(d.shift, d.scan);
  }
  m.set(0x0A, 0x1C); // LF → Enter
  return m;
})();

export function scanForAscii(ascii: number): number {
  return ASCII_TO_SCAN.get(ascii & 0xFF) ?? 0;
}

/** Shift/Ctrl/Alt bitleri — BDA 0040:0017h ile aynı yerleşim. */
export const SHIFT_RSHIFT = 0x01;
export const SHIFT_LSHIFT = 0x02;
export const SHIFT_CTRL = 0x04;
export const SHIFT_ALT = 0x08;
export const SHIFT_CAPS = 0x40;

/** Modifier tuşunun BDA bit'i (değilse 0). */
export function modifierBit(scan: number): number {
  switch (scan) {
    case 0x2A: return SHIFT_LSHIFT;
    case 0x36: return SHIFT_RSHIFT;
    case 0x1D: return SHIFT_CTRL;
    case 0x38: return SHIFT_ALT;
    default: return 0;
  }
}

/**
 * Tarayıcı klavye olayını PC klavye olayına çevirir.
 * `key` verilirse yazdırılabilir karakter tarayıcının klavye yerleşiminden alınır
 * (Türkçe Q gibi); 8 bit dışı karakterler 0 olur.
 */
export function keyEventFromBrowser(code: string, key: string, release: boolean, ctrl = false): KeyEvent | null {
  const def = CODE_MAP[code];
  if (!def) return null;
  let ascii = def.normal;
  if (key && key.length === 1) {
    const c = key.charCodeAt(0);
    ascii = c < 0x100 ? c : 0;
  }
  if (ctrl && ascii >= 0x40 && ascii < 0x80) ascii &= 0x1F; // Ctrl+A → 01h
  return { scan: def.scan, ascii, release };
}
