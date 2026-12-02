/**
 * Canonical Gold-Standard Benchmark, Negative Exclusion Fixtures (EXC-01..EXC-10),
 * Tier-4 DB13-DB16 Sample IDs, and 30-Mode / 27-World-Language Verification Specs.
 *
 * Every 0-based `paraIndex` and verbatim CBETA substring here is verified directly
 * against `/home/antigravity/.cache/sarva-canon/canon/cbeta/<col>/<id>.json.gz`
 * and derived strictly from `ORIGINAL_REQUEST.md`, `PROJECT.md`, and `/home/antigravity/image.png`.
 */

export const CANONICAL_MERIT_TAGS = [
  '消业灭罪',
  '延寿愈病',
  '息灾护身',
  '增长福慧',
  '超度往生',
  '满愿成就',
  '伏魔除障',
  '开智证悟',
];

export const CANONICAL_ARCHETYPES = [
  'DIRECT_ANUSAMSA',
  'ENUMERATED_LIST',
  'COMPARATIVE_MERIT',
  'PROTECTION_VOW',
  'CONTACT_EFFICACY',
  'BODHISATTVA_VOW_BENEFIT',
  'PRAISE_EXCELLENCE',
  'RARITY_EXHORTATION',
  'TRANSFORMATION_SPIRITUAL',
];

export const CANONICAL_TARGET_OBJECTS = [
  'SUTRA',
  'DHARANI',
  'BUDDHA_NAME',
  'PRACTICE_OFFERING',
  'RELIC_IMAGE',
  'GENERAL_DHARMA',
];

export const CANONICAL_PROVENANCE_VALUES = [
  'llm-grounded',
  'llm-grounded-unverified',
  'curated-llm-refined',
  'rule-non-merit-genre',
  'none',
];

/**
 * Contract 4: Exact 30 Scripture Display Modes.
 */
export const PRIMARY_LANG_CODES = ['original', 'lzh-Hans', 'zh-modern'];

export const TIER1_WORLD_LANG_CODES = [
  'en', 'ja', 'ko', 'vi', 'th', 'bo', 'my',
  'si', 'km', 'lo', 'hi', 'mn', 'fr', 'de',
];

export const TIER2_WORLD_LANG_CODES = [
  'es', 'pt', 'it', 'ru', 'ar', 'id', 'ms',
  'nl', 'pl', 'tr', 'uk', 'ne', 'ta',
];

export const ALL_27_WORLD_LANG_CODES = [
  ...TIER1_WORLD_LANG_CODES,
  ...TIER2_WORLD_LANG_CODES,
];

export const ALL_28_PREBAKED_LANG_CODES = [
  'zh-modern',
  ...ALL_27_WORLD_LANG_CODES,
];

export const ALL_30_SCRIPTURE_MODES = [
  ...PRIMARY_LANG_CODES,
  ...ALL_27_WORLD_LANG_CODES,
];

/**
 * Accessible label regexes for locating each of the 30 modes in the Language Switcher UI
 * strictly via opaque-box user-visible labels (native name, Chinese name, or ISO code).
 */
export const LANG_UI_MATCHERS = {
  original: /原典原文|原典繁|原文（|Original/i,
  'lzh-Hans': /原典简体|古文简体|简体原文/i,
  'zh-modern': /现代汉语白话文|白话文|现代汉语/i,
  en: /English|英语|英文/i,
  ja: /日本語|日语|日文/i,
  ko: /한국어|韩语|朝鮮語|韩文/i,
  vi: /Tiếng Việt|越南语/i,
  th: /ไทย|泰语/i,
  bo: /བོད་ཡིག|བོད་སྐད|藏语|藏文/i,
  my: /မြန်မာ|缅甸语/i,
  si: /සිංහල|僧伽罗语/i,
  km: /ខ្មែរ|高棉语|柬埔寨语/i,
  lo: /ລາວ|老挝语/i,
  hi: /हिन्दी|हिंदी|印地语/i,
  mn: /Монгол|蒙古语/i,
  fr: /Français|法语/i,
  de: /Deutsch|德语/i,
  es: /Español|西班牙语/i,
  pt: /Português|葡萄牙语/i,
  it: /Italiano|意大利语/i,
  ru: /Русский|俄语/i,
  ar: /العربية|阿拉伯语/i,
  id: /Bahasa Indonesia|Indonesia|印尼语|印度尼西亚语/i,
  ms: /Bahasa Melayu|Melayu|马来语/i,
  nl: /Nederlands|荷兰语/i,
  pl: /Polski|波兰语/i,
  tr: /Türkçe|土耳其语/i,
  uk: /Українська|乌克兰语/i,
  ne: /नेपाली|尼泊尔语/i,
  ta: /தமிழ்|泰米尔语/i,
};

