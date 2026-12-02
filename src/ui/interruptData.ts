/**
 * Kesme (interrupt) kılavuzu verisi: her vektörün anlamı, kullanımı ve simülatördeki desteği.
 * Davranış bilgisi src/cpu/executor.ts ve src/cpu/dos.ts ile uyumlu tutulmalıdır.
 */
import type { CpuArch } from '../cpu/isaSpec.js';

export type InterruptCategory = 'cpu' | 'hardware' | 'bios' | 'dos' | 'linux';

export const INTERRUPT_CATEGORIES: ReadonlyArray<{ id: InterruptCategory | 'all'; label: string }> = [
  { id: 'all', label: 'Tümü' },
  { id: 'cpu', label: 'İşlemci İstisnaları' },
  { id: 'hardware', label: 'Donanım (IRQ)' },
  { id: 'bios', label: 'BIOS Servisleri' },
  { id: 'dos', label: 'DOS Servisleri' },
  { id: 'linux', label: 'Linux' },
];

/** sim: simülatörde çalışır · partial: basitleştirilmiş · info: yalnızca bilgi */
export type InterruptSupport = 'sim' | 'partial' | 'info';

export interface InterruptFunction {
  /** Seçici değer, ör. "AH=09h". */
  code: string;
  name: string;
  input?: string;
  output?: string;
}

export interface InterruptDetail {
  /** Vektör numarası (0–255). */
  num: number;
  name: string;
  category: InterruptCategory;
  minCpu?: CpuArch;
  removedIn64?: boolean;
  support: InterruptSupport;
  summary: string;
  trigger: string;
  functions?: InterruptFunction[];
  example?: string;
  notes?: string;
}

const f = (code: string, name: string, input?: string, output?: string): InterruptFunction => ({ code, name, input, output });

