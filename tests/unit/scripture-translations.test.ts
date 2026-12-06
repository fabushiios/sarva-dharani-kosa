import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  SCRIPTURE_LANGUAGE_CATALOG,
  SCRIPTURE_LANGUAGE_GROUPS,
  STATIC_DB_SCRIPTURE_LANG_CODES,
  alignScriptureParagraphs,
  convertTradToSimp,
  filterScriptureLanguages,
  getScriptureLanguageMeta,
  isStaticDbScriptureLangCode,
  isValidScriptureLangCode,
  mapUtf16SpanAcrossConvertedText,
  type ScriptureLangCode,
} from '../../src/core/translations/languageCatalog';
import {
  TRANSLATIONS_CACHE_BUCKET,
  TRANSLATIONS_CDN_BASE,
  TRANSLATION_BASES,
  buildDisplayedScriptureCopyText,
  buildTranslationShardCacheKey,
  buildTranslationShardUrl,
  clearTranslationCaches,
  detectDharaniHtmlLang,
  formatDatasetVersionBadge,
  formatDharaniPhoneticLabel,
  formatSanskritIastLabel,
  getAvailableLanguagesForScripture,
  getCachedTranslationManifest,
  getCachedTranslationManifestVersion,
  getDharaniPhoneticEntry,
  getDharaniPhoneticSearchText,
  getProvisionalPhoneticLabel,
  hasRenderableDharaniPhonetics,
  loadScriptureTranslation,
  loadTranslationManifest,
  parseCanonicalScriptureId,
  resetTranslationServiceState,
  shouldShowSeparateSanskritIast,
  type DharaniPhoneticEntry,
  type ScriptureTranslationFile,
  type TranslationManifest,
} from '../../src/services/translations/scriptureTranslationService';
import {
  SCRIPTURE_BILINGUAL_KEY,
  SCRIPTURE_LANG_KEY,
  loadScriptureBilingual,
  loadScriptureLang,
  saveScriptureBilingual,
  saveScriptureLang,
} from '../../src/services/storage/storageService';
import { ScriptureLanguageSwitcher } from '../../src/components/reader/ScriptureLanguageSwitcher';
import { InlineOriginalTextPanel } from '../../src/components/reader/InlineOriginalTextPanel';
import { CanonLibrary, CanonTextView } from '../../src/components/catalog/CanonLibrary';
import type { DharaniEntry } from '../../src/types/kosaTypes';
import type { CanonCatalogItem, CanonTextFile } from '../../src/core/canon/canonLibraryTypes';
import type { MeritsIndexPayload, ScriptureMeritProfile } from '../../src/services/corpus/meritsService';
import type { UniversalLoadedSource } from '../../src/services/sources/universalSourceService';

// ── Test Helpers ─────────────────────────────────────────────────────────────

function makeGzipResponse(data: unknown, status = 200): Response {
  const body = typeof data === 'string' ? data : JSON.stringify(data);
  const gz = zlib.gzipSync(Buffer.from(body, 'utf8'));
  return new Response(gz, {
    status,
    headers: { 'content-type': 'application/gzip' },
  });
}

function makeJsonResponse(data: unknown, status = 200): Response {
  const body = typeof data === 'string' ? data : JSON.stringify(data);
  return new Response(body, {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8' },
  });
}

function makeHtmlResponse(status = 200): Response {
  return new Response('<!doctype html><html><body>SPA index fallback</body></html>', {
    status,
    headers: { 'content-type': 'text/html; charset=utf-8' },
  });
}

