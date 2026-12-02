import { Memory } from './memory.js';
import { KeyEvent, scanForAscii, modifierBit, SHIFT_CAPS } from './keyboard.js';

export type PortWriteCallback = (port: number, val: number, isWord: boolean) => void;
export type PortReadCallback = (port: number, val: number, isWord: boolean) => void;

/**
 * 1981 IBM PC (Model 5150) / 8086 Hardware I/O & Peripheral Modules Manager (0000h - FFFFh)
 * Authentically models:
 * - Intel 8259A PIC (0x20, 0x21): EOI, IMR
 * - Intel 8237A DMA Controller (0x02, 0x03, 0x0C, 0x83): 640 KB RAM DMA transfers for Sound & Disk
 * - Intel 8253 PIT (0x40 - 0x43): Timer counter, PC speaker, mode
 * - Intel 8255A PPI (0x60 - 0x63): Keyboard scancode, Speaker gate, DIP switches
 * - Sound Blaster DSP (0x220 - 0x22E): Audio module reading PCM samples from 640 KB RAM via DMA
 * - Diskette Controller / INT 13h Sector Storage: Reads/writes 512-byte sectors to/from 640 KB RAM
 * - Motorola 6845 CRTC (0x3D4, 0x3D5): CGA/VGA Cursor registers 14/15
 * - CGA/VGA Video Status (0x3DA): Vertical retrace (VSync) toggle
 * - National 8250 UART (0x3F8 - 0x3FD): COM1 serial status
 */
export class IOPortManager {
  private ports: Uint8Array = new Uint8Array(65536);
  /** BIOS klavye kuyruğu: her öğe (scancode << 8) | ascii — INT 16h AX biçimi. */
  private inputQueue: number[] = [];
  private mem?: Memory;

  // 8042/8255 klavye denetleyicisi: IRQ1 bekleyen tuş olayları ve port 60h mandalı
  private kbdPending: KeyEvent[] = [];
  private kbdLatched: KeyEvent | null = null;
  private kbdLatchedStored = true;
  /** 8259A PIC In-Service Register (bit n = IRQn servis ediliyor, EOI bekleniyor). */
  private picIsr = 0;

  // Hardware emulation internal states
  private pitCounter: number = 0xFFFF;
  private crtcIndex: number = 0;
  private crtcRegisters: Uint8Array = new Uint8Array(32);
  private cgaStatus: number = 0x08;

  // 8237A DMA Channel 1 (Sound Card 640 KB RAM DMA)
  private dmaFlipFlop: boolean = false;
  private dmaCh1Addr: number = 0x0500;
  private dmaCh1Count: number = 0x0000;
  private dmaCh1Page: number = 0x00;

  // Sound Blaster DSP (Ports 220h - 22Eh)
  private dspResetState: number = 0;
  private dspReadBuffer: number[] = [];
  private dspPendingCmd: number | null = null;
  private dspCmdBytes: number[] = [];
  public speakerEnabled: boolean = false;
  public lastAudioSamples: Uint8Array = new Uint8Array(0);

  // Disk Sector Storage (LBA -> 512-byte Uint8Array)
  private diskSectors: Map<number, Uint8Array> = new Map();

  public onPortWrite?: PortWriteCallback;
  public onPortRead?: PortReadCallback;

  constructor(mem?: Memory) {
    this.mem = mem;
    this.reset();
  }

  attachMemory(mem: Memory): void {
    this.mem = mem;
  }

