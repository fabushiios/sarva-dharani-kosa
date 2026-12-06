#!/usr/bin/env python3
"""
tests/unit/test_qa_heirloom.py

Comprehensive offline unit test suite for the Hardened Heirloom Academic QA Engine
(`scripts/verify_translations_qa.py`, Milestone M2: Live Bugs 1–2 + Blind Spots 1–18 +
All 28 Languages Zero-FP + CLI / Manifest + ReDoS / Linear-Time Performance).

Pure Python 3.12 stdlib + pytest (100% offline).
"""
from __future__ import annotations

import gzip
import json
import pathlib
import sys
import time
from typing import Any

import pytest

REPO_ROOT = pathlib.Path(__file__).resolve().parents[2]
SCRIPTS_DIR = REPO_ROOT / "scripts"
if str(SCRIPTS_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPTS_DIR))

import verify_translations_qa as qa  # noqa: E402


# ==============================================================================
# Shared Builders & 28-Language Authentic Golden Fixture Matrix
# ==============================================================================

DEFAULT_SRC_TITLE = "般若波羅蜜多心經"
DEFAULT_SRC_BYLINE = "唐 玄奘譯"
DEFAULT_DHARANI = "揭諦揭諦 波羅揭諦 波羅僧揭諦 菩提薩婆訶"
DEFAULT_IAST = "gate gate pāragate pārasaṃgate bodhi svāhā"
DEFAULT_IPA = "ɡɐteː ɡɐteː pɑːɾɐɡɐteː pɑːɾɐsɐŋɡɐteː boːdʱɪ sʋɑːɦɑː"

DEFAULT_SRC_PARAGRAPHS: list[list[str]] = [
    ["t", "No. 251 [Nos. 250, 252-255]"],
    ["h", "般若波羅蜜多心經"],
    [
        "t",
        "觀自在菩薩行深般若波羅蜜多時，照見五蘊皆空，度一切苦厄。若有善男子善女人受持讀誦此經，一切罪障悉皆消滅。",
    ],
    [
        "t",
        "「我今說隨求，愍念諸有情。 此大陀羅尼，能摧難調者。 一切諸重罪，聞者悉消滅。 諸天常守護，所願皆成就。」",
    ],
    ["d", DEFAULT_DHARANI],
]


def _make_src(
    canon_id: str = "T08n0251",
    paragraphs: list[list[str]] | None = None,
    title: str = DEFAULT_SRC_TITLE,
    byline: str = DEFAULT_SRC_BYLINE,
) -> dict[str, Any]:
    return {
        "id": canon_id,
        "collection": canon_id[0],
        "vol": canon_id[:3],
        "title": title,
        "byline": byline,
        "paragraphs": [list(p) for p in (paragraphs if paragraphs is not None else DEFAULT_SRC_PARAGRAPHS)],
    }


def _make_phonetics_entry(
    para_index: int,
    lang: str,
    local_script: str,
    *,
    source: str = "curated",
    matched_entry_id: str = "curated:heart-sutra-mantra",
    sanskrit_iast: str = DEFAULT_IAST,
    ipa: str = DEFAULT_IPA,
    local_label: str | None = None,
) -> dict[str, Any]:
    return {
        "paraIndex": para_index,
        "source": source,
        "matchedEntryId": matched_entry_id,
        "sanskritIast": sanskrit_iast,
        "ipa": ipa,
        "localScript": local_script,
        "localLabel": qa.EXPECTED_LANG_PHONETIC_LABELS[lang] if local_label is None else local_label,
    }


def _make_trans(
    lang: str,
    paragraphs: list[list[str]],
    *,
    canon_id: str = "T08n0251",
    title: str,
    byline: str | None = "",
    dharani_phonetics: dict[str, dict[str, Any]] | None = None,
    **overrides: Any,
) -> dict[str, Any]:
    doc: dict[str, Any] = {
        "id": canon_id,
        "lang": lang,
        "title": title,
        "model": "test-heirloom-v2",
        "standard": "academic-v1",
        "generatedAt": "2026-12-04T12:00:00Z",
        "paragraphs": [list(p) for p in paragraphs],
    }
    if byline is not None:
        doc["byline"] = byline
    if dharani_phonetics is not None:
        doc["dharaniPhonetics"] = dharani_phonetics
    doc.update(overrides)
    return doc


def _write_gz_json(path: pathlib.Path, obj: Any) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    with gzip.open(path, "wt", encoding="utf-8") as fh:
        json.dump(obj, fh, ensure_ascii=False, separators=(",", ":"))


def _build_dir(
    tmp_path: pathlib.Path,
    lang_docs: dict[tuple[str, str], dict[str, Any]],
    src_docs: dict[str, dict[str, Any]],
    manifest_override: dict[str, Any] | None = None,
) -> tuple[pathlib.Path, pathlib.Path]:
    trans_dir = tmp_path / "translations"
    cbeta_dir = tmp_path / "cbeta"
    trans_dir.mkdir(parents=True, exist_ok=True)
    cbeta_dir.mkdir(parents=True, exist_ok=True)

    for cid, sdoc in src_docs.items():
        col = cid[0]
        _write_gz_json(cbeta_dir / col / f"{cid}.json.gz", sdoc)

    scriptures: dict[str, list[str]] = {}
    counts: dict[str, int] = {}
    langs_set: set[str] = set()
    for (lang, cid), tdoc in sorted(lang_docs.items()):
        col = cid[0]
        _write_gz_json(trans_dir / lang / col / f"{cid}.json.gz", tdoc)
        scriptures.setdefault(cid, []).append(lang)
        counts[lang] = counts.get(lang, 0) + 1
        langs_set.add(lang)

    manifest = {
        "version": "1.1.0",
        "generatedAt": "2026-12-04T12:00:00Z",
        "models": {"default": "test-heirloom-v2"},
        "languages": sorted(langs_set),
        "scriptures": {cid: sorted(lgs) for cid, lgs in sorted(scriptures.items())},
        "counts": counts,
    }
    if manifest_override is not None:
        manifest.update(manifest_override)
    _write_gz_json(trans_dir / "manifest.json.gz", manifest)
    return trans_dir, cbeta_dir


