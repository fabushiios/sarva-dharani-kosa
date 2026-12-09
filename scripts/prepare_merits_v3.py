#!/usr/bin/env python3
"""
scripts/prepare_merits_v3.py

Stage-0 Zero-Omission Full-Body Sentence-Indexed Candidate Builder for `MERIT-SPEC v3.0`.

Fundamental upgrades over v2.0 (fixing recall omissions such as `A114n1504`《佛說大乘僧伽吒法義經》
where Stage-1 keyword cutoffs & `max_windows=4` dropped 83% of the scripture before the LLM saw it):
  1. ZERO heuristic keyword dropping for all genuine sūtras & dhāraṇī texts <= 80,000 body chars:
     100% of canonical body prose paragraphs are sent sequentially to the large model.
  2. Exact deterministic sentence-offset indexing (`split_paragraph_sentences`):
     Every body paragraph is split into numbered sentences `[段#p.句s]` with exact slice offsets
     into the untouched CBETA `rawText`. The LLM outputs compact sentence-index ranges rather than
     re-typing 400-char Classical Chinese paragraphs — eliminating rare-Unicode/Ext-B typos (`𠑘`,
     `酤胝`) and output truncation while boosting throughput ~5x.
  3. Preceding-context windowing (`contextBefore` + `[前段为陀罗尼咒文本体]` markers):
     Every chunk carries 1-2 preceding paragraphs as read-only context so the LLM can accurately
     resolve pronouns (`是經`/`此法義`/`此陀羅尼`/`彼佛名號`) and strictly distinguish target objects:
       - `SUTRA` (赞叹经典)
       - `DHARANI` (赞叹陀罗尼/真言)
       - `BUDDHA_NAME` (称念佛菩萨名号)
       - `PRACTICE_OFFERING` (修法/供养/斋戒/布施)
       - `RELIC_IMAGE` (舍利/圣像/经幢/坛城)
       - `GENERAL_DHARMA` (综合法门)
  4. Rescues mixed ritual+benefit/praise paragraphs (`RITUAL_KALPA` with praise/efficacy cues)
     while keeping strict paratext exclusion (Ming/Tang prefaces, translator bylines, raw dhāraṇī
     blocks `kind == 'd'`, colophons/`回向偈`, and hard non-merit genres).

Pure Python 3.12 stdlib ONLY.
"""
from __future__ import annotations

import argparse
import gzip
import json
import pathlib
import re
import sys
import time
from typing import Any

# Reuse battle-tested v2 zone segmenter & non-merit genre classifier cleanly
_THIS_DIR = pathlib.Path(__file__).resolve().parent
if str(_THIS_DIR) not in sys.path:
    sys.path.insert(0, str(_THIS_DIR))

import prepare_merits_candidates as pmc  # noqa: E402

# ==============================================================================
# 1. Pilot / Gold / Priority Constants & Broad-Recall Lexicon
# ==============================================================================

PILOT_CBETA_IDS: tuple[str, ...] = (
    "A114n1504",  # 《佛說大乘僧伽吒法義經》 (User screenshots image.png & image_2.png!)
    "T20n1153",   # 《大隨求陀羅尼經》 (Gold #1 — multi-object: SUTRA + DHARANI + RELIC_IMAGE)
    "T19n0967",   # 《佛頂尊勝陀羅尼經》 (Gold #2 — DHARANI + RELIC_IMAGE/幢影)
    "T20n1060",   # 《千手千眼大悲心陀羅尼經》 (Gold #3 — DHARANI + BUDDHA_NAME)
    "T14n0450",   # 《藥師琉璃光如來本願功德經》 (Gold #4 — SUTRA + BUDDHA_NAME + PRACTICE_OFFERING)
    "T08n0235",   # 《金剛般若波羅蜜經》 (Gold #5 — SUTRA comparative merit & praise)
    "T13n0412",   # 《地藏菩薩本願經》 (Gold #6 — SUTRA + BUDDHA_NAME + RELIC_IMAGE + PRACTICE_OFFERING)
    "T09n0262",   # 《妙法蓮華經》 (Gold #7 — SUTRA + DHARANI + BUDDHA_NAME)
    "T12n0366",   # 《佛說阿彌陀經》 (Mixed control — BUDDHA_NAME + SUTRA)
    "T08n0251",   # 《般若波羅蜜多心經》 (Short flagship — DHARANI praise)
    "T19n1022A",  # 《寶篋印陀羅尼經》 (DHARANI + RELIC_IMAGE/塔 + SUTRA)
    # 3 Non-Merit Genre Controls (must stay hasMerits=False!)
    "T26n1536",
    "T22n1425",
    "X65n1277",
)
PILOT_CBETA_SET: frozenset[str] = frozenset(PILOT_CBETA_IDS)

