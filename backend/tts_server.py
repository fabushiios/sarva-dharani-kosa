#!/usr/bin/env python3
"""
Plan 1 FastAPI Native Classical Sanskrit Neural VITS TTS Service (48,000 Hz).

Listens on `http://127.0.0.1:8765` and provides:
- `GET /api/health`
- `POST /api/tts` and `GET /api/tts`
- `GET /api/tts/cache/{filename}`
- `GET /api/syllable/{slp1_key}` (100% Plan 1 Native Classical Sanskrit VITS synthesis)
- Static `/sanskrit_phonetic_engine.html` serving `/home/antigravity/sanskrit_phonetic_engine.html`
"""
from __future__ import annotations

import base64
from contextlib import asynccontextmanager
import hashlib
import json
import math
import os
import re
import subprocess
import sys
import tempfile
import threading
import unicodedata
import urllib.parse
from pathlib import Path
from typing import Any

from fastapi import FastAPI, HTTPException, Query, Request, Response
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

PROJECT_ROOT = Path(__file__).resolve().parent.parent
if str(PROJECT_ROOT) not in sys.path:
    sys.path.insert(0, str(PROJECT_ROOT))

from backend.sanskrit_tts_engine import (
    CONS_SET,
    MOD_SET,
    STANDALONE_SVARAS,
    SYLLABLE_OVERRIDES,
    TARGET_SAMPLE_RATE,
    VOWEL_SET,
    get_tts_engine,
    input_to_slp1,
    resolve_slp1_or_iast_to_slp1,
)

PUBLIC_AUDIO_DIR = PROJECT_ROOT / "public" / "audio"
PUBLIC_FONTS_DIR = PROJECT_ROOT / "public" / "fonts"

MAX_TTS_TEXT_LEN = 2000
MAX_SYLLABLE_KEY_LEN = 128
MAX_DISK_CACHE_BYTES = int(os.environ.get("TTS_MAX_CACHE_BYTES", str(256 * 1024 * 1024)))
MAX_DISK_CACHE_FILES = int(os.environ.get("TTS_MAX_CACHE_FILES", "1500"))
FFMPEG_TIMEOUT_SEC = 30
SAFE_CACHE_AUDIO_RE = re.compile(r"^(?:syl_)?[0-9a-f]{64}\.(?:wav|mp3|ogg)$")


def _init_writable_cache_dir() -> Path:
    preferred = Path(os.environ.get("TTS_CACHE_DIR", str(PUBLIC_AUDIO_DIR / "cache")))
    for candidate in (preferred, Path("/tmp/sarva-tts-cache")):
        try:
            candidate.mkdir(parents=True, exist_ok=True)
            probe = candidate / ".write_probe"
            probe.write_bytes(b"ok")
            probe.unlink(missing_ok=True)
            return candidate
        except OSError:
            continue
    return Path("/tmp")


try:
    PUBLIC_AUDIO_DIR.mkdir(parents=True, exist_ok=True)
except OSError:
    pass
CACHE_DIR = _init_writable_cache_dir()


class TTSRequest(BaseModel):
    text: str = Field(default="", max_length=MAX_TTS_TEXT_LEN)
    script: str = Field(default="auto", max_length=32)
    voice: str = Field(default="male", max_length=32)
    rate: float = Field(default=1.0)
    response_format: str | None = Field(default=None, max_length=16)
    format: str | None = Field(default=None, max_length=16)


_MEM_TTS_CACHE: dict[str, dict[str, Any]] = {}
_MEM_SYL_CACHE: dict[str, dict[str, Any]] = {}
_MEM_CACHE_LOCK = threading.Lock()
_SYNTH_LOCK = threading.Lock()
_CACHE_IO_LOCK = threading.Lock()
_PRELOAD_LOCK = threading.Lock()
_PRELOAD_DONE = False
_CACHE_WRITE_COUNT = 0


def _clamp_finite_rate(raw_rate: Any, default: float = 1.0) -> float:
    try:
        val = float(raw_rate)
    except (TypeError, ValueError):
        return default
    if not math.isfinite(val):
        return default
    return max(0.5, min(2.0, val))


