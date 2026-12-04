import { Assembler } from '../assembler/assembler.js';
import { CPU, CpuStepInfo } from '../cpu/cpu.js';
import {
  DEFAULT_COMPILER_SETTINGS,
  SYNTAX_SPECS,
  getCpuSpec,
  getDefaultSyntaxForCpu,
  isSyntaxSupportedForCpu,
  type AsmSyntax,
  type CompilerSettings,
  type CpuArch,
  type MemoryMode,
  type SimLevel,
} from '../cpu/isaSpec.js';
import { TooltipManager } from './tooltip.js';
import { WorkspaceManager } from '../workspace/workspaceManager.js';
import { decodeShareHash, extractShareToken } from '../workspace/shareCodec.js';
import { extractShortShareId, fetchShortShare } from '../workspace/shortLinkClient.js';
import { WorkspaceFile, IdeLayoutPreset } from '../workspace/types.js';
import { alertDialog, confirmDialog } from './dialog.js';
import { WorkspaceSidebar } from './sidebar.js';
import { Editor } from './editor.js';
import { RegisterPanel, NumberFormat } from './registerPanel.js';
import { MemoryView } from './memoryView.js';
import { ConsoleView } from './console.js';
import { InstructionDoc, type ManualSection } from './instructionDoc.js';
import { TopBar } from './topbar.js';
import { BottomBar, type HardwareToolsState } from './bottombar.js';
import { BaseWidget } from './widget.js';
import { WidgetManager } from './widgetManager.js';
import { IdeSplitters, FILL_LAYOUT_PRESETS } from './ideSplitters.js';
import { icon } from './icons.js';
import { initTheme } from './theme.js';
import { GraphicsWindow } from './graphicsWindow.js';
import { keyEventFromBrowser } from '../cpu/keyboard.js';
import { showWelcome, shouldShowWelcome } from './welcome.js';
import { startTour } from './tour.js';
import { FocusHint, isMeaningfulFocus, isTypingKey } from './focusHint.js';

export const SPEED_LEVEL_TWO_SEC = 0;
export const SPEED_LEVEL_ONE_SEC = 10;
export const SPEED_LEVEL_CPU_MAX = 80;
export const SPEED_LEVEL_HOST_MAX = 100;
/** Açılıştaki hız: bilgisayarın verebileceği en yüksek hız (Maks). */
export const SPEED_LEVEL_DEFAULT = SPEED_LEVEL_HOST_MAX;

export interface SpeedExecutionConfig {
  level: number;
  hz: number | null;
  delayMs: number;
  batchSize: number;
  isHostMax: boolean;
}

export function getSpeedExecutionConfig(level: number, arch: CpuArch = '8086'): SpeedExecutionConfig {
  const clamped = Math.max(0, Math.min(SPEED_LEVEL_HOST_MAX, Number.isFinite(level) ? level : SPEED_LEVEL_DEFAULT));
  if (clamped >= SPEED_LEVEL_HOST_MAX) {
    return {
      level: SPEED_LEVEL_HOST_MAX,
      hz: null,
      delayMs: 0,
      batchSize: Number.MAX_SAFE_INTEGER,
      isHostMax: true,
    };
  }

  const cpuMaxHz = getCpuSpec(arch).maxClockHz;
  let hz: number;
  if (clamped <= SPEED_LEVEL_ONE_SEC) {
    // 0 -> 0.5 Hz (2 sn/adım), 10 -> 1 Hz (1 sn/adım)
    hz = 0.5 * Math.pow(2, clamped / SPEED_LEVEL_ONE_SEC);
  } else if (clamped <= SPEED_LEVEL_CPU_MAX) {
    // 10..80 -> 1 Hz .. cpuMaxHz (logaritmik)
    hz = Math.pow(cpuMaxHz, (clamped - SPEED_LEVEL_ONE_SEC) / (SPEED_LEVEL_CPU_MAX - SPEED_LEVEL_ONE_SEC));
  } else {
    // 80..99 -> cpuMaxHz .. cpuMaxHz * 10 (ara turbo değerler)
    hz = cpuMaxHz * Math.pow(10, (clamped - SPEED_LEVEL_CPU_MAX) / (SPEED_LEVEL_HOST_MAX - SPEED_LEVEL_CPU_MAX));
  }

  if (hz <= 20) {
    return {
      level: clamped,
      hz,
      delayMs: Math.max(50, Math.round(1000 / hz)),
      batchSize: 1,
      isHostMax: false,
    };
  }

  const delayMs = 10;
  return {
    level: clamped,
    hz,
    delayMs,
    batchSize: Math.max(1, Math.round(hz * (delayMs / 1000))),
    isHostMax: false,
  };
}

export function formatSpeedLabel(level: number, arch: CpuArch = '8086'): string {
  const cfg = getSpeedExecutionConfig(level, arch);
  if (cfg.isHostMax || cfg.hz === null) return 'PC Maks';
  const hz = cfg.hz;
  if (hz < 0.98) {
    const sec = 1 / hz;
    const secStr = sec.toFixed(1).replace(/\.0$/, '');
    return `${secStr} sn/adım`;
  }
  if (hz < 1.05) return '1 sn/adım';
  if (hz < 1000) {
    const str = hz < 10 ? hz.toFixed(1).replace(/\.0$/, '') : String(Math.round(hz));
    return `${str} Hz`;
  }
  if (hz < 1_000_000) {
    const khz = hz / 1000;
    return `${khz.toFixed(khz < 10 ? 1 : 0).replace(/\.0$/, '')} kHz`;
  }
  if (hz < 1_000_000_000) {
    const mhz = hz / 1_000_000;
    return `${mhz.toFixed(mhz < 10 ? 1 : 0).replace(/\.0$/, '')} MHz`;
  }
  const ghz = hz / 1_000_000_000;
  return `${ghz.toFixed(1).replace(/\.0$/, '')} GHz`;
}

interface AddressSourceInfo {
  fileId: string;
  line: number;
}

type AppView = 'ide' | 'manual';

export class App {
  private cpu: CPU;
  private workspace: WorkspaceManager;
  private sidebar!: WorkspaceSidebar;
  private editor!: Editor;
  private registerPanel!: RegisterPanel;
  private memoryView!: MemoryView;
  private consoleView!: ConsoleView;
  private instructionDoc!: InstructionDoc;
  private topbar!: TopBar;
  private bottombar!: BottomBar;
  private widgetManager!: WidgetManager;
  private ideSplitters?: IdeSplitters;
  private graphicsWindow?: GraphicsWindow;
  private hardwareTools: HardwareToolsState = {
    showFpuPanel: false,
    fpuCoprocessor: false,
    showSimdPanel: false,
  };

  // Computer Execution State
  private isCompiled: boolean = false;
  private compiledFileId: string | null = null;
  private addrToSourceMap: Map<number, AddressSourceInfo> = new Map();
  private isRunning: boolean = false;
  private runTimer: number | null = null;
  private speedLevel: number = SPEED_LEVEL_DEFAULT;
  private isDirty: boolean = false;
  /** Ana alanda hangi görünümün açık olduğu (IDE, kılavuz, bilgi haritası, dersler, testler). */
  private activeView: AppView = 'ide';
  private get isManualOpen(): boolean { return this.activeView === 'manual'; }
  private hasScrolledToCrtThisRun: boolean = false;

  // IDE Layout & CRT Tab State
  private isCrtTabOpen: boolean = false;
  private activeEditorTabType: 'file' | 'crt' = 'file';
  private isConsoleVisible: boolean = true;
  private isSidebarVisible: boolean = true;

  // UI Element References
  private appMainContent!: HTMLElement;
  private mainIdeLayout!: HTMLElement;
  private sidebarMountEl!: HTMLElement;
  private editorContainerEl!: HTMLElement;
  private editorCrtMountEl!: HTMLElement;
  private consoleContainerEl!: HTMLElement;
  private manualViewMount!: HTMLElement;
  private tabsBarEl!: HTMLElement;
  private btnCompile!: HTMLButtonElement;
  private btnRun!: HTMLButtonElement;
  private btnNext!: HTMLButtonElement;
  private btnStop!: HTMLButtonElement;
  private btnReset!: HTMLButtonElement;
  private btnStepBack!: HTMLButtonElement;

  constructor() {
    initTheme();
    this.workspace = new WorkspaceManager({
      onProjectChange: () => {
        this.renderTabs();
        this.sidebar?.render();
        this.topbar?.render();
      },
      onActiveFileChange: (file) => {
        this.loadFileToEditor(file);
      }
    });

    const initialProj = this.workspace.getProject();
    const initialArch: CpuArch = initialProj.cpuArch || '8086';
    const initialMode: MemoryMode = initialProj.memoryMode || 'pc';
    const initialLayout: IdeLayoutPreset = initialProj.ideLayout || 'standard';

    this.cpu = new CPU(initialArch, initialMode);

    TooltipManager.init();
    this.initLayout(initialLayout);
    this.initModules();
    this.bindEvents();

    // Wire VRAM writes
    this.cpu.mem.onVramWrite = (phys: number, val: number) => {
      this.consoleView.recordVramChange(phys, val);
      this.consoleView.updateVram(this.cpu.mem.data);
      if (this.isRunning) {
        this.triggerCrtAutoScrollIfNeeded();
      }
    };

    // Rehydrate CPU / Memory / Layout / CRT Tab state
    this.applyInitialHardwareState(initialArch, initialMode);
    this.applyIdeLayout(initialLayout, { fromInit: true });
    if (initialProj.isCrtTabOpen) {
      this.openCrtInTab(true);
    }

    const activeFile = this.workspace.getActiveFile();
    this.loadFileToEditor(activeFile, { keepCrtTabFocus: Boolean(initialProj.isCrtTabOpen) });
    this.updateCpuViews();

    window.addEventListener?.('hashchange', () => {
      void this.handleIncomingShareHash();
    });
    void this.handleIncomingShareHash();

    // Tanıtım penceresi: "Bir daha gösterme" denmediyse açılışta göster.
    // Paylaşım bağlantısıyla gelindiyse projeyi açma onayıyla çakışmasın.
    if (typeof document !== 'undefined' && shouldShowWelcome() && !window.location?.hash) {
      this.openWelcome();
    }
  }

