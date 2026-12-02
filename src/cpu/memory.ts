import {
  CpuArch,
  MemoryMode,
  MemoryPartitionConfig,
  getCpuSpec,
  getLevelPreset,
} from './isaSpec.js';

export type CellType = 'uninit' | 'code' | 'data' | 'stack';

export interface MemoryDiffEntry {
  physAddr: number;
  oldVal: number;
  newVal?: number;
}

export class Memory {
  static readonly PAGE_SIZE = 4096;

  readonly size: number = 1024 * 1024; // 1 MB (00000h - FFFFFh)
  readonly data: Uint8Array;
  readonly cellTypes: Uint8Array;

  // Sparse 4 KB pages for physical addresses >= 1 MB (80286 16MB, 386+ 4GB, x86-64 48-bit)
  readonly highPages: Map<number, Uint8Array> = new Map();
  readonly highCellTypes: Map<number, Uint8Array> = new Map();

  private mode: MemoryMode = 'pc';
  private arch: CpuArch = '8086';
  private partitions: MemoryPartitionConfig;

  // Trackers for current step visualization and step-back restoration
  lastReads: Set<number> = new Set();
  lastWrites: Set<number> = new Set();
  lastWriteOldValues: Map<number, number> = new Map();
  onVramWrite?: (phys: number, val: number) => void;

  constructor(_mode: MemoryMode = 'pc', arch: CpuArch = '8086') {
    this.mode = 'pc';
    this.arch = arch;
    this.partitions = getLevelPreset(2);
    this.data = new Uint8Array(this.size);
    this.cellTypes = new Uint8Array(this.size);
    this.initHardwareRomAndVectors();
  }

  setMode(_mode: MemoryMode, autoReset: boolean = true): void {
    this.mode = 'pc';
    this.partitions = getLevelPreset(2);
    if (autoReset) {
      this.reset();
    }
  }

  setPartitions(partitions: MemoryPartitionConfig, autoReset: boolean = true): void {
    this.partitions = { ...partitions };
    const allOff = !partitions.ivt && !partitions.bda && !partitions.vram && !partitions.romBios;
    this.mode = allOff ? 'basic' : 'pc';
    if (autoReset) {
      this.reset();
    }
  }

  getPartitions(): MemoryPartitionConfig {
    return { ...this.partitions };
  }

  getMode(): MemoryMode {
    return this.mode;
  }

  setArch(arch: CpuArch): void {
    this.arch = arch;
  }

  getArch(): CpuArch {
    return this.arch;
  }

  getHighPageCount(): number {
    return this.highPages.size;
  }

  reset(): void {
    this.data.fill(0);
    this.cellTypes.fill(0);
    this.highPages.clear();
    this.highCellTypes.clear();
    this.lastReads.clear();
    this.lastWrites.clear();
    this.lastWriteOldValues.clear();
    if (this.mode === 'pc' || this.partitions.ivt || this.partitions.bda || this.partitions.vram || this.partitions.romBios) {
      this.initHardwareRomAndVectors();
    }
  }

