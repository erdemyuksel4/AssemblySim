import type { CpuFeature } from './isaSpec.js';

export type SimdMap = '0F' | '0F38' | '0F3A';
export type SimdPrefix = 0 | 0x66 | 0xF2 | 0xF3;

export type SimdForm =
  | 'none'
  | 'mm_mm_m64'
  | 'mm_m64_mm'
  | 'mm_r32_64'
  | 'r32_64_mm'
  | 'mm_imm8'
  | 'mm_mm_m64_imm8'
  | 'xmm_xmm_m128'
  | 'xmm_m128_xmm'
  | 'xmm_xmm_m64'
  | 'xmm_m64_xmm'
  | 'xmm_xmm_m32'
  | 'xmm_m32_xmm'
  | 'xmm_xmm_m128_imm8'
  | 'xmm_xmm_m32_imm8'
  | 'xmm_xmm_m64_imm8'
  | 'xmm_imm8'
  | 'xmm_r32_64'
  | 'r32_64_xmm'
  | 'r32_xmm'
  | 'r32_mm'
  | 'xmm_mm_m64'
  | 'mm_xmm_m64'
  | 'm32_mxcsr'
  | 'pinsrw_mm'
  | 'pextrw_mm'
  | 'pinsrw_xmm'
  | 'pextrw_xmm'
  | 'pinsrb_xmm'
  | 'pinsrd_xmm'
  | 'pextrb_xmm'
  | 'pextrd_xmm';

export interface SimdEntry {
  mnemonic: string;
  prefix: SimdPrefix;
  map: SimdMap;
  opcode: number;
  extReg?: number;
  rexW?: boolean;
  feature: CpuFeature;
  form: SimdForm;
}

const e = (
  mnemonic: string,
  prefix: SimdPrefix,
  map: SimdMap,
  opcode: number,
  form: SimdForm,
  feature: CpuFeature,
  extReg?: number,
  rexW?: boolean,
): SimdEntry => ({ mnemonic, prefix, map, opcode, form, feature, extReg, rexW });

/**
 * MMX + SSE + SSE2 + SSE3 + SSSE3 + SSE4.1 + SSE4.2 komut tablosu.
 * Hem assembler (encodeSimd) hem executor (simd.ts) bu tek tablodan beslenir.
 */
