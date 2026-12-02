/**
 * "Örnekler" bölümü: belli başlı işlemlerin baştan sona çalışan örnek programları.
 * Tüm programlar 16-bit gerçek mod (8086) ve MASM sözdizimindedir;
 * tests/reference_examples.test.ts her birini derleyip CPU'da çalıştırır.
 */

export type ExampleCategory = 'basics' | 'string' | 'io' | 'keyboard' | 'screen' | 'interrupts';

export const EXAMPLE_CATEGORIES: ReadonlyArray<{ id: ExampleCategory | 'all'; label: string }> = [
  { id: 'all', label: 'Tümü' },
  { id: 'basics', label: 'Temeller' },
  { id: 'string', label: 'Dizi (String)' },
  { id: 'io', label: 'IN / OUT (Port)' },
  { id: 'keyboard', label: 'Klavye' },
  { id: 'screen', label: 'Ekran' },
  { id: 'interrupts', label: 'Kesmeler' },
];

export interface CodeExample {
  id: string;
  category: ExampleCategory;
  title: string;
  summary: string;
  /** "Nasıl çalışır?" maddeleri. */
  steps: string[];
  code: string;
  /** Program tuş bekliyorsa kullanıcıya gösterilecek ipucu. */
  keyboardHint?: string;
}

