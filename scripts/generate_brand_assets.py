#!/usr/bin/env python3
"""
scripts/generate_brand_assets.py

Generates museum-grade parchment, vermilion, and gold visual brand assets for
梵音宝典 · Sarva-Dhāraṇī-Kośa (https://sarvakosa.com):
  - public/og-image.svg          (1200x630 OpenGraph / Twitter Card vector)
  - public/og-image.png          (1200x630 OpenGraph / Twitter Card raster)
  - public/apple-touch-icon.png  (180x180 iOS home screen icon)
  - public/icon-192.png          (192x192 PWA manifest icon)
  - public/icon-512.png          (512x512 PWA manifest icon)

Matches public/favicon.svg palette (#b53425 -> #8b1e16 vermilion seal,
#f5d599 antique gold border, #f8f4eb warm sutra parchment).
Uses Pillow when available, with a zero-dependency pure-stdlib PNG fallback.
"""
from __future__ import annotations

import math
import struct
import zlib
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
PUBLIC = ROOT / "public"

CJK_BOLD_CANDIDATES = [
    "/usr/share/fonts/opentype/noto/NotoSerifCJK-Bold.ttc",
    "/usr/share/fonts/opentype/noto/NotoSansCJK-Bold.ttc",
    "/usr/share/fonts/truetype/wqy/wqy-zenhei.ttc",
    "/usr/share/fonts/opentype/ipafont-gothic/ipag.ttf",
]
CJK_REG_CANDIDATES = [
    "/usr/share/fonts/opentype/noto/NotoSerifCJK-Regular.ttc",
    "/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc",
    "/usr/share/fonts/truetype/wqy/wqy-zenhei.ttc",
]
LATIN_DEVA_BOLD_CANDIDATES = [
    "/usr/share/fonts/truetype/freefont/FreeSerifBold.ttf",
    "/usr/share/fonts/truetype/freefont/FreeSansBold.ttf",
    "/usr/share/fonts/truetype/dejavu/DejaVuSerif-Bold.ttf",
    "/usr/share/fonts/truetype/liberation/LiberationSerif-Bold.ttf",
]
LATIN_REG_CANDIDATES = [
    "/usr/share/fonts/truetype/freefont/FreeSerif.ttf",
    "/usr/share/fonts/truetype/dejavu/DejaVuSerif.ttf",
    "/usr/share/fonts/truetype/liberation/LiberationSerif-Regular.ttf",
]
LATIN_SANS_CANDIDATES = [
    "/usr/share/fonts/truetype/freefont/FreeSans.ttf",
    "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf",
    "/usr/share/fonts/truetype/liberation/LiberationSans-Regular.ttf",
]


def _pick_font(candidates: list[str], size: int, index: int = 0):
    from PIL import ImageFont

    for path in candidates:
        if Path(path).is_file():
            try:
                if path.endswith(".ttc"):
                    # Noto*CJK.ttc index 2 is Simplified Chinese (SC) when present
                    for idx in (index, 2, 0):
                        try:
                            return ImageFont.truetype(path, size, index=idx)
                        except Exception:
                            continue
                return ImageFont.truetype(path, size)
            except Exception:
                continue
    return ImageFont.load_default()


