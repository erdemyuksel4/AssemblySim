import type { Registers } from './registers.js';
import type { Flags } from './flags.js';
import type { Memory } from './memory.js';
import type { IOPortManager } from './io.js';
import type { CpuArch } from './isaSpec.js';
import type { VirtualFileSystem } from './vfs.js';

export interface DosContext {
  regs: Registers;
  flags: Flags;
  mem: Memory;
  io: IOPortManager;
  vfs: VirtualFileSystem;
  arch: CpuArch;
  wordBits: 16 | 32 | 64;
  writeTeletype(ch: number, attr?: number): void;
  getCursorPos(): { col: number; row: number };
  setCursorPos(col: number, row: number): void;
}

export interface DosOutcome {
  handled: boolean;
  halted?: boolean;
  waitingForInput?: boolean;
  consoleText?: string;
}

function readDsPtr(ctx: DosContext, regVal: bigint): bigint {
  if (ctx.arch === 'x86_64') return regVal;
  if (ctx.wordBits === 32) return BigInt(Number(regVal & 0xFFFFFFFFn) >>> 0);
  return BigInt(Number(regVal & 0xFFFFn));
}

function readAsciiZ(ctx: DosContext, seg: 'DS' | 'ES', off: bigint, max = 260): string {
  let s = '';
  for (let i = 0; i < max; i++) {
    const b = ctx.mem.readByte(seg === 'DS' ? ctx.regs.ds : ctx.regs.es, Number((off + BigInt(i)) & 0xFFFFn), false);
    if (b === 0) break;
    s += String.fromCharCode(b);
  }
  return s;
}

function writeMemStr(mem: Memory, seg: number, off: number, str: string, nul = true): void {
  for (let i = 0; i < str.length; i++) {
    mem.writeByte(seg, (off + i) & 0xFFFF, str.charCodeAt(i) & 0xFF, true);
  }
  if (nul) mem.writeByte(seg, (off + str.length) & 0xFFFF, 0, true);
}