def _atomic_write_bytes(dest: Path, data: bytes) -> None:
    tmp_path: Path | None = None
    try:
        with tempfile.NamedTemporaryFile(dir=str(dest.parent), prefix=".tmp_", delete=False) as tf:
            tf.write(data)
            tmp_path = Path(tf.name)
        os.replace(tmp_path, dest)
        tmp_path = None
    finally:
        if tmp_path is not None:
            tmp_path.unlink(missing_ok=True)


def _prune_disk_cache_if_needed(force: bool = False) -> None:
    global _CACHE_WRITE_COUNT
    with _CACHE_IO_LOCK:
        _CACHE_WRITE_COUNT += 1
        if not force and _CACHE_WRITE_COUNT % 16 != 0:
            return
        try:
            files = [p for p in CACHE_DIR.iterdir() if p.is_file() and not p.name.startswith(".tmp_")]
            entries: list[tuple[float, int, Path]] = []
            total_bytes = 0
            for p in files:
                try:
                    st = p.stat()
                    entries.append((st.st_mtime, st.st_size, p))
                    total_bytes += st.st_size
                except OSError:
                    continue
            if len(entries) <= MAX_DISK_CACHE_FILES and total_bytes <= MAX_DISK_CACHE_BYTES:
                return
            entries.sort(key=lambda item: item[0])  # oldest mtime first (LRU)
            target_bytes = int(MAX_DISK_CACHE_BYTES * 0.8)
            target_files = int(MAX_DISK_CACHE_FILES * 0.8)
            remaining = len(entries)
            for _mtime, fsize, fpath in entries:
                if remaining <= target_files and total_bytes <= target_bytes:
                    break
                try:
                    fpath.unlink(missing_ok=True)
                    total_bytes = max(0, total_bytes - fsize)
                    remaining -= 1
                except OSError:
                    pass
        except OSError:
            pass


def _normalize_slp1_key(raw_key: str) -> str:
    decoded = urllib.parse.unquote(raw_key or "").strip()
    if not decoded:
        return ""
    return resolve_slp1_or_iast_to_slp1(decoded)


def _transcode_wav_atomic(wav_path: Path, out_path: Path, codec_args: list[str], suffix: str) -> bytes:
    if out_path.exists():
        try:
            return out_path.read_bytes()
        except OSError:
            pass
    with _CACHE_IO_LOCK:
        if out_path.exists():
            return out_path.read_bytes()
        tmp_path: Path | None = None
        try:
            fd, tmp_name = tempfile.mkstemp(dir=str(out_path.parent), prefix=".tmp_", suffix=suffix)
            os.close(fd)
            tmp_path = Path(tmp_name)
            cmd = [
                "ffmpeg", "-y", "-hide_banner", "-loglevel", "error",
                "-i", str(wav_path),
                *codec_args,
                str(tmp_path),
            ]
            subprocess.run(cmd, check=True, timeout=FFMPEG_TIMEOUT_SEC)
            os.replace(tmp_path, out_path)
            tmp_path = None
        except (subprocess.CalledProcessError, subprocess.TimeoutExpired, FileNotFoundError, OSError) as exc:
            raise HTTPException(
                status_code=503,
                detail=f"Audio transcoding unavailable or timed out: {type(exc).__name__}",
            ) from exc
        finally:
            if tmp_path is not None:
                tmp_path.unlink(missing_ok=True)
    _prune_disk_cache_if_needed()
    return out_path.read_bytes()


def _convert_wav_to_ogg_bytes(wav_path: Path, ogg_path: Path) -> bytes:
    return _transcode_wav_atomic(
        wav_path,
        ogg_path,
        [
            "-c:a", "libopus",
            "-ar", str(TARGET_SAMPLE_RATE),
            "-ac", "1",
            "-b:a", "64k",
            "-vbr", "on",
        ],
        ".ogg",
    )


def _convert_wav_to_mp3_bytes(wav_path: Path, mp3_path: Path) -> bytes:
    return _transcode_wav_atomic(
        wav_path,
        mp3_path,
        [
            "-codec:a", "libmp3lame",
            "-ar", str(TARGET_SAMPLE_RATE),
            "-ac", "1",
            "-b:a", "192k",
        ],
        ".mp3",
    )


