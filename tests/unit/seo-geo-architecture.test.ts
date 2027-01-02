import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { parseSpaDeepLinkFromSearch } from '../../src/core/seo/spaDeepLink';
import {
  computeSeoHeadState,
  DEFAULT_SEO_CANONICAL,
  DEFAULT_SEO_TITLE,
  useSeoHead,
} from '../../src/core/seo/useSeoHead';
import { App } from '../../src/App';
import { Header } from '../../src/components/layout/Header';
import { FIRST_SCREEN_CORPUS } from '../../src/data/firstScreenCorpus';
import type { DharaniEntry } from '../../src/types/kosaTypes';

// Cloudflare Pages Edge Functions & shared edge libraries (plain ESM .js)
import * as dharaniFn from '../../functions/dharani/[[path]].js';
import * as sutraFn from '../../functions/sutra/[[path]].js';
import * as topicFn from '../../functions/topic/[[path]].js';
import * as glossaryFn from '../../functions/glossary/[[path]].js';
import * as meritsFn from '../../functions/merits/[[path]].js';
import * as canonFn from '../../functions/canon/[[path]].js';
import * as databasesFn from '../../functions/databases/[[path]].js';
import * as aiFn from '../../functions/ai.js';
import * as phoneticsFn from '../../functions/phonetics.js';
import * as faqFn from '../../functions/faq.js';
import * as aboutFn from '../../functions/about.js';
import * as geoApiFn from '../../functions/api/geo/[[path]].js';

const ROOT_DIR = path.resolve(__dirname, '../..');
const PUBLIC_DIR = path.join(ROOT_DIR, 'public');
const CANONICAL_ORIGIN = 'https://sarvakosa.com';
const BETA_ORIGIN = 'https://beta.sarva-dharani-kosa.pages.dev';

type EdgeHandler = (context: {
  request: Request;
  env: { ASSETS: { fetch: (req: Request | string) => Promise<Response> } };
  params?: Record<string, string | string[]>;
}) => Promise<Response>;

const diskAssets = {
  async fetch(input: Request | string): Promise<Response> {
    const rawUrl = typeof input === 'string' ? input : input.url;
    const u = new URL(rawUrl);
    const decodedPath = decodeURIComponent(u.pathname).replace(/^\/+/, '');
    const fullPath = path.resolve(PUBLIC_DIR, decodedPath);
    if (!fullPath.startsWith(PUBLIC_DIR + path.sep) || !fs.existsSync(fullPath)) {
      return new Response('Not Found', { status: 404 });
    }
    const stat = fs.statSync(fullPath);
    if (!stat.isFile()) {
      return new Response('Not Found', { status: 404 });
    }
    const buf = fs.readFileSync(fullPath);
    const ct = fullPath.endsWith('.gz')
      ? 'application/gzip'
      : fullPath.endsWith('.json')
        ? 'application/json; charset=utf-8'
        : 'application/octet-stream';
    return new Response(buf, { status: 200, headers: { 'Content-Type': ct } });
  },
};

function makeContext(
  urlStr: string,
  init: RequestInit = {},
  pathSegments?: string[]
) {
  const request = new Request(urlStr, init);
  return {
    request,
    env: { ASSETS: diskAssets },
    params: pathSegments ? { path: pathSegments } : {},
  };
}

function readGzipJson<T = unknown>(relPublicPath: string): T {
  const buf = fs.readFileSync(path.join(PUBLIC_DIR, relPublicPath));
  return JSON.parse(zlib.gunzipSync(buf).toString('utf8')) as T;
}

function extractJsonLdScripts(html: string): Array<Record<string, unknown>> {
  const matches = [
    ...html.matchAll(/<script\s+type="application\/ld\+json"[^>]*>([\s\S]*?)<\/script>/gi),
  ];
  return matches.map((m) => JSON.parse(m[1].trim()) as Record<string, unknown>);
}

function extractCanonicalHref(html: string): string | null {
  const m = html.match(/<link\s+rel="canonical"\s+href="([^"]+)"/i);
  return m ? m[1] : null;
}

function readPngDimensions(filePath: string): { isPng: boolean; width: number; height: number } {
  const buf = fs.readFileSync(filePath);
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const isPng = buf.length >= 24 && buf.subarray(0, 8).equals(sig);
  return {
    isPng,
    width: isPng ? buf.readUInt32BE(16) : 0,
    height: isPng ? buf.readUInt32BE(20) : 0,
  };
}

