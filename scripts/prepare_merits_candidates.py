#!/usr/bin/env python3
"""
scripts/prepare_merits_candidates.py

Stage-1 Buddhist Scripture & Dhāraṇī Merit Candidate Recall Engine.

Scans:
  1. All 5,017 CBETA Full Canon texts (`canon/catalog.json.gz` + `canon/cbeta/<col>/<id>.json.gz`)
  2. All 3,618 Curated / Global 12-DB / GRETIL entries (`public/corpus/shard-*.json`)
  3. Local baseline GRETIL HTML & Tier-1/2/3 JSON excerpts (`public/data/...`)

For every scripture or dhāraṇī, locates the highest-signal merit/benefit passages
(功德利益 / 校量功德 / 流通分 / 陀罗尼咒后功能文 / Sanskrit phalaśruti / 84000 English benefits)
and packages them into a compact, priority-sorted `merits-candidates-v1.jsonl.gz`
ready for high-throughput GPU batch inference with `MITRA-Qwen3.5-IT` on Google Colab.

Usage:
  python3 scripts/prepare_merits_candidates.py \
      --canon-dir /home/antigravity/.cache/sarva-canon/canon \
      --out-dir /home/antigravity/.cache/sarva-merits
"""
from __future__ import annotations

import argparse
import gzip
import html
import json
import pathlib
import re
import time
from typing import Any

# ==============================================================================
# 1. Buddhist Philology Merit Scoring & Tag Lexicon (Classical Chinese / SA / EN)
# ==============================================================================

ZH_CONDITION_RE = re.compile(
    r"(?:若(?:有)?(?:善男子|善女人|比丘|比丘尼|優婆塞|優婆夷|國王|大臣|人|眾生|眾|有情|族姓男|族姓女|修行者|行者|持咒者|誦持者)"
    r"|受持|讀誦|读诵|書寫|书写|諷誦|讽诵|憶念|忆念|稱名|称名|供養|供养|佩帶|佩带|配戴|置塔中|安塔中|日日誦|誦此(?:陀羅尼|真言|神咒|神呪|密言|咒|呪|經|经)"
    r"|持此(?:陀羅尼|真言|神咒|神呪|咒|呪|經|经)|書此(?:陀羅尼|經|经)|暫聞|一經於耳|一歷耳根)"
)

ZH_MERIT_STRONG_RE = re.compile(
    r"(?:功德|利益|福德|福聚|福利|勝利|胜利|果報|果报|威神力|靈驗|灵验|不可思議|不可思议"
    r"|滅(?:一切|諸|無量|重|五逆|十惡|恒河沙)?罪|灭(?:一切|诸|无量|重)?罪"
    r"|除(?:一切|諸)?(?:障|罪|業|业|病|苦|災|灾|厄|難|难|魔|毒|怖畏)"
    r"|消(?:滅|灭|除)?(?:一切|諸|重)?(?:罪|業|业|障|災|灾)"
    r"|不墮(?:三)?惡(?:道|趣)|不堕(?:三)?恶(?:道|趣)|永離惡趣|脫離地獄|地獄(?:消滅|悉皆消滅)"
    r"|增壽|增寿|延壽|延寿|延命|長壽|长寿|益壽|不橫死|不受(?:一切)?橫死|十五種善生|十五種惡死"
    r"|治(?:一切)?病|愈(?:一切)?病|病苦(?:消除|悉除|皆癒)|除病"
    r"|鬼神(?:擁護|拥护|守護|守护|衛護|卫护)|天龍(?:八部)?(?:擁護|守護|衛護)|諸佛(?:護念|加護|攝受)"
    r"|所求(?:皆得|遂意|滿足|圆滿|圓滿|如意)|隨心滿願|满愿|滿願"
    r"|往生(?:淨土|净土|極樂|极乐|西方|佛國|佛土|天上|善處)"
    r"|得(?:[一二三四五六七八九十百千萬万]+種|無量|无量|阿耨多羅|三昧|陀羅尼|宿命|辯才|大智慧|解脫|不退轉|成佛)"
    r"|破(?:一切)?(?:魔|邪|障|地獄)|降伏(?:諸魔|怨敵|鬼神)|回遮|迴遮|辟除(?:災障|邪魅|蠱毒)|護國|护国|息災|息灾|祈雨|止雨)"
)