/**
 * Exact 7 Gold-Standard Scriptures (all 0-based paraIndex).
 */
export const GOLD_SEVEN_SCRIPTURES = {
  T20n1153: {
    id: 'T20n1153',
    collection: 'T',
    curatedEntryId: null,
    deepLink: '/?dharani=canon-scripture-T20n1153',
    cbetaDeepLink: '/?dharani=canon-scripture-T20n1153',
    expectedTotalParas: 76,
    /** Genuine dhāraṇī indices — excludes para[75] collation note '(已上題目見于別本)' */
    genuineDharaniIndices: [30, 45, 46, 47, 48, 62, 68, 69],
    positiveParaIndices: [29, 31, 34, 36, 43, 44, 54, 57, 60, 63, 64],
    hallmarkRegex: /帶持|带持|佩帶|佩带|所求皆得|延命|增壽|增寿|罪障悉皆消滅|罪障悉皆消灭|惡夢|恶梦|求男得男|一切疾病/,
    imagePngFalsePositives: [5, 8, 11, 12, 17, 22],
    negativeIndices: {
      EXC01_02: [5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24, 25, 26, 27, 28],
      EXC04: [40, 67, 71],
      EXC05_T_MANTRA: [70, 72, 73, 74],
      EXC07: [52],
    },
    forbiddenSubstrings: [
      '與八十四俱胝那庾多菩薩眾俱',
      '与八十四俱胝那庾多菩萨众俱',
      '與無量無邊不可說阿僧祇淨居天子眾俱',
      '与无量无边不可说阿僧祇净居天子众俱',
      '與無量無邊阿蘇羅王以為眷屬俱',
      '与无量无边阿苏罗王以为眷属俱',
      '與無量無邊阿僧祇龍王眾俱',
      '与无量无边阿僧祇龙王众俱',
      '與無量無邊藥叉王眷屬俱',
      '与无量无边药叉王眷属俱',
      '與無量無邊毘那夜迦以為眷屬俱',
      '与无量无边毗那夜迦以为眷属俱',
      '天阿蘇羅藥叉等',
      '天阿苏罗药叉等',
      'Namaḥ sarvatathāgatānāṁ',
      '瞿摩夷',
      '塗小曼荼羅',
      '涂小曼荼罗',
      '倍更瞋怒',
    ],
    translatorBylineRegex: /開府儀同三司|开府仪同三司|奉詔譯|奉诏译/,
    inlineNoteParaIndex: 54,
    gathaParaIndices: [29, 64],
    tangNoteParaIndex: 30,
  },
  T19n0967: {
    id: 'T19n0967',
    collection: 'T',
    curatedEntryId: null, // usnisavijaya-dharani links T19n0973, NOT T19n0967!
    deepLink: '/?dharani=canon-scripture-T19n0967',
    cbetaDeepLink: '/?dharani=canon-scripture-T19n0967',
    expectedTotalParas: 40,
    genuineDharaniIndices: [21, 38, 39],
    positiveParaIndices: [17, 18, 22, 23, 24, 25, 26],
    hallmarkRegex: /影映身|塵落|尘落|地獄.*消滅|地狱.*消灭|閻羅王|阎罗王|閻摩羅|阎摩罗|增壽|增寿|隨逐守護|随逐守护|不退轉|不退转/,
    negativeIndices: {
      EXC01: [9],
      EXC03_MING_TANG: [1, 2, 3, 4, 5],
      EXC07: [19],
    },
    forbiddenSubstrings: [
      '御製佛頂尊勝總持經呪序',
      '御制佛顶尊胜总持经咒序',
      '朕惟如來演大乘教',
      '朕惟如来演大乘教',
      '永樂九年六月日',
      '永乐九年六月日',
      '婆羅門僧佛陀波利儀鳳元年',
      '婆罗门僧佛陀波利仪凤元年',
      '與大苾芻眾千二百五十人俱',
      '与大苾刍众千二百五十人俱',
    ],
  },
  T20n1060: {
    id: 'T20n1060',
    collection: 'T',
    curatedEntryId: null,
    deepLink: '/?dharani=canon-scripture-T20n1060',
    cbetaDeepLink: '/?dharani=canon-scripture-T20n1060',
    expectedTotalParas: 145,
    genuineDharaniIndices: [53, 130, 134],
    positiveParaIndices: [48, 50, 51, 61, 62, 78],
    hallmarkRegex: /十五種惡死|十五种恶死|十五種善生|十五种善生|八萬四千種病|八万四千种病|常隨衛護|常随卫护|清淨法音|清净法音|罪障.*消滅|罪障.*消灭/,
    negativeIndices: {
      EXC03_MING: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13],
      EXC01: [17, 18, 19],
      EXC02: [26],
      EXC07: [27],
    },
    forbiddenSubstrings: [
      '御製《大悲總持經呪》序',
      '御制《大悲总持经咒》序',
      '朕聞',
      '朕闻',
      '忠臣孝子',
      '秉心至誠持誦',
      '秉心至诚持诵',
      '永樂九年六月日',
      '永乐九年六月日',
      '與無央數菩薩摩訶薩俱',
    ],
    enumeratedBadDeathsPara: 50,
    enumeratedGoodBirthsPara: 51,
  },
  T14n0450: {
    id: 'T14n0450',
    collection: 'T',
    curatedEntryId: null,
    deepLink: '/?dharani=canon-scripture-T14n0450',
    cbetaDeepLink: '/?dharani=canon-scripture-T14n0450',
    expectedTotalParas: 43,
    genuineDharaniIndices: [],
    positiveParaIndices: [17, 18, 24, 25, 27, 34, 38],
    hallmarkRegex: /若聞我名|若闻我名|得聞我名|得闻我名|藥師琉璃光如來名號|药师琉璃光如来名号|衛護是人|卫护是人|續命幡燈|续命幡灯|眾苦解脫|众苦解脱|悉不能害|受持讀誦|受持读诵/,
    negativeIndices: {
      EXC01: [4, 36],
      EXC07: [5],
      EXC04: [42],
    },
    forbiddenSubstrings: [
      '與大苾芻眾八千人俱',
      '与大苾刍众八千人俱',
      '惟願演說如是相類諸佛名號',
      '惟愿演说如是相类诸佛名号',
      '弟子賈崇俊',
      '弟子贾崇俊',
    ],
  },
  T08n0235: {
    id: 'T08n0235',
    collection: 'T',
    curatedEntryId: null,
    deepLink: '/?dharani=canon-scripture-T08n0235',
    cbetaDeepLink: '/?dharani=canon-scripture-T08n0235',
    expectedTotalParas: 132,
    genuineDharaniIndices: [131],
    positiveParaIndices: [46, 47, 64, 65],
    hallmarkRegex: /四句偈|勝前福德|胜前福德|如佛塔廟|如佛塔庙|不可思議功德|不可思议功德|不可量|應供養|应供养/,
    negativeIndices: {
      EXC07: [44, 45],
      EXC09: [20, 21, 30, 31, 59],
    },
    forbiddenSubstrings: [
      '如筏喻者',
      '無法相，亦無非法相',
      '无法相，亦无非法相',
      '一切諸相即是非相',
      '一切诸相即是非相',
      '得福多不',
      '甚多，世尊',
      '應如是布施',
      '应如是布施',
    ],
  },
  T13n0412: {
    id: 'T13n0412',
    collection: 'T',
    curatedEntryId: null,
    deepLink: '/?dharani=canon-scripture-T13n0412',
    cbetaDeepLink: '/?dharani=canon-scripture-T13n0412',
    expectedTotalParas: 170,
    genuineDharaniIndices: [],
    /** CRITICAL: 0-based para[73] is a GENUINE POSITIVE MERIT paragraph! Slander curse is 0-based para[72]! */
    positiveParaIndices: [70, 71, 73, 74, 75, 139, 166, 167],
    hallmarkRegex: /十種利益|十种利益|二十八種利益|二十八种利益|七種利益|七种利益|不可思議功德|不可思议功德|永得解脫|永得解脱|必獲大利|必获大利/,
    negativeIndices: {
      EXC02: [5],
      EXC08_HELL: [28, 29, 31],
      /** CRITICAL 0-based index: para[72] = UI 第 73 段 slander curse */
      EXC08_SLANDER: [72],
      EXC07: [30, 165],
      /** Unanchored assembly praise & flower-rain miracle without practice condition (EXC-10) */
      EXC10: [168],
    },
    forbiddenSubstrings: [
      '大功德光明雲',
      '大功德光明云',
      '當墮無間地獄',
      '当堕无间地狱',
      '當墮五無間地獄',
      '当堕五无间地狱',
      '謗無功德及利益事',
      '谤无功德及利益事',
      '尚在阿鼻地獄',
      '尚在阿鼻地狱',
      '得幾種福利',
      '得几种福利',
    ],
    enumerated28BenefitsPara: 166,
  },
  T09n0262: {
    id: 'T09n0262',
    collection: 'T',
    curatedEntryId: null,
    deepLink: '/?dharani=canon-scripture-T09n0262',
    cbetaDeepLink: '/?dharani=canon-scripture-T09n0262',
    expectedTotalParas: 573,
    genuineDharaniIndices: [559],
    ch26MantraTIndices: [520, 524, 527, 530, 533],
    positiveParaIndices: [406, 496, 498, 502, 518, 528, 536],
    hallmarkRegex: /一心稱名|一心称名|皆得解脫|皆得解脱|火不能燒|火不能烧|擁護|拥护|八百眼功德|功德甚多|不可窮盡|不可穷尽|端正有相/,
    negativeIndices: {
      /** BOTH Opening Ming/Tang prefaces AND mid-file Ming Yongle Pumenpin preface para[488..490]! */
      EXC03_MING_TANG: [1, 2, 3, 4, 5, 6, 7, 8, 9, 488, 489, 490],
      EXC07: [495, 500, 501],
      EXC08_CURSE: [535],
    },
    forbiddenSubstrings: [
      '御製大乘妙法蓮華經序',
      '御制大乘妙法莲华经序',
      '永樂十八年四月十七日',
      '永乐十八年四月十七日',
      '唐終南山釋道宣述',
      '御製觀世音普門品經序',
      '御制观世音普门品经序',
      '豈有涯涘哉',
      '岂有涯涘哉',
      '永樂九年五月初一日',
      '永乐九年五月初一日',
      '頭破作七分',
      '头破作七分',
      '當獲如是殃',
      '当获如是殃',
      '以何因緣名觀世音',
      '以何因缘名观世音',
      '功德多不',
    ],
  },
};