  /**
   * Initializes authentic 1981 IBM PC compatible 8086 Real Mode 1 MB memory map:
   * 1. IVT (Interrupt Vector Table): 0x00000 - 0x003FF (256 vectors)
   * 2. BDA (BIOS Data Area): 0x00400 - 0x004FF (Equipment, RAM size, Video mode, Keyboard ring buffer)
   * 3. 640 KB Conventional RAM: 0x00500 - 0x9FFFF (User programs, Stack, DMA & I/O buffers)
   * 4. VGA/CGA VRAM: 0xA0000 - 0xBFFFF (0xA0000 Mode 13h Graphics VRAM, 0xB8000 Text Mode VRAM)
   * 5. ROM BIOS: 0xC0000 (VGA Video ROM), 0xE0000 (System Expansion ROM), 0xF0000 - 0xFFFFF (Motherboard ROM BIOS & 0xFFFF0 Reset Vector)
   */
  private initHardwareRomAndVectors(): void {
    // -------------------------------------------------------------
    // 1. IVT (Interrupt Vector Table) at 0x00000 - 0x003FF (1 KB)
    // -------------------------------------------------------------
    if (this.partitions.ivt) {
      // All 256 interrupt vectors default to standard ROM BIOS default stub (F000:E6F2)
      for (let i = 0; i < 256; i++) {
        const vecOffset = i * 4;
        this.data[vecOffset] = 0xF2;     // IP low
        this.data[vecOffset + 1] = 0xE6; // IP high (0xE6F2)
        this.data[vecOffset + 2] = 0x00; // CS low
        this.data[vecOffset + 3] = 0xF0; // CS high (0xF000)
      }

      // Specific Standard BIOS Vectors:
      const setVector = (intNum: number, cs: number, ip: number) => {
        const off = intNum * 4;
        this.data[off] = ip & 0xFF;
        this.data[off + 1] = (ip >> 8) & 0xFF;
        this.data[off + 2] = cs & 0xFF;
        this.data[off + 3] = (cs >> 8) & 0xFF;
      };

      setVector(0x00, 0xF000, 0x1060); // INT 00h: Divide By Zero
      setVector(0x01, 0xF000, 0x1070); // INT 01h: Single Step / Trap
      setVector(0x02, 0xF000, 0x1075); // INT 02h: NMI
      setVector(0x03, 0xF000, 0x107A); // INT 03h: Breakpoint
      setVector(0x04, 0xF000, 0x107E); // INT 04h: Overflow (INTO)
      setVector(0x08, 0xF000, 0x1080); // INT 08h: IRQ0 Timer Tick (8253 PIT)
      setVector(0x09, 0xF000, 0x1090); // INT 09h: IRQ1 Keyboard Scan (Port 60h)
      setVector(0x10, 0xF000, 0x1000); // INT 10h: Video Services
      setVector(0x11, 0xF000, 0x1100); // INT 11h: Equipment Check
      setVector(0x12, 0xF000, 0x1200); // INT 12h: Conventional Memory Size
      setVector(0x13, 0xF000, 0x1300); // INT 13h: Diskette / Disk Services
      setVector(0x14, 0xF000, 0x1400); // INT 14h: Serial Communications
      setVector(0x15, 0xF000, 0x1500); // INT 15h: System Services
      setVector(0x16, 0xF000, 0x1600); // INT 16h: Keyboard BIOS Services
      setVector(0x17, 0xF000, 0x1700); // INT 17h: Printer Services
      setVector(0x18, 0xF600, 0x0000); // INT 18h: ROM Cassette BASIC
      setVector(0x19, 0xF000, 0xE6F2); // INT 19h: Bootstrap Loader
      setVector(0x1A, 0xF000, 0x1A00); // INT 1Ah: Real-Time Clock Services

      // Mark IVT as data
      for (let i = 0; i < 0x400; i++) {
        this.cellTypes[i] = 2; // data
      }
    }

    // -------------------------------------------------------------
    // 2. BDA (BIOS Data Area) at 0x00400 - 0x004FF (256 bytes)
    // -------------------------------------------------------------
    if (this.partitions.bda) {
      this.data[0x0400] = 0xF8; this.data[0x0401] = 0x03; // COM1: 03F8h
      this.data[0x0402] = 0xF8; this.data[0x0403] = 0x02; // COM2: 02F8h
      this.data[0x0408] = 0x78; this.data[0x0409] = 0x03; // LPT1: 0378h
      this.data[0x0410] = 0x21; this.data[0x0411] = 0x00; // Equipment: 1 Floppy, 80x25 Color
      this.data[0x0413] = 0x80; this.data[0x0414] = 0x02; // Base Memory: 640 KB (0x0280)
      this.data[0x0417] = 0x00;                           // Keyboard status flags
      this.data[0x041A] = 0x1E; this.data[0x041B] = 0x00; // Key buffer head (001Eh)
      this.data[0x041C] = 0x1E; this.data[0x041D] = 0x00; // Key buffer tail (001Eh)
      this.data[0x0449] = 0x03;                           // Current video mode: 03h (80x25 color text)
      this.data[0x044A] = 80;   this.data[0x044B] = 0;    // Screen Columns: 80 (50h)
      this.data[0x044C] = 0x00; this.data[0x044D] = 0x10; // Video page size: 4096 bytes (1000h)
      this.data[0x0463] = 0xD4; this.data[0x0464] = 0x03; // CRTC base port: 03D4h (CGA/VGA color)
      this.data[0x0480] = 0x1E; this.data[0x0481] = 0x00; // Key buffer start offset (001Eh)
      this.data[0x0482] = 0x3E; this.data[0x0483] = 0x00; // Key buffer end offset (003Eh)
      this.data[0x0450] = 0;    // İmleç sütunu
      this.data[0x0451] = 0;    // İmleç satırı (boş ekran: sol üst)

      for (let i = 0x400; i < 0x500; i++) {
        this.cellTypes[i] = 2; // data
      }
    }

    // -------------------------------------------------------------
    // 3. CGA/VGA Text Mode VRAM at 0xB8000 - 0xBA000 (80x25 = 4000 bytes)
    // -------------------------------------------------------------
    if (this.partitions.vram) {
      for (let i = 0; i < 2000; i++) {
        const vramPhys = 0xB8000 + i * 2;
        this.data[vramPhys] = 0x20;     // ' '
        this.data[vramPhys + 1] = 0x07; // Attribute: light gray on black
        this.cellTypes[vramPhys] = 2;
        this.cellTypes[vramPhys + 1] = 2;
      }

      // Açılış yazısı yok: boş makinede ekrana yalnızca programın yazdıkları çıkar
    }

    // -------------------------------------------------------------
    // 4-6. ROM BIOS (0xC0000 - 0xFFFFF)
    // -------------------------------------------------------------
    if (this.partitions.romBios) {
      // 4. VGA Video Adapter ROM BIOS at 0xC0000 - 0xC7FFF (32 KB)
      const vgaRomHeader = [0x55, 0xAA, 0x40, 0xEB, 0x02, 0x90, 0xCB];
      for (let i = 0; i < vgaRomHeader.length; i++) {
        this.data[0xC0000 + i] = vgaRomHeader[i];
        this.cellTypes[0xC0000 + i] = i >= 3 ? 1 : 2;
      }
      const vgaBanner = "IBM VGA COMPATIBLE VIDEO ROM BIOS (C0000h - A0000h VRAM)";
      for (let i = 0; i < vgaBanner.length; i++) {
        this.data[0xC0010 + i] = vgaBanner.charCodeAt(i);
        this.cellTypes[0xC0010 + i] = 2;
      }

      // 5. System Expansion ROM BIOS at 0xE0000 - 0xEFFFF (64 KB)
      const expRomBanner = "IBM PC/AT SYSTEM EXPANSION ROM BIOS (E0000h)";
      for (let i = 0; i < expRomBanner.length; i++) {
        this.data[0xE0000 + i] = expRomBanner.charCodeAt(i);
        this.cellTypes[0xE0000 + i] = 2;
      }
      this.data[0xE0040] = 0xCB; // RETF stub at E000:0040h
      this.cellTypes[0xE0040] = 1;

      // 6. Motherboard ROM BIOS at 0xF0000 - 0xFFFFF (64 KB)
      const banner = "IBM COMPATIBLE 8086 ROM BIOS (C) 1981 INTEL / IBM CORPORATION";
      for (let i = 0; i < banner.length; i++) {
        this.data[0xF0000 + i] = banner.charCodeAt(i);
        this.cellTypes[0xF0000 + i] = 2;
      }

      // Handlers stubs: CF (IRET)
      const handlerOffsets = [
        0xF1000, 0xF1060, 0xF1070, 0xF1075, 0xF107A, 0xF107E,
        0xF1080, 0xF1090, 0xF1100, 0xF1200, 0xF1300, 0xF1400,
        0xF1500, 0xF1600, 0xF1700, 0xFE6F2
      ];
      for (const h of handlerOffsets) {
        this.data[h] = 0xCF; // IRET
        this.cellTypes[h] = 1; // code
      }

      // Servis rutinleri: ROM içinden "INT n; IRET". CS=F000 iken INT n, IVT'ye
      // bakmadan yerleşik BIOS servisini çalıştırır; böylece vektörü kancalayan bir
      // program eski vektöre (PUSHF + CALL FAR / JMP FAR) zincirlediğinde servis
      // gerçekten yapılır. INT 08h rutini ayrıca INT 1Ch kullanıcı kancasını çağırır.
      const romService = (phys: number, bytes: number[]) => {
        for (let i = 0; i < bytes.length; i++) {
          this.data[phys + i] = bytes[i];
          this.cellTypes[phys + i] = 1;
        }
      };
      romService(0xF1080, [0xCD, 0x08, 0xCD, 0x1C, 0xCF]); // INT 08h: tick + INT 1Ch
      romService(0xF1090, [0xCD, 0x09, 0xCF]);             // INT 09h: klavye
      const services: Array<[number, number]> = [
        [0x10, 0xF1000], [0x11, 0xF1100], [0x12, 0xF1200], [0x13, 0xF1300],
        [0x14, 0xF1400], [0x15, 0xF1500], [0x16, 0xF1600], [0x17, 0xF1700], [0x1A, 0xF1A00],
      ];
      for (const [n, phys] of services) romService(phys, [0xCD, n, 0xCF]);

      // Authentic ROM BIOS POST Entry Point at F000:E05B (physical 0xFE05B):
      const postRoutine = [
        0xFA,             // CLI
        0xFC,             // CLD
        0x31, 0xC0,       // XOR AX, AX
        0x8E, 0xD8,       // MOV DS, AX
        0x8E, 0xC0,       // MOV ES, AX
        0x8E, 0xD0,       // MOV SS, AX
        0xBC, 0x00, 0x7C, // MOV SP, 7C00h
        0xFB,             // STI
        0xCD, 0x19,       // INT 19h
        0xF4              // HLT
      ];
      for (let i = 0; i < postRoutine.length; i++) {
        this.data[0xFE05B + i] = postRoutine[i];
        this.cellTypes[0xFE05B + i] = 1; // code
      }

      // Standard BIOS Release Date at 0xFFFF5 (8 chars MM/DD/YY)
      const releaseDate = "01/01/81";
      for (let i = 0; i < releaseDate.length; i++) {
        this.data[0xFFFF5 + i] = releaseDate.charCodeAt(i);
        this.cellTypes[0xFFFF5 + i] = 2;
      }

      // 8086 Power-On Reset Vector at 0xFFFF0: JMP FAR F000:E05B (EA 5B E0 00 F0)
      this.data[0xFFFF0] = 0xEA;
      this.data[0xFFFF1] = 0x5B;
      this.data[0xFFFF2] = 0xE0;
      this.data[0xFFFF3] = 0x00;
      this.data[0xFFFF4] = 0xF0;
      for (let i = 0; i < 5; i++) {
        this.cellTypes[0xFFFF0 + i] = 1; // code
      }

      // System Model Byte at 0xFFFFE: 0xFF (Original IBM PC 8086/8088)
      this.data[0xFFFFE] = 0xFF;
      this.cellTypes[0xFFFFE] = 2;
    }
  }

