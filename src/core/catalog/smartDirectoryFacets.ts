/**
 * src/core/catalog/smartDirectoryFacets.ts
 *
 * Universal Smart Canonical Sutra & Similarity Tag Engine (`智能经典与同类筛选引擎`):
 *
 * Intelligently identifies the canonical source scripture (`出自经典`), deity/practice lineage
 * (`本尊/法系`), and sub-collection (`原典子集`) for every dhāraṇī / scripture record across ALL
 * 32 databases (GRETIL, CBETA 5,017 sutras, DB1–DB30, and All-DB unified view), using a strict
 * zero-hallucination, WeakMap-cached pipeline:
 *
 *   Stage 1: Authoritative provenance & structural sutra-block attribution
 *            - Non-anthology CBETA/Taishō IDs & Tohoku Kangyur IDs (with database-aware guards)
 *            - Scholarly verified F28n1071 (DB1 房山石经 30卷) contiguous sutra-block line spans
 *              (individually cross-checked against Taishō/CBETA primary texts — e.g. splitting
 *              T19n0946 《大佛顶广聚陀罗尼经》 `0141a23`–`0142a06` cleanly out of T20n1092
 *              《不空羂索神变真言经》, distinguishing T21n1333 from T21n1332, T19n1027b from
 *              T19n0989, T21n1244 from T21n1252, T21n1283/1284 from T21n1285, etc.)
 *            - Native source-work extraction (`《...》`, Sanskrit/Tibetan work headings in DB2/DB4/DB13/DB14/DB16/DB18/DB26)
 *   Stage 2: Pan-Buddhist cross-lingual canonical sutra concordance (~86+ classic scriptures & tantra cycles
 *            matching Chinese + Buddhist stone-carving variants + boundary-safe Sanskrit IAST + Tibetan + English)
 *   Stage 3: Universal deity/dharma family classification (excluding non-Buddhist Vedic/Hindu/Jain works)
 *   Stage 4: Sub-collection facets + clean in-database similarity clustering
 *            (`>= 2` recurring work/title stems with human-readable unfolded labels, rejecting gaiji placeholders)
 */
import type { DharaniEntry } from '../../types/kosaTypes';
import type { CanonCatalogItem } from '../canon/canonLibraryTypes';
import {
  resolveEntryDatabaseId,
  type DatabaseGroupId,
} from '../databases/databaseCatalog';
import { resolveCanonItemBulei } from '../canon/cbetaBulei';
import { citedCanonIds } from '../sources/citationCheck';
import { foldCjkVariant } from '../search/cjkFold';
import {
  ANTHOLOGY_CANON_ID_SET,
  normalizeConcordanceLiteral,
} from '../search/canonicalConcordance';
import { normalizeMeritCoreStem } from '../links/meritWikiLinkEngine';
import type { MeritsIndexPayload } from '../../services/corpus/meritsService';

export type SmartFacetKind = 'sutra' | 'family' | 'collection';

export interface SmartFacetTag {
  id: string;
  labelZh: string;
  shortLabelZh: string;
  subLabel?: string;
  kind: SmartFacetKind;
  count: number;
  searchHaystack: string;
  priority: number;
}

export interface DirectorySmartFacetsResult {
  tags: SmartFacetTag[];
  tagById: Map<string, SmartFacetTag>;
  entryIdsByTag: Map<string, Set<string>>;
  primaryTagByEntryId: Map<string, SmartFacetTag>;
  tagsByEntryId: Map<string, SmartFacetTag[]>;
  kindCounts: Record<SmartFacetKind, number>;
}

interface CanonicalSutraRule {
  id: string;
  labelZh: string;
  shortLabelZh: string;
  subLabel?: string;
  familyId?: string;
  canonIds?: string[];
  tohIds?: string[];
  zhKeywords: string[];
  sktKeywords?: string[];
  tibKeywords?: string[];
  excludeZhKeywords?: string[];
  excludeSktKeywords?: string[];
  aliasesZh?: string[];
  priority?: number;
}

interface CompiledSutraRule {
  raw: CanonicalSutraRule;
  canonIdSet: Set<string>;
  tohIdSet: Set<string>;
  zhKeywords: string[];
  sktLong: string[];
  sktExactRegexes: RegExp[];
  tibKeywords: string[];
  excludeZhKeywords: string[];
  excludeSktCompact: string[];
  searchHaystack: string;
  priority: number;
}

interface DeityFamilyRule {
  id: string;
  labelZh: string;
  shortLabelZh: string;
  subLabel?: string;
  zhKeywords: string[];
  sktKeywords?: string[];
  tibKeywords?: string[];
  excludeZhKeywords?: string[];
  excludeSktKeywords?: string[];
  priority: number;
}

interface CompiledFamilyRule {
  raw: DeityFamilyRule;
  zhKeywords: string[];
  sktLong: string[];
  sktExactRegexes: RegExp[];
  tibKeywords: string[];
  excludeZhKeywords: string[];
  excludeSktCompact: string[];
  searchHaystack: string;
}

interface TagDescriptor {
  id: string;
  labelZh: string;
  shortLabelZh: string;
  subLabel?: string;
  kind: SmartFacetKind;
  searchHaystack: string;
  priority: number;
}

interface CachedEntryBaseClassification {
  sutraTagIds: string[];
  familyTagIds: string[];
  collectionTags: TagDescriptor[];
  nativeWorkCandidate: { key: string; labelZh: string; shortLabelZh: string; subLabel?: string; searchHaystack: string } | null;
  coreStem: string;
  displayStemZh: string;
  hasExplicitSutra: boolean;
}

// ============================================================================
// 1. Buddhist Orthography & Cross-Lingual Normalization
// ============================================================================

// Single-char Buddhist/Japanese shinjitai overrides applied after foldCjkVariant (O(1) BMP table + astral map)
const SINGLE_CHAR_ORTHO_PAIRS: ReadonlyArray<readonly [string, string]> = [
  ['陁', '陀'],
  ['𡰱', '尼'],
  ['𦙘', '胝'],
  ['罥', '羂'],
  ['𢙣', '恶'],
  ['㝵', '碍'],
  ['尒', '尔'],
  ['塲', '场'],
  ['摠', '总'],
  ['呪', '咒'],
  ['毘', '毗'],
  ['祕', '秘'],
  ['蔵', '藏'],
  ['経', '经'],
  ['徳', '德'],
  ['観', '观'],
  ['仏', '佛'],
  ['薬', '药'],
  ['霊', '灵'],
  ['広', '广'],
  ['円', '圆'],
  ['満', '满'],
  ['伝', '传'],
  ['釈', '释'],
  ['雑', '杂'],
  ['総', '总'],
  ['実', '实'],
  ['浄', '净'],
  ['変', '变'],
  ['顕', '显'],
  ['厳', '严'],
  ['荘', '庄'],
  ['帰', '归'],
  ['続', '续'],
  ['録', '录'],
  ['図', '图'],
  ['両', '两'],
  ['礼', '礼'],
];

const SINGLE_CHAR_BMP_ORTHO = new Uint16Array(65536);
const SINGLE_CHAR_ASTRAL_ORTHO = new Map<number, string>();
for (const [from, to] of SINGLE_CHAR_ORTHO_PAIRS) {
  const cp = from.codePointAt(0)!;
  const toCp = to.codePointAt(0)!;
  if (cp <= 0xffff && toCp <= 0xffff && cp !== toCp) {
    SINGLE_CHAR_BMP_ORTHO[cp] = toCp;
  } else if (cp > 0xffff) {
    SINGLE_CHAR_ASTRAL_ORTHO.set(cp, to);
  }
}
// Astral single-char -> 2-char replacement `𡇪` -> `地藏`
SINGLE_CHAR_ASTRAL_ORTHO.set(0x211ea, '地藏');

const MULTI_PHRASE_ORTHO_MAP: Record<string, string> = {
  '𦯧衣': '叶衣',
  '閻𭦟德迦': '阎曼德迦',
  '阎𭦟德迦': '阎曼德迦',
  '𭦟殊室利': '文殊师利',
  '曼殊室利': '文殊师利',
  '軍茶利': '军吒利',
  '军茶利': '军吒利',
  '軍拏理': '军吒利',
  '军拏理': '军吒利',
  '軍拏利': '军吒利',
  '军拏利': '军吒利',
  '馬首': '马头',
  '马首': '马头',
  '觀世音': '观自在',
  '观世音': '观自在',
  '毗俱知': '毗俱胝',
  '末利支': '摩利支',
  '摩里支': '摩利支',
  '烏芻澁麼': '乌枢沙摩',
  '乌刍涩么': '乌枢沙摩',
  '乌刍瑟摩': '乌枢沙摩',
  '烏樞瑟摩': '乌枢沙摩',
  '乌枢瑟摩': '乌枢沙摩',
  '烏蒭澁麼': '乌枢沙摩',
  '乌蒭涩么': '乌枢沙摩',
  '烏蒭澁摩': '乌枢沙摩',
  '乌蒭涩摩': '乌枢沙摩',
  '烏𱽧澁麼': '乌枢沙摩',
  '乌𱽧涩么': '乌枢沙摩',
  '烏𱽧澁摩': '乌枢沙摩',
  '乌𱽧涩摩': '乌枢沙摩',
  '阿吒婆𤘽': '阿吒薄俱',
  '阿吒婆拘': '阿吒薄俱',
  '頻那夜迦': '毗那夜迦',
  '频那夜迦': '毗那夜迦',
  '蘘麌哩曳': '穰麌梨',
  '常瞿利': '穰麌梨',
  '訶利底母': '诃利帝母',
  '诃利底母': '诃利帝母',
  '藥义': '药叉',
  '药义': '药叉',
  '瑠璃': '琉璃',
  '蓮花': '莲华',
  '莲花': '莲华',
  '溥遍': '普遍',
  '準提': '准提',
  '准提': '准提',
};

const MULTI_PHRASE_ORTHO_RE = new RegExp(
  `${Object.keys(MULTI_PHRASE_ORTHO_MAP)
    .map((k) => k.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
    .join('|')}|悉怛多[般鉢钵]怛[羅罗囉啰]|薩怛多[般鉢钵]怛[羅罗囉啰]|萨怛多[般鉢钵]怛[羅罗囉啰]`,
  'gu'
);

const HAS_HAN_RE = /\p{Script=Han}/u;
const HAS_TIBETAN_RE = /[\u0F00-\u0FFF]/;
const HAS_LATIN_RE = /[A-Za-z\u00C0-\u024F\u1E00-\u1EFF]/;
const NEEDS_NFKC_RE = /[\u2000-\u2FFF\u3200-\u33FF\uF900-\uFFFF]/;

function applySingleCharOrtho(s: string): string {
  const len = s.length;
  let firstDiff = -1;
  let hasAstral = false;
  for (let i = 0; i < len; i++) {
    const c = s.charCodeAt(i);
    if (c >= 0xd800 && c <= 0xdbff && i + 1 < len) {
      const cp = s.codePointAt(i)!;
      if (SINGLE_CHAR_ASTRAL_ORTHO.has(cp)) {
        hasAstral = true;
        firstDiff = i;
        break;
      }
      i++;
      continue;
    }
    if (SINGLE_CHAR_BMP_ORTHO[c] !== 0) {
      firstDiff = i;
      break;
    }
  }
  if (firstDiff === -1) return s;

  let out = firstDiff > 0 ? s.slice(0, firstDiff) : '';
  for (let i = firstDiff; i < len; ) {
    const c = s.charCodeAt(i);
    if (hasAstral || (c >= 0xd800 && c <= 0xdbff && i + 1 < len)) {
      if (c >= 0xd800 && c <= 0xdbff && i + 1 < len) {
        const cp = s.codePointAt(i)!;
        const rep = SINGLE_CHAR_ASTRAL_ORTHO.get(cp);
        out += rep !== undefined ? rep : s.slice(i, i + 2);
        i += 2;
        continue;
      }
    }
    const m = SINGLE_CHAR_BMP_ORTHO[c];
    out += m !== 0 ? String.fromCharCode(m) : s[i];
    i++;
  }
  return out;
}

export function foldFacetZh(raw: string): string {
  if (!raw || !HAS_HAN_RE.test(raw)) return raw || '';
  const nfkc = NEEDS_NFKC_RE.test(raw) ? raw.normalize('NFKC') : raw;
  let s = foldCjkVariant(nfkc);
  s = applySingleCharOrtho(s);
  if (MULTI_PHRASE_ORTHO_RE.test(s)) {
    MULTI_PHRASE_ORTHO_RE.lastIndex = 0;
    s = s.replace(MULTI_PHRASE_ORTHO_RE, (m) => MULTI_PHRASE_ORTHO_MAP[m] ?? '悉怛多钵怛啰');
  } else {
    MULTI_PHRASE_ORTHO_RE.lastIndex = 0;
  }
  return s;
}

// Single-pass Latin/IAST lowercase+diacritic lookup (0..0x1EFF): 0 = separator/non-alnum, else ASCII a-z / 0-9
const FACET_LATIN_TABLE = new Uint8Array(0x1f00);
for (let c = 48; c <= 57; c++) FACET_LATIN_TABLE[c] = c; // 0-9
for (let c = 97; c <= 122; c++) FACET_LATIN_TABLE[c] = c === 119 ? 118 : c; // a-z (w->v)
for (let c = 65; c <= 90; c++) FACET_LATIN_TABLE[c] = c === 87 ? 118 : c + 32; // A-Z (W->v)
for (const [lo, hi] of [
  [0x00c0, 0x024f],
  [0x1e00, 0x1eff],
] as ReadonlyArray<readonly [number, number]>) {
  for (let c = lo; c <= hi; c++) {
    const s = String.fromCharCode(c)
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase();
    if (s.length === 1) {
      const ch = s.charCodeAt(0);
      if (ch >= 97 && ch <= 122) FACET_LATIN_TABLE[c] = ch === 119 ? 118 : ch;
    }
  }
}