  private applyInitialHardwareState(arch: CpuArch, _mode: MemoryMode): void {
    const proj = this.workspace.getProject();
    const memViewLevel: SimLevel = proj.memoryViewLevel ?? 0;

    this.cpu.setArch(arch);
    this.cpu.setMemoryMode('pc');
    const spec = getCpuSpec(arch);

    if (spec.wordBits === 16) {
      this.cpu.regs.ip = 0x7C00;
      this.cpu.regs.sp = 0x7C00;
      this.cpu.flags.if = true;
      this.memoryView.restoreViewState(0x00500);
    } else {
      this.memoryView.restoreViewState(spec.defaultOrigin);
    }

    this.editor.setArch(arch);
    this.registerPanel.setArch(arch);
    this.memoryView.setArch(arch);
    this.memoryView.setViewLevel(memViewLevel);
  }

  private initLayout(initialLayout: IdeLayoutPreset = 'standard'): void {
    const appEl = document.getElementById('app');
    if (!appEl) throw new Error('#app element not found');

    appEl.innerHTML = `
      <div class="app-window-wrapper">
        <!-- VS Code Tarzı Üst Çubuk (Title & Menubar) -->
        <div id="topbar-mount"></div>

        <div class="app-layout-root">
        <!-- Sol Kenar Çubuğu (Workspace / Proje Gezgini) -->
        <div id="sidebar-mount"></div>

        <!-- Ana Çalışma Alanı -->
        <div class="app-main-content">
          <!-- IDE Düzeni -->
          <main class="main-layout${FILL_LAYOUT_PRESETS.has(initialLayout) ? ' ide-fill' : ''}" id="main-ide-layout" data-ide-layout="${initialLayout}">
            <!-- Sol Bölüm: Editör ve Konsol -->
            <section class="editor-section">
              <div class="editor-pane-core">
                <!-- Editör Üst Barı -->
                <div class="editor-header-bar">
                  <div class="editor-header-left"></div>

                  <div class="editor-toolbar-right" role="toolbar" aria-label="Çalıştırma denetimleri">
                    <!-- Birincil: Derle / Çalıştır (çalışırken Duraklat'a dönüşür) -->
                    <div class="action-buttons-group">
                      <button id="btn-compile" class="btn-compile" title="Projeyi derle ve belleğe yükle">
                        ${icon('build')}<span class="btn-label">Derle</span>
                        <span class="compile-dirty-dot" style="display: none;" title="Derlenmemiş değişiklikler var"></span>
                      </button>
                      <button id="btn-run" class="btn-ctrl btn-run" title="Çalıştır (F5)" aria-label="Çalıştır">${icon('play')}<span class="btn-label">Çalıştır</span></button>
                      <button id="btn-stop" class="btn-ctrl btn-run" disabled title="Duraklat (Esc)" aria-label="Duraklat">${icon('pause')}<span class="btn-label">Duraklat</span></button>
                    </div>

                    <!-- Adım denetimleri (yalnız ikon) -->
                    <div class="step-buttons-group">
                      <button id="btn-step-back" class="btn-ctrl btn-icon btn-step-back" title="Geri adım" aria-label="Geri adım" disabled>${icon('step-back')}</button>
                      <button id="btn-next" class="btn-ctrl btn-icon" title="Bir adım ilerle (F10)" aria-label="Bir adım ilerle">${icon('step-over')}</button>
                      <button id="btn-reset" class="btn-ctrl btn-icon" title="İşlemciyi ve belleği sıfırla" aria-label="Sıfırla">${icon('reset')}</button>
                    </div>

                    <div class="toolbar-spacer"></div>

                    <!-- Çalışma Hızı (Level / Slider) -->
                    <div class="speed-level-group" role="group" aria-label="Çalışma hızı">
                      <span class="switch-group-icon" title="Çalışma hızı seviyesi">${icon('gauge', { size: 14 })}</span>
                      <button type="button" class="btn-speed-preset" data-speed-level="${SPEED_LEVEL_TWO_SEC}" title="2 saniyede 1 adım (0.5 Hz)">2sn</button>
                      <button type="button" class="btn-speed-preset" data-speed-level="${SPEED_LEVEL_ONE_SEC}" title="1 saniyede 1 adım (1 Hz)">1sn</button>
                      <input type="range" id="speed-slider" class="speed-slider" min="0" max="${SPEED_LEVEL_HOST_MAX}" step="1" value="${this.speedLevel}" aria-label="Çalışma hızı seviyesi" />
                      <button type="button" class="btn-speed-preset" id="btn-speed-cpu-max" data-speed-level="${SPEED_LEVEL_CPU_MAX}" title="Seçili işlemcinin azami hızı">10 MHz</button>
                      <button type="button" class="btn-speed-preset" data-speed-level="${SPEED_LEVEL_HOST_MAX}" title="Bilgisayarın verebileceği maksimum hız">Maks</button>
                      <span class="speed-readout" id="speed-readout" title="Anlık çalışma hızı"></span>
                    </div>

                    <!-- Sayı Biçimi (HEX / DEC / BIN) -->
                    <div class="format-switch-group" role="group" aria-label="Sayı biçimi" title="Yazmaç ve bellek sayı biçimi">
                      <button class="btn-fmt active" data-fmt="hex" title="Onaltılık">HEX</button>
                      <button class="btn-fmt" data-fmt="dec" title="Onluk">DEC</button>
                      <button class="btn-fmt" data-fmt="bin" title="İkilik">BIN</button>
                    </div>
                  </div>
                </div>

                <!-- Çoklu Dosya & CRT Sekmeleri (Tabs Bar) -->
                <div class="editor-tabs-bar" id="editor-tabs-bar"></div>

                <!-- Kod Editörü Alanı -->
                <div id="editor-container"></div>

                <!-- Sekmeli CRT Monitör Canlı DOM Yuvası -->
                <div id="editor-crt-tab-mount" class="editor-crt-tab-mount" style="display: none;"></div>
              </div>
            </section>

            <!-- Sağ Bölüm: Registerlar & RAM -->
            <section class="cpu-section">
              <div id="registers-container"></div>
              <div id="memory-container"></div>
            </section>

            <!-- Alt Panel (VS Code tarzı): Terminal (80x25 metin) & Günlük -->
            <section class="panel-section">
              <div id="console-container" class="console-section-wrapper"></div>
            </section>
          </main>

          <!-- Komut Manueli Görünümü -->
          <div id="manual-view-mount" class="reference-doc-mount" style="display: none; width: 100%;"></div>

      </div>
        </div>

        <!-- VS Code Tarzı İnce Alt Kontrol & Durum Çubuğu -->
        <div id="bottombar-mount"></div>
      </div>
    `;

    // Cache elements
    this.appMainContent = document.querySelector('.app-main-content') as HTMLElement;
    this.mainIdeLayout = document.getElementById('main-ide-layout')!;
    this.sidebarMountEl = document.getElementById('sidebar-mount')!;
    this.editorContainerEl = document.getElementById('editor-container')!;
    this.editorCrtMountEl = document.getElementById('editor-crt-tab-mount')!;
    this.consoleContainerEl = document.getElementById('console-container')!;
    this.manualViewMount = document.getElementById('manual-view-mount')!;
    this.tabsBarEl = document.getElementById('editor-tabs-bar')!;
    this.btnCompile = document.getElementById('btn-compile') as HTMLButtonElement;
    this.btnRun = document.getElementById('btn-run') as HTMLButtonElement;
    this.btnNext = document.getElementById('btn-next') as HTMLButtonElement;
    this.btnStop = document.getElementById('btn-stop') as HTMLButtonElement;
    this.btnReset = document.getElementById('btn-reset') as HTMLButtonElement;
    this.btnStepBack = document.getElementById('btn-step-back') as HTMLButtonElement;
  }

