"""SEO/PWA görsellerini üretir: public/og-image.png, ikonlar.

Kullanım: python scripts/gen_seo_images.py  (Pillow gerekir)
Yalnızca görsel değiştirilmek istendiğinde çalıştırılır; build'in parçası değildir.
"""
from pathlib import Path
from PIL import Image, ImageDraw, ImageFont

OUT = Path(__file__).resolve().parent.parent / "public"
FONTS = Path("C:/Windows/Fonts")
BG, PANEL, ACCENT, GREEN, TEXT, MUTED = "#0f172a", "#1e293b", "#38bdf8", "#4ade80", "#e2e8f0", "#94a3b8"


def font(name: str, size: int):
    try:
        return ImageFont.truetype(str(FONTS / name), size)
    except OSError:
        return ImageFont.load_default()


def chip(size: int) -> Image.Image:
    s = size / 64
    img = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    d.rounded_rectangle([2 * s, 2 * s, 62 * s, 62 * s], radius=12 * s, fill=BG)
    w = max(1, round(3 * s))
    for p in (18, 32, 46):
        d.line([p * s, 2 * s, p * s, 8 * s], fill=ACCENT, width=w)
        d.line([p * s, 56 * s, p * s, 62 * s], fill=ACCENT, width=w)
        d.line([2 * s, p * s, 8 * s, p * s], fill=ACCENT, width=w)
        d.line([56 * s, p * s, 62 * s, p * s], fill=ACCENT, width=w)
    d.rounded_rectangle([11 * s, 11 * s, 53 * s, 53 * s], radius=6 * s, fill=PANEL,
                        outline=ACCENT, width=max(1, round(2 * s)))
    d.text((32 * s, 32 * s), "86", font=font("consolab.ttf", round(24 * s)), fill=GREEN, anchor="mm")
    return img


def og_image() -> Image.Image:
    W, H = 1200, 630
    img = Image.new("RGB", (W, H), BG)
    d = ImageDraw.Draw(img)
    # arka plan ızgarası
    for x in range(0, W, 40):
        d.line([x, 0, x, H], fill="#131c33")
    for y in range(0, H, 40):
        d.line([0, y, W, y], fill="#131c33")
    img.paste(chip(220), (80, 90), chip(220))
    d.text((340, 110), "AssemblySim", font=font("segoeuib.ttf", 84), fill=TEXT)
    d.text((344, 215), "8086 → x86-64 Assembly IDE & Simülatör", font=font("segoeui.ttf", 38), fill=ACCENT)
    d.text((344, 270), "Tarayıcıda yaz, derle, adım adım çalıştır", font=font("segoeui.ttf", 32), fill=MUTED)
    # kod paneli
    d.rounded_rectangle([80, 360, 1120, 560], radius=18, fill=PANEL, outline="#334155", width=2)
    mono = font("consola.ttf", 30)
    lines = [
        ("ORG 100h", ACCENT),
        ("MOV  AX, 0B800h      ; VRAM", TEXT),
        ("MOV  DS, AX", TEXT),
        ("INT  21h             ; DOS servisi", GREEN),
    ]
    for i, (t, c) in enumerate(lines):
        d.text((120, 382 + i * 42), t, font=mono, fill=c)
    d.text((1100, 600), "Ücretsiz · Kurulum yok · Backend yok", font=font("segoeui.ttf", 24),
           fill=MUTED, anchor="rm")
    return img


if __name__ == "__main__":
    OUT.mkdir(exist_ok=True)
    og_image().save(OUT / "og-image.png", optimize=True)
    for name, size in (("icon-192.png", 192), ("icon-512.png", 512), ("apple-touch-icon.png", 180)):
        chip(size).save(OUT / name, optimize=True)
    big = chip(256)
    big.save(OUT / "favicon.ico", sizes=[(16, 16), (32, 32), (48, 48)])
    print("OK: public/ görselleri üretildi")
