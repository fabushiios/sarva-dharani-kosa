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

export const CANON_CDN_BASE = HF_CORPUS_CDN_BASE.replace(/\/corpus$/, '/canon');
const CANON_CACHE_NAME = 'sarva-canon-library-v3';
const MAX_TEXT_CACHE = 32;
const MAX_BUCKET_CACHE = 24;
let didPurgeLegacyCanonCache = false;
let canonHfProxyUnavailable = false;

function isStaticHfSpaceHost(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof window.location?.hostname === 'string' &&
    /\.static\.hf\.space$/i.test(window.location.hostname)
  );
}

function getCanonBases(): string[] {
  if (canonHfProxyUnavailable || isStaticHfSpaceHost()) {
    return ['/canon', CANON_CDN_BASE];
  }
  return ['/hf-cdn/canon', '/canon', CANON_CDN_BASE];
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
  if (ct.includes('text/html')) {
    throw new Error('Received SPA HTML fallback instead of canon JSON/gzip');
  }
  if (
    resp.body &&
    typeof resp.body.getReader === 'function' &&
    typeof DecompressionStream !== 'undefined'
  ) {
    const reader = resp.body.getReader();
    const first = await reader.read();
    if (first.done || !first.value || first.value.byteLength === 0) {
      throw new Error('Empty canon payload');
    }
    let head = first.value;
    if (head.byteLength === 1) {
      const second = await reader.read();
      if (second.done || !second.value) throw new Error('Empty canon payload');
      const merged = new Uint8Array(1 + second.value.byteLength);
      merged[0] = head[0];
      merged.set(second.value, 1);
      head = merged;
    }
    const isGz = head[0] === 0x1f && head[1] === 0x8b;
    const replayStream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(head);
      },
      async pull(controller) {
        const next = await reader.read();
        if (next.done) controller.close();
        else if (next.value) controller.enqueue(next.value);
      },
      cancel(reason) {
        return reader.cancel(reason);
      },
    });
    if (isGz) {
      const ds = new DecompressionStream('gzip');
      return (await new Response(replayStream.pipeThrough(ds)).json()) as T;
    }
    const rawStr = await new Response(replayStream).text();
    if (rawStr.trimStart().startsWith('<!DOCTYPE') || rawStr.trimStart().startsWith('<html')) {
      throw new Error('HTML fallback');
    }
    return JSON.parse(rawStr) as T;
  }

  const buf = new Uint8Array(await resp.arrayBuffer());
  if (buf.length < 2) throw new Error('Empty canon payload');
  if (!(buf[0] === 0x1f && buf[1] === 0x8b)) {
    const rawStr = new TextDecoder().decode(buf);
    if (rawStr.trimStart().startsWith('<!DOCTYPE') || rawStr.trimStart().startsWith('<html')) {
      throw new Error('HTML fallback');
    }
    return JSON.parse(rawStr) as T;
  }
  const ds = new DecompressionStream('gzip');
  const stream = new Blob([buf]).stream().pipeThrough(ds);
  return JSON.parse(await new Response(stream).text()) as T;
}

