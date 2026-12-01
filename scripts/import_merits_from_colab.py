#!/usr/bin/env python3
"""
scripts/import_merits_from_colab.py

Imports the Colab-generated `merits-index-v1.json.gz` and `merits-catalog-patch.json.gz`
into `public/corpus/`, validates schema & quote grounding statistics, and prints a coverage report.

Usage:
  python3 scripts/import_merits_from_colab.py \
      --index /path/to/merits-index-v1.json.gz \
      --patch /path/to/merits-catalog-patch.json.gz
"""
from __future__ import annotations

import argparse
import gzip
import json
import pathlib
import shutil


def main() -> None:
    parser = argparse.ArgumentParser(description="Validate & install Colab merits artifacts into public/corpus/.")
    parser.add_argument("--index", required=True, help="Path to merits-index-v1.json.gz exported by Colab")
    parser.add_argument("--patch", default="", help="Optional path to merits-catalog-patch.json.gz exported by Colab")
    parser.add_argument("--repo-root", default=".", help="Path to sarva-dharani-kosa repo root")
    args = parser.parse_args()

    repo = pathlib.Path(args.repo_root).resolve()
    idx_src = pathlib.Path(args.index).resolve()
    assert idx_src.exists(), f"Index file not found: {idx_src}"

    data = json.loads(gzip.decompress(idx_src.read_bytes()))
    assert isinstance(data, dict) and isinstance(data.get("entries"), dict), "Invalid merits-index-v1 schema"

    entries = data["entries"]
    total = len(entries)
    with_merits = sum(1 for v in entries.values() if v.get("hasMerits") and v.get("shortSummaryZh"))
    grounded = sum(
        1 for v in entries.values() if v.get("hasMerits") and v.get("provenance") in ("llm-grounded", "curated-llm-refined")
    )

    out_corpus = repo / "public/corpus"
    out_corpus.mkdir(parents=True, exist_ok=True)

    dest_index = out_corpus / "merits-index-v1.json.gz"
    shutil.copy2(idx_src, dest_index)

    if args.patch:
        patch_src = pathlib.Path(args.patch).resolve()
        assert patch_src.exists(), f"Patch file not found: {patch_src}"
        patch_data = json.loads(gzip.decompress(patch_src.read_bytes()))
        assert isinstance(patch_data, dict), "Invalid merits-catalog-patch schema"
        dest_patch = out_corpus / "merits-catalog-patch.json.gz"
        shutil.copy2(patch_src, dest_patch)
        print(f"Installed catalog patch: {dest_patch} ({len(patch_data):,} merit rows, {dest_patch.stat().st_size/1e3:.1f} KB)")

    print(f"Installed merits index:  {dest_index} ({dest_index.stat().st_size/1e6:.2f} MB)")
    print(f"Models: {data.get('models') or data.get('model')} | Generated: {data.get('generatedAt')}")
    print(f"Total entries: {total:,} | With merits: {with_merits:,} ({with_merits/max(1,total)*100:.1f}%) | Grounded/Curated: {grounded:,}")


if __name__ == "__main__":
    main()