export const GOLD_SEVEN_IDS = Object.keys(GOLD_SEVEN_SCRIPTURES);

/**
 * Short / Boundary Scriptures.
 */
export const BOUNDARY_SCRIPTURES = {
  T08n0251: {
    id: 'T08n0251',
    collection: 'T',
    curatedEntryId: null,
    deepLink: '/?dharani=canon-scripture-T08n0251',
    cbetaDeepLink: '/?dharani=canon-scripture-T08n0251',
    expectedTotalParas: 16,
    genuineDharaniIndices: [14],
    positiveParaIndices: [12],
    negativePrefaces: [1, 2, 3, 4, 5],
    dharaniExact: '「揭帝揭帝般羅揭帝般羅僧揭帝菩提莎婆訶」',
  },
  T12n0366: {
    id: 'T12n0366',
    collection: 'T',
    curatedEntryId: null,
    deepLink: '/?dharani=canon-scripture-T12n0366',
    cbetaDeepLink: '/?dharani=canon-scripture-T12n0366',
    expectedTotalParas: 30,
    genuineDharaniIndices: [25],
    positiveParaIndices: [12, 19, 20],
    negativeIndices: [4],
    forbiddenSubstrings: ['與大比丘僧千二百五十人俱', '与大比丘僧千二百五十人俱'],
  },
};

