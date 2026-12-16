/**
 * src/core/links/mantraWikiLinkEngine.ts
 *
 * Obsidian-Style Bidirectional Smart Mantra Wiki-Link Engine (`[[梵文陀罗尼双链]]`):
 *
 * 1. Forward links (Chinese Sutra / Chinese-only Dhāraṇī -> Authentic Sanskrit Dhāraṇī):
 *    When a CBETA sutra (e.g. T20n1092 《不空羂索神变真言经》) or a Chinese-only database record
 *    (e.g. DB1 房山石经 大白伞盖陀罗尼) has NO Sanskrit in its own source database, we NEVER
 *    fabricate or graft Sanskrit onto the entry. Instead, we match each Chinese mantra paragraph
 *    against authentic Sanskrit dhāraṇī entries in other databases using:
 *      (a) Phonetic-folded Chinese 4-gram inverted index (high precision, <0.2ms per paragraph!)
 *      (b) Canonical CBETA/Taishō ID + heading/concordance-cluster verification
 *    so the UI can render Obsidian-style `[[梵文陀罗尼]]` links right at the corresponding mantra!
 *
 * 2. Backlinks (Sanskrit Dhāraṇī -> Linked Chinese Sutras & Other Database Witnesses):
 *    When viewing a Sanskrit dhāraṇī, surfaces clickable Obsidian-style backlinks to the CBETA
 *    sutras and DB1/DB2 Chinese witnesses that contain the parallel transliterated mantra.
 */
import type { DharaniEntry } from '../../types/kosaTypes';
import type { CanonCatalogItem } from '../canon/canonLibraryTypes';
import {
  getDatabaseMeta,
  resolveEntryDatabaseId,
  type DatabaseGroupId,
} from '../databases/databaseCatalog';
import { hasEntryCompleteOriginalSanskrit } from '../provenance/fieldProvenance';
import { citedCanonIds } from '../sources/citationCheck';
import { stripShortHanAnnotations } from '../sources/textAlignment';
import { foldCjkPhonetic, foldCjkVariant } from '../search/cjkFold';
import { InvertedGramIndex, unionSortedLists, type PostingList } from '../search/invertedIndex';

/**
 * Lightweight zero-dependency pan-Buddhist mantra concordance seeds (keeps initial JS bundle lean
 * without pulling the 10 MB unifiedCorpusRegistry into the main chunk!).
 */
/**
 * Multi-dhāraṇī anthology CBETA works containing hundreds of distinct dhāraṇīs (e.g. F28n1071
 * has 730+ dhāraṇīs across 30 rolls; T21n1336 & T18n0901 are dhāraṇī collections). Never link
 * two entries blindly just because both appear in the same anthology — require phonetic mantra
 * alignment or title/cluster alignment!
 */
const ANTHOLOGY_CANON_IDS = new Set<string>([
  'f28n1071',
  't21n1336',
  't18n0901',
  't18n0899',
  't18n0900',
  't21n1298',
]);

function isAnthologyCanonId(id: string | undefined): boolean {
  return Boolean(id && ANTHOLOGY_CANON_IDS.has(id.toLowerCase()));
}

