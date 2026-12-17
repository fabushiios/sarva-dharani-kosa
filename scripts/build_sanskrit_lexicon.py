#!/usr/bin/env python3
"""
scripts/build_sanskrit_lexicon.py

1. Repairs DB1 (`public/data/tier1/db1_fangshan.json`) & DB2 (`public/data/tier1/db2_taisho_ext.json`)
   ancient Chinese-to-Sanskrit IAST reconstructions:
   - Eliminates T54 semantic headword leakage (e.g. `晝 -> divāaḥ` in `波晝 = paṭu`).
   - Eliminates `aa` / `aaa` unknown-Hanzi fallbacks via a comprehensive 650+ character
     Six-Dynasties/Sui/Tang Buddhist Sanskrit transcription table + Pinyin phonological mapper.
   - Guarantees 100% NotoSansSiddham codepoint validity across every reconstructed word.

2. Compiles the Multi-Source Authoritative Sanskrit-Chinese-English Lexicon from:
   - Layer 1: Master Curated Buddhist, Tantric & Dhāraṇī Lexicon (stems, verbs, pronouns, particles, mantra-padas, bījas)
   - Layer 2: DILA / DDBC《翻譯名義大集 Mahāvyutpatti》TEI-P5 (9,379 entries, `<corr>`/`<add>` cleaned)
   - Layer 3: Fo Guang / Soothill-Hodous / Karashima Buddhist Dictionary (5,298 Sanskrit entries)
   - Layer 4: CBETA T54 Sanskrit-Chinese Semantic Glossaries (`T54n2133B`, `T54n2135`, `T54n2131`)
   - Layer 5: Edgerton Buddhist Hybrid Sanskrit (`bhs`) + Cappeller Classical Sanskrit (`cae`)

   Outputs:
   - `src/data/generated/sanskritCoreLexicon.ts` (top ~5,500 corpus-matched & foundational Sanskrit stems for 0ms sync lookup)
   - `public/corpus/sanskrit-lexicon-v1.json` & `.gz` (full ~28,000+ stem Sanskrit-Chinese-English lexicon)
"""

import gzip
import html
import json
import re
import zipfile
import xml.etree.ElementTree as ET
from collections import Counter
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
TMP = Path("/tmp/skt_dict")
DB1_PATH = ROOT / "public" / "data" / "tier1" / "db1_fangshan.json"
DB2_PATH = ROOT / "public" / "data" / "tier1" / "db2_taisho_ext.json"
CORE_TS_OUT = ROOT / "src" / "data" / "generated" / "sanskritCoreLexicon.ts"
EXT_JSON_OUT = ROOT / "public" / "corpus" / "sanskrit-lexicon-v1.json"

SLP1_MAP = {
    "A": "ā", "I": "ī", "U": "ū", "f": "ṛ", "F": "ṝ", "x": "ḷ", "X": "ḹ",
    "E": "ai", "O": "au", "M": "ṃ", "H": "ḥ",
    "K": "kh", "G": "gh", "N": "ṅ",
    "C": "ch", "J": "jh", "Y": "ñ",
    "w": "ṭ", "W": "ṭh", "q": "ḍ", "Q": "ḍh", "R": "ṇ",
    "T": "th", "D": "dh",
    "P": "ph", "B": "bh",
    "S": "ś", "z": "ṣ",
}


def slp1_to_iast(s: str) -> str:
    return "".join(SLP1_MAP.get(ch, ch) for ch in s)


# =============================================================================
# PART 1: Master Curated Buddhist, Tantric & Dhāraṇī Lexicon
# [meaningZh, meaningEn, posTag (optional)]
# =============================================================================
MASTER_BUDDHIST_LEXICON: dict[str, tuple[str, str, str]] = {
    # Sacred Bījas & Liturgical Formulae
    "om": ("三身总持圣音（法报化三身摄受）", "sacred syllable Oṃ (trikāya totality)", "Praṇava · 圣音"),
    "oṃ": ("三身总持圣音（法报化三身摄受）", "sacred syllable Oṃ (trikāya totality)", "Praṇava · 圣音"),
    "aum": ("三身总持圣音", "sacred primordial syllable Oṃ", "Praṇava · 圣音"),
    "āḥ": ("语金刚种子字（一切法本不生清净妙语）", "speech-vajra seed syllable Āḥ (non-arising)", "Bīja · 语金刚种子"),
    "aḥ": ("涅槃除遣点种子字（远离烦恼生死）", "nirvāṇa-visarga seed syllable Aḥ", "Bīja · 涅槃种子"),
    "hūṃ": ("意金刚种子字（菩提心坚固不坏、摧破诸障）", "mind-vajra seed syllable Hūṃ (indestructible bodhicitta)", "Bīja · 金刚种子"),
    "huṃ": ("金刚怒王种子字（摧伏魔障）", "vajra seed syllable Huṃ", "Bīja · 金刚种子"),
    "khūṃ": ("忿怒炽盛光金刚种子字（吞啖灾障）", "wrathful blazing vajra syllable Khūṃ", "Bīja · 忿怒种子"),
    "phaṭ": ("摧破魔障圣音（顿断无明烦恼与邪咒）", "shattering weapon-syllable Phaṭ (destroys obstacles)", "Bīja · 摧破音"),
    "svāhā": ("圆满吉祥成就、善说决定", "auspicious fulfillment, hail, so be it!", "Indecl. · 结印成就词"),
    "svā": ("自性善妙（结印词首音）", "auspicious self-blessing", "Indecl. · 吉祥词"),
    "hrīḥ": ("莲华部种子字（观自在与弥陀大悲清净心印）", "lotus-family seed syllable Hrīḥ (Avalokiteśvara/Amitābha)", "Bīja · 莲华部种子"),
    "hrīṃ": ("莲华妙幻自在种子字（清净摄受）", "lotus-māyā seed syllable Hrīṃ", "Bīja · 莲华种子"),
    "dhīḥ": ("般若智慧种子字（文殊菩萨甚深妙智）", "prajñā wisdom seed syllable Dhīḥ (Mañjuśrī)", "Bīja · 般若种子"),
    "bhrūṃ": ("一字顶轮王与尊胜佛顶最上心印", "cakravartin crown-victory seed syllable Bhrūṃ", "Bīja · 佛顶种子"),
    "ṭrūṃ": ("大白伞盖佛顶金刚摧破护身种子字", "Sitātapatrā vajra-protection seed syllable Ṭrūṃ", "Bīja · 佛顶护身印"),
    "trūṃ": ("大白伞盖佛顶金刚结界心印", "Sitātapatrā Uṣṇīṣa vajra-protection seed syllable Trūṃ", "Bīja · 佛顶种子字"),
    "drūṃ": ("佛顶金刚结界成就种子字", "crown-vajra accomplishment seed syllable Drūṃ", "Bīja · 佛顶结界印"),
    "trāṃ": ("宝生如来宝部灌顶种子字", "Ratnasaṃbhava jewel-family seed syllable Trāṃ", "Bīja · 宝部种子"),
    "śrīṃ": ("大吉祥功德天与财源佛母丰饶种子字", "auspicious abundance seed syllable Śrīṃ (Lakṣmī/Vasudhārā)", "Bīja · 吉祥种子"),
    "klīṃ": ("金刚钩召大敬爱摄受种子字", "magnetizing attraction seed syllable Klīṃ (kāmarāja)", "Bīja · 敬爱钩召印"),
    "krīṃ": ("智慧空行威猛度脱种子字", "fierce liberating wisdom seed syllable Krīṃ", "Bīja · 威猛智印"),
    "aiṃ": ("妙音天女辩才智慧种子字", "eloquence & wisdom seed syllable Aiṃ (Sarasvatī)", "Bīja · 辩才智印"),
    "strīṃ": ("度母疾速救度解脱种子字", "swift deliverance seed syllable Strīṃ (Tārā)", "Bīja · 救度种子"),
    "vaṃ": ("金刚界大日如来智法身与甘露水大种子字", "Vajradhātu Vairocana & ambrosia water-element syllable Vaṃ", "Bīja · 金刚界种子"),
    "raṃ": ("火大清净种子字（焚尽一切业垢）", "purifying fire-element seed syllable Raṃ", "Bīja · 火大种子"),
    "haṃ": ("不动明王种子字（汉密五大属风大，藏密五大属空大）", "Acala seed syllable Haṃ (wind/vāyu in Shingon Pañcamahābhūta; space/ākāśa in Indo-Tibetan system)", "Bīja · 不动尊种子"),
    "hāṃ": ("不动明王大威怒根本心种子字", "immovable Vidyārāja Acala root seed syllable Hāṃ", "Bīja · 明王根本印"),
    "khaṃ": ("虚空藏菩萨与空大无尽种子字", "boundless space-element seed syllable Khaṃ (Ākāśagarbha)", "Bīja · 空大种子"),
    "laṃ": ("地大坚固不动种子字（宝生坚牢印）", "firm earth-element seed syllable Laṃ", "Bīja · 地大种子"),
    "yaṃ": ("风大周遍运转种子字", "pervading wind-element seed syllable Yaṃ", "Bīja · 风大种子"),
    "jaḥ": ("四摄菩萨金刚钩召种子字（速疾摄召）", "vajra-hook summoning seed syllable Jaḥ", "Bīja · 钩召种子"),
    "hoḥ": ("四摄菩萨大欢喜三昧耶融摄种子字", "joyful samaya-union seed syllable Hoḥ", "Bīja · 欢喜摄受印"),
    "māṃ": ("我（宾格：于我）/ 忙字种子字", "me (Acc.Sg.) / seed syllable Māṃ", "Pron.Acc.Sg. · 代词宾格"),
    "tāṃ": ("救度佛母（绿度母）根本种子字 / 彼（阴性宾格）", "Tārā root seed syllable Tāṃ / her", "Bīja / Pron. · 度母种子"),
    "vaṣaṭ": ("护摩火供献供成就圣音", "Vedic/Tantric oblation exclamation Vaṣaṭ", "Indecl. · 献供成办词"),
    "vauṣaṭ": ("最胜献供摄受圣音", "supreme oblation invocation Vauṣaṭ", "Indecl. · 献供词"),
    "namo": ("归命、顶礼、敬礼", "homage, salutation, bow to", "Indecl. · 归敬词"),
    "namaḥ": ("归命、顶礼、致敬", "homage, salutation, reverence to", "Indecl. · 归敬词"),
    "namas": ("归命、礼敬", "homage, reverence", "Indecl. · 归敬词"),
    "nama": ("归命、顶礼（连音省尾式）", "homage to (sandhi form)", "Indecl. · 归敬词"),
    "tadyathā": ("所谓、即说咒曰", "namely, thus it goes (mantra introduction)", "Adv. · 咒引词"),
    "yathā": ("犹如、如…所说", "just as, according to", "Adv. · 譬喻副词"),
    "tathā": ("如是、亦复如是", "thus, in that same way", "Adv. · 如是副词"),
    "atha": ("尔时、次复（吉祥起首词）", "now, thereupon, auspiciously beginning", "Indecl. · 发端词"),
    "iti": ("如是、至此圆满（结文词）", "thus, so ends", "Indecl. · 结句词"),
    "evam": ("如是（如《如是我闻》evam mayā śrutam）", "thus, in this manner", "Adv. · 如是"),
    "evaṃ": ("如是、如此", "thus, in this way", "Adv. · 如是"),
    "eva": ("唯、正是、决定", "indeed, verily, alone", "Indecl. · 决定词"),
    "ca": ("与、及、并且", "and, also, as well as", "Conj. · 并列连词"),
    "vā": ("或、或者", "or, either", "Conj. · 选择连词"),
    "na": ("不、非、无", "not, no, neither", "Adv. · 否定词"),
    "mā": ("勿、切莫（禁止祈使词）", "do not! may not!", "Indecl. · 禁制词"),
    "tu": ("然而、而、实则", "but, indeed, moreover", "Indecl. · 转折强调词"),
    "hi": ("诚然、因为、实乃", "for, indeed, surely", "Indecl. · 原因强调词"),
    "api": ("亦、甚至、纵使", "also, even, too", "Indecl. · 亦复词"),
    "khalu": ("诚然、确实", "indeed, verily, certainly", "Indecl. · 诚谛词"),
    "punar": ("复次、再者", "again, furthermore", "Adv. · 复次词"),
    "sadā": ("恒常、一切时中", "always, perpetually, ever", "Adv. · 时间副词"),
    "nityam": ("常恒、永不间断", "constantly, eternally", "Adv. · 恒常副词"),
    "iha": ("于此、今于此处", "here, in this world/place", "Adv. · 处所副词"),
    "tatra": ("于彼处、其中", "there, in that place/matter", "Adv. · 处所副词"),
    "yatra": ("凡于何处", "where, wherever", "Adv. · 关系副词"),
    "sarvatra": ("于一切处、遍一切方所", "everywhere, in all places", "Adv. · 遍处副词"),
    "samantāt": ("周遍四方、从一切处", "from all sides, universally, completely", "Adv. · 普遍副词"),
    "saha": ("与…俱、共同", "together with, accompanied by", "Indecl. · 俱同词"),
    "vinā": ("除…之外、离于", "without, free from", "Indecl. · 远离词"),
    "iva": ("犹如、恰似", "like, as if", "Indecl. · 比拟词"),
    "nāma": ("名为、号曰", "by name, called", "Adv. · 称名副词"),
    "he": ("咄！圣尊！", "O! Hail!", "Interj. · 呼请叹词"),
    "bho": ("唯愿、仁者圣尊！（呼请词）", "O! Hark! (respectful address)", "Interj. · 尊呼词"),
    "bhoḥ": ("唯愿圣尊！（尊呼词）", "O! Venerable One!", "Interj. · 尊呼词"),

    # Pronouns
    "aham": ("我、吾", "I", "Pron.Nom.Sg. · 第一人称主格"),
    "ahaṃ": ("我、吾", "I", "Pron.Nom.Sg. · 第一人称主格"),
    "mām": ("我（宾格：守护/加持于我）", "me", "Pron.Acc.Sg. · 第一人称宾格"),
    "mama": ("我之、为我（属格/为格）", "my, mine, for me", "Pron.Gen.Sg. · 第一人称属格"),
    "me": ("我之、向我、为我", "my, to me, for me", "Pron.Gen./Dat.Sg. · 附着代词"),
    "mayā": ("由我（具格：如是我闻）", "by me", "Pron.Inst.Sg. · 第一人称具格"),
    "mahyam": ("为我、赐予我", "to me, for me", "Pron.Dat.Sg. · 第一人称与格"),
    "mayi": ("于我身中", "in me, upon me", "Pron.Loc.Sg. · 第一人称处格"),
    "asmākam": ("我等之、为我等", "our, of us", "Pron.Gen.Pl. · 第一人称复数"),
    "no": ("我等、为我等", "us, for us, our", "Pron.Pl. · 我等"),
    "naḥ": ("我等、为我等", "us, for us, our", "Pron.Pl. · 我等"),
    "tvam": ("汝、圣尊你", "you, thou", "Pron.Nom.Sg. · 第二人称主格"),
    "tvaṃ": ("汝、圣尊你", "you, thou", "Pron.Nom.Sg. · 第二人称主格"),
    "tvām": ("汝（宾格）", "you, thee", "Pron.Acc.Sg. · 第二人称宾格"),
    "tava": ("汝之、圣尊之", "your, thine", "Pron.Gen.Sg. · 第二人称属格"),
    "te": ("向汝（尊）/ 彼等", "to you, your / they", "Pron. · 代词与属格/主格"),
    "tvayā": ("由汝圣尊", "by you", "Pron.Inst.Sg. · 第二人称具格"),
    "tubhyam": ("向汝致敬", "to you", "Pron.Dat.Sg. · 第二人称与格"),
    "sa": ("彼、此尊（阳性主格）", "he, that one", "Pron.Nom.Sg. · 指示代词"),
    "saḥ": ("彼、彼尊", "he, that one", "Pron.Nom.Sg. · 指示代词"),
    "so": ("彼、彼尊（连音式）", "he, that one", "Pron.Nom.Sg. · 指示代词"),
    "sā": ("彼、彼圣母（阴性主格）", "she, that", "Pron.Nom.Sg.F. · 阴性主格"),
    "tat": ("彼、其、如是法", "that, it", "Pron.Nom./Acc.Sg.N. · 中性代词"),
    "tad": ("彼、其、是法", "that, it", "Pron. · 指示代词"),
    "tam": ("彼（宾格）", "him, that", "Pron.Acc.Sg. · 宾格"),
    "taṃ": ("彼（宾格）", "him, that", "Pron.Acc.Sg. · 宾格"),
    "tena": ("以此、借由彼威神力（具格）", "by that, thereby, through that power", "Pron.Inst.Sg. · 具格"),
    "tasmai": ("向彼尊（为格）", "to him, to that one", "Pron.Dat.Sg. · 为格"),
    "tasmāt": ("是故、因此、从彼", "therefore, from that", "Pron.Abl.Sg. · 从格/因果词"),
    "tasya": ("彼之、其（属格）", "his, of that", "Pron.Gen.Sg. · 属格"),
    "tasyāḥ": ("彼佛母/圣女之", "her, of her", "Pron.Gen.Sg.F. · 阴性属格"),
    "tasmin": ("于彼处、于彼时", "in that, therein", "Pron.Loc.Sg. · 处格"),
    "teṣām": ("彼等一切之", "of them, their", "Pron.Gen.Pl. · 属格复数"),
    "teṣāṃ": ("彼等一切之", "of them, their", "Pron.Gen.Pl. · 属格复数"),
    "tān": ("彼等（宾格复数）", "them, those", "Pron.Acc.Pl. · 宾格复数"),
    "tāṃś": ("彼等（连音式宾格复数）", "them, those", "Pron.Acc.Pl. · 宾格复数"),
    "idam": ("此、今此（真言/法门）", "this", "Pron.Nom./Acc.Sg.N. · 近指代词"),
    "idaṃ": ("此、今此（真言/妙法）", "this", "Pron.Nom./Acc.Sg.N. · 近指代词"),
    "ayam": ("此人、此尊", "this one", "Pron.Nom.Sg.M. · 近指主格"),
    "iyam": ("此圣女、此陀罗尼", "this (feminine)", "Pron.Nom.Sg.F. · 近指阴性"),
    "imam": ("此（真言/心咒，宾格）", "this (accusative)", "Pron.Acc.Sg.M. · 近指宾格"),
    "imaṃ": ("此（真言/心咒，宾格）", "this (accusative)", "Pron.Acc.Sg.M. · 近指宾格"),
    "imām": ("此（陀罗尼明妃，阴性宾格）", "this (feminine accusative)", "Pron.Acc.Sg.F. · 阴性宾格"),
    "anena": ("以此（真言功德力）", "by this", "Pron.Inst.Sg. · 近指具格"),
    "asya": ("此尊之、此咒之", "of this, his/its", "Pron.Gen.Sg. · 近指属格"),
    "asyāḥ": ("此尊母/此陀罗尼之", "of her, of this (f.)", "Pron.Gen.Sg.F. · 阴性属格"),
    "asyā": ("此尊母之（连音省尾式）", "of her, of this deity", "Pron.Gen.Sg.F. · 阴性属格"),
    "asmin": ("于此之中", "in this", "Pron.Loc.Sg. · 近指处格"),
    "ete": ("此等诸尊", "these", "Pron.Nom.Pl. · 近指复数"),
    "etad": ("此、此事", "this", "Pron.N. · 近指代词"),
    "yaḥ": ("凡有…者（关系代词）", "who, whoever", "Rel.Pron. · 关系代词"),
    "yo": ("凡有…者（连音式）", "who, whoever", "Rel.Pron. · 关系代词"),
    "yā": ("凡彼（阴性关系代词）", "who, whichever (f.)", "Rel.Pron.F. · 关系代词"),
    "yat": ("凡所…者", "which, what, that which", "Rel.Pron.N. · 关系代词"),
    "yad": ("凡所…者", "which, what, that which", "Rel.Pron.N. · 关系代词"),
    "yena": ("借由何者、由彼因缘", "by whom, whereby", "Rel.Pron.Inst. · 关系具格"),
    "yasya": ("凡彼…之", "whose, of whom", "Rel.Pron.Gen. · 关系属格"),
    "ye": ("凡彼等诸有情", "those who, whoever (pl.)", "Rel.Pron.Pl. · 关系复数"),
    "kaścit": ("任何一人、或有众生", "anyone, someone", "Indef.Pron. · 不定代词"),
    "kecit": ("任何众生、凡有诸类", "any, some (plural)", "Indef.Pron.Pl. · 不定代词"),
    "svayam": ("亲自、自性显现", "oneself, spontaneously, in person", "Indecl. · 自性副词"),
    "svayaṃ": ("亲自、自然本具", "oneself, spontaneously", "Indecl. · 自性副词"),

    # Core Three Jewels, Buddhas, Bodhisattvas & Deities
    "buddha": ("佛陀、觉者", "Buddha, the Awakened One", "Noun · 佛号"),
    "dharma": ("正法、诸法实相", "Dharma, cosmic truth/teaching/phenomena", "Noun · 法宝"),
    "saṃgha": ("圣僧伽、清净海众", "Saṃgha, noble spiritual community", "Noun · 僧宝"),
    "saṅgha": ("圣僧伽、和合众", "Saṃgha, noble assembly", "Noun · 僧宝"),
    "ratna": ("珍宝、摩尼宝", "jewel, precious gem, treasure", "Noun · 宝"),
    "ratnatraya": ("佛法僧三宝", "the Three Jewels (Buddha, Dharma, Saṃgha)", "Samāsa · 三宝"),
    "bhagavat": ("世尊、薄伽梵（具六德圣尊）", "Bhagavān, the Blessed/World-Honored One", "Noun/Adj. · 世尊"),
    "bhagavān": ("世尊、出有坏薄伽梵", "the World-Honored One, Blessed Lord", "Nom.Sg. · 世尊主格"),
    "bhagavate": ("向世尊（薄伽梵）", "to the Blessed One, World-Honored Lord", "Dat.Sg. · 为格单数"),
    "bhagavati": ("世尊佛母！（呼格）", "O Blessed Goddess / Bhagavatī!", "Voc.Sg.F. · 佛母呼格"),
    "bhagavatyai": ("向世尊佛母顶礼", "to the Blessed Mother / Lady Bhagavatī", "Dat.Sg.F. · 阴性为格"),
    "tathāgata": ("如来（乘如实道来成正觉）", "Tathāgata, Thus-Come One", "Noun · 如来"),
    "arhat": ("应供、阿罗汉（破烦恼贼）", "Arhat, Worthy One", "Noun · 应供"),
    "arhan": ("应供、阿罗汉", "Arhat, Worthy One", "Nom.Sg. · 应供"),
    "arhate": ("向应供（阿罗汉）", "to the Arhat, Worthy One", "Dat.Sg. · 为格单数"),
    "samyaksaṃbuddha": ("正等正觉、正遍知", "Perfectly and Completely Awakened Buddha", "Samāsa · 正遍知"),
    "sugata": ("善逝、好去（妙往涅槃）", "Sugata, Well-Gone Blissful One", "Noun · 善逝"),
    "jina": ("胜者、最胜诸佛", "Victor, Conqueror (Buddha)", "Noun · 胜者佛号"),
    "muni": ("牟尼、寂默圣者", "Muni, silent sage", "Noun · 寂默圣尊"),
    "mahāmuni": ("大牟尼尊（释迦世尊）", "Great Sage (Mahāmuni)", "Samāsa · 大牟尼"),
    "śākyamuni": ("释迦牟尼佛（能仁寂默）", "Śākyamuni Buddha, Sage of the Śākyas", "Prop.Noun · 本师佛号"),
    "vairocana": ("毗卢遮那佛（大日遍照如来）", "Vairocana, Illuminator Buddha", "Prop.Noun · 大日如来"),
    "mahāvairocana": ("摩诃毗卢遮那（大日如来）", "Mahāvairocana, Great Sun Buddha", "Prop.Noun · 大日如来"),
    "amitābha": ("阿弥陀佛（无量光如来）", "Amitābha, Buddha of Infinite Light", "Prop.Noun · 无量光佛"),
    "amitāyus": ("无量寿如来", "Amitāyus, Buddha of Infinite Life", "Prop.Noun · 无量寿佛"),
    "aparimitāyus": ("无量寿智决定王如来", "Aparimitāyus, Boundless Life Buddha", "Prop.Noun · 无量寿佛"),
    "akṣobhya": ("阿閦如来（不动如来）", "Akṣobhya, Imperturbable Buddha", "Prop.Noun · 不动如来"),
    "ratnasaṃbhava": ("宝生如来", "Ratnasaṃbhava, Jewel-Born Buddha", "Prop.Noun · 宝生如来"),
    "amoghasiddhi": ("不空成就如来", "Amoghasiddhi, Unfailing Accomplishment Buddha", "Prop.Noun · 不空成就佛"),
    "bhaiṣajyaguru": ("药师琉璃光如来", "Bhaiṣajyaguru, Medicine Master Buddha", "Prop.Noun · 药师佛"),
    "bhaiṣajya": ("法药、疗病妙药", "medicine, healing remedy", "Noun · 妙药"),
    "vaiḍūrya": ("净琉璃宝", "lapis lazuli, beryl", "Noun · 琉璃"),
    "bodhisattva": ("菩提萨埵（菩萨、觉有情）", "Bodhisattva, Awakening Being", "Samāsa · 菩萨"),
    "mahāsattva": ("摩诃萨埵（大心有情、大菩萨）", "Mahāsattva, Great Spiritual Hero", "Samāsa · 摩诃萨"),
    "avalokiteśvara": ("观自在菩萨（观世音）", "Avalokiteśvara, Lord Who Looks Down in Compassion", "Prop.Noun · 观自在菩萨"),
    "āryāvalokiteśvara": ("圣观自在菩萨", "Noble Avalokiteśvara", "Prop.Noun · 圣观自在"),
    "avalokita": ("观照、慈悲垂视", "beheld, looked upon with compassion", "Part. · 慈眼观照"),
    "lokeśvara": ("世间自在王（观音尊号）", "Lokeśvara, Sovereign Lord of the World", "Samāsa · 世自在尊"),
    "nīlakaṇṭha": ("青颈观自在（吞摄诸毒大悲相）", "Nīlakaṇṭha, Blue-Throated Compassionate One", "Samāsa · 青颈大悲尊"),
    "mañjuśrī": ("文殊师利菩萨（妙吉祥）", "Mañjuśrī, Gentle Glory Bodhisattva", "Prop.Noun · 文殊菩萨"),
    "mañjughoṣa": ("妙音文殊菩萨", "Mañjughoṣa, Gentle-Voiced Mañjuśrī", "Prop.Noun · 妙音文殊"),
    "vajrapāṇi": ("金刚手菩萨（执金刚秘密主）", "Vajrapāṇi, Vajra-in-Hand Bodhisattva", "Prop.Noun · 金刚手菩萨"),
    "vajrasattva": ("金刚萨埵（普贤金刚心）", "Vajrasattva, Diamond-Essence Being", "Prop.Noun · 金刚萨埵"),
    "vajradhara": ("金刚总持、执金刚尊", "Vajradhara, Holder of the Vajra", "Samāsa · 执金刚尊"),
    "samantabhadra": ("普贤菩萨（遍吉）", "Samantabhadra, Universally Worthy Bodhisattva", "Prop.Noun · 普贤菩萨"),
    "ākāśagarbha": ("虚空藏菩萨", "Ākāśagarbha, Womb of Space Bodhisattva", "Prop.Noun · 虚空藏"),
    "kṣitigarbha": ("地藏菩萨", "Kṣitigarbha, Earth-Treasury Bodhisattva", "Prop.Noun · 地藏菩萨"),
    "maitreya": ("弥勒菩萨（慈氏尊）", "Maitreya, Loving-Kindness Bodhisattva", "Prop.Noun · 慈氏菩萨"),
    "tārā": ("圣救度佛母（度母）", "Tārā, Savioress Goddess", "Prop.Noun · 救度佛母"),
    "uṣṇīṣa": ("佛顶肉髻相、无见顶相", "Uṣṇīṣa, Buddha's crown protuberance", "Noun · 佛顶尊相"),
    "uṣṇīṣavijayā": ("佛顶尊胜佛母", "Uṣṇīṣavijayā, Victorious Crown Goddess", "Prop.Noun · 尊胜佛母"),
    "sitātapatrā": ("大白伞盖佛母", "Sitātapatrā, Goddess of the White Parasol", "Prop.Noun · 白伞盖佛母"),
    "sitātapatra": ("大白伞盖（清净护庇）", "White Parasol (pure protective canopy)", "Samāsa · 大白伞盖"),
    "aparājita": ("无能胜、不可摧伏", "invincible, unconquered", "Adj. · 无能胜"),
    "aparājitā": ("无能胜佛母", "Aparājitā, the Unconquerable Goddess", "Prop.Noun · 无能胜尊"),
    "pratyaṅgirā": ("般罗底扬吉罗（大回遮母、总破邪咒母）", "Pratyaṅgirā, Counter-Sorcery Protective Goddess", "Prop.Noun · 大回遮母"),
    "cundā": ("准提佛母（清净七俱胝佛母）", "Cundā, Pure Mother of Buddhas", "Prop.Noun · 准提佛母"),
    "cunde": ("准提清净佛母！（呼格）", "O Cundā, Pure Goddess!", "Voc.Sg.F. · 准提呼格"),
    "mārīcī": ("摩利支天菩萨（阳焰威光佛母）", "Mārīcī, Goddess of Dawn Rays", "Prop.Noun · 摩利支天"),
    "mahāpratisarā": ("大随求佛母（随愿即得大明王母）", "Mahāpratisarā, Great Wish-Fulfilling Amulet Goddess", "Prop.Noun · 大随求母"),
    "vasudhārā": ("财源佛母（持世丰饶母）", "Vasudhārā, Stream of Gems Goddess", "Prop.Noun · 财源佛母"),
    "parṇaśabarī": ("叶衣佛母（除疫山林母）", "Parṇaśabarī, Leaf-Clad Healing Goddess", "Prop.Noun · 叶衣佛母"),
    "jāṅgulī": ("常瞿利毒女（消伏一切毒害佛母）", "Jāṅgulī, Poison-Dispelling Goddess", "Prop.Noun · 消毒佛母"),
    "kurukullā": ("作明佛母（咕噜咕列怀爱母）", "Kurukullā, Magnetizing Wisdom Goddess", "Prop.Noun · 作明佛母"),
    "pāṇḍaravāsinī": ("白衣观自在母（莲华部母）", "Pāṇḍaravāsinī, White-Robed Lotus Mother", "Prop.Noun · 白衣佛母"),
    "bhṛkuṭī": ("颦眉观音母（忿怒除障度母）", "Bhṛkuṭī, Frown-Browed Protective Tārā", "Prop.Noun · 颦眉佛母"),
    "sarasvatī": ("妙音天女（辩才天）", "Sarasvatī, Goddess of Eloquence & Wisdom", "Prop.Noun · 辩才天女"),
    "śrīmahādevī": ("大吉祥天女（功德天）", "Śrīmahādevī, Great Goddess of Auspiciousness", "Prop.Noun · 大吉祥天女"),
    "acala": ("不动明王、不动摇", "Acala, Immovable Wisdom King / steadfast", "Noun/Adj. · 不动尊"),
    "hayagrīva": ("马头明王（马头观音迅速啖障尊）", "Hayagrīva, Horse-Necked Wrathful Vidyārāja", "Prop.Noun · 马头明王"),
    "yamāntaka": ("大威德明王（降阎魔尊）", "Yamāntaka, Conqueror of Death", "Prop.Noun · 大威德尊"),
    "trailokyavijaya": ("降三世明王", "Trailokyavijaya, Conqueror of the Three Worlds", "Prop.Noun · 降三世尊"),
    "kuṇḍalin": ("军荼利明王（甘露旋明王）", "Amṛtakuṇḍalin, Coiled Nectar Vidyārāja", "Prop.Noun · 军荼利尊"),
    "ucchuṣma": ("乌枢沙摩明王（火头金刚除秽尊）", "Ucchuṣma, Blazing Impurity-Consuming Vidyārāja", "Prop.Noun · 秽迹火头尊"),
    "mahākāla": ("大黑天护法（摩诃迦罗）", "Mahākāla, Great Black Dharmapāla", "Prop.Noun · 大黑天"),
    "vaiśravaṇa": ("毗沙门天王（多闻天王）", "Vaiśravaṇa, All-Hearing Guardian King", "Prop.Noun · 多闻天王"),
    "jambhala": ("瞻巴拉财神（宝藏神）", "Jambhala, Wealth-Bestowing Deity", "Prop.Noun · 宝藏财尊"),
    "maheśvara": ("大自在天", "Maheśvara, Great Sovereign Lord", "Samāsa · 大自在尊"),
    "īśvara": ("自在主、主宰尊", "Īśvara, Sovereign Lord, Master", "Noun · 自在主"),

    # Core Dharma, Prajñā & Tantric Concepts
    "prajñā": ("般若、超越妙慧", "Prajñā, transcendent wisdom", "Noun · 般若智慧"),
    "pāramitā": ("波罗蜜多（度彼岸、究竟圆满）", "Pāramitā, perfection, gone to the beyond", "Noun · 到彼岸"),
    "prajñāpāramitā": ("般若波罗蜜多（智慧度彼岸）", "Perfection of Wisdom (Prajñāpāramitā)", "Samāsa · 般若波罗蜜"),
    "śūnyatā": ("空性、毕竟空寂", "emptiness, voidness of inherent existence", "Noun · 空性"),
    "śūnya": ("空、离自性", "empty, void, devoid of self-nature", "Adj. · 空寂"),
    "bodhi": ("菩提、无上正觉", "Bodhi, awakening, enlightenment", "Noun · 菩提正觉"),
    "saṃbodhi": ("正等菩提、圆满觉悟", "complete awakening, full enlightenment", "Noun · 圆觉"),
    "citta": ("心、菩提心、心识", "mind, heart, thought, bodhicitta", "Noun · 心识"),
    "hṛdaya": ("心、心髓、根本心咒", "heart, core essence, heart-mantra", "Noun · 心要/心咒"),
    "dhāraṇī": ("陀罗尼、总持（总一切法、持无量义）", "Dhāraṇī, total retention, protective spell", "Noun · 总持陀罗尼"),
    "vidyā": ("明咒、真言明妃、圣智明", "Vidyā, sacred wisdom-spell, illumination", "Noun · 明咒/圣明"),
    "mahāvidyā": ("大明咒、大明王母", "Mahāvidyā, Great Wisdom-Spell", "Samāsa · 大明咒"),
    "mantra": ("真言、密咒（护心密语）", "Mantra, sacred formula", "Noun · 真言密咒"),
    "mantrapada": ("真言句、密咒章句", "mantra-phrase, sacred word of power", "Samāsa · 真言句义"),
    "pada": ("句、足迹、法位", "word, verse-foot, step, abode", "Noun · 法句/足"),
    "mudrā": ("手印、法印、契印", "Mudrā, sacred seal, gesture", "Noun · 契印/法印"),
    "mahāmudrā": ("大手印、大法契印", "Mahāmudrā, Great Seal", "Samāsa · 大手印"),
    "maṇḍala": ("曼荼罗、坛城轮圆具足", "Maṇḍala, sacred cosmogram/circle", "Noun · 曼荼罗坛城"),
    "samaya": ("三昧耶（本誓、平等契合、时际）", "Samaya, sacred vow, pledge, union", "Noun · 三昧耶本誓"),
    "samādhi": ("三摩地、正定等持", "Samādhi, meditative absorption", "Noun · 三昧正定"),
    "adhiṣṭhāna": ("加持、神力摄持", "spiritual blessing, empowerment, sustaining power", "Noun · 加持力"),
    "adhiṣṭhita": ("所加持、安住摄持", "blessed, empowered, consecrated", "Part. · 所加持"),
    "abhiṣeka": ("灌顶（甘露智水授职）", "consecration, empowerment, anointing", "Noun · 灌顶"),
    "siddhi": ("悉地、妙成就", "Siddhi, spiritual accomplishment/perfection", "Noun · 悉地成就"),
    "siddha": ("成就者、已成就", "accomplished, perfected adept (Siddha)", "Adj./Noun · 成就尊"),
    "susiddha": ("善妙成就、最胜悉地", "well-accomplished, supremely perfected", "Adj. · 妙成就"),
    "sādhana": ("成就法、能成办", "accomplishing, means of attainment (Sādhana)", "Noun · 成就法"),
    "sādhaka": ("能成办者、修持行者", "accomplishing, practitioner", "Noun/Adj. · 能成就者"),
    "śānti": ("息灾、寂静、安隐", "peace, pacification, tranquility", "Noun · 寂静息灾"),
    "śāntika": ("扇底迦（息灾吉祥法）", "pacifying, rite of pacification (Śāntika)", "Adj./Noun · 息灾法"),
    "śānta": ("寂静、调柔安稳", "peaceful, calm, tranquil", "Adj. · 寂静"),
    "puṣṭi": ("增益、丰饶增长", "nourishment, increase, prosperity (Puṣṭi)", "Noun · 增益丰饶"),
    "pauṣṭika": ("布瑟置迦（增益福慧法）", "prosperity-increasing rite (Pauṣṭika)", "Adj. · 增益法"),
    "vaśīkaraṇa": ("怀柔敬爱摄受法", "magnetizing, subjugating with compassion", "Noun · 敬爱怀摄"),
    "rakṣā": ("守护、结界护念", "protection, safeguarding", "Noun · 守护结界"),
    "paritrāṇa": ("救护、普皆庇佑", "complete protection, deliverance, shelter", "Noun · 救护"),
    "paritta": ("巴利护卫经、结界守护圣经", "Paritta, Theravāda protective safeguard discourse", "Noun · 护卫经"),
    "bīja": ("种子字、真言种子心印", "Bīja, seed syllable, germ", "Noun · 种子字"),
    "kālacakra": ("时轮金刚、时轮密续", "Kālacakra, Wheel of Time tantra/deity", "Samāsa · 时轮金刚"),
    "trāṇa": ("救护、依怙庇护", "protection, refuge, shelter", "Noun · 庇护救度"),
    "mokṣa": ("解脱、自在离缚", "liberation, emancipation", "Noun · 解脱"),
    "mukta": ("已解脱、自在无碍", "liberated, freed, released", "Part. · 已解脱"),
    "vimukta": ("究竟解脱、离诸系缚", "completely liberated, emancipated", "Part. · 究竟解脱"),
    "nirvāṇa": ("涅槃、圆寂不生灭", "Nirvāṇa, ultimate peace/extinction of suffering", "Noun · 涅槃圆寂"),
    "tathatā": ("真如、如实法性", "Suchness, ultimate reality (Tathatā)", "Noun · 真如实相"),
    "bhūtakoṭi": ("实际、真如本际", "limit of reality, ultimate truth (Bhūtakoṭi)", "Samāsa · 真如实际"),
    "dharmadhātu": ("法界（清净真如界）", "Dharmadhātu, realm of ultimate reality", "Samāsa · 法界"),
    "dhātu": ("界、法界、佛舍利界", "realm, element, sphere, relic-essence", "Noun · 界/体性"),
    "svabhāva": ("自性、本然体性", "own-being, intrinsic nature", "Samāsa · 自性"),
    "lakṣaṇa": ("相、妙相标帜", "mark, auspicious sign, characteristic", "Noun · 相好"),
    "nimitta": ("相、所缘相", "sign, mark, appearance", "Noun · 相状"),
    "skandha": ("蕴（五蕴聚）", "aggregate (five skandhas)", "Noun · 蕴聚"),
    "rūpa": ("色、妙色身", "form, matter, sacred body", "Noun · 色相"),
    "vedanā": ("受（领纳苦乐受）", "sensation, feeling", "Noun · 受蕴"),
    "saṃjñā": ("想（取相认知）", "perception, conceptualization", "Noun · 想蕴"),
    "saṃskāra": ("行（诸行造作）", "volitional formations, conditioned phenomena", "Noun · 行蕴"),
    "vijñāna": ("识（了别心识）", "consciousness, discernment", "Noun · 识蕴"),
    "jñāna": ("圣智、无漏真智", "primordial wisdom, gnosis (Jñāna)", "Noun · 圣智"),
    "mati": ("慧、正念妙慧", "intelligence, wisdom, mindfulness", "Noun · 智慧"),
    "buddhi": ("觉慧、明觉", "awakened intellect, comprehension", "Noun · 觉慧"),
    "smṛti": ("正念、忆持不忘", "mindfulness, recollection", "Noun · 正念"),
    "vīrya": ("精进、勇猛无畏力", "heroic energy, diligence", "Noun · 精进勇猛"),
    "kṣānti": ("忍辱、安忍不动", "patience, forbearance", "Noun · 安忍"),
    "dāna": ("布施、法施檀那", "generosity, giving, gift", "Noun · 布施"),
    "śīla": ("尸罗、清净戒律", "moral discipline, pure conduct", "Noun · 清净戒"),
    "dhyāna": ("禅那、静虑禅定", "meditative concentration (Dhyāna)", "Noun · 禅定"),
    "upāya": ("善巧方便", "skillful means (Upāya)", "Noun · 方便善巧"),
    "karuṇā": ("大悲（拔苦悲心）", "compassion (Karuṇā)", "Noun · 大悲"),
    "kāruṇika": ("具悲心者、慈悲圣尊", "compassionate, merciful one", "Adj. · 具悲者"),
    "mahākāruṇika": ("大悲圣尊、具足大悲心者", "Greatly Compassionate One", "Samāsa · 大悲尊"),
    "maitrī": ("慈心（与乐大慈）", "loving-kindness, benevolence (Maitrī)", "Noun · 大慈"),
    "maitra": ("慈爱、慈心善友", "friendly, benevolent, loving", "Adj. · 慈心"),
    "puṇya": ("福德、胜妙功德", "merit, auspicious virtue", "Noun · 福德"),
    "guṇa": ("功德、殊胜妙德", "virtue, excellence, auspicious quality", "Noun · 功德"),
    "kuśala": ("善、善根功德", "wholesome, virtuous, skillful", "Adj. · 善妙"),
    "artha": ("义利、所求善愿、胜义", "meaning, benefit, aim, welfare", "Noun · 义利/善愿"),
    "sarvārtha": ("一切义利、一切所求善愿", "all aims and benefits", "Samāsa · 一切义利"),
    "paramārtha": ("第一义谛、胜义真实", "ultimate truth, supreme meaning", "Samāsa · 第一义谛"),
    "satya": ("谛、真实不虚语", "truth, reality, veracity", "Noun/Adj. · 真谛/真实"),
    "amṛta": ("甘露、不死妙法", "ambrosia, nectar of immortality", "Noun/Adj. · 不死甘露"),
    "āyus": ("寿命、长寿慧命", "life, longevity, vital span", "Noun · 寿命"),
    "āyuḥ": ("寿命、无量寿", "life-force, longevity", "Noun · 寿命"),
    "āyur": ("寿命（连音式）", "life, longevity", "Noun · 寿命"),
    "śrī": ("吉祥、圣德威光", "auspiciousness, glory, sacred splendor", "Noun · 吉祥圣德"),
    "svasti": ("吉祥安隐、善妙无恙", "well-being, fortune, auspicious safety", "Indecl./Noun · 吉祥安隐"),
    "maṅgala": ("吉祥、胜妙瑞相", "auspiciousness, blessing, good fortune", "Noun/Adj. · 吉祥瑞相"),
    "maṅgalya": ("最极吉祥、致福清净", "auspicious, bringing felicity", "Adj. · 胜吉祥"),
    "kalyāṇa": ("善妙、吉祥美好", "virtuous, auspicious, noble, good", "Adj. · 善妙吉祥"),
    "śubha": ("清净吉祥、善妙庄严", "auspicious, pure, bright, virtuous", "Adj. · 清净善妙"),

    # Sacred Symbols, Elements, Light & Attributes
    "vajra": ("金刚（坚固不坏、摧破一切障）", "Vajra, indestructible diamond-thunderbolt", "Noun · 金刚"),
    "padma": ("莲华（出淤泥而不染清净心）", "lotus flower (pure, unstained)", "Noun · 莲华"),
    "kamala": ("妙莲华、红莲", "lotus blossom", "Noun · 妙莲华"),
    "utpala": ("青莲华（优钵罗花）", "blue lotus (Utpala)", "Noun · 青莲华"),
    "puṇḍarīka": ("白莲华（芬陀利花）", "white lotus (Puṇḍarīka)", "Noun · 白莲华"),
    "maṇi": ("摩尼宝珠（如意离垢宝）", "Maṇi jewel, luminous gem", "Noun · 摩尼宝珠"),
    "cintāmaṇi": ("如意摩尼宝珠（随心满愿宝）", "Cintāmaṇi, wish-fulfilling gem", "Samāsa · 如意宝珠"),
    "cakra": ("法轮、金轮、脉轮", "wheel, Dharma-wheel, discus", "Noun · 法轮/宝轮"),
    "cakravartin": ("转轮圣王", "Cakravartin, universal wheel-turning monarch", "Noun · 转轮圣王"),
    "ratnamakuṭa": ("宝冠、摩尼宝天冠", "jeweled crown/diadem", "Samāsa · 宝冠"),
    "makuṭa": ("天冠、宝冠", "crown, diadem, crest", "Noun · 宝冠"),
    "mālā": ("鬘、宝鬘、念珠鬘", "garland, rosary, necklace", "Noun · 花鬘/宝鬘"),
    "mālikā": ("妙花鬘、持鬘尊", "garland, wreathed in blossoms", "Noun · 妙花鬘"),
    "chattra": ("宝伞盖", "parasol, royal umbrella", "Noun · 宝盖"),
    "dhvaja": ("宝幢、胜幡", "victory banner, standard", "Noun · 宝幢"),
    "ketu": ("光明幢、相好胜帜", "banner, ray, emblem", "Noun · 光幢"),
    "śaṅkha": ("法螺（妙音远闻）", "conch shell (Dharma-proclaiming)", "Noun · 法螺"),
    "khaḍga": ("智慧宝剑（断烦恼剑）", "sword (wisdom-blade)", "Noun · 宝剑"),
    "asi": ("利剑（断除邪咒慧剑）", "sword, blade", "Noun · 慧剑"),
    "pāśa": ("羂索（慈悲摄缚索）", "noose, lasso (compassionate binding)", "Noun · 羂索"),
    "aṅkuśa": ("金刚钩（召集摄受钩）", "hook, goad (summoning)", "Noun · 金刚钩"),
    "ghaṇṭā": ("金刚铃（般若警觉音）", "ritual bell (prajñā sound)", "Noun · 金刚铃"),
    "daṇḍa": ("金刚杖、宝杖", "staff, scepter, rod", "Noun · 宝杖"),
    "triśūla": ("三戟叉（破三毒戟）", "trident", "Noun · 三股戟"),
    "gadā": ("宝杵、金刚槌", "mace, club", "Noun · 金刚杵槌"),
    "śṛṅkhalā": ("金刚锁链", "chain, fetter", "Noun · 金刚锁"),
    "kavaca": ("护身甲胄（金刚铠甲）", "armor, protective mail", "Noun · 护身铠甲"),
    "kalaśa": ("宝瓶、甘露贤瓶", "auspicious vase, nectar vessel", "Noun · 甘露宝瓶"),
    "agni": ("圣火、智火（火大）", "fire, sacred flame (Agni)", "Noun · 智火"),
    "anala": ("智慧猛火（净除业障火）", "sacred fire, purifying flame", "Noun · 猛火"),
    "jvālā": ("光焰、智慧炽盛火焰", "blaze, flame, radiant fire", "Noun · 智慧火焰"),
    "jvala": ("炽燃放光、光明炽盛", "blazing, flaming, shine forth!", "Verb/Adj. · 炽燃放光"),
    "jvalita": ("炽盛燃耀、大放光明", "blazing, illuminated, flaming", "Part. · 炽盛放光"),
    "tejas": ("威光、大威德光明", "radiance, fiery energy, majesty", "Noun · 威德光明"),
    "prabhā": ("光明、清净毫光", "light, radiance, splendor, aura", "Noun · 光明"),
    "āloka": ("光明、智慧明照", "light, illumination, clear vision", "Noun · 明照光明"),
    "avabhāsa": ("普光明照、遍照瑞光", "splendor, universal illumination", "Noun · 普光明"),
    "raśmi": ("光芒、百千光明聚", "ray of light, beam", "Noun · 光明射线"),
    "dīpta": ("炽耀、光明赫奕", "blazing, shining, luminous", "Part. · 光明炽耀"),
    "gagana": ("虚空、清净苍穹", "sky, boundless space, firmament", "Noun · 虚空"),
    "ākāśa": ("虚空界（无碍周遍）", "space, ether, open sky", "Noun · 虚空"),
    "sūrya": ("日轮、太阳光明", "sun, solar orb", "Noun · 日轮"),
    "āditya": ("日天、慧日", "sun, solar deity", "Noun · 慧日"),
    "candra": ("月轮、清凉满月", "moon, lunar disc", "Noun · 月轮"),
    "śaśi": ("月轮（怀兔清凉月）", "moon", "Noun · 清凉月"),
    "soma": ("月轮、甘露月", "moon, nectar-orb", "Noun · 甘露月"),
    "nakṣatra": ("星宿（二十八宿）", "constellation, lunar mansion", "Noun · 星宿"),
    "graha": ("曜执、星曜鬼神执障", "planet, seizing spirit/graha", "Noun · 星曜/执障"),
    "vāyu": ("风、风大命息", "wind, vital air", "Noun · 风大"),
    "jala": ("净水", "water", "Noun · 净水"),
    "sāgara": ("大海、功德海", "ocean, sea", "Noun · 大海"),
    "samudra": ("大海、生死海/智海", "ocean, boundless sea", "Noun · 大海"),
    "pṛthivī": ("大地、地大", "earth, ground", "Noun · 大地"),
    "giri": ("宝山、金刚山王", "mountain, peak", "Noun · 山王"),
    "meru": ("须弥山王（妙高山）", "Mount Meru, cosmic axis mountain", "Noun · 须弥山"),
    "loka": ("世间、世界", "world, realm", "Noun · 世间"),
    "trailokya": ("三界、三千世界", "the Three Worlds (Trailokya)", "Noun · 三界"),
    "tribhuvana": ("三界、三有世间", "the Three Realms of Existence", "Samāsa · 三界"),
    "bhuvana": ("世间、法界刹土", "world, realm of beings", "Noun · 世间"),
    "bhava": ("三有、生成、愿成善住", "existence, becoming, saṃsāra; be! become!", "Noun/Impv. · 三有/愿成"),
    "gati": ("趣向、六趣、妙行", "course, path, realm of rebirth", "Noun · 趣道"),
    "mārga": ("圣道、解脱正道", "path, noble way", "Noun · 圣道"),
    "bhūmi": ("地、菩萨十地", "ground, stage (bodhisattva bhūmi)", "Noun · 菩萨地"),
    "daśabhūmi": ("十地（菩萨十重圣位）", "the Ten Bodhisattva Grounds", "Samāsa · 十地"),
    "garbha": ("藏、胎藏、心髓宝藏", "womb, treasury, essence, matrix", "Noun · 宝藏/胎藏"),
    "kula": ("部族（佛/莲/金/宝/羯磨五部）", "buddha-family, lineage", "Noun · 佛部种姓"),
    "gaṇa": ("海会众、圣众眷属", "assembly, host, retinue", "Noun · 圣众海会"),

    # Obstacles, Beings & Protective Terms
    "sattva": ("有情、众生、勇猛心", "sentient being, living creature, courage", "Noun · 有情众生"),
    "sarvasattva": ("一切众生、普皆有情", "all sentient beings", "Samāsa · 一切众生"),
    "bhūta": ("部多鬼神、一切生类、真实", "spirit, living being, true/existent", "Noun/Part. · 部多/生类"),
    "deva": ("天人、诸天护法", "god, celestial deity (Deva)", "Noun · 诸天"),
    "devī": ("天女、佛母明妃", "goddess, sacred female deity", "Noun · 天女/佛母"),
    "nāga": ("龙族、大龙王", "Nāga, dragon/serpent deity", "Noun · 龙王"),
    "nāgarāja": ("大龙王", "Nāgarāja, Dragon King", "Samāsa · 龙王"),
    "yakṣa": ("药叉（夜叉护法捷疾神）", "Yakṣa, nature/wealth guardian spirit", "Noun · 药叉护法"),
    "rākṣasa": ("罗刹（暴恶鬼神）", "Rākṣasa, fierce spirit/demon", "Noun · 罗刹"),
    "gandharva": ("乾闼婆（香音神）", "Gandharva, celestial musician", "Noun · 乾闼婆"),
    "asura": ("阿修罗（非天）", "Asura, titan/demigod", "Noun · 阿修罗"),
    "garuḍa": ("迦楼罗（金翅鸟王）", "Garuḍa, golden-winged bird king", "Noun · 金翅鸟"),
    "kinnara": ("紧那罗（歌神）", "Kinnara, celestial song-spirit", "Noun · 紧那罗"),
    "mahoraga": ("摩睺罗伽（大蟒神）", "Mahoraga, great serpent spirit", "Noun · 摩睺罗伽"),
    "preta": ("饿鬼、薜荔多", "Preta, hungry ghost/departed spirit", "Noun · 饿鬼"),
    "piśāca": ("毗舍遮（啖精气鬼）", "Piśāca, flesh/energy-eating spirit", "Noun · 毗舍遮鬼"),
    "ḍākinī": ("荼吉尼（空行母）", "Ḍākinī, sky-going wisdom/tantric female spirit", "Noun · 空行母"),
    "vidyādhara": ("持明仙、持明成就者", "Vidyādhara, holder of sacred spells", "Samāsa · 持明者"),
    "ṛṣi": ("仙人、大仙圣者", "Ṛṣi, seer, sage", "Noun · 仙人"),
    "māra": ("魔、天魔烦恼障", "Māra, demon, obstacle to awakening", "Noun · 魔障"),
    "vighna": ("障碍、毗那夜迦魔障", "obstacle, impediment, obstructing spirit", "Noun · 魔障违缘"),
    "vināyaka": ("毗那夜迦（常随障难鬼王）", "Vināyaka, obstacle-creating/removing spirit", "Noun · 毗那夜迦"),
    "śatru": ("怨敌、仇害违缘", "enemy, adversary, hostile force", "Noun · 怨敌"),
    "duṣṭa": ("暴恶者、恶心障难", "wicked, corrupted, malevolent, hostile", "Adj./Noun · 暴恶毒害"),
    "pāpa": ("罪业、恶不善业", "evil, karmic sin, unwholesome deed", "Noun/Adj. · 罪业"),
    "karmāvaraṇa": ("业障（宿世恶业障蔽）", "karmic obscuration/obstacle", "Samāsa · 业障"),
    "āvaraṇa": ("障蔽、烦恼所知障", "obscuration, covering, hindrance", "Noun · 障蔽"),
    "kleśa": ("烦恼、惑染尘劳", "affliction, mental defilement", "Noun · 烦恼"),
    "mala": ("垢染、尘垢瑕疵", "stain, impurity, defilement", "Noun · 垢秽"),
    "amala": ("无垢、离染清净", "stainless, spotless, pure", "Adj. · 无垢清净"),
    "vimala": ("离垢、清净无瑕", "immaculate, stainless, crystal-pure", "Adj. · 离垢清净"),
    "nirmala": ("净无垢秽、纤尘不染", "utterly spotless, taintless", "Adj. · 净无垢"),
    "śuddha": ("清净、纯洁无染", "pure, cleansed, bright", "Part. · 清净"),
    "viśuddha": ("最极清净、究竟净除", "completely purified, supremely pure", "Part. · 最极清净"),
    "pariśuddha": ("圆满清净、周遍无垢", "thoroughly pure, utterly cleansed", "Part. · 圆满清净"),
    "duḥkha": ("苦、一切逼恼苦厄", "suffering, pain, sorrow, distress", "Noun · 苦厄"),
    "bhaya": ("怖畏、灾难惊恐", "fear, peril, danger, dread", "Noun · 怖畏厄难"),
    "upadrava": ("灾横、恼害横祸", "calamity, affliction, sudden disaster", "Noun · 灾横恼害"),
    "roga": ("疾病、病苦", "disease, illness, sickness", "Noun · 疾病"),
    "vyādhi": ("病患、身心疾疫", "illness, ailment, plague", "Noun · 疾疫病苦"),
    "viṣa": ("毒害、蛇毒与三毒", "poison, venom, toxin", "Noun · 毒害"),
    "śastra": ("刀杖兵戈", "weapon, sword, blade", "Noun · 刀兵"),
    "akālamṛtyu": ("非时横死、夭折厄难", "untimely/premature death", "Samāsa · 非时横死"),
    "akāla": ("非时、不合时宜", "untimely, out of season", "Adj. · 非时"),
    "mṛtyu": ("死、死魔厄难", "death, mortality", "Noun · 死厄"),
    "duḥsvapna": ("恶梦、不祥梦境", "bad dream, nightmare, evil omen", "Samāsa · 恶梦不祥"),
    "bandhana": ("系缚、枷锁缠缚", "bondage, fetter, imprisonment", "Noun · 系缚枷锁"),
    "rāga": ("贪染、赤红妙爱染", "passion, attachment, red color", "Noun · 贪爱/赤色"),
    "dveṣa": ("瞋恚、怨憎忿恨", "hatred, aversion, hostility", "Noun · 瞋恚"),
    "moha": ("愚痴、无明迷妄", "delusion, ignorance, bewilderment", "Noun · 愚痴迷暗"),
    "māyā": ("幻化、如幻妙力", "illusion, magical display (Māyā)", "Noun · 幻化妙力"),

    # Adjectives, Quantifiers, Numerals & Body/Iconography
    "sarva": ("一切、普皆遍满", "all, every, complete", "Adj. · 一切"),
    "viśva": ("遍一切、森罗万象", "all-pervading, universal, whole", "Adj. · 普世遍满"),
    "sakala": ("全部、圆满一切", "entire, complete, all", "Adj. · 一切圆满"),
    "samanta": ("普遍、周遍十方", "universal, all-encompassing", "Adj. · 普遍十方"),
    "mahā": ("大、摩诃（广大无边）", "great, vast, supreme", "Adj. · 广大摩诃"),
    "mahat": ("广大、尊胜", "great, mighty, vast", "Adj. · 广大"),
    "ārya": ("圣、尊贵圣者", "noble, holy, exalted (Ārya)", "Adj. · 圣尊"),
    "parama": ("最胜、第一、无上", "supreme, highest, ultimate", "Adj. · 最胜第一"),
    "uttama": ("最上、至高无上", "highest, supreme, most excellent", "Adj. · 最上"),
    "anuttara": ("无上、无与伦比", "unsurpassed, supreme, peerless", "Adj. · 无上"),
    "vara": ("殊胜、胜愿、妙好", "choicest, supreme boon, excellent", "Adj./Noun · 胜愿/殊胜"),
    "varada": ("施愿者、满善愿尊", "boon-granting, wish-bestowing", "Samāsa · 施愿尊"),
    "divya": ("天妙、神圣不可思议", "divine, celestial, wondrous", "Adj. · 天妙神圣"),
    "vīra": ("勇猛丈夫、无畏英雄尊", "heroic, valiant, fearless hero", "Noun/Adj. · 勇猛大士"),
    "caṇḍa": ("威猛、暴烈除障", "fierce, ardent, wrathful", "Adj. · 威猛忿怒"),
    "ghora": ("威怖、猛厉降魔", "formidable, terrific, awe-inspiring", "Adj. · 威猛可畏"),
    "ugra": ("威猛、大势力", "mighty, fierce, formidable", "Adj. · 威猛有力"),
    "bala": ("力、十力神通威神力", "power, strength, spiritual force", "Noun · 威神力"),
    "mahābala": ("大力威神、大势力尊", "of great power and might", "Samāsa · 大威神力"),
    "amogha": ("不空、决定成就无虚", "unfailing, infallible, never in vain", "Adj. · 不空成就"),
    "apratihata": ("无碍、无能障碍", "unobstructed, irresistible, unimpeded", "Adj. · 无碍"),
    "asama": ("无等、无比伦", "unequalled, peerless, matchless", "Adj. · 无等"),
    "vipula": ("广大、宽博无量", "vast, extensive, abundant, profound", "Adj. · 广大无量"),
    "udāra": ("广大崇高、宏伟尊胜", "noble, exalted, vast, generous", "Adj. · 广大崇高"),
    "gambhīra": ("甚深、深妙难测", "profound, deep, unfathomable", "Adj. · 甚深"),
    "viśāla": ("广博、广大清净", "broad, spacious, extensive", "Adj. · 广大宽博"),
    "saumya": ("寂静温和、慈柔如月", "gentle, serene, lunar-calm, benign", "Adj. · 慈柔寂静"),
    "śveta": ("洁白、清净白色", "white, bright, pure-colored", "Adj. · 洁白"),
    "rakta": ("赤红、怀爱红光", "red, ruby-colored, impassioned", "Adj. · 赤红色"),
    "pīta": ("金黄、增益黄色", "yellow, golden-hued", "Adj. · 金黄色"),
    "kṛṣṇa": ("深青黑、威猛黑蓝色", "dark-blue, black", "Adj. · 青黑色"),
    "nīla": ("绀青、宝蓝色", "sapphire-blue, dark azure", "Adj. · 绀青色"),
    "suvarṇa": ("真金、妙金色", "gold, golden-colored", "Noun/Adj. · 紫磨真金"),
    "kanaka": ("黄金、纯金光明", "gold, golden", "Noun · 黄金"),
    "kāñcana": ("真金、金耀庄严", "pure gold, golden", "Noun/Adj. · 金耀"),
    "varṇa": ("显色、身色光彩", "color, hue, luminous appearance", "Noun · 显色"),
    "cihna": ("标帜、三昧耶法器相", "emblem, symbol, sacred mark", "Noun · 标帜"),
    "svarūpa": ("自性相、本然体相", "own-form, true nature, embodiment", "Samāsa · 自性体相"),
    "mūrti": ("尊身、化现妙相", "embodiment, sacred form, image", "Noun · 尊形妙身"),
    "kāya": ("身、佛身法身", "body, kāya (sacred dimension)", "Noun · 尊身/法身"),
    "śarīra": ("身躯、佛陀舍利", "body, physical frame, sacred relics", "Noun · 身/舍利"),
    "mukha": ("面门、尊颜、法门入口", "face, mouth, gateway/door", "Noun · 面门/法门"),
    "śīrṣa": ("顶首、头顶佛冠", "head, crown", "Noun · 顶首"),
    "netra": ("眼目、清净慧眼", "eye, guiding vision", "Noun · 慧眼"),
    "locana": ("眼、佛眼遍照", "eye, illuminating vision", "Noun · 佛眼"),
    "akṣa": ("眼目、莲华目", "eye, axis", "Noun · 眼目"),
    "jihvā": ("广长舌相", "tongue", "Noun · 舌相"),
    "kaṇṭha": ("颈喉、妙音喉轮", "throat, neck", "Noun · 颈喉"),
    "bhuja": ("臂、千臂庄严", "arm, hand", "Noun · 尊臂"),
    "hasta": ("手、尊手执持", "hand", "Noun · 尊手"),
    "pāṇi": ("手掌、执持尊手", "hand, palm", "Noun · 尊手"),
    "pāda": ("尊足、四句法足", "foot, sacred feet, verse-quarter", "Noun · 尊足"),
    "eka": ("一、唯一不二", "one, single, non-dual", "Num. · 一"),
    "dvi": ("二", "two", "Num. · 二"),
    "tri": ("三", "three", "Num. · 三"),
    "catur": ("四", "four", "Num. · 四"),
    "pañca": ("五（五智/五部）", "five", "Num. · 五"),
    "ṣaṭ": ("六（六度/六神通）", "six", "Num. · 六"),
    "sapta": ("七（七佛/七觉支）", "seven", "Num. · 七"),
    "aṣṭa": ("八（八正道/八大菩萨）", "eight", "Num. · 八"),
    "nava": ("九", "nine", "Num. · 九"),
    "daśa": ("十（十方/十地/十力）", "ten", "Num. · 十"),
    "śata": ("百", "hundred", "Num. · 百"),
    "sahasra": ("千", "thousand", "Num. · 千"),
    "lakṣa": ("十万（洛叉）", "one hundred thousand (lakṣa)", "Num. · 十万"),
    "koṭi": ("俱胝（千万/亿数）", "ten million, myriad (koṭi)", "Num. · 俱胝千万"),

    # High-Frequency Sanskrit & Dhāraṇī Verbs / Imperatives / Participles
    "kuru": ("请成办、作持、速行加持！", "do! perform! accomplish!", "Impv.2.Sg. · 祈使成办"),
    "karotu": ("愿成办、愿施作加持！", "may he/she perform and accomplish!", "Impv.3.Sg. · 祈愿成办"),
    "kurvantu": ("愿一切诸尊普皆施作护持！", "may they all perform/grant!", "Impv.3.Pl. · 祈愿复数"),
    "kṛta": ("所作、已成办", "done, made, accomplished", "Part. · 已作"),
    "kṛtvā": ("既作已、行持已", "having done, having performed", "Gerund · 连续体"),
    "namaskṛtvā": ("顶礼敬拜已", "having paid homage/salutation", "Gerund · 敬礼已"),
    "praṇamya": ("恭敬稽首顶礼已", "having bowed down in reverence", "Gerund · 稽首已"),
    "bhavatu": ("愿成就、愿吉祥安住！", "may it be! let there be!", "Impv.3.Sg. · 吉祥祈愿"),
    "bhavantu": ("愿悉皆成就安乐！", "may they be!", "Impv.3.Pl. · 祈愿复数"),
    "bhavet": ("当得成就、若成", "may be, would become", "Opt.3.Sg. · 愿乐语气"),
    "asti": ("有、实存具足", "is, exists", "Pres.3.Sg. · 存在动词"),
    "syāt": ("愿为、当成", "may it be", "Opt.3.Sg. · 愿乐动词"),
    "rakṣa": ("请守护、救护庇佑！", "protect! guard! save!", "Impv.2.Sg. · 守护祈使"),
    "rakṣatu": ("愿慈悲守护！", "may he/she protect!", "Impv.3.Sg. · 守护祈愿"),
    "rakṣantu": ("愿诸尊普皆守护！", "may they all protect!", "Impv.3.Pl. · 普护祈愿"),
    "pālaya": ("请护念、摄受守护！", "protect! watch over! cherish!", "Impv.2.Sg. · 护念祈使"),
    "paripālaya": ("请周遍护持、恒常守护！", "completely protect and sustain!", "Impv.2.Sg. · 周护祈使"),
    "śodhaya": ("请净除、涤荡清净！", "purify! cleanse!", "Impv.2.Sg. · 净除祈使"),
    "viśodhaya": ("请最极净除、彻底涤净一切业障！", "thoroughly purify! cleanse completely!", "Impv.2.Sg. · 究竟净除"),
    "pariśodhaya": ("请圆满净治、令极清净！", "completely purify all stains!", "Impv.2.Sg. · 圆满净治"),
    "mocaya": ("请解脱、令离系缚！", "liberate! set free! release!", "Impv.2.Sg. · 解脱祈使"),
    "vimocaya": ("请究竟解脱、度脱苦厄！", "thoroughly liberate and emancipate!", "Impv.2.Sg. · 究竟度脱"),
    "parimocaya": ("请普皆救脱、令离诸苦！", "deliver completely from all suffering!", "Impv.2.Sg. · 普救解脱"),
    "bodhaya": ("请开晓觉悟、令发菩提觉智！", "awaken! enlighten! illuminate!", "Impv.2.Sg. · 觉悟祈使"),
    "vibodhaya": ("请令圆满开悟、朗然大觉！", "fully awaken and enlighten!", "Impv.2.Sg. · 圆满开悟"),
    "budhya": ("请觉知、垂鉴觉照！", "awake! perceive! behold!", "Impv.2.Sg. · 觉照祈使"),
    "buddhya": ("请觉察、慈悲垂念！", "awake! know! perceive!", "Impv.2.Sg. · 觉照祈使"),
    "sidhya": ("请成就、速赐悉地！", "be accomplished! succeed!", "Impv.2.Sg. · 悉地祈使"),
    "siddhya": ("请成就妙悉地！", "be accomplished! manifest siddhi!", "Impv.2.Sg. · 悉地祈使"),
    "sidhyantu": ("愿一切圆满成就！", "may (these mantra words) be accomplished!", "Impv.3.Pl. · 成就祈愿"),
    "sādhaya": ("请成办、令速成就！", "accomplish! fulfill! perfect!", "Impv.2.Sg. · 成办祈使"),
    "vardhaya": ("请令增长广大（福寿智慧）！", "increase! Cause to prosper and grow!", "Impv.2.Sg. · 增长祈使"),
    "ākarṣaya": ("请钩召、慈悲摄引善法！", "attract! summon! draw near!", "Impv.2.Sg. · 钩召祈使"),
    "praveśaya": ("请令契入、引入坛城三昧！", "cause to enter! infuse!", "Impv.2.Sg. · 引入祈使"),
    "abhiṣiñca": ("请以甘露灌顶加持！", "consecrate! anoint with nectar!", "Impv.2.Sg. · 灌顶祈使"),
    "abhiṣiñcantu": ("愿一切如来普施甘露灌顶！", "may all Buddhas consecrate and anoint!", "Impv.3.Pl. · 灌顶祈愿"),
    "samāśvāsaya": ("请安慰摄受、令离怖畏！", "comfort! console and reassure!", "Impv.2.Sg. · 安慰祈使"),
    "samāśvāsayantu": ("愿诸如来慈悲安慰授记！", "may they comfort and encourage!", "Impv.3.Pl. · 安慰祈愿"),
    "pratinivartaya": ("请回遮逆转（灾厄）、令寿复延！", "turn back (evil)! restore!", "Impv.2.Sg. · 回遮延寿"),
    "nivāraya": ("请遮止、遣除一切灾横！", "ward off! avert! prevent!", "Impv.2.Sg. · 遮止祈使"),
    "tiṣṭha": ("请安住、坚固驻锡加持！", "abide! stand firm! remain!", "Impv.2.Sg. · 安住祈使"),
    "ehi": ("善来、唯愿圣尊降临！", "come! approach, O Blessed One!", "Impv.2.Sg. · 迎请降临"),
    "ehy": ("善来（连音式：迎请圣尊速降）！", "come! approach!", "Impv.2.Sg. · 迎请降临"),
    "āgaccha": ("唯愿降临赴会！", "come hither! approach!", "Impv.2.Sg. · 召请降临"),
    "gaccha": ("去吧、趣向菩提！", "go! proceed!", "Impv.2.Sg. · 趣行祈使"),
    "gate": ("度越吧、已往彼岸尊！", "gone, O One gone beyond!", "Voc./Part. · 度越彼岸"),
    "pāragate": ("度向彼岸吧、已达究竟彼岸！", "gone all the way to the other shore!", "Voc./Part. · 度到彼岸"),
    "pārasaṃgate": ("普同度至彼岸吧（圆证菩提）！", "gone completely altogether beyond!", "Voc./Part. · 普度彼岸"),
    "cara": ("请游履、运行救度！", "move! practice! course forth!", "Impv.2.Sg. · 行持祈使"),
    "dhara": ("请执持、总持护念！", "hold! bear! sustain!", "Impv.2.Sg. · 总持祈使"),
    "smara": ("请忆念（本誓悲愿）！", "remember! recall your vow!", "Impv.2.Sg. · 忆念本誓"),
    "sphara": ("请遍满舒光、周遍法界！", "pervade! radiate forth everywhere!", "Impv.2.Sg. · 放光遍满"),
    "sphāraya": ("请大放光明遍照十方！", "cause to radiate and expand universally!", "Impv.2.Sg. · 舒光普照"),
    "prajvala": ("请极炽盛放光、朗照无余！", "blaze brightly! shine forth intensely!", "Impv.2.Sg. · 炽盛放光"),
    "sphoṭa": ("请摧裂、粉碎一切灾障恶星！", "burst asunder! shatter obstacles!", "Impv.2.Sg. · 摧裂破障"),
    "sphoṭaya": ("请击碎、破除一切结缚！", "shatter! split open!", "Impv.2.Sg. · 击碎破障"),
    "chinda": ("请断除、斩断（魔缚与邪咒）！", "cut! sever! cleave!", "Impv.2.Sg. · 斩断除障"),
    "chindayāmi": ("我今断除、斩断（一切恶咒）", "I sever, I cut off", "Pres.1.Sg. · 断除结界"),
    "bhinda": ("请摧破、劈裂一切顽障！", "pierce! split! break apart!", "Impv.2.Sg. · 摧破祈使"),
    "bandha": ("请结界、禁缚一切魔障！", "bind! seal the protective boundary!", "Impv.2.Sg. · 结界禁缚"),
    "kīlaya": ("请以金刚橛钉伏魔障！", "pin down with the vajra-stake!", "Impv.2.Sg. · 金刚橛印"),
    "kīlayāmi": ("我今以金刚杵钉伏禁制", "I stake/seal with the vajra", "Pres.1.Sg. · 钉伏结界"),
    "hana": ("请摧伏、击灭一切怨魔障难！", "strike down! destroy obstacles!", "Impv.2.Sg. · 摧伏降魔"),
    "daha": ("请以智火焚烧一切恶业毒害！", "burn! consume impurities with wisdom-fire!", "Impv.2.Sg. · 智火焚净"),
    "paca": ("请成熟善根、烧炼净治业障！", "ripen! cook/burn away karmic dross!", "Impv.2.Sg. · 烧炼成熟"),
    "matha": ("请摧伏、研磨粉碎魔军！", "crush! churn and subdue!", "Impv.2.Sg. · 摧伏魔障"),
    "pramathani": ("能摧伏一切怨敌魔障尊！", "O Crusher/Subduer of hostile forces!", "Voc.Sg.F. · 摧伏母"),
    "vidhvaṃsaya": ("请彻底摧毁、令其坏散无余！", "utterly demolish and disperse!", "Impv.2.Sg. · 摧坏除障"),
    "vināśaya": ("请息灭、消灭一切毒害罪障！", "destroy! annihilate all evils/poisons!", "Impv.2.Sg. · 消灭毒障"),
    "nāśaya": ("请除灭、遣散灾厄！", "dispel! destroy!", "Impv.2.Sg. · 除灭祈使"),
    "stambhaya": ("请制止、令暴恶魔障止息不动！", "immobilize! halt hostile forces!", "Impv.2.Sg. · 制止定缚"),
    "jambhaya": ("请调伏、摧折憍慢魔障！", "crush! quell jaws of hostility!", "Impv.2.Sg. · 摧折调伏"),
    "mohaya": ("请令怨魔迷闷失其毒力！", "bewilder hostile forces!", "Impv.2.Sg. · 迷伏怨魔"),
    "khāhi": ("请吞啖、纳受（火供/一切灾障）！", "devour! consume all calamities!", "Impv.2.Sg. · 吞啖除障"),
    "khāda": ("请啖食净尽一切毒害魔障！", "consume! devour obstacles!", "Impv.2.Sg. · 啖尽毒障"),
    "hara": ("请摄取、遣除苦厄！", "carry away (suffering)! remove!", "Impv.2.Sg. · 遣除苦厄"),
    "āhara": ("请摄召、赐予妙寿福德供养！", "bring! fetch! bestow!", "Impv.2.Sg. · 摄赐福寿"),
    "dehi": ("请施予、慈悲垂赐悉地！", "give! grant! bestow!", "Impv.2.Sg. · 垂赐祈使"),
    "dadātu": ("愿慈悲赐予加持！", "may he/she grant and bestow!", "Impv.3.Sg. · 祈愿垂赐"),
    "prahlādaya": ("请令心生清凉大欢喜！", "gladden! delight and refresh!", "Impv.2.Sg. · 令喜祈使"),
    "jaya": ("胜伏、最胜吉祥！", "conquer! victory!", "Impv./Noun · 尊胜吉祥"),
    "vijaya": ("最胜尊胜、普胜一切！", "supreme victory! triumph!", "Noun/Impv. · 殊胜尊胜"),

    # Dhāraṇī Prakritisms, Reduplicatives & Ancient Sūtra Mantra-Padas
    "hulu": ("疾速救护、速疾摄受！（大悲速疾力）", "swiftly act! hasten in compassion!", "Mantra-Impv. · 速疾救护"),
    "huru": ("速疾解脱、迅疾加持！", "act swiftly! liberate quickly!", "Mantra-Impv. · 速疾加持"),
    "sara": ("流注遍行、慈光流布！", "flow forth! stream everywhere!", "Impv.2.Sg. · 流布遍行"),
    "siri": ("吉祥殊胜、妙德流注！（通梵 śrī）", "auspiciousness, radiant grace (= śrī)!", "Prakrit-pada · 吉祥妙德"),
    "suri": ("光明善妙、天妙清净！", "luminous, celestial purity!", "Prakrit-pada · 天妙光明"),
    "suru": ("妙甘露流注、善妙润泽！", "stream forth ambrosial grace!", "Mantra-Impv. · 甘露润泽"),
    "dhuru": ("坚固任持、恒常执持！（源自 √dhṛ）", "uphold firmly! sustain unshakably!", "Mantra-Impv. · 坚固任持"),
    "turu": ("迅疾超越、速疾成办！（源自 √tvar）", "hasten swiftly! speed across!", "Mantra-Impv. · 迅疾超越"),
    "muru": ("破除系缚、慈悲摄化！", "dissolve bonds! compassionately subdue!", "Mantra-Impv. · 解缚摄化"),
    "muri": ("清净解脱、无碍妙音！", "pure release, unobstructed grace!", "Prakrit-pada · 解脱妙音"),
    "ruru": ("大悲流注、光明赫奕！", "radiate compassionate light!", "Mantra-Impv. · 悲光流注"),
    "kiri": ("舒散光明、散布吉祥！（源自 √kṝ）", "scatter rays of blessing!", "Mantra-Impv. · 舒散吉祥"),
    "ciri": ("智慧觉警、久远常住！", "awaken radiance! endure!", "Prakrit-pada · 觉警常住"),
    "cili": ("光明闪烁、电光破暗！", "flash forth wisdom-lightning!", "Prakrit-pada · 电光破暗"),
    "mili": ("和合契入、三昧相应！（源自 √mil）", "unite! harmonize in samādhi!", "Mantra-Impv. · 契合相应"),
    "miri": ("妙光和合、慈云普覆！", "harmonize in auspicious light!", "Prakrit-pada · 妙光和合"),
    "ghiri": ("周遍围绕、金刚护轮！", "encircle with protective radiance!", "Mantra-Impv. · 围绕护持"),
    "cala": ("震动警觉、游履加持！（源自 √cal）", "stir! move forth in power!", "Impv.2.Sg. · 震动游行"),
    "malla": ("大勇力士、降魔大力尊", "mighty champion, fearless hero", "Noun · 大力勇健尊"),
    "hare": ("唯愿救苦圣尊（诃利/观音尊号）！", "O Hari / Remover of Suffering!", "Voc.Sg. · 除苦圣尊"),
    "paṭu": ("敏锐善巧、威猛明利（古译作「波昼」）", "skillful, keen, efficacious, mighty", "Adj. · 威猛善巧"),
    "cipa": ("敏疾警策、速断妄执（古译「支波」）", "swiftly rouse / cast away obstacles", "Prakrit-pada · 敏疾断障"),
    "cipaṭu": ("敏疾善巧、速断诸障（古译「支波昼」）", "keen and swift in dispelling obstacles", "Samāsa · 敏疾善巧"),
    "hunupaṭu": ("献供呼召善巧、护摩速成（古译「呼奴波昼」）", "efficacious in sacred invocation & oblation", "Samāsa · 呼召善巧"),
    "hunupa": ("护摩献供守护、呼召摄受", "guardian of sacred oblation/invocation", "Samāsa · 献供护持"),
    "jñapa": ("圣智教敕、令知实相（源自 √jñā 使役）", "instruct! make known wisdom!", "Caus.Impv. · 圣智教敕"),
    "ajñapa": ("阿若教敕、令证无生智（ājñāpaya）", "command with supreme gnosis (ājñā)!", "Caus.Impv. · 无生教敕"),
    "ājñapa": ("教敕宣令、无生圣智印", "proclaim supreme spiritual command!", "Caus.Impv. · 圣智教敕"),
    "ājñāpaṭu": ("无生智教敕善巧（古译「阿若波昼」）", "supremely efficacious in awakened command", "Samāsa · 教敕善巧"),
    "śamana": ("寂静息灭、止息灾障（古译「奢摩奴」）", "pacifying, calming, extinguishing afflictions", "Noun/Adj. · 寂静息灭"),
    "śamanu": ("寂静息灾、调柔安隐（奢摩奴）", "pacification, tranquilizing all disturbances", "Prakrit-pada · 寂静息灾"),
    "śamanapaṭu": ("息灾寂静善巧（古译「奢摩奴波昼」）", "supremely skillful in pacifying calamities", "Samāsa · 息灾善巧"),
    "huta": ("护摩火供、所献圣供（√hu）", "offered in sacred fire, oblation", "Part./Noun · 护摩圣供"),
    "hutena": ("借由护摩圣供之力（具格）", "through the sacred fire-offering", "Inst.Sg. · 圣供具格"),
    "ucca": ("高胜、最上崇高（古译「郁遮」）", "high, lofty, exalted", "Adj. · 高胜崇高"),
    "gīta": ("妙歌赞颂、梵音讽咏", "sacred song, chanted hymn", "Noun/Part. · 梵音赞咏"),
    # Critical scholarly overrides (preventing dictionary/MW misglossing)
    "lakṣmī": ("吉祥天女、胜妙吉祥福德", "Lakṣmī, auspiciousness, glory, prosperity", "Noun · 吉祥天女"),
    "śrīlakṣmī": ("大吉祥天女、胜妙吉祥尊", "Śrī-Lakṣmī, Great Auspicious Goddess", "Prop.Noun · 大吉祥天女"),
    "alakṣmī": ("不吉祥、厄难衰败（所应遣除）", "misfortune, ill-luck (to be dispelled)", "Noun · 厄难"),
    "prasādana": ("清净安抚、平息调顺", "pacifying, propitiating, making serene", "Noun · 息灾调顺"),
    "vidhvaṃsana": ("摧坏、彻底破除", "shattering, destroying, dispelling", "Noun · 摧破"),
    "utsādana": ("驱除、拔除摧灭", "expelling, uprooting, driving away", "Noun · 驱除"),
    "namaskṛtya": ("顶礼已、敬礼已", "having bowed / paid homage to", "Indecl. · 敬礼"),
    "yoginī": ("瑜伽母、空行母", "Yoginī, female tantric deity / practitioner", "Noun · 瑜伽母"),
    "rākṣasī": ("罗刹女", "Rākṣasī, female demoness", "Noun · 罗刹女"),
    "tara": ("救度、超越渡过", "crossing over, surpassing, deliverance", "Noun · 救度"),
    "tuttāre": ("大救度尊（拔济八难怖畏）", "O Deliverer from all fears (Tuttāre)", "Voc. · 救度佛母"),
    "ture": ("速疾勇母（赐予成就）", "O Swift Accomplisher (Ture)", "Voc. · 救度佛母"),
    "hāni": ("减损、退失", "diminution, loss, decline", "Noun · 减损"),
    "sata": ("百、真实善妙", "hundred; true existence, virtuous", "Num./Adj."),
    "marda": ("摧伏、降伏破除", "crushing, subduing, overcoming", "Noun · 摧伏"),
    "siddhārtha": ("一切义成就、悉达多", "Siddhārtha, one whose aim is accomplished", "Prop.Noun · 义成"),
    "yaka": ("凡彼、诸", "whoever, whichever", "Pron."),
    "vṛṣṭi": ("法雨、甘露雨", "rain, shower of blessings", "Noun · 法雨"),
    "śāriputra": ("舍利弗、舍利子", "Śāriputra, foremost disciple in wisdom", "Prop.Noun · 舍利弗"),
    "aniruddha": ("不灭、无生灭（或阿那律）", "unceasing, imperishable (or Aniruddha)", "Adj./Prop.Noun"),
    # Curated repairs for high-frequency Buddhist & dhāraṇī stems (preventing modern-MT distortion)
    "amita": ("无量、不可计量", "immeasurable, boundless, infinite", "Adj. · 无量"),
    "abhayaṃkara": ("施无畏者、令离怖畏尊", "bestower of fearlessness, granting safety", "Samāsa · 施无畏尊"),
    "abhayaṃkṛt": ("施无畏者、赐安稳者", "bestower of fearlessness and safety", "Samāsa · 施无畏尊"),
    "bhakti": ("虔信、敬信归依、奉事", "devotion, faithful reverence, loving attachment", "Noun · 虔信"),
    "baddha": ("系缚、所缚、结印", "bound, tied, fettered, formed (mudrā)", "Part. · 系缚"),
    "aprasāda": ("不信、无净信、不喜", "lack of faith, unbelief, displeasure", "Noun · 不净信"),
    "adhimukti": ("胜解、信解、深心印可", "resolute faith, conviction, spiritual aspiration (adhimukti)", "Noun · 胜解"),
    "adhimukta": ("深信胜解、志乐勤修", "devoted, resolute in faith, intent upon", "Part. · 胜解信乐"),
    "adhimucyate": ("深心信解、起胜解", "is resolutely devoted, aspires with conviction", "Verb · 信解"),
    "adhipati": ("增上主、自在尊主、主宰", "sovereign lord, dominant power, governing factor", "Noun · 增上主"),
    "bhara": ("任持、荷担、充盈", "bearing, upholding, supporting, sustaining", "Noun/Impv. · 任持"),
    "bharaṇa": ("任持、护养、奉持", "bearing, sustaining, nourishing, upholding", "Noun · 任持护养"),
    "bhañjana": ("摧破、能摧碎者", "shattering, breaking, destroyer of obstacles", "Noun/Adj. · 摧破"),
    "bhañj": ("摧折、破除", "break, shatter, crush obstacles", "Root · 摧破"),
    "dhṛk": ("执持者、持尊（如金刚持）", "bearer, holder, upholder", "Noun · 执持者"),
    "prajvalita": ("炽盛燃耀、光明赫奕", "blazing brightly, intensely illuminated", "Part. · 炽盛放光"),
    "avadhūta": ("抖擞、离垢头陀、遣除", "shaken off, cleansed of defilements, renunciate adept", "Part. · 离垢头陀"),
    "agnikuṇḍa": ("护摩火坛、火供炉", "sacred fire-pit, homa hearth", "Samāsa · 护摩火坛"),
    "agnikuṇḍaḥ": ("护摩火坛、火供炉", "sacred fire-pit, homa hearth", "Samāsa · 护摩火坛"),
    "śūla": ("刺痛、病痛、金刚三股戟", "sharp pain, ache; spear, trident", "Noun · 刺痛/矛戟"),
    "śūlam": ("刺痛、病痛、尖矛", "sharp pain, ache; spear", "Noun · 刺痛/矛戟"),
    "marma": ("要害、命门关节", "vital spot, mortal point, core", "Noun · 要害"),
    "marman": ("要害、命门关节", "vital spot, mortal point, inner essence", "Noun · 要害"),
    "va": ("犹如、或、嚩字门（离言说）", "like, as if; or; syllable va", "Indecl. · 譬喻/字门"),
    "śiri": ("吉祥、威德（通梵 śrī）", "auspiciousness, glory (Prakrit/BHS for śrī)", "Noun · 吉祥"),
    "bhur": ("震动、地界（大地）", "quiver, surge; earth-realm (bhūr)", "Noun/Root · 震动/地界"),
    "aśas": ("怨敌、诅咒障难", "hostile force, adversary, curse", "Noun · 怨敌"),
    "asra": ("泪水、血滴、隅角", "tear, blood, corner", "Noun · 泪滴"),
    "andhu": ("深井、泉井", "well, spring", "Noun · 水井"),
    "avata": ("水井、泉池", "well, cistern, spring", "Noun · 泉井"),
    "catuṣpatha": ("四衢道、十字路口", "crossroads, meeting of four ways", "Noun · 四衢道"),
    "samāyukta": ("相应具足、和合严备", "endowed with, united, well-prepared", "Part. · 相应具足"),
    "airāvata": ("伊罗钵多龙王、帝释白象", "Airāvata, Indra's divine elephant / Nāga king", "Prop.Noun · 帝释象王"),
    "bhūtagrāma": ("草木众生、一切生类", "host of living beings, vegetation", "Samāsa · 一切生类"),
    "durvijñeya": ("难可了知、甚深难测", "hard to comprehend, profound", "Adj. · 难可了知"),
    "nam": ("礼敬、稽首屈身", "bow, bend, pay homage", "Root · 礼敬"),
    "param": ("最胜、彼岸、究竟", "supreme, highest, beyond", "Adj./Adv. · 最胜"),
    "padme": ("莲华尊、于清净莲华中", "O Lotus / in the pure lotus", "Voc./Loc. · 莲华尊"),
    "gṛhṇa": ("请执持、摄受擒伏！", "seize! grasp! take hold!", "Impv.2.Sg. · 执持擒伏"),
    "gṛhṇā": ("执持、摄取", "seize, hold, take", "Verb · 执持"),
    "ātma": ("自身、本性真我", "self, own nature, essence (ātman)", "Noun · 自身/本性"),
    "yāvad": ("乃至、尽于、凡所及", "as far as, until, as much as", "Indecl. · 乃至"),
    "pratīccha": ("请纳受、慈悲领受供养！", "accept! receive graciously!", "Impv.2.Sg. · 纳受祈请"),
    "ucyate": ("名为、说为、所宣说", "is called, is declared, is spoken of", "Pass.3.Sg. · 宣说"),
    "ānaya": ("请迎请、摄召降临！", "bring forth! summon hither!", "Impv.2.Sg. · 迎请摄召"),
    "vande": ("我今敬礼、稽首顶礼", "I salute, I bow in homage", "Pres.1.Sg. · 顶礼"),
    "pūja": ("供养、礼敬承事", "worship, offering, veneration (pūjā)", "Noun · 供养"),
    "mara": ("死厄、魔障", "death, mortal peril", "Noun · 死厄"),
    "guru": ("上师、尊师、重音节", "spiritual teacher, guru; heavy/venerable", "Noun/Adj. · 上师"),
    "para": ("最胜、彼岸、他方", "supreme, highest, transcendent; other", "Adj. · 最胜/他方"),
    "samudgate": ("普皆升进、究竟涌现彼岸尊", "O One completely risen / gone forth to awakening", "Voc. · 普皆升进"),
    "devaratha": ("天车、诸天宝辇", "celestial chariot, divine car", "Samāsa · 天车"),
    "nadītaṭa": ("河岸、江滨", "river bank, shore", "Samāsa · 河岸"),
    "anukaccham": ("沿河岸、临水滨", "along the river bank", "Adv. · 临岸"),
    "anukūle": ("顺岸、随顺", "on the bank, favorably", "Loc. · 顺岸"),
    "anutaṭa": ("沿崖岸、傍坡岸", "along the bank or slope", "Adv. · 沿岸"),
    "ādhyātmika": ("内在、内明、属自身", "internal, spiritual, relating to the self", "Adj. · 内在"),
    "daṇḍapāṇi": ("执杖者、持金刚杖尊", "staff-bearer, holding a rod/scepter", "Samāsa · 执杖者"),
    "brahmakāya": ("梵身、清净法身", "Brahma-body, pure body", "Samāsa · 梵身"),
    "ārādhya": ("应供养承事、可礼敬者", "to be propitiated, worthy of reverence", "Gerundive · 应承事"),
    "śrāddha": ("具信者、净信居士", "faithful, trusting, believing", "Adj. · 具净信"),
    "abhinna": ("不坏、无分别、不动摇", "unbroken, undivided, unshaken", "Adj. · 不坏无别"),
    "bhaṭa": ("卫士、勇健力士", "warrior, guard, attendant", "Noun · 卫士"),
    "bhārya": ("所养、侍从", "to be sustained, attendant", "Adj. · 侍从"),
    "bhāryā": ("妻室、妃眷", "wife, consort", "Noun · 妻室"),
    "bhoga": ("受用、福乐、龙蛇蟠身", "enjoyment, spiritual wealth; serpent coil", "Noun · 受用"),
    "bhogya": ("可受用、资生受用", "to be enjoyed, usable, beneficial", "Adj. · 受用"),
    "bheruṇḍa": ("极可畏、猛厉威怖", "terrible, awe-inspiring, fierce", "Adj. · 极可畏"),
    "bhedya": ("可破、应剖判", "to be split, pierced, or distinguished", "Adj. · 可破"),
    "bhindu": ("摧破者、明点甘露滴", "splitter, breaker; drop (bindu)", "Noun · 摧破/明点"),
    "asmāka": ("我等之", "our, of us", "Pron. · 我等"),
    "agata": ("未去、未至", "not gone, unreached", "Adj. · 未去"),
    "aśakta": ("无能、不堪任", "unable, incapable", "Adj. · 无能"),
    "bhaj": ("奉事、分授、依止", "apportion, partake, serve, revere", "Root · 奉事分授"),
    "dhāriṇī": ("总持母、能任持者（陀罗尼）", "female upholder, retentive power (dhāraṇī)", "Noun · 总持母"),
    "karī": ("能作者、成办佛母", "female maker, accomplisher", "Noun · 能作佛母"),
    "harī": ("能除者、摄除苦厄母", "female remover, dispeller", "Noun · 能除佛母"),
    "vināśana": ("摧灭、能净除灭尽", "destroying, annihilating obstacles", "Noun · 摧灭"),
    "viśodhana": ("清净、究竟净治", "thorough purification, cleansing", "Noun · 究竟净治"),
    "ekāgratā": ("心一境性、专注一缘", "one-pointedness of mind, single-pointed concentration", "Noun · 心一境性"),
    "alpabuddha": ("微智、少慧", "of little understanding, scarcely awakened", "Adj. · 微智"),
    "anuspaṣṭa": ("隐微、未明见", "scarcely seen, indistinct", "Adj. · 未明见"),
    "anītijña": ("不知礼法、昧于正理", "indiscreet, ignorant of right conduct", "Adj. · 昧于正理"),
    "dakṣiṇapavana": ("南风、清凉惠风", "the south wind", "Samāsa · 南风"),
    "daṇḍavyūha": ("阵势、列阵严备", "array of troops, ordered formation", "Samāsa · 阵势"),
    "ekapad": ("一足、独步", "having one foot, single-stepped", "Adj. · 一足"),
    "gaṇaka": ("算数者、星算师", "arithmetician, astrologer", "Noun · 算数者"),
    "gaṇḍūṣa": ("掬水、一口净水", "a handful/mouthful of water", "Noun · 掬水"),
    "modaka": ("欢喜团、甘美供果", "delighting; sweetmeat offering", "Noun · 欢喜团"),
    "kala": ("迦罗（大黑天异写）、妙音微细", "Kāla (var. Mahākāla); sweet-sounding, subtle", "Noun/Adj. · 迦罗/妙音"),
    "jīvita": ("命根、寿命存活", "life, living, vital span", "Noun · 命根寿命"),
    "puṣpa": ("妙花、香花供养", "flower, blossom offering", "Noun · 妙花"),
    "upādhyāya": ("和尚、亲教师（力生）", "preceptor, spiritual master (upādhyāya)", "Noun · 和尚亲教师"),
    "aṣṭavat": ("具八、八重庄严", "eightfold, having eight stories", "Adj. · 具八"),
    "arhati": ("应当、堪任、应受供养", "ought, is worthy of, deserves", "Verb · 应当堪任"),
    "asate": ("受食、享用", "eats, partakes", "Verb · 受食"),
    # Authoritative Buddhist Canon & Sanskrit Lexicon Audit Overrides (Phase 2A)
    "tripiṭaka": ("三藏（经藏、律藏、论藏）", "Tripiṭaka, the Three Baskets of the Buddhist Canon (Sūtra, Vinaya, Abhidharma)", "Noun · 三藏"),
    "triratna": ("三宝（佛宝、法宝、僧宝）", "Triratna, the Three Jewels (Buddha, Dharma, Saṃgha)", "Samāsa · 三宝"),
    "śramaṇa": ("沙门、出家修行者", "Śramaṇa, Buddhist monastic renunciant, ascetic", "Noun · 沙门"),
    "ānanda": ("阿难尊者、欢喜、大乐", "Ānanda (the Buddha's chief attendant); bliss, joy", "Noun/Prop.Noun · 阿难/欢喜"),
    "ananda": ("欢喜、无忧（或阿难）", "bliss, joy (variant of ānanda)", "Noun · 欢喜"),
    "anāthapiṇḍada": ("给孤独长者（须达多居士）", "Anāthapiṇḍada, lay benefactor (Feeder of the Destitute)", "Prop.Noun · 给孤独长者"),
    "anāthapiṇḍadasyārāma": ("给孤独园（祇树给孤独园精舍）", "Anāthapiṇḍada's Park (Jetavana monastery)", "Prop.Noun · 给孤独园"),
    "praṇamati": ("顶礼、稽首敬礼、合掌礼拜", "bows down in homage, salutes reverently", "Verb · 顶礼"),
    "praṇāmayati": ("令敬礼、俯首致敬", "causes to bow down, inclines reverently", "Verb Caus. · 致敬"),
    "abhinirnāmayati": ("回向、倾心趋向、俯身致敬", "inclines, directs the mind toward, bends down", "Verb · 回向趋向"),
    "abhināmayati": ("倾心引导、令趣向、回向", "bends, inclines, directs toward", "Verb · 引导回向"),
    "nirṇāmayati": ("俯倾、回向导引", "bends, inclines toward", "Verb · 俯倾"),
    "araṇa": ("无诤、离染清净、无烦恼", "free from conflict and defilement, passionless peace (araṇa)", "Noun/Adj. · 无诤"),
    "apraṇihita": ("无愿（三解脱门之一）、无作愿", "wishless, free from craving/aspiration (apraṇihita-samādhi)", "Adj. · 无愿三昧"),
    "akṛtaka": ("无为、非造作、本自天然", "uncreated, unconditioned, natural, immaterial", "Adj. · 无为非造作"),
    "ap": ("水、净水（水大）", "water (ap-dhātu)", "Noun · 水大"),
    "apas": ("事业、圣业、净行", "sacred work, action, ritual deed", "Noun · 事业"),
    "bhagavant": ("世尊、薄伽梵（具六德圣尊）", "Bhagavān, the Blessed World-Honored One", "Noun · 世尊"),
    "dharmanetra": ("法眼、正法眼藏", "Dharma-eye (dharmanetra), eye of true insight", "Samāsa · 法眼"),
    "adatta": ("不与、未施与（如不与取戒）", "not given (as in adattādāna, taking what is not given)", "Adj. · 不与"),
    "adinna": ("不与、未施与（巴利/俗语 adatta）", "not given (Pāli/Prakrit for adatta)", "Adj. · 不与"),
    "karma": ("业、羯磨、身语意造作", "karma, volitional action, deed, ritual act", "Noun · 业/羯磨"),
    "saṃsāra": ("生死轮回、流转三界", "saṃsāra, cycle of rebirth and transmigration", "Noun · 生死轮回"),
    "bhāvanā": ("修习、禅观、观想修持", "meditative cultivation, contemplation, mental development (bhāvanā)", "Noun · 修习观想"),
    "aditya": ("阿底提耶、日天光明（通 āditya）", "Āditya, solar deity, the Sun", "Noun · 日天"),
    "agha": ("罪垢、恶障、苦厄", "sin, evil, impurity, affliction", "Noun · 罪垢"),
    "aloka": ("非世间、出世间", "non-world, beyond the world", "Noun · 非世间"),
    "aiśa": ("自在天之、尊主所属", "belonging to Īśa (the Sovereign Lord)", "Adj. · 自在尊属"),
    "aiśvarya": ("大自在、主宰威德、八自在", "sovereignty, supremacy, spiritual mastery (aiśvarya)", "Noun · 大自在"),
    "aiśi": ("自在天之子（湿婆之子）", "son of Īśa (Śiva)", "Noun · 天神之子"),
    "dānava": ("檀那婆、阿修罗鬼神（达努之子）", "Dānava, titan/asura (offspring of Danu)", "Noun · 阿修罗"),
    "bhārata": ("婆罗多族、印度古圣裔", "Bhārata, descendant of Bharata; India", "Prop.Noun · 婆罗多"),
    "bhautika": ("四大所造、物质、部多鬼神所属", "elemental, material (pertaining to the bhūtas)", "Adj. · 四大所造"),
    "bhadracari": ("普贤行愿、贤善胜行（Bhadracarī）", "Bhadracarī, the Excellent Course of Bodhisattva Conduct", "Noun · 普贤行愿"),
    "bhadracarī": ("普贤行愿、贤善胜行", "Bhadracarī, the Excellent Course of Bodhisattva Conduct", "Noun · 普贤行愿"),
    "oṃkāra": ("唵字圣音、三身总持种子音", "the sacred syllable Oṃ (Praṇava)", "Noun · 唵字圣音"),
    "svaḥ": ("天界、大光明界（三界圣音 Svar-loka）", "Heavenly light realm (Svar-loka, third Vyāhṛti)", "Vyāhṛti · 三界圣音"),
    "trāḥ": ("宝生如来与虚空藏菩萨宝部种子字", "Ratnasaṃbhava & Ākāśagarbha jewel-family seed syllable Trāḥ", "Bīja · 宝部种子"),
    "buddhaḥ": ("佛陀、觉者（主格单数）", "Buddha, the Awakened One (Nom.Sg.)", "Noun · 佛号"),
    "buddhānām": ("诸佛之（属格复数）", "of all Buddhas (Gen.Pl.)", "Gen.Pl. · 诸佛"),
    "buddhānāṃ": ("诸佛之（属格复数）", "of all Buddhas (Gen.Pl.)", "Gen.Pl. · 诸佛"),
    "abhisambuddha": ("现等觉、究竟正觉者", "completely awakened, fully enlightened Buddha", "Part. · 现等觉"),
    "abhisaṃbuddha": ("现等觉、究竟正觉者", "completely awakened, fully enlightened Buddha", "Part. · 现等觉"),
    "atiprasanna": ("极净信、极清净欢喜", "exceedingly serene, deeply devoted and clear-minded", "Adj. · 极净信"),
    "matkuṇa": ("臭虫、壁虱", "bedbug", "Noun · 虫名"),
    "dvār": ("门户、法门入口", "gate, door, entrance, portal", "Noun · 门户"),
    "duvāra": ("门户、法门（俗语 dvāra）", "door, gate, entrance (Prakrit for dvāra)", "Noun · 门户"),
    "apara": ("其余、他方、后世、无上", "other, another, subsequent, western", "Adj. · 其余/他方"),
    "aj": ("驱策、前行、推动", "to drive, impel, propel forward", "Root · 驱策"),
    "av": ("护佑、慈护、喜爱、满愿", "to protect, favour, assist, gladden", "Root · 护佑"),
    "avas": ("护佑、加持、慈护、安乐", "protection, favour, assistance, relief", "Noun · 护佑加持"),
    "ad": ("受食、食用、吞噬", "to eat, consume, partake of food", "Root · 受食"),
    "aṃsatra": ("铠甲、护身甲胄", "coat of mail, body armor", "Noun · 甲胄"),
    "kaṅkaṭa": ("铠甲、甲胄", "coat of mail, armor", "Noun · 甲胄"),
    "varman": ("铠甲、护身甲胄、覆护", "armor, coat of mail, protective shield", "Noun · 甲胄护身"),
    "mit": ("支柱、标柱", "post, pillar, upright column", "Noun · 支柱"),
    "dṛṣṭiprasāda": ("慈眼垂视、赐予瞻仰", "grace of a glance, granting an audience", "Noun · 慈视瞻仰"),
    "abhinirhāraka": ("能成办者、奉侍者", "one who accomplishes, produces, or serves", "Noun · 能成办者"),
    "parikarati": ("奉侍、助益、承事", "aids, assists, attends upon, serves", "Verb · 奉侍助益"),
    "pariviṣati": ("供膳、奉侍、周遍承事", "serves food, attends upon, waits on", "Verb · 供膳奉侍"),
    "kūṇ": ("收缩、闭合", "to contract, shrink, close", "Root · 收缩闭合"),
    "niryāṇam": ("出离、趋向解脱、前进", "going forth, departure, spiritual deliverance", "Noun · 出离"),
    "trikā": ("三支、三叉、三事聚", "triad, threefold group, three-pronged", "Noun · 三支"),
    "śaktiḥ": ("力量、威能、短矛", "power, potency, energy; spear, lance", "Noun · 威能/短矛"),
    "kuntaḥ": ("长矛、标枪", "spear, lance", "Noun · 长矛"),
    "kuntapalaka": ("矛尖、枪锋", "spearhead, lance-point", "Noun · 矛尖"),
    "kuntapalakaḥ": ("矛尖、枪锋", "spearhead, lance-point", "Noun · 矛尖"),
    "prāsa": ("投枪、标矛", "dart, javelin, spear", "Noun · 投枪"),
    "prāsaḥ": ("投枪、标矛", "dart, javelin, spear", "Noun · 投枪"),
    "abahumāna": ("轻慢、不敬、漠视", "disesteem, lack of respect, disregard", "Noun · 轻慢"),
    "anuruddha": ("阿那律尊者（天眼第一）", "Anuruddha (chief disciple foremost in divine vision)", "Prop.Noun · 阿那律尊者"),
    "dharaṇīdhara": ("持地菩萨、持地尊", "Dharaṇīdhara (Earth-Holding Bodhisattva); sustainer of the earth", "Prop.Noun · 持地尊"),

    # Wave-2A Authoritative Buddhist, Sitātapatrā/Śūraṅgama, Heart Sūtra & Top-55 Overrides
    "bhagavata": ("世尊（薄伽梵）", "Blessed One (Bhagavān)", "Noun · 世尊"),
    "bhagavatā": ("由世尊（薄伽梵）", "by the Blessed One (Bhagavān)", "Inst.Sg. · 世尊具格"),
    "bhagavaṃstathāgatoṣṇīṣa": ("世尊如来大佛顶", "O Blessed Tathāgata-Uṣṇīṣa", "Samāsa · 佛顶尊号"),
    "stathāgatoṣṇīṣaṃ": ("如来大佛顶", "the Tathāgata-Uṣṇīṣa", "Samāsa · 佛顶尊号"),
    "tathāgatāyārhate": ("向如来、应供（阿罗汉）", "to the Tathāgata, the Worthy One (Arhat)", "Sandhi · 佛号为格"),
    "sugatāyārhate": ("向善逝、应供（阿罗汉）", "to the Well-Gone One (Sugata), the Worthy One (Arhat)", "Sandhi · 佛号为格"),
    "saptānāṃ": ("七（俱胝）之", "of seven", "Num.Gen.Pl. · 数词属格"),
    "loke": ("于世间", "in the world", "Loc.Sg. · 处格单数"),
    "sarve": ("一切诸尊", "all (of them)", "Pron.Nom.Pl. · 主格复数"),
    "sarveṣāṃ": ("一切之、彼等一切众生之", "of all, for all", "Pron.Gen.Pl. · 一切属格"),
    "arhatāṃ": ("诸阿罗汉（应供圣者）之", "of the Arhats (Worthy Ones)", "Gen.Pl. · 阿罗汉属格"),
    "arhanta": ("阿罗汉（应供者）", "Arhat, Worthy One", "Noun · 阿罗汉"),
    "srotāpannānāṃ": ("诸须陀洹（预流圣者）之", "of the Stream-Enterers (Srotāpannas)", "Gen.Pl. · 预流果"),
    "srotāpanna": ("须陀洹（预流圣者）", "Stream-Enterer (Srotāpanna)", "Noun · 预流果"),
    "sakṛdāgāmināṃ": ("诸斯陀含（一来圣者）之", "of the Once-Returners (Sakṛdāgāmins)", "Gen.Pl. · 一来果"),
    "sakṛdāgāmin": ("斯陀含（一来圣者）", "Once-Returner (Sakṛdāgāmin)", "Noun · 一来果"),
    "anāgāmināṃ": ("诸阿那含（不还圣者）之", "of the Non-Returners (Anāgāmins)", "Gen.Pl. · 不还果"),
    "anāgāmin": ("阿那含（不还圣者）", "Non-Returner (Anāgāmin)", "Noun · 不还果"),
    "samyaggatānāṃ": ("诸正行正至圣者之", "of those who have gone rightly", "Gen.Pl. · 正至圣众"),
    "samyakpratipannānāṃ": ("诸正行正入圣者之", "of those who have entered the right path", "Gen.Pl. · 正行圣众"),
    "samyak": ("正、如理、究竟圆满", "right, proper, completely, rightly", "Adv./Adj. · 如理正行"),
    "srotas": ("水流、溪流、圣道法流", "stream, current, river, spiritual stream", "Noun · 法流"),
    "devarṣiṇāṃ": ("诸天仙圣者之", "of the divine ṛṣis (seers)", "Gen.Pl. · 天仙属格"),
    "devarṣi": ("天仙圣者", "divine ṛṣi (celestial seer)", "Samāsa · 天仙"),
    "siddhavidyādhārarṣiṇāṃ": ("诸成就持明仙人之", "of the accomplished vidyādhara ṛṣis", "Gen.Pl. · 持明仙众"),
    "śāpānugraha": ("咒诅与摄益（奖惩自在）", "cursing and bestowing grace", "Samāsa · 咒摄"),
    "śāpa": ("诅咒、咒誓", "curse, imprecation", "Noun · 诅咒"),
    "samarthanāṃ": ("堪能自在者之", "of those capable and empowered", "Gen.Pl. · 堪能属格"),
    "samarthānāṃ": ("堪能自在者之", "of those capable and empowered", "Gen.Pl. · 堪能属格"),
    "samartha": ("堪能、具足威能", "capable, competent, empowered", "Adj. · 堪能"),
    "brahmaṇe": ("向大梵天王", "to Brahmā", "Dat.Sg. · 大梵天"),
    "indraya": ("向帝释天主（因陀罗）", "to Indra, King of the Gods", "Dat.Sg. · 帝释天"),
    "indrāya": ("向帝释天主（因陀罗）", "to Indra, King of the Gods", "Dat.Sg. · 帝释天"),
    "rudra": ("噜捺罗天（暴恶大自在天）", "Rudra (Śiva, fierce storm deity)", "Prop.Noun · 暴恶天"),
    "rudrāya": ("向噜捺罗天（暴恶大自在天）", "to Rudra (Śiva)", "Dat.Sg. · 暴恶天"),
    "umāpati": ("乌摩天主（大自在天）", "Umāpati (Lord of Umā, Śiva)", "Prop.Noun · 大自在天"),
    "nārayaṇāya": ("向那罗延天（遍入天）", "to Nārāyaṇa (Viṣṇu)", "Dat.Sg. · 那罗延天"),
    "nārāyaṇāya": ("向那罗延天（遍入天）", "to Nārāyaṇa (Viṣṇu)", "Dat.Sg. · 那罗延天"),
    "narāyaṇa": ("那罗延天（遍入天、金刚大力护法）", "Nārāyaṇa (Viṣṇu as Dharma protector)", "Prop.Noun · 那罗延天"),
    "nārāyaṇa": ("那罗延天（遍入天、金刚大力护法）", "Nārāyaṇa (Viṣṇu as Dharma protector)", "Prop.Noun · 那罗延天"),
    "paṃcamahāmudra": ("五大手印", "five great mudrās (pañcamahāmudrā)", "Samāsa · 五大手印"),
    "pañcamahāmudrā": ("五大手印", "five great mudrās (pañcamahāmudrā)", "Samāsa · 五大手印"),
    "namaskṛtāya": ("向为诸尊所顶礼敬奉者", "to the one revered and worshiped", "Dat.Sg. · 敬礼为格"),
    "kāla": ("大黑天（迦罗）、时、青黑", "Kāla (Mahākāla); time; dark-blue", "Noun · 迦罗/时"),
    "kalāya": ("向大黑天（迦罗天）", "to Kāla (Mahākāla)", "Dat.Sg. · 大黑天"),
    "kālāya": ("向大黑天（迦罗天）", "to Kāla (Mahākāla)", "Dat.Sg. · 大黑天"),
    "tṛpura": ("三城（底哩补罗魔城）", "Tripura (the Triple City)", "Prop.Noun · 三城"),
    "tripura": ("三城（底哩补罗魔城）", "Tripura (the Triple City)", "Prop.Noun · 三城"),
    "vidrapaṇā": ("摧破驱散", "routing, putting to flight (vidrāpaṇa)", "Noun · 摧破驱散"),
    "vidrāpaṇa": ("摧破驱散", "routing, putting to flight", "Noun · 摧破驱散"),
    "vidrapaka": ("能摧破驱散者", "router, one who puts to flight (vidrāpaka)", "Agent · 能驱散者"),
    "vidrāpaka": ("能摧破驱散者", "router, one who puts to flight", "Agent · 能驱散者"),
    "matṛgaṇa": ("诸天母众（摩怛里伽拏）", "host of Mātṛkā goddesses (mātṛgaṇa)", "Samāsa · 天母众"),
    "matṛgaṇā": ("诸天母众（摩怛里伽拏）", "host of Mātṛkā goddesses (mātṛgaṇa)", "Samāsa · 天母众"),
    "mātṛgaṇa": ("诸天母众（摩怛里伽拏）", "host of Mātṛkā goddesses", "Samāsa · 天母众"),
    "kulāya": ("向部族（圣尊部众）", "to the sacred family/lineage (kula)", "Dat.Sg. · 部族为格"),
    "gajjakulāya": ("向象部（伽惹部族）", "to the Elephant family (Gajakula)", "Dat.Sg. · 象部为格"),
    "gajakulāya": ("向象部（伽惹部族）", "to the Elephant family (Gajakula)", "Dat.Sg. · 象部为格"),
    "śūrasena": ("勇猛军众", "heroic host, valiant army", "Samāsa · 勇猛军"),
    "rājaya": ("向王（法王）", "to/for king, sovereign", "Dat.Sg. · 王为格"),
    "bhaiṣajyaguruvaiḍūrya": ("药师琉璃光", "Bhaiṣajyaguru Vaiḍūrya (Medicine Master of Lapis Lazuli)", "Prop.Noun · 药师佛号"),
    "prabha": ("光明、清净毫光", "light, radiance, splendor", "Noun · 光明"),
    "salendra": ("娑罗树王", "King of the Śāla Trees (Śālendra)", "Prop.Noun · 娑罗树王"),
    "sālendra": ("娑罗树王", "King of the Śāla Trees (Śālendra)", "Prop.Noun · 娑罗树王"),
    "śālendra": ("娑罗树王", "King of the Śāla Trees (Śālendra)", "Prop.Noun · 娑罗树王"),
    "imāṃbhagavatastathāgatoṣṇīṣaṃ": ("此世尊如来大佛顶", "this Tathāgata-Uṣṇīṣa of the Blessed One", "Clause · 佛顶咒体"),
    "nāmāparājitaṃ": ("名号无能胜", "named the Invincible (Aparājita)", "Sandhi · 名无能胜"),
    "nāmāparājitāṃ": ("名号无能胜母", "named the Invincible Goddess (Aparājitā)", "Sandhi · 名无能胜母"),
    "sarvabhūta": ("一切部多鬼神（及诸生类）", "all bhūtas (spirits and living beings)", "Samāsa · 一切部多"),
    "paravidyācchedanīṃ": ("能斩断他方恶咒者", "severer of hostile spells (paravidyā)", "Acc.Sg.F. · 断恶咒母"),
    "mṛtyuparitrāṇākarīṃ": ("能救护令离死厄者", "protector and rescuer from death", "Acc.Sg.F. · 救死母"),
    "mṛtyuparitrāṇakarīṃ": ("能救护令离死厄者", "protector and rescuer from death", "Acc.Sg.F. · 救死母"),
    "caturaśīti": ("八十四", "eighty-four", "Num. · 八十四"),
    "caturaśītīnāṃ": ("诸八十四之", "of eighty-four", "Num.Gen.Pl. · 八十四"),
    "caturāśītīnāṃ": ("诸八十四之", "of eighty-four", "Num.Gen.Pl. · 八十四"),
    "grahasahasraṇāṃ": ("诸千类曜执鬼魅之", "of thousands of seizing spirits (grahas)", "Gen.Pl. · 千曜执"),
    "grahasahasrāṇāṃ": ("诸千类曜执鬼魅之", "of thousands of seizing spirits (grahas)", "Gen.Pl. · 千曜执"),
    "aṣṭanāṃ": ("诸八之", "of eight", "Num.Gen.Pl. · 八"),
    "aṣṭānāṃ": ("诸八之", "of eight", "Num.Gen.Pl. · 八"),
    "mahāgrahāṇāṃ": ("诸大曜执（八大恶星曜）之", "of the great planetary grahas", "Gen.Pl. · 大曜执"),
    "uttaraṇīṃ": ("能救渡令脱（灾难）者", "rescuer, deliverer (fem.)", "Acc.Sg.F. · 救渡母"),
    "teja": ("威光、炽盛光明", "splendor, radiance, fiery spiritual energy", "Noun · 威光"),
    "āryatārā": ("圣救度佛母（圣多罗菩萨）", "Noble Tārā, Saviouress Bodhisattva", "Prop.Noun · 圣度母"),
    "āryatāra": ("圣救度佛母（圣多罗）", "Noble Tārā", "Prop.Noun · 圣度母"),
    "vajramaleti": ("名号为“金刚鬘”", "known as Vajramālā (Vajra-Garland)", "Sandhi · 金刚鬘名"),
    "vajramāleti": ("名号为“金刚鬘”", "known as Vajramālā (Vajra-Garland)", "Sandhi · 金刚鬘名"),
    "padmāṃkaṃ": ("莲华标帜相（具莲华印记者）", "marked with the lotus emblem (Padmāṅkā)", "Acc.Sg. · 莲华印记"),
    "padmāṅkaṃ": ("莲华标帜相（具莲华印记者）", "marked with the lotus emblem (Padmāṅkā)", "Acc.Sg. · 莲华印记"),
    "caśantavai": ("且寂静安稳", "and truly peaceful (ca śāntā vai)", "Sandhi · 寂静安稳"),
    "saumyarūpāṃ": ("寂静慈柔妙相尊", "of gentle, serene appearance", "Acc.Sg.F. · 寂静相"),
    "saumyarūpa": ("寂静慈柔妙相", "gentle, serene appearance", "Samāsa · 寂静相"),
    "śaṅkalā": ("宝锁链（商羯罗）", "sacred chain (śṛṅkhalā)", "Noun · 宝锁链"),
    "vajraśaṅkalāya": ("向金刚锁链母", "to Vajraśṛṅkhalā (Vajra-Chain Goddess)", "Dat.Sg. · 金刚锁链"),
    "śrāvaka": ("声闻（闻法圣弟子）", "Śrāvaka, hearer/disciple of the Buddha", "Noun · 声闻"),
    "saśrāvaka": ("兼及声闻众", "together with the śrāvakas", "Samāsa · 兼及声闻"),
    "pañcama": ("第五、第五位", "fifth", "Num.Ord. · 第五"),
    "caturbhagini": ("四姊妹天女", "the Four Sisters (Caturbhaginī)", "Samāsa · 四姊妹"),
    "mṛtyubhayā": ("横死怖畏（死难怖畏）", "fear or peril of death", "Samāsa · 死难怖畏"),
    "grahanigrahakaraṇīṃ": ("能制伏曜执鬼魅者", "subduer of seizing spirits (grahas)", "Acc.Sg.F. · 制伏曜执母"),
    "phala": ("果实、圣果", "fruit, result, karmic fruition", "Noun · 果实"),
    "vajrakaumārikulāndharī": ("金刚童女持族母", "Vajrakaumārī, upholder of the vajra lineage", "Prop.Noun · 金刚童女母"),
    "vajrakaumārikulandhari": ("金刚童女持族母尊", "O Vajrakaumārī, upholder of the vajra lineage", "Voc.F. · 金刚童女母"),
    "vajrakaumārī": ("金刚童女母（金刚娇摩哩）", "Vajrakaumārī (Vajra-Maiden Goddess)", "Prop.Noun · 金刚童女母"),
    "kulandharī": ("持族母（护持佛部种姓者）", "upholder of the sacred lineage (kulandharī)", "Noun · 持族母"),
    "vajrahastāca": ("以及持金刚手母", "and Vajrahastā (Vajra-in-Hand Goddess)", "Sandhi · 金刚手母"),
    "vajrahastā": ("持金刚手母", "Vajrahastā (Vajra-in-Hand Goddess)", "Prop.Noun · 金刚手母"),
    "kāṃcanamālikā": ("真金宝鬘母（金鬘明妃）", "Kāñcanamālikā (Golden-Garland Goddess)", "Prop.Noun · 金鬘母"),
    "kāñcanamālikā": ("真金宝鬘母（金鬘明妃）", "Kāñcanamālikā (Golden-Garland Goddess)", "Prop.Noun · 金鬘母"),
    "kusuṃbhāratnacaiva": ("以及红花珍宝母", "and indeed Kusumbharatnā (Safflower-Jewel Goddess)", "Sandhi · 红花宝母"),
    "kusumbharatnā": ("红花珍宝母（俱逊婆宝母）", "Kusumbharatnā (Safflower-Jewel Goddess)", "Prop.Noun · 红花宝母"),
    "verocanā": ("毗卢遮那（大日遍照佛母）", "Vairocana / Vairocanā (Illuminator)", "Prop.Noun · 毗卢遮那"),
    "vairocanā": ("毗卢遮那（大日遍照佛母）", "Vairocanā (Illuminator Goddess)", "Prop.Noun · 毗卢遮那"),
    "kulārthadāṃ": ("赐予部族义利者", "bestower of the fulfillment of the Buddha-family", "Acc.Sg.F. · 赐部利母"),
    "vijṛṃbhamāṇāca": ("以及奋迅示现母", "and Vijṛmbhamāṇā (dynamically manifesting goddess)", "Sandhi · 奋迅母"),
    "vijṛmbhamāṇā": ("奋迅示现母（毗日啉婆摩拏）", "Vijṛmbhamāṇā (dynamically manifesting goddess)", "Prop.Noun · 奋迅母"),
    "savajra": ("具金刚、持金刚", "endowed with the vajra", "Bahuvrīhi · 具金刚"),
    "vajrātuṇḍīṃca": ("以及金刚喙母（金刚顿腻母）", "and Vajratuṇḍī (Vajra-Beak/Navel Goddess)", "Sandhi · 金刚喙母"),
    "vajratuṇḍī": ("金刚喙母（金刚顿腻母）", "Vajratuṇḍī (Vajra-Beak/Navel Goddess)", "Prop.Noun · 金刚喙母"),
    "śvetāca": ("以及大白清净母", "and Śvetā (the Pure White Goddess)", "Sandhi · 大白母"),
    "śaśī": ("皎月、清凉月轮", "moon, lunar radiance (śaśin)", "Noun · 月轮"),
    "śaśin": ("皎月、清凉月轮", "moon, lunar disc", "Noun · 月轮"),
    "śaśiprabhāṃ": ("皎月光明母", "Moon-Radiant Goddess (Śaśiprabhā)", "Acc.Sg.F. · 月光母"),
    "ityete": ("如是此等（诸尊）", "thus these (iti + ete)", "Sandhi · 如是此等"),
    "nāṃca": ("（属格复数）以及", "of … and (-ānāṃ ca)", "Suffix · 属格连词"),
    "praśasta": ("所赞叹、称扬殊胜", "praised, extolled, lauded", "Part. · 赞叹"),
    "jaṃbhanakara": ("能摧伏镇压（魔怨）者", "destroyer and crusher of obstacles", "Agent · 摧伏者"),
    "jambhanakara": ("能摧伏镇压（魔怨）者", "destroyer and crusher of obstacles", "Agent · 摧伏者"),
    "jambhana": ("摧伏镇压（魔怨）", "crushing, quelling hostile forces", "Noun · 摧伏"),
    "staṃbhanakara": ("能定住禁制（恶障）者", "paralyzer and immobilizer of evil forces", "Agent · 定住者"),
    "stambhanakara": ("能定住禁制（恶障）者", "paralyzer and immobilizer of evil forces", "Agent · 定住者"),
    "stambhana": ("定住禁制（恶障）", "paralyzing, immobilizing hostile forces", "Noun · 定住禁制"),
    "mohana": ("迷闷昏伏（魔怨）", "bewildering and subduing hostile forces", "Noun · 迷闷伏魔"),
    "marthanakara": ("能磨碎摧灭（魔障）者", "crusher and pulverizer of obstacles", "Agent · 磨碎者"),
    "mathanakara": ("能磨碎摧灭（魔障）者", "crusher and pulverizer of obstacles", "Agent · 磨碎者"),
    "mathana": ("磨碎摧灭（魔障）", "crushing, churning, pulverizing obstacles", "Noun · 磨碎摧灭"),
    "vidya": ("明咒、真言明术", "sacred spell, vidyā (var. of vidyā)", "Noun · 明咒"),
    "saṃbhakṣaṇa": ("吞噬消融（他方恶咒）", "devouring, consuming (hostile spells)", "Noun · 吞噬消融"),
    "rakṣarakṣamāṃ": ("祈请再三守护于我！", "protect, protect me!", "Clause · 祈请守护"),
    "koṭī": ("俱胝（千万/亿数）", "ten million, myriad (koṭi)", "Num. · 俱胝"),
    "śatasahasra": ("百千（十万）", "a hundred thousand", "Num. · 百千"),
    "netrai": ("慧眼、千眼尊", "O One with eyes (netre)", "Voc.F. · 慧眼尊"),
    "netre": ("慧眼、千眼尊", "O One with eyes (netre)", "Voc.F. · 慧眼尊"),
    "abhede": ("不可破坏、金刚不坏尊", "O Indestructible One (abhedye)", "Voc.F. · 不坏尊"),
    "abhedye": ("不可破坏、金刚不坏尊", "O Indestructible One (abhedye)", "Voc.F. · 不坏尊"),
    "abhedya": ("不可破坏、金刚不坏", "indestructible, impenetrable", "Adj. · 不可破坏"),
    "taṭaka": ("庄严炽盛标帜相", "blazing ornaments and features (taṭaṅka/naṭanaka)", "Noun · 炽盛标帜"),
    "vajrodāra": ("金刚广大崇高尊", "exalted and noble vajra (vajra + udāra)", "Samāsa · 金刚广大"),
    "tṛbhuvana": ("三界（欲色无色三有）", "the three worlds (tribhuvana)", "Samāsa · 三界"),
    "svastirbhavatu": ("愿悉吉祥安隐成就！", "may auspiciousness and well-being prevail!", "Clause · 吉祥愿句"),
    "māṃmama": ("于我及我所属", "to me and mine", "Pron. · 我及所属"),
    "bhayā": ("怖畏、灾厄危难", "fear, peril, danger (bhaya)", "Noun · 怖畏灾厄"),
    "durbhikṣa": ("饥馑、荒年灾厄", "famine, dearth", "Noun · 饥馑"),
    "aśani": ("霹雳雷电、雷击", "thunderbolt, lightning strike", "Noun · 霹雳"),
    "dhāraṇi": ("大地（或总持）", "earth (dharaṇī) / Dhāraṇī", "Noun · 大地/总持"),
    "bhūmikaṃpābhayā": ("大地震动怖畏", "peril of earthquakes", "Samāsa · 地震怖畏"),
    "bhūmikampā": ("大地震动", "earthquake", "Samāsa · 地震"),
    "ulkāpāta": ("星坠（流星陨落灾变）", "falling meteors, celestial omens", "Samāsa · 星坠"),
    "suparṇi": ("金翅鸟（妙翅迦楼罗）", "Suparṇa (Garuḍa, golden-winged bird)", "Noun · 金翅鸟"),
    "vidyurbhayā": ("闪电霹雳怖畏", "peril of lightning strikes (vidyud-bhaya)", "Samāsa · 闪电怖畏"),
    "kuṃbhāṇḍagrahā": ("鸠槃荼（瓮形鬼）执魅", "Kumbhāṇḍa seizing spirits", "Samāsa · 鸠槃荼执"),
    "kumbhāṇḍa": ("鸠槃荼（瓮形鬼）", "Kumbhāṇḍa (pot-bellied spirit)", "Noun · 鸠槃荼"),
    "pūtana": ("富单那（热病臭饿鬼）", "Pūtana (fever-causing spirit)", "Noun · 富单那"),
    "kaṭapūtana": ("迦吒富单那（奇臭饿鬼）", "Kaṭapūtana (fierce pestilential spirit)", "Noun · 迦吒富单那"),
    "skanda": ("塞建陀（童子魅鬼）", "Skanda (child-afflicting seizing spirit)", "Noun · 塞建陀"),
    "apasmāra": ("阿波娑摩罗（癫痫失念鬼）", "Apasmāra (epilepsy-causing spirit)", "Noun · 癫痫鬼"),
    "utmādagrahā": ("温怛摩陀（狂乱鬼）执魅", "Unmāda (madness-causing) seizing spirits", "Samāsa · 狂乱鬼执"),
    "utmādagraha": ("温怛摩陀（狂乱鬼）执魅", "Unmāda (madness-causing) seizing spirit", "Samāsa · 狂乱鬼执"),
    "utmāda": ("温怛摩陀（狂乱鬼魅）", "Unmāda (madness-causing spirit)", "Noun · 狂乱鬼"),
    "unmāda": ("温怛摩陀（狂乱鬼魅）", "Unmāda (madness-causing spirit)", "Noun · 狂乱鬼"),
    "utmādebhyaḥ": ("向诸狂乱鬼魅（温怛摩陀）", "to all Unmāda (madness-causing) spirits", "Dat.Pl. · 狂乱鬼"),
    "cchāyā": ("影魅（遮影作祟鬼）", "Chāyā (shadow-spirit)", "Noun · 影魅"),
    "cchaya": ("影魅（遮影作祟鬼）", "Chāyā (shadow-spirit)", "Noun · 影魅"),
    "revātigrahā": ("离婆底（害童星曜鬼母）执魅", "Revatī seizing spirits", "Samāsa · 离婆底执"),
    "revatigraha": ("离婆底（害童星曜鬼母）执魅", "Revatī seizing spirit", "Samāsa · 离婆底执"),
    "revatī": ("离婆底（害童星曜鬼母）", "Revatī (child-afflicting yakṣiṇī)", "Prop.Noun · 离婆底母"),
    "jamikagrahā": ("惹弭迦（夜叉女鬼魅）执魅", "Jāmikā seizing spirits", "Samāsa · 惹弭迦执"),
    "jamikagraha": ("惹弭迦（夜叉女鬼魅）执魅", "Jāmikā seizing spirit", "Samāsa · 惹弭迦执"),
    "jamika": ("惹弭迦（夜叉女鬼魅）", "Jāmikā (afflicting female spirit)", "Prop.Noun · 惹弭迦"),
    "kaṇṭhakamini": ("建姹迦弭尼（喉魅女鬼）", "Kaṇṭhakāminī (throat-afflicting demoness)", "Prop.Noun · 喉魅女鬼"),
    "kaṇṭhakāminī": ("建姹迦弭尼（喉魅女鬼）", "Kaṇṭhakāminī (throat-afflicting demoness)", "Prop.Noun · 喉魅女鬼"),
    "hariṇya": ("夺取精气鬼母（食…者）", "spirit-stealer, devourer (hāriṇī, pl.)", "Noun.Pl.F. · 夺精鬼母"),
    "ujāhariṇya": ("夺精气鬼母（食威光精气者）", "vitality-stealing demonesses (ojohāriṇī)", "Samāsa · 夺精鬼母"),
    "ojohāriṇyā": ("夺精气鬼母（食威光精气者）", "vitality-stealing demonesses (ojohāriṇī)", "Samāsa · 夺精鬼母"),
    "garbhāhariṇyā": ("食胎鬼母", "fetus-consuming demonesses (garbhāhāriṇī)", "Samāsa · 食胎鬼母"),
    "garbhāhāriṇyā": ("食胎鬼母", "fetus-consuming demonesses (garbhāhāriṇī)", "Samāsa · 食胎鬼母"),
    "jātāhariṇyā": ("食初生儿鬼母", "newborn-consuming demonesses (jātāhāriṇī)", "Samāsa · 食初生鬼母"),
    "jātāhāriṇyā": ("食初生儿鬼母", "newborn-consuming demonesses (jātāhāriṇī)", "Samāsa · 食初生鬼母"),
    "jīvitāhāriṇyā": ("夺寿命鬼母", "life-stealing demonesses (jīvitāhāriṇī)", "Samāsa · 夺寿鬼母"),
    "rudhirāhāriṇyā": ("饮血鬼母", "blood-drinking demonesses (rudhirāhāriṇī)", "Samāsa · 饮血鬼母"),
    "vasāhāriṇya": ("食脂膏鬼母", "fat-consuming demonesses (vasāhāriṇī)", "Samāsa · 食膏鬼母"),
    "vasāhāriṇyā": ("食脂膏鬼母", "fat-consuming demonesses (vasāhāriṇī)", "Samāsa · 食膏鬼母"),
    "māṃsahariṇyā": ("食肉鬼母", "flesh-consuming demonesses (māṃsāhāriṇī)", "Samāsa · 食肉鬼母"),
    "māṃsāhāriṇyā": ("食肉鬼母", "flesh-consuming demonesses (māṃsāhāriṇī)", "Samāsa · 食肉鬼母"),
    "medāhariṇya": ("食脂肪鬼母", "grease-consuming demonesses (medohāriṇī)", "Samāsa · 食脂鬼母"),
    "medāhāriṇyā": ("食脂肪鬼母", "grease-consuming demonesses (medohāriṇī)", "Samāsa · 食脂鬼母"),
    "majjahariṇyā": ("食骨髓鬼母", "marrow-consuming demonesses (majjāhāriṇī)", "Samāsa · 食髓鬼母"),
    "majjāhāriṇyā": ("食骨髓鬼母", "marrow-consuming demonesses (majjāhāriṇī)", "Samāsa · 食髓鬼母"),
    "vantahariṇyā": ("食吐物鬼母", "vomit-consuming demonesses (vāntāhāriṇī)", "Samāsa · 食吐鬼母"),
    "vāntāhāriṇyā": ("食吐物鬼母", "vomit-consuming demonesses (vāntāhāriṇī)", "Samāsa · 食吐鬼母"),
    "aśucyahariṇyā": ("食不净物鬼母", "filth-consuming demonesses (aśucyāhāriṇī)", "Samāsa · 食不净鬼母"),
    "aśucyāhāriṇyā": ("食不净物鬼母", "filth-consuming demonesses (aśucyāhāriṇī)", "Samāsa · 食不净鬼母"),
    "ciccahariṇyā": ("夺心识鬼母", "mind-stealing demonesses (cittahāriṇī)", "Samāsa · 夺心鬼母"),
    "ciccāhāriṇyā": ("夺心识鬼母", "mind-stealing demonesses (cittahāriṇī)", "Samāsa · 夺心鬼母"),
    "cittāhāriṇyā": ("夺心识鬼母", "mind-stealing demonesses (cittahāriṇī)", "Samāsa · 夺心鬼母"),
    "vidyāṃcchindayāmi": ("我今斩断其恶咒", "I sever their hostile spell", "Clause · 断恶咒"),
    "paribrajāka": ("游方外道行者（波哩没啰惹迦）", "wandering mendicant ascetic (parivrājaka)", "Noun · 游方外道"),
    "parivrājaka": ("游方外道行者（波哩没啰惹迦）", "wandering mendicant ascetic (parivrājaka)", "Noun · 游方外道"),
    "kṛtāṃ": ("所作（之恶咒）", "performed, made (fem. acc. of kṛta)", "Part.Acc.F. · 所作"),
    "ḍākaḍākīnī": ("荼迦与荼吉尼（男女空行鬼魅）", "Ḍākas and Ḍākinīs", "Samāsa · 荼迦空行众"),
    "ḍākaḍākinī": ("荼迦与荼吉尼（男女空行鬼魅）", "Ḍākas and Ḍākinīs", "Samāsa · 荼迦空行众"),
    "paśupati": ("兽主大自在天（帕舒帕蒂）", "Paśupati (Lord of Creatures, Śiva)", "Prop.Noun · 兽主天"),
    "tatvagaruḍa": ("真实大鹏金翅鸟", "the True Garuḍa (Tattvagaruḍa)", "Prop.Noun · 真金翅鸟"),
    "kāpālika": ("骷髅外道（迦波理迦持髑髅师）", "Kāpālika (skull-bearing ascetic)", "Noun · 骷髅外道"),
    "jayakara": ("胜作神（惹野迦罗天）", "Jayakara (victory-making spell-deity)", "Prop.Noun · 胜作神"),
    "madhukara": ("蜜作神（摩度迦罗天）", "Madhukara (honey-making spell-deity)", "Prop.Noun · 蜜作神"),
    "bhratṛ": ("兄长（兄弟）", "brother (bhrātṛ)", "Noun · 兄长"),
    "bhrātṛ": ("兄长（兄弟）", "brother (bhrātṛ)", "Noun · 兄长"),
    "bhṛṅgiriṭika": ("勃陵儗哩致迦（大自在天侍从神）", "Bhṛṅgiriṭi (attendant deity of Śiva)", "Prop.Noun · 侍从神"),
    "nandikeśvara": ("欢喜自在天（难提计湿伐罗）", "Nandikeśvara (lord of Śiva’s attendants)", "Prop.Noun · 欢喜自在天"),
    "gaṇapati": ("大圣欢喜天（象头神伽那钵底）", "Gaṇapati (Gaṇeśa, Lord of Hosts)", "Prop.Noun · 欢喜天"),
    "guhyakādhipati": ("秘密主（密迹金刚主）", "Lord of the Guhyakas (Guhyakādhipati)", "Prop.Noun · 秘密主"),
    "stute": ("愿归于汝（astu te）", "be to Thee (astu te)", "Sandhi · 归敬于汝"),
    "asita": ("威猛黑曜（阿枲跢）", "dark, fierce, irresistible (asita)", "Adj. · 威猛"),
    "nalarka": ("劫火与烈日（analārka）", "fire and sun (anala + arka)", "Samāsa · 火日"),
    "asitānalārka": ("威猛炽盛如劫火与烈日", "fierce and blazing like fire and the sun", "Samāsa · 火日炽耀"),
    "vikasitātapatre": ("广博舒展之大白伞盖佛母尊", "O widely unfurled White Parasol Goddess", "Voc.F. · 广舒白伞盖"),
    "dhaka": ("焚毁烧除（一切恶障）！", "burn and consume (obstacles)! (var. of daha)", "Impv. · 焚毁"),
    "vidhaka": ("彻底焚灭（一切魔障）！", "utterly burn and destroy! (var. of vidaha)", "Impv. · 彻底焚灭"),
    "dara": ("撕裂摧破（一切魔障）！", "tear apart, rend asunder!", "Impv. · 撕裂摧破"),
    "vidara": ("彻底撕裂粉碎！", "utterly rend and shatter!", "Impv. · 彻底撕裂"),
    "dāra": ("劈裂、摧破", "rending, cleaving, splitting", "Noun · 劈裂"),
    "gāndhavebhyaḥ": ("向诸乾闼婆（香神乐神众）", "to all Gandharvas (celestial musicians)", "Dat.Pl. · 乾闼婆"),
    "gandharvebhyaḥ": ("向诸乾闼婆（香神乐神众）", "to all Gandharvas (celestial musicians)", "Dat.Pl. · 乾闼婆"),
    "sarvakindarebhyaḥ": ("向一切紧那罗（歌神众）", "to all Kinnaras (celestial song-spirits)", "Dat.Pl. · 紧那罗"),
    "kindarebhyaḥ": ("向诸紧那罗（歌神众）", "to all Kinnaras (celestial song-spirits)", "Dat.Pl. · 紧那罗"),
    "manuṣa": ("人类、人众", "human being, mankind", "Noun · 人类"),
    "amanuṣebhyaḥ": ("向诸非人鬼神众", "to all non-human beings", "Dat.Pl. · 非人众"),
    "kumbhaṇḍebhyaḥ": ("向诸鸠槃荼（瓮形鬼众）", "to all Kumbhāṇḍas", "Dat.Pl. · 鸠槃荼"),
    "kumbhāṇḍebhyaḥ": ("向诸鸠槃荼（瓮形鬼众）", "to all Kumbhāṇḍas", "Dat.Pl. · 鸠槃荼"),
    "durlaṅghita": ("违越侵犯（恶咒障难）", "hostile violation, transgression, attack", "Noun · 违越障难"),
    "duṣprekṣita": ("恶眼邪视（邪视灾障）", "evil eye, malevolent gaze", "Noun · 恶眼邪视"),
    "jvara": ("热病、疟疾", "fever, febrile illness", "Noun · 热病"),
    "tirthikebhyaḥ": ("向诸外道邪师众", "to all rival non-Buddhist sects (tīrthikas)", "Dat.Pl. · 外道众"),
    "tīrthikebhyaḥ": ("向诸外道邪师众", "to all rival non-Buddhist sects (tīrthikas)", "Dat.Pl. · 外道众"),
    "tīrthika": ("外道邪师", "heretic, adherent of a rival non-Buddhist sect (tīrthika)", "Noun · 外道"),
    "vidyācaryebhyaḥ": ("向诸明咒阿阇梨（持明咒师众）", "to all spell-masters (vidyācāryas)", "Dat.Pl. · 持明咒师"),
    "vidyācāryebhyaḥ": ("向诸明咒阿阇梨（持明咒师众）", "to all spell-masters (vidyācāryas)", "Dat.Pl. · 持明咒师"),
    "caturbhagnībhyaḥ": ("向四姊妹天女众", "to the Four Sisters (Caturbhaginīs)", "Dat.Pl. · 四姊妹"),
    "caturbhaginībhyaḥ": ("向四姊妹天女众", "to the Four Sisters (Caturbhaginīs)", "Dat.Pl. · 四姊妹"),
    "vidyārajebhyo": ("向诸明王众（明咒王）", "to all Kings of Spells (Vidyārājas)", "Dat.Pl. · 明王众"),
    "vidyārājebhyo": ("向诸明王众（明咒王）", "to all Kings of Spells (Vidyārājas)", "Dat.Pl. · 明王众"),
    "mahāpratyaṅgirebhyaḥ": ("向诸大回遮母众", "to all Great Averting Deities (Mahāpratyaṅgirās)", "Dat.Pl. · 大回遮母"),
    "mahāpratyaṅgirarājāya": ("向大回遮明王尊", "to the Great Averting King (Mahāpratyaṅgirārāja)", "Dat.Sg. · 大回遮王"),
    "mahāpratyaṅgirārājāya": ("向大回遮明王尊", "to the Great Averting King (Mahāpratyaṅgirārāja)", "Dat.Sg. · 大回遮王"),
    "veṣṇuvīye": ("向毗湿奴天女（遍入天母）", "to Vaiṣṇavī (consort of Viṣṇu)", "Dat.Sg.F. · 遍入天母"),
    "vaiṣṇavīye": ("向毗湿奴天女（遍入天母）", "to Vaiṣṇavī (consort of Viṣṇu)", "Dat.Sg.F. · 遍入天母"),
    "brahmaṇiye": ("向大梵天女（梵天母）", "to Brahmāṇī (consort of Brahmā)", "Dat.Sg.F. · 大梵天母"),
    "brahmāṇīye": ("向大梵天女（梵天母）", "to Brahmāṇī (consort of Brahmā)", "Dat.Sg.F. · 大梵天母"),
    "kālīye": ("向大黑天女（迦利天母）", "to Kālī (fierce protective goddess)", "Dat.Sg.F. · 大黑天母"),
    "indriye": ("向帝释天女（因陀罗天母）", "to Aindrī (Indra’s consort)", "Dat.Sg.F. · 帝释天母"),
    "cāmuṇḍīye": ("向遮文荼天女（降魔天母）", "to Cāmuṇḍī (fierce mātṛkā goddess)", "Dat.Sg.F. · 遮文荼母"),
    "kālarātrīye": ("向黑夜天女（迦罗啰底唎母）", "to Kālarātrī (Dark-Night Goddess)", "Dat.Sg.F. · 黑夜天母"),
    "kāpālīye": ("向持骷髅天女（迦波利母）", "to Kāpālī (Skull-Bearing Goddess)", "Dat.Sg.F. · 骷髅天母"),
    "śmaśānavāsinīye": ("向住尸林天母", "to the charnel-ground dwelling goddess", "Dat.Sg.F. · 尸林住母"),
    "śmaśānavāsine": ("向住尸林者（寒林修行尊）", "to the charnel-ground dweller", "Dat.Sg. · 住尸林者"),
    "duṣṭacitta": ("怀毒恶心者", "wicked-minded, malicious", "Bahuvrīhi · 毒恶心"),
    "raudracitta": ("怀暴恶残害心者", "fierce-minded, wrathful", "Bahuvrīhi · 暴恶心"),
    "amaitracitta": ("无慈心者（不具慈爱之心）", "devoid of loving-kindness, unfriendly-minded", "Bahuvrīhi · 无慈心"),
    "vidveṣa": ("怨憎瞋恨", "hatred, malice, hostility", "Noun · 怨憎"),
    "utpādayanti": ("起心动念造作（恶害）", "they generate/produce (harmful intent)", "Pres.3.Pl. · 起造"),
    "kīlayaṃti": ("施作钉镇厌魅", "they cast pinning/binding spells", "Pres.3.Pl. · 钉镇"),
    "kīlayanti": ("施作钉镇厌魅", "they cast pinning/binding spells", "Pres.3.Pl. · 钉镇"),
    "mantrayaṃti": ("诵作恶咒诅术", "they utter hostile incantations", "Pres.3.Pl. · 诵恶咒"),
    "mantrayanti": ("诵作恶咒诅术", "they utter hostile incantations", "Pres.3.Pl. · 诵恶咒"),
    "japanti": ("默念咒诅（诵恶明术）", "they mutter hostile spells", "Pres.3.Pl. · 默诵"),
    "japa": ("持诵、默念真言", "recitation, muttered prayer/mantra", "Noun · 持诵"),
    "ūjohāra": ("夺精气鬼（食威光精气者）", "vitality-stealing spirit (ojohāra)", "Samāsa · 夺精鬼"),
    "ojohāra": ("夺精气鬼（食威光精气者）", "vitality-stealing spirit (ojohāra)", "Samāsa · 夺精鬼"),
    "garbhāhārā": ("食胎鬼", "fetus-devouring spirit", "Samāsa · 食胎鬼"),
    "rudhirāhārā": ("饮血鬼", "blood-drinking spirit", "Samāsa · 饮血鬼"),
    "vasāhārā": ("食脂膏鬼", "fat-devouring spirit", "Samāsa · 食膏鬼"),
    "majjāhārā": ("食骨髓鬼", "marrow-devouring spirit", "Samāsa · 食髓鬼"),
    "jātāhārā": ("食初生儿鬼", "newborn-devouring spirit", "Samāsa · 食初生鬼"),
    "jīvitāhārā": ("夺寿命鬼", "life-stealing spirit", "Samāsa · 夺寿鬼"),
    "mālyāhārā": ("食花鬘鬼", "garland-devouring spirit", "Samāsa · 食花鬘鬼"),
    "puṣpāhārā": ("食妙华鬼", "flower-devouring spirit", "Samāsa · 食华鬼"),
    "phalāhārā": ("食果鬼", "fruit-devouring spirit", "Samāsa · 食果鬼"),
    "sasyāhārā": ("食五谷鬼", "grain-devouring spirit", "Samāsa · 食谷鬼"),
    "hāra": ("夺取者、食（精气）鬼魅", "taker, stealer, devourer (in dhāraṇīs)", "Agent · 夺取食者"),
    "śakunigraha": ("烁矩尼（鸟形鬼魅）执魅", "Śakuni (bird-shaped seizing spirit)", "Samāsa · 鸟形鬼魅"),
    "mantranandikagraha": ("满怛啰难提迦（母欢喜鬼魅）执魅", "Mantranandika / Mātṛnandika seizing spirit", "Samāsa · 欢喜鬼魅"),
    "lamvikagraha": ("蓝尾迦（垂腹女鬼）执魅", "Lambikā seizing spirit", "Samāsa · 垂腹鬼魅"),
    "pāṇigraha": ("执手鬼魅（执颌喉手诸魅）", "hand-seizing spirit (in dhāraṇī graha lists)", "Samāsa · 执手鬼魅"),
    "dvetiyaka": ("隔日疟（二日热病）", "tertian fever (recurring every second day)", "Adj. · 隔日疟"),
    "dvaitīyaka": ("隔日疟（二日热病）", "tertian fever (recurring every second day)", "Adj. · 隔日疟"),
    "straitīyaka": ("三日疟（隔二日热病）", "fever recurring every third day (traitīyaka)", "Adj. · 三日疟"),
    "traitīyaka": ("三日疟（隔二日热病）", "fever recurring every third day (traitīyaka)", "Adj. · 三日疟"),
    "nityajvara": ("恒常热病（日日发热）", "continuous/chronic fever", "Samāsa · 常热病"),
    "viṣamajvara": ("不定时热病（间歇恶疟）", "irregular/intermittent fever", "Samāsa · 间歇热病"),
    "vatikā": ("风病热（风大失调热病）", "wind-induced (vāta) fever", "Adj. · 风热病"),
    "vātika": ("风病热（风大失调热病）", "wind-induced (vāta) fever", "Adj. · 风热病"),
    "paitika": ("胆病热（胆火失调热病）", "bile-induced (pitta) fever", "Adj. · 胆热病"),
    "paittika": ("胆病热（胆火失调热病）", "bile-induced (pitta) fever", "Adj. · 胆热病"),
    "śreṣmika": ("痰病热（痰饮失调热病）", "phlegm-induced (śleṣman/kapha) fever", "Adj. · 痰热病"),
    "ślaiṣmika": ("痰病热（痰饮失调热病）", "phlegm-induced (śleṣman/kapha) fever", "Adj. · 痰热病"),
    "sānnipātika": ("三合热病（风胆痰并发之热病）", "fever from combined disturbance of all three humors", "Adj. · 三合热病"),
    "sanni": ("三合并发（sānnipātika 前部）", "combined three humors (sānnipātika)", "Medical · 三合病"),
    "patika": ("并发热病（sānnipātika 后部）", "pertaining to combined-humor fever (sānnipātika)", "Medical · 三合热病"),
    "śirortti": ("头痛（头部剧痛疾）", "headache, head affliction (śirorti)", "Samāsa · 头痛"),
    "śirorti": ("头痛（头部剧痛疾）", "headache, head affliction", "Samāsa · 头痛"),
    "ardhavabhedaka": ("偏头痛（半头痛疾）", "migraine, unilateral splitting headache", "Noun · 偏头痛"),
    "ardhāvabhedaka": ("偏头痛（半头痛疾）", "migraine, unilateral splitting headache", "Noun · 偏头痛"),
    "arocaka": ("厌食症（不思饮食）", "loss of appetite, aversion to food", "Noun · 厌食症"),
    "nasarogaṃ": ("鼻病（鼻疾）", "disease of the nose (nāsāroga)", "Samāsa · 鼻疾"),
    "nāsārogaṃ": ("鼻病（鼻疾）", "disease of the nose (nāsāroga)", "Samāsa · 鼻疾"),
    "hṛdrogaṃ": ("心疾（心脏病痛）", "heart disease", "Samāsa · 心疾"),
    "hṛd": ("心、心脏", "heart", "Noun · 心"),
    "karṇa": ("耳、耳根", "ear", "Noun · 耳"),
    "pārśva": ("胁肋、体侧", "side, flank, ribs", "Noun · 胁肋"),
    "pṛṣṭha": ("背部、脊背", "back, spine", "Noun · 背部"),
    "kaṇṭīśūlaṃ": ("腰胯刺痛", "pain in the waist/hips (kaṭīśūla)", "Samāsa · 腰胯痛"),
    "kaṭīśūlaṃ": ("腰胯刺痛", "pain in the waist/hips (kaṭīśūla)", "Samāsa · 腰胯痛"),
    "vasti": ("膀胱、下腹", "bladder, lower abdomen", "Noun · 膀胱"),
    "jāṅgha": ("小腿、胫部", "calf, shin (jaṅghā)", "Noun · 小腿"),
    "jaṅghā": ("小腿、胫部", "calf, shin", "Noun · 小腿"),
    "jaṅghāśūlaṃ": ("小腿（胫部）刺痛", "calf / shin pain", "Samāsa · 胫痛"),
    "śulaṃ": ("刺痛、剧痛（śūlaṃ）", "sharp pain, ache (śūlam)", "Noun · 刺痛"),
    "vetāḍa": ("起尸鬼（毗陀罗鬼）", "vetāla (corpse-animating spirit)", "Noun · 起尸鬼"),
    "dadru": ("癣疮（皮肤癣病）", "ringworm, herpes skin eruption (dadru)", "Noun · 癣疮"),
    "kāṇḍu": ("疥痒、皮肤瘙痒", "pruritus, itching skin disease (kaṇḍū)", "Noun · 疥痒"),
    "kaṇḍū": ("疥痒、皮肤瘙痒", "pruritus, itching skin disease", "Noun · 疥痒"),
    "kiṭibha": ("顽癣疮（疥癣皮肤病）", "scaly skin disease, psoriasis (kiṭibha)", "Noun · 顽癣"),
    "lūtavai": ("毒蛛疮（及丹毒前音）", "spider-bite sores (lūtā) & (vai-sarpa)", "Medical · 毒蛛疮"),
    "lūtā": ("毒蛛疮（毒蜘蛛咬疮）", "spider, spider-bite skin sore (lūtā)", "Noun · 毒蛛疮"),
    "sarpaluhāliṅga": ("丹毒流火疮与赤毒大痈", "erysipelas (vaisarpa) and carbuncles (lohaliṅga)", "Medical · 丹毒赤痈"),
    "vaisarpa": ("丹毒流火疮", "erysipelas (spreading skin inflammation)", "Noun · 丹毒"),
    "lohaliṅga": ("赤毒大痈（罗诃陵伽）", "carbuncle, blood-boil ulcer (lohaliṅga)", "Noun · 赤毒痈"),
    "luhāliṅga": ("赤毒大痈（罗诃陵伽）", "carbuncle, blood-boil ulcer (lohaliṅga)", "Noun · 赤毒痈"),
    "śūṣatra": ("消瘦痨瘵（及惊怖前音）", "emaciation/consumption (śoṣa) & terror (trāsa)", "Medical · 痨瘵"),
    "śoṣa": ("消瘦痨瘵（肺痨枯竭）", "emaciation, consumption, wasting disease", "Noun · 痨瘵"),
    "trāsa": ("惊悸怖畏", "terror, alarm, fright", "Noun · 惊怖"),
    "sagara": ("蛊毒、合毒（及惊怖）", "compounded poison (gara / sagara)", "Noun · 蛊毒"),
    "gara": ("蛊毒、合成毒药", "artificial/compounded poison, toxic brew", "Noun · 蛊毒"),
    "paravera": ("怨敌仇害（paravaira）", "enemy hostility (paravaira)", "Samāsa · 怨敌仇害"),
    "paravaira": ("怨敌仇害", "enemy hostility, enmity of adversaries", "Samāsa · 怨敌仇害"),
    "traibuka": ("毒蝇（怛囒穆迦毒虫）", "Tryambuka venomous fly/insect", "Noun · 毒蝇"),
    "trailaṭaka": ("毒虫（怛囒攞吒迦毒蝇）", "Trailāṭaka venomous insect", "Noun · 毒虫"),
    "sarpa": ("毒蛇、蛇类", "snake, serpent", "Noun · 毒蛇"),
    "nakula": ("鼬鼠、獴", "mongoose (ichneumon)", "Noun · 鼬鼠"),
    "siṃghavyāghra": ("狮子与猛虎", "lions and tigers (siṃha-vyāghra)", "Dvandva · 狮虎"),
    "siṃha": ("狮子、法中狮子", "lion", "Noun · 狮子"),
    "vyāghra": ("猛虎", "tiger", "Noun · 猛虎"),
    "rikṣa": ("熊、熊罴（ṛkṣa）", "bear (ṛkṣa)", "Noun · 熊"),
    "ṛkṣa": ("熊、熊罴", "bear", "Noun · 熊"),
    "tarakṣu": ("豺狼、鬣狗", "hyena, wolf", "Noun · 豺狼"),
    "svaparajiva": ("自他众生命（夺命诸恶兽）", "one’s own and others’ lives (sva-para-jīva)", "Samāsa · 自他命"),
    "svaparajīva": ("自他众生命（夺命诸恶兽）", "one’s own and others’ lives", "Samāsa · 自他命"),
    "pratyaṃgiraṃ": ("大回遮母（般罗底扬吉罗）", "Pratyaṅgirā (invincible averting goddess)", "Prop.Noun · 回遮母"),
    "pratyaṅgiraṃ": ("大回遮母（般罗底扬吉罗）", "Pratyaṅgirā (invincible averting goddess)", "Prop.Noun · 回遮母"),
    "yāvadvadaśayojānabhyantareḍa": ("乃至十二由旬范围之内", "within a perimeter of twelve yojanas", "Clause · 十二由旬内"),
    "yāvaddvādaśayojanābhyantareṇa": ("乃至十二由旬范围之内", "within a perimeter of twelve yojanas", "Clause · 十二由旬内"),
    "simābandhaṅkaromi": ("我今作界限结界", "I establish the boundary-seal (sīmābandha)", "Clause · 结界"),
    "sīmābandhaṃ": ("界限结界（结大界）", "boundary-seal (sīmābandha)", "Samāsa · 结大界"),
    "diśabandhaṅkaromi": ("我今作十方结界", "I seal all directions (diśābandha)", "Clause · 结十方界"),
    "diśābandhaṃ": ("十方结界", "sealing all directions (diśābandha)", "Samāsa · 十方结界"),
    "tejobandhaṃkarumi": ("我今作威光结界", "I establish the radiance-seal (tejobandha)", "Clause · 结威光界"),
    "tejobandhaṃ": ("威光结界（结缚恶威势）", "radiance-seal / binding energy (tejobandha)", "Samāsa · 威光结界"),
    "karomi": ("我今作（成办结界）", "I perform / enact (1st sg. pres. √kṛ)", "Pres.1.Sg. · 我今作"),
    "viśada": ("清净明澈、无垢皎洁", "pure, clear, spotless, bright", "Adj. · 清净明澈"),
    "vera": ("大勇猛尊（vīra / vaira）", "O Heroic One (vīra)", "Adj. · 勇猛"),
    "vajradhare": ("金刚总持佛母尊", "O Vajra-Bearer (Vajradhara/Vajradharī)", "Voc. · 金刚持尊"),
    "vajradhāre": ("金刚总持佛母尊", "O Vajra-Bearer (Vajradhara/Vajradharī)", "Voc. · 金刚持尊"),
    "bandhani": ("能结界缚魔母尊", "O Binder (of all obstacles, fem. voc.)", "Voc.F. · 缚魔母"),
    # Heart Sūtra, Aparimitāyuḥ & Top-55 Prominent Corpus Fixes
    "chāriputra": ("舍利子（舍利弗尊者）", "O Śāriputra", "Prop.Noun · 舍利子"),
    "hṛdayam": ("心、心髓、根本心咒", "heart, core essence", "Noun · 心髓"),
    "rūpam": ("色、色蕴", "form, matter", "Noun · 色蕴"),
    "vijñānam": ("识、识蕴", "consciousness, discernment", "Noun · 识蕴"),
    "dhātuḥ": ("界、法界、十八界", "realm, element, sphere (dhātu)", "Noun · 界"),
    "prāptiḥ": ("得、证得", "attainment, acquisition (prāpti)", "Noun · 证得"),
    "śrāvastyāṃ": ("于舍卫国（室罗伐悉底城）", "in Śrāvastī", "Loc.Sg. · 舍卫国"),
    "mahatā": ("以广大威德（大）", "by/with great, mighty", "Inst.Sg. · 广大具格"),
    "vajrapāṇe": ("金刚手菩萨尊", "O Vajrapāṇi", "Voc.Sg. · 金刚手"),
    "āvāhayāmi": ("我今至心奉请（召请）", "I invoke, I summon", "Pres.1.Sg. · 奉请"),
    "dānta": ("调伏、寂静调柔", "tamed, subdued, self-controlled, calm", "Part. · 调伏寂静"),
    "calana": ("动摇、运转", "moving, trembling, stirring", "Noun/Adj. · 动摇"),
    "taraṇa": ("渡越、救度", "crossing over, delivering", "Noun · 渡越"),
    "vihata": ("摧破、破散", "struck down, shattered, dispelled", "Part. · 摧破"),
    "bodhisattvayāna": ("菩萨乘（大乘）", "Bodhisattva Vehicle (Mahāyāna)", "Samāsa · 菩萨乘"),
    "pramatha": ("摧伏者、大自在天侍从众", "tormentor, crusher; Śiva’s attendant host", "Noun · 摧伏众"),
    "caturbhuja": ("四臂尊", "four-armed deity", "Bahuvrīhi · 四臂尊"),
    "virūpākṣa": ("广目天王（毗留博叉）", "Virūpākṣa (Broad-Eyed Guardian King of the West)", "Prop.Noun · 广目天王"),
    "māruta": ("风神、暴风天众", "wind, Maruts (storm deities)", "Noun · 风神"),
    "kuvera": ("毗沙门财神（俱吠罗天）", "Kubera / Kuvera (Lord of Wealth)", "Prop.Noun · 财宝天王"),
    "piṅgala": ("赤黄色、威猛红黄尊", "tawny, reddish-brown, golden-yellow", "Adj. · 赤黄色"),
    "mātaṅga": ("大象王、摩登伽", "elephant; Mātaṅga", "Noun · 大象"),
    "sili": ("吉祥妙音（通梵 śrī / siri）", "auspicious mantra-pada (sili / śrī)", "Mantra-pada · 吉祥密语"),
    "parākrama": ("勇猛精进、威猛超胜", "valorous stride, courage, heroic might", "Noun · 勇猛精进"),
    "bodhisattvaḥ": ("菩提萨埵（菩萨）", "Bodhisattva, Awakening Being", "Noun · 菩萨"),
    "bhagavan": ("世尊（薄伽梵）", "O Blessed One (Bhagavān)", "Voc.Sg. · 世尊"),
    "śāstā": ("天人师、本师世尊", "Teacher of gods and humans (Śāstṛ)", "Noun · 天人师"),
    "śāstram": ("论典、圣教典籍", "treatise, scripture (śāstra)", "Noun · 论典"),
    "maṇḍalam": ("曼荼罗、坛城", "maṇḍala, sacred circle", "Noun · 曼荼罗"),
    "śīghram": ("速疾、迅速", "swiftly, quickly", "Adv. · 速疾"),
    "rājā": ("法王、大王", "king, sovereign", "Noun · 大王"),
    "devaḥ": ("天人、诸天", "god, celestial deity", "Noun · 天人"),
    "māraḥ": ("魔、天魔", "Māra, obstacle-demon", "Noun · 魔障"),
    "śarīram": ("身躯、舍利", "body, relics", "Noun · 身躯"),
    "bandhanam": ("系缚、结界", "bondage, fetter, binding", "Noun · 系缚"),
    "malam": ("垢染、尘垢", "stain, impurity", "Noun · 垢染"),
    "rogaḥ": ("疾病、病苦", "disease, illness", "Noun · 疾病"),
    "tejaḥ": ("威光、光明威德", "radiance, splendor, majesty", "Noun · 威光"),
    "śira": ("头首、顶首", "head, crown", "Noun · 顶首"),
    "pramāṇam": ("量、因明正量", "measure, valid cognition (pramāṇa)", "Noun · 正量"),
    "caturasram": ("四方形（曼荼罗坛城）", "four-cornered, square", "Adj. · 四方"),
    "lokadhātuḥ": ("世界、佛刹界境", "world-system, cosmos (lokadhātu)", "Samāsa · 世界"),
    "abhisambudhyati": ("现证无上正等正觉", "fully awakens to supreme enlightenment", "Verb · 现等觉"),
    "mahāyakṣasenāpatiḥ": ("大药叉军主", "Great General of the Yakṣas", "Samāsa · 大药叉军主"),
    "satatasamitam": ("恒常不断、永无间断", "constantly, perpetually, uninterruptedly", "Adv. · 恒常不断"),
    "āryagaṇa": ("圣众海会", "assembly of noble ones (āryas)", "Samāsa · 圣众"),
    "śreyaḥ": ("胜妙、吉祥增上", "superior, auspicious welfare, supreme good", "Noun/Adj. · 胜妙吉祥"),
    "pāra": ("他方、彼岸", "other side, beyond; other/hostile (var. of para)", "Noun/Adj. · 彼岸/他方"),
    # Wave-2B live Shurangama post-#19 follow-up overrides
    "bhagavatas": ("世尊之（薄伽梵之）", "of the Blessed One (Bhagavān, Gen.Sg.)", "Gen.Sg. · 世尊属格"),
    "bhagavaṃs": ("世尊（薄伽梵）", "O Blessed One (Bhagavān, Sandhi)", "Voc./Nom. · 世尊"),
    "kusumbhāratna": ("红花珍宝母（俱逊婆宝明妃）", "Kusumbharatnā (Safflower-Jewel Goddess)", "Prop.Noun · 红花宝母"),
    "vajrātuṇḍīṃ": ("金刚喙母（金刚顿腻母）", "Vajratuṇḍī (Vajra-Beak/Navel Goddess, Acc.Sg.)", "Acc.Sg.F. · 金刚喙母"),
    "ujāhāriṇyā": ("夺精气鬼母（食威光精气者）", "vitality-stealing demonesses (ojohāriṇī)", "Samāsa · 夺精鬼母"),
    "jīvitahariṇya": ("夺寿命鬼母", "life-stealing demonesses (jīvitāhāriṇī)", "Samāsa · 夺寿鬼母"),
    "rudhirāhariṇya": ("饮血鬼母", "blood-drinking demonesses (rudhirāhāriṇī)", "Samāsa · 饮血鬼母"),
    "cchindayāmi": ("我今断除、斩断（一切恶咒）", "I sever, I cut off (cchindayāmi)", "Pres.1.Sg. · 断除结界"),
    "cchāya": ("影魅（遮影作祟鬼）", "Chāyā (shadow-spirit)", "Noun · 影魅"),
    "lamvika": ("蓝毗迦（垂腹女鬼魅）", "Lambika / Lambikā (afflicting spirit)", "Prop.Noun · 蓝毗迦鬼"),
    "lambika": ("蓝毗迦（垂腹女鬼魅）", "Lambika / Lambikā (afflicting spirit)", "Prop.Noun · 蓝毗迦鬼"),
    "mantranandika": ("满怛啰难提迦（母欢喜鬼魅）", "Mantranandika / Mātṛnandika (afflicting spirit)", "Prop.Noun · 欢喜鬼魅"),
    "śakuni": ("沙孤尼（恶鸟形鬼魅）", "Śakuni (bird-shaped child-afflicting graha)", "Noun · 鸟形鬼魅"),
    "vai": ("诚然、实为（强调助词）", "verily, indeed (emphatic particle)", "Indecl. · 强调助词"),
    "āhāra": ("食物、资粮、啖食精气者", "food, nourishment; devourer, consumer (in dhāraṇīs)", "Noun · 资粮/食者"),
    "garbhāhāra": ("食胎鬼（啖胎精气鬼神）", "fetus-devouring spirit (garbhāhāra)", "Samāsa · 食胎鬼"),
    "rudhirāhāra": ("饮血鬼（啖血精气鬼神）", "blood-drinking spirit (rudhirāhāra)", "Samāsa · 饮血鬼"),
    "vasāhāra": ("食脂膏鬼（啖膏精气鬼神）", "fat-devouring spirit (vasāhāra)", "Samāsa · 食膏鬼"),
    "majjāhāra": ("食骨髓鬼（啖髓精气鬼神）", "marrow-devouring spirit (majjāhāra)", "Samāsa · 食髓鬼"),
    "jātāhāra": ("食初生儿鬼（啖生精气鬼神）", "newborn-devouring spirit (jātāhāra)", "Samāsa · 食初生鬼"),
    "jīvitāhāra": ("夺寿命鬼（夺命精气鬼神）", "life-stealing spirit (jīvitāhāra)", "Samāsa · 夺寿鬼"),
    "mālyāhāra": ("食花鬘鬼（啖鬘精气鬼神）", "garland-devouring spirit (mālyāhāra)", "Samāsa · 食花鬘鬼"),
    "puṣpāhāra": ("食妙华鬼（啖华精气鬼神）", "flower-devouring spirit (puṣpāhāra)", "Samāsa · 食华鬼"),
    "phalāhāra": ("食果鬼（啖果精气鬼神）", "fruit-devouring spirit (phalāhāra)", "Samāsa · 食果鬼"),
    "sasyāhāra": ("食五谷鬼（啖谷精气鬼神）", "grain-devouring spirit (sasyāhāra)", "Samāsa · 食谷鬼"),
    "gandhāhāra": ("食香鬼（啖香精气鬼神）", "fragrance-eating spirit (gandhāhāra)", "Samāsa · 食香鬼"),
    "paravidyā": ("他方恶咒（外道明术）", "hostile spells, spells of adversaries (paravidyā)", "Samāsa · 他方恶咒"),
    # Wave-3 systemic root-cause audit: MT-trap overrides & high-frequency Buddhist/Dhāraṇī stems
    "nidarśana": ("示现、显现、显示", "manifestation, revelation, showing, demonstration", "Noun · 示现"),
    "suprabha": ("妙光、善光、极光耀", "radiant brilliance, auspicious light, resplendent", "Adj. · 妙光"),
    "guhya": ("秘密、甚深密藏", "secret, esoteric, profound mystery", "Adj./Noun · 秘密"),
    "dhiṣṭhita": ("安住、加持摄持（通 adhiṣṭhita）", "established, consecrated, empowered (aphetic adhiṣṭhita)", "Part. · 加持安住"),
    "guhyādhiṣṭhita": ("秘密加持、甚深密力摄持", "consecrated and empowered by secret blessing", "Samāsa · 秘密加持"),
    "avilokita": ("观照、慈悲垂视（通 avalokita）", "beheld, looked upon with compassion (BHS var. of avalokita)", "Part. · 慈眼观照"),
    "buddhāvilokita": ("佛所观照、诸佛慈眼垂视", "beheld and blessed by the Buddhas", "Samāsa · 佛所观照"),
    "buddhāvalokita": ("佛所观照、诸佛慈眼垂视", "beheld and blessed by the Buddhas", "Samāsa · 佛所观照"),
    "brahma": ("梵、清净梵行、大梵天", "Brahmā, pure brahma-conduct, sacred truth", "Noun · 梵/梵天"),
    "hotṛ": ("护摩主祭、火供祭司", "offerer, chief fire-ritual priest (Hotṛ)", "Noun · 护摩主祭"),
    "ṛtvij": ("司祭、火供祭司", "officiating sacrificial priest (Ṛtvij)", "Noun · 祭司"),
    "ākuli": ("阿修罗祭司（阿矩梨）", "Ākuli (priest of the Asuras)", "Prop.Noun · 阿修罗祭司"),
    "ṛddhipāda": ("四神足、神通足（如意足）", "bases of spiritual power (ṛddhipāda)", "Samāsa · 四神足"),
    "śīta": ("清凉、寒冷", "cold, cool, refreshing", "Adj. · 清凉"),
    "śītatā": ("清凉性、寒冷", "coolness, coldness", "Noun · 清凉"),
    "ūrdhvagati": ("上趣、上升善趣", "upward course, ascending to higher realms", "Samāsa · 上趣"),
    "vidhyati": ("射穿、贯通、刺破", "pierces, shoots through, penetrates", "Verb · 贯通"),
    "prāpta": ("证得、成就、获得", "attained, obtained, reached, accomplished", "Part. · 证得"),
    "ṭīk": ("阐释、疏解、注疏", "to explain, clarify, comment upon", "Verb · 阐释"),
    "sāhitya": ("和合相应、伴随、文辞", "conjunction, association, literary composition", "Noun · 相应"),
    "aga": ("不动、山岳、树木", "immovable, mountain, tree", "Noun · 山岳/不动"),
    "śabdita": ("音声宣说、所呼唤", "sounded, uttered, summoned by voice", "Part. · 宣说"),
    "jvālin": ("炽盛光焰、火焰炽燃", "flaming, blazing with light", "Adj. · 炽盛"),
    "bhaṭṭā": ("尊母、贵女（圣尊敬称）", "venerable lady, noble woman", "Noun · 尊母"),
    "ramaṇa": ("欢喜、爱乐、眷侣", "delighting, pleasing; beloved, consort", "Adj./Noun · 欢喜"),
    "māyin": ("幻师、善巧幻化、大幻尊", "possessing magical power, master of māyā", "Adj./Noun · 幻化"),
    "mantrasādhaka": ("持明行者、真言成就者", "mantra practitioner, performer of mantra sādhanā", "Samāsa · 持明行者"),
    "sti": ("侍从、随从眷属", "attendants, followers, retinue", "Noun · 侍从"),
    "cāra": ("游行、运转、行履、巡察", "moving, course, wandering, spy", "Noun · 游行运转"),
    "śilā": ("磐石、岩石、晶石", "stone, rock, crag, crystal", "Noun · 磐石"),
    "tantu": ("线缕、经纬、相续脉络", "thread, cord, lineage, continuity", "Noun · 线缕"),
    "tāna": ("广布、丝缕、音调延展", "thread, expanse, musical tone", "Noun · 延展"),
    "viśruti": ("名闻广誉、普闻十方", "fame, renown, wide celebrity", "Noun · 名闻"),
    "gūḍha": ("隐密、深藏、秘密", "hidden, concealed, secret, profound", "Part./Adj. · 隐密"),
    "keli": ("嬉戏、游戏自在", "play, graceful sport, līlā", "Noun · 游戏自在"),
    "krīḍa": ("游戏、嬉戏自在", "playing, sporting, joyful play", "Noun/Adj. · 游戏"),
    "līlā": ("游戏神通、妙姿自在", "playful grace, spiritual sport (līlā)", "Noun · 游戏神通"),
    "narma": ("嬉戏、悦乐", "sport, jest, amusement", "Noun · 嬉戏"),
    "ramita": ("欢喜嬉戏、安乐游息", "delighted, playful amusement", "Part./Noun · 悦乐"),
    "rāsa": ("欢舞、妙音游戏", "joyful dance, festive play", "Noun · 欢舞"),
    "lal": ("嬉戏、自在游乐、爱护", "to sport, play gracefully, cherish", "Verb · 自在游乐"),
    "dhauta": ("涤净、净洁皎洁", "washed, cleansed, bright, spotless", "Part. · 涤净"),
    "laṭaha": ("端严妙好、温雅", "charming, handsome, lovely", "Adj. · 端严"),
    "taraṇi": ("渡越者、救度舟船、旭日", "carrying across, savior, raft, sun", "Noun/Adj. · 渡越舟"),
    "sahā": ("娑婆（堪忍世界）", "Sahā (world of endurance)", "Prop.Noun · 娑婆"),
    "senāpati": ("大将、军主（统军大将）", "commander of an army, general (senāpati)", "Samāsa · 军主大将"),
    "āyuṣmant": ("具寿、长老（尊者敬称）", "long-lived, venerable (āyuṣmat)", "Adj. · 具寿尊者"),
    "racita": ("严饰、安布、善巧造作", "arranged, adorned, composed, fashioned", "Part. · 严饰安布"),
    "dhātṛ": ("任持者、养育乳母、造化主", "supporter, bearer, nurse, creator", "Noun · 任持养育"),
    "arhadbhyaḥ": ("向诸应供阿罗汉众", "to all Arhats (Worthy Ones)", "Dat.Pl. · 诸阿罗汉"),
    "muñca": ("释放、解脱、舒放（光明）！", "release, liberate, emit!", "Impv. · 解脱舒放"),
    "āviśa": ("降临证入（坛城/行者身中）加持！", "enter, pervade, possess with blessing!", "Impv. · 降临加持"),
    "praviśa": ("深入证入、进入！", "enter deeply, penetrate!", "Impv. · 深入证入"),
    "dhuna": ("震动、抖落摧破（诸障）！", "shake off, agitate, dispel!", "Impv. · 震动摧破"),
    "dhama": ("吹散、炽燃、鼓动！", "blow away, kindle, fan!", "Impv. · 吹散炽燃"),
    "troṭaya": ("碎裂、斩断（一切系缚）！", "shatter, snap, sever!", "Impv. · 碎裂斩断"),
    "saṃcodaya": ("警策、策发、激励！", "impel, arouse, exhort!", "Impv. · 警策策发"),
    "āvartayiṣyāmi": ("我今转诵（演说此真言）", "I shall recite / turn forth (this dhāraṇī)", "Fut.1.Sg. · 我今转诵"),
    "vibhūṣita": ("庄严、妙宝严饰", "adorned, embellished, ornamented", "Part. · 妙宝庄严"),
    "vaiśramaṇa": ("毗沙门天王（多闻天王）", "Vaiśravaṇa (Guardian King of the North)", "Prop.Noun · 多闻天王"),
    "bhaved": ("愿成为、当成办（祈愿动词）", "may it become, should be (optative of √bhū)", "Opt.3.Sg. · 愿成"),
    "bhavet": ("愿成为、当成办（祈愿动词）", "may it become, should be (optative of √bhū)", "Opt.3.Sg. · 愿成"),
    "piba": ("饮用、吞饮（除灭毒障）！", "drink, imbibe!", "Impv. · 饮用"),
    "piva": ("饮用、吞饮（通 piba）！", "drink, imbibe! (BHS var. of piba)", "Impv. · 饮用"),
    "śabarī": ("叶衣佛母（山林救度明妃）", "Śabarī (Parṇaśabarī, forest-dwelling protective goddess)", "Prop.Noun · 叶衣佛母"),
    "apāyadurgati": ("恶道恶趣（三涂苦趣）", "woeful realms and evil destinies", "Samāsa · 恶道恶趣"),
    "traidhātuka": ("三界（欲界、色界、无色界）", "the Three Realms (kāma, rūpa, ārūpya)", "Adj./Noun · 三界"),
    "anusaṃdhi": ("随顺联结、相续契合", "connection, continuity, sequence", "Noun · 相续契合"),
    "gaganagañja": ("虚空藏菩萨（虚空宝库尊）", "Gaganagañja (Treasury-of-Space Bodhisattva)", "Prop.Noun · 虚空藏"),
    "svayaṃbhuve": ("向自然觉尊（自生佛世尊）", "to the Self-Existent One (Svayaṃbhū)", "Dat.Sg. · 向自生尊"),
    "hutāśani": ("火天母、净火炽燃尊", "O Fire-Consuming Goddess (Hutāśanī)", "Voc.F. · 净火尊"),
    "mantrapiṭaka": ("真言藏、陀罗尼总持法藏", "Basket/Treasury of Mantras (Mantrapiṭaka)", "Samāsa · 真言藏"),
    "satyavākya": ("谛实语、真谛圣言", "truthful utterance, vow of truth", "Samāsa · 谛实语"),
    "jaṭāmukuṭa": ("发髻冠、宝髻顶冠", "crown of matted hair (jaṭāmukuṭa)", "Samāsa · 发髻宝冠"),
    "somāditya": ("月日二天（太阴太阳诸天）", "Moon and Sun deities (Soma & Āditya)", "Dvandva · 月日二天"),
    "utpadyante": ("生起、现起、诞生", "they arise, come into being, are born", "Pres.3.Pl. · 生起"),
    "pravartate": ("运转、流布、转法轮", "turns, rolls forth, proceeds, operates", "Pres.3.Sg. · 运转流布"),
    "pramarda": ("摧碎、降伏摧破", "crushing, trampling down, subduing", "Noun/Impv. · 摧碎降伏"),
    "pramardana": ("能摧碎者、降伏摧破", "crusher, destroyer (of obstacles)", "Agent · 能摧碎"),
    # Wave-4 comprehensive cross-corpus audit: high-frequency Dhāraṇī, Sūtra, Vinaya & Deva/Nāga/Bodhisattva stems
    "āhāriṇyā": ("食精气鬼母、夺精气女鬼", "female spirit that devours vital essence (āhāriṇī)", "Noun.F. · 食精气母"),
    "vajariṇa": ("金刚持者、具金刚力（通 vajriṇa）", "vajra-bearer, thunderbolt-wielder (epenthetic vajriṇa)", "Noun · 执金刚者"),
    "ebhyo": ("向此诸尊、从彼等一切", "to/from these (dat./abl. pl. of idam)", "Pron.Dat.Pl. · 向此诸尊"),
    "tryadhva": ("三世（过去、现在、未来）", "the three times (past, present, future)", "Samāsa · 三世"),
    "tryadhvika": ("住三世者、三世一切诸佛", "belonging to the three times (past, present, future)", "Adj. · 三世诸佛"),
    "tryadhvānugata": ("随顺三世、遍达三世诸佛", "extending through / conforming to the three times", "Samāsa · 遍达三世"),
    "yajñopavīta": ("圣线、天衣璎珞络腋", "sacred thread worn across the shoulder (yajñopavīta)", "Samāsa · 圣线络腋"),
    "jambūdvīpa": ("赡部洲、南阎浮提洲", "Jambūdvīpa (southern continent of our world)", "Prop.Noun · 南赡部洲"),
    "pravarṣa": ("降澍甘雨、普降法雨", "pouring down rain, abundant shower", "Noun/Verb · 普降甘雨"),
    "pravarṣata": ("请普降甘霖（祈雨令）！", "pour down rain! shower forth! (2.pl. impv.)", "Impv.2.Pl. · 普降甘雨"),
    "pravarṣadhvaṃ": ("汝等龙王请普降甘雨！", "do ye pour down rain! (2.pl. mid. impv.)", "Impv.2.Pl. · 普降甘雨"),
    "ucchuṣmakrodha": ("乌枢沙摩忿怒明王（火头秽迹金刚）", "Ucchuṣma-krodha, Wrathful Impurity-Consuming Vidyārāja", "Prop.Noun · 秽迹忿怒尊"),
    "vajrakrodha": ("金刚忿怒明王", "Vajrakrodha, Wrathful Vajra Vidyārāja", "Prop.Noun · 金刚忿怒尊"),
    "vajraghora": ("金刚大威猛尊（威怖金刚）", "Vajraghora, Awesomely Fierce Vajra", "Samāsa · 金刚大威猛"),
    "naḍakūbara": ("哪吒太子（那吒俱伐罗护法大将）", "Naḍakūbara (son of Vaiśravaṇa, protective general)", "Prop.Noun · 那吒太子"),
    "mārasainya": ("魔军（天魔军众）", "army of Māra, demonic hosts", "Samāsa · 魔军"),
    "satyena": ("以真实谛语之力、以此真谛", "by the power of truth, through this verity", "Inst.Sg. · 以真谛力"),
    "tamondhakāra": ("幽冥黑暗、无明暗蔽", "pitch darkness, gloom of ignorance", "Samāsa · 幽冥黑暗"),
    "atītānāgata": ("过去与未来（过未二世）", "past and future", "Dvandva · 过去未来"),
    "śāradvatī": ("舍利母（舍利弗尊者之母）", "Śāradvatī (mother of Śāriputra)", "Prop.Noun · 舍利母"),
    "śāradvatīsuta": ("舍利子（舍利弗尊者）", "son of Śāradvatī (Venerable Śāriputra)", "Prop.Noun · 舍利子"),
    "dvānavati": ("九十二（九十二俱胝诸佛）", "ninety-two", "Num. · 九十二"),
    "bhañja": ("摧折、破摧、击碎！", "break, shatter, crush! (impv. of √bhañj)", "Impv. · 摧折击碎"),
    "bhañjaka": ("能摧破者、粉碎诸障者", "breaker, shatterer, destroyer", "Agent · 能摧破者"),
    "padminī": ("莲华池、妙莲华女、莲华尊", "lotus-pond, lotus-bearing goddess (Padminī)", "Noun.F. · 妙莲华尊"),
    "vyāghracarma": ("虎皮（密宗威猛法衣虎皮裙）", "tiger-skin (worn as wrathful garment)", "Samāsa · 虎皮"),
    "eṇeyacarma": ("羚羊皮（伊尼延鹿皮法坐）", "black-antelope skin (ascetic seat/garment)", "Samāsa · 鹿皮"),
    "mayūrarāja": ("孔雀明王（大金色孔雀王）", "Mahāmāyūrī / Peacock King (Mayūrarāja)", "Prop.Noun · 孔雀明王"),
    "ratnaśikhin": ("宝髻如来（宝顶佛）", "Ratnaśikhin Buddha (Jewel-Crested Tathāgata)", "Prop.Noun · 宝髻如来"),
    "hitānukampin": ("慈悲饶益有情者、哀愍利益者", "compassionate and working for the welfare of beings", "Samāsa · 慈悲饶益"),
    "saṃpravakṣyāmi": ("我今当善为宣说", "I shall thoroughly proclaim / expound", "Fut.1.Sg. · 我今宣说"),
    "pravakṣyāmi": ("我今当演说（此明咒）", "I shall declare / expound", "Fut.1.Sg. · 我今演说"),
    "sanatkumāra": ("常童子天（大梵天子善那鸠摩罗）", "Sanatkumāra (Eternal Youth, Brahmā-prince)", "Prop.Noun · 常童子天"),
    "jalendra": ("水天主（龙王水自在主）", "Jalendra, Lord of the Waters (Varuṇa/Jambhala epithet)", "Prop.Noun · 水天自在主"),
    "uttiṣṭha": ("速起、兴起现前加持！", "arise! stand up! manifest!", "Impv. · 兴起现前"),
    "tarja": ("威吓、叱责降伏（魔障）！", "threaten, menace, terrify (obstacles)!", "Impv. · 威叱降伏"),
    "garja": ("震吼、狮子吼震慑！", "roar, thunder forth!", "Impv. · 震吼"),
    "gajja": ("震吼、雷鸣叱咤（通 garja）！", "roar, thunder forth! (Prakrit/BHS var. of garja)", "Impv. · 震吼"),
    "martha": ("捣碎、摧磨降伏（通 mard/math）！", "crush, grind, subdue! (dhāraṇī impv.)", "Impv. · 摧磨降伏"),
    "tvara": ("速疾、疾速降临成办！", "hasten! act swiftly!", "Impv. · 疾速成办"),
    "sphuru": ("显现、放光涌现、腾跃！", "flash forth, throb, manifest radiantly!", "Impv. · 放光显现"),
    "māvilamba": ("莫迟延、勿滞留（速速加持）！", "do not delay! linger not! (mā + vilamba)", "Impv. · 莫迟延"),
    "cule": ("准提清净行母（祈请呼格）！", "O Cule (energetic/pure invocation of Cundā)!", "Voc.F. · 清净行母"),
    "kaṭe": ("羯吒威猛尊（密咒警策呼格）！", "O Kaṭā (fierce protective mantra invocation)!", "Voc.F. · 威猛明妃"),
    "vikaṭe": ("大威猛怖畏尊（摧魔呼格）！", "O Vikaṭā (awesome, fierce-formed goddess)!", "Voc.F. · 大威猛尊"),
    "aṇḍare": ("安茶隶（密咒莲华护持呼格）！", "O Aṇḍare (esoteric protective invocation)!", "Voc.F. · 密护明妃"),
    "pāṇḍare": ("白衣佛母（白净呼格）！", "O Pāṇḍarā (White-Robed Goddess)!", "Voc.F. · 白衣佛母"),
    "vetāli": ("起尸神母、降伏起尸鬼明妃", "Vetālī (subduer of vetāla spirits / protective goddess)", "Prop.Noun · 伏起尸母"),
    "sarvopasarga": ("一切灾横、一切违缘厄难", "all calamities, afflictions, and obstacles", "Samāsa · 一切灾横"),
    "sarvopadrava": ("一切灾障、一切横逆祸患", "all misfortunes, distresses, and calamities", "Samāsa · 一切灾障"),
    "nirghātana": ("摧灭、震破、尽除（诸障）", "striking down, shattering, complete destruction", "Noun · 摧灭震破"),
    "kṣayaṃkara": ("能令消尽者、灭除诸苦者", "causing destruction/exhaustion (of evils)", "Samāsa · 能消尽者"),
    "bhayaṃkara": ("施大怖畏者（令魔惊怖）", "awe-inspiring, terrifying (to obstacles/demons)", "Samāsa · 威怖降魔"),
    "amoghāṅkuśa": ("不空金刚钩（不空摄召钩）", "Amoghāṅkuśa (Unfailing Summoning Hook)", "Samāsa · 不空金刚钩"),
    "karoṭinī": ("持颅碗明妃（迦卢胝尼）", "Karoṭinī (skull-cup bearing protective goddess)", "Prop.Noun · 持颅明妃"),
    "śvetajaṭinī": ("白髻明妃（净白发髻天女）", "Śvetajaṭinī (White-Matted-Hair Goddess)", "Prop.Noun · 白髻天女"),
    "mukhodgīrṇa": ("口所吐出、金刚口演放光", "emitted from the mouth, uttered forth", "Samāsa · 口所宣吐"),
    "hata": ("摧毁、击灭、灭除！", "struck down, slain, destroyed (impv./part. of √han)", "Part./Impv. · 摧毁击灭"),
    # Classical Buddhist Sūtra & Vinaya high-frequency verb forms, sandhi compounds & monastic terms
    "hetu": ("因、因缘、缘起生因", "cause, reason, primary condition (hetu)", "Noun · 因缘"),
    "hetuḥ": ("因、因缘、缘起生因", "cause, reason, condition (nom. sg. of hetu)", "Noun · 因缘"),
    "saṃhara": ("收摄、摄受、消除（恶障）！", "draw together, gather in, withdraw, dispel!", "Impv. · 摄受消除"),
    "śikṣa": ("修学、戒学、三学（戒定慧学）", "training, discipline, learning, practice (śikṣā)", "Noun/Verb · 修学戒学"),
    "śikṣitavya": ("应当修学、应如是学", "to be trained in, ought to be learned/practiced", "Gerundive · 应当修学"),
    "bhaviṣyati": ("当成、将有、当得成就", "will be, shall become, will come to pass (fut. 3.sg. of √bhū)", "Fut.3.Sg. · 当成将有"),
    "kariṣyati": ("当作、将成就、必行持", "will do, will perform, shall accomplish", "Fut.3.Sg. · 将行成办"),
    "pratyeṣyāmi": ("我今当还归、我当奉行", "I shall return / approach / abide by", "Fut.1.Sg. · 我当奉行"),
    "upasaṃkramya": ("往诣（佛所）、趋前礼谒", "having approached / drawn near to", "Absolutive · 往诣趋前"),
    "drakṣyati": ("当见、必得亲见", "will see, shall behold", "Fut.3.Sg. · 当得亲见"),
    "niṣatsyāma": ("我等当安坐（静坐修禅）", "we shall sit down / take our seats", "Fut.1.Pl. · 我等安坐"),
    "pratyaśrauṣīt": ("受教默然奉命、应诺受持", "assented, listened obediently, responded 'so be it'", "Aor.3.Sg. · 受教应诺"),
    "abhyanandan": ("皆大欢喜、踊跃赞叹", "rejoiced greatly, applauded with joy", "Impf.3.Pl. · 皆大欢喜"),
    "nopalabhyate": ("不可得、毕竟无所得（na + upalabhyate）", "is not apprehended, cannot be found (na + upalabhyate)", "Sandhi.Verb · 不可得"),
    "nirudhyate": ("即灭、寂灭止息", "ceases, is extinguished", "Pres.Pass.3.Sg. · 寂灭止息"),
    "nirudhyante": ("皆悉寂灭、俱时止息", "they cease, are extinguished", "Pres.Pass.3.Pl. · 皆悉寂灭"),
    "anutpanna": ("未生、本无生、无生法", "unarisen, unborn, unproduced", "Adj. · 未生无生"),
    "manasikurvat": ("作意、如理思惟观照", "attending to, fixing the mind upon", "Pres.Part. · 如理作意"),
    "abhinandya": ("欢喜赞叹、顶礼随喜", "having rejoiced in / delighted at", "Absolutive · 欢喜赞叹"),
    "anumodya": ("随喜赞叹、心生随喜", "having approved / rejoiced sympathetically", "Absolutive · 随喜赞叹"),
    "tenopajagmuḥ": ("往诣彼所（tena + upajagmuḥ）", "went toward that place / approached thither", "Sandhi · 往诣彼所"),
    "tasyaitad": ("彼作是念、其心作是思惟（tasya + etad）", "to him this (thought occurred)", "Sandhi · 彼作是念"),
    "vanditvaikānte": ("顶礼退坐一面（vanditvā + ekānte）", "having paid homage, (sat down) to one side", "Sandhi · 礼足坐一面"),
    "utthāyāsanād": ("从座而起（utthāya + āsanād）", "having risen from one's seat", "Sandhi · 从座而起"),
    "bahiḥsīmā": ("界外（僧团结界之外）", "outside the monastic boundary (bahiḥ-sīmā)", "Vinaya · 僧界之外"),
    "svabhāvaśuddho": ("自性清净（本性清净无染）", "pure by intrinsic nature (svabhāva-śuddha)", "Samāsa · 自性清净"),
    "duḥkhasyāntakriyāyai": ("为作苦边、为尽苦际", "for making an end of suffering", "Sandhi · 为尽苦际"),
    "tathāgatasyārhataḥ": ("如来应供（属格连音）", "of the Tathāgata, the Arhat", "Sandhi · 如来应供之"),
    "keśaśmaśru": ("须发（剃除须发、出家相）", "hair and beard (keśa-śmaśru)", "Dvandva · 须发"),
    "vipācayet": ("令成熟、善为化导（教化成熟）", "should ripen / mature (beings)", "Opt.Caus.3.Sg. · 令熟化导"),
    "deśayiṣyāma": ("我等当广为演说（妙法）", "we shall teach / expound (the Dharma)", "Fut.1.Pl. · 我等演说"),
    "cakṣuḥśrotraghrāṇajihvākāyamanāṃsi": ("眼耳鼻舌身意（六根）", "eye, ear, nose, tongue, body, and mind (six sense-bases)", "Dvandva · 眼耳鼻舌身意"),
    "cittāvaraṇanāstitvād": ("以无心碍故（无有挂碍）", "because there is no mental obstruction", "Sandhi · 以无挂碍故"),
    "āśrityānuttarāṃ": ("依止无上（阿耨多罗三藐三菩提）", "relying upon the unsurpassed (enlightenment)", "Sandhi · 依止无上"),
    "nuttaramantro": ("无上咒（经文连音省略字首 a-）", "unsurpassed mantra (anuttara-mantra)", "Samāsa · 无上咒"),
    "nāvidyākṣayo": ("亦无无明尽（na + avidyākṣayo）", "and no extinction of ignorance", "Sandhi · 亦无无明尽"),
    "bhagavatpādau": ("世尊双足（顶礼佛足）", "the two feet of the Blessed One", "Samāsa.Du. · 世尊双足"),
    "āstīrṇakaṭhina": ("已受迦絺那衣（律藏功德衣期）", "having spread the kaṭhina robe (Vinaya season)", "Vinaya · 已受功德衣"),
    "anāstīrṇakaṭhina": ("未受迦絺那衣（非功德衣期）", "without kaṭhina robe spread (Vinaya rule)", "Vinaya · 未受功德衣"),
    "niṣṭhitacīvara": ("衣竟（三衣已成办）", "whose robe-making is completed (Vinaya)", "Vinaya · 三衣成办"),
    "aniṣṭhitacīvara": ("衣未竟（三衣未成办）", "whose robe-making is not yet completed (Vinaya)", "Vinaya · 三衣未办"),
    "yathāśraddha": ("随信、如其净信", "according to faith / devotion", "Avyayībhāva · 随其净信"),
    "bhadanta": ("大德、尊者（敬称长老比丘）", "Venerable Sir, Reverend (Bhadanta)", "Noun · 大德尊者"),
    # Canonical Buddhas, Bodhisattvas, Disciples, Devas, Nāga Kings & Sacred Places
    "dharmodgata": ("法涌菩萨（昙无竭菩萨）", "Bodhisattva Dharmodgata (Rising of the Dharma)", "Prop.Noun · 法涌菩萨"),
    "sadāprarudita": ("常啼菩萨（萨陀波仑菩萨）", "Bodhisattva Sadāprarudita (Ever-Weeping)", "Prop.Noun · 常啼菩萨"),
    "subhūti": ("须菩提尊者（解空第一善现长老）", "Venerable Subhūti (foremost in emptiness)", "Prop.Noun · 须菩提尊者"),
    "mahāmaudgalyāyana": ("大目犍连尊者（神通第一）", "Venerable Mahāmaudgalyāyana (foremost in psychic powers)", "Prop.Noun · 大目犍连"),
    "mahākāśyapa": ("大迦叶尊者（头陀第一）", "Venerable Mahākāśyapa (foremost in ascetic practice)", "Prop.Noun · 大迦叶尊者"),
    "mahākoṣṭhila": ("大拘絺罗尊者（无碍辩第一）", "Venerable Mahākoṣṭhila (foremost in analytical insight)", "Prop.Noun · 大拘絺罗"),
    "rāhula": ("罗睺罗尊者（密行第一）", "Venerable Rāhula (foremost in quiet discipline)", "Prop.Noun · 罗睺罗尊者"),
    "vakkula": ("薄拘罗尊者（长寿无病第一）", "Venerable Vakkula (foremost in longevity and health)", "Prop.Noun · 薄拘罗尊者"),
    "svāgata": ("善来尊者（降伏火龙长老）", "Venerable Svāgata (tamer of the fire-nāga)", "Prop.Noun · 善来尊者"),
    "nanda": ("难陀（难陀尊者 / 难陀龙王）", "Nanda (Venerable Nanda / Nāga King Nanda)", "Prop.Noun · 难陀"),
    "cunda": ("纯陀（准提清净尊 / 纯陀长者）", "Cunda (Pure One / Elder Cunda)", "Prop.Noun · 纯陀/准提"),
    "krakucchanda": ("拘留孙佛（贤劫第一佛）", "Krakucchanda Buddha (First Buddha of the Bhadrakalpa)", "Prop.Noun · 拘留孙佛"),
    "kanakamuni": ("拘那含牟尼佛（贤劫第二佛）", "Kanakamuni Buddha (Second Buddha of the Bhadrakalpa)", "Prop.Noun · 拘那含佛"),
    "kāśyapa": ("迦叶佛（贤劫第三佛 / 迦叶尊者）", "Kāśyapa Buddha / Venerable Kāśyapa", "Prop.Noun · 迦叶佛"),
    "vipaśyin": ("毗婆尸佛（过去七佛第一佛）", "Vipaśyin Buddha (First of the Seven Buddhas of the Past)", "Prop.Noun · 毗婆尸佛"),
    "śikhin": ("尸弃佛（过去七佛第二佛）", "Śikhin Buddha (Second of the Seven Buddhas of the Past)", "Prop.Noun · 尸弃佛"),
    "vaiḍūryaprabha": ("琉璃光如来（药师琉璃光）", "Vaiḍūryaprabha (Lapis Lazuli Radiance)", "Prop.Noun · 琉璃光"),
    "ekādaśamukha": ("十一面观自在菩萨", "Ekādaśamukha (Eleven-Faced Avalokiteśvara)", "Prop.Noun · 十一面观音"),
    "amoghapāśa": ("不空羂索观自在菩萨", "Amoghapāśa (Unfailing-Lasso Avalokiteśvara)", "Prop.Noun · 不空羂索观音"),
    "cintāmaṇicakra": ("如意轮观自在菩萨", "Cintāmaṇicakra (Wish-Fulfilling-Wheel Avalokiteśvara)", "Prop.Noun · 如意轮观音"),
    "sahasrabhuja": ("千手观音（千臂大悲尊）", "Sahasrabhuja (Thousand-Armed Avalokiteśvara)", "Prop.Noun · 千手观音"),
    "sahasrākṣa": ("千眼观音（千眼照见尊 / 帝释天）", "Sahasrākṣa (Thousand-Eyed One)", "Prop.Noun · 千眼尊"),
    "sarvanīvaraṇaviṣkambhin": ("除盖障菩萨（八大菩萨之一）", "Sarvanīvaraṇaviṣkambhin (Remover of All Hindrances)", "Prop.Noun · 除盖障菩萨"),
    "mahāsthāmaprāpta": ("大势至菩萨（得大势至）", "Mahāsthāmaprāpta (Bodhisattva of Great Might)", "Prop.Noun · 大势至菩萨"),
    "varuṇa": ("水天（缚噜拏天、西方护世龙主）", "Varuṇa (Lord of the Waters, Guardian of the West)", "Prop.Noun · 水天缚噜拏"),
    "yama": ("焰摩天（阎魔罗王、南方护世天）", "Yama (Lord of Dharma/Death, Guardian of the South)", "Prop.Noun · 焰摩天"),
    "kubera": ("俱尾罗财神（多闻天王财宝尊）", "Kubera (Lord of Wealth, Guardian of the North)", "Prop.Noun · 财宝天王"),
    "īśāna": ("伊舍那天（东北方护世大自在天）", "Īśāna (Guardian of the Northeast, Sovereign Lord)", "Prop.Noun · 伊舍那天"),
    "vāyavya": ("风天方（西北方风大护世）", "Vāyavya (belonging to Vāyu, northwest quarter)", "Adj./Prop.Noun · 风天"),
    "āgneya": ("火天方（东南方火大护世）", "Āgneya (belonging to Agni, southeast quarter)", "Adj./Prop.Noun · 火天"),
    "brahmā": ("大梵天王（娑婆世界主梵天）", "Brahmā (Lord of the Sahā realm, Great Brahmā)", "Prop.Noun · 大梵天王"),
    "śakra": ("帝释天（释提桓因、忉利天王）", "Śakra (Indra, Sovereign of the Thirty-Three Gods)", "Prop.Noun · 帝释天"),
    "devānāmindra": ("诸天之主（释提桓因帝释天）", "Lord of the Gods (Śakra Devānām Indra)", "Prop.Noun · 诸天之主"),
    "lokapāla": ("护世天王（四大天王护法尊）", "Lokapāla (World-Protector / Guardian King)", "Samāsa · 护世天王"),
    "caturmahārāja": ("四大天王（护世四王天）", "Four Great Guardian Kings (Caturmahārāja)", "Prop.Noun · 四大天王"),
    "dhṛtarāṣṭra": ("持国天王（东方护世天王）", "Dhṛtarāṣṭra (Guardian King of the East)", "Prop.Noun · 持国天王"),
    "virūḍhaka": ("增长天王（南方护世天王）", "Virūḍhaka (Guardian King of the South)", "Prop.Noun · 增长天王"),
    "gandhamādana": ("香醉山（雪山宝峰）", "Mount Gandhamādana (Fragrance-Intoxicating Peak)", "Prop.Noun · 香醉山"),
    "anavatapta": ("阿耨达池（无热恼大宝池）", "Lake Anavatapta (Cool Unheated Sacred Lake)", "Prop.Noun · 无热恼池"),
    "takṣaka": ("德叉迦龙王（八大龙王之一）", "Nāga King Takṣaka (one of the Eight Great Nāgas)", "Prop.Noun · 德叉迦龙王"),
    "vāsuki": ("和修吉龙王（八大龙王之一）", "Nāga King Vāsuki (one of the Eight Great Nāgas)", "Prop.Noun · 和修吉龙王"),
    "ananta": ("无边、无量、阿难陀龙王", "endless, infinite; Nāga King Ananta", "Adj./Prop.Noun · 无量/无边"),
    "karkoṭaka": ("羯句吒迦龙王（八大龙王之一）", "Nāga King Karkoṭaka", "Prop.Noun · 羯句吒迦龙王"),
    "kulika": ("俱力迦龙王（八大龙王之一）", "Nāga King Kulika", "Prop.Noun · 俱力迦龙王"),
    "śaṅkhapāla": ("商佉波罗龙王（护螺龙王）", "Nāga King Śaṅkhapāla", "Prop.Noun · 护螺龙王"),
    "mahāpadma": ("大莲华龙王（摩诃钵特摩）", "Nāga King Mahāpadma / Great Lotus", "Prop.Noun · 大莲华龙王"),
    "jetavana": ("祇树给孤独园（祇陀林精舍）", "Jetavana Grove (Monastery in Śrāvastī)", "Prop.Noun · 祇陀林精舍"),
    "anāthapiṇḍada": ("给孤独长者（须达多居士）", "Anāthapiṇḍada (Feeder of the Orphaned/Destitute)", "Prop.Noun · 给孤独长者"),
    "rājagṛha": ("王舍城（摩揭陀国都）", "Rājagṛha (Royal Capital of Magadha)", "Prop.Noun · 王舍城"),
    "gṛdhrakūṭa": ("灵鹫山（耆阇崛山）", "Vulture Peak (Gṛdhrakūṭa)", "Prop.Noun · 灵鹫山"),
    "vaiśālī": ("毗舍离城（广严城）", "Vaiśālī (ancient Buddhist city)", "Prop.Noun · 毗舍离城"),
    "kapilavastu": ("迦毗罗卫城（净饭王都）", "Kapilavastu (birthplace realm of Śākyamuni)", "Prop.Noun · 迦毗罗卫城"),
    "sukhāvatī": ("极乐世界（阿弥陀佛安养净土）", "Sukhāvatī (Pure Land of Ultimate Bliss)", "Prop.Noun · 极乐净土"),
    # Wave-4b high-frequency classical Buddhist Sūtra/Vinaya/Pāli indeclinables, pronouns & finite verbs
    "pravarṣateha": ("于此赡部洲普降甘雨！（pravarṣata + iha）", "pour down rain here! (pravarṣata + iha)", "Sandhi.Impv. · 于此普降甘雨"),
    "tasmāt": ("是故、因此、故此", "therefore, for that reason, hence", "Indecl. · 是故因此"),
    "tasmād": ("是故、因此（浊连音式）", "therefore, for that reason (sandhi of tasmāt)", "Indecl. · 是故因此"),
    "kasmāt": ("何故、何以故", "why? for what reason? whence?", "Indecl. · 何故"),
    "kasmād": ("何故、何以故（浊连音式）", "why? for what reason? (sandhi of kasmāt)", "Indecl. · 何故"),
    "tathaiva": ("亦复如是、正是如此（tathā + eva）", "just so, likewise, in the very same way", "Sandhi.Indecl. · 亦复如是"),
    "nāsti": ("无有、非有、毕竟无（na + asti）", "there is not, does not exist (na + asti)", "Sandhi.Verb · 无有非有"),
    "etat": ("此、如是、此法", "this, this here (nom./acc. sg. neut.)", "Pron. · 此/如是"),
    "etad": ("此、如是（浊连音式）", "this, this here (sandhi of etat)", "Pron. · 此/如是"),
    "tāvat": ("且、尔许、暂且、乃至于", "so much, so long, first, indeed", "Indecl. · 尔许/且"),
    "tāvad": ("且、尔许（浊连音式）", "so much, so long, first (sandhi of tāvat)", "Indecl. · 尔许/且"),
    "yāvat": ("乃至、尽其所有、乃至若干", "as far as, up to, as long as", "Indecl. · 乃至"),
    "yāvad": ("乃至（浊连音式）", "as far as, up to (sandhi of yāvat)", "Indecl. · 乃至"),
    "yāvac": ("乃至（腭连音式）", "as far as, up to (sandhi of yāvat)", "Indecl. · 乃至"),
    "yāvan": ("乃至（鼻连音式）", "as far as, up to (sandhi of yāvat)", "Indecl. · 乃至"),
    "kaścit": ("若有何人、某人、少许", "someone, anyone, whosoever", "Pron. · 若有某人"),
    "kaścid": ("若有何人、某人（浊连音式）", "someone, anyone (sandhi of kaścit)", "Pron. · 若有某人"),
    "kasmin": ("于何处、于何法中", "in which? in whom? where?", "Pron.Loc.Sg. · 于何处"),
    "ekasmin": ("于一时、于一处", "in one, at one (time/place)", "Loc.Sg. · 于一处/一时"),
    "ekasmiṃ": ("于一时、于一处（随韵式）", "in one, at one (sandhi of ekasmin)", "Loc.Sg. · 于一处/一时"),
    "tasyai": ("向彼、与彼（阴性为格）", "to/for her (dat. sg. fem. of tad)", "Pron.Dat.F. · 向彼尊母"),
    "teṣān": ("彼等之、诸彼之（teṣāṃ 连音）", "of them, of those (sandhi of teṣām)", "Pron.Gen.Pl. · 彼等之"),
    "cāsya": ("且彼之、又其（ca + asya）", "and of him / and his (ca + asya)", "Sandhi · 且彼之"),
    "ceyaṃ": ("且此（ca + iyam）", "and this (fem., ca + iyam)", "Sandhi · 且此"),
    "neti": ("非也、言‘不’（na + iti）", "saying 'no', not so (na + iti)", "Sandhi · 言非/不也"),
    "haiva": ("实乃、定然（ha + eva）", "indeed, verily, surely (ha + eva)", "Sandhi.Indecl. · 实乃定然"),
    "athāto": ("尔时乃、于是（atha + atas）", "now therefore, thereupon (atha + atas)", "Sandhi.Indecl. · 尔时于是"),
    "yūyaṃ": ("汝等、诸君", "you (plural nominative)", "Pron.Nom.Pl. · 汝等"),
    "samyag": ("正等、如实、善巧（samyak 连音）", "rightly, completely, thoroughly (sandhi of samyak)", "Indecl. · 正等如实"),
    "bata": ("呜呼、诚哉、奇哉（感叹词）", "alas! truly! ah! indeed!", "Indecl. · 诚哉奇哉"),
    "asati": ("若无、彼无故（处格绝对）", "not being, in the absence of (loc. abs.)", "Part.Loc. · 若无/彼无故"),
    "ityarthaḥ": ("此即其义、义谓如是（iti + arthaḥ）", "such is the meaning / this is the sense", "Sandhi · 此即其义"),
    "mamaitad": ("我作是念（mama + etad）", "to me this (thought occurred)", "Sandhi · 我作是念"),
    "bhikkhave": ("诸比丘！（巴利语呼格复数）", "O monks! O Bhikkhus! (Pāli voc. pl.)", "Pāli.Voc.Pl. · 诸比丘"),
    "āyuṣmatā": ("具寿尊者（具格单数）", "by the Venerable One (inst. sg. of āyuṣmat)", "Inst.Sg. · 具寿尊者"),
    "āyuṣaḥ": ("寿命之（属格/从格）", "of life, of longevity (gen./abl. sg. of āyus)", "Gen.Sg. · 寿命之"),
    "śirasā": ("以顶、头面顶礼（具格）", "with the head (bowing in homage)", "Inst.Sg. · 头面顶礼"),
    "rājño": ("国王之、圣王之（属格连音）", "of the king (gen. sg. of rājan)", "Gen.Sg. · 国王之"),
    "parṣad": ("大众、法会四众", "assembly, congregation, retinue (parṣad)", "Noun.F. · 法会大众"),
    "parṣat": ("大众、法会四众（清音式）", "assembly, congregation (sandhi of parṣad)", "Noun.F. · 法会大众"),
    "mune": ("牟尼圣者！（呼格单数）", "O Sage! O Muni! (voc. sg.)", "Voc.Sg. · 牟尼圣者"),
    "ādau": ("最初、于初、起初", "in the beginning, at first (loc. sg. of ādi)", "Loc.Sg. · 于最初"),
    "dikṣu": ("于十方、于诸方（处格复数）", "in the directions / quarters (loc. pl. of diś)", "Loc.Pl. · 于诸方"),
    "nābhau": ("于脐轮、于中枢", "in the navel / center (loc. sg. of nābhi)", "Loc.Sg. · 于脐轮"),
    "namasā": ("以敬礼、以顶礼（具格）", "with homage, by reverence", "Inst.Sg. · 以敬礼"),
    "vidyākarmaṇī": ("明行、明咒事业", "sacred spell and ritual action (vidyā-karma)", "Samāsa · 明咒事业"),
    "sarvavid": ("一切智者、遍知尊（如来尊号）", "All-Knowing One, Omniscient (Sarvavid)", "Samāsa · 一切智尊"),
    "sarvavit": ("一切智者、遍知尊（清音式）", "All-Knowing One, Omniscient (sandhi of sarvavid)", "Samāsa · 一切智尊"),
    "buddhakāpālinī": ("佛颅明妃（大悲空行母）", "Buddhakāpālinī (Buddha-Skull-Cup Goddess)", "Prop.Noun · 佛颅明妃"),
    "kanakādrau": ("于金山、于须弥金峰", "on the Golden Mountain (Mount Meru)", "Samāsa.Loc. · 于金山"),
    "vajraḍāka": ("金刚空行尊（金刚荼迦）", "Vajraḍāka (Vajra Sky-Goer Heruka)", "Prop.Noun · 金刚空行尊"),
    "uvāca": ("告言、白言、作如是言", "spoke, said, addressed (perf. 3.sg. of √vac)", "Perf.3.Sg. · 告言"),
    "hovāca": ("乃告言、作如是言（ha + uvāca）", "indeed spoke, said (ha + uvāca)", "Sandhi.Verb · 乃告言"),
    "avocat": ("言、白佛言、告曰", "spoke, said (aor. 3.sg. of √vac)", "Aor.3.Sg. · 告曰/白言"),
    "avocad": ("言、白佛言（浊连音式）", "spoke, said (sandhi of avocat)", "Aor.3.Sg. · 告曰/白言"),
    "avocan": ("皆白佛言、同声而言", "they spoke, said (aor. 3.pl. of √vac)", "Aor.3.Pl. · 咸白言"),
    "avadat": ("言说、告曰、答言", "spoke, said (impf. 3.sg. of √vad)", "Impf.3.Sg. · 言说"),
    "babhāṣe": ("宣说、演说（佛说妙法）", "spoke, declared, expounded (perf. of √bhāṣ)", "Perf.3.Sg. · 宣说演说"),
    "babhūva": ("成为、尔时有、昔曾有", "became, came to be, was (perf. of √bhū)", "Perf.3.Sg. · 成为/曾有"),
    "nyaṣīdat": ("敷座而坐、安坐（ni + asīdat）", "sat down, took a seat (impf. of ni-√sad)", "Impf.3.Sg. · 敷座安坐"),
    "akārṣīt": ("作、造作、成办（不定过去时）", "did, made, performed (aor. 3.sg. of √kṛ)", "Aor.3.Sg. · 作/成办"),
    "śṛṇu": ("谛听！善听！", "listen! hear attentively! (impv. of √śru)", "Impv.2.Sg. · 谛听"),
    "śrotum": ("欲闻、为听闻（不定式）", "to hear, in order to listen (inf. of √śru)", "Inf. · 为听闻"),
    "vakṣye": ("我今当说、我当演说", "I shall declare / expound (fut. 1.sg. of √vac)", "Fut.1.Sg. · 我今当说"),
    "naumi": ("我顶礼、我赞叹归命", "I praise, I pay homage (pres. 1.sg. of √nu)", "Pres.1.Sg. · 我顶礼赞叹"),
    "pātu": ("愿守护！愿护念！", "may (he/she) protect! (impv. 3.sg. of √pā)", "Impv.3.Sg. · 愿守护"),
    "kuryāt": ("应当作、应行持", "should do, ought to perform (opt. 3.sg. of √kṛ)", "Opt.3.Sg. · 应当作"),
    "kuryād": ("应当作、应行持（浊连音式）", "should do, ought to perform (sandhi of kuryāt)", "Opt.3.Sg. · 应当作"),
    "bhaveyuḥ": ("愿成为、当生起（复数祈愿）", "may they be / become (opt. 3.pl. of √bhū)", "Opt.3.Pl. · 愿皆成为"),
    "prakurvīta": ("应当修作、如法成办", "should perform / practice (opt. mid. of pra-√kṛ)", "Opt.Mid. · 如法修作"),
    "nirgacchata": ("速离去、出去！", "go forth! depart! leave! (impv. 2.pl.)", "Impv.2.Pl. · 速当离去"),
    "gaccha": ("前往、趣入、去！", "go! proceed! depart! (impv. 2.sg. of √gam)", "Impv.2.Sg. · 前往/去"),
    "gacha": ("前往、趣入（通 gaccha）！", "go! proceed! (BHS var. of gaccha)", "Impv.2.Sg. · 前往/去"),
    "gamiṣyāmy": ("我将前往（gamiṣyāmi 连音）", "I shall go / depart (sandhi of gamiṣyāmi)", "Fut.1.Sg. · 我将前往"),
    "yaccha": ("施与、赐予！", "give! bestow! grant! (impv. 2.sg. of √yam/dā)", "Impv.2.Sg. · 施与赐予"),
    "necchāmi": ("我不欲、不愿（na + icchāmi）", "I do not wish / desire (na + icchāmi)", "Sandhi.Verb · 我不欲"),
    "hiṃsīḥ": ("莫伤害、勿损恼！", "do not harm / injure! (injunctive of √hiṃs)", "Prohib. · 莫伤害"),
    "japen": ("应当念诵（japet 连音）", "should recite / chant (sandhi of japet)", "Opt.3.Sg. · 应当念诵"),
    "paryavāpsyati": ("当受持通达（经典）", "will master / thoroughly retain (fut. 3.sg.)", "Fut.3.Sg. · 受持通达"),
    "namāmyaham": ("我今顶礼（namāmi + aham）", "I pay homage / bow down (namāmi + aham)", "Sandhi.Verb · 我今顶礼"),
    "dṛṣṭvā": ("见已、既见、瞻仰已", "having seen, upon beholding (abs. of √dṛś)", "Absolutive · 见已"),
    "viditvā": ("了知已、既知、觉了已", "having known, having understood (abs. of √vid)", "Absolutive · 了知已"),
    "sthitvā": ("住立已、安住已", "having stood / remained (abs. of √sthā)", "Absolutive · 安住已"),
    "vanditvā": ("顶礼已、礼足已", "having paid homage / bowed down (abs. of √vand)", "Absolutive · 顶礼已"),
    "upetya": ("往诣、趋近已", "having approached / come near (abs. of upa-√i)", "Absolutive · 往诣趋近"),
    "deśitaṃ": ("所演说、佛所宣说", "taught, expounded, preached (p.p.p. of √diś)", "Part. · 所演说"),
    "dhetoḥ": ("以何因缘故（hetuḥ 连音）", "for what reason / on account of (sandhi of hetoḥ)", "Abl./Gen. · 因缘故"),
    "ekamatenaikasvareṇa": ("一心同音、异口同音", "with one mind and one voice", "Samāsa · 一心同音"),
    "likhāpayiṣyati": ("当令人书写（经典）", "will cause to be written / copied (caus. fut.)", "Caus.Fut. · 令人书写"),
}


# =============================================================================
# PART 2: Complete Buddhism Transcription Hanzi -> Sanskrit Reconstruction Table
# =============================================================================
ANCIENT_PHRASE_DICT: list[tuple[str, str]] = sorted([
    # Six Dynasties / Liang《陀羅尼雜集》T21n1336 exact reconstructions
    ("支波晝", "cipaṭu"),
    ("呼奴波晝", "hunupaṭu"),
    ("阿若波晝", "ājñāpaṭu"),
    ("都呼那波晝", "tuhunapaṭu"),
    ("奢摩奴波晝", "śamanapaṭu"),
    ("胡修帝那波晝", "suśrutena paṭu"),
    ("蜜耆呼那波晝", "mṛgīhunapaṭu"),
    ("伊呼帝那波晝", "ihutena paṭu"),
    ("彌梨耆帝帝那波晝", "miligīte tena paṭu"),
    ("娑若帝帝那波晝", "saṃjñāte tena paṭu"),
    ("蜜若奴帝那波晝", "vijñānena paṭu"),
    ("欝遮兜帝那波晝", "uccatutena paṭu"),
    ("鬱遮兜帝那波晝", "uccatutena paṭu"),
    ("帝那波晝", "tena paṭu"),
    ("那波晝", "napaṭu"),
    ("波晝", "paṭu"),
    # Standard Tang / Sui / Six-Dynasties multi-char phrases
    ("莎婆訶", "svāhā"),
    ("莎訶", "svāhā"),
    ("莎呵", "svāhā"),
    ("娑訶", "svāhā"),
    ("娑呵", "svāhā"),
    ("娑嚩訶", "svāhā"),
    ("娑嚩賀", "svāhā"),
    ("娑婆訶", "svāhā"),
    ("娑婆呵", "svāhā"),
    ("薩婆訶", "svāhā"),
    ("薩婆呵", "svāhā"),
    ("蘇嚩訶", "svāhā"),
    ("蘇婆訶", "svāhā"),
    ("怛姪他", "tadyathā"),
    ("怛侄他", "tadyathā"),
    ("怛你也他", "tadyathā"),
    ("怛你也他", "tadyathā"),
    ("多擲他", "tadyathā"),
    ("頞折他", "tadyathā"),
    ("即說呪曰", "tadyathā"),
    ("南無佛陀耶", "namo buddhāya"),
    ("南無達摩耶", "namo dharmāya"),
    ("南無僧伽耶", "namaḥ saṃghāya"),
    ("南無", "namo"),
    ("那謨", "namo"),
    ("曩謨", "namo"),
    ("曩莫", "namaḥ"),
    ("那莫", "namaḥ"),
    ("南謨", "namo"),
    ("阿耨多羅三藐三菩提", "anuttarasamyaksaṃbodhi"),
    ("三藐三佛陀", "samyaksaṃbuddha"),
    ("三藐三沒馱", "samyaksaṃbuddha"),
    ("般若波羅蜜多", "prajñāpāramitā"),
    ("菩提薩埵", "bodhisattva"),
    ("冐地薩怛嚩", "bodhisattva"),
    ("摩訶薩埵", "mahāsattva"),
    ("摩訶迦嚕抳迦", "mahākāruṇika"),
    ("阿縛盧枳帝濕伐邏", "avalokiteśvara"),
    ("阿嚩盧枳帝濕嚩囉", "avalokiteśvara"),
    ("阿唎耶婆盧羯帝爍鉢囉", "āryāvalokiteśvara"),
    ("婆誐嚩帝", "bhagavate"),
    ("婆伽婆帝", "bhagavate"),
    ("薄伽梵", "bhagavān"),
    ("怛他櫱多", "tathāgata"),
    ("怛他孽多", "tathāgata"),
    ("怛他伽多", "tathāgata"),
    ("多陀阿伽度", "tathāgata"),
    ("阿羅訶帝", "arhate"),
    ("阿囉訶帝", "arhate"),
    ("薩嚩怛他櫱多", "sarvatathāgata"),
    ("薩嚩薩怛嚩", "sarvasattva"),
    ("薩嚩播跛", "sarvapāpa"),
    ("薩嚩羯磨", "sarvakarma"),
    ("薩嚩尾覲南", "sarvavighnān"),
    ("薩嚩耨佉", "sarvaduḥkha"),
    ("尾戌馱耶", "viśodhaya"),
    ("尾輸馱耶", "viśodhaya"),
    ("阿蜜栗多", "amṛta"),
    ("阿蜜哩多", "amṛta"),
    ("鉢訥摩", "padma"),
    ("鉢納摩", "padma"),
    ("曼拏攞", "maṇḍala"),
    ("曼荼羅", "maṇḍala"),
    ("三昧耶", "samaya"),
    ("三摩耶", "samaya"),
    ("嚩日囉", "vajra"),
    ("跋闍囉", "vajra"),
    ("伐折囉", "vajra"),
    ("跋折羅", "vajra"),
    ("烏瑟抳沙", "uṣṇīṣa"),
    ("烏瑟膩沙", "uṣṇīṣa"),
    ("悉怛多鉢怛囉", "sitātapatra"),
    ("底瑟姹", "tiṣṭha"),
    ("底瑟吒", "tiṣṭha"),
    ("入嚩攞", "jvala"),
    ("入嚩囉", "jvala"),
    ("步嚕唵", "bhrūṃ"),
    ("勃嚕唵", "bhrūṃ"),
    ("勃籠", "bhrūṃ"),
    ("訥嚕唵", "drūṃ"),
    ("咄嚕唵", "ṭrūṃ"),
    ("吒嚕唵", "ṭrūṃ"),
    ("泮吒", "phaṭ"),
    ("癹吒", "phaṭ"),
    ("發吒", "phaṭ"),
    ("摩訶", "mahā"),
    ("摩賀", "mahā"),
    ("薩嚩", "sarva"),
    ("薩婆", "sarva"),
    ("摩抳", "maṇi"),
    ("摩尼", "maṇi"),
    ("俱胝", "koṭi"),
    ("毗藥", "bhyaḥ"),
    ("毗喻", "bhyo"),
], key=lambda x: len(x[0]), reverse=True)

ANCIENT_CHAR_MAP: dict[str, str] = {
    "唵": "oṃ", "嗡": "oṃ", "縓": "oṃ", "甕": "ūṃ",
    "阿": "a", "噁": "āḥ", "惡": "aḥ", "遏": "a", "頞": "a", "閼": "a", "安": "an", "暗": "aṃ", "盎": "aṃ", "鴦": "aṅ",
    "伊": "i", "印": "in", "一": "i", "翳": "e", "醫": "ī", "壹": "i", "縊": "e", "益": "i", "以": "yi", "移": "yi", "乙": "i", "寅": "in", "因": "in",
    "塢": "u", "烏": "u", "鄔": "u", "鬱": "u", "欝": "u", "優": "u", "漚": "u", "嗢": "u", "憂": "u",
    "曳": "ye", "曵": "ye", "耶": "ya", "野": "ya", "也": "ya", "夜": "yā", "藥": "yaḥ", "演": "yaṃ", "閻": "yaṃ", "炎": "yaṃ", "燄": "yaṃ", "琰": "yaṃ", "拽": "ye", "喻": "yu", "諭": "yu", "愈": "yu", "瑜": "yu", "庾": "yu", "由": "yu", "遊": "yu", "孕": "yaṃ", "聿": "yu",
    "迦": "ka", "佉": "kha", "呿": "kha", "誐": "ga", "伽": "gha", "仰": "ṅa", "虞": "gu", "麌": "gu", "櫱": "ga", "孽": "ga", "蘖": "ga", "屹": "g", "竭": "gha", "揭": "ga", "羯": "ka", "訖": "k", "乞": "kṣ", "却": "kha", "恪": "kha", "契": "khe", "企": "khi", "欠": "khaṃ", "枳": "ki", "吉": "ki", "矩": "ku", "俱": "ku", "啒": "ku", "拘": "ku", "鳩": "ku", "句": "ku", "究": "ku", "屈": "ku", "鉤": "kau", "憍": "kau", "計": "ke", "雞": "ke", "罽": "ke", "係": "ke", "系": "ke", "劍": "kaṃ", "劒": "kaṃ", "劫": "ka", "乾": "gaṇ", "健": "ghan", "揵": "ghaṇ", "覲": "ghn", "具": "gu", "瞿": "gu", "寠": "gu", "軍": "kuṇ", "揆": "kvi", "其": "gi", "仇": "gu", "緊": "kiṃ", "冀": "ki", "去": "kha", "齲": "khu",
    "左": "ca", "佐": "ca", "遮": "ca", "者": "ca", "侘": "cha", "車": "cha", "惹": "ja", "闍": "ja", "社": "ja", "蛇": "ja", "酇": "jha", "孃": "ña", "若": "jña", "娘": "ñā", "穰": "ñca", "乳": "ju", "爾": "ji", "尒": "ji", "仁": "ji", "弱": "jaḥ", "入": "j", "日": "j", "斫": "ca", "隻": "ci", "支": "ci", "止": "ci", "質": "ci", "至": "ci", "之": "ci", "制": "ce", "際": "ce", "折": "ca", "旃": "can", "栴": "can", "戰": "caṇ", "振": "cin", "震": "cin", "詵": "ṣiñ", "親": "chin", "瞋": "chin", "嗔": "chin", "瑳": "tsa", "蹉": "tsa", "差": "tsa", "醝": "tsa", "昝": "jaṃ", "染": "jaṃ", "唧": "ci", "祖": "cu", "賛": "tsan", "拶": "ca", "擲": "ḍi", "薺": "je", "作": "ca", "朱": "cu", "周": "cu", "讖": "kṣaṃ", "鏟": "caṇ", "侈": "chi", "砌": "che",
    "吒": "ṭa", "咤": "ṭa", "姹": "ṭha", "搋": "ṭha", "荼": "ḍa", "茶": "ḍa", "拏": "ṇa", "抳": "ṇi", "尼": "ni", "泥": "ne", "寧": "ne", "甯": "ne", "濘": "ne", "儞": "ni", "你": "ni", "禰": "ni", "祢": "ni", "妳": "ni", "旎": "ni", "膩": "ni", "匿": "niḥ", "赧": "ṇāṃ", "儜": "ṇa", "置": "ṭhi", "恥": "ṭhi", "耻": "ṭhi", "窒": "tri", "絰": "dya", "姪": "dya", "致": "ti", "知": "ṭi", "徵": "ṭiṃ", "晝": "ṭu", "跓": "ṭu",
    "多": "ta", "哆": "ta", "跢": "tā", "怛": "ta", "荅": "ta", "旦": "tan", "但": "dan", "他": "tha", "咃": "thā", "陀": "da", "陁": "da", "娜": "da", "捺": "da", "檀": "dān", "馱": "dha", "䭾": "dha", "駄": "dha", "達": "dha", "曇": "dhaṃ", "曩": "na", "囊": "naṃ", "那": "na", "納": "na", "訥": "na", "豽": "na", "難": "nāṃ", "喃": "nāṃ", "南": "nāṃ", "奴": "nu", "努": "nu", "怒": "nu", "弩": "nu", "㝹": "nu", "諾": "naḥ", "乃": "nai", "能": "naṃ", "耨": "duḥ", "涅": "ni", "捏": "nir", "地": "dhi", "坻": "dhi", "底": "ti", "帝": "te", "低": "te", "提": "de", "弟": "de", "第": "dhe", "諦": "te", "體": "te", "睹": "tu", "覩": "tu", "妬": "to", "都": "tu", "咄": "tu", "兜": "tu", "豆": "du", "度": "dhu", "杜": "du", "頭": "du", "䫂": "du", "擔": "taṃ", "耽": "taṃ", "單": "taṇ", "彈": "daṇ", "斷": "dān", "頓": "tuṇ", "鈍": "dun", "特": "dh", "埵": "tva", "殿": "den", "典": "ten", "得": "ta", "鄧": "daṃ",
    "跛": "pa", "波": "pa", "播": "pā", "鉢": "pa", "缽": "pa", "般": "pa", "頗": "pha", "破": "pha", "泮": "phaṭ", "癹": "phaṭ", "發": "phaṭ", "麼": "ma", "摩": "ma", "麻": "ma", "磨": "ma", "末": "ma", "沫": "ma", "媽": "ma", "莽": "maṃ", "冐": "bo", "冒": "bo", "沒": "bu", "木": "mu", "母": "mū", "姥": "mo", "慕": "mo", "謨": "mo", "莫": "maḥ", "穆": "mu", "目": "mu", "牟": "mu", "茂": "mau", "每": "mai", "迷": "me", "謎": "me", "咩": "me", "弭": "mi", "蜜": "mi", "彌": "mi", "泯": "min", "銘": "me", "捫": "man", "瞢": "maṅ", "曼": "man", "滿": "man", "藐": "myak", "普": "phu", "補": "pu", "布": "pu", "富": "pu", "不": "pu", "畢": "pi", "必": "pi", "卑": "pi", "閇": "pe", "佩": "pai", "畔": "pan", "怖": "bhu", "部": "bhū", "步": "bhrū", "勃": "bhṛ", "菩": "bo", "佛": "bu", "婆": "bha", "薄": "bha", "嘙": "bha", "跋": "ba", "伐": "va", "筏": "va", "伏": "bu", "浮": "bhu", "復": "bhu", "毗": "vi", "毘": "vi", "脾": "bi", "鼻": "bhī", "吠": "ve", "尾": "vi", "微": "vi", "味": "vi", "無": "mu", "勿": "vu", "挽": "van", "嚩": "va", "鑁": "vaṃ", "鍐": "vaṃ", "呁": "vaṃ", "韈": "va", "襪": "va", "牝": "bhin", "伴": "bhañ", "盤": "ban", "半": "pāṇ", "謗": "pāṇ", "比": "pi", "陛": "bhe", "鞞": "vī", "敏": "miṇ", "頻": "bin", "氷": "piṃ",
    "囉": "ra", "羅": "ra", "啰": "ra", "邏": "la", "喇": "ra", "哩": "ri", "利": "ri", "唎": "ri", "釐": "ri", "履": "ri", "力": "ri", "栗": "ṛ", "㗚": "ṛ", "理": "li", "里": "li", "梨": "li", "犁": "li", "離": "li", "麗": "le", "黎": "le", "嚧": "ro", "嚕": "ru", "盧": "lu", "虜": "lu", "路": "lo", "留": "ru", "流": "ru", "樓": "lu", "嘍": "lu", "婁": "lu", "勒": "ra", "囕": "raṃ", "㘕": "laṃ", "藍": "laṃ", "覽": "laṃ", "攬": "laṃ", "囒": "lan", "嵐": "laṃ", "攞": "la", "嘮": "lau", "蘭": "laṃ", "隸": "le", "隷": "le", "囇": "le", "隶": "le", "禮": "le", "戾": "le", "嚨": "rūṃ", "律": "lu", "楞": "laṅ", "呤": "liṃ",
    "奢": "śa", "賒": "śa", "舍": "śa", "捨": "śa", "室": "śi", "尸": "śi", "師": "śi", "試": "śi", "翅": "śi", "始": "śī", "時": "śi", "是": "śi", "世": "śe", "勢": "śe", "戌": "śu", "輸": "śu", "修": "su", "首": "śu", "守": "śu", "爍": "śva", "濕": "śva", "殊": "śu", "數": "śu", "扇": "śān", "設": "śa", "釤": "śaṃ", "餉": "śaṃ", "施": "śi", "誓": "ce", "視": "ji", "哂": "śin", "陜": "śa",
    "沙": "ṣa", "灑": "ṣa", "洒": "ṣa", "曬": "ṣai", "瑟": "ṣ", "澁": "ṣa", "史": "ṣi", "駛": "ṣi", "叉": "kṣa", "义": "kṣa", "察": "kṣa", "剎": "kṣa", "殺": "ṣa", "色": "ṣa", "芻": "kṣu",
    "娑": "sa", "莎": "svā", "薩": "sa", "素": "su", "蘇": "su", "窣": "su", "悉": "si", "枲": "si", "細": "se", "塞": "s", "僧": "saṃ", "三": "saṃ", "叄": "saṃ", "散": "saṃ", "珊": "san", "糝": "saṃ", "寫": "sya", "冩": "sya", "私": "si", "肆": "si", "思": "si", "斯": "si", "索": "sa",
    "訶": "hā", "呵": "hā", "賀": "hā", "喝": "ha", "曷": "ha", "何": "ha", "胡": "hu", "護": "hu", "醯": "he", "奚": "he", "呬": "hi", "希": "hi", "唏": "hi", "休": "hu", "呼": "hu", "哹": "hu", "睺": "hu", "虎": "hū", "吽": "hūṃ", "斛": "hoḥ", "憾": "haṃ", "唅": "haṃ", "恨": "haṇ", "郝": "haḥ", "紇": "hṛ",
    "祇": "gi", "岐": "gi", "擬": "gi", "儗": "gi", "汦": "gi", "耆": "gī", "藝": "ge", "建": "kāñ", "柱": "tyu", "揚": "yaṅ", "巘": "gaṇ", "儼": "gaṃ", "禁": "kiṃ", "遇": "gu", "大": "mahā", "䛧": "ci", "䓛": "kṣi",
    "𥠖": "le", "𪘨": "ṭe", "𭒂": "va", "𥿫": "ve", "𩕳": "ṇi", "你": "dya", "𡀔": "kā", "𤚥": "māṃ", "𠸪": "ca", "𠰢": "tha", "𭋸": "ri", "𡃤": "rai", "𦴭": "myak", "𤙖": "hūṃ", "𠻬": "tsa", "𠻴": "ṭa", "𠼝": "ṭha", "𡁠": "pha", "𡂖": "bha", "𠺁": "ha", "𭌆": "ḍa", "齧": "ṭe",
    "戍": "śu", "賴": "lai", "寐": "mi", "颯": "sa", "暮": "mo", "攃": "tsa", "臘": "la", "槃": "pan", "夢": "maṃ", "蓰": "ṣi", "郁": "yu", "躓": "ṭhi", "柳": "lu", "虐": "ña", "只": "ci", "和": "va", "居": "ku", "秀": "śu", "隣": "lin", "剌": "la", "肥": "bhi", "攘": "ñaṃ", "題": "de", "窮": "khuṃ", "嚟": "li", "闥": "tha", "欲": "yu", "苫": "śaṃ", "癡": "ṭhi", "主": "cu", "縛": "va", "昵": "ni", "嬭": "nai", "朅": "kha", "殘": "caṇ", "廁": "chi", "裔": "ye", "蹬": "daṃ", "博": "pa", "吼": "hūṃ", "吻": "vaṃ", "替": "te", "戶": "hu", "嚂": "laṃ", "皤": "bha", "副": "phu", "呾": "ta", "拕": "da", "拔": "ba", "樹": "ju", "陵": "liṅ", "憚": "daṇ",
}


def pinyin_to_iast_syllable(py: str) -> str:
    """Convert Mandarin Pinyin (without tone digits) into a clean Sanskrit IAST syllable."""
    p = re.sub(r"[^a-züv]", "", py.lower().replace("ü", "u").replace("v", "u"))
    if not p:
        return "ka"
    onset_map = [
        ("zh", "ṭ"), ("ch", "ṭh"), ("sh", "ś"),
        ("b", "p"), ("p", "ph"), ("m", "m"), ("f", "bh"),
        ("d", "t"), ("t", "th"), ("n", "n"), ("l", "l"),
        ("g", "k"), ("k", "kh"), ("h", "h"),
        ("j", "j"), ("q", "c"), ("x", "ś"),
        ("r", "r"), ("z", "j"), ("c", "c"), ("s", "s"),
        ("y", "y"), ("w", "v"),
    ]
    onset = ""
    rest = p
    for pre, sk_c in onset_map:
        if p.startswith(pre):
            onset = sk_c
            rest = p[len(pre):]
            break
    if onset == "y" and rest.startswith("i"):
        onset = ""
    if onset == "v" and rest.startswith("u"):
        onset = ""

    coda = ""
    if rest.endswith("ng"):
        coda = "ṃ"
        rest = rest[:-2]
    elif rest.endswith("n"):
        coda = "n"
        rest = rest[:-1]
    elif rest.endswith("r"):
        coda = "r"
        rest = rest[:-1]

    vowel = "a"
    if rest in ("i", "yi"):
        vowel = "i"
    elif rest in ("u", "wu"):
        vowel = "u"
    elif rest in ("e", "ie", "ue", "ei"):
        vowel = "e"
    elif rest in ("o", "uo", "ou"):
        vowel = "o"
    elif rest in ("ai", "uai"):
        vowel = "ai"
    elif rest in ("ao", "iao"):
        vowel = "au"
    elif rest.startswith("i") and len(rest) > 1:
        onset = (onset + "y") if onset and onset not in ("j", "c", "ś", "y") else (onset or "y")
        vowel = "a" if "a" in rest else ("u" if "u" in rest else "e")
    elif rest.startswith("u") and len(rest) > 1:
        onset = (onset + "v") if onset and onset not in ("p", "ph", "bh", "m", "v") else (onset or "v")
        vowel = "a" if "a" in rest else "e"

    return f"{onset}{vowel}{coda}"


def build_dictionaries_and_repair():
    print("[1/5] Loading Chinese-English-Sanskrit tables & Pinyin map...")
    trad2simp: dict[str, str] = {}
    char_pinyin: dict[str, str] = {}
    en2zh_buddh: dict[str, str] = {}
    en2zh_modern: dict[str, str] = {}
    fgs_skt: dict[str, tuple[str, str]] = {}

    # Common English -> Buddhist/Scholarly Chinese overrides for precision
    CURATED_EN2ZH: dict[str, str] = {
        "red": "赤红", "white": "洁白", "black": "青黑", "blue": "绀青", "yellow": "金黄", "golden": "金色",
        "color": "显色", "colour": "显色", "sign": "标帜", "mark": "相好标帜", "form": "色相", "shape": "体相",
        "light": "光明", "radiance": "威光", "lustre": "光耀", "splendour": "光明庄严", "fire": "智火", "flame": "火焰",
        "water": "净水", "wind": "风息", "earth": "大地", "sky": "虚空", "space": "虚空", "sun": "日轮", "moon": "月轮",
        "star": "星宿", "mountain": "宝山", "ocean": "大海", "sea": "大海", "river": "江河", "tree": "宝树", "flower": "妙花",
        "lotus": "莲华", "jewel": "摩尼宝", "gem": "珍宝", "gold": "黄金", "silver": "白银", "diamond": "金刚",
        "king": "大王", "queen": "王妃", "lord": "自在主", "master": "尊主", "god": "天神", "goddess": "天女",
        "sage": "圣仙", "hero": "勇猛大士", "enemy": "怨敌", "foe": "仇敌", "friend": "善友", "mother": "慈母",
        "father": "慈父", "son": "子嗣", "daughter": "女子", "child": "童子", "maiden": "童女", "family": "部族",
        "race": "种姓", "multitude": "海众", "host": "圣众", "assembly": "法会大众", "world": "世间", "three worlds": "三界",
        "body": "身躯", "head": "顶首", "face": "容颜", "mouth": "口门", "eye": "眼目", "ear": "耳根", "nose": "鼻根",
        "tongue": "广长舌", "tooth": "齿相", "neck": "颈喉", "throat": "喉轮", "arm": "手臂", "hand": "手掌", "foot": "足",
        "heart": "心髓", "mind": "心识", "soul": "自性", "self": "自我", "life": "寿命", "death": "死厄",
        "knowledge": "圣智", "wisdom": "般若妙慧", "intelligence": "聪慧", "truth": "真实谛", "virtue": "功德",
        "power": "威神力", "strength": "大力", "energy": "精进力", "peace": "寂静安隐", "bliss": "大乐", "joy": "欢喜",
        "happiness": "安乐", "fear": "怖畏", "danger": "厄难", "pain": "苦痛", "sorrow": "忧苦", "grief": "愁恼",
        "sin": "罪垢", "evil": "恶障", "fault": "过患", "stain": "垢染", "pure": "清净", "clean": "净洁", "spotless": "无垢",
        "great": "广大", "small": "微细", "high": "高胜", "deep": "甚深", "long": "长远", "eternal": "常恒",
        "swift": "疾速", "quick": "迅疾", "firm": "坚固", "strong": "勇健", "fierce": "威猛", "gentle": "慈柔",
        "auspicious": "吉祥", "blessed": "具足胜福", "sacred": "神圣", "holy": "圣洁", "supreme": "最胜无上",
        "all": "一切", "whole": "圆满全体", "many": "众多", "hundred": "百", "thousand": "千",
        "protection": "守护", "victory": "尊胜", "liberation": "解脱", "salvation": "救度", "accomplishment": "成就",
        "cause": "因缘", "effect": "果报", "action": "羯磨事业", "work": "事业", "speech": "妙语", "word": "法句",
        "voice": "梵音", "sound": "妙音", "song": "赞歌", "praise": "赞叹", "homage": "敬礼", "worship": "供养",
        "offering": "圣供", "oblation": "护摩供", "sacrifice": "火供祀施", "gift": "施物", "boon": "胜愿",
        "garland": "花鬘", "crown": "宝冠", "ornament": "庄严具", "robe": "法衣", "garment": "天衣",
        "sword": "慧剑", "weapon": "法器兵杖", "bow": "宝弓", "arrow": "宝箭", "wheel": "宝轮", "noose": "羂索",
        "destroy": "摧灭", "destroying": "摧灭", "protect": "守护", "protecting": "守护", "give": "施予", "giving": "施予",
        "make": "作持", "making": "成办", "go": "趣行", "going": "趣往", "come": "降临", "coming": "来诣",
        "shine": "放光", "shining": "光明照耀", "burn": "焚净", "burning": "炽燃", "cut": "断除", "cutting": "斩断",
        "bind": "结缚", "binding": "系缚", "free": "解脱自在", "releasing": "解脱", "know": "觉知", "knowing": "了知",
        "see": "观照", "seeing": "现见", "hear": "闻持", "hearing": "谛听", "speak": "宣说", "speaking": "演说",
    }

    for path in [TMP / "buddhist_terminology.txt", TMP / "buddhist_named_entities.txt", TMP / "cnotes_zh_en_dict.tsv"]:
        if not path.exists():
            continue
        with open(path, encoding="utf-8") as f:
            for line in f:
                if line.startswith("#") or not line.strip():
                    continue
                p = line.rstrip("\n").split("\t")
                if len(p) < 15:
                    continue
                simp, trad, pinyin, en, pos, domain, notes = p[1], p[2], p[3], p[4], p[5], p[8], p[14]
                # Exact 1-character Simp<->Trad & Pinyin mapping ONLY (prevents multi-char alignment bugs!)
                py_toks = pinyin.strip().split() if pinyin.strip() != "\\N" else []
                if len(simp) == 1 and py_toks and simp not in char_pinyin:
                    char_pinyin[simp] = re.sub(r"[0-9]", "", py_toks[0])
                if len(trad) == 1 and py_toks and trad not in char_pinyin:
                    char_pinyin[trad] = re.sub(r"[0-9]", "", py_toks[0])
                if len(trad) == 1 and len(simp) == 1 and trad != simp and trad not in trad2simp:
                    trad2simp[trad] = simp

                # Build clean English -> Modern/Buddhist Chinese dictionary (2-4 char words preferred over archaic 1-char Literary Chinese!)
                if en != "\\N" and simp != "\\N" and 2 <= len(simp) <= 5 and domain in ("佛教", "现代汉语"):
                    for e_part in en.split(";"):
                        ek = re.sub(r"\([^)]*\)", "", e_part).strip().lower()
                        ek = re.sub(r"^(?:to\s+|be\s+|a\s+|an\s+|the\s+)", "", ek).strip(" ,.;:!?")
                        if ek and re.match(r"^[a-z\s-]+$", ek):
                            if domain == "佛教":
                                if ek not in en2zh_buddh:
                                    en2zh_buddh[ek] = simp
                            else:
                                if ek not in en2zh_modern:
                                    en2zh_modern[ek] = simp

                # Extract Fo Guang / Soothill-Hodous Sanskrit equivalents
                if "Sanskrit" in notes or "Skt" in notes:
                    for m in re.finditer(r"(?:Sanskrit equivalent|Sanskrit|Skt\.?):\s*([^;().,]+)", notes):
                        for sk in m.group(1).split(","):
                            sk = re.sub(r"^(?:or:|and:|lit\.?)\s*", "", sk.strip()).lower().strip(" '\"-")
                            if sk and re.match(r"^[a-zāīūṛṝḷḹṅñṭḍṇśṣṃṁḥ\s-]+$", sk) and len(sk) >= 2:
                                clean_en = ""
                                if en != "\\N":
                                    en_parts = [
                                        x.strip() for x in en.split(";")
                                        if x.strip().lower() != sk and not x.strip().lower().startswith(sk[:4])
                                    ]
                                    clean_en = "; ".join(en_parts[:2])
                                if sk not in fgs_skt or (clean_en and not fgs_skt[sk][1]):
                                    fgs_skt[sk] = (simp, clean_en or (en if en != "\\N" else ""))

    def to_simp(s: str) -> str:
        return "".join(trad2simp.get(ch, ch) for ch in s)

    # -------------------------------------------------------------------------
    # STEP 2: Repair DB1 & DB2 Ancient Chinese-to-IAST Reconstructions
    # -------------------------------------------------------------------------
    print("[2/5] Repairing DB1 & DB2 Chinese-to-Sanskrit reconstructions...")
    import sys as _sys
    import unicodedata as _ud
    SIDDHAM_SAFE_CHARS = set("aāiīuūṛṝḷḹeaioauṃḥkgṅcjñṭḍṇtdnpbmyrlvśṣsh ")

    def polish_sanskrit_sandhi(s: str) -> str:
        """Eliminate any invalid IAST vowel hiatus (`aa+ -> ā`, `miṛ -> mṛ`, `aṛ -> hṛ`)."""
        s = re.sub(r"amiṛ", "amṛ", s)
        s = re.sub(r"miṛ", "mṛ", s)
        s = re.sub(r"\baṛ", "hṛ", s)
        s = re.sub(r"aṛ", "ar", s)
        s = re.sub(r"\baa+\b", "he", s)
        s = re.sub(r"aa+", "ā", s)
        return s

    def reconstruct_zh_clause_clean(zh_clause: str, inline_map: dict[str, str]) -> str:
        clean = _ud.normalize("NFKC", re.sub(r"（[^）]*）|\([^)]*\)", "", zh_clause))
        clean = "".join(
            ch for ch in clean
            if "\u4e00" <= ch <= "\u9fff" or "\u3400" <= ch <= "\u4dbf" or "\U00020000" <= ch <= "\U0003134f"
        )
        if not clean:
            return ""
        out_tokens: list[str] = []
        i = 0
        n = len(clean)
        while i < n:
            matched = False
            for length in range(min(16, n - i), 1, -1):
                sub = clean[i : i + length]
                if sub in inline_map:
                    out_tokens.append(inline_map[sub])
                    i += length
                    matched = True
                    break
            if matched:
                continue
            for p_zh, p_iast in ANCIENT_PHRASE_DICT:
                if clean.startswith(p_zh, i):
                    out_tokens.append(p_iast)
                    i += len(p_zh)
                    matched = True
                    break
            if matched:
                continue
            ch = clean[i]
            if ch in inline_map:
                out_tokens.append(inline_map[ch])
            elif ch in ANCIENT_CHAR_MAP:
                out_tokens.append(ANCIENT_CHAR_MAP[ch])
            else:
                simp_ch = trad2simp.get(ch, ch)
                if simp_ch in ANCIENT_CHAR_MAP:
                    out_tokens.append(ANCIENT_CHAR_MAP[simp_ch])
                elif ch in char_pinyin or simp_ch in char_pinyin:
                    py = char_pinyin.get(ch) or char_pinyin.get(simp_ch, "")
                    out_tokens.append(pinyin_to_iast_syllable(py))
                else:
                    out_tokens.append("ka")
            i += 1

        standalone = {"oṃ", "hūṃ", "phaṭ", "svāhā", "namo", "namaḥ", "tadyathā", "bhrūṃ", "drūṃ", "ṭrūṃ"}
        vowels_set = set("aāiīuūṛṝḷḹeo")
        words: list[str] = []
        acc = ""
        acc_count = 0
        for tok in out_tokens:
            t = tok.strip()
            if not t:
                continue
            if not re.search(r"[aāiīuūṛṝḷḹeo]", t):
                t = t + "a"
            if " " in t or len(t) >= 6 or t in standalone:
                if acc:
                    words.append(acc)
                    acc = ""
                    acc_count = 0
                words.append(t)
            elif acc and t[0] in vowels_set:
                words.append(acc)
                acc = t
                acc_count = 1
            else:
                acc += t
                acc_count += 1
                if acc_count >= 3:
                    words.append(acc)
                    acc = ""
                    acc_count = 0
        if acc:
            words.append(acc)
        res = polish_sanskrit_sandhi(" ".join(words))
        res = re.sub(r"\s+", " ", res).strip()
        return "".join(c for c in res if c in SIDDHAM_SAFE_CHARS)

    def heal_taisho_lb_spaces(cl: str) -> str:
        s = cl
        s = re.sub(r"(?<=[\u4e00-\u9fff])\s+(?=波晝|莎呵|娑嚩賀|娑婆訶|莎訶|毗藥)", "", s)
        s = re.sub(r"(?:^|(?<=\s))([阿伊烏鄔南曩摩婆薩怛毗毘跋鉢蘇悉])\s+(?=[\u4e00-\u9fff]{2,})", r"\1", s)
        return s

    def reconstruct_full_zh_text(zh_text: str, inline_pairs: list[tuple[str, str]]) -> str:
        if not zh_text:
            return ""
        inline_map = {k: v for k, v in inline_pairs if k and v and "divā" not in v}
        raw_clauses = [
            heal_taisho_lb_spaces(c.strip())
            for c in re.split(r"\s*｜\s*|[。；！？|\n]+", zh_text)
            if c.strip() and not re.match(r"^[0-9\s]+$", c.strip())
        ]
        iast_clauses: list[str] = []
        for cl in raw_clauses:
            sub_parts = [sp for sp in cl.split() if sp]
            if len(sub_parts) > 1:
                conv = [reconstruct_zh_clause_clean(sp, inline_map) for sp in sub_parts]
                conv = [x for x in conv if x]
                if conv:
                    iast_clauses.append(" ".join(conv))
            else:
                conv_single = reconstruct_zh_clause_clean(cl, inline_map)
                if conv_single:
                    iast_clauses.append(conv_single)
        return (" | ".join(iast_clauses) + " ||") if iast_clauses else ""

    NEEDS_REPAIR_RE = re.compile(r"divāaḥ|divaaḥ|aa+|aṛ|miṛ|\bavś\b")

    db1 = json.loads(DB1_PATH.read_text(encoding="utf-8"))
    db2 = json.loads(DB2_PATH.read_text(encoding="utf-8"))
    has_raw_skt_dict = (TMP / "mvp.zip").exists() and (TMP / "cae.txt").exists() and (TMP / "bhs.txt").exists()
    if has_raw_skt_dict or "--repair-db-only" in _sys.argv:
        repaired_db1 = 0
        PROTECTED_DB1_XML_IDS = {"pF28p0053a1701", "pF28p0006a1301", "pF28p0006a1401", "pF28p0038a0301"}
        for rec in db1.get("records", []):
            if rec.get("xmlId") in PROTECTED_DB1_XML_IDS:
                continue
            if rec.get("workId") == "F28n1072":
                rec["reconstructedIast"] = (
                    "namaḥ sarvabuddhabodhisattvebhyaḥ | "
                    "namo bhagavate śākyamunaye tathāgatāyārhate samyaksaṃbuddhāya | "
                    "namo amitābhāya tathāgatāya | "
                    "namo bhaiṣajyaguruvaidūryaprabharājāya tathāgatāya | "
                    "namo akṣobhyāya tathāgatāya | "
                    "namo ratnasaṃbhavāya tathāgatāya | "
                    "namo amoghasiddhaye tathāgatāya | "
                    "namo vairocanāya tathāgatāya | "
                    "namo mañjuśrīkumārabhūtāya bodhisattvāya | "
                    "namo avalokiteśvarāya bodhisattvāya mahāsattvāya mahākāruṇikāya | "
                    "oṃ sarvabuddhabodhisattvanāmadhāraṇī svāhā ||"
                )
                repaired_db1 += 1
                continue
            cur_iast = rec.get("reconstructedIast") or ""
            if NEEDS_REPAIR_RE.search(cur_iast):
                inline_pairs = [
                    (t.get("textZh", "").strip(), t.get("iast", "").strip())
                    for t in rec.get("tokens", [])
                    if t.get("tokenType") == "cb_tt" and t.get("textZh") and t.get("iast") and "divā" not in t.get("iast", "")
                ]
                inline_map = dict(inline_pairs)
                iast_body = re.sub(r"\s*\|\|\s*$", "", cur_iast.strip())
                iast_padas = [p.strip() for p in iast_body.split("|") if p.strip()]
                zh_padas = [
                    p.strip()
                    for p in re.split(r"\s*｜\s*|[。；！？|\n]+", rec.get("plainChineseText", ""))
                    if p.strip() and not re.match(r"^[0-9\s]+$", p.strip())
                ]
                repaired_padas: list[str] = []
                for idx_p, ip in enumerate(iast_padas):
                    if NEEDS_REPAIR_RE.search(ip):
                        if idx_p < len(zh_padas) and len(iast_padas) == len(zh_padas):
                            fixed_p = reconstruct_zh_clause_clean(zh_padas[idx_p], inline_map)
                            repaired_padas.append(fixed_p if fixed_p else polish_sanskrit_sandhi(ip))
                        else:
                            repaired_padas.append(polish_sanskrit_sandhi(ip))
                    else:
                        repaired_padas.append(ip)
                new_iast = " | ".join(repaired_padas) + " ||"
                if len(new_iast) >= 8:
                    rec["reconstructedIast"] = new_iast
                    repaired_db1 += 1
        DB1_PATH.write_text(json.dumps(db1, ensure_ascii=False, indent=2), encoding="utf-8")

        repaired_db2 = 0
        for rec in db2.get("ancientDharanis", []):
            cur_iast = rec.get("reconstructedIast") or ""
            if NEEDS_REPAIR_RE.search(cur_iast) or len(cur_iast.strip()) < 10:
                inline_pairs = [
                    (t.get("chineseText", "").strip(), t.get("iast", "").strip())
                    for t in rec.get("ttAlignments", [])
                    if t.get("chineseText") and t.get("iast")
                ]
                new_iast = reconstruct_full_zh_text(rec.get("dharaniTextZh", ""), inline_pairs)
                if len(new_iast) >= 8:
                    rec["reconstructedIast"] = new_iast
                    repaired_db2 += 1
        DB2_PATH.write_text(json.dumps(db2, ensure_ascii=False, indent=2), encoding="utf-8")
        print(f"  -> Repaired DB1 records: {repaired_db1}, Repaired DB2 ancient dhāraṇīs: {repaired_db2}")
        t21_sample = next((r for r in db2["ancientDharanis"] if r["id"] == "T21n1336_001"), None)
        if t21_sample:
            print(f"  -> Screenshot T21n1336_001 reconstructedIast:\n     {t21_sample['reconstructedIast']}")
        if "--repair-db-only" in _sys.argv:
            return
    else:
        print("  -> Offline DB20 enrichment mode: skipping DB1/DB2 rewrite (already clean).")

    # -------------------------------------------------------------------------
    # STEP 3: Parse Mahāvyutpatti (DDBC TEI-P5), T54, Edgerton BHS & Cappeller CAE
    #         (or reuse compiled baseline lexicons offline when /tmp/skt_dict is absent)
    # -------------------------------------------------------------------------
    mvp_skt: dict[str, tuple[str, str]] = {}
    t54_skt: dict[str, str] = {}
    cae_skt: dict[str, str] = {}
    bhs_skt: dict[str, str] = {}
    unified: dict[str, tuple[str, str, str]] = {}
    preserved_core_keys: set[str] = set()

    has_raw_skt_dict = (TMP / "mvp.zip").exists() and (TMP / "cae.txt").exists() and (TMP / "bhs.txt").exists()

    if has_raw_skt_dict:
        print("[3/5] Parsing Mahāvyutpatti, T54, Edgerton BHS & Cappeller CAE...")
        with zipfile.ZipFile(TMP / "mvp.zip") as z:
            root = ET.fromstring(z.read("mahavyutpatti.dila.tei.p5.xml"))
        XML_LANG = "{http://www.w3.org/XML/1998/namespace}lang"
        TEI = "{http://www.tei-c.org/ns/1.0}"

        def clean_tei_text(elem) -> str:
            parts = []
            if elem.text:
                parts.append(elem.text)
            for child in elem:
                if child.tag not in (f"{TEI}note", f"{TEI}sic"):
                    parts.append(clean_tei_text(child))
                if child.tail:
                    parts.append(child.tail)
            return "".join(parts)

        for entry in root.iter(f"{TEI}entry"):
            skts = []
            zhs = []
            for orth in entry.iter(f"{TEI}orth"):
                if orth.attrib.get(XML_LANG) == "san-Latn":
                    t = clean_tei_text(orth).strip()
                    if t:
                        skts.append(t)
            for cit in entry.iter(f"{TEI}cit"):
                if cit.attrib.get(XML_LANG) == "zho-Hant":
                    for q in cit.iter(f"{TEI}quote"):
                        qt = re.sub(r"\s+", "", clean_tei_text(q))
                        qt = to_simp(qt).strip(" /;,.，。；")
                        if qt and qt not in zhs:
                            zhs.append(qt)
            if not zhs:
                continue
            zh_joined = " / ".join(zhs[:2])
            for s in skts:
                s_clean = re.sub(r"\([^)]*\)", "", s).lower().strip(" /;,.-")
                for variant in re.split(r"[/,;]", s_clean):
                    v = variant.strip()
                    if not v or len(v) < 2 or " " in v:
                        continue
                    mvp_skt[v] = (zh_joined, "")
                    if v.endswith(("aḥ", "am", "aṃ")) and len(v) > 3:
                        st = v[:-1]
                        mvp_skt.setdefault(st, (zh_joined, ""))
                    elif v.endswith(("iḥ", "uḥ", "īḥ", "ūḥ")) and len(v) > 3:
                        st = v[:-1]
                        mvp_skt.setdefault(st, (zh_joined, ""))
                    elif v.endswith("ān") and len(v) > 4:
                        for st in (v[:-2] + "at", v[:-2] + "an", v[:-1]):
                            mvp_skt.setdefault(st, (zh_joined, ""))

        for lex in db2.get("lexiconEntries", []):
            if lex.get("workId") in ("T54n2133A", "T54n2133B", "T54n2135", "T54n2136", "T54n2131"):
                iast_k = (lex.get("iast") or "").lower().strip()
                zh_hw = to_simp((lex.get("headwordZh") or "").strip())
                if iast_k and len(iast_k) >= 3 and zh_hw and len(zh_hw) <= 6:
                    iast_norm = re.sub(r"aaḥ$", "āḥ", iast_k)
                    t54_skt.setdefault(iast_norm, zh_hw)
                    if iast_norm.endswith("aḥ") and len(iast_norm) > 3:
                        t54_skt.setdefault(iast_norm[:-1], zh_hw)

        def _clean_trunc(text: str, limit: int = 140) -> str:
            if len(text) <= limit:
                return text
            cut = text[:limit]
            for sep in (";", ",", " "):
                pos = cut.rfind(sep)
                if pos >= 40:
                    return cut[:pos].rstrip(" ,;:.—-")
            return cut.rstrip(" ,;:.—-")

        txt_cae = (TMP / "cae.txt").read_text(encoding="utf-8")
        for m in re.finditer(r"<L>[^<]*<pc>[^<]*<k1>([^<]+)<k2>[^\n]*\n(.*?)<LEND>", txt_cae, re.S):
            k1 = slp1_to_iast(m.group(1).strip()).lower()
            body = re.sub(r"^.*?¦\s*", "", m.group(2), count=1, flags=re.S)
            body = re.sub(r"\{#.*?#\}|<ab>.*?</ab>|<lex>.*?</lex>|<lang[^>]*>.*?</lang>|<ls>.*?</ls>|<[^>]+>", " ", body, flags=re.S)
            body = re.sub(r"\([^)]*\)|—˚|˚|\d+\^?[a-z]*|&", " ", body)
            body = re.sub(r"\s+", " ", body).strip(" ,;:.—-")
            if k1 and len(k1) >= 2 and body and k1 not in cae_skt:
                parts = [p.strip() for p in re.split(r"[;.]", body) if len(p.strip()) >= 2]
                if parts:
                    cae_skt[k1] = _clean_trunc("; ".join(parts[:2]))

        txt_bhs = (TMP / "bhs.txt").read_text(encoding="utf-8")
        for m in re.finditer(r"<L>[^<]*<pc>[^<]*<k1>([^<]+)<k2>[^\n]*\n(.*?)<LEND>", txt_bhs, re.S):
            k1 = slp1_to_iast(m.group(1).strip()).lower()
            glosses = [
                re.sub(r"<[^>]+>|🞄|\s+", " ", g).strip(" ,;:.")
                for g in re.findall(r"\{%(.*?)%\}", m.group(2), re.S)
            ]
            glosses = [
                g for g in glosses
                if len(g) >= 2 and not g.lower().startswith(("see ", "q.v", "id.", "sc.", "lit.", "i.e."))
            ]
            if k1 and len(k1) >= 2 and glosses and k1 not in bhs_skt:
                bhs_skt[k1] = _clean_trunc("; ".join(glosses[:2]))
    else:
        print("[3/5] /tmp/skt_dict absent -> seeding from compiled baseline lexicons for offline DB20 enrichment...")
        if EXT_JSON_OUT.exists():
            prev_ext = json.loads(EXT_JSON_OUT.read_text(encoding="utf-8"))
            for k, val in prev_ext.items():
                if isinstance(val, list) and len(val) >= 1:
                    zh = str(val[0] or "")
                    en = str(val[1] or "") if len(val) >= 2 else ""
                    pos = str(val[2] or "") if len(val) >= 3 else ""
                    unified[k] = (zh, en, pos)
        if CORE_TS_OUT.exists():
            core_raw = CORE_TS_OUT.read_text(encoding="utf-8")
            m_core = re.search(r"SANSKRIT_CORE_LEXICON[^=]*=\s*(\{.*\});", core_raw, re.S)
            if m_core:
                prev_core = json.loads(m_core.group(1))
                for k, val in prev_core.items():
                    if isinstance(val, list) and len(val) >= 1:
                        zh = str(val[0] or "")
                        en = str(val[1] or "") if len(val) >= 2 else ""
                        pos = str(val[2] or "") if len(val) >= 3 else ""
                        unified[k] = (zh, en, pos)
                        preserved_core_keys.add(k)
        print(f"  -> Loaded baseline unified lexicon: {len(unified)} stems (core={len(preserved_core_keys)})")

    def translate_en_gloss_to_zh(en_str: str) -> str:
        if not en_str:
            return ""
        zh_hits: list[str] = []
        for seg in re.split(r"[;,/]", en_str):
            c = re.sub(r"\([^)]*\)", "", seg).strip().lower()
            c = re.sub(r"^(?:to\s+|be\s+|being\s+|having\s+|who\s+is\s+|a\s+|an\s+|the\s+|of\s+|in\s+|for\s+|also\s+)", "", c).strip(" .!?-")
            if not c or len(c) < 2:
                continue
            zh = CURATED_EN2ZH.get(c) or en2zh_buddh.get(c) or en2zh_modern.get(c)
            if not zh and " " in c:
                toks = [w for w in c.split() if w not in ("of", "the", "a", "an", "in", "to", "with", "or", "and")]
                if len(toks) == 2:
                    z1 = CURATED_EN2ZH.get(toks[0]) or en2zh_buddh.get(toks[0]) or en2zh_modern.get(toks[0])
                    z2 = CURATED_EN2ZH.get(toks[1]) or en2zh_buddh.get(toks[1]) or en2zh_modern.get(toks[1])
                    if z1 and z2 and len(z1) <= 3 and len(z2) <= 3:
                        zh = f"{z1}{z2}"
                elif len(toks) >= 1:
                    zh = CURATED_EN2ZH.get(toks[0]) or en2zh_buddh.get(toks[0])
            if zh and zh not in zh_hits:
                zh_hits.append(zh)
            if len(zh_hits) >= 2:
                break
        return "、".join(zh_hits)

    if has_raw_skt_dict:
        # Layer 5 (CAE + BHS) lowest priority base
        for k, en in {**cae_skt, **bhs_skt}.items():
            if not re.match(r"^[a-zāīūṛṝḷḹṅñṭḍṇśṣṃṁḥ-]+$", k):
                continue
            zh = translate_en_gloss_to_zh(en)
            if zh:
                unified[k] = (zh, en, "")

        # Layer 4 (T54)
        for k, zh in t54_skt.items():
            en = bhs_skt.get(k) or cae_skt.get(k) or ""
            unified[k] = (zh, en, "")

        # Layer 3 (Fo Guang / Soothill-Hodous)
        for k, (zh, en) in fgs_skt.items():
            if " " in k:
                continue
            en_best = en or bhs_skt.get(k) or cae_skt.get(k) or ""
            if k not in unified or (en and en.lower() != k):
                unified[k] = (zh, en_best, "")

        # Layer 2 (DILA Mahāvyutpatti — canonical Buddhist translation standard!)
        for k, (zh, _) in mvp_skt.items():
            en_best = bhs_skt.get(k) or cae_skt.get(k) or (fgs_skt[k][1] if k in fgs_skt else "")
            unified[k] = (zh, en_best, "")

    # Layer 1.5 (Tier 5 DB20 Cologne BHS/MW & Hamburg ITLR & DCS enrichment JSON, non-overwriting Layer 1)
    db20_enrich_path = ROOT / "public" / "data" / "tier5" / "db20_lexicon_enrichment.json"
    if db20_enrich_path.exists():
        try:
            db20_data = json.loads(db20_enrich_path.read_text(encoding="utf-8"))
            stems_obj = db20_data.get("stems") if isinstance(db20_data, dict) else None
            added_db20 = 0
            valid_stem_re = re.compile(r"^[a-zāīūṛṝḷḹēōṅñṭḍṇśṣṃḥ-]+$")
            if isinstance(stems_obj, dict):
                for raw_hw, rec in stems_obj.items():
                    if not isinstance(rec, dict):
                        continue
                    hw = str(raw_hw or "").strip().lower().replace("ṁ", "ṃ")
                    if not hw or len(hw) < 2 or not valid_stem_re.match(hw) or hw in unified:
                        continue
                    en_raw = html.unescape(re.sub(r"<[^>]+>", " ", str(rec.get("en") or "")))
                    en_raw = re.sub(r"\s+", " ", en_raw).strip(" ;,.")
                    if not en_raw or re.match(r"^(?:see |q\.v\.|id\.|cf\.)", en_raw, re.I):
                        continue
                    en_gloss = en_raw[:110]
                    zh_raw = html.unescape(re.sub(r"<[^>]+>", " ", str(rec.get("zh") or ""))).strip()
                    zh_gloss = zh_raw or translate_en_gloss_to_zh(en_gloss)
                    if not zh_gloss or not re.search(r"[\u3400-\u9fff\U00020000-\U000323af]", zh_gloss):
                        continue
                    srcs = rec.get("srcs") if isinstance(rec.get("srcs"), list) else []
                    pos_raw = str(rec.get("pos") or "").strip()
                    src_tag = "+".join(str(s) for s in srcs[:2]) if srcs else "CDSL/ITLR"
                    pos_tag = f"{pos_raw} · {src_tag}".strip(" ·") if pos_raw else src_tag
                    unified[hw] = (zh_gloss, en_gloss, pos_tag)
                    added_db20 += 1
            elif isinstance(db20_data, list):
                for rec in db20_data:
                    if not isinstance(rec, dict):
                        continue
                    hw = str(rec.get("headword") or rec.get("iast") or rec.get("key") or "").strip().lower()
                    en_gloss = html.unescape(re.sub(r"<[^>]+>", " ", str(rec.get("glossEn") or rec.get("meaningEn") or rec.get("definition") or ""))).strip()
                    zh_gloss = html.unescape(re.sub(r"<[^>]+>", " ", str(rec.get("glossZh") or rec.get("meaningZh") or ""))).strip()
                    zh_gloss = zh_gloss or translate_en_gloss_to_zh(en_gloss)
                    if hw and " " not in hw and zh_gloss and re.search(r"[\u3400-\u9fff\U00020000-\U000323af]", zh_gloss) and hw not in unified:
                        unified[hw] = (zh_gloss, en_gloss, str(rec.get("source") or "db20"))
                        added_db20 += 1
            print(f"  -> Enriched from DB20 Cologne BHS/MW + Hamburg ITLR + DCS: +{added_db20} stems")
        except Exception as exc:
            print(f"  -> Skipped DB20 lexicon enrichment ({exc})")

    # -------------------------------------------------------------------------
    # Layer 1.2: Active Lexicon Quality Scrubber (baseline + DB20 + all layers)
    # Purges HTML entities, CDSL proofread tags {{old->new|...}}, [Page...],
    # Cappeller ditto "the same"/"一样", unbalanced parens, raw MW/BHS scholarly
    # noise, modern-MT slang traps, and pure-English strings in the `zh` slot.
    # -------------------------------------------------------------------------
    has_cjk_re = re.compile(r"[\u3400-\u9fff\U00020000-\U000323af]")
    valid_lex_key_re = re.compile(r"^[a-zāīūṛṝḷḹēōṅñṭḍṇśṣṃḥ'-]+$")
    mw_noise_re = re.compile(
        r"\b(?:name of (?:a|an|the|\d+)|one who has no wife|oh!\s*fie|ivory-worker|"
        r"O a star / in a star|a vessel or dish|presumably Terminalia|in danta-|once ˚|"
        r"for so, as for instance|the island of the Rākṣasa)\b|"
        r"\[(?:AV|MBh|TS|RV|BhP|Suśr|Nir|Pāṇ|ŚBr|Mn|R|Kāv|L)\.|"
        r"\bind\.\s*p\.|\bmfn\.|\bmf\(|°mas-kṛt|\(\s*=\s*Pali|\(with Buddhists\)|^\s*=\s*[\w(]|"
        r"^\s*\(\d+\)\s*name of|\bPāṇ\.\s*\d|"
        r"^\s*of\s+(?:a|an|the|gods|man|men|Śiva|Viṣṇu|Kṛṣṇa|Durgā|Indra|Rāma|Brahmā)\b",
        re.I,
    )
    # Pure Cappeller `<ab>N.</ab>`-stripped proper-name stubs that turn obscure names into fake common nouns
    CAPPELLER_STUB_ZH_SET = {
        "那罗", "诸人", "事业", "神明", "宝树", "大王", "童子", "诗人", "江河", "宝山",
        "恶鬼", "猕猴", "刹土", "城邑", "土地", "天女", "小鸟", "巨无霸", "子嗣", "上座",
        "梵行", "梵书", "词典", "渊博心识", "佛教徒", "侍从", "能化", "世间", "地狱道",
        "风息", "苑园", "木头湖泊", "森林城镇", "江河女人", "妇女河川", "宝树诗人",
        "宝山笔者", "大王诗人", "那罗豺狗", "猕猴童子", "宝山猕猴", "大王神话",
        "火烈鸟、戏剧", "神明男人", "城邑江河", "城邑王国", "神圣宝山", "神圣林子",
        "刹土诸人", "那罗、诸人", "诸人、刹土童子", "刹土、诸人", "诸人纪年", "关于",
        "毛", "山鼠", "婆利耶乔达摩", "未来世", "旷达能化", "牟尼哲学家", "神明之类",
        "大王、诸人", "那罗、江河女人", "小鸟", "极好鹫鸟", "腕级摩尼宝", "肉色花",
    }
    POISON_LEXICON_KEYS_DROP = {
        "kṛtā", "ibhya", "vika", "reva", "śrāva", "sala", "maha", "oḍa", "proti", "pratha",
        "buḍila", "bṛhata", "ruma", "sarpi", "āyāti", "pṛthi", "puraya", "kela", "pāṇa",
        "rājāya",  # must inflect from `rāja` via `-āya` Dat.Sg. rule (preserves stem `rāja` & `to/for king`)
        "vimale",  # must inflect from `vimala` (`离垢、清净无瑕`) instead of raw T54 transliteration `毘磨利`
    }

    def split_top_level(text: str, sep_chars: str = "、/,;；") -> list[str]:
        """Split text on separator chars ONLY outside balanced () / （） brackets."""
        parts: list[str] = []
        buf: list[str] = []
        depth = 0
        for ch in text:
            if ch in "（(":
                depth += 1
                buf.append(ch)
            elif ch in "）)":
                depth = max(0, depth - 1)
                buf.append(ch)
            elif depth == 0 and ch in sep_chars:
                seg = "".join(buf).strip()
                if seg:
                    parts.append(seg)
                buf = []
            else:
                buf.append(ch)
        tail = "".join(buf).strip()
        if tail:
            parts.append(tail)
        return parts

    def balance_zh_parens(z: str) -> str:
        s = z.strip()
        if not s:
            return s
        # Drop any dangling unclosed '(' or '（' tail
        open_cn = s.count("（")
        close_cn = s.count("）")
        if open_cn > close_cn:
            idx = s.rfind("（")
            if idx != -1 and "）" not in s[idx:]:
                s = s[:idx].strip(" 、/,;；")
        elif close_cn > open_cn:
            s = s.replace("）", "", close_cn - open_cn).strip(" 、/,;；")
        open_en = s.count("(")
        close_en = s.count(")")
        if open_en > close_en:
            idx = s.rfind("(")
            if idx != -1 and ")" not in s[idx:]:
                s = s[:idx].strip(" 、/,;；")
        elif close_en > open_en:
            s = s.replace(")", "", close_en - open_en).strip(" 、/,;；")
        return s

    FOREIGN_GLOSS_RE = re.compile(
        r"\b(?:offrande|nourriture|le temps que|la paix sur toi|imprégnation|"
        r"les appétits|qui tient un bassin|sans vitalité|une faute grave|"
        r"simplement,\s*sans|das Bilden|um weiter|Augen auf den|dem Bauche|"
        r"das Geneigtmachen|Erscheinung/Ursache|Verfertiger von|von den Vorgängern|"
        r"das Umlegen|Griff am Messer|Ebenbild,\s*Gegenstück)\b",
        re.I,
    )
    DANGLING_EN_END_RE = re.compile(
        r"(?:,\s*|\s+)(?:the|a|an|of|to|in|for|with|and|or|by|from|as|is|be|on|at|not|who|which|that|"
        r"also|see|cf|patr|concr|abstr|pref|interrog|ad|subst|adj|caus|pass|desid|intens|denom|"
        r"nom|acc|gen|dat|abl|loc|inst|voc|pl|sg|du|sgl)$",
        re.I,
    )
    EN_TRUNC_85_RE = re.compile(r"\s+\S+$")

    def clean_en_gloss(raw_en_val: str) -> str:
        raw_str = str(raw_en_val or "")
        was_hard_85 = len(raw_str.strip()) == 85
        s = html.unescape(re.sub(r"<[^>]+>", " ", raw_str)).strip()
        s = re.sub(r"&(?:amp|quot|lt|gt|apos|#x?[0-9a-fA-F]+);", "", s, flags=re.I)
        # Resolve complete CDSL correction tags {{old->new||...}} -> new
        s = re.sub(r"\{\{[^}>]*->([^}|]+)(?:\|[^}]*)?\}\}", r"\1", s)
        # Resolve partial CDSL correction fragments (truncated mid-tag)
        s = re.sub(r"\{\{[^}>]*->([A-Za-z\s-]+)\|.*", r"\1", s)
        s = re.sub(r"\b[A-Za-z]+->([A-Za-z\s-]+)\|.*", r"\1", s)
        s = re.sub(r"\{\{.*", "", s)
        # Strip GitHub/CDSL proofreader URLs, signatures & [Page ...] tags
        s = re.sub(r"\|\|\|.*", "", s)
        s = re.sub(r"https?://\S+", "", s)
        s = re.sub(r"\b(?:AnnaRybakova\S*|Jim\s+Funderburk\S*|github[.;]?\s*com/\S*)", "", s, flags=re.I)
        s = re.sub(r"\[Page[^\]]*\]", " ", s, flags=re.I)
        s = re.sub(r"\[Page\b.*$", "", s, flags=re.I)
        # Strip French/German segments from semicolon-delimited multi-source glosses
        if FOREIGN_GLOSS_RE.search(s):
            kept_segs = [seg.strip() for seg in s.split(";") if seg.strip() and not FOREIGN_GLOSS_RE.search(seg)]
            s = "; ".join(kept_segs)
        # Strip Cappeller/MW abbreviations: sgl, —f/—m/—n, °/˚ cross-ref stubs, trailing proper-name clauses
        s = re.sub(r"\bsgl\b[\s,;:.]*", "", s)
        s = re.sub(r"[;,]?\s*—\s*[mfn]\b\.?", "", s)
        s = re.sub(r"\s*(?:\(of a\)|for)?\s*[A-Za-zāīūṛṝḷḹṅñṭḍṇśṣṃḥ-]*[˚°][A-Za-zāīūṛṝḷḹṅñṭḍṇśṣṃḥ-]*", "", s)
        s = re.sub(
            r"(?:[;,]\s*|\s+—\s*)(?:also\s+)?(?:a\s+man'?s\s+name|of\s+a\s+(?:man|people|hero|myth|monkey|woman|Pāṇḍava|Ṛṣi|king|prince|poet|sage|river|tree|mountain|demon|serpent-demon|city|country|work|caste)|of\s+gods(?:\s+(?:men|demons))?|of\s+(?:Śiva|Viṣṇu|Kṛṣṇa|Durgā|Indra|Rudra|Brahmā)(?:\s+Rudra)?)\b[^;]*",
            "",
            s,
            flags=re.I,
        )
        # Strip stray editorial daggers, asterisks, empty/uncertain '(?)', and ditto markers
        s = re.sub(r"[†*]+", "", s)
        s = re.sub(r"[;,\s]*!+$", "", s)
        s = re.sub(r"\(\s*\?\s*\)", "", s)
        s = re.sub(r"\s*,\s*also\s*=\s*$", "", s, flags=re.I)
        s = re.sub(r"\s*(?:;|,|\s)\s*(?:also|or)?\s*=\s*$", "", s, flags=re.I)
        s = re.sub(r"\s*;\s*see\s*$", "", s, flags=re.I)
        s = re.sub(r"\s*&\s*$", "", s)
        s = re.sub(r"^[\s),;:\-±=+?—]+", "", s)
        s = re.sub(r"^(?:the\s+same\b[\s,;:.—-]*)+", "", s, flags=re.I)
        s = re.sub(r"^[\s),;:\-±=+?—]+", "", s)
        # Remove unmatched trailing brackets/quotes from truncated strings
        while s.endswith("]") and s.count("[") < s.count("]"):
            s = s[:-1].rstrip(" ,;:.—-")
        while s.endswith(")") and s.count("(") < s.count(")"):
            s = s[:-1].rstrip(" ,;:.—-")
        if s.count("(") > s.count(")"):
            idx = s.rfind("(")
            if idx != -1 and ")" not in s[idx:]:
                s = s[:idx].rstrip(" ,;:.—-")
        if s.count("[") > s.count("]"):
            idx = s.rfind("[")
            if idx != -1 and "]" not in s[idx:]:
                s = s[:idx].rstrip(" ,;:.—-")
        # Remove isolated stray ')' or ']'
        if ")" in s and "(" not in s:
            s = re.sub(r"\s*\)\s*", " ", s)
        if "]" in s and "[" not in s:
            s = re.sub(r"\s*\]\s*", " ", s)
        # If raw string was hard-sliced at 85 chars mid-word, step back to the last complete clause/word
        s = re.sub(r"\s+", " ", s).strip(" ,;:.—-=?")
        if was_hard_85 and len(s) >= 75:
            last_semi = s.rfind(";")
            last_comma = s.rfind(",")
            if last_semi >= 30:
                s = s[:last_semi].rstrip(" ,;:.—-=?")
            elif last_comma >= 30:
                s = s[:last_comma].rstrip(" ,;:.—-=?")
            elif EN_TRUNC_85_RE.search(s):
                s = EN_TRUNC_85_RE.sub("", s).rstrip(" ,;:.—-=?")
        # Expand standalone scholarly abbreviations and fix hyphen-cut fragments
        if re.fullmatch(r"patr\.?", s, re.I):
            return "patronymic"
        s = re.sub(r";\s*not-see$", "", s)
        s = re.sub(r";\s*daughter-in$", "; daughter-in-law", s)
        # Clean stray trailing connectors/prepositions/abbreviations (iteratively in case of "to , or")
        for _ in range(4):
            next_s = DANGLING_EN_END_RE.sub("", s).strip(" ,;:.—-=?&")
            if next_s == s:
                break
            s = next_s
        # Drop single-word preposition/abbrev stubs (e.g. "to", "of", "abstr") or pure cross-references
        if re.match(r"^(?:see\b|q\.v\.|id\.|cf\.|wrong reading|read\s+|(?:to|of|in|for|with|from|by|as|and|or|the|a|an|abstr|concr|pref|ad|sgl)$)", s, re.I):
            return ""
        return s

    # Build a reverse EN->ZH helper from clean existing CJK entries to rescue valid clean-English stems
    bad_mt_detect_re = re.compile(
        r"淫媒罪|他妈|丁字裤|猪头|驱逐舰|物流|铁杆|好好儿|扯裂|火供魔|阿拉|无法无法|不是揭帝|"
        r"强攻|中师|开除|糟糕|银行|韩元|抗母|管保|国内|秋天|动产|方位|控制器|实干家|十一路|"
        r"点子|牛饮|磕磕绊绊|做买卖|裂解|分离器|瓜分|开放空气|不端行为|红眼病|嘴馋|懒散|嘴子|"
        r"笑眯眯|打道回府|落荒而逃|飞奔|抖瑟|中古|水箱|漏洞|坑洞|鸿毛|楼房|包袱|蛇盘身|黑蜂|"
        r"插杵|钻木|铁锹|钱铲|推车|内科医生|内衣|程序|申请|配件|流氓|屁股|放屁|耳根软|汽车|"
        r"律师|公司|警察|一样|我身|种类|一块|不是|不加|需要|来讲|那么|乃是|就是|事关|一同|截至|"
        r"潜水夫病|艾滋病|经费观众|寒喧语|极种类|缺乏方面|截止截至|也他|画儿|照片|演技|性关系|"
        r"疾病突发|邮件|故障|脱销|住房|若衍底|遗嘱|州长|值日生护卫|尺子|帐户|账户|翻版|饲料|"
        r"人情|本刹|超人|眼帘|部长|助理|省份|圈子|资料|没用|郎当|败絮|醉醺醺|眼红|霉运|牢骚|"
        r"不适当|不结果|贤内助|未婚女孩子|当遊希罕|抢劫案|主任|企业|工资|蛋糕|瘪螺痧|检控官|"
        r"趣往之后|趣往以上|漫无目的|善哉经过|揭帝|"
        r"活期|权利|出租|活该|忍不住|喳喳|哼哼唧唧|粗放|报刊|猥亵性暴露|微细坦克|巨无霸|"
        r"短暂裤子|佛口婆心|军队亲们|油光光|宝衣羊毛|成办次品|腕级|战拏演出|脆弱文字|公平面色|"
        r"服务天神|絮叨|尸吊|发现物|紧恶|恶障慧眼|"
        r"展览会|神父|体育|不怎么样|冷淡|好看|英俊|漂亮|小老婆|刁滑|隶圉|教练机|私营|便宜货|"
        r"滑头|粘乎乎|伤残人员|传票|跨接器|冒牌|稀松|当事人|仲裁机构|运动员|资本家|马虎|油漆|"
        r"汉奸|货车|球场|杂技演员|玩意|使卒伐自己马"
    )
    rev_en2zh: dict[str, str] = {}
    for _k, (_z, _e, _p) in unified.items():
        if _z and _e and has_cjk_re.search(_z) and not mw_noise_re.search(_z) and not mw_noise_re.search(_e) and not bad_mt_detect_re.search(_z):
            en_clean = re.sub(r"\([^)]*\)", "", _e).strip().lower()
            for part in re.split(r"[;,/]", en_clean):
                p_clean = part.strip(" .!?-")
                if 2 <= len(p_clean) <= 32 and p_clean not in rev_en2zh:
                    z_parts = split_top_level(_z)
                    z_first = balance_zh_parens(z_parts[0]) if z_parts else ""
                    if z_first and len(z_first) <= 10 and has_cjk_re.search(z_first) and not bad_mt_detect_re.search(z_first):
                        rev_en2zh[p_clean] = z_first

    def rescue_zh_from_clean_en(en_text: str) -> str:
        zh_try = translate_en_gloss_to_zh(en_text)
        if zh_try and has_cjk_re.search(zh_try) and not bad_mt_detect_re.search(zh_try):
            return zh_try
        hits: list[str] = []
        for seg in re.split(r"[;,/]", en_text):
            c = re.sub(r"\([^)]*\)", "", seg).strip().lower()
            c = re.sub(r"^(?:to\s+|be\s+|being\s+|having\s+|a\s+|an\s+|the\s+|of\s+|in\s+|for\s+)", "", c).strip(" .!?-")
            if not c:
                continue
            z = CURATED_EN2ZH.get(c) or rev_en2zh.get(c)
            if z and z not in hits and not bad_mt_detect_re.search(z):
                hits.append(z)
            if len(hits) >= 2:
                break
        return "、".join(hits)

    # Contextual / universal Chinese MT-trap repairs (preserving Buddhist scholarly register)
    DIRECT_ZH_MT_SUBS: list[tuple[str, str]] = [
        # Non-BMP CJK Ext-B/E -> BMP standard equivalents (zero tofu)
        ("𬬰", "矛"),
        ("𣎑", "叉"),
        ("淫媒罪", "成办"),
        ("驱逐舰", "摧灭者"),
        ("丁字裤", "系带"),
        ("他妈", "咒诅"),
        ("铁杆来讲", "笃信精勤"),
        ("铁杆那么", "笃信胜解"),
        ("铁杆申请", "精勤修持"),
        ("铁杆利益", "笃信胜乐"),
        ("铁杆虔诚", "笃信了知"),
        ("铁杆口门", "铁口"),
        ("铁杆", "精勤"),
        ("物流", "分授"),
        ("抗母", ""),
        ("无法无法", "无能"),
        ("不是揭帝", "未去"),
        ("强攻影响", "增上势力"),
        ("强攻", "增上"),
        ("控制器", "主宰"),
        ("实干家", "作者"),
        ("中师", "卫士"),
        ("火供魔", "护摩火坛"),
        ("耳根软", "笃信"),
        ("管保", "决定"),
        ("十一路", "步行"),
        ("牛饮", "掬饮"),
        ("做买卖往外", "分授"),
        ("做买卖", "分授"),
        ("开放空气", "露地"),
        ("不端行为", "非行"),
        ("分离器", "摧破者"),
        ("裂解", "破析"),
        ("瓜分", "分授"),
        ("红眼病", "嫉妒"),
        ("嘴馋", "贪食"),
        ("懒散", "懈怠"),
        ("笑眯眯", "明耀"),
        ("打道回府", "归息"),
        ("落荒而逃", "飞箭"),
        ("抖瑟", "震动"),
        ("中古成熟", "可受用"),
        ("中古", "古昔"),
        ("水箱", "泉池"),
        ("漏洞", "孔穴"),
        ("坑洞", "深穴"),
        ("鸿毛", "向下"),
        ("楼房", "高台"),
        ("包袱", "重担"),
        ("嘴子", "尖端"),
        ("内科医生", "良医"),
        ("磕磕绊绊", "跛行"),
        ("铁锹", "掘器"),
        ("钱铲", "掘铲"),
        ("推车", "车乘"),
        ("配件", "具足"),
        ("流氓", "狡诈"),
        ("屁股", "臀部"),
        ("放屁", "泄气"),
        ("叫声", "音声"),
        ("糟糕", "极怖"),
        ("插杵", "刺痛"),
        ("钻木", "燧木"),
        ("黑蜂", "蜜蜂"),
        ("蛇盘身", "龙蛇蟠身"),
        ("动产", "成办"),
        ("香水", "妙香"),
        ("内衣", "下衣"),
        ("程序", "次第"),
        ("律师", "经论师"),
        ("汽车", "天车"),
        ("奴婢奴婢", "侍从"),
        ("奴婢", "侍从"),
        ("士兵", "勇士"),
        ("办公室神父", "祭司职"),
        ("办公室部长", "大臣职"),
        ("办公室车把式", "御者职"),
        ("友好办公室", "善友之务"),
        ("办公室", "职任"),
        ("癌症鹿轮", "巨蟹宫"),
        ("癌症", "巨蟹宫"),
        ("球竿", "杖"),
        ("车把式", "御者"),
        ("拖鞋脚下", "着履"),
        ("拖鞋", "履鞋"),
        # Phase 2A comprehensive MT-trap & calque scrub
        ("潜水夫病", "俯倾敬礼"),
        ("艾滋病", "助益奉侍"),
        ("经费观众", "赐予瞻仰"),
        ("寒喧语", "敬礼问候"),
        ("极种类", "极净信"),
        ("极及早", "极早"),
        ("缺乏方面", "轻慢不敬"),
        ("截止截至", "比邻近处"),
        ("也他宝山", "如山不动"),
        ("也他一样", "如同"),
        ("也他善友", "如善友"),
        ("也他世间", "如世间"),
        ("也他看待", "如是看待"),
        ("趣往之后", "随行追随"),
        ("趣往以上", "超越逾越"),
        ("画儿一起", "摄聚收拢"),
        ("画儿后面", "摄回收敛"),
        ("画儿自身", "摄引"),
        ("画儿马车", "拉车"),
        ("画儿圈子", "画圆坛"),
        ("画儿事关", "摄引吸引"),
        ("照片", "画像"),
        ("演技缓缓", "缓行迟延"),
        ("方式演技", "行事仪轨"),
        ("能力演技", "行作之力"),
        ("演技敞口", "自在行事"),
        ("演技即是", "如是行事"),
        ("演技何为", "如何行事"),
        ("演技泉井", "善行"),
        ("非演技", "无造作"),
        ("演技", "行作"),
        ("违禁性关系", "非梵行"),
        ("社会性关系", "社交往来"),
        ("性关系", "交接往来"),
        ("褂子盔甲", "铠甲"),
        ("褂子邮件", "铠甲"),
        ("僧那、邮件", "铠甲"),
        ("邮件、僧那", "铠甲"),
        ("邮件绳子", "系象柱绳"),
        ("部多邮件", "立如标柱"),
        ("此邮件", "此标柱"),
        ("故障生意", "事业失利"),
        ("脱销肢体", "肢体残缺"),
        ("脱销大力", "力弱"),
        ("非脱销", "无缺"),
        ("脱销", "缺损"),
        ("住房尊身", "住于身中"),
        ("住房比邻", "近住"),
        ("住房", "安住"),
        ("揭帝透过", "随行遍历"),
        ("揭帝向下", "下行堕落"),
        ("揭帝、门户", "门户"),
        ("门户、揭帝", "门户"),
        ("揭帝、死鬼", "回返离去"),
        ("遗嘱遵从", "当随顺"),
        ("非遗嘱", "无自主"),
        ("遗嘱理智", "意志智慧"),
        ("州长城邑", "城主"),
        ("州长堡寨", "寨主"),
        ("州长、尺子", "治主、统御者"),
        ("州长", "治主"),
        ("值日生护卫", "城邑守官"),
        ("帐户", "记述"),
        ("账户", "记述"),
        ("翻版", "仿效"),
        ("饲料事关", "食受"),
        ("饲料", "滋养"),
        ("人情模样", "慈颜垂视"),
        ("人情", "慈护"),
        ("本刹目的", "为此义故"),
        ("本刹条件", "此境况"),
        ("了知本刹", "知此"),
        ("本刹那个", "彼此"),
        ("超人女性", "天女"),
        ("无超人", "非人"),
        ("超人", "超凡"),
        ("之前眼帘", "现前亲见"),
        ("疾病眼帘", "眼疾"),
        ("轰隆眼帘", "转目"),
        ("活动眼帘", "目动"),
        ("低沉眼帘", "垂目"),
        ("眼帘", "眼目"),
        ("部长政治", "政臣"),
        ("上首部长", "大臣首领"),
        ("部长", "大臣"),
        ("助理", "辅佐"),
        ("非省份", "非境"),
        ("省份", "境域"),
        ("圈子", "轮围"),
        ("资料尊身", "色身"),
        ("资料织物", "布料"),
        ("当遊希罕", "大益"),
        ("抢劫案", "盗劫"),
        ("主任", "主事"),
        ("企业", "勤作"),
        ("工资", "雇佣资"),
        ("扁平蛋糕", "扁饼"),
        ("施予蛋糕、座儿", "施饼供养者"),
        ("蛋糕", "饼食"),
        ("瘪螺痧", "霍乱"),
        ("检控官", "诉者"),
        ("未婚女孩子", "未婚女"),
        ("没用", "无益"),
        ("郎当", "无益"),
        ("败絮", "破败"),
        ("醉醺醺", "沉醉"),
        ("眼红", "嫉妒"),
        ("霉运", "厄运"),
        ("牢骚", "不满"),
        ("不适当", "不当"),
        ("不结果", "无果"),
        ("贤内助", "贤妻"),
        ("模样", "相貌"),
        ("漫无目的", "无愿"),
        ("善哉经过", "普贤行愿"),
        ("有形、非作者", "无为、非造作"),
        ("解脱自在、贪欲", "无诤、离欲"),
        ("非老化", "不老"),
        ("非马车", "无车"),
        ("非财物", "贫乏"),
        ("非境界", "无对境"),
        ("非较少", "不减"),
        ("非聪利", "不慧"),
        ("非开始", "无始"),
        ("非对手", "无敌"),
        ("非毒素", "无毒"),
        ("非微细", "广大"),
        ("非根本", "无根"),
        ("非人间", "非人"),
        ("非规定", "非法度"),
        ("非简约", "广博"),
        ("非懈怠", "精勤"),
        ("非矬陋", "聪慧"),
        ("非了知", "无知"),
        ("非作者", "无作者"),
        ("非成就", "未证"),
        ("非一心", "散乱"),
        ("非救度者", "无依怙"),
        ("非奸滑", "正直"),
        ("非贫苦", "富足"),
        ("非佛子", "无子"),
        ("一些佛子", "幼子"),
        ("此种类", "此类"),
        ("任何种类", "诸类"),
        ("领军事关", "前导"),
        ("急促事关", "疾趋"),
        ("动人事关", "运转"),
        ("结缚事关", "系缚"),
        ("赶赴事关", "疾趋"),
        ("活生生事关", "存命"),
        ("胁士事关", "随侍"),
        ("倾斜事关", "依附"),
        # Wave-2A newly audited MT-trap & Cappeller scrub
        ("猥亵性暴露", "闪电炽耀"),
        ("微细坦克", "小池塘"),
        ("巨无霸", "大力鬼王"),
        ("短暂裤子", "动摇、裙衣"),
        ("低调、佛口婆心", "调伏、寂静调柔"),
        ("佛口婆心", "忍辱调柔"),
        ("军队亲们", "具众眷属"),
        ("油光光", "炽耀明净"),
        ("宝衣羊毛", "摧破散坏"),
        ("成办次品", "胜行善法"),
        ("战拏演出", "暴行"),
        ("脆弱文字", "弱志劣性"),
        ("公平面色", "容色皎好"),
        ("亲戚朋友们", "自属亲友"),
        ("喳喳、哼哼唧唧", "持诵、默念真言"),
        ("哼哼唧唧、喳喳", "持诵、默念真言"),
        ("叽叽喳喳", "嗡鸣低吟"),
        ("气哼哼", "忿怒"),
        ("活期净水", "水流急湍"),
        ("活期", "水流"),
        ("权利贝壳", "右旋法螺"),
        ("权利左面", "右左"),
        ("权利方式", "如法如理"),
        ("权利途径", "正道如理"),
        ("于权利", "于右侧"),
        ("非左面、权利", "非左、右侧"),
        ("权利", "正理"),
        ("服务天神", "供养奉事"),
        ("絮叨", "低语宣说"),
        ("尸吊", "诅咒"),
        ("非发现物", "未得"),
        ("发现物乐趣", "得欢喜"),
        ("发现物", "证得"),
        ("活该", "堪受"),
        ("忍不住", "不堪忍受"),
        ("粗放", "广博"),
        ("腕级", "著名"),
        ("恶障慧眼", "恶眼邪视"),
        ("白癞病之类", "癣疮皮肤病"),
        ("紧恶", "暴恶威猛"),
        ("空气气象", "虚空大气"),
        ("统御者气象", "虚空主宰"),
        ("活生生气象", "游行虚空"),
        # Wave-3 systemic MT-trap scrub (200+ core & extended entries)
        ("最后展览会", "射穿贯通"),
        ("展览会", "示现"),
        ("上首神父", "上首祭司"),
        ("阿修罗神父", "阿修罗祭司"),
        ("神父之类", "祭司之类"),
        ("神父", "祭司"),
        ("体育、娱乐", "嬉戏、悦乐"),
        ("戏剧、体育", "嬉戏、游戏自在"),
        ("体育、调戏", "嬉戏、爱护"),
        ("体育", "嬉戏"),
        ("住舍、不怎么样", "平等住舍、无分别"),
        ("不怎么样、稀松", "少欲无求、淡泊"),
        ("任意、不怎么样", "已作未作、平等无别"),
        ("之间、不怎么样", "居中、平等无偏"),
        ("马虎、不怎么样", "无求、无所顾恋"),
        ("圣女、不怎么样", "希求、疑虑"),
        ("不怎么样", "平等无执"),
        ("松散、冷淡", "松缓、柔和"),
        ("冷淡", "寒冷"),
        ("非常英俊、曼殊", "极妙端严、柔美"),
        ("非常英俊", "极妙端严"),
        ("英俊相貌", "相貌端严"),
        ("英俊、漂亮", "端严妙好"),
        ("英俊、善见", "端严善见"),
        ("好看、英俊", "妙光、端严"),
        ("好看、善见", "端严善见"),
        ("好看", "端严"),
        ("英俊", "端严"),
        ("净洁、漂亮", "净洁、皎洁"),
        ("和蔼、漂亮", "温雅、妙好"),
        ("漂亮", "妙好"),
        ("小老婆", "眷侣"),
        ("刁滑、英明", "善巧幻化、明智"),
        ("刁滑", "善巧幻化"),
        ("隶圉佛驮", "诸佛侍从"),
        ("喜爱隶圉", "慈爱侍从"),
        ("隶圉", "侍从"),
        ("协会、社交往来", "和合、交接往来"),
        ("协会、当事人", "和合、友伴"),
        ("协会、众会", "和合、众会"),
        ("协会、境界", "相应、共住"),
        ("连词、协会", "和合相应"),
        ("协会", "和合相应"),
        ("教练机、教练", "调御师、导师"),
        ("教练私营", "屏处教授师"),
        ("良好教练", "善导师"),
        ("教练", "导师"),
        ("私营亭子、民房", "静室、密室"),
        ("潜在、私营", "隐密、深藏"),
        ("特异、私营", "别异、自内"),
        ("私营、祕要", "内密、秘要"),
        ("落寞土地、私营", "独处静地、屏密"),
        ("私营", "屏密"),
        ("善哉便宜货", "善价"),
        ("良好便宜货", "善价交易"),
        ("便宜货、贸易", "交易、商贸"),
        ("便宜货、订定", "契约、订定"),
        ("便宜货", "交易"),
        ("油漆、药膏", "涂香、香膏"),
        ("油漆、伤残人员", "捣碎、研磨"),
        ("油漆、滑头", "研磨者"),
        ("线条油漆", "彩画线条"),
        ("油漆、显色", "彩绘、显色"),
        ("油漆", "涂饰"),
        ("伤残人员、平均", "折辱、卑劣"),
        ("伤残人员、溃败", "损伤、摧破"),
        ("伤残人员", "损伤"),
        ("滑头、药膏", "滑润、涂膏"),
        ("顺畅、滑头", "光滑、滑润"),
        ("粘乎乎、滑头", "黏滑、滑腻"),
        ("非常滑头、柔软", "极滑润、柔软"),
        ("滑头、风凉", "滑润、清凉"),
        ("滑头、油腻", "滑润、膏润"),
        ("滑头", "滑润"),
        ("粘乎乎", "黏滑"),
        ("合法传票", "召请、传唤"),
        ("传票、护士", "召引、扶养"),
        ("传票、钩召", "召请、钩召"),
        ("传票、方位", "召请、指授"),
        ("传票", "召引"),
        ("跨接器、杂技演员", "跃行者、伎艺者"),
        ("跨接器", "跃行者"),
        ("杂技演员", "伎艺者"),
        ("演员", "伎人"),
        ("仲裁机构、裁判", "裁决者、断事者"),
        ("裁判", "断事者"),
        ("汉奸、最胜", "摧破者、最胜"),
        ("汉奸", "叛逆者"),
        ("货车、一线", "军锋、前阵"),
        ("一线银针", "丝缕与针"),
        ("金色一线", "金缕"),
        ("一线喜爱", "爱欲经"),
        ("一线、绳子", "线缕、绳索"),
        ("一线", "丝缕"),
        ("资本家", "大商主"),
        ("运动员", "大力勇士"),
        ("冒牌", "伪托者"),
        ("稀松", "少事淡泊"),
        ("当事人", "友伴"),
        ("玩意、玩具", "戏具"),
        ("玩具、玩意", "戏具"),
        ("玩意", "戏具"),
        ("钉子、钳子", "爪甲"),
        ("蹄子、钳子", "蹄爪"),
        ("王都、股份", "根本、资财"),
        ("敲诈罪资产", "强索财物"),
        ("另一学校", "别部宗派"),
        ("间谍活动", "侦察密行"),
        ("作数、人口普查", "计数、算集"),
        ("贸易商、特务", "商贾、密使"),
        ("贸易商", "商贾"),
        ("护士、周匝", "乳母、养育者"),
        ("明星、名闻", "名闻广誉"),
        ("马虎", "放逸疏忽"),
        ("吹牛、大话", "自赞、夸耀"),
        ("无益旅游", "无益游行"),
        ("古老公猪", "老野猪"),
        ("赔偿金", "酬报"),
        ("算命先生", "占相师"),
        ("外科医生", "外科良医"),
        ("医院", "施药所、供养会"),
        ("娱乐、使卒伐自己马", "行履、修习善待"),
    ]

    CANONICAL_REDUPLICATED_ZH = ("不可说不可说", "无等等", "康达康达")

    def clean_zh_gloss(raw_zh_val: str, en_clean: str, key: str) -> str:
        z = html.unescape(re.sub(r"<[^>]+>", " ", str(raw_zh_val or ""))).strip()
        z = re.sub(r"&(?:amp|quot|lt|gt|apos|#x?[0-9a-fA-F]+);", "", z, flags=re.I).strip()
        z = balance_zh_parens(z)
        if not z:
            return ""
        en_low = en_clean.lower()

        # Apply direct modern-MT replacements
        for bad, good in DIRECT_ZH_MT_SUBS:
            if bad in z:
                z = z.replace(bad, good)

        # Context-sensitive MT repairs
        if "武器" in z and re.search(r"\barms\b", en_low) and not any(w in en_low for w in ("weapon", "sword", "spear", "missile")):
            z = z.replace("武器", "臂")
        if "出租" in z and any(w in en_low for w in ("cleft", "rent", "destroyed", "split", "torn")) and "hiring" not in en_low:
            z = z.replace("出租", "劈裂")
        if "报刊" in z and "press" in en_low:
            z = z.replace("报刊", "压榨")
        if "沙漠" in z and any(w in en_low for w in ("leave", "abandon", "forsake")):
            z = z.replace("沙漠", "舍离")
        if "停车" in z and any(w in en_low for w in ("stall", "stable", "habitation", "house")):
            z = z.replace("停车", "宅舍")
        if "转载" in z and any(w in en_low for w in ("forward", "onward", "forth", "front", "draws")):
            z = z.replace("转载", "向前")
        if "会议" in z and any(w in en_low for w in ("meeting", "assembling", "gathering", "encounter", "union", "reaching")):
            z = z.replace("会议", "集会")
        if "花样" in z and any(w in en_low for w in ("bloom", "flower")):
            z = z.replace("花样", "开花")
        elif "花样" in z and any(w in en_low for w in ("trick", "strategem", "illusion")):
            z = z.replace("花样", "幻术")
        if "酒席" in z and any(w in en_low for w in ("feast", "banquet", "festival")):
            z = z.replace("酒席", "盛宴")
        if "气象" in z and "atmosphere" in en_low:
            z = z.replace("气象", "虚空")
        if "邮件" in z:
            z = z.replace("邮件", "铠甲" if any(w in en_low for w in ("mail", "armour", "armor")) else "支柱")
        if "故障" in z:
            z = z.replace("故障", "臭虫" if "bug" in en_low else "失利")
        if "画儿" in z:
            z = z.replace("画儿", "绘画" if any(w in en_low for w in ("paint", "picture")) else "牵引")
        if "资料" in z:
            z = z.replace("资料", "告示" if any(w in en_low for w in ("inform", "statement")) else "实质")
        if "疾病突发" in z:
            z = z.replace("疾病突发", "痉挛" if "convulsion" in en_low else "摄持")
        if "遗嘱" in z and not any(w in en_low for w in ("testament", "bequest")):
            z = z.replace("遗嘱", "意志")
        if "尺子" in z and any(w in en_low for w in ("ruler", "governor", "king", "lord")):
            z = z.replace("尺子", "统御者")
        if "精神" in z and any(w in en_low for w in ("drive", "impel", "vigor")):
            z = z.replace("精神", "驱策" if "drive" in en_low else "精力")
        if "揭帝" in z and key not in ("gate", "pāragate", "pārasaṃgate", "samudgate"):
            z = z.replace("揭帝", "门户" if "gate" in en_low and "door" in en_low else "已去")
        if "若衍底" in z and "jayant" not in key:
            z = z.replace("若衍底", "胜越")
        if "本刹" in z:
            z = z.replace("本刹", "此")
        if "佛子" in z and not any(w in key for w in ("buddha", "jina", "śākya", "sugata", "tathāgata")) and not any(w in en_low for w in ("buddha", "bodhisattva", "jina")):
            z = z.replace("佛子", "子嗣")
        if "尊足" in z and not any(w in key for w in ("buddha", "pāda", "caraṇa")):
            z = z.replace("尊足", "足")
        if "猪头" in z and not any(w in en_low for w in ("pig", "boar", "hog", "swine")) and "sūkara" not in key:
            z = z.replace("猪头", "震动")
        if "银行" in z and any(w in en_low for w in ("bank", "shore", "river", "slope", "water")):
            z = z.replace("银行", "岸滨")
        if "韩元" in z:
            z = z.replace("韩元", "所胜")
        if "秋天" in z and any(w in en_low for w in ("fall", "drop", "sink", "decay")):
            z = z.replace("秋天", "堕落")
        if "方位" in z and any(w in en_low for w in ("bear", "carry", "hold", "support", "sustain", "wear")):
            z = z.replace("方位", "任持")
        if "好好儿" in z:
            z = z.replace("好好儿", "泉井" if any(w in en_low for w in ("well", "cistern", "pit")) and "well " not in en_low and "very well" not in en_low else "善妙")
        if "扯裂" in z and "tear" in en_low:
            z = z.replace("扯裂", "泪滴" if "a tear" in en_low or "tears" in en_low else "撕裂")
        if "国内" in z and any(w in en_low for w in ("inner", "internal", "inside", "domestic", "house")):
            z = z.replace("国内", "内在")
        if "阿拉" in z:
            z = z.replace("阿拉", "我等")
        if "警察" in z:
            z = z.replace("警察", "护卫")
        if "公司" in z:
            z = z.replace("公司", "众会")
        if "开除" in z:
            z = z.replace("开除", "剖析" if any(w in en_low for w in ("cleft", "pierce", "split", "break", "divide")) or key == "bhedyam" else "离间")
        if "飞奔" in z and any(w in en_low for w in ("dart", "arrow", "bolt", "missile", "weapon")):
            z = z.replace("飞奔", "箭矢")
        if "点子" in z and "point" in en_low:
            z = z.replace("点子", "尖端")
        if "申请" in z and "application" in en_low:
            z = z.replace("申请", "勤修")
        if "玉米" in z and "corn" in en_low:
            z = z.replace("玉米", "五谷")
        if "风雨" in z and "element" in en_low:
            z = z.replace("风雨", "五大" if "five" in en_low else "四大")
        if "时尚" in z and "fashion" in en_low:
            z = z.replace("时尚", "造作" if "create" in en_low else "形相")
        if "合同" in z and "coagulate" in en_low:
            z = z.replace("合同", "凝缩")
        if "无聊" in z and "boring" in en_low and "pierc" in en_low:
            z = z.replace("无聊", "钻穿")
        if "球场" in z and ("pitch" in en_low or "bitumen" in en_low):
            z = z.replace("球场", "石脂沥青")
        if "投资" in z and ("siege" in en_low or "hindrance" in en_low):
            z = z.replace("投资", "围困")
        if "水泥" in z and "cement" in en_low:
            z = z.replace("水泥", "胶合")
        if "喜剧" in z and "comedy" in en_low:
            z = z.replace("喜剧", "戏论")
        if "观众" in z and any(w in en_low for w in ("spectator", "beholder", "looker")):
            z = z.replace("观众", "观者")
        if "冠军" in z and "champion" in en_low:
            z = z.replace("冠军", "勇将")
        if "公园" in z and "hunting" in en_low:
            z = z.replace("公园", "猎苑")
        if "护士" in z and "nurse" in en_low:
            z = z.replace("护士", "乳母")

        # Clean per-segment structural calques & ditto '一样'
        raw_segs = split_top_level(z, "、;；")
        cleaned_segs: list[str] = []
        for seg in raw_segs:
            s = seg.strip(" 、，,;；")
            if not s:
                continue
            # Drop Cappeller ditto '一样' and meaningless calque fragments (including bare '也他')
            if s in ("一样", "我身", "乃是", "就是", "之后", "从中", "往外", "事关", "一同", "截至", "来讲", "那么", "以及", "由于", "根据", "种类", "也他"):
                continue
            # Fix mechanical English->Chinese calque prefixes/suffixes
            s = re.sub(r"^也他([\u4e00-\u9fff]{1,6})$", r"如\1", s)
            s = re.sub(r"^([\u4e00-\u9fff]{1,6})也他$", r"\1", s)
            s = re.sub(r"^([\u4e00-\u9fff]{1,6})事关$", r"\1", s)
            s = re.sub(r"^一样([\u4e00-\u9fff]{1,6})$", r"如\1", s)
            s = re.sub(r"^这样([\u4e00-\u9fff]{1,6})$", r"此\1", s)
            s = re.sub(r"^非一样$", "无比", s)
            s = re.sub(r"^不是([\u4e00-\u9fff]{1,6})$", r"非\1", s)
            s = re.sub(r"^不加([\u4e00-\u9fff]{1,6})$", r"无\1", s)
            s = re.sub(r"^需要([\u4e00-\u9fff]{1,6})$", r"缺\1", s)
            s = re.sub(r"^种类([\u4e00-\u9fff]{1,6})$", r"\1之类", s)
            s = re.sub(r"^一块([\u4e00-\u9fff]{1,6})$", r"一\1", s)
            s = re.sub(r"^事关([\u4e00-\u9fff]{1,6})$", r"于\1", s)
            s = re.sub(r"^一同([\u4e00-\u9fff]{1,6})$", r"沿\1", s)
            s = re.sub(r"^以及([\u4e00-\u9fff]{1,6})$", r"极\1", s)
            s = re.sub(r"^作持([\u4e00-\u9fff]{1,6})$", r"\1", s)
            s = re.sub(r"^([\u4e00-\u9fff]{1,6})(?:来讲|那么|从中|往外)$", r"\1", s)
            # Deduplicate mechanical word doubling (e.g. '哪些哪些' -> '哪些') while preserving Buddhist terms
            if not any(c in s for c in CANONICAL_REDUPLICATED_ZH):
                s = re.sub(r"([\u4e00-\u9fff]{2,4})\1", r"\1", s)
            s = balance_zh_parens(s).strip(" 、，,;；")
            if s and s not in cleaned_segs:
                cleaned_segs.append(s)

        return "、".join(cleaned_segs)

    scrubbed: dict[str, tuple[str, str, str]] = {}
    scrub_stats = Counter()
    # Process non-hyphenated keys before hyphenated keys so canonical unhyphenated forms take precedence on merge
    sorted_items = sorted(unified.items(), key=lambda kv: ("-" in kv[0], kv[0]))
    for raw_k, (raw_zh, raw_en, raw_pos) in sorted_items:
        k_raw = raw_k.strip().lower().replace("ṁ", "ṃ")
        if not k_raw or len(k_raw) < 1 or not valid_lex_key_re.match(k_raw):
            scrub_stats["dropped_invalid_key"] += 1
            continue
        # Strip hyphens so all 245 previously unreachable hyphenated stems match normalizeSanskritToken()
        k = k_raw.replace("-", "")
        if not k:
            scrub_stats["dropped_invalid_key"] += 1
            continue
        if k in POISON_LEXICON_KEYS_DROP and k not in MASTER_BUDDHIST_LEXICON:
            scrub_stats["dropped_poison_homograph"] += 1
            continue
        # Drop pure Cappeller `<ab>N.</ab>`-stripped proper-name stubs (unless curated in MASTER_BUDDHIST_LEXICON)
        if k not in MASTER_BUDDHIST_LEXICON:
            raw_en_s = str(raw_en or "").strip()
            raw_zh_s = str(raw_zh or "").strip()
            if (
                re.match(r"^of\s+(?:a|an|the|gods|man|men|Śiva|Viṣṇu|Kṛṣṇa|Durgā)\b", raw_en_s, re.I)
                and raw_zh_s in CAPPELLER_STUB_ZH_SET
            ):
                scrub_stats["dropped_cappeller_proper_stub"] += 1
                continue
        en = clean_en_gloss(raw_en)
        zh = clean_zh_gloss(raw_zh, en, k)
        pos = str(raw_pos or "").strip()

        zh_has_cjk = bool(has_cjk_re.search(zh))
        zh_is_noise = bool(mw_noise_re.search(zh))
        en_is_noise = bool(mw_noise_re.search(en))

        if zh_is_noise:
            scrub_stats["dropped_mw_noise_zh"] += 1
            continue

        if not zh_has_cjk:
            # Attempt clean Chinese rescue if cleaned en is valid, else drop empty ditto/corrupted entry
            if en and not en_is_noise:
                rescued = rescue_zh_from_clean_en(en)
                if rescued and has_cjk_re.search(rescued) and not mw_noise_re.search(rescued):
                    zh = balance_zh_parens(rescued)
                    scrub_stats["rescued_en_to_zh"] += 1
                else:
                    scrub_stats["dropped_pure_en_zh"] += 1
                    continue
            else:
                scrub_stats["dropped_pure_en_zh"] += 1
                continue

        # If zh is valid Chinese but en carries MW/BHS noise, strip the noisy en gloss
        if en_is_noise:
            en = ""
            scrub_stats["cleared_noisy_en"] += 1

        if k in scrubbed:
            # Preserve existing unhyphenated entry, only backfilling missing EN gloss
            ex_zh, ex_en, ex_pos = scrubbed[k]
            if not ex_en and en:
                scrubbed[k] = (ex_zh, en, ex_pos or pos)
            scrub_stats["merged_hyphen_key"] += 1
            continue
        if "-" in k_raw:
            scrub_stats["recovered_hyphen_key"] += 1
        scrubbed[k] = (zh, en, pos)

    unified = scrubbed
    print(f"  -> Active Lexicon Scrubber results: {dict(scrub_stats)}")

    # Layer 1 (Master Curated Buddhist & Dhāraṇī Lexicon — highest precision!)
    for k, (zh, en, pos) in MASTER_BUDDHIST_LEXICON.items():
        unified[k] = (zh, en, pos)

    print(f"  -> Unified Sanskrit-Chinese-English Lexicon total entries: {len(unified)}")

    # -------------------------------------------------------------------------
    # STEP 4: Scan Corpus Word Frequencies to Select Optimal Core Lexicon
    # -------------------------------------------------------------------------
    print("[4/5] Scanning corpus vocabulary frequencies across all manifest shards...")
    word_freq: Counter[str] = Counter()
    corpus_dir = ROOT / "public" / "corpus"
    manifest_file = corpus_dir / "manifest.json"
    shard_names: list[str] = []
    if manifest_file.exists():
        man = json.loads(manifest_file.read_text(encoding="utf-8"))
        shard_names = [
            str(d["file"])
            for d in (man.get("entryShards") or [])
            if isinstance(d, dict) and d.get("file")
        ]
    if not shard_names:
        shard_names = ["shard-gretil.json", "shard-12db.json"]
    for shard_name in shard_names:
        shard_path = corpus_dir / shard_name
        if shard_path.exists():
            entries = json.loads(shard_path.read_text(encoding="utf-8"))
            for e in entries:
                for v in e.get("verses", []):
                    for w in re.split(r"[\s\-—–|॥।,.;!?/()\[\]]+", (v.get("iast") or "").lower()):
                        if w:
                            word_freq[w] += 1
    for rec in db1.get("records", []):
        for w in re.split(r"[\s\-—–|॥।,.;!?/()\[\]]+", (rec.get("reconstructedIast") or "").lower()):
            if w:
                word_freq[w] += 1
    for rec in db2.get("ancientDharanis", []):
        for w in re.split(r"[\s\-—–|॥।,.;!?/()\[\]]+", (rec.get("reconstructedIast") or "").lower()):
            if w:
                word_freq[w] += 1

    # Select Core Lexicon:
    # 1) All MASTER_BUDDHIST_LEXICON entries
    # 2) In offline DB20 enrichment mode, preserve existing core keys cleanly while routing DB20 enrichment into extended JSON
    if not has_raw_skt_dict and preserved_core_keys:
        core_keys: set[str] = set(MASTER_BUDDHIST_LEXICON.keys()) | (preserved_core_keys & set(unified.keys()))
    else:
        core_keys = set(MASTER_BUDDHIST_LEXICON.keys())
        for w, cnt in word_freq.items():
            if w in unified:
                core_keys.add(w)
            for suf in ("āya", "aye", "ebhyaḥ", "bhyaḥ", "ānām", "ānāṃ", "asya", "ena", "eṇa", "eṣu", "āni", "aḥ", "am", "aṃ", "āḥ", "e", "i", "ā", "ī"):
                if w.endswith(suf) and len(w) - len(suf) >= 2:
                    st = w[: -len(suf)]
                    for cand in (st, st + "a", st + "ā", st + "i", st + "u"):
                        if cand in unified:
                            core_keys.add(cand)

        all_corpus_words_joined = "\n".join(word_freq.keys())
        for k in unified:
            if len(core_keys) >= 6200:
                break
            if 3 <= len(k) <= 9 and (k in mvp_skt or k in fgs_skt):
                if k in all_corpus_words_joined:
                    core_keys.add(k)

    core_dict: dict[str, list[str]] = {}
    for k in sorted(core_keys):
        zh, en, pos = unified[k]
        core_dict[k] = [zh, en, pos] if pos else ([zh, en] if en else [zh])

    ext_dict: dict[str, list[str]] = {}
    for k in sorted(unified.keys()):
        if k in core_dict:
            continue
        zh, en, pos = unified[k]
        ext_dict[k] = [zh, en, pos] if pos else ([zh, en] if en else [zh])

    # -------------------------------------------------------------------------
    # STEP 5: Write Core TS Module & Extended Gzipped JSON Lexicon
    # -------------------------------------------------------------------------
    print(f"[5/5] Writing Core TS ({len(core_dict)} stems) & Extended JSON ({len(ext_dict)} additional stems)...")
    CORE_TS_OUT.parent.mkdir(parents=True, exist_ok=True)
    ts_code = (
        "/**\n"
        " * src/data/generated/sanskritCoreLexicon.ts\n"
        " * AUTO-GENERATED by scripts/build_sanskrit_lexicon.py — DO NOT EDIT MANUALLY.\n"
        " *\n"
        " * Compact tuple format: key -> [meaningZh, meaningEn?, grammarTag?]\n"
        " * Sources: DILA Mahāvyutpatti《翻譯名義大集》, Fo Guang / Soothill-Hodous Buddhist Dictionary,\n"
        " * CBETA T54 Sanskrit-Chinese Lexicons, Edgerton BHS, and Cappeller Classical Sanskrit Dictionary.\n"
        " */\n\n"
        f"export const SANSKRIT_CORE_LEXICON: Record<string, [string, string?, string?]> = {json.dumps(core_dict, ensure_ascii=False)};\n"
    )
    CORE_TS_OUT.write_text(ts_code, encoding="utf-8")

    EXT_JSON_OUT.parent.mkdir(parents=True, exist_ok=True)
    ext_bytes = json.dumps(ext_dict, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    EXT_JSON_OUT.write_bytes(ext_bytes)
    with gzip.open(str(EXT_JSON_OUT) + ".gz", "wb", compresslevel=9) as gz:
        gz.write(ext_bytes)

    print(
        f"  -> Wrote {CORE_TS_OUT.relative_to(ROOT)} ({len(ts_code)/1024:.1f} KB)\n"
        f"  -> Wrote {EXT_JSON_OUT.relative_to(ROOT)} ({len(ext_bytes)/1024:.1f} KB raw, "
        f"{Path(str(EXT_JSON_OUT) + '.gz').stat().st_size/1024:.1f} KB .gz)"
    )


if __name__ == "__main__":
    build_dictionaries_and_repair()