  private initModules(): void {
    const registersContainer = document.getElementById('registers-container')!;
    const memoryContainer = document.getElementById('memory-container')!;
    const proj = this.workspace.getProject();

    // 0. TopBar (VS Code Menubar + View + CPU & Basic Mode)
    const topbarMount = document.getElementById('topbar-mount')!;
    this.topbar = new TopBar(topbarMount, this.workspace, {
      onNewProject: () => {
        this.rehydrateFromCurrentProject();
        this.consoleView.log(`🚀 Yeni proje oluşturuldu: [${this.workspace.getProject().name}]`, 'info');
      },
      onOpenProject: () => {
        this.rehydrateFromCurrentProject();
        this.consoleView.log(`📂 Proje açıldı: [${this.workspace.getProject().name}]`, 'info');
      },
      onBeforeShare: () => {
        this.flushCurrentEditorState();
      },
      onShareProject: (_url, copied) => {
        if (copied) {
          this.consoleView.log(`🔗 Paylaşım bağlantısı panoya kopyalandı: [${this.workspace.getProject().name}]`, 'info');
        }
      },
      onExportProject: () => {
        this.consoleView.log(`💾 Proje dışa aktarıldı: [${this.workspace.getProject().name}.8086.json]`, 'info');
      },
      onImportProject: () => {
        this.rehydrateFromCurrentProject();
        this.consoleView.log(`📥 Proje içe aktarıldı: [${this.workspace.getProject().name}]`, 'info');
      },
      onRenameProject: (newName) => {
        this.sidebar.render();
        this.consoleView.log(`✏️ Proje adı güncellendi: [${newName}]`, 'info');
      },
      onOpenManual: () => this.showManual(),
      onShowWelcome: () => this.openWelcome(),
      isManualOpen: () => this.isManualOpen,
      onToggleCrtTab: () => this.toggleCrtTab(),
      onToggleConsolePanel: () => this.toggleConsolePanel(),
      onToggleSidebar: () => this.toggleSidebarPanel(),
      onMemoryModeChange: (mode) => this.handleMemoryModeChange(mode),
      onCpuArchChange: (arch) => this.handleCpuArchChange(arch),
      onIdeLayoutChange: (layout) => this.applyIdeLayout(layout),
      isCrtTabOpen: () => this.isCrtTabOpen,
      isConsolePanelVisible: () => this.isConsoleVisible,
      isSidebarVisible: () => this.isSidebarVisible,
    });

    // 0b. BottomBar
    const bottombarMount = document.getElementById('bottombar-mount')!;
    const savedTools = this.loadHardwareTools();
    this.hardwareTools = savedTools;
    this.cpu.setFpuCoprocessor(savedTools.fpuCoprocessor);
    this.bottombar = new BottomBar(bottombarMount, this.workspace, {
      onCpuArchChange: (arch) => this.handleCpuArchChange(arch),
      onSyntaxChange: (syntax) => this.handleSyntaxChange(syntax),
      onToolsChange: (tools) => this.handleHardwareToolsChange(tools),
    });
    this.bottombar.setToolsState(savedTools);

    // 1. Sidebar (Workspace Explorer)
    this.sidebar = new WorkspaceSidebar(this.sidebarMountEl, this.workspace, {
      onFileSelect: (file) => {
        this.showEditor();
        this.activateFileTab(file.id);
      },
      onNewFile: () => {
        this.showEditor();
        this.flushCurrentEditorState();
        const newFile = this.workspace.createFile();
        this.activateFileTab(newFile.id);
      },
      onSetEntryFile: () => {
        this.setDirty(true);
      },
      onDeleteFile: () => {
        const active = this.workspace.getActiveFile();
        this.loadFileToEditor(active);
      },
      onOpenManual: (section) => this.showManual(section),
      getActiveFileId: () => this.workspace.getActiveFile()?.id,
      isManualOpen: () => this.isManualOpen,
      getManualSection: () => this.instructionDoc?.getSection() ?? 'instructions',
    });

    // 2. Editor
    this.editor = new Editor({
      container: this.editorContainerEl,
      initialCode: '',
      cpuArch: proj.cpuArch || '8086',
      validator: (code: string) => {
        const arch = this.cpu.getArch();
        const curProj = this.workspace.getProject();
        const syntax: AsmSyntax = curProj.asmSyntax && isSyntaxSupportedForCpu(curProj.asmSyntax, arch)
          ? curProj.asmSyntax
          : getDefaultSyntaxForCpu(arch);
        const compiler: CompilerSettings = DEFAULT_COMPILER_SETTINGS;
        const res = Assembler.assemble(code, {
          cpu: arch,
          syntax,
          strictSyntax: compiler.strictSyntax,
          caseSensitiveLabels: compiler.caseSensitiveLabels,
          defaultOrigin: 0x0000,
          fpuCoprocessor: this.hardwareTools.fpuCoprocessor,
        });
        this.bottombar?.setSyntaxWarning(res.detectedOtherSyntax ?? null);
        return res.errors;
      },
      validationDebounceMs: 120,
      delegateErrorsToConsole: true,
      onDiagnosticsChange: (errors) => {
        const active = this.workspace.getActiveFile();
        this.consoleView?.setLiveDiagnostics(errors, active?.name);
        this.updateControlButtonsState();
      },
      onSave: () => {
        this.flushCurrentEditorState();
        this.setDirty(false);
        const active = this.workspace.getActiveFile();
        this.consoleView.log(`💾 [${active?.name || 'Belge'}] Değişiklikler kaydedildi.`, 'info');
      },
      onCodeChange: (code) => {
        const activeFile = this.workspace.getActiveFile();
        if (activeFile) {
          this.workspace.updateFileCode(
            activeFile.id,
            code,
            this.editor.getScroll(),
            this.editor.getCursor()
          );
          this.setDirty(true);
        }
      }
    });

    // 3. Console & VRAM View
    this.consoleView = new ConsoleView(this.consoleContainerEl, {
      memory: this.cpu.mem,
      onInput: (input) => {
        this.cpu.feedInput(input);
        this.consoleView.setWaitingForInput(false);
        if (!this.isRunning && !this.cpu.halted) {
          this.handleRun();
        }
      },
      onVideoModeChange: (mode) => {
        if (this.cpu.getMemoryMode() === 'pc') {
          this.cpu.mem.writeByte(0, 0x0449, mode, false);
        }
      },
      onSelectDiagnosticLine: (line) => {
        if (this.activeEditorTabType === 'crt') {
          this.switchEditorPaneToCode();
        }
        this.editor?.focusLine(line);
      },
      onSelectSourceLine: (line, fileId) => this.goToSourceLine(line, fileId),
      onRequestFocusCrtTab: () => {
        if (this.isCrtTabOpen) {
          this.focusCrtTab();
        }
      },
      onDisplayModeChange: (mode) => this.handleDisplayModeChange(mode),
      onRequestGraphicsWindow: () => this.showGraphicsWindow(),
      onScreenKey: (e, release) => this.handleScreenKey(e, release),
    });

    // 4. Register Panel
    this.registerPanel = new RegisterPanel(registersContainer, proj.cpuArch || '8086');
    this.registerPanel.setExtrasVisibility({
      showFpu: savedTools.showFpuPanel,
      showSimd: savedTools.showSimdPanel,
    });

    // 5. Memory View
    this.memoryView = new MemoryView(memoryContainer);
    this.memoryView.setArch(proj.cpuArch || '8086');

    // 6. Instruction Doc (Komut Manueli)
    const manualProj = this.workspace.getProject();
    this.instructionDoc = new InstructionDoc(this.manualViewMount, {
      onReturnToEditor: () => this.showEditor(),
      onSectionChange: () => this.sidebar?.render(),
      onInsertCodeToEditor: (name, code, syntax, requires16Bit) => {
        this.flushCurrentEditorState();
        // Tam örnek programlar 16-bit gerçek mod içindir
        if (requires16Bit && getCpuSpec(this.workspace.getProject().cpuArch || '8086').wordBits !== 16) {
          this.handleCpuArchChange('8086');
        }
        const file = this.workspace.createFile(name, code);
        this.showEditor();
        this.activateFileTab(file.id);
        // Örnek başka sözdizimindeyse projeyi ona geçir (katı sözdizimi denetimi hata vermesin)
        const proj = this.workspace.getProject();
        if (syntax && proj.asmSyntax !== syntax) {
          if (isSyntaxSupportedForCpu(syntax, proj.cpuArch || '8086')) {
            this.handleSyntaxChange(syntax);
          } else {
            this.consoleView.log(`⚠️ ${SYNTAX_SPECS[syntax].shortLabel} sözdizimi ${getCpuSpec(proj.cpuArch || '8086').label} işlemcide desteklenmiyor; örneği derlemek için alt çubuktan işlemciyi değiştirin.`, 'warn');
          }
        }
      }
    }, {
      initialCpu: manualProj.cpuArch || '8086',
      initialSyntax: manualProj.asmSyntax || getDefaultSyntaxForCpu(manualProj.cpuArch || '8086'),
    });

    this.renderTabs();
    this.initWidgets();
  }

