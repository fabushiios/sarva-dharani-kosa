/**
 * src/services/translations/scriptureTranslationService.ts
 *
 * Pure Static Pre-Built Scripture Translation Database Client (Contract 2).
 *
 * Loads versioned pre-built gzipped JSON shards exclusively from static CDN mirrors:
 *   - `translations/manifest.json.gz`
 *   - `translations/<lang>/<col>/<canonId>.json.gz`
 * backed by browser `CacheStorage` (`sarva-scripture-translations-v1`) and bounded
 * in-memory caching. Performs strictly read-only static fetches — zero dynamic
 * backend inference calls.
 */
import { HF_CORPUS_CDN_BASE } from '../corpus/cloudCorpusService';
import {
  isStaticDbScriptureLangCode,
  isValidScriptureLangCode,
  type ScriptureLangCode,
} from '../../core/translations/languageCatalog';

export interface TranslationManifest {
  version: string;
  generatedAt: string;
  models: Record<string, string>;
  languages: string[];
  scriptures: Record<string, string[]>;
  counts: Record<string, number>;
}

export interface DharaniPhoneticEntry {
  paraIndex: number;
  source: string;
  matchedEntryId: string;
  sanskritIast: string;
  ipa: string;
  localScript: string;
  localLabel: string;
}

export interface ScriptureTranslationFile {
  id: string;
  lang: string;
  title: string;
  byline?: string;
  model: string;
  standard: string;
  generatedAt: string;
  qaScore?: number;
  paragraphs: Array<[kind: 'h' | 't' | 'd', text: string]>;
  dharaniPhonetics?: Record<string, DharaniPhoneticEntry>;
}

export type ScriptureTranslationLoadResult =
  | { status: 'ready'; data: ScriptureTranslationFile }
  | { status: 'unavailable'; reason: string }
  | { status: 'error'; message: string };

export const TRANSLATIONS_CDN_BASE = HF_CORPUS_CDN_BASE.replace(/\/corpus$/, '/translations');

export const TRANSLATION_BASES = [
  '/hf-cdn/translations',
  '/translations',
  TRANSLATIONS_CDN_BASE,
] as const;

export const TRANSLATIONS_CACHE_BUCKET = 'sarva-scripture-translations-v1';
const TRANSLATIONS_CACHE_KEY_PREFIX = '/_translations_cache_v1/';
const MAX_MEMORY_CACHE_ENTRIES = 60;

const DANGEROUS_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

/**
 * Matches 100% of canonical CBETA scripture IDs across all 26 collections
 * (including 3-digit volume IDs like `GA000na001` and letter-prefixed/suffixed
 * numbers like `B00na001`, `J01nA042`, `T20n1113B`, `ZW11na064`).
 */
const STRICT_CBETA_CANON_ID_RE = /^([A-Z]{1,3})(\d{2,3})n([A-Za-z]?\d{3,4}[A-Za-z]?)$/;
const PATH_TRAVERSAL_OR_UNSAFE_RE = /[\/\\.%?#\x00-\x1f\x7f]/;
const GENUINE_JSON_CT_RE = /\b(?:application\/json|[^;\s]+\+json)\b/i;

export interface ParsedCanonicalScriptureId {
  canonId: string;
  collection: string;
}

/**
 * Normalize optional `canon:` / `canon-scripture-` prefix and strictly validate
 * against the CBETA canonical scripture ID grammar. Preserves exact case for
 * case-sensitive CDN paths. Returns `null` for non-CBETA or unsafe IDs.
 */
export function parseCanonicalScriptureId(rawId: string): ParsedCanonicalScriptureId | null {
  if (typeof rawId !== 'string') return null;
  const trimmed = rawId.trim();
  if (!trimmed || PATH_TRAVERSAL_OR_UNSAFE_RE.test(trimmed)) return null;
  const bare = trimmed.replace(/^(?:canon:|canon-scripture-)/, '');
  if (!bare || DANGEROUS_KEYS.has(bare)) return null;
  const match = STRICT_CBETA_CANON_ID_RE.exec(bare);
  if (!match) return null;
  return { canonId: bare, collection: match[1] };
}

function isUnsafeScriptureIdInput(rawId: unknown): boolean {
  if (typeof rawId !== 'string') return true;
  const trimmed = rawId.trim();
  if (!trimmed) return false;
  if (PATH_TRAVERSAL_OR_UNSAFE_RE.test(trimmed)) return true;
  const bare = trimmed.replace(/^(?:canon:|canon-scripture-)/, '');
  if (DANGEROUS_KEYS.has(trimmed) || DANGEROUS_KEYS.has(bare)) return true;
  if (bare.includes(':')) return true;
  return false;
}

function getCacheStorage(): CacheStorage | null {
  try {
    if (typeof caches !== 'undefined' && caches) {
      return caches;
    }
    if (typeof window !== 'undefined' && 'caches' in window && window.caches) {
      return window.caches;
    }
  } catch {
    // Restricted or sandboxed browser environment
  }
  return null;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}

function hasDangerousOwnKey(value: unknown, depth = 0): boolean {
  if (depth > 12 || !value || typeof value !== 'object') return false;
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) {
      if (hasDangerousOwnKey(value[i], depth + 1)) return true;
    }
    return false;
  }
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj);
  for (let i = 0; i < keys.length; i++) {
    const key = keys[i];
    if (DANGEROUS_KEYS.has(key)) return true;
    if (hasDangerousOwnKey(obj[key], depth + 1)) return true;
  }
  return false;
}

