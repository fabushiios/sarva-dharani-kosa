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
import {
  getCatalogStubHint,
  getEffectiveEntryVerseCount,
} from '../corpus/catalogIndexTypes';
import { devanagariToIast, siddhamToIast, stripDiacritics } from '../sanskrit/transliterator';
import { foldCjkPhonetic, foldCjkVariant, getCjkVariantFoldBmp } from './cjkFold';
import {
  InvertedGramIndex,
  LruCache,
  intersectSortedLists,
  unionSortedLists,
  type PostingList,
} from './invertedIndex';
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

export interface EmbeddedCanonMantraMeta {
  /** 1-based dharani block ordinal inside the parent CBETA scripture */
  mantraOrdinal: number;
  /** Clean display label for the matched embedded mantra (e.g. "有情决定成佛真言") */
  mantraLabelZh: string;
  /** Authentic mantra incipit and/or intro sentence snippets for exact verse location */
  snippetTexts: string[];
  /** Total dharani blocks in the parent scripture when known */
  totalMantras?: number;
}

export interface SearchSuggestionItem {
  kind: 'canon-entry' | 'canon-scripture' | 'taisho-scripture' | 'global-12db-hit';
  entry?: DharaniEntry;
  canonItem?: CanonCatalogItem;
  taishoScriptureId?: string;
  embeddedMantra?: EmbeddedCanonMantraMeta;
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
  embeddedMantra?: EmbeddedCanonMantraMeta;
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
const HAS_CJK_RE = /[\u2E80-\u9FFF\uF900-\uFAFF\u{20000}-\u{323AF}]/u;

// Sentinels in BMP_LIT_NORM_TABLE:
const NORM_DELETE = 0xfffe;
const NORM_FALLBACK = 0xffff;

let bmpLitNormTable: Uint16Array | null = null;
let bmpIsHanTable: Uint8Array | null = null;

function ensureBmpNormTables(): { normTbl: Uint16Array; hanTbl: Uint8Array } {
  if (bmpLitNormTable && bmpIsHanTable) {
    return { normTbl: bmpLitNormTable, hanTbl: bmpIsHanTable };
  }
  const variantBmp = getCjkVariantFoldBmp();
  const normTbl = new Uint16Array(65536);
  const hanTbl = new Uint8Array(65536);

  // Default identity for all BMP chars; special-case ranges below
  for (let c = 0; c < 65536; c++) normTbl[c] = c;

  // ASCII A-Z -> a-z, w/W -> v, brackets deleted
  for (let c = 65; c <= 90; c++) normTbl[c] = c + 32;
  normTbl[87] = 118; // W -> v
  normTbl[119] = 118; // w -> v
  normTbl[40] = NORM_DELETE; // (
  normTbl[41] = NORM_DELETE; // )
  normTbl[91] = NORM_DELETE; // [
  normTbl[93] = NORM_DELETE; // ]

  // Combining diacritical marks deleted
  for (let c = 0x0300; c <= 0x036f; c++) normTbl[c] = NORM_DELETE;

  // Subscripts ₍ ₎ deleted, ideographic space -> ASCII space
  normTbl[0x208d] = NORM_DELETE;
  normTbl[0x208e] = NORM_DELETE;
  normTbl[0x3000] = 32;
  normTbl[0x00a0] = 32;

  // CJK brackets deleted
  const delChars = '（）【】〔〕〈〉《》「」『』';
  for (let i = 0; i < delChars.length; i++) {
    normTbl[delChars.charCodeAt(i)] = NORM_DELETE;
  }

  // Latin-1 Supplement, Latin Ext-A/B, Latin Ext Additional (all IAST diacritics!)
  const latinRanges: ReadonlyArray<readonly [number, number]> = [
    [0x0080, 0x02ff],
    [0x1e00, 0x1eff],
  ];
  for (const [lo, hi] of latinRanges) {
    for (let c = lo; c <= hi; c++) {
      if (c === 0x00a0) continue;
      const s = String.fromCharCode(c)
        .normalize('NFKC')
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .toLowerCase();
      if (s.length === 0) {
        normTbl[c] = NORM_DELETE;
      } else if (s.length === 1) {
        const ch = s.charCodeAt(0);
        normTbl[c] = ch === 119 ? 118 : ch; // w -> v
      } else {
        normTbl[c] = NORM_FALLBACK;
      }
    }
  }

  // Mark Unicode compatibility/NFKC-sensitive blocks as NORM_FALLBACK (rare in corpus)
  const fallbackRanges: ReadonlyArray<readonly [number, number]> = [
    [0x2000, 0x2fff], // superscripts/subscripts/enclosed/symbols (except ₍₎ already handled)
    [0x3200, 0x33ff], // enclosed CJK
    [0xf900, 0xffff], // CJK compat, presentation forms, fullwidth ASCII/punct
  ];
  for (const [lo, hi] of fallbackRanges) {
    for (let c = lo; c <= hi; c++) {
      if (normTbl[c] === NORM_DELETE) continue;
      const nfkc = String.fromCharCode(c).normalize('NFKC');
      if (nfkc.length === 1) {
        const nc = nfkc.charCodeAt(0);
        if (nc === c && c < 0xf900) continue;
        // Single-char NFKC mapping (e.g. fullwidth ASCII, CJK compat ideographs)
        const stripped = nfkc
          .normalize('NFD')
          .replace(/[\u0300-\u036f]/g, '')
          .toLowerCase();
        if (stripped.length === 0) {
          normTbl[c] = NORM_DELETE;
        } else if (stripped.length === 1) {
          let sc = stripped.charCodeAt(0);
          if (sc === 119) sc = 118;
          else if (sc === 40 || sc === 41 || sc === 91 || sc === 93) sc = NORM_DELETE;
          else if (sc >= 0x2e80) sc = variantBmp[sc] || sc;
          normTbl[c] = sc;
        } else {
          normTbl[c] = NORM_FALLBACK;
        }
      } else {
        normTbl[c] = NORM_FALLBACK;
      }
    }
  }

  // CJK Unified Ideographs (0x3400..0x9FFF): NFKC & NFD are 100% identity! Apply variant fold directly.
  for (let c = 0x3400; c <= 0x9fff; c++) {
    const m = variantBmp[c];
    if (m) normTbl[c] = m;
    if (c <= 0x4dbf || c >= 0x4e00) {
      hanTbl[c] = 1;
    }
  }
  // CJK Radicals / Kangxi / 〇
  hanTbl[0x3007] = 1;
  for (let c = 0x2e80; c <= 0x2fdf; c++) {
    const m = variantBmp[c];
    if (m) normTbl[c] = m;
  }
  for (let c = 0xf900; c <= 0xfaff; c++) {
    hanTbl[c] = 1;
  }
  // Mark Hangul precomposed syllables & surrogates as fallback for 100% NFD/astral equivalence
  for (let c = 0xac00; c <= 0xd7a3; c++) {
    normTbl[c] = NORM_FALLBACK;
  }
  for (let c = 0xd800; c <= 0xdfff; c++) {
    normTbl[c] = NORM_FALLBACK;
  }

  bmpLitNormTable = normTbl;
  bmpIsHanTable = hanTbl;
  return { normTbl, hanTbl };
}

function isWhitespaceCode(c: number): boolean {
  return c === 32 || c === 9 || c === 10 || c === 13 || c === 12 || c === 11;
}

// Reusable scratch buffer for single-pass fused normalizer (avoids GC churn on 25M chars)
let normScratch = new Uint16Array(16384);
const EMIT_CHUNK = 4096;
const EMIT_ARR = new Array<number>(EMIT_CHUNK);

function emitUint16Slice(buf: Uint16Array, len: number): string {
  if (len === 0) return '';
  if (len <= EMIT_CHUNK) {
    for (let i = 0; i < len; i++) EMIT_ARR[i] = buf[i];
    EMIT_ARR.length = len;
    const out = String.fromCharCode.apply(null, EMIT_ARR);
    EMIT_ARR.length = EMIT_CHUNK;
    return out;
  }
  let out = '';
  for (let start = 0; start < len; start += EMIT_CHUNK) {
    const end = start + EMIT_CHUNK < len ? start + EMIT_CHUNK : len;
    const sz = end - start;
    for (let j = 0; j < sz; j++) EMIT_ARR[j] = buf[start + j];
    EMIT_ARR.length = sz;
    out += String.fromCharCode.apply(null, EMIT_ARR);
  }
  EMIT_ARR.length = EMIT_CHUNK;
  return out;
}

function precleanCommonSlow(raw: string, stripTangInlineNotes = true): string {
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

const fallbackCharExpansionCache = new Map<number, Uint16Array>();

function getFallbackCharExpansion(rawCode: number): Uint16Array {
  const hit = fallbackCharExpansionCache.get(rawCode);
  if (hit) return hit;
  const s = foldCjkVariant(
    stripDiacritics(String.fromCharCode(rawCode).normalize('NFKC'))
      .replace(BRACKET_PUNCT_RE, '')
      .replace(/\u3000/g, ' ')
      .toLowerCase()
      .replace(/w/g, 'v')
  );
  const arr = new Uint16Array(s.length);
  for (let i = 0; i < s.length; i++) arr[i] = s.charCodeAt(i);
  fallbackCharExpansionCache.set(rawCode, arr);
  return arr;
}

function ensureNormScratch(needed: number): Uint16Array {
  if (normScratch.length < needed) {
    let cap = normScratch.length;
    while (cap < needed) cap *= 2;
    const next = new Uint16Array(cap);
    next.set(normScratch);
    normScratch = next;
  }
  return normScratch;
}

/**
 * Single-pass fused equivalent of `foldCjkVariant(precleanCommon(raw.replace(/[₍₎]/g, ''), stripTangInlineNotes))`.
 * Uses flat `Uint16Array(65536)` lookup + inline per-char fallback expansion + inline Han-space collapse
 * + in-place ASCII digraph/double collapse. ZERO whole-string fallbacks!
 */
function fastNormalizeLiteral(raw: string, stripTangInlineNotes = true): string {
  if (!raw) return '';
  const { normTbl, hanTbl } = ensureBmpNormTables();

  // Ultra-fast 1-char BMP path (eliminates scratch buffer & closure overhead on char loops!)
  if (raw.length === 1) {
    const c = raw.charCodeAt(0);
    const m = normTbl[c];
    if (m === NORM_DELETE) return '';
    if (m !== NORM_FALLBACK) return m === c ? raw : String.fromCharCode(m);
    const exp = getFallbackCharExpansion(c);
    if (exp.length === 0) return '';
    if (exp.length === 1) return String.fromCharCode(exp[0]);
    let s = '';
    for (let k = 0; k < exp.length; k++) s += String.fromCharCode(exp[k]);
    return s;
  }

  let src = raw;

  // Quick check: TANG_INLINE_NOTE_RE can only match if string has len >= 3 and a bracket opener
  if (stripTangInlineNotes && src.length >= 3) {
    const slen = src.length;
    let hasOpener = false;
    for (let i = 0; i < slen; i++) {
      const c = src.charCodeAt(i);
      if (
        c === 40 || // (
        c === 91 || // [
        c === 60 || // <
        c === 0xff08 || // （
        c === 0x3010 || // 【
        c === 0x3014 || // 〔
        c === 0x3008 // 〈
      ) {
        hasOpener = true;
        break;
      }
    }
    if (hasOpener) {
      if (TANG_INLINE_NOTE_RE.test(src)) {
        TANG_INLINE_NOTE_RE.lastIndex = 0;
        src = src.replace(TANG_INLINE_NOTE_RE, '');
      } else {
        TANG_INLINE_NOTE_RE.lastIndex = 0;
      }
    }
  }

  const len = src.length;
  if (len === 0) return '';

  let buf = normScratch.length >= len + 32 ? normScratch : ensureNormScratch(len + 32);

  let outLen = 0;
  let lastWasHan = false;
  let wsStartOut = -1; // >= 0 when buffering whitespace immediately after a Han char
  let prevOut = 0;
  let needsLatinPass = false;

  for (let i = 0; i < len; i++) {
    const rawCode = src.charCodeAt(i);
    const mapped = normTbl[rawCode];
    if (mapped === NORM_DELETE) continue;

    if (mapped === NORM_FALLBACK) {
      // Surrogate pair (Siddhaṃ U+11580..U+115FF, astral CJK Ext-B..I U+20000..U+323AF, etc.)
      if (rawCode >= 0xd800 && rawCode <= 0xdbff && i + 1 < len) {
        const lo = src.charCodeAt(i + 1);
        if (lo >= 0xdc00 && lo <= 0xdfff) {
          const cp = ((rawCode - 0xd800) << 10) + (lo - 0xdc00) + 0x10000;
          const isAstralHan = cp >= 0x20000 && cp <= 0x323af;
          if (outLen + 2 > buf.length) buf = ensureNormScratch(outLen + 64);
          if (wsStartOut !== -1) {
            if (isAstralHan) {
              outLen = wsStartOut;
            }
            wsStartOut = -1;
          }
          buf[outLen++] = rawCode;
          buf[outLen++] = lo;
          prevOut = lo;
          lastWasHan = isAstralHan;
          i++;
          continue;
        }
      }
      // Rare BMP multi-char NFKC/Hangul expansion (cached per codepoint, inline without closure!)
      const exp = getFallbackCharExpansion(rawCode);
      if (outLen + exp.length + 2 > buf.length) buf = ensureNormScratch(outLen + exp.length + 64);
      for (let k = 0; k < exp.length; k++) {
        const ec = exp[k];
        if (isWhitespaceCode(ec)) {
          if (lastWasHan && wsStartOut === -1) wsStartOut = outLen;
          buf[outLen++] = ec;
          prevOut = ec;
        } else {
          const isHanExp = hanTbl[ec] === 1;
          if (wsStartOut !== -1) {
            if (isHanExp) {
              outLen = wsStartOut;
              prevOut = outLen > 0 ? buf[outLen - 1] : 0;
            }
            wsStartOut = -1;
          }
          if (
            !needsLatinPass &&
            ec >= 97 &&
            ec <= 122 &&
            ((prevOut === 115 && ec === 104) || prevOut === ec)
          ) {
            needsLatinPass = true;
          }
          buf[outLen++] = ec;
          prevOut = ec;
          lastWasHan = isHanExp;
        }
      }
      continue;
    }

    if (isWhitespaceCode(mapped)) {
      if (lastWasHan && wsStartOut === -1) {
        wsStartOut = outLen;
      }
      if (outLen + 1 > buf.length) buf = ensureNormScratch(outLen + 64);
      buf[outLen++] = mapped;
      prevOut = mapped;
      continue;
    }

    const isHan = hanTbl[mapped] === 1;
    if (wsStartOut !== -1) {
      if (isHan) {
        outLen = wsStartOut;
        prevOut = outLen > 0 ? buf[outLen - 1] : 0;
      }
      wsStartOut = -1;
    }

    if (
      !needsLatinPass &&
      mapped >= 97 &&
      mapped <= 122 &&
      ((prevOut === 115 && mapped === 104) || prevOut === mapped)
    ) {
      needsLatinPass = true;
    }

    if (outLen + 1 > buf.length) buf = ensureNormScratch(outLen + 64);
    buf[outLen++] = mapped;
    prevOut = mapped;
    lastWasHan = isHan;
  }

  // Apply Latin digraphs (sh->s, ee->i, oo->u) and exact-2 repeat collapse ONLY when triggered
  if (needsLatinPass && outLen >= 2) {
    // Pass 1: sh -> s
    let w = 0;
    for (let r = 0; r < outLen; r++) {
      const c = buf[r];
      if (c === 115 /* s */ && r + 1 < outLen && buf[r + 1] === 104 /* h */) {
        buf[w++] = 115;
        r++;
      } else {
        buf[w++] = c;
      }
    }
    outLen = w;

    // Pass 2: ee -> i, oo -> u (left-to-right non-overlapping, identical to .replace(/ee/g,'i').replace(/oo/g,'u'))
    w = 0;
    for (let r = 0; r < outLen; r++) {
      const c = buf[r];
      if (c === 101 /* e */ && r + 1 < outLen && buf[r + 1] === 101) {
        buf[w++] = 105; // i
        r++;
      } else if (c === 111 /* o */ && r + 1 < outLen && buf[r + 1] === 111) {
        buf[w++] = 117; // u
        r++;
      } else {
        buf[w++] = c;
      }
    }
    outLen = w;

    // Pass 3: exact-2 repeated ASCII lowercase letters -> single letter (matches /([a-z])\1+/g with len===2)
    w = 0;
    let r = 0;
    while (r < outLen) {
      const c = buf[r];
      if (c >= 97 && c <= 122 && r + 1 < outLen && buf[r + 1] === c) {
        let runEnd = r + 2;
        while (runEnd < outLen && buf[runEnd] === c) runEnd++;
        if (runEnd - r === 2) {
          buf[w++] = c;
        } else {
          for (let k = r; k < runEnd; k++) buf[w++] = c;
        }
        r = runEnd;
      } else {
        buf[w++] = c;
        r++;
      }
    }
    outLen = w;
  }

  return emitUint16Slice(buf, outLen);
}

const DEVANAGARI_SPAN_RE = /[\u0900-\u097F]+/g;
const SIDDHAM_SPAN_RE = /[\u{11580}-\u{115FF}]+/gu;

function hasIndicScript(s: string): boolean {
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c >= 0x0900 && c <= 0x097f) return true;
    if (c === 0xd805 && i + 1 < s.length) {
      const lo = s.charCodeAt(i + 1);
      if (lo >= 0xdd80 && lo <= 0xddff) return true;
    }
  }
  return false;
}