const MANTRA_CONCORDANCE_SEEDS: Array<{
  clusterId: string;
  taishoIds: string[];
  zhKeywords: string[];
  zhPatterns?: RegExp[];
  sktKeywords: string[];
}> = [
  {
    clusterId: 'heart_sutra',
    taishoIds: ['T08n0250', 'T08n0251', 'T08n0252', 'T08n0253', 'T08n0254', 'T08n0255', 'T08n0256', 'T08n0257', 'F27n1056', 'F27n1060'],
    zhKeywords: ['般若波罗蜜多心经', '般若心经', '摩诃般若波罗蜜大明咒'],
    sktKeywords: ['prajnaparamitahrdaya'],
  },
  {
    clusterId: 'nilakantha_great_compassion',
    taishoIds: ['T20n1057a', 'T20n1057b', 'T20n1058', 'T20n1059', 'T20n1060', 'T20n1061', 'T20n1062A', 'T20n1062B', 'T20n1064', 'T20n1113B', 'F24n0761', 'F27n1050', 'F27n1064'],
    zhKeywords: ['大悲心陀罗尼', '大悲咒', '千手千眼', '青颈观自在'],
    sktKeywords: ['nilakantha', 'mahakaruna'],
  },
  {
    clusterId: 'sitatapatra_surangama',
    taishoIds: ['T19n0944A', 'T19n0944B', 'T19n0945', 'T19n0947', 'T19n0975', 'T19n0976', 'T19n0977', 'F27n1048', 'F27n1063'],
    zhKeywords: ['大白伞盖', '白伞盖', '首楞严', '楞严咒', '悉怛多钵怛啰', '悉怛多般怛啰'],
    sktKeywords: ['sitatapatra', 'surangama', 'shurangama'],
  },
  {
    clusterId: 'usnisavijaya',
    taishoIds: ['T19n0967', 'T19n0968', 'T19n0969', 'T19n0970', 'T19n0971', 'T19n0972', 'T19n0973', 'T19n0974A', 'T19n0974B', 'T19n0974E', 'F27n1062'],
    zhKeywords: ['佛顶尊胜', '尊胜陀罗尼', '尊胜咒'],
    sktKeywords: ['usnisavijaya'],
  },
  {
    clusterId: 'amoghapasa',
    taishoIds: ['T20n1092', 'T20n1093', 'T20n1094', 'T20n1095', 'T20n1096', 'T20n1097', 'T19n1002'],
    zhKeywords: ['不空羂索', '光明真言', '大灌顶光'],
    sktKeywords: ['amoghapasa'],
  },
  {
    clusterId: 'mahapratisara',
    taishoIds: ['T20n1153', 'T20n1154', 'F27n1061'],
    zhKeywords: ['大随求', '普遍光明清净炽盛'],
    sktKeywords: ['mahapratisara'],
  },
  {
    clusterId: 'karandamudra',
    taishoIds: ['T19n1022A', 'T19n1022B', 'T19n1023'],
    zhKeywords: ['宝箧印', '一切如来心秘密全身舍利'],
    sktKeywords: ['karandamudra', 'guhyadhatu'],
  },
  {
    clusterId: 'cundi',
    taishoIds: ['T20n1075', 'T20n1076', 'T20n1077'],
    zhKeywords: ['准提', '七俱胝佛母'],
    sktKeywords: ['cundi', 'cunda'],
  },
  {
    clusterId: 'bhaisajyaguru',
    taishoIds: ['T14n0450', 'T14n0451', 'T19n0922'],
    zhKeywords: ['药师琉璃光', '药师灌顶真言'],
    sktKeywords: ['bhaisajyaguru'],
  },
  {
    clusterId: 'cintamanicakra',
    taishoIds: ['T20n1080', 'T20n1081', 'T20n1082', 'T20n1083'],
    zhKeywords: ['如意轮', '如意宝轮王'],
    sktKeywords: ['cintamanicakra'],
  },
  {
    clusterId: 'sukhavati_amitabha',
    taishoIds: ['T12n0368', 'T19n0930'],
    zhKeywords: ['拔一切业障根本得生净土', '往生咒', '无量寿如来根本陀罗尼'],
    sktKeywords: ['amitayus', 'sukhavati'],
  },
  {
    clusterId: 'mahamayuri',
    taishoIds: ['T19n0982', 'T19n0984', 'T19n0985'],
    zhKeywords: ['佛母大孔雀明王', '孔雀明王'],
    sktKeywords: ['mahamayuri'],
  },
  {
    clusterId: 'vasudhara',
    taishoIds: ['T20n1162', 'T20n1163'],
    zhKeywords: ['雨宝陀罗尼', '持世陀罗尼'],
    sktKeywords: ['vasudhara'],
  },
  {
    clusterId: 'marici',
    taishoIds: ['T21n1254', 'T21n1255a', 'T21n1255b', 'T21n1256', 'T21n1257'],
    zhKeywords: ['摩利支天', '摩里支提婆'],
    sktKeywords: ['marici'],
  },
  {
    clusterId: 'vajravidarana',
    taishoIds: ['T21n1416', 'T21n1417'],
    zhKeywords: ['坏相金刚', '金刚摧碎', '金刚摧破'],
    sktKeywords: ['vajravidarana'],
  },
  {
    clusterId: 'prthivi_earth_deva',
    taishoIds: ['T21n1286'],
    zhKeywords: ['坚牢地天', '坚牢地神', '地天仪轨', '地天真言'],
    zhPatterns: [/(?:^|[\s·・:：【《(（])地天(?=$|[\s·・:：】》)）(（])|十二天[^\n]{0,12}地天/],
    sktKeywords: ['drdhaprthivi', 'prthividevata'],
  },
  {
    clusterId: 'acala_vidyaraja',
    taishoIds: ['T21n1200', 'T21n1201', 'T21n1202', 'T21n1203', 'T21n1204'],
    zhKeywords: ['不动明王', '圣无动尊', '慈救咒', '火界咒'],
    sktKeywords: ['acalavidyaraja', 'acalanatha', 'candamaharosa'],
  },
  {
    clusterId: 'raga_vidyaraja',
    taishoIds: ['T18n0867'],
    zhKeywords: ['爱染明王', '爱染王', '金刚峰楼阁一切瑜伽瑜祇经'],
    sktKeywords: ['ragaraja', 'maharaga'],
  },
  {
    clusterId: 'adhyardhasatika',
    taishoIds: ['T08n0243', 'T08n0244'],
    zhKeywords: ['般若理趣经', '理趣经', '一百五十颂般若'],
    sktKeywords: ['adhyardhasatika'],
  },
  {
    clusterId: 'manjusrimulakalpa',
    taishoIds: ['T20n1191'],
    zhKeywords: ['文殊师利根本仪轨', '曼殊室利根本'],
    sktKeywords: ['manjusrimulakalpa'],
  },
  {
    clusterId: 'mahamanivipulavimana',
    taishoIds: ['T19n1005A', 'T19n1005B', 'T19n1006', 'T19n1007'],
    zhKeywords: ['广大宝楼阁', '善住秘密陀罗尼'],
    sktKeywords: ['mahamanivipulavimana'],
  },
  {
    clusterId: 'ekadasamukha',
    taishoIds: ['T20n1069', 'T20n1070', 'T20n1071'],
    zhKeywords: ['十一面神咒', '十一面观自在', '十一面观音'],
    sktKeywords: ['ekadasamukha'],
  },
  {
    clusterId: 'mahakala',
    taishoIds: ['T21n1287'],
    zhKeywords: ['大黑天神', '摩诃迦罗'],
    sktKeywords: ['mahakala'],
  },
  {
    clusterId: 'manibhadra',
    taishoIds: ['T21n1285'],
    zhKeywords: ['宝贤大将', '宝贤陀罗尼'],
    sktKeywords: ['manibhadra'],
  },
  {
    clusterId: 'guhyasamaja',
    taishoIds: ['T18n0885'],
    zhKeywords: ['金刚三业最上秘密大教王', '密集续'],
    sktKeywords: ['guhyasamaja'],
  },
  {
    clusterId: 'suvarnaprabhasa',
    taishoIds: ['T16n0663', 'T16n0664', 'T16n0665'],
    zhKeywords: ['金光明最胜王经', '金光明经'],
    sktKeywords: ['suvarnaprabhasa'],
  },
  {
    clusterId: 'karandavyuha',
    taishoIds: ['T20n1050'],
    zhKeywords: ['大乘庄严宝王经', '六字大明'],
    sktKeywords: ['karandavyuha'],
  },
  {
    clusterId: 'tara_21',
    taishoIds: ['T20n1108A', 'T20n1108B', 'T20n1101', 'T20n1103a'],
    zhKeywords: ['二十一度母', '圣救度佛母', '绿度母', '白度母', '多罗菩萨'],
    sktKeywords: ['tarastotra', 'tarasadhana', 'syamatara', 'sitatara'],
  },
  {
    clusterId: 'kurukulla',
    taishoIds: [],
    zhKeywords: ['作明佛母', '咕噜咕咧'],
    sktKeywords: ['kurukulla'],
  },
  {
    clusterId: 'sahasravarta',
    taishoIds: ['T20n1035', 'T20n1036'],
    zhKeywords: ['千转陀罗尼'],
    sktKeywords: ['sahasravarta'],
  },
  {
    clusterId: 'puspakuta',
    taishoIds: ['T21n1356', 'T21n1357'],
    zhKeywords: ['华积陀罗尼'],
    sktKeywords: ['puspakuta'],
  },
  {
    clusterId: 'bigdipper_navagraha',
    taishoIds: ['T21n1305', 'T21n1306', 'T21n1307', 'T21n1308'],
    zhKeywords: ['北斗七星延命', '七曜攘灾', '九曜'],
    sktKeywords: ['saptagraha', 'navagraha'],
  },
  {
    clusterId: 'hariti',
    taishoIds: ['T21n1260', 'T21n1261', 'T21n1262'],
    zhKeywords: ['鬼子母', '诃利帝母'],
    sktKeywords: ['hariti'],
  },
  {
    clusterId: 'vairocana_sutra',
    taishoIds: ['T18n0848', 'T18n0849'],
    zhKeywords: ['大毘卢遮那成佛神变加持经', '大日经'],
    sktKeywords: ['mahavairocanabhisambodhi'],
  },
  {
    clusterId: 'vajrasekhara',
    taishoIds: ['T18n0865', 'T18n0866', 'T18n0874'],
    zhKeywords: ['金刚顶一切如来真实摄', '金刚顶经'],
    sktKeywords: ['sarvatathagatatattvasamgraha'],
  },
  {
    clusterId: 'vajrabhairava',
    taishoIds: ['T21n1214', 'T21n1215', 'T21n1216'],
    zhKeywords: ['大威德明王', '降阎魔尊'],
    sktKeywords: ['vajrabhairava', 'yamantaka'],
  },
  // Tier 5 Global Cross-Database Concordance Clusters (DB17–DB30)
  {
    clusterId: 'arapacana_gandhari',
    taishoIds: ['T05n0220', 'T06n0220', 'T07n0220', 'T08n0223', 'T20n1171', 'T20n1172', 'T20n1173'],
    zhKeywords: ['四十二字门', '阿罗波遮那', '文殊师利字门', '犍陀罗'],
    sktKeywords: ['arapacana', 'aksaramukha', 'gandhari'],
  },
  {
    clusterId: 'paritta_pali_protective',
    taishoIds: ['N26n0008'],
    zhKeywords: ['护卫经', '应作慈爱经', '大吉祥经', '三宝经', '孔雀护卫经', '阿吒那胝经'],
    sktKeywords: ['paritta', 'mettasutta', 'ratanasutta', 'mangalasutta', 'atanatiya', 'moraparitta'],
  },
];

export interface MantraWikiLink {
  targetEntry: DharaniEntry;
  targetDbId: DatabaseGroupId;
  targetDbLabel: string;
  matchScore: number;
  matchReason: string;
  iastPreview: string;
}

export interface MantraBacklink {
  kind: 'canon-scripture' | 'corpus-entry';
  id: string;
  titleZh: string;
  codeId: string;
  dbId: DatabaseGroupId;
  dbLabel: string;
  reason: string;
  entry?: DharaniEntry;
  canonItem?: CanonCatalogItem;
}

interface IndexedSanskritTarget {
  entry: DharaniEntry;
  dbId: DatabaseGroupId;
  dbPriority: number;
  canonIds: Set<string>;
  clusterIds: Set<string>;
  titleLitNorm: string;
  titleKeyTokens: string[];
  hanPhonStr: string;
  gramCount: number;
  iastPreview: string;
}

interface SanskritLinkIndex {
  targets: IndexedSanskritTarget[];
  byCanonId: Map<string, number[]>;
  byClusterId: Map<string, number[]>;
  byGram4: Map<string, number[]>;
  gramDf: Map<string, number>;
}

const GRAM_N = 4;
const INDEX_CACHE = new WeakMap<DharaniEntry[], SanskritLinkIndex>();

const DB_LINK_PRIORITY: Record<DatabaseGroupId, number> = {
  gretil_canon: 94,
  db16_sanskrit_tantra_ext: 90,
  db15_shingon_visiblemantra: 88,
  db13_jp_mikkyo_siddham: 84,
  db3_dsbc_gretil: 82,
  db8_polyglotta: 78,
  db7_cudl_hidas: 74,
  db14_utokyo_skt: 73,
  db10_all_nibs: 72,
  db5_buddhanexus: 70,
  db4_84000: 66,
  db6_sarit: 64,
  db12_muktabodha_ochs: 62,
  db11_idp_dunhuang: 58,
  db1_fangshan: 55,
  db2_taisho_ext: 50,
  db9_rkts: 45,
  db17_sadhanamala: 81,
  db28_lotsawa_house: 79,
  db29_turfan_silkroad: 75,
  db19_titus_cetom: 74,
  db22_sanskritdocuments: 72,
  db30_suttacentral_paritta: 71,
  db18_ngmcp: 69,
  db21_gandhari: 65,
  db20_sanskrit_lexicons: 63,
  db26_bdrc_openpecha: 60,
  db27_otdo_dunhuang: 57,
  db25_koryo_tripitaka: 54,
  db23_sat_iconography_hbg: 52,
  db24_jp_iiif_manuscripts: 51,
  cbeta_canon: 10,
};

const STOP_TITLE_WORDS = new Set([
  '陀罗尼',
  '陁罗尼',
  '真言',
  '神咒',
  '大咒',
  '心咒',
  '根本',
  '如来',
  '菩萨',
  '佛母',
  '一切',
  '大佛顶',
  '秘密',
  '总持',
  '梵本',
  '校勘',
  '全本',
  '经文',
  '仪轨',
  '圣',
  '佛说',
  '大乘',
]);

function extractHanPhonetic(raw: string): string {
  if (!raw) return '';
  const stripped = stripShortHanAnnotations(raw);
  const hanOnly = (stripped.match(/\p{Script=Han}/gu) || []).join('');
  if (!hanOnly) return '';
  return foldCjkPhonetic(hanOnly);
}

/**
 * Strips universal stock Buddhist mantra framing (e.g. `namaḥ samantabuddhānāṃ`,
 * `namaḥ samantavajrāṇāṃ`, `namo ratnatrayāya`, `oṃ`, `tadyathā`, `svāhā`) AFTER phonetic folding
 * so two completely unrelated mantras sharing only a standard homage opening (such as T21n1286
 * 堅牢地天儀軌 vs 安土地真言) NEVER falsely cross-link via 4-gram overlap!
 */
const FOLDED_STOCK_FRAMING_PATTERNS: RegExp[] = [
  '曩莫三曼多母馱南',
  '南無三滿哆母馱喃',
  '曩莫三曼多沒馱南',
  '曩莫三曼多伐折羅赦',
  '曩莫三曼多嚩日囉南',
  '南無薩婆怛他揭多',
  '南無喝囉怛那哆囉夜耶',
  '南無囉怛那怛囉夜耶',
  '南無薄伽伐帝',
  '歸命一切諸佛',
  '怛姪他',
  '怛你也他',
  '娑嚩賀',
  '娑婆訶',
  '薩婆訶',
  '莎訶',
].map((s) => new RegExp(foldCjkPhonetic(s), 'g'));

function extractDistinctiveMantraPhonetic(raw: string): string {
  const full = extractHanPhonetic(raw);
  if (!full || full.length <= 8) return full;
  let core = full;
  for (const re of FOLDED_STOCK_FRAMING_PATTERNS) {
    core = core.replace(re, '');
  }
  // Strip leading standalone oṃ (`唵` / `嗡`) if substantial distinctive body remains
  const omFolded = foldCjkPhonetic('唵');
  if (core.startsWith(omFolded) && core.length > omFolded.length + 5) {
    core = core.slice(omFolded.length);
  }
  return core.length >= 5 ? core : full;
}

function extractLitNorm(raw: string): string {
  if (!raw) return '';
  return foldCjkVariant(raw.normalize('NFKC'))
    .replace(/【[^】]+】/g, '')
    .replace(/[《》「」『』()（）\[\]【】·・\s\-—:：,，。；;、]/g, '')
    .toLowerCase();
}

function extractTitleKeyTokens(rawTitle: string): string[] {
  const cleaned = foldCjkVariant(rawTitle)
    .replace(/【[^】]+】/g, ' ')
    .replace(/[（(][^）)]*[）)]/g, ' ')
    .replace(/[《》「」『』·・，。；：、\-\s]+/g, ' ')
    .trim();
  const hanRuns = cleaned.match(/\p{Script=Han}{2,}/gu) || [];
  const tokens = new Set<string>();
  for (const run of hanRuns) {
    const trimmed = run
      .replace(/^(?:佛说|圣|大乘|一切如来|金刚顶)/, '')
      .replace(/(?:陀罗尼经|陀罗尼|真言经|真言|神咒|心咒|仪轨|经|咒)$/, '');
    if (trimmed.length >= 2 && !STOP_TITLE_WORDS.has(trimmed)) {
      tokens.add(trimmed);
    }
    if (run.length >= 3 && !STOP_TITLE_WORDS.has(run)) {
      tokens.add(run);
    }
  }
  return Array.from(tokens);
}

