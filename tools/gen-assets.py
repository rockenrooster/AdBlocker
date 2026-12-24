"""One-off generator for the extension's binary assets (icons, images).

Usage: python tools/gen-assets.py
Writes into src/icons and src/web_accessible_resources.
"""
import math
import os
import sys

from PIL import Image, ImageDraw

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
ICONS = os.path.join(ROOT, "src", "icons")
WAR = os.path.join(ROOT, "src", "web_accessible_resources")


def octagon(cx, cy, r):
    pts = []
    for i in range(8):
        a = math.radians(22.5 + i * 45)
        pts.append((cx + r * math.cos(a), cy + r * math.sin(a)))
    return pts


def icon(size, fill, ring):
    ss = 4
    s = size * ss
    img = Image.new("RGBA", (s, s), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    c = s / 2
    d.polygon(octagon(c, c, s * 0.5), fill=ring)
    d.polygon(octagon(c, c, s * 0.44), fill=fill)
    bar_h = s * 0.16
    bar_w = s * 0.56
    d.rounded_rectangle(
        (c - bar_w / 2, c - bar_h / 2, c + bar_w / 2, c + bar_h / 2),
        radius=bar_h * 0.35,
        fill=(255, 255, 255, 255),
    )
    return img.resize((size, size), Image.LANCZOS)


def main():
    os.makedirs(ICONS, exist_ok=True)
    os.makedirs(WAR, exist_ok=True)
    for size in (16, 32, 48, 128):
        icon(size, (200, 35, 40, 255), (255, 255, 255, 255)).save(os.path.join(ICONS, f"icon-{size}.png"))
        icon(size, (120, 124, 130, 255), (255, 255, 255, 255)).save(os.path.join(ICONS, f"icon-off-{size}.png"))
    # Transparent images used as redirect resources
    for (w, h, name) in ((2, 2, "2x2.png"), (3, 2, "3x2.png"), (32, 32, "32x32.png")):
        Image.new("RGBA", (w, h), (0, 0, 0, 0)).save(os.path.join(WAR, name), optimize=True)
    gif = Image.new("P", (1, 1), 0)
    gif.putpalette([0, 0, 0] * 256)
    gif.info["transparency"] = 0
    gif.save(os.path.join(WAR, "1x1.gif"), transparency=0)
    print("assets written")


if __name__ == "__main__":
    sys.exit(main())
