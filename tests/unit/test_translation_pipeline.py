"""
tests/unit/test_translation_pipeline.py

Offline Unit & Integration Tests for Milestone M3 Static Scripture Translation Pipeline:
  1. `scripts/prepare_translation_corpus.py` — Passthrough classifiers (kind=='d', raw Latin IAST
     dhāraṇī, unmarked phonetic dhāraṇī vs numbered prose enumerations, catalog refs, punctuation-only),
     gāthā detection, sub-paragraph splitting & lossless coverage invariants.
  2. `colab/run_batch_scripture_translation.py` — Deterministic zero-bakeoff VRAM routing (G4/H100/A100/L4),
     Mongolian Cyrillic prompt guard (`mn` -> `Cyrillic Mongolian`), `<think>` stripping, inline QA retries,
     and full end-to-end 3-pass execution against an offline stdlib mock OpenAI HTTP server.
  3. `scripts/verify_translations_qa.py` — Contract 2 schema, 1:1 `paraIndex`, verbatim `kind=='d'`,
     `<think>`/stub rejection, CJK leakage rejection, language-identity (`mn` Cyrillic vs vertical, `uk` vs `ru`,
     `ne` vs `hi`, `ar` bidi-override rejection), short-heading length exemption, Abrahamic distortion linter,
     and strict manifest bijection.
  4. `scripts/package_translations_release.py` — Fail-closed non-`v*` release tag guard, deterministic
     reproducible `.tar.gz` pure-direct-root packaging, and Contract 2 `translations-release.json` emission.

Runs 100% offline in `/opt/pipx/bin/pytest` (stdlib-only).
"""
from __future__ import annotations

import gzip
import http.server
import json
import pathlib
import socketserver
import sys
import tarfile
import threading
from typing import Any

import pytest

REPO_ROOT = pathlib.Path(__file__).resolve().parents[2]
for p in (str(REPO_ROOT / "scripts"), str(REPO_ROOT / "colab")):
    if p not in sys.path:
        sys.path.insert(0, p)

import package_translations_release as pkg_mod
import prepare_translation_corpus as prep_mod
import run_batch_scripture_translation as run_mod
import verify_translations_qa as qa_mod


# ==============================================================================
# 1. Corpus Prep — Passthrough, Gāthā, & Sub-Paragraph Splitting Invariants
# ==============================================================================


def test_passthrough_classifiers_cover_all_five_cbeta_edge_cases() -> None:
    # 1. kind === 'd' unconditional bypass
    assert prep_mod.is_verbatim_passthrough_paragraph("d", "曩謨薩嚩怛他蘗多南唵") == (
        True,
        "dharani_block",
    )
    # 2. Pure ASCII Taishō catalog header p[0]
    assert prep_mod.is_verbatim_passthrough_paragraph("t", "No. 1153 [cf. No. 1154]") == (
        True,
        "catalog_ref",
    )
    # Mixed-CJK catalog header (T14n0450) MUST NOT be passthrough
    assert prep_mod.is_verbatim_passthrough_paragraph(
        "t", "No. 450 [Nos. 449, 451; 灌頂經卷第十二]"
    ) == (False, "")
    # 3. Punctuation-only fragments (T18n0850)
    assert prep_mod.is_verbatim_passthrough_paragraph("t", "…") == (True, "punctuation_only")
    assert prep_mod.is_verbatim_passthrough_paragraph("t", "』") == (True, "punctuation_only")
    # 4. Raw Sanskrit IAST dhāraṇī tagged kind='t' (T20n1153 p[70]/p[74])
    raw_latin = (
        "Namaḥ sarvatathāgatānāṁ oṁ vipulagarbhe maṇiprabhe tathāgatanidarśane "
        "maṇimaṇi suprabhe vimale sāgaragambhīre hūṁ hūṁ jvala jvala svāhā"
    )
    assert prep_mod.is_verbatim_passthrough_paragraph("t", raw_latin) == (
        True,
        "raw_latin_dharani",
    )
    # 5. Unmarked phonetic dhāraṇī (Lotus Ch. 26) vs numbered prose enumeration (T18n0855 p[2])
    lotus_mantra = "「安爾(一) 曼爾(二) 摩禰(三) 摩摩禰(四) 旨隸(五) 遮梨第(六) 賒咩(七) 賒履多尾(八) 羶帝(九)"
    assert prep_mod.is_verbatim_passthrough_paragraph("t", lotus_mantra) == (
        True,
        "unmarked_phonetic_dharani",
    )
    prose_enum = "諸佛歡喜(一)、去垢清淨(二)、能令眾生發菩提心(三)、菩薩常隨擁護(四)。"
    assert prep_mod.is_verbatim_passthrough_paragraph("t", prose_enum) == (False, "")


