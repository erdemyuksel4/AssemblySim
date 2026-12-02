export type CpuArch = '8086' | '80186' | '80286' | '80386' | '80486' | 'pentium' | 'x86_64';
export type MemoryMode = 'basic' | 'pc';
export type AsmSyntax = 'masm' | 'tasm' | 'nasm' | 'gas';
export type SimLevel = 0 | 1 | 2;

export interface MemoryPartitionConfig {
  ivt: boolean;     // 0x00000 - 0x003FF
  bda: boolean;     // 0x00400 - 0x004FF
  vram: boolean;    // 0xA0000 - 0xBFFFF
  romBios: boolean; // 0xC0000 - 0xFFFFF
}

export interface CompilerSettings {
  strictSyntax: boolean;
  caseSensitiveLabels: boolean;
  defaultOrigin: number;
  autoOrg0: boolean;
}

export interface SyntaxSpec {
  id: AsmSyntax;
  label: string;
  shortLabel: string;
  description: string;
}

export const SYNTAX_SPECS: Record<AsmSyntax, SyntaxSpec> = {
  masm: {
    id: 'masm',
    label: 'MASM (Microsoft Macro Assembler)',
    shortLabel: 'MASM',
    description: '.MODEL, .DATA, .CODE, PROC/ENDP, OFFSET, PTR ve Intel sözdizimi',
  },
  tasm: {
    id: 'tasm',
    label: 'TASM (Borland Turbo Assembler)',
    shortLabel: 'TASM',
    description: 'Ideal/MASM uyumlu .MODEL, SEGMENT/ENDS, PROC/ENDP, OFFSET, PTR',
  },
  nasm: {
    id: 'nasm',
    label: 'NASM (Netwide Assembler)',
    shortLabel: 'NASM',
    description: 'BITS 16/32/64, SECTION, TIMES, $, $$, BYTE/WORD/DWORD [...] sözdizimi',
  },
  gas: {
    id: 'gas',
    label: 'GAS (GNU Assembler)',
    shortLabel: 'GAS',
    description: '.text, .data, .globl, .intel_syntax noprefix (32/64-bit)',
  },
};

export function getSupportedSyntaxesForCpu(arch: CpuArch): AsmSyntax[] {
  const spec = getCpuSpec(arch);
  if (spec.wordBits === 16) {
    return ['masm', 'tasm', 'nasm'];
  }
  if (spec.wordBits === 32) {
    return ['masm', 'tasm', 'nasm', 'gas'];
  }
  return ['nasm', 'masm', 'gas'];
}

export function getDefaultSyntaxForCpu(arch: CpuArch): AsmSyntax {
  const spec = getCpuSpec(arch);
  if (spec.wordBits === 64) return 'nasm';
  return 'masm';
}

export function isSyntaxSupportedForCpu(syntax: AsmSyntax, arch: CpuArch): boolean {
  return getSupportedSyntaxesForCpu(arch).includes(syntax);
}

export function getLevelPreset(level: SimLevel): MemoryPartitionConfig {
  if (level === 0) {
    return { ivt: false, bda: false, vram: false, romBios: false };
  }
  if (level === 1) {
    return { ivt: false, bda: false, vram: true, romBios: false };
  }
  return { ivt: true, bda: true, vram: true, romBios: true };
}

export function inferSimLevelFromPartitions(p: MemoryPartitionConfig): SimLevel | 'custom' {
  if (!p.ivt && !p.bda && !p.vram && !p.romBios) return 0;
  if (!p.ivt && !p.bda && p.vram && !p.romBios) return 1;
  if (p.ivt && p.bda && p.vram && p.romBios) return 2;
  return 'custom';
}

export const DEFAULT_COMPILER_SETTINGS: CompilerSettings = {
  strictSyntax: true,
  caseSensitiveLabels: false,
  defaultOrigin: 0x0100,
  autoOrg0: true,
};

export const CPU_ORDER: readonly CpuArch[] = [
  '8086',
  '80186',
  '80286',
  '80386',
  '80486',
  'pentium',
  'x86_64',
] as const;

export type CpuFeature =
  | 'FPU' | 'TSC' | 'MSR' | 'CX8' | 'CMOV'
  | 'MMX' | 'SSE' | 'SSE2' | 'SSE3' | 'SSSE3' | 'SSE4_1' | 'SSE4_2'
  | 'AVX' | 'AVX2' | 'FMA' | 'F16C' | 'BMI1' | 'BMI2'
  | 'POPCNT' | 'LZCNT' | 'MOVBE' | 'CMPXCHG16B' | 'RDRAND';

export interface CpuSpec {
  id: CpuArch;
  rank: number;
  label: string;
  shortBadge: string;
  year: number;
  wordBits: 16 | 32 | 64;
  addressBits: 20 | 24 | 32 | 48;
  addressMask: bigint;
  maxMemoryLabel: string;
  maxClockHz: number;
  maxClockLabel: string;
  defaultOrigin: number;
  defaultStackPtr: number;
  features: ReadonlySet<CpuFeature>;
  quirks: {
    shiftImm8: boolean;
    maskShiftCount: boolean;
    pushOriginalSp: boolean;
    udFaultOnInvalidOp: boolean;
    canonicalCheck64: boolean;
    zeroExtend32To64: boolean;
  };
}

