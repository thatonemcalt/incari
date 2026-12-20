#!/usr/bin/env python3
"""Builds the Incari brand logo set.

  brand/icon_<size>.png  - single "I" logo tile (16, 32, 48, 128, 256, 512)
  brand/wordmark.png     - full "Incari" wordmark (icon + name), transparent background

The small in-game corner button draws the same "I" mark in flat pixels, so it stays
crisp at any GUI scale.
"""
from PIL import Image, ImageDraw, ImageFont, ImageFilter
import os, zipfile, math

OUT_DIR = "brand"
JAR = "incari-custom-launcher/client.jar"


def lerp(c1, c2, t):
    return tuple(int(round(c1[i] + (c2[i] - c1[i]) * t)) for i in range(3))


def load_font(name, path):
    if os.path.exists(path):
        return path
    z = zipfile.ZipFile(JAR)
    p = "/tmp/incari_" + name + ".ttf"
    open(p, "wb").write(z.read("classpath/incari-pack/assets/incari/font/" + name + ".ttf"))
    return p


def make_icon(size=512, radius_frac=0.21, ss=4):
    S = size * ss
    # dark navy tile with a soft sheen
    tile = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    tp = tile.load()
    top, bot = (32, 44, 63), (10, 15, 24)
    for y in range(S):
        c = lerp(top, bot, y / (S - 1))
        for x in range(S):
            tp[x, y] = c + (255,)
    tmask = Image.new("L", (S, S), 0)
    r = int(S * radius_frac)
    ImageDraw.Draw(tmask).rounded_rectangle([0, 0, S - 1, S - 1], radius=r, fill=255)
    icon = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    icon.paste(tile, (0, 0), tmask)
    sheen = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    ImageDraw.Draw(sheen).rounded_rectangle(
        [int(S * 0.02), int(S * 0.02), int(S * 0.98), int(S * 0.5)],
        radius=int(r * 0.9), fill=(120, 170, 255, 18))
    icon = Image.alpha_composite(
        icon, Image.composite(sheen, Image.new("RGBA", (S, S), (0, 0, 0, 0)), tmask))
    d = ImageDraw.Draw(icon)
    bw = max(2, int(S * 0.012))
    d.rounded_rectangle([bw, bw, S - 1 - bw, S - 1 - bw],
                        radius=max(1, r - bw), outline=(70, 92, 122, 255), width=bw)

    # the "I" mark: top bar, stem, bottom bar
    tx0, tx1, bar_h, ty0, stem_w = 0.285, 0.715, 0.105, 0.225, 0.155
    y1, y2 = ty0 + bar_h, 0.655
    y3 = y2 + bar_h
    sx0, sx1 = (1 - stem_w) / 2, (1 + stem_w) / 2
    rects = [
        (int(tx0 * S), int(ty0 * S), int(tx1 * S), int(y1 * S)),
        (int(sx0 * S), int(y1 * S), int(sx1 * S), int(y2 * S)),
        (int(tx0 * S), int(y2 * S), int(tx1 * S), int(y3 * S)),
    ]
    sh = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    off = int(S * 0.012)
    for (a, b, c, e) in rects:
        ImageDraw.Draw(sh).rectangle([a + off, b + off, c + off, e + off], fill=(0, 0, 0, 95))
    sh = sh.filter(ImageFilter.GaussianBlur(S * 0.012))
    icon = Image.alpha_composite(
        icon, Image.composite(sh, Image.new("RGBA", (S, S), (0, 0, 0, 0)), tmask))

    mark = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    mp = mark.load()
    for y in range(S):
        t = y / (S - 1)
        c = lerp((154, 233, 255), (255, 255, 255), min(1, max(0, (t - 0.22) / 0.30)))
        c = lerp(c, (224, 238, 250), max(0, (t - 0.7) / 0.3))
        for x in range(S):
            mp[x, y] = c + (255,)
    mm = Image.new("L", (S, S), 0)
    for rect in rects:
        ImageDraw.Draw(mm).rectangle(rect, fill=255)
    icon = Image.alpha_composite(
        icon, Image.composite(mark, Image.new("RGBA", (S, S), (0, 0, 0, 0)), mm))
    return icon.resize((size, size), Image.LANCZOS)


def make_wordmark(icon, h=260, ss=3, text="Incari", font_path="/tmp/fonts/poppins.ttf"):
    W, H = 1400 * ss, h * ss
    img = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    icon_sz = int(H * 0.86)
    iy = (H - icon_sz) // 2
    img.alpha_composite(icon.resize((icon_sz, icon_sz), Image.LANCZOS), (0, iy))
    x = icon_sz + int(H * 0.14)
    size = int(H * 0.78)
    while size > 10:
        f = ImageFont.truetype(font_path, size)
        bb = f.getbbox(text)
        if bb[2] - bb[0] <= W - x - int(H * 0.05):
            break
        size -= 4
    f = ImageFont.truetype(font_path, size)
    bb = f.getbbox(text)
    y = (H - (bb[3] - bb[1])) // 2 - bb[1]
    tr = int(size * 0.015)
    tm = Image.new("L", (W, H), 0)
    td = ImageDraw.Draw(tm)
    cx = x
    for ch in text:
        td.text((cx, y), ch, font=f, fill=255)
        cx += int(f.getlength(ch)) + tr
    bb = tm.getbbox()
    grad = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    gp = grad.load()
    for yy in range(H):
        t = max(0, min(1, (yy - bb[1]) / max(1, bb[3] - bb[1])))
        c = lerp((255, 255, 255), (196, 214, 232), t)
        for xx in range(W):
            gp[xx, yy] = c + (255,)
    img = Image.alpha_composite(
        img, Image.composite(grad, Image.new("RGBA", (W, H), (0, 0, 0, 0)), tm))
    bb = img.getbbox()
    img = img.crop((0, 0, bb[2], H))
    return img.resize((img.width // ss, h), Image.LANCZOS)


def main():
    os.makedirs(OUT_DIR, exist_ok=True)
    master = make_icon(512)
    master.save(os.path.join(OUT_DIR, "icon_512.png"), optimize=True)
    for s in (256, 128, 48, 32, 16):
        master.resize((s, s), Image.LANCZOS).save(
            os.path.join(OUT_DIR, f"icon_{s}.png"), optimize=True)
    fp = load_font("poppins", "/tmp/fonts/poppins.ttf")
    wm = make_wordmark(master, font_path=fp)
    wm.save(os.path.join(OUT_DIR, "wordmark.png"), optimize=True)
    print("wrote brand/icon_*.png and brand/wordmark.png", wm.size)


if __name__ == "__main__":
    main()