def test_gatha_detection_and_lossless_sub_paragraph_chunking() -> None:
    gatha = "「我今說隨求，愍念諸有情。 此大陀羅尼，能摧難調者。 一切諸重罪，聞者悉消滅。 諸天常守護，所願皆成就。」"
    assert prep_mod.is_gatha_paragraph("t", gatha, prev_text="爾時世尊而說偈言：") is True
    assert qa_mod.is_gatha_paragraph("t", gatha, prev_text="爾時世尊而說偈言：") is True

    # Build a 2,100-char paragraph and verify contiguous lossless partitioning
    long_para = "。".join([f"善男子若有受持讀誦書寫此大陀羅尼經者一切罪障悉皆消滅第{i:03d}句" for i in range(65)]) + "。"
    assert len(long_para) > 1500
    paras = [
        ["t", "No. 9999"],
        ["h", "測試大陀羅尼經卷上"],
        ["t", "爾時世尊告阿難言。"],
        ["d", "唵嚩日囉達摩娑嚩賀"],
        ["t", long_para],
    ]
    passthrough: dict[str, str] = {}
    gatha_indices: set[int] = set()
    for i, (k, t) in enumerate(paras):
        is_pt, reason = prep_mod.is_verbatim_passthrough_paragraph(k, t)
        if is_pt:
            passthrough[str(i)] = reason
        elif prep_mod.is_gatha_paragraph(k, t, prev_text=paras[i - 1][1] if i > 0 else ""):
            gatha_indices.add(i)
    chunk_plan = prep_mod.build_chunk_plan(paras, passthrough, gatha_indices)
    assert passthrough["0"] == "catalog_ref"
    assert passthrough["3"] == "dharani_block"
    sub_chunks = [c for c in chunk_plan if c["mode"] == "sub_para" and c["paraIndex"] == 4]
    assert len(sub_chunks) >= 3
    reconstructed = "".join(long_para[c["startChar"] : c["endChar"]] for c in sub_chunks)
    assert reconstructed == long_para
    assert [c["subIndex"] for c in sub_chunks] == list(range(len(sub_chunks)))
    assert all(c["sourceChars"] <= 750 for c in sub_chunks)


# ==============================================================================
# 2. Zero-Bakeoff Model Routing & Mongolian Prompt Guard
# ==============================================================================


def test_zero_bakeoff_vram_routing_and_mongolian_cyrillic_guard() -> None:
    plan_g4 = run_mod.select_model_plan(95.6)
    assert plan_g4["zh-modern"].model_label == "GLM-4.5-Air-UD-Q4_K_XL"
    assert plan_g4["en"].model_label == "Mitra-Translate-Qwen3.5-9.0B-Q8_0"
    assert plan_g4["world26"].model_label == "Hy-MT3-30B-A3B-Q8_0"
    assert plan_g4["world26"].no_system_role is True
    assert plan_g4["world26"].thinking_mode == "reasoning_effort_no_think"

    plan_a100_40 = run_mod.select_model_plan(40.0)
    assert plan_a100_40["zh-modern"].model_label == "Qwen3.5-35B-A3B-UD-Q4_K_XL"
    assert plan_a100_40["en"].model_label == "Mitra-Translate-Qwen3.5-9.0B-Q8_0"
    assert plan_a100_40["world26"].model_label == "Hy-MT3-30B-A3B-Q4_K_M"

    plan_l4 = run_mod.select_model_plan(24.0)
    assert plan_l4["zh-modern"].model_label == "GLM-4.7-Flash-UD-Q4_K_XL"
    assert plan_l4["en"].slots == 16
    assert plan_l4["world26"].per_slot_ctx == 4096

    # Verify Mongolian prompt explicitly demands Cyrillic Mongolian (NOT traditional vertical)
    mn_msgs = run_mod.build_world_lang_messages(
        lang="mn",
        src_lzh="若有善男子受持此陀羅尼者，一切罪障悉皆消滅。",
        zh_modern="如果有善男子受持这部陀罗尼，一切罪障都会全部消除。",
        en_anchor="If any son of noble family upholds this dhāraṇī, all karmic obscurations will be extinguished.",
        kind="t",
        is_gatha=False,
        no_system_role=True,
    )
    assert len(mn_msgs) == 1 and mn_msgs[0]["role"] == "user"
    assert "Cyrillic Mongolian" in mn_msgs[0]["content"]

    # Reject Traditional vertical Mongolian script in inline QA
    ok_vert, reason_vert = run_mod.fast_inline_qa_check(
        "若有善男子受持此陀羅尼者，一切罪障悉皆消滅。",
        "ᠮᠣᠩᠭᠣᠯ ᠪᠢᠴᠢᠭ ᠪᠤᠷᠬᠠᠨ",
        lang="mn",
        kind="t",
    )
    assert ok_vert is False
    assert "mongolian" in reason_vert