  /**
   * Pushes a keystroke (ASCII + Scancode) into the BDA circular buffer (0040:001Eh..003Dh).
   */
  pushKeyboardBuffer(ascii: number, scancode: number = 0x00): void {
    if (this.mode === 'basic') return;
    const start = 0x001E;
    const end = 0x003E;
    const head = (this.data[0x041A] | (this.data[0x041B] << 8)) || start;
    let tail = (this.data[0x041C] | (this.data[0x041D] << 8)) || start;
    if (tail < start || tail >= end) tail = start;

    let nextTail = tail + 2;
    if (nextTail >= end) nextTail = start;

    this.data[0x0400 + tail] = ascii & 0xFF;
    this.data[0x0400 + tail + 1] = scancode & 0xFF;

    if (nextTail !== head) {
      this.data[0x041C] = nextTail & 0xFF;
      this.data[0x041D] = (nextTail >> 8) & 0xFF;
    }
  }

  /**
   * Advances BDA keyboard circular buffer head pointer when a key is consumed by a program.
   */
  consumeKeyboardBuffer(): void {
    if (this.mode === 'basic') return;
    const start = 0x001E;
    const end = 0x003E;
    let head = (this.data[0x041A] | (this.data[0x041B] << 8)) || start;
    const tail = (this.data[0x041C] | (this.data[0x041D] << 8)) || start;
    if (head !== tail) {
      head += 2;
      if (head >= end) head = start;
      this.data[0x041A] = head & 0xFF;
      this.data[0x041B] = (head >> 8) & 0xFF;
    }
  }