def _resolve_response_format(
    explicit_response_format: str | None,
    explicit_format: str | None,
    request: Request,
    default_fmt: str = "json",
) -> str:
    chosen = (explicit_response_format or explicit_format or "").strip().lower()
    if chosen in ("json", "wav", "ogg", "opus", "mp3"):
        return "ogg" if chosen == "opus" else chosen
    accept = (request.headers.get("accept") or "").lower()
    if "audio/mpeg" in accept or "audio/mp3" in accept:
        return "mp3"
    if "audio/wav" in accept or "audio/x-wav" in accept:
        return "wav"
    if "audio/ogg" in accept or "audio/opus" in accept:
        return "ogg"
    if "application/json" in accept:
        return "json"
    return default_fmt


def _run_cached_tts(text: str, script: str, voice: str, rate: float) -> dict[str, Any]:
    clean_text = (text or "").strip()
    if not clean_text:
        raise HTTPException(status_code=400, detail="Parameter 'text' must not be empty or whitespace-only.")
    if len(clean_text) > MAX_TTS_TEXT_LEN:
        raise HTTPException(
            status_code=400,
            detail=f"Parameter 'text' exceeds maximum length of {MAX_TTS_TEXT_LEN} characters.",
        )
    eff_rate = _clamp_finite_rate(rate, 1.0)
    norm_voice = (voice or "male").strip().lower()
    if norm_voice not in ("male", "female", "mobile", "mobile_female"):
        norm_voice = "male"
    norm_script = (script or "auto").strip().lower()

    key_str = f"v2_plan1|{clean_text}|{norm_script}|{norm_voice}|{eff_rate:.3f}"
    sha = hashlib.sha256(key_str.encode("utf-8")).hexdigest()
    wav_cache_path = CACHE_DIR / f"{sha}.wav"
    meta_cache_path = CACHE_DIR / f"{sha}.json"

    with _MEM_CACHE_LOCK:
        cached_entry = _MEM_TTS_CACHE.get(sha)
    if cached_entry is not None and wav_cache_path.exists():
        return cached_entry

    if wav_cache_path.exists() and meta_cache_path.exists():
        try:
            meta = json.loads(meta_cache_path.read_text(encoding="utf-8"))
            wav_bytes = wav_cache_path.read_bytes()
            entry = {
                **meta,
                "wavBytes": wav_bytes,
                "wavPath": wav_cache_path,
                "sha256": sha,
            }
            with _MEM_CACHE_LOCK:
                if len(_MEM_TTS_CACHE) >= 256 and sha not in _MEM_TTS_CACHE:
                    _MEM_TTS_CACHE.pop(next(iter(_MEM_TTS_CACHE)))
                _MEM_TTS_CACHE[sha] = entry
            return entry
        except Exception:
            pass

    with _SYNTH_LOCK:
        engine = get_tts_engine()
        res = engine.synthesize_text(
            text=clean_text,
            script=norm_script,
            voice=norm_voice,
            rate=eff_rate,
        )

    wav_bytes = res["wavBytes"]
    meta_payload = {
        "text": res["text"],
        "normalizedDeva": res["normalizedDeva"],
        "slp1": res["slp1"],
        "iast": res["iast"],
        "sampleRate": TARGET_SAMPLE_RATE,
        "durationSec": res["durationSec"],
        "voice": norm_voice,
        "model": res["model"],
        "audioUrl": f"/api/tts/cache/{sha}.wav",
        "syllableTimings": res["syllableTimings"],
    }
    _atomic_write_bytes(wav_cache_path, wav_bytes)
    _atomic_write_bytes(
        meta_cache_path,
        json.dumps(meta_payload, ensure_ascii=False, indent=2).encode("utf-8"),
    )
    _prune_disk_cache_if_needed()

    entry = {
        **meta_payload,
        "wavBytes": wav_bytes,
        "wavPath": wav_cache_path,
        "sha256": sha,
    }
    with _MEM_CACHE_LOCK:
        if len(_MEM_TTS_CACHE) >= 256 and sha not in _MEM_TTS_CACHE:
            _MEM_TTS_CACHE.pop(next(iter(_MEM_TTS_CACHE)))
        _MEM_TTS_CACHE[sha] = entry
    return entry