function createMockCacheStorage(options?: { asRequests?: boolean; origin?: string }) {
  const asRequests = options?.asRequests === true;
  const origin = options?.origin ?? 'https://sarvakosa.com';
  const buckets = new Map<string, Map<string, Response>>();
  const opened: string[] = [];
  const putCalls: Array<{ bucket: string; key: string }> = [];
  const deleteCalls: Array<{ bucket: string; key: string }> = [];
  const deletedBuckets: string[] = [];

  const normalizeKey = (req: unknown): string => {
    if (typeof req === 'string') {
      return req.startsWith('/') ? req.split(/[?#]/, 1)[0] : new URL(req).pathname;
    }
    if (req && typeof req === 'object' && 'url' in req && typeof (req as { url: unknown }).url === 'string') {
      return new URL((req as { url: string }).url).pathname;
    }
    return String(req);
  };

  const cachesMock = {
    open: vi.fn(async (name: string) => {
      opened.push(name);
      if (!buckets.has(name)) buckets.set(name, new Map());
      const store = buckets.get(name)!;
      return {
        match: vi.fn(async (req: unknown) => store.get(normalizeKey(req))?.clone()),
        put: vi.fn(async (req: unknown, resp: Response) => {
          const key = normalizeKey(req);
          putCalls.push({ bucket: name, key });
          store.set(key, resp.clone());
        }),
        keys: vi.fn(async () =>
          [...store.keys()].map((k) => (asRequests ? new Request(`${origin}${k}`) : k))
        ),
        delete: vi.fn(async (req: unknown) => {
          const key = normalizeKey(req);
          deleteCalls.push({ bucket: name, key });
          return store.delete(key);
        }),
      };
    }),
    delete: vi.fn(async (name: string) => {
      deletedBuckets.push(name);
      return buckets.delete(name);
    }),
  };

  return { cachesMock, buckets, opened, putCalls, deleteCalls, deletedBuckets };
}

function createMockLocalStorage() {
  const store = new Map<string, string>();
  return {
    store,
    storage: {
      get length() {
        return store.size;
      },
      clear: vi.fn(() => store.clear()),
      getItem: vi.fn((k: string) => (store.has(k) ? store.get(k)! : null)),
      key: vi.fn((i: number) => [...store.keys()][i] ?? null),
      removeItem: vi.fn((k: string) => {
        store.delete(k);
      }),
      setItem: vi.fn((k: string, v: string) => {
        store.set(k, String(v));
      }),
    },
  };
}

function makeSampleTranslation(
  overrides: Partial<ScriptureTranslationFile> = {}
): ScriptureTranslationFile {
  return {
    id: 'T20n1153',
    lang: 'en',
    title: 'Sūtra of the Great Dhāraṇī of Universally Accomplishing Wish-Fulfillment',
    byline: 'Translated by Amoghavajra (Tang Dynasty)',
    model: 'buddhist-nlp/mitra-qwen35-translate',
    standard: 'academic-v1',
    generatedAt: '2026-12-01T10:00:00Z',
    qaScore: 96,
    paragraphs: [
      ['h', 'Chapter 1: Invocation and Assembly'],
      ['t', 'Whoever writes, recites, or upholds this great dhāraṇī shall eradicate grave karmic obstructions and attain peace.'],
      ['d', 'SHOULD_NEVER_REPLACE_VERBATIM_DHARANI'],
      ['t', 'The four heavenly kings shall constantly protect that practitioner day and night.'],
    ],
    ...overrides,
  };
}

function makeSampleManifest(overrides: Partial<TranslationManifest> = {}): TranslationManifest {
  return {
    version: '1.0.0',
    generatedAt: '2026-12-01T10:00:00Z',
    models: {
      'zh-modern': 'unsloth/GLM-4.5-Air-GGUF:UD-Q4_K_XL',
      en: 'buddhist-nlp/mitra-qwen35-translate',
      ar: 'tencent/Hy-MT3-30B-A3B-FP8',
    },
    languages: ['zh-modern', 'en', 'ja', 'ar'],
    scriptures: {
      T20n1153: ['zh-modern', 'en', 'ja', 'ar'],
      T19n0967: ['zh-modern', 'en'],
    },
    counts: {
      'zh-modern': 120,
      en: 100,
      ja: 100,
      ar: 100,
    },
    ...overrides,
  };
}

beforeEach(() => {
  resetTranslationServiceState();
});

afterEach(() => {
  resetTranslationServiceState();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

// ════════════════════════════════════════════════════════════════════════════
// Suite 1: 30-Mode Catalog, Lean OpenCC Trad->Simp & 1:1 Paragraph Alignment
// ════════════════════════════════════════════════════════════════════════════

describe('1. Unified 30-Mode Scripture Language Catalog & Alignment (languageCatalog.ts)', () => {
  it('defines exactly 30 modes (3 primary + 14 buddhist_tier1 + 13 world_tier2) matching Contract 4', () => {
    expect(SCRIPTURE_LANGUAGE_CATALOG).toHaveLength(30);
    expect(SCRIPTURE_LANGUAGE_GROUPS.map((g) => g.id)).toEqual([
      'primary',
      'buddhist_tier1',
      'world_tier2',
    ]);

    const byGroup = {
      primary: SCRIPTURE_LANGUAGE_CATALOG.filter((m) => m.group === 'primary').map((m) => m.code),
      buddhist_tier1: SCRIPTURE_LANGUAGE_CATALOG.filter((m) => m.group === 'buddhist_tier1').map(
        (m) => m.code
      ),
      world_tier2: SCRIPTURE_LANGUAGE_CATALOG.filter((m) => m.group === 'world_tier2').map(
        (m) => m.code
      ),
    };

    expect(byGroup.primary).toEqual(['original', 'lzh-Hans', 'zh-modern']);
    expect(byGroup.buddhist_tier1).toEqual([
      'en',
      'ja',
      'ko',
      'vi',
      'th',
      'bo',
      'my',
      'si',
      'km',
      'lo',
      'hi',
      'mn',
      'fr',
      'de',
    ]);
    expect(byGroup.world_tier2).toEqual([
      'es',
      'pt',
      'it',
      'ru',
      'ar',
      'id',
      'ms',
      'nl',
      'pl',
      'tr',
      'uk',
      'ne',
      'ta',
    ]);

    // Unique codes & complete metadata
    const uniqueCodes = new Set(SCRIPTURE_LANGUAGE_CATALOG.map((m) => m.code));
    expect(uniqueCodes.size).toBe(30);
    expect(STATIC_DB_SCRIPTURE_LANG_CODES).toHaveLength(28);

    for (const meta of SCRIPTURE_LANGUAGE_CATALOG) {
      expect(meta.nativeName.trim().length).toBeGreaterThan(0);
      expect(meta.zhName.trim().length).toBeGreaterThan(0);
      expect(meta.enName.trim().length).toBeGreaterThan(0);
      expect(meta.htmlLang.trim().length).toBeGreaterThan(0);
      expect(meta.isInstant).toBe(meta.code === 'original' || meta.code === 'lzh-Hans');
      expect(meta.source).toBe(meta.isInstant ? 'local' : 'static-db');
    }
  });

  it('sets dir === "rtl" strictly for Arabic ("ar") and "ltr" for all other 29 modes', () => {
    const rtlModes = SCRIPTURE_LANGUAGE_CATALOG.filter((m) => m.dir === 'rtl');
    expect(rtlModes.map((m) => m.code)).toEqual(['ar']);
    expect(getScriptureLanguageMeta('ar')?.htmlLang).toBe('ar');
    expect(SCRIPTURE_LANGUAGE_CATALOG.filter((m) => m.dir === 'ltr')).toHaveLength(29);
  });

  it('filters across Chinese (Simp & Trad), native, English, and ISO/mode codes', () => {
    expect(filterScriptureLanguages('')).toHaveLength(30);
    expect(filterScriptureLanguages('   ')).toHaveLength(30);

    expect(filterScriptureLanguages('白话文').map((m) => m.code)).toContain('zh-modern');
    expect(filterScriptureLanguages('白話文').map((m) => m.code)).toContain('zh-modern');
    expect(filterScriptureLanguages('緬甸').map((m) => m.code)).toContain('my');
    expect(filterScriptureLanguages('日本語').map((m) => m.code)).toEqual(['ja']);
    expect(filterScriptureLanguages('العربية').map((m) => m.code)).toEqual(['ar']);
    expect(filterScriptureLanguages('བོད་སྐད').map((m) => m.code)).toEqual(['bo']);
    expect(filterScriptureLanguages('tibetan').map((m) => m.code)).toEqual(['bo']);
    expect(filterScriptureLanguages('LZH-HANS').map((m) => m.code)).toEqual(['lzh-Hans']);
    expect(filterScriptureLanguages('ar').map((m) => m.code)).toContain('ar');
    expect(filterScriptureLanguages('nonexistent-xyz-lang')).toEqual([]);
  });

  it('performs prototype-safe lookups rejecting __proto__, constructor, prototype, and toString', () => {
    for (const bad of ['__proto__', 'constructor', 'prototype', 'toString', 'valueOf', '', 'xx']) {
      expect(isValidScriptureLangCode(bad)).toBe(false);
      expect(isStaticDbScriptureLangCode(bad)).toBe(false);
      expect(getScriptureLanguageMeta(bad)).toBeUndefined();
    }
    expect(isValidScriptureLangCode(null)).toBe(false);
    expect(isValidScriptureLangCode(123)).toBe(false);
    expect(isValidScriptureLangCode('original')).toBe(true);
    expect(isStaticDbScriptureLangCode('original')).toBe(false);
    expect(isStaticDbScriptureLangCode('lzh-Hans')).toBe(false);
    expect(isStaticDbScriptureLangCode('zh-modern')).toBe(true);
    expect(isStaticDbScriptureLangCode('ar')).toBe(true);
  });

  it('converts Classical Buddhist Chinese accurately for lzh-Hans without foldCjkVariant corruption', () => {
    const sample = '善男子！於大藏經中書寫讀誦、受持此陀羅尼者，復次須菩提，乾闥婆、卍新纂續藏經、祇樹給孤獨園。';
    const simp = convertTradToSimp(sample);
    expect(simp).toBe('善男子！于大藏经中书写读诵、受持此陀罗尼者，复次须菩提，乾闼婆、卍新纂续藏经、祇树给孤独园。');
    expect(simp).not.toContain('善男只');
    expect(simp).not.toContain('亏');

    // CBETA Taishō orthographic overrides
    expect(convertTradToSimp('大悲心呪、廻向、衞護、諦聼、寶墖、麤重、鬪諍')).toBe(
      '大悲心咒、回向、卫护、谛听、宝塔、粗重、斗诤'
    );
  });

  it('maps UTF-16 highlight spans accurately across BMP<->astral CJK Ext-B OpenCC conversions', () => {
    // U+2F800 ('丽', 2 UTF-16 code units) converts to BMP '丽' (1 UTF-16 code unit) in OpenCC
    const orig = '前丽文善男子於大藏經中書寫讀誦尾';
    const conv = convertTradToSimp(orig);
    expect(orig.length).not.toBe(conv.length);

    const quote = '善男子於大藏經中書寫讀誦';
    const origStart = orig.indexOf(quote);
    const origEnd = origStart + quote.length;
    const [mappedStart, mappedEnd] = mapUtf16SpanAcrossConvertedText(orig, conv, origStart, origEnd);

    expect(conv.slice(mappedStart, mappedEnd)).toBe(convertTradToSimp(quote));
    expect(conv.slice(mappedStart, mappedEnd)).toBe('善男子于大藏经中书写读诵');

    // Edge cases: span extending to end of string, span starting at 0, and empty span at end
    const [endS, endE] = mapUtf16SpanAcrossConvertedText(orig, conv, origStart, orig.length);
    expect(conv.slice(endS, endE)).toBe('善男子于大藏经中书写读诵尾');
    const [headS, headE] = mapUtf16SpanAcrossConvertedText(orig, conv, 0, origStart);
    expect(conv.slice(headS, headE)).toBe('前丽文');
    const [emptyS, emptyE] = mapUtf16SpanAcrossConvertedText(orig, conv, orig.length, orig.length);
    expect([emptyS, emptyE]).toEqual([conv.length, conv.length]);
  });

  it('aligns paragraphs strictly 1:1 and unconditionally preserves kind === "d" / "dharani" verbatim', () => {
    const cbetaParas = [
      { kind: 'head', text: '佛說大隨求陀羅尼經' },
      { kind: 'text', text: '爾時世尊告大梵天王言。' },
      { kind: 'dharani', text: '曩謨薩嚩怛他蘗多南唵微補攞孽陛' },
      { kind: 'text', text: '若有善男子受持此咒，一切重罪悉皆消滅。' },
    ];

    // Translation intentionally mutates the dhāraṇī slot AND omits the last paragraph
    const adversarialTranslation: Array<['h' | 't' | 'd', string]> = [
      ['h', 'Sutra of Mahāpratisarā'],
      ['t', 'At that time the Blessed One addressed Brahmā.'],
      ['t', 'CORRUPTED_MUTATED_MANTRA_SHOULD_BE_IGNORED'],
    ];

    const aligned = alignScriptureParagraphs(cbetaParas, adversarialTranslation);
    expect(aligned).toHaveLength(4);
    expect(aligned.map((a) => a.paraIndex)).toEqual([0, 1, 2, 3]);

    expect(aligned[0].displayText).toBe('Sutra of Mahāpratisarā');
    expect(aligned[1].displayText).toBe('At that time the Blessed One addressed Brahmā.');
    // HARD INVARIANT: dhāraṇī slot MUST remain verbatim original
    expect(aligned[2].kind).toBe('d');
    expect(aligned[2].displayText).toBe('曩謨薩嚩怛他蘗多南唵微補攞孽陛');
    expect(aligned[2].isDharaniPreserved).toBe(true);
    // Short translation array falls back gracefully on para 3
    expect(aligned[3].displayText).toBe('若有善男子受持此咒，一切重罪悉皆消滅。');
    expect(aligned[3].isFallbackOriginal).toBe(true);

    // Tuple input (`CanonTextFile.paragraphs`) with surplus trailing entries + empty d slot
    const tupleAligned = alignScriptureParagraphs(
      [
        ['h', '卷上'],
        ['d', '唵阿密哩帝吽發吒'],
      ],
      [
        ['h', 'Fascicle 1'],
        ['d', ''],
        ['t', 'SURPLUS_EXTRA_ENTRY'],
      ]
    );
    expect(tupleAligned).toHaveLength(2);
    expect(tupleAligned[1].displayText).toBe('唵阿密哩帝吽發吒');
    expect(tupleAligned[1].isDharaniPreserved).toBe(true);
  });
});

// ════════════════════════════════════════════════════════════════════════════
// Suite 2: Pure Static Translation Database Client
// ════════════════════════════════════════════════════════════════════════════

describe('2. Pure Static Translation Database Client (scriptureTranslationService.ts)', () => {
  it('extracts canonical <col> prefixes across CBETA collections and rejects unsafe/traversal IDs', () => {
    const validCases: Array<[string, string, string]> = [
      ['T20n1153', 'T20n1153', 'T'],
      ['canon:T20n1153', 'T20n1153', 'T'],
      ['canon-scripture-X65n1277', 'X65n1277', 'X'],
      ['ZW11na064', 'ZW11na064', 'ZW'],
      ['GA000na001', 'GA000na001', 'GA'],
      ['B00na001', 'B00na001', 'B'],
      ['J01nA042', 'J01nA042', 'J'],
      ['T20n1113B', 'T20n1113B', 'T'],
      ['CC001n0001', 'CC001n0001', 'CC'],
      ['LC01n0001', 'LC01n0001', 'LC'],
      ['TX00na001', 'TX00na001', 'TX'],
      ['YP00na001', 'YP00na001', 'YP'],
      ['A091n1057', 'A091n1057', 'A'],
    ];

    for (const [input, canonId, collection] of validCases) {
      expect(parseCanonicalScriptureId(input)).toEqual({ canonId, collection });
    }

    for (const bad of [
      '../T20n1153',
      'T20n1153/..',
      'T20n1153%2f..',
      'T20n1153\\evil',
      'T20n1153?x=1',
      'T20n1153#frag',
      '__proto__',
      'constructor',
      'prototype',
      'gretil-mahpratu-htm',
      '',
    ]) {
      expect(parseCanonicalScriptureId(bad)).toBeNull();
    }
  });

  it('rejects local modes, path traversal, invalid lang, and non-CBETA IDs with ZERO fetch calls', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    // Local instant modes -> unavailable('local-mode')
    expect(await loadScriptureTranslation('T20n1153', 'original')).toEqual({
      status: 'unavailable',
      reason: 'local-mode',
    });
    expect(await loadScriptureTranslation('T20n1153', 'lzh-Hans')).toEqual({
      status: 'unavailable',
      reason: 'local-mode',
    });

    // Traversal / invalid langs -> error
    for (const badLang of ['../etc', 'en%2f..', '__proto__', 'constructor', 'zh-CN', '']) {
      const res = await loadScriptureTranslation('T20n1153', badLang);
      expect(res.status).toBe('error');
    }

    // Traversal / unsafe / proto scripture IDs -> error
    for (const badId of [
      '../etc/passwd',
      'T20n1153/../../secret',
      'T20n1153%2e%2e',
      'T20n1153\\x',
      '__proto__',
      'constructor',
    ]) {
      const res = await loadScriptureTranslation(badId, 'en');
      expect(res.status).toBe('error');
    }

    // Benign non-CBETA ID -> unavailable('non-cbeta-scripture')
    expect(await loadScriptureTranslation('gretil-mahpratu-htm', 'en')).toEqual({
      status: 'unavailable',
      reason: 'non-cbeta-scripture',
    });
    expect(await loadScriptureTranslation('', 'en')).toEqual({
      status: 'unavailable',
      reason: 'non-cbeta-scripture',
    });

    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('follows the exact 3-mirror static fallback chain, decompresses gzip & genuine JSON, and NEVER calls live translation endpoints', async () => {
    const requestedUrls: string[] = [];
    const sample = makeSampleTranslation({ id: 'ZW11na064', lang: 'ja' });

    const fetchMock = vi.fn(async (url: string) => {
      requestedUrls.push(String(url));
      if (url.startsWith('/hf-cdn/translations/')) {
        return makeHtmlResponse(200); // Simulated HF Static Space SPA fallback
      }
      if (url.startsWith('/translations/')) {
        return new Response('Not Found', { status: 404 });
      }
      if (url.startsWith(TRANSLATIONS_CDN_BASE)) {
        return makeGzipResponse(sample, 200);
      }
      return new Response('Not Found', { status: 404 });
    });
    vi.stubGlobal('fetch', fetchMock);

    const res = await loadScriptureTranslation('ZW11na064', 'ja');
    expect(res.status).toBe('ready');
    if (res.status === 'ready') {
      expect(res.data).toEqual(sample);
    }

    expect(requestedUrls).toEqual([
      `${TRANSLATION_BASES[0]}/ja/ZW/ZW11na064.json.gz`,
      `${TRANSLATION_BASES[1]}/ja/ZW/ZW11na064.json.gz`,
      `${TRANSLATION_BASES[2]}/ja/ZW/ZW11na064.json.gz`,
    ]);

    // Uncompressed genuine JSON fallback works when Content-Type is application/json
    resetTranslationServiceState();
    const jsonSample = makeSampleTranslation({ id: 'T20n1153', lang: 'zh-modern' });
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        requestedUrls.push(String(url));
        return makeJsonResponse(jsonSample, 200);
      })
    );
    const jsonRes = await loadScriptureTranslation('T20n1153', 'zh-modern');
    expect(jsonRes.status).toBe('ready');

    // HARD ZERO-LIVE-API INVARIANT: zero calls to dynamic translation or QA endpoints
    for (const u of requestedUrls) {
      expect(u).not.toContain('/api/translate');
      expect(u).not.toContain('/qa-api/');
    }
  });

  it('classifies local SPA HTML + authoritative 404 cleanly as unavailable (not-found) and deduplicates in-flight calls', async () => {
    const requestedUrls: string[] = [];
    const fetchMock = vi.fn(async (url: string) => {
      requestedUrls.push(String(url));
      if (url.startsWith(TRANSLATIONS_CDN_BASE)) {
        return new Response('Not Found', { status: 404 });
      }
      return makeHtmlResponse(200);
    });
    vi.stubGlobal('fetch', fetchMock);

    const [r1, r2] = await Promise.all([
      loadScriptureTranslation('T20n1153', 'ta'),
      loadScriptureTranslation('T20n1153', 'ta'),
    ]);
    expect(r1).toEqual({ status: 'unavailable', reason: 'not-found' });
    expect(r2).toEqual({ status: 'unavailable', reason: 'not-found' });
    // In-flight dedup ensures only 3 mirror fetches total (not 6)
    expect(requestedUrls).toHaveLength(3);
  });

  it('caches validated translations in sarva-scripture-translations-v1 and survives SSR / throwing CacheStorage', async () => {
    const { cachesMock, opened, putCalls } = createMockCacheStorage();
    vi.stubGlobal('caches', cachesMock);
    vi.stubGlobal('window', { caches: cachesMock });

    const sample = makeSampleTranslation({ id: 'T20n1153', lang: 'en' });
    const fetchMock = vi.fn(async () => makeGzipResponse(sample, 200));
    vi.stubGlobal('fetch', fetchMock);

    const first = await loadScriptureTranslation('T20n1153', 'en');
    expect(first.status).toBe('ready');
    expect(opened).toContain(TRANSLATIONS_CACHE_BUCKET);
    expect(putCalls).toHaveLength(1);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // Clear memory cache only; second call MUST serve from CacheStorage with 0 fetches
    resetTranslationServiceState();
    fetchMock.mockClear();
    const second = await loadScriptureTranslation('T20n1153', 'en');
    expect(second.status).toBe('ready');
    expect(fetchMock).not.toHaveBeenCalled();

    // Sync & async throwing CacheStorage resilience
    resetTranslationServiceState();
    const throwingCaches = {
      open: vi.fn(async () => ({
        match: vi.fn(() => {
          throw new Error('sync match failure');
        }),
        put: vi.fn(async () => {
          throw new Error('QuotaExceededError');
        }),
      })),
    };
    vi.stubGlobal('caches', throwingCaches);
    vi.stubGlobal('window', { caches: throwingCaches });

    const third = await loadScriptureTranslation('T20n1153', 'en');
    expect(third.status).toBe('ready');
  });

  it('rejects HTML SPA, corrupt gzip, malformed JSON, mismatched id/lang, invalid paragraphs, and __proto__ WITHOUT poisoning CacheStorage', async () => {
    const { cachesMock, putCalls } = createMockCacheStorage();
    vi.stubGlobal('caches', cachesMock);
    vi.stubGlobal('window', { caches: cachesMock });

    const badPayloads: Array<{ label: string; makeResp: () => Response }> = [
      { label: 'HTML SPA 200', makeResp: () => makeHtmlResponse(200) },
      {
        label: 'Uncompressed text/plain JSON',
        makeResp: () =>
          new Response(JSON.stringify(makeSampleTranslation()), {
            status: 200,
            headers: { 'content-type': 'text/plain' },
          }),
      },
      {
        label: 'Corrupt gzip bytes',
        makeResp: () =>
          new Response(new Uint8Array([0x1f, 0x8b, 0x08, 0xff, 0x00, 0xde, 0xad]), {
            status: 200,
            headers: { 'content-type': 'application/gzip' },
          }),
      },
      {
        label: 'Malformed JSON in gzip',
        makeResp: () => makeGzipResponse('{not-valid-json', 200),
      },
      {
        label: 'Mismatched id',
        makeResp: () => makeGzipResponse(makeSampleTranslation({ id: 'T19n0967' }), 200),
      },
      {
        label: 'Mismatched lang',
        makeResp: () => makeGzipResponse(makeSampleTranslation({ lang: 'fr' }), 200),
      },
      {
        label: 'Invalid paragraph tuple kind',
        makeResp: () =>
          makeGzipResponse(
            {
              ...makeSampleTranslation(),
              paragraphs: [['x', 'bad kind']],
            },
            200
          ),
      },
      {
        label: 'Out-of-range qaScore',
        makeResp: () => makeGzipResponse(makeSampleTranslation({ qaScore: 150 }), 200),
      },
      {
        label: 'Prototype pollution __proto__ key',
        makeResp: () =>
          makeGzipResponse(
            `{"id":"T20n1153","lang":"en","title":"T","model":"m","standard":"academic-v1","generatedAt":"2026-12-01T00:00:00Z","__proto__":{"polluted":true},"paragraphs":[["t","ok"]]}`,
            200
          ),
      },
    ];

    for (const tc of badPayloads) {
      resetTranslationServiceState();
      vi.stubGlobal(
        'fetch',
        vi.fn(async () => tc.makeResp())
      );
      const res = await loadScriptureTranslation('T20n1153', 'en');
      expect(res.status, `Expected rejection for: ${tc.label}`).toBe('error');
    }

    expect(putCalls).toHaveLength(0);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });

  it('loads static manifest.json.gz, retries after failure, and resolves available languages safely', async () => {
    const manifest = makeSampleManifest();
    let failFirst = true;
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        if (failFirst) return new Response('Offline', { status: 503 });
        return makeGzipResponse(manifest, 200);
      })
    );

    expect(await loadTranslationManifest()).toBeNull();
    failFirst = false;

    const loaded = await loadTranslationManifest();
    expect(loaded).not.toBeNull();
    expect(loaded?.version).toBe('1.0.0');

    expect(getAvailableLanguagesForScripture(loaded, 'T20n1153')).toEqual([
      'zh-modern',
      'en',
      'ja',
      'ar',
    ]);
    expect(getAvailableLanguagesForScripture(loaded, 'canon:T19n0967')).toEqual([
      'zh-modern',
      'en',
    ]);
    expect(getAvailableLanguagesForScripture(loaded, 'T08n0235')).toEqual([]);
    // Prototype-safe against hand-crafted plain object manifests
    expect(getAvailableLanguagesForScripture(manifest, 'constructor')).toEqual([]);
    expect(getAvailableLanguagesForScripture(manifest, '__proto__')).toEqual([]);
    expect(getAvailableLanguagesForScripture(manifest, 'toString')).toEqual([]);
  });

  it('fetches manifest network-first with cache:no-cache (no query params) and evicts stale, legacy & prefix-colliding shards for both string and Request[] Cache.keys()', async () => {
    for (const asRequests of [false, true]) {
      resetTranslationServiceState();
      const { cachesMock, buckets } = createMockCacheStorage({ asRequests });
      vi.stubGlobal('caches', cachesMock);
      vi.stubGlobal('window', { caches: cachesMock });

      const preSeed = new Map<string, Response>([
        ['/_translations_cache_v1/manifest.json.gz', makeGzipResponse(makeSampleManifest({ version: '1.0.0' }))],
        [
          '/_translations_cache_v1/1.0.0/en/T/T20n1153.json.gz',
          makeGzipResponse(makeSampleTranslation({ id: 'T20n1153', lang: 'en' })),
        ],
        [
          '/_translations_cache_v1/en/T/T08n0251.json.gz',
          makeGzipResponse(makeSampleTranslation({ id: 'T08n0251', lang: 'en' })),
        ],
        [
          '/_translations_cache_v1/1.1.00/en/T/T08n0251.json.gz',
          makeGzipResponse(makeSampleTranslation({ id: 'T08n0251', lang: 'en' })),
        ],
        [
          '/_translations_cache_v1/1.1.0/ja/T/T08n0251.json.gz',
          makeGzipResponse(makeSampleTranslation({ id: 'T08n0251', lang: 'ja' })),
        ],
      ]);
      buckets.set(TRANSLATIONS_CACHE_BUCKET, preSeed);

      const seenCalls: Array<{ url: string; init?: RequestInit }> = [];
      const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
        seenCalls.push({ url: String(url), init });
        return makeGzipResponse(makeSampleManifest({ version: '1.1.0' }), 200);
      });
      vi.stubGlobal('fetch', fetchMock);

      const loaded = await loadTranslationManifest();
      expect(loaded?.version).toBe('1.1.0');
      expect(getCachedTranslationManifestVersion()).toBe('1.1.0');
      expect(seenCalls).toHaveLength(1);
      expect(seenCalls[0].url).toBe('/hf-cdn/translations/manifest.json.gz');
      expect(seenCalls[0].url).not.toContain('?');
      expect(seenCalls[0].init).toMatchObject({ cache: 'no-cache' });
      expect(seenCalls[0].init?.signal).toBeInstanceOf(AbortSignal);

      const store = buckets.get(TRANSLATIONS_CACHE_BUCKET)!;
      // Persisted manifest & active 1.1.0 shard MUST survive
      expect(store.has('/_translations_cache_v1/manifest.json.gz')).toBe(true);
      expect(store.has('/_translations_cache_v1/1.1.0/ja/T/T08n0251.json.gz')).toBe(true);
      // Stale 1.0.0, legacy unversioned, and prefix-colliding 1.1.00 MUST be evicted
      expect(store.has('/_translations_cache_v1/1.0.0/en/T/T20n1153.json.gz')).toBe(false);
      expect(store.has('/_translations_cache_v1/en/T/T08n0251.json.gz')).toBe(false);
      expect(store.has('/_translations_cache_v1/1.1.00/en/T/T08n0251.json.gz')).toBe(false);
    }
  });

  it('falls back to cached manifest offline across all 3 mirrors in order and automatically recovers when network returns', async () => {
    const { cachesMock, buckets } = createMockCacheStorage();
    vi.stubGlobal('caches', cachesMock);
    vi.stubGlobal('window', { caches: cachesMock });

    const frSample = makeSampleTranslation({ id: 'T19n0967', lang: 'fr', title: 'Sutra v1.0.0' });
    buckets.set(
      TRANSLATIONS_CACHE_BUCKET,
      new Map<string, Response>([
        ['/_translations_cache_v1/manifest.json.gz', makeGzipResponse(makeSampleManifest({ version: '1.0.0' }))],
        ['/_translations_cache_v1/1.0.0/fr/T/T19n0967.json.gz', makeGzipResponse(frSample)],
      ])
    );

    const offlineUrls: string[] = [];
    const offlineFetch = vi.fn(async (url: string) => {
      offlineUrls.push(String(url));
      throw new TypeError('Failed to fetch');
    });
    vi.stubGlobal('fetch', offlineFetch);

    // Offline manifest falls back cleanly to cached v1.0.0 after trying all 3 mirrors
    const offlineManifest = await loadTranslationManifest();
    expect(offlineManifest?.version).toBe('1.0.0');
    expect(offlineUrls).toEqual(TRANSLATION_BASES.map((b) => `${b}/manifest.json.gz`));

    // Cached v1.0.0 shard serves offline with ZERO additional network fetches
    offlineFetch.mockClear();
    const shardRes = await loadScriptureTranslation('T19n0967', 'fr');
    expect(shardRes.status).toBe('ready');
    if (shardRes.status === 'ready') {
      expect(shardRes.data.title).toBe('Sutra v1.0.0');
    }
    expect(offlineFetch).not.toHaveBeenCalled();

    // Restore network with v1.1.0 -> next loadTranslationManifest() auto-retries without needing forceRefresh
    const onlineFetch = vi.fn(async () => makeGzipResponse(makeSampleManifest({ version: '1.1.0' }), 200));
    vi.stubGlobal('fetch', onlineFetch);

    const recovered = await loadTranslationManifest();
    expect(recovered?.version).toBe('1.1.0');
    expect(onlineFetch).toHaveBeenCalledTimes(1);
    expect(buckets.get(TRANSLATIONS_CACHE_BUCKET)!.has('/_translations_cache_v1/1.0.0/fr/T/T19n0967.json.gz')).toBe(
      false
    );
  });

  it('scopes shard URLs (?v=) and CacheStorage keys by manifest version, invalidates memory LRU on forceRefresh, and supports explicit version + clearTranslationCaches', async () => {
    expect(buildTranslationShardCacheKey('en/T/T20n1153.json.gz', '1.1.0')).toBe(
      '/_translations_cache_v1/1.1.0/en/T/T20n1153.json.gz'
    );
    expect(buildTranslationShardCacheKey('en/T/T20n1153.json.gz', null)).toBe(
      '/_translations_cache_v1/en/T/T20n1153.json.gz'
    );
    const dotKey = buildTranslationShardCacheKey('en/T/T20n1153.json.gz', '.');
    const dotDotKey = buildTranslationShardCacheKey('en/T/T20n1153.json.gz', '..');
    expect(dotKey).toBe('/_translations_cache_v1/v_%2E/en/T/T20n1153.json.gz');
    expect(dotDotKey).toBe('/_translations_cache_v1/v_%2E%2E/en/T/T20n1153.json.gz');
    expect(new URL(dotKey, 'https://sarvakosa.com').pathname).toBe(dotKey);
    expect(new URL(dotDotKey, 'https://sarvakosa.com').pathname).toBe(dotDotKey);
    expect(buildTranslationShardUrl('/hf-cdn/translations', 'en/T/T20n1153.json.gz', '1.1.0')).toBe(
      '/hf-cdn/translations/en/T/T20n1153.json.gz?v=1.1.0'
    );
    expect(buildTranslationShardUrl('/hf-cdn/translations', 'en/T/T20n1153.json.gz', '')).toBe(
      '/hf-cdn/translations/en/T/T20n1153.json.gz'
    );

    const { cachesMock, buckets, deletedBuckets } = createMockCacheStorage();
    vi.stubGlobal('caches', cachesMock);
    vi.stubGlobal('window', { caches: cachesMock });

    let activeVersion = '1.0.0';
    const seenUrls: string[] = [];
    const fetchMock = vi.fn(async (url: string) => {
      const s = String(url);
      seenUrls.push(s);
      if (s.endsWith('/manifest.json.gz')) {
        return makeGzipResponse(makeSampleManifest({ version: activeVersion }), 200);
      }
      if (s.includes('?v=1.2.0')) {
        return makeGzipResponse(makeSampleTranslation({ title: 'Title v1.2.0' }), 200);
      }
      return makeGzipResponse(makeSampleTranslation({ title: `Title v${activeVersion}` }), 200);
    });
    vi.stubGlobal('fetch', fetchMock);

    // 1. Load v1.0.0 manifest & shard
    expect((await loadTranslationManifest())?.version).toBe('1.0.0');
    const r1 = await loadScriptureTranslation('T20n1153', 'en');
    expect(r1.status).toBe('ready');
    if (r1.status === 'ready') expect(r1.data.title).toBe('Title v1.0.0');
    expect(seenUrls).toEqual([
      '/hf-cdn/translations/manifest.json.gz',
      '/hf-cdn/translations/en/T/T20n1153.json.gz?v=1.0.0',
    ]);
    expect(buckets.get(TRANSLATIONS_CACHE_BUCKET)!.has('/_translations_cache_v1/1.0.0/en/T/T20n1153.json.gz')).toBe(
      true
    );

    // 2. Second loadTranslationManifest() without forceRefresh is session-memoized (0 fetches)
    seenUrls.length = 0;
    expect((await loadTranslationManifest())?.version).toBe('1.0.0');
    expect(seenUrls).toHaveLength(0);

    // 3. forceRefresh upgrades to v1.1.0, clears memory LRU & evicts 1.0.0 shard
    activeVersion = '1.1.0';
    expect((await loadTranslationManifest({ forceRefresh: true }))?.version).toBe('1.1.0');
    expect(buckets.get(TRANSLATIONS_CACHE_BUCKET)!.has('/_translations_cache_v1/1.0.0/en/T/T20n1153.json.gz')).toBe(
      false
    );

    const r2 = await loadScriptureTranslation('T20n1153', 'en');
    expect(r2.status).toBe('ready');
    if (r2.status === 'ready') expect(r2.data.title).toBe('Title v1.1.0');
    expect(seenUrls).toEqual([
      '/hf-cdn/translations/manifest.json.gz',
      '/hf-cdn/translations/en/T/T20n1153.json.gz?v=1.1.0',
    ]);
    expect(buckets.get(TRANSLATIONS_CACHE_BUCKET)!.has('/_translations_cache_v1/1.1.0/en/T/T20n1153.json.gz')).toBe(
      true
    );

    // 4. Explicit { version: '1.2.0' } fetches ?v=1.2.0 and caches under versioned key
    seenUrls.length = 0;
    const r3 = await loadScriptureTranslation('T20n1153', 'en', { version: '1.2.0' });
    expect(r3.status).toBe('ready');
    if (r3.status === 'ready') expect(r3.data.title).toBe('Title v1.2.0');
    expect(seenUrls).toEqual(['/hf-cdn/translations/en/T/T20n1153.json.gz?v=1.2.0']);
    expect(buckets.get(TRANSLATIONS_CACHE_BUCKET)!.has('/_translations_cache_v1/1.2.0/en/T/T20n1153.json.gz')).toBe(
      true
    );

    // 5. clearTranslationCaches resets memory + deletes CacheStorage bucket
    await clearTranslationCaches();
    expect(getCachedTranslationManifest()).toBeNull();
    expect(deletedBuckets).toContain(TRANSLATIONS_CACHE_BUCKET);
  });

  it('peeks local CacheStorage manifest with 0 network calls and awaits already-running manifestInFlight without duplicating requests', async () => {
    const { cachesMock, buckets } = createMockCacheStorage();
    vi.stubGlobal('caches', cachesMock);
    vi.stubGlobal('window', { caches: cachesMock });

    buckets.set(
      TRANSLATIONS_CACHE_BUCKET,
      new Map<string, Response>([
        ['/_translations_cache_v1/manifest.json.gz', makeGzipResponse(makeSampleManifest({ version: '1.1.0' }))],
        [
          '/_translations_cache_v1/1.1.0/en/T/T20n1153.json.gz',
          makeGzipResponse(makeSampleTranslation({ title: 'Cached Peek v1.1.0' })),
        ],
      ])
    );

    const failFetch = vi.fn(async () => {
      throw new TypeError('offline');
    });
    vi.stubGlobal('fetch', failFetch);

    // Direct call after reload without loadTranslationManifest() peeks local CacheStorage
    const peekHit = await loadScriptureTranslation('T20n1153', 'en');
    expect(peekHit.status).toBe('ready');
    if (peekHit.status === 'ready') expect(peekHit.data.title).toBe('Cached Peek v1.1.0');
    expect(failFetch).not.toHaveBeenCalled();
    // Peek MUST NOT mutate manifestCache so subsequent loadTranslationManifest() still hits network
    expect(getCachedTranslationManifest()).toBeNull();

    // Concurrent manifestInFlight + loadScriptureTranslation shares single manifest fetch
    resetTranslationServiceState();
    buckets.clear();
    let resolveManifest!: (resp: Response) => void;
    const manifestGate = new Promise<Response>((resolve) => {
      resolveManifest = resolve;
    });
    const requestedUrls: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn((url: string) => {
        const s = String(url);
        requestedUrls.push(s);
        if (s.endsWith('/manifest.json.gz')) {
          return manifestGate;
        }
        return Promise.resolve(makeGzipResponse(makeSampleTranslation({ title: 'Synced v1.1.0' }), 200));
      })
    );

    const manifestPromise = loadTranslationManifest();
    const shardPromise = loadScriptureTranslation('T20n1153', 'en');
    resolveManifest(makeGzipResponse(makeSampleManifest({ version: '1.1.0' }), 200));

    const [mRes, sRes] = await Promise.all([manifestPromise, shardPromise]);
    expect(mRes?.version).toBe('1.1.0');
    expect(sRes.status).toBe('ready');
    expect(requestedUrls).toEqual([
      '/hf-cdn/translations/manifest.json.gz',
      '/hf-cdn/translations/en/T/T20n1153.json.gz?v=1.1.0',
    ]);
  });

  it('deduplicates in-flight manifest loads, survives throwing keys()/delete(), and prevents stale manifest/shard race overwrites', async () => {
    // 1. In-flight manifest dedup + throwing keys()/delete() resilience
    const brokenEvictCaches = {
      open: vi.fn(async () => ({
        match: vi.fn(async () => undefined),
        put: vi.fn(async () => undefined),
        keys: vi.fn(() => {
          throw new Error('keys blocked');
        }),
        delete: vi.fn(async () => {
          throw new Error('delete blocked');
        }),
      })),
    };
    vi.stubGlobal('caches', brokenEvictCaches);
    vi.stubGlobal('window', { caches: brokenEvictCaches });

    const dedupFetch = vi.fn(async () => makeGzipResponse(makeSampleManifest({ version: '1.1.0' }), 200));
    vi.stubGlobal('fetch', dedupFetch);
    const [m1, m2] = await Promise.all([loadTranslationManifest(), loadTranslationManifest()]);
    expect(m1?.version).toBe('1.1.0');
    expect(m2?.version).toBe('1.1.0');
    expect(dedupFetch).toHaveBeenCalledTimes(1);

    // 2. Concurrent forceRefresh race: slow v1.0.0 manifest MUST NOT overwrite newer v1.1.0
    resetTranslationServiceState();
    const { cachesMock, buckets } = createMockCacheStorage();
    vi.stubGlobal('caches', cachesMock);
    vi.stubGlobal('window', { caches: cachesMock });

    let resolveSlowV1!: (resp: Response) => void;
    const slowV1Gate = new Promise<Response>((resolve) => {
      resolveSlowV1 = resolve;
    });
    let manifestCallCount = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn((url: string) => {
        const s = String(url);
        if (s.endsWith('/manifest.json.gz')) {
          manifestCallCount += 1;
          if (manifestCallCount === 1) {
            return slowV1Gate;
          }
          return Promise.resolve(makeGzipResponse(makeSampleManifest({ version: '1.1.0' }), 200));
        }
        return Promise.resolve(makeGzipResponse(makeSampleTranslation({ title: 'v1.1.0 shard' }), 200));
      })
    );

    const slowManifestP = loadTranslationManifest();
    const fastRefreshP = loadTranslationManifest({ forceRefresh: true });
    expect((await fastRefreshP)?.version).toBe('1.1.0');
    // Seed a v1.1.0 shard before slow v1.0.0 settles
    await loadScriptureTranslation('T20n1153', 'en');
    expect(buckets.get(TRANSLATIONS_CACHE_BUCKET)!.has('/_translations_cache_v1/1.1.0/en/T/T20n1153.json.gz')).toBe(
      true
    );

    resolveSlowV1(makeGzipResponse(makeSampleManifest({ version: '1.0.0' }), 200));
    const settledSlow = await slowManifestP;
    expect(settledSlow?.version).toBe('1.1.0');
    expect(getCachedTranslationManifestVersion()).toBe('1.1.0');
    expect(buckets.get(TRANSLATIONS_CACHE_BUCKET)!.has('/_translations_cache_v1/1.1.0/en/T/T20n1153.json.gz')).toBe(
      true
    );

    // 3. Stale-version shard fetch completing after forceRefresh MUST NOT repopulate CacheStorage
    resetTranslationServiceState();
    buckets.clear();
    let resolveSlowShard!: (resp: Response) => void;
    const slowShardGate = new Promise<Response>((resolve) => {
      resolveSlowShard = resolve;
    });
    let currentVer = '1.0.0';
    vi.stubGlobal(
      'fetch',
      vi.fn((url: string) => {
        const s = String(url);
        if (s.endsWith('/manifest.json.gz')) {
          return Promise.resolve(makeGzipResponse(makeSampleManifest({ version: currentVer }), 200));
        }
        if (s.includes('?v=1.0.0')) {
          return slowShardGate;
        }
        return Promise.resolve(makeGzipResponse(makeSampleTranslation({ title: 'Fresh v1.1.0' }), 200));
      })
    );

    await loadTranslationManifest();
    const staleShardPromise = loadScriptureTranslation('T20n1153', 'en');
    currentVer = '1.1.0';
    await loadTranslationManifest({ forceRefresh: true });

    resolveSlowShard(makeGzipResponse(makeSampleTranslation({ title: 'Stale v1.0.0' }), 200));
    await staleShardPromise;
    expect(buckets.get(TRANSLATIONS_CACHE_BUCKET)!.has('/_translations_cache_v1/1.0.0/en/T/T20n1153.json.gz')).toBe(
      false
    );
  });

  it('prevents WHATWG URL dot-segment collapse and prefix escape for "." and ".." versions under browser Request normalization (C1-1)', async () => {
    // Bijective separation: literal 'v_%2E' / 'v_%2E%2E' MUST NOT collide with '.' / '..'
    expect(buildTranslationShardCacheKey('en/T/T20n1153.json.gz', 'v_%2E')).toBe(
      '/_translations_cache_v1/v_%252E/en/T/T20n1153.json.gz'
    );
    expect(buildTranslationShardCacheKey('en/T/T20n1153.json.gz', 'v_%2E%2E')).toBe(
      '/_translations_cache_v1/v_%252E%252E/en/T/T20n1153.json.gz'
    );

    const origin = 'https://sarvakosa.com';
    // Real browser CacheStorage normalizes every key via WHATWG `new URL(key, origin)` / `new Request`
    const createWhatwgCacheStorage = () => {
      const store = new Map<string, Response>();
      const norm = (req: unknown): string => {
        const raw =
          typeof req === 'string'
            ? req
            : req && typeof req === 'object' && 'url' in req
              ? String((req as { url: unknown }).url)
              : String(req);
        return new URL(raw, origin).pathname;
      };
      const cachesMock = {
        open: vi.fn(async () => ({
          match: vi.fn(async (req: unknown) => store.get(norm(req))?.clone()),
          put: vi.fn(async (req: unknown, resp: Response) => {
            store.set(norm(req), resp.clone());
          }),
          keys: vi.fn(async () => [...store.keys()].map((k) => new Request(`${origin}${k}`))),
          delete: vi.fn(async (req: unknown) => store.delete(norm(req))),
        })),
      };
      return { cachesMock, store };
    };

    for (const dotVer of ['.', '..'] as const) {
      resetTranslationServiceState();
      const { cachesMock, store } = createWhatwgCacheStorage();
      vi.stubGlobal('caches', cachesMock);
      vi.stubGlobal('window', { caches: cachesMock });

      let activeVersion: string = dotVer;
      vi.stubGlobal(
        'fetch',
        vi.fn(async (url: string) => {
          const s = String(url);
          if (s.endsWith('/manifest.json.gz')) {
            return makeGzipResponse(makeSampleManifest({ version: activeVersion }), 200);
          }
          return makeGzipResponse(makeSampleTranslation({ title: `Shard ${activeVersion}` }), 200);
        })
      );

      expect((await loadTranslationManifest())?.version).toBe(dotVer);
      const res = await loadScriptureTranslation('T20n1153', 'en');
      expect(res.status).toBe('ready');

      const expectedKey = buildTranslationShardCacheKey('en/T/T20n1153.json.gz', dotVer);
      const whatwgPath = new URL(expectedKey, origin).pathname;
      expect(whatwgPath).toBe(expectedKey);
      expect(whatwgPath.startsWith('/_translations_cache_v1/')).toBe(true);
      expect(whatwgPath).not.toBe('/_translations_cache_v1/en/T/T20n1153.json.gz');
      expect(store.has(expectedKey)).toBe(true);
      expect(store.has('/en/T/T20n1153.json.gz')).toBe(false);
      expect(store.has('/_translations_cache_v1/en/T/T20n1153.json.gz')).toBe(false);

      // Same-version forceRefresh MUST NOT self-evict the active shard
      expect((await loadTranslationManifest({ forceRefresh: true }))?.version).toBe(dotVer);
      expect(store.has(expectedKey)).toBe(true);

      // Upgrading to 1.1.0 MUST cleanly evict the '.'/'..' shard with zero leaked keys
      activeVersion = '1.1.0';
      expect((await loadTranslationManifest({ forceRefresh: true }))?.version).toBe('1.1.0');
      expect(store.has(expectedKey)).toBe(false);
      expect([...store.keys()]).toEqual(['/_translations_cache_v1/manifest.json.gz']);
    }
  });

  it('blocks stale re-insertion when explicit { version } runs while forceRefresh is in-flight OR when reset runs mid-flight (C1-2)', async () => {
    const { cachesMock, buckets } = createMockCacheStorage();
    vi.stubGlobal('caches', cachesMock);
    vi.stubGlobal('window', { caches: cachesMock });

    let resolveRefresh!: (resp: Response) => void;
    const refreshGate = new Promise<Response>((resolve) => {
      resolveRefresh = resolve;
    });
    let resolveExplicitShard!: (resp: Response) => void;
    const explicitShardGate = new Promise<Response>((resolve) => {
      resolveExplicitShard = resolve;
    });

    let manifestCalls = 0;
    let shardCalls = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn((url: string) => {
        const s = String(url);
        if (s.endsWith('/manifest.json.gz')) {
          manifestCalls += 1;
          if (manifestCalls === 1) {
            return Promise.resolve(makeGzipResponse(makeSampleManifest({ version: '1.0.0' }), 200));
          }
          return refreshGate;
        }
        shardCalls += 1;
        if (shardCalls === 1) {
          return explicitShardGate;
        }
        return Promise.resolve(makeGzipResponse(makeSampleTranslation({ title: 'Fresh Reload' }), 200));
      })
    );

    // 1. Seed v1.0.0
    expect((await loadTranslationManifest())?.version).toBe('1.0.0');
    // 2. Start forceRefresh (1.0.0 -> 1.1.0) so it is in-flight
    const refreshP = loadTranslationManifest({ forceRefresh: true });
    // 3. While forceRefresh is pending, start explicit { version: '1.0.0' } shard fetch
    const explicitP = loadScriptureTranslation('T20n1153', 'en', { version: '1.0.0' });
    // 4. Complete forceRefresh -> commits v1.1.0, clears memory, evicts stale entries
    resolveRefresh(makeGzipResponse(makeSampleManifest({ version: '1.1.0' }), 200));
    expect((await refreshP)?.version).toBe('1.1.0');
    // 5. Resolve slow explicit v1.0.0 shard -> MUST NOT re-insert into CacheStorage OR memory cache
    resolveExplicitShard(makeGzipResponse(makeSampleTranslation({ title: 'Stale Explicit v1.0.0' }), 200));
    const explicitRes = await explicitP;
    expect(explicitRes.status).toBe('ready');

    const store = buckets.get(TRANSLATIONS_CACHE_BUCKET)!;
    expect(store.has('/_translations_cache_v1/1.0.0/en/T/T20n1153.json.gz')).toBe(false);

    // Verify memory cache was NOT poisoned: requesting explicit 1.0.0 again MUST trigger a new fetch (shardCalls === 2)
    const afterRes = await loadScriptureTranslation('T20n1153', 'en', { version: '1.0.0' });
    expect(afterRes.status).toBe('ready');
    if (afterRes.status === 'ready') expect(afterRes.data.title).toBe('Fresh Reload');
    expect(shardCalls).toBe(2);

    // 6. Mid-flight resetTranslationServiceState() during implicit fetch MUST NOT poison memory or CacheStorage
    resetTranslationServiceState();
    buckets.clear();
    let resolveMidResetShard!: (resp: Response) => void;
    const midResetGate = new Promise<Response>((resolve) => {
      resolveMidResetShard = resolve;
    });
    let resetShardCalls = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn((url: string) => {
        const s = String(url);
        if (s.endsWith('/manifest.json.gz')) {
          return Promise.resolve(makeGzipResponse(makeSampleManifest({ version: '1.1.0' }), 200));
        }
        resetShardCalls += 1;
        if (resetShardCalls === 1) return midResetGate;
        return Promise.resolve(makeGzipResponse(makeSampleTranslation({ title: 'Post-Reset Fresh' }), 200));
      })
    );
    await loadTranslationManifest();
    const inFlightBeforeReset = loadScriptureTranslation('T20n1153', 'en');
    resetTranslationServiceState();
    resolveMidResetShard(makeGzipResponse(makeSampleTranslation({ title: 'Pre-Reset Stale' }), 200));
    await inFlightBeforeReset;

    expect(buckets.get(TRANSLATIONS_CACHE_BUCKET)?.has('/_translations_cache_v1/1.1.0/en/T/T20n1153.json.gz')).toBe(
      false
    );
    const postReset = await loadScriptureTranslation('T20n1153', 'en');
    expect(postReset.status).toBe('ready');
    if (postReset.status === 'ready') expect(postReset.data.title).toBe('Post-Reset Fresh');
    expect(resetShardCalls).toBe(2);
  });

  it('prevents CacheStorage and memory poisoning when forceRefresh completes mid-await writeToCacheSafe() (C1-3)', async () => {
    const store = new Map<string, Response>();
    let releaseStalePut!: () => void;
    let notifyStalePutEntered!: () => void;
    const stalePutEntered = new Promise<void>((resolve) => {
      notifyStalePutEntered = resolve;
    });
    const stalePutGate = new Promise<void>((resolve) => {
      releaseStalePut = resolve;
    });

    const norm = (req: unknown): string =>
      typeof req === 'string'
        ? req.split(/[?#]/, 1)[0]
        : new URL((req as { url: string }).url).pathname;

    const cachesMock = {
      open: vi.fn(async () => ({
        match: vi.fn(async (req: unknown) => store.get(norm(req))?.clone()),
        put: vi.fn(async (req: unknown, resp: Response) => {
          const key = norm(req);
          if (key === '/_translations_cache_v1/1.0.0/en/T/T20n1153.json.gz') {
            notifyStalePutEntered();
            await stalePutGate;
          }
          store.set(key, resp.clone());
        }),
        keys: vi.fn(async () => [...store.keys()]),
        delete: vi.fn(async (req: unknown) => store.delete(norm(req))),
      })),
    };
    vi.stubGlobal('caches', cachesMock);
    vi.stubGlobal('window', { caches: cachesMock });

    let activeVersion = '1.0.0';
    let shardFetches = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        const s = String(url);
        if (s.endsWith('/manifest.json.gz')) {
          return makeGzipResponse(makeSampleManifest({ version: activeVersion }), 200);
        }
        shardFetches += 1;
        return makeGzipResponse(makeSampleTranslation({ title: `Title v${activeVersion}` }), 200);
      })
    );

    // 1. Load v1.0.0 manifest & start v1.0.0 shard fetch, pausing inside async cache.put()
    expect((await loadTranslationManifest())?.version).toBe('1.0.0');
    const staleShardP = loadScriptureTranslation('T20n1153', 'en');
    await stalePutEntered;

    // 2. While cache.put() is suspended, upgrade manifest to v1.1.0 (eviction runs before put resumes)
    activeVersion = '1.1.0';
    expect((await loadTranslationManifest({ forceRefresh: true }))?.version).toBe('1.1.0');

    // 3. Resume the suspended v1.0.0 cache.put()
    releaseStalePut();
    await staleShardP;

    // Stale 1.0.0 shard MUST be cleaned up from CacheStorage
    expect(store.has('/_translations_cache_v1/1.0.0/en/T/T20n1153.json.gz')).toBe(false);

    // Memory cache MUST NOT be poisoned (neither for 1.1.0 nor for explicit 1.0.0)
    const freshV11 = await loadScriptureTranslation('T20n1153', 'en');
    expect(freshV11.status).toBe('ready');
    if (freshV11.status === 'ready') expect(freshV11.data.title).toBe('Title v1.1.0');
    expect(shardFetches).toBe(2);

    const checkNoStaleMem = await loadScriptureTranslation('T20n1153', 'en', { version: '1.0.0' });
    expect(checkNoStaleMem.status).toBe('ready');
    expect(shardFetches).toBe(3);
  });

  it('reconciles MANIFEST_CACHE_KEY on mid-await writeToCacheSafe() forceRefresh clobber, 3-way refresh overlap, post-clear resurrection, and throwing/missing cache.delete (I2-1)', async () => {
    const norm = (req: unknown): string =>
      typeof req === 'string'
        ? req.split(/[?#]/, 1)[0]
        : new URL((req as { url: string }).url).pathname;

    // 1. Clobber race: m1 (v1.0.0) pauses inside cache.put(MANIFEST_CACHE_KEY) while forceRefresh commits v1.1.0
    {
      const store = new Map<string, Response>();
      let enteredM1Put!: () => void;
      let releaseM1Put!: () => void;
      const m1PutEntered = new Promise<void>((resolve) => {
        enteredM1Put = resolve;
      });
      const m1PutGate = new Promise<void>((resolve) => {
        releaseM1Put = resolve;
      });
      let manifestPutCount = 0;

      const cachesMock = {
        open: vi.fn(async () => ({
          match: vi.fn(async (req: unknown) => store.get(norm(req))?.clone()),
          put: vi.fn(async (req: unknown, resp: Response) => {
            const key = norm(req);
            if (key === '/_translations_cache_v1/manifest.json.gz') {
              manifestPutCount += 1;
              if (manifestPutCount === 1) {
                enteredM1Put();
                await m1PutGate;
              }
            }
            store.set(key, resp.clone());
          }),
          keys: vi.fn(async () => [...store.keys()]),
          delete: vi.fn(async (req: unknown) => store.delete(norm(req))),
        })),
        delete: vi.fn(async () => {
          store.clear();
          return true;
        }),
      };
      vi.stubGlobal('caches', cachesMock);
      vi.stubGlobal('window', { caches: cachesMock });

      let manifestFetchCount = 0;
      vi.stubGlobal(
        'fetch',
        vi.fn(async () => {
          manifestFetchCount += 1;
          const ver = manifestFetchCount === 1 ? '1.0.0' : '1.1.0';
          return makeGzipResponse(makeSampleManifest({ version: ver }), 200);
        })
      );

      const m1P = loadTranslationManifest();
      await m1PutEntered;

      const m2 = await loadTranslationManifest({ forceRefresh: true });
      expect(m2?.version).toBe('1.1.0');

      releaseM1Put();
      const m1 = await m1P;
      expect(m1?.version).toBe('1.1.0');
      expect(getCachedTranslationManifestVersion()).toBe('1.1.0');

      // Simulate offline reload: CacheStorage MUST still serve v1.1.0 (NOT stale v1.0.0)
      resetTranslationServiceState();
      vi.stubGlobal(
        'fetch',
        vi.fn(async () => {
          throw new TypeError('offline');
        })
      );
      const offlineReload = await loadTranslationManifest();
      expect(offlineReload?.version).toBe('1.1.0');
    }

    // 2. Post-clear resurrection race: m1 pauses inside cache.put(MANIFEST_CACHE_KEY) while clearTranslationCaches() runs
    {
      resetTranslationServiceState();
      const store = new Map<string, Response>();
      let enteredM1Put!: () => void;
      let releaseM1Put!: () => void;
      const m1PutEntered = new Promise<void>((resolve) => {
        enteredM1Put = resolve;
      });
      const m1PutGate = new Promise<void>((resolve) => {
        releaseM1Put = resolve;
      });
      let openCount = 0;

      const cachesMock = {
        open: vi.fn(async () => {
          openCount += 1;
          return {
            match: vi.fn(async (req: unknown) => store.get(norm(req))?.clone()),
            put: vi.fn(async (req: unknown, resp: Response) => {
              const key = norm(req);
              if (key === '/_translations_cache_v1/manifest.json.gz') {
                enteredM1Put();
                await m1PutGate;
              }
              store.set(key, resp.clone());
            }),
            keys: vi.fn(async () => [...store.keys()]),
            delete: vi.fn(async (req: unknown) => store.delete(norm(req))),
          };
        }),
        delete: vi.fn(async () => {
          store.clear();
          return true;
        }),
      };
      vi.stubGlobal('caches', cachesMock);
      vi.stubGlobal('window', { caches: cachesMock });
      vi.stubGlobal(
        'fetch',
        vi.fn(async () => makeGzipResponse(makeSampleManifest({ version: '1.0.0' }), 200))
      );

      const m1P = loadTranslationManifest();
      await m1PutEntered;
      expect(openCount).toBe(1);

      await clearTranslationCaches();
      releaseM1Put();
      await m1P;

      expect(store.has('/_translations_cache_v1/manifest.json.gz')).toBe(false);
      expect(getCachedTranslationManifest()).toBeNull();
      // Reconciliation MUST NOT call caches.open() and recreate the deleted bucket
      expect(openCount).toBe(1);
    }

    // 3. 3-way overlap: m3 (v1.2.0) commits while m1's repair put (v1.1.0) is in-flight -> converges to v1.2.0
    {
      resetTranslationServiceState();
      const store = new Map<string, Response>();
      let enteredInitialPut!: () => void;
      let releaseInitialPut!: () => void;
      let enteredRepairPut!: () => void;
      let releaseRepairPut!: () => void;
      const initialPutEntered = new Promise<void>((resolve) => {
        enteredInitialPut = resolve;
      });
      const initialPutGate = new Promise<void>((resolve) => {
        releaseInitialPut = resolve;
      });
      const repairPutEntered = new Promise<void>((resolve) => {
        enteredRepairPut = resolve;
      });
      const repairPutGate = new Promise<void>((resolve) => {
        releaseRepairPut = resolve;
      });
      let putCount = 0;

      const cachesMock = {
        open: vi.fn(async () => ({
          match: vi.fn(async (req: unknown) => store.get(norm(req))?.clone()),
          put: vi.fn(async (req: unknown, resp: Response) => {
            const key = norm(req);
            if (key === '/_translations_cache_v1/manifest.json.gz') {
              putCount += 1;
              if (putCount === 1) {
                enteredInitialPut();
                await initialPutGate;
              } else if (putCount === 3) {
                enteredRepairPut();
                await repairPutGate;
              }
            }
            store.set(key, resp.clone());
          }),
          keys: vi.fn(async () => [...store.keys()]),
          delete: vi.fn(async (req: unknown) => store.delete(norm(req))),
        })),
      };
      vi.stubGlobal('caches', cachesMock);
      vi.stubGlobal('window', { caches: cachesMock });

      const versions = ['1.0.0', '1.1.0', '1.2.0'];
      let fetchIdx = 0;
      vi.stubGlobal(
        'fetch',
        vi.fn(async () => makeGzipResponse(makeSampleManifest({ version: versions[fetchIdx++] }), 200))
      );

      const m1P = loadTranslationManifest();
      await initialPutEntered;
      expect((await loadTranslationManifest({ forceRefresh: true }))?.version).toBe('1.1.0');
      releaseInitialPut();
      await repairPutEntered;
      expect((await loadTranslationManifest({ forceRefresh: true }))?.version).toBe('1.2.0');
      releaseRepairPut();
      await m1P;

      resetTranslationServiceState();
      vi.stubGlobal(
        'fetch',
        vi.fn(async () => {
          throw new TypeError('offline');
        })
      );
      expect((await loadTranslationManifest())?.version).toBe('1.2.0');
    }

    // 4. Resilience when cache.delete throws synchronously, rejects asynchronously, or is undefined during reconciliation
    for (const deleteImpl of [
      () => {
        throw new Error('sync delete failure');
      },
      async () => {
        throw new Error('async delete failure');
      },
      undefined,
    ]) {
      resetTranslationServiceState();
      let enteredPut!: () => void;
      let releasePut!: () => void;
      const putEntered = new Promise<void>((resolve) => {
        enteredPut = resolve;
      });
      const putGate = new Promise<void>((resolve) => {
        releasePut = resolve;
      });

      const cacheObj: Record<string, unknown> = {
        match: vi.fn(async () => undefined),
        put: vi.fn(async () => {
          enteredPut();
          await putGate;
        }),
      };
      if (deleteImpl !== undefined) {
        cacheObj.delete = vi.fn(deleteImpl);
      }

      const cachesMock = {
        open: vi.fn(async () => cacheObj),
        delete: vi.fn(async () => true),
      };
      vi.stubGlobal('caches', cachesMock);
      vi.stubGlobal('window', { caches: cachesMock });
      vi.stubGlobal(
        'fetch',
        vi.fn(async () => makeGzipResponse(makeSampleManifest({ version: '1.0.0' }), 200))
      );

      const m1P = loadTranslationManifest();
      await putEntered;
      await clearTranslationCaches();
      releasePut();
      const res = await m1P;
      expect(res?.version).toBe('1.0.0');
      expect(getCachedTranslationManifest()).toBeNull();
    }
  });

  it('rejects lone UTF-16 surrogates in manifest.version and explicit { version } without state corruption or URIError while preserving valid astral pairs (I2-2)', async () => {
    const { cachesMock, buckets, putCalls } = createMockCacheStorage();
    vi.stubGlobal('caches', cachesMock);
    vi.stubGlobal('window', { caches: cachesMock });

    const badSurrogateJson =
      '{"version":"\\uD800","generatedAt":"2026-12-04T00:00:00Z","models":{},"languages":["en"],"scriptures":{"T20n1153":["en"]},"counts":{"en":1}}';

    // 1. Mirror 1 returns lone surrogate "\uD800", Mirror 2 returns valid "1.1.0" -> clean fallback without corrupting state
    let mirrorCalls = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        mirrorCalls += 1;
        if (mirrorCalls === 1) {
          return makeGzipResponse(badSurrogateJson, 200);
        }
        return makeGzipResponse(makeSampleManifest({ version: '1.1.0' }), 200);
      })
    );

    const recovered = await loadTranslationManifest();
    expect(recovered?.version).toBe('1.1.0');
    expect(getCachedTranslationManifestVersion()).toBe('1.1.0');
    expect(mirrorCalls).toBe(2);
    expect(putCalls).toHaveLength(1);

    // 2. All 3 mirrors return lone UTF-16 surrogates -> returns null with empty CacheStorage & null manifestCache
    resetTranslationServiceState();
    buckets.clear();
    putCalls.length = 0;
    const badMirrorPayloads = [
      '{"version":"\\uD800","generatedAt":"2026-12-04T00:00:00Z","models":{},"languages":["en"],"scriptures":{"T20n1153":["en"]},"counts":{"en":1}}',
      '{"version":"\\uDFFF","generatedAt":"2026-12-04T00:00:00Z","models":{},"languages":["en"],"scriptures":{"T20n1153":["en"]},"counts":{"en":1}}',
      '{"version":"1.0.\\uDC00","generatedAt":"2026-12-04T00:00:00Z","models":{},"languages":["en"],"scriptures":{"T20n1153":["en"]},"counts":{"en":1}}',
    ];
    let badIdx = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => makeGzipResponse(badMirrorPayloads[badIdx++], 200))
    );

    expect(await loadTranslationManifest()).toBeNull();
    expect(getCachedTranslationManifest()).toBeNull();
    expect(putCalls).toHaveLength(0);
    expect(buckets.get(TRANSLATIONS_CACHE_BUCKET)?.size ?? 0).toBe(0);

    // 3. Direct helpers & explicit { version: '\uD800' } NEVER throw URIError
    for (const badVer of ['\uD800', '\uDFFF', '1.0.\uD800', '\uDC00\uD800']) {
      expect(buildTranslationShardCacheKey('en/T/T20n1153.json.gz', badVer)).toBe(
        '/_translations_cache_v1/en/T/T20n1153.json.gz'
      );
      expect(buildTranslationShardUrl('/hf-cdn/translations', 'en/T/T20n1153.json.gz', badVer)).toBe(
        '/hf-cdn/translations/en/T/T20n1153.json.gz'
      );
    }

    // Pre-seeded corrupt CacheStorage manifest with lone surrogate is ignored safely offline
    buckets.set(
      TRANSLATIONS_CACHE_BUCKET,
      new Map<string, Response>([
        ['/_translations_cache_v1/manifest.json.gz', makeGzipResponse(badSurrogateJson, 200)],
      ])
    );
    const seenShardUrls: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        seenShardUrls.push(String(url));
        return makeGzipResponse(makeSampleTranslation({ title: 'Safe After Bad Version' }), 200);
      })
    );
    const explicitBadRes = await loadScriptureTranslation('T20n1153', 'en', { version: '\uD800' });
    expect(explicitBadRes.status).toBe('ready');
    if (explicitBadRes.status === 'ready') {
      expect(explicitBadRes.data.title).toBe('Safe After Bad Version');
    }
    expect(seenShardUrls).toEqual(['/hf-cdn/translations/en/T/T20n1153.json.gz']);

    // 4. Valid UTF-16 astral surrogate pair encodes cleanly without rejection
    const astralVer = '1.1.0-\uD83D\uDE00';
    expect(buildTranslationShardCacheKey('en/T/T20n1153.json.gz', astralVer)).toBe(
      '/_translations_cache_v1/1.1.0-%F0%9F%98%80/en/T/T20n1153.json.gz'
    );
    expect(buildTranslationShardUrl('/hf-cdn/translations', 'en/T/T20n1153.json.gz', astralVer)).toBe(
      '/hf-cdn/translations/en/T/T20n1153.json.gz?v=1.1.0-%F0%9F%98%80'
    );
    resetTranslationServiceState();
    buckets.clear();
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => makeGzipResponse(makeSampleManifest({ version: astralVer }), 200))
    );
    expect((await loadTranslationManifest())?.version).toBe(astralVer);
  });

  it('preserves MANIFEST_CACHE_KEY on cold-start forceRefresh offline fallback without explicit clear (I3-1: R6 & R6b)', async () => {
    const norm = (req: unknown): string =>
      typeof req === 'string'
        ? req.split(/[?#]/, 1)[0]
        : new URL((req as { url: string }).url).pathname;

    for (const preSeedOfflineV100 of [true, false]) {
      resetTranslationServiceState();
      const store = new Map<string, Response>();
      if (preSeedOfflineV100) {
        store.set(
          '/_translations_cache_v1/manifest.json.gz',
          makeGzipResponse(makeSampleManifest({ version: '1.0.0' }), 200)
        );
      }

      let enteredM1Put!: () => void;
      let releaseM1Put!: () => void;
      const m1PutEntered = new Promise<void>((resolve) => {
        enteredM1Put = resolve;
      });
      const m1PutGate = new Promise<void>((resolve) => {
        releaseM1Put = resolve;
      });

      let enteredM2Fetch!: () => void;
      let releaseM2Fetch!: () => void;
      const m2FetchEntered = new Promise<void>((resolve) => {
        enteredM2Fetch = resolve;
      });
      const m2FetchGate = new Promise<void>((resolve) => {
        releaseM2Fetch = resolve;
      });

      let delCount = 0;
      const cachesMock = {
        open: vi.fn(async () => ({
          match: vi.fn(async (req: unknown) => store.get(norm(req))?.clone()),
          put: vi.fn(async (req: unknown, resp: Response) => {
            const key = norm(req);
            if (key === '/_translations_cache_v1/manifest.json.gz') {
              enteredM1Put();
              await m1PutGate;
            }
            store.set(key, resp.clone());
          }),
          keys: vi.fn(async () => [...store.keys()]),
          delete: vi.fn(async (req: unknown) => {
            delCount += 1;
            return store.delete(norm(req));
          }),
        })),
      };
      vi.stubGlobal('caches', cachesMock);
      vi.stubGlobal('window', { caches: cachesMock });

      let fetchCalls = 0;
      vi.stubGlobal(
        'fetch',
        vi.fn(async () => {
          fetchCalls += 1;
          if (fetchCalls === 1) {
            return makeGzipResponse(makeSampleManifest({ version: '1.1.0' }), 200);
          }
          if (fetchCalls === 2) {
            enteredM2Fetch();
            await m2FetchGate;
          }
          throw new TypeError('offline');
        })
      );

      // Cold start (manifestCache === null): m1 fetches v1.1.0 and pauses inside cache.put()
      expect(getCachedTranslationManifest()).toBeNull();
      const m1P = loadTranslationManifest();
      await m1PutEntered;

      // Concurrent forceRefresh starts while m1 is paused in put (no clearTranslationCaches() called)
      const m2P = loadTranslationManifest({ forceRefresh: true });
      await m2FetchEntered;

      // m1 resumes put, sees !isLatest(), MUST NOT delete MANIFEST_CACHE_KEY when snapClearSeq === startClearSeq
      releaseM1Put();
      const m1 = await m1P;
      expect(m1?.version).toBe('1.1.0');
      expect(delCount).toBe(0);
      expect(store.has('/_translations_cache_v1/manifest.json.gz')).toBe(true);

      // m2 fails offline across all 3 mirrors -> falls back cleanly to preserved CacheStorage manifest v1.1.0
      releaseM2Fetch();
      const m2 = await m2P;
      expect(m2?.version).toBe('1.1.0');
      expect(delCount).toBe(0);
      expect(store.has('/_translations_cache_v1/manifest.json.gz')).toBe(true);
      expect(getCachedTranslationManifestVersion()).toBe('1.1.0');
    }
  });

  it('repairs MANIFEST_CACHE_KEY when an overlapping reconcile delete (R7) or repair put (R8) completes during a newer writeToCacheSafe (I3-2)', async () => {
    const norm = (req: unknown): string =>
      typeof req === 'string'
        ? req.split(/[?#]/, 1)[0]
        : new URL((req as { url: string }).url).pathname;

    // 1. R7: m1 reconcile cache.delete deletes m2's v1.2.0 and resolves before m2's put ack resolves
    {
      resetTranslationServiceState();
      const store = new Map<string, Response>();
      let enteredM1Put!: () => void;
      let releaseM1Put!: () => void;
      let enteredM1Del!: () => void;
      let releaseM1Del!: () => void;
      let enteredM2PutAck!: () => void;
      let releaseM2PutAck!: () => void;

      const m1PutEntered = new Promise<void>((resolve) => {
        enteredM1Put = resolve;
      });
      const m1PutGate = new Promise<void>((resolve) => {
        releaseM1Put = resolve;
      });
      const m1DelEntered = new Promise<void>((resolve) => {
        enteredM1Del = resolve;
      });
      const m1DelGate = new Promise<void>((resolve) => {
        releaseM1Del = resolve;
      });
      const m2PutAckEntered = new Promise<void>((resolve) => {
        enteredM2PutAck = resolve;
      });
      const m2PutAckGate = new Promise<void>((resolve) => {
        releaseM2PutAck = resolve;
      });

      let putCount = 0;
      let delCount = 0;
      const cachesMock = {
        open: vi.fn(async () => ({
          match: vi.fn(async (req: unknown) => store.get(norm(req))?.clone()),
          put: vi.fn(async (req: unknown, resp: Response) => {
            const key = norm(req);
            if (key === '/_translations_cache_v1/manifest.json.gz') {
              putCount += 1;
              if (putCount === 1) {
                enteredM1Put();
                await m1PutGate;
                store.set(key, resp.clone());
                return;
              }
              if (putCount === 2) {
                // m2 writes v1.2.0 to store, then pauses waiting for async put acknowledgement
                store.set(key, resp.clone());
                enteredM2PutAck();
                await m2PutAckGate;
                return;
              }
            }
            store.set(key, resp.clone());
          }),
          keys: vi.fn(async () => [...store.keys()]),
          delete: vi.fn(async (req: unknown) => {
            const key = norm(req);
            delCount += 1;
            if (delCount === 1) {
              enteredM1Del();
              await m1DelGate;
            }
            return store.delete(key);
          }),
        })),
        delete: vi.fn(async () => {
          store.clear();
          return true;
        }),
      };
      vi.stubGlobal('caches', cachesMock);
      vi.stubGlobal('window', { caches: cachesMock });

      let fetchCount = 0;
      vi.stubGlobal(
        'fetch',
        vi.fn(async () => {
          fetchCount += 1;
          const ver = fetchCount === 1 ? '1.0.0' : '1.2.0';
          return makeGzipResponse(makeSampleManifest({ version: ver }), 200);
        })
      );

      const m1P = loadTranslationManifest();
      await m1PutEntered;

      await clearTranslationCaches();
      releaseM1Put();
      await m1DelEntered;

      const m2P = loadTranslationManifest();
      await m2PutAckEntered;
      expect(store.has('/_translations_cache_v1/manifest.json.gz')).toBe(true);

      // m1's reconcile delete now deletes m2's v1.2.0 and finishes BEFORE m2's put ack resolves
      releaseM1Del();
      await m1P;
      expect(store.has('/_translations_cache_v1/manifest.json.gz')).toBe(false);

      // m2 resumes from writeToCacheSafe, detects post-completion manifestCacheOpSeq bump, and restores v1.2.0
      releaseM2PutAck();
      const m2 = await m2P;
      expect(m2?.version).toBe('1.2.0');
      expect(store.has('/_translations_cache_v1/manifest.json.gz')).toBe(true);

      resetTranslationServiceState();
      vi.stubGlobal(
        'fetch',
        vi.fn(async () => {
          throw new TypeError('offline');
        })
      );
      expect((await loadTranslationManifest())?.version).toBe('1.2.0');
    }

    // 2. R8: m1 reconcile repair put(v1.1.0) overwrites m3's v1.2.0 and resolves before m3's put ack resolves
    {
      resetTranslationServiceState();
      const store = new Map<string, Response>();
      let enteredM1Put!: () => void;
      let releaseM1Put!: () => void;
      let enteredM1Repair!: () => void;
      let releaseM1Repair!: () => void;
      let enteredM3PutAck!: () => void;
      let releaseM3PutAck!: () => void;

      const m1PutEntered = new Promise<void>((resolve) => {
        enteredM1Put = resolve;
      });
      const m1PutGate = new Promise<void>((resolve) => {
        releaseM1Put = resolve;
      });
      const m1RepairEntered = new Promise<void>((resolve) => {
        enteredM1Repair = resolve;
      });
      const m1RepairGate = new Promise<void>((resolve) => {
        releaseM1Repair = resolve;
      });
      const m3PutAckEntered = new Promise<void>((resolve) => {
        enteredM3PutAck = resolve;
      });
      const m3PutAckGate = new Promise<void>((resolve) => {
        releaseM3PutAck = resolve;
      });

      let putCount = 0;
      const cachesMock = {
        open: vi.fn(async () => ({
          match: vi.fn(async (req: unknown) => store.get(norm(req))?.clone()),
          put: vi.fn(async (req: unknown, resp: Response) => {
            const key = norm(req);
            if (key === '/_translations_cache_v1/manifest.json.gz') {
              putCount += 1;
              if (putCount === 1) {
                enteredM1Put();
                await m1PutGate;
                store.set(key, resp.clone());
                return;
              }
              if (putCount === 3) {
                // m1's reconcile repair put(v1.1.0) pauses before writing
                enteredM1Repair();
                await m1RepairGate;
                store.set(key, resp.clone());
                return;
              }
              if (putCount === 4) {
                // m3 writes v1.2.0 to store, then pauses waiting for async put acknowledgement
                store.set(key, resp.clone());
                enteredM3PutAck();
                await m3PutAckGate;
                return;
              }
            }
            store.set(key, resp.clone());
          }),
          keys: vi.fn(async () => [...store.keys()]),
          delete: vi.fn(async (req: unknown) => store.delete(norm(req))),
        })),
      };
      vi.stubGlobal('caches', cachesMock);
      vi.stubGlobal('window', { caches: cachesMock });

      const versions = ['1.0.0', '1.1.0', '1.2.0'];
      let fetchIdx = 0;
      vi.stubGlobal(
        'fetch',
        vi.fn(async () => makeGzipResponse(makeSampleManifest({ version: versions[fetchIdx++] }), 200))
      );

      const m1P = loadTranslationManifest();
      await m1PutEntered;

      // m2 commits v1.1.0 (put #2)
      const m2 = await loadTranslationManifest({ forceRefresh: true });
      expect(m2?.version).toBe('1.1.0');

      // m1 resumes put #1, enters reconcile repair put #3 (v1.1.0) and pauses
      releaseM1Put();
      await m1RepairEntered;

      // m3 writes v1.2.0 (put #4) and pauses in put ack
      const m3P = loadTranslationManifest({ forceRefresh: true });
      await m3PutAckEntered;

      // m1's repair put(v1.1.0) overwrites store back to v1.1.0 and finishes BEFORE m3's put ack resolves
      releaseM1Repair();
      await m1P;
      const downgradedPayload = (await store.get('/_translations_cache_v1/manifest.json.gz')!.clone().json()) as {
        version: string;
      };
      expect(downgradedPayload.version).toBe('1.1.0');

      // m3 resumes from writeToCacheSafe, detects post-completion manifestCacheOpSeq bump, and restores v1.2.0
      releaseM3PutAck();
      const m3 = await m3P;
      expect(m3?.version).toBe('1.2.0');

      resetTranslationServiceState();
      vi.stubGlobal(
        'fetch',
        vi.fn(async () => {
          throw new TypeError('offline');
        })
      );
      expect((await loadTranslationManifest())?.version).toBe('1.2.0');
    }
  });

  it('repairs MANIFEST_CACHE_KEY into the live W3C bucket when detached clearTranslationCaches() storage.delete() finishes during writeToCacheSafe (I4-1: R10a)', async () => {
    const norm = (req: unknown): string =>
      typeof req === 'string'
        ? req.split(/[?#]/, 1)[0]
        : new URL((req as { url: string }).url).pathname;

    let enteredDelete!: () => void;
    let releaseDelete!: () => void;
    let enteredM2Put!: () => void;
    let releaseM2Put!: () => void;

    const deleteEntered = new Promise<void>((resolve) => {
      enteredDelete = resolve;
    });
    const deleteGate = new Promise<void>((resolve) => {
      releaseDelete = resolve;
    });
    const m2PutEntered = new Promise<void>((resolve) => {
      enteredM2Put = resolve;
    });
    const m2PutGate = new Promise<void>((resolve) => {
      releaseM2Put = resolve;
    });

    interface DetachedBucket {
      id: number;
      store: Map<string, Response>;
      cache: {
        match: ReturnType<typeof vi.fn>;
        put: ReturnType<typeof vi.fn>;
        keys: ReturnType<typeof vi.fn>;
        delete: ReturnType<typeof vi.fn>;
      };
    }

    let nextBucketId = 0;
    let liveBucket: DetachedBucket | null = null;
    const allBuckets: DetachedBucket[] = [];
    let putCalls = 0;

    const makeBucket = (): DetachedBucket => {
      const id = ++nextBucketId;
      const store = new Map<string, Response>();
      const bucket: DetachedBucket = {
        id,
        store,
        cache: {
          match: vi.fn(async (req: unknown) => store.get(norm(req))?.clone()),
          put: vi.fn(async (req: unknown, resp: Response) => {
            const key = norm(req);
            if (key === '/_translations_cache_v1/manifest.json.gz') {
              putCalls += 1;
              if (putCalls === 1) {
                enteredM2Put();
                await m2PutGate;
              }
            }
            store.set(key, resp.clone());
          }),
          keys: vi.fn(async () => [...store.keys()]),
          delete: vi.fn(async (req: unknown) => store.delete(norm(req))),
        },
      };
      allBuckets.push(bucket);
      return bucket;
    };

    // Pre-existing bucket #1 before clearTranslationCaches() finishes
    liveBucket = makeBucket();
    liveBucket.store.set(
      '/_translations_cache_v1/manifest.json.gz',
      makeGzipResponse(makeSampleManifest({ version: '1.0.0' }), 200)
    );

    const cachesMock = {
      has: vi.fn(async (name: string) => name === TRANSLATIONS_CACHE_BUCKET && liveBucket !== null),
      open: vi.fn(async () => {
        if (!liveBucket) {
          liveBucket = makeBucket();
        }
        return liveBucket.cache;
      }),
      delete: vi.fn(async () => {
        enteredDelete();
        await deleteGate;
        // W3C spec: detach existing bucket handle
        const existed = liveBucket !== null;
        liveBucket = null;
        return existed;
      }),
    };
    vi.stubGlobal('caches', cachesMock);
    vi.stubGlobal('window', { caches: cachesMock });
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => makeGzipResponse(makeSampleManifest({ version: '1.2.0' }), 200))
    );

    const c1P = clearTranslationCaches();
    await deleteEntered;

    // m2 opens bucket #1 before c1 detaches it, fetches v1.2.0, and pauses inside cache.put
    const m2P = loadTranslationManifest();
    await m2PutEntered;

    // c1 finishes storage.delete() mid-put, detaching bucket #1
    releaseDelete();
    await c1P;
    expect(liveBucket).toBeNull();

    // m2 resumes put (writes into detached bucket #1), detects bucket delete, and repairs into live bucket #2
    releaseM2Put();
    const m2 = await m2P;
    expect(m2?.version).toBe('1.2.0');
    expect(liveBucket).not.toBeNull();
    expect(liveBucket!.id).toBeGreaterThan(allBuckets[0].id);
    expect(liveBucket!.store.has('/_translations_cache_v1/manifest.json.gz')).toBe(true);

    // Offline reload opens the live bucket and reads v1.2.0
    resetTranslationServiceState();
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new TypeError('offline');
      })
    );
    expect((await loadTranslationManifest())?.version).toBe('1.2.0');
  });

  it('restores newer committed manifest when slow clearTranslationCaches() storage.delete() finishes after loadTranslationManifest() returns on both shared-store and detached-bucket CacheStorage (I4-1: R10b)', async () => {
    const norm = (req: unknown): string =>
      typeof req === 'string'
        ? req.split(/[?#]/, 1)[0]
        : new URL((req as { url: string }).url).pathname;

    for (const mode of ['shared', 'detached'] as const) {
      resetTranslationServiceState();
      let enteredDelete!: () => void;
      let releaseDelete!: () => void;
      const deleteEntered = new Promise<void>((resolve) => {
        enteredDelete = resolve;
      });
      const deleteGate = new Promise<void>((resolve) => {
        releaseDelete = resolve;
      });

      let sharedStore = new Map<string, Response>();
      let detachedLiveStore: Map<string, Response> | null = new Map<string, Response>();
      let openCount = 0;

      const makeCacheApi = (storeRef: Map<string, Response>) => ({
        match: vi.fn(async (req: unknown) => storeRef.get(norm(req))?.clone()),
        put: vi.fn(async (req: unknown, resp: Response) => {
          storeRef.set(norm(req), resp.clone());
        }),
        keys: vi.fn(async () => [...storeRef.keys()]),
        delete: vi.fn(async (req: unknown) => storeRef.delete(norm(req))),
      });

      const cachesMock = {
        has: vi.fn(async (name: string) =>
          name === TRANSLATIONS_CACHE_BUCKET && (mode === 'shared' ? true : detachedLiveStore !== null)
        ),
        open: vi.fn(async () => {
          openCount += 1;
          if (mode === 'shared') {
            return makeCacheApi(sharedStore);
          }
          if (!detachedLiveStore) {
            detachedLiveStore = new Map<string, Response>();
          }
          return makeCacheApi(detachedLiveStore);
        }),
        delete: vi.fn(async () => {
          enteredDelete();
          await deleteGate;
          if (mode === 'shared') {
            sharedStore.clear();
          } else {
            detachedLiveStore = null;
          }
          return true;
        }),
      };
      vi.stubGlobal('caches', cachesMock);
      vi.stubGlobal('window', { caches: cachesMock });
      vi.stubGlobal(
        'fetch',
        vi.fn(async () => makeGzipResponse(makeSampleManifest({ version: '1.2.0' }), 200))
      );

      // c1 starts and pauses inside slow storage.delete()
      const c1P = clearTranslationCaches();
      await deleteEntered;

      // m2 starts after c1, commits v1.2.0, and returns BEFORE c1's storage.delete() resolves
      const m2 = await loadTranslationManifest();
      expect(m2?.version).toBe('1.2.0');
      expect(getCachedTranslationManifestVersion()).toBe('1.2.0');

      // c1's slow storage.delete() now wipes/detaches the bucket and must reconcile live v1.2.0 back
      releaseDelete();
      await c1P;

      const activeStore = mode === 'shared' ? sharedStore : detachedLiveStore;
      expect(activeStore).not.toBeNull();
      expect(activeStore!.has('/_translations_cache_v1/manifest.json.gz')).toBe(true);

      // Offline reload recovers v1.2.0 cleanly
      resetTranslationServiceState();
      vi.stubGlobal(
        'fetch',
        vi.fn(async () => {
          throw new TypeError('offline');
        })
      );
      expect((await loadTranslationManifest())?.version).toBe('1.2.0');

      // Normal clearTranslationCaches() with no subsequent manifest MUST NOT call caches.open()
      const opensBeforeCleanClear = openCount;
      let cleanDeleteResolved = false;
      cachesMock.delete = vi.fn(async () => {
        if (mode === 'shared') {
          sharedStore = new Map<string, Response>();
        } else {
          detachedLiveStore = null;
        }
        cleanDeleteResolved = true;
        return true;
      });
      await clearTranslationCaches();
      expect(cleanDeleteResolved).toBe(true);
      expect(openCount).toBe(opensBeforeCleanClear);
      if (mode === 'detached') {
        expect(detachedLiveStore).toBeNull();
      }
    }
  });

  it('refreshes detached bucket handle before writeToCacheSafe when clearTranslationCaches() storage.delete() finishes during fetch (I4-1: R10c)', async () => {
    const norm = (req: unknown): string =>
      typeof req === 'string'
        ? req.split(/[?#]/, 1)[0]
        : new URL((req as { url: string }).url).pathname;

    let enteredDelete!: () => void;
    let releaseDelete!: () => void;
    let enteredFetch!: () => void;
    let releaseFetch!: () => void;

    const deleteEntered = new Promise<void>((resolve) => {
      enteredDelete = resolve;
    });
    const deleteGate = new Promise<void>((resolve) => {
      releaseDelete = resolve;
    });
    const fetchEntered = new Promise<void>((resolve) => {
      enteredFetch = resolve;
    });
    const fetchGate = new Promise<void>((resolve) => {
      releaseFetch = resolve;
    });

    interface BucketRec {
      id: number;
      store: Map<string, Response>;
      cache: {
        match: ReturnType<typeof vi.fn>;
        put: ReturnType<typeof vi.fn>;
        keys: ReturnType<typeof vi.fn>;
        delete: ReturnType<typeof vi.fn>;
      };
    }

    let nextId = 0;
    const makeBucket = (): BucketRec => {
      const id = ++nextId;
      const store = new Map<string, Response>();
      return {
        id,
        store,
        cache: {
          match: vi.fn(async (req: unknown) => store.get(norm(req))?.clone()),
          put: vi.fn(async (req: unknown, resp: Response) => {
            store.set(norm(req), resp.clone());
          }),
          keys: vi.fn(async () => [...store.keys()]),
          delete: vi.fn(async (req: unknown) => store.delete(norm(req))),
        },
      };
    };

    const initialBucket = makeBucket();
    let liveBucket: BucketRec | null = initialBucket;

    const cachesMock = {
      has: vi.fn(async (name: string) => name === TRANSLATIONS_CACHE_BUCKET && liveBucket !== null),
      open: vi.fn(async () => {
        if (!liveBucket) {
          liveBucket = makeBucket();
        }
        return liveBucket.cache;
      }),
      delete: vi.fn(async () => {
        enteredDelete();
        await deleteGate;
        const existed = liveBucket !== null;
        liveBucket = null;
        return existed;
      }),
    };
    vi.stubGlobal('caches', cachesMock);
    vi.stubGlobal('window', { caches: cachesMock });
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        enteredFetch();
        await fetchGate;
        return makeGzipResponse(makeSampleManifest({ version: '1.2.0' }), 200);
      })
    );

    const c1P = clearTranslationCaches();
    await deleteEntered;

    // m2 binds initialBucket BEFORE fetch, then pauses inside fetch
    const m2P = loadTranslationManifest();
    await fetchEntered;

    // c1 finishes storage.delete() during m2's fetch, detaching initialBucket
    releaseDelete();
    await c1P;
    expect(liveBucket).toBeNull();

    // m2 resumes fetch -> must detect manifestBucketDeleteSeq change and reopen a fresh live bucket
    releaseFetch();
    const m2 = await m2P;
    expect(m2?.version).toBe('1.2.0');
    expect(initialBucket.store.has('/_translations_cache_v1/manifest.json.gz')).toBe(false);
    expect(liveBucket).not.toBeNull();
    expect(liveBucket!.id).toBeGreaterThan(initialBucket.id);
    expect(liveBucket!.store.has('/_translations_cache_v1/manifest.json.gz')).toBe(true);

    // Offline reload reads v1.2.0 from the live bucket
    resetTranslationServiceState();
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new TypeError('offline');
      })
    );
    expect((await loadTranslationManifest())?.version).toBe('1.2.0');
  });

  it('never resurrects pre-clear cached manifest or recreates deleted bucket on cold-start offline fallback when clearTranslationCaches() overlaps fetch (I4-1 detached-handle guard)', async () => {
    const norm = (req: unknown): string =>
      typeof req === 'string'
        ? req.split(/[?#]/, 1)[0]
        : new URL((req as { url: string }).url).pathname;

    // Case 1: storage.delete() completes during m1's offline fetch (detaching pre-seeded bucket #1)
    {
      resetTranslationServiceState();
      let enteredDelete!: () => void;
      let releaseDelete!: () => void;
      let enteredFetch!: () => void;
      let releaseFetch!: () => void;

      const deleteEntered = new Promise<void>((resolve) => {
        enteredDelete = resolve;
      });
      const deleteGate = new Promise<void>((resolve) => {
        releaseDelete = resolve;
      });
      const fetchEntered = new Promise<void>((resolve) => {
        enteredFetch = resolve;
      });
      const fetchGate = new Promise<void>((resolve) => {
        releaseFetch = resolve;
      });

      const initialStore = new Map<string, Response>([
        [
          '/_translations_cache_v1/manifest.json.gz',
          makeGzipResponse(makeSampleManifest({ version: '1.0.0' }), 200),
        ],
      ]);
      let liveStore: Map<string, Response> | null = initialStore;
      let openCount = 0;

      const makeApi = (storeRef: Map<string, Response>) => ({
        match: vi.fn(async (req: unknown) => storeRef.get(norm(req))?.clone()),
        put: vi.fn(async (req: unknown, resp: Response) => {
          storeRef.set(norm(req), resp.clone());
        }),
        keys: vi.fn(async () => [...storeRef.keys()]),
        delete: vi.fn(async (req: unknown) => storeRef.delete(norm(req))),
      });

      const cachesMock = {
        has: vi.fn(async (name: string) => name === TRANSLATIONS_CACHE_BUCKET && liveStore !== null),
        open: vi.fn(async () => {
          openCount += 1;
          if (!liveStore) {
            liveStore = new Map<string, Response>();
          }
          return makeApi(liveStore);
        }),
        delete: vi.fn(async () => {
          enteredDelete();
          await deleteGate;
          liveStore = null;
          return true;
        }),
      };
      vi.stubGlobal('caches', cachesMock);
      vi.stubGlobal('window', { caches: cachesMock });

      let fetchCalls = 0;
      vi.stubGlobal(
        'fetch',
        vi.fn(async () => {
          fetchCalls += 1;
          if (fetchCalls === 1) {
            enteredFetch();
            await fetchGate;
          }
          throw new TypeError('offline');
        })
      );

      const c1P = clearTranslationCaches();
      await deleteEntered;

      const m1P = loadTranslationManifest();
      await fetchEntered;
      expect(openCount).toBe(1);

      releaseDelete();
      await c1P;
      expect(liveStore).toBeNull();

      releaseFetch();
      const m1 = await m1P;
      expect(m1).toBeNull();
      expect(getCachedTranslationManifest()).toBeNull();
      // Must NOT recreate the deleted bucket or resurrect pre-clear v1.0.0 from detached initialStore
      expect(liveStore).toBeNull();
      expect(openCount).toBe(1);
    }

    // Case 2: storage.delete() is STILL pending when offline m1 finishes failing all mirrors
    {
      resetTranslationServiceState();
      let enteredDelete!: () => void;
      let releaseDelete!: () => void;
      const deleteEntered = new Promise<void>((resolve) => {
        enteredDelete = resolve;
      });
      const deleteGate = new Promise<void>((resolve) => {
        releaseDelete = resolve;
      });

      const sharedStore = new Map<string, Response>([
        [
          '/_translations_cache_v1/manifest.json.gz',
          makeGzipResponse(makeSampleManifest({ version: '1.0.0' }), 200),
        ],
      ]);

      const cachesMock = {
        open: vi.fn(async () => ({
          match: vi.fn(async (req: unknown) => sharedStore.get(norm(req))?.clone()),
          put: vi.fn(async (req: unknown, resp: Response) => {
            sharedStore.set(norm(req), resp.clone());
          }),
          keys: vi.fn(async () => [...sharedStore.keys()]),
          delete: vi.fn(async (req: unknown) => sharedStore.delete(norm(req))),
        })),
        delete: vi.fn(async () => {
          enteredDelete();
          await deleteGate;
          sharedStore.clear();
          return true;
        }),
      };
      vi.stubGlobal('caches', cachesMock);
      vi.stubGlobal('window', { caches: cachesMock });
      vi.stubGlobal(
        'fetch',
        vi.fn(async () => {
          throw new TypeError('offline');
        })
      );

      const c1P = clearTranslationCaches();
      await deleteEntered;

      // Offline load while storage.delete() is still in flight MUST NOT resurrect pre-clear v1.0.0
      const m1 = await loadTranslationManifest();
      expect(m1).toBeNull();
      expect(getCachedTranslationManifest()).toBeNull();

      releaseDelete();
      await c1P;
      expect(sharedStore.size).toBe(0);
    }
  });

  it('prevents offline forceRefresh from downgrading live in-memory manifestCache to a transient in-flight clobber (I4-2: R9a)', async () => {
    const norm = (req: unknown): string =>
      typeof req === 'string'
        ? req.split(/[?#]/, 1)[0]
        : new URL((req as { url: string }).url).pathname;

    const store = new Map<string, Response>();
    let enteredM1Put!: () => void;
    let releaseM1Write!: () => void;
    let enteredM1Ack!: () => void;
    let releaseM1Ack!: () => void;

    const m1PutEntered = new Promise<void>((resolve) => {
      enteredM1Put = resolve;
    });
    const m1WriteGate = new Promise<void>((resolve) => {
      releaseM1Write = resolve;
    });
    const m1AckEntered = new Promise<void>((resolve) => {
      enteredM1Ack = resolve;
    });
    const m1AckGate = new Promise<void>((resolve) => {
      releaseM1Ack = resolve;
    });

    let manifestPutCount = 0;
    const cachesMock = {
      open: vi.fn(async () => ({
        match: vi.fn(async (req: unknown) => store.get(norm(req))?.clone()),
        put: vi.fn(async (req: unknown, resp: Response) => {
          const key = norm(req);
          if (key === '/_translations_cache_v1/manifest.json.gz') {
            manifestPutCount += 1;
            if (manifestPutCount === 1) {
              enteredM1Put();
              await m1WriteGate;
              // m1 writes transient stale v1.0.0 to store, then pauses before its put ack resolves
              store.set(key, resp.clone());
              enteredM1Ack();
              await m1AckGate;
              return;
            }
          }
          store.set(key, resp.clone());
        }),
        keys: vi.fn(async () => [...store.keys()]),
        delete: vi.fn(async (req: unknown) => store.delete(norm(req))),
      })),
    };
    vi.stubGlobal('caches', cachesMock);
    vi.stubGlobal('window', { caches: cachesMock });

    let fetchCalls = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        fetchCalls += 1;
        if (fetchCalls === 1) {
          return makeGzipResponse(makeSampleManifest({ version: '1.0.0' }), 200);
        }
        if (fetchCalls === 2) {
          return makeGzipResponse(makeSampleManifest({ version: '1.1.0' }), 200);
        }
        throw new TypeError('offline');
      })
    );

    // 1. m1 fetches v1.0.0 and pauses before writing to store
    const m1P = loadTranslationManifest();
    await m1PutEntered;

    // 2. m2 (forceRefresh) commits v1.1.0 to memory & CacheStorage
    const m2 = await loadTranslationManifest({ forceRefresh: true });
    expect(m2?.version).toBe('1.1.0');

    // 3. m1 transiently writes v1.0.0 into store while its ack is still pending (reconcile not yet run)
    releaseM1Write();
    await m1AckEntered;

    // 4. m3 (forceRefresh) fails offline -> MUST preserve live manifestCache v1.1.0 instead of reading transient v1.0.0
    const m3 = await loadTranslationManifest({ forceRefresh: true });
    expect(m3?.version).toBe('1.1.0');
    expect(getCachedTranslationManifestVersion()).toBe('1.1.0');

    // 5. m1's put ack resolves -> m1 reconciles CacheStorage back to live v1.1.0
    releaseM1Ack();
    const m1 = await m1P;
    expect(m1?.version).toBe('1.1.0');
    expect(getCachedTranslationManifestVersion()).toBe('1.1.0');

    // 6. Offline reload confirms v1.1.0 is permanently persisted on disk (not downgraded to v1.0.0)
    resetTranslationServiceState();
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new TypeError('offline');
      })
    );
    expect((await loadTranslationManifest())?.version).toBe('1.1.0');
  });

  it('prevents zero-concurrency QuotaExceededError + offline forceRefresh from downgrading live manifestCache or wiping warm memory shard cache (I4-2: R9b)', async () => {
    const norm = (req: unknown): string =>
      typeof req === 'string'
        ? req.split(/[?#]/, 1)[0]
        : new URL((req as { url: string }).url).pathname;

    const store = new Map<string, Response>([
      [
        '/_translations_cache_v1/manifest.json.gz',
        makeGzipResponse(makeSampleManifest({ version: '1.0.0' }), 200),
      ],
    ]);

    const cachesMock = {
      open: vi.fn(async () => ({
        match: vi.fn(async (req: unknown) => store.get(norm(req))?.clone()),
        put: vi.fn(async () => {
          throw new DOMException('Quota exceeded', 'QuotaExceededError');
        }),
        keys: vi.fn(async () => [...store.keys()]),
        delete: vi.fn(async (req: unknown) => store.delete(norm(req))),
      })),
    };
    vi.stubGlobal('caches', cachesMock);
    vi.stubGlobal('window', { caches: cachesMock });

    let shardFetches = 0;
    let mode: 'online-1.1.0' | 'offline' | 'online-1.2.0' = 'online-1.1.0';
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        const s = String(url);
        if (mode === 'offline') {
          throw new TypeError('offline');
        }
        if (s.endsWith('/manifest.json.gz')) {
          const ver = mode === 'online-1.1.0' ? '1.1.0' : '1.2.0';
          return makeGzipResponse(makeSampleManifest({ version: ver }), 200);
        }
        shardFetches += 1;
        return makeGzipResponse(makeSampleTranslation({ title: `Title ${mode}` }), 200);
      })
    );

    // 1. Online load fetches v1.1.0, but cache.put throws QuotaExceededError (disk remains v1.0.0)
    const m1 = await loadTranslationManifest();
    expect(m1?.version).toBe('1.1.0');
    expect(getCachedTranslationManifestVersion()).toBe('1.1.0');

    // Warm in-memory shard cache under v1.1.0
    const s1 = await loadScriptureTranslation('T20n1153', 'en');
    expect(s1.status).toBe('ready');
    expect(shardFetches).toBe(1);

    // 2. Offline forceRefresh MUST NOT downgrade memory from v1.1.0 to stale disk v1.0.0 or clear memory shard cache
    mode = 'offline';
    const m2 = await loadTranslationManifest({ forceRefresh: true });
    expect(m2?.version).toBe('1.1.0');
    expect(getCachedTranslationManifestVersion()).toBe('1.1.0');

    // Warm v1.1.0 shard is still served from memory with 0 network calls
    const s2 = await loadScriptureTranslation('T20n1153', 'en');
    expect(s2.status).toBe('ready');
    if (s2.status === 'ready') expect(s2.data.title).toBe('Title online-1.1.0');
    expect(shardFetches).toBe(1);

    // 3. Because offline forceRefresh cleared manifestLoadedFromNetwork, next online call auto-retries & upgrades to v1.2.0
    mode = 'online-1.2.0';
    const m3 = await loadTranslationManifest();
    expect(m3?.version).toBe('1.2.0');
    expect(getCachedTranslationManifestVersion()).toBe('1.2.0');
  });
});