# Authentic Buddhist scripture golden fixtures for ALL 28 static-DB languages
AUTHENTIC_28_LANG_FIXTURES: dict[str, dict[str, Any]] = {
    "zh-modern": {
        "title": "般若波罗蜜多心经",
        "byline": "唐代 玄奘法师译",
        "h": "般若波罗蜜多心经",
        "prose": (
            "观自在菩萨在深入修行般若波罗蜜多的时候，清楚地照见五蕴全部都是空性，因此度脱了一切苦难与灾厄。"
            "如果有善男子和善女人能够受持并且读诵这部经典，他们所有的业障都会完全消除。"
        ),
        "gatha": (
            "我现在宣说大随求陀罗尼，\n"
            "怀着深切的慈悲怜悯一切有情众生。\n"
            "这部伟大的陀罗尼真言，\n"
            "能够摧伏一切难以调伏的障碍。\n"
            "所有深重的恶业与罪障，\n"
            "只要听闻就会彻底消除清净。\n"
            "诸位天人时常在旁护持守卫，\n"
            "心中一切善愿必定全部成就。"
        ),
        "localScript": f"{DEFAULT_IAST}（近似音：嘎爹 嘎爹 巴拉嘎爹 巴拉僧嘎爹 菩提 娑哈）",
    },
    "en": {
        "title": "Heart of the Perfection of Transcendent Wisdom Sūtra",
        "byline": "Translated by Tripiṭaka Master Xuanzang of the Tang Dynasty",
        "h": "Heart of the Perfection of Transcendent Wisdom Sūtra",
        "prose": (
            "When the bodhisattva Avalokiteśvara was deeply practicing the profound prajñāpāramitā, "
            "he clearly perceived that all five aggregates are empty of inherent existence and transcended all suffering and affliction. "
            "If any noble son or noble daughter upholds and recites this sūtra, every karmic obscuration will be completely extinguished."
        ),
        "gatha": (
            "Now I proclaim the Mahāpratisarā dhāraṇī,\n"
            "Out of deep compassion for all sentient beings.\n"
            "This great dhāraṇī possesses sovereign power,\n"
            "Able to subdue all those who are difficult to tame.\n"
            "Every grave karmic hindrance and transgression,\n"
            "Upon merely hearing this teaching, is utterly dissolved.\n"
            "The heavenly deva-gods constantly guard and protect them,\n"
            "And all wholesome aspirations shall surely be fulfilled."
        ),
        "localScript": f"{DEFAULT_IAST} [gate gate paaragate paarasamgate bodhi svaahaa]",
    },
    "ja": {
        "title": "般若波羅蜜多心経",
        "byline": "唐代の三蔵法師玄奘による翻訳",
        "h": "般若波羅蜜多心経",
        "prose": (
            "観自在菩薩が深遠な般若波羅蜜多を実践していたとき、五蘊がすべて空であることを明らかに見極めて、あらゆる苦しみと災厄を超越した。"
            "もし善男子や善女人がこの経典を受持し読誦するならば、すべての業障はことごとく消滅するのである。"
        ),
        "gatha": (
            "いま私は大随求陀羅尼を説き明かし、\n"
            "すべての有情を深く憐れみ慈しむ。\n"
            "この偉大なる陀羅尼の威神力は、\n"
            "調伏しがたい障礙をも打ち砕く。\n"
            "あらゆる重い業障と過ちは、\n"
            "これを聞くだけでことごとく消滅する。\n"
            "諸天は常にそばで守護し続け、\n"
            "すべての願いは必ず成就するのである。"
        ),
        "localScript": "ガテー ガテー パーラガテー パーラサンガテー ボーディ スヴァーハー",
    },
    "ko": {
        "title": "반야바라밀다심경",
        "byline": "당나라 삼장법사 현장 역",
        "h": "반야바라밀다심경",
        "prose": (
            "관자재보살이 깊은 반야바라밀다를 수행할 때, 오온이 모두 공함을 분명하게 비추어 보고 온갖 괴로움과 재앙을 건너셨다. "
            "만약 선남자와 선여인이 이 경전을 받아 지니고 독송한다면 모든 업장이 남김없이 소멸하게 된다."
        ),
        "gatha": (
            "이제 내가 대수구다라니를 설하노니,\n"
            "모든 유정 중생을 깊이 가엾이 여기기 때문이라.\n"
            "이 위대한 다라니의 신통한 위력은,\n"
            "길들이기 어려운 장애를 모두 꺾어 부수리라.\n"
            "온갖 무거운 업장과 허물들이,\n"
            "이를 듣는 것만으로 모두 사라지리라.\n"
            "제천 선신들이 항상 곁에서 수호하여,\n"
            "마음에 품은 모든 서원이 원만히 성취되리라."
        ),
        "localScript": "가테 가테 파라가테 파라삼가테 보디 스바하",
    },
    "vi": {
        "title": "Bát-nhã Ba-la-mật-đa Tâm Kinh",
        "byline": "Tam Tạng Pháp Sư Huyền Trang đời Đường dịch",
        "h": "Bát-nhã Ba-la-mật-đa Tâm Kinh",
        "prose": (
            "Khi Bồ-tát Quán Tự Tại thực hành sâu xa trí tuệ Bát-nhã Ba-la-mật-đa, ngài chiếu thấy năm uẩn đều không và vượt qua tất cả khổ ách. "
            "Nếu có thiện nam tử hay thiện nữ nhân nào thọ trì và đọc tụng kinh này, mọi tội chướng và nghiệp chướng đều hoàn toàn tiêu diệt."
        ),
        "gatha": (
            "Nay ta tuyên thuyết Đại Tùy Cầu đà-la-ni,\n"
            "Vì lòng từ bi thương xót tất cả chúng sinh.\n"
            "Đà-la-ni vĩ đại này có uy lực thù thắng,\n"
            "Đủ sức hàng phục những kẻ khó điều phục.\n"
            "Tất cả những nghiệp chướng nặng nề sâu dày,\n"
            "Hễ ai lắng nghe đều lập tức tiêu trừ sạch sẽ.\n"
            "Chư thiên thường xuyên hộ trì và che chở,\n"
            "Mọi sở nguyện chân chính đều viên mãn thành tựu."
        ),
        "localScript": f"{DEFAULT_IAST} [ga-te ga-te pa-ra-ga-te pa-ra-sam-ga-te bo-di xoa-ha]",
    },
    "th": {
        "title": "ปรัชญาปารมิตาหฤทัยสูตร",
        "byline": "แปลโดยพระตรีปิฎกเถระเสวียนจั้งแห่งราชวงศ์ถัง",
        "h": "ปรัชญาปารมิตาหฤทัยสูตร",
        "prose": (
            "ในกาลเมื่อพระโพธิสัตว์อวโลกิเตศวรบำเพ็ญปรัชญาปารมิตาอันลึกซึ้ง ได้เห็นแจ้งว่าขันธ์ทั้งห้าล้วนว่างเปล่า จึงข้ามพ้นความทุกข์และภัยพิบัติทั้งปวง "
            "หากกุลบุตรหรือกุลธิดาผู้ใดทรงจำและสาธยายพระสูตรนี้ อกุศลกรรมและอาวรณ์ทั้งปวงย่อมมลายสิ้นไป"
        ),
        "gatha": (
            "บัดนี้เราจักกล่าวพระมหาปรติสราธารณีอันประเสริฐ\n"
            "ด้วยความกรุณาอันยิ่งใหญ่ต่อสรรพสัตว์ทั้งหลาย\n"
            "มหาธารณีนี้มีอานุภาพอันยิ่งใหญ่ไพศาล\n"
            "สามารถปราบปรามผู้ที่ยากจะฝึกฝนได้ทั้งสิ้น\n"
            "กรรมหนักและเครื่องกีดขวางทั้งหลายทั้งปวง\n"
            "เพียงได้สดับฟังย่อมสูญสิ้นมลายไปโดยพลัน\n"
            "เหล่าเทวดาทั้งหลายย่อมคุ้มครองรักษาอยู่เสมอ\n"
            "ความปรารถนาอันบริสุทธิ์ทุกประการย่อมสำเร็จบริบูรณ์"
        ),
        "localScript": "คเต คเต ปารคเต ปารสํคเต โพธิ สฺวาหา",
    },
    "bo": {
        "title": "ཤེས་རབ་ཀྱི་ཕ་རོལ་ཏུ་ཕྱིན་པའི་སྙིང་པོའི་མདོ།",
        "byline": "ཐང་རྒྱལ་རབས་ཀྱི་སྡེ་སྣོད་གསུམ་པ་ཞོན་ཙང་གིས་བསྒྱུར།",
        "h": "ཤེས་རབ་ཀྱི་ཕ་རོལ་ཏུ་ཕྱིན་པའི་སྙིང་པོའི་མདོ།",
        "prose": (
            "བྱང་ཆུབ་སེམས་དཔའ་སྤྱན་རས་གཟིགས་དབང་ཕྱུག་གིས་ཤེས་རབ་ཀྱི་ཕ་རོལ་ཏུ་ཕྱིན་པ་ཟབ་མོའི་སྤྱོད་པ་སྤྱོད་པའི་ཚེ་ཕུང་པོ་ལྔ་པོ་དེ་དག་ཀྱང་རང་བཞིན་གྱིས་སྟོང་པར་རྣམ་པར་གཟིགས་ནས་སྡུག་བསྔལ་ཐམས་ཅད་ལས་བརྒལ་ཏོ། "
            "གལ་ཏེ་རིགས་ཀྱི་བུའམ་རིགས་ཀྱི་བུ་མོ་གང་ཞིག་གིས་མདོ་འདི་འཛིན་ཅིང་ཀློག་པར་བྱེད་ན་ལས་ཀྱི་སྒྲིབ་པ་ཐམས་ཅད་ཡོངས་སུ་བྱང་བར་འགྱུར་རོ།"
        ),
        "gatha": (
            "ད་ནི་སོ་སོར་འབྲང་མའི་གཟུངས་བཤད་དེ།\n"
            "སེམས་ཅན་ཀུན་ལ་སྙིང་རྗེས་བརྩེ་བའི་ཕྱིར།\n"
            "གཟུངས་སྔགས་ཆེན་པོ་འདི་ཡི་མཐུ་སྟོབས་ཀྱིས།\n"
            "གདུལ་དཀའི་བགེགས་ཚོགས་ཐམས་ཅད་འཇོམས་པར་བྱེད།\n"
            "ལས་ཀྱི་སྒྲིབ་པ་ལྕི་བ་གང་ཡིན་པ།\n"
            "ཐོས་པ་ཙམ་གྱིས་མ་ལུས་བྱང་བར་འགྱུར།\n"
            "ལྷ་རྣམས་ཀུན་གྱིས་རྟག་ཏུ་སྲུང་བར་བྱེད།\n"
            "བསམ་པའི་སྨོན་ལམ་ཐམས་ཅད་འགྲུབ་པར་འགྱུར།"
        ),
        "localScript": "ག་ཏེ་ག་ཏེ་པཱ་ར་ག་ཏེ་པཱ་ར་སཾ་ག་ཏེ་བོ་དྷི་སྭཱ་ཧཱ།",
    },
    "my": {
        "title": "ပညာပါရမီတာ နှလုံးသားသုတ္တန်",
        "byline": "ထန်မင်းဆက် တိပိဋကဆရာတော် ရှွမ်းကျန့် ဘာသာပြန်ဆိုသည်",
        "h": "ပညာပါရမီတာ နှလုံးသားသုတ္တန်",
        "prose": (
            "အဝလောကိတေသွာရ ဗောဓိသတ္တသည် နက်နဲသော ပညာပါရမီတာကို ကျင့်ကြံအားထုတ်တော်မူစဉ် ခန္ဓာငါးပါးလုံးသည် သုညတဖြစ်ကြောင်း ထင်ရှားစွာ ရှုမြင်တော်မူ၍ ဆင်းရဲဒုက္ခအလုံးစုံမှ လွန်မြောက်တော်မူ၏။ "
            "အကယ်၍ သူတော်ကောင်းသား သူတော်ကောင်းသမီးတို့သည် ဤသုတ္တန်ကို ဆောင်ရွက်ရွတ်ဖတ်ပါက ကမ္မာဝရဏအလုံးစုံတို့သည် အကြွင်းမဲ့ ငြိမ်းအေးပျောက်ကွယ်ကုန်လတ္တံ့။"
        ),
        "gatha": (
            "ယခုအခါ မဟာပဋိသရာဓာရဏီကို ငါဟောကြားအံ့။\n"
            "သတ္တဝါအလုံးစုံတို့အပေါ် ကရုဏာသက်ညှာသောအားဖြင့်တည်း။\n"
            "ဤကြီးမြတ်သော ဓာရဏီတော်၏ တန်ခိုးအာနုဘော်သည်\n"
            "ဆုံးမရန်ခက်ခဲသော အနှောင့်အယှက်အပေါင်းကို ဖျက်ဆီးနိုင်၏။\n"
            "ကြီးလေးသော ကံအနှောင့်အယှက်အလုံးစုံတို့သည်\n"
            "ကြားနာရုံမျှဖြင့် အကြွင်းမဲ့ ပျောက်ကွယ်ကုန်၏။\n"
            "နတ်ဒေဝါအပေါင်းတို့သည် အမြဲမပြတ် စောင့်ရှောက်ကုန်၍\n"
            "ကောင်းမြတ်သော ဆန္ဒအလုံးစုံတို့ ပြည့်စုံအောင်မြင်ကုန်၏။"
        ),
        "localScript": "ဂတေ ဂတေ ပါရဂတေ ပါရသံဂတေ ဗောဓိ သွာဟာ",
    },
    "si": {
        "title": "ප්‍රඥාපාරමිතා හෘදය සූත්‍රය",
        "byline": "ටෑං රාජවංශයේ ත්‍රිපිටකාචාර්ය ෂුවාන්සාං හිමියන් විසින් පරිවර්තනය කරන ලදී",
        "h": "ප්‍රඥාපාරමිතා හෘදය සූත්‍රය",
        "prose": (
            "අවලෝකිතේශ්වර බෝධිසත්ත්වයන් වහන්සේ ගැඹුරු ප්‍රඥාපාරමිතාව ප්‍රගුණ කරන අවස්ථාවෙහි පංචස්කන්ධයම ශූන්‍ය බව මැනවින් දැක සියලු දුක් පීඩාවන් ඉක්මවා ගිය සේක. "
            "යම් කුලපුත්‍රයෙකු හෝ කුලදුවක මෙම සූත්‍රය ධාරණය කොට සජ්ඣායනා කරන්නේ නම් සියලු කර්මාචරණ නිශ්ශේෂව ක්ෂය වන්නේය."
        ),
        "gatha": (
            "දැන් මම මහාප්‍රතිසරා ධාරණිය දේශනා කරමි,\n"
            "සියලු සත්ත්වයන් කෙරෙහි මහත් කරුණාවෙනි.\n"
            "මෙම ශ්‍රේෂ්ඨ ධාරණියේ මහත් ආනුභාවයෙන්,\n"
            "දමනය කිරීමට දුෂ්කර සියලු බාධා බිඳ දමයි.\n"
            "සියලු බරපතළ කර්මාවරණ හා අකුසල්,\n"
            "ශ්‍රවණය කළ පමණින්ම සම්පූර්ණයෙන් දුරු වෙයි.\n"
            "සියලු දෙවිවරු නිරතුරුව ආරක්ෂා කරති,\n"
            "යහපත් සියලු ප්‍රාර්ථනා නිසැකවම සඵල වෙයි."
        ),
        "localScript": "ගතෙ ගතෙ පාරගතෙ පාරසංගතෙ බොධි ස්වාහා",
    },
    "km": {
        "title": "ប្រជ្ញាបារមីតាហឫទ័យសូត្រ",
        "byline": "ប្រែដោយព្រះត្រៃបិដកាចារ្យស្វៀនចាងនៃរាជវង្សថាង",
        "h": "ប្រជ្ញាបារមីតាហឫទ័យសូត្រ",
        "prose": (
            "នៅពេលដែលព្រះពោធិសត្វអវលោកិតេស្វរៈកំពុងប្រតិបត្តិប្រជ្ញាបារមីតាដ៏ជ្រាលជ្រៅ ព្រះអង្គបានឃើញច្បាស់ថាខន្ធទាំងប្រាំសុទ្ធតែសូន្យទទេ ហើយបានឆ្លងផុតទុក្ខលំបាកទាំងពួង។ "
            "ប្រសិនបើកុលបុត្រឬកុលធីតាណាទទួលកាន់និងសូត្រព្រះសូត្រនេះ កម្មាវរណៈទាំងអស់នឹងត្រូវរលត់អស់គ្មានសល់។"
        ),
        "gatha": (
            "ឥឡូវនេះខ្ញុំសូមសម្តែងមហាប្រតិសរាធារណី\n"
            "ដោយក្តីមេត្តាករុណាចំពោះសត្វលោកទាំងពួង\n"
            "មហាធារណីដ៏ប្រសើរនេះមានអានុភាពធំធេង\n"
            "អាចបំផ្លាញឧបសគ្គដែលពិបាកទូន្មានទាំងអស់\n"
            "កម្មពៀរធ្ងន់ធ្ងរនិងអកុសលទាំងឡាយ\n"
            "គ្រាន់តែបានស្តាប់ឮក៏រលាយបាត់អស់ភ្លាម\n"
            "ពួកទេវតាទាំងឡាយតែងតែការពារជានិច្ច\n"
            "សេចក្តីប្រាថ្នាល្អទាំងអស់នឹងបានសម្រេចដូចបំណង"
        ),
        "localScript": "គតេ គតេ បារគតេ បារសំគតេ ពោធិ ស្វាហា",
    },
    "lo": {
        "title": "ປັດຊະຍາປາຣະມິຕາຫະຣຶໄທສູດ",
        "byline": "ແປໂດຍພະໄຕປິດົກກາຈານຊວນຈ້າງແຫ່ງລາຊະວົງຖັງ",
        "h": "ປັດຊະຍາປາຣະມິຕາຫະຣຶໄທສູດ",
        "prose": (
            "ໃນເວລາທີ່ພະໂພທິສັດອະວະໂລກິເຕສວນບຳເພັນປັດຊະຍາປາຣະມິຕາອັນເລິກເຊິ່ງ ພະອົງໄດ້ເຫັນແຈ້ງວ່າຂັນທັງຫ້າລ້ວນວ່າງເປົ່າ ຈຶ່ງຂ້າມພົ້ນຄວາມທຸກຍາກທັງປວງ "
            "ຫາກກຸນລະບຸດຫຼືກຸນລະທິດາຜູ້ໃດຮັບຖືແລະສາທະຍາຍພະສູດນີ້ ກຳມາວອນທັງປວງຍ່ອມມະລາຍຫາຍສິ້ນໄປ"
        ),
        "gatha": (
            "ບັດນີ້ເຮົາຈະກ່າວມະຫາປະຕິສະຣາທາຣະນີອັນປະເສີດ\n"
            "ດ້ວຍຄວາມກະລຸນາອັນຍິ່ງໃຫຍ່ຕໍ່ສັບພະສັດທັງຫຼາຍ\n"
            "ມະຫາທາຣະນີນີ້ມີອານຸພາບອັນຍິ່ງໃຫຍ່ໄພສານ\n"
            "ສາມາດປາບປາມສິ່ງກີດຂວາງທີ່ຍາກຈະຝຶກຝົນໄດ້ທັງໝົດ\n"
            "ກຳໜັກແລະເຄື່ອງກີດຂວາງທັງຫຼາຍທັງປວງ\n"
            "ພຽງແຕ່ໄດ້ສະດັບຟັງກໍຍ່ອມມະລາຍສິ້ນໄປທັນທີ\n"
            "ເຫຼົ່າເທວະດາທັງຫຼາຍຍ່ອມຄຸ້ມຄອງຮັກສາຢູ່ສະເໝີ\n"
            "ຄວາມປາດຖະໜາອັນບໍລິສຸດທຸກປະການຍ່ອມສຳເລັດສົມບູນ"
        ),
        "localScript": "ຄເຕ ຄເຕ ປາຣຄເຕ ປາຣສໍຄເຕ ໂພທິ ສ຺ວາຫາ",
    },
    "hi": {
        "title": "प्रज्ञापारमिताहृदयसूत्र",
        "byline": "तांग राजवंश के त्रिपिटकाचार्य ह्वेनसांग द्वारा अनूदित",
        "h": "प्रज्ञापारमिताहृदयसूत्र",
        "prose": (
            "जब बोधिसत्त्व अवलोकितेश्वर गम्भीर प्रज्ञापारमिता का अभ्यास कर रहे थे, तब उन्होंने स्पष्ट रूप से देखा कि पाँचों स्कन्ध स्वभावतः शून्य हैं और वे सभी दुःखों तथा संकटों से पार हो गए। "
            "यदि कोई कुलपुत्र या कुलपुत्री इस सूत्र को धारण करता है और इसका पाठ करता है, तो उसके सभी कर्मावरण पूर्णतः नष्ट हो जाते हैं।"
        ),
        "gatha": (
            "अब मैं महाप्रतिसरा धारणी का उपदेश देता हूँ,\n"
            "समस्त सत्त्वों के प्रति गहन करुणा के कारण।\n"
            "यह महान धारणी अपार शक्ति से सम्पन्न है,\n"
            "जो दुर्दमनीय विघ्नों को भी नष्ट कर देती है।\n"
            "सभी गम्भीर कर्मावरण और अकुशल दोष,\n"
            "इसके श्रवण मात्र से पूर्णतः विलीन हो जाते हैं।\n"
            "सभी देवता सदैव उनकी रक्षा करते रहते हैं,\n"
            "और उनके समस्त शुभ संकल्प अवश्य पूर्ण होते हैं।"
        ),
        "localScript": "गते गते पारगते पारसंगते बोधि स्वाहा",
    },
    "mn": {
        "title": "Билиг барамидын зүрхэн судар",
        "byline": "Тан гүрний гурван аймаг савын багш Шюаньзан орчуулав",
        "h": "Билиг барамидын зүрхэн судар",
        "prose": (
            "Бодьсадва Авалокитешвара гүн гүнзгий билиг барамидын бясалгалыг үйлдэх үедээ таван цогц нь бүгд мөн чанараараа хоосон болохыг тодорхой ухаарч, бүх зовлон зүдгүүрээс гэтэлсэн болой. "
            "Хэрэв язгуурын хөвгүүн буюу язгуурын охин энэ судрыг сахин барьж уншин дуудвал түүний бүх үйлийн түйтгэр бүрмөсөн арилмуй."
        ),
        "gatha": (
            "Эдүгээ би Их Даган Олгогч тарнийг номлосугай,\n"
            "Бүх хамаг амьтныг энэрэн нигүүлсэхийн тулд болой.\n"
            "Энэхүү аугаа их тарнийн хүч чадал нь,\n"
            "Номхруулахад бэрх бүх саадыг даран сөнөөмүй.\n"
            "Хүнд бэрх бүх үйлийн түйтгэр хийгээд хилэнц нь,\n"
            "Үүнийг сонссон төдийгөөр бүрэн арилмуй.\n"
            "Тэнгэрүүд цаг үргэлж сахин хамгаалж,\n"
            "Хүссэн бүх буяны ерөөл нь гарцаагүй бүтмүй."
        ),
        "localScript": "гате гате парагате парасамгате бодхи сваха",
    },
    "fr": {
        "title": "Sūtra du Cœur de la Perfection de Sagesse",
        "byline": "Traduit par le maître du Tripiṭaka Xuanzang de la dynastie Tang",
        "h": "Sūtra du Cœur de la Perfection de Sagesse",
        "prose": (
            "Lorsque le bodhisattva Avalokiteśvara pratiquait profondément la prajñāpāramitā, il perçut clairement que les cinq agrégats sont entièrement vides de nature propre et transcenda toutes les souffrances et afflictions. "
            "Si un fils de noble famille ou une fille de noble famille reçoit, maintient et récite ce sūtra, toutes les obscurations karmiques seront complètement dissipées."
        ),
        "gatha": (
            "À présent je proclame cette grande dhāraṇī Mahāpratisarā,\n"
            "Par profonde compassion envers tous les êtres sensibles.\n"
            "Cette puissante dhāraṇī possède une force souveraine,\n"
            "Capable de soumettre tous ceux qui sont difficiles à dompter.\n"
            "Toutes les graves entraves et fautes karmiques,\n"
            "Dès lors qu'on l'entend, s'effacent entièrement.\n"
            "Les dieux célestes assurent constamment leur protection,\n"
            "Et tous les vœux vertueux s'accomplissent assurément."
        ),
        "localScript": f"{DEFAULT_IAST} [gaté gaté pâragaté pârasamgaté bodhi svâhâ]",
    },
    "de": {
        "title": "Herz-Sūtra der Vollkommenheit der Weisheit",
        "byline": "Übersetzt vom Tripiṭaka-Meister Xuanzang der Tang-Dynastie",
        "h": "Herz-Sūtra der Vollkommenheit der Weisheit",
        "prose": (
            "Als der Bodhisattva Avalokiteśvara die tiefgründige Prajñāpāramitā übte, erkannte er klar, dass alle fünf Daseinsgruppen ihrem Wesen nach leer sind, und überwand dadurch alles Leiden und jede Not. "
            "Wenn ein Sohn oder eine Tochter aus edlem Geschlecht dieses Sūtra bewahrt und rezitiert, werden sämtliche karmischen Hindernisse vollständig ausgelöscht."
        ),
        "gatha": (
            "Nun verkünde ich die große Mahāpratisarā-Dhāraṇī,\n"
            "Aus tiefem Mitgefühl für alle fühlenden Wesen.\n"
            "Diese erhabene Dhāraṇī besitzt gewaltige Kraft,\n"
            "Um alle schwer zu bändigenden Hindernisse zu bezwingen.\n"
            "Alle schweren karmischen Verfehlungen und Schleier,\n"
            "Werden allein durch das Hören vollständig aufgelöst.\n"
            "Die himmlischen Götter beschützen sie allezeit,\n"
            "Und alle heilsamen Wünsche gehen sicher in Erfüllung."
        ),
        "localScript": f"{DEFAULT_IAST} [gate gate paaragate paarasamgate bodhi swaahaa]",
    },
    "es": {
        "title": "Sūtra del Corazón de la Perfección de la Sabiduría",
        "byline": "Traducido por el maestro del Tripiṭaka Xuanzang de la dinastía Tang",
        "h": "Sūtra del Corazón de la Perfección de la Sabiduría",
        "prose": (
            "Cuando el bodhisattva Avalokiteśvara practicaba profundamente la prajñāpāramitā, percibió con claridad que los cinco agregados están vacíos de existencia inherente y trascendió todos los sufrimientos y aflicciones. "
            "Si un hijo o una hija de buena familia recibe, mantiene y recita este sūtra, todos los obstáculos kármicos quedarán completamente extinguidos."
        ),
        "gatha": (
            "Ahora proclamo la gran dhāraṇī Mahāpratisarā,\n"
            "Con profunda compasión hacia todos los seres sintientes.\n"
            "Esta grandiosa dhāraṇī posee una fuerza soberana,\n"
            "Capaz de subyugar a los que son difíciles de domar.\n"
            "Todas las graves faltas y velos kármicos,\n"
            "Con solo escucharla quedan por completo disueltos.\n"
            "Los dioses celestiales los protegen constantemente,\n"
            "Y todos sus nobles anhelos siempre se cumplen."
        ),
        "localScript": f"{DEFAULT_IAST} [gate gate paaragate paarasamgate bodhi svaahaa]",
    },
    "pt": {
        "title": "Sūtra do Coração da Perfeição da Sabedoria",
        "byline": "Traduzido pelo mestre do Tripiṭaka Xuanzang da dinastia Tang",
        "h": "Sūtra do Coração da Perfeição da Sabedoria",
        "prose": (
            "Quando o bodhisattva Avalokiteśvara praticava profundamente a prajñāpāramitā, percebeu claramente que todos os cinco agregados são vazios de existência inerente e transcendeu todo o sofrimento e aflição. "
            "Se um filho ou uma filha de nobre família mantiver e recitar este sūtra, então todos os obstáculos cármicos serão completamente extintos."
        ),
        "gatha": (
            "Agora proclamo a grande dhāraṇī Mahāpratisarā,\n"
            "Com profunda compaixão por todos os seres sencientes.\n"
            "Esta grandiosa dhāraṇī possui poder soberano,\n"
            "Capaz de subjugar todos aqueles difíceis de domar.\n"
            "Todas as graves obstruções e faltas cármicas,\n"
            "Apenas ao ouvi-la são inteiramente dissolvidas.\n"
            "Os deuses celestiais sempre protegem seus caminhos,\n"
            "E todos os votos virtuosos serão plenamente realizados."
        ),
        "localScript": f"{DEFAULT_IAST} [gate gate páragate párasamgate bodhi sváhá]",
    },
    "it": {
        "title": "Sūtra del Cuore della Perfezione della Saggezza",
        "byline": "Tradotto dal maestro del Tripiṭaka Xuanzang della dinastia Tang",
        "h": "Sūtra del Cuore della Perfezione della Saggezza",
        "prose": (
            "Quando il bodhisattva Avalokiteśvara praticava profondamente la prajñāpāramitā, vide con chiarezza che tutti i cinque aggregati sono vuoti di esistenza intrinseca e superò ogni sofferenza e afflizione. "
            "Se un figlio o una figlia di buona famiglia accoglie, custodisce e recita questo sūtra, tutti gli ostacoli karmici saranno completamente estinti."
        ),
        "gatha": (
            "Ora proclamo la grande dhāraṇī Mahāpratisarā,\n"
            "Per profonda compassione verso tutti gli esseri senzienti.\n"
            "Questa grande dhāraṇī possiede una forza suprema,\n"
            "Capace di sottomettere quanti sono difficili da domare.\n"
            "Tutte le gravi colpe e gli oscuramenti karmici,\n"
            "Al solo ascoltarla si dissolvono completamente.\n"
            "Gli dei celesti li custodiscono costantemente,\n"
            "E ogni nobile aspirazione giunge a pieno compimento."
        ),
        "localScript": f"{DEFAULT_IAST} [gate gate paaragate paarasamgate bodhi svaahaa]",
    },
    "ru": {
        "title": "Сутра Сердца Совершенства Мудрости",
        "byline": "Перевод наставника Трипитаки Сюаньцзана династии Тан",
        "h": "Сутра Сердца Совершенства Мудрости",
        "prose": (
            "Когда бодхисаттва Авалокитешвара глубоко практиковал праджняпарамиту, он ясно узрел, что все пять скандх пусты по своей природе, и преодолел всякое страдание и бедствие. "
            "Если благородный сын или благородная дочь примут, сохранят и будут читать эту сутру, все их кармические препятствия будут полностью устранены."
        ),
        "gatha": (
            "Ныне я возвещаю великую дхарани Махапратисары,\n"
            "Исполненный сострадания ко всем живым существам.\n"
            "Эта великая дхарани обладает несокрушимой мощью,\n"
            "Способной усмирить даже самых трудноукротимых.\n"
            "Все тяжкие кармические омрачения и прегрешения,\n"
            "От одного лишь слушания полностью рассеиваются.\n"
            "Небесные боги неизменно оберегают их повсюду,\n"
            "И все благие устремления непременно исполняются."
        ),
        "localScript": "гате гате парагате парасамгате бодхи сваха",
    },
    "ar": {
        "title": "سوترا قلب كمال الحكمة",
        "byline": "ترجمة معلم التريبيتاكا شوانزانغ من أسرة تانغ",
        "h": "سوترا قلب كمال الحكمة",
        "prose": (
            "حينما كان البوديساتفا أفالوكيتيشفارا يمارس كمال الحكمة العميقة أدرك بوضوح أن المكونات الخمسة جميعها خالية من الوجود الذاتي فتجاوز كل المعاناة والآلام. "
            "وإذا تلقى ابن فاضل أو ابنة فاضلة هذه السوترا وحفظها وتلاها فإن جميع العوائق الكارمية سوف تزول تماما."
        ),
        "gatha": (
            "الآن أتلو دهاراني ماهابراتيسارا العظيمة\n"
            "شفقة ورحمة بجميع الكائنات الحية\n"
            "إن لهذه الدهاراني العظيمة قوة فائقة\n"
            "قادرة على إخضاع كل من يصعب ترويضه\n"
            "وجميع العوائق الكارمية الجسيمة الثقيلة\n"
            "بمجرد سماعها تتبدد وتزول بالكامل\n"
            "والآلهة السماوية تحرسهم وتحميهم دائما\n"
            "وكل الأماني الطيبة تتحقق وتكتمل يقينا"
        ),
        "localScript": "غَتي غَتي باراغَتي باراسَمغَتي بودهِ سفاها",
    },
    "id": {
        "title": "Sūtra Hati Kesempurnaan Kebijaksanaan",
        "byline": "Diterjemahkan oleh Guru Tripiṭaka Xuanzang dari Dinasti Tang",
        "h": "Sūtra Hati Kesempurnaan Kebijaksanaan",
        "prose": (
            "Ketika Bodhisattva Avalokiteśvara mempraktikkan prajñāpāramitā secara mendalam, beliau melihat dengan jelas bahwa kelima gugusan semuanya kosong sehingga melampaui segala penderitaan dan kesulitan. "
            "Apabila seorang putra atau putri yang berbudi menerima, menjaga, dan melafalkan sūtra ini, karena daya dharma semua rintangan karma akan lenyap sepenuhnya."
        ),
        "gatha": (
            "Kini aku membabarkan dhāraṇī Mahāpratisarā,\n"
            "Karena belas kasih yang mendalam bagi semua makhluk.\n"
            "Dhāraṇī agung ini memiliki daya yang luar biasa,\n"
            "Mampu menaklukkan segala rintangan yang sulit dijinakkan.\n"
            "Segala rintangan karma yang berat dan mendalam,\n"
            "Begitu mendengarnya saja akan lenyap seluruhnya.\n"
            "Para dewa senantiasa melindungi dengan penuh perhatian,\n"
            "Dan semua aspirasi mulia niscaya tercapai sempurna."
        ),
        "localScript": f"{DEFAULT_IAST} [gate gate paaragate paarasamgate bodhi svaahaa]",
    },
    "ms": {
        "title": "Sūtra Hati Kesempurnaan Kebijaksanaan",
        "byline": "Diterjemahkan oleh Guru Tripiṭaka Xuanzang daripada Dinasti Tang",
        "h": "Sūtra Hati Kesempurnaan Kebijaksanaan",
        "prose": (
            "Apabila Bodhisattva Avalokiteśvara mengamalkan prajñāpāramitā dengan mendalam, baginda melihat dengan jelas bahawa kelima-lima gugusan sekaliannya kosong lalu melampaui segala penderitaan dan kesukaran. "
            "Jika seseorang putera atau puteri yang berbudi menerima, memelihara, dan melafazkan sūtra ini, kerana kuasa dharma sekalian halangan karma nescaya terhapus sepenuhnya."
        ),
        "gatha": (
            "Kini aku membabarkan dhāraṇī Mahāpratisarā,\n"
            "Kerana belas kasihan yang mendalam terhadap sekalian makhluk.\n"
            "Dhāraṇī agung ini memiliki kuasa yang amat besar,\n"
            "Mampu menundukkan segala halangan yang sukar dijinakkan.\n"
            "Sekalian halangan karma yang berat dan mendalam,\n"
            "Sebaik sahaja mendengarnya nescaya lenyap seluruhnya.\n"
            "Sekalian dewa sentiasa melindungi dengan penuh perhatian,\n"
            "Dan segala hasrat mulia nescaya tercapai dengan sempurna."
        ),
        "localScript": f"{DEFAULT_IAST} [gate gate paaragate paarasamgate bodhi svaahaa]",
    },
    "nl": {
        "title": "Hartsūtra van de Volmaaktheid van Wijsheid",
        "byline": "Vertaald door Tripiṭaka-meester Xuanzang uit de Tang-dynastie",
        "h": "Hartsūtra van de Volmaaktheid van Wijsheid",
        "prose": (
            "Toen de bodhisattva Avalokiteśvara diepgaand de prajñāpāramitā beoefende, zag hij helder in dat alle vijf aggregaten leeg zijn van eigenbestaan en overwon hij alle lijden en tegenspoed. "
            "Wanneer een edele zoon of een edele dochter deze sūtra aanvaardt, bewaart en reciteert, worden alle karmische belemmeringen volledig uitgewist."
        ),
        "gatha": (
            "Nu verkondig ik de grote Mahāpratisarā-dhāraṇī,\n"
            "Uit diep mededogen met alle voelende wezens.\n"
            "Deze verheven dhāraṇī bezit een geweldige kracht,\n"
            "In staat om allen te bedwingen die moeilijk te temmen zijn.\n"
            "Alle zware karmische hindernissen en fouten,\n"
            "Verdwijnen volledig zodra men haar slechts hoort.\n"
            "De hemelse goden bieden voortdurend hun bescherming,\n"
            "En alle heilzame wensen komen zeker in vervulling."
        ),
        "localScript": f"{DEFAULT_IAST} [gate gate paaragate paarasamgate bodhi swaahaa]",
    },
    "pl": {
        "title": "Sutra Serca Doskonałości Mądrości",
        "byline": "Przełożył mistrz Tripiṭaki Xuanzang z dynastii Tang",
        "h": "Sutra Serca Doskonałości Mądrości",
        "prose": (
            "Gdy bodhisattwa Awalokiteśwara praktykował głęboką pradźniaparamitę, wyraźnie dostrzegł, że wszystkie pięć skupisk jest pustych z natury, i przekroczył wszelkie cierpienie oraz udręki. "
            "Jeśli szlachetny syn lub szlachetna córka przyjmie, zachowa i będzie recytować tę sutrę, wszystkie przeszkody karmiczne zostaną całkowicie usunięte."
        ),
        "gatha": (
            "Teraz głoszę wielką dharani Mahāpratisarā,\n"
            "Z głębokiego współczucia dla wszystkich czujących istot.\n"
            "Ta wielka dharani ma niezwykłą moc duchową,\n"
            "Zdolną poskromić wszystkich trudnych do okiełznania.\n"
            "Wszystkie ciężkie przeszkody i splamienia karmiczne,\n"
            "Przez samo jej wysłuchanie znikają bez śladu.\n"
            "Niebiańscy bogowie nieustannie sprawują nad nimi pieczę,\n"
            "A wszystkie szlachetne dążenia spełniają się w pełni."
        ),
        "localScript": f"{DEFAULT_IAST} [gate gate paaragate paarasamgate bodhi swaahaa]",
    },
    "tr": {
        "title": "Bilgeliğin Mükemmelliği Kalp Sūtrası",
        "byline": "Tang Hanedanı Tripiṭaka Üstadı Xuanzang tarafından çevrilmiştir",
        "h": "Bilgeliğin Mükemmelliği Kalp Sūtrası",
        "prose": (
            "Bodhisattva Avalokiteśvara derin prajñāpāramitā uygulamasını yerine getirirken beş kümenin tümünün özsel varlıktan boş olduğunu açıkça gördü ve bütün acı ile sıkıntıları aştı. "
            "Eğer soylu bir oğul veya soylu bir kız bu sūtrayı koruyup okursa bütün karmik engelleri tamamen ortadan kalkacaktır."
        ),
        "gatha": (
            "Şimdi büyük Mahāpratisarā dhāraṇī'sini açıklıyorum,\n"
            "Tüm duyarlı varlıklara duyduğum derin şefkatle.\n"
            "Bu yüce dhāraṇī üstün bir güce sahiptir,\n"
            "Ehlileştirilmesi güç tüm engelleri alt edebilir.\n"
            "Bütün ağır karmik örtüler ve kusurlar,\n"
            "Yalnızca onu işitmekle bütünüyle yok olur.\n"
            "Göksel tanrılar onları her zaman koruyup gözetir,\n"
            "Ve tüm erdemli dilekleri kesinlikle gerçekleşir."
        ),
        "localScript": f"{DEFAULT_IAST} [gate gate paaragate paarasamgate bodhi svaahaa]",
    },
    "uk": {
        "title": "Сутра Серця Досконалості Мудрості",
        "byline": "Переклад наставника Трипітаки Сюаньцзана династії Тан",
        "h": "Сутра Серця Досконалості Мудрості",
        "prose": (
            "Коли бодгісаттва Авалокітешвара глибоко практикував праджняпараміту, він чітко побачив, що всі п'ять скандг порожні за своєю природою, і подолав усі страждання та лиха. "
            "Якщо благородний син чи благородна донька приймуть, зберігатимуть і читатимуть цю сутру, усі кармічні перешкоди будуть цілковито усунені."
        ),
        "gatha": (
            "Нині я проголошую велику дгарані Магапратісари,\n"
            "Сповнений глибокого співчуття до всіх живих істот.\n"
            "Ця велична дгарані має незбориму духовну міць,\n"
            "Здатну приборкати всіх, кого важко вгамувати.\n"
            "Усі тяжкі кармічні затьмарення та перешкоди,\n"
            "Від самого лише слухання цілком зникають.\n"
            "Небесні божества повсякчас оберігають їх,\n"
            "І всі доброчесні прагнення неодмінно здійснюються."
        ),
        "localScript": "ґате ґате параґате парасамґате бодгі свага",
    },
    "ne": {
        "title": "प्रज्ञापारमिताहृदयसूत्र",
        "byline": "ताङ वंशका त्रिपिटकाचार्य ह्वेनसाङद्वारा अनूदित",
        "h": "प्रज्ञापारमिताहृदयसूत्र",
        "prose": (
            "जब बोधिसत्त्व अवलोकितेश्वरले गम्भीर प्रज्ञापारमिताको अभ्यास गर्नुभयो, तब उहाँले पाँचवटै स्कन्धहरू स्वभावतः शून्य छन् भन्ने स्पष्ट देख्नुभयो र सबै दुःख तथा संकट पार गर्नुभयो। "
            "यदि कुनै कुलपुत्र वा कुलपुत्रीले यो सूत्र धारण गर्दछ र पाठ गर्दछ भने, सबै कर्मावरणहरू पूर्ण रूपमा नष्ट हुन्छन्।"
        ),
        "gatha": (
            "अब म महाप्रतिसरा धारणीको उपदेश गर्दछु,\n"
            "सबै प्राणीहरूप्रति गहिरो करुणा राखेर।\n"
            "यो महान् धारणीमा अपार शक्ति रहेको छ,\n"
            "जसले दमन गर्न कठिन विघ्नहरू पनि नष्ट गर्दछ।\n"
            "सबै गम्भीर कर्मावरण र अकुशल दोषहरू,\n"
            "यो सुन्नासाथ पूर्ण रूपमा समाप्त हुन्छन्।\n"
            "सबै देवताहरूले सधैँ रक्षा गर्दछन्,\n"
            "र सबै शुभ संकल्पहरू अवश्य पूर्ण हुन्छन्।"
        ),
        "localScript": "गते गते पारगते पारसंगते बोधि स्वाहा",
    },
    "ta": {
        "title": "பிரக்ஞாபாரமிதா இதய சூத்திரம்",
        "byline": "தாங் வம்ச திரிபிடக ஆசாரியர் யுவான் சுவாங் மொழிபெயர்த்தது",
        "h": "பிரக்ஞாபாரமிதா இதய சூத்திரம்",
        "prose": (
            "அவலோகிதேஸ்வர போதிசத்துவர் ஆழ்ந்த பிரக்ஞாபாரமிதாவைப் பயின்றபோது ஐந்து கந்தங்களும் தன்மையால் சூனியமானவை என்பதைத் தெளிவாகக் கண்டு அனைத்துத் துன்பங்களையும் கடந்தார். "
            "நற்குல மகனோ நற்குல மகளோ இச்சூத்திரத்தை ஏற்று ஓதினால் அனைத்து வினைத்தடைகளும் முற்றிலும் நீங்கிவிடும்."
        ),
        "gatha": (
            "இப்போது மகாபிரதிசரா தாரணியை உரைக்கிறேன்,\n"
            "அனைத்து உயிர்களின் மேலும் ஆழ்ந்த கருணையுடன்.\n"
            "இந்த மாபெரும் தாரணி அளவற்ற ஆற்றல் கொண்டது,\n"
            "அடக்க அரிய தடைகள் யாவற்றையும் அழிக்கவல்லது.\n"
            "கொடிய வினைத்தடைகள் மற்றும் குற்றங்கள் யாவும்,\n"
            "இதனைக் கேட்ட மாத்திரத்திலேயே முற்றிலும் அழியும்.\n"
            "வானுலக தேவர்கள் எப்போதும் பாதுகாத்து அருளுவர்,\n"
            "நல்ல எண்ணங்கள் அனைத்தும் உறுதியாக நிறைவேறும்."
        ),
        "localScript": "கதே கதே பாரகதே பாரசங்கதே போதி ஸ்வாஹா",
    },
}


def _golden_doc(lang: str, *, include_phonetics: bool = True) -> dict[str, Any]:
    fx = AUTHENTIC_28_LANG_FIXTURES[lang]
    paras = [
        ["t", "No. 251 [Nos. 250, 252-255]"],
        ["h", fx["h"]],
        ["t", fx["prose"]],
        ["t", fx["gatha"]],
        ["d", DEFAULT_DHARANI],
    ]
    dp = {"4": _make_phonetics_entry(4, lang, fx["localScript"])} if include_phonetics else None
    return _make_trans(
        lang,
        paras,
        title=fx["title"],
        byline=fx["byline"],
        dharani_phonetics=dp,
    )


# ==============================================================================
# 1. Live Bug 1: Devanagari Word Boundaries (`ne` vs `hi`)
# ==============================================================================


class TestLiveBug1DevanagariWordBoundaries:
    def test_hindi_phrase_never_matches_nepali_stopwords(self) -> None:
        assert qa.NE_STOPWORDS_RE.search("धर्म और द्वारा") is None
        assert qa.HI_STOPWORDS_RE.findall("धर्म और द्वारा") == ["और", "द्वारा"]

    def test_danda_adjacent_copulas_and_abrahamic_terms_match(self) -> None:
        assert qa.NE_STOPWORDS_RE.findall("यो सूत्र उत्कृष्ट छ। सबै दोष नष्ट हुन्छन्।") == ["यो", "छ", "सबै", "हुन्छन्"]
        assert qa.HI_STOPWORDS_RE.findall("यह सूत्र श्रेष्ठ है। सभी दोष नष्ट होते हैं।") == [
            "यह",
            "है",
            "सभी",
            "होते",
            "हैं",
        ]
        # Danda-safe Devanagari Abrahamic boundary (`परमेश्वर।` and `अल्लाह।`)
        assert any(p.search("सबैलाई परमेश्वर।") for p in qa.ABRAHAMIC_STANDARD_PATTERNS["ne"])
        assert any(p.search("यह परमेश्वर।") for p in qa.ABRAHAMIC_STANDARD_PATTERNS["hi"])
        assert any(p.search("वह अल्लाह।") for p in qa.ABRAHAMIC_SEVERE_PATTERNS["hi"])

    def test_hindi_stored_under_ne_triggers_ne_identity_mismatch(self) -> None:
        src = _make_src()
        doc = _golden_doc("hi", include_phonetics=False)
        doc["lang"] = "ne"
        res = qa.verify_single_translation(doc, src, expected_lang="ne", expected_canon_id="T08n0251", expected_col="T")
        assert res["status"] == "FAIL"
        assert any("NE_IDENTITY_MISMATCH" in e for e in res["hardErrors"])

    def test_nepali_stored_under_hi_triggers_hi_identity_mismatch(self) -> None:
        src = _make_src()
        doc = _golden_doc("ne", include_phonetics=False)
        doc["lang"] = "hi"
        res = qa.verify_single_translation(doc, src, expected_lang="hi", expected_canon_id="T08n0251", expected_col="T")
        assert res["status"] == "FAIL"
        assert any("HI_IDENTITY_MISMATCH" in e for e in res["hardErrors"])

    def test_dominant_ratio_catches_hindi_with_one_accidental_nepali_word(self) -> None:
        src = _make_src()
        doc = _golden_doc("hi", include_phonetics=False)
        doc["lang"] = "ne"
        # Inject one Nepali word so ne_hits == 1 while hi_only_hits >= 10
        doc["paragraphs"][2][1] = doc["paragraphs"][2][1] + " पनि।"
        res = qa.verify_single_translation(doc, src, expected_lang="ne", expected_canon_id="T08n0251", expected_col="T")
        assert res["status"] == "FAIL"
        assert any("NE_IDENTITY_MISMATCH" in e for e in res["hardErrors"])

    def test_authentic_nepali_and_hindi_pass_cleanly(self) -> None:
        src = _make_src()
        res_ne = qa.verify_single_translation(
            _golden_doc("ne"), src, expected_lang="ne", expected_canon_id="T08n0251", expected_col="T"
        )
        res_hi = qa.verify_single_translation(
            _golden_doc("hi"), src, expected_lang="hi", expected_canon_id="T08n0251", expected_col="T"
        )
        assert res_ne["qaScore"] == 100.0 and res_ne["hardErrors"] == [] and res_ne["warnings"] == []
        assert res_hi["qaScore"] == 100.0 and res_hi["hardErrors"] == [] and res_hi["warnings"] == []


# ==============================================================================
# 2. Live Bug 2: O(N) `detect_repetition_loop` Covering Periods 1..200
# ==============================================================================


class TestLiveBug2RepetitionLoopDetector:
    @pytest.mark.parametrize(
        "loop_text",
        [
            "a" * 60,
            "ab" * 30,
            "abc" * 50,
            "བོད་" * 50,
            "の、" * 50,
            "hello" * 8,
            ("abcd " * 8).strip(),
            "Normal opening sentence. " + ("abc" * 20),
            "abcdef" * 7,
            "གལ་ཏེ་སེམས་ཅན་ཞིག་གིས་" + ("འཇིམ་རྡོ་ལྟ་བུས་" * 8),
            ("The bodhisattva clearly perceives the emptiness of all five aggregates right now. " * 4).strip(),
            (("All sentient beings who uphold and recite this sublime teaching attain liberation. " + "x" * 95 + " ") * 4).strip(),
            ("A" + "bcdefghij" * 22 + "!") * 4,  # 200-char exact period * 4
        ],
    )
    def test_detects_loops_across_periods_1_to_200(self, loop_text: str) -> None:
        assert qa.detect_repetition_loop(loop_text) is not None

    def test_seen_pos_not_overwritten_on_short_overlap(self) -> None:
        # Period-12 unit containing internal period-3 repetition 'ababab' must still be caught cleanly
        unit = "ababab123456"
        assert qa.detect_repetition_loop("Intro text. " + unit * 6) is not None

    @pytest.mark.parametrize(
        "clean_text",
        [
            "南无阿弥陀佛！" * 3,
            "Excellent! " * 3,
            ("The bodhisattva perceives that all five aggregates are empty of inherent existence. " * 3).strip(),
            "." * 60,
            "-" * 60,
            " " * 80,
            "若见国王，应当恭敬；若见大臣，应当和颜；若见长者，应当礼遇；若见沙门，应当供养。",
            " ".join(f"Section {k} explains the profound meaning of dependent origination." for k in range(160)),
        ],
    )
    def test_clean_liturgy_and_punctuation_never_false_positive(self, clean_text: str) -> None:
        assert qa.detect_repetition_loop(clean_text) is None