  clearAccessLogs(): void {
    this.lastReads.clear();
    this.lastWrites.clear();
    this.lastWriteOldValues.clear();
  }

  maskPhys(phys: number | bigint): number {
    const spec = getCpuSpec(this.arch);
    if (typeof phys === 'number' && Number.isInteger(phys) && phys >= 0 && phys <= 0xFFFFFFFFFFFF) {
      if (spec.addressBits === 20) return phys & 0xFFFFF;
      if (spec.addressBits === 24) return phys & 0xFFFFFF;
      if (spec.addressBits === 32) return phys >>> 0;
      return phys; // 48-bit fits losslessly in <= 0xFFFFFFFFFFFF
    }
    const b = typeof phys === 'bigint' ? phys : BigInt(Math.trunc(phys));
    return Number(b & spec.addressMask);
  }

  isCanonical64(addr: bigint): boolean {
    const u = BigInt.asUintN(64, addr);
    const top = u >> 47n;
    return top === 0n || top === 0x1FFFFn;
  }

  // Physical address calculation per active CPU generation
  toPhys(seg: number, off: number | bigint): number {
    const spec = getCpuSpec(this.arch);
    if (spec.addressBits === 20) {
      const o = typeof off === 'bigint' ? Number(off & 0xFFFFFFFFn) : off;
      if (seg === 0 && o >= 0x10000) {
        return o & 0xFFFFF;
      }
      return (((seg & 0xFFFF) << 4) + (o & 0xFFFF)) & 0xFFFFF;
    }
    if (spec.addressBits === 24) {
      const o = typeof off === 'bigint' ? Number(off & 0xFFFFFFFFn) : off;
      if (seg === 0 && o >= 0x10000) {
        return o & 0xFFFFFF;
      }
      return (((seg & 0xFFFF) << 4) + (o & 0xFFFF)) & 0xFFFFFF;
    }
    if (spec.addressBits === 32) {
      const o = typeof off === 'bigint' ? Number(off & 0xFFFFFFFFn) : (off >>> 0);
      return seg === 0 ? o : (((seg & 0xFFFF) * 16 + o) >>> 0);
    }
    // 48-bit (x86_64)
    const o = typeof off === 'bigint' ? off : BigInt(Math.trunc(off));
    if (seg === 0) {
      return Number(o & 0xFFFFFFFFFFFFn);
    }
    return Number(((BigInt(seg & 0xFFFF) << 4n) + o) & 0xFFFFFFFFFFFFn);
  }