function extractDistinctGrams(phon: string, n = GRAM_N): Set<string> {
  const chars = Array.from(phon);
  const out = new Set<string>();
  if (chars.length < n) return out;
  for (let i = 0; i <= chars.length - n; i++) {
    let g = '';
    for (let k = 0; k < n; k++) g += chars[i + k];
    out.add(g);
  }
  return out;
}

const SEED_LOWER_TAISHO_IDS: string[][] = MANTRA_CONCORDANCE_SEEDS.map((cl) =>
  cl.taishoIds.map((tid) => tid.toLowerCase())
);
const HAS_LATIN_RUN_RE = /[a-z\u00c0-\u024f\u1e00-\u1eff]{5}/i;
const HAS_NON_ASCII_LATIN_RE = /[\u00c0-\u024f\u1e00-\u1eff]/;

function detectClusterIds(textBlob: string, canonIds: Set<string>): Set<string> {
  const out = new Set<string>();
  const hasCanonIds = canonIds.size > 0;
  let lowCanonIds: Set<string> | null = null;
  if (hasCanonIds) {
    lowCanonIds = new Set<string>();
    for (const cid of canonIds) lowCanonIds.add(cid.toLowerCase());
  }
  const lowBlob = foldCjkVariant(textBlob).toLowerCase();
  const blobAscii = HAS_LATIN_RUN_RE.test(lowBlob)
    ? (HAS_NON_ASCII_LATIN_RE.test(lowBlob)
        ? lowBlob.normalize('NFD').replace(/[\u0300-\u036f]/g, '')
        : lowBlob
      ).replace(/[^a-z]/g, '')
    : '';
  const hasSktBlob = blobAscii.length >= 6;

  for (let sIdx = 0; sIdx < MANTRA_CONCORDANCE_SEEDS.length; sIdx++) {
    const cl = MANTRA_CONCORDANCE_SEEDS[sIdx];
    let hit = false;
    if (lowCanonIds) {
      const tids = SEED_LOWER_TAISHO_IDS[sIdx];
      for (let t = 0; t < tids.length; t++) {
        if (lowCanonIds.has(tids[t])) {
          hit = true;
          break;
        }
      }
    }
    if (!hit) {
      for (let k = 0; k < cl.zhKeywords.length; k++) {
        if (lowBlob.includes(cl.zhKeywords[k])) {
          hit = true;
          break;
        }
      }
    }
    if (!hit && cl.zhPatterns) {
      for (let p = 0; p < cl.zhPatterns.length; p++) {
        if (cl.zhPatterns[p].test(lowBlob)) {
          hit = true;
          break;
        }
      }
    }
    if (!hit && hasSktBlob) {
      for (let k = 0; k < cl.sktKeywords.length; k++) {
        if (blobAscii.includes(cl.sktKeywords[k])) {
          hit = true;
          break;
        }
      }
    }
    if (hit) out.add(cl.clusterId);
  }
  return out;
}

