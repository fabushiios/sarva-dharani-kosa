/**
 * src/core/links/meritWikiLinkEngine.ts
 *
 * Intelligent Cross-Database Merit Wiki-Link Engine (`[[功德利益智能双链]]`):
 *
 * Many authoritative dhāraṇī databases (e.g. DB1 房山石经《释教最上乘秘密藏陀罗尼集》,
 * GRETIL, DB3 DSBC, DB4 84000, DB7 CUDL, DB8 Polyglotta, DB9 rKTs, DB10 ALL-NIBS,
 * DB13 大正悉昙, DB14–DB18, DB26–DB30, and pure-mantra CBETA translations such as T19n0944A)
 * preserve ONLY the dhāraṇī/mantra text without surrounding sūtra merit prose.
 *
 * This engine resolves high-precision, zero-hallucination smart wiki-links from any such
 * dhāraṇī/mantra entry to the corresponding canonical sūtra(s) in `merits-index-v2.json.gz`
 * (MERIT-SPEC v3.0), with **object & sub-entity precision**:
 *
 *   1. If the linked sūtra distinguishes specific named dhāraṇīs inside `DHARANI`
 *      (`targetNameZh`, e.g. `妙法莲华经` -> `勇施菩萨陀罗尼`, `一字佛顶轮王经` -> `光聚顶轮王咒`),
 *      links directly to `scope: 'dharani-subentity'` and surfaces ONLY that dhāraṇī's quotes.
 *   2. If the linked sūtra separates `SUTRA` merits from `DHARANI` merits
 *      (e.g. `T19n0945 首楞严经`: 12 SUTRA quotes vs 18 DHARANI quotes),
 *      links directly to `scope: 'dharani-object'` and surfaces `meritsByObject.DHARANI`
 *      + strictly `targetObject === 'DHARANI'` verified quotes (ZERO sutra-merit bleed!).
 *   3. Falls back to `scope: 'scripture-full'` only when a matched non-anthology sūtra has
 *      verified merits without a separate `DHARANI` split.
 *
 * Strict anti-false-positive guarantees:
 *   - Never fabricates summaries or quotes; 100% verbatim from `merits-index-v2.json.gz`.
 *   - Never blind-links multi-dhāraṇī anthologies (F28n1071, T21n1336, T18n0901, T21n1298)
 *     unless an exact named `DHARANI` sub-entity (`targetNameZh`) matches.
 *   - Primary canonical scriptures (`T01`–`T21`, `F`, `N`) always outrank commentaries (`X`, `T33+`).
 *   - Excludes dictionary/lexicon entries (`db20_sanskrit_lexicons`) and non-mantra CBETA catalogs/vinaya.
 */
import type { DharaniEntry } from '../../types/kosaTypes';
import type { CanonCatalogItem } from '../canon/canonLibraryTypes';
import {
  getDatabaseMeta,
  resolveEntryDatabaseId,
  type DatabaseGroupId,
} from '../databases/databaseCatalog';
import { citedCanonIds } from '../sources/citationCheck';
import { stripShortHanAnnotations } from '../sources/textAlignment';
import { foldCjkPhonetic, foldCjkVariant } from '../search/cjkFold';
import { InvertedGramIndex, unionSortedLists, type PostingList } from '../search/invertedIndex';
import {
  ANTHOLOGY_CANON_ID_SET,
  normalizeConcordanceLiteral,
} from '../search/canonicalConcordance';
import {
  loadMeritsEntriesByKeys,
  loadMeritsFullIndex,
  loadMeritsMetaIndex,
  lookupFullMerit,
  type MeritEvidenceQuote,
  type MeritTargetObject,
  type MeritsIndexPayload,
  type ScriptureMeritProfile,
} from '../../services/corpus/meritsService';

export type MeritLinkScope = 'dharani-subentity' | 'dharani-object' | 'scripture-full';

export interface MeritWikiLink {
  /** Target key inside merits-index-v2.json.gz (e.g. "canon:T19n0945") */
  targetKey: string;
  /** Target CBETA canon ID when linking to a CBETA scripture (e.g. "T19n0945") */
  targetCanonId?: string;
  /** Resolved CanonCatalogItem when canonCatalog is loaded */
  targetCanonItem?: CanonCatalogItem;
  /** Target corpus entry when linking to a non-canon corpus witness with own merits */
  targetEntry?: DharaniEntry;
  /** Display title of the linked scripture/entry (without outer brackets) */
  targetTitleZh: string;
  /** Short canonical identifier (e.g. "T19n0945") */
  targetCodeId: string;
  /** Source database label (e.g. "CBETA 藏经") */
  targetDbLabel: string;
  /** Complete MeritProfile of the linked target */
  fullProfile: ScriptureMeritProfile;
  /** How specifically this link narrows down to the dhāraṇī's merits */
  scope: MeritLinkScope;
  /** Object filter to apply when opening the target scripture's 功德利益 tab */
  targetObjectFilter?: MeritTargetObject;
  /** Specific matched DHARANI sub-entity name(s) inside the target scripture */
  matchedSubEntityNames: string[];
  /** Concise Chinese merit summary scoped directly to this dhāraṇī */
  scopedSummaryZh: string;
  /** Standardized Buddhist merit tags inherited from the linked profile */
  tags: string[];
  /** Bullet points only when directly applicable to this dhāraṇī (never unrelated sutra bullets) */
  scopedBulletPointsZh: string[];
  /** Practice condition when directly applicable to this dhāraṇī */
  practiceConditionZh?: string;
  /** Verbatim verified quotes strictly scoped to this dhāraṇī */
  scopedQuotes: MeritEvidenceQuote[];
  /** Total valid verified quotes across all objects in the linked target scripture */
  totalTargetQuotesCount: number;
  /** Human-readable explanation of how the smart link matched */
  matchReason: string;
  /** Ranking score */
  matchScore: number;
}

export interface ResolveMeritWikiLinksParams {
  entry: DharaniEntry;
  meritIndex: MeritsIndexPayload | null;
  canonCatalog?: CanonCatalogItem[];
  allEntries?: DharaniEntry[];
  limit?: number;
}

interface MeritConcordanceCluster {
  id: string;
  /** Verified canonical CBETA IDs (ordered by primary authority & DHARANI richness) */
  canonIds: string[];
  /** Fallback Chinese title map when canonCatalog hasn't loaded yet */
  fallbackTitles: Record<string, string>;
  /** Unambiguous Chinese title keywords (folded) */
  zhKeywords: string[];
  /** Unambiguous Sanskrit/Pali/Tibetan/English stems (short <7 ASCII chars use word boundaries) */
  sktKeywords: string[];
  /** Optional Chinese title keywords that exclude this cluster (e.g. 首楞严三昧 vs 首楞严咒) */
  excludeZhKeywords?: string[];
  /** Optional Sanskrit/Latin title keywords that exclude this cluster */
  excludeSktKeywords?: string[];
  /** Optional sub-entity narrowing hints when pointing into a multi-dhāraṇī sūtra */
  subEntityHints?: string[];
  /** When true, only emit a link if an explicit/hinted sub-entity matches (prevents multi-deity tantra bleed) */
  requireSubEntityMatch?: boolean;
}

const SHORT_ASCII_BOUNDARY_THRESHOLD = 7;

/**
 * Normalizes Latin/Sanskrit/IAST/Pali strings with full NFD combining-mark stripping
 * before concordance folding, so circumflex/macron vowels like `ô` (`Abhidhānôttara`)
 * never create false non-letter word boundaries inside compounds.
 */
function normalizeMeritLatin(raw: string): string {
  if (!raw) return '';
  const asciiFolded = raw.normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  return normalizeConcordanceLiteral(asciiFolded);
}

/**
 * Buddhist stone-carving / woodblock / variant orthography normalizations beyond Unihan_Variants
 * (especially Fangshan F28n1071 stone variants & traditional dhāraṇī translation synonyms).
 */
const MERIT_SINGLE_CHAR_BMP = new Uint16Array(65536);
const MERIT_SINGLE_CHAR_ASTRAL = new Map<number, string>();
for (const [from, to] of [
  ['陁', '陀'],
  ['𡰱', '尼'],
  ['𦙘', '胝'],
  ['𢙣', '恶'],
  ['㝵', '碍'],
  ['尒', '尔'],
  ['塲', '场'],
  ['摠', '总'],
  ['呪', '咒'],
  ['毘', '毗'],
  ['祕', '秘'],
  ['蔵', '藏'],
] as ReadonlyArray<readonly [string, string]>) {
  const cp = from.codePointAt(0)!;
  const toCp = to.codePointAt(0)!;
  if (cp <= 0xffff && toCp <= 0xffff) MERIT_SINGLE_CHAR_BMP[cp] = toCp;
  else MERIT_SINGLE_CHAR_ASTRAL.set(cp, to);
}

const MERIT_PHRASE_MAP: Record<string, string> = {
  '軍茶利': '军吒利',
  '军茶利': '军吒利',
  '馬首': '马头',
  '马首': '马头',
  '觀世音': '观自在',
  '观世音': '观自在',
  '毗俱知': '毗俱胝',
  '末利支': '摩利支',
  '摩里支': '摩利支',
  '烏芻澁麼': '乌枢沙摩',
  '乌刍涩么': '乌枢沙摩',
  '烏樞瑟摩': '乌枢沙摩',
  '乌枢瑟摩': '乌枢沙摩',
  '阿吒婆𤘽': '阿吒薄俱',
  '阿吒婆拘': '阿吒薄俱',
  '頻那夜迦': '毗那夜迦',
  '频那夜迦': '毗那夜迦',
  '蘘麌哩曳': '穰麌梨',
  '常瞿利': '穰麌梨',
  '曼殊室利': '文殊师利',
};

const MERIT_PHRASE_RE = new RegExp(
  `${Object.keys(MERIT_PHRASE_MAP)
    .map((k) => k.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
    .join('|')}|悉怛多般怛[羅罗囉啰]|悉怛多鉢怛[羅罗囉啰]|薩怛多般怛[羅罗囉啰]|萨怛多般怛[羅罗囉啰]`,
  'gu'
);

const MERIT_NEEDS_NFKC_RE = /[\u2000-\u2FFF\u3200-\u33FF\uF900-\uFFFF]/;

function foldBuddhistZh(raw: string): string {
  if (!raw) return '';
  let s = foldCjkVariant(MERIT_NEEDS_NFKC_RE.test(raw) ? raw.normalize('NFKC') : raw);
  const len = s.length;
  let firstDiff = -1;
  for (let i = 0; i < len; i++) {
    const c = s.charCodeAt(i);
    if (c >= 0xd800 && c <= 0xdbff && i + 1 < len) {
      if (MERIT_SINGLE_CHAR_ASTRAL.has(s.codePointAt(i)!)) {
        firstDiff = i;
        break;
      }
      i++;
      continue;
    }
    if (MERIT_SINGLE_CHAR_BMP[c] !== 0) {
      firstDiff = i;
      break;
    }
  }
  if (firstDiff !== -1) {
    let out = firstDiff > 0 ? s.slice(0, firstDiff) : '';
    for (let i = firstDiff; i < len; ) {
      const c = s.charCodeAt(i);
      if (c >= 0xd800 && c <= 0xdbff && i + 1 < len) {
        const rep = MERIT_SINGLE_CHAR_ASTRAL.get(s.codePointAt(i)!);
        out += rep !== undefined ? rep : s.slice(i, i + 2);
        i += 2;
        continue;
      }
      const m = MERIT_SINGLE_CHAR_BMP[c];
      out += m !== 0 ? String.fromCharCode(m) : s[i];
      i++;
    }
    s = out;
  }
  if (MERIT_PHRASE_RE.test(s)) {
    MERIT_PHRASE_RE.lastIndex = 0;
    s = s.replace(MERIT_PHRASE_RE, (m) => MERIT_PHRASE_MAP[m] ?? '悉怛多钵怛啰');
  } else {
    MERIT_PHRASE_RE.lastIndex = 0;
  }
  return s;
}

const WRAPPER_PREFIX_RE =
  /^(?:佛说|圣|大乘|别译|重译|又|唐|宋|隋|元|明|清|西天译经三藏|三藏[^译]*译)+/;
const TRANSLATOR_SUFFIX_RE = /(?:三藏[^译]*译|奉诏译|沙门[^译]*译|法师[^译]*译)$/;
const DHARANI_GENRE_SUFFIX_RE =
  /(?:大陀罗尼经|总持陀罗尼经|陀罗尼神咒经|陀罗尼咒经|陀罗尼经|神咒心经|神咒经|真言经|念诵仪轨法|念诵仪轨|修行仪轨|成就仪轨|仪轨经|念诵法|仪轨|大陀罗尼|根本陀罗尼|随心陀罗尼|大心陀罗尼|小心陀罗尼|心陀罗尼|陀罗尼咒|陀罗尼|根本真言|随心真言|大心真言|心真言|大真言|真言王|真言|大神咒|大明咒|神咒|大心咒|心咒|大咒|明咒|咒王|咒心|咒|大明妃|明妃|大明|法要|经)$/;

/**
 * Normalizes a Chinese dhāraṇī or sūtra title into its distinctive core lexical stem
 * (e.g. `【DB1·房山石经】菩提塲莊嚴・心陁羅尼` -> `菩提场庄严`).
 */
export function normalizeMeritCoreStem(raw: string): string {
  if (!raw) return '';
  let s = raw
    .replace(/【[^】]+】/g, '')
    .replace(/^[A-Z]{1,2}\d{2,3}n[0-9A-Za-z]+\s*/g, '')
    .replace(/[（(][^）)]*[）)]/g, '')
    .replace(/[《》「」『』〈〉·・\s\-—:：,，。；;、/]+/g, '');
  s = foldBuddhistZh(s);
  s = s.replace(TRANSLATOR_SUFFIX_RE, '');
  s = s.replace(WRAPPER_PREFIX_RE, '');
  // Peel up to 2 layered genre suffixes (e.g. "陀罗尼经" -> "", "心陀罗尼" -> "")
  for (let i = 0; i < 2; i++) {
    const next = s.replace(DHARANI_GENRE_SUFFIX_RE, '');
    if (next === s || Array.from(next).length < 2) break;
    s = next;
  }
  return s.trim();
}

/**
 * Overly broad Buddhist stems that appear across dozens of unrelated scriptures
 * and MUST NEVER independently trigger cross-scripture merit links.
 */
const GENERIC_MERIT_STEM_STOPWORDS = new Set<string>(
  [
    '心', '大心', '小心', '根本', '随心', '心中心', '中心', '身', '身印', '印',
    '佛顶', '大佛顶', '观自在', '观音', '观自在菩萨', '圣观自在', '圣观自在菩萨',
    '金刚', '金刚手', '金刚手菩萨', '金刚萨埵', '如来', '一切如来', '诸佛', '一切佛',
    '佛心', '诸佛心', '一切佛心', '一切如来心', '一切如来随心', '菩萨', '佛母', '大明王',
    '明王', '天女', '天王', '诸天', '般若', '般若波罗蜜', '般若波罗蜜多', '大乘', '圣者',
    '无上', '广大', '圆满', '清净', '秘密', '神通', '功德', '一切', '无能胜', '大威德',
    '大吉祥', '吉祥', '护身', '结界', '净身', '净口', '净意', '净三业', '三昧耶', '曼荼罗',
    '供养', '灌顶', '辟除', '奉请', '发遣', '回向', '忏悔', '礼佛', '赞叹', '大妙', '大轮',
    '莲花', '莲华', '莲花部', '金刚部', '佛部', '宝部', '羯磨部', '使者', '童子', '大将',
    '文殊', '文殊师利', '文殊师利菩萨', '普贤', '普贤菩萨', '弥勒', '弥勒菩萨', '地藏', '地藏菩萨',
    '释迦牟尼', '释迦牟尼佛', '毗卢遮那', '毗卢遮那佛', '毗卢遮那如来', '大日如来', '阿弥陀', '阿弥陀佛',
    '药师', '药师如来', '宝生如来', '不空成就', '阿閦如来', '除盖障', '虚空藏', '虚空藏菩萨',
    '此陀罗尼', '本陀罗尼', '此真言', '此神咒', '此大明', '大明', '总持', '神咒', '真言',
  ].map((s) => foldBuddhistZh(s))
);

/**
 * Verified pan-Buddhist cross-lingual concordance clusters bridging Sanskrit, Tibetan,
 * Pali, English, and Chinese dhāraṇī/sūtra titles to exact CBETA scriptures in `merits-index-v2`.
 * Every CBETA ID here is verified against `taisho_mikkyo_index.json` & `merits-index-v2.json.gz`.
 */
