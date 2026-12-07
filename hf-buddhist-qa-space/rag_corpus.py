#!/usr/bin/env python3
"""
hf-buddhist-qa-space/rag_corpus.py

Server-Side Buddhist Canon & 12-Database Hybrid RAG Engine for Sarva-Dhāraṇī-Kośa.
Connects the Dharmamitra `buddhist-nlp/mitra-qwen35-it` model directly to the
website's cloud corpus on Hugging Face Hub (`bhrum108/sarva-dharani-kosa-tts`):
  1. Curated + GRETIL + Global 12-Database entries (`DB1`–`DB12`, 2,482+ works)
  2. Taishō Esoteric Canon index (`T18`–`T21`, 614 scriptures)
  3. Full CBETA 27-Collection Canon (`canon/catalog.json.gz` + on-demand `cbeta/{col}/{id}.json.gz`)
  4. Optional cross-lingual semantic reranking via `buddhist-nlp/mitra-qwen35-2b-embedder`
"""
from __future__ import annotations

import gzip
import json
import math
import os
import re
import tempfile
import threading
import time
import unicodedata
import urllib.request
from pathlib import Path
from typing import Any

CORPUS_REPO_BASE = os.environ.get(
    "SARVA_CORPUS_CDN_BASE",
    "https://huggingface.co/bhrum108/sarva-dharani-kosa-tts/resolve/main",
).rstrip("/")

CACHE_DIR = Path(os.environ.get("SARVA_QA_CACHE_DIR", "/tmp/sarva-qa-corpus"))
CACHE_DIR.mkdir(parents=True, exist_ok=True)

MANIFEST_CACHE_TTL_SEC = 1800.0
EMPTY_LOAD_RETRY_COOLDOWN_SEC = 30.0

# High-frequency Simplified -> Traditional Buddhist terminology map for CJK normalization
SIMP_TO_TRAD_PAIRS: list[tuple[str, str]] = [
    ("金刚", "金剛"),
    ("般若", "般若"),
    ("波罗蜜", "波羅蜜"),
    ("阿弥陀", "阿彌陀"),
    ("观世音", "觀世音"),
    ("观自在", "觀自在"),
    ("药师", "藥師"),
    ("琉璃", "琉璃"),
    ("莲华", "蓮華"),
    ("法华", "法華"),
    ("楞严", "楞嚴"),
    ("大悲", "大悲"),
    ("尊胜", "尊勝"),
    ("陀罗尼", "陀羅尼"),
    ("真言", "真言"),
    ("菩萨", "菩薩"),
    ("如来", "如來"),
    ("应无所住", "應無所住"),
    ("发阿耨多罗三藐三菩提心", "發阿耨多羅三藐三菩提心"),
    ("鸠摩罗什", "鳩摩羅什"),
    ("玄奘", "玄奘"),
    ("不空", "不空"),
    ("华严", "華嚴"),
    ("涅槃", "涅槃"),
    ("维摩诘", "維摩詰"),
    ("地藏", "地藏"),
    ("普贤", "普賢"),
    ("文殊师利", "文殊師利"),
    ("随求", "隨求"),
    ("孔雀明王", "孔雀明王"),
    ("宝箧印", "寶篋印"),
    ("准提", "準提"),
    ("悉昙", "悉曇"),
    ("声明", "聲明"),
    ("唯识", "唯識"),
    ("圆觉", "圓覺"),
    ("弥勒", "彌勒"),
    ("宝积", "寶積"),
    ("杂阿含", "雜阿含"),
    ("瑜伽师地", "瑜伽師地"),
    ("坛经", "壇經"),
    ("如意轮", "如意輪"),
    ("不动明王", "不動明王"),
    ("秽迹", "穢跡"),
    ("忏悔", "懺悔"),
    ("无量寿", "無量壽"),
    ("广博", "廣博"),
    ("护国", "護國"),
    ("佛顶", "佛頂"),
    ("净土", "淨土"),
    ("禅宗", "禪宗"),
    ("大白伞盖", "大白傘蓋"),
    ("大日经", "大日經"),
    ("苏悉地", "蘇悉地"),
    ("僧伽吒", "僧伽吒"),
    ("炽盛光", "熾盛光"),
    ("十一面", "十一面"),
    ("千手千眼", "千手千眼"),
    ("不空罥索", "不空羂索"),
    ("马头观音", "馬頭觀音"),
    ("胜鬘", "勝鬘"),
    ("解深密", "解深密"),
    ("入楞伽", "入楞伽"),
    ("梵网", "梵網"),
    ("药草喻", "藥草喻"),
]

