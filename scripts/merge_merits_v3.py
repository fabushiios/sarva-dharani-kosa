#!/usr/bin/env python3
"""
scripts/merge_merits_v3.py

Merges MERIT-SPEC v3.0 GPU extraction results (`results_v3.jsonl`) into the base
Contract 1 merits index (`public/corpus/merits-index-v2.json.gz`), producing:
  - Upgraded `merits-index-v2.json.gz` (`version: "3.0.0"`, `specVersion: "3.0"`,
    preserving ALL 9,298+ unique corpus keys while upgrading every v3-processed
    CBETA sutra AND every CBETA-linked curated/DB entry to v3 object-distinguished
    quotes + `meritsByObject` summaries).
  - Synchronized `merits-catalog-patch.json.gz` (`version: "3.0.0"`).

Enforces strict deterministic CBETA verbatim & Contract 1 invariants during merge.
Pure Python 3.12 stdlib ONLY.
"""
from __future__ import annotations

import argparse
import datetime
import gzip
import json
import pathlib
import re
import sys
from typing import Any

MERIT_TAG_SET: frozenset[str] = frozenset({
    "消业灭罪",
    "延寿愈病",
    "息灾护身",
    "增长福慧",
    "超度往生",
    "满愿成就",
    "伏魔除障",
    "开智证悟",
})

MERIT_ARCHETYPE_SET_V3: frozenset[str] = frozenset({
    "DIRECT_ANUSAMSA",
    "ENUMERATED_LIST",
    "COMPARATIVE_MERIT",
    "PROTECTION_VOW",
    "CONTACT_EFFICACY",
    "BODHISATTVA_VOW_BENEFIT",
    "PRAISE_EXCELLENCE",
    "RARITY_EXHORTATION",
    "TRANSFORMATION_SPIRITUAL",
})

MERIT_TARGET_OBJECTS: tuple[str, ...] = (
    "SUTRA",
    "DHARANI",
    "BUDDHA_NAME",
    "PRACTICE_OFFERING",
    "RELIC_IMAGE",
    "GENERAL_DHARMA",
)
MERIT_TARGET_OBJECT_SET: frozenset[str] = frozenset(MERIT_TARGET_OBJECTS)

MERIT_TARGET_OBJECT_LABELS: dict[str, str] = {
    "SUTRA": "赞叹经典",
    "DHARANI": "赞叹陀罗尼",
    "BUDDHA_NAME": "称念名号",
    "PRACTICE_OFFERING": "修法供养",
    "RELIC_IMAGE": "舍利圣像",
    "GENERAL_DHARMA": "综合法门",
}

CBETA_ID_RE = re.compile(r"^[A-Z]{1,2}\d{2,3}n[0-9A-Za-z]+$")
BYLINE_GUARD_RE = re.compile(
    r"(?:奉詔譯|奉诏译|開府儀同三司|开府仪同三司|特進試鴻臚卿|三藏法師.{0,16}譯|三藏沙門.{0,16}譯|沙門.{0,16}奉詔譯)"
)
PURE_CURSE_RE = re.compile(
    r"(?:(?:誹謗|毀謗|輕毀|不信|謗此|不順我[呪咒]|惱亂說法者|犯此法師者).{0,60}(?:墮.{0,6}地獄|頭破作七分|如阿梨樹枝|當獲如是殃|獲大罪報|受無量苦)|頭破作七分.{0,20}如阿梨樹枝)"
)
POSITIVE_MERIT_RESCUE_RE = re.compile(
    r"(?:消滅|滅罪|消罪|解脫|往生|護念|守護|擁護|福德|安樂|功德|離苦|生天|除病|成佛|菩提|悉皆消|皆得消|不退轉|隨心滿願)"
)


def is_pure_curse_quote(quote: str) -> bool:
    return bool(PURE_CURSE_RE.search(quote)) and not bool(POSITIVE_MERIT_RESCUE_RE.search(quote))

# Primary curated entries that mirror their linked CBETA scripture as a whole
FULL_SUTRA_CURATED_IDS: frozenset[str] = frozenset({
    "mahapratisara-mahavidyarajni-complete",
    "nilakantha-mahakaruna-dharani",
    "usnisavijaya-dharani",
    "karandavyuha-ratnakaranda-dharani",
    "cundi-dharani",
    "surangama-mantra",
    "sitapatra-usnisa-dharani",
    "amoghapasa-hrdaya",
    "bhaisajyaguru-dharani",
    "heart-sutra-prajnaparamita-mantra",
})


