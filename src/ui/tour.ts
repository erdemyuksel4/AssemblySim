/**
 * Tanıtım turu (spotlight): sayfa bulanıklaşır, sırayla her düğme/panelin
 * üzerindeki bulanıklık kalkar ve yanında ne işe yaradığı anlatılır.
 * Ekranda görünmeyen (kapatılmış widget, gizli kenar çubuğu vb.) adımlar atlanır.
 * Klavye: → / Enter ileri, ← geri, Esc turu bitirir.
 */

interface TourStep {
  /** Sırayla denenir; görünür olan ilk öğe hedef alınır. */
  target: string[];
  title: string;
  text: string;
}

const STEPS: TourStep[] = [
  {
    target: ['#btn-menu-project'],
    title: 'Proje menüsü',
    text: 'Yeni proje oluşturun, kayıtlı projelerinizi açın, kodunuzu kısa bir paylaşım bağlantısıyla gönderin ya da projeyi .json olarak dışa/içe aktarın.',
  },
  {
    target: ['#btn-menu-view'],
    title: 'Görünüm',
    text: 'Konsol ve dosya gezginini açıp kapatın, CRT ekranını editör sekmesine taşıyın ve hazır IDE düzenlerinden birini seçin.',
  },
  {
    target: ['#workspace-sidebar .sidebar-section-header', '#workspace-sidebar'],
    title: 'Proje dosyaları',
    text: 'Projedeki .asm dosyaları burada. + ile yeni dosya ekleyin, adını değiştirmek için çift tıklayın. Değişiklikler tarayıcıda otomatik saklanır.',
  },
  {
    target: ['nav[aria-label="Başvuru"]'],
    title: 'Kılavuz ve örnekler',
    text: 'Komut kılavuzu her komutun ne yaptığını ve hangi bayrakları etkilediğini anlatır; kesme kılavuzu INT servislerini açıklar; Örnekler tek tıkla editöre yüklenen çalışır programlardır.',
  },
  {
    target: ['#editor-container'],
    title: 'Kod editörü',
    text: 'Assembly kodunuzu buraya yazın. Sözdizimi renklendirilir, hatalı satırlar işaretlenir. Satır numarasına tıklayarak breakpoint (kırmızı nokta) koyabilirsiniz.',
  },
  {
    target: ['#btn-compile'],
    title: 'Derle',
    text: 'Kodu gerçek makine koduna çevirir ve belleğe yükler. Hata varsa satır numarasıyla birlikte Türkçe açıklaması konsola yazılır.',
  },
  {
    target: ['#btn-run'],
    title: 'Çalıştır  (F5)',
    text: 'Programı seçili hızda çalıştırır; bir breakpoint\'e ya da programın sonuna gelince durur. Çalışırken tekrar basmak programı durdurur.',
  },
  {
    target: ['#btn-next'],
    title: 'Bir adım  (F10)',
    text: 'Yalnızca sıradaki tek komutu çalıştırır. Her adımda hangi yazmacın, bayrağın ve bellek hücresinin değiştiğini görmenin en iyi yolu budur.',
  },
  {
    target: ['#btn-step-back'],
    title: 'Geri adım',
    text: 'Son çalıştırılan komutu geri alır: yazmaçlar, bayraklar ve bellek bir önceki haline döner. Bir hatayı bulmak için ileri-geri gidebilirsiniz.',
  },
  {
    target: ['#btn-reset'],
    title: 'Sıfırla',
    text: 'İşlemciyi başlangıç durumuna döndürür ve programı en baştan çalıştırmaya hazırlar.',
  },
  {
    target: ['.speed-level-group'],
    title: 'Çalışma hızı',
    text: 'Saniyede yarım adımdan bilgisayarın verebileceği en yüksek hıza kadar ayarlayın. Yavaş hızda program akışını gözle takip edebilirsiniz.',
  },
  {
    target: ['.format-switch-group'],
    title: 'Sayı biçimi',
    text: 'Yazmaç ve bellek değerlerini onaltılık (hex), onluk ya da ikilik olarak gösterir.',
  },
  {
    target: ['#ide-widget-registers'],
    title: 'Yazmaçlar ve bayraklar',
    text: 'AX, BX, CX, DX, segment yazmaçları, IP ve SP ile CF, ZF, SF, OF gibi bayraklar. Son komutta değişenler vurgulanır.',
  },
  {
    target: ['#ide-widget-memory'],
    title: 'Bellek',
    text: 'Belleği bayt bayt inceleyin; başlangıç adresini yazıp gidin. ⋮ menüsünden IVT, BDA, VRAM ve ROM BIOS bölgelerini ayıran görünüm seviyesini seçebilirsiniz.',
  },
  {
    target: ['#ide-widget-console'],
    title: 'CRT ekran ve konsol',
    text: 'CRT sekmesi programın ekran çıktısıdır (INT 10h / INT 21h, B800h video belleği). Klavye girişi için ekrana tıklayın. Konsol sekmesinde derleme ve çalışma mesajları yer alır.',
  },
  {
    target: ['#ide-widget-memory .ide-widget-header', '.ide-widget-header'],
    title: 'Paneller taşınabilir',
    text: 'Her panelin başlığından tutup sürükleyerek yerini değiştirin. Sağdaki düğmelerle küçültün ya da kapatın; ⋮ menüsü panelin modlarını içerir.',
  },
  {
    target: ['#bottom-cpu-btn', '#bottom-cpu-wrap'],
    title: 'İşlemci nesli',
    text: '8086\'dan x86-64\'e kadar nesil seçin. Seçilen nesilde bulunmayan komut ve yazmaçlar derleyici tarafından reddedilir; böylece nesiller arasındaki farkları görürsünüz.',
  },
  {
    target: ['#bottom-syntax-btn', '#bottom-syntax-wrap'],
    title: 'Sözdizimi',
    text: 'MASM, TASM, NASM veya GAS. Kodunuz başka bir sözdizimine benziyorsa alt çubukta uyarı çıkar.',
  },
  {
    target: ['#bottom-tools-btn'],
    title: 'Donanım araçları',
    text: 'FPU (kayan nokta) ve SIMD panellerini, FPU yardımcı işlemcisini buradan açıp kapatın.',
  },
  {
    target: ['#btn-theme-toggle'],
    title: 'Tema',
    text: 'Koyu ve açık tema arasında geçiş yapın.',
  },
  {
    target: ['#btn-show-welcome'],
    title: 'Tur bitti 🎉',
    text: 'Özellik tanıtımına ve bu tura istediğiniz zaman buradan dönebilirsiniz. İyi kodlamalar!',
  },
];

