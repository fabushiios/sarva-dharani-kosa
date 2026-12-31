#!/usr/bin/env python3
"""
scripts/build-rare-han-fonts.py

Builds versioned, unicode-range-chunked `Sarva Rare Han` WOFF2 webfonts from the
official CC0 1.0 Public Domain Jigmo (字雲, 2025-09-12) TrueType font family,
guaranteeing 100% zero-tofu glyph coverage for:
  1. Every glyph previously included in SarvaRareHan-Ext / SarvaRareHan-BMP;
  2. Every Unicode character in the official CBETA Gaiji database (cbeta_gaiji.json)
     across BMP, CJK Ext-A, Ext-B, Ext-C, Ext-D, Ext-E, Ext-F, Ext-G, Ext-H, Ext-I,
     Compatibility Ideographs, Compatibility Supplement, and CJK Radicals/Strokes.

Each chunk is matched to a tight CSS `unicode-range` in `src/index.css` so browsers
download 0 KB on normal pages and lazily fetch only the tiny needed block on demand.

Usage:
  /tmp/font-venv/bin/python scripts/build-rare-han-fonts.py \
    --jigmo-dir /tmp/jigmo \
    --gaiji data/raw/unihan/cbeta_gaiji.json \
    --out-dir public/fonts
"""
import argparse
import json
import os
from fontTools.subset import Options, Subsetter
from fontTools.ttLib import TTFont


