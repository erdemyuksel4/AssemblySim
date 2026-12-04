// Arama motorları için komut başına statik HTML sayfaları üretir (build sırasında çalışır).
// Uygulama tek sayfalık olduğundan Google içeriğini göremez; bu sayfalar komut dokümantasyonunu
// (instructionData) taranabilir hale getirir ve her örneği "Simülatörde dene" bağlantısıyla uygulamaya bağlar.
import { INSTRUCTIONS, CATEGORIES, type InstructionDetail } from '../ui/instructionData.js';
import { Assembler } from '../assembler/assembler.js';
import { encodePayloadToPlainShareHash } from '../workspace/shareCodec.js';
import type { CpuArch } from '../cpu/isaSpec.js';

export interface StaticPage {
  /** Site köküne göre yol, ör. "komut/mov/index.html" */
  path: string;
  /** Sitemap için kanonik URL */
  url: string;
  html: string;
}

const CPU_LABEL: Record<CpuArch, string> = {
  '8086': '8086',
  '80186': '80186',
  '80286': '80286',
  '80386': '80386',
  '80486': '80486',
  pentium: 'Pentium',
  x86_64: 'x86-64',
};

const TR_MAP: Record<string, string> = { ç: 'c', ğ: 'g', ı: 'i', ö: 'o', ş: 's', ü: 'u' };