const PAD = 6;
const POP_GAP = 12;

let active: Tour | null = null;

export interface TourOptions {
  /** Tur başlamadan önce (ör. kılavuz açıksa editöre dön). */
  onBeforeStart?: () => void;
}

export function startTour(options: TourOptions = {}): void {
  active?.end();
  options.onBeforeStart?.();
  document.querySelectorAll('.topbar-modal-overlay').forEach(el => el.remove());
  active = new Tour();
}

export function isTourActive(): boolean {
  return active !== null;
}

function findTarget(step: TourStep): HTMLElement | null {
  for (const sel of step.target) {
    for (const el of Array.from(document.querySelectorAll<HTMLElement>(sel))) {
      const r = el.getBoundingClientRect();
      if (r.width > 0 && r.height > 0 && getComputedStyle(el).visibility !== 'hidden') return el;
    }
  }
  return null;
}

class Tour {
  private root: HTMLElement;
  private shades: HTMLElement[];
  private ring: HTMLElement;
  private pop: HTMLElement;
  private steps: TourStep[];
  private index = 0;
  private target: HTMLElement | null = null;
  private raf = 0;
  private readonly onKey = (e: KeyboardEvent) => this.handleKey(e);
  private readonly onReflow = () => this.schedulePosition();

  constructor() {
    // Görünmeyen adımları baştan ele (ör. kapatılmış widget'lar).
    this.steps = STEPS.filter(s => findTarget(s) !== null);

    this.root = document.createElement('div');
    this.root.className = 'tour-root';
    this.root.setAttribute('role', 'dialog');
    this.root.setAttribute('aria-modal', 'true');
    this.root.setAttribute('aria-labelledby', 'tour-pop-title');

    this.shades = ['top', 'bottom', 'left', 'right'].map(side => {
      const d = document.createElement('div');
      d.className = `tour-shade tour-shade-${side}`;
      this.root.appendChild(d);
      return d;
    });

    // Delik bölgesi: hedef görünür ama tıklanamaz (tur sırasında yanlışlıkla çalıştırmasın).
    const holeBlocker = document.createElement('div');
    holeBlocker.className = 'tour-hole-blocker';
    this.root.appendChild(holeBlocker);

    this.ring = document.createElement('div');
    this.ring.className = 'tour-ring';
    this.root.appendChild(this.ring);

    this.pop = document.createElement('div');
    this.pop.className = 'tour-pop';
    this.root.appendChild(this.pop);

    document.body.appendChild(this.root);
    document.body.classList.add('tour-open');

    window.addEventListener('keydown', this.onKey, true);
    window.addEventListener('resize', this.onReflow);
    window.addEventListener('scroll', this.onReflow, true);

    if (this.steps.length === 0) {
      this.end();
      return;
    }
    this.show(0);
  }