def build_og_svg() -> str:
    return """<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1200 630" width="1200" height="630" role="img" aria-label="梵音宝典 · Sarva-Dhāraṇī-Kośa">
  <defs>
    <linearGradient id="parchmentBg" x1="0%" y1="0%" x2="100%" y2="100%">
      <stop offset="0%" stop-color="#fbf7ee" />
      <stop offset="55%" stop-color="#f6eedc" />
      <stop offset="100%" stop-color="#ede0c6" />
    </linearGradient>
    <radialGradient id="haloGlow" cx="18%" cy="46%" r="48%">
      <stop offset="0%" stop-color="#d89b3c" stop-opacity="0.16" />
      <stop offset="100%" stop-color="#d89b3c" stop-opacity="0" />
    </radialGradient>
    <linearGradient id="sealGrad" x1="0%" y1="0%" x2="100%" y2="100%">
      <stop offset="0%" stop-color="#bd3828" />
      <stop offset="100%" stop-color="#861c14" />
    </linearGradient>
    <linearGradient id="goldRule" x1="0%" y1="0%" x2="100%" y2="0%">
      <stop offset="0%" stop-color="#b53425" />
      <stop offset="50%" stop-color="#c9933b" />
      <stop offset="100%" stop-color="#c9933b" stop-opacity="0.18" />
    </linearGradient>
  </defs>

  <!-- Warm Sutra Manuscript Parchment Canvas -->
  <rect width="1200" height="630" fill="url(#parchmentBg)" />
  <rect width="1200" height="630" fill="url(#haloGlow)" />

  <!-- Subtle Lotus Mandala Geometry (Right Watermark) -->
  <g transform="translate(1065 315)" fill="none" stroke="#b88433" stroke-opacity="0.14">
    <circle r="215" stroke-width="1.5" />
    <circle r="175" stroke-width="1.2" stroke-dasharray="6 8" />
    <circle r="128" stroke-width="1.2" />
    <circle r="76" stroke-width="1" />
    <path d="M0,-215 L0,215 M-215,0 L215,0 M-152,-152 L152,152 M-152,152 L152,-152" stroke-width="0.9" />
  </g>

  <!-- Classic Double Sutra Border -->
  <rect x="26" y="26" width="1148" height="578" rx="18" fill="none" stroke="#c3954c" stroke-opacity="0.55" stroke-width="2" />
  <rect x="36" y="36" width="1128" height="558" rx="13" fill="none" stroke="#c3954c" stroke-opacity="0.28" stroke-width="1" />

  <!-- Vermilion Imperial Seal with Om -->
  <g transform="translate(88 148)">
    <rect x="0" y="0" width="196" height="196" rx="38" fill="url(#sealGrad)" />
    <rect x="13" y="13" width="170" height="170" rx="28" fill="none" stroke="#f5d599" stroke-opacity="0.72" stroke-width="3.5" />
    <rect x="23" y="23" width="150" height="150" rx="21" fill="none" stroke="#f5d599" stroke-opacity="0.30" stroke-width="1.5" />
    <text x="98" y="132" text-anchor="middle" font-family="'Noto Serif Devanagari', 'FreeSerif', Georgia, serif" font-size="108" font-weight="700" fill="#fff7e8">ॐ</text>
  </g>

  <!-- Brand Typography -->
  <text x="326" y="198" font-family="'Noto Serif CJK SC', 'Songti SC', Georgia, serif" font-size="74" font-weight="700" fill="#231710" letter-spacing="4">梵音宝典</text>
  <text x="328" y="256" font-family="'Gentium Plus', 'FreeSerif', Georgia, serif" font-size="38" font-weight="700" fill="#8f2419">Sarva-Dhāraṇī-Kośa</text>

  <rect x="328" y="278" width="660" height="3" rx="1.5" fill="url(#goldRule)" />

  <text x="328" y="326" font-family="'Noto Sans CJK SC', 'PingFang SC', sans-serif" font-size="25" fill="#4b3526">权威梵文陀罗尼全集 · CBETA 全藏经 · 悉昙音义对照与 48kHz 梵音跟诵</text>
  <text x="328" y="364" font-family="'FreeSerif', Georgia, serif" font-size="22" fill="#6b513e">Authoritative Pan-Buddhist Sanskrit Dhāraṇī, CBETA Canon &amp; Scholarly Citation Archive</text>

  <!-- 4 Corpus Metric Pills -->
  <g transform="translate(88 424)" font-family="'Noto Sans CJK SC', 'FreeSans', sans-serif">
    <g transform="translate(0 0)">
      <rect width="242" height="76" rx="12" fill="#fffaf0" stroke="#d5b378" stroke-width="1.5" />
      <text x="18" y="34" font-size="26" font-weight="700" fill="#9c261b">14,522</text>
      <text x="18" y="59" font-size="16" fill="#5b4333">国际 30 大数据库真言陀罗尼</text>
    </g>
    <g transform="translate(260 0)">
      <rect width="242" height="76" rx="12" fill="#fffaf0" stroke="#d5b378" stroke-width="1.5" />
      <text x="18" y="34" font-size="26" font-weight="700" fill="#9c261b">5,017 部</text>
      <text x="18" y="59" font-size="16" fill="#5b4333">CBETA 全藏经与 30 语对照</text>
    </g>
    <g transform="translate(520 0)">
      <rect width="242" height="76" rx="12" fill="#fffaf0" stroke="#d5b378" stroke-width="1.5" />
      <text x="18" y="34" font-size="26" font-weight="700" fill="#9c261b">152,410</text>
      <text x="18" y="59" font-size="16" fill="#5b4333">原典核验功德引证 (v4.0)</text>
    </g>
    <g transform="translate(780 0)">
      <rect width="244" height="76" rx="12" fill="#fffaf0" stroke="#d5b378" stroke-width="1.5" />
      <text x="18" y="34" font-size="26" font-weight="700" fill="#9c261b">37,062</text>
      <text x="18" y="59" font-size="16" fill="#5b4333">梵汉英词典与悉昙四体拼读</text>
    </g>
  </g>

  <!-- Footer -->
  <text x="88" y="556" font-family="'FreeSans', sans-serif" font-size="20" font-weight="700" fill="#8f2419">https://sarvakosa.com</text>
  <text x="1112" y="556" text-anchor="end" font-family="'FreeSans', sans-serif" font-size="18" fill="#775c48">Siddhaṃ · Devanāgarī · IAST · 48kHz Neural VITS · Open Buddhist Knowledge Graph</text>
</svg>
"""