export const CPU_SPECS: Record<CpuArch, CpuSpec> = {
  '8086': {
    id: '8086',
    rank: 0,
    label: 'Intel 8086 (1978 · 16-bit)',
    shortBadge: '8086 · 16-bit',
    year: 1978,
    wordBits: 16,
    addressBits: 20,
    addressMask: 0xFFFFFn,
    maxMemoryLabel: '1 MB (20-bit Real Mode)',
    maxClockHz: 10_000_000,
    maxClockLabel: '10 MHz',
    defaultOrigin: 0x0100,
    defaultStackPtr: 0xFFFE,
    features: new Set<CpuFeature>(['FPU']),
    quirks: {
      shiftImm8: false,
      maskShiftCount: false,
      pushOriginalSp: false,
      udFaultOnInvalidOp: false,
      canonicalCheck64: false,
      zeroExtend32To64: false,
    },
  },
  '80186': {
    id: '80186',
    rank: 1,
    label: 'Intel 80186 (1982 · 16-bit)',
    shortBadge: '80186 · 16-bit',
    year: 1982,
    wordBits: 16,
    addressBits: 20,
    addressMask: 0xFFFFFn,
    maxMemoryLabel: '1 MB (20-bit Real Mode)',
    maxClockHz: 25_000_000,
    maxClockLabel: '25 MHz',
    defaultOrigin: 0x0100,
    defaultStackPtr: 0xFFFE,
    features: new Set<CpuFeature>(['FPU']),
    quirks: {
      shiftImm8: true,
      maskShiftCount: true,
      pushOriginalSp: false,
      udFaultOnInvalidOp: true,
      canonicalCheck64: false,
      zeroExtend32To64: false,
    },
  },
  '80286': {
    id: '80286',
    rank: 2,
    label: 'Intel 80286 (1982 · 16-bit · 16MB)',
    shortBadge: '80286 · 16-bit',
    year: 1982,
    wordBits: 16,
    addressBits: 24,
    addressMask: 0xFFFFFFn,
    maxMemoryLabel: '16 MB (24-bit Adres Yolu)',
    maxClockHz: 20_000_000,
    maxClockLabel: '20 MHz',
    defaultOrigin: 0x0100,
    defaultStackPtr: 0xFFFE,
    features: new Set<CpuFeature>(['FPU']),
    quirks: {
      shiftImm8: true,
      maskShiftCount: true,
      pushOriginalSp: true,
      udFaultOnInvalidOp: true,
      canonicalCheck64: false,
      zeroExtend32To64: false,
    },
  },
  '80386': {
    id: '80386',
    rank: 3,
    label: 'Intel 80386DX (1985 · 32-bit IA-32)',
    shortBadge: '80386DX · 32-bit',
    year: 1985,
    wordBits: 32,
    addressBits: 32,
    addressMask: 0xFFFFFFFFn,
    maxMemoryLabel: '4 GB (32-bit IA-32 Flat)',
    maxClockHz: 33_000_000,
    maxClockLabel: '33 MHz',
    defaultOrigin: 0x1000,
    defaultStackPtr: 0x000FFFE0,
    features: new Set<CpuFeature>(['FPU']),
    quirks: {
      shiftImm8: true,
      maskShiftCount: true,
      pushOriginalSp: true,
      udFaultOnInvalidOp: true,
      canonicalCheck64: false,
      zeroExtend32To64: false,
    },
  },
  '80486': {
    id: '80486',
    rank: 4,
    label: 'Intel 80486DX (1989 · 32-bit IA-32)',
    shortBadge: '80486DX · 32-bit',
    year: 1989,
    wordBits: 32,
    addressBits: 32,
    addressMask: 0xFFFFFFFFn,
    maxMemoryLabel: '4 GB (32-bit IA-32 + Önbellek)',
    maxClockHz: 50_000_000,
    maxClockLabel: '50 MHz',
    defaultOrigin: 0x1000,
    defaultStackPtr: 0x000FFFE0,
    features: new Set<CpuFeature>(['FPU']),
    quirks: {
      shiftImm8: true,
      maskShiftCount: true,
      pushOriginalSp: true,
      udFaultOnInvalidOp: true,
      canonicalCheck64: false,
      zeroExtend32To64: false,
    },
  },
  'pentium': {
    id: 'pentium',
    rank: 5,
    label: 'Intel Pentium / P6 (1993 · 32-bit)',
    shortBadge: 'Pentium · 32-bit',
    year: 1993,
    wordBits: 32,
    addressBits: 32,
    addressMask: 0xFFFFFFFFn,
    maxMemoryLabel: '4 GB (32-bit Süperskaler)',
    maxClockHz: 200_000_000,
    maxClockLabel: '200 MHz',
    defaultOrigin: 0x1000,
    defaultStackPtr: 0x000FFFE0,
    features: new Set<CpuFeature>(['FPU', 'TSC', 'MSR', 'CX8', 'CMOV', 'MMX', 'SSE']),
    quirks: {
      shiftImm8: true,
      maskShiftCount: true,
      pushOriginalSp: true,
      udFaultOnInvalidOp: true,
      canonicalCheck64: false,
      zeroExtend32To64: false,
    },
  },
  'x86_64': {
    id: 'x86_64',
    rank: 6,
    label: 'Modern x86-64 (2003+ · 64-bit)',
    shortBadge: 'x86-64 · 64-bit',
    year: 2003,
    wordBits: 64,
    addressBits: 48,
    addressMask: 0xFFFFFFFFFFFFn,
    maxMemoryLabel: '256 TB (48-bit Kanonik Long Mode)',
    maxClockHz: 3_000_000_000,
    maxClockLabel: '3 GHz',
    defaultOrigin: 0x1000,
    defaultStackPtr: 0x000FFFE0,
    features: new Set<CpuFeature>([
      'FPU', 'TSC', 'MSR', 'CX8', 'CMOV',
      'MMX', 'SSE', 'SSE2', 'SSE3', 'SSSE3', 'SSE4_1', 'SSE4_2',
      'AVX', 'AVX2', 'FMA', 'F16C', 'BMI1', 'BMI2',
      'POPCNT', 'LZCNT', 'MOVBE', 'CMPXCHG16B', 'RDRAND',
    ]),
    quirks: {
      shiftImm8: true,
      maskShiftCount: true,
      pushOriginalSp: true,
      udFaultOnInvalidOp: true,
      canonicalCheck64: true,
      zeroExtend32To64: true,
    },
  },
};

export function getCpuSpec(arch?: CpuArch): CpuSpec {
  if (!arch || !(arch in CPU_SPECS)) {
    return CPU_SPECS['8086'];
  }
  return CPU_SPECS[arch];
}

export function isCpuAtLeast(active: CpuArch, minRequired: CpuArch): boolean {
  return getCpuSpec(active).rank >= getCpuSpec(minRequired).rank;
}

export function hasCpuFeature(arch: CpuArch, feature: CpuFeature): boolean {
  return getCpuSpec(arch).features.has(feature);
}

interface InstructionRule {
  minCpu: CpuArch;
  removedIn64?: boolean;
}

const CONDITION_SUFFIXES = [
  'O', 'NO',
  'B', 'NAE', 'C',
  'NB', 'AE', 'NC',
  'E', 'Z',
  'NE', 'NZ',
  'BE', 'NA',
  'NBE', 'A',
  'S', 'NS',
  'P', 'PE',
  'NP', 'PO',
  'L', 'NGE',
  'NL', 'GE',
  'LE', 'NG',
  'NLE', 'G',
] as const;

