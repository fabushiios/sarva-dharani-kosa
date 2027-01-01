/**
 * src/services/canon/canonCatalogSearchService.ts
 *
 * Lightweight CBETA Canon Catalog Loader & Streaming Full-Text Search Service.
 * Deliberately decoupled from `sanskritLexicon` (466 KB), `phoneticMapper`, and
 * `cbetaLiveService` so Search views (`TheaterSearchResultsView`, `CbetaSearchResultsView`)
 * never pull in the heavy lexicon bundle on first search!
 */
import type { CanonCatalogItem, CanonTextFile } from '../../core/canon/canonLibraryTypes';
import {
  resolveCanonItemBulei,
  type CbetaBuleiId,
} from '../../core/canon/cbetaBulei';
import {
  normalizeLiteralSearchText,
  normalizeSearchText,
  relaxedCjkQueries,
  searchTaishoIndexCanonMatches,
  type EmbeddedCanonMantraMeta,
} from '../../core/search/searchEngine';
import {
  lookupCanonicalClustersForQuery,
  matchesClusterAgainstCanonItem,
  stripBuddhistGenreSuffix,
} from '../../core/search/canonicalConcordance';
import {
  idbGet,
  idbSet,
} from '../../core/corpus/idbCache';
import { edgeFetch } from '../../core/network/edgeOriginRouter';

export const CANON_CDN_BASE =
  'https://huggingface.co/bhrum108/sarva-dharani-kosa-tts/resolve/main/canon';
export const CANON_CHINA_MIRROR_BASE =
  'https://hf-mirror.com/bhrum108/sarva-dharani-kosa-tts/resolve/main/canon';

const BASES = ['/hf-cdn/canon', '/canon', CANON_CHINA_MIRROR_BASE, CANON_CDN_BASE];
const CANON_CACHE_NAME = 'sarva-canon-library-v3';
const CANON_IDB_PREFIX = 'canon:v3:';
let didPurgeLegacyCanonCache = false;