export function slugify(text: string): string {
  return text
    .toLowerCase()
    .replace(/[çğıöşü]/g, (c) => TR_MAP[c] ?? c)
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

function esc(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function cpuOf(inst: InstructionDetail): CpuArch {
  return inst.minCpu ?? '8086';
}

/** Örnek kod tek başına derleniyorsa uygulamada açan paylaşım bağlantısı döner. */
export function tryLinkFor(inst: InstructionDetail, code: string, appUrl: string): string | null {
  if (!code.trim() || code.includes('...')) return null;
  const cpu = cpuOf(inst);
  try {
    const res = Assembler.assemble(code, { cpu });
    if (res.errors.length > 0) return null;
  } catch {
    return null;
  }
  const hash = encodePayloadToPlainShareHash({
    v: 1,
    n: `${inst.opcode} örneği`,
    arch: cpu,
    f: [{ n: 'main.asm', c: `; ${inst.opcode} — ${inst.name}\n${code}\n` }],
  });
  return `${appUrl}?ref=komut${hash}`;
}

function shortDescription(inst: InstructionDetail): string {
  const base = `${inst.opcode} komutu (${CPU_LABEL[cpuOf(inst)]}+ x86 assembly): ${inst.summary}`;
  return base.length > 158 ? base.slice(0, 155).replace(/\s+\S*$/, '') + '…' : base;
}

const PAGE_CSS = `
:root{color-scheme:dark light}
body{margin:0;font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;line-height:1.6;background:#0f172a;color:#e2e8f0}
a{color:#7dd3fc}
header,main,footer{max-width:820px;margin:0 auto;padding:0 18px}
header{padding-top:20px;font-size:14px}
h1{font-size:30px;margin:18px 0 4px}
h2{font-size:20px;margin-top:32px;border-bottom:1px solid #334155;padding-bottom:4px}
h3{font-size:16px;margin:22px 0 6px;font-family:'JetBrains Mono',Consolas,monospace;color:#fbbf24}
.sub{color:#94a3b8;margin:0 0 16px}
.tag{display:inline-block;background:#1e293b;border:1px solid #334155;border-radius:999px;padding:1px 10px;font-size:13px;margin-right:6px}
pre{background:#020617;border:1px solid #334155;border-radius:8px;padding:12px 14px;overflow:auto;font-family:'JetBrains Mono',Consolas,monospace;font-size:14px}
.note{color:#cbd5e1;font-size:14px;border-left:3px solid #38bdf8;padding-left:10px}
.try{display:inline-block;background:#0284c7;color:#fff;text-decoration:none;padding:5px 12px;border-radius:6px;font-size:14px}
.cta{display:inline-block;background:#16a34a;color:#fff;text-decoration:none;padding:10px 18px;border-radius:8px;font-weight:600;margin:12px 0}
ul.grid{list-style:none;padding:0;display:grid;grid-template-columns:repeat(auto-fill,minmax(170px,1fr));gap:6px}
ul.grid a{display:block;background:#1e293b;border-radius:6px;padding:6px 10px;text-decoration:none}
footer{color:#64748b;font-size:13px;padding:32px 18px 40px}
`;

function layout(opts: {
  title: string;
  description: string;
  canonical: string;
  siteUrl: string;
  rootRel: string;
  body: string;
  jsonLd: object[];
}): string {
  return `<!DOCTYPE html>
<html lang="tr">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<title>${esc(opts.title)}</title>
<meta name="description" content="${esc(opts.description)}" />
<meta name="robots" content="index, follow" />
<link rel="canonical" href="${opts.canonical}" />
<meta property="og:type" content="article" />
<meta property="og:site_name" content="AssemblySim" />
<meta property="og:locale" content="tr_TR" />
<meta property="og:url" content="${opts.canonical}" />
<meta property="og:title" content="${esc(opts.title)}" />
<meta property="og:description" content="${esc(opts.description)}" />
<meta property="og:image" content="${opts.siteUrl}og-image.png" />
<meta name="twitter:card" content="summary_large_image" />
<link rel="icon" href="${opts.rootRel}favicon.svg" type="image/svg+xml" />
${opts.jsonLd.map((j) => `<script type="application/ld+json">${JSON.stringify(j).replace(/</g, '\\u003c')}</script>`).join('\n')}
<style>${PAGE_CSS}</style>
</head>
<body>
${opts.body}
<footer>AssemblySim — tarayıcıda çalışan ücretsiz 8086 / x86 assembly IDE &amp; simülatör. Kurulum gerektirmez; emu8086'ya web tabanlı alternatif. <a href="https://github.com/erdemyuksel4/AssemblySim">GitHub</a></footer>
</body>
</html>
`;
}

export function generateStaticPages(siteUrl: string): StaticPage[] {
  const appUrl = siteUrl;
  const pages: StaticPage[] = [];
  const used = new Set<string>();
  const entries = INSTRUCTIONS.map((inst) => {
    let slug = slugify(inst.opcode) || 'komut';
    while (used.has(slug)) slug += '-2';
    used.add(slug);
    return { inst, slug };
  });

  const categoryLabel = (id: string) => CATEGORIES.find((c) => c.id === id)?.label ?? id;
  const indexUrl = `${siteUrl}komut/`;

  for (const { inst, slug } of entries) {
    const url = `${siteUrl}komut/${slug}/`;
    const cpu = CPU_LABEL[cpuOf(inst)];
    const title = `${inst.opcode} Komutu — ${inst.name} | x86 Assembly | AssemblySim`;
    const related = entries.filter((e) => e.inst.category === inst.category && e.slug !== slug).slice(0, 12);

    const variations = inst.variations
      .map((v) => {
        const link = tryLinkFor(inst, v.example, appUrl);
        return `<h3>${esc(v.syntax)}</h3>
<p>${esc(v.description)}</p>
<pre><code>${esc(v.example)}</code></pre>
${v.note ? `<p class="note">${esc(v.note)}</p>` : ''}
${link ? `<p><a class="try" href="${esc(link)}" rel="nofollow">▶ Bu örneği simülatörde çalıştır</a></p>` : ''}`;
      })
      .join('\n');

    const body = `<header><a href="../../">AssemblySim</a> › <a href="../">Komut Kılavuzu</a> › ${esc(inst.opcode)}</header>
<main>
<h1>${esc(inst.opcode)} komutu</h1>
<p class="sub">${esc(inst.name)}</p>
<p><span class="tag">${esc(categoryLabel(inst.category))}</span><span class="tag">${esc(cpu)} ve sonrası</span>${inst.removedIn64 ? '<span class="tag">64-bit modda yok</span>' : ''}</p>
<p>${esc(inst.summary)}</p>
<p><strong>Bayraklar:</strong> ${esc(inst.flags)}</p>
${inst.rules ? `<p><strong>Kurallar:</strong> ${esc(inst.rules)}</p>` : ''}
<a class="cta" href="../../?ref=komut">AssemblySim'i aç — ${esc(inst.opcode)} komutunu kendin dene</a>
<h2>Kullanım biçimleri ve örnekler</h2>
${variations}
${related.length ? `<h2>İlgili komutlar</h2>\n<ul class="grid">${related.map((r) => `<li><a href="../${r.slug}/">${esc(r.inst.opcode)}</a></li>`).join('')}</ul>` : ''}
</main>`;

    pages.push({
      path: `komut/${slug}/index.html`,
      url,
      html: layout({
        title,
        description: shortDescription(inst),
        canonical: url,
        siteUrl,
        rootRel: '../../',
        body,
        jsonLd: [
          {
            '@context': 'https://schema.org',
            '@type': 'TechArticle',
            headline: `${inst.opcode} komutu — ${inst.name}`,
            description: inst.summary,
            inLanguage: 'tr',
            url,
            proficiencyLevel: 'Beginner',
            about: 'x86 assembly',
            author: { '@type': 'Person', name: 'Erdem Yüksel' },
            isPartOf: { '@type': 'WebSite', name: 'AssemblySim', url: siteUrl },
          },
          {
            '@context': 'https://schema.org',
            '@type': 'BreadcrumbList',
            itemListElement: [
              { '@type': 'ListItem', position: 1, name: 'AssemblySim', item: siteUrl },
              { '@type': 'ListItem', position: 2, name: 'Komut Kılavuzu', item: indexUrl },
              { '@type': 'ListItem', position: 3, name: inst.opcode, item: url },
            ],
          },
        ],
      }),
    });
  }

  const groups = CATEGORIES.filter((c) => c.id !== 'all')
    .map((c) => ({ label: c.label, items: entries.filter((e) => e.inst.category === c.id) }))
    .filter((g) => g.items.length > 0);

  const indexBody = `<header><a href="../">AssemblySim</a> › Komut Kılavuzu</header>
<main>
<h1>8086 / x86 Assembly Komut Kılavuzu</h1>
<p class="sub">${entries.length} komut ve yönerge: açıklama, etkilenen bayraklar, kurallar ve çalıştırılabilir örnekler.</p>
<p>8086'dan x86-64'e kadar komutların Türkçe açıklamaları. Her örneği tek tıkla tarayıcıdaki AssemblySim simülatöründe açıp adım adım çalıştırabilir, register ve belleği canlı izleyebilirsin.</p>
<a class="cta" href="../?ref=komut-index">Online 8086 simülatörünü aç</a>
${groups
  .map(
    (g) => `<h2>${esc(g.label)}</h2>
<ul class="grid">${g.items.map((e) => `<li><a href="${e.slug}/">${esc(e.inst.opcode)}</a></li>`).join('')}</ul>`
  )
  .join('\n')}
</main>`;

  pages.push({
    path: 'komut/index.html',
    url: indexUrl,
    html: layout({
      title: '8086 Assembly Komutları — Türkçe Komut Kılavuzu | AssemblySim',
      description:
        '8086 ve x86 assembly komutlarının Türkçe açıklamaları: MOV, ADD, MUL, DIV, LOOP, JMP, INT ve daha fazlası. Örnekleri online simülatörde çalıştır.',
      canonical: indexUrl,
      siteUrl,
      rootRel: '../',
      body: indexBody,
      jsonLd: [
        {
          '@context': 'https://schema.org',
          '@type': 'CollectionPage',
          name: '8086 / x86 Assembly Komut Kılavuzu',
          inLanguage: 'tr',
          url: indexUrl,
          isPartOf: { '@type': 'WebSite', name: 'AssemblySim', url: siteUrl },
        },
      ],
    }),
  });

  return pages;
}