export const CODE_EXAMPLES: CodeExample[] = [
  // ------------------------------------------------------------------ Temeller
  {
    id: 'merhaba',
    category: 'basics',
    title: 'Ekrana metin yazdırma',
    summary: 'DOS servisi INT 21h AH=09h ile \'$\' ile biten bir metni ekrana basar.',
    steps: [
      'Metin veri alanında tanımlanır ve sonuna \'$\' konur (bitiş işareti).',
      'DX yazmacına metnin offset adresi, AH yazmacına servis numarası (09H) yüklenir.',
      'INT 21H metni imlecin olduğu yerden yazar; 13,10 yeni satıra geçer.',
    ],
    code: `ORG 100H

START:
    MOV DX, OFFSET MESAJ
    MOV AH, 09H         ; '$' ile biten metni yaz
    INT 21H
    HLT

MESAJ DB 'Merhaba Dunya!', 13, 10, '$'`,
  },
  {
    id: 'dizi-toplam',
    category: 'basics',
    title: 'LOOP ile dizi elemanlarını toplama',
    summary: 'CX sayaç, SI indeks olarak kullanılarak bir bayt dizisinin toplamı bulunur.',
    steps: [
      'CX eleman sayısını, SI dizinin başlangıç adresini tutar.',
      'Her turda [SI] AX\'e eklenir; 8-bit toplamda taşan eldeler ADC AH, 0 ile AH\'ye aktarılır.',
      'LOOP CX\'i bir azaltır ve sıfır değilse etikete geri döner.',
    ],
    code: `ORG 100H

START:
    MOV SI, OFFSET DIZI
    MOV CX, 5           ; eleman sayisi
    XOR AX, AX          ; toplam = 0
TOPLA:
    ADD AL, [SI]
    ADC AH, 0           ; eldeyi ust bayta aktar
    INC SI
    LOOP TOPLA
    MOV [TOPLAM], AX      ; sonuc: 900
    HLT

DIZI   DB 100, 150, 200, 250, 200
TOPLAM DW 0`,
  },
  {
    id: 'sayi-yazdir',
    category: 'basics',
    title: 'Sayıyı onluk olarak ekrana yazma',
    summary: 'AX içindeki sayı 10\'a bölünerek basamaklarına ayrılır ve karakter karakter yazılır.',
    steps: [
      'DIV BX ile sayı 10\'a bölünür; kalan (DX) en sağdaki basamaktır.',
      'Basamaklar ters sırayla çıktığı için yığına atılır.',
      'Yığından çekilen her basamağa \'0\' eklenerek ASCII karaktere çevrilir ve INT 21h AH=02h ile yazılır.',
    ],
    code: `ORG 100H

START:
    MOV AX, 12345
    CALL SAYI_YAZ
    HLT

SAYI_YAZ PROC
    MOV BX, 10
    XOR CX, CX          ; basamak sayaci
AYIR:
    XOR DX, DX          ; DIV oncesi DX sifirlanmali
    DIV BX              ; AX = bolum, DX = kalan
    PUSH DX
    INC CX
    CMP AX, 0
    JNE AYIR
BAS:
    POP DX
    ADD DL, '0'
    MOV AH, 02H         ; DL'deki karakteri yaz
    INT 21H
    LOOP BAS
    RET
SAYI_YAZ ENDP`,
  },

  // ------------------------------------------------------------------ String
  {
    id: 'str-kopyala',
    category: 'string',
    title: 'String kopyalama (REP MOVSB)',
    summary: 'DS:SI\'deki metin ES:DI adresine tek komutla kopyalanır.',
    steps: [
      'Dizi komutları kaynak için DS:SI, hedef için ES:DI kullanır; bu yüzden ES = DS yapılır.',
      'CLD ile yön ileri seçilir (SI ve DI artar).',
      'REP, CX sıfır olana kadar MOVSB\'yi tekrarlar.',
    ],
    code: `ORG 100H

START:
    MOV AX, CS
    MOV DS, AX
    MOV ES, AX          ; hedef segment ES

    MOV SI, OFFSET KAYNAK
    MOV DI, OFFSET HEDEF
    MOV CX, 8           ; 'ASSEMBLY' = 8 karakter
    CLD                 ; ileri yon
    REP MOVSB

    MOV DX, OFFSET HEDEF
    MOV AH, 09H
    INT 21H
    HLT

KAYNAK DB 'ASSEMBLY'
HEDEF  DB 8 DUP(?), '$'`,
  },
  {
    id: 'str-uzunluk',
    category: 'string',
    title: 'String uzunluğu bulma (REPNE SCASB)',
    summary: '\'$\' karakteri aranarak metnin uzunluğu hesaplanır.',
    steps: [
      'SCASB, AL ile ES:DI\'deki baytı karşılaştırır ve DI\'yi ilerletir.',
      'CX en büyük değerle (0FFFFH) başlar; REPNE eşleşme bulunana kadar tarar.',
      'Taranan bayt sayısı 0FFFFH - CX\'tir; \'$\' hariç uzunluk için 1 çıkarılır.',
    ],
    code: `ORG 100H

START:
    MOV AX, CS
    MOV ES, AX
    MOV DI, OFFSET METIN
    MOV AL, '$'         ; aranan karakter
    MOV CX, 0FFFFH
    CLD
    REPNE SCASB

    MOV AX, 0FFFFH
    SUB AX, CX          ; taranan bayt sayisi
    DEC AX              ; '$' sayilmaz
    MOV [UZUNLUK], AX     ; sonuc: 10
    HLT

METIN   DB 'MIKROISLEM$'
UZUNLUK DW 0`,
  },
  {
    id: 'str-karsilastir',
    category: 'string',
    title: 'İki stringi karşılaştırma (REPE CMPSB)',
    summary: 'İki metin eşit olduğu sürece karşılaştırılır; sonuç ekrana yazılır.',
    steps: [
      'CMPSB, DS:SI ile ES:DI baytlarını karşılaştırıp bayrakları günceller.',
      'REPE, baytlar eşit olduğu ve CX sıfır olmadığı sürece devam eder.',
      'Döngü bitince ZF=1 ise tüm baytlar eşittir, ZF=0 ise bir fark bulunmuştur.',
    ],
    code: `ORG 100H

START:
    MOV AX, CS
    MOV DS, AX
    MOV ES, AX
    MOV SI, OFFSET BIR
    MOV DI, OFFSET IKI
    MOV CX, 5
    CLD
    REPE CMPSB
    JE ESIT

    MOV DX, OFFSET FARKLI_M
    JMP YAZ
ESIT:
    MOV DX, OFFSET ESIT_M
YAZ:
    MOV AH, 09H
    INT 21H
    HLT

BIR      DB 'KALEM'
IKI      DB 'KALEM'
ESIT_M   DB 'Metinler ESIT$'
FARKLI_M DB 'Metinler FARKLI$'`,
  },
  {
    id: 'str-buyuk-harf',
    category: 'string',
    title: 'Küçük harfi büyüğe çevirme (LODSB / STOSB)',
    summary: 'Metin bayt bayt okunur, küçük harfler büyütülür ve yerine yazılır.',
    steps: [
      'LODSB: AL = DS:[SI], SI artar.  STOSB: ES:[DI] = AL, DI artar.',
      'Karakter \'a\'–\'z\' aralığındaysa 20H çıkarılarak büyük harfe çevrilir.',
      '\'$\' görülünce döngü biter.',
    ],
    code: `ORG 100H

START:
    MOV AX, CS
    MOV DS, AX
    MOV ES, AX
    MOV SI, OFFSET METIN
    MOV DI, SI          ; ayni yere yaz
    CLD
SONRAKI:
    LODSB
    CMP AL, '$'
    JE BITTI
    CMP AL, 'a'
    JB SAKLA
    CMP AL, 'z'
    JA SAKLA
    SUB AL, 20H
SAKLA:
    STOSB
    JMP SONRAKI
BITTI:
    MOV DX, OFFSET METIN
    MOV AH, 09H
    INT 21H
    HLT

METIN DB 'merhaba 8086$'`,
  },
  {
    id: 'str-ters',
    category: 'string',
    title: 'Stringi ters çevirme',
    summary: 'SI baştan, DI sondan ilerleyerek karakterler yer değiştirir.',
    steps: [
      'SI ilk karaktere, DI son karaktere ayarlanır.',
      'İki bayt AL ve AH üzerinden XCHG mantığıyla takas edilir.',
      'SI >= DI olduğunda metnin ortasına gelinmiştir.',
    ],
    code: `ORG 100H

START:
    MOV SI, OFFSET METIN
    MOV DI, SI
    ADD DI, 5           ; son karakter (uzunluk - 1)
TAKAS:
    CMP SI, DI
    JAE BITTI
    MOV AL, [SI]
    MOV AH, [DI]
    MOV [SI], AH
    MOV [DI], AL
    INC SI
    DEC DI
    JMP TAKAS
BITTI:
    MOV DX, OFFSET METIN
    MOV AH, 09H
    INT 21H
    HLT

METIN DB 'KITAP!$'`,
  },

  // ------------------------------------------------------------------ IN / OUT
  {
    id: 'io-temel',
    category: 'io',
    title: 'Porta yazma ve porttan okuma',
    summary: 'Sabit port ve DX ile dolaylı port erişiminin iki biçimi gösterilir.',
    steps: [
      'Veri her zaman AL / AX üzerinden gider ve gelir.',
      '0–255 arası portlar komuta doğrudan yazılır (OUT 80H, AL).',
      '255\'ten büyük portlar için numara DX\'e yüklenir (OUT DX, AL).',
      'Her OUT işlemi konsol günlüğünde port ve değer olarak görünür.',
    ],
    code: `ORG 100H

START:
    ; 8-bit port numarasi
    MOV AL, 55H
    OUT 80H, AL
    XOR AL, AL
    IN AL, 80H          ; AL = 55H
    MOV BL, AL

    ; 16-bit port numarasi DX ile
    MOV DX, 0300H
    MOV AX, 1234H
    OUT DX, AX          ; 300H = 34H, 301H = 12H
    XOR AX, AX
    IN AX, DX           ; AX = 1234H
    HLT`,
  },
  {
    id: 'io-pic',
    category: 'io',
    title: 'Kesme maskesini okuma ve değiştirme (port 21h)',
    summary: '8259 PIC maske yazmacında "oku – değiştir – yaz" yöntemi uygulanır.',
    steps: [
      'Port 21H\'de her bit bir IRQ hattıdır: bit 0 = zamanlayıcı, bit 1 = klavye. 1 = kapalı.',
      'Önce mevcut maske okunur, yalnızca istenen bit OR ile set veya AND ile temizlenir.',
      'Diğer bitler böylece bozulmaz; iş bitince eski maske geri yüklenir.',
    ],
    code: `ORG 100H

START:
    IN AL, 21H          ; mevcut maske
    MOV BL, AL          ; yedekle

    OR AL, 00000010B    ; bit 1 = 1: klavye IRQ1 kapali
    OUT 21H, AL
    IN AL, 21H
    MOV BH, AL          ; kontrol icin oku

    MOV AL, BL
    OUT 21H, AL         ; eski maskeyi geri yukle
    HLT`,
  },
  {
    id: 'io-hoparlor',
    category: 'io',
    title: 'Hoparlör: 8253 zamanlayıcı ve port 61h',
    summary: 'Zamanlayıcının 2. kanalı frekansa ayarlanır, hoparlör kapısı açılıp kapatılır.',
    steps: [
      'Port 43H\'e 0B6H yazılarak kanal 2 kare dalga moduna alınır.',
      'Bölen değeri 1193180 / frekans\'tır; önce düşük, sonra yüksek bayt port 42H\'ye yazılır.',
      'Port 61H\'nin 0. ve 1. bitleri 1 yapılınca hoparlör açılır, 0 yapılınca kapanır.',
      'Simülatör ses çalmaz; port yazmalarını konsol günlüğünden izleyin.',
    ],
    code: `ORG 100H

START:
    MOV AL, 0B6H        ; kanal 2, kare dalga
    OUT 43H, AL

    MOV AX, 2712        ; 1193180 / 440 Hz
    OUT 42H, AL         ; dusuk bayt
    MOV AL, AH
    OUT 42H, AL         ; yuksek bayt

    IN AL, 61H
    OR AL, 03H          ; hoparlor ac
    OUT 61H, AL

    MOV CX, 100
BEKLE:
    LOOP BEKLE

    IN AL, 61H
    AND AL, 0FCH        ; hoparlor kapat
    OUT 61H, AL
    HLT`,
  },

  // ------------------------------------------------------------------ Klavye
  {
    id: 'kbd-int16',
    category: 'keyboard',
    title: 'Tuş bekleme ve yankılama (INT 16h)',
    summary: 'BIOS ile tuş okunur ve ekrana yazılır; ESC basılınca program biter.',
    steps: [
      'INT 16h AH=00h bir tuş basılana kadar bekler: AL = ASCII, AH = scancode.',
      'AL = 27 (ESC) ise döngüden çıkılır.',
      'Karakter INT 10h AH=0Eh (teletype) ile ekrana yazılır.',
    ],
    keyboardHint: 'Çalıştırın, CRT ekranına tıklayın ve yazın. ESC ile bitirin.',
    code: `ORG 100H

START:
OKU:
    MOV AH, 00H
    INT 16H             ; tus bekle
    CMP AL, 27          ; ESC?
    JE BITTI
    MOV AH, 0EH
    INT 10H             ; ekrana yaz
    JMP OKU
BITTI:
    HLT`,
  },
  {
    id: 'kbd-yokla',
    category: 'keyboard',
    title: 'Beklemeden tuş kontrolü (AH=01h)',
    summary: 'Program çalışmaya devam ederken tuş basılıp basılmadığı yoklanır (oyun döngüsü kalıbı).',
    steps: [
      'INT 16h AH=01h beklemez: tuş yoksa ZF=1, varsa ZF=0 döner (tuşu tamponda bırakır).',
      'Tuş yokken sayaç artırılır; yani program kendi işini yapmayı sürdürür.',
      'Tuş varsa AH=00h ile tampondan alınır.',
    ],
    keyboardHint: 'Çalıştırın, CRT ekranına tıklayıp herhangi bir tuşa basın.',
    code: `ORG 100H

START:
    XOR BX, BX          ; dongu sayaci
DONGU:
    INC BX
    MOV AH, 01H
    INT 16H             ; tus var mi?
    JZ DONGU            ; ZF=1: yok, devam et

    MOV AH, 00H
    INT 16H             ; tusu tampondan al
    MOV [TUS], AL
    HLT

TUS DB 0`,
  },
  {
    id: 'kbd-oklar',
    category: 'keyboard',
    title: 'Ok tuşlarıyla karakter hareket ettirme',
    summary: 'Ok tuşlarının ASCII karşılığı yoktur; AH\'deki scancode ile ayırt edilir.',
    steps: [
      'Genişletilmiş tuşlarda AL = 0, AH = scancode: sol 4Bh, sağ 4Dh, yukarı 48h, aşağı 50h.',
      'Karakter doğrudan video belleğine (B800h) yazılır: offset = (satır × 80 + sütun) × 2.',
      'Hareketten önce eski konuma boşluk yazılır. ESC ile çıkılır.',
    ],
    keyboardHint: 'Çalıştırın, CRT ekranına tıklayın; ok tuşlarıyla gezdirin, ESC ile bitirin.',
    code: `ORG 100H

START:
    MOV AX, 0003H
    INT 10H             ; ekrani temizle
    MOV AX, 0B800H
    MOV ES, AX
CIZ:
    CALL KONUM
    MOV WORD PTR ES:[DI], 0E40H   ; sari '@'

    MOV AH, 00H
    INT 16H
    CMP AL, 27
    JE BITTI

    PUSH AX
    CALL KONUM
    MOV WORD PTR ES:[DI], 0720H   ; eskisini sil
    POP AX

    CMP AH, 4BH
    JNE SAG_MI
    CMP BYTE PTR [SUTUN], 0
    JE CIZ
    DEC BYTE PTR [SUTUN]
    JMP CIZ
SAG_MI:
    CMP AH, 4DH
    JNE YUKARI_MI
    CMP BYTE PTR [SUTUN], 79
    JE CIZ
    INC BYTE PTR [SUTUN]
    JMP CIZ
YUKARI_MI:
    CMP AH, 48H
    JNE ASAGI_MI
    CMP BYTE PTR [SATIR], 0
    JE CIZ
    DEC BYTE PTR [SATIR]
    JMP CIZ
ASAGI_MI:
    CMP AH, 50H
    JNE CIZ
    CMP BYTE PTR [SATIR], 24
    JE CIZ
    INC BYTE PTR [SATIR]
    JMP CIZ
BITTI:
    HLT

; DI = (SATIR * 80 + SUTUN) * 2
KONUM PROC
    MOV AL, [SATIR]
    MOV BL, 80
    MUL BL
    ADD AL, [SUTUN]
    ADC AH, 0
    SHL AX, 1
    MOV DI, AX
    RET
KONUM ENDP

SATIR DB 12
SUTUN DB 40`,
  },
  {
    id: 'kbd-satir',
    category: 'keyboard',
    title: 'Enter\'a kadar satır okuma',
    summary: 'INT 21h AH=01h ile karakterler diziye toplanır, Enter gelince geri yazdırılır.',
    steps: [
      'AH=01h bir karakter okur, ekrana yankılar ve AL\'de döndürür.',
      'AL = 13 (Enter) ise okuma biter; aksi halde karakter tampona yazılır.',
      'Sona \'$\' eklenerek metin AH=09h ile yazdırılır.',
    ],
    keyboardHint: 'Çalıştırın, CRT ekranına tıklayın, adınızı yazıp Enter\'a basın.',
    code: `ORG 100H

START:
    MOV SI, OFFSET TAMPON
    MOV CX, 20          ; en fazla 20 karakter
OKU:
    MOV AH, 01H
    INT 21H
    CMP AL, 13          ; Enter?
    JE BITTI
    MOV [SI], AL
    INC SI
    LOOP OKU
BITTI:
    MOV BYTE PTR [SI], '$'
    MOV DX, OFFSET SATIR_SONU
    MOV AH, 09H
    INT 21H
    MOV DX, OFFSET TAMPON
    INT 21H
    HLT

SATIR_SONU DB 13, 10, 'Yazdiginiz: $'
TAMPON     DB 21 DUP(0)`,
  },
  {
    id: 'kbd-int09',
    category: 'keyboard',
    title: 'Kendi klavye kesme rutininiz (INT 09h, port 60h)',
    summary: 'Donanım kesmesi yakalanır, scancode porttan okunur ve PIC\'e EOI gönderilir.',
    steps: [
      'IVT\'de INT 09h vektörü 0000:0024h adresindedir; CLI ile kesmeler kapatılıp yeni adres yazılır.',
      'Rutin IN AL, 60H ile scancode\'u okur. Bit 7 = 1 ise tuş bırakılmıştır.',
      'OUT 20H, AL (AL=20H) ile "kesme bitti" (EOI) bildirilmezse yeni tuş kesmesi gelmez.',
      'Rutin IRET ile biter; çıkarken eski vektör geri yüklenir. ESC (scancode 01h) programı bitirir.',
    ],
    keyboardHint: 'Çalıştırın, CRT ekranına tıklayıp tuşlara basın; ESC ile bitirin.',
    code: `ORG 100H

START:
    CLI
    XOR AX, AX
    MOV ES, AX
    MOV AX, ES:[24H]    ; eski vektoru yedekle
    MOV [ESKI_IP], AX
    MOV AX, ES:[26H]
    MOV [ESKI_CS], AX
    MOV WORD PTR ES:[24H], OFFSET KLAVYE
    MOV ES:[26H], CS
    STI

BEKLE:
    CMP BYTE PTR [SON_KOD], 01H    ; ESC basildi mi?
    JNE BEKLE

    CLI
    MOV AX, [ESKI_IP]
    MOV ES:[24H], AX
    MOV AX, [ESKI_CS]
    MOV ES:[26H], AX
    STI
    HLT

KLAVYE:
    PUSH AX
    IN AL, 60H          ; scancode
    TEST AL, 80H        ; birakma kodu mu?
    JNZ EOI
    MOV [SON_KOD], AL
    INC BYTE PTR [SAYAC]
EOI:
    MOV AL, 20H
    OUT 20H, AL         ; kesme bitti
    POP AX
    IRET

SON_KOD DB 0
SAYAC   DB 0
ESKI_IP DW 0
ESKI_CS DW 0`,
  },

  // ------------------------------------------------------------------ Ekran
  {
    id: 'ekran-imlec',
    category: 'screen',
    title: 'İmleç konumlandırma ve renkli yazı (INT 10h)',
    summary: 'Ekran temizlenir, imleç taşınır ve renkli karakterler yazılır.',
    steps: [
      'AH=00h, AL=03h: 80×25 metin modu (ekranı temizler).',
      'AH=02h: imleci DH=satır, DL=sütun konumuna taşır.',
      'AH=09h: AL karakterini BL renginde CX kez yazar (imleç ilerlemez).',
    ],
    code: `ORG 100H

START:
    MOV AX, 0003H
    INT 10H

    MOV AH, 02H
    MOV BH, 0
    MOV DH, 10          ; satir
    MOV DL, 30          ; sutun
    INT 10H

    MOV AH, 09H
    MOV AL, '*'
    MOV BL, 1EH         ; mavi zemin, sari yazi
    MOV CX, 20
    INT 10H
    HLT`,
  },
  {
    id: 'ekran-vram',
    category: 'screen',
    title: 'Video belleğine doğrudan yazma (B800h)',
    summary: 'BIOS kullanmadan her karakter ve renk baytı video belleğine yazılır.',
    steps: [
      'Metin modunda her hücre 2 bayttır: karakter + renk niteliği.',
      'ES = B800h yapılır; STOSW ile AL (karakter) ve AH (renk) birlikte yazılır.',
      'REP STOSW tüm ekranı tek renkle doldurur (80 × 25 = 2000 hücre).',
    ],
    code: `ORG 100H

START:
    MOV AX, 0B800H
    MOV ES, AX
    CLD

    XOR DI, DI
    MOV AX, 1F20H       ; mavi zemin, bosluk
    MOV CX, 2000
    REP STOSW           ; ekrani doldur

    MOV SI, OFFSET METIN
    MOV DI, 1988        ; (12 * 80 + 34) * 2
    MOV AH, 1EH         ; sari yazi
YAZ:
    LODSB
    CMP AL, 0
    JE BITTI
    STOSW
    JMP YAZ
BITTI:
    HLT

METIN DB 'VRAM ILE YAZI', 0`,
  },
  {
    id: 'ekran-13h',
    category: 'screen',
    title: 'Grafik modu 13h: dikdörtgen çizme',
    summary: '320×200, 256 renkli modda her bayt bir pikseldir.',
    steps: [
      'INT 10h AX=0013h ile grafik moduna geçilir; video belleği A000h segmentindedir.',
      'Piksel adresi = y × 320 + x.',
      'Her satır REP STOSB ile doldurulur, sonra bir alt satıra (320 bayt) geçilir.',
    ],
    code: `ORG 100H

START:
    MOV AX, 0013H
    INT 10H
    MOV AX, 0A000H
    MOV ES, AX
    CLD

    MOV BX, 16100       ; 50 * 320 + 100: sol ust kose
    MOV DX, 40               ; yukseklik
SATIR:
    MOV DI, BX
    MOV AL, 4                ; renk: kirmizi
    MOV CX, 120              ; genislik
    REP STOSB
    ADD BX, 320
    DEC DX
    JNZ SATIR
    HLT`,
  },

  // ------------------------------------------------------------------ Kesmeler
  {
    id: 'int-ozel',
    category: 'interrupts',
    title: 'Kendi yazılım kesmenizi tanımlama (INT 60h)',
    summary: 'Boş bir vektöre kendi rutininizi bağlayıp INT komutuyla çağırırsınız.',
    steps: [
      'DOS servisi AH=25h: AL numaralı kesme vektörünü DS:DX adresine bağlar.',
      'INT 60H, FLAGS/CS/IP\'yi yığına atıp rutine atlar.',
      'Rutin IRET ile döner.',
    ],
    code: `ORG 100H

START:
    MOV AX, 2560H       ; AH=25H, AL=60H
    MOV DX, OFFSET KARELE
    INT 21H

    MOV BX, 7
    INT 60H             ; AX = BX * BX
    MOV [SONUC], AX       ; 49
    HLT

KARELE:
    PUSH DX
    MOV AX, BX
    MUL BX
    POP DX
    IRET

SONUC DW 0`,
  },
  {
    id: 'int-bolme',
    category: 'interrupts',
    title: 'Sıfıra bölme hatasını yakalama (INT 00h)',
    summary: 'Divide Error vektörü değiştirilerek programın durması engellenir.',
    steps: [
      'DIV bölen sıfırsa veya bölüm sığmazsa işlemci INT 00h üretir.',
      'IVT\'de 0000:0000h adresine kendi rutinimiz yazılır (AH=25h, AL=00h).',
      'Rutin bir hata bayrağı set eder ve IRET ile döner.',
      'Dönüş adresi 8086\'da DIV\'den sonraki komuttur (80286+ gerçek donanımda hatalı komutu gösterir). Bu örneği 16-bit işlemcide çalıştırın.',
    ],
    code: `ORG 100H

START:
    MOV AX, 2500H       ; INT 00H vektorunu degistir
    MOV DX, OFFSET HATA_ISR
    INT 21H

    MOV AX, 100
    MOV BL, 0
    DIV BL              ; sifira bolme -> INT 00H

    CMP BYTE PTR [HATA], 1
    JNE BITTI
    MOV DX, OFFSET MESAJ
    MOV AH, 09H
    INT 21H
BITTI:
    HLT

HATA_ISR:
    MOV BYTE PTR [HATA], 1
    IRET

HATA  DB 0
MESAJ DB 'Sifira bolme yakalandi!$'`,
  },
  {
    id: 'int-zamanlayici',
    category: 'interrupts',
    title: 'Zamanlayıcı kancası (INT 1Ch)',
    summary: 'Saniyede yaklaşık 18,2 kez çağrılan kullanıcı zamanlayıcı kesmesi sayılır.',
    steps: [
      'Donanım zamanlayıcısı (IRQ0 → INT 08h) her tikte INT 1Ch\'yi çağırır.',
      '1Ch vektörüne kendi rutinimiz bağlanır; rutin yalnızca sayacı artırır.',
      'Ana program 18 tik (yaklaşık 1 saniye) bekler. Kesmeler açık olmalıdır (STI).',
    ],
    code: `ORG 100H

START:
    MOV AX, 251CH       ; INT 1CH vektorunu bagla
    MOV DX, OFFSET TIK
    INT 21H
    STI
BEKLE:
    CMP BYTE PTR [SAYAC], 18       ; ~1 saniye
    JB BEKLE
    HLT

TIK:
    INC BYTE PTR [SAYAC]           ; CS=DS (COM programi)
    IRET

SAYAC DB 0`,
  },
];
