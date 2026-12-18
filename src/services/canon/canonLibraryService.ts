import type { CanonCatalogItem, CanonTextFile } from '../../core/canon/canonLibraryTypes';
import {
  resolveCanonItemBulei,
  type CbetaBuleiId,
} from '../../core/canon/cbetaBulei';
import type { DharaniEntry, DharaniVerse } from '../../types/kosaTypes';
import { HF_CORPUS_CDN_BASE } from '../corpus/cloudCorpusService';
import { fetchAndParseCbetaXmlLive } from '../cbeta/cbetaLiveService';
import {
  normalizeLiteralSearchText,
  normalizeSearchText,
  relaxedCjkQueries,
} from '../../core/search/searchEngine';
import {
  lookupCanonicalClustersForQuery,
  matchesClusterAgainstCanonItem,
  stripBuddhistGenreSuffix,
} from '../../core/search/canonicalConcordance';
import {
  buildWordGlossesFromIast,
  generateVerseChinesePhonetics,
} from '../../core/sanskrit/phoneticMapper';
import { translateSanskritVerse } from '../../core/sanskrit/sanskritLexicon';

import {
  idbGet,
  idbSet,
} from '../../core/corpus/idbCache';

export const CANON_CDN_BASE = HF_CORPUS_CDN_BASE.replace(/\/corpus$/, '/canon');
export const CANON_CHINA_MIRROR_BASE =
  'https://hf-mirror.com/bhrum108/sarva-dharani-kosa-tts/resolve/main/canon';
const BASES = ['/hf-cdn/canon', '/canon', CANON_CHINA_MIRROR_BASE, CANON_CDN_BASE];
const CANON_CACHE_NAME = 'sarva-canon-library-v3';
const CANON_IDB_PREFIX = 'canon:v3:';
let didPurgeLegacyCanonCache = false;

function isStaticHfSpaceHost(): boolean {
  try {
    return (
      typeof window !== 'undefined' &&
      typeof window.location?.hostname === 'string' &&
      /\.static\.hf\.space$/i.test(window.location.hostname)
    );
  } catch {
    return false;
  }
}

function getCanonBases(): readonly string[] {
  if (isStaticHfSpaceHost()) {
    return [CANON_CDN_BASE, CANON_CHINA_MIRROR_BASE, '/hf-cdn/canon', '/canon'];
  }
  return BASES;
}

export interface CanonFullTextHit {
  item: CanonCatalogItem;
  buleiId: CbetaBuleiId;
  snippet: string;
  hitCount?: number;
  /** True when the query literally appeared in the scripture text/title/sample, false for phonetic bucket fallback */
  isLiteral?: boolean;
}

interface CanonSearchBucketDoc {
  id: string;
  col: string;
  title: string;
  byline: string;
  dharani: number;
  norm: string;
  sample: string;
}

async function gunzipJson<T>(resp: Response): Promise<T> {
  const ct = (resp.headers.get('content-type') || '').toLowerCase();
  if (ct.includes('text/html') || ct.includes('application/xhtml')) {
    throw new Error('Received SPA HTML fallback instead of canon JSON/gzip');
  }
  const buf = new Uint8Array(await resp.arrayBuffer());
  if (buf.length < 2) throw new Error('Empty canon payload');
  if (!(buf[0] === 0x1f && buf[1] === 0x8b)) {
    const rawStr = new TextDecoder().decode(buf);
    if (/^<!doctype\s+html\b|^<html\b/i.test(rawStr.trimStart())) {
      throw new Error('HTML fallback');
    }
    return JSON.parse(rawStr) as T;
  }
  if (typeof DecompressionStream === 'undefined') {
    throw new Error('DecompressionStream("gzip") is unavailable in this environment');
  }
  const ds = new DecompressionStream('gzip');
  const stream = new Blob([buf]).stream().pipeThrough(ds);
  return JSON.parse(await new Response(stream).text()) as T;
}