# ==============================================================================
# 3. Blind Spot 1: Verbatim Passthrough Preservation
# ==============================================================================


class TestPassthroughAndVerbatimPreservation:
    def test_mutated_dharani_block_even_whitespace_hard_fails(self) -> None:
        src = _make_src()
        doc = _golden_doc("en")
        doc["paragraphs"][4][1] = DEFAULT_DHARANI + " "
        res = qa.verify_single_translation(doc, src, expected_lang="en", expected_canon_id="T08n0251", expected_col="T")
        assert res["status"] == "FAIL"
        assert any("DHARANI_MUTATED_AT_4" in e for e in res["hardErrors"])

    def test_mutated_raw_latin_dharani_passthrough_hard_fails(self) -> None:
        raw_lat = "namaḥ sarva tathāgatebhyo arhadbhyaḥ samyaksaṃbuddhebhyo oṃ vajra hūṃ phaṭ svāhā"
        src = _make_src(paragraphs=DEFAULT_SRC_PARAGRAPHS + [["t", raw_lat]])
        doc = _golden_doc("en")
        doc["paragraphs"].append(["t", "Homage to all Tathāgatas, oṃ vajra hūṃ phaṭ svāhā."])
        res = qa.verify_single_translation(doc, src, expected_lang="en", expected_canon_id="T08n0251", expected_col="T")
        assert res["status"] == "FAIL"
        assert any("PASSTHROUGH_DHARANI_MUTATED_AT_5(raw_latin_dharani)" in e for e in res["hardErrors"])

    def test_mutated_unmarked_phonetic_dharani_passthrough_hard_fails(self) -> None:
        unmarked = "安爾(一)曼爾(二)摩禰(三)摩摩禰(四)旨隸(五)遮梨第(六)賒咩(七)賒履多瑋(八)"
        src = _make_src(paragraphs=DEFAULT_SRC_PARAGRAPHS + [["t", unmarked]])
        doc = _golden_doc("en")
        doc["paragraphs"].append(["t", "Aṇi maṇi mane mamane cile carite śame śaritāvi."])
        res = qa.verify_single_translation(doc, src, expected_lang="en", expected_canon_id="T08n0251", expected_col="T")
        assert res["status"] == "FAIL"
        assert any("PASSTHROUGH_DHARANI_MUTATED_AT_5(unmarked_phonetic_dharani)" in e for e in res["hardErrors"])

    def test_unmutated_all_five_passthrough_types_pass_100(self) -> None:
        raw_lat = "namaḥ sarva tathāgatebhyo arhadbhyaḥ samyaksaṃbuddhebhyo oṃ vajra hūṃ phaṭ svāhā"
        unmarked = "安爾(一)曼爾(二)摩禰(三)摩摩禰(四)旨隸(五)遮梨第(六)賒咩(七)賒履多瑋(八)"
        src = _make_src(paragraphs=DEFAULT_SRC_PARAGRAPHS + [["t", raw_lat], ["t", unmarked], ["t", "※"]])
        doc = _golden_doc("en")
        doc["paragraphs"].extend([["t", raw_lat], ["t", unmarked], ["t", "※"]])
        res = qa.verify_single_translation(doc, src, expected_lang="en", expected_canon_id="T08n0251", expected_col="T")
        assert res["status"] == "PASS" and res["qaScore"] == 100.0 and res["hardErrors"] == []


# ==============================================================================
# 4. Blind Spots 8, 9, 10: Special Tokens, Preambles, Markdown, HTML & Escapes
# ==============================================================================


class TestSpecialTokensPreamblesMarkdownHtmlEscapes:
    @pytest.mark.parametrize(
        "tok",
        [
            "<|channel>thought",
            "<channel|>",
            "thought\nLet me think about this.\n",
            "<thought>plan</thought>",
            "</thought>",
            "<|turn>model",
            "<turn|>",
            "<start_of_turn>model",
            "<end_of_turn>",
            "<|eot_id|>",
            "<|assistant|>",
            "<|message|>",
            "<think>reasoning</think>",
            "</think>",
            "<|thought|>",
            "<|/thought|>",
            "<|im_start|>",
            "<|im_end|>",
            "<|endoftext|>",
            "<|hy_Assistant|>",
            "[INST]",
            "<<SYS>>",
        ],
    )
    def test_all_special_and_thinking_tokens_hard_fail(self, tok: str) -> None:
        src = _make_src()
        doc = _golden_doc("en")
        if tok.startswith("thought\n"):
            doc["paragraphs"][2][1] = tok + doc["paragraphs"][2][1]
        else:
            doc["paragraphs"][2][1] = f"{tok} " + doc["paragraphs"][2][1]
        res = qa.verify_single_translation(doc, src, expected_lang="en", expected_canon_id="T08n0251", expected_col="T")
        assert res["status"] == "FAIL"
        assert any("THINK_LEAK_AT_2" in e for e in res["hardErrors"])

    @pytest.mark.parametrize(
        "preamble",
        [
            "Here is the English translation: ",
            "Translation: ",
            "Translator's note: ",
            "Voici la traduction: ",
            "Hier ist die Übersetzung: ",
            "Вот перевод: ",
            "白话译文：",
            "翻译如下：",
            "现代汉语翻译：",
            "日本語訳：",
            "한국어 번역: ",
        ],
    )
    def test_translator_preambles_hard_fail(self, preamble: str) -> None:
        src = _make_src()
        doc = _golden_doc("en")
        doc["paragraphs"][2][1] = preamble + doc["paragraphs"][2][1]
        res = qa.verify_single_translation(doc, src, expected_lang="en", expected_canon_id="T08n0251", expected_col="T")
        assert res["status"] == "FAIL"
        assert any("PREAMBLE_LEAK_AT_2" in e for e in res["hardErrors"])

    @pytest.mark.parametrize(
        "meta_leak",
        [
            "Read-only reference: previous section. ",
            "Read-only preceding context: do not repeat. ",
            "Output ONLY the French translation: ",
            "Эрдэмтэн Загварын Гарчиг: ",
            "【全经宏观语境与统一术语卡】",
        ],
    )
    def test_prompt_meta_leaks_hard_fail(self, meta_leak: str) -> None:
        src = _make_src()
        doc = _golden_doc("en")
        doc["paragraphs"][2][1] = meta_leak + doc["paragraphs"][2][1]
        res = qa.verify_single_translation(doc, src, expected_lang="en", expected_canon_id="T08n0251", expected_col="T")
        assert res["status"] == "FAIL"
        assert any("PROMPT_META_LEAK_AT_2" in e for e in res["hardErrors"])

    @pytest.mark.parametrize(
        "artifact,expected_code",
        [
            ("## Section Heading\n", "MARKDOWN_HEADING_AT_2"),
            ("```text\nquoted\n```\n", "CODE_FENCE_LEAK_AT_2"),
            ("See [CBETA](https://cbeta.org/T08n0251) ", "MARKDOWN_LINK_AT_2"),
            ("Empty<br>and luminous ", "HTML_TAG_LEAK_AT_2"),
            ("<p>Paragraph text</p> ", "HTML_TAG_LEAK_AT_2"),
            ("Suffering&nbsp;and&amp;affliction ", "HTML_ENTITY_LEAK_AT_2"),
            ("Bodhisattva&#39;s vow ", "HTML_ENTITY_LEAK_AT_2"),
            (r"Line one\nLine two ", "LITERAL_JSON_ESCAPE_AT_2"),
            (r'Said \"thus\" ', "LITERAL_JSON_ESCAPE_AT_2"),
            (r"Encoded \u003c tag ", "LITERAL_JSON_ESCAPE_AT_2"),
        ],
    )
    def test_hard_markdown_html_and_escape_leaks_hard_fail(self, artifact: str, expected_code: str) -> None:
        src = _make_src()
        doc = _golden_doc("en")
        doc["paragraphs"][2][1] = artifact + doc["paragraphs"][2][1]
        res = qa.verify_single_translation(doc, src, expected_lang="en", expected_canon_id="T08n0251", expected_col="T")
        assert res["status"] == "FAIL"
        assert any(expected_code in e for e in res["hardErrors"])

    def test_soft_inline_backticks_and_long_markdown_emphasis_deduct_only(self) -> None:
        src = _make_src()
        doc = _golden_doc("en")
        long_ital = (
            "*When Avalokiteśvara practiced deep prajñāpāramitā, he clearly saw that the five aggregates are empty "
            "of inherent nature and transcended every affliction, ensuring all noble practitioners who uphold this "
            "sūtra extinguish every karmic obscuration completely*."
        )
        assert len(long_ital) > 200
        doc["paragraphs"][2][1] = f"With `prajñā` and _karuṇā_: {long_ital}"
        res = qa.verify_single_translation(doc, src, expected_lang="en", expected_canon_id="T08n0251", expected_col="T")
        assert res["status"] == "PASS"
        assert res["hardErrors"] == []
        assert any("INLINE_BACKTICK_AT_2" in w for w in res["warnings"])
        assert any("MARKDOWN_EMPHASIS_AT_2" in w for w in res["warnings"])
        assert res["qaScore"] == 96.0

    def test_benign_thought_in_verse_snake_case_math_and_angle_brackets_pass(self) -> None:
        src = _make_src()
        doc = _golden_doc("en")
        doc["paragraphs"][3][1] = (
            "With a single pure thought\n"
            "Of deep compassion for all beings, a * b * c and <1> note.\n"
            "This great dhāraṇī subdues all karmic hindrances,\n"
            "And every noble wish is completely fulfilled."
        )
        res = qa.verify_single_translation(doc, src, expected_lang="en", expected_canon_id="T08n0251", expected_col="T")
        assert res["status"] == "PASS" and res["qaScore"] == 100.0 and res["hardErrors"] == []


# ==============================================================================
# 5. Blind Spots 2, 3, 5: Zero-CJK, Stray Latin, 31-Block Script & Encoding Hygiene
# ==============================================================================


class TestScriptPurityCjkLatinAndEncodingHygiene:
    @pytest.mark.parametrize("lang", ["en", "fr", "bo", "th", "ru", "ar"])
    def test_single_hanzi_leak_in_non_cjk_hard_fails(self, lang: str) -> None:
        src = _make_src()
        doc = _golden_doc(lang)
        doc["paragraphs"][2][1] = doc["paragraphs"][2][1] + " 佛"
        res = qa.verify_single_translation(doc, src, expected_lang=lang, expected_canon_id="T08n0251", expected_col="T")
        assert res["status"] == "FAIL"
        assert any("CJK_LEAK_AT_2" in e for e in res["hardErrors"])

    @pytest.mark.parametrize("lang", sorted(qa.PURE_NON_LATIN_LANGS))
    def test_stray_latin_in_pure_nonlatin_hard_fails_when_source_has_zero_latin(self, lang: str) -> None:
        src = _make_src()
        doc = _golden_doc(lang)
        doc["paragraphs"][2][1] = doc["paragraphs"][2][1] + " deva"
        res = qa.verify_single_translation(doc, src, expected_lang=lang, expected_canon_id="T08n0251", expected_col="T")
        assert res["status"] == "FAIL"
        assert any("STRAY_LATIN_IN_NONLATIN_AT_2" in e for e in res["hardErrors"])

    def test_benign_cbeta_ids_and_roman_numerals_pass_in_nonlatin(self) -> None:
        assert qa.count_stray_latin_in_nonlatin("Свиток VIII — T19n1002, No. 251") == 0
        assert qa.count_stray_latin_in_nonlatin("No way") == 5
        assert qa.count_stray_latin_in_nonlatin("Section IV") == 7
        src = _make_src()
        doc = _golden_doc("ru")
        doc["paragraphs"][1][1] = "Свиток VIII — Сутра Сердца"
        res = qa.verify_single_translation(doc, src, expected_lang="ru", expected_canon_id="T08n0251", expected_col="T")
        assert res["status"] == "PASS" and res["qaScore"] == 100.0

    @pytest.mark.parametrize(
        "lang,bad_char",
        [
            ("mn", "\u1820"),  # vertical Mongolian
            ("en", "\u03b1"),  # Greek
            ("en", "\u05d0"),  # Hebrew
            ("en", "\u0531"),  # Armenian
            ("en", "\u10d0"),  # Georgian
            ("en", "\u1200"),  # Ethiopic
            ("zh-modern", "\u3105"),  # Bopomofo
            ("ja", "\uff71"),  # Halfwidth Katakana
            ("ko", "\u3131"),  # Hangul Compat Jamo
            ("my", "\uaa60"),  # Extended Myanmar
            ("ar", "\u0750"),  # Extended Arabic
            ("ru", "\u0500"),  # Extended Cyrillic
            ("uk", "\u0501"),  # Extended Cyrillic
            ("bo", "\u0b05"),  # Oriya inside Tibetan
        ],
    )
    def test_all_new_foreign_script_blocks_hard_fail(self, lang: str, bad_char: str) -> None:
        src = _make_src()
        doc = _golden_doc(lang)
        doc["paragraphs"][2][1] = doc["paragraphs"][2][1] + f" {bad_char}"
        res = qa.verify_single_translation(doc, src, expected_lang=lang, expected_canon_id="T08n0251", expected_col="T")
        assert res["status"] == "FAIL"
        assert any("FOREIGN_SCRIPT_CONTAM_AT_2" in e for e in res["hardErrors"])

    def test_encoding_hygiene_fffd_pua_gaiji_cjk_punct_tibetan_nfc_and_global_bidi(self) -> None:
        src = _make_src()

        # U+FFFD
        d_fffd = _golden_doc("en")
        d_fffd["paragraphs"][2][1] += " \ufffd"
        assert any(
            "ENCODING_REPLACEMENT_CHAR_AT_2" in e
            for e in qa.verify_single_translation(d_fffd, src, "en", "T08n0251", "T")["hardErrors"]
        )

        # PUA
        d_pua = _golden_doc("en")
        d_pua["paragraphs"][2][1] += " \ue001"
        assert any(
            "PUA_CHAR_AT_2" in e
            for e in qa.verify_single_translation(d_pua, src, "en", "T08n0251", "T")["hardErrors"]
        )

        # CBETA gaiji (and zero-FP controls)
        assert qa.CBETA_GAIJI_RE.search("[薩-產+(辛/工)]") is not None
        assert qa.CBETA_GAIJI_RE.search("[口*鄰]") is not None
        assert qa.CBETA_GAIJI_RE.search("[1]") is None
        assert qa.CBETA_GAIJI_RE.search("[Note: anuttara-samyak-saṃbodhi]") is None
        assert qa.CBETA_GAIJI_RE.search("[Nos. 250, 252-255]") is None
        d_gaiji = _golden_doc("zh-modern")
        d_gaiji["paragraphs"][2][1] = d_gaiji["paragraphs"][2][1] + " [口*鄰]"
        assert any(
            "CBETA_GAIJI_LEAK_AT_2" in e
            for e in qa.verify_single_translation(d_gaiji, src, "zh-modern", "T08n0251", "T")["hardErrors"]
        )

        # CJK punctuation in non-CJK languages
        for lg in ("en", "mn", "bo"):
            d_p = _golden_doc(lg)
            d_p["paragraphs"][2][1] = "《" + d_p["paragraphs"][2][1] + "》"
            assert any(
                "CJK_PUNCT_LEAK_AT_2" in e
                for e in qa.verify_single_translation(d_p, src, lg, "T08n0251", "T")["hardErrors"]
            )

        # Deprecated Tibetan NFC (གྷ བྷ དྷ ཌྷ ཛྷ)
        for bad_bo in ("གྷ", "བྷ", "དྷ", "ཌྷ", "ཛྷ"):
            d_bo = _golden_doc("bo")
            d_bo["paragraphs"][2][1] = bad_bo + d_bo["paragraphs"][2][1]
            assert any(
                "DEPRECATED_TIBETAN_NFC_AT_2" in e
                for e in qa.verify_single_translation(d_bo, src, "bo", "T08n0251", "T")["hardErrors"]
            )

        # Global BIDI_OVERRIDE across ALL languages (not just ar!)
        for lg in ("en", "zh-modern", "fr", "ar"):
            d_bidi = _golden_doc(lg)
            d_bidi["paragraphs"][2][1] = "\u202e" + d_bidi["paragraphs"][2][1]
            assert any(
                "BIDI_OVERRIDE_AT_2" in e
                for e in qa.verify_single_translation(d_bidi, src, lg, "T08n0251", "T")["hardErrors"]
            )


# ==============================================================================
# 6. Blind Spot 4: Full Title & Byline Audit + Unsolicited Editorial Notes
# ==============================================================================


class TestTitleBylineAndEditorialNotes:
    def test_missing_byline_when_source_has_byline_hard_fails(self) -> None:
        src = _make_src(byline="唐 玄奘譯")
        doc = _golden_doc("en")
        doc["byline"] = ""
        res = qa.verify_single_translation(doc, src, "en", "T08n0251", "T")
        assert res["status"] == "FAIL"
        assert any("MISSING_BYLINE" in e for e in res["hardErrors"])

    def test_title_and_byline_catch_cjk_script_loop_abrahamic_trad_and_bidi(self) -> None:
        src = _make_src()

        d_cjk = _golden_doc("en")
        d_cjk["title"] = "Heart Sūtra 心經"
        assert any("CJK_LEAK_IN_TITLE" in e for e in qa.verify_single_translation(d_cjk, src, "en", "T08n0251", "T")["hardErrors"])

        d_scr = _golden_doc("ru")
        d_scr["byline"] = "Translated by Xuanzang of Tang"
        errs_scr = qa.verify_single_translation(d_scr, src, "ru", "T08n0251", "T")["hardErrors"]
        assert any("TARGET_SCRIPT_MISMATCH_IN_BYLINE" in e for e in errs_scr)
        assert any("STRAY_LATIN_IN_NONLATIN_IN_BYLINE" in e for e in errs_scr)

        d_loop = _golden_doc("en")
        d_loop["title"] = "Heart " * 10
        assert any("REPETITION_LOOP_IN_TITLE" in e for e in qa.verify_single_translation(d_loop, src, "en", "T08n0251", "T")["hardErrors"])

        d_abr = _golden_doc("en")
        d_abr["title"] = "Heart Sūtra of God"
        assert any("ABRAHAMIC_TERM_IN_TITLE" in e for e in qa.verify_single_translation(d_abr, src, "en", "T08n0251", "T")["hardErrors"])

        d_trad = _golden_doc("zh-modern")
        d_trad["title"] = "般若波羅蜜多心經"
        assert any("EXCESSIVE_TRADITIONAL_RESIDUE_IN_TITLE" in e for e in qa.verify_single_translation(d_trad, src, "zh-modern", "T08n0251", "T")["hardErrors"])

        d_bidi = _golden_doc("fr")
        d_bidi["byline"] = "\u2066" + d_bidi["byline"]
        assert any("BIDI_OVERRIDE_IN_BYLINE" in e for e in qa.verify_single_translation(d_bidi, src, "fr", "T08n0251", "T")["hardErrors"])

    @pytest.mark.parametrize("note", ["（注：异译本）", "[Note: see Taishō]", "[မှတ်ချက်: ရှင်းလင်းချက်]", "[குறிப்பு: விளக்கம்]"])
    def test_unsolicited_editorial_notes_hard_fail_in_title_byline_heading(self, note: str) -> None:
        src = _make_src()
        d_h = _golden_doc("zh-modern") if "注" in note else _golden_doc("en")
        lg = d_h["lang"]
        if lg == "en" and ("မှတ်" in note or "குறி" in note):
            lg = "my" if "မှတ်" in note else "ta"
            d_h = _golden_doc(lg)
        d_h["paragraphs"][1][1] = d_h["paragraphs"][1][1] + f" {note}"
        res = qa.verify_single_translation(d_h, src, lg, "T08n0251", "T")
        assert res["status"] == "FAIL"
        assert any("UNSOLICITED_EDITORIAL_NOTE_AT_1" in e for e in res["hardErrors"])

    def test_edition_subtitle_and_legitimate_source_inline_note_pass(self) -> None:
        # 1. `（白话译本）` in heading MUST NOT false-positive
        src = _make_src()
        d_zh = _golden_doc("zh-modern")
        d_zh["paragraphs"][1][1] = "般若波罗蜜多心经（白话译本）"
        res_zh = qa.verify_single_translation(d_zh, src, "zh-modern", "T08n0251", "T")
        assert res_zh["status"] == "PASS" and res_zh["hardErrors"] == []

        # 2. `[Note: ...]` in `kind == 't'` MUST PASS when source has CBETA inline parenthetical note
        src_note = _make_src(
            paragraphs=[
                DEFAULT_SRC_PARAGRAPHS[0],
                DEFAULT_SRC_PARAGRAPHS[1],
                [
                    "t",
                    "觀自在菩薩行深般若波羅蜜多時（古本此處作觀世音菩薩摩訶薩），照見五蘊皆空，度一切苦厄。若有善男子善女人受持讀誦此經，一切罪障悉皆消滅。",
                ],
                DEFAULT_SRC_PARAGRAPHS[3],
                DEFAULT_SRC_PARAGRAPHS[4],
            ]
        )
        d_en = _golden_doc("en")
        d_en["paragraphs"][2][1] = (
            "When the bodhisattva Avalokiteśvara [Note: ancient editions read Avalokiteśvara Bodhisattva-Mahāsattva] "
            "was deeply practicing the profound prajñāpāramitā, he clearly perceived that all five aggregates are empty "
            "of inherent existence and transcended all suffering and affliction. If any noble son or noble daughter "
            "upholds and recites this sūtra, every karmic obscuration will be completely extinguished."
        )
        res_en = qa.verify_single_translation(d_en, src_note, "en", "T08n0251", "T")
        assert res_en["status"] == "PASS" and res_en["qaScore"] == 100.0 and res_en["hardErrors"] == []


# ==============================================================================
# 7. Blind Spot 6: `zh-modern` Vernacular Purity & Stdlib T2S Table
# ==============================================================================


class TestZhModernVernacularPurity:
    def test_t2s_table_coverage_and_zero_simplified_leakage(self) -> None:
        assert len(qa.TRADITIONAL_ONLY_CHARS) >= 2900
        survey_1 = set("禪壇葉樹臺樓閣爲衆眞祕飲饑餓縛墮驚懼癡穢濁壞毀斷絕捨棄脫濟擁繪畫軀後")
        assert survey_1.issubset(qa.TRADITIONAL_ONLY_CHARS)
        simp_valid = set("乾吒夥徵拚捱摺於榘菸薹袷醣麴麽昇后干发面里复余台范只谷松系致制准云舍游折斗征术叶划曲尽圣著于覆藉祇毗净众为真秘咒回")
        assert (simp_valid & qa.TRADITIONAL_ONLY_CHARS) == set()

    def test_t2s_folded_verbatim_classical_echo_hard_fails(self) -> None:
        src = _make_src()
        doc = _golden_doc("zh-modern")
        # Trivial T2S conversion of classical source — ZERO traditional chars, yet pure classical echo!
        doc["paragraphs"][2][1] = "观自在菩萨行深般若波罗蜜多时，照见五蕴皆空，度一切苦厄。若有善男子善女人受持读诵此经，一切罪障悉皆消灭。"
        res = qa.verify_single_translation(doc, src, "zh-modern", "T08n0251", "T")
        assert res["status"] == "FAIL"
        assert any("VERBATIM_CLASSICAL_ECHO" in e for e in res["hardErrors"])

    def test_buddha_homage_litany_exempt_from_echo_false_positive(self) -> None:
        litany = "南無東方阿閦佛，南無南方寶生佛，南無西方阿彌陀佛，南無北方不空成就佛，南無中央毘盧遮那佛，南無觀世音菩薩摩訶薩。"
        litany_s = "南无东方阿閦佛，南无南方宝生佛，南无西方阿弥陀佛，南无北方不空成就佛，南无中央毗卢遮那佛，南无观世音菩萨摩诃萨。"
        src = _make_src(paragraphs=DEFAULT_SRC_PARAGRAPHS + [["t", litany]])
        doc = _golden_doc("zh-modern")
        doc["paragraphs"].append(["t", litany_s])
        res = qa.verify_single_translation(doc, src, "zh-modern", "T08n0251", "T")
        assert not any("VERBATIM_CLASSICAL_ECHO" in e for e in res["hardErrors"])

    def test_semiclassical_markers_catch_laziness_with_zero_modern_fp(self) -> None:
        # Modern Chinese zero-FP controls
        modern_clean = [
            "我们应当知道佛法的根本道理，不能轻易忽视。",
            "真如是一切诸法的实相，譬如是明镜映现万物。",
            "通过这个修行方法可以方便得到身心的安宁。",
            "只要专心持诵真言，就能够立即得到清净的智慧。",
            "佛陀告诉阿难关于这个真言的功德与修持仪轨。",
            "他并不是故意犯错，这是故事里最感人的地方。",
        ]
        for sent in modern_clean:
            assert qa.ZH_SEMICLASSICAL_MARKER_RE.findall(sent) == [], f"Unexpected FP on {sent!r}"

        # Semi-classical prose triggers soft warning, and 3+ semi-classical paras escalate to HARD FAIL
        src = _make_src(
            paragraphs=[
                DEFAULT_SRC_PARAGRAPHS[0],
                DEFAULT_SRC_PARAGRAPHS[1],
                DEFAULT_SRC_PARAGRAPHS[2],
                ["t", "爾時世尊告阿難言：若有善男子受持是經，是故當知，此人悉皆成就無量功德，何以故，以諸佛護念故。"],
                ["t", "復次阿難，若復有人書寫讀誦此陀羅尼，云何可得解脫，白佛言世尊，願為我等分別解說如是法要。"],
                DEFAULT_SRC_PARAGRAPHS[3],
                DEFAULT_SRC_PARAGRAPHS[4],
            ]
        )
        doc = _golden_doc("zh-modern", include_phonetics=False)
        semi_1 = "尔时佛告阿难言：若有善男子和善女人恭敬受持并且读诵这部经典，是故当知一切罪障悉皆消灭，功德非常殊胜圆满。"
        semi_2 = "复次阿难，若复有人用心书写并读诵这部经典，云何能得到彻底解脱？阿难白佛言：恳请世尊如是开示给我们大家听。"
        semi_3 = "尔时在场所有大众悉皆欢喜赞叹，何以故？因为这部经典能够令人即得无上正等正觉，是故我们应当认真地受持修行。"
        doc["paragraphs"] = [
            doc["paragraphs"][0],
            doc["paragraphs"][1],
            ["t", semi_1],
            ["t", semi_2],
            ["t", semi_3],
            doc["paragraphs"][3],
            doc["paragraphs"][4],
        ]
        res = qa.verify_single_translation(doc, src, "zh-modern", "T08n0251", "T")
        assert res["status"] == "FAIL"
        assert any("ZH_SEMICLASSICAL_AT_" in w for w in res["warnings"])
        assert any("ZH_SEMICLASSICAL_DOMINANT" in e for e in res["hardErrors"])

    def test_tightened_traditional_residue_and_straight_single_quotes(self) -> None:
        src = _make_src()
        # > 1% and <= 5% Trad residue -> soft warning (3 trad chars out of ~175 CJK ≈ 1.7%)
        d_soft = _golden_doc("zh-modern")
        d_soft["paragraphs"][2][1] = (
            d_soft["paragraphs"][2][1]
            .replace("经典", "經典", 1)
            .replace("观自在", "觀自在", 1)
            .replace("业障", "業障", 1)
        )
        res_soft = qa.verify_single_translation(d_soft, src, "zh-modern", "T08n0251", "T")
        assert res_soft["status"] == "PASS" and any("TRADITIONAL_RESIDUE" in w for w in res_soft["warnings"])

        # > 5% Trad residue -> HARD FAIL
        d_hard = _golden_doc("zh-modern")
        d_hard["paragraphs"][2][1] = (
            "觀自在菩薩在深入修行般若波羅蜜多的時候，清楚地照見五蘊全部都是空性，因此度脫了一切苦難與災厄。"
            "如果有善男子和善女人能夠受持並且讀誦這部經典，他們所有的業障都會完全消除。"
        )
        res_hard = qa.verify_single_translation(d_hard, src, "zh-modern", "T08n0251", "T")
        assert res_hard["status"] == "FAIL"
        assert any("EXCESSIVE_TRADITIONAL_RESIDUE" in e for e in res_hard["hardErrors"])

        # Straight single quotes -> soft warning
        d_sq = _golden_doc("zh-modern")
        d_sq["paragraphs"][2][1] = d_sq["paragraphs"][2][1].replace("空性", "'空性'")
        res_sq = qa.verify_single_translation(d_sq, src, "zh-modern", "T08n0251", "T")
        assert any("ZH_STRAIGHT_SINGLE_QUOTE_AT_2" in w for w in res_sq["warnings"])