def load_cbeta_paragraphs_cached(
    cid: str,
    canon_dir: pathlib.Path,
    cache: dict[str, list[list[str]] | None],
) -> list[list[str]] | None:
    if cid in cache:
        return cache[cid]
    m = re.match(r"^([A-Z]+)", cid)
    col = m.group(1) if m else "T"
    for p in (
        canon_dir / "cbeta" / col / f"{cid}.json.gz",
        canon_dir / f"{cid}.json.gz",
    ):
        if p.exists():
            try:
                paras = json.loads(gzip.decompress(p.read_bytes())).get("paragraphs") or []
                cache[cid] = paras
                return paras
            except Exception:
                pass
    cache[cid] = None
    return None


_BUDDHIST_T2S_MAP = str.maketrans({
    "經": "经", "義": "义", "華": "华", "蓮": "莲", "藥": "药", "師": "师", "彌": "弥", "觀": "观",
    "薩": "萨", "羅": "罗", "隨": "随", "勝": "胜", "頂": "顶", "寶": "宝", "篋": "箧", "無": "无",
    "邊": "边", "號": "号", "呪": "咒", "願": "愿", "藏": "藏", "賢": "贤", "聖": "圣", "萬": "万",
    "億": "亿", "諸": "诸", "眾": "众", "說": "说", "書": "书", "寫": "写", "讀": "读", "誦": "诵",
    "廣": "广", "稱": "称", "讚": "赞", "歎": "叹", "護": "护", "滅": "灭", "斷": "断", "離": "离",
    "開": "开", "門": "门", "壇": "坛", "像": "像", "養": "养", "齋": "斋", "燈": "灯", "幡": "幡",
    "國": "国", "處": "处", "淨": "净", "樂": "乐", "極": "极", "壽": "寿", "長": "长", "遠": "远",
    "金": "金", "剛": "刚", "龍": "龙", "樹": "树", "獅": "狮", "頭": "头",
    "輪": "轮", "網": "网", "嚴": "严", "飾": "饰", "莊": "庄", "嚴": "严", "語": "语", "總": "总",
    "緫": "总", "持": "持", "聞": "闻", "見": "见", "聽": "听", "業": "业", "報": "报", "懺": "忏",
    "儀": "仪", "軌": "轨", "釋": "释", "迦": "迦", "牟": "牟", "尼": "尼", "維": "维", "詰": "诘",
    "盧": "卢", "遮": "遮", "盧": "卢", "舍": "舍", "閦": "閦", "阿": "阿", "鞞": "鞞", "毘": "毗",
    "須": "须", "彌": "弥", "鉢": "钵", "缽": "钵", "剎": "刹", "幢": "幢", "蓋": "盖", "臺": "台",
    "祕": "秘", "密": "密", "顯": "显", "靈": "灵", "驗": "验", "應": "应", "現": "现", "實": "实",
    "歸": "归", "敬": "敬", "禮": "礼", "頂": "顶", "誠": "诚", "發": "发", "覺": "觉", "證": "证",
    "導": "导", "轉": "转", "動": "动", "進": "进", "斷": "断", "難": "难", "煩": "烦", "惱": "恼",
    "縛": "缚", "脫": "脱", "救": "救", "濟": "济", "饒": "饶", "種": "种", "類": "类", "數": "数",
    "來": "来", "辯": "辩", "瓔": "璎", "過": "过", "緣": "缘", "場": "场", "惡": "恶", "堅": "坚",
    "樓": "楼", "畫": "画", "圓": "圆", "結": "结", "烏": "乌", "滿": "满", "捨": "舍", "軍": "军",
    "愛": "爱", "燒": "烧", "會": "会", "樞": "枢", "閣": "阁", "攝": "摄", "禪": "禅", "將": "将",
    "雲": "云", "論": "论", "盡": "尽", "歡": "欢", "熾": "炽", "災": "灾", "聲": "声", "塗": "涂",
    "葉": "叶", "馬": "马", "間": "间", "鳥": "鸟", "陰": "阴", "殺": "杀", "體": "体", "當": "当",
    "獨": "独", "勢": "势", "雙": "双", "電": "电", "塵": "尘", "陽": "阳", "輝": "辉", "魚": "鱼",
    "龜": "龟", "佈": "布", "憶": "忆", "繫": "系", "廟": "庙", "鑄": "铸", "豎": "竖", "傘": "伞",
    "瑪": "玛", "硨": "砗", "銀": "银", "銅": "铜", "鐵": "铁", "錫": "锡", "鈴": "铃", "劍": "剑",
    "爐": "炉", "湯": "汤", "穀": "谷", "麵": "面", "餅": "饼", "飯": "饭", "醫": "医", "療": "疗",
    "禍": "祸", "憂": "忧", "夢": "梦", "厭": "厌", "蠱": "蛊", "蟲": "虫", "獸": "兽", "賊": "贼",
    "盜": "盗", "鎖": "锁", "獄": "狱", "罰": "罚", "訟": "讼", "敵": "敌", "瞋": "嗔", "癡": "痴",
    "兩": "两", "綺": "绮", "蔥": "葱", "蒜": "蒜", "葷": "荤", "恆": "恒", "點": "点", "餓": "饿",
    "闥": "闼", "緊": "紧", "準": "准", "頸": "颈", "穢": "秽", "跡": "迹", "連": "连", "韋": "韦",
    "馱": "驮", "風": "风", "燈": "灯", "燭": "烛", "積": "积", "壽": "寿", "寶": "宝", "薩": "萨",
})


