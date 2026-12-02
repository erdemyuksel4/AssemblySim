import { CpuArch, MemoryMode, getCpuSpec } from './isaSpec.js';
import { Memory, MemoryDiffEntry } from './memory.js';
import { Registers, RegisterState } from './registers.js';
import { Flags, FlagsState } from './flags.js';
import { Executor } from './executor.js';
import { IOPortManager } from './io.js';
import type { KeyEvent } from './keyboard.js';

export interface CpuStepInfo {
  halted: boolean;
  waitingForInput?: boolean;
  error?: string;
  ipBefore: number;
  ipAfter: number;
  ripBefore?: bigint;
  ripAfter?: bigint;
  changedRegs: string[];
  changedFlags: string[];
  memReads: number[];
  memWrites: number[];
  consoleText?: string;
}

export interface CpuHistoryEntry {
  regs: RegisterState;
  flags: FlagsState;
  memChanges: MemoryDiffEntry[];
  consoleLength: number;
}

const GPR_NAMES_64 = ['RAX', 'RCX', 'RDX', 'RBX', 'RSP', 'RBP', 'RSI', 'RDI', 'R8', 'R9', 'R10', 'R11', 'R12', 'R13', 'R14', 'R15'] as const;
const GPR_NAMES_32 = ['EAX', 'ECX', 'EDX', 'EBX', 'ESP', 'EBP', 'ESI', 'EDI', 'R8D', 'R9D', 'R10D', 'R11D', 'R12D', 'R13D', 'R14D', 'R15D'] as const;
const GPR_NAMES_16 = ['AX', 'CX', 'DX', 'BX', 'SP', 'BP', 'SI', 'DI', 'R8W', 'R9W', 'R10W', 'R11W', 'R12W', 'R13W', 'R14W', 'R15W'] as const;
const GPR_NAMES_8L = ['AL', 'CL', 'DL', 'BL', 'SPL', 'BPL', 'SIL', 'DIL', 'R8B', 'R9B', 'R10B', 'R11B', 'R12B', 'R13B', 'R14B', 'R15B'] as const;
const GPR_NAMES_8H = ['AH', 'CH', 'DH', 'BH'] as const;

export class CPU {
  readonly mem: Memory;
  readonly regs: Registers;
  readonly flags: Flags;
  readonly io: IOPortManager;
  private executor: Executor;

  private arch: CpuArch = '8086';
  private memoryMode: MemoryMode = 'pc';

  halted: boolean = false;
  lastError?: string;
  consoleBuffer: string = '';

  private history: CpuHistoryEntry[] = [];
  readonly maxHistory: number = 2000;

  constructor(arch: CpuArch = '8086', memoryMode: MemoryMode = 'pc') {
    this.arch = arch;
    this.mem = new Memory(memoryMode, arch);
    this.memoryMode = this.mem.getMode();
    this.regs = new Registers();
    this.flags = new Flags();
    this.io = new IOPortManager(this.mem);
    this.executor = new Executor(this.mem, this.regs, this.flags, this.io, arch);
    this.reset();
  }

  setArch(arch: CpuArch): void {
    this.arch = arch;
    this.mem.setArch(arch);
    this.executor.setArch(arch);
    this.reset();
  }

  getArch(): CpuArch {
    return this.arch;
  }

  setMemoryMode(mode: MemoryMode): void {
    this.mem.setMode(mode, false);
    // Memory always runs as a full IBM PC; keep CPU state in sync with it so
    // registers are never reset with 'basic' rules on top of PC memory.
    this.memoryMode = this.mem.getMode();
    this.reset();
  }

  getMemoryMode(): MemoryMode {
    return this.memoryMode;
  }

  feedInput(data: string | number | number[]): void {
    this.io.feedInput(data);
  }

  /** Fiziksel klavye olayı (basma/bırakma) → IRQ1 / BIOS INT 09h. */
  keyEvent(ev: KeyEvent): void {
    this.io.keyEvent(ev);
  }

  reset(): void {
    this.mem.setArch(this.arch);
    this.mem.setMode(this.memoryMode, false);
    this.mem.reset();
    this.regs.reset(this.arch, this.memoryMode);
    this.flags.setArch(this.arch);
    this.flags.reset();
    this.io.reset();
    this.executor.setArch(this.arch);
    this.executor.reset();
    this.halted = false;
    this.lastError = undefined;
    this.consoleBuffer = '';
    this.history = [];
  }

  /**
   * Simulates hardware Power-On Reset:
   * Motherboard controller initializes CPU at CS=FFFFh, IP=0000h (physical 0xFFFF0 Reset Vector),
   * which executes JMP FAR F000:E05B into ROM BIOS POST and boots via INT 19h.
   */
  powerOnReset(): void {
    this.reset();
    this.regs.cs = 0xFFFF;
    this.regs.ip = 0x0000;
  }