ZH_MERIT_HEADING_RE = re.compile(
    r"(?:功德|利益|校量|持誦|持诵|護持|护持|靈驗|灵验|成就|囑累|嘱累|流通|讚歎|赞叹|威神|神力|治病|息災|息灾|除障|滅罪|灭罪|延壽|延寿|護國|护国)"
)

ZH_NON_MERIT_TITLE_RE = re.compile(
    r"(?:目錄|目录|音義|音义|字記|字记|梵語雜名|梵语杂名|千字文|悉曇|悉昙|高僧傳|高僧传|年譜|年谱|語錄|语录|清規|清规"
    r"|律鈔|律钞|羯磨|戒本|毗奈耶|毘奈耶|律藏|阿毘達磨|阿毗达磨|俱舍論|成唯識論|大毘婆沙論|中論|百論|十二門論|瑜伽師地論"
    r"|釋氏稽古略|佛祖統紀|歷代三寶紀|開元釋教錄|貞元新定釋教目錄|出三藏記集|大唐西域記|法顯傳)"
)

SA_MERIT_RE = re.compile(
    r"\b(?:phala[śs]ruti|ānu[śs]a[ṃm]sā|puṇya|sarvapāpa|pāpakṣaya|kṣaya|dhārayati|dhārayet|vācayati|vācayet"
    r"|likhati|likhet|rakṣā|paritrāṇa|vyādhi|roganā[śs]a|āyuḥ|dīrghāyu|duḥkha|naraka|sukhāvatī|buddhatva"
    r"|siddhi|sarvakarma|āvaraṇa|viśuddhi|abhaya|maṅgala)\b",
    re.IGNORECASE,
)

EN_MERIT_RE = re.compile(
    r"\b(?:merit|benefit|benefits|blessing|whoever\s+(?:recites|holds|writes|remembers|wears|keeps)"
    r"|purifies?\s+(?:all\s+)?(?:karma|obscurations|sins|misdeeds)|protects?\s+from|protection"
    r"|longevity|long\s+life|heals?|illness|disease|rebirth|pure\s+land|enlightenment|liberation|wish-fulfilling)\b",
    re.IGNORECASE,
)

# Standard 8-dimension Buddhist merit taxonomy for consistent frontend column badges & filtering
MERIT_TAG_RULES: list[tuple[str, re.Pattern[str]]] = [
    ("消业灭罪", re.compile(r"滅.*罪|灭.*罪|消.*罪|消.*業|消.*业|除.*罪|除.*業|除.*业|除.*障|懺悔|忏悔|五逆|十惡|清淨業障|清净业障|sarvapāpa|pāpa|purif", re.I)),
    ("延寿愈病", re.compile(r"增壽|增寿|延壽|延寿|延命|長壽|长寿|益壽|治病|愈病|除病|病苦|疾疫|疫病|療|疗|短命|橫死|横死|āyuḥ|vyādhi|roga|longevity|heal|illness|disease", re.I)),
    ("息灾护身", re.compile(r"息災|息灾|辟除|護身|护身|擁護|拥护|守護|守护|衛護|卫护|護國|护国|免.*難|免.*难|怖畏|怨敵|怨敌|水火|盜賊|盗贼|刀兵|災厄|灾厄|灾障|rakṣā|paritrāṇa|protect", re.I)),
    ("增长福慧", re.compile(r"福德|福聚|福利|福報|福报|資糧|资粮|财富|財寶|财宝|富饒|富饶|善根|吉祥|安樂|安乐|智慧|辯才|辩才|聰明|聪明|puṇya|maṅgala|merit|wealth|wisdom", re.I)),
    ("超度往生", re.compile(r"往生|淨土|净土|極樂|极乐|不墮惡|不堕恶|惡道|恶道|惡趣|恶趣|地獄|地狱|超度|超拔|亡者|中陰|中阴|生天|善趣|sukhāvatī|naraka|rebirth|pure\s+land", re.I)),
    ("满愿成就", re.compile(r"所求|滿願|满愿|如意|遂意|隨心|随心|悉地|成就|靈驗|灵验|求子|求男|求女|願望|愿望|siddhi|wish-fulfilling|accomplish", re.I)),
    ("伏魔除障", re.compile(r"降伏|伏魔|破魔|天魔|邪術|邪术|蠱毒|蛊毒|鬼神|非人|羅剎|罗刹|惡夢|恶梦|回遮|迴遮|違緣|违缘|障碍|障礙|āvaraṇa|demon|obstacle", re.I)),
    ("开智证悟", re.compile(r"菩提|成佛|阿耨多羅|三昧|正定|解脫|解脱|不退轉|不退转|般若|明心|見性|见性|法界|神通|宿命|悟道|buddhatva|enlightenment|liberation|samādhi", re.I)),
]


