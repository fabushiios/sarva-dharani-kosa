/**
 * src/services/corpus/meritsService.ts
 *
 * Lazy-loaded, Gzip-streamed loader for the authoritative Buddhist Scripture & Dhāraṇī
 * Merits Index (`MERIT-SPEC v2.0`, with non-poisoning fallback to v1 during rollout):
 * - `merits-catalog-patch.json.gz`: ultra-compact `{ [id]: { s, t, p } }` (or `{ version, entries }`)
 *   for instant rendering of the independent「功德利益」column across CBETA & curated entries.
 * - `merits-index-v2.json.gz`: full structured profiles with multi-quote verified verbatim
 *   `evidenceQuotes[]` (`paraIndex`, `sourceRef`, `sourceLang`, `archetype`, `sectionHeading`),
 *   bullet points, and model provenance.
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

export type MeritArchetype =
  | 'DIRECT_ANUSAMSA'
  | 'ENUMERATED_LIST'
  | 'COMPARATIVE_MERIT'
  | 'PROTECTION_VOW'
  | 'CONTACT_EFFICACY'
  | 'BODHISATTVA_VOW_BENEFIT'
  | 'PRAISE_EXCELLENCE'
  | 'RARITY_EXHORTATION'
  | 'TRANSFORMATION_SPIRITUAL';

export const MERIT_TARGET_OBJECTS = [
  'SUTRA',
  'DHARANI',
  'BUDDHA_NAME',
  'PRACTICE_OFFERING',
  'RELIC_IMAGE',
  'GENERAL_DHARMA',
] as const;

export type MeritTargetObject = (typeof MERIT_TARGET_OBJECTS)[number];

export interface MeritObjectSummary {
  /** Human-readable Chinese label (e.g. "赞叹经典", "赞叹陀罗尼", "称念名号") */
  labelZh: string;
  /** Specific object names cited in this scripture (e.g. ["僧伽吒法义"]) */
  targetNamesZh: string[];
  /** Concise Chinese summary of the merits/praise attributed to this object */
  summaryZh: string;
  /** Number of verified evidence quotes attributed to this object */
  quoteCount: number;
}

export type MeritSourceLang = 'lzh' | 'sa-Latn' | 'bo' | 'en';

export type MeritProvenance =
  | 'llm-grounded'
  | 'llm-grounded-unverified'
  | 'curated-llm-refined'
  | 'llm-canonical-knowledge'
  | 'rule-non-merit-genre'
  | 'none';

export interface MeritCatalogPatchItem {
  /** Concise 15~38 char Chinese merit summary for the independent table column */
  s: string;
  /** Standardized Buddhist merit tags (up to 3) */
  t: string[];
  /** Provenance tier: curated-llm-refined | llm-grounded | llm-grounded-unverified | llm-canonical-knowledge | rule-non-merit-genre | none */
  p: string;
}

export interface MeritEvidenceQuote {
  paraIndex?: number | null;
  quote: string;
  verified?: boolean;
  sourceRef?: string;
  sourceLang?: MeritSourceLang;
  archetype?: MeritArchetype;
  /** MERIT-SPEC v3.0 object disambiguation (classic sutra vs dharani vs buddha-name vs offering vs relic/image) */
  targetObject?: MeritTargetObject;
  /** MERIT-SPEC v3.0 concrete Chinese object name (e.g. "僧伽吒法义", "大随求陀罗尼", "药师如来名号") */
  targetNameZh?: string;
  sectionHeading?: string;
}

export interface ScriptureMeritProfile {
  hasMerits: boolean;
  /** Contract 1 v2/v3 canonical concise Chinese merit summary */
  summaryZh?: string;
  /** v1 alias (populated symmetrically by normalizeMeritProfile) */
  shortSummaryZh?: string;
  tags: string[];
  bulletPointsZh: string[];
  practiceConditionZh?: string;
  /** MERIT-SPEC v3.0 per-object grouped merit/praise overview */
  meritsByObject?: Partial<Record<MeritTargetObject, MeritObjectSummary>>;
  evidenceQuotes: MeritEvidenceQuote[];
  /** Optional lossless alias pointer to a canonical entry sharing identical evidenceQuotes */
  quotesAliasOf?: string;
  provenance: MeritProvenance | string;
  /** Contract 1 v2/v3 model identifier */
  model?: string;
  /** v1 alias (populated symmetrically by normalizeMeritProfile) */
  modelUsed?: string;
  specVersion?: '2.0' | '3.0' | '4.0';
}