# Rescues mixed ritual+benefit/praise paragraphs from v2 RITUAL_KALPA exclusion
V3_KALPA_RESCUE_RE = re.compile(
    r"(?:功德|福德|福利|福報|福聚|利益|饒益|成就|悉地|滿願|所求|如意|"
    r"滅罪|消罪|消業|除障|除病|愈病|延壽|增壽|護念|守護|衛護|擁護|息災|"
    r"往生|生天|淨土|安樂|不退轉|授記|不可思議|威神|威德|最勝|勝福)"
)

# Ultra-broad inclusive recall filter ONLY for giant texts > 80,000 body chars (e.g. 600-fascicle 大般若經)
V3_BROAD_RECALL_RE = re.compile(
    r"(?:功德|福德|福聚|福利|福報|善根|利益|饒益|獲福|得福|生福|勝福|無量福|"
    r"滅罪|消罪|銷罪|除罪|消業|除障|業障|罪障|罪垢|五逆|十惡|重罪|惡業|地獄|惡道|惡趣|"
    r"往生|淨土|極樂|安樂|生天|善處|不退轉|授記|菩提|成佛|解脫|三昧|宿命|"
    r"護念|守護|衛護|擁護|護持|隨逐|覆護|諸佛.{0,6}護|天龍|鬼神|金剛|羅剎|疫病|疾疫|除病|延壽|增壽|長壽|橫死|怖畏|怨敵|災|難|"
    r"受持|讀誦|書寫|演說|流布|廣宣|聽聞|聞此|聞是|得聞|一經於耳|稱名|念.{0,4}名|禮拜|瞻禮|供養|佩帶|安幢|塔|造像|四句偈|"
    r"不如|勝彼|校量|百分不及一|不可思議|甚難可得|難遭遇|百千萬劫|希有|奇特|最勝|最上|威神|威德|神力|靈驗|成就|悉地|滿願|所求|如意|"
    r"陀羅尼|真言|神呪|神咒|明呪|明咒|密言|心呪|心咒|生淨信|發淨信|信心|信解|歡喜|隨喜|讚歎|贊嘆|稱讚)"
)

# Secondary commentaries / collected works > 30k chars (use broad recall rather than blind full-body scan)
COMMENTARY_OR_COLLECTION_RE = re.compile(
    r"(?:疏|鈔|抄|註|注|解|釋|記|述|科|箋|集|錄|語錄|文集|全集|年譜|傳|史|志|紀|考|譜|懺|儀|規|法事|科儀|目錄|音義|義疏|玄義|文句|合論|通義|直指|講義|略解|懸談|會解|集解|私記|纂要|管見|要解|略疏|大疏|廣疏|演義|通考|指歸|發微)$"
)

# Classical Chinese sentence enders + optional immediately following closing quotes/brackets
_ZH_SENT_END_RE = re.compile(r"[。！？!?]+[」』”’）)\]]*|\n+")
_ZH_SEMI_SPLIT_RE = re.compile(r"[；;]+[」』”’）)\]]*")
_NON_ZH_SENT_END_RE = re.compile(r"(?<=[.!?;])\s+|\n+")


# ==============================================================================
# 2. Lossless Sentence-Offset Splitter (100% Exact Verbatim Slice Recovery)
# ==============================================================================

