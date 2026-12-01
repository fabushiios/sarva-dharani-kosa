"""Unit tests for the Buddhist merit candidate recall engine & Colab notebook generator."""
from __future__ import annotations

import ast
import json
import pathlib
import re
import sys

REPO_ROOT = pathlib.Path(__file__).resolve().parents[2]
sys.path.insert(0, str(REPO_ROOT / "scripts"))

import prepare_merits_candidates as pmc  # noqa: E402


def test_score_cbeta_paragraphs_recalls_merit_passages_near_dharani() -> None:
    paragraphs = [
        ["h", "佛頂尊勝陀羅尼經"],
        ["t", "如是我聞，一時薄伽梵在室羅筏住誓多林給孤獨園，與大苾芻眾千二百五十人俱。"],
        ["d", "曩謨薄伽伐帝 怛賴路枳也 鉢羅底尾始瑟吒耶 沒馱耶 娑嚩訶"],
        ["t", "佛告帝釋言：「此呪名淨除一切惡道佛頂尊勝陀羅尼，能除一切罪業等障，能破一切穢惡道苦。若人能日日誦此陀羅尼二十一遍，捨身往生極樂世界，復增壽命，受勝快樂。」"],
        ["t", "爾時帝釋聞佛說已，歡喜奉行。"],
    ]
    res = pmc.score_cbeta_paragraphs(paragraphs, "佛頂尊勝陀羅尼經")
    assert res["candidateQuality"] == "high"
    assert res["maxScore"] >= 10.0
    assert len(res["passages"]) >= 1
    assert res["passages"][0]["paraIndex"] == 3
    assert res["passages"][0]["reason"] == "near-dharani"
    assert "消业灭罪" in res["ruleTags"]
    assert "延寿愈病" in res["ruleTags"]
    assert "超度往生" in res["ruleTags"]


def test_score_cbeta_paragraphs_marks_lexicon_as_non_merit() -> None:
    paragraphs = [
        ["h", "梵語雜名"],
        ["t", "天 提嚩。日 阿儞底也。月 戰達羅。星 諾剎怛羅。雲 銘伽。風 嚩瑜。火 阿祇儞。水 婆儞。"],
    ]
    res = pmc.score_cbeta_paragraphs(paragraphs, "梵語雜名")
    assert res["candidateQuality"] == "none"
    assert res["isNonMeritGenreHint"] is True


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