def _startup_preload() -> None:
    global _PRELOAD_DONE
    with _PRELOAD_LOCK:
        if _PRELOAD_DONE:
            return
        _PRELOAD_DONE = True
    engine = get_tts_engine()
    for warm_voice in ("male", "female"):
        try:
            synth = engine.synthesize_single_syllable("oM", voice=warm_voice, rate=1.0)
            with _MEM_CACHE_LOCK:
                _MEM_SYL_CACHE[f"v3_plan1|oM|{warm_voice}|1.000"] = {
                    **synth,
                    "source": "neural-tts",
                }
        except Exception:
            pass


@asynccontextmanager
async def _tts_lifespan(_app: FastAPI):
    _startup_preload()
    yield


app = FastAPI(
    title="Plan 1 Classical Sanskrit Neural VITS TTS API (48kHz)",
    version="3.1.0",
    lifespan=_tts_lifespan,
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=False,
    allow_methods=["*"],
    allow_headers=["*"],
    expose_headers=["X-Syllable-Timings", "X-Sample-Rate", "X-Audio-Source"],
)


@app.api_route("/api/health", methods=["GET", "HEAD"])
def api_health() -> dict[str, Any]:
    engine = get_tts_engine()
    return {
        "status": "ok",
        "engine": "ninada-vits-sanskrit-48khz",
        "sampleRate": TARGET_SAMPLE_RATE,
        "modelsLoaded": engine.models_loaded,
    }


def _format_tts_response(entry: dict[str, Any], fmt: str) -> Response:
    timings_header = json.dumps(entry["syllableTimings"], ensure_ascii=True)
    headers: dict[str, str] = {
        "X-Sample-Rate": str(TARGET_SAMPLE_RATE),
        "X-Audio-Source": "neural-tts",
        "Access-Control-Expose-Headers": "X-Syllable-Timings, X-Sample-Rate, X-Audio-Source",
    }
    if len(timings_header) < 8000:
        headers["X-Syllable-Timings"] = timings_header
    if fmt == "wav":
        return Response(
            content=entry["wavBytes"],
            media_type="audio/wav",
            headers=headers,
        )
    if fmt == "mp3":
        mp3_path = CACHE_DIR / f"{entry['sha256']}.mp3"
        mp3_bytes = _convert_wav_to_mp3_bytes(entry["wavPath"], mp3_path)
        return Response(
            content=mp3_bytes,
            media_type="audio/mpeg",
            headers=headers,
        )
    if fmt == "ogg":
        ogg_path = CACHE_DIR / f"{entry['sha256']}.ogg"
        ogg_bytes = _convert_wav_to_ogg_bytes(entry["wavPath"], ogg_path)
        return Response(
            content=ogg_bytes,
            media_type="audio/ogg",
            headers=headers,
        )
    payload = {
        "text": entry["text"],
        "normalizedDeva": entry["normalizedDeva"],
        "slp1": entry["slp1"],
        "iast": entry["iast"],
        "sampleRate": TARGET_SAMPLE_RATE,
        "durationSec": entry["durationSec"],
        "voice": entry["voice"],
        "model": entry["model"],
        "source": "neural-tts",
        "audioBase64Wav": base64.b64encode(entry["wavBytes"]).decode("ascii"),
        "audioUrl": entry["audioUrl"],
        "syllableTimings": entry["syllableTimings"],
    }
    return JSONResponse(content=payload, headers=headers)


@app.post("/api/tts")
def post_tts(
    req: TTSRequest,
    request: Request,
    format: str | None = Query(default=None),
    response_format: str | None = Query(default=None),
) -> Response:
    entry = _run_cached_tts(
        text=req.text,
        script=req.script,
        voice=req.voice,
        rate=req.rate,
    )
    fmt = _resolve_response_format(
        req.response_format or response_format,
        req.format or format,
        request,
        default_fmt="json",
    )
    return _format_tts_response(entry, fmt)


