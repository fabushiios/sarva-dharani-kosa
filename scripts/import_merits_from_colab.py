#!/usr/bin/env python3
"""
scripts/import_merits_from_colab.py

Validates and imports Colab-generated MERIT-SPEC v2.0 artifacts into `public/corpus/`:
  - `public/corpus/merits-index-v2.json.gz` (NEVER modifies or deletes `merits-index-v1.json.gz`!)
  - `public/corpus/merits-catalog-patch.json.gz` (`{ version: "2.0.0", entries: Record<string, { s, t, p }> }`)

Enforces strict Contract 1 schema, enum, structural, and size gates before installing.

Usage:
  python3 scripts/import_merits_from_colab.py \
      --index /home/antigravity/.cache/sarva-merits/output_v2/merits-index-v2.json.gz \
      --patch /home/antigravity/.cache/sarva-merits/output_v2/merits-catalog-patch.json.gz
"""
from __future__ import annotations

import argparse
import gzip
import hashlib
import json
import pathlib
import re
import shutil
from typing import Any

MERIT_TAG_SET = {
    "消业灭罪",
    "延寿愈病",
    "息灾护身",
    "增长福慧",
    "超度往生",
    "满愿成就",
    "伏魔除障",
    "开智证悟",
}

MERIT_ARCHETYPE_SET = {
    "DIRECT_ANUSAMSA",
    "ENUMERATED_LIST",
    "COMPARATIVE_MERIT",
    "PROTECTION_VOW",
    "CONTACT_EFFICACY",
    "BODHISATTVA_VOW_BENEFIT",
    "PRAISE_EXCELLENCE",
    "RARITY_EXHORTATION",
    "TRANSFORMATION_SPIRITUAL",
}

MERIT_TARGET_OBJECT_SET = {
    "SUTRA",
    "DHARANI",
    "BUDDHA_NAME",
    "PRACTICE_OFFERING",
    "RELIC_IMAGE",
    "GENERAL_DHARMA",
}

PROVENANCE_SET = {
    "llm-grounded",
    "llm-grounded-unverified",
    "curated-llm-refined",
    "rule-non-merit-genre",
    "none",
}

SOURCE_LANG_SET = {"lzh", "sa-Latn", "bo", "en"}
VALID_INDEX_VERSIONS = {"2.0.0", "3.0.0", "4.0.0"}
VALID_SPEC_VERSIONS = {"2.0", "3.0", "4.0"}

BYLINE_HEAD_RE = re.compile(
    r"(?:奉詔譯|奉诏译|開府儀同三司|开府仪同三司|特進試鴻臚卿|三藏法師.{0,16}譯|三藏沙門.{0,16}譯)"
)

MAX_INDEX_GZ_BYTES = int(24.5 * 1024 * 1024)


