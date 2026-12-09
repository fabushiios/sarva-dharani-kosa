/**
 * src/core/searchEngine.ts
 * Milestone 4 (Feature F15): Unified Multi-Script, Diacritic-Insensitive Search Engine
 * Across All 12 Databases + Baseline + Quadrilingual Glossary
 */

import type {
  CorpusScriptType,
  DatabaseId,
  UnifiedSearchHit,
  UnifiedSearchQueryOptions,
} from '../types/corpus';
import {
  BASELINE_CURATED_DHARANIS,
  CANONICAL_DATABASE_IDS,
  CBETA_AUTH_RECORDS,
  GRETIL_AUTH_RECORDS,
  UNIFIED_QUADRILINGUAL_GLOSSARY,
  resolveDatabaseId,
} from '../data/unifiedCorpusRegistry';
import {
  normalizeDiacritics,
  searchTier1Databases,
} from '../services/tier1CorpusService';
import { searchTier23Databases } from '../services/tier23CorpusService';
import {
  devanagariToSlp1,
  siddhamUnicodeToSlp1,
  slp1ToIast,
} from './transliterator';
import { foldCjkVariant } from './search/cjkFold';
import { CJK_VARIANT_GROUPS } from './search/generated/cjkVariantFold';
import { InvertedGramIndex, LruCache, unionSortedLists, type PostingList } from './search/invertedIndex';

// Common Simplified -> Traditional Buddhist mapping for expanding queries against Traditional-script DB1-DB12 corpora
const SIMP_TO_TRAD_COMMON: Record<string, string> = {
  观: '觀', 经: '經', 咒: '呪', 罗: '羅', 严: '嚴', 宝: '寶', 药: '藥', 师: '師',
  胜: '勝', 寿: '壽', 弥: '彌', 萨: '薩', 坛: '壇', 护: '護', 莲: '蓮', 证: '證',
  释: '釋', 准: '準', 毗: '毘', 万: '萬', 无: '無', 净: '淨', 圆: '圓', 广: '廣',
  灭: '滅', 龙: '龍', 轮: '輪', 灯: '燈', 禅: '禪', 语: '語', 录: '錄', 仪: '儀',
  轨: '軌', 华: '華', 盖: '蓋', 伞: '傘', 箧: '篋', 续: '續', 昙: '曇', 顶: '頂',
  圣: '聖', 众: '眾', 说: '說', 诸: '諸', 业: '業', 国: '國', 随: '隨', 头: '頭',
  马: '馬', 欢: '歡', 秽: '穢', 迹: '跡', 坚: '堅', 藏: '藏', 碍: '礙', 满: '滿',
  总: '總', 刚: '剛', 门: '門', 开: '開', 闻: '聞', 声: '聲', 义: '義', 诵: '誦',
  忏: '懺', 愿: '願', 济: '濟', 灾: '災', 难: '難', 离: '離', 恶: '惡', 狱: '獄',
  虚: '虛', 现: '現', 觉: '覺', 辩: '辯', 贤: '賢', 势: '勢', 际: '際', 达: '達',
};

let simpToTradMapLazy: Map<string, string> | null = null;
function getSimpToTradMap(): Map<string, string> {
  if (simpToTradMapLazy) return simpToTradMapLazy;
  const map = new Map<string, string>(Object.entries(SIMP_TO_TRAD_COMMON));
  const src = CJK_VARIANT_GROUPS;
  let i = 0;
  const len = src.length;
  while (i < len) {
    let lineEnd = src.indexOf('\n', i);
    if (lineEnd === -1) lineEnd = len;
    if (lineEnd - i === 2) {
      const k = src[i];
      if (!map.has(k)) map.set(k, src[i + 1]);
    }
    i = lineEnd + 1;
  }
  simpToTradMapLazy = map;
  return map;
}

function toTraditionalExpansion(text: string): string {
  if (!/[\u4E00-\u9FFF]/.test(text)) return text;
  const map = getSimpToTradMap();
  let out = '';
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    out += map.get(ch) ?? ch;
  }
  return out;
}