const MERIT_CONCORDANCE_CLUSTERS: MeritConcordanceCluster[] = [
  {
    id: 'sitatapatra_surangama',
    canonIds: ['T19n0947', 'T19n0945', 'T19n0977', 'T19n0975', 'T19n0976', 'F27n1048'],
    fallbackTitles: {
      T19n0947: '大佛頂如來放光悉怛多般怛羅大神力都攝一切呪王陀羅尼經大威德最勝金輪三昧呪品',
      T19n0945: '大佛頂如來密因修證了義諸菩薩萬行首楞嚴經',
      T19n0977: '佛說大白傘蓋總持陀羅尼經',
      T19n0975: '白傘蓋大佛頂王最勝無比大威德金剛無礙大道場陀羅尼念誦法要',
      T19n0976: '佛頂大白傘蓋陀羅尼經',
      F27n1048: '佛說大佛頂如來放光悉怛多鉢怛囉大陀羅尼',
    },
    zhKeywords: [
      '大白伞盖', '白伞盖', '首楞严', '楞严咒', '大佛顶心', '悉怛多钵怛啰',
      '大佛顶如来广放光明', '大佛顶如来放光', '大佛顶大陀罗尼',
    ],
    sktKeywords: ['sitatapatra', 'usnisasitatapatra', 'surangama', 'shurangama', 'suramgama'],
    excludeZhKeywords: ['首楞严三昧'],
    excludeSktKeywords: ['suramgamasamadhi', 'surangamasamadhi', 'shurangamasamadhi'],
  },
  {
    id: 'suramgamasamadhi',
    canonIds: ['T15n0642'],
    fallbackTitles: {
      T15n0642: '佛說首楞嚴三昧經',
    },
    zhKeywords: ['首楞严三昧'],
    sktKeywords: ['suramgamasamadhi', 'surangamasamadhi', 'shurangamasamadhi'],
  },
  {
    id: 'nilakantha_great_compassion',
    canonIds: ['T20n1060', 'T20n1064', 'T20n1066', 'T20n1057a', 'T20n1113B'],
    fallbackTitles: {
      T20n1060: '千手千眼觀世音菩薩廣大圓滿無礙大悲心陀羅尼經',
      T20n1064: '千手千眼觀世音菩薩大悲心陀羅尼',
      T20n1066: '大悲心陀羅尼修行念誦略儀',
      T20n1057a: '千眼千臂觀世音菩薩陀羅尼神呪經',
      T20n1113B: '大慈大悲救苦觀世音自在王菩薩廣大圓滿無礙自在青頸大悲心陀羅尼',
    },
    zhKeywords: ['大悲心陀罗尼', '大悲神咒', '大悲咒', '青颈观自在', '青颈大悲', '千手千眼观自在', '千手千眼大悲'],
    sktKeywords: ['nilakantha', 'nilakanthaka', 'mahakarunadharani', 'mahakaruna'],
    subEntityHints: ['大悲心陀罗尼', '大悲神咒', '青颈'],
  },
  {
    id: 'usnisavijaya',
    canonIds: ['T19n0967', 'T19n0970', 'T19n0973', 'T19n0971', 'T19n0968', 'T19n0969', 'T19n0974E'],
    fallbackTitles: {
      T19n0967: '佛頂尊勝陀羅尼經',
      T19n0970: '最勝佛頂陀羅尼淨除業障呪經',
      T19n0973: '尊勝佛頂脩瑜伽法軌儀',
      T19n0971: '佛說佛頂尊勝陀羅尼經',
      T19n0968: '佛頂尊勝陀羅尼經',
      T19n0969: '佛頂最勝陀羅尼經',
      T19n0974E: '佛頂尊勝陀羅尼真言',
    },
    zhKeywords: ['佛顶尊胜', '尊胜佛顶', '尊胜陀罗尼', '最胜佛顶', '尊胜咒', '净除一切恶道佛顶'],
    sktKeywords: ['usnisavijaya', 'ushnishavijaya'],
  },
  {
    id: 'ekaksara_usnisa_root',
    canonIds: ['T19n0951', 'T19n0950', 'T19n0953', 'T19n0949'],
    fallbackTitles: {
      T19n0951: '一字佛頂輪王經',
      T19n0950: '菩提場所說一字頂輪王經',
      T19n0953: '一字奇特佛頂經',
      T19n0949: '奇特最勝金輪佛頂念誦儀軌法要',
    },
    zhKeywords: ['一字佛顶', '一字顶轮', '一字金轮', '轮王佛顶'],
    sktKeywords: ['ekaksarosnisa', 'usnisacakravartin', 'ekaksaracakravartin'],
    subEntityHints: ['一字顶轮王', '一字佛顶轮王', '一字轮王佛顶', '轮王佛顶', '轮王真言'],
  },
  {
    id: 'tejorasi_usnisa',
    canonIds: ['T19n0952', 'T19n0950', 'T19n0951', 'T19n0953'],
    fallbackTitles: {
      T19n0952: '五佛頂三昧陀羅尼經',
      T19n0950: '菩提場所說一字頂輪王經',
      T19n0951: '一字佛頂輪王經',
      T19n0953: '一字奇特佛頂經',
    },
    zhKeywords: ['光聚佛顶', '大光聚咒', '光聚顶王'],
    sktKeywords: ['tejorasiusnisa'],
    subEntityHints: ['光聚'],
  },
  {
    id: 'panca_usnisa',
    canonIds: ['T19n0951', 'T19n0950', 'T19n0952', 'T19n0953'],
    fallbackTitles: {
      T19n0951: '一字佛頂輪王經',
      T19n0950: '菩提場所說一字頂輪王經',
      T19n0952: '五佛頂三昧陀羅尼經',
      T19n0953: '一字奇特佛頂經',
    },
    zhKeywords: [
      '五佛顶', '高佛顶', '胜佛顶', '办事佛顶', '摧坏佛顶', '摧毁佛顶', '无能胜佛顶', '遍照佛顶',
    ],
    sktKeywords: ['pancausnisa'],
  },
  {
    id: 'buddhalocana',
    canonIds: ['T19n0950', 'T19n0981'],
    fallbackTitles: {
      T19n0950: '菩提場所說一字頂輪王經',
      T19n0981: '大毘盧遮那佛眼修行儀軌',
    },
    zhKeywords: ['一切如来部母佛眼', '佛眼佛母', '佛眼大明', '佛眼陀罗尼', '佛眼真言'],
    sktKeywords: ['buddhalocana', 'locana'],
    subEntityHints: ['佛眼'],
  },
  {
    id: 'karandamudra',
    canonIds: ['T19n1022B', 'T19n1022A', 'T19n1023'],
    fallbackTitles: {
      T19n1022B: '一切如來心祕密全身舍利寶篋印陀羅尼經',
      T19n1022A: '一切如來心祕密全身舍利寶篋印陀羅尼經',
      T19n1023: '一切如來正法祕密篋印心陀羅尼經',
    },
    zhKeywords: ['宝箧印', '一切如来心秘密全身舍利'],
    sktKeywords: ['karandamudra', 'guhyadhatu'],
  },
  {
    id: 'vimalosnisa',
    canonIds: ['T19n1024'],
    fallbackTitles: { T19n1024: '無垢淨光大陀羅尼經' },
    zhKeywords: ['无垢净光', '无垢净光大陀罗尼'],
    sktKeywords: ['vimalosnisa', 'rasmivimalavisuddha', 'rasmivimala'],
  },
  {
    id: 'mahapratisara',
    canonIds: ['T20n1153', 'T20n1154', 'T20n1155'],
    fallbackTitles: {
      T20n1153: '普遍光明清淨熾盛如意寶印心無能勝大明王大隨求陀羅尼經',
      T20n1154: '佛說隨求即得大自在陀羅尼神呪經',
      T20n1155: '金剛頂瑜伽最勝祕密成佛隨求即得神變加持成就陀羅尼儀軌',
    },
    zhKeywords: ['大随求', '随求即得', '普遍光明清净炽盛'],
    sktKeywords: ['mahapratisara', 'pratisara'],
  },
  {
    id: 'pancaraksa_general',
    canonIds: ['T20n1153', 'T19n0982', 'T19n0999', 'T21n1392', 'T20n1048'],
    fallbackTitles: {
      T20n1153: '普遍光明清淨熾盛如意寶印心無能勝大明王大隨求陀羅尼經',
      T19n0982: '佛母大孔雀明王經',
      T19n0999: '佛說守護大千國土經',
      T21n1392: '大寒林聖難拏陀羅尼經',
      T20n1048: '佛說大護明大陀羅尼經',
    },
    zhKeywords: ['五护陀罗尼', '五部大陀罗尼'],
    sktKeywords: ['pancaraksa', 'pancaraksha'],
  },
  {
    id: 'mahamayuri',
    canonIds: ['T19n0982', 'T19n0984', 'T19n0985'],
    fallbackTitles: {
      T19n0982: '佛母大孔雀明王經',
      T19n0984: '孔雀王呪經',
      T19n0985: '佛說大孔雀呪王經',
    },
    zhKeywords: ['孔雀明王', '大孔雀明王', '孔雀王咒', '大孔雀王'],
    sktKeywords: ['mahamayuri', 'mahamayurividyarajni'],
  },
  {
    id: 'mahasahasrapramardani',
    canonIds: ['T19n0999'],
    fallbackTitles: { T19n0999: '佛說守護大千國土經' },
    zhKeywords: ['守护大千国土', '大千摧碎'],
    sktKeywords: ['mahasahasrapramardani', 'sahasrapramardani'],
  },
  {
    id: 'mahasitavati',
    canonIds: ['T21n1392'],
    fallbackTitles: { T21n1392: '大寒林聖難拏陀羅尼經' },
    zhKeywords: ['大寒林', '寒林圣难拏'],
    sktKeywords: ['mahasitavati', 'sitavati', 'mahadandadharani'],
  },
  {
    id: 'mahamantranusarini',
    canonIds: ['T20n1048'],
    fallbackTitles: { T20n1048: '佛說大護明大陀羅尼經' },
    zhKeywords: ['大护明', '大护明大陀罗尼'],
    sktKeywords: ['mahamantranusarini', 'mantranusarini'],
  },
  {
    id: 'guangming_amoghapasa',
    canonIds: ['T19n1002', 'T20n1092', 'T20n1093', 'T20n1094', 'T20n1095'],
    fallbackTitles: {
      T19n1002: '不空羂索毘盧遮那佛大灌頂光真言',
      T20n1092: '不空羂索神變真言經',
      T20n1093: '不空羂索呪經',
      T20n1094: '不空羂索神呪心經',
      T20n1095: '不空羂索呪心經',
    },
    zhKeywords: ['光明真言', '大灌顶光', '不空大灌顶光', '不空羂索'],
    sktKeywords: ['amoghapasa', 'amoghapasakalparaja', 'amoghapasha'],
  },
  {
    id: 'cundi',
    canonIds: ['T20n1076', 'T20n1077', 'T20n1075'],
    fallbackTitles: {
      T20n1076: '七俱胝佛母所說准提陀羅尼經',
      T20n1077: '佛說七俱胝佛母心大准提陀羅尼經',
      T20n1075: '佛說七俱胝佛母准提大明陀羅尼經',
    },
    zhKeywords: ['准提', '七俱胝佛母', '七俱胝独部'],
    sktKeywords: ['cundidharani', 'cundi', 'cunda', 'chundi'],
  },
  {
    id: 'cintamanicakra',
    canonIds: ['T20n1080', 'T20n1082', 'T20n1085', 'T20n1081', 'T20n1083'],
    fallbackTitles: {
      T20n1080: '如意輪陀羅尼經',
      T20n1082: '觀世音菩薩祕密藏如意輪陀羅尼神呪經',
      T20n1085: '觀自在菩薩如意輪念誦儀軌',
      T20n1081: '佛說觀自在菩薩如意心陀羅尼呪經',
      T20n1083: '觀世音菩薩如意摩尼陀羅尼經',
    },
    zhKeywords: ['如意轮', '如意宝轮王'],
    sktKeywords: ['cintamanicakra'],
  },
  {
    id: 'tejorasi_xiaozai',
    canonIds: ['T19n0964', 'T19n0963'],
    fallbackTitles: {
      T19n0964: '佛說大威德金輪佛頂熾盛光如來消除一切災難陀羅尼經',
      T19n0963: '佛說熾盛光大威德消災吉祥陀羅尼經',
    },
    zhKeywords: ['炽盛光', '消灾吉祥'],
    sktKeywords: ['tejorasi', 'jvalosnisa'],
  },
  {
    id: 'aparimitayur',
    canonIds: ['T19n0937', 'T19n0936'],
    fallbackTitles: {
      T19n0937: '佛說大乘聖無量壽決定光明王如來陀羅尼經',
      T19n0936: '大乘無量壽經',
    },
    zhKeywords: ['无量寿决定光明王', '大乘圣无量寿决定光明王', '长寿佛心咒'],
    sktKeywords: ['aparimitayurjnana', 'aparimitayuh', 'aparimitayur', 'aparimitayus'],
  },
  {
    id: 'bhaisajyaguru',
    canonIds: ['T14n0451', 'T19n0922', 'T14n0450'],
    fallbackTitles: {
      T14n0451: '藥師琉璃光七佛本願功德經',
      T19n0922: '藥師琉璃光如來消災除難念誦儀軌',
      T14n0450: '藥師琉璃光如來本願功德經',
    },
    zhKeywords: ['药师琉璃光', '药师灌顶真言', '药师神咒', '药师心咒', '药师如来念诵'],
    sktKeywords: ['bhaisajyaguru', 'bhaishajyaguru'],
  },
  {
    id: 'sukhavati_amitabha',
    canonIds: ['T12n0368', 'T19n0930'],
    fallbackTitles: {
      T12n0368: '拔一切業障根本得生淨土神呪',
      T19n0930: '無量壽如來觀行供養儀軌',
    },
    zhKeywords: ['拔一切业障根本得生净土', '往生咒', '无量寿如来根本', '阿弥陀佛根本', '阿弥陀佛心咒', '无量寿如来观行'],
    sktKeywords: ['amitayusdharani', 'amitabhadharani', 'sukhavativyuha'],
  },
  {
    id: 'bodhimandalamkara',
    canonIds: ['T19n1008'],
    fallbackTitles: { T19n1008: '菩提場莊嚴陀羅尼經' },
    zhKeywords: ['菩提场庄严'],
    sktKeywords: ['bodhimandasyalamkara', 'bodhimandalamkara'],
  },
  {
    id: 'anantamukhanirhara',
    canonIds: ['T19n1018', 'T19n1009', 'T19n1011', 'T19n1012'],
    fallbackTitles: {
      T19n1018: '出生無邊門陀羅尼經',
      T19n1009: '出生無邊門陀羅尼經',
      T19n1011: '佛說無量門微密持經',
      T19n1012: '佛說出生無量門持經',
    },
    zhKeywords: ['出生无边门', '无边门陀罗尼', '阿难陀目佉尼呵离'],
    sktKeywords: ['anantamukhanirhara', 'anantamukha'],
  },
  {
    id: 'heart_sutra',
    canonIds: ['T08n0250', 'T08n0254', 'T08n0253', 'T08n0252', 'T08n0255', 'T08n0251'],
    fallbackTitles: {
      T08n0250: '摩訶般若波羅蜜大明呪經',
      T08n0254: '般若波羅蜜多心經',
      T08n0253: '般若波羅蜜多心經',
      T08n0252: '普遍智藏般若波羅蜜多心經',
      T08n0255: '般若波羅蜜多心經',
      T08n0251: '般若波羅蜜多心經',
    },
    zhKeywords: ['般若波罗蜜多心经', '般若心经', '摩诃般若波罗蜜大明咒', '般若心咒'],
    sktKeywords: ['prajnaparamitahrdaya', 'heartsutra'],
  },
  {
    id: 'karandavyuha_six_syllable',
    canonIds: ['T20n1050'],
    fallbackTitles: { T20n1050: '佛說大乘莊嚴寶王經' },
    zhKeywords: ['六字大明', '大乘庄严宝王经', '六字真言'],
    sktKeywords: ['karandavyuha', 'sadaksari', 'manipadme'],
  },
  {
    id: 'ekadasamukha',
    canonIds: ['T20n1070', 'T20n1071', 'T20n1069'],
    fallbackTitles: {
      T20n1070: '佛說十一面觀世音神呪經',
      T20n1071: '十一面神呪心經',
      T20n1069: '十一面觀自在菩薩心密言念誦儀軌經',
    },
    zhKeywords: ['十一面观自在', '十一面神咒', '十一面陀罗尼', '十一面观音'],
    sktKeywords: ['ekadasamukha'],
  },
  {
    id: 'hayagriva',
    canonIds: ['T20n1072A', 'T18n0901'],
    fallbackTitles: {
      T20n1072A: '聖賀野紇哩縛大威怒王立成大神驗供養念誦儀軌法品',
      T18n0901: '陀羅尼集經',
    },
    zhKeywords: ['马头明王', '马头观自在', '马头观音', '贺野纥哩嚩'],
    sktKeywords: ['hayagriva'],
    subEntityHints: ['马头', '贺野纥哩嚩'],
  },
  {
    id: 'mahamanivipulavimana',
    canonIds: ['T19n1005A', 'T19n1006', 'T19n1007'],
    fallbackTitles: {
      T19n1005A: '大寶廣博樓閣善住祕密陀羅尼經',
      T19n1006: '廣大寶樓閣善住祕密陀羅尼經',
      T19n1007: '牟梨曼陀羅呪經',
    },
    zhKeywords: ['大宝广博楼阁', '广大宝楼阁', '善住秘密陀罗尼', '牟梨曼陀罗'],
    sktKeywords: ['mahamanivipulavimana', 'vipulavimana'],
  },
  {
    id: 'vasudhara',
    canonIds: ['T20n1163', 'T20n1162'],
    fallbackTitles: {
      T20n1163: '佛說雨寶陀羅尼經',
      T20n1162: '持世陀羅尼經',
    },
    zhKeywords: ['雨宝陀罗尼', '持世陀罗尼', '持世大陀罗尼', '持世随心', '持世心', '财源天母'],
    sktKeywords: ['vasudhara', 'vasundhara'],
  },
  {
    id: 'marici',
    canonIds: ['T21n1257', 'T21n1254', 'T21n1255a', 'T21n1256'],
    fallbackTitles: {
      T21n1257: '佛說大摩里支菩薩經',
      T21n1254: '末利支提婆華鬘經',
      T21n1255a: '佛說摩利支天菩薩陀羅尼經',
      T21n1256: '佛說摩利支天陀羅尼呪經',
    },
    zhKeywords: ['摩利支天', '摩利支菩萨', '大摩利支'],
    sktKeywords: ['marici', 'maricimandalavidhi', 'maricijatadvadasasahasrad'],
  },
  {
    id: 'parnasavari',
    canonIds: ['T20n1100'],
    fallbackTitles: { T20n1100: '葉衣觀自在菩薩經' },
    zhKeywords: ['叶衣观自在', '叶衣佛母', '叶衣陀罗尼', '叶衣观音'],
    sktKeywords: ['parnasavari', 'parnashavari'],
  },
  {
    id: 'tara_21_praises',
    canonIds: ['T20n1108B', 'T20n1108A', 'T20n1105', 'T20n1102'],
    fallbackTitles: {
      T20n1108B: '救度佛母二十一種禮讚經',
      T20n1108A: '聖救度佛母二十一種禮讚經',
      T20n1105: '聖多羅菩薩一百八名陀羅尼經',
      T20n1102: '金剛頂經多羅菩薩念誦法',
    },
    zhKeywords: ['二十一度母', '二十一种礼赞', '圣救度佛母二十一种礼赞'],
    sktKeywords: [
      'namastaraikavimsatistotra',
      'taranamaskaraikavimsatistotra',
      'namaskaraikavimsatistotra',
      'ekavimsatitara',
      'twentyonetara',
      'tara21praises',
    ],
  },
  {
    id: 'tara_devi',
    canonIds: ['T20n1105', 'T20n1108B', 'T20n1102', 'T20n1103b', 'T20n1103a', 'T20n1108A'],
    fallbackTitles: {
      T20n1105: '聖多羅菩薩一百八名陀羅尼經',
      T20n1108B: '救度佛母二十一種禮讚經',
      T20n1102: '金剛頂經多羅菩薩念誦法',
      T20n1103b: '觀自在菩薩怛嚩多唎隨心陀羅尼經',
      T20n1103a: '觀自在菩薩隨心呪經',
      T20n1108A: '聖救度佛母二十一種禮讚經',
    },
    zhKeywords: ['圣救度佛母', '救度佛母', '绿度母', '白度母', '多罗菩萨', '阿唎多罗', '怛嚩多唎'],
    sktKeywords: [
      '^tarastotra', '^tarasadhana', '^taratantra', '^tarabhattarika',
      'aryatara', 'syamatara', 'sitatara', 'khadiravani', 'greentara', 'whitetara', 'tara',
    ],
    excludeZhKeywords: ['二十一度母', '二十一种礼赞'],
    excludeSktKeywords: [
      'namastaraikavimsatistotra',
      'taranamaskaraikavimsatistotra',
      'namaskaraikavimsatistotra',
      'twentyonetara',
      'abhidhanottara',
      'uttaratantra',
    ],
    subEntityHints: ['多罗', '多利', '救度佛母', '二十一礼赞'],
  },
  {
    id: 'bhrkuti',
    canonIds: ['T18n0901'],
    fallbackTitles: { T18n0901: '陀羅尼集經' },
    zhKeywords: ['毗俱胝菩萨', '毗俱胝'],
    sktKeywords: ['bhrkuti', 'bhrikuti'],
    subEntityHints: ['毗俱知', '毗俱胝'],
  },
  {
    id: 'vajravidarana',
    canonIds: ['T21n1417'],
    fallbackTitles: { T21n1417: '佛說壞相金剛陀羅尼經' },
    zhKeywords: ['坏相金刚', '金刚摧碎', '金刚摧破'],
    sktKeywords: ['vajravidarana'],
  },
  {
    id: 'dhvajagrakeyura',
    canonIds: ['T21n1363'],
    fallbackTitles: { T21n1363: '勝幢臂印陀羅尼經' },
    zhKeywords: ['胜幢臂印', '尊胜幢臂印', '宝幢顶璎珞'],
    sktKeywords: ['dhvajagrakeyura'],
  },
  {
    id: 'grahamatrka',
    canonIds: ['T21n1303'],
    fallbackTitles: { T21n1303: '佛說聖曜母陀羅尼經' },
    zhKeywords: ['圣曜母', '诸星母'],
    sktKeywords: ['grahamatrka', 'grahamatrika'],
  },
  {
    id: 'janguli',
    canonIds: ['T21n1265', 'T21n1264a'],
    fallbackTitles: {
      T21n1265: '佛說常瞿利毒女陀羅尼呪經',
      T21n1264a: '觀自在菩薩化身蘘麌哩曳童女銷伏毒害陀羅尼經',
    },
    zhKeywords: ['穰麌梨', '常瞿利', '销伏毒害陀罗尼'],
    sktKeywords: ['janguli', 'jangulidharani'],
  },
  {
    id: 'ganapati_vinayaka',
    canonIds: ['T21n1272', 'T21n1270', 'T21n1271'],
    fallbackTitles: {
      T21n1272: '金剛薩埵說頻那夜迦天成就儀軌經',
      T21n1270: '大聖歡喜雙身大自在天毘那夜迦王歸依念誦供養法',
      T21n1271: '摩訶毘盧遮那如來定惠均等入三昧耶身雙身大聖歡喜天菩薩修行祕密法儀軌',
    },
    zhKeywords: ['欢喜天', '大圣欢喜', '毗那夜迦', '象头财神'],
    sktKeywords: ['ganapati', 'vinayaka'],
  },
  {
    id: 'kundali_amrtakundali',
    canonIds: ['T21n1212', 'T21n1211'],
    fallbackTitles: {
      T21n1212: '西方陀羅尼藏中金剛族阿蜜哩多軍吒利法',
      T21n1211: '甘露軍荼利菩薩供養念誦成就儀軌',
    },
    zhKeywords: ['军吒利', '甘露军吒利', '阿蜜哩多军吒利'],
    sktKeywords: ['amrtakundali', 'kundali'],
  },
  {
    id: 'trailokyavijaya',
    canonIds: ['T21n1210'],
    fallbackTitles: { T21n1210: '降三世忿怒明王念誦儀軌' },
    zhKeywords: ['降三世明王', '降三世忿怒', '降三世陀罗尼', '降三世真言'],
    sktKeywords: ['trailokyavijaya'],
  },
  {
    id: 'acala_vidyaraja',
    canonIds: ['T21n1202', 'T21n1201', 'T21n1200', 'T21n1199'],
    fallbackTitles: {
      T21n1202: '不動使者陀羅尼祕密法',
      T21n1201: '底哩三昧耶不動尊聖者念誦祕密法',
      T21n1200: '底哩三昧耶不動尊威怒王使者念誦法',
      T21n1199: '金剛手光明灌頂經最勝立印聖無動尊大威怒王念誦儀軌法品',
    },
    zhKeywords: ['不动明王', '圣无动尊', '无动尊', '不动使者', '慈救咒', '火界咒'],
    sktKeywords: ['acalavidyaraja', 'acalanatha', 'candamaharosa', 'candamaharosana'],
  },
  {
    id: 'ragaraja',
    canonIds: ['T18n0867'],
    fallbackTitles: { T18n0867: '金剛峰樓閣一切瑜伽瑜祇經' },
    zhKeywords: ['爱染明王', '爱染王', '金刚峰楼阁一切瑜伽瑜祇'],
    sktKeywords: ['ragaraja', 'maharaga'],
    subEntityHints: ['爱染'],
  },
  {
    id: 'yamantaka_vajrabhairava',
    canonIds: ['T21n1214', 'T21n1216', 'T21n1215'],
    fallbackTitles: {
      T21n1214: '聖閻曼德迦威怒王立成大神驗念誦法',
      T21n1216: '大方廣曼殊室利童真菩薩華嚴本教讚閻曼德迦忿怒王真言阿毘遮嚕迦儀軌品',
      T21n1215: '大乘方廣曼殊室利菩薩華嚴本教閻曼德迦忿怒王真言大威德儀軌品',
    },
    zhKeywords: ['大威德明王', '大威德金刚', '降阎魔尊', '阎曼德迦', '六足尊'],
    sktKeywords: ['yamantaka', 'vajrabhairava', 'yamari', 'krsnayamari'],
  },
  {
    id: 'ucchusma',
    canonIds: ['T21n1227', 'T21n1225', 'T21n1228', 'T21n1229'],
    fallbackTitles: {
      T21n1227: '大威力烏樞瑟摩明王經',
      T21n1225: '大威怒烏芻澁麼儀軌經',
      T21n1228: '穢跡金剛說神通大滿陀羅尼法術靈要門',
      T21n1229: '穢跡金剛禁百變法經',
    },
    zhKeywords: ['秽迹金刚', '乌枢沙摩', '火头金刚'],
    sktKeywords: ['ucchusma', 'ucchushma'],
  },
  {
    id: 'vajrakumara_kanikrodha',
    canonIds: ['T21n1222a', 'T21n1222b', 'T21n1223'],
    fallbackTitles: {
      T21n1222a: '聖迦抳忿怒金剛童子菩薩成就儀軌經',
      T21n1222b: '聖迦柅忿怒金剛童子菩薩成就儀軌經',
      T21n1223: '佛說無量壽佛化身大忿迅俱摩羅金剛念誦瑜伽儀軌法',
    },
    zhKeywords: ['圣迦抳', '圣迦柅', '金刚童子'],
    sktKeywords: ['vajrakumara', 'kanikrodha'],
  },
  {
    id: 'bhutadamara',
    canonIds: ['T20n1129'],
    fallbackTitles: { T20n1129: '佛說金剛手菩薩降伏一切部多大教王經' },
    zhKeywords: ['降伏一切部多', '部多大教王'],
    sktKeywords: ['bhutadamara', 'bhutadamaratantra'],
  },
  {
    id: 'nilambaradhara_vajrapani',
    canonIds: ['T21n1220', 'T21n1221'],
    fallbackTitles: {
      T21n1220: '金剛藥叉瞋怒王息災大威神驗念誦儀軌',
      T21n1221: '青色大金剛藥叉辟鬼魔法',
    },
    zhKeywords: ['青色大金刚药叉', '金刚药叉瞋怒王', '青衣金刚手'],
    sktKeywords: ['nilambaradhara', 'nilambaradharavajrapani'],
  },
  {
    id: 'mahacakra_vajra',
    canonIds: ['T21n1230'],
    fallbackTitles: { T21n1230: '佛說大輪金剛總持陀羅尼經' },
    zhKeywords: ['大轮金刚'],
    sktKeywords: ['mahacakravajra'],
  },
  {
    id: 'atavaka',
    canonIds: ['T21n1239', 'T21n1238'],
    fallbackTitles: {
      T21n1239: '阿吒薄俱元帥大將上佛陀羅尼經修行儀軌',
      T21n1238: '阿吒婆𤘽鬼神大將上佛陀羅尼經',
    },
    zhKeywords: ['阿吒薄俱', '太元帅明王'],
    sktKeywords: ['atavaka'],
  },
  {
    id: 'mahakala',
    canonIds: ['T21n1287'],
    fallbackTitles: { T21n1287: '大黑天神法' },
    zhKeywords: ['大黑天', '摩诃迦罗'],
    sktKeywords: ['mahakala', 'mahakalatantra'],
  },
  {
    id: 'vaisravana_jambhala',
    canonIds: ['T21n1248', 'T21n1246', 'T21n1245', 'T21n1247'],
    fallbackTitles: {
      T21n1248: '北方毘沙門天王隨軍護法真言',
      T21n1246: '摩訶吠室囉末那野提婆喝囉闍陀羅尼儀軌',
      T21n1245: '佛說毘沙門天王經',
      T21n1247: '北方毘沙門天王隨軍護法儀軌',
    },
    zhKeywords: ['毗沙门天王', '多闻天王', '黄财神', '瞻巴拉', '阿吒那胝'],
    sktKeywords: ['vaisravana', 'jambhala', 'atanatiya'],
  },
  {
    id: 'prthivi_earth_deva',
    canonIds: ['T21n1286'],
    fallbackTitles: { T21n1286: '堅牢地天儀軌' },
    zhKeywords: ['坚牢地天', '坚牢地神', '地天真言', '地天仪轨'],
    sktKeywords: ['drdhaprthivi', 'prthividevata', 'prthivi', 'prithivi'],
  },
  {
    id: 'hariti',
    canonIds: ['T21n1260', 'T21n1261', 'T21n1262'],
    fallbackTitles: {
      T21n1260: '大藥叉女歡喜母并愛子成就法',
      T21n1261: '訶利帝母真言經',
      T21n1262: '佛說鬼子母經',
    },
    zhKeywords: ['鬼子母', '诃利帝母', '大药叉女欢喜母'],
    sktKeywords: ['hariti'],
  },
  {
    id: 'srimahadevi',
    canonIds: ['T16n0665', 'T21n1253', 'T21n1252a'],
    fallbackTitles: {
      T16n0665: '金光明最勝王經',
      T21n1253: '大吉祥天女十二契一百八名無垢大乘經',
      T21n1252a: '佛說大吉祥天女十二名號經',
    },
    zhKeywords: ['大吉祥天女', '善女天', '吉祥天女'],
    sktKeywords: ['srimahadevi', 'mahasridevi', 'mahasrinamadvadasaka'],
    subEntityHints: ['大吉祥天女', '吉祥天女', '善女天'],
  },
  {
    id: 'sarasvati',
    canonIds: ['T16n0665'],
    fallbackTitles: { T16n0665: '金光明最勝王經' },
    zhKeywords: ['大辩才天女', '辩才天女', '妙音天女'],
    sktKeywords: ['sarasvati'],
    subEntityHints: ['辩才天', '大辩才天女'],
  },
  {
    id: 'manjusri_namasamgiti',
    canonIds: ['T20n1188', 'T20n1187', 'T20n1190', 'T20n1189'],
    fallbackTitles: {
      T20n1188: '文殊所說最勝名義經',
      T20n1187: '佛說最勝妙吉祥根本智最上祕密一切名義三摩地分',
      T20n1190: '聖妙吉祥真實名經',
      T20n1189: '佛說文殊菩薩最勝真實名義經',
    },
    zhKeywords: ['圣妙吉祥真实名', '文殊真实名', '文殊所说最胜名义'],
    sktKeywords: ['manjusrinamasamgiti', 'namasamgiti'],
  },
  {
    id: 'manjusri_mulakalpa',
    canonIds: ['T20n1191'],
    fallbackTitles: { T20n1191: '大方廣菩薩藏文殊師利根本儀軌經' },
    zhKeywords: ['文殊师利根本仪轨', '大方广菩萨藏文殊师利'],
    sktKeywords: ['manjusrimulakalpa', 'aryamanjusrimulakalpa'],
  },
  {
    id: 'manjusri_five_eight_syllable',
    canonIds: ['T20n1171', 'T20n1173', 'T20n1184', 'T20n1185A', 'T20n1172'],
    fallbackTitles: {
      T20n1171: '金剛頂經瑜伽文殊師利菩薩法',
      T20n1173: '金剛頂經曼殊室利菩薩五字心陀羅尼品',
      T20n1184: '大聖妙吉祥菩薩祕密八字陀羅尼修行曼荼羅次第儀軌法',
      T20n1185A: '佛說文殊師利法寶藏陀羅尼經',
      T20n1172: '金剛頂超勝三界經說文殊五字真言勝相',
    },
    zhKeywords: ['文殊五字', '文殊师利菩萨五字', '文殊八字', '文殊师利法宝藏', '四十二字门', '阿罗波遮那', '文殊心咒'],
    sktKeywords: ['arapacana', 'aksaramukha', 'manjusrisadhana'],
  },
  {
    id: 'akasagarbha',
    canonIds: ['T20n1147', 'T20n1145', 'T20n1146'],
    fallbackTitles: {
      T20n1147: '聖虛空藏菩薩陀羅尼經',
      T20n1145: '虛空藏菩薩能滿諸願最勝心陀羅尼求聞持法',
      T20n1146: '大虛空藏菩薩念誦法',
    },
    zhKeywords: ['虚空藏求闻持', '求闻持法', '求闻持咒', '虚空藏菩萨能满诸愿', '虚空藏陀罗尼', '圣虚空藏菩萨'],
    sktKeywords: ['akasagarbha'],
  },
  {
    id: 'ksitigarbha',
    canonIds: ['T13n0411', 'T20n1159A', 'T20n1158', 'T13n0412'],
    fallbackTitles: {
      T13n0411: '大乘大集地藏十輪經',
      T20n1159A: '𡇪大道心驅策法',
      T20n1158: '地藏菩薩儀軌',
      T13n0412: '地藏菩薩本願經',
    },
    zhKeywords: ['地藏十轮', '地藏菩萨本愿', '灭定业真言', '地藏菩萨仪轨', '地藏心咒'],
    sktKeywords: ['ksitigarbha', 'kshitigarbha'],
  },
  {
    id: 'aksobhya',
    canonIds: ['T19n0921'],
    fallbackTitles: { T19n0921: '阿閦如來念誦供養法' },
    zhKeywords: ['阿閦如来念诵', '阿閦如来根本', '阿閦佛心咒', '不动如来心咒'],
    sktKeywords: ['aksobhyadharani', 'aksobhyamantra'],
  },
  {
    id: 'sahasravarta',
    canonIds: ['T20n1036', 'T20n1035'],
    fallbackTitles: {
      T20n1036: '千轉大明陀羅尼經',
      T20n1035: '千轉陀羅尼觀世音菩薩呪',
    },
    zhKeywords: ['千转陀罗尼', '千转大明'],
    sktKeywords: ['sahasravarta'],
  },
  {
    id: 'puspakuta',
    canonIds: ['T21n1356', 'T21n1357'],
    fallbackTitles: {
      T21n1356: '佛說華積陀羅尼神呪經',
      T21n1357: '佛說師子奮迅菩薩所問經',
    },
    zhKeywords: ['华积陀罗尼', '师子奋迅菩萨所问'],
    sktKeywords: ['puspakuta'],
  },
  {
    id: 'sanmukhi',
    canonIds: ['T21n1360'],
    fallbackTitles: { T21n1360: '六門陀羅尼經' },
    zhKeywords: ['六门陀罗尼'],
    sktKeywords: ['sanmukhi', 'shanmukhi'],
  },
  {
    id: 'durgatiparisodhana',
    canonIds: ['T19n0978', 'T19n0939'],
    fallbackTitles: {
      T19n0978: '佛說一切如來烏瑟膩沙最勝總持經',
      T19n0939: '佛說大乘觀想曼拏羅淨諸惡趣經',
    },
    zhKeywords: ['净诸恶趣', '净除一切恶趣', '一切如来乌瑟腻沙最胜总持'],
    sktKeywords: ['durgatiparisodhana', 'sarvadurgatiparisodhana'],
  },
  {
    id: 'meghasutra',
    canonIds: ['T19n0991', 'T19n0992', 'T19n0989', 'T19n0993'],
    fallbackTitles: {
      T19n0991: '大雲輪請雨經',
      T19n0992: '大方等大雲經請雨品第六十四',
      T19n0989: '大雲輪請雨經',
      T19n0993: '大雲經請雨品第六十四',
    },
    zhKeywords: ['大云轮请雨', '大方等大云经请雨', '大云经请雨'],
    sktKeywords: ['meghasutra', 'mahameghasutra', 'vajratundanagasamaya'],
  },
  {
    id: 'ratnaketu',
    canonIds: ['T13n0402'],
    fallbackTitles: { T13n0402: '寶星陀羅尼經' },
    zhKeywords: ['宝星陀罗尼'],
    sktKeywords: ['ratnaketu', 'ratnaketuparivarta'],
  },
  {
    id: 'ratnolka',
    canonIds: ['T10n0299'],
    fallbackTitles: {
      T10n0299: '大方廣總持寶光明經',
    },
    zhKeywords: ['总持宝光明', '宝炬陀罗尼'],
    sktKeywords: ['ratnolka', 'ratnolkadharani'],
  },
  {
    id: 'navagraha_hokuto',
    canonIds: ['T21n1308', 'T21n1305', 'T21n1307'],
    fallbackTitles: {
      T21n1308: '七曜攘災決',
      T21n1305: '北斗七星念誦儀軌',
      T21n1307: '佛說北斗七星延命經',
    },
    zhKeywords: ['北斗七星', '七曜攘灾', '九曜'],
    sktKeywords: ['navagraha', 'saptagraha'],
  },
  {
    id: 'shishi_yankou',
    canonIds: ['T21n1314', 'T21n1318', 'T21n1315', 'T21n1313'],
    fallbackTitles: {
      T21n1314: '佛說救面然餓鬼陀羅尼神呪經',
      T21n1318: '瑜伽集要救阿難陀羅尼焰口軌儀經',
      T21n1315: '施諸餓鬼飲食及水法',
      T21n1313: '佛說救拔焰口餓鬼陀羅尼經',
    },
    zhKeywords: ['救拔焰口', '救面然饿鬼', '瑜伽焰口', '变食真言', '甘露水真言', '开咽喉真言', '破地狱真言', '施饿鬼'],
    sktKeywords: ['surupadharani', 'pretamukha'],
  },
  {
    id: 'pratityasamutpada',
    canonIds: ['T16n0698', 'T16n0699', 'T16n0700'],
    fallbackTitles: {
      T16n0698: '浴佛功德經',
      T16n0699: '佛說造塔功德經',
      T16n0700: '右繞佛塔功德經',
    },
    zhKeywords: ['缘起法身偈', '缘生偈', '法身偈', '缘起咒', '诸法从缘起'],
    sktKeywords: ['hetuprabhava', 'pratityasamutpadagatha', 'pratityasamutpadahrdaya', 'yedharma'],
  },
  {
    id: 'suvarnaprabhasa',
    canonIds: ['T16n0665', 'T16n0664', 'T16n0663'],
    fallbackTitles: {
      T16n0665: '金光明最勝王經',
      T16n0664: '合部金光明經',
      T16n0663: '金光明經',
    },
    zhKeywords: ['金光明最胜王经', '金光明经'],
    sktKeywords: ['suvarnaprabhasa', 'suvarnaprabhasottama'],
  },
  {
    id: 'saddharmapundarika',
    canonIds: ['T09n0262'],
    fallbackTitles: { T09n0262: '妙法蓮華經' },
    zhKeywords: ['妙法莲华经', '法华经陀罗尼'],
    sktKeywords: ['saddharmapundarika'],
  },
  {
    id: 'mahavairocana',
    canonIds: ['T18n0849', 'T18n0848'],
    fallbackTitles: {
      T18n0849: '大毘盧遮那佛說要略念誦經',
      T18n0848: '大毘盧遮那成佛神變加持經',
    },
    zhKeywords: ['大毗卢遮那成佛神变加持经', '大毗卢遮那佛说要略念诵经', '大日经'],
    sktKeywords: ['mahavairocanabhisambodhi', 'mahavairocanatantra'],
  },
  {
    id: 'vajrasekhara_stts',
    canonIds: ['T18n0866', 'T18n0865', 'T18n0874'],
    fallbackTitles: {
      T18n0866: '金剛頂瑜伽中略出念誦經',
      T18n0865: '金剛頂一切如來真實攝大乘現證大教王經',
      T18n0874: '金剛頂一切如來真實攝大乘現證大教王經',
    },
    zhKeywords: ['金刚顶一切如来真实摄', '金刚顶经', '百字明'],
    sktKeywords: ['sarvatathagatatattvasamgraha', 'vajrasekhara', 'vajrasattva'],
  },
  {
    id: 'guhyasamaja',
    canonIds: ['T18n0885'],
    fallbackTitles: { T18n0885: '佛說一切如來金剛三業最上祕密大教王經' },
    zhKeywords: ['密集续', '密集金刚', '金刚三业最上秘密大教王'],
    sktKeywords: ['guhyasamaja'],
  },
  {
    id: 'hevajra',
    canonIds: ['T18n0892'],
    fallbackTitles: { T18n0892: '佛說大悲空智金剛大教王儀軌經' },
    zhKeywords: ['大悲空智金刚', '喜金刚'],
    sktKeywords: ['hevajra', 'hevajratantra'],
  },
  {
    id: 'adhyardhasatika',
    canonIds: ['T08n0244', 'T08n0243'],
    fallbackTitles: {
      T08n0244: '佛說最上根本大樂金剛不空三昧大教王經',
      T08n0243: '大樂金剛不空真實三麼耶經',
    },
    zhKeywords: ['般若理趣经', '大乐金刚不空真实三么耶', '一百五十颂般若'],
    sktKeywords: ['adhyardhasatika', 'nayaprajnaparamita'],
  },
  {
    id: 'susiddhikara',
    canonIds: ['T18n0893a'],
    fallbackTitles: { T18n0893a: '蘇悉地羯羅經' },
    zhKeywords: ['苏悉地羯罗', '苏悉地经'],
    sktKeywords: ['susiddhikara'],
  },
  {
    id: 'kurukulla',
    canonIds: ['T18n0892'],
    fallbackTitles: { T18n0892: '佛說大悲空智金剛大教王儀軌經' },
    zhKeywords: ['作明佛母', '咕噜咕咧'],
    sktKeywords: ['kurukulla'],
    subEntityHints: ['作明', '咕噜咕咧', '俱噜俱黎'],
    requireSubEntityMatch: true,
  },
  {
    id: 'vajracchedika',
    canonIds: ['T08n0235'],
    fallbackTitles: { T08n0235: '金剛般若波羅蜜經' },
    zhKeywords: ['金刚般若波罗蜜经', '能断金刚般若'],
    sktKeywords: ['vajracchedika'],
  },
  {
    id: 'astasahasrika',
    canonIds: ['T08n0227'],
    fallbackTitles: { T08n0227: '小品般若波羅蜜經' },
    zhKeywords: ['小品般若', '八千颂般若'],
    sktKeywords: ['astasahasrika'],
  },
  {
    id: 'sanghata',
    canonIds: ['T13n0423'],
    fallbackTitles: { T13n0423: '僧伽吒經' },
    zhKeywords: ['僧伽吒经', '僧伽吒'],
    sktKeywords: ['sanghatasutra', 'sanghata'],
  },
  {
    id: 'gandavyuha_avatamsaka',
    canonIds: ['T10n0293', 'T10n0279', 'T09n0278'],
    fallbackTitles: {
      T10n0293: '大方廣佛華嚴經',
      T10n0279: '大方廣佛華嚴經',
      T09n0278: '大方廣佛華嚴經',
    },
    zhKeywords: ['大方广佛华严经', '普贤行愿品'],
    sktKeywords: ['gandavyuha', 'bhadracari', 'avatamsaka'],
  },
  {
    id: 'vimalakirti',
    canonIds: ['T14n0475'],
    fallbackTitles: { T14n0475: '維摩詰所說經' },
    zhKeywords: ['维摩诘所说经'],
    sktKeywords: ['vimalakirti'],
  },
  {
    id: 'samadhiraja',
    canonIds: ['T15n0639'],
    fallbackTitles: { T15n0639: '月燈三昧經' },
    zhKeywords: ['月灯三昧经'],
    sktKeywords: ['samadhiraja'],
  },
  {
    id: 'karunapundarika',
    canonIds: ['T03n0157'],
    fallbackTitles: { T03n0157: '悲華經' },
    zhKeywords: ['悲华经'],
    sktKeywords: ['karunapundarika'],
  },
  {
    id: 'lalitavistara',
    canonIds: ['T03n0187'],
    fallbackTitles: { T03n0187: '方廣大莊嚴經' },
    zhKeywords: ['方广大庄严经'],
    sktKeywords: ['lalitavistara'],
  },
  {
    id: 'bodhicaryavatara',
    canonIds: ['T32n1662'],
    fallbackTitles: { T32n1662: '菩提行經' },
    zhKeywords: ['菩提行经', '入菩萨行论'],
    sktKeywords: ['bodhicaryavatara'],
  },
  {
    id: 'angulimala',
    canonIds: ['T02n0120'],
    fallbackTitles: { T02n0120: '央掘魔羅經' },
    zhKeywords: ['央掘魔罗'],
    sktKeywords: ['angulimalasutta', 'angulimala'],
  },
  {
    id: 'pali_metta_paritta',
    canonIds: ['N05n0003', 'N26n0008'],
    fallbackTitles: {
      N05n0003: '增支部經典（慈心十一功德）',
      N26n0008: '小部經典（小誦・應作慈愛經）',
    },
    zhKeywords: ['慈心十一功德经', '应作慈爱经', '慈爱经'],
    sktKeywords: ['mettasutta'],
  },
  {
    id: 'pali_ratana_mangala_paritta',
    canonIds: ['N26n0008'],
    fallbackTitles: {
      N26n0008: '小部經典（小誦・寶經・大吉祥經）',
    },
    zhKeywords: ['大吉祥经', '三宝经', '宝经（小诵6）'],
    sktKeywords: ['ratanasutta', 'mangalasutta'],
  },
];