export const SIMD_TABLE: readonly SimdEntry[] = [
  // --- Kontrol / Çit ---
  e('EMMS',    0x00, '0F', 0x77, 'none', 'MMX'),
  e('SFENCE',  0x00, '0F', 0xAE, 'none', 'SSE', 7),
  e('LFENCE',  0x00, '0F', 0xAE, 'none', 'SSE2', 5),
  e('MFENCE',  0x00, '0F', 0xAE, 'none', 'SSE2', 6),
  e('LDMXCSR', 0x00, '0F', 0xAE, 'm32_mxcsr', 'SSE', 2),
  e('STMXCSR', 0x00, '0F', 0xAE, 'm32_mxcsr', 'SSE', 3),
  e('PAUSE',   0xF3, '0F', 0x90, 'none', 'SSE2'), // F3 90 özel durumu executor'da da işlenir

  // --- MMX Veri Transferi ---
  e('MOVD', 0x00, '0F', 0x6E, 'mm_r32_64', 'MMX'),
  e('MOVD', 0x00, '0F', 0x7E, 'r32_64_mm', 'MMX'),
  e('MOVQ', 0x00, '0F', 0x6F, 'mm_mm_m64', 'MMX'),
  e('MOVQ', 0x00, '0F', 0x7F, 'mm_m64_mm', 'MMX'),
  e('MOVQ', 0x00, '0F', 0x6E, 'mm_r32_64', 'MMX', undefined, true),
  e('MOVQ', 0x00, '0F', 0x7E, 'r32_64_mm', 'MMX', undefined, true),

  // --- MMX Paketli Tamsayı Aritmetik / Mantık / Karşılaştırma / Kaydırma ---
  e('PACKSSWB',  0x00, '0F', 0x63, 'mm_mm_m64', 'MMX'),
  e('PACKSSDW',  0x00, '0F', 0x6B, 'mm_mm_m64', 'MMX'),
  e('PACKUSWB',  0x00, '0F', 0x67, 'mm_mm_m64', 'MMX'),
  e('PUNPCKHBW', 0x00, '0F', 0x68, 'mm_mm_m64', 'MMX'),
  e('PUNPCKHWD', 0x00, '0F', 0x69, 'mm_mm_m64', 'MMX'),
  e('PUNPCKHDQ', 0x00, '0F', 0x6A, 'mm_mm_m64', 'MMX'),
  e('PUNPCKLBW', 0x00, '0F', 0x60, 'mm_mm_m64', 'MMX'),
  e('PUNPCKLWD', 0x00, '0F', 0x61, 'mm_mm_m64', 'MMX'),
  e('PUNPCKLDQ', 0x00, '0F', 0x62, 'mm_mm_m64', 'MMX'),
  e('PADDB',     0x00, '0F', 0xFC, 'mm_mm_m64', 'MMX'),
  e('PADDW',     0x00, '0F', 0xFD, 'mm_mm_m64', 'MMX'),
  e('PADDD',     0x00, '0F', 0xFE, 'mm_mm_m64', 'MMX'),
  e('PADDQ',     0x00, '0F', 0xD4, 'mm_mm_m64', 'SSE2'),
  e('PADDSB',    0x00, '0F', 0xEC, 'mm_mm_m64', 'MMX'),
  e('PADDSW',    0x00, '0F', 0xED, 'mm_mm_m64', 'MMX'),
  e('PADDUSB',   0x00, '0F', 0xDC, 'mm_mm_m64', 'MMX'),
  e('PADDUSW',   0x00, '0F', 0xDD, 'mm_mm_m64', 'MMX'),
  e('PSUBB',     0x00, '0F', 0xF8, 'mm_mm_m64', 'MMX'),
  e('PSUBW',     0x00, '0F', 0xF9, 'mm_mm_m64', 'MMX'),
  e('PSUBD',     0x00, '0F', 0xFA, 'mm_mm_m64', 'MMX'),
  e('PSUBQ',     0x00, '0F', 0xFB, 'mm_mm_m64', 'SSE2'),
  e('PSUBSB',    0x00, '0F', 0xE8, 'mm_mm_m64', 'MMX'),
  e('PSUBSW',    0x00, '0F', 0xE9, 'mm_mm_m64', 'MMX'),
  e('PSUBUSB',   0x00, '0F', 0xD8, 'mm_mm_m64', 'MMX'),
  e('PSUBUSW',   0x00, '0F', 0xD9, 'mm_mm_m64', 'MMX'),
  e('PMULLW',    0x00, '0F', 0xD5, 'mm_mm_m64', 'MMX'),
  e('PMULHW',    0x00, '0F', 0xE5, 'mm_mm_m64', 'MMX'),
  e('PMULHUW',   0x00, '0F', 0xE4, 'mm_mm_m64', 'SSE'),
  e('PMADDWD',   0x00, '0F', 0xF5, 'mm_mm_m64', 'MMX'),
  e('PAND',      0x00, '0F', 0xDB, 'mm_mm_m64', 'MMX'),
  e('PANDN',     0x00, '0F', 0xDF, 'mm_mm_m64', 'MMX'),
  e('POR',       0x00, '0F', 0xEB, 'mm_mm_m64', 'MMX'),
  e('PXOR',      0x00, '0F', 0xEF, 'mm_mm_m64', 'MMX'),
  e('PCMPEQB',   0x00, '0F', 0x74, 'mm_mm_m64', 'MMX'),
  e('PCMPEQW',   0x00, '0F', 0x75, 'mm_mm_m64', 'MMX'),
  e('PCMPEQD',   0x00, '0F', 0x76, 'mm_mm_m64', 'MMX'),
  e('PCMPGTB',   0x00, '0F', 0x64, 'mm_mm_m64', 'MMX'),
  e('PCMPGTW',   0x00, '0F', 0x65, 'mm_mm_m64', 'MMX'),
  e('PCMPGTD',   0x00, '0F', 0x66, 'mm_mm_m64', 'MMX'),
  e('PSLLW',     0x00, '0F', 0xF1, 'mm_mm_m64', 'MMX'),
  e('PSLLW',     0x00, '0F', 0x71, 'mm_imm8',   'MMX', 6),
  e('PSLLD',     0x00, '0F', 0xF2, 'mm_mm_m64', 'MMX'),
  e('PSLLD',     0x00, '0F', 0x72, 'mm_imm8',   'MMX', 6),
  e('PSLLQ',     0x00, '0F', 0xF3, 'mm_mm_m64', 'MMX'),
  e('PSLLQ',     0x00, '0F', 0x73, 'mm_imm8',   'MMX', 6),
  e('PSRLW',     0x00, '0F', 0xD1, 'mm_mm_m64', 'MMX'),
  e('PSRLW',     0x00, '0F', 0x71, 'mm_imm8',   'MMX', 2),
  e('PSRLD',     0x00, '0F', 0xD2, 'mm_mm_m64', 'MMX'),
  e('PSRLD',     0x00, '0F', 0x72, 'mm_imm8',   'MMX', 2),
  e('PSRLQ',     0x00, '0F', 0xD3, 'mm_mm_m64', 'MMX'),
  e('PSRLQ',     0x00, '0F', 0x73, 'mm_imm8',   'MMX', 2),
  e('PSRAW',     0x00, '0F', 0xE1, 'mm_mm_m64', 'MMX'),
  e('PSRAW',     0x00, '0F', 0x71, 'mm_imm8',   'MMX', 4),
  e('PSRAD',     0x00, '0F', 0xE2, 'mm_mm_m64', 'MMX'),
  e('PSRAD',     0x00, '0F', 0x72, 'mm_imm8',   'MMX', 4),
  e('PAVGB',     0x00, '0F', 0xE0, 'mm_mm_m64', 'SSE'),
  e('PAVGW',     0x00, '0F', 0xE3, 'mm_mm_m64', 'SSE'),
  e('PMAXUB',    0x00, '0F', 0xDE, 'mm_mm_m64', 'SSE'),
  e('PMAXSW',    0x00, '0F', 0xEE, 'mm_mm_m64', 'SSE'),
  e('PMINUB',    0x00, '0F', 0xDA, 'mm_mm_m64', 'SSE'),
  e('PMINSW',    0x00, '0F', 0xEA, 'mm_mm_m64', 'SSE'),
  e('PSADBW',    0x00, '0F', 0xF6, 'mm_mm_m64', 'SSE'),
  e('PSHUFW',    0x00, '0F', 0x70, 'mm_mm_m64_imm8', 'SSE'),
  e('PINSRW',    0x00, '0F', 0xC4, 'pinsrw_mm', 'SSE'),
  e('PEXTRW',    0x00, '0F', 0xC5, 'pextrw_mm', 'SSE'),
  e('PMOVMSKB',  0x00, '0F', 0xD7, 'r32_mm',    'SSE'),

  // --- SSE1 (Tek Duyarlıklı Float32, packed PS & scalar SS) ---
  e('MOVAPS',    0x00, '0F', 0x28, 'xmm_xmm_m128', 'SSE'),
  e('MOVAPS',    0x00, '0F', 0x29, 'xmm_m128_xmm', 'SSE'),
  e('MOVUPS',    0x00, '0F', 0x10, 'xmm_xmm_m128', 'SSE'),
  e('MOVUPS',    0x00, '0F', 0x11, 'xmm_m128_xmm', 'SSE'),
  e('MOVSS',     0xF3, '0F', 0x10, 'xmm_xmm_m32',  'SSE'),
  e('MOVSS',     0xF3, '0F', 0x11, 'xmm_m32_xmm',  'SSE'),
  e('MOVLPS',    0x00, '0F', 0x12, 'xmm_xmm_m64',  'SSE'),
  e('MOVLPS',    0x00, '0F', 0x13, 'xmm_m64_xmm',  'SSE'),
  e('MOVHPS',    0x00, '0F', 0x16, 'xmm_xmm_m64',  'SSE'),
  e('MOVHPS',    0x00, '0F', 0x17, 'xmm_m64_xmm',  'SSE'),
  e('MOVMSKPS',  0x00, '0F', 0x50, 'r32_xmm',      'SSE'),
  e('ADDPS',     0x00, '0F', 0x58, 'xmm_xmm_m128', 'SSE'),
  e('ADDSS',     0xF3, '0F', 0x58, 'xmm_xmm_m32',  'SSE'),
  e('SUBPS',     0x00, '0F', 0x5C, 'xmm_xmm_m128', 'SSE'),
  e('SUBSS',     0xF3, '0F', 0x5C, 'xmm_xmm_m32',  'SSE'),
  e('MULPS',     0x00, '0F', 0x59, 'xmm_xmm_m128', 'SSE'),
  e('MULSS',     0xF3, '0F', 0x59, 'xmm_xmm_m32',  'SSE'),
  e('DIVPS',     0x00, '0F', 0x5E, 'xmm_xmm_m128', 'SSE'),
  e('DIVSS',     0xF3, '0F', 0x5E, 'xmm_xmm_m32',  'SSE'),
  e('SQRTPS',    0x00, '0F', 0x51, 'xmm_xmm_m128', 'SSE'),
  e('SQRTSS',    0xF3, '0F', 0x51, 'xmm_xmm_m32',  'SSE'),
  e('RCPPS',     0x00, '0F', 0x53, 'xmm_xmm_m128', 'SSE'),
  e('RCPSS',     0xF3, '0F', 0x53, 'xmm_xmm_m32',  'SSE'),
  e('RSQRTPS',   0x00, '0F', 0x52, 'xmm_xmm_m128', 'SSE'),
  e('RSQRTSS',   0xF3, '0F', 0x52, 'xmm_xmm_m32',  'SSE'),
  e('MINPS',     0x00, '0F', 0x5D, 'xmm_xmm_m128', 'SSE'),
  e('MINSS',     0xF3, '0F', 0x5D, 'xmm_xmm_m32',  'SSE'),
  e('MAXPS',     0x00, '0F', 0x5F, 'xmm_xmm_m128', 'SSE'),
  e('MAXSS',     0xF3, '0F', 0x5F, 'xmm_xmm_m32',  'SSE'),
  e('ANDPS',     0x00, '0F', 0x54, 'xmm_xmm_m128', 'SSE'),
  e('ANDNPS',    0x00, '0F', 0x55, 'xmm_xmm_m128', 'SSE'),
  e('ORPS',      0x00, '0F', 0x56, 'xmm_xmm_m128', 'SSE'),
  e('XORPS',     0x00, '0F', 0x57, 'xmm_xmm_m128', 'SSE'),
  e('CMPPS',     0x00, '0F', 0xC2, 'xmm_xmm_m128_imm8', 'SSE'),
  e('CMPSS',     0xF3, '0F', 0xC2, 'xmm_xmm_m32_imm8',  'SSE'),
  e('COMISS',    0x00, '0F', 0x2F, 'xmm_xmm_m32',  'SSE'),
  e('UCOMISS',   0x00, '0F', 0x2E, 'xmm_xmm_m32',  'SSE'),
  e('SHUFPS',    0x00, '0F', 0xC6, 'xmm_xmm_m128_imm8', 'SSE'),
  e('UNPCKLPS',  0x00, '0F', 0x14, 'xmm_xmm_m128', 'SSE'),
  e('UNPCKHPS',  0x00, '0F', 0x15, 'xmm_xmm_m128', 'SSE'),
  e('CVTSI2SS',  0xF3, '0F', 0x2A, 'xmm_r32_64',   'SSE'),
  e('CVTSS2SI',  0xF3, '0F', 0x2D, 'r32_64_xmm',   'SSE'),
  e('CVTTSS2SI', 0xF3, '0F', 0x2C, 'r32_64_xmm',   'SSE'),

  // --- SSE2 (Çift Duyarlıklı Float64 + 128-bit XMM Tamsayı) ---
  e('MOVAPD',    0x66, '0F', 0x28, 'xmm_xmm_m128', 'SSE2'),
  e('MOVAPD',    0x66, '0F', 0x29, 'xmm_m128_xmm', 'SSE2'),
  e('MOVUPD',    0x66, '0F', 0x10, 'xmm_xmm_m128', 'SSE2'),
  e('MOVUPD',    0x66, '0F', 0x11, 'xmm_m128_xmm', 'SSE2'),
  e('MOVSD',     0xF2, '0F', 0x10, 'xmm_xmm_m64',  'SSE2'),
  e('MOVSD',     0xF2, '0F', 0x11, 'xmm_m64_xmm',  'SSE2'),
  e('MOVDQA',    0x66, '0F', 0x6F, 'xmm_xmm_m128', 'SSE2'),
  e('MOVDQA',    0x66, '0F', 0x7F, 'xmm_m128_xmm', 'SSE2'),
  e('MOVDQU',    0xF3, '0F', 0x6F, 'xmm_xmm_m128', 'SSE2'),
  e('MOVDQU',    0xF3, '0F', 0x7F, 'xmm_m128_xmm', 'SSE2'),
  e('MOVD',      0x66, '0F', 0x6E, 'xmm_r32_64',   'SSE2'),
  e('MOVD',      0x66, '0F', 0x7E, 'r32_64_xmm',   'SSE2'),
  e('MOVQ',      0xF3, '0F', 0x7E, 'xmm_xmm_m64',  'SSE2'),
  e('MOVQ',      0x66, '0F', 0xD6, 'xmm_m64_xmm',  'SSE2'),
  e('MOVQ',      0x66, '0F', 0x6E, 'xmm_r32_64',   'SSE2', undefined, true),
  e('MOVQ',      0x66, '0F', 0x7E, 'r32_64_xmm',   'SSE2', undefined, true),
  e('MOVMSKPD',  0x66, '0F', 0x50, 'r32_xmm',      'SSE2'),
  e('ADDPD',     0x66, '0F', 0x58, 'xmm_xmm_m128', 'SSE2'),
  e('ADDSD',     0xF2, '0F', 0x58, 'xmm_xmm_m64',  'SSE2'),
  e('SUBPD',     0x66, '0F', 0x5C, 'xmm_xmm_m128', 'SSE2'),
  e('SUBSD',     0xF2, '0F', 0x5C, 'xmm_xmm_m64',  'SSE2'),
  e('MULPD',     0x66, '0F', 0x59, 'xmm_xmm_m128', 'SSE2'),
  e('MULSD',     0xF2, '0F', 0x59, 'xmm_xmm_m64',  'SSE2'),
  e('DIVPD',     0x66, '0F', 0x5E, 'xmm_xmm_m128', 'SSE2'),
  e('DIVSD',     0xF2, '0F', 0x5E, 'xmm_xmm_m64',  'SSE2'),
  e('SQRTPD',    0x66, '0F', 0x51, 'xmm_xmm_m128', 'SSE2'),
  e('SQRTSD',    0xF2, '0F', 0x51, 'xmm_xmm_m64',  'SSE2'),
  e('MINPD',     0x66, '0F', 0x5D, 'xmm_xmm_m128', 'SSE2'),
  e('MINSD',     0xF2, '0F', 0x5D, 'xmm_xmm_m64',  'SSE2'),
  e('MAXPD',     0x66, '0F', 0x5F, 'xmm_xmm_m128', 'SSE2'),
  e('MAXSD',     0xF2, '0F', 0x5F, 'xmm_xmm_m64',  'SSE2'),
  e('ANDPD',     0x66, '0F', 0x54, 'xmm_xmm_m128', 'SSE2'),
  e('ANDNPD',    0x66, '0F', 0x55, 'xmm_xmm_m128', 'SSE2'),
  e('ORPD',      0x66, '0F', 0x56, 'xmm_xmm_m128', 'SSE2'),
  e('XORPD',     0x66, '0F', 0x57, 'xmm_xmm_m128', 'SSE2'),
  e('CMPPD',     0x66, '0F', 0xC2, 'xmm_xmm_m128_imm8', 'SSE2'),
  e('CMPSD',     0xF2, '0F', 0xC2, 'xmm_xmm_m64_imm8',  'SSE2'),
  e('COMISD',    0x66, '0F', 0x2F, 'xmm_xmm_m64',  'SSE2'),
  e('UCOMISD',   0x66, '0F', 0x2E, 'xmm_xmm_m64',  'SSE2'),
  e('SHUFPD',    0x66, '0F', 0xC6, 'xmm_xmm_m128_imm8', 'SSE2'),
  e('UNPCKLPD',  0x66, '0F', 0x14, 'xmm_xmm_m128', 'SSE2'),
  e('UNPCKHPD',  0x66, '0F', 0x15, 'xmm_xmm_m128', 'SSE2'),
  e('CVTSI2SD',  0xF2, '0F', 0x2A, 'xmm_r32_64',   'SSE2'),
  e('CVTSD2SI',  0xF2, '0F', 0x2D, 'r32_64_xmm',   'SSE2'),
  e('CVTTSD2SI', 0xF2, '0F', 0x2C, 'r32_64_xmm',   'SSE2'),
  e('CVTSS2SD',  0xF3, '0F', 0x5A, 'xmm_xmm_m32',  'SSE2'),
  e('CVTSD2SS',  0xF2, '0F', 0x5A, 'xmm_xmm_m64',  'SSE2'),
  e('CVTPS2PD',  0x00, '0F', 0x5A, 'xmm_xmm_m64',  'SSE2'),
  e('CVTPD2PS',  0x66, '0F', 0x5A, 'xmm_xmm_m128', 'SSE2'),
  e('CVTDQ2PS',  0x00, '0F', 0x5B, 'xmm_xmm_m128', 'SSE2'),
  e('CVTPS2DQ',  0x66, '0F', 0x5B, 'xmm_xmm_m128', 'SSE2'),
  e('CVTTPS2DQ', 0xF3, '0F', 0x5B, 'xmm_xmm_m128', 'SSE2'),
  e('CVTDQ2PD',  0xF3, '0F', 0xE6, 'xmm_xmm_m64',  'SSE2'),
  e('CVTPD2DQ',  0xF2, '0F', 0xE6, 'xmm_xmm_m128', 'SSE2'),
  e('CVTTPD2DQ', 0x66, '0F', 0xE6, 'xmm_xmm_m128', 'SSE2'),

  // SSE2 128-bit XMM Paketli Tamsayı
  e('PADDB',     0x66, '0F', 0xFC, 'xmm_xmm_m128', 'SSE2'),
  e('PADDW',     0x66, '0F', 0xFD, 'xmm_xmm_m128', 'SSE2'),
  e('PADDD',     0x66, '0F', 0xFE, 'xmm_xmm_m128', 'SSE2'),
  e('PADDQ',     0x66, '0F', 0xD4, 'xmm_xmm_m128', 'SSE2'),
  e('PADDSB',    0x66, '0F', 0xEC, 'xmm_xmm_m128', 'SSE2'),
  e('PADDSW',    0x66, '0F', 0xED, 'xmm_xmm_m128', 'SSE2'),
  e('PADDUSB',   0x66, '0F', 0xDC, 'xmm_xmm_m128', 'SSE2'),
  e('PADDUSW',   0x66, '0F', 0xDD, 'xmm_xmm_m128', 'SSE2'),
  e('PSUBB',     0x66, '0F', 0xF8, 'xmm_xmm_m128', 'SSE2'),
  e('PSUBW',     0x66, '0F', 0xF9, 'xmm_xmm_m128', 'SSE2'),
  e('PSUBD',     0x66, '0F', 0xFA, 'xmm_xmm_m128', 'SSE2'),
  e('PSUBQ',     0x66, '0F', 0xFB, 'xmm_xmm_m128', 'SSE2'),
  e('PSUBSB',    0x66, '0F', 0xE8, 'xmm_xmm_m128', 'SSE2'),
  e('PSUBSW',    0x66, '0F', 0xE9, 'xmm_xmm_m128', 'SSE2'),
  e('PSUBUSB',   0x66, '0F', 0xD8, 'xmm_xmm_m128', 'SSE2'),
  e('PSUBUSW',   0x66, '0F', 0xD9, 'xmm_xmm_m128', 'SSE2'),
  e('PMULLW',    0x66, '0F', 0xD5, 'xmm_xmm_m128', 'SSE2'),
  e('PMULHW',    0x66, '0F', 0xE5, 'xmm_xmm_m128', 'SSE2'),
  e('PMULHUW',   0x66, '0F', 0xE4, 'xmm_xmm_m128', 'SSE2'),
  e('PMULUDQ',   0x66, '0F', 0xF4, 'xmm_xmm_m128', 'SSE2'),
  e('PMADDWD',   0x66, '0F', 0xF5, 'xmm_xmm_m128', 'SSE2'),
  e('PAND',      0x66, '0F', 0xDB, 'xmm_xmm_m128', 'SSE2'),
  e('PANDN',     0x66, '0F', 0xDF, 'xmm_xmm_m128', 'SSE2'),
  e('POR',       0x66, '0F', 0xEB, 'xmm_xmm_m128', 'SSE2'),
  e('PXOR',      0x66, '0F', 0xEF, 'xmm_xmm_m128', 'SSE2'),
  e('PCMPEQB',   0x66, '0F', 0x74, 'xmm_xmm_m128', 'SSE2'),
  e('PCMPEQW',   0x66, '0F', 0x75, 'xmm_xmm_m128', 'SSE2'),
  e('PCMPEQD',   0x66, '0F', 0x76, 'xmm_xmm_m128', 'SSE2'),
  e('PCMPGTB',   0x66, '0F', 0x64, 'xmm_xmm_m128', 'SSE2'),
  e('PCMPGTW',   0x66, '0F', 0x65, 'xmm_xmm_m128', 'SSE2'),
  e('PCMPGTD',   0x66, '0F', 0x66, 'xmm_xmm_m128', 'SSE2'),
  e('PACKSSWB',  0x66, '0F', 0x63, 'xmm_xmm_m128', 'SSE2'),
  e('PACKSSDW',  0x66, '0F', 0x6B, 'xmm_xmm_m128', 'SSE2'),
  e('PACKUSWB',  0x66, '0F', 0x67, 'xmm_xmm_m128', 'SSE2'),
  e('PUNPCKLBW', 0x66, '0F', 0x60, 'xmm_xmm_m128', 'SSE2'),
  e('PUNPCKLWD', 0x66, '0F', 0x61, 'xmm_xmm_m128', 'SSE2'),
  e('PUNPCKLDQ', 0x66, '0F', 0x62, 'xmm_xmm_m128', 'SSE2'),
  e('PUNPCKLQDQ',0x66, '0F', 0x6C, 'xmm_xmm_m128', 'SSE2'),
  e('PUNPCKHBW', 0x66, '0F', 0x68, 'xmm_xmm_m128', 'SSE2'),
  e('PUNPCKHWD', 0x66, '0F', 0x69, 'xmm_xmm_m128', 'SSE2'),
  e('PUNPCKHDQ', 0x66, '0F', 0x6A, 'xmm_xmm_m128', 'SSE2'),
  e('PUNPCKHQDQ',0x66, '0F', 0x6D, 'xmm_xmm_m128', 'SSE2'),
  e('PSHUFD',    0x66, '0F', 0x70, 'xmm_xmm_m128_imm8', 'SSE2'),
  e('PSHUFHW',   0xF3, '0F', 0x70, 'xmm_xmm_m128_imm8', 'SSE2'),
  e('PSHUFLW',   0xF2, '0F', 0x70, 'xmm_xmm_m128_imm8', 'SSE2'),
  e('PSLLW',     0x66, '0F', 0xF1, 'xmm_xmm_m128', 'SSE2'),
  e('PSLLW',     0x66, '0F', 0x71, 'xmm_imm8',     'SSE2', 6),
  e('PSLLD',     0x66, '0F', 0xF2, 'xmm_xmm_m128', 'SSE2'),
  e('PSLLD',     0x66, '0F', 0x72, 'xmm_imm8',     'SSE2', 6),
  e('PSLLQ',     0x66, '0F', 0xF3, 'xmm_xmm_m128', 'SSE2'),
  e('PSLLQ',     0x66, '0F', 0x73, 'xmm_imm8',     'SSE2', 6),
  e('PSLLDQ',    0x66, '0F', 0x73, 'xmm_imm8',     'SSE2', 7),
  e('PSRLW',     0x66, '0F', 0xD1, 'xmm_xmm_m128', 'SSE2'),
  e('PSRLW',     0x66, '0F', 0x71, 'xmm_imm8',     'SSE2', 2),
  e('PSRLD',     0x66, '0F', 0xD2, 'xmm_xmm_m128', 'SSE2'),
  e('PSRLD',     0x66, '0F', 0x72, 'xmm_imm8',     'SSE2', 2),
  e('PSRLQ',     0x66, '0F', 0xD3, 'xmm_xmm_m128', 'SSE2'),
  e('PSRLQ',     0x66, '0F', 0x73, 'xmm_imm8',     'SSE2', 2),
  e('PSRLDQ',    0x66, '0F', 0x73, 'xmm_imm8',     'SSE2', 3),
  e('PSRAW',     0x66, '0F', 0xE1, 'xmm_xmm_m128', 'SSE2'),
  e('PSRAW',     0x66, '0F', 0x71, 'xmm_imm8',     'SSE2', 4),
  e('PSRAD',     0x66, '0F', 0xE2, 'xmm_xmm_m128', 'SSE2'),
  e('PSRAD',     0x66, '0F', 0x72, 'xmm_imm8',     'SSE2', 4),
  e('PAVGB',     0x66, '0F', 0xE0, 'xmm_xmm_m128', 'SSE2'),
  e('PAVGW',     0x66, '0F', 0xE3, 'xmm_xmm_m128', 'SSE2'),
  e('PMAXUB',    0x66, '0F', 0xDE, 'xmm_xmm_m128', 'SSE2'),
  e('PMAXSW',    0x66, '0F', 0xEE, 'xmm_xmm_m128', 'SSE2'),
  e('PMINUB',    0x66, '0F', 0xDA, 'xmm_xmm_m128', 'SSE2'),
  e('PMINSW',    0x66, '0F', 0xEA, 'xmm_xmm_m128', 'SSE2'),
  e('PSADBW',    0x66, '0F', 0xF6, 'xmm_xmm_m128', 'SSE2'),
  e('PINSRW',    0x66, '0F', 0xC4, 'pinsrw_xmm',   'SSE2'),
  e('PEXTRW',    0x66, '0F', 0xC5, 'pextrw_xmm',   'SSE2'),
  e('PMOVMSKB',  0x66, '0F', 0xD7, 'r32_xmm',      'SSE2'),

  // --- SSE3 ---
  e('HADDPS',    0xF2, '0F', 0x7C, 'xmm_xmm_m128', 'SSE3'),
  e('HADDPD',    0x66, '0F', 0x7C, 'xmm_xmm_m128', 'SSE3'),
  e('HSUBPS',    0xF2, '0F', 0x7D, 'xmm_xmm_m128', 'SSE3'),
  e('HSUBPD',    0x66, '0F', 0x7D, 'xmm_xmm_m128', 'SSE3'),
  e('ADDSUBPS',  0xF2, '0F', 0xD0, 'xmm_xmm_m128', 'SSE3'),
  e('ADDSUBPD',  0x66, '0F', 0xD0, 'xmm_xmm_m128', 'SSE3'),
  e('MOVSHDUP',  0xF3, '0F', 0x16, 'xmm_xmm_m128', 'SSE3'),
  e('MOVSLDUP',  0xF3, '0F', 0x12, 'xmm_xmm_m128', 'SSE3'),
  e('MOVDDUP',   0xF2, '0F', 0x12, 'xmm_xmm_m64',  'SSE3'),
  e('LDDQU',     0xF2, '0F', 0xF0, 'xmm_xmm_m128', 'SSE3'),

  // --- SSSE3 (0F 38 / 0F 3A) ---
  e('PSHUFB',    0x66, '0F38', 0x00, 'xmm_xmm_m128', 'SSSE3'),
  e('PHADDW',    0x66, '0F38', 0x01, 'xmm_xmm_m128', 'SSSE3'),
  e('PHADDD',    0x66, '0F38', 0x02, 'xmm_xmm_m128', 'SSSE3'),
  e('PHSUBW',    0x66, '0F38', 0x05, 'xmm_xmm_m128', 'SSSE3'),
  e('PHSUBD',    0x66, '0F38', 0x06, 'xmm_xmm_m128', 'SSSE3'),
  e('PMADDUBSW', 0x66, '0F38', 0x04, 'xmm_xmm_m128', 'SSSE3'),
  e('PABSB',     0x66, '0F38', 0x1C, 'xmm_xmm_m128', 'SSSE3'),
  e('PABSW',     0x66, '0F38', 0x1D, 'xmm_xmm_m128', 'SSSE3'),
  e('PABSD',     0x66, '0F38', 0x1E, 'xmm_xmm_m128', 'SSSE3'),
  e('PALIGNR',   0x66, '0F3A', 0x0F, 'xmm_xmm_m128_imm8', 'SSSE3'),

  // --- SSE4.1 & SSE4.2 ---
  e('PMULLD',    0x66, '0F38', 0x40, 'xmm_xmm_m128', 'SSE4_1'),
  e('PMULDQ',    0x66, '0F38', 0x28, 'xmm_xmm_m128', 'SSE4_1'),
  e('PCMPEQQ',   0x66, '0F38', 0x29, 'xmm_xmm_m128', 'SSE4_1'),
  e('PMINSB',    0x66, '0F38', 0x38, 'xmm_xmm_m128', 'SSE4_1'),
  e('PMINSD',    0x66, '0F38', 0x39, 'xmm_xmm_m128', 'SSE4_1'),
  e('PMINUW',    0x66, '0F38', 0x3A, 'xmm_xmm_m128', 'SSE4_1'),
  e('PMINUD',    0x66, '0F38', 0x3B, 'xmm_xmm_m128', 'SSE4_1'),
  e('PMAXSB',    0x66, '0F38', 0x3C, 'xmm_xmm_m128', 'SSE4_1'),
  e('PMAXSD',    0x66, '0F38', 0x3D, 'xmm_xmm_m128', 'SSE4_1'),
  e('PMAXUW',    0x66, '0F38', 0x3E, 'xmm_xmm_m128', 'SSE4_1'),
  e('PMAXUD',    0x66, '0F38', 0x3F, 'xmm_xmm_m128', 'SSE4_1'),
  e('PTEST',     0x66, '0F38', 0x17, 'xmm_xmm_m128', 'SSE4_1'),
  e('DPPS',      0x66, '0F3A', 0x40, 'xmm_xmm_m128_imm8', 'SSE4_1'),
  e('DPPD',      0x66, '0F3A', 0x41, 'xmm_xmm_m128_imm8', 'SSE4_1'),
  e('ROUNDPS',   0x66, '0F3A', 0x08, 'xmm_xmm_m128_imm8', 'SSE4_1'),
  e('ROUNDPD',   0x66, '0F3A', 0x09, 'xmm_xmm_m128_imm8', 'SSE4_1'),
  e('ROUNDSS',   0x66, '0F3A', 0x0A, 'xmm_xmm_m32_imm8',  'SSE4_1'),
  e('ROUNDSD',   0x66, '0F3A', 0x0B, 'xmm_xmm_m64_imm8',  'SSE4_1'),
  e('BLENDPS',   0x66, '0F3A', 0x0C, 'xmm_xmm_m128_imm8', 'SSE4_1'),
  e('BLENDPD',   0x66, '0F3A', 0x0D, 'xmm_xmm_m128_imm8', 'SSE4_1'),
  e('PBLENDW',   0x66, '0F3A', 0x0E, 'xmm_xmm_m128_imm8', 'SSE4_1'),
  e('PINSRB',    0x66, '0F3A', 0x20, 'pinsrb_xmm', 'SSE4_1'),
  e('PINSRD',    0x66, '0F3A', 0x22, 'pinsrd_xmm', 'SSE4_1'),
  e('PEXTRB',    0x66, '0F3A', 0x14, 'pextrb_xmm', 'SSE4_1'),
  e('PEXTRD',    0x66, '0F3A', 0x16, 'pextrd_xmm', 'SSE4_1'),
  e('PCMPGTQ',   0x66, '0F38', 0x37, 'xmm_xmm_m128', 'SSE4_2'),
];

export const SIMD_MNEMONICS: string[] = Array.from(new Set(SIMD_TABLE.map((x) => x.mnemonic)));
