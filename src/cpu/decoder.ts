import { CpuArch } from './isaSpec.js';
import { Registers } from './registers.js';
import { Memory } from './memory.js';

export type SegRegName = 'CS' | 'DS' | 'ES' | 'SS' | 'FS' | 'GS';

export interface RexPrefix {
  present: boolean;
  W: boolean;
  R: boolean;
  X: boolean;
  B: boolean;
}

export interface DecodedModRM {
  mod: number;
  reg: number; // 0..15 (includes REX.R in x86_64)
  rm: number;  // 0..15 (includes REX.B when isReg or non-SIB)
  isReg: boolean;
  baseSegment: SegRegName;
  offset: number;       // 16/32-bit effective offset (low 32 bits when 64-bit)
  offset64: bigint;     // full 64-bit unsigned effective offset
  bytesRead: number;
  isRipRelative?: boolean;
  ripDisp?: number;
}

export interface DecodeModRMOptions {
  arch: CpuArch;
  addrSize: 16 | 32 | 64;
  rex?: RexPrefix;
  segmentOverride?: SegRegName;
  trailingImmBytes?: number;
}

function getAddrGpr(regs: Registers, idx: number, addrSize: 16 | 32 | 64): bigint {
  if (addrSize === 64) {
    return BigInt.asUintN(64, regs.getReg64ByIndex(idx));
  }
  return BigInt(regs.getReg32ByIndex(idx) >>> 0);
}

export class Decoder {
  static decodeModRM(
    mem: Memory,
    regs: Registers,
    seg: number,
    ip: number,
    segmentOverride?: SegRegName
  ): DecodedModRM {
    return Decoder.decodeModRMEx(mem, regs, seg, BigInt(ip & 0xFFFF), {
      arch: '8086',
      addrSize: 16,
      segmentOverride,
    });
  }