# ==============================================================================
# 3. End-to-End 3-Pass Runner + QA Validator + Packager (Mock OpenAI Server)
# ==============================================================================


class _MockOpenAIHandler(http.server.BaseHTTPRequestHandler):
    def log_message(self, format: str, *args: Any) -> None:
        return

    def do_POST(self) -> None:
        length = int(self.headers.get("Content-Length", "0"))
        body = json.loads(self.rfile.read(length).decode("utf-8"))
        msgs = body.get("messages") or []
        user_txt = msgs[-1]["content"] if msgs else ""
        sys_txt = msgs[0]["content"] if len(msgs) > 1 else ""

        if "现代简体汉语白话文" in sys_txt or "白话文" in user_txt:
            # JSON batch mode for zh-modern (includes deliberate <think> wrapper to verify stripping!)
            m = user_txt.find('{"scriptureId"')
            if m >= 0 and '"items"' in user_txt:
                payload = json.loads(user_txt[m:])
                tr = {}
                for it in payload["items"]:
                    if it["kind"] == "h":
                        tr[it["key"]] = "般若波罗蜜多心经（白话译本）"
                    elif it.get("isGatha"):
                        tr[it["key"]] = "我现在宣说大随求真言，\n慈悲怜悯一切有情众生。"
                    else:
                        tr[it["key"]] = (
                            "这个时候，观自在菩萨在深修般若波罗蜜多的时候，照见五蕴都是空性，于是度脱了一切苦厄。"
                            "如果有善男子、善女人受持读诵这部经典，所有的业障就能够全部消除，并且成就无上正等正觉。"
                        )
                out_obj: dict[str, Any] = {"translations": tr}
                if payload.get("translateMeta"):
                    out_obj["title"] = "般若波罗蜜多心经"
                    out_obj["byline"] = "唐代 玄奘法师译"
                content = "<think>internal reasoning that must be stripped</think>\n" + json.dumps(
                    out_obj, ensure_ascii=False
                )
            else:
                content = "这个时候，观自在菩萨照见五蕴都是空性，因此度脱了一切苦厄。"
        elif "Provide your translation in English:" in user_txt:
            if "This is a scripture title" in user_txt:
                content = "<think>strip me</think>Heart of the Perfection of Transcendent Wisdom Sūtra"
            elif "This passage is Buddhist verse" in user_txt:
                content = "Now I proclaim the Mahāpratisarā dhāraṇī,\nOut of compassion for all sentient beings."
            else:
                content = (
                    "At that time, the bodhisattva Avalokiteśvara, practicing the profound prajñāpāramitā, "
                    "clearly perceived that the five aggregates are empty of inherent nature and thus transcended "
                    "all suffering and karmic obscurations, attaining anuttara-samyak-saṃbodhi."
                )
        elif "into Japanese" in user_txt:
            content = (
                "その時、観自在菩薩は深遠なる般若波羅蜜多を実践し、五蘊がすべて空であることを見極めて、"
                "一切の苦しみと業障を超越し、無上正等正覚を成就したのである。"
            )
        elif "into Arabic" in user_txt:
            content = (
                "في ذلك الوقت، أدرك البوديساتفا أفالوكيتيشفارا أثناء ممارسته لحكمة البراجناباراميتا العميقة "
                "أن المكونات الخمسة خالية من الذاتية، فتجاوز جميع الآلام والعوائق الكارمية وحقق الاستنارة التامة."
            )
        elif "into Cyrillic Mongolian" in user_txt:
            content = (
                "Тэр үед бодьсадва Авалокитешвара гүн гүнзгий билиг барамидын бясалгалыг үйлдэн, "
                "таван цогц нь бүгд хоосон болохыг ухаарч, бүх зовлон болон үйлийн түйтгэрээс гэтэлж, "
                "төгс гэгээрэлд хүрсэн болой."
            )
        else:
            content = "Academic Buddhist translation of the passage with Tathāgata and bodhisattva."

        resp_bytes = json.dumps(
            {"choices": [{"message": {"role": "assistant", "content": content}}]},
            ensure_ascii=False,
        ).encode("utf-8")
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(resp_bytes)))
        self.end_headers()
        self.wfile.write(resp_bytes)


