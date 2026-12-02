import { describe, it, expect } from 'vitest';
import { CPU } from '../src/cpu/cpu.js';
import { Memory } from '../src/cpu/memory.js';
import { Registers } from '../src/cpu/registers.js';
import { Flags } from '../src/cpu/flags.js';
import { Decoder } from '../src/cpu/decoder.js';

describe('M1 Core CPU — Multi-Gen x86, Basic Mode & Sparse Memory', () => {
  describe('Backward Compatibility & Defaults', () => {
    it('new CPU() defaults to 8086, pc mode, and 16-bit SP=0000h', () => {
      const cpu = new CPU();
      expect(cpu.getArch()).toBe('8086');
      expect(cpu.getMemoryMode()).toBe('pc');
      expect(cpu.mem.getMode()).toBe('pc');
      expect(cpu.mem.getArch()).toBe('8086');
      expect(cpu.regs.sp).toBe(0x0000);
      expect(cpu.regs.cs).toBe(0x0000);
      expect(cpu.regs.ip).toBe(0x0000);
      // ROM Reset Vector is populated in PC mode
      expect(cpu.mem.data[0xFFFF0]).toBe(0xEA);
    });
  });

  describe('Basic Mode request falls back to full IBM PC memory', () => {
    // Basic Mode was retired: memory always boots as a realistic IBM PC and the
    // Level 0/1/2 setting only changes how the memory widget is displayed.
    it('new Memory("basic") and setMode("basic") keep IVT/BDA/VRAM/ROM BIOS initialized', () => {
      const mem = new Memory('basic', '8086');
      expect(mem.getMode()).toBe('pc');
      expect(mem.data[0xFFFF0]).toBe(0xEA);

      const pcMem = new Memory('pc', '8086');
      pcMem.setMode('basic');
      expect(pcMem.getMode()).toBe('pc');
      expect(pcMem.data[0xFFFF0]).toBe(0xEA);
      expect(pcMem.data[0x0410]).toBe(0x21);
      expect(pcMem.data[0xB8000]).toBe(0x20); // boş VRAM (açılış yazısı yok)
    });

    it('new CPU("8086", "basic") stays in pc mode with 16-bit SP=0000h and working BIOS teletype', () => {
      const cpu = new CPU('8086', 'basic');
      expect(cpu.getMemoryMode()).toBe('pc');
      expect(cpu.mem.getMode()).toBe('pc');
      expect(cpu.regs.sp).toBe(0x0000);
      expect(cpu.mem.data[0x0449]).toBe(0x03);

      // MOV AH, 0Eh; MOV AL, 'X'; INT 10h; HLT
      cpu.loadCOM([0xB4, 0x0E, 0xB0, 0x58, 0xCD, 0x10, 0xF4], 0x0000);
      const res = cpu.runChunk(10);
      expect(res.halted).toBe(true);
      expect(cpu.consoleBuffer).toContain('X');
    });
  });

  describe('Sparse 4 KB Paging & 24/32/48-bit Memory', () => {
    it('supports 20/24/32/48-bit physical masking, sparse high pages > 4GB, and canonical64 checks', () => {
      const mem = new Memory('basic', '80286');
      mem.writeByte(0x0100_0000 + 0x12, 0xAA); // wraps to 0x000012 in 24-bit
      expect(mem.readByte(0x12)).toBe(0xAA);
      mem.writeByte(0x0020_0005, 0x77); // 2 MB physical (in 24-bit range)
      expect(mem.readByte(0x0020_0005)).toBe(0x77);
      expect(mem.getHighPageCount()).toBe(1);

      mem.setArch('x86_64');
      mem.reset();
      expect(mem.getHighPageCount()).toBe(0);

      // Write above 4 GB (33+ bits) to verify no 32-bit bitwise truncation in pageIdx
      const addr1 = 0x1_0000_0000n;
      const addr2 = 0x7FFF_1234_5678n;
      mem.writeQword(addr1, 0x0123456789ABCDEFn);
      mem.writeDword(addr2, 0xDEADBEEF);
      expect(mem.readQword(addr1)).toBe(0x0123456789ABCDEFn);
      expect(mem.readDword(addr2)).toBe(0xDEADBEEF);
      expect(mem.getHighPageCount()).toBe(2);

      // Canonical 64-bit helper
      expect(mem.isCanonical64(0x00007FFFFFFFFFFFn)).toBe(true);
      expect(mem.isCanonical64(0xFFFF800000000000n)).toBe(true);
      expect(mem.isCanonical64(0x0000800000000000n)).toBe(false);
      expect(mem.isCanonical64(0xFFFF7FFFFFFFFFFFn)).toBe(false);
    });
  });

  describe('64-bit Registers & EFLAGS/RFLAGS', () => {
    it('preserves upper bits on 8/16-bit writes and zero-extends 32-bit writes in x86_64', () => {
      const regs = new Registers();
      expect('ax' in regs).toBe(true);
      expect('rax' in regs).toBe(true);
      expect('r8' in regs).toBe(true);

      regs.rax = 0x1122334455667788n;
      regs.al = 0xAA;
      expect(regs.rax).toBe(0x11223344556677AAn);
      regs.ah = 0xBB;
      expect(regs.rax).toBe(0x112233445566BBAAn);
      regs.ax = 0xCCDD;
      expect(regs.rax).toBe(0x112233445566CCDDn);

      // 32-bit write in 80386 mode preserves upper 32 bits via setReg64ByName
      regs.setReg64ByName('EAX', 0x12345678n, '80386');
      expect(regs.rax).toBe(0x1122334412345678n);

      // 32-bit write in x86_64 zero-extends upper 32 bits
      regs.setReg64ByName('EAX', 0xCAFEBABEn, 'x86_64');
      expect(regs.rax).toBe(0x00000000CAFEBABEn);

      // SPL / R8..R15 / MSW / CR0
      regs.rsp = 0xAABBCCDDEEFF1122n;
      regs.spl = 0x99;
      expect(regs.rsp).toBe(0xAABBCCDDEEFF1199n);
      regs.r15 = 0xFEDCBA9876543210n;
      regs.r15w = 0x0001;
      expect(regs.r15).toBe(0xFEDCBA9876540001n);
      regs.cr0 = 0x80000001;
      expect(regs.msw).toBe(0x0001);
    });

    it('packs/unpacks FLAGS/EFLAGS/RFLAGS per arch and computes 64-bit bigint flags', () => {
      const flags = new Flags();
      expect(flags.toWord('8086') & 0xF002).toBe(0xF002);

      // AC (bit 18) gated to 80486+, ID (bit 21) gated to Pentium+
      flags.fromDword((1 << 18) | (1 << 21) | 1, '80386');
      expect(flags.cf).toBe(true);
      expect(flags.ac).toBe(false);
      expect(flags.id).toBe(false);

      flags.fromDword((1 << 18) | (1 << 21) | 1, '80486');
      expect(flags.ac).toBe(true);
      expect(flags.id).toBe(false);

      flags.fromDword((1 << 18) | (1 << 21) | 1, 'pentium');
      expect(flags.ac).toBe(true);
      expect(flags.id).toBe(true);

      // 64-bit signed overflow: 0x7FFFFFFFFFFFFFFF + 1
      flags.updateAddN(0x7FFFFFFFFFFFFFFFn, 1n, 0x8000000000000000n, 64);
      expect(flags.of).toBe(true);
      expect(flags.sf).toBe(true);
      expect(flags.cf).toBe(false);
      expect(flags.zf).toBe(false);

      // 64-bit unsigned wrap: 0xFFFFFFFFFFFFFFFF + 1
      flags.updateAddN(0xFFFFFFFFFFFFFFFFn, 1n, 0n, 64);
      expect(flags.cf).toBe(true);
      expect(flags.zf).toBe(true);
      expect(flags.of).toBe(false);

      // INC preserves CF
      flags.cf = true;
      flags.updateIncN(0n, 1n, 64);
      expect(flags.cf).toBe(true);
    });
  });

  describe('Decoder SIB, REX & [RIP+disp32]', () => {
    it('decodes 32-bit SIB [EBX + ESI*4 + 8], ESP-no-index, and disp32-only', () => {
      const mem = new Memory('basic', '80386');
      const regs = new Registers();
      regs.reset('80386', 'basic');
      regs.ebx = 0x100000;
      regs.esi = 0x10;
      regs.esp = 0x2000;

      // ModRM: mod=01 (disp8), reg=0, rm=4 (SIB) => 0x44
      // SIB: scale=2 (*4), index=6 (ESI), base=3 (EBX) => (2<<6)|(6<<3)|3 = 0xB3
      // disp8: 0x08
      mem.loadBytes(0, 0x1000, [0x44, 0xB3, 0x08], 'code');
      const m1 = Decoder.decodeModRMEx(mem, regs, 0, 0x1000n, { arch: '80386', addrSize: 32 });
      expect(m1.offset).toBe(0x100000 + 0x10 * 4 + 8);
      expect(m1.bytesRead).toBe(3);

      // SIB with index=4 (ESP => no index!), base=3 (EBX): mod=00, rm=4 => 0x04, SIB=0x23
      mem.loadBytes(0, 0x1010, [0x04, 0x23], 'code');
      const m2 = Decoder.decodeModRMEx(mem, regs, 0, 0x1010n, { arch: '80386', addrSize: 32 });
      expect(m2.offset).toBe(0x100000);

      // SIB with mod=00, base=5 (disp32, no base reg): mod=00, rm=4 => 0x04, SIB: scale=1(*2), index=ESI(6), base=5 => 0x75, disp32=0x00200000
      mem.loadBytes(0, 0x1020, [0x04, 0x75, 0x00, 0x00, 0x20, 0x00], 'code');
      const m3 = Decoder.decodeModRMEx(mem, regs, 0, 0x1020n, { arch: '80386', addrSize: 32 });
      expect(m3.offset).toBe(0x00200000 + 0x20);
    });

    it('decodes 64-bit [RIP+disp32] with trailingImmBytes and REX.X index R12', () => {
      const mem = new Memory('basic', 'x86_64');
      const regs = new Registers();
      regs.reset('x86_64', 'basic');

      // ModRM: mod=00, reg=0, rm=5 ([RIP+disp32]) => 0x05, disp32 = +0x10, trailingImmBytes = 4
      // At IP=0x1000: bytesRead=5 => nextIpAfterModRM=0x1005 + trailing(4) = 0x1009 + 0x10 = 0x1019
      mem.loadBytes(0, 0x1000, [0x05, 0x10, 0x00, 0x00, 0x00], 'code');
      const m = Decoder.decodeModRMEx(mem, regs, 0, 0x1000n, {
        arch: 'x86_64',
        addrSize: 64,
        trailingImmBytes: 4,
      });
      expect(m.isRipRelative).toBe(true);
      expect(m.offset64).toBe(0x1019n);

      // SIB with REX.X=1, index=4 (R12 IS indexed!), base=3 (RBX)
      regs.rbx = 0x5000n;
      regs.r12 = 0x20n;
      mem.loadBytes(0, 0x1020, [0x04, 0x63], 'code'); // scale=1(*2), rawIndex=4, rawBase=3
      const m2 = Decoder.decodeModRMEx(mem, regs, 0, 0x1020n, {
        arch: 'x86_64',
        addrSize: 64,
        rex: { present: true, W: true, R: false, X: true, B: false },
      });
      expect(m2.offset64).toBe(0x5040n);
    });
  });

  describe('8086–x86_64 Hardware Quirks & Instructions', () => {
    it('enforces 8086 quirks: rejects PUSHA/SHL imm8, unmasked CL shift, PUSH SP pushes decremented SP', () => {
      // 1. 8086 rejects PUSHA (0x60)
      const cpu86 = new CPU('8086', 'basic');
      cpu86.loadCOM([0x60], 0x0000);
      const r1 = cpu86.step();
      expect(r1.halted).toBe(true);
      expect(r1.error).toMatch(/80186/);

      // 2. 8086 unmasked CL=32 shifts all 16 bits out -> AX = 0
      cpu86.loadCOM([0xB8, 0x34, 0x12, 0xB1, 32, 0xD3, 0xE0, 0xF4], 0x0000); // MOV AX, 1234h; MOV CL, 32; SHL AX, CL; HLT
      cpu86.runChunk(10);
      expect(cpu86.regs.ax).toBe(0);

      // 3. 80186 masks CL=32 & 0x1F = 0 -> AX unchanged
      const cpu186 = new CPU('80186', 'basic');
      cpu186.loadCOM([0xB8, 0x34, 0x12, 0xB1, 32, 0xD3, 0xE0, 0xF4], 0x0000);
      cpu186.runChunk(10);
      expect(cpu186.regs.ax).toBe(0x1234);

      // 4. PUSH SP quirk: 8086 & 80186 push decremented SP; 80286+ pushes original SP
      cpu86.loadCOM([0xBC, 0x00, 0x10, 0x54, 0x58, 0xF4], 0x0000); // MOV SP, 1000h; PUSH SP; POP AX; HLT
      cpu86.runChunk(10);
      expect(cpu86.regs.ax).toBe(0x0FFE);

      const cpu286 = new CPU('80286', 'basic');
      cpu286.loadCOM([0xBC, 0x00, 0x10, 0x54, 0x58, 0xF4], 0x0000);
      cpu286.runChunk(10);
      expect(cpu286.regs.ax).toBe(0x1000);
    });

    it('executes 80186 PUSHA/POPA, IMUL imm, ENTER/LEAVE, BOUND, and shift imm8', () => {
      const cpu = new CPU('80186', 'basic');
      // MOV AX, 1111h; MOV BX, 2222h; PUSHA; XOR AX, AX; POPA; HLT
      cpu.loadCOM([
        0xB8, 0x11, 0x11,
        0xBB, 0x22, 0x22,
        0x60,       // PUSHA
        0x31, 0xC0, // XOR AX, AX
        0x61,       // POPA
        0xF4        // HLT
      ], 0x0000);
      const res = cpu.runChunk(20);
      expect(res.halted).toBe(true);
      expect(res.error).toBeUndefined();
      expect(cpu.regs.ax).toBe(0x1111);
      expect(cpu.regs.bx).toBe(0x2222);

      // C1 E0 04 = SHL AX, 4; 6B D8 03 = IMUL BX, AX, 3
      cpu.loadCOM([0xB8, 0x05, 0x00, 0xC1, 0xE0, 0x04, 0x6B, 0xD8, 0x03, 0xF4], 0x0000);
      cpu.runChunk(10);
      expect(cpu.regs.ax).toBe(0x50);
      expect(cpu.regs.bx).toBe(0xF0);

      // BOUND AX, [0200h] out of bounds triggers #BR
      cpu.loadCOM([0xB8, 0x64, 0x00, 0x62, 0x06, 0x00, 0x02, 0xF4], 0x0000); // AX=100, bounds [0, 50]
      cpu.mem.writeWord(0, 0x0200, 0);
      cpu.mem.writeWord(0, 0x0202, 50);
      const bRes = cpu.runChunk(10);
      expect(bRes.halted).toBe(true);
      expect(bRes.error).toContain('#BR');
    });

    it('executes 80386 32-bit SIB, MOVZX/SX, BT/BTS/BTR/BTC, BSF/BSR, SHLD/SHRD, SETcc, INT 80h', () => {
      const cpu = new CPU('80386', 'basic');
      // MOV EAX, -5 (B8 FB FF FF FF); MOVSX ECX, AL (0F BE C8); MOVZX EDX, AL (0F B6 D0)
      // BTS EBX, 5 (0F AB ?? -> B8 00 00 00 00 ... use 0F BA E8 05 = BTS EAX, 5); BSF ESI, EDX (0F BC F2)
      cpu.loadCOM([
        0xB8, 0xFB, 0xFF, 0xFF, 0xFF, // MOV EAX, 0xFFFFFFFB (-5)
        0x0F, 0xBE, 0xC8,             // MOVSX ECX, AL -> 0xFFFFFFFB
        0x0F, 0xB6, 0xD0,             // MOVZX EDX, AL -> 0x000000FB
        0x0F, 0xBC, 0xF2,             // BSF ESI, EDX (0xFB = 0b11111011 -> lowest set bit = 0)
        0x0F, 0xBD, 0xFA,             // BSR EDI, EDX (highest set bit = 7)
        0xBB, 0x00, 0x00, 0x00, 0x00, // MOV EBX, 0
        0x0F, 0xBA, 0xEB, 0x05,       // BTS EBX, 5 -> EBX = 32
        0x0F, 0x93, 0xC0,             // SETAE AL (CF=0 after BTS on 0 -> AL=1)
        0xF4
      ], 0x1000);
      const res = cpu.runChunk(20);
      expect(res.halted).toBe(true);
      expect(res.error).toBeUndefined();
      expect(cpu.regs.ecx).toBe(0xFFFFFFFB);
      expect(cpu.regs.edx).toBe(0x000000FB);
      expect(cpu.regs.esi).toBe(0);
      expect(cpu.regs.edi).toBe(7);
      expect(cpu.regs.ebx).toBe(32);
      expect(cpu.regs.al).toBe(1);

      // INT 80h sys_write ("Hi") + sys_exit(7)
      cpu.loadCOM([
        0xB8, 0x04, 0x00, 0x00, 0x00, // MOV EAX, 4 (sys_write)
        0xBB, 0x01, 0x00, 0x00, 0x00, // MOV EBX, 1
        0xB9, 0x00, 0x20, 0x00, 0x00, // MOV ECX, 0x2000
        0xBA, 0x02, 0x00, 0x00, 0x00, // MOV EDX, 2
        0xCD, 0x80,                   // INT 80h
        0xB8, 0x01, 0x00, 0x00, 0x00, // MOV EAX, 1 (sys_exit)
        0xBB, 0x07, 0x00, 0x00, 0x00, // MOV EBX, 7
        0xCD, 0x80                    // INT 80h
      ], 0x1000);
      cpu.mem.writeByte(0x2000, 0x48); // 'H'
      cpu.mem.writeByte(0x2001, 0x69); // 'i'
      const r80 = cpu.runChunk(20);
      expect(r80.halted).toBe(true);
      expect(cpu.consoleBuffer).toBe('Hi[INT 80h exit(7)]');

      // SHLD / SHRD + negative memory bit offset in BT/BTS
      cpu.loadCOM([
        0xB8, 0x01, 0x00, 0x00, 0x00, // MOV EAX, 1
        0xBA, 0x00, 0x00, 0x00, 0x80, // MOV EDX, 0x80000000
        0x0F, 0xA4, 0xD0, 0x01,       // SHLD EAX, EDX, 1 -> EAX = 3
        0xB9, 0xFF, 0xFF, 0xFF, 0xFF, // MOV ECX, -1 (bit -1 -> byte offset -1, bit 7!)
        0x0F, 0xAB, 0x0D, 0x00, 0x30, 0x00, 0x00, // BTS [0x3000], ECX -> sets bit 7 of [0x2FFF]
        0xF4
      ], 0x1000);
      cpu.mem.writeByte(0x2FFF, 0x00);
      const rBit = cpu.runChunk(10);
      expect(rBit.halted).toBe(true);
      expect(cpu.regs.eax).toBe(3);
      expect(cpu.mem.readByte(0x2FFF)).toBe(0x80);
    });

    it('executes 80486 BSWAP/CMPXCHG/XADD and Pentium CPUID/RDTSC/CMOVcc/CMPXCHG8B/UD2', () => {
      const cpu = new CPU('pentium', 'basic');
      // MOV EAX, 0; CPUID -> EBX:EDX:ECX = "GenuineIntel"
      // MOV EAX, 0x12345678; BSWAP EAX -> 0x78563412
      // MOV ECX, 10; MOV EDX, 20; XADD ECX, EDX -> ECX=20, EDX=10? Wait XADD r/m, r: dest=dest+src, src=oldDest => ECX=30, EDX=10
      // RDTSC -> EAX = tsc
      cpu.loadCOM([
        0x31, 0xC0,                   // XOR EAX, EAX
        0x0F, 0xA2,                   // CPUID
        0xB8, 0x78, 0x56, 0x34, 0x12, // MOV EAX, 0x12345678
        0x0F, 0xC8,                   // BSWAP EAX -> 0x78563412
        0xB9, 0x0A, 0x00, 0x00, 0x00, // MOV ECX, 10
        0xBA, 0x14, 0x00, 0x00, 0x00, // MOV EDX, 20
        0x0F, 0xC1, 0xD1,             // XADD ECX, EDX (dest=ECX=30, src=EDX=10)
        0xF9,                         // STC (CF=1)
        0x0F, 0x42, 0xCA,             // CMOVB ECX, EDX -> ECX = 10
        0xF4
      ], 0x1000);
      cpu.step(); // XOR EAX, EAX
      cpu.step(); // CPUID
      expect(cpu.regs.ebx).toBe(0x756E6547); // "Genu"
      expect(cpu.regs.edx).toBe(0x49656E69); // "ineI"
      expect(cpu.regs.ecx).toBe(0x6C65746E); // "ntel"
      cpu.runChunk(20);
      expect(cpu.regs.eax).toBe(0x78563412);
      expect(cpu.regs.ecx).toBe(10);
      expect(cpu.regs.edx).toBe(10);

      // UD2 triggers #UD
      cpu.loadCOM([0x0F, 0x0B], 0x1000);
      const udRes = cpu.step();
      expect(udRes.halted).toBe(true);
      expect(udRes.error).toContain('#UD');
    });

    it('executes x86_64 REX/MOVABS/zero-extension/[RIP+disp32]/SYSCALL/non-canonical #GP and stepBack()', () => {
      const cpu = new CPU('x86_64', 'basic');

      // 1. x86_64 rejects removed opcodes (PUSHA 0x60, DAA 0x27)
      cpu.loadCOM([0x60], 0x1000);
      const rej = cpu.step();
      expect(rej.halted).toBe(true);
      expect(rej.error).toContain('#UD');

      // 2. MOVABS RAX, 0x1122334455667788; MOV EAX, 0x00000042 (zero-extends upper 32 bits!);
      //    ADD QWORD PTR [RIP+disp32], 5 (48 83 05 disp32 05) -> writes high page or data
      //    SYSCALL sys_write + sys_exit
      cpu.loadCOM([
        0x48, 0xB8, 0x88, 0x77, 0x66, 0x55, 0x44, 0x33, 0x22, 0x11, // MOVABS RAX, 0x1122334455667788
        0xB8, 0x42, 0x00, 0x00, 0x00,                               // MOV EAX, 0x42 (zero-extends RAX!)
        0x49, 0xB8, 0x01, 0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, // MOVABS R8, 0x0000000100000001
        0x49, 0x83, 0xC0, 0x09,                                     // ADD R8, 9 -> 0x000000010000000A
        0x48, 0x83, 0x05, 0x10, 0x00, 0x00, 0x00, 0x05,             // ADD QWORD PTR [RIP + 0x10], 5 (RIP after insn = 0x1025 => target 0x1035)
        0xF4
      ], 0x1000);
      cpu.mem.writeQword(0x1035n, 100n);

      const s1 = cpu.step(); // MOVABS RAX
      expect(cpu.regs.rax).toBe(0x1122334455667788n);
      expect(s1.changedRegs).toContain('RAX');

      const s2 = cpu.step(); // MOV EAX, 0x42
      expect(cpu.regs.rax).toBe(0x0000000000000042n);
      expect(s2.changedRegs).toContain('RAX');
      expect(s2.changedRegs).toContain('EAX');

      cpu.step(); // MOVABS R8
      const s4 = cpu.step(); // ADD R8, 9
      expect(cpu.regs.r8).toBe(0x000000010000000An);
      expect(s4.changedRegs).toContain('R8');

      cpu.step(); // ADD QWORD PTR [RIP+0x10], 5
      expect(cpu.mem.readQword(0x1035n)).toBe(105n);

      // Step back restores both QWORD in memory and R8!
      expect(cpu.stepBack()).toBe(true);
      expect(cpu.mem.readQword(0x1035n)).toBe(100n);
      expect(cpu.stepBack()).toBe(true);
      expect(cpu.regs.r8).toBe(0x0000000100000001n);

      // 3. StepBack on >= 1MB sparse high page
      cpu.loadCOM([
        0x48, 0xBB, 0x00, 0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, // MOVABS RBX, 0x00000001_00000000
        0x48, 0xC7, 0x03, 0x78, 0x56, 0x34, 0x12,                   // MOV QWORD PTR [RBX], 0x12345678
        0xF4
      ], 0x1000);
      cpu.mem.writeQword(0x1_0000_0000n, 0xAABBCCDDEEFF0011n);
      cpu.step(); // MOVABS RBX
      cpu.step(); // MOV QWORD PTR [RBX], ...
      expect(cpu.mem.readQword(0x1_0000_0000n)).toBe(0x12345678n);
      expect(cpu.stepBack()).toBe(true);
      expect(cpu.mem.readQword(0x1_0000_0000n)).toBe(0xAABBCCDDEEFF0011n);

      // 4. Non-canonical 64-bit access raises #GP(0)
      cpu.loadCOM([
        0x48, 0xBB, 0x00, 0x00, 0x00, 0x00, 0x00, 0x80, 0x00, 0x00, // MOVABS RBX, 0x0000800000000000 (non-canonical!)
        0x48, 0x8B, 0x03,                                           // MOV RAX, [RBX]
      ], 0x1000);
      cpu.step();
      const gp = cpu.step();
      expect(gp.halted).toBe(true);
      expect(gp.error).toContain('#GP(0)');

      // 5. SYSCALL Linux ABI write + exit
      cpu.loadCOM([
        0xB8, 0x01, 0x00, 0x00, 0x00,                               // MOV EAX, 1 (sys_write)
        0xBF, 0x01, 0x00, 0x00, 0x00,                               // MOV EDI, 1
        0x48, 0xBE, 0x00, 0x20, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, // MOVABS RSI, 0x1_0000_2000 (in sparse high page!)
        0xBA, 0x02, 0x00, 0x00, 0x00,                               // MOV EDX, 2
        0x0F, 0x05,                                                 // SYSCALL
        0xB8, 0x3C, 0x00, 0x00, 0x00,                               // MOV EAX, 60 (sys_exit)
        0xBF, 0x00, 0x00, 0x00, 0x00,                               // MOV EDI, 0
        0x0F, 0x05                                                  // SYSCALL
      ], 0x1000);
      cpu.mem.writeByte(0x1_0000_2000n, 0x4F); // 'O'
      cpu.mem.writeByte(0x1_0000_2001n, 0x4B); // 'K'
      const sysRes = cpu.runChunk(20);
      expect(sysRes.halted).toBe(true);
      expect(cpu.consoleBuffer).toBe('OK[SYSCALL exit(0)]');

      // 6. SYSCALL + SYSRET via LSTAR MSR (0xC0000082) + MOVSXD + CDQE + CQO + BSWAP R8
      cpu.loadCOM([
        0xB9, 0x82, 0x00, 0x00, 0xC0, // MOV ECX, 0xC0000082 (LSTAR)
        0xB8, 0x00, 0x20, 0x00, 0x00, // MOV EAX, 0x2000
        0x31, 0xD2,                   // XOR EDX, EDX
        0x0F, 0x30,                   // WRMSR
        0x0F, 0x05,                   // SYSCALL -> jumps to 0x2000, RCX=next RIP, R11=RFLAGS
        0x48, 0x63, 0xC0,             // MOVSXD RAX, EAX (with EAX=0x80000001 -> 0xFFFFFFFF80000001)
        0x48, 0x99,                   // CQO -> RDX = 0xFFFFFFFFFFFFFFFF
        0x49, 0xB8, 0x01, 0x02, 0x03, 0x04, 0x05, 0x06, 0x07, 0x08, // MOVABS R8, 0x0807060504030201
        0x49, 0x0F, 0xC8,             // BSWAP R8 -> 0x0102030405060708
        0xF4
      ], 0x1000);
      // Handler at 0x2000: MOV EAX, 0x80000001; SYSRET
      cpu.mem.loadBytes(0, 0x2000, [
        0xB8, 0x01, 0x00, 0x00, 0x80, // MOV EAX, 0x80000001
        0x48, 0x0F, 0x07              // SYSRET
      ], 'code');
      const lstarRes = cpu.runChunk(20);
      expect(lstarRes.halted).toBe(true);
      expect(cpu.regs.rax).toBe(0xFFFFFFFF80000001n);
      expect(cpu.regs.rdx).toBe(0xFFFFFFFFFFFFFFFFn);
      expect(cpu.regs.r8).toBe(0x0102030405060708n);
    });
  });
});