export interface MeritsIndexPayload {
  version: string;
  specVersion?: '2.0' | '3.0' | '4.0';
  models?: string[];
  model?: string;
  generatedAt: string;
  stats?: {
    totalProcessed: number;
    withMeritsCount: number;
    verifiedQuoteCount: number;
    v3UpgradedEntries?: number;
    v4UpgradedEntries?: number;
    quotesAliasMirrors?: number;
    quotesByTargetObject?: Partial<Record<MeritTargetObject, number>>;
  };
  entries: Record<string, ScriptureMeritProfile>;
}

export const MERITS_INDEX_V2_FILENAME = 'merits-index-v2.json.gz';
export const MERITS_INDEX_V1_FILENAME = 'merits-index-v1.json.gz';
export const MERITS_CATALOG_PATCH_FILENAME = 'merits-catalog-patch.json.gz';
export const MERITS_CACHE_BUCKET = 'sarva-dharani-merits-v4';
export const LEGACY_MERITS_CACHE_BUCKETS = [
  'sarva-dharani-merits-v1',
  'sarva-dharani-merits-v2',
  'sarva-dharani-merits-v3',
] as const;

const MERITS_CACHE_KEY_PREFIX = '/_merits_cache_v4/';

let didPurgeLegacyCache = false;
let patchPromise: Promise<Record<string, MeritCatalogPatchItem>> | null = null;
let fullIndexPromise: Promise<MeritsIndexPayload | null> | null = null;

function getCacheStorage(): CacheStorage | null {
  if (typeof caches !== 'undefined') {
    return caches;
  }
  if (typeof window !== 'undefined' && 'caches' in window && window.caches) {
    return window.caches;
  }
  return null;
}

const DANGEROUS_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}

function isValidCatalogPatchItem(value: unknown): value is MeritCatalogPatchItem {
  if (!isPlainObject(value)) return false;
  return (
    typeof value.s === 'string' &&
    Array.isArray(value.t) &&
    value.t.every((tag) => typeof tag === 'string')
  );
}

function isValidCatalogPatchPayload(parsed: unknown): boolean {
  if (!isPlainObject(parsed)) return false;
  if (Object.prototype.hasOwnProperty.call(parsed, 'entries')) {
    if (isValidCatalogPatchItem(parsed.entries)) {
      return true;
    }
    if (!isPlainObject(parsed.entries)) {
      return false;
    }
    const entryPairs = Object.entries(parsed.entries);
    return (
      entryPairs.length === 0 ||
      entryPairs.some(([k, v]) => !DANGEROUS_KEYS.has(k) && isValidCatalogPatchItem(v))
    );
  }
  const pairs = Object.entries(parsed);
  return (
    pairs.length === 0 ||
    pairs.some(([k, v]) => !DANGEROUS_KEYS.has(k) && isValidCatalogPatchItem(v))
  );
}

/**
 * Proactively delete obsolete v1 merits CacheStorage buckets so Staging/browser users
 * never receive stale v1 payloads after upgrading to MERIT-SPEC v2.0.
 */
export async function purgeLegacyMeritsCaches(): Promise<void> {
  if (didPurgeLegacyCache) return;
  const storage = getCacheStorage();
  if (!storage || typeof storage.delete !== 'function') return;
  didPurgeLegacyCache = true;
  try {
    await Promise.all(
      LEGACY_MERITS_CACHE_BUCKETS.map((bucket) => {
        try {
          return Promise.resolve(storage.delete(bucket)).catch(() => false);
        } catch {
          return Promise.resolve(false);
        }
      })
    );
  } catch {
    // ignore CacheStorage deletion errors in restricted/private browser contexts
  }
}