/**
 * Negative-Genre Scriptures (EXC-09 — ALL 4 leaked hasMerits=true in v1, MUST be false in v2!).
 */
export const NEGATIVE_GENRE_SCRIPTURES = [
  { id: 'T26n1536', collection: 'T', genre: 'Abhidharma', title: '阿毘達磨集異門足論' },
  { id: 'T22n1425', collection: 'T', genre: 'Vinaya', title: '摩訶僧祇律' },
  { id: 'X65n1277', collection: 'X', genre: 'Chan Yulu', title: '高峰龍泉院因師集賢語錄' },
  { id: 'X60n1120', collection: 'X', genre: 'Vinaya Commentary', title: '沙彌律儀毗尼日用合參' },
];

/**
 * Exact verified Tier-4 (DB13-DB16) sample IDs missing in v1 (MUST exist in v2).
 */
export const TIER4_DB_SAMPLES = {
  db13_jp_mikkyo_siddham: [
    'db13-taisho-sd-T18n0849_tt_1',
    'db13-taisho-sd-T18n0855_tt_3',
    'db13-taisho-sd-T18n0855_tt_4',
    'db13-taisho-sd-T18n0855_tt_5',
    'db13-taisho-sd-T18n0855_tt_7',
  ],
  db14_utokyo_skt: [
    'db14-utokyo-ms-0003',
    'db14-utokyo-ms-0010',
    'db14-utokyo-ms-0011',
    'db14-utokyo-ms-0012',
    'db14-utokyo-ms-0013',
  ],
  db15_shingon_visiblemantra: [
    'db15-jp-shingon-12deva-prthivi-long',
    'db15-jp-shingon-12deva-prthivi-short',
    'db15-jp-shingon-12deva-indra',
    'db15-jp-shingon-12deva-agni',
    'db15-jp-shingon-12deva-yama',
  ],
  db16_sanskrit_tantra_ext: [
    'db16-dsbc-ext-78',
    'db16-dsbc-ext-723',
    'db16-dsbc-ext-80',
    'db16-dsbc-ext-762',
    'db16-dsbc-ext-730',
  ],
};

