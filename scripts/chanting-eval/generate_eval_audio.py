#!/usr/bin/env python3
"""
scripts/chanting-eval/generate_eval_audio.py

Synthesizes the P0 chanting-recognition evaluation set from `eval-lines.json`:

  - Mandarin readings of the 拼读 and 古汉 columns (edge-tts neural voices, normal + fast rate)
  - Sanskrit IAST readings (project Ninada VITS engine, with per-syllable timings)
  - Error-injected readings (one syllable substituted / one syllable skipped)
  - Off-script speech (must NOT advance the cursor)
  - Noisy copies (pink noise @ 10 dB SNR)

Outputs 16 kHz mono float32 `.f32` files plus `cases.json` with ground-truth syllable end
times (ms, relative to the padded audio) and expected error positions.

Synthetic speech is only a smoke-test proxy. The real P0 acceptance set must be recorded
by practitioners (see README.md in this folder) — the harness consumes both identically.

Usage:
  python scripts/chanting-eval/generate_eval_audio.py --out /tmp/chant-eval
"""
from __future__ import annotations

import argparse
import asyncio
import json
import sys
from pathlib import Path

import numpy as np

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent.parent
SR = 16000
LEAD_SILENCE_S = 0.6
TAIL_SILENCE_S = 1.2
SUBSTITUTE_CHAR = "福"  # 'fu' — phonetically distant from every eval syllable


def strip_sub_markers(s: str) -> str:
    return s.replace("₍", "").replace("₎", "")


def resample_to_16k(pcm: np.ndarray, sr: int) -> np.ndarray:
    if sr == SR:
        return pcm.astype(np.float32)
    import librosa

    return librosa.resample(pcm.astype(np.float32), orig_sr=sr, target_sr=SR)


def pad(pcm: np.ndarray) -> np.ndarray:
    return np.concatenate(
        [np.zeros(int(LEAD_SILENCE_S * SR), np.float32), pcm.astype(np.float32), np.zeros(int(TAIL_SILENCE_S * SR), np.float32)]
    )


def pink_noise(n: int, rng: np.random.Generator) -> np.ndarray:
    white = rng.standard_normal(n)
    spec = np.fft.rfft(white)
    f = np.arange(len(spec))
    f[0] = 1
    spec = spec / np.sqrt(f)
    out = np.fft.irfft(spec, n)
    return (out / (np.std(out) + 1e-9)).astype(np.float32)


def add_noise(pcm: np.ndarray, snr_db: float, seed: int) -> np.ndarray:
    rng = np.random.default_rng(seed)
    speech_rms = np.sqrt(np.mean(pcm[np.abs(pcm) > 1e-4] ** 2) + 1e-12)
    noise = pink_noise(len(pcm), rng) * speech_rms / (10 ** (snr_db / 20))
    out = pcm + noise
    return (out / max(1.0, np.max(np.abs(out)) / 0.95)).astype(np.float32)


async def edge_tts_synth(text: str, voice: str, rate: str) -> tuple[np.ndarray, list[dict]]:
    import edge_tts
    import io
    import soundfile as sf

    comm = edge_tts.Communicate(text, voice, rate=rate, boundary="WordBoundary")
    audio = bytearray()
    bounds: list[dict] = []
    async for chunk in comm.stream():
        if chunk["type"] == "audio":
            audio.extend(chunk["data"])
        elif chunk["type"] == "WordBoundary":
            bounds.append(
                {"text": chunk["text"], "startMs": chunk["offset"] / 1e4, "endMs": (chunk["offset"] + chunk["duration"]) / 1e4}
            )
    import librosa

    pcm, sr = librosa.load(io.BytesIO(bytes(audio)), sr=None, mono=True)
    return resample_to_16k(pcm, sr), bounds


def char_end_times(text: str, bounds: list[dict]) -> list[float | None]:
    """Maps every char of `text` to an end time (ms) using edge-tts word boundaries."""
    ends: list[float | None] = [None] * len(text)
    cursor = 0
    for b in bounds:
        piece = b["text"]
        idx = text.find(piece, cursor)
        if idx < 0:
            continue
        n = len(piece)
        for j in range(n):
            ends[idx + j] = b["startMs"] + (b["endMs"] - b["startMs"]) * (j + 1) / n
        cursor = idx + n
    return ends


def syllable_ends_from_chars(syl_texts: list[str], text: str, char_ends: list[float | None]) -> list[float] | None:
    out: list[float] = []
    pos = 0
    for t in syl_texts:
        if not t:
            return None
        pos += len(t)
        e = char_ends[pos - 1] if pos - 1 < len(char_ends) else None
        if e is None:
            return None
        out.append(e + LEAD_SILENCE_S * 1000)
    return out


def write_case(out_dir: Path, case_id: str, pcm: np.ndarray, meta: dict, cases: list[dict]) -> None:
    path = out_dir / f"{case_id}.f32"
    pcm.astype(np.float32).tofile(path)
    cases.append({"id": case_id, "audio": path.name, "durationMs": round(len(pcm) / SR * 1000), **meta})
    print(f"  ✓ {case_id} ({len(pcm) / SR:.1f}s)")