  reset(): void {
    this.ports.fill(0);
    this.inputQueue = [];
    this.kbdPending = [];
    this.kbdLatched = null;
    this.kbdLatchedStored = true;
    this.picIsr = 0;
    this.pitCounter = 0xFFFF;
    this.crtcIndex = 0;
    this.crtcRegisters.fill(0);
    this.cgaStatus = 0x08;

    this.dmaFlipFlop = false;
    this.dmaCh1Addr = 0x0500;
    this.dmaCh1Count = 0x0000;
    this.dmaCh1Page = 0x00;

    this.dspResetState = 0;
    this.dspReadBuffer = [];
    this.dspPendingCmd = null;
    this.dspCmdBytes = [];
    this.speakerEnabled = false;
    this.lastAudioSamples = new Uint8Array(0);
    this.diskSectors.clear();

    // Authentic 1981 IBM PC default port states:
    // 8259A PIC: Port 21h (IMR - Interrupt Mask Register)
    this.ports[0x21] = 0xFC; // IRQ0 (Timer) & IRQ1 (Keyboard) unmasked

    // 8255 PPI:
    this.ports[0x60] = 0x00; // Keyboard data scancode
    this.ports[0x61] = 0x00; // Speaker gate off
    this.ports[0x62] = 0x2D; // Motherboard DIP switch (640K RAM, 80x25 color CGA, 1 floppy)
    this.ports[0x64] = 0x00;

    // Sound Blaster DSP status: Ready to receive commands
    this.ports[0x22C] = 0x00; // Bit 7 = 0 (Ready for write)
    this.ports[0x22E] = 0x00; // Bit 7 = 0 (No read data pending)

    // 6845 CRTC default cursor at (0,0)
    this.crtcRegisters[0x0E] = 0x00; // Cursor High
    this.crtcRegisters[0x0F] = 0x00; // Cursor Low

    // 8250 UART COM1:
    this.ports[0x3FD] = 0x60; // Line status: Transmitter ready / empty
  }

  /**
   * Terminal satır girişi / testler: karakterleri doğrudan BIOS klavye tamponuna
   * (inputQueue + BDA 0040:001Eh) yazar. Port 60h mandalı karakterin scancode'unu alır.
   */
  feedInput(data: string | number | number[]): void {
    const pushByte = (b: number) => {
      const ascii = b & 0xFF;
      const scan = scanForAscii(ascii);
      this.ports[0x60] = scan;
      this.enqueueBiosKey(ascii, scan);
    };

    if (typeof data === 'string') {
      for (let i = 0; i < data.length; i++) {
        pushByte(data.charCodeAt(i));
      }
    } else if (Array.isArray(data)) {
      for (const b of data) {
        pushByte(b);
      }
    } else {
      pushByte(data);
    }
  }

  /** BIOS tamponuna tek tuş (ASCII + scancode) ekler. */
  private enqueueBiosKey(ascii: number, scan: number): void {
    if (this.inputQueue.length >= 64) return; // tampon dolu (BIOS bip'i yerine yut)
    this.inputQueue.push(((scan & 0xFF) << 8) | (ascii & 0xFF));
    if (this.mem && this.mem.getMode() === 'pc') {
      this.mem.pushKeyboardBuffer(ascii, scan);
    }
  }

  // ---------------------------------------------------------------
  // Donanım klavyesi (IRQ1 → INT 09h)
  // ---------------------------------------------------------------

  /** Kullanıcı programı INT 09h vektörünü kendi rutinine yönlendirmiş mi? */
  hasUserKeyboardHandler(): boolean {
    if (!this.mem || this.mem.getMode() !== 'pc') return false;
    const ip = this.mem.readWord(0, 0x09 * 4, false);
    const cs = this.mem.readWord(0, 0x09 * 4 + 2, false);
    return cs !== 0xF000 && (cs !== 0 || ip !== 0);
  }

  /**
   * Fiziksel tuş basma/bırakma. Kullanıcının INT 09h rutini varsa olay IRQ1 olarak
   * kuyruğa girer (CPU IF=1 ve maske açıkken teslim eder); yoksa ROM BIOS'un INT 09h'si
   * gibi hemen işlenir: port 60h mandallanır, basılan tuş tampona yazılır.
   */
  keyEvent(ev: KeyEvent): void {
    if (this.hasUserKeyboardHandler()) {
      if (this.kbdPending.length < 32) this.kbdPending.push(ev);
      return;
    }
    this.latchKey(ev);
    this.biosKeyboardService();
  }

  hasPendingKeyIrq(): boolean {
    return this.kbdPending.length > 0;
  }