// ════════════════════════════════════════════════════════════════════════════
// Suite 3: Storage Persistence & Sanitization
// ════════════════════════════════════════════════════════════════════════════

describe('3. Scripture Language Storage Persistence (storageService.ts)', () => {
  it('persists and reloads valid sarva_scripture_lang_v1 & sarva_scripture_bilingual_v1 values', () => {
    const { storage, store } = createMockLocalStorage();
    vi.stubGlobal('localStorage', storage);

    expect(loadScriptureLang()).toBe('original');
    expect(loadScriptureBilingual()).toBe(false);

    saveScriptureLang('zh-modern');
    saveScriptureBilingual(true);
    expect(store.get(SCRIPTURE_LANG_KEY)).toBe('zh-modern');
    expect(store.get(SCRIPTURE_BILINGUAL_KEY)).toBe('true');
    expect(loadScriptureLang()).toBe('zh-modern');
    expect(loadScriptureBilingual()).toBe(true);

    saveScriptureLang('ar');
    saveScriptureBilingual(false);
    expect(loadScriptureLang()).toBe('ar');
    expect(loadScriptureBilingual()).toBe(false);
  });

  it('sanitizes invalid or prototype-polluting storage values and never throws under SSR or throwing storage', () => {
    const { storage, store } = createMockLocalStorage();
    vi.stubGlobal('localStorage', storage);

    for (const corrupt of ['__proto__', 'constructor', 'toString', '../evil', 'zh-CN', '']) {
      store.set(SCRIPTURE_LANG_KEY, corrupt);
      expect(loadScriptureLang()).toBe('original');
    }
    store.set(SCRIPTURE_BILINGUAL_KEY, 'not-a-bool');
    expect(loadScriptureBilingual()).toBe(false);

    // SSR: undefined localStorage & window
    vi.unstubAllGlobals();
    expect(loadScriptureLang()).toBe('original');
    expect(loadScriptureBilingual()).toBe(false);
    expect(() => saveScriptureLang('en')).not.toThrow();
    expect(() => saveScriptureBilingual(true)).not.toThrow();

    // Throwing localStorage (SecurityError / QuotaExceededError)
    vi.stubGlobal('localStorage', {
      getItem: () => {
        throw new Error('SecurityError');
      },
      setItem: () => {
        throw new Error('QuotaExceededError');
      },
    });
    expect(loadScriptureLang()).toBe('original');
    expect(loadScriptureBilingual()).toBe(false);
    expect(() => saveScriptureLang('ja')).not.toThrow();
    expect(() => saveScriptureBilingual(true)).not.toThrow();
  });
});

