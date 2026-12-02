/**
 * Sanal DOS Dosya Sistemi (VFS) ve Bellek Kontrol Bloğu (MCB) yöneticisi (T-8).
 */
export interface VfsFileEntry {
  data: Uint8Array;
  attr: number; // 0x01 RO, 0x02 HID, 0x04 SYS, 0x10 DIR, 0x20 ARCH
  mtime: number;
}

export interface OpenHandle {
  path: string;
  mode: number; // 0=R, 1=W, 2=RW
  pos: number;
}

export class VirtualFileSystem {
  readonly files: Map<string, VfsFileEntry> = new Map();
  readonly dirs: Set<string> = new Set(['C:\\']);
  readonly handles: Map<number, OpenHandle> = new Map();
  private nextHandle = 5;
  currentDrive = 2; // 0=A, 1=B, 2=C
  cwd = 'C:\\';
  dtaSeg = 0;
  dtaOff = 0x80;
  lastExitCode = 0;
  findMatches: string[] = [];
  findIdx = 0;
  // Basit MCB segment havuzu (0x2000..0x9FFF)
  readonly blocks: Map<number, number> = new Map();
  private nextSeg = 0x2000;

  reset(): void {
    this.handles.clear();
    this.nextHandle = 5;
    this.currentDrive = 2;
    this.cwd = 'C:\\';
    this.dtaSeg = 0;
    this.dtaOff = 0x80;
    this.lastExitCode = 0;
    this.findMatches = [];
    this.findIdx = 0;
    this.blocks.clear();
    this.nextSeg = 0x2000;
  }

  /** Çalışma alanı dosyalarını VFS'ye yükler */
  loadWorkspaceFiles(entries: Array<{ name: string; content: string | Uint8Array }>): void {
    for (const e of entries) {
      const p = this.resolvePath(e.name);
      const data = typeof e.content === 'string' ? new TextEncoder().encode(e.content) : e.content.slice();
      this.files.set(p, { data, attr: 0x20, mtime: Date.now() });
    }
  }

  resolvePath(raw: string): string {
    let p = raw.trim().replace(/\//g, '\\').toUpperCase();
    if (!p) return this.cwd;
    if (/^[A-Z]:/.test(p)) {
      if (p.length === 2 || p[2] !== '\\') p = p.slice(0, 2) + '\\' + p.slice(2);
    } else if (p.startsWith('\\')) {
      p = `${String.fromCharCode(65 + this.currentDrive)}:${p}`;
    } else {
      const base = this.cwd.endsWith('\\') ? this.cwd : this.cwd + '\\';
      p = base + p;
    }
    const drive = p.slice(0, 2);
    const parts = p.slice(3).split('\\').filter(Boolean);
    const norm: string[] = [];
    for (const seg of parts) {
      if (seg === '.') continue;
      if (seg === '..') { norm.pop(); continue; }
      norm.push(seg);
    }
    return `${drive}\\${norm.join('\\')}`;
  }

  open(rawPath: string, mode: number, createIfMissing: boolean, failIfExists = false): number | null {
    const p = this.resolvePath(rawPath);
    const exists = this.files.has(p);
    if (failIfExists && exists) return null;
    if (!exists) {
      if (!createIfMissing) return null;
      this.files.set(p, { data: new Uint8Array(0), attr: 0x20, mtime: Date.now() });
    } else if (createIfMissing && !failIfExists) {
      this.files.set(p, { data: new Uint8Array(0), attr: 0x20, mtime: Date.now() });
    }
    const h = this.nextHandle++;
    this.handles.set(h, { path: p, mode, pos: 0 });
    return h;
  }

  close(h: number): boolean {
    if (h < 5) return true;
    return this.handles.delete(h);
  }

  read(h: number, count: number): Uint8Array | null {
    const open = this.handles.get(h);
    if (!open) return null;
    const f = this.files.get(open.path);
    if (!f) return null;
    const end = Math.min(f.data.length, open.pos + count);
    const slice = f.data.slice(open.pos, end);
    open.pos = end;
    return slice;
  }

  write(h: number, bytes: Uint8Array): number | null {
    const open = this.handles.get(h);
    if (!open) return null;
    const f = this.files.get(open.path);
    if (!f) return null;
    const newLen = Math.max(f.data.length, open.pos + bytes.length);
    if (newLen > f.data.length) {
      const next = new Uint8Array(newLen);
      next.set(f.data);
      f.data = next;
    }
    f.data.set(bytes, open.pos);
    open.pos += bytes.length;
    f.mtime = Date.now();
    return bytes.length;
  }

  seek(h: number, offset: number, origin: number): number | null {
    const open = this.handles.get(h);
    if (!open) return null;
    const f = this.files.get(open.path);
    if (!f) return null;
    let base = 0;
    if (origin === 1) base = open.pos;
    else if (origin === 2) base = f.data.length;
    else if (origin !== 0) return null;
    const next = Math.max(0, base + offset);
    open.pos = next;
    return next;
  }

  allocParas(paras: number): { seg: number; maxFree: number } | null {
    if (this.nextSeg + paras > 0x9FFF) {
      return null;
    }
    const seg = this.nextSeg;
    this.blocks.set(seg, paras);
    this.nextSeg += paras + 1;
    return { seg, maxFree: 0x9FFF - this.nextSeg };
  }

  freeParas(seg: number): boolean {
    return this.blocks.delete(seg);
  }

  resizeParas(seg: number, newParas: number): boolean {
    if (!this.blocks.has(seg)) return false;
    if (seg + newParas > 0x9FFF) return false;
    this.blocks.set(seg, newParas);
    return true;
  }

  matchWildcard(pattern: string): string[] {
    const normPat = this.resolvePath(pattern);
    const slash = normPat.lastIndexOf('\\');
    const dir = normPat.slice(0, slash + 1);
    const mask = normPat.slice(slash + 1);
    const rxStr = '^' + mask.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.') + '$';
    const rx = new RegExp(rxStr, 'i');
    const res: string[] = [];
    for (const k of this.files.keys()) {
      if (k.startsWith(dir)) {
        const name = k.slice(dir.length);
        if (!name.includes('\\') && rx.test(name)) res.push(k);
      }
    }
    return res;
  }
}
