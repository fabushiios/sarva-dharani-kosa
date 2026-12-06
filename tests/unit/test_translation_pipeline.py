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
    assert plan_g4["world26"].model_label == "gemma-4-31B-it-Q8_0"
    assert plan_g4["world26"].no_system_role is False
    assert plan_g4["world26"].thinking_mode == "enable_thinking_false"

    plan_g4_hymt = run_mod.select_model_plan(95.6, hy_mt3_quant="q8_0")
    assert plan_g4_hymt["world26"].model_label == "Hy-MT3-30B-A3B-Q8_0"
    assert plan_g4_hymt["world26"].no_system_role is True
    assert plan_g4_hymt["world26"].thinking_mode == "reasoning_effort_no_think"

    plan_a100_40 = run_mod.select_model_plan(40.0)
    assert plan_a100_40["zh-modern"].model_label == "Qwen3.5-35B-A3B-UD-Q4_K_XL"
    assert plan_a100_40["en"].model_label == "Mitra-Translate-Qwen3.5-9.0B-Q8_0"
    assert plan_a100_40["world26"].model_label == "gemma-4-31B-it-UD-Q6_K_XL"

    plan_l4 = run_mod.select_model_plan(24.0)
    assert plan_l4["zh-modern"].model_label == "GLM-4.7-Flash-UD-Q4_K_XL"
    assert plan_l4["en"].slots == 16
    assert plan_l4["world26"].model_label == "gemma-4-26B-A4B-it-UD-Q4_K_XL"
    assert plan_l4["world26"].per_slot_ctx == 6144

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
            elif "诗偈" in user_txt:
                content = (
                    "我现在宣说大随求真言，慈悲怜悯一切有情众生。\n"
                    "这部大陀罗尼能够摧伏难以调伏的众生。\n"
                    "一切深重罪业，听闻之后都会彻底消除。\n"
                    "诸天常来守护，一切心愿都能圆满成就。"
                )
            else:
                content = "这个时候，观自在菩萨照见五蕴都是空性，因此度脱了一切苦厄。"
        elif "Provide your translation in English:" in user_txt:
            if "This is a scripture title" in user_txt:
                content = "<think>strip me</think>Heart of the Perfection of Transcendent Wisdom Sūtra"
            elif "This passage is Buddhist verse" in user_txt:
                content = (
                    "Now I proclaim the Mahāpratisarā dhāraṇī, out of compassion for all sentient beings.\n"
                    "This great dhāraṇī subdues those difficult to tame.\n"
                    "All grave karmic offenses are extinguished upon hearing it.\n"
                    "The devas ever guard the practitioner, and all aspirations are fulfilled."
                )
            else:
                content = (
                    "At that time, the bodhisattva Avalokiteśvara, practicing the profound prajñāpāramitā, "
                    "clearly perceived that the five aggregates are empty of inherent nature and thus transcended "
                    "all suffering and karmic obscurations, attaining anuttara-samyak-saṃbodhi."
                )
        elif "into Japanese" in user_txt or "Provide your translation in Japanese:" in user_txt:
            if "This is Buddhist verse" in user_txt or "This passage is Buddhist verse" in user_txt:
                content = (
                    "今こそ私は大随求陀羅尼を説き、すべての有情を憐れむ。\n"
                    "この大陀羅尼は調伏しがたい者をことごとく制する。\n"
                    "あらゆる重罪も聞く者はみな消滅し、\n"
                    "諸天は常に守護し、願いはすべて成就する。"
                )
            else:
                content = (
                    "その時、観自在菩薩は深遠なる般若波羅蜜多を実践し、五蘊がすべて空であることを見極めて、"
                    "一切の苦しみと業障を超越し、無上正等正覚を成就したのである。"
                )
        elif "into Arabic" in user_txt:
            if "This is Buddhist verse" in user_txt:
                content = (
                    "الآن أعلن داراني ماهابراتيسارا رحمةً بجميع الكائنات الواعية،\n"
                    "فهذه الداراني العظيمة تُخضع من يصعب ترويضهم،\n"
                    "وتُزيل جميع العوائق الكارمية الجسيمة عند سماعها،\n"
                    "ويحرس الديفا الممارس دائماً وتتحقق جميع أمانيه."
                )
            else:
                content = (
                    "في ذلك الوقت، أدرك البوديساتفا أفالوكيتيشفارا أثناء ممارسته لحكمة البراجناباراميتا العميقة "
                    "أن المكونات الخمسة خالية من الذاتية، فتجاوز جميع الآلام والعوائق الكارمية وحقق الاستنارة التامة."
                )
        elif "into Cyrillic Mongolian" in user_txt:
            if "This is Buddhist verse" in user_txt:
                content = (
                    "Эдүгээ би хамаг амьтныг энэрч Махапратисара тарнийг номлоё,\n"
                    "Энэхүү их тарни номхтгоход бэрх бүхнийг эрхшээнэ,\n"
                    "Хүнд үйлийн түйтгэр бүгд сонссон төдийд арилан устмой,\n"
                    "Тэнгэр нар үргэлж сахин хамгаалж хүсэл бүгд бүтэх болой."
                )
            else:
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
    idx = _get_cached_dharani_index()
    assert dp.match_dharani_sanskrit_iast("T19n1002", "唵阿謨伽尾盧左曩摩賀母捺囉麼抳缽納麼入嚩攞缽囉韈哆野吽", idx) is not None
    assert dp.match_dharani_sanskrit_iast("T19n1002", "唵啞吽", idx) is None


_CACHED_DHARANI_INDEX: dict[str, Any] | None = None


def _get_cached_dharani_index() -> dict[str, Any]:
    global _CACHED_DHARANI_INDEX
    if _CACHED_DHARANI_INDEX is None:
        import dharani_phonetics as dp

        _CACHED_DHARANI_INDEX = dp.build_sanskrit_dharani_index(REPO_ROOT)
    return _CACHED_DHARANI_INDEX


# ==============================================================================
# 6. M1 Comprehensive Feature Tests (F01–F14 & Contracts 1, 2, 2B)
# ==============================================================================


def test_f01_gemma4_thinking_channel_and_special_tokens() -> None:
    import dharani_phonetics as dp

    # 1. Closed & unclosed Gemma-4 thinking blocks, bare `thought\n...<channel|>`, `<thought>`, turn tokens
    cases = [
        ("<|turn>model\n<|channel>thought\nThinking Process:\n1. Check terms.\n<channel|>The Tathāgata spoke.<turn|>", "The Tathāgata spoke."),
        ("thought\nStep 1: analyze\n<channel|>Avalokiteśvara taught the Dharma.", "Avalokiteśvara taught the Dharma."),
        ("<start_of_turn>model\n<thought>internal notes</thought>Heart Sūtra<end_of_turn>", "Heart Sūtra"),
        ("<|channel>thought\ntruncated reasoning without closing tag", ""),
        ("<|assistant|>The bodhisattva vowed.<|eot_id|><|message|>", "The bodhisattva vowed."),
    ]
    for raw, expected in cases:
        assert run_mod.sanitize_model_output(raw, lang="en") == expected

    # 2. Inline QA rejects every special-token variant when unsanitized
    for leaked in (
        "<|channel>thought\nplan<channel|>Actual text",
        "thought\nplan\n<channel|>Actual text",
        "<thought>plan</thought>Actual text",
        "<|turn>model Actual text<turn|>",
        "<start_of_turn>model Actual text<end_of_turn>",
        "Actual text<|eot_id|>",
        "<|assistant|>Actual text<|message|>",
    ):
        ok, reason = run_mod.fast_inline_qa_check("爾時世尊告阿難言。", leaked, lang="en", kind="t", strict_soft=False)
        assert ok is False and reason == "special_token_leak", f"Failed to reject: {leaked!r} -> {reason}"

    # 3. parse_json_object_tolerant strips Gemma-4 channels/turns before JSON extraction
    raw_json = '<|turn>model\n<|channel>thought\nlet me format json\n<channel|>{"summaryZh":"全经主旨","summaryEn":"Sutra overview"}<turn|>'
    obj = run_mod.parse_json_object_tolerant(raw_json)
    assert obj == {"summaryZh": "全经主旨", "summaryEn": "Sutra overview"}

    # 4. _doc_has_quality_defects flags Gemma-4 special tokens as hard fail
    bad_doc = {
        "id": "T08n0251",
        "lang": "en",
        "title": "Heart Sūtra",
        "byline": "Xuanzang",
        "paragraphs": [["t", "<|channel>thought\noops<channel|>Heart Sūtra"]],
    }
    has_def, is_hard, reason = run_mod._classify_doc_defects(bad_doc, None, lang="en")
    assert has_def is True and is_hard is True and "special_token" in reason

    # 5. dharani_phonetics.validate_reconstructed_iast rejects Gemma-4 channel tokens
    assert dp.validate_reconstructed_iast("唵阿謨伽尾盧左曩吽", "<|channel>thought\nfoo<channel|>oṃ amogha vairocana hūṃ") == ""
    assert dp.validate_reconstructed_iast("唵阿謨伽尾盧左曩吽", "oṃ amogha vairocana hūṃ") == "oṃ amogha vairocana hūṃ"


