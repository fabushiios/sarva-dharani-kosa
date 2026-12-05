import type { ActiveWorkspaceTab, DharaniCategoryId, DharaniEntry } from '../../types/kosaTypes';
import type { TaishoMikkyoFileEntry } from '../../data/kosa-generated/taishoMikkyoIndex';
import type { CanonCatalogItem } from '../canon/canonLibraryTypes';
import {
  resolveEntryBulei,
  type CbetaBuleiId,
} from '../canon/cbetaBulei';
import {
  DATABASE_CATALOG_LIST,
  getDatabaseMeta,
  normalizeDatabaseGroupId,
  resolveEntryDatabaseId,
  type DatabaseGroupId,
} from '../databases/databaseCatalog';
import {
  hasEntryCompleteOriginalSanskrit,
  isClassicalChineseOnlyEntry,
} from '../provenance/fieldProvenance';
import { devanagariToSlp1, siddhamUnicodeToSlp1, slp1ToIast } from '../transliterator';
import { foldCjkPhonetic, foldCjkVariant } from './cjkFold';
import {
  extractCanonicalIds,
  lookupCanonicalClustersForQuery,
  matchesClusterAgainstCanonItem,
  matchesClusterAgainstEntry,
  stripBuddhistGenreSuffix,
  type CompiledCanonicalCluster,
} from './canonicalConcordance';
import { InvertedGramIndex } from './invertedIndex';

export type SearchScope =
  | 'all'
  | 'dharani'
  | 'dharani-sanskrit'
  | 'dharani-phonetic'
  | 'sutra'
  | 'sutra-text'
  | 'sutra-title'
  | 'notes';

export type DharaniEntryKind = 'dharani-sanskrit' | 'dharani-phonetic' | 'sutra-only';

interface SeededCatalogEntryMeta {
  kind: DharaniEntryKind;
  contentChars: number;
  previewSnippet?: string;
  litVerseBlob?: string;
}

const ENTRY_KIND_CACHE = new WeakMap<DharaniEntry, DharaniEntryKind>();
const ENTRY_SEEDED_META = new WeakMap<DharaniEntry, SeededCatalogEntryMeta>();

/**
 * Seeds precomputed entry metadata from `catalog-index-v1.json.gz` for lightweight
 * catalog stubs before their full verse arrays are hydrated on demand.
 */
export function seedPrecomputedCatalogEntryMeta(
  entry: DharaniEntry,
  meta: SeededCatalogEntryMeta
): void {
  ENTRY_KIND_CACHE.set(entry, meta.kind);
  ENTRY_SEEDED_META.set(entry, meta);
}

export function classifyDharaniEntryKind(entry: DharaniEntry): DharaniEntryKind {
  const cached = ENTRY_KIND_CACHE.get(entry);
  if (cached) return cached;
  let kind: DharaniEntryKind;
  if (entry.verses.length === 0) kind = 'sutra-only';
  else if (hasEntryCompleteOriginalSanskrit(entry)) kind = 'dharani-sanskrit';
  else kind = 'dharani-phonetic';
  ENTRY_KIND_CACHE.set(entry, kind);
  return kind;
}

export interface SearchFilterOptions {
  query: string;
  categoryId: DharaniCategoryId | 'all';
  buleiId?: CbetaBuleiId | 'all';
  buleiSet?: Set<CbetaBuleiId>;
  scope?: SearchScope;
  onlyBookmarked: boolean;
  bookmarkedIds: Set<string>;
  sourceFilter: 'all' | 'global-12db' | 'cbeta-siddham' | 'gretil-sanskrit';
}

export interface SearchSuggestionItem {
  kind: 'canon-entry' | 'canon-scripture' | 'taisho-scripture' | 'global-12db-hit';
  entry?: DharaniEntry;
  canonItem?: CanonCatalogItem;
  taishoScriptureId?: string;
  targetTab?: ActiveWorkspaceTab;
  dbId?: DatabaseGroupId;
  dbLabelZh?: string;
  titleZh: string;
  taishoNo: string;
  matchTypeLabel: string;
  matchedVerseId?: string;
  matchedVerseIndex?: number;
  snippetPrimary: string;
  snippetSecondary: string;
}

export interface UnifiedDatabaseSearchHit {
  key: string;
  dbId: DatabaseGroupId;
  dbLabelZh: string;
  codeId: string;
  titleText: string;
  bylineText: string;
  snippets: string[];
  hitCount: number;
  score: number;
  kind: 'entry' | 'canon-scripture';
  entry?: DharaniEntry;
  canonItem?: CanonCatalogItem;
  matchedVerseIndex?: number;
  hasCompleteSanskrit: boolean;
}

export interface DatabaseGroupedSearchResult {
  allHits: UnifiedDatabaseSearchHit[];
  byDatabase: Map<DatabaseGroupId, UnifiedDatabaseSearchHit[]>;
  databaseCounts: Array<{ dbId: DatabaseGroupId; labelZh: string; shortLabelZh: string; count: number }>;
  totalCount: number;
  mode: 'literal' | 'phonetic';
  /** Canonical related terms automatically expanded (e.g. "楞严咒" -> ["首楞嚴", "大白傘蓋", "Sitātapatrā"]) */
  expandedTerms?: string[];
  /** Extra phrases for clean title/snippet highlighting on expanded canonical hits */
  highlightTerms?: string[];
}

export interface ScopedEntryHit {
  entry: DharaniEntry;
  kind: DharaniEntryKind;
  buleiId: CbetaBuleiId;
  hitCount: number;
  matchedSnippets: string[];
  matchedVerseIndex?: number;
  score: number;
}

export interface DharaniNoteSearchHit {
  entry: DharaniEntry;
  buleiId: CbetaBuleiId;
  noteSourceLabel: string;
  snippet: string;
}

const DB_BADGE_MAP: Record<string, { labelZh: string; tab: ActiveWorkspaceTab }> = {
  db1_fangshan: { labelZh: 'DB1 · 房山石经', tab: 'interlinear' },
  db2_taisho_ext: { labelZh: 'DB2 · 大正藏悉昙与古译', tab: 'interlinear' },
  db3_dsbc_gretil: { labelZh: 'DB3 · 尼泊尔 DSBC 梵典', tab: 'hub' },
  db4_84000: { labelZh: 'DB4 · 84000 藏文大藏经', tab: 'hub' },
  db5_buddhanexus: { labelZh: 'DB5 · BuddhaNexus 分词梵本', tab: 'concordance' },
  db6_sarit: { labelZh: 'DB6 · SARIT 印度学密续', tab: 'hub' },
  db7_cudl_hidas: { labelZh: 'DB7 · 剑桥 CUDL 贝叶经', tab: 'cudl' },
  db8_polyglotta: { labelZh: 'DB8 · 奥斯陆四语对勘', tab: 'concordance' },
  db9_rkts: { labelZh: 'DB9 · 维也纳 rKTs 德格版', tab: 'hub' },
  db10_all_nibs: { labelZh: 'DB10 · ALL-NIBS 尼瓦尔写本', tab: 'hub' },
  db11_idp_dunhuang: { labelZh: 'DB11 · 敦煌 / IDP 西域写卷', tab: 'hub' },
  db11_idp_cetom: { labelZh: 'DB11 · 敦煌 / IDP 西域写卷', tab: 'hub' },
  db12_muktabodha_ochs: { labelZh: 'DB12 · 牛津 OCHS / DHARMA', tab: 'phonetics-academy' },
  db12_ochs_muktabodha: { labelZh: 'DB12 · 牛津 OCHS / DHARMA', tab: 'phonetics-academy' },
  db13_jp_mikkyo_siddham: { labelZh: 'DB13 · 日本密教与大正全藏悉昙', tab: 'hub' },
  db14_utokyo_skt: { labelZh: 'DB14 · 东京大学梵文写本库', tab: 'hub' },
  db15_shingon_visiblemantra: { labelZh: 'DB15 · 日本真言宗悉昙与 Visible Mantra', tab: 'hub' },
  db16_sanskrit_tantra_ext: { labelZh: 'DB16 · 国际梵本密续·成就法扩充库', tab: 'hub' },
  db17_sadhanamala: { labelZh: 'DB17 · 成就法鬘 312 法全集', tab: 'hub' },
  db18_ngmcp: { labelZh: 'DB18 · 尼泊尔-德国 NGMCP 写本库', tab: 'hub' },
  db19_titus_cetom: { labelZh: 'DB19 · 法兰克福 TITUS 与 CEToM', tab: 'hub' },
  db20_sanskrit_lexicons: { labelZh: 'DB20 · 科隆梵典 / ITLR / DCS 词库', tab: 'phonetics-academy' },
  db21_gandhari: { labelZh: 'DB21 · 犍陀罗语早期佛典库', tab: 'hub' },
  db22_sanskritdocuments: { labelZh: 'DB22 · SanskritDocuments 佛教部', tab: 'hub' },
  db23_sat_iconography_hbg: { labelZh: 'DB23 · SAT 图像标注 / 法宝义林 / INBUDS', tab: 'hub' },
  db24_jp_iiif_manuscripts: { labelZh: 'DB24 · 日本国书 / 京大 / 东洋文库 / 龙谷', tab: 'hub' },
  db25_koryo_tripitaka: { labelZh: 'DB25 · 高丽大藏经（东国大学 KABC）', tab: 'hub' },
  db26_bdrc_openpecha: { labelZh: 'DB26 · BDRC / OpenPecha 丹珠尔与宁玛续', tab: 'hub' },
  db27_otdo_dunhuang: { labelZh: 'DB27 · OTDO 敦煌古藏文写卷库', tab: 'hub' },
  db28_lotsawa_house: { labelZh: 'DB28 · Lotsawa House 藏梵英平行库', tab: 'concordance' },
  db29_turfan_silkroad: { labelZh: 'DB29 · 丝路吐鲁番梵文写本残片（SHT）', tab: 'hub' },
  db30_suttacentral_paritta: { labelZh: 'DB30 · SuttaCentral 巴利护卫经全集', tab: 'hub' },
};

