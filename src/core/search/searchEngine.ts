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
import { devanagariToIast, siddhamToIast, stripDiacritics } from '../sanskrit/transliterator';
import { foldCjkPhonetic, foldCjkVariant } from './cjkFold';
import {
  extractCanonicalIds,
  lookupCanonicalClustersForQuery,
  matchesClusterAgainstCanonItem,
  matchesClusterAgainstEntry,
  stripBuddhistGenreSuffix,
  type CompiledCanonicalCluster,
} from './canonicalConcordance';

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

const ENTRY_KIND_CACHE = new WeakMap<DharaniEntry, DharaniEntryKind>();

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

const TANG_INLINE_NOTE_RE =
  /[(（[【〔〈<](?:[一二三四五六七八九十百千万〇]+句?|(?:(?:[去上入平]|引)?(?:二|三|四)合(?:[、,，]?[去上入平]?[声聲]?引?)?)|[去上入平](?:[声聲音]?引?)|引(?:[声聲去上入平]|二合)?|[長长][声聲]?|[重輕轻紧緊]呼?|[半鼻]音?|彈舌|弹舌|轉舌|转舌|切身(?:[、,，]?下同)?|下同|同上(?:二合|音)?|同前|反|切|反切|音[^()（）\[\]【】]{1,2}|[^()（）\[\]【】]{1,2}[反切])[)）\]】〕〉>]/gu;

const BRACKET_PUNCT_RE = /[()（）\[\]【】〔〕〈〉《》「」『』]/g;

function precleanCommon(raw: string, stripTangInlineNotes = true): string {
  let cleaned = stripDiacritics(raw.normalize('NFKC'));
  if (stripTangInlineNotes) {
    cleaned = cleaned.replace(TANG_INLINE_NOTE_RE, '');
  }
  const base = cleaned
    .replace(BRACKET_PUNCT_RE, '')
    .replace(/\u3000/g, ' ')
    .replace(/(?<=\p{Script=Han})\s+(?=\p{Script=Han})/gu, '');
  return base
    .toLowerCase()
    .replace(/sh/g, 's')
    .replace(/w/g, 'v')
    .replace(/ee/g, 'i')
    .replace(/oo/g, 'u')
    // Collapse genuine doubled letters (e.g. buddha->budha, sutta->suta) without collapsing degenerate runs like "aaaa..." to "a"
    .replace(/([a-z])\1+/g, (m, ch: string) => (m.length === 2 ? ch : m));
}

const DEVANAGARI_SPAN_RE = /[\u0900-\u097F]+/g;
const SIDDHAM_SPAN_RE = /[\u{11580}-\u{115FF}]+/gu;

function transcodeIndicSpansToIast(input: string): string {
  let out = input;
  if (/[\u0900-\u097F]/.test(out)) {
    out = out.replace(DEVANAGARI_SPAN_RE, (span) => {
      try {
        return devanagariToIast(span) || span;
      } catch {
        return span;
      }
    });
  }
  if (/[\u{11580}-\u{115FF}]/u.test(out)) {
    out = out.replace(SIDDHAM_SPAN_RE, (span) => {
      try {
        return siddhamToIast(span) || span;
      } catch {
        return span;
      }
    });
  }
  return out;
}

function precleanSearchInput(input: string): string {
  const raw = (input || '').replace(/[₍₎]/g, '');
  const transcoded = transcodeIndicSpansToIast(raw);
  return precleanCommon(transcoded, true);
}

/**
 * Fast corpus-document normalizer: skips Devanagari/Siddhaṃ -> IAST transcoding
 * because indexed corpus entries already include `v.iast` alongside original Indic glyphs,
 * while user queries in Devanagari/Siddhaṃ are transcoded via `precleanSearchInput`.
 */
function normalizeIndexedLiteralText(input: string): string {
  if (!input) return '';
  return foldCjkVariant(precleanCommon(input.replace(/[₍₎]/g, ''), true));
}

export function normalizeLiteralSearchText(input: string): string {
  return foldCjkVariant(precleanSearchInput(input));
}

export function normalizeSearchText(input: string): string {
  return foldCjkPhonetic(precleanSearchInput(input));
}

/**
 * Tokenizes a user search query BEFORE Han-space collapsing so Google-style multi-keyword
 * queries like "房山石经 大白伞盖" stay 2 distinct AND-tokens ["房山石经", "大白伞盖"]!
 * For Devanāgarī / Siddhaṃ tokens, produces OR-alternatives `[iastToken, nativeToken]` so
 * native-script queries match both IAST-indexed entries and native-script entries!
 */
function parseUserQueryLiteral(trimmed: string): {
  q: string;
  tokens: string[];
  tokenAlts?: string[][];
} {
  const hasIndic = /[\u0900-\u097F]/.test(trimmed) || /[\u{11580}-\u{115FF}]/u.test(trimmed);
  const rawParts = trimmed.split(/[\s\u3000]+/).filter(Boolean);
  if (rawParts.length <= 1) {
    const q = normalizeLiteralSearchText(trimmed).replace(/\s+/g, ' ').trim();
    const tokens = q ? Array.from(new Set(q.split(/\s+/).filter(Boolean))) : [];
    if (hasIndic && tokens.length > 0) {
      const nativeNorm = normalizeIndexedLiteralText(trimmed).replace(/\s+/g, ' ').trim();
      if (nativeNorm && nativeNorm !== q && tokens.length === 1) {
        return { q, tokens, tokenAlts: [[tokens[0], nativeNorm]] };
      }
    }
    return { q, tokens };
  }
  const allNormTokens: string[] = [];
  const tokens: string[] = [];
  const seenTokens = new Set<string>();
  const tokenAlts: string[][] = [];
  const seenAltKeys = new Set<string>();
  const partCache = new Map<string, { subs: string[]; partHasIndic: boolean; nativeNorm: string }>();
  let anyAlt = false;

  for (let pi = 0; pi < rawParts.length; pi++) {
    const part = rawParts[pi];
    let parsed = partCache.get(part);
    if (!parsed) {
      const normPart = normalizeLiteralSearchText(part).replace(/\s+/g, ' ').trim();
      const subs = normPart ? normPart.split(/\s+/).filter(Boolean) : [];
      const partHasIndic = hasIndic && (/[\u0900-\u097F]/.test(part) || /[\u{11580}-\u{115FF}]/u.test(part));
      const nativeNorm = partHasIndic ? normalizeIndexedLiteralText(part).replace(/\s+/g, ' ').trim() : '';
      parsed = { subs, partHasIndic, nativeNorm };
      partCache.set(part, parsed);
    }
    const { subs, partHasIndic, nativeNorm } = parsed;
    for (let si = 0; si < subs.length; si++) {
      const sub = subs[si];
      allNormTokens.push(sub);
      if (!seenTokens.has(sub)) {
        seenTokens.add(sub);
        tokens.push(sub);
      }
      const alts =
        partHasIndic && subs.length === 1 && nativeNorm && nativeNorm !== sub
          ? [sub, nativeNorm]
          : [sub];
      if (alts.length > 1) anyAlt = true;
      const altKey = alts.length > 1 ? `${alts[0]}\0${alts[1]}` : alts[0];
      if (!seenAltKeys.has(altKey)) {
        seenAltKeys.add(altKey);
        tokenAlts.push(alts);
      }
    }
  }
  return { q: allNormTokens.join(' '), tokens, tokenAlts: anyAlt ? tokenAlts : undefined };
}

