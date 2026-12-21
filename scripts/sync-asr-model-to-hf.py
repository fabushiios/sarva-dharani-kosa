#!/usr/bin/env python3
"""
scripts/sync-asr-model-to-hf.py

Idempotently mirrors the on-device phone recognizer (ZIPA small CR-CTC int8, CC-BY-4.0)
from `anyspeech/zipa-small-crctc-500k` into the project's Hugging Face model repository
(`bhrum108/sarva-dharani-kosa-tts`) at `asr/zipa-small-crctc-500k.int8.onnx` so that
Cloudflare Pages `/hf-cdn/asr/zipa-small-crctc-500k.int8.onnx` can serve it in China.

Requires `HF_TOKEN` (with Write permission on the target repo) in the environment.
Safe to run repeatedly: skips download/upload if the exact target file is already present.
"""

from __future__ import annotations

import hashlib
import os
import sys
import urllib.request
from pathlib import Path

from huggingface_hub import CommitOperationAdd, HfApi, hf_hub_download

UPSTREAM_REPO = "anyspeech/zipa-small-crctc-500k"
UPSTREAM_FILE = "model.int8.onnx"
EXPECTED_SHA256 = "d0e28b68164e8b1fbd6105100c01798828aa0855000ce9bbbd1a2cec233adf13"
MIN_BYTES = 50 * 1024 * 1024

TARGET_REPO = os.environ.get("HF_MODEL_REPO_ID", "bhrum108/sarva-dharani-kosa-tts").strip()
TARGET_MODEL_PATH = "asr/zipa-small-crctc-500k.int8.onnx"
TARGET_NOTICE_PATH = "asr/NOTICE-ZIPA-CC-BY-4.0.txt"

NOTICE_TEXT = """ZIPA Small CR-CTC 500k (int8 ONNX)
===================================

Upstream model: https://huggingface.co/anyspeech/zipa-small-crctc-500k
Upstream file : model.int8.onnx
SHA-256       : d0e28b68164e8b1fbd6105100c01798828aa0855000ce9bbbd1a2cec233adf13
License       : Creative Commons Attribution 4.0 International (CC-BY-4.0)
                https://creativecommons.org/licenses/by/4.0/

Mirrored unmodified for browser-side on-device phonetic read-along in Sarva-Dhāraṇī-Kośa.
All credit to the ZIPA authors (Zhu et al., anyspeech).
"""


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


def main() -> int:
    token = (os.environ.get("HF_TOKEN") or "").strip()
    if not token:
        print("HF_TOKEN is not set; skipping ASR model sync.", file=sys.stderr)
        return 1

    api = HfApi(token=token)
    existing = {}
    try:
        for info in api.get_paths_info(
            repo_id=TARGET_REPO,
            paths=[TARGET_MODEL_PATH, TARGET_NOTICE_PATH],
            repo_type="model",
        ):
            existing[info.path] = info
    except Exception as exc:
        print(f"Note: could not pre-check target paths ({exc}); checking via repo_info...")
        repo = api.repo_info(repo_id=TARGET_REPO, repo_type="model", files_metadata=True)
        for sib in repo.siblings or []:
            if sib.rfilename in (TARGET_MODEL_PATH, TARGET_NOTICE_PATH):
                existing[sib.rfilename] = sib

    model_info = existing.get(TARGET_MODEL_PATH)
    model_size = getattr(model_info, "size", 0) or 0
    if model_info is not None and model_size >= MIN_BYTES and TARGET_NOTICE_PATH in existing:
        print(
            f"Already synced: {TARGET_REPO}/{TARGET_MODEL_PATH} "
            f"({model_size / (1024 * 1024):.1f} MiB) + notice."
        )
        return 0

    print(f"Downloading {UPSTREAM_REPO}/{UPSTREAM_FILE} ...")
    local_path = Path(
        hf_hub_download(repo_id=UPSTREAM_REPO, filename=UPSTREAM_FILE, repo_type="model")
    )
    actual_size = local_path.stat().st_size
    if actual_size < MIN_BYTES:
        raise RuntimeError(f"Downloaded file unexpectedly small: {actual_size} bytes")

    actual_sha = sha256_file(local_path)
    if actual_sha != EXPECTED_SHA256:
        raise RuntimeError(
            f"SHA-256 mismatch for {UPSTREAM_FILE}: expected {EXPECTED_SHA256}, got {actual_sha}"
        )
    print(f"Verified SHA-256 ({actual_size / (1024 * 1024):.1f} MiB): {actual_sha}")

    operations = [
        CommitOperationAdd(path_in_repo=TARGET_MODEL_PATH, path_or_fileobj=str(local_path)),
        CommitOperationAdd(
            path_in_repo=TARGET_NOTICE_PATH,
            path_or_fileobj=NOTICE_TEXT.encode("utf-8"),
        ),
    ]
    print(f"Uploading to {TARGET_REPO} ({TARGET_MODEL_PATH}) ...")
    commit_info = api.create_commit(
        repo_id=TARGET_REPO,
        repo_type="model",
        operations=operations,
        commit_message="Add ZIPA small CR-CTC int8 on-device phone recognizer (CC-BY-4.0)",
    )
    print(f"Upload commit created: {commit_info.commit_url}")

    public_url = f"https://huggingface.co/{TARGET_REPO}/resolve/main/{TARGET_MODEL_PATH}"
    size = verify_public_head(public_url)
    print(f"Verified public HF URL OK: {public_url} ({size / (1024 * 1024):.1f} MiB)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
