"""Unit tests for the MERIT-SPEC v2.0 Buddhist merit extraction pipeline, verifier & importer."""
from __future__ import annotations

import ast
import gzip
import json
import pathlib
import re
import sys

import pytest

REPO_ROOT = pathlib.Path(__file__).resolve().parents[2]
sys.path.insert(0, str(REPO_ROOT / "scripts"))
sys.path.insert(0, str(REPO_ROOT / "colab"))

import import_merits_from_colab as imc  # noqa: E402
import prepare_merits_candidates as pmc  # noqa: E402
import run_dual_model_merits as rdm  # noqa: E402
import verify_merits_gold_benchmark as vmgb  # noqa: E402


# ==============================================================================
# 1. Stage 1 — 三分科經 Zone Segmentation, Heading Classification & Genre Gate
# ==============================================================================

def test_score_cbeta_paragraphs_recalls_merit_passages_near_dharani() -> None:
    paragraphs = [
        ["h", "佛頂尊勝陀羅尼經"],
        ["t", "如是我聞，一時薄伽梵在室羅筏住誓多林給孤獨園，與大苾芻眾千二百五十人俱。"],
        ["d", "曩謨薄伽伐帝 怛賴路枳也 鉢羅底尾始瑟吒耶 沒馱耶 娑嚩訶"],
        ["t", "佛告帝釋言：「此呪名淨除一切惡道佛頂尊勝陀羅尼，能除一切罪業等障，能破一切穢惡道苦。若人能日日誦此陀羅尼二十一遍，捨身往生極樂世界，復增壽命，受勝快樂。」"],
        ["t", "爾時帝釋聞佛說已，歡喜奉行。"],
    ]
    res = pmc.score_cbeta_paragraphs(paragraphs, "佛頂尊勝陀羅尼經", cid="T19n0967", col="T", dharani_count=1)
    assert res["candidateQuality"] == "high"
    assert res["maxScore"] >= 10.0
    assert len(res["passages"]) >= 1
    assert res["passages"][0]["paraIndex"] == 3
    assert res["passages"][0]["reason"] == "near-dharani"
    assert res["passages"][0]["sourceRef"] == "T19n0967"
    assert res["passages"][0]["sourceLang"] == "lzh"
    assert "消业灭罪" in res["ruleTags"]
    assert "延寿愈病" in res["ruleTags"]
    assert "超度往生" in res["ruleTags"]


def test_score_cbeta_paragraphs_marks_lexicon_as_non_merit() -> None:
    paragraphs = [
        ["h", "梵語雜名"],
        ["t", "天 提嚩。日 阿儞底也。月 戰達羅。星 諾剎怛羅。雲 銘伽。風 嚩瑜。火 阿祇儞。水 婆儞。"],
    ]
    res = pmc.score_cbeta_paragraphs(paragraphs, "梵語雜名", cid="T54n2135", col="T")
    assert res["candidateQuality"] == "none"
    assert res["isNonMeritGenreHint"] is True
    assert res["ruleNonMeritGenre"] is True
    assert res["windows"] == []


def test_hard_non_merit_genre_never_bypassed_by_merit_keywords() -> None:
    # Even if Vinaya / Abhidharma / Chan Yulu mentions 受持/功德/利益, hard genre rule MUST block it
    for cid, col, title, body in [
        ("T22n1425", "T", "摩訶僧祇律", "若篤信善男子欲得五事利益者，當盡受持此律，五事功德利，世尊之所說。"),
        ("T26n1536", "T", "阿毘達磨集異門足論", "汝等皆應受持讀誦舍利子說集異法門，能得無量功德利益。"),
        ("X65n1277", "X", "高峰龍泉院因師集賢語錄", "又能令齋主所施之心滿足，果報遂圓，橫害不生，福祿延遠。"),
    ]:
        res = pmc.score_cbeta_paragraphs([["h", title], ["t", body]], title, cid=cid, col=col)
        assert res["ruleNonMeritGenre"] is True, f"Failed to block {cid} {title}"
        assert res["windows"] == []

    # Mahāyāna Bodhisattva-precept sūtras in T24 MUST be preserved!
    assert pmc.is_hard_non_merit_genre("T24n1484", "T", "梵網經") is False
    assert pmc.is_hard_non_merit_genre("T24n1488", "T", "優婆塞戒經") is False