function parseUserQueryPhonetic(trimmed: string): { q: string; tokens: string[] } {
  const rawParts = trimmed.split(/[\s\u3000]+/).filter(Boolean);
  if (rawParts.length <= 1) {
    const q = normalizeSearchText(trimmed).replace(/\s+/g, ' ').trim();
    return { q, tokens: q ? Array.from(new Set(q.split(/\s+/).filter(Boolean))) : [] };
  }
  const allNormTokens: string[] = [];
  const tokens: string[] = [];
  const seenTokens = new Set<string>();
  const partCache = new Map<string, string[]>();
  for (let pi = 0; pi < rawParts.length; pi++) {
    const part = rawParts[pi];
    let subs = partCache.get(part);
    if (!subs) {
      const normPart = normalizeSearchText(part).replace(/\s+/g, ' ').trim();
      subs = normPart ? normPart.split(/\s+/).filter(Boolean) : [];
      partCache.set(part, subs);
    }
    for (let si = 0; si < subs.length; si++) {
      const sub = subs[si];
      allNormTokens.push(sub);
      if (!seenTokens.has(sub)) {
        seenTokens.add(sub);
        tokens.push(sub);
      }
    }
  }
  return { q: allNormTokens.join(' '), tokens };
}

export function relaxedCjkQueries(normQuery: string): string[] {
  const chars = Array.from(normQuery);
  if (chars.length < 3 || !chars.every((c) => /\p{Script=Han}/u.test(c))) return [];
  const out: string[] = [];
  for (let n = chars.length - 1; n >= 2; n--) out.push(chars.slice(0, n).join(''));
  return out;
}

/**
 * Lightweight literal search doc built first (2-3x faster & smaller than eager phonetic folding).
 * Phonetic fields (`phon*`) and per-verse arrays (`litVerses` / `phonVerses`) are computed lazily
 * ONLY when needed!
 */
interface IndexedLiteralDoc {
  entryId: string;
  dbId: DatabaseGroupId;
  litTitle: string;
  litDbAndNo: string;
  litDeity: string;
  litNotes: string;
  litVerseBlob: string;
  /** Substantive searchable fields excluding peripheral manuscriptNotesZh/editionCitation */
  litCore: string;
  litFull: string;
  canonIds: Set<string>;
  shortCanonAliases: string[];
  hasSubstantiveContent: boolean;
  contentChars: number;
  litVerses?: string[];
  phonTitle?: string;
  phonDbAndNo?: string;
  phonDeity?: string;
  phonFull?: string;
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
  litHay?: string;
}

export interface CloudSearchIndexPayload {
  version?: string;
  entries?: PrebuiltEntrySearchRecord[];
  specialized12DbRecords?: Specialized12DbSearchRecord[];
}

let loadedTaishoIndex: Array<TaishoMikkyoFileEntry & { normHay?: string; litHay?: string }> = [];
let loadedSpecialized12DbRecords: Specialized12DbSearchRecord[] = [];
let loadedCanonCatalogIndex: IndexedCanonItem[] = [];

export function hydrateCloudSearchIndex(payload: CloudSearchIndexPayload): void {
  if (Array.isArray(payload.specialized12DbRecords)) {
    loadedSpecialized12DbRecords = payload.specialized12DbRecords;
  }
}

export function hydrateTaishoSearchIndex(
  items: Array<TaishoMikkyoFileEntry & { normHay?: string; litHay?: string }>
): void {
  if (Array.isArray(items)) {
    loadedTaishoIndex = items;
  }
}