/**
 * Normalize a v1 or Contract 1 v2 `ScriptureMeritProfile` so both `summaryZh`/`shortSummaryZh`
 * and `model`/`modelUsed` aliases are consistently available to UI consumers.
 */
export function normalizeMeritProfile(raw: ScriptureMeritProfile): ScriptureMeritProfile {
  const summary =
    (typeof raw.summaryZh === 'string' && raw.summaryZh.trim()) ||
    (typeof raw.shortSummaryZh === 'string' && raw.shortSummaryZh.trim()) ||
    '';
  const model =
    (typeof raw.model === 'string' && raw.model.trim()) ||
    (typeof raw.modelUsed === 'string' && raw.modelUsed.trim()) ||
    undefined;
  const normalized: ScriptureMeritProfile = {
    ...raw,
    hasMerits: Boolean(raw.hasMerits),
    summaryZh: summary,
    shortSummaryZh: summary,
    tags: Array.isArray(raw.tags) ? raw.tags : [],
    bulletPointsZh: Array.isArray(raw.bulletPointsZh) ? raw.bulletPointsZh : [],
    practiceConditionZh: typeof raw.practiceConditionZh === 'string' ? raw.practiceConditionZh : '',
    evidenceQuotes: Array.isArray(raw.evidenceQuotes) ? raw.evidenceQuotes : [],
    provenance: raw.provenance || 'none',
    ...(raw.specVersion ? { specVersion: raw.specVersion } : {}),
  };
  if (model) {
    normalized.model = model;
    normalized.modelUsed = model;
  } else {
    delete normalized.model;
    delete normalized.modelUsed;
  }
  return normalized;
}

function isValidMeritsIndexPayload(parsed: unknown): parsed is MeritsIndexPayload {
  if (!isPlainObject(parsed)) return false;
  return isPlainObject(parsed.entries);
}

function normalizeMeritsIndexPayload(
  payload: MeritsIndexPayload | null
): MeritsIndexPayload | null {
  if (!isValidMeritsIndexPayload(payload)) return null;
  const normalizedEntries: Record<string, ScriptureMeritProfile> = Object.create(null);
  for (const [key, prof] of Object.entries(payload.entries)) {
    if (DANGEROUS_KEYS.has(key)) continue;
    if (isPlainObject(prof)) {
      normalizedEntries[key] = normalizeMeritProfile(prof as unknown as ScriptureMeritProfile);
    }
  }
  for (const [key, prof] of Object.entries(normalizedEntries)) {
    const aliasOf = typeof prof.quotesAliasOf === 'string' ? prof.quotesAliasOf.trim() : '';
    if (
      aliasOf &&
      aliasOf !== key &&
      !DANGEROUS_KEYS.has(aliasOf) &&
      prof.evidenceQuotes.length === 0 &&
      Object.prototype.hasOwnProperty.call(normalizedEntries, aliasOf)
    ) {
      const target = normalizedEntries[aliasOf];
      if (target && Array.isArray(target.evidenceQuotes) && target.evidenceQuotes.length > 0) {
        prof.evidenceQuotes = target.evidenceQuotes;
      }
    }
  }
  return {
    ...payload,
    entries: normalizedEntries,
  };
}

function unwrapCatalogPatch(raw: unknown): Record<string, MeritCatalogPatchItem> {
  const clean: Record<string, MeritCatalogPatchItem> = Object.create(null);
  if (!isPlainObject(raw)) return clean;

  let source: Record<string, unknown>;
  if (Object.prototype.hasOwnProperty.call(raw, 'entries')) {
    if (isValidCatalogPatchItem(raw.entries)) {
      source = raw;
    } else if (isPlainObject(raw.entries)) {
      source = raw.entries;
    } else {
      return clean;
    }
  } else {
    source = raw;
  }

  for (const [key, val] of Object.entries(source)) {
    if (DANGEROUS_KEYS.has(key)) continue;
    if (isValidCatalogPatchItem(val)) {
      clean[key] = val;
    }
  }
  return clean;
}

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
  if (typeof DecompressionStream === 'undefined') {
    throw new Error('DecompressionStream unavailable for gzip merits payload');
  }
  const ds = new DecompressionStream('gzip');
  const stream = new Blob([buf]).stream().pipeThrough(ds);
  return JSON.parse(await new Response(stream).text()) as T;
}

