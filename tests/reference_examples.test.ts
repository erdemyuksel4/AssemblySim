/**
 * Kılavuzdaki örnek programlar derlenip CPU'da çalıştırılır; kılavuz verisi
 * (IN/OUT, kesmeler) ve ilk açılış bellek seviyesi de burada doğrulanır.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { CPU } from '../src/cpu/cpu.js';
import { Assembler } from '../src/assembler/assembler.js';
import { CODE_EXAMPLES } from '../src/ui/examplesData.js';
import { INTERRUPTS, interruptKey } from '../src/ui/interruptData.js';
import { INSTRUCTIONS } from '../src/ui/instructionData.js';
import { WorkspaceManager } from '../src/workspace/workspaceManager.js';

function load(id: string) {
  const ex = CODE_EXAMPLES.find(e => e.id === id)!;
  expect(ex, id).toBeDefined();
  const res = Assembler.assemble(ex.code);
  expect(res.errors, `${id}: ${JSON.stringify(res.errors)}`).toHaveLength(0);
  const cpu = new CPU();
  cpu.loadCOM(res.bytes, 0x100);
  const addr = (name: string) => {
    const a = res.symbols.get(name);
    expect(a, name).toBeDefined();
    return a!;
  };
  return {
    cpu,
    byte: (name: string, i = 0) => cpu.mem.readByte(cpu.regs.cs, addr(name) + i, false),
    word: (name: string) => cpu.mem.readWord(cpu.regs.cs, addr(name), false),
    text: (name: string, len: number) =>
      Array.from({ length: len }, (_, i) =>
        String.fromCharCode(cpu.mem.readByte(cpu.regs.cs, addr(name) + i, false))).join(''),
  };
}

/** Program durana ya da tuş bekleyene kadar çalıştırır; konsol metnini döndürür. */
function run(cpu: CPU, max = 200000): string {
  let out = '';
  for (let i = 0; i < max && !cpu.halted; i++) {
    const r = cpu.step();
    if (r.error) throw new Error(r.error);
    if (r.consoleText) out += r.consoleText;
    if (r.waitingForInput) break;
  }
  return out;
}

const key = (scan: number, ascii: number, release = false) => ({ scan, ascii, release });

afterEach(() => { vi.restoreAllMocks(); });