export function handleDosInt21(ctx: DosContext): DosOutcome {
  const { regs, flags, mem, io, vfs } = ctx;
  const ah = regs.ah;
  const dsPtr = () => readDsPtr(ctx, ctx.arch === 'x86_64' ? regs.rdx : ctx.wordBits === 32 ? BigInt(regs.edx >>> 0) : BigInt(regs.dx));

  // Varsayılan başarı: CF=0
  flags.cf = false;

  switch (ah) {
    case 0x01:
    case 0x07:
    case 0x08: {
      if (io.hasInput()) {
        const ch = io.popInput()!;
        regs.al = ch;
        if (ah === 0x01) {
          ctx.writeTeletype(ch);
          return { handled: true, consoleText: String.fromCharCode(ch) };
        }
        return { handled: true };
      }
      return { handled: true, waitingForInput: true, consoleText: '[INT 21h: Karakter girdisi bekleniyor...]' };
    }
    case 0x02: {
      ctx.writeTeletype(regs.dl);
      return { handled: true, consoleText: String.fromCharCode(regs.dl) };
    }
    case 0x06: {
      if (regs.dl === 0xFF) {
        if (io.hasInput()) {
          regs.al = io.popInput()!;
          flags.zf = false;
        } else {
          regs.al = 0;
          flags.zf = true;
        }
      } else {
        ctx.writeTeletype(regs.dl);
        return { handled: true, consoleText: String.fromCharCode(regs.dl) };
      }
      return { handled: true };
    }
    case 0x09: {
      let str = '';
      let ptr = dsPtr();
      const mask = ctx.arch === 'x86_64' ? 0xFFFFFFFFFFFFFFFFn : ctx.wordBits === 32 ? 0xFFFFFFFFn : 0xFFFFn;
      while (str.length < 2000) {
        const b = mem.readByte(regs.ds, Number(ptr & 0xFFFFn), false);
        if (b === 0x24) break;
        ctx.writeTeletype(b);
        str += String.fromCharCode(b);
        ptr = (ptr + 1n) & mask;
      }
      return { handled: true, consoleText: str };
    }
    case 0x0A: {
      if (!io.hasInput()) {
        return { handled: true, waitingForInput: true, consoleText: '[INT 21h AH=0Ah: Metin girdisi bekleniyor...]' };
      }
      const base = Number(dsPtr() & 0xFFFFn);
      const maxLen = mem.readByte(regs.ds, base, false);
      let count = 0;
      while (io.hasInput() && count < maxLen) {
        const ch = io.popInput()!;
        if (ch === 0x0D || ch === 0x0A) break;
        mem.writeByte(regs.ds, (base + 2 + count) & 0xFFFF, ch, true);
        count++;
      }
      mem.writeByte(regs.ds, (base + 1) & 0xFFFF, count, true);
      mem.writeByte(regs.ds, (base + 2 + count) & 0xFFFF, 0x0D, true);
      return { handled: true, consoleText: `[INT 21h Buffer: ${count} karakter okundu]` };
    }
    case 0x0B:
      regs.al = io.hasInput() ? 0xFF : 0x00;
      return { handled: true };
    case 0x0C:
      while (io.hasInput()) io.popInput();
      if (regs.al === 0x01 || regs.al === 0x06 || regs.al === 0x07 || regs.al === 0x08 || regs.al === 0x0A) {
        const sub = regs.al;
        regs.ah = sub;
        return handleDosInt21(ctx);
      }
      return { handled: true };
    case 0x0E:
      if (regs.dl < 26) vfs.currentDrive = regs.dl;
      regs.al = 26;
      return { handled: true };
    case 0x19:
      regs.al = vfs.currentDrive;
      return { handled: true };
    case 0x1A:
      vfs.dtaSeg = regs.ds;
      vfs.dtaOff = regs.dx;
      return { handled: true };
    case 0x2F:
      regs.es = vfs.dtaSeg;
      regs.bx = vfs.dtaOff;
      return { handled: true };
    case 0x25: {
      const addr = (regs.al & 0xFF) * 4;
      mem.writeWord(0, addr, regs.dx, true);
      mem.writeWord(0, addr + 2, regs.ds, true);
      return { handled: true };
    }
    case 0x35: {
      const addr = (regs.al & 0xFF) * 4;
      regs.bx = mem.readWord(0, addr, false);
      regs.es = mem.readWord(0, addr + 2, false);
      return { handled: true };
    }
    case 0x2A: {
      const d = new Date();
      regs.cx = d.getFullYear();
      regs.dh = d.getMonth() + 1;
      regs.dl = d.getDate();
      regs.al = d.getDay();
      return { handled: true };
    }
    case 0x2C: {
      const d = new Date();
      regs.ch = d.getHours();
      regs.cl = d.getMinutes();
      regs.dh = d.getSeconds();
      regs.dl = Math.floor(d.getMilliseconds() / 10);
      return { handled: true };
    }
    case 0x2B:
    case 0x2D:
      regs.al = 0;
      return { handled: true };
    case 0x30:
      regs.al = 5; regs.ah = 0; regs.bx = 0; regs.cx = 0;
      return { handled: true };
    case 0x33:
      if (regs.al === 0) regs.dl = 1;
      return { handled: true };
    case 0x36:
      regs.ax = 64; regs.bx = 1024; regs.cx = 512; regs.dx = 2048;
      return { handled: true };
    case 0x38:
      regs.bx = 1;
      return { handled: true };
    case 0x39: {
      const p = vfs.resolvePath(readAsciiZ(ctx, 'DS', dsPtr()));
      if (vfs.dirs.has(p)) { flags.cf = true; regs.ax = 5; }
      else vfs.dirs.add(p);
      return { handled: true };
    }
    case 0x3A: {
      const p = vfs.resolvePath(readAsciiZ(ctx, 'DS', dsPtr()));
      if (!vfs.dirs.delete(p)) { flags.cf = true; regs.ax = 3; }
      return { handled: true };
    }
    case 0x3B: {
      const p = vfs.resolvePath(readAsciiZ(ctx, 'DS', dsPtr()));
      if (!vfs.dirs.has(p)) { flags.cf = true; regs.ax = 3; }
      else vfs.cwd = p;
      return { handled: true };
    }
    case 0x47: {
      const sub = vfs.cwd.slice(3);
      writeMemStr(mem, regs.ds, regs.si, sub, true);
      regs.ax = 0x0100;
      return { handled: true };
    }
    case 0x3C:
    case 0x5B: {
      const name = readAsciiZ(ctx, 'DS', dsPtr());
      const h = vfs.open(name, 2, true, ah === 0x5B);
      if (h === null) { flags.cf = true; regs.ax = ah === 0x5B ? 80 : 3; }
      else regs.ax = h;
      return { handled: true };
    }
    case 0x3D: {
      const name = readAsciiZ(ctx, 'DS', dsPtr());
      const h = vfs.open(name, regs.al & 3, false);
      if (h === null) { flags.cf = true; regs.ax = 2; }
      else regs.ax = h;
      return { handled: true };
    }
    case 0x3E:
      if (!vfs.close(regs.bx)) { flags.cf = true; regs.ax = 6; }
      return { handled: true };
    case 0x3F: {
      if (regs.bx === 0) {
        if (!io.hasInput()) return { handled: true, waitingForInput: true };
        const buf = Number(dsPtr() & 0xFFFFn);
        let n = 0;
        while (io.hasInput() && n < regs.cx) {
          mem.writeByte(regs.ds, (buf + n) & 0xFFFF, io.popInput()!, true);
          n++;
        }
        regs.ax = n;
        return { handled: true };
      }
      const data = vfs.read(regs.bx, regs.cx);
      if (!data) { flags.cf = true; regs.ax = 6; return { handled: true }; }
      const buf = Number(dsPtr() & 0xFFFFn);
      for (let i = 0; i < data.length; i++) mem.writeByte(regs.ds, (buf + i) & 0xFFFF, data[i], true);
      regs.ax = data.length;
      return { handled: true };
    }
    case 0x40: {
      const buf = Number(dsPtr() & 0xFFFFn);
      const bytes = new Uint8Array(regs.cx);
      for (let i = 0; i < regs.cx; i++) bytes[i] = mem.readByte(regs.ds, (buf + i) & 0xFFFF, false);
      if (regs.bx === 1 || regs.bx === 2) {
        let txt = '';
        for (const b of bytes) { ctx.writeTeletype(b); txt += String.fromCharCode(b); }
        regs.ax = regs.cx;
        return { handled: true, consoleText: txt };
      }
      const written = vfs.write(regs.bx, bytes);
      if (written === null) { flags.cf = true; regs.ax = 6; }
      else regs.ax = written;
      return { handled: true };
    }
    case 0x41: {
      const p = vfs.resolvePath(readAsciiZ(ctx, 'DS', dsPtr()));
      if (!vfs.files.delete(p)) { flags.cf = true; regs.ax = 2; }
      return { handled: true };
    }
    case 0x42: {
      const off = ((regs.cx << 16) | regs.dx) >> 0;
      const pos = vfs.seek(regs.bx, off, regs.al);
      if (pos === null) { flags.cf = true; regs.ax = 6; }
      else { regs.dx = (pos >>> 16) & 0xFFFF; regs.ax = pos & 0xFFFF; }
      return { handled: true };
    }
    case 0x43: {
      const p = vfs.resolvePath(readAsciiZ(ctx, 'DS', dsPtr()));
      const f = vfs.files.get(p);
      if (!f) { flags.cf = true; regs.ax = 2; }
      else if (regs.al === 0) regs.cx = f.attr;
      else f.attr = regs.cx & 0xFF;
      return { handled: true };
    }
    case 0x44:
      regs.dx = regs.bx <= 4 ? 0x80D3 : 0;
      return { handled: true };
    case 0x48: {
      const res = vfs.allocParas(regs.bx);
      if (!res) { flags.cf = true; regs.ax = 8; regs.bx = 0; }
      else regs.ax = res.seg;
      return { handled: true };
    }
    case 0x49:
      if (!vfs.freeParas(regs.es)) { flags.cf = true; regs.ax = 9; }
      return { handled: true };
    case 0x4A:
      if (!vfs.resizeParas(regs.es, regs.bx)) { flags.cf = true; regs.ax = 8; }
      return { handled: true };
    case 0x4C:
      vfs.lastExitCode = regs.al;
      return { handled: true, halted: true, consoleText: `[Program terminated with return code: ${regs.al}]` };
    case 0x4D:
      regs.ax = vfs.lastExitCode & 0xFF;
      return { handled: true };
    case 0x4E:
    case 0x4F: {
      if (ah === 0x4E) {
        vfs.findMatches = vfs.matchWildcard(readAsciiZ(ctx, 'DS', dsPtr()));
        vfs.findIdx = 0;
      }
      if (vfs.findIdx >= vfs.findMatches.length) {
        flags.cf = true;
        regs.ax = ah === 0x4E ? 2 : 18;
      } else {
        const path = vfs.findMatches[vfs.findIdx++];
        const f = vfs.files.get(path)!;
        const name = path.slice(path.lastIndexOf('\\') + 1);
        mem.writeByte(vfs.dtaSeg, (vfs.dtaOff + 21) & 0xFFFF, f.attr, true);
        mem.writeWord(vfs.dtaSeg, (vfs.dtaOff + 26) & 0xFFFF, f.data.length & 0xFFFF, true);
        mem.writeWord(vfs.dtaSeg, (vfs.dtaOff + 28) & 0xFFFF, (f.data.length >>> 16) & 0xFFFF, true);
        writeMemStr(mem, vfs.dtaSeg, (vfs.dtaOff + 30) & 0xFFFF, name.slice(0, 12), true);
      }
      return { handled: true };
    }
    case 0x56: {
      const oldP = vfs.resolvePath(readAsciiZ(ctx, 'DS', dsPtr()));
      const newP = vfs.resolvePath(readAsciiZ(ctx, 'ES', BigInt(regs.di)));
      const f = vfs.files.get(oldP);
      if (!f) { flags.cf = true; regs.ax = 2; }
      else { vfs.files.delete(oldP); vfs.files.set(newP, f); }
      return { handled: true };
    }
    case 0x57:
      regs.cx = 0x6000; regs.dx = 0x577B;
      return { handled: true };
    default:
      // Bilinmeyen DOS işlevi: programı durdurma, CF=1 + AX=1 (Invalid Function)
      flags.cf = true;
      regs.ax = 1;
      return { handled: true, consoleText: `[INT 21h AH=${ah.toString(16).padStart(2, '0')}h desteklenmiyor, CF=1]` };
  }
}