@app.get("/api/tts")
def get_tts(
    request: Request,
    text: str = Query(default="", max_length=MAX_TTS_TEXT_LEN),
    script: str = Query(default="auto", max_length=32),
    voice: str = Query(default="male", max_length=32),
    rate: float = Query(default=1.0),
    response_format: str | None = Query(default=None),
    format: str | None = Query(default=None),
) -> Response:
    entry = _run_cached_tts(
        text=text,
        script=script,
        voice=voice,
        rate=rate,
    )
    fmt = _resolve_response_format(
        response_format,
        format,
        request,
        default_fmt="json",
    )
    return _format_tts_response(entry, fmt)


@app.get("/api/tts/cache/{filename}")
def get_tts_cache_file(filename: str) -> Response:
    safe_name = Path(filename).name
    if not SAFE_CACHE_AUDIO_RE.fullmatch(safe_name):
        raise HTTPException(status_code=404, detail="Cached audio file not found.")
    target = CACHE_DIR / safe_name
    if not target.exists() or not target.is_file():
        raise HTTPException(status_code=404, detail=f"Cached audio file not found: {safe_name}")
    media_type = (
        "audio/mpeg"
        if safe_name.endswith(".mp3")
        else ("audio/ogg" if safe_name.endswith(".ogg") else "audio/wav")
    )
    return FileResponse(
        path=str(target),
        media_type=media_type,
        headers={
            "X-Sample-Rate": str(TARGET_SAMPLE_RATE),
            "Access-Control-Expose-Headers": "X-Syllable-Timings, X-Sample-Rate",
        },
    )


@app.get("/api/syllable/{slp1_key:path}")
def get_syllable(
    slp1_key: str,
    request: Request,
    voice: str = Query(default="male", max_length=32),
    rate: float = Query(default=1.0),
    format: str | None = Query(default=None),
    response_format: str | None = Query(default=None),
) -> Response:
    if len(slp1_key or "") > MAX_SYLLABLE_KEY_LEN:
        raise HTTPException(
            status_code=400,
            detail=f"Syllable key exceeds maximum length of {MAX_SYLLABLE_KEY_LEN} characters.",
        )
    norm_key = _normalize_slp1_key(slp1_key)
    if not norm_key:
        raise HTTPException(status_code=400, detail="Syllable key must not be empty.")
    eff_rate = _clamp_finite_rate(rate, 1.0)
    norm_voice = (voice or "male").strip().lower()
    if norm_voice not in ("male", "female", "mobile", "mobile_female"):
        norm_voice = "male"

    cache_key = f"v3_plan1|{norm_key}|{norm_voice}|{eff_rate:.3f}"
    with _MEM_CACHE_LOCK:
        cached_syl = _MEM_SYL_CACHE.get(cache_key)
    if cached_syl is not None:
        res = cached_syl
    else:
        with _SYNTH_LOCK:
            engine = get_tts_engine()
            synth = engine.synthesize_single_syllable(norm_key, voice=norm_voice, rate=eff_rate)
        res = {
            **synth,
            "source": "neural-tts",
        }
        with _MEM_CACHE_LOCK:
            if len(_MEM_SYL_CACHE) >= 512 and cache_key not in _MEM_SYL_CACHE:
                _MEM_SYL_CACHE.pop(next(iter(_MEM_SYL_CACHE)))
            _MEM_SYL_CACHE[cache_key] = res

    dur_ms = int(round(res["durationSec"] * 1000.0))
    timings = [
        {
            "index": 0,
            "slp1": res["slp1"],
            "deva": res["deva"],
            "iast": res["iast"],
            "meter": res["meter"],
            "startMs": 0,
            "endMs": dur_ms,
            "durationMs": dur_ms,
        }
    ]
    headers = {
        "X-Sample-Rate": str(TARGET_SAMPLE_RATE),
        "X-Audio-Source": "neural-tts",
        "X-Syllable-Timings": json.dumps(timings, ensure_ascii=True),
        "Access-Control-Expose-Headers": "X-Syllable-Timings, X-Sample-Rate, X-Audio-Source",
    }

    fmt = _resolve_response_format(response_format, format, request, default_fmt="wav")
    if fmt == "json":
        payload = {
            "slp1": res["slp1"],
            "iast": res["iast"],
            "deva": res["deva"],
            "meter": res["meter"],
            "sampleRate": TARGET_SAMPLE_RATE,
            "durationSec": res["durationSec"],
            "rms": res["rms"],
            "peak": res["peak"],
            "voice": norm_voice,
            "model": res["model"],
            "source": "neural-tts",
            "audioBase64Wav": base64.b64encode(res["wavBytes"]).decode("ascii"),
            "syllableTimings": timings,
        }
        return JSONResponse(content=payload, headers=headers)

    if fmt == "mp3":
        sha = hashlib.sha256(f"syl_v2|{norm_key}|{norm_voice}|{eff_rate:.3f}".encode("utf-8")).hexdigest()
        wav_tmp = CACHE_DIR / f"syl_{sha}.wav"
        mp3_tmp = CACHE_DIR / f"syl_{sha}.mp3"
        if not wav_tmp.exists():
            _atomic_write_bytes(wav_tmp, res["wavBytes"])
        mp3_bytes = _convert_wav_to_mp3_bytes(wav_tmp, mp3_tmp)
        return Response(content=mp3_bytes, media_type="audio/mpeg", headers=headers)

    if fmt == "ogg":
        sha = hashlib.sha256(f"syl_v2|{norm_key}|{norm_voice}|{eff_rate:.3f}".encode("utf-8")).hexdigest()
        wav_tmp = CACHE_DIR / f"syl_{sha}.wav"
        ogg_tmp = CACHE_DIR / f"syl_{sha}.ogg"
        if not wav_tmp.exists():
            _atomic_write_bytes(wav_tmp, res["wavBytes"])
        ogg_bytes = _convert_wav_to_ogg_bytes(wav_tmp, ogg_tmp)
        return Response(content=ogg_bytes, media_type="audio/ogg", headers=headers)

    return Response(content=res["wavBytes"], media_type="audio/wav", headers=headers)