/**
 * Global forbidden preface / colophon / byline fingerprints across merits-index-v2.
 */
export const GLOBAL_PREFACE_FORBIDDEN_PATTERNS = [
  /朕惟/,
  /朕聞|朕闻/,
  /御製.*序|御制.*序/,
  /忠臣孝子/,
  /佛陀波利儀鳳|佛陀波利仪凤/,
  /永樂[一二三四五六七八九十]+年|永乐[一二三四五六七八九十]+年/,
  /天阿蘇羅藥叉等|天阿苏罗药叉等/,
];

/**
 * Abrahamic distortion filters for scholarly English Buddhist translations (BDK / 84000 / Wisdom standard).
 * - Proper nouns are case-sensitive so lowercase plural "gods"/"demigods" (deva glosses) are allowed,
 *   while capitalized "God", "Lord God", "Almighty", "Christ", "Jesus", "Bible" are rejected.
 * - Theological concepts ("sin"/"sins"/"sinner"/"sinful", "soul"/"souls") are rejected case-insensitively
 *   so sentence-initial "Sin"/"Soul" cannot escape detection.
 */
export const ABRAHAMIC_PROPER_NOUN_RE = /(?<![\p{L}])(God|Lord\s+God|Almighty|Christ|Jesus|Bible)(?![\p{L}])/u;
export const ABRAHAMIC_CONCEPT_RE = /(?<![\p{L}])(sin|sins|sinner|sinful|soul|souls)(?![\p{L}])/iu;
export const ABRAHAMIC_DISTORTION_RE = ABRAHAMIC_PROPER_NOUN_RE;

/**
 * Non-tautological honest unavailable notice pattern for un-prebaked static DB scripture/language pairs.
 * Intentionally excludes generic toolbar labels like 原典 / 原文.
 */
export const UNAVAILABLE_NOTICE_RE =
  /(?:暂未|尚未)(?:收录|翻译|提供|支持|译出|上线|入库)|未收录|暂无(?:译文|译本|翻译|此语言|收录)|暂缺|尚无(?:译文|译本|翻译|收录)|未提供|暂不支持|无此语言|unavailable|not\s+(yet\s+)?available/i;

/**
 * Western scholarly IAST diacritics / canonical Buddhist lexicon check.
 */
export const IAST_DIACRITIC_RE = /[āīūṛṝḷṃḥśṣṇṭḍñĀĪŪṚṂḤŚṢṆṬḌÑ]/;
export const BUDDHIST_SCHOLARLY_EN_RE = /\b(Tathāgata|Tathagata|Bodhisattva|dhāraṇī|dharani|saṃsāra|samsara|karma|nirvāṇa|nirvana|dharma|sūtra|sutra|Prajñāpāramitā|Avalokiteśvara|uṣṇīṣa|Mahāpratisarā|Bhagavān|samādhi|mantra)\b/i;

/**
 * Native Unicode script validation matrix for all 27 world languages + zh-modern.
 */