export function hydrateCanonCatalogForSearch(items: CanonCatalogItem[]): void {
  if (!Array.isArray(items) || items.length === 0) return;
  loadedCanonCatalogIndex = items.map(getIndexedCanonItem);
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

function getRawVerseTextForIndex(entry: DharaniEntry, v: DharaniEntry['verses'][number], chineseOnly: boolean): string {
  const classicalDesc = Object.getOwnPropertyDescriptor(v, 'classicalTranslitZh');
  const classicalStr =
    classicalDesc && 'value' in classicalDesc ? String(classicalDesc.value || '') : '';
  if (chineseOnly) {
    return `${classicalStr} ${v.tangNoteZh || ''}`;
  }
  const modernDesc = Object.getOwnPropertyDescriptor(v, 'modernPhoneticZh');
  const modernStr = modernDesc && 'value' in modernDesc ? String(modernDesc.value || '') : '';
  return `${v.iast} ${v.siddhamOriginal || ''} ${v.devanagariOriginal || ''} ${v.diplomaticOriginal || ''} ${classicalStr} ${modernStr} ${v.meaningZh || ''}`;
}

function deriveShortCanonAliases(canonIds: Set<string>): string[] {
  const aliases = new Set<string>();
  for (const cid of canonIds) {
    const m = cid.match(/^([a-z]{1,2})\d{2,3}n([0-9]+)([a-z]?)$/i);
    if (!m) continue;
    const col = m[1].toLowerCase();
    const padded = m[2];
    const shortNum = padded.replace(/^0+/, '') || padded;
    const suf = (m[3] || '').toLowerCase();
    aliases.add(`${col}${padded}${suf}`);
    aliases.add(`${col}${shortNum}${suf}`);
    if (suf) {
      aliases.add(`${col}${padded}`);
      aliases.add(`${col}${shortNum}`);
    }
  }
  return Array.from(aliases);
}

function getIndexedEntryDoc(entry: DharaniEntry): IndexedLiteralDoc {
  const cached = ENTRY_INDEX_CACHE.get(entry);
  if (cached) return cached;

  const dbId = resolveEntryDatabaseId(entry);
  const dbMeta = getDatabaseMeta(dbId);
  const chineseOnly = isClassicalChineseOnlyEntry(entry);

  const canonIds = extractCanonicalIds(entry.taishoNo, entry.provenance.cbetaId);
  const shortCanonAliases = deriveShortCanonAliases(canonIds);

  const sktTitle = chineseOnly ? '' : entry.titleSanskritIast || '';
  const compactSktTitle =
    sktTitle &&
    /(?:^|\s)[a-zāīūṛṝḷḹēōṃḥṅñṭḍṇśṣ]{1,3}\s+[a-zāīūṛṝḷḹēōṃḥṅñṭḍṇśṣ]{1,3}\s+[a-zāīūṛṝḷḹēōṃḥṅñṭḍṇśṣ]{1,3}(?:\s|$)/i.test(
      sktTitle
    )
      ? sktTitle.replace(/\s+/g, '')
      : '';
  const rawTitle = `${entry.titleZh} ${sktTitle} ${compactSktTitle} ${entry.titleEnglish}`;
  const rawDbAndNo = `${dbMeta.labelZh} ${dbMeta.shortLabelZh} ${entry.taishoNo} ${entry.provenance.cbetaId || ''} ${shortCanonAliases.join(' ')} ${entry.provenance.gretilFile || ''} ${entry.provenance.databaseId || ''} ${entry.provenance.databaseBadgeZh || ''}`;
  const rawDeity = `${entry.deityZh} ${entry.translatorZh} ${entry.sutraSourceZh}`;
  const rawNotes = `${entry.provenance.manuscriptNotesZh || ''} ${entry.provenance.editionCitation || ''}`;

  let contentChars = 0;
  const verseChunks: string[] = [];
  for (let i = 0; i < entry.verses.length; i++) {
    const v = entry.verses[i];
    const rawV = getRawVerseTextForIndex(entry, v, chineseOnly);
    const classicalDesc = Object.getOwnPropertyDescriptor(v, 'classicalTranslitZh');
    const classicalStr =
      classicalDesc && 'value' in classicalDesc ? String(classicalDesc.value || '') : '';
    const primaryText = chineseOnly
      ? classicalStr.replace(/[（(][^）)]*[）)]|[｜|\s]/g, '')
      : (v.iast || v.diplomaticOriginal || classicalStr).replace(/\s+/g, '');
    contentChars += primaryText.length;
    verseChunks.push(rawV);
  }

  const litTitle = normalizeIndexedLiteralText(rawTitle);
  const litDbAndNo = normalizeIndexedLiteralText(rawDbAndNo);
  const litDeity = normalizeIndexedLiteralText(rawDeity);
  const litNotes = normalizeIndexedLiteralText(rawNotes);
  const litVerseBlob = verseChunks.length > 0 ? normalizeIndexedLiteralText(verseChunks.join(' ')) : '';
  const litCore = `${litTitle} ${litDbAndNo} ${litDeity} ${litVerseBlob}`;
  const litFull = `${litCore} ${litNotes}`;
  const hasSubstantiveContent = entry.verses.length > 0 || contentChars >= 12;

  const doc: IndexedLiteralDoc = {
    entryId: entry.id,
    dbId,
    litTitle,
    litDbAndNo,
    litDeity,
    litNotes,
    litVerseBlob,
    litCore,
    litFull,
    canonIds,
    shortCanonAliases,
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
      normalizeIndexedLiteralText(getRawVerseTextForIndex(entry, v, chineseOnly))
    );
  }
  return doc.litVerses;
}

function ensurePhonDoc(entry: DharaniEntry, doc: IndexedLiteralDoc): {
  phonTitle: string;
  phonDbAndNo: string;
  phonDeity: string;
  phonFull: string;
} {
  if (doc.phonFull === undefined) {
    doc.phonTitle = foldCjkPhonetic(doc.litTitle);
    doc.phonDbAndNo = foldCjkPhonetic(doc.litDbAndNo);
    doc.phonDeity = foldCjkPhonetic(doc.litDeity);
    const phonVerseBlob = foldCjkPhonetic(doc.litVerseBlob);
    doc.phonFull = `${doc.phonTitle} ${doc.phonDbAndNo} ${doc.phonDeity} ${phonVerseBlob}`;
  }
  return {
    phonTitle: doc.phonTitle!,
    phonDbAndNo: doc.phonDbAndNo!,
    phonDeity: doc.phonDeity!,
    phonFull: doc.phonFull,
  };
}

function ensurePhonVerses(entry: DharaniEntry, doc: IndexedLiteralDoc): string[] {
  if (!doc.phonVerses) {
    const litV = ensureLitVerses(entry, doc);
    doc.phonVerses = litV.map((s) => foldCjkPhonetic(s));
  }
  return doc.phonVerses;
}

/**
 * Background non-blocking idle warmup of the lightweight literal index so the user's
 * very first search keystroke is instantaneous (0ms freeze).
 */
let activeWarmupCancel: (() => void) | null = null;

export function scheduleIdleSearchIndexWarmup(entries: DharaniEntry[]): void {
  if (typeof window === 'undefined' || entries.length === 0) return;
  if (activeWarmupCancel) {
    activeWarmupCancel();
    activeWarmupCancel = null;
  }

  let cursor = 0;
  let cancelled = false;
  let timerId: number | null = null;
  const CHUNK_SIZE = 220;

  const step = () => {
    if (cancelled) return;
    const end = Math.min(entries.length, cursor + CHUNK_SIZE);
    for (; cursor < end; cursor++) {
      const e = entries[cursor];
      if (!ENTRY_INDEX_CACHE.has(e)) {
        getIndexedEntryDoc(e);
        classifyDharaniEntryKind(e);
      }
    }
    if (cursor < entries.length) {
      timerId = window.setTimeout(step, 24);
    }
  };

  timerId = window.setTimeout(step, 120);
  activeWarmupCancel = () => {
    cancelled = true;
    if (timerId !== null) window.clearTimeout(timerId);
  };
}

function tokensOf(q: string): string[] {
  const raw = q.split(/\s+/).filter(Boolean);
  return raw.length <= 1 ? raw : Array.from(new Set(raw));
}

const DIGIT_BOUNDARY_TOKEN_RE = /^(?:[a-z]{1,3}\d{2,4}[a-z]?|\d{2,4})$/;
const DIGIT_BOUNDARY_RE_CACHE = new Map<string, RegExp>();