const HAS_NON_ASCII_RE = /[^\x00-\x7f]/;
const NEEDS_NFKC_RE = /[\uFF00-\uFFEF\uF900-\uFAFF\u2000-\u2FFF\u3100-\u33FF]/;
const NEEDS_DIACRITIC_STRIP_RE = /[\u00C0-\u024F\u1E00-\u1EFF\u0300-\u036F]/;
const HAS_BRACKET_OPEN_RE = /[(（[【〔〈<]/;
const BRACKET_HAN_RE = /[(（[【〔〈<][\u3400-\u9FFF\uF900-\uFAFF]{1,4}[)）\]】〕〉>]/g;
const HAN_SPACE_HAN_RE = /(?<=[\u3400-\u9FFF])\s+(?=[\u3400-\u9FFF])/g;
const HAS_HAN_RE = /[\u3400-\u9FFF\uF900-\uFAFF]|\p{Script=Han}/u;
const HAS_ASCII_LOWER_RE = /[a-z]/;
const DOUBLE_ASCII_RE = /([a-z])\1+/g;
const DEVANAGARI_RE = /[\u0900-\u097F]/;
const SIDDHAM_RE = /[\u{11580}-\u{115FF}]/u;

function normalizeLatinOnlyText(raw: string): string {
  if (!raw) return '';
  let s = NEEDS_DIACRITIC_STRIP_RE.test(raw)
    ? raw.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
    : raw.toLowerCase();
  if (s.indexOf('sh') >= 0) s = s.replace(/sh/g, 's');
  if (s.indexOf('w') >= 0) s = s.replace(/w/g, 'v');
  if (s.indexOf('ee') >= 0) s = s.replace(/ee/g, 'i');
  if (s.indexOf('oo') >= 0) s = s.replace(/oo/g, 'u');
  return s.replace(DOUBLE_ASCII_RE, '$1');
}

function precleanCommon(raw: string): string {
  if (!raw) return '';
  let s = raw;
  const hasNonAscii = HAS_NON_ASCII_RE.test(s);
  if (hasNonAscii) {
    if (NEEDS_NFKC_RE.test(s)) s = s.normalize('NFKC');
    if (NEEDS_DIACRITIC_STRIP_RE.test(s)) {
      s = s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
    } else {
      s = s.toLowerCase();
    }
    if (HAS_BRACKET_OPEN_RE.test(s)) s = s.replace(BRACKET_HAN_RE, '');
    if (s.indexOf('\u3000') >= 0) s = s.replace(/\u3000/g, ' ');
    if (HAS_HAN_RE.test(s) && /\s/.test(s)) s = s.replace(HAN_SPACE_HAN_RE, '');
  } else {
    s = s.toLowerCase();
  }
  if (HAS_ASCII_LOWER_RE.test(s)) {
    if (s.indexOf('sh') >= 0) s = s.replace(/sh/g, 's');
    if (s.indexOf('w') >= 0) s = s.replace(/w/g, 'v');
    if (s.indexOf('ee') >= 0) s = s.replace(/ee/g, 'i');
    if (s.indexOf('oo') >= 0) s = s.replace(/oo/g, 'u');
    s = s.replace(DOUBLE_ASCII_RE, '$1');
  }
  return s;
}

function precleanSearchInput(input: string): string {
  if (!input) return '';
  let raw = input.indexOf('₍') >= 0 || input.indexOf('₎') >= 0 ? input.replace(/[₍₎]/g, '') : input;
  if (DEVANAGARI_RE.test(raw)) {
    try {
      raw += ' ' + slp1ToIast(devanagariToSlp1(raw));
    } catch {
      // keep raw
    }
  }
  if (SIDDHAM_RE.test(raw)) {
    try {
      raw += ' ' + slp1ToIast(siddhamUnicodeToSlp1(raw));
    } catch {
      // keep raw
    }
  }
  return precleanCommon(raw);
}

/**
 * Fast corpus-document normalizer: skips Devanagari/Siddhaṃ -> SLP1 -> IAST transcoding
 * because indexed corpus entries already include `v.iast` alongside original Indic glyphs,
 * while user queries in Devanagari/Siddhaṃ are transcoded via `precleanSearchInput`.
 */
export function normalizeIndexedLiteralText(input: string): string {
  if (!input) return '';
  const stripped =
    input.indexOf('₍') >= 0 || input.indexOf('₎') >= 0 ? input.replace(/[₍₎]/g, '') : input;
  const cleaned = precleanCommon(stripped);
  return HAS_NON_ASCII_RE.test(cleaned) ? foldCjkVariant(cleaned) : cleaned;
}

export function normalizeLiteralSearchText(input: string): string {
  const cleaned = precleanSearchInput(input);
  return HAS_NON_ASCII_RE.test(cleaned) ? foldCjkVariant(cleaned) : cleaned;
}

export function normalizeSearchText(input: string): string {
  const cleaned = precleanSearchInput(input);
  return HAS_NON_ASCII_RE.test(cleaned) ? foldCjkPhonetic(cleaned) : cleaned;
}

/**
 * Tokenizes a user search query BEFORE Han-space collapsing so Google-style multi-keyword
 * queries like "房山石经 大白伞盖" stay 2 distinct AND-tokens ["房山石经", "大白伞盖"]!
 */
function parseUserQueryLiteral(trimmed: string): { q: string; tokens: string[] } {
  const rawParts = trimmed.split(/[\s\u3000]+/).filter(Boolean);
  if (rawParts.length <= 1) {
    const q = normalizeLiteralSearchText(trimmed).replace(/\s+/g, ' ').trim();
    return { q, tokens: q ? q.split(/\s+/).filter(Boolean) : [] };
  }
  const tokens: string[] = [];
  for (const part of rawParts) {
    const normPart = normalizeLiteralSearchText(part).replace(/\s+/g, ' ').trim();
    if (!normPart) continue;
    for (const sub of normPart.split(/\s+/)) {
      if (sub) tokens.push(sub);
    }
  }
  return { q: tokens.join(' '), tokens };
}

function parseUserQueryPhonetic(trimmed: string): { q: string; tokens: string[] } {
  const rawParts = trimmed.split(/[\s\u3000]+/).filter(Boolean);
  if (rawParts.length <= 1) {
    const q = normalizeSearchText(trimmed).replace(/\s+/g, ' ').trim();
    return { q, tokens: q ? q.split(/\s+/).filter(Boolean) : [] };
  }
  const tokens: string[] = [];
  for (const part of rawParts) {
    const normPart = normalizeSearchText(part).replace(/\s+/g, ' ').trim();
    if (!normPart) continue;
    for (const sub of normPart.split(/\s+/)) {
      if (sub) tokens.push(sub);
    }
  }
  return { q: tokens.join(' '), tokens };
}

export function relaxedCjkQueries(normQuery: string): string[] {
  const chars = Array.from(normQuery);
  if (chars.length < 3 || !chars.every((c) => HAS_HAN_RE.test(c))) return [];
  const out: string[] = [];
  for (let n = chars.length - 1; n >= 2; n--) out.push(chars.slice(0, n).join(''));
  return out;
}

/**
 * Memory-lean literal search doc: avoids 3x string duplication (`litCore` / `litFull`)
 * by matching directly against the 5 compact field strings!
 */
interface IndexedLiteralDoc {
  entryId: string;
  dbId: DatabaseGroupId;
  litTitle: string;
  litDbAndNo: string;
  litDeity: string;
  litNotes: string;
  litVerseBlob: string;
  canonIds: Set<string>;
  hasSubstantiveContent: boolean;
  contentChars: number;
  litVerses?: string[];
  phonTitle?: string;
  phonDbAndNo?: string;
  phonDeity?: string;
  phonVerseBlob?: string;
  phonVerses?: string[];
}

interface IndexedCanonItem {
  raw: CanonCatalogItem;
  litTitle: string;
  litHay: string;
  phonTitle?: string;
  phonHay?: string;
  normId: string;
  shortAliases: string[];
}

const ENTRY_INDEX_CACHE = new WeakMap<DharaniEntry, IndexedLiteralDoc>();
const CANON_ITEM_INDEX_CACHE = new WeakMap<CanonCatalogItem, IndexedCanonItem>();
const CANON_LIST_MAPPED_CACHE = new WeakMap<CanonCatalogItem[], IndexedCanonItem[]>();

const CANON_COLLECTION_SEARCH_TAGS: Record<string, string> = {
  T: 'cbeta 藏经 大正藏 大藏经',
  X: 'cbeta 藏经 续藏 卍续藏',
  J: 'cbeta 藏经 嘉兴藏',
  F: 'cbeta 藏经 房山石经',
  K: 'cbeta 藏经 高丽大藏经',
  L: 'cbeta 藏经 乾隆大藏经 龙藏',
  N: 'cbeta 藏经 南传大藏经',
  A: 'cbeta 藏经 赵城金藏',
};

function getIndexedCanonItem(raw: CanonCatalogItem): IndexedCanonItem {
  const cached = CANON_ITEM_INDEX_CACHE.get(raw);
  if (cached) return cached;
  const normId = raw.id.toLowerCase();
  const paddedNum = raw.id.replace(/^[A-Z]+\d+n/i, '').toLowerCase();
  const shortNum = paddedNum.replace(/^0+/, '') || paddedNum;
  const colLower = (raw.collection || '').toLowerCase();
  const shortAliases = colLower ? Array.from(new Set([`${colLower}${paddedNum}`, `${colLower}${shortNum}`])) : [];
  const litTitle = normalizeLiteralSearchText(raw.title);
  const litByline = normalizeLiteralSearchText(raw.byline || '');
  const colTags = normalizeLiteralSearchText(CANON_COLLECTION_SEARCH_TAGS[raw.collection] || 'cbeta 藏经');
  const item: IndexedCanonItem = {
    raw,
    normId,
    shortAliases,
    litTitle,
    litHay: `${normId} ${shortAliases.join(' ')} ${shortNum} ${litTitle} ${litByline} ${colTags}`,
  };
  CANON_ITEM_INDEX_CACHE.set(raw, item);
  return item;
}

function getMappedCanonList(canonCatalog: CanonCatalogItem[]): IndexedCanonItem[] {
  const cached = CANON_LIST_MAPPED_CACHE.get(canonCatalog);
  if (cached) return cached;
  const mapped = canonCatalog.map(getIndexedCanonItem);
  CANON_LIST_MAPPED_CACHE.set(canonCatalog, mapped);
  return mapped;
}

export interface PrebuiltEntrySearchRecord {
  id: string;
  t: string;
  d: string;
  m: string;
  v: string[];
}

export interface Specialized12DbSearchRecord {
  id: string;
  dbId: string;
  databaseNumber: number;
  title: string;
  subtitle: string;
  sanskritIast?: string;
  chineseText?: string;
  tibetanText?: string;
  snippet: string;
  canonicalRefs?: string[];
  normHay: string;
}

export interface CloudSearchIndexPayload {
  version?: string;
  entries?: PrebuiltEntrySearchRecord[];
  specialized12DbRecords?: Specialized12DbSearchRecord[];
}

type TaishoIndexedEntry = TaishoMikkyoFileEntry & { normHay?: string; litHay?: string };

let loadedTaishoIndex: TaishoIndexedEntry[] = [];
let loadedSpecialized12DbRecords: Specialized12DbSearchRecord[] = [];
let loadedCanonCatalogIndex: IndexedCanonItem[] = [];
let taishoIndexGeneration = 0;
let spec12Generation = 0;

interface CompiledTaishoSearchIndex {
  items: TaishoIndexedEntry[];
  litTitles: string[];
  litIndex: InvertedGramIndex;
  byNormId: Map<string, number[]>;
  phonIndex: InvertedGramIndex | null;
}

let compiledTaishoSearchIndex: CompiledTaishoSearchIndex | null = null;

interface CompiledSpec12SearchIndex {
  records: Specialized12DbSearchRecord[];
  litIndex: InvertedGramIndex;
}

let compiledSpec12SearchIndex: CompiledSpec12SearchIndex | null = null;

function clearQueryCaches(): void {
  SEARCH_ALL_LRU.clear();
  SUGGESTIONS_LRU.clear();
}

export function hydrateCloudSearchIndex(payload: CloudSearchIndexPayload): void {
  if (Array.isArray(payload.specialized12DbRecords)) {
    loadedSpecialized12DbRecords = payload.specialized12DbRecords;
    compiledSpec12SearchIndex = null;
    spec12Generation += 1;
    clearQueryCaches();
  }
}

export function hydrateTaishoSearchIndex(items: TaishoIndexedEntry[]): void {
  if (Array.isArray(items)) {
    loadedTaishoIndex = items;
    compiledTaishoSearchIndex = null;
    taishoIndexGeneration += 1;
    clearQueryCaches();
  }
}

export function hydrateCanonCatalogForSearch(items: CanonCatalogItem[]): void {
  if (!Array.isArray(items) || items.length === 0) return;
  loadedCanonCatalogIndex = getMappedCanonList(items);
  clearQueryCaches();
}

function getCanonPhon(item: IndexedCanonItem): { phonTitle: string; phonHay: string } {
  if (item.phonHay === undefined || item.phonTitle === undefined) {
    const shortNum = item.raw.id.replace(/^[A-Z]+\d+n0*/i, '').toLowerCase();
    item.phonTitle = normalizeSearchText(item.raw.title);
    const phonByline = normalizeSearchText(item.raw.byline || '');
    item.phonHay = `${item.normId} ${shortNum} ${item.phonTitle} ${phonByline}`;
  }
  return { phonTitle: item.phonTitle, phonHay: item.phonHay };
}

function getOwnVerseString(
  v: DharaniEntry['verses'][number],
  prop: 'classicalTranslitZh' | 'modernPhoneticZh' | 'meaningZh'
): string {
  const desc = Object.getOwnPropertyDescriptor(v, prop);
  if (desc && 'value' in desc && typeof desc.value === 'string') {
    return desc.value;
  }
  return '';
}

function getRawVerseTextForIndex(v: DharaniEntry['verses'][number], chineseOnly: boolean): string {
  const classicalStr = getOwnVerseString(v, 'classicalTranslitZh');
  if (chineseOnly) {
    return `${classicalStr} ${v.tangNoteZh || ''}`;
  }
  const modernStr = getOwnVerseString(v, 'modernPhoneticZh');
  const meaningStr = getOwnVerseString(v, 'meaningZh');
  return `${v.iast} ${v.siddhamOriginal || ''} ${v.devanagariOriginal || ''} ${v.diplomaticOriginal || ''} ${classicalStr} ${modernStr} ${meaningStr}`;
}

function getIndexedEntryDoc(entry: DharaniEntry): IndexedLiteralDoc {
  const cached = ENTRY_INDEX_CACHE.get(entry);
  if (cached) return cached;

  const dbId = resolveEntryDatabaseId(entry);
  const dbMeta = getDatabaseMeta(dbId);
  const chineseOnly = isClassicalChineseOnlyEntry(entry);
  const seeded = ENTRY_SEEDED_META.get(entry);

  const sktTitle = chineseOnly ? '' : entry.titleSanskritIast || '';
  const compactSktTitle =
    sktTitle &&
    /(?:^|\s)[a-zāīūṛṝḷḹēōṃḥṅñṭḍṇśṣ]{1,3}\s+[a-zāīūṛṝḷḹēōṃḥṅñṭḍṇśṣ]{1,3}\s+[a-zāīūṛṝḷḹēōṃḥṅñṭḍṇśṣ]{1,3}(?:\s|$)/i.test(
      sktTitle
    )
      ? sktTitle.replace(/\s+/g, '')
      : '';
  const rawTitle = `${entry.titleZh} ${sktTitle} ${compactSktTitle} ${entry.titleEnglish}`;
  const rawDbAndNo = `${dbMeta.labelZh} ${dbMeta.shortLabelZh} ${entry.taishoNo} ${entry.provenance.cbetaId || ''} ${entry.provenance.gretilFile || ''} ${entry.provenance.databaseId || ''} ${entry.provenance.databaseBadgeZh || ''}`;
  const rawDeity = `${entry.deityZh} ${entry.translatorZh} ${entry.sutraSourceZh}`;
  const rawNotes = `${entry.provenance.manuscriptNotesZh || ''} ${entry.provenance.editionCitation || ''}`;

  let contentChars = seeded ? seeded.contentChars : 0;
  let litVerseBlob = seeded?.litVerseBlob || '';

  if (entry.verses.length > 0) {
    contentChars = 0;
    const latinChunks: string[] = [];
    const zhChunks: string[] = [];
    for (let i = 0; i < entry.verses.length; i++) {
      const v = entry.verses[i];
      const classicalStr = getOwnVerseString(v, 'classicalTranslitZh');
      if (chineseOnly) {
        if (classicalStr) zhChunks.push(classicalStr);
        if (v.tangNoteZh) zhChunks.push(v.tangNoteZh);
        contentChars += classicalStr.replace(/[（(][^）)]*[）)]|[｜|\s]/g, '').length;
      } else {
        if (v.iast) latinChunks.push(v.iast);
        if (v.siddhamOriginal) zhChunks.push(v.siddhamOriginal);
        if (v.devanagariOriginal) zhChunks.push(v.devanagariOriginal);
        if (v.diplomaticOriginal) latinChunks.push(v.diplomaticOriginal);
        if (classicalStr) zhChunks.push(classicalStr);
        const modernStr = getOwnVerseString(v, 'modernPhoneticZh');
        if (modernStr) zhChunks.push(modernStr);
        const meaningStr = getOwnVerseString(v, 'meaningZh');
        if (meaningStr) zhChunks.push(meaningStr);
        const primaryText = (v.iast || v.diplomaticOriginal || classicalStr).replace(/\s+/g, '');
        contentChars += primaryText.length;
      }
    }
    const rawLatinJoined = latinChunks.length > 0 ? latinChunks.join(' ') : '';
    const normLatin = rawLatinJoined
      ? HAS_HAN_RE.test(rawLatinJoined)
        ? normalizeIndexedLiteralText(rawLatinJoined)
        : normalizeLatinOnlyText(rawLatinJoined)
      : '';
    const normZh = zhChunks.length > 0 ? normalizeIndexedLiteralText(zhChunks.join(' ')) : '';
    litVerseBlob = normLatin && normZh ? `${normLatin} ${normZh}` : normLatin || normZh;
  }

  const litTitle = normalizeIndexedLiteralText(rawTitle);
  const litDbAndNo = normalizeIndexedLiteralText(rawDbAndNo);
  const litDeity = normalizeIndexedLiteralText(rawDeity);
  const litNotes = normalizeIndexedLiteralText(rawNotes);
  const canonIds = extractCanonicalIds(entry.taishoNo, entry.provenance.cbetaId);
  const hasSubstantiveContent = entry.verses.length > 0 || contentChars >= 12;

  const doc: IndexedLiteralDoc = {
    entryId: entry.id,
    dbId,
    litTitle,
    litDbAndNo,
    litDeity,
    litNotes,
    litVerseBlob,
    canonIds,
    hasSubstantiveContent,
    contentChars,
  };
  ENTRY_INDEX_CACHE.set(entry, doc);
  return doc;
}

function ensureLitVerses(entry: DharaniEntry, doc: IndexedLiteralDoc): string[] {
  if (!doc.litVerses) {
    const chineseOnly = isClassicalChineseOnlyEntry(entry);
    doc.litVerses = entry.verses.map((v) =>
      normalizeIndexedLiteralText(getRawVerseTextForIndex(v, chineseOnly))
    );
  }
  return doc.litVerses;
}

function ensurePhonDoc(doc: IndexedLiteralDoc): {
  phonTitle: string;
  phonDbAndNo: string;
  phonDeity: string;
  phonVerseBlob: string;
} {
  if (doc.phonVerseBlob === undefined) {
    doc.phonTitle = HAS_HAN_RE.test(doc.litTitle) ? foldCjkPhonetic(doc.litTitle) : doc.litTitle;
    doc.phonDbAndNo = HAS_HAN_RE.test(doc.litDbAndNo) ? foldCjkPhonetic(doc.litDbAndNo) : doc.litDbAndNo;
    doc.phonDeity = HAS_HAN_RE.test(doc.litDeity) ? foldCjkPhonetic(doc.litDeity) : doc.litDeity;
    doc.phonVerseBlob = HAS_HAN_RE.test(doc.litVerseBlob)
      ? foldCjkPhonetic(doc.litVerseBlob)
      : doc.litVerseBlob;
  }
  return {
    phonTitle: doc.phonTitle!,
    phonDbAndNo: doc.phonDbAndNo!,
    phonDeity: doc.phonDeity!,
    phonVerseBlob: doc.phonVerseBlob,
  };
}

function ensurePhonVerses(entry: DharaniEntry, doc: IndexedLiteralDoc): string[] {
  if (!doc.phonVerses) {
    const litV = ensureLitVerses(entry, doc);
    doc.phonVerses = litV.map((s) => foldCjkPhonetic(s));
  }
  return doc.phonVerses;
}

function matchesHay(hay: string, q: string, tokens: string[]): boolean {
  if (!q) return true;
  if (hay.includes(q)) return true;
  return tokens.length > 1 && tokens.every((tk) => hay.includes(tk));
}

function matchesDocCore(doc: IndexedLiteralDoc, q: string, tokens: string[]): boolean {
  if (!q) return true;
  if (tokens.length <= 1) {
    return (
      doc.litTitle.includes(q) ||
      doc.litDbAndNo.includes(q) ||
      doc.litDeity.includes(q) ||
      doc.litVerseBlob.includes(q)
    );
  }
  for (let i = 0; i < tokens.length; i++) {
    const tk = tokens[i];
    if (
      !doc.litTitle.includes(tk) &&
      !doc.litDbAndNo.includes(tk) &&
      !doc.litDeity.includes(tk) &&
      !doc.litVerseBlob.includes(tk)
    ) {
      return false;
    }
  }
  return true;
}

function matchesDocFull(doc: IndexedLiteralDoc, q: string, tokens: string[]): boolean {
  if (!q) return true;
  if (tokens.length <= 1) {
    return (
      doc.litTitle.includes(q) ||
      doc.litDbAndNo.includes(q) ||
      doc.litDeity.includes(q) ||
      doc.litVerseBlob.includes(q) ||
      doc.litNotes.includes(q)
    );
  }
  for (let i = 0; i < tokens.length; i++) {
    const tk = tokens[i];
    if (
      !doc.litTitle.includes(tk) &&
      !doc.litDbAndNo.includes(tk) &&
      !doc.litDeity.includes(tk) &&
      !doc.litVerseBlob.includes(tk) &&
      !doc.litNotes.includes(tk)
    ) {
      return false;
    }
  }
  return true;
}

function matchesPhonDoc(
  p: { phonTitle: string; phonDbAndNo: string; phonDeity: string; phonVerseBlob: string },
  q: string,
  tokens: string[]
): boolean {
  if (!q) return true;
  if (tokens.length <= 1) {
    return (
      p.phonTitle.includes(q) ||
      p.phonDbAndNo.includes(q) ||
      p.phonDeity.includes(q) ||
      p.phonVerseBlob.includes(q)
    );
  }
  for (let i = 0; i < tokens.length; i++) {
    const tk = tokens[i];
    if (
      !p.phonTitle.includes(tk) &&
      !p.phonDbAndNo.includes(tk) &&
      !p.phonDeity.includes(tk) &&
      !p.phonVerseBlob.includes(tk)
    ) {
      return false;
    }
  }
  return true;
}

// ============================================================================
// Integer-Keyed Inverted Indexes for Entries, Canon Catalog, Taishō & 12DB
// ============================================================================

interface CompiledEntryPoolIndex {
  entries: DharaniEntry[];
  docs: IndexedLiteralDoc[];
  litIndex: InvertedGramIndex | null;
  overflowVerseIndices: number[];
  entryIdxById: Map<string, number>;
  byCanonId: Map<string, number[]>;
  phonIndex: InvertedGramIndex | null;
  phonOverflowIndices: number[];
}

const ENTRY_POOL_INDEX_CACHE = new WeakMap<DharaniEntry[], CompiledEntryPoolIndex>();
const INVERTED_INDEX_MIN_ENTRIES = 2000;
const INVERTED_INDEX_VERSE_CAP = 16384;

function getOrBuildEntryPoolIndex(entries: DharaniEntry[]): CompiledEntryPoolIndex {
  const cached = ENTRY_POOL_INDEX_CACHE.get(entries);
  if (cached) return cached;

  const n = entries.length;
  const docs: IndexedLiteralDoc[] = new Array(n);
  const useIndex = n >= INVERTED_INDEX_MIN_ENTRIES;
  const litIndex = useIndex ? new InvertedGramIndex(n) : null;
  const overflowVerseIndices: number[] = [];
  const entryIdxById = new Map<string, number>();
  const byCanonId = new Map<string, number[]>();

  for (let i = 0; i < n; i++) {
    const entry = entries[i];
    const doc = getIndexedEntryDoc(entry);
    docs[i] = doc;
    entryIdxById.set(entry.id, i);

    if (litIndex) {
      litIndex.addText(i, doc.litTitle);
      litIndex.addText(i, doc.litDbAndNo);
      litIndex.addText(i, doc.litDeity);
      if (doc.litVerseBlob.length > INVERTED_INDEX_VERSE_CAP) {
        litIndex.addText(i, doc.litVerseBlob.slice(0, INVERTED_INDEX_VERSE_CAP));
        overflowVerseIndices.push(i);
      } else if (doc.litVerseBlob.length > 0) {
        litIndex.addText(i, doc.litVerseBlob);
      }
      if (doc.litNotes.length > 0) {
        litIndex.addText(i, doc.litNotes);
      }
    }

    if (useIndex) {
      for (const cid of doc.canonIds) {
        let arr = byCanonId.get(cid);
        if (!arr) {
          arr = [i];
          byCanonId.set(cid, arr);
        } else if (arr[arr.length - 1] !== i) {
          arr.push(i);
        }
        const base = cid.replace(/[a-z]$/, '');
        if (base && base !== cid) {
          let barr = byCanonId.get(base);
          if (!barr) {
            barr = [i];
            byCanonId.set(base, barr);
          } else if (barr[barr.length - 1] !== i) {
            barr.push(i);
          }
        }
      }
    }
  }

  const built: CompiledEntryPoolIndex = {
    entries,
    docs,
    litIndex,
    overflowVerseIndices,
    entryIdxById,
    byCanonId,
    phonIndex: null,
    phonOverflowIndices: [],
  };
  ENTRY_POOL_INDEX_CACHE.set(entries, built);
  return built;
}

function ensureEntryPhonIndex(pool: CompiledEntryPoolIndex): InvertedGramIndex {
  if (pool.phonIndex) return pool.phonIndex;
  const n = pool.docs.length;
  const phonIndex = new InvertedGramIndex(n, 1000);
  const phonOverflow: number[] = [];
  for (let i = 0; i < n; i++) {
    const p = ensurePhonDoc(pool.docs[i]);
    if (HAS_HAN_RE.test(p.phonTitle)) phonIndex.addText(i, p.phonTitle);
    if (HAS_HAN_RE.test(p.phonDbAndNo)) phonIndex.addText(i, p.phonDbAndNo);
    if (HAS_HAN_RE.test(p.phonDeity)) phonIndex.addText(i, p.phonDeity);
    if (HAS_HAN_RE.test(p.phonVerseBlob)) {
      if (p.phonVerseBlob.length > INVERTED_INDEX_VERSE_CAP) {
        phonIndex.addText(i, p.phonVerseBlob.slice(0, INVERTED_INDEX_VERSE_CAP));
        phonOverflow.push(i);
      } else {
        phonIndex.addText(i, p.phonVerseBlob);
      }
    }
  }
  pool.phonIndex = phonIndex;
  pool.phonOverflowIndices = phonOverflow;
  return phonIndex;
}

interface CompiledCanonPoolIndex {
  items: IndexedCanonItem[];
  litIndex: InvertedGramIndex;
  byCanonId: Map<string, number[]>;
  phonIndex: InvertedGramIndex | null;
}

const CANON_POOL_INDEX_CACHE = new WeakMap<IndexedCanonItem[], CompiledCanonPoolIndex>();

function getOrBuildCanonPoolIndex(items: IndexedCanonItem[]): CompiledCanonPoolIndex {
  const cached = CANON_POOL_INDEX_CACHE.get(items);
  if (cached) return cached;

  const n = items.length;
  const litIndex = new InvertedGramIndex(n);
  const byCanonId = new Map<string, number[]>();

  for (let i = 0; i < n; i++) {
    const c = items[i];
    litIndex.addText(i, c.litHay);
    let arr = byCanonId.get(c.normId);
    if (!arr) byCanonId.set(c.normId, [i]);
    else if (arr[arr.length - 1] !== i) arr.push(i);
    const base = c.normId.replace(/[a-z]$/, '');
    if (base && base !== c.normId) {
      let barr = byCanonId.get(base);
      if (!barr) byCanonId.set(base, [i]);
      else if (barr[barr.length - 1] !== i) barr.push(i);
    }
  }

  const built: CompiledCanonPoolIndex = {
    items,
    litIndex,
    byCanonId,
    phonIndex: null,
  };
  CANON_POOL_INDEX_CACHE.set(items, built);
  return built;
}

function ensureCanonPhonIndex(pool: CompiledCanonPoolIndex): InvertedGramIndex {
  if (pool.phonIndex) return pool.phonIndex;
  const n = pool.items.length;
  const phonIndex = new InvertedGramIndex(n);
  for (let i = 0; i < n; i++) {
    const p = getCanonPhon(pool.items[i]);
    phonIndex.addText(i, p.phonHay);
  }
  pool.phonIndex = phonIndex;
  return phonIndex;
}

function taishoLitHay(ts: TaishoIndexedEntry): string {
  if (!ts.litHay) {
    ts.litHay = normalizeLiteralSearchText(
      `${ts.id} ${ts.titleZh} ${ts.titleTrad} ${ts.translator} ${(ts.blockTitles || []).join(' ')} ${ts.sampleDharanis.join(' ')}`
    );
  }
  return ts.litHay;
}

function taishoPhonHay(ts: TaishoIndexedEntry): string {
  if (!ts.normHay) {
    ts.normHay = normalizeSearchText(
      `${ts.id} ${ts.titleZh} ${ts.titleTrad} ${ts.translator} ${(ts.blockTitles || []).join(' ')} ${ts.sampleDharanis.join(' ')}`
    );
  }
  return ts.normHay;
}

function getOrBuildTaishoSearchIndex(): CompiledTaishoSearchIndex {
  if (compiledTaishoSearchIndex && compiledTaishoSearchIndex.items === loadedTaishoIndex) {
    return compiledTaishoSearchIndex;
  }
  const items = loadedTaishoIndex;
  const n = items.length;
  const litIndex = new InvertedGramIndex(n);
  const litTitles: string[] = new Array(n);
  const byNormId = new Map<string, number[]>();

  for (let i = 0; i < n; i++) {
    const ts = items[i];
    litIndex.addText(i, taishoLitHay(ts));
    litTitles[i] = normalizeLiteralSearchText(`${ts.titleZh} ${ts.titleTrad || ''}`);
    const nid = ts.id.toLowerCase();
    const arr = byNormId.get(nid);
    if (arr) arr.push(i);
    else byNormId.set(nid, [i]);
    const base = nid.replace(/[a-z]$/, '');
    if (base && base !== nid) {
      const barr = byNormId.get(base);
      if (barr) barr.push(i);
      else byNormId.set(base, [i]);
    }
  }

  compiledTaishoSearchIndex = {
    items,
    litTitles,
    litIndex,
    byNormId,
    phonIndex: null,
  };
  return compiledTaishoSearchIndex;
}

function ensureTaishoPhonIndex(idx: CompiledTaishoSearchIndex): InvertedGramIndex {
  if (idx.phonIndex) return idx.phonIndex;
  const n = idx.items.length;
  const phonIndex = new InvertedGramIndex(n);
  for (let i = 0; i < n; i++) {
    phonIndex.addText(i, taishoPhonHay(idx.items[i]));
  }
  idx.phonIndex = phonIndex;
  return phonIndex;
}

function getOrBuildSpec12SearchIndex(): CompiledSpec12SearchIndex {
  if (compiledSpec12SearchIndex && compiledSpec12SearchIndex.records === loadedSpecialized12DbRecords) {
    return compiledSpec12SearchIndex;
  }
  const records = loadedSpecialized12DbRecords;
  const litIndex = new InvertedGramIndex(records.length);
  for (let i = 0; i < records.length; i++) {
    litIndex.addText(i, records[i].normHay);
  }
  compiledSpec12SearchIndex = { records, litIndex };
  return compiledSpec12SearchIndex;
}

/**
 * Lossless candidate index collector for a canonical cluster against `CompiledEntryPoolIndex`.
 * Returns `null` if any term is too short to index (caller scans all entries).
 */
function collectClusterEntryCandidates(
  cluster: CompiledCanonicalCluster,
  pool: CompiledEntryPoolIndex
): number[] | null {
  const litIndex = pool.litIndex;
  if (!litIndex) return null;
  const lists: number[][] = [];
  if (cluster.entryIdSet.size > 0) {
    const idHits: number[] = [];
    for (const eid of cluster.entryIdSet) {
      const idx = pool.entryIdxById.get(eid);
      if (idx !== undefined) idHits.push(idx);
    }
    if (idHits.length > 0) lists.push(idHits);
  }
  for (const cid of cluster.canonIdSet) {
    const arr = pool.byCanonId.get(cid);
    if (arr) lists.push(arr);
  }
  for (const base of cluster.canonBaseIdSet) {
    const arr = pool.byCanonId.get(base);
    if (arr) lists.push(arr);
  }
  for (let i = 0; i < cluster.zhTitleTerms.length; i++) {
    const cands = litIndex.querySubstring(cluster.zhTitleTerms[i]);
    if (cands === null) return null;
    if (cands.length > 0) lists.push(cands);
  }
  for (let i = 0; i < cluster.sktLongSubstrings.length; i++) {
    const cands = litIndex.querySubstring(cluster.sktLongSubstrings[i]);
    if (cands === null) return null;
    if (cands.length > 0) lists.push(cands);
  }
  for (let i = 0; i < cluster.sktShortTerms.length; i++) {
    const cands = litIndex.querySubstring(cluster.sktShortTerms[i]);
    if (cands === null) return null;
    if (cands.length > 0) lists.push(cands);
  }
  return litIndex.unionInto(lists);
}

function collectClusterCanonCandidates(
  cluster: CompiledCanonicalCluster,
  pool: CompiledCanonPoolIndex
): number[] | null {
  const lists: number[][] = [];
  for (const cid of cluster.canonIdSet) {
    const arr = pool.byCanonId.get(cid);
    if (arr) lists.push(arr);
  }
  for (const base of cluster.canonBaseIdSet) {
    const arr = pool.byCanonId.get(base);
    if (arr) lists.push(arr);
  }
  for (let i = 0; i < cluster.zhTitleTerms.length; i++) {
    const cands = pool.litIndex.querySubstring(cluster.zhTitleTerms[i]);
    if (cands === null) return null;
    if (cands.length > 0) lists.push(cands);
  }
  return pool.litIndex.unionInto(lists);
}

/**
 * Lossless candidate `entryIdx[]` for a `ResolvedQueryPlan`, or `null` when unconstrained.
 */
function getEntryCandidatesForPlan(
  pool: CompiledEntryPoolIndex,
  plan: ResolvedQueryPlan
): number[] | null {
  if (!plan.q || !pool.litIndex) return null;
  const litIndex = pool.litIndex;
  if (plan.mode === 'phonetic') {
    const phonIdx = ensureEntryPhonIndex(pool);
    const base = phonIdx.queryTokens(plan.q, plan.tokens);
    if (base === null) return null;
    const ov = pool.phonOverflowIndices;
    if (ov.length === 0) return base;
    const ovHits: number[] = [];
    for (let k = 0; k < ov.length; k++) {
      const idx = ov[k];
      if (matchesHay(ensurePhonDoc(pool.docs[idx]).phonVerseBlob, plan.q, plan.tokens)) {
        ovHits.push(idx);
      }
    }
    return ovHits.length > 0 ? phonIdx.unionInto([base, ovHits]) : base;
  }

  const unionParts: number[][] = [];
  const directCands = litIndex.queryTokens(plan.q, plan.tokens);
  if (directCands === null) return null;
  if (directCands.length > 0) unionParts.push(directCands);

  // Lossless check for long-verse entries (>512 chars) whose tail wasn't indexed in litIndex
  const ov = pool.overflowVerseIndices;
  if (ov.length > 0) {
    const ovHits: number[] = [];
    const docs = pool.docs;
    for (let k = 0; k < ov.length; k++) {
      const idx = ov[k];
      const doc = docs[idx];
      if (
        matchesHay(doc.litVerseBlob, plan.q, plan.tokens) ||
        (plan.relaxedLitStem !== null && doc.litVerseBlob.includes(plan.relaxedLitStem)) ||
        (plan.tokens.length > 1 && matchesDocCore(doc, plan.q, plan.tokens))
      ) {
        ovHits.push(idx);
      }
    }
    if (ovHits.length > 0) unionParts.push(ovHits);
  }

  if (plan.clusters.length > 0) {
    for (let i = 0; i < plan.clusters.length; i++) {
      const cCands = collectClusterEntryCandidates(plan.clusters[i], pool);
      if (cCands === null) return null;
      if (cCands.length > 0) unionParts.push(cCands);
    }
  } else if (plan.hasTokenClusters && plan.tokens.length > 1) {
    let intersected: number[] | null = null;
    for (let ti = 0; ti < plan.tokens.length; ti++) {
      const tkParts: number[][] = [];
      const litTk = litIndex.querySubstring(plan.tokens[ti]);
      if (litTk === null) {
        continue;
      }
      if (litTk.length > 0) tkParts.push(litTk);
      if (ov.length > 0) {
        const tk = plan.tokens[ti];
        const ovTk: number[] = [];
        for (let k = 0; k < ov.length; k++) {
          if (pool.docs[ov[k]].litVerseBlob.includes(tk)) ovTk.push(ov[k]);
        }
        if (ovTk.length > 0) tkParts.push(ovTk);
      }
      const tClusters = plan.tokenClusters[ti];
      if (tClusters && tClusters.length > 0) {
        let clusterUnconstrained = false;
        for (let ci = 0; ci < tClusters.length; ci++) {
          const cc = collectClusterEntryCandidates(tClusters[ci], pool);
          if (cc === null) {
            clusterUnconstrained = true;
            break;
          }
          if (cc.length > 0) tkParts.push(cc);
        }
        if (clusterUnconstrained) continue;
      }
      const tkUnion = litIndex.unionInto(tkParts);
      if (tkUnion.length === 0) {
        intersected = [];
        break;
      }
      intersected =
        intersected === null ? tkUnion : litIndex.intersectTwo(intersected, tkUnion);
      if (intersected.length === 0) break;
    }
    if (intersected === null) return null;
    if (intersected.length > 0) unionParts.push(intersected);
  }

  if (plan.relaxedLitStem) {
    const rCands = litIndex.querySubstring(plan.relaxedLitStem);
    if (rCands === null) return null;
    if (rCands.length > 0) unionParts.push(rCands);
  }

  return litIndex.unionInto(unionParts);
}

function getCanonCandidatesForPlan(
  pool: CompiledCanonPoolIndex,
  plan: ResolvedQueryPlan,
  rawLower: string
): number[] | null {
  if (!plan.q) return null;
  if (plan.mode === 'phonetic') {
    const phonIdx = ensureCanonPhonIndex(pool);
    return phonIdx.queryTokens(plan.q, plan.tokens);
  }

  const unionParts: number[][] = [];
  const directCands = pool.litIndex.queryTokens(plan.q, plan.tokens);
  if (directCands === null) return null;
  if (directCands.length > 0) unionParts.push(directCands);

  if (rawLower && rawLower !== plan.q) {
    const rawCands = pool.litIndex.querySubstring(rawLower);
    if (rawCands === null) return null;
    if (rawCands.length > 0) unionParts.push(rawCands);
  }

  if (plan.clusters.length > 0) {
    for (let i = 0; i < plan.clusters.length; i++) {
      const cc = collectClusterCanonCandidates(plan.clusters[i], pool);
      if (cc === null) return null;
      if (cc.length > 0) unionParts.push(cc);
    }
  } else if (plan.hasTokenClusters && plan.tokens.length > 1) {
    let intersected: number[] | null = null;
    for (let ti = 0; ti < plan.tokens.length; ti++) {
      const tkParts: number[][] = [];
      const litTk = pool.litIndex.querySubstring(plan.tokens[ti]);
      if (litTk === null) continue;
      if (litTk.length > 0) tkParts.push(litTk);
      const tClusters = plan.tokenClusters[ti];
      if (tClusters && tClusters.length > 0) {
        let unc = false;
        for (let ci = 0; ci < tClusters.length; ci++) {
          const cc = collectClusterCanonCandidates(tClusters[ci], pool);
          if (cc === null) {
            unc = true;
            break;
          }
          if (cc.length > 0) tkParts.push(cc);
        }
        if (unc) continue;
      }
      const tkUnion = pool.litIndex.unionInto(tkParts);
      if (tkUnion.length === 0) {
        intersected = [];
        break;
      }
      intersected =
        intersected === null ? tkUnion : pool.litIndex.intersectTwo(intersected, tkUnion);
      if (intersected.length === 0) break;
    }
    if (intersected === null) return null;
    if (intersected.length > 0) unionParts.push(intersected);
  }

  if (plan.relaxedLitStem) {
    const rCands = pool.litIndex.querySubstring(plan.relaxedLitStem);
    if (rCands === null) return null;
    if (rCands.length > 0) unionParts.push(rCands);
  }

  return pool.litIndex.unionInto(unionParts);
}

function getTaishoCandidatesForPlan(
  idx: CompiledTaishoSearchIndex,
  plan: ResolvedQueryPlan
): number[] | null {
  if (!plan.q) return null;
  if (plan.mode === 'phonetic') {
    const phonIdx = ensureTaishoPhonIndex(idx);
    return phonIdx.queryTokens(plan.q, plan.tokens);
  }
  const unionParts: number[][] = [];
  const direct = idx.litIndex.queryTokens(plan.q, plan.tokens);
  if (direct === null) return null;
  if (direct.length > 0) unionParts.push(direct);

  if (plan.clusters.length > 0) {
    for (let i = 0; i < plan.clusters.length; i++) {
      const cl = plan.clusters[i];
      for (const cid of cl.canonIdSet) {
        const arr = idx.byNormId.get(cid);
        if (arr) unionParts.push(arr);
      }
      for (const base of cl.canonBaseIdSet) {
        const arr = idx.byNormId.get(base);
        if (arr) unionParts.push(arr);
      }
      for (let k = 0; k < cl.zhTitleTerms.length; k++) {
        const cands = idx.litIndex.querySubstring(cl.zhTitleTerms[k]);
        if (cands === null) return null;
        if (cands.length > 0) unionParts.push(cands);
      }
    }
  }
  if (plan.relaxedLitStem) {
    const rCands = idx.litIndex.querySubstring(plan.relaxedLitStem);
    if (rCands === null) return null;
    if (rCands.length > 0) unionParts.push(rCands);
  }
  return idx.litIndex.unionInto(unionParts);
}

/**
 * Background non-blocking idle warmup of the lightweight literal index so the user's
 * very first search keystroke is instantaneous (0ms freeze). Skips already-warmed entries.
 */
let activeWarmupCancel: (() => void) | null = null;
const WARMED_ENTRIES_SET = new WeakSet<DharaniEntry>();

export function scheduleIdleSearchIndexWarmup(entries: DharaniEntry[]): void {
  if (typeof window === 'undefined' || entries.length === 0) return;
  if (activeWarmupCancel) {
    activeWarmupCancel();
    activeWarmupCancel = null;
  }

  let cursor = 0;
  let cancelled = false;
  let timerId: number | null = null;
  const CHUNK_SIZE = 320;

  const step = () => {
    if (cancelled) return;
    let processed = 0;
    while (cursor < entries.length && processed < CHUNK_SIZE) {
      const e = entries[cursor++];
      if (!WARMED_ENTRIES_SET.has(e)) {
        WARMED_ENTRIES_SET.add(e);
        if (!ENTRY_INDEX_CACHE.has(e)) {
          getIndexedEntryDoc(e);
          classifyDharaniEntryKind(e);
        }
        processed++;
      }
    }
    if (cursor < entries.length) {
      timerId = window.setTimeout(step, 24);
    }
  };

  timerId = window.setTimeout(step, 250);
  activeWarmupCancel = () => {
    cancelled = true;
    if (timerId !== null) window.clearTimeout(timerId);
  };
}

function tokensOf(q: string): string[] {
  return q.split(/\s+/).filter(Boolean);
}

interface ResolvedQueryPlan {
  mode: 'literal' | 'phonetic';
  q: string;
  tokens: string[];
  clusters: CompiledCanonicalCluster[];
  tokenClusters: CompiledCanonicalCluster[][];
  hasTokenClusters: boolean;
  relaxedLitStem: string | null;
  relaxedSuffixKind: 'dharani' | 'sutra' | 'ritual' | null;
  expandedTerms: string[];
  highlightTerms: string[];
}

interface EntryPlanMatch {
  directLiteral: boolean;
  noteOnly: boolean;
  clusterTier: 'exact-id' | 'title' | 'deity' | null;
  relaxedStemHit: 'title' | 'core' | null;
  phoneticMatch: boolean;
}

interface CanonPlanMatch {
  directLiteral: boolean;
  clusterTier: 'exact-id' | 'title' | null;
  relaxedStemHit: boolean;
  phoneticMatch: boolean;
}

const EMPTY_QUERY_PLAN: ResolvedQueryPlan = {
  mode: 'literal',
  q: '',
  tokens: [],
  clusters: [],
  tokenClusters: [],
  hasTokenClusters: false,
  relaxedLitStem: null,
  relaxedSuffixKind: null,
  expandedTerms: [],
  highlightTerms: [],
};

const TIER_RANK: Record<'exact-id' | 'title' | 'deity', number> = {
  'exact-id': 3,
  title: 2,
  deity: 1,
};

function bestEntryClusterTier(
  clusters: CompiledCanonicalCluster[],
  doc: IndexedLiteralDoc
): 'exact-id' | 'title' | 'deity' | null {
  let best: 'exact-id' | 'title' | 'deity' | null = null;
  for (let i = 0; i < clusters.length; i++) {
    const tier = matchesClusterAgainstEntry(clusters[i], doc);
    if (tier && (!best || TIER_RANK[tier] > TIER_RANK[best])) {
      best = tier;
      if (best === 'exact-id') break;
    }
  }
  return best;
}

function bestCanonClusterTier(
  clusters: CompiledCanonicalCluster[],
  item: IndexedCanonItem
): 'exact-id' | 'title' | null {
  let best: 'exact-id' | 'title' | null = null;
  for (let i = 0; i < clusters.length; i++) {
    const tier = matchesClusterAgainstCanonItem(clusters[i], item);
    if (tier && (!best || TIER_RANK[tier] > TIER_RANK[best])) {
      best = tier;
      if (best === 'exact-id') break;
    }
  }
  return best;
}

function matchEntryAgainstPlan(
  doc: IndexedLiteralDoc,
  plan: ResolvedQueryPlan
): EntryPlanMatch | null {
  if (!plan.q) {
    return {
      directLiteral: true,
      noteOnly: false,
      clusterTier: null,
      relaxedStemHit: null,
      phoneticMatch: false,
    };
  }

  if (plan.mode === 'phonetic') {
    const phonHit = matchesPhonDoc(ensurePhonDoc(doc), plan.q, plan.tokens);
    if (!phonHit) return null;
    return {
      directLiteral: false,
      noteOnly: false,
      clusterTier: null,
      relaxedStemHit: null,
      phoneticMatch: true,
    };
  }

  const directCore = matchesDocCore(doc, plan.q, plan.tokens);
  const directFull = directCore || matchesDocFull(doc, plan.q, plan.tokens);
  const noteOnly = !directCore && directFull;

  let clusterTier: 'exact-id' | 'title' | 'deity' | null = null;
  if (plan.clusters.length > 0) {
    clusterTier = bestEntryClusterTier(plan.clusters, doc);
  } else if (plan.hasTokenClusters && plan.tokens.length > 1) {
    let allTokensMatch = true;
    let bestTokenTier: 'exact-id' | 'title' | 'deity' | null = null;
    for (let ti = 0; ti < plan.tokens.length; ti++) {
      const tk = plan.tokens[ti];
      const litHit =
        doc.litTitle.includes(tk) ||
        doc.litDbAndNo.includes(tk) ||
        doc.litDeity.includes(tk) ||
        doc.litVerseBlob.includes(tk);
      const tClusters = plan.tokenClusters[ti];
      let tier: 'exact-id' | 'title' | 'deity' | null = null;
      if (tClusters && tClusters.length > 0) {
        tier = bestEntryClusterTier(tClusters, doc);
        if (tier && (!bestTokenTier || TIER_RANK[tier] > TIER_RANK[bestTokenTier])) {
          bestTokenTier = tier;
        }
      }
      if (litHit || tier || doc.litNotes.includes(tk)) continue;
      allTokensMatch = false;
      break;
    }
    if (allTokensMatch && bestTokenTier) {
      clusterTier = bestTokenTier;
    }
  }

  let relaxedStemHit: 'title' | 'core' | null = null;
  if (plan.relaxedLitStem) {
    if (doc.litTitle.includes(plan.relaxedLitStem)) relaxedStemHit = 'title';
    else if (
      doc.litDbAndNo.includes(plan.relaxedLitStem) ||
      doc.litDeity.includes(plan.relaxedLitStem) ||
      doc.litVerseBlob.includes(plan.relaxedLitStem)
    ) {
      relaxedStemHit = 'core';
    }
  }

  if (!directFull && !clusterTier && !relaxedStemHit) return null;
  return {
    directLiteral: directFull,
    noteOnly,
    clusterTier,
    relaxedStemHit,
    phoneticMatch: false,
  };
}

function matchCanonItemAgainstPlan(
  c: IndexedCanonItem,
  plan: ResolvedQueryPlan,
  rawLower: string
): CanonPlanMatch | null {
  if (!plan.q) {
    return { directLiteral: true, clusterTier: null, relaxedStemHit: false, phoneticMatch: false };
  }

  if (plan.mode === 'phonetic') {
    const phonHit = matchesHay(getCanonPhon(c).phonHay, plan.q, plan.tokens);
    if (!phonHit) return null;
    return { directLiteral: false, clusterTier: null, relaxedStemHit: false, phoneticMatch: true };
  }

  const directLiteral = matchesHay(c.litHay, plan.q, plan.tokens) || c.normId.includes(rawLower);

  let clusterTier: 'exact-id' | 'title' | null = null;
  if (plan.clusters.length > 0) {
    clusterTier = bestCanonClusterTier(plan.clusters, c);
  } else if (plan.hasTokenClusters && plan.tokens.length > 1) {
    let allTokensMatch = true;
    let bestTokenTier: 'exact-id' | 'title' | null = null;
    for (let ti = 0; ti < plan.tokens.length; ti++) {
      const tk = plan.tokens[ti];
      const litHit = c.litHay.includes(tk);
      const tClusters = plan.tokenClusters[ti];
      let tier: 'exact-id' | 'title' | null = null;
      if (tClusters && tClusters.length > 0) {
        tier = bestCanonClusterTier(tClusters, c);
        if (tier && (!bestTokenTier || TIER_RANK[tier] > TIER_RANK[bestTokenTier])) {
          bestTokenTier = tier;
        }
      }
      if (litHit || tier) continue;
      allTokensMatch = false;
      break;
    }
    if (allTokensMatch && bestTokenTier) {
      clusterTier = bestTokenTier;
    }
  }

  const relaxedStemHit = Boolean(plan.relaxedLitStem && c.litTitle.includes(plan.relaxedLitStem));

  if (!directLiteral && !clusterTier && !relaxedStemHit) return null;
  return {
    directLiteral,
    clusterTier,
    relaxedStemHit,
    phoneticMatch: false,
  };
}

function matchTaishoAgainstPlan(
  ts: TaishoIndexedEntry,
  litTitle: string,
  plan: ResolvedQueryPlan
): boolean {
  if (!plan.q) return true;
  if (plan.mode === 'phonetic') {
    return matchesHay(taishoPhonHay(ts), plan.q, plan.tokens);
  }
  const litH = taishoLitHay(ts);
  if (matchesHay(litH, plan.q, plan.tokens)) return true;
  if (plan.clusters.length > 0) {
    const normId = ts.id.toLowerCase();
    for (let i = 0; i < plan.clusters.length; i++) {
      if (matchesClusterAgainstCanonItem(plan.clusters[i], { normId, litTitle })) return true;
    }
  }
  if (plan.relaxedLitStem && litH.includes(plan.relaxedLitStem)) return true;
  return false;
}

const DHARANI_GENRE_TITLE_RE = /陀罗尼|真言|咒|明王|明妃|dharani|mantra|vidya/;
const SUTRA_GENRE_TITLE_RE = /经|论|品|忏|sutra|sastra/;
const RITUAL_GENRE_TITLE_RE = /仪轨|念诵|成就法|sadhana|vidhi|kalpa/;

function genreAffinityBonus(
  litTitle: string,
  suffixKind: 'dharani' | 'sutra' | 'ritual' | null
): number {
  if (!suffixKind) return 0;
  if (suffixKind === 'dharani' && DHARANI_GENRE_TITLE_RE.test(litTitle)) return 18;
  if (suffixKind === 'sutra' && SUTRA_GENRE_TITLE_RE.test(litTitle)) return 14;
  if (suffixKind === 'ritual' && RITUAL_GENRE_TITLE_RE.test(litTitle)) return 14;
  return 0;
}

const COMMENTARY_TITLE_RE =
  /(?:疏|记|钞|解|注|释|义|科|指|讲|略|赞|玄|合辙|通议|直指|悬镜|宗通|正脉|合论|大意|节义|会解|讲章|纲要|概要|要解|略说|科判|序)$/;
const PRIMARY_SUTRA_TITLE_RE = /(?:经|陀罗尼|真言|咒|总持|仪轨|神咒|大明)$/;

/**
 * Ranks canonical Taishō (T) primary scriptures ahead of late X/J commentaries (e.g.《楞嚴妙指》,
 * 《楞嚴經四依解》,《金剛經略疏》) unless the user explicitly queried for a commentary (e.g.《大日經疏》).
 */
function canonAuthorityBonus(c: IndexedCanonItem, normLitQuery: string): number {
  let bonus = 0;
  if (c.raw.collection === 'T') bonus += 24;
  if (!COMMENTARY_TITLE_RE.test(normLitQuery)) {
    if (PRIMARY_SUTRA_TITLE_RE.test(c.litTitle)) bonus += 16;
    else if (COMMENTARY_TITLE_RE.test(c.litTitle)) bonus -= 14;
  }
  return bonus;
}

function collectClusterDisplayAndHighlights(
  clusters: CompiledCanonicalCluster[],
  rawQuery: string,
  extraStem?: string | null
): { expandedTerms: string[]; highlightTerms: string[] } {
  const rawLower = rawQuery.trim().toLowerCase();
  const expandedSet = new Set<string>();
  const highlightSet = new Set<string>();
  for (const cl of clusters) {
    for (const term of cl.displayTerms) {
      if (term.toLowerCase() !== rawLower) expandedSet.add(term);
    }
    for (const ht of cl.highlightTerms) {
      highlightSet.add(ht);
    }
  }
  if (extraStem && expandedSet.size === 0) {
    expandedSet.add(extraStem);
    highlightSet.add(extraStem);
  }
  return {
    expandedTerms: Array.from(expandedSet).slice(0, 6),
    highlightTerms: Array.from(highlightSet),
  };
}

function hasAnyLiteralMatchInEntries(
  pool: CompiledEntryPoolIndex,
  q: string,
  tokens: string[]
): { anySubstantiveHit: boolean; substantiveTitleHits: number; anyNoteOnlyHit: boolean } {
  let substantiveTitleHits = 0;
  let anySubstantiveHit = false;
  let anyNoteOnlyHit = false;

  const cands = pool.litIndex ? pool.litIndex.queryTokens(q, tokens) : null;
  const docs = pool.docs;
  if (cands !== null) {
    for (let k = 0; k < cands.length; k++) {
      const doc = docs[cands[k]];
      if (matchesDocCore(doc, q, tokens)) {
        anySubstantiveHit = true;
        if (matchesHay(doc.litTitle, q, tokens) || matchesHay(doc.litDbAndNo, q, tokens)) {
          substantiveTitleHits++;
          if (substantiveTitleHits >= 3) break;
        }
      } else if (!anyNoteOnlyHit && matchesHay(doc.litNotes, q, tokens)) {
        anyNoteOnlyHit = true;
      }
    }
    if (!anySubstantiveHit && pool.overflowVerseIndices.length > 0) {
      const ov = pool.overflowVerseIndices;
      for (let k = 0; k < ov.length; k++) {
        if (matchesDocCore(docs[ov[k]], q, tokens)) {
          anySubstantiveHit = true;
          break;
        }
      }
    }
  } else {
    for (let i = 0; i < docs.length; i++) {
      const doc = docs[i];
      if (matchesDocCore(doc, q, tokens)) {
        anySubstantiveHit = true;
        if (matchesHay(doc.litTitle, q, tokens) || matchesHay(doc.litDbAndNo, q, tokens)) {
          substantiveTitleHits++;
          if (substantiveTitleHits >= 3) break;
        }
      } else if (!anyNoteOnlyHit && matchesHay(doc.litNotes, q, tokens)) {
        anyNoteOnlyHit = true;
      }
    }
  }

  return { anySubstantiveHit, substantiveTitleHits, anyNoteOnlyHit };
}

function hasAnyLiteralSubInEntries(pool: CompiledEntryPoolIndex, sub: string): boolean {
  const cands = pool.litIndex ? pool.litIndex.querySubstring(sub) : null;
  const docs = pool.docs;
  if (cands !== null) {
    for (let k = 0; k < cands.length; k++) {
      const doc = docs[cands[k]];
      if (
        doc.litTitle.includes(sub) ||
        doc.litDbAndNo.includes(sub) ||
        doc.litDeity.includes(sub) ||
        doc.litVerseBlob.includes(sub)
      ) {
        return true;
      }
    }
    const ov = pool.overflowVerseIndices;
    for (let k = 0; k < ov.length; k++) {
      if (docs[ov[k]].litVerseBlob.includes(sub)) return true;
    }
    return false;
  }
  for (let i = 0; i < docs.length; i++) {
    const doc = docs[i];
    if (
      doc.litTitle.includes(sub) ||
      doc.litDbAndNo.includes(sub) ||
      doc.litDeity.includes(sub) ||
      doc.litVerseBlob.includes(sub)
    ) {
      return true;
    }
  }
  return false;
}

function hasAnyPhonMatchInEntries(
  pool: CompiledEntryPoolIndex,
  pq: string,
  pTokens: string[]
): boolean {
  const docs = pool.docs;
  if (!pool.litIndex) {
    for (let i = 0; i < docs.length; i++) {
      if (matchesPhonDoc(ensurePhonDoc(docs[i]), pq, pTokens)) return true;
    }
    return false;
  }
  const phonIdx = ensureEntryPhonIndex(pool);
  const cands = phonIdx.queryTokens(pq, pTokens);
  if (cands !== null) {
    for (let k = 0; k < cands.length; k++) {
      if (matchesPhonDoc(ensurePhonDoc(docs[cands[k]]), pq, pTokens)) return true;
    }
    const ov = pool.phonOverflowIndices;
    for (let k = 0; k < ov.length; k++) {
      if (matchesHay(ensurePhonDoc(docs[ov[k]]).phonVerseBlob, pq, pTokens)) return true;
    }
    return false;
  }
  for (let i = 0; i < docs.length; i++) {
    if (matchesPhonDoc(ensurePhonDoc(docs[i]), pq, pTokens)) return true;
  }
  return false;
}

function hasAnyLiteralSubInCanon(pool: CompiledCanonPoolIndex, sub: string): boolean {
  const cands = pool.litIndex.querySubstring(sub);
  const items = pool.items;
  if (cands !== null) {
    for (let k = 0; k < cands.length; k++) {
      if (items[cands[k]].litTitle.includes(sub)) return true;
    }
    return false;
  }
  for (let i = 0; i < items.length; i++) {
    if (items[i].litTitle.includes(sub)) return true;
  }
  return false;
}

function hasAnyPhonMatchInCanon(
  pool: CompiledCanonPoolIndex,
  pq: string,
  pTokens: string[]
): boolean {
  if (pool.items.length === 0) return false;
  const phonIdx = ensureCanonPhonIndex(pool);
  const cands = phonIdx.queryTokens(pq, pTokens);
  const items = pool.items;
  if (cands !== null) {
    for (let k = 0; k < cands.length; k++) {
      if (matchesHay(getCanonPhon(items[cands[k]]).phonHay, pq, pTokens)) return true;
    }
    return false;
  }
  for (let i = 0; i < items.length; i++) {
    if (matchesHay(getCanonPhon(items[i]).phonHay, pq, pTokens)) return true;
  }
  return false;
}

function hasAnyLiteralInTaisho(
  taishoPool: CompiledTaishoSearchIndex,
  q: string,
  tokens: string[]
): boolean {
  if (taishoPool.items.length === 0) return false;
  const cands = taishoPool.litIndex.queryTokens(q, tokens);
  const items = taishoPool.items;
  if (cands !== null) {
    for (let k = 0; k < cands.length; k++) {
      if (matchesHay(taishoLitHay(items[cands[k]]), q, tokens)) return true;
    }
    return false;
  }
  for (let i = 0; i < items.length; i++) {
    if (matchesHay(taishoLitHay(items[i]), q, tokens)) return true;
  }
  return false;
}

function hasAnyPhonInTaisho(
  taishoPool: CompiledTaishoSearchIndex,
  pq: string,
  pTokens: string[]
): boolean {
  if (taishoPool.items.length === 0) return false;
  const phonIdx = ensureTaishoPhonIndex(taishoPool);
  const cands = phonIdx.queryTokens(pq, pTokens);
  const items = taishoPool.items;
  if (cands !== null) {
    for (let k = 0; k < cands.length; k++) {
      if (matchesHay(taishoPhonHay(items[cands[k]]), pq, pTokens)) return true;
    }
    return false;
  }
  for (let i = 0; i < items.length; i++) {
    if (matchesHay(taishoPhonHay(items[i]), pq, pTokens)) return true;
  }
  return false;
}

function resolveQueryPlan(
  entryPool: CompiledEntryPoolIndex,
  rawQuery: string,
  canonPool: CompiledCanonPoolIndex
): ResolvedQueryPlan {
  const trimmed = rawQuery.trim();
  if (!trimmed) return EMPTY_QUERY_PLAN;

  const { q: litQ, tokens: litTokens } = parseUserQueryLiteral(trimmed);
  if (!litQ) return EMPTY_QUERY_PLAN;

  // 1. Check canonical sutra / dhāraṇī concordance clusters (O(1) lookup)
  const clusters = lookupCanonicalClustersForQuery(litQ);
  const tokenClusters =
    clusters.length === 0 && litTokens.length > 1
      ? litTokens.map((tk) => lookupCanonicalClustersForQuery(tk))
      : [];
  const hasTokenClusters = tokenClusters.some((arr) => arr.length > 0);

  if (clusters.length > 0) {
    const { expandedTerms, highlightTerms } = collectClusterDisplayAndHighlights(clusters, trimmed);
    return {
      mode: 'literal',
      q: litQ,
      tokens: litTokens,
      clusters,
      tokenClusters: [],
      hasTokenClusters: false,
      relaxedLitStem: null,
      relaxedSuffixKind: null,
      expandedTerms,
      highlightTerms,
    };
  }

  if (hasTokenClusters) {
    const flatClusters = tokenClusters.flat();
    const { expandedTerms, highlightTerms } = collectClusterDisplayAndHighlights(flatClusters, trimmed);
    return {
      mode: 'literal',
      q: litQ,
      tokens: litTokens,
      clusters: [],
      tokenClusters,
      hasTokenClusters: true,
      relaxedLitStem: null,
      relaxedSuffixKind: null,
      expandedTerms,
      highlightTerms,
    };
  }

  // 2. Inverted-index scan of substantive literal hits
  let { anySubstantiveHit, substantiveTitleHits, anyNoteOnlyHit } = hasAnyLiteralMatchInEntries(
    entryPool,
    litQ,
    litTokens
  );

  if (substantiveTitleHits < 3 && canonPool.items.length > 0) {
    const cCands = canonPool.litIndex.queryTokens(litQ, litTokens);
    const cItems = canonPool.items;
    if (cCands !== null) {
      for (let k = 0; k < cCands.length; k++) {
        const ci = cItems[cCands[k]];
        if (matchesHay(ci.litHay, litQ, litTokens)) {
          anySubstantiveHit = true;
          if (matchesHay(ci.litTitle, litQ, litTokens)) {
            substantiveTitleHits++;
            if (substantiveTitleHits >= 3) break;
          }
        }
      }
    } else {
      for (let i = 0; i < cItems.length; i++) {
        const ci = cItems[i];
        if (matchesHay(ci.litHay, litQ, litTokens)) {
          anySubstantiveHit = true;
          if (matchesHay(ci.litTitle, litQ, litTokens)) {
            substantiveTitleHits++;
            if (substantiveTitleHits >= 3) break;
          }
        }
      }
    }
  }

  const taishoPool = loadedTaishoIndex.length > 0 ? getOrBuildTaishoSearchIndex() : null;
  if (!anySubstantiveHit && taishoPool) {
    if (hasAnyLiteralInTaisho(taishoPool, litQ, litTokens)) {
      anySubstantiveHit = true;
    }
  }

  // 3. Generic Buddhist genre-suffix literal relaxation (e.g. "深沙大将咒" -> "深沙大将")
  if (litTokens.length === 1 && substantiveTitleHits < 3) {
    const stripped = stripBuddhistGenreSuffix(litQ);
    if (stripped) {
      let stemMatches = hasAnyLiteralSubInEntries(entryPool, stripped.stem);
      if (!stemMatches && canonPool.items.length > 0) {
        stemMatches = hasAnyLiteralSubInCanon(canonPool, stripped.stem);
      }
      if (!stemMatches && taishoPool) {
        stemMatches = hasAnyLiteralInTaisho(taishoPool, stripped.stem, [stripped.stem]);
      }
      if (stemMatches) {
        return {
          mode: 'literal',
          q: litQ,
          tokens: litTokens,
          clusters: [],
          tokenClusters: [],
          hasTokenClusters: false,
          relaxedLitStem: stripped.stem,
          relaxedSuffixKind: stripped.suffixKind,
          expandedTerms: [stripped.stem],
          highlightTerms: [stripped.stem],
        };
      }
    }
  }

  if (anySubstantiveHit) {
    return {
      mode: 'literal',
      q: litQ,
      tokens: litTokens,
      clusters: [],
      tokenClusters: [],
      hasTokenClusters: false,
      relaxedLitStem: null,
      relaxedSuffixKind: null,
      expandedTerms: [],
      highlightTerms: [],
    };
  }

  // 4. Full-length phonetic match FIRST (critical for pasted ancient Chinese dhāraṇī transliterations!)
  // Only needed when the query actually contains Han characters (CJK phonetic folding is a no-op on pure Latin/ASCII!)
  const hasHanQuery = HAS_HAN_RE.test(trimmed);
  const parsedPhon = hasHanQuery ? parseUserQueryPhonetic(trimmed) : { q: '', tokens: [] };
  if (hasHanQuery && parsedPhon.q) {
    const pq = parsedPhon.q;
    const pTokens = parsedPhon.tokens;
    if (
      (taishoPool && hasAnyPhonInTaisho(taishoPool, pq, pTokens)) ||
      hasAnyPhonMatchInEntries(entryPool, pq, pTokens) ||
      hasAnyPhonMatchInCanon(canonPool, pq, pTokens)
    ) {
      return {
        mode: 'phonetic',
        q: pq,
        tokens: pTokens,
        clusters: [],
        tokenClusters: [],
        hasTokenClusters: false,
        relaxedLitStem: null,
        relaxedSuffixKind: null,
        expandedTerms: [],
        highlightTerms: [],
      };
    }
  }

  // 5. Short CJK query literal prefix relaxation BEFORE noisy phonetic prefix relaxation
  if (hasHanQuery && litTokens.length === 1 && Array.from(litQ).length <= 8) {
    for (const rq of relaxedCjkQueries(litQ)) {
      const found =
        hasAnyLiteralSubInEntries(entryPool, rq) ||
        (canonPool.items.length > 0 && hasAnyLiteralSubInCanon(canonPool, rq)) ||
        (taishoPool !== null && hasAnyLiteralInTaisho(taishoPool, rq, [rq]));
      if (found) {
        return {
          mode: 'literal',
          q: litQ,
          tokens: litTokens,
          clusters: [],
          tokenClusters: [],
          hasTokenClusters: false,
          relaxedLitStem: rq,
          relaxedSuffixKind: null,
          expandedTerms: [rq],
          highlightTerms: [rq],
        };
      }
    }
  }

  // 6. Phonetic prefix relaxation (last resort for archaic homophone variants)
  if (hasHanQuery && parsedPhon.tokens.length <= 1 && parsedPhon.q) {
    for (const rq of relaxedCjkQueries(parsedPhon.q)) {
      const pTokens = tokensOf(rq);
      if (
        (taishoPool && hasAnyPhonInTaisho(taishoPool, rq, pTokens)) ||
        hasAnyPhonMatchInEntries(entryPool, rq, pTokens) ||
        hasAnyPhonMatchInCanon(canonPool, rq, pTokens)
      ) {
        return {
          mode: 'phonetic',
          q: rq,
          tokens: pTokens,
          clusters: [],
          tokenClusters: [],
          hasTokenClusters: false,
          relaxedLitStem: null,
          relaxedSuffixKind: null,
          expandedTerms: [],
          highlightTerms: [],
        };
      }
    }
  }

  // 7. Preserve note-only hits if nothing else matched
  if (anyNoteOnlyHit) {
    return {
      mode: 'literal',
      q: litQ,
      tokens: litTokens,
      clusters: [],
      tokenClusters: [],
      hasTokenClusters: false,
      relaxedLitStem: null,
      relaxedSuffixKind: null,
      expandedTerms: [],
      highlightTerms: [],
    };
  }

  return {
    mode: 'literal',
    q: litQ,
    tokens: litTokens,
    clusters: [],
    tokenClusters: [],
    hasTokenClusters: false,
    relaxedLitStem: null,
    relaxedSuffixKind: null,
    expandedTerms: [],
    highlightTerms: [],
  };
}

function matchesEntryInScope(entry: DharaniEntry, scope: SearchScope | undefined): boolean {
  if (!scope || scope === 'all') return true;
  const kind = classifyDharaniEntryKind(entry);
  switch (scope) {
    case 'dharani':
      return kind !== 'sutra-only';
    case 'dharani-sanskrit':
      return kind === 'dharani-sanskrit';
    case 'dharani-phonetic':
      return kind === 'dharani-phonetic';
    case 'sutra':
    case 'sutra-text':
    case 'sutra-title':
      return kind === 'sutra-only' || Boolean(entry.provenance.cbetaId);
    case 'notes':
      return true;
  }
}

const EMPTY_CANON_LIST: IndexedCanonItem[] = [];

export function filterDharanis(
  entries: DharaniEntry[],
  options: SearchFilterOptions
): DharaniEntry[] {
  const safeEntries = Array.isArray(entries) ? entries : [];
  const entryPool = getOrBuildEntryPoolIndex(safeEntries);
  const canonPool = getOrBuildCanonPoolIndex(loadedCanonCatalogIndex);
  const plan = resolveQueryPlan(entryPool, options.query, canonPool);

  const checkEntry = (entry: DharaniEntry, doc?: IndexedLiteralDoc): boolean => {
    if (!matchesEntryInScope(entry, options.scope)) return false;
    if (options.categoryId !== 'all' && entry.categoryId !== options.categoryId) return false;
    if (options.buleiId && options.buleiId !== 'all') {
      if (resolveEntryBulei(entry) !== options.buleiId) return false;
    }
    if (options.buleiSet && options.buleiSet.size > 0) {
      if (!options.buleiSet.has(resolveEntryBulei(entry))) return false;
    }
    if (options.onlyBookmarked && !options.bookmarkedIds.has(entry.id)) return false;

    if (options.sourceFilter === 'global-12db') {
      if (entry.provenance.sourceType !== 'GLOBAL-12DB' && !entry.provenance.databaseId) {
        return false;
      }
    } else if (options.sourceFilter === 'cbeta-siddham') {
      const hasSiddham =
        (entry.provenance.cbetaInterlinearTokens &&
          entry.provenance.cbetaInterlinearTokens.length > 0) ||
        Boolean(entry.provenance.cbetaId);
      if (!hasSiddham) return false;
    } else if (options.sourceFilter === 'gretil-sanskrit') {
      if (!entry.provenance.gretilFile && !entry.provenance.gretilRawUrl) return false;
    }

    if (!plan.q) return true;

    const d = doc ?? getIndexedEntryDoc(entry);
    if (options.scope === 'notes') {
      return matchesHay(d.litNotes, plan.q, plan.tokens);
    }
    const match = matchEntryAgainstPlan(d, plan);
    if (!match) return false;
    if (options.scope === 'sutra-title') {
      if (plan.mode === 'phonetic') {
        return matchesHay(ensurePhonDoc(d).phonTitle, plan.q, plan.tokens);
      }
      return (
        matchesHay(d.litTitle, plan.q, plan.tokens) ||
        match.clusterTier === 'exact-id' ||
        match.clusterTier === 'title' ||
        match.relaxedStemHit === 'title'
      );
    }
    return true;
  };

  if (!plan.q) {
    return safeEntries.filter((e) => checkEntry(e));
  }

  const cands =
    options.scope === 'notes'
      ? entryPool.litIndex
        ? entryPool.litIndex.queryTokens(plan.q, plan.tokens)
        : null
      : getEntryCandidatesForPlan(entryPool, plan);

  if (cands !== null) {
    // Preserve canonical array order when returning candidates
    const ordered = cands.length > 1 ? [...cands].sort((a, b) => a - b) : cands;
    const out: DharaniEntry[] = [];
    for (let k = 0; k < ordered.length; k++) {
      const idx = ordered[k];
      if (checkEntry(safeEntries[idx], entryPool.docs[idx])) {
        out.push(safeEntries[idx]);
      }
    }
    return out;
  }

  const out: DharaniEntry[] = [];
  for (let i = 0; i < safeEntries.length; i++) {
    if (checkEntry(safeEntries[i], entryPool.docs[i])) {
      out.push(safeEntries[i]);
    }
  }
  return out;
}

function sliceCp(text: string | undefined | null, maxCodePoints: number): string {
  if (!text) return '';
  if (text.length <= maxCodePoints && !/[\uD800-\uDFFF]/.test(text)) return text;
  const arr = Array.from(text);
  if (arr.length <= maxCodePoints) return text;
  return `${arr.slice(0, maxCodePoints).join('')}…`;
}

function buildAuthenticEntrySnippet(
  entry: DharaniEntry,
  matchedVerse?: DharaniEntry['verses'][number]
): string {
  const seeded = ENTRY_SEEDED_META.get(entry);
  if (!matchedVerse && entry.verses.length === 0 && seeded?.previewSnippet) {
    return seeded.previewSnippet;
  }
  const kind = classifyDharaniEntryKind(entry);
  const v = matchedVerse || entry.verses[0];
  if (kind === 'sutra-only' || !v) {
    return sliceCp(entry.provenance.rawSnippet || entry.sutraSourceZh || entry.meritsAndSummaryZh, 120);
  }
  if (kind === 'dharani-phonetic') {
    const desc = Object.getOwnPropertyDescriptor(v, 'classicalTranslitZh');
    const zh = desc && 'value' in desc ? String(desc.value || '') : entry.provenance.rawSnippet || '';
    return sliceCp(zh || entry.sutraSourceZh, 120);
  }
  const desc = Object.getOwnPropertyDescriptor(v, 'classicalTranslitZh');
  const zh = desc && 'value' in desc ? String(desc.value || '') : '';
  return zh ? `${sliceCp(v.iast, 80)} ｜ ${sliceCp(zh, 60)}` : sliceCp(v.iast, 120);
}

/**
 * Fast in-directory filter for Word-style Sidebar Navigation Pane (filters strictly within
 * one database's sequential list while preserving canonical document order!).
 */
export function filterEntriesInDatabaseDirectory(
  entries: DharaniEntry[],
  rawQuery: string
): DharaniEntry[] {
  const trimmed = rawQuery.trim();
  if (!trimmed || entries.length === 0) return entries;
  const entryPool = getOrBuildEntryPoolIndex(entries);
  const emptyCanonPool = getOrBuildCanonPoolIndex(EMPTY_CANON_LIST);
  const plan = resolveQueryPlan(entryPool, trimmed, emptyCanonPool);
  if (!plan.q) return entries;

  const cands = getEntryCandidatesForPlan(entryPool, plan);
  if (cands !== null) {
    const ordered = cands.length > 1 ? [...cands].sort((a, b) => a - b) : cands;
    const out: DharaniEntry[] = [];
    for (let k = 0; k < ordered.length; k++) {
      const idx = ordered[k];
      if (matchEntryAgainstPlan(entryPool.docs[idx], plan)) {
        out.push(entries[idx]);
      }
    }
    return out;
  }

  const out: DharaniEntry[] = [];
  for (let i = 0; i < entries.length; i++) {
    if (matchEntryAgainstPlan(entryPool.docs[i], plan)) {
      out.push(entries[i]);
    }
  }
  return out;
}

// ── Bounded LRU Query Caches ───────────────────────────────────────────────

interface SearchAllCacheItem {
  entriesRef: DharaniEntry[];
  canonRef: CanonCatalogItem[];
  taishoGen: number;
  result: DatabaseGroupedSearchResult;
}

interface SuggestionsCacheItem {
  entriesRef: DharaniEntry[];
  canonRef: IndexedCanonItem[];
  taishoGen: number;
  spec12Gen: number;
  result: SearchSuggestionItem[];
}

const SEARCH_ALL_LRU = new Map<string, SearchAllCacheItem>();
const SUGGESTIONS_LRU = new Map<string, SuggestionsCacheItem>();
const MAX_QUERY_LRU = 128;

/**
 * Google-Style Unified All-Database Search:
 * - Searches ALL databases in one pass with clean, deterministic relevance scoring
 * - Automatically expands canonical Buddhist sutra/dhāraṇī concordances & genre suffixes so
 *   colloquial queries (e.g. "楞严咒", "大悲咒", "往生咒", "金刚经", "法华经") recall every
 *   authentic witness across GRETIL, CBETA, and DB1–DB30
 * - Groups results cleanly BY DATABASE (`DATABASE_CATALOG_LIST`), never by artificial
 *   Sanskrit/Phonetic/Notes splits!
 * - Ranks substantive full records above 1-line fragments and pointer-only notes
 */
export function searchAllByDatabase(
  entries: DharaniEntry[],
  canonCatalog: CanonCatalogItem[],
  rawQuery: string,
  limitPerDb = 250
): DatabaseGroupedSearchResult {
  const trimmed = rawQuery.trim();
  const emptyMap = new Map<DatabaseGroupId, UnifiedDatabaseSearchHit[]>();
  if (!trimmed) {
    return {
      allHits: [],
      byDatabase: emptyMap,
      databaseCounts: [],
      totalCount: 0,
      mode: 'literal',
    };
  }

  const cacheKey = `${limitPerDb}|${trimmed}`;
  const cached = SEARCH_ALL_LRU.get(cacheKey);
  if (
    cached &&
    cached.entriesRef === entries &&
    (cached.canonRef === canonCatalog ||
      (cached.canonRef.length === 0 && canonCatalog.length === 0)) &&
    cached.taishoGen === taishoIndexGeneration
  ) {
    SEARCH_ALL_LRU.delete(cacheKey);
    SEARCH_ALL_LRU.set(cacheKey, cached);
    return cached.result;
  }

  const safeEntries = Array.isArray(entries) ? entries : [];
  const entryPool = getOrBuildEntryPoolIndex(safeEntries);
  const canonList =
    canonCatalog.length > 0 ? getMappedCanonList(canonCatalog) : loadedCanonCatalogIndex;
  const canonPool = getOrBuildCanonPoolIndex(canonList);

  const plan = resolveQueryPlan(entryPool, trimmed, canonPool);
  const q = plan.q;
  const tokens = plan.tokens;
  const rawLower = trimmed.toLowerCase();
  const byDatabase = new Map<DatabaseGroupId, UnifiedDatabaseSearchHit[]>();

  const pushHit = (hit: UnifiedDatabaseSearchHit) => {
    const arr = byDatabase.get(hit.dbId);
    if (arr) arr.push(hit);
    else byDatabase.set(hit.dbId, [hit]);
  };

  // 1. Search candidate corpus entries (inverted-index pruned!)
  const entryCands = getEntryCandidatesForPlan(entryPool, plan);
  const entryIterCount = entryCands !== null ? entryCands.length : safeEntries.length;

  for (let k = 0; k < entryIterCount; k++) {
    const idx = entryCands !== null ? entryCands[k] : k;
    const entry = safeEntries[idx];
    if (entry.id.startsWith('canon-scripture-')) continue;

    const doc = entryPool.docs[idx];
    const match = matchEntryAgainstPlan(doc, plan);
    if (!match) continue;

    const phon = plan.mode === 'phonetic' ? ensurePhonDoc(doc) : null;
    const titleHay = phon ? phon.phonTitle : doc.litTitle;
    const dbHay = phon ? phon.phonDbAndNo : doc.litDbAndNo;
    const deityHay = phon ? phon.phonDeity : doc.litDeity;

    const titleMatch = matchesHay(titleHay, q, tokens);
    const dbMatch = matchesHay(dbHay, q, tokens);
    const deityMatch = deityHay.includes(q);
    const codeNorm = (entry.taishoNo || '').toLowerCase();
    const exactCodeMatch =
      codeNorm === rawLower ||
      (entry.provenance.cbetaId && entry.provenance.cbetaId.toLowerCase() === rawLower);

    const kind = classifyDharaniEntryKind(entry);
    let score = 20;
    if (match.noteOnly && !match.clusterTier && !match.relaxedStemHit) {
      score = doc.hasSubstantiveContent ? 16 : 8;
    } else {
      const directMultiTokenDbTitle =
        tokens.length > 1 && !titleMatch && matchesHay(`${dbHay} ${titleHay}`, q, tokens);
      const hasDirectTitle = titleMatch || directMultiTokenDbTitle;

      if (exactCodeMatch) score += 220;
      if (titleHay === q) score += 175;
      else if (titleHay.startsWith(q)) score += 130;
      else if (titleHay.includes(q)) score += 100;
      else if (titleMatch) score += 92;
      else if (directMultiTokenDbTitle) score += 86;
      if (dbMatch) score += 72;
      if (deityMatch) score += 45;

      if (match.clusterTier === 'exact-id') {
        score += hasDirectTitle ? 120 : 186;
      } else if (match.clusterTier === 'title') {
        score += hasDirectTitle ? 58 : 118;
      } else if (match.clusterTier === 'deity') {
        score += hasDirectTitle ? 24 : 68;
      }

      if (!hasDirectTitle && !match.clusterTier && match.relaxedStemHit) {
        if (match.relaxedStemHit === 'title') {
          score += 88 + genreAffinityBonus(doc.litTitle, plan.relaxedSuffixKind);
        } else {
          score += 46;
        }
      }
    }

    let matchedVerseIndex: number | undefined;
    let hitCount = titleMatch || match.clusterTier || match.relaxedStemHit === 'title' ? 1 : 0;
    const matchedSnippets: string[] = [];

    const verseBlobHit =
      plan.mode === 'literal'
        ? matchesHay(doc.litVerseBlob, q, tokens)
        : match.phoneticMatch;

    if (verseBlobHit && entry.verses.length > 0) {
      const versesHay =
        plan.mode === 'literal' ? ensureLitVerses(entry, doc) : ensurePhonVerses(entry, doc);
      for (let vi = 0; vi < versesHay.length; vi++) {
        if (matchesHay(versesHay[vi], q, tokens)) {
          hitCount += 1;
          if (matchedVerseIndex === undefined) matchedVerseIndex = vi;
          if (matchedSnippets.length < 2) {
            matchedSnippets.push(buildAuthenticEntrySnippet(entry, entry.verses[vi]));
          }
        }
      }
      if (matchedVerseIndex !== undefined) score += 52;
    } else if (verseBlobHit && entry.verses.length === 0) {
      // Catalog stub whose precomputed verse excerpt matched
      score += 52;
    }

    if (matchedSnippets.length === 0) {
      matchedSnippets.push(buildAuthenticEntrySnippet(entry));
    }

    if (!match.noteOnly || match.clusterTier || match.relaxedStemHit) {
      if (doc.contentChars >= 2000) score += 24;
      else if (doc.contentChars >= 800) score += 21;
      else if (doc.contentChars >= 400) score += 18;
      else if (doc.contentChars >= 120) score += 14;
      else if (doc.contentChars >= 40) score += 8;
      else if (doc.contentChars >= 20) score += 3;
      if (
        kind === 'dharani-sanskrit' ||
        Boolean(entry.provenance.cbetaInterlinearTokens && entry.provenance.cbetaInterlinearTokens.length > 0)
      ) {
        score += 6;
      }
      if (doc.dbId === 'gretil_canon') score += 6;
    }

    const dbMeta = getDatabaseMeta(doc.dbId);

    pushHit({
      key: `entry-${entry.id}`,
      dbId: doc.dbId,
      dbLabelZh: dbMeta.labelZh,
      codeId: entry.taishoNo || entry.id,
      titleText: entry.titleZh,
      bylineText: entry.translatorZh || entry.sutraSourceZh,
      snippets: matchedSnippets,
      hitCount: Math.max(1, hitCount),
      score,
      kind: 'entry',
      entry,
      matchedVerseIndex,
      hasCompleteSanskrit: kind === 'dharani-sanskrit',
    });
  }

  // 2. Search CBETA Full Canon Catalog (5,017 sutras, inverted-index pruned!)
  const cbetaMeta = getDatabaseMeta('cbeta_canon');
  const canonCands = getCanonCandidatesForPlan(canonPool, plan, rawLower);
  const canonIterCount = canonCands !== null ? canonCands.length : canonList.length;

  for (let k = 0; k < canonIterCount; k++) {
    const c = canonList[canonCands !== null ? canonCands[k] : k];
    const match = matchCanonItemAgainstPlan(c, plan, rawLower);
    if (!match) continue;

    const titleH = plan.mode === 'literal' ? c.litTitle : getCanonPhon(c).phonTitle;

    let score = 28;
    if (c.normId === rawLower || c.shortAliases.includes(rawLower)) score += 225;
    else if (titleH === q) score += 170;
    else if (titleH.startsWith(q)) score += 125;
    else if (titleH.includes(q)) score += 95;
    else if (matchesHay(titleH, q, tokens)) score += 78;

    if (match.clusterTier === 'exact-id') {
      score += 160;
    } else if (match.clusterTier === 'title') {
      score += 92;
    } else if (match.relaxedStemHit && !match.directLiteral) {
      score += 84 + genreAffinityBonus(c.litTitle, plan.relaxedSuffixKind);
    }

    score += canonAuthorityBonus(c, q);
    if (c.raw.dharani > 0 && (match.clusterTier === 'exact-id' || plan.relaxedSuffixKind === 'dharani')) {
      score += 8;
    }

    const hasDh = c.raw.dharani > 0;
    pushHit({
      key: `canon-${c.raw.id}`,
      dbId: 'cbeta_canon',
      dbLabelZh: cbetaMeta.labelZh,
      codeId: c.raw.id,
      titleText: `《${c.raw.title}》`,
      bylineText: `${c.raw.byline || 'CBETA 藏经原典'} · 全文 ${(c.raw.chars || 0).toLocaleString()} 字`,
      snippets: [
        hasDh
          ? `CBETA 原典经文（含 ${c.raw.dharani} 段古汉咒语 · 点击直读全经并自动双链梵文陀罗尼）`
          : `CBETA 藏经原典全文（${c.raw.id} · ${c.raw.byline || '历代译经'}）`,
      ],
      hitCount: 1,
      score,
      kind: 'canon-scripture',
      canonItem: c.raw,
      hasCompleteSanskrit: false,
    });
  }

  const allHits: UnifiedDatabaseSearchHit[] = [];
  const databaseCounts: DatabaseGroupedSearchResult['databaseCounts'] = [];

  for (const dbMeta of DATABASE_CATALOG_LIST) {
    const list = byDatabase.get(dbMeta.id);
    if (!list || list.length === 0) continue;
    list.sort((a, b) => b.score - a.score || a.codeId.localeCompare(b.codeId));
    const capped = list.slice(0, limitPerDb);
    byDatabase.set(dbMeta.id, capped);
    databaseCounts.push({
      dbId: dbMeta.id,
      labelZh: dbMeta.labelZh,
      shortLabelZh: dbMeta.shortLabelZh,
      count: list.length,
    });
    for (let i = 0; i < capped.length; i++) {
      allHits.push(capped[i]);
    }
  }

  allHits.sort((a, b) => b.score - a.score || a.codeId.localeCompare(b.codeId));

  const result: DatabaseGroupedSearchResult = {
    allHits,
    byDatabase,
    databaseCounts,
    totalCount: databaseCounts.reduce((acc, item) => acc + item.count, 0),
    mode: plan.mode,
    ...(plan.expandedTerms.length > 0 ? { expandedTerms: plan.expandedTerms } : {}),
    ...(plan.highlightTerms.length > 0 ? { highlightTerms: plan.highlightTerms } : {}),
  };

  if (SEARCH_ALL_LRU.size >= MAX_QUERY_LRU) {
    const oldest = SEARCH_ALL_LRU.keys().next().value;
    if (oldest !== undefined) SEARCH_ALL_LRU.delete(oldest);
  }
  SEARCH_ALL_LRU.set(cacheKey, {
    entriesRef: entries,
    canonRef: canonCatalog,
    taishoGen: taishoIndexGeneration,
    result,
  });

  return result;
}

export function searchEntriesByTab(
  entries: DharaniEntry[],
  rawQuery: string,
  tab: 'dharani-sanskrit' | 'dharani-phonetic' | 'sutra-title',
  buleiSet?: Set<CbetaBuleiId>,
  limit = 200
): ScopedEntryHit[] {
  const trimmed = rawQuery.trim();
  if (!trimmed) return [];

  const safeEntries = Array.isArray(entries) ? entries : [];
  const entryPool = getOrBuildEntryPoolIndex(safeEntries);
  const canonPool = getOrBuildCanonPoolIndex(loadedCanonCatalogIndex);
  const plan = resolveQueryPlan(entryPool, trimmed, canonPool);
  const out: ScopedEntryHit[] = [];

  const cands = getEntryCandidatesForPlan(entryPool, plan);
  const iterCount = cands !== null ? cands.length : safeEntries.length;

  for (let k = 0; k < iterCount; k++) {
    const idx = cands !== null ? cands[k] : k;
    const entry = safeEntries[idx];
    if (entry.id.startsWith('canon-scripture-')) continue;
    const kind = classifyDharaniEntryKind(entry);
    if (tab === 'dharani-sanskrit' && kind !== 'dharani-sanskrit') continue;
    if (tab === 'dharani-phonetic' && kind !== 'dharani-phonetic') continue;

    const buleiId = resolveEntryBulei(entry);
    if (buleiSet && buleiSet.size > 0 && !buleiSet.has(buleiId)) continue;

    const doc = entryPool.docs[idx];
    const match = matchEntryAgainstPlan(doc, plan);
    if (!match) continue;

    const titleHay = plan.mode === 'literal' ? doc.litTitle : ensurePhonDoc(doc).phonTitle;
    const titleMatch = matchesHay(titleHay, plan.q, plan.tokens);

    if (
      tab === 'sutra-title' &&
      !titleMatch &&
      match.clusterTier !== 'exact-id' &&
      match.clusterTier !== 'title' &&
      match.relaxedStemHit !== 'title'
    ) {
      continue;
    }

    let score = match.noteOnly && !match.clusterTier && !match.relaxedStemHit ? 8 : 20;
    if (titleHay.startsWith(plan.q)) score += 130;
    else if (titleMatch) score += 95;
    if (match.clusterTier === 'exact-id') score += 140;
    else if (match.clusterTier === 'title') score += 100;
    else if (match.clusterTier === 'deity') score += 60;
    else if (match.relaxedStemHit === 'title') score += 82;

    const matchedSnippets: string[] = [];
    let firstMatchedVerseIdx: number | undefined;
    let hitCount = titleMatch || match.clusterTier || match.relaxedStemHit === 'title' ? 1 : 0;

    if (entry.verses.length > 0 && (plan.mode === 'phonetic' || matchesHay(doc.litVerseBlob, plan.q, plan.tokens))) {
      const versesHay =
        plan.mode === 'literal' ? ensureLitVerses(entry, doc) : ensurePhonVerses(entry, doc);
      for (let i = 0; i < versesHay.length; i++) {
        if (matchesHay(versesHay[i], plan.q, plan.tokens)) {
          hitCount += 1;
          if (firstMatchedVerseIdx === undefined) firstMatchedVerseIdx = i;
          if (matchedSnippets.length < 2) {
            matchedSnippets.push(buildAuthenticEntrySnippet(entry, entry.verses[i]));
          }
        }
      }
    }

    if (matchedSnippets.length === 0) {
      matchedSnippets.push(buildAuthenticEntrySnippet(entry));
    }

    if (firstMatchedVerseIdx !== undefined) score += 40;
    if (doc.contentChars >= 80) score += 12;

    out.push({
      entry,
      kind,
      buleiId,
      hitCount: Math.max(1, hitCount),
      matchedSnippets,
      matchedVerseIndex: firstMatchedVerseIdx,
      score,
    });
  }

  out.sort((a, b) => b.score - a.score);
  return out.slice(0, limit);
}

export function searchDharaniNotes(
  entries: DharaniEntry[],
  rawQuery: string,
  buleiSet?: Set<CbetaBuleiId>,
  limit = 120
): DharaniNoteSearchHit[] {
  const trimmed = rawQuery.trim();
  if (!trimmed) return [];
  const litQ = normalizeLiteralSearchText(trimmed).replace(/\s+/g, ' ').trim();
  const tokens = tokensOf(litQ);
  if (!litQ) return [];

  const safeEntries = Array.isArray(entries) ? entries : [];
  const entryPool = getOrBuildEntryPoolIndex(safeEntries);
  const cands = entryPool.litIndex ? entryPool.litIndex.queryTokens(litQ, tokens) : null;
  const iterCount = cands !== null ? cands.length : safeEntries.length;

  const hits: DharaniNoteSearchHit[] = [];
  for (let k = 0; k < iterCount; k++) {
    const idx = cands !== null ? cands[k] : k;
    const entry = safeEntries[idx];
    const doc = entryPool.docs[idx];
    if (!matchesDocFull(doc, litQ, tokens)) continue;
    const buleiId = resolveEntryBulei(entry);
    if (buleiSet && buleiSet.size > 0 && !buleiSet.has(buleiId)) continue;

    let matchedNote = '';
    let noteLabel = '';
    for (const v of entry.verses) {
      if (v.tangNoteZh && matchesHay(normalizeLiteralSearchText(v.tangNoteZh), litQ, tokens)) {
        matchedNote = `${v.classicalTranslitZh ? `${v.classicalTranslitZh} — ` : ''}夹注：${v.tangNoteZh}`;
        noteLabel = `第 ${v.index} 句原典夹注`;
        break;
      }
    }

    if (!matchedNote && entry.provenance.manuscriptNotesZh) {
      if (matchesHay(normalizeLiteralSearchText(entry.provenance.manuscriptNotesZh), litQ, tokens)) {
        matchedNote = entry.provenance.manuscriptNotesZh;
        noteLabel = '校勘题记';
      }
    }

    if (matchedNote) {
      hits.push({ entry, buleiId, noteSourceLabel: noteLabel, snippet: matchedNote });
      if (hits.length >= limit) break;
    }
  }
  return hits;
}

function toCanonSuggestionItem(
  entry: DharaniEntry,
  matchedVerse?: DharaniEntry['verses'][number]
): SearchSuggestionItem {
  const dbId = resolveEntryDatabaseId(entry);
  const dbMeta = getDatabaseMeta(dbId);
  return {
    kind: 'canon-entry',
    entry,
    dbId,
    dbLabelZh: dbMeta.shortLabelZh,
    titleZh: entry.titleZh,
    taishoNo: entry.taishoNo,
    matchTypeLabel: dbMeta.shortLabelZh,
    matchedVerseId: matchedVerse?.id,
    matchedVerseIndex: matchedVerse?.index,
    snippetPrimary: buildAuthenticEntrySnippet(entry, matchedVerse),
    snippetSecondary: `${entry.taishoNo || ''}${entry.translatorZh ? ` · ${entry.translatorZh}` : ''}`.trim(),
  };
}

export interface SearchSuggestionOptions {
  /**
   * Header live-preview mode: surface matching 陀罗尼/真言 database entries (DB1–DBn corpus)
   * ahead of CBETA full-canon sutras. Explicit canon ID lookups (e.g. `T19n0945`) still lead,
   * and weak note-only corpus hits fall behind real canon title matches.
   */
  preferDharaniDatabase?: boolean;
}

export function getSearchSuggestions(
  entries: DharaniEntry[],
  rawQuery: string,
  limit = 24,
  scope: SearchScope = 'all',
  options: SearchSuggestionOptions = {}
): SearchSuggestionItem[] {
  const preferDharaniDb = options.preferDharaniDatabase === true;
  const trimmed = rawQuery.trim();
  const safeEntries = Array.isArray(entries) ? entries : [];

  if (trimmed) {
    const cacheKey = `${limit}|${scope}|${preferDharaniDb ? 1 : 0}|${trimmed}`;
    const cached = SUGGESTIONS_LRU.get(cacheKey);
    if (
      cached &&
      cached.entriesRef === entries &&
      cached.canonRef === loadedCanonCatalogIndex &&
      cached.taishoGen === taishoIndexGeneration &&
      cached.spec12Gen === spec12Generation
    ) {
      SUGGESTIONS_LRU.delete(cacheKey);
      SUGGESTIONS_LRU.set(cacheKey, cached);
      return cached.result;
    }
  }

  if (!trimmed) {
    const classicPicks = safeEntries
      .filter((e) => !e.id.startsWith('canon-scripture-') && !e.provenance.databaseId && matchesEntryInScope(e, scope))
      .slice(0, 6)
      .map((entry) => toCanonSuggestionItem(entry));

    const dbSeen = new Set<string>();
    const dbPicks: SearchSuggestionItem[] = [];
    for (const entry of safeEntries) {
      if (entry.id.startsWith('canon-scripture-') || !matchesEntryInScope(entry, scope)) continue;
      const dbId = entry.provenance.databaseId;
      if (dbId && !dbSeen.has(dbId)) {
        dbSeen.add(dbId);
        dbPicks.push(toCanonSuggestionItem(entry));
        if (dbPicks.length >= 6) break;
      }
    }

    const pureSutraPicks: SearchSuggestionItem[] =
      scope === 'dharani' || scope === 'dharani-sanskrit' || scope === 'dharani-phonetic'
        ? []
        : loadedCanonCatalogIndex
            .filter((c) => c.raw.collection === 'T' && c.raw.dharani === 0)
            .slice(0, 4)
            .map((c) => ({
              kind: 'canon-scripture' as const,
              canonItem: c.raw,
              dbId: 'cbeta_canon' as const,
              dbLabelZh: 'CBETA 藏经',
              titleZh: `《${c.raw.title}》`,
              taishoNo: c.raw.id,
              matchTypeLabel: `CBETA 藏经 · ${c.raw.id}`,
              snippetPrimary: `${c.raw.byline || '藏经原典'} · 全文 ${(c.raw.chars || 0).toLocaleString()} 字`,
              snippetSecondary: 'CBETA 藏经全文库',
            }));

    return (
      preferDharaniDb
        ? [...classicPicks, ...dbPicks, ...pureSutraPicks]
        : [...classicPicks, ...pureSutraPicks, ...dbPicks]
    ).slice(0, limit);
  }

  const entryPool = getOrBuildEntryPoolIndex(safeEntries);
  const canonPool = getOrBuildCanonPoolIndex(loadedCanonCatalogIndex);
  const plan = resolveQueryPlan(entryPool, trimmed, canonPool);
  const q = plan.q;
  const tokens = plan.tokens;

  if (!q) return [];

  const rawLower = trimmed.toLowerCase();
  const unifiedScored: Array<{
    score: number;
    codeId: string;
    tier: number;
    build: () => SearchSuggestionItem;
  }> = [];

  // 1. Corpus entries (inverted-index pruned!)
  if (scope !== 'sutra' && scope !== 'sutra-text') {
    const entryCands = getEntryCandidatesForPlan(entryPool, plan);
    const entryIterCount = entryCands !== null ? entryCands.length : safeEntries.length;

    for (let k = 0; k < entryIterCount; k++) {
      const idx = entryCands !== null ? entryCands[k] : k;
      const entry = safeEntries[idx];
      if (entry.id.startsWith('canon-scripture-')) continue;
      if (!matchesEntryInScope(entry, scope)) continue;

      const doc = entryPool.docs[idx];
      const match = matchEntryAgainstPlan(doc, plan);
      if (!match) continue;

      const phon = plan.mode === 'phonetic' ? ensurePhonDoc(doc) : null;
      const titleHay = phon ? phon.phonTitle : doc.litTitle;
      const dbHay = phon ? phon.phonDbAndNo : doc.litDbAndNo;
      const deityHay = phon ? phon.phonDeity : doc.litDeity;

      const titleMatch = matchesHay(titleHay, q, tokens);
      const dbOrNoMatch = matchesHay(dbHay, q, tokens);
      const deityMatch = deityHay.includes(q);
      if (
        scope === 'sutra-title' &&
        !titleMatch &&
        match.clusterTier !== 'exact-id' &&
        match.clusterTier !== 'title' &&
        match.relaxedStemHit !== 'title'
      ) {
        continue;
      }

      const verseBlobHit =
        !titleMatch &&
        !dbOrNoMatch &&
        !deityMatch &&
        !match.clusterTier &&
        !match.relaxedStemHit &&
        !match.noteOnly &&
        (entry.verses.length > 0 || doc.litVerseBlob.length > 0) &&
        (plan.mode === 'literal' ? matchesHay(doc.litVerseBlob, q, tokens) : true);

      const kind = classifyDharaniEntryKind(entry);
      let score = 20;
      if (match.noteOnly && !match.clusterTier && !match.relaxedStemHit) {
        score = doc.hasSubstantiveContent ? 14 : 6;
      } else {
        const directMultiTokenDbTitle =
          tokens.length > 1 && !titleMatch && matchesHay(`${dbHay} ${titleHay}`, q, tokens);
        const hasDirectTitle = titleMatch || directMultiTokenDbTitle;

        if (titleHay === q) score += 165;
        else if (titleHay.startsWith(q)) score += 125;
        else if (titleHay.includes(q)) score += 96;
        else if (titleMatch) score += 90;
        else if (directMultiTokenDbTitle) score += 84;
        if (dbOrNoMatch) score += 80;
        if (deityMatch) score += 50;
        if (verseBlobHit) score += 38;
        if (match.clusterTier === 'exact-id') score += hasDirectTitle ? 120 : 186;
        else if (match.clusterTier === 'title') score += hasDirectTitle ? 56 : 116;
        else if (match.clusterTier === 'deity') score += hasDirectTitle ? 22 : 66;
        else if (!hasDirectTitle && match.relaxedStemHit === 'title') {
          score += 86 + genreAffinityBonus(doc.litTitle, plan.relaxedSuffixKind);
        } else if (!hasDirectTitle && match.relaxedStemHit === 'core') {
          score += 44;
        }
      }
      if (!match.noteOnly || match.clusterTier || match.relaxedStemHit) {
        if (doc.contentChars >= 2000) score += 24;
        else if (doc.contentChars >= 800) score += 21;
        else if (doc.contentChars >= 400) score += 18;
        else if (doc.contentChars >= 120) score += 14;
        else if (doc.contentChars >= 40) score += 8;
        else if (doc.contentChars >= 20) score += 3;
        if (
          kind === 'dharani-sanskrit' ||
          Boolean(entry.provenance.cbetaInterlinearTokens && entry.provenance.cbetaInterlinearTokens.length > 0)
        ) {
          score += 6;
        }
        if (doc.dbId === 'gretil_canon') score += 6;
      }

      const weakNoteOnly = match.noteOnly && !match.clusterTier && !match.relaxedStemHit;
      unifiedScored.push({
        score,
        codeId: entry.taishoNo || entry.id,
        tier: weakNoteOnly ? 2 : 0,
        build: () => {
          let matchedVerse: DharaniEntry['verses'][number] | undefined;
          if (verseBlobHit && entry.verses.length > 0) {
            const versesHay =
              plan.mode === 'literal' ? ensureLitVerses(entry, doc) : ensurePhonVerses(entry, doc);
            const vIdx = versesHay.findIndex((vStr) => matchesHay(vStr, q, tokens));
            if (vIdx >= 0) matchedVerse = entry.verses[vIdx];
          }
          return toCanonSuggestionItem(entry, matchedVerse);
        },
      });
    }
  }

  // 2. CBETA Full Canon scriptures (inverted-index pruned!)
  if (scope === 'all' || scope === 'sutra' || scope === 'sutra-text' || scope === 'sutra-title') {
    const canonCands = getCanonCandidatesForPlan(canonPool, plan, rawLower);
    const canonIterCount = canonCands !== null ? canonCands.length : loadedCanonCatalogIndex.length;

    for (let k = 0; k < canonIterCount; k++) {
      const c = loadedCanonCatalogIndex[canonCands !== null ? canonCands[k] : k];
      const match = matchCanonItemAgainstPlan(c, plan, rawLower);
      if (!match) continue;

      const titleH = plan.mode === 'literal' ? c.litTitle : getCanonPhon(c).phonTitle;

      let s = 26;
      if (c.normId === rawLower || c.shortAliases.includes(rawLower)) s += 195;
      else if (titleH === q) s += 160;
      else if (titleH.startsWith(q)) s += 120;
      else if (titleH.includes(q)) s += 90;
      if (match.clusterTier === 'exact-id') s += 160;
      else if (match.clusterTier === 'title') s += 92;
      else if (match.relaxedStemHit && !match.directLiteral) {
        s += 82 + genreAffinityBonus(c.litTitle, plan.relaxedSuffixKind);
      }
      s += canonAuthorityBonus(c, q);
      if (c.raw.dharani > 0 && (match.clusterTier === 'exact-id' || plan.relaxedSuffixKind === 'dharani')) {
        s += 8;
      }

      const hasDh = c.raw.dharani > 0;
      const explicitCanonId =
        match.clusterTier === 'exact-id' || c.normId === rawLower || c.shortAliases.includes(rawLower);
      unifiedScored.push({
        score: s,
        codeId: c.raw.id,
        tier: explicitCanonId ? 0 : 1,
        build: () => ({
          kind: 'canon-scripture',
          canonItem: c.raw,
          dbId: 'cbeta_canon',
          dbLabelZh: 'CBETA 藏经',
          titleZh: `《${c.raw.title}》`,
          taishoNo: c.raw.id,
          matchTypeLabel: `CBETA 藏经 · ${c.raw.id}`,
          snippetPrimary: `${c.raw.byline || '藏经原典'} · 全文 ${(c.raw.chars || 0).toLocaleString()} 字`,
          snippetSecondary: hasDh ? `含 ${c.raw.dharani} 段古汉咒语` : '纯经文原典',
        }),
      });
    }
  }

  unifiedScored.sort(
    (a, b) =>
      (preferDharaniDb ? a.tier - b.tier : 0) ||
      b.score - a.score ||
      a.codeId.localeCompare(b.codeId)
  );

  const results: SearchSuggestionItem[] = [];
  const maxMainSlots = limit <= 12 ? limit : Math.max(12, limit - 6);
  for (let i = 0; i < unifiedScored.length && results.length < maxMainSlots; i++) {
    results.push(unifiedScored[i].build());
  }

  // 3. Specialized 12DB records (inverted-index pruned + O(1) entry linking!)
  if (
    results.length < limit &&
    loadedSpecialized12DbRecords.length > 0 &&
    (scope === 'all' || scope === 'dharani' || scope === 'dharani-sanskrit')
  ) {
    const specIdx = getOrBuildSpec12SearchIndex();
    const specCands = specIdx.litIndex.queryTokens(q, tokens);
    const specIterCount = specCands !== null ? specCands.length : specIdx.records.length;

    const existingTitles = new Set(results.map((r) => normalizeLiteralSearchText(r.titleZh)));
    let added12Db = 0;
    for (let k = 0; k < specIterCount; k++) {
      if (results.length >= limit || added12Db >= 3) break;
      const hit = specIdx.records[specCands !== null ? specCands[k] : k];
      if (hit.dbId === 'baseline') continue;
      if (scope === 'dharani-sanskrit' && !hit.sanskritIast) continue;
      if (!matchesHay(hit.normHay, q, tokens)) continue;

      const normHitTitle = normalizeLiteralSearchText(hit.title);
      if (existingTitles.has(normHitTitle)) continue;
      existingTitles.add(normHitTitle);

      const dbMeta = DB_BADGE_MAP[hit.dbId] || {
        labelZh: `DB${hit.databaseNumber} · 国际梵典数据库`,
        tab: 'hub' as ActiveWorkspaceTab,
      };
      const dbGroupId = normalizeDatabaseGroupId(hit.dbId) || undefined;

      // Fast O(1) lookup via entryIdxById & byCanonId before falling back
      let linkedEntry: DharaniEntry | undefined;
      const exactIdx = entryPool.entryIdxById.get(hit.id);
      if (exactIdx !== undefined) {
        linkedEntry = safeEntries[exactIdx];
      } else if (hit.canonicalRefs && hit.canonicalRefs.length > 0) {
        for (const ref of hit.canonicalRefs) {
          const refArr = entryPool.byCanonId.get(ref.toLowerCase());
          if (refArr && refArr.length > 0) {
            linkedEntry = safeEntries[refArr[0]];
            break;
          }
        }
      }

      results.push({
        kind: linkedEntry ? 'canon-entry' : 'global-12db-hit',
        entry: linkedEntry,
        dbId: dbGroupId,
        dbLabelZh: dbMeta.labelZh,
        targetTab: dbMeta.tab,
        titleZh: hit.title,
        taishoNo: (hit.canonicalRefs && hit.canonicalRefs[0]) || hit.id,
        matchTypeLabel: dbMeta.labelZh,
        snippetPrimary: hit.sanskritIast ? sliceCp(hit.sanskritIast, 76) : sliceCp(hit.snippet, 76),
        snippetSecondary: `${hit.subtitle} · ${hit.chineseText || hit.tibetanText || sliceCp(hit.snippet, 48)}`,
      });
      added12Db++;
    }
  }

  // 4. Taishō Mikkyō index hits (inverted-index pruned — 50x faster!)
  let finalOut: SearchSuggestionItem[] = results;
  if (
    loadedTaishoIndex.length > 0 &&
    (scope === 'all' || scope === 'sutra' || scope === 'sutra-text' || scope === 'sutra-title')
  ) {
    const existingCanonIds = new Set<string>();
    for (const r of results) {
      if (r.canonItem?.id) existingCanonIds.add(r.canonItem.id.toLowerCase());
    }
    const taishoPool = getOrBuildTaishoSearchIndex();
    const taishoCands = getTaishoCandidatesForPlan(taishoPool, plan);
    const tIterCount = taishoCands !== null ? taishoCands.length : taishoPool.items.length;
    const normTrimmedLit = normalizeLiteralSearchText(trimmed);

    const taishoHits: Array<{ titleHit: boolean; item: SearchSuggestionItem }> = [];
    for (let k = 0; k < tIterCount; k++) {
      const idx = taishoCands !== null ? taishoCands[k] : k;
      const ts = taishoPool.items[idx];
      const normId = ts.id.toLowerCase();
      if (existingCanonIds.has(normId)) continue;
      const litTitle = taishoPool.litTitles[idx];
      if (!matchTaishoAgainstPlan(ts, litTitle, plan)) continue;

      const titleHit =
        litTitle.includes(normTrimmedLit) ||
        plan.clusters.some((cl) => Boolean(matchesClusterAgainstCanonItem(cl, { normId, litTitle })));
      taishoHits.push({
        titleHit,
        item: {
          kind: 'taisho-scripture',
          taishoScriptureId: ts.id,
          dbId: 'cbeta_canon',
          dbLabelZh: 'CBETA 大正藏',
          titleZh: `【大正藏原典】${ts.titleZh}`,
          taishoNo: `${ts.id} (${ts.vol})`,
          matchTypeLabel: `CBETA 大正藏 · ${ts.id}`,
          snippetPrimary: `译者：${ts.translator}`,
          snippetSecondary: ts.sampleDharanis[0]
            ? `原典咒句：${sliceCp(ts.sampleDharanis[0], 72)}`
            : `CBETA 经号 ${ts.id}.xml 原文全文`,
        },
      });
    }
    if (taishoHits.length > 0) {
      taishoHits.sort((a, b) => Number(b.titleHit) - Number(a.titleHit));
      const reserved = Math.min(taishoHits.length, Math.max(2, Math.floor(limit / 4)));
      const head = results.slice(0, Math.max(0, limit - reserved));
      finalOut = [...head, ...taishoHits.slice(0, limit - head.length).map((h) => h.item)];
    } else {
      finalOut = results.slice(0, limit);
    }
  } else {
    finalOut = results.slice(0, limit);
  }

  const cacheKey = `${limit}|${scope}|${preferDharaniDb ? 1 : 0}|${trimmed}`;
  if (SUGGESTIONS_LRU.size >= MAX_QUERY_LRU) {
    const oldest = SUGGESTIONS_LRU.keys().next().value;
    if (oldest !== undefined) SUGGESTIONS_LRU.delete(oldest);
  }
  SUGGESTIONS_LRU.set(cacheKey, {
    entriesRef: entries,
    canonRef: loadedCanonCatalogIndex,
    taishoGen: taishoIndexGeneration,
    spec12Gen: spec12Generation,
    result: finalOut,
  });

  return finalOut;
}