describe('Örnek programlar', () => {
  it('hepsi derlenir ve kimlikleri benzersizdir', () => {
    expect(new Set(CODE_EXAMPLES.map(e => e.id)).size).toBe(CODE_EXAMPLES.length);
    for (const ex of CODE_EXAMPLES) {
      const res = Assembler.assemble(ex.code);
      expect(res.errors, `${ex.id}: ${JSON.stringify(res.errors)}`).toHaveLength(0);
    }
  });

  it('temel örnekler beklenen sonucu üretir', () => {
    const hello = load('merhaba');
    expect(run(hello.cpu)).toContain('Merhaba Dunya!');

    const sum = load('dizi-toplam');
    run(sum.cpu);
    expect(sum.word('TOPLAM')).toBe(900);

    const num = load('sayi-yazdir');
    expect(run(num.cpu)).toBe('12345');
    expect(num.cpu.halted).toBe(true);
  });

  it('string örnekleri', () => {
    const copy = load('str-kopyala');
    expect(run(copy.cpu)).toContain('ASSEMBLY');

    const len = load('str-uzunluk');
    run(len.cpu);
    expect(len.word('UZUNLUK')).toBe(10);

    expect(run(load('str-karsilastir').cpu)).toContain('ESIT');
    expect(run(load('str-buyuk-harf').cpu)).toContain('MERHABA 8086');
    expect(run(load('str-ters').cpu)).toContain('!PATIK');
  });

  it('IN / OUT örnekleri', () => {
    const basic = load('io-temel');
    run(basic.cpu);
    expect(basic.cpu.regs.bl).toBe(0x55);
    expect(basic.cpu.regs.ax).toBe(0x1234);

    const pic = load('io-pic');
    run(pic.cpu);
    expect(pic.cpu.regs.bh & 0x02).toBe(0x02);
    expect(pic.cpu.io.readByte(0x21)).toBe(pic.cpu.regs.bl);

    const spk = load('io-hoparlor');
    run(spk.cpu);
    expect(spk.cpu.halted).toBe(true);
    expect(spk.cpu.io.readByte(0x61) & 0x03).toBe(0);
  });

  it('INT 16h ve INT 21h klavye örnekleri', () => {
    const echo = load('kbd-int16');
    run(echo.cpu);
    echo.cpu.io.feedInput('a');
    expect(run(echo.cpu)).toContain('a');
    echo.cpu.io.feedInput(27);
    run(echo.cpu);
    expect(echo.cpu.halted).toBe(true);

    const poll = load('kbd-yokla');
    run(poll.cpu, 100);
    expect(poll.cpu.halted).toBe(false);
    poll.cpu.io.feedInput('z');
    run(poll.cpu);
    expect(poll.byte('TUS')).toBe('z'.charCodeAt(0));

    const line = load('kbd-satir');
    run(line.cpu);
    line.cpu.io.feedInput('Ali\r');
    expect(run(line.cpu)).toContain('Ali');
    expect(line.cpu.halted).toBe(true);
  });

  it('ok tuşları karakteri hareket ettirir', () => {
    const arrows = load('kbd-oklar');
    run(arrows.cpu);
    arrows.cpu.keyEvent(key(0x4D, 0));
    run(arrows.cpu);
    arrows.cpu.keyEvent(key(0x50, 0));
    run(arrows.cpu);
    expect(arrows.byte('SUTUN')).toBe(41);
    expect(arrows.byte('SATIR')).toBe(13);
    expect(arrows.cpu.mem.readByte(0xB800, (13 * 80 + 41) * 2, false)).toBe(0x40);
    expect(arrows.cpu.mem.readByte(0xB800, (12 * 80 + 40) * 2, false)).toBe(0x20);
    arrows.cpu.keyEvent(key(0x01, 27));
    run(arrows.cpu);
    expect(arrows.cpu.halted).toBe(true);
  });

  it('INT 09h örneği scancode okur ve ESC ile çıkar', () => {
    const k = load('kbd-int09');
    run(k.cpu, 100);
    for (const ev of [key(0x1E, 97), key(0x1E, 97, true), key(0x01, 27)]) {
      k.cpu.keyEvent(ev);
      run(k.cpu, 100);
    }
    expect(k.cpu.halted).toBe(true);
    expect(k.byte('SAYAC')).toBe(2);
    expect(k.cpu.io.getPicIsr()).toBe(0);
  });

  it('ekran örnekleri video belleğine yazar', () => {
    const cur = load('ekran-imlec');
    run(cur.cpu);
    expect(cur.cpu.mem.readByte(0xB800, (10 * 80 + 30) * 2, false)).toBe('*'.charCodeAt(0));
    expect(cur.cpu.mem.readByte(0xB800, (10 * 80 + 30) * 2 + 1, false)).toBe(0x1E);

    const vram = load('ekran-vram');
    run(vram.cpu);
    expect(vram.cpu.mem.readByte(0xB800, (12 * 80 + 34) * 2, false)).toBe('V'.charCodeAt(0));

    const gfx = load('ekran-13h');
    run(gfx.cpu);
    expect(gfx.cpu.mem.readByte(0xA000, 50 * 320 + 100, false)).toBe(4);
    expect(gfx.cpu.mem.readByte(0xA000, 89 * 320 + 219, false)).toBe(4);
    expect(gfx.cpu.mem.readByte(0xA000, 90 * 320 + 100, false)).toBe(0);
  });

  it('kesme örnekleri', () => {
    const own = load('int-ozel');
    run(own.cpu);
    expect(own.word('SONUC')).toBe(49);

    expect(run(load('int-bolme').cpu)).toContain('yakalandi');

    let now = 0;
    vi.spyOn(performance, 'now').mockImplementation(() => (now += 5));
    const timer = load('int-zamanlayici');
    run(timer.cpu);
    expect(timer.cpu.halted).toBe(true);
    expect(timer.byte('SAYAC')).toBeGreaterThanOrEqual(18);
  });
});

describe('Kılavuz verisi', () => {
  it('IN, OUT ve IRET komutları kılavuzdadır', () => {
    for (const op of ['IN', 'OUT', 'IRET']) {
      expect(INSTRUCTIONS.some(i => i.opcode === op), op).toBe(true);
    }
  });

  it('kesme kayıtları benzersizdir', () => {
    expect(new Set(INTERRUPTS.map(interruptKey)).size).toBe(INTERRUPTS.length);
  });

  it('ilk açılışta bellek görünümü Level 0 olur', () => {
    const store = new Map<string, string>();
    vi.stubGlobal('localStorage', {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => { store.set(k, v); },
      removeItem: (k: string) => { store.delete(k); },
    });
    try {
      expect(new WorkspaceManager().getProject().memoryViewLevel).toBe(0);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