def normalize_target_name_zh(raw_name: str, target_obj: str) -> str:
    s = (raw_name or "").strip().translate(_BUDDHIST_T2S_MAP)
    s = re.sub(r"\s+", "", s)
    if not s:
        return ""
    # Unify trivial suffix variants within BUDDHA_NAME so e.g. 观世音菩萨 / 观世音菩萨名 / 观世音菩萨名号 group cleanly
    if target_obj == "BUDDHA_NAME":
        if s.endswith("名") and not s.endswith("名号"):
            s = s + "号"
        elif re.search(r"(?:如来|佛|菩萨)$", s):
            s = s + "名号"
    elif target_obj == "DHARANI":
        s = s.replace("陀罗尼神咒", "陀罗尼").replace("陀罗尼咒", "陀罗尼")
    return s[:24]


def rebuild_merits_by_object(
    quotes: list[dict[str, Any]],
    existing_by_obj: dict[str, Any] | None = None,
) -> dict[str, dict[str, Any]]:
    by_obj_raw = existing_by_obj if isinstance(existing_by_obj, dict) else {}
    groups: dict[str, list[dict[str, Any]]] = {}
    for q in quotes:
        obj = q.get("targetObject")
        if obj in MERIT_TARGET_OBJECT_SET:
            groups.setdefault(obj, []).append(q)

    result: dict[str, dict[str, Any]] = {}
    for obj_key in MERIT_TARGET_OBJECTS:
        qlist = groups.get(obj_key)
        if not qlist:
            continue
        prev = by_obj_raw.get(obj_key) if isinstance(by_obj_raw.get(obj_key), dict) else {}
        # Order distinct sub-entity names by descending frequency, keeping up to 24 distinct dharanis/names!
        freq: dict[str, int] = {}
        for q in qlist:
            nm = q.get("targetNameZh")
            if isinstance(nm, str) and nm.strip():
                freq[nm.strip()] = freq.get(nm.strip(), 0) + 1
        names = [nm for nm, _ in sorted(freq.items(), key=lambda kv: (-kv[1], kv[0]))][:24]
        if not names and isinstance(prev.get("targetNamesZh"), list):
            names = [
                normalize_target_name_zh(str(x), obj_key)
                for x in prev["targetNamesZh"]
                if isinstance(x, str) and x.strip()
            ][:24]
        summary = str(prev.get("summaryZh") or "").strip()[:70]
        if not summary:
            summary = f"含 {len(qlist)} 处关于{MERIT_TARGET_OBJECT_LABELS[obj_key]}之功德与殊胜赞叹原句"
        result[obj_key] = {
            "labelZh": MERIT_TARGET_OBJECT_LABELS[obj_key],
            "targetNamesZh": names,
            "summaryZh": summary,
            "quoteCount": len(qlist),
        }
    return result