# Comprehensive Buddhist & general Simplified -> Traditional single-character folding map
_SIMP_TO_TRAD_CHAR_MAP = str.maketrans(
    {
        "万": "萬", "与": "與", "业": "業", "东": "東", "丝": "絲", "两": "兩", "严": "嚴", "丧": "喪",
        "个": "個", "丰": "豐", "临": "臨", "为": "為", "丽": "麗", "举": "舉", "义": "義", "乐": "樂",
        "习": "習", "乡": "鄉", "书": "書", "买": "買", "乱": "亂", "争": "爭", "于": "於", "亚": "亞",
        "产": "產", "亲": "親", "亿": "億", "仅": "僅", "从": "從", "仑": "侖", "仪": "儀", "们": "們",
        "价": "價", "众": "眾", "优": "優", "会": "會", "伞": "傘", "伟": "偉", "传": "傳", "伤": "傷",
        "伦": "倫", "伪": "偽", "体": "體", "余": "餘", "佛": "佛", "佣": "傭", "侠": "俠", "侣": "侶",
        "侧": "側", "侨": "僑", "俭": "儉", "债": "債", "倾": "傾", "偿": "償", "储": "儲", "儿": "兒",
        "兑": "兌", "党": "黨", "兰": "蘭", "关": "關", "兴": "興", "兹": "茲", "养": "養", "兽": "獸",
        "内": "內", "冈": "岡", "册": "冊", "写": "寫", "军": "軍", "农": "農", "决": "決", "净": "淨",
        "准": "準", "凉": "涼", "减": "減", "凤": "鳳", "凭": "憑", "凯": "凱", "击": "擊", "凿": "鑿",
        "划": "劃", "刘": "劉", "则": "則", "刚": "剛", "创": "創", "删": "刪", "别": "別", "制": "製",
        "剂": "劑", "剑": "劍", "劝": "勸", "办": "辦", "务": "務", "动": "動", "励": "勵", "劳": "勞",
        "势": "勢", "勋": "勳", "区": "區", "医": "醫", "华": "華", "协": "協", "单": "單", "卖": "賣",
        "卫": "衛", "却": "卻", "厂": "廠", "历": "歷", "压": "壓", "厌": "厭", "厕": "廁", "厦": "廈",
        "厨": "廚", "双": "雙", "发": "發", "变": "變", "叙": "敘", "叠": "疊", "台": "臺", "叶": "葉",
        "号": "號", "叹": "歎", "听": "聽", "启": "啟", "吴": "吳", "员": "員", "咏": "詠", "响": "響",
        "唤": "喚", "嘱": "囑", "国": "國", "图": "圖", "圆": "圓", "圣": "聖", "场": "場", "坏": "壞",
        "块": "塊", "坚": "堅", "坛": "壇", "坝": "壩", "坟": "墳", "坠": "墜", "垒": "壘", "报": "報",
        "执": "執", "复": "復", "梦": "夢", "头": "頭", "夺": "奪", "奋": "奮", "奖": "獎", "奥": "奧",
        "妇": "婦", "孙": "孫", "学": "學", "宁": "寧", "宝": "寶", "实": "實", "审": "審", "宪": "憲",
        "宫": "宮", "宽": "寬", "对": "對", "寻": "尋", "导": "導", "寿": "壽", "将": "將", "尔": "爾",
        "尘": "塵", "尽": "盡", "层": "層", "届": "屆", "属": "屬", "屡": "屢", "岁": "歲", "岂": "豈",
        "岛": "島", "岭": "嶺", "师": "師", "帅": "帥", "帐": "帳", "带": "帶", "帮": "幫", "广": "廣",
        "庄": "莊", "庆": "慶", "庐": "廬", "库": "庫", "应": "應", "庙": "廟", "庞": "龐", "废": "廢",
        "开": "開", "异": "異", "弃": "棄", "张": "張", "弥": "彌", "弯": "彎", "弹": "彈", "强": "強",
        "归": "歸", "当": "當", "录": "錄", "彻": "徹", "径": "徑", "忆": "憶", "忏": "懺", "忧": "憂",
        "怀": "懷", "态": "態", "怜": "憐", "总": "總", "恋": "戀", "恒": "恆", "恶": "惡", "恼": "惱",
        "悬": "懸", "悯": "憫", "惊": "驚", "惨": "慘", "惯": "慣", "爱": "愛", "惭": "慚", "愤": "憤",
        "愿": "願", "慑": "懾", "戏": "戲", "战": "戰", "户": "戶", "扑": "撲", "扩": "擴", "扫": "掃",
        "扬": "揚", "扰": "擾", "抚": "撫", "护": "護", "报": "報", "拟": "擬", "拥": "擁", "拦": "攔",
        "拨": "撥", "择": "擇", "挂": "掛", "挚": "摯", "挡": "擋", "挤": "擠", "挥": "揮", "损": "損",
        "换": "換", "据": "據", "掷": "擲", "搅": "攪", "携": "攜", "摄": "攝", "摆": "擺", "摇": "搖",
        "摊": "攤", "敌": "敵", "敛": "斂", "数": "數", "斋": "齋", "斩": "斬", "断": "斷", "无": "無",
        "时": "時", "旷": "曠", "昼": "晝", "显": "顯", "晋": "晉", "晒": "曬", "晓": "曉", "晕": "暈",
        "晖": "暉", "暂": "暫", "机": "機", "杀": "殺", "杂": "雜", "权": "權", "极": "極", "构": "構",
        "标": "標", "栏": "欄", "树": "樹", "栖": "棲", "样": "樣", "桥": "橋", "检": "檢", "荣": "榮",
        "楼": "樓", "横": "橫", "欢": "歡", "残": "殘", "壳": "殼", "毁": "毀", "毕": "畢", "气": "氣",
        "汉": "漢", "汤": "湯", "沟": "溝", "没": "沒", "沧": "滄", "泽": "澤", "洁": "潔", "洒": "灑",
        "浅": "淺", "浊": "濁", "测": "測", "济": "濟", "浑": "渾", "浓": "濃", "涂": "塗", "涌": "湧",
        "涛": "濤", "涤": "滌", "润": "潤", "涨": "漲", "渐": "漸", "渔": "漁", "渗": "滲", "温": "溫",
        "湾": "灣", "湿": "濕", "溃": "潰", "滤": "濾", "滥": "濫", "滨": "濱", "满": "滿", "潜": "潛",
        "灭": "滅", "灯": "燈", "灵": "靈", "灾": "災", "灿": "燦", "炉": "爐", "炽": "熾", "点": "點",
        "炼": "煉", "烂": "爛", "烁": "爍", "烛": "燭", "烟": "煙", "烦": "煩", "烧": "燒", "热": "熱",
        "焕": "煥", "营": "營", "状": "狀", "犹": "猶", "独": "獨", "狮": "獅", "狱": "獄", "猎": "獵",
        "献": "獻", "环": "環", "现": "現", "玺": "璽", "琼": "瓊", "瑶": "瑤", "玛": "瑪", "琐": "瑣",
        "画": "畫", "畴": "疇", "疗": "療", "疯": "瘋", "盐": "鹽", "监": "監", "盖": "蓋", "盗": "盜",
        "盘": "盤", "睁": "睜", "着": "著", "瞩": "矚", "矿": "礦", "码": "碼", "砖": "磚", "砚": "硯",
        "础": "礎", "硕": "碩", "确": "確", "礼": "禮", "禅": "禪", "祸": "禍", "离": "離", "种": "種",
        "称": "稱", "秽": "穢", "稳": "穩", "积": "積", "颖": "穎", "穷": "窮", "窃": "竊", "窍": "竅",
        "窥": "窺", "竞": "競", "笔": "筆", "筑": "築", "筹": "籌", "签": "簽", "简": "簡", "箧": "篋",
        "节": "節", "范": "範", "篮": "籃", "类": "類", "粮": "糧", "纠": "糾", "红": "紅", "纤": "纖",
        "约": "約", "级": "級", "纪": "紀", "纯": "純", "纲": "綱", "纳": "納", "纵": "縱", "纷": "紛",
        "纸": "紙", "纹": "紋", "线": "線", "练": "練", "组": "組", "细": "細", "织": "織", "终": "終",
        "经": "經", "结": "結", "绕": "繞", "绘": "繪", "给": "給", "绚": "絢", "络": "絡", "绝": "絕",
        "统": "統", "继": "繼", "绩": "績", "绪": "緒", "续": "續", "维": "維", "绵": "綿", "综": "綜",
        "绿": "綠", "缓": "緩", "编": "編", "缘": "緣", "缠": "纏", "缩": "縮", "网": "網", "罗": "羅",
        "罚": "罰", "罢": "罷", "罥": "羂", "闻": "聞", "联": "聯", "聪": "聰", "声": "聲", "职": "職",
        "肃": "肅", "肤": "膚", "胜": "勝", "脉": "脈", "脏": "臟", "脑": "腦", "脱": "脫", "脸": "臉",
        "腾": "騰", "旧": "舊", "艰": "艱", "艳": "艷", "艺": "藝", "芦": "蘆", "苏": "蘇", "苍": "蒼",
        "药": "藥", "获": "獲", "莲": "蓮", "莹": "瑩", "萨": "薩", "蓝": "藍", "蕴": "蘊", "虚": "虛",
        "虫": "蟲", "虽": "雖", "补": "補", "衬": "襯", "袭": "襲", "装": "裝", "见": "見", "观": "觀",
        "规": "規", "觅": "覓", "视": "視", "览": "覽", "觉": "覺", "触": "觸", "誉": "譽", "计": "計",
        "订": "訂", "认": "認", "讨": "討", "让": "讓", "训": "訓", "议": "議", "讯": "訊", "记": "記",
        "讲": "講", "讳": "諱", "许": "許", "论": "論", "讼": "訟", "设": "設", "访": "訪", "证": "證",
        "评": "評", "识": "識", "诉": "訴", "词": "詞", "译": "譯", "试": "試", "诗": "詩", "诚": "誠",
        "话": "話", "诞": "誕", "询": "詢", "该": "該", "详": "詳", "语": "語", "误": "誤", "说": "說",
        "请": "請", "诸": "諸", "诺": "諾", "读": "讀", "课": "課", "谁": "誰", "调": "調", "谅": "諒",
        "谈": "談", "谊": "誼", "谋": "謀", "谓": "謂", "谜": "謎", "谢": "謝", "谦": "謙", "谨": "謹",
        "谱": "譜", "谴": "譴", "赞": "讚", "贞": "貞", "负": "負", "贡": "貢", "财": "財", "责": "責",
        "贤": "賢", "败": "敗", "货": "貨", "质": "質", "贪": "貪", "贫": "貧", "购": "購", "贯": "貫",
        "贱": "賤", "贵": "貴", "费": "費", "贺": "賀", "贼": "賊", "资": "資", "赏": "賞", "赐": "賜",
        "赔": "賠", "赖": "賴", "赛": "賽", "赠": "贈", "赶": "趕", "趋": "趨", "跃": "躍", "践": "踐",
        "踪": "蹤", "躯": "軀", "车": "車", "轨": "軌", "转": "轉", "轮": "輪", "软": "軟", "轻": "輕",
        "载": "載", "较": "較", "辅": "輔", "辈": "輩", "辉": "輝", "辑": "輯", "输": "輸", "辖": "轄",
        "辞": "辭", "辩": "辯", "边": "邊", "辽": "遼", "达": "達", "迁": "遷", "过": "過", "迈": "邁",
        "运": "運", "还": "還", "这": "這", "进": "進", "远": "遠", "违": "違", "连": "連", "迟": "遲",
        "迹": "跡", "适": "適", "选": "選", "逊": "遜", "递": "遞", "逻": "邏", "遗": "遺", "遥": "遙",
        "邻": "鄰", "郁": "鬱", "邮": "郵", "释": "釋", "针": "針", "钟": "鐘", "钢": "鋼", "钱": "錢",
        "钻": "鑽", "铁": "鐵", "铃": "鈴", "铜": "銅", "铭": "銘", "银": "銀", "铸": "鑄", "铺": "鋪",
        "链": "鏈", "销": "銷", "锁": "鎖", "锋": "鋒", "错": "錯", "锦": "錦", "镇": "鎮", "镜": "鏡",
        "长": "長", "门": "門", "闪": "閃", "闭": "閉", "问": "問", "闰": "閏", "闲": "閒", "间": "間",
        "闷": "悶", "闹": "鬧", "阁": "閣", "阅": "閱", "阐": "闡", "阔": "闊", "队": "隊", "阳": "陽",
        "阴": "陰", "阵": "陣", "阶": "階", "际": "際", "陆": "陸", "陈": "陳", "险": "險", "随": "隨",
        "隐": "隱", "隶": "隸", "难": "難", "雕": "雕", "鸡": "雞", "云": "雲", "电": "電", "雾": "霧",
        "静": "靜", "韦": "韋", "韩": "韓", "韵": "韻", "页": "頁", "顶": "頂", "项": "項", "顺": "順",
        "须": "須", "顽": "頑", "顾": "顧", "顿": "頓", "颁": "頒", "颂": "頌", "预": "預", "领": "領",
        "颇": "頗", "频": "頻", "颗": "顆", "题": "題", "额": "額", "颜": "顏", "颠": "顛", "风": "風",
        "飘": "飄", "飞": "飛", "饥": "飢", "饭": "飯", "饮": "飲", "饰": "飾", "饱": "飽", "饶": "饒",
        "饿": "餓", "馆": "館", "马": "馬", "驱": "驅", "驻": "駐", "驾": "駕", "驶": "駛", "验": "驗",
        "骑": "騎", "骗": "騙", "骤": "驟", "鱼": "魚", "鲁": "魯", "鲜": "鮮", "鸟": "鳥", "鸣": "鳴",
        "鸿": "鴻", "鹤": "鶴", "麦": "麥", "黄": "黃", "齐": "齊", "齿": "齒", "龄": "齡", "龙": "龍",
        "龟": "龜",
    }
)


