#!/usr/bin/env python3
"""
scripts/prepare_merits_candidates.py

Stage-1 Authoritative Buddhist Scripture & Dhāraṇī Merit Candidate Recall Engine (`MERIT-SPEC v2.0`).

Upgrades over v1:
  1. Complete 9,300-row (`9,298` unique keys) corpus coverage across:
     - 5,017 CBETA Full Canon texts (`canon/catalog.json.gz` + `canon/cbeta/<col>/<id>.json.gz`)
     - 151 Core Curated (`shard-curated`)
     - 298 GRETIL (`shard-gretil`)
     - 3,834 Global 16-DB (`shard-12db` / `shard-12db-p0..p3`, closing the +665 DB13-DB16 gap)
     Deterministically deduplicates upstream duplicate IDs and logs them in the manifest.
  2. Production O(n) `三分科經` + Paratext Gate state machine (`segment_cbeta_zones`) and
     `classify_heading`:
     - Excludes `PARATEXT_PREFACE` (opening AND mid-sutra Ming/Tang prefaces), `NIDANA_ASSEMBLY`
       (`序品` roll-calls, Bodhisattva self-praise, light-ray displays, mid-body Yakṣa roll-calls),
       `DHARANI_BLOCK` (`kind == 'd'`, unmarked `(一)(二)...` phonetic dhāraṇīs, appended Latin IAST),
       `RITUAL_KALPA` (pure ritual recipes without benefit predicates), and `PARATEXT_COLOPHON`
       (mid-file and post-sutra `回向偈`, all 5 end-of-sutra closing variants, collation notes,
       donor colophons).
     - Filters translator bylines (`奉詔譯`, `開府儀同三司...`, `撰`/`述`/`編錄`), catalog lines,
       and fascicle titles so `sectionHeading` ONLY contains authentic chapter/section headings.
  3. Hard Non-Merit Genre Pre-Filter (`ruleNonMeritGenre = True`, NEVER bypassed by `maxScore`):
     deterministically excludes monastic Vinaya codes, Abhidharma/Śāstras, Chan Yulu (`語錄`),
     catalogs, lexicons/phonology (`音義`, `悉曇`), biographies, and histories while preserving
     Mahāyāna Bodhisattva-precept sūtras.
  4. Fixes the 51-entry Curated CBETA-skip bug, resolves case/volume typos (`T21n1255B->T21n1255b`,
     `T21n1222A->T21n1222a`, `T19n0901->T18n0901`), binds explicit `(sourceRef, sourceLang)` on
     EVERY passage and window, and COMPLETELY ELIMINATES synthetic `paraIndex: -1` passages.
  5. Multi-window full-scripture recall:
     - Short sutras (`included_body_chars <= 6,000`): 100% exhaustive canonical body recall.
     - Medium/long sutras: all Condition×Benefit, near-dhāraṇī, and `TRANSMISSION_MERITS` paragraphs
       packed into `~2,800-3,600`-char windows (`max_single_para = 1,800` sentence-boundary split
       with 1-sentence overlap) with tiered quartile-stratified caps (`14` Tier A, `4` Tier B).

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
import unicodedata
from typing import Any

# ==============================================================================
# 1. Constants, Bounded O(n) Regexes & Buddhist Philology Lexicons
# ==============================================================================

CBETA_ID_ALIASES: dict[str, str] = {
    "T19n0901": "T18n0901",
}

COMPENDIUM_IDS: set[str] = {"F28n1071", "T21n1336", "T18n0901", "F27n1062"}

EXCLUDED_ZONES: set[str] = {
    "PARATEXT_PREFACE",
    "NIDANA_ASSEMBLY",
    "DHARANI_BLOCK",
    "RITUAL_KALPA",
    "PARATEXT_COLOPHON",
}

INCLUDED_ZONES: set[str] = {
    "BODY_EXPOSITION",
    "TRANSMISSION_MERITS",
}

# Lightweight Trad->Simp char map for title/keyword overlap matching in Stage 1
_STAGE1_FOLD_SRC = "廣圓滿無礙隨觀菩薩陀羅經呪說誦讀寫書藥師眾寶蓮華嚴頂勝億萬業滅除壽護願證轉極樂淨國聽聞讚歎養禮歸靈驗災難魔障獄趣嚴總攝護衛稱號憶帶佩開智離樂隱處勝諸種"
_STAGE1_FOLD_DST = "广圆满无碍随观菩萨陀罗经咒说诵读写书药师众宝莲华严顶胜亿万业灭除寿护愿证转极乐净国听闻赞叹养礼归灵验灾难魔障狱趣严总摄护卫称号忆带佩开智离乐隐处胜诸种"
_STAGE1_FOLD_TRANS = str.maketrans(_STAGE1_FOLD_SRC, _STAGE1_FOLD_DST)

# --- Heading classification (bounded O(n), zero catastrophic backtracking) ---
CATALOG_HEAD_RE = re.compile(r"^(?:\[?No\.\s*[0-9A-Za-z]|【[^】]{1,28}】$)")

PREFACE_HEAD_STRONG_RE = re.compile(
    r"(?:御製|御制|翻譯序|翻译序|弘傳序|弘传序|經序|经序|新序|集序|後序|后序|自序|原序|序文|序曰|凡例|此經須知大例"
    r"|重刻.{0,14}序|新印.{0,14}序|重編.{0,14}序|新修.{0,14}序|總序|总序|敘曰|序跋"
    r"|(?:後序|后序|跋|題詞|题词|題記|题记|附錄|附录)$)"
)
PREFACE_HEAD_TAIL_XU_RE = re.compile(r"序(?:$|[\s（(]|俊字|一卷|一篇)")
POST_COLOPHON_HEAD_RE = re.compile(r"(?:後序|后序|跋|題記|题记|音義|音义|附錄|附录)")

CHAPTER_PIN_RE = re.compile(
    r"(?:品(?:第[一二三四五六七八九十百千0-9]+)?(?:$|[\s（(])"
    r"|第[一二三四五六七八九十百千0-9]+[品分會章門節段]"
    r"|[品分會]第[一二三四五六七八九十百千0-9]+)"
)

FASCICLE_ONLY_RE = re.compile(
    r"(?:^第?[一二三四五六七八九十百千0-9]+卷$"
    r"|卷(?:第?[一二三四五六七八九十百千0-9]+|上|中|下|之上|之中|之下|前|後|終|末|初|首)(?:$|[\s（(]))"
)

BYLINE_KW_RE = re.compile(
    r"(?:奉詔譯|奉诏译|詔譯|诏译|重譯|再譯|別譯|譯出|译出|譯語|筆授|證義|潤文|監譯|譯經使|譯經三藏"
    r"|譯長行|譯重頌|開府儀同三司|开府仪同三司|特進試鴻臚卿|大興善寺|大薦福寺|大安國寺|西天譯經"
    r"|尚書右僕射|同中書門下平章事|三藏法師.{0,16}譯|三藏沙門.{0,16}譯|沙門.{0,16}奉詔譯)"
)
BYLINE_END_RE = re.compile(r"(?:[譯译撰述集造錄录注註疏釋释纂篹編编校]|編錄|編次|編集|重編|校勘)[）)]?$")
BYLINE_ROLE_RE = re.compile(
    r"(?:沙門|法師|比丘|苾芻|三藏|居士|優婆塞|國師|尊者|菩薩|論師|禪師|律師|大師|推官|節度|學士|釋|僧"
    r"|^(?:後秦|姚秦|東晉|西晉|北涼|劉宋|元魏|後魏|北魏|蕭梁|大唐|趙宋|大宋|大明|民國"
    r"|唐|宋|元|明|清|隋|梁|陳|晉|秦|魏|齊|周|後漢|罽賓|于闐|天竺|龜茲|扶南|烏長))"
)
BYLINE_TRANSLATOR_EXIT_RE = re.compile(
    r"(?:譯|译|譯出|譯長行|譯重頌|奉詔譯|筆授|譯語|集)[）)]?$"
)
BYLINE_AUTHOR_ONLY_END_RE = re.compile(r"(?:撰|述)[）)]?$")

TRANSMISSION_HEAD_RE = re.compile(
    r"(?:囑累|嘱累|流通|功德|利益|校量|護持|护持|持誦|持诵|勸持|劝持|勸發|劝发|見聞|见闻|讚歎|赞叹|利益存亡|護法|护法)"
)

# --- Zone transition patterns (bounded O(n)) ---
RU_SHI_RE = re.compile(
    r"^(?:「)?(?:如是我聞|聞如是|吾從佛聞如是"
    r"|一時[，,。、．\.\s]*(?:佛|薄伽梵|婆伽梵|婆伽婆|世尊|釋迦牟尼佛)(?:在|住|遊))"
)

INLINE_SPEECH_START_RE = re.compile(
    r"(?:佛告|世尊告|薄伽梵告|婆伽梵告|如來告|佛言|白佛言|白世尊言|以偈白佛言|即說呪曰|說陀羅尼曰|說偈言)"
)

PREFACE_BODY_STRONG_RE = re.compile(
    r"(?:朕惟|朕聞|朕以|御製|御制|永樂.{0,12}年|洪武.{0,12}年|此經須知大例|傍加口者|看注四聲|謹序|為之序|儀鳳元年)"
)

DEDICATION_COLOPHON_RE = re.compile(
    r"(?:^天阿蘇羅藥叉等|^願以此功德|^普及於一切|^我等與眾生|^補闕真言|^補闕圓滿真言|^七佛滅罪真言"
    r"|^自皈依佛|^三皈依|^稽首歸依.{0,24}回向|^維(?:皇統|大唐|大宋|大明|大元|天聖|景德|永樂|萬曆|乾隆)"
    r"|謹施淨財|書經沙門|鐫字比丘|此真言梵本缺|已上題目見于別本|發心寫.{0,12}經一卷)"
)

COLOPHON_SUTRA_END_RE = re.compile(
    r"(?:信受奉行|歡喜奉行|頂戴奉行|奉教修行|禮佛而退|作禮而去|合掌而退"
    r"|受持佛語[，,。、\s]*作禮而去|歡喜信受[，,。、\s]*作禮而去|皆悉歡喜[，,。、\s]*奉教修行)"
)

ROLLCALL_START_RE = re.compile(
    r"^(?:爾時[，,\s]*)?(?:復有|又與|又有|與|及|並|并|時有|眾中有|娑婆世界及他方國土)"
)
ROLLCALL_END_KW_RE = re.compile(
    r"(?:眾俱|眷屬俱|人俱|等俱|薩俱|天子俱|王俱|天女俱|以為眷屬|而為上首"
    r"|皆來集會|來集會|亦集到|俱在會坐|圍繞而坐|前後圍繞|俱來集會)"
)
ROLLCALL_FIXED_RE = re.compile(
    r"(?:與無量無邊|與大比丘眾|與大苾芻眾|與大比丘僧|與八十四俱胝|與無央數菩薩"
    r"|密放神通[，,\s]*光明照曜|大功德光明雲|大毫相光"
    r"|(?:有無量[億千百萬]?|天龍鬼神|諸大鬼王|如是等神).{0,28}(?:亦集到|皆來集會))"
)
LIGHT_RAY_DISPLAY_RE = re.compile(
    r"(?:從頂門上|眉間|口中|如來含笑|於大會中).{0,28}(?:放.{0,16}(?:光明雲|毫相光|大光明|光明照曜)|密放神通)"
)
NAME_LIST_ITEM_RE = re.compile(r"(?:大將|龍王|藥叉王|天子|鬼王|羅剎女|阿蘇羅王|緊那羅王|乾闥婆王)")

RAW_LATIN_MANTRA_RE = re.compile(
    r"\b(?:nama[ḥh]|namo|o[ṃṁm]|sv[āa]h[āa]|tadyath[āa]|pha[ṭt]|h[ūu][ṃṁm]|sarvatath[āa]gat|dh[āa]ra[ṇn][īi])\b",
    re.I,
)
PHONETIC_NUMBERED_MARKER_RE = re.compile(r"[(\（][一二三四五六七八九十百]+[)\）]")
PHONETIC_GLOSS_RE = re.compile(r"[(\（](?:反|切|二合|三合|引|上聲|去聲|入聲|輕呼|重呼|轉舌|長|短|鼻聲)[)\）]|(?:反|切)[)\）]")

KALPA_ONLY_RE = re.compile(
    r"(?:以牛糞塗|塗小曼荼羅|瞿摩夷塗|當用瞿摩夷|塗壇|結界法|安五賢瓶|盛滿香水|取白芥子|取五色線|五色縷|護摩爐|燒安悉香|燒沈水香|畫像法|印相法|二手合掌|結印)"
)

# --- Strict Dual-Predicate patterns (for Nidāna/Kalpa safety & high-recall candidate selection) ---
STRICT_PRACTITIONER_COND_RE = re.compile(
    r"(?:若(?:有|諸|復有|見有)(?:善男子|善女人|比丘|比丘尼|優婆塞|優婆夷|國王|大臣|女人|人天|人|眾生|有情|族姓男|族姓女)"
    r"|若復有人|若人|若見有人|彼善男子|善男子[、，,\s]*善女人"
    r"|受持|讀誦|書寫|諷誦|諷持|憶念|稱名|執持名號|專稱名號|專念|佩帶|帶持|帶佩|置塔中|安高幢|安塔|流布此經"
    r"|誦持|持誦|今誦|常誦|誦此|持此|書此|聞此|纔聞|暫聞|一經於耳|一經其耳|聞我名|若聞我名|聞名|瞻禮|塑畫|造像|歸依)"
)

STRICT_BENEFIT_RE = re.compile(
    r"(?:一切罪(?:障)?(?:悉皆)?消滅|罪障(?:悉皆)?消滅|罪業(?:則為|悉皆)?消滅|滅(?:一切|諸|無量|重|五逆|十惡|恒河沙)?罪"
    r"|除滅(?:身中|一切|諸|不吉祥)?|即得除滅|悉皆除滅|悉皆滅盡|悉皆銷滅|悉皆消滅|悉皆治之|病悉得除|解脫一切病|解脫諸疾病|解脫一切(?:憂)?苦|離一切疾病|永離病苦"
    r"|增壽|延壽|延命|無復橫死|不受(?:十五種)?惡死|十五種善生|得十種利益|得二十八種利益|得七種利益|得幾種|所得功德|所得福德"
    r"|其福勝彼|勝前福德|其福甚多|百分不及一|正等無異|成就無量無邊功德|成就不可量|如佛塔廟|則為是塔"
    r"|不墮(?:三)?惡(?:道|趣)|不受三惡趣生|遠離一切苦惱|遠離於怖畏|恒為一切天龍|常隨衛護|隨逐守護|衛護是人|擁護.{0,14}(?:受持|讀誦|持是經)|守護.{0,12}衰患"
    r"|往生(?:極樂|淨土|西方|阿彌陀佛國|佛土)|皆得往生|得往生|即得生天|生人天中|不退轉於阿耨多羅|成正覺|見釋迦牟尼佛|獲得大成就|安樂皆得成就"
    r"|所求皆得|求男得男|求女得女|便生福德智慧|火不能燒|刀不能害|毒不能中|不能害|過度危厄|滿足|皆得解脫|四沙門果)"
)

# Broad high-recall merit cues (used for candidate selection in medium/long sutras)
ZH_CONDITION_RE = re.compile(
    r"(?:若(?:有|諸|復有|見有)?(?:善男子|善女人|比丘|比丘尼|優婆塞|優婆夷|國王|大臣|女人|人天|人|眾生|眾|有情|族姓男|族姓女|修行者|行者|持咒者|誦持者)"
    r"|受持|讀誦|读诵|書寫|书写|諷誦|讽诵|諷持|憶念|忆念|稱名|称名|執持名號|專念|供養|供养|禮拜|瞻禮|佩帶|佩带|配戴|帶持|帶佩"
    r"|置塔中|安塔|安高幢|流布|日日誦|誦持|持誦|今誦|常誦|誦此|持此|書此|聞此|纔聞|暫聞|一經於耳|一經其耳|一歷耳根|聞我名|塑畫)"
)

ZH_MERIT_STRONG_RE = re.compile(
    r"(?:功德|利益|福德|福聚|福利|勝利|胜利|果報|果报|威神力|靈驗|灵验|不可思議|不可思议"
    r"|滅(?:一切|諸|無量|重|五逆|十惡|恒河沙)?罪|灭(?:一切|诸|无量|重)?罪|悉皆滅盡|悉皆消滅|悉皆除滅|即得除滅|除滅"
    r"|除(?:一切|諸)?(?:障|罪|業|业|病|苦|災|灾|厄|難|难|魔|毒|怖畏|惡夢|憂惱)"
    r"|消(?:滅|灭|除)?(?:一切|諸|重)?(?:罪|業|业|障|災|灾)|銷滅"
    r"|不墮(?:三)?惡(?:道|趣)|不堕(?:三)?恶(?:道|趣)|不受三惡趣|永離惡趣|脫離地獄|地獄(?:消滅|悉皆消滅)"
    r"|增壽|增寿|延壽|延寿|延命|長壽|长寿|益壽|不橫死|無復橫死|不受(?:一切|十五種)?(?:橫死|惡死)|十五種善生"
    r"|治(?:一切)?病|愈(?:一切)?病|病苦(?:消除|悉除|皆癒)|除病|病悉得除|悉皆治之|解脫(?:一切|諸)?(?:病|疾|苦|憂苦)"
    r"|鬼神(?:擁護|拥护|守護|守护|衛護|卫护)|天龍(?:八部)?(?:擁護|守護|衛護)|諸佛(?:護念|加護|攝受)|常隨衛護|隨逐守護|擁護|護持"
    r"|所求(?:皆得|遂意|滿足|圆滿|圓滿|如意)|隨心滿願|满愿|滿願|求男得男|求女得女|福德智慧之男|產生安樂"
    r"|往生(?:淨土|净土|極樂|极乐|西方|佛國|佛土|天上|善處|阿彌陀佛)|轉生.{0,6}淨土|皆得往生|得往生|即得生天|生人天中"
    r"|得(?:[一二三四五六七八九十百千萬万]+種|無量|无量|阿耨多羅|三昧|陀羅尼|宿命|辯才|大智慧|解脫|不退轉|成佛|大成就|端正)"
    r"|四沙門果|此生即證|其福勝彼|勝前福德|其福甚多|百分不及一|正等無異|如佛塔廟|則為是塔|火不能燒|刀不能害|毒不能中"
    r"|破(?:一切)?(?:魔|邪|障|地獄)|降伏(?:諸魔|怨敵|鬼神)|回遮|迴遮|辟除(?:災障|邪魅|蠱毒)|護國|护国|息災|息灾|祈雨|止雨)"
)

# --- Hard Non-Merit Genre Pre-Filter (NEVER bypassed by maxScore!) ---
HARD_NON_MERIT_TITLE_RE = re.compile(
    r"(?:目錄|目录|請來目錄|開元釋教錄|貞元新定釋教目錄|出三藏記集|歷代三寶紀|眾經目錄|大唐內典錄|大周刊定眾經目錄"
    r"|音義|音义|字記|字记|梵語雜名|梵语杂名|翻梵語|千字文|悉曇|悉昙|翻譯名義集"
    r"|四分律|五分律|十誦律|摩訶僧祇律|根本說一切有部毘奈耶|根本說一切有部毗奈耶|鼻奈耶|律鈔|律钞|羯磨|比丘戒本|比丘尼戒本|戒本|波羅提木叉|沙彌律儀|清規|清规|律藏|善見律毘婆沙"
    r"|阿毘達磨|阿毗达磨|俱舍論|大毘婆沙論|順正理論|成唯識論|瑜伽師地論|中論|百論|十二門論|成實論|因明"
    r"|集異門足論|法蘊足論|施設論|識身足論|界身足論|品類足論|發智論|攝大乘論|唯識三十論|唯識二十論|入阿毘達磨論|顯揚聖教論|雜阿毘曇心論|阿毘曇心論"
    r"|語錄|语录|高僧傳|高僧传|比丘尼傳|年譜|年谱|法顯傳|大唐西域記|佛祖統紀|釋氏稽古略|傳燈錄|五燈會元|碧巖錄|無門關|法苑珠林"
    r"|(?:科文|科註|科注|玄義|文句|義疏|略疏|疏鈔)$)"
)

T24_MONASTIC_VINAYA_RE = re.compile(
    r"(?:根本說一切有部|戒本|羯磨|毘奈耶|毗奈耶|律|威儀經|犯戒|比丘尼戒|沙彌.{0,4}戒|優婆塞五戒相經|解脫戒經|毘尼母經|迦葉禁戒經|五恐怖世經|目連問戒律)"
)

SA_MERIT_RE = re.compile(
    r"\b(?:phala[śs]ruti|ānu[śs]a[ṃm]sā|pu[ṇn]ya|sarvap[āa]pa|p[āa]pak[ṣs]aya|k[ṣs]aya|dh[āa]rayati|dh[āa]rayet|v[āa]cayati|v[āa]cayet"
    r"|likhati|likhet|rak[ṣs][āa]|paritr[āa][ṇn]a|vy[āa]dhi|rogan[āa][śs]a|[āa]yu[ḥh]|d[īi]rgh[āa]yu|du[ḥh]kha|naraka|sukh[āa]vat[īi]|buddhatva"
    r"|siddhi|sarvakarma|[āa]vara[ṇn]a|vi[śs]uddhi|abhaya|ma[ṅn]gala|ya[ḥh]\s+ka[śs]cit|yasya\s+kasyacit|pa[ṭt]het|śr[ṇn]uy[āa]t)\b",
    re.IGNORECASE,
)

SA_PURE_MANTRA_LINE_RE = re.compile(
    r"^(?:o[ṃṁm]|nama[ḥh]|namo|tadyath[āa]|sv[āa]h[āa]|h[ūu][ṃṁm]|pha[ṭt]|hr[īi][ḥh])\b",
    re.IGNORECASE,
)

EN_MERIT_RE = re.compile(
    r"\b(?:merit|benefit|benefits|blessing|whoever\s+(?:recites|holds|writes|remembers|wears|keeps|hears|reads)"
    r"|purifies?\s+(?:all\s+)?(?:karma|obscurations|sins|misdeeds)|protects?\s+from|protection"
    r"|longevity|long\s+life|heals?|illness|disease|rebirth|pure\s+land|enlightenment|liberation|wish-fulfilling)\b",
    re.IGNORECASE,
)

ANAPHORIC_START_RE = re.compile(r"^(?:「)?(?:是人|彼人|此人|復次|其惡死者|得十五種善生者|一者|二者|爾時彼|如是)")

# Standard 8-dimension Buddhist merit taxonomy
MERIT_TAG_RULES: list[tuple[str, re.Pattern[str]]] = [
    ("消业灭罪", re.compile(r"滅.{0,8}罪|灭.{0,8}罪|消.{0,8}罪|消.{0,8}業|消.{0,8}业|銷滅|除.{0,8}罪|除.{0,8}業|除.{0,8}业|除.{0,8}障|懺悔|忏悔|五逆|十惡|清淨業障|清净业障|sarvapāpa|pāpa|purif", re.I)),
    ("延寿愈病", re.compile(r"增壽|增寿|延壽|延寿|延命|長壽|长寿|益壽|治病|愈病|除病|病苦|病悉得除|解脫.{0,4}病|疾疫|疫病|療|疗|短命|橫死|横死|āyuḥ|vyādhi|roga|longevity|heal|illness|disease", re.I)),
    ("息灾护身", re.compile(r"息災|息灾|辟除|護身|护身|擁護|拥护|守護|守护|衛護|卫护|護國|护国|免.{0,6}難|免.{0,6}难|怖畏|怨敵|怨敌|水火|盜賊|盗贼|刀兵|刀不能害|火不能燒|毒不能中|災厄|灾厄|灾障|衰患|rakṣā|paritrāṇa|protect", re.I)),
    ("增长福慧", re.compile(r"福德|福聚|福利|福報|福报|資糧|资粮|财富|財寶|财宝|富饒|富饶|善根|吉祥|安樂|安乐|智慧|辯才|辩才|聰明|聪明|puṇya|maṅgala|merit|wealth|wisdom", re.I)),
    ("超度往生", re.compile(r"往生|淨土|净土|極樂|极乐|不墮惡|不堕恶|惡道|恶道|惡趣|恶趣|地獄|地狱|超度|超拔|亡者|中陰|中阴|生天|善趣|sukhāvatī|naraka|rebirth|pure\s+land", re.I)),
    ("满愿成就", re.compile(r"所求|滿願|满愿|如意|遂意|隨心|随心|悉地|成就|靈驗|灵验|求子|求男|求女|願望|愿望|siddhi|wish-fulfilling|accomplish", re.I)),
    ("伏魔除障", re.compile(r"降伏|伏魔|破魔|魔障|天魔|邪術|邪术|蠱毒|蛊毒|鬼神|非人|羅剎|罗刹|惡夢|恶梦|回遮|迴遮|違緣|违缘|障碍|障礙|āvaraṇa|demon|obstacle", re.I)),
    ("开智证悟", re.compile(r"菩提|成佛|阿耨多羅|三昧|正定|解脫|解脱|不退轉|不退转|般若|明心|見性|见性|法界|神通|宿命|悟道|四沙門果|buddhatva|enlightenment|liberation|samādhi", re.I)),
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
    if not s:
        return ""
    return " ".join(s.split())


def fold_stage1_zh(s: str) -> str:
    return (s or "").translate(_STAGE1_FOLD_TRANS)


def norm_title_for_match(s: str) -> str:
    s = re.sub(r"^佛說", "", clean_text(s))
    s = re.sub(r"[\s《》「」『』（）()\[\]【】·・,，。、：:；;]", "", s)
    return fold_stage1_zh(s)


def is_hard_non_merit_genre(cid: str, col: str, title: str) -> bool:
    """
    Deterministic genre pre-filter (NEVER bypassed by maxScore).
    Excludes catalogs, lexicons/phonology, monastic Vinaya codes, Abhidharma/Śāstras,
    Chan Yulu, biographies, and histories while preserving Mahāyāna Bodhisattva-precept sūtras.
    """
    t = clean_text(title)
    if HARD_NON_MERIT_TITLE_RE.search(t):
        return True
    # Taishō division structure
    if col == "T" and cid:
        m = re.match(r"^T(\d{2})n", cid)
        if m:
            vol = int(m.group(1))
            # T22-T23: pure Śrāvakayāna monastic Vinaya codes
            if vol in (22, 23):
                return True
            # T24: mixed monastic Vinaya & Mahāyāna Bodhisattva-precept sūtras
            if vol == 24:
                if not t.endswith("經") or T24_MONASTIC_VINAYA_RE.search(t):
                    return True
            # T25-T32: Abhidharma / Śāstras (exclude treatises ending in 論; preserve sūtras/stotras)
            if 25 <= vol <= 32 and (t.endswith("論") or t.endswith("論頌") or t.endswith("頌")):
                return True
    # Any title ending in 律 (except if explicitly a sūtra)
    if t.endswith("律") and not t.endswith("經"):
        return True
    return False


# ==============================================================================
# 2. Heading Classifier & O(n) `三分科經` + Paratext Gate State Machine
# ==============================================================================

def is_byline_heading(s: str) -> bool:
    s = clean_text(s)
    if not s:
        return False
    if BYLINE_KW_RE.search(s):
        return True
    if len(s) <= 80 and BYLINE_END_RE.search(s) and BYLINE_ROLE_RE.search(s):
        return True
    if len(s) <= 18 and re.search(r"(?:編錄|編次|編集|重編|校勘|重校)$", s):
        return True
    return False


def classify_heading(raw: str, sutra_title: str = "") -> str:
    """
    Order-sensitive O(1) classifier for CBETA `kind == 'h'` paragraphs.
    Returns one of: 'catalog', 'preface', 'fascicle', 'translator', 'title', 'chapter', 'other'.
    ONLY 'chapter' may populate `sectionHeading` on downstream passages/quotes.
    """
    s = clean_text(raw)
    if not s or CATALOG_HEAD_RE.match(s):
        return "catalog"
    # Explicit preface headings (checked BEFORE chapter so '御製觀世音普門品經序' -> 'preface'!)
    if PREFACE_HEAD_STRONG_RE.search(s):
        return "preface"
    if PREFACE_HEAD_TAIL_XU_RE.search(s) and "序品" not in s:
        return "preface"
    # Translator / author / compiler bylines (checked BEFORE chapter/title!)
    if is_byline_heading(s):
        return "translator"
    # Explicit chapter/pin markers
    if CHAPTER_PIN_RE.search(s):
        return "chapter"
    # Fascicle markers
    if FASCICLE_ONLY_RE.search(s):
        return "fascicle"
    # Repeated sutra title
    nt = norm_title_for_match(sutra_title)
    ns = norm_title_for_match(s)
    if nt and len(ns) >= 3 and (ns == nt or ns in nt or nt in ns):
        return "title"
    # Short residual headings (excluding titles ending in 經/論/律/咒/呪)
    if len(s) <= 45 and not re.search(r"(?:經|論|律|真言|陀羅尼)$", s):
        return "chapter"
    return "other"


_CJK_FAST_RE = re.compile(r"[\u3400-\u9FFF]")
_LATIN_FAST_RE = re.compile(r"[A-Za-z\u00C0-\u024F\u1E00-\u1EFF]")
_HAS_LATIN_HINT_RE = re.compile(r"[A-Za-z]{4}")


def is_unmarked_phonetic_dharani(raw: str) -> bool:
    """
    Detect unmarked phonetic dhāraṇī paragraphs mis-tagged as `kind == 't'` in CBETA:
      (a) Raw Latin/IAST transliteration (>60% Latin, >=20 Latin chars, mantra tokens)
      (b) Numbered Tang phonetic syllables `(一)...(二)...(三)...(四)` with short spans
          or fanqie/phonetic glosses `(反)`/`(切)`/`(二合)`/`(引)`.
    """
    if not raw or len(raw) < 16:
        return False
    # Fast path: 99%+ of ordinary Chinese CBETA prose has neither 4 consecutive Latin letters nor `(`/`（`
    has_paren = "(" in raw or "（" in raw
    if not has_paren:
        if _HAS_LATIN_HINT_RE.search(raw):
            lat_chars = len(_LATIN_FAST_RE.findall(raw))
            if lat_chars >= 20:
                cjk_chars = len(_CJK_FAST_RE.findall(raw))
                if lat_chars > cjk_chars * 2 and RAW_LATIN_MANTRA_RE.search(raw):
                    return True
        return False

    if _HAS_LATIN_HINT_RE.search(raw):
        lat_chars = len(_LATIN_FAST_RE.findall(raw))
        if lat_chars >= 20:
            cjk_chars = len(_CJK_FAST_RE.findall(raw))
            if lat_chars > cjk_chars * 2 and RAW_LATIN_MANTRA_RE.search(raw):
                return True

    markers = PHONETIC_NUMBERED_MARKER_RE.findall(raw)
    if len(markers) >= 4:
        avg_span = len(raw) / max(1, len(markers))
        if avg_span <= 24 or PHONETIC_GLOSS_RE.search(raw):
            if not STRICT_BENEFIT_RE.search(raw):
                return True
    return False


def is_rollcall_para(raw: str) -> bool:
    """Detect Nidāna or mid-body assembly roll-calls (EXC-01 / EXC-02)."""
    head = raw[:240]
    if ROLLCALL_FIXED_RE.search(head):
        return True
    if ROLLCALL_START_RE.search(head) and ROLLCALL_END_KW_RE.search(raw):
        return True
    if LIGHT_RAY_DISPLAY_RE.search(head):
        return True
    if len(raw) < 420 and len(NAME_LIST_ITEM_RE.findall(raw)) >= 5 and not INLINE_SPEECH_START_RE.search(raw):
        return True
    return False


def segment_cbeta_zones(
    paragraphs: list[list[str]],
    title: str = "",
) -> list[dict[str, Any]]:
    """
    Production O(n) `三分科經` + Paratext Gate state machine over all paragraphs of a CBETA text.
    Returns one metadata dict per paragraph index `0..N-1`:
      {
        "paraIndex": int,
        "kind": str,
        "zone": str,          # One of 7 canonical zones
        "include": bool,      # True ONLY for BODY_EXPOSITION & TRANSMISSION_MERITS
        "sectionHeading": str,# Verified chapter heading (NEVER translator byline!)
        "text": str,          # Cleaned text (note: raw verbatim string is preserved in rawText)
        "rawText": str,       # Exact untouched paragraph string from CBETA JSON
      }
    """
    n = len(paragraphs)
    out: list[dict[str, Any]] = []
    state = "INIT"  # INIT, PREFACE, NIDANA, BODY, TRANSMISSION, POST_COLOPHON
    saw_body = False
    current_heading = ""
    nidana_streak = 0

    for i, p in enumerate(paragraphs):
        if len(p) < 2:
            continue
        kind = p[0]
        raw_verbatim = p[1] if isinstance(p[1], str) else ""
        raw = clean_text(raw_verbatim)

        # 1. Explicit dhāraṇī block
        if kind == "d":
            out.append({
                "paraIndex": i, "kind": kind, "zone": "DHARANI_BLOCK",
                "include": False, "sectionHeading": current_heading,
                "text": raw, "rawText": raw_verbatim,
            })
            continue

        # 2. Empty or catalog line (e.g. No. 1153)
        if not raw or CATALOG_HEAD_RE.match(raw):
            zone = "PARATEXT_PREFACE" if not saw_body else "PARATEXT_COLOPHON"
            out.append({
                "paraIndex": i, "kind": kind, "zone": zone,
                "include": False, "sectionHeading": "",
                "text": raw, "rawText": raw_verbatim,
            })
            continue

        # 3. Heading classification (`kind == 'h'`)
        if kind == "h":
            h_type = classify_heading(raw, title)
            if h_type == "preface":
                if saw_body and POST_COLOPHON_HEAD_RE.search(raw):
                    state = "POST_COLOPHON"
                    zone = "PARATEXT_COLOPHON"
                else:
                    state = "PREFACE"
                    zone = "PARATEXT_PREFACE"
            elif h_type == "translator":
                if state == "PREFACE" and BYLINE_TRANSLATOR_EXIT_RE.search(raw) and not BYLINE_AUTHOR_ONLY_END_RE.search(raw):
                    state = "INIT"
                zone = "PARATEXT_COLOPHON" if state == "POST_COLOPHON" else "PARATEXT_PREFACE"
            elif h_type in ("title", "fascicle"):
                if state == "PREFACE":
                    state = "INIT"
                if h_type == "fascicle" and saw_body and "序品" in current_heading:
                    current_heading = ""
                zone = "PARATEXT_COLOPHON" if state == "POST_COLOPHON" else ("PARATEXT_PREFACE" if not saw_body else "BODY_EXPOSITION")
            elif h_type == "chapter":
                if state == "PREFACE":
                    state = "INIT"
                if state == "POST_COLOPHON":
                    zone = "PARATEXT_COLOPHON"
                else:
                    current_heading = raw
                    if "序品" in raw:
                        state = "NIDANA"
                        nidana_streak = 0
                        zone = "NIDANA_ASSEMBLY"
                    elif TRANSMISSION_HEAD_RE.search(raw):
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
        if DEDICATION_COLOPHON_RE.search(raw[:140]):
            out.append({
                "paraIndex": i, "kind": kind, "zone": "PARATEXT_COLOPHON",
                "include": False, "sectionHeading": current_heading,
                "text": raw, "rawText": raw_verbatim,
            })
            continue

        # 4b. Unmarked phonetic dhāraṇī or raw Latin IAST mis-tagged as `kind == 't'`
        if is_unmarked_phonetic_dharani(raw):
            out.append({
                "paraIndex": i, "kind": kind, "zone": "DHARANI_BLOCK",
                "include": False, "sectionHeading": current_heading,
                "text": raw, "rawText": raw_verbatim,
            })
            continue

        # 4c. Post-colophon stays excluded permanently
        if state == "POST_COLOPHON":
            out.append({
                "paraIndex": i, "kind": kind, "zone": "PARATEXT_COLOPHON",
                "include": False, "sectionHeading": current_heading,
                "text": raw, "rawText": raw_verbatim,
            })
            continue

        # 4d. Active PREFACE stays excluded unless `如是我聞` explicitly starts the sutra
        if state == "PREFACE":
            if RU_SHI_RE.search(raw[:120]):
                state = "BODY" if INLINE_SPEECH_START_RE.search(raw) else "NIDANA"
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
        if not saw_body and i < 15 and PREFACE_BODY_STRONG_RE.search(raw[:160]):
            state = "PREFACE"
            out.append({
                "paraIndex": i, "kind": kind, "zone": "PARATEXT_PREFACE",
                "include": False, "sectionHeading": "",
                "text": raw, "rawText": raw_verbatim,
            })
            continue

        # 4f. `如是我聞` opening formula
        if RU_SHI_RE.search(raw[:120]) and (not saw_body or i < 30 or "序品" in current_heading):
            if INLINE_SPEECH_START_RE.search(raw):
                # Merged single-para 如是我聞 + Buddha speech (e.g. short Āgama/Pāli sutras)
                has_strict_inline = bool(STRICT_PRACTITIONER_COND_RE.search(raw) and STRICT_BENEFIT_RE.search(raw))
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

        # Lazy dual-predicate check — only evaluated on the tiny fraction of paras in NIDANA / rollcall / colophon!
        _strict_merit_cached: bool | None = None

        def _has_strict_merit() -> bool:
            nonlocal _strict_merit_cached
            if _strict_merit_cached is None:
                _strict_merit_cached = bool(STRICT_PRACTITIONER_COND_RE.search(raw) and STRICT_BENEFIT_RE.search(raw))
            return _strict_merit_cached

        # 4g. Inside NIDANA state
        if state == "NIDANA":
            rollcall = is_rollcall_para(raw)
            if rollcall and not _has_strict_merit():
                nidana_streak += 1
                out.append({
                    "paraIndex": i, "kind": kind, "zone": "NIDANA_ASSEMBLY",
                    "include": False, "sectionHeading": current_heading,
                    "text": raw, "rawText": raw_verbatim,
                })
                continue
            if (
                "序品" in current_heading
                and not _has_strict_merit()
                and not INLINE_SPEECH_START_RE.search(raw[:120])
                and not raw.startswith("「")
                and nidana_streak < 35
            ):
                nidana_streak += 1
                out.append({
                    "paraIndex": i, "kind": kind, "zone": "NIDANA_ASSEMBLY",
                    "include": False, "sectionHeading": current_heading,
                    "text": raw, "rawText": raw_verbatim,
                })
                continue
            # Exit NIDANA into BODY
            state = "BODY"
            saw_body = True

        # 4h. Mid-body roll-call / light-ray display guard (e.g., 12 Yakṣas in T14n0450[36..37], T13n0412[144])
        if len(raw) < 420 and is_rollcall_para(raw) and not _has_strict_merit():
            out.append({
                "paraIndex": i, "kind": kind, "zone": "NIDANA_ASSEMBLY",
                "include": False, "sectionHeading": current_heading,
                "text": raw, "rawText": raw_verbatim,
            })
            continue

        # 4i. Sutra closing formula (`信受奉行`, `作禮而去`, `奉教修行`, `合掌而退`)
        if len(raw) < 200 and (i >= int(n * 0.72) or i >= n - 15) and COLOPHON_SUTRA_END_RE.search(raw):
            state = "POST_COLOPHON"
            if not _has_strict_merit():
                out.append({
                    "paraIndex": i, "kind": kind, "zone": "PARATEXT_COLOPHON",
                    "include": False, "sectionHeading": current_heading,
                    "text": raw, "rawText": raw_verbatim,
                })
                continue

        # 4j. Pure ritual manual (`kalpa`) without benefit clause (EXC-06)
        if KALPA_ONLY_RE.search(raw) and not STRICT_BENEFIT_RE.search(raw):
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
# 3. Multi-Window Full-Scripture Packetizer
# ==============================================================================

SENTENCE_SPLIT_RE = re.compile(r"(?<=[。！？；\n])")


def split_long_paragraph(
    para_obj: dict[str, Any],
    max_single_para: int = 1800,
) -> list[dict[str, Any]]:
    """
    Split mega-paragraphs (> max_single_para chars) on sentence boundaries with 1-sentence overlap,
    preserving the exact parent `paraIndex` and metadata so zero long enumerated lists are truncated.
    """
    txt = para_obj["text"]
    if len(txt) <= max_single_para:
        return [para_obj]

    sents = [s for s in SENTENCE_SPLIT_RE.split(txt) if s]
    if len(sents) <= 1:
        # Fallback hard chunks with overlap if punctuation-less block
        step = max(400, max_single_para - 200)
        chunks = []
        for st in range(0, len(txt), step):
            sub = txt[st : st + max_single_para]
            if sub:
                c = dict(para_obj)
                c["text"] = sub
                chunks.append(c)
        return chunks

    chunks = []
    cur: list[str] = []
    cur_len = 0
    for s in sents:
        if cur and cur_len + len(s) > max_single_para:
            c = dict(para_obj)
            c["text"] = "".join(cur)
            chunks.append(c)
            # 1-sentence overlap
            last = cur[-1]
            cur = [last, s] if len(last) < max_single_para // 2 else [s]
            cur_len = sum(len(x) for x in cur)
        else:
            cur.append(s)
            cur_len += len(s)
    if cur:
        c = dict(para_obj)
        c["text"] = "".join(cur)
        chunks.append(c)
    return chunks


def pack_passages_into_windows(
    passages: list[dict[str, Any]],
    source_ref: str,
    source_lang: str,
    target_chars: int = 3400,
    max_single_para: int = 1800,
    max_windows: int = 14,
) -> list[dict[str, Any]]:
    """
    Pack ordered canonical passages into LLM-ready sequential windows.
    If total windows exceed `max_windows`, apply quartile-stratified selection prioritizing
    highest merit density while preserving early, middle, and closing TRANSMISSION_MERITS coverage.
    """
    expanded: list[dict[str, Any]] = []
    for p in passages:
        expanded.extend(split_long_paragraph(p, max_single_para=max_single_para))

    raw_windows: list[list[dict[str, Any]]] = []
    cur_win: list[dict[str, Any]] = []
    cur_chars = 0
    for p in expanded:
        plen = len(p["text"])
        if cur_win and cur_chars + plen > target_chars:
            raw_windows.append(cur_win)
            cur_win = [p]
            cur_chars = plen
        else:
            cur_win.append(p)
            cur_chars += plen
    if cur_win:
        raw_windows.append(cur_win)

    if len(raw_windows) > max_windows:
        # Quartile-stratified selection so early, middle, and closing transmission chapters are ALL covered
        scored_wins: list[tuple[int, float, list[dict[str, Any]]]] = []
        for wi, w in enumerate(raw_windows):
            w_score = sum(float(p.get("score", 1.0)) for p in w)
            if any(p.get("zone") == "TRANSMISSION_MERITS" for p in w):
                w_score += 8.0
            scored_wins.append((wi, w_score, w))

        num_buckets = 4
        bucket_quota = max(1, max_windows // num_buckets)
        chosen_indices: set[int] = set()
        for b in range(num_buckets):
            lo = int(len(raw_windows) * b / num_buckets)
            hi = int(len(raw_windows) * (b + 1) / num_buckets)
            bucket = sorted(scored_wins[lo:hi], key=lambda x: (-x[1], x[0]))
            for wi, _, _ in bucket[:bucket_quota]:
                chosen_indices.add(wi)
        # Fill remaining quota by highest score globally
        for wi, _, _ in sorted(scored_wins, key=lambda x: (-x[1], x[0])):
            if len(chosen_indices) >= max_windows:
                break
            chosen_indices.add(wi)
        raw_windows = [raw_windows[wi] for wi in sorted(chosen_indices)]

    windows_out: list[dict[str, Any]] = []
    for wi, w in enumerate(raw_windows):
        windows_out.append(
            {
                "windowIndex": wi,
                "sourceRef": source_ref,
                "sourceLang": source_lang,
                "charCount": sum(len(p["text"]) for p in w),
                "paragraphs": [
                    {
                        "paraIndex": p["paraIndex"],
                        "kind": p.get("kind", "t"),
                        "zone": p.get("zone", "BODY_EXPOSITION"),
                        "sectionHeading": p.get("sectionHeading", ""),
                        "sourceRef": p.get("sourceRef", source_ref),
                        "sourceLang": p.get("sourceLang", source_lang),
                        "score": p.get("score", 0.0),
                        "reason": p.get("reason", "prose"),
                        "text": p["text"],
                    }
                    for p in w
                ],
            }
        )
    return windows_out


def score_cbeta_paragraphs(
    paragraphs: list[list[str]],
    title: str,
    cid: str = "",
    col: str = "",
    dharani_count: int = 0,
    is_tier_a: bool | None = None,
    target_window_chars: int = 3400,
) -> dict[str, Any]:
    """
    Segment a CBETA scripture with `segment_cbeta_zones`, apply hard non-merit genre gating,
    and build high-recall multi-window packets for Stage-2 LLM extraction.
    """
    n = len(paragraphs)
    if n == 0:
        return {
            "passages": [],
            "windows": [],
            "maxScore": 0.0,
            "ruleTags": [],
            "candidateQuality": "none",
            "isNonMeritGenreHint": False,
            "ruleNonMeritGenre": False,
            "includedBodyChars": 0,
            "zoneCounts": {},
        }

    # 1. Hard non-merit genre check (NEVER bypassed by maxScore!)
    rule_non_merit = is_hard_non_merit_genre(cid, col, title)
    if rule_non_merit:
        return {
            "passages": [],
            "windows": [],
            "maxScore": 0.0,
            "ruleTags": [],
            "candidateQuality": "none",
            "isNonMeritGenreHint": True,
            "ruleNonMeritGenre": True,
            "includedBodyChars": 0,
            "zoneCounts": {},
        }

    # 2. Full O(n) 三分科經 + Paratext Gate segmentation
    zoned = segment_cbeta_zones(paragraphs, title)
    zone_counts: dict[str, int] = {}
    for z in zoned:
        zn = z["zone"]
        zone_counts[zn] = zone_counts.get(zn, 0) + 1

    included_items = [z for z in zoned if z["include"] and len(z["text"]) >= 12]
    included_body_chars = sum(len(z["text"]) for z in included_items)

    # Locate dhāraṇī neighborhood (`[-2, +4]` around any `DHARANI_BLOCK`)
    dharani_indices = [z["paraIndex"] for z in zoned if z["zone"] == "DHARANI_BLOCK"]
    dharani_window: set[int] = set()
    for di in dharani_indices:
        for offset in range(-2, 5):
            j = di + offset
            if 0 <= j < n and offset != 0:
                dharani_window.add(j)

    # Score every included canonical body paragraph
    scored_by_idx: dict[int, dict[str, Any]] = {}
    max_score = 0.0
    for z in included_items:
        idx = z["paraIndex"]
        txt = z["text"]
        cond_hits = len(ZH_CONDITION_RE.findall(txt))
        merit_hits = len(ZH_MERIT_STRONG_RE.findall(txt)) if (cond_hits > 0 or idx in dharani_window or z["zone"] == "TRANSMISSION_MERITS" or included_body_chars <= 6000) else 0
        strict_cond = bool(STRICT_PRACTITIONER_COND_RE.search(txt)) if cond_hits > 0 else False
        strict_ben = bool(STRICT_BENEFIT_RE.search(txt)) if strict_cond else False

        length_norm = min(1.0, 260.0 / max(120.0, float(len(txt))))
        score = (merit_hits * 3.0 + cond_hits * 2.0) * (0.55 + 0.45 * length_norm)
        if cond_hits > 0 and merit_hits > 0:
            score += 4.5
        if strict_cond and strict_ben:
            score += 3.0

        reason = "prose"
        if idx in dharani_window:
            score += 4.0
            reason = "near-dharani"
        elif z["zone"] == "TRANSMISSION_MERITS":
            score += 2.0
            reason = "transmission-section"

        if score > max_score:
            max_score = score

        scored_by_idx[idx] = {
            "paraIndex": idx,
            "kind": z["kind"],
            "zone": z["zone"],
            "sectionHeading": z["sectionHeading"],
            "sourceRef": cid,
            "sourceLang": "lzh",
            "score": round(score, 2),
            "reason": reason,
            "condHits": cond_hits,
            "meritHits": merit_hits,
            "strictPair": strict_cond and strict_ben,
            "text": z["rawText"],  # Exact verbatim CBETA paragraph string!
        }

    # 3. Exhaustive recall for short scriptures (<= 6,000 included chars);
    #    high-recall merit-candidate filtering for medium/long scriptures.
    selected_indices: set[int] = set()
    if included_body_chars <= 6000:
        for z in included_items:
            selected_indices.add(z["paraIndex"])
    else:
        for idx, item in scored_by_idx.items():
            if len(item["text"]) < 15:
                continue
            keep = (
                item["strictPair"]
                or (item["condHits"] > 0 and item["meritHits"] > 0)
                or (idx in dharani_window and (item["condHits"] > 0 or item["meritHits"] > 0))
                or (item["zone"] == "TRANSMISSION_MERITS" and item["meritHits"] > 0)
            )
            if keep:
                selected_indices.add(idx)

        # Add 1 preceding canonical context paragraph for anaphoric starts (`是人`, `彼人`, `復次`, `得十五種善生者`)
        inc_order = [z["paraIndex"] for z in included_items]
        pos_map = {pidx: pos for pos, pidx in enumerate(inc_order)}
        extra: set[int] = set()
        for idx in list(selected_indices):
            txt = scored_by_idx[idx]["text"]
            if ANAPHORIC_START_RE.search(txt[:30]):
                pos = pos_map.get(idx, 0)
                if pos > 0:
                    prev_idx = inc_order[pos - 1]
                    if len(scored_by_idx[prev_idx]["text"]) <= 900:
                        extra.add(prev_idx)
        selected_indices.update(extra)

    ordered_passages = [scored_by_idx[idx] for idx in sorted(selected_indices)]
    # Determine Tier A (max 14 windows) vs Tier B (max 4 windows)
    if is_tier_a is None:
        m_vol = re.match(r"^T(\d{2})n", cid) if cid else None
        is_t01_21 = bool(m_vol and 1 <= int(m_vol.group(1)) <= 21)
        is_tier_a = bool(dharani_count > 0 or len(dharani_indices) > 0 or is_t01_21 or not cid)

    max_windows = 14 if is_tier_a else 4
    windows = pack_passages_into_windows(
        ordered_passages,
        source_ref=cid,
        source_lang="lzh",
        target_chars=target_window_chars,
        max_single_para=1800,
        max_windows=max_windows,
    )

    # Flatten retained passages from windows for backward compatibility / summary stats
    retained_passages: list[dict[str, Any]] = []
    seen_p: set[int] = set()
    for w in windows:
        for p in w["paragraphs"]:
            if p["paraIndex"] not in seen_p:
                seen_p.add(p["paraIndex"])
                retained_passages.append(p)

    combined_text = "\n".join(p["text"] for p in retained_passages[:30])
    rule_tags = infer_rule_tags(combined_text) if max_score >= 4.5 else []

    if max_score >= 10.0:
        quality = "high"
    elif max_score >= 5.0:
        quality = "medium"
    elif max_score >= 3.0 or len(windows) > 0:
        quality = "low"
    else:
        quality = "none"

    return {
        "passages": retained_passages,
        "windows": windows,
        "maxScore": round(max_score, 2),
        "ruleTags": rule_tags,
        "candidateQuality": quality,
        "isNonMeritGenreHint": False,
        "ruleNonMeritGenre": False,
        "includedBodyChars": included_body_chars,
        "zoneCounts": zone_counts,
    }


# ==============================================================================
# 4. Focused Sub-Chapter / Compendium Context & Non-CBETA Source Extractors
# ==============================================================================

GENERIC_TITLE_NOISE_RE = re.compile(
    r"(?:佛說|大乘|聖|神咒|神呪|陀羅尼|真言|密言|心咒|根本咒|護持|守護|全本|校勘|梵本|卷|經|咒|呪|（[^）]*）|\([^)]*\))"
)


def extract_distinctive_keywords(title_zh: str, deity_zh: str = "") -> list[str]:
    """Extract distinctive 2-6 char Chinese keywords for locating a sub-mantra inside a large sutra."""
    kws: list[str] = []
    # Check part after '·' (e.g. '妙法莲华经·药王菩萨护经陀罗尼')
    parts = [p.strip() for p in re.split(r"[·・]", title_zh or "") if p.strip()]
    sources = (parts[1:] if len(parts) > 1 else []) + [deity_zh or "", title_zh or ""]
    for src in sources:
        s = fold_stage1_zh(src)
        s = re.sub(r"[（(][^）)]*[）)]", " ", s)
        s = GENERIC_TITLE_NOISE_RE.sub(" ", s)
        for tok in re.findall(r"[\u4e00-\u9fff]{2,8}", s):
            tok = re.sub(r"(?:菩薩|菩萨|天王|大將|大将|如來|如来|大明王|明王)$", "", tok)
            if len(tok) >= 2 and tok not in kws:
                kws.append(tok)
    return kws[:6]


def extract_focused_cbeta_windows(
    paragraphs: list[list[str]],
    cbeta_title: str,
    cid: str,
    entry_title: str,
    deity_zh: str = "",
    raw_snippet: str = "",
    is_compendium: bool = False,
    precomputed_zoned: list[dict[str, Any]] | None = None,
) -> list[dict[str, Any]]:
    """
    Locate entry-specific zoned paragraphs inside a compendium (`F28n1071`, `T18n0901`, `T21n1336`)
    or a large multi-chapter sutra (`T09n0262`, `T14n0450`, `T20n1060`, `T16n0665`, etc.)
    STRICTLY using `segment_cbeta_zones` so prefaces/nidana/dharani/colophon are NEVER included.
    """
    zoned = precomputed_zoned if precomputed_zoned is not None else segment_cbeta_zones(paragraphs, cbeta_title)
    by_idx = {z["paraIndex"]: z for z in zoned}
    n = len(paragraphs)

    kws = extract_distinctive_keywords(entry_title, deity_zh)
    snip_key = fold_stage1_zh(re.sub(r"\s+", "", raw_snippet or ""))[:10]

    hit_indices: list[int] = []
    for z in zoned:
        if z["zone"] in ("PARATEXT_PREFACE", "PARATEXT_COLOPHON"):
            continue
        folded = z.get("_folded")
        if folded is None:
            folded = fold_stage1_zh(z["text"])
            z["_folded"] = folded
        if is_compendium and snip_key and len(snip_key) >= 6:
            folded_ns = z.get("_foldedNoSpace")
            if folded_ns is None:
                folded_ns = re.sub(r"\s+", "", folded)
                z["_foldedNoSpace"] = folded_ns
            if snip_key in folded_ns:
                hit_indices.append(z["paraIndex"])
                continue
        if any(kw in folded for kw in kws[:3]):
            hit_indices.append(z["paraIndex"])

    if not hit_indices:
        return []

    selected: set[int] = set()
    for hi in hit_indices[:8]:
        lo = max(0, hi - 1)
        hi_end = min(n, hi + 5)
        for j in range(lo, hi_end):
            z = by_idx.get(j)
            if not z:
                continue
            if j > hi and z["kind"] == "h" and is_compendium:
                break
            if z["include"] and len(z["text"]) >= 12:
                selected.add(j)

    if not selected:
        return []

    passages = [
        {
            "paraIndex": idx,
            "kind": by_idx[idx]["kind"],
            "zone": by_idx[idx]["zone"],
            "sectionHeading": by_idx[idx]["sectionHeading"],
            "sourceRef": cid,
            "sourceLang": "lzh",
            "score": 8.0,
            "reason": "compendium-context" if is_compendium else "focused-cbeta-context",
            "text": by_idx[idx]["rawText"],
        }
        for idx in sorted(selected)
    ]
    return pack_passages_into_windows(
        passages,
        source_ref=cid,
        source_lang="lzh",
        target_chars=3400,
        max_single_para=1800,
        max_windows=4,
    )


def strip_html_lines(raw: str) -> list[str]:
    """
    Split GRETIL HTML into non-empty lines matching `universalSourceService.ts:1404`
    so `paraIndex` equals the exact 0-indexed non-empty line index rendered in the UI.
    """
    raw = re.sub(r"<script[\s\S]*?</script>", " ", raw, flags=re.I)
    raw = re.sub(r"<style[\s\S]*?</style>", " ", raw, flags=re.I)
    raw = re.sub(r"<[^>]+>", "\n", raw)
    raw = html.unescape(raw)
    return [clean_text(ln) for ln in raw.splitlines() if clean_text(ln)]


def is_mantra_only_sanskrit_line(line: str) -> bool:
    s = clean_text(line)
    if len(s) < 25:
        return True
    if SA_PURE_MANTRA_LINE_RE.match(s) and not SA_MERIT_RE.search(s):
        return True
    # Reject GRETIL metadata headers / comments / license lines
    if s.startswith("#") or re.search(r"(?:GRETIL|Göttingen|Input by|proofread|http://|https://|copyright)", s, re.I):
        return True
    return False


def extract_non_zh_windows(
    lines: list[str],
    source_ref: str,
    source_lang: str,
    para_index_offset: int = 0,
    max_windows: int = 3,
) -> tuple[list[dict[str, Any]], float]:
    """
    Extract Sanskrit (`sa-Latn`) or English (`en`) merit-bearing passages with exact 0-indexed `paraIndex`
    (never -1!), filtering out mantra-only lines and metadata headers.
    """
    scored: list[tuple[float, int, str]] = []
    n = len(lines)
    pat = EN_MERIT_RE if source_lang == "en" else SA_MERIT_RE
    for i, raw_ln in enumerate(lines):
        ln = clean_text(raw_ln)
        if len(ln) < 28:
            continue
        if source_lang == "sa-Latn" and is_mantra_only_sanskrit_line(ln):
            continue
        hits = len(pat.findall(ln))
        if hits == 0:
            continue
        sc = hits * 3.0 + (2.0 if i >= int(n * 0.65) else 0.0)
        scored.append((sc, i + para_index_offset, raw_ln.strip()))

    if not scored:
        return [], 0.0

    scored.sort(key=lambda x: (-x[0], x[1]))
    top = sorted(scored[:18], key=lambda x: x[1])
    max_sc = scored[0][0]
    passages = [
        {
            "paraIndex": idx,
            "kind": "t",
            "zone": "BODY_EXPOSITION",
            "sectionHeading": "",
            "sourceRef": source_ref,
            "sourceLang": source_lang,
            "score": round(sc, 2),
            "reason": "sa-en-merit",
            "text": txt,
        }
        for sc, idx, txt in top
    ]
    windows = pack_passages_into_windows(
        passages,
        source_ref=source_ref,
        source_lang=source_lang,
        target_chars=3000,
        max_single_para=1600,
        max_windows=max_windows,
    )
    return windows, max_sc


# ==============================================================================
# 5. Resilient 9,300-Row Shard Loader & CBETA ID Resolver
# ==============================================================================

def load_shard_entries(repo: pathlib.Path, base_name: str) -> list[dict[str, Any]]:
    """
    Resilient shard loader checking in priority order:
      1. public/corpus/<base_name>.json.gz
      2. public/corpus/<base_name>-p0.json.gz, -p1.json.gz, ...
      3. public/corpus/<base_name>.json
    """
    corpus_dir = repo / "public" / "corpus"
    gz_single = corpus_dir / f"{base_name}.json.gz"
    if gz_single.exists():
        return json.loads(gzip.decompress(gz_single.read_bytes()))
    part_files = sorted(corpus_dir.glob(f"{base_name}-p*.json.gz"))
    if part_files:
        merged: list[dict[str, Any]] = []
        for pf in part_files:
            merged.extend(json.loads(gzip.decompress(pf.read_bytes())))
        return merged
    raw_json = corpus_dir / f"{base_name}.json"
    if raw_json.exists():
        return json.loads(raw_json.read_text("utf-8"))
    return []


def resolve_cbeta_id(
    raw_cid: str,
    cat_map: dict[str, dict[str, Any]],
    cat_lower: dict[str, str],
) -> str:
    """Resolve CBETA ID aliases & case mismatches (e.g. T19n0901->T18n0901, T21n1255B->T21n1255b)."""
    cid = (raw_cid or "").strip()
    if not cid:
        return ""
    cid = CBETA_ID_ALIASES.get(cid, cid)
    if cid in cat_map:
        return cid
    low = cid.lower()
    if low in cat_lower:
        return cat_lower[low]
    return ""


# ==============================================================================
# 6. Main Stage-1 Builder
# ==============================================================================

def build_candidates(
    repo: pathlib.Path,
    canon_dir: pathlib.Path,
    out_dir: pathlib.Path,
) -> dict[str, Any]:
    t0 = time.time()
    out_dir.mkdir(parents=True, exist_ok=True)

    cbeta_text_cache: dict[str, list[list[str]]] = {}
    cbeta_zoned_cache: dict[str, list[dict[str, Any]]] = {}
    cbeta_meta_cache: dict[str, dict[str, Any]] = {}
    cat_map: dict[str, dict[str, Any]] = {}
    cat_lower: dict[str, str] = {}

    def load_cbeta_paragraphs(cid: str, col: str | None = None) -> list[list[str]]:
        if cid in cbeta_text_cache:
            return cbeta_text_cache[cid]
        if not col:
            m = re.match(r"^([A-Z]+)", cid)
            col = m.group(1) if m else "T"
        p = canon_dir / "cbeta" / col / f"{cid}.json.gz"
        if not p.exists():
            return []
        try:
            obj = json.loads(gzip.decompress(p.read_bytes()))
            paras = obj.get("paragraphs") or []
            if cid in COMPENDIUM_IDS:
                cbeta_text_cache[cid] = paras
            return paras
        except Exception:
            return []

    def get_cbeta_zoned(cid: str, paras: list[list[str]], title: str) -> list[dict[str, Any]]:
        if cid in cbeta_zoned_cache:
            return cbeta_zoned_cache[cid]
        zoned = segment_cbeta_zones(paras, title)
        if cid in COMPENDIUM_IDS or len(paras) >= 200:
            cbeta_zoned_cache[cid] = zoned
        return zoned

    # Load auxiliary local non-CBETA sources
    gretil_lines_map: dict[str, list[str]] = {}
    for gdir in [repo / "public/data/baseline/gretil", repo / "data/raw/gretil"]:
        if gdir.exists():
            for fp in gdir.glob("*.htm"):
                if fp.name not in gretil_lines_map:
                    try:
                        gretil_lines_map[fp.name] = strip_html_lines(fp.read_text("utf-8", errors="ignore"))
                    except Exception:
                        pass

    dsbc_sections_by_num: dict[int, list[str]] = {}
    db3_path = repo / "public/data/tier1/db3_dsbc_gretil.json"
    if db3_path.exists():
        db3 = json.loads(db3_path.read_text("utf-8"))
        for sec in db3.get("dharaniSamgrahaSections") or []:
            num = sec.get("sectionNumber")
            if isinstance(num, int):
                dsbc_sections_by_num[num] = list(sec.get("paragraphsIast") or [])

    db4_by_ut: dict[str, dict[str, Any]] = {}
    db4_path = repo / "public/data/tier1/db4_84000.json"
    if db4_path.exists():
        db4 = json.loads(db4_path.read_text("utf-8"))
        for rec in db4.get("records") or []:
            if rec.get("utId"):
                db4_by_ut[rec["utId"]] = rec

    db7_hidas_by_id: dict[str, list[str]] = {}
    db7_path = repo / "public/data/tier23/db7_cudl_hidas.json"
    if db7_path.exists():
        db7 = json.loads(db7_path.read_text("utf-8"))
        for ed in db7.get("hidasCriticalEditions") or []:
            hid = ed.get("id") or ""
            segs = [
                (s.get("text") if isinstance(s, dict) else str(s))
                for s in (ed.get("segments") or [])
            ]
            if hid and segs:
                db7_hidas_by_id[hid] = [s for s in segs if s]

    db8_poly_by_vid: dict[str, list[dict[str, Any]]] = {}
    db8_path = repo / "public/data/tier23/db8_polyglotta.json"
    if db8_path.exists():
        db8 = json.loads(db8_path.read_text("utf-8"))
        for vol in db8.get("volumes") or []:
            vid = str(vol.get("vid") or "")
            if vid:
                db8_poly_by_vid[vid] = vol.get("alignedRows") or []

    db13_kanripo_by_id: dict[str, str] = {}
    db13_path = repo / "public/data/tier4/db13_jp_mikkyo_siddham.json"
    if db13_path.exists():
        db13 = json.loads(db13_path.read_text("utf-8"))
        for rec in db13.get("kanripoRecords") or []:
            rid = rec.get("id") or ""
            kr_id = rec.get("krId") or ""
            txt = clean_text(rec.get("excerptText") or "")
            if txt:
                if rid:
                    db13_kanripo_by_id[rid] = txt
                if kr_id:
                    db13_kanripo_by_id[kr_id] = txt

    # Pre-scan curated shard to know which CBETA IDs are linked to curated entries (promotes to Tier A!)
    curated_arr = load_shard_entries(repo, "shard-curated")
    gretil_arr = load_shard_entries(repo, "shard-gretil")
    db12_arr = load_shard_entries(repo, "shard-12db")

    curated_cbeta_counts: dict[str, int] = {}
    for e in curated_arr:
        if e.get("categoryId") == "vedic-tantra-siddhanta":
            continue
        raw_cid = ((e.get("provenance") or {}).get("cbetaId") or "").strip()
        if raw_cid:
            norm_cid = CBETA_ID_ALIASES.get(raw_cid, raw_cid)
            curated_cbeta_counts[norm_cid.lower()] = curated_cbeta_counts.get(norm_cid.lower(), 0) + 1

    candidates: list[dict[str, Any]] = []
    seen_ids: set[str] = set()
    deduped_duplicates: list[dict[str, Any]] = []

    stats: dict[str, Any] = {
        "rawRows": 0,
        "cbetaCount": 0,
        "curatedCount": 0,
        "gretilCount": 0,
        "db12RawCount": 0,
        "db12UniqueCount": 0,
        "cbetaRuleNonMerit": 0,
        "cbetaWindowsTotal": 0,
        "nonCbetaWindowsTotal": 0,
        "inheritedCbetaLinks": 0,
    }

    # --------------------------------------------------------------------------
    # A. Process all 5,017 CBETA Full Canon Scriptures
    # --------------------------------------------------------------------------
    catalog_path = canon_dir / "catalog.json.gz"
    if catalog_path.exists():
        catalog = json.loads(gzip.decompress(catalog_path.read_bytes()))
        for item in catalog:
            cat_map[item["id"]] = item
            cat_lower[item["id"].lower()] = item["id"]

        print(f"[Stage 1 v2] Scanning {len(catalog):,} CBETA Full Canon scriptures...", flush=True)
        for i, item in enumerate(catalog):
            cid = item["id"]
            col = item["collection"]
            title = item.get("title") or ""
            byline = item.get("byline") or ""
            dharani_count = int(item.get("dharani") or 0)
            chars = int(item.get("chars") or 0)

            stats["rawRows"] += 1
            stats["cbetaCount"] += 1

            m_vol = re.match(r"^T(\d{2})n", cid)
            is_t01_21 = bool(m_vol and 1 <= int(m_vol.group(1)) <= 21)
            is_curated_linked = cid.lower() in curated_cbeta_counts
            is_tier_a = bool(dharani_count > 0 or is_t01_21 or is_curated_linked)

            paras = load_cbeta_paragraphs(cid, col)
            res = score_cbeta_paragraphs(
                paras,
                title=title,
                cid=cid,
                col=col,
                dharani_count=dharani_count,
                is_tier_a=is_tier_a,
            )

            cbeta_meta_cache[cid] = {
                "title": title,
                "chars": chars,
                "col": col,
                "ruleNonMeritGenre": res["ruleNonMeritGenre"],
                "hasWindows": len(res["windows"]) > 0,
                "maxScore": res["maxScore"],
                "ruleTags": res["ruleTags"],
            }

            if res["ruleNonMeritGenre"]:
                stats["cbetaRuleNonMerit"] += 1
            stats["cbetaWindowsTotal"] += len(res["windows"])

            q = res["candidateQuality"]
            # Priority ordering: process CBETA canon BEFORE inherited curated/DB entries!
            if is_curated_linked:
                priority = 5
            elif dharani_count > 0:
                priority = 10 if q in ("high", "medium") else 15
            elif is_t01_21 and q in ("high", "medium"):
                priority = 20
            elif q in ("high", "medium"):
                priority = 30
            elif col == "T":
                priority = 50
            else:
                priority = 60

            rec_id = f"canon:{cid}"
            seen_ids.add(rec_id)
            candidates.append(
                {
                    "id": rec_id,
                    "rawId": cid,
                    "sourceKind": "cbeta-canon",
                    "collection": col,
                    "priority": priority,
                    "titleZh": title,
                    "titleSanskrit": "",
                    "titleEn": "",
                    "translator": byline,
                    "deityZh": "",
                    "dharaniCount": dharani_count,
                    "chars": chars,
                    "cbetaId": cid,
                    "sourceRef": cid,
                    "sourceLang": "lzh",
                    "inheritCbetaId": "",
                    "candidateQuality": q,
                    "maxScore": res["maxScore"],
                    "isNonMeritGenreHint": res["isNonMeritGenreHint"],
                    "ruleNonMeritGenre": res["ruleNonMeritGenre"],
                    "hasSourceProse": len(res["windows"]) > 0,
                    "ruleTags": res["ruleTags"],
                    "curatedHint": "",
                    "windows": res["windows"],
                    "zoneCounts": res["zoneCounts"],
                }
            )

            if (i + 1) % 1000 == 0:
                print(f"  CBETA scanned {i+1:,}/{len(catalog):,} ({time.time()-t0:.1f}s)", flush=True)
    else:
        print(f"WARNING: CBETA catalog not found at {catalog_path}", flush=True)

    # B. Process all Non-CBETA Rows (Curated / GRETIL / 16-DB / Tier 5 entryShards)
    # --------------------------------------------------------------------------
    shard_batches: list[tuple[str, list[dict[str, Any]], int]] = [
        ("curated", curated_arr, 12),
        ("gretil", gretil_arr, 25),
        ("global-12db", db12_arr, 35),
    ]
    base_loaded_stems = {"shard-curated", "shard-gretil", "shard-12db"}
    manifest_path = repo / "public/corpus/manifest.json"
    if manifest_path.exists():
        man = json.loads(manifest_path.read_text("utf-8"))
        for desc in man.get("entryShards") or []:
            fname = desc.get("file") or ""
            stem = fname[:-5] if fname.endswith(".json") else fname
            if not stem or stem in base_loaded_stems:
                continue
            sid = desc.get("id") or stem
            extra_arr = load_shard_entries(repo, stem)
            if extra_arr:
                shard_batches.append((sid, extra_arr, 35))

    for shard_kind, arr, base_prio in shard_batches:
        print(f"[Stage 1 v2] Scanning {len(arr):,} rows from {shard_kind}...", flush=True)
        for row_idx, e in enumerate(arr):
            stats["rawRows"] += 1
            if shard_kind == "curated":
                stats["curatedCount"] += 1
            elif shard_kind == "gretil":
                stats["gretilCount"] += 1
            else:
                stats["db12RawCount"] += 1
            eid = e["id"]
            if eid in seen_ids:
                deduped_duplicates.append({
                    "id": eid,
                    "shardKind": shard_kind,
                    "rowIndex": row_idx,
                    "titleZh": e.get("titleZh") or "",
                })
                continue
            seen_ids.add(eid)
            if shard_kind == "global-12db":
                stats["db12UniqueCount"] += 1

            prov = e.get("provenance") or {}
            db_id = prov.get("databaseId") or e.get("categoryId") or shard_kind
            raw_cid = prov.get("cbetaId") or ""
            gretil_file = prov.get("gretilFile") or ""
            title_zh = e.get("titleZh") or ""
            title_sa = e.get("titleSanskritIast") or ""
            title_en = e.get("titleEnglish") or ""
            translator = e.get("translatorZh") or ""
            deity = e.get("deityZh") or ""
            existing_merits = clean_text(e.get("meritsAndSummaryZh") or "")
            raw_snippet = clean_text(prov.get("rawSnippet") or "")

            # Filter auto-generated boilerplate summaries so they are NEVER treated as curated hints
            is_template = (
                existing_merits.startswith("源自全球第")
                or existing_merits.startswith("源自尼泊尔数字化梵文佛典库")
                or existing_merits.startswith("本条目直接构建自")
                or existing_merits.startswith("大正新修大藏经")
                or existing_merits.startswith("收录于")
            )
            # Keep curatedHint ONLY as prompt-only metadata — NEVER inside windows[]/passages[]!
            curated_hint = "" if (is_template or shard_kind != "curated") else existing_merits[:700]

            # Resolve CBETA ID (FIXED: removed `"未检得本条汉字咒文"` skip bug! Keep ONLY vedic skip!)
            skip_cbeta_inherit = e.get("categoryId") == "vedic-tantra-siddhanta"
            resolved_cid = "" if skip_cbeta_inherit else resolve_cbeta_id(raw_cid, cat_map, cat_lower)

            windows: list[dict[str, Any]] = []
            inherit_cbeta_id = ""
            source_ref = eid
            source_lang = "sa-Latn" if shard_kind == "gretil" else "lzh"
            max_score = 0.0
            rule_tags: list[str] = []
            rule_non_merit = False

            # --- Exact per-source linkage priority (aligned 1:1 with src/core/sources/entrySources.ts) ---
            if shard_kind == "curated":
                if skip_cbeta_inherit:
                    # 25 Vedic/non-Buddhist entries: NEVER inherit CBETA
                    source_ref = eid
                    source_lang = "sa-Latn"
                elif resolved_cid:
                    source_ref = resolved_cid
                    source_lang = "lzh"
                    cmeta = cbeta_meta_cache.get(resolved_cid) or {}
                    c_title = cmeta.get("title") or ""
                    c_chars = int(cmeta.get("chars") or 0)
                    rule_tags = list(cmeta.get("ruleTags") or [])
                    rule_non_merit = bool(cmeta.get("ruleNonMeritGenre"))

                    if resolved_cid in COMPENDIUM_IDS:
                        comp_paras = load_cbeta_paragraphs(resolved_cid, cmeta.get("col"))
                        windows = extract_focused_cbeta_windows(
                            comp_paras, c_title, resolved_cid, title_zh, deity, raw_snippet,
                            is_compendium=True, precomputed_zoned=get_cbeta_zoned(resolved_cid, comp_paras, c_title),
                        )
                        max_score = 8.0 if windows else 0.0
                    else:
                        # Compute folded CJK char overlap between entry title & CBETA sutra title
                        e_core = GENERIC_TITLE_NOISE_RE.sub("", fold_stage1_zh(title_zh))
                        c_core = GENERIC_TITLE_NOISE_RE.sub("", fold_stage1_zh(c_title))
                        shared_chars = len(set(re.findall(r"[\u4e00-\u9fff]", e_core)) & set(re.findall(r"[\u4e00-\u9fff]", c_core)))
                        is_shared_cid = curated_cbeta_counts.get(resolved_cid.lower(), 0) >= 2
                        is_sub_mantra = (
                            "·" in title_zh
                            or (c_chars > 30000 and shared_chars < 4)
                            or (is_shared_cid and shared_chars < 4)
                        )
                        if is_sub_mantra:
                            sutra_paras = load_cbeta_paragraphs(resolved_cid, cmeta.get("col"))
                            windows = extract_focused_cbeta_windows(
                                sutra_paras, c_title, resolved_cid, title_zh, deity, raw_snippet,
                                is_compendium=False, precomputed_zoned=get_cbeta_zoned(resolved_cid, sutra_paras, c_title),
                            )
                            if windows:
                                max_score = 8.0
                            elif c_chars <= 30000 and not rule_non_merit:
                                inherit_cbeta_id = resolved_cid
                                max_score = float(cmeta.get("maxScore") or 0.0)
                                stats["inheritedCbetaLinks"] += 1
                        else:
                            # Primary full-sutra curated entry (e.g. mahapratisara -> T20n1153, nilakantha -> T20n1060)
                            if not rule_non_merit:
                                inherit_cbeta_id = resolved_cid
                                max_score = float(cmeta.get("maxScore") or 0.0)
                                stats["inheritedCbetaLinks"] += 1
                else:
                    # 20 non-CBETA liturgy/terma entries (NEVER fall back to unrelated GRETIL files!)
                    source_ref = eid
                    source_lang = "lzh"

            elif db_id in ("db2_taisho_ext", "db13_jp_mikkyo_siddham"):
                if re.match(r"^T84n27\d{2}", raw_cid) or "sat-zuzo" in eid:
                    rule_non_merit = True
                    source_ref = eid
                    source_lang = "lzh"
                elif resolved_cid:
                    source_ref = resolved_cid
                    source_lang = "lzh"
                    cmeta = cbeta_meta_cache.get(resolved_cid) or {}
                    rule_non_merit = bool(cmeta.get("ruleNonMeritGenre"))
                    if resolved_cid in COMPENDIUM_IDS:
                        comp_paras = load_cbeta_paragraphs(resolved_cid, cmeta.get("col"))
                        windows = extract_focused_cbeta_windows(
                            comp_paras, cmeta.get("title", ""), resolved_cid, title_zh, deity, raw_snippet,
                            is_compendium=True, precomputed_zoned=get_cbeta_zoned(resolved_cid, comp_paras, cmeta.get("title", "")),
                        )
                        max_score = 6.0 if windows else 0.0
                    elif not rule_non_merit:
                        inherit_cbeta_id = resolved_cid
                        max_score = float(cmeta.get("maxScore") or 0.0)
                        rule_tags = list(cmeta.get("ruleTags") or [])
                        stats["inheritedCbetaLinks"] += 1
                elif eid in db13_kanripo_by_id or (prov.get("krId") or "") in db13_kanripo_by_id:
                    kr_txt = db13_kanripo_by_id.get(eid) or db13_kanripo_by_id.get(prov.get("krId") or "", "")
                    if len(kr_txt) >= 30 and (ZH_MERIT_STRONG_RE.search(kr_txt) or ZH_CONDITION_RE.search(kr_txt)):
                        source_ref = eid
                        source_lang = "lzh"
                        windows = pack_passages_into_windows(
                            [{
                                "paraIndex": 0, "kind": "t", "zone": "BODY_EXPOSITION",
                                "sectionHeading": "", "sourceRef": eid, "sourceLang": "lzh",
                                "score": 5.0, "reason": "kanripo-excerpt", "text": kr_txt,
                            }],
                            source_ref=eid, source_lang="lzh", max_windows=1,
                        )
                        max_score = 5.0

            elif db_id == "db1_fangshan":
                if resolved_cid:
                    source_ref = resolved_cid
                    source_lang = "lzh"
                    cmeta = cbeta_meta_cache.get(resolved_cid) or {}
                    comp_paras = load_cbeta_paragraphs(resolved_cid, cmeta.get("col"))
                    if comp_paras:
                        windows = extract_focused_cbeta_windows(
                            comp_paras, cmeta.get("title", ""), resolved_cid, title_zh, deity, raw_snippet,
                            is_compendium=True, precomputed_zoned=get_cbeta_zoned(resolved_cid, comp_paras, cmeta.get("title", "")),
                        )
                        max_score = 6.0 if windows else 0.0

            elif shard_kind == "gretil":
                # Primary source is GRETIL Sanskrit (`sourceLang = "sa-Latn"`)
                source_lang = "sa-Latn"
                source_ref = gretil_file or eid
                if gretil_file and gretil_file in gretil_lines_map:
                    windows, max_score = extract_non_zh_windows(
                        gretil_lines_map[gretil_file], source_ref=gretil_file, source_lang="sa-Latn", max_windows=3
                    )
                elif len(raw_snippet) >= 120:
                    snip_lines = [ln for ln in raw_snippet.splitlines() if len(clean_text(ln)) >= 28]
                    if not snip_lines:
                        snip_lines = [raw_snippet]
                    windows, max_score = extract_non_zh_windows(
                        snip_lines, source_ref=eid, source_lang="sa-Latn", max_windows=2
                    )

            elif db_id == "db3_dsbc_gretil":
                source_ref = eid
                source_lang = "sa-Latn"
                m_sec = re.search(r"sec(?:tion)?[-_]?(\d+)", eid, re.I)
                if m_sec:
                    sec_paras = dsbc_sections_by_num.get(int(m_sec.group(1))) or []
                    if sec_paras:
                        windows, max_score = extract_non_zh_windows(
                            sec_paras, source_ref=eid, source_lang="sa-Latn", para_index_offset=1, max_windows=2
                        )

            elif db_id == "db4_84000":
                source_lang = "en"
                m_ut = re.search(r"(UT\d+-\d+-\d+(?:-\d+)?)", eid)
                ut_id = m_ut.group(1) if m_ut else ""
                source_ref = ut_id or eid
                rec = db4_by_ut.get(ut_id) if ut_id else None
                if rec:
                    en_lines = rec.get("englishAlignedLines") or []
                    if en_lines:
                        windows, max_score = extract_non_zh_windows(
                            en_lines, source_ref=source_ref, source_lang="en", para_index_offset=0, max_windows=2
                        )

            elif db_id == "db7_cudl_hidas":
                source_ref = eid
                source_lang = "sa-Latn"
                if eid.startswith("db7-hidas-"):
                    hkey = eid[len("db7-hidas-"):]
                    segs = db7_hidas_by_id.get(hkey) or []
                    if segs:
                        windows, max_score = extract_non_zh_windows(
                            segs, source_ref=eid, source_lang="sa-Latn", max_windows=2
                        )

            elif db_id == "db8_polyglotta":
                source_ref = eid
                m_vid = re.search(r"vid-(\d+)", eid)
                rows = db8_poly_by_vid.get(m_vid.group(1)) if m_vid else None
                if rows:
                    zh_cells = [clean_text(r.get("chinese") or r.get("Chinese") or "") for r in rows]
                    zh_cells = [c for c in zh_cells if len(c) >= 16]
                    en_cells = [clean_text(r.get("english") or r.get("English") or "") for r in rows]
                    en_cells = [c for c in en_cells if len(c) >= 28]
                    if zh_cells and any(ZH_MERIT_STRONG_RE.search(c) for c in zh_cells):
                        source_lang = "lzh"
                        p_list = [
                            {
                                "paraIndex": idx, "kind": "t", "zone": "BODY_EXPOSITION",
                                "sectionHeading": "", "sourceRef": eid, "sourceLang": "lzh",
                                "score": 5.0, "reason": "polyglotta-zh", "text": txt,
                            }
                            for idx, txt in enumerate(zh_cells[:24])
                            if ZH_MERIT_STRONG_RE.search(txt) or ZH_CONDITION_RE.search(txt)
                        ]
                        if p_list:
                            windows = pack_passages_into_windows(p_list, source_ref=eid, source_lang="lzh", max_windows=2)
                            max_score = 5.0
                    elif en_cells:
                        source_lang = "en"
                        windows, max_score = extract_non_zh_windows(en_cells, source_ref=eid, source_lang="en", max_windows=2)

            elif db_id in ("db15_shingon_visiblemantra", "db16_sanskrit_tantra_ext", "db11_idp_dunhuang"):
                if resolved_cid:
                    cmeta = cbeta_meta_cache.get(resolved_cid) or {}
                    rule_non_merit = bool(cmeta.get("ruleNonMeritGenre"))
                    if not rule_non_merit and resolved_cid not in COMPENDIUM_IDS:
                        source_ref = resolved_cid
                        source_lang = "lzh"
                        inherit_cbeta_id = resolved_cid
                        max_score = float(cmeta.get("maxScore") or 0.0)
                        rule_tags = list(cmeta.get("ruleTags") or [])
                        stats["inheritedCbetaLinks"] += 1

            elif db_id == "db12_muktabodha_ochs":
                if "ochs" in eid:
                    rule_non_merit = True
                source_ref = eid
                source_lang = "sa-Latn"

            else:
                # db5, db6, db9, db10, db14: catalog/rubric/mantra-only records -> hasSourceProse = False
                source_ref = eid
                source_lang = "sa-Latn"

            # Check hard non-merit title on non-CBETA entries too
            if not rule_non_merit and title_zh and is_hard_non_merit_genre(resolved_cid, "", title_zh):
                rule_non_merit = True
                windows = []
                inherit_cbeta_id = ""

            stats["nonCbetaWindowsTotal"] += len(windows)
            has_prose = bool(windows or inherit_cbeta_id)
            if not rule_tags and windows:
                rule_tags = infer_rule_tags("\n".join(p["text"] for w in windows for p in w["paragraphs"]))

            if shard_kind == "curated":
                prio = 12  # Runs right after Tier-A CBETA so `inheritCbetaId` hits cache cleanly!
            elif inherit_cbeta_id:
                prio = base_prio
            elif windows:
                prio = base_prio + 2
            else:
                prio = 70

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
                    "chars": 0,
                    "cbetaId": resolved_cid,
                    "sourceRef": source_ref,
                    "sourceLang": source_lang,
                    "inheritCbetaId": inherit_cbeta_id,
                    "candidateQuality": quality,
                    "maxScore": round(max_score, 2),
                    "isNonMeritGenreHint": rule_non_merit,
                    "ruleNonMeritGenre": rule_non_merit,
                    "hasSourceProse": has_prose,
                    "ruleTags": rule_tags,
                    "curatedHint": curated_hint,
                    "windows": windows,
                }
            )

    # Hard invariant assertion: ZERO synthetic `paraIndex == -1` passages anywhere!
    neg_para_count = sum(
        1
        for rec in candidates
        for w in rec.get("windows") or []
        for p in w.get("paragraphs") or []
        if p.get("paraIndex") is None or p["paraIndex"] < 0
    )
    assert neg_para_count == 0, f"FATAL: Found {neg_para_count} synthetic paraIndex < 0 passages!"

    # Sort: CBETA canon first (priority ascending), then curated/inherited/non-CBETA
    candidates.sort(key=lambda x: (0 if x["sourceKind"] == "cbeta-canon" else 1, x["priority"], -x["maxScore"], x["id"]))

    out_jsonl_gz = out_dir / "merits-candidates-v2.jsonl.gz"
    with gzip.open(out_jsonl_gz, "wt", encoding="utf-8", compresslevel=9) as f:
        for rec in candidates:
            f.write(json.dumps(rec, ensure_ascii=False, separators=(",", ":")) + "\n")

    manifest = {
        "specVersion": "2.0",
        "generatedAt": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        "rawRows": stats["rawRows"],
        "uniqueCandidates": len(candidates),
        "dedupedDuplicates": deduped_duplicates,
        "negParaIndexCount": neg_para_count,
        "stats": stats,
        "qualityDistribution": {},
        "sourceKindDistribution": {},
        "fileSizeBytes": out_jsonl_gz.stat().st_size,
        "elapsedSec": round(time.time() - t0, 2),
    }
    for rec in candidates:
        q = rec["candidateQuality"]
        manifest["qualityDistribution"][q] = manifest["qualityDistribution"].get(q, 0) + 1
        sk = rec["sourceKind"]
        manifest["sourceKindDistribution"][sk] = manifest["sourceKindDistribution"].get(sk, 0) + 1

    manifest_path = out_dir / "merits-candidates-v2-manifest.json"
    manifest_path.write_text(json.dumps(manifest, ensure_ascii=False, indent=2), encoding="utf-8")
    print(
        f"\n[Stage 1 v2 COMPLETE] {len(candidates):,} unique candidates ({stats['rawRows']:,} raw rows, "
        f"{len(deduped_duplicates)} dupes) -> {out_jsonl_gz} ({out_jsonl_gz.stat().st_size / 1e6:.2f} MB) in {time.time()-t0:.1f}s",
        flush=True,
    )
    print(json.dumps(manifest, ensure_ascii=False, indent=2), flush=True)
    return manifest


def main() -> None:
    parser = argparse.ArgumentParser(description="Build Stage-1 MERIT-SPEC v2.0 Candidate JSONL for Colab GPU batch extraction.")
    parser.add_argument("--repo-root", default=".", help="Path to sarva-dharani-kosa repository root")
    parser.add_argument("--canon-dir", default="/home/antigravity/.cache/sarva-canon/canon", help="Path to downloaded CBETA canon directory")
    parser.add_argument("--out-dir", default="/home/antigravity/.cache/sarva-merits", help="Output directory")
    args = parser.parse_args()

    build_candidates(
        repo=pathlib.Path(args.repo_root).resolve(),
        canon_dir=pathlib.Path(args.canon_dir).resolve(),
        out_dir=pathlib.Path(args.out_dir).resolve(),
    )


if __name__ == "__main__":
    main()