PUBLIC_CORPUS_DIR = PROJECT_ROOT / "public" / "corpus"
try:
    PUBLIC_CORPUS_DIR.mkdir(parents=True, exist_ok=True)
except OSError:
    pass
_CORPUS_INDEX_CACHE: dict[str, Any] | None = None
_CORPUS_INDEX_LOCK = threading.Lock()


def _load_json_or_gz(base_path: Path, default: Any) -> Any:
    if base_path.exists():
        return json.loads(base_path.read_text(encoding="utf-8"))
    gz_path = Path(f"{base_path}.gz")
    if gz_path.exists():
        import gzip
        with gzip.open(gz_path, "rt", encoding="utf-8") as fh:
            return json.load(fh)
    return default


def _fold_search_query(raw: str) -> str:
    nfkd = unicodedata.normalize("NFKD", unicodedata.normalize("NFKC", raw or "").strip())
    stripped = "".join(ch for ch in nfkd if not unicodedata.combining(ch)).lower()
    stripped = stripped.replace("sh", "s").replace("w", "v").replace("ee", "i").replace("oo", "u")
    return re.sub(r"([a-z])\1+", r"\1", stripped)


def _get_corpus_index_cache() -> dict[str, Any]:
    global _CORPUS_INDEX_CACHE
    if _CORPUS_INDEX_CACHE is not None:
        return _CORPUS_INDEX_CACHE

    with _CORPUS_INDEX_LOCK:
        if _CORPUS_INDEX_CACHE is not None:
            return _CORPUS_INDEX_CACHE

        search_idx = _load_json_or_gz(PUBLIC_CORPUS_DIR / "search-index-v1.json", {})
        manifest = _load_json_or_gz(PUBLIC_CORPUS_DIR / "manifest.json", {})
        entry_shards = manifest.get("entryShards") if isinstance(manifest, dict) else None

        shard_files: list[str] = []
        if isinstance(entry_shards, list) and entry_shards:
            for desc in entry_shards:
                if isinstance(desc, dict) and desc.get("file"):
                    shard_files.append(str(desc["file"]))
        else:
            shard_files = ["shard-gretil.json", "shard-12db.json"]

        entries_by_id: dict[str, dict[str, Any]] = {}
        for fname in shard_files:
            items = _load_json_or_gz(PUBLIC_CORPUS_DIR / fname, [])
            if isinstance(items, list):
                for item in items:
                    if isinstance(item, dict) and "id" in item:
                        entries_by_id[item["id"]] = item

        indexed_entries: list[tuple[str, str, str]] = []
        for rec in search_idx.get("entries", []):
            eid = rec.get("id")
            if not eid:
                continue
            full_hay = f"{eid} {rec.get('t', '')} {rec.get('d', '')} {rec.get('m', '')} {' '.join(rec.get('v', []))}".lower()
            indexed_entries.append((eid, full_hay, _fold_search_query(full_hay)))

        taisho_list = _load_json_or_gz(PUBLIC_CORPUS_DIR / "shard-taisho-index.json", [])
        indexed_taisho: list[tuple[dict[str, Any], str, str]] = []
        for ts in taisho_list if isinstance(taisho_list, list) else []:
            if not isinstance(ts, dict):
                continue
            raw_hay = str(
                ts.get("normHay")
                or f"{ts.get('id', '')} {ts.get('vol', '')} {ts.get('titleZh', '')} {ts.get('translator', '')} {' '.join(ts.get('sampleDharanis') or [])}"
            ).lower()
            indexed_taisho.append((ts, raw_hay, _fold_search_query(raw_hay)))

        _CORPUS_INDEX_CACHE = {
            "search_idx": search_idx,
            "indexed_entries": indexed_entries,
            "entries_by_id": entries_by_id,
            "taisho_list": taisho_list,
            "indexed_taisho": indexed_taisho,
        }
        return _CORPUS_INDEX_CACHE


