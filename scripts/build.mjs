import fs from 'fs';
import path from 'path';
import { pathToFileURL } from 'url';
import * as esbuild from 'esbuild';

const version = Date.now().toString(36);
const today = new Date().toISOString().slice(0, 10);

// Yayın adresi (GitHub Pages). Özel alan adına geçilirse yalnızca burayı değiştir.
const SITE_URL = 'https://erdemyuksel4.github.io/AssemblySim/';
const TITLE = 'AssemblySim — Online 8086 Assembly IDE & Simülatör';
const DESCRIPTION =
  'Tarayıcıda çalışan ücretsiz 8086 assembly IDE & simülatörü: yaz, derle, adım adım çalıştır. ' +
  'DOS INT 21h, MASM/NASM ve canlı register/bellek izleme.';
const SOCIAL_DESCRIPTION =
  'Tarayıcıda çalışan ücretsiz 8086 assembly IDE & simülatörü. ' +
  'Kodla, derle, register/bellek ve DOS INT 21h ile çalıştır.';
const FULL_DESCRIPTION =
  'Tarayıcıda çalışan ücretsiz 8086 assembly IDE’si: yaz, derle, adım adım çalıştır. ' +
  'Gerçek makine kodu üreten assembler, register/bellek/stack görselleştirme, DOS INT 21h, ' +
  'MASM/TASM/NASM/GAS sözdizimi ve 8086’dan x86-64’e çok nesilli CPU simülatörü.';
const KEYWORDS = [
  '8086 simülatör', '8086 emulator', 'online assembly', 'assembly IDE', 'x86 assembly',
  'emu8086 alternatifi', 'mikroişlemciler', 'assembler', 'MASM', 'TASM', 'NASM', 'DOS INT 21h',
].join(', ');

const jsonLd = {
  '@context': 'https://schema.org',
  '@type': 'WebApplication',
  name: 'AssemblySim',
  alternateName: '8086 Web Assembly IDE & Simulator',
  url: SITE_URL,
  description: FULL_DESCRIPTION,
  applicationCategory: 'DeveloperApplication',
  applicationSubCategory: 'Assembly IDE / CPU Simulator',
  operatingSystem: 'Any (Web browser)',
  browserRequirements: 'Requires JavaScript. Modern browser (Chrome, Firefox, Edge, Safari).',
  inLanguage: ['tr', 'en'],
  isAccessibleForFree: true,
  offers: { '@type': 'Offer', price: '0', priceCurrency: 'USD' },
  author: { '@type': 'Person', name: 'Erdem Yüksel' },
  sameAs: ['https://github.com/erdemyuksel4/AssemblySim'],
  image: SITE_URL + 'og-image.png',
  screenshot: SITE_URL + 'og-image.png',
  educationalUse: 'Mikroişlemciler / bilgisayar mimarisi dersi',
  featureList: [
    'İki geçişli 8086 assembler (gerçek opcode/ModRM üretimi)',
    '8086, 80186, 80286, 80386, 80486, Pentium ve x86-64 nesilleri',
    'Adım adım çalıştırma, geri adım (Step Back) ve breakpoint',
    'Register, flag, bellek, stack ve CRT/VRAM görselleştirmesi',
    'DOS INT 21h ve BIOS kesmeleri, 8253 PIT, 8255 PPI',
    'x87 FPU, MMX, SSE ve AVX komutları',
    'MASM, TASM, NASM ve GAS sözdizimi',
  ],
};

// JS çalışmayan tarayıcılar ve arama motorları için anlamlı içerik.
// App başlatılınca #app.innerHTML ile değiştirilir.
const seoFallback = `
      <div style="max-width:760px;margin:48px auto;padding:0 16px;font-family:system-ui,sans-serif;line-height:1.6">
        <h1>AssemblySim — Online 8086 Assembly IDE &amp; Simülatör</h1>
        <p>${FULL_DESCRIPTION}</p>
        <h2>Özellikler</h2>
        <ul>
${jsonLd.featureList.map((f) => `          <li>${f}</li>`).join('\n')}
        </ul>
        <h2>Kapsanan Konular</h2>
        <p>Yerleşik komut ve mimari kılavuzu: sayı sistemleri, 8086 segmentasyon ve mimarisi, adresleme modları, yığın (stack) ve prosedürler, aritmetik/mantık komutları, 8255 PPI giriş/çıkış, kesmeler ve IVT, DMA, komut boru hattı (pipeline), önbellek ve RISC/CISC mimarisi.</p>
        <p>Kurulum gerektirmez, verileriniz tarayıcınızda kalır. emu8086'ya tarayıcıda çalışan, ücretsiz bir alternatif.</p>
        <p><a href="./komut/">8086 / x86 assembly komut kılavuzu</a> — MOV, ADD, MUL, DIV, LOOP, JMP, INT ve diğer komutların Türkçe açıklamaları ve çalıştırılabilir örnekleri.</p>
        <noscript><p><strong>AssemblySim'i kullanmak için JavaScript'i etkinleştirin.</strong></p></noscript>
      </div>`;