def test_classify_heading_filters_translator_bylines_and_prefaces() -> None:
    assert pmc.classify_heading("No. 1153 [cf. No. 1154]", "大隨求陀羅尼經") == "catalog"
    assert pmc.classify_heading("開府儀同三司特進試鴻臚卿肅國公大興善寺三藏沙門不空奉詔譯", "大隨求陀羅尼經") == "translator"
    assert pmc.classify_heading("姚秦天竺三藏鳩摩羅什譯", "金剛般若波羅蜜經") == "translator"
    assert pmc.classify_heading("唐釋慧忠撰", "般若波羅蜜多心經") == "translator"
    assert pmc.classify_heading("如瑛編錄", "高峰龍泉院因師集賢語錄") == "translator"
    assert pmc.classify_heading("御製觀世音普門品經序", "妙法蓮華經") == "preface"
    assert pmc.classify_heading("妙法蓮華經弘傳序", "妙法蓮華經") == "preface"
    assert pmc.classify_heading("妙法蓮華經後序", "妙法蓮華經") == "preface"
    assert pmc.classify_heading("序品第一", "妙法蓮華經") == "chapter"
    assert pmc.classify_heading("觀世音菩薩普門品第二十五", "妙法蓮華經") == "chapter"
    assert pmc.classify_heading("囑累人天品第十三", "地藏菩薩本願經") == "chapter"
    assert pmc.classify_heading("普遍光明大隨求陀羅尼經卷下", "普遍光明大隨求陀羅尼經") == "fascicle"


def test_segment_cbeta_zones_handles_mid_sutra_preface_nidana_kalpa_unmarked_dharani_and_colophon() -> None:
    paras = [
        ["t", "No. 9999"],
        ["h", "御製某經序"],
        ["t", "朕惟如來演大乘教，世間善男子持誦佩服者其福德種種無盡。永樂九年六月日。"],
        ["h", "唐三藏沙門不空奉詔譯"],
        ["h", "序品第一"],
        ["t", "如是我聞。一時薄伽梵住大金剛須彌盧峯。"],
        ["t", "與無量無邊阿僧祇天龍藥叉眾俱，皆是一生補處。"],
        ["h", "正說品第二"],
        ["t", "若有善男子善女人，若纔聞此陀羅尼者，所有一切罪障悉皆消滅。"],
        ["t", "「安爾(一) 曼爾(二) 摩禰(三) 摩摩禰(四) 旨隷(五) 遮梨第(六)」"],
        ["t", "當用瞿摩夷塗小曼荼羅，安五賢瓶盛滿香水，取五色線結界法。"],
        ["t", "天阿蘇羅藥叉等，來聽法者應至心，擁護佛法使長存。"],
        ["h", "御製觀世音普門品經序"],
        ["t", "人能常以是經作觀，能滅一切諸苦，其功德不可思議。永樂九年五月初一日。"],
        ["h", "普門品第二十五"],
        ["t", "若有持是觀世音菩薩名者，設入大火，火不能燒。"],
        ["t", "爾時大眾聞佛所說，皆大歡喜，信受奉行。"],
        ["t", "願以此功德，普及於一切，我等與眾生，皆共成佛道。"],
        ["t", "Namaḥ sarvatathāgatānāṁ oṁ bhara bhara sambhara svāhā"],
    ]
    zoned = pmc.segment_cbeta_zones(paras, "測試大乘經")
    by_idx = {z["paraIndex"]: z for z in zoned}

    assert by_idx[0]["zone"] == "PARATEXT_PREFACE" and not by_idx[0]["include"]
    assert by_idx[2]["zone"] == "PARATEXT_PREFACE" and not by_idx[2]["include"]
    assert by_idx[6]["zone"] == "NIDANA_ASSEMBLY" and not by_idx[6]["include"]
    assert by_idx[8]["zone"] == "BODY_EXPOSITION" and by_idx[8]["include"]
    assert by_idx[8]["sectionHeading"] == "正說品第二"
    assert by_idx[9]["zone"] == "DHARANI_BLOCK" and not by_idx[9]["include"]
    assert by_idx[10]["zone"] == "RITUAL_KALPA" and not by_idx[10]["include"]
    assert by_idx[11]["zone"] == "PARATEXT_COLOPHON" and not by_idx[11]["include"]
    # Mid-sutra Ming preface MUST be excluded, while Ch.25 body resumes cleanly!
    assert by_idx[13]["zone"] == "PARATEXT_PREFACE" and not by_idx[13]["include"]
    assert by_idx[15]["include"] is True and by_idx[15]["sectionHeading"] == "普門品第二十五"
    assert by_idx[16]["zone"] == "PARATEXT_COLOPHON" and not by_idx[16]["include"]
    assert by_idx[17]["zone"] == "PARATEXT_COLOPHON" and not by_idx[17]["include"]
    assert by_idx[18]["zone"] == "DHARANI_BLOCK" and not by_idx[18]["include"]