  /** IRQ1 teslimi: sıradaki olayı port 60h'ye mandallar. */
  takePendingKeyIrq(): KeyEvent | undefined {
    const ev = this.kbdPending.shift();
    if (ev) this.latchKey(ev);
    return ev;
  }

  private latchKey(ev: KeyEvent): void {
    this.kbdLatched = ev;
    this.kbdLatchedStored = false;
    this.ports[0x60] = (ev.scan & 0x7F) | (ev.release ? 0x80 : 0);
  }

  /**
   * ROM BIOS INT 09h rutini: port 60h'deki son tuşu işler (shift durumu BDA 0417h,
   * basılan tuşu klavye tamponuna yazar) ve IRQ1 için EOI gönderir.
   */
  biosKeyboardService(): void {
    const ev = this.kbdLatched;
    if (ev && !this.kbdLatchedStored) {
      this.kbdLatchedStored = true;
      const bit = modifierBit(ev.scan);
      const pc = !!this.mem && this.mem.getMode() === 'pc';
      let shiftFlags = pc ? this.mem!.readByte(0, 0x0417, false) : 0;
      if (bit) {
        shiftFlags = ev.release ? (shiftFlags & ~bit) : (shiftFlags | bit);
      } else if (ev.scan === 0x3A && !ev.release) {
        shiftFlags ^= SHIFT_CAPS;
      } else if (!ev.release) {
        this.enqueueBiosKey(ev.ascii, ev.scan);
      }
      if (pc) this.mem!.writeByte(0, 0x0417, shiftFlags & 0xFF, false);
    }
    this.picIsr &= ~0x02;
  }

  // ---------------------------------------------------------------
  // 8259A PIC
  // ---------------------------------------------------------------

  /** IRQ maskelenmemiş ve kendisi ya da daha öncelikli bir IRQ servis edilmiyor mu? */
  canDeliverIrq(irq: number): boolean {
    if (this.ports[0x21] & (1 << irq)) return false;
    const higherOrSame = (1 << (irq + 1)) - 1;
    return (this.picIsr & higherOrSame) === 0;
  }

  beginIrq(irq: number): void {
    this.picIsr |= 1 << irq;
  }

  /** Non-specific EOI: en yüksek öncelikli servis edilen IRQ'yu kapatır. */
  endOfInterrupt(irq?: number): void {
    if (irq !== undefined) { this.picIsr &= ~(1 << irq); return; }
    for (let i = 0; i < 8; i++) {
      if (this.picIsr & (1 << i)) { this.picIsr &= ~(1 << i); return; }
    }
  }

  getPicIsr(): number {
    return this.picIsr;
  }

  /**
   * Check if keyboard / input buffer has pending data
   */
  hasInput(): boolean {
    return this.inputQueue.length > 0;
  }

  /**
   * Consume next key from the BIOS buffer (ASCII byte) and advance BDA head
   */
  popInput(): number | undefined {
    const w = this.popKey();
    return w === undefined ? undefined : w & 0xFF;
  }

  /** Sıradaki tuşu (scancode << 8 | ascii) tüketir. */
  popKey(): number | undefined {
    const val = this.inputQueue.shift();
    if (val !== undefined && this.mem && this.mem.getMode() === 'pc') {
      this.mem.consumeKeyboardBuffer();
    }
    return val;
  }

  /**
   * Peek next ASCII byte without consuming
   */
  peekInput(): number | undefined {
    const w = this.inputQueue[0];
    return w === undefined ? undefined : w & 0xFF;
  }

  peekKey(): number | undefined {
    return this.inputQueue[0];
  }

  /**
   * Writes 512-byte sector from 640 KB Conventional RAM (seg:off) to Disk storage
   */
  writeSectorFromRam(mem: Memory, lba: number, seg: number, off: number): void {
    const sector = new Uint8Array(512);
    for (let i = 0; i < 512; i++) {
      sector[i] = mem.readByte(seg, (off + i) & 0xFFFF, true);
    }
    this.diskSectors.set(lba, sector);
  }