@app.get("/api/corpus/{filename}")
def get_corpus_shard(filename: str) -> Response:
    safe_name = Path(filename).name
    target = PUBLIC_CORPUS_DIR / safe_name
    if not target.exists() or not target.is_file():
        raise HTTPException(status_code=404, detail=f"Corpus shard not found: {safe_name}")
    media_type = "application/gzip" if safe_name.endswith(".gz") else "application/json; charset=utf-8"
    is_mutable_manifest = safe_name.lower() in (
        "manifest.json",
        "manifest.json.gz",
    ) or safe_name.lower().startswith("merits-")
    cache_control = (
        "public, max-age=300, must-revalidate"
        if is_mutable_manifest
        else "public, max-age=86400"
    )
    return FileResponse(
        str(target),
        media_type=media_type,
        headers={
            "Cache-Control": cache_control,
            "Access-Control-Allow-Origin": "*",
        },
    )


@app.get("/api/search")
def search_corpus_api(
    q: str = Query(default="", description="Search query across 14,976+ Dhāraṇīs, 30 Global Databases, and 614 Taishō scriptures"),
    limit: int = Query(default=20, ge=1, le=100),
) -> JSONResponse:
    cache = _get_corpus_index_cache()
    indexed_entries = cache["indexed_entries"]
    entries_by_id = cache["entries_by_id"]
    indexed_taisho = cache["indexed_taisho"]

    norm_q = unicodedata.normalize("NFKC", q or "").strip().lower()
    folded_q = _fold_search_query(q)
    tokens = [tk for tk in norm_q.split() if tk]
    folded_tokens = [tk for tk in folded_q.split() if tk]
    results: list[dict[str, Any]] = []
    matched_ids: list[str] = []

    for eid, full_hay, folded_hay in indexed_entries:
        hit = (
            not norm_q
            or norm_q in full_hay
            or (folded_q and (folded_q in full_hay or folded_q in folded_hay))
            or (len(tokens) > 1 and all(tk in full_hay for tk in tokens))
            or (
                len(folded_tokens) > 1
                and all((tk in full_hay or tk in folded_hay) for tk in folded_tokens)
            )
        )
        if hit:
            matched_ids.append(eid)
            if len(results) < limit and eid in entries_by_id:
                entry = entries_by_id[eid]
                v0 = (entry.get("verses") or [{}])[0]
                results.append(
                    {
                        "kind": "canon-entry",
                        "id": eid,
                        "titleZh": entry.get("titleZh", ""),
                        "taishoNo": entry.get("taishoNo", ""),
                        "matchTypeLabel": entry.get("provenance", {}).get("databaseBadgeZh") or "四体梵音精校库",
                        "snippetPrimary": f"梵音：{str(v0.get('iast', ''))[:72]}",
                        "snippetSecondary": entry.get("deityZh", ""),
                    }
                )

    if norm_q and len(results) < limit:
        for ts, raw_hay, folded_hay in indexed_taisho:
            if len(results) >= limit:
                break
            ts_hit = (
                norm_q in raw_hay
                or (folded_q and (folded_q in raw_hay or folded_q in folded_hay))
                or (len(tokens) > 1 and all(tk in raw_hay for tk in tokens))
                or (
                    len(folded_tokens) > 1
                    and all((tk in raw_hay or tk in folded_hay) for tk in folded_tokens)
                )
            )
            if ts_hit:
                results.append(
                    {
                        "kind": "taisho-scripture",
                        "taishoScriptureId": ts.get("id"),
                        "titleZh": f"【大正藏原典】{ts.get('titleZh', '')}",
                        "taishoNo": f"{ts.get('id')} ({ts.get('vol')})",
                        "matchTypeLabel": f"大正藏密教部原典 · 含真言 {ts.get('dharaniBlockCount', 0)} 段",
                        "snippetPrimary": f"译者：{ts.get('translator', '')}",
                        "snippetSecondary": (ts.get("sampleDharanis") or [""])[0][:72],
                    }
                )

    return JSONResponse(
        content={
            "query": q,
            "totalMatched": len(matched_ids),
            "matchedEntryIds": matched_ids[:limit],
            "results": results,
            "engine": "sarva-dharani-cloud-search-v1",
        }
    )