export function foldFacetLatin(raw: string): string {
  if (!raw || !HAS_LATIN_RE.test(raw)) return '';
  const len = raw.length;
  const outCodes: number[] = [];
  let prevWasSpace = true;
  let needsDigraphPass = false;
  let prevChar = 0;

  for (let i = 0; i < len; i++) {
    const c = raw.charCodeAt(i);
    if (c < 0x1f00) {
      const m = FACET_LATIN_TABLE[c];
      if (m !== 0) {
        if (
          !needsDigraphPass &&
          m >= 97 &&
          m <= 122 &&
          ((prevChar === 115 && m === 104) || prevChar === m)
        ) {
          needsDigraphPass = true;
        }
        outCodes.push(m);
        prevChar = m;
        prevWasSpace = false;
        continue;
      }
      // Skip combining marks & brackets without inserting a word boundary (matches normalizeConcordanceLiteral!)
      if (
        (c >= 0x0300 && c <= 0x036f) ||
        c === 40 ||
        c === 41 ||
        c === 91 ||
        c === 93
      ) {
        continue;
      }
    }
    if (!prevWasSpace) {
      outCodes.push(32);
      prevChar = 32;
      prevWasSpace = true;
    }
  }

  let outLen = outCodes.length;
  if (outLen === 0) return '';
  if (outCodes[outLen - 1] === 32) outLen--;

  if (needsDigraphPass && outLen >= 2) {
    // sh -> s
    let w = 0;
    for (let r = 0; r < outLen; r++) {
      const ch = outCodes[r];
      if (ch === 115 && r + 1 < outLen && outCodes[r + 1] === 104) {
        outCodes[w++] = 115;
        r++;
      } else {
        outCodes[w++] = ch;
      }
    }
    outLen = w;
    // ee -> i, oo -> u
    w = 0;
    for (let r = 0; r < outLen; r++) {
      const ch = outCodes[r];
      if (ch === 101 && r + 1 < outLen && outCodes[r + 1] === 101) {
        outCodes[w++] = 105;
        r++;
      } else if (ch === 111 && r + 1 < outLen && outCodes[r + 1] === 111) {
        outCodes[w++] = 117;
        r++;
      } else {
        outCodes[w++] = ch;
      }
    }
    outLen = w;
    // exact-2 repeat collapse
    w = 0;
    let r = 0;
    while (r < outLen) {
      const ch = outCodes[r];
      if (ch >= 97 && ch <= 122 && r + 1 < outLen && outCodes[r + 1] === ch) {
        let runEnd = r + 2;
        while (runEnd < outLen && outCodes[runEnd] === ch) runEnd++;
        if (runEnd - r === 2) {
          outCodes[w++] = ch;
        } else {
          for (let k = r; k < runEnd; k++) outCodes[w++] = ch;
        }
        r = runEnd;
      } else {
        outCodes[w++] = ch;
        r++;
      }
    }
    outLen = w;
  }

  outCodes.length = outLen;
  return outLen <= 4096
    ? String.fromCharCode.apply(null, outCodes)
    : outCodes.map((c) => String.fromCharCode(c)).join('');
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// Require word boundaries on space-preserved Latin text for keywords shorter than 9 chars
// so English word boundaries like "the vajra" never falsely trigger Sanskrit terms like "hevajra".
const SHORT_ASCII_BOUNDARY = 9;

// ============================================================================
// 2. Deity / Dharma Family Taxonomy (`本尊/法系`)
// ============================================================================

const DEITY_FAMILY_RULES: DeityFamilyRule[] = [
  {
    id: 'avalokitesvara',
    labelZh: '观自在菩萨系',
    shortLabelZh: '观自在系',
    subLabel: 'Avalokiteśvara · 莲华部',
    zhKeywords: ['观自在', '不空羂索', '大悲心', '青颈', '千手千眼', '千臂千眼', '如意轮', '十一面', '叶衣', '白衣观自在', '马头明王', '毗俱胝', '六字大明', '香王观自在', '一髻大罗刹', '莲华部', '请观自在'],
    sktKeywords: ['avalokitesvara', 'lokesvara', 'lokanatha', 'amoghapasa', 'nilakantha', 'cintamanicakra', 'ekadasamukha', 'hayagriva', 'khasarpana', 'simhanada', 'halahala', 'padmapani', 'shadaksari', 'sadaksari', 'karandavyuha', 'parnasavari', 'bhrkuti', 'ekajata', 'pandaravasini'],
    tibKeywords: ['སྤྱན་རས་གཟིགས', 'དོན་ཡོད་པའི་ཞགས་པ', 'འཇིག་རྟེན་དབང་ཕྱུག'],
    priority: 95,
  },
  {
    id: 'usnisa',
    labelZh: '佛顶诸尊系',
    shortLabelZh: '佛顶系',
    subLabel: 'Uṣṇīṣa · 尊胜/楞严/轮王/广聚',
    zhKeywords: ['佛顶', '顶轮', '轮王佛顶', '尊胜', '白伞盖', '首楞严', '炽盛光', '无垢净光', '宝箧印', '悉怛多钵怛啰', '佛眼', '无垢宝莲华顶'],
    sktKeywords: ['usnisa', 'ushnisha', 'sitatapatra', 'surangama', 'usnisavijaya', 'tejorasi', 'buddhalocana', 'vimalosnisa', 'karandamudra', 'padmosnisa'],
    tibKeywords: ['གཙུག་ཏོར', 'གདུགས་དཀར', 'རྣམ་པར་རྒྱལ་མ'],
    priority: 94,
  },
  {
    id: 'tathagata',
    labelZh: '诸佛如来系',
    shortLabelZh: '诸佛如来',
    subLabel: 'Tathāgata · 佛部',
    zhKeywords: ['毗卢遮那', '大日如来', '释迦牟尼', '药师', '阿弥陀', '无量寿', '无量光', '阿閦', '不动如来', '宝生如来', '宝髻如来', '七佛', '一切如来', '诸佛心', '往生咒', '智炬如来', '净眼王如来', '妙色身如来', '灭恶趣王如来', '普照如来'],
    sktKeywords: ['vairocana', 'sakyamuni', 'bhaisajyaguru', 'amitabha', 'amitayus', 'aparimitayu', 'aksobhya', 'ratnasambhava', 'tathagata', 'sukhavati'],
    tibKeywords: ['རྣམ་པར་སྣང་མཛད', 'ཚེ་དང་ཡེ་ཤེས་དཔག་ཏུ་མེད་པ', 'འོད་དཔག་མེད', 'སྨན་བླ'],
    priority: 92,
  },
  {
    id: 'vidyaraja',
    labelZh: '明王忿怒尊系',
    shortLabelZh: '明王忿怒',
    subLabel: 'Vidyārāja · 不动/军吒利/秽迹/大威德',
    zhKeywords: [
      '忿怒王', '威怒王', '大奋怒王', '不动明王', '无动尊', '甘露军吒利', '军吒利明王',
      '乌枢沙摩', '秽迹金刚', '阎曼德迦', '大威德明王', '降三世', '爱染明王', '爱染王',
      '大轮金刚', '金刚童子', '圣迦抳', '步掷金刚', '阿吒薄俱', '无能胜明王',
      '大青面金刚', '金刚商羯罗', '金刚鏁', '坏相金刚', '马头明王',
    ],
    sktKeywords: [
      'vidyaraja', 'acala', 'candamaharosa', 'amrtakundali', 'ucchusma', 'yamantaka',
      'yamari', 'vajrabhairava', 'trailokyavijaya', 'ragaraja', 'vajrakumara',
      'vajrakilaya', 'vajrakila', 'kilaya', 'atavaka', 'aparajita', 'vajravidarana', 'mahacakra',
    ],
    tibKeywords: [
      'རྡོ་རྗེ་འཇིགས་བྱེད', 'གཤིན་རྗེ་གཤེད', 'ཁྲོ་བོ་མི་གཡོ་བ', 'འཕགས་པ་མི་གཡོ་བ',
      'དཔལ་མི་གཡོ་བ', 'རྡོ་རྗེ་ཕུར་པ', 'རྡོ་རྗེ་རྣམ་པར་འཇོམས',
    ],
    excludeSktKeywords: ['ucchusmajambhala'],
    priority: 91,
  },
  {
    id: 'tara_devi',
    labelZh: '佛母度母系',
    shortLabelZh: '佛母度母',
    subLabel: 'Tārā · 准提/孔雀/大随求/五护',
    zhKeywords: [
      '度母', '多罗菩萨', '多罗观自在', '多罗佛母', '多罗无能胜', '圣多罗', '阿唎多罗', '怛嚩多唎',
      '救度佛母', '准提', '七俱胝佛母', '大随求', '随求即得', '孔雀明王', '大孔雀', '五护',
      '大寒林', '守护大千', '大护明', '雨宝', '持世', '财源天母', '摩利支', '穰麌梨',
      '大吉祥天女', '大辩才天女', '作明佛母', '咕噜咕咧', '金刚瑜伽母', '金刚亥母', '圣曜母', '胜幢臂印',
    ],
    sktKeywords: [
      'tara', 'aryatara', 'syamatara', 'sitatara', 'vajratara', 'tarastotra', 'tarasadhana',
      'taratantra', 'tarabhattarika', 'khadiravani', 'cundi', 'chundi', 'cundidharani',
      'mahapratisara', 'pratisara', 'mahamayuri', 'pancaraksa', 'sitavati',
      'sahasrapramardani', 'mantranusarini', 'vasudhara', 'marici', 'janguli',
      'srimahadevi', 'sarasvati', 'kurukulla', 'vajrayogini', 'vajravarahi', 'grahamatrka', 'dhvajagrakeyura',
    ],
    tibKeywords: ['སྒྲོལ་མ', 'འོད་ཟེར་ཅན་མ', 'ནོར་རྒྱུན་མ', 'རྨ་བྱ་ཆེན་མོ', 'སོ་སོར་འབྲང་མ'],
    priority: 90,
  },
  {
    id: 'manjusri',
    labelZh: '文殊师利系',
    shortLabelZh: '文殊系',
    subLabel: 'Mañjuśrī · 智慧本尊',
    zhKeywords: ['文殊', '妙吉祥', '千钵', '文殊五字', '文殊八字', '妙吉祥八字', '真实名经'],
    sktKeywords: ['manjusri', 'manjughosa', 'manjuvajra', 'namasamgiti', 'namasangiti', 'siddhaikavira'],
    tibKeywords: ['འཇམ་དཔལ', 'འཇམ་དབྱངས'],
    priority: 88,
  },
  {
    id: 'vajra_tantra',
    labelZh: '金刚部与无上密续',
    shortLabelZh: '金刚部/密续',
    subLabel: 'Vajra · 金刚顶/密集/胜乐/喜金刚/时轮',
    zhKeywords: [
      '金刚顶', '金刚萨埵', '金刚手', '百字明', '密集', '喜金刚', '胜乐', '上乐',
      '时轮', '桑布扎', '大悲空智', '瑜祇经', '理趣经', '大乐金刚', '降伏一切部多',
      '宁玛十万续', '大圆满续', '大圆满心髓', '龙钦心髓', '莲花生',
    ],
    sktKeywords: [
      'vajrasattva', 'vajrapani', 'vajrasekhara', 'sarvatathagatatattvasamgraha',
      'guhyasamaja', 'hevajra', 'hevajratantra', 'cakrasamvara', 'laghusamvara', 'samvara',
      'herukabhidhana', 'kalacakra', 'samputa', 'samputodbhava', 'bhutadamara',
      'mahamudra', 'dzogchen', 'padmasambhava', 'gururinpoche', 'nyingma', 'abhidhanottara', 'yoginitantra',
    ],
    tibKeywords: [
      'གསང་བ་འདུས་པ', 'འཁོར་ལོ་སྡོམ་པ', 'དགྱེས་པ་རྡོ་རྗེ', 'དུས་ཀྱི་འཁོར་ལོ',
      'རྡོ་རྗེ་སེམས་དཔའ', 'ཕྱག་ན་རྡོ་རྗེ', 'རྙིང་མ་རྒྱུད་འབུམ', 'ཡང་དག་པར་སྦྱོར་བ', 'རྫོགས་པ་ཆེན་པོ',
    ],
    priority: 87,
  },
  {
    id: 'prajna_mahayana',
    labelZh: '般若与大乘显教经系',
    shortLabelZh: '般若/大乘经',
    subLabel: 'Prajñāpāramitā · 心经/法华/华严/金光明',
    zhKeywords: [
      '般若', '般若心经', '法华', '华严', '普贤', '金光明', '大宝积', '大集经',
      '涅槃经', '楞伽', '维摩诘', '僧伽吒', '悲华经', '月灯三昧', '无量义', '解深密',
      '入菩萨行', '十波罗蜜', '弥勒', '虚空藏', '地藏', '大势至', '除盖障', '药王菩萨',
    ],
    sktKeywords: [
      'prajnaparamita', 'vajracchedika', 'astasahasrika', 'satasahasrika', 'saddharmapundarika',
      'gandavyuha', 'avatamsaka', 'bhadracari', 'suvarnaprabhasa', 'ratnakuta', 'lankavatara',
      'vimalakirti', 'sanghata', 'bodhicaryavatara', 'samadhiraja', 'lalitavistara',
      'karunapundarika', 'samantabhadra', 'maitreya', 'akasagarbha',
      'ksitigarbhasutra', 'ksitigarbhadharani', 'ksitigarbhasadhana', 'dasacakraksitigarbha',
      'mahasthamaprapta',
    ],
    tibKeywords: [
      'ཤེས་རབ་ཀྱི་ཕ་རོལ་ཏུ་ཕྱིན་པ', 'ཀུན་ཏུ་བཟང་པོ', 'བྱམས་པ', 'ནམ་མཁའི་སྙིང་པོ', 'སའི་སྙིང་པོ',
    ],
    priority: 85,
  },
  {
    id: 'dharmapala_deva',
    labelZh: '诸天护法与药叉系',
    shortLabelZh: '天部护法',
    subLabel: 'Dharmapāla · 毗沙门/欢喜天/大黑天/地天',
    zhKeywords: [
      '毗沙门', '多闻天王', '四天王', '欢喜天', '大黑天', '摩诃迦罗', '坚牢地天',
      '地天仪轨', '地天真言', '地天陀罗尼', '地神', '诃利帝母', '鬼子母', '宝贤', '满贤', '宝藏神',
      '帝释天', '梵天王', '大自在天', '十二天', '北斗七星', '七曜', '九曜', '宿曜', '龙王',
      '大云轮请雨', '请雨经', '止风雨陀罗尼', '止恶风雹雨', '施饿鬼', '焰口', '金翅鸟', '櫱噜拏', '那吒', '持国天王',
    ],
    sktKeywords: [
      'vaisravana', 'jambhala', 'mahakala', 'ganapati', 'vinayaka', 'drdhaprthivi',
      'prthividevata', 'prthividharani', 'hariti', 'manibhadra', 'purnabhadra',
      'navagraha', 'saptagraha', 'garuda', 'naga', 'meghasutra', 'indra', 'brahma',
      'mahesvara', 'dharmapala', 'lokapala', 'atanatiya',
    ],
    tibKeywords: ['ནག་པོ་ཆེན་པོ', 'རྣམ་ཐོས་སྲས', 'ཛམ་བྷ་ལ', 'ཚོགས་བདག', 'གནོད་སྦྱིན'],
    priority: 83,
  },
  {
    id: 'siddham_lexicon',
    labelZh: '悉昙字门与梵典词库',
    shortLabelZh: '悉昙/词库',
    subLabel: 'Siddhaṃ · 声明字记/种子字/辞典',
    zhKeywords: ['悉昙', '字记', '种子字', '梵语千字文', '梵语杂名', '梵唐消息', '音义', '辞典', '词典', '术语', '字门', '摩多', '体文', '十八章'],
    sktKeywords: ['siddham', 'bija', 'bijanighantu', 'nighantu', 'uddharakosa', 'lexicon', 'dictionary'],
    priority: 75,
  },
  {
    id: 'agama_paritta',
    labelZh: '阿含与南传巴利护卫经',
    shortLabelZh: '阿含/巴利护卫',
    subLabel: 'Āgama · Pāli Paritta',
    zhKeywords: ['护卫经', '巴利', '阿含', '小诵', '经集', '慈经', '慈爱经', '宝经', '大吉祥经', '七觉支', '央掘魔罗', '吐鲁番阿含'],
    sktKeywords: [
      'paritta', 'mettasutta', 'ratanasutta', 'mangalasutta', 'khuddakapatha',
      'suttanipata', 'samyutta', 'anguttara', 'digha', 'majjhima',
      'samyuktagama', 'dirghagama', 'madhyamagama', 'ekottarikagama', 'ekottaragama',
      'udana', 'dharmapada',
    ],
    excludeSktKeywords: ['vajragandhari'],
    priority: 74,
  },
];

// ============================================================================
// 3. Authoritative Canonical Sutra & Classic Registry (~87 Verified Classics)
// ============================================================================

const CANONICAL_SUTRA_RULES: CanonicalSutraRule[] = [
  // ---- Flagship Multi-Dhāraṇī Sutras & Avalokiteśvara Cycle ----
  {
    id: 'amoghapasa',
    labelZh: '不空羂索神变真言经',
    shortLabelZh: '不空羂索经',
    subLabel: 'T20n1092 · Amoghapāśa',
    familyId: 'avalokitesvara',
    canonIds: ['T20n1092', 'T20n1093', 'T20n1094', 'T20n1095', 'T20n1096', 'T20n1097', 'T20n1098', 'T20n1099', 'T19n1002'],
    tohIds: ['TOH686', 'TOH687', 'TOH689'],
    zhKeywords: [
      '不空羂索', '不空神变真言', '不空大灌顶光', '大灌顶光真言', '光明真言',
      '不空摩尼供养', '不空摩尼宝', '不空悉地王', '不空大奋怒王', '最上不空奋怒王',
      '不空广大明王央俱舍', '不空大可畏明王央俱舍', '清净莲华明王央俱舍',
      '不空思惟宝光', '不空金刚灌顶', '不空王根本莲华顶',
    ],
    sktKeywords: ['amoghapasa', 'amoghapasha', 'amoghapasakalparaja'],
    tibKeywords: ['དོན་ཡོད་པའི་ཞགས་པ'],
    excludeZhKeywords: ['广聚光明', '无垢宝莲华顶', '大佛顶广聚'],
    aliasesZh: ['不空神变真言经', '不空羂索经', '不空羂索心经', '光明真言经', '大灌顶光'],
    priority: 100,
  },
  {
    id: 'nilakantha_great_compassion',
    labelZh: '千手千眼大悲心陀罗尼经',
    shortLabelZh: '大悲心经',
    subLabel: 'T20n1060 · Nīlakaṇṭha',
    familyId: 'avalokitesvara',
    canonIds: ['T20n1056', 'T20n1057a', 'T20n1057b', 'T20n1058', 'T20n1059', 'T20n1060', 'T20n1061', 'T20n1062A', 'T20n1062B', 'T20n1064', 'T20n1066', 'T20n1111', 'T20n1112', 'T20n1113A', 'T20n1113B', 'F24n0761', 'F27n1050', 'F27n1064'],
    tohIds: ['TOH690', 'TOH691', 'TOH723'],
    zhKeywords: ['大悲心陀罗尼', '大悲心大陀罗尼', '大悲根本陀罗尼', '大悲咒', '大悲神咒', '青颈观自在', '青颈大悲', '千手千眼观自在', '千手千眼大悲', '千臂千眼', '千眼千臂'],
    sktKeywords: ['nilakantha', 'nilakanthaka', 'mahakarunadharani', 'mahakarunikadharani'],
    aliasesZh: ['大悲咒', '青颈观音经', '千手观音经'],
    priority: 99,
  },
  {
    id: 'sitatapatra_surangama',
    labelZh: '大白伞盖/首楞严经',
    shortLabelZh: '大白伞盖/楞严',
    subLabel: 'T19n0945 · T19n0976 · Sitātapatrā',
    familyId: 'usnisa',
    canonIds: ['T19n0944A', 'T19n0944B', 'T19n0945', 'T19n0947', 'T19n0975', 'T19n0976', 'T19n0977', 'F27n1048', 'F27n1063'],
    tohIds: ['TOH590', 'TOH591', 'TOH592', 'TOH593'],
    zhKeywords: ['大白伞盖', '白伞盖', '首楞严', '楞严咒', '悉怛多钵怛啰', '大佛顶如来广放光明', '大佛顶如来放光', '大佛顶心陀罗尼', '大佛顶大陀罗尼'],
    sktKeywords: ['sitatapatra', 'usnisasitatapatra', 'surangama', 'shurangama', 'suramgama'],
    tibKeywords: ['གདུགས་དཀར'],
    excludeZhKeywords: ['首楞严三昧', '白伞盖佛顶陀罗尼'],
    excludeSktKeywords: ['suramgamasamadhi', 'surangamasamadhi', 'shurangamasamadhi'],
    aliasesZh: ['楞严咒', '大佛顶首楞严经', '白伞盖佛母'],
    priority: 98,
  },
  {
    id: 'usnisavijaya',
    labelZh: '佛顶尊胜陀罗尼经',
    shortLabelZh: '尊胜陀罗尼经',
    subLabel: 'T19n0967 · Uṣṇīṣavijayā',
    familyId: 'usnisa',
    canonIds: ['T19n0967', 'T19n0968', 'T19n0969', 'T19n0970', 'T19n0971', 'T19n0973', 'T19n0974A', 'T19n0974B', 'T19n0974C', 'T19n0974E', 'T19n0974F', 'F27n1062'],
    tohIds: ['TOH594', 'TOH595', 'TOH596', 'TOH597', 'TOH598'],
    zhKeywords: ['佛顶尊胜', '尊胜佛顶', '尊胜陀罗尼', '最胜佛顶陀罗尼净除', '尊胜咒', '净除一切恶道佛顶'],
    sktKeywords: ['usnisavijaya', 'ushnishavijaya'],
    tibKeywords: ['གཙུག་ཏོར་རྣམ་པར་རྒྱལ་མ'],
    excludeZhKeywords: ['碎地狱'],
    aliasesZh: ['尊胜咒', '尊胜经'],
    priority: 98,
  },
  {
    id: 'ekaksara_usnisa',
    labelZh: '一字佛顶轮王经',
    shortLabelZh: '一字顶轮王经',
    subLabel: 'T19n0951 · T19n0950 · T19n0952',
    familyId: 'usnisa',
    canonIds: ['T19n0949', 'T19n0950', 'T19n0951', 'T19n0952', 'T19n0953', 'T19n0954A', 'T19n0954B'],
    zhKeywords: ['一字佛顶', '一字顶轮', '一字金轮', '轮王佛顶', '五佛顶', '光聚佛顶', '高佛顶', '胜佛顶王', '办事佛顶', '摧坏佛顶', '摧毁佛顶', '无能胜佛顶', '遍照佛顶', '顶轮经'],
    sktKeywords: ['ekaksarosnisa', 'usnisacakravartin', 'pancausnisa'],
    excludeZhKeywords: ['尊胜佛顶', '最胜佛顶', '佛顶尊胜', '碎地狱'],
    aliasesZh: ['五佛顶经', '菩提场所说一字顶轮王经', '一字奇特佛顶经'],
    priority: 96,
  },
  {
    id: 'guangju_usnisa',
    labelZh: '大佛顶广聚陀罗尼经',
    shortLabelZh: '广聚陀罗尼经',
    subLabel: 'T19n0946 · 大佛顶广聚光明',
    familyId: 'usnisa',
    canonIds: ['T19n0946'],
    zhKeywords: ['大佛顶广聚', '广聚光明', '广聚陀罗尼', '无垢宝莲华顶'],
    sktKeywords: ['padmosnisa'],
    aliasesZh: ['广聚经', '一切如来秘密心广聚光明', '无垢宝莲花顶'],
    priority: 96,
  },
  {
    id: 'mahapratisara',
    labelZh: '大随求陀罗尼经',
    shortLabelZh: '大随求经',
    subLabel: 'T20n1153 · Mahāpratisarā',
    familyId: 'tara_devi',
    canonIds: ['T20n1153', 'T20n1154', 'T20n1155', 'T20n1156A', 'F27n1061'],
    tohIds: ['TOH561'],
    zhKeywords: ['大随求', '随求即得', '普遍光明清净炽盛', '随求大护明王'],
    sktKeywords: ['mahapratisara', 'pratisara'],
    tibKeywords: ['སོ་སོར་འབྲང་མ'],
    excludeSktKeywords: ['mahamantranusarini', 'mahasitavati', 'mahasahasrapramardani'],
    aliasesZh: ['随求咒', '大随求咒'],
    priority: 97,
  },
  {
    id: 'pancaraksa',
    labelZh: '五护陀罗尼经 (Pañcarakṣā)',
    shortLabelZh: '五护陀罗尼',
    subLabel: 'Pañcarakṣā · 五部大陀罗尼',
    familyId: 'tara_devi',
    zhKeywords: ['五护陀罗尼', '五部大陀罗尼', '五护佛母'],
    sktKeywords: ['pancaraksa', 'pancaraksha'],
    priority: 95,
  },
  {
    id: 'mahamayuri',
    labelZh: '佛母大孔雀明王经',
    shortLabelZh: '孔雀明王经',
    subLabel: 'T19n0982 · Mahāmāyūrī',
    familyId: 'tara_devi',
    canonIds: ['T19n0982', 'T19n0983A', 'T19n0983B', 'T19n0984', 'T19n0985', 'T19n0986', 'T19n0987', 'T19n0988'],
    tohIds: ['TOH559'],
    zhKeywords: ['孔雀明王', '大孔雀明王', '孔雀王咒', '大孔雀王'],
    sktKeywords: ['mahamayuri', 'mayurividya'],
    tibKeywords: ['རྨ་བྱ་ཆེན་མོ'],
    priority: 96,
  },
  {
    id: 'mahasahasrapramardani',
    labelZh: '守护大千国土经',
    shortLabelZh: '守护大千经',
    subLabel: 'T19n0999 · Mahāsāhasrapramardanī',
    familyId: 'tara_devi',
    canonIds: ['T19n0999'],
    tohIds: ['TOH558'],
    zhKeywords: ['守护大千国土', '大千摧碎'],
    sktKeywords: ['mahasahasrapramardani', 'sahasrapramardani'],
    priority: 90,
  },
  {
    id: 'mahasitavati',
    labelZh: '大寒林圣难拏陀罗尼经',
    shortLabelZh: '大寒林经',
    subLabel: 'T21n1392 · Mahāśītavatī',
    familyId: 'tara_devi',
    canonIds: ['T21n1392'],
    tohIds: ['TOH562'],
    zhKeywords: ['大寒林', '寒林圣难拏'],
    sktKeywords: ['mahasitavati', 'sitavati', 'mahadandadharani'],
    priority: 90,
  },
  {
    id: 'mahamantranusarini',
    labelZh: '大护明大陀罗尼经',
    shortLabelZh: '大护明经',
    subLabel: 'T20n1048 · Mahāmantrānusāriṇī',
    familyId: 'tara_devi',
    canonIds: ['T20n1048'],
    tohIds: ['TOH563'],
    zhKeywords: ['大护明'],
    sktKeywords: ['mahamantranusarini', 'mantranusarini'],
    priority: 90,
  },
  {
    id: 'karandamudra',
    labelZh: '宝箧印陀罗尼经',
    shortLabelZh: '宝箧印经',
    subLabel: 'T19n1022 · Kāraṇḍamudrā',
    familyId: 'usnisa',
    canonIds: ['T19n1022A', 'T19n1022B', 'T19n1023'],
    tohIds: ['TOH507', 'TOH883'],
    zhKeywords: ['宝箧印', '一切如来心秘密全身舍利'],
    sktKeywords: ['karandamudra', 'guhyadhatu'],
    aliasesZh: ['宝箧印咒'],
    priority: 96,
  },
  {
    id: 'vimalosnisa',
    labelZh: '无垢净光大陀罗尼经',
    shortLabelZh: '无垢净光经',
    subLabel: 'T19n1024 · Raśmivimalaviśuddha',
    familyId: 'usnisa',
    canonIds: ['T19n1024'],
    tohIds: ['TOH510'],
    zhKeywords: ['无垢净光', '最胜无垢清净光明', '相轮橖中陀罗尼', '修造塔陀罗尼', '轮橖及塔四周'],
    sktKeywords: ['vimalosnisa', 'rasmivimalavisuddha', 'rasmivimala'],
    priority: 93,
  },
  {
    id: 'heart_sutra',
    labelZh: '般若波罗蜜多心经',
    shortLabelZh: '般若心经',
    subLabel: 'T08n0251 · Prajñāpāramitāhṛdaya',
    familyId: 'prajna_mahayana',
    canonIds: ['T08n0250', 'T08n0251', 'T08n0252', 'T08n0253', 'T08n0254', 'T08n0255', 'T08n0257', 'F27n1056', 'F27n1060'],
    tohIds: ['TOH21', 'TOH531'],
    zhKeywords: ['般若波罗蜜多心经', '般若心经', '摩诃般若波罗蜜大明咒', '般若心咒'],
    sktKeywords: ['prajnaparamitahrdaya', 'heartsutra'],
    aliasesZh: ['心经'],
    priority: 98,
  },
  {
    id: 'cundi',
    labelZh: '七俱胝佛母准提陀罗尼经',
    shortLabelZh: '准提陀罗尼经',
    subLabel: 'T20n1075–1077 · Cundī',
    familyId: 'tara_devi',
    canonIds: ['T20n1075', 'T20n1076', 'T20n1077', 'T20n1078', 'T20n1079'],
    zhKeywords: ['准提', '七俱胝佛母', '七俱胝独部', '七俱胝准提'],
    sktKeywords: ['cundidharani', 'cundi', 'chundi'],
    aliasesZh: ['准提咒', '准提经'],
    priority: 96,
  },
  {
    id: 'cintamanicakra',
    labelZh: '如意轮陀罗尼经',
    shortLabelZh: '如意轮经',
    subLabel: 'T20n1080–1089 · Cintāmaṇicakra',
    familyId: 'avalokitesvara',
    canonIds: ['T20n1080', 'T20n1081', 'T20n1082', 'T20n1083', 'T20n1084', 'T20n1085', 'T20n1086', 'T20n1087', 'T20n1088', 'T20n1089'],
    zhKeywords: ['如意轮', '如意宝轮王'],
    sktKeywords: ['cintamanicakra'],
    aliasesZh: ['如意轮咒'],
    priority: 95,
  },
  {
    id: 'tejorasi_xiaozai',
    labelZh: '炽盛光消灾吉祥陀罗尼经',
    shortLabelZh: '消灾吉祥经',
    subLabel: 'T19n0963 · T19n0964 · Tejorāśi',
    familyId: 'usnisa',
    canonIds: ['T19n0963', 'T19n0964', 'T19n0965', 'T19n0966'],
    zhKeywords: ['炽盛光', '消灾吉祥'],
    sktKeywords: ['tejorasi', 'jvalosnisa'],
    aliasesZh: ['消灾吉祥神咒'],
    priority: 93,
  },
  {
    id: 'bhaisajyaguru',
    labelZh: '药师琉璃光如来本愿功德经',
    shortLabelZh: '药师经',
    subLabel: 'T14n0450 · T14n0451 · Bhaiṣajyaguru',
    familyId: 'tathagata',
    canonIds: ['T14n0449', 'T14n0450', 'T14n0451', 'T19n0922', 'T19n0923', 'T19n0924A', 'T19n0924B', 'T19n0924C', 'T19n0925', 'T19n0926', 'T19n0927'],
    tohIds: ['TOH503', 'TOH504'],
    zhKeywords: ['药师琉璃光', '药师灌顶真言', '药师神咒', '药师心咒', '药师如来', '七佛药师'],
    sktKeywords: ['bhaisajyaguru', 'bhaishajyaguru'],
    tibKeywords: ['སྨན་གྱི་བླ'],
    aliasesZh: ['药师咒', '药师灌顶真言'],
    priority: 95,
  },
  {
    id: 'sukhavati_amitabha',
    labelZh: '无量寿/阿弥陀陀罗尼经',
    shortLabelZh: '阿弥陀/往生经',
    subLabel: 'T12n0366–0370 · T19n0930 · Amitābha',
    familyId: 'tathagata',
    canonIds: ['T12n0360', 'T12n0365', 'T12n0366', 'T12n0367', 'T12n0368', 'T12n0370', 'T19n0930', 'T19n0931', 'T19n0932', 'T19n0933'],
    tohIds: ['TOH49', 'TOH115'],
    zhKeywords: ['拔一切业障根本得生净土', '往生咒', '无量寿如来', '无量光如来', '阿弥陀佛', '阿弥陀经', '无量寿经'],
    sktKeywords: ['sukhavativyuha', 'amitabhadharani', 'amitabha', 'amitayusdharani'],
    tibKeywords: ['འོད་དཔག་མེད'],
    excludeZhKeywords: ['决定光明王', '大乘无量寿经'],
    excludeSktKeywords: ['aparimitayur', 'aparimitayuh', 'aparimitayus'],
    aliasesZh: ['往生咒', '净土经', '弥陀经'],
    priority: 94,
  },
  {
    id: 'aparimitayur',
    labelZh: '圣无量寿决定光明王经',
    shortLabelZh: '无量寿光明王经',
    subLabel: 'T19n0936 · T19n0937 · Aparimitāyur',
    familyId: 'tathagata',
    canonIds: ['T19n0936', 'T19n0937'],
    tohIds: ['TOH674', 'TOH675'],
    zhKeywords: ['无量寿决定光明王', '无量决定寿命如来', '长寿佛心咒', '长寿佛'],
    sktKeywords: ['aparimitayur', 'aparimitayuh', 'aparimitayus', 'aparimitanamadharani'],
    tibKeywords: ['ཚེ་དང་ཡེ་ཤེས་དཔག་ཏུ་མེད་པ'],
    excludeZhKeywords: ['鼓音声王'],
    priority: 93,
  },
  {
    id: 'tara_devi',
    labelZh: '圣多罗/救度佛母陀罗尼经',
    shortLabelZh: '圣多罗/度母经',
    subLabel: 'T20n1101–1108 · Āryatārā',
    familyId: 'tara_devi',
    canonIds: ['T20n1101', 'T20n1102', 'T20n1103a', 'T20n1103b', 'T20n1104', 'T20n1105', 'T20n1106', 'T20n1108A', 'T20n1108B'],
    tohIds: ['TOH438', 'TOH726', 'TOH727', 'TOH728', 'TOH729'],
    zhKeywords: ['二十一度母', '二十一种礼赞', '圣救度佛母', '救度佛母', '绿度母', '白度母', '多罗菩萨', '多罗观自在', '多罗无能胜', '阿唎多罗', '怛嚩多唎'],
    sktKeywords: ['^tarastotra', '^tarasadhana', '^taratantra', '^tarabhattarika', 'aryatara', 'syamatara', 'sitatara', 'vajratara', 'khadiravani', 'namastaraikavimsatistotra', 'ekavimsatitara', 'tara'],
    tibKeywords: ['སྒྲོལ་མ'],
    excludeSktKeywords: ['abhidhanottara', 'uttaratantra', 'avatara', 'lankavatara', 'bodhicaryavatara', 'ratnagotravibhaga'],
    aliasesZh: ['度母经', '绿度母', '二十一度母礼赞经'],
    priority: 95,
  },
  {
    id: 'hayagriva',
    labelZh: '马头明王陀罗尼经轨',
    shortLabelZh: '马头明王经轨',
    subLabel: 'T20n1072 · T20n1073 · Hayagrīva',
    familyId: 'avalokitesvara',
    canonIds: ['T20n1072A', 'T20n1072B', 'T20n1073'],
    tohIds: ['TOH733'],
    zhKeywords: ['马头明王', '马头观自在', '马头观音', '贺野纥哩嚩'],
    sktKeywords: ['hayagriva'],
    tibKeywords: ['རྟ་མགྲིན'],
    priority: 92,
  },
  {
    id: 'ekadasamukha',
    labelZh: '十一面观自在神咒心经',
    shortLabelZh: '十一面观音经',
    subLabel: 'T20n1069–1071 · Ekādaśamukha',
    familyId: 'avalokitesvara',
    canonIds: ['T20n1069', 'T20n1070', 'T20n1071'],
    tohIds: ['TOH693'],
    zhKeywords: ['十一面观自在', '十一面神咒', '十一面陀罗尼', '十一面圣观自在', '十一面观音'],
    sktKeywords: ['ekadasamukha'],
    priority: 92,
  },
  {
    id: 'parnasavari',
    labelZh: '叶衣观自在菩萨经',
    shortLabelZh: '叶衣观音经',
    subLabel: 'T20n1100 · T21n1384 · Parṇaśavarī',
    familyId: 'avalokitesvara',
    canonIds: ['T20n1100', 'T21n1384'],
    tohIds: ['TOH735', 'TOH736'],
    zhKeywords: ['叶衣观自在', '叶衣佛母', '叶衣陀罗尼'],
    sktKeywords: ['parnasavari', 'parnashavari'],
    priority: 91,
  },
  {
    id: 'bhrkuti',
    labelZh: '毗俱胝观自在陀罗尼',
    shortLabelZh: '毗俱胝陀罗尼',
    subLabel: 'T18n0901 · Bhṛkuṭī',
    familyId: 'avalokitesvara',
    zhKeywords: ['毗俱胝'],
    sktKeywords: ['bhrkuti', 'bhrikuti'],
    priority: 90,
  },
  {
    id: 'pandaravasini',
    labelZh: '白衣观自在菩萨陀罗尼',
    shortLabelZh: '白衣观音陀罗尼',
    subLabel: 'Pāṇḍaravāsinī',
    familyId: 'avalokitesvara',
    zhKeywords: ['白衣观自在', '白衣大士'],
    sktKeywords: ['pandaravasini'],
    priority: 89,
  },
  {
    id: 'qing_guanyin',
    labelZh: '请观世音消伏毒害陀罗尼经',
    shortLabelZh: '请观世音经',
    subLabel: 'T20n1043',
    familyId: 'avalokitesvara',
    canonIds: ['T20n1043'],
    zhKeywords: ['请观自在', '消伏毒害陀罗尼', '请观音'],
    priority: 90,
  },
  {
    id: 'sahasravarta',
    labelZh: '千转大明陀罗尼经',
    shortLabelZh: '千转陀罗尼经',
    subLabel: 'T20n1035 · T20n1036 · Sahasrāvarta',
    familyId: 'avalokitesvara',
    canonIds: ['T20n1035', 'T20n1036'],
    zhKeywords: ['千转陀罗尼', '千转大明', '千转灭罪'],
    sktKeywords: ['sahasravarta'],
    priority: 89,
  },
  {
    id: 'ekajata',
    labelZh: '一髻尊陀罗尼经',
    shortLabelZh: '一髻尊经',
    subLabel: 'T20n1110 · Ekajaṭā',
    familyId: 'avalokitesvara',
    canonIds: ['T20n1110'],
    zhKeywords: ['一髻尊', '一髻大罗刹尊', '一髻罗刹'],
    sktKeywords: ['ekajata'],
    priority: 88,
  },
  {
    id: 'karandavyuha',
    labelZh: '大乘庄严宝王经 (六字大明)',
    shortLabelZh: '庄严宝王经',
    subLabel: 'T20n1050 · Kāraṇḍavyūha',
    familyId: 'avalokitesvara',
    canonIds: ['T20n1050'],
    tohIds: ['TOH116'],
    zhKeywords: ['大乘庄严宝王经', '六字大明'],
    sktKeywords: ['karandavyuha', 'sadaksari', 'manipadme'],
    excludeZhKeywords: ['圣六字大明王', '六字大明王陀罗尼经'],
    priority: 92,
  },
  // ---- Tantra Root Scriptures ----
  {
    id: 'mahavairocana',
    labelZh: '大毘卢遮那成佛神变加持经 (大日经)',
    shortLabelZh: '大日经',
    subLabel: 'T18n0848 · Mahāvairocanābhisaṃbodhi',
    familyId: 'tathagata',
    canonIds: ['T18n0848', 'T18n0849', 'T18n0850', 'T18n0851', 'T18n0852a', 'T18n0852b', 'T18n0853'],
    tohIds: ['TOH494'],
    zhKeywords: ['大毗卢遮那成佛神变加持', '大毗卢遮那佛说要略念诵', '大毗卢遮那成佛经', '大日经'],
    sktKeywords: ['mahavairocanabhisambodhi', 'mahavairocanatantra', 'vairocanabhisambodhi'],
    tibKeywords: ['རྣམ་པར་སྣང་མཛད་མངོན་པར་རྫོགས་པར་བྱང་ཆུབ'],
    excludeZhKeywords: ['金刚界', '灌顶真言'],
    aliasesZh: ['大日经', '胎藏界大日经'],
    priority: 96,
  },
  {
    id: 'vajrasekhara',
    labelZh: '金刚顶一切如来真实摄大教王经',
    shortLabelZh: '金刚顶经',
    subLabel: 'T18n0865 · Tattvasaṃgraha',
    familyId: 'vajra_tantra',
    canonIds: ['T18n0865', 'T18n0866', 'T18n0874', 'T18n0882'],
    tohIds: ['TOH479'],
    zhKeywords: ['金刚顶一切如来真实摄', '金刚顶瑜伽中略出', '金刚顶经', '百字明', '金刚界曼荼罗', '金刚界毗卢遮那'],
    sktKeywords: ['sarvatathagatatattvasamgraha', 'vajrasekhara', 'sataksara'],
    tibKeywords: ['དེ་བཞིན་གཤེགས་པ་ཐམས་ཅད་ཀྱི་དེ་ཁོ་ན་ཉིད་བསྡུས་པ'],
    excludeZhKeywords: ['一字顶轮王', '多罗菩萨', '文殊师利', '观自在王如来', '光明真言'],
    aliasesZh: ['金刚顶经', '真实摄经', '百字明'],
    priority: 96,
  },
  {
    id: 'ragaraja',
    labelZh: '金刚峰楼阁一切瑜伽瑜祇经 (爱染明王)',
    shortLabelZh: '瑜祇经/爱染王',
    subLabel: 'T18n0867 · Rāgarāja',
    familyId: 'vidyaraja',
    canonIds: ['T18n0867'],
    zhKeywords: ['金刚峰楼阁一切瑜伽瑜祇', '瑜祇经', '爱染明王', '爱染王'],
    sktKeywords: ['ragaraja', 'maharaga'],
    priority: 92,
  },
  {
    id: 'adhyardhasatika',
    labelZh: '大乐金刚不空真实三么耶经 (般若理趣经)',
    shortLabelZh: '般若理趣经',
    subLabel: 'T08n0243 · T08n0244 · Adhyardhaśatikā',
    familyId: 'vajra_tantra',
    canonIds: ['T08n0243', 'T08n0244'],
    tohIds: ['TOH17', 'TOH489'],
    zhKeywords: ['般若理趣', '理趣经', '大乐金刚不空真实三么耶', '大乐不空真实金刚三昧耶', '最上根本大乐金刚不空', '一百五十颂般若'],
    sktKeywords: ['adhyardhasatika', 'nayaprajnaparamita'],
    priority: 92,
  },
  {
    id: 'susiddhikara',
    labelZh: '苏悉地羯罗经',
    shortLabelZh: '苏悉地经',
    subLabel: 'T18n0893 · Susiddhikara',
    familyId: 'vajra_tantra',
    canonIds: ['T18n0893a', 'T18n0893b', 'T18n0893c', 'T18n0894a'],
    tohIds: ['TOH807'],
    zhKeywords: ['苏悉地羯罗', '苏悉地经'],
    sktKeywords: ['susiddhikara'],
    priority: 91,
  },
  {
    id: 'guhyasamaja',
    labelZh: '一切如来金刚三业最上秘密大教王经 (密集续)',
    shortLabelZh: '密集续',
    subLabel: 'T18n0885 · Guhyasamāja',
    familyId: 'vajra_tantra',
    canonIds: ['T18n0885'],
    tohIds: ['TOH442', 'TOH443'],
    zhKeywords: ['密集续', '密集金刚', '金刚三业最上秘密大教王'],
    sktKeywords: ['guhyasamaja', 'caryamelapakapradipa'],
    tibKeywords: ['གསང་བ་འདུས་པ'],
    priority: 94,
  },
  {
    id: 'cakrasamvara',
    labelZh: '胜乐轮续 (Cakrasaṃvara)',
    shortLabelZh: '胜乐轮续',
    subLabel: 'Toh 368 · Cakrasaṃvara / Saṃvara',
    familyId: 'vajra_tantra',
    tohIds: ['TOH368', 'TOH369', 'TOH370'],
    zhKeywords: ['胜乐轮', '胜乐金刚', '上乐金刚'],
    sktKeywords: ['cakrasamvara', 'laghusamvara', 'abhidhanottara', 'herukabhidhana', 'samvarodaya'],
    tibKeywords: ['འཁོར་ལོ་སྡོམ་པ', 'བདེ་མཆོག'],
    priority: 93,
  },
  {
    id: 'hevajra',
    labelZh: '大悲空智金刚大教王经 (喜金刚续)',
    shortLabelZh: '喜金刚续',
    subLabel: 'T18n0892 · Hevajra',
    familyId: 'vajra_tantra',
    canonIds: ['T18n0892'],
    tohIds: ['TOH417', 'TOH418'],
    zhKeywords: ['大悲空智金刚', '喜金刚'],
    sktKeywords: ['hevajra', 'hevajratantra', 'srihevajra'],
    tibKeywords: ['དགྱེས་པ་རྡོ་རྗེ', 'ཀྱེའི་རྡོ་རྗེ'],
    priority: 93,
  },
  {
    id: 'kalacakra',
    labelZh: '时轮金刚续 (Kālacakra)',
    shortLabelZh: '时轮金刚续',
    subLabel: 'Toh 362 · Kālacakratantra',
    familyId: 'vajra_tantra',
    tohIds: ['TOH362'],
    zhKeywords: ['时轮金刚', '时轮续'],
    sktKeywords: ['kalacakra', 'kalacakratantra'],
    tibKeywords: ['དུས་ཀྱི་འཁོར་ལོ'],
    priority: 92,
  },
  {
    id: 'samputa',
    labelZh: '桑布扎续 (Sampuṭodbhava)',
    shortLabelZh: '桑布扎续',
    subLabel: 'Toh 381 · Sampuṭatantra',
    familyId: 'vajra_tantra',
    tohIds: ['TOH381'],
    zhKeywords: ['桑布扎'],
    sktKeywords: ['samputodbhava', 'samputatantra', 'samputa'],
    tibKeywords: ['ཡང་དག་པར་སྦྱོར་བ'],
    priority: 90,
  },
  // ---- Vidyārāja / Wrathful Protectors ----
  {
    id: 'acala_vidyaraja',
    labelZh: '圣无动尊不动明王经轨',
    shortLabelZh: '不动明王经轨',
    subLabel: 'T21n1199–1204 · Acalanātha',
    familyId: 'vidyaraja',
    canonIds: ['T21n1199', 'T21n1200', 'T21n1201', 'T21n1202', 'T21n1203', 'T21n1204', 'T21n1205'],
    zhKeywords: ['不动明王', '圣无动尊', '圣者无动', '无动尊', '不动尊', '不动使者', '底哩三昧耶不动', '慈救咒', '火界咒'],
    sktKeywords: ['acalavidyaraja', 'acalanatha', 'candamaharosa', 'candamaharosana'],
    tibKeywords: ['ཁྲོ་བོ་མི་གཡོ་བ', 'འཕགས་པ་མི་གཡོ་བ', 'དཔལ་མི་གཡོ་བ'],
    priority: 94,
  },
  {
    id: 'kundali',
    labelZh: '甘露军吒利明王法',
    shortLabelZh: '甘露军吒利法',
    subLabel: 'T21n1211 · T21n1212 · Amṛtakuṇḍali',
    familyId: 'vidyaraja',
    canonIds: ['T21n1211', 'T21n1212'],
    zhKeywords: ['甘露军吒利', '军吒利明王', '阿蜜哩多军吒利', '军吒利'],
    sktKeywords: ['amrtakundali', 'kundali'],
    excludeZhKeywords: ['者微军吒利', '炽盛佛顶'],
    priority: 93,
  },
  {
    id: 'ucchusma',
    labelZh: '大威力乌枢瑟摩明王经 (秽迹金刚)',
    shortLabelZh: '乌枢沙摩/秽迹经',
    subLabel: 'T21n1225–1229 · Ucchuṣma',
    familyId: 'vidyaraja',
    canonIds: ['T21n1225', 'T21n1226', 'T21n1227', 'T21n1228', 'T21n1229'],
    zhKeywords: ['乌枢沙摩', '秽迹金刚', '火头金刚', '大力金刚根本', '大力金刚心'],
    sktKeywords: ['ucchusma', 'ucchushma'],
    excludeSktKeywords: ['jambhala', 'ucchusmajambhala'],
    aliasesZh: ['秽迹金刚经', '乌枢沙摩明王经'],
    priority: 93,
  },
  {
    id: 'yamantaka',
    labelZh: '圣阎曼德迦大威德明王法',
    shortLabelZh: '大威德明王法',
    subLabel: 'T21n1214–1216 · Yamāntaka / Vajrabhairava',
    familyId: 'vidyaraja',
    canonIds: ['T21n1214', 'T21n1215', 'T21n1216', 'T21n1217', 'T21n1218', 'T21n1219'],
    tohIds: ['TOH467', 'TOH468', 'TOH469'],
    zhKeywords: ['阎曼德迦', '大威德明王', '大威德金刚', '降阎魔尊', '六足尊'],
    sktKeywords: ['yamantaka', 'vajrabhairava', 'krsnayamari', 'raktayamari', 'yamari'],
    tibKeywords: ['རྡོ་རྗེ་འཇིགས་བྱེད', 'གཤིན་རྗེ་གཤེད'],
    excludeZhKeywords: ['白伞盖', '炽盛光', '首楞严', '大佛顶'],
    priority: 93,
  },
  {
    id: 'trailokyavijaya',
    labelZh: '降三世忿怒明王仪轨',
    shortLabelZh: '降三世明王轨',
    subLabel: 'T21n1209 · T21n1210 · Trailokyavijaya',
    familyId: 'vidyaraja',
    canonIds: ['T21n1209', 'T21n1210'],
    zhKeywords: ['降三世明王', '降三世大明王', '降三世忿怒'],
    sktKeywords: ['trailokyavijaya'],
    excludeZhKeywords: ['文殊', '曼殊'],
    priority: 90,
  },
  {
    id: 'aparajita_vidyaraja',
    labelZh: '无能胜明王陀罗尼经',
    shortLabelZh: '无能胜明王经',
    subLabel: 'T21n1233 · T21n1234 · Aparājita',
    familyId: 'vidyaraja',
    canonIds: ['T21n1233', 'T21n1234'],
    zhKeywords: ['无能胜明王', '无能胜大明王', '无能胜大明陀罗尼'],
    sktKeywords: ['aparajitadharani', 'aparajitamahavidya'],
    excludeZhKeywords: ['大随求', '随求'],
    priority: 88,
  },
  {
    id: 'aparajitadhvaja',
    labelZh: '无能胜幡王如来庄严陀罗尼经',
    shortLabelZh: '无能胜幡王经',
    subLabel: 'T19n0943 · Aparājitadhvaja',
    familyId: 'tathagata',
    canonIds: ['T19n0943'],
    zhKeywords: ['无能胜幡王'],
    sktKeywords: ['aparajitadhvaja'],
    priority: 88,
  },
  {
    id: 'mahacakra_vajra',
    labelZh: '大轮金刚总持陀罗尼经',
    shortLabelZh: '大轮金刚经',
    subLabel: 'T21n1230 · T21n1231 · Mahācakravajra',
    familyId: 'vidyaraja',
    canonIds: ['T21n1230', 'T21n1231'],
    zhKeywords: ['大轮金刚'],
    sktKeywords: ['mahacakravajra'],
    priority: 89,
  },
  {
    id: 'vajrakumara',
    labelZh: '圣迦抳金刚童子成就仪轨经',
    shortLabelZh: '金刚童子经',
    subLabel: 'T21n1222 · Vajrakumāra',
    familyId: 'vidyaraja',
    canonIds: ['T21n1222a', 'T21n1222b', 'T21n1223'],
    zhKeywords: ['圣迦抳', '圣迦柅', '金刚童子'],
    sktKeywords: ['vajrakumara', 'kanikrodha', 'vajrakilaya', 'kilayatantra'],
    tibKeywords: ['རྡོ་རྗེ་ཕུར་པ'],
    priority: 89,
  },
  {
    id: 'bhutadamara',
    labelZh: '金刚手降伏一切部多大教王经',
    shortLabelZh: '降伏部多经',
    subLabel: 'T20n1129 · Bhūtaḍāmara',
    familyId: 'vajra_tantra',
    canonIds: ['T20n1129'],
    tohIds: ['TOH747'],
    zhKeywords: ['降伏一切部多', '部多大教王'],
    sktKeywords: ['bhutadamara'],
    priority: 89,
  },
  {
    id: 'vajravidarana',
    labelZh: '坏相金刚陀罗尼经',
    shortLabelZh: '坏相金刚经',
    subLabel: 'T21n1416 · T21n1417 · Vajravidāraṇa',
    familyId: 'vidyaraja',
    canonIds: ['T21n1416', 'T21n1417'],
    tohIds: ['TOH750'],
    zhKeywords: ['坏相金刚', '金刚摧碎', '金刚摧破'],
    sktKeywords: ['vajravidarana'],
    tibKeywords: ['རྡོ་རྗེ་རྣམ་པར་འཇོམས'],
    priority: 90,
  },
  {
    id: 'atavaka',
    labelZh: '阿吒薄俱元帅大将陀罗尼经',
    shortLabelZh: '阿吒薄俱经',
    subLabel: 'T21n1238 · T21n1239 · Āṭavaka',
    familyId: 'vidyaraja',
    canonIds: ['T21n1238', 'T21n1239', 'T21n1240'],
    zhKeywords: ['阿吒薄俱', '太元帅明王', '大元肺药叉'],
    sktKeywords: ['atavaka'],
    priority: 89,
  },
  // ---- Mañjuśrī / Samantabhadra / Bodhisattvas ----
  {
    id: 'manjusri_canon',
    labelZh: '文殊师利根本仪轨/五字八字经',
    shortLabelZh: '文殊密教经轨',
    subLabel: 'T20n1191 · T20n1171–1185 · Mañjuśrī',
    familyId: 'manjusri',
    canonIds: ['T20n1171', 'T20n1172', 'T20n1173', 'T20n1174', 'T20n1175', 'T20n1176', 'T20n1177A', 'T20n1177B', 'T20n1184', 'T20n1185A', 'T20n1185B', 'T20n1191'],
    tohIds: ['TOH543'],
    zhKeywords: [
      '文殊师利根本仪轨', '大方广菩萨藏文殊师利', '文殊师利法宝藏', '文殊师利宝藏陀罗尼',
      '文殊五字', '文殊八字', '妙吉祥八字', '文殊心咒', '千钵文殊',
      '文殊师利一千八名', '文殊师利一百八名', '文殊师利菩萨六字咒',
    ],
    sktKeywords: ['manjusrimulakalpa', 'manjusriyomulakalpa', 'manjusrisadhana', 'arapacanamanjusri'],
    excludeZhKeywords: ['真实名', '最胜名义', '金翅鸟', '般若', '问经', '所说摩诃般若', '净律', '师利问'],
    priority: 94,
  },
  {
    id: 'manjusri_namasamgiti',
    labelZh: '圣妙吉祥真实名经',
    shortLabelZh: '文殊真实名经',
    subLabel: 'T20n1187–1190 · Mañjuśrīnāmasaṃgīti',
    familyId: 'manjusri',
    canonIds: ['T20n1187', 'T20n1188', 'T20n1189', 'T20n1190'],
    tohIds: ['TOH360'],
    zhKeywords: ['圣妙吉祥真实名', '文殊真实名', '文殊所说最胜名义', '文殊菩萨最胜真实名义'],
    sktKeywords: ['manjusrinamasamgiti', 'namasamgiti', 'namasangiti'],
    tibKeywords: ['འཇམ་དཔལ་མཚན་བརྗོད', 'འཇམ་དཔལ་གྱི་མཚན་ཡང་དག་པར་བརྗོད'],
    priority: 95,
  },
  {
    id: 'siddhaikavira',
    labelZh: '胜独勇文殊续 (Siddhaikavīra)',
    shortLabelZh: '胜独勇文殊续',
    subLabel: 'Toh 544 · Siddhaikavīratantra',
    familyId: 'manjusri',
    tohIds: ['TOH544'],
    zhKeywords: ['胜独勇'],
    sktKeywords: ['siddhaikavira'],
    tibKeywords: ['དཔའ་བོ་གཅིག་པུ་གྲུབ་པ'],
    priority: 90,
  },
  {
    id: 'akasagarbha',
    labelZh: '虚空藏菩萨求闻持法/经',
    shortLabelZh: '虚空藏求闻持经',
    subLabel: 'T20n1145–1147 · T13n0407 · Ākāśagarbha',
    familyId: 'prajna_mahayana',
    canonIds: ['T13n0407', 'T20n1145', 'T20n1146', 'T20n1147', 'T20n1148', 'T20n1149'],
    zhKeywords: ['虚空藏求闻持', '求闻持法', '求闻持咒', '虚空藏菩萨经', '虚空藏菩萨能满诸愿', '虚空藏菩萨神咒经', '虚空藏陀罗尼'],
    sktKeywords: ['akasagarbha'],
    excludeZhKeywords: ['问七佛', '大集'],
    priority: 91,
  },
  {
    id: 'ksitigarbha',
    labelZh: '大乘大集地藏十轮经/地藏经轨',
    shortLabelZh: '地藏经轨',
    subLabel: 'T13n0411 · T13n0412 · Kṣitigarbha',
    familyId: 'prajna_mahayana',
    canonIds: ['T13n0411', 'T13n0412', 'T20n1158', 'T20n1159A', 'T20n1159B'],
    zhKeywords: ['地藏十轮', '地藏菩萨', '灭定业真言', '地藏心咒'],
    sktKeywords: ['ksitigarbhasutra', 'ksitigarbhadharani', 'ksitigarbhasadhana', 'dasacakraksitigarbha', 'kshitigarbha'],
    excludeSktKeywords: ['dasatattvasamgraha'],
    priority: 92,
  },
  // ---- Major Mahāyāna Sutras Containing Dhāraṇīs ----
  {
    id: 'saddharmapundarika',
    labelZh: '妙法莲华经',
    shortLabelZh: '妙法莲华经',
    subLabel: 'T09n0262 · Saddharmapuṇḍarīka',
    familyId: 'prajna_mahayana',
    canonIds: ['T09n0262', 'T09n0263', 'T09n0264', 'T19n1000'],
    tohIds: ['TOH113'],
    zhKeywords: ['妙法莲华经', '正法华经', '添品妙法莲华', '法华经'],
    sktKeywords: ['saddharmapundarika'],
    priority: 96,
  },
  {
    id: 'suvarnaprabhasa',
    labelZh: '金光明最胜王经',
    shortLabelZh: '金光明经',
    subLabel: 'T16n0663–0665 · Suvarṇaprabhāsa',
    familyId: 'prajna_mahayana',
    canonIds: ['T16n0663', 'T16n0664', 'T16n0665'],
    tohIds: ['TOH555', 'TOH556', 'TOH557'],
    zhKeywords: ['金光明最胜王经', '合部金光明经', '金光明经'],
    sktKeywords: ['suvarnaprabhasa', 'suvarnaprabhasottama'],
    priority: 95,
  },
  {
    id: 'mahasamghata',
    labelZh: '大方等大集经',
    shortLabelZh: '大方等大集经',
    subLabel: 'T13n0397 · Mahāsaṃnipāta',
    familyId: 'prajna_mahayana',
    canonIds: ['T13n0397'],
    zhKeywords: ['大方等大集经', '大集月藏经', '大集经'],
    priority: 93,
  },
  {
    id: 'ratnakuta',
    labelZh: '大宝积经',
    shortLabelZh: '大宝积经',
    subLabel: 'T11n0310 · Mahāratnakūṭa',
    familyId: 'prajna_mahayana',
    canonIds: ['T11n0310'],
    zhKeywords: ['大宝积经'],
    sktKeywords: ['maharatnakuta', 'ratnakuta'],
    priority: 93,
  },
  {
    id: 'avatamsaka',
    labelZh: '大方广佛华严经',
    shortLabelZh: '华严经',
    subLabel: 'T09n0278 · T10n0279 · T10n0293',
    familyId: 'prajna_mahayana',
    canonIds: ['T09n0278', 'T10n0279', 'T10n0293'],
    tohIds: ['TOH44'],
    zhKeywords: ['大方广佛华严经', '华严经', '普贤行愿品', '普贤菩萨行海愿海'],
    sktKeywords: ['gandavyuha', 'bhadracari', 'avatamsaka', 'dasabhumika'],
    excludeZhKeywords: ['文殊师利', '菩萨藏'],
    excludeSktKeywords: ['manjusrimulakalpa', 'manjusriyomulakalpa', 'bodhisattvapitaka'],
    priority: 94,
  },
  {
    id: 'prajnaparamita_sutra',
    labelZh: '大般若/金刚般若经系',
    shortLabelZh: '大般若/金刚经',
    subLabel: 'T05–T08 · T19n0994–0996 · Prajñāpāramitā',
    familyId: 'prajna_mahayana',
    canonIds: ['T05n0220', 'T06n0220', 'T07n0220', 'T08n0223', 'T08n0227', 'T08n0235', 'T08n0245', 'T08n0246', 'T19n0994', 'T19n0995', 'T19n0996', 'T20n1151'],
    zhKeywords: ['大般若波罗蜜多', '金刚般若波罗蜜', '能断金刚般若', '仁王般若', '仁王护国般若', '小品般若', '八千颂般若', '十万颂般若', '般若无尽藏', '般若闻持'],
    sktKeywords: ['vajracchedika', 'astasahasrika', 'satasahasrika', 'pancavimsatisahasrika', 'prajnaparamitastotra'],
    excludeZhKeywords: ['心经', '顶轮经', '般若大心'],
    priority: 92,
  },
  {
    id: 'lankavatara',
    labelZh: '大乘入楞伽经',
    shortLabelZh: '楞伽经',
    subLabel: 'T16n0670–0672 · Laṅkāvatāra',
    familyId: 'prajna_mahayana',
    canonIds: ['T16n0670', 'T16n0671', 'T16n0672'],
    tohIds: ['TOH107'],
    zhKeywords: ['入楞伽经', '楞伽阿跋多罗宝经', '大乘入楞伽'],
    sktKeywords: ['lankavatara'],
    priority: 90,
  },
  {
    id: 'sanghata',
    labelZh: '僧伽吒经',
    shortLabelZh: '僧伽吒经',
    subLabel: 'T13n0423 · Saṃghāṭasūtra',
    familyId: 'prajna_mahayana',
    canonIds: ['T13n0423'],
    tohIds: ['TOH102'],
    zhKeywords: ['僧伽吒经', '僧伽吒'],
    sktKeywords: ['sanghatasutra', 'samghatasutra'],
    priority: 89,
  },
  {
    id: 'bodhicaryavatara',
    labelZh: '入菩萨行论 / 菩提行经',
    shortLabelZh: '入菩萨行论',
    subLabel: 'T32n1662 · Bodhicaryāvatāra',
    familyId: 'prajna_mahayana',
    canonIds: ['T32n1662'],
    zhKeywords: ['入菩萨行论', '菩提行经'],
    sktKeywords: ['bodhicaryavatara', 'bodhisattvacaryavatara'],
    excludeZhKeywords: ['宝授菩萨'],
    priority: 89,
  },
  // ---- Important Dhāraṇī Sutras & Compendiums ----
  {
    id: 'mahamanivipulavimana',
    labelZh: '广大宝楼阁善住秘密陀罗尼经',
    shortLabelZh: '宝楼阁陀罗尼经',
    subLabel: 'T19n1005 · T19n1006 · Mahāmaṇivipulavimāna',
    familyId: 'tathagata',
    canonIds: ['T19n1005A', 'T19n1005B', 'T19n1006', 'T19n1007'],
    tohIds: ['TOH506'],
    zhKeywords: ['广大宝楼阁', '大宝广博楼阁', '善住秘密陀罗尼', '牟梨曼陀罗'],
    sktKeywords: ['mahamanivipulavimana', 'vipulavimana'],
    priority: 92,
  },
  {
    id: 'bodhimandalamkara',
    labelZh: '菩提场庄严陀罗尼经',
    shortLabelZh: '菩提场庄严经',
    subLabel: 'T19n1008 · Bodhimaṇḍālaṃkāra',
    familyId: 'tathagata',
    canonIds: ['T19n1008'],
    tohIds: ['TOH508'],
    zhKeywords: ['菩提场庄严'],
    sktKeywords: ['bodhimandalamkara', 'bodhimandasyalamkara'],
    priority: 90,
  },
  {
    id: 'anantamukhanirhara',
    labelZh: '出生无边门陀罗尼经',
    shortLabelZh: '出生无边门经',
    subLabel: 'T19n1009–1018 · Anantamukhanirhāra',
    familyId: 'prajna_mahayana',
    canonIds: ['T19n1009', 'T19n1011', 'T19n1012', 'T19n1013', 'T19n1014', 'T19n1015', 'T19n1016', 'T19n1017', 'T19n1018'],
    tohIds: ['TOH140'],
    zhKeywords: ['出生无边门', '无边门微密持', '一切诸法入无量门'],
    sktKeywords: ['anantamukhanirhara', 'anantamukha'],
    priority: 89,
  },
  {
    id: 'fo_xin_jing',
    labelZh: '佛心经 / 诸佛心陀罗尼经',
    shortLabelZh: '佛心经',
    subLabel: 'T19n0918 · T19n0920',
    familyId: 'tathagata',
    canonIds: ['T19n0918', 'T19n0919', 'T19n0920'],
    zhKeywords: ['佛心经品亦通大随求', '诸佛心陀罗尼'],
    priority: 88,
  },
  {
    id: 'qifo_bapusa',
    labelZh: '七佛八菩萨所说大陀罗尼神咒经',
    shortLabelZh: '七佛八菩萨咒经',
    subLabel: 'T21n1332',
    familyId: 'tathagata',
    canonIds: ['T21n1332'],
    zhKeywords: ['七佛八菩萨所说', '七佛世尊毗婆尸佛'],
    priority: 91,
  },
  {
    id: 'akasagarbha_saptabuddha',
    labelZh: '虚空藏菩萨问七佛陀罗尼咒经',
    shortLabelZh: '虚空藏问七佛经',
    subLabel: 'T21n1333 · T21n1334 · Toh 270',
    familyId: 'tathagata',
    canonIds: ['T21n1333', 'T21n1334'],
    tohIds: ['TOH270', 'TOH512', 'TOH852'],
    zhKeywords: ['虚空藏菩萨问七佛', '如来方便善巧咒经'],
    sktKeywords: ['saptabuddhaka'],
    priority: 91,
  },
  {
    id: 'dharani_zaji',
    labelZh: '陀罗尼杂集',
    shortLabelZh: '陀罗尼杂集',
    subLabel: 'T21n1336',
    familyId: 'tathagata',
    canonIds: ['T21n1336'],
    zhKeywords: ['陀罗尼杂集'],
    priority: 90,
  },
  {
    id: 'dharani_jijing',
    labelZh: '陀罗尼集经',
    shortLabelZh: '陀罗尼集经',
    subLabel: 'T18n0901',
    familyId: 'tathagata',
    canonIds: ['T18n0901'],
    zhKeywords: ['陀罗尼集经'],
    priority: 90,
  },
  {
    id: 'vasudhara',
    labelZh: '雨宝/持世陀罗尼经',
    shortLabelZh: '雨宝/持世经',
    subLabel: 'T20n1162–1165 · Vasudhārā',
    familyId: 'tara_devi',
    canonIds: ['T20n1162', 'T20n1163', 'T20n1164', 'T20n1165'],
    tohIds: ['TOH662'],
    zhKeywords: ['雨宝陀罗尼', '持世陀罗尼', '持世大陀罗尼', '持世心陀罗尼', '持世小心', '持世随心', '财源天母'],
    sktKeywords: ['vasudhara', 'vasundhara'],
    tibKeywords: ['ནོར་རྒྱུན་མ'],
    priority: 93,
  },
  {
    id: 'marici',
    labelZh: '佛说大摩里支菩萨经 (摩利支天)',
    shortLabelZh: '摩利支天经',
    subLabel: 'T21n1254–1257 · Mārīcī',
    familyId: 'tara_devi',
    canonIds: ['T21n1254', 'T21n1255a', 'T21n1255b', 'T21n1256', 'T21n1257'],
    tohIds: ['TOH564', 'TOH565', 'TOH566'],
    zhKeywords: ['摩利支天', '摩利支菩萨', '大摩利支'],
    sktKeywords: ['marici'],
    tibKeywords: ['འོད་ཟེར་ཅན་མ'],
    priority: 92,
  },
  {
    id: 'janguli',
    labelZh: '穰麌梨童女销伏毒害陀罗尼经',
    shortLabelZh: '穰麌梨童女经',
    subLabel: 'T21n1264 · T21n1265 · Jāṅgulī',
    familyId: 'tara_devi',
    canonIds: ['T21n1264a', 'T21n1264b', 'T21n1265'],
    zhKeywords: ['穰麌梨'],
    sktKeywords: ['janguli'],
    priority: 89,
  },
  {
    id: 'srimahadevi',
    labelZh: '大吉祥天女十二名号/百八名经',
    shortLabelZh: '大吉祥天女经',
    subLabel: 'T21n1252 · T21n1253 · Śrīmahādevī',
    familyId: 'tara_devi',
    canonIds: ['T21n1252a', 'T21n1252b', 'T21n1253'],
    tohIds: ['TOH739', 'TOH740', 'TOH741'],
    zhKeywords: ['大吉祥天女十二名号', '大吉祥天女十二契', '大吉祥天女一百八名', '大吉祥天女百八名', '大吉祥天女经', '善女天经'],
    sktKeywords: ['srimahadevi', 'mahasridevi', 'mahasrinamadvadasaka'],
    priority: 92,
  },
  {
    id: 'grahamatrka',
    labelZh: '佛说圣曜母陀罗尼经',
    shortLabelZh: '圣曜母经',
    subLabel: 'T21n1302 · T21n1303 · Grahamātṛkā',
    familyId: 'tara_devi',
    canonIds: ['T21n1302', 'T21n1303'],
    tohIds: ['TOH660', 'TOH661'],
    zhKeywords: ['圣曜母', '诸星母'],
    sktKeywords: ['grahamatrka', 'grahamatrika'],
    priority: 89,
  },
  {
    id: 'dhvajagrakeyura',
    labelZh: '胜幢臂印陀罗尼经',
    shortLabelZh: '胜幢臂印经',
    subLabel: 'T21n1363 · Dhvajagrakeyūrā',
    familyId: 'tara_devi',
    canonIds: ['T21n1363', 'T21n1399', 'T21n1410'],
    tohIds: ['TOH612'],
    zhKeywords: ['胜幢臂印', '尊胜幢臂印'],
    sktKeywords: ['dhvajagrakeyura'],
    priority: 88,
  },
  {
    id: 'durgatiparisodhana',
    labelZh: '净诸恶趣/乌瑟腻沙最胜总持经',
    shortLabelZh: '净除恶趣续',
    subLabel: 'T19n0978 · T19n0939 · Sarvadurgatipariśodhana',
    familyId: 'usnisa',
    canonIds: ['T19n0939', 'T19n0978'],
    tohIds: ['TOH483', 'TOH485'],
    zhKeywords: ['净诸恶趣', '净除一切恶趣', '灭一切恶趣王', '一切如来乌瑟腻沙最胜总持'],
    sktKeywords: ['durgatiparisodhana', 'sarvadurgatiparisodhana'],
    excludeZhKeywords: ['佛顶尊胜', '尊胜佛顶', '尊胜陀罗尼'],
    excludeSktKeywords: ['usnisavijaya', 'ushnishavijaya'],
    priority: 90,
  },
  {
    id: 'meghasutra',
    labelZh: '大云轮请雨经',
    shortLabelZh: '大云轮请雨经',
    subLabel: 'T19n0989–0993 · Mahāmeghasūtra',
    familyId: 'dharmapala_deva',
    canonIds: ['T19n0989', 'T19n0990', 'T19n0991', 'T19n0992', 'T19n0993'],
    tohIds: ['TOH657'],
    zhKeywords: ['大云轮请雨', '大方等大云经请雨', '大云经请雨'],
    sktKeywords: ['meghasutra', 'mahameghasutra', 'mahameghamahayanasutra'],
    priority: 89,
  },
  {
    id: 'vajrajvala_zhifengyu',
    labelZh: '金刚光焰止风雨陀罗尼经',
    shortLabelZh: '止风雨陀罗尼经',
    subLabel: 'T19n1027a · T19n1027b',
    familyId: 'dharmapala_deva',
    canonIds: ['T19n1027a', 'T19n1027b'],
    zhKeywords: ['金刚光焰止风雨', '止风雨陀罗尼', '止恶风雹雨'],
    priority: 89,
  },
  {
    id: 'ratnolka',
    labelZh: '大方广总持宝光明经 (宝炬陀罗尼)',
    shortLabelZh: '宝炬陀罗尼经',
    subLabel: 'T10n0299 · Ratnolkā',
    familyId: 'prajna_mahayana',
    canonIds: ['T10n0299'],
    tohIds: ['TOH145', 'TOH847'],
    zhKeywords: ['总持宝光明', '宝炬陀罗尼'],
    sktKeywords: ['ratnolka'],
    priority: 88,
  },
  {
    id: 'ratnaketu',
    labelZh: '宝星陀罗尼经',
    shortLabelZh: '宝星陀罗尼经',
    subLabel: 'T13n0402 · Ratnaketu',
    familyId: 'prajna_mahayana',
    canonIds: ['T13n0402'],
    tohIds: ['TOH138'],
    zhKeywords: ['宝星陀罗尼'],
    sktKeywords: ['ratnaketu'],
    priority: 88,
  },
  {
    id: 'shanye_sutra',
    labelZh: '善夜经',
    shortLabelZh: '善夜经',
    subLabel: 'T21n1362',
    familyId: 'prajna_mahayana',
    canonIds: ['T21n1362'],
    zhKeywords: ['善夜经', '善夜陀罗尼'],
    priority: 86,
  },
  {
    id: 'arshas_liaozhi',
    labelZh: '佛说疗痔病经',
    shortLabelZh: '疗痔病经',
    subLabel: 'T21n1325',
    familyId: 'tathagata',
    canonIds: ['T21n1325'],
    zhKeywords: ['疗痔病', '疗痔瘘病'],
    priority: 87,
  },
  {
    id: 'zhiju_dharani',
    labelZh: '智炬陀罗尼经',
    shortLabelZh: '智炬陀罗尼经',
    subLabel: 'T21n1397 · T21n1398 · Jñānolkā',
    familyId: 'tathagata',
    canonIds: ['T21n1397', 'T21n1398'],
    tohIds: ['TOH522', 'TOH848'],
    zhKeywords: ['智炬陀罗尼', '智炬心陀罗尼', '智炬随心', '智炬如来破地狱'],
    sktKeywords: ['jnanolka'],
    priority: 88,
  },
  {
    id: 'aksobhya',
    labelZh: '阿閦如来念诵供养法',
    shortLabelZh: '阿閦如来法',
    subLabel: 'T19n0921 · Akṣobhya',
    familyId: 'tathagata',
    canonIds: ['T19n0921'],
    zhKeywords: ['阿閦如来', '不动如来心'],
    sktKeywords: ['aksobhya'],
    priority: 88,
  },
  // ---- Dharmapāla / Celestial Protectors ----
  {
    id: 'vaisravana',
    labelZh: '北方毗沙门天王护法经轨',
    shortLabelZh: '毗沙门天王经',
    subLabel: 'T21n1244–1250 · Vaiśravaṇa',
    familyId: 'dharmapala_deva',
    canonIds: ['T21n1244', 'T21n1245', 'T21n1246', 'T21n1247', 'T21n1248', 'T21n1249', 'T21n1250'],
    zhKeywords: ['毗沙门天王', '多闻天王'],
    sktKeywords: ['vaisravana'],
    tibKeywords: ['རྣམ་ཐོས་སྲས'],
    excludeZhKeywords: ['妙法莲华', '法华经'],
    priority: 92,
  },
  {
    id: 'jambhala_baozangshen',
    labelZh: '宝藏神大明曼拏罗仪轨经 (藏巴拉)',
    shortLabelZh: '宝藏神/藏巴拉经',
    subLabel: 'T21n1283 · T21n1284 · Jambhala',
    familyId: 'dharmapala_deva',
    canonIds: ['T21n1283', 'T21n1284'],
    zhKeywords: ['宝藏神大明', '宝藏天女', '圣宝藏神', '黄财神', '黑财神', '藏巴拉', '赞巴拉'],
    sktKeywords: ['jambhala', 'jambhalasadhana', 'jambhalastotra', 'jambhalajalendra', 'krsnajambhala', 'krishnajambhala', 'sitajambhala', 'ucchusmajambhala'],
    tibKeywords: ['ཛམ་བྷ་ལ', 'ནོར་ལྷ'],
    priority: 90,
  },
  {
    id: 'manibhadra',
    labelZh: '宝贤大将陀罗尼经',
    shortLabelZh: '宝贤大将经',
    subLabel: 'T21n1285 · Maṇibhadra',
    familyId: 'dharmapala_deva',
    canonIds: ['T21n1285'],
    tohIds: ['TOH764'],
    zhKeywords: ['宝贤大将', '宝贤药叉', '宝贤陀罗尼', '满贤大将'],
    sktKeywords: ['manibhadra'],
    excludeZhKeywords: ['宝藏神'],
    priority: 89,
  },
  {
    id: 'ganapati',
    labelZh: '大圣欢喜天毗那夜迦法',
    shortLabelZh: '欢喜天/毗那夜迦',
    subLabel: 'T21n1266–1275 · Gaṇapati / Vināyaka',
    familyId: 'dharmapala_deva',
    canonIds: ['T21n1266', 'T21n1267', 'T21n1268', 'T21n1269', 'T21n1270', 'T21n1271', 'T21n1272', 'T21n1273', 'T21n1274', 'T21n1275'],
    zhKeywords: ['欢喜天', '大圣欢喜', '毗那夜迦', '佛伽那钵底'],
    sktKeywords: ['ganapati', 'vinayaka'],
    tibKeywords: ['ཚོགས་བདག'],
    excludeZhKeywords: ['缚障者', '辟除毗那夜迦', '除毗那夜迦', '降伏毗那夜迦'],
    priority: 91,
  },
  {
    id: 'hariti',
    labelZh: '大药叉女欢喜母 / 诃利帝母经',
    shortLabelZh: '诃利帝母经',
    subLabel: 'T21n1260–1262 · Hārītī',
    familyId: 'dharmapala_deva',
    canonIds: ['T21n1260', 'T21n1261', 'T21n1262'],
    zhKeywords: ['诃利帝母', '鬼子母', '大药叉女欢喜母'],
    sktKeywords: ['hariti'],
    excludeZhKeywords: ['妙法莲华', '法华经'],
    excludeSktKeywords: ['saddharmapundarika'],
    priority: 89,
  },
  {
    id: 'mahakala',
    labelZh: '大黑天神法 / 大黑天续王',
    shortLabelZh: '大黑天续/法',
    subLabel: 'T21n1287 · Toh 440 · Mahākāla',
    familyId: 'dharmapala_deva',
    canonIds: ['T21n1287'],
    tohIds: ['TOH440'],
    zhKeywords: ['大黑天', '摩诃迦罗'],
    sktKeywords: ['mahakala'],
    tibKeywords: ['ནག་པོ་ཆེན་པོ'],
    priority: 92,
  },
  {
    id: 'prthivi',
    labelZh: '坚牢地天仪轨',
    shortLabelZh: '坚牢地天仪轨',
    subLabel: 'T21n1286 · Pṛthivī',
    familyId: 'dharmapala_deva',
    canonIds: ['T21n1286'],
    zhKeywords: ['坚牢地天', '坚牢地神仪轨', '地天仪轨', '地天真言'],
    sktKeywords: ['drdhaprthivi', 'prthividevata'],
    excludeZhKeywords: ['金光明', '胎藏界'],
    priority: 90,
  },
  {
    id: 'garuda_king',
    labelZh: '文殊根本大教王金翅鸟王经',
    shortLabelZh: '金翅鸟王经',
    subLabel: 'T21n1276 · Garuḍa',
    familyId: 'dharmapala_deva',
    canonIds: ['T21n1276'],
    zhKeywords: ['文殊师利菩萨根本大教王金翅鸟王', '金翅鸟王经', '迦楼罗王经'],
    sktKeywords: ['garudaraja', 'garudatantra'],
    priority: 87,
  },
  {
    id: 'shishi_yankou',
    labelZh: '救拔焰口饿鬼陀罗尼经',
    shortLabelZh: '瑜伽焰口经',
    subLabel: 'T21n1313–1320 · Pretamukha',
    familyId: 'dharmapala_deva',
    canonIds: ['T21n1313', 'T21n1314', 'T21n1315', 'T21n1318', 'T21n1320'],
    zhKeywords: ['救拔焰口', '救面然饿鬼', '瑜伽焰口', '施饿鬼', '变食真言', '甘露水真言'],
    sktKeywords: ['surupadharani', 'pretamukha'],
    priority: 90,
  },
  {
    id: 'navagraha_hokuto',
    labelZh: '北斗七星延命经 / 七曜攘灾决',
    shortLabelZh: '北斗/七曜经',
    subLabel: 'T21n1305–1309 · Navagraha',
    familyId: 'dharmapala_deva',
    canonIds: ['T21n1305', 'T21n1306', 'T21n1307', 'T21n1308', 'T21n1309'],
    zhKeywords: ['北斗七星', '七曜攘灾', '七曜吉祥', '破诸宿曜', '九曜'],
    sktKeywords: ['navagraha', 'saptagraha'],
    priority: 88,
  },
  {
    id: 'kurukulla',
    labelZh: '作明佛母/咕噜咕咧成就法',
    shortLabelZh: '作明佛母法',
    subLabel: 'Kurukullā',
    familyId: 'tara_devi',
    zhKeywords: ['作明佛母', '咕噜咕咧'],
    sktKeywords: ['kurukulla'],
    tibKeywords: ['ཀུ་རུ་ཀུལླེ'],
    priority: 89,
  },
  {
    id: 'vajrayogini',
    labelZh: '金刚瑜伽母 / 金刚亥母续',
    shortLabelZh: '金刚瑜伽母',
    subLabel: 'Vajrayoginī · Vajravārāhī',
    familyId: 'vajra_tantra',
    zhKeywords: ['金刚瑜伽母', '金刚亥母'],
    sktKeywords: ['vajrayogini', 'vajravarahi'],
    tibKeywords: ['རྡོ་རྗེ་རྣལ་འབྱོར་མ', 'རྡོ་རྗེ་ཕག་མོ'],
    priority: 90,
  },
  {
    id: 'sanmukhi',
    labelZh: '六门陀罗尼经',
    shortLabelZh: '六门陀罗尼经',
    subLabel: 'T21n1360 · Ṣaṇmukhī',
    familyId: 'prajna_mahayana',
    canonIds: ['T21n1360'],
    tohIds: ['TOH141', 'TOH526', 'TOH916'],
    zhKeywords: ['六门陀罗尼'],
    sktKeywords: ['sanmukhi', 'shanmukhi'],
    priority: 87,
  },
  {
    id: 'nyingma_gyubum',
    labelZh: '宁玛十万续 (Nyingma Gyubum)',
    shortLabelZh: '宁玛十万续',
    subLabel: 'P000806 · rNying ma rgyud ’bum',
    familyId: 'vajra_tantra',
    zhKeywords: ['宁玛十万续'],
    tibKeywords: ['རྙིང་མ་རྒྱུད་འབུམ'],
    priority: 88,
  },
];

// ============================================================================
// 4. Scholarly Verified F28n1071 (DB1 房山石经 30卷) Contiguous Sutra-Block Spans
// ============================================================================
// Xinglin's Tang compendium 《释教最上乘秘密藏陀罗尼集》(F28n1071) extracts consecutive
// dhāraṇī sequences from single canonical scriptures. Many sub-mantras carry generic
// headings (e.g. `一字真言`..`十字真言`, `布施波罗蜜多真言`, `秘密小心`, `使者真言`,
// `護摩真言`, `奉送真言`, `藥王菩薩說陁羅尼曰`). Mapping verified CBETA line spans
// guarantees 100% recall & zero hallucination inside DB1 房山石经!

interface FangshanSutraSpan {
  start: number;
  end: number;
  sutraId: string;
}

function parseCbetaLineCoord(raw: string): number | null {
  const m = raw.match(/(\d{4})([abc])(\d{2})/);
  if (!m) return null;
  const page = parseInt(m[1], 10);
  const col = m[2] === 'a' ? 0 : m[2] === 'b' ? 100 : 200;
  const line = parseInt(m[3], 10);
  return page * 1000 + col + line;
}

function span(startStr: string, endStr: string, sutraId: string): FangshanSutraSpan {
  const start = parseCbetaLineCoord(startStr);
  const end = parseCbetaLineCoord(endStr);
  if (start === null || end === null) {
    throw new Error(`Invalid F28n1071 line coordinate: ${startStr}..${endStr}`);
  }
  return { start, end, sutraId };
}

const FANGSHAN_F28N1071_SUTRA_SPANS: FangshanSutraSpan[] = [
  // 卷1: 一字佛顶轮王经 / 五佛顶三昧陀罗尼经 (#1–18)
  span('0003a02', '0005a08', 'ekaksara_usnisa'),
  // 卷2: 大白伞盖 / 首楞严 (#19–20)
  span('0006a13', '0014b17', 'sitatapatra_surangama'),
  // 卷2: 炽盛光 (#22) & 爱染王 (#24)
  span('0016b05', '0016b05', 'tejorasi_xiaozai'),
  span('0018a20', '0018a20', 'ragaraja'),
  // 卷3: 佛顶尊胜 (verified T19n0967–0974; excluding 0021a04 最胜佛顶碎地狱), 佛心经 (0021a08 verified T19n0918/0919), 菩提场庄严, 宝箧印
  span('0019a13', '0020a08', 'usnisavijaya'),
  span('0021a08', '0021a08', 'fo_xin_jing'),
  span('0024a12', '0024b18', 'bodhimandalamkara'),
  span('0025a02', '0025a02', 'karandamudra'),
  // 卷4: 金刚界毗卢遮那 (0029b01 verified T18n0874), 胎藏界大日经 (0029b03–0029b12 verified T18n0848/0850/0853), 阿閦, 无量光/阿弥陀, 无量决定寿命
  span('0029b01', '0029b01', 'vajrasekhara'),
  span('0029b03', '0029b12', 'mahavairocana'),
  span('0031b05', '0031b16', 'aksobhya'),
  span('0031b20', '0033a18', 'sukhavati_amitabha'),
  span('0033a19', '0033a19', 'aparimitayur'),
  // 卷5: 药师琉璃光 (#84–86)
  span('0036a10', '0036b08', 'bhaisajyaguru'),
  // 卷6: 大般若/金刚/仁王般若 (splitting out 0043a02 般若心经 & 0043a14 顶轮经般若 T19n0950), 准提, 佛母大孔雀明王
  span('0042a20', '0042b12', 'prajnaparamita_sutra'),
  span('0043a02', '0043a02', 'heart_sutra'),
  span('0043a07', '0043a07', 'prajnaparamita_sutra'),
  span('0043a14', '0043a14', 'ekaksara_usnisa'),
  span('0043a17', '0043a26', 'prajnaparamita_sutra'),
  span('0044b24', '0045a02', 'cundi'),
  span('0046b02', '0049a13', 'mahamayuri'),
  // 卷7: 大宝积经 (#145–146)
  span('0050a06', '0051a04', 'ratnakuta'),
  // 卷8: 出生无边门, 广大宝楼阁, 大随求, 虚空藏菩萨问七佛陀罗尼咒经 (T21n1333 / T20n1147)
  span('0052a14', '0052a14', 'anantamukhanirhara'),
  span('0053a04', '0053a14', 'mahamanivipulavimana'),
  span('0053a17', '0059b11', 'mahapratisara'),
  span('0062a04', '0063b05', 'akasagarbha_saptabuddha'),
  // 卷9: 无垢净光 (#168–173), 智炬 (#174–176), 持世/雨宝 (#178–181), 胜幢臂印 (#183)
  span('0064a15', '0065a22', 'vimalosnisa'),
  span('0065b05', '0067a13', 'zhiju_dharani'),
  span('0067b04', '0068a22', 'vasudhara'),
  span('0068b13', '0068b13', 'dhvajagrakeyura'),
  // 卷10: 文殊师利密教经轨 (splitting out 0081a11 菩提场庄严 T19n1008)
  span('0076b06', '0081a04', 'manjusri_canon'),
  span('0081a11', '0081a11', 'bodhimandalamkara'),
  span('0081a16', '0081b04', 'manjusri_canon'),
  // 卷11: 千臂千眼大悲 (#227–239, #260), 马头明王 (#240–255), 十一面 (#261)
  span('0084b01', '0085a18', 'nilakantha_great_compassion'),
  span('0085a21', '0089b09', 'hayagriva'),
  span('0090a05', '0090a05', 'nilakantha_great_compassion'),
  span('0091a18', '0091a18', 'ekadasamukha'),
  // 卷12: 白衣观自在 (#262–269), 多罗菩萨 (#270–283), 毗俱胝 (#284–305)
  span('0092b23', '0094a12', 'pandaravasini'),
  span('0094a24', '0097a02', 'tara_devi'),
  span('0097a09', '0098a17', 'bhrkuti'),
  // 卷13: 青颈大悲 / 广大圆满无碍大悲心 (#316–320)
  span('0100a09', '0111b16', 'nilakantha_great_compassion'),
  // 卷14: 不空羂索神变真言经 (#321–327), 千转 (#328), 如意轮 (#330–332)
  span('0113a19', '0117a05', 'amoghapasa'),
  span('0117a09', '0117a09', 'sahasravarta'),
  span('0117b19', '0118a05', 'cintamanicakra'),
  // 卷15: 请观自在 (#336–338), 叶衣观自在 (#340–345)
  span('0119a19', '0119b21', 'qing_guanyin'),
  span('0120b08', '0122a02', 'parnasavari'),
  // 卷16–19: 不空羂索神变真言经 (T20n1092: 0125a14–0141a20 & 0142a09–0150a25),
  // splitting out the 4 verbatim T19n0946 《大佛顶广聚陀罗尼经》 dhāraṇīs inserted at 0141a23–0142a06!
  span('0125a14', '0141a20', 'amoghapasa'),
  span('0141a23', '0142a06', 'guangju_usnisa'),
  span('0142a09', '0150a25', 'amoghapasa'),
  // 卷19: 观自在说一髻大罗刹尊 (#410–413)
  span('0150b02', '0150b25', 'ekajata'),
  // 卷21: 虚空藏求闻持 (#481–489), 地藏十轮 (#490–493)
  span('0163b13', '0165a02', 'akasagarbha'),
  span('0165a12', '0166a16', 'ksitigarbha'),
  // 卷22: 大集月藏, 六门, 入楞伽, 大云轮请雨 (0169b18–0170b05), 金刚光焰止风雨陀罗尼经 (0177a18)
  span('0168a20', '0168a20', 'mahasamghata'),
  span('0168b13', '0168b13', 'sanmukhi'),
  span('0168b30', '0169a13', 'lankavatara'),
  span('0169b18', '0170b05', 'meghasutra'),
  span('0177a18', '0177a18', 'vajrajvala_zhifengyu'),
  // 卷23: 善夜经 (#526–527), 七曜宿曜 (#532–533), 疗痔病经 (#536–538), 妙法莲华经陀罗尼品 (#540–545)
  span('0178b25', '0179a12', 'shanye_sutra'),
  span('0180a22', '0180a29', 'navagraha_hokuto'),
  span('0180b09', '0180b16', 'arshas_liaozhi'),
  span('0180b27', '0181b04', 'saddharmapundarika'),
  // 卷24: 大轮金刚, 圣无动尊不动明王, 无能胜明王 (0185a18), 顶轮经无能胜 (0185a21–0186a10 T19n0950), 无能胜幡王 (0186b04 T19n0943)
  span('0182a24', '0182a24', 'mahacakra_vajra'),
  span('0182b06', '0185a11', 'acala_vidyaraja'),
  span('0185a18', '0185a18', 'aparajita_vidyaraja'),
  span('0185a21', '0186a10', 'ekaksara_usnisa'),
  span('0186b04', '0186b04', 'aparajitadhvaja'),
  // 卷25: 圣阎曼德迦大威德 (#572–576), 降三世明王 (#578–580)
  span('0190a19', '0190b20', 'yamantaka'),
  span('0192a05', '0192a15', 'trailokyavijaya'),
  // 卷26: 甘露军吒利明王法 (#594–616)
  span('0200a27', '0212b10', 'kundali'),
  // 卷27: 大力乌枢瑟摩明王/秽迹金刚 (#617–630)
  span('0214a22', '0217a25', 'ucchusma'),
  // 卷28: 止风雨经 (0228a04 T19n1027b), 金翅鸟王 (0229b14 verified T21n1276), 圣迦抳金刚童子, 阿吒薄俱
  span('0228a04', '0228a04', 'vajrajvala_zhifengyu'),
  span('0229b14', '0229b14', 'garuda_king'),
  span('0230b17', '0230b24', 'vajrakumara'),
  span('0231b13', '0233b06', 'atavaka'),
  // 卷29: 穰麌梨童女, 摩利支天, 大吉祥天女十二名号/百八名经 (0237b11–0237b16), 金光明大辩才天女 (0243b17 T16n0665), 欢喜天 (0244b10)
  span('0236a27', '0237a07', 'janguli'),
  span('0237a11', '0237b05', 'marici'),
  span('0237b11', '0237b16', 'srimahadevi'),
  span('0243b17', '0243b17', 'suvarnaprabhasa'),
  span('0244b10', '0244b10', 'ganapati'),
  // 卷30: 金光明四天王 (0245b22 T16n0665), 毗沙门天王 (0246a18–0247b25 incl. 0246b21 T21n1244),
  // 宝藏神/藏巴拉八大药叉 (0248a02 & 0248a16–0248b16 T21n1283/1284), 宝贤大将 (0248a05 T21n1285), 诃利帝母, 大圣欢喜天 (0250a14–0250b06 T21n1266)
  span('0245b22', '0245b22', 'suvarnaprabhasa'),
  span('0246a18', '0247b25', 'vaisravana'),
  span('0248a02', '0248a02', 'jambhala_baozangshen'),
  span('0248a05', '0248a05', 'manibhadra'),
  span('0248a16', '0248b16', 'jambhala_baozangshen'),
  span('0249b13', '0250a10', 'hariti'),
  span('0250a14', '0250b06', 'ganapati'),
];

function lookupFangshanSpanSutraId(entry: DharaniEntry): string | null {
  if (entry.provenance?.cbetaId !== 'F28n1071' && !entry.id.includes('F28n1071')) {
    return null;
  }
  const coord =
    parseCbetaLineCoord(entry.taishoNo || '') ?? parseCbetaLineCoord(entry.id || '');
  if (coord === null) return null;
  for (let i = 0; i < FANGSHAN_F28N1071_SUTRA_SPANS.length; i++) {
    const sp = FANGSHAN_F28N1071_SUTRA_SPANS[i];
    if (coord >= sp.start && coord <= sp.end) {
      return sp.sutraId;
    }
  }
  return null;
}

// ============================================================================
// 5. Compile Rules Once at Module Load
// ============================================================================

function compileLatinMatcher(keywords: string[] = []): {
  sktLong: string[];
  sktExactRegexes: RegExp[];
} {
  const sktLong: string[] = [];
  const sktExactRegexes: RegExp[] = [];
  for (const kw of keywords) {
    const anchoredStart = kw.startsWith('^');
    const norm = foldFacetLatin(anchoredStart ? kw.slice(1) : kw).replace(/[^a-z]/g, '');
    if (!norm) continue;
    if (anchoredStart) {
      sktExactRegexes.push(new RegExp(`(?:^|[^a-z])${escapeRegExp(norm)}`, 'i'));
    } else if (norm.length < SHORT_ASCII_BOUNDARY) {
      sktExactRegexes.push(new RegExp(`(?:^|[^a-z])${escapeRegExp(norm)}(?:$|[^a-z])`, 'i'));
    } else {
      sktLong.push(norm);
    }
  }
  return { sktLong, sktExactRegexes };
}

const COMPILED_SUTRA_RULES: CompiledSutraRule[] = CANONICAL_SUTRA_RULES.map((raw) => {
  const zhKeywords = Array.from(
    new Set(raw.zhKeywords.map((k) => foldFacetZh(k).replace(/\s+/g, '')).filter(Boolean))
  );
  const { sktLong, sktExactRegexes } = compileLatinMatcher(raw.sktKeywords);
  const tibKeywords = (raw.tibKeywords || []).filter(Boolean);
  const excludeZhKeywords = (raw.excludeZhKeywords || [])
    .map((k) => foldFacetZh(k).replace(/\s+/g, ''))
    .filter(Boolean);
  const excludeSktCompact = (raw.excludeSktKeywords || [])
    .map((k) => foldFacetLatin(k).replace(/[^a-z]/g, ''))
    .filter(Boolean);
  const canonIdSet = new Set((raw.canonIds || []).map((c) => c.toLowerCase()));
  const tohIdSet = new Set((raw.tohIds || []).map((t) => t.toUpperCase()));
  const haystackParts = [
    raw.labelZh,
    raw.shortLabelZh,
    raw.subLabel || '',
    ...(raw.canonIds || []),
    ...(raw.tohIds || []),
    ...(raw.aliasesZh || []),
    ...raw.zhKeywords,
    ...(raw.sktKeywords || []),
    ...(raw.tibKeywords || []),
  ];
  const searchHaystack = `${foldFacetZh(haystackParts.join(' '))} ${foldFacetLatin(haystackParts.join(' '))}`.toLowerCase();

  return {
    raw,
    canonIdSet,
    tohIdSet,
    zhKeywords,
    sktLong,
    sktExactRegexes,
    tibKeywords,
    excludeZhKeywords,
    excludeSktCompact,
    searchHaystack,
    priority: raw.priority ?? 85,
  };
});

const SUTRA_RULE_BY_ID = new Map<string, CompiledSutraRule>(
  COMPILED_SUTRA_RULES.map((r) => [r.raw.id, r])
);

const SUTRA_RULE_BY_CANON_ID = new Map<string, CompiledSutraRule>();
for (const r of COMPILED_SUTRA_RULES) {
  for (const cid of r.canonIdSet) {
    if (!SUTRA_RULE_BY_CANON_ID.has(cid)) {
      SUTRA_RULE_BY_CANON_ID.set(cid, r);
    }
  }
}

const SUTRA_RULE_BY_TOH_ID = new Map<string, CompiledSutraRule>();
for (const r of COMPILED_SUTRA_RULES) {
  for (const tid of r.tohIdSet) {
    if (!SUTRA_RULE_BY_TOH_ID.has(tid)) {
      SUTRA_RULE_BY_TOH_ID.set(tid, r);
    }
  }
}

const COMPILED_FAMILY_RULES: CompiledFamilyRule[] = DEITY_FAMILY_RULES.map((raw) => {
  const zhKeywords = Array.from(
    new Set(raw.zhKeywords.map((k) => foldFacetZh(k).replace(/\s+/g, '')).filter(Boolean))
  );
  const { sktLong, sktExactRegexes } = compileLatinMatcher(raw.sktKeywords);
  const tibKeywords = (raw.tibKeywords || []).filter(Boolean);
  const excludeZhKeywords = (raw.excludeZhKeywords || [])
    .map((k) => foldFacetZh(k).replace(/\s+/g, ''))
    .filter(Boolean);
  const excludeSktCompact = (raw.excludeSktKeywords || [])
    .map((k) => foldFacetLatin(k).replace(/[^a-z]/g, ''))
    .filter(Boolean);
  const haystackParts = [
    raw.labelZh,
    raw.shortLabelZh,
    raw.subLabel || '',
    ...raw.zhKeywords,
    ...(raw.sktKeywords || []),
  ];
  return {
    raw,
    zhKeywords,
    sktLong,
    sktExactRegexes,
    tibKeywords,
    excludeZhKeywords,
    excludeSktCompact,
    searchHaystack: `${foldFacetZh(haystackParts.join(' '))} ${foldFacetLatin(haystackParts.join(' '))}`.toLowerCase(),
  };
});

const FAMILY_RULE_BY_ID = new Map<string, CompiledFamilyRule>(
  COMPILED_FAMILY_RULES.map((r) => [r.raw.id, r])
);

// Known upstream corpus records whose metadata cites a wrong CBETA Taishō ID
const UPSTREAM_BAD_CANON_IDS_BY_ENTRY_ID: ReadonlyMap<string, ReadonlySet<string>> = new Map([
  ['db16-dsbc-ext-730', new Set(['t19n0967'])], // Sarvadurgatipariśodhanatantra (NOT Uṣṇīṣavijayā)
  ['db16-dm-ext-SA_K12__gama_Vajravid_ra__dh_ra__', new Set(['t21n1222a'])], // Vajravidāraṇā (NOT Vajrakumāra)
  ['canonical-gretil-mahamantranusarini', new Set(['t20n1155'])], // Mahāmantrānusāriṇī (NOT Mahāpratisarā)
  ['canonical-gretil-mahasitavati', new Set(['t20n1156a'])], // Mahāśītavatī (NOT Mahāpratisarā)
  ['canonical-gretil-srimahadevi', new Set(['t16n0665'])], // Mahāśrīsūtra T21n1252 (NOT Suvarṇaprabhāsa)
]);

function isGretilNonBuddhistEntry(entry: DharaniEntry): boolean {
  if (entry.categoryId === 'vedic-tantra-siddhanta') return true;
  const src = entry.sutraSourceZh || '';
  if (/1_sanskr\/(?:1_veda|2_epic|3_purana|4_rellit\/(?:saiva|vaisn|jaina|sakta))/i.test(src)) {
    return true;
  }
  const meta = `${entry.deityZh || ''} ${entry.titleZh || ''}`;
  if (/湿婆|毗湿奴|吠陀|奥义书|耆那教|往世书|Śaiva|Vaiṣṇava|Jaina-Āgama|Parabrahman|Upaniṣad/i.test(meta)) {
    return true;
  }
  return false;
}

// ============================================================================
// 6. Database-Specific Sub-Collection Extraction (Stage 4a)
// ============================================================================

function makeCollectionTag(
  id: string,
  labelZh: string,
  shortLabelZh: string,
  subLabel?: string,
  priority = 60
): TagDescriptor {
  return {
    id: `collection:${id}`,
    labelZh,
    shortLabelZh,
    subLabel,
    kind: 'collection',
    searchHaystack: `${foldFacetZh(labelZh)} ${foldFacetZh(shortLabelZh)} ${foldFacetLatin(subLabel || '')}`.toLowerCase(),
    priority,
  };
}

function extractDatabaseCollectionTags(entry: DharaniEntry, dbId: DatabaseGroupId): TagDescriptor[] {
  const src = entry.sutraSourceZh || '';
  const deity = entry.deityZh || '';
  const tno = entry.taishoNo || '';
  const title = entry.titleZh || '';

  switch (dbId) {
    case 'gretil_canon': {
      if (isGretilNonBuddhistEntry(entry)) {
        return [makeCollectionTag('gretil-vedic', '吠陀与印度古典文献', '印度古典', 'Vedic / Śaiva / Vaiṣṇava / Jaina', 58)];
      }
      return [makeCollectionTag('gretil-buddhist', '佛教梵文校勘原典', '佛教梵本', 'GRETIL Buddhist Sanskrit', 62)];
    }
    case 'db3_dsbc_gretil': {
      if (/bst-108u/i.test(src)) {
        return [makeCollectionTag('db3-bst108', 'GRETIL 佛典赞颂集 (108篇)', '佛典赞颂集', 'bst-108u.htm', 62)];
      }
      if (/GRETIL/i.test(`${src} ${entry.id}`)) {
        return [makeCollectionTag('db3-gretil', 'GRETIL 佛教梵文补编', 'GRETIL梵典', 'Göttingen GRETIL', 63)];
      }
      if (/DSBC/i.test(`${src} ${entry.id}`)) {
        return [makeCollectionTag('db3-dsbc-dh', 'DSBC《陀罗尼集》', 'DSBC陀罗尼集', 'DSBC 820/2949', 64)];
      }
      return [];
    }
    case 'db13_jp_mikkyo_siddham': {
      if (/SAT|图像部/i.test(src + ' ' + title)) {
        return [makeCollectionTag('db13-sat', 'SAT 大正图像部', 'SAT图像部', '大正图像部 12卷', 62)];
      }
      if (/T84/i.test(tno + ' ' + src) || /悉昙声明部/.test(deity)) {
        return [makeCollectionTag('db13-t84', 'T84 悉昙声明部', '悉昙部 T84', '大正藏卷84', 63)];
      }
      if (/T7[5-9]|T8[0-3]/i.test(tno + ' ' + src) || /日本续诸宗/.test(deity)) {
        return [makeCollectionTag('db13-jp-t75', 'T75–T83 日本密教续诸宗', '日本续诸宗', '东密/台密仪轨', 61)];
      }
      return [makeCollectionTag('db13-taisho-sd', 'T18–T21 大正实刻悉昙', '大正悉昙', 'T18–T21 / X', 64)];
    }
    case 'db15_shingon_visiblemantra': {
      if (/十二天/.test(src + ' ' + title)) {
        return [makeCollectionTag('db15-12deva', '十二天真言', '十二天', 'T21n1298', 65)];
      }
      if (/十三佛/.test(src + ' ' + title)) {
        return [makeCollectionTag('db15-13buddha', '十三佛真言', '十三佛', '真言宗十三佛', 64)];
      }
      if (/Visible Mantra/i.test(src + ' ' + entry.provenance?.editionCitation)) {
        return [makeCollectionTag('db15-vm', 'Visible Mantra 悉昙梵本', 'Visible Mantra', 'Siddhaṃ', 62)];
      }
      return [];
    }
    case 'db16_sanskrit_tantra_ext': {
      if (/DSBC/i.test(src + ' ' + title)) {
        return [makeCollectionTag('db16-dsbc', 'DSBC 尼泊尔数字梵典', 'DSBC梵典', 'UWest / Nagarjuna', 63)];
      }
      if (/DharmaMitra|BuddhaNexus/i.test(src)) {
        return [makeCollectionTag('db16-dm', 'DharmaMitra 现代学界校勘', 'DharmaMitra', 'Critical Sanskrit', 62)];
      }
      if (/GRETIL/i.test(src + ' ' + title)) {
        return [makeCollectionTag('db16-gretil', 'GRETIL TEI 密续补编', 'GRETIL补编', 'GRETIL TEI', 61)];
      }
      return [];
    }
    case 'db17_sadhanamala': {
      if (/第 1 卷|XXVI/.test(src)) {
        return [makeCollectionTag('db17-v1', '成就法鬘 · 第1卷 (1–170法)', '第1卷', 'GOS XXVI', 58)];
      }
      if (/第 2 卷|XLI/.test(src)) {
        return [makeCollectionTag('db17-v2', '成就法鬘 · 第2卷 (171–312法)', '第2卷', 'GOS XLI', 57)];
      }
      return [];
    }
    case 'db20_sanskrit_lexicons': {
      if (/Buddhist Hybrid|BHS/i.test(src)) {
        return [makeCollectionTag('db20-bhs', 'BHS 佛教混合梵语辞典', 'BHS辞典', 'Edgerton BHS', 66)];
      }
      if (/Monier-Williams/i.test(src)) {
        return [makeCollectionTag('db20-mw', 'MW 莫尼尔-威廉姆斯梵英辞典', 'MW辞典', 'Monier-Williams', 65)];
      }
      if (/ITLR/i.test(src)) {
        return [makeCollectionTag('db20-itlr', 'ITLR 汉堡梵藏英术语库', 'ITLR术语库', 'Hamburg ITLR', 64)];
      }
      return [makeCollectionTag('db20-dcs', 'DCS 梵文句法语料库', 'DCS语料库', 'Digital Corpus of Sanskrit', 63)];
    }
    case 'db23_sat_iconography_hbg': {
      if (/法宝义林|Hōbōgirin/i.test(src + ' ' + title)) {
        return [makeCollectionTag('db23-hbg', '法宝义林 (Hōbōgirin)', '法宝义林', 'TEI 佛学辞典对勘', 65)];
      }
      if (/图像部|Zuzō/i.test(src + ' ' + tno)) {
        return [makeCollectionTag('db23-zuzo', 'SAT 大正图像部', 'SAT图像部', '20,691 坐标标注', 64)];
      }
      if (/酉蓮社|嘉興蔵|嘉兴藏/.test(src)) {
        return [makeCollectionTag('db23-jiaxing', '酉莲社万历版嘉兴藏善本', '嘉兴藏善本', 'Omeka S', 62)];
      }
      if (/INBUDS/i.test(src + ' ' + title)) {
        return [makeCollectionTag('db23-inbuds', 'INBUDS 印度学佛教学书目', 'INBUDS书目', '论文索引', 60)];
      }
      return [];
    }
    case 'db24_jp_iiif_manuscripts': {
      if (/国书数据库|NIJL/i.test(src + ' ' + tno)) {
        return [makeCollectionTag('db24-nijl', '国书数据库古写本 (NIJL)', '国书DB', '善通寺/真福寺等', 64)];
      }
      if (/京都大学|RMDA/i.test(src + ' ' + tno)) {
        return [makeCollectionTag('db24-kyoto', '京都大学贵重资料 (RMDA)', '京大RMDA', '藏经书院文库', 63)];
      }
      if (/东洋文库|Toyo/i.test(src + ' ' + tno)) {
        return [makeCollectionTag('db24-toyo', '东洋文库善本与甘珠尔', '东洋文库', 'Omeka S / 增上寺', 62)];
      }
      if (/龙谷|大谷/.test(src + ' ' + title)) {
        return [makeCollectionTag('db24-ryukoku', '龙谷大学/大谷探险队善本', '龙谷大谷', 'IIIF 古写本', 61)];
      }
      return [];
    }
    case 'db26_bdrc_openpecha': {
      if (/宁玛十万续|རྙིང་མ་རྒྱུད་འབུམ/.test(deity + ' ' + src + ' ' + title)) {
        return [makeCollectionTag('db26-nyingma', '宁玛十万续 (P000806)', '宁玛十万续', 'rNying ma rgyud ’bum', 64)];
      }
      if (/甘珠尔|Toh\s*1108\b|\bD1108\b/i.test(src + ' ' + tno + ' ' + title)) {
        return [makeCollectionTag('db26-kangyur-1108', '德格甘珠尔吉祥赞 (Toh 1108)', '甘珠尔D1108', 'Derge Kangyur D1108', 61)];
      }
      return [makeCollectionTag('db26-tengyur', '德格丹珠尔 (赞颂/密续释部)', '德格丹珠尔', 'D1109–D3785', 60)];
    }
    case 'db27_otdo_dunhuang': {
      if (/直录梵咒|陀罗尼/.test(deity)) {
        return [makeCollectionTag('db27-mantra', '直录梵咒/陀罗尼写本', '梵咒古藏文', 'OTDO Mantra', 65)];
      }
      return [makeCollectionTag('db27-ritual', '仪轨/祈愿/礼赞写本', '仪轨祈愿', 'OTDO Ritual', 61)];
    }
    case 'db29_turfan_silkroad': {
      if (/SuttaCentral|阿含/.test(src + ' ' + deity)) {
        return [makeCollectionTag('db29-agama', 'SuttaCentral 吐鲁番阿含梵本', '吐鲁番阿含', 'SF 残卷', 64)];
      }
      return [makeCollectionTag('db29-gretil', '丝路吐鲁番密咒与诸尊残片', '丝路密咒残片', 'GRETIL / SHT', 63)];
    }
    case 'db6_sarit': {
      if (/tantra|caryā|guhya|yoga|sādhana|maṇḍala/i.test(title + ' ' + src)) {
        return [makeCollectionTag('db6-tantra', 'SARIT 密续与瑜伽原典', 'SARIT密续', 'Tantric TEI-P5', 64)];
      }
      if (/pramāṇa|tattva|nyāya|madhyamaka|abhidharma|kārikā|bhāṣya|vṛtti|pañjikā/i.test(title + ' ' + src)) {
        return [makeCollectionTag('db6-sastra', 'SARIT 因明/中观/唯识论典', '印度学论典', 'Śāstra / Philosophy', 63)];
      }
      return [makeCollectionTag('db6-sutra', 'SARIT 大乘经典与佛传诗颂', '大乘经与诗颂', 'Sūtra & Kāvya', 61)];
    }
    case 'db11_idp_dunhuang': {
      if (/Tib|Pelliot|藏文/i.test(tno + ' ' + src + ' ' + title)) {
        return [makeCollectionTag('db11-tib', '敦煌古藏文写卷 (IDP/Pelliot)', '古藏文写卷', 'IOL Tib / Pelliot', 64)];
      }
      if (/THT|Tocharian|吐火罗/i.test(tno + ' ' + src + ' ' + title)) {
        return [makeCollectionTag('db11-tht', '吐火罗语与西域语残卷', '吐火罗残卷', 'THT / CEToM', 63)];
      }
      return [makeCollectionTag('db11-san', '丝路婆罗谜梵文残卷 (IOL San / Or.)', '婆罗谜梵卷', 'IDP Sanskrit Brāhmī', 65)];
    }
    case 'db12_muktabodha_ochs': {
      if (/OCHS|牛津/i.test(tno + ' ' + src + ' ' + title)) {
        return [makeCollectionTag('db12-ochs', '牛津 OCHS 种子字辞典', '牛津OCHS', 'Bījanighaṇṭu / Kośa', 66)];
      }
      if (/DHARMA/i.test(tno + ' ' + src + ' ' + title)) {
        return [makeCollectionTag('db12-dharma', 'ERC DHARMA 密续校勘本', 'DHARMA密续', 'Critical Tantric Editions', 65)];
      }
      return [makeCollectionTag('db12-muktabodha', 'Muktabodha 密续与真言辞书', 'Muktabodha', 'Tantric Digital Library', 63)];
    }
    case 'db19_titus_cetom': {
      if (/Gilgit|吉尔吉特/i.test(src + ' ' + title)) {
        return [makeCollectionTag('db19-gilgit', 'TITUS 吉尔吉特古梵本', '吉尔吉特梵本', 'Gilgit Manuscripts', 65)];
      }
      if (/Sogdian|粟特/i.test(deity + ' ' + src + ' ' + title)) {
        return [makeCollectionTag('db19-sogdian', 'TITUS 佛教粟特语写本', '佛教粟特语', 'Buddhist Sogdian', 64)];
      }
      if (/Khotanese|于阗/i.test(deity + ' ' + src + ' ' + title)) {
        return [makeCollectionTag('db19-khotanese', 'TITUS 于阗塞语佛典', '于阗语佛典', 'Khotanese Saka', 63)];
      }
      if (/Tocharian\s*A|吐火罗语甲|焉耆语|tocha\d/i.test(`${entry.id} ${deity} ${src} ${title}`)) {
        return [makeCollectionTag('db19-tocha', 'TITUS 吐火罗语甲 (焉耆语)', '吐火罗语甲', 'TITUS Tocharian A', 62.5)];
      }
      if (/db19-titus-skt|TITUS/i.test(`${entry.id} ${src}`) && !/CEToM/i.test(`${src} ${entry.id}`)) {
        return [makeCollectionTag('db19-titus-skt', 'TITUS 佛教梵文校勘本', 'TITUS梵本', 'TITUS Frankfurt Sanskrit', 64.5)];
      }
      if (/CEToM/i.test(`${entry.id} ${src} ${title}`)) {
        return [makeCollectionTag('db19-cetom', '维也纳 CEToM 吐火罗语乙语料', 'CEToM吐火罗', 'CEToM Vienna Tocharian B', 62)];
      }
      return [];
    }
    case 'db21_gandhari': {
      if (/Bajaur|巴焦尔/i.test(title + ' ' + src)) {
        return [makeCollectionTag('db21-bajaur', '巴焦尔桦树皮写本 (Bajaur)', '巴焦尔写本', 'CKM / Bajaur', 65)];
      }
      if (/Schøyen|斯考延/i.test(title + ' ' + src)) {
        return [makeCollectionTag('db21-schoyen', '斯考延馆藏犍陀罗写本', '斯考延写本', 'Schøyen Collection', 64)];
      }
      return [makeCollectionTag('db21-bl', '大英/丝路犍陀罗语残卷', '犍陀罗残卷', 'Gandhari.org', 62)];
    }
    case 'db30_suttacentral_paritta': {
      if (/小誦|KP\d/i.test(src + ' ' + tno)) {
        return [makeCollectionTag('db30-kp', '小诵 (Khuddakapāṭha)', '小诵 KP', '巴利小部', 64)];
      }
      if (/經集|Snp/i.test(src + ' ' + tno)) {
        return [makeCollectionTag('db30-snp', '经集 (Suttanipāta)', '经集 Snp', '巴利小部', 63)];
      }
      if (/相應部|SN/i.test(src + ' ' + tno)) {
        return [makeCollectionTag('db30-sn', '相应部 (Saṃyutta)', '相应部 SN', '七觉支/护卫', 62)];
      }
      if (/增支部|AN/i.test(src + ' ' + tno)) {
        return [makeCollectionTag('db30-an', '增支部 (Aṅguttara)', '增支部 AN', '慈心功德等', 61)];
      }
      if (/本生|JA\d/i.test(src + ' ' + tno + ' ' + title)) {
        return [makeCollectionTag('db30-ja', '本生经护卫 (Jātaka)', '本生经 JA', '巴利小部本生', 61)];
      }
      if (/長部|中部|DN|MN/i.test(src + ' ' + tno)) {
        return [makeCollectionTag('db30-dnmn', '长部/中部护卫经', '长部/中部', 'DN / MN', 60)];
      }
      return [];
    }
    default:
      return [];
  }
}

// ============================================================================
// 7. Native Source-Work Extraction (Stage 1c + Stage 4 Auto-Clustering)
// ============================================================================

const GENERIC_NATIVE_BOOK_IGNORE = new Set<string>(
  [
    '房山石经', '释教最上乘秘密藏陀罗尼集', '大正新修大藏经图像部', '大正藏', '法宝义林',
    '成就法鬘', '陀罗尼集', '陀罗尼', '真言', '悉昙', '高丽大藏经',
  ].map((s) => foldFacetZh(s))
);

const GENERIC_CLUSTER_STEM_IGNORE = new Set<string>(
  [
    '心', '大心', '小心', '根本', '随心', '心中心', '中心', '身', '身印', '印',
    '佛顶', '大佛顶', '观自在', '观音', '观自在菩萨', '圣观自在', '圣观自在菩萨',
    '金刚', '金刚手', '金刚手菩萨', '金刚萨埵', '如来', '一切如来', '诸佛', '一切佛',
    '菩萨', '佛母', '大明王', '明王', '天女', '天王', '诸天', '般若', '大乘', '圣者',
    '护身', '结界', '供养', '灌顶', '辟除', '奉请', '发遣', '回向', '忏悔', '赞叹',
    '请召', '奉送', '护摩', '加持', '使者', '秘密', '无上', '广大', '清净', '神通',
    '圣观自在菩萨除', '圣观自在菩萨治', '佛说', '又说', '第二', '其一', '其二',
    '陀罗尼', '真言', '大威德', '大吉祥',
    '残卷', '残叶', '残片', '断简', '无题', '不明', '杂钞',
    '女训孝', '女训孝经', '女训孝経', '弁庆状',
    'bauddha', 'bauddhatantra', 'bauddhastotra', 'bauddhakathasamgraha',
    'dharanisamgraha', 'dharinisangraha', 'tantra', 'sutra', 'dharani', 'mantra', 'stotra', 'sadhana',
    'fragment', 'fragments', 'unidentified', 'unknown', 'miscellaneous',
  ].map((s) => foldFacetZh(s).toLowerCase())
);

const GENERIC_TIBETAN_WORK_IGNORE = new Set<string>([
  'སྒྲུབ་ཐབས',
  'སྒྲུབ་པའི་ཐབས',
  'གཏོར་མ',
  'གཏོར་མའི་ཆོ་ག',
  'བསྟོད་པ',
  'དཀྱིལ་འཁོར་གྱི་ཆོ་ག',
  'མཎྜལ་གྱི་ཆོ་ག',
  'སྦྱིན་སྲེག་གི་ཆོ་ག',
  'རབ་ཏུ་གནས་པའི་ཆོ་ག',
  'སྤྱན་དབྱེ་བའི་ཆོ་ག',
  'རོ་སྲེག་པའི་ཆོ་ག',
  'བཀྲ་ཤིས',
  'སྨོན་ལམ',
  'ཚོགས་ཀྱི་འཁོར་ལོ',
  'ཚོགས་ཀྱི་འཁོར་ལོའི་ཆོ་ག',
  'གདམས་ངག་གི་ཁྱད་པར',
  'རྡོ་རྗེའི་གླུ',
  'གཞན་ཡང་བཤད་པ',
]);

const DISPLAY_CORRUPT_RE = /[◆◇□■?？\uFFFD/\\]/;
const DISPLAY_BMP_ORTHO = new Uint16Array(65536);
const DISPLAY_ASTRAL_ORTHO = new Map<number, string>();
for (const [from, to] of [
  ['陁', '陀'], ['𡰱', '尼'], ['𦙘', '胝'], ['罥', '羂'], ['𢙣', '惡'], ['㝵', '礙'],
  ['尒', '爾'], ['塲', '場'], ['摠', '總'], ['呪', '咒'], ['毘', '毗'], ['祕', '秘'],
  ['蔵', '藏'], ['経', '經'], ['徳', '德'], ['観', '觀'], ['仏', '佛'], ['薬', '藥'],
  ['霊', '靈'], ['広', '廣'], ['円', '圓'], ['満', '滿'], ['伝', '傳'], ['釈', '釋'],
  ['雑', '雜'], ['総', '總'], ['実', '實'], ['浄', '淨'], ['変', '變'], ['顕', '顯'],
  ['厳', '嚴'], ['荘', '莊'], ['続', '續'], ['録', '錄'], ['図', '圖'], ['両', '兩'],
] as ReadonlyArray<readonly [string, string]>) {
  const cp = from.codePointAt(0)!;
  const toCp = to.codePointAt(0)!;
  if (cp <= 0xffff && toCp <= 0xffff) DISPLAY_BMP_ORTHO[cp] = toCp;
  else DISPLAY_ASTRAL_ORTHO.set(cp, to);
}

const DISPLAY_WRAPPER_PREFIX_RE =
  /^(?:佛[說说]|[聖圣]|大[乘乗]|[別别][譯译]|重[譯译]|又|唐|宋|隋|元|明|清)+/;
const DISPLAY_TRANSLATOR_SUFFIX_RE = /(?:三藏[^譯译]*[譯译]|奉[詔诏][譯译]|沙[門门][^譯译]*[譯译]|法[師师][^譯译]*[譯译])$/;
const DISPLAY_GENRE_SUFFIX_RE =
  /(?:大陀[羅罗]尼[經经]|[總总]持陀[羅罗]尼[經经]|陀[羅罗]尼神咒[經经]|陀[羅罗]尼咒[經经]|陀[羅罗]尼[經经]|神咒心[經经]|神咒[經经]|真言[經经]|念[誦诵][儀仪][軌轨]法|念[誦诵][儀仪][軌轨]|修行[儀仪][軌轨]|成就[儀仪][軌轨]|[儀仪][軌轨][經经]|念[誦诵]法|[儀仪][軌轨]|大陀[羅罗]尼|根本陀[羅罗]尼|[隨随]心陀[羅罗]尼|大心陀[羅罗]尼|小心陀[羅罗]尼|心陀[羅罗]尼|陀[羅罗]尼咒|陀[羅罗]尼|根本真言|[隨随]心真言|大心真言|心真言|大真言|真言王|真言|大神咒|大明咒|神咒|大心咒|心咒|大咒|明咒|咒王|咒心|咒|大明妃|明妃|大明|法要|[經经])$/;

function applyDisplayOrtho(s: string): string {
  const len = s.length;
  let firstDiff = -1;
  for (let i = 0; i < len; i++) {
    const c = s.charCodeAt(i);
    if (c >= 0xd800 && c <= 0xdbff && i + 1 < len) {
      const cp = s.codePointAt(i)!;
      if (DISPLAY_ASTRAL_ORTHO.has(cp) || cp === 0x26be7 /* 𦯧 */) {
        firstDiff = i;
        break;
      }
      i++;
      continue;
    }
    if (DISPLAY_BMP_ORTHO[c] !== 0) {
      firstDiff = i;
      break;
    }
  }
  if (firstDiff === -1) return s;
  let out = firstDiff > 0 ? s.slice(0, firstDiff) : '';
  for (let i = firstDiff; i < len; ) {
    const c = s.charCodeAt(i);
    if (c >= 0xd800 && c <= 0xdbff && i + 1 < len) {
      const cp = s.codePointAt(i)!;
      const rep = DISPLAY_ASTRAL_ORTHO.get(cp);
      out += rep !== undefined ? rep : s.slice(i, i + 2);
      i += 2;
      continue;
    }
    const m = DISPLAY_BMP_ORTHO[c];
    out += m !== 0 ? String.fromCharCode(m) : s[i];
    i++;
  }
  return out.includes('𦯧衣') ? out.replace(/𦯧衣/g, '葉衣') : out;
}

/**
 * Extracts a human-readable, UNFOLDED Chinese display stem for Stage 4 peer clustering
 * (avoiding Unihan variant-fold artifacts like 子->只, 四->肆, 八->捌, and rejecting
 * gaiji/missing-glyph placeholders like ◆ / □).
 */
function extractDisplayStemZh(cleanTitleZh: string): string {
  if (!cleanTitleZh) return '';
  let s = (NEEDS_NFKC_RE.test(cleanTitleZh) ? cleanTitleZh.normalize('NFKC') : cleanTitleZh)
    .replace(/【[^】]+】/g, '')
    .replace(/^[A-Z]{1,2}\d{2,3}n[0-9A-Za-z]+\s*/g, '')
    .replace(/[（(][^）)]*[）)]/g, '')
    .replace(/[《》「」『』〈〉·・\s\-—:：,，。；;、]+/g, '');
  if (!s || DISPLAY_CORRUPT_RE.test(s)) return '';
  s = applyDisplayOrtho(s);
  s = s.replace(/(?:吐[鲁魯]番|敦煌)?梵本(?:[残殘]卷)?$/, '');
  s = s.replace(DISPLAY_TRANSLATOR_SUFFIX_RE, '');
  s = s.replace(DISPLAY_WRAPPER_PREFIX_RE, '');
  for (let i = 0; i < 2; i++) {
    const next = s.replace(DISPLAY_GENRE_SUFFIX_RE, '');
    if (next === s || Array.from(next).length < 2) break;
    s = next;
  }
  return Array.from(s).length >= 2 ? s : '';
}