# ==============================================================================
# 2. Stage 2 — Variant Folding, Canonical Slicing, Script Guard & Multi-Window
# ==============================================================================

def test_embedded_cjk_variant_folding_and_canonical_slicing() -> None:
    vmap = rdm.get_cjk_variant_map()
    assert len(vmap) >= 10000
    assert vmap["滅"] == vmap["灭"]
    assert vmap["隨"] == vmap["随"]
    assert vmap["呪"] == vmap["咒"]
    assert vmap["虗"] == vmap["虛"]
    assert vmap.get("地", "地") != vmap.get("德", "德")

    passages = [
        {
            "paraIndex": 36,
            "kind": "t",
            "zone": "BODY_EXPOSITION",
            "sourceRef": "T20n1153",
            "sourceLang": "lzh",
            "sectionHeading": "開府儀同三司……不空奉詔譯",
            "text": "若能依法書寫，身上帶持，所求皆得，求男得男、求女得女，懷胎安隱，漸增圓滿，產生安樂。",
        }
    ]
    # Simplified quote matches Traditional CBETA and returns EXACT Traditional canonical slice!
    hit = rdm.verify_quote_and_locate("若能依法书写，身上带持，所求皆得，求男得男、求女得女", passages, preferred_para_index=36)
    assert hit is not None
    assert hit["verified"] is True
    assert hit["paraIndex"] == 36
    assert hit["quote"] == "若能依法書寫，身上帶持，所求皆得，求男得男、求女得女"
    assert hit["quote"] in passages[0]["text"]
    assert hit["sectionHeading"] == ""  # Translator byline stripped!


def test_verify_quote_rejects_script_bleed_neg_para_dharani_and_ellipsis_splice() -> None:
    sa_passages = [
        {
            "paraIndex": 12,
            "kind": "t",
            "zone": "BODY_EXPOSITION",
            "sourceRef": "mahpratu.htm",
            "sourceLang": "sa-Latn",
            "text": "yaḥ kaścid imāṃ mahāpratisarāṃ dhāraṇīṃ dhārayati vācayati tasya sarvapāpakṣayo bhavati.",
        }
    ]
    # MITRA Chinese prompt-bleeding on Sanskrit passage MUST be rejected!
    assert rdm.verify_quote_and_locate("持诵此咒能净除五逆重罪，解脱三恶道苦", sa_passages) is None
    # Unaccented ASCII Sanskrit quote recovers canonical IAST slice!
    sa_hit = rdm.verify_quote_and_locate("yah kascid imam mahapratisaram dharanim dharayati vacayati", sa_passages)
    assert sa_hit is not None
    assert sa_hit["quote"] == "yaḥ kaścid imāṃ mahāpratisarāṃ dhāraṇīṃ dhārayati vācayati"

    # Synthetic paraIndex == -1 and kind == 'd' MUST ALWAYS be rejected!
    bad_passages = [
        {"paraIndex": -1, "kind": "t", "zone": "BODY_EXPOSITION", "sourceRef": "x", "sourceLang": "lzh",
         "text": "若有善男子善女人受持此經一切罪障悉皆消滅。"},
        {"paraIndex": 5, "kind": "d", "zone": "BODY_EXPOSITION", "sourceRef": "T20n1153", "sourceLang": "lzh",
         "text": "曩莫薩嚩怛他誐跢南唵跋囉跋囉娑嚩訶"},
    ]
    assert rdm.verify_quote_and_locate("若有善男子善女人受持此經一切罪障悉皆消滅", bad_passages) is None
    assert rdm.verify_quote_and_locate("曩莫薩嚩怛他誐跢南唵跋囉跋囉娑嚩訶", bad_passages) is None

    # Ellipsis splicing splits into independently verified contiguous canonical quotes!
    zh_passages = [
        {
            "paraIndex": 31,
            "kind": "t",
            "zone": "BODY_EXPOSITION",
            "sourceRef": "T20n1153",
            "sourceLang": "lzh",
            "text": "若有善男子善女人，若纔聞此陀羅尼者，所有一切罪障悉皆消滅。中間隔許多無關敘述。若能讀誦受持在心，火不能燒、刀不能害、毒不能中。",
        }
    ]
    hits = rdm.expand_and_verify_quote(
        {
            "paraIndex": 31,
            "practitionerCondition": "善男子善女人听闻读诵受持此陀罗尼",
            "explicitBenefit": "一切罪障消灭、火不能烧刀不能害毒不能中",
            "archetype": "DIRECT_ANUSAMSA",
            "quote": "若纔聞此陀羅尼者，所有一切罪障悉皆消滅……若能讀誦受持在心，火不能燒、刀不能害、毒不能中",
        },
        zh_passages,
    )
    assert len(hits) == 2
    assert all("……" not in h["quote"] and h["quote"] in zh_passages[0]["text"] for h in hits)