export interface EnrichedUnifiedSearchHit extends UnifiedSearchHit {
  dbId: DatabaseId | 'baseline';
  databaseId: DatabaseId | 'baseline';
}

export interface UnifiedSearchInputOptions extends Omit<UnifiedSearchQueryOptions, 'dbId'> {
  dbId?: DatabaseId | 'baseline' | string | number;
  script?: CorpusScriptType;
  limit?: number;
}

function toEnrichedHit(hit: UnifiedSearchHit): EnrichedUnifiedSearchHit {
  return {
    ...hit,
    dbId: hit.sourceDb,
    databaseId: hit.sourceDb,
  };
}

/**
 * Expands a query across scripts (Devanāgarī → IAST, Siddhaṃ → IAST, Simplified ↔ Traditional CJK,
 * and quadrilingual glossary terms like 般若 / shes rab ↔ prajñā) for cross-script retrieval.
 */
function expandCrossScriptQueries(rawQuery: string): string[] {
  const queries = new Set<string>([rawQuery]);
  const foldedZh = foldCjkVariant(rawQuery);
  if (foldedZh && foldedZh !== rawQuery) {
    queries.add(foldedZh);
  }
  const tradZh = toTraditionalExpansion(foldedZh);
  if (tradZh && tradZh !== rawQuery) {
    queries.add(tradZh);
  }
  const norm = normalizeDiacritics(rawQuery);

  // Devanāgarī range U+0900..U+097F
  if (/[\u0900-\u097F]/.test(rawQuery)) {
    const iast = slp1ToIast(devanagariToSlp1(rawQuery)).trim();
    if (iast && iast.length >= 2) {
      queries.add(iast);
    }
  }

  // Siddhaṃ Unicode range U+11580..U+115FF
  if (/[\u{11580}-\u{115FF}]/u.test(rawQuery)) {
    const iast = slp1ToIast(siddhamUnicodeToSlp1(rawQuery)).trim();
    if (iast && iast.length >= 2) {
      queries.add(iast);
    }
  }

  // Cross-script canonical equivalence for key quadrilingual terms
  if (rawQuery === 'प्रज्ञा' || rawQuery === '般若' || norm === 'shes rab' || norm === 'prajna') {
    queries.add('prajñā');
  }
  if (rawQuery === 'धारणी' || foldedZh === '陀罗尼' || foldedZh === '总持' || norm === 'gzungs') {
    queries.add('dhāraṇī');
  }
  if (norm === 'svaha') {
    queries.add('娑嚩');
    queries.add('薩婆訶');
  }
  if (norm.includes('avalokitesvara')) {
    queries.add('觀自在');
    queries.add('觀世音');
  }
  if (norm.includes('usnisavijaya')) {
    queries.add('尊勝');
  }

  return Array.from(queries);
}

interface BaselineIndexedDoc {
  isGlossary: boolean;
  sourceDb: DatabaseId | 'baseline';
  foldedLower: string;
  foldedNorm: string;
  hit: EnrichedUnifiedSearchHit;
}

interface BaselineSearchIndex {
  docs: BaselineIndexedDoc[];
  gramIndex: InvertedGramIndex;
}

let baselineIndexLazy: BaselineSearchIndex | null = null;