const INSTRUCTION_RULES: Record<string, InstructionRule> = {
  // --- Intel 8086 Base ISA (1978) ---
  MOV: { minCpu: '8086' },
  XCHG: { minCpu: '8086' },
  LEA: { minCpu: '8086' },
  LDS: { minCpu: '8086', removedIn64: true },
  LES: { minCpu: '8086', removedIn64: true },
  PUSH: { minCpu: '8086' },
  POP: { minCpu: '8086' },
  PUSHF: { minCpu: '8086' },
  POPF: { minCpu: '8086' },
  LAHF: { minCpu: '8086' },
  SAHF: { minCpu: '8086' },
  XLAT: { minCpu: '8086' },
  XLATB: { minCpu: '8086' },
  IN: { minCpu: '8086' },
  OUT: { minCpu: '8086' },

  ADD: { minCpu: '8086' },
  ADC: { minCpu: '8086' },
  SUB: { minCpu: '8086' },
  SBB: { minCpu: '8086' },
  CMP: { minCpu: '8086' },
  INC: { minCpu: '8086' },
  DEC: { minCpu: '8086' },
  NEG: { minCpu: '8086' },
  MUL: { minCpu: '8086' },
  IMUL: { minCpu: '8086' },
  DIV: { minCpu: '8086' },
  IDIV: { minCpu: '8086' },
  CBW: { minCpu: '8086' },
  CWD: { minCpu: '8086' },

  DAA: { minCpu: '8086', removedIn64: true },
  DAS: { minCpu: '8086', removedIn64: true },
  AAA: { minCpu: '8086', removedIn64: true },
  AAS: { minCpu: '8086', removedIn64: true },
  AAM: { minCpu: '8086', removedIn64: true },
  AAD: { minCpu: '8086', removedIn64: true },

  AND: { minCpu: '8086' },
  OR: { minCpu: '8086' },
  XOR: { minCpu: '8086' },
  NOT: { minCpu: '8086' },
  TEST: { minCpu: '8086' },
  SHL: { minCpu: '8086' },
  SAL: { minCpu: '8086' },
  SHR: { minCpu: '8086' },
  SAR: { minCpu: '8086' },
  ROL: { minCpu: '8086' },
  ROR: { minCpu: '8086' },
  RCL: { minCpu: '8086' },
  RCR: { minCpu: '8086' },

  JMP: { minCpu: '8086' },
  CALL: { minCpu: '8086' },
  RET: { minCpu: '8086' },
  RETN: { minCpu: '8086' },
  RETF: { minCpu: '8086' },
  JCXZ: { minCpu: '8086', removedIn64: true },
  LOOP: { minCpu: '8086' },
  LOOPE: { minCpu: '8086' },
  LOOPZ: { minCpu: '8086' },
  LOOPNE: { minCpu: '8086' },
  LOOPNZ: { minCpu: '8086' },
  INT: { minCpu: '8086' },
  INT3: { minCpu: '8086' },
  INTO: { minCpu: '8086', removedIn64: true },
  IRET: { minCpu: '8086' },

  MOVSB: { minCpu: '8086' },
  MOVSW: { minCpu: '8086' },
  STOSB: { minCpu: '8086' },
  STOSW: { minCpu: '8086' },
  LODSB: { minCpu: '8086' },
  LODSW: { minCpu: '8086' },
  CMPSB: { minCpu: '8086' },
  CMPSW: { minCpu: '8086' },
  SCASB: { minCpu: '8086' },
  SCASW: { minCpu: '8086' },
  REP: { minCpu: '8086' },
  REPE: { minCpu: '8086' },
  REPZ: { minCpu: '8086' },
  REPNE: { minCpu: '8086' },
  REPNZ: { minCpu: '8086' },

  CLC: { minCpu: '8086' },
  STC: { minCpu: '8086' },
  CMC: { minCpu: '8086' },
  CLD: { minCpu: '8086' },
  STD: { minCpu: '8086' },
  CLI: { minCpu: '8086' },
  STI: { minCpu: '8086' },
  NOP: { minCpu: '8086' },
  HLT: { minCpu: '8086' },
  WAIT: { minCpu: '8086' },
  FWAIT: { minCpu: '8086' },
  LOCK: { minCpu: '8086' },

  // --- Intel 80186 Additions (1982) ---
  PUSHA: { minCpu: '80186', removedIn64: true },
  POPA: { minCpu: '80186', removedIn64: true },
  BOUND: { minCpu: '80186', removedIn64: true },
  ENTER: { minCpu: '80186' },
  LEAVE: { minCpu: '80186' },
  INSB: { minCpu: '80186' },
  INSW: { minCpu: '80186' },
  OUTSB: { minCpu: '80186' },
  OUTSW: { minCpu: '80186' },

  // --- Intel 80286 Additions (1982) ---
  CLTS: { minCpu: '80286' },
  LGDT: { minCpu: '80286' },
  SGDT: { minCpu: '80286' },
  LIDT: { minCpu: '80286' },
  SIDT: { minCpu: '80286' },
  LLDT: { minCpu: '80286' },
  SLDT: { minCpu: '80286' },
  LTR: { minCpu: '80286' },
  STR: { minCpu: '80286' },
  SMSW: { minCpu: '80286' },
  LMSW: { minCpu: '80286' },
  ARPL: { minCpu: '80286', removedIn64: true },
  LAR: { minCpu: '80286' },
  LSL: { minCpu: '80286' },
  VERR: { minCpu: '80286' },
  VERW: { minCpu: '80286' },

  // --- Intel 80386DX Additions (1985) ---
  MOVZX: { minCpu: '80386' },
  MOVSX: { minCpu: '80386' },
  CWDE: { minCpu: '80386' },
  CDQ: { minCpu: '80386' },
  PUSHAD: { minCpu: '80386', removedIn64: true },
  POPAD: { minCpu: '80386', removedIn64: true },
  PUSHFD: { minCpu: '80386', removedIn64: true },
  POPFD: { minCpu: '80386', removedIn64: true },
  IRETD: { minCpu: '80386' },
  MOVSD: { minCpu: '80386' },
  STOSD: { minCpu: '80386' },
  LODSD: { minCpu: '80386' },
  CMPSD: { minCpu: '80386' },
  SCASD: { minCpu: '80386' },
  INSD: { minCpu: '80386' },
  OUTSD: { minCpu: '80386' },
  SHLD: { minCpu: '80386' },
  SHRD: { minCpu: '80386' },
  BT: { minCpu: '80386' },
  BTS: { minCpu: '80386' },
  BTR: { minCpu: '80386' },
  BTC: { minCpu: '80386' },
  BSF: { minCpu: '80386' },
  BSR: { minCpu: '80386' },
  JECXZ: { minCpu: '80386' },
  LFS: { minCpu: '80386' },
  LGS: { minCpu: '80386' },
  LSS: { minCpu: '80386' },

  // --- Intel 80486DX Additions (1989) ---
  BSWAP: { minCpu: '80486' },
  CMPXCHG: { minCpu: '80486' },
  XADD: { minCpu: '80486' },
  INVD: { minCpu: '80486' },
  WBINVD: { minCpu: '80486' },
  INVLPG: { minCpu: '80486' },

  // --- Intel Pentium / P6 Additions (1993) ---
  CPUID: { minCpu: 'pentium' },
  RDTSC: { minCpu: 'pentium' },
  CMPXCHG8B: { minCpu: 'pentium' },
  RDMSR: { minCpu: 'pentium' },
  WRMSR: { minCpu: 'pentium' },
  UD2: { minCpu: 'pentium' },

  // --- Modern x86-64 Additions (2003+) ---
  MOVABS: { minCpu: 'x86_64' },
  MOVSXD: { minCpu: 'x86_64' },
  CDQE: { minCpu: 'x86_64' },
  CQO: { minCpu: 'x86_64' },
  MOVSQ: { minCpu: 'x86_64' },
  STOSQ: { minCpu: 'x86_64' },
  LODSQ: { minCpu: 'x86_64' },
  CMPSQ: { minCpu: 'x86_64' },
  SCASQ: { minCpu: 'x86_64' },
  PUSHFQ: { minCpu: 'x86_64' },
  POPFQ: { minCpu: 'x86_64' },
  IRETQ: { minCpu: 'x86_64' },
  JRCXZ: { minCpu: 'x86_64' },
  SYSCALL: { minCpu: 'x86_64' },
  SYSRET: { minCpu: 'x86_64' },
  CMPXCHG16B: { minCpu: 'x86_64' },

  // --- x87 FPU (8087 / 80287 / 80387 / P6 / SSE3) ---
  FADD: { minCpu: '8086' }, FADDP: { minCpu: '8086' }, FIADD: { minCpu: '8086' },
  FSUB: { minCpu: '8086' }, FSUBP: { minCpu: '8086' }, FSUBR: { minCpu: '8086' }, FSUBRP: { minCpu: '8086' }, FISUB: { minCpu: '8086' }, FISUBR: { minCpu: '8086' },
  FMUL: { minCpu: '8086' }, FMULP: { minCpu: '8086' }, FIMUL: { minCpu: '8086' },
  FDIV: { minCpu: '8086' }, FDIVP: { minCpu: '8086' }, FDIVR: { minCpu: '8086' }, FDIVRP: { minCpu: '8086' }, FIDIV: { minCpu: '8086' }, FIDIVR: { minCpu: '8086' },
  FCOM: { minCpu: '8086' }, FCOMP: { minCpu: '8086' }, FCOMPP: { minCpu: '8086' }, FICOM: { minCpu: '8086' }, FICOMP: { minCpu: '8086' },
  FTST: { minCpu: '8086' }, FXAM: { minCpu: '8086' },
  FLD: { minCpu: '8086' }, FILD: { minCpu: '8086' }, FBLD: { minCpu: '8086' },
  FST: { minCpu: '8086' }, FSTP: { minCpu: '8086' }, FIST: { minCpu: '8086' }, FISTP: { minCpu: '8086' }, FBSTP: { minCpu: '8086' },
  FXCH: { minCpu: '8086' },
  FLD1: { minCpu: '8086' }, FLDL2T: { minCpu: '8086' }, FLDL2E: { minCpu: '8086' }, FLDPI: { minCpu: '8086' },
  FLDLG2: { minCpu: '8086' }, FLDLN2: { minCpu: '8086' }, FLDZ: { minCpu: '8086' },
  FCHS: { minCpu: '8086' }, FABS: { minCpu: '8086' }, FSCALE: { minCpu: '8086' }, FRNDINT: { minCpu: '8086' },
  FXTRACT: { minCpu: '8086' }, FPREM: { minCpu: '8086' }, FSQRT: { minCpu: '8086' },
  F2XM1: { minCpu: '8086' }, FYL2X: { minCpu: '8086' }, FPTAN: { minCpu: '8086' }, FPATAN: { minCpu: '8086' }, FYL2XP1: { minCpu: '8086' },
  FINCSTP: { minCpu: '8086' }, FDECSTP: { minCpu: '8086' }, FFREE: { minCpu: '8086' }, FFREEP: { minCpu: '8086' },
  FNOP: { minCpu: '8086' }, FINIT: { minCpu: '8086' }, FNINIT: { minCpu: '8086' },
  FCLEX: { minCpu: '8086' }, FNCLEX: { minCpu: '8086' },
  FSTCW: { minCpu: '8086' }, FNSTCW: { minCpu: '8086' }, FLDCW: { minCpu: '8086' },
  FSTSW: { minCpu: '8086' }, FNSTSW: { minCpu: '8086' },
  FLDENV: { minCpu: '8086' }, FSTENV: { minCpu: '8086' }, FNSTENV: { minCpu: '8086' },
  FSAVE: { minCpu: '8086' }, FNSAVE: { minCpu: '8086' }, FRSTOR: { minCpu: '8086' },
  FENI: { minCpu: '8086' }, FNENI: { minCpu: '8086' }, FDISI: { minCpu: '8086' }, FNDISI: { minCpu: '8086' },
  ESC: { minCpu: '8086' },
  FSETPM: { minCpu: '80286' }, FNSETPM: { minCpu: '80286' },
  FSIN: { minCpu: '80386' }, FCOS: { minCpu: '80386' }, FSINCOS: { minCpu: '80386' },
  FPREM1: { minCpu: '80386' }, FUCOM: { minCpu: '80386' }, FUCOMP: { minCpu: '80386' }, FUCOMPP: { minCpu: '80386' },
  FCOMI: { minCpu: 'pentium' }, FCOMIP: { minCpu: 'pentium' }, FUCOMI: { minCpu: 'pentium' }, FUCOMIP: { minCpu: 'pentium' },
  FCMOVB: { minCpu: 'pentium' }, FCMOVE: { minCpu: 'pentium' }, FCMOVBE: { minCpu: 'pentium' }, FCMOVU: { minCpu: 'pentium' },
  FCMOVNB: { minCpu: 'pentium' }, FCMOVNE: { minCpu: 'pentium' }, FCMOVNBE: { minCpu: 'pentium' }, FCMOVNU: { minCpu: 'pentium' },
  FCMOVAE: { minCpu: 'pentium' }, FCMOVZ: { minCpu: 'pentium' }, FCMOVNZ: { minCpu: 'pentium' }, FCMOVA: { minCpu: 'pentium' }, FCMOVNA: { minCpu: 'pentium' },
  FISTTP: { minCpu: 'x86_64' },

  // --- MMX & SSE (Pentium+) ---
  EMMS: { minCpu: 'pentium' }, SFENCE: { minCpu: 'pentium' },
  LDMXCSR: { minCpu: 'pentium' }, STMXCSR: { minCpu: 'pentium' },
  MOVD: { minCpu: 'pentium' }, MOVQ: { minCpu: 'pentium' },
  PACKSSWB: { minCpu: 'pentium' }, PACKSSDW: { minCpu: 'pentium' }, PACKUSWB: { minCpu: 'pentium' },
  PUNPCKHBW: { minCpu: 'pentium' }, PUNPCKHWD: { minCpu: 'pentium' }, PUNPCKHDQ: { minCpu: 'pentium' },
  PUNPCKLBW: { minCpu: 'pentium' }, PUNPCKLWD: { minCpu: 'pentium' }, PUNPCKLDQ: { minCpu: 'pentium' },
  PADDB: { minCpu: 'pentium' }, PADDW: { minCpu: 'pentium' }, PADDD: { minCpu: 'pentium' },
  PADDSB: { minCpu: 'pentium' }, PADDSW: { minCpu: 'pentium' }, PADDUSB: { minCpu: 'pentium' }, PADDUSW: { minCpu: 'pentium' },
  PSUBB: { minCpu: 'pentium' }, PSUBW: { minCpu: 'pentium' }, PSUBD: { minCpu: 'pentium' },
  PSUBSB: { minCpu: 'pentium' }, PSUBSW: { minCpu: 'pentium' }, PSUBUSB: { minCpu: 'pentium' }, PSUBUSW: { minCpu: 'pentium' },
  PMULLW: { minCpu: 'pentium' }, PMULHW: { minCpu: 'pentium' }, PMULHUW: { minCpu: 'pentium' }, PMADDWD: { minCpu: 'pentium' },
  PAND: { minCpu: 'pentium' }, PANDN: { minCpu: 'pentium' }, POR: { minCpu: 'pentium' }, PXOR: { minCpu: 'pentium' },
  PCMPEQB: { minCpu: 'pentium' }, PCMPEQW: { minCpu: 'pentium' }, PCMPEQD: { minCpu: 'pentium' },
  PCMPGTB: { minCpu: 'pentium' }, PCMPGTW: { minCpu: 'pentium' }, PCMPGTD: { minCpu: 'pentium' },
  PSLLW: { minCpu: 'pentium' }, PSLLD: { minCpu: 'pentium' }, PSLLQ: { minCpu: 'pentium' },
  PSRLW: { minCpu: 'pentium' }, PSRLD: { minCpu: 'pentium' }, PSRLQ: { minCpu: 'pentium' },
  PSRAW: { minCpu: 'pentium' }, PSRAD: { minCpu: 'pentium' },
  PAVGB: { minCpu: 'pentium' }, PAVGW: { minCpu: 'pentium' },
  PMAXUB: { minCpu: 'pentium' }, PMAXSW: { minCpu: 'pentium' }, PMINUB: { minCpu: 'pentium' }, PMINSW: { minCpu: 'pentium' },
  PSADBW: { minCpu: 'pentium' }, PSHUFW: { minCpu: 'pentium' }, PINSRW: { minCpu: 'pentium' }, PEXTRW: { minCpu: 'pentium' }, PMOVMSKB: { minCpu: 'pentium' },
  MOVAPS: { minCpu: 'pentium' }, MOVUPS: { minCpu: 'pentium' }, MOVSS: { minCpu: 'pentium' },
  MOVLPS: { minCpu: 'pentium' }, MOVHPS: { minCpu: 'pentium' }, MOVMSKPS: { minCpu: 'pentium' },
  ADDPS: { minCpu: 'pentium' }, ADDSS: { minCpu: 'pentium' }, SUBPS: { minCpu: 'pentium' }, SUBSS: { minCpu: 'pentium' },
  MULPS: { minCpu: 'pentium' }, MULSS: { minCpu: 'pentium' }, DIVPS: { minCpu: 'pentium' }, DIVSS: { minCpu: 'pentium' },
  SQRTPS: { minCpu: 'pentium' }, SQRTSS: { minCpu: 'pentium' }, RCPPS: { minCpu: 'pentium' }, RCPSS: { minCpu: 'pentium' },
  RSQRTPS: { minCpu: 'pentium' }, RSQRTSS: { minCpu: 'pentium' }, MINPS: { minCpu: 'pentium' }, MINSS: { minCpu: 'pentium' },
  MAXPS: { minCpu: 'pentium' }, MAXSS: { minCpu: 'pentium' },
  ANDPS: { minCpu: 'pentium' }, ANDNPS: { minCpu: 'pentium' }, ORPS: { minCpu: 'pentium' }, XORPS: { minCpu: 'pentium' },
  CMPPS: { minCpu: 'pentium' }, CMPSS: { minCpu: 'pentium' }, COMISS: { minCpu: 'pentium' }, UCOMISS: { minCpu: 'pentium' },
  SHUFPS: { minCpu: 'pentium' }, UNPCKLPS: { minCpu: 'pentium' }, UNPCKHPS: { minCpu: 'pentium' },
  CVTSI2SS: { minCpu: 'pentium' }, CVTSS2SI: { minCpu: 'pentium' }, CVTTSS2SI: { minCpu: 'pentium' },

  // --- SSE2 / SSE3 / SSSE3 / SSE4.1 / SSE4.2 (x86-64+) ---
  LFENCE: { minCpu: 'x86_64' }, MFENCE: { minCpu: 'x86_64' }, PAUSE: { minCpu: 'x86_64' },
  PADDQ: { minCpu: 'x86_64' }, PSUBQ: { minCpu: 'x86_64' },
  MOVAPD: { minCpu: 'x86_64' }, MOVUPD: { minCpu: 'x86_64' },
  MOVDQA: { minCpu: 'x86_64' }, MOVDQU: { minCpu: 'x86_64' }, MOVMSKPD: { minCpu: 'x86_64' },
  ADDPD: { minCpu: 'x86_64' }, ADDSD: { minCpu: 'x86_64' }, SUBPD: { minCpu: 'x86_64' }, SUBSD: { minCpu: 'x86_64' },
  MULPD: { minCpu: 'x86_64' }, MULSD: { minCpu: 'x86_64' }, DIVPD: { minCpu: 'x86_64' }, DIVSD: { minCpu: 'x86_64' },
  SQRTPD: { minCpu: 'x86_64' }, SQRTSD: { minCpu: 'x86_64' }, MINPD: { minCpu: 'x86_64' }, MINSD: { minCpu: 'x86_64' },
  MAXPD: { minCpu: 'x86_64' }, MAXSD: { minCpu: 'x86_64' },
  ANDPD: { minCpu: 'x86_64' }, ANDNPD: { minCpu: 'x86_64' }, ORPD: { minCpu: 'x86_64' }, XORPD: { minCpu: 'x86_64' },
  CMPPD: { minCpu: 'x86_64' }, COMISD: { minCpu: 'x86_64' }, UCOMISD: { minCpu: 'x86_64' },
  SHUFPD: { minCpu: 'x86_64' }, UNPCKLPD: { minCpu: 'x86_64' }, UNPCKHPD: { minCpu: 'x86_64' },
  CVTSI2SD: { minCpu: 'x86_64' }, CVTSD2SI: { minCpu: 'x86_64' }, CVTTSD2SI: { minCpu: 'x86_64' },
  CVTSS2SD: { minCpu: 'x86_64' }, CVTSD2SS: { minCpu: 'x86_64' }, CVTPS2PD: { minCpu: 'x86_64' }, CVTPD2PS: { minCpu: 'x86_64' },
  CVTDQ2PS: { minCpu: 'x86_64' }, CVTPS2DQ: { minCpu: 'x86_64' }, CVTTPS2DQ: { minCpu: 'x86_64' },
  CVTDQ2PD: { minCpu: 'x86_64' }, CVTPD2DQ: { minCpu: 'x86_64' }, CVTTPD2DQ: { minCpu: 'x86_64' },
  PMULUDQ: { minCpu: 'x86_64' }, PUNPCKLQDQ: { minCpu: 'x86_64' }, PUNPCKHQDQ: { minCpu: 'x86_64' },
  PSHUFD: { minCpu: 'x86_64' }, PSHUFHW: { minCpu: 'x86_64' }, PSHUFLW: { minCpu: 'x86_64' },
  PSLLDQ: { minCpu: 'x86_64' }, PSRLDQ: { minCpu: 'x86_64' },
  HADDPS: { minCpu: 'x86_64' }, HADDPD: { minCpu: 'x86_64' }, HSUBPS: { minCpu: 'x86_64' }, HSUBPD: { minCpu: 'x86_64' },
  ADDSUBPS: { minCpu: 'x86_64' }, ADDSUBPD: { minCpu: 'x86_64' }, MOVSHDUP: { minCpu: 'x86_64' }, MOVSLDUP: { minCpu: 'x86_64' }, MOVDDUP: { minCpu: 'x86_64' }, LDDQU: { minCpu: 'x86_64' },
  PSHUFB: { minCpu: 'x86_64' }, PHADDW: { minCpu: 'x86_64' }, PHADDD: { minCpu: 'x86_64' }, PHSUBW: { minCpu: 'x86_64' }, PHSUBD: { minCpu: 'x86_64' },
  PMADDUBSW: { minCpu: 'x86_64' }, PABSB: { minCpu: 'x86_64' }, PABSW: { minCpu: 'x86_64' }, PABSD: { minCpu: 'x86_64' }, PALIGNR: { minCpu: 'x86_64' },
  PMULLD: { minCpu: 'x86_64' }, PMULDQ: { minCpu: 'x86_64' }, PCMPEQQ: { minCpu: 'x86_64' },
  PMINSB: { minCpu: 'x86_64' }, PMINSD: { minCpu: 'x86_64' }, PMINUW: { minCpu: 'x86_64' }, PMINUD: { minCpu: 'x86_64' },
  PMAXSB: { minCpu: 'x86_64' }, PMAXSD: { minCpu: 'x86_64' }, PMAXUW: { minCpu: 'x86_64' }, PMAXUD: { minCpu: 'x86_64' },
  PTEST: { minCpu: 'x86_64' }, DPPS: { minCpu: 'x86_64' }, DPPD: { minCpu: 'x86_64' },
  ROUNDPS: { minCpu: 'x86_64' }, ROUNDPD: { minCpu: 'x86_64' }, ROUNDSS: { minCpu: 'x86_64' }, ROUNDSD: { minCpu: 'x86_64' },
  BLENDPS: { minCpu: 'x86_64' }, BLENDPD: { minCpu: 'x86_64' }, PBLENDW: { minCpu: 'x86_64' },
  PINSRB: { minCpu: 'x86_64' }, PINSRD: { minCpu: 'x86_64' }, PEXTRB: { minCpu: 'x86_64' }, PEXTRD: { minCpu: 'x86_64' }, PCMPGTQ: { minCpu: 'x86_64' },

  // --- AVX / AVX2 / FMA / F16C / BMI1-2 / ADX / Sistem (T-8 Aşama 4-5) ---
  SYSENTER: { minCpu: 'pentium' }, SYSEXIT: { minCpu: 'pentium' }, RDPMC: { minCpu: 'pentium' },
  VZEROUPPER: { minCpu: 'x86_64' }, VZEROALL: { minCpu: 'x86_64' },
  VADDPS: { minCpu: 'x86_64' }, VADDPD: { minCpu: 'x86_64' }, VADDSS: { minCpu: 'x86_64' }, VADDSD: { minCpu: 'x86_64' },
  VSUBPS: { minCpu: 'x86_64' }, VSUBPD: { minCpu: 'x86_64' }, VSUBSS: { minCpu: 'x86_64' }, VSUBSD: { minCpu: 'x86_64' },
  VMULPS: { minCpu: 'x86_64' }, VMULPD: { minCpu: 'x86_64' }, VMULSS: { minCpu: 'x86_64' }, VMULSD: { minCpu: 'x86_64' },
  VDIVPS: { minCpu: 'x86_64' }, VDIVPD: { minCpu: 'x86_64' }, VDIVSS: { minCpu: 'x86_64' }, VDIVSD: { minCpu: 'x86_64' },
  VMINPS: { minCpu: 'x86_64' }, VMINPD: { minCpu: 'x86_64' }, VMAXPS: { minCpu: 'x86_64' }, VMAXPD: { minCpu: 'x86_64' },
  VANDPS: { minCpu: 'x86_64' }, VANDPD: { minCpu: 'x86_64' }, VORPS: { minCpu: 'x86_64' }, VORPD: { minCpu: 'x86_64' },
  VXORPS: { minCpu: 'x86_64' }, VXORPD: { minCpu: 'x86_64' },
  VPADDB: { minCpu: 'x86_64' }, VPADDW: { minCpu: 'x86_64' }, VPADDD: { minCpu: 'x86_64' }, VPADDQ: { minCpu: 'x86_64' },
  VPSUBB: { minCpu: 'x86_64' }, VPSUBW: { minCpu: 'x86_64' }, VPSUBD: { minCpu: 'x86_64' }, VPSUBQ: { minCpu: 'x86_64' },
  VPMULLD: { minCpu: 'x86_64' }, VPAND: { minCpu: 'x86_64' }, VPOR: { minCpu: 'x86_64' }, VPXOR: { minCpu: 'x86_64' },
  VFMADD132PS: { minCpu: 'x86_64' }, VFMADD132PD: { minCpu: 'x86_64' },
  VFMADD213PS: { minCpu: 'x86_64' }, VFMADD213PD: { minCpu: 'x86_64' },
  VFMADD231PS: { minCpu: 'x86_64' }, VFMADD231PD: { minCpu: 'x86_64' },
  VFMADD213SS: { minCpu: 'x86_64' }, VFMADD213SD: { minCpu: 'x86_64' },
  VMOVAPS: { minCpu: 'x86_64' }, VMOVUPS: { minCpu: 'x86_64' }, VMOVAPD: { minCpu: 'x86_64' }, VMOVUPD: { minCpu: 'x86_64' },
  VMOVDQA: { minCpu: 'x86_64' }, VMOVDQU: { minCpu: 'x86_64' },
  VSQRTPS: { minCpu: 'x86_64' }, VSQRTPD: { minCpu: 'x86_64' },
  VBROADCASTSS: { minCpu: 'x86_64' }, VBROADCASTSD: { minCpu: 'x86_64' },
  VPBROADCASTB: { minCpu: 'x86_64' }, VPBROADCASTW: { minCpu: 'x86_64' }, VPBROADCASTD: { minCpu: 'x86_64' }, VPBROADCASTQ: { minCpu: 'x86_64' },
  VCVTPH2PS: { minCpu: 'x86_64' }, VCVTPS2PH: { minCpu: 'x86_64' }, VSHUFPS: { minCpu: 'x86_64' }, VPSHUFD: { minCpu: 'x86_64' },
  ANDN: { minCpu: 'x86_64' }, BEXTR: { minCpu: 'x86_64' }, BLSI: { minCpu: 'x86_64' }, BLSMSK: { minCpu: 'x86_64' }, BLSR: { minCpu: 'x86_64' },
  MULX: { minCpu: 'x86_64' }, RORX: { minCpu: 'x86_64' }, SARX: { minCpu: 'x86_64' }, SHLX: { minCpu: 'x86_64' }, SHRX: { minCpu: 'x86_64' },
  POPCNT: { minCpu: 'x86_64' }, LZCNT: { minCpu: 'x86_64' }, TZCNT: { minCpu: 'x86_64' },
  MOVBE: { minCpu: 'x86_64' }, ADCX: { minCpu: 'x86_64' }, ADOX: { minCpu: 'x86_64' },
  RDRAND: { minCpu: 'x86_64' }, RDSEED: { minCpu: 'x86_64' },
  XGETBV: { minCpu: 'x86_64' }, SWAPGS: { minCpu: 'x86_64' },
  PREFETCHW: { minCpu: 'x86_64' }, PREFETCHT0: { minCpu: 'x86_64' }, CLFLUSH: { minCpu: 'x86_64' }, CLFLUSHOPT: { minCpu: 'x86_64' },
};