def split_paragraph_sentences(
    raw_text: str,
    *,
    is_zh: bool = True,
    max_sent_chars: int = 240,
) -> list[dict[str, Any]]:
    """
    Deterministically split `raw_text` into indexed sentences with exact Python
    character offsets `[start, end)` such that:
        raw_text[s["start"]:s["end"]] == s["text"]
    NEVER drops characters or alters rare Unicode / CJK Extension B glyphs (`𠑘`).
    """
    if not raw_text:
        return []

    raw_spans: list[tuple[int, int]] = []
    if is_zh:
        cursor = 0
        for m in _ZH_SENT_END_RE.finditer(raw_text):
            end = m.end()
            if end > cursor:
                raw_spans.append((cursor, end))
            cursor = end
        if cursor < len(raw_text):
            raw_spans.append((cursor, len(raw_text)))
    else:
        cursor = 0
        for m in _NON_ZH_SENT_END_RE.finditer(raw_text):
            end = m.start()
            if end > cursor:
                raw_spans.append((cursor, end))
            cursor = m.end()
        if cursor < len(raw_text):
            raw_spans.append((cursor, len(raw_text)))

    # Sub-split overlong single spans on semicolons (e.g., long comparative chains)
    refined: list[tuple[int, int]] = []
    for s, e in raw_spans:
        seg = raw_text[s:e]
        if is_zh and len(seg) > max_sent_chars and ("；" in seg or ";" in seg):
            sub_cursor = 0
            for sm in _ZH_SEMI_SPLIT_RE.finditer(seg):
                sub_end = sm.end()
                if sub_end > sub_cursor:
                    refined.append((s + sub_cursor, s + sub_end))
                sub_cursor = sub_end
            if sub_cursor < len(seg):
                refined.append((s + sub_cursor, e))
        else:
            refined.append((s, e))

    # Sub-split still-overlong unpunctuated or comma-only spans (e.g. Buddha-name rolls like T14n0440/0443
    # or unpunctuated B/D/G woodblock editions up to 127k chars!) while preserving exact offsets.
    hard_trigger = max(max_sent_chars, 360)
    final_spans: list[tuple[int, int]] = []
    comma_re = re.compile(r"[，,、：:]+[」』”’）)\]]*")
    for s, e in refined:
        seg_len = e - s
        if seg_len <= hard_trigger:
            final_spans.append((s, e))
            continue
        seg = raw_text[s:e]
        if is_zh:
            # First group comma/colon clauses up to max_sent_chars
            clause_ends = [m.end() for m in comma_re.finditer(seg)]
            if clause_ends:
                c_start = 0
                last_good = 0
                for c_end in clause_ends:
                    if c_end - c_start > max_sent_chars and last_good > c_start:
                        final_spans.append((s + c_start, s + last_good))
                        c_start = last_good
                    # If a single comma-less stretch itself exceeds hard_trigger, slice it cleanly
                    while c_end - c_start > hard_trigger:
                        final_spans.append((s + c_start, s + c_start + max_sent_chars))
                        c_start += max_sent_chars
                    last_good = c_end
                if c_start < seg_len:
                    rem = seg_len - c_start
                    if rem > hard_trigger and last_good > c_start:
                        final_spans.append((s + c_start, s + last_good))
                        c_start = last_good
                    while seg_len - c_start > hard_trigger:
                        final_spans.append((s + c_start, s + c_start + max_sent_chars))
                        c_start += max_sent_chars
                    if c_start < seg_len:
                        final_spans.append((s + c_start, e))
            else:
                # Zero punctuation at all: fixed lossless slices of max_sent_chars
                pos = 0
                while pos < seg_len:
                    nxt = min(seg_len, pos + max_sent_chars)
                    final_spans.append((s + pos, s + nxt))
                    pos = nxt
        else:
            # Non-Chinese (Sanskrit): split on whitespace near max_sent_chars
            pos = 0
            while pos < seg_len:
                if seg_len - pos <= hard_trigger:
                    final_spans.append((s + pos, e))
                    break
                cut = seg.rfind(" ", pos + max_sent_chars // 2, min(seg_len, pos + max_sent_chars + 1))
                if cut <= pos:
                    cut = min(seg_len, pos + max_sent_chars)
                final_spans.append((s + pos, s + cut))
                pos = cut
                while pos < seg_len and seg[pos].isspace():
                    pos += 1

    # Trim leading/trailing pure whitespace per span while preserving exact offsets,
    # and merge tiny dangling punctuation-only fragments (<= 3 chars) into previous sentence.
    sentences: list[dict[str, Any]] = []
    for s, e in final_spans:
        while s < e and raw_text[s].isspace():
            s += 1
        while e > s and raw_text[e - 1].isspace():
            e -= 1
        if e <= s:
            continue
        piece = raw_text[s:e]
        if len(piece) <= 3 and sentences and (s - sentences[-1]["end"]) <= 2:
            sentences[-1]["end"] = e
            sentences[-1]["text"] = raw_text[sentences[-1]["start"]:e]
            continue
        sentences.append({
            "sid": len(sentences),
            "start": s,
            "end": e,
            "text": piece,
        })

    if not sentences and raw_text.strip():
        s = 0
        e = len(raw_text)
        while s < e and raw_text[s].isspace():
            s += 1
        while e > s and raw_text[e - 1].isspace():
            e -= 1
        if e > s:
            sentences.append({"sid": 0, "start": s, "end": e, "text": raw_text[s:e]})

    return sentences


def slice_verbatim_from_sentences(
    raw_text: str,
    sentences: list[dict[str, Any]],
    sent_ids: list[int],
) -> tuple[str, int, int] | None:
    """
    Given 0-based `sent_ids` selected by the LLM for a paragraph, deterministically
    recover the exact contiguous verbatim substring from `raw_text` using the stored
    sentence offsets. Returns `(quote_str, start, end)` or `None` if invalid.
    """
    if not raw_text or not sentences or not sent_ids:
        return None
    valid_ids = sorted({int(i) for i in sent_ids if isinstance(i, int) and 0 <= i < len(sentences)})
    if not valid_ids:
        return None
    start = sentences[valid_ids[0]]["start"]
    end = sentences[valid_ids[-1]]["end"]
    if not (0 <= start < end <= len(raw_text)):
        return None
    quote = raw_text[start:end].strip()
    if len(quote) < 6:
        return None
    return quote, start, end


# ==============================================================================
# 3. Stage-0 Full-Body Sliding Chunk Builder (Zero Omission + Context Overlap)
# ==============================================================================

def _is_genuine_sutra_title(title: str) -> bool:
    t = pmc.clean_text(title)
    if COMMENTARY_OR_COLLECTION_RE.search(t):
        return False
    # Handle titles with fascicle suffix e.g. 大般若波羅蜜多經(第1卷-第200卷)
    base = re.sub(r"[（(][^()（）]*[）)]$", "", t).strip()
    if COMMENTARY_OR_COLLECTION_RE.search(base):
        return False
    return bool(re.search(r"(?:經|陀羅尼|真言|神呪|神咒|咒經|呪經|儀軌|念誦法|法義)$", base))


def build_v3_cbeta_chunks(
    paragraphs: list[list[str]],
    title: str,
    cid: str,
    col: str,
    *,
    full_scan_max_chars: int = 80_000,
    target_chunk_chars: int = 1600,
    max_chunk_chars: int = 2000,
    max_paras_per_chunk: int = 10,
    max_chunks_giant: int = 60,
) -> dict[str, Any]:
    """
    Build zero-omission sentence-indexed sliding chunks for a CBETA scripture.
    """
    if not paragraphs:
        return {
            "ruleNonMeritGenre": False,
            "scanMode": "empty",
            "includedBodyChars": 0,
            "includedParaCount": 0,
            "chunks": [],
        }

    if pmc.is_hard_non_merit_genre(cid, col, title):
        return {
            "ruleNonMeritGenre": True,
            "scanMode": "rule-non-merit-genre",
            "includedBodyChars": 0,
            "includedParaCount": 0,
            "chunks": [],
        }

    zoned = pmc.segment_cbeta_zones(paragraphs, title)
    z_by_idx = {z["paraIndex"]: z for z in zoned}

    # Rescue mixed RITUAL_KALPA paragraphs that contain praise/merit/efficacy cues!
    body_items: list[dict[str, Any]] = []
    for z in zoned:
        if z["kind"] == "d" or z["zone"] == "DHARANI_BLOCK":
            continue
        if z["zone"] in ("PARATEXT_PREFACE", "PARATEXT_COLOPHON"):
            continue
        raw_txt = z["rawText"]
        if len(raw_txt.strip()) < 8:
            continue
        if z["include"]:
            body_items.append(z)
        elif z["zone"] == "RITUAL_KALPA" and V3_KALPA_RESCUE_RE.search(z["text"]):
            rescued = dict(z)
            rescued["include"] = True
            body_items.append(rescued)

    included_body_chars = sum(len(z["rawText"]) for z in body_items)
    is_sutra = _is_genuine_sutra_title(title)

    # Decide full-body 100% scan vs broad-recall scan
    # - ALL pilot/gold sutras AND ALL genuine sutras <= 80,000 body chars AND ALL non-commentaries <= 30,000 chars:
    #   100.00% FULL-BODY ZERO-OMISSION SCAN!
    # - Giant mega-sutras (> 80,000 chars) or long commentaries (> 30,000 chars):
    #   Ultra-broad inclusive recall (`V3_BROAD_RECALL_RE`) + ±1 neighbor paragraphs!
    do_full_scan = (
        cid in PILOT_CBETA_SET
        or (is_sutra and included_body_chars <= full_scan_max_chars)
        or (not is_sutra and included_body_chars <= 30_000)
    )

    if do_full_scan:
        selected_items = body_items
        scan_mode = "full-body-100pct"
    else:
        hit_pos: set[int] = set()
        for pos, z in enumerate(body_items):
            if V3_BROAD_RECALL_RE.search(z["text"]):
                hit_pos.add(pos)
                if pos > 0 and len(body_items[pos - 1]["rawText"]) <= 900:
                    hit_pos.add(pos - 1)
                if pos + 1 < len(body_items) and len(body_items[pos + 1]["rawText"]) <= 900:
                    hit_pos.add(pos + 1)
        selected_items = [body_items[p] for p in sorted(hit_pos)]
        scan_mode = "broad-recall-giant"

    if not selected_items:
        return {
            "ruleNonMeritGenre": False,
            "scanMode": scan_mode,
            "includedBodyChars": included_body_chars,
            "includedParaCount": 0,
            "chunks": [],
        }

    # Build sentence-indexed paragraph entries
    indexed_paras: list[dict[str, Any]] = []
    for z in selected_items:
        pidx = z["paraIndex"]
        raw_txt = z["rawText"]
        sents = split_paragraph_sentences(raw_txt, is_zh=True, max_sent_chars=240)
        if not sents:
            continue
        # Detect immediate preceding dhāraṇī block within 2 paragraphs for object disambiguation!
        near_dharani = any(
            (pidx - off) in z_by_idx and z_by_idx[pidx - off]["zone"] == "DHARANI_BLOCK"
            for off in (1, 2)
        )
        indexed_paras.append({
            "paraIndex": pidx,
            "sectionHeading": z.get("sectionHeading") or "",
            "zone": z.get("zone") or "BODY_EXPOSITION",
            "nearDharani": near_dharani,
            "charLen": len(raw_txt),
            "sentences": sents,
        })

    # Pack sequentially into dense ~1,600-char chunks (split mega-paragraphs > max_chunk_chars across sentence slices!)
    raw_chunks: list[list[dict[str, Any]]] = []
    cur: list[dict[str, Any]] = []
    cur_chars = 0

    for p in indexed_paras:
        p_len = p["charLen"]
        if p_len > max_chunk_chars:
            if cur:
                raw_chunks.append(cur)
                cur = []
                cur_chars = 0
            # Split single mega-paragraph's sentences into sub-chunks preserving exact parent `paraIndex` & `sid`
            sub_sents: list[dict[str, Any]] = []
            sub_len = 0
            for s in p["sentences"]:
                if sub_sents and (sub_len + len(s["text"]) > max_chunk_chars):
                    raw_chunks.append([{**p, "sentences": sub_sents, "charLen": sub_len}])
                    sub_sents = []
                    sub_len = 0
                sub_sents.append(s)
                sub_len += len(s["text"])
            if sub_sents:
                raw_chunks.append([{**p, "sentences": sub_sents, "charLen": sub_len}])
            continue

        if cur and (cur_chars + p_len > target_chunk_chars or len(cur) >= max_paras_per_chunk):
            raw_chunks.append(cur)
            cur = []
            cur_chars = 0
        cur.append(p)
        cur_chars += p_len

    if cur:
        raw_chunks.append(cur)

    # For giant texts > 80k chars, cap evenly across scripture if extreme (> max_chunks_giant)
    if not do_full_scan and len(raw_chunks) > max_chunks_giant:
        # Stratified quartile sampling keeping full coverage of start, middle, and transmission tail
        step = len(raw_chunks) / max_chunks_giant
        picked = sorted({min(len(raw_chunks) - 1, int(k * step)) for k in range(max_chunks_giant)})
        # Always include final 3 chunks (transmission/circulation section!)
        for tail_i in range(max(0, len(raw_chunks) - 3), len(raw_chunks)):
            if tail_i not in picked:
                picked.append(tail_i)
        picked = sorted(set(picked))[:max_chunks_giant]
        raw_chunks = [raw_chunks[i] for i in picked]

    # Attach preceding read-only context (`contextBefore`) to every chunk for accurate object disambiguation!
    final_chunks: list[dict[str, Any]] = []
    for ci, para_list in enumerate(raw_chunks):
        first_pidx = para_list[0]["paraIndex"]
        ctx_lines: list[str] = []
        # Look back up to 3 paragraphs before `first_pidx` for immediate context (heading / dhāraṇī / preceding speech)
        for back in range(max(0, first_pidx - 3), first_pidx):
            zb = z_by_idx.get(back)
            if not zb:
                continue
            if zb["zone"] == "DHARANI_BLOCK":
                ctx_lines.append(f"[段#{back} · 陀罗尼咒文本体（五不翻省略）]")
            elif zb["kind"] == "h" and zb.get("sectionHeading"):
                ctx_lines.append(f"[段#{back} · 品题] {zb['sectionHeading'][:60]}")
            elif zb["include"] and zb["rawText"].strip():
                snippet = zb["rawText"].strip()
                if len(snippet) > 160:
                    snippet = "…" + snippet[-155:]
                ctx_lines.append(f"[段#{back} · 前文] {snippet}")
        context_before = "\n".join(ctx_lines[-2:])  # At most 2 concise context lines

        final_chunks.append({
            "chunkIndex": ci,
            "sourceRef": cid,
            "sourceLang": "lzh",
            "contextBefore": context_before,
            "paragraphs": para_list,
        })

    return {
        "ruleNonMeritGenre": False,
        "scanMode": scan_mode,
        "includedBodyChars": included_body_chars,
        "includedParaCount": len(indexed_paras),
        "chunks": final_chunks,
    }


def assign_v3_priority_tier(
    cid: str,
    col: str,
    title: str,
    dharani_count: int,
    included_body_chars: int,
    has_curated_link: bool,
) -> int:
    """
    Deterministic priority tiering for Colab batch processing:
      - Tier 0: Pilot & Gold-7 + A114n1504 + Non-merit Controls (14 sutras)
      - Tier 1: All curated-linked, dhāraṇī-bearing, or core Taishō/A/K/F sūtras (<= 80k chars)
      - Tier 2: Remaining genuine sūtras (<= 80k chars) & giant sūtras (> 80k chars)
      - Tier 3: Commentaries / sub-commentaries / collections
    """
    if cid in PILOT_CBETA_SET:
        return 0
    is_sutra = _is_genuine_sutra_title(title)
    m_vol = re.match(r"^T(\d{2})n", cid) if cid else None
    is_t01_21 = bool(m_vol and 1 <= int(m_vol.group(1)) <= 21)
    if (has_curated_link or dharani_count > 0 or is_t01_21 or col in ("A", "K", "F")) and is_sutra and included_body_chars <= 80_000:
        return 1
    if is_sutra or included_body_chars <= 30_000:
        return 2
    return 3


# ==============================================================================
# 4. Main Builder CLI
# ==============================================================================

def build_v3_corpus(
    repo_root: pathlib.Path,
    canon_dir: pathlib.Path,
    out_path: pathlib.Path,
    *,
    only_ids: set[str] | None = None,
    max_tier: int = 3,
) -> dict[str, Any]:
    t0 = time.time()
    out_path.parent.mkdir(parents=True, exist_ok=True)

    # Identify CBETA IDs linked from curated entries (promotes to Tier 1)
    curated_arr = pmc.load_shard_entries(repo_root, "shard-curated")
    curated_cbeta_ids: set[str] = set()
    for e in curated_arr:
        raw_cid = ((e.get("provenance") or {}).get("cbetaId") or "").strip()
        if raw_cid:
            curated_cbeta_ids.add(pmc.CBETA_ID_ALIASES.get(raw_cid, raw_cid).lower())

    catalog = json.loads(gzip.decompress((canon_dir / "catalog.json.gz").read_bytes()))
    records: list[dict[str, Any]] = []
    stats = {
        "totalCatalog": len(catalog),
        "emitted": 0,
        "ruleNonMerit": 0,
        "fullBody100Pct": 0,
        "broadRecallGiant": 0,
        "totalChunks": 0,
        "byTier": {0: 0, 1: 0, 2: 0, 3: 0},
        "chunksByTier": {0: 0, 1: 0, 2: 0, 3: 0},
    }

    for item in catalog:
        cid = item["id"]
        if only_ids is not None and cid not in only_ids:
            continue
        col = item.get("collection") or cid[0]
        title = item.get("title") or ""
        dharani_count = int(item.get("dharani") or 0)
        fp = canon_dir / "cbeta" / col / f"{cid}.json.gz"
        if not fp.exists():
            continue
        doc = json.loads(gzip.decompress(fp.read_bytes()))
        paras = doc.get("paragraphs") or []

        built = build_v3_cbeta_chunks(paras, title, cid, col)
        tier = assign_v3_priority_tier(
            cid, col, title, dharani_count,
            built["includedBodyChars"],
            cid.lower() in curated_cbeta_ids,
        )
        if tier > max_tier:
            continue

        if built["ruleNonMeritGenre"]:
            stats["ruleNonMerit"] += 1
        elif built["scanMode"] == "full-body-100pct":
            stats["fullBody100Pct"] += 1
        elif built["scanMode"] == "broad-recall-giant":
            stats["broadRecallGiant"] += 1

        n_chunks = len(built["chunks"])
        stats["emitted"] += 1
        stats["totalChunks"] += n_chunks
        stats["byTier"][tier] = stats["byTier"].get(tier, 0) + 1
        stats["chunksByTier"][tier] = stats["chunksByTier"].get(tier, 0) + n_chunks

        records.append({
            "id": f"canon:{cid}",
            "rawId": cid,
            "collection": col,
            "titleZh": title,
            "authorZh": item.get("author") or "",
            "dharaniCount": dharani_count,
            "paraCount": len(paras),
            "tier": tier,
            "ruleNonMeritGenre": built["ruleNonMeritGenre"],
            "scanMode": built["scanMode"],
            "includedBodyChars": built["includedBodyChars"],
            "includedParaCount": built["includedParaCount"],
            "chunks": built["chunks"],
        })

    # Sort deterministically: Tier 0 -> Tier 1 -> Tier 2 -> Tier 3, then Pilot order / dharani desc / id asc
    pilot_rank = {cid: idx for idx, cid in enumerate(PILOT_CBETA_IDS)}
    records.sort(
        key=lambda r: (
            r["tier"],
            pilot_rank.get(r["rawId"], 999999),
            -r["dharaniCount"],
            r["includedBodyChars"],
            r["rawId"],
        )
    )

    with gzip.open(out_path, "wt", encoding="utf-8", compresslevel=6) as gz:
        for r in records:
            gz.write(json.dumps(r, ensure_ascii=False, separators=(",", ":")) + "\n")

    stats["elapsedSec"] = round(time.time() - t0, 2)
    stats["outPath"] = str(out_path)
    stats["outSizeMB"] = round(out_path.stat().st_size / (1024 * 1024), 2)
    return stats


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description="Prepare MERIT-SPEC v3.0 zero-omission sentence-indexed chunks")
    ap.add_argument("--repo-root", type=pathlib.Path, default=pathlib.Path(__file__).resolve().parent.parent)
    ap.add_argument("--canon-dir", type=pathlib.Path, default=pathlib.Path("/home/antigravity/.cache/sarva-canon/canon"))
    ap.add_argument("--out", type=pathlib.Path, default=pathlib.Path("/home/antigravity/.cache/sarva-merits/merits-v3-chunks.jsonl.gz"))
    ap.add_argument("--pilot-only", action="store_true", help="Emit ONLY the 14 Pilot/Gold/A114n1504/Control sutras")
    ap.add_argument("--sutra-ids", type=str, default="", help="Optional comma-separated CBETA IDs")
    ap.add_argument("--max-tier", type=int, default=3, help="Maximum tier to emit (0..3)")
    args = ap.parse_args(argv)

    only_ids: set[str] | None = None
    if args.pilot_only:
        only_ids = set(PILOT_CBETA_IDS)
    elif args.sutra_ids.strip():
        only_ids = {s.strip() for s in args.sutra_ids.split(",") if s.strip()}

    stats = build_v3_corpus(
        args.repo_root,
        args.canon_dir,
        args.out,
        only_ids=only_ids,
        max_tier=args.max_tier,
    )
    print(json.dumps(stats, ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