function transcodeIndicSpansToIast(input: string): string {
  if (!hasIndicScript(input)) return input;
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

/**
 * Fast corpus-document normalizer: skips Devanagari/Siddhaṃ -> IAST transcoding
 * because indexed corpus entries already include `v.iast` alongside original Indic glyphs,
 * while user queries in Devanagari/Siddhaṃ are transcoded via `normalizeLiteralSearchText`.
 */
function normalizeIndexedLiteralText(input: string): string {
  if (!input) return '';
  return fastNormalizeLiteral(input, true);
}

export function normalizeLiteralSearchText(input: string): string {
  if (!input) return '';
  const transcoded = transcodeIndicSpansToIast(input);
  return fastNormalizeLiteral(transcoded, true);
}

export function normalizeSearchText(input: string): string {
  if (!input) return '';
  const transcoded = transcodeIndicSpansToIast(input);
  return foldCjkPhonetic(fastNormalizeLiteral(transcoded, true));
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
 * Keeps `litMeta`, `litVerseBlob`, and `litNotes` separate (eliminates 60+ MB of duplicated `litCore`/`litFull`
 * string concatenations!). Phonetic fields (`phon*`) and per-verse arrays (`litVerses` / `phonVerses`) are
 * computed lazily ONLY when needed!
 */
interface IndexedLiteralDoc {
  entryId: string;
  dbId: DatabaseGroupId;
  litTitle: string;
  litDbAndNo: string;
  litDeity: string;
  /** Compact metadata haystack (`litTitle + litDbAndNo + litDeity`, ~150 chars) */
  litMeta: string;
  litNotes: string;
  litVerseBlob: string;
  canonIds: Set<string>;
  shortCanonAliases: string[];
  hasSubstantiveContent: boolean;
  contentChars: number;
  litVerses?: string[];
  phonTitle?: string;
  phonDbAndNo?: string;
  phonDeity?: string;
  phonMeta?: string;
  phonVerseBlob?: string;
  phonVerses?: string[];
  /** Cached normalized manuscriptNotesZh for fast searchDharaniNotes */
  litManuscriptNotes?: string;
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

const CANON_COLLECTION_SEARCH_TAGS_NORM: Record<string, string> = (() => {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(CANON_COLLECTION_SEARCH_TAGS)) {
    out[k] = normalizeIndexedLiteralText(v);
  }
  return out;
})();
const DEFAULT_CANON_COL_TAG_NORM = normalizeIndexedLiteralText('cbeta 藏经');

function getIndexedCanonItem(raw: CanonCatalogItem): IndexedCanonItem {
  const cached = CANON_ITEM_INDEX_CACHE.get(raw);
  if (cached) return cached;
  const normId = raw.id.toLowerCase();
  const paddedNum = raw.id.replace(/^[A-Z]+\d+n/i, '').toLowerCase();
  const shortNum = paddedNum.replace(/^0+/, '') || paddedNum;
  const colLower = (raw.collection || '').toLowerCase();
  const shortAliases = colLower ? Array.from(new Set([`${colLower}${paddedNum}`, `${colLower}${shortNum}`])) : [];
  const litTitle = normalizeIndexedLiteralText(raw.title);
  const litByline = raw.byline ? normalizeIndexedLiteralText(raw.byline) : '';
  const colTags = CANON_COLLECTION_SEARCH_TAGS_NORM[raw.collection] || DEFAULT_CANON_COL_TAG_NORM;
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

type TaishoSearchItem = TaishoMikkyoFileEntry & {
  normHay?: string;
  litHay?: string;
  litTitle?: string;
};

let globalSearchEpoch = 1;
let loadedTaishoIndex: TaishoSearchItem[] = [];
let taishoSearchIndexVersion = 0;
const taishoSearchIndexListeners = new Set<() => void>();
let taishoLitGramIndex: InvertedGramIndex | null = null;
let taishoPhonGramIndex: InvertedGramIndex | null = null;

let loadedSpecialized12DbRecords: Specialized12DbSearchRecord[] = [];
let spec12LitGramIndex: InvertedGramIndex | null = null;
let spec12PhonGramIndex: InvertedGramIndex | null = null;

let loadedCanonCatalogRaw: CanonCatalogItem[] = [];
let loadedCanonCatalogIndex: IndexedCanonItem[] = [];

export function hasLoadedTaishoSearchIndex(): boolean {
  return loadedTaishoIndex.length > 0;
}

export function getTaishoSearchIndexVersion(): number {
  return taishoSearchIndexVersion;
}

export function subscribeTaishoSearchIndex(listener: () => void): () => void {
  taishoSearchIndexListeners.add(listener);
  return () => {
    taishoSearchIndexListeners.delete(listener);
  };
}

export function hydrateCloudSearchIndex(payload: CloudSearchIndexPayload): void {
  if (Array.isArray(payload.specialized12DbRecords)) {
    loadedSpecialized12DbRecords = payload.specialized12DbRecords;
    spec12LitGramIndex = null;
    spec12PhonGramIndex = null;
    globalSearchEpoch++;
  }
}

export function hydrateTaishoSearchIndex(items: TaishoSearchItem[]): void {
  if (Array.isArray(items)) {
    loadedTaishoIndex = items;
    taishoLitGramIndex = null;
    taishoPhonGramIndex = null;
    globalSearchEpoch++;
    taishoSearchIndexVersion++;
    for (const listener of taishoSearchIndexListeners) {
      try {
        listener();
      } catch {
        // ignore listener failure
      }
    }
  }
}

export function hydrateCanonCatalogForSearch(items: CanonCatalogItem[]): void {
  if (!Array.isArray(items) || items.length === 0) return;
  loadedCanonCatalogRaw = items;
  loadedCanonCatalogIndex = [];
  globalSearchEpoch++;
  scheduleIdleCanonSearchIndexWarmup(items, 550);
}

function getLoadedCanonCatalogIndex(): IndexedCanonItem[] {
  if (loadedCanonCatalogIndex.length === 0 && loadedCanonCatalogRaw.length > 0) {
    loadedCanonCatalogIndex = getOrBuildCanonSearchIndex(loadedCanonCatalogRaw).items;
  }
  return loadedCanonCatalogIndex;
}

function getCanonPhon(item: IndexedCanonItem): { phonTitle: string; phonHay: string } {
  if (item.phonHay === undefined || item.phonTitle === undefined) {
    const shortNum = item.raw.id.replace(/^[A-Z]+\d+n0*/i, '').toLowerCase();
    item.phonTitle = foldCjkPhonetic(item.litTitle);
    const phonByline = item.raw.byline ? normalizeSearchText(item.raw.byline) : '';
    item.phonHay = `${item.normId} ${shortNum} ${item.phonTitle} ${phonByline}`;
  }
  return { phonTitle: item.phonTitle, phonHay: item.phonHay };
}

function countNonWsChars(s: string): number {
  let count = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c > 32 && c !== 0x3000 && c !== 0xa0) count++;
  }
  return count;
}

const HAS_OWN = Object.prototype.hasOwnProperty;

/**
 * Safely reads a concrete string property from a verse without invoking `LAZY_VERSE_PROTO`
 * prototype getters (which would otherwise run `generateVerseChinesePhonetics()` across ~200k verses!).
 */
function readOwnConcreteVerseStr(
  v: DharaniEntry['verses'][number],
  prop: 'classicalTranslitZh' | 'modernPhoneticZh',
  mode: 0 | 1 | 2
): string {
  // mode 0: plain JSON object (Object.prototype, no own getter) -> direct property access
  if (mode === 0) {
    return v[prop] || '';
  }
  // mode 1: LAZY_VERSE_PROTO prototype getter -> check own property O(1) without descriptor allocation
  if (mode === 1) {
    return HAS_OWN.call(v, prop) ? String(v[prop] || '') : '';
  }
  // mode 2: own property getter -> inspect descriptor safely
  const desc = Object.getOwnPropertyDescriptor(v, prop);
  return desc && 'value' in desc ? String(desc.value || '') : '';
}

function detectVerseLazyGetterMode(firstVerse: DharaniEntry['verses'][number]): 0 | 1 | 2 {
  const proto = Object.getPrototypeOf(firstVerse);
  if (proto && proto !== Object.prototype) {
    return 1;
  }
  if (
    typeof Object.getOwnPropertyDescriptor(firstVerse, 'classicalTranslitZh')?.get === 'function' ||
    typeof Object.getOwnPropertyDescriptor(firstVerse, 'modernPhoneticZh')?.get === 'function'
  ) {
    return 2;
  }
  return 0;
}

function getRawVerseTextForIndex(
  v: DharaniEntry['verses'][number],
  chineseOnly: boolean,
  classicalStr: string,
  lazyMode: 0 | 1 | 2
): string {
  if (chineseOnly) {
    return v.tangNoteZh ? `${classicalStr} ${v.tangNoteZh}` : classicalStr;
  }
  const modernStr = readOwnConcreteVerseStr(v, 'modernPhoneticZh', lazyMode);
  let s = v.iast || '';
  if (v.siddhamOriginal) s = s ? `${s} ${v.siddhamOriginal}` : v.siddhamOriginal;
  if (v.devanagariOriginal) s = s ? `${s} ${v.devanagariOriginal}` : v.devanagariOriginal;
  if (v.diplomaticOriginal) s = s ? `${s} ${v.diplomaticOriginal}` : v.diplomaticOriginal;
  if (classicalStr) s = s ? `${s} ${classicalStr}` : classicalStr;
  if (modernStr) s = s ? `${s} ${modernStr}` : modernStr;
  if (v.meaningZh) s = s ? `${s} ${v.meaningZh}` : v.meaningZh;
  return s;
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

const COMPACT_SKT_SYL_RE =
  /(?:^|\s)[a-zāīūṛṝḷḹēōṃḥṅñṭḍṇśṣ]{1,3}\s+[a-zāīūṛṝḷḹēōṃḥṅñṭḍṇśṣ]{1,3}\s+[a-zāīūṛṝḷḹēōṃḥṅñṭḍṇśṣ]{1,3}(?:\s|$)/i;

const ENTRY_META_CACHE = new WeakMap<DharaniEntry, IndexedLiteralDoc>();

/**
 * Ultra-fast metadata-only doc builder (~10x faster than full verse indexing on hydrated corpora).
 * Reuses `ENTRY_INDEX_CACHE` if the entry was already fully indexed; otherwise normalizes ONLY
 * title/taishoNo/deity/sutraSource/db metadata (ZERO verse-body normalization!) for <12ms Wave-1 streaming.
 */
function getIndexedMetaOnlyDoc(entry: DharaniEntry): IndexedLiteralDoc {
  const fullCached = ENTRY_INDEX_CACHE.get(entry);
  if (fullCached) return fullCached;
  const metaCached = ENTRY_META_CACHE.get(entry);
  if (metaCached) return metaCached;

  const dbId = resolveEntryDatabaseId(entry);
  const dbMeta = getDatabaseMeta(dbId);
  const chineseOnly = isClassicalChineseOnlyEntry(entry);

  const canonIds = extractCanonicalIds(entry.taishoNo, entry.provenance.cbetaId);
  const shortCanonAliases = deriveShortCanonAliases(canonIds);

  const sktTitle = chineseOnly ? '' : entry.titleSanskritIast || '';
  const compactSktTitle =
    sktTitle && COMPACT_SKT_SYL_RE.test(sktTitle) ? sktTitle.replace(/\s+/g, '') : '';
  const rawTitle = `${entry.titleZh} ${sktTitle} ${compactSktTitle} ${entry.titleEnglish}`;
  const rawDbAndNo = `${dbMeta.labelZh} ${dbMeta.shortLabelZh} ${entry.taishoNo} ${entry.provenance.cbetaId || ''} ${shortCanonAliases.join(' ')} ${entry.provenance.gretilFile || ''} ${entry.provenance.databaseId || ''} ${entry.provenance.databaseBadgeZh || ''}`;
  const rawDeity = `${entry.deityZh} ${entry.translatorZh} ${entry.sutraSourceZh}`;

  const vLen = entry.verses.length;
  const stubHint = vLen === 0 ? getCatalogStubHint(entry) : undefined;
  const effectiveVerses = Math.max(
    vLen,
    stubHint ? Math.max(stubHint.totalVerseCount ?? 0, stubHint.verseCount) : 0
  );
  const contentChars =
    effectiveVerses > 0
      ? Math.max(
          countNonWsChars(entry.provenance.rawSnippet || ''),
          effectiveVerses * (chineseOnly ? 24 : 84)
        )
      : countNonWsChars(entry.provenance.rawSnippet || '');

  const litTitle = normalizeIndexedLiteralText(rawTitle);
  const litDbAndNo = normalizeIndexedLiteralText(rawDbAndNo);
  const litDeity = normalizeIndexedLiteralText(rawDeity);
  const litMeta = `${litTitle} ${litDbAndNo} ${litDeity}`;
  const hasSubstantiveContent = effectiveVerses > 0 || contentChars >= 12;

  const doc: IndexedLiteralDoc = {
    entryId: entry.id,
    dbId,
    litTitle,
    litDbAndNo,
    litDeity,
    litMeta,
    litNotes: '',
    litVerseBlob: '',
    canonIds,
    shortCanonAliases,
    hasSubstantiveContent,
    contentChars,
  };
  ENTRY_META_CACHE.set(entry, doc);
  return doc;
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
    sktTitle && COMPACT_SKT_SYL_RE.test(sktTitle) ? sktTitle.replace(/\s+/g, '') : '';
  const rawTitle = `${entry.titleZh} ${sktTitle} ${compactSktTitle} ${entry.titleEnglish}`;
  const rawDbAndNo = `${dbMeta.labelZh} ${dbMeta.shortLabelZh} ${entry.taishoNo} ${entry.provenance.cbetaId || ''} ${shortCanonAliases.join(' ')} ${entry.provenance.gretilFile || ''} ${entry.provenance.databaseId || ''} ${entry.provenance.databaseBadgeZh || ''}`;
  const rawDeity = `${entry.deityZh} ${entry.translatorZh} ${entry.sutraSourceZh}`;
  const rawNotes = `${entry.provenance.manuscriptNotesZh || ''} ${entry.provenance.editionCitation || ''}`;

  let contentChars = 0;
  const verses = entry.verses;
  const vLen = verses.length;
  const stubHint = vLen === 0 ? getCatalogStubHint(entry) : undefined;
  // Detect lazy getters (including LAZY_VERSE_PROTO prototype getters!) ONCE per entry
  const lazyMode: 0 | 1 | 2 = vLen > 0 ? detectVerseLazyGetterMode(verses[0]) : 0;

  let rawVerseJoined = '';
  if (vLen === 1) {
    const v = verses[0];
    const classicalStr = readOwnConcreteVerseStr(v, 'classicalTranslitZh', lazyMode);
    contentChars = chineseOnly
      ? classicalStr.replace(/[（(][^）)]*[）)]|[｜|\s]/g, '').length
      : countNonWsChars(v.iast || v.diplomaticOriginal || classicalStr);
    rawVerseJoined = getRawVerseTextForIndex(v, chineseOnly, classicalStr, lazyMode);
  } else if (vLen > 1) {
    const verseChunks = new Array<string>(vLen);
    for (let i = 0; i < vLen; i++) {
      const v = verses[i];
      const classicalStr = readOwnConcreteVerseStr(v, 'classicalTranslitZh', lazyMode);
      contentChars += chineseOnly
        ? classicalStr.replace(/[（(][^）)]*[）)]|[｜|\s]/g, '').length
        : countNonWsChars(v.iast || v.diplomaticOriginal || classicalStr);
      verseChunks[i] = getRawVerseTextForIndex(v, chineseOnly, classicalStr, lazyMode);
    }
    // Use ASCII Unit Separator (\u001f) between verses so single-token CJK substrings
    // cannot falsely span across verse boundaries, enabling lossless deferred per-verse scanning.
    rawVerseJoined = verseChunks.join('\u001f');
  } else if (stubHint && (stubHint.totalVerseCount || stubHint.verseCount > 0)) {
    const stubVerses = Math.max(stubHint.totalVerseCount ?? 0, stubHint.verseCount);
    contentChars = Math.max(
      countNonWsChars(entry.provenance.rawSnippet || ''),
      stubVerses * (stubHint.hasSanskrit ? 96 : 24)
    );
  }

  const litTitle = normalizeIndexedLiteralText(rawTitle);
  const litDbAndNo = normalizeIndexedLiteralText(rawDbAndNo);
  const litDeity = normalizeIndexedLiteralText(rawDeity);
  const litMeta = `${litTitle} ${litDbAndNo} ${litDeity}`;
  const litNotes = rawNotes.trim() ? normalizeIndexedLiteralText(rawNotes) : '';
  const litVerseBlob = rawVerseJoined ? normalizeIndexedLiteralText(rawVerseJoined) : '';
  const hasSubstantiveContent =
    vLen > 0 ||
    (stubHint ? Math.max(stubHint.totalVerseCount ?? 0, stubHint.verseCount) > 0 : false) ||
    contentChars >= 12;

  const doc: IndexedLiteralDoc = {
    entryId: entry.id,
    dbId,
    litTitle,
    litDbAndNo,
    litDeity,
    litMeta,
    litNotes,
    litVerseBlob,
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
    const verses = entry.verses;
    const vLen = verses.length;
    if (vLen === 0) {
      doc.litVerses = [];
    } else if (vLen === 1) {
      // Single-verse entry: doc.litVerseBlob IS ALREADY the exact normalized verse[0]!
      doc.litVerses = [doc.litVerseBlob];
    } else {
      const chineseOnly = isClassicalChineseOnlyEntry(entry);
      const lazyMode = detectVerseLazyGetterMode(verses[0]);
      const out = new Array<string>(vLen);
      for (let i = 0; i < vLen; i++) {
        const v = verses[i];
        const classicalStr = readOwnConcreteVerseStr(v, 'classicalTranslitZh', lazyMode);
        out[i] = normalizeIndexedLiteralText(
          getRawVerseTextForIndex(v, chineseOnly, classicalStr, lazyMode)
        );
      }
      doc.litVerses = out;
    }
  }
  return doc.litVerses;
}

function ensurePhonDoc(
  _entry: DharaniEntry,
  doc: IndexedLiteralDoc
): {
  phonTitle: string;
  phonDbAndNo: string;
  phonDeity: string;
  phonMeta: string;
  phonVerseBlob: string;
} {
  if (doc.phonMeta === undefined) {
    doc.phonTitle = HAS_CJK_RE.test(doc.litTitle) ? foldCjkPhonetic(doc.litTitle) : doc.litTitle;
    doc.phonDbAndNo = HAS_CJK_RE.test(doc.litDbAndNo) ? foldCjkPhonetic(doc.litDbAndNo) : doc.litDbAndNo;
    doc.phonDeity = HAS_CJK_RE.test(doc.litDeity) ? foldCjkPhonetic(doc.litDeity) : doc.litDeity;
    doc.phonMeta = `${doc.phonTitle} ${doc.phonDbAndNo} ${doc.phonDeity}`;
    doc.phonVerseBlob =
      doc.litVerseBlob && HAS_CJK_RE.test(doc.litVerseBlob)
        ? foldCjkPhonetic(doc.litVerseBlob)
        : doc.litVerseBlob;
  }
  return {
    phonTitle: doc.phonTitle!,
    phonDbAndNo: doc.phonDbAndNo!,
    phonDeity: doc.phonDeity!,
    phonMeta: doc.phonMeta,
    phonVerseBlob: doc.phonVerseBlob!,
  };
}

function ensurePhonVerses(entry: DharaniEntry, doc: IndexedLiteralDoc): string[] {
  if (!doc.phonVerses) {
    const litV = ensureLitVerses(entry, doc);
    doc.phonVerses = litV.map((s) => foldCjkPhonetic(s));
  }
  return doc.phonVerses;
}

// ============================================================================
// Corpus & Canon Hybrid Inverted Indexes (WeakMap-cached per array reference)
// ============================================================================

const INVERTED_INDEX_MIN_DOCS = 200;
let nextCanonArrayTag = 1;
const CANON_ARRAY_TAG = new WeakMap<CanonCatalogItem[], number>();

function getCanonArrayTag(canonCatalog: CanonCatalogItem[]): number {
  if (canonCatalog.length === 0) return 0;
  let tag = CANON_ARRAY_TAG.get(canonCatalog);
  if (!tag) {
    tag = nextCanonArrayTag++;
    CANON_ARRAY_TAG.set(canonCatalog, tag);
  }
  return tag;
}

interface CorpusSearchIndex {
  entries: DharaniEntry[];
  docs: IndexedLiteralDoc[];
  useInverted: boolean;
  entryById: Map<string, DharaniEntry>;
  docIdByEntryId: Map<string, number>;
  canonIdToDocs: Map<string, number[]>;
  litCoreIndex: InvertedGramIndex | null;
  litTitleIndex: InvertedGramIndex | null;
  litNotesIndex: InvertedGramIndex | null;
  phonIndex: InvertedGramIndex | null;
  /**
   * Doc indices whose entry object was replaced/hydrated after the shared inverted index
   * was built (<= 256 docs). Always unioned into candidate lists for 100% lossless recall
   * without triggering a 1,100ms+ full inverted index rebuild!
   */
  extraDirtyDocIds: number[];
  clusterDocsCache: Map<string, number[]>;
  allByDbCache: LruCache<string, DatabaseGroupedSearchResult>;
  suggestionsCache: LruCache<string, SearchSuggestionItem[]>;
  dirFilterCache: LruCache<string, DharaniEntry[]>;
  /** Prefix-narrowing cache for incremental live typing (e.g. "大" -> "大悲" -> "大悲咒") */
  prefixLitCache: LruCache<string, number[]>;
}

interface CanonSearchIndex {
  items: IndexedCanonItem[];
  useInverted: boolean;
  canonIdToIdxs: Map<string, number[]>;
  litIndex: InvertedGramIndex | null;
  litTitleIndex: InvertedGramIndex | null;
  phonIndex: InvertedGramIndex | null;
  clusterItemsCache: Map<string, number[]>;
}

const CORPUS_SEARCH_INDEX_CACHE = new WeakMap<DharaniEntry[], CorpusSearchIndex>();
const CANON_SEARCH_INDEX_CACHE = new WeakMap<CanonCatalogItem[], CanonSearchIndex>();
const MAX_DELTA_DIRTY_DOCS = 256;
let lastBuiltCorpusIndex: CorpusSearchIndex | null = null;

function pushMapArr(map: Map<string, number[]>, key: string, id: number): void {
  const arr = map.get(key);
  if (arr) {
    if (arr[arr.length - 1] !== id) arr.push(id);
  } else {
    map.set(key, [id]);
  }
}

/**
 * Attempts O(1) cache lookup, 0.08ms exact-clone alias, or <2ms small-delta patch reuse
 * (e.g. after `ensureEntriesHydrated` replaces 16 visible stub cards in a 14,531-entry array).
 * NEVER runs a full inverted index rebuild.
 */
function tryGetOrDeltaReuseCorpusIndex(entries: DharaniEntry[]): CorpusSearchIndex | null {
  const cached = CORPUS_SEARCH_INDEX_CACHE.get(entries);
  if (cached) return cached;

  const prev = lastBuiltCorpusIndex;
  const n = entries.length;
  if (!prev || !prev.useInverted || prev.entries.length !== n || n < INVERTED_INDEX_MIN_DOCS) {
    return null;
  }

  const prevEntries = prev.entries;
  const changed: number[] = [];
  for (let i = 0; i < n; i++) {
    if (prevEntries[i] !== entries[i]) {
      changed.push(i);
      if (changed.length + prev.extraDirtyDocIds.length > MAX_DELTA_DIRTY_DOCS) {
        return null;
      }
    }
  }

  // Zero entries changed (pure array clone): alias directly in 0.08ms!
  if (changed.length === 0) {
    CORPUS_SEARCH_INDEX_CACHE.set(entries, prev);
    return prev;
  }

  // Small delta (e.g. 1..256 entries hydrated on demand): patch docs & union dirty IDs in <2ms!
  const docs = prev.docs.slice();
  const entryById = new Map(prev.entryById);
  const docIdByEntryId = new Map(prev.docIdByEntryId);
  const dirtySet = new Set<number>(prev.extraDirtyDocIds);

  for (let ci = 0; ci < changed.length; ci++) {
    const idx = changed[ci];
    const nextEntry = entries[idx];
    const nextDoc = getIndexedEntryDoc(nextEntry);
    docs[idx] = nextDoc;
    entryById.set(nextEntry.id, nextEntry);
    docIdByEntryId.set(nextEntry.id, idx);
    dirtySet.add(idx);
  }

  const extraDirtyDocIds = Array.from(dirtySet).sort((a, b) => a - b);
  const patched: CorpusSearchIndex = {
    entries,
    docs,
    useInverted: true,
    entryById,
    docIdByEntryId,
    canonIdToDocs: prev.canonIdToDocs,
    litCoreIndex: prev.litCoreIndex,
    litTitleIndex: prev.litTitleIndex,
    litNotesIndex: prev.litNotesIndex,
    phonIndex: null,
    extraDirtyDocIds,
    clusterDocsCache: new Map(),
    allByDbCache: new LruCache(256),
    suggestionsCache: new LruCache(256),
    dirFilterCache: new LruCache(128),
    prefixLitCache: new LruCache(64),
  };
  CORPUS_SEARCH_INDEX_CACHE.set(entries, patched);
  lastBuiltCorpusIndex = patched;
  return patched;
}

/**
 * Returns true if `entries` already has a warm (or <2ms delta-reusable) search index.
 */
export function hasWarmCorpusSearchIndex(entries: DharaniEntry[]): boolean {
  if (entries.length < INVERTED_INDEX_MIN_DOCS) return true;
  return tryGetOrDeltaReuseCorpusIndex(entries) !== null;
}

function getOrBuildCorpusSearchIndex(entries: DharaniEntry[]): CorpusSearchIndex {
  const reused = tryGetOrDeltaReuseCorpusIndex(entries);
  if (reused) return reused;

  const n = entries.length;
  const useInverted = n >= INVERTED_INDEX_MIN_DOCS;
  const docs = new Array<IndexedLiteralDoc>(n);
  const entryById = new Map<string, DharaniEntry>();
  const docIdByEntryId = new Map<string, number>();
  const canonIdToDocs = new Map<string, number[]>();

  const litCoreIndex = useInverted ? new InvertedGramIndex(n, 1200, 1200, false) : null;
  const litTitleIndex = useInverted ? new InvertedGramIndex(n, 1500, 1500, true) : null;
  const litNotesIndex = useInverted ? new InvertedGramIndex(n, 1200, 1200, false) : null;

  for (let i = 0; i < n; i++) {
    const e = entries[i];
    const doc = getIndexedEntryDoc(e);
    docs[i] = doc;
    entryById.set(e.id, e);
    docIdByEntryId.set(e.id, i);

    if (useInverted) {
      for (const cid of doc.canonIds) {
        pushMapArr(canonIdToDocs, cid, i);
        const base = cid.replace(/[a-z]$/, '');
        if (base !== cid) pushMapArr(canonIdToDocs, base, i);
      }
      for (let a = 0; a < doc.shortCanonAliases.length; a++) {
        pushMapArr(canonIdToDocs, doc.shortCanonAliases[a], i);
      }

      // Title/DB index keeps 1-char CJK for fast title-hit probes; body/notes indexes use 2/3-grams only
      litTitleIndex!.addText(i, doc.litTitle, true);
      litTitleIndex!.addText(i, doc.litDbAndNo, true);

      litCoreIndex!.addText(i, doc.litMeta, false);
      if (doc.litVerseBlob) {
        litCoreIndex!.addText(i, doc.litVerseBlob, false);
      }
      if (doc.litNotes) {
        litNotesIndex!.addText(i, doc.litNotes, false);
      }
    }
  }

  if (useInverted) {
    litCoreIndex!.finalize();
    litTitleIndex!.finalize();
    litNotesIndex!.finalize();
  }

  const built: CorpusSearchIndex = {
    entries,
    docs,
    useInverted,
    entryById,
    docIdByEntryId,
    canonIdToDocs,
    litCoreIndex,
    litTitleIndex,
    litNotesIndex,
    phonIndex: null,
    extraDirtyDocIds: [],
    clusterDocsCache: new Map(),
    allByDbCache: new LruCache(256),
    suggestionsCache: new LruCache(256),
    dirFilterCache: new LruCache(128),
    prefixLitCache: new LruCache(64),
  };
  CORPUS_SEARCH_INDEX_CACHE.set(entries, built);
  if (useInverted) {
    lastBuiltCorpusIndex = built;
  }
  return built;
}

// Phonetic fallback ONLY runs on CJK misses & pasted transliterations (never ASCII!).
// Avoiding a 2.0s / 120MB duplicate 400k-bucket phonetic inverted index keeps 1st CJK miss ~350ms
// and subsequent uncached CJK misses ~10ms via fast CJK-guarded native String.includes scans!
function ensureCorpusPhonIndex(_idx: CorpusSearchIndex): InvertedGramIndex | null {
  return null;
}

function getOrBuildCanonSearchIndex(canonCatalog: CanonCatalogItem[]): CanonSearchIndex {
  const cached = CANON_SEARCH_INDEX_CACHE.get(canonCatalog);
  if (cached) return cached;

  const n = canonCatalog.length;
  const useInverted = n >= INVERTED_INDEX_MIN_DOCS;
  const items = new Array<IndexedCanonItem>(n);
  const canonIdToIdxs = new Map<string, number[]>();
  const litIndex = useInverted ? new InvertedGramIndex(n, 1500, 1400, false, true) : null;
  const litTitleIndex = useInverted ? new InvertedGramIndex(n, 1500, 1400, true, false) : null;

  for (let i = 0; i < n; i++) {
    const item = getIndexedCanonItem(canonCatalog[i]);
    items[i] = item;
    if (useInverted) {
      pushMapArr(canonIdToIdxs, item.normId, i);
      const base = item.normId.replace(/[a-z]$/, '');
      if (base !== item.normId) pushMapArr(canonIdToIdxs, base, i);
      for (let a = 0; a < item.shortAliases.length; a++) {
        pushMapArr(canonIdToIdxs, item.shortAliases[a], i);
      }
      litIndex!.addText(i, item.litHay, false);
      litTitleIndex!.addText(i, item.litTitle, true);
    }
  }

  if (useInverted) {
    litIndex!.finalize();
    litTitleIndex!.finalize();
  }

  const built: CanonSearchIndex = {
    items,
    useInverted,
    canonIdToIdxs,
    litIndex,
    litTitleIndex,
    phonIndex: null,
    clusterItemsCache: new Map(),
  };
  CANON_SEARCH_INDEX_CACHE.set(canonCatalog, built);
  return built;
}

function ensureCanonPhonIndex(_idx: CanonSearchIndex): InvertedGramIndex | null {
  return null;
}

// Taishō (614 items) and Spec12DB (3,524 items, early-exiting after 3 hits) scan linearly in <0.5ms;
// avoiding 500ms/285ms eager inverted index builds keeps first-miss latency sub-millisecond!
function getTaishoLitGramIndex(): InvertedGramIndex | null {
  return taishoLitGramIndex;
}

function getTaishoPhonGramIndex(): InvertedGramIndex | null {
  return taishoPhonGramIndex;
}

function getSpec12LitGramIndex(): InvertedGramIndex | null {
  return spec12LitGramIndex;
}

function getSpec12PhonGramIndex(): InvertedGramIndex | null {
  return spec12PhonGramIndex;
}

/**
 * Resolves and caches the exact sorted `docId[]` in `idx` that match a single `CompiledCanonicalCluster`.
 * Uses O(1) canonId/entryId lookups + inverted posting lists for title/deity terms (falls back to scan
 * only if a cluster term is saturated), then caches the exact matched docIds for <0.01ms future lookups!
 */
function getClusterMatchedDocIds(idx: CorpusSearchIndex, cl: CompiledCanonicalCluster): number[] {
  const hit = idx.clusterDocsCache.get(cl.id);
  if (hit) return hit;

  if (!idx.useInverted || !idx.litCoreIndex) {
    const out: number[] = [];
    for (let i = 0; i < idx.docs.length; i++) {
      if (matchesClusterAgainstEntry(cl, idx.docs[i])) out.push(i);
    }
    idx.clusterDocsCache.set(cl.id, out);
    return out;
  }

  // Collect candidate docIds via canonIds, entryIds, and all cluster title/skt keywords
  const candidateLists: PostingList[] = [];
  let needFullScan = false;

  const directIds: number[] = [];
  for (const cid of cl.canonIdSet) {
    const arr = idx.canonIdToDocs.get(cid);
    if (arr) candidateLists.push(arr);
  }
  for (const bcid of cl.canonBaseIdSet) {
    const arr = idx.canonIdToDocs.get(bcid);
    if (arr) candidateLists.push(arr);
  }
  for (const eid of cl.entryIdSet) {
    const did = idx.docIdByEntryId.get(eid);
    if (did !== undefined) directIds.push(did);
  }
  if (directIds.length > 0) {
    directIds.sort((a, b) => a - b);
    candidateLists.push(directIds);
  }

  for (let i = 0; i < cl.zhTitleTerms.length; i++) {
    const cand = idx.litCoreIndex.querySubstring(cl.zhTitleTerms[i]);
    if (cand === null) {
      needFullScan = true;
      break;
    }
    if (cand.length > 0) candidateLists.push(cand);
  }

  if (!needFullScan) {
    for (let i = 0; i < cl.sktLongSubstrings.length; i++) {
      const cand = idx.litCoreIndex.querySubstring(cl.sktLongSubstrings[i]);
      if (cand === null) {
        needFullScan = true;
        break;
      }
      if (cand.length > 0) candidateLists.push(cand);
    }
  }

  if (!needFullScan && cl.sktExactRegexes.length > 0) {
    for (let i = 0; i < cl.sktExactRegexes.length; i++) {
      // Extract the literal stem from `(?<![a-z])stem(?![a-z])`
      const src = cl.sktExactRegexes[i].source;
      const m = src.match(/^\(\?<!\[a-z\]\)([a-z0-9]+)\(\?!\[a-z\]\)$/);
      if (!m) {
        needFullScan = true;
        break;
      }
      const cand = idx.litCoreIndex.querySubstring(m[1]);
      if (cand === null) {
        needFullScan = true;
        break;
      }
      if (cand.length > 0) candidateLists.push(cand);
    }
  }

  if (!needFullScan && idx.extraDirtyDocIds.length > 0) {
    candidateLists.push(idx.extraDirtyDocIds);
  }

  const verified: number[] = [];
  if (needFullScan) {
    for (let i = 0; i < idx.docs.length; i++) {
      if (matchesClusterAgainstEntry(cl, idx.docs[i])) verified.push(i);
    }
  } else {
    const unioned = unionSortedLists(candidateLists);
    for (let i = 0; i < unioned.length; i++) {
      const docId = unioned[i];
      if (matchesClusterAgainstEntry(cl, idx.docs[docId])) verified.push(docId);
    }
  }

  idx.clusterDocsCache.set(cl.id, verified);
  return verified;
}