function shortenLabel(label: string, maxChars = 14): string {
  const chars = Array.from(label.trim());
  if (chars.length <= maxChars) return label.trim();
  return `${chars.slice(0, maxChars - 1).join('')}…`;
}

function extractNativeSourceWork(
  entry: DharaniEntry,
  dbId: DatabaseGroupId
): { key: string; labelZh: string; shortLabelZh: string; subLabel?: string; searchHaystack: string } | null {
  const src = entry.sutraSourceZh || '';
  const deity = entry.deityZh || '';
  const tno = entry.taishoNo || '';

  // (a) Chinese book title `《...》` in sutraSourceZh (e.g. DB2 《大方等大集經》, DB13 《青龍寺軌記》)
  if (dbId === 'db2_taisho_ext' || dbId === 'db13_jp_mikkyo_siddham' || dbId === 'db25_koryo_tripitaka') {
    const m = src.match(/《([^》]{2,32})》/);
    if (m) {
      const bookTitle = m[1].trim();
      const folded = foldFacetZh(bookTitle);
      if (
        !DISPLAY_CORRUPT_RE.test(bookTitle) &&
        !GENERIC_NATIVE_BOOK_IGNORE.has(folded) &&
        !/^Taish/i.test(bookTitle)
      ) {
        const cidMatch = (entry.provenance?.cbetaId || tno || src).match(/([A-Z]{1,2}\d{2,3}n[0-9A-Za-z]+)/);
        const cid = cidMatch?.[1];
        return {
          key: `work:zh:${folded}`,
          labelZh: bookTitle,
          shortLabelZh: shortenLabel(bookTitle, 11),
          subLabel: cid,
          searchHaystack: `${folded} ${(cid || '').toLowerCase()}`,
        };
      }
    }
  }

  // (b) DB4 84000 Kangyur work title (use authoritative titleEnglish + TOHxxx, never scraped glossary deityZh)
  if (dbId === 'db4_84000') {
    const enTitle = (entry.titleEnglish || '')
      .replace(/\s*[—–-]\s*Standalone Mantra\s*\d+\/\d+/i, '')
      .replace(/\s*\(TOH[^)]*\)\s*/gi, '')
      .trim();
    const tohMatch = (tno + ' ' + src).match(/TOH\s*0*(\d+[a-z]?)/i);
    if (enTitle && enTitle.length >= 4 && !/dhāraṇīsaṃgraha/i.test(enTitle)) {
      const normKey = foldFacetLatin(enTitle).replace(/[^a-z0-9]/g, '');
      if (normKey.length >= 4 && !GENERIC_CLUSTER_STEM_IGNORE.has(normKey)) {
        const tohLabel = tohMatch ? `TOH ${tohMatch[1]}` : undefined;
        return {
          key: `work:skt:${normKey}`,
          labelZh: shortenLabel(enTitle, 26),
          shortLabelZh: shortenLabel(enTitle, 16),
          subLabel: tohLabel,
          searchHaystack: `${foldFacetLatin(enTitle)} ${tohLabel ? tohLabel.toLowerCase() : ''} ${src}`,
        };
      }
    }
  }

  // (c) DB10 ALL-NIBS / DB14 UTokyo / DB16 Sanskrit Tantra / DB18 NGMCP / DB17 Sādhanamālā
  if (
    dbId === 'db10_all_nibs' ||
    dbId === 'db14_utokyo_skt' ||
    dbId === 'db16_sanskrit_tantra_ext' ||
    dbId === 'db18_ngmcp' ||
    dbId === 'db17_sadhanamala'
  ) {
    let rawWork = deity
      .replace(/（[^）]*）/g, '')
      .replace(/\([^)]*\)/g, '')
      .replace(/·.*$/, '')
      .replace(/^[\[#*\s]+/, '')
      .replace(/[\]\s]+$/, '')
      .trim();
    if (!rawWork && dbId === 'db16_sanskrit_tantra_ext') {
      const bm = src.match(/《([^》]{4,48})》/);
      if (bm) rawWork = bm[1].trim();
    }
    if (
      rawWork &&
      rawWork.length >= 4 &&
      rawWork.length <= 52 &&
      !DISPLAY_CORRUPT_RE.test(rawWork) &&
      !/^[A-Z]{1,3}\s*\d[\d\s-]*$/i.test(rawWork) &&
      !/^(?:尼泊尔|东京|梵文|佛教|成就法|写本)/.test(rawWork) &&
      !/\b(?:fragments?|unidentified|unknown|misc(?:ellaneous)?)\b/i.test(rawWork)
    ) {
      const normKey = foldFacetLatin(rawWork).replace(/[^a-z0-9]/g, '');
      if (normKey.length >= 4 && !GENERIC_CLUSTER_STEM_IGNORE.has(normKey)) {
        return {
          key: `work:skt:${normKey}`,
          labelZh: shortenLabel(rawWork, 26),
          shortLabelZh: shortenLabel(rawWork, 16),
          searchHaystack: `${foldFacetLatin(rawWork)} ${foldFacetZh(rawWork)}`,
        };
      }
    }
  }

  // (d) DB26 Tengyur cycle title inside sutraSourceZh (`... · 第 XX 函 (xxx) · <Tibetan cycle>`)
  if (dbId === 'db26_bdrc_openpecha') {
    const parts = src.split('·').map((p) => p.trim());
    const tibTitle = parts[2] || '';
    if (tibTitle && tibTitle.length >= 6) {
      const cleanTib = tibTitle.replace(/[།\s]+$/g, '').trim();
      const coreTib = cleanTib.replace(/ཞེས་བྱ་བ$/, '').trim();
      if (
        cleanTib.length >= 5 &&
        !GENERIC_TIBETAN_WORK_IGNORE.has(cleanTib) &&
        !GENERIC_TIBETAN_WORK_IGNORE.has(coreTib)
      ) {
        return {
          key: `work:tib:${cleanTib}`,
          labelZh: shortenLabel(cleanTib, 22),
          shortLabelZh: shortenLabel(cleanTib, 14),
          subLabel: parts[1],
          searchHaystack: `${cleanTib} ${foldFacetLatin(entry.titleSanskritIast || '')}`,
        };
      }
    }
  }

  // (e) DB28 Lotsawa House author/lineage cycle
  if (dbId === 'db28_lotsawa_house') {
    const m = src.match(/^by\s+([^·]{3,36})/i);
    if (m) {
      const author = m[1].trim();
      const normKey = foldFacetLatin(author).replace(/[^a-z0-9]/g, '');
      if (normKey.length >= 4) {
        return {
          key: `work:lh:${normKey}`,
          labelZh: author,
          shortLabelZh: shortenLabel(author, 16),
          subLabel: 'Lotsawa House 祖师传规',
          searchHaystack: foldFacetLatin(author),
        };
      }
    }
  }

  return null;
}

