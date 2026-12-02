import type { IdeWidgetId, WidgetLayoutState } from '../workspace/types.js';
import type { BaseWidget } from './widget.js';

export interface ClosedWidgetInfo {
  id: IdeWidgetId;
  title: string;
  icon: string;
}

export class WidgetManager {
  private widgets: Map<IdeWidgetId, BaseWidget> = new Map();
  private order: IdeWidgetId[] = [];
  private draggedId: IdeWidgetId | null = null;
  private onLayoutChange?: (state: WidgetLayoutState) => void;

  constructor(onLayoutChange?: (state: WidgetLayoutState) => void) {
    this.onLayoutChange = onLayoutChange;
  }

  register(widget: BaseWidget): void {
    this.widgets.set(widget.id, widget);
    if (!this.order.includes(widget.id)) {
      this.order.push(widget.id);
    }

    const root = widget.getRootElement();
    const header = widget.getHeaderElement();
    root.addEventListener('dragstart', (e: DragEvent) => {
      const target = e.target as HTMLElement | null;
      // Only allow dragging from the widget header (excluding action buttons/menus)
      if (!target || (target !== header && !header.contains(target)) || target.closest?.('.ide-widget-action-btn, .ide-widget-mode-menu')) {
        e.preventDefault();
        return;
      }
      this.draggedId = widget.id;
      root.classList.add('is-dragging');
      if (e.dataTransfer) {
        e.dataTransfer.effectAllowed = 'move';
        e.dataTransfer.setData('text/plain', widget.id);
        e.dataTransfer.setDragImage?.(root, 24, 12);
      }
    });

    root.addEventListener('dragover', (e: DragEvent) => {
      if (!this.draggedId || this.draggedId === widget.id) return;
      e.preventDefault();
      if (e.dataTransfer) {
        e.dataTransfer.dropEffect = 'move';
      }
      root.classList.add('is-drag-over');
    });

    root.addEventListener('dragleave', () => {
      root.classList.remove('is-drag-over');
    });

    root.addEventListener('drop', (e: DragEvent) => {
      e.preventDefault();
      root.classList.remove('is-drag-over');
      if (this.draggedId && this.draggedId !== widget.id) {
        this.swapWidgets(this.draggedId, widget.id);
      }
    });

    root.addEventListener('dragend', () => {
      this.draggedId = null;
      this.widgets.forEach((w) => {
        const el = w.getRootElement();
        el.classList.remove('is-dragging');
        el.classList.remove('is-drag-over');
      });
    });

    widget.setOnCollapseChange(() => this.emitChange());
    widget.setOnCloseChange(() => this.emitChange());
  }

  getWidget(id: IdeWidgetId): BaseWidget | undefined {
    return this.widgets.get(id);
  }

  swapWidgets(sourceId: IdeWidgetId, targetId: IdeWidgetId): void {
    const source = this.widgets.get(sourceId);
    const target = this.widgets.get(targetId);
    if (!source || !target) return;

    const srcEl = source.getRootElement();
    const tgtEl = target.getRootElement();
    const srcParent = srcEl.parentElement;
    const tgtParent = tgtEl.parentElement;
    if (!srcParent || !tgtParent) return;

    const srcNext = srcEl.nextSibling;
    const tgtNext = tgtEl.nextSibling;

    if (srcParent === tgtParent && srcNext === tgtEl) {
      srcParent.insertBefore(tgtEl, srcEl);
    } else if (srcParent === tgtParent && tgtNext === srcEl) {
      tgtParent.insertBefore(srcEl, tgtEl);
    } else {
      const placeholder = document.createComment('widget-swap');
      srcParent.insertBefore(placeholder, srcEl);
      tgtParent.insertBefore(srcEl, tgtEl);
      srcParent.insertBefore(tgtEl, placeholder);
      placeholder.remove();
    }

    const idxA = this.order.indexOf(sourceId);
    const idxB = this.order.indexOf(targetId);
    if (idxA !== -1 && idxB !== -1) {
      [this.order[idxA], this.order[idxB]] = [this.order[idxB], this.order[idxA]];
    }

    this.emitChange();
  }

  reopenWidget(id: IdeWidgetId): void {
    const w = this.widgets.get(id);
    if (!w) return;
    w.setClosed(false, false);
  }

  getClosedWidgets(): ClosedWidgetInfo[] {
    const list: ClosedWidgetInfo[] = [];
    for (const id of this.order) {
      const w = this.widgets.get(id);
      if (w && w.isWidgetClosed()) {
        list.push({ id: w.id, title: w.getTitle(), icon: w.getIcon() });
      }
    }
    return list;
  }

  exportState(): WidgetLayoutState {
    const states = {} as WidgetLayoutState['states'];
    for (const [id, w] of this.widgets.entries()) {
      states[id] = {
        collapsed: w.isWidgetCollapsed(),
        closed: w.isWidgetClosed(),
        mode: w.getMode(),
      };
    }
    return {
      order: [...this.order],
      states,
    };
  }

  applyState(state?: WidgetLayoutState): void {
    if (!state) return;
    if (Array.isArray(state.order) && state.order.length > 0) {
      this.order = state.order.filter((id) => this.widgets.has(id));
      for (const id of this.widgets.keys()) {
        if (!this.order.includes(id)) this.order.push(id);
      }
    }
    if (state.states) {
      for (const [id, st] of Object.entries(state.states) as Array<[IdeWidgetId, WidgetLayoutState['states'][IdeWidgetId]]>) {
        const w = this.widgets.get(id);
        if (!w || !st) continue;
        w.setCollapsed(Boolean(st.collapsed), true);
        w.setClosed(Boolean(st.closed), true);
        if (st.mode) {
          w.setMode(st.mode, true);
        }
      }
    }
  }

  private emitChange(): void {
    this.onLayoutChange?.(this.exportState());
  }
}