async function fetchFromNetworkAndStore<T>(
  rel: string,
  cache: Cache | null,
  cacheReqPath: string,
  idbKey: string,
  noCache: boolean,
  explicitUrls?: readonly string[]
): Promise<T> {
  let lastErr: unknown;
  const candidateUrls = explicitUrls ?? getCanonBases().map((base) => `${base}/${rel}`);
  for (const targetUrl of candidateUrls) {
    const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timer = ctrl ? setTimeout(() => ctrl.abort(), 15_000) : null;
    try {
      const r = await fetch(targetUrl, {
        ...(noCache ? { cache: 'no-cache' as RequestCache } : {}),
        signal: ctrl?.signal,
      });
      if (!r.ok) {
        lastErr = new Error(`${r.status} ${targetUrl}`);
        continue;
      }
      let respForCache: Response | null = null;
      if (cache && typeof r.clone === 'function') {
        try {
          respForCache = r.clone();
        } catch {
          respForCache = null;
        }
      }
      const parsed = await gunzipJson<T>(r);
      if (cache && respForCache) {
        void cache.put(cacheReqPath, respForCache).catch(() => {
          // ignore quota error
        });
      }
      void idbSet(idbKey, parsed).catch(() => {});
      return parsed;
    } catch (e) {
      lastErr = e;
    } finally {
      if (timer !== null) clearTimeout(timer);
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error(String(lastErr));
}

async function fetchGz<T>(
  rel: string,
  options: {
    staleWhileRevalidate?: boolean;
    networkFirst?: boolean;
    explicitUrls?: readonly string[];
  } = {}
): Promise<T> {
  const { staleWhileRevalidate = false, networkFirst = false, explicitUrls } = options;
  const cacheReqPath = `/_canon_cache_v3/${rel}`;
  const idbKey = `${CANON_IDB_PREFIX}${rel}`;
  let cache: Cache | null = null;

  if (typeof caches !== 'undefined' && typeof window !== 'undefined') {
    try {
      if (!didPurgeLegacyCanonCache) {
        didPurgeLegacyCanonCache = true;
        caches.delete('sarva-canon-library-v2').catch(() => {});
      }
      cache = await caches.open(CANON_CACHE_NAME);
    } catch {
      cache = null;
    }
  }

  // Fast path: IndexedDB structured-clone cache (0ms gunzip, 0ms JSON.parse!)
  if (!networkFirst) {
    const idbHit = await idbGet<T>(idbKey);
    if (idbHit !== null) {
      if (staleWhileRevalidate) {
        void fetchFromNetworkAndStore<T>(rel, cache, cacheReqPath, idbKey, true, explicitUrls).catch(() => {});
      }
      return idbHit;
    }
    if (cache) {
      try {
        const hit = await cache.match(cacheReqPath);
        if (hit) {
          try {
            const parsed = await gunzipJson<T>(hit);
            void idbSet(idbKey, parsed).catch(() => {});
            if (staleWhileRevalidate) {
              void fetchFromNetworkAndStore<T>(rel, cache, cacheReqPath, idbKey, true, explicitUrls).catch(() => {});
            }
            return parsed;
          } catch {
            await cache.delete(cacheReqPath).catch(() => {});
          }
        }
      } catch {
        // ignore CacheStorage read error
      }
    }
  }

  try {
    return await fetchFromNetworkAndStore<T>(rel, cache, cacheReqPath, idbKey, networkFirst, explicitUrls);
  } catch (netErr) {
    if (networkFirst) {
      const idbFallback = await idbGet<T>(idbKey);
      if (idbFallback !== null) return idbFallback;
      if (cache) {
        try {
          const hit = await cache.match(cacheReqPath);
          if (hit) {
            return await gunzipJson<T>(hit);
          }
        } catch {
          // ignore offline cache failure
        }
      }
    }
    throw netErr;
  }
}

let catalogPromise: Promise<CanonCatalogItem[]> | null = null;
let resolvedCatalogSnapshot: CanonCatalogItem[] | null = null;

export function getLoadedCanonCatalogSnapshot(): CanonCatalogItem[] | null {
  return resolvedCatalogSnapshot;
}

export function loadCanonCatalog(): Promise<CanonCatalogItem[]> {
  // Static Cloudflare Pages asset `/corpus/canon-catalog.json.gz` costs 0 Worker invocations
  // and avoids hitting `/hf-cdn/canon/catalog.json.gz` on every page load.
  const catalogUrls = isStaticHfSpaceHost()
    ? [
        `${CANON_CDN_BASE}/catalog.json.gz`,
        `${CANON_CHINA_MIRROR_BASE}/catalog.json.gz`,
        '/corpus/canon-catalog.json.gz',
      ]
    : [
        '/corpus/canon-catalog.json.gz',
        ...getCanonBases().map((base) => `${base}/catalog.json.gz`),
      ];
  catalogPromise ??= fetchGz<CanonCatalogItem[]>('catalog.json.gz', {
    staleWhileRevalidate: false,
    explicitUrls: catalogUrls,
  })
    .then((cat) => {
      resolvedCatalogSnapshot = cat;
      return cat;
    })
    .catch((e) => {
      catalogPromise = null;
      throw e;
    });
  return catalogPromise;
}

const MAX_TEXT_CACHE_ENTRIES = 32;
const textCache = new Map<string, Promise<CanonTextFile>>();
const loadedTextsSync = new Map<string, CanonTextFile>();

function setBoundedCanonTextCache(id: string, p: Promise<CanonTextFile>): void {
  if (textCache.has(id)) {
    textCache.delete(id);
  }
  textCache.set(id, p);
  while (textCache.size > MAX_TEXT_CACHE_ENTRIES) {
    const oldest = textCache.keys().next().value;
    if (typeof oldest === 'string') {
      textCache.delete(oldest);
      loadedTextsSync.delete(oldest);
    } else {
      break;
    }
  }
}

export function loadCanonText(
  item: Pick<CanonCatalogItem, 'id' | 'collection'>
): Promise<CanonTextFile> {
  let p = textCache.get(item.id);
  if (p) {
    // Refresh LRU recency
    textCache.delete(item.id);
    textCache.set(item.id, p);
  }
  if (!p) {
    const col = item.collection || (item.id.match(/^[A-Z]+/) || ['T'])[0];
    p = fetchGz<CanonTextFile>(`cbeta/${col}/${item.id}.json.gz`)
      .catch(async () => {
        const vol = (item.id.match(/^([A-Z]{1,3}\d{2,3})n/) || ['', ''])[1];
        const rawUrl = `https://raw.githubusercontent.com/cbeta-org/xml-p5/master/${col}/${vol}/${item.id}.xml`;
        const live = await fetchAndParseCbetaXmlLive(item.id, vol, rawUrl);
        const KIND = { head: 'h', text: 't', dharani: 'd' } as const;
        return {
          id: item.id,
          collection: col,
          vol,
          title: live.titleZh,
          byline: live.translator,
          url: rawUrl,
          paragraphs: live.fullParagraphs.map((fp) => [KIND[fp.kind], fp.text] as [string, string]),
          dharani: live.dharaniBlocks.map((b) => ({
            title: b.blockTitleZh,
            text: b.text,
            ...(b.siddhamText ? { siddham: b.siddhamText } : {}),
            ...(b.iastText ? { iast: b.iastText } : {}),
          })),
        } satisfies CanonTextFile;
      })
      .then((t) => {
        if (loadedTextsSync.has(item.id)) loadedTextsSync.delete(item.id);
        loadedTextsSync.set(item.id, t);
        while (loadedTextsSync.size > MAX_TEXT_CACHE_ENTRIES) {
          const oldest = loadedTextsSync.keys().next().value;
          if (typeof oldest === 'string') loadedTextsSync.delete(oldest);
          else break;
        }
        return t;
      });
    p.catch(() => textCache.delete(item.id));
    setBoundedCanonTextCache(item.id, p);
  }
  return p;
}

export const CBETA_COLLECTION_ZH: Record<string, string> = {
  T: '大正新脩大藏經',
  X: '卍新纂續藏經',
  J: '嘉興大藏經',
  F: '房山石經',
  A: '趙城金藏',
  B: '大藏經補編',
  C: '中華大藏經',
  D: '國家圖書館善本佛典',
  G: '佛教大藏經',
  GA: '中國佛寺史志彙刊',
  GB: '中國佛寺志叢刊',
  I: '北朝佛教石刻拓片百品',
  K: '高麗大藏經',
  L: '乾隆大藏經',
  LC: '呂澂佛學著作集',
  M: '卍正藏經',
  N: '漢譯南傳大藏經',
  P: '永樂北藏',
  S: '宋藏遺珍',
  U: '洪武南藏',
  TX: '太虛大師全書',
  Y: '印順法師佛學著作集',
  ZS: '正史佛教資料類編',
  ZW: '藏外佛教文獻',
  CC: '中國禪宗典籍',
  YP: '演培法師全集',
};

interface CatalogNormEntry {
  normId: string;
  litTitle: string;
  litHay: string;
  rawCompact: string;
  readonly normHay: string;
  _rawHay: string;
  _normHay?: string;
}

const CATALOG_NORM_CACHE = new WeakMap<CanonCatalogItem, CatalogNormEntry>();

function getCatalogNorm(c: CanonCatalogItem): CatalogNormEntry {
  const hit = CATALOG_NORM_CACHE.get(c);
  if (hit) return hit;
  const normId = c.id.toLowerCase();
  const paddedNum = c.id.replace(/^[A-Z]+\d+n/i, '').toLowerCase();
  const shortNum = paddedNum.replace(/^0+/, '') || paddedNum;
  const colLower = (c.collection || '').toLowerCase();
  const shortAliasStr = colLower ? `${colLower}${paddedNum} ${colLower}${shortNum}` : '';
  const rawCompact = `${c.id}${shortAliasStr.replace(/\s+/g, '')}${shortNum}${c.title}${c.byline}`
    .replace(/\s+/g, '')
    .toLowerCase();
  const rawHay = `${c.id} ${shortAliasStr} ${shortNum} ${c.title} ${c.byline}`;
  const litTitle = normalizeLiteralSearchText(c.title);
  const litHay = normalizeLiteralSearchText(rawHay);
  const val: CatalogNormEntry = {
    normId,
    litTitle,
    litHay,
    rawCompact,
    _rawHay: rawHay,
    get normHay(): string {
      if (this._normHay === undefined) {
        this._normHay = normalizeSearchText(this._rawHay);
      }
      return this._normHay;
    },
  };
  CATALOG_NORM_CACHE.set(c, val);
  return val;
}

const HAS_CJK_RE = /[\u3400-\u9FFF\uF900-\uFAFF\u{20000}-\u{323AF}]/u;

export interface FilterCatalogOptions {
  collection?: string;
  dharaniOnly?: boolean;
  dharaniMode?: 'all' | 'with-dharani' | 'without-dharani';
  buleiId?: CbetaBuleiId | 'all';
  buleiSet?: Set<CbetaBuleiId>;
}

export function filterCatalog(
  items: CanonCatalogItem[],
  query: string,
  opts: FilterCatalogOptions = {}
): CanonCatalogItem[] {
  const mode = opts.dharaniMode ?? (opts.dharaniOnly ? 'with-dharani' : 'all');
  const trimmed = query.trim();
  const rawCompactQ = trimmed.replace(/\s+/g, '').toLowerCase();
  const litQ = trimmed ? normalizeLiteralSearchText(trimmed).replace(/\s+/g, ' ').trim() : '';

  const basePool = items.filter((c) => {
    if (opts.collection && c.collection !== opts.collection) return false;
    if (mode === 'with-dharani' && c.dharani <= 0) return false;
    if (mode === 'without-dharani' && c.dharani > 0) return false;
    if (opts.buleiId && opts.buleiId !== 'all') {
      if (resolveCanonItemBulei(c) !== opts.buleiId) return false;
    }
    if (opts.buleiSet && opts.buleiSet.size > 0) {
      if (!opts.buleiSet.has(resolveCanonItemBulei(c))) return false;
    }
    return true;
  });

  if (!trimmed) return basePool;

  if (litQ) {
    const litTokens = litQ.split(/\s+/).filter(Boolean);
    const clusters = lookupCanonicalClustersForQuery(litQ);

    if (clusters.length > 0) {
      const exactIdHits: CanonCatalogItem[] = [];
      const clusterTitleHits: CanonCatalogItem[] = [];
      const directLitHits: CanonCatalogItem[] = [];
      const seen = new Set<string>();

      for (const c of basePool) {
        const idx = getCatalogNorm(c);
        let tier: 'exact-id' | 'title' | null = null;
        for (let ci = 0; ci < clusters.length; ci++) {
          const t = matchesClusterAgainstCanonItem(clusters[ci], idx);
          if (t === 'exact-id') {
            tier = 'exact-id';
            break;
          }
          if (t === 'title') tier = 'title';
        }
        const isDirect =
          idx.rawCompact.includes(rawCompactQ) ||
          idx.litHay.includes(litQ) ||
          (litTokens.length > 1 && litTokens.every((tk) => idx.litHay.includes(tk)));

        if (tier === 'exact-id') {
          if (!seen.has(c.id)) {
            seen.add(c.id);
            exactIdHits.push(c);
          }
        } else if (tier === 'title') {
          if (!seen.has(c.id)) {
            seen.add(c.id);
            clusterTitleHits.push(c);
          }
        } else if (isDirect) {
          if (!seen.has(c.id)) {
            seen.add(c.id);
            directLitHits.push(c);
          }
        }
      }
      const combined = [...exactIdHits, ...clusterTitleHits, ...directLitHits];
      if (combined.length > 0) return combined;
    }

    const litMatched = basePool.filter((c) => {
      const idx = getCatalogNorm(c);
      if (idx.rawCompact.includes(rawCompactQ)) return true;
      if (idx.litHay.includes(litQ)) return true;
      return litTokens.length > 1 && litTokens.every((tk) => idx.litHay.includes(tk));
    });

    // Augment sparse/zero hits on generic Buddhist genre-suffix queries (e.g. "深沙大将咒" -> "深沙大将")
    if (litTokens.length === 1 && litMatched.length < 3) {
      const stripped = stripBuddhistGenreSuffix(litQ);
      if (stripped) {
        const seen = new Set(litMatched.map((c) => c.id));
        const stemMatched = basePool.filter(
          (c) => !seen.has(c.id) && getCatalogNorm(c).litTitle.includes(stripped.stem)
        );
        if (stemMatched.length > 0) {
          return [...litMatched, ...stemMatched];
        }
      }
    }

    if (litMatched.length > 0) return litMatched;

    // Short CJK literal prefix relaxation before phonetic fallback (avoids homophone false positives)
    if (litTokens.length === 1 && Array.from(litQ).length <= 8) {
      for (const rq of relaxedCjkQueries(litQ)) {
        const relaxedLit = basePool.filter((c) => getCatalogNorm(c).litTitle.includes(rq));
        if (relaxedLit.length > 0) return relaxedLit;
      }
    }
  }

  // Phonetic fallback is only meaningful when query contains CJK characters
  if (!HAS_CJK_RE.test(trimmed)) {
    return [];
  }

  const normQ = normalizeSearchText(trimmed).replace(/\s+/g, ' ').trim();
  for (const activeNormQ of [normQ, ...relaxedCjkQueries(normQ)]) {
    if (!activeNormQ) continue;
    const tokens = activeNormQ.split(/\s+/).filter(Boolean);
    const matched = basePool.filter((c) => {
      const idx = getCatalogNorm(c);
      if (idx.normHay.includes(activeNormQ)) return true;
      return tokens.length > 1 && tokens.every((tk) => idx.normHay.includes(tk));
    });
    if (matched.length > 0) return matched;
  }

  return [];
}

function hashGramToBucket(gram: string): number {
  let h = 2166136261;
  for (let i = 0; i < gram.length; i++) {
    h ^= gram.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0) % 64;
}

const bucketCache = new Map<string, Promise<CanonSearchBucketDoc[]>>();
const CATALOG_BY_ID_CACHE = new WeakMap<CanonCatalogItem[], Map<string, CanonCatalogItem>>();
const NORMALIZED_PARAGRAPHS_CACHE = new WeakMap<CanonTextFile, string[]>();
const BUCKET_DOC_LIT_CACHE = new WeakMap<CanonSearchBucketDoc, string>();

function getCatalogByIdMap(catalog: CanonCatalogItem[]): Map<string, CanonCatalogItem> {
  let map = CATALOG_BY_ID_CACHE.get(catalog);
  if (!map) {
    map = new Map<string, CanonCatalogItem>();
    for (let i = 0; i < catalog.length; i++) {
      map.set(catalog[i].id, catalog[i]);
    }
    CATALOG_BY_ID_CACHE.set(catalog, map);
  }
  return map;
}

function getNormalizedParagraphs(textFile: CanonTextFile): string[] {
  let arr = NORMALIZED_PARAGRAPHS_CACHE.get(textFile);
  if (!arr) {
    const paras = textFile.paragraphs;
    arr = new Array<string>(paras.length);
    for (let i = 0; i < paras.length; i++) {
      arr[i] = normalizeLiteralSearchText(paras[i][1]);
    }
    NORMALIZED_PARAGRAPHS_CACHE.set(textFile, arr);
  }
  return arr;
}

function getBucketDocLiteral(doc: CanonSearchBucketDoc): string {
  let lit = BUCKET_DOC_LIT_CACHE.get(doc);
  if (lit === undefined) {
    lit = normalizeLiteralSearchText(`${doc.title} ${doc.sample}`);
    BUCKET_DOC_LIT_CACHE.set(doc, lit);
  }
  return lit;
}

export async function searchCanonFullText(
  query: string,
  catalog: CanonCatalogItem[],
  limit = 60,
  buleiSet?: Set<CbetaBuleiId>
): Promise<CanonFullTextHit[]> {
  const trimmed = query.trim();
  if (trimmed.length < 2) return [];
  const rawTerms = trimmed.split(/\s+/).filter((t) => t.length > 0);
  const isMultiTerm = rawTerms.length > 1;
  const litTerms = rawTerms
    .map((t) => normalizeLiteralSearchText(t).replace(/\s+/g, ''))
    .filter(Boolean);
  const normTerms = rawTerms
    .map((t) => normalizeSearchText(t).replace(/\s+/g, ''))
    .filter(Boolean);
  const litQ = litTerms.join('');
  const normQ = normTerms.join('');
  if (!normQ) return [];

  const catalogById = getCatalogByIdMap(catalog);
  const hits: CanonFullTextHit[] = [];
  const seen = new Set<string>();

  for (const [id, textFile] of loadedTextsSync.entries()) {
    const catItem = catalogById.get(id);
    if (!catItem) continue;
    const buleiId = resolveCanonItemBulei(catItem);
    if (buleiSet && buleiSet.size > 0 && !buleiSet.has(buleiId)) continue;

    let hitCount = 0;
    let firstSnippet = '';
    const matchedTermsInDoc = new Set<number>();
    const normParas = getNormalizedParagraphs(textFile);
    for (let pi = 0; pi < textFile.paragraphs.length; pi++) {
      const pText = textFile.paragraphs[pi][1];
      const litP = normParas[pi];
      if (
        pText.includes(trimmed) ||
        (litQ && litP.includes(litQ)) ||
        (isMultiTerm && litTerms.every((tk) => litP.includes(tk)))
      ) {
        hitCount += 1;
        if (!firstSnippet) {
          const anchor = pText.includes(trimmed) ? trimmed : rawTerms[0];
          const idx = pText.indexOf(anchor);
          const start = idx >= 0 ? Math.max(0, idx - 34) : 0;
          firstSnippet = pText.slice(start, start + 140);
        }
      } else if (isMultiTerm) {
        for (let ti = 0; ti < litTerms.length; ti++) {
          if (litP.includes(litTerms[ti])) {
            matchedTermsInDoc.add(ti);
            if (!firstSnippet) {
              const idx = pText.indexOf(rawTerms[ti]);
              const start = idx >= 0 ? Math.max(0, idx - 34) : 0;
              firstSnippet = pText.slice(start, start + 140);
            }
          }
        }
      }
    }
    if (hitCount === 0 && isMultiTerm && matchedTermsInDoc.size === litTerms.length) {
      hitCount = 1;
    }
    if (hitCount > 0) {
      seen.add(id);
      hits.push({ item: catItem, buleiId, snippet: firstSnippet, hitCount, isLiteral: true });
    }
    if (hits.length >= limit) return hits;
  }

  // Pick bucket bigram from the longest multi-char term so multi-word queries locate matching docs cleanly
  const primaryNormTerm =
    normTerms.reduce((best, cur) => (cur.length > best.length ? cur : best), normTerms[0] || normQ);
  const chars = Array.from(primaryNormTerm);
  const gram = chars.length >= 2 ? chars[0] + chars[1] : chars[0];
  if (gram) {
    const hex = hashGramToBucket(gram).toString(16).padStart(2, '0');
    try {
      let bp = bucketCache.get(hex);
      if (!bp) {
        bp = fetchGz<CanonSearchBucketDoc[]>(`search-buckets/bucket-${hex}.json.gz`);
        bp.catch(() => bucketCache.delete(hex));
        bucketCache.set(hex, bp);
      }
      const docs = await bp;
      const literalBucketDocs: CanonFullTextHit[] = [];
      const fallbackBucketDocs: CanonFullTextHit[] = [];

      for (const d of docs) {
        if (seen.has(d.id)) continue;
        const matchesNorm = isMultiTerm
          ? normTerms.every((tk) => d.norm.includes(tk))
          : d.norm.includes(normQ);
        if (!matchesNorm) continue;
        const catItem =
          catalogById.get(d.id) || {
            id: d.id,
            collection: d.col,
            vol: (d.id.match(/^([A-Z]{1,3}\d{2,3})n/) || ['', ''])[1],
            title: d.title,
            byline: d.byline,
            chars: d.sample.length,
            dharani: d.dharani,
          };
        const buleiId = resolveCanonItemBulei(catItem);
        if (buleiSet && buleiSet.size > 0 && !buleiSet.has(buleiId)) continue;

        const litTitleSample = getBucketDocLiteral(d);
        const isLiteralHit = isMultiTerm
          ? litTerms.every((tk) => litTitleSample.includes(tk))
          : d.sample.includes(trimmed) ||
            d.title.includes(trimmed) ||
            (litQ.length > 0 && litTitleSample.includes(litQ));

        const entryHit: CanonFullTextHit = {
          item: catItem,
          buleiId,
          snippet: d.sample,
          hitCount: 1,
          isLiteral: isLiteralHit,
        };
        if (isLiteralHit) literalBucketDocs.push(entryHit);
        else fallbackBucketDocs.push(entryHit);
      }

      const chosen =
        literalBucketDocs.length > 0
          ? literalBucketDocs
          : fallbackBucketDocs.slice(0, Math.min(8, limit));
      for (const h of chosen) {
        if (hits.length >= limit) break;
        seen.add(h.item.id);
        hits.push(h);
      }
    } catch {
      // optional bucket shard
    }
  }

  return hits;
}

function splitCanonDharaniClauses(rawText: string): string[] {
  const cleaned = rawText.replace(/\s+/g, ' ').trim();
  if (!cleaned) return [];
  const parts = cleaned
    .split(/[。！？；;｜|]+/)
    .map((s) => s.trim())
    .filter((s) => s.length >= 2);
  if (parts.length > 0) return parts;
  return [cleaned];
}

export function buildReaderEntryFromCanonItem(
  item: CanonCatalogItem,
  canonText?: CanonTextFile | null,
  _existingEntries: DharaniEntry[] = []
): DharaniEntry {
  const colNameZh = CBETA_COLLECTION_ZH[item.collection] || item.collection;
  const vol = item.vol || (item.id.match(/^([A-Z]{1,3}\d{2,3})n/) || ['', item.collection])[1];
  const xmlUrl = `https://raw.githubusercontent.com/cbeta-org/xml-p5/master/${item.collection}/${vol}/${item.id}.xml`;
  const onlineUrl = `https://cbetaonline.dila.edu.tw/zh/${item.id}`;

  // Strictly preserve ONLY what exists in THIS CBETA XML file itself.
  // Never graft Sanskrit verses from external databases (GRETIL / curated) onto a Chinese sutra;
  // related Sanskrit dhāraṇīs are linked via Obsidian-style [[wiki-links]] in the reader instead!
  const verses: DharaniVerse[] = [];

  if (canonText && canonText.dharani.length > 0) {
    let globalIdx = 1;
    for (let bIdx = 0; bIdx < canonText.dharani.length; bIdx++) {
      const blk = canonText.dharani[bIdx];
      const clauses = splitCanonDharaniClauses(blk.text);
      const hasOrigIast = Boolean(blk.iast && blk.iast.trim());
      const hasOrigSiddham = Boolean(
        blk.siddham && /[\u{11580}-\u{115FF}]/u.test(blk.siddham)
      );
      const rawIastClauses = hasOrigIast
        ? blk.iast!.split(/\s*\|\|?\s*/).map((s) => s.trim()).filter(Boolean)
        : [];

      clauses.forEach((clauseZh, cIdx) => {
        const clauseHasDbIast =
          hasOrigIast && (rawIastClauses.length === clauses.length || clauses.length === 1);
        const matchedIast = clauseHasDbIast
          ? rawIastClauses.length === clauses.length
            ? rawIastClauses[cIdx]
            : blk.iast!.trim()
          : '';

        const phon = clauseHasDbIast ? generateVerseChinesePhonetics(matchedIast) : null;
        const sem = clauseHasDbIast ? translateSanskritVerse(matchedIast) : null;
        const vNo = globalIdx++;

        verses.push({
          id: `canon-${item.id}-b${bIdx + 1}-v${cIdx + 1}`,
          index: vNo,
          iast: matchedIast,
          ...(hasOrigSiddham && clauses.length === 1 ? { siddhamOriginal: blk.siddham!.trim() } : {}),
          classicalTranslitZh: clauseZh || phon?.classicalTranslitZh || '',
          modernPhoneticZh: phon ? phon.modernPhoneticZh : '',
          meaningZh: sem ? sem.meaningZh : '',
          meaningEn: sem ? sem.meaningEn : '',
          tangNoteZh: blk.title
            ? `${blk.title}（第 ${cIdx + 1}/${clauses.length} 句）`
            : `本经第 ${bIdx + 1} 段古汉咒语 · 第 ${cIdx + 1}/${clauses.length} 句`,
          words: clauseHasDbIast ? buildWordGlossesFromIast(matchedIast) : [],
          fieldSources: {
            siddham: hasOrigSiddham && clauses.length === 1 ? 'db-original' : 'derived-reference',
            devanagari: 'derived-reference',
            iast: clauseHasDbIast ? 'db-original' : 'derived-reference',
            modernPhoneticZh: 'derived-reference',
            classicalTranslitZh: 'db-original',
            ipa: 'derived-reference',
            prosody: 'derived-reference',
            meaningZh: 'derived-reference',
            meaningEn: 'derived-reference',
            words: 'derived-reference',
          },
        });
      });
    }
  }

  const hasDharani = verses.length > 0 || item.dharani > 0;

  return {
    id: `canon-scripture-${item.id}`,
    titleZh: `《${item.title}》`,
    titleSanskritIast: `${item.id} · ${colNameZh} (${vol})`,
    titleEnglish: `CBETA Canon ${item.id} (${colNameZh})`,
    categoryId: 'prajna-sutra-hrdaya',
    taishoNo: `${item.id} (${vol})`,
    translatorZh: item.byline || colNameZh,
    sutraSourceZh: `《${colNameZh}》${vol} 册《${item.title}》(${item.id})`,
    deityZh: hasDharani ? `${colNameZh}含咒经文原典` : `${colNameZh}经论原典`,
    bijaIast: undefined,
    meritsAndSummaryZh: hasDharani
      ? `收录自 CBETA《${colNameZh}》（经号 ${item.id}，${item.byline || '古译'}，全经共 ${item.chars.toLocaleString()} 字）。本经为古汉文原典（含 ${canonText?.dharani.length || item.dharani} 段古汉咒语），严格保持原典原貌；若他库收录对应梵文陀罗尼，将在咒语处自动提供双向链接跳转。`
      : `收录自 CBETA《${colNameZh}》（经号 ${item.id}，${item.byline || '古译'}，全经共 ${item.chars.toLocaleString()} 字）。本经为纯经论原典，直接呈现完整原典经文。`,
    recitationTipsZh: '',
    provenance: {
      sourceType: 'CBETA-XML-P5',
      databaseBadgeZh: `CBETA 藏经 · ${colNameZh} ${item.id}`,
      cbetaId: item.id,
      cbetaRawXmlUrl: xmlUrl,
      cbetaOnlineUrl: onlineUrl,
      editionCitation: `CBETA ${colNameZh} Vol. ${vol}, No. ${item.id}: ${item.title} (${item.byline || ''})`,
      manuscriptNotesZh: `CBETA XML-P5 藏经全文库原典直读（全文 ${item.chars.toLocaleString()} 字${hasDharani ? `，含古汉咒语 ${item.dharani} 段` : '，无陀罗尼纯经文'}）。`,
    },
    verses,
  };
}