  /**
   * Reads 512-byte sector from Disk storage into 640 KB Conventional RAM (seg:off)
   */
  readSectorToRam(mem: Memory, lba: number, seg: number, off: number): void {
    const saved = this.diskSectors.get(lba);
    if (saved) {
      for (let i = 0; i < 512; i++) {
        mem.writeByte(seg, (off + i) & 0xFFFF, saved[i], true);
      }
    } else if (lba === 0) {
      // Default boot sector mirrors 0000:7C00h
      for (let i = 0; i < 512; i++) {
        const val = mem.readByte(0, 0x7C00 + i, false);
        mem.writeByte(seg, (off + i) & 0xFFFF, val, true);
      }
    } else {
      for (let i = 0; i < 512; i++) {
        mem.writeByte(seg, (off + i) & 0xFFFF, 0, true);
      }
    }
  }

  /**
   * Executes Sound Card 8237 DMA transfer from 640 KB Conventional RAM
   */
  triggerSoundDma(lengthOverride?: number): Uint8Array {
    if (!this.mem) return new Uint8Array(0);
    const totalBytes = lengthOverride !== undefined ? lengthOverride : (this.dmaCh1Count + 1);
    const physBase = ((this.dmaCh1Page & 0x0F) << 16) | (this.dmaCh1Addr & 0xFFFF);
    const count = Math.max(0, Math.min(totalBytes, 65536));
    const samples = new Uint8Array(count);

    for (let i = 0; i < count; i++) {
      const phys = (physBase + i) & 0xFFFFF;
      const seg = (phys >> 4) & 0xF000;
      const off = phys & 0xFFFF;
      samples[i] = this.mem.readByte(seg, off, true);
    }

    this.lastAudioSamples = samples;
    return samples;
  }

  /**
   * Gets current DMA Channel 1 physical address in 1 MB space
   */
  getDmaCh1PhysicalAddress(): number {
    return (((this.dmaCh1Page & 0x0F) << 16) | (this.dmaCh1Addr & 0xFFFF)) & 0xFFFFF;
  }

  /**
   * Read 8-bit byte from I/O port
   */
  readByte(port: number): number {
    port = port & 0xFFFF;
    let val: number;

    switch (port) {
      // 8237A DMA Channel 1 Address & Count
      case 0x02:
        val = !this.dmaFlipFlop ? (this.dmaCh1Addr & 0xFF) : ((this.dmaCh1Addr >> 8) & 0xFF);
        this.dmaFlipFlop = !this.dmaFlipFlop;
        break;
      case 0x03:
        val = !this.dmaFlipFlop ? (this.dmaCh1Count & 0xFF) : ((this.dmaCh1Count >> 8) & 0xFF);
        this.dmaFlipFlop = !this.dmaFlipFlop;
        break;
      case 0x83:
        val = this.dmaCh1Page;
        break;

      // 8259A PIC Command/Status (Port 20h)
      case 0x20:
        val = this.picIsr;
        break;

      // 8259A PIC Mask Register (Port 21h)
      case 0x21:
        val = this.ports[0x21];
        break;

      // 8253 PIT Channel 0 Counter (Port 40h) - cycles continuously at 1.19318 MHz
      case 0x40:
        this.pitCounter = (this.pitCounter - 1) & 0xFFFF;
        val = this.pitCounter & 0xFF;
        break;

      // 8253 PIT Channel 2 Counter (Port 42h) - PC Speaker
      case 0x42:
        val = this.ports[0x42];
        break;

      // 8255A PPI Port A: Keyboard Data Scancode (Port 60h)
      // Son mandallanan scancode (make veya break | 80h); okumak tamponu tüketmez
      case 0x60:
        val = this.ports[0x60];
        break;

      // 8255A PPI Port B: System Control & Speaker Gate (Port 61h)
      case 0x61:
        val = this.ports[0x61];
        break;

      // 8255A PPI Port C: Motherboard Configuration DIP Switches (Port 62h)
      case 0x62:
        val = this.ports[0x62] || 0x2D; // 640KB RAM, 80x25 Color CGA, 1 Floppy
        break;

      // Sound Blaster DSP Read Data (Port 22Ah)
      case 0x22A:
        if (this.dspReadBuffer.length > 0) {
          val = this.dspReadBuffer.shift()!;
          if (this.dspReadBuffer.length === 0) {
            this.ports[0x22E] = 0x00;
          }
        } else {
          val = this.ports[0x22A] || 0xAA;
        }
        break;

      // Sound Blaster DSP Write Buffer Status (Port 22Ch)
      case 0x22C:
        val = 0x00; // Bit 7 = 0 means DSP is ready to accept commands/data
        break;

      // Sound Blaster DSP Read Buffer Status / IRQ Ack (Port 22Eh)
      case 0x22E:
        val = this.dspReadBuffer.length > 0 ? 0x80 : 0x00;
        break;

      // 6845 CRTC Data Register (Port 3D5h)
      case 0x3D5:
        val = this.crtcRegisters[this.crtcIndex & 0x1F] || 0;
        break;

      // CGA/VGA Status Register (Port 3DAh)
      case 0x3DA:
        // Toggle bit 3 (Vertical Retrace / VSync) on read so raster waits don't deadlock
        this.cgaStatus ^= 0x08;
        val = this.cgaStatus;
        break;

      // 8250 UART COM1 Line Status (Port 3FDh)
      case 0x3FD:
        val = 0x60; // Transmitter empty, ready for next byte
        break;

      default:
        val = this.ports[port];
        break;
    }

    this.onPortRead?.(port, val, false);
    return val;
  }