export function isStaticHfSpaceHost(): boolean {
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

export function getCanonBases(): readonly string[] {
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
  /** Exact embedded mantra location when matched via Taishō Mikkyō blockTitles / sampleDharanis */
  embeddedMantra?: EmbeddedCanonMantraMeta;
}

export interface SearchCanonFullTextOptions {
  signal?: AbortSignal;
  /** Optional streaming callback invoked with immediate in-memory hits before network bucket settles */
  onPartialHits?: (hits: CanonFullTextHit[]) => void;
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
    try {
      const r = await edgeFetch(
        targetUrl,
        noCache ? { cache: 'no-cache' as RequestCache } : undefined,
        { timeoutMs: 15_000 }
      );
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
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error(String(lastErr));
}

export async function fetchCanonGz<T>(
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
  catalogPromise ??= fetchCanonGz<CanonCatalogItem[]>('catalog.json.gz', {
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

const MAX_LOADED_TEXTS_SYNC = 32;
const loadedTextsSync = new Map<string, CanonTextFile>();

export function registerLoadedCanonTextForSearch(id: string, textFile: CanonTextFile): void {
  if (loadedTextsSync.has(id)) loadedTextsSync.delete(id);
  loadedTextsSync.set(id, textFile);
  while (loadedTextsSync.size > MAX_LOADED_TEXTS_SYNC) {
    const oldest = loadedTextsSync.keys().next().value;
    if (typeof oldest === 'string') loadedTextsSync.delete(oldest);
    else break;
  }
}

export function deleteLoadedCanonTextForSearch(id: string): void {
  loadedTextsSync.delete(id);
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

    // Also check Taishō Mikkyō embedded mantra blockTitles / sampleDharanis (614 sutras, 14,480 mantras)
    const taishoMatches = searchTaishoIndexCanonMatches(trimmed, basePool, 60);
    if (taishoMatches.length > 0) {
      const baseById = new Map<string, CanonCatalogItem>();
      for (let i = 0; i < basePool.length; i++) baseById.set(basePool[i].id, basePool[i]);
      const seen = new Set(litMatched.map((c) => c.id));
      const extraFromTaisho: CanonCatalogItem[] = [];
      for (let i = 0; i < taishoMatches.length; i++) {
        const tm = taishoMatches[i];
        if (!tm.isLiteral || seen.has(tm.id)) continue;
        const matchedItem = baseById.get(tm.id);
        if (matchedItem) {
          seen.add(tm.id);
          extraFromTaisho.push(matchedItem);
        }
      }
      if (extraFromTaisho.length > 0) {
        return [...litMatched, ...extraFromTaisho];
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

function yieldFrameSlice(): Promise<void> {
  if (typeof setTimeout === 'undefined') return Promise.resolve();
  return new Promise((resolve) => setTimeout(resolve, 0));
}

export async function searchCanonFullText(
  query: string,
  catalog: CanonCatalogItem[],
  limit = 60,
  buleiSet?: Set<CbetaBuleiId>,
  options?: SearchCanonFullTextOptions
): Promise<CanonFullTextHit[]> {
  const signal = options?.signal;
  const onPartialHits = options?.onPartialHits;
  const trimmed = query.trim();
  if (trimmed.length < 2 || signal?.aborted) return [];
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
    if (signal?.aborted) return hits;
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

  // Stream any already-loaded local scripture hits immediately before network bucket fetch
  if (hits.length > 0 && onPartialHits && !signal?.aborted) {
    onPartialHits(hits.slice());
  }

  // Pick bucket bigram from the longest multi-char term so multi-word queries locate matching docs cleanly
  const primaryNormTerm =
    normTerms.reduce((best, cur) => (cur.length > best.length ? cur : best), normTerms[0] || normQ);
  const chars = Array.from(primaryNormTerm);
  const gram = chars.length >= 2 ? chars[0] + chars[1] : chars[0];
  if (gram && !signal?.aborted) {
    const hex = hashGramToBucket(gram).toString(16).padStart(2, '0');
    try {
      let bp = bucketCache.get(hex);
      if (!bp) {
        bp = fetchCanonGz<CanonSearchBucketDoc[]>(`search-buckets/bucket-${hex}.json.gz`);
        bp.catch(() => bucketCache.delete(hex));
        bucketCache.set(hex, bp);
      }
      const docs = await bp;
      if (signal?.aborted) return hits;

      const literalBucketDocs: CanonFullTextHit[] = [];
      const fallbackBucketDocs: CanonFullTextHit[] = [];
      const nowFn = typeof performance !== 'undefined' ? () => performance.now() : () => Date.now();
      let sliceStart = nowFn();

      for (let i = 0; i < docs.length; i++) {
        if ((i & 63) === 63 && nowFn() - sliceStart >= 9) {
          await yieldFrameSlice();
          if (signal?.aborted) return hits;
          sliceStart = nowFn();
        }
        const d = docs[i];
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

  // Augment with Taishō Mikkyō embedded mantra blockTitles / sampleDharanis (recovers long sutras
  // whose mantras appear past the 2,400-char bucket prefix, e.g. T19n0961 有情决定成佛真言)
  if (!signal?.aborted && hits.length < limit) {
    const taishoMatches = searchTaishoIndexCanonMatches(trimmed, catalog, Math.min(40, limit));
    for (let i = 0; i < taishoMatches.length; i++) {
      if (hits.length >= limit) break;
      const tm = taishoMatches[i];
      if (!tm.isLiteral || seen.has(tm.id)) continue;
      const catItem = catalogById.get(tm.id) || tm.canonItem;
      const buleiId = resolveCanonItemBulei(catItem);
      if (buleiSet && buleiSet.size > 0 && !buleiSet.has(buleiId)) continue;
      seen.add(tm.id);
      hits.push({
        item: catItem,
        buleiId,
        snippet: tm.snippet,
        hitCount: 1,
        isLiteral: true,
        ...(tm.embeddedMantra ? { embeddedMantra: tm.embeddedMantra } : {}),
      });
    }
  }

  return hits;
}