interface TokensScanPlan {
  orderedTokens: string[];
  orderedRegexes: Array<RegExp | null> | null;
  hasDigitBoundary: boolean;
}

/** Cached per-tokens-array scan & boundary regex plan: computed ONCE per query! */
const TOKENS_SCAN_PLAN_CACHE = new WeakMap<string[], TokensScanPlan>();

function getDigitBoundaryRegex(tk: string): RegExp {
  let re = DIGIT_BOUNDARY_RE_CACHE.get(tk);
  if (!re) {
    const escaped = tk.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    re = /^\d+$/.test(tk)
      ? new RegExp(`(?<![1-9])${escaped}(?![0-9])`)
      : new RegExp(`(?<![a-z0-9])${escaped}(?![0-9])`);
    if (DIGIT_BOUNDARY_RE_CACHE.size > 512) DIGIT_BOUNDARY_RE_CACHE.clear();
    DIGIT_BOUNDARY_RE_CACHE.set(tk, re);
  }
  return re;
}

function getTokensScanPlan(tokens: string[]): TokensScanPlan {
  let cached = TOKENS_SCAN_PLAN_CACHE.get(tokens);
  if (cached) return cached;
  // Scan longest (most selective) tokens first so non-matching haystacks fail on the first check
  const orderedTokens =
    tokens.length > 1 ? [...tokens].sort((a, b) => b.length - a.length) : tokens;
  let hasDigitBoundary = false;
  let orderedRegexes: Array<RegExp | null> | null = null;
  for (let i = 0; i < orderedTokens.length; i++) {
    const tk = orderedTokens[i];
    if (DIGIT_BOUNDARY_TOKEN_RE.test(tk)) {
      if (!orderedRegexes) orderedRegexes = new Array<RegExp | null>(orderedTokens.length).fill(null);
      orderedRegexes[i] = getDigitBoundaryRegex(tk);
      hasDigitBoundary = true;
    }
  }
  cached = { orderedTokens, orderedRegexes, hasDigitBoundary };
  TOKENS_SCAN_PLAN_CACHE.set(tokens, cached);
  return cached;
}

function tokenMatchesHay(hay: string, tk: string): boolean {
  if (!tk) return true;
  if (!hay.includes(tk)) return false;
  if (DIGIT_BOUNDARY_TOKEN_RE.test(tk)) {
    return getDigitBoundaryRegex(tk).test(hay);
  }
  return true;
}

function matchesHay(hay: string, q: string, tokens: string[], tokenAlts?: string[][]): boolean {
  if (!q) return true;
  const plan = getTokensScanPlan(tokens);
  if (tokenAlts && tokenAlts.length > 0) {
    for (let i = 0; i < tokenAlts.length; i++) {
      const alts = tokenAlts[i];
      let matched = false;
      for (let j = 0; j < alts.length; j++) {
        const a = alts[j];
        if (!hay.includes(a)) continue;
        if (plan.hasDigitBoundary && DIGIT_BOUNDARY_TOKEN_RE.test(a) && !getDigitBoundaryRegex(a).test(hay)) {
          continue;
        }
        matched = true;
        break;
      }
      if (!matched) return false;
    }
    return true;
  }
  const ordered = plan.orderedTokens;
  if (ordered.length === 0) return hay.includes(q);
  const regexes = plan.orderedRegexes;
  if (!regexes) {
    for (let i = 0; i < ordered.length; i++) {
      if (!hay.includes(ordered[i])) return false;
    }
    return true;
  }
  for (let i = 0; i < ordered.length; i++) {
    if (!hay.includes(ordered[i])) return false;
    const re = regexes[i];
    if (re && !re.test(hay)) return false;
  }
  return true;
}

function taishoLitHay(ts: TaishoMikkyoFileEntry & { litHay?: string }): string {
  if (!ts.litHay) {
    const shortAlias = ts.id.replace(/^(T)\d{2}n0*/i, '$1').toLowerCase();
    ts.litHay = normalizeLiteralSearchText(
      `${ts.id} ${shortAlias} ${ts.titleZh} ${ts.titleTrad} ${ts.translator} ${(ts.blockTitles || []).join(' ')} ${ts.sampleDharanis.join(' ')}`
    );
  }
  return ts.litHay;
}

function taishoPhonHay(ts: TaishoMikkyoFileEntry & { normHay?: string }): string {
  return (
    ts.normHay ||
    normalizeSearchText(
      `${ts.id} ${ts.titleZh} ${ts.titleTrad} ${ts.translator} ${(ts.blockTitles || []).join(' ')} ${ts.sampleDharanis.join(' ')}`
    )
  );
}

