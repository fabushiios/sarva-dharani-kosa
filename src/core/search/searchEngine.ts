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
import { stripDiacritics } from '../sanskrit/transliterator';
import { devanagariToSlp1, siddhamUnicodeToSlp1, slp1ToIast } from '../transliterator';
import { foldCjkPhonetic, foldCjkVariant } from './cjkFold';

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

function precleanCommon(raw: string): string {
  const base = stripDiacritics(raw.normalize('NFKC'))
    .replace(/[(（[【〔〈<][\p{Script=Han}]{1,4}[)）\]】〕〉>]/gu, '')
    .replace(/\u3000/g, ' ')
    .replace(/(?<=\p{Script=Han})\s+(?=\p{Script=Han})/gu, '');
  return base
    .toLowerCase()
    .replace(/sh/g, 's')
    .replace(/w/g, 'v')
    .replace(/ee/g, 'i')
    .replace(/oo/g, 'u')
    .replace(/([a-z])\1+/g, '$1');
}

function precleanSearchInput(input: string): string {
  let raw = (input || '').replace(/[₍₎]/g, '');
  if (/[\u0900-\u097F]/.test(raw)) {
    try {
      raw += ' ' + slp1ToIast(devanagariToSlp1(raw));
    } catch {
      // keep raw
    }
  }
  if (/[\u{11580}-\u{115FF}]/u.test(raw)) {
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
function normalizeIndexedLiteralText(input: string): string {
  if (!input) return '';
  return foldCjkVariant(precleanCommon(input.replace(/[₍₎]/g, '')));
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
  dbId: DatabaseGroupId;
  litTitle: string;
  litDbAndNo: string;
  litDeity: string;
  litNotes: string;
  litVerseBlob: string;
  litFull: string;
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
}

const ENTRY_INDEX_CACHE = new WeakMap<DharaniEntry, IndexedLiteralDoc>();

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
  loadedCanonCatalogIndex = items.map((raw) => {
    const normId = raw.id.toLowerCase();
    const shortNum = raw.id.replace(/^[A-Z]+\d+n0*/i, '').toLowerCase();
    const litTitle = normalizeLiteralSearchText(raw.title);
    const litByline = normalizeLiteralSearchText(raw.byline || '');
    return {
      raw,
      normId,
      litTitle,
      litHay: `${normId} ${shortNum} ${litTitle} ${litByline}`,
    };
  });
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

function getIndexedEntryDoc(entry: DharaniEntry): IndexedLiteralDoc {
  const cached = ENTRY_INDEX_CACHE.get(entry);
  if (cached) return cached;

  const dbId = resolveEntryDatabaseId(entry);
  const dbMeta = getDatabaseMeta(dbId);
  const chineseOnly = isClassicalChineseOnlyEntry(entry);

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
  const litFull = `${litTitle} ${litDbAndNo} ${litDeity} ${litNotes} ${litVerseBlob}`;

  const doc: IndexedLiteralDoc = {
    dbId,
    litTitle,
    litDbAndNo,
    litDeity,
    litNotes,
    litVerseBlob,
    litFull,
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
  return q.split(/\s+/).filter(Boolean);
}

function matchesHay(hay: string, q: string, tokens: string[]): boolean {
  if (!q) return true;
  if (hay.includes(q)) return true;
  return tokens.length > 1 && tokens.every((tk) => hay.includes(tk));
}

function taishoLitHay(ts: TaishoMikkyoFileEntry & { litHay?: string }): string {
  if (!ts.litHay) {
    ts.litHay = normalizeLiteralSearchText(
      `${ts.id} ${ts.titleZh} ${ts.titleTrad} ${ts.translator} ${(ts.blockTitles || []).join(' ')} ${ts.sampleDharanis.join(' ')}`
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
}

function resolveQueryPlan(rawEntries: DharaniEntry[], rawQuery: string): ResolvedQueryPlan {
  const entries = Array.isArray(rawEntries) ? rawEntries : [];
  const trimmed = rawQuery.trim();
  if (!trimmed) return { mode: 'literal', q: '', tokens: [] };

  const { q: litQ, tokens: litTokens } = parseUserQueryLiteral(trimmed);

  if (litQ) {
    for (let i = 0; i < entries.length; i++) {
      if (matchesHay(getIndexedEntryDoc(entries[i]).litFull, litQ, litTokens)) {
        return { mode: 'literal', q: litQ, tokens: litTokens };
      }
    }
    for (let i = 0; i < loadedCanonCatalogIndex.length; i++) {
      if (matchesHay(loadedCanonCatalogIndex[i].litHay, litQ, litTokens)) {
        return { mode: 'literal', q: litQ, tokens: litTokens };
      }
    }
    for (let i = 0; i < loadedTaishoIndex.length; i++) {
      if (matchesHay(taishoLitHay(loadedTaishoIndex[i]), litQ, litTokens)) {
        return { mode: 'literal', q: litQ, tokens: litTokens };
      }
    }
  }

  const parsedPhon = parseUserQueryPhonetic(trimmed);
  const candidates: Array<{ q: string; tokens: string[] }> = [];
  if (parsedPhon.q) candidates.push(parsedPhon);
  if (parsedPhon.tokens.length <= 1 && parsedPhon.q) {
    for (const rq of relaxedCjkQueries(parsedPhon.q)) {
      candidates.push({ q: rq, tokens: tokensOf(rq) });
    }
  }
  for (const cand of candidates) {
    const pq = cand.q;
    const pTokens = cand.tokens;
    if (!pq) continue;
    for (let i = 0; i < entries.length; i++) {
      const doc = getIndexedEntryDoc(entries[i]);
      if (matchesHay(ensurePhonDoc(entries[i], doc).phonFull, pq, pTokens)) {
        return { mode: 'phonetic', q: pq, tokens: pTokens };
      }
    }
    for (let i = 0; i < loadedCanonCatalogIndex.length; i++) {
      if (matchesHay(getCanonPhon(loadedCanonCatalogIndex[i]).phonHay, pq, pTokens)) {
        return { mode: 'phonetic', q: pq, tokens: pTokens };
      }
    }
    for (let i = 0; i < loadedTaishoIndex.length; i++) {
      if (matchesHay(taishoPhonHay(loadedTaishoIndex[i]), pq, pTokens)) {
        return { mode: 'phonetic', q: pq, tokens: pTokens };
      }
    }
  }

  return { mode: 'literal', q: litQ, tokens: litTokens };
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

    if (!plan.q) return true;

    const doc = getIndexedEntryDoc(entry);
    if (options.scope === 'sutra-title') {
      if (plan.mode === 'literal') return matchesHay(doc.litTitle, plan.q, plan.tokens);
      return matchesHay(ensurePhonDoc(entry, doc).phonTitle, plan.q, plan.tokens);
    }
    if (options.scope === 'notes') {
      return matchesHay(doc.litNotes, plan.q, plan.tokens);
    }
    if (plan.mode === 'literal') return matchesHay(doc.litFull, plan.q, plan.tokens);
    return matchesHay(ensurePhonDoc(entry, doc).phonFull, plan.q, plan.tokens);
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
  const { q: litQ, tokens: litTokens } = parseUserQueryLiteral(trimmed);
  if (!litQ) return entries;

  const litMatches: DharaniEntry[] = [];
  for (let i = 0; i < entries.length; i++) {
    const e = entries[i];
    const doc = getIndexedEntryDoc(e);
    if (matchesHay(doc.litFull, litQ, litTokens)) {
      litMatches.push(e);
    }
  }
  if (litMatches.length > 0) return litMatches;

  const { q: phonQ, tokens: phonTokens } = parseUserQueryPhonetic(trimmed);
  if (!phonQ) return [];
  const phonMatches: DharaniEntry[] = [];
  for (let i = 0; i < entries.length; i++) {
    const e = entries[i];
    const doc = getIndexedEntryDoc(e);
    if (matchesHay(ensurePhonDoc(e, doc).phonFull, phonQ, phonTokens)) {
      phonMatches.push(e);
    }
  }
  return phonMatches;
}

/**
 * Google-Style Unified All-Database Search:
 * - Searches ALL databases in one pass with clean, deterministic relevance scoring
 * - Groups results cleanly BY DATABASE (`DATABASE_CATALOG_LIST`), never by artificial
 *   Sanskrit/Phonetic/Notes splits!
 * - Ranks substantive full records above 1-line fragments when titles tie (e.g. F28n1071 0006a14 > 0006a13)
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

  const plan = resolveQueryPlan(entries, trimmed);
  const q = plan.q;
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
    const fullHay = plan.mode === 'literal' ? doc.litFull : ensurePhonDoc(entry, doc).phonFull;
    if (!matchesHay(fullHay, q, tokens)) continue;

    const titleHay = plan.mode === 'literal' ? doc.litTitle : ensurePhonDoc(entry, doc).phonTitle;
    const dbHay = plan.mode === 'literal' ? doc.litDbAndNo : ensurePhonDoc(entry, doc).phonDbAndNo;
    const deityHay = plan.mode === 'literal' ? doc.litDeity : ensurePhonDoc(entry, doc).phonDeity;

    const titleMatch = matchesHay(titleHay, q, tokens);
    const dbMatch = matchesHay(dbHay, q, tokens);
    const deityMatch = deityHay.includes(q);
    const codeNorm = (entry.taishoNo || '').toLowerCase();
    const exactCodeMatch =
      codeNorm === rawLower ||
      (entry.provenance.cbetaId && entry.provenance.cbetaId.toLowerCase() === rawLower);

    let score = 20;
    if (exactCodeMatch) score += 220;
    if (titleHay === q) score += 175;
    else if (titleHay.startsWith(q)) score += 130;
    else if (titleHay.includes(q)) score += 100;
    else if (titleMatch) score += 82;
    if (dbMatch) score += 72;
    if (deityMatch) score += 45;

    // Multi-token combined match across DB + title (e.g. "房山石经 大白伞盖" or "房山 不空")
    if (tokens.length > 1 && !titleMatch && matchesHay(`${dbHay} ${titleHay}`, q, tokens)) {
      score += 92;
    }

    // Check verse match lazily only when verse blob actually matches!
    let matchedVerseIndex: number | undefined;
    let hitCount = titleMatch ? 1 : 0;
    const matchedSnippets: string[] = [];

    const verseBlobHit =
      plan.mode === 'literal'
        ? matchesHay(doc.litVerseBlob, q, tokens)
        : true;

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
    }

    if (matchedSnippets.length === 0) {
      matchedSnippets.push(buildAuthenticEntrySnippet(entry));
    }

    // Richness tie-breaker: full dharani records (e.g. F28n1071 0006a14, 4,537 chars) outrank
    // 1-line opening homage fragments (0006a13, 14 chars) when titles tie!
    if (doc.contentChars >= 400) score += 18;
    else if (doc.contentChars >= 120) score += 14;
    else if (doc.contentChars >= 40) score += 8;
    else if (doc.contentChars >= 20) score += 3;
    if (doc.dbId === 'gretil_canon') score += 6;

    const dbMeta = getDatabaseMeta(doc.dbId);
    const kind = classifyDharaniEntryKind(entry);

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
  const canonList =
    loadedCanonCatalogIndex.length > 0
      ? loadedCanonCatalogIndex
      : canonCatalog.map((raw) => {
          const normId = raw.id.toLowerCase();
          const shortNum = raw.id.replace(/^[A-Z]+\d+n0*/i, '').toLowerCase();
          const litTitle = normalizeLiteralSearchText(raw.title);
          const litByline = normalizeLiteralSearchText(raw.byline || '');
          return {
            raw,
            normId,
            litTitle,
            litHay: `${normId} ${shortNum} ${litTitle} ${litByline}`,
          } as IndexedCanonItem;
        });

  const cbetaMeta = getDatabaseMeta('cbeta_canon');
  for (let i = 0; i < canonList.length; i++) {
    const c = canonList[i];
    const hay = plan.mode === 'literal' ? c.litHay : getCanonPhon(c).phonHay;
    const titleH = plan.mode === 'literal' ? c.litTitle : getCanonPhon(c).phonTitle;
    if (!matchesHay(hay, q, tokens) && !c.normId.includes(rawLower)) continue;

    let score = 28;
    if (c.normId === rawLower) score += 225;
    else if (titleH === q) score += 170;
    else if (titleH.startsWith(q)) score += 125;
    else if (titleH.includes(q)) score += 95;
    else if (matchesHay(titleH, q, tokens)) score += 78;
    if (c.raw.collection === 'T') score += 14;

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
  const out: ScopedEntryHit[] = [];

  for (const entry of entries) {
    if (entry.id.startsWith('canon-scripture-')) continue;
    const kind = classifyDharaniEntryKind(entry);
    if (tab === 'dharani-sanskrit' && kind !== 'dharani-sanskrit') continue;
    if (tab === 'dharani-phonetic' && kind !== 'dharani-phonetic') continue;

    const buleiId = resolveEntryBulei(entry);
    if (buleiSet && buleiSet.size > 0 && !buleiSet.has(buleiId)) continue;

    const doc = getIndexedEntryDoc(entry);
    const titleHay = plan.mode === 'literal' ? doc.litTitle : ensurePhonDoc(entry, doc).phonTitle;
    const fullHay = plan.mode === 'literal' ? doc.litFull : ensurePhonDoc(entry, doc).phonFull;

    if (tab === 'sutra-title') {
      if (!matchesHay(titleHay, plan.q, plan.tokens)) continue;
    } else {
      if (!matchesHay(fullHay, plan.q, plan.tokens)) continue;
    }

    let score = 20;
    const titleMatch = matchesHay(titleHay, plan.q, plan.tokens);
    if (titleHay.startsWith(plan.q)) score += 130;
    else if (titleMatch) score += 95;

    const matchedSnippets: string[] = [];
    let firstMatchedVerseIdx: number | undefined;
    let hitCount = titleMatch ? 1 : 0;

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

export function getSearchSuggestions(
  entries: DharaniEntry[],
  rawQuery: string,
  limit = 24,
  scope: SearchScope = 'all'
): SearchSuggestionItem[] {
  const trimmed = rawQuery.trim();
  const plan = trimmed
    ? resolveQueryPlan(entries, trimmed)
    : { mode: 'literal' as const, q: '', tokens: [] as string[] };
  const q = plan.q;
  const tokens = plan.tokens;

  if (!q) {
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

    return [...classicPicks, ...pureSutraPicks, ...dbPicks].slice(0, limit);
  }

  const rawLower = trimmed.toLowerCase();
  const unifiedScored: Array<{
    score: number;
    codeId: string;
    build: () => SearchSuggestionItem;
  }> = [];

  // 1. Corpus entries (all databases, cleanly ranked by relevance, zero random interleaving!)
  if (scope !== 'sutra' && scope !== 'sutra-text') {
    for (let i = 0; i < entries.length; i++) {
      const entry = entries[i];
      if (entry.id.startsWith('canon-scripture-')) continue;
      if (!matchesEntryInScope(entry, scope)) continue;

      const doc = getIndexedEntryDoc(entry);
      const fullHay = plan.mode === 'literal' ? doc.litFull : ensurePhonDoc(entry, doc).phonFull;
      if (!matchesHay(fullHay, q, tokens)) continue;

      const titleHay = plan.mode === 'literal' ? doc.litTitle : ensurePhonDoc(entry, doc).phonTitle;
      const dbHay = plan.mode === 'literal' ? doc.litDbAndNo : ensurePhonDoc(entry, doc).phonDbAndNo;
      const deityHay = plan.mode === 'literal' ? doc.litDeity : ensurePhonDoc(entry, doc).phonDeity;

      const titleMatch = matchesHay(titleHay, q, tokens);
      const dbOrNoMatch = matchesHay(dbHay, q, tokens);
      const deityMatch = deityHay.includes(q);
      if (scope === 'sutra-title' && !titleMatch) continue;

      const verseBlobHit =
        !titleMatch &&
        !dbOrNoMatch &&
        !deityMatch &&
        entry.verses.length > 0 &&
        (plan.mode === 'literal' ? matchesHay(doc.litVerseBlob, q, tokens) : true);

      let score = 20;
      if (titleHay === q) score += 165;
      else if (titleHay.startsWith(q)) score += 125;
      else if (titleHay.includes(q)) score += 96;
      else if (titleMatch) score += 82;
      if (dbOrNoMatch) score += 80;
      if (deityMatch) score += 50;
      if (verseBlobHit) score += 38;
      if (tokens.length > 1 && !titleMatch && matchesHay(`${dbHay} ${titleHay}`, q, tokens)) {
        score += 90;
      }
      if (doc.contentChars >= 400) score += 18;
      else if (doc.contentChars >= 120) score += 14;
      else if (doc.contentChars >= 40) score += 8;
      else if (doc.contentChars >= 20) score += 3;
      if (doc.dbId === 'gretil_canon') score += 6;

      unifiedScored.push({
        score,
        codeId: entry.taishoNo || entry.id,
        build: () => {
          let matchedVerse: DharaniEntry['verses'][number] | undefined;
          if (verseBlobHit) {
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

  // 2. CBETA Full Canon scriptures
  if (scope === 'all' || scope === 'sutra' || scope === 'sutra-text' || scope === 'sutra-title') {
    for (let i = 0; i < loadedCanonCatalogIndex.length; i++) {
      const c = loadedCanonCatalogIndex[i];
      const hay = plan.mode === 'literal' ? c.litHay : getCanonPhon(c).phonHay;
      const titleH = plan.mode === 'literal' ? c.litTitle : getCanonPhon(c).phonTitle;
      if (!matchesHay(hay, q, tokens) && !c.normId.includes(rawLower)) continue;

      let s = 26;
      if (c.normId === rawLower) s += 195;
      else if (titleH === q) s += 160;
      else if (titleH.startsWith(q)) s += 120;
      else if (titleH.includes(q)) s += 90;
      if (c.raw.collection === 'T') s += 15;

      const hasDh = c.raw.dharani > 0;
      unifiedScored.push({
        score: s,
        codeId: c.raw.id,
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

  unifiedScored.sort((a, b) => b.score - a.score || a.codeId.localeCompare(b.codeId));

  const results: SearchSuggestionItem[] = [];
  const maxMainSlots = limit <= 12 ? limit : Math.max(12, limit - 6);
  for (let i = 0; i < unifiedScored.length && results.length < maxMainSlots; i++) {
    results.push(unifiedScored[i].build());
  }

  // 3. Specialized 12DB records (only if room remains)
  if (results.length < limit && (scope === 'all' || scope === 'dharani' || scope === 'dharani-sanskrit')) {
    const existingTitles = new Set(results.map((r) => normalizeLiteralSearchText(r.titleZh)));
    let added12Db = 0;
    for (const hit of loadedSpecialized12DbRecords) {
      if (results.length >= limit || added12Db >= 3) break;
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

  // 4. Taishō Mikkyō index hits (preserves full-text dharani paste matching for T18–T21!)
  if (
    loadedTaishoIndex.length > 0 &&
    (scope === 'all' || scope === 'sutra' || scope === 'sutra-text' || scope === 'sutra-title')
  ) {
    const taishoHits: Array<{ titleHit: boolean; item: SearchSuggestionItem }> = [];
    for (let i = 0; i < loadedTaishoIndex.length; i++) {
      const ts = loadedTaishoIndex[i];
      const hay = plan.mode === 'literal' ? taishoLitHay(ts) : taishoPhonHay(ts);
      if (!matchesHay(hay, q, tokens)) continue;
      const titleHit = normalizeLiteralSearchText(`${ts.titleZh} ${ts.titleTrad || ''}`).includes(
        normalizeLiteralSearchText(trimmed)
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
