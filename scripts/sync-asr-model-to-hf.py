#!/usr/bin/env python3
"""
scripts/sync-asr-model-to-hf.py

Idempotently mirrors the on-device phone recognizers:
1. Primary SOTA: `anyspeech/zipa-small-crctc-ns-700k` (model.int8.onnx, CC-BY-NC-SA-4.0)
   -> `asr/zipa-small-crctc-ns-700k.int8.onnx`
2. Fallback: `anyspeech/zipa-small-crctc-500k` (model.int8.onnx, CC-BY-4.0)
   -> `asr/zipa-small-crctc-500k.int8.onnx`

into the project's Hugging Face model repository (`bhrum108/sarva-dharani-kosa-tts`)
so Cloudflare Pages `/hf-cdn/asr/...` can serve them in China and globally.

Requires `HF_TOKEN` (with Write permission on the target repo) in the environment.
Safe to run repeatedly: skips download/upload if the exact target file is already present.
"""

from __future__ import annotations

import hashlib
import os
import sys
import urllib.request
from dataclasses import dataclass
from pathlib import Path

from huggingface_hub import CommitOperationAdd, HfApi, hf_hub_download

MIN_BYTES = 50 * 1024 * 1024
TARGET_REPO = os.environ.get("HF_MODEL_REPO_ID", "bhrum108/sarva-dharani-kosa-tts").strip()


@dataclass(frozen=True)
class ModelMirrorSpec:
    name: str
    upstream_repo: str
    upstream_file: str
    expected_sha256: str
    target_model_path: str
    target_notice_path: str
    notice_text: str


MODEL_SPECS: tuple[ModelMirrorSpec, ...] = (
    ModelMirrorSpec(
        name="ZIPA Small CR-CTC NS 700k (int8 ONNX)",
        upstream_repo="anyspeech/zipa-small-crctc-ns-700k",
        upstream_file="model.int8.onnx",
        expected_sha256="c0a74847edb1224f90a5a1d20c501f81d841439e0692f8e32d1fe6bd94beaa77",
        target_model_path="asr/zipa-small-crctc-ns-700k.int8.onnx",
        target_notice_path="asr/NOTICE-ZIPA-NS-700K-CC-BY-NC-SA-4.0.txt",
        notice_text="""ZIPA Small CR-CTC Noisy-Student 700k (int8 ONNX)
================================================

Upstream model: https://huggingface.co/anyspeech/zipa-small-crctc-ns-700k
Upstream file : model.int8.onnx
SHA-256       : c0a74847edb1224f90a5a1d20c501f81d841439e0692f8e32d1fe6bd94beaa77
License       : Creative Commons Attribution-NonCommercial-ShareAlike 4.0 International (CC-BY-NC-SA-4.0)
                https://creativecommons.org/licenses/by-nc-sa/4.0/

Mirrored unmodified for non-commercial browser-side on-device phonetic read-along in Sarva-Dhāraṇī-Kośa.
All credit to the ZIPA authors (Zhu et al., anyspeech).
""",
    ),
    ModelMirrorSpec(
        name="ZIPA Small CR-CTC 500k (int8 ONNX)",
        upstream_repo="anyspeech/zipa-small-crctc-500k",
        upstream_file="model.int8.onnx",
        expected_sha256="d0e28b68164e8b1fbd6105100c01798828aa0855000ce9bbbd1a2cec233adf13",
        target_model_path="asr/zipa-small-crctc-500k.int8.onnx",
        target_notice_path="asr/NOTICE-ZIPA-CC-BY-4.0.txt",
        notice_text="""ZIPA Small CR-CTC 500k (int8 ONNX)
===================================

Upstream model: https://huggingface.co/anyspeech/zipa-small-crctc-500k
Upstream file : model.int8.onnx
SHA-256       : d0e28b68164e8b1fbd6105100c01798828aa0855000ce9bbbd1a2cec233adf13
License       : Creative Commons Attribution 4.0 International (CC-BY-4.0)
                https://creativecommons.org/licenses/by/4.0/

Mirrored unmodified for browser-side on-device phonetic read-along in Sarva-Dhāraṇī-Kośa.
All credit to the ZIPA authors (Zhu et al., anyspeech).
""",
    ),
)


def sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(1024 * 1024), b""):
            h.update(chunk)
    return h.hexdigest()


def verify_public_head(url: str) -> int:
    req = urllib.request.Request(url, method="HEAD")
    with urllib.request.urlopen(req, timeout=30) as resp:
        if resp.status != 200:
            raise RuntimeError(f"HEAD {url} returned HTTP {resp.status}")
        length = int(resp.headers.get("Content-Length") or "0")
        if length < MIN_BYTES:
            raise RuntimeError(f"HEAD {url} Content-Length too small: {length}")
        return length


def sync_single_model(api: HfApi, existing: dict[str, object], spec: ModelMirrorSpec) -> None:
    model_info = existing.get(spec.target_model_path)
    model_size = getattr(model_info, "size", 0) or 0
    if model_info is not None and model_size >= MIN_BYTES and spec.target_notice_path in existing:
        print(
            f"Already synced: {TARGET_REPO}/{spec.target_model_path} "
            f"({model_size / (1024 * 1024):.1f} MiB) + notice."
        )
        return

    print(f"Downloading {spec.upstream_repo}/{spec.upstream_file} ...")
    local_path = Path(
        hf_hub_download(repo_id=spec.upstream_repo, filename=spec.upstream_file, repo_type="model")
    )
    actual_size = local_path.stat().st_size
    if actual_size < MIN_BYTES:
        raise RuntimeError(f"Downloaded file unexpectedly small: {actual_size} bytes")

    actual_sha = sha256_file(local_path)
    if actual_sha != spec.expected_sha256:
        raise RuntimeError(
            f"SHA-256 mismatch for {spec.upstream_repo}/{spec.upstream_file}: "
            f"expected {spec.expected_sha256}, got {actual_sha}"
        )
    print(f"Verified SHA-256 ({actual_size / (1024 * 1024):.1f} MiB): {actual_sha}")

    operations = [
        CommitOperationAdd(path_in_repo=spec.target_model_path, path_or_fileobj=str(local_path)),
        CommitOperationAdd(
            path_in_repo=spec.target_notice_path,
            path_or_fileobj=spec.notice_text.encode("utf-8"),
        ),
    ]
    print(f"Uploading to {TARGET_REPO} ({spec.target_model_path}) ...")
    commit_info = api.create_commit(
        repo_id=TARGET_REPO,
        repo_type="model",
        operations=operations,
        commit_message=f"Mirror {spec.name} for on-device phonetic chanting",
    )
    print(f"Upload commit created: {commit_info.commit_url}")

    public_url = f"https://huggingface.co/{TARGET_REPO}/resolve/main/{spec.target_model_path}"
    size = verify_public_head(public_url)
    print(f"Verified public HF URL OK: {public_url} ({size / (1024 * 1024):.1f} MiB)")


def main() -> int:
    token = (os.environ.get("HF_TOKEN") or "").strip()
    if not token:
        print("HF_TOKEN is not set; skipping ASR model sync.", file=sys.stderr)
        return 1

    api = HfApi(token=token)
    all_paths = [p for spec in MODEL_SPECS for p in (spec.target_model_path, spec.target_notice_path)]
    existing: dict[str, object] = {}
    try:
        for info in api.get_paths_info(
            repo_id=TARGET_REPO,
            paths=all_paths,
            repo_type="model",
        ):
            existing[info.path] = info
    except Exception as exc:
        print(f"Note: could not pre-check target paths ({exc}); checking via repo_info...")
        repo = api.repo_info(repo_id=TARGET_REPO, repo_type="model", files_metadata=True)
        path_set = set(all_paths)
        for sib in repo.siblings or []:
            if sib.rfilename in path_set:
                existing[sib.rfilename] = sib

    for spec in MODEL_SPECS:
        sync_single_model(api, existing, spec)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