function getClusterMatchedCanonIdxs(idx: CanonSearchIndex, cl: CompiledCanonicalCluster): number[] {
  const hit = idx.clusterItemsCache.get(cl.id);
  if (hit) return hit;

  if (!idx.useInverted || !idx.litTitleIndex) {
    const out: number[] = [];
    for (let i = 0; i < idx.items.length; i++) {
      if (matchesClusterAgainstCanonItem(cl, idx.items[i])) out.push(i);
    }
    idx.clusterItemsCache.set(cl.id, out);
    return out;
  }

  const candidateLists: PostingList[] = [];
  let needFullScan = false;

  for (const cid of cl.canonIdSet) {
    const arr = idx.canonIdToIdxs.get(cid);
    if (arr) candidateLists.push(arr);
  }
  for (const bcid of cl.canonBaseIdSet) {
    const arr = idx.canonIdToIdxs.get(bcid);
    if (arr) candidateLists.push(arr);
  }
  for (let i = 0; i < cl.zhTitleTerms.length; i++) {
    const cand = idx.litTitleIndex.querySubstring(cl.zhTitleTerms[i]);
    if (cand === null) {
      needFullScan = true;
      break;
    }
    if (cand.length > 0) candidateLists.push(cand);
  }

  const verified: number[] = [];
  if (needFullScan) {
    for (let i = 0; i < idx.items.length; i++) {
      if (matchesClusterAgainstCanonItem(cl, idx.items[i])) verified.push(i);
    }
  } else {
    const unioned = unionSortedLists(candidateLists);
    for (let i = 0; i < unioned.length; i++) {
      const ci = unioned[i];
      if (matchesClusterAgainstCanonItem(cl, idx.items[ci])) verified.push(ci);
    }
  }

  idx.clusterItemsCache.set(cl.id, verified);
  return verified;
}

/**
 * Background non-blocking idle warmup of the lightweight literal & inverted search index.
 * Strictly time-budgeted (<= 6ms per idle slice) and pauses completely whenever audio
 * recitation is active so background indexing never steals main-thread frames or stutters playback.
 */
let activeWarmupCancel: (() => void) | null = null;

function isAudioRecitationActive(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    const engine = (
      window as unknown as {
        sarvaAudioEngine?: {
          getPlaybackCoarseMetaSnapshot?: () => { isPlaying?: boolean; isLoadingAudio?: boolean };
          getPlaybackMetaSnapshot?: () => { isPlaying?: boolean; isLoadingAudio?: boolean };
          getState?: () => { isPlaying?: boolean; isLoadingAudio?: boolean };
        };
      }
    ).sarvaAudioEngine;
    const st =
      engine?.getPlaybackCoarseMetaSnapshot?.() ??
      engine?.getPlaybackMetaSnapshot?.() ??
      engine?.getState?.();
    return Boolean(st?.isPlaying || st?.isLoadingAudio);
  } catch {
    return false;
  }
}

export function scheduleIdleSearchIndexWarmup(entries: DharaniEntry[], initialDelayMs = 1500): void {
  if (typeof window === 'undefined' || entries.length === 0) return;
  if (tryGetOrDeltaReuseCorpusIndex(entries)) return;
  if (activeWarmupCancel) {
    activeWarmupCancel();
    activeWarmupCancel = null;
  }

  const n = entries.length;
  const useInverted = n >= INVERTED_INDEX_MIN_DOCS;
  const docs = new Array<IndexedLiteralDoc>(n);
  const entryById = new Map<string, DharaniEntry>();
  const docIdByEntryId = new Map<string, number>();
  const canonIdToDocs = new Map<string, number[]>();
  const litCoreIndex = useInverted ? new InvertedGramIndex(n, 1200, 1200, false) : null;
  const litTitleIndex = useInverted ? new InvertedGramIndex(n, 1500, 1500, true) : null;
  const litNotesIndex = useInverted ? new InvertedGramIndex(n, 1200, 1200, false) : null;

  let cursor = 0;
  let finalizeStage = 0;
  let cancelled = false;
  let timerId: number | null = null;
  let idleId: number | null = null;
  const SLICE_BUDGET_MS = 5;
  const winAny = window as unknown as {
    requestIdleCallback?: (cb: () => void, opts?: { timeout?: number }) => number;
    cancelIdleCallback?: (id: number) => void;
  };

  const scheduleNext = (delayMs: number) => {
    if (cancelled) return;
    if (delayMs > 0) {
      timerId = window.setTimeout(() => {
        timerId = null;
        if (cancelled) return;
        if (typeof winAny.requestIdleCallback === 'function') {
          idleId = winAny.requestIdleCallback(
            () => {
              idleId = null;
              step();
            },
            { timeout: 600 }
          );
        } else {
          step();
        }
      }, delayMs);
    } else if (typeof winAny.requestIdleCallback === 'function') {
      idleId = winAny.requestIdleCallback(
        () => {
          idleId = null;
          step();
        },
        { timeout: 600 }
      );
    } else {
      timerId = window.setTimeout(() => {
        timerId = null;
        step();
      }, 36);
    }
  };

  const step = () => {
    if (cancelled || CORPUS_SEARCH_INDEX_CACHE.has(entries)) return;
    // Never contend with active chanting playback or audio synthesis!
    if (isAudioRecitationActive()) {
      scheduleNext(750);
      return;
    }

    const sliceStart = typeof performance !== 'undefined' ? performance.now() : Date.now();
    const nowFn = typeof performance !== 'undefined' ? () => performance.now() : () => Date.now();

    if (cursor < n) {
      while (cursor < n) {
        const i = cursor++;
        const e = entries[i];
        const doc = getIndexedEntryDoc(e);
        classifyDharaniEntryKind(e);
        docs[i] = doc;
        entryById.set(e.id, e);
        docIdByEntryId.set(e.id, i);

        if (useInverted) {
          for (const cid of doc.canonIds) {
            pushMapArr(canonIdToDocs, cid, i);
            const base = cid.replace(/[a-z]$/, '');
            if (base !== cid) pushMapArr(canonIdToDocs, base, i);
          }
          for (let a = 0; a < doc.shortCanonAliases.length; a++) {
            pushMapArr(canonIdToDocs, doc.shortCanonAliases[a], i);
          }

          litTitleIndex!.addText(i, doc.litTitle, true);
          litTitleIndex!.addText(i, doc.litDbAndNo, true);
          litCoreIndex!.addText(i, doc.litMeta, false);
          if (doc.litVerseBlob) {
            litCoreIndex!.addText(i, doc.litVerseBlob, false);
          }
          if (doc.litNotes) {
            litNotesIndex!.addText(i, doc.litNotes, false);
          }
        }

        if (nowFn() - sliceStart >= SLICE_BUDGET_MS) {
          break;
        }
      }
      scheduleNext(24);
      return;
    }

    // Finalize each inverted index in its own tiny slice so no single frame ever janks
    if (useInverted) {
      if (finalizeStage === 0) {
        litCoreIndex!.finalize();
        finalizeStage = 1;
        scheduleNext(24);
        return;
      }
      if (finalizeStage === 1) {
        litTitleIndex!.finalize();
        finalizeStage = 2;
        scheduleNext(24);
        return;
      }
      if (finalizeStage === 2) {
        litNotesIndex!.finalize();
        finalizeStage = 3;
      }
    }

    if (!cancelled && !CORPUS_SEARCH_INDEX_CACHE.has(entries)) {
      const built: CorpusSearchIndex = {
        entries,
        docs,
        useInverted,
        entryById,
        docIdByEntryId,
        canonIdToDocs,
        litCoreIndex,
        litTitleIndex,
        litNotesIndex,
        phonIndex: null,
        extraDirtyDocIds: [],
        clusterDocsCache: new Map(),
        allByDbCache: new LruCache(256),
        suggestionsCache: new LruCache(256),
        dirFilterCache: new LruCache(128),
        prefixLitCache: new LruCache(64),
      };
      CORPUS_SEARCH_INDEX_CACHE.set(entries, built);
      if (useInverted) {
        lastBuiltCorpusIndex = built;
      }
    }
  };

  // Defer warmup until initial render & ONNX startup settle
  scheduleNext(initialDelayMs);
  activeWarmupCancel = () => {
    cancelled = true;
    if (timerId !== null) {
      window.clearTimeout(timerId);
      timerId = null;
    }
    if (idleId !== null && typeof winAny.cancelIdleCallback === 'function') {
      winAny.cancelIdleCallback(idleId);
      idleId = null;
    }
  };
}

let activeCanonWarmupCancel: (() => void) | null = null;

/**
 * Background non-blocking idle warmup of `CANON_SEARCH_INDEX_CACHE` (5,017 CBETA scriptures)
 * in <= 5ms slices so `streamSearchAllByDatabase` hits the 1ms warm inverted index path on all
 * subsequent queries instead of falling back to linear scans.
 */
export function scheduleIdleCanonSearchIndexWarmup(
  canonCatalog: CanonCatalogItem[],
  initialDelayMs = 450
): void {
  if (typeof window === 'undefined' || canonCatalog.length < INVERTED_INDEX_MIN_DOCS) return;
  if (CANON_SEARCH_INDEX_CACHE.has(canonCatalog)) return;
  if (activeCanonWarmupCancel) {
    activeCanonWarmupCancel();
    activeCanonWarmupCancel = null;
  }

  const n = canonCatalog.length;
  const items = new Array<IndexedCanonItem>(n);
  const canonIdToIdxs = new Map<string, number[]>();
  const litIndex = new InvertedGramIndex(n, 1500, 1400, false, true);
  const litTitleIndex = new InvertedGramIndex(n, 1500, 1400, true, false);

  let cursor = 0;
  let finalizeStage = 0;
  let cancelled = false;
  let timerId: number | null = null;
  let idleId: number | null = null;
  const SLICE_BUDGET_MS = 5;
  const winAny = window as unknown as {
    requestIdleCallback?: (cb: () => void, opts?: { timeout?: number }) => number;
    cancelIdleCallback?: (id: number) => void;
  };

  const scheduleNext = (delayMs: number) => {
    if (cancelled) return;
    if (delayMs > 0) {
      timerId = window.setTimeout(() => {
        timerId = null;
        if (cancelled) return;
        if (typeof winAny.requestIdleCallback === 'function') {
          idleId = winAny.requestIdleCallback(
            () => {
              idleId = null;
              step();
            },
            { timeout: 500 }
          );
        } else {
          step();
        }
      }, delayMs);
    } else if (typeof winAny.requestIdleCallback === 'function') {
      idleId = winAny.requestIdleCallback(
        () => {
          idleId = null;
          step();
        },
        { timeout: 500 }
      );
    } else {
      timerId = window.setTimeout(() => {
        timerId = null;
        step();
      }, 24);
    }
  };

  const step = () => {
    if (cancelled || CANON_SEARCH_INDEX_CACHE.has(canonCatalog)) return;
    if (isAudioRecitationActive()) {
      scheduleNext(750);
      return;
    }

    const nowFn = typeof performance !== 'undefined' ? () => performance.now() : () => Date.now();
    const sliceStart = nowFn();

    if (cursor < n) {
      while (cursor < n) {
        const i = cursor++;
        const item = getIndexedCanonItem(canonCatalog[i]);
        items[i] = item;
        pushMapArr(canonIdToIdxs, item.normId, i);
        const base = item.normId.replace(/[a-z]$/, '');
        if (base !== item.normId) pushMapArr(canonIdToIdxs, base, i);
        for (let a = 0; a < item.shortAliases.length; a++) {
          pushMapArr(canonIdToIdxs, item.shortAliases[a], i);
        }
        litIndex.addText(i, item.litHay, false);
        litTitleIndex.addText(i, item.litTitle, true);

        if (nowFn() - sliceStart >= SLICE_BUDGET_MS) {
          break;
        }
      }
      scheduleNext(16);
      return;
    }

    if (finalizeStage === 0) {
      litIndex.finalize();
      finalizeStage = 1;
      scheduleNext(16);
      return;
    }
    if (finalizeStage === 1) {
      litTitleIndex.finalize();
      finalizeStage = 2;
    }

    if (!cancelled && !CANON_SEARCH_INDEX_CACHE.has(canonCatalog)) {
      CANON_SEARCH_INDEX_CACHE.set(canonCatalog, {
        items,
        useInverted: true,
        canonIdToIdxs,
        litIndex,
        litTitleIndex,
        phonIndex: null,
        clusterItemsCache: new Map(),
      });
    }
  };

  scheduleNext(initialDelayMs);
  activeCanonWarmupCancel = () => {
    cancelled = true;
    if (timerId !== null) {
      window.clearTimeout(timerId);
      timerId = null;
    }
    if (idleId !== null && typeof winAny.cancelIdleCallback === 'function') {
      winAny.cancelIdleCallback(idleId);
      idleId = null;
    }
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
  if (!hay) return false;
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

/**
 * Checks whether ALL tokens (or tokenAlts) match across the union of `h1` and `h2`
 * (zero-allocation exact equivalent of `matchesHay(`${h1} ${h2}`, q, tokens, tokenAlts)`!).
 */
function matchesPairHay(
  h1: string,
  h2: string,
  q: string,
  tokens: string[],
  tokenAlts?: string[][]
): boolean {
  if (!q) return true;
  if (!h2) return matchesHay(h1, q, tokens, tokenAlts);
  if (!h1) return matchesHay(h2, q, tokens, tokenAlts);
  const plan = getTokensScanPlan(tokens);
  if (tokenAlts && tokenAlts.length > 0) {
    for (let i = 0; i < tokenAlts.length; i++) {
      const alts = tokenAlts[i];
      let matched = false;
      for (let j = 0; j < alts.length; j++) {
        const a = alts[j];
        const in1 = h1.includes(a) && (!plan.hasDigitBoundary || !DIGIT_BOUNDARY_TOKEN_RE.test(a) || getDigitBoundaryRegex(a).test(h1));
        if (in1) {
          matched = true;
          break;
        }
        const in2 = h2.includes(a) && (!plan.hasDigitBoundary || !DIGIT_BOUNDARY_TOKEN_RE.test(a) || getDigitBoundaryRegex(a).test(h2));
        if (in2) {
          matched = true;
          break;
        }
      }
      if (!matched) return false;
    }
    return true;
  }
  const ordered = plan.orderedTokens;
  if (ordered.length === 0) return h1.includes(q) || h2.includes(q);
  const regexes = plan.orderedRegexes;
  if (!regexes) {
    for (let i = 0; i < ordered.length; i++) {
      const tk = ordered[i];
      if (!h1.includes(tk) && !h2.includes(tk)) return false;
    }
    return true;
  }
  for (let i = 0; i < ordered.length; i++) {
    const tk = ordered[i];
    const re = regexes[i];
    const ok1 = h1.includes(tk) && (!re || re.test(h1));
    if (ok1) continue;
    const ok2 = h2.includes(tk) && (!re || re.test(h2));
    if (!ok2) return false;
  }
  return true;
}

function matchesDocCore(
  doc: IndexedLiteralDoc,
  q: string,
  tokens: string[],
  tokenAlts?: string[][]
): boolean {
  return matchesPairHay(doc.litMeta, doc.litVerseBlob, q, tokens, tokenAlts);
}

function matchesDocFull(
  doc: IndexedLiteralDoc,
  q: string,
  tokens: string[],
  tokenAlts?: string[][]
): boolean {
  if (!doc.litNotes) return matchesDocCore(doc, q, tokens, tokenAlts);
  if (matchesDocCore(doc, q, tokens, tokenAlts)) return true;
  const plan = getTokensScanPlan(tokens);
  if (tokenAlts && tokenAlts.length > 0) {
    for (let i = 0; i < tokenAlts.length; i++) {
      const alts = tokenAlts[i];
      let matched = false;
      for (let j = 0; j < alts.length; j++) {
        const a = alts[j];
        if (
          tokenMatchesHay(doc.litMeta, a) ||
          (doc.litVerseBlob && tokenMatchesHay(doc.litVerseBlob, a)) ||
          tokenMatchesHay(doc.litNotes, a)
        ) {
          matched = true;
          break;
        }
      }
      if (!matched) return false;
    }
    return true;
  }
  const ordered = plan.orderedTokens;
  if (ordered.length === 0) {
    return doc.litMeta.includes(q) || doc.litVerseBlob.includes(q) || doc.litNotes.includes(q);
  }
  const regexes = plan.orderedRegexes;
  for (let i = 0; i < ordered.length; i++) {
    const tk = ordered[i];
    const re = regexes?.[i];
    if (doc.litMeta.includes(tk) && (!re || re.test(doc.litMeta))) continue;
    if (doc.litVerseBlob && doc.litVerseBlob.includes(tk) && (!re || re.test(doc.litVerseBlob))) continue;
    if (doc.litNotes.includes(tk) && (!re || re.test(doc.litNotes))) continue;
    return false;
  }
  return true;
}

function docCoreIncludes(doc: IndexedLiteralDoc, needle: string): boolean {
  return doc.litMeta.includes(needle) || (doc.litVerseBlob.length > 0 && doc.litVerseBlob.includes(needle));
}

function matchesDocPhon(
  entry: DharaniEntry,
  doc: IndexedLiteralDoc,
  q: string,
  tokens: string[]
): boolean {
  const p = ensurePhonDoc(entry, doc);
  return matchesPairHay(p.phonMeta, p.phonVerseBlob, q, tokens);
}

/**
 * Fast ASCII case-insensitive comparator (~40x faster than `String.prototype.localeCompare` on 15k hits).
 */
function compareCodeIds(a: string, b: string): number {
  if (a === b) return 0;
  const al = a.toLowerCase();
  const bl = b.toLowerCase();
  if (al < bl) return -1;
  if (al > bl) return 1;
  return a < b ? -1 : 1;
}

function taishoLitTitle(ts: TaishoSearchItem): string {
  if (ts.litTitle === undefined) {
    ts.litTitle = normalizeIndexedLiteralText(`${ts.titleZh} ${ts.titleTrad || ''}`);
  }
  return ts.litTitle;
}

function taishoLitHay(ts: TaishoSearchItem): string {
  if (!ts.litHay) {
    const shortAlias = ts.id.replace(/^(T)\d{2}n0*/i, '$1').toLowerCase();
    ts.litHay = normalizeIndexedLiteralText(
      `${ts.id} ${shortAlias} ${ts.titleZh} ${ts.titleTrad} ${ts.translator} ${(ts.blockTitles || []).join(' ')} ${ts.sampleDharanis.join(' ')}`
    );
  }
  return ts.litHay;
}

function taishoPhonHay(ts: TaishoSearchItem): string {
  if (!ts.normHay) {
    ts.normHay = foldCjkPhonetic(taishoLitHay(ts));
  }
  return ts.normHay;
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
    const phonHit = matchesDocPhon(entry, doc, plan.q, plan.tokens);
    if (!phonHit) return null;
    return {
      directLiteral: false,
      noteOnly: false,
      clusterTier: null,
      relaxedStemHit: null,
      phoneticMatch: true,
    };
  }

  const directCore = matchesDocCore(doc, plan.q, plan.tokens, plan.tokenAlts);
  const directFull =
    directCore || (doc.litNotes ? matchesDocFull(doc, plan.q, plan.tokens, plan.tokenAlts) : false);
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
      const litHit = alts
        ? alts.some(
            (a) =>
              tokenMatchesHay(doc.litMeta, a) ||
              (doc.litVerseBlob.length > 0 && tokenMatchesHay(doc.litVerseBlob, a))
          )
        : tokenMatchesHay(doc.litMeta, tk) ||
          (doc.litVerseBlob.length > 0 && tokenMatchesHay(doc.litVerseBlob, tk));
      const tClusters = plan.tokenClusters[ti];
      let tier: 'exact-id' | 'title' | 'deity' | null = null;
      if (tClusters && tClusters.length > 0) {
        tier = bestEntryClusterTier(tClusters, doc);
        if (tier && (!bestTokenTier || TIER_RANK[tier] > TIER_RANK[bestTokenTier])) {
          bestTokenTier = tier;
        }
      }
      const noteHit = doc.litNotes
        ? alts
          ? alts.some((a) => tokenMatchesHay(doc.litNotes, a))
          : tokenMatchesHay(doc.litNotes, tk)
        : false;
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
    else if (docCoreIncludes(doc, plan.relaxedLitStem)) relaxedStemHit = 'core';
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
  ts: TaishoSearchItem,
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
    const litTitle = taishoLitTitle(ts);
    for (let i = 0; i < plan.clusters.length; i++) {
      if (matchesClusterAgainstCanonItem(plan.clusters[i], { normId, litTitle })) return true;
    }
  }
  if (plan.relaxedLitStem && litH.includes(plan.relaxedLitStem)) return true;
  return false;
}

const GENERIC_TAISHO_MANTRA_NAMES = new Set<string>([
  '真言', '陀罗尼', '陀羅尼', '神咒', '神呪', '大明', '咒', '呪', '大咒', '大呪',
  '密言', '心咒', '心呪', '真语', '真实言', '明', '心', '此真言', '是真言',
  '此咒', '此呪', '大陀罗尼', '大陀羅尼', '密语', '密語', '真言呪', '真言咒',
  '大神咒', '大神呪', '陀罗尼咒', '陀罗尼呪', '陀羅尼呪', '陀羅尼咒',
  '说真言', '即说真言', '复说真言', '而说真言', '当诵此真言', '诵此真言',
]);

const GENERIC_TAISHO_QUERY_RE = /^(?:真言|陀罗尼|咒|呪|神咒|大明|密言|心咒|明妃)$/;

/**
 * Extracts a concise, authentic mantra name from a CBETA Taishō Mikkyō `blockTitle` intro
 * sentence (e.g. `...说有情决定成佛真言曰：` -> `有情决定成佛真言`), or falls back to
 * `第 N 段真言` when the sutra uses a generic intro like `即说呪曰：`.
 */