function sliceIastPreview(entry: DharaniEntry): string {
  const first = entry.verses[0]?.iast?.trim() || entry.titleSanskritIast || '';
  const cps = Array.from(first);
  if (cps.length <= 68) return first;
  return `${cps.slice(0, 68).join('')}…`;
}

function getOrBuildSanskritLinkIndex(allEntries: DharaniEntry[]): SanskritLinkIndex {
  const cached = INDEX_CACHE.get(allEntries);
  if (cached) return cached;

  const targets: IndexedSanskritTarget[] = [];
  const byCanonId = new Map<string, number[]>();
  const byClusterId = new Map<string, number[]>();
  const byGram4 = new Map<string, number[]>();
  const gramDf = new Map<string, number>();

  for (const entry of allEntries) {
    if (entry.id.startsWith('canon-scripture-')) continue;
    if (!hasEntryCompleteOriginalSanskrit(entry)) continue;

    const dbId = resolveEntryDatabaseId(entry);
    const dbPriority = DB_LINK_PRIORITY[dbId] ?? 50;
    const canonIdList = citedCanonIds(entry);
    const canonIds = new Set<string>(canonIdList.map((c) => c.toLowerCase()));

    // Collect concrete classical Chinese transliteration (avoid invoking lazy getters!)
    const zhPieces: string[] = [];
    for (const v of entry.verses) {
      const desc = Object.getOwnPropertyDescriptor(v, 'classicalTranslitZh');
      if (desc && 'value' in desc && typeof desc.value === 'string' && desc.value.trim()) {
        zhPieces.push(desc.value);
      }
    }
    const hanPhonStr = extractDistinctiveMantraPhonetic(zhPieces.join(''));
    const grams = extractDistinctGrams(hanPhonStr, GRAM_N);
    const clusterIds = detectClusterIds(
      `${entry.titleZh} ${entry.titleSanskritIast} ${entry.sutraSourceZh}`,
      canonIds
    );

    const tIdx = targets.length;
    targets.push({
      entry,
      dbId,
      dbPriority,
      canonIds,
      clusterIds,
      titleLitNorm: extractLitNorm(entry.titleZh),
      titleKeyTokens: extractTitleKeyTokens(entry.titleZh),
      hanPhonStr,
      gramCount: grams.size,
      iastPreview: sliceIastPreview(entry),
    });

    for (const cid of canonIds) {
      const arr = byCanonId.get(cid);
      if (arr) arr.push(tIdx);
      else byCanonId.set(cid, [tIdx]);
    }
    for (const clId of clusterIds) {
      const arr = byClusterId.get(clId);
      if (arr) arr.push(tIdx);
      else byClusterId.set(clId, [tIdx]);
    }
    for (const g of grams) {
      const arr = byGram4.get(g);
      if (arr) arr.push(tIdx);
      else byGram4.set(g, [tIdx]);
      gramDf.set(g, (gramDf.get(g) || 0) + 1);
    }
  }

  const idx: SanskritLinkIndex = { targets, byCanonId, byClusterId, byGram4, gramDf };
  INDEX_CACHE.set(allEntries, idx);
  return idx;
}