  private initWidgets(): void {
    const editorSection = document.querySelector('.editor-section') as HTMLElement | null;
    const cpuSection = document.querySelector('.cpu-section') as HTMLElement | null;
    const panelSection = (document.querySelector('.panel-section') as HTMLElement | null) ?? editorSection;
    const editorPaneCore = document.querySelector('.editor-pane-core') as HTMLElement | null;
    const registersContainer = document.getElementById('registers-container');
    const memoryContainer = document.getElementById('memory-container');
    if (!editorSection || !cpuSection || !editorPaneCore || !registersContainer || !memoryContainer) {
      return;
    }

    const proj = this.workspace.getProject();
    this.widgetManager = new WidgetManager((state) => {
      const cur = this.workspace.getProject();
      cur.widgetLayout = state;
      this.workspace.saveToStorage();
      this.ideSplitters?.refresh();
    });

    const wrapElement = (
      parent: HTMLElement,
      target: HTMLElement,
      options: ConstructorParameters<typeof BaseWidget>[1]
    ): BaseWidget => {
      const widget = new BaseWidget(parent, options);
      parent.insertBefore(widget.getRootElement(), target);
      widget.getBodyElement().appendChild(target);
      this.widgetManager.register(widget);
      return widget;
    };

    wrapElement(editorSection, editorPaneCore, {
      id: 'editor',
      title: 'Kod Editörü',
      icon: '📝',
      defaultMode: this.isCrtTabOpen ? 'crt-tab' : 'code',
      modes: [
        { id: 'code', label: 'Kod Editörü', description: 'Aktif Assembly dosyasını düzenle' },
        { id: 'crt-tab', label: 'CRT Sekmesi', description: 'CRT monitörü editör sekmesinde aç' },
      ],
      onModeChange: (modeId) => {
        if (modeId === 'crt-tab') this.openCrtInTab(true);
        else this.switchEditorPaneToCode();
      },
    });

    wrapElement(panelSection!, this.consoleContainerEl, {
      id: 'console',
      title: 'Terminal',
      icon: '🖥️',
      defaultMode: this.isCrtTabOpen ? 'tab' : 'module',
      modes: [
        { id: 'module', label: 'Ayrı Modül', description: 'Monitörü ayrı panel olarak göster' },
        { id: 'tab', label: 'Editör Sekmesi', description: 'Monitörü editörde sekme olarak aç' },
      ],
      onModeChange: (modeId) => {
        if (modeId === 'tab') {
          this.openCrtInTab(true);
        } else {
          this.closeCrtTab(true);
        }
      },
    });

    wrapElement(cpuSection, registersContainer, {
      id: 'registers',
      title: 'Yazmaçlar & Bayraklar',
      icon: '🎛️',
      defaultMode: 'hex',
      modes: [
        { id: 'hex', label: 'HEX', description: 'Onaltılık sayı biçimi' },
        { id: 'dec', label: 'DEC', description: 'Onluk sayı biçimi' },
        { id: 'bin', label: 'BIN', description: 'İkilik sayı biçimi' },
      ],
      onModeChange: (modeId) => {
        this.registerPanel.setFormat(modeId as NumberFormat);
        this.updateCpuViews();
      },
    });

    wrapElement(cpuSection, memoryContainer, {
      id: 'memory',
      title: 'Bellek (RAM)',
      icon: '🧠',
      defaultMode: String(proj.memoryViewLevel ?? 0),
      modes: [
        { id: '0', label: 'Level 0 (Yalın)', description: 'ASCII sütunu gizli, sade byte görünümü' },
        { id: '1', label: 'Level 1 (ASCII)', description: 'Kenarda ASCII sütunu + temel RAM atlama' },
        { id: '2', label: 'Level 2 (Bölümlemeli)', description: 'ASCII + IVT/BDA/VRAM/ROM bölümleme haritası' },
      ],
      onModeChange: (modeId) => {
        const lvl = Number(modeId) as SimLevel;
        const cur = this.workspace.getProject();
        cur.memoryViewLevel = lvl;
        this.workspace.saveToStorage();
        this.memoryView.setViewLevel(lvl);
      },
    });

    if (proj.widgetLayout) {
      this.widgetManager.applyState(proj.widgetLayout);
    }

    this.ideSplitters = new IdeSplitters(this.mainIdeLayout);
  }

  private async handleIncomingShareHash(): Promise<void> {
    if (typeof window === 'undefined' || !window.location?.hash) return;
    const rawHash = window.location.hash;
    const shortId = extractShortShareId(rawHash);
    if (!shortId && !extractShareToken(rawHash)) return;

    // Clean the URL hash so refreshes do not re-trigger the import prompt
    if (typeof window.history?.replaceState === 'function') {
      window.history.replaceState(null, '', window.location.pathname + window.location.search);
    }

    const payload = shortId ? await fetchShortShare(shortId) : await decodeShareHash(rawHash);
    if (!payload) {
      const message = shortId
        ? 'Paylaşılan proje bulunamadı ya da sunucuya ulaşılamadı.'
        : 'Paylaşım bağlantısı geçersiz veya bozuk.';
      await alertDialog(message, { title: 'Proje açılamadı' });
      return;
    }

    const confirmed = await confirmDialog(
      `"${payload.n}" adlı paylaşılan proje (${payload.f.length} dosya) projelerinize yeni bir proje olarak eklensin mi?`,
      { title: 'Paylaşılan proje', confirmLabel: 'İçe Aktar', cancelLabel: 'Vazgeç' }
    );
    if (!confirmed) return;

    const ok = this.workspace.importSharedProject(payload);
    if (ok) {
      this.rehydrateFromCurrentProject();
      this.consoleView.log(`🔗 Paylaşılan proje içe aktarıldı: [${this.workspace.getProject().name}]`, 'info');
    } else {
      await alertDialog('Paylaşılan proje içe aktarılamadı.', { title: 'Hata' });
    }
  }

  private rehydrateFromCurrentProject(): void {
    this.handleStop();
    const proj = this.workspace.getProject();
    const arch: CpuArch = proj.cpuArch || '8086';
    const mode: MemoryMode = proj.memoryMode || 'pc';
    const layout: IdeLayoutPreset = proj.ideLayout || 'standard';

    this.applyInitialHardwareState(arch, mode);
    this.applyIdeLayout(layout, { fromInit: true });
    if (proj.isCrtTabOpen) {
      this.openCrtInTab(true);
    } else {
      this.closeCrtTab(false);
    }

    this.resetExecutionAndCpu();
    this.sidebar.render();
    this.renderTabs();
    this.bottombar?.render();
    this.showEditor();
  }

  // =========================================================================
  // CRT TAB, IDE LAYOUT, CPU ARCH & MEMORY MODE CONTROLLERS
  // =========================================================================

  openCrtInTab(activate: boolean = true): void {
    this.showEditor();
    // Grafik penceresi açıksa ekranı sekmeye geri al
    this.hideGraphicsWindow();
    this.isCrtTabOpen = true;
    const proj = this.workspace.getProject();
    proj.isCrtTabOpen = true;
    this.workspace.saveToStorage();

    this.consoleView.mountCrtToExternalTab(this.editorCrtMountEl);

    if (activate) {
      this.activeEditorTabType = 'crt';
      this.editorContainerEl.style.display = 'none';
      this.editorCrtMountEl.style.display = 'flex';
    }

    this.renderTabs();
    this.topbar?.render();
  }

  focusCrtTab(): void {
    if (!this.isCrtTabOpen) {
      this.openCrtInTab(true);
      return;
    }
    this.activeEditorTabType = 'crt';
    this.editorContainerEl.style.display = 'none';
    this.editorCrtMountEl.style.display = 'flex';
    this.consoleView.updateVram(this.cpu.mem.data);
    this.renderTabs();
  }

  private switchEditorPaneToCode(): void {
    this.activeEditorTabType = 'file';
    this.editorCrtMountEl.style.display = 'none';
    this.editorContainerEl.style.display = '';
    this.renderTabs();
  }

  closeCrtTab(revertTabbedLayout: boolean = true): void {
    this.isCrtTabOpen = false;
    this.activeEditorTabType = 'file';

    this.consoleView?.unmountCrtFromExternalTab();
    this.editorCrtMountEl.style.display = 'none';
    this.editorContainerEl.style.display = '';

    const proj = this.workspace.getProject();
    proj.isCrtTabOpen = false;
    if (revertTabbedLayout && proj.ideLayout === 'tabbed-crt') {
      proj.ideLayout = 'standard';
      this.setLayoutPresetAttr('standard');
      this.setConsolePanelVisible(true);
    }
    this.workspace.saveToStorage();

    this.renderTabs();
    this.topbar?.render();
  }

  toggleCrtTab(): void {
    if (this.isCrtTabOpen) {
      this.closeCrtTab(true);
    } else {
      this.openCrtInTab(true);
    }
  }

  /** CRT ekranı odaktayken klavye: gerçek scancode ile IRQ1 / INT 09h → INT 16h / INT 21h. */
  private handleScreenKey(e: KeyboardEvent, release: boolean): boolean {
    const ev = keyEventFromBrowser(e.code, e.key, release, e.ctrlKey);
    if (!ev) return false;
    this.cpu.keyEvent(ev);
    if (!release && this.consoleView.isWaitingForInput()) {
      this.consoleView.setWaitingForInput(false);
      if (!this.isRunning && !this.cpu.halted) {
        this.handleRun();
      }
    }
    return true;
  }

  /** Program metin ↔ grafik modu arasında geçtiğinde: grafik penceresini aç/kapat. */
  private handleDisplayModeChange(mode: number): void {
    if (mode === 0x13) {
      // CRT editör sekmesinde açıksa çizim zaten orada görünür
      if (!this.isCrtTabOpen) this.showGraphicsWindow();
    } else {
      this.hideGraphicsWindow();
    }
  }

  private showGraphicsWindow(): void {
    const screen = this.consoleView?.getScreenElement();
    if (!screen || typeof document === 'undefined' || !document.body || typeof document.body.appendChild !== 'function') return;
    if (this.isCrtTabOpen) {
      this.focusCrtTab();
      return;
    }
    if (!this.graphicsWindow) {
      this.graphicsWindow = new GraphicsWindow({
        onClose: () => {
          this.consoleView?.restoreScreenElement();
          // Kullanıcı grafik penceresini × ile kapattı: çalışan programı durdur (Duraklat gibi)
          if (this.isRunning) {
            this.handleStop();
            this.consoleView?.log('⏹ Grafik penceresi kapatıldı — program durduruldu.', 'info');
          }
        },
      });
    }
    this.graphicsWindow.show(screen);
  }

  private hideGraphicsWindow(): void {
    if (this.graphicsWindow?.isOpen()) {
      this.graphicsWindow.close();
      this.consoleView?.restoreScreenElement();
    }
  }