// Populate all Jcc (8086), SETcc (80386), and CMOVcc (pentium) aliases
for (const cc of CONDITION_SUFFIXES) {
  INSTRUCTION_RULES[`J${cc}`] = { minCpu: '8086' };
  INSTRUCTION_RULES[`SET${cc}`] = { minCpu: '80386' };
  INSTRUCTION_RULES[`CMOV${cc}`] = { minCpu: 'pentium' };
}

const REGISTER_MIN_CPU: Record<string, CpuArch> = {
  // 8086 8-bit & 16-bit GPRs + Segments + IP + FLAGS
  AL: '8086', CL: '8086', DL: '8086', BL: '8086',
  AH: '8086', CH: '8086', DH: '8086', BH: '8086',
  AX: '8086', CX: '8086', DX: '8086', BX: '8086',
  SP: '8086', BP: '8086', SI: '8086', DI: '8086',
  IP: '8086',
  ES: '8086', CS: '8086', SS: '8086', DS: '8086',
  FLAGS: '8086',

  // 80286 Protected Mode System Registers
  MSW: '80286', GDTR: '80286', IDTR: '80286', LDTR: '80286', TR: '80286',

  // 80386 32-bit GPRs + FS/GS + Control Registers + EFLAGS
  EAX: '80386', ECX: '80386', EDX: '80386', EBX: '80386',
  ESP: '80386', EBP: '80386', ESI: '80386', EDI: '80386',
  EIP: '80386',
  FS: '80386', GS: '80386',
  CR0: '80386', CR2: '80386', CR3: '80386', CR4: '80386',
  DR0: '80386', DR1: '80386', DR2: '80386', DR3: '80386', DR6: '80386', DR7: '80386',
  EFLAGS: '80386',

  // x86-64 64-bit GPRs + R8..R15 sub-registers + REX low-byte regs + RIP
  RAX: 'x86_64', RCX: 'x86_64', RDX: 'x86_64', RBX: 'x86_64',
  RSP: 'x86_64', RBP: 'x86_64', RSI: 'x86_64', RDI: 'x86_64',
  RIP: 'x86_64', RFLAGS: 'x86_64',
  SPL: 'x86_64', BPL: 'x86_64', SIL: 'x86_64', DIL: 'x86_64',
  R8: 'x86_64', R9: 'x86_64', R10: 'x86_64', R11: 'x86_64',
  R12: 'x86_64', R13: 'x86_64', R14: 'x86_64', R15: 'x86_64',
  R8D: 'x86_64', R9D: 'x86_64', R10D: 'x86_64', R11D: 'x86_64',
  R12D: 'x86_64', R13D: 'x86_64', R14D: 'x86_64', R15D: 'x86_64',
  R8W: 'x86_64', R9W: 'x86_64', R10W: 'x86_64', R11W: 'x86_64',
  R12W: 'x86_64', R13W: 'x86_64', R14W: 'x86_64', R15W: 'x86_64',
  R8B: 'x86_64', R9B: 'x86_64', R10B: 'x86_64', R11B: 'x86_64',
  R12B: 'x86_64', R13B: 'x86_64', R14B: 'x86_64', R15B: 'x86_64',

  // x87 FPU Stack & SIMD Vector Registers
  ST: '8086',
  ST0: '8086', ST1: '8086', ST2: '8086', ST3: '8086',
  ST4: '8086', ST5: '8086', ST6: '8086', ST7: '8086',
  MM0: 'pentium', MM1: 'pentium', MM2: 'pentium', MM3: 'pentium',
  MM4: 'pentium', MM5: 'pentium', MM6: 'pentium', MM7: 'pentium',
  XMM0: 'pentium', XMM1: 'pentium', XMM2: 'pentium', XMM3: 'pentium',
  XMM4: 'pentium', XMM5: 'pentium', XMM6: 'pentium', XMM7: 'pentium',
  XMM8: 'x86_64', XMM9: 'x86_64', XMM10: 'x86_64', XMM11: 'x86_64',
  XMM12: 'x86_64', XMM13: 'x86_64', XMM14: 'x86_64', XMM15: 'x86_64',
  YMM0: 'x86_64', YMM1: 'x86_64', YMM2: 'x86_64', YMM3: 'x86_64',
  YMM4: 'x86_64', YMM5: 'x86_64', YMM6: 'x86_64', YMM7: 'x86_64',
  YMM8: 'x86_64', YMM9: 'x86_64', YMM10: 'x86_64', YMM11: 'x86_64',
  YMM12: 'x86_64', YMM13: 'x86_64', YMM14: 'x86_64', YMM15: 'x86_64',
};