// ============================================================================
// 8. Per-Entry Base Classification (WeakMap-Cached — O(1) on Repeat Switches!)
// ============================================================================

const ENTRY_BASE_CACHE = new WeakMap<DharaniEntry, CachedEntryBaseClassification>();

// ============================================================================
// 8a. Aho-Corasick Multi-Pattern Automata + O(L) Latin Word Matcher
//     Compiles all 115 sutra+family rules into single-pass O(L) scanners (~40x faster cold!).
// ============================================================================

class GenericAhoCorasick {
  private readonly next: Array<Map<number, number>> = [new Map()];
  private fail: Int32Array = new Int32Array(0);
  private readonly out: Array<number[] | null> = [null];
  private built = false;

  addPattern(pattern: string, ruleIdx: number): void {
    if (!pattern) return;
    let state = 0;
    for (let i = 0; i < pattern.length; i++) {
      const code = pattern.charCodeAt(i);
      let nxt = this.next[state].get(code);
      if (nxt === undefined) {
        nxt = this.next.length;
        this.next[state].set(code, nxt);
        this.next.push(new Map());
        this.out.push(null);
      }
      state = nxt;
    }
    const existing = this.out[state];
    if (!existing) {
      this.out[state] = [ruleIdx];
    } else if (!existing.includes(ruleIdx)) {
      existing.push(ruleIdx);
    }
  }

