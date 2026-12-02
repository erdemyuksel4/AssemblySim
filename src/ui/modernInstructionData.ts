import { CpuArch } from '../cpu/isaSpec.js';
import type { InstructionDetail, AddressingModeInfo } from './instructionData.js';

export interface ModernCpuTimelineItem {
  arch: CpuArch;
  modeName: string;
  registerSummary: string;
  addressingSummary: string;
  highlights: string[];
}

export interface ModernRegisterEvolutionGroup {
  minCpu: CpuArch;
  title: string;
  registers: string[];
  description: string;
  rule: string;
}

export interface ModernAddressingEvolutionItem {
  minCpu: CpuArch;
  modeTitle: string;
  formula: string;
  description: string;
}

export interface ModernArchitectureGuide {
  title: string;
  subtitle: string;
  timeline: ModernCpuTimelineItem[];
  registerEvolution: ModernRegisterEvolutionGroup[];
  addressingEvolution: ModernAddressingEvolutionItem[];
  zeroExtensionRule: {
    title: string;
    description: string;
    example: string;
  };
}

export interface ModernFlagBitInfo {
  flag: string;
  bits: string;
  minCpu: CpuArch;
  category: 'system' | 'control';
  desc: string;
}

export interface ModernFlagsGuide {
  title: string;
  progression: Array<{
    minCpu: CpuArch;
    name: string;
    widthBits: 16 | 32 | 64;
    summary: string;
  }>;
  extendedFlags: ModernFlagBitInfo[];
  modernGoldenRules: string[];
}

