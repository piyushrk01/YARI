#!/usr/bin/env python3
"""YARI ke PWA PNG icons generate karo — sirf Python standard library se.

Kyun? Repo me binary PNG files commit nahi karni hain (text-only snapshot
push ke liye), isliye icons deploy ke samay GitHub Actions me bante hain
(.github/workflows/pages.yml dekho). Local testing ke liye khud chalao:

    python3 tools/generate_icons.py

Ye teen files banata hai (icons/ folder na ho to bana deta hai):
    icons/icon-192.png            (192x192, purpose "any")
    icons/icon-512.png            (512x512, purpose "any")
    icons/icon-maskable-512.png   (512x512, purpose "maskable", safe padding)

Design icons/logo.svg jaisa hi hai: deep-purple -> electric-blue -> cyan
gradient, halka sa chat bubble, aur beech me bold safed "Y".
"""

import struct
import zlib
from pathlib import Path

# Gradient stops (logo.svg wale hi rang): (position, (r, g, b))
GRADIENT = [
    (0.0, (0x6D, 0x28, 0xD9)),   # deep purple
    (0.55, (0x25, 0x63, 0xEB)),  # electric blue
    (1.0, (0x06, 0xB6, 0xD4)),   # cyan
]

WHITE = (255, 255, 255)
BUBBLE_ALPHA = 0.16  # chat bubble kitna halka dikhe (logo.svg me opacity 0.16)

# Design 512x512 ke coordinate space me bana hai (logo.svg ka viewBox).
DESIGN = 512.0
CORNER_RADIUS = 112.0  # background rounded-square ka radius

# Chat bubble: rounded rect + neeche-left tail (logo.svg path se).
BUBBLE_RECT = (72.0, 108.0, 440.0, 372.0)  # x0, y0, x1, y1
BUBBLE_RADIUS = 44.0
BUBBLE_TAIL = [(236.0, 372.0), (148.0, 444.0), (148.0, 372.0)]

# Bold "Y": upar wala hissa polygon, neeche wala stem rounded rect.
Y_POLYGON = [
    (176.0, 176.0), (256.0, 272.0), (336.0, 176.0),
    (284.0, 176.0), (256.0, 214.0), (228.0, 176.0),
]
Y_STEM = (232.0, 258.0, 280.0, 332.0)  # x0, y0, x1, y1
Y_STEM_RADIUS = 10.0

# Maskable icon me mark ko itna chhota rakho ki Android ke circle/squircle
# mask ke "safe zone" (beech ka 80% circle) ke andar rahe.
MASKABLE_SCALE = 0.72

SUPERSAMPLE = 3  # har pixel ke 3x3 samples — kinare smooth (anti-aliased) rahenge


def gradient_color(t):
    """t (0..1) par gradient ka rang do."""
    t = min(1.0, max(0.0, t))
    for (p0, c0), (p1, c1) in zip(GRADIENT, GRADIENT[1:]):
        if t <= p1:
            f = 0.0 if p1 == p0 else (t - p0) / (p1 - p0)
            return tuple(c0[i] + (c1[i] - c0[i]) * f for i in range(3))
    return GRADIENT[-1][1]


def in_rounded_rect(x, y, rect, radius):
    x0, y0, x1, y1 = rect
    if x < x0 or x > x1 or y < y0 or y > y1:
        return False
    # Corner ke paas ho to circle se check karo, warna andar hi hai.
    cx = min(max(x, x0 + radius), x1 - radius)
    cy = min(max(y, y0 + radius), y1 - radius)
    dx, dy = x - cx, y - cy
    return dx * dx + dy * dy <= radius * radius


def in_polygon(x, y, points):
    """Ray-casting point-in-polygon test."""
    inside = False
    n = len(points)
    for i in range(n):
        x0, y0 = points[i]
        x1, y1 = points[(i + 1) % n]
        if (y0 > y) != (y1 > y):
            x_cross = x0 + (y - y0) * (x1 - x0) / (y1 - y0)
            if x < x_cross:
                inside = not inside
    return inside