function getBaselineSearchIndex(): BaselineSearchIndex {
  if (baselineIndexLazy) return baselineIndexLazy;
  const docs: BaselineIndexedDoc[] = [];

  for (const g of UNIFIED_QUADRILINGUAL_GLOSSARY) {
    const combined = [
      g.sanskritIast,
      g.tibetanWylie,
      g.tibetanUnicode,
      g.chinese,
      g.siddhamUnicode,
      g.english,
      g.definition,
      g.sourceRef,
    ]
      .filter(Boolean)
      .join(' ');
    const dbNum = g.sourceDb === 'db2_taisho_ext' ? 2 : g.sourceDb === 'db4_84000' ? 4 : 8;
    docs.push({
      isGlossary: true,
      sourceDb: g.sourceDb,
      foldedLower: foldCjkVariant(combined.toLowerCase()),
      foldedNorm: foldCjkVariant(normalizeDiacritics(combined)),
      hit: {
        id: `glossary_${g.id}`,
        sourceDb: g.sourceDb,
        dbId: g.sourceDb,
        databaseId: g.sourceDb,
        databaseNumber: dbNum,
        title: `Quadrilingual Glossary: ${g.sanskritIast} → ${g.english}`,
        subtitle: `BO: ${g.tibetanWylie || ''} | ZH: ${g.chinese || ''} [${g.sourceRef}]`,
        matchedField: 'quadrilingualGlossary',
        snippet: `SA: ${g.sanskritIast} | BO: ${g.tibetanWylie || ''} (${g.tibetanUnicode || ''}) | ZH: ${g.chinese || ''} | EN: ${g.english} — ${g.definition || ''}`.trim(),
        sanskritIast: g.sanskritIast,
        siddhamUnicode: g.siddhamUnicode,
        chineseText: g.chinese,
        tibetanText: g.tibetanWylie || g.tibetanUnicode,
        canonicalRefs: [g.sourceRef],
        sourceUrl: 'https://polyglotta.uio.no/index.php?page=fulltext&view=fulltext&vid=263',
      },
    });
  }

  for (const d of BASELINE_CURATED_DHARANIS) {
    const verseText = d.verses.map((v) => `${v.iast} ${v.tangChinese} ${v.meaningZh} ${v.meaningEn}`).join(' ');
    const combined = `${d.id} ${d.titleZh} ${d.shortTitleZh} ${d.titleSanskrit} ${d.titleEn} ${d.taishoId} ${d.deity} ${verseText}`;
    docs.push({
      isGlossary: false,
      sourceDb: 'baseline',
      foldedLower: foldCjkVariant(combined.toLowerCase()),
      foldedNorm: foldCjkVariant(normalizeDiacritics(combined)),
      hit: {
        id: `baseline_dharani_${d.id}`,
        sourceDb: 'baseline',
        dbId: 'baseline',
        databaseId: 'baseline',
        databaseNumber: 0,
        title: `${d.titleZh} (${d.titleSanskrit} · ${d.taishoId})`,
        subtitle: `${d.translator} · ${d.deity}`,
        matchedField: 'baselineCuratedDharani',
        snippet: `${d.verses[0]?.iast || ''} | ${d.verses[0]?.tangChinese || ''}`.trim(),
        sanskritIast: d.verses[0]?.iast,
        siddhamUnicode: d.verses[0]?.siddham,
        chineseText: d.verses[0]?.tangChinese,
        canonicalRefs: [d.taishoId, ...(d.authoritativeSource.crossRefs?.tohokuIds || [])],
        sourceUrl: d.authoritativeSource.cbetaRawUrl || 'https://cbetaonline.dila.edu.tw',
      },
    });
  }

  for (const cb of CBETA_AUTH_RECORDS) {
    const combined = `${cb.taishoId} ${cb.title} ${cb.translator} ${cb.dharaniBlocks.map((b) => `${b.iastReconstruction} ${b.chineseText}`).join(' ')}`;
    const firstBlock = cb.dharaniBlocks[0];
    docs.push({
      isGlossary: false,
      sourceDb: 'baseline',
      foldedLower: foldCjkVariant(combined.toLowerCase()),
      foldedNorm: foldCjkVariant(normalizeDiacritics(combined)),
      hit: {
        id: `baseline_cbeta_${cb.taishoId}`,
        sourceDb: 'baseline',
        dbId: 'baseline',
        databaseId: 'baseline',
        databaseNumber: 0,
        title: `${cb.title} (${cb.taishoId})`,
        subtitle: `${cb.translator} · ${cb.ttAlignmentsCount} <cb:tt> pairs`,
        matchedField: 'cbetaAuthRecord',
        snippet: firstBlock ? `${firstBlock.iastReconstruction} | ${firstBlock.chineseText}` : cb.title,
        sanskritIast: firstBlock?.iastReconstruction,
        siddhamUnicode: firstBlock?.siddhamUnicodeText,
        chineseText: firstBlock?.chineseText,
        canonicalRefs: [cb.taishoId],
        sourceUrl: cb.sourceUrl,
      },
    });
  }

  for (const gr of GRETIL_AUTH_RECORDS) {
    const combined = `${gr.id} ${gr.filename} ${gr.titleSanskrit} ${gr.extractedMantras.join(' ')} ${gr.fullTextExcerpt}`;
    docs.push({
      isGlossary: false,
      sourceDb: 'baseline',
      foldedLower: foldCjkVariant(combined.toLowerCase()),
      foldedNorm: foldCjkVariant(normalizeDiacritics(combined)),
      hit: {
        id: `baseline_gretil_${gr.id}`,
        sourceDb: 'baseline',
        dbId: 'baseline',
        databaseId: 'baseline',
        databaseNumber: 0,
        title: `${gr.titleSanskrit} (${gr.filename})`,
        subtitle: gr.editionCitation,
        matchedField: 'gretilAuthRecord',
        snippet: gr.extractedMantras[0] || gr.fullTextExcerpt,
        sanskritIast: gr.extractedMantras[0] || gr.fullTextExcerpt,
        canonicalRefs: [gr.filename, gr.id],
        sourceUrl: gr.sourceUrl,
      },
    });
  }

  const gramIndex = new InvertedGramIndex(docs.length, 400, 350);
  for (let i = 0; i < docs.length; i++) {
    gramIndex.addText(i, docs[i].foldedNorm, true);
    if (docs[i].foldedLower !== docs[i].foldedNorm) {
      gramIndex.addText(i, docs[i].foldedLower, true);
    }
  }
  gramIndex.finalize();
  baselineIndexLazy = { docs, gramIndex };
  return baselineIndexLazy;
}