def infer_rule_tags(text: str) -> list[str]:
    if not text:
        return []
    hits: list[tuple[int, str]] = []
    for tag, pat in MERIT_TAG_RULES:
        count = len(pat.findall(text))
        if count > 0:
            hits.append((count, tag))
    hits.sort(key=lambda x: -x[0])
    return [tag for _, tag in hits[:4]]


def clean_text(s: str) -> str:
    s = re.sub(r"\s+", " ", s or "").strip()
    return s


def strip_html(raw: str) -> str:
    # Strip GRETIL header/HTML tags while preserving Sanskrit IAST lines
    raw = re.sub(r"<script[\s\S]*?</script>", " ", raw, flags=re.I)
    raw = re.sub(r"<style[\s\S]*?</style>", " ", raw, flags=re.I)
    raw = re.sub(r"<[^>]+>", "\n", raw)
    raw = html.unescape(raw)
    lines = [clean_text(l) for l in raw.splitlines()]
    return "\n".join([l for l in lines if l and not l.startswith("#")])


def score_cbeta_paragraphs(
    paragraphs: list[list[str]],
    title: str,
    max_passages: int = 5,
    max_total_chars: int = 2400,
) -> dict[str, Any]:
    """
    Score all paragraphs of a CBETA sutra and recall the highest-signal merit passages
    with exact paragraph indices so the frontend can jump-to & highlight source text.
    """
    n = len(paragraphs)
    if n == 0:
        return {"passages": [], "maxScore": 0.0, "ruleTags": [], "candidateQuality": "none"}

    # Locate all dharani indices and merit-related headings
    dharani_indices = [i for i, p in enumerate(paragraphs) if len(p) >= 2 and p[0] == "d"]
    merit_head_indices = [
        i
        for i, p in enumerate(paragraphs)
        if len(p) >= 2 and p[0] == "h" and ZH_MERIT_HEADING_RE.search(p[1])
    ]

    dharani_window: set[int] = set()
    for di in dharani_indices:
        for offset in range(-2, 6):
            j = di + offset
            if 0 <= j < n and offset != 0:
                dharani_window.add(j)

    heading_window: set[int] = set()
    for hi in merit_head_indices:
        for offset in range(1, 7):
            j = hi + offset
            if 0 <= j < n:
                if paragraphs[j][0] == "h":
                    break
                heading_window.add(j)

    tail_start = max(0, int(n * 0.80))

    scored: list[tuple[float, int, str, str]] = []
    for idx, p in enumerate(paragraphs):
        if len(p) < 2:
            continue
        kind, raw_txt = p[0], clean_text(p[1])
        if kind == "d" or len(raw_txt) < 18:
            continue
        # Skip colophon/catalog-only lines
        if raw_txt.startswith("No.") and len(raw_txt) < 40:
            continue

        cond_hits = len(ZH_CONDITION_RE.findall(raw_txt))
        merit_hits = len(ZH_MERIT_STRONG_RE.findall(raw_txt))
        if cond_hits == 0 and merit_hits == 0 and idx not in heading_window:
            continue

        # Base lexical score with diminishing returns for very long paragraphs
        length_norm = min(1.0, 260.0 / max(120.0, float(len(raw_txt))))
        score = (merit_hits * 3.0 + cond_hits * 2.0) * (0.55 + 0.45 * length_norm)

        # Synergy bonus: classic sutra merit pattern has BOTH condition ("若善男子受持...") AND reward ("滅罪/增壽/功德...")
        if cond_hits > 0 and merit_hits > 0:
            score += 4.5

        # Structural position bonuses
        reason = "prose"
        if idx in dharani_window:
            score += 4.0
            reason = "near-dharani"
        if idx in heading_window:
            score += 3.5
            reason = "merit-section"
        if idx >= tail_start:
            score += 1.8
            if reason == "prose":
                reason = "closing-section"

        # Downweight imperial prefaces & phonetic reading guidelines vs Buddha's own merit exposition
        if (idx <= 4 and ("朕惟" in raw_txt or "御製" in raw_txt or "序曰" in raw_txt)) or (
            "此經須知大例" in raw_txt or "傍加口者" in raw_txt or "看注四聲" in raw_txt
        ):
            score *= 0.30

        if score >= 3.0:
            scored.append((score, idx, raw_txt, reason))

    scored.sort(key=lambda x: (-x[0], x[1]))

    # Pick diverse top passages (avoid adjacent duplicate overlap if possible, cap total chars)
    chosen: list[dict[str, Any]] = []
    total_chars = 0
    used_indices: set[int] = set()

    for score, idx, txt, reason in scored:
        if len(chosen) >= max_passages:
            break
        # Clip very long single paragraphs around the densest merit-signal sliding window
        excerpt = txt
        if len(excerpt) > 650:
            best_start = 0
            best_win_score = -1
            win_size = 580
            for st in range(0, max(1, len(txt) - win_size + 1), 120):
                chunk = txt[st : st + win_size]
                ws = len(ZH_MERIT_STRONG_RE.findall(chunk)) * 3 + len(ZH_CONDITION_RE.findall(chunk)) * 2
                if ws > best_win_score:
                    best_win_score = ws
                    best_start = st
            end = min(len(txt), best_start + 620)
            excerpt = ("…" if best_start > 0 else "") + txt[best_start:end] + ("…" if end < len(txt) else "")

        if total_chars + len(excerpt) > max_total_chars and len(chosen) >= 2:
            continue
        used_indices.add(idx)
        chosen.append(
            {
                "paraIndex": idx,
                "score": round(score, 2),
                "reason": reason,
                "text": excerpt,
            }
        )
        total_chars += len(excerpt)

    # Sort chosen passages back into natural scripture order for coherent LLM reading
    chosen.sort(key=lambda x: x["paraIndex"])

    # If nothing scored well, capture opening + closing brief snippet so LLM can inspect genre accurately
    max_score = scored[0][0] if scored else 0.0
    is_non_merit_title = bool(ZH_NON_MERIT_TITLE_RE.search(title))

    if not chosen:
        fallback_texts: list[dict[str, Any]] = []
        for idx, p in enumerate(paragraphs):
            if len(p) >= 2 and p[0] == "t" and len(clean_text(p[1])) >= 25:
                fallback_texts.append({"paraIndex": idx, "score": 0.0, "reason": "opening-sample", "text": clean_text(p[1])[:400]})
                if len(fallback_texts) >= 2:
                    break
        chosen = fallback_texts

    combined_text = "\n".join(p["text"] for p in chosen)
    rule_tags = infer_rule_tags(combined_text) if max_score >= 4.5 else []

    if max_score >= 10.0 and not is_non_merit_title:
        quality = "high"
    elif max_score >= 5.0 and not is_non_merit_title:
        quality = "medium"
    elif max_score >= 3.0:
        quality = "low"
    else:
        quality = "none"

    return {
        "passages": chosen,
        "maxScore": round(max_score, 2),
        "ruleTags": rule_tags,
        "candidateQuality": quality,
        "isNonMeritGenreHint": is_non_merit_title and max_score < 8.0,
    }