def build_subset(ttf_path: str, cps: set[int], out_path: str, style_sub: str) -> tuple[int, int, int]:
    font = TTFont(ttf_path)
    avail = set(font.getBestCmap().keys())
    target = cps & avail
    missing = cps - avail

    opts = Options()
    opts.flavor = "woff2"
    opts.layout_features = []
    opts.hinting = False
    opts.desubroutinize = False
    opts.drop_tables += ["GSUB", "GPOS", "GDEF", "DSIG", "hdmx", "VDMX", "LTSH"]

    subsetter = Subsetter(options=opts)
    subsetter.populate(unicodes=target)
    subsetter.subset(font)

    name_tbl = font["name"]
    for rec in name_tbl.names:
        if rec.nameID == 1:
            rec.string = "Sarva Rare Han"
        elif rec.nameID == 4:
            rec.string = f"Sarva Rare Han {style_sub}"
        elif rec.nameID == 6:
            rec.string = f"SarvaRareHan-{style_sub.replace(' ', '')}"

    font.flavor = "woff2"
    font.save(out_path)
    with open(out_path, "rb") as fp:
        magic = fp.read(4)
    if magic != b"wOF2":
        raise SystemExit(f"Expected WOFF2 magic wOF2 in {out_path}, got {magic!r}")
    size_bytes = os.path.getsize(out_path)
    print(
        f"  {os.path.basename(out_path)}: {len(target)} glyphs "
        f"({len(missing)} missing in TTF), {size_bytes / 1024:.1f} KB"
    )
    return len(target), len(missing), size_bytes


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--jigmo-dir", default="/tmp/jigmo")
    parser.add_argument("--gaiji", default="data/raw/unihan/cbeta_gaiji.json")
    parser.add_argument("--out-dir", default="public/fonts")
    args = parser.parse_args()

    with open(args.gaiji, encoding="utf-8") as f:
        gaiji = json.load(f)

    # Preserve 100% of previously bundled glyphs if baseline files exist
    prev_ext_cps: set[int] = set()
    prev_bmp_cps: set[int] = set()
    old_ext_path = os.path.join(args.out_dir, "SarvaRareHan-Ext.woff2")
    old_bmp_path = os.path.join(args.out_dir, "SarvaRareHan-BMP.woff2")
    if os.path.exists(old_ext_path):
        prev_ext_cps = set(TTFont(old_ext_path).getBestCmap().keys())
    if os.path.exists(old_bmp_path):
        prev_bmp_cps = set(TTFont(old_bmp_path).getBestCmap().keys())

    bmp_cps: set[int] = set(prev_bmp_cps)
    exta_cps: set[int] = set()
    sip_cps: set[int] = set()
    tip_cps: set[int] = set()

    def bucket_cp(cp: int) -> None:
        if 0x4E00 <= cp <= 0x9F9F:
            bmp_cps.add(cp)
        elif (
            (0x2E80 <= cp <= 0x2FDF)
            or (0x31C0 <= cp <= 0x31EF)
            or (0x3400 <= cp <= 0x4DBF)
            or (0x9FA0 <= cp <= 0x9FFF)
            or (0xF900 <= cp <= 0xFAFF)
        ):
            exta_cps.add(cp)
        elif 0x20000 <= cp <= 0x2FA1F:
            sip_cps.add(cp)
        elif 0x30000 <= cp <= 0x3347F:
            tip_cps.add(cp)

    for cp in prev_ext_cps:
        bucket_cp(cp)

    for v in gaiji.values():
        u = v.get("uni_char") or ""
        if len(u) == 1:
            bucket_cp(ord(u))

    extb1_cps = {cp for cp in sip_cps if 0x20000 <= cp <= 0x237FF}
    extb2_cps = {cp for cp in sip_cps if 0x23800 <= cp <= 0x26FFF}
    extb3_cps = {cp for cp in sip_cps if 0x27000 <= cp <= 0x2A6DF}
    extcde_cps = {cp for cp in sip_cps if 0x2A700 <= cp <= 0x2CEAF}
    extf_cps = {cp for cp in sip_cps if 0x2CEB0 <= cp <= 0x2FA1F}

    print(
        f"Building Sarva Rare Han v2 WOFF2 chunks: "
        f"BMP={len(bmp_cps)}, ExtA={len(exta_cps)}, "
        f"ExtB1={len(extb1_cps)}, ExtB2={len(extb2_cps)}, ExtB3={len(extb3_cps)}, "
        f"ExtCDE={len(extcde_cps)}, ExtF={len(extf_cps)}, ExtGH={len(tip_cps)}"
    )

    jigmo1 = os.path.join(args.jigmo_dir, "Jigmo.ttf")
    jigmo2 = os.path.join(args.jigmo_dir, "Jigmo2.ttf")
    jigmo3 = os.path.join(args.jigmo_dir, "Jigmo3.ttf")

    os.makedirs(args.out_dir, exist_ok=True)
    specs = [
        (jigmo1, bmp_cps, "SarvaRareHan-BMP-v2.woff2", "BMP Regular"),
        (jigmo1, exta_cps, "SarvaRareHan-ExtA-v2.woff2", "ExtA Regular"),
        (jigmo2, extb1_cps, "SarvaRareHan-ExtB1-v2.woff2", "ExtB1 Regular"),
        (jigmo2, extb2_cps, "SarvaRareHan-ExtB2-v2.woff2", "ExtB2 Regular"),
        (jigmo2, extb3_cps, "SarvaRareHan-ExtB3-v2.woff2", "ExtB3 Regular"),
        (jigmo2, extcde_cps, "SarvaRareHan-ExtCDE-v2.woff2", "ExtCDE Regular"),
        (jigmo2, extf_cps, "SarvaRareHan-ExtF-v2.woff2", "ExtF Regular"),
        (jigmo3, tip_cps, "SarvaRareHan-ExtGH-v2.woff2", "ExtGH Regular"),
    ]

    total_glyphs = 0
    total_missing = 0
    total_bytes = 0
    for ttf, cps, fname, style in specs:
        g, m, b = build_subset(ttf, cps, os.path.join(args.out_dir, fname), style)
        total_glyphs += g
        total_missing += m
        total_bytes += b

    print(
        f"Done: {total_glyphs} total glyphs across {len(specs)} WOFF2 chunks "
        f"({total_missing} missing), {total_bytes / (1024 * 1024):.2f} MiB total."
    )
    if total_missing > 0:
        raise SystemExit(f"Unexpected missing glyphs in Jigmo TTFs: {total_missing}")


if __name__ == "__main__":
    main()