  getByteAtPhys(phys: number | bigint): number {
    const p = this.maskPhys(phys);
    if (p < this.size) {
      return this.data[p];
    }
    const pageIdx = Math.floor(p / Memory.PAGE_SIZE);
    const page = this.highPages.get(pageIdx);
    if (!page) return 0;
    const pageOff = p - pageIdx * Memory.PAGE_SIZE;
    return page[pageOff];
  }

  private setByteRaw(p: number, val: number): void {
    const b = val & 0xFF;
    if (p < this.size) {
      this.data[p] = b;
      return;
    }
    const pageIdx = Math.floor(p / Memory.PAGE_SIZE);
    const pageOff = p - pageIdx * Memory.PAGE_SIZE;
    let page = this.highPages.get(pageIdx);
    if (!page) {
      if (b === 0) return;
      page = new Uint8Array(Memory.PAGE_SIZE);
      this.highPages.set(pageIdx, page);
    }
    page[pageOff] = b;
  }

  readPhys(phys: number | bigint, track: boolean = false): number {
    const p = this.maskPhys(phys);
    if (track) this.lastReads.add(p);
    return this.getByteAtPhys(p);
  }

  // Direct physical byte write (used by stepBack and low-level subsystem)
  writePhys(phys: number | bigint, val: number, track: boolean = false): number {
    const p = this.maskPhys(phys);
    const oldVal = this.getByteAtPhys(p);
    const newVal = val & 0xFF;
    if (track) {
      if (!this.lastWriteOldValues.has(p)) {
        this.lastWriteOldValues.set(p, oldVal);
      }
      this.lastWrites.add(p);
    }
    this.setByteRaw(p, newVal);
    if (this.partitions.vram && p >= 0xB8000 && p < 0xBA000) {
      this.onVramWrite?.(p - 0xB8000, newVal);
    } else if (this.partitions.vram && p >= 0xA0000 && p < 0xB0000) {
      if (this.partitions.bda) {
        this.data[0x0449] = 0x13;
      }
      this.onVramWrite?.(p, newVal);
    }
    return oldVal;
  }