def extract_dharani_local_context_in_compendium(
    paragraphs: list[list[str]],
    entry_title: str,
    raw_snippet: str,
) -> list[dict[str, Any]]:
    """
    For entries belonging to multi-dharani compendiums (e.g. F28n1071, T21n1336),
    find the entry's own heading/mantra in the compendium and capture surrounding lines.
    """
    core_title = re.sub(r"^【[^】]+】\s*", "", entry_title)
    core_title = re.sub(r"^[A-Z]{1,2}\d{2,3}n[0-9A-Za-z]+\s*", "", core_title)
    core_title = re.sub(r"[《》「」『』]", "", core_title).strip()
    core_key = core_title[:12] if len(core_title) >= 3 else ""
    snip_key = re.sub(r"\s+", "", raw_snippet or "")[:10]

    hit_idx = -1
    for i, p in enumerate(paragraphs):
        if len(p) < 2:
            continue
        t = clean_text(p[1])
        if core_key and core_key in t:
            hit_idx = i
            break
        if snip_key and len(snip_key) >= 6 and snip_key in re.sub(r"\s+", "", t):
            hit_idx = i
            break

    if hit_idx < 0:
        return []

    out: list[dict[str, Any]] = []
    start = max(0, hit_idx - 1)
    end = min(len(paragraphs), hit_idx + 5)
    for j in range(start, end):
        kind, txt = paragraphs[j][0], clean_text(paragraphs[j][1])
        if j > hit_idx and kind == "h":
            break
        if kind != "d" and len(txt) >= 12:
            out.append({"paraIndex": j, "score": 6.0, "reason": "compendium-context", "text": txt[:500]})
    return out


