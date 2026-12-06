#!/usr/bin/env python3
"""Draws the app icon (two stacked screens on a slate shell, an amber power LED) at the sizes
the manifest and iOS need. Run once; the PNGs are committed. Requires Pillow."""
from pathlib import Path
from PIL import Image, ImageDraw

OUT = Path(__file__).resolve().parent.parent / 'web' / 'icons'
SHELL, PANEL, SCREEN, GLOW, LED = '#1b2130', '#2b3447', '#9fc3ff', '#d9e7ff', '#f2b84b'

def icon(size, full_bleed):
    s = size * 4  # supersample, then downscale for smooth edges
    im = Image.new('RGB', (s, s), SHELL)
    d = ImageDraw.Draw(im)
    u = s / 100
    # Screens inside the maskable safe zone (central 80%).
    for i, y in enumerate((20, 52)):
        d.rounded_rectangle((24 * u, y * u, 76 * u, (y + 28) * u), radius=4 * u, fill=PANEL)
        d.rounded_rectangle((28 * u, (y + 4) * u, 72 * u, (y + 24) * u), radius=2 * u, fill=SCREEN if i == 0 else GLOW)
    d.line((22 * u, 50 * u, 78 * u, 50 * u), fill='#141924', width=int(2 * u))  # hinge
    d.ellipse((68 * u, 82 * u, 73 * u, 87 * u), fill=LED)
    return im.resize((size, size), Image.LANCZOS)

OUT.mkdir(parents=True, exist_ok=True)
icon(180, True).save(OUT / 'apple-touch-icon.png')
icon(192, True).save(OUT / 'icon-192.png')
icon(512, True).save(OUT / 'icon-512.png')