  static decodeModRMEx(
    mem: Memory,
    regs: Registers,
    codeSeg: number,
    currIp: bigint,
    opts: DecodeModRMOptions
  ): DecodedModRM {
    let bytesRead = 0;

    const fetchCodeByte = (): number => {
      let b: number;
      if (opts.arch === '8086' || opts.arch === '80186' || opts.arch === '80286') {
        b = mem.readByte(codeSeg, (Number(currIp) + bytesRead) & 0xFFFF, true);
      } else if (opts.arch === '80386' || opts.arch === '80486' || opts.arch === 'pentium') {
        const codeBase = codeSeg === 0 ? 0n : (BigInt(codeSeg & 0xFFFF) << 4n);
        const lin = (codeBase + ((currIp + BigInt(bytesRead)) & 0xFFFFFFFFn)) & 0xFFFFFFFFn;
        b = mem.readByteLinear(lin, true);
      } else {
        const lin = BigInt.asUintN(64, currIp + BigInt(bytesRead));
        b = mem.readByteLinear(lin, true);
      }
      bytesRead++;
      return b;
    };

    const readDisp8Signed = (): number => {
      const raw = fetchCodeByte();
      return (raw & 0x80) ? (raw - 256) : raw;
    };

    const readDisp16Unsigned = (): number => {
      const lo = fetchCodeByte();
      const hi = fetchCodeByte();
      return (hi << 8) | lo;
    };

    const readDisp32Signed = (): number => {
      const b0 = fetchCodeByte();
      const b1 = fetchCodeByte();
      const b2 = fetchCodeByte();
      const b3 = fetchCodeByte();
      return (b0 | (b1 << 8) | (b2 << 16) | (b3 << 24)) >> 0;
    };

    const modrmByte = fetchCodeByte();
    const mod = (modrmByte >> 6) & 3;
    const rawReg = (modrmByte >> 3) & 7;
    const rawRm = modrmByte & 7;
    const rex = opts.rex;
    const reg = (rex?.R ? 8 : 0) | rawReg;

    if (mod === 3) {
      const rm = (rex?.B ? 8 : 0) | rawRm;
      return {
        mod,
        reg,
        rm,
        isReg: true,
        baseSegment: 'DS',
        offset: 0,
        offset64: 0n,
        bytesRead,
      };
    }

    // 16-bit addressing mode
    if (opts.addrSize === 16) {
      let baseSegment: SegRegName = 'DS';
      let disp = 0;

      if (mod === 0 && rawRm === 6) {
        disp = readDisp16Unsigned();
        const off16 = disp & 0xFFFF;
        return {
          mod,
          reg,
          rm: rawRm,
          isReg: false,
          baseSegment: opts.segmentOverride || 'DS',
          offset: off16,
          offset64: BigInt(off16),
          bytesRead,
        };
      } else if (mod === 1) {
        disp = readDisp8Signed();
      } else if (mod === 2) {
        disp = readDisp16Unsigned();
      }

      let base = 0;
      switch (rawRm) {
        case 0: base = (regs.bx + regs.si) & 0xFFFF; baseSegment = 'DS'; break;
        case 1: base = (regs.bx + regs.di) & 0xFFFF; baseSegment = 'DS'; break;
        case 2: base = (regs.bp + regs.si) & 0xFFFF; baseSegment = 'SS'; break;
        case 3: base = (regs.bp + regs.di) & 0xFFFF; baseSegment = 'SS'; break;
        case 4: base = regs.si; baseSegment = 'DS'; break;
        case 5: base = regs.di; baseSegment = 'DS'; break;
        case 6: base = regs.bp; baseSegment = 'SS'; break;
        case 7: base = regs.bx; baseSegment = 'DS'; break;
      }

      const off16 = (base + disp) & 0xFFFF;
      return {
        mod,
        reg,
        rm: rawRm,
        isReg: false,
        baseSegment: opts.segmentOverride || baseSegment,
        offset: off16,
        offset64: BigInt(off16),
        bytesRead,
      };
    }

    // 32-bit and 64-bit ModRM + SIB addressing modes
    let defaultSeg: SegRegName = 'DS';
    let eff = 0n;
    let isRipRelative = false;
    let ripDisp: number | undefined;
    let rmOut = (rex?.B ? 8 : 0) | rawRm;

    if (rawRm === 4) {
      // SIB byte follows
      const sib = fetchCodeByte();
      const scaleShift = (sib >> 6) & 3;
      const rawIndex = (sib >> 3) & 7;
      const fullIndex = (rex?.X ? 8 : 0) | rawIndex;
      const rawBase = sib & 7;
      const fullBase = (rex?.B ? 8 : 0) | rawBase;
      rmOut = fullBase;

      const indexVal = fullIndex === 4 ? 0n : getAddrGpr(regs, fullIndex, opts.addrSize);

      if (mod === 0 && rawBase === 5) {
        // [index * scale + disp32], no base register
        const disp = readDisp32Signed();
        defaultSeg = 'DS';
        eff = (indexVal << BigInt(scaleShift)) + BigInt(disp);
      } else {
        const baseVal = getAddrGpr(regs, fullBase, opts.addrSize);
        defaultSeg = (fullBase === 4 || fullBase === 5) ? 'SS' : 'DS';
        let disp = 0;
        if (mod === 1) disp = readDisp8Signed();
        else if (mod === 2) disp = readDisp32Signed();
        eff = baseVal + (indexVal << BigInt(scaleShift)) + BigInt(disp);
      }
    } else if (mod === 0 && rawRm === 5) {
      const disp32 = readDisp32Signed();
      if (opts.arch === 'x86_64') {
        const nextIpAfterModRM = currIp + BigInt(bytesRead);
        eff = nextIpAfterModRM + BigInt(opts.trailingImmBytes ?? 0) + BigInt(disp32);
        isRipRelative = true;
        ripDisp = disp32;
      } else {
        eff = BigInt(disp32 >>> 0);
      }
      defaultSeg = 'DS';
    } else {
      const fullBase = (rex?.B ? 8 : 0) | rawRm;
      rmOut = fullBase;
      const baseVal = getAddrGpr(regs, fullBase, opts.addrSize);
      defaultSeg = (fullBase === 4 || fullBase === 5) ? 'SS' : 'DS';
      let disp = 0;
      if (mod === 1) disp = readDisp8Signed();
      else if (mod === 2) disp = readDisp32Signed();
      eff = baseVal + BigInt(disp);
    }

    const offset64 = opts.addrSize === 32 ? (eff & 0xFFFFFFFFn) : BigInt.asUintN(64, eff);
    const offset = Number(offset64 & 0xFFFFFFFFn);

    return {
      mod,
      reg,
      rm: rmOut,
      isReg: false,
      baseSegment: opts.segmentOverride || defaultSeg,
      offset,
      offset64,
      bytesRead,
      isRipRelative: isRipRelative || undefined,
      ripDisp,
    };
  }
}
