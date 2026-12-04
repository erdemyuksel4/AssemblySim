import { describe, it, expect } from 'vitest';
import { generateStaticPages, slugify } from '../src/seo/staticPages';
import { INSTRUCTIONS } from '../src/ui/instructionData';
import { decodeShareHash } from '../src/workspace/shareCodec';
import { Assembler } from '../src/assembler/assembler';

const SITE = 'https://example.github.io/AssemblySim/';

describe('Statik SEO komut sayfaları', () => {
  const pages = generateStaticPages(SITE);

  it('her komut için benzersiz bir sayfa ve bir dizin sayfası üretir', () => {
    expect(pages.length).toBe(INSTRUCTIONS.length + 1);
    const paths = new Set(pages.map((p) => p.path));
    expect(paths.size).toBe(pages.length);
    expect(paths.has('komut/index.html')).toBe(true);
    expect(paths.has('komut/mov/index.html')).toBe(true);
    for (const p of pages) expect(p.path).toMatch(/^komut\/([a-z0-9-]+\/)?index\.html$/);
  });

  it('Türkçe karakterleri ve ayırıcıları slug içinde sadeleştirir', () => {
    expect(slugify('JE / JZ')).toBe('je-jz');
    expect(slugify('.MODEL')).toBe('model');
    expect(slugify('Çğış')).toBe('cgis');
  });

  it('MOV sayfası başlık, açıklama, kanonik URL ve içerik taşır', () => {
    const mov = pages.find((p) => p.path === 'komut/mov/index.html')!;
    expect(mov.url).toBe(`${SITE}komut/mov/`);
    expect(mov.html).toContain('<title>MOV Komutu');
    expect(mov.html).toContain(`<link rel="canonical" href="${SITE}komut/mov/" />`);
    expect(mov.html).toContain('<meta name="description"');
    expect(mov.html).toContain('MOV reg, reg');
    expect(mov.html).toContain('BreadcrumbList');
  });

  it('"Simülatörde çalıştır" bağlantıları geçerli ve derlenebilir bir proje açar', async () => {
    const links = pages.flatMap((p) => [...p.html.matchAll(/class="try" href="([^"]+)"/g)].map((m) => m[1].replace(/&amp;/g, '&')));
    expect(links.length).toBeGreaterThan(50);
    for (const link of links.slice(0, 40)) {
      expect(link.startsWith(`${SITE}?ref=komut#share=u:`)).toBe(true);
      const payload = await decodeShareHash(link);
      expect(payload).not.toBeNull();
      const res = Assembler.assemble(payload!.f[0].c, { cpu: payload!.arch });
      expect(res.errors).toEqual([]);
    }
  });

  it('HTML içine kaçırılmamış örnek kodu sızdırmaz', () => {
    for (const p of pages) {
      expect(p.html).not.toMatch(/<code>[^<]*<(?!\/code>)/);
    }
  });
});