export const MODERN_INSTRUCTIONS: InstructionDetail[] = [
  // =========================================================================
  // 8086 — x86-64'te Kaldırılan Ek Komut (INTO)
  // =========================================================================
  {
    opcode: 'INTO',
    name: 'Interrupt on Overflow (Taşma Durumunda Kesme)',
    category: 'flags',
    minCpu: '8086',
    removedIn64: true,
    summary: 'Overflow Flag (OF = 1) ise Tip 4 (INT 4) kesmesini tetikler; OF = 0 ise hiçbir işlem yapmaz.',
    flags: 'Yalnızca kesme tetiklendiğinde IF ve TF sıfırlanır (aksi halde bayrakları etkilemez).',
    rules: '8086–Pentium arası 16/32-bit modlarda geçerlidir. x86-64 Long Mode\'da tek baytlık opkodu (0xCE) donanımsal olarak kaldırılmıştır (#UD hatası üretir).',
    variations: [
      {
        syntax: 'INTO',
        description: 'İşaretli aritmetik taşmasını donanımsal olarak denetler (OF == 1 ise INT 4 çağırır).',
        example: 'MOV AL, 7FH     ; +127 (en büyük 8-bit işaretli pozitif)\nADD AL, 1       ; AL = 80h (-128), OF = 1 olur!\nINTO            ; OF=1 olduğu için INT 4 taşma kesmesini tetikler',
        note: '64-bit modda yerine JO (Jump if Overflow) + hata rutini kullanılır.'
      }
    ]
  },

  // =========================================================================
  // INTEL 80186 (1982)
  // =========================================================================
  {
    opcode: 'PUSHA / POPA',
    name: 'Push / Pop All 16-bit General Registers (Tüm 16-bit Yazmaçları Yığına At/Çek)',
    category: 'data',
    minCpu: '80186',
    removedIn64: true,
    summary: 'PUSHA tüm 8 genel amaçlı 16-bit yazmacı (AX, CX, DX, BX, SP, BP, SI, DI) sırayla yığına atar; POPA ise SP hariç hepsini ters sırayla geri yükler.',
    flags: 'Hiçbir bayrağı etkilemez.',
    rules: '80186+ ile gelmiştir. x86-64 Long Mode\'da donanımsal olarak kaldırılmıştır (60h/61h opkodları geçersizdir). POPA komutu yığındaki eski SP değerini atlar (SP\'yi +2 artırarak geçer).',
    variations: [
      {
        syntax: 'PUSHA',
        description: 'AX, CX, DX, BX, orijinal SP, BP, SI, DI sırasıyla 16 baytı yığına kaydeder (SP toplam 16 azalır).',
        example: 'ALT_PROGRAM:\n  PUSHA           ; Tüm 16-bit yazmaçları tek komutla koru\n  MOV AX, 1234H\n  MOV BX, 5678H\n  POPA            ; Orijinal değerleri geri yükle\n  RET',
        note: 'Kesme servis rutinlerinde (ISR) bağlam kaydetmek için çok pratiktir.'
      },
      {
        syntax: 'POPA',
        description: 'DI, SI, BP, (SP atlanır), BX, DX, CX, AX sırasıyla 16 baytı yığından geri çeker.',
        example: 'PUSHA\n  ADD CX, 10\nPOPA            ; CX eski değerine döner',
        note: '8086\'da bu komut yoktur; her yazmaç tek tek PUSH/POP edilmelidir.'
      }
    ]
  },
  {
    opcode: 'BOUND',
    name: 'Check Array Index Against Bounds (Dizi Sınır Denetimi)',
    category: 'control',
    minCpu: '80186',
    removedIn64: true,
    summary: 'İlk operand olan işaretli yazmaç değerinin, bellekteki [alt_sinir, ust_sinir] aralığında olup olmadığını denetler; aralık dışındaysa INT 5 (#BR) istisnası üretir.',
    flags: 'Hiçbir bayrağı etkilemez.',
    rules: '80186+ ile gelmiştir, x86-64 Long Mode\'da donanımsal olarak kaldırılmıştır (62h opkodu x86-64\'te EVEX önekine ayrılmıştır). İkinci operand mutlaka bellek olmalıdır.',
    variations: [
      {
        syntax: 'BOUND reg16, [mem32]',
        description: 'reg16 < [mem] veya reg16 > [mem+2] ise INT 5 (Bound Range Exceeded) üretir.',
        example: 'SINIRLAR DW 0, 9\nMOV AX, 5\nBOUND AX, [SINIRLAR] ; 0 <= AX <= 9 olduğu için normal devam eder',
        note: 'Yüksek seviyeli dillerde (Pascal/Ada) dizi taşma kontrolünü donanım hızında yapmak için tasarlanmıştır.'
      }
    ]
  },
  {
    opcode: 'ENTER / LEAVE',
    name: 'Make / Destroy Stack Frame (Yığın Çerçevesi Kur / Kapat)',
    category: 'control',
    minCpu: '80186',
    summary: 'ENTER prosedür girişinde eski BP/EBP/RBP değerini saklayıp yerel değişkenler için yığında yer ayırır; LEAVE prosedür çıkışında çerçeveyi tek adımda temizler.',
    flags: 'Hiçbir bayrağı etkilemez.',
    rules: 'ENTER imm16, nesting_level sözdizimini kullanır (C dili için nesting_level genellikle 0 verilir). LEAVE komutu "MOV SP, BP + POP BP" ikilisine denktir ve x86-64\'te de aktiftir.',
    variations: [
      {
        syntax: 'ENTER bytes, 0',
        description: 'Eski BP\'yi yığına iter, BP = SP yapar ve SP\'yi "bytes" kadar azaltır.',
        example: 'FONKSIYON PROC\n  ENTER 8, 0      ; 8 baytlık yerel değişken alanı ayır\n  MOV WORD PTR [BP-2], 42\n  LEAVE           ; Çerçeveyi kapat (MOV SP, BP / POP BP)\n  RET\nFONKSIYON ENDP',
        note: 'Derleyiciler performans nedeniyle ENTER yerine PUSH EBP / MOV EBP, ESP kullanabilir, ancak LEAVE çok yaygındır.'
      }
    ]
  },
  {
    opcode: 'INSB / INSW',
    name: 'Input String from Port (Porttan Dizi Okuma - Byte/Word)',
    category: 'string',
    minCpu: '80186',
    summary: 'DX yazmacında belirtilen I/O portundan 1 bayt (INSB) veya 1 kelime (INSW) okuyup ES:DI (veya EDI/RDI) adresine yazar ve DI\'yi DF\'ye göre ilerletir.',
    flags: 'Hiçbir bayrağı etkilemez.',
    rules: '80186+ ile eklenmiştir. Port adresi daima DX yazmacında olmalıdır. REP öneki ile blok I/O okuması yapılabilir.',
    variations: [
      {
        syntax: 'INSB / INSW',
        description: 'DX portundan veri okuyup ES:DI konumuna aktarır.',
        example: 'MOV DX, 03F8H   ; Seri port adresi\nLEA DI, TAMPON\nMOV CX, 16\nCLD\nREP INSB        ; Porttan 16 bayt oku',
        note: 'DI yazmacı DF=0 ise 1/2 artar, DF=1 ise 1/2 azalır.'
      }
    ]
  },
  {
    opcode: 'OUTSB / OUTSW',
    name: 'Output String to Port (Portta Dizi Yazma - Byte/Word)',
    category: 'string',
    minCpu: '80186',
    summary: 'DS:SI (veya ESI/RSI) adresindeki 1 bayt (OUTSB) veya 1 kelimeyi (OUTSW) DX yazmacındaki I/O portuna gönderir ve SI\'yi DF\'ye göre günceller.',
    flags: 'Hiçbir bayrağı etkilemez.',
    rules: '80186+ ile eklenmiştir. Port numarası DX içindedir; kaynak bellek konumu segment aşımı yoksa DS:SI\'dir.',
    variations: [
      {
        syntax: 'OUTSB / OUTSW',
        description: 'Bellekten DX portuna dizi verisi yazar.',
        example: 'MOV DX, 0378H   ; Paralel port\nLEA SI, VERI\nMOV CX, 8\nCLD\nREP OUTSB       ; 8 baytı porta gönder',
        note: 'Donanım sürücülerinde FIFO tamponlarını doldurmak için kullanılır.'
      }
    ]
  },

  // =========================================================================
  // INTEL 80286 (1982) — Korumalı Mod & Sistem Komutları
  // =========================================================================
  {
    opcode: 'CLTS',
    name: 'Clear Task-Switched Flag in CR0/MSW',
    category: 'flags',
    minCpu: '80286',
    summary: 'Makine Durum Sözcüğü / Kontrol Yazmacı CR0 içindeki TS (Task-Switched, bit 3) bayrağını sıfırlar.',
    flags: 'Bayrak yazmacını (FLAGS) etkilemez; CR0/MSW içindeki TS bitini 0 yapar.',
    rules: 'Ayrıcalıklı (CPL=0) sistem komutudur. Görev değişimi sonrası FPU/SSE bağlamı kurtarıldığında işletim sistemi çekirdeği tarafından çalıştırılır.',
    variations: [
      {
        syntax: 'CLTS',
        description: 'CR0/MSW içindeki Task-Switched bayrağını temizler.',
        example: 'CLTS            ; CR0.TS = 0 yapılır',
        note: '80286 Korumalı Mod (Protected Mode) çekirdek komutudur.'
      }
    ]
  },
  {
    opcode: 'LGDT / SGDT',
    name: 'Load / Store Global Descriptor Table Register (GDTR)',
    category: 'flags',
    minCpu: '80286',
    summary: 'LGDT bellekteki 6 baytlık (x86-64\'te 10 baytlık) Limit+Taban adres yapısını GDTR yazmacına yükler; SGDT ise GDTR içeriğini belleğe yazar.',
    flags: 'Hiçbir bayrağı etkilemez.',
    rules: 'LGDT yalnızca ayrıcalıklı modda (CPL=0) çalıştırılabilir; SGDT tüm seviyelerde okunabilir.',
    variations: [
      {
        syntax: 'LGDT [mem] / SGDT [mem]',
        description: 'Global Tanımlayıcı Tablosu (GDT) işaretçisini yükler veya okur.',
        example: 'SGDT [BX]       ; Mevcut GDTR içeriğini [BX] adresine kaydet\nLGDT [SI]       ; Yeni GDT taban ve limitini yükle',
        note: 'Korumalı moda geçişin (Protected Mode boot) zorunlu ilk adımlarındandır.'
      }
    ]
  },
  {
    opcode: 'LIDT / SIDT',
    name: 'Load / Store Interrupt Descriptor Table Register (IDTR)',
    category: 'flags',
    minCpu: '80286',
    summary: 'LIDT bellekteki Kesme Tanımlayıcı Tablosu (IDT) Limit ve Taban adresini IDTR\'ye yükler; SIDT ise IDTR değerini belleğe kaydeder.',
    flags: 'Hiçbir bayrağı etkilemez.',
    rules: 'LIDT ayrıcalıklı (CPL=0) komuttur; Real Mode\'da IVT tabanını değiştirmek veya Protected/Long Mode\'da IDT kurmak için kullanılır.',
    variations: [
      {
        syntax: 'LIDT [mem] / SIDT [mem]',
        description: 'IDT kayıtçısını bellekle senkronize eder.',
        example: 'SIDT [DI]       ; IDTR değerini belleğe sakla\nLIDT [SI]       ; Yeni IDT adresini yükle',
        note: 'Gerçek moddaki 1 KB IVT tablosunun yerini Korumalı Modda IDT alır.'
      }
    ]
  },
  {
    opcode: 'LLDT / SLDT',
    name: 'Load / Store Local Descriptor Table Register (LDTR)',
    category: 'flags',
    minCpu: '80286',
    summary: 'LLDT 16-bit seçiciyi (selector) LDTR\'ye yükler; SLDT ise geçerli LDT seçicisini yazmaca veya belleğe okur.',
    flags: 'Hiçbir bayrağı etkilemez.',
    rules: 'LLDT ayrıcalıklı (CPL=0) komuttur ve seçici GDT içinde bir LDT tanımlayıcısına işaret etmelidir.',
    variations: [
      {
        syntax: 'LLDT reg16 / [mem16]\nSLDT reg16 / [mem16]',
        description: 'Yerel Tanımlayıcı Tablosu (LDT) seçicisini yönetir.',
        example: 'SLDT AX         ; Mevcut LDT seçicisini AX\'e oku\nLLDT BX         ; Yeni LDT seçicisini yükle',
        note: 'Görev/süreç bazlı bellek izolasyonu için tasarlanmıştır.'
      }
    ]
  },
  {
    opcode: 'LTR / STR',
    name: 'Load / Store Task Register (TR)',
    category: 'flags',
    minCpu: '80286',
    summary: 'LTR Görev Durum Segmenti (TSS) seçicisini Görev Yazmacına (TR) yükler; STR ise mevcut TR seçicisini okur.',
    flags: 'Hiçbir bayrağı etkilemez.',
    rules: 'LTR ayrıcalıklı (CPL=0) bir komuttur ve seçilen TSS tanımlayıcısını "Busy" olarak işaretler.',
    variations: [
      {
        syntax: 'LTR reg16 / [mem16]\nSTR reg16 / [mem16]',
        description: 'Task Register (TR) değerini yükler veya okur.',
        example: 'STR AX          ; Geçerli görev seçicisini AX\'e al\nLTR BX          ; TSS seçicisini yükle',
        note: 'Donanımsal görev değişimi ve Ring 3 → Ring 0 kesme yığını (RSP0/ESP0) için gereklidir.'
      }
    ]
  },
  {
    opcode: 'SMSW / LMSW',
    name: 'Store / Load Machine Status Word (MSW / CR0[15:0])',
    category: 'flags',
    minCpu: '80286',
    summary: 'SMSW Makine Durum Sözcüğünün (MSW, yani CR0\'ın alt 16 biti) değerini okur; LMSW ise alt 4 biti (PE, MP, EM, TS) günceller.',
    flags: 'Hiçbir bayrağı etkilemez.',
    rules: 'LMSW ile Protected Mode (PE=1) açılabilir ancak 80286\'da PE=1 geri 0 yapılamaz! 80386+ işlemcilerde MOV CR0, reg tercih edilir.',
    variations: [
      {
        syntax: 'SMSW reg16 / [mem16]\nLMSW reg16 / [mem16]',
        description: 'MSW durum yazmacını okur veya yükler.',
        example: 'SMSW AX         ; MSW değerini AX\'e oku\nOR AX, 1        ; PE (Protected Enable) bitini hazırla\nLMSW AX         ; Korumalı moda geçişi etkinleştir',
        note: '80286 mimarisinde 16 MB (24-bit) Korumalı Modu etkinleştirme yöntemidir.'
      }
    ]
  },
  {
    opcode: 'ARPL',
    name: 'Adjust RPL Field of Segment Selector',
    category: 'flags',
    minCpu: '80286',
    removedIn64: true,
    summary: 'Hedef segment seçicisinin İstenen Ayrıcalık Seviyesini (RPL, alt 2 bit) kaynak seçicinin RPL\'si ile karşılaştırır; hedefin RPL\'si küçükse yükseltir ve ZF=1 yapar.',
    flags: 'Yalnızca ZF güncellenir (RPL artırıldıysa ZF=1, aksi halde ZF=0).',
    rules: '80286+ ile eklenmiştir. x86-64 Long Mode\'da kaldırılmıştır (aynı 63h opkodu x86-64\'te MOVSXD olarak yeniden atanmıştır!).',
    variations: [
      {
        syntax: 'ARPL reg16/[mem16], reg16',
        description: 'Arayan kodun daha düşük ayrıcalıklı seçiciyi taklit etmesini (Confused Deputy saldırısını) engeller.',
        example: 'ARPL AX, BX     ; AX.RPL < BX.RPL ise AX.RPL = BX.RPL ve ZF = 1',
        note: 'İşletim sistemi sistem çağrılarında güvenlik doğrulaması için kullanılırdı.'
      }
    ]
  },
  {
    opcode: 'LAR / LSL',
    name: 'Load Access Rights / Load Segment Limit',
    category: 'flags',
    minCpu: '80286',
    summary: 'LAR verilen segment seçicisinin erişim haklarını (Access Rights), LSL ise segment limitini hedef yazmaca yükler; seçici geçerliyse ZF=1 olur.',
    flags: 'Yalnızca ZF güncellenir (geçerli ve erişilebilir seçiciyse ZF=1, aksi halde ZF=0).',
    rules: 'Korumalı modda kullanıcı kodunun istisna almadan segment tanımlayıcılarını güvenle incelemesini sağlar.',
    variations: [
      {
        syntax: 'LAR reg, reg16/[mem16]\nLSL reg, reg16/[mem16]',
        description: 'Segment seçicisinin haklarını veya sınırını (limit) okur.',
        example: 'LAR AX, BX      ; BX seçicisinin erişim baytlarını AX\'e al\nLSL CX, BX      ; BX segmentinin limitini CX\'e al',
        note: 'Geçersiz seçicilerde hata fırlatmak yerine ZF=0 döndürür.'
      }
    ]
  },
  {
    opcode: 'VERR / VERW',
    name: 'Verify Segment for Reading / Writing',
    category: 'flags',
    minCpu: '80286',
    summary: 'VERR bir segment seçicisinin mevcut ayrıcalık seviyesinden okunabilir olup olmadığını, VERW ise yazılabilir olup olmadığını doğrular.',
    flags: 'Yalnızca ZF güncellenir (erişime izin varsa ZF=1, yoksa ZF=0).',
    rules: 'Genel koruma hatası (#GP) almadan seçicinin okuma/yazma iznini kontrol etmek için kullanılır.',
    variations: [
      {
        syntax: 'VERR reg16/[mem16]\nVERW reg16/[mem16]',
        description: 'Segment okunabilirlik/yazılabilirlik kontrolü.',
        example: 'VERR AX         ; AX seçicisi okunabilir mi?\nJZ OKUNABILIR   ; ZF=1 ise güvenle erişilebilir',
        note: 'Segment geçersizse veya yetkisizse ZF=0 olur.'
      }
    ]
  },

  // =========================================================================
  // INTEL 80386DX (1985) — 32-bit IA-32 Mimarisi
  // =========================================================================
  {
    opcode: 'MOVZX',
    name: 'Move with Zero-Extend (Sıfır Genişletmeli Taşıma)',
    category: 'data',
    minCpu: '80386',
    summary: 'Küçük boyutlu (8-bit veya 16-bit) işaretsiz kaynağı daha büyük (16/32/64-bit) hedef yazmaca kopyalar ve üst bitleri 0 ile doldurur.',
    flags: 'Hiçbir bayrağı etkilemez.',
    rules: '80386+ komutu (0F B6 / 0F B7). Hedef mutlaka yazmaç olmalıdır; kaynak yazmaç veya bellek olabilir.',
    variations: [
      {
        syntax: 'MOVZX reg32, reg8 / [mem8]',
        description: '8-bit işaretsiz değeri 32-bit yazmaca sıfır genişleterek aktarır.',
        example: 'MOV AL, 0FFH    ; 255\nMOVZX EAX, AL   ; EAX = 000000FFH (üst 24 bit sıfır)',
        note: 'İşaretsiz sayıları büyütürken kullanılır.'
      },
      {
        syntax: 'MOVZX reg32, reg16 / [mem16]',
        description: '16-bit işaretsiz değeri 32-bit yazmaca sıfır genişletir.',
        example: 'MOVZX EBX, WORD PTR [ESI] ; 16-bit oku, EBX = 0000xxxxH',
        note: '64-bit modda "MOVZX RAX, AL" veya "MOVZX EAX, AL" kullanılabilir (EAX yazımı RAX\'i de sıfırlar).'
      }
    ]
  },
  {
    opcode: 'MOVSX',
    name: 'Move with Sign-Extend (İşaret Genişletmeli Taşıma)',
    category: 'data',
    minCpu: '80386',
    summary: 'Küçük boyutlu (8-bit veya 16-bit) işaretli sayıyı daha büyük (16/32/64-bit) hedef yazmaca işaret bitini (MSB) çoğaltarak kopyalar.',
    flags: 'Hiçbir bayrağı etkilemez.',
    rules: '80386+ komutu (0F BE / 0F BF). Pozitif sayılarda üst bitleri 0, negatif sayılarda 1 (F...) yapar.',
    variations: [
      {
        syntax: 'MOVSX reg32, reg8 / [mem8]',
        description: '8-bit işaretli değeri 32-bit işaretli sayıya genişletir.',
        example: 'MOV AL, -5      ; AL = FBh\nMOVSX EAX, AL   ; EAX = FFFFFFFBH (-5)',
        note: '32-bit -> 64-bit işaret genişletmesi için x86-64\'te MOVSXD kullanılır.'
      },
      {
        syntax: 'MOVSX reg32, reg16 / [mem16]',
        description: '16-bit işaretli değeri 32-bit yazmaca işaret genişletir.',
        example: 'MOV BX, -100\nMOVSX ECX, BX   ; ECX = FFFFFF9CH (-100)',
        note: 'İşaretli aritmetik öncesi boyut eşitleme için idealdir.'
      }
    ]
  },
  {
    opcode: 'CWDE / CDQ',
    name: 'Convert Word to Doubleword / Doubleword to Quadword',
    category: 'arithmetic',
    minCpu: '80386',
    summary: 'CWDE: AX\'teki 16-bit işaretli sayıyı 32-bit EAX\'e genişletir. CDQ: EAX\'teki 32-bit işaretli sayının işaretini EDX\'e yayar (EDX:EAX 64-bit).',
    flags: 'Hiçbir bayrağı etkilemez.',
    rules: '80386+ ile gelmiştir. CBW/CWD\'nin 32-bit karşılığıdır; 32-bit IDIV öncesinde CDQ kullanımı zorunludur.',
    variations: [
      {
        syntax: 'CWDE',
        description: 'AX -> EAX işaret genişletmesi.',
        example: 'MOV AX, -10\nCWDE            ; EAX = FFFFFFF6H (-10)',
        note: '66h öneki olmadan 32-bit modda 98h opkodudur.'
      },
      {
        syntax: 'CDQ',
        description: 'EAX -> EDX:EAX (64-bit) işaret genişletmesi.',
        example: 'MOV EAX, -100\nCDQ             ; EDX = FFFFFFFFH, EAX = -100\nMOV EBX, 7\nIDIV EBX',
        note: '32-bit işaretli bölme öncesinde EDX\'i doğru işaret bitiyle hazırlar.'
      }
    ]
  },
  {
    opcode: 'PUSHAD / POPAD',
    name: 'Push / Pop All 32-bit General Registers',
    category: 'data',
    minCpu: '80386',
    removedIn64: true,
    summary: 'PUSHAD tüm 8 adet 32-bit yazmacı (EAX..EDI) yığına atar (ESP 32 azalır); POPAD ise ESP hariç tümünü geri yükler.',
    flags: 'Hiçbir bayrağı etkilemez.',
    rules: '80386+ IA-32 komutudur. x86-64 Long Mode\'da donanımsal olarak kaldırılmıştır.',
    variations: [
      {
        syntax: 'PUSHAD / POPAD',
        description: '32-bit genel amaçlı yazmaçların tamamını tek seferde korur ve geri yükler.',
        example: 'PUSHAD\n  MOV EAX, 0AABBCCDDH\n  MOV ECX, 42\nPOPAD           ; EAX ve ECX eski 32-bit değerlerine döner',
        note: '64-bit modda her yazmaç ayrı ayrı PUSH/POP edilmelidir.'
      }
    ]
  },
  {
    opcode: 'PUSHFD / POPFD',
    name: 'Push / Pop 32-bit EFLAGS Register',
    category: 'flags',
    minCpu: '80386',
    removedIn64: true,
    summary: 'PUSHFD 32-bit EFLAGS yazmacını yığına iter (ESP 4 azalır); POPFD yığından 32-bit değer çekip EFLAGS\'e yazar.',
    flags: 'POPFD tüm kullanıcı bayraklarını (ve CPL=0 ise sistem bayraklarını) yığından günceller.',
    rules: '80386+ komutudur. x86-64 Long Mode\'da yerini 64-bit PUSHFQ / POPFQ komutlarına bırakmıştır (9Ch/9Dh varsayılanı 64-bit\'tir, PUSHFD/POPFD kullanılamaz).',
    variations: [
      {
        syntax: 'PUSHFD / POPFD',
        description: '32-bit EFLAGS (ID, AC, RF vb. dahil) yazmacını yığına kaydeder/yükler.',
        example: 'PUSHFD\nPOP EAX         ; EFLAGS değerini incelemek için EAX\'e al',
        note: 'CPUID desteğini ID (bit 21) üzerinden test ederken klasik tekniktir.'
      }
    ]
  },
  {
    opcode: 'IRETD',
    name: 'Interrupt Return (32-bit)',
    category: 'control',
    minCpu: '80386',
    summary: '32-bit kesme servis rutininden dönerken yığından 32-bit EIP, CS ve EFLAGS değerlerini geri yükler.',
    flags: 'EFLAGS bayrakları yığından geri yüklenir.',
    rules: '80386+ ile gelmiştir. 16-bit IRET\'in 32-bit sürümüdür; 64-bit kesmeler için IRETQ kullanılır.',
    variations: [
      {
        syntax: 'IRETD',
        description: '32-bit kesme dönüşü yapar.',
        example: 'ISR_32:\n  PUSHAD\n  ; ... kesme işlemi ...\n  POPAD\n  IRETD',
        note: 'Protected Mode kesme işleyicilerinin sonunda yer alır.'
      }
    ]
  },
  {
    opcode: 'MOVSD / STOSD / LODSD',
    name: '32-bit String Operations (Move / Store / Load Dword)',
    category: 'string',
    minCpu: '80386',
    summary: '32-bitlik çift kelimeler (DWORD, 4 bayt) üzerinde dizi taşıma (MOVSD), doldurma (STOSD) ve okuma (LODSD) yapar; ESI/EDI\'yi DF\'ye göre 4 artırır veya azaltır.',
    flags: 'Hiçbir bayrağı etkilemez.',
    rules: '80386+ ile eklenmiştir. REP öneki ile 4 baytlık bloklar halinde yüksek hızlı bellek kopyalama/sıfırlama sağlar.',
    variations: [
      {
        syntax: 'MOVSD / STOSD / LODSD',
        description: '4 baytlık birimler halinde dizi transferi yapar.',
        example: 'LEA EDI, TAMPON\nXOR EAX, EAX\nMOV ECX, 16\nCLD\nREP STOSD       ; 16 x 4 = 64 baytı tek seferde sıfırlar',
        note: '16-bit MOVSW/STOSW/LODSW komutlarından 2 kat daha hızlı veri taşır.'
      }
    ]
  },
  {
    opcode: 'CMPSD / SCASD',
    name: '32-bit String Compare / Scan (DWORD)',
    category: 'string',
    minCpu: '80386',
    summary: 'CMPSD bellekten iki 32-bit DWORD değerini karşılaştırır; SCASD ise EAX değerini [EDI] adresindeki DWORD ile karşılaştırır ve işaretçileri 4 bayt ilerletir.',
    flags: 'CF, PF, AF, ZF, SF, OF bayrakları karşılaştırma sonucuna göre güncellenir.',
    rules: '80386+ komutudur. REPE/REPNE önekleriyle birlikte 32-bit dizi taramalarında kullanılır.',
    variations: [
      {
        syntax: 'REPE CMPSD / REPNE SCASD',
        description: '32-bit dizi karşılaştırma veya arama.',
        example: 'MOV EAX, 12345678H\nLEA EDI, DIZI\nMOV ECX, 10\nCLD\nREPNE SCASD     ; Dizi içinde 12345678H ara',
        note: 'Eşleşme bulunduğunda ZF=1 olur.'
      }
    ]
  },
  {
    opcode: 'INSD / OUTSD',
    name: '32-bit String Port I/O (DWORD)',
    category: 'string',
    minCpu: '80386',
    summary: 'INSD DX portundan 32-bit DWORD okuyup ES:EDI\'ye yazar; OUTSD ise DS:ESI\'deki 32-bit DWORD\'ü DX portuna gönderir.',
    flags: 'Hiçbir bayrağı etkilemez.',
    rules: '80386+ ile eklenmiştir. 32-bit PCI/DMA veri yollarında hızlı port aktarımı için kullanılır.',
    variations: [
      {
        syntax: 'INSD / OUTSD',
        description: '32-bit blok port okuma veya yazma.',
        example: 'MOV DX, 01F0H\nLEA EDI, SEKTOR\nMOV ECX, 128\nCLD\nREP INSD        ; 128 DWORD (512 bayt) oku',
        note: 'DI/SI işaretçisi her adımda 4 bayt güncellenir.'
      }
    ]
  },
  {
    opcode: 'SHLD / SHRD',
    name: 'Double Precision Shift Left / Right (Çift Hassasiyetli Kaydırma)',
    category: 'logical',
    minCpu: '80386',
    summary: 'SHLD hedefi sola kaydırırken boşalan sağ bitleri 2. kaynak yazmaçtan doldurur; SHRD sağa kaydırırken boşalan sol bitleri kaynak yazmaçtan doldurur.',
    flags: 'CF (son çıkan bit), ZF, SF, PF güncellenir (OF 1-bit kaydırmada tanımlıdır).',
    rules: '3 operandlıdır: SHLD dest, src, count (count ya imm8 ya da CL olabilir). Kaynak yazmaç değişmez!',
    variations: [
      {
        syntax: 'SHLD dest, src, imm8 / CL\nSHRD dest, src, imm8 / CL',
        description: '64/128-bit çok kelimeli sayıları kaydırmak veya bit alanlarını birleştirmek için kullanılır.',
        example: 'MOV EAX, 12345678H\nMOV EBX, 0AABBCCDDH\nSHLD EAX, EBX, 8 ; EAX = 345678AAH, EBX değişmez',
        note: 'Kriptografi, CRC ve keyfi uzunlukta bit akışlarında kritik öneme sahiptir.'
      }
    ]
  },
  {
    opcode: 'BT / BTS / BTR / BTC',
    name: 'Bit Test / Set / Reset / Complement',
    category: 'logical',
    minCpu: '80386',
    summary: 'Belirtilen bit indeksindeki biti Carry Flag (CF)\'ye kopyalar. BT sadece test eder; BTS biti 1 yapar; BTR biti 0 yapar; BTC bitin değerini tersler.',
    flags: 'CF seçilen bitin eski değerini alır. Diğer durum bayrakları tanımsızdır.',
    rules: '80386+ ile eklenmiştir. Bit indeksi sabit (imm8) veya yazmaç (reg16/32/64) olabilir.',
    variations: [
      {
        syntax: 'BT reg/[mem], bit_idx\nBTS / BTR / BTC reg/[mem], bit_idx',
        description: 'Tek bir biti okur ve isteğe bağlı olarak atomik biçimde değiştirir.',
        example: 'MOV EAX, 00000010B\nBT EAX, 1       ; CF = 1 (1. bit 1 idi)\nBTC EAX, 1      ; CF = 1 ve EAX\'in 1. biti 0 olur',
        note: 'LOCK öneki ile bellek üzerinde çok çekirdekli atomik kilit bayrakları (spinlock) yazılabilir.'
      }
    ]
  },
  {
    opcode: 'BSF / BSR',
    name: 'Bit Scan Forward / Reverse (İlk 1 Bitini Tara)',
    category: 'logical',
    minCpu: '80386',
    summary: 'BSF en düşük anlamlı bitten (LSB, 0) başlayarak ilk 1 bitinin indeksini bulur; BSR en yüksek anlamlı bitten (MSB) geriye doğru ilk 1 bitini bulur.',
    flags: 'Kaynak 0 ise ZF = 1 olur (hedef tanımsızdır); aksi halde ZF = 0 olur.',
    rules: '80386+ ile gelmiştir. Hedef mutlaka yazmaç olmalıdır.',
    variations: [
      {
        syntax: 'BSF dest, src\nBSR dest, src',
        description: 'Bit maskelerindeki en küçük veya en büyük aktif bit konumunu O(1) donanım hızında bulur.',
        example: 'MOV EAX, 00101000B ; Bit 3 ve Bit 5 aktif\nBSF ECX, EAX    ; ECX = 3 (en düşük 1 biti)\nBSR EDX, EAX    ; EDX = 5 (en yüksek 1 biti)',
        note: 'İşletim sistemi zamanlayıcılarında en yüksek öncelikli hazır kuyruğu bulmak için kullanılır.'
      }
    ]
  },
  {
    opcode: 'SETcc',
    name: 'Set Byte on Condition (Koşula Göre 0/1 Baytı Yaz)',
    category: 'data',
    minCpu: '80386',
    summary: 'Koşul bayrakları sağlanıyorsa 8-bit hedefe 1, sağlanmıyorsa 0 yazar (dallanma yapmadan boolean değer üretir).',
    flags: 'Hiçbir bayrağı etkilemez (mevcut bayrakları okur).',
    rules: '80386+ komutudur (0F 90..9F). Hedef mutlaka 8-bit yazmaç veya 8-bit bellek olmalıdır. Koşullar Jcc ile aynıdır: SETE/SETZ, SETNE/SETNZ, SETB/SETC, SETAE, SETA, SETBE, SETL, SETLE, SETG, SETGE, SETS, SETNS, SETO, SETNO, SETP.',
    variations: [
      {
        syntax: 'SETE / SETNE / SETG / SETL / SETC reg8 / [mem8]',
        description: 'Karşılaştırma sonucunu dallanmasız (branchless) olarak 0 veya 1 şeklinde AL/BL/CL içine yazar.',
        example: 'CMP EAX, EBX\nSETE AL         ; EAX == EBX ise AL = 1, değilse AL = 0\nMOVZX EAX, AL   ; EAX\'i temiz boolean yap',
        note: 'Boru hattı dallanma cezalarını (branch misprediction) önlemek için modern derleyicilerce sıkça üretilir.'
      }
    ]
  },
  {
    opcode: 'JECXZ',
    name: 'Jump if ECX is Zero (ECX Sıfırsa Atla)',
    category: 'control',
    minCpu: '80386',
    summary: 'ECX yazmacı 0 ise belirtilen etikete kısa atlama (short jump) yapar; bayrakları değiştirmez.',
    flags: 'Hiçbir bayrağı etkilemez.',
    rules: '80386+ komutudur. x86-64\'te de desteklenir (67h adres öneki ile ECX\'i kontrol eder; 64-bit RCX için JRCXZ kullanılır).',
    variations: [
      {
        syntax: 'JECXZ label',
        description: '32-bit döngü sayacı ECX = 0 ise döngüyü atlar.',
        example: 'MOV ECX, 0\nJECXZ BITIR     ; ECX=0 olduğu için doğrudan BITIR\'e atlar\nDONGU:\n  DEC ECX\n  JNZ DONGU\nBITIR:',
        note: '8086\'daki JCXZ\'nin 32-bit karşılığıdır.'
      }
    ]
  },
  {
    opcode: 'LFS / LGS / LSS',
    name: 'Load Pointer using FS / GS / SS',
    category: 'data',
    minCpu: '80386',
    summary: 'Bellekten tam uzak göstericiyi (Offset + Segment Seçicisi) okuyarak hedef yazmaca ve ilgili segment yazmacına (FS, GS veya SS) yükler.',
    flags: 'Hiçbir bayrağı etkilemez.',
    rules: '80386+ ile FS ve GS segment yazmaçlarının eklenmesiyle gelmiştir (LDS/LES\'in aksine LFS/LGS/LSS x86-64\'te de geçerlidir).',
    variations: [
      {
        syntax: 'LFS / LGS / LSS reg, [mem]',
        description: 'Tek komutla hem ofset yazmacını hem FS/GS/SS segmentini yükler.',
        example: 'LFS ESI, [EBX]  ; ESI = [EBX], FS = [EBX+4]',
        note: 'Modern işletim sistemlerinde FS ve GS iş parçacığı yerel belleği (TLS) için kullanılır.'
      }
    ]
  },

  // =========================================================================
  // INTEL 80486DX (1989)
  // =========================================================================
  {
    opcode: 'BSWAP',
    name: 'Byte Swap (Bayt Sırası Tersleme / Endianness Dönüşümü)',
    category: 'data',
    minCpu: '80486',
    summary: '32-bit veya 64-bit yazmaçtaki baytların sırasını tersine çevirir (Little-Endian ↔ Big-Endian dönüşümü).',
    flags: 'Hiçbir bayrağı etkilemez.',
    rules: '80486+ komutudur (0F C8..CF). Yalnızca 32-bit (ve x86-64\'te REX.W ile 64-bit) yazmaçlarda çalışır; 16-bit yazmaçlarda XCHG AH, AL kullanılmalıdır.',
    variations: [
      {
        syntax: 'BSWAP reg32 / reg64',
        description: 'Baytları uçtan uca yer değiştirir: ABCD -> DCBA.',
        example: 'MOV EAX, 12345678H\nBSWAP EAX       ; EAX = 78563412H olur',
        note: 'Ağ protokolleri (TCP/IP network byte order) için vazgeçilmezdir.'
      }
    ]
  },
  {
    opcode: 'CMPXCHG',
    name: 'Compare and Exchange (Karşılaştır ve Değiştir)',
    category: 'arithmetic',
    minCpu: '80486',
    summary: 'Hedefi AL/AX/EAX/RAX ile karşılaştırır: Eşitse kaynağı hedefe yazar ve ZF=1 yapar; eşit değilse hedefin değerini akümülatöre yükler ve ZF=0 yapar.',
    flags: 'CF, PF, AF, ZF, SF, OF güncellenir (CMP ile aynı mantıkta).',
    rules: '80486+ ile eklenmiştir. Örtük karşılaştırma yazmacı daima akümülatördür (AL, AX, EAX veya RAX). Çok çekirdekli atomik CAS (Compare-And-Swap) için LOCK CMPXCHG kullanılır.',
    variations: [
      {
        syntax: 'CMPXCHG dest, src',
        description: 'Koşullu atomik değer güncellemesi (CAS) gerçekleştirir.',
        example: 'MOV EAX, 10     ; Beklenen eski değer\nMOV EBX, 10     ; Hedef\nMOV ECX, 99     ; Yeni değer\nCMPXCHG EBX, ECX ; EBX == EAX olduğu için EBX = 99, ZF = 1',
        note: 'Kilit-bağımsız (lock-free) veri yapılarının temel donanım komutudur.'
      }
    ]
  },
  {
    opcode: 'XADD',
    name: 'Exchange and Add (Takas Et ve Topla)',
    category: 'arithmetic',
    minCpu: '80486',
    summary: 'Hedef ile kaynağı toplar, toplamı hedefe yazar ve hedefin ESKİ değerini kaynak yazmaca döndürür.',
    flags: 'CF, PF, AF, ZF, SF, OF sonuca göre güncellenir.',
    rules: '80486+ ile gelmiştir. LOCK XADD ile çok çekirdekli atomik "fetch-and-add" sayacı gerçekleştirilir.',
    variations: [
      {
        syntax: 'XADD dest, src_reg',
        description: 'Eski değeri döndüren atomik toplama işlemi.',
        example: 'MOV EAX, 100\nMOV EBX, 5\nXADD EAX, EBX   ; EAX = 105, EBX = 100 (eski EAX değeri)',
        note: 'Paylaşılan referans sayaçları (atomic_fetch_add) için kullanılır.'
      }
    ]
  },
  {
    opcode: 'INVD / WBINVD',
    name: 'Invalidate Internal Caches (Önbelleği Geçersiz Kıl / Geri Yaz)',
    category: 'flags',
    minCpu: '80486',
    summary: 'INVD işlemcinin dahili L1/L2 önbelleğini geri yazmadan geçersiz kılar; WBINVD ise önce kirli (dirty) satırları ana belleğe yazıp sonra önbelleği temizler.',
    flags: 'Hiçbir bayrağı etkilemez.',
    rules: '80486DX dahili 8 KB önbelleğin eklenmesiyle gelmiştir. Ayrıcalıklı (CPL=0) çekirdek komutudur.',
    variations: [
      {
        syntax: 'INVD / WBINVD',
        description: 'İşlemci önbellek tutarlılığını donanım düzeyinde yönetir.',
        example: 'WBINVD          ; Değişmiş önbellek satırlarını RAM\'e yaz ve sıfırla',
        note: 'Veri kaybını önlemek için normal sistemlerde INVD yerine WBINVD kullanılır.'
      }
    ]
  },
  {
    opcode: 'INVLPG',
    name: 'Invalidate TLB Entry (Sayfa Çeviri Önbelleği Girişini Sil)',
    category: 'flags',
    minCpu: '80486',
    summary: 'Verilen bellek adresine karşılık gelen TLB (Translation Lookaside Buffer) sanal adres çeviri kaydını geçersiz kılar.',
    flags: 'Hiçbir bayrağı etkilemez.',
    rules: '80486+ ayrıcalıklı (CPL=0) komutudur. Sayfa tabloları (Page Table) güncellendiğinde tüm CR3\'ü sıfırlamadan tek bir sayfayı yeniler.',
    variations: [
      {
        syntax: 'INVLPG [mem]',
        description: 'Hedef sanal adresin TLB önbellek satırını temizler.',
        example: 'INVLPG [EBX]    ; EBX\'in işaret ettiği sayfanın TLB kaydını yenile',
        note: 'İşletim sistemi sanal bellek yöneticilerinin temel komutudur.'
      }
    ]
  },

  // =========================================================================
  // INTEL PENTIUM / P6 (1993)
  // =========================================================================
  {
    opcode: 'CPUID',
    name: 'CPU Identification (İşlemci Kimlik ve Özellik Sorgulama)',
    category: 'flags',
    minCpu: 'pentium',
    summary: 'EAX (ve bazen ECX) içindeki yaprak (leaf) koduna göre işlemcinin üretici bilgisini, modelini ve donanım özelliklerini EAX, EBX, ECX, EDX yazmaçlarına döndürür.',
    flags: 'Hiçbir bayrağı etkilemez.',
    rules: 'Pentium (ve geç 486 modelleri) ile eklenmiştir. EFLAGS.ID (bit 21) değiştirilebiliyorsa CPUID destekleniyor demektir. EAX=0 üretici dizesini ("GenuineIntel") EBX:EDX:ECX\'te döndürür.',
    variations: [
      {
        syntax: 'CPUID',
        description: 'EAX içindeki sorgu numarasına göre işlemci bilgisini döndürür.',
        example: 'XOR EAX, EAX    ; Leaf 0: Üretici Kimliği\nCPUID           ; EAX = Maks leaf, EBX:EDX:ECX = Üretici Adı\nMOV EAX, 1      ; Leaf 1: Özellik Bayrakları\nCPUID',
        note: 'x86-64\'te RAX..RDX yazmaçlarının üst 32 bitini sıfırlar.'
      }
    ]
  },
  {
    opcode: 'RDTSC',
    name: 'Read Time-Stamp Counter (Zaman Damgası Sayacını Oku)',
    category: 'flags',
    minCpu: 'pentium',
    summary: 'İşlemcinin sıfırlanmasından bu yana geçen saat çevrimi sayısını (64-bit TSC) EDX:EAX yazmaç çiftine okur (EDX yüksek 32 bit, EAX düşük 32 bit).',
    flags: 'Hiçbir bayrağı etkilemez.',
    rules: 'Pentium+ ile gelmiştir. Süperskaler işlemcide yüksek çözünürlüklü performans ölçümü (benchmark) için kullanılır.',
    variations: [
      {
        syntax: 'RDTSC',
        description: '64-bit Zaman Damgası Sayacını EDX:EAX\'e yükler.',
        example: 'RDTSC           ; Başlangıç çevrimi: EDX:EAX\nMOV ESI, EAX    ; Düşük 32 biti sakla\nNOP\nRDTSC           ; Bitiş çevrimi\nSUB EAX, ESI    ; Geçen çevrim farkı',
        note: 'x86-64\'te de EDX:EAX kullanır (RAX ve RDX\'in üst 32 bitini sıfırlar).'
      }
    ]
  },
  {
    opcode: 'CMPXCHG8B',
    name: 'Compare and Exchange 8 Bytes (64-bit Atomik CAS)',
    category: 'arithmetic',
    minCpu: 'pentium',
    summary: 'EDX:EAX içindeki 64-bit değeri bellekteki [mem64] ile karşılaştırır: Eşitse ECX:EBX değerini belleğe yazar ve ZF=1 yapar; değilse bellekteki değeri EDX:EAX\'e alır ve ZF=0 yapar.',
    flags: 'Yalnızca ZF güncellenir.',
    rules: 'Pentium+ komutudur (0F C7 /1). 32-bit modda tek komutla 64-bit atomik güncelleme sağlar.',
    variations: [
      {
        syntax: 'CMPXCHG8B [mem64]',
        description: '32-bit mimaride 64-bitlik bellek değerini atomik olarak değiştirir.',
        example: 'LOCK CMPXCHG8B QWORD PTR [EDI]',
        note: '128-bit karşılığı x86-64\'teki CMPXCHG16B\'dir.'
      }
    ]
  },
  {
    opcode: 'RDMSR / WRMSR',
    name: 'Read / Write Model-Specific Register (MSR)',
    category: 'flags',
    minCpu: 'pentium',
    summary: 'ECX yazmacında numarası verilen Model-Özgü Yazmacı (MSR) EDX:EAX üzerinden okur (RDMSR) veya yazar (WRMSR).',
    flags: 'Hiçbir bayrağı etkilemez.',
    rules: 'Pentium+ ayrıcalıklı (CPL=0) komutudur. x86-64\'te SYSCALL hedefleri (STAR, LSTAR, SFMASK) ve FS/GS taban adresleri MSR\'lar aracılığıyla ayarlanır.',
    variations: [
      {
        syntax: 'RDMSR / WRMSR',
        description: '64-bit MSR yazmaçlarını EDX:EAX ile okur veya yazar.',
        example: 'MOV ECX, 0C0000080H ; IA32_EFER MSR numarası\nRDMSR               ; EDX:EAX içine oku',
        note: 'IA32_EFER MSR içindeki LME (Long Mode Enable) biti 64-bit modu etkinleştirir.'
      }
    ]
  },
  {
    opcode: 'UD2',
    name: 'Undefined Instruction (Tanımsız Komut İstisnası)',
    category: 'flags',
    minCpu: 'pentium',
    summary: 'Garantili biçimde Geçersiz Komut İstisnası (#UD / INT 6) üretmek için ayrılmış resmi opkoddur (0F 0B).',
    flags: 'Hiçbir bayrağı etkilemez.',
    rules: 'Pentium/P6 ailesiyle standartlaştırılmıştır. Derleyiciler ulaşılmaması gereken (unreachable) veya donanımsal tuzak noktalarını işaretlemek için kullanır.',
    variations: [
      {
        syntax: 'UD2',
        description: 'Kasıtlı olarak #UD (Invalid Opcode) hatası fırlatır.',
        example: 'CMP EAX, 0\nJNE GECERLI\nUD2             ; Buraya asla ulaşılmamalı!',
        note: 'Gelecekteki hiçbir Intel/AMD işlemcisinin 0F 0B opkoduna başka anlam yüklemeyeceği garanti edilir.'
      }
    ]
  },
  {
    opcode: 'CMOVcc',
    name: 'Conditional Move (Koşullu Veri Taşıma)',
    category: 'data',
    minCpu: 'pentium',
    summary: 'Bayrak koşulu sağlanıyorsa kaynak veriyi hedef yazmaca kopyalar; sağlanmıyorsa hedef yazmacı değiştirmez (dallanmasız atama).',
    flags: 'Hiçbir bayrağı etkilemez (mevcut bayrakları test eder).',
    rules: 'Pentium Pro / P6 (0F 40..4F) ile eklenmiştir. Hedef mutlaka 16/32/64-bit yazmaç olmalıdır (8-bit CMOV yoktur). Örn: CMOVE, CMOVNE, CMOVG, CMOVL, CMOVC, CMOVAE.',
    variations: [
      {
        syntax: 'CMOVE / CMOVNE / CMOVG / CMOVL reg, reg/[mem]',
        description: 'Koşullu atamayı atlama (branch) kullanmadan gerçekleştirir.',
        example: 'MOV EAX, 15\nMOV EBX, 42\nCMP EAX, EBX\nCMOVL EAX, EBX  ; EAX < EBX ise EAX = EBX (maksimum bulma)',
        note: 'Boru hattında yanlış dallanma tahmini cezasını ortadan kaldırır.'
      }
    ]
  },

  // =========================================================================
  // MODERN x86-64 LONG MODE (2003+)
  // =========================================================================
  {
    opcode: 'MOVABS',
    name: 'Move 64-bit Immediate (Tam 64-bit Sabit Yükleme)',
    category: 'data',
    minCpu: 'x86_64',
    summary: 'Standart MOV komutunun 32-bit işaret genişletmeli sabit sınırını aşarak 64-bitlik bir genel yazmaca tam 64-bit sabit değer (imm64) yükler.',
    flags: 'Hiçbir bayrağı etkilemez.',
    rules: 'Yalnızca x86-64 Long Mode\'da geçerlidir (REX.W + B8..BF). Hedef 64-bit yazmaç olmalıdır (örn. RAX..R15).',
    variations: [
      {
        syntax: 'MOVABS reg64, imm64',
        description: '64-bitlik sabit adresi veya sayıyı tam genişliğiyle yükler.',
        example: 'MOVABS RAX, 0123456789ABCDEFH\nMOVABS R8, 0FFFF800000001000H',
        note: 'Normal "MOV RAX, imm32" yalnızca 32-bit işaretli sabitleri destekler.'
      }
    ]
  },
  {
    opcode: 'MOVSXD',
    name: 'Move with Sign-Extend Doubleword to Quadword (32 -> 64 İşaret Genişlet)',
    category: 'data',
    minCpu: 'x86_64',
    summary: '32-bit işaretli değeri (reg32 veya [mem32]) işaret bitini koruyarak 64-bit yazmaca (reg64) genişletir.',
    flags: 'Hiçbir bayrağı etkilemez.',
    rules: 'Yalnızca x86-64 Long Mode\'da geçerlidir (REX.W + 63h; bu opkod 16/32-bit modda ARPL idi).',
    variations: [
      {
        syntax: 'MOVSXD reg64, reg32 / [mem32]',
        description: '32-bit işaretli tam sayıyı (int32_t) 64-bit işaretli tam sayıya (int64_t) çevirir.',
        example: 'MOV EAX, -42\nMOVSXD RAX, EAX ; RAX = FFFFFFFFFFFFFFD6H (-42)',
        note: 'İşaretsiz 32 -> 64 genişletme için "MOV EAX, EAX" yeterlidir (x86-64 üst 32 biti otomatik sıfırlar).'
      }
    ]
  },
  {
    opcode: 'CDQE / CQO',
    name: 'Convert Dword to Qword / Qword to Octaword (RAX / RDX:RAX İşaret Genişlet)',
    category: 'arithmetic',
    minCpu: 'x86_64',
    summary: 'CDQE: EAX içindeki 32-bit işaretli sayıyı 64-bit RAX\'e genişletir. CQO: RAX\'teki 64-bit sayının işaret bitini RDX\'e yayar (RDX:RAX 128-bit).',
    flags: 'Hiçbir bayrağı etkilemez.',
    rules: 'Yalnızca x86-64 Long Mode\'da geçerlidir (REX.W + 98h / 99h). 64-bit IDIV öncesinde CQO zorunludur.',
    variations: [
      {
        syntax: 'CDQE / CQO',
        description: '64-bit işaret genişletme yardımcıları.',
        example: 'MOV EAX, -100\nCDQE            ; RAX = -100 (64-bit)\nCQO             ; RDX = -1 (FFFFFFFFFFFFFFFFH)\nMOV RBX, 5\nIDIV RBX        ; RDX:RAX / RBX',
        note: 'CBW/CWD (8086) -> CWDE/CDQ (80386) -> CDQE/CQO (x86-64) zincirinin son halkasıdır.'
      }
    ]
  },
  {
    opcode: 'MOVSQ / STOSQ / LODSQ',
    name: '64-bit String Operations (Quadword Move / Store / Load)',
    category: 'string',
    minCpu: 'x86_64',
    summary: '64-bitlik dörtlü kelimeler (QWORD, 8 bayt) üzerinde dizi kopyalama (MOVSQ), doldurma (STOSQ) ve okuma (LODSQ) yapar; RSI/RDI yazmaçlarını DF\'ye göre 8 bayt günceller.',
    flags: 'Hiçbir bayrağı etkilemez.',
    rules: 'x86-64 Long Mode\'da REX.W önekiyle çalışır. Adresleme yazmaçları RSI/RDI\'dır.',
    variations: [
      {
        syntax: 'MOVSQ / STOSQ / LODSQ',
        description: '8 baytlık yüksek bant genişlikli dizi işlemleri.',
        example: 'LEA RDI, [REL ALAN]\nXOR RAX, RAX\nMOV RCX, 8\nCLD\nREP STOSQ       ; 8 x 8 = 64 baytı 0 ile doldurur',
        note: '64-bit çekirdeklerde bellek sıfırlama (memset) ve kopyalama (memcpy) için standarttır.'
      }
    ]
  },
  {
    opcode: 'CMPSQ / SCASQ',
    name: '64-bit String Compare / Scan (QWORD)',
    category: 'string',
    minCpu: 'x86_64',
    summary: 'CMPSQ [RSI] ile [RDI] adreslerindeki 64-bit QWORD değerlerini karşılaştırır; SCASQ ise RAX değerini [RDI] ile karşılaştırır ve işaretçileri 8 bayt ilerletir.',
    flags: 'CF, PF, AF, ZF, SF, OF güncellenir.',
    rules: 'x86-64 Long Mode\'da geçerlidir (REX.W + A7h/AFh).',
    variations: [
      {
        syntax: 'REPE CMPSQ / REPNE SCASQ',
        description: '64-bit dizi elemanlarını karşılaştırır veya arar.',
        example: 'MOV RAX, 0\nLEA RDI, [REL TABLO]\nMOV RCX, 16\nCLD\nREPNE SCASQ     ; 0 değerini 64-bit dizide ara',
        note: 'Eşleşme bulunursa ZF=1 olur.'
      }
    ]
  },
  {
    opcode: 'PUSHFQ / POPFQ',
    name: 'Push / Pop 64-bit RFLAGS Register',
    category: 'flags',
    minCpu: 'x86_64',
    summary: 'PUSHFQ 64-bit RFLAGS yazmacını yığına atar (RSP 8 azalır); POPFQ ise yığından 64-bit değer çekip RFLAGS\'e yükler.',
    flags: 'POPFQ kullanıcı bayraklarını (ve CPL=0 ise sistem bayraklarını) günceller.',
    rules: 'x86-64 Long Mode\'da 32-bit PUSHFD/POPFD yerine kullanılır; yığın boyutu 8 bayttır.',
    variations: [
      {
        syntax: 'PUSHFQ / POPFQ',
        description: '64-bit RFLAGS yazmacını yığına kaydeder veya geri yükler.',
        example: 'PUSHFQ\nPOP RAX         ; RFLAGS içeriğini RAX\'e al',
        note: 'RFLAGS\'in üst 32 biti donanımsal olarak 0 ayrılmıştır.'
      }
    ]
  },
  {
    opcode: 'IRETQ',
    name: 'Interrupt Return (64-bit Long Mode)',
    category: 'control',
    minCpu: 'x86_64',
    summary: 'x86-64 Long Mode kesme servis rutininden dönerken yığından RIP, CS, RFLAGS, RSP ve SS (5 x 64-bit = 40 bayt) değerlerini koşulsuz geri yükler.',
    flags: 'RFLAGS bayrakları yığından geri yüklenir.',
    rules: 'x86-64\'te her kesme çerçevesinde RSP ve SS da yığına atıldığı için IRETQ daima 5 quadword çeker.',
    variations: [
      {
        syntax: 'IRETQ',
        description: '64-bit kesme veya istisnadan dönüş komutu.',
        example: 'ISR_64:\n  PUSH RAX\n  ; ... kesme işlemi ...\n  POP RAX\n  IRETQ',
        note: 'REX.W + CFh olarak kodlanır.'
      }
    ]
  },
  {
    opcode: 'JRCXZ',
    name: 'Jump if RCX is Zero (RCX Sıfırsa Atla)',
    category: 'control',
    minCpu: 'x86_64',
    summary: '64-bit RCX yazmacı sıfır ise belirtilen etikete kısa atlama yapar; hiçbir bayrağı değiştirmez.',
    flags: 'Hiçbir bayrağı etkilemez.',
    rules: 'Yalnızca x86-64 Long Mode\'da geçerlidir (E3h opkodunun varsayılan 64-bit adres boyutundaki biçimidir).',
    variations: [
      {
        syntax: 'JRCXZ label',
        description: '64-bit sayaç RCX = 0 ise döngü gövdesini atlar.',
        example: 'XOR RCX, RCX\nJRCXZ CIKIS     ; RCX == 0 olduğu için hemen atla\nISLEM:\n  LOOP ISLEM\nCIKIS:',
        note: '8086 JCXZ -> 80386 JECXZ -> x86-64 JRCXZ evriminin 64-bit adımıdır.'
      }
    ]
  },
  {
    opcode: 'SYSCALL / SYSRET',
    name: 'Fast System Call / Return (Hızlı 64-bit Sistem Çağrısı)',
    category: 'control',
    minCpu: 'x86_64',
    summary: 'SYSCALL kullanıcı modundan (Ring 3) işletim sistemi çekirdeğine (Ring 0) düşük gecikmeyle geçiş yapar (RIP → RCX, RFLAGS → R11); SYSRET çekirdekten geri döner.',
    flags: 'SYSCALL RFLAGS\'i R11\'e saklar ve IA32_FMASK MSR\'daki bitleri maskeler; SYSRET R11\'den RFLAGS\'i geri yükler.',
    rules: 'x86-64 Long Mode\'un standart sistem çağrısı mekanizmasıdır (eski INT 80h\'nin yerini almıştır). System V AMD64 ABI\'de çağrı numarası RAX, argümanlar RDI, RSI, RDX, R10, R8, R9 ile geçirilir.',
    variations: [
      {
        syntax: 'SYSCALL',
        description: 'Çekirdek sistem servisini çağırır (örn. Linux x86-64 sys_write / sys_exit).',
        example: 'MOV RAX, 1      ; sys_write (veya çıkış için 60)\nMOV RDI, 1      ; stdout\nLEA RSI, [REL MESAJ]\nMOV RDX, 12\nSYSCALL',
        note: 'Donanımsal görev kapısı veya yığın kesme çerçevesi okuma maliyeti olmadan hızlı Ring geçişi sağlar.'
      },
      {
        syntax: 'SYSRET',
        description: 'Çekirdekten RCX (RIP) ve R11 (RFLAGS) üzerinden kullanıcı moduna döner.',
        example: 'SYSRET          ; RCX -> RIP, R11 -> RFLAGS, Ring 3\'e dön',
        note: 'Yalnızca ayrıcalıklı (CPL=0) modda çalıştırılabilir.'
      }
    ]
  },
  {
    opcode: 'CMPXCHG16B',
    name: 'Compare and Exchange 16 Bytes (128-bit Atomik CAS)',
    category: 'arithmetic',
    minCpu: 'x86_64',
    summary: 'RDX:RAX içindeki 128-bit değeri [mem128] ile karşılaştırır: Eşitse RCX:RBX içindeki 128-bit değeri belleğe yazar ve ZF=1 yapar; değilse bellekteki değeri RDX:RAX\'e okur ve ZF=0 yapar.',
    flags: 'Yalnızca ZF güncellenir.',
    rules: 'Yalnızca x86-64 Long Mode\'da geçerlidir (REX.W + 0F C7 /1). Bellek operandı 16-bayt hizalı (aligned) olmalıdır.',
    variations: [
      {
        syntax: 'LOCK CMPXCHG16B [mem128]',
        description: '128-bit çift-işaretçi (pointer + sayaç) yapılarını atomik günceller (ABA problemini önler).',
        example: 'LOCK CMPXCHG16B [RDI]',
        note: 'Modern 64-bit kilitsiz (lock-free) kuyruk ve bellek ayırıcılarında kullanılır.'
      }
    ]
  },

  // =========================================================================
  // ÇOK NESİLLİ DİREKTİFLER (isaSpec.ts getSupportedDirectives ile %100 uyumlu)
  // =========================================================================
  {
    opcode: 'DD',
    name: 'Define Doubleword (32-bit Veri Tanımlama)',
    category: 'directives',
    minCpu: '8086',
    summary: 'Bellekte 32-bitlik (4 bayt, Little-Endian) çift kelime veri veya uzak (FAR) gösterici tanımlar.',
    flags: 'Bayrakları etkilemez (Assembler yönergesidir).',
    rules: 'Assembler sözdiziminde 8086 temel yönerge kümesinde (far pointer tablosu için) yer alır; yoğunlukla 80386+ 32-bit veri tanımlarında kullanılır.',
    variations: [
      {
        syntax: 'label DD val1, val2, ...',
        description: 'Her eleman için 4 baytlık 32-bit tamsayı ayırır.',
        example: 'SAYAC DD 100000\nADRES_TABLO DD 12345678H, 0AABBCCDDH',
        note: 'Little-Endian nedeniyle 12345678H bellekte 78 56 34 12 sırasıyla saklanır.'
      }
    ]
  },
  {
    opcode: 'DWORD PTR / FWORD PTR',
    name: '32-bit & 48-bit Type Override Operators (Boyut Belirleyiciler)',
    category: 'directives',
    minCpu: '80386',
    summary: 'DWORD PTR bellek erişiminin 32-bit (4 bayt) olduğunu, FWORD PTR ise LGDT/LIDT gibi komutlarda 48-bit (6 bayt) far/tanımlayıcı işaretçisi olduğunu belirtir.',
    flags: 'Bayrakları etkilemez (Assembler yönergesidir).',
    rules: 'isaSpec.ts uyarınca DWORD ve FWORD belirteçleri en az Intel 80386DX gerektirir.',
    variations: [
      {
        syntax: 'DWORD PTR [mem] / FWORD PTR [mem]',
        description: 'Sabit yazma veya bellek-yazmaç belirsizliğinde 32-bit/48-bit genişliği zorunlu kılar.',
        example: 'MOV DWORD PTR [EBX], 12345678H\nADD DWORD PTR [ESI+4], 10\nLGDT FWORD PTR [GDT_PTR]',
        note: '8086\'da yalnızca BYTE PTR ve WORD PTR geçerlidir.'
      }
    ]
  },
  {
    opcode: 'DQ',
    name: 'Define Quadword (64-bit Veri Tanımlama)',
    category: 'directives',
    minCpu: 'pentium',
    summary: 'Bellekte 64-bitlik (8 bayt, Little-Endian) dörtlü kelime sabiti veya alanı tanımlar.',
    flags: 'Bayrakları etkilemez (Assembler yönergesidir).',
    rules: 'isaSpec.ts uyarınca DQ yönergesi Pentium+ (64-bit veri yolunun gelişiyle CMPXCHG8B/FPU/x86-64 için) ve üzeri mimarilerde desteklenir.',
    variations: [
      {
        syntax: 'label DQ val64, ...',
        description: '8 baytlık 64-bit tam sayı veya adres tanımlar.',
        example: 'BUYUK_SAYI DQ 0123456789ABCDEFH\nTAMPON DQ 4 DUP(0)',
        note: 'x86-64 programlarında 64-bit veri ve işaretçi tabloları için standarttır.'
      }
    ]
  },
  {
    opcode: 'QWORD PTR',
    name: '64-bit Type Override Operator (64-bit Boyut Belirleyici)',
    category: 'directives',
    minCpu: 'pentium',
    summary: 'Bellek erişiminin 64-bit (8 bayt) genişliğinde olduğunu derleyiciye bildirir.',
    flags: 'Bayrakları etkilemez (Assembler yönergesidir).',
    rules: 'isaSpec.ts uyarınca QWORD belirteci Pentium+ (CMPXCHG8B ile birlikte) ve x86-64\'te desteklenir.',
    variations: [
      {
        syntax: 'QWORD PTR [mem]',
        description: '64-bit bellek operandı boyutunu kesinleştirir.',
        example: 'MOV QWORD PTR [RDI], 12345H\nADD QWORD PTR [RBX+8], 1\nCMPXCHG8B QWORD PTR [ESI]',
        note: 'x86-64\'te QWORD PTR ile verilen 32-bit sabitler işaret genişletilerek 64-bit yazılır.'
      }
    ]
  },
  {
    opcode: 'REL',
    name: 'RIP-Relative Addressing Modifier (RIP-Bağıl Adresleme Belirteci)',
    category: 'directives',
    minCpu: 'x86_64',
    summary: 'x86-64 Long Mode\'da bir bellek etiketine mutlak adres yerine komut işaretçisine göre bağıl ([RIP + disp32]) erişilmesini zorunlu kılar.',
    flags: 'Bayrakları etkilemez (Assembler yönergesidir).',
    rules: 'Yalnızca x86-64 mimarisinde geçerlidir. Konumdan bağımsız kod (PIC) üretmenin standart yoludur.',
    variations: [
      {
        syntax: '[REL etiket] / [RIP + etiket]',
        description: 'Sonraki komutun RIP değerine göre 32-bit işaretli ofset hesaplar.',
        example: 'LEA RDI, [REL MESAJ]\nMOV RAX, [REL SAYAC]\n...\nSAYAC DQ 42',
        note: '64-bit paylaşımlı kütüphanelerde ve modern ELF/PE ikililerinde varsayılan adresleme modelidir.'
      }
    ]
  },

  // =========================================================================
  // x87 FPU (Kayan Nokta Eşlik İşlemcisi)
  // =========================================================================
  {
    opcode: 'FLD / FST / FSTP',
    name: 'FPU Yığına Yükle / Sakla (Load / Store Floating-Point)',
    category: 'fpu',
    minCpu: '8086',
    summary: 'Bellekten veya ST(i) yazmacından kayan noktalı sayıyı FPU yığınının tepesine (ST0) iter veya ST0 değerini belleğe/yazmaca yazar (FSTP yığından çeker).',
    flags: 'FPU durum sözcüğündeki TOP alanını ve C1 (yığın taşması/boşalması) bayrağını günceller.',
    rules: 'Bellek operandı için DWORD PTR (32-bit), QWORD PTR (64-bit) veya TBYTE PTR (80-bit, yalnızca FLD/FSTP) belirtilmelidir.',
    variations: [
      {
        syntax: 'FLD kaynak / FSTP hedef',
        description: '32/64/80-bit kayan noktalı sayıyı FPU yığınına iter ve sonucu belleğe aktarır.',
        example: 'FINIT\nFLD DWORD PTR [SAYI]\nFLD1\nFADDP ST(1), ST(0)\nFSTP DWORD PTR [SONUC]\nHLT\nSAYI DD 2.5\nSONUC DD 0.0',
        note: 'Tamsayı yükleme/saklama için FILD, FIST ve FISTP kullanılır.'
      }
    ]
  },
  {
    opcode: 'FADD / FSUB / FMUL / FDIV',
    name: 'FPU Temel Aritmetik (Kayan Nokta Toplama, Çıkarma, Çarpma, Bölme)',
    category: 'fpu',
    minCpu: '8086',
    summary: 'FPU yığınındaki 80-bit kayan noktalı sayılar üzerinde toplama, çıkarma, çarpma veya bölme yapar. P son ekli biçimler (FADDP vb.) işlem sonrası yığından bir eleman çeker.',
    flags: 'FPU durum sözcüğündeki PE/UE/OE/ZE/DE/IE istisna bitlerini günceller; CPU EFLAGS değişmez.',
    rules: 'İşlenensiz biçim (ör. FADD) MASM uyumlu olarak FADDP ST(1), ST(0) gibi çalışır.',
    variations: [
      {
        syntax: 'FADD ST(0), ST(i) / FADDP',
        description: 'ST0 ile ST(i) veya bellek operandını toplar/çarpar/böler.',
        example: 'FINIT\nFLDPI\nFLD1\nFADD ST(0), ST(1)\nFSQRT\nHLT',
        note: 'Ters çıkarma/bölme için FSUBR ve FDIVR kullanılır.'
      }
    ]
  },
  {
    opcode: 'FSIN / FCOS / FSQRT',
    name: 'FPU Aşkın ve Kök İşlevleri (Sinüs, Kosinüs, Karekök)',
    category: 'fpu',
    minCpu: '80386',
    summary: 'ST0 yazmacındaki radyan cinsinden açının sinüs/kosinüsünü veya ST0 değerinin karekökünü hesaplayıp ST0 üzerine yazar.',
    flags: 'FPU C1/C2 bayraklarını günceller. FSQRT 8086+ (8087), FSIN/FCOS 80386+ (80387) ile gelmiştir.',
    variations: [
      {
        syntax: 'FSIN / FCOS / FSQRT',
        description: 'ST0 üzerinde yerinde matematiksel işlev uygular.',
        example: 'FINIT\nFLDPI\nFSIN\nFLD1\nFSQRT\nHLT',
        note: 'FSINCOS tek komutta hem sinüs hem kosinüsü yığına iter.'
      }
    ]
  },
  {
    opcode: 'FCOM / FCOMP / FCOMI',
    name: 'FPU Karşılaştırma (Compare Floating-Point)',
    category: 'fpu',
    minCpu: '8086',
    summary: 'ST0 değerini belirtilen kaynak ile karşılaştırır. FCOM/FCOMP sonucu FPU C0/C2/C3 bitlerine yazar; FCOMI/FCOMIP (Pentium+) doğrudan CPU ZF/PF/CF bayraklarını günceller.',
    flags: 'FCOM/FCOMP: FPU C0, C2, C3. FCOMI/FCOMIP: CPU ZF, PF, CF.',
    variations: [
      {
        syntax: 'FCOMI ST(0), ST(i)',
        description: 'Pentium+ doğrudan EFLAGS güncelleyen karşılaştırma (JA/JB/JE ile dallanılabilir).',
        example: 'FINIT\nFLD1\nFLDPI\nFCOMI ST(0), ST(1)\nHLT',
        note: 'Klasik 8087/387 kodlarında FSTSW AX + SAHF dizisi kullanılır.'
      }
    ]
  },
  {
    opcode: 'FINIT / FWAIT',
    name: 'FPU Başlatma ve Eşzamanlama',
    category: 'fpu',
    minCpu: '8086',
    summary: 'FINIT FPU kontrol/durum/etiket sözcüklerini varsayılan duruma sıfırlar (CW=037Fh). FWAIT bekleyen maskelenmemiş FPU istisnalarını denetler.',
    flags: 'FINIT FPU durumunu sıfırlar; CPU EFLAGS değişmez.',
    variations: [
      {
        syntax: 'FINIT / FWAIT',
        description: 'FPU alt sistemini kullanıma hazırlar.',
        example: 'FINIT\nFLD1\nFWAIT\nHLT',
        note: 'İstisna kontrolü yapmadan sıfırlamak için FNINIT kullanılır.'
      }
    ]
  },

  // =========================================================================
  // MMX / SSE / AVX (Vektör SIMD Komutları)
  // =========================================================================
  {
    opcode: 'MOVD / MOVQ / PADDD / EMMS',
    name: 'MMX Paketli Tamsayı ve Durum Sıfırlama',
    category: 'simd',
    minCpu: 'pentium',
    summary: '64-bit MM0–MM7 yazmaçlarına veri taşır, paralel tamsayı toplama yapar ve EMMS ile FPU etiket sözcüğünü sıfırlar.',
    flags: 'CPU EFLAGS değişmez. MMX yazımı FPU yığınını kullanır; FPU kullanmadan önce EMMS çalıştırılmalıdır.',
    variations: [
      {
        syntax: 'PADDD mm1, mm2 / EMMS',
        description: 'İki adet 32-bit tamsayıyı tek komutta toplar.',
        example: 'MOV EAX, 10\nMOVD MM0, EAX\nMOV EAX, 25\nMOVD MM1, EAX\nPADDD MM0, MM1\nMOVD EBX, MM0\nEMMS\nHLT',
        note: 'Pentium MMX ve üzeri işlemcilerde desteklenir.'
      }
    ]
  },
  {
    opcode: 'MOVUPS / ADDPS / COMISS',
    name: 'SSE Kayan Nokta Vektör İşlemleri (128-bit)',
    category: 'simd',
    minCpu: 'pentium',
    summary: 'XMM0–XMM15 yazmaçlarında 4 adet 32-bit float üzerinde paralel aritmetik veya karşılaştırma yapar.',
    flags: 'ADDPS/MOVUPS bayrak değiştirmez; COMISS/UCOMISS sonucu ZF, PF, CF bayraklarına yazar.',
    variations: [
      {
        syntax: 'ADDPS xmm1, xmm2/m128',
        description: '4 adet tek duyarlıklı kayan noktalı sayıyı paralel toplar.',
        example: 'MOVUPS XMM0, [V1]\nMOVUPS XMM1, [V2]\nADDPS XMM0, XMM1\nHLT\nV1 DD 1.0, 2.0, 3.0, 4.0\nV2 DD 0.5, 1.5, 2.5, 3.5',
        note: 'Çift duyarlıklı 64-bit float için ADDPD / ADDSD kullanılır.'
      }
    ]
  },
  {
    opcode: 'VADDPS / VFMADD213PS / VZEROUPPER',
    name: 'AVX / FMA 256-bit Üç İşlenenli Vektör İşlemleri',
    category: 'simd',
    minCpu: 'x86_64',
    summary: 'VEX önekiyle 3 işlenenli (tahribatsız) 128/256-bit vektör aritmetiği ve tek adımda çarpma-toplama (FMA) uygular.',
    flags: 'CPU EFLAGS değişmez. 128-bit VEX XMM hedeflerinde YMM üst 128 biti sıfırlanır.',
    variations: [
      {
        syntax: 'VADDPS ymm1, ymm2, ymm3',
        description: '8 adet 32-bit float değeri 256-bit YMM yazmaçlarında paralel toplar.',
        example: 'VMOVUPS YMM1, [A]\nVMOVUPS YMM2, [B]\nVADDPS YMM0, YMM1, YMM2\nVZEROUPPER\nHLT\nA DD 1.0, 2.0, 3.0, 4.0, 5.0, 6.0, 7.0, 8.0\nB DD 0.5, 0.5, 0.5, 0.5, 0.5, 0.5, 0.5, 0.5',
        note: 'SSE koduna geçmeden önce VZEROUPPER performans cezasını önler.'
      }
    ]
  }
];