export const INTERRUPTS: InterruptDetail[] = [
  // ------------------------------------------------------------ İşlemci istisnaları
  {
    num: 0x00, name: 'Divide Error (Bölme Hatası)', category: 'cpu', support: 'sim',
    summary: 'Bölme işlemi yapılamadığında işlemcinin kendisinin ürettiği kesme.',
    trigger: 'DIV/IDIV\'de bölen 0 ise ya da bölüm hedef yazmaca sığmıyorsa; AAM 0.',
    example: 'MOV AX, 2500H       ; INT 00H vektörünü değiştir\nMOV DX, OFFSET ISR\nINT 21H\nMOV BL, 0\nDIV BL              ; INT 00H\nHLT\nISR:\n  IRET',
    notes: 'Vektör değiştirilmemişse program hata mesajıyla durur. Kendi rutininiz yalnızca 16-bit işlemcilerde çağrılır. Gerçek donanımda 8086 sonraki komutun, 80286+ hatalı komutun adresini saklar.',
  },
  {
    num: 0x01, name: 'Single Step (Tek Adım)', category: 'cpu', support: 'sim',
    summary: 'Hata ayıklayıcıların komut komut ilerlemesini sağlayan tuzak.',
    trigger: 'FLAGS içindeki TF (Trap Flag) 1 iken her komuttan sonra.',
    example: 'PUSHF\nPOP AX\nOR AX, 0100H        ; TF = 1\nPUSH AX\nPOPF                ; sonraki komutlardan sonra INT 01H',
    notes: 'Kesmeye girerken TF sıfırlanır, böylece rutinin kendisi adım adım izlenmez.',
  },
  {
    num: 0x02, name: 'NMI (Maskelenemeyen Kesme)', category: 'cpu', support: 'partial',
    summary: 'CLI ile engellenemeyen en öncelikli donanım kesmesi.',
    trigger: 'İşlemcinin NMI bacağı (RAM parite hatası, güç arızası vb.).',
    notes: 'Simülatör donanımsal NMI üretmez; INT 2 ile yazılımdan çağrılabilir.',
  },
  {
    num: 0x03, name: 'Breakpoint (Kesme Noktası)', category: 'cpu', support: 'sim',
    summary: 'Tek baytlık (CC) INT 3 komutu; hata ayıklayıcılar kod içine yerleştirir.',
    trigger: 'INT 3 komutu çalıştığında.',
    example: 'MOV AX, 1\nINT 3               ; burada dur\nMOV AX, 2',
    notes: 'Vektör varsayılandaysa simülatör "Breakpoint hit" ile durur; kendi rutininiz varsa ona gider.',
  },
  {
    num: 0x04, name: 'Overflow (INTO)', category: 'cpu', removedIn64: true, support: 'sim',
    summary: 'İşaretli taşmayı yakalamak için koşullu kesme.',
    trigger: 'OF=1 iken INTO komutu çalıştığında. OF=0 ise hiçbir şey olmaz.',
    example: 'MOV AL, 127\nADD AL, 1           ; OF = 1\nINTO                ; INT 04H',
    notes: 'Vektör varsayılandaysa program "Overflow Trap" ile durur. INTO komutu x86-64\'te kaldırılmıştır.',
  },
  {
    num: 0x05, name: 'BOUND Range Exceeded', category: 'cpu', minCpu: '80186', removedIn64: true, support: 'sim',
    summary: 'Dizi indeksi sınır dışındaysa oluşan istisna.',
    trigger: 'BOUND reg, [alt:üst] komutunda indeks sınırların dışında kaldığında.',
    example: 'MOV SI, 12\nBOUND SI, SINIR     ; 0..9 dışında -> INT 05H\nHLT\nSINIR DW 0, 9',
    notes: 'IBM PC BIOS aynı vektörü Print Screen için kullanır. Vektör varsayılandaysa simülatör durur.',
  },
  {
    num: 0x06, name: 'Invalid Opcode (#UD)', category: 'cpu', minCpu: '80186', support: 'sim',
    summary: 'İşlemcinin tanımadığı bir komut kodu.',
    trigger: 'Seçili nesilde bulunmayan ya da geçersiz opcode, UD2.',
    notes: 'Kendi rutininiz yoksa program açıklayıcı hata mesajıyla durur.',
  },
  {
    num: 0x07, name: 'Device Not Available (#NM)', category: 'cpu', minCpu: '80286', support: 'info',
    summary: 'FPU kullanılamazken bir kayan nokta komutu çalıştırılması.',
    trigger: 'CR0.EM veya CR0.TS bitleri 1 iken ESC (FPU) komutu.',
    notes: 'İşletim sistemleri FPU durumunu tembel saklamak için kullanır.',
  },
  {
    num: 0x0D, name: 'General Protection Fault (#GP)', category: 'cpu', minCpu: '80286', support: 'info',
    summary: 'Korumalı modda erişim kuralı ihlali.',
    trigger: 'Segment sınırı aşımı, yetkisiz komut, geçersiz seçici; x86-64\'te kanonik olmayan adres.',
    notes: 'Simülatörde bu durum kesme rutinine gitmez; hata mesajı olarak raporlanır.',
  },
  {
    num: 0x0E, name: 'Page Fault (#PF)', category: 'cpu', minCpu: '80386', support: 'info',
    summary: 'Erişilen sayfa bellekte yok ya da erişim izni yok.',
    trigger: 'Sayfalama açıkken geçersiz sayfa erişimi; hatalı adres CR2\'ye yazılır.',
    notes: 'Sanal belleğin temelidir. Simülatör sayfalamayı modellemez.',
  },
  {
    num: 0x10, name: 'x87 FPU Error (#MF)', category: 'cpu', minCpu: '80286', support: 'info',
    summary: 'Maskelenmemiş kayan nokta istisnası.',
    trigger: 'FPU hata durumundayken bir sonraki FPU/WAIT komutu.',
    notes: 'Gerçek modda 10h numarası BIOS video servisidir; IBM PC uyumlularda FPU hatası IRQ13 üzerinden bildirilir.',
  },
  {
    num: 0x11, name: 'Alignment Check (#AC)', category: 'cpu', minCpu: '80486', support: 'info',
    summary: 'Hizalanmamış bellek erişimi.',
    trigger: 'CR0.AM ve EFLAGS.AC açıkken kullanıcı modunda hizasız erişim.',
    notes: 'Gerçek modda 11h numarası BIOS donanım listesi servisidir.',
  },
  {
    num: 0x12, name: 'Machine Check (#MC)', category: 'cpu', minCpu: 'pentium', support: 'info',
    summary: 'İşlemcinin donanım hatası bildirimi.',
    trigger: 'Önbellek, veri yolu veya dahili donanım hatası.',
    notes: 'Gerçek modda 12h numarası BIOS bellek boyutu servisidir.',
  },

  // ------------------------------------------------------------ Donanım kesmeleri
  {
    num: 0x08, name: 'IRQ0 — Sistem Zamanlayıcısı', category: 'hardware', removedIn64: true, support: 'sim',
    summary: '8253 zamanlayıcısı saniyede yaklaşık 18,2 kez tetikler; BIOS saat sayacını (0040:006Ch) artırır.',
    trigger: 'Donanım (IF=1 ve port 21h bit 0 = 0 iken).',
    notes: 'Kendi işiniz için bu vektör yerine INT 1Ch\'yi kullanın. Kendi INT 08h rutininiz EOI (OUT 20h, 20h) göndermeli ya da eski rutine zincirlemelidir. Korumalı modda 08h numarası Double Fault istisnasıdır.',
  },
  {
    num: 0x09, name: 'IRQ1 — Klavye', category: 'hardware', removedIn64: true, support: 'sim',
    summary: 'Her tuş basma ve bırakmada tetiklenir. BIOS rutini tuşu klavye tamponuna koyar.',
    trigger: 'Donanım (IF=1 ve port 21h bit 1 = 0 iken).',
    example: 'KLAVYE:\n  PUSH AX\n  IN AL, 60H        ; scancode (bit 7 = bırakma)\n  ; ... işle ...\n  MOV AL, 20H\n  OUT 20H, AL       ; EOI\n  POP AX\n  IRET',
    notes: 'Tuşlar programa yalnızca CRT ekranı odaktayken gider. Tam program için Örnekler > Klavye bölümüne bakın.',
  },
  {
    num: 0x1C, name: 'Kullanıcı Zamanlayıcı Kancası', category: 'hardware', removedIn64: true, support: 'sim',
    summary: 'INT 08h her tikte bu vektörü çağırır; programların periyodik iş yapması için ayrılmıştır.',
    trigger: 'Saniyede yaklaşık 18,2 kez.',
    example: 'MOV AX, 251CH\nMOV DX, OFFSET TIK\nINT 21H\nSTI\nBEKLE: CMP BYTE PTR [SAYAC], 18\n  JB BEKLE\nHLT\nTIK: INC BYTE PTR [SAYAC]\n  IRET\nSAYAC DB 0',
    notes: 'Rutin kısa olmalı, kullandığı yazmaçları saklamalı ve IRET ile dönmelidir.',
  },

  // ------------------------------------------------------------ BIOS
  {
    num: 0x10, name: 'BIOS Video Servisleri', category: 'bios', support: 'sim',
    summary: 'Ekran modu, imleç, karakter ve piksel işlemleri. İşlev AH ile seçilir.',
    trigger: 'INT 10H',
    functions: [
      f('AH=00h', 'Video modu ayarla', 'AL = 03h (metin) / 13h (320×200 grafik)'),
      f('AH=01h', 'İmleç şekli', 'CH = başlangıç, CL = bitiş satırı'),
      f('AH=02h', 'İmleç konumu ayarla', 'BH = sayfa, DH = satır, DL = sütun'),
      f('AH=03h', 'İmleç konumu oku', 'BH = sayfa', 'DH, DL = konum; CX = şekil'),
      f('AH=05h', 'Etkin sayfa seç', 'AL = sayfa (0–7)'),
      f('AH=06h/07h', 'Pencereyi yukarı / aşağı kaydır', 'AL = satır (0: temizle), BH = renk, CX = sol üst, DX = sağ alt'),
      f('AH=08h', 'İmleçteki karakteri oku', 'BH = sayfa', 'AL = karakter, AH = renk'),
      f('AH=09h', 'Karakter + renk yaz', 'AL = karakter, BL = renk, CX = tekrar'),
      f('AH=0Ah', 'Karakter yaz (renk değişmez)', 'AL = karakter, CX = tekrar'),
      f('AH=0Ch', 'Piksel yaz', 'AL = renk, CX = x, DX = y'),
      f('AH=0Dh', 'Piksel oku', 'CX = x, DX = y', 'AL = renk'),
      f('AH=0Eh', 'Teletype yazma', 'AL = karakter'),
      f('AH=0Fh', 'Geçerli video modunu oku', undefined, 'AL = mod, AH = sütun, BH = sayfa'),
      f('AH=13h', 'Metin dizisi yaz', 'ES:BP = metin, CX = uzunluk, BL = renk'),
    ],
    example: 'MOV AX, 0003H       ; ekranı temizle\nINT 10H\nMOV AH, 0EH\nMOV AL, \'A\'\nINT 10H',
  },
  {
    num: 0x11, name: 'BIOS Donanım Listesi', category: 'bios', support: 'sim',
    summary: 'Takılı donanımı bit alanları halinde döndürür.',
    trigger: 'INT 11H',
    functions: [f('—', 'Donanım listesini oku', undefined, 'AX = donanım bitleri (BDA 0040:0010h)')],
    example: 'INT 11H             ; AX = donanım listesi',
  },
  {
    num: 0x12, name: 'BIOS Bellek Boyutu', category: 'bios', support: 'sim',
    summary: 'Geleneksel bellek miktarını döndürür.',
    trigger: 'INT 12H',
    functions: [f('—', 'Bellek boyutu', undefined, 'AX = KB (640)')],
    example: 'INT 12H             ; AX = 640',
  },
  {
    num: 0x13, name: 'BIOS Disk Servisleri', category: 'bios', support: 'partial',
    summary: 'Disk sektörlerini CHS adresiyle okur ve yazar.',
    trigger: 'INT 13H',
    functions: [
      f('AH=00h', 'Sürücüyü sıfırla', 'DL = sürücü', 'CF = 0'),
      f('AH=02h', 'Sektör oku', 'AL = adet, CH = silindir, CL = sektör, DH = kafa, ES:BX = tampon', 'CF, AH = durum'),
      f('AH=03h', 'Sektör yaz', 'AH=02h ile aynı', 'CF, AH = durum'),
      f('AH=08h', 'Sürücü geometrisi', 'DL = sürücü', 'CH, CL, DH, DL'),
    ],
    example: 'MOV AX, 0201H       ; 1 sektör oku\nMOV CX, 0001H       ; silindir 0, sektör 1\nMOV DX, 0000H\nMOV BX, 0600H       ; ES:BX tampon\nINT 13H',
    notes: 'Disk bellekte benzetilir; içerik sıfırlamada silinir.',
  },
  {
    num: 0x14, name: 'BIOS Seri Port', category: 'bios', support: 'partial',
    summary: 'COM portu üzerinden karakter gönderip alma.',
    trigger: 'INT 14H',
    functions: [
      f('AH=00h', 'Portu başlat', 'AL = ayar, DX = port'),
      f('AH=01h', 'Karakter gönder', 'AL = karakter', 'AH = durum'),
      f('AH=02h', 'Karakter al', undefined, 'AL = karakter'),
      f('AH=03h', 'Durum oku', undefined, 'AX = durum'),
    ],
    notes: 'Simülatörde gönderilen karakter konsol günlüğüne yazılır; alım her zaman boştur.',
  },
  {
    num: 0x15, name: 'BIOS Sistem Servisleri', category: 'bios', minCpu: '80286', support: 'partial',
    summary: 'Bekleme, genişletilmiş bellek boyutu gibi sistem işlevleri.',
    trigger: 'INT 15H',
    functions: [
      f('AH=86h', 'Bekle (mikrosaniye)', 'CX:DX = süre', 'CF = 0 (simülatör beklemeden döner)'),
      f('AH=88h', 'Genişletilmiş bellek boyutu', undefined, 'AX = KB'),
    ],
  },
  {
    num: 0x16, name: 'BIOS Klavye Servisleri', category: 'bios', support: 'sim',
    summary: 'Klavye tamponundan tuş okuma.',
    trigger: 'INT 16H',
    functions: [
      f('AH=00h', 'Tuş bekle ve al', undefined, 'AL = ASCII, AH = scancode'),
      f('AH=01h', 'Tuş var mı? (beklemez)', undefined, 'ZF = 1: yok; ZF = 0: AX = sıradaki tuş'),
      f('AH=02h', 'Shift durumu', undefined, 'AL (simülatör 0 döndürür; BDA 0040:0017h güncellenir)'),
      f('AH=05h', 'Tampona tuş ekle', 'CL = ASCII', 'AL = 0'),
    ],
    example: 'MOV AH, 00H\nINT 16H             ; AL = ASCII, AH = scancode\nCMP AL, 27          ; ESC?',
    notes: 'Ok ve F tuşlarında AL = 0 olur; tuşu AH\'deki scancode ile ayırt edin.',
  },
  {
    num: 0x17, name: 'BIOS Yazıcı', category: 'bios', support: 'partial',
    summary: 'Paralel port yazıcısına karakter gönderme.',
    trigger: 'INT 17H',
    functions: [f('AH=00h', 'Karakter yazdır', 'AL = karakter, DX = yazıcı', 'AH = durum')],
    notes: 'Karakter konsol günlüğüne yazılır.',
  },
  {
    num: 0x18, name: 'ROM BASIC', category: 'bios', support: 'partial',
    summary: 'Önyüklenecek disk yoksa IBM PC\'nin ROM BASIC\'e geçiş vektörü.',
    trigger: 'INT 18H',
    notes: 'Simülatör ileti yazıp durur.',
  },
  {
    num: 0x19, name: 'Bootstrap Loader', category: 'bios', support: 'partial',
    summary: 'Sistemi önyükleme adresinden (0000:7C00h) yeniden başlatır.',
    trigger: 'INT 19H',
  },
  {
    num: 0x1A, name: 'BIOS Saat Servisleri', category: 'bios', support: 'sim',
    summary: 'Zamanlayıcı tik sayacı ve gerçek zaman saati.',
    trigger: 'INT 1AH',
    functions: [
      f('AH=00h', 'Tik sayacını oku', undefined, 'CX:DX = tik, AL = gece yarısı bayrağı'),
      f('AH=01h', 'Tik sayacını ayarla', 'CX:DX = tik'),
      f('AH=02h', 'RTC saati oku', undefined, 'CH, CL, DH (BCD; sabit değer)'),
      f('AH=04h', 'RTC tarihi oku', undefined, 'CX, DX (BCD; sabit değer)'),
    ],
    example: 'MOV AH, 00H\nINT 1AH             ; CX:DX = tik sayısı',
    notes: 'Gerçek saat ve tarih için INT 21h AH=2Ch / 2Ah kullanın.',
  },

  // ------------------------------------------------------------ DOS
  {
    num: 0x20, name: 'DOS Program Sonlandırma', category: 'dos', support: 'sim',
    summary: 'COM programını bitirmenin eski yolu.',
    trigger: 'INT 20H',
    example: 'INT 20H',
    notes: 'Yeni programlarda INT 21h AH=4Ch tercih edilir.',
  },
  {
    num: 0x21, name: 'DOS Sistem Çağrıları', category: 'dos', support: 'sim',
    summary: 'DOS\'un ana servis kapısı: klavye, ekran, dosya, bellek ve tarih/saat. İşlev AH ile seçilir.',
    trigger: 'INT 21H',
    functions: [
      f('AH=01h', 'Karakter oku (yankılı)', undefined, 'AL = karakter'),
      f('AH=02h', 'Karakter yaz', 'DL = karakter'),
      f('AH=06h', 'Doğrudan konsol G/Ç', 'DL = FFh: oku; diğer: yaz', 'okumada ZF, AL'),
      f('AH=07h/08h', 'Karakter oku (yankısız)', undefined, 'AL = karakter'),
      f('AH=09h', 'Metin yaz', 'DS:DX = \'$\' ile biten metin'),
      f('AH=0Ah', 'Tamponlu satır okuma', 'DS:DX = [maks, sayı, veri…]', '[DX+1] = okunan sayı'),
      f('AH=0Bh', 'Tuş durumu', undefined, 'AL = FFh (var) / 00h'),
      f('AH=0Ch', 'Tamponu boşalt, sonra oku', 'AL = okuma işlevi'),
      f('AH=0Eh / 19h', 'Sürücü seç / geçerli sürücü', 'DL = sürücü', 'AL'),
      f('AH=1Ah / 2Fh', 'DTA adresi ayarla / oku', 'DS:DX', 'ES:BX'),
      f('AH=25h', 'Kesme vektörü ayarla', 'AL = numara, DS:DX = rutin'),
      f('AH=35h', 'Kesme vektörü oku', 'AL = numara', 'ES:BX = rutin'),
      f('AH=2Ah', 'Tarih oku', undefined, 'CX = yıl, DH = ay, DL = gün, AL = haftanın günü'),
      f('AH=2Ch', 'Saat oku', undefined, 'CH = saat, CL = dakika, DH = saniye, DL = 1/100'),
      f('AH=30h', 'DOS sürümü', undefined, 'AL.AH = 5.0'),
      f('AH=39h/3Ah/3Bh', 'Klasör oluştur / sil / değiştir', 'DS:DX = yol', 'CF'),
      f('AH=3Ch/5Bh', 'Dosya oluştur', 'DS:DX = ad, CX = öznitelik', 'AX = tanıtıcı, CF'),
      f('AH=3Dh', 'Dosya aç', 'DS:DX = ad, AL = erişim modu', 'AX = tanıtıcı, CF'),
      f('AH=3Eh', 'Dosya kapat', 'BX = tanıtıcı', 'CF'),
      f('AH=3Fh', 'Dosyadan / klavyeden oku', 'BX = tanıtıcı, CX = bayt, DS:DX = tampon', 'AX = okunan'),
      f('AH=40h', 'Dosyaya / ekrana yaz', 'BX = tanıtıcı (1 = ekran), CX = bayt, DS:DX = veri', 'AX = yazılan'),
      f('AH=41h', 'Dosya sil', 'DS:DX = ad', 'CF'),
      f('AH=42h', 'Dosya konumlandır', 'BX, CX:DX = kayma, AL = referans', 'DX:AX = konum'),
      f('AH=43h', 'Dosya özniteliği', 'AL = 0 oku / 1 yaz, DS:DX = ad', 'CX'),
      f('AH=47h', 'Geçerli klasör', 'DS:SI = tampon'),
      f('AH=48h/49h/4Ah', 'Bellek ayır / bırak / yeniden boyutla', 'BX = paragraf, ES = segment', 'AX = segment, CF'),
      f('AH=4Ch', 'Programı bitir', 'AL = dönüş kodu'),
      f('AH=4Eh/4Fh', 'İlk / sonraki dosyayı bul', 'DS:DX = kalıp', 'DTA, CF'),
      f('AH=56h', 'Dosya yeniden adlandır', 'DS:DX = eski, ES:DI = yeni', 'CF'),
    ],
    example: 'MOV AH, 09H\nMOV DX, OFFSET MESAJ\nINT 21H\nMOV AX, 4C00H       ; programı bitir\nINT 21H\nMESAJ DB \'Merhaba$\'',
    notes: 'Dosya işlemleri bellekteki sanal dosya sisteminde yapılır. Desteklenmeyen işlevde CF = 1, AX = 1 döner.',
  },
  {
    num: 0x2F, name: 'DOS Multiplex', category: 'dos', support: 'partial',
    summary: 'Bellekte kalan (TSR) programların ortak haberleşme kesmesi.',
    trigger: 'INT 2FH',
    functions: [f('AX=1680h', 'Zaman dilimini bırak', undefined, 'AL = 0')],
  },
  {
    num: 0x33, name: 'Fare Sürücüsü', category: 'dos', support: 'partial',
    summary: 'Microsoft fare sürücüsü servisleri.',
    trigger: 'INT 33H',
    functions: [
      f('AX=0000h', 'Fareyi sıfırla / algıla', undefined, 'AX = FFFFh, BX = düğme sayısı'),
      f('AX=0003h', 'Konum ve düğmeler', undefined, 'BX, CX, DX'),
    ],
    notes: 'Simülatörde fare hareketi yoktur; konum her zaman 0 döner.',
  },

  // ------------------------------------------------------------ Linux
  {
    num: 0x80, name: 'Linux Sistem Çağrısı', category: 'linux', minCpu: '80386', support: 'partial',
    summary: '32-bit Linux çekirdeğine geçiş kapısı. Çağrı numarası EAX ile seçilir.',
    trigger: 'INT 80H',
    functions: [
      f('EAX=1', 'sys_exit', 'EBX = çıkış kodu'),
      f('EAX=3', 'sys_read', 'EBX = fd, ECX = tampon, EDX = bayt', 'EAX = okunan'),
      f('EAX=4', 'sys_write', 'EBX = fd, ECX = tampon, EDX = bayt', 'EAX = yazılan'),
    ],
    example: 'MOV EAX, 4          ; sys_write\nMOV EBX, 1          ; stdout\nMOV ECX, OFFSET MESAJ\nMOV EDX, 5\nINT 80H\nMOV EAX, 1          ; sys_exit\nXOR EBX, EBX\nINT 80H\nMESAJ DB \'Linux\'',
    notes: 'x86-64 programları normalde SYSCALL komutunu kullanır.',
  },
];

/** 21 → "21h" */
export function formatVector(num: number): string {
  return `${num.toString(16).toUpperCase().padStart(2, '0')}h`;
}

/** Listede benzersiz kimlik (10h–12h hem istisna hem BIOS olarak geçer). */
export function interruptKey(i: InterruptDetail): string {
  return `${i.category}-${formatVector(i.num)}`;
}