  private resolveSegBytePhys(seg: number, off: number | bigint, delta: number): number {
    const spec = getCpuSpec(this.arch);
    if (spec.wordBits === 16) {
      const o = typeof off === 'bigint' ? Number(off & 0xFFFFFFFFn) : off;
      if (seg === 0 && o >= 0x10000) {
        return this.maskPhys(o + delta);
      }
      return this.toPhys(seg, (o + delta) & 0xFFFF);
    }
    const o = typeof off === 'bigint' ? (off + BigInt(delta)) : (BigInt(off >>> 0) + BigInt(delta));
    return this.toPhys(seg, o);
  }

  readByte(phys: number | bigint, track?: boolean): number;
  readByte(seg: number, off: number | bigint, track?: boolean): number;
  readByte(segOrPhys: number | bigint, offOrTrack?: number | bigint | boolean, track: boolean = true): number {
    if (offOrTrack === undefined || typeof offOrTrack === 'boolean') {
      const t = offOrTrack === undefined ? true : offOrTrack;
      return this.readPhys(segOrPhys, t);
    }
    const phys = this.toPhys(Number(segOrPhys), offOrTrack);
    return this.readPhys(phys, track);
  }

  writeByte(phys: number | bigint, val: number, track?: boolean): number;
  writeByte(seg: number, off: number | bigint, val: number, track?: boolean): number;
  writeByte(segOrPhys: number | bigint, offOrVal: number | bigint, valOrTrack?: number | boolean, track: boolean = true): number {
    if (valOrTrack === undefined || typeof valOrTrack === 'boolean') {
      const t = valOrTrack === undefined ? true : valOrTrack;
      return this.writePhys(segOrPhys, Number(offOrVal), t);
    }
    const phys = this.toPhys(Number(segOrPhys), offOrVal);
    return this.writePhys(phys, valOrTrack, track);
  }

  // Word read in little-endian. Note: 16-bit offset wraps at 0xFFFF within segment!
  readWord(phys: number | bigint, track?: boolean): number;
  readWord(seg: number, off: number | bigint, track?: boolean): number;
  readWord(segOrPhys: number | bigint, offOrTrack?: number | bigint | boolean, track: boolean = true): number {
    if (offOrTrack === undefined || typeof offOrTrack === 'boolean') {
      const t = offOrTrack === undefined ? true : offOrTrack;
      return this.readWordLinear(segOrPhys, t);
    }
    const seg = Number(segOrPhys);
    const low = this.readPhys(this.resolveSegBytePhys(seg, offOrTrack, 0), track);
    const high = this.readPhys(this.resolveSegBytePhys(seg, offOrTrack, 1), track);
    return (high << 8) | low;
  }

  // Word write in little-endian. 16-bit offset wraps at 0xFFFF within segment.
  writeWord(phys: number | bigint, val: number, track?: boolean): void;
  writeWord(seg: number, off: number | bigint, val: number, track?: boolean): void;
  writeWord(segOrPhys: number | bigint, offOrVal: number | bigint, valOrTrack?: number | boolean, track: boolean = true): void {
    if (valOrTrack === undefined || typeof valOrTrack === 'boolean') {
      const t = valOrTrack === undefined ? true : valOrTrack;
      this.writeWordLinear(segOrPhys, Number(offOrVal), t);
      return;
    }
    const seg = Number(segOrPhys);
    const val = valOrTrack;
    this.writePhys(this.resolveSegBytePhys(seg, offOrVal, 0), val & 0xFF, track);
    this.writePhys(this.resolveSegBytePhys(seg, offOrVal, 1), (val >> 8) & 0xFF, track);
  }