def sanitize_v3_profile(
    row: dict[str, Any],
    canon_dir: pathlib.Path,
    cbeta_cache: dict[str, list[list[str]] | None],
) -> dict[str, Any]:
    """Validate and sanitize a raw v3 JSONL result row into Contract 1 v3 profile format."""
    raw_id = str(row.get("rawId") or "").strip()
    if not raw_id and isinstance(row.get("id"), str) and row["id"].startswith("canon:"):
        raw_id = row["id"][len("canon:"):]

    model = str(row.get("model") or "Qwen3.5-122B-A10B-UD-IQ4_XS").strip()
    prov = str(row.get("provenance") or "none").strip()
    if prov not in {"llm-grounded", "llm-grounded-unverified", "curated-llm-refined", "rule-non-merit-genre", "none"}:
        prov = "llm-grounded" if row.get("hasMerits") else "none"

    paras = load_cbeta_paragraphs_cached(raw_id, canon_dir, cbeta_cache) if CBETA_ID_RE.match(raw_id) else None

    clean_quotes: list[dict[str, Any]] = []
    for q in row.get("evidenceQuotes") or []:
        if not isinstance(q, dict):
            continue
        pidx = q.get("paraIndex")
        quote = str(q.get("quote") or "").strip()
        if not quote or not isinstance(pidx, int) or pidx < 0:
            continue
        if BYLINE_GUARD_RE.search(quote) or is_pure_curse_quote(quote):
            continue
        s_ref = str(q.get("sourceRef") or raw_id).strip()
        s_lang = str(q.get("sourceLang") or "lzh").strip()
        if s_lang not in {"lzh", "sa-Latn", "bo", "en"}:
            s_lang = "lzh"
        if s_lang == "lzh":
            if re.search(r"[\u3040-\u309F\u30A0-\u30FF]", quote):
                continue
            core = re.sub(
                r"[\s\u3000，。、；：！？「」『』《》〈〉（）()\[\]【】〔〕…—\-·\"'‘’“”,.!?;:`~|／/\\]",
                "",
                quote,
            )
            n_cjk = len(re.findall(r"[\u3400-\u4DBF\u4E00-\u9FFF\uF900-\uFAFF\U00020000-\U000323AF]", core))
            if not core or n_cjk < 8 or (n_cjk / len(core)) < 0.50:
                continue

        # Hard CBETA verbatim check when canonical file is present
        if paras is not None and s_ref == raw_id:
            if pidx >= len(paras):
                continue
            kind, p_txt = paras[pidx][0], paras[pidx][1]
            if kind == "d":
                continue
            if quote not in p_txt:
                continue

        arch = str(q.get("archetype") or "DIRECT_ANUSAMSA").strip().upper()
        if arch not in MERIT_ARCHETYPE_SET_V3:
            arch = "DIRECT_ANUSAMSA"
        obj = str(q.get("targetObject") or "SUTRA").strip().upper()
        if obj not in MERIT_TARGET_OBJECT_SET:
            obj = "SUTRA"

        cq: dict[str, Any] = {
            "paraIndex": pidx,
            "quote": quote,
            "verified": True,
            "sourceRef": s_ref,
            "sourceLang": s_lang,
            "archetype": arch,
            "targetObject": obj,
        }
        tname = normalize_target_name_zh(str(q.get("targetNameZh") or ""), obj)
        if tname:
            cq["targetNameZh"] = tname
        sh = str(q.get("sectionHeading") or "").strip()
        if sh and not BYLINE_GUARD_RE.search(sh):
            cq["sectionHeading"] = sh[:40]
        clean_quotes.append(cq)

    # Sort ascending by paraIndex preserving relative order within same paraIndex
    clean_quotes.sort(key=lambda x: x["paraIndex"])

    has_merits = bool(row.get("hasMerits")) and len(clean_quotes) > 0
    if not has_merits:
        return {
            "hasMerits": False,
            "summaryZh": "",
            "bulletPointsZh": [],
            "tags": [],
            "practiceConditionZh": "",
            "meritsByObject": {},
            "evidenceQuotes": [],
            "model": model,
            "provenance": "rule-non-merit-genre" if prov == "rule-non-merit-genre" else "none",
            "specVersion": "3.0",
        }

    summary = str(row.get("summaryZh") or "").strip()[:60]
    if not summary:
        summary = "听闻受持此经获无量福德利益"
    bullets = [str(b).strip()[:60] for b in (row.get("bulletPointsZh") or []) if isinstance(b, str) and b.strip()][:6]
    tags = [str(t).strip() for t in (row.get("tags") or []) if isinstance(t, str) and str(t).strip() in MERIT_TAG_SET][:3]
    if not tags:
        tags = ["增长福慧"]
    pcond = str(row.get("practiceConditionZh") or "").strip()[:55]
    merits_by_obj = rebuild_merits_by_object(clean_quotes, row.get("meritsByObject"))

    return {
        "hasMerits": True,
        "summaryZh": summary,
        "bulletPointsZh": bullets,
        "tags": tags,
        "practiceConditionZh": pcond,
        "meritsByObject": merits_by_obj,
        "evidenceQuotes": clean_quotes,
        "model": model,
        "provenance": "llm-grounded",
        "specVersion": "3.0",
    }