interface ResolvedQueryPlan {
  mode: 'literal' | 'phonetic';
  q: string;
  tokens: string[];
  tokenAlts?: string[][];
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
  entry: DharaniEntry,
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
    const phonHit = matchesHay(ensurePhonDoc(entry, doc).phonFull, plan.q, plan.tokens);
    if (!phonHit) return null;
    return {
      directLiteral: false,
      noteOnly: false,
      clusterTier: null,
      relaxedStemHit: null,
      phoneticMatch: true,
    };
  }

  const directCore = matchesHay(doc.litCore, plan.q, plan.tokens, plan.tokenAlts);
  const directFull =
    directCore || (doc.litNotes ? matchesHay(doc.litFull, plan.q, plan.tokens, plan.tokenAlts) : false);
  const noteOnly = !directCore && directFull;

  let clusterTier: 'exact-id' | 'title' | 'deity' | null = null;
  if (plan.clusters.length > 0) {
    clusterTier = bestEntryClusterTier(plan.clusters, doc);
  } else if (plan.hasTokenClusters && plan.tokens.length > 1) {
    let allTokensMatch = true;
    let bestTokenTier: 'exact-id' | 'title' | 'deity' | null = null;
    for (let ti = 0; ti < plan.tokens.length; ti++) {
      const tk = plan.tokens[ti];
      const alts = plan.tokenAlts?.[ti];
      const litHit = alts ? alts.some((a) => tokenMatchesHay(doc.litCore, a)) : tokenMatchesHay(doc.litCore, tk);
      const tClusters = plan.tokenClusters[ti];
      let tier: 'exact-id' | 'title' | 'deity' | null = null;
      if (tClusters && tClusters.length > 0) {
        tier = bestEntryClusterTier(tClusters, doc);
        if (tier && (!bestTokenTier || TIER_RANK[tier] > TIER_RANK[bestTokenTier])) {
          bestTokenTier = tier;
        }
      }
      const noteHit = alts ? alts.some((a) => tokenMatchesHay(doc.litNotes, a)) : tokenMatchesHay(doc.litNotes, tk);
      if (litHit || tier || noteHit) continue;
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
    else if (doc.litCore.includes(plan.relaxedLitStem)) relaxedStemHit = 'core';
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

  const directLiteral =
    matchesHay(c.litHay, plan.q, plan.tokens, plan.tokenAlts) ||
    (rawLower.length <= 16 && DIGIT_BOUNDARY_TOKEN_RE.test(rawLower)
      ? tokenMatchesHay(c.normId, rawLower)
      : rawLower.length <= 32 && c.normId.includes(rawLower));

  let clusterTier: 'exact-id' | 'title' | null = null;
  if (plan.clusters.length > 0) {
    clusterTier = bestCanonClusterTier(plan.clusters, c);
  } else if (plan.hasTokenClusters && plan.tokens.length > 1) {
    let allTokensMatch = true;
    let bestTokenTier: 'exact-id' | 'title' | null = null;
    for (let ti = 0; ti < plan.tokens.length; ti++) {
      const tk = plan.tokens[ti];
      const alts = plan.tokenAlts?.[ti];
      const litHit = alts ? alts.some((a) => tokenMatchesHay(c.litHay, a)) : tokenMatchesHay(c.litHay, tk);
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
  ts: TaishoMikkyoFileEntry & { normHay?: string; litHay?: string },
  plan: ResolvedQueryPlan
): boolean {
  if (!plan.q) return true;
  if (plan.mode === 'phonetic') {
    return matchesHay(taishoPhonHay(ts), plan.q, plan.tokens);
  }
  const litH = taishoLitHay(ts);
  if (matchesHay(litH, plan.q, plan.tokens, plan.tokenAlts)) return true;
  if (plan.clusters.length > 0) {
    const normId = ts.id.toLowerCase();
    const litTitle = normalizeLiteralSearchText(`${ts.titleZh} ${ts.titleTrad || ''}`);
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

function resolveQueryPlan(
  rawEntries: DharaniEntry[],
  rawQuery: string,
  canonListOverride?: IndexedCanonItem[]
): ResolvedQueryPlan {
  const entries = Array.isArray(rawEntries) ? rawEntries : [];
  const canonList = canonListOverride ?? loadedCanonCatalogIndex;
  const trimmed = rawQuery.trim();
  if (!trimmed) return EMPTY_QUERY_PLAN;

  const { q: litQ, tokens: litTokens, tokenAlts: litTokenAlts } = parseUserQueryLiteral(trimmed);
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
      tokenAlts: litTokenAlts,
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
      tokenAlts: litTokenAlts,
      clusters: [],
      tokenClusters,
      hasTokenClusters: true,
      relaxedLitStem: null,
      relaxedSuffixKind: null,
      expandedTerms,
      highlightTerms,
    };
  }

  // 2. Scan substantive literal hits (ignoring note-only matches on verse-less pointer records
  //    so a single copyright/bibliography note can NEVER lock out suffix or phonetic fallback!)
  let substantiveTitleHits = 0;
  let anySubstantiveHit = false;
  let anyNoteOnlyHit = false;

  for (let i = 0; i < entries.length; i++) {
    const doc = getIndexedEntryDoc(entries[i]);
    if (matchesHay(doc.litCore, litQ, litTokens, litTokenAlts)) {
      anySubstantiveHit = true;
      if (
        matchesHay(doc.litTitle, litQ, litTokens, litTokenAlts) ||
        matchesHay(doc.litDbAndNo, litQ, litTokens, litTokenAlts)
      ) {
        substantiveTitleHits++;
        if (substantiveTitleHits >= 3) break;
      }
    } else if (!anyNoteOnlyHit && matchesHay(doc.litNotes, litQ, litTokens, litTokenAlts)) {
      anyNoteOnlyHit = true;
    }
  }

  if (substantiveTitleHits < 3) {
    for (let i = 0; i < canonList.length; i++) {
      if (matchesHay(canonList[i].litHay, litQ, litTokens, litTokenAlts)) {
        anySubstantiveHit = true;
        if (matchesHay(canonList[i].litTitle, litQ, litTokens, litTokenAlts)) {
          substantiveTitleHits++;
          if (substantiveTitleHits >= 3) break;
        }
      }
    }
  }

  if (!anySubstantiveHit) {
    for (let i = 0; i < loadedTaishoIndex.length; i++) {
      if (matchesHay(taishoLitHay(loadedTaishoIndex[i]), litQ, litTokens, litTokenAlts)) {
        anySubstantiveHit = true;
        break;
      }
    }
  }

  // 3. Generic Buddhist genre-suffix literal relaxation for long-tail queries (e.g. "深沙大将咒" -> "深沙大将")
  //    Triggered when literal title hits are absent or sparse (< 3), staying in pure LITERAL mode
  //    (Traditional/Simplified variant-folded, ZERO homophone false positives!).
  if (litTokens.length === 1 && substantiveTitleHits < 3) {
    const stripped = stripBuddhistGenreSuffix(litQ);
    if (stripped) {
      let stemMatches = false;
      for (let i = 0; i < entries.length; i++) {
        if (getIndexedEntryDoc(entries[i]).litCore.includes(stripped.stem)) {
          stemMatches = true;
          break;
        }
      }
      if (!stemMatches) {
        for (let i = 0; i < canonList.length; i++) {
          if (canonList[i].litTitle.includes(stripped.stem)) {
            stemMatches = true;
            break;
          }
        }
      }
      if (!stemMatches) {
        for (let i = 0; i < loadedTaishoIndex.length; i++) {
          if (taishoLitHay(loadedTaishoIndex[i]).includes(stripped.stem)) {
            stemMatches = true;
            break;
          }
        }
      }
      if (stemMatches) {
        return {
          mode: 'literal',
          q: litQ,
          tokens: litTokens,
          tokenAlts: litTokenAlts,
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
      tokenAlts: litTokenAlts,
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
  const parsedPhon = parseUserQueryPhonetic(trimmed);
  if (parsedPhon.q) {
    const pq = parsedPhon.q;
    const pTokens = parsedPhon.tokens;
    for (let i = 0; i < entries.length; i++) {
      const doc = getIndexedEntryDoc(entries[i]);
      if (matchesHay(ensurePhonDoc(entries[i], doc).phonFull, pq, pTokens)) {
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
    for (let i = 0; i < canonList.length; i++) {
      if (matchesHay(getCanonPhon(canonList[i]).phonHay, pq, pTokens)) {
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
    for (let i = 0; i < loadedTaishoIndex.length; i++) {
      if (matchesHay(taishoPhonHay(loadedTaishoIndex[i]), pq, pTokens)) {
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
  }

  // 5. Short CJK query literal prefix relaxation BEFORE noisy phonetic prefix relaxation
  if (litTokens.length === 1 && Array.from(litQ).length <= 8) {
    for (const rq of relaxedCjkQueries(litQ)) {
      let found = false;
      for (let i = 0; i < entries.length; i++) {
        if (getIndexedEntryDoc(entries[i]).litCore.includes(rq)) {
          found = true;
          break;
        }
      }
      if (!found) {
        for (let i = 0; i < canonList.length; i++) {
          if (canonList[i].litTitle.includes(rq)) {
            found = true;
            break;
          }
        }
      }
      if (!found) {
        for (let i = 0; i < loadedTaishoIndex.length; i++) {
          if (taishoLitHay(loadedTaishoIndex[i]).includes(rq)) {
            found = true;
            break;
          }
        }
      }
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
  if (parsedPhon.tokens.length <= 1 && parsedPhon.q) {
    for (const rq of relaxedCjkQueries(parsedPhon.q)) {
      const pTokens = tokensOf(rq);
      for (let i = 0; i < entries.length; i++) {
        const doc = getIndexedEntryDoc(entries[i]);
        if (matchesHay(ensurePhonDoc(entries[i], doc).phonFull, rq, pTokens)) {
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
      for (let i = 0; i < canonList.length; i++) {
        if (matchesHay(getCanonPhon(canonList[i]).phonHay, rq, pTokens)) {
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
      for (let i = 0; i < loadedTaishoIndex.length; i++) {
        if (matchesHay(taishoPhonHay(loadedTaishoIndex[i]), rq, pTokens)) {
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

export function filterDharanis(
  entries: DharaniEntry[],
  options: SearchFilterOptions
): DharaniEntry[] {
  const plan = resolveQueryPlan(entries, options.query);

  return entries.filter((entry) => {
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

    if (!plan.q) return !options.query.trim();

    const doc = getIndexedEntryDoc(entry);
    if (options.scope === 'notes') {
      return matchesHay(doc.litNotes, plan.q, plan.tokens);
    }
    const match = matchEntryAgainstPlan(entry, doc, plan);
    if (!match) return false;
    if (options.scope === 'sutra-title') {
      if (plan.mode === 'phonetic') {
        return matchesHay(ensurePhonDoc(entry, doc).phonTitle, plan.q, plan.tokens);
      }
      return (
        matchesHay(doc.litTitle, plan.q, plan.tokens) ||
        match.clusterTier === 'exact-id' ||
        match.clusterTier === 'title' ||
        match.relaxedStemHit === 'title'
      );
    }
    return true;
  });
}

function sliceCp(text: string | undefined | null, maxCodePoints: number): string {
  if (!text) return '';
  const arr = Array.from(text);
  if (arr.length <= maxCodePoints) return text;
  return `${arr.slice(0, maxCodePoints).join('')}…`;
}

function buildAuthenticEntrySnippet(
  entry: DharaniEntry,
  matchedVerse?: DharaniEntry['verses'][number]
): string {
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
  if (!trimmed) return entries;
  const plan = resolveQueryPlan(entries, trimmed, []);
  if (!plan.q) return [];

  const out: DharaniEntry[] = [];
  for (let i = 0; i < entries.length; i++) {
    const e = entries[i];
    const doc = getIndexedEntryDoc(e);
    if (matchEntryAgainstPlan(e, doc, plan)) {
      out.push(e);
    }
  }
  return out;
}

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

  const canonList =
    canonCatalog.length > 0
      ? canonCatalog.map(getIndexedCanonItem)
      : loadedCanonCatalogIndex;

  const plan = resolveQueryPlan(entries, trimmed, canonList);
  const q = plan.q;
  if (!q) {
    return {
      allHits: [],
      byDatabase: emptyMap,
      databaseCounts: [],
      totalCount: 0,
      mode: 'literal',
    };
  }
  const tokens = plan.tokens;
  const rawLower = trimmed.toLowerCase();
  const byDatabase = new Map<DatabaseGroupId, UnifiedDatabaseSearchHit[]>();

  const pushHit = (hit: UnifiedDatabaseSearchHit) => {
    const arr = byDatabase.get(hit.dbId);
    if (arr) arr.push(hit);
    else byDatabase.set(hit.dbId, [hit]);
  };

  // 1. Search all corpus entries (skip dynamic canon-scripture-* which are covered by canonCatalog)
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i];
    if (entry.id.startsWith('canon-scripture-')) continue;

    const doc = getIndexedEntryDoc(entry);
    const match = matchEntryAgainstPlan(entry, doc, plan);
    if (!match) continue;

    const titleHay = plan.mode === 'literal' ? doc.litTitle : ensurePhonDoc(entry, doc).phonTitle;
    const dbHay = plan.mode === 'literal' ? doc.litDbAndNo : ensurePhonDoc(entry, doc).phonDbAndNo;
    const deityHay = plan.mode === 'literal' ? doc.litDeity : ensurePhonDoc(entry, doc).phonDeity;

    const titleMatch = matchesHay(titleHay, q, tokens, plan.tokenAlts);
    const dbMatch = matchesHay(dbHay, q, tokens, plan.tokenAlts);
    const deityMatch = matchesHay(deityHay, q, tokens, plan.tokenAlts);
    const codeNorm = (entry.taishoNo || '').toLowerCase();
    const exactCodeMatch =
      codeNorm === rawLower ||
      (entry.provenance.cbetaId && entry.provenance.cbetaId.toLowerCase() === rawLower) ||
      doc.shortCanonAliases.includes(rawLower);

    const kind = classifyDharaniEntryKind(entry);
    let score = 20;
    if (match.noteOnly && !match.clusterTier && !match.relaxedStemHit) {
      // Peripheral note-only match (e.g. copyright/external pointer list with verses: [])
      score = doc.hasSubstantiveContent ? 16 : 8;
    } else {
      const directMultiTokenDbTitle =
        tokens.length > 1 && !titleMatch && matchesHay(`${dbHay} ${titleHay}`, q, tokens, plan.tokenAlts);
      const hasDirectTitle = titleMatch || directMultiTokenDbTitle;

      if (exactCodeMatch) score += 220;
      if (titleHay === q) score += 175;
      else if (titleHay.startsWith(q)) score += 130;
      else if (titleHay.includes(q)) score += 100;
      else if (titleMatch) score += 92;
      else if (directMultiTokenDbTitle) score += 86;
      if (dbMatch) score += 72;
      if (deityMatch) score += 45;

      // Canonical concordance scoring (strictly monotonic: direct literal title/DB matches
      // ALWAYS outrank synonym-expanded matches of the same clusterTier, while authoritative
      // primary scriptures decisively outrank peripheral texts and late commentaries)
      if (match.clusterTier === 'exact-id') {
        score += hasDirectTitle ? 120 : 186;
      } else if (match.clusterTier === 'title') {
        score += hasDirectTitle ? 58 : 118;
      } else if (match.clusterTier === 'deity') {
        score += hasDirectTitle ? 24 : 68;
      }

      // Generic literal Buddhist suffix stem match (e.g. "深沙大将咒" -> "深沙大将")
      if (!hasDirectTitle && !match.clusterTier && match.relaxedStemHit) {
        if (match.relaxedStemHit === 'title') {
          score += 88 + genreAffinityBonus(doc.litTitle, plan.relaxedSuffixKind);
        } else {
          score += 46;
        }
      }
    }

    // Check verse match lazily only when verse blob actually matches!
    let matchedVerseIndex: number | undefined;
    let hitCount = titleMatch || match.clusterTier || match.relaxedStemHit === 'title' ? 1 : 0;
    const matchedSnippets: string[] = [];

    const verseBlobHit =
      plan.mode === 'literal'
        ? matchesHay(doc.litVerseBlob, q, tokens, plan.tokenAlts)
        : match.phoneticMatch;

    if (verseBlobHit && entry.verses.length > 0) {
      const versesHay =
        plan.mode === 'literal' ? ensureLitVerses(entry, doc) : ensurePhonVerses(entry, doc);
      for (let vi = 0; vi < versesHay.length; vi++) {
        if (matchesHay(versesHay[vi], q, tokens, plan.tokenAlts)) {
          hitCount += 1;
          if (matchedVerseIndex === undefined) matchedVerseIndex = vi;
          if (matchedSnippets.length < 2) {
            matchedSnippets.push(buildAuthenticEntrySnippet(entry, entry.verses[vi]));
          }
        }
      }
      if (matchedVerseIndex !== undefined) score += 52;
    }

    if (matchedSnippets.length === 0) {
      matchedSnippets.push(buildAuthenticEntrySnippet(entry));
    }

    // Richness & authentic-witness tie-breaker: full complete dharani records with original
    // Sanskrit/Siddhaṃ (e.g. F28n1071 0006a14, 4,537 chars + 571 <cb:tt> Siddhaṃ tokens)
    // outrank Chinese-only editions (F27n1048), 1-line homage fragments (0006a13), and pointer notes!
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

  // 2. Search CBETA Full Canon Catalog (5,017 sutras) -> `cbeta_canon` database bucket
  const cbetaMeta = getDatabaseMeta('cbeta_canon');
  for (let i = 0; i < canonList.length; i++) {
    const c = canonList[i];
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

  // Sort inside each database & build unified allHits sorted purely by relevance (Google-style!)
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

  return {
    allHits,
    byDatabase,
    databaseCounts,
    totalCount: databaseCounts.reduce((acc, item) => acc + item.count, 0),
    mode: plan.mode,
    ...(plan.expandedTerms.length > 0 ? { expandedTerms: plan.expandedTerms } : {}),
    ...(plan.highlightTerms.length > 0 ? { highlightTerms: plan.highlightTerms } : {}),
  };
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

  const plan = resolveQueryPlan(entries, trimmed);
  if (!plan.q) return [];
  const out: ScopedEntryHit[] = [];

  for (const entry of entries) {
    if (entry.id.startsWith('canon-scripture-')) continue;
    const kind = classifyDharaniEntryKind(entry);
    if (tab === 'dharani-sanskrit' && kind !== 'dharani-sanskrit') continue;
    if (tab === 'dharani-phonetic' && kind !== 'dharani-phonetic') continue;

    const buleiId = resolveEntryBulei(entry);
    if (buleiSet && buleiSet.size > 0 && !buleiSet.has(buleiId)) continue;

    const doc = getIndexedEntryDoc(entry);
    const match = matchEntryAgainstPlan(entry, doc, plan);
    if (!match) continue;

    const titleHay = plan.mode === 'literal' ? doc.litTitle : ensurePhonDoc(entry, doc).phonTitle;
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

  const hits: DharaniNoteSearchHit[] = [];
  for (const entry of entries) {
    const doc = getIndexedEntryDoc(entry);
    if (!matchesHay(doc.litFull, litQ, tokens)) continue;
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
  const plan = trimmed ? resolveQueryPlan(entries, trimmed) : EMPTY_QUERY_PLAN;
  const q = plan.q;
  const tokens = plan.tokens;

  if (!q) {
    if (trimmed) return [];
    const classicPicks = entries
      .filter((e) => !e.id.startsWith('canon-scripture-') && !e.provenance.databaseId && matchesEntryInScope(e, scope))
      .slice(0, 6)
      .map((entry) => toCanonSuggestionItem(entry));

    const dbSeen = new Set<string>();
    const dbPicks: SearchSuggestionItem[] = [];
    for (const entry of entries) {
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

  const rawLower = trimmed.toLowerCase();
  const unifiedScored: Array<{
    score: number;
    codeId: string;
    /** Preview priority tier (only used when `preferDharaniDatabase`): 0 = dharani DB / exact canon ID, 1 = canon, 2 = weak note-only DB hit */
    tier: number;
    build: () => SearchSuggestionItem;
  }> = [];

  // 1. Corpus entries (all databases, cleanly ranked by relevance, zero random interleaving!)
  if (scope !== 'sutra' && scope !== 'sutra-text') {
    for (let i = 0; i < entries.length; i++) {
      const entry = entries[i];
      if (entry.id.startsWith('canon-scripture-')) continue;
      if (!matchesEntryInScope(entry, scope)) continue;

      const doc = getIndexedEntryDoc(entry);
      const match = matchEntryAgainstPlan(entry, doc, plan);
      if (!match) continue;

      const titleHay = plan.mode === 'literal' ? doc.litTitle : ensurePhonDoc(entry, doc).phonTitle;
      const dbHay = plan.mode === 'literal' ? doc.litDbAndNo : ensurePhonDoc(entry, doc).phonDbAndNo;
      const deityHay = plan.mode === 'literal' ? doc.litDeity : ensurePhonDoc(entry, doc).phonDeity;

      const titleMatch = matchesHay(titleHay, q, tokens, plan.tokenAlts);
      const dbOrNoMatch = matchesHay(dbHay, q, tokens, plan.tokenAlts);
      const deityMatch = matchesHay(deityHay, q, tokens, plan.tokenAlts);
      const codeNorm = (entry.taishoNo || '').toLowerCase();
      const exactCodeMatch =
        codeNorm === rawLower ||
        (entry.provenance.cbetaId && entry.provenance.cbetaId.toLowerCase() === rawLower) ||
        doc.shortCanonAliases.includes(rawLower);
      if (
        scope === 'sutra-title' &&
        !titleMatch &&
        !exactCodeMatch &&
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
        entry.verses.length > 0 &&
        (plan.mode === 'literal' ? matchesHay(doc.litVerseBlob, q, tokens, plan.tokenAlts) : true);

      const kind = classifyDharaniEntryKind(entry);
      let score = 20;
      if (match.noteOnly && !match.clusterTier && !match.relaxedStemHit) {
        score = doc.hasSubstantiveContent ? 14 : 6;
      } else {
        const directMultiTokenDbTitle =
          tokens.length > 1 && !titleMatch && matchesHay(`${dbHay} ${titleHay}`, q, tokens, plan.tokenAlts);
        const hasDirectTitle = titleMatch || directMultiTokenDbTitle;

        if (exactCodeMatch) score += 200;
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
      // Deprioritize empty-verse iconography/catalog pointers (e.g. SAT-Zuzō / Hōbōgirin) behind real verse-bearing dhāraṇīs
      const emptyVersePointer =
        entry.verses.length === 0 && !exactCodeMatch && match.clusterTier !== 'exact-id';
      unifiedScored.push({
        score: emptyVersePointer ? score - 25 : score,
        codeId: entry.taishoNo || entry.id,
        tier: weakNoteOnly ? 2 : emptyVersePointer ? 1 : 0,
        build: () => {
          let matchedVerse: DharaniEntry['verses'][number] | undefined;
          if (verseBlobHit) {
            const versesHay =
              plan.mode === 'literal' ? ensureLitVerses(entry, doc) : ensurePhonVerses(entry, doc);
            const vIdx = versesHay.findIndex((vStr) => matchesHay(vStr, q, tokens, plan.tokenAlts));
            if (vIdx >= 0) matchedVerse = entry.verses[vIdx];
          }
          return toCanonSuggestionItem(entry, matchedVerse);
        },
      });
    }
  }

  // 2. CBETA Full Canon scriptures
  if (scope === 'all' || scope === 'sutra' || scope === 'sutra-text' || scope === 'sutra-title') {
    for (let i = 0; i < loadedCanonCatalogIndex.length; i++) {
      const c = loadedCanonCatalogIndex[i];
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

  // 3. Specialized 12DB records (only if room remains)
  if (results.length < limit && (scope === 'all' || scope === 'dharani' || scope === 'dharani-sanskrit')) {
    const existingTitles = new Set(results.map((r) => normalizeLiteralSearchText(r.titleZh)));
    const specPhonFallback = plan.mode === 'literal' ? parseUserQueryPhonetic(trimmed) : null;
    let added12Db = 0;
    for (const hit of loadedSpecialized12DbRecords) {
      if (results.length >= limit || added12Db >= 3) break;
      if (hit.dbId === 'baseline') continue;
      if (scope === 'dharani-sanskrit' && !hit.sanskritIast) continue;
      const specHit =
        plan.mode === 'literal'
          ? hit.litHay
            ? matchesHay(hit.litHay, q, tokens, plan.tokenAlts)
            : Boolean(specPhonFallback?.q && matchesHay(hit.normHay, specPhonFallback.q, specPhonFallback.tokens))
          : matchesHay(hit.normHay, q, tokens);
      if (!specHit) continue;

      const normHitTitle = normalizeLiteralSearchText(hit.title);
      if (existingTitles.has(normHitTitle)) continue;
      existingTitles.add(normHitTitle);

      const dbMeta = DB_BADGE_MAP[hit.dbId] || {
        labelZh: `DB${hit.databaseNumber} · 国际梵典数据库`,
        tab: 'hub' as ActiveWorkspaceTab,
      };
      const dbGroupId = normalizeDatabaseGroupId(hit.dbId) || undefined;
      const linkedEntry = entries.find(
        (e) =>
          e.id.includes(hit.id) ||
          (hit.canonicalRefs && hit.canonicalRefs.some((ref) => e.taishoNo.includes(ref)))
      );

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

  // 4. Taishō Mikkyō index hits (preserves full-text dharani paste matching for T18–T21,
  //    while deduplicating canon IDs already surfaced by CBETA catalog above!)
  if (
    loadedTaishoIndex.length > 0 &&
    (scope === 'all' || scope === 'sutra' || scope === 'sutra-text' || scope === 'sutra-title')
  ) {
    const existingCanonIds = new Set<string>();
    for (const r of results) {
      if (r.canonItem?.id) existingCanonIds.add(r.canonItem.id.toLowerCase());
    }
    const taishoHits: Array<{ titleHit: boolean; item: SearchSuggestionItem }> = [];
    for (let i = 0; i < loadedTaishoIndex.length; i++) {
      const ts = loadedTaishoIndex[i];
      if (existingCanonIds.has(ts.id.toLowerCase())) continue;
      if (!matchTaishoAgainstPlan(ts, plan)) continue;
      const titleHit =
        normalizeLiteralSearchText(`${ts.titleZh} ${ts.titleTrad || ''}`).includes(
          normalizeLiteralSearchText(trimmed)
        ) ||
        plan.clusters.some((cl) =>
          Boolean(
            matchesClusterAgainstCanonItem(cl, {
              normId: ts.id.toLowerCase(),
              litTitle: normalizeLiteralSearchText(`${ts.titleZh} ${ts.titleTrad || ''}`),
            })
          )
        );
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
      return [...head, ...taishoHits.slice(0, limit - head.length).map((h) => h.item)];
    }
  }

  return results.slice(0, limit);
}