def test_merge_and_dedup_verified_quotes_keeps_longest_and_sorts_ascending() -> None:
    raw = [
        {"paraIndex": 43, "spanStart": 0, "spanEnd": 20, "quote": "彼善男子善女人，能摧一切魔障", "verified": True, "sourceRef": "T20n1153", "sourceLang": "lzh", "archetype": "DIRECT_ANUSAMSA"},
        {"paraIndex": 29, "spanStart": 10, "spanEnd": 28, "quote": "一切罪消滅，安樂諸有情", "verified": True, "sourceRef": "T20n1153", "sourceLang": "lzh", "archetype": "DIRECT_ANUSAMSA"},
        {"paraIndex": 29, "spanStart": 0, "spanEnd": 35, "quote": "若得纔聞此，隨求陀羅尼，一切罪消滅，安樂諸有情，解脫一切病。", "verified": True, "sourceRef": "T20n1153", "sourceLang": "lzh", "archetype": "DIRECT_ANUSAMSA"},
    ]
    merged = rdm.merge_and_dedup_verified_quotes(raw)
    assert len(merged) == 2
    assert [m["paraIndex"] for m in merged] == [29, 43]
    assert "解脫一切病" in merged[0]["quote"]


# ==============================================================================
# 3. Contract 1 Exporter & Importer Validation Gates
# ==============================================================================

def test_contract1_export_and_import_validation_roundtrip() -> None:
    recs = {
        "canon:T20n1153": {
            "id": "canon:T20n1153",
            "sourceKind": "cbeta-canon",
            "hasMerits": True,
            "summaryZh": "闻持书写佩戴灭一切罪障，火刀毒不侵、满愿除病、天龙守护",
            "bulletPointsZh": ["才闻即灭一切罪障", "依法书写佩戴求男得男、产生安乐"],
            "tags": ["消业灭罪", "息灾护身", "满愿成就"],
            "practiceConditionZh": "听闻、读诵受持、依法书写身上带持",
            "evidenceQuotes": [
                {
                    "paraIndex": 36,
                    "quote": "若能依法書寫，身上帶持，所求皆得",
                    "verified": True,
                    "sourceRef": "T20n1153",
                    "sourceLang": "lzh",
                    "archetype": "DIRECT_ANUSAMSA",
                    "sectionHeading": "正說品",
                }
            ],
            "model": "GLM-4.5-Air-UD-Q4_K_XL",
            "provenance": "llm-grounded",
            "specVersion": "2.0",
        },
        "canon:T26n1536": {
            "id": "canon:T26n1536",
            "sourceKind": "cbeta-canon",
            "hasMerits": False,
            "summaryZh": "",
            "bulletPointsZh": [],
            "tags": [],
            "evidenceQuotes": [],
            "model": "rule-filter",
            "provenance": "rule-non-merit-genre",
            "specVersion": "2.0",
        },
    }
    full_idx, patch = rdm.build_contract1_payloads(recs, models_used=["GLM-4.5-Air-UD-Q4_K_XL"])
    assert full_idx["version"] == "2.0.0"
    assert full_idx["specVersion"] == "2.0"
    assert patch["version"] == "2.0.0"
    assert set(patch["entries"].keys()) == {"canon:T20n1153"}
    assert "practiceConditionZh" not in full_idx["entries"]["canon:T26n1536"]

    summary = imc.validate_v2_artifacts(full_idx, patch, min_entries=2)
    assert summary["totalEntries"] == 2
    assert summary["withMerits"] == 1
    assert summary["negParaQuotes"] == 0

    # Tampering with paraIndex == -1 MUST fail import validation!
    bad_idx = json.loads(json.dumps(full_idx))
    bad_idx["entries"]["canon:T20n1153"]["evidenceQuotes"][0]["paraIndex"] = -1
    with pytest.raises(ValueError, match="paraIndex=-1"):
        imc.validate_v2_artifacts(bad_idx, patch, min_entries=2)

    # Tampering with legacy provenance `'llm-canonical-knowledge'` MUST fail validation!
    bad_prov = json.loads(json.dumps(full_idx))
    bad_prov["entries"]["canon:T20n1153"]["provenance"] = "llm-canonical-knowledge"
    with pytest.raises(ValueError, match="invalid provenance"):
        imc.validate_v2_artifacts(bad_prov, patch, min_entries=2)