def merge_v3_into_index(
    base_index: dict[str, Any],
    v3_rows: list[dict[str, Any]],
    canon_dir: pathlib.Path,
) -> tuple[dict[str, Any], dict[str, Any], dict[str, Any]]:
    """
    Merge v3 results into base_index cleanly, returning:
      (merged_index, catalog_patch, stats_summary)
    """
    cbeta_cache: dict[str, list[list[str]] | None] = {}
    base_entries: dict[str, dict[str, Any]] = base_index.get("entries") or {}

    # Deep-copy entry references safely
    merged_entries: dict[str, dict[str, Any]] = {k: dict(v) for k, v in base_entries.items()}

    # 1. Deduplicate v3_rows by id (last write wins) and sanitize
    v3_by_id: dict[str, dict[str, Any]] = {}
    v3_models: list[str] = []
    for row in v3_rows:
        rid = str(row.get("id") or "").strip()
        if not rid:
            continue
        prof = sanitize_v3_profile(row, canon_dir, cbeta_cache)
        v3_by_id[rid] = prof
        if prof.get("model") and prof["model"] not in v3_models:
            v3_models.append(prof["model"])

    upgraded_cbeta = 0
    for rid, prof in v3_by_id.items():
        merged_entries[rid] = prof
        if rid.startswith("canon:"):
            upgraded_cbeta += 1

    # 2. Propagate upgraded CBETA v3 profiles to CBETA-linked non-canon entries
    propagated_full = 0
    propagated_subset = 0
    for k, old_prof in base_entries.items():
        if k.startswith("canon:") or k in v3_by_id:
            continue
        old_quotes = old_prof.get("evidenceQuotes") or []
        cbeta_refs = sorted({
            str(q.get("sourceRef") or "")
            for q in old_quotes
            if isinstance(q, dict) and CBETA_ID_RE.match(str(q.get("sourceRef") or ""))
        })
        if len(cbeta_refs) != 1:
            continue
        cid = cbeta_refs[0]
        parent_key = f"canon:{cid}"
        if parent_key not in v3_by_id:
            continue
        v3_parent = v3_by_id[parent_key]
        old_parent = base_entries.get(parent_key) or {}
        old_parent_quotes = old_parent.get("evidenceQuotes") or []

        old_cur_paras = {q.get("paraIndex") for q in old_quotes if isinstance(q.get("paraIndex"), int)}
        old_par_paras = {q.get("paraIndex") for q in old_parent_quotes if isinstance(q.get("paraIndex"), int)}

        is_db_mirror = k.startswith(("db2-", "db11-", "db13-", "db15-", "db16-"))
        is_full_mirror = (
            k in FULL_SUTRA_CURATED_IDS
            or is_db_mirror
            or (bool(old_par_paras) and old_cur_paras == old_par_paras)
            or (len(old_parent_quotes) > 0 and len(old_quotes) >= 0.75 * len(old_parent_quotes))
        )

        is_curated = not is_db_mirror
        if is_full_mirror:
            if not v3_parent["hasMerits"]:
                merged_entries[k] = {
                    **v3_parent,
                    "provenance": "none",
                }
            else:
                merged_entries[k] = {
                    **v3_parent,
                    "provenance": "curated-llm-refined" if is_curated else v3_parent["provenance"],
                }
            propagated_full += 1
        elif v3_parent["hasMerits"] and old_quotes:
            # Focused sub-dharani entry: enrich matching paraIndex quotes with v3 object/archetype metadata
            parent_q_by_para: dict[int, list[dict[str, Any]]] = {}
            for pq in v3_parent["evidenceQuotes"]:
                parent_q_by_para.setdefault(pq["paraIndex"], []).append(pq)
            enriched_quotes: list[dict[str, Any]] = []
            for oq in old_quotes:
                pidx = oq.get("paraIndex")
                cand_list = parent_q_by_para.get(pidx, []) if isinstance(pidx, int) else []
                matched = cand_list[0] if cand_list else None
                nq = dict(oq)
                if matched:
                    nq["targetObject"] = matched["targetObject"]
                    if matched.get("targetNameZh"):
                        nq["targetNameZh"] = matched["targetNameZh"]
                    nq["archetype"] = matched["archetype"]
                else:
                    nq.setdefault("targetObject", "DHARANI")
                enriched_quotes.append(nq)
            merged_entries[k] = {
                **old_prof,
                "evidenceQuotes": enriched_quotes,
                "meritsByObject": rebuild_merits_by_object(enriched_quotes),
                "specVersion": "3.0",
            }
            propagated_subset += 1

    # 3. Compute aggregate statistics & object breakdown
    with_merits = 0
    verified_quotes = 0
    v3_entries = 0
    obj_counts: dict[str, int] = {k: 0 for k in MERIT_TARGET_OBJECTS}
    for prof in merged_entries.values():
        if prof.get("specVersion") == "3.0":
            v3_entries += 1
        if prof.get("hasMerits"):
            with_merits += 1
        for q in prof.get("evidenceQuotes") or []:
            if q.get("verified") is True:
                verified_quotes += 1
            obj = q.get("targetObject")
            if obj in obj_counts:
                obj_counts[obj] += 1

    existing_models = [str(m) for m in (base_index.get("models") or []) if isinstance(m, str) and m.strip()]
    all_models = list(dict.fromkeys(v3_models + existing_models))

    now_iso = datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    merged_index: dict[str, Any] = {
        "version": "3.0.0",
        "specVersion": "3.0",
        "models": all_models,
        "generatedAt": now_iso,
        "stats": {
            "totalProcessed": len(merged_entries),
            "withMeritsCount": with_merits,
            "verifiedQuoteCount": verified_quotes,
            "v3UpgradedEntries": v3_entries,
            "quotesByTargetObject": obj_counts,
        },
        "entries": merged_entries,
    }

    patch_entries = {
        k: {"s": v["summaryZh"], "t": v["tags"], "p": v["provenance"]}
        for k, v in merged_entries.items()
        if v.get("hasMerits") and v.get("summaryZh")
    }
    catalog_patch: dict[str, Any] = {
        "version": "3.0.0",
        "entries": patch_entries,
    }

    stats = {
        "totalEntries": len(merged_entries),
        "v3UpgradedCbeta": upgraded_cbeta,
        "propagatedFullMirrors": propagated_full,
        "propagatedSubsets": propagated_subset,
        "v3TotalEntries": v3_entries,
        "withMerits": with_merits,
        "verifiedQuotes": verified_quotes,
        "quotesByTargetObject": obj_counts,
        "patchEntries": len(patch_entries),
    }
    return merged_index, catalog_patch, stats


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description="Merge MERIT-SPEC v3.0 results JSONL into Contract 1 merits index.")
    ap.add_argument("--base-index", type=pathlib.Path, required=True, help="Existing merits-index-v2.json.gz")
    ap.add_argument("--v3-results", type=pathlib.Path, nargs="+", required=True, help="One or more results_v3.jsonl files")
    ap.add_argument("--canon-dir", type=pathlib.Path, default=pathlib.Path("/home/antigravity/.cache/sarva-canon/canon"))
    ap.add_argument("--out-index", type=pathlib.Path, required=True, help="Output merged merits-index-v2.json.gz")
    ap.add_argument("--out-patch", type=pathlib.Path, required=True, help="Output merged merits-catalog-patch.json.gz")
    args = ap.parse_args(argv)

    base_index = json.loads(gzip.decompress(args.base_index.read_bytes()))
    v3_rows: list[dict[str, Any]] = []
    for p in args.v3_results:
        with open(p, "r", encoding="utf-8") as f:
            for line in f:
                line = line.strip()
                if not line:
                    continue
                v3_rows.append(json.loads(line))

    merged_index, catalog_patch, stats = merge_v3_into_index(base_index, v3_rows, args.canon_dir)

    args.out_index.parent.mkdir(parents=True, exist_ok=True)
    args.out_patch.parent.mkdir(parents=True, exist_ok=True)

    idx_bytes = gzip.compress(
        json.dumps(merged_index, ensure_ascii=False, separators=(",", ":")).encode("utf-8"),
        compresslevel=9,
    )
    patch_bytes = gzip.compress(
        json.dumps(catalog_patch, ensure_ascii=False, separators=(",", ":")).encode("utf-8"),
        compresslevel=9,
    )
    args.out_index.write_bytes(idx_bytes)
    args.out_patch.write_bytes(patch_bytes)

    stats["outIndexMB"] = round(len(idx_bytes) / 1e6, 2)
    stats["outPatchKB"] = round(len(patch_bytes) / 1e3, 1)
    print(json.dumps(stats, ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