export function handleExtraBiosInt(intNum: number, ctx: DosContext): boolean {
  const { regs, flags, mem, io } = ctx;
  if (intNum === 0x10) {
    const ah = regs.ah;
    if (ah === 0x05) { mem.writeByte(0, 0x0462, regs.al & 7, true); return true; }
    if (ah === 0x0F) {
      regs.al = mem.readByte(0, 0x0449, false) || 0x03;
      regs.ah = 80;
      regs.bh = mem.readByte(0, 0x0462, false);
      return true;
    }
    if (ah === 0x13) {
      const len = regs.cx;
      for (let i = 0; i < len; i++) {
        ctx.writeTeletype(mem.readByte(regs.es, (regs.bp + i) & 0xFFFF, false), regs.bl);
      }
      return true;
    }
    if (ah === 0x1A && regs.al === 0x00) { regs.al = 0x1A; regs.bx = 0x0008; return true; }
    if (ah === 0x0B || ah === 0x10) return true;
    return false;
  }
  if (intNum === 0x15) {
    if (regs.ah === 0x86) { flags.cf = false; return true; }
    if (regs.ah === 0x88) { flags.cf = false; regs.ax = 0x3C00; return true; }
    return false;
  }
  if (intNum === 0x16) {
    if (regs.ah === 0x02 || regs.ah === 0x12) { regs.ax = 0; return true; }
    if (regs.ah === 0x05) { io.feedInput(regs.cl); regs.al = 0; return true; }
    return false;
  }
  if (intNum === 0x2F) {
    if (regs.ax === 0x1680) regs.al = 0;
    return true;
  }
  if (intNum === 0x33) {
    if (regs.ax === 0x0000) { regs.ax = 0xFFFF; regs.bx = 2; }
    else if (regs.ax === 0x0003) { regs.bx = 0; regs.cx = 0; regs.dx = 0; }
    return true;
  }
  return false;
}