# ==============================================================================
# 8. Blind Spot 7: Omission, Truncation, Runaway & Seam Duplication
# ==============================================================================


class TestOmissionTruncationAndSeamDuplication:
    @pytest.mark.parametrize(
        "lang,short_trans",
        [
            ("zh-modern", "是的。"),
            ("ja", "はい。"),
            ("en", "Yes indeed."),
            ("ru", "Да, верно."),
            ("ar", "نعم حقا."),
            ("th", "ใช่แล้ว"),
        ],
    )
    def test_severe_omission_at_s_len_25_hard_fails_across_all_6_families(self, lang: str, short_trans: str) -> None:
        s25 = "若有善男子善女人受持讀誦此經，一切罪障悉皆消滅。"  # 24 chars (>= 20)
        src = _make_src(paragraphs=DEFAULT_SRC_PARAGRAPHS + [["t", s25]])
        doc = _golden_doc(lang)
        doc["paragraphs"].append(["t", short_trans])
        res = qa.verify_single_translation(doc, src, lang, "T08n0251", "T")
        assert res["status"] == "FAIL"
        assert any("HARD_LENGTH_OUTLIER_AT_5" in e for e in res["hardErrors"])

    def test_abrupt_truncation_hard_and_soft_and_28_script_safe_controls(self) -> None:
        src = _make_src()

        # Hard: dangling comma
        d_comma = _golden_doc("en")
        d_comma["paragraphs"][2][1] = d_comma["paragraphs"][2][1][:-1] + ","
        assert any("ABRUPT_TRUNCATION_AT_2" in e for e in qa.verify_single_translation(d_comma, src, "en", "T08n0251", "T")["hardErrors"])

        # Hard: unclosed trailing paren
        d_paren = _golden_doc("en")
        d_paren["paragraphs"][2][1] = d_paren["paragraphs"][2][1] + " (as taught in the"
        assert any("ABRUPT_TRUNCATION_AT_2" in e for e in qa.verify_single_translation(d_paren, src, "en", "T08n0251", "T")["hardErrors"])

        # Hard: dangling English stopword
        d_word = _golden_doc("en")
        d_word["paragraphs"][2][1] = d_word["paragraphs"][2][1][:-1] + " and the"
        assert any("ABRUPT_TRUNCATION_AT_2" in e for e in qa.verify_single_translation(d_word, src, "en", "T08n0251", "T")["hardErrors"])

        # Hard: Tibetan trailing tsheg `་`
        d_bo = _golden_doc("bo")
        d_bo["paragraphs"][2][1] = d_bo["paragraphs"][2][1][:-1] + "་"
        assert any("ABRUPT_TRUNCATION_AT_2" in e for e in qa.verify_single_translation(d_bo, src, "bo", "T08n0251", "T")["hardErrors"])

        # Hard: Burmese single bar `၊` (while full stop `။` passes!)
        d_my = _golden_doc("my")
        d_my["paragraphs"][2][1] = d_my["paragraphs"][2][1][:-1] + "၊"
        assert any("ABRUPT_TRUNCATION_AT_2" in e for e in qa.verify_single_translation(d_my, src, "my", "T08n0251", "T")["hardErrors"])

        # Soft: missing terminal period in `en` on s_len >= 50
        d_noper = _golden_doc("en")
        d_noper["paragraphs"][2][1] = d_noper["paragraphs"][2][1][:-1]
        res_np = qa.verify_single_translation(d_noper, src, "en", "T08n0251", "T")
        assert res_np["hardErrors"] == [] and any("POSSIBLE_TRUNCATION_AT_2" in w for w in res_np["warnings"])

        # Positive control: colon before gāthā/dhāraṇī is NEVER flagged
        d_colon = _golden_doc("en")
        d_colon["paragraphs"][2][1] = d_colon["paragraphs"][2][1][:-1] + ":"
        res_col = qa.verify_single_translation(d_colon, src, "en", "T08n0251", "T")
        assert res_col["hardErrors"] == [] and not any("TRUNCATION" in w for w in res_col["warnings"])

    def test_seam_duplication_catches_hard_and_soft_while_exempting_source_refrains(self) -> None:
        # Build a > 750-char genuinely non-repeating Classical Chinese source paragraph (0 shared 6-grams across seam)
        uniq_chars = [chr(cp) for cp in range(0x4E00, 0x5250)]
        clauses = ["".join(uniq_chars[k * 35 : (k + 1) * 35]) + "。" for k in range(25)]
        long_src = "".join(clauses)  # 900 chars > 750, zero repeated 6-grams anywhere
        spans = qa.split_long_paragraph_spans(long_src)
        assert len(spans) >= 2

        nouns = [
            "generosity", "ethics", "patience", "diligence", "meditation", "wisdom",
            "skillfulness", "vows", "strength", "knowledge", "compassion", "equanimity",
            "mindfulness", "serenity", "insight", "luminosity", "emptiness", "signlessness",
            "wishlessness", "liberation", "concentration", "discipline", "clarity", "joy", "peace",
        ]
        verbs = [
            "cultivates", "illuminates", "stabilizes", "purifies", "harmonizes", "awakens",
            "protects", "sustains", "refines", "completes", "actualizes", "deepens",
            "clarifies", "expands", "embodies", "reveals", "strengthens", "opens",
            "guides", "elevates", "inspires", "nurtures", "directs", "fulfills", "crowns",
        ]
        # Place the seam right around span 0's proportional position (~684 / 900 ≈ 76% of trans)
        left_en = " ".join(
            f"Passage {k} {verbs[k]} {nouns[k]} through contemplative study in monastery hall {k + 10}."
            for k in range(19)
        )
        right_en = " ".join(
            f"Discourse {k} {verbs[k]} {nouns[k]} across remote mountain sanctuaries number {k + 40}."
            for k in range(19, 25)
        )
        dup_70 = "The noble bodhisattva thoroughly illuminates every realm of existence with wisdom."
        trans_hard = f"{left_en} {dup_70} {dup_70} {right_en}"
        hit_h, is_hard = qa.detect_seam_duplication(long_src, trans_hard, "en", spans)
        assert hit_h is not None and is_hard is True

        dup_35 = "With luminous wisdom and compassion"
        trans_soft = f"{left_en} {dup_35} {dup_35} {right_en}"
        hit_s, is_hard_s = qa.detect_seam_duplication(long_src, trans_soft, "en", spans)
        assert hit_s is not None and is_hard_s is False

        # CJK soft (16-char) and hard (34-char) seam duplication
        left_zh = "".join(clauses[:19])
        right_zh = "".join(clauses[19:])
        zh_dup_soft = "观自在菩萨深入修行智慧法门获得安宁"
        hit_zs, zh_hard_s = qa.detect_seam_duplication(long_src, f"{left_zh}{zh_dup_soft}{zh_dup_soft}{right_zh}", "zh-modern", spans)
        assert hit_zs is not None and zh_hard_s is False
        zh_dup_hard = "观自在菩萨深入修行般若波罗蜜多智慧法门并且彻底远离一切烦恼与痛苦障碍"
        hit_zh, zh_hard_h = qa.detect_seam_duplication(long_src, f"{left_zh}{zh_dup_hard}{zh_dup_hard}{right_zh}", "zh-modern", spans)
        assert hit_zh is not None and zh_hard_h is True

        # End-to-end check inside verify_single_translation
        src_long = _make_src(paragraphs=[DEFAULT_SRC_PARAGRAPHS[0], DEFAULT_SRC_PARAGRAPHS[1], ["t", long_src], DEFAULT_SRC_PARAGRAPHS[3], DEFAULT_SRC_PARAGRAPHS[4]])
        doc_long = _golden_doc("en")
        doc_long["paragraphs"][2][1] = trans_hard
        res_long = qa.verify_single_translation(doc_long, src_long, "en", "T08n0251", "T")
        assert any("SEAM_DUPLICATION_AT_2" in e for e in res_long["hardErrors"])

        # Positive control: when source itself repeats locally across the seam (liturgical refrain), suppress!
        refrain_src = ("觀自在菩薩以大慈悲普度一切苦難眾生悉令解脫。") * 40  # ~920 chars with local repeat
        refrain_spans = qa.split_long_paragraph_spans(refrain_src)
        refrain_trans = ("Avalokiteśvara rescues all suffering sentient beings with great compassion. ") * 40
        hit_ref, _ = qa.detect_seam_duplication(refrain_src, refrain_trans, "en", refrain_spans)
        assert hit_ref is None


# ==============================================================================
# 9. Blind Spots 11 & 12: 28-Language Abrahamic & Doctrinal Error Guards
# ==============================================================================


class TestAbrahamicAndDoctrinalGuards:
    @pytest.mark.parametrize(
        "lang,bad_term",
        [
            ("zh-modern", "上帝"),
            ("en", "Jesus Christ"),
            ("ja", "キリスト"),
            ("ko", "하나님"),
            ("vi", "Chúa Trời"),
            ("th", "พระเยซู"),
            ("bo", "ཡེ་ཤུ"),
            ("my", "ယေရှုခရစ်"),
            ("si", "යේසුස්"),
            ("km", "ព្រះយេស៊ូ"),
            ("lo", "ພະເຢຊູ"),
            ("hi", "अल्लाह"),
            ("mn", "Есүс Христ"),
            ("fr", "Jésus-Christ"),
            ("de", "Allmächtigen Gott"),
            ("es", "Jesucristo"),
            ("pt", "Jesus Cristo"),
            ("it", "Gesù Cristo"),
            ("ru", "Иисус Христос"),
            ("ar", "الله"),
            ("id", "Allah"),
            ("ms", "Allah"),
            ("nl", "Almachtige God"),
            ("pl", "Jezus Chrystus"),
            ("tr", "Allah"),
            ("uk", "Ісус Христос"),
            ("ne", "अल्लाह"),
            ("ta", "இயேசு கிறிஸ்து"),
        ],
    )
    def test_all_28_languages_hard_fail_on_severe_abrahamic_terms(self, lang: str, bad_term: str) -> None:
        src = _make_src()
        doc = _golden_doc(lang)
        doc["paragraphs"][2][1] = doc["paragraphs"][2][1] + f" {bad_term}"
        res = qa.verify_single_translation(doc, src, lang, "T08n0251", "T")
        assert res["status"] == "FAIL"
        assert any("ABRAHAMIC_SEVERE_AT_2" in e for e in res["hardErrors"])

    def test_repeated_standard_abrahamic_escalates_to_hard_fail(self) -> None:
        src = _make_src()
        doc = _golden_doc("en")
        doc["paragraphs"][2][1] = doc["paragraphs"][2][1] + " God forgives the sins of the soul."
        res = qa.verify_single_translation(doc, src, "en", "T08n0251", "T")
        assert res["status"] == "FAIL"
        assert any("REPEATED_ABRAHAMIC_DISTORTION" in e for e in res["hardErrors"])

    @pytest.mark.parametrize(
        "lang,safe_buddhist_text",
        [
            ("zh-modern", "忉利天主与诸天人皆来听法，佛陀教会众生以神通力消除罪障与业障，不堕地狱，游历阿拉迦城。"),
            ("en", "Lord Buddha taught the deva-gods and goddesses in the god-realm, without a creator, since hell realms are empty."),
            ("ja", "忉利天主と諸天の神々は神通と神呪により罪障を除き、霊鷲山に集まった。"),
            ("ko", "제천과 천신들이 신통과 신주로 죄장을 소멸하며 신부를 맞이하였다."),
            ("vi", "Chư thiên và chúa tể cõi trời dùng thần thông và thần chú diệt trừ tội chướng cùng tội nghiệp."),
            ("th", "พระพุทธเจ้าทรงแสดงธรรมแก่พระเจ้าจักรพรรดิ พระเจ้าพิมพิสาร และเหล่าเทวดาเพื่อละบาปและวิญญาณอันเศร้าหมอง"),
            ("bo", "དཀོན་མཆོག་གསུམ་ལ་སྐྱབས་སུ་མཆིའོ། སྤྱན་རས་གཟིགས་དབང་ཕྱུག་དང་ལྷ་རྣམས་ཀྱིས་སྡིག་སྒྲིབ་སྦྱོང་ངོ་།"),
            ("my", "မြတ်စွာဘုရားသည် နတ်ဒေဝါတို့အား အကုသိုလ်နှင့် ဝိညာဉ်အကြောင်း ဟောကြားတော်မူ၏။"),
            ("si", "භාග්‍යවතුන් වහන්සේ දෙවිවරුන්ට සහ දේවදූතයන්ට අනාත්ම ධර්මය දේශනා කළ සේක."),
            ("km", "ព្រះពុទ្ធគង់នៅក្នុងព្រះវិហារសម្តែងធម៌ដល់ទេវតាអំពីបាបនិងវិញ្ញាណ។"),
            ("lo", "ພະພຸດທະເຈົ້າຊົງສະແດງທຳແກ່ພະເຈົ້າຈັກກະພັດແລະເທວະດາທັງຫຼາຍເພື່ອລະກຳຊົ່ວແລະກິເລດ."),
            ("hi", "भगवान् बुद्ध ने अवलोकितेश्वर, महेश्वर और सभी देवताओं को धर्म तथा अनात्मा का उपदेश दिया।"),
            ("ne", "भगवान् बुद्धले अवलोकितेश्वर र सबै देवताहरूलाई धर्म र अनात्माको उपदेश दिनुभयो।"),
            ("ta", "பகவான் புத்தர் தேவர்களுக்கும் தருமத்தையும் ஆன்மா அற்ற தன்மையையும் அருளினார்."),
            ("mn", "Бурхан багш сүм хийдэд тэнгэрүүдэд ном айлдаж бүх нүглийг арилгав."),
            ("fr", "Les dieux célestes honorent le Bouddha et suivent le Dharma."),
            ("de", "Die Götter und Göttinnen befolgen die heilsamen Gebote des Dharma."),
            ("es", "Los dioses celestiales veneran al Buda en todos los mundos."),
            ("pt", "Os deuses celestiais veneram o Buda com devoção."),
            ("it", "Gli dei celesti proteggono coloro che recitano il sūtra."),
            ("nl", "De hemelse goden eren de Boeddha en zijn geboden."),
            ("pl", "Niebiańscy bogowie strzegą praktykujących Dharmę."),
            ("ru", "Небесные боги и светлые душевные качества защищают практикующих."),
            ("uk", "Небесні боги та добрі духи захищають тих, хто шанує Дгарму."),
            ("ar", "الآلهة السماوية والأرواح الحارسة تحمي الممارسين من الجحيم."),
            ("id", "Para dewa mengajarkan cara mengatasi lobha, dosa, dan moha menuju surga dan pembebasan."),
            ("ms", "Sekalian dewa mengatasi lobha, dosa, dan moha menuju syurga dan pembebasan."),
            ("tr", "Budist rahip, göksel tanrılar ve tanrıçalar önünde cehennem acılarından kurtuluşu öğretti."),
        ],
    )
    def test_zero_false_positives_on_authentic_buddhist_terms_across_28_langs(
        self, lang: str, safe_buddhist_text: str
    ) -> None:
        for pat in qa.ABRAHAMIC_PATTERNS[lang]:
            assert pat.findall(safe_buddhist_text) == [], f"Abrahamic FP in {lang}: {pat.findall(safe_buddhist_text)}"

    def test_severe_doctrinal_errors_hard_fail_and_valid_renderings_pass(self) -> None:
        # 1. `三昧耶` -> `samādhi` / `三昧` drift
        s_samaya = "爾時金剛手菩薩入於大三昧耶加持，宣說密教三昧耶戒，令諸行者皆悉受持成就無上菩提。"
        src_s = _make_src(paragraphs=[DEFAULT_SRC_PARAGRAPHS[0], DEFAULT_SRC_PARAGRAPHS[1], ["t", s_samaya], DEFAULT_SRC_PARAGRAPHS[3], DEFAULT_SRC_PARAGRAPHS[4]])

        d_en_bad = _golden_doc("en")
        d_en_bad["paragraphs"][2][1] = (
            "At that time Vajrapāṇi entered the great samādhi empowerment and proclaimed the esoteric samādhi vows "
            "so that all practitioners might uphold them and attain supreme awakening."
        )
        assert any(
            "DOCTRINAL_SAMAYA_SAMADHI_DRIFT_AT_2" in e
            for e in qa.verify_single_translation(d_en_bad, src_s, "en", "T08n0251", "T")["hardErrors"]
        )

        d_en_ok = _golden_doc("en")
        d_en_ok["paragraphs"][2][1] = (
            "At that time Vajrapāṇi entered the great samaya empowerment and proclaimed the esoteric samaya vows "
            "so that all practitioners might uphold them and attain supreme awakening."
        )
        assert qa.verify_single_translation(d_en_ok, src_s, "en", "T08n0251", "T")["hardErrors"] == []

        d_zh_bad = _golden_doc("zh-modern")
        d_zh_bad["paragraphs"][2][1] = "在这个时候，金刚手菩萨进入了大三昧的加持境界，向大家宣说密教三昧戒律，让所有修行者都能受持并成就无上菩提。"
        assert any(
            "DOCTRINAL_SAMAYA_SAMADHI_DRIFT_AT_2" in e
            for e in qa.verify_single_translation(d_zh_bad, src_s, "zh-modern", "T08n0251", "T")["hardErrors"]
        )

        # 2. `母陀羅尼` -> `母亲陀罗尼` / `mother's dhāraṇī`
        s_mat = "此大隨求母陀羅尼是一切如來之心印，若有善男子受持讀誦此母陀羅尼，一切罪障悉皆消滅。"
        src_m = _make_src(paragraphs=[DEFAULT_SRC_PARAGRAPHS[0], DEFAULT_SRC_PARAGRAPHS[1], ["t", s_mat], DEFAULT_SRC_PARAGRAPHS[3], DEFAULT_SRC_PARAGRAPHS[4]])

        d_zh_mat = _golden_doc("zh-modern")
        d_zh_mat["paragraphs"][2][1] = "这部大随求母亲陀罗尼是一切如来的心印，如果有善男子受持读诵这部母亲陀罗尼，所有的业障就都会彻底消除。"
        assert any(
            "DOCTRINAL_MATRIKA_MISTRANSLATION_AT_2" in e
            for e in qa.verify_single_translation(d_zh_mat, src_m, "zh-modern", "T08n0251", "T")["hardErrors"]
        )

        d_en_mat = _golden_doc("en")
        d_en_mat["paragraphs"][2][1] = (
            "This great Mahāpratisarā mother's dhāraṇī is the heart seal of all Tathāgatas; "
            "if any noble son upholds and recites this mother's dhāraṇī, all karmic obscurations are extinguished."
        )
        assert any(
            "DOCTRINAL_MATRIKA_MISTRANSLATION_AT_2" in e
            for e in qa.verify_single_translation(d_en_mat, src_m, "en", "T08n0251", "T")["hardErrors"]
        )

        # 3. Ukrainian `Помазання` & Arabic `التكريس` on `灌頂`
        s_abh = "爾時阿闍梨為諸弟子授大曼荼羅灌頂，令彼等皆得清淨智慧與無上灌頂位，速證菩提。"
        src_a = _make_src(paragraphs=[DEFAULT_SRC_PARAGRAPHS[0], DEFAULT_SRC_PARAGRAPHS[1], ["t", s_abh], DEFAULT_SRC_PARAGRAPHS[3], DEFAULT_SRC_PARAGRAPHS[4]])

        d_uk = _golden_doc("uk")
        d_uk["paragraphs"][2][1] = (
            "Тоді ачар'я дарував учням велике Помазання мандали, щоб усі вони здобули чисту мудрість "
            "і найвищий ступінь Помазання та швидко осягнули пробудження."
        )
        assert any(
            "DOCTRINAL_UK_POMAZANNYA_AT_2" in e
            for e in qa.verify_single_translation(d_uk, src_a, "uk", "T08n0251", "T")["hardErrors"]
        )

        d_ar = _golden_doc("ar")
        d_ar["paragraphs"][2][1] = (
            "في ذلك الوقت منح المعلم للتلاميذ طقس التكريس العظيم للماندالا، "
            "لينالوا جميعا الحكمة النقية ومرتبة التكريس العليا ويحققوا الاستنارة سريعا."
        )
        assert any(
            "DOCTRINAL_AR_TAKRIS_AT_2" in e
            for e in qa.verify_single_translation(d_ar, src_a, "ar", "T08n0251", "T")["hardErrors"]
        )


# ==============================================================================
# 10. Blind Spot 13: Short Gāthā & Verse Line-Count Ratio
# ==============================================================================


class TestGathaNewlineAndLineCountRatio:
    def test_short_4_line_gatha_flattened_is_flagged(self) -> None:
        g24 = "一切有為法，如夢幻泡影，如露亦如電，應作如是觀。"  # 24 chars
        src = _make_src(
            paragraphs=[
                DEFAULT_SRC_PARAGRAPHS[0],
                DEFAULT_SRC_PARAGRAPHS[1],
                ["t", "爾時世尊而說偈言：" + DEFAULT_SRC_PARAGRAPHS[2][1]],
                ["t", g24],
                DEFAULT_SRC_PARAGRAPHS[4],
            ]
        )
        doc = _golden_doc("en")
        doc["paragraphs"][3][1] = "All conditioned phenomena are like a dream, an illusion, a bubble, a shadow, like dew and lightning; thus should one view them."
        res = qa.verify_single_translation(doc, src, "en", "T08n0251", "T")
        assert any("FLATTENED_GATHA_AT_3" in w for w in res["warnings"])

    def test_12_line_gatha_with_single_stray_newline_is_flagged(self) -> None:
        g12 = "\n".join(
            [
                "我今說隨求，愍念諸有情。",
                "此大陀羅尼，能摧難調者。",
                "一切諸重罪，聞者悉消滅。",
                "諸天常守護，所願皆成就。",
                "若能常受持，必獲大安樂。",
                "魔軍皆退散，速證無上道。",
                "恆河沙諸佛，同聲咸讚歎。",
                "十方菩薩眾，悉皆共護念。",
                "世間諸苦惱，聞名盡消除。",
                "臨終無怖畏，往生極樂國。",
                "常值諸善友，永離惡道苦。",
                "圓滿菩提願，廣度諸群生。",
            ]
        )
        src = _make_src(
            paragraphs=[
                DEFAULT_SRC_PARAGRAPHS[0],
                DEFAULT_SRC_PARAGRAPHS[1],
                DEFAULT_SRC_PARAGRAPHS[2],
                ["t", g12],
                DEFAULT_SRC_PARAGRAPHS[4],
            ]
        )
        doc = _golden_doc("en")
        # Only 2 lines (< max(2, 12 // 4) == 3)
        doc["paragraphs"][3][1] = (
            "Now I proclaim the Mahāpratisarā dhāraṇī out of compassion for all sentient beings, destroying every obstacle and grave karmic hindrance.\n"
            "All Buddhas as numerous as the sands of the Ganges praise this teaching, protecting practitioners until they attain supreme awakening."
        )
        res = qa.verify_single_translation(doc, src, "en", "T08n0251", "T")
        assert any("FLATTENED_GATHA_AT_3" in w for w in res["warnings"])

        # 6 couplets (6 >= 3) -> PASS!
        doc["paragraphs"][3][1] = "\n".join(
            [
                "Now I proclaim Mahāpratisarā out of compassion, destroying all who are hard to tame.",
                "Every grave karmic hindrance is extinguished upon hearing, and deva-gods guard them always.",
                "Those who uphold it attain great peace, as Māra's hosts scatter before supreme awakening.",
                "Buddhas numerous as Ganges sands praise it, while bodhisattvas of the ten directions protect them.",
                "All worldly afflictions vanish upon hearing its name, and at death they are born in Sukhāvatī.",
                "Forever meeting noble spiritual friends, they fulfill the vow of awakening for all beings.",
            ]
        )
        res_ok = qa.verify_single_translation(doc, src, "en", "T08n0251", "T")
        assert not any("FLATTENED_GATHA" in w for w in res_ok["warnings"])


# ==============================================================================
# 11. Blind Spot 14: Full `dharaniPhonetics` Semantic, Script, Length & `paraIndex`
# ==============================================================================