// ════════════════════════════════════════════════════════════════════════════
// Suite 4: React SSR Integration Smoke & Invariants
// ════════════════════════════════════════════════════════════════════════════

describe('4. React SSR Rendering — Switcher, InlineOriginalTextPanel & CanonTextView', () => {
  const sampleMeritProfile: ScriptureMeritProfile = {
    hasMerits: true,
    summaryZh: '受持读诵此大随求陀罗尼，能灭一切重罪、得诸天常随守护。',
    shortSummaryZh: '受持读诵此大随求陀罗尼，能灭一切重罪、得诸天常随守护。',
    tags: ['消业灭罪', '息灾护身'],
    bulletPointsZh: ['灭一切重罪', '诸天常随守护'],
    evidenceQuotes: [
      {
        paraIndex: 1,
        quote: '若有善男子書寫讀誦受持此陀羅尼者，一切重罪悉皆消滅。',
        verified: true,
        sourceRef: 'T20n1153',
        sourceLang: 'lzh',
        archetype: 'DIRECT_ANUSAMSA',
      },
    ],
    model: 'GLM-4.5-Air',
    provenance: 'llm-grounded',
    specVersion: '2.0',
  };

  const sampleEntry: DharaniEntry = {
    id: 'canon-scripture-T20n1153',
    titleZh: '普遍光明清淨熾盛如意寶印心無能勝大明王大隨求陀羅尼經',
    titleSanskrit: 'Mahāpratisarā-mahāvidyārājñī',
    category: '大陀罗尼',
    tradition: '汉传密教',
    aliases: [],
    tags: ['大随求'],
    summary: '大随求陀罗尼经',
    provenance: {
      cbetaId: 'T20n1153',
      taishoVol: 'T20',
      translator: '唐 不空譯',
      dynasty: '唐',
      sourceUrl: 'https://cbetaonline.dila.edu.tw/zh/T20n1153',
      rawSnippet: '曩謨薩嚩怛他蘗多南',
    },
    verses: [],
  };

  const sampleLoadedSource: UniversalLoadedSource = {
    title: '普遍光明清淨熾盛如意寶印心無能勝大明王大隨求陀羅尼經',
    byline: '開府儀同三司特進試鴻臚卿肅國公食邑三千戶賜紫贈司空諡大鑑正號大廣智大興善寺三藏沙門不空奉詔譯',
    lang: 'zh-Hant',
    paragraphs: [
      { kind: 'head', text: '大隨求陀羅尼經卷上' },
      { kind: 'text', text: '爾時佛告大梵天王：若有善男子書寫讀誦受持此陀羅尼者，一切重罪悉皆消滅。' },
      { kind: 'dharani', text: '曩謨薩嚩怛他蘗多南唵微補攞孽陛' },
      { kind: 'text', text: '四大天王常隨衞護，晝夜安隱。' },
    ],
  };

  const sampleCanonItem: CanonCatalogItem = {
    id: 'T20n1153',
    collection: 'T',
    vol: 'T20',
    title: '普遍光明清淨熾盛如意寶印心無能勝大明王大隨求陀羅尼經',
    byline: '唐 不空譯',
    chars: 18000,
    dharani: 1,
    hasDharani: true,
    entryIds: [],
  };

  const sampleCanonText: CanonTextFile = {
    id: 'T20n1153',
    collection: 'T',
    title: sampleCanonItem.title,
    byline: sampleCanonItem.byline,
    paragraphs: [
      ['h', '大隨求陀羅尼經卷上'],
      ['t', '爾時佛告大梵天王：若有善男子書寫讀誦受持此陀羅尼者，一切重罪悉皆消滅。'],
      ['d', '曩謨薩嚩怛他蘗多南唵微補攞孽陛'],
      ['t', '四大天王常隨衞護，晝夜安隱。'],
    ],
    dharani: [{ index: 2, title: '大随求根本陀罗尼', preview: '曩謨薩嚩怛他蘗多南' }],
  };

  const sampleMeritIndex: MeritsIndexPayload = {
    version: '2.0.0',
    specVersion: '2.0',
    generatedAt: '2026-12-01T00:00:00Z',
    entries: {
      'canon:T20n1153': sampleMeritProfile,
    },
  };

  const sampleManifest = makeSampleManifest();

  const translationsByLang: Record<string, ScriptureTranslationFile> = {
    'zh-modern': makeSampleTranslation({
      lang: 'zh-modern',
      title: '普遍光明清净炽盛如意宝印心无能胜大明王大随求陀罗尼经（白话译本）',
      model: 'unsloth/GLM-4.5-Air-GGUF:UD-Q4_K_XL',
      qaScore: 98,
      paragraphs: [
        ['h', '大随求陀罗尼经 卷上'],
        ['t', '那时佛陀告诉大梵天王：如果有善男子抄写、读诵、受持这部陀罗尼，一切深重罪业都会彻底消除。'],
        ['d', 'MUTATED_SHOULD_NOT_APPEAR'],
        ['t', '四大天王会日夜恒常随身护佑，使其安稳无忧。'],
      ],
    }),
    en: makeSampleTranslation({ lang: 'en', qaScore: 96 }),
    ja: makeSampleTranslation({
      lang: 'ja',
      title: '大随求陀羅尼経',
      model: 'tencent/Hy-MT3-30B-A3B-FP8',
      qaScore: 95,
      paragraphs: [
        ['h', '大随求陀羅尼経 巻上'],
        ['t', 'その時、仏は大梵天王に告げられた。もし善男子がこの陀羅尼を書写・読誦・受持すれば、一切の重罪は悉く消滅する。'],
        ['d', 'MUTATED_JA_MANTRA'],
        ['t', '四大天王は昼夜つねに守護する。'],
      ],
    }),
    ar: makeSampleTranslation({
      lang: 'ar',
      title: 'سوترا دهاراني ماهابراتيسارا العظيمة',
      model: 'tencent/Hy-MT3-30B-A3B-FP8',
      qaScore: 94,
      paragraphs: [
        ['h', 'الفصل الأول: الداراني العظيمة'],
        ['t', 'إذا كتب أي رجل صالح هذه الداراني وتلاها وحفظها، فإن جميع الذنوب الجسيمة ستُمحى تماماً.'],
        ['d', 'MUTATED_AR_MANTRA'],
        ['t', 'سيحميه الملوك السماويون الأربعة ليلاً ونهاراً.'],
      ],
    }),
  };

  it('renders ScriptureLanguageSwitcher closed trigger and expanded 30-mode grouped listbox with honest static badges', () => {
    const closedHtml = renderToStaticMarkup(
      React.createElement(ScriptureLanguageSwitcher, {
        selectedLang: 'original',
        onSelectLang: () => {},
        bilingual: false,
        onToggleBilingual: () => {},
        scriptureId: 'T20n1153',
        availableLanguages: ['zh-modern', 'en', 'ar'],
      })
    );
    expect(closedHtml).toContain('aria-haspopup="listbox"');
    expect(closedHtml).toContain('aria-expanded="false"');
    expect(closedHtml).toContain('原典原文');
    expect(closedHtml).not.toContain('原文对照');

    const openHtml = renderToStaticMarkup(
      React.createElement(ScriptureLanguageSwitcher, {
        selectedLang: 'en',
        onSelectLang: () => {},
        bilingual: true,
        onToggleBilingual: () => {},
        scriptureId: 'T20n1153',
        availableLanguages: ['zh-modern', 'en', 'ar'],
        defaultOpen: true,
      })
    );
    expect(openHtml).toContain('aria-expanded="true"');
    expect(openHtml).toContain('原文对照');
    expect(openHtml).toContain('aria-pressed="true"');
    expect(openHtml).toContain('aria-label="搜索经文语言"');
    expect(openHtml).toContain('原典与白话文');
    expect(openHtml).toContain('佛教文化圈与主要国际语言');
    expect(openHtml).toContain('其他世界语言');
    expect(openHtml).toContain('原典即时');
    expect(openHtml).toContain('已收录');
    expect(openHtml).toContain('未收录');

    for (const meta of SCRIPTURE_LANGUAGE_CATALOG) {
      expect(openHtml).toContain(`data-lang-code="${meta.code}"`);
    }
  });

  it('renders InlineOriginalTextPanel across original, lzh-Hans, zh-modern, en, ja, ar (RTL), bilingual, and unavailable states', () => {
    // 1. Original: exact M2 merit mark present
    const origHtml = renderToStaticMarkup(
      React.createElement(InlineOriginalTextPanel, {
        entry: sampleEntry,
        meritProfile: sampleMeritProfile,
        meritIndex: sampleMeritIndex,
        initialLoadedSource: sampleLoadedSource,
        initialLanguage: 'original',
        initialManifest: sampleManifest,
      })
    );
    expect(origHtml).toContain('scripture-lang-trigger');
    expect(origHtml).toContain('lang="zh-Hant"');
    expect(origHtml).toContain('dir="ltr"');
    expect(origHtml).toContain('orig-merit-mark');
    expect(origHtml).toContain('若有善男子書寫讀誦受持此陀羅尼者');

    // 2. lzh-Hans: accurate Trad->Simp + mapped merit mark
    const simpHtml = renderToStaticMarkup(
      React.createElement(InlineOriginalTextPanel, {
        entry: sampleEntry,
        meritProfile: sampleMeritProfile,
        meritIndex: sampleMeritIndex,
        initialLoadedSource: sampleLoadedSource,
        initialLanguage: 'lzh-Hans',
        initialManifest: sampleManifest,
      })
    );
    expect(simpHtml).toContain('lang="zh-Hans"');
    expect(simpHtml).toContain('若有善男子书写读诵受持此陀罗尼者');
    expect(simpHtml).toContain('卫护');
    expect(simpHtml).toContain('orig-merit-mark');

    // 3. zh-modern, en, ja, ar pure translated modes
    for (const lang of ['zh-modern', 'en', 'ja', 'ar'] as ScriptureLangCode[]) {
      const tr = translationsByLang[lang];
      const html = renderToStaticMarkup(
        React.createElement(InlineOriginalTextPanel, {
          entry: sampleEntry,
          meritProfile: sampleMeritProfile,
          meritIndex: sampleMeritIndex,
          initialLoadedSource: sampleLoadedSource,
          initialLanguage: lang,
          initialBilingual: false,
          initialManifest: sampleManifest,
          initialTranslationResult: { status: 'ready', data: tr },
        })
      );
      expect(html).toContain(tr.title);
      expect(html).toContain(tr.model);
      expect(html).toContain(tr.standard);
      expect(html).toContain(`QA ${tr.qaScore}/100`);
      expect(html).toContain('scripture-translation-provenance');
      // Verbatim dhāraṇī strictly preserved; mutated string NEVER appears
      expect(html).toContain('曩謨薩嚩怛他蘗多南唵微補攞孽陛');
      expect(html).not.toContain('MUTATED');
      expect(html).not.toContain('SHOULD_NEVER_REPLACE_VERBATIM_DHARANI');
      // Pure translated mode uses paragraph merit card — ZERO char-offset <mark class="orig-merit-mark"> slicing!
      expect(html).toContain('orig-para-merit-card');
      expect(html).toContain('data-has-merit="true"');
      expect(html).not.toContain('orig-merit-mark');

      if (lang === 'ar') {
        expect(html).toContain('lang="ar"');
        expect(html).toContain('dir="rtl"');
      }
    }

    // 4. Bilingual Parallel Mode (Arabic + Original): exact merit highlight in Original col, RTL on Trans col
    const bilingualHtml = renderToStaticMarkup(
      React.createElement(InlineOriginalTextPanel, {
        entry: sampleEntry,
        meritProfile: sampleMeritProfile,
        meritIndex: sampleMeritIndex,
        initialLoadedSource: sampleLoadedSource,
        initialLanguage: 'ar',
        initialBilingual: true,
        initialManifest: sampleManifest,
        initialTranslationResult: { status: 'ready', data: translationsByLang.ar },
      })
    );
    expect(bilingualHtml).toContain('scripture-bilingual-pair');
    expect(bilingualHtml).toContain('scripture-bilingual-col is-orig');
    expect(bilingualHtml).toContain('scripture-bilingual-col is-trans');
    expect(bilingualHtml).toContain('dir="rtl"');
    expect(bilingualHtml).toContain('orig-merit-mark');
    expect(bilingualHtml).toContain('曩謨薩嚩怛他蘗多南唵微補攞孽陛');

    // 5. Unavailable state: honest role="status" banner + 1-click 返回原典原文, body stays LTR zh-Hant
    const unavailHtml = renderToStaticMarkup(
      React.createElement(InlineOriginalTextPanel, {
        entry: sampleEntry,
        meritProfile: sampleMeritProfile,
        meritIndex: sampleMeritIndex,
        initialLoadedSource: sampleLoadedSource,
        initialLanguage: 'ar',
        initialManifest: sampleManifest,
        initialTranslationResult: { status: 'unavailable', reason: 'not-found' },
      })
    );
    expect(unavailHtml).toContain('role="status"');
    expect(unavailHtml).toContain('返回原典原文');
    expect(unavailHtml).toContain('lang="zh-Hant"');
    expect(unavailHtml).not.toContain('dir="rtl"');
  });

  it('renders CanonLibrary & CanonTextView across original, lzh-Hans, zh-modern, en, ja, ar (RTL), bilingual, and unavailable states', () => {
    const libraryHtml = renderToStaticMarkup(
      React.createElement(CanonLibrary, { allEntries: [sampleEntry] })
    );
    expect(libraryHtml).toContain('canon-library');

    // 1. Original & lzh-Hans
    const origHtml = renderToStaticMarkup(
      React.createElement(CanonTextView, {
        item: sampleCanonItem,
        entries: [],
        onClose: () => {},
        initialText: sampleCanonText,
        initialMeritIndex: sampleMeritIndex,
        initialLanguage: 'original',
        initialManifest: sampleManifest,
      })
    );
    expect(origHtml).toContain('canon-text-toolbar');
    expect(origHtml).toContain('scripture-lang-trigger');
    expect(origHtml).toContain('orig-merit-mark');
    expect(origHtml).toContain('data-dharani="0"');

    const simpHtml = renderToStaticMarkup(
      React.createElement(CanonTextView, {
        item: sampleCanonItem,
        entries: [],
        onClose: () => {},
        initialText: sampleCanonText,
        initialMeritIndex: sampleMeritIndex,
        initialLanguage: 'lzh-Hans',
        initialManifest: sampleManifest,
      })
    );
    expect(simpHtml).toContain('lang="zh-Hans"');
    expect(simpHtml).toContain('一切重罪悉皆消灭');
    expect(simpHtml).toContain('orig-merit-mark');

    // 2. zh-modern, en, ja, ar pure translated modes
    for (const lang of ['zh-modern', 'en', 'ja', 'ar'] as ScriptureLangCode[]) {
      const tr = translationsByLang[lang];
      const html = renderToStaticMarkup(
        React.createElement(CanonTextView, {
          item: sampleCanonItem,
          entries: [],
          onClose: () => {},
          initialText: sampleCanonText,
          initialMeritIndex: sampleMeritIndex,
          initialLanguage: lang,
          initialBilingual: false,
          initialManifest: sampleManifest,
          initialTranslationResult: { status: 'ready', data: tr },
        })
      );
      expect(html).toContain(tr.title);
      expect(html).toContain(tr.model);
      expect(html).toContain(tr.standard);
      expect(html).toContain(`QA ${tr.qaScore}/100`);
      expect(html).toContain('data-dharani="0"');
      expect(html).toContain('曩謨薩嚩怛他蘗多南唵微補攞孽陛');
      expect(html).not.toContain('MUTATED');
      expect(html).not.toContain('SHOULD_NEVER_REPLACE_VERBATIM_DHARANI');
      // Pure translated mode uses .canon-para-merit-card — ZERO false char-offset <mark> slicing!
      expect(html).toContain('canon-para-merit-card');
      expect(html).not.toContain('orig-merit-mark');

      if (lang === 'ar') {
        expect(html).toContain('lang="ar"');
        expect(html).toContain('dir="rtl"');
      }
    }

    // 3. Bilingual Parallel Mode
    const bilingualHtml = renderToStaticMarkup(
      React.createElement(CanonTextView, {
        item: sampleCanonItem,
        entries: [],
        onClose: () => {},
        initialText: sampleCanonText,
        initialMeritIndex: sampleMeritIndex,
        initialLanguage: 'en',
        initialBilingual: true,
        initialManifest: sampleManifest,
        initialTranslationResult: { status: 'ready', data: translationsByLang.en },
      })
    );
    expect(bilingualHtml).toContain('scripture-bilingual-pair');
    expect(bilingualHtml).toContain('orig-merit-mark');
    expect(bilingualHtml).toContain('Whoever writes, recites, or upholds');

    // 4. Unavailable state
    const unavailHtml = renderToStaticMarkup(
      React.createElement(CanonTextView, {
        item: sampleCanonItem,
        entries: [],
        onClose: () => {},
        initialText: sampleCanonText,
        initialMeritIndex: sampleMeritIndex,
        initialLanguage: 'ar',
        initialManifest: sampleManifest,
        initialTranslationResult: { status: 'unavailable', reason: 'not-found' },
      })
    );
    expect(unavailHtml).toContain('role="status"');
    expect(unavailHtml).toContain('返回原典原文');
    expect(unavailHtml).toContain('lang="zh-Hant"');
    expect(unavailHtml).not.toContain('dir="rtl"');
  });

  it('guards mapUtf16SpanAcrossConvertedText against balanced BMP<->astral surrogate substitutions', () => {
    // 𠗣 (U+205E3, 2 UTF-16 units) -> 㓆 (U+34C6, 1 unit) [-1]
    // 㗲 (U+35F2, 1 unit) -> 𠵾 (U+20D7E, 2 units) [+1]
    // Total UTF-16 length matches (12 === 12), yet offsets inside MUST shift cleanly without splitting surrogates.
    const orig = '前𠗣善男子書寫讀誦㗲後';
    const conv = convertTradToSimp(orig);
    expect(orig.length).toBe(12);
    expect(conv.length).toBe(12);
    const quote = '善男子書寫讀誦';
    const origStart = orig.indexOf(quote);
    const origEnd = origStart + quote.length;
    const [mappedStart, mappedEnd] = mapUtf16SpanAcrossConvertedText(orig, conv, origStart, origEnd);
    expect(conv.slice(mappedStart, mappedEnd)).toBe('善男子书写读诵');
  });

  it('never leaks a CBETA translation payload when InlineOriginalTextPanel renders a non-CBETA source', () => {
    const gretilEntry = {
      ...sampleEntry,
      provenance: {
        ...sampleEntry.provenance,
        cbetaId: undefined,
        source: 'GRETIL Sanskrit',
      },
    };
    const gretilLoaded: LoadedOriginalSource = {
      sourceId: 'gretil-mahapratisara',
      title: 'Mahāpratisarā-vidyārājñī (GRETIL)',
      lang: 'sa-Latn',
      paragraphs: [{ kind: 'text', text: 'oṃ maṇi dhari vajriṇi mahāpratisare hūṃ phaṭ svāhā' }],
    };
    const html = renderToStaticMarkup(
      React.createElement(InlineOriginalTextPanel, {
        entry: gretilEntry,
        initialLoadedSource: gretilLoaded,
        initialMeritProfile: sampleMeritProfile,
        initialLanguage: 'en',
        initialBilingual: false,
        initialManifest: sampleManifest,
        initialTranslationResult: { status: 'ready', data: translationsByLang.en },
      })
    );
    expect(html).toContain('oṃ maṇi dhari vajriṇi');
    expect(html).not.toContain('Whoever writes, recites, or upholds');
  });

  it('renders optional dharaniPhonetics below verbatim dhāraṇī without mutating the preserved mantra', () => {
    const withPhonetics: ScriptureTranslationFile = {
      ...translationsByLang.en,
      dharaniPhonetics: {
        '2': {
          paraIndex: 2,
          source: 'corpus_curated_authoritative',
          matchedEntryId: 'curated:sample-dharani',
          sanskritIast: 'oṃ amogha vairocana hūṃ',
          ipa: 'oːm ɐmoːɡʱɐ ʋɐiɾoːtɕɐn̪ɐ ɦuːm',
          localScript: 'oṃ amogha vairocana hūṃ [om amogha vairochana hoom]',
          localLabel: 'Sanskrit IAST + English Pronunciation Guide',
        },
      },
    };
    const html = renderToStaticMarkup(
      React.createElement(InlineOriginalTextPanel, {
        entry: sampleEntry,
        initialLoadedSource: sampleLoadedSource,
        initialMeritProfile: sampleMeritProfile,
        initialLanguage: 'en',
        initialBilingual: false,
        initialManifest: sampleManifest,
        initialTranslationResult: { status: 'ready', data: withPhonetics },
      })
    );
    expect(html).toContain('scripture-dharani-phonetics');
    expect(html).toContain('oṃ amogha vairocana hūṃ [om amogha vairochana hoom]');
    expect(html).toContain('oːm ɐmoːɡʱɐ ʋɐiɾoːtɕɐn̪ɐ ɦuːm');
  });
});

