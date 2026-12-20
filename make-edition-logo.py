#!/usr/bin/env python3
"""Builds the 'Incari Edition' title subtitle texture (512x64, vanilla edition.png slot).

Uses Poppins Medium (from Incari's own resource pack) with a light stone gradient,
a fine dark outline and a small drop shadow, drawn supersampled so it stays sharp at
real in-game size.
"""
from PIL import Image, ImageDraw, ImageFont, ImageFilter
import zipfile, io, os, sys

JAR = "incari-custom-launcher/client.jar"
OUT = "/tmp/edition_new.png"
FONT_FALLBACK = "/tmp/fonts/poppins.ttf"


def load_font():
    if os.path.exists(FONT_FALLBACK):
        return FONT_FALLBACK
    z = zipfile.ZipFile(JAR)
    data = z.read("classpath/incari-pack/assets/incari/font/poppins.ttf")
    p = "/tmp/incari_poppins.ttf"
    open(p, "wb").write(data)
    return p


def lerp(c1, c2, t):
    return tuple(int(round(c1[i] + (c2[i] - c1[i]) * t)) for i in range(3))


def dilate(mask, radius):
    b = mask.filter(ImageFilter.GaussianBlur(radius * 0.55))
    return b.point(lambda v: 255 if v > 60 else 0)


def make(out_path):
    W, H, SS = 512, 64, 4
    w, h = W * SS, H * SS
    font_path = load_font()
    text = "Incari Edition"
    size, tracking = 59, 1.2

    # fit to the texture width with a little margin
    font = ImageFont.truetype(font_path, int(size * SS))
    def text_w(t):
        return sum(font.getlength(ch) + tracking * SS for ch in t) - tracking * SS
    max_w = 474 * SS
    tw = text_w(text)
    if tw > max_w:
        font = ImageFont.truetype(font_path, int(size * SS * max_w / tw))

    mask = Image.new("L", (w, h), 0)
    d = ImageDraw.Draw(mask)
    bbox = font.getbbox(text)
    gh = bbox[3] - bbox[1]
    x = (w - text_w(text)) / 2
    y = (h - gh) / 2 - bbox[1] - 1.5 * SS  # sit slightly high to leave room for the shadow
    for ch in text:
        d.text((x, y), ch, font=font, fill=255, stroke_width=int(1.1 * SS), stroke_fill=255)
        x += font.getlength(ch) + tracking * SS

    # dark outline, dark bottom edge and a soft drop shadow
    outline = dilate(mask, 2.2 * SS)
    edge = Image.new("L", (w, h), 0)
    edge.paste(mask, (0, int(2.0 * SS)))
    shadow = Image.new("L", (w, h), 0)
    shadow.paste(mask, (0, int(3.4 * SS)))
    shadow = dilate(shadow, 1.8 * SS)

    img = Image.new("RGBA", (w, h), (0, 0, 0, 0))
    img.paste((0, 0, 0, 235), mask=shadow)
    img.paste((62, 57, 55, 255), mask=edge)
    img.paste((20, 22, 30, 255), mask=outline)

    # stone face gradient matching the Minecraft logo
    top, mid, bot = (255, 255, 255), (244, 246, 250), (214, 222, 234)
    bb = mask.getbbox()
    y0, y1 = bb[1], bb[3]
    grad = Image.new("RGBA", (w, h), (0, 0, 0, 0))
    gp = grad.load()
    for yy in range(h):
        t = max(0.0, min(1.0, (yy - y0) / max(1, y1 - y0)))
        if t < 0.45:
            c = lerp(top, mid, t / 0.45)
        else:
            c = lerp(mid, bot, (t - 0.45) / 0.55)
        for xx in range(w):
            gp[xx, yy] = (c[0], c[1], c[2], 255)
    img.paste(grad, mask=mask)

    out = img.resize((W, H), Image.LANCZOS)
    out.save(out_path, optimize=True)
    print("wrote", out_path, out.size, "bbox", out.getbbox())


if __name__ == "__main__":
    make(OUT)