async def build(out_dir: Path, voices: list[str], with_sanskrit: bool) -> None:
    spec = json.loads((HERE / "eval-lines.json").read_text(encoding="utf-8"))
    out_dir.mkdir(parents=True, exist_ok=True)
    cases: list[dict] = []

    tts_engine = None
    if with_sanskrit:
        sys.path.insert(0, str(ROOT))
        try:
            from backend.sanskrit_tts_engine import SanskritTTSEngine  # type: ignore

            tts_engine = SanskritTTSEngine(preload_all=False)
        except Exception as exc:  # pragma: no cover
            print(f"[warn] Sanskrit TTS unavailable: {exc}")

    for li, line in enumerate(spec["lines"]):
        lid = line["id"]
        syls = line["syllables"]
        print(f"[{lid}]")
        phon = [strip_sub_markers(s["phonetic"]) for s in syls]
        clas = [s["classical"] for s in syls]

        for voice in voices:
            vtag = voice.split("-")[2].replace("Neural", "").lower()
            for rate, rtag in (("+0%", "n"), ("+45%", "fast")):
                text = "".join(phon)
                pcm, bounds = await edge_tts_synth(text, voice, rate)
                ends = syllable_ends_from_chars(phon, text, char_end_times(text, bounds))
                base = pad(pcm)
                meta = {"lineId": lid, "column": "phonetic", "sylEndMs": ends, "expect": {}}
                write_case(out_dir, f"{lid}__zh-phon-{vtag}-{rtag}", base, meta, cases)
                if rtag == "n" and voice == voices[0]:
                    write_case(out_dir, f"{lid}__zh-phon-{vtag}-n-noise10", add_noise(base, 10, li), meta, cases)

            text = "".join(clas)
            pcm, bounds = await edge_tts_synth(text, voice, "+0%")
            ends = syllable_ends_from_chars(clas, text, char_end_times(text, bounds))
            write_case(out_dir, f"{lid}__zh-clas-{vtag}", pad(pcm), {"lineId": lid, "column": "classical", "sylEndMs": ends, "expect": {}}, cases)

        # Error injection on the primary voice (middle syllable)
        m = len(syls) // 2
        sub = phon.copy()
        sub[m] = SUBSTITUTE_CHAR
        text = "".join(sub)
        pcm, bounds = await edge_tts_synth(text, voices[0], "+0%")
        ends = syllable_ends_from_chars(sub, text, char_end_times(text, bounds))
        write_case(out_dir, f"{lid}__err-sub{m}", pad(pcm), {"lineId": lid, "column": "phonetic", "sylEndMs": ends, "expect": {"mispronounced": [m]}}, cases)

        if len(syls) >= 4:
            skip = phon[:m] + phon[m + 1 :]
            text = "".join(skip)
            pcm, _ = await edge_tts_synth(text, voices[0], "+0%")
            write_case(out_dir, f"{lid}__err-skip{m}", pad(pcm), {"lineId": lid, "column": "phonetic", "sylEndMs": None, "expect": {"missed": [m]}}, cases)

        if tts_engine is not None:
            iast = " ".join(s["iast"] for s in syls)
            for rate in (1.0, 1.4):
                try:
                    r = tts_engine.synthesize_text(iast, script="iast", rate=rate)
                    pcm = resample_to_16k(np.asarray(r["pcm48k"], dtype=np.float32), int(r["sampleRate"]))
                    timings = r.get("syllableTimings") or []
                    ends = [t["endMs"] + LEAD_SILENCE_S * 1000 for t in timings] if len(timings) == len(syls) else None
                    tag = "n" if rate == 1.0 else "fast"
                    write_case(out_dir, f"{lid}__sa-ninada-{tag}", pad(pcm), {"lineId": lid, "column": "iast", "sylEndMs": ends, "expect": {}}, cases)
                except Exception as exc:  # pragma: no cover
                    print(f"  [warn] ninada failed: {exc}")

    # Off-script speech scored against the first lines: cursor must not move
    for i, sent in enumerate(spec["offScriptSentences"]):
        pcm, _ = await edge_tts_synth(sent, voices[0], "+0%")
        lid = spec["lines"][i % len(spec["lines"])]["id"]
        write_case(out_dir, f"{lid}__offscript{i}", pad(pcm), {"lineId": lid, "column": "none", "sylEndMs": None, "expect": {"offScript": True}}, cases)

    (out_dir / "cases.json").write_text(json.dumps({"sampleRate": SR, "cases": cases}, ensure_ascii=False, indent=1), encoding="utf-8")
    print(f"\nWrote {len(cases)} cases to {out_dir}")


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--out", default="/tmp/chant-eval")
    ap.add_argument("--voices", default="zh-CN-YunxiNeural,zh-CN-XiaoxiaoNeural")
    ap.add_argument("--no-sanskrit", action="store_true")
    args = ap.parse_args()
    asyncio.run(build(Path(args.out), args.voices.split(","), not args.no_sanskrit))


if __name__ == "__main__":
    main()