def extract_sanskrit_or_english_passages(text: str, max_chars: int = 1800) -> list[dict[str, Any]]:
    """Extract highest-scoring Sanskrit phalaśruti or English merit lines."""
    lines = [clean_text(l) for l in text.splitlines() if len(clean_text(l)) >= 25]
    if not lines:
        return []
    scored: list[tuple[float, int, str]] = []
    n = len(lines)
    for i, ln in enumerate(lines):
        sa_hits = len(SA_MERIT_RE.findall(ln))
        en_hits = len(EN_MERIT_RE.findall(ln))
        if sa_hits == 0 and en_hits == 0:
            continue
        score = sa_hits * 3.0 + en_hits * 3.0 + (2.0 if i >= int(n * 0.7) else 0.0)
        scored.append((score, i, ln[:550]))
    scored.sort(key=lambda x: (-x[0], x[1]))
    chosen = scored[:4]
    chosen.sort(key=lambda x: x[1])
    out = []
    total = 0
    for sc, idx, ln in chosen:
        if total + len(ln) > max_chars and out:
            break
        out.append({"paraIndex": idx, "score": round(sc, 2), "reason": "sa-en-merit", "text": ln})
        total += len(ln)
    return out


# ==============================================================================
# 2. Main Builder
# ==============================================================================