def render(size, maskable=False):
    """size x size RGBA pixel rows banao (bytes ki list)."""
    scale = MASKABLE_SCALE if maskable else 1.0
    center = DESIGN / 2.0
    step = DESIGN / size  # ek output pixel kitne design-units ka hai
    ss = SUPERSAMPLE
    samples = ss * ss

    rows = []
    for py in range(size):
        row = bytearray()
        for px in range(size):
            # Gradient diagonal hai: upar-left purple, neeche-right cyan.
            t = (px + py) / (2.0 * max(1, size - 1))
            base = gradient_color(t)

            bg_hits = 0
            bubble_hits = 0
            y_hits = 0
            for sy in range(ss):
                dy = (py + (sy + 0.5) / ss) * step
                for sx in range(ss):
                    dx = (px + (sx + 0.5) / ss) * step

                    if maskable:
                        bg_hits += 1  # maskable: poora canvas bhara hota hai
                    elif in_rounded_rect(
                        dx, dy, (0.0, 0.0, DESIGN, DESIGN), CORNER_RADIUS
                    ):
                        bg_hits += 1
                    else:
                        continue

                    # Mark (bubble + Y) ke coordinates; maskable me chhota.
                    mx = center + (dx - center) / scale
                    my = center + (dy - center) / scale

                    if (
                        60.0 <= mx <= 452.0
                        and 96.0 <= my <= 456.0
                        and (
                            in_rounded_rect(mx, my, BUBBLE_RECT, BUBBLE_RADIUS)
                            or in_polygon(mx, my, BUBBLE_TAIL)
                        )
                    ):
                        bubble_hits += 1
                    if 160.0 <= mx <= 352.0 and 160.0 <= my <= 348.0 and (
                        in_polygon(mx, my, Y_POLYGON)
                        or in_rounded_rect(mx, my, Y_STEM, Y_STEM_RADIUS)
                    ):
                        y_hits += 1

            # Pehle gradient par halka bubble, phir us par safed Y.
            bubble_a = BUBBLE_ALPHA * bubble_hits / samples
            color = [
                base[i] + (WHITE[i] - base[i]) * bubble_a for i in range(3)
            ]
            y_a = y_hits / samples
            color = [color[i] + (WHITE[i] - color[i]) * y_a for i in range(3)]

            alpha = round(255 * bg_hits / samples)
            row += bytes(
                (
                    round(min(255.0, max(0.0, color[0]))),
                    round(min(255.0, max(0.0, color[1]))),
                    round(min(255.0, max(0.0, color[2]))),
                    alpha,
                )
            )
        rows.append(bytes(row))
    return rows


def write_png(path, size, rows):
    """RGBA rows ko PNG file me likho (zlib + struct, stdlib only)."""

    def chunk(tag, data):
        return (
            struct.pack(">I", len(data))
            + tag
            + data
            + struct.pack(">I", zlib.crc32(tag + data) & 0xFFFFFFFF)
        )

    ihdr = struct.pack(">IIBBBBB", size, size, 8, 6, 0, 0, 0)  # 8-bit RGBA
    raw = b"".join(b"\x00" + row for row in rows)  # har row par filter 0
    png = (
        b"\x89PNG\r\n\x1a\n"
        + chunk(b"IHDR", ihdr)
        + chunk(b"IDAT", zlib.compress(raw, 9))
        + chunk(b"IEND", b"")
    )
    path.write_bytes(png)


def main():
    repo_root = Path(__file__).resolve().parent.parent
    icons_dir = repo_root / "icons"
    icons_dir.mkdir(parents=True, exist_ok=True)

    targets = [
        ("icon-192.png", 192, False),
        ("icon-512.png", 512, False),
        ("icon-maskable-512.png", 512, True),
    ]
    for name, size, maskable in targets:
        path = icons_dir / name
        write_png(path, size, render(size, maskable=maskable))
        print(f"ban gaya: icons/{name} ({size}x{size})")


if __name__ == "__main__":
    main()
