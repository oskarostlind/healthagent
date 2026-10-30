#!/usr/bin/env python3
"""
Komponerar App Store-skärmdumpar: rubrik + underrubrik ovanför en rundad simulator-skärmdump.
Användning: screens.py <raw-dir> <out-dir> <metadata.json>
Ut: 1290x2796 (6,7"/6,9"-plats i App Store Connect), PNG utan alfa.
"""
import json
import os
import sys

from PIL import Image, ImageDraw, ImageFilter, ImageFont

W, H = 1290, 2796
BG_TOP = (11, 15, 20)
BG_BOTTOM = (22, 30, 46)
ACCENT = (255, 92, 108)

BOLD = [
    ("/System/Library/Fonts/SFNS.ttf", "Bold"),
    ("/System/Library/Fonts/Supplemental/Arial Bold.ttf", None),
    ("/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf", None),
]
REGULAR = [
    ("/System/Library/Fonts/SFNS.ttf", "Regular"),
    ("/System/Library/Fonts/Supplemental/Arial.ttf", None),
    ("/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf", None),
]


def font(cands, size):
    for path, var in cands:
        if os.path.exists(path):
            f = ImageFont.truetype(path, size)
            if var:
                try:
                    f.set_variation_by_name(var)
                except Exception:
                    pass
            return f
    return ImageFont.load_default()


def wrap(draw, text, f, max_w):
    words, lines, cur = text.split(), [], ""
    for w in words:
        test = (cur + " " + w).strip()
        if draw.textlength(test, font=f) <= max_w:
            cur = test
        else:
            lines.append(cur)
            cur = w
    if cur:
        lines.append(cur)
    return lines


def compose(raw_path, title, subtitle, out_path):
    canvas = Image.new("RGB", (W, H), BG_TOP)
    d = ImageDraw.Draw(canvas)
    for y in range(H):
        t = y / H
        c = tuple(int(BG_TOP[i] + (BG_BOTTOM[i] - BG_TOP[i]) * t) for i in range(3))
        d.line([(0, y), (W, y)], fill=c)
    # mjuk accentglöd
    glow = Image.new("L", (W, H), 0)
    ImageDraw.Draw(glow).ellipse([W * 0.15, H * 0.30, W * 0.85, H * 0.75], fill=70)
    glow = glow.filter(ImageFilter.GaussianBlur(220))
    canvas = Image.composite(Image.new("RGB", (W, H), ACCENT), canvas, glow)
    d = ImageDraw.Draw(canvas)

    tf, sf = font(BOLD, 96), font(REGULAR, 52)
    y = 150
    for line in wrap(d, title, tf, W - 160):
        lw = d.textlength(line, font=tf)
        d.text(((W - lw) / 2, y), line, font=tf, fill=(240, 244, 248))
        y += 112
    y += 18
    for line in wrap(d, subtitle, sf, W - 200):
        lw = d.textlength(line, font=sf)
        d.text(((W - lw) / 2, y), line, font=sf, fill=(160, 174, 188))
        y += 66

    shot = Image.open(raw_path).convert("RGB")
    top = y + 70
    target_w = 1110
    scale = target_w / shot.width
    shot = shot.resize((target_w, int(shot.height * scale)), Image.LANCZOS)
    # beskär nederkant om den inte får plats (visar övre delen av skärmen)
    max_h = H - top
    if shot.height > max_h:
        shot = shot.crop((0, 0, shot.width, max_h))
    radius = 72
    mask = Image.new("L", shot.size, 0)
    ImageDraw.Draw(mask).rounded_rectangle([0, 0, shot.width - 1, shot.height + radius], radius=radius, fill=255)
    x = (W - target_w) // 2
    # ram
    frame = Image.new("L", (shot.width + 24, shot.height + 24), 0)
    ImageDraw.Draw(frame).rounded_rectangle([0, 0, frame.width - 1, frame.height + radius], radius=radius + 12, fill=255)
    canvas.paste(Image.new("RGB", frame.size, (44, 56, 74)), (x - 12, top - 12), frame)
    canvas.paste(shot, (x, top), mask)
    canvas.save(out_path, "PNG", optimize=True)


def main():
    raw, out, meta = sys.argv[1], sys.argv[2], json.load(open(sys.argv[3]))
    os.makedirs(out, exist_ok=True)
    for i, s in enumerate(meta["screenshots"], 1):
        src = os.path.join(raw, f"{s['screen']}.png")
        if not os.path.exists(src):
            print(f"saknas: {src}")
            continue
        dst = os.path.join(out, f"{i:02d}-{s['screen']}.png")
        compose(src, s["title"], s["subtitle"], dst)
        print(f"skapade {dst}")


if __name__ == "__main__":
    main()