  /**
   * Read 16-bit word from I/O port
   */
  readWord(port: number): number {
    const lo = this.readByte(port);
    const hi = this.readByte((port + 1) & 0xFFFF);
    const val = lo | (hi << 8);
    this.onPortRead?.(port, val, true);
    return val;
  }

  /**
   * Read 32-bit dword from I/O port
   */
  readDword(port: number): number {
    const b0 = this.readByte(port);
    const b1 = this.readByte((port + 1) & 0xFFFF);
    const b2 = this.readByte((port + 2) & 0xFFFF);
    const b3 = this.readByte((port + 3) & 0xFFFF);
    const val = (b0 | (b1 << 8) | (b2 << 16) | (b3 << 24)) >>> 0;
    this.onPortRead?.(port, val, true);
    return val;
  }

  /**
   * Write 8-bit byte to I/O port
   */
  writeByte(port: number, val: number): void {
    port = port & 0xFFFF;
    val = val & 0xFF;
    this.ports[port] = val;

    switch (port) {
      // 8237A DMA Channel 1 Base Address (Port 02h)
      case 0x02:
        if (!this.dmaFlipFlop) {
          this.dmaCh1Addr = (this.dmaCh1Addr & 0xFF00) | val;
        } else {
          this.dmaCh1Addr = (this.dmaCh1Addr & 0x00FF) | (val << 8);
        }
        this.dmaFlipFlop = !this.dmaFlipFlop;
        break;

      // 8237A DMA Channel 1 Count (Port 03h)
      case 0x03:
        if (!this.dmaFlipFlop) {
          this.dmaCh1Count = (this.dmaCh1Count & 0xFF00) | val;
        } else {
          this.dmaCh1Count = (this.dmaCh1Count & 0x00FF) | (val << 8);
        }
        this.dmaFlipFlop = !this.dmaFlipFlop;
        break;

      // 8237A DMA Clear Byte Pointer Flip-Flop (Port 0Ch)
      case 0x0C:
        this.dmaFlipFlop = false;
        break;

      // 8237A DMA Channel 1 Page Register (Port 83h)
      case 0x83:
        this.dmaCh1Page = val & 0x0F;
        break;

      // 8259A PIC (Port 20h): Writing 0x20 acknowledges EOI (End Of Interrupt)
      case 0x20:
        if (val === 0x20) {
          this.endOfInterrupt();
        } else if ((val & 0xF8) === 0x60) {
          this.endOfInterrupt(val & 0x07); // specific EOI
        }
        break;

      // Sound Blaster DSP Reset (Port 226h)
      case 0x226:
        if (val === 1) {
          this.dspResetState = 1;
        } else if (val === 0 && this.dspResetState === 1) {
          this.dspResetState = 0;
          this.dspReadBuffer = [0xAA]; // DSP Ready byte
          this.ports[0x22A] = 0xAA;
          this.ports[0x22E] = 0x80; // Data available
        }
        break;

      // Sound Blaster DSP Write Command / Data (Port 22Ch)
      case 0x22C:
        if (this.dspPendingCmd === null) {
          if (val === 0xD1) {
            this.speakerEnabled = true;
          } else if (val === 0xD3) {
            this.speakerEnabled = false;
          } else if (val === 0xE1) {
            // DSP Version 2.01
            this.dspReadBuffer.push(0x02, 0x01);
            this.ports[0x22E] = 0x80;
          } else if (val === 0x10 || val === 0x40 || val === 0x14 || val === 0x24) {
            this.dspPendingCmd = val;
            this.dspCmdBytes = [];
          }
        } else {
          this.dspCmdBytes.push(val);
          if (this.dspPendingCmd === 0x10 && this.dspCmdBytes.length === 1) {
            // Direct 8-bit DAC sample
            this.lastAudioSamples = new Uint8Array([this.dspCmdBytes[0]]);
            this.dspPendingCmd = null;
          } else if (this.dspPendingCmd === 0x40 && this.dspCmdBytes.length === 1) {
            // Set Time Constant (sample rate)
            this.dspPendingCmd = null;
          } else if ((this.dspPendingCmd === 0x14 || this.dspPendingCmd === 0x24) && this.dspCmdBytes.length === 2) {
            // 8-bit DMA PCM Playback: length = (lo | (hi << 8)) + 1
            const blockLen = (this.dspCmdBytes[0] | (this.dspCmdBytes[1] << 8)) + 1;
            this.triggerSoundDma(blockLen);
            this.dspPendingCmd = null;
          }
        }
        break;

      // 6845 CRTC Index Register (Port 3D4h)
      case 0x3D4:
        this.crtcIndex = val & 0x1F;
        break;

      // 6845 CRTC Data Register (Port 3D5h)
      case 0x3D5:
        this.crtcRegisters[this.crtcIndex & 0x1F] = val;
        break;
    }

    this.onPortWrite?.(port, val, false);
  }

