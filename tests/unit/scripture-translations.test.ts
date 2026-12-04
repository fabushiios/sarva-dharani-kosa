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
  getAvailableLanguagesForScripture,
  loadScriptureTranslation,
  loadTranslationManifest,
  parseCanonicalScriptureId,
  resetTranslationServiceState,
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

function createMockCacheStorage() {
  const buckets = new Map<string, Map<string, Response>>();
  const opened: string[] = [];
  const putCalls: Array<{ bucket: string; key: string }> = [];

  const cachesMock = {
    open: vi.fn(async (name: string) => {
      opened.push(name);
      if (!buckets.has(name)) buckets.set(name, new Map());
      const store = buckets.get(name)!;
      return {
        match: vi.fn(async (key: string) => store.get(key)?.clone()),
        put: vi.fn(async (key: string, resp: Response) => {
          putCalls.push({ bucket: name, key });
          store.set(key, resp.clone());
        }),
      };
    }),
  };

  return { cachesMock, buckets, opened, putCalls };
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

