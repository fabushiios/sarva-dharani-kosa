"""Unit & Integration Tests for Milestone M3: Sarva-Dhāraṇī-Kośa (`http://localhost:5173/` — Feature F8).

Verifies:
1. 5-layer modular codebase layout and TypeScript strict compilation (`tsc --noEmit`).
2. Plan 1 (`/api/tts`, `/api/syllable`, `/api/health`) & Plan 3 (`siddham_sprite_48k`, `48000` Hz)
   integration in `src/services/audio/sanskritAudioEngine.ts` with zero legacy 136.1Hz sawtooth code.
3. Authoritative corpus completeness (`major-dharanis.ts`, `ten-small-dharanis.ts`,
   `buddhas-bodhisattvas.ts`, `gretil-canon-adapter.ts`, `cbetaAuthRecords.ts`,
   `gretilAuthRecords.ts`, `taishoMikkyoIndex.ts`).
4. Live Vite server on `http://localhost:5173/` and proxy routes (`/api/*`, `/audio/*`,
   `/sanskrit_phonetic_engine.html`).
"""

from __future__ import annotations

import base64
import io
import json
import subprocess
import urllib.error
import urllib.request
import wave
from pathlib import Path

import pytest

WORKSPACE_ROOT = Path(__file__).resolve().parents[2]
FRONTEND_URL = "http://localhost:5173"


def _http_get(url: str) -> tuple[int, dict[str, str], bytes]:
    req = urllib.request.Request(url, method="GET")
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
    with opener.open(req, timeout=20) as resp:
        headers = {k.lower(): v for k, v in resp.headers.items()}
        return resp.status, headers, resp.read()


def _http_post_json(url: str, payload: dict) -> tuple[int, dict[str, str], dict]:
    body = json.dumps(payload).encode("utf-8")
    req = urllib.request.Request(
        url,
        data=body,
        headers={"Content-Type": "application/json"},
        method="POST",
    )
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
    with opener.open(req, timeout=30) as resp:
        headers = {k.lower(): v for k, v in resp.headers.items()}
        return resp.status, headers, json.loads(resp.read().decode("utf-8"))


def _require_live_frontend() -> None:
    try:
        status, _, _ = _http_get(f"{FRONTEND_URL}/")
        if status != 200:
            pytest.skip(f"Live Vite server at {FRONTEND_URL} returned HTTP {status}")
    except (urllib.error.URLError, ConnectionRefusedError, TimeoutError, OSError):
        pytest.skip(f"Live Vite dev server not running at {FRONTEND_URL}")


def test_m3_01_project_configs_and_5_layer_files_exist() -> None:
    """Verify all required M3 config files, core modules, corpus data, services, and UI components exist."""
    required_paths = [
        WORKSPACE_ROOT / "package.json",
        WORKSPACE_ROOT / "vite.config.ts",
        WORKSPACE_ROOT / "tsconfig.json",
        WORKSPACE_ROOT / "index.html",
        WORKSPACE_ROOT / "src" / "main.tsx",
        WORKSPACE_ROOT / "src" / "App.tsx",
        WORKSPACE_ROOT / "src" / "types" / "dharani.ts",
        WORKSPACE_ROOT / "src" / "core" / "transliterator.ts",
        WORKSPACE_ROOT / "src" / "core" / "prosody.ts",
        WORKSPACE_ROOT / "src" / "core" / "searchEngine.ts",
        WORKSPACE_ROOT / "src" / "core" / "sanskrit" / "transliterator.ts",
        WORKSPACE_ROOT / "src" / "core" / "sanskrit" / "prosody.ts",
        WORKSPACE_ROOT / "src" / "core" / "search" / "searchEngine.ts",
        WORKSPACE_ROOT / "src" / "services" / "audio" / "sanskritAudioEngine.ts",
        WORKSPACE_ROOT / "src" / "services" / "cbeta" / "cbetaLiveService.ts",
        WORKSPACE_ROOT / "src" / "services" / "storage" / "storageService.ts",
        WORKSPACE_ROOT / "src" / "data" / "corpus" / "major-dharanis.ts",
        WORKSPACE_ROOT / "src" / "data" / "corpus" / "ten-small-dharanis.ts",
        WORKSPACE_ROOT / "src" / "data" / "corpus" / "buddhas-bodhisattvas.ts",
        WORKSPACE_ROOT / "src" / "data" / "corpus" / "gretil-canon-adapter.ts",
        WORKSPACE_ROOT / "src" / "data" / "generated" / "cbetaAuthRecords.ts",
        WORKSPACE_ROOT / "src" / "data" / "generated" / "gretilAuthRecords.ts",
        WORKSPACE_ROOT / "src" / "data" / "generated" / "taishoMikkyoIndex.ts",
        WORKSPACE_ROOT / "src" / "components" / "layout" / "Header.tsx",
        WORKSPACE_ROOT / "src" / "components" / "layout" / "SidebarFilter.tsx",
        WORKSPACE_ROOT / "src" / "components" / "reader" / "DharaniReader.tsx",
        WORKSPACE_ROOT / "src" / "components" / "reader" / "VerseBlock.tsx",
        WORKSPACE_ROOT / "src" / "components" / "reader" / "CbetaSiddhamInterlinearView.tsx",
        WORKSPACE_ROOT / "src" / "components" / "reader" / "AuthoritativeSourceModal.tsx",
        WORKSPACE_ROOT / "src" / "components" / "catalog" / "TaishoCanonExplorer.tsx",
        WORKSPACE_ROOT / "src" / "components" / "guide" / "SanskritPhoneticsAcademy.tsx",
        WORKSPACE_ROOT / "src" / "components" / "extensibility" / "CustomDharaniCompiler.tsx",
        WORKSPACE_ROOT / "src" / "components" / "audio" / "AudioPlayerBar.tsx",
    ]
    for path in required_paths:
        assert path.exists(), f"Missing M3 file: {path}"
        assert path.stat().st_size > 150, f"File unexpectedly small: {path}"