  // Load binary at CS:origin (default origin 0x0000)
  loadCOM(bytes: Uint8Array | number[], origin: number = 0x0000): void {
    this.reset();
    this.mem.loadBytes(this.regs.cs, origin, bytes, 'code');
    const wb = getCpuSpec(this.arch).wordBits;
    if (wb === 64) {
      this.regs.rip = BigInt(origin >>> 0);
    } else if (wb === 32) {
      this.regs.eip = origin >>> 0;
    } else {
      this.regs.ip = origin & 0xFFFF;
    }
  }

  private getCurrentIp(): number {
    const wb = getCpuSpec(this.arch).wordBits;
    if (wb === 64) return Number(this.regs.rip & 0xFFFFFFFFFFFFn);
    if (wb === 32) return this.regs.eip;
    return this.regs.ip;
  }

  // Single step execution
  step(): CpuStepInfo {
    if (this.halted || this.lastError) {
      const curIp = this.getCurrentIp();
      return {
        halted: this.halted,
        error: this.lastError,
        ipBefore: curIp,
        ipAfter: curIp,
        ripBefore: this.regs.rip,
        ripAfter: this.regs.rip,
        changedRegs: [],
        changedFlags: [],
        memReads: [],
        memWrites: [],
      };
    }

    // Capture state before step
    const oldRegs = this.regs.clone();
    const oldFlags = this.flags.clone();
    this.mem.clearAccessLogs();

    const ipBefore = this.getCurrentIp();
    const ripBefore = this.regs.rip;

    // Execute step
    const result = this.executor.executeStep();

    if (!result.waitingForInput && !result.error) {
      this.regs.tsc += 1n;
    }

    if (result.halted) this.halted = true;
    if (result.error) this.lastError = result.error;
    if (result.consoleText) {
      this.consoleBuffer += result.consoleText;
    }

    const spec = getCpuSpec(this.arch);
    const oldGprs = oldRegs.gprs!;

    // Collect changed registers
    const changedRegs: string[] = [];
    for (let i = 0; i < 8; i++) {
      const old16 = Number(oldGprs[i] & 0xFFFFn);
      const new16 = Number(this.regs.gprs[i] & 0xFFFFn);
      if (new16 !== old16) {
        changedRegs.push(GPR_NAMES_16[i]);
        if (i < 4) {
          if ((new16 & 0xFF) !== (old16 & 0xFF)) changedRegs.push(GPR_NAMES_8L[i]);
          if (((new16 >> 8) & 0xFF) !== ((old16 >> 8) & 0xFF)) changedRegs.push(GPR_NAMES_8H[i]);
        }
      }
      if (spec.wordBits >= 32) {
        const old32 = Number(oldGprs[i] & 0xFFFFFFFFn);
        const new32 = Number(this.regs.gprs[i] & 0xFFFFFFFFn);
        if (new32 !== old32) changedRegs.push(GPR_NAMES_32[i]);
      }
      if (spec.wordBits === 64) {
        if (this.regs.gprs[i] !== oldGprs[i]) changedRegs.push(GPR_NAMES_64[i]);
        if (i >= 4 && Number(this.regs.gprs[i] & 0xFFn) !== Number(oldGprs[i] & 0xFFn)) {
          changedRegs.push(GPR_NAMES_8L[i]);
        }
      }
    }

    if (spec.wordBits === 64) {
      for (let i = 8; i < 16; i++) {
        if (this.regs.gprs[i] !== oldGprs[i]) {
          changedRegs.push(GPR_NAMES_64[i]);
          if (Number(this.regs.gprs[i] & 0xFFFFFFFFn) !== Number(oldGprs[i] & 0xFFFFFFFFn)) {
            changedRegs.push(GPR_NAMES_32[i]);
          }
          if (Number(this.regs.gprs[i] & 0xFFFFn) !== Number(oldGprs[i] & 0xFFFFn)) {
            changedRegs.push(GPR_NAMES_16[i]);
          }
          if (Number(this.regs.gprs[i] & 0xFFn) !== Number(oldGprs[i] & 0xFFn)) {
            changedRegs.push(GPR_NAMES_8L[i]);
          }
        }
      }
    }

    if (this.regs.ip !== oldRegs.ip) changedRegs.push('IP');
    if (spec.wordBits >= 32 && this.regs.eip !== Number((oldRegs.rip ?? 0n) & 0xFFFFFFFFn)) {
      changedRegs.push('EIP');
    }
    if (spec.wordBits === 64 && this.regs.rip !== oldRegs.rip) {
      changedRegs.push('RIP');
    }

    if (this.regs.cs !== oldRegs.cs) changedRegs.push('CS');
    if (this.regs.ds !== oldRegs.ds) changedRegs.push('DS');
    if (this.regs.es !== oldRegs.es) changedRegs.push('ES');
    if (this.regs.ss !== oldRegs.ss) changedRegs.push('SS');
    if (spec.wordBits >= 32) {
      if (this.regs.fs !== oldRegs.fs) changedRegs.push('FS');
      if (this.regs.gs !== oldRegs.gs) changedRegs.push('GS');
      if (this.regs.cr0 !== oldRegs.cr0) changedRegs.push('CR0');
      if (this.regs.cr2 !== oldRegs.cr2) changedRegs.push('CR2');
      if (this.regs.cr3 !== oldRegs.cr3) changedRegs.push('CR3');
      if (this.regs.cr4 !== oldRegs.cr4) changedRegs.push('CR4');
    }

    // Collect changed flags
    const changedFlags: string[] = [];
    if (this.flags.cf !== oldFlags.cf) changedFlags.push('CF');
    if (this.flags.pf !== oldFlags.pf) changedFlags.push('PF');
    if (this.flags.af !== oldFlags.af) changedFlags.push('AF');
    if (this.flags.zf !== oldFlags.zf) changedFlags.push('ZF');
    if (this.flags.sf !== oldFlags.sf) changedFlags.push('SF');
    if (this.flags.tf !== oldFlags.tf) changedFlags.push('TF');
    if (this.flags.of !== oldFlags.of) changedFlags.push('OF');
    if (this.flags.df !== oldFlags.df) changedFlags.push('DF');
    if (this.flags.if !== oldFlags.if) changedFlags.push('IF');
    if (this.flags.iopl !== (oldFlags.iopl ?? 0)) changedFlags.push('IOPL');
    if (this.flags.nt !== (oldFlags.nt ?? false)) changedFlags.push('NT');
    if (this.flags.rf !== (oldFlags.rf ?? false)) changedFlags.push('RF');
    if (this.flags.vm !== (oldFlags.vm ?? false)) changedFlags.push('VM');
    if (this.flags.ac !== (oldFlags.ac ?? false)) changedFlags.push('AC');
    if (this.flags.id !== (oldFlags.id ?? false)) changedFlags.push('ID');

    // Collect memory writes
    const memWritesList = Array.from(this.mem.lastWrites);
    const memReadsList = Array.from(this.mem.lastReads);

    // Save history diff entry for Step Back (supports sparse high pages!)
    const memChanges: MemoryDiffEntry[] = [];
    for (const phys of memWritesList) {
      const oldVal = this.mem.lastWriteOldValues.get(phys) ?? 0;
      memChanges.push({
        physAddr: phys,
        oldVal,
        newVal: this.mem.getByteAtPhys(phys),
      });
    }

    if (this.history.length >= this.maxHistory) {
      this.history.shift();
    }
    this.history.push({
      regs: oldRegs,
      flags: oldFlags,
      memChanges,
      consoleLength: this.consoleBuffer.length,
    });

    const ipAfter = this.getCurrentIp();
    return {
      halted: this.halted,
      error: this.lastError,
      ipBefore,
      ipAfter,
      ripBefore,
      ripAfter: this.regs.rip,
      changedRegs,
      changedFlags,
      memReads: memReadsList,
      memWrites: memWritesList,
      consoleText: result.consoleText,
      waitingForInput: result.waitingForInput,
    };
  }