def test_end_to_end_runner_qa_and_packager_offline(tmp_path: pathlib.Path) -> None:
    # 1. Create synthetic CBETA source sutra with all key structures (catalog ref, heading, prose, gāthā, dharani)
    cbeta_dir = tmp_path / "cbeta"
    sutra_path = cbeta_dir / "T" / "T08n0251.json.gz"
    sutra_path.parent.mkdir(parents=True, exist_ok=True)
    dharani_text = "揭諦揭諦 波羅揭諦 波羅僧揭諦 菩提薩婆訶"
    cbeta_doc = {
        "id": "T08n0251",
        "collection": "T",
        "vol": "T08",
        "title": "般若波羅蜜多心經",
        "byline": "唐 玄奘譯",
        "url": "https://cbetaonline.dila.edu.tw/zh/T08n0251",
        "paragraphs": [
            ["t", "No. 251 [Nos. 250, 252-255]"],
            ["h", "般若波羅蜜多心經"],
            ["t", "觀自在菩薩行深般若波羅蜜多時，照見五蘊皆空，度一切苦厄。若有善男子善女人受持讀誦此經，一切罪障悉皆消滅。"],
            ["t", "「我今說隨求，愍念諸有情。 此大陀羅尼，能摧難調者。 一切諸重罪，聞者悉消滅。 諸天常守護，所願皆成就。」"],
            ["d", dharani_text],
        ],
        "dharani": [{"text": dharani_text}],
    }
    with gzip.open(sutra_path, "wt", encoding="utf-8") as gz:
        json.dump(cbeta_doc, gz, ensure_ascii=False)

    passthrough: dict[str, str] = {}
    gatha_set: set[int] = set()
    for i, (k, t) in enumerate(cbeta_doc["paragraphs"]):
        is_pt, reason = prep_mod.is_verbatim_passthrough_paragraph(k, t)
        if is_pt:
            passthrough[str(i)] = reason
        elif prep_mod.is_gatha_paragraph(
            k, t, prev_text=cbeta_doc["paragraphs"][i - 1][1] if i > 0 else ""
        ):
            gatha_set.add(i)
    gatha_indices = sorted(gatha_set)
    chunk_plan = prep_mod.build_chunk_plan(cbeta_doc["paragraphs"], passthrough, gatha_set)
    input_jsonl = tmp_path / "input.jsonl.gz"
    input_rec = {
        "schemaVersion": "1.0",
        "id": "T08n0251",
        "collection": "T",
        "vol": "T08",
        "tier": "P1a",
        "tierBand": "P1a-1",
        "priorityRank": 1,
        "selectionReasons": ["marquee"],
        "title": cbeta_doc["title"],
        "byline": cbeta_doc["byline"],
        "sourceSha256": "0" * 64,
        "paragraphCount": len(cbeta_doc["paragraphs"]),
        "translatableParagraphCount": 3,
        "passthroughParagraphCount": 2,
        "dharaniBlockCount": 1,
        "proseChars": 120,
        "translatableChars": 100,
        "dharaniChars": len(dharani_text),
        "totalChars": 140,
        "maxTranslatableParaChars": 60,
        "paragraphs": cbeta_doc["paragraphs"],
        "passthrough": passthrough,
        "gathaIndices": gatha_indices,
        "chunkPlan": chunk_plan,
    }
    with gzip.open(input_jsonl, "wt", encoding="utf-8") as gz:
        gz.write(json.dumps(input_rec, ensure_ascii=False) + "\n")

    # 2. Spin up local mock OpenAI HTTP server
    server = socketserver.ThreadingTCPServer(("127.0.0.1", 0), _MockOpenAIHandler)
    port = server.server_address[1]
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()

    out_dir = tmp_path / "translations"
    try:
        rc = run_mod.main(
            [
                "--input",
                str(input_jsonl),
                "--out-dir",
                str(out_dir),
                "--version",
                "1.0.0",
                "--stages",
                "zh-modern,en,world26",
                "--world-langs",
                "ja,ar,mn",
                "--api-base",
                f"http://127.0.0.1:{port}/v1",
                "--skip-server-launch",
                "--vram-gb-override",
                "40.0",
                "--workers",
                "4",
            ]
        )
        assert rc == 0
    finally:
        server.shutdown()
        server.server_close()

    # 3. Verify all 5 languages produced exact 1:1 paragraphs & byte-for-byte verbatim dharani
    for lang in ("zh-modern", "en", "ja", "ar", "mn"):
        fpath = out_dir / lang / "T" / "T08n0251.json.gz"
        assert fpath.is_file(), f"Missing output for {lang}"
        doc = json.load(gzip.open(fpath, "rt", encoding="utf-8"))
        assert len(doc["paragraphs"]) == 5
        assert doc["paragraphs"][0] == ["t", "No. 251 [Nos. 250, 252-255]"]
        assert doc["paragraphs"][4] == ["d", dharani_text]
        assert "<think>" not in json.dumps(doc, ensure_ascii=False)

    # 4. Run full deterministic QA audit with --write-scores
    qa_report_path = tmp_path / "qa-report.json"
    qa_rc = qa_mod.main(
        [
            "--translations-dir",
            str(out_dir),
            "--cbeta-dir",
            str(cbeta_dir),
            "--min-score",
            "75.0",
            "--write-scores",
            "--report-json",
            str(qa_report_path),
        ]
    )
    assert qa_rc == 0, qa_report_path.read_text("utf-8")
    qa_report = json.loads(qa_report_path.read_text("utf-8"))
    assert qa_report["passedFiles"] == 5
    assert qa_report["failedFiles"] == 0

    # 5. Package twice and assert 100% deterministic reproducible SHA-256 + Contract 2 descriptor
    bundle_dir_1 = tmp_path / "bundles1"
    bundle_dir_2 = tmp_path / "bundles2"
    desc_path = tmp_path / "translations-release.json"
    assert (
        pkg_mod.main(
            [
                "--translations-dir",
                str(out_dir),
                "--out-dir",
                str(bundle_dir_1),
                "--descriptor-out",
                str(desc_path),
                "--release-tag",
                "cdn-translations-v1",
                "--base-url",
                "https://github.com/fabushiios/sarva-dharani-kosa/releases/download/cdn-translations-v1",
            ]
        )
        == 0
    )
    assert (
        pkg_mod.main(
            [
                "--translations-dir",
                str(out_dir),
                "--out-dir",
                str(bundle_dir_2),
            ]
        )
        == 0
    )
    b1 = bundle_dir_1 / "translations-v1.0.0-core.tar.gz"
    b2 = bundle_dir_2 / "translations-v1.0.0-core.tar.gz"
    assert pkg_mod.compute_sha256(b1) == pkg_mod.compute_sha256(b2)
    with tarfile.open(b1, "r:gz") as tf:
        names = tf.getnames()
        assert names[0] == "manifest.json.gz"
        assert all(not n.startswith("translations/") for n in names)

    desc = json.loads(desc_path.read_text("utf-8"))
    assert desc["version"] == "1.0.0"
    assert len(desc["bundles"]) == 1
    assert desc["bundles"][0]["sha256"] == pkg_mod.compute_sha256(b1)[0]
    assert desc["bundles"][0]["sizeBytes"] == b1.stat().st_size