// Clean HTML template with cache-busting to prevent GitHub Pages / browser stale cache
const htmlContent = `<!DOCTYPE html>
<html lang="tr">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <meta http-equiv="Cache-Control" content="no-cache, no-store, must-revalidate" />
    <meta http-equiv="Pragma" content="no-cache" />
    <meta http-equiv="Expires" content="0" />
    <title>${TITLE}</title>
    <meta name="description" content="${DESCRIPTION}" />
    <meta name="keywords" content="${KEYWORDS}" />
    <meta name="author" content="Erdem Yüksel" />
    <meta name="robots" content="index, follow, max-image-preview:large" />
    <meta name="google-site-verification" content="1CX3rM-awbO2kgEZr7mDRZt3yD35LDPhik1pKQOk3KM" />
    <link rel="canonical" href="${SITE_URL}" />
    <link rel="alternate" hreflang="tr" href="${SITE_URL}" />
    <link rel="alternate" hreflang="x-default" href="${SITE_URL}" />
    <meta name="theme-color" content="#0f172a" />
    <meta name="color-scheme" content="dark light" />
    <meta name="application-name" content="AssemblySim" />
    <meta name="apple-mobile-web-app-title" content="AssemblySim" />

    <!-- Open Graph (WhatsApp, LinkedIn, Facebook, Discord önizlemeleri) -->
    <meta property="og:type" content="website" />
    <meta property="og:site_name" content="AssemblySim" />
    <meta property="og:locale" content="tr_TR" />
    <meta property="og:locale:alternate" content="en_US" />
    <meta property="og:url" content="${SITE_URL}" />
    <meta property="og:title" content="${TITLE}" />
    <meta property="og:description" content="${SOCIAL_DESCRIPTION}" />
    <meta property="og:image" content="${SITE_URL}og-image.png" />
    <meta property="og:image:width" content="1200" />
    <meta property="og:image:height" content="630" />
    <meta property="og:image:alt" content="AssemblySim: tarayıcıda 8086 assembly IDE ve simülatör" />

    <!-- Twitter / X -->
    <meta name="twitter:card" content="summary_large_image" />
    <meta name="twitter:title" content="${TITLE}" />
    <meta name="twitter:description" content="${SOCIAL_DESCRIPTION}" />
    <meta name="twitter:image" content="${SITE_URL}og-image.png" />

    <link rel="icon" href="./favicon.ico" sizes="48x48" />
    <link rel="icon" href="./favicon.svg" type="image/svg+xml" />
    <link rel="apple-touch-icon" href="./apple-touch-icon.png" />
    <link rel="manifest" href="./site.webmanifest" />

    <script type="application/ld+json">${JSON.stringify(jsonLd)}</script>

    <link rel="stylesheet" href="./style.css?v=${version}" />
    <link rel="preconnect" href="https://fonts.googleapis.com">
    <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
    <link href="https://fonts.googleapis.com/css2?family=JetBrains+Mono:wght@400;500;600;700;800&display=swap" rel="stylesheet">
  </head>
  <body>
    <div id="app">${seoFallback}
    </div>
    <script type="module" src="./app.js?v=${version}"></script>
  </body>
</html>
`;

// Komut başına statik SEO sayfaları (src/seo/staticPages.ts) — TS kaynağını node için paketleyip çalıştır.
async function loadStaticPages() {
  const outfile = path.join('node_modules', '.cache', 'seo-pages.mjs');
  fs.mkdirSync(path.dirname(outfile), { recursive: true });
  await esbuild.build({
    entryPoints: ['src/seo/staticPages.ts'],
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node18',
    outfile,
    logLevel: 'warning',
  });
  const mod = await import(pathToFileURL(path.resolve(outfile)).href + '?v=' + version);
  return mod.generateStaticPages(SITE_URL);
}
const staticPages = await loadStaticPages();

const sitemapEntry = (loc, freq, priority) => `  <url>
    <loc>${loc}</loc>
    <lastmod>${today}</lastmod>
    <changefreq>${freq}</changefreq>
    <priority>${priority}</priority>
  </url>`;

const sitemap = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${[
  sitemapEntry(SITE_URL, 'weekly', '1.0'),
  ...staticPages.map((p) => sitemapEntry(p.url, 'monthly', p.path === 'komut/index.html' ? '0.9' : '0.7')),
].join(String.fromCharCode(10))}
</urlset>
`;

function writeStaticPages(target) {
  fs.rmSync(path.join(target, 'komut'), { recursive: true, force: true });
  for (const page of staticPages) {
    const out = path.join(target, page.path);
    fs.mkdirSync(path.dirname(out), { recursive: true });
    fs.writeFileSync(out, page.html, 'utf8');
  }
}

// public/ altındaki statik dosyalar (favicon, og-image, robots.txt, manifest)
function copyPublic(target) {
  if (!fs.existsSync('public')) return;
  for (const name of fs.readdirSync('public')) {
    const src = path.join('public', name);
    if (fs.statSync(src).isFile()) fs.copyFileSync(src, path.join(target, name));
  }
  fs.writeFileSync(path.join(target, 'sitemap.xml'), sitemap, 'utf8');
  writeStaticPages(target);
}

// Ensure directories exist
if (!fs.existsSync('docs')) fs.mkdirSync('docs', { recursive: true });
if (!fs.existsSync('dist')) fs.mkdirSync('dist', { recursive: true });

// 1. Write docs/
fs.writeFileSync('docs/index.html', htmlContent, 'utf8');
fs.copyFileSync('src/style.css', 'docs/style.css');
fs.writeFileSync('docs/.nojekyll', '', 'utf8');
copyPublic('docs');

// 2. Sync to dist/ as well
fs.writeFileSync('dist/index.html', htmlContent, 'utf8');
fs.copyFileSync('src/style.css', 'dist/style.css');
fs.writeFileSync('dist/.nojekyll', '', 'utf8');
copyPublic('dist');
if (fs.existsSync('docs/app.js')) {
  fs.copyFileSync('docs/app.js', 'dist/app.js');
}
if (fs.existsSync('docs/app.js.map')) {
  fs.copyFileSync('docs/app.js.map', 'dist/app.js.map');
}

console.log(`✓ Clean build ready (version: ${version}, ${staticPages.length} SEO pages) in both docs/ and dist/`);
