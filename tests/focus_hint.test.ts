import { describe, it, expect } from 'vitest';
import { isTypingKey } from '../src/ui/focusHint';

const k = (key: string, mods: Partial<{ ctrlKey: boolean; altKey: boolean; metaKey: boolean }> = {}) =>
  ({ key, ctrlKey: false, altKey: false, metaKey: false, ...mods });

describe('Odak uyarısı — yazma tuşu tespiti', () => {
  it('harf, rakam, boşluk, Enter, Backspace ve okları yazma tuşu sayar', () => {
    for (const key of ['a', 'Z', '5', ' ', ';', 'Enter', 'Backspace', 'ArrowLeft', 'ArrowDown']) {
      expect(isTypingKey(k(key))).toBe(true);
    }
  });
  it('kısayolları, işlev ve değiştirici tuşları saymaz', () => {
    expect(isTypingKey(k('s', { ctrlKey: true }))).toBe(false);
    expect(isTypingKey(k('a', { altKey: true }))).toBe(false);
    expect(isTypingKey(k('c', { metaKey: true }))).toBe(false);
    for (const key of ['Shift', 'Control', 'Tab', 'Escape', 'F5', 'F10']) {
      expect(isTypingKey(k(key))).toBe(false);
    }
  });
});
