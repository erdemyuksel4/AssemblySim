import { WorkspaceManager } from '../workspace/workspaceManager.js';
import { encodeProjectToShareHash, buildShareUrl } from '../workspace/shareCodec.js';
import { createShortShareUrl } from '../workspace/shortLinkClient.js';
import { IdeLayoutPreset } from '../workspace/types.js';
import { type CpuArch, type MemoryMode } from '../cpu/isaSpec.js';
import { icon } from './icons.js';
import { getResolvedTheme, toggleTheme } from './theme.js';
import { alertDialog, confirmDialog } from './dialog.js';
import { focusFirstMenuItem, moveMenuFocus } from './menuKeys.js';

export interface TopBarCallbacks {
  onNewProject?: () => void;
  onOpenProject?: () => void;
  onBeforeShare?: () => void;
  onShareProject?: (url: string, copied: boolean) => void;
  onExportProject?: () => void;
  onImportProject?: (content: string) => void;
  onRenameProject?: (newName: string) => void;
  onOpenManual?: () => void;
  onShowWelcome?: () => void;
  isManualOpen?: () => boolean;
  // View, Layout, Settings Callbacks
  onToggleCrtTab?: () => void;
  onToggleConsolePanel?: () => void;
  onToggleSidebar?: () => void;
  onMemoryModeChange?: (mode: MemoryMode) => void;
  onCpuArchChange?: (arch: CpuArch) => void;
  onIdeLayoutChange?: (layout: IdeLayoutPreset) => void;
  onOpenSettings?: () => void;
  isCrtTabOpen?: () => boolean;
  isConsolePanelVisible?: () => boolean;
  isSidebarVisible?: () => boolean;
}

const LAYOUT_OPTIONS: Array<{ preset: IdeLayoutPreset; label: string }> = [
  { preset: 'standard', label: 'Standart — editör ve CRT solda, yazmaçlar sağda' },
  { preset: 'tabbed-crt', label: 'Sekmeli — CRT editör sekmesinde' },
  { preset: 'focus-basic', label: 'Odak — yalnız editör ve bellek' },
  { preset: 'three-column', label: 'Üç sütun — editör | bellek | CRT' },
  { preset: 'split-horizontal', label: 'Yatay — üstte kod ve CRT, altta bellek' },
];

export class TopBar {
  private parentEl: HTMLElement;
  private workspace: WorkspaceManager;
  private callbacks: TopBarCallbacks;
  private container!: HTMLElement;
  private openMenu: 'project' | 'view' | null = null;
  private isLayoutSubmenuOpen: boolean = false;
  private fileInputEl!: HTMLInputElement;

  constructor(
    parentEl: HTMLElement,
    workspace: WorkspaceManager,
    callbacks: TopBarCallbacks = {}
  ) {
    this.parentEl = parentEl;
    this.workspace = workspace;
    this.callbacks = callbacks;

    this.init();
    this.bindGlobalEvents();
  }

  private init(): void {
    this.container = document.createElement('header');
    this.container.className = 'vscode-topbar';
    this.container.id = 'vscode-topbar';
    this.parentEl.appendChild(this.container);

    // Hidden input for project import
    this.fileInputEl = document.createElement('input');
    this.fileInputEl.type = 'file';
    this.fileInputEl.accept = '.json';
    this.fileInputEl.style.display = 'none';
    this.fileInputEl.addEventListener('change', (e) => this.handleFileSelected(e));
    document.body.appendChild(this.fileInputEl);

    this.render();
  }