export function checkInstructionSupport(
  mnemonic: string,
  active: CpuArch
): { ok: boolean; minCpu?: CpuArch; removedIn64?: boolean; error?: string } {
  const u = mnemonic.trim().toUpperCase();
  const rule = INSTRUCTION_RULES[u];
  if (!rule) {
    // Unknown mnemonics are handled by the assembler's unknown-mnemonic diagnostic
    return { ok: true };
  }

  const activeSpec = getCpuSpec(active);
  const minSpec = getCpuSpec(rule.minCpu);

  if (!isCpuAtLeast(active, rule.minCpu)) {
    return {
      ok: false,
      minCpu: rule.minCpu,
      removedIn64: rule.removedIn64,
      error: `'${u}' komutu seçili işlemci mimarisinde (${activeSpec.label}) mevcut değildir! Bu komut en az ${minSpec.label} gerektirir.`,
    };
  }

  if (active === 'x86_64' && rule.removedIn64) {
    return {
      ok: false,
      minCpu: rule.minCpu,
      removedIn64: true,
      error: `'${u}' komutu 64-bit Long Mode (x86-64) mimarisinde donanımsal olarak kaldırılmıştır! (Desteklenen aralık: ${minSpec.shortBadge} – Pentium).`,
    };
  }

  return {
    ok: true,
    minCpu: rule.minCpu,
    removedIn64: rule.removedIn64,
  };
}