class HtmlSpaFallbackError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'HtmlSpaFallbackError';
  }
}

async function gunzipJsonStrict(resp: Response): Promise<unknown> {
  const ct = (resp.headers.get('content-type') || '').toLowerCase();
  if (ct.includes('text/html') || ct.includes('application/xhtml')) {
    throw new HtmlSpaFallbackError('HTML fallback returned instead of static translation JSON/gzip');
  }
  const buf = new Uint8Array(await resp.arrayBuffer());
  if (buf.length < 2) {
    throw new Error('Empty static translation payload');
  }

  // Gzip magic bytes (0x1f 0x8b)
  if (buf[0] === 0x1f && buf[1] === 0x8b) {
    if (typeof DecompressionStream === 'undefined') {
      throw new Error('DecompressionStream is unavailable in this runtime');
    }
    const ds = new DecompressionStream('gzip');
    const stream = new Blob([buf]).stream().pipeThrough(ds);
    const text = await new Response(stream).text();
    if (text.trimStart().startsWith('<')) {
      throw new HtmlSpaFallbackError('HTML payload inside gzip response');
    }
    return JSON.parse(text) as unknown;
  }

  // Uncompressed fallback: require genuine JSON Content-Type
  if (!GENUINE_JSON_CT_RE.test(ct)) {
    throw new Error(`Unexpected Content-Type for uncompressed translation payload: ${ct || 'none'}`);
  }
  const rawStr = new TextDecoder().decode(buf);
  if (rawStr.trimStart().startsWith('<')) {
    throw new HtmlSpaFallbackError('HTML markup returned in JSON response');
  }
  return JSON.parse(rawStr) as unknown;
}

function parseAndSanitizeManifest(raw: unknown): TranslationManifest | null {
  if (!isPlainObject(raw) || hasDangerousOwnKey(raw)) return null;
  if (typeof raw.version !== 'string' || raw.version.trim().length === 0) return null;
  if (raw.generatedAt !== undefined && typeof raw.generatedAt !== 'string') return null;
  if (
    !Array.isArray(raw.languages) ||
    !raw.languages.every(
      (lang) => typeof lang === 'string' && lang.trim().length > 0 && !DANGEROUS_KEYS.has(lang)
    )
  ) {
    return null;
  }
  if (!isPlainObject(raw.scriptures)) return null;

  const cleanScriptures: Record<string, string[]> = Object.create(null);
  for (const [id, langs] of Object.entries(raw.scriptures)) {
    if (DANGEROUS_KEYS.has(id)) return null;
    if (
      !Array.isArray(langs) ||
      !langs.every(
        (l) => typeof l === 'string' && l.trim().length > 0 && !DANGEROUS_KEYS.has(l)
      )
    ) {
      return null;
    }
    cleanScriptures[id] = [...langs];
  }

  const cleanModels: Record<string, string> = Object.create(null);
  if (raw.models !== undefined) {
    if (!isPlainObject(raw.models)) return null;
    for (const [k, v] of Object.entries(raw.models)) {
      if (DANGEROUS_KEYS.has(k) || typeof v !== 'string') return null;
      cleanModels[k] = v;
    }
  }

  const cleanCounts: Record<string, number> = Object.create(null);
  if (raw.counts !== undefined) {
    if (!isPlainObject(raw.counts)) return null;
    for (const [k, v] of Object.entries(raw.counts)) {
      if (DANGEROUS_KEYS.has(k) || typeof v !== 'number' || !Number.isFinite(v) || v < 0) {
        return null;
      }
      cleanCounts[k] = v;
    }
  }

  return {
    version: raw.version,
    generatedAt: typeof raw.generatedAt === 'string' ? raw.generatedAt : '',
    models: cleanModels,
    languages: [...(raw.languages as string[])],
    scriptures: cleanScriptures,
    counts: cleanCounts,
  };
}