# ==============================================================================
# 4. Fail-Closed Safety Guards (Non-v* Tag & QA Rejection Tests)
# ==============================================================================


def test_release_tag_guard_blocks_all_v_tags() -> None:
    assert pkg_mod.validate_release_tag("cdn-translations-v1") == "cdn-translations-v1"
    for forbidden in ("v1.0.0", "V2", "v0.1", "refs/tags/v1.0", "", " cdn ", "bad/tag"):
        with pytest.raises(ValueError):
            pkg_mod.validate_release_tag(forbidden)


def test_qa_rejects_mutated_dharani_think_leak_and_abrahamic_distortion(tmp_path: pathlib.Path) -> None:
    cbeta_dir = tmp_path / "cbeta"
    sutra_path = cbeta_dir / "T" / "T08n0251.json.gz"
    sutra_path.parent.mkdir(parents=True, exist_ok=True)
    cbeta_doc = {
        "id": "T08n0251",
        "collection": "T",
        "vol": "T08",
        "title": "心經",
        "byline": "唐 玄奘譯",
        "paragraphs": [
            ["h", "般若波羅蜜多心經"],
            ["t", "觀自在菩薩行深般若波羅蜜多時，照見五蘊皆空，度一切苦厄。"],
            ["d", "揭諦揭諦波羅揭諦"],
        ],
    }
    with gzip.open(sutra_path, "wt", encoding="utf-8") as gz:
        json.dump(cbeta_doc, gz, ensure_ascii=False)

    # Mutated kind=='d' MUST hard-fail
    bad_dir = tmp_path / "bad_tr"
    bad_file = bad_dir / "en" / "T" / "T08n0251.json.gz"
    bad_file.parent.mkdir(parents=True, exist_ok=True)
    bad_doc = {
        "id": "T08n0251",
        "lang": "en",
        "title": "Heart Sutra",
        "byline": "Translated by Xuanzang",
        "model": "Mitra-Translate-Qwen3.5-9.0B-Q8_0",
        "standard": "academic-v1",
        "generatedAt": "2026-12-01T00:00:00Z",
        "paragraphs": [
            ["h", "Heart Sutra"],
            ["t", "<think>oops</think> God forgives all sins of the soul."],
            ["d", "MUTATED DHARANI"],
        ],
    }
    with gzip.open(bad_file, "wt", encoding="utf-8") as gz:
        json.dump(bad_doc, gz, ensure_ascii=False)

    res = qa_mod.verify_single_translation(
        bad_doc, cbeta_doc, expected_lang="en", expected_canon_id="T08n0251", expected_col="T", min_score=75.0
    )
    assert res["status"] == "FAIL"
    assert res["qaScore"] <= 49.0
    err_str = " ".join(res["hardErrors"])
    assert "DHARANI" in err_str.upper() or "VERBATIM" in err_str.upper()
    assert "THINK" in err_str.upper() or "SPECIAL" in err_str.upper()