def _write_fallback_png(out_path: Path, width: int, height: int, rgb_top: tuple[int, int, int], rgb_bot: tuple[int, int, int]) -> None:
    """Zero-dependency pure Python PNG generator used only if Pillow is absent."""
    raw = bytearray()
    for y in range(height):
        raw.append(0)
        t = y / max(1, height - 1)
        r = int(rgb_top[0] * (1 - t) + rgb_bot[0] * t)
        g = int(rgb_top[1] * (1 - t) + rgb_bot[1] * t)
        b = int(rgb_top[2] * (1 - t) + rgb_bot[2] * t)
        row = bytes((r, g, b)) * width
        raw.extend(row)

    def chunk(tag: bytes, data: bytes) -> bytes:
        crc = zlib.crc32(tag + data) & 0xFFFFFFFF
        return struct.pack(">I", len(data)) + tag + data + struct.pack(">I", crc)

    ihdr = struct.pack(">IIBBBBB", width, height, 8, 2, 0, 0, 0)
    idat = zlib.compress(bytes(raw), 9)
    png = b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", ihdr) + chunk(b"IDAT", idat) + chunk(b"IEND", b"")
    out_path.write_bytes(png)


def _draw_seal_icon_pil(size: int, out_path: Path) -> None:
    from PIL import Image, ImageDraw

    # Oversample 2x for crisp anti-aliased edges
    ss = size * 2
    img = Image.new("RGBA", (ss, ss), (0, 0, 0, 0))
    draw = ImageDraw.Draw(img)

    pad = max(4, int(ss * 0.03))
    radius = int(ss * 0.22)

    # Vermilion diagonal gradient seal masked to rounded rectangle
    grad = Image.new("RGBA", (ss, ss), (0, 0, 0, 0))
    g_px = grad.load()
    for y in range(ss):
        for x in range(ss):
            t = (x + y) / max(1, 2 * (ss - 1))
            r = int(189 * (1 - t) + 134 * t)
            g = int(56 * (1 - t) + 28 * t)
            b = int(40 * (1 - t) + 20 * t)
            g_px[x, y] = (r, g, b, 255)

    mask = Image.new("L", (ss, ss), 0)
    mdraw = ImageDraw.Draw(mask)
    mdraw.rounded_rectangle([pad, pad, ss - pad, ss - pad], radius=radius, fill=255)
    img.paste(grad, (0, 0), mask)

    # Inner gold rim matching public/favicon.svg
    rim1 = int(ss * 0.105)
    rim1_r = int(ss * 0.15)
    rim1_w = max(2, int(ss * 0.024))
    draw.rounded_rectangle(
        [rim1, rim1, ss - rim1, ss - rim1],
        radius=rim1_r,
        outline=(245, 213, 153, 185),
        width=rim1_w,
    )

    rim2 = int(ss * 0.155)
    rim2_r = int(ss * 0.11)
    rim2_w = max(1, int(ss * 0.009))
    draw.rounded_rectangle(
        [rim2, rim2, ss - rim2, ss - rim2],
        radius=rim2_r,
        outline=(245, 213, 153, 85),
        width=rim2_w,
    )

    # Crisp centered Devanagari Om glyph
    font_om = _pick_font(LATIN_DEVA_BOLD_CANDIDATES, int(ss * 0.54))
    bbox = draw.textbbox((0, 0), "ॐ", font=font_om)
    tw = bbox[2] - bbox[0]
    th = bbox[3] - bbox[1]
    tx = (ss - tw) / 2 - bbox[0]
    ty = (ss - th) / 2 - bbox[1] - int(ss * 0.02)
    draw.text((tx, ty), "ॐ", font=font_om, fill=(255, 247, 232, 255))

    final_img = img.resize((size, size), Image.Resampling.LANCZOS)
    final_img.save(out_path, format="PNG", optimize=True)