class TestDharaniPhoneticsValidation:
    def test_bad_keys_paraindex_matched_id_source_and_non_dharani_target(self) -> None:
        src = _make_src()

        # paraIndex bool / str / wrong int
        for bad_pidx in (True, "4", 3):
            doc = _golden_doc("en")
            doc["dharaniPhonetics"]["4"]["paraIndex"] = bad_pidx
            assert any(
                "DHARANI_PHONETICS_PARA_INDEX_MISMATCH_AT_4" in e
                for e in qa.verify_single_translation(doc, src, "en", "T08n0251", "T")["hardErrors"]
            )

        # Bad keys: leading zero, Arabic-Indic digit, out-of-range
        for bad_key in ("04", "٤", "99"):
            doc = _golden_doc("en")
            doc["dharaniPhonetics"] = {bad_key: doc["dharaniPhonetics"]["4"]}
            assert any(
                "INVALID_DHARANI_PHONETICS_KEY" in e
                for e in qa.verify_single_translation(doc, src, "en", "T08n0251", "T")["hardErrors"]
            )

        # Non-str matchedEntryId
        doc_mid = _golden_doc("en")
        doc_mid["dharaniPhonetics"]["4"]["matchedEntryId"] = 12345
        assert any(
            "INVALID_DHARANI_PHONETICS_FIELD_matchedEntryId_AT_4" in e
            for e in qa.verify_single_translation(doc_mid, src, "en", "T08n0251", "T")["hardErrors"]
        )

        # Disallowed source
        for bad_src in ("unknown_src", "shard-", "manual"):
            doc_s = _golden_doc("en")
            doc_s["dharaniPhonetics"]["4"]["source"] = bad_src
            assert any(
                "DHARANI_PHONETICS_DISALLOWED_SOURCE_AT_4" in e
                for e in qa.verify_single_translation(doc_s, src, "en", "T08n0251", "T")["hardErrors"]
            )

        # Non-dhāraṇī target paragraph (`kind == 'h'` at 1 or prose `kind == 't'` at 2)
        for bad_target in (1, 2):
            doc_t = _golden_doc("en")
            doc_t["dharaniPhonetics"] = {
                str(bad_target): _make_phonetics_entry(bad_target, "en", AUTHENTIC_28_LANG_FIXTURES["en"]["localScript"])
            }
            assert any(
                f"DHARANI_PHONETICS_NON_DHARANI_TARGET_AT_{bad_target}" in e
                for e in qa.verify_single_translation(doc_t, src, "en", "T08n0251", "T")["hardErrors"]
            )

    def test_iast_ipa_greek_safety_localscript_and_label_validation(self) -> None:
        src = _make_src()

        # Empty IAST / IPA / localScript on matched source
        for field, err_sub in (
            ("sanskritIast", "DHARANI_PHONETICS_EMPTY_IAST_AT_4"),
            ("ipa", "DHARANI_PHONETICS_EMPTY_IPA_AT_4"),
            ("localScript", "DHARANI_PHONETICS_EMPTY_LOCAL_SCRIPT_AT_4"),
        ):
            doc = _golden_doc("en")
            doc["dharaniPhonetics"]["4"][field] = ""
            assert any(err_sub in e for e in qa.verify_single_translation(doc, src, "en", "T08n0251", "T")["hardErrors"])

        # IAST CJK leak, <think>, prose leak, gross length mismatch
        d_cjk = _golden_doc("en")
        d_cjk["dharaniPhonetics"]["4"]["sanskritIast"] = "gate gate 揭諦 svāhā"
        assert any("DHARANI_PHONETICS_IAST_CJK_LEAK_AT_4" in e for e in qa.verify_single_translation(d_cjk, src, "en", "T08n0251", "T")["hardErrors"])

        d_prose = _golden_doc("en")
        d_prose["dharaniPhonetics"]["4"]["sanskritIast"] = "Here is the Sanskrit reconstruction: gate gate svāhā"
        assert any("DHARANI_PHONETICS_IAST_PROSE_LEAK_AT_4" in e for e in qa.verify_single_translation(d_prose, src, "en", "T08n0251", "T")["hardErrors"])

        d_short = _golden_doc("en")
        d_short["dharaniPhonetics"]["4"]["sanskritIast"] = "oṃ hūṃ"  # ~2 sylls vs 18 CJK chars (ratio ~0.11 < 0.22)
        assert any("DHARANI_PHONETICS_LENGTH_MISMATCH_AT_4" in e for e in qa.verify_single_translation(d_short, src, "en", "T08n0251", "T")["hardErrors"])

        # CRITICAL Reconciliation #4: IPA with Greek phonetic symbols θ/χ/β MUST PASS; Cyrillic/Indic in IPA MUST FAIL!
        d_ipa_ok = _golden_doc("en")
        d_ipa_ok["dharaniPhonetics"]["4"]["ipa"] = "ɡɐteː θ χ β pɑːɾɐɡɐteː boːdʱɪ sʋɑːɦɑː"
        res_ipa_ok = qa.verify_single_translation(d_ipa_ok, src, "en", "T08n0251", "T")
        assert res_ipa_ok["status"] == "PASS" and res_ipa_ok["qaScore"] == 100.0

        d_ipa_bad = _golden_doc("en")
        d_ipa_bad["dharaniPhonetics"]["4"]["ipa"] = "ɡɐteː гате sʋɑːɦɑː"
        assert any("DHARANI_PHONETICS_IPA_CORRUPT_AT_4" in e for e in qa.verify_single_translation(d_ipa_bad, src, "en", "T08n0251", "T")["hardErrors"])

        # Unmapped IAST retroflexes inside Latin `[...]` HARD FAIL, while before `[` PASSES!
        d_lat_ok = _golden_doc("en")
        d_lat_ok["dharaniPhonetics"]["4"]["localScript"] = "oṃ maṇi phaṭ svāhā [om mani phat svaahaa]"
        assert qa.verify_single_translation(d_lat_ok, src, "en", "T08n0251", "T")["hardErrors"] == []

        d_lat_bad = _golden_doc("en")
        d_lat_bad["dharaniPhonetics"]["4"]["localScript"] = "oṃ maṇi phaṭ svāhā [om maṇi phaṭ svaahaa]"
        assert any("DHARANI_PHONETICS_UNMAPPED_IAST_AT_4" in e for e in qa.verify_single_translation(d_lat_bad, src, "en", "T08n0251", "T")["hardErrors"])

        # Raw IAST in Tibetan / Japanese / Russian / missing CJK in zh-modern parens
        d_bo_raw = _golden_doc("bo")
        d_bo_raw["dharaniPhonetics"]["4"]["localScript"] = DEFAULT_IAST
        assert any("DHARANI_PHONETICS_LOCAL_SCRIPT_MISMATCH_AT_4" in e for e in qa.verify_single_translation(d_bo_raw, src, "bo", "T08n0251", "T")["hardErrors"])

        d_ja_kanji = _golden_doc("ja")
        d_ja_kanji["dharaniPhonetics"]["4"]["localScript"] = "揭諦揭諦波羅揭諦波羅僧揭諦"
        assert any("DHARANI_PHONETICS_JA_NON_KANA_AT_4" in e for e in qa.verify_single_translation(d_ja_kanji, src, "ja", "T08n0251", "T")["hardErrors"])

        d_zh_bad = _golden_doc("zh-modern")
        d_zh_bad["dharaniPhonetics"]["4"]["localScript"] = f"{DEFAULT_IAST}（近似音：gate gate svaha）"
        assert any("DHARANI_PHONETICS_LOCAL_SCRIPT_MISMATCH_AT_4" in e for e in qa.verify_single_translation(d_zh_bad, src, "zh-modern", "T08n0251", "T")["hardErrors"])

        # Wrong-lang label & bare lang code label
        d_lbl_wrong = _golden_doc("de")
        d_lbl_wrong["dharaniPhonetics"]["4"]["localLabel"] = qa.EXPECTED_LANG_PHONETIC_LABELS["fr"]
        assert any("DHARANI_PHONETICS_WRONG_LANG_LABEL_AT_4" in e for e in qa.verify_single_translation(d_lbl_wrong, src, "de", "T08n0251", "T")["hardErrors"])

        d_lbl_bare = _golden_doc("en")
        d_lbl_bare["dharaniPhonetics"]["4"]["localLabel"] = "en"
        assert any("DHARANI_PHONETICS_INVALID_LABEL_AT_4" in e for e in qa.verify_single_translation(d_lbl_bare, src, "en", "T08n0251", "T")["hardErrors"])

    def test_valid_sources_unmatched_and_unmarked_phonetic_target_pass(self) -> None:
        unmarked = "安爾(一)曼爾(二)摩禰(三)摩摩禰(四)旨隸(五)遮梨第(六)賒咩(七)賒履多瑋(八)"
        src = _make_src(paragraphs=DEFAULT_SRC_PARAGRAPHS + [["t", unmarked]])
        for valid_src in (
            "curated",
            "corpus_curated_authoritative",
            "cbeta_embedded_iast",
            "shard-cbeta-embedded",
            "shard-tier5-silkroad-pali",
            "cross-sutra-bigram",
            "llm_reconstructed_provisional",
        ):
            doc = _golden_doc("en")
            doc["paragraphs"].append(["t", unmarked])
            doc["dharaniPhonetics"]["4"]["source"] = valid_src
            doc["dharaniPhonetics"]["5"] = _make_phonetics_entry(
                5,
                "en",
                "",
                source="unmatched_chinese_only",
                matched_entry_id="",
                sanskrit_iast="",
                ipa="",
            )
            res = qa.verify_single_translation(doc, src, "en", "T08n0251", "T")
            assert res["status"] == "PASS" and res["qaScore"] == 100.0, f"Failed for source={valid_src}: {res}"

        # Adversarial bypass guard: `unmatched_chinese_only` with injected `<think>` in localScript still HARD FAILS!
        doc_adv = _golden_doc("en")
        doc_adv["paragraphs"].append(["t", unmarked])
        doc_adv["dharaniPhonetics"]["5"] = _make_phonetics_entry(
            5,
            "en",
            "<think>leaked</think>",
            source="unmatched_chinese_only",
            matched_entry_id="",
            sanskrit_iast="",
            ipa="",
        )
        assert any(
            "DHARANI_PHONETICS_LOCAL_SCRIPT_CORRUPT_AT_5" in e
            for e in qa.verify_single_translation(doc_adv, src, "en", "T08n0251", "T")["hardErrors"]
        )


# ==============================================================================
# 12. Blind Spots 15 & 16: Confusable Language Pairs & Per-Paragraph Language Switch
# ==============================================================================


class TestConfusableLanguagesAndPerParaSwitch:
    def test_es_pt_confusion_caught_and_iast_n_tilde_in_pt_passes(self) -> None:
        src = _make_src()

        # Portuguese stored under Spanish -> HARD FAIL
        d_pt_in_es = _golden_doc("pt", include_phonetics=False)
        d_pt_in_es["lang"] = "es"
        assert any(
            "ES_PT_LANG_CONFUSION" in e
            for e in qa.verify_single_translation(d_pt_in_es, src, "es", "T08n0251", "T")["hardErrors"]
        )

        # Spanish stored under Portuguese -> HARD FAIL
        d_es_in_pt = _golden_doc("es", include_phonetics=False)
        d_es_in_pt["lang"] = "pt"
        assert any(
            "ES_PT_LANG_CONFUSION" in e
            for e in qa.verify_single_translation(d_es_in_pt, src, "pt", "T08n0251", "T")["hardErrors"]
        )

        # Authentic Portuguese containing Sanskrit IAST `ñ` (Mañjuśrī, prajñāpāramitā, abhijñā, jñāna) + enclitic `vê-los` -> PASS!
        d_pt_iast = _golden_doc("pt")
        d_pt_iast["paragraphs"][2][1] = (
            "Quando Mañjuśrī e Avalokiteśvara praticavam profundamente a prajñāpāramitā com jñāna e abhijñā, "
            "ao vê-los perceberam claramente que todos os cinco agregados são vazios e transcenderam todo o sofrimento, "
            "então todos os obstáculos cármicos serão completamente extintos."
        )
        res = qa.verify_single_translation(d_pt_iast, src, "pt", "T08n0251", "T")
        assert res["status"] == "PASS" and res["qaScore"] == 100.0

    def test_id_ms_confusion_caught_and_neutral_passes(self) -> None:
        src = _make_src()

        d_ms_in_id = _golden_doc("ms", include_phonetics=False)
        d_ms_in_id["lang"] = "id"
        assert any(
            "ID_MS_LANG_CONFUSION" in e
            for e in qa.verify_single_translation(d_ms_in_id, src, "id", "T08n0251", "T")["hardErrors"]
        )

        d_id_in_ms = _golden_doc("id", include_phonetics=False)
        d_id_in_ms["lang"] = "ms"
        assert any(
            "ID_MS_LANG_CONFUSION" in e
            for e in qa.verify_single_translation(d_id_in_ms, src, "ms", "T08n0251", "T")["hardErrors"]
        )

    @pytest.mark.parametrize("lang", ["fr", "de", "es", "pt", "it", "nl", "pl", "tr", "vi"])
    def test_english_stored_under_non_en_latin_lang_hard_fails(self, lang: str) -> None:
        src = _make_src()
        d_en = _golden_doc("en", include_phonetics=False)
        d_en["lang"] = lang
        # Even adding 3 French loanwords cannot bypass English-bleed ratio check!
        if lang == "fr":
            d_en["paragraphs"][2][1] += " Cependant, les êtres."
        res = qa.verify_single_translation(d_en, src, lang, "T08n0251", "T")
        assert res["status"] == "FAIL"
        assert any(
            f"ENGLISH_BLEED_IN_{lang.upper()}" in e
            or "PARA_LANG_SWITCH_TO_EN" in e
            or "LATIN_LANG_IDENTITY_MISMATCH" in e
            or "VI_DIACRITICS_TOO_LOW" in e
            for e in res["hardErrors"]
        )

    def test_cyrillic_cross_confusion_and_per_paragraph_language_switch(self) -> None:
        src = _make_src()
        # Russian stored under Ukrainian
        d_ru_in_uk = _golden_doc("ru", include_phonetics=False)
        d_ru_in_uk["lang"] = "uk"
        assert any("UK_IDENTITY_MISSING" in e for e in qa.verify_single_translation(d_ru_in_uk, src, "uk", "T08n0251", "T")["hardErrors"])

        # Ukrainian stored under Russian
        d_uk_in_ru = _golden_doc("uk", include_phonetics=False)
        d_uk_in_ru["lang"] = "ru"
        assert any("RU_CONTAINS_UKRAINIAN_DOMINANCE" in e for e in qa.verify_single_translation(d_uk_in_ru, src, "ru", "T08n0251", "T")["hardErrors"])

        # Single English paragraph hidden inside a clean 5-prose-paragraph French scripture
        extra_src = [
            ["t", f"復次舍利弗，第{k}法門開示甚深般若波羅蜜多之義，一切菩薩摩訶薩悉當如實修學，速證無上正等正覺。"]
            for k in range(1, 5)
        ]
        src_multi = _make_src(paragraphs=DEFAULT_SRC_PARAGRAPHS[:3] + extra_src + DEFAULT_SRC_PARAGRAPHS[3:])
        d_fr = _golden_doc("fr", include_phonetics=False)
        fr_clean_paras = [
            [
                "t",
                f"De plus Śāriputra, la porte du Dharma numéro {k} révèle le sens profond de la prajñāpāramitā afin que tous les bodhisattvas atteignent l'éveil suprême.",
            ]
            for k in range(1, 5)
        ]
        # Switch ONLY paragraph index 4 to English!
        fr_clean_paras[1][1] = (
            "Furthermore Śāriputra, this second gateway of the Dharma clearly reveals that all sentient beings who practice "
            "with wisdom and compassion shall transcend every karmic obstruction and attain supreme awakening."
        )
        d_fr["paragraphs"] = d_fr["paragraphs"][:3] + fr_clean_paras + d_fr["paragraphs"][3:]
        res = qa.verify_single_translation(d_fr, src_multi, "fr", "T08n0251", "T")
        assert res["status"] == "FAIL"
        assert any("PARA_LANG_SWITCH_TO_EN_AT_4" in e for e in res["hardErrors"])


# ==============================================================================
# 13. Blind Spots 17 & 18: Adjacent Duplicates, Shifted `paraIndex`, Notes & File Size
# ==============================================================================