def _strip_diacritics(text: str) -> str:
    nfkd = unicodedata.normalize("NFKD", text)
    return "".join(ch for ch in nfkd if not unicodedata.combining(ch))


def normalize_query_variants(raw: str) -> list[str]:
    clean = unicodedata.normalize("NFKC", (raw or "").strip())
    if not clean:
        return []
    trad = clean
    for s_tok, t_tok in SIMP_TO_TRAD_PAIRS:
        trad = trad.replace(s_tok, t_tok)
    trad = trad.translate(_SIMP_TO_TRAD_CHAR_MAP)
    ascii_folded = _strip_diacritics(clean).lower()
    variants = [clean.lower()]
    if trad.lower() != clean.lower():
        variants.append(trad.lower())
    if ascii_folded not in variants:
        variants.append(ascii_folded)
    return variants


_SANSKRIT_DIACRITIC_RE = re.compile(r"[āīūṛṝḷḹḻēōṅñṭḍṇśṣṃṁḥĀĪŪṚṜḶḸḺĒŌṄÑṬḌṆŚṢṂṀḤ\u0310]")
_SANSKRIT_TOKEN_RE = re.compile(r"[A-Za-zāīūṛṝḷḹḻēōṅñṭḍṇśṣṃṁḥĀĪŪṚṜḶḸḺĒŌṄÑṬḌṆŚṢṂṀḤ\u0310]{2,}")
_SHORT_BIJA_WHITELIST = {"om", "ah", "hu", "ka", "ra", "pa", "ca", "na", "sa", "va", "ha", "ya"}