def test_verify_merits_gold_benchmark_catches_leaks(tmp_path: pathlib.Path) -> None:
    # Build synthetic pilot index with a forbidden T20n1153 para[8] (EXC-01) leak and T26n1536 genre leak
    idx = {
        "version": "2.0.0",
        "specVersion": "2.0",
        "models": ["test-model"],
        "generatedAt": "2026-12-01T00:00:00Z",
        "entries": {
            "canon:T20n1153": {
                "hasMerits": True,
                "summaryZh": "测试摘要",
                "bulletPointsZh": ["要点"],
                "tags": ["消业灭罪"],
                "evidenceQuotes": [
                    {
                        "paraIndex": 8,
                        "quote": "與無量無邊不可說阿僧祇淨居天子眾俱。",
                        "verified": True,
                        "sourceRef": "T20n1153",
                        "sourceLang": "lzh",
                        "archetype": "DIRECT_ANUSAMSA",
                    }
                ],
                "model": "test-model",
                "provenance": "llm-grounded",
                "specVersion": "2.0",
            },
            "canon:T26n1536": {
                "hasMerits": True,
                "summaryZh": "错误论藏摘要",
                "bulletPointsZh": ["要点"],
                "tags": ["增长福慧"],
                "evidenceQuotes": [],
                "model": "test-model",
                "provenance": "llm-grounded",
                "specVersion": "2.0",
            },
            "mahapratisara-mahavidyarajni-complete": {
                "hasMerits": True,
                "summaryZh": "测试",
                "bulletPointsZh": ["要点"],
                "tags": ["消业灭罪"],
                "evidenceQuotes": [
                    {
                        "paraIndex": 375,
                        "quote": "yasya kasyacin mahabrahmana dharani",
                        "verified": True,
                        "sourceRef": "T20n1153",
                        "sourceLang": "sa-Latn",
                        "archetype": "DIRECT_ANUSAMSA",
                    }
                ],
                "model": "test-model",
                "provenance": "curated-llm-refined",
                "specVersion": "2.0",
            },
        },
    }
    gz_path = tmp_path / "pilot.json.gz"
    with gzip.open(gz_path, "wt", encoding="utf-8") as f:
        json.dump(idx, f, ensure_ascii=False)

    rep = vmgb.verify_index(gz_path, tmp_path, pilot_mode=True)
    assert rep["allPassed"] is False
    assert rep["gates"]["gate1_zeroForbiddenLeakage"]["pass"] is False
    assert rep["gates"]["gate1_zeroForbiddenLeakage"]["forbiddenHits"] >= 2
    assert rep["gates"]["gate3_curatedCbetaParity"]["pass"] is False


# ==============================================================================
# 4. Existing Colab Notebook Integrity Test (Preserved Untouched)
# ==============================================================================

def test_colab_notebook_valid_json_gpu_and_python_syntax() -> None:
    nb_path = REPO_ROOT / "colab" / "sarva_dharani_merits_batch_extractor.ipynb"
    assert nb_path.exists()
    nb = json.loads(nb_path.read_text("utf-8"))
    assert nb["nbformat"] == 4
    assert nb["metadata"].get("accelerator") == "GPU"

    code_sources = []
    for cell in nb["cells"]:
        if cell["cell_type"] != "code":
            continue
        src = "".join(cell["source"])
        code_sources.append(src)
        cleaned = "\n".join(
            ((ln[: len(ln) - len(ln.lstrip())] + "pass") if ln.lstrip().startswith("!") else ln)
            for ln in src.splitlines()
        )
        cleaned = re.sub(r"^await ", "_res = ", cleaned, flags=re.M)
        ast.parse(cleaned)

    joined = "\n".join(code_sources)
    assert "mitra-qwen35-it" in joined
    assert "enable_thinking" in joined
    assert "json_schema" in joined
    assert "merits-index-v1.json.gz" in joined
