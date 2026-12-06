#!/usr/bin/env python3
"""Generate 32x32 RGBA transparent-background Windows tray icons matching
archived macos/Assets/icon-source/draw-icon.swift's minimalist phyllotaxis motif (tag archive/macos-native).

Outputs:
  - desktop/src-tauri/icons/tray-win-light.png (for Windows Light taskbar: #18181B rings + #E05336 seed)
  - desktop/src-tauri/icons/tray-win-dark.png  (for Windows Dark taskbar:  #F0EFEA rings + #FF7852 seed)

Preserves existing tray-win.png and icon.ico untouched.
"""

from __future__ import annotations

import math
from pathlib import Path
from PIL import Image, ImageDraw

SCALE = 8
SIZE = 32
CANVAS_SIZE = SIZE * SCALE  # 256x256 supersampled

PALETTES = {
    "tray-win-light.png": {
        "ink": (0x18, 0x18, 0x1B, 255),
        "heart": (0xE0, 0x53, 0x36, 255),
    },
    "tray-win-dark.png": {
        "ink": (0xF0, 0xEF, 0xEA, 255),
        "heart": (0xFF, 0x78, 0x52, 255),
    },
}


def render_tray_icon(
    ink_rgba: tuple[int, int, int, int],
    heart_rgba: tuple[int, int, int, int],
) -> Image.Image:
    canvas = Image.new("RGBA", (CANVAS_SIZE, CANVAS_SIZE), (0, 0, 0, 0))
    draw = ImageDraw.Draw(canvas, "RGBA")

    cx = cy = CANVAS_SIZE / 2.0
    golden = math.pi * (3.0 - math.sqrt(5.0))
    count = 11
    max_r = 94.0
    min_d = 34.0
    max_d = 54.0

    for k in range(count):
        t = 0.0 if count <= 1 else k / float(count - 1)
        r = max_r * math.sqrt(t)
        angle = k * golden - math.pi / 2.0
        diameter = min_d + (max_d - min_d) * (t ** 0.82)
        rad = diameter / 2.0
        px = cx + r * math.cos(angle)
        py = cy + r * math.sin(angle)

        if k == 0:
            heart_r = rad * 1.05
            draw.ellipse(
                [px - heart_r, py - heart_r, px + heart_r, py + heart_r],
                fill=heart_rgba,
            )
        else:
            stroke_w = max(8, int(round(7.5 + t * 4.5)))
            bbox = [px - rad, py - rad, px + rad, py + rad]
            draw.ellipse(bbox, outline=ink_rgba, width=stroke_w)

    return canvas.resize((SIZE, SIZE), Image.Resampling.LANCZOS)


def main() -> None:
    icons_dir = Path(__file__).resolve().parent.parent / "src-tauri" / "icons"
    icons_dir.mkdir(parents=True, exist_ok=True)
    for filename, colors in PALETTES.items():
        out_path = icons_dir / filename
        img = render_tray_icon(colors["ink"], colors["heart"])
        img.save(out_path, format="PNG", optimize=True)
        print(f"wrote {out_path} ({img.size[0]}x{img.size[1]}, mode={img.mode})")


if __name__ == "__main__":
    main()