def extract_search_keywords(query: str) -> list[str]:
    cleaned = re.sub(
        r"(请问|请解释|解释一下|帮我查|查找|检索|网站里|本库中|是什么|有哪些|怎么读|的意思|原文|出处|哪部经|如何理解)",
        " ",
        query or "",
    )
    tokens: list[str] = []
    # Canonical IDs (e.g., T08n0235, F28n1071, Toh 597, Pt_0366, IOL_Tib_J_321, K0296, CKM 268, MS 0100)
    for m in re.finditer(
        r"\b(?:[TXJFABCDGKLMNPSUZW]{1,2}\d{2,3}n\d{4}[a-z]?|toh[- ]?\d+|db\d+|pt[_ -]?\d+|iol[_ ]?tib[_ ]?j[_ ]?\d+|k\d{4}[a-z]?|ckm[_ ]?\d+|ms[_ ]?\d+|mw\d+|sf\d+|(?:dn|mn|sn|an|kp|snp)\d+(?:\.\d+)?)\b",
        cleaned,
        re.I,
    ):
        tok = m.group(0).lower()
        tokens.append(tok)
        if "_" in tok:
            tokens.append(tok.replace("_", " "))
            tokens.append(tok.replace("_", "-"))
    # Latin / IAST Sanskrit terms (preserve 2-letter diacritic bījas like oṃ/āḥ and core bījas)
    for m in _SANSKRIT_TOKEN_RE.finditer(cleaned):
        raw_tok = m.group(0)
        folded = _strip_diacritics(raw_tok).lower()
        if len(raw_tok) >= 3 or _SANSKRIT_DIACRITIC_RE.search(raw_tok) or folded in _SHORT_BIJA_WHITELIST:
            if _SANSKRIT_DIACRITIC_RE.search(raw_tok):
                tokens.append(raw_tok.lower())
            tokens.append(folded)
    # CJK segments & 2-4 char sliding n-grams for Chinese scripture queries
    for m in re.finditer(r"[\u4e00-\u9fff]{2,}", cleaned):
        seg = m.group(0)
        tokens.append(seg)
        if len(seg) > 4:
            for k in range(0, len(seg) - 1):
                if k + 3 <= len(seg):
                    tokens.append(seg[k : k + 3])
                if k + 2 <= len(seg):
                    tokens.append(seg[k : k + 2])
    expanded: list[str] = []
    seen: set[str] = set()
    for tk in tokens:
        for v in normalize_query_variants(tk):
            if len(v) >= 2 and v not in seen:
                seen.add(v)
                expanded.append(v)
    return expanded[:28]