class TestAdjacentDuplicateShiftedParaIndexNoteParityAndFileSize:
    def test_adjacent_duplicate_1_pair_soft_15_and_2_pairs_hard_fail(self) -> None:
        p_a = "觀自在菩薩行深般若波羅蜜多時，照見五蘊皆空，度一切苦厄。若有善男子受持此經，罪障消滅。"
        p_b = "爾時舍利弗從座而起，偏袒右肩，右膝著地，合掌向佛而白佛言：世尊，云何修習此甚深法門？"
        p_c = "佛告舍利弗言：色不異空，空不異色，色即是空，空即是色，受想行識亦復如是，皆無自性。"
        src = _make_src(
            paragraphs=[
                DEFAULT_SRC_PARAGRAPHS[0],
                DEFAULT_SRC_PARAGRAPHS[1],
                ["t", p_a],
                ["t", p_b],
                ["t", p_c],
                DEFAULT_SRC_PARAGRAPHS[4],
            ]
        )
        t_dup = (
            "When the bodhisattva Avalokiteśvara practiced the profound prajñāpāramitā, he saw that the five aggregates "
            "are empty of inherent nature and transcended all suffering."
        )
        t_c = (
            "The Buddha addressed Śāriputra saying that form does not differ from emptiness and emptiness does not differ "
            "from form, and the same holds true for feeling, perception, formations, and consciousness."
        )

        # 1 adjacent duplicate pair -> heavy -15.0 soft warning (qaScore <= 85.0: fails min_score=95, passes 75)
        d_one = _make_trans(
            "en",
            [
                DEFAULT_SRC_PARAGRAPHS[0],
                ["h", AUTHENTIC_28_LANG_FIXTURES["en"]["h"]],
                ["t", t_dup],
                ["t", t_dup],
                ["t", t_c],
                ["d", DEFAULT_DHARANI],
            ],
            title=AUTHENTIC_28_LANG_FIXTURES["en"]["title"],
            byline=AUTHENTIC_28_LANG_FIXTURES["en"]["byline"],
        )
        res_one_95 = qa.verify_single_translation(d_one, src, "en", "T08n0251", "T", min_score=95.0)
        assert res_one_95["status"] == "FAIL" and res_one_95["qaScore"] <= 85.0
        assert any("ADJACENT_DUPLICATE_PARAGRAPH_AT_3" in w for w in res_one_95["warnings"])
        res_one_75 = qa.verify_single_translation(d_one, src, "en", "T08n0251", "T", min_score=75.0)
        assert res_one_75["status"] == "PASS"

        # 3 consecutive identical prose paragraphs (2 adjacent pairs) -> HARD FAIL!
        d_two = _make_trans(
            "en",
            [
                DEFAULT_SRC_PARAGRAPHS[0],
                ["h", AUTHENTIC_28_LANG_FIXTURES["en"]["h"]],
                ["t", t_dup],
                ["t", t_dup],
                ["t", t_dup],
                ["d", DEFAULT_DHARANI],
            ],
            title=AUTHENTIC_28_LANG_FIXTURES["en"]["title"],
            byline=AUTHENTIC_28_LANG_FIXTURES["en"]["byline"],
        )
        res_two = qa.verify_single_translation(d_two, src, "en", "T08n0251", "T")
        assert res_two["status"] == "FAIL"
        assert any("REPEATED_ADJACENT_DUPLICATE_PARAGRAPHS" in e for e in res_two["hardErrors"])

        # Legitimate repeated identical source paragraphs -> PASS 100.0!
        src_rep = _make_src(
            paragraphs=[
                DEFAULT_SRC_PARAGRAPHS[0],
                DEFAULT_SRC_PARAGRAPHS[1],
                ["t", p_a],
                ["t", p_a],
                ["t", p_c],
                DEFAULT_SRC_PARAGRAPHS[4],
            ]
        )
        res_legit = qa.verify_single_translation(d_one, src_rep, "en", "T08n0251", "T")
        assert res_legit["status"] == "PASS" and res_legit["qaScore"] == 100.0

    def test_shifted_para_index_detected_on_varied_and_uniform_length_prose(self) -> None:
        # Signal 1: Varied-length 10-paragraph sutra shifted by +1
        src_varied = [
            ["t", "爾時世尊在王舍城耆闍崛山中，與大比丘眾千二百五十人俱，皆是大阿羅漢。"],  # ~35
            ["t", "時有菩薩摩訶薩名曰觀自在，行深般若波羅蜜多時，照見五蘊皆空，度一切苦厄。若有善男子善女人受持讀誦書寫此經，乃至為他廣說其義，所生福德無量無邊，一切重罪業障悉皆消滅，速得阿耨多羅三藐三菩提。"],  # ~95
            ["t", "舍利弗即從座起，頂禮佛足，合掌恭敬白佛言：世尊，願為宣說。"],  # ~30
            ["t", "佛告舍利弗言：諦聽諦聽，善思念之，吾當為汝分別解說此大陀羅尼甚深微妙法門，此法門乃過去現在未來三世諸佛之母，能令一切有情永離三途八難之苦，具足六波羅蜜多圓滿功德，常為十方諸佛菩薩之所護念。"],  # ~96
            ["t", "爾時阿難白佛言：世尊，當何名此經，我等云何奉持？"],  # ~24
            ["t", "佛告阿難：此經名為大隨求普遍光明清淨熾盛如意寶印心無能勝大明王大陀羅尼，汝當受持，以大悲心流布世間，令無量百千萬億眾生皆得解脫安隱快樂，永斷生死輪迴根本，證入清淨法界真如實相。"],  # ~90
            ["t", "爾時天龍八部乾闥婆阿修羅等聞佛所說，皆大歡喜。"],  # ~24
            ["t", "爾時文殊師利法王子菩薩摩訶薩，承佛威神，普觀一切大眾，以清淨梵音讚歎如來不可思議功德智慧，並發弘誓願言：我於未來無量劫中，常當擁護受持讀誦此甚深經典之一切善男子善女人，令無障礙。"],  # ~91
            ["t", "爾時彌勒菩薩亦復合掌恭敬，讚歎此經不可思議威神之力。"],  # ~26
            ["t", "說此經已，長老舍利弗及諸比丘比丘尼優婆塞優婆夷一切世間天人阿修羅等，聞佛所說，皆大歡喜，信受奉行，作禮而去。"],  # ~54
        ]
        trans_aligned = [
            ["t", "At that time the Blessed One dwelt on Vulture Peak near Rājagṛha together with a great assembly of twelve hundred and fifty bhikṣus, all great arhats."],
            ["t", "There was a bodhisattva-mahāsattva named Avalokiteśvara who, deeply practicing prajñāpāramitā, clearly perceived that the five aggregates are empty and transcended all suffering. If any noble son or daughter upholds, recites, copies, and expounds this sūtra to others, their merit is boundless, all grave karmic obstructions are completely extinguished, and they swiftly attain supreme awakening."],
            ["t", "Śāriputra immediately rose from his seat, bowed at the Buddha's feet with joined palms, and asked the Blessed One to teach."],
            ["t", "The Buddha addressed Śāriputra saying: Listen carefully and reflect well, for I shall explain in detail this profound and wondrous dhāraṇī teaching, which is the matrix of all Buddhas of the past, present, and future, liberating all sentient beings forever from the three lower realms, perfecting the six pāramitās, and securing the constant mindfulness of all Buddhas across the ten directions."],
            ["t", "Then Ānanda asked the Blessed One: What should this sūtra be named, and how should we uphold it?"],
            ["t", "The Buddha replied to Ānanda: This sūtra is called the Great Wish-Fulfilling Universally Radiant Pure Blazing Cintāmaṇi Seal Invincible Great Vidyārāja Dhāraṇī; uphold it with great compassion and spread it throughout the world so that countless millions of beings may find liberation, sever the root of saṃsāra, and realize the pure dharmadhātu."],
            ["t", "Then the devas, nāgas, gandharvas, and asuras rejoiced greatly upon hearing the Buddha's words."],
            ["t", "Then Mañjuśrī, prince of the Dharma and great bodhisattva, empowered by the Buddha's majesty, surveyed the entire assembly, praised the Tathāgata's inconceivable wisdom with a pure Brahmā voice, and made a vast vow to protect forever across countless eons every noble son and daughter who upholds and recites this profound sūtra."],
            ["t", "Then the bodhisattva Maitreya also joined his palms respectfully and praised the inconceivable spiritual power of this sūtra."],
            ["t", "When the Buddha had spoken this sūtra, the elder Śāriputra, the bhikṣus, bhikṣuṇīs, lay disciples, and all devas and asuras rejoiced greatly, faithfully accepted it, paid homage, and departed."],
        ]
        src_doc = _make_src(paragraphs=src_varied)
        # Aligned -> PASS 100.0
        t_ok = _make_trans("en", trans_aligned, title=AUTHENTIC_28_LANG_FIXTURES["en"]["title"], byline=AUTHENTIC_28_LANG_FIXTURES["en"]["byline"])
        res_ok = qa.verify_single_translation(t_ok, src_doc, "en", "T08n0251", "T")
        assert res_ok["status"] == "PASS" and not any("SHIFTED_PARA_INDEX" in e for e in res_ok["hardErrors"])

        # Shifted by +1 (rotate by 1) -> HARD FAIL SHIFTED_PARA_INDEX_DETECTED!
        trans_shifted = trans_aligned[-1:] + trans_aligned[:-1]
        t_sh = _make_trans("en", trans_shifted, title=AUTHENTIC_28_LANG_FIXTURES["en"]["title"], byline=AUTHENTIC_28_LANG_FIXTURES["en"]["byline"])
        res_sh = qa.verify_single_translation(t_sh, src_doc, "en", "T08n0251", "T")
        assert res_sh["status"] == "FAIL"
        assert any("SHIFTED_PARA_INDEX_DETECTED" in e for e in res_sh["hardErrors"])

        # Signal 2: Uniform-length 10-paragraph prose with distinct proper-noun/numeral anchors shifted by +1
        names_src = ["阿難", "舍利弗", "文殊", "觀世音", "金剛手", "阿彌陀", "彌勒", "須菩提", "藥師", "八萬四千"]
        names_en = ["Ānanda", "Śāriputra", "Mañjuśrī", "Avalokiteśvara", "Vajrapāṇi", "Amitābha", "Maitreya", "Subhūti", "Bhaiṣajyaguru", "84,000"]
        u_src = [[
            "t", f"爾時尊者{nm}於大會中合掌恭敬，讚歎如來甚深微妙般若波羅蜜多無上法門功德。"
        ] for nm in names_src]
        u_tr = [[
            "t", f"At that time the noble {nm} joined palms respectfully in the great assembly and praised the Tathāgata's profound and wondrous teaching of prajñāpāramitā."
        ] for nm in names_en]
        src_u = _make_src(paragraphs=u_src)
        t_u_ok = _make_trans("en", u_tr, title=AUTHENTIC_28_LANG_FIXTURES["en"]["title"], byline=AUTHENTIC_28_LANG_FIXTURES["en"]["byline"])
        assert qa.verify_single_translation(t_u_ok, src_u, "en", "T08n0251", "T")["status"] == "PASS"

        t_u_sh = _make_trans("en", u_tr[-1:] + u_tr[:-1], title=AUTHENTIC_28_LANG_FIXTURES["en"]["title"], byline=AUTHENTIC_28_LANG_FIXTURES["en"]["byline"])
        res_u_sh = qa.verify_single_translation(t_u_sh, src_u, "en", "T08n0251", "T")
        assert res_u_sh["status"] == "FAIL"
        assert any("SHIFTED_PARA_INDEX_DETECTED" in e for e in res_u_sh["hardErrors"])

    def test_inline_note_count_parity_and_adjacent_merge_exemption(self) -> None:
        s_3notes = (
            "觀自在菩薩行深般若時（古本異譯此處皆作觀世音菩薩摩訶薩），照見五蘊皆空（所謂色受想行識五種和合之積聚），"
            "度一切苦厄（包含生老病死怨憎會愛別離等諸多苦痛），悉皆證得無上正等正覺。"
        )
        src_3 = _make_src(paragraphs=[DEFAULT_SRC_PARAGRAPHS[0], DEFAULT_SRC_PARAGRAPHS[1], ["t", s_3notes], DEFAULT_SRC_PARAGRAPHS[3], DEFAULT_SRC_PARAGRAPHS[4]])

        # Only 1 translation note vs 3 source notes -> DROPPED_INLINE_NOTE_AT_2: 1/3
        d_drop = _golden_doc("en")
        d_drop["paragraphs"][2][1] = (
            "When Avalokiteśvara practiced deep prajñā (ancient editions read Avalokiteśvara Bodhisattva-Mahāsattva), "
            "he perceived all five aggregates are empty, transcended all suffering, and attained supreme awakening."
        )
        res_drop = qa.verify_single_translation(d_drop, src_3, "en", "T08n0251", "T")
        assert any("DROPPED_INLINE_NOTE_AT_2: 1/3" in w for w in res_drop["warnings"])

        # Tiny `(om)` (< 6 inner chars) does NOT count as a preserved note!
        d_tiny = _golden_doc("en")
        d_tiny["paragraphs"][2][1] = (
            "When Avalokiteśvara practiced deep prajñā (om), he perceived all five aggregates are empty, "
            "transcended all suffering, and attained supreme awakening."
        )
        res_tiny = qa.verify_single_translation(d_tiny, src_3, "en", "T08n0251", "T")
        assert any("DROPPED_INLINE_NOTE_AT_2: 0/3" in w for w in res_tiny["warnings"])

        # All 3 notes preserved (including nested parens inside note 2) -> PASS!
        d_ok3 = _golden_doc("en")
        d_ok3["paragraphs"][2][1] = (
            "When Avalokiteśvara practiced deep prajñā (ancient editions read Avalokiteśvara Bodhisattva-Mahāsattva), "
            "he perceived all five aggregates are empty (namely form, feeling, perception, formations (saṃskāra), and consciousness), "
            "transcended all suffering (including birth, aging, illness, and death), and attained supreme awakening."
        )
        res_ok3 = qa.verify_single_translation(d_ok3, src_3, "en", "T08n0251", "T")
        assert not any("DROPPED_INLINE_NOTE" in w for w in res_ok3["warnings"])

        # Adjacent double-gloss merge `(note1)(note2)` -> 1 combined note exempt!
        s_adj = "觀自在菩薩行深般若時（古本作觀世音菩薩摩訶薩）（唐代玄奘法師新譯本作觀自在），照見五蘊皆空，度一切苦厄。"
        src_adj = _make_src(paragraphs=[DEFAULT_SRC_PARAGRAPHS[0], DEFAULT_SRC_PARAGRAPHS[1], ["t", s_adj], DEFAULT_SRC_PARAGRAPHS[3], DEFAULT_SRC_PARAGRAPHS[4]])
        d_adj = _golden_doc("en")
        d_adj["paragraphs"][2][1] = (
            "When Avalokiteśvara practiced deep prajñā (ancient texts read Avalokiteśvara while Xuanzang translated it as Guanzizai), "
            "he clearly perceived that all five aggregates are empty and transcended all suffering."
        )
        res_adj = qa.verify_single_translation(d_adj, src_adj, "en", "T08n0251", "T")
        assert not any("DROPPED_INLINE_NOTE" in w for w in res_adj["warnings"])

    def test_file_size_ceiling_and_duplicate_json_keys_and_cbeta_source_exemption(
        self, tmp_path: pathlib.Path, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        assert qa.MAX_FILE_SIZE_BYTES == 24 * 1024 * 1024
        assert qa.MAX_GZIP_FILE_BYTES == 24 * 1024 * 1024

        # 1. File size ceiling tested by monkeypatching MAX_GZIP_FILE_BYTES AND MAX_FILE_SIZE_BYTES
        p = tmp_path / "en" / "T" / "T08n0251.json.gz"
        _write_gz_json(p, _golden_doc("en"))
        actual_size = p.stat().st_size
        assert actual_size > 100

        monkeypatch.setattr(qa, "MAX_GZIP_FILE_BYTES", actual_size - 10)
        data, err = qa.load_gzip_json_object(p)
        assert data is None and err is not None and "FILE_SIZE_EXCEEDS_LIMIT" in err

        monkeypatch.setattr(qa, "MAX_GZIP_FILE_BYTES", 24 * 1024 * 1024)
        monkeypatch.setattr(qa, "MAX_FILE_SIZE_BYTES", actual_size - 10)
        data2, err2 = qa.load_gzip_json_object(p)
        assert data2 is None and err2 is not None and "FILE_SIZE_EXCEEDS_LIMIT" in err2

        # CBETA source files skip size ceilings & duplicate-key checks!
        data_src, err_src = qa.load_gzip_json_object(p, max_bytes=None, reject_duplicate_keys=False)
        assert data_src is not None and err_src is None

        # 2. Duplicate JSON keys rejected in load_gzip_json_object (default) and manifest
        monkeypatch.setattr(qa, "MAX_FILE_SIZE_BYTES", 24 * 1024 * 1024)
        dup_p = tmp_path / "dup.json.gz"
        with gzip.open(dup_p, "wt", encoding="utf-8") as fh:
            fh.write('{"id": "T08n0251", "id": "T08n0252", "lang": "en"}')
        d_dup, e_dup = qa.load_gzip_json_object(dup_p)
        assert d_dup is None and e_dup is not None and "DUPLICATE_JSON_KEY" in e_dup

        # Manifest with duplicate key fails directory audit
        t_dup_dir, c_dup_dir = _build_dir(tmp_path / "dup_man", {("en", "T08n0251"): _golden_doc("en")}, {"T08n0251": _make_src()})
        with gzip.open(t_dup_dir / "manifest.json.gz", "wt", encoding="utf-8") as fh:
            fh.write('{"version": "1.1.0", "version": "1.0.0"}')
        rep_dup = qa.verify_translations_directory(t_dup_dir, c_dup_dir)
        assert rep_dup["overallStatus"] == "FAIL"
        assert any("DUPLICATE_JSON_KEY" in e for e in rep_dup["manifestErrors"])


# ==============================================================================
# 14. All 28 Languages Zero False Positives (100.0 Score Across Entire Matrix)
# ==============================================================================


class TestAll28LanguagesZeroFalsePositives:
    def test_fixture_matrix_covers_exact_28_static_db_languages(self) -> None:
        assert set(AUTHENTIC_28_LANG_FIXTURES.keys()) == set(qa.STATIC_DB_LANG_CODES)
        assert len(AUTHENTIC_28_LANG_FIXTURES) == 28

    @pytest.mark.parametrize("lang", qa.STATIC_DB_LANG_CODES)
    def test_each_of_28_languages_passes_with_perfect_100_score(self, lang: str) -> None:
        src = _make_src()
        doc = _golden_doc(lang, include_phonetics=True)
        res = qa.verify_single_translation(
            doc, src, expected_lang=lang, expected_canon_id="T08n0251", expected_col="T", min_score=98.0
        )
        assert res["status"] == "PASS", f"{lang} failed: {res}"
        assert res["hardErrors"] == [], f"{lang} hardErrors: {res['hardErrors']}"
        assert res["warnings"] == [], f"{lang} warnings: {res['warnings']}"
        assert res["qaScore"] == 100.0, f"{lang} qaScore={res['qaScore']}"


# ==============================================================================
# 15. CLI Exit Codes, Manifest Bijection, `--write-scores` & `--report-json`
# ==============================================================================


class TestCliExitCodesWriteScoresAndReportJson:
    def test_cli_pass_write_scores_and_report_json(self, tmp_path: pathlib.Path) -> None:
        src = _make_src()
        t_dir, c_dir = _build_dir(
            tmp_path,
            {("en", "T08n0251"): _golden_doc("en"), ("zh-modern", "T08n0251"): _golden_doc("zh-modern")},
            {"T08n0251": src},
        )
        report_fp = tmp_path / "qa_report.json"
        rc = qa.main(
            [
                "--translations-dir",
                str(t_dir),
                "--cbeta-dir",
                str(c_dir),
                "--min-score",
                "98.0",
                "--write-scores",
                "--report-json",
                str(report_fp),
            ]
        )
        assert rc == 0
        report = json.loads(report_fp.read_text(encoding="utf-8"))
        assert report["overallStatus"] == "PASS"
        assert report["totalFiles"] == 2
        assert report["passedFiles"] == 2
        assert report["failedFiles"] == 0
        assert report["averageQaScore"] == 100.0
        assert report["manifestErrors"] == []

        # Verify `--write-scores` atomically persisted qaScore into `.json.gz`
        en_saved, err = qa.load_gzip_json_object(t_dir / "en" / "T" / "T08n0251.json.gz")
        assert err is None and en_saved is not None and en_saved["qaScore"] == 100.0

    def test_cli_exit_1_on_hard_fail_manifest_mismatch_low_score_and_empty_dir(self, tmp_path: pathlib.Path) -> None:
        src = _make_src()

        # 1. Hard fail -> exit 1
        bad = _golden_doc("en")
        bad["paragraphs"][4][1] = "mutated dharani"
        t1, c1 = _build_dir(tmp_path / "case1", {("en", "T08n0251"): bad}, {"T08n0251": src})
        assert qa.main(["--translations-dir", str(t1), "--cbeta-dir", str(c1)]) == 1

        # 2. Manifest count mismatch -> exit 1
        t2, c2 = _build_dir(
            tmp_path / "case2",
            {("en", "T08n0251"): _golden_doc("en")},
            {"T08n0251": src},
            manifest_override={"counts": {"en": 99}},
        )
        assert qa.main(["--translations-dir", str(t2), "--cbeta-dir", str(c2)]) == 1

        # 3. File with no hard errors but qaScore < --min-score -> exit 1
        soft_only = _golden_doc("en")
        soft_only["paragraphs"][2][1] = "**bolded** " + soft_only["paragraphs"][2][1]
        t3, c3 = _build_dir(tmp_path / "case3", {("en", "T08n0251"): soft_only}, {"T08n0251": src})
        assert qa.main(["--translations-dir", str(t3), "--cbeta-dir", str(c3), "--min-score", "99.0"]) == 1

        # 4. Empty directory -> exit 1
        empty_t = tmp_path / "case4" / "translations"
        empty_t.mkdir(parents=True)
        assert qa.main(["--translations-dir", str(empty_t), "--cbeta-dir", str(c1), "--no-manifest"]) == 1


# ==============================================================================
# 16. Security / ReDoS & Strictly Linear-Time Performance (< 1.0s on 100 KB)
# ==============================================================================


class TestReDoSAndLinearTimePerformance:
    def test_100kb_adversarial_inputs_finish_well_under_1_second(self) -> None:
        adv_stars = "*" * 100_000
        adv_brackets = "[" * 50_000 + "](" * 25_000
        adv_html = "<p " * 33_333
        adv_abc = "abc" * 33_333
        adv_200 = ("x" * 199 + " ") * 500
        # 100 KB of 3x repeated unique non-repeating 199-char chunks (just below the 4x loop threshold!)
        alphabet = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789"
        adv_near_loop = "".join(
            (
                f"{k:04d}:"
                + "".join(alphabet[(k * 17 + j * 31 + (j // 7)) % len(alphabet)] for j in range(193))
                + " "
            )
            * 3
            for k in range(167)
        )
        adv_parens = "(" * 10_000 + ")" * 10_000

        t0 = time.perf_counter()
        assert qa.MARKDOWN_EMPHASIS_RE.search(adv_stars) is None
        assert qa.MARKDOWN_LINK_RE.search(adv_brackets) is None
        assert qa.HTML_TAG_RE.search(adv_html) is None
        assert qa.CBETA_GAIJI_RE.search(adv_brackets) is None
        assert qa.detect_repetition_loop(adv_abc) is not None
        assert qa.detect_repetition_loop(adv_200) is not None
        assert qa.detect_repetition_loop(adv_near_loop) is None
        assert qa.count_bracketed_notes(adv_parens, min_inner_len=6) == 1
        elapsed = time.perf_counter() - t0
        assert elapsed < 1.0, f"Adversarial 100 KB checks took {elapsed:.3f}s (>= 1.0s)"

    def test_cbeta_gaiji_bracket_notes_and_80kb_seam_are_strictly_linear_time(self) -> None:
        # Item 1: Unclosed CJK/operator ReDoS payloads on CBETA_GAIJI_RE (< 50 ms each)
        for payload in ("[" + "口*" * 50_000, "[" + "薩-" * 50_000, "[" + "佛+" * 50_000):
            t0 = time.perf_counter()
            assert qa.CBETA_GAIJI_RE.search(payload) is None
            assert (time.perf_counter() - t0) < 0.05
        for real_gaiji in ("[薩-產+(辛/工)]", "[口*薩]", "[少/兔]", "[口*鄰]"):
            assert qa.CBETA_GAIJI_RE.search(real_gaiji) is not None
        for safe_br in ("[1]", "[Note: anuttara-samyak-saṃbodhi]", "[Nos. 250, 252-255]"):
            assert qa.CBETA_GAIJI_RE.search(safe_br) is None

        # Item 2: Unmatched mixed brackets in count_bracketed_notes (< 50 ms on pure mismatch)
        t0 = time.perf_counter()
        assert qa.count_bracketed_notes("(" * 50_000 + "]" * 50_000) == 0
        assert (time.perf_counter() - t0) < 0.05
        t1 = time.perf_counter()
        assert qa.count_bracketed_notes("(" * 50_000 + "]" * 50_000 + "(abcdef)") == 0
        assert (time.perf_counter() - t1) < 0.25

        # Item 3: 80 KB boilerplate-heavy non-repeating paragraph in detect_seam_duplication (O(N) linear scaling + < 1.0s)
        def _make_seam_payload(blocks: int) -> tuple[str, list[tuple[int, int]], str]:
            src_s = "".join(
                "".join(chr(0x4E00 + ((b * 131 + c * 17 + (b // 97)) % 20000)) for c in range(39)) + "。"
                for b in range(blocks)
            )
            tr_s = " ".join(
                f"Segment-{b:04d} clarifies contemplative factor-{(b * 37) % 997:03d} with unique phrase-{(b * 53) % 991:03d}."
                for b in range(blocks)
            )
            return src_s, qa.split_long_paragraph_spans(src_s), tr_s

        src_20k, spans_20k, trans_36k = _make_seam_payload(500)
        src_80k, spans_80k, trans_144k = _make_seam_payload(2000)
        assert len(spans_80k) >= 100
        t20 = time.perf_counter()
        assert qa.detect_seam_duplication(src_20k, trans_36k, "en", spans_20k) == (None, False)
        dt_20k = time.perf_counter() - t20
        t80 = time.perf_counter()
        assert qa.detect_seam_duplication(src_80k, trans_144k, "en", spans_80k) == (None, False)
        dt_80k = time.perf_counter() - t80
        assert dt_80k < 1.0, f"80 KB seam scan took {dt_80k:.3f}s (>= 1.0s)"
        assert dt_80k < max(0.25, dt_20k * 6.0), f"Non-linear seam scaling: 20K={dt_20k:.4f}s, 80K={dt_80k:.4f}s"


# ==============================================================================
# 17. Iteration 2 Hardening Regressions (Items 3b–18 & Contract 2B Parity)
# ==============================================================================


class TestIteration2HardeningAndContract2BParity:
    def test_item3_non_straddling_liturgical_refrain_and_5char_refrain_pass_100(self) -> None:
        # 838-char paragraph with legitimate back-to-back refrain 55 chars BEFORE seam_end
        uniq = [chr(0x4E00 + k) for k in range(1000)]
        prefix = "".join("".join(uniq[k * 35 : (k + 1) * 35]) + "。" for k in range(16)) + "".join(uniq[560:586]) + "。"
        refrain_zh = "一切諸佛皆悉護念，一切菩薩皆悉守護。"
        gap_before_seam = "".join(uniq[600:654]) + "。"
        tail_after_seam = "".join("".join(uniq[660 + k * 35 : 660 + (k + 1) * 35]) + "。" for k in range(4))
        src_para = prefix + refrain_zh + refrain_zh + gap_before_seam + tail_after_seam
        assert len(src_para) > 750
        spans = qa.split_long_paragraph_spans(src_para)
        assert len(spans) >= 2

        left_en = " ".join(f"Unique section {k} expounds Dharma aspect {k + 100} clearly." for k in range(17))
        refrain_en = "All the Buddhas are mindful of them and all the Bodhisattvas protect them."
        mid_en = "Continuing onward through contemplation of emptiness and compassion without hindrance."
        right_en = " ".join(f"Closing exposition {k} illuminates pure liberation path {k + 200}." for k in range(4))
        trans_para = f"{left_en} {refrain_en} {refrain_en} {mid_en} {right_en}"
        assert qa.detect_seam_duplication(src_para, trans_para, "en", spans) == (None, False)

        # 5-CJK-char refrain (`一切如來心`) repeated nearby inside seam window -> PASS (no FP)
        r5_src = prefix + "一切如來心清淨無垢，一切如來心光明照耀。" + gap_before_seam + tail_after_seam
        r5_spans = qa.split_long_paragraph_spans(r5_src)
        r5_tr = f"{left_en} The wondrous heart of all the Tathāgatas. The wondrous heart of all the Tathāgatas. {mid_en} {right_en}"
        assert qa.detect_seam_duplication(r5_src, r5_tr, "en", r5_spans) == (None, False)

    def test_item4_malformed_manifest_unhashable_and_mixed_types_never_crash(self, tmp_path: pathlib.Path) -> None:
        src = _make_src()
        bad_manifests = [
            {"languages": [["en"]]},
            {"languages": ["en", 123]},
            {"languages": [{"en": 1}]},
            {"scriptures": {"T08n0251": [["en"]]}},
            {"scriptures": {"T08n0251": ["en", {"lang": "en"}]}},
        ]
        for idx, override in enumerate(bad_manifests):
            t_dir, c_dir = _build_dir(
                tmp_path / f"bad_man_{idx}",
                {("en", "T08n0251"): _golden_doc("en")},
                {"T08n0251": src},
                manifest_override=override,
            )
            rep_fp = tmp_path / f"bad_man_{idx}_report.json"
            rc = qa.main(["--translations-dir", str(t_dir), "--cbeta-dir", str(c_dir), "--report-json", str(rep_fp)])
            assert rc == 1
            rep = json.loads(rep_fp.read_text(encoding="utf-8"))
            assert rep["overallStatus"] == "FAIL"
            assert len(rep["manifestErrors"]) >= 1

    def test_item5_malformed_src_paras_emit_structured_errors_without_crashing(self) -> None:
        src_bad = _make_src()
        src_bad["paragraphs"] = [[], None, ["d"], ["t", DEFAULT_SRC_PARAGRAPHS[2][1]], ["d", DEFAULT_DHARANI]]
        doc = _golden_doc("en")
        doc["dharaniPhonetics"] = {"0": _make_phonetics_entry(0, "en", AUTHENTIC_28_LANG_FIXTURES["en"]["localScript"])}
        res = qa.verify_single_translation(doc, src_bad, "en", "T08n0251", "T")
        assert res["status"] == "FAIL"
        assert any("INVALID_SOURCE_PARAGRAPH_TUPLE_AT_0" in e for e in res["hardErrors"])
        assert any("INVALID_SOURCE_PARAGRAPH_TUPLE_AT_1" in e for e in res["hardErrors"])
        assert any("INVALID_SOURCE_PARAGRAPH_TUPLE_AT_2" in e for e in res["hardErrors"])

    def test_item6_null_dharani_phonetics_and_deep_iterative_dangerous_keys(self) -> None:
        src = _make_src()
        doc_null = _golden_doc("en")
        doc_null["dharaniPhonetics"] = None
        res_null = qa.verify_single_translation(doc_null, src, "en", "T08n0251", "T")
        assert res_null["status"] == "FAIL"
        assert "INVALID_DHARANI_PHONETICS_TYPE" in res_null["hardErrors"]

        # Deep nesting at depth 25 AND depth 2000 (no silent depth > 16 cutoff, no RecursionError)
        deep_25: dict[str, Any] = {"__proto__": {"polluted": True}}
        for _ in range(25):
            deep_25 = {"nested": deep_25}
        assert qa.has_dangerous_keys(deep_25) is True

        deep_2000: dict[str, Any] = {"constructor": "bad"}
        for _ in range(2000):
            deep_2000 = {"a": deep_2000}
        assert qa.has_dangerous_keys(deep_2000) is True

        doc_deep = _golden_doc("en")
        doc_deep["extraMeta"] = deep_25
        res_deep = qa.verify_single_translation(doc_deep, src, "en", "T08n0251", "T")
        assert "DANGEROUS_KEY_DETECTED" in res_deep["hardErrors"]

    def test_item7_authoritative_corpus_ritual_dharani_repetition_passes_while_provisional_loop_fails(self) -> None:
        ritual_zh = "醯哩醯哩 醯哩醯哩 醯哩醯哩 醯哩醯哩 醯哩醯哩 醯哩醯哩 莎訶"
        ritual_iast = "hiri hiri hiri hiri hiri hiri hiri hiri hiri hiri hiri hiri svāhā"
        ritual_ipa = "ɦɪɾɪ ɦɪɾɪ ɦɪɾɪ ɦɪɾɪ ɦɪɾɪ ɦɪɾɪ ɦɪɾɪ ɦɪɾɪ ɦɪɾɪ ɦɪɾɪ ɦɪɾɪ ɦɪɾɪ sʋɑːɦɑː"
        ritual_loc = f"{ritual_iast} [hiri hiri hiri hiri hiri hiri hiri hiri hiri hiri hiri hiri svaahaa]"
        src = _make_src(paragraphs=DEFAULT_SRC_PARAGRAPHS[:4] + [["d", ritual_zh]])

        # Authoritative corpus sources MUST PASS 100.0 even with 12x ritual syllable repetition
        for auth_src in ("curated", "shard-gretil", "corpus_curated_authoritative", "cbeta_embedded_iast"):
            doc_ok = _golden_doc("en")
            doc_ok["paragraphs"][4][1] = ritual_zh
            doc_ok["dharaniPhonetics"]["4"] = _make_phonetics_entry(
                4,
                "en",
                ritual_loc,
                source=auth_src,
                sanskrit_iast=ritual_iast,
                ipa=ritual_ipa,
            )
            res_ok = qa.verify_single_translation(doc_ok, src, "en", "T08n0251", "T")
            assert res_ok["status"] == "PASS" and res_ok["qaScore"] == 100.0, f"FP on {auth_src}: {res_ok}"

        # Provisional LLM reconstruction with runaway loop MUST STILL HARD FAIL on IAST, IPA, and localScript!
        doc_prov = _golden_doc("en")
        doc_prov["paragraphs"][4][1] = ritual_zh
        doc_prov["dharaniPhonetics"]["4"] = _make_phonetics_entry(
            4,
            "en",
            ritual_loc,
            source="llm_reconstructed_provisional",
            sanskrit_iast=ritual_iast,
            ipa=ritual_ipa,
        )
        res_prov = qa.verify_single_translation(doc_prov, src, "en", "T08n0251", "T")
        assert res_prov["status"] == "FAIL"
        assert "DHARANI_PHONETICS_IAST_LOOP_AT_4" in res_prov["hardErrors"]
        assert "DHARANI_PHONETICS_IPA_LOOP_AT_4" in res_prov["hardErrors"]
        assert "DHARANI_PHONETICS_LOCAL_SCRIPT_LOOP_AT_4" in res_prov["hardErrors"]

    def test_item8_dharani_phonetics_bypass_closures_and_single_syllable_bija_pass(self) -> None:
        src = _make_src()

        # 1. localLabel CJK leak in en/bo, preamble leak, and non-script label in en
        for lg, bad_lbl, exp_err in (
            ("en", "梵文注音说明", "DHARANI_PHONETICS_CORRUPT_LABEL_AT_4"),
            ("en", "English Pronunciation 梵文", "DHARANI_PHONETICS_CORRUPT_LABEL_AT_4"),
            ("bo", "བོད་ཡིག་སྔགས་ཀློག 佛经", "DHARANI_PHONETICS_CORRUPT_LABEL_AT_4"),
            ("en", "Here is the academic translation: Sanskrit IAST", "DHARANI_PHONETICS_CORRUPT_LABEL_AT_4"),
            ("en", "---", "DHARANI_PHONETICS_LABEL_SCRIPT_MISMATCH_AT_4"),
        ):
            doc = _golden_doc(lg)
            doc["dharaniPhonetics"]["4"]["localLabel"] = bad_lbl
            errs = qa.verify_single_translation(doc, src, lg, "T08n0251", "T")["hardErrors"]
            assert any(exp_err in e for e in errs), f"Missed {bad_lbl!r} in {lg}: {errs}"

        # 2. localScript empty zh-modern parens, punct-only, preamble, translator note, gaiji, stray Latin in bo, non-final Latin [pāḍaṭa]
        for lg, bad_ls, exp_err in (
            ("zh-modern", "tadyathā oṃ gate（近似音：）", "DHARANI_PHONETICS_LOCAL_SCRIPT_MISMATCH_AT_4"),
            ("zh-modern", "tadyathā oṃ gate(近似音:)", "DHARANI_PHONETICS_LOCAL_SCRIPT_MISMATCH_AT_4"),
            ("en", "---", "DHARANI_PHONETICS_LOCAL_SCRIPT_MISMATCH_AT_4"),
            ("bo", "---", "DHARANI_PHONETICS_LOCAL_SCRIPT_MISMATCH_AT_4"),
            ("fr", "Here is the academic French translation: gate gate [ga-te ga-te]", "DHARANI_PHONETICS_LOCAL_SCRIPT_CORRUPT_AT_4"),
            ("en", "Translator's note: guide. gate gate [gate gate]", "DHARANI_PHONETICS_LOCAL_SCRIPT_CORRUPT_AT_4"),
            ("zh-modern", "gate（近似音：[口*鄰] 嘎爹）", "DHARANI_PHONETICS_LOCAL_SCRIPT_CORRUPT_AT_4"),
            ("bo", "ག་ཏེ་ག་ཏེ་པཱ་ར་ག་ཏེ་པཱ་ར་སཾ་ག་ཏེ་བོ་དྷི་སྭཱ་ཧཱ། note", "DHARANI_PHONETICS_STRAY_LATIN_AT_4"),
            ("en", "gate [pāḍaṭa] pāragate [paaragate]", "DHARANI_PHONETICS_UNMAPPED_IAST_AT_4"),
        ):
            doc = _golden_doc(lg)
            doc["dharaniPhonetics"]["4"]["localScript"] = bad_ls
            errs = qa.verify_single_translation(doc, src, lg, "T08n0251", "T")["hardErrors"]
            assert any(exp_err in e for e in errs), f"Missed localScript {bad_ls!r} in {lg}: {errs}"

        # 3. IPA stub, preamble, meta-leak
        for bad_ipa in ("TODO placeholder ɡɐteː", "Here is the IPA: ɡɐteː", "Output ONLY the English translation: ɡɐteː"):
            doc = _golden_doc("en")
            doc["dharaniPhonetics"]["4"]["ipa"] = bad_ipa
            errs = qa.verify_single_translation(doc, src, "en", "T08n0251", "T")["hardErrors"]
            assert any("DHARANI_PHONETICS_IPA_CORRUPT_AT_4" in e for e in errs), f"Missed IPA {bad_ipa!r}: {errs}"

        # 4. Single-syllable bīja/seed mantra (`oṃ` / `āḥ`) PASSES 100.0
        for seed_zh, seed_iast, seed_ipa, seed_loc in (
            ("唵", "oṃ", "oːm", "oṃ [om]"),
            ("阿", "āḥ", "ɑːh", "āḥ [aah]"),
        ):
            src_bija = _make_src(paragraphs=DEFAULT_SRC_PARAGRAPHS[:4] + [["d", seed_zh]])
            doc_bija = _golden_doc("en")
            doc_bija["paragraphs"][4][1] = seed_zh
            doc_bija["dharaniPhonetics"]["4"] = _make_phonetics_entry(
                4, "en", seed_loc, sanskrit_iast=seed_iast, ipa=seed_ipa
            )
            res_bija = qa.verify_single_translation(doc_bija, src_bija, "en", "T08n0251", "T")
            assert res_bija["status"] == "PASS" and res_bija["qaScore"] == 100.0, f"Bija FP on {seed_iast}: {res_bija}"

    @pytest.mark.parametrize(
        "lang,heading_with_cbeta_id",
        [
            ("ru", "Свиток VIII — T19n1002, No. 1002"),
            ("ru", "Книга IV (No. 251)"),
            ("bo", "བམ་པོ་ VIII — T19n1002"),
            ("hi", "अध्याय VIII — No. 1002"),
            ("th", "ผูกที่ VIII — T19n1002"),
        ],
    )
    def test_item9_nonlatin_titles_and_headings_with_benign_cbeta_ids_pass_100(
        self, lang: str, heading_with_cbeta_id: str
    ) -> None:
        src = _make_src()
        doc = _golden_doc(lang)
        doc["title"] = heading_with_cbeta_id
        doc["paragraphs"][1][1] = heading_with_cbeta_id
        res = qa.verify_single_translation(doc, src, lang, "T08n0251", "T")
        assert res["status"] == "PASS" and res["qaScore"] == 100.0 and res["hardErrors"] == [], f"FP on {lang}: {res}"

    def test_item10_german_and_polish_closing_quotes_pass_while_unmatched_openers_fail(self) -> None:
        src = _make_src()
        for lg, quoted in (
            (
                "de",
                "Zu jener Zeit sprach der Erhabene zu Ānanda: „Alle bedingten Erscheinungen sind vergänglich; ihr sollt eifrig Achtsamkeit und Weisheit üben und nicht nachlässig sein.“",
            ),
            (
                "de",
                "Zu jener Zeit sprach der Erhabene zu Ānanda: »Alle bedingten Erscheinungen sind vergänglich; ihr sollt eifrig Achtsamkeit und Weisheit üben und nicht nachlässig sein.«",
            ),
            (
                "de",
                "Zu jener Zeit sprach der Erhabene zu Ānanda: ‚Alle bedingten Erscheinungen sind leer von eigenem Wesen und führen durch weise Einsicht zur Befreiung.‘",
            ),
            (
                "pl",
                "Wówczas Błogosławiony rzekł do Ānandy: „Wszystkie zjawiska uwarunkowane są nietrwałe, dlatego ćwiczcie się pilnie w uważności i mądrości.“",
            ),
        ):
            doc = _golden_doc(lg)
            doc["paragraphs"][2][1] = quoted
            res = qa.verify_single_translation(doc, src, lg, "T08n0251", "T")
            assert res["status"] == "PASS" and res["qaScore"] == 100.0, f"Quote FP in {lg}: {res}"

        # Unmatched trailing openers STILL hard-fail ABRUPT_TRUNCATION
        for lg, bad_tail in (
            ("en", AUTHENTIC_28_LANG_FIXTURES["en"]["prose"][:-1] + " “"),
            ("fr", AUTHENTIC_28_LANG_FIXTURES["fr"]["prose"][:-1] + " «"),
            ("de", AUTHENTIC_28_LANG_FIXTURES["de"]["prose"][:-1] + " „"),
        ):
            doc_bad = _golden_doc(lg)
            doc_bad["paragraphs"][2][1] = bad_tail
            errs = qa.verify_single_translation(doc_bad, src, lg, "T08n0251", "T")["hardErrors"]
            assert any("ABRUPT_TRUNCATION_AT_2" in e for e in errs), f"Missed unmatched opener in {lg}: {errs}"

    def test_item11_zh_modern_70c_and_76c_buddha_homage_litanies_pass_100(self) -> None:
        litanies = [
            (
                "南無東方善德佛、南無東南無憂德佛、南無南方栴檀德佛、南無西南寶施佛、南無西方無量明佛、南無西北華德佛、南無北方相德佛、南無東北三乘行佛、南無上方廣眾德佛、南無下方明德佛。",
                "南无东方善德佛、南无东南无忧德佛、南无南方栴檀德佛、南无西南宝施佛、南无西方无量明佛、南无西北华德佛、南无北方相德佛、南无东北三乘行佛、南无上方广众德佛、南无下方明德佛。",
            ),
            (
                "南無本師釋迦牟尼佛、南無西方極樂世界阿彌陀佛、南無東方淨琉璃世界藥師琉璃光如來、南無大智文殊師利菩薩、南無大行普賢菩薩、南無大悲觀世音菩薩、南無大願地藏王菩薩。",
                "南无本师释迦牟尼佛、南无西方极乐世界阿弥陀佛、南无东方净琉璃世界药师琉璃光如来、南无大智文殊师利菩萨、南无大行普贤菩萨、南无大悲观世音菩萨、南无大愿地藏王菩萨。",
            ),
        ]
        for s_lit, t_lit in litanies:
            src = _make_src(paragraphs=DEFAULT_SRC_PARAGRAPHS + [["t", s_lit]])
            doc = _golden_doc("zh-modern")
            doc["paragraphs"].append(["t", t_lit])
            res = qa.verify_single_translation(doc, src, "zh-modern", "T08n0251", "T")
            assert res["status"] == "PASS" and res["qaScore"] == 100.0 and res["hardErrors"] == [], f"Litany FP: {res}"

    def test_item12_in_paragraph_cbeta_translator_colophons_pass_100(self) -> None:
        colophon_src = "唐三藏法師玄奘奉詔譯"
        src = _make_src(paragraphs=DEFAULT_SRC_PARAGRAPHS + [["t", colophon_src]])
        for lg, col_tr in (
            ("en", "Translation: Tripiṭaka Master Xuanzang of the Tang Dynasty."),
            ("fr", "Traduction : Maître du Tripiṭaka Xuanzang de la dynastie Tang."),
            ("de", "Übersetzung: Tripiṭaka-Meister Xuanzang der Tang-Dynastie."),
            ("ru", "Перевод: Наставник Трипитаки Сюаньцзан династии Тан."),
        ):
            doc = _golden_doc(lg)
            doc["paragraphs"].append(["t", col_tr])
            res = qa.verify_single_translation(doc, src, lg, "T08n0251", "T")
            assert res["status"] == "PASS" and res["qaScore"] == 100.0, f"Colophon FP in {lg}: {res}"

        # Explicit AI preamble on colophon STILL hard-fails
        doc_bad = _golden_doc("en")
        doc_bad["paragraphs"].append(["t", "Here is the English translation: Tripiṭaka Master Xuanzang."])
        errs = qa.verify_single_translation(doc_bad, src, "en", "T08n0251", "T")["hardErrors"]
        assert any("PREAMBLE_LEAK_AT_5" in e for e in errs)

    def test_item13_repetition_loop_inline_parity_nested_repeats_and_eof_whitespace(self) -> None:
        must_catch = [
            "a" * 20,
            "ab" * 12,
            "abc" * 8,
            "abcd" * 6,
            "hello" * 6,
            "བོད་" * 6,
            ("The Buddha taught compassion. " * 3 + "Thus! ") * 4,
            ("The Buddha taught compassion. " * 2 + "Thus! ") * 4,
            ("abcde " * 3 + "END ") * 5,
            ("0123456789abcdefghijklmn " * 4).strip(),
            ("1234567 " * 5).strip(),
        ]
        for txt in must_catch:
            assert qa.detect_repetition_loop(txt) is not None, f"Failed to detect loop: {txt!r}"

    def test_item14_single_para_zh_echo_traditional_semiclassical_and_2_of_2_escalation(self) -> None:
        # 1. Single 42-char exact T2S classical echo in 5-para sutra -> HARD FAIL VERBATIM_CLASSICAL_ECHO_AT_2
        s42 = "觀自在菩薩行深般若波羅蜜多時，照見五蘊皆空，度一切苦厄。若有善男子受持讀誦，罪障消滅。"
        t42 = "观自在菩萨行深般若波罗蜜多时，照见五蕴皆空，度一切苦厄。若有善男子受持读诵，罪障消灭。"
        extra = ["t", "爾時世尊於大會中廣說般若波羅蜜多甚深法門，令一切菩薩及諸大眾皆得無上清淨智慧。"]
        src5 = _make_src(paragraphs=DEFAULT_SRC_PARAGRAPHS[:2] + [["t", s42], extra, extra, DEFAULT_SRC_PARAGRAPHS[3], DEFAULT_SRC_PARAGRAPHS[4]])
        doc5 = _golden_doc("zh-modern", include_phonetics=False)
        clean_extra = ["t", "这个时候，世尊在盛大的法会当中广泛宣说般若波罗蜜多极其深奥的法门，让所有菩萨和在场大众全都获得了无上清净的智慧。"]
        doc5["paragraphs"] = doc5["paragraphs"][:2] + [["t", t42], clean_extra, clean_extra] + doc5["paragraphs"][3:]
        res_exact = qa.verify_single_translation(doc5, src5, "zh-modern", "T08n0251", "T")
        assert res_exact["status"] == "FAIL" and "VERBATIM_CLASSICAL_ECHO_AT_2" in res_exact["hardErrors"]

        # 2. Single 90-char near-verbatim echo (1-char tweak) in multi-para sutra -> HARD FAIL
        s90 = "觀自在菩薩行深般若波羅蜜多時，照見五蘊皆空，度一切苦厄。舍利子，色不異空，空不異色，色即是空，空即是色，受想行識，亦復如是。舍利子，是諸法空相，不生不滅，不垢不淨，不增不減。"
        t90 = "观自在菩萨行深般若波罗蜜多时，照见五蕴皆空，度一切苦厄。舍利子，色不异空，空不异色，色即是空，空即是色，受想行识，亦复如是。舍利子，此诸法空相，不生不灭，不垢不净，不增不减。"
        src_n = _make_src(paragraphs=DEFAULT_SRC_PARAGRAPHS[:2] + [["t", s90], extra, extra, DEFAULT_SRC_PARAGRAPHS[3], DEFAULT_SRC_PARAGRAPHS[4]])
        doc_n = _golden_doc("zh-modern", include_phonetics=False)
        doc_n["paragraphs"] = doc_n["paragraphs"][:2] + [["t", t90], clean_extra, clean_extra] + doc_n["paragraphs"][3:]
        res_near = qa.verify_single_translation(doc_n, src_n, "zh-modern", "T08n0251", "T")
        assert res_near["status"] == "FAIL" and "VERBATIM_CLASSICAL_ECHO_AT_2" in res_near["hardErrors"]

        # 3. Traditional semi-classical markers `若復`, `當知`, `尋即` matched
        for trad_m in ("若復有人", "是故當知", "尋即成就"):
            assert qa.ZH_SEMICLASSICAL_MARKER_RE.search(trad_m) is not None

        # 4. 2/2 semi-classical paragraphs (>= 45 chars each) with >= 6 total hits escalate to HARD FAIL ZH_SEMICLASSICAL_DOMINANT
        src_2 = _make_src(paragraphs=[DEFAULT_SRC_PARAGRAPHS[0], DEFAULT_SRC_PARAGRAPHS[1], DEFAULT_SRC_PARAGRAPHS[2], extra, DEFAULT_SRC_PARAGRAPHS[4]])
        doc_2 = _golden_doc("zh-modern", include_phonetics=False)
        doc_2["paragraphs"] = [
            doc_2["paragraphs"][0],
            doc_2["paragraphs"][1],
            ["t", "尔时阿难白佛言：若有善男子和善女人恭敬受持读诵这部经典，是故当知一切罪障悉皆消灭，功德非常殊胜圆满。"],
            ["t", "复次若复有人听闻这部大乘经典，云何能够得到彻底解脱？何以故，一切大众咸皆欢喜赞叹并且寻即获得无上智慧。"],
            doc_2["paragraphs"][4],
        ]
        res_2 = qa.verify_single_translation(doc_2, src_2, "zh-modern", "T08n0251", "T")
        assert res_2["status"] == "FAIL" and any("ZH_SEMICLASSICAL_DOMINANT" in e for e in res_2["hardErrors"])

    def test_item15_special_tokens_mid_notes_bs4_title_parens_bold_passthrough_and_ja_kana(self) -> None:
        src = _make_src()

        # `<|thought>`, mid-paragraph `\nthought\n`, and `thought: ...`
        for tok_body in (
            "<|thought>Internal reasoning " + AUTHENTIC_28_LANG_FIXTURES["en"]["prose"],
            AUTHENTIC_28_LANG_FIXTURES["en"]["prose"] + "\nthought\nNow translating part 2 cleanly.",
            "thought: I will translate this now.\n" + AUTHENTIC_28_LANG_FIXTURES["en"]["prose"],
        ):
            d = _golden_doc("en")
            d["paragraphs"][2][1] = tok_body
            assert any("THINK_LEAK_AT_2" in e for e in qa.verify_single_translation(d, src, "en", "T08n0251", "T")["hardErrors"])

        # Mid-sentence `Translator's note:` in body, title, byline
        d_tn = _golden_doc("en")
        d_tn["paragraphs"][2][1] += " Translator's note: rendered from Sanskrit."
        assert any("PREAMBLE_LEAK_AT_2" in e for e in qa.verify_single_translation(d_tn, src, "en", "T08n0251", "T")["hardErrors"])
        d_tnt = _golden_doc("en")
        d_tnt["title"] = "Heart Sūtra. Translator's note: brief title."
        errs_tnt = qa.verify_single_translation(d_tnt, src, "en", "T08n0251", "T")["hardErrors"]
        assert any("PREAMBLE_LEAK_IN_TITLE" in e or "UNSOLICITED_EDITORIAL_NOTE_IN_TITLE" in e for e in errs_tnt)

        # BS 4 fix: source title/heading containing parens `（卷上）` STILL rejects editorial notes!
        src_p = _make_src(
            title="大隨求陀羅尼經（卷上）",
            paragraphs=[DEFAULT_SRC_PARAGRAPHS[0], ["h", "大隨求陀羅尼經（卷上）"], DEFAULT_SRC_PARAGRAPHS[2], DEFAULT_SRC_PARAGRAPHS[3], DEFAULT_SRC_PARAGRAPHS[4]],
        )
        for lg, bad_t in (
            ("zh-modern", "大随求陀罗尼经（卷上）（注：此为异译本）"),
            ("zh-modern", "大随求陀罗尼经（原注：唐代译本）"),
            ("en", "Heart Sūtra (Vol. 1) [Note: Translated from Taisho 251]"),
            ("en", "The Heart Sūtra — Note: translated from Taisho 251"),
            ("fr", "Sūtra du Cœur [Remarque: version académique]"),
            ("km", "ប្រជ្ញាបារមីតាហឫទ័យសូត្រ [ចំណាំ]"),
        ):
            d_ed = _golden_doc(lg)
            d_ed["title"] = bad_t
            d_ed["paragraphs"][1][1] = bad_t
            errs_ed = qa.verify_single_translation(d_ed, src_p, lg, "T08n0251", "T")["hardErrors"]
            assert "UNSOLICITED_EDITORIAL_NOTE_IN_TITLE" in errs_ed, f"Missed title note {bad_t!r}: {errs_ed}"
            assert "UNSOLICITED_EDITORIAL_NOTE_AT_1" in errs_ed, f"Missed heading note {bad_t!r}: {errs_ed}"

        # Markdown `__bold__` soft warning
        d_ub = _golden_doc("en")
        d_ub["paragraphs"][2][1] = "__Avalokiteśvara__ " + d_ub["paragraphs"][2][1]
        res_ub = qa.verify_single_translation(d_ub, src, "en", "T08n0251", "T")
        assert any("MARKDOWN_EMPHASIS_AT_2" in w for w in res_ub["warnings"])

        # Passthrough `catalog_ref` corruption hard-fails
        for lg, bad_pt, exp_err in (
            ("fr", "Here is the academic French translation: No. 251", "PREAMBLE_LEAK_AT_0"),
            ("fr", "Translator's note: catalog reference. No. 251", "PREAMBLE_LEAK_AT_0"),
            ("zh-modern", "白话译文：No. 251", "PREAMBLE_LEAK_AT_0"),
            ("fr", "No. 251 佛经漏出", "CJK_LEAK_AT_0"),
            ("fr", "<b>No. 251</b>", "HTML_TAG_LEAK_AT_0"),
            ("fr", "No. 251 " + "abcde" * 20, "REPETITION_LOOP_AT_0"),
        ):
            d_pt = _golden_doc(lg)
            d_pt["paragraphs"][0][1] = bad_pt
            errs_pt = qa.verify_single_translation(d_pt, src, lg, "T08n0251", "T")["hardErrors"]
            assert any(exp_err in e for e in errs_pt), f"Missed passthrough corruption {bad_pt!r}: {errs_pt}"

        # `ja` kana 25–29 char parity
        s26 = "若有善男子善女人受持讀誦此經，一切罪障悉皆消滅無餘。"
        src_ja = _make_src(paragraphs=DEFAULT_SRC_PARAGRAPHS + [["t", s26]])
        d_ja = _golden_doc("ja")
        d_ja["paragraphs"].append(["t", "善男子善女人受持読誦此経一切罪障消滅の"])  # len 20, only 1 kana (< 2)
        errs_ja = qa.verify_single_translation(d_ja, src_ja, "ja", "T08n0251", "T")["hardErrors"]
        assert any("JA_KANA_DEFICIT_AT_5" in e for e in errs_ja)

    def test_item16_abrahamic_23_lang_parity_doctrinal_inflections_and_ar_persian(self) -> None:
        # 23-lang Abrahamic parity terms MUST all match ABRAHAMIC_PATTERNS[lang]
        parity_terms = [
            ("en", "Jesus"), ("en", "Christ"), ("en", "anointing"),
            ("fr", "Christ"), ("de", "Jesus"), ("de", "Christus"), ("de", "taufen"),
            ("es", "Jesús"), ("es", "Cristo"), ("pt", "Jesus"), ("pt", "Cristo"),
            ("it", "Gesù"), ("it", "Cristo"), ("nl", "Jezus"), ("nl", "Christus"),
            ("pl", "Jezus"), ("pl", "Chrystus"),
            ("ru", "Иисус"), ("ru", "Христос"), ("ru", "помазание"),
            ("uk", "Ісус"), ("uk", "Христос"), ("ar", "يسوع"),
            ("ko", "예수"), ("ko", "기독교"), ("ja", "イエス"),
            ("vi", "Thiên Chúa"), ("th", "คริสต์"), ("km", "គ្រិស្ត"),
            ("si", "ක්‍රිස්තුස්"), ("ms", "Yesus"), ("ms", "Kristus"),
            ("bo", "ཡ་ཧོ་ཝ"), ("bo", "ཨ་ལཱ"),
            ("lo", "ພະເຢໂຮວາ"), ("lo", "ອັນລໍ"), ("lo", "ຄຣິດ"),
            ("hi", "ईसाई"), ("ne", "ईसा मसीह"), ("ne", "ईसाई"), ("ne", "बाइबिल"),
            ("mn", "загалмайтан"),
        ]
        for lg, term in parity_terms:
            assert any(p.search(f"Test {term} text") for p in qa.ABRAHAMIC_PATTERNS[lg]), f"Missed {lg}: {term}"

        # Ukrainian instrumental `помазанням` / `помазаннями`, English `anointing`, Russian `помазание` on `灌頂`
        s_abh = "爾時阿闍梨為諸弟子授大曼荼羅灌頂，令彼等皆得清淨智慧與無上灌頂位，速證菩提。"
        src_a = _make_src(paragraphs=DEFAULT_SRC_PARAGRAPHS[:2] + [["t", s_abh]] + DEFAULT_SRC_PARAGRAPHS[3:])
        for uk_form in ("помазанням", "помазаннями"):
            d_uk = _golden_doc("uk")
            d_uk["paragraphs"][2][1] = f"Тоді ачар'я наділив учнів великим {uk_form} мандали, щоб усі вони осягнули чисту мудрість і пробудження."
            assert any("DOCTRINAL_UK_POMAZANNYA_AT_2" in e for e in qa.verify_single_translation(d_uk, src_a, "uk", "T08n0251", "T")["hardErrors"])
        d_en_a = _golden_doc("en")
        d_en_a["paragraphs"][2][1] = "Then the ācārya bestowed the great maṇḍala anointing upon all disciples so they might swiftly realize supreme awakening."
        assert any("DOCTRINAL_EN_ANOINTING_AT_2" in e for e in qa.verify_single_translation(d_en_a, src_a, "en", "T08n0251", "T")["hardErrors"])
        d_ru_a = _golden_doc("ru")
        d_ru_a["paragraphs"][2][1] = "Тогда ачарья даровал ученикам великое помазание мандалы, чтобы все они обрели чистую мудрость и скорейшее пробуждение."
        assert any("DOCTRINAL_RU_POMAZANIE_AT_2" in e for e in qa.verify_single_translation(d_ru_a, src_a, "ru", "T08n0251", "T")["hardErrors"])

        # `samādhis` / `mahāsamādhi` on `三昧耶` and `dhāraṇī of the mother` on `母陀羅尼`
        s_sam = "爾時金剛手菩薩入於大三昧耶加持，宣說密教三昧耶戒，令諸行者皆悉受持成就無上菩提。"
        src_sam = _make_src(paragraphs=DEFAULT_SRC_PARAGRAPHS[:2] + [["t", s_sam]] + DEFAULT_SRC_PARAGRAPHS[3:])
        for bad_sam in ("mahāsamādhi", "samādhis"):
            d_s = _golden_doc("en")
            d_s["paragraphs"][2][1] = f"At that time Vajrapāṇi entered the {bad_sam} empowerment so all practitioners might attain supreme awakening."
            assert any("DOCTRINAL_SAMAYA_SAMADHI_DRIFT_AT_2" in e for e in qa.verify_single_translation(d_s, src_sam, "en", "T08n0251", "T")["hardErrors"])
        s_mat = "此大隨求母陀羅尼是一切如來之心印，若有善男子受持讀誦此母陀羅尼，一切罪障悉皆消滅。"
        src_mat = _make_src(paragraphs=DEFAULT_SRC_PARAGRAPHS[:2] + [["t", s_mat]] + DEFAULT_SRC_PARAGRAPHS[3:])
        d_m = _golden_doc("en")
        d_m["paragraphs"][2][1] = "This great dhāraṇī of the mother is the heart seal of all Tathāgatas and extinguishes every karmic obscuration."
        assert any("DOCTRINAL_MATRIKA_MISTRANSLATION_AT_2" in e for e in qa.verify_single_translation(d_m, src_mat, "en", "T08n0251", "T")["hardErrors"])

        # Persian letters `چ`/`ژ`/`گ`/`ڤ`/`پ` in Arabic trigger HARD FAIL (without duplicate soft warning)
        src = _make_src()
        for p_ch in ("چ", "ژ", "گ", "ڤ", "پ"):
            d_ar = _golden_doc("ar")
            d_ar["paragraphs"][2][1] += f" {p_ch}"
            res_ar = qa.verify_single_translation(d_ar, src, "ar", "T08n0251", "T")
            assert any("AR_PERSIAN_URDU_CHAR_AT_2" in e for e in res_ar["hardErrors"])
            assert not any("AR_PERSIAN_URDU_CHAR_AT_2" in w for w in res_ar["warnings"])

    def test_item17_confusable_languages_cross_latin_switches_and_padded_en_ru_ne(self) -> None:
        src = _make_src()

        # 1. Formal Nepali with `द्वारा`/`को`/`का` under `hi` fails BOTH whole-sutra and single-para
        d_ne_hi = _golden_doc("ne", include_phonetics=False)
        d_ne_hi["lang"] = "hi"
        d_ne_hi["paragraphs"][2][1] = "बुद्ध द्वारा उपदेश गरिएको यो सूत्र को का सबै प्राणीहरूका लागि लाभदायक हुन्छ र दुःख समाप्त हुन्छन्।"
        errs_nh = qa.verify_single_translation(d_ne_hi, src, "hi", "T08n0251", "T")["hardErrors"]
        assert any("HI_IDENTITY_MISMATCH" in e or "PARA_LANG_SWITCH_AT_2" in e for e in errs_nh)

        # 2. Russian under `mn` padded with `" Бурхан үнэн."` fails BOTH whole-sutra and single-para
        d_ru_mn = _golden_doc("ru", include_phonetics=False)
        d_ru_mn["lang"] = "mn"
        d_ru_mn["paragraphs"][2][1] += " Бурхан үнэн."
        errs_rm = qa.verify_single_translation(d_ru_mn, src, "mn", "T08n0251", "T")["hardErrors"]
        assert any("MN_CONTAINS_RUSSIAN_DOMINANCE" in e or "PARA_LANG_SWITCH_AT_2" in e for e in errs_rm)

        # 3. Single-paragraph cross-Latin switches (`fr`->`de`, `fr`->`es`, `de`->`fr`, `en`->`it`, `en`->`id`)
        for base_lg, intr_lg in (("fr", "de"), ("fr", "es"), ("de", "fr"), ("en", "it"), ("en", "id")):
            d_sw = _golden_doc(base_lg, include_phonetics=False)
            d_sw["paragraphs"][2][1] = AUTHENTIC_28_LANG_FIXTURES[intr_lg]["prose"]
            errs_sw = qa.verify_single_translation(d_sw, src, base_lg, "T08n0251", "T")["hardErrors"]
            assert any("PARA_LANG_SWITCH_AT_2" in e for e in errs_sw), f"Missed {base_lg}->{intr_lg}: {errs_sw}"

        # 4. Low-stopword English padded with French `les/dans/une/avec` under `fr` -> HARD FAIL
        d_en_fr = _golden_doc("fr", include_phonetics=False)
        d_en_fr["paragraphs"][2][1] = (
            "Now each noble practitioner must observe our pure mindfulness out here, since any virtuous disciple "
            "who cannot abandon attachment does not see its true emptiness, avec une pratique dans les mondes."
        )
        errs_ef = qa.verify_single_translation(d_en_fr, src, "fr", "T08n0251", "T")["hardErrors"]
        assert any("PARA_LANG_SWITCH_TO_EN_AT_2" in e or "ENGLISH_BLEED_IN_FR" in e for e in errs_ef)

    def test_item18_stray_latin_on_1_latin_source_and_cjk_ext_g_kangxi_radicals(self) -> None:
        # Source with 1 Latin char `(A)`: faithful `(A)` in Tibetan passes, 50-char English leak hard-fails!
        s_one_lat = "(A) " + DEFAULT_SRC_PARAGRAPHS[2][1]
        src_lat = _make_src(paragraphs=DEFAULT_SRC_PARAGRAPHS[:2] + [["t", s_one_lat]] + DEFAULT_SRC_PARAGRAPHS[3:])
        d_bo_ok = _golden_doc("bo")
        d_bo_ok["paragraphs"][2][1] = "(A) " + d_bo_ok["paragraphs"][2][1]
        res_bo_ok = qa.verify_single_translation(d_bo_ok, src_lat, "bo", "T08n0251", "T")
        assert res_bo_ok["status"] == "PASS" and res_bo_ok["qaScore"] == 100.0

        d_bo_bad = _golden_doc("bo")
        d_bo_bad["paragraphs"][2][1] += " This leaked English sentence must never slip past offline QA."
        errs_bo = qa.verify_single_translation(d_bo_bad, src_lat, "bo", "T08n0251", "T")["hardErrors"]
        assert any("STRAY_LATIN_IN_NONLATIN_AT_2" in e for e in errs_bo)

        # Kangxi Radical `\u2f08` (`⼈`) and CJK Ext-G `\U00030000` caught as CJK_LEAK in `en`
        src = _make_src()
        for bad_cjk in ("\u2f08", "\U00030000"):
            d_ext = _golden_doc("en")
            d_ext["paragraphs"][2][1] += f" {bad_cjk}"
            errs_ext = qa.verify_single_translation(d_ext, src, "en", "T08n0251", "T")["hardErrors"]
            assert any("CJK_LEAK_AT_2" in e for e in errs_ext), f"Missed {bad_cjk!r}: {errs_ext}"


# ==============================================================================
# 18. Iteration 3 Hardening, Zero-FP & Contract 2B Strict-Superset Regressions
# ==============================================================================


class TestIteration3HardeningAndZeroFalsePositives:
    def test_pass2_low_entropy_linear_time_3x_homage_gatha_zero_fp_and_pass1_divider_rewind(self) -> None:
        # 1. Low-entropy Pass 2 payloads (period 1, 2, 3) MUST run in fast linear O(N) time with 0 FP
        for label, payload in (
            ("a18_19KB", "".join("a" * 18 + chr(0x4E00 + k) for k in range(1000))),
            ("a15_80KB", "".join("a" * 15 + f"{k:05d}" for k in range(4000))),
            ("ab10_84KB", "".join("ab" * 10 + chr(0x4E00 + k) for k in range(4000))),
            ("abc6_76KB", "".join("abc" * 6 + chr(0x4E00 + k) for k in range(4000))),
        ):
            t0 = time.perf_counter()
            assert qa.detect_repetition_loop(payload) is None, f"FP on {label}"
            elapsed = time.perf_counter() - t0
            assert elapsed < 0.75, f"{label} took {elapsed:.3f}s (>= 0.75s)"

        # 2. Authentic 3x Buddhist homage gāthā followed by a distinct sentence MUST NOT false-positive
        gatha_3x = (
            "Homage to the Tathāgata!\n" * 3
            + "Homage to the Tathāgata! May all sentient beings swiftly attain supreme awakening."
        )
        assert qa.detect_repetition_loop(gatha_3x) is None
        # True 4x EOF-stripped loop STILL caught
        gatha_4x_eof = ("Homage to the Tathāgata!\n" * 4).rstrip()
        assert qa.detect_repetition_loop(gatha_4x_eof) is not None

        # 3. Pass 1 divider prefix rewind: pure space/punctuation divider before p=2..5 loop STILL caught
        for div_loop in (
            "X" + " " * 25 + " a" * 12 + "Y",
            "X" + "." * 20 + ".a" * 12 + "Y",
            "X" + "." * 20 + "...a" * 6 + "Y",
        ):
            assert qa.detect_repetition_loop(div_loop) is not None, f"Missed divider-prefixed loop: {div_loop!r}"

    def test_editorial_notes_zero_fp_on_ru_de_mn_parens_and_catch_colonless_brackets(self) -> None:
        src = _make_src()

        # Legitimate RU/DE/MN parentheticals and EN safe brackets MUST PASS 100.0
        for lg, safe_title in (
            ("ru", "Сутра сердца (Применение глубокой мудрости)"),
            ("ru", "Сутра сердца (Примерно восемьдесят тысяч)"),
            ("de", "Herz-Sūtra (Anmut der Weisheit)"),
            ("mn", "Зүрхэн судар (Тайлбарласан хувилбар)"),
            ("en", "Heart Sūtra [Nothing]"),
            ("en", "Heart Sūtra [Notable edition]"),
        ):
            d = _golden_doc(lg)
            d["title"] = safe_title
            res = qa.verify_single_translation(d, src, lg, "T08n0251", "T")
            assert res["status"] == "PASS" and res["qaScore"] == 100.0, f"Editorial FP on {lg} {safe_title!r}: {res}"

        # Colonless bracketed editorial notes (Contract 2B inline parity) MUST HARD FAIL
        for lg, bad_title in (
            ("en", "Heart Sutra [NB]"),
            ("en", "Heart Sutra [Translator's Note]"),
            ("en", "Heart Sutra [Note omitted]"),
            ("en", "Heart Sutra [NB see vol 1]"),
            ("zh-modern", "般若波罗蜜多心经 [注]"),
            ("zh-modern", "般若波罗蜜多心经 [註]"),
            ("zh-modern", "般若波罗蜜多心经 [注 略称]"),
            ("fr", "Sutra du Coeur [Remarque importante]"),
            ("es", "Sutra del Corazon [Nota del traductor]"),
            ("id", "Sutra Hati [Catatan penerjemah]"),
            ("pl", "Sutra Serca [Uwaga tłumacza]"),
            ("tr", "Kalp Sutrasi [Not eklenmiştir]"),
            ("de", "Herz-Sūtra [Anm.]"),
            ("ru", "Сутра сердца [Прим.]"),
            ("mn", "Зүрхэн судар [Тайлбар]"),
        ):
            d = _golden_doc(lg)
            d["title"] = bad_title
            res = qa.verify_single_translation(d, src, lg, "T08n0251", "T")
            assert res["status"] == "FAIL" and "UNSOLICITED_EDITORIAL_NOTE_IN_TITLE" in res["hardErrors"], (
                f"Missed bracketed editorial note {lg} {bad_title!r}: {res}"
            )

    def test_italian_chiese_verb_and_korean_alla_buddhist_zero_fp(self) -> None:
        src = _make_src()

        # Italian narrative verb `chiese` ("asked") 3x in dialogue -> PASS 100.0
        d_it = _golden_doc("it")
        d_it["paragraphs"][2][1] = (
            "Allora il venerabile Ānanda si alzò dal suo seggio, congiunse le palme con rispetto e chiese "
            "all'Onorato dal Mondo: «Come praticano i bodhisattva questa profonda saggezza?» Poi Śāriputra "
            "chiese al Buddha e Mañjuśrī chiese al Tathāgata il significato ultimo del Dharma."
        )
        res_it = qa.verify_single_translation(d_it, src, "it", "T08n0251", "T")
        assert res_it["status"] == "PASS" and res_it["qaScore"] == 100.0, f"IT chiese FP: {res_it}"

        # Plural noun `molte chiese` / singular `chiesa` STILL flagged
        d_it_bad = _golden_doc("it")
        d_it_bad["paragraphs"][2][1] += " Costruirono molte chiese e una chiesa."
        res_it_bad = qa.verify_single_translation(d_it_bad, src, "it", "T08n0251", "T")
        assert any("ABRAHAMIC_TERM_AT_2" in w for w in res_it_bad["warnings"])

        # Korean `마땅히 알라` (當知) and `알라야식` (Ālayavijñāna) -> PASS 100.0
        d_ko = _golden_doc("ko")
        d_ko["paragraphs"][2][1] = (
            "아난아, 너는 마땅히 알라. 이 선남자와 선여인이 얻는 공덕은 불가사의하며, "
            "수행자는 알라야식의 무상하고 공한 성품을 깊이 관조하여 모든 번뇌를 소멸하느니라."
        )
        res_ko = qa.verify_single_translation(d_ko, src, "ko", "T08n0251", "T")
        assert res_ko["status"] == "PASS" and res_ko["qaScore"] == 100.0, f"KO 알라 FP: {res_ko}"

        # True Korean Allah deity forms (incl. inflected particles on 신/님/에게서/로부터/께서는) STILL HARD FAIL
        for bad_ko in (
            "알라신",
            "알라신께 기도하라",
            "알라신이",
            "알라신을",
            "알라신께서",
            "알라님께",
            "알라에게서",
            "알라로부터",
            "알라께서는",
            "알라께서",
            "알라의 은총",
            "알라를 경배",
        ):
            d_ko_bad = _golden_doc("ko")
            d_ko_bad["paragraphs"][2][1] += f" {bad_ko}"
            res_ko_bad = qa.verify_single_translation(d_ko_bad, src, "ko", "T08n0251", "T")
            assert any("ABRAHAMIC_SEVERE_AT_2" in e for e in res_ko_bad["hardErrors"]), f"Missed KO {bad_ko!r}"

    def test_latin_homograph_zero_fp_and_whole_sutra_short_para_cross_latin_swaps(self) -> None:
        src = _make_src()

        # Authentic IT & NL prose dense with former cross-lingual homographs MUST PASS 100.0
        for lg, para_txt in (
            (
                "it",
                "Il Buddha disse ad Ānanda: «Quando un devoto mantiene sempre la sua mente pura, la sua parola "
                "pura, la sua condotta pura e la sua fede salda, ottiene grande beneficio dal Dharma del Tathāgata.»",
            ),
            (
                "it",
                "Il discepolo del Buddha tiene una mente pura, una condotta retta, una fede sincera, del merito "
                "infinito e pratica il Dharma del Tathāgata sino al risveglio supremo.",
            ),
            (
                "nl",
                "Wie in den beginne de leer der Boeddha's en der bodhisattva's hoorde, en wie de geloften der "
                "tathāgata's onderhield, diens daden werden gezuiverd en diens geest en hart werden verlicht.",
            ),
        ):
            d = _golden_doc(lg)
            d["paragraphs"][2][1] = para_txt
            res = qa.verify_single_translation(d, src, lg, "T08n0251", "T")
            assert res["status"] == "PASS" and res["qaScore"] == 100.0, f"Latin homograph FP ({lg}): {res}"

        # Whole-sutra <80c-per-para cross-Latin swaps (`es`/`pt`/`it` labeled as `fr` or `vi`) MUST HARD FAIL
        src_short4 = _make_src(
            paragraphs=[
                ["t", "如是我聞，一時佛住王舍城耆闍崛山中，與大比丘眾俱。"],
                ["t", "觀自在菩薩行深般若波羅蜜多時，照見五蘊皆空度苦厄。"],
                ["t", "色不異空空不異色，色即是空空即是色，受想行識亦如是。"],
                ["t", "是故空中無色無受想行識，無眼耳鼻舌身意，無苦集滅道。"],
            ]
        )
        short_sets = {
            "fr": [
                "Ainsi ai-je entendu lorsque le Bienheureux séjournait avec tous.",
                "Le noble bodhisattva voit que cette sagesse libère tous les êtres.",
                "Avec cette compréhension profonde, ils surmontent toutes les peines.",
                "C'est pourquoi nous devons toujours suivre cet enseignement pur.",
            ],
            "vi": [
                "Tôi nghe như vậy khi Đức Thế Tôn ở cùng tất cả chúng sinh hiền.",
                "Khi người thực hành trí tuệ này thì mọi khổ đau đều được diệt trừ.",
                "Bởi vì các pháp trong thế gian này không có tự tính cố định nào.",
                "Do vậy những ai tu tập với tâm thanh tịnh đều đạt đến giải thoát.",
            ],
            "es": [
                "Así he oído cuando el Bienaventurado enseñaba a todos los monjes.",
                "Quien practica esta sabiduría también supera todos los sufrimientos.",
                "Entonces aquellos seres comprenden siempre esta verdad muy clara.",
                "Por eso todos ellos pueden alcanzar después la liberación suprema.",
            ],
            "pt": [
                "Assim ouvi quando o Bem-Aventurado ensinava aos nobres monges.",
                "Quem pratica esta sabedoria também supera todos os sofrimentos.",
                "Então aqueles seres não temem, pois alcançam muita paz através disto.",
                "Porém todos eles podem obter depois a libertação suprema e plena.",
            ],
            "it": [
                "Così ho udito mentre il Beato insegnava a tutti gli esseri nobili.",
                "Coloro che praticano questa saggezza ottengono ogni beneficio puro.",
                "Allora questi esseri saranno liberati senza alcuna paura nella mente.",
                "Quindi anche coloro che ascoltano questo Dharma raggiungono la pace.",
            ],
        }
        for clean_lg in ("fr", "vi", "es", "pt", "it"):
            assert all(len(p) < 80 for p in short_sets[clean_lg])
            d_ok = _golden_doc(clean_lg, include_phonetics=False)
            d_ok["paragraphs"] = [["t", p] for p in short_sets[clean_lg]]
            res_ok = qa.verify_single_translation(d_ok, src_short4, clean_lg, "T08n0251", "T")
            assert res_ok["status"] == "PASS" and res_ok["qaScore"] == 100.0, f"Self FP {clean_lg}: {res_ok}"

        for target_lg in ("fr", "vi"):
            for intr_lg in ("es", "pt", "it"):
                d_sw = _golden_doc(target_lg, include_phonetics=False)
                d_sw["paragraphs"] = [["t", p] for p in short_sets[intr_lg]]
                res_sw = qa.verify_single_translation(d_sw, src_short4, target_lg, "T08n0251", "T")
                assert res_sw["status"] == "FAIL" and res_sw["hardErrors"], (
                    f"Missed <80c swap {intr_lg} labeled as {target_lg}: {res_sw}"
                )

    def test_zh_modern_zunzhe_homage_litanies_and_30_44c_semiclassical_parity(self) -> None:
        # Authentic `尊者` & `施无畏者` homage litanies MUST PASS 100.0 (no self-contradictory `者` rejection)
        for lit_s, lit_t in (
            (
                "南無大迦葉尊者、南無阿難尊者、南無舍利弗尊者、南無目犍連尊者、南無須菩提尊者、南無羅睺羅尊者、南無富樓那尊者、南無優波離尊者。",
                "南无大迦叶尊者、南无阿难尊者、南无舍利弗尊者、南无目犍连尊者、南无须菩提尊者、南无罗睺罗尊者、南无富楼那尊者、南无优波离尊者。",
            ),
            (
                "南無釋迦牟尼佛、南無施無畏者觀世音菩薩、南無大智文殊師利菩薩、南無大行普賢菩薩、南無大願地藏王菩薩、南無大勢至菩薩。",
                "南无释迦牟尼佛、南无施无畏者观世音菩萨、南无大智文殊师利菩萨、南无大行普贤菩萨、南无大愿地藏王菩萨、南无大势至菩萨。",
            ),
        ):
            src_l = _make_src(paragraphs=DEFAULT_SRC_PARAGRAPHS + [["t", lit_s]])
            d_l = _golden_doc("zh-modern")
            d_l["paragraphs"].append(["t", lit_t])
            res_l = qa.verify_single_translation(d_l, src_l, "zh-modern", "T08n0251", "T")
            assert res_l["status"] == "PASS" and res_l["qaScore"] == 100.0, f"尊者 litany FP: {res_l}"

        # 30-44c source paragraph with >=3 semi-classical markers MUST warn (Contract 2B inline parity)
        s35 = "爾時阿難白佛言，云何若復受持此經，悉皆解脫一切痛苦煩惱障礙？"
        t37 = "尔时阿难白佛言，云何若复有人受持这部佛经，就能悉皆得到圆满的解脱与安乐呢？"
        src_35 = _make_src(paragraphs=DEFAULT_SRC_PARAGRAPHS + [["t", s35]])
        d_35 = _golden_doc("zh-modern")
        d_35["paragraphs"].append(["t", t37])
        res_35 = qa.verify_single_translation(d_35, src_35, "zh-modern", "T08n0251", "T")
        assert any("ZH_SEMICLASSICAL_AT_5" in w for w in res_35["warnings"]) and res_35["qaScore"] < 100.0

    def test_ru_uk_ne_abrahamic_and_doctrinal_inflection_parity(self) -> None:
        src = _make_src()
        for lg, phrase, kind in (
            ("ru", "В этом учении говорится о крещении учеников.", "warn"),
            ("ru", "Он отвернулся от борьбы с Сатаной и постиг пустоту.", "hard"),
            ("ru", "Он отверг сатанинский путь и последовал учению Будды.", "hard"),
            ("ru", "О евангелии здесь речи не идёт.", "warn"),
            ("uk", "Він переміг спокуси із Сатаною та осягнув пробудження.", "hard"),
            ("uk", "Він відкинув сатанинський шлях і пішов за Дгармою.", "hard"),
            ("uk", "З чистою душою він слухав вчення Будди.", "warn"),
            ("ne", "परमेश्वरले सबै प्राणीलाई धर्मको उपदेश दिनुभयो।", "warn"),
            ("ne", "अल्लाहको नाममा यो सूत्र पढिँदैन।", "hard"),
            ("ne", "ईसाईहरूको परम्परा यहाँ उल्लेख छैन।", "warn"),
        ):
            d = _golden_doc(lg)
            d["paragraphs"][2][1] = d["paragraphs"][2][1] + " " + phrase
            res = qa.verify_single_translation(d, src, lg, "T08n0251", "T")
            if kind == "hard":
                assert res["status"] == "FAIL" and res["hardErrors"], f"Missed hard {lg} {phrase!r}: {res}"
            else:
                assert res["qaScore"] < 100.0 and res["warnings"], f"Missed warn {lg} {phrase!r}: {res}"

        # Russian instrumental `помазанием` on `灌頂` -> HARD FAIL
        s_abh = "爾時阿闍梨為諸弟子授大曼荼羅灌頂，令彼等皆得清淨智慧與無上灌頂位，速證菩提。"
        src_a = _make_src(paragraphs=DEFAULT_SRC_PARAGRAPHS[:2] + [["t", s_abh]] + DEFAULT_SRC_PARAGRAPHS[3:])
        d_ru = _golden_doc("ru")
        d_ru["paragraphs"][2][1] = "Тогда ачарья наделил всех учеников великим помазанием мандалы, чтобы они обрели чистую мудрость и пробуждение."
        assert any(
            "DOCTRINAL_RU_POMAZANIE_AT_2" in e
            for e in qa.verify_single_translation(d_ru, src_a, "ru", "T08n0251", "T")["hardErrors"]
        )

    def test_catalog_ref_and_dharani_phonetics_micro_bypasses_closed(self) -> None:
        src = _make_src()

        # 7 catalog_ref passthrough corruption bypasses -> ALL HARD FAIL
        for lg, bad_pt in (
            ("en", "No. 251 &nbsp; &amp; &lt;tag&gt;"),
            ("en", "```No. 251```"),
            ("en", "[No. 251](https://evil.example/x)"),
            ("en", "No. 251\\nleaked line"),
            ("en", "No. 251 देवनागरी गड़बड़"),
            ("zh-modern", "No. 251 [口*鄰]"),
            (
                "en",
                "No. 251 Jesus Christ is the Lord God and here is a huge hallucinated commentary that does not exist in the catalog reference.",
            ),
        ):
            d = _golden_doc(lg)
            d["paragraphs"][0][1] = bad_pt
            res = qa.verify_single_translation(d, src, lg, "T08n0251", "T")
            assert res["status"] == "FAIL" and res["hardErrors"], f"Missed catalog_ref {bad_pt!r}: {res}"

        # 7 dharaniPhonetics micro-bypasses (non-letter IPA, HTML tags, nested `[pāḍaṭa [paaragate]]`) -> ALL HARD FAIL
        for fld, val in (
            ("ipa", "---"),
            ("ipa", "123456"),
            ("ipa", "<i>ɡɐteː</i> ɡɐteː"),
            ("sanskritIast", "<b>gate</b> gate pāragate pārasaṃgate bodhi svāhā"),
            ("localScript", "<b>gate</b> gate [gah-tay gah-tay]"),
            ("localLabel", "<b>Sanskrit IAST</b>"),
            ("localScript", "gate [pāḍaṭa [paaragate]]"),
        ):
            d = _golden_doc("en")
            d["dharaniPhonetics"]["4"][fld] = val
            res = qa.verify_single_translation(d, src, "en", "T08n0251", "T")
            assert res["status"] == "FAIL" and res["hardErrors"], f"Missed phonetics {fld}={val!r}: {res}"

    def test_seam_219c_distant_name_does_not_suppress_and_176c_sentence_dup_caught(self) -> None:
        uniq = [chr(0x4E00 + k) for k in range(2000)]
        src_1600 = "".join("".join(uniq[k * 39 : (k + 1) * 39]) + "。" for k in range(40))
        # Repeat `觀世音菩薩` 219 chars BEFORE seam_end (~679): MUST NOT suppress genuine 70-char seam duplication
        src_c1 = src_1600[:460] + "觀世音菩薩摩訶薩宣說妙法，觀世音菩薩復白世尊。" + src_1600[460 + 23 :]
        spans_c1 = qa.split_long_paragraph_spans(src_c1)
        left_en = " ".join(f"Section-{k:02d} expounds clear contemplative method-{k + 50}." for k in range(20))
        right_en = " ".join(f"Closing-{k:02d} reveals spotless liberation path-{k + 90}." for k in range(25))
        dup_70 = "The Blessed One spoke to the assembly with boundless great compassion."
        hit_c1, hard_c1 = qa.detect_seam_duplication(src_c1, f"{left_en} {dup_70} {dup_70} {right_en}", "en", spans_c1)
        assert hit_c1 is not None and hard_c1 is True

        # 176-char duplicated English sentence (136..240 range) MUST be caught as HARD seam duplication
        dup_176 = (
            "Mahāsthāmaprāpta illuminates the three lower realms with radiant wisdom light, freeing all sentient "
            "beings from suffering and guiding mindful practitioners into the Pure Land."
        )
        hit_176, hard_176 = qa.detect_seam_duplication(
            src_1600,
            f"{left_en} {dup_176} {dup_176} {right_en}",
            "en",
            qa.split_long_paragraph_spans(src_1600),
        )
        assert hit_176 is not None and hard_176 is True

    def test_unbalanced_nested_german_quote_bo_1_latin_and_cli_min_score_bounds(self) -> None:
        src = _make_src()

        # Unbalanced nested German quotes (3 `„` vs 2 `“`) -> HARD FAIL ABRUPT_TRUNCATION
        d_de = _golden_doc("de")
        d_de["paragraphs"][2][1] = (
            "Der Erhabene sprach: „Alle Dinge sind vergänglich.“ Dann sprach er: „Höre das Wort „Leerheit.“"
        )
        res_de = qa.verify_single_translation(d_de, src, "de", "T08n0251", "T")
        assert any("ABRUPT_TRUNCATION_AT_2" in e for e in res_de["hardErrors"])

        # 1-Latin source `(A)` with 8 stray Latin letters `(A) English` in `bo` -> HARD FAIL
        s_one_lat = "(A) " + DEFAULT_SRC_PARAGRAPHS[2][1]
        src_1lat = _make_src(paragraphs=DEFAULT_SRC_PARAGRAPHS[:2] + [["t", s_one_lat]] + DEFAULT_SRC_PARAGRAPHS[3:])
        d_bo = _golden_doc("bo")
        d_bo["paragraphs"][2][1] = "(A) English " + d_bo["paragraphs"][2][1]
        res_bo = qa.verify_single_translation(d_bo, src_1lat, "bo", "T08n0251", "T")
        assert any("STRAY_LATIN_IN_NONLATIN_AT_2" in e for e in res_bo["hardErrors"])

        # CLI `--min-score` rejects out-of-range and non-finite values cleanly
        for bad_ms in ("-5", "105", "nan", "inf"):
            with pytest.raises(SystemExit) as exc_info:
                qa.parse_args(["--translations-dir", ".", "--min-score", bad_ms])
            assert exc_info.value.code == 2


class TestAuditPhase2ARegressions:
    def test_sanskrit_grammar_drift_hard_fails_hi_and_ne(self) -> None:
        src = _make_src()
        skt_para = (
            "यतः न किमपि ग्राह्यम् अस्ति, अतः बोधिसत्त्वः प्रज्ञापारमितायाः आश्रयेण मनसि न किमपि आवरणं धारयति; "
            "यतः आवरणं नास्ति, अतः भयं न विद्यते, त्रिलोककालानां बुद्धाः अनुत्तरां संबोधिं प्राप्तवन्तः।"
        )
        for lg in ("hi", "ne"):
            doc = _golden_doc(lg)
            doc["paragraphs"][2][1] = skt_para
            res = qa.verify_single_translation(doc, src, lg, "T08n0251", "T")
            assert res["status"] == "FAIL", f"{lg} Sanskrit drift should FAIL: {res}"
            assert any(
                "PARA_LANG_SWITCH_AT_2" in e or f"{lg.upper()}_SANSKRIT_DRIFT" in e
                for e in res["hardErrors"]
            ), res["hardErrors"]
            # Clean golden doc must still pass 100%
            res_ok = qa.verify_single_translation(_golden_doc(lg), src, lg, "T08n0251", "T")
            assert res_ok["status"] == "PASS" and res_ok["hardErrors"] == [], res_ok

    def test_dutch_singular_abrahamic_regex_catches_ziel_engel_kerk(self) -> None:
        src = _make_src()
        for word in ("ziel", "engel", "kerk", "zielen", "engelen", "kerken"):
            doc = _golden_doc("nl")
            doc["paragraphs"][2][1] += f" De zuivere {word} bereikt verlichting."
            res = qa.verify_single_translation(doc, src, "nl", "T08n0251", "T")
            assert any("ABRAHAMIC_TERM_AT_2" in w for w in res["warnings"]), (word, res)

    def test_canonical_buddhist_numeral_parity_guard(self) -> None:
        # 42 reversed to 24 in de/nl, 40 in my, 84 in si
        src42 = _make_src(title="四十二章經")
        for lg, bad_title in (
            ("de", "Sūtra der vierundzwanzig Kapitel"),
            ("nl", "De Soetra in vierentwintig hoofdstukken"),
            ("my", "အပိုဒ်လေးဆယ်ပါသော သုတ်တော်"),
            ("si", "සතරස්සීති අංගික සූත්‍රය"),
            ("ne", "चत्वारिंशत्यधिक-अध्याय-सूत्र"),
        ):
            d = _golden_doc(lg)
            d["title"] = bad_title
            res = qa.verify_single_translation(d, src42, lg, "T08n0251", "T")
            assert any("NUMERAL_PARITY_ERROR_IN_TITLE" in e for e in res["hardErrors"]), (lg, res)

        # 108 -> 180 in it/nl/ar; 1080 -> 1800 in es; 1250 -> 1271/100250 in ne/si
        src108 = _make_src(
            paragraphs=DEFAULT_SRC_PARAGRAPHS[:2]
            + [["t", "以是真言加持土沙一百八遍，復於病者前每日高聲誦此真言一千八十遍，與大比丘眾千二百五十人俱。"]]
            + DEFAULT_SRC_PARAGRAPHS[3:]
        )
        for lg, bad_snippet in (
            ("it", " consacrare la sabbia centottanta volte."),
            ("nl", " men dient dit honderdtachtigmaal te reciteren."),
            ("es", " recitar este mantra mil ochocientas veces diariamente."),
            ("ar", " بمعدل مائة وثمانين مرة يومياً."),
            ("ne", " बारहसय एकसप्तति भिक्षुहरूसँग।"),
            ("si", " එක්ලක්ෂ දෙසිය පනහක් භික්ෂූන් සමඟ."),
        ):
            d = _golden_doc(lg)
            d["paragraphs"][2][1] += bad_snippet
            res = qa.verify_single_translation(d, src108, lg, "T08n0251", "T")
            assert any("NUMERAL_PARITY_ERROR_AT_2" in e for e in res["hardErrors"]), (lg, res)

    def test_brahmic_invalid_combining_sequences_and_nfd_sinhala_positive_control(self) -> None:
        src = _make_src()
        # Visual-order Sinhala `ඇසූෙමි` -> HARD FAIL, while valid decomposed `විඳින්නොක්` -> PASS!
        d_si_bad = _golden_doc("si")
        d_si_bad["paragraphs"][2][1] = "එසේ ඇසූෙමි: " + d_si_bad["paragraphs"][2][1]
        assert any(
            "INVALID_BRAHMIC_SEQ_AT_2" in e
            for e in qa.verify_single_translation(d_si_bad, src, "si", "T08n0251", "T")["hardErrors"]
        )
        d_si_ok = _golden_doc("si")
        d_si_ok["paragraphs"][2][1] = "විඳින්නොක් " + d_si_ok["paragraphs"][2][1]
        assert not any(
            "INVALID_BRAHMIC_SEQ" in e
            for e in qa.verify_single_translation(d_si_ok, src, "si", "T08n0251", "T")["hardErrors"]
        )
        # Valid Khmer Unicode §16.4 COENG + independent vowel `មាត្ឫកា` (U+17D2+U+17AB) -> PASS!
        d_km_ok = _golden_doc("km")
        d_km_ok["paragraphs"][2][1] = "មាត្ឫកា " + d_km_ok["paragraphs"][2][1]
        assert not any(
            "INVALID_BRAHMIC_SEQ" in e
            for e in qa.verify_single_translation(d_km_ok, src, "km", "T08n0251", "T")["hardErrors"]
        )
        # Khmer dangling coeng before dependent vowels (U+17BC `ស្ូត្រ`, U+17BB `មន្ុ`), Devanagari double matra, Burmese dangling virama, Tibetan orphan subjoined
        for lg, bad_frag in (
            ("km", " ប្រសិនបើស្ូត្រធារណី"),
            ("km", " មន្ុស្សទាំងឡាយ"),
            ("hi", " मृत्युानन्तरं यह सूत्र धारण करता है।"),
            ("ne", " परीिक्रमा गर्नुभयो।"),
            ("my", " ဓမ္\u1039 ဗုဒ္ဓ"),
            ("bo", " བོད \u0fb7"),
        ):
            d = _golden_doc(lg)
            d["paragraphs"][2][1] += bad_frag
            res = qa.verify_single_translation(d, src, lg, "T08n0251", "T")
            assert any("INVALID_BRAHMIC_SEQ_AT_2" in e for e in res["hardErrors"]), (lg, res)

    def test_meta_duplicate_tokens_burmese_meta_leak_and_short_zh_trad_and_double_quotes(self) -> None:
        src = _make_src()
        # Stuttered title/byline & Burmese prompt meta-leak
        d_si = _golden_doc("si")
        d_si["byline"] = "තං රාජ්‍ය යුගයේදී දේවපාල දේවපාල විසින් පරිවර්තනය"
        assert any("META_DUPLICATE_TOKEN_IN_BYLINE" in e for e in qa.verify_single_translation(d_si, src, "si", "T08n0251", "T")["hardErrors"])

        d_my = _golden_doc("my")
        d_my["byline"] = "ထန်မင်းဆက် ဓမ္မသေန ဘာသာပြန်ဆိုသည့် ကျမ်းခေါင်းစဉ်"
        assert any("PROMPT_META_LEAK_IN_BYLINE" in e for e in qa.verify_single_translation(d_my, src, "my", "T08n0251", "T")["hardErrors"])

        d_my2 = _golden_doc("my")
        d_my2["title"] = "အမောဃပါသအမောဃပါသဝေရောစန"
        assert any("META_DUPLICATE_TOKEN_IN_TITLE" in e for e in qa.verify_single_translation(d_my2, src, "my", "T08n0251", "T")["hardErrors"])

        # All 18 languageCatalog.ts CBETA overrides are in TRADITIONAL_ONLY_CHARS
        cbeta_18 = set("婬勅勑瑠菓竝挍陁懴襍癈粧燄敍尠嬾皷詶")
        assert cbeta_18.issubset(qa.TRADITIONAL_ONLY_CHARS)

        # Short zh-modern heading & short para (<25 chars) with Traditional chars now HARD FAIL
        d_zh = _golden_doc("zh-modern")
        d_zh["paragraphs"][1][1] = "御製佛頂尊勝總持經呪序"
        res_h = qa.verify_single_translation(d_zh, src, "zh-modern", "T08n0251", "T")
        assert any("EXCESSIVE_TRADITIONAL_RESIDUE_AT_1" in e for e in res_h["hardErrors"]), res_h

        # Straight ASCII double quotes wrapping Chinese warn in zh-modern
        d_zh_q = _golden_doc("zh-modern")
        d_zh_q["paragraphs"][2][1] = '佛陀告诉舍利子："五蕴本质上都是空性，所有痛苦与灾厄都会彻底消除。"'
        res_q = qa.verify_single_translation(d_zh_q, src, "zh-modern", "T08n0251", "T")
        assert any("ZH_STRAIGHT_DOUBLE_QUOTE_AT_2" in w for w in res_q["warnings"]), res_q

        # 4-char CJK source refrain (`佛天之地`) suppresses soft seam-duplication FP
        assert qa._source_has_local_repeat("妄念升天入佛天之地。夫佛天之地未嘗渺茫。", 10, window=50, seed_len=4, max_gap=80) is True