// ════════════════════════════════════════════════════════════════════════════
// Suite 5: Cloudflare Pages Edge Function (functions/hf-cdn/[[path]].js)
// ════════════════════════════════════════════════════════════════════════════

describe('5. Cloudflare Pages Edge Function Version-Aware TTL (functions/hf-cdn/[[path]].js)', () => {
  type CfContext = { request: Request; params?: { path?: string[] | string } };
  type CfModule = {
    onRequest: (ctx: CfContext) => Promise<Response>;
    onRequestGet: (ctx: CfContext) => Promise<Response>;
  };

  async function importEdgeFn(): Promise<CfModule> {
    return (await import('../../functions/hf-cdn/[[path]].js')) as unknown as CfModule;
  }

  it('exports onRequest and onRequestGet alias and serves translations/manifest.json.gz with short 300s non-immutable TTL', async () => {
    const mod = await importEdgeFn();
    expect(typeof mod.onRequest).toBe('function');
    expect(mod.onRequestGet).toBe(mod.onRequest);

    const calls: Array<{ url: string; init?: Record<string, unknown> }> = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init?: Record<string, unknown>) => {
        calls.push({ url: String(url), init });
        return new Response('gz-manifest', {
          status: 200,
          headers: {
            'content-type': 'application/gzip',
            'cache-control': 'public, max-age=999999, immutable',
          },
        });
      })
    );

    const cases: Array<{ url: string; params?: { path?: string[] | string }; expectedUpstream: string }> = [
      {
        url: 'https://sarvakosa.com/hf-cdn/translations/manifest.json.gz',
        params: { path: ['translations', 'manifest.json.gz'] },
        expectedUpstream:
          'https://huggingface.co/bhrum108/sarva-dharani-kosa-tts/resolve/main/translations/manifest.json.gz',
      },
      {
        url: 'https://sarvakosa.com/hf-cdn/translations/manifest.json.gz?v=1.1.0',
        params: { path: 'translations/manifest.json.gz' },
        expectedUpstream:
          'https://huggingface.co/bhrum108/sarva-dharani-kosa-tts/resolve/main/translations/manifest.json.gz?v=1.1.0',
      },
      {
        url: 'https://sarvakosa.com/hf-cdn/translations/./MANIFEST.JSON.GZ',
        params: undefined,
        expectedUpstream:
          'https://huggingface.co/bhrum108/sarva-dharani-kosa-tts/resolve/main/translations/MANIFEST.JSON.GZ',
      },
      {
        url: 'https://sarvakosa.com/hf-cdn/translations/manifest.json.gz',
        params: { path: ['translations', '.', 'MANIFEST.JSON.GZ'] },
        expectedUpstream:
          'https://huggingface.co/bhrum108/sarva-dharani-kosa-tts/resolve/main/translations/MANIFEST.JSON.GZ',
      },
      {
        url: 'https://sarvakosa.com/hf-cdn/translations/%6danifest.json.gz',
        params: { path: ['translations', '%6danifest.json.gz'] },
        expectedUpstream:
          'https://huggingface.co/bhrum108/sarva-dharani-kosa-tts/resolve/main/translations/%6danifest.json.gz',
      },
    ];

    for (const tc of cases) {
      calls.length = 0;
      const resp = await mod.onRequest({
        request: new Request(tc.url, { method: 'GET' }),
        params: tc.params,
      });
      expect(resp.status).toBe(200);
      expect(resp.headers.get('Cache-Control')).toBe('public, max-age=300, stale-while-revalidate=600');
      expect(resp.headers.get('Cache-Control')).not.toContain('immutable');
      expect(resp.headers.get('Access-Control-Allow-Origin')).toBe('*');
      expect(calls).toHaveLength(1);
      expect(calls[0].url).toBe(tc.expectedUpstream);
      expect(calls[0].init?.cf).toEqual({
        cacheEverything: true,
        cacheTtl: 300,
        cacheTtlByStatus: { '200-299': 300, '404': 0, '500-599': 0 },
      });
    }
  });

  it('serves versioned ?v= translation shards with 7-day immutable TTL and preserves query string upstream', async () => {
    const mod = await importEdgeFn();
    const calls: Array<{ url: string; init?: Record<string, unknown> }> = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init?: Record<string, unknown>) => {
        calls.push({ url: String(url), init });
        return new Response('gz-shard', { status: 200, headers: { 'content-type': 'application/gzip' } });
      })
    );

    const resp = await mod.onRequestGet({
      request: new Request('https://sarvakosa.com/hf-cdn/translations/en/T/T20n1153.json.gz?v=1.1.0'),
      params: { path: ['translations', 'en', 'T', 'T20n1153.json.gz'] },
    });

    expect(resp.status).toBe(200);
    expect(resp.headers.get('Cache-Control')).toBe('public, max-age=604800, immutable');
    expect(calls[0].url).toBe(
      'https://huggingface.co/bhrum108/sarva-dharani-kosa-tts/resolve/main/translations/en/T/T20n1153.json.gz?v=1.1.0'
    );
    expect(calls[0].init?.cf).toEqual({
      cacheEverything: true,
      cacheTtl: 604800,
      cacheTtlByStatus: { '200-299': 604800, '404': 0, '500-599': 0 },
    });
  });

  it('serves unversioned or blank-version translation shards with 3600s non-immutable TTL', async () => {
    const mod = await importEdgeFn();
    const calls: Array<{ url: string; init?: Record<string, unknown> }> = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init?: Record<string, unknown>) => {
        calls.push({ url: String(url), init });
        return new Response('gz-shard', { status: 200 });
      })
    );

    for (const url of [
      'https://sarvakosa.com/hf-cdn/translations/en/T/T20n1153.json.gz',
      'https://sarvakosa.com/hf-cdn/translations/en/T/T20n1153.json.gz?v=',
      'https://sarvakosa.com/hf-cdn/translations/en/T/T20n1153.json.gz?v=%20%20',
    ]) {
      calls.length = 0;
      const resp = await mod.onRequest({
        request: new Request(url),
        params: { path: ['translations', 'en', 'T', 'T20n1153.json.gz'] },
      });
      expect(resp.status).toBe(200);
      expect(resp.headers.get('Cache-Control')).toBe('public, max-age=3600, stale-while-revalidate=86400');
      expect(resp.headers.get('Cache-Control')).not.toContain('immutable');
      expect(calls[0].init?.cf).toEqual({
        cacheEverything: true,
        cacheTtl: 3600,
        cacheTtlByStatus: { '200-299': 3600, '404': 0, '500-599': 0 },
      });
    }
  });

  it('retains 7-day immutable caching for non-translation assets (corpus, ONNX models)', async () => {
    const mod = await importEdgeFn();
    const calls: Array<{ url: string; init?: Record<string, unknown> }> = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init?: Record<string, unknown>) => {
        calls.push({ url: String(url), init });
        return new Response('binary-asset', { status: 200 });
      })
    );

    for (const [url, parts] of [
      ['https://sarvakosa.com/hf-cdn/corpus/shard-12db-p0.json.gz?v=22', ['corpus', 'shard-12db-p0.json.gz']],
      ['https://sarvakosa.com/hf-cdn/sa.onnx', ['sa.onnx']],
    ] as const) {
      calls.length = 0;
      const resp = await mod.onRequest({
        request: new Request(url),
        params: { path: [...parts] },
      });
      expect(resp.status).toBe(200);
      expect(resp.headers.get('Cache-Control')).toBe('public, max-age=604800, immutable');
      expect(calls[0].init?.cf).toEqual({
        cacheEverything: true,
        cacheTtl: 604800,
        cacheTtlByStatus: { '200-299': 604800, '404': 0, '500-599': 0 },
      });
    }
  });

  it('handles OPTIONS preflight (204), non-2xx upstream (404 without immutable caching), and upstream errors (502)', async () => {
    const mod = await importEdgeFn();
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    // OPTIONS preflight
    const optResp = await mod.onRequest({
      request: new Request('https://sarvakosa.com/hf-cdn/translations/manifest.json.gz', {
        method: 'OPTIONS',
      }),
      params: { path: ['translations', 'manifest.json.gz'] },
    });
    expect(optResp.status).toBe(204);
    expect(optResp.headers.get('Access-Control-Allow-Origin')).toBe('*');
    expect(fetchMock).not.toHaveBeenCalled();

    // Upstream 404
    fetchMock.mockResolvedValueOnce(new Response('Not Found', { status: 404 }));
    const notFoundResp = await mod.onRequest({
      request: new Request('https://sarvakosa.com/hf-cdn/translations/en/T/T99n9999.json.gz?v=1.1.0'),
      params: { path: ['translations', 'en', 'T', 'T99n9999.json.gz'] },
    });
    expect(notFoundResp.status).toBe(404);
    expect(notFoundResp.headers.get('Access-Control-Allow-Origin')).toBe('*');
    expect(notFoundResp.headers.get('Cache-Control') ?? '').not.toContain('public, max-age=');

    // Upstream network error -> 502 with CORS
    fetchMock.mockRejectedValueOnce(new Error('upstream reset'));
    const errResp = await mod.onRequest({
      request: new Request('https://sarvakosa.com/hf-cdn/translations/manifest.json.gz'),
      params: { path: ['translations', 'manifest.json.gz'] },
    });
    expect(errResp.status).toBe(502);
    expect(errResp.headers.get('Access-Control-Allow-Origin')).toBe('*');
  });

  it('blocks malformed-percent + .. + %6D bypass (C1-4), rejects repo-escape/leading-.. SSRF with 400 and 0 fetch (C1-5), normalizes backslashes & empty params.path (C1-6), and overrides 304 Cache-Control with null body (C1-7)', async () => {
    const mod = await importEdgeFn();
    const calls: Array<{ url: string; init?: Record<string, unknown> }> = [];
    const fetchMock = vi.fn(async (url: string, init?: Record<string, unknown>) => {
      calls.push({ url: String(url), init });
      return new Response('ok', {
        status: 200,
        headers: { 'cache-control': 'public, max-age=604800, immutable' },
      });
    });
    vi.stubGlobal('fetch', fetchMock);

    // 1. C1-4: Malformed %E0%A4%A + .. + %6Danifest.json.gz?v=1.1.0 MUST get 300s non-immutable (NOT 7-day immutable)
    for (const bypassPath of [
      ['translations', '%E0%A4%A', '..', '%6Danifest.json.gz'],
      ['translations', 'foo%E0%A4%A%2F..%2F%6Danifest.json.gz'],
    ]) {
      calls.length = 0;
      const resp = await mod.onRequest({
        request: new Request('https://sarvakosa.com/hf-cdn/translations/manifest.json.gz?v=1.1.0'),
        params: { path: bypassPath },
      });
      expect(resp.status).toBe(200);
      expect(resp.headers.get('Cache-Control')).toBe('public, max-age=300, stale-while-revalidate=600');
      expect(resp.headers.get('Cache-Control')).not.toContain('immutable');
      expect(calls[0].init?.cf).toEqual({
        cacheEverything: true,
        cacheTtl: 300,
        cacheTtlByStatus: { '200-299': 300, '404': 0, '500-599': 0 },
      });
    }

    // 2. C1-5: Leading '..' manifest re-entry AND arbitrary HF repo SSRF MUST return HTTP 400 with ZERO upstream fetches
    for (const attack of [
      ['..', '..', 'resolve', 'main', 'translations', 'manifest.json.gz'],
      ['translations', '..', '..', 'resolve', 'main', 'translations', 'manifest.json.gz'],
      ['%2e%2e', '%2e%2e', 'resolve', 'main', 'translations', 'manifest.json.gz'],
      ['%252e%252e', '%252e%252e', 'resolve', 'main', 'translations', 'manifest.json.gz'],
      ['translations', '..%2F..%2Fresolve%2Fmain%2Ftranslations%2Fmanifest.json.gz'],
      ['..', '..', '..', '..', 'attacker-org', 'evil-repo', 'resolve', 'main', 'payload.js'],
      ['translations', 'manifest.json.gz#injected'],
    ]) {
      calls.length = 0;
      const resp = await mod.onRequest({
        request: new Request('https://sarvakosa.com/hf-cdn/translations/manifest.json.gz'),
        params: { path: attack },
      });
      expect(resp.status, `expected 400 for ${JSON.stringify(attack)}`).toBe(400);
      expect(resp.headers.get('Access-Control-Allow-Origin')).toBe('*');
      expect(calls, `must not call upstream fetch for ${JSON.stringify(attack)}`).toHaveLength(0);
    }

    // 3. C1-6: Backslash delimiters MUST normalize to '/' and enforce 300s (manifest) / 3600s (unversioned shard)
    calls.length = 0;
    const bsManifest = await mod.onRequest({
      request: new Request('https://sarvakosa.com/hf-cdn/translations/manifest.json.gz'),
      params: { path: ['translations\\manifest.json.gz'] },
    });
    expect(bsManifest.status).toBe(200);
    expect(bsManifest.headers.get('Cache-Control')).toBe('public, max-age=300, stale-while-revalidate=600');
    expect(bsManifest.headers.get('Cache-Control')).not.toContain('immutable');
    expect(calls[0].url).toBe(
      'https://huggingface.co/bhrum108/sarva-dharani-kosa-tts/resolve/main/translations/manifest.json.gz'
    );
    expect(calls[0].init?.cf).toEqual({
      cacheEverything: true,
      cacheTtl: 300,
      cacheTtlByStatus: { '200-299': 300, '404': 0, '500-599': 0 },
    });

    calls.length = 0;
    const bsShard = await mod.onRequest({
      request: new Request('https://sarvakosa.com/hf-cdn/translations/en/T/T20n1153.json.gz'),
      params: { path: ['translations\\en\\T\\T20n1153.json.gz'] },
    });
    expect(bsShard.status).toBe(200);
    expect(bsShard.headers.get('Cache-Control')).toBe('public, max-age=3600, stale-while-revalidate=86400');
    expect(bsShard.headers.get('Cache-Control')).not.toContain('immutable');
    expect(calls[0].url).toBe(
      'https://huggingface.co/bhrum108/sarva-dharani-kosa-tts/resolve/main/translations/en/T/T20n1153.json.gz'
    );
    expect(calls[0].init?.cf).toEqual({
      cacheEverything: true,
      cacheTtl: 3600,
      cacheTtlByStatus: { '200-299': 3600, '404': 0, '500-599': 0 },
    });

    // Empty params.path: [] falls back cleanly to incomingUrl.pathname
    calls.length = 0;
    const emptyParamsResp = await mod.onRequest({
      request: new Request('https://sarvakosa.com/hf-cdn/translations/manifest.json.gz'),
      params: { path: [] },
    });
    expect(emptyParamsResp.status).toBe(200);
    expect(emptyParamsResp.headers.get('Cache-Control')).toBe('public, max-age=300, stale-while-revalidate=600');
    expect(calls[0].url).toBe(
      'https://huggingface.co/bhrum108/sarva-dharani-kosa-tts/resolve/main/translations/manifest.json.gz'
    );

    // 4. C1-7: Upstream 304 Not Modified MUST override upstream immutable Cache-Control and emit null body
    fetchMock.mockResolvedValueOnce(
      new Response(null, {
        status: 304,
        headers: { 'cache-control': 'public, max-age=604800, immutable', etag: '"v1.1.0"' },
      })
    );
    const r304 = await mod.onRequest({
      request: new Request('https://sarvakosa.com/hf-cdn/translations/manifest.json.gz'),
      params: { path: ['translations', 'manifest.json.gz'] },
    });
    expect(r304.status).toBe(304);
    expect(r304.body).toBeNull();
    expect(r304.headers.get('Cache-Control')).toBe('public, max-age=300, stale-while-revalidate=600');
    expect(r304.headers.get('Cache-Control')).not.toContain('immutable');
    expect(r304.headers.get('ETag')).toBe('"v1.1.0"');
    expect(r304.headers.get('Access-Control-Allow-Origin')).toBe('*');

    // 204 No Content also passes null body safely
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 204 }));
    const r204 = await mod.onRequest({
      request: new Request('https://sarvakosa.com/hf-cdn/translations/en/T/T20n1153.json.gz'),
      params: { path: ['translations', 'en', 'T', 'T20n1153.json.gz'] },
    });
    expect(r204.status).toBe(204);
    expect(r204.body).toBeNull();
  });
});