  readDword(phys: number | bigint, track?: boolean): number;
  readDword(seg: number, off: number | bigint, track?: boolean): number;
  readDword(segOrPhys: number | bigint, offOrTrack?: number | bigint | boolean, track: boolean = true): number {
    if (offOrTrack === undefined || typeof offOrTrack === 'boolean') {
      const t = offOrTrack === undefined ? true : offOrTrack;
      return this.readDwordLinear(segOrPhys, t);
    }
    const seg = Number(segOrPhys);
    const b0 = this.readPhys(this.resolveSegBytePhys(seg, offOrTrack, 0), track);
    const b1 = this.readPhys(this.resolveSegBytePhys(seg, offOrTrack, 1), track);
    const b2 = this.readPhys(this.resolveSegBytePhys(seg, offOrTrack, 2), track);
    const b3 = this.readPhys(this.resolveSegBytePhys(seg, offOrTrack, 3), track);
    return (b0 | (b1 << 8) | (b2 << 16) | (b3 << 24)) >>> 0;
  }

  writeDword(phys: number | bigint, val: number, track?: boolean): void;
  writeDword(seg: number, off: number | bigint, val: number, track?: boolean): void;
  writeDword(segOrPhys: number | bigint, offOrVal: number | bigint, valOrTrack?: number | boolean, track: boolean = true): void {
    if (valOrTrack === undefined || typeof valOrTrack === 'boolean') {
      const t = valOrTrack === undefined ? true : valOrTrack;
      this.writeDwordLinear(segOrPhys, Number(offOrVal), t);
      return;
    }
    const seg = Number(segOrPhys);
    const val = valOrTrack >>> 0;
    for (let i = 0; i < 4; i++) {
      this.writePhys(this.resolveSegBytePhys(seg, offOrVal, i), (val >>> (i * 8)) & 0xFF, track);
    }
  }

  readQword(phys: number | bigint, track?: boolean): bigint;
  readQword(seg: number, off: number | bigint, track?: boolean): bigint;
  readQword(segOrPhys: number | bigint, offOrTrack?: number | bigint | boolean, track: boolean = true): bigint {
    if (offOrTrack === undefined || typeof offOrTrack === 'boolean') {
      const t = offOrTrack === undefined ? true : offOrTrack;
      return this.readQwordLinear(segOrPhys, t);
    }
    const seg = Number(segOrPhys);
    let res = 0n;
    for (let i = 0; i < 8; i++) {
      const b = this.readPhys(this.resolveSegBytePhys(seg, offOrTrack, i), track);
      res |= BigInt(b) << BigInt(i * 8);
    }
    return BigInt.asUintN(64, res);
  }

  writeQword(phys: number | bigint, val: bigint, track?: boolean): void;
  writeQword(seg: number, off: number | bigint, val: bigint, track?: boolean): void;
  writeQword(segOrPhys: number | bigint, offOrVal: number | bigint, valOrTrack?: bigint | boolean, track: boolean = true): void {
    if (valOrTrack === undefined || typeof valOrTrack === 'boolean') {
      const t = valOrTrack === undefined ? true : valOrTrack;
      const v = typeof offOrVal === 'bigint' ? offOrVal : BigInt(Math.trunc(offOrVal));
      this.writeQwordLinear(segOrPhys, v, t);
      return;
    }
    const seg = Number(segOrPhys);
    const v = BigInt.asUintN(64, valOrTrack);
    for (let i = 0; i < 8; i++) {
      const byteVal = Number((v >> BigInt(i * 8)) & 0xFFn);
      this.writePhys(this.resolveSegBytePhys(seg, offOrVal, i), byteVal, track);
    }
  }

  readByteLinear(linear: number | bigint, track: boolean = true): number {
    return this.readPhys(linear, track);
  }

  writeByteLinear(linear: number | bigint, val: number, track: boolean = true): number {
    return this.writePhys(linear, val, track);
  }

  readWordLinear(linear: number | bigint, track: boolean = true): number {
    const base = typeof linear === 'bigint' ? linear : BigInt(Math.trunc(linear));
    const b0 = this.readPhys(base, track);
    const b1 = this.readPhys(base + 1n, track);
    return b0 | (b1 << 8);
  }