# ==============================================================================
# 5. Publication-Grade v2 Quality Guards & 28-Language Dhāraṇī Phonetics Tests
# ==============================================================================


def test_longest_match_glossary_prevents_samaya_samadhi_collision() -> None:
    src = "毘盧遮那如來為授母陀羅尼印三昧耶神通法品而最為第一"
    # In `en`, `三昧耶` MUST map to samaya and NEVER trigger `三昧 -> samādhi`!
    en_pairs = dict(run_mod.match_glossary_terms(src, "en"))
    assert "三昧耶" in en_pairs and "samaya" in en_pairs["三昧耶"].lower()
    assert "三昧" not in en_pairs
    assert "母陀羅尼" in en_pairs and "mātṛkā" in en_pairs["母陀羅尼"]
    assert "陀羅尼" not in en_pairs

    # In `zh-modern`, `母陀羅尼` maps cleanly to `佛母陀罗尼` and `三昧耶` to `三昧耶` (no `三昧` collision)
    zh_pairs = dict(run_mod.match_glossary_terms(src, "zh-modern"))
    assert "佛母陀罗尼" in zh_pairs["母陀羅尼"]
    assert zh_pairs.get("三昧耶") == "三昧耶"
    assert "三昧" not in zh_pairs


def test_sanitization_and_publication_grade_inline_qa_guards() -> None:
    # 1. Markdown emphasis & stray Chinese quotes stripped cleanly
    cleaned_en = run_mod.sanitize_model_output(
        "Translation: (Excerpt from the *Amoghapāśakalparāja-sūtra*, **twenty-eight** fascicles)",
        lang="en",
    )
    assert "*" not in cleaned_en
    assert cleaned_en.startswith("(Excerpt from the Amoghapāśakalparāja-sūtra")

    cleaned_mn = run_mod.sanitize_model_output("(《Амогхапаша сутра»-ын боть)", lang="mn")
    assert "《" not in cleaned_mn and "«" in cleaned_mn

    # 2. Foreign-script contamination (Oriya U+0B3E inside Tibetan `bo`) hard-rejected
    ok_bo, reason_bo = run_mod.fast_inline_qa_check(
        "毘盧遮那如來為授母陀羅尼印三昧耶神通法品",
        "དེ་བཞིན་གཤེགས་པ་ཏཐାག་ཀྱིས་གསུངས་པ།",
        lang="bo",
        kind="t",
    )
    assert ok_bo is False and "foreign_script_contamination" in reason_bo

    # 3. Prompt meta-leakage (Mongolian "Academic Style Title") hard-rejected
    ok_mn, reason_mn = run_mod.fast_inline_qa_check(
        "不空羂索毘盧遮那佛大灌頂光真言一卷",
        "Вайрочана Бурхан багшийн Тарнигийн Эрдэмтэн Загварын Гарчиг",
        lang="mn",
        kind="h",
    )
    assert ok_mn is False and reason_mn == "prompt_meta_leak"

    # 4. Soft excellence gates catch flattened gāthā & Abrahamic terms for auto-retry
    long_gatha = "我今說隨求，愍念諸有情。" * 10
    ok_g, reason_g = run_mod.fast_inline_qa_check(
        long_gatha,
        "Now I proclaim the Mahāpratisarā dhāraṇī out of compassion for all sentient beings in all worlds without line breaks.",
        lang="en",
        kind="t",
        is_gatha=True,
        strict_soft=True,
    )
    assert ok_g is False and reason_g == "soft:flattened_gatha"

    ok_ab, reason_ab = run_mod.fast_inline_qa_check(
        "若有眾生具造十惡五逆諸罪，應墮地獄。",
        "If sentient beings who are sinners commit evil deeds, their souls fall into hell.",
        lang="en",
        kind="t",
        strict_soft=True,
    )
    assert ok_ab is False and "abrahamic_term" in reason_ab

    # 5. Degenerate repetition loop hard-rejected (e.g. Tibetan IQ2 runaway loop)
    loop_bo = "གལ་ཏེ་སེམས་ཅན་ཞིག་གིས་" + ("འཇིམ་རྡོ་ལྟ་བུས་" * 8)
    ok_loop, reason_loop = run_mod.fast_inline_qa_check(
        "若有眾生具造十惡五逆諸罪，猶如微塵滿斯世界。",
        loop_bo,
        lang="bo",
        kind="t",
        strict_soft=False,
    )
    assert ok_loop is False and reason_loop.startswith("repetition_loop")
    assert qa_mod.detect_repetition_loop(loop_bo) is not None

    # 6. Semi-classical zh-modern residue caught by soft excellence gate
    ok_semi, reason_semi = run_mod.fast_inline_qa_check(
        "爾時世尊告金剛手言：若有眾生受持此真言，所有罪障悉皆消滅，身壞命終往生極樂。",
        "尔时世尊告金刚手言：若有众生受持此真言，所有罪障悉皆消灭，身坏命终往生极乐世界。",
        lang="zh-modern",
        kind="t",
        strict_soft=True,
    )
    assert ok_semi is False and reason_semi.startswith("soft:zh_semiclassical_residue")