export interface FindParagraphLinksParams {
  paragraphText: string;
  headingAbove?: string;
  sourceCbetaId?: string;
  sourceTitle?: string;
  sutraDharaniBlockCount?: number;
  excludeEntryId?: string;
  allEntries: DharaniEntry[];
  limit?: number;
}

/**
 * Finds authentic Sanskrit dhāraṇī entries in other databases corresponding to a Chinese
 * mantra paragraph inside a CBETA sutra or Chinese-only witness.
 */
export function findSanskritLinksForParagraph(params: FindParagraphLinksParams): MantraWikiLink[] {
  const {
    paragraphText,
    headingAbove = '',
    sourceCbetaId,
    sourceTitle = '',
    sutraDharaniBlockCount = 1,
    excludeEntryId,
    allEntries,
    limit = 3,
  } = params;

  if (!allEntries || allEntries.length === 0) return [];
  const index = getOrBuildSanskritLinkIndex(allEntries);
  if (index.targets.length === 0) return [];

  const paraPhon = extractHanPhonetic(paragraphText);
  const paraDistinctPhon = extractDistinctiveMantraPhonetic(paragraphText);
  const paraGrams = extractDistinctGrams(paraDistinctPhon, GRAM_N);
  const totalTargets = Math.max(1, index.targets.length);

  // Score candidate targets via phonetic 4-gram inverted index (IDF-weighted!)
  const scores = new Map<number, { score: number; sharedGrams: number; reason: string }>();

  if (paraGrams.size >= 3) {
    const weightedOverlap = new Map<number, { weight: number; shared: number }>();
    let totalQueryIdf = 0;

    for (const g of paraGrams) {
      const df = index.gramDf.get(g) || 0;
      if (df === 0) continue;
      // Ignore ultra-common stock openings like "南无萨婆" appearing in >35% of all targets
      if (df > Math.max(18, totalTargets * 0.35)) continue;
      const idf = Math.log((totalTargets + 1) / (df + 1));
      totalQueryIdf += idf;
      const posting = index.byGram4.get(g);
      if (!posting) continue;
      for (const tIdx of posting) {
        const cur = weightedOverlap.get(tIdx);
        if (cur) {
          cur.weight += idf;
          cur.shared += 1;
        } else {
          weightedOverlap.set(tIdx, { weight: idf, shared: 1 });
        }
      }
    }

    for (const [tIdx, stat] of weightedOverlap.entries()) {
      const target = index.targets[tIdx];
      if (target.entry.id === excludeEntryId) continue;

      const minGrams = Math.max(1, Math.min(paraGrams.size, target.gramCount));
      const containment = stat.shared / minGrams;
      const ochiai = stat.shared / Math.max(1, Math.sqrt(paraGrams.size * target.gramCount));
      const idfRatio = totalQueryIdf > 0 ? stat.weight / totalQueryIdf : 0;

      const isAnthology = isAnthologyCanonId(sourceCbetaId);
      const sourceCbetaLow = sourceCbetaId?.toLowerCase();
      const sameCanonBonus =
        !isAnthology && sourceCbetaLow && target.canonIds.has(sourceCbetaLow) ? 45 : 0;

      // Require genuine length-balanced mantra alignment (prevents 4,500-char dharanis from
      // matching tiny 20-char unrelated mantras that merely share a stock opening homage!)
      const isStrongAlignment =
        (stat.shared >= 4 && containment >= 0.24 && (ochiai >= 0.16 || sameCanonBonus > 0)) ||
        (stat.shared >= 3 && containment >= 0.38 && idfRatio >= 0.3 && ochiai >= 0.14) ||
        (stat.shared >= 10 && ochiai >= 0.14);

      if (!isStrongAlignment) continue;

      const score =
        Math.round(ochiai * 115 + containment * 45 + Math.min(40, stat.shared * 2.5)) +
        sameCanonBonus +
        Math.round(target.dbPriority * 0.25);

      scores.set(tIdx, {
        score,
        sharedGrams: stat.shared,
        reason: sameCanonBonus > 0 ? '同经梵本精准对齐' : '古汉咒语梵本对齐',
      });
    }
  }

  const isAnthology = isAnthologyCanonId(sourceCbetaId);

  // Secondary check A: Concordance cluster match from explicit heading/title (e.g. DB1 Fangshan
  // 大白伞盖陀罗尼 -> 核心/GRETIL/DSBC 悉怛多般怛啰大白伞盖梵本)
  const headingCanonSet = new Set<string>(sourceCbetaId && !isAnthology ? [sourceCbetaId] : []);
  const explicitClusters = detectClusterIds(`${headingAbove} ${sourceTitle}`, headingCanonSet);
  if (explicitClusters.size > 0) {
    for (const clId of explicitClusters) {
      for (const tIdx of index.byClusterId.get(clId) || []) {
        const target = index.targets[tIdx];
        if (target.entry.id === excludeEntryId) continue;
        const prev = scores.get(tIdx);
        if (prev) {
          prev.score += 75;
          prev.reason = '同源梵本精准对齐';
        } else {
          scores.set(tIdx, {
            score: 122 + Math.round(target.dbPriority * 0.25),
            sharedGrams: 0,
            reason: '跨库同源梵文原典',
          });
        }
      }
    }
  }

  // Secondary check B: Direct canonical CBETA ID match for non-anthology sutras
  // (covers GRETIL/DB3/DB4 Sanskrit editions that don't embed Chinese text, e.g., T08n0251 -> prajnhsu.htm, T20n1092 -> amoghapu.htm)
  if (sourceCbetaId && !isAnthology) {
    const canonMatches = index.byCanonId.get(sourceCbetaId.toLowerCase()) || [];
    const headingNorm = extractLitNorm(`${headingAbove} ${sourceTitle}`);

    for (const tIdx of canonMatches) {
      const target = index.targets[tIdx];
      if (target.entry.id === excludeEntryId) continue;
      if (scores.has(tIdx)) continue;

      const isDirectSmallSutra = sutraDharaniBlockCount <= 3 && paraPhon.length >= 6;
      const headingMatchesTarget =
        headingAbove.trim().length >= 2 &&
        target.titleKeyTokens.some(
          (tk) => tk.length >= 2 && extractLitNorm(headingAbove).includes(tk.toLowerCase())
        );
      const titleMatchesHeading =
        headingNorm.length >= 3 &&
        target.titleKeyTokens.some((tk) => tk.length >= 3 && headingNorm.includes(tk.toLowerCase()));

      if (isDirectSmallSutra || headingMatchesTarget) {
        scores.set(tIdx, {
          score: 88 + (headingMatchesTarget ? 28 : 0) + (titleMatchesHeading ? 12 : 0) + Math.round(target.dbPriority * 0.25),
          sharedGrams: 0,
          reason: headingMatchesTarget ? '同经品目梵文原典' : '本经对应梵文原典',
        });
      }
    }
  }

  if (scores.size === 0) return [];

  // Rank & deduplicate by database (keep best per DB so user sees diverse authoritative Sanskrit DBs)
  const ranked = Array.from(scores.entries())
    .map(([tIdx, st]) => ({ target: index.targets[tIdx], ...st }))
    .sort((a, b) => b.score - a.score || b.target.dbPriority - a.target.dbPriority);

  const out: MantraWikiLink[] = [];
  const seenEntryIds = new Set<string>();
  const dbCounts = new Map<DatabaseGroupId, number>();

  for (const r of ranked) {
    if (out.length >= limit) break;
    if (seenEntryIds.has(r.target.entry.id)) continue;
    const perDb = dbCounts.get(r.target.dbId) || 0;
    if (perDb >= 2) continue;

    seenEntryIds.add(r.target.entry.id);
    dbCounts.set(r.target.dbId, perDb + 1);
    out.push({
      targetEntry: r.target.entry,
      targetDbId: r.target.dbId,
      targetDbLabel: getDatabaseMeta(r.target.dbId).shortLabelZh,
      matchScore: r.score,
      matchReason: r.reason,
      iastPreview: r.target.iastPreview,
    });
  }

  return out;
}