function searchBaselineAndGlossary(
  rawQuery: string,
  normQuery: string,
  targetDb: DatabaseId | 'baseline' | null
): EnrichedUnifiedSearchHit[] {
  const idx = getBaselineSearchIndex();
  const foldedQ = foldCjkVariant(rawQuery.toLowerCase());
  const foldedNormQ = foldCjkVariant(normQuery);

  let cand: PostingList | null = null;
  const c1 = idx.gramIndex.querySubstring(foldedQ);
  const c2 = foldedNormQ.length >= 2 && foldedNormQ !== foldedQ ? idx.gramIndex.querySubstring(foldedNormQ) : [];
  if (c1 !== null && c2 !== null) {
    cand = c1.length === 0 ? c2 : c2.length === 0 ? c1 : unionSortedLists([c1, c2]);
  }

  const hits: EnrichedUnifiedSearchHit[] = [];
  const checkDoc = (i: number) => {
    const doc = idx.docs[i];
    if (targetDb === 'baseline') {
      if (doc.isGlossary) return;
    } else if (targetDb) {
      if (!doc.isGlossary || doc.sourceDb !== targetDb) return;
    }
    if (
      doc.foldedLower.includes(foldedQ) ||
      (foldedNormQ.length >= 2 && doc.foldedNorm.includes(foldedNormQ))
    ) {
      hits.push(doc.hit);
    }
  };

  if (cand !== null) {
    for (let i = 0; i < cand.length; i++) checkDoc(cand[i]);
  } else {
    for (let i = 0; i < idx.docs.length; i++) checkDoc(i);
  }
  return hits;
}

const TIER1_DB_SET = new Set<string>([
  'db1_fangshan',
  'db2_taisho_ext',
  'db3_dsbc_gretil',
  'db4_84000',
  'db5_buddhanexus',
  'db6_sarit',
]);

const unifiedSearchLru = new LruCache<string, EnrichedUnifiedSearchHit[]>(256);

/**
 * Searches across all 12 databases + baseline + quadrilingual glossary with
 * cross-script expansion, diacritic-insensitive matching, and strict `--db` isolation.
 */
