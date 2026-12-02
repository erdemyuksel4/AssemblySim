/**
 * Açılır menüler için klavye gezinmesi (T-7).
 * Ok tuşları görünür menü öğeleri arasında odağı taşır; Home/End ilk/son öğeye gider.
 */

const MENU_ITEM_SELECTOR = '[role="menuitem"], [role="menuitemradio"]';

function visibleItems(menu: Element, selector: string): HTMLElement[] {
  return Array.from(menu.querySelectorAll<HTMLElement>(selector)).filter(
    (el) => !(el as HTMLButtonElement).disabled && el.offsetParent !== null
  );
}

/** Tuş işlendiyse true döner (çağıran preventDefault yapar). */
export function moveMenuFocus(e: KeyboardEvent, menu: Element | null, selector = MENU_ITEM_SELECTOR): boolean {
  if (!menu) return false;
  const items = visibleItems(menu, selector);
  if (items.length === 0) return false;

  const active = document.activeElement as HTMLElement | null;
  const idx = active ? items.indexOf(active) : -1;
  let next = -1;

  switch (e.key) {
    case 'ArrowDown':
      next = idx < 0 ? 0 : (idx + 1) % items.length;
      break;
    case 'ArrowUp':
      next = idx < 0 ? items.length - 1 : (idx - 1 + items.length) % items.length;
      break;
    case 'Home':
      next = 0;
      break;
    case 'End':
      next = items.length - 1;
      break;
    default:
      return false;
  }

  items[next]?.focus();
  return true;
}

/** Menü klavyeyle açıldıysa (click olayının detail'i 0) ilk öğeye odaklanır. */
export function focusFirstMenuItem(menu: Element | null, selector = MENU_ITEM_SELECTOR): void {
  if (!menu) return;
  requestAnimationFrame(() => visibleItems(menu, selector)[0]?.focus());
}