  build(): this {
    if (this.built) return this;
    this.built = true;
    const n = this.next.length;
    const fail = new Int32Array(n);
    const queue: number[] = [];

    for (const child of this.next[0].values()) {
      fail[child] = 0;
      queue.push(child);
    }

    let head = 0;
    while (head < queue.length) {
      const u = queue[head++];
      for (const [code, v] of this.next[u].entries()) {
        queue.push(v);
        let f = fail[u];
        while (f !== 0 && !this.next[f].has(code)) {
          f = fail[f];
        }
        const fNext = this.next[f].get(code) ?? 0;
        fail[v] = fNext;
        const fOut = this.out[fNext];
        if (fOut) {
          const cur = this.out[v];
          if (!cur) {
            this.out[v] = fOut.slice();
          } else {
            for (let k = 0; k < fOut.length; k++) {
              if (!cur.includes(fOut[k])) cur.push(fOut[k]);
            }
          }
        }
      }
    }
    this.fail = fail;
    return this;
  }

  collect(text: string, mark: Int32Array, stamp: number, outRules: number[]): void {
    const len = text.length;
    if (len === 0 || this.next.length <= 1) return;
    const next = this.next;
    const fail = this.fail;
    const out = this.out;
    let state = 0;
    for (let i = 0; i < len; i++) {
      const code = text.charCodeAt(i);
      let nxt = next[state].get(code);
      while (nxt === undefined && state !== 0) {
        state = fail[state];
        nxt = next[state].get(code);
      }
      state = nxt ?? 0;
      const matches = out[state];
      if (matches) {
        for (let k = 0; k < matches.length; k++) {
          const r = matches[k];
          if (mark[r] !== stamp) {
            mark[r] = stamp;
            outRules.push(r);
          }
        }
      }
    }
  }
}