def _write_bytes_atomic(target: Path, payload: bytes) -> None:
    target.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp_name = tempfile.mkstemp(prefix=f".{target.name}.", suffix=".tmp", dir=str(target.parent))
    tmp_path = Path(tmp_name)
    try:
        with os.fdopen(fd, "wb") as fh:
            fh.write(payload)
            fh.flush()
        os.replace(tmp_path, target)
    except Exception:
        try:
            tmp_path.unlink(missing_ok=True)
        except Exception:
            pass
        raise


def _download_json_gz(
    rel_path: str,
    timeout: float = 20.0,
    max_cache_age_sec: float | None = None,
) -> Any:
    local_file = CACHE_DIR / rel_path.replace("/", "__")
    if local_file.exists():
        try:
            st = local_file.stat()
            cache_fresh = (
                max_cache_age_sec is None or (time.time() - st.st_mtime) < max_cache_age_sec
            )
            if st.st_size > 32 and cache_fresh:
                raw = local_file.read_bytes()
                if raw[:2] == b"\x1f\x8b":
                    return json.loads(gzip.decompress(raw).decode("utf-8"))
                return json.loads(raw.decode("utf-8"))
        except Exception:
            pass

    urls = [f"{CORPUS_REPO_BASE}/{rel_path}"]
    if not rel_path.endswith(".gz"):
        urls.insert(0, f"{CORPUS_REPO_BASE}/{rel_path}.gz")

    for url in urls:
        try:
            req = urllib.request.Request(
                url,
                headers={"User-Agent": "SarvaDharaniKosa-BuddhistQA/1.0"},
            )
            with urllib.request.urlopen(req, timeout=timeout) as resp:
                if resp.status != 200:
                    continue
                payload = resp.read()
                parsed = (
                    json.loads(gzip.decompress(payload).decode("utf-8"))
                    if payload[:2] == b"\x1f\x8b"
                    else json.loads(payload.decode("utf-8"))
                )
                try:
                    _write_bytes_atomic(local_file, payload)
                except Exception:
                    pass
                return parsed
        except Exception:
            continue

    # Offline fallback: if network failed and an expired local cache copy exists, still use it
    if max_cache_age_sec is not None and local_file.exists():
        try:
            raw = local_file.read_bytes()
            if len(raw) > 32:
                if raw[:2] == b"\x1f\x8b":
                    return json.loads(gzip.decompress(raw).decode("utf-8"))
                return json.loads(raw.decode("utf-8"))
        except Exception:
            pass
    return None