export const MODERN_ADDRESSING_MODES: AddressingModeInfo[] = [
  {
    modeName: '8. 32-bit ModR/M & SIB (Scale-Index-Base) Adresleme',
    category: 'data',
    minCpu: '80386',
    summary: '80386DX ile gelen 32-bit adresleme mimarisi tüm 8 genel yazmacı (EAX..EDI) taban olarak kullanmaya izin verir ve SIB baytı ile İndeks × Ölçek (×1, ×2, ×4, ×8) çarpanını donanımsal olarak hesaplar.',
    formula: 'EA = Base (EAX..EDI) + Index (ESP hariç) × Scale (1, 2, 4, 8) + Disp8/Disp32',
    registersAllowed: 'Base: EAX..EDI | Index: EAX, ECX, EDX, EBX, EBP, ESI, EDI (ESP indeks olamaz) | Scale: 1, 2, 4, 8',
    defaultSegment: 'Flat 32-bit modelde DS (EBP/ESP tabanlı ise SS)',
    example: 'MOV EAX, [EBX + ESI*4 + 8]  ; 32-bit int dizisi erişimi\nLEA ECX, [EDI + ECX*8]      ; Hızlı 9× veya indeksleme hesabı\nMOV EDX, [EAX + 100H]       ; 8086\'da yasak olan [AX+..] 32-bit\'te serbest!',
    notes: '8086\'nın [BX/BP + SI/DI] kısıtlaması 80386 SIB baytı ile kalkar; yalnızca ESP indeks yazmacı olamaz.'
  },
  {
    modeName: '9. 64-bit RIP-Bağıl (RIP-Relative) & REX Adresleme',
    category: 'data',
    minCpu: 'x86_64',
    summary: 'x86-64 Long Mode\'da komutlar mevcut RIP değerine 32-bit işaretli fark ekleyerek 4 GB pencere içindeki verilere ulaşabilir. Ayrıca REX öneki sayesinde R8..R15 yazmaçları da Base veya Index olarak kullanılabilir.',
    formula: 'Efektif Adres = Sonraki Komutun RIP Değeri + SignExtend(Disp32)',
    registersAllowed: 'RIP + Etiket (REL) veya 64-bit SIB: RAX..R15 (RSP indeks olamaz)',
    defaultSegment: 'Flat 64-bit (48-bit Kanonik Adres Uzayı; CS/DS/ES/SS tabanı 0)',
    example: 'MOV RAX, [RIP + SAYAC]      ; Konumdan bağımsız (PIC) veri okuma\nLEA RDI, [REL METIN]        ; Etiketin RIP-bağıl adresini al\nMOV R8, [R12 + R13*8 + 16]  ; REX.B + REX.X ile genişletilmiş SIB',
    notes: 'Oluşan 64-bit adres 48-bit kanonik formda olmalıdır (bit 47 tüm 48..63 bitlerine kopyalanmalıdır).'
  }
];