export function searchAllDatabases(
  query: string,
  options?: UnifiedSearchInputOptions
): EnrichedUnifiedSearchHit[] {
  const rawQuery = String(query ?? '').trim();
  if (!rawQuery) return [];

  const limit = options?.limit ?? 60;
  let targetDb: DatabaseId | 'baseline' | null = null;

  if (options?.dbId !== undefined && options?.dbId !== null && String(options.dbId).trim() !== '') {
    const rawDb = String(options.dbId).trim();
    if (rawDb.toLowerCase() === 'baseline') {
      targetDb = 'baseline';
    } else {
      const resolved = resolveDatabaseId(rawDb);
      if (!resolved) {
        return [];
      }
      targetDb = resolved;
    }
  }

  const cacheKey = `${targetDb || 'all'}\0${limit}\0${rawQuery}`;
  const cached = unifiedSearchLru.get(cacheKey);
  if (cached) return cached;

  const expandedQueries = expandCrossScriptQueries(rawQuery);
  const seenIds = new Set<string>();
  const finalHits: EnrichedUnifiedSearchHit[] = [];

  const pushUnique = (hit: EnrichedUnifiedSearchHit) => {
    const key = `${hit.dbId}::${hit.id}`;
    if (!seenIds.has(key) && finalHits.length < limit) {
      seenIds.add(key);
      finalHits.push(hit);
    }
  };

  // Case 1: Strict single-database scoped search (--db specified)
  if (targetDb && targetDb !== 'baseline') {
    const isTier1 = TIER1_DB_SET.has(targetDb);
    for (const q of expandedQueries) {
      const dbHits = isTier1
        ? searchTier1Databases(q, { dbId: targetDb, limit })
        : searchTier23Databases(q, { dbId: targetDb, limit });
      for (const h of dbHits) {
        pushUnique({
          ...h,
          sourceDb: targetDb,
          dbId: targetDb,
          databaseId: targetDb,
        });
      }
    }
    unifiedSearchLru.set(cacheKey, finalHits);
    return finalHits;
  }

  if (targetDb === 'baseline') {
    for (const q of expandedQueries) {
      const bHits = searchBaselineAndGlossary(q, normalizeDiacritics(q), 'baseline');
      for (const h of bHits) {
        if (h.dbId === 'baseline') pushUnique(h);
      }
    }
    unifiedSearchLru.set(cacheKey, finalHits);
    return finalHits;
  }

  // Case 2: Unfiltered search across all 12 databases + baseline + quadrilingual glossary
  const perDbCap = Math.max(2, Math.floor(limit / 13));
  const overflowHits: EnrichedUnifiedSearchHit[] = [];

  for (const q of expandedQueries) {
    const normQ = normalizeDiacritics(q);

    const glossAndBase = searchBaselineAndGlossary(q, normQ, null);
    for (const gh of glossAndBase.slice(0, 4)) {
      pushUnique(gh);
    }
    for (const gh of glossAndBase.slice(4)) {
      overflowHits.push(gh);
    }

    for (const dbId of CANONICAL_DATABASE_IDS) {
      const isTier1 = TIER1_DB_SET.has(dbId);
      const fetchLimit = Math.max(perDbCap, Math.ceil(limit / 6));
      const dbHits = isTier1
        ? searchTier1Databases(q, { dbId, limit: fetchLimit })
        : searchTier23Databases(q, { dbId, limit: fetchLimit });
      for (const h of dbHits.slice(0, perDbCap)) {
        pushUnique(toEnrichedHit(h));
      }
      for (const h of dbHits.slice(perDbCap)) {
        overflowHits.push(toEnrichedHit(h));
      }
    }
  }

  for (const h of overflowHits) {
    if (finalHits.length >= limit) break;
    pushUnique(h);
  }

  unifiedSearchLru.set(cacheKey, finalHits);
  return finalHits;
}

/**
 * Structured wrapper around `searchAllDatabases` returning query telemetry and matched DB list.
 */
export function searchUnifiedCorpus(
  query: string,
  options?: UnifiedSearchInputOptions
) {
  const rawQuery = String(query ?? '').trim();
  const hits = searchAllDatabases(rawQuery, options);
  const databasesMatched = Array.from(new Set(hits.map((h) => h.dbId)));

  return {
    query: rawQuery,
    normalizedQuery: normalizeDiacritics(rawQuery),
    dbFilter: options?.dbId ? String(options.dbId) : null,
    count: hits.length,
    totalHits: hits.length,
    databasesMatched,
    results: hits,
    hits,
  };
}