export function extractCleanTaishoMantraName(
  rawBlockTitle: string,
  ordinal1Based: number
): { name: string; isNamed: boolean } {
  const fallback = { name: `第 ${ordinal1Based} 段真言`, isNamed: false };
  const compact = (rawBlockTitle || '').replace(/\s+/g, '').trim();
  if (!compact) return fallback;

  const s = compact.replace(/(?:曰|言|云|者)?[：:「『"'“”]*$/, '');
  if (!s) return fallback;

  // 1. Quoted mantra title at end (e.g. 即说如是「广大圆满无碍大悲心大陀罗尼神妙章句陀罗尼」)
  const quoted = s.match(
    /[「『《]([^」』》]{2,32}(?:真言|陀罗尼|陀羅尼|神咒|神呪|大明|明妃|心咒|心呪|根本咒|根本呪|密言|密语|密語|咒|呪|明))[」』》]$/
  );
  if (quoted?.[1] && !GENERIC_TAISHO_MANTRA_NAMES.has(quoted[1])) {
    return { name: quoted[1], isNamed: true };
  }

  // 2. Verb + mantra title at end (e.g. 说有情决定成佛真言 / 说此大力大护明妃 / 即说驮都根本陀罗尼)
  const afterVerb = s.match(
    /(?:即说此|即说|复说|重说|演说|乃说|宣说|便说|遂说|亦说|复诵|即诵|当诵|说此|说|诵此|诵|名曰|名为|名|所谓)[「『《]?(?:此|彼|是)?([^，。！？；：、」「『』《》]{2,26}(?:陀罗尼|陀羅尼|真言|神咒|神呪|大明|明妃|密言|密语|密語|心咒|心呪|咒王|呪王|大咒|大呪|咒|呪|明))$/
  );
  if (afterVerb?.[1]) {
    const cand = afterVerb[1].replace(/^(?:此|彼|是|其|之|复|又|次|亦|即|乃|当|应|善|为)/, '');
    if (Array.from(cand).length >= 3 && !GENERIC_TAISHO_MANTRA_NAMES.has(cand)) {
      return { name: cand, isNamed: true };
    }
  }

  // 3. Direct clause-final mantra name (e.g. 」涂香真言曰： / 」得大势真言曰：)
  const clauseFinal = s.match(
    /(?:^|[，。！？；：、」「『』《》])([^，。！？；：、」「『』《》]{2,24}(?:真言|陀罗尼|陀羅尼|神咒|神呪|大明|明妃|心咒|心呪|密言|咒王|呪王|呪|咒))$/
  );
  if (clauseFinal?.[1]) {
    const cand = clauseFinal[1].replace(
      /^(?:次|又|复|亦|即|乃|便|遂|则|而|当|应|并|以|用|为|说|诵|持|念|此|彼|是|其|之|此名|亦名|名为|名曰|名|所谓)+/,
      ''
    );
    if (Array.from(cand).length >= 3 && !GENERIC_TAISHO_MANTRA_NAMES.has(cand)) {
      return { name: cand, isNamed: true };
    }
  }

  // 4. Named mantra/dharani near end of intro (e.g. 亦有大陀罗尼名金轮王一字驮都明。」即说呪曰：)
  const tail = s.length > 48 ? s.slice(-48) : s;
  const named = tail.match(
    /(?:亦名|名为|名曰|名)([^，。！？；：、」「『』《》]{2,24}(?:陀罗尼|陀羅尼|真言|神咒|神呪|大明|明妃|明|咒|呪))/
  );
  if (named?.[1] && !GENERIC_TAISHO_MANTRA_NAMES.has(named[1])) {
    return { name: named[1], isNamed: true };
  }

  return fallback;
}

interface MatchedTaishoBlock {
  blockIdx: number;
  ordinal: number;
  mantraName: string;
  isNamed: boolean;
  rawBlockTitle: string;
  sampleDharani: string;
  score: number;
  displaySnippet: string;
  snippetTexts: string[];
}

function cleanTaishoSampleForJump(raw: string): string {
  return (raw || '')
    .replace(/^[「『"'\s]+|[」』"'\s]+$/g, '')
    .replace(/\[[一二三四五六七八九十百千万〇\d]+\]/g, '')
    .replace(/\s+/g, '')
    .trim();
}

function buildTaishoCanonItem(
  ts: TaishoSearchItem,
  canonByIdMap?: ReadonlyMap<string, CanonCatalogItem>
): CanonCatalogItem {
  const existing = canonByIdMap?.get(ts.id);
  if (existing) return existing;
  for (let i = 0; i < loadedCanonCatalogRaw.length; i++) {
    if (loadedCanonCatalogRaw[i].id === ts.id) return loadedCanonCatalogRaw[i];
  }
  const col = (ts.id.match(/^[A-Z]+/) || ['T'])[0];
  return {
    id: ts.id,
    collection: col,
    vol: ts.vol,
    title: ts.titleTrad || ts.titleZh,
    byline: ts.translator || 'CBETA 大正藏密教部',
    chars: Math.max(0, Math.round((ts.sizeBytes || 0) / 5)),
    dharani: Math.max(1, ts.dharaniBlockCount || ts.blockTitles?.length || 1),
  };
}

function findMatchedTaishoMantraBlocks(
  ts: TaishoSearchItem,
  plan: ResolvedQueryPlan
): MatchedTaishoBlock[] {
  const titles = ts.blockTitles || [];
  const samples = ts.sampleDharanis || [];
  const count = Math.max(titles.length, samples.length);
  if (count === 0) return [];

  const isGenericQuery =
    plan.mode === 'literal' &&
    plan.tokens.length <= 1 &&
    (Array.from(plan.q).length <= 2 || GENERIC_TAISHO_QUERY_RE.test(plan.q));

  const out: MatchedTaishoBlock[] = [];
  for (let i = 0; i < count; i++) {
    const rawBlockTitle = (titles[i] || '').trim();
    const rawSample = (samples[i] || '').trim();
    if (!rawBlockTitle && !rawSample) continue;

    const litTitlePart = rawBlockTitle ? normalizeIndexedLiteralText(rawBlockTitle) : '';
    const litSamplePart = rawSample ? normalizeIndexedLiteralText(rawSample) : '';
    const litCombined = litTitlePart && litSamplePart
      ? `${litTitlePart} ${litSamplePart}`
      : litTitlePart || litSamplePart;

    let matchKind: 'direct' | 'stem' | 'phonetic' | null = null;
    let titleHit = false;
    let sampleHit = false;

    if (plan.mode === 'phonetic') {
      const phonCombined = foldCjkPhonetic(litCombined);
      if (matchesHay(phonCombined, plan.q, plan.tokens)) {
        matchKind = 'phonetic';
        if (litTitlePart && matchesHay(foldCjkPhonetic(litTitlePart), plan.q, plan.tokens)) {
          titleHit = true;
        }
        if (litSamplePart && matchesHay(foldCjkPhonetic(litSamplePart), plan.q, plan.tokens)) {
          sampleHit = true;
        }
      }
    } else {
      if (matchesHay(litCombined, plan.q, plan.tokens, plan.tokenAlts)) {
        matchKind = 'direct';
        if (litTitlePart && matchesHay(litTitlePart, plan.q, plan.tokens, plan.tokenAlts)) {
          titleHit = true;
        }
        if (litSamplePart && matchesHay(litSamplePart, plan.q, plan.tokens, plan.tokenAlts)) {
          sampleHit = true;
        }
      } else if (plan.relaxedLitStem && litCombined.includes(plan.relaxedLitStem)) {
        matchKind = 'stem';
        if (litTitlePart.includes(plan.relaxedLitStem)) titleHit = true;
        if (litSamplePart.includes(plan.relaxedLitStem)) sampleHit = true;
      }
    }

    if (!matchKind) continue;

    const ordinal = i + 1;
    const extracted = extractCleanTaishoMantraName(rawBlockTitle, ordinal);
    const normExtracted = extracted.isNamed ? normalizeIndexedLiteralText(extracted.name) : '';

    let score = 50;
    if (isGenericQuery) {
      score = 54;
    } else if (matchKind === 'direct') {
      if (normExtracted && normExtracted === plan.q) {
        score = 158;
      } else if (normExtracted && matchesHay(normExtracted, plan.q, plan.tokens, plan.tokenAlts)) {
        score = 132;
      } else if (titleHit) {
        score = 114;
      } else if (sampleHit) {
        score = 108;
      } else {
        score = 98;
      }
    } else if (matchKind === 'stem') {
      if (normExtracted && plan.relaxedLitStem && normExtracted.includes(plan.relaxedLitStem)) {
        score = 122;
      } else if (titleHit) {
        score = 102;
      } else {
        score = 92;
      }
    } else {
      score = titleHit ? 56 : 48;
    }

    const cleanedSample = cleanTaishoSampleForJump(rawSample);
    const snippetTexts: string[] = [];
    if (cleanedSample.length >= 4) snippetTexts.push(cleanedSample);
    if (extracted.isNamed) snippetTexts.push(extracted.name);
    if (rawBlockTitle.length >= 4) snippetTexts.push(rawBlockTitle);

    const displayTitlePart = rawBlockTitle.length > 84 ? `…${rawBlockTitle.slice(-82)}` : rawBlockTitle;
    const displaySamplePart = rawSample ? sliceCp(rawSample.replace(/\s+/g, ''), 56) : '';
    const displaySnippet =
      displayTitlePart && displaySamplePart
        ? `${displayTitlePart} ${displaySamplePart}`
        : displayTitlePart || displaySamplePart;

    out.push({
      blockIdx: i,
      ordinal,
      mantraName: extracted.name,
      isNamed: extracted.isNamed,
      rawBlockTitle,
      sampleDharani: rawSample,
      score,
      displaySnippet,
      snippetTexts,
    });
  }

  out.sort((a, b) => b.score - a.score || a.blockIdx - b.blockIdx);
  return out;
}

interface TaishoPendingHitSinkItem {
  dbId: DatabaseGroupId;
  score: number;
  codeId: string;
  materialize: () => UnifiedDatabaseSearchHit;
}

/**
 * Collects matched Taishō Mikkyō embedded-mantra hits from `loadedTaishoIndex` (614 sutras,
 * 14,480 `blockTitles` + `sampleDharanis`) so searching any mantra name or incipit hidden inside
 * a sutra (e.g. `有情决定成佛真言` in `T19n0961`) surfaces directly in unified search results and
 * deep-jumps to that exact mantra's position inside the complete sutra.
 */
function collectTaishoIndexPendingHits(params: {
  plan: ResolvedQueryPlan;
  rawLower: string;
  canonByIdMap?: ReadonlyMap<string, CanonCatalogItem>;
  matchedCanonIdsLower: ReadonlySet<string>;
  cbetaLabelZh: string;
  pushPending: (item: TaishoPendingHitSinkItem) => void;
}): number {
  const { plan, rawLower, canonByIdMap, matchedCanonIdsLower, cbetaLabelZh, pushPending } = params;
  if (loadedTaishoIndex.length === 0 || !plan.q) return 0;

  let tsCand: PostingList | null = null;
  if (plan.mode === 'phonetic') {
    const tsPhonIdx = getTaishoPhonGramIndex();
    tsCand = tsPhonIdx ? tsPhonIdx.queryTokens(plan.q, plan.tokens) : null;
  } else if (plan.clusters.length === 0) {
    const tsLitIdx = getTaishoLitGramIndex();
    if (tsLitIdx) {
      const c1 = tsLitIdx.queryTokens(plan.q, plan.tokens, plan.tokenAlts);
      const c2 = plan.relaxedLitStem ? tsLitIdx.querySubstring(plan.relaxedLitStem) : [];
      if (c1 !== null && c2 !== null) {
        tsCand = c1.length === 0 ? c2 : c2.length === 0 ? c1 : unionSortedLists([c1, c2]);
      }
    }
  }

  const matchedSutras: TaishoSearchItem[] = [];
  const inspect = (ti: number) => {
    const ts = loadedTaishoIndex[ti];
    if (!ts) return;
    if (matchedCanonIdsLower.has(ts.id.toLowerCase())) return;
    if (!matchTaishoAgainstPlan(ts, plan)) return;
    matchedSutras.push(ts);
  };

  if (tsCand !== null) {
    for (let i = 0; i < tsCand.length; i++) inspect(tsCand[i]);
  } else {
    for (let i = 0; i < loadedTaishoIndex.length; i++) inspect(i);
  }

  if (matchedSutras.length === 0) return 0;

  const isGenericQuery =
    plan.mode === 'literal' &&
    plan.tokens.length <= 1 &&
    (Array.from(plan.q).length <= 2 || GENERIC_TAISHO_QUERY_RE.test(plan.q));
  const maxBlocksPerSutra = isGenericQuery || matchedSutras.length > 12 ? 1 : 3;

  let added = 0;
  for (let si = 0; si < matchedSutras.length; si++) {
    const ts = matchedSutras[si];
    const canonItem = buildTaishoCanonItem(ts, canonByIdMap);
    const totalMantras = Math.max(
      ts.dharaniBlockCount || 0,
      ts.blockTitles?.length || 0,
      canonItem.dharani || 0
    );
    const blocks = findMatchedTaishoMantraBlocks(ts, plan);

    if (blocks.length > 0) {
      const topBlocks = blocks.slice(0, maxBlocksPerSutra);
      for (let bi = 0; bi < topBlocks.length; bi++) {
        const blk = topBlocks[bi];
        const titleText = blk.isNamed
          ? `${blk.mantraName}（《${canonItem.title}》）`
          : `《${canonItem.title}》· ${blk.mantraName}`;
        const ordLabel = totalMantras > 1 ? `第 ${blk.ordinal}/${totalMantras} 咒` : `第 ${blk.ordinal} 咒`;
        const bylineText = `${canonItem.byline || ts.translator || 'CBETA 大正藏'} · ${ordLabel} · 点击直达全经咒语位置`;
        const embeddedMantra: EmbeddedCanonMantraMeta = {
          mantraOrdinal: blk.ordinal,
          mantraLabelZh: blk.mantraName,
          snippetTexts: blk.snippetTexts,
          ...(totalMantras > 0 ? { totalMantras } : {}),
        };
        const finalScore = blk.score;
        const snippet = blk.displaySnippet || `CBETA 原典经内真言（${ts.id} · ${ordLabel}）`;
        pushPending({
          dbId: 'cbeta_canon',
          score: finalScore,
          codeId: ts.id,
          materialize: () => ({
            key: `canon-mantra-${ts.id}-m${blk.ordinal}`,
            dbId: 'cbeta_canon',
            dbLabelZh: cbetaLabelZh,
            codeId: ts.id,
            titleText,
            bylineText,
            snippets: [snippet],
            hitCount: blocks.length,
            score: finalScore,
            kind: 'canon-scripture',
            canonItem,
            embeddedMantra,
            hasCompleteSanskrit: false,
          }),
        });
        added++;
      }
      continue;
    }

    // Fallback when `canonCatalog` hasn't loaded yet and the Taishō work matched by ID/title/translator
    const normId = ts.id.toLowerCase();
    const litTitle = taishoLitTitle(ts);
    let score = 48;
    if (normId === rawLower) score = 240;
    else if (litTitle === plan.q) score = 185;
    else if (litTitle.includes(plan.q)) score = 110;
    else if (plan.relaxedLitStem && litTitle.includes(plan.relaxedLitStem)) score = 96;

    const firstSample = ts.sampleDharanis?.[0]
      ? `原典咒句：${sliceCp(ts.sampleDharanis[0].replace(/\s+/g, ''), 72)}`
      : `CBETA 大正藏密教原典（${ts.id} · ${ts.translator || '古译'}）`;
    pushPending({
      dbId: 'cbeta_canon',
      score,
      codeId: ts.id,
      materialize: () => ({
        key: `canon-${ts.id}`,
        dbId: 'cbeta_canon',
        dbLabelZh: cbetaLabelZh,
        codeId: ts.id,
        titleText: `《${canonItem.title}》`,
        bylineText: `${canonItem.byline || ts.translator || 'CBETA 大正藏'} · 全文 ${(canonItem.chars || 0).toLocaleString()} 字`,
        snippets: [firstSample],
        hitCount: 1,
        score,
        kind: 'canon-scripture',
        canonItem,
        hasCompleteSanskrit: false,
      }),
    });
    added++;
  }

  return added;
}

export interface TaishoCanonMatchResult {
  id: string;
  taisho: TaishoMikkyoFileEntry;
  canonItem: CanonCatalogItem;
  embeddedMantra?: EmbeddedCanonMantraMeta;
  snippet: string;
  score: number;
  isLiteral: boolean;
}

/**
 * Searches `loadedTaishoIndex` (614 Taishō Mikkyō sutras + 14,480 embedded mantra `blockTitles`)
 * for CBETA catalog filtering (`filterCatalog`), full-text body search (`searchCanonFullText`),
 * and AI RAG retrieval so every search surface in the app resolves embedded mantras uniformly.
 */
export function searchTaishoIndexCanonMatches(
  rawQuery: string,
  canonCatalog?: readonly CanonCatalogItem[],
  limit = 60
): TaishoCanonMatchResult[] {
  const trimmed = rawQuery.trim();
  if (!trimmed || loadedTaishoIndex.length === 0) return [];

  const parsedLit = parseUserQueryLiteral(trimmed);
  if (!parsedLit.q) return [];

  const stripped = parsedLit.tokens.length === 1 ? stripBuddhistGenreSuffix(parsedLit.q) : null;
  const litPlan: ResolvedQueryPlan = {
    mode: 'literal',
    q: parsedLit.q,
    tokens: parsedLit.tokens,
    tokenAlts: parsedLit.tokenAlts,
    clusters: [],
    tokenClusters: [],
    hasTokenClusters: false,
    relaxedLitStem: stripped ? stripped.stem : null,
    relaxedSuffixKind: stripped ? stripped.suffixKind : null,
    expandedTerms: stripped ? [stripped.stem] : [],
    highlightTerms: stripped ? [stripped.stem] : [],
  };

  let canonByIdMap: Map<string, CanonCatalogItem> | undefined;
  if (canonCatalog && canonCatalog.length > 0) {
    canonByIdMap = new Map<string, CanonCatalogItem>();
    for (let i = 0; i < canonCatalog.length; i++) {
      canonByIdMap.set(canonCatalog[i].id, canonCatalog[i]);
    }
  }

  const out: TaishoCanonMatchResult[] = [];
  const runPlan = (plan: ResolvedQueryPlan, isLiteral: boolean) => {
    for (let i = 0; i < loadedTaishoIndex.length; i++) {
      const ts = loadedTaishoIndex[i];
      if (!matchTaishoAgainstPlan(ts, plan)) continue;
      const canonItem = buildTaishoCanonItem(ts, canonByIdMap);
      const blocks = findMatchedTaishoMantraBlocks(ts, plan);
      const bestBlock = blocks[0];
      const totalMantras = Math.max(
        ts.dharaniBlockCount || 0,
        ts.blockTitles?.length || 0,
        canonItem.dharani || 0
      );
      const embeddedMantra: EmbeddedCanonMantraMeta | undefined = bestBlock
        ? {
            mantraOrdinal: bestBlock.ordinal,
            mantraLabelZh: bestBlock.mantraName,
            snippetTexts: bestBlock.snippetTexts,
            ...(totalMantras > 0 ? { totalMantras } : {}),
          }
        : undefined;
      const snippet = bestBlock
        ? bestBlock.displaySnippet
        : ts.sampleDharanis?.[0]
          ? sliceCp(ts.sampleDharanis[0].replace(/\s+/g, ''), 90)
          : `${ts.titleZh}（${ts.translator || 'CBETA 大正藏'}）`;
      out.push({
        id: ts.id,
        taisho: ts,
        canonItem,
        embeddedMantra,
        snippet,
        score: bestBlock ? bestBlock.score : isLiteral ? 80 : 42,
        isLiteral,
      });
    }
  };

  runPlan(litPlan, true);
  if (out.length === 0 && HAS_CJK_RE.test(trimmed)) {
    const parsedPhon = parseUserQueryPhonetic(trimmed);
    if (parsedPhon.q) {
      runPlan(
        {
          mode: 'phonetic',
          q: parsedPhon.q,
          tokens: parsedPhon.tokens,
          clusters: [],
          tokenClusters: [],
          hasTokenClusters: false,
          relaxedLitStem: null,
          relaxedSuffixKind: null,
          expandedTerms: [],
          highlightTerms: [],
        },
        false
      );
    }
  }

  out.sort((a, b) => b.score - a.score || compareCodeIds(a.id, b.id));
  return out.slice(0, limit);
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

/**
 * Lossless candidate docId generator for `CorpusSearchIndex` across `litCore` + `litNotes`.
 * Returns `null` only if the query cannot be narrowed without risking false negatives.
 */
function queryCorpusDirectFullCandidates(
  idx: CorpusSearchIndex,
  q: string,
  tokens: string[],
  tokenAlts?: string[][]
): PostingList | null {
  if (!idx.useInverted || !idx.litCoreIndex || !idx.litNotesIndex) return null;

  const coreIdx = idx.litCoreIndex;
  const notesIdx = idx.litNotesIndex;

  if (tokenAlts && tokenAlts.length > 0) {
    const perToken: PostingList[] = [];
    for (let ti = 0; ti < tokenAlts.length; ti++) {
      const alts = tokenAlts[ti];
      const altLists: PostingList[] = [];
      let unconstrained = false;
      for (let ai = 0; ai < alts.length; ai++) {
        const c1 = coreIdx.querySubstring(alts[ai]);
        const c2 = notesIdx.querySubstring(alts[ai]);
        if (c1 === null || c2 === null) {
          unconstrained = true;
          break;
        }
        if (c1.length > 0) altLists.push(c1);
        if (c2.length > 0) altLists.push(c2);
      }
      if (unconstrained) continue;
      if (altLists.length === 0) return [];
      perToken.push(altLists.length === 1 ? altLists[0] : unionSortedLists(altLists));
    }
    if (perToken.length === 0) return null;
    perToken.sort((a, b) => a.length - b.length);
    let acc = perToken[0];
    for (let i = 1; i < perToken.length; i++) {
      acc = intersectSortedLists(acc, perToken[i]);
      if (acc.length === 0) return [];
    }
    return acc;
  }

  const src = tokens.length > 1 ? tokens : [q];
  const perToken: PostingList[] = [];
  for (let ti = 0; ti < src.length; ti++) {
    const c1 = coreIdx.querySubstring(src[ti]);
    const c2 = notesIdx.querySubstring(src[ti]);
    if (c1 === null || c2 === null) continue;
    if (c1.length === 0 && c2.length === 0) return [];
    if (c1.length === 0) perToken.push(c2);
    else if (c2.length === 0) perToken.push(c1);
    else perToken.push(unionSortedLists([c1, c2]));
  }
  if (perToken.length === 0) return null;
  if (perToken.length === 1) return perToken[0];
  perToken.sort((a, b) => a.length - b.length);
  let acc = perToken[0];
  for (let i = 1; i < perToken.length; i++) {
    acc = intersectSortedLists(acc, perToken[i]);
    if (acc.length === 0) return [];
  }
  return acc;
}

/**
 * Lossless candidate docId generator for ANY `ResolvedQueryPlan` on `CorpusSearchIndex`.
 */
function getCandidateDocIdsForPlan(
  idx: CorpusSearchIndex,
  plan: ResolvedQueryPlan
): PostingList | null {
  if (!plan.q || !idx.useInverted || !idx.litCoreIndex) return null;

  if (plan.mode === 'phonetic') {
    const phonIdx = ensureCorpusPhonIndex(idx);
    return phonIdx ? phonIdx.queryTokens(plan.q, plan.tokens) : null;
  }

  const isPureSingleLiteral =
    plan.tokens.length === 1 &&
    !plan.tokenAlts &&
    plan.clusters.length === 0 &&
    !plan.hasTokenClusters &&
    !plan.relaxedLitStem;

  const branchLists: PostingList[] = [];

  const directCand = queryCorpusDirectFullCandidates(idx, plan.q, plan.tokens, plan.tokenAlts);
  if (directCand === null) {
    if (isPureSingleLiteral && plan.q.length >= 2) {
      for (let len = plan.q.length - 1; len >= 1; len--) {
        const pref = idx.prefixLitCache.get(plan.q.slice(0, len));
        if (pref) return pref;
      }
    }
    return null;
  }
  if (directCand.length > 0) branchLists.push(directCand);

  if (plan.clusters.length > 0) {
    for (let i = 0; i < plan.clusters.length; i++) {
      const clDocs = getClusterMatchedDocIds(idx, plan.clusters[i]);
      if (clDocs.length > 0) branchLists.push(clDocs);
    }
  } else if (plan.hasTokenClusters && plan.tokens.length > 1) {
    const perToken: PostingList[] = [];
    for (let ti = 0; ti < plan.tokens.length; ti++) {
      const tk = plan.tokens[ti];
      const alts = plan.tokenAlts?.[ti];
      const litCand = queryCorpusDirectFullCandidates(idx, tk, [tk], alts ? [alts] : undefined);
      if (litCand === null) continue;
      const lists: PostingList[] = [];
      if (litCand.length > 0) lists.push(litCand);
      const tClusters = plan.tokenClusters[ti];
      if (tClusters) {
        for (let ci = 0; ci < tClusters.length; ci++) {
          const clDocs = getClusterMatchedDocIds(idx, tClusters[ci]);
          if (clDocs.length > 0) lists.push(clDocs);
        }
      }
      if (lists.length === 0) {
        perToken.push([]);
        break;
      }
      perToken.push(lists.length === 1 ? lists[0] : unionSortedLists(lists));
    }
    if (perToken.length === 0) return null;
    perToken.sort((a, b) => a.length - b.length);
    let acc = perToken[0];
    for (let i = 1; i < perToken.length && acc.length > 0; i++) {
      acc = intersectSortedLists(acc, perToken[i]);
    }
    if (acc.length > 0) branchLists.push(acc);
  }

  if (plan.relaxedLitStem) {
    const stemCand = idx.litCoreIndex.querySubstring(plan.relaxedLitStem);
    if (stemCand === null) return null;
    if (stemCand.length > 0) branchLists.push(stemCand);
  }

  if (idx.extraDirtyDocIds.length > 0) {
    branchLists.push(idx.extraDirtyDocIds);
  }

  if (branchLists.length === 0) return [];
  if (branchLists.length === 1) return branchLists[0];
  return unionSortedLists(branchLists);
}

/**
 * Lossless candidate index generator for `CanonSearchIndex`.
 */
function getCandidateCanonIdxsForPlan(
  canonIdx: CanonSearchIndex | null,
  plan: ResolvedQueryPlan,
  rawLower: string
): PostingList | null {
  if (!canonIdx || !plan.q || !canonIdx.useInverted || !canonIdx.litIndex || !canonIdx.litTitleIndex) {
    return null;
  }

  if (plan.mode === 'phonetic') {
    const phonIdx = ensureCanonPhonIndex(canonIdx);
    return phonIdx ? phonIdx.queryTokens(plan.q, plan.tokens) : null;
  }

  const branchLists: PostingList[] = [];

  const exactIdHits = canonIdx.canonIdToIdxs.get(rawLower);
  if (exactIdHits && exactIdHits.length > 0) branchLists.push(exactIdHits);

  // If rawLower differs from folded plan.q (e.g. `cc01` / `zw01` where `cc`->`c` or `w`->`v`),
  // also query the raw normId substring directly against litIndex (which contains raw normId!).
  if (rawLower.length <= 32 && rawLower !== plan.q && /^[a-z0-9]+$/.test(rawLower)) {
    const rawIdCand = canonIdx.litIndex.querySubstring(rawLower);
    if (rawIdCand === null) return null;
    if (rawIdCand.length > 0) branchLists.push(rawIdCand);
  }

  const directCand = canonIdx.litIndex.queryTokens(plan.q, plan.tokens, plan.tokenAlts);
  if (directCand === null) return null;
  if (directCand.length > 0) branchLists.push(directCand);

  if (plan.clusters.length > 0) {
    for (let i = 0; i < plan.clusters.length; i++) {
      const clIdxs = getClusterMatchedCanonIdxs(canonIdx, plan.clusters[i]);
      if (clIdxs.length > 0) branchLists.push(clIdxs);
    }
  } else if (plan.hasTokenClusters && plan.tokens.length > 1) {
    const perToken: PostingList[] = [];
    for (let ti = 0; ti < plan.tokens.length; ti++) {
      const tk = plan.tokens[ti];
      const alts = plan.tokenAlts?.[ti];
      const litCand = canonIdx.litIndex.queryTokens(tk, [tk], alts ? [alts] : undefined);
      if (litCand === null) continue;
      const lists: PostingList[] = [];
      if (litCand.length > 0) lists.push(litCand);
      const tClusters = plan.tokenClusters[ti];
      if (tClusters) {
        for (let ci = 0; ci < tClusters.length; ci++) {
          const clIdxs = getClusterMatchedCanonIdxs(canonIdx, tClusters[ci]);
          if (clIdxs.length > 0) lists.push(clIdxs);
        }
      }
      if (lists.length === 0) {
        perToken.push([]);
        break;
      }
      perToken.push(lists.length === 1 ? lists[0] : unionSortedLists(lists));
    }
    if (perToken.length === 0) return null;
    perToken.sort((a, b) => a.length - b.length);
    let acc = perToken[0];
    for (let i = 1; i < perToken.length && acc.length > 0; i++) {
      acc = intersectSortedLists(acc, perToken[i]);
    }
    if (acc.length > 0) branchLists.push(acc);
  }

  if (plan.relaxedLitStem) {
    const stemCand = canonIdx.litTitleIndex.querySubstring(plan.relaxedLitStem);
    if (stemCand === null) return null;
    if (stemCand.length > 0) branchLists.push(stemCand);
  }

  if (branchLists.length === 0) return [];
  if (branchLists.length === 1) return branchLists[0];
  return unionSortedLists(branchLists);
}

function resolveQueryPlan(
  rawEntries: DharaniEntry[],
  rawQuery: string,
  canonIdxOverride?: CanonSearchIndex | null,
  corpusIdxOverride?: CorpusSearchIndex
): ResolvedQueryPlan {
  const entries = Array.isArray(rawEntries) ? rawEntries : [];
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

  const corpusIdx = corpusIdxOverride ?? getOrBuildCorpusSearchIndex(entries);
  const canonIdx =
    canonIdxOverride !== undefined
      ? canonIdxOverride
      : loadedCanonCatalogRaw.length > 0
        ? getOrBuildCanonSearchIndex(loadedCanonCatalogRaw)
        : null;
  const canonList = canonIdx ? canonIdx.items : getLoadedCanonCatalogIndex();

  // 2. Probe substantive literal hits via InvertedGramIndex
  let substantiveTitleHits = 0;
  let anySubstantiveHit = false;
  let anyNoteOnlyHit = false;

  const titleCand =
    corpusIdx.useInverted && corpusIdx.litTitleIndex
      ? corpusIdx.litTitleIndex.queryTokens(litQ, litTokens, litTokenAlts)
      : null;

  if (titleCand !== null) {
    for (let i = 0; i < titleCand.length; i++) {
      const doc = corpusIdx.docs[titleCand[i]];
      if (
        matchesHay(doc.litTitle, litQ, litTokens, litTokenAlts) ||
        matchesHay(doc.litDbAndNo, litQ, litTokens, litTokenAlts)
      ) {
        anySubstantiveHit = true;
        substantiveTitleHits++;
        if (substantiveTitleHits >= 3) break;
      }
    }
    if (substantiveTitleHits < 3 && corpusIdx.extraDirtyDocIds.length > 0) {
      for (let i = 0; i < corpusIdx.extraDirtyDocIds.length; i++) {
        const doc = corpusIdx.docs[corpusIdx.extraDirtyDocIds[i]];
        if (
          matchesHay(doc.litTitle, litQ, litTokens, litTokenAlts) ||
          matchesHay(doc.litDbAndNo, litQ, litTokens, litTokenAlts)
        ) {
          anySubstantiveHit = true;
          substantiveTitleHits++;
          if (substantiveTitleHits >= 3) break;
        }
      }
    }
  }

  if (titleCand === null || !anySubstantiveHit) {
    const coreCand =
      corpusIdx.useInverted && corpusIdx.litCoreIndex
        ? corpusIdx.litCoreIndex.queryTokens(litQ, litTokens, litTokenAlts)
        : null;
    if (coreCand !== null) {
      for (let i = 0; i < coreCand.length; i++) {
        const doc = corpusIdx.docs[coreCand[i]];
        if (matchesDocCore(doc, litQ, litTokens, litTokenAlts)) {
          anySubstantiveHit = true;
          if (
            titleCand === null &&
            (matchesHay(doc.litTitle, litQ, litTokens, litTokenAlts) ||
              matchesHay(doc.litDbAndNo, litQ, litTokens, litTokenAlts))
          ) {
            substantiveTitleHits++;
            if (substantiveTitleHits >= 3) break;
          } else if (titleCand !== null) {
            break;
          }
        }
      }
      if (!anySubstantiveHit && corpusIdx.extraDirtyDocIds.length > 0) {
        for (let i = 0; i < corpusIdx.extraDirtyDocIds.length; i++) {
          const doc = corpusIdx.docs[corpusIdx.extraDirtyDocIds[i]];
          if (matchesDocCore(doc, litQ, litTokens, litTokenAlts)) {
            anySubstantiveHit = true;
            break;
          }
        }
      }
    } else {
      for (let i = 0; i < corpusIdx.docs.length; i++) {
        const doc = corpusIdx.docs[i];
        if (matchesDocCore(doc, litQ, litTokens, litTokenAlts)) {
          anySubstantiveHit = true;
          if (
            matchesHay(doc.litTitle, litQ, litTokens, litTokenAlts) ||
            matchesHay(doc.litDbAndNo, litQ, litTokens, litTokenAlts)
          ) {
            substantiveTitleHits++;
            if (substantiveTitleHits >= 3) break;
          }
        } else if (!anyNoteOnlyHit && doc.litNotes && matchesHay(doc.litNotes, litQ, litTokens, litTokenAlts)) {
          anyNoteOnlyHit = true;
        }
      }
    }
  }

  if (substantiveTitleHits < 3 && canonList.length > 0) {
    const canonCand =
      canonIdx && canonIdx.useInverted && canonIdx.litIndex
        ? canonIdx.litIndex.queryTokens(litQ, litTokens, litTokenAlts)
        : null;
    if (canonCand !== null) {
      for (let i = 0; i < canonCand.length; i++) {
        const c = canonList[canonCand[i]];
        if (matchesHay(c.litHay, litQ, litTokens, litTokenAlts)) {
          anySubstantiveHit = true;
          if (matchesHay(c.litTitle, litQ, litTokens, litTokenAlts)) {
            substantiveTitleHits++;
            if (substantiveTitleHits >= 3) break;
          }
        }
      }
    } else {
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
  }

  if (!anySubstantiveHit && loadedTaishoIndex.length > 0) {
    const tsIdx = getTaishoLitGramIndex();
    const tsCand = tsIdx ? tsIdx.queryTokens(litQ, litTokens, litTokenAlts) : null;
    if (tsCand !== null) {
      for (let i = 0; i < tsCand.length; i++) {
        if (matchesHay(taishoLitHay(loadedTaishoIndex[tsCand[i]]), litQ, litTokens, litTokenAlts)) {
          anySubstantiveHit = true;
          break;
        }
      }
    } else {
      for (let i = 0; i < loadedTaishoIndex.length; i++) {
        if (matchesHay(taishoLitHay(loadedTaishoIndex[i]), litQ, litTokens, litTokenAlts)) {
          anySubstantiveHit = true;
          break;
        }
      }
    }
  }

  // 3. Generic Buddhist genre-suffix literal relaxation for long-tail queries (e.g. "深沙大将咒" -> "深沙大将")
  if (litTokens.length === 1 && substantiveTitleHits < 3) {
    const stripped = stripBuddhistGenreSuffix(litQ);
    if (stripped) {
      let stemMatches = false;
      const stemCoreCand =
        corpusIdx.useInverted && corpusIdx.litCoreIndex
          ? corpusIdx.litCoreIndex.querySubstring(stripped.stem)
          : null;
      if (stemCoreCand !== null) {
        for (let i = 0; i < stemCoreCand.length; i++) {
          if (docCoreIncludes(corpusIdx.docs[stemCoreCand[i]], stripped.stem)) {
            stemMatches = true;
            break;
          }
        }
        if (!stemMatches && corpusIdx.extraDirtyDocIds.length > 0) {
          for (let i = 0; i < corpusIdx.extraDirtyDocIds.length; i++) {
            if (docCoreIncludes(corpusIdx.docs[corpusIdx.extraDirtyDocIds[i]], stripped.stem)) {
              stemMatches = true;
              break;
            }
          }
        }
      } else {
        for (let i = 0; i < corpusIdx.docs.length; i++) {
          if (docCoreIncludes(corpusIdx.docs[i], stripped.stem)) {
            stemMatches = true;
            break;
          }
        }
      }
      if (!stemMatches && canonList.length > 0) {
        const stemCanonCand =
          canonIdx && canonIdx.useInverted && canonIdx.litTitleIndex
            ? canonIdx.litTitleIndex.querySubstring(stripped.stem)
            : null;
        if (stemCanonCand !== null) {
          for (let i = 0; i < stemCanonCand.length; i++) {
            if (canonList[stemCanonCand[i]].litTitle.includes(stripped.stem)) {
              stemMatches = true;
              break;
            }
          }
        } else {
          for (let i = 0; i < canonList.length; i++) {
            if (canonList[i].litTitle.includes(stripped.stem)) {
              stemMatches = true;
              break;
            }
          }
        }
      }
      if (!stemMatches && loadedTaishoIndex.length > 0) {
        const tsIdx = getTaishoLitGramIndex();
        const tsCand = tsIdx ? tsIdx.querySubstring(stripped.stem) : null;
        if (tsCand !== null) {
          for (let i = 0; i < tsCand.length; i++) {
            if (taishoLitHay(loadedTaishoIndex[tsCand[i]]).includes(stripped.stem)) {
              stemMatches = true;
              break;
            }
          }
        } else {
          for (let i = 0; i < loadedTaishoIndex.length; i++) {
            if (taishoLitHay(loadedTaishoIndex[i]).includes(stripped.stem)) {
              stemMatches = true;
              break;
            }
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

  // CRITICAL P0 GUARD: Phonetic CJK folding & CJK prefix relaxation are mathematical no-ops
  // when the query has ZERO CJK characters (e.g. ASCII/IAST/Indic typos like "xyznotfound99").
  if (HAS_CJK_RE.test(trimmed)) {
    // 4. Full-length phonetic match FIRST (critical for pasted ancient Chinese dhāraṇī transliterations!)
    const parsedPhon = parseUserQueryPhonetic(trimmed);
    if (parsedPhon.q) {
      const pq = parsedPhon.q;
      const pTokens = parsedPhon.tokens;
      const phonIdx = ensureCorpusPhonIndex(corpusIdx);
      const pCand = phonIdx ? phonIdx.queryTokens(pq, pTokens) : null;
      if (pCand !== null) {
        for (let i = 0; i < pCand.length; i++) {
          const di = pCand[i];
          if (matchesDocPhon(entries[di], corpusIdx.docs[di], pq, pTokens)) {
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
      } else {
        for (let i = 0; i < entries.length; i++) {
          if (matchesDocPhon(entries[i], corpusIdx.docs[i], pq, pTokens)) {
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

      if (canonList.length > 0) {
        const cPhonIdx = canonIdx ? ensureCanonPhonIndex(canonIdx) : null;
        const cCand = cPhonIdx ? cPhonIdx.queryTokens(pq, pTokens) : null;
        if (cCand !== null) {
          for (let i = 0; i < cCand.length; i++) {
            if (matchesHay(getCanonPhon(canonList[cCand[i]]).phonHay, pq, pTokens)) {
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
        } else {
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
        }
      }

      if (loadedTaishoIndex.length > 0) {
        const tsPhonIdx = getTaishoPhonGramIndex();
        const tsCand = tsPhonIdx ? tsPhonIdx.queryTokens(pq, pTokens) : null;
        if (tsCand !== null) {
          for (let i = 0; i < tsCand.length; i++) {
            if (matchesHay(taishoPhonHay(loadedTaishoIndex[tsCand[i]]), pq, pTokens)) {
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
        } else {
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
      }
    }

    // 5. Short CJK query literal prefix relaxation BEFORE noisy phonetic prefix relaxation
    if (litTokens.length === 1 && Array.from(litQ).length <= 8) {
      for (const rq of relaxedCjkQueries(litQ)) {
        let found = false;
        const rCand =
          corpusIdx.useInverted && corpusIdx.litCoreIndex
            ? corpusIdx.litCoreIndex.querySubstring(rq)
            : null;
        if (rCand !== null) {
          for (let i = 0; i < rCand.length; i++) {
            if (docCoreIncludes(corpusIdx.docs[rCand[i]], rq)) {
              found = true;
              break;
            }
          }
          if (!found && corpusIdx.extraDirtyDocIds.length > 0) {
            for (let i = 0; i < corpusIdx.extraDirtyDocIds.length; i++) {
              if (docCoreIncludes(corpusIdx.docs[corpusIdx.extraDirtyDocIds[i]], rq)) {
                found = true;
                break;
              }
            }
          }
        } else {
          for (let i = 0; i < corpusIdx.docs.length; i++) {
            if (docCoreIncludes(corpusIdx.docs[i], rq)) {
              found = true;
              break;
            }
          }
        }
        if (!found && canonList.length > 0) {
          const rcCand =
            canonIdx && canonIdx.useInverted && canonIdx.litTitleIndex
              ? canonIdx.litTitleIndex.querySubstring(rq)
              : null;
          if (rcCand !== null) {
            for (let i = 0; i < rcCand.length; i++) {
              if (canonList[rcCand[i]].litTitle.includes(rq)) {
                found = true;
                break;
              }
            }
          } else {
            for (let i = 0; i < canonList.length; i++) {
              if (canonList[i].litTitle.includes(rq)) {
                found = true;
                break;
              }
            }
          }
        }
        if (!found && loadedTaishoIndex.length > 0) {
          const tsIdx = getTaishoLitGramIndex();
          const tsCand = tsIdx ? tsIdx.querySubstring(rq) : null;
          if (tsCand !== null) {
            for (let i = 0; i < tsCand.length; i++) {
              if (taishoLitHay(loadedTaishoIndex[tsCand[i]]).includes(rq)) {
                found = true;
                break;
              }
            }
          } else {
            for (let i = 0; i < loadedTaishoIndex.length; i++) {
              if (taishoLitHay(loadedTaishoIndex[i]).includes(rq)) {
                found = true;
                break;
              }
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
      const phonIdx = ensureCorpusPhonIndex(corpusIdx);
      const cPhonIdx = canonIdx ? ensureCanonPhonIndex(canonIdx) : null;
      const tsPhonIdx = getTaishoPhonGramIndex();
      for (const rq of relaxedCjkQueries(parsedPhon.q)) {
        const pTokens = tokensOf(rq);
        const pCand = phonIdx ? phonIdx.queryTokens(rq, pTokens) : null;
        if (pCand !== null) {
          for (let i = 0; i < pCand.length; i++) {
            const di = pCand[i];
            if (matchesDocPhon(entries[di], corpusIdx.docs[di], rq, pTokens)) {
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
        } else {
          for (let i = 0; i < entries.length; i++) {
            if (matchesDocPhon(entries[i], corpusIdx.docs[i], rq, pTokens)) {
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
        if (canonList.length > 0) {
          const cCand = cPhonIdx ? cPhonIdx.queryTokens(rq, pTokens) : null;
          if (cCand !== null) {
            for (let i = 0; i < cCand.length; i++) {
              if (matchesHay(getCanonPhon(canonList[cCand[i]]).phonHay, rq, pTokens)) {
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
          } else {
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
          }
        }
        if (loadedTaishoIndex.length > 0) {
          const tsCand = tsPhonIdx ? tsPhonIdx.queryTokens(rq, pTokens) : null;
          if (tsCand !== null) {
            for (let i = 0; i < tsCand.length; i++) {
              if (matchesHay(taishoPhonHay(loadedTaishoIndex[tsCand[i]]), rq, pTokens)) {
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
          } else {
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
      }
    }
  }

  // 7. Preserve note-only hits if nothing else matched
  if (!anyNoteOnlyHit && corpusIdx.useInverted && corpusIdx.litNotesIndex) {
    const notesCand = corpusIdx.litNotesIndex.queryTokens(litQ, litTokens, litTokenAlts);
    if (notesCand !== null) {
      for (let i = 0; i < notesCand.length; i++) {
        if (matchesHay(corpusIdx.docs[notesCand[i]].litNotes, litQ, litTokens, litTokenAlts)) {
          anyNoteOnlyHit = true;
          break;
        }
      }
    }
  }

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
  const trimmed = options.query.trim();
  const corpusIdx = trimmed ? getOrBuildCorpusSearchIndex(entries) : null;
  const plan = trimmed ? resolveQueryPlan(entries, trimmed, undefined, corpusIdx!) : EMPTY_QUERY_PLAN;

  if (trimmed && !plan.q) return [];

  const passesStaticFilters = (entry: DharaniEntry): boolean => {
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
    return true;
  };

  if (!trimmed) {
    return entries.filter(passesStaticFilters);
  }

  const candIds =
    options.scope === 'notes'
      ? corpusIdx!.useInverted && corpusIdx!.litNotesIndex
        ? corpusIdx!.litNotesIndex.queryTokens(plan.q, plan.tokens)
        : null
      : getCandidateDocIdsForPlan(corpusIdx!, plan);

  const out: DharaniEntry[] = [];
  const checkEntry = (idx: number) => {
    const entry = entries[idx];
    if (!passesStaticFilters(entry)) return;
    const doc = corpusIdx!.docs[idx];
    if (options.scope === 'notes') {
      if (matchesHay(doc.litNotes, plan.q, plan.tokens)) out.push(entry);
      return;
    }
    const match = matchEntryAgainstPlan(entry, doc, plan);
    if (!match) return;
    if (options.scope === 'sutra-title') {
      if (plan.mode === 'phonetic') {
        if (matchesHay(ensurePhonDoc(entry, doc).phonTitle, plan.q, plan.tokens)) out.push(entry);
        return;
      }
      if (
        matchesHay(doc.litTitle, plan.q, plan.tokens) ||
        match.clusterTier === 'exact-id' ||
        match.clusterTier === 'title' ||
        match.relaxedStemHit === 'title'
      ) {
        out.push(entry);
      }
      return;
    }
    out.push(entry);
  };

  if (candIds !== null) {
    for (let i = 0; i < candIds.length; i++) checkEntry(candIds[i]);
  } else {
    for (let i = 0; i < entries.length; i++) checkEntry(i);
  }
  return out;
}

/**
 * O(maxCodePoints) surrogate-pair-safe prefix truncation (avoids allocating `Array.from(text)` on long strings!).
 */
function sliceCp(text: string | undefined | null, maxCodePoints: number): string {
  if (!text) return '';
  const len = text.length;
  if (len <= maxCodePoints) return text;
  let cpCount = 0;
  let i = 0;
  while (i < len && cpCount < maxCodePoints) {
    const cu = text.charCodeAt(i);
    i += cu >= 0xd800 && cu <= 0xdbff && i + 1 < len ? 2 : 1;
    cpCount++;
  }
  if (i >= len) return text;
  return `${text.slice(0, i)}…`;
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

  const corpusIdx = getOrBuildCorpusSearchIndex(entries);
  const cacheKey = `${globalSearchEpoch}\0${trimmed}`;
  const cached = corpusIdx.dirFilterCache.get(cacheKey);
  if (cached) return cached;

  const plan = resolveQueryPlan(entries, trimmed, null, corpusIdx);
  if (!plan.q) {
    corpusIdx.dirFilterCache.set(cacheKey, []);
    return [];
  }

  const candIds = getCandidateDocIdsForPlan(corpusIdx, plan);
  const out: DharaniEntry[] = [];
  if (candIds !== null) {
    for (let i = 0; i < candIds.length; i++) {
      const idx = candIds[i];
      const e = entries[idx];
      if (matchEntryAgainstPlan(e, corpusIdx.docs[idx], plan)) {
        out.push(e);
      }
    }
  } else {
    for (let i = 0; i < entries.length; i++) {
      const e = entries[i];
      if (matchEntryAgainstPlan(e, corpusIdx.docs[i], plan)) {
        out.push(e);
      }
    }
  }

  corpusIdx.dirFilterCache.set(cacheKey, out);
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

  const corpusIdx = getOrBuildCorpusSearchIndex(entries);
  const canonIdx =
    canonCatalog.length > 0
      ? getOrBuildCanonSearchIndex(canonCatalog)
      : loadedCanonCatalogRaw.length > 0
        ? getOrBuildCanonSearchIndex(loadedCanonCatalogRaw)
        : null;
  const canonList = canonIdx ? canonIdx.items : getLoadedCanonCatalogIndex();
  const canonTag = canonCatalog.length > 0 ? getCanonArrayTag(canonCatalog) : 0;

  const cacheKey = `${globalSearchEpoch}\0${canonTag}\0${limitPerDb}\0${trimmed}`;
  const cachedResult = corpusIdx.allByDbCache.get(cacheKey);
  if (cachedResult) return cachedResult;

  const plan = resolveQueryPlan(entries, trimmed, canonIdx, corpusIdx);
  const q = plan.q;
  if (!q) {
    const emptyRes: DatabaseGroupedSearchResult = {
      allHits: [],
      byDatabase: emptyMap,
      databaseCounts: [],
      totalCount: 0,
      mode: 'literal',
    };
    corpusIdx.allByDbCache.set(cacheKey, emptyRes);
    return emptyRes;
  }

  const tokens = plan.tokens;
  const rawLower = trimmed.toLowerCase();

  // Verse chunks are delimited by ASCII Unit Separator (\u001f) which never appears in user
  // queries, so for any single-token literal query `verseBlobHit` mathematically guarantees
  // `matchedVerseIndex !== undefined`. Deferring `ensureLitVerses` & `buildAuthenticEntrySnippet`
  // until after per-DB top-K avoids normalizing 100k+ verses on broad queries like "大" or "般若"!
  const canDeferVerseScan =
    plan.mode === 'literal' &&
    tokens.length <= 1 &&
    !plan.tokenAlts;

  interface PendingDbHit {
    dbId: DatabaseGroupId;
    score: number;
    codeId: string;
    materialize: () => UnifiedDatabaseSearchHit;
    cached?: UnifiedDatabaseSearchHit;
  }

  const pendingByDb = new Map<DatabaseGroupId, PendingDbHit[]>();
  const pushPending = (item: PendingDbHit) => {
    const arr = pendingByDb.get(item.dbId);
    if (arr) arr.push(item);
    else pendingByDb.set(item.dbId, [item]);
  };

  // Track pure single-token literal matches for incremental prefix narrowing
  const shouldSavePrefix =
    corpusIdx.useInverted &&
    plan.mode === 'literal' &&
    tokens.length === 1 &&
    !plan.tokenAlts &&
    plan.clusters.length === 0 &&
    !plan.hasTokenClusters &&
    !plan.relaxedLitStem &&
    q.length <= 4;
  const matchedDocIdsForPrefix: number[] | null = shouldSavePrefix ? [] : null;

  // 1. Search candidate corpus entries (skip dynamic canon-scripture-* which are covered by canonCatalog)
  const entryCand = getCandidateDocIdsForPlan(corpusIdx, plan);

  const scoreEntryDoc = (docIdx: number) => {
    const entry = entries[docIdx];
    if (entry.id.startsWith('canon-scripture-')) return;

    const doc = corpusIdx.docs[docIdx];
    const match = matchEntryAgainstPlan(entry, doc, plan);
    if (!match) return;

    if (matchedDocIdsForPrefix) matchedDocIdsForPrefix.push(docIdx);

    const phon = plan.mode === 'phonetic' ? ensurePhonDoc(entry, doc) : null;
    const titleHay = phon ? phon.phonTitle : doc.litTitle;
    const dbHay = phon ? phon.phonDbAndNo : doc.litDbAndNo;
    const deityHay = phon ? phon.phonDeity : doc.litDeity;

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
      score = doc.hasSubstantiveContent ? 16 : 8;
    } else {
      const directMultiTokenDbTitle =
        tokens.length > 1 && !titleMatch && matchesPairHay(dbHay, titleHay, q, tokens, plan.tokenAlts);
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

    const baseHitCount = titleMatch || match.clusterTier || match.relaxedStemHit === 'title' ? 1 : 0;
    const verseBlobHit =
      plan.mode === 'literal'
        ? doc.litVerseBlob.length > 0 && matchesHay(doc.litVerseBlob, q, tokens, plan.tokenAlts)
        : match.phoneticMatch;

    let eagerVerseIdx: number | undefined;
    let eagerHitCount = baseHitCount;
    let eagerVerseIndicesForSnippets: number[] | null = null;
    let needsDeferredVerseScan = false;

    if (verseBlobHit && entry.verses.length > 0) {
      if (canDeferVerseScan) {
        score += 52;
        needsDeferredVerseScan = true;
      } else {
        const versesHay =
          plan.mode === 'literal' ? ensureLitVerses(entry, doc) : ensurePhonVerses(entry, doc);
        for (let vi = 0; vi < versesHay.length; vi++) {
          if (matchesHay(versesHay[vi], q, tokens, plan.tokenAlts)) {
            eagerHitCount += 1;
            if (eagerVerseIdx === undefined) eagerVerseIdx = vi;
            if (!eagerVerseIndicesForSnippets) eagerVerseIndicesForSnippets = [vi];
            else if (eagerVerseIndicesForSnippets.length < 2) eagerVerseIndicesForSnippets.push(vi);
          }
        }
        if (eagerVerseIdx !== undefined) score += 52;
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

    const codeId = entry.taishoNo || entry.id;
    const finalScore = score;
    const dbMeta = getDatabaseMeta(doc.dbId);

    pushPending({
      dbId: doc.dbId,
      score: finalScore,
      codeId,
      materialize: () => {
        let matchedVerseIndex = eagerVerseIdx;
        let hitCount = eagerHitCount;
        const matchedSnippets: string[] = [];

        if (needsDeferredVerseScan) {
          if (!doc.litVerses && entry.verses.length > 1 && HAS_CJK_RE.test(q)) {
            // CJK literal fast path: skip normalizing pure non-CJK fields (100% lossless!)
            const verses = entry.verses;
            const chineseOnly = isClassicalChineseOnlyEntry(entry);
            const lazyMode = detectVerseLazyGetterMode(verses[0]);
            for (let vi = 0; vi < verses.length; vi++) {
              const v = verses[vi];
              let cjkRaw = readOwnConcreteVerseStr(v, 'classicalTranslitZh', lazyMode);
              if (!chineseOnly) {
                const mod = readOwnConcreteVerseStr(v, 'modernPhoneticZh', lazyMode);
                if (mod) cjkRaw = cjkRaw ? `${cjkRaw} ${mod}` : mod;
              }
              if (chineseOnly) {
                if (v.tangNoteZh) cjkRaw = cjkRaw ? `${cjkRaw} ${v.tangNoteZh}` : v.tangNoteZh;
              } else if (v.meaningZh) {
                cjkRaw = cjkRaw ? `${cjkRaw} ${v.meaningZh}` : v.meaningZh;
              }
              if (!cjkRaw) continue;
              const foldedCjk = /[(\[（【〔〈<\s]/.test(cjkRaw)
                ? normalizeIndexedLiteralText(cjkRaw)
                : foldCjkVariant(cjkRaw);
              if (foldedCjk.includes(q)) {
                hitCount += 1;
                if (matchedVerseIndex === undefined) matchedVerseIndex = vi;
                if (matchedSnippets.length < 2) {
                  matchedSnippets.push(buildAuthenticEntrySnippet(entry, v));
                }
              }
            }
          } else {
            const versesHay = ensureLitVerses(entry, doc);
            for (let vi = 0; vi < versesHay.length; vi++) {
              if (matchesHay(versesHay[vi], q, tokens, plan.tokenAlts)) {
                hitCount += 1;
                if (matchedVerseIndex === undefined) matchedVerseIndex = vi;
                if (matchedSnippets.length < 2) {
                  matchedSnippets.push(buildAuthenticEntrySnippet(entry, entry.verses[vi]));
                }
              }
            }
          }
        } else if (eagerVerseIndicesForSnippets) {
          for (let k = 0; k < eagerVerseIndicesForSnippets.length; k++) {
            matchedSnippets.push(buildAuthenticEntrySnippet(entry, entry.verses[eagerVerseIndicesForSnippets[k]]));
          }
        }

        if (matchedSnippets.length === 0) {
          matchedSnippets.push(buildAuthenticEntrySnippet(entry));
        }

        return {
          key: `entry-${entry.id}`,
          dbId: doc.dbId,
          dbLabelZh: dbMeta.labelZh,
          codeId,
          titleText: entry.titleZh,
          bylineText: entry.translatorZh || entry.sutraSourceZh,
          snippets: matchedSnippets,
          hitCount: Math.max(1, hitCount),
          score: finalScore,
          kind: 'entry',
          entry,
          matchedVerseIndex,
          hasCompleteSanskrit: kind === 'dharani-sanskrit',
        };
      },
    });
  };

  if (entryCand !== null) {
    for (let i = 0; i < entryCand.length; i++) scoreEntryDoc(entryCand[i]);
  } else {
    for (let i = 0; i < entries.length; i++) scoreEntryDoc(i);
  }

  if (matchedDocIdsForPrefix && matchedDocIdsForPrefix.length > 0 && matchedDocIdsForPrefix.length <= 16000) {
    corpusIdx.prefixLitCache.set(q, matchedDocIdsForPrefix);
  }

  // 2. Search CBETA Full Canon Catalog (5,017 sutras) -> `cbeta_canon` database bucket
  const cbetaMeta = getDatabaseMeta('cbeta_canon');
  const canonCand = getCandidateCanonIdxsForPlan(canonIdx, plan, rawLower);
  const matchedCanonIdsLower = new Set<string>();

  const scoreCanonIdx = (ci: number) => {
    const c = canonList[ci];
    const match = matchCanonItemAgainstPlan(c, plan, rawLower);
    if (!match) return;
    matchedCanonIdsLower.add(c.normId);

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

    const finalScore = score;
    const hasDh = c.raw.dharani > 0;

    pushPending({
      dbId: 'cbeta_canon',
      score: finalScore,
      codeId: c.raw.id,
      materialize: () => ({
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
        score: finalScore,
        kind: 'canon-scripture',
        canonItem: c.raw,
        hasCompleteSanskrit: false,
      }),
    });
  };

  if (canonCand !== null) {
    for (let i = 0; i < canonCand.length; i++) scoreCanonIdx(canonCand[i]);
  } else {
    for (let i = 0; i < canonList.length; i++) scoreCanonIdx(i);
  }

  // 3. Search Taishō Mikkyō embedded mantra index (614 sutras, 14,480 blockTitles + sampleDharanis)
  if (loadedTaishoIndex.length > 0) {
    let canonByIdMap: Map<string, CanonCatalogItem> | undefined;
    if (canonList.length > 0) {
      canonByIdMap = new Map<string, CanonCatalogItem>();
      for (let i = 0; i < canonList.length; i++) {
        canonByIdMap.set(canonList[i].raw.id, canonList[i].raw);
      }
    }
    collectTaishoIndexPendingHits({
      plan,
      rawLower,
      canonByIdMap,
      matchedCanonIdsLower,
      cbetaLabelZh: cbetaMeta.labelZh,
      pushPending,
    });
  }

  // Sort inside each database with fast ASCII comparator & materialize ONLY top `limitPerDb` winners!
  const byDatabase = new Map<DatabaseGroupId, UnifiedDatabaseSearchHit[]>();
  const allHits: UnifiedDatabaseSearchHit[] = [];
  const databaseCounts: DatabaseGroupedSearchResult['databaseCounts'] = [];

  for (const dbMeta of DATABASE_CATALOG_LIST) {
    const pending = pendingByDb.get(dbMeta.id);
    if (!pending || pending.length === 0) continue;
    pending.sort((a, b) => b.score - a.score || compareCodeIds(a.codeId, b.codeId));
    const cap = Math.min(pending.length, limitPerDb);
    const capped = new Array<UnifiedDatabaseSearchHit>(cap);
    for (let i = 0; i < cap; i++) {
      const hit = pending[i].materialize();
      capped[i] = hit;
      allHits.push(hit);
    }
    byDatabase.set(dbMeta.id, capped);
    databaseCounts.push({
      dbId: dbMeta.id,
      labelZh: dbMeta.labelZh,
      shortLabelZh: dbMeta.shortLabelZh,
      count: pending.length,
    });
  }

  allHits.sort((a, b) => b.score - a.score || compareCodeIds(a.codeId, b.codeId));

  const result: DatabaseGroupedSearchResult = {
    allHits,
    byDatabase,
    databaseCounts,
    totalCount: databaseCounts.reduce((acc, item) => acc + item.count, 0),
    mode: plan.mode,
    ...(plan.expandedTerms.length > 0 ? { expandedTerms: plan.expandedTerms } : {}),
    ...(plan.highlightTerms.length > 0 ? { highlightTerms: plan.highlightTerms } : {}),
  };

  corpusIdx.allByDbCache.set(cacheKey, result);
  return result;
}

// ============================================================================
// Streaming Frame-Budgeted Unified All-Database Search (`streamSearchAllByDatabase`)
// Eliminates cold-index (710ms-3030ms) and broad-query main-thread freezes by
// emitting Wave-1 flagship results in <12ms and streaming remaining databases
// across 60fps time-sliced frames!
// ============================================================================

export interface StreamingSearchProgress {
  phase: 'instant' | 'scanning-corpus' | 'scanning-verses' | 'scanning-canon' | 'done';
  scannedEntries: number;
  totalEntries: number;
  scannedCanon: number;
  totalCanon: number;
  matchedDbs: number;
  totalDbs: number;
  isComplete: boolean;
}

export interface StreamSearchOptions {
  limitPerDb?: number;
  signal?: AbortSignal;
  /** Max main-thread work per slice in ms (default 10ms) */
  sliceBudgetMs?: number;
  /** Min cadence between intermediate UI commits in ms (default 55ms; Wave 1 always emits immediately) */
  emitIntervalMs?: number;
  onUpdate: (result: DatabaseGroupedSearchResult, progress: StreamingSearchProgress) => void;
}

interface StreamPendingDbHit {
  dbId: DatabaseGroupId;
  score: number;
  codeId: string;
  materialize: () => UnifiedDatabaseSearchHit;
  cached?: UnifiedDatabaseSearchHit;
}

function yieldMacrotask(): Promise<void> {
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

function yieldToNextPaint(): Promise<void> {
  if (
    typeof window !== 'undefined' &&
    typeof window.requestAnimationFrame === 'function' &&
    (typeof document === 'undefined' || document.visibilityState !== 'hidden')
  ) {
    return new Promise((resolve) => {
      let settled = false;
      const done = () => {
        if (settled) return;
        settled = true;
        resolve();
      };
      const timer = window.setTimeout(done, 24);
      window.requestAnimationFrame(() => {
        window.clearTimeout(timer);
        done();
      });
    });
  }
  return yieldMacrotask();
}

async function preMaterializePendingInSlices(
  pendingByDb: Map<DatabaseGroupId, StreamPendingDbHit[]>,
  limitPerDb: number,
  sliceBudgetMs: number,
  signal?: AbortSignal
): Promise<boolean> {
  const nowFn = typeof performance !== 'undefined' ? () => performance.now() : () => Date.now();
  let sliceStart = nowFn();
  for (let d = 0; d < DATABASE_CATALOG_LIST.length; d++) {
    const pending = pendingByDb.get(DATABASE_CATALOG_LIST[d].id);
    if (!pending || pending.length === 0) continue;
    pending.sort((a, b) => b.score - a.score || compareCodeIds(a.codeId, b.codeId));
    const cap = Math.min(pending.length, limitPerDb);
    for (let i = 0; i < cap; i++) {
      const p = pending[i];
      if (!p.cached) {
        if (nowFn() - sliceStart >= sliceBudgetMs) {
          if (signal?.aborted) return false;
          await yieldMacrotask();
          if (signal?.aborted) return false;
          sliceStart = nowFn();
        }
        p.cached = p.materialize();
      }
    }
  }
  return !signal?.aborted;
}

function buildStreamGroupedSnapshot(
  pendingByDb: Map<DatabaseGroupId, StreamPendingDbHit[]>,
  limitPerDb: number,
  plan: Pick<ResolvedQueryPlan, 'mode' | 'expandedTerms' | 'highlightTerms'>,
  isFinal = false
): DatabaseGroupedSearchResult {
  const byDatabase = new Map<DatabaseGroupId, UnifiedDatabaseSearchHit[]>();
  const allHits: UnifiedDatabaseSearchHit[] = [];
  const databaseCounts: DatabaseGroupedSearchResult['databaseCounts'] = [];
  const effectiveCap = isFinal ? limitPerDb : Math.min(limitPerDb, 60);

  for (let d = 0; d < DATABASE_CATALOG_LIST.length; d++) {
    const dbMeta = DATABASE_CATALOG_LIST[d];
    const pending = pendingByDb.get(dbMeta.id);
    if (!pending || pending.length === 0) continue;
    pending.sort((a, b) => b.score - a.score || compareCodeIds(a.codeId, b.codeId));
    const cap = Math.min(pending.length, effectiveCap);
    const capped = new Array<UnifiedDatabaseSearchHit>(cap);
    for (let i = 0; i < cap; i++) {
      const p = pending[i];
      const hit = p.cached ?? (p.cached = p.materialize());
      capped[i] = hit;
      allHits.push(hit);
    }
    byDatabase.set(dbMeta.id, capped);
    databaseCounts.push({
      dbId: dbMeta.id,
      labelZh: dbMeta.labelZh,
      shortLabelZh: dbMeta.shortLabelZh,
      count: pending.length,
    });
  }

  allHits.sort((a, b) => b.score - a.score || compareCodeIds(a.codeId, b.codeId));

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

function scoreEntryDocForStream(
  entry: DharaniEntry,
  doc: IndexedLiteralDoc,
  plan: ResolvedQueryPlan,
  rawLower: string,
  canDeferVerseScan: boolean
): StreamPendingDbHit | null {
  if (entry.id.startsWith('canon-scripture-')) return null;
  const match = matchEntryAgainstPlan(entry, doc, plan);
  if (!match) return null;

  const q = plan.q;
  const tokens = plan.tokens;
  const phon = plan.mode === 'phonetic' ? ensurePhonDoc(entry, doc) : null;
  const titleHay = phon ? phon.phonTitle : doc.litTitle;
  const dbHay = phon ? phon.phonDbAndNo : doc.litDbAndNo;
  const deityHay = phon ? phon.phonDeity : doc.litDeity;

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
    score = doc.hasSubstantiveContent ? 16 : 8;
  } else {
    const directMultiTokenDbTitle =
      tokens.length > 1 && !titleMatch && matchesPairHay(dbHay, titleHay, q, tokens, plan.tokenAlts);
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

  const baseHitCount = titleMatch || match.clusterTier || match.relaxedStemHit === 'title' ? 1 : 0;
  const verseBlobHit =
    plan.mode === 'literal'
      ? doc.litVerseBlob.length > 0 && matchesHay(doc.litVerseBlob, q, tokens, plan.tokenAlts)
      : match.phoneticMatch;

  let eagerVerseIdx: number | undefined;
  let eagerHitCount = baseHitCount;
  let eagerVerseIndicesForSnippets: number[] | null = null;
  let needsDeferredVerseScan = false;

  if (verseBlobHit && entry.verses.length > 0) {
    if (canDeferVerseScan) {
      score += 52;
      needsDeferredVerseScan = true;
    } else {
      const versesHay =
        plan.mode === 'literal' ? ensureLitVerses(entry, doc) : ensurePhonVerses(entry, doc);
      for (let vi = 0; vi < versesHay.length; vi++) {
        if (matchesHay(versesHay[vi], q, tokens, plan.tokenAlts)) {
          eagerHitCount += 1;
          if (eagerVerseIdx === undefined) eagerVerseIdx = vi;
          if (!eagerVerseIndicesForSnippets) eagerVerseIndicesForSnippets = [vi];
          else if (eagerVerseIndicesForSnippets.length < 2) eagerVerseIndicesForSnippets.push(vi);
        }
      }
      if (eagerVerseIdx !== undefined) score += 52;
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

  const codeId = entry.taishoNo || entry.id;
  const finalScore = score;
  const dbMeta = getDatabaseMeta(doc.dbId);

  return {
    dbId: doc.dbId,
    score: finalScore,
    codeId,
    materialize: () => {
      let matchedVerseIndex = eagerVerseIdx;
      let hitCount = eagerHitCount;
      const matchedSnippets: string[] = [];

      if (needsDeferredVerseScan) {
        if (!doc.litVerses && entry.verses.length > 1 && HAS_CJK_RE.test(q)) {
          const verses = entry.verses;
          const chineseOnly = isClassicalChineseOnlyEntry(entry);
          const lazyMode = detectVerseLazyGetterMode(verses[0]);
          for (let vi = 0; vi < verses.length; vi++) {
            const v = verses[vi];
            let cjkRaw = readOwnConcreteVerseStr(v, 'classicalTranslitZh', lazyMode);
            if (!chineseOnly) {
              const mod = readOwnConcreteVerseStr(v, 'modernPhoneticZh', lazyMode);
              if (mod) cjkRaw = cjkRaw ? `${cjkRaw} ${mod}` : mod;
            }
            if (chineseOnly) {
              if (v.tangNoteZh) cjkRaw = cjkRaw ? `${cjkRaw} ${v.tangNoteZh}` : v.tangNoteZh;
            } else if (v.meaningZh) {
              cjkRaw = cjkRaw ? `${cjkRaw} ${v.meaningZh}` : v.meaningZh;
            }
            if (!cjkRaw) continue;
            const foldedCjk = /[(\[（【〔〈<\s]/.test(cjkRaw)
              ? normalizeIndexedLiteralText(cjkRaw)
              : foldCjkVariant(cjkRaw);
            if (foldedCjk.includes(q)) {
              hitCount += 1;
              if (matchedVerseIndex === undefined) matchedVerseIndex = vi;
              if (matchedSnippets.length < 2) {
                matchedSnippets.push(buildAuthenticEntrySnippet(entry, v));
              }
            }
          }
        } else {
          const versesHay = ensureLitVerses(entry, doc);
          for (let vi = 0; vi < versesHay.length; vi++) {
            if (matchesHay(versesHay[vi], q, tokens, plan.tokenAlts)) {
              hitCount += 1;
              if (matchedVerseIndex === undefined) matchedVerseIndex = vi;
              if (matchedSnippets.length < 2) {
                matchedSnippets.push(buildAuthenticEntrySnippet(entry, entry.verses[vi]));
              }
            }
          }
        }
      } else if (eagerVerseIndicesForSnippets) {
        for (let k = 0; k < eagerVerseIndicesForSnippets.length; k++) {
          matchedSnippets.push(buildAuthenticEntrySnippet(entry, entry.verses[eagerVerseIndicesForSnippets[k]]));
        }
      }

      if (matchedSnippets.length === 0) {
        matchedSnippets.push(buildAuthenticEntrySnippet(entry));
      }

      return {
        key: `entry-${entry.id}`,
        dbId: doc.dbId,
        dbLabelZh: dbMeta.labelZh,
        codeId,
        titleText: entry.titleZh,
        bylineText: entry.translatorZh || entry.sutraSourceZh,
        snippets: matchedSnippets,
        hitCount: Math.max(1, hitCount),
        score: finalScore,
        kind: 'entry',
        entry,
        matchedVerseIndex,
        hasCompleteSanskrit: kind === 'dharani-sanskrit',
      };
    },
  };
}

function scoreCanonItemForStream(
  c: IndexedCanonItem,
  plan: ResolvedQueryPlan,
  rawLower: string,
  cbetaLabelZh: string
): StreamPendingDbHit | null {
  const match = matchCanonItemAgainstPlan(c, plan, rawLower);
  if (!match) return null;

  const q = plan.q;
  const tokens = plan.tokens;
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

  const finalScore = score;
  const hasDh = c.raw.dharani > 0;

  return {
    dbId: 'cbeta_canon',
    score: finalScore,
    codeId: c.raw.id,
    materialize: () => ({
      key: `canon-${c.raw.id}`,
      dbId: 'cbeta_canon',
      dbLabelZh: cbetaLabelZh,
      codeId: c.raw.id,
      titleText: `《${c.raw.title}》`,
      bylineText: `${c.raw.byline || 'CBETA 藏经原典'} · 全文 ${(c.raw.chars || 0).toLocaleString()} 字`,
      snippets: [
        hasDh
          ? `CBETA 原典经文（含 ${c.raw.dharani} 段古汉咒语 · 点击直读全经并自动双链梵文陀罗尼）`
          : `CBETA 藏经原典全文（${c.raw.id} · ${c.raw.byline || '历代译经'}）`,
      ],
      hitCount: 1,
      score: finalScore,
      kind: 'canon-scripture',
      canonItem: c.raw,
      hasCompleteSanskrit: false,
    }),
  };
}

/**
 * Progressive, frame-budgeted streaming counterpart of `searchAllByDatabase`.
 *
 * Guarantees:
 * 1. NEVER blocks the main thread building a 710ms-3,030ms inverted index synchronously!
 * 2. Warm-cache queries resolve in 0ms; warm-index queries stream in <=10ms slices.
 * 3. Cold-index queries run Two-Pass Streaming:
 *    - Pass A (Metadata & Canonical Clusters + CBETA Titles): <12ms to Wave-1 flagship hits,
 *      finishing all 14,531 entries + 5,017 CBETA titles across ~5-8 smooth 60fps frames!
 *    - Pass B (Verse-body & Notes full-text): time-sliced across entries with hydrated verses.
 *    - Pass C (Genre-suffix relaxation & Phonetic fallback): time-sliced for 100% lossless parity!
 * 4. Schedules idle inverted-index warmup after streaming completes so subsequent searches take 1-3ms.
 */
export async function streamSearchAllByDatabase(
  entries: DharaniEntry[],
  canonCatalog: CanonCatalogItem[],
  rawQuery: string,
  options: StreamSearchOptions
): Promise<DatabaseGroupedSearchResult> {
  const {
    limitPerDb = 250,
    signal,
    sliceBudgetMs = 10,
    emitIntervalMs = 55,
    onUpdate,
  } = options;
  const trimmed = rawQuery.trim();
  const effectiveCanon = canonCatalog.length > 0 ? canonCatalog : loadedCanonCatalogRaw;
  const totalEntries = entries.length;
  const totalCanon = effectiveCanon.length;
  const totalDbs = DATABASE_CATALOG_LIST.length;

  const emptyResult: DatabaseGroupedSearchResult = {
    allHits: [],
    byDatabase: new Map(),
    databaseCounts: [],
    totalCount: 0,
    mode: 'literal',
  };

  if (!trimmed) {
    if (!signal?.aborted) {
      onUpdate(emptyResult, {
        phase: 'done',
        scannedEntries: 0,
        totalEntries,
        scannedCanon: 0,
        totalCanon,
        matchedDbs: 0,
        totalDbs,
        isComplete: true,
      });
    }
    return emptyResult;
  }

  const nowFn = typeof performance !== 'undefined' ? () => performance.now() : () => Date.now();
  const rawLower = trimmed.toLowerCase();
  const cbetaLabelZh = getDatabaseMeta('cbeta_canon').labelZh;

  // Fast Path 1: Warm Corpus Index (0ms LRU hit or ultra-fast indexed candidate streaming)
  const warmCorpusIdx =
    totalEntries < INVERTED_INDEX_MIN_DOCS
      ? getOrBuildCorpusSearchIndex(entries)
      : tryGetOrDeltaReuseCorpusIndex(entries);
  const warmCanonIdx =
    effectiveCanon.length === 0
      ? null
      : effectiveCanon.length < INVERTED_INDEX_MIN_DOCS
        ? getOrBuildCanonSearchIndex(effectiveCanon)
        : CANON_SEARCH_INDEX_CACHE.get(effectiveCanon) ?? null;

  if (warmCorpusIdx) {
    const canonTag = canonCatalog.length > 0 ? getCanonArrayTag(canonCatalog) : 0;
    const cacheKey = `${globalSearchEpoch}\0${canonTag}\0${limitPerDb}\0${trimmed}`;
    const cachedResult = warmCorpusIdx.allByDbCache.get(cacheKey);
    if (cachedResult && (effectiveCanon.length === 0 || warmCanonIdx !== null)) {
      if (!signal?.aborted) {
        onUpdate(cachedResult, {
          phase: 'done',
          scannedEntries: totalEntries,
          totalEntries,
          scannedCanon: totalCanon,
          totalCanon,
          matchedDbs: cachedResult.databaseCounts.length,
          totalDbs,
          isComplete: true,
        });
      }
      return cachedResult;
    }

    if (effectiveCanon.length === 0 || warmCanonIdx !== null) {
      const plan = resolveQueryPlan(entries, trimmed, warmCanonIdx, warmCorpusIdx);
      if (!plan.q) {
        warmCorpusIdx.allByDbCache.set(cacheKey, emptyResult);
        if (!signal?.aborted) {
          onUpdate(emptyResult, {
            phase: 'done',
            scannedEntries: totalEntries,
            totalEntries,
            scannedCanon: totalCanon,
            totalCanon,
            matchedDbs: 0,
            totalDbs,
            isComplete: true,
          });
        }
        return emptyResult;
      }

      const canDeferVerseScan =
        plan.mode === 'literal' && plan.tokens.length <= 1 && !plan.tokenAlts;
      const entryCand = getCandidateDocIdsForPlan(warmCorpusIdx, plan);
      const canonCand = warmCanonIdx
        ? getCandidateCanonIdxsForPlan(warmCanonIdx, plan, rawLower)
        : null;
      const canonList = warmCanonIdx ? warmCanonIdx.items : [];
      const totalEntryCand = entryCand !== null ? entryCand.length : totalEntries;
      const totalCanonCand = canonCand !== null ? canonCand.length : canonList.length;

      // Small candidate sets complete well within a single frame (<4ms)
      if (totalEntryCand + totalCanonCand <= 320 && plan.mode === 'literal') {
        const res = searchAllByDatabase(entries, canonCatalog, rawQuery, limitPerDb);
        if (!signal?.aborted) {
          onUpdate(res, {
            phase: 'done',
            scannedEntries: totalEntries,
            totalEntries,
            scannedCanon: totalCanon,
            totalCanon,
            matchedDbs: res.databaseCounts.length,
            totalDbs,
            isComplete: true,
          });
        }
        return res;
      }

      // Broad warm query (e.g. "般若", "om mani", phonetic): stream in 10ms slices!
      const pendingByDb = new Map<DatabaseGroupId, StreamPendingDbHit[]>();
      const pushPending = (item: StreamPendingDbHit) => {
        const arr = pendingByDb.get(item.dbId);
        if (arr) arr.push(item);
        else pendingByDb.set(item.dbId, [item]);
      };

      let sliceStart = nowFn();
      let lastEmitTs = 0;
      let dirtyCount = 0;

      const matchedWarmCanonIdsLower = new Set<string>();
      // Scan canon candidates first (usually fast & high authority)
      for (let i = 0; i < totalCanonCand; i++) {
        if ((i & 31) === 31 && nowFn() - sliceStart >= sliceBudgetMs) {
          if (signal?.aborted) return emptyResult;
          if (dirtyCount > 0 && (lastEmitTs === 0 || nowFn() - lastEmitTs >= emitIntervalMs)) {
            const snap = buildStreamGroupedSnapshot(pendingByDb, limitPerDb, plan);
            onUpdate(snap, {
              phase: 'scanning-canon',
              scannedEntries: 0,
              totalEntries,
              scannedCanon: Math.min(totalCanon, i),
              totalCanon,
              matchedDbs: pendingByDb.size,
              totalDbs,
              isComplete: false,
            });
            lastEmitTs = nowFn();
            dirtyCount = 0;
            await yieldToNextPaint();
          } else {
            await yieldMacrotask();
          }
          if (signal?.aborted) return emptyResult;
          sliceStart = nowFn();
        }
        const ci = canonCand !== null ? canonCand[i] : i;
        const scored = scoreCanonItemForStream(canonList[ci], plan, rawLower, cbetaLabelZh);
        if (scored) {
          matchedWarmCanonIdsLower.add(canonList[ci].normId);
          pushPending(scored);
          dirtyCount++;
        }
      }

      if (loadedTaishoIndex.length > 0) {
        let canonByIdMap: Map<string, CanonCatalogItem> | undefined;
        if (canonList.length > 0) {
          canonByIdMap = new Map<string, CanonCatalogItem>();
          for (let i = 0; i < canonList.length; i++) {
            canonByIdMap.set(canonList[i].raw.id, canonList[i].raw);
          }
        }
        dirtyCount += collectTaishoIndexPendingHits({
          plan,
          rawLower,
          canonByIdMap,
          matchedCanonIdsLower: matchedWarmCanonIdsLower,
          cbetaLabelZh,
          pushPending,
        });
      }

      // Scan corpus candidates in time-sliced frames
      for (let i = 0; i < totalEntryCand; i++) {
        if ((i & 31) === 31 && nowFn() - sliceStart >= sliceBudgetMs) {
          if (signal?.aborted) return emptyResult;
          const now = nowFn();
          if (dirtyCount > 0 && (lastEmitTs === 0 || now - lastEmitTs >= emitIntervalMs)) {
            const snap = buildStreamGroupedSnapshot(pendingByDb, limitPerDb, plan);
            onUpdate(snap, {
              phase: 'scanning-corpus',
              scannedEntries:
                totalEntryCand > 0 ? Math.round(((i + 1) / totalEntryCand) * totalEntries) : totalEntries,
              totalEntries,
              scannedCanon: totalCanon,
              totalCanon,
              matchedDbs: pendingByDb.size,
              totalDbs,
              isComplete: false,
            });
            lastEmitTs = nowFn();
            dirtyCount = 0;
            await yieldToNextPaint();
          } else {
            await yieldMacrotask();
          }
          if (signal?.aborted) return emptyResult;
          sliceStart = nowFn();
        }
        const docIdx = entryCand !== null ? entryCand[i] : i;
        const scored = scoreEntryDocForStream(
          entries[docIdx],
          warmCorpusIdx.docs[docIdx],
          plan,
          rawLower,
          canDeferVerseScan
        );
        if (scored) {
          pushPending(scored);
          dirtyCount++;
        }
      }

      if (signal?.aborted) return emptyResult;
      if (!(await preMaterializePendingInSlices(pendingByDb, limitPerDb, sliceBudgetMs, signal))) {
        return emptyResult;
      }
      const finalRes = buildStreamGroupedSnapshot(pendingByDb, limitPerDb, plan, true);
      warmCorpusIdx.allByDbCache.set(cacheKey, finalRes);
      onUpdate(finalRes, {
        phase: 'done',
        scannedEntries: totalEntries,
        totalEntries,
        scannedCanon: totalCanon,
        totalCanon,
        matchedDbs: finalRes.databaseCounts.length,
        totalDbs,
        isComplete: true,
      });
      return finalRes;
    }
  }

  // ============================================================================
  // Cold Path: True Two-Pass Streaming (0ms sync index build! <12ms to Wave 1!)
  // ============================================================================
  const { q: litQ, tokens: litTokens, tokenAlts: litTokenAlts } = parseUserQueryLiteral(trimmed);
  if (!litQ) {
    if (!signal?.aborted) {
      onUpdate(emptyResult, {
        phase: 'done',
        scannedEntries: totalEntries,
        totalEntries,
        scannedCanon: totalCanon,
        totalCanon,
        matchedDbs: 0,
        totalDbs,
        isComplete: true,
      });
    }
    return emptyResult;
  }

  const clusters = lookupCanonicalClustersForQuery(litQ);
  const tokenClusters =
    clusters.length === 0 && litTokens.length > 1
      ? litTokens.map((tk) => lookupCanonicalClustersForQuery(tk))
      : [];
  const hasTokenClusters = tokenClusters.some((arr) => arr.length > 0);
  const flatClusters = clusters.length > 0 ? clusters : hasTokenClusters ? tokenClusters.flat() : [];
  const { expandedTerms, highlightTerms } =
    flatClusters.length > 0
      ? collectClusterDisplayAndHighlights(flatClusters, trimmed)
      : { expandedTerms: [], highlightTerms: [] };

  let activePlan: ResolvedQueryPlan = {
    mode: 'literal',
    q: litQ,
    tokens: litTokens,
    tokenAlts: litTokenAlts,
    clusters,
    tokenClusters: hasTokenClusters ? tokenClusters : [],
    hasTokenClusters,
    relaxedLitStem: null,
    relaxedSuffixKind: null,
    expandedTerms,
    highlightTerms,
  };

  const canDeferVerseScan = litTokens.length <= 1 && !litTokenAlts;
  const pendingByDb = new Map<DatabaseGroupId, StreamPendingDbHit[]>();
  const matchedEntryIdxSet = new Set<number>();
  const matchedCanonIdxSet = new Set<number>();
  const noteOnlyPending: Array<{ idx: number; hit: StreamPendingDbHit }> = [];

  const pushPending = (item: StreamPendingDbHit) => {
    const arr = pendingByDb.get(item.dbId);
    if (arr) arr.push(item);
    else pendingByDb.set(item.dbId, [item]);
  };

  let substantiveTitleHits = 0;
  let anySubstantiveHit = false;
  let dirtyHits = 0;
  let lastEmitTs = 0;
  let emittedOnce = false;
  let scannedEntries = 0;
  let scannedCanon = 0;

  const maybeEmit = async (
    phase: StreamingSearchProgress['phase'],
    force = false
  ): Promise<boolean> => {
    if (signal?.aborted) return false;
    const now = nowFn();
    const shouldEmit =
      force ||
      (!emittedOnce && dirtyHits > 0) ||
      (dirtyHits > 0 && now - lastEmitTs >= emitIntervalMs) ||
      (now - lastEmitTs >= 180);
    if (!shouldEmit) return true;
    const snap = buildStreamGroupedSnapshot(pendingByDb, limitPerDb, activePlan);
    onUpdate(snap, {
      phase,
      scannedEntries,
      totalEntries,
      scannedCanon,
      totalCanon,
      matchedDbs: pendingByDb.size,
      totalDbs,
      isComplete: false,
    });
    emittedOnce = true;
    dirtyHits = 0;
    lastEmitTs = nowFn();
    await yieldToNextPaint();
    return !signal?.aborted;
  };

  const scanCanonRange = async (startIdx: number, endIdx: number): Promise<boolean> => {
    let sliceStart = nowFn();
    for (let ci = startIdx; ci < endIdx; ci++) {
      if ((ci & 63) === 63 && nowFn() - sliceStart >= sliceBudgetMs) {
        if (signal?.aborted) return false;
        scannedCanon = Math.max(scannedCanon, ci);
        if (dirtyHits > 0 && (!emittedOnce || nowFn() - lastEmitTs >= emitIntervalMs)) {
          if (!(await maybeEmit('scanning-canon'))) return false;
        } else {
          await yieldMacrotask();
          if (signal?.aborted) return false;
        }
        sliceStart = nowFn();
      }
      if (matchedCanonIdxSet.has(ci)) continue;
      const c = getIndexedCanonItem(effectiveCanon[ci]);
      const scored = scoreCanonItemForStream(c, activePlan, rawLower, cbetaLabelZh);
      if (scored) {
        matchedCanonIdxSet.add(ci);
        pushPending(scored);
        dirtyHits++;
        anySubstantiveHit = true;
        if (matchesHay(c.litTitle, litQ, litTokens, litTokenAlts)) {
          substantiveTitleHits++;
        }
      }
    }
    scannedCanon = Math.max(scannedCanon, endIdx);
    return !signal?.aborted;
  };

  const scanEntryMetaRange = async (startIdx: number, endIdx: number): Promise<boolean> => {
    let sliceStart = nowFn();
    for (let i = startIdx; i < endIdx; i++) {
      if ((i & 63) === 63 && nowFn() - sliceStart >= sliceBudgetMs) {
        if (signal?.aborted) return false;
        scannedEntries = Math.max(scannedEntries, i);
        if (dirtyHits > 0 && (!emittedOnce || nowFn() - lastEmitTs >= emitIntervalMs)) {
          if (!(await maybeEmit('scanning-corpus'))) return false;
        } else {
          await yieldMacrotask();
          if (signal?.aborted) return false;
        }
        sliceStart = nowFn();
      }
      if (matchedEntryIdxSet.has(i)) continue;
      const entry = entries[i];
      if (entry.id.startsWith('canon-scripture-')) continue;
      const metaDoc = getIndexedMetaOnlyDoc(entry);
      const metaMatch = matchEntryAgainstPlan(entry, metaDoc, activePlan);
      if (!metaMatch) continue;
      if (metaMatch.noteOnly && !metaMatch.clusterTier && !metaMatch.relaxedStemHit) {
        const scoredNote = scoreEntryDocForStream(
          entry,
          metaDoc,
          activePlan,
          rawLower,
          canDeferVerseScan
        );
        if (scoredNote) {
          noteOnlyPending.push({ idx: i, hit: scoredNote });
        }
        continue;
      }
      const doc =
        entry.verses.length > 0 && !ENTRY_INDEX_CACHE.has(entry)
          ? getIndexedEntryDoc(entry)
          : metaDoc;
      const scored = scoreEntryDocForStream(entry, doc, activePlan, rawLower, canDeferVerseScan);
      if (scored) {
        matchedEntryIdxSet.add(i);
        pushPending(scored);
        dirtyHits++;
        anySubstantiveHit = true;
        if (
          matchesHay(doc.litTitle, litQ, litTokens, litTokenAlts) ||
          matchesHay(doc.litDbAndNo, litQ, litTokens, litTokenAlts)
        ) {
          substantiveTitleHits++;
        }
      }
    }
    scannedEntries = Math.max(scannedEntries, endIdx);
    return !signal?.aborted;
  };

  // Wave 1 (<12ms): Flagship opening entries (FIRST_SCREEN_CORPUS + GRETIL + top DB1) + opening Taishō CBETA
  const wave1EntryEnd = Math.min(totalEntries, 600);
  if (!(await scanEntryMetaRange(0, wave1EntryEnd))) return emptyResult;
  const wave1CanonEnd = Math.min(totalCanon, 1200);
  if (wave1CanonEnd > 0) {
    if (!(await scanCanonRange(0, wave1CanonEnd))) return emptyResult;
  }
  if (dirtyHits > 0) {
    if (!(await maybeEmit('instant', true))) return emptyResult;
  }

  const emittedTaishoIdsLower = new Set<string>();
  let coldCanonByIdMap: Map<string, CanonCatalogItem> | null = null;
  const getColdCanonByIdMap = (): Map<string, CanonCatalogItem> | undefined => {
    if (effectiveCanon.length === 0) return undefined;
    if (!coldCanonByIdMap) {
      coldCanonByIdMap = new Map<string, CanonCatalogItem>();
      for (let i = 0; i < effectiveCanon.length; i++) {
        coldCanonByIdMap.set(effectiveCanon[i].id, effectiveCanon[i]);
      }
    }
    return coldCanonByIdMap;
  };
  const collectColdTaishoForPlan = (targetPlan: ResolvedQueryPlan): number => {
    if (loadedTaishoIndex.length === 0) return 0;
    const skipIds = new Set<string>(emittedTaishoIdsLower);
    for (const ci of matchedCanonIdxSet) {
      skipIds.add(effectiveCanon[ci].id.toLowerCase());
    }
    return collectTaishoIndexPendingHits({
      plan: targetPlan,
      rawLower,
      canonByIdMap: getColdCanonByIdMap(),
      matchedCanonIdsLower: skipIds,
      cbetaLabelZh,
      pushPending: (item) => {
        emittedTaishoIdsLower.add(item.codeId.toLowerCase());
        pushPending(item);
      },
    });
  };

  // Wave 2: Stream remaining CBETA canon titles + Taishō Mikkyō embedded mantras + remaining corpus metadata
  if (wave1CanonEnd < totalCanon) {
    if (!(await scanCanonRange(wave1CanonEnd, totalCanon))) return emptyResult;
    if (dirtyHits > 0) {
      if (!(await maybeEmit('scanning-canon', true))) return emptyResult;
    }
  }
  const wave2TaishoAdded = collectColdTaishoForPlan(activePlan);
  if (wave2TaishoAdded > 0) {
    dirtyHits += wave2TaishoAdded;
    anySubstantiveHit = true;
    if (!(await maybeEmit('scanning-canon', true))) return emptyResult;
  }
  if (wave1EntryEnd < totalEntries) {
    if (!(await scanEntryMetaRange(wave1EntryEnd, totalEntries))) return emptyResult;
    if (dirtyHits > 0) {
      if (!(await maybeEmit('scanning-corpus', true))) return emptyResult;
    }
  }

  // Pass B: Time-sliced verse-body & manuscript-notes full-text scan for hydrated entries not matched in Pass A
  let hasAnyHydratedVersesOrNotes = false;
  for (let i = 0; i < totalEntries; i++) {
    const e = entries[i];
    if (
      e.verses.length > 0 ||
      Boolean(e.provenance.manuscriptNotesZh) ||
      Boolean(e.provenance.editionCitation)
    ) {
      hasAnyHydratedVersesOrNotes = true;
      break;
    }
  }

  if (hasAnyHydratedVersesOrNotes) {
    let sliceStart = nowFn();
    for (let i = 0; i < totalEntries; i++) {
      if ((i & 31) === 31 && nowFn() - sliceStart >= sliceBudgetMs) {
        if (signal?.aborted) return emptyResult;
        if (dirtyHits > 0 && nowFn() - lastEmitTs >= emitIntervalMs) {
          if (!(await maybeEmit('scanning-verses'))) return emptyResult;
        } else {
          await yieldMacrotask();
          if (signal?.aborted) return emptyResult;
        }
        sliceStart = nowFn();
      }
      if (matchedEntryIdxSet.has(i)) continue;
      const entry = entries[i];
      if (entry.id.startsWith('canon-scripture-')) continue;
      if (
        entry.verses.length === 0 &&
        !entry.provenance.manuscriptNotesZh &&
        !entry.provenance.editionCitation
      ) {
        continue;
      }
      const doc = getIndexedEntryDoc(entry);
      const match = matchEntryAgainstPlan(entry, doc, activePlan);
      if (!match) continue;
      const scored = scoreEntryDocForStream(entry, doc, activePlan, rawLower, canDeferVerseScan);
      if (!scored) continue;
      if (match.noteOnly && !match.clusterTier && !match.relaxedStemHit) {
        noteOnlyPending.push({ idx: i, hit: scored });
      } else {
        matchedEntryIdxSet.add(i);
        pushPending(scored);
        dirtyHits++;
        anySubstantiveHit = true;
      }
    }
    if (dirtyHits > 0) {
      if (!(await maybeEmit('scanning-verses', true))) return emptyResult;
    }
  }

  // Pass C1: Generic Buddhist genre-suffix literal relaxation (e.g. "深沙大将咒" -> "深沙大将")
  if (
    clusters.length === 0 &&
    !hasTokenClusters &&
    litTokens.length === 1 &&
    substantiveTitleHits < 3
  ) {
    const stripped = stripBuddhistGenreSuffix(litQ);
    if (stripped) {
      const relaxedPlan: ResolvedQueryPlan = {
        ...activePlan,
        relaxedLitStem: stripped.stem,
        relaxedSuffixKind: stripped.suffixKind,
        expandedTerms: [stripped.stem],
        highlightTerms: [stripped.stem],
      };
      let foundStem = false;
      let sliceStart = nowFn();
      for (let i = 0; i < totalEntries; i++) {
        if ((i & 63) === 63 && nowFn() - sliceStart >= sliceBudgetMs) {
          await yieldMacrotask();
          if (signal?.aborted) return emptyResult;
          sliceStart = nowFn();
        }
        if (matchedEntryIdxSet.has(i)) continue;
        const entry = entries[i];
        if (entry.id.startsWith('canon-scripture-')) continue;
        const doc =
          ENTRY_INDEX_CACHE.get(entry) ??
          (entry.verses.length > 0 ? getIndexedEntryDoc(entry) : getIndexedMetaOnlyDoc(entry));
        if (!docCoreIncludes(doc, stripped.stem)) continue;
        const scored = scoreEntryDocForStream(entry, doc, relaxedPlan, rawLower, canDeferVerseScan);
        if (scored) {
          matchedEntryIdxSet.add(i);
          pushPending(scored);
          dirtyHits++;
          foundStem = true;
          anySubstantiveHit = true;
        }
      }
      for (let ci = 0; ci < totalCanon; ci++) {
        if ((ci & 63) === 63 && nowFn() - sliceStart >= sliceBudgetMs) {
          await yieldMacrotask();
          if (signal?.aborted) return emptyResult;
          sliceStart = nowFn();
        }
        if (matchedCanonIdxSet.has(ci)) continue;
        const c = getIndexedCanonItem(effectiveCanon[ci]);
        if (!c.litTitle.includes(stripped.stem)) continue;
        const scored = scoreCanonItemForStream(c, relaxedPlan, rawLower, cbetaLabelZh);
        if (scored) {
          matchedCanonIdxSet.add(ci);
          pushPending(scored);
          dirtyHits++;
          foundStem = true;
          anySubstantiveHit = true;
        }
      }
      const stemTaishoAdded = collectColdTaishoForPlan(relaxedPlan);
      if (stemTaishoAdded > 0) {
        dirtyHits += stemTaishoAdded;
        foundStem = true;
        anySubstantiveHit = true;
      }
      if (foundStem) {
        activePlan = relaxedPlan;
        if (dirtyHits > 0) {
          if (!(await maybeEmit('scanning-corpus', true))) return emptyResult;
        }
      }
    }
  }

  // Pass C2: Phonetic & short-CJK prefix relaxation ONLY when 0 substantive literal hits were found
  if (!anySubstantiveHit && clusters.length === 0 && !hasTokenClusters && HAS_CJK_RE.test(trimmed)) {
    const parsedPhon = parseUserQueryPhonetic(trimmed);
    const tryPhoneticPass = async (pq: string, pTokens: string[]): Promise<boolean> => {
      const phonPlan: ResolvedQueryPlan = {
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
      let found = false;
      let sliceStart = nowFn();
      for (let i = 0; i < totalEntries; i++) {
        if ((i & 31) === 31 && nowFn() - sliceStart >= sliceBudgetMs) {
          await yieldMacrotask();
          if (signal?.aborted) return false;
          sliceStart = nowFn();
        }
        const entry = entries[i];
        if (entry.id.startsWith('canon-scripture-')) continue;
        const doc = entry.verses.length > 0 ? getIndexedEntryDoc(entry) : getIndexedMetaOnlyDoc(entry);
        const scored = scoreEntryDocForStream(entry, doc, phonPlan, rawLower, false);
        if (scored) {
          matchedEntryIdxSet.add(i);
          pushPending(scored);
          dirtyHits++;
          found = true;
          anySubstantiveHit = true;
        }
      }
      for (let ci = 0; ci < totalCanon; ci++) {
        if ((ci & 63) === 63 && nowFn() - sliceStart >= sliceBudgetMs) {
          await yieldMacrotask();
          if (signal?.aborted) return false;
          sliceStart = nowFn();
        }
        const c = getIndexedCanonItem(effectiveCanon[ci]);
        const scored = scoreCanonItemForStream(c, phonPlan, rawLower, cbetaLabelZh);
        if (scored) {
          matchedCanonIdxSet.add(ci);
          pushPending(scored);
          dirtyHits++;
          found = true;
          anySubstantiveHit = true;
        }
      }
      const phonTaishoAdded = collectColdTaishoForPlan(phonPlan);
      if (phonTaishoAdded > 0) {
        dirtyHits += phonTaishoAdded;
        found = true;
        anySubstantiveHit = true;
      }
      if (found) activePlan = phonPlan;
      return found;
    };

    if (parsedPhon.q) {
      await tryPhoneticPass(parsedPhon.q, parsedPhon.tokens);
      if (signal?.aborted) return emptyResult;
    }

    // Short CJK literal prefix relaxation (e.g. "大白伞盖神" -> "大白伞盖")
    if (!anySubstantiveHit && litTokens.length === 1 && Array.from(litQ).length <= 8) {
      for (const rq of relaxedCjkQueries(litQ)) {
        const rqPlan: ResolvedQueryPlan = {
          ...activePlan,
          relaxedLitStem: rq,
          relaxedSuffixKind: null,
          expandedTerms: [rq],
          highlightTerms: [rq],
        };
        let foundRq = false;
        let sliceStart = nowFn();
        for (let i = 0; i < totalEntries; i++) {
          if ((i & 63) === 63 && nowFn() - sliceStart >= sliceBudgetMs) {
            await yieldMacrotask();
            if (signal?.aborted) return emptyResult;
            sliceStart = nowFn();
          }
          const entry = entries[i];
          if (entry.id.startsWith('canon-scripture-')) continue;
          const doc =
            ENTRY_INDEX_CACHE.get(entry) ??
            (entry.verses.length > 0 ? getIndexedEntryDoc(entry) : getIndexedMetaOnlyDoc(entry));
          if (!docCoreIncludes(doc, rq)) continue;
          const scored = scoreEntryDocForStream(entry, doc, rqPlan, rawLower, canDeferVerseScan);
          if (scored) {
            matchedEntryIdxSet.add(i);
            pushPending(scored);
            dirtyHits++;
            foundRq = true;
            anySubstantiveHit = true;
          }
        }
        for (let ci = 0; ci < totalCanon; ci++) {
          if ((ci & 63) === 63 && nowFn() - sliceStart >= sliceBudgetMs) {
            await yieldMacrotask();
            if (signal?.aborted) return emptyResult;
            sliceStart = nowFn();
          }
          const c = getIndexedCanonItem(effectiveCanon[ci]);
          if (!c.litTitle.includes(rq)) continue;
          const scored = scoreCanonItemForStream(c, rqPlan, rawLower, cbetaLabelZh);
          if (scored) {
            matchedCanonIdxSet.add(ci);
            pushPending(scored);
            dirtyHits++;
            foundRq = true;
            anySubstantiveHit = true;
          }
        }
        const rqTaishoAdded = collectColdTaishoForPlan(rqPlan);
        if (rqTaishoAdded > 0) {
          dirtyHits += rqTaishoAdded;
          foundRq = true;
          anySubstantiveHit = true;
        }
        if (foundRq) {
          activePlan = rqPlan;
          break;
        }
      }
    }

    // Phonetic prefix relaxation last resort
    if (!anySubstantiveHit && parsedPhon.tokens.length <= 1 && parsedPhon.q) {
      for (const rq of relaxedCjkQueries(parsedPhon.q)) {
        const found = await tryPhoneticPass(rq, tokensOf(rq));
        if (signal?.aborted) return emptyResult;
        if (found) break;
      }
    }
  }

  // Merge note-only hits (always kept in literal mode just like `searchAllByDatabase`)
  if (activePlan.mode === 'literal' && noteOnlyPending.length > 0) {
    for (let i = 0; i < noteOnlyPending.length; i++) {
      const item = noteOnlyPending[i];
      if (!matchedEntryIdxSet.has(item.idx)) {
        matchedEntryIdxSet.add(item.idx);
        pushPending(item.hit);
      }
    }
  }

  if (signal?.aborted) return emptyResult;
  if (!(await preMaterializePendingInSlices(pendingByDb, limitPerDb, sliceBudgetMs, signal))) {
    return emptyResult;
  }
  const finalResult = buildStreamGroupedSnapshot(pendingByDb, limitPerDb, activePlan, true);
  onUpdate(finalResult, {
    phase: 'done',
    scannedEntries: totalEntries,
    totalEntries,
    scannedCanon: totalCanon,
    totalCanon,
    matchedDbs: finalResult.databaseCounts.length,
    totalDbs,
    isComplete: true,
  });

  // Schedule non-blocking idle warmup of BOTH corpus & CBETA inverted indexes so all future searches resolve in 1-5ms
  if (totalEntries >= INVERTED_INDEX_MIN_DOCS) {
    scheduleIdleSearchIndexWarmup(entries, 350);
  }
  if (totalCanon >= INVERTED_INDEX_MIN_DOCS) {
    scheduleIdleCanonSearchIndexWarmup(effectiveCanon, 250);
  }

  return finalResult;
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

  const corpusIdx = getOrBuildCorpusSearchIndex(entries);
  const plan = resolveQueryPlan(entries, trimmed, undefined, corpusIdx);
  if (!plan.q) return [];
  const candIds = getCandidateDocIdsForPlan(corpusIdx, plan);
  const out: ScopedEntryHit[] = [];

  const inspectDoc = (docIdx: number) => {
    const entry = entries[docIdx];
    if (entry.id.startsWith('canon-scripture-')) return;
    const kind = classifyDharaniEntryKind(entry);
    if (tab === 'dharani-sanskrit' && kind !== 'dharani-sanskrit') return;
    if (tab === 'dharani-phonetic' && kind !== 'dharani-phonetic') return;

    const buleiId = resolveEntryBulei(entry);
    if (buleiSet && buleiSet.size > 0 && !buleiSet.has(buleiId)) return;

    const doc = corpusIdx.docs[docIdx];
    const match = matchEntryAgainstPlan(entry, doc, plan);
    if (!match) return;

    const titleHay = plan.mode === 'literal' ? doc.litTitle : ensurePhonDoc(entry, doc).phonTitle;
    const titleMatch = matchesHay(titleHay, plan.q, plan.tokens);

    if (
      tab === 'sutra-title' &&
      !titleMatch &&
      match.clusterTier !== 'exact-id' &&
      match.clusterTier !== 'title' &&
      match.relaxedStemHit !== 'title'
    ) {
      return;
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
  };

  if (candIds !== null) {
    for (let i = 0; i < candIds.length; i++) inspectDoc(candIds[i]);
  } else {
    for (let i = 0; i < entries.length; i++) inspectDoc(i);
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

  const corpusIdx = getOrBuildCorpusSearchIndex(entries);
  const candIds = queryCorpusDirectFullCandidates(corpusIdx, litQ, tokens);
  const hits: DharaniNoteSearchHit[] = [];

  const checkDoc = (docIdx: number): boolean => {
    const entry = entries[docIdx];
    const doc = corpusIdx.docs[docIdx];
    if (!matchesDocFull(doc, litQ, tokens)) return false;
    const buleiId = resolveEntryBulei(entry);
    if (buleiSet && buleiSet.size > 0 && !buleiSet.has(buleiId)) return false;

    let matchedNote = '';
    let noteLabel = '';
    for (let vi = 0; vi < entry.verses.length; vi++) {
      const v = entry.verses[vi];
      if (v.tangNoteZh && matchesHay(normalizeIndexedLiteralText(v.tangNoteZh), litQ, tokens)) {
        matchedNote = `${v.classicalTranslitZh ? `${v.classicalTranslitZh} — ` : ''}夹注：${v.tangNoteZh}`;
        noteLabel = `第 ${v.index} 句原典夹注`;
        break;
      }
    }

    if (!matchedNote && entry.provenance.manuscriptNotesZh) {
      if (doc.litManuscriptNotes === undefined) {
        doc.litManuscriptNotes = normalizeIndexedLiteralText(entry.provenance.manuscriptNotesZh);
      }
      if (matchesHay(doc.litManuscriptNotes, litQ, tokens)) {
        matchedNote = entry.provenance.manuscriptNotesZh;
        noteLabel = '校勘题记';
      }
    }

    if (matchedNote) {
      hits.push({ entry, buleiId, noteSourceLabel: noteLabel, snippet: matchedNote });
      if (hits.length >= limit) return true;
    }
    return false;
  };

  if (candIds !== null) {
    for (let i = 0; i < candIds.length; i++) {
      if (checkDoc(candIds[i])) break;
    }
  } else {
    for (let i = 0; i < entries.length; i++) {
      if (checkDoc(i)) break;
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
  /**
   * Non-blocking typing mode for live browser autocomplete: when the 14k inverted index
   * has not warmed yet, returns instant (<7ms) metadata-only suggestions while scheduling
   * background idle index warmup instead of freezing keystrokes for 700ms–3,000ms.
   */
  fastColdFallback?: boolean;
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

  if (!trimmed) {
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
        : loadedCanonCatalogRaw
            .filter((c) => c.collection === 'T' && c.dharani === 0)
            .slice(0, 4)
            .map((c) => ({
              kind: 'canon-scripture' as const,
              canonItem: c,
              dbId: 'cbeta_canon' as const,
              dbLabelZh: 'CBETA 藏经',
              titleZh: `《${c.title}》`,
              taishoNo: c.id,
              matchTypeLabel: `CBETA 藏经 · ${c.id}`,
              snippetPrimary: `${c.byline || '藏经原典'} · 全文 ${(c.chars || 0).toLocaleString()} 字`,
              snippetSecondary: 'CBETA 藏经全文库',
            }));

    return (
      preferDharaniDb
        ? [...classicPicks, ...dbPicks, ...pureSutraPicks]
        : [...classicPicks, ...pureSutraPicks, ...dbPicks]
    ).slice(0, limit);
  }

  // Non-blocking fast autocomplete when corpus index is still cold
  if (
    options.fastColdFallback === true &&
    entries.length >= INVERTED_INDEX_MIN_DOCS &&
    !tryGetOrDeltaReuseCorpusIndex(entries)
  ) {
    scheduleIdleSearchIndexWarmup(entries, 120);
    const { q: litQ, tokens: litTokens, tokenAlts: litTokenAlts } = parseUserQueryLiteral(trimmed);
    if (!litQ) return [];
    const clusters = lookupCanonicalClustersForQuery(litQ);
    const rawLower = trimmed.toLowerCase();
    const fastPlan: ResolvedQueryPlan = {
      mode: 'literal',
      q: litQ,
      tokens: litTokens,
      tokenAlts: litTokenAlts,
      clusters,
      tokenClusters: [],
      hasTokenClusters: false,
      relaxedLitStem: null,
      relaxedSuffixKind: null,
      expandedTerms: [],
      highlightTerms: [],
    };
    const nowFn = typeof performance !== 'undefined' ? () => performance.now() : () => Date.now();
    const startTs = nowFn();
    const quickScored: Array<{ score: number; item: SearchSuggestionItem }> = [];
    const maxCollect = Math.max(limit * 3, 24);

    if (scope !== 'sutra' && scope !== 'sutra-text') {
      for (let i = 0; i < entries.length; i++) {
        if ((i & 63) === 63 && nowFn() - startTs >= 5.5) break;
        const entry = entries[i];
        if (entry.id.startsWith('canon-scripture-') || !matchesEntryInScope(entry, scope)) continue;
        const doc = getIndexedMetaOnlyDoc(entry);
        const match = matchEntryAgainstPlan(entry, doc, fastPlan);
        if (!match) continue;
        const titleHit = matchesHay(doc.litTitle, litQ, litTokens, litTokenAlts);
        let score = 40;
        if (doc.litTitle === litQ) score += 160;
        else if (doc.litTitle.startsWith(litQ)) score += 120;
        else if (titleHit) score += 90;
        if (match.clusterTier === 'exact-id') score += 160;
        else if (match.clusterTier === 'title') score += 100;
        if (doc.dbId === 'gretil_canon') score += 12;
        quickScored.push({ score, item: toCanonSuggestionItem(entry) });
        if (quickScored.length >= maxCollect) break;
      }
    }

    if (
      loadedCanonCatalogRaw.length > 0 &&
      scope !== 'dharani' &&
      scope !== 'dharani-sanskrit' &&
      scope !== 'dharani-phonetic'
    ) {
      const cStart = nowFn();
      for (let ci = 0; ci < loadedCanonCatalogRaw.length; ci++) {
        if ((ci & 63) === 63 && nowFn() - cStart >= 3.5) break;
        const rawItem = loadedCanonCatalogRaw[ci];
        const c = getIndexedCanonItem(rawItem);
        const match = matchCanonItemAgainstPlan(c, fastPlan, rawLower);
        if (!match) continue;
        let score = 36 + canonAuthorityBonus(c, litQ);
        if (c.normId === rawLower || c.shortAliases.includes(rawLower)) score += 200;
        else if (c.litTitle === litQ) score += 155;
        else if (c.litTitle.includes(litQ)) score += 92;
        if (match.clusterTier === 'exact-id') score += 140;
        else if (match.clusterTier === 'title') score += 80;
        if (preferDharaniDb) score -= 24;
        quickScored.push({
          score,
          item: {
            kind: 'canon-scripture',
            canonItem: rawItem,
            dbId: 'cbeta_canon',
            dbLabelZh: 'CBETA 藏经',
            titleZh: `《${rawItem.title}》`,
            taishoNo: rawItem.id,
            matchTypeLabel: `CBETA 藏经 · ${rawItem.id}`,
            snippetPrimary: `${rawItem.byline || '藏经原典'} · 全文 ${(rawItem.chars || 0).toLocaleString()} 字`,
            snippetSecondary: 'CBETA 藏经全文库',
          },
        });
        if (quickScored.length >= maxCollect * 2) break;
      }
    }

    quickScored.sort((a, b) => b.score - a.score);
    return quickScored.slice(0, limit).map((x) => x.item);
  }

  const corpusIdx = getOrBuildCorpusSearchIndex(entries);
  const sugCacheKey = `${globalSearchEpoch}\0${scope}\0${limit}\0${preferDharaniDb ? 1 : 0}\0${trimmed}`;
  const cachedSugs = corpusIdx.suggestionsCache.get(sugCacheKey);
  if (cachedSugs) return cachedSugs;

  const canonIdx =
    loadedCanonCatalogRaw.length > 0 ? getOrBuildCanonSearchIndex(loadedCanonCatalogRaw) : null;
  const plan = resolveQueryPlan(entries, trimmed, canonIdx, corpusIdx);
  const q = plan.q;
  const tokens = plan.tokens;

  if (!q) {
    corpusIdx.suggestionsCache.set(sugCacheKey, []);
    return [];
  }

  const rawLower = trimmed.toLowerCase();
  const unifiedScored: Array<{
    score: number;
    codeId: string;
    tier: number;
    build: () => SearchSuggestionItem;
  }> = [];

  // 1. Corpus entries via inverted candidate list
  if (scope !== 'sutra' && scope !== 'sutra-text') {
    const entryCand = getCandidateDocIdsForPlan(corpusIdx, plan);

    const scoreSuggestionDoc = (docIdx: number) => {
      const entry = entries[docIdx];
      if (entry.id.startsWith('canon-scripture-')) return;
      if (!matchesEntryInScope(entry, scope)) return;

      const doc = corpusIdx.docs[docIdx];
      const match = matchEntryAgainstPlan(entry, doc, plan);
      if (!match) return;

      const phon = plan.mode === 'phonetic' ? ensurePhonDoc(entry, doc) : null;
      const titleHay = phon ? phon.phonTitle : doc.litTitle;
      const dbHay = phon ? phon.phonDbAndNo : doc.litDbAndNo;
      const deityHay = phon ? phon.phonDeity : doc.litDeity;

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
        return;
      }

      const verseBlobHit =
        !titleMatch &&
        !dbOrNoMatch &&
        !deityMatch &&
        !match.clusterTier &&
        !match.relaxedStemHit &&
        !match.noteOnly &&
        entry.verses.length > 0 &&
        (plan.mode === 'literal' ? doc.litVerseBlob.length > 0 && matchesHay(doc.litVerseBlob, q, tokens, plan.tokenAlts) : true);

      const kind = classifyDharaniEntryKind(entry);
      let score = 20;
      if (match.noteOnly && !match.clusterTier && !match.relaxedStemHit) {
        score = doc.hasSubstantiveContent ? 14 : 6;
      } else {
        const directMultiTokenDbTitle =
          tokens.length > 1 && !titleMatch && matchesPairHay(dbHay, titleHay, q, tokens, plan.tokenAlts);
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
      const stubHint = entry.verses.length === 0 ? getCatalogStubHint(entry) : undefined;
      const effectiveVerseCount = getEffectiveEntryVerseCount(entry);
      if (!match.noteOnly || match.clusterTier || match.relaxedStemHit) {
        if (doc.contentChars >= 2000) score += 24;
        else if (doc.contentChars >= 800) score += 21;
        else if (doc.contentChars >= 400) score += 18;
        else if (doc.contentChars >= 120) score += 14;
        else if (doc.contentChars >= 40) score += 8;
        else if (doc.contentChars >= 20) score += 3;
        if (
          kind === 'dharani-sanskrit' ||
          stubHint?.hasSanskrit ||
          Boolean(entry.provenance.cbetaInterlinearTokens && entry.provenance.cbetaInterlinearTokens.length > 0)
        ) {
          score += 6;
        }
        if (doc.dbId === 'gretil_canon') score += 6;
      }

      const weakNoteOnly = match.noteOnly && !match.clusterTier && !match.relaxedStemHit;
      const emptyVersePointer = effectiveVerseCount === 0 && !exactCodeMatch;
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
    };

    if (entryCand !== null) {
      for (let i = 0; i < entryCand.length; i++) scoreSuggestionDoc(entryCand[i]);
    } else {
      for (let i = 0; i < entries.length; i++) scoreSuggestionDoc(i);
    }
  }

  // 2. CBETA Full Canon scriptures via inverted candidate list
  if (scope === 'all' || scope === 'sutra' || scope === 'sutra-text' || scope === 'sutra-title') {
    const canonItems = canonIdx ? canonIdx.items : getLoadedCanonCatalogIndex();
    const canonCand = getCandidateCanonIdxsForPlan(canonIdx, plan, rawLower);
    const scoreCanonSug = (ci: number) => {
      const c = canonItems[ci];
      const match = matchCanonItemAgainstPlan(c, plan, rawLower);
      if (!match) return;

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
      // Only treat as explicit canon-ID lookup when the user literally typed the CBETA ID/alias
      // (e.g. `T19n0945`, `T251`), NOT when a Chinese/Sanskrit keyword matched a concordance cluster.
      const explicitCanonId = c.normId === rawLower || c.shortAliases.includes(rawLower);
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
    };

    if (canonCand !== null) {
      for (let i = 0; i < canonCand.length; i++) scoreCanonSug(canonCand[i]);
    } else {
      for (let i = 0; i < canonItems.length; i++) scoreCanonSug(i);
    }
  }

  unifiedScored.sort(
    (a, b) =>
      (preferDharaniDb ? a.tier - b.tier : 0) ||
      b.score - a.score ||
      compareCodeIds(a.codeId, b.codeId)
  );

  const results: SearchSuggestionItem[] = [];
  const maxMainSlots = limit <= 12 ? limit : Math.max(12, limit - 6);
  for (let i = 0; i < unifiedScored.length && results.length < maxMainSlots; i++) {
    results.push(unifiedScored[i].build());
  }

  // 3. Specialized 12DB records (only if room remains; uses InvertedGramIndex + O(1) entry lookup!)
  if (results.length < limit && (scope === 'all' || scope === 'dharani' || scope === 'dharani-sanskrit') && loadedSpecialized12DbRecords.length > 0) {
    const existingTitles = new Set(results.map((r) => normalizeLiteralSearchText(r.titleZh)));
    const existingEntryIds = new Set(results.map((r) => r.entry?.id).filter((id): id is string => Boolean(id)));
    const specPhonFallback = plan.mode === 'literal' ? parseUserQueryPhonetic(trimmed) : null;
    const specAddedItems: SearchSuggestionItem[] = [];
    let added12Db = 0;

    // Gather lossless candidate indices from spec12 inverted index
    let specCand: PostingList | null = null;
    if (plan.mode === 'literal') {
      const litIdx = getSpec12LitGramIndex();
      const phonIdx = getSpec12PhonGramIndex();
      const c1 = litIdx ? litIdx.queryTokens(q, tokens, plan.tokenAlts) : null;
      const c2 = phonIdx && specPhonFallback?.q ? phonIdx.queryTokens(specPhonFallback.q, specPhonFallback.tokens) : [];
      if (c1 !== null && c2 !== null) {
        specCand = c1.length === 0 ? c2 : c2.length === 0 ? c1 : unionSortedLists([c1, c2]);
      }
    } else {
      const phonIdx = getSpec12PhonGramIndex();
      specCand = phonIdx ? phonIdx.queryTokens(q, tokens) : null;
    }

    const inspectSpecRec = (ri: number): boolean => {
      if (results.length + specAddedItems.length >= limit || added12Db >= 3) return true;
      const hit = loadedSpecialized12DbRecords[ri];
      if (hit.dbId === 'baseline') return false;
      if (scope === 'dharani-sanskrit' && !hit.sanskritIast) return false;
      const specHit =
        plan.mode === 'literal'
          ? hit.litHay
            ? matchesHay(hit.litHay, q, tokens, plan.tokenAlts)
            : Boolean(specPhonFallback?.q && matchesHay(hit.normHay, specPhonFallback.q, specPhonFallback.tokens))
          : matchesHay(hit.normHay, q, tokens);
      if (!specHit) return false;

      const normHitTitle = normalizeIndexedLiteralText(hit.title);
      if (existingTitles.has(normHitTitle)) return false;

      const dbMeta = DB_BADGE_MAP[hit.dbId] || {
        labelZh: `DB${hit.databaseNumber} · 国际梵典数据库`,
        tab: 'hub' as ActiveWorkspaceTab,
      };
      const dbGroupId = normalizeDatabaseGroupId(hit.dbId) || undefined;
      // Fast O(1) exact entryId / canonId lookup before narrow fallback
      let linkedEntry = corpusIdx.entryById.get(hit.id);
      if (!linkedEntry && hit.canonicalRefs) {
        for (let ci = 0; ci < hit.canonicalRefs.length; ci++) {
          const refLow = hit.canonicalRefs[ci].toLowerCase();
          const docIds = corpusIdx.canonIdToDocs.get(refLow);
          if (docIds && docIds.length > 0) {
            linkedEntry = entries[docIds[0]];
            break;
          }
        }
      }
      if (!linkedEntry) {
        linkedEntry = entries.find(
          (e) =>
            e.id.includes(hit.id) ||
            (hit.canonicalRefs && hit.canonicalRefs.some((ref) => e.taishoNo.includes(ref)))
        );
      }
      if (linkedEntry && existingEntryIds.has(linkedEntry.id)) return false;

      existingTitles.add(normHitTitle);
      if (linkedEntry) existingEntryIds.add(linkedEntry.id);

      specAddedItems.push({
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
      return results.length + specAddedItems.length >= limit || added12Db >= 3;
    };

    if (specCand !== null) {
      for (let i = 0; i < specCand.length; i++) {
        if (inspectSpecRec(specCand[i])) break;
      }
    } else {
      for (let i = 0; i < loadedSpecialized12DbRecords.length; i++) {
        if (inspectSpecRec(i)) break;
      }
    }

    if (specAddedItems.length > 0) {
      if (preferDharaniDb) {
        const firstCanonIdx = results.findIndex((r) => r.kind === 'canon-scripture');
        if (firstCanonIdx >= 0) {
          results.splice(firstCanonIdx, 0, ...specAddedItems);
        } else {
          results.push(...specAddedItems);
        }
      } else {
        results.push(...specAddedItems);
      }
    }
  }

  // 4. Taishō Mikkyō index hits (uses Taishō inverted index + cached taishoLitTitle + embedded mantra deep-jump!)
  if (
    loadedTaishoIndex.length > 0 &&
    (scope === 'all' ||
      scope === 'dharani' ||
      scope === 'dharani-phonetic' ||
      scope === 'sutra' ||
      scope === 'sutra-text' ||
      scope === 'sutra-title')
  ) {
    const existingCanonIds = new Set<string>();
    for (const r of results) {
      if (r.canonItem?.id) existingCanonIds.add(r.canonItem.id.toLowerCase());
    }
    const normTrimmedLit = normalizeLiteralSearchText(trimmed);

    // Narrow Taishō candidates via inverted index when no cluster expansion requires checking IDs separately
    let tsCand: PostingList | null = null;
    if (plan.mode === 'phonetic') {
      const tsPhonIdx = getTaishoPhonGramIndex();
      tsCand = tsPhonIdx ? tsPhonIdx.queryTokens(q, tokens) : null;
    } else if (plan.clusters.length === 0) {
      const tsLitIdx = getTaishoLitGramIndex();
      if (tsLitIdx) {
        const c1 = tsLitIdx.queryTokens(q, tokens, plan.tokenAlts);
        const c2 = plan.relaxedLitStem ? tsLitIdx.querySubstring(plan.relaxedLitStem) : [];
        if (c1 !== null && c2 !== null) {
          tsCand = c1.length === 0 ? c2 : c2.length === 0 ? c1 : unionSortedLists([c1, c2]);
        }
      }
    }

    const taishoHits: Array<{ titleHit: boolean; blockScore: number; item: SearchSuggestionItem }> = [];
    const inspectTaisho = (ti: number) => {
      const ts = loadedTaishoIndex[ti];
      const normId = ts.id.toLowerCase();
      if (existingCanonIds.has(normId)) return;
      if (!matchTaishoAgainstPlan(ts, plan)) return;
      const litTitle = taishoLitTitle(ts);
      const titleHit =
        litTitle.includes(normTrimmedLit) ||
        plan.clusters.some((cl) => Boolean(matchesClusterAgainstCanonItem(cl, { normId, litTitle })));
      const matchedBlocks = findMatchedTaishoMantraBlocks(ts, plan);
      const bestBlock = matchedBlocks[0];
      if ((scope === 'dharani' || scope === 'dharani-phonetic') && !bestBlock) return;

      const canonItem = buildTaishoCanonItem(ts);
      const totalMantras = Math.max(
        ts.dharaniBlockCount || 0,
        ts.blockTitles?.length || 0,
        canonItem.dharani || 0
      );
      const embeddedMantra: EmbeddedCanonMantraMeta | undefined = bestBlock
        ? {
            mantraOrdinal: bestBlock.ordinal,
            mantraLabelZh: bestBlock.mantraName,
            snippetTexts: bestBlock.snippetTexts,
            ...(totalMantras > 0 ? { totalMantras } : {}),
          }
        : undefined;
      const titleZh = bestBlock
        ? bestBlock.isNamed
          ? `${bestBlock.mantraName}（《${ts.titleZh}》）`
          : `《${ts.titleZh}》· ${bestBlock.mantraName}`
        : `【大正藏原典】${ts.titleZh}`;
      const ordLabel = bestBlock
        ? totalMantras > 1
          ? `第 ${bestBlock.ordinal}/${totalMantras} 咒`
          : `第 ${bestBlock.ordinal} 咒`
        : '';

      taishoHits.push({
        titleHit,
        blockScore: bestBlock ? bestBlock.score : 0,
        item: {
          kind: 'taisho-scripture',
          canonItem,
          taishoScriptureId: ts.id,
          ...(embeddedMantra ? { embeddedMantra } : {}),
          dbId: 'cbeta_canon',
          dbLabelZh: 'CBETA 大正藏',
          titleZh,
          taishoNo: `${ts.id} (${ts.vol})`,
          matchTypeLabel: bestBlock
            ? `经内真言 · ${ts.id} · ${ordLabel}`
            : `CBETA 大正藏 · ${ts.id}`,
          snippetPrimary: bestBlock
            ? `${ts.translator} · 点击直达全经咒语位置`
            : `译者：${ts.translator}`,
          snippetSecondary: bestBlock
            ? bestBlock.displaySnippet
            : ts.sampleDharanis[0]
              ? `原典咒句：${sliceCp(ts.sampleDharanis[0], 72)}`
              : `CBETA 经号 ${ts.id}.xml 原文全文`,
        },
      });
    };

    if (tsCand !== null) {
      for (let i = 0; i < tsCand.length; i++) inspectTaisho(tsCand[i]);
    } else {
      for (let i = 0; i < loadedTaishoIndex.length; i++) inspectTaisho(i);
    }

    if (taishoHits.length > 0) {
      taishoHits.sort(
        (a, b) => b.blockScore - a.blockScore || Number(b.titleHit) - Number(a.titleHit)
      );
      if (preferDharaniDb) {
        // In preview mode, never evict 梵音陀罗尼数据库 entries; CBETA 大正藏 hits only fill tail slots after them.
        let protectedPrefix = 0;
        for (let i = 0; i < results.length; i++) {
          if (results[i].kind !== 'canon-scripture' && results[i].kind !== 'taisho-scripture') {
            protectedPrefix = i + 1;
          }
        }
        const availableTail = Math.max(0, limit - protectedPrefix);
        if (availableTail > 0) {
          const maxTaisho = Math.min(taishoHits.length, availableTail, Math.max(2, Math.floor(limit / 4)));
          const headLen = Math.max(protectedPrefix, Math.min(results.length, limit - maxTaisho));
          const head = results.slice(0, headLen);
          const finalOut = [...head, ...taishoHits.slice(0, limit - head.length).map((h) => h.item)];
          corpusIdx.suggestionsCache.set(sugCacheKey, finalOut);
          return finalOut;
        }
      } else {
        const reserved = Math.min(taishoHits.length, Math.max(2, Math.floor(limit / 4)));
        const head = results.slice(0, Math.max(0, limit - reserved));
        const finalOut = [...head, ...taishoHits.slice(0, limit - head.length).map((h) => h.item)];
        corpusIdx.suggestionsCache.set(sugCacheKey, finalOut);
        return finalOut;
      }
    }
  }

  const finalResults = results.slice(0, limit);
  corpusIdx.suggestionsCache.set(sugCacheKey, finalResults);
  return finalResults;
}