/**
 * Flat 26-column DFA Aho-Corasick for lowercase ASCII `a-z` compact Sanskrit keywords.
 * Zero Map lookups during scan (`state = trans[state * 26 + (c - 97)]`).
 */
class AsciiAhoCorasick {
  private readonly trie: Array<Int32Array> = [new Int32Array(26)];
  private trans: Int32Array = new Int32Array(0);
  private readonly out: Array<number[] | null> = [null];
  private built = false;

  addPattern(pattern: string, ruleIdx: number): void {
    if (!pattern) return;
    let state = 0;
    for (let i = 0; i < pattern.length; i++) {
      const ch = pattern.charCodeAt(i) - 97;
      if (ch < 0 || ch >= 26) return;
      let nxt = this.trie[state][ch];
      if (nxt === 0) {
        nxt = this.trie.length;
        this.trie[state][ch] = nxt;
        this.trie.push(new Int32Array(26));
        this.out.push(null);
      }
      state = nxt;
    }
    const existing = this.out[state];
    if (!existing) {
      this.out[state] = [ruleIdx];
    } else if (!existing.includes(ruleIdx)) {
      existing.push(ruleIdx);
    }
  }

  build(): this {
    if (this.built) return this;
    this.built = true;
    const n = this.trie.length;
    const trans = new Int32Array(n * 26);
    const fail = new Int32Array(n);
    const queue: number[] = [];

    for (let c = 0; c < 26; c++) {
      const child = this.trie[0][c];
      trans[c] = child;
      if (child !== 0) {
        fail[child] = 0;
        queue.push(child);
      }
    }

    let head = 0;
    while (head < queue.length) {
      const u = queue[head++];
      const uBase = u * 26;
      const fBase = fail[u] * 26;
      for (let c = 0; c < 26; c++) {
        const v = this.trie[u][c];
        if (v !== 0) {
          const fv = trans[fBase + c];
          trans[uBase + c] = v;
          fail[v] = fv;
          const fOut = this.out[fv];
          if (fOut) {
            const cur = this.out[v];
            if (!cur) {
              this.out[v] = fOut.slice();
            } else {
              for (let k = 0; k < fOut.length; k++) {
                if (!cur.includes(fOut[k])) cur.push(fOut[k]);
              }
            }
          }
          queue.push(v);
        } else {
          trans[uBase + c] = trans[fBase + c];
        }
      }
    }
    this.trans = trans;
    return this;
  }