  private show(i: number): void {
    this.index = Math.max(0, Math.min(i, this.steps.length - 1));
    const step = this.steps[this.index];
    this.target = findTarget(step);
    if (!this.target) {
      // Tur sırasında kaybolduysa sonrakine geç.
      if (this.index < this.steps.length - 1) this.show(this.index + 1); else this.end();
      return;
    }
    this.target.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'instant' as ScrollBehavior });
    this.renderPop(step);
    this.position();
    this.pop.querySelector<HTMLButtonElement>('.tour-btn-next')?.focus({ preventScroll: true });
  }

  private renderPop(step: TourStep): void {
    const n = this.steps.length;
    const last = this.index === n - 1;
    const dots = this.steps
      .map((_, k) => `<span class="tour-dot ${k === this.index ? 'is-active' : ''} ${k < this.index ? 'is-done' : ''}"></span>`)
      .join('');
    this.pop.innerHTML = `
      <div class="tour-pop-head">
        <span class="tour-pop-count">${this.index + 1} / ${n}</span>
        <button type="button" class="tour-skip">Turu atla ✕</button>
      </div>
      <h4 class="tour-pop-title" id="tour-pop-title">${step.title}</h4>
      <p class="tour-pop-text">${step.text}</p>
      <div class="tour-dots" aria-hidden="true">${dots}</div>
      <div class="tour-pop-foot">
        <button type="button" class="topbar-btn topbar-btn-secondary tour-btn-prev" ${this.index === 0 ? 'disabled' : ''}>← Geri</button>
        <button type="button" class="topbar-btn topbar-btn-primary tour-btn-next">${last ? 'Bitir' : 'İleri →'}</button>
      </div>
    `;
    this.pop.querySelector('.tour-skip')?.addEventListener('click', () => this.end());
    this.pop.querySelector('.tour-btn-prev')?.addEventListener('click', () => this.prev());
    this.pop.querySelector('.tour-btn-next')?.addEventListener('click', () => this.next());
  }

  private next(): void {
    if (this.index >= this.steps.length - 1) this.end(); else this.show(this.index + 1);
  }

  private prev(): void {
    if (this.index > 0) this.show(this.index - 1);
  }

  private handleKey(e: KeyboardEvent): void {
    const handled = ['Escape', 'ArrowRight', 'ArrowLeft', 'Enter', 'F5', 'F10'];
    if (!handled.includes(e.key)) return;
    // Uygulamanın kısayolları (F5 çalıştır, Esc vb.) tur sırasında tetiklenmesin.
    e.preventDefault();
    e.stopImmediatePropagation();
    if (e.key === 'Escape') this.end();
    else if (e.key === 'ArrowRight' || e.key === 'Enter') this.next();
    else if (e.key === 'ArrowLeft') this.prev();
  }

  private schedulePosition(): void {
    cancelAnimationFrame(this.raf);
    this.raf = requestAnimationFrame(() => this.position());
  }

  private position(): void {
    if (!this.target) return;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const r = this.target.getBoundingClientRect();
    const x = Math.max(0, r.left - PAD);
    const y = Math.max(0, r.top - PAD);
    const right = Math.min(vw, r.right + PAD);
    const bottom = Math.min(vh, r.bottom + PAD);
    const w = Math.max(0, right - x);
    const h = Math.max(0, bottom - y);

    const [top, bot, left, rgt] = this.shades;
    Object.assign(top.style, { left: '0px', top: '0px', width: `${vw}px`, height: `${y}px` });
    Object.assign(bot.style, { left: '0px', top: `${bottom}px`, width: `${vw}px`, height: `${Math.max(0, vh - bottom)}px` });
    Object.assign(left.style, { left: '0px', top: `${y}px`, width: `${x}px`, height: `${h}px` });
    Object.assign(rgt.style, { left: `${right}px`, top: `${y}px`, width: `${Math.max(0, vw - right)}px`, height: `${h}px` });

    const box = { left: `${x}px`, top: `${y}px`, width: `${w}px`, height: `${h}px` };
    Object.assign(this.ring.style, box);
    Object.assign((this.root.querySelector('.tour-hole-blocker') as HTMLElement).style, box);

    // Açıklama kutusu: altta → üstte → sağda → solda; sığmazsa hedefin içinde alta.
    const pw = this.pop.offsetWidth;
    const ph = this.pop.offsetHeight;
    const clampX = (v: number) => Math.min(Math.max(8, v), vw - pw - 8);
    const clampY = (v: number) => Math.min(Math.max(8, v), vh - ph - 8);
    const cx = x + w / 2 - pw / 2;
    const cy = y + h / 2 - ph / 2;
    let px: number;
    let py: number;
    if (vh - bottom >= ph + POP_GAP + 8) { px = clampX(cx); py = bottom + POP_GAP; }
    else if (y >= ph + POP_GAP + 8) { px = clampX(cx); py = y - POP_GAP - ph; }
    else if (vw - right >= pw + POP_GAP + 8) { px = right + POP_GAP; py = clampY(cy); }
    else if (x >= pw + POP_GAP + 8) { px = x - POP_GAP - pw; py = clampY(cy); }
    else { px = clampX(cx); py = clampY(bottom - ph - 16); }
    this.pop.style.left = `${px}px`;
    this.pop.style.top = `${py}px`;
  }

  end(): void {
    cancelAnimationFrame(this.raf);
    window.removeEventListener('keydown', this.onKey, true);
    window.removeEventListener('resize', this.onReflow);
    window.removeEventListener('scroll', this.onReflow, true);
    this.root.remove();
    document.body.classList.remove('tour-open');
    if (active === this) active = null;
  }
}
