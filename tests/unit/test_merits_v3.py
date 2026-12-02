"""
tests/unit/test_merits_v3.py

Offline end-to-end unit & integration tests for MERIT-SPEC v3.0:
  - Stage-0 sentence-indexed chunk builder (`scripts/prepare_merits_v3.py`)
  - Lossless Ext-B Unicode (`𠑘`) verbatim slicing
  - 3-Stage GPU runner (`colab/run_merits_v3.py`) against a local mock OpenAI HTTP server
  - Merger (`scripts/merge_merits_v3.py`), importer (`scripts/import_merits_from_colab.py`),
    and Gold Benchmark Verifier (`scripts/verify_merits_gold_benchmark.py`).
"""
from __future__ import annotations

import gzip
import http.server
import json
import pathlib
import re
import sys
import threading
from typing import Any

import pytest

REPO_ROOT = pathlib.Path(__file__).resolve().parents[2]
for p in (REPO_ROOT / "scripts", REPO_ROOT / "colab"):
    if str(p) not in sys.path:
        sys.path.insert(0, str(p))

import import_merits_from_colab as imc  # noqa: E402
import merge_merits_v3 as mm3  # noqa: E402
import prepare_merits_v3 as pm3  # noqa: E402
import run_merits_v3 as rm3  # noqa: E402
import verify_merits_gold_benchmark as vmgb  # noqa: E402

CANON_DIR = pathlib.Path("/home/antigravity/.cache/sarva-canon/canon")


def test_lossless_sentence_slicing_preserves_ext_b_unicode() -> None:
    sample = (
        "佛告藥王軍：「世間凡夫無智不信，常生𠑘倒。"
        "若有智者宿植善根，而得值遇百千酤胝諸佛世尊，得聞如是僧伽吒法而生信解，如是之人即為諸佛之所護念！」"
    )
    sents = pm3.split_paragraph_sentences(sample, is_zh=True)
    assert len(sents) == 2
    for s in sents:
        assert sample[s["start"]:s["end"]] == s["text"]
    # Select only sentence 1 (positive merit/rarity exhortation, skipping sentence 0!)
    res = pm3.slice_verbatim_from_sentences(sample, sents, [1])
    assert res is not None
    quote, start, end = res
    assert quote == sample[start:end]
    assert quote.startswith("若有智者宿植善根")
    assert "凡夫無智" not in quote
    # Verify Ext-B character 𠑘 survives intact when selecting [0, 1]
    res_all = pm3.slice_verbatim_from_sentences(sample, sents, [0, 1])
    assert res_all is not None
    assert "𠑘" in res_all[0]
    assert res_all[0] == sample


@pytest.mark.skipif(not (CANON_DIR / "cbeta/A/A114n1504.json.gz").exists(), reason="Local CBETA cache absent")
def test_stage0_zero_omission_on_a114n1504_and_t20n1153() -> None:
    a114 = json.loads(gzip.decompress((CANON_DIR / "cbeta/A/A114n1504.json.gz").read_bytes()))
    built = pm3.build_v3_cbeta_chunks(a114["paragraphs"], a114.get("title") or "佛說大乘僧伽吒法義經", "A114n1504", "A")
    assert built["ruleNonMeritGenre"] is False
    assert built["scanMode"] == "full-body-100pct"
    chunk_paras = {
        p["paraIndex"]: p
        for ch in built["chunks"]
        for p in ch["paragraphs"]
    }
    # ALL 6 user-screenshot paragraphs MUST be present verbatim
    for req_p in (50, 51, 53, 54, 59, 60):
        assert req_p in chunk_paras, f"A114n1504 p[{req_p}] missing from v3 chunks!"
        raw_text = a114["paragraphs"][req_p][1]
        for s in chunk_paras[req_p]["sentences"]:
            assert raw_text[s["start"]:s["end"]] == s["text"]

    # T20n1153: Nidana p[5..28] & raw dharani blocks stay excluded while body merits stay 100% covered
    t1153 = json.loads(gzip.decompress((CANON_DIR / "cbeta/T/T20n1153.json.gz").read_bytes()))
    b1153 = pm3.build_v3_cbeta_chunks(t1153["paragraphs"], t1153.get("title") or "普遍光明清淨熾盛如意寶印心無能勝大明王大隨求陀羅尼經", "T20n1153", "T")
    p1153 = {p["paraIndex"] for ch in b1153["chunks"] for p in ch["paragraphs"]}
    assert not (p1153 & set(range(5, 29))), "T20n1153 Nidana must stay excluded"
    for core_p in (29, 31, 34, 36, 43, 44, 60, 63, 64):
        assert core_p in p1153, f"T20n1153 core merit p[{core_p}] missing"
    # Verify non-merit control T26n1536 is deterministically skipped
    t1536 = json.loads(gzip.decompress((CANON_DIR / "cbeta/T/T26n1536.json.gz").read_bytes()))
    b1536 = pm3.build_v3_cbeta_chunks(t1536["paragraphs"], t1536.get("title") or "阿毘達磨集異門足論", "T26n1536", "T")
    assert b1536["ruleNonMeritGenre"] is True
    assert b1536["chunks"] == []