function parseAndSanitizeTranslationFile(
  raw: unknown,
  expectedId: string,
  expectedLang: string
): ScriptureTranslationFile | null {
  if (!isPlainObject(raw) || hasDangerousOwnKey(raw)) return null;
  if (raw.id !== expectedId || raw.lang !== expectedLang) return null;
  if (typeof raw.title !== 'string') return null;
  if (raw.byline !== undefined && typeof raw.byline !== 'string') return null;
  if (typeof raw.model !== 'string' || raw.model.trim().length === 0) return null;
  if (typeof raw.standard !== 'string' || raw.standard.trim().length === 0) return null;
  if (typeof raw.generatedAt !== 'string') return null;
  if (
    raw.qaScore !== undefined &&
    (typeof raw.qaScore !== 'number' ||
      !Number.isFinite(raw.qaScore) ||
      raw.qaScore < 0 ||
      raw.qaScore > 100)
  ) {
    return null;
  }
  if (!Array.isArray(raw.paragraphs)) return null;

  const cleanParagraphs: Array<['h' | 't' | 'd', string]> = [];
  for (let i = 0; i < raw.paragraphs.length; i++) {
    const item = raw.paragraphs[i];
    if (!Array.isArray(item) || item.length !== 2) return null;
    const [kind, text] = item;
    if ((kind !== 'h' && kind !== 't' && kind !== 'd') || typeof text !== 'string') {
      return null;
    }
    cleanParagraphs.push([kind, text]);
  }

  const sanitized: ScriptureTranslationFile = {
    id: raw.id,
    lang: raw.lang,
    title: raw.title,
    model: raw.model,
    standard: raw.standard,
    generatedAt: raw.generatedAt,
    paragraphs: cleanParagraphs,
  };
  if (raw.byline !== undefined) {
    sanitized.byline = raw.byline;
  }
  if (raw.qaScore !== undefined) {
    sanitized.qaScore = raw.qaScore;
  }
  if (raw.dharaniPhonetics !== undefined && isPlainObject(raw.dharaniPhonetics)) {
    const cleanPhonetics: Record<string, DharaniPhoneticEntry> = Object.create(null);
    let count = 0;
    for (const [k, v] of Object.entries(raw.dharaniPhonetics)) {
      if (DANGEROUS_KEYS.has(k) || !/^\d+$/.test(k) || !isPlainObject(v)) continue;
      if (
        typeof v.source === 'string' &&
        typeof v.sanskritIast === 'string' &&
        typeof v.ipa === 'string' &&
        typeof v.localScript === 'string' &&
        typeof v.localLabel === 'string'
      ) {
        cleanPhonetics[k] = {
          paraIndex: typeof v.paraIndex === 'number' && Number.isFinite(v.paraIndex) ? v.paraIndex : Number(k),
          source: v.source,
          matchedEntryId: typeof v.matchedEntryId === 'string' ? v.matchedEntryId : '',
          sanskritIast: v.sanskritIast,
          ipa: v.ipa,
          localScript: v.localScript,
          localLabel: v.localLabel,
        };
        count += 1;
      }
    }
    if (count > 0) {
      sanitized.dharaniPhonetics = cleanPhonetics;
    }
  }
  return sanitized;
}

// ── Module-Level State (Bounded Memory Cache + In-Flight Deduplication) ────

let manifestCache: TranslationManifest | null = null;
let manifestInFlight: Promise<TranslationManifest | null> | null = null;
const translationMemoryCache = new Map<string, ScriptureTranslationFile>();
const translationInFlight = new Map<string, Promise<ScriptureTranslationLoadResult>>();

function putMemoryCache(key: string, data: ScriptureTranslationFile): void {
  if (translationMemoryCache.has(key)) {
    translationMemoryCache.delete(key);
  }
  translationMemoryCache.set(key, data);
  if (translationMemoryCache.size > MAX_MEMORY_CACHE_ENTRIES) {
    const oldestKey = translationMemoryCache.keys().next().value;
    if (oldestKey !== undefined) {
      translationMemoryCache.delete(oldestKey);
    }
  }
}