export const LANGUAGE_SCRIPT_RULES = {
  'zh-modern': {
    scriptName: 'Simplified Vernacular Chinese',
    charRegex: /[\u4E00-\u9FFF]/g,
    minRatio: 0.5,
    baseMode: 'nonSpace',
    markerRegex: /的|了|如果|这些|能够|因为|所以|他们|这个/,
    cjkLeakMax: 1.0, // Chinese itself
  },
  en: {
    scriptName: 'Latin (English)',
    charRegex: /[A-Za-z]/g,
    minRatio: 0.6,
    baseMode: 'letters',
    markerRegex: /\b(the|and|of|to|in|this|with|all|who|is|that|from|by|for)\b/i,
    cjkLeakMax: 0.01,
  },
  ja: {
    scriptName: 'Japanese (Hiragana/Katakana)',
    charRegex: /[\u3040-\u309F\u30A0-\u30FF]/g,
    minRatio: 0.2,
    baseMode: 'nonSpace',
    markerRegex: /[のはをにてるがでと]/,
    cjkLeakMax: 1.0, // Kanji is native to Japanese
  },
  ko: {
    scriptName: 'Hangul (Korean)',
    charRegex: /[\uAC00-\uD7AF]/g,
    minRatio: 0.45,
    baseMode: 'nonSpace',
    cjkLeakMax: 0.15, // Occasional parenthetical Hanja permitted in academic Korean
  },
  vi: {
    scriptName: 'Vietnamese Latin',
    charRegex: /[ăâđêôơưàáảãạằắẳẵặầấẩẫậèéẻẽẹềếểễệìíỉĩịòóỏõọồốổỗộờớởỡợùúủũụừứửữựỳýỷỹỵĂÂĐÊÔƠƯÀÁẢÃẠẰẮẲẴẶẦẤẨẪẬÈÉẺẼẸỀẾỂỄỆÌÍỈĨỊÒÓỎÕỌỒỐỔỖỘỜỚỞỠỢÙÚỦŨỤỪỨỬỮỰỲÝỶỸỴ]/g,
    minRatio: 0.08,
    baseMode: 'letters',
    cjkLeakMax: 0.01,
  },
  th: {
    scriptName: 'Thai',
    charRegex: /[\u0E00-\u0E7F]/g,
    minRatio: 0.5,
    baseMode: 'letters',
    cjkLeakMax: 0.01,
  },
  bo: {
    scriptName: 'Tibetan',
    charRegex: /[\u0F00-\u0FFF]/g,
    minRatio: 0.5,
    baseMode: 'nonSpace',
    cjkLeakMax: 0.01,
  },
  my: {
    scriptName: 'Myanmar',
    charRegex: /[\u1000-\u109F]/g,
    minRatio: 0.5,
    baseMode: 'letters',
    cjkLeakMax: 0.01,
  },
  si: {
    scriptName: 'Sinhala',
    charRegex: /[\u0D80-\u0DFF]/g,
    minRatio: 0.5,
    baseMode: 'letters',
    cjkLeakMax: 0.01,
  },
  km: {
    scriptName: 'Khmer',
    charRegex: /[\u1780-\u17FF]/g,
    minRatio: 0.5,
    baseMode: 'letters',
    cjkLeakMax: 0.01,
  },
  lo: {
    scriptName: 'Lao',
    charRegex: /[\u0E80-\u0EFF]/g,
    minRatio: 0.5,
    baseMode: 'letters',
    cjkLeakMax: 0.01,
  },
  hi: {
    scriptName: 'Devanagari (Hindi)',
    charRegex: /[\u0900-\u097F]/g,
    minRatio: 0.5,
    baseMode: 'letters',
    cjkLeakMax: 0.01,
  },
  ne: {
    scriptName: 'Devanagari (Nepali)',
    charRegex: /[\u0900-\u097F]/g,
    minRatio: 0.5,
    baseMode: 'letters',
    cjkLeakMax: 0.01,
  },
  ta: {
    scriptName: 'Tamil',
    charRegex: /[\u0B80-\u0BFF]/g,
    minRatio: 0.5,
    baseMode: 'letters',
    cjkLeakMax: 0.01,
  },
  mn: {
    scriptName: 'Cyrillic (Mongolian)',
    charRegex: /[\u0400-\u04FF]/g,
    minRatio: 0.5,
    baseMode: 'letters',
    cjkLeakMax: 0.01,
  },
  ru: {
    scriptName: 'Cyrillic (Russian)',
    charRegex: /[\u0400-\u04FF]/g,
    minRatio: 0.55,
    baseMode: 'letters',
    cjkLeakMax: 0.01,
  },
  uk: {
    scriptName: 'Cyrillic (Ukrainian)',
    charRegex: /[\u0400-\u04FF]/g,
    minRatio: 0.55,
    baseMode: 'letters',
    markerRegex: /[іїєґІЇЄҐ]/,
    cjkLeakMax: 0.01,
  },
  ar: {
    scriptName: 'Arabic',
    charRegex: /[\u0600-\u06FF]/g,
    minRatio: 0.55,
    baseMode: 'letters',
    dir: 'rtl',
    cjkLeakMax: 0.01,
  },
  fr: {
    scriptName: 'Latin (French)',
    charRegex: /[A-Za-zÀ-ÿ]/g,
    minRatio: 0.6,
    baseMode: 'letters',
    markerRegex: /[éèêàçîôû]|(\b(les|des|dans|qui|est|une|pour|tous|avec)\b)/i,
    cjkLeakMax: 0.01,
  },
  de: {
    scriptName: 'Latin (German)',
    charRegex: /[A-Za-zÄÖÜäöüß]/g,
    minRatio: 0.6,
    baseMode: 'letters',
    markerRegex: /[äöüß]|(\b(und|die|der|das|den|von|mit|alle|oder|nicht)\b)/i,
    cjkLeakMax: 0.01,
  },
  es: {
    scriptName: 'Latin (Spanish)',
    charRegex: /[A-Za-zÁÉÍÓÚÜÑáéíóúüñ]/g,
    minRatio: 0.6,
    baseMode: 'letters',
    markerRegex: /[áéíóúñ]|(\b(los|las|del|que|por|con|para|todos|una)\b)/i,
    cjkLeakMax: 0.01,
  },
  pt: {
    scriptName: 'Latin (Portuguese)',
    charRegex: /[A-Za-zÀÁÂÃÇÉÊÍÓÔÕÚàáâãçéêíóôõú]/g,
    minRatio: 0.6,
    baseMode: 'letters',
    markerRegex: /[ãõçáéíóú]|(\b(dos|das|que|com|para|todos|uma|não)\b)/i,
    cjkLeakMax: 0.01,
  },
  it: {
    scriptName: 'Latin (Italian)',
    charRegex: /[A-Za-zÀÈÉÌÒÙàèéìòù]/g,
    minRatio: 0.6,
    baseMode: 'letters',
    markerRegex: /[àèéìòù]|(\b(della|delle|degli|che|con|tutti|per|non|sono)\b)/i,
    cjkLeakMax: 0.01,
  },
  id: {
    scriptName: 'Latin (Indonesian)',
    charRegex: /[A-Za-z]/g,
    minRatio: 0.6,
    baseMode: 'letters',
    markerRegex: /\b(yang|dan|untuk|dari|dengan|semua|ini|tidak|adalah)\b/i,
    cjkLeakMax: 0.01,
  },
  ms: {
    scriptName: 'Latin (Malay)',
    charRegex: /[A-Za-z]/g,
    minRatio: 0.6,
    baseMode: 'letters',
    markerRegex: /\b(yang|dan|dengan|daripada|semua|ini|tidak|adalah|untuk)\b/i,
    cjkLeakMax: 0.01,
  },
  nl: {
    scriptName: 'Latin (Dutch)',
    charRegex: /[A-Za-zÀ-ÿ]/g,
    minRatio: 0.6,
    baseMode: 'letters',
    markerRegex: /\b(het|van|een|en|de|die|alle|met|voor|niet)\b/i,
    cjkLeakMax: 0.01,
  },
  pl: {
    scriptName: 'Latin (Polish)',
    charRegex: /[A-Za-zĄĆĘŁŃÓŚŹŻąćęłńóśźż]/g,
    minRatio: 0.6,
    baseMode: 'letters',
    markerRegex: /[ąćęłńóśźż]|(\b(się|jest|wszystkie|którzy|przez|oraz|nie)\b)/i,
    cjkLeakMax: 0.01,
  },
  tr: {
    scriptName: 'Latin (Turkish)',
    charRegex: /[A-Za-zÇĞIİÖŞÜçğıiöşü]/g,
    minRatio: 0.6,
    baseMode: 'letters',
    markerRegex: /[çğıİöşü]|(\b(ve|bir|bu|ile|tüm|için|olan|her)\b)/i,
    cjkLeakMax: 0.01,
  },
};