  private setConsolePanelVisible(visible: boolean): void {
    this.isConsoleVisible = visible;
    this.consoleContainerEl.style.display = visible ? '' : 'none';
    this.mainIdeLayout.classList.toggle('console-hidden', !visible);
    this.ideSplitters?.refresh();
  }

  /** Düzen ön ayarını DOM'a yazar; ekranı dolduran düzenlerde `ide-fill` sınıfını açar. */
  private setLayoutPresetAttr(preset: IdeLayoutPreset): void {
    this.mainIdeLayout.setAttribute('data-ide-layout', preset);
    this.mainIdeLayout.classList.toggle('ide-fill', FILL_LAYOUT_PRESETS.has(preset));
    this.ideSplitters?.refresh();
  }

  toggleConsolePanel(): void {
    this.setConsolePanelVisible(!this.isConsoleVisible);
    this.topbar?.render();
  }

  toggleSidebarPanel(): void {
    this.isSidebarVisible = !this.isSidebarVisible;
    this.sidebarMountEl.style.display = this.isSidebarVisible ? '' : 'none';
    this.topbar?.render();
  }

  applyIdeLayout(preset: IdeLayoutPreset, options?: { fromInit?: boolean }): void {
    this.showEditor();
    this.setLayoutPresetAttr(preset);

    const proj = this.workspace.getProject();
    proj.ideLayout = preset;

    if (preset === 'tabbed-crt') {
      this.setConsolePanelVisible(true);
      this.sidebar?.toggleCollapse(false);
      this.openCrtInTab(true);
    } else if (preset === 'focus-basic') {
      this.setConsolePanelVisible(false);
      this.sidebar?.toggleCollapse(true);
      if (!options?.fromInit && this.isCrtTabOpen) {
        // Keep CRT tab if already opened, otherwise focus clean code editor
      }
    } else {
      // standard, three-column, split-horizontal show live CRT in #console-container
      this.setConsolePanelVisible(true);
      this.sidebar?.toggleCollapse(false);
      if (!options?.fromInit && this.isCrtTabOpen) {
        this.closeCrtTab(false);
      }
    }

    this.workspace.saveToStorage();
    this.renderTabs();
    this.topbar?.render();
  }

  private handleCpuArchChange(arch: CpuArch): void {
    this.handleStop();
    const proj = this.workspace.getProject();
    proj.cpuArch = arch;
    if (!proj.asmSyntax || !isSyntaxSupportedForCpu(proj.asmSyntax, arch)) {
      proj.asmSyntax = getDefaultSyntaxForCpu(arch);
    }
    // Kılavuz IDE'deki işlemciyi izler
    this.instructionDoc?.setCpuFilter(arch);
    this.instructionDoc?.setPreferredSyntax(proj.asmSyntax);
    this.workspace.saveToStorage();

    this.cpu.setArch(arch);
    const spec = getCpuSpec(arch);
    if (this.cpu.getMemoryMode() === 'pc' && spec.wordBits === 16) {
      this.cpu.regs.ip = 0x7C00;
      this.cpu.regs.sp = 0x7C00;
      this.cpu.flags.if = true;
    }

    this.isCompiled = false;
    this.compiledFileId = null;
    this.addrToSourceMap.clear();
    this.consoleView.clearErrorState();
    this.editor.setActiveLine(null);
    this.editor.setArch(arch);
    this.editor.validateNow(false);
    this.registerPanel.setArch(arch);
    this.memoryView.setArch(arch);
    this.instructionDoc?.setCpuFilter(arch);

    this.updateStepBackState();
    this.updateCpuViews();
    this.updateSpeedControlUI();
    this.topbar?.render();
    this.bottombar?.render();
    this.consoleView.log(`🔧 İşlemci mimarisi değiştirildi: ${spec.label} (${spec.maxMemoryLabel}) · Syntax: ${SYNTAX_SPECS[proj.asmSyntax].shortLabel}`, 'info');
  }

  private handleSyntaxChange(syntax: AsmSyntax): void {
    const proj = this.workspace.getProject();
    const arch: CpuArch = proj.cpuArch || '8086';
    if (!isSyntaxSupportedForCpu(syntax, arch)) return;

    proj.asmSyntax = syntax;
    this.workspace.saveToStorage();
    this.bottombar?.setSyntaxWarning(null);
    this.editor.validateNow(false);
    this.bottombar?.render();
    this.consoleView.log(`📝 Sözdizimi (Syntax) değiştirildi: ${SYNTAX_SPECS[syntax].label}`, 'info');
    this.instructionDoc?.setPreferredSyntax(syntax);
  }

  private loadHardwareTools(): HardwareToolsState {
    try {
      const raw = typeof localStorage !== 'undefined' ? localStorage.getItem('assemblysim.uiTools') : null;
      if (raw) {
        const parsed = JSON.parse(raw) as Partial<HardwareToolsState>;
        return {
          showFpuPanel: !!parsed.showFpuPanel,
          fpuCoprocessor: !!parsed.fpuCoprocessor,
          showSimdPanel: !!parsed.showSimdPanel,
        };
      }
    } catch { /* ignore */ }
    return { showFpuPanel: false, fpuCoprocessor: false, showSimdPanel: false };
  }

  private handleHardwareToolsChange(tools: HardwareToolsState): void {
    this.hardwareTools = { ...tools };
    this.cpu.setFpuCoprocessor(tools.fpuCoprocessor);
    try {
      if (typeof localStorage !== 'undefined') {
        localStorage.setItem('assemblysim.uiTools', JSON.stringify(tools));
      }
    } catch { /* ignore */ }
    this.registerPanel?.setExtrasVisibility({
      showFpu: tools.showFpuPanel,
      showSimd: tools.showSimdPanel,
    });
    this.editor?.validateNow(false);
    this.updateCpuViews();
  }

  private handleMemoryModeChange(mode: MemoryMode): void {
    this.handleStop();
    const proj = this.workspace.getProject();
    proj.memoryMode = mode;
    this.workspace.saveToStorage();

    this.cpu.setMemoryMode(mode);
    const spec = getCpuSpec(this.cpu.getArch());

    this.isCompiled = false;
    this.compiledFileId = null;
    this.addrToSourceMap.clear();
    this.consoleView.clearErrorState();
    this.editor.setActiveLine(null);

    if (mode === 'basic') {
      this.memoryView.restoreViewState(0x00000);
      this.memoryView.jumpToPhys(0x00000);
      this.consoleView.log('🧹 Basic Mod aktif: 1 MB RAM tamamen sıfırlandı (IVT/BDA/ROM/PIT devre dışı, başlangıç 00000h).', 'info');
    } else {
      if (spec.wordBits === 16) {
        this.cpu.regs.ip = 0x7C00;
        this.cpu.regs.sp = 0x7C00;
        this.cpu.flags.if = true;
      }
      this.memoryView.restoreViewState(0x00500);
      this.memoryView.jumpToPhys(0x00500);
      this.consoleView.log('🖥️ Tam IBM PC Modu aktif: IVT, BDA, VGA VRAM ve Anakart ROM BIOS belleğe yüklendi.', 'info');
    }

    this.editor.validateNow(false);
    this.updateStepBackState();
    this.updateCpuViews();
    this.updateSpeedControlUI();
    this.topbar?.render();
  }

  // =========================================================================
  // TABS & FILE SWITCHING
  // =========================================================================

