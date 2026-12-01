/**
 * src/services/corpus/meritsService.ts
 *
 * Lazy-loaded, Gzip-streamed loader for the dual-model extracted Buddhist Scripture & Dhāraṇī
 * Merits Index (`Qwen3.5-122B-A10B` + `MITRA-Qwen3.5-9B-IT`):
 * - `merits-catalog-patch.json.gz`: ultra-compact `{ [id]: { s, t, p } }` for instant
 *   rendering of the independent「功德利益」column across all 5,017 CBETA sutras & 3,618 dhāraṇīs.
 * - `merits-index-v1.json.gz`: full structured profiles with bullet points, practice conditions,
 *   verified verbatim quotes (`paraIndex`), and model provenance.
 */
import { HF_CORPUS_CDN_BASE } from './cloudCorpusService';

export const MERIT_TAGS = [
  '消业灭罪',
  '延寿愈病',
  '息灾护身',
  '增长福慧',
  '超度往生',
  '满愿成就',
  '伏魔除障',
  '开智证悟',
] as const;

export type MeritTag = (typeof MERIT_TAGS)[number];

export interface MeritCatalogPatchItem {
  /** Concise 15~38 char Chinese merit summary for the independent table column */
  s: string;
  /** Standardized Buddhist merit tags (up to 3) */
  t: string[];
  /** Provenance tier: curated-llm-refined | llm-grounded | llm-grounded-unverified | llm-canonical-knowledge */
  p: string;
}

export interface MeritEvidenceQuote {
  paraIndex?: number | null;
  quote: string;
  verified?: boolean;
  sourceRef?: string;
}

export interface ScriptureMeritProfile {
  hasMerits: boolean;
  shortSummaryZh: string;
  tags: string[];
  bulletPointsZh: string[];
  practiceConditionZh: string;
  evidenceQuotes: MeritEvidenceQuote[];
  provenance: string;
  modelUsed?: string;
}

export interface MeritsIndexPayload {
  version: string;
  models?: string[];
  model?: string;
  generatedAt: string;
  stats?: {
    totalProcessed: number;
    withMeritsCount: number;
    verifiedQuoteCount: number;
  };
  entries: Record<string, ScriptureMeritProfile>;
}

const MERITS_CACHE_BUCKET = 'sarva-dharani-merits-v1';

async function gunzipJson<T>(resp: Response): Promise<T> {
  const ct = (resp.headers.get('content-type') || '').toLowerCase();
  if (ct.includes('text/html')) {
    throw new Error('HTML fallback instead of merits JSON/gzip');
  }
  const buf = new Uint8Array(await resp.arrayBuffer());
  if (buf.length < 2) throw new Error('Empty merits payload');
  if (!(buf[0] === 0x1f && buf[1] === 0x8b)) {
    const rawStr = new TextDecoder().decode(buf);
    if (rawStr.trimStart().startsWith('<')) {
      throw new Error('HTML fallback');
    }
    return JSON.parse(rawStr) as T;
  }
  const ds = new DecompressionStream('gzip');
  const stream = new Blob([buf]).stream().pipeThrough(ds);
  return JSON.parse(await new Response(stream).text()) as T;
}

async function fetchMeritsShard<T>(filename: string): Promise<T | null> {
  const cacheKey = `/_merits_cache_v1/${filename}`;
  let cache: Cache | null = null;
  if (typeof caches !== 'undefined' && typeof window !== 'undefined') {
    try {
      cache = await caches.open(MERITS_CACHE_BUCKET);
      const hit = await cache.match(cacheKey);
      if (hit) {
        return await gunzipJson<T>(hit);
      }
    } catch {
      // ignore CacheStorage errors
    }
  }

  const urls = [`/corpus/${filename}`, `/hf-cdn/corpus/${filename}`, `${HF_CORPUS_CDN_BASE}/${filename}`];
  for (const url of urls) {
    try {
      const resp = await fetch(url);
      if (!resp.ok) continue;
      let cloneForCache: Response | null = null;
      if (cache && typeof resp.clone === 'function') {
        try {
          cloneForCache = resp.clone();
        } catch {
          cloneForCache = null;
        }
      }
      const parsed = await gunzipJson<T>(resp);
      if (cache && cloneForCache) {
        void cache.put(cacheKey, cloneForCache).catch(() => {});
      }
      return parsed;
    } catch {
      // try next mirror
    }
  }
  return null;
}

let patchPromise: Promise<Record<string, MeritCatalogPatchItem>> | null = null;
let fullIndexPromise: Promise<MeritsIndexPayload | null> | null = null;

export function loadMeritsCatalogPatch(): Promise<Record<string, MeritCatalogPatchItem>> {
  patchPromise ??= fetchMeritsShard<Record<string, MeritCatalogPatchItem>>('merits-catalog-patch.json.gz')
    .then((d) => d ?? {})
    .catch(() => ({}));
  return patchPromise;
}

export function loadMeritsFullIndex(): Promise<MeritsIndexPayload | null> {
  fullIndexPromise ??= fetchMeritsShard<MeritsIndexPayload>('merits-index-v1.json.gz').catch(() => null);
  return fullIndexPromise;
}

export function lookupCatalogMerit(
  patch: Record<string, MeritCatalogPatchItem>,
  id: string,
  cbetaId?: string
): MeritCatalogPatchItem | null {
  if (patch[id]) return patch[id];
  if (patch[`canon:${id}`]) return patch[`canon:${id}`];
  const stripped = id.replace(/^canon-scripture-/, '');
  if (patch[`canon:${stripped}`]) return patch[`canon:${stripped}`];
  if (cbetaId && patch[`canon:${cbetaId}`]) return patch[`canon:${cbetaId}`];
  return null;
}

export function lookupFullMerit(
  index: MeritsIndexPayload | null,
  id: string,
  cbetaId?: string
): ScriptureMeritProfile | null {
  if (!index?.entries) return null;
  const e = index.entries;
  if (e[id]) return e[id];
  if (e[`canon:${id}`]) return e[`canon:${id}`];
  const stripped = id.replace(/^canon-scripture-/, '');
  if (e[`canon:${stripped}`]) return e[`canon:${stripped}`];
  if (cbetaId && e[`canon:${cbetaId}`]) return e[`canon:${cbetaId}`];
  return null;
}

export function formatMeritProvenanceLabel(provenance?: string): string {
  switch (provenance) {
    case 'curated-llm-refined':
      return '精校原典提炼';
    case 'llm-grounded':
      return '原典核验提取';
    case 'llm-grounded-unverified':
      return '原典摘录归纳';
    case 'llm-canonical-knowledge':
      return '传统经载提要';
    default:
      return '原典标注';
  }
}