async function openTranslationsCacheSafe(): Promise<Cache | null> {
  const storage = getCacheStorage();
  if (!storage || typeof storage.open !== 'function') return null;
  try {
    return await Promise.resolve(storage.open(TRANSLATIONS_CACHE_BUCKET));
  } catch {
    return null;
  }
}

async function readValidatedFromCache<T>(
  cache: Cache | null,
  cacheKey: string,
  parseFn: (raw: unknown) => T | null
): Promise<T | null> {
  if (!cache || typeof cache.match !== 'function') return null;
  try {
    const hit = await Promise.resolve(cache.match(cacheKey));
    if (!hit) return null;
    const parsed = await gunzipJsonStrict(hit);
    return parseFn(parsed);
  } catch {
    return null;
  }
}

async function writeToCacheSafe(
  cache: Cache | null,
  cacheKey: string,
  responseClone: Response | null
): Promise<void> {
  if (!cache || !responseClone || typeof cache.put !== 'function') return;
  try {
    await Promise.resolve(cache.put(cacheKey, responseClone));
  } catch {
    // Ignore synchronous or asynchronous CacheStorage quota/security failures
  }
}

/**
 * Reset in-memory caches and in-flight maps (for deterministic unit testing).
 */
export function resetTranslationServiceState(): void {
  manifestCache = null;
  manifestInFlight = null;
  translationMemoryCache.clear();
  translationInFlight.clear();
}

/**
 * Load the static pre-built translation database manifest (`translations/manifest.json.gz`).
 * Memoizes valid manifests for the session while automatically retrying if a prior
 * attempt failed transiently (returns `null` when unavailable).
 */
export function loadTranslationManifest(): Promise<TranslationManifest | null> {
  if (manifestCache) {
    return Promise.resolve(manifestCache);
  }
  if (manifestInFlight) {
    return manifestInFlight;
  }

  const work = (async (): Promise<TranslationManifest | null> => {
    const cacheKey = `${TRANSLATIONS_CACHE_KEY_PREFIX}manifest.json.gz`;
    const cache = await openTranslationsCacheSafe();

    const cachedManifest = await readValidatedFromCache(cache, cacheKey, parseAndSanitizeManifest);
    if (cachedManifest) {
      manifestCache = cachedManifest;
      return cachedManifest;
    }

    for (const base of TRANSLATION_BASES) {
      const url = `${base}/manifest.json.gz`;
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

        const raw = await gunzipJsonStrict(resp);
        const sanitized = parseAndSanitizeManifest(raw);
        if (!sanitized) continue;

        await writeToCacheSafe(cache, cacheKey, cloneForCache);
        manifestCache = sanitized;
        return sanitized;
      } catch {
        // Try next static mirror
      }
    }
    return null;
  })().finally(() => {
    manifestInFlight = null;
  });

  manifestInFlight = work;
  return work;
}

/**
 * Prototype-safe query of which pre-built static-DB language codes are available
 * for a given canonical scripture ID according to `manifest.json.gz`.
 */
export function getAvailableLanguagesForScripture(
  manifest: TranslationManifest | null | undefined,
  scriptureId: string
): ScriptureLangCode[] {
  if (!manifest || !isPlainObject(manifest.scriptures)) return [];
  const parsed = parseCanonicalScriptureId(scriptureId);
  if (!parsed) return [];
  const { canonId } = parsed;
  if (DANGEROUS_KEYS.has(canonId)) return [];
  if (!Object.prototype.hasOwnProperty.call(manifest.scriptures, canonId)) return [];

  const list = manifest.scriptures[canonId];
  if (!Array.isArray(list)) return [];

  const seen = new Set<ScriptureLangCode>();
  const out: ScriptureLangCode[] = [];
  for (let i = 0; i < list.length; i++) {
    const code = list[i];
    if (isStaticDbScriptureLangCode(code) && !seen.has(code)) {
      seen.add(code);
      out.push(code);
    }
  }
  return out;
}

/**
 * Load a single pre-built static scripture translation file
 * (`translations/<lang>/<col>/<canonId>.json.gz`) from CacheStorage or the
 * 3-mirror static CDN fallback chain.
 *
 * Strictly validates both `scriptureId` and `lang` before performing any network
 * request and rejects HTML SPA fallbacks, malformed payloads, prototype pollution,
 * and ID/lang mismatches without ever poisoning `CacheStorage`.
 */
