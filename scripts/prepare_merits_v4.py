#!/usr/bin/env python3
"""
scripts/prepare_merits_v4.py

Stage-0 Zero-Omission Micro-Chunked Sentence-Indexed Candidate Builder for `MERIT-SPEC v4.0`.

Key root-cause fixes over v3.0:
  1. Fixes the `POST_COLOPHON` permanent-lockup bug in `segment_cbeta_zones`:
     - Single-paragraph closing formulas (`信受奉行`, `作禮而去`, `歡喜奉行`, `合掌而退`) exclude
       ONLY that paragraph (unless it contains substantive merits) and NEVER permanently lock
       out the rest of the scripture. Multi-sutra anthologies (`T01n0026 中阿含經`, `T02n0099`,
       `T21n1336`) and mid-story departures (`T14n0501`) keep 100% of their genuine body prose!
     - True post-colophon (`後序`/`跋`/`題記`/`音義`/donor colophon) still exits cleanly if a new
       sutra (`如是我聞` / new scripture heading) begins.
  2. Eliminates giant-sutra hard truncation (`max_chunks_giant = 60` REMOVED!):
     - ALL non-commentary scriptures <= 150,000 included body chars AND all Pilot/Gold sutras:
       100.00% FULL-BODY ZERO-FILTER SCAN.
     - Ultra-giant mega-sutras (> 150,000 chars, e.g. 600-fascicle 大般若經, 80-fascicle 華嚴經,
       中阿含經) and giant commentaries (> 50,000 chars): ultra-inclusive broad recall + ±2
       neighbor paragraphs with ZERO stratified chunk dropping!
  3. Micro-Chunking (`target_chunk_chars=750`, `max_chunk_chars=1050`, `max_paras_per_chunk=5`):
     - Cuts per-chunk sentence load in half vs v3.0 (eliminates Lost-in-the-Middle & lazy
       start/end-only extraction on dense lists like T20n1060 p=50/51 or T09n0262 p=496).
     - Mega-paragraphs (> 1,050 chars) split across sentences with 2-sentence overlap while
       preserving exact parent `paraIndex` & `sid`.
     - Every chunk carries BOTH `contextBefore` (last 2 preceding items/headings/dhāraṇī markers)
       AND `contextAfter` (read-only preview of the immediately following paragraph) for accurate
       cross-boundary comparative-merit and entity resolution.
  4. Explicit Non-Buddhist Genre Exclusions (`T54n2140..2144`, `F29n1098..1099`, `B28n0158`),
     strict translator/author byline sanitization (aligned with TypeScript `isTranslatorBylineHeading`),
     and broadened `RITUAL_KALPA` merit rescue.
  5. Optional native Sanskrit (`sa-Latn`) GRETIL manuscript sentence-indexed builder (`--include-gretil`)
     with exact `paraIndex` matching `universalSourceService.ts:1404`.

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

_THIS_DIR = pathlib.Path(__file__).resolve().parent
if str(_THIS_DIR) not in sys.path:
    sys.path.insert(0, str(_THIS_DIR))

import prepare_merits_candidates as pmc  # noqa: E402
import prepare_merits_v3 as pm3  # noqa: E402

# ==============================================================================
# 1. Pilot / Gold-Standard v4.0 Set, Non-Buddhist Exclusions & Broad Lexicons
# ==============================================================================

PILOT_V4_CBETA_IDS: tuple[str, ...] = (
    # Core Gold-7 + A114n1504 + Flagships + Regression Sutras
    "T20n1060",   # 《千手千眼大悲心陀羅尼經》 (p=50 十五恶死, p=51 十五善生, p=40 六向偈, 日光/月光多咒)
    "T14n0450",   # 《藥師琉璃光如來本願功德經》 (p=8..19 十二大愿, p=22 恶趣闻名, p=24/25/26/28/29 断尾修复)
    "T09n0262",   # 《妙法蓮華經》 (p=496 普门品七难含怨贼难, p=500/502 校量, p=505 施无畏, 陀罗尼品六咒)
    "T12n0360",   # 《佛說無量壽經》 (p=32..79 四十八愿全覆盖)
    "T20n1153",   # 《大隨求陀羅尼經》 (p=33 拔济地狱偈, p=57 长偈, 多对象区分)
    "T19n0967",   # 《佛頂尊勝陀羅尼經》 (DHARANI + RELIC_IMAGE/幢影 + 延寿)
    "T08n0235",   # 《金剛般若波羅蜜經》 (SUTRA 校量功德 + 四句偈 + 塔庙赞叹)
    "T13n0412",   # 《地藏菩薩本願經》 (二十八种利益 + 七种利益 + 称佛名号)
    "A114n1504",  # 《佛說大乘僧伽吒法義經》 (p=50,51,53,54,59,60 零遗漏)
    "T19n0945",   # 《大佛頂首楞嚴經》 (卷七楞严咒功德 p=384..395 + 护法誓愿)
    "T19n1022A",  # 《寶篋印陀羅尼經》 (舍利塔 + 经典 + 陀罗尼多对象)
    "T08n0251",   # 《般若波羅蜜多心經》 (是大神咒 -> DHARANI!)
    "T14n0501",   # 《佛說沙曷比丘功德經》 (POST_COLOPHON 中途「作禮而去」死锁回归测试!)
    "T01n0018",   # 《信佛功德經》 (零命中回归测试!)
    # Mixed Control (T12n0366: p=0..10 静态七宝池严禁误报, p=11..21 称名/六方赞叹必收)
    "T12n0366",
    # 3 Non-Merit Genre Controls (must stay hasMerits=False!)
    "T26n1536",
    "T22n1425",
    "X65n1277",
)
PILOT_V4_CBETA_SET: frozenset[str] = frozenset(PILOT_V4_CBETA_IDS)

# Explicitly audited non-Buddhist texts in Taishō Vol. 54 / Fangshan / B canon
# (Nestorian Christian, Manichaean, Daoist, secular treatises — must stay rule-non-merit-genre)
NON_BUDDHIST_EXCLUDED_IDS: frozenset[str] = frozenset({
    "T54n2140",
    "T54n2141A",
    "T54n2141B",
    "T54n2142",
    "T54n2144",
    "F29n1098",
    "F29n1099",
    "B28n0158",
})

# GRETIL mantra-only witnesses that must NOT emit fabricated merits (aligned with audit-fix-curated-merits.test.ts)
GRETIL_SKIP_FILES: frozenset[str] = frozenset({
    "mahpratu.htm",  # canonical-gretil-mahapratisara is mantra-only witness; full merits come from Hidas edition
})

# Broadened rescue of mixed ritual+benefit/efficacy paragraphs in esoteric tantras
V4_KALPA_RESCUE_RE = re.compile(
    r"(?:功德|福德|福利|福報|福聚|利益|饒益|成就|悉地|滿願|所求|如意|皆遂|稱遂|"
    r"滅罪|消罪|消業|除障|除病|愈病|治病|延壽|增壽|延命|長壽|護念|守護|衛護|擁護|息災|"
    r"往生|生天|淨土|安樂|安隱|不退轉|授記|不可思議|威神|威德|神力|靈驗|最勝|勝福|"
    r"消滅|除滅|解脫|降伏|伏魔|辟除|免難|無畏|一切皆成|必得成就|皆得成就|無不成就|速得成就|"
    r"設我得佛|大願|誓願|增福|富饒|吉祥|敬愛|攝召|增益)"
)

# High-recall merit/vow/efficacy regex used ONLY for ultra-giant genuine sutras (>150k body chars, ~28 sutras)
# NOTE: NO chunk cap is ever applied after this filter! Avoids bare single-char `難` (matches 阿難!) or generic `智慧/菩提`.
V4_MEGA_BROAD_RECALL_RE = re.compile(
    r"(?:功德|福德|福聚|福利|福報|利益|饒益|獲福|得福|生福|勝福|無量福|福不唐捐|"
    r"滅罪|消罪|銷罪|除罪|消業|除障|業障|罪障|罪垢|五逆|十惡|重罪|惡業|"
    r"消滅|銷滅|除滅|滅盡|永離|解脫|度脫|拔濟|救度|救護|免難|脫難|除災|息災|度苦|離苦|苦惱皆息|自摧折|自枯竭|"
    r"往生|淨土|極樂|安樂|安隱|生天|善處|善道|還生人中|不退轉|授記|宿命|"
    r"護念|守護|衛護|擁護|護持|隨逐|覆護|諸佛.{0,6}護|疫病|疾疫|除病|愈病|治病|延壽|增壽|長壽|橫死|惡死|善生|無畏|怨敵|怨賊|刀杖|火不能燒|水不能溺|災難|諸難|八難|七難|厄難|橫難|災厄|災橫|"
    r"受持|讀誦|書寫|演說|流布|廣宣|聞此|聞是|得聞|暫聞|纔聞|一經於耳|一歷耳根|稱名|念.{0,6}名|名號|瞻禮|佩帶|帶持|安幢|佛塔|經塔|寶塔|舍利塔|塔廟|起塔|造塔|造像|形像|四句偈|一偈一句|"
    r"勝彼|勝前|校量|百分不及一|正等無異|不可思議|甚難可得|難遭遇|難可值遇|難可信解|百千萬劫|最勝|最上|威神|威德|神力|靈驗|悉地|滿願|所求|如意|皆遂|"
    r"設我得佛|不取正覺|第[一二三四五六七八九十百]+大願|願我來世|本願|誓願|誓當|"
    r"一者.{1,40}二者|十種利益|十五種|二十八種|七種利益|四種利益|八種利益|"
    r"神呪|神咒|明呪|明咒|密言|心呪|心咒|大明|生淨信|發淨信|稱讚|稱揚|讚歎)"
)

# Focused merit/efficacy recall regex used ONLY for giant non-sutra commentaries/histories/encyclopedias (>50k chars, Tier 3)
V4_COMMENTARY_MERIT_RE = re.compile(
    r"(?:功德|福德|福聚|福利|福報|利益|饒益|獲福|得福|勝福|無量福|福不唐捐|"
    r"滅罪|消罪|銷罪|除罪|消業|除障|免難|脫難|除災|息災|苦惱皆息|自摧折|自枯竭|"
    r"往生|還生人中|不退轉|護念|守護|衛護|擁護|延壽|增壽|除病|愈病|治病|橫死|惡死|善生|無畏|火不能燒|水不能溺|"
    r"受持|讀誦|書寫|暫聞|一經於耳|一歷耳根|稱名|名號|佩帶|帶持|安幢|如佛塔廟|四句偈|"
    r"勝彼|勝前|校量|百分不及一|正等無異|不可思議.{0,12}(?:功德|福德|威力|神力)|難遭遇|威神之力|靈驗|悉地|滿願|所求如意|"
    r"設我得佛|不取正覺|第[一二三四五六七八九十百]+大願|願我來世|誓願護持|"
    r"十種利益|十五種|二十八種|七種利益|四種利益|神呪|神咒|明呪|明咒)"
)

# True post-sutra donor/scribe colophon markers (only valid near end of file)
POST_DONOR_COLOPHON_RE = re.compile(
    r"(?:謹施淨財|書經沙門|鐫字比丘|此真言梵本缺|已上題目見于別本|發心寫.{0,12}經一卷|"
    r"延享改元|元祿.{0,8}年|建久.{0,8}年|讐挍|再校了|謹誌。$|敬刊|重刊|"
    r"^維(?:皇統|大唐|大宋|大明|大元|天聖|景德|永樂|萬曆|乾隆))"
)

# Strict byline detector synchronized with TypeScript `isTranslatorBylineHeading`
V4_EXTRA_BYLINE_RE = re.compile(
    r"(?:失[譯译]|闕[譯译]|缺[譯译]|不載[譯译]人|未詳(?:撰|作|[譯译])者|"
    r"代[譯译]失三藏名|奉[詔诏制敕勅](?:同|重)?(?:[譯译]|翻[譯译]|解[釋释]|撰|修|定|集|述)|"
    r"西天[譯译][經经]三藏|開府儀同三司|开府仪同三司|特進試鴻臚卿|"
    r"(?:大唐|大宋|大明|姚秦|後秦|東晉|西晉|北涼|劉宋|元魏|後魏|北魏|蕭梁|罽賓|于闐|天竺|西天|摩竭提).{0,24}(?:[譯译]|撰|述|集|錄|造)[）)]?$)"
)


# Non-merit phonetic glossaries & pure name-index lists that are neither sutras nor merit expositions
V4_EXTRA_NON_MERIT_TITLE_RE = re.compile(
    r"(?:大藏音$|一切經音義|翻梵語|佛菩薩名集$|諸佛菩薩名號集$|語要$|語錄$)"
)


def is_hard_non_merit_genre_v4(cid: str, col: str, title: str) -> bool:
    if cid in NON_BUDDHIST_EXCLUDED_IDS:
        return True
    if V4_EXTRA_NON_MERIT_TITLE_RE.search((title or "").strip()):
        return True
    return pmc.is_hard_non_merit_genre(cid, col, title)


def is_byline_heading_v4(raw: str) -> bool:
    s = pmc.clean_text(raw)
    if not s:
        return False
    if pmc.is_byline_heading(s):
        return True
    if V4_EXTRA_BYLINE_RE.search(s):
        return True
    return False


# ==============================================================================
# 2. Fixed Stage-0 Zone Segmenter (Zero POST_COLOPHON Permanent-Lockup Bug!)
# ==============================================================================

def segment_cbeta_zones_v4(
    paragraphs: list[list[str]],
    title: str = "",
) -> list[dict[str, Any]]:
    """
    Production O(n) `三分科經` + Paratext Gate v4.0 over all paragraphs of a CBETA text.

    Critical fixes over v2/v3 (`pmc.segment_cbeta_zones`):
      1. `COLOPHON_SUTRA_END_RE` (`信受奉行`, `作禮而去`, `歡喜奉行`, `合掌而退`) NEVER locks
         `state = "POST_COLOPHON"` permanently! It only excludes THAT SINGLE paragraph (when
         lacking substantive merit predicates). This eliminates catastrophic truncation on:
           - Multi-sutra collections (`T01n0026 中阿含經`: +1,859 recovered body paragraphs!)
           - Short/medium sutras with mid-story `作禮而去` (`T14n0501`: +7 recovered paragraphs!)
      2. Explicit post-colophon headings (`後序/跋/題記/音義/附錄` after `saw_body`) or tail donor
         colophons enter `POST_COLOPHON`, AND encountering a new `如是我聞` or new sutra/chapter
         heading resets `POST_COLOPHON` back to `BODY` cleanly.
      3. Strict translator/author byline guard ensures ZERO bylines enter `sectionHeading`.
      4. Broadened `V4_KALPA_RESCUE_RE` rescues mixed ritual+merit paragraphs cleanly.
    """
    n = len(paragraphs)
    out: list[dict[str, Any]] = []
    state = "INIT"  # INIT, PREFACE, NIDANA, BODY, TRANSMISSION, POST_COLOPHON
    saw_body = False
    current_heading = ""
    nidana_streak = 0
    last_closing_pidx = -999

    for i, p in enumerate(paragraphs):
        if len(p) < 2:
            continue
        kind = p[0]
        raw_verbatim = p[1] if isinstance(p[1], str) else ""
        raw = pmc.clean_text(raw_verbatim)

        # 1. Explicit dhāraṇī block
        if kind == "d":
            out.append({
                "paraIndex": i, "kind": kind, "zone": "DHARANI_BLOCK",
                "include": False, "sectionHeading": current_heading,
                "text": raw, "rawText": raw_verbatim,
            })
            continue

        # 2. Empty or catalog line (e.g. No. 1153)
        if not raw or pmc.CATALOG_HEAD_RE.match(raw):
            zone = "PARATEXT_PREFACE" if not saw_body else "PARATEXT_COLOPHON"
            out.append({
                "paraIndex": i, "kind": kind, "zone": zone,
                "include": False, "sectionHeading": "",
                "text": raw, "rawText": raw_verbatim,
            })
            continue

        # 3. Heading classification (`kind == 'h'`)
        if kind == "h":
            h_type = "translator" if is_byline_heading_v4(raw) else pmc.classify_heading(raw, title)
            if h_type == "preface":
                if saw_body and pmc.POST_COLOPHON_HEAD_RE.search(raw):
                    state = "POST_COLOPHON"
                    zone = "PARATEXT_COLOPHON"
                else:
                    state = "PREFACE"
                    zone = "PARATEXT_PREFACE"
            elif h_type == "translator":
                if state == "PREFACE" and pmc.BYLINE_TRANSLATOR_EXIT_RE.search(raw) and not pmc.BYLINE_AUTHOR_ONLY_END_RE.search(raw):
                    state = "INIT"
                zone = "PARATEXT_COLOPHON" if state == "POST_COLOPHON" else "PARATEXT_PREFACE"
            elif h_type in ("title", "fascicle"):
                if state == "PREFACE":
                    state = "INIT"
                # Closing-title repeat immediately after a closing formula near the end of a sutra
                # (e.g. T12n0366 p=22 `作禮而去` -> p=23 `佛說阿彌陀經` -> Song-dynasty appended note):
                # Enters POST_COLOPHON (still resets automatically if a new `如是我聞` sub-sutra begins!).
                if h_type == "title" and saw_body and i >= int(n * 0.70) and (i - last_closing_pidx) <= 2:
                    state = "POST_COLOPHON"
                # A new fascicle heading after a mid-collection postscript re-opens body!
                elif state == "POST_COLOPHON" and i < int(n * 0.92):
                    state = "BODY"
                if h_type == "fascicle" and saw_body and "序品" in current_heading:
                    current_heading = ""
                zone = "PARATEXT_COLOPHON" if state == "POST_COLOPHON" else ("PARATEXT_PREFACE" if not saw_body else "BODY_EXPOSITION")
            elif h_type == "chapter":
                if state == "PREFACE":
                    state = "INIT"
                if state == "POST_COLOPHON":
                    # Multi-sutra anthology (e.g. 中阿含經) starting a new numbered sub-sutra/chapter!
                    if i < int(n * 0.95) and (pmc.CHAPTER_PIN_RE.search(raw) or raw.endswith("經")):
                        state = "BODY"
                        current_heading = raw
                        zone = "BODY_EXPOSITION"
                    else:
                        zone = "PARATEXT_COLOPHON"
                else:
                    current_heading = raw
                    if "序品" in raw:
                        state = "NIDANA"
                        nidana_streak = 0
                        zone = "NIDANA_ASSEMBLY"
                    elif pmc.TRANSMISSION_HEAD_RE.search(raw):
                        state = "TRANSMISSION"
                        saw_body = True
                        zone = "TRANSMISSION_MERITS"
                    else:
                        if state in ("INIT", "NIDANA"):
                            state = "BODY"
                        saw_body = True
                        zone = "BODY_EXPOSITION"
            else:
                zone = "PARATEXT_COLOPHON" if state == "POST_COLOPHON" else ("PARATEXT_PREFACE" if state == "PREFACE" else "BODY_EXPOSITION")

            out.append({
                "paraIndex": i, "kind": kind, "zone": zone,
                "include": False, "sectionHeading": current_heading,
                "text": raw, "rawText": raw_verbatim,
            })
            continue

        # 4. Prose / Gāthā paragraphs (`kind == 't'` or other non-`d`/non-`h`)
        # 4a. Mid-file or post-sutra liturgical dedication / colophon notes
        if pmc.DEDICATION_COLOPHON_RE.search(raw[:140]):
            out.append({
                "paraIndex": i, "kind": kind, "zone": "PARATEXT_COLOPHON",
                "include": False, "sectionHeading": current_heading,
                "text": raw, "rawText": raw_verbatim,
            })
            continue

        # 4a2. Tail donor / printer / collation colophon (final 10% of text, short paragraph)
        if i >= int(n * 0.90) and len(raw) < 260 and POST_DONOR_COLOPHON_RE.search(raw):
            out.append({
                "paraIndex": i, "kind": kind, "zone": "PARATEXT_COLOPHON",
                "include": False, "sectionHeading": current_heading,
                "text": raw, "rawText": raw_verbatim,
            })
            continue

        # 4b. Unmarked phonetic dhāraṇī or raw Latin IAST mis-tagged as `kind == 't'`
        if pmc.is_unmarked_phonetic_dharani(raw):
            out.append({
                "paraIndex": i, "kind": kind, "zone": "DHARANI_BLOCK",
                "include": False, "sectionHeading": current_heading,
                "text": raw, "rawText": raw_verbatim,
            })
            continue

        # 4c. Post-colophon stays excluded UNLESS a new `如是我聞` starts a new sub-sutra!
        if state == "POST_COLOPHON":
            if pmc.RU_SHI_RE.search(raw[:120]):
                state = "BODY" if pmc.INLINE_SPEECH_START_RE.search(raw) else "NIDANA"
                if state == "BODY":
                    saw_body = True
                else:
                    nidana_streak = 1
                out.append({
                    "paraIndex": i, "kind": kind, "zone": "NIDANA_ASSEMBLY",
                    "include": False, "sectionHeading": current_heading,
                    "text": raw, "rawText": raw_verbatim,
                })
                continue
            out.append({
                "paraIndex": i, "kind": kind, "zone": "PARATEXT_COLOPHON",
                "include": False, "sectionHeading": current_heading,
                "text": raw, "rawText": raw_verbatim,
            })
            continue

        # 4d. Active PREFACE stays excluded unless `如是我聞` explicitly starts the sutra
        if state == "PREFACE":
            if pmc.RU_SHI_RE.search(raw[:120]):
                state = "BODY" if pmc.INLINE_SPEECH_START_RE.search(raw) else "NIDANA"
                if state == "BODY":
                    saw_body = True
                else:
                    nidana_streak = 1
                out.append({
                    "paraIndex": i, "kind": kind, "zone": "NIDANA_ASSEMBLY",
                    "include": False, "sectionHeading": current_heading,
                    "text": raw, "rawText": raw_verbatim,
                })
                continue
            out.append({
                "paraIndex": i, "kind": kind, "zone": "PARATEXT_PREFACE",
                "include": False, "sectionHeading": "",
                "text": raw, "rawText": raw_verbatim,
            })
            continue

        # 4e. Unheaded opening preface guard (before body begins)
        if not saw_body and i < 15 and pmc.PREFACE_BODY_STRONG_RE.search(raw[:160]):
            state = "PREFACE"
            out.append({
                "paraIndex": i, "kind": kind, "zone": "PARATEXT_PREFACE",
                "include": False, "sectionHeading": "",
                "text": raw, "rawText": raw_verbatim,
            })
            continue

        # 4f. `如是我聞` opening formula
        if pmc.RU_SHI_RE.search(raw[:120]) and (not saw_body or i < 30 or "序品" in current_heading):
            if pmc.INLINE_SPEECH_START_RE.search(raw):
                has_strict_inline = bool(
                    pmc.STRICT_PRACTITIONER_COND_RE.search(raw) and pmc.STRICT_BENEFIT_RE.search(raw)
                )
                state = "BODY"
                saw_body = True
                out.append({
                    "paraIndex": i, "kind": kind,
                    "zone": "BODY_EXPOSITION" if has_strict_inline else "NIDANA_ASSEMBLY",
                    "include": has_strict_inline,
                    "sectionHeading": current_heading,
                    "text": raw, "rawText": raw_verbatim,
                })
            else:
                state = "NIDANA"
                nidana_streak = 1
                out.append({
                    "paraIndex": i, "kind": kind, "zone": "NIDANA_ASSEMBLY",
                    "include": False, "sectionHeading": current_heading,
                    "text": raw, "rawText": raw_verbatim,
                })
            continue

        _strict_merit_cached: bool | None = None

        def _has_strict_merit() -> bool:
            nonlocal _strict_merit_cached
            if _strict_merit_cached is None:
                _strict_merit_cached = bool(
                    pmc.STRICT_PRACTITIONER_COND_RE.search(raw) and pmc.STRICT_BENEFIT_RE.search(raw)
                )
            return _strict_merit_cached

        # 4g. Inside NIDANA state (or explicit `序品` chapter without strict practitioner+benefit merits!)
        if "序品" in current_heading and not _has_strict_merit():
            nidana_streak += 1
            out.append({
                "paraIndex": i, "kind": kind, "zone": "NIDANA_ASSEMBLY",
                "include": False, "sectionHeading": current_heading,
                "text": raw, "rawText": raw_verbatim,
            })
            continue
        if state == "NIDANA":
            rollcall = pmc.is_rollcall_para(raw)
            if rollcall and not _has_strict_merit():
                nidana_streak += 1
                out.append({
                    "paraIndex": i, "kind": kind, "zone": "NIDANA_ASSEMBLY",
                    "include": False, "sectionHeading": current_heading,
                    "text": raw, "rawText": raw_verbatim,
                })
                continue
            state = "BODY"
            saw_body = True

        # 4h. Mid-body roll-call / light-ray display guard
        if len(raw) < 420 and pmc.is_rollcall_para(raw) and not _has_strict_merit():
            out.append({
                "paraIndex": i, "kind": kind, "zone": "NIDANA_ASSEMBLY",
                "include": False, "sectionHeading": current_heading,
                "text": raw, "rawText": raw_verbatim,
            })
            continue

        # 4i. Sutra closing formula (`信受奉行`, `作禮而去`, `奉教修行`, `合掌而退`):
        #     v4.0 FIX: Exclude ONLY this single closing formula paragraph (when pure closing),
        #     NEVER lock `state = "POST_COLOPHON"` permanently on its own!
        is_near_end = i >= max(n - 5, int(n * 0.70))
        if (
            len(raw) < 180
            and pmc.COLOPHON_SUTRA_END_RE.search(raw)
            and (is_near_end or re.search(r"(?:聞佛所說|佛說是經已|佛說此經已|說此經已|皆大歡喜)", raw))
            and not _has_strict_merit()
        ):
            last_closing_pidx = i
            out.append({
                "paraIndex": i, "kind": kind, "zone": "PARATEXT_COLOPHON",
                "include": False, "sectionHeading": current_heading,
                "text": raw, "rawText": raw_verbatim,
            })
            continue

        # 4j. Pure ritual manual (`kalpa`) without benefit/efficacy cues
        if pmc.KALPA_ONLY_RE.search(raw) and not V4_KALPA_RESCUE_RE.search(raw):
            saw_body = True
            out.append({
                "paraIndex": i, "kind": kind, "zone": "RITUAL_KALPA",
                "include": False, "sectionHeading": current_heading,
                "text": raw, "rawText": raw_verbatim,
            })
            continue

        # 4k. Canonical body or transmission merits
        saw_body = True
        zone = "TRANSMISSION_MERITS" if (state == "TRANSMISSION" or i >= int(n * 0.80)) else "BODY_EXPOSITION"
        out.append({
            "paraIndex": i, "kind": kind, "zone": zone,
            "include": True, "sectionHeading": current_heading,
            "text": raw, "rawText": raw_verbatim,
        })

    return out


# ==============================================================================
# 3. Stage-0 Micro-Chunk Builder (Zero Giant Cap + Overlap + Bidirectional Context)
# ==============================================================================

def build_v4_cbeta_chunks(
    paragraphs: list[list[str]],
    title: str,
    cid: str,
    col: str,
    *,
    full_scan_max_chars: int = 150_000,
    commentary_full_max_chars: int = 50_000,
    target_chunk_chars: int = 750,
    max_chunk_chars: int = 1050,
    max_paras_per_chunk: int = 5,
    mega_para_overlap_sents: int = 2,
) -> dict[str, Any]:
    """
    Build zero-omission micro-chunked sentence-indexed packets for a CBETA scripture.
    """
    if not paragraphs:
        return {
            "ruleNonMeritGenre": False,
            "scanMode": "empty",
            "includedBodyChars": 0,
            "includedParaCount": 0,
            "chunks": [],
        }

    if is_hard_non_merit_genre_v4(cid, col, title):
        return {
            "ruleNonMeritGenre": True,
            "scanMode": "rule-non-merit-genre",
            "includedBodyChars": 0,
            "includedParaCount": 0,
            "chunks": [],
        }

    zoned = segment_cbeta_zones_v4(paragraphs, title)
    z_by_idx = {z["paraIndex"]: z for z in zoned}

    body_items: list[dict[str, Any]] = []
    for z in zoned:
        if z["kind"] == "d" or z["zone"] == "DHARANI_BLOCK":
            continue
        if z["zone"] in ("PARATEXT_PREFACE", "PARATEXT_COLOPHON"):
            continue
        raw_txt = z["rawText"]
        if len(raw_txt.strip()) < 6:
            continue
        if z["include"]:
            body_items.append(z)
        elif z["zone"] == "RITUAL_KALPA" and V4_KALPA_RESCUE_RE.search(z["text"]):
            rescued = dict(z)
            rescued["include"] = True
            body_items.append(rescued)

    included_body_chars = sum(len(z["rawText"]) for z in body_items)
    is_sutra = pm3._is_genuine_sutra_title(title)

    # Decide 100% full-body scan vs ultra-inclusive broad-recall (ZERO chunk cap!)
    do_full_scan = (
        cid in PILOT_V4_CBETA_SET
        or (is_sutra and included_body_chars <= full_scan_max_chars)
        or (not is_sutra and included_body_chars <= commentary_full_max_chars)
    )

    if do_full_scan:
        selected_items = body_items
        scan_mode = "full-body-100pct"
    else:
        recall_re = V4_MEGA_BROAD_RECALL_RE if is_sutra else V4_COMMENTARY_MERIT_RE
        nb_offsets = (-2, -1, 1, 2) if is_sutra else (-1, 1)
        hit_pos: set[int] = set()
        for pos, z in enumerate(body_items):
            if recall_re.search(z["text"]):
                hit_pos.add(pos)
                for off in nb_offsets:
                    nb = pos + off
                    if 0 <= nb < len(body_items) and len(body_items[nb]["rawText"]) <= 900:
                        hit_pos.add(nb)
        selected_items = [body_items[p] for p in sorted(hit_pos)]
        scan_mode = "broad-recall-uncapped"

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
        sents = pm3.split_paragraph_sentences(raw_txt, is_zh=True, max_sent_chars=220)
        if not sents:
            continue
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

    # Pack into dense micro-chunks (<= 750..1,050 chars, <= 5 paras, <= 55 sents)
    max_sents_per_chunk = 55
    raw_chunks: list[list[dict[str, Any]]] = []
    cur: list[dict[str, Any]] = []
    cur_chars = 0
    cur_sents = 0

    for p in indexed_paras:
        p_len = p["charLen"]
        p_sents = len(p["sentences"])
        if p_len > max_chunk_chars or p_sents > max_sents_per_chunk:
            if cur:
                raw_chunks.append(cur)
                cur = []
                cur_chars = 0
                cur_sents = 0
            # Split single mega-paragraph across sentence boundaries WITH overlap!
            sents = p["sentences"]
            sub_sents: list[dict[str, Any]] = []
            sub_len = 0
            for s in sents:
                if sub_sents and (sub_len + len(s["text"]) > max_chunk_chars or len(sub_sents) >= max_sents_per_chunk):
                    raw_chunks.append([{**p, "sentences": list(sub_sents), "charLen": sub_len}])
                    # Keep trailing overlap sentences so cross-boundary causes/effects stay intact
                    overlap = sub_sents[-mega_para_overlap_sents:] if mega_para_overlap_sents > 0 else []
                    # Guard against infinite non-progress if overlap itself exceeds 50% of limits
                    while overlap and (sum(len(x["text"]) for x in overlap) > max_chunk_chars * 0.5 or len(overlap) >= max_sents_per_chunk // 2):
                        overlap = overlap[1:]
                    sub_sents = list(overlap)
                    sub_len = sum(len(x["text"]) for x in sub_sents)
                sub_sents.append(s)
                sub_len += len(s["text"])
            if sub_sents:
                raw_chunks.append([{**p, "sentences": list(sub_sents), "charLen": sub_len}])
            continue

        if cur and (cur_chars + p_len > target_chunk_chars or len(cur) >= max_paras_per_chunk or cur_sents + p_sents > max_sents_per_chunk):
            raw_chunks.append(cur)
            cur = []
            cur_chars = 0
            cur_sents = 0
        cur.append(p)
        cur_chars += p_len
        cur_sents += p_sents

    if cur:
        raw_chunks.append(cur)

    # Attach bidirectional read-only context (`contextBefore` + `contextAfter`) to every chunk!
    final_chunks: list[dict[str, Any]] = []
    max_pidx = len(paragraphs) - 1
    for ci, para_list in enumerate(raw_chunks):
        first_pidx = para_list[0]["paraIndex"]
        last_pidx = para_list[-1]["paraIndex"]

        ctx_before_lines: list[str] = []
        for back in range(max(0, first_pidx - 3), first_pidx):
            zb = z_by_idx.get(back)
            if not zb:
                continue
            if zb["zone"] == "DHARANI_BLOCK":
                ctx_before_lines.append(f"[段#{back} · 陀罗尼咒文本体（五不翻省略）]")
            elif zb["kind"] == "h" and zb.get("sectionHeading") and not is_byline_heading_v4(zb["rawText"]):
                ctx_before_lines.append(f"[段#{back} · 品题] {zb['sectionHeading'][:60]}")
            elif zb["include"] and zb["rawText"].strip():
                snippet = zb["rawText"].strip()
                if len(snippet) > 220:
                    snippet = "…" + snippet[-215:]
                ctx_before_lines.append(f"[段#{back} · 前文] {snippet}")
        context_before = "\n".join(ctx_before_lines[-2:])

        ctx_after = ""
        for fwd in range(last_pidx + 1, min(max_pidx + 1, last_pidx + 3)):
            zf = z_by_idx.get(fwd)
            if not zf:
                continue
            if zf["zone"] == "DHARANI_BLOCK":
                ctx_after = f"[段#{fwd} · 后文为陀罗尼咒文本体]"
                break
            if zf["include"] and zf["rawText"].strip():
                snip = zf["rawText"].strip()
                if len(snip) > 160:
                    snip = snip[:155] + "…"
                ctx_after = f"[段#{fwd} · 后文] {snip}"
                break

        final_chunks.append({
            "chunkIndex": ci,
            "sourceRef": cid,
            "sourceLang": "lzh",
            "contextBefore": context_before,
            "contextAfter": ctx_after,
            "paragraphs": para_list,
        })

    return {
        "ruleNonMeritGenre": False,
        "scanMode": scan_mode,
        "includedBodyChars": included_body_chars,
        "includedParaCount": len(indexed_paras),
        "chunks": final_chunks,
    }


def build_v4_gretil_chunks(
    lines: list[str],
    entry_id: str,
    gretil_file: str,
    *,
    target_chunk_chars: int = 1200,
    max_chunk_chars: int = 1600,
    max_paras_per_chunk: int = 8,
) -> dict[str, Any]:
    """
    Build sentence-indexed Sanskrit (`sa-Latn`) micro-chunks for a local GRETIL `.htm` text
    with exact 0-indexed `paraIndex` matching `universalSourceService.ts:1404` (`strip_html_lines`).
    """
    if not lines or gretil_file in GRETIL_SKIP_FILES:
        return {
            "ruleNonMeritGenre": False,
            "scanMode": "gretil-skip",
            "includedBodyChars": 0,
            "includedParaCount": 0,
            "chunks": [],
        }

    # Filter out GRETIL metadata headers, license lines, and pure mantra syllable lines
    body_lines: list[tuple[int, str]] = []
    for i, raw_ln in enumerate(lines):
        ln = pmc.clean_text(raw_ln)
        if len(ln) < 20:
            continue
        if pmc.is_mantra_only_sanskrit_line(ln):
            continue
        body_lines.append((i, raw_ln.strip()))

    if not body_lines:
        return {
            "ruleNonMeritGenre": False,
            "scanMode": "gretil-empty",
            "includedBodyChars": 0,
            "includedParaCount": 0,
            "chunks": [],
        }

    total_chars = sum(len(t) for _, t in body_lines)
    # Full scan up to 60k chars; otherwise high-recall Sanskrit phalaśruti filter + ±2 neighbors
    if total_chars <= 60_000:
        selected = body_lines
        scan_mode = "gretil-full-100pct"
    else:
        hits: set[int] = set()
        for pos, (_, txt) in enumerate(body_lines):
            if pmc.SA_MERIT_RE.search(txt):
                for off in (-2, -1, 0, 1, 2):
                    if 0 <= pos + off < len(body_lines):
                        hits.add(pos + off)
        selected = [body_lines[p] for p in sorted(hits)]
        scan_mode = "gretil-broad-recall"

    indexed_paras: list[dict[str, Any]] = []
    for pidx, txt in selected:
        sents = pm3.split_paragraph_sentences(txt, is_zh=False, max_sent_chars=260)
        if not sents:
            continue
        indexed_paras.append({
            "paraIndex": pidx,
            "sectionHeading": "",
            "zone": "BODY_EXPOSITION",
            "nearDharani": False,
            "charLen": len(txt),
            "sentences": sents,
        })

    max_sents_per_chunk = 55
    raw_chunks: list[list[dict[str, Any]]] = []
    cur: list[dict[str, Any]] = []
    cur_chars = 0
    cur_sents = 0
    for p in indexed_paras:
        p_len = p["charLen"]
        p_sents = len(p["sentences"])
        if p_len > max_chunk_chars or p_sents > max_sents_per_chunk:
            if cur:
                raw_chunks.append(cur)
                cur = []
                cur_chars = 0
                cur_sents = 0
            sub_sents: list[dict[str, Any]] = []
            sub_len = 0
            for s in p["sentences"]:
                if sub_sents and (sub_len + len(s["text"]) > max_chunk_chars or len(sub_sents) >= max_sents_per_chunk):
                    raw_chunks.append([{**p, "sentences": list(sub_sents), "charLen": sub_len}])
                    sub_sents = []
                    sub_len = 0
                sub_sents.append(s)
                sub_len += len(s["text"])
            if sub_sents:
                raw_chunks.append([{**p, "sentences": list(sub_sents), "charLen": sub_len}])
            continue
        if cur and (cur_chars + p_len > target_chunk_chars or len(cur) >= max_paras_per_chunk or cur_sents + p_sents > max_sents_per_chunk):
            raw_chunks.append(cur)
            cur = []
            cur_chars = 0
            cur_sents = 0
        cur.append(p)
        cur_chars += p_len
        cur_sents += p_sents
    if cur:
        raw_chunks.append(cur)

    final_chunks = [
        {
            "chunkIndex": ci,
            "sourceRef": gretil_file,
            "sourceLang": "sa-Latn",
            "contextBefore": "",
            "contextAfter": "",
            "paragraphs": para_list,
        }
        for ci, para_list in enumerate(raw_chunks)
    ]
    return {
        "ruleNonMeritGenre": False,
        "scanMode": scan_mode,
        "includedBodyChars": total_chars,
        "includedParaCount": len(indexed_paras),
        "chunks": final_chunks,
    }


def assign_v4_priority_tier(
    cid: str,
    col: str,
    title: str,
    dharani_count: int,
    included_body_chars: int,
    has_curated_link: bool,
) -> int:
    if cid in PILOT_V4_CBETA_SET:
        return 0
    is_sutra = pm3._is_genuine_sutra_title(title)
    m_vol = re.match(r"^T(\d{2})n", cid) if cid else None
    is_t01_21 = bool(m_vol and 1 <= int(m_vol.group(1)) <= 21)
    if (has_curated_link or dharani_count > 0 or is_t01_21 or col in ("A", "K", "F")) and is_sutra:
        return 1
    if is_sutra or included_body_chars <= 50_000:
        return 2
    return 3


# ==============================================================================
# 4. Main Builder CLI
# ==============================================================================

def build_v4_corpus(
    repo_root: pathlib.Path,
    canon_dir: pathlib.Path,
    out_path: pathlib.Path,
    *,
    only_ids: set[str] | None = None,
    max_tier: int = 3,
    include_gretil: bool = False,
) -> dict[str, Any]:
    t0 = time.time()
    out_path.parent.mkdir(parents=True, exist_ok=True)

    curated_arr = pmc.load_shard_entries(repo_root, "shard-curated")
    curated_cbeta_ids: set[str] = set()
    for e in curated_arr:
        raw_cid = ((e.get("provenance") or {}).get("cbetaId") or "").strip()
        if raw_cid:
            curated_cbeta_ids.add(pmc.CBETA_ID_ALIASES.get(raw_cid, raw_cid).lower())

    catalog = json.loads(gzip.decompress((canon_dir / "catalog.json.gz").read_bytes()))
    records: list[dict[str, Any]] = []
    stats: dict[str, Any] = {
        "totalCatalog": len(catalog),
        "emitted": 0,
        "cbetaEmitted": 0,
        "gretilEmitted": 0,
        "ruleNonMerit": 0,
        "fullBody100Pct": 0,
        "broadRecallUncapped": 0,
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

        raw_chars_est = sum(len(p[1]) for p in paras if len(p) > 1 and p[0] != "d")
        prelim_tier = assign_v4_priority_tier(
            cid, col, title, dharani_count,
            raw_chars_est,
            cid.lower() in curated_cbeta_ids,
        )
        if prelim_tier <= 1:
            built = build_v4_cbeta_chunks(paras, title, cid, col, target_chunk_chars=750, max_chunk_chars=1050, max_paras_per_chunk=5)
        else:
            built = build_v4_cbeta_chunks(paras, title, cid, col, target_chunk_chars=1400, max_chunk_chars=1850, max_paras_per_chunk=8)
        tier = assign_v4_priority_tier(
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
        elif built["scanMode"] == "broad-recall-uncapped":
            stats["broadRecallUncapped"] += 1

        n_chunks = len(built["chunks"])
        stats["emitted"] += 1
        stats["cbetaEmitted"] += 1
        stats["totalChunks"] += n_chunks
        stats["byTier"][tier] = stats["byTier"].get(tier, 0) + 1
        stats["chunksByTier"][tier] = stats["chunksByTier"].get(tier, 0) + n_chunks

        records.append({
            "id": f"canon:{cid}",
            "rawId": cid,
            "sourceKind": "cbeta",
            "sourceLang": "lzh",
            "collection": col,
            "titleZh": title,
            "authorZh": item.get("byline") or item.get("author") or "",
            "dharaniCount": dharani_count,
            "paraCount": len(paras),
            "tier": tier,
            "ruleNonMeritGenre": built["ruleNonMeritGenre"],
            "scanMode": built["scanMode"],
            "includedBodyChars": built["includedBodyChars"],
            "includedParaCount": built["includedParaCount"],
            "chunks": built["chunks"],
        })

    # Optional native GRETIL Sanskrit manuscripts
    if include_gretil and only_ids is None:
        gretil_files: dict[str, list[str]] = {}
        for gdir in [repo_root / "public/data/baseline/gretil", repo_root / "data/raw/gretil"]:
            if gdir.exists():
                for fp in sorted(gdir.glob("*.htm")):
                    if fp.name not in gretil_files:
                        gretil_files[fp.name] = pmc.strip_html_lines(fp.read_text("utf-8", errors="ignore"))

        gretil_shard = pmc.load_shard_entries(repo_root, "shard-gretil")
        for e in gretil_shard:
            eid = e.get("id") or ""
            gfile = ((e.get("provenance") or {}).get("gretilFile") or "").strip()
            if not eid or not gfile or gfile not in gretil_files or gfile in GRETIL_SKIP_FILES:
                continue
            lines = gretil_files[gfile]
            built = build_v4_gretil_chunks(lines, eid, gfile)
            if not built["chunks"]:
                continue
            n_chunks = len(built["chunks"])
            stats["emitted"] += 1
            stats["gretilEmitted"] += 1
            stats["totalChunks"] += n_chunks
            stats["byTier"][2] = stats["byTier"].get(2, 0) + 1
            stats["chunksByTier"][2] = stats["chunksByTier"].get(2, 0) + n_chunks
            records.append({
                "id": eid,
                "rawId": gfile,
                "sourceKind": "gretil",
                "sourceLang": "sa-Latn",
                "collection": "GRETIL",
                "titleZh": e.get("titleZh") or e.get("titleSanskritIast") or eid,
                "authorZh": e.get("translatorZh") or "",
                "dharaniCount": len(e.get("verses") or []),
                "paraCount": len(lines),
                "tier": 2,
                "ruleNonMeritGenre": False,
                "scanMode": built["scanMode"],
                "includedBodyChars": built["includedBodyChars"],
                "includedParaCount": built["includedParaCount"],
                "chunks": built["chunks"],
            })

    pilot_rank = {cid: idx for idx, cid in enumerate(PILOT_V4_CBETA_IDS)}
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
    ap = argparse.ArgumentParser(description="Prepare MERIT-SPEC v4.0 zero-omission micro-chunks")
    ap.add_argument("--repo-root", type=pathlib.Path, default=pathlib.Path(__file__).resolve().parent.parent)
    ap.add_argument("--canon-dir", type=pathlib.Path, default=pathlib.Path("/home/antigravity/.cache/sarva-canon/canon"))
    ap.add_argument("--out", type=pathlib.Path, default=pathlib.Path("/home/antigravity/.cache/sarva-merits/merits-v4-chunks.jsonl.gz"))
    ap.add_argument("--pilot-only", action="store_true", help="Emit ONLY the 18 Pilot/Gold/Regression/Control sutras")
    ap.add_argument("--sutra-ids", type=str, default="", help="Optional comma-separated CBETA IDs")
    ap.add_argument("--max-tier", type=int, default=3, help="Maximum tier to emit (0..3)")
    ap.add_argument("--include-gretil", action="store_true", help="Also emit local GRETIL Sanskrit manuscripts")
    args = ap.parse_args(argv)

    only_ids: set[str] | None = None
    if args.pilot_only:
        only_ids = set(PILOT_V4_CBETA_SET)
    elif args.sutra_ids.strip():
        only_ids = {s.strip() for s in args.sutra_ids.split(",") if s.strip()}

    stats = build_v4_corpus(
        args.repo_root,
        args.canon_dir,
        args.out,
        only_ids=only_ids,
        max_tier=args.max_tier,
        include_gretil=args.include_gretil,
    )
    print(json.dumps(stats, ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