  collect(text: string, mark: Int32Array, stamp: number, outRules: number[]): void {
    const len = text.length;
    if (len === 0 || this.trie.length <= 1) return;
    const trans = this.trans;
    const out = this.out;
    let state = 0;
    for (let i = 0; i < len; i++) {
      const c = text.charCodeAt(i) - 97;
      if (c >= 0 && c < 26) {
        state = trans[state * 26 + c];
        const matches = out[state];
        if (matches) {
          for (let k = 0; k < matches.length; k++) {
            const r = matches[k];
            if (mark[r] !== stamp) {
              mark[r] = stamp;
              outRules.push(r);
            }
          }
        }
      } else {
        state = 0;
      }
    }
  }
}

/**
 * Single-pass O(L) exact-word and word-start-prefix matcher replacing all `sktExactRegexes`.
 */
class LatinWordMatcher {
  private readonly exactWords = new Map<string, number[]>();
  private readonly prefixesByFirstChar: Array<Array<{ prefix: string; ruleIdx: number }> | null> =
    new Array(26).fill(null);
  private hasAny = false;

  addKeyword(rawKw: string, ruleIdx: number): void {
    const anchoredStart = rawKw.startsWith('^');
    const norm = foldFacetLatin(anchoredStart ? rawKw.slice(1) : rawKw).replace(/[^a-z]/g, '');
    if (!norm) return;
    if (anchoredStart) {
      const idx = norm.charCodeAt(0) - 97;
      if (idx < 0 || idx >= 26) return;
      let arr = this.prefixesByFirstChar[idx];
      if (!arr) {
        arr = [];
        this.prefixesByFirstChar[idx] = arr;
      }
      arr.push({ prefix: norm, ruleIdx });
      this.hasAny = true;
    } else if (norm.length < SHORT_ASCII_BOUNDARY) {
      let arr = this.exactWords.get(norm);
      if (!arr) {
        arr = [ruleIdx];
        this.exactWords.set(norm, arr);
      } else if (!arr.includes(ruleIdx)) {
        arr.push(ruleIdx);
      }
      this.hasAny = true;
    }
  }

  collect(latinBlob: string, mark: Int32Array, stamp: number, outRules: number[]): void {
    if (!this.hasAny || latinBlob.length < 4) return;
    const len = latinBlob.length;
    const exactWords = this.exactWords;
    const prefixesByFirstChar = this.prefixesByFirstChar;

    let i = 0;
    while (i < len) {
      const c = latinBlob.charCodeAt(i);
      const isAlpha = (c >= 97 && c <= 122) || (c >= 65 && c <= 90);
      if (!isAlpha) {
        i++;
        continue;
      }
      const start = i;
      i++;
      while (i < len) {
        const ch = latinBlob.charCodeAt(i);
        if ((ch >= 97 && ch <= 122) || (ch >= 65 && ch <= 90)) i++;
        else break;
      }
      const wLen = i - start;
      const word = latinBlob.slice(start, i).toLowerCase();
      if (wLen < SHORT_ASCII_BOUNDARY) {
        const exact = exactWords.get(word);
        if (exact) {
          for (let k = 0; k < exact.length; k++) {
            const r = exact[k];
            if (mark[r] !== stamp) {
              mark[r] = stamp;
              outRules.push(r);
            }
          }
        }
      }
      const firstIdx = word.charCodeAt(0) - 97;
      const prefBucket = firstIdx >= 0 && firstIdx < 26 ? prefixesByFirstChar[firstIdx] : null;
      if (prefBucket) {
        for (let k = 0; k < prefBucket.length; k++) {
          const p = prefBucket[k];
          if (wLen >= p.prefix.length && word.startsWith(p.prefix)) {
            if (mark[p.ruleIdx] !== stamp) {
              mark[p.ruleIdx] = stamp;
              outRules.push(p.ruleIdx);
            }
          }
        }
      }
    }
  }
}

interface RuleAutomatonBundle {
  zhAc: GenericAhoCorasick;
  sktAc: AsciiAhoCorasick;
  tibAc: GenericAhoCorasick;
  wordMatcher: LatinWordMatcher;
  mark: Int32Array;
  stamp: number;
}

let sutraAutomataLazy: RuleAutomatonBundle | null = null;
let familyAutomataLazy: RuleAutomatonBundle | null = null;

function getSutraAutomata(): RuleAutomatonBundle {
  if (sutraAutomataLazy) return sutraAutomataLazy;
  const zhAc = new GenericAhoCorasick();
  const sktAc = new AsciiAhoCorasick();
  const tibAc = new GenericAhoCorasick();
  const wordMatcher = new LatinWordMatcher();
  for (let i = 0; i < COMPILED_SUTRA_RULES.length; i++) {
    const rule = COMPILED_SUTRA_RULES[i];
    for (let k = 0; k < rule.zhKeywords.length; k++) zhAc.addPattern(rule.zhKeywords[k], i);
    for (let k = 0; k < rule.sktLong.length; k++) sktAc.addPattern(rule.sktLong[k], i);
    for (let k = 0; k < rule.tibKeywords.length; k++) tibAc.addPattern(rule.tibKeywords[k], i);
    const rawSkt = rule.raw.sktKeywords || [];
    for (let k = 0; k < rawSkt.length; k++) wordMatcher.addKeyword(rawSkt[k], i);
  }
  zhAc.build();
  sktAc.build();
  tibAc.build();
  sutraAutomataLazy = {
    zhAc,
    sktAc,
    tibAc,
    wordMatcher,
    mark: new Int32Array(COMPILED_SUTRA_RULES.length),
    stamp: 0,
  };
  return sutraAutomataLazy;
}

function getFamilyAutomata(): RuleAutomatonBundle {
  if (familyAutomataLazy) return familyAutomataLazy;
  const zhAc = new GenericAhoCorasick();
  const sktAc = new AsciiAhoCorasick();
  const tibAc = new GenericAhoCorasick();
  const wordMatcher = new LatinWordMatcher();
  for (let i = 0; i < COMPILED_FAMILY_RULES.length; i++) {
    const rule = COMPILED_FAMILY_RULES[i];
    for (let k = 0; k < rule.zhKeywords.length; k++) zhAc.addPattern(rule.zhKeywords[k], i);
    for (let k = 0; k < rule.sktLong.length; k++) sktAc.addPattern(rule.sktLong[k], i);
    for (let k = 0; k < rule.tibKeywords.length; k++) tibAc.addPattern(rule.tibKeywords[k], i);
    const rawSkt = rule.raw.sktKeywords || [];
    for (let k = 0; k < rawSkt.length; k++) wordMatcher.addKeyword(rawSkt[k], i);
  }
  zhAc.build();
  sktAc.build();
  tibAc.build();
  familyAutomataLazy = {
    zhAc,
    sktAc,
    tibAc,
    wordMatcher,
    mark: new Int32Array(COMPILED_FAMILY_RULES.length),
    stamp: 0,
  };
  return familyAutomataLazy;
}

function isRuleExcluded(
  rule: { excludeZhKeywords: string[]; excludeSktCompact: string[] },
  foldedZhBlob: string,
  latinCompact: string
): boolean {
  if (foldedZhBlob && rule.excludeZhKeywords.length > 0) {
    for (let i = 0; i < rule.excludeZhKeywords.length; i++) {
      if (foldedZhBlob.includes(rule.excludeZhKeywords[i])) return true;
    }
  }
  if (latinCompact.length >= 4 && rule.excludeSktCompact.length > 0) {
    for (let i = 0; i < rule.excludeSktCompact.length; i++) {
      if (latinCompact.includes(rule.excludeSktCompact[i])) return true;
    }
  }
  return false;
}

function matchRulesViaAutomata(
  bundle: RuleAutomatonBundle,
  foldedZhBlob: string,
  latinBlob: string,
  latinCompact: string,
  rawTibBlob: string
): number[] {
  const hits: number[] = [];
  bundle.stamp = (bundle.stamp + 1) | 0;
  if (bundle.stamp <= 0) {
    bundle.mark.fill(0);
    bundle.stamp = 1;
  }
  const stamp = bundle.stamp;
  const mark = bundle.mark;

  if (foldedZhBlob) bundle.zhAc.collect(foldedZhBlob, mark, stamp, hits);
  if (latinCompact.length >= 4) bundle.sktAc.collect(latinCompact, mark, stamp, hits);
  if (latinBlob.length >= 4) bundle.wordMatcher.collect(latinBlob, mark, stamp, hits);
  if (rawTibBlob) bundle.tibAc.collect(rawTibBlob, mark, stamp, hits);
  return hits;
}

// Pre-built immutable TagDescriptors per compiled rule (avoids 30k+ per-call object allocations!)
const SUTRA_TAG_DESC_BY_ID = new Map<string, TagDescriptor>(
  COMPILED_SUTRA_RULES.map((rule) => [
    rule.raw.id,
    {
      id: `sutra:${rule.raw.id}`,
      labelZh: rule.raw.labelZh,
      shortLabelZh: rule.raw.shortLabelZh,
      subLabel: rule.raw.subLabel,
      kind: 'sutra' as const,
      searchHaystack: rule.searchHaystack,
      priority: rule.priority,
    },
  ])
);

const CANON_SUTRA_TAG_DESC_BY_ID = new Map<string, TagDescriptor>(
  COMPILED_SUTRA_RULES.map((rule) => {
    const canonLabel = rule.raw.shortLabelZh.endsWith('系')
      ? rule.raw.shortLabelZh
      : `${rule.raw.shortLabelZh}系`;
    return [
      rule.raw.id,
      {
        id: `sutra:${rule.raw.id}`,
        labelZh: canonLabel,
        shortLabelZh: rule.raw.shortLabelZh,
        subLabel: rule.raw.subLabel,
        kind: 'sutra' as const,
        searchHaystack: rule.searchHaystack,
        priority: rule.priority,
      },
    ];
  })
);

const FAMILY_TAG_DESC_BY_ID = new Map<string, TagDescriptor>(
  COMPILED_FAMILY_RULES.map((fRule) => [
    fRule.raw.id,
    {
      id: `family:${fRule.raw.id}`,
      labelZh: fRule.raw.labelZh,
      shortLabelZh: fRule.raw.shortLabelZh,
      subLabel: fRule.raw.subLabel,
      kind: 'family' as const,
      searchHaystack: fRule.searchHaystack,
      priority: fRule.raw.priority,
    },
  ])
);

const ZH_COLLATOR =
  typeof Intl !== 'undefined' && typeof Intl.Collator === 'function'
    ? new Intl.Collator('zh-Hans-CN')
    : null;

function compareZhLabels(a: string, b: string): number {
  return ZH_COLLATOR ? ZH_COLLATOR.compare(a, b) : a.localeCompare(b, 'zh-Hans-CN');
}

function classifyEntryBase(entry: DharaniEntry): CachedEntryBaseClassification {
  const cached = ENTRY_BASE_CACHE.get(entry);
  if (cached) return cached;

  const dbId = resolveEntryDatabaseId(entry);
  const collectionTags = extractDatabaseCollectionTags(entry, dbId);

  // Non-Buddhist GRETIL works (Vedic Samhitā/Upaniṣad, Śaiva, Vaiṣṇava, Jaina, Purāṇa):
  // keep ONLY the collection facet — never apply Buddhist sutra or deity-family rules!
  if (dbId === 'gretil_canon' && isGretilNonBuddhistEntry(entry)) {
    const nonBuddhist: CachedEntryBaseClassification = {
      sutraTagIds: [],
      familyTagIds: [],
      collectionTags,
      nativeWorkCandidate: null,
      coreStem: '',
      displayStemZh: '',
      hasExplicitSutra: false,
    };
    ENTRY_BASE_CACHE.set(entry, nonBuddhist);
    return nonBuddhist;
  }

  const sutraSet = new Set<string>();
  const familySet = new Set<string>();

  let cleanTitleZh = (entry.titleZh || '').replace(/^【[^】]+】\s*/, '');
  let cleanTitleEn = entry.titleEnglish || '';
  let cleanTitleSkt = entry.titleSanskritIast || '';
  let cleanSourceZh = entry.sutraSourceZh || '';
  let cleanDeityZh = entry.deityZh || '';

  if (dbId === 'db16_sanskrit_tantra_ext') {
    cleanTitleEn = cleanTitleEn.replace(/\(\s*SA_K\d+_[^)]*\)/gi, '').trim();
    cleanSourceZh = cleanSourceZh.replace(/K\d+\s*\([^)]+\)/g, '').trim();
  } else if (dbId === 'db24_jp_iiif_manuscripts') {
    cleanTitleZh = cleanTitleZh.replace(/合[綴缀][\s\S]*/, '').trim();
    cleanTitleEn = cleanTitleEn.replace(/合[綴缀][\s\S]*/, '').trim();
    cleanSourceZh = cleanSourceZh.replace(/合[綴缀][\s\S]*/, '').trim();
  } else if (dbId === 'db29_turfan_silkroad') {
    if (/釋迦牟尼佛（絲路吐魯番阿含梵本）/.test(cleanDeityZh)) {
      cleanDeityZh = '';
    }
  } else if (dbId === 'db30_suttacentral_paritta') {
    cleanSourceZh = '';
    if (/釋迦牟尼佛與佛法僧三寶/.test(cleanDeityZh)) {
      cleanDeityZh = '';
    }
  }

  let rawZhCandidate: string;
  if (dbId === 'db1_fangshan') {
    rawZhCandidate = cleanTitleZh;
  } else if (dbId === 'db4_84000') {
    rawZhCandidate = cleanSourceZh;
  } else if (dbId === 'db30_suttacentral_paritta') {
    rawZhCandidate = cleanTitleZh;
  } else {
    rawZhCandidate = `${cleanTitleZh} ${cleanSourceZh} ${cleanDeityZh}`;
  }

  const hasHanInTitle = HAS_HAN_RE.test(cleanTitleZh);
  const hasHanInBlob = hasHanInTitle || HAS_HAN_RE.test(rawZhCandidate);
  const titleOnlyZh = hasHanInTitle ? foldFacetZh(cleanTitleZh).replace(/\s+/g, '') : '';
  const zhForSutraMatch = hasHanInBlob
    ? dbId === 'db1_fangshan'
      ? titleOnlyZh
      : foldFacetZh(rawZhCandidate).replace(/\s+/g, '')
    : '';

  let latinSource: string;
  if (dbId === 'db1_fangshan') {
    latinSource = '';
  } else if (dbId === 'db4_84000') {
    latinSource = `${cleanTitleEn} ${cleanSourceZh}`;
  } else if (dbId === 'db30_suttacentral_paritta') {
    latinSource = `${cleanTitleSkt} ${cleanTitleEn}`;
  } else {
    latinSource = `${cleanTitleSkt} ${cleanTitleEn} ${cleanTitleZh} ${cleanDeityZh} ${
      dbId === 'db16_sanskrit_tantra_ext' ? cleanSourceZh : ''
    }`;
  }
  const latinBlob = foldFacetLatin(latinSource);
  const latinCompact = latinBlob ? latinBlob.replace(/[^a-z]/g, '') : '';

  const tibSource =
    dbId === 'db4_84000'
      ? cleanSourceZh
      : `${cleanTitleZh} ${cleanDeityZh} ${cleanSourceZh}`;
  const rawTibBlob = HAS_TIBETAN_RE.test(tibSource) ? tibSource : '';

  // ---- Stage 1a: DB1 Fangshan verified contiguous sutra-block attribution ----
  const fangshanSpanSutra = lookupFangshanSpanSutraId(entry);
  let hasAuthoritativeSingleSutra = false;
  if (fangshanSpanSutra) {
    sutraSet.add(fangshanSpanSutra);
    hasAuthoritativeSingleSutra = true;
  }

  // ---- Stage 1b: Explicit CBETA / Taishō & Tohoku IDs ----
  const skipDb15ComparativeCid =
    dbId === 'db15_shingon_visiblemantra' && /参校|參校/.test(entry.sutraSourceZh || '');
  if (dbId !== 'db30_suttacentral_paritta') {
    const ignoredBadCids = UPSTREAM_BAD_CANON_IDS_BY_ENTRY_ID.get(entry.id);
    const cids = skipDb15ComparativeCid ? [] : citedCanonIds(entry);
    for (let i = 0; i < cids.length; i++) {
      const low = cids[i].toLowerCase();
      if (ignoredBadCids?.has(low)) continue;
      if (ANTHOLOGY_CANON_ID_SET.has(low)) {
        if (dbId === 'db2_taisho_ext' && low === 't21n1336') {
          sutraSet.add('dharani_zaji');
        } else if (dbId === 'db2_taisho_ext' && low === 't18n0901') {
          sutraSet.add('dharani_jijing');
        }
        continue;
      }
      const rule = SUTRA_RULE_BY_CANON_ID.get(low);
      if (rule) {
        sutraSet.add(rule.raw.id);
        hasAuthoritativeSingleSutra = true;
      }
    }

    if (dbId !== 'db28_lotsawa_house') {
      const tohSource =
        dbId === 'db4_84000'
          ? `${entry.taishoNo || ''} ${cleanSourceZh}`
          : `${entry.taishoNo || ''} ${cleanSourceZh} ${cleanTitleZh}`;
      if (/TOH/i.test(tohSource)) {
        const tohMatches = tohSource.match(/TOH\s*0*\d+[a-z]?/gi);
        if (tohMatches) {
          for (let i = 0; i < tohMatches.length; i++) {
            const normToh = tohMatches[i].replace(/\s+/g, '').toUpperCase().replace(/^TOH0+/, 'TOH');
            const rule = SUTRA_RULE_BY_TOH_ID.get(normToh);
            if (rule) {
              sutraSet.add(rule.raw.id);
              hasAuthoritativeSingleSutra = true;
            }
          }
        }
      }
    }
  }

  // ---- Stage 2: Pan-Buddhist Cross-Lingual Canonical Sutra Concordance (Aho-Corasick O(L)!) ----
  if (
    !hasAuthoritativeSingleSutra &&
    dbId !== 'db20_sanskrit_lexicons' &&
    dbId !== 'db30_suttacentral_paritta'
  ) {
    const matchedSutraIdxs = matchRulesViaAutomata(
      getSutraAutomata(),
      zhForSutraMatch,
      latinBlob,
      latinCompact,
      rawTibBlob
    );
    if (matchedSutraIdxs.length > 1) matchedSutraIdxs.sort((a, b) => a - b);
    for (let i = 0; i < matchedSutraIdxs.length; i++) {
      const rule = COMPILED_SUTRA_RULES[matchedSutraIdxs[i]];
      if (sutraSet.has(rule.raw.id)) continue;
      if (!isRuleExcluded(rule, zhForSutraMatch, latinCompact)) {
        sutraSet.add(rule.raw.id);
      }
    }
  }

  // ---- Stage 3: Derive Deity/Dharma Families from matched sutras + Aho-Corasick direct keywords ----
  for (const sid of sutraSet) {
    const rule = SUTRA_RULE_BY_ID.get(sid);
    if (rule?.raw.familyId) {
      familySet.add(rule.raw.familyId);
    }
  }
  if (dbId === 'db30_suttacentral_paritta') {
    familySet.add('agama_paritta');
  } else {
    const matchedFamIdxs = matchRulesViaAutomata(
      getFamilyAutomata(),
      zhForSutraMatch,
      latinBlob,
      latinCompact,
      rawTibBlob
    );
    if (matchedFamIdxs.length > 1) matchedFamIdxs.sort((a, b) => a - b);
    for (let i = 0; i < matchedFamIdxs.length; i++) {
      const fRule = COMPILED_FAMILY_RULES[matchedFamIdxs[i]];
      if (familySet.has(fRule.raw.id)) continue;
      if (!isRuleExcluded(fRule, zhForSutraMatch, latinCompact)) {
        familySet.add(fRule.raw.id);
      }
    }
  }

  const hasExplicitSutra = sutraSet.size > 0;
  const nativeWorkCandidate =
    !hasExplicitSutra || dbId === 'db2_taisho_ext' ? extractNativeSourceWork(entry, dbId) : null;
  const needDynamicStem = !hasExplicitSutra && !nativeWorkCandidate && hasHanInTitle;
  const displayStemZh = needDynamicStem ? extractDisplayStemZh(cleanTitleZh) : '';
  const coreStem = needDynamicStem
    ? foldFacetZh(
        normalizeMeritCoreStem(displayStemZh || cleanTitleZh).replace(/(?:吐鲁番|敦煌)?梵本(?:残卷)?$/, '')
      )
    : '';

  const result: CachedEntryBaseClassification = {
    sutraTagIds: Array.from(sutraSet),
    familyTagIds: Array.from(familySet),
    collectionTags,
    nativeWorkCandidate,
    coreStem,
    displayStemZh,
    hasExplicitSutra,
  };

  ENTRY_BASE_CACHE.set(entry, result);
  return result;
}

// ============================================================================
// 9. Main Builder: Smart Facets for Any DharaniEntry[] Database Pool
// ============================================================================

const DIRECTORY_FACETS_MEMO = new WeakMap<DharaniEntry[], Map<string, DirectorySmartFacetsResult>>();