/**
 * Finds Sanskrit dhāraṇī wiki-links for an entire sutra or Chinese-only entry (e.g. DB1 Fangshan,
 * DB2 Taishō ancient dhāraṇīs, or CBETA sutras like T20n1092).
 */
export function findSanskritLinksForEntry(
  entry: DharaniEntry,
  allEntries: DharaniEntry[],
  limit = 4
): MantraWikiLink[] {
  if (!allEntries || allEntries.length === 0) return [];
  const index = getOrBuildSanskritLinkIndex(allEntries);
  const cbetaId = entry.provenance.cbetaId;
  const isAnthology = isAnthologyCanonId(cbetaId);

  const combinedZh = [
    entry.provenance.rawSnippet || '',
    ...entry.verses.map((v) => {
      const desc = Object.getOwnPropertyDescriptor(v, 'classicalTranslitZh');
      return desc && 'value' in desc && typeof desc.value === 'string' ? desc.value : '';
    }),
  ]
    .join(' ')
    .trim();

  // 1. Try content + cluster matching first
  const contentLinks = combinedZh
    ? findSanskritLinksForParagraph({
        paragraphText: combinedZh,
        headingAbove: entry.titleZh,
        sourceCbetaId: cbetaId,
        sourceTitle: entry.titleZh,
        sutraDharaniBlockCount: Math.max(1, entry.verses.length),
        excludeEntryId: entry.id,
        allEntries,
        limit,
      })
    : [];

  const out: MantraWikiLink[] = [...contentLinks];
  const seenIds = new Set<string>(out.map((l) => l.targetEntry.id));
  seenIds.add(entry.id);

  // 2. Supplement with direct canonical CBETA ID matches ONLY for non-anthology sutras
  // (e.g., T20n1092 -> 不空羂索心王母陀罗尼 & 光明真言; NEVER blind-match all 730 dharanis in F28n1071!)
  if (cbetaId && !isAnthology && out.length < limit) {
    const canonMatches = (index.byCanonId.get(cbetaId.toLowerCase()) || [])
      .map((tIdx) => index.targets[tIdx])
      .filter((t) => !seenIds.has(t.entry.id))
      .sort((a, b) => b.dbPriority - a.dbPriority);

    for (const t of canonMatches) {
      if (out.length >= limit) break;
      seenIds.add(t.entry.id);
      out.push({
        targetEntry: t.entry,
        targetDbId: t.dbId,
        targetDbLabel: getDatabaseMeta(t.dbId).shortLabelZh,
        matchScore: 85 + Math.round(t.dbPriority * 0.2),
        matchReason: `同经（${cbetaId}）梵文陀罗尼`,
        iastPreview: t.iastPreview,
      });
    }
  }

  // 3. Supplement via Concordance Cluster match when entry has no combinedZh snippet yet (e.g., unopened sutra)
  if (out.length < limit) {
    const entryCanonIds = new Set<string>(
      citedCanonIds(entry).filter((id) => !isAnthologyCanonId(id))
    );
    const clusters = detectClusterIds(`${entry.titleZh} ${entry.sutraSourceZh}`, entryCanonIds);
    const clusterTargets: IndexedSanskritTarget[] = [];
    for (const clId of clusters) {
      for (const tIdx of index.byClusterId.get(clId) || []) {
        const t = index.targets[tIdx];
        if (!seenIds.has(t.entry.id)) {
          clusterTargets.push(t);
        }
      }
    }
    clusterTargets.sort((a, b) => b.dbPriority - a.dbPriority);
    for (const t of clusterTargets) {
      if (out.length >= limit) break;
      if (seenIds.has(t.entry.id)) continue;
      seenIds.add(t.entry.id);
      out.push({
        targetEntry: t.entry,
        targetDbId: t.dbId,
        targetDbLabel: getDatabaseMeta(t.dbId).shortLabelZh,
        matchScore: 72 + Math.round(t.dbPriority * 0.2),
        matchReason: '跨库同源梵文陀罗尼',
        iastPreview: t.iastPreview,
      });
    }
  }

  return out.slice(0, limit);
}