def test_f02_context_budget_scaling_step0_and_pass3(
    tmp_path: pathlib.Path, capsys: pytest.CaptureFixture[str], monkeypatch: pytest.MonkeyPatch
) -> None:
    # 1. Step 0 digest cap on T4 (per_slot_ctx=4096 -> int((4096-1500)*0.65) = 1687) + explicit [Step0-WARN] on None parse
    captured_prompts: list[str] = []
    captured_max_toks: list[int] = []

    def _fake_call(**kwargs: Any) -> str:
        captured_prompts.append(kwargs["messages"][-1]["content"])
        captured_max_toks.append(kwargs["max_tokens"])
        return "not valid json at all"

    monkeypatch.setattr(run_mod, "call_chat_completion", _fake_call)
    t4_zh_cfg = run_mod.select_model_plan(15.0)["zh-modern"]
    assert t4_zh_cfg.per_slot_ctx == 4096
    long_rec = {
        "id": "T20n1153",
        "title": "大隨求陀羅尼經",
        "byline": "不空譯",
        "paragraphs": [["t", "若有善男子善女人受持讀誦此大隨求陀羅尼經者一切罪障悉皆消滅。" * 250]],
        "passthrough": {},
    }
    card = run_mod.ensure_scripture_context_card(
        long_rec, context_card_dir=tmp_path / "cards", api_base="http://127.0.0.1:1/v1", cfg=t4_zh_cfg
    )
    assert card is None
    assert len(captured_prompts) == 2
    assert len(captured_prompts[1]) < len(captured_prompts[0])  # attempt 2 shrunk by 0.70!
    assert len(captured_prompts[0]) < 2600  # digest <= 1687 + prompt wrapper
    assert captured_max_toks[0] == min(1100, max(600, 4096 // 4))
    out_log = capsys.readouterr().out
    assert "[Step0-WARN]" in out_log and "attempt 1/2" in out_log and "attempt 2/2" in out_log

    # 2. Pass 3 token-budget trimming: CJK-sphere (`ja`) keeps zh_modern & drops en_anchor; non-CJK (`bo`) keeps en_anchor & drops zh_modern; NEVER drops src_lzh
    src_lzh = "爾時世尊告金剛手菩薩言：若有善男子善女人受持讀誦此陀羅尼者，一切罪障悉皆消滅。" * 8
    huge_zh = "这个时候，世尊告诉金刚手菩萨说：如果有善男子、善女人受持读诵这部陀罗尼，一切罪业障碍都会彻底消除。" * 45
    huge_en = "At that time, the Blessed One addressed Bodhisattva Vajrapāṇi, saying that all karmic obscurations vanish. " * 70

    ja_msgs = run_mod.build_world_lang_messages(
        lang="ja",
        src_lzh=src_lzh,
        zh_modern=huge_zh,
        en_anchor=huge_en,
        kind="t",
        is_gatha=False,
        no_system_role=False,
        prev_context="上文语境" * 30,
        per_slot_ctx=4096,
    )
    ja_prompt = ja_msgs[-1]["content"]
    assert src_lzh in ja_prompt
    assert "[Reference Modern Chinese]:" in ja_prompt
    assert "[Reference Scholarly English]:" not in ja_prompt

    bo_msgs = run_mod.build_world_lang_messages(
        lang="bo",
        src_lzh=src_lzh,
        zh_modern=huge_zh,
        en_anchor=huge_en,
        kind="t",
        is_gatha=False,
        no_system_role=False,
        prev_context="上文语境" * 30,
        per_slot_ctx=4096,
    )
    bo_prompt = bo_msgs[-1]["content"]
    assert src_lzh in bo_prompt
    assert "[Reference Modern Chinese]:" not in bo_prompt
    assert "[Reference Scholarly English]:" in bo_prompt

    # 3. Tightened max_tok on is_meta / kind == 'h'
    meta_toks: list[int] = []

    def _capture_meta_call(**kwargs: Any) -> str:
        meta_toks.append(kwargs["max_tokens"])
        return "Heart Sūtra"

    monkeypatch.setattr(run_mod, "call_chat_completion", _capture_meta_call)
    ok_m, val_m, _ = run_mod.translate_single_unit_with_retry(
        api_base="http://127.0.0.1:1/v1",
        cfg=t4_zh_cfg,
        lang="en",
        src_lzh="般若波羅蜜多心經",
        kind="h",
        is_gatha=False,
        is_meta=True,
    )
    assert ok_m and val_m == "Heart Sūtra"
    assert meta_toks and meta_toks[0] <= 128

    # 4. LlamaServerManager.start emits kv_cache_type="q4_0" on T4 without duplicate flags
    t4_w = run_mod.select_model_plan(15.0)["world26"]
    assert t4_w.kv_cache_type == "q4_0"
    launched_cmds: list[list[str]] = []

    class _FakeProc:
        returncode = None

        def poll(self) -> None:
            return None

        def terminate(self) -> None:
            pass

        def wait(self, timeout: float = 15) -> None:
            pass

    class _FakeResp:
        status = 200

        def __enter__(self) -> "_FakeResp":
            return self

        def __exit__(self, *args: Any) -> None:
            pass

    monkeypatch.setattr(run_mod, "detect_gpu_vram_gb", lambda: 15.0)
    monkeypatch.setattr(run_mod, "detect_gpu_vram_used_mb", lambda: 12000.0)
    monkeypatch.setattr(
        run_mod.subprocess,
        "Popen",
        lambda cmd, **kw: (launched_cmds.append(list(cmd)) or _FakeProc()),
    )
    monkeypatch.setattr(run_mod.urllib.request, "urlopen", lambda *a, **kw: _FakeResp())
    mgr = run_mod.LlamaServerManager(pathlib.Path("/bin/llama-server"), [], 18080, tmp_path / "logs")
    mgr.start(t4_w, tmp_path / "model.gguf")
    mgr.stop()
    assert launched_cmds
    cmd = launched_cmds[0]
    assert cmd.count("--cache-type-k") == 1 and cmd[cmd.index("--cache-type-k") + 1] == "q4_0"
    assert cmd.count("--cache-type-v") == 1 and cmd[cmd.index("--cache-type-v") + 1] == "q4_0"


def test_f03_parallel_dedup_dharani_cache_and_unmarked_wiring(
    tmp_path: pathlib.Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    # 1. Cross-sutra content-hash dedup (ignoring `(一)` note differences) + legacy fallback + flush
    cache_path = tmp_path / "dharani_cache.json"
    legacy_text = "唵阿魯勒繼娑嚩賀"
    legacy_key = f"T20n9999:{run_mod.hashlib.sha256(legacy_text.encode('utf-8')).hexdigest()[:16]}"
    cache_path.write_text(json.dumps({legacy_key: "oṃ ārolik svāhā"}, ensure_ascii=False), encoding="utf-8")

    lock = threading.Lock()
    cache = run_mod.DharaniReconstructCache(cache_path, lock, flush_every=2)
    assert cache.get("T20n9999", legacy_text) == "oṃ ārolik svāhā"
    assert cache.cached_only_lookup("T20n8888", legacy_text) == "oṃ ārolik svāhā"  # aliased to content hash!

    call_cnt = 0

    def _fake_llm(**kwargs: Any) -> str:
        nonlocal call_cnt
        call_cnt += 1
        return "oṃ mani padme hūṃ svāhā"

    monkeypatch.setattr(run_mod, "call_chat_completion", _fake_llm)
    cfg = run_mod.select_model_plan(40.0)["zh-modern"]
    recon = run_mod._make_llm_dharani_reconstructor(
        api_base="http://127.0.0.1:1/v1", cfg=cfg, cache_path=cache_path, cache_lock=lock, cache=cache
    )
    r1 = recon("T18n0848", "唵(一) 麼抳(二) 鉢訥銘(三) 吽(四) 娑嚩訶")
    r2 = recon("T19n0999", "唵麼抳鉢訥銘吽娑嚩訶")
    assert r1 == "oṃ mani padme hūṃ svāhā" and r2 == r1
    assert call_cnt == 1  # Cross-sutra content-hash deduplicated to 1 LLM call!
    cache.flush(force=True)
    disk_data = json.loads(cache_path.read_text(encoding="utf-8"))
    assert any(k.startswith("sha256:") for k in disk_data)

    # 2. _make_unmarked_dharani_fn matches BOTH unmarked_phonetic_dharani AND raw_latin_dharani
    rec_unmarked = {
        "paragraphs": [
            ["t", "安爾(一) 曼爾(二) 摩禰(三) 摩摩禰(四) 旨隸(五) 遮梨第(六)"],
            ["t", "Namaḥ sarvatathāgatānāṃ oṃ vipulagarbhe svāhā"],
            ["t", "觀自在菩薩行深般若波羅蜜多時。"],
        ],
        "passthrough": {
            "0": "unmarked_phonetic_dharani",
            "1": "raw_latin_dharani",
        },
    }
    pred = run_mod._make_unmarked_dharani_fn(rec_unmarked)
    assert pred is not None
    assert pred(rec_unmarked["paragraphs"][0][1]) is True
    assert pred(rec_unmarked["paragraphs"][1][1]) is True
    assert pred(rec_unmarked["paragraphs"][2][1]) is False

    # 3. Pass 1 executes pending_zh BEFORE post-Pass-1 bulk dhāraṇī reconstruction
    event_order: list[str] = []
    unmatched_mantra = "怛儞也他迦羅迦羅枳利枳利矩嚕矩嚕薩嚩訶"
    input_rec = prep_mod.build_scripture_input_record(
        canon_id="T20n1999",
        tier="P1a",
        tier_band="P1a-1",
        priority_rank=1,
        selection_reasons=["test"],
        canon_data={
            "id": "T20n1999",
            "vol": "T20",
            "title": "測試陀羅尼經",
            "byline": "唐 不空譯",
            "paragraphs": [
                ["h", "測試陀羅尼經"],
                ["t", "爾時世尊告金剛手菩薩言：若有善男子受持此經，一切罪障悉皆消滅。"],
                ["d", unmatched_mantra],
            ],
        },
    )
    in_jsonl = tmp_path / "f03_in.jsonl.gz"
    with gzip.open(in_jsonl, "wt", encoding="utf-8") as fh:
        fh.write(json.dumps(input_rec, ensure_ascii=False) + "\n")

    def _order_llm(**kwargs: Any) -> str:
        txt = kwargs["messages"][-1]["content"]
        if "Reconstruct the standard Sanskrit IAST" in txt:
            event_order.append("dharani_llm")
            return "tadyathā kara kara kiri kiri kuru kuru svāhā"
        event_order.append("zh_modern")
        if '{"scriptureId"' in txt:
            return json.dumps(
                {
                    "title": "测试陀罗尼经",
                    "byline": "唐代 不空法师译",
                    "translations": {
                        "p0": "测试陀罗尼经",
                        "p1": "这个时候，世尊告诉金刚手菩萨说：如果有善男子受持这部经典，一切罪业障碍都会彻底消除。",
                    },
                },
                ensure_ascii=False,
            )
        return "这个时候，世尊告诉金刚手菩萨说：如果有善男子受持这部经典，一切罪业障碍都会彻底消除。"

    monkeypatch.setattr(run_mod, "call_chat_completion", _order_llm)
    out_dir = tmp_path / "f03_out"
    rc = run_mod.main(
        [
            "--input", str(in_jsonl),
            "--out-dir", str(out_dir),
            "--stages", "zh-modern",
            "--enable-dharani-phonetics",
            "--allow-llm-dharani-fallback",
            "--api-base", "http://127.0.0.1:1/v1",
            "--skip-server-launch",
            "--vram-gb-override", "40.0",
            "--workers", "2",
        ]
    )
    assert rc == 0
    assert "zh_modern" in event_order and "dharani_llm" in event_order
    assert event_order.index("zh_modern") < event_order.index("dharani_llm")
    doc_zh = json.load(gzip.open(out_dir / "zh-modern" / "T" / "T20n1999.json.gz", "rt", encoding="utf-8"))
    # Post-pass refresh attached the reconstructed dhāraṇī phonetics!
    assert "2" in doc_zh.get("dharaniPhonetics", {})
    assert doc_zh["dharaniPhonetics"]["2"]["source"] == "llm_reconstructed_provisional"


def test_f04_proportional_sentence_snapped_ref_slicing() -> None:
    # Uneven source sub-chunks: [0:700], [700:1400], [1400:1600] (last chunk is only 12.5%!)
    sentences = [f"Sentence {i:02d} teaches the profound Dharma of compassion and wisdom without exception." for i in range(24)]
    en_full = " ".join(sentences)
    s0 = run_mod._slice_ref_for_subchunk(en_full, 0, 3, start_char=0, end_char=700, full_para_chars=1600)
    s1 = run_mod._slice_ref_for_subchunk(en_full, 1, 3, start_char=700, end_char=1400, full_para_chars=1600)
    s2 = run_mod._slice_ref_for_subchunk(en_full, 2, 3, start_char=1400, end_char=1600, full_para_chars=1600)

    # Trailing slice must be proportional (~12-28% of full, NOT 33%+!) and snap cleanly to sentence boundaries
    assert len(s2) < len(s0) * 0.65
    assert s0.startswith("Sentence 00")
    assert s2.endswith("exception.")
    for sl in (s0, s1, s2):
        # Zero mid-word chops at start or end
        assert sl.startswith("Sentence ")
        assert sl.endswith(".")

    # Backward-compatible fallback when start_char/end_char are omitted
    fb = run_mod._slice_ref_for_subchunk(en_full, 1, 3)
    assert fb and fb.startswith("Sentence ") and fb.endswith(".")


def test_f05_dharani_index_silkroad_bigram_and_uniqueness() -> None:
    import dharani_phonetics as dp

    idx = _get_cached_dharani_index()
    # 1. shard-tier5-silkroad-pali indexed
    sr_entries = [e for lst in idx["by_title"].values() for e in lst if e["source"] == "shard-tier5-silkroad-pali"]
    assert len(sr_entries) >= 50
    # 2. Zero false Taishō numbers from InventoryNo.32143 or SHT 154
    assert "32143" not in idx["by_tnum"]
    assert all("ngmcp" not in e["id"].lower() and "sht" not in e["id"].lower() for e in idx["by_tnum"].get("154", []))
    # 3. T21n1252a, T12n0366 p[25], T20n1081 p[5]/p[7]/p[9], T19n1005A p[2] authoritative matches
    m_1252a = dp.match_dharani_sanskrit_iast(
        "T21n1252a",
        "怛儞也(二合)他室哩(二合)抳室哩(二合)抳(二) 薩嚩迦哩野娑馱𩕳悉𩕳悉𩕳𩕳𩕳𩕳𩕳阿落乞史茗曩捨野娑嚩(二合引)訶",
        idx,
    )
    assert m_1252a is not None and "alakṣm" in m_1252a["sanskritIast"].lower() and "svāhā" in m_1252a["sanskritIast"].lower()

    m_0366 = dp.match_dharani_sanskrit_iast(
        "T12n0366",
        "南無阿彌多婆夜哆他伽多夜哆地夜他阿彌利都婆毗阿彌利哆悉耽婆毗阿彌利哆毗迦蘭帝阿彌利哆毗迦蘭多伽彌膩伽伽那枳多迦利娑婆訶",
        idx,
    )
    assert m_0366 is not None and m_0366["source"] == "cross-sutra-bigram" and "amṛtodbhave" in m_0366["sanskritIast"].lower()

    m_1081_7 = dp.match_dharani_sanskrit_iast("T20n1081", "唵鉢蹋摩震多末尼篅囉吽", idx)
    m_1081_9 = dp.match_dharani_sanskrit_iast("T20n1081", "唵跋喇陀鉢亶謎吽", idx)
    assert m_1081_7 is not None and "cintāmaṇi" in m_1081_7["sanskritIast"].lower()
    assert m_1081_9 is not None and "varada padme" in m_1081_9["sanskritIast"].lower()

    m_1005a = dp.match_dharani_sanskrit_iast(
        "T19n1005A",
        "曩謨薩嚩怛他孽多南(一)唵尾補攞孽陛麼抳鉢囉陛怛他多儞達奢儞麼抳麼抳蘇鉢囉陛尾麼隸娑孽囉儼鼻隸吽吽入嚩攞入嚩攞沒馱尾盧枳帝麌呬夜地瑟恥多孽陛娑嚩訶",
        idx,
    )
    assert m_1005a is not None and "vipulagarbhe" in m_1005a["sanskritIast"].lower()

    # 4. 1-to-1 per-sutra uniqueness (T19n0976 p[22] must NOT steal surangama-dharani) vs identical repeats (T19n0936)
    p13_surangama = "南無薩怛他蘇伽多耶阿羅訶帝三藐三菩陀寫薩怛他佛陀俱胝瑟尼釤南無薩婆勃陀勃地薩跢鞞弊" * 18
    p22_distinct = "跢姪耶(二合)他(一)唵瑟覩嚧甕(二合)(二)斑陀斑陀(三)願擁護我一切怖畏皆悉消除莎訶"
    ph_0976 = dp.build_dharani_phonetics_for_doc("T19n0976", [["d", p13_surangama], ["d", p22_distinct]], "en", idx)
    assert ph_0976["1"]["matchedEntryId"] != "curated:surangama-dharani"
    if ph_0976["0"]["matchedEntryId"]:
        assert ph_0976["1"]["matchedEntryId"] != ph_0976["0"]["matchedEntryId"]

    aparimitayur_zh = "唵捺摩巴葛瓦帝阿巴囉密沓阿優哩阿納蘇必你實執沓牒左囉宰也怛塔葛達也阿囉訶帝三藥三不達也怛你也塔唵薩哩巴桑斯葛哩巴哩述沓達囉馬帝葛葛納桑馬烏巴葛帝薩巴瓦比述帝馬喝納也巴哩瓦哩娑喝"
    ph_0936 = dp.build_dharani_phonetics_for_doc("T19n0936", [["d", aparimitayur_zh], ["d", aparimitayur_zh]], "en", idx)
    assert ph_0936["0"]["matchedEntryId"] == ph_0936["1"]["matchedEntryId"] and ph_0936["0"]["matchedEntryId"] != ""

    # 5. Contract 2 allowlist + 28-language output check
    allowed_sources = {
        "curated", "shard-gretil", "shard-12db", "shard-tier4", "shard-tier5-sanskrit",
        "shard-tier5-eastasia", "shard-tier5-silkroad-pali", "shard-tier5-tibetan",
        "shard-cat5", "shard-cbeta-embedded", "cross-sutra-bigram",
        "llm_reconstructed_provisional", "unmatched_chinese_only",
    }
    for lang in run_mod.STATIC_DB_LANG_CODES:
        ph = dp.build_dharani_phonetics_for_doc("T19n1005A", [["d", "曩謨薩嚩怛他孽多南(一)唵尾補攞孽陛麼抳鉢囉陛怛他多儞達奢儞麼抳麼抳蘇鉢囉陛尾麼隸娑孽囉儼鼻隸吽吽入嚩攞入嚩攞沒馱尾盧枳帝麌呬夜地瑟恥多孽陛娑嚩訶"]], lang, idx)
        e0 = ph["0"]
        assert e0["paraIndex"] == 0
        assert e0["source"] in allowed_sources
        assert e0["ipa"] and e0["localScript"] and not run_mod.CJK_RE.search(e0["sanskritIast"])


def test_f06_all_11_transliterator_bug_regressions() -> None:
    import dharani_phonetics as dp

    # Bug 1: All 12 Latin languages — zero unmapped ḍ, ṭ, ṝ, ḷ, ḹ in phonetic brackets
    for lang in dp._LATIN_RULES:
        rendered = dp.transliterate_iast_for_lang("dṛḍha ṭhakkura ṝ ḷ ḹ", lang)
        approx = rendered.split("[", 1)[1].rstrip("]")
        assert not any(ch in approx for ch in "ḍṭṝḷḹṇṅśṣṃḥ"), f"{lang}: {rendered}"

    # Bug 2: Italian context-sensitive c/j/ś
    it = dp.transliterate_iast_for_lang("śrī jvāla jñāna cinta śiva cale", "it")
    for bad in ("scirii", "givaala", "gignaana", "cii", "scii"):
        assert bad not in it
    for good in ("ciale", "sciva", "cinta", "shrii", "jvaala"):
        assert good in it

    # Bug 3: Cyrillic (ru/uk/mn) iotated vowels
    for l in ("ru", "uk", "mn"):
        cyr = dp.transliterate_iast_for_lang("pravartaya jñāna bheṣajye", l)
        for bad in ("йа", "йе", "йу", "ньа"):
            assert bad not in cyr, f"{l}: {cyr}"
        assert "правартая" in cyr
    assert "джняна" in dp.transliterate_iast_for_lang("jñāna", "ru")
    assert "джняна" in dp.transliterate_iast_for_lang("jñāna", "uk")
    assert "жняна" in dp.transliterate_iast_for_lang("jñāna", "mn")

    # Bug 4: Burmese medials, tall ါ, subjoined virama & final asat
    my = dp.transliterate_iast_for_lang("svāhā jvāla pāragate mahāmudrā siddhi", "my")
    for good in ("သွာဟာ", "ဇွာလ", "ပါရဂတေ", "မဟာမုဒြာ", "သိဒ္ဓိ"):
        assert good in my
    for bad in ("ဝာ", "ပာ", "သ်ဝ", "ဇ်ဝ"):
        assert bad not in my

    # Bug 5: Sinhala rakaransaya / yansaya with ZWJ
    si = dp.transliterate_iast_for_lang("mahāmudrā pravartaya tadyathā", "si")
    assert "්\u200dර" in si and "්\u200dය" in si

    # Bug 6: Lao Pali/Sanskrit virama (U+0EBA)
    lo = dp.transliterate_iast_for_lang("padme pravartaya svāhā", "lo")
    assert "\u0eba" in lo

    # Bug 7: Korean vocalic ṛ, ñ, Pāṇinian anusvāra assimilation
    ko = dp.transliterate_iast_for_lang("dṛḍha ṛṣi jñāna trāṃ pārasaṃgate", "ko")
    for good in ("드리다", "리시", "즈냐나", "트람", "파라상가테"):
        assert good in ko

    # Bug 8: Japanese y-glides, sokuon geminates, visarga echo, h-coda
    ja = dp.transliterate_iast_for_lang("oṃ bheṣajye oṃ tāre tuttāre ture svāhā siddhi hrīḥ", "ja")
    for good in ("ベーシャジェー", "トゥッターレー", "シッディ", "フリーヒ"):
        assert good in ja
    for bad in ("ハリーハ", "ジイェー", "トゥトターレー", "シドディ"):
        assert bad not in ja

    # Bug 9: Arabic short Fatha retained & initial ṛṣi
    ar = dp.transliterate_iast_for_lang("padma pravartaya vairocana ṛṣi", "ar")
    assert "\u064e" in ar and "ريشِ" in ar

    # Bug 10: Tibetan word boundary preservation + sarva
    bo = dp.transliterate_iast_for_lang("oṃ rta sarva", "bo")
    assert "ཨོཾ་རྟ" in bo and "སརྭ" in bo and "ས་རྭ" not in bo

    # Bug 11: Modern Chinese nasal fusion + ki vs ke distinction (de -> 德, never 爹)
    zh = dp.transliterate_iast_for_lang("cunde kīrti kevala", "zh-modern")
    assert "准德" in zh and "准爹" not in zh and "出恩德" not in zh
    assert "基" in dp.iast_to_zh_approx("kīrti") and "给" in dp.iast_to_zh_approx("kevala")


def test_f07_glossary_v3_full_28_lang_purity_and_disambiguation() -> None:
    assert len(run_mod.BUDDHIST_GLOSSARY) >= 180
    assert "vi" not in run_mod.LATIN_SCRIPT_WORLD_LANGS

    english_bleed_phrases = ("Lord of the Devas", "Jeta's Grove", "Avīci hell", "Anāthapiṇḍada's Park")
    for lzh, zh_mod, en_term, trans in run_mod.BUDDHIST_GLOSSARY:
        assert "(" not in zh_mod and "（" not in zh_mod, f"Paren in zh-modern for {lzh}: {zh_mod}"
        assert not any(c in run_mod.TRADITIONAL_ONLY_CHARS for c in zh_mod), f"Trad char in zh-modern for {lzh}: {zh_mod}"
        for lang in run_mod.WORLD_26_LANG_CODES:
            val = trans[lang]
            assert val.strip(), f"Missing {lang} for {lzh}"
            assert "(" not in val and "（" not in val, f"Paren in {lang} for {lzh}: {val}"
            for pat in run_mod.ABRAHAMIC_PATTERNS.get(lang, []):
                assert not pat.search(val), f"Abrahamic hit in {lang} for {lzh}: {val}"
            f_re = run_mod.FOREIGN_SCRIPT_CONTAM_BY_LANG.get(lang)
            assert f_re is None or not f_re.search(val), f"Foreign script in {lang} for {lzh}: {val}"
            if lang == "bo":
                assert not run_mod.DEPRECATED_TIBETAN_NFC_RE.search(val)
            if lang == "ar":
                assert not run_mod.PERSIAN_IN_AR_RE.search(val)
            if lang not in ("ja", "ko"):
                assert not run_mod.CJK_RE.search(val), f"CJK leak in {lang} for {lzh}: {val}"
            if lang in run_mod.PURE_NON_LATIN_LANGS:
                assert not run_mod.LATIN_RE.search(val), f"Latin leak in {lang} for {lzh}: {val}"
            if lang in run_mod.LATIN_SCRIPT_WORLD_LANGS or lang == "vi":
                for phrase in english_bleed_phrases:
                    assert phrase not in val, f"English bleed {phrase!r} in {lang}: {val}"

    # 四重 disambiguation: bare 四重 removed; 四重曼荼羅 != pārājika; 四重罪/四重戒/四重禁 == pārājika
    assert "四重" not in run_mod._CURATED_GLOSSARY_KEYS
    en_mandala = dict(run_mod.match_glossary_terms("於四重曼荼羅中安置本尊", "en"))
    assert "四重曼荼羅" in en_mandala and "pārājika" not in en_mandala["四重曼荼羅"].lower()
    en_parajika = dict(run_mod.match_glossary_terms("犯四重罪四重戒四重禁者", "en"))
    assert "pārājika" in en_parajika["四重罪"].lower() and "pārājika" in en_parajika["四重戒"].lower()

    # Longest-match ordering & CBETA variants + Vietnamese Hán-Việt
    ananda_pairs = dict(run_mod.match_glossary_terms("尊者阿難陀白佛言，阿難復問", "zh-modern"))
    assert "阿難陀" in ananda_pairs and "阿難" in ananda_pairs
    ananda_only = dict(run_mod.match_glossary_terms("尊者阿難陀白佛言", "zh-modern"))
    assert "阿難陀" in ananda_only and "阿難" not in ananda_only

    vajra_pairs = dict(run_mod.match_glossary_terms("金剛薩埵與金剛手住金剛界", "vi"))
    assert vajra_pairs.get("金剛薩埵") == "Kim Cương Tát-đỏa" and "金剛" not in vajra_pairs
    vi_pairs = dict(run_mod.match_glossary_terms("毗盧遮那與準胝比丘入涅槃", "vi"))
    assert vi_pairs["比丘"] == "Tỳ-kheo" and vi_pairs["涅槃"] == "Niết-bàn" and vi_pairs["毗盧遮那"] == "Tỳ-lô-giá-na"


def test_f08_sampling_best_candidate_retry_gatha_and_editorial_notes(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # 1. Verify min_p=0.05, top_k=40, repeat_last_n=128 in HTTP payload
    sent_bodies: list[dict[str, Any]] = []

    class _FakeResp:
        def __enter__(self) -> "_FakeResp":
            return self

        def __exit__(self, *args: Any) -> None:
            pass

        def read(self) -> bytes:
            return json.dumps({"choices": [{"message": {"content": "OK"}}]}).encode("utf-8")

    def _fake_urlopen(req: Any, timeout: float = 0) -> _FakeResp:
        sent_bodies.append(json.loads(req.data.decode("utf-8")))
        return _FakeResp()

    monkeypatch.setattr(run_mod.urllib.request, "urlopen", _fake_urlopen)
    run_mod.call_chat_completion(
        api_base="http://127.0.0.1:1/v1",
        model_alias="m",
        messages=[{"role": "user", "content": "hi"}],
        thinking_mode="enable_thinking_false",
        temperature=0.1,
        top_p=0.85,
        repeat_penalty=1.05,
        max_tokens=128,
    )
    assert sent_bodies[0]["min_p"] == 0.05
    assert sent_bodies[0]["top_k"] == 40
    assert sent_bodies[0]["repeat_last_n"] == 128

    # 2. Best-candidate severity selection picks soft:en_missing_iast (sev 8) over soft:abrahamic_term (sev 40)
    src_en = "觀自在菩薩行深般若波羅蜜多時，照見五蘊皆空，若有眾生受持此陀羅尼，一切罪障悉皆消滅，成阿耨多羅三藐三菩提。"
    attempts = [
        # Attempt 0: Abrahamic distortion (sev 40) even though it has IAST
        "At that time Avalokiteśvara taught that every sinner's soul is cleansed of sin by this dhāraṇī and attains anuttara-samyak-saṃbodhi.",
        # Attempt 1: Missing IAST only (sev 8) — MUCH cleaner!
        "At that time Avalokitesvara taught that all karmic obscurations of sentient beings are extinguished by this dharani, attaining unsurpassed complete awakening.",
        # Attempt 2 & 3: worse Abrahamic
        "God forgives all sins of the soul through Avalokiteśvara's dhāraṇī.",
        "God forgives all sins of the soul through Avalokiteśvara's dhāraṇī.",
    ]
    idx_a = {"i": 0}

    def _retry_llm(**kwargs: Any) -> str:
        res = attempts[idx_a["i"]]
        idx_a["i"] += 1
        return res

    monkeypatch.setattr(run_mod, "call_chat_completion", _retry_llm)
    ok_r, picked, _ = run_mod.translate_single_unit_with_retry(
        api_base="http://127.0.0.1:1/v1",
        cfg=run_mod.select_model_plan(40.0)["en"],
        lang="en",
        src_lzh=src_en,
        kind="t",
        is_gatha=False,
        max_retries=4,
    )
    assert ok_r is True
    assert "sinner" not in picked and "God" not in picked and "karmic obscurations" in picked

    # 3. _run_zh_chunk routes isGatha=True directly to single-unit, validates batch title, and forwards _reason
    seen_calls: list[str] = []
    rec_zh = prep_mod.build_scripture_input_record(
        canon_id="T08n0251",
        tier="P1a",
        tier_band="P1a-1",
        priority_rank=1,
        selection_reasons=["test"],
        canon_data={
            "id": "T08n0251",
            "vol": "T08",
            "title": "般若波羅蜜多心經",
            "byline": "唐 玄奘譯",
            "paragraphs": [
                ["t", "爾時世尊告金剛手菩薩言：若有善男子受持此經，所有罪障悉皆消滅。"],
                ["t", "「我今說隨求，愍念諸有情。 此大陀羅尼，能摧難調者。 一切諸重罪，聞者悉消滅。 諸天常守護，所願皆成就。」"],
            ],
        },
    )

    def _chunk_llm(**kwargs: Any) -> str:
        u = kwargs["messages"][-1]["content"]
        seen_calls.append(u)
        if '{"scriptureId"' in u:
            # Verify gāthā p1 was NOT included in the JSON batch payload!
            assert '"p1"' not in u
            # Return defective title with editorial note + semi-classical prose p0
            return json.dumps(
                {
                    "title": "般若波罗蜜多心经（注：略称心经）",
                    "byline": "唐代 玄奘法师译",
                    "translations": {"p0": "尔时世尊告金刚手言：若有善男子受持此经，所有罪障悉皆消灭。"},
                },
                ensure_ascii=False,
            )
        if "诗偈" in u:
            return "我现在宣说大随求真言，\n慈悲怜悯一切有情众生。\n这部大陀罗尼能够摧伏难调者，\n诸天常来守护一切心愿成就。"
        if "般若波羅蜜多心經" in u:
            return "般若波罗蜜多心经"
        # Single-unit retry for p0 must receive forwarded corrective note!
        assert "修正要求：" in u
        return "这个时候，世尊告诉金刚手菩萨说：如果有善男子受持这部经典，他一切的罪业障碍都会彻底消除。"

    monkeypatch.setattr(run_mod, "call_chat_completion", _chunk_llm)
    ok_s, doc_s, err_s = run_mod.translate_scripture(
        record=rec_zh,
        lang="zh-modern",
        api_base="http://127.0.0.1:1/v1",
        cfg=run_mod.select_model_plan(40.0)["zh-modern"],
        max_workers=2,
    )
    assert ok_s and doc_s is not None, err_s
    assert doc_s["title"] == "般若波罗蜜多心经"
    assert "\n" in doc_s["paragraphs"][1][1]

    # 4. Editorial notes in titles/headings hard-rejected across languages
    for lg, bad_title in (
        ("zh-modern", "大随求陀罗尼经（注：唐代译本）"),
        ("en", "Heart Sūtra [Note: attributed to Xuanzang]"),
        ("my", "ပညာပါရမီသုတ် [မှတ်ချက်: ဘာသာပြန်]"),
        ("ta", "பிரக்ஞாபாரமிதா சூத்திரம் [குறிப்பு: மொழிபெயர்ப்பு]"),
    ):
        ok_t, reason_t = run_mod.fast_inline_qa_check("般若波羅蜜多心經", bad_title, lang=lg, kind="h", is_meta=True)
        assert ok_t is False and reason_t == "unsolicited_editorial_note_in_title"


def test_f09_mitra_prompt_alignment_markdown_and_extra_langs(tmp_path: pathlib.Path) -> None:
    # 1. Dharmamitra prompt alignment + Step 0 span-masking against BUDDHIST_GLOSSARY
    card = {
        "id": "T19n1002",
        "summaryZh": "毗卢遮那佛宣说大灌顶光真言。",
        "summaryEn": "Vairocana teaches the Great Consecration Light Mantra.",
        "speakers": [{"lzh": "三昧", "zh": "错误正定", "en": "wrong samadhi"}],
        "glossary": [{"lzh": "三昧耶", "zh": "错误三昧", "en": "samadhi"}, {"lzh": "秘密壇", "zh": "秘密坛", "en": "secret altar"}],
    }
    msgs_ja = run_mod.build_mitra_messages(
        target_lang="ja",
        src_text="毘盧遮那如來為授三昧耶及秘密壇",
        kind="t",
        is_gatha=False,
        context_card=card,
    )
    prompt_ja = msgs_ja[0]["content"]
    assert "Here is a section of reference translations." in prompt_ja
    assert "Means in Japanese:" in prompt_ja
    assert "Provide your translation in Japanese:" in prompt_ja
    assert "wrong samadhi" not in prompt_ja

    msgs_en = run_mod.build_mitra_messages(
        target_lang="en",
        src_text="毘盧遮那如來為授三昧耶及秘密壇",
        kind="t",
        is_gatha=False,
        context_card=card,
    )
    prompt_en = msgs_en[0]["content"]
    assert "三昧耶 Means in English: samaya" in prompt_en
    assert "三昧 Means in English:" not in prompt_en  # Blocked by curated 三昧耶 span mask!
    assert "秘密壇 Means in English: secret altar" in prompt_en

    # 2. Unbounded markdown (>180 chars) + _italic_ + __bold__ stripped while preserving snake_case
    long_em = "*" + ("Avalokiteśvara teaches the profound perfection of wisdom " * 5).strip() + "*"
    raw_md = f"Read __bold text__ and _italic text_ and {long_em} with snake_case_id kept."
    cleaned_md = run_mod.sanitize_model_output(raw_md, lang="en")
    assert "*" not in cleaned_md and "__" not in cleaned_md and "_italic text_" not in cleaned_md
    assert "bold text" in cleaned_md and "italic text" in cleaned_md and "snake_case_id" in cleaned_md

    # 3. End-to-end --mitra-extra-langs ja routes `ja` to Pass 2 Mitra without Pass 3 duplication!
    input_rec = prep_mod.build_scripture_input_record(
        canon_id="T08n0251",
        tier="P1a",
        tier_band="P1a-1",
        priority_rank=1,
        selection_reasons=["marquee"],
        canon_data={
            "id": "T08n0251",
            "vol": "T08",
            "title": "般若波羅蜜多心經",
            "byline": "唐 玄奘譯",
            "paragraphs": [
                ["h", "般若波羅蜜多心經"],
                ["t", "觀自在菩薩行深般若波羅蜜多時，照見五蘊皆空，度一切苦厄。"],
                ["d", "揭諦揭諦波羅揭諦波羅僧揭諦菩提薩婆訶"],
            ],
        },
    )
    in_jsonl = tmp_path / "mitra_extra.jsonl.gz"
    with gzip.open(in_jsonl, "wt", encoding="utf-8") as fh:
        fh.write(json.dumps(input_rec, ensure_ascii=False) + "\n")

    server = socketserver.ThreadingTCPServer(("127.0.0.1", 0), _MockOpenAIHandler)
    port = server.server_address[1]
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    out_dir = tmp_path / "out_mitra"
    try:
        rc = run_mod.main(
            [
                "--input", str(in_jsonl),
                "--out-dir", str(out_dir),
                "--stages", "en,world26",
                "--world-langs", "ja,mn",
                "--mitra-extra-langs", "ja",
                "--api-base", f"http://127.0.0.1:{port}/v1",
                "--skip-server-launch",
                "--vram-gb-override", "40.0",
                "--workers", "2",
            ]
        )
        assert rc == 0
    finally:
        server.shutdown()
        server.server_close()

    ja_doc = json.load(gzip.open(out_dir / "ja" / "T" / "T08n0251.json.gz", "rt", encoding="utf-8"))
    mn_doc = json.load(gzip.open(out_dir / "mn" / "T" / "T08n0251.json.gz", "rt", encoding="utf-8"))
    assert "Mitra" in ja_doc["model"]  # Translated on Pass 2 Mitra!
    assert "gemma-4" in mn_doc["model"]  # Translated on Pass 3 Gemma-4!
    # Verify progress log recorded `ja` ONLY under mitra-extra, never duplicated under world26
    events = [json.loads(line) for line in (tmp_path / "translations-progress.jsonl").read_text("utf-8").splitlines()]
    ja_stages = [e["stage"] for e in events if e.get("lang") == "ja"]
    assert ja_stages == ["mitra-extra"]


def test_f10_step0_context_card_precedence_filtering_and_nonlatin_safety() -> None:
    card = {
        "id": "T19n1002",
        "summaryZh": "毗卢遮那佛在道场宣说大灌顶光真言。",
        "summaryEn": "Vairocana teaches the Great Consecration Light Mantra in the assembly.",
        "tone": "庄严密教大乘经体",
        "speakers": [
            {"lzh": "三昧耶", "zh": "错误正定", "en": "wrong samadhi", "role": "误"},
            {"lzh": "三昧", "zh": "正定", "en": "samādhi", "role": "误"},
            {"lzh": "無關人物", "zh": "无关人物", "en": "IrrelevantFigure", "role": "他处"},
            {"lzh": "妙音天女", "zh": "妙音天女", "en": "Sarasvatī", "role": "护法"},
        ],
        "glossary": [
            {"lzh": "灌頂", "zh": "错误受洗", "en": "anointing", "role": ""},
            {"lzh": "千輻輪相", "zh": "千辐轮相", "en": "thousand-spoked wheel mark"},
        ],
    }
    src = "毘盧遮那如來授三昧耶，妙音天女守護千輻輪相。"
    # 1. Conflicting curated terms & irrelevant terms pruned; relevant non-curated terms kept
    zh_pref = run_mod.format_context_card_prefix(card, "zh-modern", source_text=src)
    assert "错误正定" not in zh_pref and "無關人物" not in zh_pref and "错误受洗" not in zh_pref
    assert "妙音天女→妙音天女" in zh_pref and "千輻輪相→千辐轮相" in zh_pref

    # 2. Pure non-Latin scripts (all 13) + Vietnamese receive ZERO raw English summaryEn bleed
    for lg in sorted(run_mod.PURE_NON_LATIN_LANGS | {"vi"}):
        assert run_mod.format_context_card_prefix(card, lg, source_text=src) == "", f"Bleed in {lg}"

    # 3. Japanese & Korean receive summaryZh ONLY (zero English summaryEn)
    for lg in ("ja", "ko"):
        pref = run_mod.format_context_card_prefix(card, lg, source_text=src)
        assert "毗卢遮那佛" in pref and "Vairocana teaches" not in pref

    # 4. European langs receive pure IAST speaker only (zero multi-word English glossary definitions)
    fr_pref = run_mod.format_context_card_prefix(card, "fr", source_text=src)
    assert "Sarasvatī" in fr_pref and "thousand-spoked wheel mark" not in fr_pref


def test_f11_zh_modern_purity_quote_norm_and_contract_2b_qa_parity() -> None:
    # 1. Traditional-only table integrity & zero FP on clean Simplified Buddhist words
    assert len(run_mod.TRADITIONAL_ONLY_CHARS) >= 1000
    assert len(run_mod._TRAD_ONLY_SRC) == len(run_mod._TRAD_ONLY_DST)
    assert set(run_mod._TRAD_ONLY_SRC).isdisjoint(set(run_mod._TRAD_ONLY_DST))
    clean_simp = "乾闼婆、哪吒、覆盖、著作、慰藉、神祇、涅槃、束脩、智慧、清净、成就、大悲、菩萨、如来、众生。"
    assert not any(c in run_mod.TRADITIONAL_ONLY_CHARS for c in clean_simp)

    # 2. Expanded ZH_SEMICLASSICAL_MARKER_RE (>=2 markers on >=45-char para)
    src_45 = "佛告阿難言：若復有善男子善女人受持讀誦此大陀羅尼經典，當知是人所獲功德無量無邊，諸佛皆悉護念。"
    assert len(src_45) >= 45
    bad_semi = "佛告诉阿难：若复有善男子受持这部大陀罗尼经典，当知此人所获得的功德无量无边，诸佛都会欢喜护念。"
    ok_sc, reason_sc = run_mod.fast_inline_qa_check(src_45, bad_semi, lang="zh-modern", kind="t", strict_soft=True)
    assert ok_sc is False and reason_sc.startswith("soft:zh_semiclassical_residue")

    # 3. T2S-folded verbatim classical echo rejected, pure Buddha homage litany exempted
    src_echo = "佛說大陀羅尼經功德無量無邊不可思議一切眾生聽聞悉得解脫離苦得樂永無諸難皆成正覺。"
    tr_echo = "佛说大陀罗尼经功德无量无边不可思议一切众生听闻悉得解脱离苦得乐永无诸难皆成正觉。"
    assert len(src_echo) >= 40
    ok_echo, r_echo = run_mod.fast_inline_qa_check(src_echo, tr_echo, lang="zh-modern", kind="t", strict_soft=False)
    assert ok_echo is False and r_echo == "verbatim_classical_echo"

    litany_src = "南無寶勝如來、南無妙色身如來、南無廣博身如來、南無離怖畏如來、南無多寶如來、南無阿彌陀如來。"
    litany_tr = "南无宝胜如来、南无妙色身如来、南无广博身如来、南无离怖畏如来、南无多宝如来、南无阿弥陀如来。"
    ok_lit, _ = run_mod.fast_inline_qa_check(litany_src, litany_tr, lang="zh-modern", kind="t", strict_soft=False)
    assert ok_lit is True

    # 4. Simplified Chinese double-quote normalization
    assert run_mod._normalize_zh_modern_quotes("佛说：'世尊！'") == "佛说：“世尊！”"
    assert run_mod._normalize_zh_modern_quotes("佛说：「这就是『空性』。」") == "佛说：“这就是‘空性’。”"
    assert run_mod._normalize_zh_modern_quotes("佛说：“这就是‘空性’。”") == "佛说：“这就是‘空性’。”"
    assert run_mod._normalize_zh_modern_quotes("Buddha's Dharma") == "Buddha's Dharma"

    # 5. O(N) detect_repetition_loop covering periods 1..200 with zero FP on 3x homage
    assert run_mod.detect_repetition_loop("a" * 30) is not None
    assert run_mod.detect_repetition_loop("abc" * 50) is not None
    assert run_mod.detect_repetition_loop("བོད་" * 50) is not None
    assert run_mod.detect_repetition_loop("の、" * 20) is not None
    clause60 = "The bodhisattva proclaims the profound dhāraṇī for beings. "
    assert len(clause60) >= 55 and run_mod.detect_repetition_loop(clause60 * 4) is not None
    clause150 = clause60 * 2 + "All karmic obscurations vanish in an instant. "
    assert 150 <= len(clause150) <= 200 and run_mod.detect_repetition_loop(clause150 * 4) is not None
    assert run_mod.detect_repetition_loop("南无宝胜如来，南无宝胜如来，南无宝胜如来。") is None

    # 6. Devanagari word-bounded NE/HI drift (zero FP of `र` inside `धर्म`/`और`/`द्वारा`)
    hindi_text = "इस धर्म और करुणा के द्वारा सभी प्राणी सुखी होते हैं और बोधि प्राप्त करते हैं। यह उपदेश बहुत कल्याणकारी है और सबके लिए है।"
    assert not run_mod.NE_STOPWORDS_RE.search(hindi_text)
    ok_ne, r_ne = run_mod.fast_inline_qa_check("若有眾生受持此經功德無量。", hindi_text, lang="ne", kind="t", strict_soft=True)
    assert ok_ne is False and r_ne == "soft:ne_hindi_drift"

    nepali_text = "यदि कसैले यस धर्मको अभ्यास गर्दछ भने उसको जीवनमा शान्ति र करुणा उत्पन्न हुन्छ। सबै प्राणीहरू सुखी हुन्छन् र मुक्ति प्राप्त गर्दछ।"
    ok_hi, r_hi = run_mod.fast_inline_qa_check("若有眾生受持此經功德無量。", nepali_text, lang="hi", kind="t", strict_soft=True)
    assert ok_hi is False and r_hi == "soft:hi_nepali_drift"

    # 7. Deprecated Tibetan NFC, U+FFFD, PUA, CBETA gaiji, CJK punct in non-CJK, uk/ar Abrahamic, short gāthā, inline-note parity
    assert run_mod.sanitize_model_output("བྷ་ག་ཝཱན་བྷ", lang="bo") == "བྷ་ག་ཝཱན་བྷ"
    assert run_mod.fast_inline_qa_check("世尊", "བྷ་ག་ཝཱན", lang="bo", kind="t") == (False, "deprecated_tibetan_nfc")
    assert run_mod.fast_inline_qa_check("世尊", "Blessed \ufffd One", lang="en", kind="t") == (False, "encoding_artifact")
    assert run_mod.fast_inline_qa_check("世尊", "Blessed \ue001 One", lang="en", kind="t") == (False, "encoding_artifact")
    assert run_mod.fast_inline_qa_check("世尊", "Text [薩-產+(辛/工)] here", lang="en", kind="t")[0] is False
    assert not run_mod.CBETA_GAIJI_RE.search("No. 251 [Nos. 250, 252-255]")
    assert run_mod.fast_inline_qa_check("世尊", "The Buddha said。", lang="en", kind="t") == (False, "cjk_punct_in_non_cjk")
    assert run_mod.fast_inline_qa_check("灌頂", "Велике Помазання Будди Вайрочани", lang="uk", kind="t", strict_soft=True)[1].startswith("soft:abrahamic_term")
    assert run_mod.fast_inline_qa_check("灌頂", "التكريس العظيم للنور البوذي", lang="ar", kind="t", strict_soft=True)[1].startswith("soft:abrahamic_term")
    assert run_mod.fast_inline_qa_check("世尊", "البوذا پريتا", lang="ar", kind="t", strict_soft=True) == (False, "persian_letter_in_arabic")
    assert run_mod.fast_inline_qa_check("世尊", "البوذا پريتا", lang="ar", kind="t", strict_soft=False) == (False, "persian_letter_in_arabic")
    assert run_mod.fast_inline_qa_check("我今說隨求，愍念諸有情。此大陀羅尼，能摧難調者。", "Now I proclaim the Mahāpratisarā dhāraṇī for all beings.", lang="en", kind="t", is_gatha=True, strict_soft=True) == (False, "soft:flattened_gatha")
    src_two_notes = "佛言（原注：此處另有古本詳述因緣十二字）又云（原注：第二條古本異文詳述十二字）"
    assert run_mod.fast_inline_qa_check(src_two_notes, "The Buddha spoke (Note: ancient variant) and spoke again.", lang="en", kind="t", strict_soft=True)[1].startswith("soft:dropped_inline_note")

    # 8. False-positive safety on authentic Buddhist vocabulary
    for lg, clean_txt in (
        ("hi", "भगवान् अवलोकितेश्वर ने करुणा का उपदेश दिया है और सभी सत्त्व सुखी हैं।"),
        ("mn", "Бурхан багш хамаг амьтны тусын тулд энэхүү тарнийг номлосон болой."),
        ("th", "พระเจ้าจักรพรรดิทรงเคารพพระตถาคตและพระโพธิสัตว์ทั้งหลาย"),
        ("bo", "དཀོན་མཆོག་གསུམ་ལ་སྐྱབས་སུ་མཆིའོ།"),
        ("vi", "Mọi tội chướng và nghiệp chướng đều được tiêu trừ hoàn toàn."),
        ("id", "Segala karma buruk dan dosa terdahulu lenyap oleh dharani ini."),
        ("en", "All deva-gods and celestial beings rejoiced at the Tathāgata's teaching."),
    ):
        for pat in run_mod.ABRAHAMIC_PATTERNS.get(lg, []):
            assert not pat.search(clean_txt), f"False positive in {lg} on {clean_txt!r}"


def test_f12_checkpoint_resume_hard_fail_first_and_safe_markdown_cleaner(
    tmp_path: pathlib.Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    # 1. Intra-sutra checkpoint crash/resume in out_dir.parent / ".partial" + stale srcSha ignored + cleanup
    rec = prep_mod.build_scripture_input_record(
        canon_id="T08n0251",
        tier="P1a",
        tier_band="P1a-1",
        priority_rank=1,
        selection_reasons=["test"],
        canon_data={
            "id": "T08n0251",
            "vol": "T08",
            "title": "般若波羅蜜多心經",
            "byline": "唐 玄奘譯",
            "paragraphs": [
                ["h", "般若波羅蜜多心經"],
                ["t", "觀自在菩薩行深般若波羅蜜多時，照見五蘊皆空。"],
                ["t", "舍利子，色不異空，空不異色，色即是空，空即是色。"],
                ["d", "揭諦揭諦波羅揭諦"],
            ],
        },
    )
    out_dir = tmp_path / "translations"
    ckpt_dir = tmp_path / ".partial"
    ckpt_file = ckpt_dir / "en" / "T08n0251.jsonl"
    ckpt_file.parent.mkdir(parents=True, exist_ok=True)
    # Seed valid checkpoint for p1, stale srcSha for p2, and truncated trailing JSON line
    p1_sha = run_mod._unit_src_sha(rec["paragraphs"][1][1])
    ckpt_file.write_text(
        json.dumps({"type": "unit", "key": "p1", "text": "CACHED_P1 Avalokiteśvara perceived emptiness.", "srcSha": p1_sha}) + "\n"
        + json.dumps({"type": "unit", "key": "p2", "text": "STALE_P2", "srcSha": "0000000000000000"}) + "\n"
        + '{"type":"unit","key":"truncated',
        encoding="utf-8",
    )

    called_srcs: list[str] = []

    def _ckpt_llm(**kwargs: Any) -> str:
        u = kwargs["messages"][-1]["content"]
        called_srcs.append(u)
        if "唐 玄奘譯" in u:
            return "Translated by Xuanzang of the Tang dynasty"
        if "舍利子" in u:
            return "Śāriputra, form is not different from emptiness, and emptiness is not different from form."
        return "Heart of the Perfection of Transcendent Wisdom Sūtra"

    monkeypatch.setattr(run_mod, "call_chat_completion", _ckpt_llm)
    ok_c, doc_c, err_c = run_mod.translate_scripture(
        record=rec,
        lang="en",
        api_base="http://127.0.0.1:1/v1",
        cfg=run_mod.select_model_plan(40.0)["en"],
        max_workers=1,
        checkpoint_dir=ckpt_dir,
        checkpoint_every=1,
        cleanup_checkpoint=True,
    )
    assert ok_c and doc_c is not None, err_c
    assert doc_c["paragraphs"][1][1] == "CACHED_P1 Avalokiteśvara perceived emptiness."
    assert "STALE_P2" not in doc_c["paragraphs"][2][1]
    assert not any("Here is a piece of text to translate: 觀自在菩薩" in s for s in called_srcs)  # p1 was NOT re-translated!
    assert any("Here is a piece of text to translate: 舍利子" in s for s in called_srcs)  # stale p2 WAS re-translated!
    assert not ckpt_file.exists()  # Cleaned up after completion!
    assert not out_dir.exists() or list(out_dir.rglob("*.jsonl")) == []

    # 2. Hard-fail-first queue priority: [hard_fail (0), missing (1), soft_warn (2)]
    p_hard = tmp_path / "hard.json.gz"
    p_soft = tmp_path / "soft.json.gz"
    p_missing = tmp_path / "missing.json.gz"
    run_mod._write_gzip_json_atomic(p_hard, {**doc_c, "qaScore": 45.0})
    run_mod._write_gzip_json_atomic(p_soft, {**doc_c, "qaScore": 96.0})
    assert run_mod._classify_existing_output_priority(p_hard, "T08n0251", "en", 4, record=rec, retranslate_defects=True, min_qa_score=99.0) == 0
    assert run_mod._classify_existing_output_priority(p_missing, "T08n0251", "en", 4, record=rec, retranslate_defects=True, min_qa_score=99.0) == 1
    assert run_mod._classify_existing_output_priority(p_soft, "T08n0251", "en", 4, record=rec, retranslate_defects=True, min_qa_score=99.0) == 2

    # 3. Fail-closed --strip-safe-markdown-first: cleans markdown-only file to qaScore=100, NEVER touches Abrahamic file
    clean_dir = tmp_path / "md_out"
    rec_a = rec
    rec_b = {**rec, "id": "T08n0252"}
    md_only_doc = {
        "id": "T08n0251",
        "lang": "en",
        "title": "*Heart* of the Perfection of Transcendent Wisdom Sūtra",
        "byline": "Translated by Xuanzang",
        "model": "Mitra-Translate-Qwen3.5-9.0B-Q8_0",
        "standard": "academic-v1",
        "generatedAt": "2026-12-01T00:00:00Z",
        "qaScore": 96.0,
        "paragraphs": [
            ["h", "**Heart** of the Perfection of Transcendent Wisdom Sūtra"],
            ["t", "When the bodhisattva *Avalokiteśvara* practiced the profound prajñāpāramitā, he perceived that the five aggregates are empty of inherent nature."],
            ["t", "Śāriputra, form is not different from emptiness, emptiness is not different from form; form itself is emptiness and emptiness itself is form."],
            ["d", "揭諦揭諦波羅揭諦"],
        ],
    }
    abrahamic_md_doc = {
        **md_only_doc,
        "id": "T08n0252",
        "paragraphs": [
            ["h", "**Heart** Sūtra"],
            ["t", "When *Avalokiteśvara* prayed to God for every sinner's soul, all five aggregates appeared empty."],
            ["t", "Śāriputra, form is not different from emptiness, emptiness is not different from form; form itself is emptiness and emptiness itself is form."],
            ["d", "揭諦揭諦波羅揭諦"],
        ],
    }
    pa = clean_dir / "en" / "T" / "T08n0251.json.gz"
    pb = clean_dir / "en" / "T" / "T08n0252.json.gz"
    run_mod._write_gzip_json_atomic(pa, md_only_doc)
    run_mod._write_gzip_json_atomic(pb, abrahamic_md_doc)

    cleaned_n = run_mod.strip_safe_markdown_on_clean_files(clean_dir, [rec_a, rec_b], langs=["en"], min_qa_score=99.0)
    assert cleaned_n == 1
    after_a = json.load(gzip.open(pa, "rt", encoding="utf-8"))
    after_b = json.load(gzip.open(pb, "rt", encoding="utf-8"))
    assert "*" not in after_a["title"] and "*" not in after_a["paragraphs"][1][1]
    assert after_a["qaScore"] == 100.0
    assert after_a["paragraphs"][3] == ["d", "揭諦揭諦波羅揭諦"]
    assert "*" in after_b["title"] and after_b["qaScore"] == 96.0  # Untouched (fail-closed)!


def test_f13_prepare_translation_corpus_post_ce767a3_tiering_and_determinism(tmp_path: pathlib.Path) -> None:
    curated = prep_mod.load_baseline_curated_corpus(REPO_ROOT)
    assert len(curated) == 28
    assert all(e.get("primaryCbetaId") and isinstance(e.get("citedCbetaIds"), list) for e in curated)

    refs = prep_mod.load_corpus_manifest_cbeta_refs(REPO_ROOT)
    assert len(refs["gretil"]) >= 25
    assert len(refs["tier4_siddham"]) >= 100
    assert len(refs["global12db"]) >= 30

    # Synthetic CBETA canon covering all 4 tiers (P1a, P1b-1, P2a, P2b-dharani, P2b-canon-dharani) + split alias T21n1252a/b
    canon_dir = tmp_path / "canon"
    catalog = [
        {"id": "T08n0251", "vol": "T08", "chars": 300, "dharani": 1},
        {"id": "T21n1252a", "vol": "T21", "chars": 500, "dharani": 1},
        {"id": "T21n1252b", "vol": "T21", "chars": 600, "dharani": 1},
        {"id": "T20n1077", "vol": "T20", "chars": 800, "dharani": 1},
        {"id": "T19n1005A", "vol": "T19", "chars": 900, "dharani": 1},
        {"id": "T20n1092", "vol": "T20", "chars": 160000, "dharani": 1},
        {"id": "T18n0850", "vol": "T18", "chars": 700, "dharani": 1},
        {"id": "X01n0001", "vol": "X01", "chars": 400, "dharani": 2},
    ]
    canon_dir.mkdir(parents=True, exist_ok=True)
    with gzip.open(canon_dir / "catalog.json.gz", "wt", encoding="utf-8") as fh:
        json.dump(catalog, fh)

    for entry in catalog:
        cid = entry["id"]
        col = prep_mod.extract_cbeta_collection(cid)
        fp = canon_dir / "cbeta" / col / f"{cid}.json.gz"
        fp.parent.mkdir(parents=True, exist_ok=True)
        with gzip.open(fp, "wt", encoding="utf-8") as fh:
            json.dump(
                {
                    "id": cid,
                    "vol": entry["vol"],
                    "title": f"測試經{cid}",
                    "byline": "唐 不空譯",
                    "paragraphs": [
                        ["h", f"測試經{cid}"],
                        ["t", "爾時世尊告金剛手菩薩言：若有善男子受持讀誦此經，一切罪障悉皆消滅。"],
                        ["d", "唵嚩日囉達摩娑嚩賀"],
                    ],
                },
                fh,
                ensure_ascii=False,
            )

    out1 = tmp_path / "out1"
    out2 = tmp_path / "out2"
    m1 = prep_mod.prepare_translation_corpus(REPO_ROOT, canon_dir, out1)
    m2 = prep_mod.prepare_translation_corpus(REPO_ROOT, canon_dir, out2)

    # Strict determinism across repeated runs
    assert m1["totalScriptures"] == len(catalog)
    assert m1["outputSha256"] == m2["outputSha256"]
    assert m1["tierSummary"] == m2["tierSummary"]

    recs = run_mod.load_input_records(out1 / "translations-input-v1.jsonl.gz")
    by_id = {r["id"]: r for r in recs}
    assert len(by_id) == len(catalog)
    assert by_id["T08n0251"]["tier"] == "P1a"
    assert by_id["T21n1252a"]["tier"] == "P1a"
    assert by_id["T21n1252b"]["tier"] == "P1b"
    assert by_id["T19n1005A"]["tier"] in ("P1a", "P1b")
    assert by_id["T20n1092"]["tier"] == "P2a"
    assert by_id["T18n0850"]["tier"] == "P2b"
    assert by_id["X01n0001"]["tierBand"] == "P2b-canon-dharani"
    for r in recs:
        prep_mod.verify_scripture_record_invariants(r)


def test_f14_all_gpu_tiers_model_routing() -> None:
    expected = [
        (15.0, "Qwen3-14B-UD-Q5_K_XL", "gemma-4-26B-A4B-it-UD-IQ4_XS", "q4_0", 4096, "Qwen3-14B-UD-Q5_K_XL"),
        (24.0, "GLM-4.7-Flash-UD-Q4_K_XL", "gemma-4-26B-A4B-it-UD-Q4_K_XL", "q8_0", 6144, "Qwen3.5-27B-UD-Q4_K_XL"),
        (40.0, "Qwen3.5-35B-A3B-UD-Q4_K_XL", "gemma-4-31B-it-UD-Q6_K_XL", "q8_0", 6144, "Qwen3.5-35B-A3B-UD-Q4_K_XL"),
        (80.0, "GLM-4.5-Air-UD-Q4_K_XL", "gemma-4-31B-it-Q8_0", "q8_0", 6144, "Qwen3.5-122B-A10B-UD-Q4_K_XL"),
        (96.0, "GLM-4.5-Air-UD-Q4_K_XL", "gemma-4-31B-it-Q8_0", "q8_0", 6144, "Qwen3.5-122B-A10B-UD-Q4_K_XL"),
    ]
    for vram, exp_zh, exp_w, exp_kv, exp_ctx, exp_fb in expected:
        p = run_mod.select_model_plan(vram)
        assert p["zh-modern"].model_label == exp_zh
        assert p["en"].model_label == "Mitra-Translate-Qwen3.5-9.0B-Q8_0"
        assert p["world26"].model_label == exp_w
        assert p["world26"].kv_cache_type == exp_kv
        assert p["world26"].per_slot_ctx == exp_ctx
        assert p["world26"].thinking_mode == "enable_thinking_false"
        assert "Hy-MT3" not in p["world26"].model_label  # Hy-MT3-Q4_K_M is NEVER default!

        p_fb = run_mod.select_model_plan(vram, world_fallback="qwen35")
        assert p_fb["world26"].model_label == exp_fb

    assert run_mod.select_model_plan(96.0)["world26"].slots == 24
    assert run_mod.select_model_plan(80.0)["world26"].slots == 16
    assert run_mod.select_model_plan(96.0, hy_mt3_quant="q8_0")["world26"].model_label == "Hy-MT3-30B-A3B-Q8_0"
    assert run_mod.select_model_plan(40.0, hy_mt3_quant="q4_k_m")["world26"].model_label == "Hy-MT3-30B-A3B-Q4_K_M"


# ==============================================================================
# 7. M1 Iteration 2 Regression Tests (Challenger 1 D1–D10 & Challenger 2 C2-D1–D3)
# ==============================================================================


def test_r3_i2_d1_gemma4_unclosed_thought_whitespace_channel_and_llama3_header() -> None:
    # Unclosed <|turn>model\nthought\n... stripped to empty and hard-rejected unsanitized
    unclosed_turn = "<|turn>model\nthought\nInfinite reasoning without channel close..."
    assert run_mod.sanitize_model_output(unclosed_turn, lang="en") == ""
    assert run_mod.fast_inline_qa_check("如是我聞。", unclosed_turn, lang="en", kind="t") == (False, "special_token_leak")

    # Bare unclosed line-1 `thought\n...` stripped & hard-rejected inline + parity with M2 offline QA
    bare_unclosed = "thought\nWait, the user wants me to translate this Buddhist passage carefully."
    assert run_mod.sanitize_model_output(bare_unclosed, lang="en") == ""
    assert run_mod.fast_inline_qa_check(
        "爾時世尊告諸菩薩摩訶薩言。", bare_unclosed, lang="en", kind="t", strict_soft=True
    ) == (False, "special_token_leak")
    assert qa_mod.has_think_or_special_token(bare_unclosed) is True

    # Whitespace between <|channel> and thought (closed & unclosed)
    assert (
        run_mod.sanitize_model_output("<|channel> thought\nReasoning...\n<channel|>Real translation", lang="en")
        == "Real translation"
    )
    assert run_mod.sanitize_model_output("<|channel> thought\nUnclosed reasoning...", lang="en") == ""

    # Llama-3 header block stripped cleanly without leaving bare "assistant"
    assert (
        run_mod.sanitize_model_output("<|start_header_id|>assistant<|end_header_id|>\nReal translation", lang="en")
        == "Real translation"
    )

    # Zero false positive on benign multi-word line-1 "Thought ..." prose
    benign = "Thought is impermanent.\nTherefore cultivate mindfulness."
    assert run_mod.sanitize_model_output(benign, lang="en") == benign
    assert run_mod.fast_inline_qa_check("念念無常，故當修念。", benign, lang="en", kind="t", strict_soft=True) == (True, "")


def test_r3_i2_d2_d3_d4_context_budget_digest_iast_and_kv_flags(
    tmp_path: pathlib.Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    # D2: build_whole_sutra_digest strictly respects max_chars on giant 70k-char sutras
    giant_rec = {
        "id": "T99n9999",
        "paragraphs": [["t", "若有善男子善女人受持讀誦此大陀羅尼經者一切罪障悉皆消滅。" * 2340]],
        "passthrough": {},
    }
    for mc in (50, 100, 1000, 1500, 1687, 9000):
        digest = run_mod.build_whole_sutra_digest(giant_rec, max_chars=mc)
        assert len(digest) <= mc, f"Digest overflowed {mc}: got {len(digest)}"
        if mc >= 1000:
            assert "[...全经中段均衡节选...]" in digest and "[...全经流通分结尾...]" in digest

    # D3: build_world_lang_messages Step 4 strictly honors max_in_tok even on IAST-heavy en_anchor
    src_lzh = "爾時世尊告諸菩薩摩訶薩言：若有善男子善女人受持讀誦此大陀羅尼經者一切罪障悉皆消滅。" * 15
    iast_en = (
        "Āryāvalokiteśvara Mahāsattva proclaimed the Mahāpratisarā-dhāraṇī — "
        "śūnyatā, prajñāpāramitā, anuttara-samyak-saṃbodhi, Tathāgata. " * 25
    )
    msgs = run_mod.build_world_lang_messages(
        lang="bo",
        src_lzh=src_lzh,
        zh_modern="这个时候世尊告诉诸位菩萨摩诃萨说一切罪障消除。" * 50,
        en_anchor=iast_en,
        kind="t",
        is_gatha=False,
        no_system_role=False,
        prev_context="prev " * 80,
        per_slot_ctx=4096,
    )
    sys_tok = run_mod._estimate_prompt_tokens(msgs[0]["content"]) + 16
    tot_tok = sys_tok + run_mod._estimate_prompt_tokens(msgs[1]["content"])
    max_in_tok = int(4096 * 0.45)
    assert src_lzh in msgs[1]["content"]  # NEVER truncates [Original Classical Chinese]
    assert tot_tok <= max_in_tok, f"Step 4 overflowed max_in_tok={max_in_tok}: got {tot_tok}"

    # Tight budget where base barely fits (avail_tok <= 24) -> drops ref cleanly while staying <= max_in_tok
    tight_lzh = "爾時世尊告金剛手菩薩言：若有善男子善女人受持讀誦此經一切罪障消滅。" * 27
    tight_msgs = run_mod.build_world_lang_messages(
        lang="bo",
        src_lzh=tight_lzh,
        zh_modern="",
        en_anchor=iast_en,
        kind="t",
        is_gatha=False,
        no_system_role=False,
        per_slot_ctx=4096,
    )
    assert tight_lzh in tight_msgs[1]["content"]
    assert "[Reference Scholarly English]:" not in tight_msgs[1]["content"]
    tight_tok = run_mod._estimate_prompt_tokens(tight_msgs[0]["content"]) + 16 + run_mod._estimate_prompt_tokens(tight_msgs[1]["content"])
    assert tight_tok <= max_in_tok

    # Extreme budget where base itself > max_in_tok -> drops ref cleanly and NEVER truncates [Original Classical Chinese]
    extreme_lzh = "爾時世尊告金剛手菩薩言：若有善男子善女人受持讀誦此經一切罪障消滅。" * 30
    extreme_msgs = run_mod.build_world_lang_messages(
        lang="bo",
        src_lzh=extreme_lzh,
        zh_modern="",
        en_anchor=iast_en,
        kind="t",
        is_gatha=False,
        no_system_role=False,
        per_slot_ctx=4096,
    )
    assert extreme_lzh in extreme_msgs[1]["content"]
    assert "[Reference Scholarly English]:" not in extreme_msgs[1]["content"]

    # D4: LlamaServerManager.start() checks K and V KV-cache flags independently (incl. `=` and `-ctk`/`-ctv`)
    launched_cmds: list[list[str]] = []

    class _FakeProc:
        returncode = None

        def poll(self) -> None:
            return None

        def terminate(self) -> None:
            pass

        def wait(self, timeout: float = 15) -> None:
            pass

    class _FakeResp:
        status = 200

        def __enter__(self) -> "_FakeResp":
            return self

        def __exit__(self, *args: Any) -> None:
            pass

    monkeypatch.setattr(run_mod, "detect_gpu_vram_gb", lambda: 15.0)
    monkeypatch.setattr(run_mod, "detect_gpu_vram_used_mb", lambda: 12000.0)
    monkeypatch.setattr(
        run_mod.subprocess, "Popen", lambda cmd, **kw: (launched_cmds.append(list(cmd)) or _FakeProc())
    )
    monkeypatch.setattr(run_mod.urllib.request, "urlopen", lambda *a, **kw: _FakeResp())
    base_cfg = run_mod.select_model_plan(15.0)["world26"]

    def _count_kv(cmd: list[str]) -> tuple[int, int]:
        k_n = sum(1 for a in cmd if a in ("--cache-type-k", "-ctk") or a.startswith(("--cache-type-k=", "-ctk=")))
        v_n = sum(1 for a in cmd if a in ("--cache-type-v", "-ctv") or a.startswith(("--cache-type-v=", "-ctv=")))
        return k_n, v_n

    for extra_args in (
        ("--cache-type-k=f16", "--cache-type-v=f16"),
        ("-ctk", "f16", "-ctv", "f16"),
        ("--cache-type-k", "f16"),
        ("-ctv=f16",),
    ):
        launched_cmds.clear()
        cfg_override = run_mod.dataclass_replace(base_cfg, extra_server_args=extra_args)
        mgr = run_mod.LlamaServerManager(pathlib.Path("/bin/llama-server"), [], 18081, tmp_path / "logs_d4")
        mgr.start(cfg_override, tmp_path / "model.gguf")
        mgr.stop()
        assert len(launched_cmds) == 1
        assert _count_kv(launched_cmds[0]) == (1, 1), f"Bad KV flags for {extra_args}: {launched_cmds[0]}"


def test_r3_i2_d5_one_sentence_and_indic_tibetan_ref_slicing() -> None:
    # _is_word_char keeps Indic/Tibetan combining marks attached while treating Tibetan tsheg as boundary
    assert run_mod._is_word_char("\u093e") is True  # Devanagari vowel sign aa (Mc)
    assert run_mod._is_word_char("\u094d") is True  # Devanagari virama (Mn)
    assert run_mod._is_word_char("\u0fa9") is True  # Tibetan subjoined letter (Mn)
    assert run_mod._is_word_char("་") is False      # Tibetan tsheg delimiter
    assert run_mod._is_word_char("佛") is False      # CJK char individually breakable

    refs = [
        ("en_1sent_200", "At that time the Blessed One addressed all the assembled bodhisattvas and mahasattvas in the great pavilion of transcendent wisdom teaching the supreme path of compassion and awakening everywhere."),
        ("en_1sent_90", "At that time the Blessed One taught the supreme path of wisdom and compassion everywhere."),
        ("bo_1sent", "དེའི་ཚེ་བཅོམ་ལྡན་འདས་ཀྱིས་བྱང་ཆུབ་སེམས་དཔའ་སེམས་དཔའ་ཆེན་པོ་ཐམས་ཅད་ལ་བཀའ་སྩལ་ཏེ་ཆོས་རབ་ཏུ་རྒྱ་ཆེར་བསྟན་ཏོ།"),
        ("hi_1sent", "उस समय भगवान् बुद्ध ने सभी बोधिसत्त्वों और महासत्त्वों को महाकरुणा और प्रज्ञापारमिता का परम उपदेश प्रदान किया।"),
    ]
    for name, ref in refs:
        # _snap_ref_start must NEVER snap forward to len(ref) on terminal punctuation
        assert run_mod._snap_ref_start(ref, max(1, len(ref) - 15)) < len(ref), name
        sl = run_mod._slice_ref_for_subchunk(ref, 2, 3, start_char=950, end_char=1000, full_para_chars=1000)
        assert sl and sl in ref, f"{name}: {sl!r}"
        idx_s = ref.find(sl)
        if idx_s > 0:
            assert not (run_mod._is_word_char(ref[idx_s - 1]) and run_mod._is_word_char(ref[idx_s])), (
                f"{name} mid-word left chop: {ref[max(0, idx_s - 5):idx_s]}|{ref[idx_s:idx_s + 5]}"
            )
        idx_e = idx_s + len(sl)
        if idx_e < len(ref):
            assert not (run_mod._is_word_char(ref[idx_e - 1]) and run_mod._is_word_char(ref[idx_e])), (
                f"{name} mid-word right chop: {ref[idx_e - 5:idx_e]}|{ref[idx_e:idx_e + 5]}"
            )


def test_r3_i2_d6_partial_checkpoint_crash_append_and_failed_zh_meta(
    tmp_path: pathlib.Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    # D6a: Truncated crash line without trailing '\n' must NOT glue onto newly flushed JSONL records
    ckpt_dir = tmp_path / ".partial"
    ckpt_path = run_mod._partial_checkpoint_path(ckpt_dir, "en", "T19n0967")
    ckpt_path.parent.mkdir(parents=True, exist_ok=True)
    sha0 = run_mod._unit_src_sha("爾時世尊住忉利天。")
    sha1 = run_mod._unit_src_sha("告諸菩薩摩訶薩言。")
    ckpt_path.write_text(
        json.dumps({"type": "unit", "key": "p0", "text": "At that time the Blessed One dwelt in Trāyastriṃśa.", "srcSha": sha0}) + "\n"
        + '{"type":"unit","key":"p2","text":"TRUNCATED_CRASH_LINE_NO_NEWLINE',
        encoding="utf-8",
    )
    lock = threading.Lock()
    pending = [{"type": "unit", "key": "p1", "text": "He addressed all the bodhisattvas and mahāsattvas.", "srcSha": sha1}]
    run_mod._flush_partial_checkpoint(ckpt_path, pending, lock)

    restored_units, _ = run_mod._load_partial_checkpoint(
        ckpt_dir, "en", "T19n0967", {"p0": sha0, "p1": sha1}, {}
    )
    assert restored_units["p0"] == "At that time the Blessed One dwelt in Trāyastriṃśa."
    assert restored_units["p1"] == "He addressed all the bodhisattvas and mahāsattvas."

    # D6b: Failed zh-modern title/byline must NOT poison .partial/ when translate_scripture fails mid-sutra
    rec = prep_mod.build_scripture_input_record(
        canon_id="T19n9888",
        tier="P1a",
        tier_band="P1a-1",
        priority_rank=1,
        selection_reasons=["test"],
        canon_data={
            "id": "T19n9888",
            "vol": "T19",
            "title": "佛說測試陀羅尼經",
            "byline": "唐 實叉難陀譯",
            "paragraphs": [
                ["t", "爾時世尊告諸菩薩摩訶薩言：若有善男子受持讀誦此陀羅尼經，一切罪障悉皆消滅。"],
            ],
        },
    )

    def _always_fail_llm(**kwargs: Any) -> str:
        # Return empty/corrupt output so title, byline, and prose all fail retries
        return "<|channel>thought\nunclosed reasoning"

    monkeypatch.setattr(run_mod, "call_chat_completion", _always_fail_llm)
    ok_s, doc_s, _ = run_mod.translate_scripture(
        record=rec,
        lang="zh-modern",
        api_base="http://127.0.0.1:1/v1",
        cfg=run_mod.select_model_plan(40.0)["zh-modern"],
        max_workers=1,
        checkpoint_dir=ckpt_dir,
        checkpoint_every=1,
        cleanup_checkpoint=True,
    )
    assert ok_s is False and doc_s is None
    zh_ckpt = run_mod._partial_checkpoint_path(ckpt_dir, "zh-modern", "T19n9888")
    if zh_ckpt.is_file():
        rows = [json.loads(ln) for ln in zh_ckpt.read_text("utf-8").splitlines() if ln.strip()]
        assert all(r.get("type") != "meta" for r in rows), f"Poisoned failed meta in checkpoint: {rows}"


def test_r3_i2_d7_d8_d9_d10_devanagari_abrahamic_markdown_and_loops() -> None:
    # D7: Nepali prose containing shared `द्वारा`/`के` + sentence-final danda `हुन्छ।` caught under lang="hi"
    ne_scholarly = (
        "त्यस समयमा भगवान् बुद्ध द्वारा उपदेशित धर्म के हो भनी सबै बोधिसत्त्वहरूले सोधे। "
        "जसले यस धारणीको पाठ गर्दछ उसका सबै अकुशल कर्महरू नष्ट हुन्छन् र परम शान्ति प्राप्त हुन्छ।"
    )
    assert run_mod.fast_inline_qa_check("爾時世尊告諸菩薩。", ne_scholarly, lang="hi", kind="t", strict_soft=True) == (
        False,
        "soft:hi_nepali_drift",
    )
    assert run_mod.fast_inline_qa_check("爾時世尊告諸菩薩。", ne_scholarly, lang="ne", kind="t", strict_soft=True) == (
        True,
        "",
    )
    assert run_mod._score_soft_defects("爾時世尊告諸菩薩。", ne_scholarly, lang="hi", kind="t", is_meta=False, is_gatha=False) >= 30

    hi_pure = (
        "इस समय भगवान् बुद्ध ने सभी बोधिसत्त्वों को करुणा और प्रज्ञा का उपदेश दिया है। "
        "जो इस धारणी का पाठ करता है उसके सभी अकुशल कर्म नष्ट होते हैं और परम शांति प्राप्त होती है।"
    )
    assert run_mod.fast_inline_qa_check("爾時世尊告諸菩薩。", hi_pure, lang="hi", kind="t", strict_soft=True) == (True, "")
    assert run_mod.fast_inline_qa_check("爾時世尊告諸菩薩。", hi_pure, lang="ne", kind="t", strict_soft=True) == (
        False,
        "soft:ne_hindi_drift",
    )

    # D8: zh-modern Buddhist deva-king epithets (帝释天主/诸天主/大自在天主/三十三天主) have 0 FP (Contract 2B parity)
    zh_sakra = "那时帝释天主告诉诸位菩萨摩诃萨说，一切诸天主、大自在天主与三十三天主都共同护持这部经典。"
    assert run_mod.fast_inline_qa_check("爾時帝釋天主告諸菩薩。", zh_sakra, lang="zh-modern", kind="t", strict_soft=True) == (True, "")
    assert not any(p.search(zh_sakra) for p in qa_mod.ABRAHAMIC_PATTERNS["zh-modern"])
    assert run_mod.fast_inline_qa_check("爾時世尊告諸菩薩。", "那时天主教徒来到集会之中听受经法。", lang="zh-modern", kind="t", strict_soft=True)[1].startswith("soft:abrahamic_term")

    # D8: Nepali attached postpositions (परमेश्वरले) and danda-terminated परमेश्वर। caught while भगवान्/अवलोकितेश्वर exempt
    ne_inflected = "त्यस समयमा परमेश्वरले सबै बोधिसत्त्वहरूलाई धर्म र करुणाको उपदेश दिनुभयो।"
    assert run_mod.fast_inline_qa_check("爾時世尊告諸菩薩。", ne_inflected, lang="ne", kind="t", strict_soft=True)[1].startswith("soft:abrahamic_term")
    ne_danda = "त्यस समयमा परमेश्वर। अनि सबै बोधिसत्त्वहरूले सुने।"
    assert run_mod.fast_inline_qa_check("爾時世尊告諸菩薩。", ne_danda, lang="ne", kind="t", strict_soft=True)[1].startswith("soft:abrahamic_term")
    ne_clean = "त्यस समयमा भगवान् अवलोकितेश्वरले सबै बोधिसत्त्वहरूलाई करुणाको उपदेश दिनुभयो।"
    assert run_mod.fast_inline_qa_check("爾時世尊告諸菩薩。", ne_clean, lang="ne", kind="t", strict_soft=True) == (True, "")

    # D9: Nested markdown stripped by sanitize_model_output + CJK `_..._` stripped while ASCII snake_case stays intact
    assert run_mod.sanitize_model_output("This is **bold *and italic* here** end.", lang="en") == "This is bold and italic here end."
    assert run_mod.sanitize_model_output("This is __bold _and italic_ here__ end.", lang="en") == "This is bold and italic here end."
    assert run_mod.sanitize_model_output("这是_重要法门_的含义。", lang="zh-modern") == "这是重要法门的含义。"
    assert run_mod.sanitize_model_output("Keep my_snake_case_name and a_b_c intact.", lang="en") == "Keep my_snake_case_name and a_b_c intact."

    # D10: detect_repetition_loop catches trailing-space + period AND repeated-leading-6-gram loops in O(N)
    u1 = "At that time the Blessed One spoke this supreme teaching now "
    assert len(u1) == 61
    assert run_mod.detect_repetition_loop((u1 * 4).strip() + ".") is not None
    u2 = "of the dharma of the sangha of the buddha of the sutra of the path and liberation "
    assert len(u2) == 82
    assert run_mod.detect_repetition_loop(u2 * 4) is not None
    assert run_mod.detect_repetition_loop((u2 * 4).strip()) is not None
    assert run_mod.detect_repetition_loop("南无宝胜如来，南无宝胜如来，南无宝胜如来。") is None

    non_rep = " ".join(f"w{i}x{i * 7 % 997}" for i in range(2500))
    t0 = run_mod.time.perf_counter()
    assert run_mod.detect_repetition_loop(non_rep) is None
    assert (run_mod.time.perf_counter() - t0) * 1000.0 < 200.0


def test_r3_i2_c2_d1_d2_d3_phonetics_macrons_embedded_cjk_and_iast_guard() -> None:
    import dharani_phonetics as dp

    # C2-D1: normalize_iast folds ē/Ē/ō/Ō/–/— and combining candrabindu \u0310 cleanly
    assert dp.normalize_iast("dhulamētha vēlu śuklaviśōdhani Ōm — om\u0310 hūm\u0310 ā\u0310 hrīḥ\u0310") == (
        "dhulametha velu śuklaviśodhani Om oṃ hūṃ āṃ hrīḥṃ"
    )
    idx = _get_cached_dharani_index()
    target_ids = {"db4-84000-UT22084-088-016", "canonical-gretil-amoghapasa-hrdaya", "db16-dsbc-ext-78"}
    found_entries: dict[str, dict[str, Any]] = {}
    for pool_name in ("by_cbeta", "by_tnum", "by_title", "zh_entries"):
        obj = idx.get(pool_name)
        lst = obj if isinstance(obj, list) else [e for l in obj.values() for e in l]
        for e in lst:
            if e["id"] in target_ids:
                found_entries[e["id"]] = e
    assert set(found_entries.keys()) == target_ids
    for eid, entry in found_entries.items():
        norm_i = dp.normalize_iast(entry["iast"])
        assert not any(c in norm_i for c in ("ē", "Ē", "ō", "Ō", "\u0310", "–", "—")), eid
        for lg in run_mod.STATIC_DB_LANG_CODES:
            dp_map = {
                "0": {
                    "paraIndex": 0,
                    "source": entry["source"],
                    "matchedEntryId": eid,
                    "sanskritIast": norm_i,
                    "ipa": dp.iast_to_ipa(norm_i),
                    "localScript": dp.transliterate_iast_for_lang(norm_i, lg),
                    "localLabel": dp.LANG_PHONETIC_LABELS[lg],
                }
            }
            he: list[str] = []
            w: list[str] = []
            qa_mod.validate_dharani_phonetics(dp_map, [["d", norm_i]], lg, he, w)
            assert not he and not w, f"M2 QA failed on {eid} ({lg}): he={he} w={w}"

    # C2-D2: Mixed-script CBETA embedded Latin dhāraṇīs strip inline CJK notes & punct, passing full M2 QA at 100/100
    mixed_cases = [
        ("d", "oṃ maṇi padme hūṃ（六字大明咒）"),
        ("d", "namo ratnatrayāya nama āryāvalokiteśvarāya svāhā（一）"),
        ("t", "（梵文）oṃ bhūr bhuvaḥ svaḥ svāhā namo ratnatrayāya"),
    ]
    for kind, ptxt in mixed_cases:
        src_doc = {
            "id": "T20n1060",
            "vol": "T20",
            "title": "千手千眼觀世音菩薩廣大圓滿無礙大悲心陀羅尼經",
            "byline": "唐 伽梵達摩譯",
            "paragraphs": [
                [kind, ptxt],
                ["t", "爾時世尊告諸菩薩摩訶薩言：若有善男子善女人受持讀誦此陀羅尼者，一切罪障悉皆消滅。"],
            ],
        }
        ph_en = dp.build_dharani_phonetics_for_doc(
            "T20n1060",
            src_doc["paragraphs"],
            "en",
            idx,
            unmarked_dharani_fn=(lambda s, target=ptxt: s == target) if kind == "t" else None,
        )
        assert "0" in ph_en and ph_en["0"]["source"] == "shard-cbeta-embedded"
        assert not run_mod.CJK_RE.search(ph_en["0"]["sanskritIast"])
        assert "（" not in ph_en["0"]["sanskritIast"] and "（" not in ph_en["0"]["localScript"]
        tr_doc = {
            "id": "T20n1060",
            "lang": "en",
            "title": "Great Compassion Dhāraṇī Sūtra",
            "byline": "Translated by Bhagavaddharma of the Tang Dynasty",
            "model": "gemma-4-26B-A4B-it-UD-IQ4_XS",
            "standard": "academic-v1",
            "generatedAt": "2026-12-04T00:00:00Z",
            "paragraphs": [
                [kind, ptxt],
                [
                    "t",
                    "At that time, the Blessed One addressed all the bodhisattvas and mahāsattvas, saying: "
                    "If any son or daughter of good family upholds and recites this dhāraṇī, all karmic obscurations shall be completely extinguished.",
                ],
            ],
            "dharaniPhonetics": ph_en,
        }
        res = qa_mod.verify_single_translation(tr_doc, src_doc, "en", "T20n1060")
        assert res["status"] == "PASS" and not res["hardErrors"], f"M2 QA failed on {ptxt!r}: {res}"

    # Special token inside embedded text must NOT trigger shard-cbeta-embedded
    assert dp.match_dharani_sanskrit_iast("T20n1060", "<|channel>thought\noṃ maṇi padme hūṃ svāhā", idx) is None

    # C2-D3: validate_reconstructed_iast rejects bare unclosed thought, CJK punct, English refusals/preambles & [fqwxz]
    zh_m = "唵嘛呢叭咪吽娑嚩訶"
    for bad_cand in (
        "thought\nAnalyze syllables carefully\noṃ maṇi padme hūṃ svāhā",
        "<|channel> thought\nAnalyze\n<channel|>oṃ maṇi padme hūṃ svāhā",
        "oṃ maṇi padme hūṃ svāhā。",
        "《oṃ maṇi padme hūṃ svāhā》",
        "I cannot reconstruct this dhāraṇī accurately",
        "Sure, the mantra is oṃ maṇi padme hūṃ svāhā",
        "Output: oṃ maṇi padme hūṃ svāhā",
        "Mantra: oṃ maṇi padme hūṃ svāhā",
        "Sorry, unable to transliterate please see the following answer",
        "oṃ quick fox wax zero svāhā",
    ):
        assert dp.validate_reconstructed_iast(zh_m, bad_cand) == "", f"Should reject: {bad_cand!r}"

    # Zero false rejections on genuine Sanskrit IAST mantras (including hyphenated -mantra- compounds)
    assert dp.validate_reconstructed_iast(zh_m, "oṃ maṇi padme hūṃ svāhā") == "oṃ maṇi padme hūṃ svāhā"
    assert dp.validate_reconstructed_iast("摩訶母陀羅漫怛囉波陀尼娑嚩訶", "mahā-mantra-padāni svāhā") == "mahā-mantra-padāni svāhā"

    # Polish: generic vocalic ṛ/ṝ fallback in iast_to_zh_approx preserves ṛ for khṛ/thṛ/phṛ/ñṛ/dhṛ
    assert dp.iast_to_zh_approx("khṛ thṛ phṛ ñṛ dhṛ") == "卡里 特里 帕里 尼里 德里"


def test_r3_i3_redos_ko_allah_homage_loop_unicode_iast_and_shard_nonlatin() -> None:
    import dharani_phonetics as dp

    # 1. CBETA_GAIJI_RE is strictly linear-time O(N) (zero ReDoS) and matches all IDS operators (*, /, +, -)
    for evil in ("[" + "佛+" * 50_000, "[" + "口*" * 50_000, "[" + "薩-" * 50_000):
        t0 = run_mod.time.perf_counter()
        assert run_mod.CBETA_GAIJI_RE.search(evil) is None
        assert (run_mod.time.perf_counter() - t0) < 0.1
    for real_gaiji in ("[口*鄰]", "[口*薩]", "[少/兔]", "[薩-產+(辛/工)]"):
        assert run_mod.CBETA_GAIJI_RE.search(f"此字作{real_gaiji}音") is not None
    assert run_mod.CBETA_GAIJI_RE.search("No. 251 [Nos. 250, 252-255]") is None

    # 2. Korean ABRAHAMIC_PATTERNS["ko"] 0 FP on 마땅히 알라 (當知) and 알라야식 (Ālayavijñāna), catches all inflected deity forms
    ko_src = "爾時世尊告阿難言：汝當知此法門功德不可思議。"
    ko_dangzhi = "아난아, 너는 마땅히 알라. 이 선남자와 선여인이 얻는 공덕은 불가사의하며 한량이 없느니라."
    ko_alaya = "수행자는 알라야식의 무상하고 공한 성품을 깊이 관조하여 모든 번뇌를 여의어야 하느니라."
    assert run_mod.fast_inline_qa_check(ko_src, ko_dangzhi, lang="ko", kind="t", strict_soft=True) == (True, "")
    assert run_mod.fast_inline_qa_check(ko_src, ko_alaya, lang="ko", kind="t", strict_soft=True) == (True, "")
    for bad_ko in (
        "그가 알라신께 기도하라 말씀하였다.",
        "알라신이 세상을 창조하셨다고 설하였다.",
        "모든 중생이 알라신을 찬양하여야 하느니라.",
        "알라신께서 자비를 베푸시어 구원하셨다.",
        "신도들이 알라님께 간절히 기도드렸다.",
        "알라에게서 모든 은총이 내려오느니라.",
        "알라로부터 받은 계시를 널리 전하였다.",
    ):
        ok_k, reason_k = run_mod.fast_inline_qa_check(ko_src, bad_ko, lang="ko", kind="t", strict_soft=True)
        assert not ok_k and reason_k.startswith("soft:abrahamic_term"), f"Missed Korean Allah inflection: {bad_ko!r}"

    # Spanish/Portuguese singular `pecador` & Russian/Ukrainian instrumental `душой`/`душою`
    assert any(p.search("El pecador busca compasión.") for p in run_mod.ABRAHAMIC_PATTERNS["es"])
    assert any(p.search("O pecador busca compaixão.") for p in run_mod.ABRAHAMIC_PATTERNS["pt"])
    assert any(p.search("С чистой душой ученик слушал Дхарму.") for p in run_mod.ABRAHAMIC_PATTERNS["ru"])
    assert any(p.search("Із чистою душою учень слухав Дгарму.") for p in run_mod.ABRAHAMIC_PATTERNS["uk"])

    # 3. detect_repetition_loop: 0 FP on punctuation runs and 3x liturgical praise-gāthā + distinct 4th line
    for punct_run in ("." * 30, "-" * 30, "—" * 25, "... " * 10):
        assert run_mod.detect_repetition_loop(punct_run) is None
    homage_3x_long = (
        "Homage to the World-Honored One, the Tathāgata, the Arhat, the Perfectly Awakened One!\n" * 3
        + "Homage to the World-Honored One, the Tathāgata, the Arhat, the Perfectly Awakened One! "
        + "May all sentient beings swiftly attain supreme awakening."
    )
    assert run_mod.detect_repetition_loop(homage_3x_long) is None
    u1 = "At that time the Blessed One spoke this supreme teaching now "
    assert run_mod.detect_repetition_loop((u1 * 4).strip() + ".") is not None

    # 4. validate_reconstructed_iast: Unicode word boundaries avoid rejecting genuine Sanskrit diacritic/mantra words
    for zh, good_iast in (
        ("唵嘛哈曼怛囉娑嚩訶", "oṃ mahāmantra svāhā"),
        ("唵曼怛囉波陀尼娑嚩訶", "oṃ mahā mantra padāni svāhā"),
        ("唵那梯伽梯娑嚩訶", "oṃ nāthe gāthe svāhā"),
        ("唵哩史波尼娑嚩訶", "oṃ ṛṣis pāṇis svāhā"),
        ("唵蘇哩蘇哩摩訶蘇哩娑嚩訶", "oṃ sure sure mahāsure svāhā"),
    ):
        assert dp.validate_reconstructed_iast(zh, good_iast) == good_iast
    assert dp.validate_reconstructed_iast("唵嘛呢叭咪吽娑嚩訶", "Sure, oṃ maṇi padme hūṃ svāhā") == ""

    # 5. Real shard rare non-Sanskrit orthographic letters (dz/w/f/x/z/q) render cleanly with 0 stray Latin in all 28 langs
    for shard_iast in ("oṃ āmaraṇi dziwanateye svāhā", "om he fullu nirufullu svāhā"):
        norm_i = dp.normalize_iast(shard_iast)
        for lg in run_mod.STATIC_DB_LANG_CODES:
            dp_map = {
                "0": {
                    "paraIndex": 0,
                    "source": "shard-tier4",
                    "matchedEntryId": "db15-vm-test",
                    "sanskritIast": norm_i,
                    "ipa": dp.iast_to_ipa(norm_i),
                    "localScript": dp.transliterate_iast_for_lang(norm_i, lg),
                    "localLabel": dp.LANG_PHONETIC_LABELS[lg],
                }
            }
            he: list[str] = []
            w: list[str] = []
            qa_mod.validate_dharani_phonetics(dp_map, [["d", norm_i]], lg, he, w)
            assert not he and not w, f"Stray Latin or phonetic QA error on {shard_iast!r} ({lg}): he={he} w={w}"


def test_r3_i3_zh_modern_all_passthrough_translates_title_and_byline(
    tmp_path: pathlib.Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    rec = prep_mod.build_scripture_input_record(
        canon_id="T19n9997",
        tier="P1a",
        tier_band="P1a-1",
        priority_rank=1,
        selection_reasons=["test"],
        canon_data={
            "id": "T19n9997",
            "vol": "T19",
            "title": "佛說聖大總持王經",
            "byline": "唐 不空三藏譯",
            "paragraphs": [
                ["d", "唵嘛呢叭咪吽娑嚩訶"],
                ["d", "南無喝囉怛那哆囉夜耶"],
            ],
        },
    )
    assert rec["chunkPlan"] == []

    def _mock_llm(**kwargs: Any) -> str:
        user_msg = kwargs["messages"][-1]["content"]
        if "佛說聖大總持王經" in user_msg:
            return "佛说圣大总持王经"
        if "唐 不空三藏譯" in user_msg:
            return "唐代不空三藏法师译"
        raise AssertionError(f"Unexpected LLM prompt for all-passthrough sutra: {user_msg[:120]}")

    monkeypatch.setattr(run_mod, "call_chat_completion", _mock_llm)
    ok, doc, err = run_mod.translate_scripture(
        record=rec,
        lang="zh-modern",
        api_base="http://127.0.0.1:1/v1",
        cfg=run_mod.select_model_plan(40.0)["zh-modern"],
        max_workers=1,
        checkpoint_dir=tmp_path / ".partial",
    )
    assert ok is True and doc is not None, err
    assert doc["title"] == "佛说圣大总持王经"
    assert doc["byline"] == "唐代不空三藏法师译"
    assert doc["paragraphs"] == rec["paragraphs"]
    res = qa_mod.verify_single_translation(doc, rec, "zh-modern", "T19n9997")
    assert res["status"] == "PASS" and not res["hardErrors"], res


def test_audit_phase2a_dharani_phonetics_transliteration_and_matcher_fixes() -> None:
    import dharani_phonetics as dp

    # 1. All 28-lang transliteration fixes
    assert "سواها" in dp.transliterate_iast_for_lang("svāhā", "ar")
    assert "سفاها" not in dp.transliterate_iast_for_lang("svāhā", "ar")
    assert "vadra" in dp.transliterate_iast_for_lang("vajra", "vi")
    assert "vagira" not in dp.transliterate_iast_for_lang("vajra", "vi")
    assert "dvala" in dp.transliterate_iast_for_lang("jvāla", "vi")
    assert "gina" in dp.transliterate_iast_for_lang("jina", "vi") and "giina" not in dp.transliterate_iast_for_lang("jina", "vi")
    assert "ஹ்ரீஃ" in dp.transliterate_iast_for_lang("hrīḥ", "ta") and "ஹ்ரீஹ" not in dp.transliterate_iast_for_lang("hrīḥ", "ta")
    assert "หฺรีห์" in dp.transliterate_iast_for_lang("hrīḥ", "th") and "ีะ" not in dp.transliterate_iast_for_lang("hrīḥ", "th")
    assert "ຫ຺ຣີຫ໌" in dp.transliterate_iast_for_lang("hrīḥ", "lo") and "ີະ" not in dp.transliterate_iast_for_lang("hrīḥ", "lo")
    assert "นมะ" in dp.transliterate_iast_for_lang("namaḥ", "th")
    zh_gate = dp.transliterate_iast_for_lang("gate gate pāragate cunde buddhe", "zh-modern")
    assert "嘎迭" in zh_gate and "准德" in zh_gate and "爹" not in zh_gate
    assert dp.normalize_iast("vicale ciṭi2 viti") == "vicale ciṭi ciṭi viti"
    assert dp.normalize_iast("piṅgali muci 2s umu") == "piṅgali muci muci s umu"
    for lg, prefix in (("fr", "djh"), ("de", "dschh"), ("es", "yh"), ("pl", "dżh"), ("tr", "ch"), ("nl", "dzjh"), ("vi", "gih")):
        approx = dp.transliterate_iast_for_lang("jhaṭiti", lg).split("[", 1)[1].rstrip("]")
        assert approx.startswith(prefix), (lg, approx)

    # 2. Matcher & clustering regression tests against real index
    idx = _get_cached_dharani_index()
    p9 = "「曩謨囉怛曩(二合)怛囉(二合)夜(引)也曩莫阿(引) 哩夜(二合)嚩路枳帝濕嚩(二合)囉也冐地薩怛嚩(二合)也摩訶薩怛嚩(二合)也摩訶迦嚕抳迦 (引)也怛儞也(二合)他訶訶訶訶壹里弭里止里尾里企隷徙隷娑嚩(二合)訶」"
    p60 = "「曩謨囉怛曩(二合)怛囉(二合)夜(引)也曩莫阿哩也(二合)嚩路枳帝濕嚩(二合)囉也冐地薩怛嚩 (引二合)也摩訶薩怛嚩(二合) 也怛儞也(二合)他惹隷摩訶惹隷娑囉跛底娑嚩(二合)訶(引)」"
    ph_1069 = dp.build_dharani_phonetics_for_doc("T20n1069", [["d", p9], ["d", p60]], "en", idx)
    assert ph_1069["0"]["source"] == "unmatched_chinese_only"
    assert ph_1069["1"]["source"] == "unmatched_chinese_only"

    # T18n0850 p[103] (hūṃ hūṃ must not match `a`), p[236], p[275], p[400]
    p103 = "（三一）曩莫三滿多沒馱(引)喃(一) 吽吽"
    p236 = "（八三）曩莫三滿多沒馱喃(一) 係嚩囉娜嚩囉(二) 鉢囉(二合)波多(二合)(三) 娑嚩(二合)賀"
    p275 = "（一〇〇）曩莫三滿多嚩日囉(二合)赧(一) 嚩(入)嚩日囉(二合)播尼(二) 戰拏摩賀路灑拏(三) 吽娑嚩(二合)賀"
    p400 = "（一五七）曩莫三滿多沒馱喃(一) 吠(尾曳反)室囉(二合)嚩拏野(二) 娑嚩(二合)賀"
    ph_850 = dp.build_dharani_phonetics_for_doc("T18n0850", [["d", p103], ["d", p236], ["d", p275], ["d", p400]], "en", idx)
    for k in ("0", "1", "2", "3"):
        assert ph_850[k]["source"] == "unmatched_chinese_only", (k, ph_850[k])

    # T19n0953 p[74] (`oṃ cakravarti oṃ hūṃ` must not match `oṃ bhrūṃ`)
    p74 = "「南莫三漫多勃馱南阿鉢囉(二合)底訶多舍娑那南唵斫羯囉(二合)靺㗚底(二合)唵吽」"
    ph_953 = dp.build_dharani_phonetics_for_doc("T19n0953", [["d", p74], ["d", "「唵勃嚕姆」"]], "en", idx)
    assert ph_953["0"]["matchedEntryId"] != "curated:ekaksara-usnisacakra-mantra"

    # T16n0665 p[262] must not match truncated `tarayā...`
    p262 = "「南謨曷喇怛娜怛喇夜野(引)南謨薜室囉末拏(引)也"
    ph_665 = dp.build_dharani_phonetics_for_doc("T16n0665", [["d", p262], ["d", "「莫訶囉闍也莎訶」"]], "en", idx)
    assert not ph_665["0"]["sanskritIast"].startswith("tarayā")


def test_audit_phase2a_contract2b_inline_parity_fail_closed_and_notebook_sync(
    tmp_path: pathlib.Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    # 1. Contract 2B parity between verify_translations_qa.py, run_batch_scripture_translation.py, prepare_translation_corpus.py
    assert run_mod.DEPRECATED_TIBETAN_NFC_RE.pattern == qa_mod.DEPRECATED_TIBETAN_NFC_RE.pattern
    assert run_mod.PERSIAN_IN_AR_RE.pattern == qa_mod.AR_PERSIAN_URDU_RE.pattern
    assert run_mod.CJK_RE.pattern == qa_mod.CJK_CHAR_RE.pattern == prep_mod.CJK_CHAR_RE.pattern
    assert "麽" not in run_mod.TRADITIONAL_ONLY_CHARS
    assert set("婬勅勑瑠菓竝挍陁懴襍癈粧燄敍尠嬾皷詶").issubset(run_mod.TRADITIONAL_ONLY_CHARS)
    # Full Tibetan NFC sanitizer decomposes all 19 codepoints
    all_19_bo = "\u0f43\u0f4d\u0f52\u0f57\u0f5c\u0f69\u0f73\u0f75\u0f76\u0f77\u0f78\u0f79\u0f81\u0f93\u0f9d\u0fa2\u0fa7\u0fac\u0fb9"
    cleaned_bo = run_mod.sanitize_model_output(all_19_bo, lang="bo")
    assert not qa_mod.DEPRECATED_TIBETAN_NFC_RE.search(cleaned_bo)
    # Dutch singular ziel/engel/kerk caught by inline QA
    for w in ("ziel", "engel", "kerk"):
        ok_nl, r_nl = run_mod.fast_inline_qa_check("爾時世尊", f"De zuivere {w} bereikt verlichting.", lang="nl", kind="t", strict_soft=True)
        assert not ok_nl and r_nl.startswith("soft:abrahamic_term"), (w, r_nl)
    # Sanskrit drift hard-fails inline QA for hi & ne
    skt = "यतः न किमपि ग्राह्यम् अस्ति, अतः बोधिसत्त्वः प्रज्ञापारमितायाः आश्रयेण मनसि आवरणं धारयति; भयं न विद्यते।"
    assert run_mod.fast_inline_qa_check("以無所得故", skt, lang="hi", kind="t", strict_soft=False)[0] is False
    assert run_mod.fast_inline_qa_check("以無所得故", skt, lang="ne", kind="t", strict_soft=False)[0] is False
    # Extended script blocks forbidden for own language (parity with qa)
    assert run_mod.fast_inline_qa_check("世尊", "ဗုဒ္ဓ \uaa60", lang="my", kind="t")[0] is False
    assert run_mod.fast_inline_qa_check("世尊", "부처님 ㄱ", lang="ko", kind="t")[0] is False
    assert run_mod.fast_inline_qa_check("世尊", "Будда \u0500", lang="ru", kind="t")[0] is False
    assert run_mod.fast_inline_qa_check("世尊", "بوذا \u0750", lang="ar", kind="t")[0] is False
    # New Sitātapatrā glossary entries present and pure across 28 langs
    gmap = {t[0]: t for t in run_mod.BUDDHIST_GLOSSARY}
    for term in ("大白傘蓋", "般囉當雞囉", "沙囉巴"):
        assert term in gmap

    # 2. translate_scripture fails closed when title translation fails (NEVER silently falls back to English/Classical Chinese)
    rec = prep_mod.build_scripture_input_record(
        canon_id="T19n9996",
        tier="P1a",
        tier_band="P1a-1",
        priority_rank=1,
        selection_reasons=["test"],
        canon_data={
            "id": "T19n9996",
            "vol": "T19",
            "title": "佛頂大白傘蓋陀羅尼經",
            "byline": "元 沙囉巴譯",
            "paragraphs": [["d", "唵嘛呢叭咪吽"]],
        },
    )
    monkeypatch.setattr(run_mod, "call_chat_completion", lambda **kwargs: "TODO placeholder")
    ok_fc, doc_fc, err_fc = run_mod.translate_scripture(
        record=rec,
        lang="fr",
        api_base="http://127.0.0.1:1/v1",
        cfg=run_mod.select_model_plan(40.0)["world26"],
        max_workers=1,
        checkpoint_dir=tmp_path / ".partial_fc",
    )
    assert ok_fc is False and doc_fc is None and "title:" in err_fc

    # 3. rebuild_manifest_atomic picks majority model and ignores invalid paths/IDs
    out_m = tmp_path / "m_out"
    for cid, mod_name in (("T08n0251", "model-old"), ("T12n0366", "model-new"), ("T12n0368", "model-new")):
        p = out_m / "en" / "T" / f"{cid}.json.gz"
        p.parent.mkdir(parents=True, exist_ok=True)
        with gzip.open(p, "wt", encoding="utf-8") as fh:
            json.dump({"id": cid, "lang": "en", "model": mod_name}, fh)
    # Bogus collection folder mismatch must be ignored
    bad_p = out_m / "en" / "X" / "T99n9999.json.gz"
    bad_p.parent.mkdir(parents=True, exist_ok=True)
    with gzip.open(bad_p, "wt", encoding="utf-8") as fh:
        json.dump({"id": "T99n9999", "lang": "en", "model": "bad"}, fh)
    man = run_mod.rebuild_manifest_atomic(out_m, "1.1.1")
    assert man["models"]["en"] == "model-new"
    assert man["counts"]["en"] == 3 and "T99n9999" not in man["scriptures"]

    # 4. Colab notebook is valid JSON, matches data/translations-release.json version, and enforces SHA-256 + symlink guard
    rel_ver = json.loads((REPO_ROOT / "data" / "translations-release.json").read_text(encoding="utf-8"))["version"]
    nb_obj = json.loads((REPO_ROOT / "colab" / "sarva_dharani_translations_batch.ipynb").read_text(encoding="utf-8"))
    nb_code = "\n".join("".join(c.get("source", [])) for c in nb_obj.get("cells", []))
    assert f'RELEASE_VERSION = "{rel_ver}"' in nb_code
    assert "hashlib.sha256()" in nb_code
    assert "m.isreg() or m.isdir()" in nb_code