async function fetchGz<T>(rel: string): Promise<T> {
  const cacheReqPath = `/_canon_cache_v3/${rel}`;
  let cache: Cache | null = null;
  if (typeof caches !== 'undefined' && typeof window !== 'undefined') {
    try {
      if (!didPurgeLegacyCanonCache) {
        didPurgeLegacyCanonCache = true;
        caches.delete('sarva-canon-library-v2').catch(() => {});
      }
      cache = await caches.open(CANON_CACHE_NAME);
      const hit = await cache.match(cacheReqPath);
      if (hit) {
        return await gunzipJson<T>(hit);
      }
    } catch {
      // ignore CacheStorage error
    }
  }

  let lastErr: unknown;
  for (const base of getCanonBases()) {
    const isHfProxy = base === '/hf-cdn/canon';
    try {
      const r = await fetch(`${base}/${rel}`);
      if (!r.ok) {
        if (isHfProxy && r.status === 404) canonHfProxyUnavailable = true;
        lastErr = new Error(`${r.status} ${base}/${rel}`);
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
      return parsed;
    } catch (e) {
      if (isHfProxy && e instanceof Error && e.message.includes('HTML')) {
        canonHfProxyUnavailable = true;
      }
      lastErr = e;
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error(String(lastErr));
}

let catalogPromise: Promise<CanonCatalogItem[]> | null = null;
let resolvedCatalogSnapshot: CanonCatalogItem[] | null = null;

export function getLoadedCanonCatalogSnapshot(): CanonCatalogItem[] | null {
  return resolvedCatalogSnapshot;
}

export function loadCanonCatalog(): Promise<CanonCatalogItem[]> {
  catalogPromise ??= fetchGz<CanonCatalogItem[]>('catalog.json.gz')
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

const textCache = new Map<string, Promise<CanonTextFile>>();
const loadedTextsSync = new Map<string, CanonTextFile>();

export function loadCanonText(
  item: Pick<CanonCatalogItem, 'id' | 'collection'>
): Promise<CanonTextFile> {
  let p = textCache.get(item.id);
  if (p) {
    textCache.delete(item.id);
    textCache.set(item.id, p);
    return p;
  }
  const col = item.collection || (item.id.match(/^[A-Z]+/) || ['T'])[0];
  p = fetchGz<CanonTextFile>(`cbeta/${col}/${item.id}.json.gz`)
    .catch(async () => {
      const vol = (item.id.match(/^([A-Z]{1,2}\d{2,3})n/) || ['', ''])[1];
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
      if (loadedTextsSync.size >= MAX_TEXT_CACHE) {
        const oldest = loadedTextsSync.keys().next().value;
        if (oldest !== undefined) loadedTextsSync.delete(oldest);
      }
      loadedTextsSync.set(item.id, t);
      return t;
    });
  p.catch(() => textCache.delete(item.id));
  if (textCache.size >= MAX_TEXT_CACHE) {
    const oldest = textCache.keys().next().value;
    if (oldest !== undefined) textCache.delete(oldest);
  }
  textCache.set(item.id, p);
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

interface CatalogNormRecord {
  normId: string;
  litTitle: string;
  litHay: string;
  rawCompact: string;
  rawForPhon: string;
  normHay?: string;
}

const CATALOG_NORM_CACHE = new WeakMap<CanonCatalogItem, CatalogNormRecord>();

function getCatalogNorm(c: CanonCatalogItem): CatalogNormRecord {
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
  const rawForPhon = `${c.id} ${shortAliasStr} ${shortNum} ${c.title} ${c.byline}`;
  const litTitle = normalizeLiteralSearchText(c.title);
  const litHay = normalizeLiteralSearchText(rawForPhon);
  const val: CatalogNormRecord = { normId, litTitle, litHay, rawCompact, rawForPhon };
  CATALOG_NORM_CACHE.set(c, val);
  return val;
}

function getCatalogPhonHay(rec: CatalogNormRecord): string {
  if (rec.normHay === undefined) {
    rec.normHay = normalizeSearchText(rec.rawForPhon);
  }
  return rec.normHay;
}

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

  const needsBaseFilter = Boolean(
    opts.collection ||
      mode !== 'all' ||
      (opts.buleiId && opts.buleiId !== 'all') ||
      (opts.buleiSet && opts.buleiSet.size > 0)
  );
  const basePool = needsBaseFilter
    ? items.filter((c) => {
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
      })
    : items;

  if (!trimmed) return basePool;

  const rawCompactQ = trimmed.replace(/\s+/g, '').toLowerCase();
  const litQ = normalizeLiteralSearchText(trimmed).replace(/\s+/g, ' ').trim();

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

    if (litTokens.length === 1 && Array.from(litQ).length <= 8) {
      for (const rq of relaxedCjkQueries(litQ)) {
        const relaxedLit = basePool.filter((c) => getCatalogNorm(c).litTitle.includes(rq));
        if (relaxedLit.length > 0) return relaxedLit;
      }
    }
  }

  // Lazy phonetic fallback ONLY when literal search produced 0 hits!
  const normQ = normalizeSearchText(trimmed).replace(/\s+/g, ' ').trim();
  for (const activeNormQ of [normQ, ...relaxedCjkQueries(normQ)]) {
    if (!activeNormQ) continue;
    const tokens = activeNormQ.split(/\s+/).filter(Boolean);
    const matched = basePool.filter((c) => {
      const phonHay = getCatalogPhonHay(getCatalogNorm(c));
      if (phonHay.includes(activeNormQ)) return true;
      return tokens.length > 1 && tokens.every((tk) => phonHay.includes(tk));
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
void MAX_BUCKET_CACHE;

export async function searchCanonFullText(
  query: string,
  catalog: CanonCatalogItem[],
  limit = 60,
  buleiSet?: Set<CbetaBuleiId>
): Promise<CanonFullTextHit[]> {
  const trimmed = query.trim();
  if (trimmed.length < 2) return [];
  const litQ = normalizeLiteralSearchText(trimmed).replace(/\s+/g, '');
  const normQ = normalizeSearchText(trimmed).replace(/\s+/g, '');
  if (!normQ) return [];

  const catalogById = new Map(catalog.map((c) => [c.id, c]));
  const hits: CanonFullTextHit[] = [];
  const seen = new Set<string>();

  for (const [id, textFile] of loadedTextsSync.entries()) {
    const catItem = catalogById.get(id);
    if (!catItem) continue;
    const buleiId = resolveCanonItemBulei(catItem);
    if (buleiSet && buleiSet.size > 0 && !buleiSet.has(buleiId)) continue;

    let hitCount = 0;
    let firstSnippet = '';
    for (const [, pText] of textFile.paragraphs) {
      if (pText.includes(trimmed) || (litQ && normalizeLiteralSearchText(pText).includes(litQ))) {
        hitCount += 1;
        if (!firstSnippet) {
          const idx = pText.indexOf(trimmed);
          const start = idx >= 0 ? Math.max(0, idx - 34) : 0;
          firstSnippet = pText.slice(start, start + 140);
        }
      }
    }
    if (hitCount > 0) {
      seen.add(id);
      hits.push({ item: catItem, buleiId, snippet: firstSnippet, hitCount, isLiteral: true });
    }
    if (hits.length >= limit) return hits;
  }

  const chars = Array.from(normQ);
  const gram = chars.length >= 2 ? chars[0] + chars[1] : chars[0];
  if (gram) {
    const hex = hashGramToBucket(gram).toString(16).padStart(2, '0');
    try {
      let bp = bucketCache.get(hex);
      if (bp) {
        bucketCache.delete(hex);
        bucketCache.set(hex, bp);
      } else {
        bp = fetchGz<CanonSearchBucketDoc[]>(`search-buckets/bucket-${hex}.json.gz`);
        bp.catch(() => bucketCache.delete(hex));
        if (bucketCache.size >= MAX_BUCKET_CACHE) {
          const oldest = bucketCache.keys().next().value;
          if (oldest !== undefined) bucketCache.delete(oldest);
        }
        bucketCache.set(hex, bp);
      }
      const docs = await bp;
      const literalBucketDocs: CanonFullTextHit[] = [];
      const fallbackBucketDocs: CanonFullTextHit[] = [];

      for (const d of docs) {
        if (seen.has(d.id)) continue;
        if (!d.norm.includes(normQ)) continue;
        const catItem =
          catalogById.get(d.id) || {
            id: d.id,
            collection: d.col,
            vol: (d.id.match(/^([A-Z]{1,2}\d{2,3})n/) || ['', ''])[1],
            title: d.title,
            byline: d.byline,
            chars: d.sample.length,
            dharani: d.dharani,
          };
        const buleiId = resolveCanonItemBulei(catItem);
        if (buleiSet && buleiSet.size > 0 && !buleiSet.has(buleiId)) continue;

        const isLiteralHit =
          d.sample.includes(trimmed) ||
          d.title.includes(trimmed) ||
          (litQ.length > 0 && normalizeLiteralSearchText(`${d.title} ${d.sample}`).includes(litQ));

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

      const chosen = literalBucketDocs.length > 0 ? literalBucketDocs : fallbackBucketDocs.slice(0, Math.min(8, limit));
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
  const vol = item.vol || (item.id.match(/^([A-Z]{1,2}\d{2,3})n/) || ['', item.collection])[1];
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
