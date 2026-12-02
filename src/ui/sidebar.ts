import type { ManualSection } from './instructionDoc.js';
import { WorkspaceManager } from '../workspace/workspaceManager.js';
import { WorkspaceFile, WorkspaceProject } from '../workspace/types.js';
import { confirmDialog, promptDialog } from './dialog.js';

export interface SidebarCallbacks {
  onFileSelect: (file: WorkspaceFile) => void;
  onNewFile: () => void;
  onSetEntryFile?: (fileId: string) => void;
  onDeleteFile?: (fileId: string) => void;
  onRenameFile?: (fileId: string, newName: string) => void;
  onOpenManual?: (section?: ManualSection) => void;
  getManualSection?: () => ManualSection;
  getActiveFileId?: () => string | null;
  isManualOpen?: () => boolean;
}

export class WorkspaceSidebar {
  private container: HTMLElement;
  private workspace: WorkspaceManager;
  private callbacks: SidebarCallbacks;
  private isCollapsed: boolean = false;

  constructor(
    parentEl: HTMLElement,
    workspace: WorkspaceManager,
    callbacks: SidebarCallbacks
  ) {
    this.workspace = workspace;
    this.callbacks = callbacks;

    this.container = document.createElement('aside');
    this.container.id = 'workspace-sidebar';
    this.container.className = 'workspace-sidebar';
    parentEl.appendChild(this.container);

    this.render();
  }

  toggleCollapse(force?: boolean): void {
    if (force !== undefined) {
      this.isCollapsed = force;
    } else {
      this.isCollapsed = !this.isCollapsed;
    }

    if (this.isCollapsed) {
      this.container.classList.add('collapsed');
    } else {
      this.container.classList.remove('collapsed');
    }
    this.updateToggleIcon();
  }

  private updateToggleIcon(): void {
    const btn = this.container.querySelector<HTMLButtonElement>('.btn-sidebar-toggle');
    if (btn) {
      btn.innerHTML = this.isCollapsed ? '❯' : '❮';
      btn.title = this.isCollapsed ? 'Menüyü Genişlet' : 'Menüyü Daralt';
    }
  }

  render(): void {
    const project = this.workspace.getProject();
    const files = project.files;
    const isManualActive = this.callbacks.isManualOpen ? this.callbacks.isManualOpen() : false;
    const isOtherActive = isManualActive;
    const section = isManualActive ? (this.callbacks.getManualSection?.() ?? 'instructions') : null;
    const navButton = (id: string, active: boolean, tone: string, title: string, icon: string, label: string, extra = '') => `
        <button class="sidebar-nav-btn ${extra} ${active ? 'is-active' : ''}" id="${id}" data-tone="${tone}" title="${title}" aria-pressed="${active ? 'true' : 'false'}">
          <span class="footer-btn-icon" aria-hidden="true">${icon}</span>
          <span class="footer-btn-text">${label}</span>
        </button>`;
    const activeFileId = isOtherActive ? null : (this.callbacks.getActiveFileId ? this.callbacks.getActiveFileId() : project.activeFileId);

    this.container.innerHTML = `
      <div class="sidebar-header">
        <button class="btn-sidebar-toggle" title="${this.isCollapsed ? 'Menüyü Genişlet' : 'Menüyü Daralt'}">
          ${this.isCollapsed ? '❯' : '❮'}
        </button>
        <div class="sidebar-title-area">
          <span class="sidebar-title-icon">🗂️</span>
          <h3 class="sidebar-title" title="8086 Workspace Projesi">${this.escapeHtml(project.name)}</h3>
          <span class="sidebar-doc-count">${files.length}</span>
        </div>
        <div class="sidebar-header-btns">
          <button class="btn-sidebar-new" id="btn-sidebar-new-file" title="Yeni Assembly Dosyası Ekle (.asm)">＋</button>
        </div>
      </div>

      <div class="sidebar-content">
        <div class="sidebar-section-header">
          <span>Proje Dosyaları</span>
        </div>
        <ul class="workspace-doc-list">
          ${files.map(file => this.renderFileItem(file, file.id === activeFileId, true)).join('')}
        </ul>
      </div>

      <nav class="sidebar-footer" aria-label="Başvuru">
        ${navButton('btn-sidebar-open-manual', section !== null && section !== 'examples' && section !== 'interrupts', 'blue', '8086 komut seti başvuru kılavuzu', '📖', 'Komut kılavuzu', 'btn-sidebar-manual-action')}
        ${navButton('btn-sidebar-open-interrupts', section === 'interrupts', 'amber', 'Kesmelerin anlamı ve kullanımı', '⚡', 'Kesme kılavuzu')}
        ${navButton('btn-sidebar-open-examples', section === 'examples', 'green', 'Çalışır örnek programlar', '🧩', 'Örnekler')}
      </nav>
    `;

    this.bindEvents();
  }