  render(): void {
    const project = this.workspace.getProject();
    const currentLayout: IdeLayoutPreset = project.ideLayout || 'standard';

    const isManualActive = this.callbacks.isManualOpen ? this.callbacks.isManualOpen() : false;

    const isCrtInTab = this.callbacks.isCrtTabOpen
      ? this.callbacks.isCrtTabOpen()
      : Boolean(project.isCrtTabOpen);
    const isConsoleVisible = this.callbacks.isConsolePanelVisible
      ? this.callbacks.isConsolePanelVisible()
      : currentLayout !== 'focus-basic';
    const isSidebarVisible = this.callbacks.isSidebarVisible
      ? this.callbacks.isSidebarVisible()
      : true;

    const isProjectOpen = this.openMenu === 'project';
    const isViewOpen = this.openMenu === 'view';

    const layoutItemsHtml = LAYOUT_OPTIONS.map(opt => {
      const isSelected = opt.preset === currentLayout;
      return `
        <button role="menuitem" class="dropdown-item layout-preset-item ${isSelected ? 'is-selected' : ''}" id="menu-opt-layout-${opt.preset}" data-layout="${opt.preset}">
          <span class="dropdown-item-left">
            <span class="dropdown-check">${isSelected ? '✓' : ''}</span>
            <span class="dropdown-label">${this.escapeHtml(opt.label)}</span>
          </span>
        </button>
      `;
    }).join('');

    this.container.innerHTML = `
      <!-- Sol Taraf: Logo ve VS Code Menü Barı -->
      <div class="topbar-left">
        <div class="topbar-brand" title="AssemblySim Çok Nesilli x86 Web IDE" role="img" aria-label="AssemblySim">
          <svg class="topbar-brand-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">
            <rect x="4" y="4" width="16" height="16" rx="2" />
            <rect x="9" y="9" width="6" height="6" />
            <path d="M9 1v3M15 1v3M9 20v3M15 20v3M20 9h3M20 14h3M1 9h3M1 14h3" />
          </svg>
        </div>

        <nav class="topbar-menubar">
          <!-- PROJECT MENÜSÜ -->
          <div class="menubar-item ${isProjectOpen ? 'active' : ''}" id="menu-project-btn">
            <button class="menubar-btn" id="btn-menu-project" title="Proje menüsü" aria-haspopup="menu" aria-expanded="${isProjectOpen ? 'true' : 'false'}" aria-controls="project-dropdown-menu">
              Proje
            </button>

            <!-- AÇILIR MENÜ (PROJECT DROPDOWN) -->
            <div class="menubar-dropdown ${isProjectOpen ? 'open' : ''}" id="project-dropdown-menu" role="menu" aria-label="Proje">
              <button role="menuitem" class="dropdown-item" id="menu-opt-new-project">
                <span class="dropdown-item-left">
                  <span class="dropdown-icon">📄</span>
                  <span class="dropdown-label">Yeni proje…</span>
                </span>
                <span class="dropdown-shortcut">Ctrl+Alt+N</span>
              </button>

              <button role="menuitem" class="dropdown-item" id="menu-opt-open-project">
                <span class="dropdown-item-left">
                  <span class="dropdown-icon">📂</span>
                  <span class="dropdown-label">Proje aç…</span>
                </span>
                <span class="dropdown-shortcut">Ctrl+O</span>
              </button>

              <div class="dropdown-divider"></div>

              <button role="menuitem" class="dropdown-item" id="menu-opt-share-project">
                <span class="dropdown-item-left">
                  <span class="dropdown-icon">🔗</span>
                  <span class="dropdown-label">Paylaşım bağlantısı kopyala</span>
                </span>
              </button>

              <button role="menuitem" class="dropdown-item" id="menu-opt-export-project">
                <span class="dropdown-item-left">
                  <span class="dropdown-icon">💾</span>
                  <span class="dropdown-label">Projeyi dışa aktar (.json)</span>
                </span>
              </button>

              <button role="menuitem" class="dropdown-item" id="menu-opt-import-project">
                <span class="dropdown-item-left">
                  <span class="dropdown-icon">📥</span>
                  <span class="dropdown-label">Proje içe aktar (.json)…</span>
                </span>
              </button>

              <div class="dropdown-divider"></div>

              <button role="menuitem" class="dropdown-item" id="menu-opt-rename-project">
                <span class="dropdown-item-left">
                  <span class="dropdown-icon">✏️</span>
                  <span class="dropdown-label">Projeyi yeniden adlandır…</span>
                </span>
              </button>
            </div>
          </div>

          <!-- VIEW MENÜSÜ -->
          <div class="menubar-item ${isViewOpen ? 'active' : ''}" id="menu-view-btn">
            <button class="menubar-btn" id="btn-menu-view" title="Paneller ve IDE düzenleri" aria-haspopup="menu" aria-expanded="${isViewOpen ? 'true' : 'false'}" aria-controls="view-dropdown-menu">
              Görünüm
            </button>

            <!-- AÇILIR MENÜ (VIEW DROPDOWN) -->
            <div class="menubar-dropdown view-dropdown ${isViewOpen ? 'open' : ''}" id="view-dropdown-menu" role="menu" aria-label="Görünüm">
              <button role="menuitem" class="dropdown-item ${isCrtInTab ? 'is-selected' : ''}" id="menu-opt-crt-tab">
                <span class="dropdown-item-left">
                  <span class="dropdown-icon">🖥️</span>
                  <span class="dropdown-label">CRT Monitörü sekmede aç</span>
                </span>
                <span class="dropdown-shortcut">${isCrtInTab ? '✓ ' : ''}Ctrl+Alt+M</span>
              </button>

              <button role="menuitem" class="dropdown-item ${isConsoleVisible ? 'is-selected' : ''}" id="menu-opt-toggle-console">
                <span class="dropdown-item-left">
                  <span class="dropdown-icon">📜</span>
                  <span class="dropdown-label">Konsol paneli</span>
                </span>
                <span class="dropdown-shortcut">${isConsoleVisible ? '✓' : ''}</span>
              </button>

              <button role="menuitem" class="dropdown-item ${isSidebarVisible ? 'is-selected' : ''}" id="menu-opt-toggle-sidebar">
                <span class="dropdown-item-left">
                  <span class="dropdown-icon">🗂️</span>
                  <span class="dropdown-label">Dosya gezgini</span>
                </span>
                <span class="dropdown-shortcut">${isSidebarVisible ? '✓ ' : ''}Ctrl+B</span>
              </button>

              <div class="dropdown-divider"></div>

              <div class="dropdown-submenu-wrap ${this.isLayoutSubmenuOpen ? 'submenu-open' : ''}" id="menu-item-layout-sub">
                <button role="menuitem" class="dropdown-item dropdown-submenu-trigger" id="btn-layout-submenu" aria-haspopup="menu" aria-expanded="${this.isLayoutSubmenuOpen ? 'true' : 'false'}">
                  <span class="dropdown-item-left">
                    <span class="dropdown-icon">📐</span>
                    <span class="dropdown-label">Düzen</span>
                  </span>
                  <span class="dropdown-shortcut">▸</span>
                </button>

                <div class="menubar-submenu" id="layout-submenu" role="menu" aria-label="Düzen">
                  ${layoutItemsHtml}
                </div>
              </div>
            </div>
          </div>
        </nav>
      </div>

      <!-- Orta Taraf: Proje Başlığı -->
      <div class="topbar-center">
        <div class="topbar-window-title" title="Mevcut Proje: ${this.escapeHtml(project.name)}">
          <span class="topbar-title-project" id="topbar-project-name">${this.escapeHtml(project.name)}</span>
          <span class="topbar-title-separator">—</span>
          <span class="topbar-title-app">AssemblySim</span>
        </div>
      </div>

      <!-- Sağ Taraf: Tema geçişi -->
      <div class="topbar-right">
        <button type="button" class="topbar-icon-btn topbar-welcome-btn" id="btn-show-welcome" title="AssemblySim ile neler yapabilirsiniz?" aria-label="Özellikleri tanıt">${icon('sparkles')}<span class="topbar-welcome-label">Özellikler</span></button>
        ${this.renderThemeButton()}
      </div>
    `;

    this.bindDomEvents();
  }