  writeWordLinear(linear: number | bigint, val: number, track: boolean = true): void {
    const base = typeof linear === 'bigint' ? linear : BigInt(Math.trunc(linear));
    const v = val & 0xFFFF;
    this.writePhys(base, v & 0xFF, track);
    this.writePhys(base + 1n, (v >> 8) & 0xFF, track);
  }

  readDwordLinear(linear: number | bigint, track: boolean = true): number {
    const base = typeof linear === 'bigint' ? linear : BigInt(Math.trunc(linear));
    const b0 = this.readPhys(base, track);
    const b1 = this.readPhys(base + 1n, track);
    const b2 = this.readPhys(base + 2n, track);
    const b3 = this.readPhys(base + 3n, track);
    return (b0 | (b1 << 8) | (b2 << 16) | (b3 << 24)) >>> 0;
  }

  writeDwordLinear(linear: number | bigint, val: number, track: boolean = true): void {
    const base = typeof linear === 'bigint' ? linear : BigInt(Math.trunc(linear));
    const v = val >>> 0;
    for (let i = 0; i < 4; i++) {
      this.writePhys(base + BigInt(i), (v >>> (i * 8)) & 0xFF, track);
    }
  }

  readQwordLinear(linear: number | bigint, track: boolean = true): bigint {
    const base = typeof linear === 'bigint' ? linear : BigInt(Math.trunc(linear));
    let res = 0n;
    for (let i = 0; i < 8; i++) {
      const b = this.readPhys(base + BigInt(i), track);
      res |= BigInt(b) << BigInt(i * 8);
    }
    return BigInt.asUintN(64, res);
  }

  writeQwordLinear(linear: number | bigint, val: bigint, track: boolean = true): void {
    const base = typeof linear === 'bigint' ? linear : BigInt(Math.trunc(linear));
    const v = BigInt.asUintN(64, val);
    for (let i = 0; i < 8; i++) {
      const byteVal = Number((v >> BigInt(i * 8)) & 0xFFn);
      this.writePhys(base + BigInt(i), byteVal, track);
    }
  }

  getCellType(phys: number | bigint): CellType {
    const p = this.maskPhys(phys);
    let t = 0;
    if (p < this.size) {
      t = this.cellTypes[p];
    } else {
      const pageIdx = Math.floor(p / Memory.PAGE_SIZE);
      const page = this.highCellTypes.get(pageIdx);
      if (page) {
        const pageOff = p - pageIdx * Memory.PAGE_SIZE;
        t = page[pageOff];
      }
    }
    if (t === 1) return 'code';
    if (t === 2) return 'data';
    if (t === 3) return 'stack';
    return 'uninit';
  }

  setCellType(phys: number | bigint, type: CellType): void {
    const p = this.maskPhys(phys);
    let code = 0;
    if (type === 'code') code = 1;
    else if (type === 'data') code = 2;
    else if (type === 'stack') code = 3;

    if (p < this.size) {
      this.cellTypes[p] = code;
      return;
    }

    const pageIdx = Math.floor(p / Memory.PAGE_SIZE);
    const pageOff = p - pageIdx * Memory.PAGE_SIZE;
    let page = this.highCellTypes.get(pageIdx);
    if (!page) {
      if (code === 0) return;
      page = new Uint8Array(Memory.PAGE_SIZE);
      this.highCellTypes.set(pageIdx, page);
    }
    page[pageOff] = code;
  }

  loadBytes(seg: number, off: number | bigint, bytes: Uint8Array | number[], type: CellType = 'code'): void {
    const spec = getCpuSpec(this.arch);
    let currOff = typeof off === 'bigint' ? off : BigInt(Math.trunc(off));
    for (let i = 0; i < bytes.length; i++) {
      const phys = this.toPhys(seg, currOff);
      this.setByteRaw(phys, bytes[i]);
      this.setCellType(phys, type);
      if (spec.wordBits === 16 && !(seg === 0 && currOff >= 0x10000n)) {
        currOff = (currOff + 1n) & 0xFFFFn;
      } else {
        currOff = (currOff + 1n) & spec.addressMask;
      }
    }
  }
}