// ════════════════════════════════════════════════════════════════════════════
// Suite 6: F17 Heirloom Typography, Dhāraṇī Phonetics UI Parity & CSS Hygiene
// ════════════════════════════════════════════════════════════════════════════

describe('6. F17 Heirloom Reader Helpers, Unmarked Phonetics Parity, Search/Copy, Provenance & CSS Hygiene', () => {
  it('localizes provisional phonetic labels across all 30 modes without leaking Chinese into non-Chinese languages', () => {
    for (const zhMode of ['original', 'lzh-Hans', 'zh-modern']) {
      expect(getProvisionalPhoneticLabel(zhMode)).toBe('拟构待校');
    }
    expect(getProvisionalPhoneticLabel('ja')).toBe('暫定再構');
    expect(getProvisionalPhoneticLabel('ja')).not.toBe('拟构待校');

    for (const code of STATIC_DB_SCRIPTURE_LANG_CODES) {
      const label = getProvisionalPhoneticLabel(code);
      expect(label.trim().length, `empty provisional label for ${code}`).toBeGreaterThan(0);
      if (code !== 'zh-modern') {
        expect(label, `leaked Chinese provisional label in ${code}`).not.toContain('拟构待校');
      }
      if (code !== 'zh-modern' && code !== 'ja') {
        expect(label, `unexpected Han character in ${code}: ${label}`).not.toMatch(/[\u4e00-\u9fff]/);
      }
      if (code === 'mn') {
        expect(label).not.toMatch(/[\u1800-\u18af]/);
      }
    }

    // Prototype-safe & unknown fallback
    for (const bad of ['__proto__', 'constructor', 'prototype', 'toString', '', 'xx-unknown']) {
      expect(getProvisionalPhoneticLabel(bad)).toBe('Provisional');
    }
    expect(getProvisionalPhoneticLabel(null as unknown as string)).toBe('Provisional');

    // formatDharaniPhoneticLabel & formatSanskritIastLabel
    expect(
      formatDharaniPhoneticLabel(
        { localLabel: 'English Pronunciation', source: 'llm_reconstructed_provisional' },
        'en'
      )
    ).toBe('English Pronunciation · Provisional');
    expect(
      formatDharaniPhoneticLabel(
        { localLabel: '日本語音写', source: 'llm_reconstructed_provisional' },
        'ja'
      )
    ).toBe('日本語音写 · 暫定再構');
    expect(
      formatDharaniPhoneticLabel({ localLabel: 'English Pronunciation', source: 'curated' }, 'en')
    ).toBe('English Pronunciation');
    expect(
      formatSanskritIastLabel({ localScript: '', source: 'llm_reconstructed_provisional' }, 'fr')
    ).toBe('Sanskrit IAST · Provisoire');
    expect(
      formatSanskritIastLabel({ localScript: 'om', source: 'llm_reconstructed_provisional' }, 'fr')
    ).toBe('Sanskrit IAST');
  });

  it('detects accurate lang="sa-Latn" on pure Latin/IAST dhāraṇīs and preserves fallback on Han/mixed/non-Latin', () => {
    expect(detectDharaniHtmlLang('oṃ maṇi padme hūṃ')).toBe('sa-Latn');
    expect(detectDharaniHtmlLang('gate gate pāragate pārasaṃgate bodhi svāhā', 'zh-Hant')).toBe('sa-Latn');
    expect(detectDharaniHtmlLang('曩謨薩嚩怛他蘗多南', 'zh-Hant')).toBe('zh-Hant');
    expect(detectDharaniHtmlLang('唵(oṃ)啞吽', 'zh-Hant')).toBe('zh-Hant');
    expect(detectDharaniHtmlLang('   ', 'zh-Hans')).toBe('zh-Hans');
    expect(detectDharaniHtmlLang('oṃ maṇi padme hūṃ'.normalize('NFD'))).toBe('sa-Latn');
    expect(detectDharaniHtmlLang('ཨོཾ་མ་ཎི་པདྨེ་ཧཱུྃ', 'bo')).toBe('bo');
    expect(detectDharaniHtmlLang('ཨོཾ་མ་ཎི་པདྨེ་ཧཱུྃ (oṃ)', 'bo')).toBe('bo');
    expect(detectDharaniHtmlLang('ཨོཾ་མ་ཎི་པདྨེ་ཧཱུྃ (oṃ)', 'zh-Hant')).toBe('zh-Hant');
    expect(detectDharaniHtmlLang('ॐ मणि पद्मे हूँ (oṃ)', 'zh-Hant')).toBe('zh-Hant');
    expect(detectDharaniHtmlLang('× ÷', 'zh-Hant')).toBe('zh-Hant');
    expect(detectDharaniHtmlLang('2 × 3 ÷ 1', 'zh-Hant')).toBe('zh-Hant');
    expect(formatDatasetVersionBadge('1.1.0')).toBe('v1.1.0');
    expect(formatDatasetVersionBadge('v1.1.0')).toBe('v1.1.0');
    expect(formatDatasetVersionBadge('  ')).toBe('');
    expect(formatDatasetVersionBadge(null)).toBe('');
  });

  it('handles phonetics renderability, IAST dedup, search text, and unified clipboard copy for marked kind==="d" and unmarked kind==="t" dhāraṇīs', () => {
    const unmatched: DharaniPhoneticEntry = {
      paraIndex: 3,
      source: 'unmatched_chinese_only',
      matchedEntryId: '',
      sanskritIast: '',
      ipa: '',
      localScript: '',
      localLabel: 'Unmatched',
    };
    const enProvisional: DharaniPhoneticEntry = {
      paraIndex: 2,
      source: 'llm_reconstructed_provisional',
      matchedEntryId: '',
      sanskritIast: 'oṃ amogha vairocana hūṃ',
      ipa: 'oːm ɐmoːɡʱɐ ʋɐiɾoːtɕɐn̪ɐ ɦuːm',
      localScript: 'oṃ amogha vairocana hūṃ [om amogha vairochana hoom]',
      localLabel: 'English Pronunciation Guide',
    };
    const jaCurated: DharaniPhoneticEntry = {
      paraIndex: 1,
      source: 'curated',
      matchedEntryId: 'curated:lotus-26',
      sanskritIast: 'anye manye mane mamane',
      ipa: 'ɐn̪jeː mɐn̪jeː mɐn̪eː mɐmɐn̪eː',
      localScript: 'アニェー マニェー マネー ママネー',
      localLabel: 'カタカナ音写',
    };

    const phoneticsMap: Record<string, DharaniPhoneticEntry> = {
      '1': jaCurated,
      '2': enProvisional,
      '3': unmatched,
    };

    expect(getDharaniPhoneticEntry(phoneticsMap, 1)).toEqual(jaCurated);
    expect(getDharaniPhoneticEntry(phoneticsMap, -1)).toBeNull();
    expect(getDharaniPhoneticEntry(phoneticsMap, 99)).toBeNull();
    expect(getDharaniPhoneticEntry(null, 1)).toBeNull();

    expect(hasRenderableDharaniPhonetics(unmatched)).toBe(false);
    expect(hasRenderableDharaniPhonetics(enProvisional)).toBe(true);
    expect(hasRenderableDharaniPhonetics(jaCurated)).toBe(true);

    // enProvisional.localScript starts with sanskritIast -> no duplicate Sanskrit IAST row
    expect(shouldShowSeparateSanskritIast(enProvisional)).toBe(false);
    // jaCurated.localScript is Katakana -> separate Sanskrit IAST row MUST appear
    expect(shouldShowSeparateSanskritIast(jaCurated)).toBe(true);

    expect(getDharaniPhoneticSearchText(unmatched)).toBe('');
    expect(getDharaniPhoneticSearchText(jaCurated)).toContain('アニェー');
    expect(getDharaniPhoneticSearchText(jaCurated)).toContain('anye manye');
    expect(getDharaniPhoneticSearchText(jaCurated)).toContain('ɐn̪jeː');

    // Unified clipboard copy — bilingual Japanese mode with unmarked kind === 't' + marked kind === 'd'
    const copiedBilingual = buildDisplayedScriptureCopyText({
      title: '妙法蓮華経',
      byline: '鳩摩羅什訳',
      langCode: 'ja',
      langLabelZh: '日语',
      bilingual: true,
      isShowingTranslation: true,
      dharaniPhonetics: phoneticsMap,
      paragraphs: [
        { idx: 0, kind: 'h', originalText: '陀羅尼品第二十六', displayText: '陀羅尼品第二十六' },
        { idx: 1, kind: 't', originalText: '安爾曼爾摩禰摩摩禰', displayText: '安爾曼爾摩禰摩摩禰' },
        { idx: 2, kind: 'd', originalText: '唵阿謨伽尾盧左曩吽', displayText: '唵阿謨伽尾盧左曩吽' },
        { idx: 3, kind: 't', originalText: '爾時世尊讚言', displayText: 'その時世尊は讃嘆された' },
      ],
    });
    // Unmarked verbatim dhāraṇī (`kind === 't'` with identical original/display text + phonetics)
    // is emitted once without redundant `【原文】`/`【日语】` duplication, followed by its phonetics
    expect(copiedBilingual).toContain('安爾曼爾摩禰摩摩禰');
    expect(copiedBilingual).not.toContain('【原文】安爾曼爾摩禰摩摩禰');
    expect(copiedBilingual).not.toContain('【日语】安爾曼爾摩禰摩摩禰');
    // Regular translated prose still renders full bilingual pair
    expect(copiedBilingual).toContain('【原文】爾時世尊讚言');
    expect(copiedBilingual).toContain('【日语】その時世尊は讃嘆された');
    expect(copiedBilingual).toContain('カタカナ音写: アニェー マニェー マネー ママネー');
    expect(copiedBilingual).toContain('Sanskrit IAST: anye manye mane mamane');
    expect(copiedBilingual).toContain('IPA: ɐn̪jeː mɐn̪jeː mɐn̪eː mɐmɐn̪eː');
    // Provisional suffix localized to Japanese (NEVER '拟构待校')
    expect(copiedBilingual).toContain('English Pronunciation Guide · 暫定再構:');
    expect(copiedBilingual).not.toContain('拟构待校');
    // Non-duplicate IAST on enProvisional (already starts with sanskritIast)
    expect(copiedBilingual).not.toContain('Sanskrit IAST: oṃ amogha vairocana hūṃ');
    expect(copiedBilingual).not.toContain('undefined');
    expect(copiedBilingual).not.toContain('[object Object]');

    // Original mode (isShowingTranslation: false) MUST NOT append dharaniPhonetics
    const copiedOrig = buildDisplayedScriptureCopyText({
      langCode: 'original',
      isShowingTranslation: false,
      dharaniPhonetics: phoneticsMap,
      paragraphs: [{ idx: 1, kind: 't', originalText: '安爾曼爾', displayText: '安爾曼爾' }],
    });
    expect(copiedOrig).toBe('安爾曼爾');
  });

  it('renders unmarked kind==="t" dharaniPhonetics, localized provisional labels, dataset version badge, Latin lang="sa-Latn", and CanonTextView copy button in BOTH readers', () => {
    const manifestV11 = makeSampleManifest({ version: '1.1.0' });
    const entry: DharaniEntry = {
      id: 'canon-scripture-T09n0262',
      titleZh: '妙法蓮華經',
      titleSanskrit: 'Saddharmapuṇḍarīka-sūtra',
      category: '经藏',
      tradition: '汉传大乘',
      aliases: [],
      tags: ['法华经'],
      summary: '法华经陀罗尼品',
      provenance: {
        cbetaId: 'T09n0262',
        taishoVol: 'T09',
        translator: '姚秦 鳩摩羅什譯',
        dynasty: '姚秦',
        sourceUrl: 'https://cbetaonline.dila.edu.tw/zh/T09n0262',
      },
      verses: [],
    };
    const loadedSource: UniversalLoadedSource = {
      title: '妙法蓮華經',
      byline: '姚秦 鳩摩羅什譯',
      lang: 'zh-Hant',
      paragraphs: [
        { kind: 'head', text: '陀羅尼品第二十六' },
        { kind: 'text', text: '安爾曼爾摩禰摩摩禰' }, // Unmarked kind==='t' dhāraṇī
        { kind: 'dharani', text: 'oṃ maṇi padme hūṃ' }, // Pure Latin/IAST kind==='d'
        { kind: 'dharani', text: '曩謨薩嚩怛他蘗多南' }, // Han kind==='d'
        { kind: 'text', text: '爾時佛告藥王菩薩。' }, // Unmatched placeholder entry
      ],
    };
    const canonItem: CanonCatalogItem = {
      id: 'T09n0262',
      collection: 'T',
      vol: 'T09',
      title: '妙法蓮華經',
      byline: '姚秦 鳩摩羅什譯',
      chars: 69000,
      dharani: 2,
      hasDharani: true,
      entryIds: [],
    };
    const canonText: CanonTextFile = {
      id: 'T09n0262',
      collection: 'T',
      title: '妙法蓮華經',
      byline: '姚秦 鳩摩羅什譯',
      paragraphs: [
        ['h', '陀羅尼品第二十六'],
        ['t', '安爾曼爾摩禰摩摩禰'],
        ['d', 'oṃ maṇi padme hūṃ'],
        ['d', '曩謨薩嚩怛他蘗多南'],
        ['t', '爾時佛告藥王菩薩。'],
      ],
      dharani: [
        { index: 2, title: '六字大明咒', preview: 'oṃ maṇi padme hūṃ' },
        { index: 3, title: '大随求咒', preview: '曩謨薩嚩怛他蘗多南' },
      ],
    };

    const enTranslation: ScriptureTranslationFile = {
      id: 'T09n0262',
      lang: 'en',
      title: 'Lotus Sūtra',
      byline: 'Translated by Kumārajīva',
      model: 'buddhist-nlp/mitra-qwen35-translate',
      standard: 'academic-v1',
      generatedAt: '2026-12-04T00:00:00Z',
      qaScore: 99,
      paragraphs: [
        ['h', 'Chapter 26: Dhāraṇī'],
        ['t', '安爾曼爾摩禰摩摩禰'],
        ['d', 'oṃ maṇi padme hūṃ'],
        ['d', '曩謨薩嚩怛他蘗多南'],
        ['t', 'At that time the Buddha addressed Bodhisattva Medicine King.'],
      ],
      dharaniPhonetics: {
        '1': {
          paraIndex: 1,
          source: 'curated',
          matchedEntryId: 'curated:lotus-ch26',
          sanskritIast: 'anye manye mane mamane',
          ipa: 'ɐn̪jeː mɐn̪jeː mɐn̪eː mɐmɐn̪eː',
          localScript: 'anye manye mane mamane [an-yeh man-yeh]',
          localLabel: 'English Pronunciation',
        },
        '2': {
          paraIndex: 2,
          source: 'llm_reconstructed_provisional',
          matchedEntryId: '',
          sanskritIast: 'oṃ maṇi padme hūṃ',
          ipa: 'oːm mɐɳɪ pɐdmeː ɦuːm',
          localScript: 'oṃ maṇi padme hūṃ [om mani padme hoom]',
          localLabel: 'English Pronunciation',
        },
        '4': {
          paraIndex: 4,
          source: 'unmatched_chinese_only',
          matchedEntryId: '',
          sanskritIast: '',
          ipa: '',
          localScript: '',
          localLabel: 'Unmatched',
        },
      },
    };

    const jaTranslation: ScriptureTranslationFile = {
      ...enTranslation,
      lang: 'ja',
      title: '妙法蓮華経',
      dharaniPhonetics: {
        '2': {
          paraIndex: 2,
          source: 'llm_reconstructed_provisional',
          matchedEntryId: '',
          sanskritIast: 'oṃ maṇi padme hūṃ',
          ipa: 'oːm mɐɳɪ pɐdmeː ɦuːm',
          localScript: 'オーム マニ パドメー フーム',
          localLabel: 'カタカナ音写',
        },
      },
    };

    for (const bilingual of [false, true]) {
      const inlineHtml = renderToStaticMarkup(
        React.createElement(InlineOriginalTextPanel, {
          entry,
          initialLoadedSource: loadedSource,
          initialLanguage: 'en',
          initialBilingual: bilingual,
          initialManifest: manifestV11,
          initialTranslationResult: { status: 'ready', data: enTranslation },
        })
      );
      const canonHtml = renderToStaticMarkup(
        React.createElement(CanonTextView, {
          item: canonItem,
          entries: [],
          onClose: () => {},
          initialText: canonText,
          initialLanguage: 'en',
          initialBilingual: bilingual,
          initialManifest: manifestV11,
          initialTranslationResult: { status: 'ready', data: enTranslation },
        })
      );

      for (const [name, html] of [
        [`InlineOriginalTextPanel(bilingual=${bilingual})`, inlineHtml],
        [`CanonTextView(bilingual=${bilingual})`, canonHtml],
      ] as const) {
        // 1. Unmarked kind==='t' phonetics rendered once in BOTH single-column & bilingual modes
        expect(html.match(/data-dharani-phonetics="1"/g), `${name} unmarked phonetics`).toHaveLength(1);
        expect(html).toContain('anye manye mane mamane [an-yeh man-yeh]');
        // 2. Marked kind==='d' phonetics rendered EXACTLY ONCE (no duplication) + localized provisional suffix
        expect(html.match(/data-dharani-phonetics="2"/g), `${name} marked phonetics`).toHaveLength(1);
        expect(html).toContain('English Pronunciation · Provisional');
        expect(html).not.toContain('拟构待校');
        // 3. Unmatched empty entry NOT rendered
        expect(html).not.toContain('data-dharani-phonetics="4"');
        // 4. Dataset version provenance badge present
        expect(html).toContain('scripture-translation-version-badge');
        expect(html).toContain('data-dataset-version="1.1.0"');
        expect(html).toContain('>v1.1.0<');
        // 5. Pure Latin/IAST kind==='d' carries lang="sa-Latn", Han kind==='d' retains lang="zh-Hant"
        expect(html).toMatch(/lang="sa-Latn"[^>]*>[^<]*<span class="scripture-dharani-tag">[^<]*<\/span>oṃ maṇi padme hūṃ/);
        expect(html).toMatch(/lang="zh-Hant"[^>]*>[^<]*<span class="scripture-dharani-tag">[^<]*<\/span>曩謨薩嚩怛他蘗多南/);
      }

      // 6. CanonTextView renders toolbar 复制 button
      expect(canonHtml).toContain('>复制<');
    }

    // Japanese localized provisional suffix ('暫定再構', zero '拟构待校')
    const jaHtml = renderToStaticMarkup(
      React.createElement(CanonTextView, {
        item: canonItem,
        entries: [],
        onClose: () => {},
        initialText: canonText,
        initialLanguage: 'ja',
        initialManifest: manifestV11,
        initialTranslationResult: { status: 'ready', data: jaTranslation },
      })
    );
    expect(jaHtml).toContain('カタカナ音写 · 暫定再構');
    expect(jaHtml).not.toContain('拟构待校');

    // Original mode (Mode A) also assigns lang="sa-Latn" to pure Latin kind==='d' in BOTH readers
    const inlineOrigHtml = renderToStaticMarkup(
      React.createElement(InlineOriginalTextPanel, {
        entry,
        initialLoadedSource: loadedSource,
        initialLanguage: 'original',
        initialManifest: manifestV11,
      })
    );
    const canonOrigHtml = renderToStaticMarkup(
      React.createElement(CanonTextView, {
        item: canonItem,
        entries: [],
        onClose: () => {},
        initialText: canonText,
        initialLanguage: 'original',
        initialManifest: manifestV11,
      })
    );
    expect(inlineOrigHtml).toMatch(/lang="sa-Latn"[^>]*>oṃ maṇi padme hūṃ/);
    expect(canonOrigHtml).toMatch(/lang="sa-Latn"[^>]*>oṃ maṇi padme hūṃ/);
  });

  it('enforces CSS heirloom typography (white-space: pre-line), valid theme tokens (zero --bg-soft), query highlight rules, and zero hardcoded Chinese provisional suffix in UI components', () => {
    const repoRoot = path.resolve(__dirname, '../..');
    const componentsCss = fs.readFileSync(path.join(repoRoot, 'src/styles/components.css'), 'utf8');
    const readerCss = fs.readFileSync(path.join(repoRoot, 'src/styles/originalReader.css'), 'utf8');
    const canonTsx = fs.readFileSync(path.join(repoRoot, 'src/components/catalog/CanonLibrary.tsx'), 'utf8');
    const inlineTsx = fs.readFileSync(
      path.join(repoRoot, 'src/components/reader/InlineOriginalTextPanel.tsx'),
      'utf8'
    );

    expect(componentsCss).toMatch(/\.canon-text-body p\s*\{[^}]*white-space:\s*pre-line/);
    expect(readerCss).toMatch(/\.inline-orig-p\s*\{[^}]*white-space:\s*pre-line/);
    expect(readerCss).toMatch(/\.scripture-bilingual-col p\s*\{[^}]*white-space:\s*pre-line/);
    expect(readerCss).toMatch(/\.scripture-translated-body p\s*\{[^}]*white-space:\s*pre-line/);

    expect(readerCss).not.toContain('--bg-soft');
    expect(componentsCss).not.toContain('--bg-soft');
    expect(readerCss).toMatch(/\.scripture-dharani-phonetics\s*\{[^}]*background:\s*var\(--bg-elevated\)/);
    expect(readerCss).toContain('.scripture-dharani-phonetics mark.orig-query-mark');
    expect(readerCss).toContain("[data-theme='dark'] .scripture-dharani-phonetics mark.orig-query-mark");
    expect(readerCss).toContain('.scripture-translation-version-badge');

    expect(canonTsx).not.toContain('拟构待校');
    expect(inlineTsx).not.toContain('拟构待校');
  });
});