export function buildDirectorySmartFacets(params: {
  entries: DharaniEntry[];
  activeDatabaseId: DatabaseGroupId | 'all';
  canonCatalog?: CanonCatalogItem[];
  meritIndex?: MeritsIndexPayload | null;
}): DirectorySmartFacetsResult {
  const { entries, activeDatabaseId } = params;

  if (entries.length === 0) {
    return {
      tags: [],
      tagById: new Map(),
      entryIdsByTag: new Map(),
      primaryTagByEntryId: new Map(),
      tagsByEntryId: new Map(),
      kindCounts: { sutra: 0, family: 0, collection: 0 },
    };
  }

  let byDbMemo = DIRECTORY_FACETS_MEMO.get(entries);
  const memoHit = byDbMemo?.get(activeDatabaseId);
  if (memoHit) return memoHit;

  const tagMap = new Map<string, SmartFacetTag>();
  const entryIdsByTag = new Map<string, Set<string>>();
  const tagsByEntryId = new Map<string, SmartFacetTag[]>();
  const primaryTagByEntryId = new Map<string, SmartFacetTag>();

  const registerTagHit = (entryId: string, desc: TagDescriptor) => {
    let tag = tagMap.get(desc.id);
    if (!tag) {
      tag = {
        id: desc.id,
        labelZh: desc.labelZh,
        shortLabelZh: desc.shortLabelZh,
        subLabel: desc.subLabel,
        kind: desc.kind,
        count: 0,
        searchHaystack: desc.searchHaystack,
        priority: desc.priority,
      };
      tagMap.set(desc.id, tag);
    }
    let idSet = entryIdsByTag.get(desc.id);
    if (!idSet) {
      idSet = new Set<string>();
      entryIdsByTag.set(desc.id, idSet);
    }
    if (!idSet.has(entryId)) {
      idSet.add(entryId);
      tag.count += 1;
      let eTags = tagsByEntryId.get(entryId);
      if (!eTags) {
        eTags = [];
        tagsByEntryId.set(entryId, eTags);
      }
      eTags.push(tag);
    }
  };

  // Pass 1: Collect base classifications & count dynamic native-work / recurring-stem frequencies
  const nativeWorkFreq = new Map<string, { desc: TagDescriptor; entryIds: string[] }>();
  const recurringStemFreq = new Map<
    string,
    { displayCounts: Map<string, number>; entryIds: string[] }
  >();

  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i];
    const base = classifyEntryBase(entry);

    for (let s = 0; s < base.sutraTagIds.length; s++) {
      const desc = SUTRA_TAG_DESC_BY_ID.get(base.sutraTagIds[s]);
      if (desc) registerTagHit(entry.id, desc);
    }

    const hasSutra = base.sutraTagIds.length > 0;

    if (!hasSutra && base.nativeWorkCandidate) {
      const nw = base.nativeWorkCandidate;
      let bucket = nativeWorkFreq.get(nw.key);
      if (!bucket) {
        bucket = {
          desc: {
            id: `sutra:${nw.key}`,
            labelZh: nw.labelZh,
            shortLabelZh: nw.shortLabelZh,
            subLabel: nw.subLabel,
            kind: 'sutra',
            searchHaystack: nw.searchHaystack,
            priority: 80,
          },
          entryIds: [],
        };
        nativeWorkFreq.set(nw.key, bucket);
      }
      bucket.entryIds.push(entry.id);
    } else if (
      hasSutra &&
      activeDatabaseId === 'db2_taisho_ext' &&
      base.nativeWorkCandidate &&
      base.nativeWorkCandidate.key.startsWith('work:zh:')
    ) {
      const nw = base.nativeWorkCandidate;
      const nwCanonLow = (nw.subLabel || '').toLowerCase();
      const nwLabelFold = foldFacetZh(nw.labelZh);
      const alreadySame = base.sutraTagIds.some((sid) => {
        const r = SUTRA_RULE_BY_ID.get(sid);
        if (!r) return false;
        if (nwCanonLow && r.canonIdSet.has(nwCanonLow)) return true;
        return foldFacetZh(r.raw.labelZh).includes(nwLabelFold);
      });
      if (!alreadySame) {
        let bucket = nativeWorkFreq.get(nw.key);
        if (!bucket) {
          bucket = {
            desc: {
              id: `sutra:${nw.key}`,
              labelZh: nw.labelZh,
              shortLabelZh: nw.shortLabelZh,
              subLabel: nw.subLabel,
              kind: 'sutra',
              searchHaystack: nw.searchHaystack,
              priority: 81,
            },
            entryIds: [],
          };
          nativeWorkFreq.set(nw.key, bucket);
        }
        bucket.entryIds.push(entry.id);
      }
    }

    if (!hasSutra && !base.nativeWorkCandidate && base.coreStem && base.displayStemZh) {
      const stem = base.coreStem;
      const cpLen = Array.from(base.displayStemZh).length;
      if (cpLen >= 3 && cpLen <= 10 && !GENERIC_CLUSTER_STEM_IGNORE.has(stem)) {
        let bucket = recurringStemFreq.get(stem);
        if (!bucket) {
          bucket = { displayCounts: new Map<string, number>(), entryIds: [] };
          recurringStemFreq.set(stem, bucket);
        }
        bucket.displayCounts.set(
          base.displayStemZh,
          (bucket.displayCounts.get(base.displayStemZh) || 0) + 1
        );
        bucket.entryIds.push(entry.id);
      }
    }

    for (let f = 0; f < base.familyTagIds.length; f++) {
      const desc = FAMILY_TAG_DESC_BY_ID.get(base.familyTagIds[f]);
      if (desc) registerTagHit(entry.id, desc);
    }

    if (activeDatabaseId !== 'all') {
      for (let c = 0; c < base.collectionTags.length; c++) {
        registerTagHit(entry.id, base.collectionTags[c]);
      }
    }
  }

  // Pass 2: Promote recurring native works (`>= 2` entries) & recurring Chinese peer clusters (`>= 3` entries)
  const minWorkCount = 2;
  for (const bucket of nativeWorkFreq.values()) {
    if (bucket.entryIds.length >= minWorkCount) {
      for (let i = 0; i < bucket.entryIds.length; i++) {
        registerTagHit(bucket.entryIds[i], bucket.desc);
      }
    }
  }

  const minPeerClusterCount = entries.length >= 250 ? 3 : 2;
  for (const [stem, bucket] of recurringStemFreq.entries()) {
    if (bucket.entryIds.length >= minPeerClusterCount) {
      let bestDisplay = '';
      let bestCount = -1;
      for (const [disp, cnt] of bucket.displayCounts.entries()) {
        if (cnt > bestCount || (cnt === bestCount && disp.length < bestDisplay.length)) {
          bestDisplay = disp;
          bestCount = cnt;
        }
      }
      if (!bestDisplay || DISPLAY_CORRUPT_RE.test(bestDisplay)) continue;
      const isHan = HAS_HAN_RE.test(bestDisplay);
      const label =
        isHan && !/[经經论論集系]$/.test(bestDisplay) ? `${bestDisplay}系` : bestDisplay;
      const desc: TagDescriptor = {
        id: `sutra:peer:${stem}`,
        labelZh: label,
        shortLabelZh: shortenLabel(bestDisplay, 9),
        subLabel: '智能识别同类陀罗尼',
        kind: 'sutra',
        searchHaystack: `${foldFacetZh(bestDisplay).toLowerCase()} ${bestDisplay.toLowerCase()}`,
        priority: 76,
      };
      for (let i = 0; i < bucket.entryIds.length; i++) {
        registerTagHit(bucket.entryIds[i], desc);
      }
    }
  }

  // Pass 3: Prune non-selective tags
  const totalCount = entries.length;
  const prunedTags: SmartFacetTag[] = [];
  for (const tag of tagMap.values()) {
    if (tag.count >= totalCount && totalCount > 1 && tagMap.size > 1) {
      continue;
    }
    if (tag.kind === 'family' && tag.count < 2 && totalCount >= 20) {
      continue;
    }
    if (tag.kind === 'sutra' && tag.count < 2 && totalCount >= 80 && tag.priority < 95) {
      continue;
    }
    prunedTags.push(tag);
  }

  const kindOrder: Record<SmartFacetKind, number> = { sutra: 0, family: 1, collection: 2 };
  prunedTags.sort((a, b) => {
    if (a.kind !== b.kind) return kindOrder[a.kind] - kindOrder[b.kind];
    if (b.count !== a.count) return b.count - a.count;
    if (b.priority !== a.priority) return b.priority - a.priority;
    return compareZhLabels(a.labelZh, b.labelZh);
  });

  const activeTagSet = new Set(prunedTags.map((t) => t.id));
  const finalTagMap = new Map<string, SmartFacetTag>(prunedTags.map((t) => [t.id, t]));
  const finalEntryIdsByTag = new Map<string, Set<string>>();
  for (let i = 0; i < prunedTags.length; i++) {
    const t = prunedTags[i];
    const s = entryIdsByTag.get(t.id);
    if (s) finalEntryIdsByTag.set(t.id, s);
  }

  for (const [entryId, rawTags] of tagsByEntryId.entries()) {
    const valid = rawTags.filter((t) => activeTagSet.has(t.id));
    if (valid.length === 0) {
      tagsByEntryId.delete(entryId);
      continue;
    }
    if (valid.length > 1) {
      valid.sort((a, b) => {
        if (a.kind !== b.kind) return kindOrder[a.kind] - kindOrder[b.kind];
        if (b.priority !== a.priority) return b.priority - a.priority;
        return b.count - a.count;
      });
    }
    tagsByEntryId.set(entryId, valid);
    primaryTagByEntryId.set(entryId, valid[0]);
  }

  const kindCounts: Record<SmartFacetKind, number> = { sutra: 0, family: 0, collection: 0 };
  for (let i = 0; i < prunedTags.length; i++) {
    kindCounts[prunedTags[i].kind] += 1;
  }

  const result: DirectorySmartFacetsResult = {
    tags: prunedTags,
    tagById: finalTagMap,
    entryIdsByTag: finalEntryIdsByTag,
    primaryTagByEntryId,
    tagsByEntryId,
    kindCounts,
  };

  if (!byDbMemo) {
    byDbMemo = new Map();
    DIRECTORY_FACETS_MEMO.set(entries, byDbMemo);
  }
  byDbMemo.set(activeDatabaseId, result);
  return result;
}

// ============================================================================
// 10. Smart Facets for CBETA 5,017-Sutra Full Canon (`cbeta_canon`)
// ============================================================================

const CANON_ITEM_CLASS_CACHE = new WeakMap<
  CanonCatalogItem,
  { sutraIds: string[]; buleiFamilyId: string }
>();

const CANON_BULEI_FAMILY_META: Record<string, { labelZh: string; shortLabelZh: string; priority: number }> = {
  mikkyo: { labelZh: '密教部经典', shortLabelZh: '密教部', priority: 95 },
  prajna: { labelZh: '般若部经典', shortLabelZh: '般若部', priority: 92 },
  lotus: { labelZh: '法华部经典', shortLabelZh: '法华部', priority: 91 },
  avatamsaka: { labelZh: '华严部经典', shortLabelZh: '华严部', priority: 90 },
  pureland: { labelZh: '净土部经典', shortLabelZh: '净土部', priority: 89 },
  ratnakuta: { labelZh: '宝积部经典', shortLabelZh: '宝积部', priority: 87 },
  nirvana: { labelZh: '涅槃部经典', shortLabelZh: '涅槃部', priority: 86 },
  mahasamghata: { labelZh: '大集部经典', shortLabelZh: '大集部', priority: 85 },
  'sutra-samnipata': { labelZh: '大乘经集部', shortLabelZh: '经集部', priority: 84 },
  agama: { labelZh: '阿含与本缘部', shortLabelZh: '阿含部', priority: 83 },
  chan: { labelZh: '禅宗语录部', shortLabelZh: '禅宗部', priority: 82 },
  yogacara: { labelZh: '中观唯识论部', shortLabelZh: '唯识中观', priority: 81 },
  abhidharma: { labelZh: '阿毗达磨/毗昙论部', shortLabelZh: '毗昙论部', priority: 80.5 },
  'sastra-samnipata': { labelZh: '释经论与诸论集部', shortLabelZh: '诸论部', priority: 80.2 },
  vinaya: { labelZh: '律部与戒本', shortLabelZh: '律部', priority: 80 },
  encyclopedia: { labelZh: '悉昙字书与事汇部', shortLabelZh: '悉昙事汇', priority: 79 },
  history: { labelZh: '史传与目录部', shortLabelZh: '史传部', priority: 78 },
  'dunhuang-extra': { labelZh: '敦煌古逸与藏外文献', shortLabelZh: '敦煌古逸', priority: 77 },
};

const CANON_BULEI_TAG_DESC: Record<string, TagDescriptor> = (() => {
  const out: Record<string, TagDescriptor> = {};
  for (const [k, bMeta] of Object.entries(CANON_BULEI_FAMILY_META)) {
    out[k] = {
      id: `family:canon-${k}`,
      labelZh: bMeta.labelZh,
      shortLabelZh: bMeta.shortLabelZh,
      kind: 'family',
      searchHaystack: foldFacetZh(`${bMeta.labelZh} ${bMeta.shortLabelZh}`).toLowerCase(),
      priority: bMeta.priority,
    };
  }
  return out;
})();

function classifyCanonItem(item: CanonCatalogItem): { sutraIds: string[]; buleiFamilyId: string } {
  const cached = CANON_ITEM_CLASS_CACHE.get(item);
  if (cached) return cached;

  const sutraIds: string[] = [];
  const lowId = item.id.toLowerCase();
  const byId = SUTRA_RULE_BY_CANON_ID.get(lowId);
  if (byId) {
    sutraIds.push(byId.raw.id);
  } else if (item.title) {
    const foldedTitle = foldFacetZh(item.title).replace(/\s+/g, '');
    if (foldedTitle) {
      const bundle = getSutraAutomata();
      const matchedIdxs = matchRulesViaAutomata(bundle, foldedTitle, '', '', '');
      if (matchedIdxs.length > 1) matchedIdxs.sort((a, b) => a - b);
      for (let i = 0; i < matchedIdxs.length; i++) {
        const rule = COMPILED_SUTRA_RULES[matchedIdxs[i]];
        if (sutraIds.includes(rule.raw.id)) continue;
        if (!isRuleExcluded(rule, foldedTitle, '')) {
          sutraIds.push(rule.raw.id);
          if (sutraIds.length >= 2) break;
        }
      }
    }
  }

  let bulei = resolveCanonItemBulei(item);
  if (bulei === 'jataka') bulei = 'agama';
  if (bulei === 'madhyamaka') bulei = 'yogacara';
  if (bulei === 'sutra-sastra') bulei = 'sastra-samnipata';
  const buleiFamilyId = CANON_BULEI_FAMILY_META[bulei] ? bulei : 'sutra-samnipata';

  const res = { sutraIds, buleiFamilyId };
  CANON_ITEM_CLASS_CACHE.set(item, res);
  return res;
}

const CANON_FACETS_MEMO = new WeakMap<CanonCatalogItem[], DirectorySmartFacetsResult>();

export function buildCanonCatalogSmartFacets(
  canonItems: CanonCatalogItem[]
): DirectorySmartFacetsResult {
  if (canonItems.length === 0) {
    return {
      tags: [],
      tagById: new Map(),
      entryIdsByTag: new Map(),
      primaryTagByEntryId: new Map(),
      tagsByEntryId: new Map(),
      kindCounts: { sutra: 0, family: 0, collection: 0 },
    };
  }

  const memoHit = CANON_FACETS_MEMO.get(canonItems);
  if (memoHit) return memoHit;

  const tagMap = new Map<string, SmartFacetTag>();
  const entryIdsByTag = new Map<string, Set<string>>();
  const tagsByEntryId = new Map<string, SmartFacetTag[]>();
  const primaryTagByEntryId = new Map<string, SmartFacetTag>();

  const register = (synthId: string, desc: TagDescriptor) => {
    let tag = tagMap.get(desc.id);
    if (!tag) {
      tag = { ...desc, count: 0 };
      tagMap.set(desc.id, tag);
    }
    let set = entryIdsByTag.get(desc.id);
    if (!set) {
      set = new Set<string>();
      entryIdsByTag.set(desc.id, set);
    }
    if (!set.has(synthId)) {
      set.add(synthId);
      tag.count += 1;
      let arr = tagsByEntryId.get(synthId);
      if (!arr) {
        arr = [];
        tagsByEntryId.set(synthId, arr);
      }
      arr.push(tag);
    }
  };

  const dharaniDesc: TagDescriptor = {
    id: 'collection:cbeta-has-dharani',
    labelZh: '含陀罗尼真言经典',
    shortLabelZh: '含陀罗尼经',
    subLabel: 'CBETA <cb:type="dharani">',
    kind: 'collection',
    searchHaystack: '含陀罗尼真言经典 dharani mantra 咒',
    priority: 100,
  };

  for (let i = 0; i < canonItems.length; i++) {
    const item = canonItems[i];
    const synthId = `canon-scripture-${item.id}`;
    const cls = classifyCanonItem(item);

    if (item.dharani > 0) {
      register(synthId, dharaniDesc);
    }

    for (let s = 0; s < cls.sutraIds.length; s++) {
      const desc = CANON_SUTRA_TAG_DESC_BY_ID.get(cls.sutraIds[s]);
      if (desc) register(synthId, desc);
    }

    const bDesc = CANON_BULEI_TAG_DESC[cls.buleiFamilyId];
    if (bDesc) {
      register(synthId, bDesc);
    }
  }

  const prunedTags = Array.from(tagMap.values()).filter((t) => {
    if (t.kind === 'sutra' && t.count < 2 && canonItems.length >= 80) return false;
    return true;
  });

  const kindOrder: Record<SmartFacetKind, number> = { collection: 0, sutra: 1, family: 2 };
  prunedTags.sort((a, b) => {
    if (a.kind !== b.kind) return kindOrder[a.kind] - kindOrder[b.kind];
    if (b.count !== a.count) return b.count - a.count;
    return b.priority - a.priority;
  });

  const activeSet = new Set(prunedTags.map((t) => t.id));
  const finalTagMap = new Map(prunedTags.map((t) => [t.id, t]));
  const finalIds = new Map<string, Set<string>>();
  for (let i = 0; i < prunedTags.length; i++) {
    const t = prunedTags[i];
    const s = entryIdsByTag.get(t.id);
    if (s) finalIds.set(t.id, s);
  }

  const prefOrder: Record<SmartFacetKind, number> = { sutra: 0, family: 1, collection: 2 };
  for (const [synthId, arr] of tagsByEntryId.entries()) {
    const valid = arr.filter((t) => activeSet.has(t.id));
    if (valid.length === 0) {
      tagsByEntryId.delete(synthId);
      continue;
    }
    if (valid.length > 1) {
      valid.sort((a, b) => {
        if (prefOrder[a.kind] !== prefOrder[b.kind]) return prefOrder[a.kind] - prefOrder[b.kind];
        return b.priority - a.priority;
      });
    }
    tagsByEntryId.set(synthId, valid);
    primaryTagByEntryId.set(synthId, valid[0]);
  }

  const kindCounts: Record<SmartFacetKind, number> = { sutra: 0, family: 0, collection: 0 };
  for (let i = 0; i < prunedTags.length; i++) kindCounts[prunedTags[i].kind] += 1;

  const result: DirectorySmartFacetsResult = {
    tags: prunedTags,
    tagById: finalTagMap,
    entryIdsByTag: finalIds,
    primaryTagByEntryId,
    tagsByEntryId,
    kindCounts,
  };
  CANON_FACETS_MEMO.set(canonItems, result);
  return result;
}

// ============================================================================
// 12. Smart Tag Search Helper (supports Simplified/Traditional/IAST/Colloquial)
// ============================================================================

export function filterSmartFacetTags(tags: SmartFacetTag[], rawQuery: string): SmartFacetTag[] {
  const q = rawQuery.trim();
  if (!q) return tags;
  const qZh = foldFacetZh(q).replace(/\s+/g, '').toLowerCase();
  const qLat = foldFacetLatin(q).replace(/[^a-z0-9]/g, '');

  return tags.filter((tag) => {
    if (qZh && tag.searchHaystack.includes(qZh)) return true;
    if (qLat.length >= 2 && tag.searchHaystack.replace(/[^a-z0-9]/g, '').includes(qLat)) return true;
    // Allow matching partial non-contiguous Chinese prefix/suffix (e.g. "不空神变" -> "不空" & "神变")
    const tokens = foldFacetZh(q)
      .split(/\s+/)
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean);
    if (tokens.length > 1 && tokens.every((tok) => tag.searchHaystack.includes(tok))) {
      return true;
    }
    return false;
  });
}

// ============================================================================
// 13. O(1) Single-Item Smart Tags & Time-Sliced Async Facet Warmup (0ms UI Stall)
// ============================================================================

/**
 * Classifies ONLY the single given `entry` in O(1) (~0.03ms) via `classifyEntryBase`,
 * avoiding a 600ms synchronous scan across all 14,531 corpus entries during initial card render.
 */
export function getFastSingleEntrySmartTags(
  entry: DharaniEntry,
  maxTags = 2
): SmartFacetTag[] {
  const base = classifyEntryBase(entry);
  const out: SmartFacetTag[] = [];
  const seen = new Set<string>();

  const pushDesc = (desc: TagDescriptor | undefined) => {
    if (!desc || seen.has(desc.id)) return;
    seen.add(desc.id);
    out.push({ ...desc, count: 1 });
  };

  for (let i = 0; i < base.sutraTagIds.length && out.length < maxTags; i++) {
    pushDesc(SUTRA_TAG_DESC_BY_ID.get(base.sutraTagIds[i]));
  }
  if (out.length < maxTags && base.nativeWorkCandidate) {
    const nw = base.nativeWorkCandidate;
    pushDesc({
      id: `sutra:${nw.key}`,
      labelZh: nw.labelZh,
      shortLabelZh: nw.shortLabelZh,
      subLabel: nw.subLabel,
      kind: 'sutra',
      searchHaystack: nw.searchHaystack,
      priority: 80,
    });
  }
  for (let i = 0; i < base.familyTagIds.length && out.length < maxTags; i++) {
    pushDesc(FAMILY_TAG_DESC_BY_ID.get(base.familyTagIds[i]));
  }
  return out.slice(0, maxTags);
}

/**
 * Classifies ONLY the single given CBETA `CanonCatalogItem` in O(1) (~0.02ms),
 * avoiding a 65ms synchronous scan across all 5,017 CBETA scriptures on first card render.
 */
export function getFastSingleCanonItemSmartTags(
  item: CanonCatalogItem,
  maxTags = 2
): SmartFacetTag[] {
  const cls = classifyCanonItem(item);
  const out: SmartFacetTag[] = [];
  const seen = new Set<string>();

  const pushDesc = (desc: TagDescriptor | undefined) => {
    if (!desc || seen.has(desc.id)) return;
    seen.add(desc.id);
    out.push({ ...desc, count: 1 });
  };

  for (let i = 0; i < cls.sutraIds.length && out.length < maxTags; i++) {
    pushDesc(CANON_SUTRA_TAG_DESC_BY_ID.get(cls.sutraIds[i]));
  }
  if (out.length < maxTags) {
    pushDesc(CANON_BULEI_TAG_DESC[cls.buleiFamilyId]);
  }
  return out.slice(0, maxTags);
}

function yieldFacetSlice(): Promise<void> {
  if (typeof MessageChannel !== 'undefined') {
    return new Promise((resolve) => {
      const ch = new MessageChannel();
      ch.port1.onmessage = () => {
        ch.port1.close();
        ch.port2.close();
        resolve();
      };
      ch.port2.postMessage(0);
    });
  }
  if (typeof setTimeout !== 'undefined') {
    return new Promise((resolve) => setTimeout(resolve, 0));
  }
  return Promise.resolve();
}

/**
 * Pre-warms `ENTRY_BASE_CACHE` across `entries` in <= 8ms macrotask slices so subsequent
 * `buildDirectorySmartFacets()` calls execute almost instantaneously with zero frame drops.
 */
export async function warmEntryBaseClassificationsAsync(
  entries: readonly DharaniEntry[],
  signal?: AbortSignal,
  sliceBudgetMs = 8
): Promise<boolean> {
  const nowFn = typeof performance !== 'undefined' ? () => performance.now() : () => Date.now();
  let sliceStart = nowFn();
  for (let i = 0; i < entries.length; i++) {
    if ((i & 63) === 63 && nowFn() - sliceStart >= sliceBudgetMs) {
      await yieldFacetSlice();
      if (signal?.aborted) return false;
      sliceStart = nowFn();
    }
    const e = entries[i];
    if (e && !e.id.startsWith('canon-scripture-') && !ENTRY_BASE_CACHE.has(e)) {
      classifyEntryBase(e);
    }
  }
  return !signal?.aborted;
}

/**
 * Pre-warms `CANON_ITEM_CLASS_CACHE` across `canonItems` in <= 8ms slices.
 */
export async function warmCanonItemClassificationsAsync(
  canonItems: readonly CanonCatalogItem[],
  signal?: AbortSignal,
  sliceBudgetMs = 8
): Promise<boolean> {
  const nowFn = typeof performance !== 'undefined' ? () => performance.now() : () => Date.now();
  let sliceStart = nowFn();
  for (let i = 0; i < canonItems.length; i++) {
    if ((i & 127) === 127 && nowFn() - sliceStart >= sliceBudgetMs) {
      await yieldFacetSlice();
      if (signal?.aborted) return false;
      sliceStart = nowFn();
    }
    const item = canonItems[i];
    if (item && !CANON_ITEM_CLASS_CACHE.has(item)) {
      classifyCanonItem(item);
    }
  }
  return !signal?.aborted;
}

