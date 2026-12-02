import { Registers } from '../cpu/registers.js';
import { Flags } from '../cpu/flags.js';
import { getCpuSpec, isCpuAtLeast, hasCpuFeature, type CpuArch } from '../cpu/isaSpec.js';
import { readStForDisplay } from '../cpu/fpu.js';

export type NumberFormat = 'hex' | 'dec' | 'bin';

export const REG_INFO: Record<string, { title: string; desc: string }> = {
  // General Purpose Registers
  'A': {
    title: 'AX - Accumulator Register (Biriktirici)',
    desc: 'Birincil aritmetik, mantık ve G/Ç (I/O) yazmacı. Çarpma/bölme ve sistem çağrılarında temeldir. AH (yüksek 8-bit) ve AL (düşük 8-bit) olarak ayrılır.'
  },
  'B': {
    title: 'BX - Base Register (Taban Yazmacı)',
    desc: 'Taban adresleme yazmacı. Bellek erişimlerinde dolaylı adresleme [BX] için kullanılabilen genel amaçlı veri yazmacıdır. (BH ve BL).'
  },
  'C': {
    title: 'CX - Count Register (Sayaç Yazmacı)',
    desc: 'Sayaç yazmacı. LOOP döngülerinde, REP dizi tekrarlarında ve bit kaydırma/döndürme (SHL, ROL vb.) işlemlerinde otomatik sayaçtır. (CH ve CL).'
  },
  'D': {
    title: 'DX - Data Register (Veri Yazmacı)',
    desc: 'Veri yazmacı. Çarpma ve bölmelerde AX/EAX/RAX ile eşleşir. Ayrıca IN/OUT port adreslemesinde DX kullanılır. (DH ve DL).'
  },
  'EAX': { title: 'EAX - 32-bit Accumulator', desc: '80386+ 32-bit birincil aritmetik ve dönüş değeri yazmacı (alt 16-bit: AX).' },
  'EBX': { title: 'EBX - 32-bit Base Register', desc: '80386+ 32-bit taban adresleme ve genel amaçlı veri yazmacı.' },
  'ECX': { title: 'ECX - 32-bit Counter Register', desc: '80386+ 32-bit döngü ve dizi tekrar sayacı.' },
  'EDX': { title: 'EDX - 32-bit Data Register', desc: '80386+ 32-bit çarpma/bölme (EDX:EAX) ve G/Ç port yazmacı.' },
  'ESI': { title: 'ESI - 32-bit Source Index', desc: '80386+ 32-bit kaynak indeks ve SIB adresleme yazmacı.' },
  'EDI': { title: 'EDI - 32-bit Destination Index', desc: '80386+ 32-bit hedef indeks ve SIB adresleme yazmacı.' },
  'ESP': { title: 'ESP - 32-bit Stack Pointer', desc: '80386+ 32-bit yığın tepe işaretçisi.' },
  'EBP': { title: 'EBP - 32-bit Base Pointer', desc: '80386+ 32-bit yığın çerçevesi (stack frame) taban işaretçisi.' },
  'EIP': { title: 'EIP - 32-bit Instruction Pointer', desc: '80386+ yürütülecek bir sonraki komutun 32-bit doğrusal ofset adresi.' },
  'RAX': { title: 'RAX - 64-bit Accumulator', desc: 'x86-64 64-bit birincil aritmetik, SYSCALL numarası ve dönüş değeri yazmacı.' },
  'RBX': { title: 'RBX - 64-bit Base Register', desc: 'x86-64 64-bit callee-saved genel amaçlı yazmaç.' },
  'RCX': { title: 'RCX - 64-bit Counter / Arg 4', desc: 'x86-64 64-bit sayaç ve SYSCALL dönüş RIP kaydı.' },
  'RDX': { title: 'RDX - 64-bit Data / Arg 3', desc: 'x86-64 64-bit veri (RDX:RAX) ve 3. fonksiyon argümanı yazmacı.' },
  'RSI': { title: 'RSI - 64-bit Source Index / Arg 2', desc: 'x86-64 64-bit kaynak indeks ve System V ABI 2. argüman yazmacı.' },
  'RDI': { title: 'RDI - 64-bit Destination Index / Arg 1', desc: 'x86-64 64-bit hedef indeks ve System V ABI 1. argüman yazmacı.' },
  'RSP': { title: 'RSP - 64-bit Stack Pointer', desc: 'x86-64 64-bit yığın tepe işaretçisi (PUSH/POP 8 bayt ilerler).' },
  'RBP': { title: 'RBP - 64-bit Frame Pointer', desc: 'x86-64 64-bit yığın çerçevesi taban işaretçisi.' },
  'RIP': { title: 'RIP - 64-bit Instruction Pointer', desc: 'x86-64 64-bit komut işaretçisi; [RIP + disp32] bağıl adreslemeyi destekler.' },

  // Segment & System Registers
  'SS': {
    title: 'SS - Stack Segment (Yığın Segmenti)',
    desc: 'Yığın bölgesinin başlangıç segment adresini tutar. SP ve BP işaretçileri varsayılan olarak SS segmentini referans alır.'
  },
  'DS': {
    title: 'DS - Data Segment (Veri Segmenti)',
    desc: 'Programın verilerinin ve değişkenlerinin saklandığı varsayılan veri segmentidir. [offset] adreslemeleri DS tabanlıdır.'
  },
  'ES': {
    title: 'ES - Extra Segment (Ek Segment)',
    desc: 'Ek veri segmenti. Özellikle dizi ve metin komutlarında (MOVSB, STOSB vb.) hedef bellek alanını (ES:DI) belirler.'
  },
  'CS': {
    title: 'CS - Code Segment (Kod Segmenti)',
    desc: 'Yürütülen makine kodlarının bulunduğu kod segmenti. IP (Instruction Pointer) ile birlikte fiziksel yürütme adresini oluşturur.'
  },
  'FS': {
    title: 'FS - Ek Veri Segmenti (80386+)',
    desc: '80386 ile eklenen ekstra segment yazmacı; modern işletim sistemlerinde Thread-Local Storage (TLS) tabanı olarak kullanılır.'
  },
  'GS': {
    title: 'GS - Ek Veri Segmenti (80386+)',
    desc: '80386 ile eklenen ekstra segment yazmacı; çekirdek veri yapıları ve TLS erişiminde kullanılır.'
  },
  'CR0': {
    title: 'CR0 - Control Register 0 (80386+)',
    desc: 'İşlemci çalışma modu denetim yazmacı (PE: Protected Mode, PG: Paging, MP/EM/TS bayrakları; alt 16-biti 80286 MSW).'
  },
  'MSW': {
    title: 'MSW - Machine Status Word (80286)',
    desc: '80286 Korumalı Mod (PE) ve sistem durum yazmacı (80386+ CR0 yazmacının alt 16 biti).'
  },

  // Pointer & Index Registers
  'SP': {
    title: 'SP - Stack Pointer (Yığın İşaretçisi)',
    desc: 'Yığının (Stack) en üst noktasının ofset adresini tutar. PUSH ile 2 bayt azalır, POP ile 2 bayt artar.'
  },
  'BP': {
    title: 'BP - Base Pointer (Taban İşaretçisi)',
    desc: 'Yığındaki altprogram parametrelerine ve yerel değişkenlere erişmek için kullanılan taban ofset işaretçisidir ([BP+offset]).'
  },
  'SI': {
    title: 'SI - Source Index (Kaynak İndeksi)',
    desc: 'Kaynak bellek indeks işaretçisi. Dizi komutlarında (MOVSB, LODSB vb.) kaynak adresi (DS:SI) olarak kullanılır.'
  },
  'DI': {
    title: 'DI - Destination Index (Hedef İndeksi)',
    desc: 'Hedef bellek indeks işaretçisi. Dizi komutlarında (MOVSB, STOSB vb.) hedef adresi (ES:DI) olarak kullanılır.'
  },
  'IP': {
    title: 'IP - Instruction Pointer (Komut İşaretçisi)',
    desc: 'Yürütülecek bir sonraki komutun ofset adresini gösterir. Doğrudan MOV ile değiştirilemez; atlama (JMP), çağrı (CALL) veya RET ile değişir.'
  },

  // Status & Control Flags
  'OF': {
    title: 'OF - Overflow Flag (Taşma Bayrağı)',
    desc: 'İşaretli (signed) aritmetik işlemlerde sonuç hedefin kapasitesini aştığında 1 olur.'
  },
  'DF': {
    title: 'DF - Direction Flag (Yön Bayrağı)',
    desc: 'Dizi/string komutlarında yönü belirler. 0 ise ileri/artan adresler (CLD), 1 ise geri/azalan adresler (STD).'
  },
  'IF': {
    title: 'IF - Interrupt Flag (Kesme Bayrağı)',
    desc: 'Dış donanım kesmelerini etkinleştirir (STI: 1) veya devre dışı bırakır/maskeler (CLI: 0).'
  },
  'TF': {
    title: 'TF - Trap Flag (Adım Bayrağı)',
    desc: 'Tek adımda hata ayıklama (single-step debug) modunu etkinleştirir. Her komuttan sonra INT 1 üretir.'
  },
  'SF': {
    title: 'SF - Sign Flag (İşaret Bayrağı)',
    desc: 'Yapılan işlemin en yüksek biti 1 ise (negatifse) 1, pozitifse 0 olur.'
  },
  'ZF': {
    title: 'ZF - Zero Flag (Sıfır Bayrağı)',
    desc: 'İşlem sonucu 0 olduğunda 1 olur. CMP veya SUB sonrası eşitlik kontrollerinde (JE, JZ) kullanılır.'
  },
  'AF': {
    title: 'AF - Auxiliary Carry Flag (Yardımcı Elde)',
    desc: 'Düşük 4-bitlik parçadan (nibble) 4. bite taşma olduğunda 1 olur. BCD (DAA, AAA vb.) aritmetiğinde kullanılır.'
  },
  'PF': {
    title: 'PF - Parity Flag (Eşlik Bayrağı)',
    desc: 'Sonucun en düşük baytındaki 1 bitlerinin sayısı çift ise 1, tek ise 0 olur.'
  },
  'CF': {
    title: 'CF - Carry Flag (Elde Bayrağı)',
    desc: 'İşaretsiz (unsigned) aritmetikte taşma veya çıkarmada borç oluştuğunda 1 olur.'
  },
  'NT': { title: 'NT - Nested Task (80286+)', desc: 'İç içe görev bağlantısı (IRET görev geçişi) bayrağı.' },
  'RF': { title: 'RF - Resume Flag (80386+)', desc: 'Hata ayıklama istisnalarını geçici bastırma bayrağı.' },
  'VM': { title: 'VM - Virtual 8086 Mode (80386+)', desc: 'Korumalı mod içinde Sanal 8086 uyumluluk modu bayrağı.' },
  'AC': { title: 'AC - Alignment Check (80486+)', desc: 'Hizasız bellek erişimi denetim bayrağı.' },
  'ID': { title: 'ID - Identification Flag (Pentium+)', desc: 'Değiştirilebilmesi CPUID komutunun desteklendiğini gösterir.' },
};