def _draw_og_png_pil(out_path: Path) -> None:
    from PIL import Image, ImageDraw

    w, h = 1200, 630
    img = Image.new("RGB", (w, h), (251, 247, 238))
    px = img.load()

    # Warm parchment diagonal gradient with subtle golden halo behind seal
    for y in range(h):
        for x in range(w):
            t = (0.55 * x / w) + (0.45 * y / h)
            r = 251 * (1 - t) + 237 * t
            g = 247 * (1 - t) + 224 * t
            b = 238 * (1 - t) + 198 * t
            # Soft radial golden glow around seal center (186, 246)
            dist = math.hypot((x - 186) / 360.0, (y - 246) / 260.0)
            if dist < 1.0:
                glow = (1.0 - dist) ** 2 * 0.14
                r = r * (1 - glow) + 216 * glow
                g = g * (1 - glow) + 155 * glow
                b = b * (1 - glow) + 60 * glow
            px[x, y] = (int(r), int(g), int(b))

    draw = ImageDraw.Draw(img, "RGBA")

    # Subtle right-side mandala rings
    cx, cy = 1065, 315
    for rad, alpha, width in [(215, 34, 2), (175, 26, 2), (128, 28, 2), (76, 22, 1)]:
        draw.ellipse([cx - rad, cy - rad, cx + rad, cy + rad], outline=(184, 132, 51, alpha), width=width)
    for ang_deg in range(0, 180, 45):
        ang = math.radians(ang_deg)
        dx, dy = int(math.cos(ang) * 215), int(math.sin(ang) * 215)
        draw.line([cx - dx, cy - dy, cx + dx, cy + dy], fill=(184, 132, 51, 24), width=1)

    # Double manuscript border frame
    draw.rounded_rectangle([26, 26, w - 26, h - 26], radius=18, outline=(195, 149, 76, 150), width=2)
    draw.rounded_rectangle([36, 36, w - 36, h - 36], radius=13, outline=(195, 149, 76, 75), width=1)

    # Paste crisp 196x196 seal
    seal_tmp = Image.new("RGBA", (392, 392), (0, 0, 0, 0))
    s_px = seal_tmp.load()
    for y in range(392):
        for x in range(392):
            t = (x + y) / 782.0
            s_px[x, y] = (
                int(189 * (1 - t) + 134 * t),
                int(56 * (1 - t) + 28 * t),
                int(40 * (1 - t) + 20 * t),
                255,
            )
    s_mask = Image.new("L", (392, 392), 0)
    ImageDraw.Draw(s_mask).rounded_rectangle([0, 0, 391, 391], radius=76, fill=255)
    seal_card = Image.new("RGBA", (392, 392), (0, 0, 0, 0))
    seal_card.paste(seal_tmp, (0, 0), s_mask)
    s_draw = ImageDraw.Draw(seal_card)
    s_draw.rounded_rectangle([26, 26, 366, 366], radius=56, outline=(245, 213, 153, 188), width=7)
    s_draw.rounded_rectangle([46, 46, 346, 346], radius=42, outline=(245, 213, 153, 80), width=3)
    f_om = _pick_font(LATIN_DEVA_BOLD_CANDIDATES, 212)
    ob = s_draw.textbbox((0, 0), "ॐ", font=f_om)
    s_draw.text(
        ((392 - (ob[2] - ob[0])) / 2 - ob[0], (392 - (ob[3] - ob[1])) / 2 - ob[1] - 8),
        "ॐ",
        font=f_om,
        fill=(255, 247, 232, 255),
    )
    seal_196 = seal_card.resize((196, 196), Image.Resampling.LANCZOS)
    img.paste(seal_196, (88, 148), seal_196)

    # Fonts
    f_title_zh = _pick_font(CJK_BOLD_CANDIDATES, 74, index=2)
    f_title_skt = _pick_font(LATIN_DEVA_BOLD_CANDIDATES, 40)
    f_sub_zh = _pick_font(CJK_REG_CANDIDATES, 25, index=2)
    f_sub_en = _pick_font(LATIN_REG_CANDIDATES, 23)
    f_num = _pick_font(LATIN_DEVA_BOLD_CANDIDATES, 28)
    f_num_zh = _pick_font(CJK_BOLD_CANDIDATES, 24, index=2)
    f_lbl = _pick_font(CJK_REG_CANDIDATES, 15, index=2)
    f_url = _pick_font(LATIN_DEVA_BOLD_CANDIDATES, 22)
    f_foot = _pick_font(LATIN_SANS_CANDIDATES, 17)

    # Main Headings
    draw.text((326, 122), "梵音宝典", font=f_title_zh, fill=(35, 23, 16, 255))
    draw.text((328, 224), "Sarva-Dhāraṇī-Kośa", font=f_title_skt, fill=(143, 36, 25, 255))

    # Gold/Vermilion accent rule
    for rx in range(660):
        t = rx / 659.0
        if t < 0.45:
            u = t / 0.45
            col = (int(181 * (1 - u) + 201 * u), int(52 * (1 - u) + 147 * u), int(37 * (1 - u) + 59 * u), 240)
        else:
            u = (t - 0.45) / 0.55
            col = (201, 147, 59, int(240 * (1 - u * 0.8)))
        draw.line([328 + rx, 281, 328 + rx, 283], fill=col)

    draw.text(
        (328, 300),
        "权威梵文陀罗尼全集 · CBETA 全藏经 · 悉昙音义对照与 48kHz 梵音跟诵",
        font=f_sub_zh,
        fill=(75, 53, 38, 255),
    )
    draw.text(
        (328, 344),
        "Authoritative Pan-Buddhist Sanskrit Dhāraṇī, CBETA Canon & Scholarly Citation Archive",
        font=f_sub_en,
        fill=(107, 81, 62, 255),
    )

    # 4 Corpus Metric Cards
    cards = [
        ("14,522", "", "国际 30 大数据库真言陀罗尼"),
        ("5,017", " 部", "CBETA 全藏经与 30 语对照"),
        ("152,410", "", "原典核验功德引证 (v4.0)"),
        ("37,062", "", "梵汉英词典与悉昙四体拼读"),
    ]
    for idx, (num, suffix, label) in enumerate(cards):
        cx0 = 88 + idx * 260
        cy0 = 424
        cw = 244 if idx == 3 else 242
        draw.rounded_rectangle(
            [cx0, cy0, cx0 + cw, cy0 + 76],
            radius=12,
            fill=(255, 250, 240, 242),
            outline=(213, 179, 120, 220),
            width=2,
        )
        draw.text((cx0 + 18, cy0 + 10), num, font=f_num, fill=(156, 38, 27, 255))
        if suffix:
            nb = draw.textbbox((cx0 + 18, cy0 + 10), num, font=f_num)
            draw.text((nb[2] + 4, cy0 + 9), suffix.strip(), font=f_num_zh, fill=(156, 38, 27, 255))
        draw.text((cx0 + 18, cy0 + 46), label, font=f_lbl, fill=(91, 67, 51, 255))

    # Footer
    draw.text((88, 540), "https://sarvakosa.com", font=f_url, fill=(143, 36, 25, 255))
    footer_right = "Siddhaṃ · Devanāgarī · IAST · 48kHz Neural VITS · Open Buddhist Knowledge Graph"
    fb = draw.textbbox((0, 0), footer_right, font=f_foot)
    draw.text((1112 - (fb[2] - fb[0]), 543), footer_right, font=f_foot, fill=(119, 92, 72, 255))

    img.save(out_path, format="PNG", optimize=True)