  private renderThemeButton(): string {
    const isDark = getResolvedTheme() === 'dark';
    const label = isDark ? 'Açık temaya geç' : 'Koyu temaya geç';
    return `<button type="button" class="topbar-icon-btn" id="btn-theme-toggle" title="${label}" aria-label="${label}">${icon(isDark ? 'sun' : 'moon')}</button>`;
  }

  private bindDomEvents(): void {
    this.container.querySelector('#btn-show-welcome')?.addEventListener('click', () => {
      this.closeAllMenus();
      this.callbacks.onShowWelcome?.();
    });

    this.container.querySelector('#btn-theme-toggle')?.addEventListener('click', () => {
      toggleTheme();
      this.render();
    });

    const projectBtn = this.container.querySelector('#btn-menu-project');
    const projectDropdown = this.container.querySelector('#project-dropdown-menu');
    const viewBtn = this.container.querySelector('#btn-menu-view');
    const viewDropdown = this.container.querySelector('#view-dropdown-menu');

    // Project Menu toggle
    projectBtn?.addEventListener('click', (e) => {
      e.stopPropagation();
      this.toggleMenu('project');
      if ((e as MouseEvent).detail === 0 && this.openMenu === 'project') focusFirstMenuItem(projectDropdown);
    });

    projectDropdown?.addEventListener('click', (e) => {
      e.stopPropagation();
    });

    // View Menu toggle
    viewBtn?.addEventListener('click', (e) => {
      e.stopPropagation();
      this.toggleMenu('view');
      if ((e as MouseEvent).detail === 0 && this.openMenu === 'view') focusFirstMenuItem(viewDropdown);
    });

    // Açık menüde ok tuşlarıyla gezinme
    this.container.querySelector('.topbar-menubar')?.addEventListener('keydown', (e) => {
      const ke = e as KeyboardEvent;
      if (this.openMenu === null) {
        if (ke.key === 'ArrowDown' && (ke.target === projectBtn || ke.target === viewBtn)) {
          ke.preventDefault();
          (ke.target as HTMLElement).click();
          focusFirstMenuItem(this.openMenu === 'project' ? projectDropdown : viewDropdown);
        }
        return;
      }
      const menu = this.openMenu === 'project' ? projectDropdown : viewDropdown;
      if (moveMenuFocus(ke, menu)) ke.preventDefault();
    });

    viewDropdown?.addEventListener('click', (e) => {
      e.stopPropagation();
    });

    // Project Menu Actions
    this.container.querySelector('#menu-opt-new-project')?.addEventListener('click', () => {
      this.closeAllMenus();
      this.showNewProjectModal();
    });

    this.container.querySelector('#menu-opt-open-project')?.addEventListener('click', () => {
      this.closeAllMenus();
      this.showOpenProjectModal();
    });

    this.container.querySelector('#menu-opt-share-project')?.addEventListener('click', () => {
      this.closeAllMenus();
      void this.shareProject();
    });

    this.container.querySelector('#menu-opt-export-project')?.addEventListener('click', () => {
      this.closeAllMenus();
      this.exportProject();
    });

    this.container.querySelector('#menu-opt-import-project')?.addEventListener('click', () => {
      this.closeAllMenus();
      this.triggerImportFile();
    });

    this.container.querySelector('#menu-opt-rename-project')?.addEventListener('click', () => {
      this.closeAllMenus();
      this.showRenameProjectModal();
    });

    // View Menu Actions
    this.container.querySelector('#menu-opt-crt-tab')?.addEventListener('click', () => {
      this.closeAllMenus();
      if (this.callbacks.onToggleCrtTab) {
        this.callbacks.onToggleCrtTab();
      } else {
        const proj = this.workspace.getProject();
        proj.isCrtTabOpen = !proj.isCrtTabOpen;
        this.workspace.saveToStorage();
        this.render();
      }
    });

    this.container.querySelector('#menu-opt-toggle-console')?.addEventListener('click', () => {
      this.closeAllMenus();
      this.callbacks.onToggleConsolePanel?.();
    });

    this.container.querySelector('#menu-opt-toggle-sidebar')?.addEventListener('click', () => {
      this.closeAllMenus();
      this.callbacks.onToggleSidebar?.();
    });

    // Layout Submenu trigger (supports click in addition to CSS hover)
    const layoutTrigger = this.container.querySelector('#btn-layout-submenu');
    const layoutWrap = this.container.querySelector('#menu-item-layout-sub');
    layoutTrigger?.addEventListener('click', (e) => {
      e.stopPropagation();
      this.isLayoutSubmenuOpen = !this.isLayoutSubmenuOpen;
      layoutWrap?.classList.toggle('submenu-open', this.isLayoutSubmenuOpen);
    });

    // 5 Layout Preset buttons
    this.container.querySelectorAll('.layout-preset-item').forEach(btn => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const preset = (btn as HTMLElement).getAttribute('data-layout') as IdeLayoutPreset | null;
        if (preset) {
          this.closeAllMenus();
          const proj = this.workspace.getProject();
          proj.ideLayout = preset;
          this.workspace.saveToStorage();
          if (this.callbacks.onIdeLayoutChange) {
            this.callbacks.onIdeLayoutChange(preset);
          } else {
            this.render();
          }
        }
      });
    });

  }

  private bindGlobalEvents(): void {
    window.addEventListener('click', () => {
      if (this.openMenu !== null) {
        this.closeAllMenus();
      }
    });

    window.addEventListener('keydown', (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (this.openMenu !== null) {
          const trigger = this.container.querySelector<HTMLElement>(this.openMenu === 'project' ? '#btn-menu-project' : '#btn-menu-view');
          this.closeAllMenus();
          trigger?.focus();
        }
        this.closeAllModals();
      }

      // Ctrl + Alt + N => New Project
      if ((e.ctrlKey || e.metaKey) && e.altKey && (e.key === 'n' || e.key === 'N')) {
        e.preventDefault();
        this.showNewProjectModal();
      }

      // Ctrl + O => Open Project
      if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && (e.key === 'o' || e.key === 'O')) {
        e.preventDefault();
        this.showOpenProjectModal();
      }

      // Ctrl + Alt + M => Toggle CRT Monitor in Editor Tab
      if ((e.ctrlKey || e.metaKey) && e.altKey && (e.key === 'm' || e.key === 'M')) {
        e.preventDefault();
        this.callbacks.onToggleCrtTab?.();
      }

      // Ctrl + B => Toggle Sidebar Explorer
      if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && (e.key === 'b' || e.key === 'B')) {
        const target = e.target as HTMLElement | null;
        const isTyping = !!target && (target.tagName === 'TEXTAREA' || target.tagName === 'INPUT');
        if (!isTyping) {
          e.preventDefault();
          this.callbacks.onToggleSidebar?.();
        }
      }
    });
  }

  private toggleMenu(menu: 'project' | 'view'): void {
    if (this.openMenu === menu) {
      this.closeAllMenus();
      return;
    }
    this.openMenu = menu;
    this.isLayoutSubmenuOpen = false;
    this.syncMenuClasses();
  }

  private closeAllMenus(): void {
    this.openMenu = null;
    this.isLayoutSubmenuOpen = false;
    this.syncMenuClasses();
  }

  private syncMenuClasses(): void {
    const projItem = this.container.querySelector('#menu-project-btn');
    const projMenu = this.container.querySelector('#project-dropdown-menu');
    const viewItem = this.container.querySelector('#menu-view-btn');
    const viewMenu = this.container.querySelector('#view-dropdown-menu');
    const layoutWrap = this.container.querySelector('#menu-item-layout-sub');

    this.container.querySelector('#btn-menu-project')?.setAttribute('aria-expanded', String(this.openMenu === 'project'));
    this.container.querySelector('#btn-menu-view')?.setAttribute('aria-expanded', String(this.openMenu === 'view'));
    this.container.querySelector('#btn-layout-submenu')?.setAttribute('aria-expanded', String(this.isLayoutSubmenuOpen));
    projItem?.classList.toggle('active', this.openMenu === 'project');
    projMenu?.classList.toggle('open', this.openMenu === 'project');
    viewItem?.classList.toggle('active', this.openMenu === 'view');
    viewMenu?.classList.toggle('open', this.openMenu === 'view');
    layoutWrap?.classList.toggle('submenu-open', this.isLayoutSubmenuOpen);
  }

  // =========================================================================
  // MODALS: New Project, Open Project, Rename Project
  // =========================================================================

  showNewProjectModal(): void {
    this.closeAllModals();

    const count = this.workspace.getProjectsList().length + 1;
    const defaultName = `Proje ${count}`;

    const overlay = document.createElement('div');
    overlay.className = 'topbar-modal-overlay';
    overlay.id = 'topbar-modal-new-project';

    overlay.innerHTML = `
      <div class="topbar-modal-card">
        <div class="topbar-modal-header">
          <div class="modal-title-wrap">
            <span class="modal-icon">📄</span>
            <div>
              <h3 class="modal-title">Yeni Proje Oluştur (New Project)</h3>
              <p class="modal-subtitle">Yeni bir x86 Assembly çalışma alanı başlatın</p>
            </div>
          </div>
          <button class="btn-modal-close" id="btn-close-new-modal">&times;</button>
        </div>

        <div class="topbar-modal-body">
          <div class="topbar-form-group">
            <label class="topbar-form-label" for="new-project-name-input">Proje Adı:</label>
            <input type="text" id="new-project-name-input" class="topbar-form-input" value="${defaultName}" placeholder="Örn: Hesap Makinesi" autocomplete="off" />
          </div>
          <p class="topbar-form-hint">
            💡 Yeni bir proje oluşturulduğunda mevcut projeniz otomatik kaydedilir ve temiz bir <code>main.asm</code> dosyası hazırlanır.
          </p>
        </div>

        <div class="topbar-modal-footer">
          <button class="topbar-btn topbar-btn-secondary" id="btn-cancel-new-modal">İptal</button>
          <button class="topbar-btn topbar-btn-primary" id="btn-confirm-new-modal">Projeyi Oluştur</button>
        </div>
      </div>
    `;

    document.body.appendChild(overlay);

    const input = overlay.querySelector<HTMLInputElement>('#new-project-name-input');
    input?.focus();
    input?.select();

    const handleCreate = () => {
      const name = input?.value.trim() || defaultName;
      this.workspace.createProject(name);
      this.closeAllModals();
      this.render();
      this.callbacks.onNewProject?.();
    };

    overlay.querySelector('#btn-confirm-new-modal')?.addEventListener('click', handleCreate);
    overlay.querySelector('#btn-cancel-new-modal')?.addEventListener('click', () => this.closeAllModals());
    overlay.querySelector('#btn-close-new-modal')?.addEventListener('click', () => this.closeAllModals());
    overlay.addEventListener('click', (e) => {
      if (e.target === overlay) this.closeAllModals();
    });

    input?.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        handleCreate();
      }
    });
  }

  showOpenProjectModal(): void {
    this.closeAllModals();

    const overlay = document.createElement('div');
    overlay.className = 'topbar-modal-overlay';
    overlay.id = 'topbar-modal-open-project';

    const renderModalContent = () => {
      const projects = this.workspace.getProjectsList();
      const currentProject = this.workspace.getProject();

      overlay.innerHTML = `
        <div class="topbar-modal-card open-project-card">
          <div class="topbar-modal-header">
            <div class="modal-title-wrap">
              <span class="modal-icon">📂</span>
              <div>
                <h3 class="modal-title">Proje Aç (Open Project)</h3>
                <p class="modal-subtitle">Kayıtlı projelerinizden birini seçin veya bilgisayarınızdan içe aktarın</p>
              </div>
            </div>
            <button class="btn-modal-close" id="btn-close-open-modal">&times;</button>
          </div>

          <div class="topbar-modal-body">
            <div class="open-project-import-banner">
              <div class="import-banner-info">
                <span class="import-icon">📥</span>
                <div>
                  <strong>Bilgisayardan .json Projesi Aç</strong>
                  <p>Daha önce dışa aktardığınız bir AssemblySim projesini yükleyin.</p>
                </div>
              </div>
              <button class="topbar-btn topbar-btn-secondary" id="btn-import-from-disk">Dosya Seç...</button>
            </div>

            <div class="projects-list-header">
              <span>Kayıtlı Çalışma Alanları (${projects.length})</span>
            </div>

            <div class="projects-list-container">
              ${projects.length === 0 ? `
                <div class="projects-empty-state">Henüz kayıtlı başka bir proje bulunamadı.</div>
              ` : projects.map(p => {
                const isCurrent = p.id === currentProject.id;
                const formattedDate = new Date(p.lastModified).toLocaleString('tr-TR', {
                  month: 'short',
                  day: 'numeric',
                  hour: '2-digit',
                  minute: '2-digit'
                });

                return `
                  <div class="project-list-row ${isCurrent ? 'current-project' : ''}" data-project-id="${p.id}">
                    <div class="project-row-left">
                      <span class="project-row-icon">🗂️</span>
                      <div class="project-row-info">
                        <div class="project-row-name-wrap">
                          <strong class="project-row-name">${this.escapeHtml(p.name)}</strong>
                          ${isCurrent ? '<span class="project-current-badge">● Aktif</span>' : ''}
                        </div>
                        <div class="project-row-meta">
                          <span>${p.fileCount} dosya</span>
                          <span>•</span>
                          <span>Son düzenleme: ${formattedDate}</span>
                        </div>
                      </div>
                    </div>
                    <div class="project-row-actions">
                      ${isCurrent ? `
                        <button class="topbar-btn topbar-btn-small topbar-btn-disabled" disabled>Açık</button>
                      ` : `
                        <button class="topbar-btn topbar-btn-small topbar-btn-primary btn-action-open" data-project-id="${p.id}">Aç</button>
                        <button class="topbar-btn topbar-btn-small topbar-btn-danger btn-action-delete" data-project-id="${p.id}" title="Projeyi Sil">🗑️</button>
                      `}
                    </div>
                  </div>
                `;
              }).join('')}
            </div>
          </div>

          <div class="topbar-modal-footer">
            <button class="topbar-btn topbar-btn-secondary" id="btn-cancel-open-modal">Kapat</button>
            <button class="topbar-btn topbar-btn-primary" id="btn-modal-quick-new">＋ Yeni Proje</button>
          </div>
        </div>
      `;

      overlay.querySelector('#btn-close-open-modal')?.addEventListener('click', () => this.closeAllModals());
      overlay.querySelector('#btn-cancel-open-modal')?.addEventListener('click', () => this.closeAllModals());
      overlay.querySelector('#btn-modal-quick-new')?.addEventListener('click', () => {
        this.closeAllModals();
        this.showNewProjectModal();
      });

      overlay.querySelector('#btn-import-from-disk')?.addEventListener('click', () => {
        this.triggerImportFile();
      });

      overlay.querySelectorAll('.btn-action-open').forEach(btn => {
        btn.addEventListener('click', (e) => {
          e.stopPropagation();
          const pId = (btn as HTMLElement).getAttribute('data-project-id');
          if (pId) {
            this.workspace.openProject(pId);
            this.closeAllModals();
            this.render();
            this.callbacks.onOpenProject?.();
          }
        });
      });

      overlay.querySelectorAll('.btn-action-delete').forEach(btn => {
        btn.addEventListener('click', async (e) => {
          e.stopPropagation();
          const pId = (btn as HTMLElement).getAttribute('data-project-id');
          if (pId) {
            const projectItem = projects.find(p => p.id === pId);
            const confirmed = await confirmDialog(`"${projectItem?.name || 'Bu proje'}" silinecek. Bu işlem geri alınamaz.`, { title: 'Projeyi sil', confirmLabel: 'Sil', danger: true });
            if (confirmed) {
              this.workspace.deleteProject(pId);
              renderModalContent();
            }
          }
        });
      });

      overlay.querySelectorAll('.project-list-row:not(.current-project)').forEach(row => {
        row.addEventListener('click', () => {
          const pId = (row as HTMLElement).getAttribute('data-project-id');
          if (pId) {
            this.workspace.openProject(pId);
            this.closeAllModals();
            this.render();
            this.callbacks.onOpenProject?.();
          }
        });
      });
    };

    renderModalContent();
    document.body.appendChild(overlay);

    overlay.addEventListener('click', (e) => {
      if (e.target === overlay) this.closeAllModals();
    });
  }

  showRenameProjectModal(): void {
    this.closeAllModals();

    const currentProject = this.workspace.getProject();
    const overlay = document.createElement('div');
    overlay.className = 'topbar-modal-overlay';
    overlay.id = 'topbar-modal-rename-project';

    overlay.innerHTML = `
      <div class="topbar-modal-card">
        <div class="topbar-modal-header">
          <div class="modal-title-wrap">
            <span class="modal-icon">✏️</span>
            <div>
              <h3 class="modal-title">Proje Adını Değiştir</h3>
              <p class="modal-subtitle">Mevcut projenize yeni bir isim verin</p>
            </div>
          </div>
          <button class="btn-modal-close" id="btn-close-rename-modal">&times;</button>
        </div>

        <div class="topbar-modal-body">
          <div class="topbar-form-group">
            <label class="topbar-form-label" for="rename-project-input">Yeni Proje Adı:</label>
            <input type="text" id="rename-project-input" class="topbar-form-input" value="${this.escapeHtml(currentProject.name)}" autocomplete="off" />
          </div>
        </div>

        <div class="topbar-modal-footer">
          <button class="topbar-btn topbar-btn-secondary" id="btn-cancel-rename-modal">İptal</button>
          <button class="topbar-btn topbar-btn-primary" id="btn-confirm-rename-modal">Kaydet</button>
        </div>
      </div>
    `;

    document.body.appendChild(overlay);

    const input = overlay.querySelector<HTMLInputElement>('#rename-project-input');
    input?.focus();
    input?.select();

    const handleRename = () => {
      const newName = input?.value.trim();
      if (newName) {
        this.workspace.renameCurrentProject(newName);
        this.closeAllModals();
        this.render();
        this.callbacks.onRenameProject?.(newName);
      }
    };

    overlay.querySelector('#btn-confirm-rename-modal')?.addEventListener('click', handleRename);
    overlay.querySelector('#btn-cancel-rename-modal')?.addEventListener('click', () => this.closeAllModals());
    overlay.querySelector('#btn-close-rename-modal')?.addEventListener('click', () => this.closeAllModals());
    overlay.addEventListener('click', (e) => {
      if (e.target === overlay) this.closeAllModals();
    });

    input?.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        handleRename();
      }
    });
  }

  private async shareProject(): Promise<void> {
    try {
      this.callbacks.onBeforeShare?.();
      const project = this.workspace.getProject();
      const href = window.location?.href ?? '';
      let url: string;
      try {
        url = await createShortShareUrl(project, href);
      } catch {
        // Share server unreachable, origin not registered (local dev) or project too large: use the self-contained link.
        url = buildShareUrl(href, await encodeProjectToShareHash(project));
      }

      let copied = false;
      if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
        try {
          await navigator.clipboard.writeText(url);
          copied = true;
        } catch {
          copied = false;
        }
      }

      this.callbacks.onShareProject?.(url, copied);
      this.showShareProjectModal(project.name, url, copied);
    } catch {
      await alertDialog('Paylaşım bağlantısı oluşturulurken bir hata oluştu.', {
        title: 'Paylaşılamadı',
      });
    }
  }

  private showShareProjectModal(projectName: string, url: string, initialCopied: boolean): void {
    this.closeAllModals();

    const overlay = document.createElement('div');
    overlay.className = 'topbar-modal-overlay';
    overlay.id = 'topbar-modal-share-project';

    overlay.innerHTML = `
      <div class="topbar-modal-card">
        <div class="topbar-modal-header">
          <div class="modal-title-wrap">
            <span class="modal-icon">🔗</span>
            <div>
              <h3 class="modal-title">Projeyi Paylaş</h3>
              <p class="modal-subtitle">${this.escapeHtml(projectName)} (${url.length} karakter)</p>
            </div>
          </div>
          <button class="btn-modal-close" id="btn-close-share-modal">&times;</button>
        </div>

        <div class="topbar-modal-body">
          <div class="topbar-form-group">
            <label class="topbar-form-label" for="share-project-url-input">Paylaşım Bağlantısı:</label>
            <input type="text" id="share-project-url-input" class="topbar-form-input" value="${this.escapeHtml(url)}" readonly autocomplete="off" spellcheck="false" />
          </div>
          <p class="modal-subtitle" id="share-copy-status">${initialCopied ? '✓ Bağlantı panoya kopyalandı.' : 'Kopyalamak için Kopyala düğmesine basın.'}</p>
        </div>

        <div class="topbar-modal-footer">
          <button class="topbar-btn topbar-btn-secondary" id="btn-close-share-footer">Kapat</button>
          <button class="topbar-btn topbar-btn-primary" id="btn-copy-share-url">${initialCopied ? '✓ Kopyalandı' : '📋 Kopyala'}</button>
        </div>
      </div>
    `;

    document.body.appendChild(overlay);

    const input = overlay.querySelector<HTMLInputElement>('#share-project-url-input');
    const statusEl = overlay.querySelector<HTMLElement>('#share-copy-status');
    const copyBtn = overlay.querySelector<HTMLButtonElement>('#btn-copy-share-url');

    input?.focus();
    input?.select();

    const copyUrl = () => {
      let ok = false;
      if (input) {
        input.focus();
        input.select();
        input.setSelectionRange(0, input.value.length);
        try {
          ok = document.execCommand('copy');
        } catch {
          ok = false;
        }
      }

      if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
        navigator.clipboard.writeText(url).then(() => {
          if (statusEl) statusEl.textContent = '✓ Bağlantı panoya kopyalandı.';
          if (copyBtn) copyBtn.textContent = '✓ Kopyalandı';
        }).catch(() => {
          if (!ok && statusEl) {
            statusEl.textContent = 'Otomatik kopyalanamadı; yukarıdaki bağlantıyı Ctrl+C ile kopyalayın.';
          }
        });
      } else if (ok) {
        if (statusEl) statusEl.textContent = '✓ Bağlantı panoya kopyalandı.';
        if (copyBtn) copyBtn.textContent = '✓ Kopyalandı';
      } else if (statusEl) {
        statusEl.textContent = 'Otomatik kopyalanamadı; yukarıdaki bağlantıyı Ctrl+C ile kopyalayın.';
      }
    };

    copyBtn?.addEventListener('click', copyUrl);
    overlay.querySelector('#btn-close-share-modal')?.addEventListener('click', () => this.closeAllModals());
    overlay.querySelector('#btn-close-share-footer')?.addEventListener('click', () => this.closeAllModals());
    overlay.addEventListener('click', (e) => {
      if (e.target === overlay) this.closeAllModals();
    });
  }

  private exportProject(): void {
    const jsonStr = this.workspace.exportProjectJson();
    const project = this.workspace.getProject();
    const safeName = project.name.toLowerCase().replace(/[^a-z0-9_-]/g, '_') || 'project';
    const blob = new Blob([jsonStr], { type: 'application/json' });
    const url = URL.createObjectURL(blob);

    const a = document.createElement('a');
    a.href = url;
    a.download = `${safeName}.8086.json`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);

    this.callbacks.onExportProject?.();
  }

  private triggerImportFile(): void {
    this.fileInputEl.value = '';
    this.fileInputEl.click();
  }

  private handleFileSelected(e: Event): void {
    const files = (e.target as HTMLInputElement).files;
    if (!files || files.length === 0) return;
    const file = files[0];

    const reader = new FileReader();
    reader.onload = (event) => {
      const content = event.target?.result as string;
      if (content) {
        const ok = this.workspace.importProjectJson(content);
        if (ok) {
          this.closeAllModals();
          this.render();
          this.callbacks.onImportProject?.(content);
        } else {
          void alertDialog('Seçilen dosya geçerli bir AssemblySim projesi değil. JSON biçimi doğrulanamadı.', { title: 'Proje içe aktarılamadı' });
        }
      }
    };
    reader.readAsText(file);
  }

  private closeAllModals(): void {
    document.querySelectorAll('.topbar-modal-overlay').forEach(el => el.remove());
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
