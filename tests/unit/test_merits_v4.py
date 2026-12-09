"""
tests/unit/test_merits_v4.py

Offline end-to-end unit & integration tests for MERIT-SPEC v4.0:
  - Stage-0 POST_COLOPHON lockup fix (`T01n0026` & `T14n0501`)
  - Zero giant-sutra chunk cap (`T10n0279` uncapped broad-recall)
  - Micro-chunking + mega-paragraph sentence overlap + bidirectional context
  - Non-Buddhist genre exclusions (`T54n2140..2144`, `F29n1098..1099`, `B28n0158`)
  - Deterministic Omission Radar (all 4 detectors: LIST_TRUNCATED, BOUNDARY_GAP, ZERO_HIT_*, DROPPED_PARA)
  - Full 4-stage mock OpenAI HTTP runner (`colab/run_merits_v4.py`) including Stage 1.5 Recall Rescue & Uncut Stage 2
  - LPT-balanced sharding, merge (`scripts/merge_merits_v4.py`), and Gate-5 verifier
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
import merge_merits_v4 as mm4  # noqa: E402
import prepare_merits_v3 as pm3  # noqa: E402
import prepare_merits_v4 as pm4  # noqa: E402
import run_merits_v4 as rm4  # noqa: E402
import verify_merits_gold_benchmark as vmgb  # noqa: E402

CANON_DIR = pathlib.Path("/home/antigravity/.cache/sarva-canon/canon")


def test_post_colophon_no_permanent_lockup_on_mid_sutra_departure_and_anthology() -> None:
    # Mimics T14n0501 (mid-story 作禮而去) and T01n0026 (multi-sutra anthology)
    paras = [
        ["h", "測試多經合集"],
        ["h", "唐三藏沙門不空奉詔譯"],
        ["t", "如是我聞，一時佛在舍衛國。"],
        ["t", "佛告比丘：若有善男子受持讀誦此經，一切罪障悉皆消滅。"],
        ["t", "龍王聞已，為佛作禮而去。"],  # Mid-story departure MUST NOT lock subsequent paras!
        ["t", "佛復說沙曷比丘功德微妙，聞者得無量福德，皆獲安樂。"],
        ["t", "爾時大眾聞佛所說，皆大歡喜，信受奉行。"],  # Sub-sutra #1 closing
        ["h", "（二）第二經"],
        ["t", "如是我聞，一時佛在王舍城。"],
        ["t", "佛告阿難：稱念彼佛名號者，即得往生淨土，永離惡趣。"],
        ["t", "時諸大眾，聞佛所說，皆大歡喜，信受奉行。"],
    ]
    zoned = pm4.segment_cbeta_zones_v4(paras, "測試多經合集")
    by_p = {z["paraIndex"]: z for z in zoned}
    assert by_p[3]["include"] is True
    assert by_p[5]["include"] is True, "Mid-story 作禮而去 must NOT lock subsequent body para[5]!"
    assert by_p[6]["include"] is False and by_p[6]["zone"] == "PARATEXT_COLOPHON"
    assert by_p[9]["include"] is True, "Sub-sutra #2 body para[9] MUST stay included after sub-sutra #1 closing!"
    assert by_p[10]["include"] is False


def test_non_buddhist_exclusions_and_byline_strictness() -> None:
    for cid in pm4.NON_BUDDHIST_EXCLUDED_IDS:
        assert pm4.is_hard_non_merit_genre_v4(cid, cid[0], "某典籍") is True
    assert mm4.is_byline_heading_strict("開府儀同三司特進試鴻臚卿肅國公大興善寺三藏沙門不空奉詔譯") is True
    assert mm4.is_byline_heading_strict("曹魏代失譯人名") is True
    assert mm4.is_byline_heading_strict("觀世音菩薩普門品第二十五") is False
    assert mm4.is_byline_heading_strict("法師功德品第十九") is False


@pytest.mark.skipif(not (CANON_DIR / "cbeta/T/T01n0026.json.gz").exists(), reason="Local CBETA cache absent")
def test_real_cbeta_post_colophon_and_giant_sutra_fixes() -> None:
    # 1. T14n0501: p=10 and p=11 MUST be included (v3 killed p=9..15!)
    d501 = json.loads(gzip.decompress((CANON_DIR / "cbeta/T/T14n0501.json.gz").read_bytes()))
    z501 = {z["paraIndex"]: z for z in pm4.segment_cbeta_zones_v4(d501["paragraphs"], d501.get("title", ""))}
    assert z501[10]["include"] is True and z501[11]["include"] is True

    # 2. T01n0026 (中阿含經): v3 killed 1,859 paragraphs via POST_COLOPHON; v4 must keep > 5,500 body paragraphs!
    d26 = json.loads(gzip.decompress((CANON_DIR / "cbeta/T/T01n0026.json.gz").read_bytes()))
    z26 = pm4.segment_cbeta_zones_v4(d26["paragraphs"], d26.get("title", ""))
    col_cnt = sum(1 for z in z26 if z["zone"] == "PARATEXT_COLOPHON")
    inc_cnt = sum(1 for z in z26 if z["include"])
    assert inc_cnt > 5000, f"Expected >5000 included body paras in T01n0026, got {inc_cnt} (colophon={col_cnt})"

    # 3. T10n0279 (華嚴經): v3 capped at 60 chunks (285/3144 paras); v4 must be uncapped (> 300 chunks!)
    d279 = json.loads(gzip.decompress((CANON_DIR / "cbeta/T/T10n0279.json.gz").read_bytes()))
    b279 = pm4.build_v4_cbeta_chunks(d279["paragraphs"], d279.get("title", "大方廣佛華嚴經"), "T10n0279", "T")
    assert b279["scanMode"] == "broad-recall-uncapped"
    assert len(b279["chunks"]) > 300


def test_omission_radar_catches_all_4_defect_classes() -> None:
    p_list = (
        "「世尊！若諸人天，誦持大悲心呪者，得十五種善生，不受十五種惡死也。"
        "其惡死者：一者，不令其飢餓困苦死。二者，不為枷禁杖楚死。三者，不為怨家讐對死。"
        "誦持大悲神呪者，不被如是十五種惡死也。"
    )
    p_tail = (
        "若昔人中，曾聞世尊藥師琉璃光如來名號，由此善因，今復憶念，至心歸依。"
        "以佛神力，眾苦解脫，諸根聰利，智慧多聞，破無明㲉，竭煩惱河，解脫一切生老病死憂悲苦惱。"
    )
    p_vow = "「『設我得佛，國有地獄、餓鬼、畜生者，不取正覺。"
    p_dropped = "若有善男子受持此經，功德不可思議。"

    reg = {}
    for pidx, txt in [(50, p_list), (24, p_tail), (32, p_vow), (99, p_dropped)]:
        reg[pidx] = {
            "paraIndex": pidx,
            "sectionHeading": "",
            "zone": "BODY_EXPOSITION",
            "rawText": txt,
            "sentences": pm3.split_paragraph_sentences(txt, is_zh=True),
        }

    # Simulate Stage-1 misses: p=50 only extracted s0 and s4 (skipping s1..s3!); p=24 only extracted s0 (skipping s1!); p=32 zero-hit; p=99 dropped!
    s1_quotes = [
        {"paraIndex": 50, "_sids": [0], "archetype": "DIRECT_ANUSAMSA"},
        {"paraIndex": 50, "_sids": [4], "archetype": "DIRECT_ANUSAMSA"},
        {"paraIndex": 24, "_sids": [0], "archetype": "DIRECT_ANUSAMSA"},
    ]
    seen_paras = {50, 24, 32}

    flagged = rm4.detect_omission_candidates(reg, s1_quotes, seen_paras, source_lang="lzh")
    by_p = {f["paraIndex"]: f["reasons"] for f in flagged}
    assert 50 in by_p and any("LIST_TRUNCATED" in r or "MIDDLE_GAP" in r for r in by_p[50])
    assert 24 in by_p and any("TAIL_TRUNCATED" in r for r in by_p[24])
    assert 32 in by_p and any("ZERO_HIT_VOW" in r for r in by_p[32])
    assert 99 in by_p and "DROPPED_PARA" in by_p[99]


def test_full_4stage_runner_with_radar_rescue_and_merge(tmp_path: pathlib.Path) -> None:
    canon_dir = tmp_path / "canon"
    (canon_dir / "cbeta" / "T").mkdir(parents=True)

    paras = [
        ["h", "佛說測試四階功德經"],
        ["h", "唐三藏沙門不空奉詔譯"],
        ["t", "如是我聞，一時佛在王舍城。"],
        [
            "t",
            "「若諸人天誦持此神呪者，得三種善生。一者常逢善王。二者常生善國。三者龍天擁護。誦持此呪者得如是三種善生。」",
        ],
        [
            "t",
            "「第一大願：願我來世得阿耨多羅三藐三菩提時，令一切有情皆獲安樂，離諸苦惱。」",
        ],
        ["t", "時諸外道默然而住。"],
    ]
    (canon_dir / "cbeta" / "T" / "T99n9998.json.gz").write_bytes(
        gzip.compress(json.dumps({"title": "佛說測試四階功德經", "paragraphs": paras}, ensure_ascii=False).encode("utf-8"))
    )
    (canon_dir / "catalog.json.gz").write_bytes(
        gzip.compress(json.dumps([{"id": "T99n9998", "collection": "T", "title": "佛說測試四階功德經"}]).encode("utf-8"))
    )

    built = pm4.build_v4_cbeta_chunks(paras, "佛說測試四階功德經", "T99n9998", "T")
    rec = {
        "id": "canon:T99n9998",
        "rawId": "T99n9998",
        "sourceKind": "cbeta",
        "sourceLang": "lzh",
        "collection": "T",
        "tier": 0,
        "titleZh": "佛說測試四階功德經",
        "dharaniCount": 1,
        "ruleNonMeritGenre": False,
        "scanMode": built["scanMode"],
        "chunks": built["chunks"],
    }
    inp_gz = tmp_path / "stage0_v4.jsonl.gz"
    with gzip.open(inp_gz, "wt", encoding="utf-8") as f:
        f.write(json.dumps(rec, ensure_ascii=False) + "\n")

    calls = {"s1": 0, "s15": 0, "s2": 0, "s3": 0}

    class MockHandler(http.server.BaseHTTPRequestHandler):
        def log_message(self, format: str, *args: Any) -> None:
            return

        def do_POST(self) -> None:
            length = int(self.headers.get("Content-Length", "0"))
            body = json.loads(self.rfile.read(length).decode("utf-8"))
            sys_msg = body["messages"][0]["content"]
            usr_msg = body["messages"][1]["content"]

            if "漏句雷达复核专员" in sys_msg:
                calls["s15"] += 1
                # Rescue full p=3 list [0,4] and missed vow p=4 [0,0]!
                content = json.dumps({
                    "v": [
                        {"p": 3, "spans": [{"s": [0, 4], "obj": "DHARANI", "name": "测试神咒", "arch": "ENUMERATED_LIST"}]},
                        {"p": 4, "spans": [{"s": [0, 0], "obj": "BUDDHA_NAME", "name": "本经世尊本愿", "arch": "BODHISATTVA_VOW_BENEFIT"}]},
                    ]
                }, ensure_ascii=False)
            elif "权威终审专家" in sys_msg:
                calls["s2"] += 1
                decs = []
                for m in re.finditer(r"\[idx=(\d+) \| 段#(\d+)", usr_msg):
                    idx, pidx = int(m.group(1)), int(m.group(2))
                    if pidx == 5:
                        decs.append({"idx": idx, "keep": False})
                    else:
                        decs.append({"idx": idx, "keep": True})
                content = json.dumps({"decisions": decs}, ensure_ascii=False)
            elif "总编专家" in sys_msg:
                calls["s3"] += 1
                content = json.dumps({
                    "hasMerits": True,
                    "summaryZh": "诵持此神咒得三种善生，如来大愿令众生离苦安乐",
                    "bulletPointsZh": ["诵持神咒常逢善王善国获龙天拥护", "如来第一大愿令一切有情离苦安乐"],
                    "tags": ["息灾护身", "增长福慧"],
                    "practiceConditionZh": "至诚诵持神咒",
                    "meritsByObject": {
                        "DHARANI": "诵持神咒得三种善生与龙天拥护",
                        "BUDDHA_NAME": "第一大愿令有情离苦安乐",
                    },
                }, ensure_ascii=False)
            else:
                calls["s1"] += 1
                # Simulate Stage-1 intentionally missing middle of p=3 (only s0 & s4) AND missing p=4 vow!
                content = json.dumps({
                    "v": [
                        {"p": 3, "r": "M", "spans": [{"s": [0, 0], "obj": "DHARANI", "name": "测试神咒", "arch": "DIRECT_ANUSAMSA"}, {"s": [4, 4], "obj": "DHARANI", "name": "测试神咒", "arch": "DIRECT_ANUSAMSA"}]},
                        {"p": 4, "r": "N"},
                        {"p": 5, "r": "M", "spans": [{"s": [0, 0], "obj": "SUTRA", "name": "僧伽吒法义", "arch": "PRAISE_EXCELLENCE"}]},
                    ]
                }, ensure_ascii=False)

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

    out_jsonl = tmp_path / "results_v4.jsonl"
    try:
        rc = rm4.main([
            "--input", str(inp_gz),
            "--canon-dir", str(canon_dir),
            "--results-jsonl", str(out_jsonl),
            "--base-url", f"http://127.0.0.1:{port}",
            "--slots", "4",
        ])
        assert rc == 0
    finally:
        srv.shutdown()
        srv.server_close()

    assert calls["s1"] >= 1 and calls["s15"] >= 1 and calls["s2"] >= 1 and calls["s3"] == 1
    row = json.loads(out_jsonl.read_text(encoding="utf-8").splitlines()[0])
    assert row["specVersion"] == "4.0"
    assert row["hasMerits"] is True
    quotes = row["evidenceQuotes"]
    # p=5 dropped by Stage-2; p=3 rescued to unbroken full list; p=4 rescued!
    assert [q["paraIndex"] for q in quotes] == [3, 4]
    assert "一者常逢善王" in quotes[0]["quote"] and "三者龍天擁護" in quotes[0]["quote"]
    assert "第一大願" in quotes[1]["quote"]
    assert "僧伽吒" not in json.dumps(row, ensure_ascii=False)

    # Merge + Contract 1 v4.0 validation
    base_idx = {"version": "3.0.0", "specVersion": "3.0", "models": [], "generatedAt": "", "entries": {}}
    merged, patch, stats = mm4.merge_v4_into_index(base_idx, [row], canon_dir)
    assert merged["version"] == "4.0.0"
    assert merged["specVersion"] == "4.0"
    val = imc.validate_v2_artifacts(merged, patch, min_entries=1)
    assert val["totalQuotes"] == 2


def test_lpt_sharding_balances_chunk_load_and_is_disjoint() -> None:
    recs = [{"id": f"canon:T01n{i:04d}", "chunks": [{}] * (i + 1) * 5} for i in range(12)]
    s0 = rm4.partition_records_lpt(recs, 0, 3)
    s1 = rm4.partition_records_lpt(recs, 1, 3)
    s2 = rm4.partition_records_lpt(recs, 2, 3)
    ids = [set(r["id"] for r in s) for s in (s0, s1, s2)]
    assert ids[0].isdisjoint(ids[1]) and ids[1].isdisjoint(ids[2]) and ids[0].isdisjoint(ids[2])
    assert (ids[0] | ids[1] | ids[2]) == {r["id"] for r in recs}
    loads = [sum(len(r["chunks"]) for r in s) for s in (s0, s1, s2)]
    assert max(loads) - min(loads) <= 10, f"Imbalanced LPT shard loads: {loads}"


def test_qwen4_model_selection_and_nidana_colophon_guards() -> None:
    assert rm4.select_best_model_key(80.0) == "qwen4-35b-q8"
    assert rm4.select_best_model_key(40.0) == "qwen4-35b-q4-full"
    assert rm4.MODEL_SPECS["qwen4-35b-q4-full"]["engram_cpu"] is True
    assert rm4.select_best_model_key(22.5) == "qwen4-35b-q4"
    assert rm4.MODEL_SPECS["qwen4-35b-q4"]["is_qwen4"] is True
    assert rm4.MODEL_SPECS["qwen4-35b-q4"]["engram_cpu"] is True

    # Verify T09n0262 序品 (p=27, 29) and T12n0366 post-closing-title appendix (p=23..29) stay excluded
    if (CANON_DIR / "cbeta/T/T09n0262.json.gz").exists():
        d262 = json.loads(gzip.decompress((CANON_DIR / "cbeta/T/T09n0262.json.gz").read_bytes()))
        z262 = {z["paraIndex"]: z for z in pm4.segment_cbeta_zones_v4(d262["paragraphs"], d262.get("title", ""))}
        assert z262[27]["include"] is False and z262[29]["include"] is False
        assert z262[496]["include"] is True
    if (CANON_DIR / "cbeta/T/T12n0366.json.gz").exists():
        d366 = json.loads(gzip.decompress((CANON_DIR / "cbeta/T/T12n0366.json.gz").read_bytes()))
        z366 = {z["paraIndex"]: z for z in pm4.segment_cbeta_zones_v4(d366["paragraphs"], d366.get("title", ""))}
        assert all(z366[p]["include"] is False for p in range(22, 30))
        assert z366[12]["include"] is True and z366[19]["include"] is True


def test_unpunctuated_and_comma_only_paragraphs_split_losslessly() -> None:
    # 1. Comma-only Buddha-name roll (mimics T14n0440/T14n0443)
    comma_roll = "，".join([f"南無第{i}寶勝如來" for i in range(400)])
    sents_c = pm3.split_paragraph_sentences(comma_roll, is_zh=True, max_sent_chars=220)
    assert len(sents_c) >= 12
    assert all(len(s["text"]) <= 360 for s in sents_c)
    assert all(comma_roll[s["start"]:s["end"]] == s["text"] for s in sents_c)
    assert "".join(s["text"] for s in sents_c) == comma_roll

    # 2. Completely unpunctuated woodblock text (mimics B22n0117)
    unpunct = "佛說無量功德不可思議" * 500  # 5,000 chars, zero punctuation
    sents_u = pm3.split_paragraph_sentences(unpunct, is_zh=True, max_sent_chars=220)
    assert len(sents_u) >= 20
    assert all(len(s["text"]) <= 360 for s in sents_u)
    assert all(unpunct[s["start"]:s["end"]] == s["text"] for s in sents_u)
    assert "".join(s["text"] for s in sents_u) == unpunct

    # 3. Short-line gāthā chunking respects max_sents_per_chunk <= 55
    gatha = "。".join([f"受持讀誦第{i}句偈" for i in range(120)]) + "。"
    built = pm4.build_v4_cbeta_chunks([["h", "測試經"], ["t", gatha]], "測試經", "T99n9997", "T")
    assert len(built["chunks"]) >= 3
    for ch in built["chunks"]:
        n_s = sum(len(p["sentences"]) for p in ch["paragraphs"])
        assert n_s <= 55, f"Chunk exceeded 55 sentences: {n_s}"


def test_quotes_alias_dedup_and_leakage_guard_precision(tmp_path: pathlib.Path) -> None:
    # 1. strip_prompt_leakage allows legitimate Sanskrit Bhaiṣajyaguru & Diamond Sutra commentaries
    #    while still stripping hallucinated cross-sutra tokens like 僧伽吒
    assert mm4.strip_prompt_leakage(
        "药师琉璃光如来十二大愿功德经", "", "bhaisajyaguru", "canonical-gretil-bhaisajyaguru"
    ) == "药师琉璃光如来十二大愿功德经"
    assert mm4.strip_prompt_leakage(
        "金刚般若四句功德胜过七宝布施", "金剛經註", "受持四句偈", "X24n0454"
    ) == "金刚般若四句功德胜过七宝布施"
    assert mm4.strip_prompt_leakage(
        "僧伽吒法义功德无量", "法海經", "大海有八德", "T01n0034"
    ) == ""

    # 2. DB full mirrors use lossless quotesAliasOf while curated mirrors stay materialized
    canon_dir = tmp_path / "canon"
    (canon_dir / "cbeta" / "T").mkdir(parents=True)
    paras = [["h", "測試大經"], ["t", "若有善男子受持讀誦此經，功德無量不可思議。"]]
    (canon_dir / "cbeta" / "T" / "T99n9990.json.gz").write_bytes(
        gzip.compress(json.dumps({"title": "測試大經", "paragraphs": paras}, ensure_ascii=False).encode("utf-8"))
    )
    old_q = {"paraIndex": 1, "quote": "若有善男子受持讀誦此經，功德無量不可思議。", "verified": True, "sourceRef": "T99n9990", "sourceLang": "lzh", "archetype": "DIRECT_ANUSAMSA", "targetObject": "SUTRA"}
    old_prof = {"hasMerits": True, "summaryZh": "受持功德无量", "bulletPointsZh": [], "tags": ["增长福慧"], "evidenceQuotes": [old_q], "model": "v3", "provenance": "llm-grounded", "specVersion": "3.0"}
    base_idx = {
        "version": "3.0.0",
        "specVersion": "3.0",
        "models": [],
        "generatedAt": "",
        "entries": {
            "canon:T99n9990": dict(old_prof),
            "db2-taisho-T99n9990_001": dict(old_prof),
            "mahapratisara-curated-mirror": dict(old_prof),
        },
    }
    v4_row = {
        "id": "canon:T99n9990",
        "rawId": "T99n9990",
        "hasMerits": True,
        "summaryZh": "受持此经功德无量",
        "bulletPointsZh": ["受持读诵获无量福德"],
        "tags": ["增长福慧"],
        "practiceConditionZh": "受持读诵",
        "meritsByObject": {"SUTRA": {"summaryZh": "受持此经功德无量"}},
        "evidenceQuotes": [old_q],
        "model": "Qwen4-35B-A3B-UD-Q8_K_XL",
        "provenance": "llm-grounded",
        "specVersion": "4.0",
    }
    merged, patch, stats = mm4.merge_v4_into_index(base_idx, [v4_row], canon_dir)
    assert stats["quotesAliasMirrors"] == 1
    assert merged["entries"]["db2-taisho-T99n9990_001"]["quotesAliasOf"] == "canon:T99n9990"
    assert merged["entries"]["db2-taisho-T99n9990_001"]["evidenceQuotes"] == []
    assert len(merged["entries"]["mahapratisara-curated-mirror"]["evidenceQuotes"]) == 1
    val = imc.validate_v2_artifacts(merged, patch, min_entries=3)
    assert val["withMerits"] == 3
    assert val["totalQuotes"] == 2