export const MODERN_ARCHITECTURE_GUIDE: ModernArchitectureGuide = {
  title: 'x86 İşlemci Evrimi: 8086 → x86-64 Mimari ve Yazmaç Rehberi',
  subtitle: '16-bit Gerçek Moddan 24-bit Korumalı Moda, 32-bit IA-32 Düz Adreslemeye ve 64-bit Long Mode\'a Donanım Yolculuğu',
  timeline: [
    {
      arch: '8086',
      modeName: '16-bit Real Mode',
      registerSummary: 'AX..DX, SI, DI, BP, SP, IP, CS/DS/ES/SS, FLAGS (16-bit)',
      addressingSummary: '20-bit Fiziksel Adres = (Segment × 16) + Offset → 1 MB RAM',
      highlights: [
        'İlk x86 işlemcisi; 16-bit veri yolu, 20-bit adres yolu.',
        'Sadece [BX/BP + SI/DI + disp] dolaylı adreslemesi desteklenir.',
        'SHIFT/ROL anlık sayısı sadece 1 veya CL olabilir.'
      ]
    },
    {
      arch: '80186',
      modeName: '16-bit Gömülü Geliştirmeler',
      registerSummary: '8086 yazmaç seti (16-bit)',
      addressingSummary: '20-bit Segment:Offset → 1 MB RAM',
      highlights: [
        'PUSHA/POPA, BOUND, ENTER/LEAVE ve INSB/OUTSB blok I/O eklendi.',
        'Anlık sayıyla kaydırma (SHL AX, 4) ve kaydırma sayacını 5-bit (& 1Fh) maskeleme geldi.',
        'Geçersiz opkodlarda #UD istisnası üretmeye başladı.'
      ]
    },
    {
      arch: '80286',
      modeName: '16-bit Protected Mode',
      registerSummary: '+ MSW, GDTR, IDTR, LDTR, TR sistem yazmaçları',
      addressingSummary: '24-bit Adres Yolu (Seçici + Tanımlayıcı Tabloları) → 16 MB RAM',
      highlights: [
        'Donanımsal bellek koruması, ayrıcalık halkaları (Ring 0–3) ve GDT/IDT/LDT/TSS geldi.',
        'CLTS, LGDT/SGDT, LIDT/SIDT, LLDT/SLDT, LTR/STR, SMSW/LMSW, ARPL, LAR/LSL, VERR/VERW eklendi.',
        'PUSH SP tuhaflığı düzeltildi (eski SP değerini iter).'
      ]
    },
    {
      arch: '80386',
      modeName: '32-bit IA-32 Flat & Paging',
      registerSummary: 'EAX..EDI, EIP, EFLAGS (32-bit), + FS, GS, CR0..CR4, DR0..DR7',
      addressingSummary: '32-bit Düz (Flat) Adresleme + SIB ([Base+Index*Scale+Disp]) → 4 GB RAM',
      highlights: [
        '8086/286 16-bit mimarisini tam 32-bit IA-32 standardına taşıdı.',
        'MOVZX, MOVSX, CWDE/CDQ, PUSHAD/POPAD, PUSHFD/POPFD, BT*, BSF/BSR, SHLD/SHRD, SETcc, JECXZ, LFS/LGS/LSS eklendi.',
        'Tüm genel yazmaçlar dolaylı adreslemede taban olabilir ve 4 KB sayfalama (CR0.PG, CR3) geldi.'
      ]
    },
    {
      arch: '80486',
      modeName: '32-bit Pipelined + L1 Cache',
      registerSummary: '32-bit IA-32 + EFLAGS.AC (bit 18)',
      addressingSummary: '32-bit Düz Adresleme + Sayfa Bazlı TLB (INVLPG) → 4 GB RAM',
      highlights: [
        '5 aşamalı komut boru hattı (pipeline), dahili 8 KB L1 önbellek ve entegre x87 FPU.',
        'BSWAP, atomik CMPXCHG, XADD, INVD/WBINVD ve INVLPG eklendi.'
      ]
    },
    {
      arch: 'pentium',
      modeName: '32-bit Süperskaler (U/V Pipeline)',
      registerSummary: '32-bit IA-32 + 64-bit TSC sayacı, MSR\'lar, EFLAGS.ID (bit 21)',
      addressingSummary: '32-bit Düz Adresleme (64-bit veri yolu, DQ / QWORD PTR) → 4 GB RAM',
      highlights: [
        'Çift boru hattı (süperskaler yürütme), dallanma tahmini ve 64-bit harici veri yolu.',
        'CPUID, RDTSC, CMPXCHG8B, RDMSR/WRMSR, UD2 ve P6 ile CMOVcc eklendi.'
      ]
    },
    {
      arch: 'x86_64',
      modeName: '64-bit Long Mode (AMD64 / Intel 64)',
      registerSummary: 'RAX..RDI, R8..R15 (64-bit), RIP, RFLAGS, SPL/BPL/SIL/DIL',
      addressingSummary: '48-bit Kanonik Sanal Adresleme + RIP-Bağıl ([REL etiket]) → 256 TB',
      highlights: [
        'REX öneki ile 16 adet 64-bit genel yazmaç ve 64-bit işlem genişliği.',
        'MOVABS, MOVSXD, CDQE/CQO, MOVSQ/STOSQ/LODSQ/CMPSQ/SCASQ, PUSHFQ/POPFQ, IRETQ, JRCXZ, SYSCALL/SYSRET, CMPXCHG16B, REL eklendi.',
        'Eski BCD (DAA..AAD), LDS/LES, INTO, JCXZ, PUSHA/POPA, BOUND, ARPL, PUSHAD/POPAD, PUSHFD/POPFD kaldırıldı.'
      ]
    }
  ],
  registerEvolution: [
    {
      minCpu: '80286',
      title: 'Korumalı Mod Sistem Yazmaçları (80286+)',
      registers: ['MSW', 'GDTR', 'IDTR', 'LDTR', 'TR'],
      description: 'Segment tabanlı bellek koruması, global/yerel tanımlayıcı tabloları ve donanımsal görev yönetimini kontrol eder.',
      rule: 'MSW, CR0 yazmacının alt 16 bitine karşılık gelir.'
    },
    {
      minCpu: '80386',
      title: '32-bit Yazmaçlar, FS/GS, Kontrol ve Hata Ayıklama Yazmaçları (80386+)',
      registers: ['EAX..EDI', 'EIP', 'EFLAGS', 'FS', 'GS', 'CR0, CR2, CR3, CR4', 'DR0..DR3, DR6, DR7'],
      description: 'Genel yazmaçlar 32-bite genişledi; FS ve GS ek veri/TLS segmentleri olarak eklendi. CR0..CR4 sayfalama ve işlemci modunu, DR0..DR7 donanım kesme noktalarını yönetir.',
      rule: '16-bit modda AX yazımı yalnızca alt 16 biti değiştirir; 32-bit modda EAX yazımı tüm 32 biti günceller.'
    },
    {
      minCpu: 'x86_64',
      title: '64-bit Yazmaçlar, R8–R15 ve REX Alt Baytları (x86-64)',
      registers: ['RAX..RDI', 'RIP', 'RFLAGS', 'R8..R15 (R8D/R8W/R8B)', 'SPL, BPL, SIL, DIL'],
      description: '8 yeni genel amaçlı 64-bit yazmaç (R8..R15) eklendi. REX öneki kullanıldığında SP, BP, SI, DI yazmaçlarının da en düşük 8 bitine (SPL, BPL, SIL, DIL) doğrudan erişilebilir.',
      rule: 'Aynı komutta REX öneki varsa AH, BH, CH, DH kullanılamaz (yerine SPL, BPL, SIL, DIL kodlanır).'
    }
  ],
  addressingEvolution: [
    {
      minCpu: '8086',
      modeTitle: 'Gerçek Mod (Real Mode · 8086 / 80186)',
      formula: 'Fiziksel Adres (20-bit) = (Segment × 16) + Offset',
      description: '20 adres hattıyla en fazla 1 MB RAM adreslenir. Tüm segmentler 64 KB pencereye sahiptir.'
    },
    {
      minCpu: '80286',
      modeTitle: '16-bit Korumalı Mod (80286)',
      formula: 'Fiziksel Adres (24-bit) = GDT/LDT[Selector].Base24 + Offset16',
      description: 'Segment yazmaçları artık ham adres değil, tanımlayıcı tablosuna işaret eden 16-bit seçicilerdir; 16 MB bellek desteklenir.'
    },
    {
      minCpu: '80386',
      modeTitle: '32-bit Düz Mod & Sayfalama (IA-32 · 80386–Pentium)',
      formula: 'Lineer Adres (32-bit) = Segment.Base + BaseReg + IndexReg*Scale + Disp32',
      description: 'CS/DS/ES/SS tabanları 0 kurularak 4 GB kesintisiz düz (Flat) bellek elde edilir; CR3 üzerinden 4 KB sanal bellek sayfalaması yapılır.'
    },
    {
      minCpu: 'x86_64',
      modeTitle: '64-bit Long Mode & Kanonik Adresleme (x86-64)',
      formula: 'Sanal Adres (64-bit / 48-bit Kanonik) = Base + Index*Scale + Disp veya RIP + Disp32',
      description: 'Segmentasyon büyük ölçüde devre dışıdır (yalnızca FS/GS tabanları aktiftir). Bit 48–63, Bit 47\'nin kopyası olmalıdır.'
    }
  ],
  zeroExtensionRule: {
    title: 'x86-64 Kritik Donanım Kuralı: 32-bit Yazımlarda Otomatik Sıfır Genişletme!',
    description: '8-bit (AL/BL) veya 16-bit (AX/BX) yazmaca değer yazıldığında üst bitler KORUNUR. Ancak x86-64 Long Mode\'da 32-bitlik bir yazmaca (EAX, EBX, R8D...) yapılan her yazma işlemi, ilgili 64-bit yazmacın (RAX, RBX, R8...) ÜST 32 BİTİNİ OTOMATİK OLARAK SIFIRLAR!',
    example: 'MOVABS RAX, 0FFFFFFFF12345678H\nMOV AL, 00H     ; RAX = FFFFFFFF12345600H (üst bitler korundu)\nMOV AX, 1111H   ; RAX = FFFFFFFF12341111H (üst bitler korundu)\nMOV EAX, 5      ; RAX = 0000000000000005H (ÜST 32 BİT SIFIRLANDI!)'
  }
};