const MERITS_FETCH_TIMEOUT_MS = 12000;

async function fetchWithTimeout(url: string, timeoutMs = MERITS_FETCH_TIMEOUT_MS): Promise<Response> {
  if (typeof AbortController === 'undefined') {
    return fetch(url);
  }
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    return await fetch(url, { signal: ctrl.signal });
  } finally {
    clearTimeout(timer);
  }
}

async function fetchMeritsShard<T>(
  filename: string,
  options?: { useCache?: boolean; validate?: (parsed: unknown) => boolean }
): Promise<T | null> {
  const useCache = options?.useCache !== false;
  const cacheKey = `${MERITS_CACHE_KEY_PREFIX}${filename}`;
  const storage = getCacheStorage();
  let cache: Cache | null = null;

  if (storage) {
    await purgeLegacyMeritsCaches();
    if (useCache && typeof storage.open === 'function') {
      try {
        cache = await storage.open(MERITS_CACHE_BUCKET);
        const hit = await cache.match(cacheKey);
        if (hit) {
          try {
            const cachedParsed = await gunzipJson<T>(hit);
            if (!options?.validate || options.validate(cachedParsed)) {
              return cachedParsed;
            }
          } catch {
            // Corrupted or incompatible cached entry; fall through to network fetch
          }
        }
      } catch {
        cache = null;
      }
    }
  }

  const urls = [
    `/corpus/${filename}`,
    `/hf-cdn/corpus/${filename}`,
    `${HF_CORPUS_CDN_BASE}/${filename}`,
  ];
  for (const url of urls) {
    try {
      const resp = await fetchWithTimeout(url);
      if (!resp.ok) continue;
      let cloneForCache: Response | null = null;
      if (useCache && cache && typeof resp.clone === 'function') {
        try {
          cloneForCache = resp.clone();
        } catch {
          cloneForCache = null;
        }
      }
      const parsed = await gunzipJson<T>(resp);
      if (options?.validate && !options.validate(parsed)) {
        continue;
      }
      if (useCache && cache && cloneForCache) {
        try {
          await Promise.resolve(cache.put(cacheKey, cloneForCache));
        } catch {
          // ignore synchronous or asynchronous CacheStorage write errors
        }
      }
      return parsed;
    } catch {
      // try next mirror
    }
  }
  return null;
}

/** Reset module-level promises and legacy eviction guard for deterministic unit tests. */
export function resetMeritsServiceState(): void {
  patchPromise = null;
  fullIndexPromise = null;
  didPurgeLegacyCache = false;
}

export function loadMeritsCatalogPatch(): Promise<Record<string, MeritCatalogPatchItem>> {
  if (!patchPromise) {
    const p = fetchMeritsShard<unknown>(MERITS_CATALOG_PATCH_FILENAME, {
      useCache: true,
      validate: isValidCatalogPatchPayload,
    })
      .then((d) => {
        const unwrapped = unwrapCatalogPatch(d);
        if (!d || Object.keys(unwrapped).length === 0) {
          if (patchPromise === p) patchPromise = null;
        }
        return unwrapped;
      })
      .catch(() => {
        if (patchPromise === p) patchPromise = null;
        return Object.create(null) as Record<string, MeritCatalogPatchItem>;
      });
    patchPromise = p;
  }
  return patchPromise;
}