class ServerCorpusRagIndex:
    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._loaded = False
        self._last_attempt_ts = 0.0
        self._entries: list[dict[str, Any]] = []
        self._canon_catalog: list[dict[str, Any]] = []

    def ensure_loaded(self) -> None:
        if self._loaded:
            return
        with self._lock:
            if self._loaded:
                return
            now = time.time()
            if self._last_attempt_ts and (now - self._last_attempt_ts) < EMPTY_LOAD_RETRY_COOLDOWN_SEC:
                return
            self._last_attempt_ts = now

            entries: list[dict[str, Any]] = []
            manifest = _download_json_gz("corpus/manifest.json", max_cache_age_sec=MANIFEST_CACHE_TTL_SEC)
            entry_shards = manifest.get("entryShards") if isinstance(manifest, dict) else None
            if isinstance(entry_shards, list) and entry_shards:
                shard_paths = [
                    f"corpus/{desc['file']}"
                    for desc in entry_shards
                    if isinstance(desc, dict) and desc.get("file")
                ]
            else:
                shard_paths = [
                    "corpus/shard-gretil.json",
                    "corpus/shard-12db.json",
                    "corpus/shard-tier4.json",
                ]
            for shard in shard_paths:
                data = _download_json_gz(shard)
                if isinstance(data, list):
                    entries.extend(data)
            cat = _download_json_gz("canon/catalog.json.gz", max_cache_age_sec=MANIFEST_CACHE_TTL_SEC)
            self._entries = entries
            self._canon_catalog = cat if isinstance(cat, list) else []
            # Only lock _loaded = True when corpus or catalog actually loaded (auto-retry after cooldown on outages)
            if self._entries or self._canon_catalog:
                self._loaded = True

    def stats(self) -> dict[str, Any]:
        return {
            "loaded": self._loaded,
            "dharaniAnd12DbEntries": len(self._entries),
            "cbetaCanonScriptures": len(self._canon_catalog),
        }

    def _fetch_canon_excerpt(self, canon_id: str, collection: str, keywords: list[str]) -> str:
        data = _download_json_gz(f"canon/cbeta/{collection}/{canon_id}.json.gz", timeout=10.0)
        if not isinstance(data, dict):
            return ""
        paragraphs = data.get("paragraphs") or []
        best_paras: list[tuple[int, str]] = []
        for item in paragraphs:
            if not isinstance(item, list) or len(item) < 2:
                continue
            p_txt = str(item[1] or "").strip()
            if not p_txt:
                continue
            p_lower = p_txt.lower()
            hits = sum(1 for kw in keywords if kw in p_lower)
            if hits > 0:
                best_paras.append((hits, p_txt))
        best_paras.sort(key=lambda x: x[0], reverse=True)
        if best_paras:
            chosen = [p[1][:260] for p in best_paras[:3]]
            return " ｜ ".join(chosen)
        sample = [str(p[1])[:180] for p in paragraphs[:3] if isinstance(p, list) and len(p) >= 2]
        return " ｜ ".join(sample)

    def retrieve(self, query: str, top_k: int = 6) -> list[dict[str, Any]]:
        self.ensure_loaded()
        keywords = extract_search_keywords(query)
        if not keywords:
            return []

        scored: list[tuple[float, dict[str, Any]]] = []

        # 1. Score Curated + GRETIL + Global 12-Database entries
        for entry in self._entries:
            title_zh = str(entry.get("titleZh", ""))
            title_skt = str(entry.get("titleSanskritIast", ""))
            taisho_no = str(entry.get("taishoNo", ""))
            deity = str(entry.get("deityZh", ""))
            translator = str(entry.get("translatorZh", ""))
            summary = str(entry.get("meritsAndSummaryZh", ""))
            prov = entry.get("provenance") or {}
            db_badge = str(prov.get("databaseBadgeZh") or prov.get("sourceType") or "")
            verses = entry.get("verses") or []
            verse_preview = " ".join(
                f"{v.get('iast', '')} {v.get('classicalTranslitZh', '')} {v.get('meaningZh', '')}"
                for v in verses[:6]
            )

            entry_id = str(entry.get("id", ""))
            header_blob = _strip_diacritics(
                f"{entry_id} {title_zh} {title_skt} {taisho_no} {deity} {translator} {db_badge}"
            ).lower()
            body_blob = _strip_diacritics(f"{summary} {verse_preview}").lower()

            score = 0.0
            for kw in keywords:
                w = math.log(1.0 + len(kw))
                if kw in header_blob:
                    score += 4.5 * w
                if kw in body_blob:
                    score += 1.8 * w
            if score <= 1.5:
                continue

            v_lines = []
            for v in verses[:4]:
                iast = str(v.get("iast", "")).strip()
                czh = str(v.get("classicalTranslitZh", "")).strip()
                mzh = str(v.get("meaningZh", "")).strip()
                v_lines.append(f"[{v.get('index', 1)}] 梵文: {iast} | 汉译: {czh} | 释义: {mzh}")

            scored.append(
                (
                    score,
                    {
                        "sourceKind": "kosa-entry",
                        "entryId": entry.get("id", ""),
                        "canonId": prov.get("cbetaId") or taisho_no,
                        "title": title_zh,
                        "badge": db_badge or taisho_no,
                        "translator": translator,
                        "url": prov.get("cbetaOnlineUrl") or prov.get("gretilRawUrl") or "",
                        "snippet": f"{summary[:220]} {' '.join(v_lines)[:380]}".strip(),
                        "score": round(score, 2),
                    },
                )
            )

        # 2. Score Full CBETA 27-Collection Canon (including pure non-dharani sutras!)
        canon_candidates: list[tuple[float, dict[str, Any]]] = []
        for c in self._canon_catalog:
            cid = str(c.get("id", ""))
            ctitle = str(c.get("title", ""))
            cbyline = str(c.get("byline", ""))
            hay = f"{cid} {ctitle} {cbyline}".lower()
            score = 0.0
            for kw in keywords:
                w = math.log(1.0 + len(kw))
                if kw == cid.lower():
                    score += 12.0
                elif kw in ctitle.lower():
                    score += 5.2 * w
                elif kw in hay:
                    score += 2.2 * w
            if c.get("collection") == "T" and score > 0:
                score += 1.2
            if score > 2.0:
                canon_candidates.append((score, c))

        canon_candidates.sort(key=lambda x: x[0], reverse=True)
        for c_score, c in canon_candidates[:3]:
            cid = str(c.get("id", ""))
            col = str(c.get("collection") or "T")
            excerpt = self._fetch_canon_excerpt(cid, col, keywords)
            has_dh = int(c.get("dharani") or 0) > 0
            scored.append(
                (
                    c_score + (2.0 if excerpt else 0.0),
                    {
                        "sourceKind": "canon-scripture",
                        "entryId": f"canon-scripture-{cid}",
                        "canonId": cid,
                        "title": f"《{c.get('title', cid)}》",
                        "badge": f"CBETA {cid} · {'含陀罗尼' if has_dh else '纯经文原典'}",
                        "translator": str(c.get("byline") or "藏经原典"),
                        "url": f"https://cbetaonline.dila.edu.tw/zh/{cid}",
                        "snippet": excerpt
                        or f"CBETA 经号 {cid}（{c.get('byline', '')}），全文共 {c.get('chars', 0)} 字。",
                        "score": round(c_score, 2),
                    },
                )
            )

        scored.sort(key=lambda x: x[0], reverse=True)
        deduped: list[dict[str, Any]] = []
        seen_titles: set[str] = set()
        for _, item in scored:
            key = f"{item.get('canonId')}|{item.get('title')}"
            if key in seen_titles:
                continue
            seen_titles.add(key)
            deduped.append(item)
            if len(deduped) >= top_k:
                break
        return deduped


GLOBAL_CORPUS_INDEX = ServerCorpusRagIndex()