export const MODERN_FLAGS_GUIDE: ModernFlagsGuide = {
  title: 'Bayrak Yazmacı Evrimi: FLAGS (16-bit) → EFLAGS (32-bit) → RFLAGS (64-bit)',
  progression: [
    {
      minCpu: '8086',
      name: 'FLAGS (16-bit · Bit 0–15)',
      widthBits: 16,
      summary: '8086 temel 6 durum (CF, PF, AF, ZF, SF, OF) + 3 kontrol (TF, IF, DF) bayrağı; 80286\'da IOPL (12-13) ve NT (14) eklendi.'
    },
    {
      minCpu: '80386',
      name: 'EFLAGS (32-bit · Bit 0–31)',
      widthBits: 32,
      summary: '80386 RF ve VM bitlerini; 80486 AC bitini; Pentium CPUID tespiti için ID (bit 21) bitini ekledi. PUSHFD/POPFD ile yığına aktarılır.'
    },
    {
      minCpu: 'x86_64',
      name: 'RFLAGS (64-bit · Bit 0–63)',
      widthBits: 64,
      summary: 'Alt 32 bit EFLAGS ile uyumludur; bit 32–63 daima 0 olarak ayrılmıştır. Yığına PUSHFQ/POPFQ ile aktarılır; SYSCALL sırasında R11 yazmacına saklanır.'
    }
  ],
  extendedFlags: [
    {
      flag: 'IOPL (I/O Privilege Level)',
      bits: '12–13',
      minCpu: '80286',
      category: 'system',
      desc: 'IN, OUT, CLI, STI gibi G/Ç ve kesme komutlarını çalıştırmak için gereken maksimum CPL halkasını (0–3) belirler.'
    },
    {
      flag: 'NT (Nested Task)',
      bits: '14',
      minCpu: '80286',
      category: 'system',
      desc: 'Mevcut görevin (TSS) başka bir görev içinden CALL veya kesme ile çağrıldığını gösterir; IRET\'in görev geri dönüşü yapmasını sağlar.'
    },
    {
      flag: 'RF (Resume Flag)',
      bits: '16',
      minCpu: '80386',
      category: 'system',
      desc: 'Hata ayıklama istisnasından (#DB) dönerken aynı komut üzerinde yeniden donanım breakpoint tetiklenmesini geçici olarak bastırır.'
    },
    {
      flag: 'VM (Virtual-8086 Mode)',
      bits: '17',
      minCpu: '80386',
      category: 'system',
      desc: '32-bit Korumalı Mod içinde izole bir 8086 Gerçek Mod sanal makinesi (DOS uyumluluğu) çalıştırır. x86-64 Long Mode\'da desteklenmez.'
    },
    {
      flag: 'AC (Alignment Check)',
      bits: '18',
      minCpu: '80486',
      category: 'control',
      desc: 'CR0.AM=1 ve CPL=3 iken hizasız (unaligned) bellek erişimlerinde #AC istisnası üretilmesini etkinleştirir.'
    },
    {
      flag: 'ID (Identification Flag)',
      bits: '21',
      minCpu: 'pentium',
      category: 'control',
      desc: 'Yazılım bu biti tersleyip geri okuyabiliyorsa işlemci CPUID komutunu donanımsal olarak destekliyor demektir.'
    }
  ],
  modernGoldenRules: [
    '16-bit modda PUSHF/POPF (2 bayt), 32-bit modda PUSHFD/POPFD (4 bayt), x86-64 Long Mode\'da ise yalnızca PUSHFQ/POPFQ (8 bayt) kullanılır.',
    'x86-64 Long Mode\'da PUSHFD ve POPFD donanımsal olarak kaldırılmıştır; bayraklar 64-bit PUSHFQ/POPFQ ile yönetilir.',
    'Pentium+ işlemcilerde CPUID desteği, EFLAGS/RFLAGS içindeki Bit 21 (ID) değerinin değiştirilebilmesi ile doğrulanır.',
    'SETcc (80386+) ve CMOVcc (Pentium+) komutları mevcut durum bayraklarını okur ancak hiçbir bayrağı DEĞİŞTİRMEZ.',
    'x86-64\'te SYSCALL çalıştırıldığında RFLAGS değeri R11 yazmacına kopyalanır ve IA32_FMASK MSR maskesi uygulanır.'
  ]
};
