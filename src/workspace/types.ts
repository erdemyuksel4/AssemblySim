import type {
  CpuArch,
  MemoryMode,
  AsmSyntax,
  SimLevel,
} from '../cpu/isaSpec.js';

export type IdeWidgetId = 'editor' | 'console' | 'registers' | 'memory';

export interface WidgetInstanceState {
  collapsed: boolean;
  closed: boolean;
  mode?: string;
}

export interface WidgetLayoutState {
  order: IdeWidgetId[];
  states: Record<IdeWidgetId, WidgetInstanceState>;
}

export type IdeLayoutPreset =
  | 'standard'
  | 'tabbed-crt'
  | 'focus-basic'
  | 'three-column'
  | 'split-horizontal';

export interface WorkspaceFile {
  id: string;
  name: string;        // örn: 'main.asm', 'ekran.asm'
  title?: string;      // alias for name
  code: string;
  isEntry?: boolean;   // CS:IP başlangıç/giriş dosyası mı?
  createdAt: number;
  lastModified: number;
  editorScroll?: { top: number; left: number };
  editorCursor?: { start: number; end: number };
}

export type WorkspaceDocument = WorkspaceFile;

export interface WorkspaceProject {
  id: string;
  name: string;
  entryFileId: string;
  activeFileId: string;
  openFileIds: string[];
  files: WorkspaceFile[];
  createdAt: number;
  lastModified: number;
  cpuArch?: CpuArch;
  asmSyntax?: AsmSyntax;
  memoryMode?: MemoryMode;
  memoryViewLevel?: SimLevel;
  widgetLayout?: WidgetLayoutState;
  ideLayout?: IdeLayoutPreset;
  isCrtTabOpen?: boolean;
}

export interface ProjectSummary {
  id: string;
  name: string;
  fileCount: number;
  lastModified: number;
  isCurrent?: boolean;
}