def test_full_3stage_runner_mock_http_and_merge_pipeline(tmp_path: pathlib.Path) -> None:
    # Build synthetic mini CBETA corpus (1 multi-object sutra + 1 non-merit abhidharma control)
    canon_dir = tmp_path / "canon"
    (canon_dir / "cbeta" / "T").mkdir(parents=True)

    paras_sutra = [
        ["h", "佛說測試功德陀羅尼經"],
        ["t", "如是我聞，一時佛在王舍城。"],
        [
            "t",
            "爾時世尊告諸比丘：「若有善男子聽聞受持讀誦書寫此經一四句偈，所得福德勝以三千世界七寶布施！又若有眾生能持此大陀羅尼神咒，一經於耳一切重罪悉皆消滅，諸佛𠑘護念不退轉。」",
        ],
        ["d", "namo ratna-trayaya om svaha"],
        ["t", "若復有人稱念藥師琉璃光如來名號，一切病苦悉皆除愈，得無量壽命！"],
        ["t", "時諸外道心生瞋恚，默然而住。"],
    ]
    (canon_dir / "cbeta" / "T" / "T99n9999.json.gz").write_bytes(
        gzip.compress(json.dumps({"titleZh": "佛說測試功德陀羅尼經", "paragraphs": paras_sutra}, ensure_ascii=False).encode("utf-8"))
    )

    # Build Stage-0 input JSONL.gz
    built = pm3.build_v3_cbeta_chunks(paras_sutra, "佛說測試功德陀羅尼經", "T99n9999", "T")
    rec_sutra = {
        "id": "canon:T99n9999",
        "rawId": "T99n9999",
        "collection": "T",
        "tier": 0,
        "titleZh": "佛說測試功德陀羅尼經",
        "dharaniCount": 1,
        "ruleNonMeritGenre": False,
        "scanMode": built["scanMode"],
        "chunks": built["chunks"],
    }
    rec_ctrl = {
        "id": "canon:T26n1536",
        "rawId": "T26n1536",
        "collection": "T",
        "tier": 0,
        "titleZh": "阿毘達磨集異門足論",
        "dharaniCount": 0,
        "ruleNonMeritGenre": True,
        "scanMode": "rule-non-merit-genre",
        "chunks": [],
    }
    inp_gz = tmp_path / "stage0.jsonl.gz"
    with gzip.open(inp_gz, "wt", encoding="utf-8") as f:
        f.write(json.dumps(rec_sutra, ensure_ascii=False) + "\n")
        f.write(json.dumps(rec_ctrl, ensure_ascii=False) + "\n")

    # Local mock OpenAI server exercising Stage 1, Stage 2 Auditor, and Stage 3 Synthesis
    call_counts = {"stage1": 0, "stage2": 0, "stage3": 0}

    class MockHandler(http.server.BaseHTTPRequestHandler):
        def log_message(self, format: str, *args: Any) -> None:
            return

        def do_POST(self) -> None:
            length = int(self.headers.get("Content-Length", "0"))
            body = json.loads(self.rfile.read(length).decode("utf-8"))
            sys_msg = body["messages"][0]["content"]
            usr_msg = body["messages"][1]["content"]

            if "MERIT-SPEC v3.0 精审关" in sys_msg:
                call_counts["stage2"] += 1
                # Drop p[5] (pure narrative false positive), refine p[2] sent 1 to DHARANI, keep BUDDHA_NAME
                decisions = []
                for m in re.finditer(r"\[idx=(\d+) \| 段#(\d+)", usr_msg):
                    idx = int(m.group(1))
                    pidx = int(m.group(2))
                    if pidx == 5:
                        decisions.append({"idx": idx, "keep": False})
                    elif pidx == 4:
                        decisions.append({"idx": idx, "keep": True, "obj": "BUDDHA_NAME", "objName": "药师如来名号", "arch": "DIRECT_ANUSAMSA"})
                    else:
                        decisions.append({"idx": idx, "keep": True})
                content = json.dumps({"decisions": decisions}, ensure_ascii=False)
            elif "佛典功德利益总编专家" in sys_msg:
                call_counts["stage3"] += 1
                content = json.dumps({
                    "hasMerits": True,
                    "summaryZh": "受持此经胜七宝布施，持咒灭重罪，称药师名除病延寿",
                    "bulletPointsZh": [
                        "听闻受持书写四句偈福德胜三千世界七宝布施",
                        "持大陀罗尼神咒一经于耳灭一切重罪获诸佛护念",
                        "称念药师如来名号病苦除愈得无量寿",
                    ],
                    "tags": ["消业灭罪", "延寿愈病", "增长福慧"],
                    "practiceConditionZh": "听闻、受持读诵书写经典、持诵陀罗尼、称念名号",
                    "meritsByObject": {
                        "SUTRA": "受持书写四句偈福德胜七宝布施",
                        "DHARANI": "一经于耳悉灭重罪并获诸佛护念",
                        "BUDDHA_NAME": "称念药师如来名号除病苦延寿命",
                    },
                }, ensure_ascii=False)
            else:
                call_counts["stage1"] += 1
                # Stage 1: emit 2 distinct objects on p[2] (SUTRA + DHARANI), 1 on p[4] (BUDDHA_NAME), and 1 false positive on p[5]
                items = [
                    {"p": 2, "s": [0, 0], "obj": "SUTRA", "objName": "测试功德经四句偈", "arch": "COMPARATIVE_MERIT", "cond": "听闻受持四句偈", "ben": "福德胜七宝布施"},
                    {"p": 2, "s": [1, 1], "obj": "DHARANI", "objName": "大陀罗尼神咒", "arch": "CONTACT_EFFICACY", "cond": "一经于耳持咒", "ben": "重罪悉灭诸佛护念"},
                    {"p": 4, "s": [0, 0], "obj": "BUDDHA_NAME", "objName": "药师如来名号", "arch": "DIRECT_ANUSAMSA", "cond": "称念名号", "ben": "病苦除愈延寿"},
                    {"p": 5, "s": [0, 0], "obj": "SUTRA", "objName": "误报测试", "arch": "PRAISE_EXCELLENCE", "cond": "", "ben": ""},
                ]
                content = json.dumps({"items": items}, ensure_ascii=False)

            resp = json.dumps({"choices": [{"message": {"content": content}}]}, ensure_ascii=False).encode("utf-8")
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(resp)))
            self.end_headers()
            self.wfile.write(resp)

    srv = http.server.ThreadingHTTPServer(("127.0.0.1", 0), MockHandler)
    port = srv.server_address[1]
    t = threading.Thread(target=srv.serve_forever, daemon=True)
    t.start()

    results_jsonl = tmp_path / "results_v3.jsonl"
    try:
        rc = rm3.main([
            "--input", str(inp_gz),
            "--canon-dir", str(canon_dir),
            "--results-jsonl", str(results_jsonl),
            "--base-url", f"http://127.0.0.1:{port}",
            "--slots", "4",
            "--sutra-workers", "2",
        ])
        assert rc == 0
        # Verify lossless resume: second run should process 0 new items!
        before_stage1 = call_counts["stage1"]
        rc2 = rm3.main([
            "--input", str(inp_gz),
            "--canon-dir", str(canon_dir),
            "--results-jsonl", str(results_jsonl),
            "--base-url", f"http://127.0.0.1:{port}",
            "--slots", "4",
        ])
        assert rc2 == 0
        assert call_counts["stage1"] == before_stage1
    finally:
        srv.shutdown()
        srv.server_close()

    rows = [json.loads(line) for line in results_jsonl.read_text(encoding="utf-8").splitlines() if line.strip()]
    by_id = {r["id"]: r for r in rows}
    assert set(by_id.keys()) == {"canon:T99n9999", "canon:T26n1536"}

    # Non-merit control stays empty
    assert by_id["canon:T26n1536"]["hasMerits"] is False
    assert by_id["canon:T26n1536"]["provenance"] == "rule-non-merit-genre"

    # Multi-object sutra: p[5] dropped by Stage 2, p[2] has BOTH SUTRA & DHARANI (with Ext-B 𠑘 intact!), p[4] has BUDDHA_NAME
    s = by_id["canon:T99n9999"]
    assert s["hasMerits"] is True
    assert s["specVersion"] == "3.0"
    quotes = s["evidenceQuotes"]
    assert len(quotes) == 3
    assert all(q["paraIndex"] != 5 for q in quotes), "Stage-2 auditor should have dropped p[5]"
    assert [q["targetObject"] for q in quotes] == ["SUTRA", "DHARANI", "BUDDHA_NAME"]
    assert "𠑘" in quotes[1]["quote"]
    assert quotes[1]["quote"] in paras_sutra[2][1]
    assert set(s["meritsByObject"].keys()) == {"SUTRA", "DHARANI", "BUDDHA_NAME"}
    assert s["meritsByObject"]["DHARANI"]["labelZh"] == "赞叹陀罗尼"

    # Merge into base v2 index & validate curated full-mirror propagation + Contract 1 v3 schema
    base_index = {
        "version": "2.0.0",
        "specVersion": "2.0",
        "models": ["old-v2-model"],
        "generatedAt": "2026-12-01T00:00:00Z",
        "entries": {
            "canon:T99n9999": {
                "hasMerits": True,
                "summaryZh": "旧版摘要",
                "bulletPointsZh": ["旧要点"],
                "tags": ["增长福慧"],
                "practiceConditionZh": "",
                "evidenceQuotes": [
                    {"paraIndex": 2, "quote": "所得福德勝以三千世界七寶布施", "verified": True, "sourceRef": "T99n9999", "sourceLang": "lzh", "archetype": "COMPARATIVE_MERIT"}
                ],
                "model": "old-v2-model",
                "provenance": "llm-grounded",
                "specVersion": "2.0",
            },
            "curated-mirror-test": {
                "hasMerits": True,
                "summaryZh": "旧版摘要",
                "bulletPointsZh": ["旧要点"],
                "tags": ["增长福慧"],
                "practiceConditionZh": "",
                "evidenceQuotes": [
                    {"paraIndex": 2, "quote": "所得福德勝以三千世界七寶布施", "verified": True, "sourceRef": "T99n9999", "sourceLang": "lzh", "archetype": "COMPARATIVE_MERIT"}
                ],
                "model": "old-v2-model",
                "provenance": "curated-llm-refined",
                "specVersion": "2.0",
            },
            "canon:T26n1536": {
                "hasMerits": False,
                "summaryZh": "",
                "bulletPointsZh": [],
                "tags": [],
                "practiceConditionZh": "",
                "evidenceQuotes": [],
                "model": "rule-filter",
                "provenance": "rule-non-merit-genre",
                "specVersion": "2.0",
            },
        },
    }

    merged_idx, patch, stats = mm3.merge_v3_into_index(base_index, rows, canon_dir)
    assert merged_idx["version"] == "3.0.0"
    assert merged_idx["specVersion"] == "3.0"
    assert stats["propagatedFullMirrors"] == 1
    assert merged_idx["entries"]["curated-mirror-test"]["specVersion"] == "3.0"
    assert merged_idx["entries"]["curated-mirror-test"]["provenance"] == "curated-llm-refined"
    assert len(merged_idx["entries"]["curated-mirror-test"]["evidenceQuotes"]) == 3
    assert set(merged_idx["entries"]["curated-mirror-test"]["meritsByObject"].keys()) == {"SUTRA", "DHARANI", "BUDDHA_NAME"}

    # Contract 1 importer validation passes cleanly on v3!
    val = imc.validate_v2_artifacts(merged_idx, patch, min_entries=3)
    assert val["totalEntries"] == 3
    assert val["totalQuotes"] == 6

    # Rejects invalid targetObject
    bad_idx = json.loads(json.dumps(merged_idx))
    bad_idx["entries"]["canon:T99n9999"]["evidenceQuotes"][0]["targetObject"] = "INVALID_OBJ"
    with pytest.raises(ValueError, match="invalid targetObject"):
        imc.validate_v2_artifacts(bad_idx, patch, min_entries=3)