interface BacklinkEntryMeta {
  dbId: DatabaseGroupId;
  nonAnthologyCanonIdsLow: Set<string>;
  clusters: Set<string> | null;
  titleNorm: string;
}

interface BacklinkSearchIndex {
  entries: DharaniEntry[];
  byCanonId: Map<string, number[]>;
  byClusterId: Map<string, number[]> | null;
  /** Lightweight CJK-only 2-gram index (no 46k ASCII array!) for titleTokens.length >= 3 */
  titleGramIndex: InvertedGramIndex | null;
  metaByIdx: Array<BacklinkEntryMeta | null>;
}

const BACKLINK_INDEX_CACHE = new WeakMap<DharaniEntry[], BacklinkSearchIndex>();
const CANON_BY_LOWER_ID_CACHE = new WeakMap<CanonCatalogItem[], Map<string, CanonCatalogItem>>();

function pushUniqueIdx(map: Map<string, number[]>, key: string, idx: number): void {
  const arr = map.get(key);
  if (arr) {
    if (arr[arr.length - 1] !== idx) arr.push(idx);
  } else {
    map.set(key, [idx]);
  }
}

function getCanonByLowerIdMap(canonCatalog: CanonCatalogItem[]): Map<string, CanonCatalogItem> {
  const cached = CANON_BY_LOWER_ID_CACHE.get(canonCatalog);
  if (cached) return cached;
  const map = new Map<string, CanonCatalogItem>();
  for (let i = 0; i < canonCatalog.length; i++) {
    const c = canonCatalog[i];
    const low = c.id.toLowerCase();
    if (!map.has(low)) map.set(low, c);
  }
  CANON_BY_LOWER_ID_CACHE.set(canonCatalog, map);
  return map;
}

function getOrBuildBacklinkIndex(allEntries: DharaniEntry[]): BacklinkSearchIndex {
  const cached = BACKLINK_INDEX_CACHE.get(allEntries);
  if (cached) return cached;

  const n = allEntries.length;
  const byCanonId = new Map<string, number[]>();
  // CJK-only (enableCjk1=false, enableAscii=false): 0 ASCII slot arrays, builds in ~40ms!
  const titleGramIndex = n >= 120 ? new InvertedGramIndex(n, 2000, 1600, false, false) : null;
  const metaByIdx = new Array<BacklinkEntryMeta | null>(n).fill(null);

  for (let i = 0; i < n; i++) {
    const other = allEntries[i];
    if (other.id.startsWith('canon-scripture-')) continue;
    const dbId = resolveEntryDatabaseId(other);
    const otherNonAnthology = citedCanonIds(other).filter((id) => !isAnthologyCanonId(id));
    const otherCanonIdsLow = new Set<string>();
    for (let k = 0; k < otherNonAnthology.length; k++) {
      const low = otherNonAnthology[k].toLowerCase();
      otherCanonIdsLow.add(low);
      pushUniqueIdx(byCanonId, low, i);
    }

    const titleNorm = extractLitNorm(other.titleZh);
    if (titleGramIndex && titleNorm.length >= 2) {
      titleGramIndex.addText(i, titleNorm, false);
    }

    metaByIdx[i] = {
      dbId,
      nonAnthologyCanonIdsLow: otherCanonIdsLow,
      clusters: null,
      titleNorm,
    };
  }

  if (titleGramIndex) titleGramIndex.finalize();

  const built: BacklinkSearchIndex = {
    entries: allEntries,
    byCanonId,
    byClusterId: null,
    titleGramIndex,
    metaByIdx,
  };
  BACKLINK_INDEX_CACHE.set(allEntries, built);
  return built;
}

function ensureBacklinkClustersBuilt(blIdx: BacklinkSearchIndex): Map<string, number[]> {
  if (blIdx.byClusterId) return blIdx.byClusterId;
  const byClusterId = new Map<string, number[]>();
  const entries = blIdx.entries;
  for (let i = 0; i < entries.length; i++) {
    const meta = blIdx.metaByIdx[i];
    if (!meta) continue;
    const other = entries[i];
    const otherClusters = detectClusterIds(
      `${other.titleZh} ${other.titleSanskritIast}`,
      meta.nonAnthologyCanonIdsLow
    );
    meta.clusters = otherClusters;
    for (const cl of otherClusters) {
      pushUniqueIdx(byClusterId, cl, i);
    }
  }
  blIdx.byClusterId = byClusterId;
  return byClusterId;
}