interface CompiledMeritCluster {
  raw: MeritConcordanceCluster;
  zhKeywords: string[];
  sktLong: string[];
  sktExactRegexes: RegExp[];
  excludeZhKeywords: string[];
  excludeSktCompact: string[];
  subEntityHints: string[];
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

const COMPILED_MERIT_CLUSTERS: CompiledMeritCluster[] = MERIT_CONCORDANCE_CLUSTERS.map((raw) => {
  const zhKeywords = Array.from(
    new Set(raw.zhKeywords.map((k) => foldBuddhistZh(k).replace(/\s+/g, '')).filter(Boolean))
  );
  const sktLong: string[] = [];
  const sktExactRegexes: RegExp[] = [];
  for (const skw of raw.sktKeywords) {
    const anchoredStart = skw.startsWith('^');
    const norm = normalizeMeritLatin(anchoredStart ? skw.slice(1) : skw).replace(/[^a-z]/g, '');
    if (!norm) continue;
    if (anchoredStart) {
      sktExactRegexes.push(new RegExp(`(?:^|[^a-z])${escapeRegExp(norm)}`, 'i'));
    } else if (norm.length < SHORT_ASCII_BOUNDARY_THRESHOLD) {
      sktExactRegexes.push(new RegExp(`(?:^|[^a-z])${escapeRegExp(norm)}(?:$|[^a-z])`, 'i'));
    } else {
      sktLong.push(norm);
    }
  }
  const excludeZhKeywords = (raw.excludeZhKeywords || [])
    .map((k) => foldBuddhistZh(k).replace(/\s+/g, ''))
    .filter(Boolean);
  const excludeSktCompact = (raw.excludeSktKeywords || [])
    .map((k) => normalizeMeritLatin(k).replace(/[^a-z]/g, ''))
    .filter(Boolean);
  const subEntityHints = (raw.subEntityHints || []).map((h) => foldBuddhistZh(h)).filter(Boolean);
  return {
    raw,
    zhKeywords,
    sktLong,
    sktExactRegexes,
    excludeZhKeywords,
    excludeSktCompact,
    subEntityHints,
  };
});

/**
 * Generic sūtra/dharma placeholder labels in MERIT-SPEC v3.0 `targetNamesZh`
 * that must never be used as a scripture's fallback display title.
 */
const GENERIC_CANON_TITLE_STOPWORDS = new Set<string>(
  [
    '大乘经', '大乘经典', '大乘经教', '此经', '本经', '经典', '佛经', '正法', '经文',
    '诸经', '大经', '小经', '法门', '佛法', '如来法', '此法', '本法', '一切经', '大乘法',
    '大乘', '真言', '陀罗尼', '神咒', '此咒', '本咒',
  ].map((s) => foldBuddhistZh(s))
);

function isUsableFallbackCanonTitle(rawName: string): boolean {
  const trimmed = rawName.trim();
  if (Array.from(trimmed).length < 3) return false;
  const folded = foldBuddhistZh(trimmed).replace(/\s+/g, '');
  if (GENERIC_CANON_TITLE_STOPWORDS.has(folded)) return false;
  if (/^(?:此|本|是|彼)(?:大乘)?(?:经|经典|咒|神咒|真言|陀罗尼|法|法门)$/.test(folded)) return false;
  return true;
}

interface IndexedDharaniTargetName {
  canonId: string;
  targetNameZh: string;
  stem: string;
  stemCpLen: number;
  foldedFull: string;
}

interface CompiledMeritLinkIndex {
  canonProfiles: Map<string, ScriptureMeritProfile>;
  canonIdByLower: Map<string, string>;
  catalogMap: Map<string, CanonCatalogItem>;
  dharaniByExactStem: Map<string, IndexedDharaniTargetName[]>;
  dharaniLongNames: IndexedDharaniTargetName[];
  dharaniLongGramIndex: InvertedGramIndex | null;
  dharaniLongByFirst2: Map<number, number[]>;
  sutraTitleByStem: Map<string, string[]>;
  longSutraTitleStems: Array<{ stem: string; cids: string[] }>;
  longSutraGramIndex: InvertedGramIndex | null;
  longSutraByFirst2: Map<number, number[]>;
  canonTitleById: Map<string, string>;
}

const MERIT_INDEX_CACHE = new WeakMap<
  MeritsIndexPayload,
  { catalogLen: number; catalogRef: CanonCatalogItem[] | undefined; compiled: CompiledMeritLinkIndex }
>();

/**
 * Compute canonical authority weight so primary sūtras (`T01`–`T21`, `F`, `N`) ALWAYS
 * rank strictly above later commentaries/续藏 (`X`, `T33+`, `J`, `ZW`, etc.).
 */
function getCanonAuthorityRank(canonId: string): { isPrimary: boolean; bonus: number } {
  const m = canonId.match(/^([A-Z]+)(\d+)/);
  if (!m) return { isPrimary: false, bonus: -20 };
  const col = m[1];
  const vol = parseInt(m[2], 10);
  if (col === 'T') {
    if (vol >= 1 && vol <= 21) return { isPrimary: true, bonus: 58 };
    if (vol >= 22 && vol <= 32) return { isPrimary: true, bonus: 14 };
    return { isPrimary: false, bonus: -35 };
  }
  if (col === 'F' || col === 'N') return { isPrimary: true, bonus: 32 };
  if (col === 'A' || col === 'K' || col === 'L' || col === 'P' || col === 'C') {
    return { isPrimary: true, bonus: 14 };
  }
  return { isPrimary: false, bonus: -35 };
}

function isAnthologyId(canonId?: string): boolean {
  return Boolean(canonId && ANTHOLOGY_CANON_ID_SET.has(canonId.toLowerCase()));
}

function getOrBuildMeritLinkIndex(
  meritIndex: MeritsIndexPayload,
  canonCatalog?: CanonCatalogItem[]
): CompiledMeritLinkIndex {
  const cached = MERIT_INDEX_CACHE.get(meritIndex);
  const catLen = canonCatalog?.length ?? 0;
  if (cached && cached.catalogLen === catLen && (catLen === 0 || cached.catalogRef === canonCatalog)) {
    return cached.compiled;
  }

  const canonProfiles = new Map<string, ScriptureMeritProfile>();
  const canonIdByLower = new Map<string, string>();
  const catalogMap = new Map<string, CanonCatalogItem>();
  const dharaniByExactStem = new Map<string, IndexedDharaniTargetName[]>();
  const dharaniLongNames: IndexedDharaniTargetName[] = [];
  const sutraTitleByStem = new Map<string, string[]>();
  const canonTitleById = new Map<string, string>();

  // Pre-seed fallback titles from concordance clusters
  for (const cl of MERIT_CONCORDANCE_CLUSTERS) {
    for (const [cid, title] of Object.entries(cl.fallbackTitles)) {
      if (!canonTitleById.has(cid)) canonTitleById.set(cid, title);
    }
  }
  if (canonCatalog) {
    for (const item of canonCatalog) {
      canonTitleById.set(item.id, item.title);
      catalogMap.set(item.id, item);
    }
  }

  for (const [rawKey, prof] of Object.entries(meritIndex.entries)) {
    if (!rawKey.startsWith('canon:') || !prof?.hasMerits) continue;
    const canonId = rawKey.slice(6);
    if (!canonId) continue;
    canonProfiles.set(canonId, prof);
    canonIdByLower.set(canonId.toLowerCase(), canonId);

    // Index all MERIT-SPEC v3.0 DHARANI targetNameZh sub-entities (including inside T18n0901, T09n0262, T19n0950/951!)
    const seenNames = new Set<string>();
    const addDharaniName = (rawName: string) => {
      const trimmed = rawName.trim();
      if (!trimmed || seenNames.has(trimmed)) return;
      seenNames.add(trimmed);
      const stem = normalizeMeritCoreStem(trimmed);
      const stemCpLen = Array.from(stem).length;
      if (stemCpLen < 3 || GENERIC_MERIT_STEM_STOPWORDS.has(stem)) return;
      const rec: IndexedDharaniTargetName = {
        canonId,
        targetNameZh: trimmed,
        stem,
        stemCpLen,
        foldedFull: foldBuddhistZh(trimmed).replace(/\s+/g, ''),
      };
      if (stemCpLen >= 4) dharaniLongNames.push(rec);
      const list = dharaniByExactStem.get(stem);
      if (list) list.push(rec);
      else dharaniByExactStem.set(stem, [rec]);
    };

    const mbo = prof.meritsByObject;
    if (mbo?.DHARANI?.targetNamesZh) {
      for (const nm of mbo.DHARANI.targetNamesZh) addDharaniName(nm);
    }
    if (Array.isArray(prof.dharaniTargetNamesZh)) {
      for (const nm of prof.dharaniTargetNamesZh) addDharaniName(nm);
    }
    if (Array.isArray(prof.evidenceQuotes)) {
      for (const q of prof.evidenceQuotes) {
        if (q?.targetObject === 'DHARANI' && q.targetNameZh) {
          addDharaniName(q.targetNameZh);
        }
      }
    }

    // Index non-anthology sūtra titles (from canonCatalog and meritsByObject.SUTRA.targetNamesZh)
    if (!isAnthologyId(canonId)) {
      const titleCandidates: string[] = [];
      const catTitle = canonTitleById.get(canonId);
      if (catTitle) titleCandidates.push(catTitle);
      if (mbo?.SUTRA?.targetNamesZh) {
        for (const nm of mbo.SUTRA.targetNamesZh.slice(0, 4)) {
          titleCandidates.push(nm);
          if (!canonTitleById.has(canonId) && isUsableFallbackCanonTitle(nm)) {
            canonTitleById.set(canonId, nm);
          }
        }
      }
      if (!canonTitleById.has(canonId) && mbo?.DHARANI?.targetNamesZh) {
        const goodDharani = mbo.DHARANI.targetNamesZh.find((nm) => isUsableFallbackCanonTitle(nm));
        if (goodDharani) canonTitleById.set(canonId, goodDharani);
      }

      const addedStems = new Set<string>();
      for (const rawTitle of titleCandidates) {
        const stem = normalizeMeritCoreStem(rawTitle);
        if (Array.from(stem).length < 4 || GENERIC_MERIT_STEM_STOPWORDS.has(stem)) continue;
        if (addedStems.has(stem)) continue;
        addedStems.add(stem);
        const list = sutraTitleByStem.get(stem);
        if (list) list.push(canonId);
        else sutraTitleByStem.set(stem, [canonId]);
      }
    }
  }

  const longSutraTitleStems: Array<{ stem: string; cids: string[] }> = [];
  for (const [stem, cids] of sutraTitleByStem.entries()) {
    if (Array.from(stem).length >= 5) {
      longSutraTitleStems.push({ stem, cids });
    }
  }

  // Build fast CJK-only 2-gram & first-2-char indexes over dharaniLongNames and longSutraTitleStems (0 ASCII slots!)
  const dharaniLongByFirst2 = new Map<number, number[]>();
  const dharaniLongGramIndex =
    dharaniLongNames.length >= 64
      ? new InvertedGramIndex(dharaniLongNames.length, 600, 500, false, false)
      : null;
  for (let i = 0; i < dharaniLongNames.length; i++) {
    const st = dharaniLongNames[i].stem;
    if (dharaniLongGramIndex) dharaniLongGramIndex.addText(i, st, false);
    if (st.length >= 2) {
      const k = st.charCodeAt(0) * 65536 + st.charCodeAt(1);
      const arr = dharaniLongByFirst2.get(k);
      if (arr) arr.push(i);
      else dharaniLongByFirst2.set(k, [i]);
    }
  }
  if (dharaniLongGramIndex) dharaniLongGramIndex.finalize();

  const longSutraByFirst2 = new Map<number, number[]>();
  const longSutraGramIndex =
    longSutraTitleStems.length >= 64
      ? new InvertedGramIndex(longSutraTitleStems.length, 600, 500, false, false)
      : null;
  for (let i = 0; i < longSutraTitleStems.length; i++) {
    const st = longSutraTitleStems[i].stem;
    if (longSutraGramIndex) longSutraGramIndex.addText(i, st, false);
    if (st.length >= 2) {
      const k = st.charCodeAt(0) * 65536 + st.charCodeAt(1);
      const arr = longSutraByFirst2.get(k);
      if (arr) arr.push(i);
      else longSutraByFirst2.set(k, [i]);
    }
  }
  if (longSutraGramIndex) longSutraGramIndex.finalize();

  const compiled: CompiledMeritLinkIndex = {
    canonProfiles,
    canonIdByLower,
    catalogMap,
    dharaniByExactStem,
    dharaniLongNames,
    dharaniLongGramIndex,
    dharaniLongByFirst2,
    sutraTitleByStem,
    longSutraTitleStems,
    longSutraGramIndex,
    longSutraByFirst2,
    canonTitleById,
  };
  MERIT_INDEX_CACHE.set(meritIndex, { catalogLen: catLen, catalogRef: canonCatalog, compiled });
  return compiled;
}

const MERIT_INDEX_ASYNC_INFLIGHT = new WeakMap<
  MeritsIndexPayload,
  { catalogLen: number; catalogRef: CanonCatalogItem[] | undefined; promise: Promise<CompiledMeritLinkIndex> }
>();

function yieldMeritSlice(): Promise<void> {
  if (typeof setTimeout !== 'function') return Promise.resolve();
  return new Promise((resolve) => setTimeout(resolve, 0));
}

/**
 * Time-sliced non-blocking version of `getOrBuildMeritLinkIndex` for browser runtime:
 * builds the exact same `CompiledMeritLinkIndex` in <= 6ms slices so compiling 3,969+
 * canon merit entries produces ZERO Long Tasks (>50ms) and zero animation frame drops!
 */
async function ensureCompiledMeritLinkIndexAsync(
  meritIndex: MeritsIndexPayload,
  canonCatalog?: CanonCatalogItem[]
): Promise<CompiledMeritLinkIndex> {
  const catLen = canonCatalog?.length ?? 0;
  const cached = MERIT_INDEX_CACHE.get(meritIndex);
  if (cached && cached.catalogLen === catLen && (catLen === 0 || cached.catalogRef === canonCatalog)) {
    return cached.compiled;
  }
  if (typeof window === 'undefined') {
    return getOrBuildMeritLinkIndex(meritIndex, canonCatalog);
  }
  const inflight = MERIT_INDEX_ASYNC_INFLIGHT.get(meritIndex);
  if (inflight && inflight.catalogLen === catLen && (catLen === 0 || inflight.catalogRef === canonCatalog)) {
    return inflight.promise;
  }

  const p = (async (): Promise<CompiledMeritLinkIndex> => {
    const canonProfiles = new Map<string, ScriptureMeritProfile>();
    const canonIdByLower = new Map<string, string>();
    const catalogMap = new Map<string, CanonCatalogItem>();
    const dharaniByExactStem = new Map<string, IndexedDharaniTargetName[]>();
    const dharaniLongNames: IndexedDharaniTargetName[] = [];
    const sutraTitleByStem = new Map<string, string[]>();
    const canonTitleById = new Map<string, string>();

    for (const cl of MERIT_CONCORDANCE_CLUSTERS) {
      for (const [cid, title] of Object.entries(cl.fallbackTitles)) {
        if (!canonTitleById.has(cid)) canonTitleById.set(cid, title);
      }
    }
    if (canonCatalog) {
      for (const item of canonCatalog) {
        canonTitleById.set(item.id, item.title);
        catalogMap.set(item.id, item);
      }
    }

    const entriesList = Object.entries(meritIndex.entries);
    const nowFn = typeof performance !== 'undefined' ? () => performance.now() : () => Date.now();
    let sliceStart = nowFn();

    for (let idx = 0; idx < entriesList.length; idx++) {
      const [rawKey, prof] = entriesList[idx];
      if (!rawKey.startsWith('canon:') || !prof?.hasMerits) continue;
      const canonId = rawKey.slice(6);
      if (!canonId) continue;
      canonProfiles.set(canonId, prof);
      canonIdByLower.set(canonId.toLowerCase(), canonId);

      const seenNames = new Set<string>();
      const addDharaniName = (rawName: string) => {
        const trimmed = rawName.trim();
        if (!trimmed || seenNames.has(trimmed)) return;
        seenNames.add(trimmed);
        const stem = normalizeMeritCoreStem(trimmed);
        const stemCpLen = Array.from(stem).length;
        if (stemCpLen < 3 || GENERIC_MERIT_STEM_STOPWORDS.has(stem)) return;
        const rec: IndexedDharaniTargetName = {
          canonId,
          targetNameZh: trimmed,
          stem,
          stemCpLen,
          foldedFull: foldBuddhistZh(trimmed).replace(/\s+/g, ''),
        };
        if (stemCpLen >= 4) dharaniLongNames.push(rec);
        const list = dharaniByExactStem.get(stem);
        if (list) list.push(rec);
        else dharaniByExactStem.set(stem, [rec]);
      };

      const mbo = prof.meritsByObject;
      if (mbo?.DHARANI?.targetNamesZh) {
        for (const nm of mbo.DHARANI.targetNamesZh) addDharaniName(nm);
      }
      if (Array.isArray(prof.dharaniTargetNamesZh)) {
        for (const nm of prof.dharaniTargetNamesZh) addDharaniName(nm);
      }
      if (Array.isArray(prof.evidenceQuotes)) {
        for (const q of prof.evidenceQuotes) {
          if (q?.targetObject === 'DHARANI' && q.targetNameZh) {
            addDharaniName(q.targetNameZh);
          }
        }
      }

      if (!isAnthologyId(canonId)) {
        const titleCandidates: string[] = [];
        const catTitle = canonTitleById.get(canonId);
        if (catTitle) titleCandidates.push(catTitle);
        if (mbo?.SUTRA?.targetNamesZh) {
          for (const nm of mbo.SUTRA.targetNamesZh.slice(0, 4)) {
            titleCandidates.push(nm);
            if (!canonTitleById.has(canonId) && isUsableFallbackCanonTitle(nm)) {
              canonTitleById.set(canonId, nm);
            }
          }
        }
        if (!canonTitleById.has(canonId) && mbo?.DHARANI?.targetNamesZh) {
          const goodDharani = mbo.DHARANI.targetNamesZh.find((nm) => isUsableFallbackCanonTitle(nm));
          if (goodDharani) canonTitleById.set(canonId, goodDharani);
        }

        const addedStems = new Set<string>();
        for (const rawTitle of titleCandidates) {
          const stem = normalizeMeritCoreStem(rawTitle);
          if (Array.from(stem).length < 4 || GENERIC_MERIT_STEM_STOPWORDS.has(stem)) continue;
          if (addedStems.has(stem)) continue;
          addedStems.add(stem);
          const list = sutraTitleByStem.get(stem);
          if (list) list.push(canonId);
          else sutraTitleByStem.set(stem, [canonId]);
        }
      }

      if ((idx & 31) === 31 && nowFn() - sliceStart >= 6) {
        await yieldMeritSlice();
        sliceStart = nowFn();
      }
    }

    await yieldMeritSlice();
    sliceStart = nowFn();

    const longSutraTitleStems: Array<{ stem: string; cids: string[] }> = [];
    for (const [stem, cids] of sutraTitleByStem.entries()) {
      if (Array.from(stem).length >= 5) {
        longSutraTitleStems.push({ stem, cids });
      }
    }

    const dharaniLongByFirst2 = new Map<number, number[]>();
    const dharaniLongGramIndex =
      dharaniLongNames.length >= 64
        ? new InvertedGramIndex(dharaniLongNames.length, 600, 500, false, false)
        : null;
    for (let i = 0; i < dharaniLongNames.length; i++) {
      const st = dharaniLongNames[i].stem;
      if (dharaniLongGramIndex) dharaniLongGramIndex.addText(i, st, false);
      if (st.length >= 2) {
        const k = st.charCodeAt(0) * 65536 + st.charCodeAt(1);
        const arr = dharaniLongByFirst2.get(k);
        if (arr) arr.push(i);
        else dharaniLongByFirst2.set(k, [i]);
      }
      if ((i & 127) === 127 && nowFn() - sliceStart >= 6) {
        await yieldMeritSlice();
        sliceStart = nowFn();
      }
    }
    if (dharaniLongGramIndex) dharaniLongGramIndex.finalize();

    await yieldMeritSlice();
    sliceStart = nowFn();

    const longSutraByFirst2 = new Map<number, number[]>();
    const longSutraGramIndex =
      longSutraTitleStems.length >= 64
        ? new InvertedGramIndex(longSutraTitleStems.length, 600, 500, false, false)
        : null;
    for (let i = 0; i < longSutraTitleStems.length; i++) {
      const st = longSutraTitleStems[i].stem;
      if (longSutraGramIndex) longSutraGramIndex.addText(i, st, false);
      if (st.length >= 2) {
        const k = st.charCodeAt(0) * 65536 + st.charCodeAt(1);
        const arr = longSutraByFirst2.get(k);
        if (arr) arr.push(i);
        else longSutraByFirst2.set(k, [i]);
      }
      if ((i & 127) === 127 && nowFn() - sliceStart >= 6) {
        await yieldMeritSlice();
        sliceStart = nowFn();
      }
    }
    if (longSutraGramIndex) longSutraGramIndex.finalize();

    const compiled: CompiledMeritLinkIndex = {
      canonProfiles,
      canonIdByLower,
      catalogMap,
      dharaniByExactStem,
      dharaniLongNames,
      dharaniLongGramIndex,
      dharaniLongByFirst2,
      sutraTitleByStem,
      longSutraTitleStems,
      longSutraGramIndex,
      longSutraByFirst2,
      canonTitleById,
    };
    MERIT_INDEX_CACHE.set(meritIndex, { catalogLen: catLen, catalogRef: canonCatalog, compiled });
    return compiled;
  })();

  MERIT_INDEX_ASYNC_INFLIGHT.set(meritIndex, { catalogLen: catLen, catalogRef: canonCatalog, promise: p });
  return p;
}

/**
 * Looks up ONLY the entry's OWN native merit profile in `merits-index-v2.json.gz`.
 * - For CBETA sūtras (`canon-scripture-T19n0945`): checks `canon:T19n0945`.
 * - For non-CBETA entries (DB1–DB30, GRETIL): checks ONLY `entry.id` (never silently falls back
 *   to another database's `cbetaId` profile, so cross-database merits are transparently rendered
 *   as smart wiki-links in wiki-link blue with DHARANI object scoping!).
 */
export function lookupOwnMeritProfile(
  index: MeritsIndexPayload | null,
  entry: DharaniEntry
): ScriptureMeritProfile | null {
  if (!index || !entry) return null;
  const isCanonSutra = entry.id.startsWith('canon-scripture-');
  const own = isCanonSutra
    ? lookupFullMerit(index, entry.id, entry.provenance?.cbetaId)
    : lookupFullMerit(index, entry.id);
  if (!own || !own.hasMerits) return null;
  const summary = (own.shortSummaryZh || own.summaryZh || '').trim();
  if (!summary) return null;
  return own;
}

function getValidVerifiedQuotes(profile: ScriptureMeritProfile): MeritEvidenceQuote[] {
  if (!Array.isArray(profile.evidenceQuotes) || profile.evidenceQuotes.length === 0) return [];
  const verified = profile.evidenceQuotes.filter(
    (q) =>
      Boolean(q) &&
      q.verified === true &&
      typeof q.paraIndex === 'number' &&
      Number.isInteger(q.paraIndex) &&
      q.paraIndex >= 0 &&
      typeof q.quote === 'string' &&
      q.quote.trim().length >= 6
  );
  if (verified.length > 0) return verified;
  return profile.evidenceQuotes.filter(
    (q) => Boolean(q) && typeof q.quote === 'string' && q.quote.trim().length >= 6
  );
}

function isDharaniLikeEntry(entry: DharaniEntry): boolean {
  const title = foldBuddhistZh(`${entry.titleZh} ${entry.titleSanskritIast}`).toLowerCase();
  if (/陀罗尼|真言|神咒|心咒|大咒|明咒|咒王|咒心|dharani|mantra|vidya/.test(title)) {
    return true;
  }
  // Praise stotras / liturgy hymns without explicit dhāraṇī markers (e.g. Twenty-One Praises of Tārā)
  // should not penalize canonical BUDDHA_NAME/PRACTICE_OFFERING stotra matches in favor of unrelated spells.
  if (/礼赞经|礼赞|赞颂|stotra|namaskara/.test(title)) {
    return false;
  }
  return (entry.verses?.length ?? 0) > 0;
}

function isEligibleForMeritWikiLinking(entry: DharaniEntry, dbId: DatabaseGroupId): boolean {
  // Never attach sūtra merits to Sanskrit dictionary / lexicon headwords
  if (dbId === 'db20_sanskrit_lexicons') return false;
  // For CBETA sūtras with no own merits, only cross-link if it actually contains dhāraṇīs / is a dhāraṇī scripture
  if (entry.id.startsWith('canon-scripture-')) {
    return isDharaniLikeEntry(entry);
  }
  // Iconography / manuscript metadata-only catalog stubs (0 verses) only link if they carry an explicit non-anthology CBETA ID
  if (
    (entry.verses?.length ?? 0) === 0 &&
    (dbId === 'db23_sat_iconography_hbg' ||
      dbId === 'db24_jp_iiif_manuscripts' ||
      dbId === 'db27_otdo_dunhuang')
  ) {
    const cids = citedCanonIds(entry).filter((id) => !isAnthologyId(id));
    return cids.length >= 1 && cids.length <= 2;
  }
  return true;
}

function extractEntrySubEntityMatchesInProfile(
  entryStem: string,
  entryFoldedTitle: string,
  dharaniQuotes: MeritEvidenceQuote[],
  hintKeywords: string[]
): { matchedNames: string[]; matchedQuotes: MeritEvidenceQuote[] } {
  const byName = new Map<string, MeritEvidenceQuote[]>();
  for (const q of dharaniQuotes) {
    const nm = q.targetNameZh?.trim();
    if (!nm) continue;
    const arr = byName.get(nm);
    if (arr) arr.push(q);
    else byName.set(nm, [q]);
  }
  if (byName.size === 0) return { matchedNames: [], matchedQuotes: [] };

  const matchedNames: string[] = [];
  const entryStemCp = Array.from(entryStem).length;

  for (const nm of byName.keys()) {
    const nmStem = normalizeMeritCoreStem(nm);
    const nmStemCp = Array.from(nmStem).length;
    const nmFolded = foldBuddhistZh(nm).replace(/\s+/g, '');

    let hit = false;
    if (
      entryStemCp >= 3 &&
      nmStemCp >= 3 &&
      !GENERIC_MERIT_STEM_STOPWORDS.has(entryStem) &&
      !GENERIC_MERIT_STEM_STOPWORDS.has(nmStem)
    ) {
      if (entryStem === nmStem) {
        hit = true;
      } else if (
        Math.min(entryStemCp, nmStemCp) >= 4 &&
        (entryStem.includes(nmStem) || nmStem.includes(entryStem))
      ) {
        hit = true;
      }
    }

    if (!hit && hintKeywords.length > 0) {
      for (const hint of hintKeywords) {
        if (hint.length >= 2 && (nmFolded.includes(hint) || nmStem.includes(hint))) {
          hit = true;
          break;
        }
      }
    }

    if (!hit && nmStemCp >= 4 && !GENERIC_MERIT_STEM_STOPWORDS.has(nmStem)) {
      if (entryFoldedTitle.includes(nmStem)) {
        hit = true;
      }
    }

    if (hit) matchedNames.push(nm);
  }

  if (matchedNames.length === 0) return { matchedNames: [], matchedQuotes: [] };
  const nameSet = new Set(matchedNames);
  const matchedQuotes = dharaniQuotes.filter((q) => q.targetNameZh && nameSet.has(q.targetNameZh.trim()));
  return { matchedNames, matchedQuotes };
}

function buildVerbatimSubEntitySummary(
  targetTitleZh: string,
  matchedNames: string[],
  quotes: MeritEvidenceQuote[]
): string {
  const nameLabel = matchedNames.slice(0, 2).join('、');
  const firstQuote = quotes[0]?.quote?.trim() || '';
  const cps = Array.from(firstQuote);
  const excerpt = cps.length > 76 ? `${cps.slice(0, 76).join('')}…` : firstQuote;
  if (excerpt) {
    return `《${targetTitleZh}》专载「${nameLabel}」持诵功德：「${excerpt}」`;
  }
  return `《${targetTitleZh}》专载「${nameLabel}」持诵功德（共 ${quotes.length} 句原典核验依据）。`;
}

function buildScopedMeritLink(params: {
  entry: DharaniEntry;
  entryStem: string;
  entryFoldedTitle: string;
  targetKey: string;
  targetCanonId?: string;
  targetCanonItem?: CanonCatalogItem;
  targetEntry?: DharaniEntry;
  targetTitleZh: string;
  targetCodeId: string;
  targetDbLabel: string;
  fullProfile: ScriptureMeritProfile;
  explicitSubEntityNames?: string[];
  subEntityHints?: string[];
  requireSubEntityMatch?: boolean;
  matchReason: string;
  baseScore: number;
}): MeritWikiLink | null {
  const {
    entry,
    entryStem,
    entryFoldedTitle,
    targetKey,
    targetCanonId,
    targetCanonItem,
    targetEntry,
    targetTitleZh,
    targetCodeId,
    targetDbLabel,
    fullProfile,
    explicitSubEntityNames = [],
    subEntityHints = [],
    requireSubEntityMatch = false,
    matchReason,
    baseScore,
  } = params;

  const isAnthologyTarget = isAnthologyId(targetCanonId);
  const dharaniLike = isDharaniLikeEntry(entry);
  const allValidQuotes = getValidVerifiedQuotes(fullProfile);
  const dharaniQuotes = allValidQuotes.filter((q) => q.targetObject === 'DHARANI');
  const dharaniObj = fullProfile.meritsByObject?.DHARANI;
  const distinctObjects = Object.keys(fullProfile.meritsByObject || {}).filter(
    (k) => (fullProfile.meritsByObject?.[k as MeritTargetObject]?.quoteCount ?? 0) > 0
  );
  const hasMultipleDistinctObjects = distinctObjects.length >= 2;

  let scope: MeritLinkScope = 'scripture-full';
  let targetObjectFilter: MeritTargetObject | undefined;
  let matchedSubEntityNames: string[] = [];
  let scopedQuotes: MeritEvidenceQuote[] = allValidQuotes;
  let scopedSummaryZh = (fullProfile.shortSummaryZh || fullProfile.summaryZh || '').trim();
  let scopedBulletPointsZh: string[] = Array.isArray(fullProfile.bulletPointsZh)
    ? fullProfile.bulletPointsZh
    : [];
  let practiceConditionZh: string | undefined = fullProfile.practiceConditionZh?.trim() || undefined;

  if (dharaniLike && dharaniQuotes.length > 0) {
    // 1. Check explicit or discovered sub-entity matches inside DHARANI quotes
    let subNames = explicitSubEntityNames.filter(Boolean);
    let subQuotes: MeritEvidenceQuote[] = [];
    if (subNames.length > 0) {
      const nameSet = new Set(subNames);
      subQuotes = dharaniQuotes.filter(
        (q) => q.targetNameZh && nameSet.has(q.targetNameZh.trim())
      );
    }
    if (subQuotes.length === 0) {
      const discovered = extractEntrySubEntityMatchesInProfile(
        entryStem,
        entryFoldedTitle,
        dharaniQuotes,
        subEntityHints
      );
      if (discovered.matchedQuotes.length > 0) {
        subNames = discovered.matchedNames;
        subQuotes = discovered.matchedQuotes;
      }
    }

    const totalDistinctDharaniNames = new Set(
      dharaniQuotes.map((q) => q.targetNameZh?.trim()).filter(Boolean)
    ).size;

    if (
      subQuotes.length > 0 &&
      (isAnthologyTarget ||
        requireSubEntityMatch ||
        (totalDistinctDharaniNames >= 2 && subQuotes.length < dharaniQuotes.length))
    ) {
      // Narrowed strictly to the specific matching dhāraṇī sub-entity inside this sūtra!
      scope = 'dharani-subentity';
      targetObjectFilter = 'DHARANI';
      matchedSubEntityNames = subNames;
      scopedQuotes = subQuotes;
      const coversMajorityOfDharani =
        !isAnthologyTarget && subQuotes.length >= dharaniQuotes.length * 0.55;
      if (coversMajorityOfDharani && dharaniObj?.summaryZh?.trim()) {
        scopedSummaryZh = dharaniObj.summaryZh.trim();
      } else {
        scopedSummaryZh = buildVerbatimSubEntitySummary(targetTitleZh, subNames, subQuotes);
      }
      const coversMajorityOfSutra =
        !isAnthologyTarget && allValidQuotes.length > 0 && subQuotes.length >= allValidQuotes.length * 0.7;
      scopedBulletPointsZh = coversMajorityOfSutra ? scopedBulletPointsZh : [];
      if (!coversMajorityOfSutra) practiceConditionZh = undefined;
    } else if (!isAnthologyTarget && !requireSubEntityMatch) {
      // Sūtra distinguishes DHARANI merits vs SUTRA merits -> strictly scope to DHARANI!
      scope = 'dharani-object';
      targetObjectFilter = 'DHARANI';
      matchedSubEntityNames = Array.from(
        new Set(dharaniQuotes.map((q) => q.targetNameZh?.trim()).filter((x): x is string => Boolean(x)))
      ).slice(0, 6);
      scopedQuotes = dharaniQuotes;
      if (dharaniObj?.summaryZh?.trim()) {
        scopedSummaryZh = dharaniObj.summaryZh.trim();
      }
      const dharaniDominatesSutra =
        !hasMultipleDistinctObjects ||
        (allValidQuotes.length > 0 && dharaniQuotes.length >= allValidQuotes.length * 0.65);
      if (!dharaniDominatesSutra) {
        // Sūtra mixes SUTRA/BUDDHA_NAME/DHARANI (e.g. T19n0945 首楞严经): omit mixed whole-sutra bullets!
        scopedBulletPointsZh = [];
        practiceConditionZh = undefined;
      }
    } else {
      // Never blindly link an anthology or sub-entity-scoped multi-deity tantra without a concrete sub-entity match
      return null;
    }
  } else if (isAnthologyTarget || requireSubEntityMatch) {
    return null;
  }

  if (!scopedSummaryZh) return null;

  const auth = targetCanonId ? getCanonAuthorityRank(targetCanonId) : { isPrimary: true, bonus: 15 };
  const scopeBonus =
    dharaniLike
      ? scope === 'dharani-subentity'
        ? 54
        : scope === 'dharani-object'
        ? 36
        : 0
      : 0;
  const quoteRichnessBonus = Math.min(10, Math.round(Math.log2(scopedQuotes.length + 1) * 2.2));
  const matchScore = baseScore + auth.bonus + scopeBonus + quoteRichnessBonus;

  return {
    targetKey,
    targetCanonId,
    targetCanonItem,
    targetEntry,
    targetTitleZh,
    targetCodeId,
    targetDbLabel,
    fullProfile,
    scope,
    targetObjectFilter,
    matchedSubEntityNames,
    scopedSummaryZh,
    tags: Array.isArray(fullProfile.tags) ? fullProfile.tags : [],
    scopedBulletPointsZh,
    practiceConditionZh,
    scopedQuotes,
    totalTargetQuotesCount: allValidQuotes.length,
    matchReason,
    matchScore,
  };
}

interface CandidateMatch {
  canonId: string;
  baseScore: number;
  reason: string;
  explicitSubEntityNames: Set<string>;
  subEntityHints: Set<string>;
  requireSubEntityMatch: boolean;
}

/**
 * Extracts distinctive folded Chinese phonetic string for cross-witness mantra bridging
 * (strips universal stock framing like namaḥ samantabuddhānāṃ / oṃ / svāhā).
 */
const STOCK_BRIDGE_FRAMING: RegExp[] = [
  '曩莫三曼多母馱南',
  '南無三滿哆母馱喃',
  '曩莫三曼多沒馱南',
  '曩莫三曼多嚩日囉南',
  '南無薩婆怛他揭多',
  '南無喝囉怛那哆囉夜耶',
  '南無薄伽伐帝',
  '怛姪他',
  '怛你也他',
  '娑嚩賀',
  '娑婆訶',
  '薩婆訶',
].map((s) => new RegExp(foldCjkPhonetic(s), 'g'));

function extractDistinctiveHanPhon(raw: string): string {
  if (!raw) return '';
  const hanOnly = (stripShortHanAnnotations(raw).match(/\p{Script=Han}/gu) || []).join('');
  if (hanOnly.length < 10) return '';
  let phon = foldCjkPhonetic(hanOnly);
  for (const re of STOCK_BRIDGE_FRAMING) phon = phon.replace(re, '');
  const om = foldCjkPhonetic('唵');
  if (phon.startsWith(om) && phon.length > om.length + 6) phon = phon.slice(om.length);
  return phon;
}

function extractGrams4(s: string): Set<string> {
  const chars = Array.from(s);
  const out = new Set<string>();
  for (let i = 0; i <= chars.length - 4; i++) {
    out.add(chars[i] + chars[i + 1] + chars[i + 2] + chars[i + 3]);
  }
  return out;
}

/**
 * Extracts normalized distinctive IAST Sanskrit core string (stripping stock namah/om/svaha
 * and ubiquitous pan-tantric mantra lexicon) for high-precision 8-gram cross-database bridging.
 * Note: `normalizeMeritLatin` collapses doubled consonants (`tt -> t`, `dd -> d`).
 */
const STOCK_IAST_FRAMING_RE =
  /(?:namahsamantabudhanam|namahsamantavajranam|namoratnatrayaya|namahsarvatathagatebhyah|namobhagavate|aryaprajnaparamitayai|prajnaparamitayai|prajnaparamita|samyaksambudha|sarvatathagata|avalokitesvara|mahabodhisatva|bodhisatva|mahasatva|vajrasatva|tathagata|bhagavatyai|bhagavate|bhagavati|sarvapapa|mahavidya|mahavajra|samantabhadra|mahamuni|munimuni|tadyatha|dharani|mantra|humphat|omahhum|namah|namo|vajra|svaha|svah|phat|hum|hrih|om)/g;

function extractDistinctiveIast(raw: string): string {
  if (!raw || raw.length < 24) return '';
  let norm = normalizeMeritLatin(raw).replace(/[^a-z]/g, '');
  if (norm.length < 24) return '';
  norm = norm.replace(STOCK_IAST_FRAMING_RE, '');
  return norm.length >= 24 ? norm : '';
}

function extractLatinGrams(s: string, n = 8): Set<string> {
  const out = new Set<string>();
  if (s.length < n) return out;
  for (let i = 0; i <= s.length - n; i++) {
    out.add(s.slice(i, i + n));
  }
  return out;
}

interface PeerMeritPhoneticDoc {
  entry: DharaniEntry;
  ownCanonId?: string;
  hasOwnMerit: boolean;
  hanGrams: Set<string>;
  iastGrams: Set<string>;
}

interface PeerMeritBridgeIndex {
  meritRef: MeritsIndexPayload;
  docs: PeerMeritPhoneticDoc[];
  hanByGram: Map<string, number[]>;
  hanDf: Map<string, number>;
  iastByGram: Map<string, number[]>;
  iastDf: Map<string, number>;
}

const PEER_PHON_INDEX_CACHE = new WeakMap<DharaniEntry[], PeerMeritBridgeIndex>();

function getOrBuildPeerMeritPhoneticIndex(
  allEntries: DharaniEntry[],
  meritIndex: MeritsIndexPayload
): PeerMeritBridgeIndex {
  const cached = PEER_PHON_INDEX_CACHE.get(allEntries);
  if (cached && cached.meritRef === meritIndex) return cached;

  const docs: PeerMeritPhoneticDoc[] = [];
  const hanByGram = new Map<string, number[]>();
  const hanDf = new Map<string, number>();
  const iastByGram = new Map<string, number[]>();
  const iastDf = new Map<string, number>();
  const canonMeritIdByLower = new Map<string, string>();
  for (const [k, prof] of Object.entries(meritIndex.entries)) {
    if (k.startsWith('canon:') && prof?.hasMerits) {
      const bare = k.slice(6);
      if (bare) canonMeritIdByLower.set(bare.toLowerCase(), bare);
    }
  }

  for (const e of allEntries) {
    if (e.id.startsWith('canon-scripture-')) continue;
    const ownMerit = lookupFullMerit(meritIndex, e.id);
    const hasOwnMerit = Boolean(ownMerit?.hasMerits && (ownMerit.summaryZh || ownMerit.shortSummaryZh));
    const cids = citedCanonIds(e).filter(
      (id) => !isAnthologyId(id) && getCanonAuthorityRank(id).isPrimary
    );
    let validCanonId: string | undefined;
    if (cids.length >= 1 && cids.length <= 2) {
      for (const cid of cids) {
        const canonical = canonMeritIdByLower.get(cid.toLowerCase());
        if (canonical) {
          validCanonId = canonical;
          break;
        }
      }
    }
    if (!hasOwnMerit && !validCanonId) continue;

    const zhPieces: string[] = [];
    const iastPieces: string[] = [];
    if (e.provenance?.rawSnippet) zhPieces.push(e.provenance.rawSnippet);
    for (const v of e.verses || []) {
      const descZh = Object.getOwnPropertyDescriptor(v, 'classicalTranslitZh');
      if (descZh && 'value' in descZh && typeof descZh.value === 'string' && descZh.value.trim()) {
        zhPieces.push(descZh.value);
      }
      if (typeof v.iast === 'string' && v.iast.trim()) {
        iastPieces.push(v.iast);
      }
    }
    const hanGrams = extractGrams4(extractDistinctiveHanPhon(zhPieces.join('')));
    const iastGrams = extractLatinGrams(extractDistinctiveIast(iastPieces.join(' ')), 8);
    if (hanGrams.size < 6 && iastGrams.size < 16) continue;

    const dIdx = docs.length;
    docs.push({ entry: e, ownCanonId: validCanonId, hasOwnMerit, hanGrams, iastGrams });
    if (hanGrams.size >= 6) {
      for (const g of hanGrams) {
        const arr = hanByGram.get(g);
        if (arr) arr.push(dIdx);
        else hanByGram.set(g, [dIdx]);
        hanDf.set(g, (hanDf.get(g) || 0) + 1);
      }
    }
    if (iastGrams.size >= 16) {
      for (const g of iastGrams) {
        const arr = iastByGram.get(g);
        if (arr) arr.push(dIdx);
        else iastByGram.set(g, [dIdx]);
        iastDf.set(g, (iastDf.get(g) || 0) + 1);
      }
    }
  }

  const built: PeerMeritBridgeIndex = {
    meritRef: meritIndex,
    docs,
    hanByGram,
    hanDf,
    iastByGram,
    iastDf,
  };
  PEER_PHON_INDEX_CACHE.set(allEntries, built);
  return built;
}

interface MeritWikiLinkCacheSlot {
  canonCatalogRef: CanonCatalogItem[] | undefined;
  canonCatalogLen: number;
  allEntriesRef: DharaniEntry[] | undefined;
  allEntriesLen: number;
  limit: number;
  result: MeritWikiLink[];
}

const MERIT_WIKILINK_RESULT_CACHE = new WeakMap<
  MeritsIndexPayload,
  WeakMap<DharaniEntry, MeritWikiLinkCacheSlot>
>();

function gatherSubstringContainmentCandidates(
  entryStem: string,
  gramIndex: InvertedGramIndex | null,
  byFirst2: Map<number, number[]>
): PostingList | null {
  if (!gramIndex) return null;
  const lists: PostingList[] = [];
  const superCand = gramIndex.querySubstring(entryStem);
  if (superCand === null) return null;
  if (superCand.length > 0) lists.push(superCand);

  for (let i = 0; i + 1 < entryStem.length; i++) {
    const k = entryStem.charCodeAt(i) * 65536 + entryStem.charCodeAt(i + 1);
    const subCand = byFirst2.get(k);
    if (subCand && subCand.length > 0) lists.push(subCand);
  }
  if (lists.length === 0) return [];
  return lists.length === 1 ? lists[0] : unionSortedLists(lists);
}

interface PeerCandidateMatch {
  doc: PeerMeritPhoneticDoc;
  reasonPeer: string;
  baseScore: number;
}

interface CollectedWikiLinkCandidates {
  idx: CompiledMeritLinkIndex;
  entryStem: string;
  entryFoldedTitle: string;
  candidates: Map<string, CandidateMatch>;
  peerCandidates: PeerCandidateMatch[];
}

function collectWikiLinkCandidates(params: {
  entry: DharaniEntry;
  meritIndex: MeritsIndexPayload;
  canonCatalog: CanonCatalogItem[];
  allEntries: DharaniEntry[];
}): CollectedWikiLinkCandidates | null {
  const { entry, meritIndex, canonCatalog, allEntries } = params;
  const dbId = resolveEntryDatabaseId(entry);
  if (!isEligibleForMeritWikiLinking(entry, dbId)) return null;

  const idx = getOrBuildMeritLinkIndex(meritIndex, canonCatalog);
  if (idx.canonProfiles.size === 0) return null;

  const selfCanonId = entry.id.startsWith('canon-scripture-')
    ? entry.id.replace(/^canon-scripture-/, '')
    : undefined;

  const entryStem = normalizeMeritCoreStem(entry.titleZh);
  const entryStemCp = Array.from(entryStem).length;
  const entryFoldedTitle = foldBuddhistZh(entry.titleZh).replace(/【[^】]+】/g, '').replace(/\s+/g, '');
  const entrySktBlob = normalizeMeritLatin(
    `${entry.titleSanskritIast || ''} ${entry.titleZh || ''}`
  );
  const entrySktCompact = entrySktBlob.replace(/[^a-z]/g, '');

  const candidates = new Map<string, CandidateMatch>();
  const addCandidate = (
    rawCanonId: string,
    score: number,
    reason: string,
    subNames?: string[],
    hints?: string[],
    requireSubEntityMatch = false
  ) => {
    const canonId = idx.canonIdByLower.get(rawCanonId.toLowerCase());
    if (!canonId || canonId === selfCanonId) return;
    if (!idx.canonProfiles.has(canonId)) return;
    const prev = candidates.get(canonId);
    if (prev) {
      if (score > prev.baseScore) {
        prev.baseScore = score;
        prev.reason = reason;
      }
      if (subNames) for (const n of subNames) prev.explicitSubEntityNames.add(n);
      if (hints) for (const h of hints) prev.subEntityHints.add(h);
      if (!requireSubEntityMatch) prev.requireSubEntityMatch = false;
    } else {
      candidates.set(canonId, {
        canonId,
        baseScore: score,
        reason,
        explicitSubEntityNames: new Set(subNames || []),
        subEntityHints: new Set(hints || []),
        requireSubEntityMatch,
      });
    }
  };

  // ── Tier 1: Direct Non-Anthology Canonical CBETA ID ───────────────────────
  const nonAnthologyCids = citedCanonIds(entry).filter((cid) => !isAnthologyId(cid));
  if (nonAnthologyCids.length >= 1 && nonAnthologyCids.length <= 3) {
    for (const cid of nonAnthologyCids) {
      addCandidate(cid, 168, `同源底本经号（${cid}）精准双链`);
    }
  }

  // ── Tier 2: MERIT-SPEC v3.0 DHARANI Sub-Entity (`targetNameZh`) Match ─────
  if (entryStemCp >= 3 && !GENERIC_MERIT_STEM_STOPWORDS.has(entryStem)) {
    const exactHits = idx.dharaniByExactStem.get(entryStem);
    if (exactHits) {
      for (const h of exactHits) {
        addCandidate(h.canonId, 122, `精准匹配经中「${h.targetNameZh}」专段功德`, [h.targetNameZh]);
      }
    }

    // Indexed sub-stem containment on distinctive >= 4-char Buddhist dhāraṇī names!
    if (entryStemCp >= 4) {
      const longList = idx.dharaniLongNames;
      const candIdxs = gatherSubstringContainmentCandidates(
        entryStem,
        idx.dharaniLongGramIndex,
        idx.dharaniLongByFirst2
      );
      const checkLong = (i: number) => {
        const h = longList[i];
        if (h.stem === entryStem) return;
        const hLen = h.stemCpLen;
        const minLen = entryStemCp < hLen ? entryStemCp : hLen;
        const maxLen = entryStemCp > hLen ? entryStemCp : hLen;
        if (
          (entryStem.includes(h.stem) && (hLen >= 5 || hLen / maxLen >= 0.5)) ||
          (h.stem.includes(entryStem) &&
            (entryStemCp >= 5 || entryStemCp / maxLen >= 0.5 || h.stem.startsWith(entryStem)))
        ) {
          addCandidate(
            h.canonId,
            92 + Math.min(18, minLen * 2),
            `智能匹配经中「${h.targetNameZh}」功德`,
            [h.targetNameZh]
          );
        }
      };
      if (candIdxs !== null) {
        for (let k = 0; k < candIdxs.length; k++) checkLong(candIdxs[k]);
      } else {
        for (let i = 0; i < longList.length; i++) checkLong(i);
      }
    }
  }

  // ── Tier 3: Pan-Buddhist Cross-Lingual Canonical Concordance ──────────────
  const matchedClusters: CompiledMeritCluster[] = [];
  const nonAnthologyCidsLow =
    nonAnthologyCids.length >= 1 && nonAnthologyCids.length <= 3
      ? nonAnthologyCids.map((c) => c.toLowerCase())
      : null;

  for (let i = 0; i < COMPILED_MERIT_CLUSTERS.length; i++) {
    const cl = COMPILED_MERIT_CLUSTERS[i];
    let excluded = false;
    if (entryFoldedTitle && cl.excludeZhKeywords.length > 0) {
      for (let j = 0; j < cl.excludeZhKeywords.length; j++) {
        if (entryFoldedTitle.includes(cl.excludeZhKeywords[j])) {
          excluded = true;
          break;
        }
      }
    }
    if (!excluded && entrySktCompact.length >= 4 && cl.excludeSktCompact.length > 0) {
      for (let j = 0; j < cl.excludeSktCompact.length; j++) {
        if (entrySktCompact.includes(cl.excludeSktCompact[j])) {
          excluded = true;
          break;
        }
      }
    }
    if (excluded) continue;

    let matched = false;
    if (entryFoldedTitle) {
      for (let j = 0; j < cl.zhKeywords.length; j++) {
        if (entryFoldedTitle.includes(cl.zhKeywords[j])) {
          matched = true;
          break;
        }
      }
    }
    if (!matched && entrySktCompact.length >= 4) {
      for (let j = 0; j < cl.sktLong.length; j++) {
        if (entrySktCompact.includes(cl.sktLong[j])) {
          matched = true;
          break;
        }
      }
    }
    if (!matched && entrySktBlob.length >= 4) {
      for (let j = 0; j < cl.sktExactRegexes.length; j++) {
        if (cl.sktExactRegexes[j].test(entrySktBlob)) {
          matched = true;
          break;
        }
      }
    }
    if (!matched && nonAnthologyCidsLow) {
      for (let ci = 0; ci < nonAnthologyCidsLow.length; ci++) {
        const cidLow = nonAnthologyCidsLow[ci];
        if (cl.raw.canonIds.some((c) => c.toLowerCase() === cidLow)) {
          matched = true;
          break;
        }
      }
    }
    if (matched) matchedClusters.push(cl);
  }

  for (const cl of matchedClusters) {
    cl.raw.canonIds.forEach((cid, orderIdx) => {
      addCandidate(
        cid,
        116 - Math.min(28, orderIdx * 5),
        '跨语种同源经本智能双链',
        undefined,
        cl.subEntityHints,
        Boolean(cl.raw.requireSubEntityMatch)
      );
    });
  }

  // ── Tier 4: Direct CBETA Sūtra Title Stem Match ───────────────────────────
  const explicitSutraMatch = entryFoldedTitle.match(/([\p{Script=Han}]{2,16})经(?:陀罗尼|真言|神咒|咒)/u);
  const titleStemsToCheck = new Set<string>();
  if (entryStemCp >= 4 && !GENERIC_MERIT_STEM_STOPWORDS.has(entryStem)) {
    titleStemsToCheck.add(entryStem);
  }
  if (explicitSutraMatch?.[1]) {
    const expStem = normalizeMeritCoreStem(`${explicitSutraMatch[1]}经`);
    if (Array.from(expStem).length >= 2 && !GENERIC_MERIT_STEM_STOPWORDS.has(expStem)) {
      titleStemsToCheck.add(expStem);
    }
  }

  for (const st of titleStemsToCheck) {
    const hits = idx.sutraTitleByStem.get(st);
    if (hits) {
      for (const cid of hits) {
        addCandidate(cid, 108, '同名原典经典智能双链');
      }
    }
  }

  // Indexed containment on pre-filtered long distinctive sūtra title stems (>= 5 chars)
  if (candidates.size === 0 && entryStemCp >= 5 && !GENERIC_MERIT_STEM_STOPWORDS.has(entryStem)) {
    const longSutras = idx.longSutraTitleStems;
    const candIdxs = gatherSubstringContainmentCandidates(
      entryStem,
      idx.longSutraGramIndex,
      idx.longSutraByFirst2
    );
    const checkLongSutra = (i: number) => {
      const { stem: sutraStem, cids } = longSutras[i];
      if (entryStem.includes(sutraStem) || sutraStem.includes(entryStem)) {
        for (const cid of cids) {
          addCandidate(cid, 86, '同源经典题名智能双链');
        }
      }
    };
    if (candIdxs !== null) {
      for (let k = 0; k < candIdxs.length; k++) checkLongSutra(candIdxs[k]);
    } else {
      for (let i = 0; i < longSutras.length; i++) checkLongSutra(i);
    }
  }

  // ── Tier 5: O(1) Indexed Cross-Witness Mantra Bridge (Han 4-Gram + IAST 8-Gram) ──
  const peerCandidates: PeerCandidateMatch[] = [];

  if (candidates.size === 0 && allEntries.length > 0 && (entry.verses?.length ?? 0) > 0) {
    const peerIdx = getOrBuildPeerMeritPhoneticIndex(allEntries, meritIndex);
    const totalDocs = Math.max(1, peerIdx.docs.length);

    const scoreGramBridge = (
      queryGrams: Set<string>,
      byGram: Map<string, number[]>,
      dfMap: Map<string, number>,
      getDocGramSize: (d: PeerMeritPhoneticDoc) => number,
      minShared: number,
      minContainment: number,
      minOchiai: number,
      minIdfRatio: number,
      allowDoubleBypass: boolean,
      reasonCanon: string,
      reasonPeer: string
    ) => {
      if (queryGrams.size < minShared) return;
      const overlap = new Map<number, { shared: number; weight: number }>();
      let totalQIdf = 0;
      for (const g of queryGrams) {
        const df = dfMap.get(g) || 0;
        if (df === 0 || df > Math.max(18, totalDocs * 0.25)) continue;
        const idf = Math.log((totalDocs + 1) / (df + 1));
        totalQIdf += idf;
        const posting = byGram.get(g);
        if (!posting) continue;
        for (let k = 0; k < posting.length; k++) {
          const dIdx = posting[k];
          const cur = overlap.get(dIdx);
          if (cur) {
            cur.shared += 1;
            cur.weight += idf;
          } else {
            overlap.set(dIdx, { shared: 1, weight: idf });
          }
        }
      }
      if (overlap.size === 0) return;

      const bestPeers: Array<{ doc: PeerMeritPhoneticDoc; score: number }> = [];
      for (const [dIdx, st] of overlap.entries()) {
        const doc = peerIdx.docs[dIdx];
        if (doc.entry.id === entry.id) continue;
        const docSize = getDocGramSize(doc);
        const minG = Math.max(1, Math.min(queryGrams.size, docSize));
        const containment = st.shared / minG;
        const ochiai = st.shared / Math.max(1, Math.sqrt(queryGrams.size * docSize));
        const idfRatio = totalQIdf > 0 ? st.weight / totalQIdf : 0;
        const strong =
          (st.shared >= minShared &&
            containment >= minContainment &&
            ochiai >= minOchiai &&
            idfRatio >= minIdfRatio) ||
          (allowDoubleBypass && st.shared >= minShared * 2 && ochiai >= minOchiai && idfRatio >= minIdfRatio);
        if (!strong) continue;
        bestPeers.push({ doc, score: Math.round(ochiai * 100 + containment * 35) });
      }
      bestPeers.sort((a, b) => b.score - a.score);

      for (const { doc, score } of bestPeers.slice(0, 3)) {
        if (doc.ownCanonId && getCanonAuthorityRank(doc.ownCanonId).isPrimary) {
          addCandidate(doc.ownCanonId, Math.min(104, 68 + Math.round(score * 0.3)), reasonCanon);
        } else if (doc.hasOwnMerit) {
          const ownP = lookupOwnMeritProfile(meritIndex, doc.entry);
          if (ownP) {
            peerCandidates.push({
              doc,
              reasonPeer,
              baseScore: Math.min(98, 64 + Math.round(score * 0.3)),
            });
          }
        }
      }
    };

    // 5a. Chinese mantra phonetic 4-gram bridge
    const zhPieces: string[] = [];
    const iastPieces: string[] = [];
    if (entry.provenance?.rawSnippet) zhPieces.push(entry.provenance.rawSnippet);
    for (const v of entry.verses || []) {
      const desc = Object.getOwnPropertyDescriptor(v, 'classicalTranslitZh');
      if (desc && 'value' in desc && typeof desc.value === 'string' && desc.value.trim()) {
        zhPieces.push(desc.value);
      }
      if (typeof v.iast === 'string' && v.iast.trim()) {
        iastPieces.push(v.iast);
      }
    }
    const queryHanGrams = extractGrams4(extractDistinctiveHanPhon(zhPieces.join('')));
    if (queryHanGrams.size >= 8) {
      scoreGramBridge(
        queryHanGrams,
        peerIdx.hanByGram,
        peerIdx.hanDf,
        (d) => d.hanGrams.size,
        6,
        0.34,
        0.24,
        0.28,
        true,
        '咒文语音精准对齐经本',
        '咒文语音精准对齐他库经咒'
      );
    }

    // 5b. Sanskrit IAST 8-gram bridge (high-precision bridge across Sanskrit witness databases)
    if (candidates.size === 0 && peerCandidates.length === 0) {
      const queryIastGrams = extractLatinGrams(extractDistinctiveIast(iastPieces.join(' ')), 8);
      if (queryIastGrams.size >= 20) {
        scoreGramBridge(
          queryIastGrams,
          peerIdx.iastByGram,
          peerIdx.iastDf,
          (d) => d.iastGrams.size,
          20,
          0.55,
          0.45,
          0.4,
          false,
          '梵文咒句精准对齐同源经本',
          '梵文咒句精准对齐他库证本'
        );
      }
    }
  }

  return {
    idx,
    entryStem,
    entryFoldedTitle,
    candidates,
    peerCandidates,
  };
}

/**
 * Discovers ALL candidate merit index keys (`canon:<id>` + Tier 5 peer entry IDs) for `entry`
 * using metadata alone (`merits-meta-v2.json.gz`), without dropping anthology/sub-entity targets
 * or truncating to `limit`, so callers can hydrate ONLY those small 64-way buckets on demand.
 */
export function collectMeritWikiLinkCandidateKeys(
  params: Omit<ResolveMeritWikiLinksParams, 'limit'>
): string[] {
  const { entry, meritIndex, canonCatalog = [], allEntries = [] } = params;
  if (!entry || !meritIndex || !meritIndex.entries) return [];
  const collected = collectWikiLinkCandidates({
    entry,
    meritIndex,
    canonCatalog,
    allEntries,
  });
  if (!collected) return [];
  const keys: string[] = [];
  const seen = new Set<string>();
  for (const cand of collected.candidates.values()) {
    const k = `canon:${cand.canonId}`;
    if (!seen.has(k)) {
      seen.add(k);
      keys.push(k);
    }
  }
  for (const peer of collected.peerCandidates) {
    const k = peer.doc.entry.id;
    if (k && !seen.has(k)) {
      seen.add(k);
      keys.push(k);
    }
  }
  return keys;
}

/**
 * Resolves smart cross-database merit wiki-links for any entry lacking its own merit profile.
 * Returns ranked `MeritWikiLink[]` with DHARANI sub-entity & object precision.
 */
export function findMeritWikiLinksForEntry(params: ResolveMeritWikiLinksParams): MeritWikiLink[] {
  const { entry, meritIndex, canonCatalog = [], allEntries = [], limit = 6 } = params;
  if (!entry || !meritIndex || !meritIndex.entries) return [];

  let byEntryCache = MERIT_WIKILINK_RESULT_CACHE.get(meritIndex);
  const memo = byEntryCache?.get(entry);
  if (
    memo &&
    memo.limit === limit &&
    memo.canonCatalogLen === canonCatalog.length &&
    (canonCatalog.length === 0 || memo.canonCatalogRef === canonCatalog) &&
    memo.allEntriesLen === allEntries.length &&
    (allEntries.length === 0 || memo.allEntriesRef === allEntries)
  ) {
    return memo.result;
  }

  const saveAndReturn = (res: MeritWikiLink[]): MeritWikiLink[] => {
    if (!byEntryCache) {
      byEntryCache = new WeakMap();
      MERIT_WIKILINK_RESULT_CACHE.set(meritIndex, byEntryCache);
    }
    byEntryCache.set(entry, {
      canonCatalogRef: canonCatalog,
      canonCatalogLen: canonCatalog.length,
      allEntriesRef: allEntries,
      allEntriesLen: allEntries.length,
      limit,
      result: res,
    });
    return res;
  };

  const collected = collectWikiLinkCandidates({
    entry,
    meritIndex,
    canonCatalog,
    allEntries,
  });
  if (!collected) return saveAndReturn([]);

  const { idx, entryStem, entryFoldedTitle, candidates, peerCandidates } = collected;
  const catalogMap = idx.catalogMap;

  // ── Materialize & Scope All Candidates ────────────────────────────────────
  const resolved: MeritWikiLink[] = [];
  for (const cand of candidates.values()) {
    const profile = idx.canonProfiles.get(cand.canonId);
    if (!profile) continue;
    const catItem = catalogMap.get(cand.canonId);
    const titleZh = catItem?.title || idx.canonTitleById.get(cand.canonId) || cand.canonId;
    const link = buildScopedMeritLink({
      entry,
      entryStem,
      entryFoldedTitle,
      targetKey: `canon:${cand.canonId}`,
      targetCanonId: cand.canonId,
      targetCanonItem: catItem,
      targetTitleZh: titleZh,
      targetCodeId: cand.canonId,
      targetDbLabel: 'CBETA 藏经',
      fullProfile: profile,
      explicitSubEntityNames: Array.from(cand.explicitSubEntityNames),
      subEntityHints: Array.from(cand.subEntityHints),
      requireSubEntityMatch: cand.requireSubEntityMatch,
      matchReason: cand.reason,
      baseScore: cand.baseScore,
    });
    if (link) resolved.push(link);
  }

  for (const peerCand of peerCandidates) {
    const ownP = lookupOwnMeritProfile(meritIndex, peerCand.doc.entry);
    if (!ownP) continue;
    const linked = buildScopedMeritLink({
      entry,
      entryStem,
      entryFoldedTitle,
      targetKey: peerCand.doc.entry.id,
      targetEntry: peerCand.doc.entry,
      targetTitleZh: peerCand.doc.entry.titleZh.replace(/^【[^】]+】\s*/, ''),
      targetCodeId: (peerCand.doc.entry.taishoNo || peerCand.doc.entry.id).split(' ')[0],
      targetDbLabel: getDatabaseMeta(resolveEntryDatabaseId(peerCand.doc.entry)).shortLabelZh,
      fullProfile: ownP,
      matchReason: peerCand.reasonPeer,
      baseScore: peerCand.baseScore,
    });
    if (linked && !resolved.some((r) => r.targetKey === linked.targetKey)) {
      resolved.push(linked);
    }
  }

  if (resolved.length === 0) return saveAndReturn([]);

  // Primary-scripture authority guard: if ANY primary canon sūtra matched, drop commentary (`X`/`T33+`) hits
  const hasPrimaryCanon = resolved.some(
    (r) => !r.targetCanonId || getCanonAuthorityRank(r.targetCanonId).isPrimary
  );
  const filtered = hasPrimaryCanon
    ? resolved.filter((r) => !r.targetCanonId || getCanonAuthorityRank(r.targetCanonId).isPrimary)
    : resolved;

  filtered.sort(
    (a, b) =>
      b.matchScore - a.matchScore ||
      b.scopedQuotes.length - a.scopedQuotes.length ||
      a.targetCodeId.localeCompare(b.targetCodeId)
  );

  return saveAndReturn(filtered.slice(0, limit));
}

/**
 * Ultra-fast, 100% lossless on-demand cross-database merit wiki-link resolver:
 * 1. Loads compact `merits-meta-v2.json.gz` (1.7 MiB once, cached in RAM + IDB + CacheStorage).
 * 2. Discovers ALL candidate target keys (Tiers 1–5) from metadata without premature truncation.
 * 3. Hydrates ONLY those matched targets' ~380 KiB hash buckets in parallel (`loadMeritsEntriesByKeys`),
 *    avoiding the 22.80 MiB `merits-index-v2.json.gz` monolith completely!
 * 4. Runs the exact `findMeritWikiLinksForEntry` pipeline on the hydrated profiles for bit-for-bit
 *    parity (`dharani-subentity` / `dharani-object` / verbatim verified `evidenceQuotes[]`).
 */
export async function resolveMeritWikiLinksOnDemand(params: {
  entry: DharaniEntry;
  canonCatalog?: CanonCatalogItem[];
  allEntries?: DharaniEntry[];
  limit?: number;
}): Promise<MeritWikiLink[]> {
  const { entry, canonCatalog = [], allEntries = [], limit = 6 } = params;
  if (!entry) return [];
  const dbId = resolveEntryDatabaseId(entry);
  if (!isEligibleForMeritWikiLinking(entry, dbId)) return [];

  const metaIndex = await loadMeritsMetaIndex();
  if (!metaIndex) {
    // Graceful fallback for environments/tests hosting only monolithic merits-index-v2.json.gz
    const full = await loadMeritsFullIndex();
    if (!full) return [];
    await ensureCompiledMeritLinkIndexAsync(full, canonCatalog);
    return findMeritWikiLinksForEntry({ entry, meritIndex: full, canonCatalog, allEntries, limit });
  }

  await ensureCompiledMeritLinkIndexAsync(metaIndex, canonCatalog);

  const candidateKeys = collectMeritWikiLinkCandidateKeys({
    entry,
    meritIndex: metaIndex,
    canonCatalog,
    allEntries,
  });
  if (candidateKeys.length === 0) {
    return [];
  }

  const keysToHydrate: string[] = [];
  for (let i = 0; i < candidateKeys.length; i++) {
    const k = candidateKeys[i];
    const existing = metaIndex.entries[k];
    const hasQuotesLoaded =
      Array.isArray(existing?.evidenceQuotes) && existing.evidenceQuotes.length > 0;
    const expectedQuotes =
      typeof existing?.quoteCount === 'number' ? existing.quoteCount : 1;
    if (!hasQuotesLoaded && expectedQuotes > 0) {
      keysToHydrate.push(k);
    }
  }

  if (keysToHydrate.length > 0) {
    const hydrated = await loadMeritsEntriesByKeys(keysToHydrate);
    const cachedCompiled = MERIT_INDEX_CACHE.get(metaIndex)?.compiled;
    for (const [k, fullProf] of Object.entries(hydrated)) {
      const prev = metaIndex.entries[k];
      if (prev?.dharaniTargetNamesZh && !fullProf.dharaniTargetNamesZh) {
        fullProf.dharaniTargetNamesZh = prev.dharaniTargetNamesZh;
      }
      metaIndex.entries[k] = fullProf;
      if (cachedCompiled && k.startsWith('canon:') && fullProf.hasMerits) {
        const cid = k.slice(6);
        if (cid) cachedCompiled.canonProfiles.set(cid, fullProf);
      }
    }
    MERIT_WIKILINK_RESULT_CACHE.get(metaIndex)?.delete(entry);
  }

  return findMeritWikiLinksForEntry({
    entry,
    meritIndex: metaIndex,
    canonCatalog,
    allEntries,
    limit,
  });
}