export class RegisterPanel {
  private container: HTMLElement;
  private currentFormat: NumberFormat = 'hex';
  private arch: CpuArch = '8086';
  private showFpuPanel = false;
  private showSimdPanel = false;
  private lastRegs?: Registers;
  private lastFlags?: Flags;

  constructor(container: HTMLElement, arch: CpuArch = '8086') {
    this.container = container;
    this.arch = arch;
  }

  setExtrasVisibility(opts: { showFpu?: boolean; showSimd?: boolean }): void {
    if (opts.showFpu !== undefined) this.showFpuPanel = opts.showFpu;
    if (opts.showSimd !== undefined) this.showSimdPanel = opts.showSimd;
    if (this.lastRegs && this.lastFlags) {
      this.update(this.lastRegs, this.lastFlags);
    }
  }

  setArch(arch: CpuArch): void {
    this.arch = arch;
    if (this.lastRegs && this.lastFlags) {
      this.update(this.lastRegs, this.lastFlags);
    }
  }

  getArch(): CpuArch {
    return this.arch;
  }

  setFormat(fmt: NumberFormat): void {
    this.currentFormat = fmt;
    if (this.lastRegs && this.lastFlags) {
      this.update(this.lastRegs, this.lastFlags);
    }
  }

  getFormat(): NumberFormat {
    return this.currentFormat;
  }