export function loadMeritsFullIndex(): Promise<MeritsIndexPayload | null> {
  if (!fullIndexPromise) {
    let p: Promise<MeritsIndexPayload | null> | null = null;
    p = (async () => {
      const v2Raw = await fetchMeritsShard<MeritsIndexPayload>(MERITS_INDEX_V2_FILENAME, {
        useCache: true,
        validate: isValidMeritsIndexPayload,
      });
      const v2 = normalizeMeritsIndexPayload(v2Raw);
      if (v2) return v2;

      // Non-poisoning fallback to v1 when v2 is unavailable (NEVER stored in v2 CacheStorage)
      const v1Raw = await fetchMeritsShard<MeritsIndexPayload>(MERITS_INDEX_V1_FILENAME, {
        useCache: false,
        validate: isValidMeritsIndexPayload,
      });
      const v1 = normalizeMeritsIndexPayload(v1Raw);
      if (!v1 && fullIndexPromise === p) {
        fullIndexPromise = null;
      }
      return v1;
    })().catch(() => {
      if (fullIndexPromise === p) fullIndexPromise = null;
      return null;
    });
    fullIndexPromise = p;
  }
  return fullIndexPromise;
}

function buildMeritLookupKeys(id: string, cbetaId?: string): string[] {
  const keys: string[] = [];
  const push = (k: string) => {
    if (k && !DANGEROUS_KEYS.has(k) && !keys.includes(k)) keys.push(k);
  };

  const trimmedId = (id || '').trim();
  if (trimmedId && !DANGEROUS_KEYS.has(trimmedId)) {
    const bareId = trimmedId.replace(/^(?:canon:|canon-scripture-)/, '');
    if (!DANGEROUS_KEYS.has(bareId)) {
      push(trimmedId);
      if (!trimmedId.startsWith('canon:')) {
        push(`canon:${trimmedId}`);
      }
      if (bareId) {
        push(`canon:${bareId}`);
        push(bareId);
      }
    }
  }

  const trimmedCbeta = (cbetaId || '').trim();
  if (trimmedCbeta && !DANGEROUS_KEYS.has(trimmedCbeta)) {
    const bareCbeta = trimmedCbeta.replace(/^(?:canon:|canon-scripture-)/, '');
    if (bareCbeta && !DANGEROUS_KEYS.has(bareCbeta)) {
      push(`canon:${bareCbeta}`);
      push(bareCbeta);
    }
  }

  return keys;
}

export function lookupCatalogMerit(
  patch: Record<string, MeritCatalogPatchItem>,
  id: string,
  cbetaId?: string
): MeritCatalogPatchItem | null {
  if (!isPlainObject(patch)) return null;
  for (const key of buildMeritLookupKeys(id, cbetaId)) {
    if (Object.prototype.hasOwnProperty.call(patch, key)) {
      const val = patch[key];
      if (isValidCatalogPatchItem(val)) {
        return val;
      }
    }
  }
  return null;
}

export function lookupFullMerit(
  index: MeritsIndexPayload | null,
  id: string,
  cbetaId?: string
): ScriptureMeritProfile | null {
  if (!index || !isPlainObject(index.entries)) return null;
  const entries = index.entries;
  for (const key of buildMeritLookupKeys(id, cbetaId)) {
    if (Object.prototype.hasOwnProperty.call(entries, key)) {
      const val = entries[key];
      if (isPlainObject(val)) {
        const normalized = normalizeMeritProfile(val as unknown as ScriptureMeritProfile);
        const aliasOf =
          typeof normalized.quotesAliasOf === 'string' ? normalized.quotesAliasOf.trim() : '';
        if (
          aliasOf &&
          aliasOf !== key &&
          !DANGEROUS_KEYS.has(aliasOf) &&
          normalized.evidenceQuotes.length === 0 &&
          Object.prototype.hasOwnProperty.call(entries, aliasOf)
        ) {
          const target = entries[aliasOf];
          if (isPlainObject(target) && Array.isArray(target.evidenceQuotes) && target.evidenceQuotes.length > 0) {
            normalized.evidenceQuotes = target.evidenceQuotes;
          }
        }
        return normalized;
      }
    }
  }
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
    case 'rule-non-merit-genre':
      return '非功德类文献';
    case 'none':
      return '原典未载功德';
    default:
      return '原典标注';
  }
}
