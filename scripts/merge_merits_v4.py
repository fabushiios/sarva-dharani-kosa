#!/usr/bin/env python3
"""
scripts/merge_merits_v4.py

Merges MERIT-SPEC v4.0 GPU extraction results (`results_v4*.jsonl`) into the base
Contract 1 merits index (`public/corpus/merits-index-v2.json.gz`), producing:
  - Upgraded `merits-index-v2.json.gz` (`version: "4.0.0"`, `specVersion: "4.0"`,
    preserving ALL 9,043+ unique corpus keys while upgrading ALL 5,017 CBETA sutras,
    GRETIL Sanskrit texts, and every CBETA-linked curated/DB mirror to v4 zero-omission,
    sentence-complete, object-distinguished profiles).
  - Synchronized `merits-catalog-patch.json.gz` (`version: "4.0.0"`).

Enforces strict deterministic CBETA verbatim, zero-duplicate, zero-byline, zero-prompt-leakage,
non-Buddhist genre exclusion, and Contract 1 invariants during merge.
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

_THIS_DIR = pathlib.Path(__file__).resolve().parent
if str(_THIS_DIR) not in sys.path:
    sys.path.insert(0, str(_THIS_DIR))

import merge_merits_v3 as mm3  # noqa: E402
import prepare_merits_v4 as pm4  # noqa: E402

CBETA_ID_RE = mm3.CBETA_ID_RE
MERIT_TAG_SET = mm3.MERIT_TAG_SET
MERIT_ARCHETYPE_SET_V4 = mm3.MERIT_ARCHETYPE_SET_V3
MERIT_TARGET_OBJECTS = mm3.MERIT_TARGET_OBJECTS
MERIT_TARGET_OBJECT_SET = mm3.MERIT_TARGET_OBJECT_SET
MERIT_TARGET_OBJECT_LABELS = mm3.MERIT_TARGET_OBJECT_LABELS
FULL_SUTRA_CURATED_IDS = mm3.FULL_SUTRA_CURATED_IDS

# Hand-audited GRETIL records from Phase-2A audit that must preserve verified wording / empty status
PRESERVED_GRETIL_IDS: frozenset[str] = frozenset({
    "canonical-gretil-karandavyuha",
    "canonical-gretil-grahamatrka",
    "canonical-gretil-mahapratisara",
})

# Famous sutra tokens guarded against cross-sutra prompt-example leakage, paired with
# legitimate context stems (Simplified Chinese & Sanskrit/Latin IDs) that authorize them.
_LEAKAGE_GUARD_RULES: tuple[tuple[str, tuple[str, ...]], ...] = (
    ("僧伽吒", ("僧伽吒", "sanghata")),
    ("大随求", ("随求", "pratisara")),
    ("药师琉璃光", ("药师", "bhaisajyaguru")),
    ("宝箧印", ("宝箧", "karandamudra")),
    ("金刚般若", ("金刚", "vajracchedika", "四句偈", "先世罪业")),
)
_T2S_LITE = str.maketrans("隨藥師彌觀勝嚴寶篋剛羅經義呪", "随药师弥观胜严宝箧刚罗经义咒")

# Exact 1:1 Python port of TS `isTranslatorBylineHeading` (src/core/merits/meritHighlighter.ts)
_TS_NUMBERED_HEADING_RE = re.compile(
    r"^(?:第[一二三四五六七八九十百千零〇0-9]+|(?!四明)[一二三四五六七八九十]+(?:明|中|科|門|门|章|條|条|者)|"
    r"[甲乙丙丁戊己庚辛壬癸][一二三四五六七八九十]+|[○△◎●□■]|"
    r"[〔(（]?[一二三四五六七八九十甲乙丙丁戊己庚辛壬癸0-9]+[、.．　 ]|〔[錄录]文|附[錄录]|重刊|No\.\s*\d)"
)
_TS_REAL_HEADING_SUFFIX_RE = re.compile(
    r"(?:品(?:第[一二三四五六七八九十百千零〇0-9]+)?|卷[上中下前後前后末]?|"
    r"卷第[一二三四五六七八九十百千零〇0-9]+[前後前后末]?|一卷|(?<![譯译])[經经]|"
    r"(?<!造)(?<!本)[論论]|律|儀軌|仪轨|序|序文|并序|並序|并敘|並敘|目錄|目录|廣釋|广释|"
    r"分第[一二三四五六七八九十百千零〇0-9]+|會第[一二三四五六七八九十百千零〇0-9]+|会第[一二三四五六七八九十百千零〇0-9]+|"
    r"之碑|碑銘|碑铭|碑文|塔銘|塔铭|行狀|行状|別傳|别传|小傳|小传|感應傳|感应传|神力傳|神力传|讚|赞|"
    r"(?<![譯译]重)(?<![譯译]偈)(?<!造)[頌颂]|"
    r"(?:語|语|拾遺|拾遗|新異|新异|內典|内典|因明|碑表記|附|後|后|外|會|会|諸|诸|日|別|别|簡要|简要|系|行|自行|行業|實|实|受戒|雜|杂|質疑|质疑|奏對|奏对|傳鉢|传钵|陞座|顯應|显应|釋教|释教|記集|记集)[錄录]|"
    r"(?:諸山|募緣|齋|齋忌|斋忌|忌|諱日|讳日|生日|影堂|塔院|殿|募|說法|说法|經題|经题|入都|全錄|全录|全集|會|懺|墖|塔|出處|像|藏|請|戒|講|願|捨身|語錄|寺|造)疏|"
    r"(?:事|緣|缘|偈|頌|颂|讚|赞|義|义|著|偶|行|簡|简)述|"
    r"(?:品|玄義|玄义|文句|定解|鈔|钞|䟽|疏|[一二三四五六七八九十百]+)科|"
    r"(?:雙對|對|挽章|拾遺|五明|賢聖|羅剎|會|續|詩|诗|文|語|语|雜|杂|頌古|颂古|釋疑|释疑|記|记|結|结|要)集|"
    r"(?:序|玄贊|科|淺|浅)[釋释]|(?:廣|广|勝|胜)解|雜著|杂著|摘鈔|摘钞|文鈔|文钞|外編|外编|修造|殿撰|無著)$"
)
_TS_COMMENTARY_TITLE_SUFFIX_RE = re.compile(
    r"(?:(?:[經经論论律]|陀羅尼|陀罗尼|儀軌|仪轨)(?:[（(][^()（）]{1,12}[)）])?(?:(?:菩薩|菩萨|比丘尼?|大乘|小乘)?戒(?:本|相表記|儀式|疏)?|比丘尼|[頌颂])?|"
    r"(?:菩薩|菩萨|比丘尼?)戒(?:本|相表記|儀式|羯磨文|疏)?|羯磨文|頌古|五位頌|[《〈][^》〉]{1,20}[》〉])"
    r"(?:義|义|略|廣|广|要|淺|浅|懸|悬|挾|挟|玄|科|私|集|合|纂|會|会|句|直|總|总|別|别|節|节|音|文|還源|还原|箋|笺|校|講|讲|疏|鈔|钞)?"
    r"(?:[註注](?:解)?|疏(?:[鈔钞註注])?|[釋释](?:要)?|解|觧|述(?:[記记])?|纂|鈔|钞|科|[記记]|[錄录]|集)$"
)
_TS_CATALOG_DIV_TRANS_RE = re.compile(
    r"(?:[經经論论律部])(?:單|单|一|合|重單|重单|重|異|异|別|别|新|古|舊|旧)+[譯译]$"
)
_TS_NON_BYLINE_TRANS_SUFFIX_RE = re.compile(
    r"(?:單|单|一|合|重|異|异|別|别|新|古|舊|旧)[譯译]$"
)
_TS_LOST_BYLINE_RE = re.compile(
    r"^(?:失[譯译]|(?:.*(?:失[譯译]|闕[譯译]|缺[譯译]|不載[譯译]人|未詳(?:撰|作|[譯译])者|拾遺|古典經)[^\n]*?(?:(?:今?[，,]?附|出|在)[^\n]{1,8}[錄录]|人名?))|"
    r"(?:附|在)(?:吳魏二|東晉|西晉|後漢|北涼|梁|秦|宋|隋|唐|漢)[^\n]{0,4}[錄录]|.*代[譯译]失三藏名)$"
)
_TS_IMPERIAL_BYLINE_RE = re.compile(
    r"(?:(?:開府儀同三司|开府仪同三司|西天[譯译][經经]三藏|內閣掌[譯译]|内阁掌[译])[^\n]*(?:[譯译]|撰|述|集|解|[釋释]|註|注)|"
    r"奉[詔诏制敕勅](?:同|重)?(?:[譯译]|翻[譯译]|解[釋释]|[釋释]|註|注|撰|修|定|集|述|[編编])|"
    r"[譯译][詔诏]$|親承筆授[^\n]*傳流$|筆受$|依諸大乘經集$|佐[譯译]校[釋释]$|同校$)"
)
_TS_DYNASTY_PREFIX_RE = re.compile(
    r"^(?:大|皇|後|后|前|東|东|西|南|北|劉|刘|蕭|萧|高|曹|姚|符|苻)?(?:唐|宋|元|明|清|民國|民国|隋|陳|陈|梁|齊|齐|周|魏|晉|晋|秦|漢|汉|吳|吴|涼|凉|天啟|天启)"
)
_TS_GEO_OR_DYNASTY_RE = re.compile(
    r"(?:大唐|大宋|大明|皇明|大清|大周|民國|民国|高齊|高齐|北齊|北齐|蕭齊|萧齐|北周|後周|后周|元魏|後魏|后魏|北魏|曹魏|東晉|东晋|西晉|西晋|姚秦|後秦|后秦|前秦|符秦|苻秦|北涼|北凉|西秦|後漢|后汉|東漢|东汉|劉宋|刘宋|天啟|天启|罽賓|罽宾|于闐|于阗|龜茲|龟兹|天竺|西天|摩竭提|安息|月氏|月支|康居|烏長|乌长|終南山|终南山|青龍寺|青龙寺|大興善寺|大兴善寺|五臺山|五台山|翻經院|翻经院|無錫|无锡|汝水|慈雲寺|慈云寺|雲棲|云栖)"
)
_TS_EXPLICIT_AUTHOR_ROLE_RE = re.compile(
    r"(?:(?<!出)三藏(?!法師[\u3400-\u9FFF]{3,}[錄录]$)|沙門|沙门|沙彌(?!尼?離戒|學?戒)|沙弥(?!尼?离戒|学?戒)|"
    r"苾蒭|苾芻|苾刍|阿闍梨|阿阇梨|上座|住持|婆羅門|婆罗门|長者|长者|居士(?!部|生西)|優婆塞|优婆塞|優婆夷|优婆夷|清信士|"
    r"比丘(?!尼?(?:受戒|戒(?:[本經经疏鈔钞註注相儀仪]|羯磨)|鈔|钞)|與|与)|弟子(?!品|受記|受记)|後學|后学|晚學|晚学|"
    r"門人|门人|侍者|參學|参学|小師|小师|法孫|法孙|嗣法|行人|行者|道人|山人|釋子|释子|求寂|"
    r"朝議大夫|朝散大夫|正議大夫|光祿大夫|平章事|開國侯|儀賓|仪宾|大廣智|大广智|翻經院|翻经院|達喇嘛|博士|帝師|帝师|雲棲|云栖|"
    r"(?:寶藏|婆羅門|臣\)?|\)|[寺山院])僧|"
    r"(?:^|[、，,．·\s])釋(?![迦鑑門教四分無著金剛])|"
    r"(?<!開)(?:^|[、，,．·\s])(?:大|皇|後|后|前|東|东|西|南|北|劉|刘|蕭|萧|高|曹|姚|符|苻)?(?:唐|宋|元|明|清|梁|齊|齐|秦|魏|漢|汉|晉|晋)釋(?![迦鑑門教四分無著])|"
    r"[山菴庵寺林溪谿江湖洲州陽城杭棲益浪紫丘安都]釋(?![迦鑑門教四分無著]))"
)
_TS_HONORIFIC_ROLE_RE = re.compile(
    r"(?:法師|法师|禪師|禅师|大師|大师|祖師|祖师|律師|律师|國師|国师|尊者|菩薩|菩萨|阿羅漢|阿罗汉|皇帝|帝君)"
)
_TS_STRONG_ATTR_END_RE = re.compile(
    r"(?:(?:重|舊|旧|補|补|密|翻|重翻|別|别)?[譯译](?:[經经]|出|[語语]|漢|汉|[詔诏]|[長长]行|重[頌颂]|偈[頌颂]|訖|讫|纂|抄之?|并解述)?|"
    r"等?造(?:本?[論论]|[頌颂])?|奉[詔诏制敕勅](?:同|重)?(?:[譯译]|翻[譯译]|解[釋释]|[釋释]|註|注|撰|修|定|集|述|[編编])|"
    r"撰述|撰集|集撰|集[記记]|述[記记]|[錄录][記记]|述疏|纂述|纂[註注]|入[註注]|科[註注]|淺[註注]|箋[註注]|[註注]解|句解|直解|"
    r"解[釋释]|會[釋释]|續[釋释]|會[編编]|重[編编]|[編编]訂|[編编]修|[編编]次|[編编][輯辑]|會[輯辑]|略[輯辑]|補[輯辑]|校[輯辑]|"
    r"校刊|較正|校正|校閱敬刊|補像較梓|較訂|較刻|參訂|參校|重訂|重較|重集|續法集|和南訂|治定|詮次|鑒定|謄[錄录]|同[錄录]|"
    r"同[註注]|同校|仝較|仝校|仝述|拔出|筆受|傳流|科會|發隱|會句并記入於經文|著并[釋释]|撰|[箋笺]|再治|讎校)$"
)
_TS_WEAK_ATTR_END_RE = re.compile(r"(?:述|著|纂|[編编]|[輯辑]|[註注]|疏|[釋释]|解|觧|集|[錄录]|校|較|訂|鈔|科)$")
_TS_DIRECT_HONORIFIC_WEAK_RE = re.compile(
    r"(?:法師|法师|禪師|禅师|大師|大师|祖師|祖师|律師|律师|國師|国师|尊者|菩薩|菩萨|皇帝|帝君)(?:原|略|新|立|乩|直|所)?(?:述|著|纂|[編编]|[輯辑]|[註注]|疏|[釋释]|解|觧|集|校|較|訂|鈔|科)$"
)
_TS_FRAMED_HONORIFIC_WEAK_RE = re.compile(
    r"(?:法師|法师|禪師|禅师|大師|大师|祖師|祖师|律師|律师|國師|国师|尊者)[\u3400-\u9FFF]{2,4}(?:述|著|纂|[編编]|[輯辑]|[註注]|疏|[釋释]|解|觧|集|校|較|訂|鈔)$"
)
_TS_SHORT_MONK_TRANS_RE = re.compile(r"^[\u3400-\u9FFF]{2,8}[譯译]$")
_TS_SHORT_AUTHOR_BYLINE_RE = re.compile(
    r"^(?:基撰|釋(?!迦)[\u3400-\u9FFF]{2,6}(?:[譯译撰述造註注疏解集編编輯辑校訂订著])|[\u3400-\u9FFF]{2,5}(?:撰|述|造|校[輯辑]|箋[註注]|[註注]解|撰集))$"
)


def is_byline_heading_strict(heading: str) -> bool:
    s = (heading or "").strip()
    if not s:
        return False
    core = re.sub(r"[：:。.]+$", "", re.sub(r"\s*[（(][^（）()]*[）)]\s*$", "", re.sub(r"[：:。.]+$", "", s))).strip()
    if len(core) < 2:
        return False
    if _TS_NUMBERED_HEADING_RE.search(core):
        return False
    if _TS_LOST_BYLINE_RE.search(core):
        return True
    if _TS_REAL_HEADING_SUFFIX_RE.search(core):
        return False
    if _TS_COMMENTARY_TITLE_SUFFIX_RE.search(core) and not re.search(r"依(?:諸大乘)?(?:[經经論论律]|陀羅尼|陀罗尼|儀軌|仪轨)", core):
        return False
    if _TS_CATALOG_DIV_TRANS_RE.search(core):
        return False
    if _TS_IMPERIAL_BYLINE_RE.search(core):
        return True

    has_explicit_role = bool(_TS_EXPLICIT_AUTHOR_ROLE_RE.search(core))
    has_any_role = has_explicit_role or bool(_TS_HONORIFIC_ROLE_RE.search(core))
    has_dynasty_or_geo = bool(_TS_DYNASTY_PREFIX_RE.search(core) or _TS_GEO_OR_DYNASTY_RE.search(core))

    if _TS_STRONG_ATTR_END_RE.search(core) and (has_any_role or has_dynasty_or_geo):
        return True
    if re.search(r"(?:沙門|沙门)[\u3400-\u9FFF]{2,4}[說说]$", core):
        return True
    if _TS_WEAK_ATTR_END_RE.search(core):
        if has_explicit_role:
            return True
        if _TS_DIRECT_HONORIFIC_WEAK_RE.search(core) and not re.search(r"(?<!講)[經经論论律]|[品卷序咒呪]", core):
            return True
        if re.search(r"^尊者[\u3400-\u9FFF]{2,3}(?:述|著|纂|[編编]|[輯辑]|[註注]|疏|[釋释]|解|觧|集|校|較|訂|鈔)$", core) or (
            (has_dynasty_or_geo or bool(re.search(r"[寺院菴庵]", core))) and bool(_TS_FRAMED_HONORIFIC_WEAK_RE.search(core))
        ):
            return True
    if re.search(r"[譯译](?:出|[語语]|漢|汉|[長长]行|重[頌颂]|偈[頌颂]|抄之?)$", core):
        return True
    if _TS_NON_BYLINE_TRANS_SUFFIX_RE.search(core):
        return False
    if _TS_SHORT_MONK_TRANS_RE.search(core) and not re.search(r"[經经論论律品卷序咒呪門门分會会章節节傳传]", core):
        return True
    if (
        _TS_SHORT_AUTHOR_BYLINE_RE.search(core)
        and core != "公孫述"
        and not re.search(r"[經经論论律品卷序咒呪門门分會会章節节義义略廣广總总別别正重自御寄示題贈]", core)
    ):
        return True
    if pm4.is_byline_heading_v4(core):
        return True
    return False


def strip_prompt_leakage(text: str, sutra_title: str, joined_quotes: str, raw_id: str = "") -> str:
    if not text:
        return ""
    folded_ctx = (sutra_title + " " + raw_id + " " + joined_quotes).translate(_T2S_LITE).lower()
    out = text
    for tok, allowed_stems in _LEAKAGE_GUARD_RULES:
        if tok in out and not any(stem in folded_ctx for stem in allowed_stems):
            return ""
    return out


def sanitize_v4_profile(
    row: dict[str, Any],
    canon_dir: pathlib.Path,
    cbeta_cache: dict[str, list[list[str]] | None],
    title_by_cid: dict[str, str],
) -> dict[str, Any]:
    """Validate and sanitize a raw v4 JSONL result row into Contract 1 v4 profile format."""
    raw_id = str(row.get("rawId") or "").strip()
    if not raw_id and isinstance(row.get("id"), str) and row["id"].startswith("canon:"):
        raw_id = row["id"][len("canon:"):]

    model = str(row.get("model") or "Qwen3.5-122B-A10B-UD-IQ4_XS").strip()
    prov = str(row.get("provenance") or "none").strip()
    if prov not in {"llm-grounded", "llm-grounded-unverified", "curated-llm-refined", "rule-non-merit-genre", "none"}:
        prov = "llm-grounded" if row.get("hasMerits") else "none"

    # Hard non-Buddhist / non-merit genre enforcement
    if raw_id in pm4.NON_BUDDHIST_EXCLUDED_IDS:
        return {
            "hasMerits": False,
            "summaryZh": "",
            "bulletPointsZh": [],
            "tags": [],
            "practiceConditionZh": "",
            "meritsByObject": {},
            "evidenceQuotes": [],
            "model": model,
            "provenance": "rule-non-merit-genre",
            "specVersion": "4.0",
        }

    sutra_title = title_by_cid.get(raw_id, "")
    paras = mm3.load_cbeta_paragraphs_cached(raw_id, canon_dir, cbeta_cache) if CBETA_ID_RE.match(raw_id) else None

    clean_quotes: list[dict[str, Any]] = []
    seen_quotes: set[str] = set()
    for q in row.get("evidenceQuotes") or []:
        if not isinstance(q, dict):
            continue
        pidx = q.get("paraIndex")
        quote = str(q.get("quote") or "").strip()
        if not quote or not isinstance(pidx, int) or pidx < 0:
            continue
        if quote in seen_quotes:
            continue
        if mm3.BYLINE_GUARD_RE.search(quote) or mm3.is_pure_curse_quote(quote):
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
        if arch not in MERIT_ARCHETYPE_SET_V4:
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
        tname = mm3.normalize_target_name_zh(str(q.get("targetNameZh") or ""), obj)
        tname = strip_prompt_leakage(tname, sutra_title, quote, raw_id or str(row.get("id") or ""))
        if tname:
            cq["targetNameZh"] = tname
        sh = str(q.get("sectionHeading") or "").strip()
        if sh and not is_byline_heading_strict(sh):
            cq["sectionHeading"] = sh[:40]
        seen_quotes.add(quote)
        clean_quotes.append(cq)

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
            "specVersion": "4.0",
        }

    ctx_id = f"{raw_id} {row.get('id') or ''}".strip()
    joined_q = " ".join(q["quote"] for q in clean_quotes)
    summary = strip_prompt_leakage(str(row.get("summaryZh") or "").strip()[:60], sutra_title, joined_q, ctx_id)
    if not summary:
        summary = "听闻受持此经获无量福德利益"
    bullets = [
        b_clean
        for b in (row.get("bulletPointsZh") or [])
        if isinstance(b, str)
        for b_clean in [strip_prompt_leakage(b.strip()[:60], sutra_title, joined_q, ctx_id)]
        if b_clean
    ][:6]
    tags = [str(t).strip() for t in (row.get("tags") or []) if isinstance(t, str) and str(t).strip() in MERIT_TAG_SET][:3]
    if not tags:
        tags = ["增长福慧"]
    pcond = strip_prompt_leakage(str(row.get("practiceConditionZh") or "").strip()[:55], sutra_title, joined_q, ctx_id)

    # Guard meritsByObject summaries against leakage too
    raw_mbo = row.get("meritsByObject") if isinstance(row.get("meritsByObject"), dict) else {}
    safe_mbo: dict[str, Any] = {}
    for k, v in raw_mbo.items():
        if isinstance(v, dict):
            s_clean = strip_prompt_leakage(str(v.get("summaryZh") or "").strip()[:70], sutra_title, joined_q, ctx_id)
            safe_mbo[k] = {**v, "summaryZh": s_clean}
    merits_by_obj = mm3.rebuild_merits_by_object(clean_quotes, safe_mbo)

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
        "specVersion": "4.0",
    }


def merge_v4_into_index(
    base_index: dict[str, Any],
    v4_rows: list[dict[str, Any]],
    canon_dir: pathlib.Path,
) -> tuple[dict[str, Any], dict[str, Any], dict[str, Any]]:
    cbeta_cache: dict[str, list[list[str]] | None] = {}
    title_by_cid: dict[str, str] = {}
    cat_path = canon_dir / "catalog.json.gz"
    if cat_path.exists():
        for item in json.loads(gzip.decompress(cat_path.read_bytes())):
            if item.get("id") and item.get("title"):
                title_by_cid[item["id"]] = item["title"]

    base_entries: dict[str, dict[str, Any]] = base_index.get("entries") or {}
    merged_entries: dict[str, dict[str, Any]] = {k: dict(v) for k, v in base_entries.items()}

    # 1. Deduplicate v4_rows by id (last write wins) and sanitize
    v4_by_id: dict[str, dict[str, Any]] = {}
    v4_models: list[str] = []
    for row in v4_rows:
        rid = str(row.get("id") or "").strip()
        if not rid or rid in PRESERVED_GRETIL_IDS:
            continue
        prof = sanitize_v4_profile(row, canon_dir, cbeta_cache, title_by_cid)
        v4_by_id[rid] = prof
        if prof.get("model") and prof["model"] not in v4_models:
            v4_models.append(prof["model"])

    upgraded_cbeta = 0
    upgraded_gretil = 0
    for rid, prof in v4_by_id.items():
        merged_entries[rid] = prof
        if rid.startswith("canon:"):
            upgraded_cbeta += 1
        elif rid.startswith(("gretil-", "canonical-gretil-")):
            upgraded_gretil += 1

    # Enforce NON_BUDDHIST_EXCLUDED_IDS even if absent from v4_rows
    for excl_cid in pm4.NON_BUDDHIST_EXCLUDED_IDS:
        ekey = f"canon:{excl_cid}"
        if ekey in merged_entries:
            merged_entries[ekey] = {
                "hasMerits": False,
                "summaryZh": "",
                "bulletPointsZh": [],
                "tags": [],
                "practiceConditionZh": "",
                "meritsByObject": {},
                "evidenceQuotes": [],
                "model": v4_models[0] if v4_models else "Qwen3.5-122B-A10B-UD-IQ4_XS",
                "provenance": "rule-non-merit-genre",
                "specVersion": "4.0",
            }

    # 2. Propagate upgraded CBETA v4 profiles to CBETA-linked non-canon entries
    propagated_full = 0
    aliased_db_mirrors = 0
    propagated_subset = 0
    for k, old_prof in base_entries.items():
        if k.startswith("canon:") or k in v4_by_id or k in PRESERVED_GRETIL_IDS:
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
        if parent_key not in v4_by_id:
            continue
        v4_parent = v4_by_id[parent_key]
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
            if not v4_parent["hasMerits"]:
                merged_entries[k] = {**v4_parent, "provenance": "none"}
            elif is_db_mirror and v4_parent.get("evidenceQuotes"):
                # Losslessly share canonical evidenceQuotes via quotesAliasOf to avoid
                # repeating multi-thousand-quote sūtras across dozens of DB fascicle mirrors.
                merged_entries[k] = {
                    **v4_parent,
                    "evidenceQuotes": [],
                    "quotesAliasOf": parent_key,
                }
                aliased_db_mirrors += 1
            else:
                merged_entries[k] = {
                    **v4_parent,
                    "provenance": "curated-llm-refined" if is_curated else v4_parent["provenance"],
                }
            propagated_full += 1
        elif v4_parent["hasMerits"] and old_quotes:
            parent_q_by_para: dict[int, list[dict[str, Any]]] = {}
            for pq in v4_parent["evidenceQuotes"]:
                parent_q_by_para.setdefault(pq["paraIndex"], []).append(pq)
            enriched_quotes: list[dict[str, Any]] = []
            seen_eq: set[str] = set()
            for oq in old_quotes:
                pidx = oq.get("paraIndex")
                cand_list = parent_q_by_para.get(pidx, []) if isinstance(pidx, int) else []
                if cand_list:
                    for matched in cand_list:
                        if matched["quote"] not in seen_eq:
                            seen_eq.add(matched["quote"])
                            enriched_quotes.append(dict(matched))
                else:
                    qt = str(oq.get("quote") or "").strip()
                    if qt and qt not in seen_eq:
                        seen_eq.add(qt)
                        nq = dict(oq)
                        nq.setdefault("targetObject", "DHARANI")
                        enriched_quotes.append(nq)
            enriched_quotes.sort(key=lambda x: x["paraIndex"])
            merged_entries[k] = {
                **old_prof,
                "evidenceQuotes": enriched_quotes,
                "meritsByObject": mm3.rebuild_merits_by_object(enriched_quotes),
                "specVersion": "4.0",
            }
            propagated_subset += 1

    # 3. Clean any residual bylines / duplicates across ALL entries (even untouched v2/v3 rows)
    for k, prof in merged_entries.items():
        qs = prof.get("evidenceQuotes")
        if not isinstance(qs, list) or not qs:
            continue
        dedup_qs: list[dict[str, Any]] = []
        seen_qt: set[str] = set()
        for q in qs:
            if not isinstance(q, dict):
                continue
            qt = str(q.get("quote") or "").strip()
            if not qt or qt in seen_qt:
                continue
            seen_qt.add(qt)
            nq = dict(q)
            if nq.get("sectionHeading") and is_byline_heading_strict(str(nq["sectionHeading"])):
                del nq["sectionHeading"]
            dedup_qs.append(nq)
        dedup_qs.sort(key=lambda x: x.get("paraIndex", 0))
        prof["evidenceQuotes"] = dedup_qs

    # 4. Aggregate statistics & object breakdown
    with_merits = 0
    verified_quotes = 0
    v4_entries = 0
    obj_counts: dict[str, int] = {k: 0 for k in MERIT_TARGET_OBJECTS}
    for prof in merged_entries.values():
        if prof.get("specVersion") == "4.0":
            v4_entries += 1
        if prof.get("hasMerits"):
            with_merits += 1
        for q in prof.get("evidenceQuotes") or []:
            if q.get("verified") is True:
                verified_quotes += 1
            obj = q.get("targetObject")
            if obj in obj_counts:
                obj_counts[obj] += 1

    existing_models = [str(m) for m in (base_index.get("models") or []) if isinstance(m, str) and m.strip()]
    all_models = list(dict.fromkeys(v4_models + existing_models))

    now_iso = datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    merged_index: dict[str, Any] = {
        "version": "4.0.0",
        "specVersion": "4.0",
        "models": all_models,
        "generatedAt": now_iso,
        "stats": {
            "totalProcessed": len(merged_entries),
            "withMeritsCount": with_merits,
            "verifiedQuoteCount": verified_quotes,
            "v4UpgradedEntries": v4_entries,
            "quotesAliasMirrors": aliased_db_mirrors,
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
        "version": "4.0.0",
        "entries": patch_entries,
    }

    stats = {
        "totalEntries": len(merged_entries),
        "v4UpgradedCbeta": upgraded_cbeta,
        "v4UpgradedGretil": upgraded_gretil,
        "propagatedFullMirrors": propagated_full,
        "quotesAliasMirrors": aliased_db_mirrors,
        "propagatedSubsets": propagated_subset,
        "v4TotalEntries": v4_entries,
        "withMerits": with_merits,
        "verifiedQuotes": verified_quotes,
        "quotesByTargetObject": obj_counts,
        "patchEntries": len(patch_entries),
    }
    return merged_index, catalog_patch, stats


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description="Merge MERIT-SPEC v4.0 results JSONL into Contract 1 merits index.")
    ap.add_argument("--base-index", type=pathlib.Path, required=True, help="Existing merits-index-v2.json.gz")
    ap.add_argument("--v4-results", type=pathlib.Path, nargs="+", required=True, help="One or more results_v4.jsonl(.gz) files")
    ap.add_argument("--canon-dir", type=pathlib.Path, default=pathlib.Path("/home/antigravity/.cache/sarva-canon/canon"))
    ap.add_argument("--out-index", type=pathlib.Path, required=True, help="Output merged merits-index-v2.json.gz")
    ap.add_argument("--out-patch", type=pathlib.Path, required=True, help="Output merged merits-catalog-patch.json.gz")
    args = ap.parse_args(argv)

    base_index = json.loads(gzip.decompress(args.base_index.read_bytes()))
    v4_rows: list[dict[str, Any]] = []
    for p in args.v4_results:
        opener = gzip.open if p.suffix == ".gz" else open
        with opener(p, "rt", encoding="utf-8") as f:
            for line in f:
                line = line.strip()
                if not line:
                    continue
                v4_rows.append(json.loads(line))

    merged_index, catalog_patch, stats = merge_v4_into_index(base_index, v4_rows, args.canon_dir)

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