  private renderFileItem(file: WorkspaceFile, isActive: boolean, canDelete: boolean): string {
    return `
      <li class="workspace-doc-item ${isActive ? 'active' : ''}" data-file-id="${file.id}">
        <div class="doc-item-main" title="${this.escapeHtml(file.name)} (Yeniden adlandırmak için çift tıklayın)">
          <span class="doc-icon">📄</span>
          <span class="doc-title">${this.escapeHtml(file.name)}</span>
        </div>
        <div class="doc-item-actions" style="display: flex; gap: 2px;">
          ${canDelete ? `
            <button class="btn-doc-delete" data-file-id="${file.id}" title="Dosyayı Sil">×</button>
          ` : ''}
        </div>
      </li>
    `;
  }

  private bindEvents(): void {
    // 1. Toggle Collapse
    const toggleBtn = this.container.querySelector('.btn-sidebar-toggle');
    toggleBtn?.addEventListener('click', (e) => {
      e.stopPropagation();
      this.toggleCollapse();
    });

    // 2. New File
    const newBtn = this.container.querySelector('#btn-sidebar-new-file');
    newBtn?.addEventListener('click', (e) => {
      e.stopPropagation();
      this.callbacks.onNewFile();
    });

    // 3. File Select & Rename
    const docItems = this.container.querySelectorAll('.workspace-doc-item');
    docItems.forEach(item => {
      const fileId = item.getAttribute('data-file-id');
      if (!fileId) return;

      item.addEventListener('click', (e) => {
        if ((e.target as HTMLElement).closest('.btn-doc-delete') || (e.target as HTMLElement).closest('.btn-set-entry')) return;
        const file = this.workspace.getFile(fileId);
        if (file) {
          this.callbacks.onFileSelect(file);
          this.render();
        }
      });

      // Double click to rename
      item.addEventListener('dblclick', async (e) => {
        e.stopPropagation();
        const file = this.workspace.getFile(fileId);
        if (!file) return;
        const newName = await promptDialog('Yeni dosya adı:', file.name, { title: 'Dosyayı yeniden adlandır', confirmLabel: 'Yeniden adlandır' });
        if (newName && newName.trim()) {
          this.workspace.renameFile(fileId, newName.trim());
          this.callbacks.onRenameFile?.(fileId, newName.trim());
          this.render();
        }
      });
    });

    // 4. Set as Entry Point
    const entryBtns = this.container.querySelectorAll('.btn-set-entry');
    entryBtns.forEach(btn => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const fileId = btn.getAttribute('data-file-id');
        if (!fileId) return;
        this.workspace.setEntryFile(fileId);
        this.callbacks.onSetEntryFile?.(fileId);
        this.render();
      });
    });

    // 5. Delete File
    const deleteBtns = this.container.querySelectorAll('.btn-doc-delete');
    deleteBtns.forEach(btn => {
      btn.addEventListener('click', async (e) => {
        e.stopPropagation();
        const fileId = btn.getAttribute('data-file-id');
        if (!fileId) return;
        const file = this.workspace.getFile(fileId);
        if (!file) return;

        if (await confirmDialog(`"${file.name}" dosyası silinecek. Bu işlem geri alınamaz.`, { title: 'Dosyayı sil', confirmLabel: 'Sil', danger: true })) {
          this.workspace.deleteFile(fileId);
          this.callbacks.onDeleteFile?.(fileId);
          this.render();
        }
      });
    });

    // 7. Open Manual Button
    const manualButtons: Array<[string, ManualSection]> = [
      ['#btn-sidebar-open-manual', 'instructions'],
      ['#btn-sidebar-open-interrupts', 'interrupts'],
      ['#btn-sidebar-open-examples', 'examples'],
    ];
    for (const [selector, target] of manualButtons) {
      this.container.querySelector(selector)?.addEventListener('click', (e) => {
        e.stopPropagation();
        this.callbacks.onOpenManual?.(target);
      });
    }
  }

  private escapeHtml(str: string): string {
    return str
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#039;');
  }
}