def test_m3_02_sanskrit_audio_engine_ts_plan1_and_plan3_contract() -> None:
    """Verify sanskritAudioEngine.ts integrates Plan 1 (/api/tts) & Plan 3 (48kHz sprite) without 136.1Hz sawtooth."""
    engine_path = WORKSPACE_ROOT / "src" / "services" / "audio" / "sanskritAudioEngine.ts"
    code = engine_path.read_text(encoding="utf-8")
    assert "/api/tts" in code
    assert "/api/syllable/" in code
    assert "/api/health" in code
    assert "siddham_sprite_manifest.json" in code
    assert "siddham_sprite_48k.ogg" in code
    assert "48000" in code
    assert "sarvaAudioEngine" in code
    assert "136.1" not in code, "Legacy 136.1Hz sawtooth must not appear in sanskritAudioEngine.ts"


def test_m3_03_authoritative_corpus_and_phonetics_academy_coverage() -> None:
    """Verify Core Great Dhāraṇīs, Ten Small Mantras, CBETA #SD-*, GRETIL, Taishō T18–T21, and Siddhaṃ Academy."""
    major_txt = (WORKSPACE_ROOT / "src" / "data" / "corpus" / "major-dharanis.ts").read_text(encoding="utf-8")
    for slug in [
        "nilakantha-dharani",
        "surangama-dharani",
        "usnisavijaya-dharani",
        "sitatapatra-dharani",
        "mahapratisara-dharani",
        "guhyadhatukaranda-dharani",
    ]:
        assert slug in major_txt, f"Missing Major Dhāraṇī {slug}"

    ten_txt = (WORKSPACE_ROOT / "src" / "data" / "corpus" / "ten-small-dharanis.ts").read_text(encoding="utf-8")
    for slug in [
        "cintamanicakra-dharani",
        "jvala-mahaugra-dharani",
        "mahacundi-dharani",
        "aparimitayur-jnana-dharani",
        "bhaisajyaguru-abhisecani-dharani",
        "sukhavat-vyuha-dharani",
        "sri-mahadevi-dharani",
    ]:
        assert slug in ten_txt, f"Missing Ten Small Mantra {slug}"

    cbeta_txt = (WORKSPACE_ROOT / "src" / "data" / "generated" / "cbetaAuthRecords.ts").read_text(encoding="utf-8")
    assert "SD-" in cbeta_txt and "T19n0974B" in cbeta_txt and "T20n1064" in cbeta_txt

    taisho_txt = (WORKSPACE_ROOT / "src" / "data" / "generated" / "taishoMikkyoIndex.ts").read_text(encoding="utf-8")
    for vol in ["T18", "T19", "T20", "T21"]:
        assert vol in taisho_txt

    academy_txt = (
        WORKSPACE_ROOT / "src" / "components" / "guide" / "SanskritPhoneticsAcademy.tsx"
    ).read_text(encoding="utf-8")
    assert "SIDDHAM_VARNAMALA_VOWELS" in academy_txt
    assert "SIDDHAM_CONSONANT_VARGAS" in academy_txt

    matrix_txt = (WORKSPACE_ROOT / "src" / "data" / "siddhamMatrix.ts").read_text(encoding="utf-8")
    assert "CONS_MATRIX" in matrix_txt
    assert "VOWEL_MAP" in matrix_txt
    assert "SYLLABLE_OVERRIDES" in matrix_txt