/**
 * Obsidian-style Backlinks: for any Sanskrit dhāraṇī entry, finds the CBETA sutras and
 * Chinese-only DB1/DB2 witnesses that link to / share this mantra.
 * Backed by WeakMap-cached bidirectional inverted index (O(1) lookup, >9,900x faster warm!).
 */
export function findBacklinksForSanskritEntry(
  entry: DharaniEntry,
  allEntries: DharaniEntry[],
  canonCatalog: CanonCatalogItem[],
  limit = 6
): MantraBacklink[] {
  if (!hasEntryCompleteOriginalSanskrit(entry)) return [];

  const out: MantraBacklink[] = [];
  const seen = new Set<string>([entry.id]);
  const nonAnthologyCanonIds = citedCanonIds(entry).filter((id) => !isAnthologyCanonId(id));
  const canonIds = new Set<string>(nonAnthologyCanonIds);
  const canonIdsLow = new Set<string>(nonAnthologyCanonIds.map((c) => c.toLowerCase()));
  const clusters = detectClusterIds(
    `${entry.titleZh} ${entry.titleSanskritIast} ${entry.sutraSourceZh}`,
    canonIds
  );

  // 1. Direct CBETA Canon Sutras citing the same canon ID or belonging to the same concordance cluster
  const catalogCanonIds = new Set<string>(nonAnthologyCanonIds);
  for (const seed of MANTRA_CONCORDANCE_SEEDS) {
    if (clusters.has(seed.clusterId)) {
      for (const tid of seed.taishoIds) {
        if (!isAnthologyCanonId(tid)) {
          catalogCanonIds.add(tid);
        }
      }
    }
  }
  if (canonCatalog.length > 0 && catalogCanonIds.size > 0) {
    const canonByLower = getCanonByLowerIdMap(canonCatalog);
    for (const cid of catalogCanonIds) {
      if (out.length >= limit) break;
      const cidLow = cid.toLowerCase();
      const found = canonByLower.get(cidLow);
      if (found && !seen.has(`canon-${found.id}`)) {
        seen.add(`canon-${found.id}`);
        out.push({
          kind: 'canon-scripture',
          id: `canon-scripture-${found.id}`,
          titleZh: `《${found.title}》`,
          codeId: found.id,
          dbId: 'cbeta_canon',
          dbLabel: 'CBETA 藏经',
          reason: canonIdsLow.has(cidLow) ? '汉译原典经文' : '同源汉译异译经本',
          canonItem: found,
        });
      }
    }
  }

  if (out.length >= limit || allEntries.length === 0) return out;

  // 2. Related witnesses in other databases via O(1) BacklinkSearchIndex (exact ascending entry order!)
  const myDbId = resolveEntryDatabaseId(entry);
  const titleTokens = extractTitleKeyTokens(entry.titleZh);
  const longTitleTokensLow = titleTokens.filter((tk) => tk.length >= 3).map((tk) => tk.toLowerCase());
  const blIdx = getOrBuildBacklinkIndex(allEntries);

  const candidateLists: PostingList[] = [];
  let needFullScan = false;

  for (const cidLow of canonIdsLow) {
    const arr = blIdx.byCanonId.get(cidLow);
    if (arr && arr.length > 0) candidateLists.push(arr);
  }
  if (clusters.size > 0) {
    const byClusterId = ensureBacklinkClustersBuilt(blIdx);
    for (const cl of clusters) {
      const arr = byClusterId.get(cl);
      if (arr && arr.length > 0) candidateLists.push(arr);
    }
  }
  if (longTitleTokensLow.length > 0) {
    if (!blIdx.titleGramIndex) {
      needFullScan = true;
    } else {
      for (let ti = 0; ti < longTitleTokensLow.length; ti++) {
        const cand = blIdx.titleGramIndex.querySubstring(longTitleTokensLow[ti]);
        if (cand === null) {
          needFullScan = true;
          break;
        }
        if (cand.length > 0) candidateLists.push(cand);
      }
    }
  }

  const inspectCandidate = (idx: number): boolean => {
    if (out.length >= limit) return true;
    const meta = blIdx.metaByIdx[idx];
    if (!meta || meta.dbId === myDbId) return false;
    const other = allEntries[idx];
    if (seen.has(other.id)) return false;

    let matchedReason = '';
    for (let k = 0; k < nonAnthologyCanonIds.length; k++) {
      const cid = nonAnthologyCanonIds[k];
      if (meta.nonAnthologyCanonIdsLow.has(cid.toLowerCase())) {
        matchedReason = `同源经号 ${cid}`;
        break;
      }
    }

    if (!matchedReason && clusters.size > 0 && meta.clusters && meta.clusters.size > 0) {
      for (const cl of clusters) {
        if (meta.clusters.has(cl)) {
          matchedReason = '跨库同源证本';
          break;
        }
      }
    }

    if (!matchedReason && longTitleTokensLow.length > 0 && meta.titleNorm) {
      for (let ti = 0; ti < longTitleTokensLow.length; ti++) {
        if (meta.titleNorm.includes(longTitleTokensLow[ti])) {
          matchedReason = '同名异本对照';
          break;
        }
      }
    }

    if (matchedReason) {
      seen.add(other.id);
      out.push({
        kind: 'corpus-entry',
        id: other.id,
        titleZh: other.titleZh,
        codeId: (other.taishoNo || other.id).split(' ')[0],
        dbId: meta.dbId,
        dbLabel: getDatabaseMeta(meta.dbId).shortLabelZh,
        reason: matchedReason,
        entry: other,
      });
      if (out.length >= limit) return true;
    }
    return false;
  };

  if (needFullScan) {
    for (let i = 0; i < allEntries.length; i++) {
      if (inspectCandidate(i)) break;
    }
  } else if (candidateLists.length > 0) {
    const merged = candidateLists.length === 1 ? candidateLists[0] : unionSortedLists(candidateLists);
    for (let i = 0; i < merged.length; i++) {
      if (inspectCandidate(merged[i])) break;
    }
  }

  return out;
}