def main() -> None:
    parser = argparse.ArgumentParser(description="Build Stage-1 Merit Candidate JSONL for Colab GPU batch extraction.")
    parser.add_argument("--repo-root", default=".", help="Path to sarva-dharani-kosa repository root")
    parser.add_argument("--canon-dir", default="/home/antigravity/.cache/sarva-canon/canon", help="Path to downloaded CBETA canon directory")
    parser.add_argument("--out-dir", default="/home/antigravity/.cache/sarva-merits", help="Output directory")
    args = parser.parse_args()

    t0 = time.time()
    repo = pathlib.Path(args.repo_root).resolve()
    canon_dir = pathlib.Path(args.canon_dir).resolve()
    out_dir = pathlib.Path(args.out_dir).resolve()
    out_dir.mkdir(parents=True, exist_ok=True)

    # Cache loaded CBETA parsed texts by id
    cbeta_text_cache: dict[str, list[list[str]]] = {}
    cbeta_merit_cache: dict[str, dict[str, Any]] = {}

    def load_cbeta_paragraphs(cid: str, col: str | None = None) -> list[list[str]]:
        if cid in cbeta_text_cache:
            return cbeta_text_cache[cid]
        if not col:
            m = re.match(r"^([A-Z]+)", cid)
            col = m.group(1) if m else "T"
        p = canon_dir / "cbeta" / col / f"{cid}.json.gz"
        if not p.exists():
            cbeta_text_cache[cid] = []
            return []
        try:
            obj = json.loads(gzip.decompress(p.read_bytes()))
            paras = obj.get("paragraphs") or []
            cbeta_text_cache[cid] = paras
            return paras
        except Exception:
            cbeta_text_cache[cid] = []
            return []

    # Load auxiliary local datasets (GRETIL HTML + DSBC/84000 Tier-1 JSON)
    gretil_text_map: dict[str, str] = {}
    for gdir in [repo / "public/data/baseline/gretil", repo / "data/raw/gretil"]:
        if gdir.exists():
            for fp in gdir.glob("*.htm"):
                if fp.name not in gretil_text_map:
                    try:
                        gretil_text_map[fp.name] = strip_html(fp.read_text("utf-8", errors="ignore"))
                    except Exception:
                        pass

    dsbc_sections_by_num: dict[int, str] = {}
    db3_path = repo / "public/data/tier1/db3_dsbc_gretil.json"
    if db3_path.exists():
        db3 = json.loads(db3_path.read_text("utf-8"))
        for sec in db3.get("dharaniSamgrahaSections") or []:
            num = sec.get("sectionNumber")
            if isinstance(num, int):
                dsbc_sections_by_num[num] = "\n".join(sec.get("paragraphsIast") or [])

    db4_by_ut: dict[str, dict[str, Any]] = {}
    db4_path = repo / "public/data/tier1/db4_84000.json"
    if db4_path.exists():
        db4 = json.loads(db4_path.read_text("utf-8"))
        for rec in db4.get("records") or []:
            if rec.get("utId"):
                db4_by_ut[rec["utId"]] = rec

    candidates: list[dict[str, Any]] = []
    stats = {
        "cbeta_total": 0,
        "cbeta_high": 0,
        "cbeta_medium": 0,
        "cbeta_low": 0,
        "cbeta_none": 0,
        "curated_total": 0,
        "db12_total": 0,
        "gretil_total": 0,
    }

    # --------------------------------------------------------------------------
    # A. Process all 5,017 CBETA Full Canon Scriptures
    # --------------------------------------------------------------------------
    catalog_path = canon_dir / "catalog.json.gz"
    if catalog_path.exists():
        catalog = json.loads(gzip.decompress(catalog_path.read_bytes()))
        print(f"[Stage 1] Scanning {len(catalog)} CBETA Full Canon scriptures...", flush=True)
        for i, item in enumerate(catalog):
            cid = item["id"]
            col = item["collection"]
            title = item.get("title") or ""
            byline = item.get("byline") or ""
            dharani_count = int(item.get("dharani") or 0)
            chars = int(item.get("chars") or 0)

            paras = load_cbeta_paragraphs(cid, col)
            res = score_cbeta_paragraphs(paras, title)
            cbeta_merit_cache[cid] = {**res, "title": title, "chars": chars}

            # Priority tier (lower number = processed FIRST in Colab!)
            # 1: CBETA sutras with dharanis (937)
            # 2: Taisho (T) sutras with high/medium merit signal
            # 3: Other collections with high/medium merit signal
            # 4: Low/none merit texts (fast pass or skip)
            q = res["candidateQuality"]
            stats["cbeta_total"] += 1
            stats[f"cbeta_{q}"] += 1

            if dharani_count > 0:
                priority = 10 if q in ("high", "medium") else 15
            elif col == "T" and q in ("high", "medium"):
                priority = 20
            elif q in ("high", "medium"):
                priority = 30
            elif col == "T":
                priority = 50
            else:
                priority = 60

            candidates.append(
                {
                    "id": f"canon:{cid}",
                    "rawId": cid,
                    "sourceKind": "cbeta-canon",
                    "collection": col,
                    "priority": priority,
                    "titleZh": title,
                    "titleSanskrit": "",
                    "titleEn": "",
                    "translator": byline,
                    "dharaniCount": dharani_count,
                    "chars": chars,
                    "cbetaId": cid,
                    "candidateQuality": q,
                    "maxScore": res["maxScore"],
                    "isNonMeritGenreHint": res.get("isNonMeritGenreHint", False),
                    "hasSourceProse": len(res["passages"]) > 0 and res["maxScore"] > 0,
                    "ruleTags": res["ruleTags"],
                    "curatedHint": "",
                    "passages": res["passages"],
                }
            )
            # Release huge raw paragraph lists for non-compendium texts to keep RAM tiny
            if cid not in ("F28n1071", "T21n1336", "T18n0901"):
                cbeta_text_cache.pop(cid, None)

            if (i + 1) % 1000 == 0:
                print(f"  CBETA scanned {i+1}/{len(catalog)} ({time.time()-t0:.1f}s)", flush=True)
    else:
        print(f"WARNING: CBETA catalog not found at {catalog_path}", flush=True)

    # --------------------------------------------------------------------------
    # B. Process all Curated / 12DB / GRETIL / Tier 4 / Cat V / Tier 5 Entries
    # --------------------------------------------------------------------------
    manifest_path = repo / "public/corpus/manifest.json"
    shard_specs = []
    if manifest_path.exists():
        man = json.loads(manifest_path.read_text("utf-8"))
        for desc in man.get("entryShards") or []:
            fname = desc.get("file")
            if not fname:
                continue
            sid = desc.get("id", fname)
            prio = 1 if sid == "curated" else (25 if sid == "gretil" else 35)
            shard_specs.append((f"public/corpus/{fname}", sid, prio))
    if not shard_specs:
        shard_specs = [
            ("public/corpus/shard-curated.json", "curated", 1),
            ("public/corpus/shard-gretil.json", "gretil", 25),
            ("public/corpus/shard-12db.json", "global-12db", 35),
        ]
    compendium_ids = {"F28n1071", "T21n1336", "T18n0901", "F27n1062"}

    for rel_path, shard_kind, base_prio in shard_specs:
        fp = repo / rel_path
        if fp.exists():
            arr = json.loads(fp.read_text("utf-8"))
        elif Path(f"{fp}.gz").exists():
            import gzip
            with gzip.open(f"{fp}.gz", "rt", encoding="utf-8") as fh:
                arr = json.load(fh)
        else:
            continue
        print(f"[Stage 1] Scanning {len(arr)} entries from {rel_path}...", flush=True)
        for e in arr:
            eid = e["id"]
            prov = e.get("provenance") or {}
            db_id = prov.get("databaseId") or e.get("categoryId") or shard_kind
            cbeta_id = prov.get("cbetaId") or ""
            gretil_file = prov.get("gretilFile") or ""
            title_zh = e.get("titleZh") or ""
            title_sa = e.get("titleSanskritIast") or ""
            title_en = e.get("titleEnglish") or ""
            translator = e.get("translatorZh") or ""
            deity = e.get("deityZh") or ""
            existing_merits = clean_text(e.get("meritsAndSummaryZh") or "")
            raw_snippet = clean_text(prov.get("rawSnippet") or "")

            # Strip boilerplate auto-generated template summaries so they aren't mistaken for real curated merits
            is_template = (
                existing_merits.startswith("源自全球第")
                or existing_merits.startswith("本条目直接构建自")
                or existing_merits.startswith("大正新修大藏经·密教部")
            )
            curated_hint = "" if is_template else existing_merits[:700]

            passages: list[dict[str, Any]] = []
            max_score = 0.0
            rule_tags: list[str] = []

            # 1. Pull CBETA sutra merit passages if linked to a real CBETA sutra
            skip_cbeta_inherit = (
                e.get("categoryId") == "vedic-tantra-siddhanta"
                or ("未检得本条汉字咒文" in (prov.get("manuscriptNotesZh") or ""))
            )
            if cbeta_id and not skip_cbeta_inherit:
                if cbeta_id in compendium_ids:
                    comp_paras = load_cbeta_paragraphs(cbeta_id)
                    if comp_paras:
                        passages = extract_dharani_local_context_in_compendium(comp_paras, title_zh, raw_snippet)
                        if passages:
                            max_score = 6.0
                elif cbeta_id in cbeta_merit_cache:
                    cached = cbeta_merit_cache[cbeta_id]
                    # For curated entries linked to massive multi-chapter sutras, ensure title relevance
                    c_title = cached.get("title") or ""
                    shared_chars = len(set(re.findall(r"[\u4e00-\u9fff]", title_zh)) & set(re.findall(r"[\u4e00-\u9fff]", c_title)))
                    if shard_kind == "curated" and cached.get("chars", 0) > 25000 and shared_chars < 2 and curated_hint:
                        passages = [{"paraIndex": -1, "score": 8.0, "reason": "curated-summary", "text": curated_hint}]
                        max_score = 8.0
                    else:
                        passages = cached["passages"][:4]
                        max_score = cached["maxScore"]
                        rule_tags = list(cached["ruleTags"])

            # 2. Pull local GRETIL Sanskrit full-text merit passages if available
            if not passages and gretil_file and gretil_file in gretil_text_map:
                sa_passages = extract_sanskrit_or_english_passages(gretil_text_map[gretil_file])
                if sa_passages:
                    passages = sa_passages
                    max_score = max(max_score, sa_passages[0]["score"])

            # 3. Pull DSBC section Sanskrit text if DB3
            if not passages and db_id == "db3_dsbc_gretil":
                m_sec = re.search(r"sec(?:tion)?[-_]?(\d+)", eid, re.I)
                if m_sec:
                    sec_txt = dsbc_sections_by_num.get(int(m_sec.group(1)), "")
                    if sec_txt:
                        sa_passages = extract_sanskrit_or_english_passages(sec_txt)
                        passages = sa_passages or [{"paraIndex": 0, "score": 2.0, "reason": "dsbc-excerpt", "text": sec_txt[:600]}]

            # 4. Pull 84000 aligned English/Tibetan metadata if DB4
            if not passages and db_id == "db4_84000":
                m_ut = re.search(r"(UT\d+-\d+-\d+(?:-\d+)?)", eid)
                rec = db4_by_ut.get(m_ut.group(1)) if m_ut else None
                if rec:
                    en_lines = rec.get("englishAlignedLines") or []
                    if en_lines:
                        en_passages = extract_sanskrit_or_english_passages("\n".join(en_lines))
                        if en_passages:
                            passages = en_passages
                            max_score = max(max_score, en_passages[0]["score"])

            # 5. For curated entries with human-written merits or verse translations, include as evidence hint
            if not passages and curated_hint:
                passages = [{"paraIndex": -1, "score": 8.0, "reason": "curated-summary", "text": curated_hint}]
                max_score = max(max_score, 8.0)

            # Collect verse meanings if available (e.g. Heart Sutra / curated Sanskrit translations)
            if len(passages) < 2:
                verse_meanings = [
                    clean_text(v.get("meaningZh") or "")
                    for v in (e.get("verses") or [])[:12]
                    if clean_text(v.get("meaningZh") or "")
                ]
                joined_vm = " ".join(verse_meanings)[:500]
                if joined_vm and ZH_MERIT_STRONG_RE.search(joined_vm):
                    passages.append({"paraIndex": -1, "score": 4.0, "reason": "verse-meaning", "text": joined_vm})
                    max_score = max(max_score, 4.0)

            combined = curated_hint + "\n" + "\n".join(p["text"] for p in passages)
            if not rule_tags:
                rule_tags = infer_rule_tags(combined)

            if shard_kind == "curated":
                stats["curated_total"] += 1
            elif shard_kind == "gretil":
                stats["gretil_total"] += 1
            else:
                stats["db12_total"] += 1

            # Determine priority
            if shard_kind == "curated":
                prio = 1
            elif max_score >= 6.0:
                prio = base_prio
            elif db_id in ("db1_fangshan", "db2_taisho_ext", "db3_dsbc_gretil", "db4_84000"):
                prio = base_prio + 5
            else:
                prio = base_prio + 12

            has_prose = any(p.get("reason") not in ("opening-sample",) for p in passages)
            quality = "high" if max_score >= 8.0 else ("medium" if max_score >= 4.0 else ("low" if has_prose else "title-only"))

            candidates.append(
                {
                    "id": eid,
                    "rawId": eid,
                    "sourceKind": shard_kind,
                    "collection": db_id,
                    "priority": prio,
                    "titleZh": title_zh,
                    "titleSanskrit": title_sa,
                    "titleEn": title_en,
                    "translator": translator,
                    "deityZh": deity,
                    "dharaniCount": len(e.get("verses") or []),
                    "cbetaId": cbeta_id,
                    "candidateQuality": quality,
                    "maxScore": round(max_score, 2),
                    "isNonMeritGenreHint": bool(ZH_NON_MERIT_TITLE_RE.search(title_zh)) and max_score < 6.0,
                    "hasSourceProse": has_prose,
                    "ruleTags": rule_tags,
                    "curatedHint": curated_hint,
                    "passages": passages,
                }
            )

    # Sort by priority ascending, then merit score descending, then ID
    candidates.sort(key=lambda x: (x["priority"], -x["maxScore"], x["id"]))

    out_jsonl_gz = out_dir / "merits-candidates-v1.jsonl.gz"
    with gzip.open(out_jsonl_gz, "wt", encoding="utf-8", compresslevel=9) as f:
        for rec in candidates:
            f.write(json.dumps(rec, ensure_ascii=False, separators=(",", ":")) + "\n")

    # Also write a manifest/stats report
    summary = {
        "generatedAt": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        "totalCandidates": len(candidates),
        "stats": stats,
        "qualityDistribution": {},
        "priorityBuckets": {},
        "fileSizeBytes": out_jsonl_gz.stat().st_size,
    }
    for rec in candidates:
        q = rec["candidateQuality"]
        summary["qualityDistribution"][q] = summary["qualityDistribution"].get(q, 0) + 1
        pb = str(rec["priority"])
        summary["priorityBuckets"][pb] = summary["priorityBuckets"].get(pb, 0) + 1

    (out_dir / "merits-candidates-manifest.json").write_text(
        json.dumps(summary, ensure_ascii=False, indent=2), encoding="utf-8"
    )
    print(f"\n[Stage 1 COMPLETE] {len(candidates)} candidates written to {out_jsonl_gz} ({out_jsonl_gz.stat().st_size / 1e6:.2f} MB) in {time.time()-t0:.1f}s")
    print(json.dumps(summary, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