export function loadScriptureTranslation(
  scriptureId: string,
  lang: string
): Promise<ScriptureTranslationLoadResult> {
  // 1. Validate `lang` strictly against the 30-mode catalog allowlist
  if (!isValidScriptureLangCode(lang)) {
    return Promise.resolve({
      status: 'error',
      message: 'Unsupported scripture translation language code',
    });
  }
  if (!isStaticDbScriptureLangCode(lang)) {
    // `'original'` and `'lzh-Hans'` are local instant modes — 0 network calls
    return Promise.resolve({
      status: 'unavailable',
      reason: 'local-mode',
    });
  }

  // 2. Reject path traversal, unsafe characters, or prototype keys with 0 network calls
  if (isUnsafeScriptureIdInput(scriptureId)) {
    return Promise.resolve({
      status: 'error',
      message: 'Invalid scripture identifier',
    });
  }

  const parsedId = parseCanonicalScriptureId(scriptureId);
  if (!parsedId) {
    // Benign non-CBETA identifier (e.g. GRETIL Sanskrit / empty string) — 0 network calls
    return Promise.resolve({
      status: 'unavailable',
      reason: 'non-cbeta-scripture',
    });
  }

  const { canonId, collection } = parsedId;
  const memKey = `${lang}:${canonId}`;

  const memHit = translationMemoryCache.get(memKey);
  if (memHit) {
    return Promise.resolve({ status: 'ready', data: memHit });
  }

  const existingInFlight = translationInFlight.get(memKey);
  if (existingInFlight) {
    return existingInFlight;
  }

  const relPath = `${lang}/${collection}/${canonId}.json.gz`;
  const cacheKey = `${TRANSLATIONS_CACHE_KEY_PREFIX}${relPath}`;

  const work = (async (): Promise<ScriptureTranslationLoadResult> => {
    const cache = await openTranslationsCacheSafe();

    const cachedFile = await readValidatedFromCache(cache, cacheKey, (raw) =>
      parseAndSanitizeTranslationFile(raw, canonId, lang)
    );
    if (cachedFile) {
      putMemoryCache(memKey, cachedFile);
      return { status: 'ready', data: cachedFile };
    }

    let sawNotFound = false;
    let authoritativeNotFound = false;
    let sawHardError = false;
    let authoritativeHardError = false;
    let lastError = '';

    for (let i = 0; i < TRANSLATION_BASES.length; i++) {
      const base = TRANSLATION_BASES[i];
      const isAuthoritative = i === TRANSLATION_BASES.length - 1;
      const url = `${base}/${relPath}`;

      try {
        const resp = await fetch(url);
        if (resp.status === 404) {
          sawNotFound = true;
          if (isAuthoritative) authoritativeNotFound = true;
          continue;
        }
        if (!resp.ok) {
          sawHardError = true;
          if (isAuthoritative) authoritativeHardError = true;
          lastError = `HTTP ${resp.status}`;
          continue;
        }

        let cloneForCache: Response | null = null;
        if (cache && typeof resp.clone === 'function') {
          try {
            cloneForCache = resp.clone();
          } catch {
            cloneForCache = null;
          }
        }

        const raw = await gunzipJsonStrict(resp);
        const sanitized = parseAndSanitizeTranslationFile(raw, canonId, lang);
        if (!sanitized) {
          sawHardError = true;
          if (isAuthoritative) authoritativeHardError = true;
          lastError = 'Invalid static translation schema or mismatched scripture metadata';
          continue;
        }

        await writeToCacheSafe(cache, cacheKey, cloneForCache);
        putMemoryCache(memKey, sanitized);
        return { status: 'ready', data: sanitized };
      } catch (err: unknown) {
        const isLocalSpaFallback = !isAuthoritative && err instanceof HtmlSpaFallbackError;
        if (!isLocalSpaFallback) {
          sawHardError = true;
          if (isAuthoritative) authoritativeHardError = true;
          lastError = err instanceof Error ? err.message : String(err);
        }
      }
    }

    if (authoritativeNotFound || (sawNotFound && !sawHardError && !authoritativeHardError)) {
      return { status: 'unavailable', reason: 'not-found' };
    }

    return {
      status: 'error',
      message: lastError || 'Failed to load static scripture translation',
    };
  })().finally(() => {
    translationInFlight.delete(memKey);
  });

  translationInFlight.set(memKey, work);
  return work;
}