  private renderTabs(): void {
    const project = this.workspace.getProject();
    const openFiles = project.openFileIds.map(id => this.workspace.getFile(id)).filter(Boolean) as WorkspaceFile[];

    const fileTabsHtml = openFiles.map(file => {
      const isActive = this.activeEditorTabType === 'file' && file.id === project.activeFileId;
      return `
        <div class="editor-tab-item ${isActive ? 'active' : ''}" data-file-id="${file.id}" data-tab-type="file">
          <span class="tab-icon">📄</span>
          <span class="tab-name">${this.escapeHtml(file.name)}</span>
          ${openFiles.length > 1 ? `
            <button class="btn-tab-close" data-close-id="${file.id}" title="Sekmeyi Kapat">×</button>
          ` : ''}
        </div>
      `;
    }).join('');

    const crtTabHtml = this.isCrtTabOpen ? `
      <div class="editor-tab-item crt-editor-tab ${this.activeEditorTabType === 'crt' ? 'active' : ''}" data-tab-type="crt" id="editor-tab-crt">
        <span class="tab-icon">🖥️</span>
        <span class="tab-name">CRT Monitör</span>
        <button class="btn-tab-close tab-close btn-close-crt-tab" id="btn-close-crt-tab" title="CRT Sekmesini Kapat ve Konsola İndir">×</button>
      </div>
    ` : '';

    this.tabsBarEl.innerHTML = fileTabsHtml + crtTabHtml + `
      <button id="btn-tab-new-file" title="Yeni Dosya Ekle">＋</button>
    `;

    // Bind file tab clicks
    this.tabsBarEl.querySelectorAll<HTMLElement>('.editor-tab-item[data-file-id]').forEach(tab => {
      tab.addEventListener('click', (e) => {
        if ((e.target as HTMLElement).closest('.btn-tab-close')) return;
        const fileId = tab.getAttribute('data-file-id');
        if (fileId) {
          this.activateFileTab(fileId);
        }
      });
    });

    // Bind file close clicks
    this.tabsBarEl.querySelectorAll<HTMLButtonElement>('.btn-tab-close[data-close-id]').forEach(btn => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const closeId = btn.getAttribute('data-close-id');
        if (closeId) {
          this.flushCurrentEditorState();
          this.editor.removeFileHistory(closeId);
          this.workspace.closeTab(closeId);
        }
      });
    });

    // Bind CRT tab click & close button
    const crtTabEl = this.tabsBarEl.querySelector<HTMLElement>('[data-tab-type="crt"]');
    crtTabEl?.addEventListener('click', (e) => {
      if ((e.target as HTMLElement).closest('.btn-close-crt-tab')) return;
      this.focusCrtTab();
    });

    const closeCrtBtn = this.tabsBarEl.querySelector<HTMLButtonElement>('#btn-close-crt-tab');
    closeCrtBtn?.addEventListener('click', (e) => {
      e.stopPropagation();
      this.closeCrtTab(true);
    });

    // New file tab button
    const newBtn = this.tabsBarEl.querySelector('#btn-tab-new-file');
    newBtn?.addEventListener('click', () => {
      this.flushCurrentEditorState();
      const file = this.workspace.createFile();
      this.activateFileTab(file.id);
    });
  }

  private activateFileTab(fileId: string): void {
    if (!fileId) return;
    if (this.activeEditorTabType === 'crt') {
      this.editorCrtMountEl.style.display = 'none';
      this.editorContainerEl.style.display = '';
      this.activeEditorTabType = 'file';
    }
    const current = this.workspace.getActiveFile();
    if (current && current.id === fileId) {
      this.renderTabs();
      return;
    }
    this.switchToFile(fileId);
  }

  private flushCurrentEditorState(): void {
    if (!this.workspace || !this.editor) return;
    const current = this.workspace.getActiveFile();
    if (current) {
      const code = this.editor.getCode();
      const scroll = this.editor.getScroll();
      const cursor = this.editor.getCursor();
      this.workspace.updateFileCode(current.id, code, scroll, cursor);
    }
  }

  private switchToFile(fileId: string): void {
    if (!fileId) return;
    const current = this.workspace.getActiveFile();
    if (current && current.id === fileId) return;
    this.flushCurrentEditorState();
    this.workspace.setActiveFile(fileId);
  }

  private loadFileToEditor(file: WorkspaceFile, options?: { keepCrtTabFocus?: boolean }): void {
    if (!file) return;
    if (!options?.keepCrtTabFocus && this.activeEditorTabType === 'crt') {
      this.editorCrtMountEl.style.display = 'none';
      this.editorContainerEl.style.display = '';
      this.activeEditorTabType = 'file';
    }
    this.editor.openFile(file.id, file.code, file.editorScroll, file.editorCursor);
    this.editor.clearErrors();
    if (this.compiledFileId !== file.id) {
      this.editor.setActiveLine(null);
    } else {
      this.syncEditorToCurrentIp();
    }
    this.renderTabs();
    this.sidebar?.render();
    this.updateControlButtonsState();
  }

  private bindEvents(): void {
    // Toolbar Buttons
    this.btnCompile.addEventListener('click', () => this.handleCompileWorkspace());
    this.btnRun.addEventListener('click', () => this.handleRun());
    this.btnNext.addEventListener('click', () => this.handleNext());
    this.btnStop.addEventListener('click', () => this.handleStop());
    this.btnReset.addEventListener('click', () => this.handleReset());
    this.btnStepBack.addEventListener('click', () => this.handleStepBack());

    // Format switches
    const fmtButtons = document.querySelectorAll<HTMLButtonElement>('.btn-fmt');
    fmtButtons.forEach(btn => {
      btn.addEventListener('click', () => {
        const fmt = btn.getAttribute('data-fmt') as NumberFormat;
        if (fmt) {
          fmtButtons.forEach(b => b.classList.remove('active'));
          btn.classList.add('active');
          this.registerPanel.setFormat(fmt);
          this.memoryView.setFormat(fmt);
          this.updateCpuViews();
        }
      });
    });

    // Speed level slider & presets
    const speedSlider = document.getElementById('speed-slider') as HTMLInputElement | null;
    const speedPresetBtns = document.querySelectorAll<HTMLButtonElement>('.btn-speed-preset');

    const applySpeedLevel = (newLevel: number) => {
      this.speedLevel = Math.max(0, Math.min(SPEED_LEVEL_HOST_MAX, Math.round(newLevel)));
      this.updateSpeedControlUI();
      if (this.isRunning) {
        this.handleStop();
        this.handleRun();
      }
    };

    speedSlider?.addEventListener('input', () => {
      applySpeedLevel(Number(speedSlider.value));
    });

    speedPresetBtns.forEach(btn => {
      btn.addEventListener('click', () => {
        const lvl = Number(btn.getAttribute('data-speed-level'));
        if (Number.isFinite(lvl)) {
          applySpeedLevel(lvl);
        }
      });
    });

    this.updateSpeedControlUI();

    // Keyboard Shortcuts
    window.addEventListener('keydown', (e) => {
      // Açık bir uygulama diyaloğu varken kısayollar ve CRT tuş beslemesi devre dışı
      if (typeof document.querySelector === 'function' && document.querySelector('dialog[open]')) return;

      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
        e.preventDefault();
        this.flushCurrentEditorState();
        this.setDirty(false);
        const active = this.workspace.getActiveFile();
        this.consoleView.log(`💾 [${active?.name || 'Belge'}] Değişiklikler kaydedildi.`, 'info');
        return;
      }

      if (e.key === 'F5') {
        e.preventDefault();
        if (this.isManualOpen) this.showEditor();
        if (this.isRunning) {
          this.handleStop();
        } else if (!this.btnRun?.disabled) {
          this.handleRun();
        }
      } else if (e.key === 'F10') {
        e.preventDefault();
        if (this.isManualOpen) this.showEditor();
        if (!this.isRunning && !this.btnNext?.disabled) {
          this.handleNext();
        }
      } else if (e.key === 'Escape') {
        if (this.isRunning) {
          this.handleStop();
        } else if (this.isManualOpen) {
          this.showEditor();
        }
        return;
      }

      // Program klavyesi burada değil: tuşlar yalnızca CRT ekranı odaktayken
      // ConsoleView.onScreenKey üzerinden IRQ1 / BIOS INT 09h'ye gider.
      // Odak anlamlı bir yerde değilken yazılıyorsa tuşlar kaybolur: kullanıcıyı uyar.
      this.maybeShowFocusHint(e);
    });

    window.addEventListener('beforeunload', () => {
      this.flushCurrentEditorState();
    });
  }

  private focusHint?: FocusHint;

  /** Odak editörde/ekranda/bir giriş alanında değilken yazma tuşlarına basılırsa uyarı gösterir. */
  private maybeShowFocusHint(e: KeyboardEvent): void {
    if (e.defaultPrevented || this.activeView !== 'ide' || !isTypingKey(e)) return;
    if (document.querySelector('.topbar-modal-overlay')) return;
    if (this.consoleView.isScreenFocused()) return;
    if (isMeaningfulFocus(document.activeElement, e.key)) return;
    if (!this.focusHint) {
      this.focusHint = new FocusHint({
        isRunning: () => this.isRunning,
        focusEditor: () => {
          if (this.activeEditorTabType === 'crt') this.switchEditorPaneToCode();
          this.editor?.focus();
        },
        focusScreen: () => {
          this.consoleView.focusScreen();
          if (this.consoleView.isScreenFocused()) return;
          // Ekran görünür değil (panel kapalı/gizli): CRT sekmesini açıp tekrar dene
          this.focusCrtTab();
          requestAnimationFrame(() => this.consoleView.focusScreen());
        },
      });
    }
    this.focusHint.notify();
  }

  /**
   * Ana alandaki görünümü değiştirir; yalnızca seçilen görünümün kabı görünür kalır.
   */
  private setActiveView(view: AppView): void {
    const prev = this.activeView;
    if (view !== 'ide') this.flushCurrentEditorState();
    this.activeView = view;

    const mounts: Array<[AppView, HTMLElement, string]> = [
      ['ide', this.mainIdeLayout, ''],
      ['manual', this.manualViewMount, 'block'],
    ];
    for (const [id, el, display] of mounts) {
      el.style.display = id === view ? display : 'none';
    }
    this.appMainContent?.setAttribute('data-active-view', view);


    if (view !== 'ide' || prev !== 'ide') {
      this.topbar?.render();
      this.sidebar?.render();
    }
  }

  /** Özellik tanıtım penceresi; oradan spotlight turu da başlatılabilir. */
  openWelcome(): void {
    showWelcome({
      onOpenManual: (section) => this.showManual(section),
      onStartTour: () => startTour({ onBeforeStart: () => { if (this.isManualOpen) this.showEditor(); } }),
    });
  }

  showManual(section?: ManualSection): void {
    this.setActiveView('manual');
    if (section) this.instructionDoc.openSection(section);
  }

  showEditor(): void {
    this.setActiveView('ide');
  }

  toggleManual(): void {
    if (this.isManualOpen) this.showEditor(); else this.showManual();
  }

  private setDirty(dirty: boolean): void {
    this.isDirty = dirty;
    const dot = this.btnCompile?.querySelector('.compile-dirty-dot') as HTMLElement | null;
    if (dot) {
      dot.style.display = dirty ? 'inline-block' : 'none';
    }
    this.updateControlButtonsState();
  }

  private getCurrentInstructionOffset(): number | bigint {
    const wb = getCpuSpec(this.cpu.getArch()).wordBits;
    if (wb === 64) return this.cpu.regs.rip;
    if (wb === 32) return this.cpu.regs.eip;
    return this.cpu.regs.ip;
  }

  private handleCompileWorkspace(): boolean {
    const currentActiveFile = this.workspace.getActiveFile();
    if (currentActiveFile) {
      const editorCode = this.editor.getCode();
      this.workspace.updateFileCode(currentActiveFile.id, editorCode);
    }

    const project = this.workspace.getProject();
    const targetFile = currentActiveFile ?? this.workspace.getEntryFile() ?? project.files[0];
    if (!targetFile) {
      this.isCompiled = false;
      this.compiledFileId = null;
      this.updateControlButtonsState();
      return false;
    }

    const arch = this.cpu.getArch();
    const spec = getCpuSpec(arch);
    const memMode = this.cpu.getMemoryMode();
    const isBasic = memMode === 'basic';
    const syntax: AsmSyntax = project.asmSyntax && isSyntaxSupportedForCpu(project.asmSyntax, arch)
      ? project.asmSyntax
      : getDefaultSyntaxForCpu(arch);
    const compiler: CompilerSettings = DEFAULT_COMPILER_SETTINGS;

    this.addrToSourceMap.clear();
    this.cpu.reset();
    this.consoleView.clearErrorState();
    this.consoleView.setWaitingForInput(false);
    this.consoleView.setLiveDiagnostics([]);
    this.consoleView.clearLogs();
    this.editor.clearErrors();

    const codeToAssemble = (currentActiveFile && targetFile.id === currentActiveFile.id)
      ? this.editor.getCode()
      : targetFile.code;

    const res = Assembler.assemble(codeToAssemble, {
      cpu: arch,
      syntax,
      strictSyntax: compiler.strictSyntax,
      caseSensitiveLabels: compiler.caseSensitiveLabels,
      defaultOrigin: 0x0000,
      fpuCoprocessor: this.hardwareTools.fpuCoprocessor,
    });

    this.bottombar?.setSyntaxWarning(res.detectedOtherSyntax ?? null);

    if (res.errors.length > 0) {
      this.flushCurrentEditorState();
      this.editor.setErrors(res.errors, { scrollToFirst: true });
      this.consoleView.setLiveDiagnostics(res.errors, targetFile.name);
      this.consoleView.log(`❌ [${targetFile.name}] Derleme Hatası: ${res.errors.length} hata bulundu.`, 'error', false,
        res.errors[0] ? { line: res.errors[0].line, fileId: targetFile.id } : undefined);
      res.errors.forEach(err => {
        this.consoleView.log(`  • [${targetFile.name}] Satır ${err.line}: ${err.message}`, 'error', false, { line: err.line, fileId: targetFile.id });
      });
      this.consoleView.switchTab('logs');
      this.editor.setActiveLine(null);
      this.updateCpuViews();
      this.isCompiled = false;
      this.compiledFileId = null;
      this.updateControlButtonsState();
      return false;
    }

    let origin = res.origin;
    if (!isBasic && origin === 0) {
      const hasExplicitOrg0 = /^\s*ORG\s+(?:0x)?0+H?\b/im.test(codeToAssemble);
      if (!hasExplicitOrg0) {
        if (targetFile.name.toLowerCase().includes('boot') || codeToAssemble.includes('7C00')) {
          origin = 0x7C00;
        } else {
          origin = spec.wordBits >= 32 ? spec.defaultOrigin : 0x0100;
        }
      }
    }

    this.cpu.mem.loadBytes(this.cpu.regs.cs, origin, res.bytes, 'code');

    const addrShift = origin - res.origin;
    for (const item of res.listing) {
      const phys = this.cpu.mem.toPhys(this.cpu.regs.cs, item.addr + addrShift);
      this.addrToSourceMap.set(phys, { fileId: targetFile.id, line: item.line });
    }

    const bootOrigin = origin;
    if (spec.wordBits === 64) {
      this.cpu.regs.rip = BigInt(bootOrigin >>> 0);
      this.cpu.regs.rsp = BigInt(spec.defaultStackPtr >>> 0);
    } else if (spec.wordBits === 32) {
      this.cpu.regs.eip = bootOrigin >>> 0;
      this.cpu.regs.esp = spec.defaultStackPtr >>> 0;
    } else {
      this.cpu.regs.ip = bootOrigin & 0xFFFF;
      this.cpu.regs.sp = (!isBasic && bootOrigin === 0x7C00) ? 0x7C00 : spec.defaultStackPtr;
    }
    if (!isBasic && bootOrigin === 0x7C00) {
      this.cpu.regs.ds = 0x0000;
      this.cpu.regs.es = 0x0000;
      this.cpu.regs.ss = 0x0000;
    }
    this.cpu.flags.if = true;

    this.editor.clearErrors();
    this.setDirty(false);
    this.isCompiled = true;
    this.compiledFileId = targetFile.id;

    const startPhys = this.cpu.mem.toPhys(this.cpu.regs.cs, bootOrigin);
    this.memoryView.syncOrigin(startPhys);
    this.memoryView.jumpToPhys(startPhys);

    this.syncEditorToCurrentIp();

    this.updateStepBackState();
    this.updateCpuViews();
    this.consoleView.updateVram(this.cpu.mem.data);

    const addrLabel = bootOrigin.toString(16).toUpperCase().padStart(spec.wordBits >= 32 ? 8 : 4, '0');
    const modePrefix = isBasic ? '[BASIC RAM]' : '[BIOS POST]';
    this.consoleView.log(`✓ ${modePrefix} (${spec.shortBadge}) [${targetFile.name}] Derleme tamamlandı. Başlangıç: 0x${addrLabel}`, 'success');
    return true;
  }

  private handleNext(): void {
    if (this.isRunning) return;
    const activeFile = this.workspace.getActiveFile();
    if (!activeFile || this.editor?.hasErrors()) return;
    if (this.compiledFileId === activeFile.id && !this.isDirty && (this.cpu.halted || this.cpu.lastError)) return;
    if (!this.isCompiled || this.isDirty || this.compiledFileId !== activeFile.id || this.cpu.halted || this.cpu.lastError) {
      const ok = this.handleCompileWorkspace();
      if (!ok) {
        this.consoleView.log("❌ Adım (Step) durduruldu: Kodda derleme/sözdizimi hataları var.", "error");
        return;
      }
    }

    let info: CpuStepInfo;
    try {
      info = this.cpu.step();
    } catch (err: any) {
      this.consoleView.log(`❌ Çalışma zamanı hatası: ${err.message || err}`, 'error', false, this.sourceAtCurrentIp());
      this.handleStop();
      return;
    }

    if (info.error) {
      this.consoleView.log(`❌ [Donanım Hatası] ${info.error}`, 'error', true, this.sourceAtCurrentIp());
      this.consoleView.setErrorState(info.error);
      this.updateCpuViews();
      this.consoleView.updateVram(this.cpu.mem.data);
      this.handleStop();
      return;
    }

    if (info.consoleText) {
      if (info.consoleText.startsWith('[')) {
        const isPort = info.consoleText.includes('Port');
        this.consoleView.log(info.consoleText, isPort ? 'port' : 'info');
      } else {
        this.consoleView.appendStdout(info.consoleText);
      }
    }

    if (info.waitingForInput) {
      this.triggerCrtAutoScrollIfNeeded();
      this.handleStop();
      this.consoleView.setWaitingForInput(true);
      this.updateCpuViews();
      this.consoleView.updateVram(this.cpu.mem.data);
      return;
    }

    this.syncEditorToCurrentIp();

    this.updateCpuViews(info.changedRegs, info.changedFlags);
    this.updateStepBackState();
    this.consoleView.updateVram(this.cpu.mem.data);

    if (this.cpu.halted) {
      this.consoleView.log('İşlemci durduruldu.', 'info');
      this.handleStop();
    }
  }

  /** Günlükteki bir kayda tıklanınca: doğru dosyaya geç, editörde satıra git. */
  private goToSourceLine(line: number, fileId?: string): void {
    if (this.activeEditorTabType === 'crt') this.switchEditorPaneToCode();
    if (fileId && this.workspace.getActiveFile().id !== fileId &&
        this.workspace.getProject().files.some((f) => f.id === fileId)) {
      this.flushCurrentEditorState();
      this.switchToFile(fileId);
    }
    this.editor?.focusLine(line);
  }

  /** Şu anki CS:IP'deki komutun kaynak satırı (çalışma zamanı hataları için). */
  private sourceAtCurrentIp(): { line: number; fileId: string } | undefined {
    try {
      const phys = this.cpu.mem.toPhys(this.cpu.regs.cs, this.getCurrentInstructionOffset());
      return this.addrToSourceMap.get(phys);
    } catch {
      return undefined;
    }
  }

  private syncEditorToCurrentIp(): void {
    const currentPhys = this.cpu.mem.toPhys(this.cpu.regs.cs, this.getCurrentInstructionOffset());
    const srcInfo = this.addrToSourceMap.get(currentPhys);

    if (srcInfo) {
      if (this.workspace.getActiveFile().id !== srcInfo.fileId) {
        this.switchToFile(srcInfo.fileId);
      }
      this.editor.setActiveLine(srcInfo.line);
    } else {
      this.editor.setActiveLine(null);
    }
  }

  private triggerCrtAutoScrollIfNeeded(): void {
    if (this.hasScrolledToCrtThisRun || this.isCrtTabOpen) return;
    this.hasScrolledToCrtThisRun = true;
    document.getElementById('console-container')?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }

  private handleRun(): void {
    // Zaten çalışıyorsa ikinci bir döngü başlatma (çift zamanlayıcı → hızlanma/çift adım)
    if (this.isRunning) return;
    const activeFile = this.workspace.getActiveFile();
    if (!activeFile || this.editor?.hasErrors()) return;
    if (this.compiledFileId === activeFile.id && !this.isDirty && (this.cpu.halted || this.cpu.lastError)) return;
    if (!this.isCompiled || this.isDirty || this.compiledFileId !== activeFile.id || this.cpu.halted || this.cpu.lastError) {
      const ok = this.handleCompileWorkspace();
      if (!ok) {
        this.consoleView.log("❌ Çalıştırma (Run) durduruldu: Kodda derleme/sözdizimi hataları var.", "error");
        return;
      }
    }

    this.hasScrolledToCrtThisRun = false;

    this.isRunning = true;
    this.updateControlButtonsState();
    this.consoleView.clearErrorState();
    this.consoleView.setRunningState(true);

    // Devam ederken durulan kesme noktasında takılmamak için yalnızca ilk adımda atla
    let skipBreakpoint = true;
    const stepLoop = () => {
      if (!this.isRunning) return;

      const speedCfg = getSpeedExecutionConfig(this.speedLevel, this.cpu.getArch());
      const batch = speedCfg.batchSize;
      const useTimeBudget = speedCfg.isHostMax || batch > 5000;
      const tickStart = useTimeBudget ? performance.now() : 0;

      for (let i = 0; i < batch; i++) {
        if (useTimeBudget && (i & 1023) === 1023 && (performance.now() - tickStart) >= 12) {
          break;
        }
        const currentPhys = this.cpu.mem.toPhys(this.cpu.regs.cs, this.getCurrentInstructionOffset());
        const srcInfo = this.addrToSourceMap.get(currentPhys);
        const checkBp = !skipBreakpoint;
        skipBreakpoint = false;
        if (checkBp && srcInfo && srcInfo.fileId === this.workspace.getActiveFile().id && this.editor.isBreakpoint(srcInfo.line)) {
          this.consoleView.log(`Kesme noktasına (Breakpoint) ulaşıldı: [${this.workspace.getActiveFile().name}] Satır ${srcInfo.line}`, 'info');
          this.syncEditorToCurrentIp();
          this.updateCpuViews();
          this.updateStepBackState();
          this.consoleView.updateVram(this.cpu.mem.data);
          this.handleStop();
          return;
        }

        let info: CpuStepInfo;
        try {
          info = this.cpu.step();
        } catch (err: any) {
          this.consoleView.log(`❌ Çalışma zamanı hatası: ${err.message || err}`, 'error', false, this.sourceAtCurrentIp());
          this.handleStop();
          return;
        }

        if (info.error) {
          this.consoleView.log(`❌ [Donanım Hatası] ${info.error}`, 'error', true, this.sourceAtCurrentIp());
          this.consoleView.setErrorState(info.error);
          this.updateCpuViews();
          this.consoleView.updateVram(this.cpu.mem.data);
          this.handleStop();
          return;
        }

        if (info.consoleText && batch === 1) {
          if (info.consoleText.startsWith('[')) {
            const isPort = info.consoleText.includes('Port');
            this.consoleView.log(info.consoleText, isPort ? 'port' : 'info');
          } else {
            this.consoleView.appendStdout(info.consoleText);
          }
        }

        if (info.waitingForInput) {
          this.triggerCrtAutoScrollIfNeeded();
          this.handleStop();
          // Kullanıcı başka yerde yazmıyorsa ekran odaklanır (ConsoleView); odak çalınmaz
          this.consoleView.setWaitingForInput(true, 'TUŞ BEKLENİYOR (ekrana tıklayıp tuşa basın)');
          this.updateCpuViews();
          this.consoleView.updateVram(this.cpu.mem.data);
          return;
        }

        if (this.cpu.halted) break;
      }

      this.syncEditorToCurrentIp();
      this.updateCpuViews();
      this.updateStepBackState();
      this.consoleView.updateVram(this.cpu.mem.data);

      if (this.cpu.halted) {
        this.consoleView.updateVram(this.cpu.mem.data);
        this.consoleView.log('İşlemci durduruldu.', 'info');
        this.handleStop();
        return;
      }

      const nextCfg = getSpeedExecutionConfig(this.speedLevel, this.cpu.getArch());
      this.runTimer = window.setTimeout(stepLoop, nextCfg.delayMs);
    };

    const initialCfg = getSpeedExecutionConfig(this.speedLevel, this.cpu.getArch());
    this.runTimer = window.setTimeout(stepLoop, initialCfg.delayMs);
  }

  private updateSpeedControlUI(): void {
    const arch = this.cpu.getArch();
    const spec = getCpuSpec(arch);
    const slider = document.getElementById('speed-slider') as HTMLInputElement | null;
    if (slider) {
      slider.value = String(this.speedLevel);
    }

    const cpuMaxBtn = document.getElementById('btn-speed-cpu-max') as HTMLButtonElement | null;
    if (cpuMaxBtn) {
      const compactLabel = spec.maxClockLabel.replace(' ', '');
      cpuMaxBtn.textContent = compactLabel;
      cpuMaxBtn.title = `${spec.id.toUpperCase()} işlemcisinin dönemsel azami hızı (${spec.maxClockLabel})`;
    }

    const readout = document.getElementById('speed-readout');
    if (readout) {
      readout.textContent = formatSpeedLabel(this.speedLevel, arch);
    }

    const presetBtns = document.querySelectorAll<HTMLButtonElement>('.btn-speed-preset');
    presetBtns.forEach(btn => {
      const lvl = Number(btn.getAttribute('data-speed-level'));
      btn.classList.toggle('active', Number.isFinite(lvl) && lvl === this.speedLevel);
    });
  }

  private handleStop(): void {
    this.isRunning = false;
    this.consoleView?.setRunningState(false);
    if (this.runTimer !== null) {
      clearTimeout(this.runTimer);
      this.runTimer = null;
    }

    this.updateStepBackState();
  }

  private resetExecutionAndCpu(): void {
    this.handleStop();
    this.consoleView.clearErrorState();
    this.cpu.reset();
    const spec = getCpuSpec(this.cpu.getArch());
    if (this.cpu.getMemoryMode() === 'pc' && spec.wordBits === 16) {
      this.cpu.regs.ip = 0x7C00;
      this.cpu.regs.sp = 0x7C00;
      this.cpu.flags.if = true;
    }
    this.editor.setActiveLine(null);
    this.isCompiled = false;
    this.compiledFileId = null;
    this.setDirty(false);
    this.addrToSourceMap.clear();
    this.updateStepBackState();
    this.consoleView.clear();
    this.updateCpuViews();
  }

  private handleReset(): void {
    this.handleStop();
    this.hasScrolledToCrtThisRun = false;
    this.consoleView.clearErrorState();
    if (this.isCompiled) {
      this.handleCompileWorkspace();
    } else {
      this.cpu.reset();
      const spec = getCpuSpec(this.cpu.getArch());
      if (this.cpu.getMemoryMode() === 'pc' && spec.wordBits === 16) {
        this.cpu.regs.ip = 0x7C00;
        this.cpu.regs.sp = 0x7C00;
        this.cpu.flags.if = true;
      }
      this.editor.setActiveLine(null);
    }

    this.updateStepBackState();
    this.consoleView.clear();
    this.updateCpuViews();
    this.consoleView.log('Bilgisayar (İşlemci ve RAM) sıfırlandı.', 'info');
  }

  private handleStepBack(): void {
    if (!this.cpu.canStepBack() || this.isRunning) return;

    const ok = this.cpu.stepBack();
    if (ok) {
      this.syncEditorToCurrentIp();
      this.updateCpuViews();
      this.updateStepBackState();
      this.consoleView.updateVram(this.cpu.mem.data);
      this.consoleView.log('Bir adım geri alındı (Step Back).', 'info');
    }
  }

  private updateStepBackState(): void {
    this.updateControlButtonsState();
  }

  private updateControlButtonsState(): void {
    const activeFile = this.workspace?.getActiveFile();
    const hasFile = Boolean(activeFile);
    const hasErrors = Boolean(this.editor?.hasErrors());
    const isFinished = Boolean(
      activeFile &&
      this.compiledFileId === activeFile.id &&
      !this.isDirty &&
      (this.cpu.halted || Boolean(this.cpu.lastError))
    );

    if (this.btnCompile) {
      this.btnCompile.disabled = this.isRunning || !hasFile;
    }
    if (this.btnRun) {
      this.btnRun.disabled = this.isRunning || !hasFile || hasErrors || isFinished;
    }
    if (this.btnNext) {
      this.btnNext.disabled = this.isRunning || !hasFile || hasErrors || isFinished;
    }
    if (this.btnStop) {
      this.btnStop.disabled = !this.isRunning;
    }
    if (this.btnStepBack) {
      this.btnStepBack.disabled = !this.cpu.canStepBack() || this.isRunning;
    }
    if (this.btnReset) {
      this.btnReset.disabled = !this.isRunning && !this.isCompiled && !this.cpu.halted && !this.cpu.lastError && !this.cpu.canStepBack();
    }
  }

  private updateCpuViews(changedRegs: string[] = [], changedFlags: string[] = []): void {
    this.registerPanel?.update(this.cpu.regs, this.cpu.flags, changedRegs, changedFlags);
    this.memoryView?.render(this.cpu.mem, this.cpu.regs);
    this.consoleView?.updateVram(this.cpu.mem.data);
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

// Bootstrap
if (typeof window !== 'undefined') {
  window.addEventListener('DOMContentLoaded', () => {
    new App();
  });
}