  /**
   * Write 16-bit word to I/O port
   */
  writeWord(port: number, val: number): void {
    port = port & 0xFFFF;
    val = val & 0xFFFF;
    this.writeByte(port, val & 0xFF);
    this.writeByte((port + 1) & 0xFFFF, (val >> 8) & 0xFF);
    this.onPortWrite?.(port, val, true);
  }

  /**
   * Write 32-bit dword to I/O port
   */
  writeDword(port: number, val: number): void {
    port = port & 0xFFFF;
    val = val >>> 0;
    this.writeByte(port, val & 0xFF);
    this.writeByte((port + 1) & 0xFFFF, (val >>> 8) & 0xFF);
    this.writeByte((port + 2) & 0xFFFF, (val >>> 16) & 0xFF);
    this.writeByte((port + 3) & 0xFFFF, (val >>> 24) & 0xFF);
    this.onPortWrite?.(port, val, true);
  }

  /**
   * Gets current hardware cursor position from CRTC registers 14 and 15
   */
  getCrtcCursorOffset(): number {
    return (this.crtcRegisters[0x0E] << 8) | this.crtcRegisters[0x0F];
  }

  /**
   * Sets CRTC cursor registers 14 and 15
   */
  setCrtcCursorOffset(offset: number): void {
    this.crtcRegisters[0x0E] = (offset >> 8) & 0xFF;
    this.crtcRegisters[0x0F] = offset & 0xFF;
  }
}