def test_sharding_partition_is_disjoint_and_complete(tmp_path: pathlib.Path) -> None:
    canon_dir = tmp_path / "canon"
    canon_dir.mkdir(parents=True)
    inp_gz = tmp_path / "stage0_shard.jsonl.gz"
    all_ids = [f"canon:T99n{i:04d}" for i in range(6)]
    with gzip.open(inp_gz, "wt", encoding="utf-8") as f:
        for cid in all_ids:
            f.write(
                json.dumps(
                    {
                        "id": cid,
                        "rawId": cid.split(":")[1],
                        "collection": "T",
                        "tier": 0,
                        "titleZh": "阿毘達磨集異門足論",
                        "dharaniCount": 0,
                        "ruleNonMeritGenre": True,
                        "scanMode": "rule-non-merit-genre",
                        "chunks": [],
                    },
                    ensure_ascii=False,
                )
                + "\n"
            )

    out0 = tmp_path / "s0.jsonl"
    out1 = tmp_path / "s1.jsonl"
    assert rm3.main(["--input", str(inp_gz), "--canon-dir", str(canon_dir), "--results-jsonl", str(out0), "--base-url", "http://127.0.0.1:1", "--shard", "0/2"]) == 0
    assert rm3.main(["--input", str(inp_gz), "--canon-dir", str(canon_dir), "--results-jsonl", str(out1), "--base-url", "http://127.0.0.1:1", "--shard", "1/2"]) == 0

    ids0 = {json.loads(l)["id"] for l in out0.read_text(encoding="utf-8").splitlines() if l.strip()}
    ids1 = {json.loads(l)["id"] for l in out1.read_text(encoding="utf-8").splitlines() if l.strip()}
    assert ids0.isdisjoint(ids1)
    assert len(ids0) == 3 and len(ids1) == 3
    assert (ids0 | ids1) == set(all_ids)