def test_m3_04_typescript_strict_typecheck_passes() -> None:
    """Verify npx tsc --noEmit passes with zero TypeScript errors."""
    proc = subprocess.run(
        ["npx", "tsc", "--noEmit"],
        cwd=str(WORKSPACE_ROOT),
        capture_output=True,
        text=True,
        timeout=120,
    )
    assert proc.returncode == 0, f"tsc --noEmit failed:\n{proc.stdout}\n{proc.stderr}"


def test_m3_05_vite_server_5173_serves_app_and_embedded_engine_v3() -> None:
    """Verify http://localhost:5173/ serves index.html and /sanskrit_phonetic_engine.html."""
    _require_live_frontend()
    status, _, body = _http_get(f"{FRONTEND_URL}/")
    assert status == 200
    html = body.decode("utf-8", errors="replace")
    assert 'id="root"' in html
    assert "/src/main.tsx" in html or "assets/" in html

    s_eng, _, b_eng = _http_get(f"{FRONTEND_URL}/sanskrit_phonetic_engine.html")
    assert s_eng == 200
    assert len(b_eng) > 50_000
    assert b"SPRITE_MANIFEST" in b_eng and b"CONS_MATRIX" in b_eng


def test_m3_06_vite_5173_proxies_api_health_tts_syllable_and_sprite_assets() -> None:
    """Verify :5173 proxies /api/health, /api/tts, /api/syllable/{slp1}, and /audio/siddham_sprite_*."""
    _require_live_frontend()
    # 1. /api/health
    s_h, _, b_h = _http_get(f"{FRONTEND_URL}/api/health")
    assert s_h == 200
    health = json.loads(b_h.decode("utf-8"))
    if health.get("status") != "ok":
        pytest.skip(f"Live TTS backend not ready: {health}")
    assert health["sampleRate"] == 48000
    assert health["spriteReady"] is True
    assert int(health["spriteCount"]) >= 600

    # 2. /audio/siddham_sprite_manifest.json & /audio/siddham_sprite_48k.ogg
    s_m, _, b_m = _http_get(f"{FRONTEND_URL}/audio/siddham_sprite_manifest.json")
    assert s_m == 200
    manifest = json.loads(b_m.decode("utf-8"))
    assert manifest["sampleRate"] == 48000
    assert len(manifest["sprites"]) >= 600

    s_ogg, _, b_ogg = _http_get(f"{FRONTEND_URL}/audio/siddham_sprite_48k.ogg")
    assert s_ogg == 200 and len(b_ogg) > 200_000

    # 3. /api/syllable/hrIH?format=wav
    s_syl, _, b_syl = _http_get(f"{FRONTEND_URL}/api/syllable/hrIH?format=wav")
    assert s_syl == 200
    with wave.open(io.BytesIO(b_syl), "rb") as wf:
        assert wf.getframerate() == 48000
        assert wf.getsampwidth() == 2
        assert wf.getnchannels() == 1

    # 4. POST /api/tts
    s_tts, _, tts_data = _http_post_json(
        f"{FRONTEND_URL}/api/tts",
        {
            "text": "गते गते पारगते पारसंगते बोधि स्वाहा",
            "voice": "male",
            "rate": 1.0,
            "response_format": "json",
        },
    )
    assert s_tts == 200
    assert tts_data["sampleRate"] == 48000
    assert len(tts_data["syllableTimings"]) == 17
    wav_bytes = base64.b64decode(tts_data["audioBase64Wav"])
    with wave.open(io.BytesIO(wav_bytes), "rb") as wf:
        assert wf.getframerate() == 48000