describe('SEO & GEO Full-Stack Architecture Verification', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  describe('1. Static SEO/GEO Files, Multi-Part Sitemaps, Brand Assets & Static Markdown Hubs', () => {
    it('validates public/robots.txt allows all major search + AI crawlers and references sitemaps & GEO files', () => {
      const robots = fs.readFileSync(path.join(PUBLIC_DIR, 'robots.txt'), 'utf8');
      const requiredAgents = [
        '*',
        'Googlebot',
        'Bingbot',
        'Baiduspider',
        'YandexBot',
        'DuckDuckBot',
        'Applebot',
        'OAI-SearchBot',
        'GPTBot',
        'ChatGPT-User',
        'ClaudeBot',
        'Claude-SearchBot',
        'Claude-User',
        'PerplexityBot',
        'Perplexity-User',
        'Google-Extended',
        'Applebot-Extended',
        'DeepSeekBot',
        'Bytespider',
        'Meta-ExternalAgent',
        'GrokBot',
      ];
      for (const ua of requiredAgents) {
        expect(robots).toContain(`User-agent: ${ua}`);
      }
      expect(robots).toContain('Allow: /');
      expect(robots).toContain('Disallow: /source-proxy/');
      expect(robots).toContain('Disallow: /ort-cdn/');
      expect(robots).toContain('Disallow: /qa-api/');
      expect(robots).toContain('Sitemap: https://sarvakosa.com/sitemap.xml');
      expect(robots).toContain('https://sarvakosa.com/llms.txt');
      expect(robots).toContain('https://sarvakosa.com/llms-full.txt');
      expect(robots).toContain('https://sarvakosa.com/openapi.json');
      expect(robots).toContain('https://sarvakosa.com/.well-known/ai-knowledge.json');
      expect(robots).toContain('https://sarvakosa.com/feed.xml');
    });

    it('validates sitemap.xml and all 7 sub-sitemaps (<=5,000 URLs/file, 0 duplicates, >=15,000 URLs, 0 thin stubs)', () => {
      const indexXml = fs.readFileSync(path.join(PUBLIC_DIR, 'sitemap.xml'), 'utf8');
      expect(indexXml.startsWith('<?xml version="1.0" encoding="UTF-8"?>')).toBe(true);
      expect(indexXml).toContain('<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">');
      expect(indexXml).toContain('</sitemapindex>');

      const subLocs = [...indexXml.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1]);
      expect(subLocs).toHaveLength(7);
      const expectedFiles = [
        'sitemap-core.xml',
        'sitemap-topics.xml',
        'sitemap-dharanis-1.xml',
        'sitemap-dharanis-2.xml',
        'sitemap-sutras-1.xml',
        'sitemap-sutras-2.xml',
        'sitemap-glossary.xml',
      ];
      for (const f of expectedFiles) {
        expect(subLocs).toContain(`${CANONICAL_ORIGIN}/${f}`);
      }

      const uniqueUrls = new Set<string>();
      let totalUrls = 0;
      const dharaniSitemapSegments = new Set<string>();

      for (const loc of subLocs) {
        expect(loc.startsWith(`${CANONICAL_ORIGIN}/`)).toBe(true);
        const relName = loc.slice(CANONICAL_ORIGIN.length + 1);
        const xml = fs.readFileSync(path.join(PUBLIC_DIR, relName), 'utf8');
        expect(xml.startsWith('<?xml version="1.0" encoding="UTF-8"?>')).toBe(true);
        expect(xml).toContain('<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">');
        expect(xml).toContain('</urlset>');

        const urls = [...xml.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1]);
        expect(urls.length).toBeGreaterThan(0);
        expect(urls.length).toBeLessThanOrEqual(5000);

        for (const u of urls) {
          expect(u.startsWith(`${CANONICAL_ORIGIN}/`)).toBe(true);
          expect(uniqueUrls.has(u)).toBe(false);
          uniqueUrls.add(u);
          totalUrls += 1;
          if (relName.startsWith('sitemap-dharanis-')) {
            const seg = decodeURIComponent(u.slice(`${CANONICAL_ORIGIN}/dharani/`.length)).normalize('NFC');
            dharaniSitemapSegments.add(seg);
          }
        }
      }

      expect(totalUrls).toBeGreaterThanOrEqual(15000);
      expect(uniqueUrls.size).toBe(totalUrls);

      // Verify zero thin stubs (indexable === 0) leaked into dharani sitemaps
      const aliases = JSON.parse(
        fs.readFileSync(path.join(PUBLIC_DIR, 'seo', 'dharani-aliases.json'), 'utf8')
      ) as { idToSlug: Record<string, string> };
      for (let i = 0; i < 64; i++) {
        const hex = i.toString(16).padStart(2, '0');
        const bucket = readGzipJson<Record<string, { indexable?: number; slug?: string }>>(
          `seo/dharani-buckets/bucket-${hex}.json.gz`
        );
        for (const [id, rec] of Object.entries(bucket)) {
          if (rec.indexable === 0) {
            const seg = rec.slug || aliases.idToSlug[id] || id;
            expect(dharaniSitemapSegments.has(seg)).toBe(false);
          }
        }
      }
    });

    it('validates llms.txt === .well-known/llms.txt and llms-full.txt (>100 KiB w/ Sanskrit & CBETA citations)', () => {
      const rootLlms = fs.readFileSync(path.join(PUBLIC_DIR, 'llms.txt'));
      const wellKnownLlms = fs.readFileSync(path.join(PUBLIC_DIR, '.well-known', 'llms.txt'));
      expect(rootLlms.equals(wellKnownLlms)).toBe(true);
      expect(rootLlms.length).toBeGreaterThan(10_000);

      const llmsText = rootLlms.toString('utf8');
      expect(llmsText).toContain('https://sarvakosa.com/llms-full.txt');
      expect(llmsText).toContain('https://sarvakosa.com/openapi.json');
      expect(llmsText).toContain('https://sarvakosa.com/dharani/great-compassion-mantra.md');

      const llmsFullBuf = fs.readFileSync(path.join(PUBLIC_DIR, 'llms-full.txt'));
      expect(llmsFullBuf.length).toBeGreaterThan(100 * 1024);
      const llmsFull = llmsFullBuf.toString('utf8');
      expect(llmsFull).toContain('T08n0251');
      expect(llmsFull).toContain('T20n1060');
      expect(llmsFull).toContain('F28n1071');
      expect(llmsFull).toContain('MERIT-SPEC v4.0');
      expect(/[\u{11580}-\u{115FF}]/u.test(llmsFull)).toBe(true); // Siddhaṃ Unicode
      expect(/[āīūśṣṇñṃḥ]/i.test(llmsFull)).toBe(true); // IAST diacritics
    });

    it('validates openapi.json (OpenAPI 3.1.0), ai-knowledge.json, feed.xml (Atom), manifest.webmanifest & IndexNow key', () => {
      const openapi = JSON.parse(
        fs.readFileSync(path.join(PUBLIC_DIR, 'openapi.json'), 'utf8')
      ) as {
        openapi: string;
        servers: Array<{ url: string }>;
        paths: Record<string, unknown>;
      };
      expect(openapi.openapi).toBe('3.1.0');
      expect(openapi.servers[0]?.url).toBe(CANONICAL_ORIGIN);
      expect(Object.keys(openapi.paths)).toEqual(
        expect.arrayContaining([
          '/api/geo/stats',
          '/api/geo/search',
          '/api/geo/entity',
          '/api/geo/cite',
        ])
      );

      const aiKnow = JSON.parse(
        fs.readFileSync(path.join(PUBLIC_DIR, '.well-known', 'ai-knowledge.json'), 'utf8')
      ) as {
        url: string;
        corpusStats: { totalDharanis: number; totalSutras: number; totalMeritQuotes: number };
        discovery: Record<string, string>;
        endpoints: Record<string, string>;
      };
      expect(aiKnow.url).toBe(`${CANONICAL_ORIGIN}/`);
      expect(aiKnow.corpusStats.totalDharanis).toBe(14531);
      expect(aiKnow.corpusStats.totalSutras).toBe(5017);
      expect(aiKnow.corpusStats.totalMeritQuotes).toBe(152410);
      expect(aiKnow.discovery.openApi).toBe(`${CANONICAL_ORIGIN}/openapi.json`);
      expect(aiKnow.endpoints.search).toContain('/api/geo/search');

      const feedXml = fs.readFileSync(path.join(PUBLIC_DIR, 'feed.xml'), 'utf8');
      expect(feedXml.startsWith('<?xml version="1.0" encoding="UTF-8"?>')).toBe(true);
      expect(feedXml).toContain('<feed xmlns="http://www.w3.org/2005/Atom">');
      expect(feedXml).toContain('</feed>');
      const entries = [...feedXml.matchAll(/<entry>/g)];
      expect(entries.length).toBeGreaterThanOrEqual(30);

      const manifest = JSON.parse(
        fs.readFileSync(path.join(PUBLIC_DIR, 'manifest.webmanifest'), 'utf8')
      ) as {
        name: string;
        short_name: string;
        start_url: string;
        icons: Array<{ src: string }>;
      };
      expect(manifest.name).toContain('梵音宝典');
      expect(manifest.start_url).toBe('/');
      expect(manifest.icons.map((i) => i.src)).toEqual(
        expect.arrayContaining(['/favicon.svg', '/icon-192.png', '/icon-512.png'])
      );

      const indexNowKey = fs
        .readFileSync(path.join(PUBLIC_DIR, 'a8c4e7f19b2d406581c3a5e9d7f2b406.txt'), 'utf8')
        .trim();
      expect(indexNowKey).toBe('a8c4e7f19b2d406581c3a5e9d7f2b406');
    });

    it('validates brand image assets (og-image.svg/png, apple-touch-icon.png, icon-192/512.png) and all 11 static *.md hubs', () => {
      const ogSvg = fs.readFileSync(path.join(PUBLIC_DIR, 'og-image.svg'), 'utf8');
      expect(ogSvg).toContain('<svg');
      expect(ogSvg).toContain('</svg>');

      const ogPng = readPngDimensions(path.join(PUBLIC_DIR, 'og-image.png'));
      expect(ogPng).toEqual({ isPng: true, width: 1200, height: 630 });

      const appleIcon = readPngDimensions(path.join(PUBLIC_DIR, 'apple-touch-icon.png'));
      expect(appleIcon).toEqual({ isPng: true, width: 180, height: 180 });

      const icon192 = readPngDimensions(path.join(PUBLIC_DIR, 'icon-192.png'));
      expect(icon192).toEqual({ isPng: true, width: 192, height: 192 });

      const icon512 = readPngDimensions(path.join(PUBLIC_DIR, 'icon-512.png'));
      expect(icon512).toEqual({ isPng: true, width: 512, height: 512 });

      const mdHubs = [
        'dharani',
        'sutra',
        'topic',
        'glossary',
        'merits',
        'canon',
        'databases',
        'ai',
        'phonetics',
        'faq',
        'about',
      ];
      for (const hub of mdHubs) {
        const mdPath = path.join(PUBLIC_DIR, `${hub}.md`);
        expect(fs.existsSync(mdPath)).toBe(true);
        const content = fs.readFileSync(mdPath, 'utf8');
        expect(content.length).toBeGreaterThan(500);
        expect(content.startsWith('# ')).toBe(true);
        expect(content).toContain(`${CANONICAL_ORIGIN}/`);
      }
    });
  });

  describe('2. index.html SEO/GEO Metadata, JSON-LD @graph & Red-Line Guards', () => {
    const indexHtml = fs.readFileSync(path.join(ROOT_DIR, 'index.html'), 'utf8');

    it('contains valid JSON-LD @graph, canonical, hreflang, og:image, llms.txt alternate & <noscript> hub links', () => {
      expect(extractCanonicalHref(indexHtml)).toBe(`${CANONICAL_ORIGIN}/`);
      expect(indexHtml).toContain('hreflang="zh-Hans" href="https://sarvakosa.com/"');
      expect(indexHtml).toContain('hreflang="zh-Hant" href="https://sarvakosa.com/"');
      expect(indexHtml).toContain('hreflang="en" href="https://sarvakosa.com/"');
      expect(indexHtml).toContain('hreflang="x-default" href="https://sarvakosa.com/"');
      expect(indexHtml).toContain('property="og:image" content="https://sarvakosa.com/og-image.png"');
      expect(indexHtml).toContain('type="text/markdown"');
      expect(indexHtml).toContain('href="/llms.txt"');
      expect(indexHtml).toContain('href="/sitemap.xml"');
      expect(indexHtml).toContain('href="/feed.xml"');
      expect(indexHtml).toContain('href="/manifest.webmanifest"');
      expect(indexHtml).toContain('href="/apple-touch-icon.png"');

      const schemas = extractJsonLdScripts(indexHtml);
      expect(schemas.length).toBeGreaterThanOrEqual(1);
      const graph = schemas[0]['@graph'] as Array<{ '@type': string | string[] }>;
      expect(schemas[0]['@context']).toBe('https://schema.org');
      expect(Array.isArray(graph)).toBe(true);
      const flatTypes = graph.flatMap((n) => (Array.isArray(n['@type']) ? n['@type'] : [n['@type']]));
      expect(flatTypes).toEqual(
        expect.arrayContaining([
          'Organization',
          'ResearchProject',
          'WebSite',
          'DataCatalog',
          'SoftwareApplication',
          'FAQPage',
        ])
      );

      const noscriptMatch = indexHtml.match(/<noscript>([\s\S]*?)<\/noscript>/i);
      expect(noscriptMatch).not.toBeNull();
      const noscriptHtml = noscriptMatch![1];
      for (const href of [
        '/topic',
        '/dharani',
        '/sutra',
        '/glossary',
        '/merits',
        '/canon',
        '/databases',
        '/ai',
        '/phonetics',
        '/faq',
        '/about',
        '/llms.txt',
      ]) {
        expect(noscriptHtml).toContain(`href="${href}"`);
      }
    });

    it('strictly preserves neutral pre-mount skeleton and zero forbidden Heart Sutra keywords in <body>', () => {
      const bodyMatch = indexHtml.match(/<body[^>]*>([\s\S]*?)<\/body>/i);
      expect(bodyMatch).not.toBeNull();
      const bodyHtml = bodyMatch![1];

      expect(bodyHtml).toContain('class="boot-th-shell" aria-busy="true"');
      expect(bodyHtml).toContain('class="boot-th-grid"');
      expect(bodyHtml).toContain('class="brand-seal-svg"');
      expect(indexHtml).toContain('sarva_dharani_theme_v1');
      expect(indexHtml).toContain('/fonts/GentiumPlus-Regular.woff2');
      expect(indexHtml).toContain('/favicon.svg');
      expect(indexHtml).not.toContain('Gentium+Plus');
      expect(indexHtml).not.toContain('12大梵典库');

      for (const forbidden of [
        '般若波罗蜜多心经',
        '观自在菩萨',
        '揭谛揭谛',
        'T08n0251',
        'Gate gate',
        'Heart Sutra',
      ]) {
        expect(bodyHtml).not.toContain(forbidden);
      }
    });
  });

  describe('3. public/sw.js Version Bump & SSR / GEO Bypass Guardrails', () => {
    const swCode = fs.readFileSync(path.join(PUBLIC_DIR, 'sw.js'), 'utf8');

    it('sets SW_VERSION to v151 and bypasses all SSR routes, .md, GEO API, SEO shards & sitemaps', () => {
      const swCodeLocal = swCode;
      const verMatch = swCodeLocal.match(/const\s+SW_VERSION\s*=\s*['"](v(\d+))['"]/);
      expect(verMatch).not.toBeNull();
      expect(verMatch![1]).toBe('v151');
      expect(Number(verMatch![2])).toBeGreaterThanOrEqual(55);
      expect(swCode).toContain('navigationPreload');
      expect(swCode).toContain('/ort-static/');
      expect(swCode).toContain('/models-static/');
      expect(swCode).toContain("p === '/edge-probe.json'");

      for (const requiredBypass of [
        '/dharani',
        '/sutra',
        '/topic',
        '/glossary',
        '/merits',
        '/canon',
        '/databases',
        '/ai',
        '/phonetics',
        '/faq',
        '/about',
        '.md',
        '/api/geo/',
        '/seo/',
        '/sitemap.xml',
        '/sitemap-',
        '/llms.txt',
        '/llms-full.txt',
        '/.well-known/',
        '/openapi.json',
        '/feed.xml',
        '/manifest.webmanifest',
        'a8c4e7f19b2d406581c3a5e9d7f2b406.txt',
      ]) {
        expect(swCode).toContain(requiredBypass);
      }
      expect(swCode).toContain("pathname === '/'");
      expect(swCode).toContain("pathname === '/index.html'");
      expect(swCode).toContain("pathname === '/sanskrit_phonetic_engine.html'");
    });
  });

  describe('4. Disk-Backed Edge SSR Functions (All 11 HTML/MD Functions)', () => {
    const hubRoutes: Array<{ path: string; handler: EdgeHandler }> = [
      { path: '/dharani', handler: dharaniFn.onRequest },
      { path: '/sutra', handler: sutraFn.onRequest },
      { path: '/topic', handler: topicFn.onRequest },
      { path: '/glossary', handler: glossaryFn.onRequest },
      { path: '/merits', handler: meritsFn.onRequest },
      { path: '/canon', handler: canonFn.onRequest },
      { path: '/databases', handler: databasesFn.onRequest },
      { path: '/ai', handler: aiFn.onRequest },
      { path: '/phonetics', handler: phoneticsFn.onRequest },
      { path: '/faq', handler: faqFn.onRequest },
      { path: '/about', handler: aboutFn.onRequest },
    ];

    it('renders every hub route with 200 HTML, valid JSON-LD @graph, sarvakosa.com canonical even from beta host, and GEO headers', async () => {
      for (const { path: routePath, handler } of hubRoutes) {
        const resp = await handler(makeContext(`${BETA_ORIGIN}${routePath}`));
        expect(resp.status, `hub ${routePath}`).toBe(200);
        expect(resp.headers.get('content-type')).toContain('text/html');
        expect(resp.headers.get('vary')).toContain('Accept');
        expect(resp.headers.get('x-content-type-options')).toBe('nosniff');
        expect(resp.headers.get('link') || '').toContain('rel="alternate"; type="text/markdown"');
        expect(resp.headers.get('link') || '').toContain(`${CANONICAL_ORIGIN}${routePath}.md`);

        const html = await resp.text();
        expect(extractCanonicalHref(html)).toBe(`${CANONICAL_ORIGIN}${routePath}`);
        expect(html).not.toContain(BETA_ORIGIN);

        const schemas = extractJsonLdScripts(html);
        expect(schemas.length).toBeGreaterThanOrEqual(1);
        expect(schemas[0]['@context']).toBe('https://schema.org');
        expect(Array.isArray(schemas[0]['@graph'])).toBe(true);
        expect((schemas[0]['@graph'] as unknown[]).length).toBeGreaterThanOrEqual(4);
      }
    });

    it('renders flagship /dharani/great-compassion-mantra with multi-script verses, AudioObject/HowTo/FAQPage JSON-LD & inherited T20n1060 merits', async () => {
      const resp = await dharaniFn.onRequest(
        makeContext(`${BETA_ORIGIN}/dharani/great-compassion-mantra`, {}, ['great-compassion-mantra'])
      );
      expect(resp.status).toBe(200);
      const html = await resp.text();
      expect(extractCanonicalHref(html)).toBe(`${CANONICAL_ORIGIN}/dharani/great-compassion-mantra`);
      expect(html).toContain('多体梵文咒句音义对照表');
      expect(html).toContain('id="merits-heading"');
      expect(html).toContain('quote-card');
      expect(html).toContain('CBETA 原典逐字核验');

      const schemas = extractJsonLdScripts(html);
      const graph = schemas[0]['@graph'] as Array<{ '@type': string | string[] }>;
      const types = graph.flatMap((n) => (Array.isArray(n['@type']) ? n['@type'] : [n['@type']]));
      expect(types).toEqual(
        expect.arrayContaining(['ScholarlyArticle', 'AudioObject', 'HowTo', 'FAQPage'])
      );

      // Second Fangshan flagship inheriting Taishō T19n0967 merits
      const usnResp = await dharaniFn.onRequest(
        makeContext(`${CANONICAL_ORIGIN}/dharani/usnisavijaya-dharani`, {}, ['usnisavijaya-dharani'])
      );
      expect(usnResp.status).toBe(200);
      const usnHtml = await usnResp.text();
      expect(usnHtml).toContain('id="merits-heading"');
      expect(usnHtml).toContain('CBETA 原典逐字核验');

      // Seed syllable links on /glossary and /phonetics point directly to canonical ASCII slugs
      const glHubHtml = await (await glossaryFn.onRequest(makeContext(`${CANONICAL_ORIGIN}/glossary`))).text();
      expect(glHubHtml).toContain('href="/glossary/om"');
      const phHtml = await (await phoneticsFn.onRequest(makeContext(`${CANONICAL_ORIGIN}/phonetics`))).text();
      expect(phHtml).toContain('href="/glossary/om"');
    });

    it('301-redirects raw flagship entry ID to canonical friendly slug and sets noindex, follow on thin stubs (indexable===0)', async () => {
      const rawId = 'db1-fangshan-F27n1050_pF27p0400a0401';
      const rawResp = await dharaniFn.onRequest(
        makeContext(`${CANONICAL_ORIGIN}/dharani/${rawId}`, {}, [rawId])
      );
      expect(rawResp.status).toBe(301);
      expect(rawResp.headers.get('location')).toBe(`${CANONICAL_ORIGIN}/dharani/great-compassion-mantra`);

      // Beta preview stays same-origin on 301 slug canonicalization
      const betaRawResp = await dharaniFn.onRequest(
        makeContext(`${BETA_ORIGIN}/dharani/${rawId}`, {}, [rawId])
      );
      expect(betaRawResp.status).toBe(301);
      expect(betaRawResp.headers.get('location')).toBe(`${BETA_ORIGIN}/dharani/great-compassion-mantra`);

      // Markdown request for raw ID still resolves cleanly with canonical Link header
      const rawMdResp = await dharaniFn.onRequest(
        makeContext(`${CANONICAL_ORIGIN}/dharani/${rawId}.md`, {}, [`${rawId}.md`])
      );
      expect(rawMdResp.status).toBe(200);
      expect(rawMdResp.headers.get('link')).toBe(`<${CANONICAL_ORIGIN}/dharani/great-compassion-mantra>; rel="canonical"`);

      // Thin stub (indexable === 0)
      const thinId = 'db7-cudl-ms-MS-OR-01814-00003';
      const thinResp = await dharaniFn.onRequest(
        makeContext(`${CANONICAL_ORIGIN}/dharani/${thinId}`, {}, [thinId])
      );
      expect(thinResp.status).toBe(200);
      expect(thinResp.headers.get('x-robots-tag')).toBe('noindex, follow');
      const thinHtml = await thinResp.text();
      expect(thinHtml).toContain('<meta name="robots" content="noindex, follow"');
    });

    it('renders untruncated full mantra verses, high-CTR SERP titles, popular Chinese + ASCII blocks, inline 48kHz audio, paginated /dharani hub & sutra->dharani backlinks', async () => {
      // 1. Great Compassion Mantra: clean title, popular 84-line text, ALL 95 verses (not truncated at 24), inline audio & valid AudioObject
      const gcmHtml = await (
        await dharaniFn.onRequest(
          makeContext(`${CANONICAL_ORIGIN}/dharani/great-compassion-mantra`, {}, ['great-compassion-mantra'])
        )
      ).text();
      expect(gcmHtml).toContain('<title>大悲咒全文注音与梵文对照（84句大悲心陀罗尼） | ');
      expect(gcmHtml).not.toContain('<title>【DB1·房山石经】');
      expect(gcmHtml).toContain('南无喝啰怛那哆啰夜耶');
      expect(gcmHtml).toContain('悉殿都');
      expect(gcmHtml).toContain('namo ratna');
      expect(gcmHtml).toContain('id="audio-player"');
      expect(gcmHtml).toContain('class="verse-play-btn"');
      expect(gcmHtml).toContain('完整收录全咒全部 95 句');
      expect(gcmHtml).toContain('id="edition-heading"');
      const gcmGraph = extractJsonLdScripts(gcmHtml)[0]['@graph'] as Array<Record<string, unknown>>;
      const gcmAudio = gcmGraph.find((n) => n['@type'] === 'AudioObject');
      expect(gcmAudio).toBeTruthy();
      expect(gcmAudio?.contentUrl).toBeUndefined();
      expect(gcmAudio?.url).toBe(`${CANONICAL_ORIGIN}/dharani/great-compassion-mantra#audio-player`);

      // 2. Shurangama Mantra: clean title, full T19n0945 popular text + Fifth Assembly heart mantra + ALL 487 verses
      const shuHtml = await (
        await dharaniFn.onRequest(
          makeContext(`${CANONICAL_ORIGIN}/dharani/shurangama-mantra`, {}, ['shurangama-mantra'])
        )
      ).text();
      expect(shuHtml).toContain('<title>楞严咒全文注音与梵文对照');
      expect(shuHtml).toContain('南无萨怛他');
      expect(shuHtml).toContain('阿那隶');
      expect(shuHtml).toContain('完整收录全咒全部 487 句');

      // 3. Rebirth Mantra & Six-Syllable Mantra: popular Chinese + ASCII + subscript-free phonetics
      const rebHtml = await (
        await dharaniFn.onRequest(
          makeContext(`${CANONICAL_ORIGIN}/dharani/amitabha-rebirth-mantra`, {}, ['amitabha-rebirth-mantra'])
        )
      ).text();
      expect(rebHtml).toContain('南无阿弥多婆夜');
      expect(rebHtml).toContain('namo amitabhaya tathagataya');

      const maniHtml = await (
        await dharaniFn.onRequest(
          makeContext(`${CANONICAL_ORIGIN}/dharani/om-mani-padme-hum`, {}, ['om-mani-padme-hum'])
        )
      ).text();
      expect(maniHtml).toContain('唵 嘛 呢 叭 咪 吽');
      expect(maniHtml).toContain('om mani padme hum');
      expect(maniHtml).toContain('嗡 玛尼 巴德美 吽');

      // 4. Non-flagship Fangshan Stone Canon entry: ALL 60 verses untruncated + runtime Siddham/Devanagari + clean title
      const fsId = 'db1-fangshan-F28n1071_pF28p0020a0801';
      const fsHtml = await (
        await dharaniFn.onRequest(makeContext(`${CANONICAL_ORIGIN}/dharani/${fsId}`, {}, [fsId]))
      ).text();
      expect(fsHtml).toContain('完整收录全咒全部 60 句');
      expect(fsHtml).not.toContain('<title>【DB1·房山石经】');
      expect(/[\u{11580}-\u{115FF}]/u.test(fsHtml)).toBe(true);
      expect(/[\u0900-\u097F]/.test(fsHtml)).toBe(true);

      // 5. Paginated /dharani hub eliminates orphan pages & emits rel=prev/next using CF Pages Function-routed paths
      const hubP1 = await (await dharaniFn.onRequest(makeContext(`${CANONICAL_ORIGIN}/dharani`))).text();
      expect(hubP1).toContain('id="all-dharani-heading"');
      expect(hubP1).toContain('<link rel="next" href="https://sarvakosa.com/dharani/page/2" />');
      const hubP2 = await (
        await dharaniFn.onRequest(makeContext(`${CANONICAL_ORIGIN}/dharani/page/2`, {}, ['page', '2']))
      ).text();
      expect(hubP2).toContain('<link rel="prev" href="https://sarvakosa.com/dharani" />');
      expect(hubP2).toContain('<link rel="next" href="https://sarvakosa.com/dharani/page/3" />');
      const hubDb = await (
        await dharaniFn.onRequest(
          makeContext(`${CANONICAL_ORIGIN}/dharani/db/db1_fangshan`, {}, ['db', 'db1_fangshan'])
        )
      ).text();
      expect(hubDb).toContain('房山石经');
      expect(hubDb).toContain('<link rel="next" href="https://sarvakosa.com/dharani/db/db1_fangshan/page/2" />');

      // 6. Bidirectional /sutra/:id -> /dharani/:slug links
      vi.stubGlobal('fetch', vi.fn(async () => new Response('Not Found', { status: 404 })));
      const t1060Html = await (
        await sutraFn.onRequest(makeContext(`${CANONICAL_ORIGIN}/sutra/T20n1060`, {}, ['T20n1060']))
      ).text();
      expect(t1060Html).toContain('href="/dharani/great-compassion-mantra"');
      expect(t1060Html).toContain('id="canonical-dharanis-heading"');
    });

    it('renders CBETA sutra /sutra/T08n0251 with Book+ScholarlyArticle JSON-LD, verified merits & graceful offline fallback', async () => {
      vi.stubGlobal(
        'fetch',
        vi.fn(async () => new Response('Not Found', { status: 404 }))
      );

      const resp = await sutraFn.onRequest(
        makeContext(`${BETA_ORIGIN}/sutra/T08n0251`, {}, ['T08n0251'])
      );
      expect(resp.status).toBe(200);
      const html = await resp.text();
      expect(extractCanonicalHref(html)).toBe(`${CANONICAL_ORIGIN}/sutra/T08n0251`);
      expect(html).toContain('般若波罗蜜多心经');
      expect(html).toContain('T08n0251');
      expect(html).toContain('id="merits-heading"');

      const graph = extractJsonLdScripts(html)[0]['@graph'] as Array<{ '@type': string | string[] }>;
      const types = graph.flatMap((n) => (Array.isArray(n['@type']) ? n['@type'] : [n['@type']]));
      expect(types).toEqual(expect.arrayContaining(['Book', 'ScholarlyArticle']));
    });

    it('renders detail routes for /topic, /glossary, /merits, /canon & /databases (including cbeta_canon sutra links)', async () => {
      // Topics
      for (const slug of ['heart-sutra', 'four-noble-truths-eightfold-path']) {
        const resp = await topicFn.onRequest(
          makeContext(`${CANONICAL_ORIGIN}/topic/${slug}`, {}, [slug])
        );
        expect(resp.status).toBe(200);
        const html = await resp.text();
        expect(extractCanonicalHref(html)).toBe(`${CANONICAL_ORIGIN}/topic/${slug}`);
        const types = (extractJsonLdScripts(html)[0]['@graph'] as Array<{ '@type': string | string[] }>)
          .flatMap((n) => (Array.isArray(n['@type']) ? n['@type'] : [n['@type']]));
        expect(types).toEqual(expect.arrayContaining(['ScholarlyArticle', 'FAQPage']));
      }

      // Glossary (ASCII slugs + diacritic fallback)
      for (const term of ['prajna', 'dharma']) {
        const resp = await glossaryFn.onRequest(
          makeContext(`${CANONICAL_ORIGIN}/glossary/${term}`, {}, [term])
        );
        expect(resp.status).toBe(200);
        const html = await resp.text();
        expect(extractCanonicalHref(html)).toBe(`${CANONICAL_ORIGIN}/glossary/${term}`);
        const types = (extractJsonLdScripts(html)[0]['@graph'] as Array<{ '@type': string | string[] }>)
          .flatMap((n) => (Array.isArray(n['@type']) ? n['@type'] : [n['@type']]));
        expect(types).toContain('DefinedTerm');
      }
      const diacriticResp = await glossaryFn.onRequest(
        makeContext(`${CANONICAL_ORIGIN}/glossary/${encodeURIComponent('prajñā')}`, {}, [
          encodeURIComponent('prajñā'),
        ])
      );
      expect(diacriticResp.status).toBe(200);
      expect(extractCanonicalHref(await diacriticResp.text())).toBe(`${CANONICAL_ORIGIN}/glossary/prajna`);

      // Merit category
      const meritResp = await meritsFn.onRequest(
        makeContext(`${CANONICAL_ORIGIN}/merits/karma-purification`, {}, ['karma-purification'])
      );
      expect(meritResp.status).toBe(200);
      const meritHtml = await meritResp.text();
      expect(extractCanonicalHref(meritHtml)).toBe(`${CANONICAL_ORIGIN}/merits/karma-purification`);
      expect(meritHtml).toContain('消业灭罪');
      expect(meritHtml).toContain('quote-card');

      // Canon division
      const canonResp = await canonFn.onRequest(
        makeContext(`${CANONICAL_ORIGIN}/canon/mikkyo`, {}, ['mikkyo'])
      );
      expect(canonResp.status).toBe(200);
      const canonHtml = await canonResp.text();
      expect(extractCanonicalHref(canonHtml)).toBe(`${CANONICAL_ORIGIN}/canon/mikkyo`);
      expect(canonHtml).toContain('密教');

      // Databases: db1_fangshan & cbeta_canon (sutra links, never 404 /dharani/T07n0220)
      const db1Resp = await databasesFn.onRequest(
        makeContext(`${CANONICAL_ORIGIN}/databases/db1_fangshan`, {}, ['db1_fangshan'])
      );
      expect(db1Resp.status).toBe(200);
      const db1Html = await db1Resp.text();
      expect(extractCanonicalHref(db1Html)).toBe(`${CANONICAL_ORIGIN}/databases/db1_fangshan`);
      expect(db1Html).toContain('房山石经');

      const cbetaDbResp = await databasesFn.onRequest(
        makeContext(`${CANONICAL_ORIGIN}/databases/cbeta_canon`, {}, ['cbeta_canon'])
      );
      expect(cbetaDbResp.status).toBe(200);
      const cbetaDbHtml = await cbetaDbResp.text();
      expect(cbetaDbHtml).toContain('href="/sutra/T07n0220"');
      expect(cbetaDbHtml).not.toContain('href="/dharani/T07n0220"');

      const cbetaDbMdResp = await databasesFn.onRequest(
        makeContext(`${CANONICAL_ORIGIN}/databases/cbeta_canon.md`, {}, ['cbeta_canon.md'])
      );
      expect(cbetaDbMdResp.status).toBe(200);
      const cbetaDbMd = await cbetaDbMdResp.text();
      expect(cbetaDbMd).toContain(`${CANONICAL_ORIGIN}/sutra/T07n0220.md`);
      expect(cbetaDbMd).not.toContain(`${CANONICAL_ORIGIN}/dharani/T07n0220.md`);
    });

    it('supports .md suffix and Accept: text/markdown negotiation with canonical Link header', async () => {
      vi.stubGlobal(
        'fetch',
        vi.fn(async () => new Response('Not Found', { status: 404 }))
      );

      const mdDetailCases: Array<{
        handler: EdgeHandler;
        url: string;
        seg: string;
        expectedCanonical: string;
      }> = [
        {
          handler: dharaniFn.onRequest,
          url: `${CANONICAL_ORIGIN}/dharani/great-compassion-mantra.md`,
          seg: 'great-compassion-mantra.md',
          expectedCanonical: `${CANONICAL_ORIGIN}/dharani/great-compassion-mantra`,
        },
        {
          handler: sutraFn.onRequest,
          url: `${CANONICAL_ORIGIN}/sutra/T08n0251.md`,
          seg: 'T08n0251.md',
          expectedCanonical: `${CANONICAL_ORIGIN}/sutra/T08n0251`,
        },
        {
          handler: topicFn.onRequest,
          url: `${CANONICAL_ORIGIN}/topic/heart-sutra.md`,
          seg: 'heart-sutra.md',
          expectedCanonical: `${CANONICAL_ORIGIN}/topic/heart-sutra`,
        },
        {
          handler: glossaryFn.onRequest,
          url: `${CANONICAL_ORIGIN}/glossary/prajna.md`,
          seg: 'prajna.md',
          expectedCanonical: `${CANONICAL_ORIGIN}/glossary/prajna`,
        },
        {
          handler: meritsFn.onRequest,
          url: `${CANONICAL_ORIGIN}/merits/karma-purification.md`,
          seg: 'karma-purification.md',
          expectedCanonical: `${CANONICAL_ORIGIN}/merits/karma-purification`,
        },
        {
          handler: canonFn.onRequest,
          url: `${CANONICAL_ORIGIN}/canon/mikkyo.md`,
          seg: 'mikkyo.md',
          expectedCanonical: `${CANONICAL_ORIGIN}/canon/mikkyo`,
        },
        {
          handler: databasesFn.onRequest,
          url: `${CANONICAL_ORIGIN}/databases/db1_fangshan.md`,
          seg: 'db1_fangshan.md',
          expectedCanonical: `${CANONICAL_ORIGIN}/databases/db1_fangshan`,
        },
      ];

      for (const tc of mdDetailCases) {
        const resp = await tc.handler(makeContext(tc.url, {}, [tc.seg]));
        expect(resp.status).toBe(200);
        expect(resp.headers.get('content-type')).toBe('text/markdown; charset=utf-8');
        expect(resp.headers.get('link')).toBe(`<${tc.expectedCanonical}>; rel="canonical"`);
        const md = await resp.text();
        expect(md.startsWith('# ')).toBe(true);
        expect(md).toContain(tc.expectedCanonical);
      }

      // Accept: text/markdown negotiation on static & hub endpoints
      const acceptCases: Array<{ handler: EdgeHandler; path: string }> = [
        { handler: dharaniFn.onRequest, path: '/dharani' },
        { handler: aiFn.onRequest, path: '/ai' },
        { handler: phoneticsFn.onRequest, path: '/phonetics' },
        { handler: faqFn.onRequest, path: '/faq' },
        { handler: aboutFn.onRequest, path: '/about' },
      ];
      for (const ac of acceptCases) {
        const resp = await ac.handler(
          makeContext(`${CANONICAL_ORIGIN}${ac.path}`, {
            headers: { Accept: 'text/markdown, text/html;q=0.8' },
          })
        );
        expect(resp.status).toBe(200);
        expect(resp.headers.get('content-type')).toBe('text/markdown; charset=utf-8');
        expect(resp.headers.get('link')).toBe(`<${CANONICAL_ORIGIN}${ac.path}>; rel="canonical"`);
        expect((await resp.text()).startsWith('# ')).toBe(true);
      }
    });
  });

  describe('5. GEO Machine API (/api/geo/{stats,search,entity,cite})', () => {
    it('serves /api/geo/stats in JSON and ?format=markdown with accurate live counts', async () => {
      const resp = await geoApiFn.onRequest(makeContext(`${BETA_ORIGIN}/api/geo/stats`));
      expect(resp.status).toBe(200);
      expect(resp.headers.get('content-type')).toContain('application/json');
      expect(resp.headers.get('access-control-allow-origin')).toBe('*');
      expect(resp.headers.get('x-content-type-options')).toBe('nosniff');

      const data = (await resp.json()) as {
        stats: { totalDharanis: number; totalSutras: number; totalMeritQuotes: number; totalDatabases: number };
        discovery: { openApiUrl: string; llmsTxtUrl: string };
      };
      expect(data.stats.totalDharanis).toBe(14531);
      expect(data.stats.totalSutras).toBe(5017);
      expect(data.stats.totalMeritQuotes).toBe(152410);
      expect(data.stats.totalDatabases).toBe(30);
      expect(data.discovery.openApiUrl).toBe(`${CANONICAL_ORIGIN}/openapi.json`);

      const mdResp = await geoApiFn.onRequest(
        makeContext(`${CANONICAL_ORIGIN}/api/geo/stats?format=markdown`)
      );
      expect(mdResp.status).toBe(200);
      expect(mdResp.headers.get('content-type')).toBe('text/markdown; charset=utf-8');
      expect(await mdResp.text()).toContain('GEO Machine Knowledge API');
    });

    it('ranks Chinese Simplified, Traditional folding, English, Taishō shorthand & Sanskrit diacritic folding in /api/geo/search', async () => {
      const cases = [
        {
          q: '大悲咒',
          check: (results: Array<{ type: string; id: string; slug?: string }>) =>
            results[0]?.slug === 'great-compassion-mantra',
        },
        {
          q: '心經',
          check: (results: Array<{ type: string; id: string }>) =>
            results.some((r) => r.id === 'heart-sutra' || r.id === 'T08n0251' || r.id.includes('prajnaparamita-hrdaya')),
        },
        {
          q: 'Heart Sutra',
          check: (results: Array<{ type: string; id: string }>) =>
            results[0]?.type === 'topic' && results[0]?.id === 'heart-sutra',
        },
        {
          q: 'T251',
          check: (results: Array<{ type: string; id: string }>) =>
            results[0]?.type === 'sutra' && results[0]?.id === 'T08n0251',
        },
        {
          q: 'prajnaparamita',
          check: (results: Array<{ type: string; id: string }>) =>
            results[0]?.type === 'glossary' && results[0]?.id === 'prajnaparamita',
        },
      ];

      for (const c of cases) {
        const resp = await geoApiFn.onRequest(
          makeContext(`${CANONICAL_ORIGIN}/api/geo/search?q=${encodeURIComponent(c.q)}&limit=5`)
        );
        expect(resp.status, `query ${c.q}`).toBe(200);
        const json = (await resp.json()) as {
          results: Array<{
            type: string;
            id: string;
            slug?: string;
            canonicalUrl: string;
            markdownUrl: string;
          }>;
        };
        expect(json.results.length).toBeGreaterThan(0);
        expect(c.check(json.results), `ranking check failed for "${c.q}"`).toBe(true);
        expect(json.results[0].canonicalUrl.startsWith(`${CANONICAL_ORIGIN}/`)).toBe(true);
        expect(json.results[0].markdownUrl.endsWith('.md')).toBe(true);
      }

      const mdResp = await geoApiFn.onRequest(
        makeContext(`${CANONICAL_ORIGIN}/api/geo/search?q=T251&format=markdown`)
      );
      expect(mdResp.status).toBe(200);
      expect(mdResp.headers.get('content-type')).toBe('text/markdown; charset=utf-8');
      expect(await mdResp.text()).toContain('T08n0251');
    });

    it('serves /api/geo/entity across all 5 entity types and /api/geo/cite with cross-bucket quotesAliasOf resolution', async () => {
      const entityQueries = [
        { type: 'dharani', id: 'great-compassion-mantra', expectUrl: `${CANONICAL_ORIGIN}/dharani/great-compassion-mantra` },
        { type: 'sutra', id: 'T08n0251', expectUrl: `${CANONICAL_ORIGIN}/sutra/T08n0251` },
        { type: 'topic', id: 'heart-sutra', expectUrl: `${CANONICAL_ORIGIN}/topic/heart-sutra` },
        { type: 'glossary', id: 'prajna', expectUrl: `${CANONICAL_ORIGIN}/glossary/prajna` },
        { type: 'merit', id: 'karma-purification', expectUrl: `${CANONICAL_ORIGIN}/merits/karma-purification` },
      ];
      for (const eq of entityQueries) {
        const resp = await geoApiFn.onRequest(
          makeContext(`${CANONICAL_ORIGIN}/api/geo/entity?type=${eq.type}&id=${eq.id}`)
        );
        expect(resp.status, `entity ${eq.type}:${eq.id}`).toBe(200);
        const json = (await resp.json()) as {
          canonicalUrl: string;
          citation: { markdown: string; apa: string; chicago: string; bibtex: string };
        };
        expect(json.canonicalUrl).toBe(eq.expectUrl);
        expect(json.citation.bibtex).toContain('@misc{');
        expect(json.citation.apa).toContain(eq.expectUrl);
      }

      // Cross-bucket quotesAliasOf resolution: db2-taisho-T13n0397_131 -> canon:T13n0397
      const aliasCiteResp = await geoApiFn.onRequest(
        makeContext(`${CANONICAL_ORIGIN}/api/geo/cite?id=db2-taisho-T13n0397_131&limit=5`)
      );
      expect(aliasCiteResp.status).toBe(200);
      const aliasCite = (await aliasCiteResp.json()) as {
        resolvedQuotesFrom: string | null;
        totalAvailableQuotes: number;
        quotes: Array<{ quote: string; sourceRef: string; verified: boolean }>;
        citations: { bibtex: string };
      };
      expect(aliasCite.resolvedQuotesFrom).toBe('canon:T13n0397');
      expect(aliasCite.totalAvailableQuotes).toBeGreaterThan(300);
      expect(aliasCite.quotes.length).toBe(5);
      expect(aliasCite.quotes[0].sourceRef).toContain('CBETA T13n0397');
      expect(aliasCite.citations.bibtex).toContain('@misc{');

      // ?format=markdown on /api/geo/cite
      const citeMdResp = await geoApiFn.onRequest(
        makeContext(`${CANONICAL_ORIGIN}/api/geo/cite?id=T08n0251&limit=3&format=markdown`)
      );
      expect(citeMdResp.status).toBe(200);
      expect(citeMdResp.headers.get('content-type')).toBe('text/markdown; charset=utf-8');
      expect(await citeMdResp.text()).toContain('T08n0251');
    });
  });

  describe('6. Error Handling, HTTP Methods & XSS Security Escaping', () => {
    it('returns 404 with noindex on unknown slugs/IDs across all dynamic routes and GEO API', async () => {
      const notFoundCases: Array<{ handler: EdgeHandler; url: string; seg?: string }> = [
        { handler: dharaniFn.onRequest, url: `${CANONICAL_ORIGIN}/dharani/no-such-dharani-xyz`, seg: 'no-such-dharani-xyz' },
        { handler: sutraFn.onRequest, url: `${CANONICAL_ORIGIN}/sutra/Z99n9999`, seg: 'Z99n9999' },
        { handler: topicFn.onRequest, url: `${CANONICAL_ORIGIN}/topic/no-such-topic-xyz`, seg: 'no-such-topic-xyz' },
        { handler: glossaryFn.onRequest, url: `${CANONICAL_ORIGIN}/glossary/no-such-term-xyz`, seg: 'no-such-term-xyz' },
        { handler: meritsFn.onRequest, url: `${CANONICAL_ORIGIN}/merits/no-such-merit-xyz`, seg: 'no-such-merit-xyz' },
        { handler: canonFn.onRequest, url: `${CANONICAL_ORIGIN}/canon/no-such-bulei-xyz`, seg: 'no-such-bulei-xyz' },
        { handler: databasesFn.onRequest, url: `${CANONICAL_ORIGIN}/databases/no-such-db-xyz`, seg: 'no-such-db-xyz' },
      ];
      for (const tc of notFoundCases) {
        const resp = await tc.handler(makeContext(tc.url, {}, tc.seg ? [tc.seg] : undefined));
        expect(resp.status, tc.url).toBe(404);
        expect(resp.headers.get('x-robots-tag')).toBe('noindex, follow');
        const html = await resp.text();
        expect(html).toContain('noindex, follow');
      }

      const api404 = await geoApiFn.onRequest(
        makeContext(`${CANONICAL_ORIGIN}/api/geo/entity?type=sutra&id=Z99n9999`)
      );
      expect(api404.status).toBe(404);
    });

    it('enforces 405 on POST, 204 CORS preflight on OPTIONS, and empty body on HEAD', async () => {
      const postSsr = await dharaniFn.onRequest(
        makeContext(`${CANONICAL_ORIGIN}/dharani`, { method: 'POST' })
      );
      expect(postSsr.status).toBe(405);

      const postApi = await geoApiFn.onRequest(
        makeContext(`${CANONICAL_ORIGIN}/api/geo/stats`, { method: 'POST' })
      );
      expect(postApi.status).toBe(405);

      const optSsr = await topicFn.onRequest(
        makeContext(`${CANONICAL_ORIGIN}/topic`, { method: 'OPTIONS' })
      );
      expect(optSsr.status).toBe(204);
      expect(optSsr.headers.get('access-control-allow-origin')).toBe('*');

      const optApi = await geoApiFn.onRequest(
        makeContext(`${CANONICAL_ORIGIN}/api/geo/search`, { method: 'OPTIONS' })
      );
      expect(optApi.status).toBe(204);
      expect(optApi.headers.get('access-control-allow-origin')).toBe('*');

      const headSsr = await aboutFn.onRequest(
        makeContext(`${CANONICAL_ORIGIN}/about`, { method: 'HEAD' })
      );
      expect(headSsr.status).toBe(200);
      expect(await headSsr.text()).toBe('');
      expect(headSsr.headers.get('content-type')).toContain('text/html');

      const headApi = await geoApiFn.onRequest(
        makeContext(`${CANONICAL_ORIGIN}/api/geo/stats`, { method: 'HEAD' })
      );
      expect(headApi.status).toBe(200);
      expect(await headApi.text()).toBe('');
    });

    it('escapes XSS <script> payloads safely in SSR HTML responses', async () => {
      const payload = '<script>alert("xss")</script>';
      const encoded = encodeURIComponent(payload);
      const resp = await dharaniFn.onRequest(
        makeContext(`${CANONICAL_ORIGIN}/dharani/${encoded}`, {}, [encoded])
      );
      expect(resp.status).toBe(404);
      const html = await resp.text();
      expect(html).not.toContain('<script>alert("xss")</script>');
      expect(html).toContain('&lt;script&gt;alert(&quot;xss&quot;)&lt;/script&gt;');
    });
  });

  describe('7. SPA Deep-Link Parser & SSR-Safe useSeoHead Hook', () => {
    it('parses all inbound deep-link query params cleanly and rejects path traversal', () => {
      expect(parseSpaDeepLinkFromSearch('')).toBeNull();
      expect(parseSpaDeepLinkFromSearch('?unknown=1')).toBeNull();
      expect(parseSpaDeepLinkFromSearch('?sutra=T08n0251')).toEqual({ sutraId: 'T08n0251' });
      expect(parseSpaDeepLinkFromSearch('?sutra=canon-scripture-T08n0251')).toEqual({
        sutraId: 'T08n0251',
      });
      expect(parseSpaDeepLinkFromSearch('?sutra=../../etc/passwd')).toBeNull();
      expect(parseSpaDeepLinkFromSearch('?search=%E5%A4%A7%E6%82%B2%E5%92%92')).toEqual({
        searchQuery: '大悲咒',
      });
      expect(parseSpaDeepLinkFromSearch('?q=prajna')).toEqual({ searchQuery: 'prajna' });
      expect(parseSpaDeepLinkFromSearch('?tab=ai&ai=什么是般若')).toEqual({
        tab: 'buddhist-ai',
        aiPrompt: '什么是般若',
      });
      expect(parseSpaDeepLinkFromSearch('?tab=mikkyo')).toEqual({ tab: 'taisho-explorer' });
      expect(parseSpaDeepLinkFromSearch('?tab=hub&db=db1_fangshan')).toEqual({
        tab: 'hub',
        dbId: 'db1_fangshan',
      });
      expect(parseSpaDeepLinkFromSearch('?tab=hub&db=cbeta_canon')).toEqual({
        tab: 'hub',
        dbId: 'cbeta_canon',
      });
      expect(parseSpaDeepLinkFromSearch('?tab=hub&db=gretil_canonical')).toEqual({
        tab: 'hub',
        dbId: 'gretil_canon',
      });
      expect(parseSpaDeepLinkFromSearch('?merit=karma-purification')).toEqual({
        meritSlug: 'karma-purification',
        meritTag: '消业灭罪',
      });
      expect(parseSpaDeepLinkFromSearch('?merit=消业灭罪')).toEqual({
        meritSlug: 'karma-purification',
        meritTag: '消业灭罪',
      });
    });

    it('computes canonical URLs & JSON-LD accurately and renders useSeoHead safely in Node SSR', () => {
      const home = computeSeoHeadState({
        activeTab: 'canon-reader',
        activeEntry: FIRST_SCREEN_CORPUS[0],
        hasExplicitEntrySelection: false,
      });
      expect(home.canonicalUrl).toBe(DEFAULT_SEO_CANONICAL);
      expect(home.title).toBe(DEFAULT_SEO_TITLE);
      expect(home.jsonLd).toBeNull();

      const explicitDharani = computeSeoHeadState({
        activeTab: 'canon-reader',
        activeEntry: FIRST_SCREEN_CORPUS[0],
        hasExplicitEntrySelection: true,
        canonicalSlugMap: { [FIRST_SCREEN_CORPUS[0].id]: 'shurangama-mantra' },
      });
      expect(explicitDharani.canonicalUrl).toBe(`${CANONICAL_ORIGIN}/dharani/shurangama-mantra`);
      expect(explicitDharani.ogType).toBe('article');
      expect(explicitDharani.jsonLd).not.toBeNull();

      const mockSutraEntry = {
        ...FIRST_SCREEN_CORPUS[0],
        id: 'canon-scripture-T08n0251',
        titleZh: '般若波罗蜜多心经',
        provenance: {
          ...FIRST_SCREEN_CORPUS[0].provenance,
          cbetaId: 'T08n0251',
        },
      } as DharaniEntry;
      const sutraState = computeSeoHeadState({
        activeTab: 'canon-reader',
        activeEntry: mockSutraEntry,
        hasExplicitEntrySelection: true,
      });
      expect(sutraState.canonicalUrl).toBe(`${CANONICAL_ORIGIN}/sutra/T08n0251`);

      expect(computeSeoHeadState({ activeTab: 'buddhist-ai' }).canonicalUrl).toBe(`${CANONICAL_ORIGIN}/ai`);
      expect(computeSeoHeadState({ activeTab: 'canon-library' }).canonicalUrl).toBe(`${CANONICAL_ORIGIN}/canon`);
      expect(computeSeoHeadState({ activeTab: 'phonetics-academy' }).canonicalUrl).toBe(`${CANONICAL_ORIGIN}/phonetics`);
      expect(computeSeoHeadState({ activeTab: 'hub' }).canonicalUrl).toBe(`${CANONICAL_ORIGIN}/databases`);
      expect(computeSeoHeadState({ activeTab: 'taisho-explorer' }).canonicalUrl).toBe(`${CANONICAL_ORIGIN}/canon/mikkyo`);

      // Node SSR safety test (document/window undefined)
      function Probe() {
        useSeoHead({
          activeTab: 'canon-reader',
          activeEntry: FIRST_SCREEN_CORPUS[0],
          hasExplicitEntrySelection: true,
        });
        return React.createElement('div', null, 'ssr-ok');
      }
      expect(renderToStaticMarkup(React.createElement(Probe))).toBe('<div>ssr-ok</div>');
    });
  });

  describe('8. Clean Human UI Entry Points, Head Machine Discovery & Unified SSR Progressive Upgrade Shell', () => {
    it('renders visible #header-seo-encyclopedia-link (/topic · 佛学百科) and 9 human encyclopedia links inside 藏经阁 menu without machine endpoints or altering the 6 workspace buttons', () => {
      const headerHtml = renderToStaticMarkup(
        React.createElement(Header, {
          searchQuery: '',
          onSearchChange: () => {},
          onSubmitSearch: () => {},
          allEntries: FIRST_SCREEN_CORPUS,
          onSelectSuggestion: () => {},
          activeTab: 'canon-reader',
          onTabChange: () => {},
          theme: 'light',
          onToggleTheme: () => {},
        })
      );

      // Visible top-level 佛学百科 link between AI 问答 and 藏经阁
      expect(headerHtml).toContain('id="header-seo-encyclopedia-link"');
      expect(headerHtml).toContain('href="/topic"');
      expect(headerHtml).toContain('aria-label="佛学百科"');
      expect(headerHtml).toContain('佛学百科');

      const aiIdx = headerHtml.indexOf('id="header-buddhist-ai-shortcut"');
      const encycIdx = headerHtml.indexOf('id="header-seo-encyclopedia-link"');
      const toolsIdx = headerHtml.indexOf('class="header-tools-dropdown"');
      expect(aiIdx).toBeGreaterThan(-1);
      expect(encycIdx).toBeGreaterThan(aiIdx);
      expect(toolsIdx).toBeGreaterThan(encycIdx);

      // Preserve all 6 original workspace <button> items intact
      const popoverMatch = headerHtml.match(/<div class="header-tools-popover">([\s\S]*?)<\/div><\/details>/);
      expect(popoverMatch).not.toBeNull();
      const popoverHtml = popoverMatch![1];
      const popoverButtons = [...popoverHtml.matchAll(/<button\b[^>]*>[\s\S]*?<\/button>/g)];
      expect(popoverButtons).toHaveLength(6);
      expect(popoverHtml).toContain('经咒与原典阅读器');
      expect(popoverHtml).toContain('CBETA 全部藏经目录');
      expect(popoverHtml).toContain('全球 30 大国际佛典数据库 (DB1–30)');
      expect(popoverHtml).toContain('大正藏密教部 (T18–T21)');
      expect(popoverHtml).toContain('悉昙十八章与种子字辞典');
      expect(popoverHtml).toContain('梵音编译与发声台');
      expect(popoverHtml).not.toMatch(/全球\s*12\s*大|DB1[–-]12/);

      // Clean human encyclopedia section inside 藏经阁 dropdown (no SEO/GEO jargon or machine endpoints)
      expect(popoverHtml).toContain('class="header-tools-divider"');
      expect(popoverHtml).toContain('佛典百科与目录');
      expect(popoverHtml).not.toContain('公开百科 · SEO / GEO 知识库');
      const expectedMenuHrefs = [
        '/topic',
        '/dharani',
        '/sutra',
        '/glossary',
        '/merits',
        '/canon',
        '/databases',
        '/faq',
        '/about',
      ];
      for (const href of expectedMenuHrefs) {
        expect(popoverHtml).toContain(`href="${href}"`);
      }
      expect(popoverHtml).not.toContain('href="/llms.txt"');
      expect(popoverHtml).not.toContain('href="/openapi.json"');
      const linkMatches = [...popoverHtml.matchAll(/class="header-tools-link"/g)];
      expect(linkMatches).toHaveLength(expectedMenuHrefs.length);
    });

    it('renders quiet App SSR .seo-hub-footer-nav colophon with 11 human links, .has-audio-bar clearance, and zero machine/SEO UI clutter', () => {
      const appHtml = renderToStaticMarkup(React.createElement(App));

      expect(appHtml).toContain('class="seo-hub-footer-nav has-audio-bar"');
      expect(appHtml).toContain('class="seo-hub-footer-colophon"');

      // Remove machine-facing badges, static/MD pills, and GEO API row from human UI
      expect(appHtml).not.toContain('公开百科 · SEO / GEO');
      expect(appHtml).not.toContain('本条静态原典页');
      expect(appHtml).not.toContain('Markdown (.md)');
      expect(appHtml).not.toContain('AI / GEO 开放接口');
      for (const machineHref of [
        '/llms.txt',
        '/llms-full.txt',
        '/sitemap.xml',
        '/openapi.json',
        '/api/geo/stats',
        '/feed.xml',
      ]) {
        expect(appHtml).not.toContain(`href="${machineHref}"`);
      }

      // All 11 human encyclopedia links remain crawlable in the quiet colophon
      for (const href of [
        '/topic',
        '/dharani',
        '/sutra',
        '/glossary',
        '/merits',
        '/canon',
        '/databases',
        '/ai',
        '/phonetics',
        '/faq',
        '/about',
      ]) {
        expect(appHtml).toContain(`href="${href}"`);
      }

      // Preserve critical DOM order invariants (footer inside scroll container, AudioPlayerBar outside after it)
      const headerIdx = appHtml.indexOf('class="app-header"');
      const scrollIdx = appHtml.indexOf('id="app-scroll-container" class="app-scroll-main"');
      const heroIdx = appHtml.indexOf('id="reader-hero-section"');
      const titleIdx = appHtml.indexOf('id="reader-entry-title"');
      const footerIdx = appHtml.indexOf('class="seo-hub-footer-nav has-audio-bar"');
      const audioIdx = appHtml.indexOf('class="audio-player-bar"');
      expect(scrollIdx).toBeGreaterThan(headerIdx);
      expect(heroIdx).toBeGreaterThan(scrollIdx);
      expect(titleIdx).toBeGreaterThan(heroIdx);
      expect(footerIdx).toBeGreaterThan(titleIdx);
      expect(audioIdx).toBeGreaterThan(footerIdx);

      // CSS verification: popover scroll & footer audio-bar bottom clearance
      const readerCss = fs.readFileSync(
        path.join(ROOT_DIR, 'src/styles/originalReader.css'),
        'utf8'
      );
      expect(readerCss).toContain('.header-tools-popover a.header-tools-link');
      expect(readerCss).toContain('overflow-y: auto;');
      expect(readerCss).toContain('.seo-hub-footer-nav.has-audio-bar');
      expect(readerCss).toContain('margin-bottom: calc(5.5rem + env(safe-area-inset-bottom, 0px));');
    });

    it('keeps machine discovery links in index.html & SSR <head> while unifying SSR detail dark theme and progressive SPA upgrade shell', async () => {
      const indexHtml = fs.readFileSync(path.join(ROOT_DIR, 'index.html'), 'utf8');
      for (const href of ['/llms.txt', '/llms-full.txt', '/openapi.json', '/sitemap.xml', '/feed.xml']) {
        expect(indexHtml).toContain(`href="${href}"`);
      }

      const gcmHtml = await (
        await dharaniFn.onRequest(
          makeContext(`${CANONICAL_ORIGIN}/dharani/great-compassion-mantra`, {}, ['great-compassion-mantra'])
        )
      ).text();
      expect(gcmHtml).toContain('id="ssr-prerender-shell"');
      expect(gcmHtml).toContain('id="sdk-ssr-base-css"');
      expect(gcmHtml).toContain('id="sdk-ssr-bootstrap"');
      expect(gcmHtml).toContain('data-spa-upgrade="1"');
      expect(gcmHtml).toContain('id="ssr-theme-toggle"');
      expect(gcmHtml).toContain('#0f1117');
      expect(gcmHtml).toContain('#161922');

      const headSlice = gcmHtml.slice(0, gcmHtml.indexOf('</head>'));
      for (const pathSuffix of ['/llms.txt', '/llms-full.txt', '/openapi.json', '/sitemap.xml', '/feed.xml']) {
        expect(headSlice).toContain(`${CANONICAL_ORIGIN}${pathSuffix}`);
      }
      const footerMatch = gcmHtml.match(/<footer class="site-footer">([\s\S]*?)<\/footer>/);
      expect(footerMatch).not.toBeNull();
      expect(footerMatch![1]).not.toContain('机器可读与 AI 引用接口');
      expect(footerMatch![1]).not.toContain('/llms.txt');
      expect(footerMatch![1]).not.toContain('/openapi.json');

      vi.stubGlobal('fetch', vi.fn(async () => new Response('Not Found', { status: 404 })));
      const sutraHtml = await (
        await sutraFn.onRequest(makeContext(`${CANONICAL_ORIGIN}/sutra/T08n0251`, {}, ['T08n0251']))
      ).text();
      expect(sutraHtml).toContain('id="ssr-prerender-shell"');
      expect(sutraHtml).toContain('id="sdk-ssr-bootstrap"');
      expect(sutraHtml).toContain('data-spa-upgrade="1"');
      expect(sutraHtml).toContain('"kind":"sutra"');
    });
  });
});