export function checkRegisterSupport(
  regName: string,
  active: CpuArch
): { ok: boolean; minCpu?: CpuArch; error?: string } {
  const u = regName.trim().toUpperCase();
  const minCpu = REGISTER_MIN_CPU[u];
  if (!minCpu) {
    return { ok: false };
  }

  if (!isCpuAtLeast(active, minCpu)) {
    const activeSpec = getCpuSpec(active);
    const minSpec = getCpuSpec(minCpu);
    return {
      ok: false,
      minCpu,
      error: `'${u}' yazmacı seçili işlemci mimarisinde (${activeSpec.label}) mevcut değildir! Bu yazmaç en az ${minSpec.label} gerektirir.`,
    };
  }

  return { ok: true, minCpu };
}

export function getSupportedOpcodes(active: CpuArch): Set<string> {
  const set = new Set<string>();
  for (const [op, rule] of Object.entries(INSTRUCTION_RULES)) {
    if (!isCpuAtLeast(active, rule.minCpu)) continue;
    if (active === 'x86_64' && rule.removedIn64) continue;
    set.add(op);
  }
  return set;
}

export function getSupportedRegisters(active: CpuArch): Set<string> {
  const set = new Set<string>();
  for (const [reg, minCpu] of Object.entries(REGISTER_MIN_CPU)) {
    if (isCpuAtLeast(active, minCpu)) {
      set.add(reg);
    }
  }
  return set;
}

export function getSupportedDirectives(active: CpuArch): Set<string> {
  const base = [
    'ORG', 'DB', 'DW', 'DD', 'DT', 'EQU', 'DUP', 'TIMES',
    'OFFSET', 'PTR', 'BYTE', 'WORD', 'TBYTE', 'TWORD',
    'REAL4', 'REAL8', 'REAL10',
    'SHORT', 'NEAR', 'FAR',
    'PROC', 'ENDP', 'END', 'SEGMENT', 'ENDS', 'ASSUME',
    'MODEL', 'STACK', 'DATA', 'CODE',
  ];
  const set = new Set<string>(base);
  if (isCpuAtLeast(active, '80386')) {
    set.add('DWORD');
    set.add('FWORD');
  }
  if (isCpuAtLeast(active, 'pentium')) {
    set.add('DQ');
    set.add('QWORD');
    set.add('MMWORD');
    set.add('XMMWORD');
    set.add('OWORD');
  }
  if (active === 'x86_64') {
    set.add('REL');
    set.add('YMMWORD');
    set.add('YWORD');
  }
  return set;
}