def test_m3_07_core_transliterator_prosody_and_search_runtime_behavior() -> None:
    """Verify runtime behavior of transliterator, prosody, siddhamMatrix, and searchEngine on Sanskrit edge cases."""
    resolve_dir = json.dumps(str(WORKSPACE_ROOT))
    node_script = f"""
      const esbuild = require('esbuild');

      const bundle = esbuild.buildSync({{
        stdin: {{
          contents: `
            import {{ inputToSlp1, slp1ToIast, slp1ToDevanagari, slp1ToSiddhamUnicode }} from './src/core/transliterator.ts';
            import {{ iastToSiddham }} from './src/core/sanskrit/transliterator.ts';
            import {{ CONS_MATRIX, VOWEL_MAP }} from './src/data/siddhamMatrix.ts';
            import {{ analyzeSanskritLine }} from './src/core/prosody.ts';
            import {{ filterDharanis }} from './src/core/search/searchEngine.ts';
            import {{ FIRST_SCREEN_CORPUS }} from './src/data/firstScreenCorpus.ts';
            import {{ GRETIL_CANON_DHARANIS }} from './src/data/corpus/gretil-canon-adapter.ts';
            module.exports = {{
              inputToSlp1, slp1ToIast, slp1ToDevanagari, slp1ToSiddhamUnicode,
              iastToSiddham, CONS_MATRIX, VOWEL_MAP, analyzeSanskritLine,
              filterDharanis, FIRST_SCREEN_CORPUS, GRETIL_CANON_DHARANIS
            }};
          `,
          resolveDir: {resolve_dir},
          loader: 'ts',
        }},
        bundle: true,
        platform: 'node',
        format: 'cjs',
        write: false,
      }});

      const mod = {{ exports: {{}} }};
      const fn = new Function('exports', 'require', 'module', bundle.outputFiles[0].text);
      fn(mod.exports, require, mod);
      const api = mod.exports;

      const karts = api.analyzeSanskritLine('kārtsnyena śrī-bhagavān uvāca');
      const heart = api.analyzeSanskritLine('gate gate pāragate pārasaṃgate bodhi svāhā');
      const kartsAllSyls = karts.words.flatMap(w => w.syllables || []);
      const heartModern = heart.words.map(w => w.wordModernPhonetic || '').join(' ').trim();
      const heartTrad = heart.words.map(w => w.wordTangReconstruction || '').join('').trim();
      const searchHits = api.filterDharanis(api.FIRST_SCREEN_CORPUS, {{
        categoryId: 'all',
        query: 'usnisavijaya',
        onlyBookmarked: false,
        bookmarkedIds: new Set(),
      }});

      console.log(JSON.stringify({{
        consCount: Object.keys(api.CONS_MATRIX).length,
        vowelCount: Object.keys(api.VOWEL_MAP).length,
        kartsSyls: kartsAllSyls.map(s => ({{ slp1: s.slp1, weight: s.weight }})),
        heartModern,
        heartTrad,
        siddhamOm: api.slp1ToSiddhamUnicode('oM'),
        siddhamOmPrimary: api.iastToSiddham('oṃ'),
        gretilTotal: api.GRETIL_CANON_DHARANIS.length,
        firstScreenTotal: api.FIRST_SCREEN_CORPUS.length,
        searchHitCount: searchHits.length,
      }}));
    """
    proc = subprocess.run(
        ["node", "-e", node_script],
        cwd=str(WORKSPACE_ROOT),
        capture_output=True,
        text=True,
        timeout=30,
    )
    assert proc.returncode == 0, f"Node runtime evaluation failed:\n{proc.stderr}"
    out = json.loads(proc.stdout.strip().splitlines()[-1])
    assert out["consCount"] == 34
    assert out["vowelCount"] == 14
    assert out["kartsSyls"][:4] == [
        {"slp1": "kArt", "weight": "Guru"},
        {"slp1": "snye", "weight": "Guru"},
        {"slp1": "na", "weight": "Guru"},  # cross-word saṃyoge guru before cluster śr-
        {"slp1": "SrI", "weight": "Guru"},
    ]
    assert out["kartsSyls"][4] == {"slp1": "Ba", "weight": "Laghu"}
    assert len(out["heartModern"]) >= 10
    assert len(out["heartTrad"]) >= 10
    assert out["siddhamOm"] == "𑖌𑖽"
    assert out["siddhamOmPrimary"] == "𑖌𑖽"
    assert out["gretilTotal"] >= 25
    assert out["firstScreenTotal"] >= 30
    assert out["searchHitCount"] >= 1