def test_dharani_phonetics_engine_and_strict_matching() -> None:
    import dharani_phonetics as dp

    iast = "oṃ amogha vairocana mahāmudrā maṇi padma jvāla pravartaya hūṃ |"
    # Clean pipe stripping
    assert "|" not in dp.normalize_iast(iast)
    # Authentic Tibetan Kangyur conjuncts
    bo = dp.iast_to_tibetan(iast)
    assert "ཨོཾ" in bo and "མུ་དྲཱ" in bo and "པདྨ" in bo and "ཛྭཱ་ལ" in bo and "ཧཱུྃ" in bo
    # Complete Chinese diphthong + cluster codas (vairocana -> 外罗查那, mudrā -> 姆德拉, padma -> 巴德玛)
    zh = dp.iast_to_zh_approx(iast)
    assert "嗡" in zh and "外罗查那" in zh and "姆德拉" in zh and "巴德玛" in zh and zh.endswith("吽")
    # Italian context-sensitive soft c/sc (no `cii` or `scii`)
    it = dp.transliterate_iast_for_lang("cinta śiva cale", "it")
    assert "cii" not in it and "scii" not in it and "ciale" in it
    # Strict mismatch guard rejects unrelated short mantra in a curated sutra
    idx = dp.build_sanskrit_dharani_index(REPO_ROOT)
    assert dp.match_dharani_sanskrit_iast("T19n1002", "唵阿謨伽尾盧左曩摩賀母捺囉麼抳缽納麼入嚩攞缽囉韈哆野吽", idx) is not None
    assert dp.match_dharani_sanskrit_iast("T19n1002", "唵啞吽", idx) is None