def main() -> None:
    PUBLIC.mkdir(parents=True, exist_ok=True)
    svg_path = PUBLIC / "og-image.svg"
    svg_path.write_text(build_og_svg(), encoding="utf-8")

    try:
        import PIL  # noqa: F401

        _draw_og_png_pil(PUBLIC / "og-image.png")
        _draw_seal_icon_pil(180, PUBLIC / "apple-touch-icon.png")
        _draw_seal_icon_pil(192, PUBLIC / "icon-192.png")
        _draw_seal_icon_pil(512, PUBLIC / "icon-512.png")
        mode = "Pillow"
    except ImportError:
        _write_fallback_png(PUBLIC / "og-image.png", 1200, 630, (251, 247, 238), (237, 224, 198))
        _write_fallback_png(PUBLIC / "apple-touch-icon.png", 180, 180, (181, 52, 37), (134, 28, 20))
        _write_fallback_png(PUBLIC / "icon-192.png", 192, 192, (181, 52, 37), (134, 28, 20))
        _write_fallback_png(PUBLIC / "icon-512.png", 512, 512, (181, 52, 37), (134, 28, 20))
        mode = "stdlib-fallback"

    for name in ["og-image.svg", "og-image.png", "apple-touch-icon.png", "icon-192.png", "icon-512.png"]:
        p = PUBLIC / name
        print(f"  [brand:{mode}] public/{name}: {p.stat().st_size:,} bytes")


if __name__ == "__main__":
    main()