  update(regs: Registers, flags: Flags, changedRegs: string[] = [], _changedFlags: string[] = []): void {
    this.lastRegs = regs;
    this.lastFlags = flags;

    const spec = getCpuSpec(this.arch);
    const changedSet = new Set(changedRegs.map(r => r.toUpperCase()));
    const isChanged = (...names: string[]) => names.some(n => changedSet.has(n.toUpperCase()));

    const format8 = (v: number): string => {
      const u = v & 0xFF;
      if (this.currentFormat === 'dec') return u.toString(10);
      if (this.currentFormat === 'bin') return u.toString(2).padStart(8, '0');
      return u.toString(16).toUpperCase().padStart(2, '0');
    };

    const format16 = (v: number): string => {
      const u = v & 0xFFFF;
      if (this.currentFormat === 'dec') return u.toString(10);
      if (this.currentFormat === 'bin') return u.toString(2).padStart(16, '0');
      return u.toString(16).toUpperCase().padStart(4, '0');
    };

    const format32 = (v: number): string => {
      const u = v >>> 0;
      if (this.currentFormat === 'dec') return u.toString(10);
      if (this.currentFormat === 'bin') return u.toString(2).padStart(32, '0');
      return u.toString(16).toUpperCase().padStart(8, '0');
    };

    const format64 = (v: bigint): string => {
      const u = BigInt.asUintN(64, v);
      if (this.currentFormat === 'dec') return u.toString(10);
      if (this.currentFormat === 'bin') return u.toString(2).padStart(64, '0');
      return u.toString(16).toUpperCase().padStart(16, '0');
    };

    const flagCell = (name: string, val: boolean) => {
      const activeClass = val ? 'flag-val-active' : '';
      const info = REG_INFO[name] || { title: name, desc: '' };
      return `
        <div class="flag-item-wrap">
          <div class="flag-col-header">
            <span>${name}</span>
            <span class="info-btn" data-info-title="${info.title}" data-info-desc="${info.desc}" tabindex="-1">i</span>
          </div>
          <div class="flag-col-val ${activeClass}">${val ? '1' : '0'}</div>
        </div>
      `;
    };

    const singleRowStr = (label: string, formattedVal: string, aliases: string[], customDesc?: string) => {
      const flash = isChanged(label, ...aliases) ? 'cell-flash' : '';
      const info = REG_INFO[label] || { title: label, desc: customDesc || `${label} yazmacı` };
      return `
        <div class="table-row-item ${this.currentFormat === 'bin' ? 'bin-font' : ''}">
          <span class="reg-label-cell">
            ${label}
            <span class="info-btn" data-info-title="${info.title}" data-info-desc="${info.desc}" tabindex="-1">i</span>
          </span>
          <span class="${flash} reg-value-mono">${formattedVal}</span>
        </div>
      `;
    };

    const renderFpuCard = (): string => {
      if (!this.showFpuPanel) return '';
      const vals = Array.from({ length: 8 }, (_, i) => readStForDisplay(regs, i));
      const hasActive = vals.some((v) => v !== null);
      const rows = vals.map((v, i) => {
        const display = v === null ? '—' : (Number.isFinite(v) ? Number(v.toPrecision(8)).toString() : String(v));
        const flash = isChanged(`ST${i}`, `ST(${i})`) ? 'cell-flash' : '';
        return `
          <div class="table-row-item">
            <span class="reg-label-cell">ST(${i})</span>
            <span class="${flash} reg-value-mono">${display}</span>
          </div>
        `;
      }).join('');
      return `
        <details class="black-card fpu-card" style="margin-top: 10px;" ${hasActive ? 'open' : ''}>
          <summary class="black-card-header flex-header" style="cursor: pointer;">
            <span>x87 FPU (TOP=${regs.fpuTop} SW=0x${regs.fpuSw.toString(16).toUpperCase().padStart(4, '0')} CW=0x${regs.fpuCw.toString(16).toUpperCase().padStart(4, '0')})</span>
            <span class="info-btn" data-info-title="x87 FPU Yığını (ST0–ST7)" data-info-desc="8 adet 80-bit kayan nokta yazmacı (yığın düzeni). TOP aktif tepeyi, SW durum sözcüğünü, CW denetim sözcüğünü gösterir." tabindex="-1">i</span>
          </summary>
          <div class="black-card-body">${rows}</div>
        </details>
      `;
    };

    const renderSimdCard = (): string => {
      if (!this.showSimdPanel) return '';
      if (!hasCpuFeature(this.arch, 'SSE') && !hasCpuFeature(this.arch, 'MMX')) return '';
      const isAvx = hasCpuFeature(this.arch, 'AVX');
      const count = spec.wordBits === 64 ? 16 : 8;
      const prefix = isAvx ? 'YMM' : 'XMM';
      const bytesPer = isAvx ? 32 : 16;
      const dv = new DataView(regs.vec.buffer, regs.vec.byteOffset, regs.vec.byteLength);
      let anyNonZero = false;
      const rows: string[] = [];
      for (let i = 0; i < count; i++) {
        const off = i * 32;
        let nz = false;
        for (let b = 0; b < bytesPer; b++) { if (regs.vec[off + b] !== 0) { nz = true; break; } }
        if (nz) anyNonZero = true;
        const f0 = dv.getFloat32(off, true);
        const f1 = dv.getFloat32(off + 4, true);
        const f2 = dv.getFloat32(off + 8, true);
        const f3 = dv.getFloat32(off + 12, true);
        const summary = nz ? `[${Number(f0.toPrecision(4))}, ${Number(f1.toPrecision(4))}, ${Number(f2.toPrecision(4))}, ${Number(f3.toPrecision(4))}${isAvx ? ', …' : ''}]` : '0';
        rows.push(`<div class="table-row-item"><span class="reg-label-cell">${prefix}${i}</span><span class="reg-value-mono">${summary}</span></div>`);
      }
      return `
        <details class="black-card simd-card" style="margin-top: 10px;" ${anyNonZero ? 'open' : ''}>
          <summary class="black-card-header flex-header" style="cursor: pointer;">
            <span>SIMD (${prefix}0–${count - 1} · MXCSR=0x${regs.mxcsr.toString(16).toUpperCase().padStart(4, '0')})</span>
            <span class="info-btn" data-info-title="SIMD Vektör Yazmaçları" data-info-desc="SSE (128-bit XMM) ve AVX (256-bit YMM) vektör yazmaçları. MXCSR kayan nokta denetim/durum yazmacıdır." tabindex="-1">i</span>
          </summary>
          <div class="black-card-body">${rows.join('')}</div>
        </details>
      `;
    };

    // ========================================================================
    // 64-BIT MODE (x86_64)
    // ========================================================================
    if (spec.wordBits === 64) {
      this.container.innerHTML = `
        <div class="cpu-top-block cpu-arch-64">
          <div class="top-tables-grid top-tables-grid-64">
            <div class="black-card">
              <div class="black-card-header flex-header">
                <span>64-bit GPR (RAX–RIP)</span>
                <span class="info-btn" data-info-title="64-bit Genel ve İşaretçi Yazmaçlar" data-info-desc="x86-64 Long Mode birincil 64-bit yazmaçlar. 32-bit alt yazmaca (EAX vb.) yazıldığında üst 32 bit otomatik sıfırlanır." tabindex="-1">i</span>
              </div>
              <div class="black-card-body">
                ${singleRowStr('RAX', format64(regs.rax), ['EAX', 'AX', 'AH', 'AL'])}
                ${singleRowStr('RBX', format64(regs.rbx), ['EBX', 'BX', 'BH', 'BL'])}
                ${singleRowStr('RCX', format64(regs.rcx), ['ECX', 'CX', 'CH', 'CL'])}
                ${singleRowStr('RDX', format64(regs.rdx), ['EDX', 'DX', 'DH', 'DL'])}
                ${singleRowStr('RSI', format64(regs.rsi), ['ESI', 'SI', 'SIL'])}
                ${singleRowStr('RDI', format64(regs.rdi), ['EDI', 'DI', 'DIL'])}
                ${singleRowStr('RBP', format64(regs.rbp), ['EBP', 'BP', 'BPL'])}
                ${singleRowStr('RSP', format64(regs.rsp), ['ESP', 'SP', 'SPL'])}
                ${singleRowStr('RIP', format64(regs.rip), ['EIP', 'IP'])}
              </div>
            </div>

            <div class="black-card">
              <div class="black-card-header flex-header">
                <span>R8–R15 &amp; Seg</span>
                <span class="info-btn" data-info-title="x86-64 Ek Yazmaçlar (R8–R15)" data-info-desc="REX önekiyle erişilen 8 yeni 64-bit genel amaçlı yazmaç (R8D/R8W/R8B alt görünümleriyle) ve segment seçiciler." tabindex="-1">i</span>
              </div>
              <div class="black-card-body">
                ${singleRowStr('R8', format64(regs.r8), ['R8D', 'R8W', 'R8B'], 'x86-64 64-bit genel amaçlı yazmaç (System V 5. argüman)')}
                ${singleRowStr('R9', format64(regs.r9), ['R9D', 'R9W', 'R9B'], 'x86-64 64-bit genel amaçlı yazmaç (System V 6. argüman)')}
                ${singleRowStr('R10', format64(regs.r10), ['R10D', 'R10W', 'R10B'], 'x86-64 64-bit geçici (caller-saved) yazmaç')}
                ${singleRowStr('R11', format64(regs.r11), ['R11D', 'R11W', 'R11B'], 'x86-64 64-bit geçici yazmaç (SYSCALL RFLAGS kaydı)')}
                ${singleRowStr('R12', format64(regs.r12), ['R12D', 'R12W', 'R12B'], 'x86-64 64-bit kalıcı (callee-saved) yazmaç')}
                ${singleRowStr('R13', format64(regs.r13), ['R13D', 'R13W', 'R13B'], 'x86-64 64-bit kalıcı (callee-saved) yazmaç')}
                ${singleRowStr('R14', format64(regs.r14), ['R14D', 'R14W', 'R14B'], 'x86-64 64-bit kalıcı (callee-saved) yazmaç')}
                ${singleRowStr('R15', format64(regs.r15), ['R15D', 'R15W', 'R15B'], 'x86-64 64-bit kalıcı (callee-saved) yazmaç')}
                <div class="reg-compact-seg-strip">
                  <span>CS:${format16(regs.cs)}</span>
                  <span>DS:${format16(regs.ds)}</span>
                  <span>SS:${format16(regs.ss)}</span>
                  <span>FS:${format16(regs.fs)}</span>
                  <span>GS:${format16(regs.gs)}</span>
                </div>
              </div>
            </div>
          </div>

          <div class="flags-card" style="margin-top: 10px;">
            <div class="black-card-header flex-header">
              <span>RFLAGS (64-bit): 0x${flags.toQword().toString(16).toUpperCase().padStart(8, '0')}</span>
              <span class="info-btn" data-info-title="RFLAGS Yazmacı (64-bit)" data-info-desc="x86-64 durum, kontrol ve sistem bayrakları." tabindex="-1">i</span>
            </div>
            <div class="flags-grid-table flags-grid-extended">
              ${flagCell('OF', flags.of)}
              ${flagCell('DF', flags.df)}
              ${flagCell('IF', flags.if)}
              ${flagCell('TF', flags.tf)}
              ${flagCell('SF', flags.sf)}
              ${flagCell('ZF', flags.zf)}
              ${flagCell('AF', flags.af)}
              ${flagCell('PF', flags.pf)}
              ${flagCell('CF', flags.cf)}
              ${flagCell('NT', flags.nt)}
              ${flagCell('RF', flags.rf)}
              ${flagCell('AC', flags.ac)}
              ${flagCell('ID', flags.id)}
            </div>
          </div>
          ${renderFpuCard()}
          ${renderSimdCard()}
        </div>
      `;
      return;
    }

    // ========================================================================
    // 32-BIT MODE (80386, 80486, Pentium)
    // ========================================================================
    if (spec.wordBits === 32) {
      this.container.innerHTML = `
        <div class="cpu-top-block cpu-arch-32">
          <div class="top-tables-grid">
            <div class="black-card">
              <div class="black-card-header flex-header">
                <span>32-bit GPR</span>
                <span class="info-btn" data-info-title="32-bit Genel Amaçlı Yazmaçlar (IA-32)" data-info-desc="EAX, EBX, ECX, EDX, ESI ve EDI 32-bit veri ve indeks yazmaçlarıdır." tabindex="-1">i</span>
              </div>
              <div class="black-card-body">
                ${singleRowStr('EAX', format32(regs.eax), ['AX', 'AH', 'AL'])}
                ${singleRowStr('EBX', format32(regs.ebx), ['BX', 'BH', 'BL'])}
                ${singleRowStr('ECX', format32(regs.ecx), ['CX', 'CH', 'CL'])}
                ${singleRowStr('EDX', format32(regs.edx), ['DX', 'DH', 'DL'])}
                ${singleRowStr('ESI', format32(regs.esi), ['SI'])}
                ${singleRowStr('EDI', format32(regs.edi), ['DI'])}
              </div>
            </div>

            <div class="black-card">
              <div class="black-card-header flex-header">
                <span>Segmentler</span>
                <span class="info-btn" data-info-title="Segment Yazmaçları (CS–GS)" data-info-desc="80386 ile FS ve GS eklenerek toplam 6 segment yazmacı bulunur." tabindex="-1">i</span>
              </div>
              <div class="black-card-body">
                ${singleRowStr('CS', format16(regs.cs), [])}
                ${singleRowStr('DS', format16(regs.ds), [])}
                ${singleRowStr('ES', format16(regs.es), [])}
                ${singleRowStr('SS', format16(regs.ss), [])}
                ${singleRowStr('FS', format16(regs.fs), [])}
                ${singleRowStr('GS', format16(regs.gs), [])}
              </div>
            </div>

            <div class="black-card">
              <div class="black-card-header flex-header">
                <span>İşaretçi &amp; Sistem</span>
                <span class="info-btn" data-info-title="32-bit İşaretçi ve Denetim Yazmaçları" data-info-desc="ESP, EBP, EIP 32-bit işaretçileri ve CR0 sistem kontrol yazmacı." tabindex="-1">i</span>
              </div>
              <div class="black-card-body">
                ${singleRowStr('ESP', format32(regs.esp), ['SP'])}
                ${singleRowStr('EBP', format32(regs.ebp), ['BP'])}
                ${singleRowStr('EIP', format32(regs.eip), ['IP'])}
                ${singleRowStr('CR0', format32(regs.cr0), ['MSW'])}
              </div>
            </div>
          </div>

          <div class="flags-card" style="margin-top: 12px;">
            <div class="black-card-header flex-header">
              <span>EFLAGS (32-bit): 0x${flags.toDword(this.arch).toString(16).toUpperCase().padStart(8, '0')}</span>
              <span class="info-btn" data-info-title="EFLAGS Yazmacı (32-bit)" data-info-desc="IA-32 durum ve sistem bayrakları (OF..CF, NT, RF, VM, AC, ID)." tabindex="-1">i</span>
            </div>
            <div class="flags-grid-table flags-grid-extended">
              ${flagCell('OF', flags.of)}
              ${flagCell('DF', flags.df)}
              ${flagCell('IF', flags.if)}
              ${flagCell('TF', flags.tf)}
              ${flagCell('SF', flags.sf)}
              ${flagCell('ZF', flags.zf)}
              ${flagCell('AF', flags.af)}
              ${flagCell('PF', flags.pf)}
              ${flagCell('CF', flags.cf)}
              ${flagCell('NT', flags.nt)}
              ${flagCell('RF', flags.rf)}
              ${flagCell('VM', flags.vm)}
              ${isCpuAtLeast(this.arch, '80486') ? flagCell('AC', flags.ac) : ''}
              ${isCpuAtLeast(this.arch, 'pentium') ? flagCell('ID', flags.id) : ''}
            </div>
          </div>
          ${renderFpuCard()}
          ${renderSimdCard()}
        </div>
      `;
      return;
    }

    // ========================================================================
    // 16-BIT MODE (8086, 80186, 80286)
    // ========================================================================
    const regRow = (label: string, hVal: number, lVal: number, hName: string, lName: string) => {
      const flashH = isChanged(hName, `${label}X`) ? 'cell-flash' : '';
      const flashL = isChanged(lName, `${label}X`) ? 'cell-flash' : '';
      const info = REG_INFO[label] || { title: label, desc: '' };
      return `
        <div class="table-row-split ${this.currentFormat === 'bin' ? 'bin-font' : ''}">
          <span class="reg-label-cell">
            ${label}
            <span class="info-btn" data-info-title="${info.title}" data-info-desc="${info.desc}" tabindex="-1">i</span>
          </span>
          <span class="${flashH}">${format8(hVal)}</span>
          <span class="${flashL}">${format8(lVal)}</span>
        </div>
      `;
    };

    const singleRow = (label: string, val: number, name: string) => {
      const flash = isChanged(name) ? 'cell-flash' : '';
      const info = REG_INFO[label] || { title: label, desc: '' };
      return `
        <div class="table-row-item ${this.currentFormat === 'bin' ? 'bin-font' : ''}">
          <span class="reg-label-cell">
            ${label}
            <span class="info-btn" data-info-title="${info.title}" data-info-desc="${info.desc}" tabindex="-1">i</span>
          </span>
          <span class="${flash}">${format16(val)}</span>
        </div>
      `;
    };

    this.container.innerHTML = `
      <div class="cpu-top-block">
        <!-- 3 Columns: Reg | Segments | Pointers -->
        <div class="top-tables-grid">
          <!-- Reg (A, B, C, D with H, L) -->
          <div class="black-card">
            <div class="black-card-header reg-header-split">
              <span class="header-with-info">
                Reg
                <span class="info-btn" data-info-title="Genel Amaçlı Yazmaçlar (16-bit)" data-info-desc="AX, BX, CX, DX genel amaçlı veri yazmaçlarıdır. Her biri 8-bitlik High (H) ve Low (L) parçalara bölünerek de kullanılabilir." tabindex="-1">i</span>
              </span>
              <span>H</span>
              <span>L</span>
            </div>
            <div class="black-card-body">
              ${regRow('A', regs.ah, regs.al, 'AH', 'AL')}
              ${regRow('B', regs.bh, regs.bl, 'BH', 'BL')}
              ${regRow('C', regs.ch, regs.cl, 'CH', 'CL')}
              ${regRow('D', regs.dh, regs.dl, 'DH', 'DL')}
            </div>
          </div>

          <!-- Segments (SS, DS, ES, CS) -->
          <div class="black-card">
            <div class="black-card-header flex-header">
              <span>Segmentler</span>
              <span class="info-btn" data-info-title="Segment Yazmaçları (16-bit)" data-info-desc="8086'nın 1 MB belleği 64 KB'lık segmentlere ayrılmıştır. Fiziksel Adres = (Segment × 16) + Ofset formülü ile 20-bit adres oluşturulur." tabindex="-1">i</span>
            </div>
            <div class="black-card-body">
              ${singleRow('SS', regs.ss, 'SS')}
              ${singleRow('DS', regs.ds, 'DS')}
              ${singleRow('ES', regs.es, 'ES')}
              ${singleRow('CS', regs.cs, 'CS')}
              ${this.arch === '80286' ? singleRow('MSW', regs.msw, 'MSW') : ''}
            </div>
          </div>

          <!-- Pointers (SP, BP, SI, DI, IP) -->
          <div class="black-card">
            <div class="black-card-header flex-header">
              <span>İşaretçiler</span>
              <span class="info-btn" data-info-title="Gösterici ve İndeks Yazmaçları" data-info-desc="Yığın işaretçileri (SP, BP), dizi indeksleri (SI, DI) ve komut işaretçisini (IP) barındırır." tabindex="-1">i</span>
            </div>
            <div class="black-card-body">
              ${singleRow('SP', regs.sp, 'SP')}
              ${singleRow('BP', regs.bp, 'BP')}
              ${singleRow('SI', regs.si, 'SI')}
              ${singleRow('DI', regs.di, 'DI')}
              ${singleRow('IP', regs.ip, 'IP')}
            </div>
          </div>
        </div>

        <!-- Flags Table -->
        <div class="flags-card" style="margin-top: 12px;">
          <div class="black-card-header flex-header">
            <span>Bayraklar</span>
            <span class="info-btn" data-info-title="Bayraklar Yazmacı (FLAGS Register)" data-info-desc="Son yapılan aritmetik ve mantıksal işlemlerin sonuçlarını (ZF, CF, SF vb.) ve işlemci kontrol modlarını (DF, IF vb.) tutar." tabindex="-1">i</span>
          </div>
          <div class="flags-grid-table ${this.arch === '80286' ? 'flags-grid-extended' : ''}">
            ${flagCell('OF', flags.of)}
            ${flagCell('DF', flags.df)}
            ${flagCell('IF', flags.if)}
            ${flagCell('TF', flags.tf)}
            ${flagCell('SF', flags.sf)}
            ${flagCell('ZF', flags.zf)}
            ${flagCell('AF', flags.af)}
            ${flagCell('PF', flags.pf)}
            ${flagCell('CF', flags.cf)}
            ${this.arch === '80286' ? flagCell('NT', flags.nt) : ''}
          </div>
        </div>
        ${renderFpuCard()}
      </div>
    `;
  }
}