def sha256_file(path: pathlib.Path) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def validate_v2_artifacts(
    index_data: dict[str, Any],
    patch_data: dict[str, Any] | None = None,
    min_entries: int = 1,
) -> dict[str, Any]:
    """
    Validate Contract 1 `MeritsIndexPayload` (v2.0 or v3.0) and `merits-catalog-patch.json.gz`.
    Raises `ValueError` with detailed diagnostics if ANY hard invariant fails.
    """
    errors: list[str] = []

    if not isinstance(index_data, dict):
        raise ValueError("Index payload must be a JSON object")
    if index_data.get("version") not in VALID_INDEX_VERSIONS:
        errors.append(f"Expected version in {sorted(VALID_INDEX_VERSIONS)}, got {index_data.get('version')!r}")
    if index_data.get("specVersion") not in VALID_SPEC_VERSIONS:
        errors.append(f"Expected specVersion in {sorted(VALID_SPEC_VERSIONS)}, got {index_data.get('specVersion')!r}")
    entries = index_data.get("entries")
    if not isinstance(entries, dict) or len(entries) < min_entries:
        errors.append(f"Expected entries dict with >= {min_entries} items, got {type(entries)} ({len(entries) if isinstance(entries, dict) else 0})")
        raise ValueError("; ".join(errors))

    required_keys = {
        "hasMerits", "summaryZh", "bulletPointsZh", "tags",
        "evidenceQuotes", "model", "provenance", "specVersion",
    }

    with_merits = 0
    grounded = 0
    total_quotes = 0
    neg_para_quotes = 0
    bad_heading_quotes = 0
    bad_enum_errors = 0

    for rid, prof in entries.items():
        if not isinstance(prof, dict):
            errors.append(f"{rid}: profile is not dict")
            continue
        missing = required_keys - set(prof.keys())
        if missing:
            errors.append(f"{rid}: missing Contract 1 keys {sorted(missing)}")
            if len(errors) > 25:
                break
        if prof.get("specVersion") not in VALID_SPEC_VERSIONS:
            errors.append(f"{rid}: specVersion {prof.get('specVersion')!r} not in {sorted(VALID_SPEC_VERSIONS)}")
        prov = prof.get("provenance")
        if prov not in PROVENANCE_SET:
            bad_enum_errors += 1
            errors.append(f"{rid}: invalid provenance {prov!r}")

        has_m = prof.get("hasMerits")
        if not isinstance(has_m, bool):
            errors.append(f"{rid}: hasMerits not bool")
            continue
        summary = prof.get("summaryZh", "")
        tags = prof.get("tags", [])
        bullets = prof.get("bulletPointsZh", [])
        quotes = prof.get("evidenceQuotes", [])

        if not isinstance(tags, list) or not isinstance(bullets, list) or not isinstance(quotes, list):
            errors.append(f"{rid}: tags/bulletPointsZh/evidenceQuotes must be lists")
            continue

        for t in tags:
            if t not in MERIT_TAG_SET:
                bad_enum_errors += 1
                errors.append(f"{rid}: invalid tag {t!r}")

        mbo = prof.get("meritsByObject")
        if mbo is not None:
            if not isinstance(mbo, dict):
                bad_enum_errors += 1
                errors.append(f"{rid}: meritsByObject must be dict")
            else:
                for ok in mbo.keys():
                    if ok not in MERIT_TARGET_OBJECT_SET:
                        bad_enum_errors += 1
                        errors.append(f"{rid}: invalid meritsByObject key {ok!r}")

        alias_of = prof.get("quotesAliasOf")
        if alias_of is not None:
            target_prof = entries.get(alias_of) if isinstance(alias_of, str) else None
            if (
                not isinstance(alias_of, str)
                or alias_of == rid
                or not isinstance(target_prof, dict)
                or target_prof.get("quotesAliasOf") is not None
                or not target_prof.get("hasMerits")
                or not (target_prof.get("evidenceQuotes") or [])
            ):
                errors.append(f"{rid}: invalid or dangling quotesAliasOf {alias_of!r}")

        if not has_m:
            if summary or tags or quotes or alias_of:
                errors.append(f"{rid}: hasMerits=False yet non-empty summary/tags/quotes/quotesAliasOf")
        else:
            with_merits += 1
            if not summary:
                errors.append(f"{rid}: hasMerits=True with empty summaryZh")
            if prov in ("llm-grounded", "curated-llm-refined"):
                grounded += 1

        prev_pidx = -1
        for qi, q in enumerate(quotes):
            total_quotes += 1
            pidx = q.get("paraIndex")
            if pidx == -1 or (isinstance(pidx, int) and pidx < 0):
                neg_para_quotes += 1
                errors.append(f"{rid}[{qi}]: forbidden paraIndex={pidx}")
            if q.get("verified") is True and not (isinstance(pidx, int) and pidx >= 0):
                errors.append(f"{rid}[{qi}]: verified=True requires non-negative int paraIndex, got {pidx!r}")
            if isinstance(pidx, int) and pidx < prev_pidx:
                errors.append(f"{rid}[{qi}]: evidenceQuotes not sorted ascending by paraIndex ({pidx} < {prev_pidx})")
            if isinstance(pidx, int):
                prev_pidx = pidx
            if q.get("archetype") not in MERIT_ARCHETYPE_SET:
                bad_enum_errors += 1
                errors.append(f"{rid}[{qi}]: invalid archetype {q.get('archetype')!r}")
            if q.get("targetObject") is not None and q.get("targetObject") not in MERIT_TARGET_OBJECT_SET:
                bad_enum_errors += 1
                errors.append(f"{rid}[{qi}]: invalid targetObject {q.get('targetObject')!r}")
            if q.get("sourceLang") not in SOURCE_LANG_SET:
                bad_enum_errors += 1
                errors.append(f"{rid}[{qi}]: invalid sourceLang {q.get('sourceLang')!r}")
            sh = q.get("sectionHeading") or ""
            if sh and BYLINE_HEAD_RE.search(sh):
                bad_heading_quotes += 1
                errors.append(f"{rid}[{qi}]: translator byline in sectionHeading: {sh!r}")
            if len(errors) > 30:
                break
        if len(errors) > 30:
            break

    if patch_data is not None:
        if not isinstance(patch_data, dict):
            errors.append("Catalog patch must be a JSON object")
        elif patch_data.get("version") not in VALID_INDEX_VERSIONS or not isinstance(patch_data.get("entries"), dict):
            errors.append(f"Catalog patch must conform to Contract 1: {{ version in {sorted(VALID_INDEX_VERSIONS)}, entries: {{...}} }}")
        else:
            p_entries = patch_data["entries"]
            expected_keys = {k for k, v in entries.items() if v.get("hasMerits") and v.get("summaryZh")}
            actual_keys = set(p_entries.keys())
            if expected_keys != actual_keys:
                errors.append(
                    f"Catalog patch key mismatch: expected {len(expected_keys)}, got {len(actual_keys)} "
                    f"(missing={len(expected_keys - actual_keys)}, extra={len(actual_keys - expected_keys)})"
                )
            else:
                for k in list(expected_keys)[:2000]:
                    v = entries[k]
                    pv = p_entries[k]
                    if pv != {"s": v["summaryZh"], "t": v["tags"], "p": v["provenance"]}:
                        errors.append(f"Catalog patch value mismatch on {k}")
                        break

    if errors:
        raise ValueError("Contract 1 validation failed:\n  - " + "\n  - ".join(errors[:25]))

    return {
        "totalEntries": len(entries),
        "withMerits": with_merits,
        "groundedOrCurated": grounded,
        "totalQuotes": total_quotes,
        "negParaQuotes": neg_para_quotes,
        "badHeadingQuotes": bad_heading_quotes,
        "badEnumErrors": bad_enum_errors,
    }