  // Step back to previous state
  get vfs() { return this.executor.vfs; }

  setFpuCoprocessor(enabled: boolean): void {
    this.executor.setFpuCoprocessor(enabled);
  }

  stepBack(): boolean {
    if (this.history.length === 0) return false;
    const entry = this.history.pop()!;

    // Restore registers and flags
    this.regs.restore(entry.regs);
    this.flags.restore(entry.flags);

    // Restore memory cells (works for both < 1MB and >= 1MB sparse pages)
    for (const change of entry.memChanges) {
      this.mem.writePhys(change.physAddr, change.oldVal);
    }

    // Restore console buffer
    this.consoleBuffer = this.consoleBuffer.slice(0, entry.consoleLength);

    this.halted = false;
    this.lastError = undefined;
    this.mem.clearAccessLogs();
    return true;
  }

  canStepBack(): boolean {
    return this.history.length > 0;
  }

  // Run for a given chunk of steps (for non-blocking UI run)
  runChunk(maxSteps: number): { stepsExecuted: number; halted: boolean; error?: string } {
    let steps = 0;
    while (steps < maxSteps && !this.halted && !this.lastError) {
      this.step();
      steps++;
    }
    return {
      stepsExecuted: steps,
      halted: this.halted,
      error: this.lastError,
    };
  }
}