@app.get("/sanskrit_phonetic_engine.html")
def get_phonetic_engine_html() -> Response:
    root_html = PROJECT_ROOT / "sanskrit_phonetic_engine.html"
    pub_html = PROJECT_ROOT / "public" / "sanskrit_phonetic_engine.html"
    if root_html.exists():
        return FileResponse(str(root_html), media_type="text/html; charset=utf-8")
    if pub_html.exists():
        return FileResponse(str(pub_html), media_type="text/html; charset=utf-8")
    raise HTTPException(status_code=404, detail="sanskrit_phonetic_engine.html not found")


if PUBLIC_AUDIO_DIR.exists():
    app.mount("/audio", StaticFiles(directory=str(PUBLIC_AUDIO_DIR)), name="audio")
if PUBLIC_CORPUS_DIR.exists():
    app.mount("/corpus", StaticFiles(directory=str(PUBLIC_CORPUS_DIR)), name="corpus")
if PUBLIC_FONTS_DIR.exists():
    app.mount("/fonts", StaticFiles(directory=str(PUBLIC_FONTS_DIR)), name="fonts")

def _build_service_info() -> dict[str, Any]:
    engine = get_tts_engine()
    return {
        "status": "ok",
        "service": "sarva-dharani-kosa-tts-api",
        "engine": "ninada-vits-sanskrit-48khz",
        "sampleRate": TARGET_SAMPLE_RATE,
        "modelsLoaded": engine.models_loaded,
        "endpoints": ["/api/health", "/api/info", "/api/tts", "/api/syllable/{slp1_key}"],
    }


@app.api_route("/api/info", methods=["GET", "HEAD"])
def api_service_info() -> dict[str, Any]:
    return _build_service_info()


DIST_DIR = PROJECT_ROOT / "dist"
if DIST_DIR.exists() and (DIST_DIR / "index.html").exists():
    app.mount("/", StaticFiles(directory=str(DIST_DIR), html=True), name="frontend")
elif os.environ.get("SARVA_GRADIO_ROOT") != "1":
    @app.api_route("/", methods=["GET", "HEAD"])
    def root_api_info() -> dict[str, Any]:
        return _build_service_info()


if __name__ == "__main__":
    import os
    import uvicorn

    host = os.environ.get("HOST", "0.0.0.0")
    port = int(os.environ.get("PORT", "8765"))
    uvicorn.run(
        app,
        host=host,
        port=port,
        log_level="info",
    )