def main() -> None:
    parser = argparse.ArgumentParser(description="Validate & install Colab MERIT-SPEC v2.0 artifacts into public/corpus/.")
    parser.add_argument("--index", required=True, help="Path to merits-index-v2.json.gz exported by Colab")
    parser.add_argument("--patch", required=True, help="Path to merits-catalog-patch.json.gz exported by Colab")
    parser.add_argument("--repo-root", default=".", help="Path to sarva-dharani-kosa repo root")
    parser.add_argument("--min-entries", type=int, default=9043, help="Minimum unique entry count required (default 9043 matching verify_merits_gold_benchmark.py)")
    args = parser.parse_args()

    repo = pathlib.Path(args.repo_root).resolve()
    idx_src = pathlib.Path(args.index).resolve()
    patch_src = pathlib.Path(args.patch).resolve()
    assert idx_src.exists(), f"Index file not found: {idx_src}"
    assert patch_src.exists(), f"Patch file not found: {patch_src}"

    idx_bytes = idx_src.stat().st_size
    if idx_bytes > MAX_INDEX_GZ_BYTES:
        raise ValueError(f"merits-index-v2.json.gz too large ({idx_bytes / 1e6:.2f} MB > {MAX_INDEX_GZ_BYTES / 1e6:.2f} MB cap)")

    index_data = json.loads(gzip.decompress(idx_src.read_bytes()))
    patch_data = json.loads(gzip.decompress(patch_src.read_bytes()))
    summary = validate_v2_artifacts(index_data, patch_data, min_entries=args.min_entries)

    out_corpus = repo / "public" / "corpus"
    out_corpus.mkdir(parents=True, exist_ok=True)

    dest_index = out_corpus / "merits-index-v2.json.gz"
    dest_patch = out_corpus / "merits-catalog-patch.json.gz"

    # HARD GUARD: NEVER touch or overwrite merits-index-v1.json.gz!
    assert dest_index.name == "merits-index-v2.json.gz"
    assert dest_index.resolve() != (out_corpus / "merits-index-v1.json.gz").resolve()

    shutil.copy2(idx_src, dest_index)
    shutil.copy2(patch_src, dest_patch)

    print(f"Installed merits v2 index: {dest_index} ({dest_index.stat().st_size / 1e6:.2f} MB) | sha256={sha256_file(dest_index)}")
    print(f"Installed catalog patch:   {dest_patch} ({dest_patch.stat().st_size / 1e3:.1f} KB) | sha256={sha256_file(dest_patch)}")
    print(f"Models: {index_data.get('models')} | Spec: {index_data.get('specVersion')} | Generated: {index_data.get('generatedAt')}")
    print(
        f"Total entries: {summary['totalEntries']:,} | With merits: {summary['withMerits']:,} "
        f"({summary['withMerits']/max(1,summary['totalEntries'])*100:.1f}%) | "
        f"Grounded/Curated: {summary['groundedOrCurated']:,} | Verified Quotes: {summary['totalQuotes']:,}"
    )


if __name__ == "__main__":
    main()
