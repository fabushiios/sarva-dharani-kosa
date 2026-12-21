import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  buildSpaRelativeUrl,
  commitSpaUrl,
} from '../../src/core/seo/spaUrlSync';
import {
  computeSeoHeadState,
  DEFAULT_SEO_ROBOTS,
  NOINDEX_SEO_ROBOTS,
} from '../../src/core/seo/useSeoHead';
import {
  buildHtmlResponse,
  buildMarkdownResponse,
  maybeRedirectCanonical,
} from '../../edge-lib/seoAssets.js';
import { renderSpaCta } from '../../edge-lib/htmlTemplate.js';
import * as aboutFn from '../../functions/about.js';
import * as canonFn from '../../functions/canon/[[path]].js';
import * as databasesFn from '../../functions/databases/[[path]].js';
import * as dharaniFn from '../../functions/dharani/[[path]].js';
import * as glossaryFn from '../../functions/glossary/[[path]].js';
import * as meritsFn from '../../functions/merits/[[path]].js';
import * as sutraFn from '../../functions/sutra/[[path]].js';

const ROOT_DIR = path.resolve(__dirname, '../..');
const PUBLIC_DIR = path.join(ROOT_DIR, 'public');
const CANONICAL_ORIGIN = 'https://sarvakosa.com';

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

function makeContext(urlStr: string, pathSegments?: string[]) {
  return {
    request: new Request(urlStr),
    env: { ASSETS: diskAssets },
    params: pathSegments ? { path: pathSegments } : {},
  };
}

function extractJsonLdObjects(html: string): Array<Record<string, unknown>> {
  return [...html.matchAll(/<script\s+type="application\/ld\+json"[^>]*>([\s\S]*?)<\/script>/gi)].map(
    (m) => JSON.parse(m[1].trim()) as Record<string, unknown>
  );
}

function collectNodesByType(root: unknown, targetType: string, out: Array<Record<string, unknown>> = []) {
  if (!root || typeof root !== 'object') return out;
  if (Array.isArray(root)) {
    for (const item of root) collectNodesByType(item, targetType, out);
    return out;
  }
  const obj = root as Record<string, unknown>;
  const t = obj['@type'];
  if (t === targetType || (Array.isArray(t) && t.includes(targetType))) {
    out.push(obj);
  }
  for (const v of Object.values(obj)) {
    if (v && typeof v === 'object') {
      collectNodesByType(v, targetType, out);
    }
  }
  return out;
}

describe('SPA URL Sync, Dataset Schema Completeness & Edge Redirect Hardening', () => {
  const origWindow = (globalThis as Record<string, unknown>).window;

  afterEach(() => {
    if (origWindow === undefined) {
      delete (globalThis as Record<string, unknown>).window;
    } else {
      (globalThis as Record<string, unknown>).window = origWindow;
    }
    vi.restoreAllMocks();
  });

  describe('1. SPA URL sync (`spaUrlSync.ts`)', () => {
    it('builds clean query URLs matching SSR CTA contracts and preserves QR params only on matching entry', () => {
      expect(buildSpaRelativeUrl({ activeTab: 'canon-reader', isExplicitEntry: false })).toBe('/');
      expect(
        buildSpaRelativeUrl({
          activeTab: 'canon-reader',
          entryId: 'db16-gretil-001',
          isExplicitEntry: true,
        })
      ).toBe('/?dharani=db16-gretil-001');
      expect(
        buildSpaRelativeUrl(
          {
            activeTab: 'canon-reader',
            entryId: 'db16-gretil-001',
            isExplicitEntry: true,
          },
          '?dharani=db16-gretil-001&listen=1&v=3'
        )
      ).toBe('/?dharani=db16-gretil-001&listen=1&v=3');
      expect(
        buildSpaRelativeUrl(
          {
            activeTab: 'canon-reader',
            entryId: 'db16-gretil-002',
            isExplicitEntry: true,
          },
          '?dharani=db16-gretil-001&listen=1&v=3'
        )
      ).toBe('/?dharani=db16-gretil-002');
      expect(
        buildSpaRelativeUrl({
          activeTab: 'canon-reader',
          entryId: 'canon-scripture-T19n1005A',
          isExplicitEntry: true,
        })
      ).toBe('/?sutra=T19n1005A');
      expect(
        buildSpaRelativeUrl({
          isSearchView: true,
          searchQuery: '大宝楼阁',
        })
      ).toBe(`/?search=${encodeURIComponent('大宝楼阁')}`);
      expect(buildSpaRelativeUrl({ activeTab: 'buddhist-ai' })).toBe('/?tab=ai');
      expect(buildSpaRelativeUrl({ activeTab: 'canon-library' })).toBe('/?tab=canon');
      expect(buildSpaRelativeUrl({ activeTab: 'hub', dbId: 'db1_fangshan' })).toBe(
        '/?tab=databases&db=db1_fangshan'
      );
      expect(buildSpaRelativeUrl({ activeTab: 'taisho-explorer' })).toBe('/?tab=mikkyo');
      expect(buildSpaRelativeUrl({ activeTab: 'phonetics-academy' })).toBe('/?tab=phonetics');
    });

    it('commits history updates without duplicate entries and safely no-ops in SSR', () => {
      delete (globalThis as Record<string, unknown>).window;
      expect(commitSpaUrl('/?dharani=abc', 'push')).toBe(false);

      const pushState = vi.fn();
      const replaceState = vi.fn();
      (globalThis as Record<string, unknown>).window = {
        location: { protocol: 'https:', pathname: '/', search: '' },
        history: { pushState, replaceState },
      };

      expect(commitSpaUrl('/', 'push')).toBe(false);
      expect(pushState).not.toHaveBeenCalled();

      expect(commitSpaUrl('/?dharani=abc', 'push')).toBe(true);
      expect(pushState).toHaveBeenCalledWith(null, '', '/?dharani=abc');

      expect(commitSpaUrl('/?dharani=def', 'replace')).toBe(true);
      expect(replaceState).toHaveBeenCalledWith(null, '', '/?dharani=def');
    });
  });

  describe('2. Dynamic `useSeoHead` robots & `hub` DataCatalog completeness', () => {
    it('sets noindex, follow on active search views and includes creator + license on hub DataCatalog', () => {
      const searchHead = computeSeoHeadState({
        activeTab: 'canon-reader',
        isSearchView: true,
        searchQuery: '大宝楼阁',
      });
      expect(searchHead.robots).toBe(NOINDEX_SEO_ROBOTS);
      expect(searchHead.canonicalUrl).toBe(`${CANONICAL_ORIGIN}/`);
      expect(searchHead.jsonLd).toBeNull();

      const hubHead = computeSeoHeadState({ activeTab: 'hub' });
      expect(hubHead.robots).toBe(DEFAULT_SEO_ROBOTS);
      const catalogs = collectNodesByType(hubHead.jsonLd, 'DataCatalog');
      expect(catalogs.length).toBeGreaterThanOrEqual(1);
      for (const c of catalogs) {
        expect(c.creator).toBeTruthy();
        expect(c.license).toBe(`${CANONICAL_ORIGIN}/about#license`);
      }
    });
  });

  describe('3. Recursive Dataset & DataCatalog `creator` + `license` audit across all reported pages', () => {
    it('ensures index.html DataCatalog and all 4 nested Dataset nodes directly declare creator & license', () => {
      const html = fs.readFileSync(path.join(ROOT_DIR, 'index.html'), 'utf8');
      const schemas = extractJsonLdObjects(html);
      const catalogs = collectNodesByType(schemas, 'DataCatalog');
      const datasets = collectNodesByType(schemas, 'Dataset');

      expect(catalogs.length).toBe(1);
      expect(catalogs[0].creator).toBeTruthy();
      expect(catalogs[0].license).toBe(`${CANONICAL_ORIGIN}/about#license`);

      expect(datasets.length).toBe(4);
      for (const ds of datasets) {
        expect(ds.creator, `missing creator on ${ds.name}`).toBeTruthy();
        expect(ds.license, `missing license on ${ds.name}`).toBe(`${CANONICAL_ORIGIN}/about#license`);
        expect(ds.publisher, `missing publisher on ${ds.name}`).toBeTruthy();
      }
    });

    it('ensures /merits, /merits/karma-purification, /databases (32 Datasets), /databases/db1_fangshan, /databases/cbeta_canon & CC-licensed DBs all declare creator & license directly', async () => {
      const aboutHtml = await (await aboutFn.onRequest(makeContext(`${CANONICAL_ORIGIN}/about`))).text();
      expect(aboutHtml).toContain('id="license"');

      const pages: Array<{ label: string; res: Promise<Response>; minDatasets: number }> = [
        { label: '/merits', res: meritsFn.onRequest(makeContext(`${CANONICAL_ORIGIN}/merits`)), minDatasets: 1 },
        {
          label: '/merits/karma-purification',
          res: meritsFn.onRequest(
            makeContext(`${CANONICAL_ORIGIN}/merits/karma-purification`, ['karma-purification'])
          ),
          minDatasets: 2, // top-level Dataset + nested isPartOf Dataset
        },
        {
          label: '/databases',
          res: databasesFn.onRequest(makeContext(`${CANONICAL_ORIGIN}/databases`)),
          minDatasets: 32,
        },
        {
          label: '/databases/db1_fangshan',
          res: databasesFn.onRequest(
            makeContext(`${CANONICAL_ORIGIN}/databases/db1_fangshan`, ['db1_fangshan'])
          ),
          minDatasets: 1,
        },
        {
          label: '/databases/cbeta_canon',
          res: databasesFn.onRequest(
            makeContext(`${CANONICAL_ORIGIN}/databases/cbeta_canon`, ['cbeta_canon'])
          ),
          minDatasets: 1,
        },
      ];

      for (const p of pages) {
        const resp = await p.res;
        expect(resp.status, p.label).toBe(200);
        const html = await resp.text();
        const schemas = extractJsonLdObjects(html);
        const datasets = collectNodesByType(schemas, 'Dataset');
        const catalogs = collectNodesByType(schemas, 'DataCatalog');

        expect(datasets.length, `${p.label} dataset count`).toBeGreaterThanOrEqual(p.minDatasets);
        for (const ds of datasets) {
          expect(ds.creator, `${p.label} Dataset missing creator: ${ds.name}`).toBeTruthy();
          expect(ds.license, `${p.label} Dataset missing license: ${ds.name}`).toMatch(/^https:\/\//);
        }
        for (const cat of catalogs) {
          expect(cat.creator, `${p.label} DataCatalog missing creator: ${cat.name}`).toBeTruthy();
          expect(cat.license, `${p.label} DataCatalog missing license: ${cat.name}`).toMatch(/^https:\/\//);
        }
      }

      // Verify exact upstream CC/CC0 license overrides on Lotsawa House & SuttaCentral
      const lotsawaHtml = await (
        await databasesFn.onRequest(
          makeContext(`${CANONICAL_ORIGIN}/databases/db28_lotsawa_house`, ['db28_lotsawa_house'])
        )
      ).text();
      expect(collectNodesByType(extractJsonLdObjects(lotsawaHtml), 'Dataset')[0].license).toBe(
        'https://creativecommons.org/licenses/by-nc/4.0/'
      );

      const scHtml = await (
        await databasesFn.onRequest(
          makeContext(`${CANONICAL_ORIGIN}/databases/db30_suttacentral_paritta`, ['db30_suttacentral_paritta'])
        )
      ).text();
      expect(collectNodesByType(extractJsonLdObjects(scHtml), 'Dataset')[0].license).toBe(
        'https://creativecommons.org/publicdomain/zero/1.0/'
      );
    });
  });

  describe('4. Single-hop 301 canonical redirects, 5xx no-store, nofollow CTAs & pagination rel=prev/next', () => {
    it('redirects www, http apex, and trailing slashes in a single 301 hop while keeping beta preview same-origin', async () => {
      const r1 = maybeRedirectCanonical(new Request('http://www.sarvakosa.com/sutra/?page=2'));
      expect(r1?.status).toBe(301);
      expect(r1?.headers.get('location')).toBe('https://sarvakosa.com/sutra?page=2');

      const r2 = maybeRedirectCanonical(new Request('https://www.sarvakosa.com/'));
      expect(r2?.status).toBe(301);
      expect(r2?.headers.get('location')).toBe('https://sarvakosa.com/');

      const r3 = await sutraFn.onRequest(makeContext('https://sarvakosa.com/sutra/'));
      expect(r3.status).toBe(301);
      expect(r3.headers.get('location')).toBe('https://sarvakosa.com/sutra');

      const r4 = await dharaniFn.onRequest(
        makeContext('https://sarvakosa.com/dharani/great-compassion-mantra/', ['great-compassion-mantra'])
      );
      expect(r4.status).toBe(301);
      expect(r4.headers.get('location')).toBe('https://sarvakosa.com/dharani/great-compassion-mantra');

      const r5 = await sutraFn.onRequest(makeContext('https://beta.sarva-dharani-kosa.pages.dev/sutra/'));
      expect(r5.status).toBe(301);
      expect(r5.headers.get('location')).toBe('https://beta.sarva-dharani-kosa.pages.dev/sutra');

      expect(
        maybeRedirectCanonical(new Request('https://beta.sarva-dharani-kosa.pages.dev/dharani/great-compassion-mantra'))
      ).toBeNull();
    });

    it('never caches HTTP 5xx responses', () => {
      const html500 = buildHtmlResponse('error', { canonicalUrl: `${CANONICAL_ORIGIN}/`, status: 500 });
      expect(html500.headers.get('cache-control')).toBe('no-store');
      expect(html500.headers.get('cdn-cache-control')).toBe('no-store');

      const md500 = buildMarkdownResponse('error', { canonicalUrl: `${CANONICAL_ORIGIN}/`, status: 500 });
      expect(md500.headers.get('cache-control')).toBe('no-store');
      expect(md500.headers.get('cdn-cache-control')).toBe('no-store');
    });

    it('adds rel="nofollow" to SPA query CTAs while keeping clean canonical links dofollow, and emits rel=prev/next on paginated hubs', async () => {
      const ctaHtml = renderSpaCta({
        href: '/?dharani=abc',
        label: 'Open',
        secondaryLinks: [
          { label: 'Listen', href: '/?dharani=abc&listen=1' },
          { label: 'Sutra', href: '/sutra/T08n0251' },
        ],
      });
      expect(ctaHtml).toContain('href="/?dharani=abc" rel="nofollow"');
      expect(ctaHtml).toContain('href="/?dharani=abc&amp;listen=1" rel="nofollow"');
      expect(ctaHtml).toContain('<a class="cta-secondary" href="/sutra/T08n0251">Sutra</a>');

      const sutraP2 = await (await sutraFn.onRequest(makeContext(`${CANONICAL_ORIGIN}/sutra?page=2`))).text();
      expect(sutraP2).toContain('<link rel="prev" href="https://sarvakosa.com/sutra" />');
      expect(sutraP2).toContain('<link rel="next" href="https://sarvakosa.com/sutra?page=3" />');

      const glossaryP2 = await (
        await glossaryFn.onRequest(makeContext(`${CANONICAL_ORIGIN}/glossary?page=2`))
      ).text();
      expect(glossaryP2).toContain('<link rel="prev" href="https://sarvakosa.com/glossary" />');
      expect(glossaryP2).toContain('<link rel="next" href="https://sarvakosa.com/glossary?page=3" />');

      const canonP2 = await (
        await canonFn.onRequest(makeContext(`${CANONICAL_ORIGIN}/canon/mikkyo?page=2`, ['mikkyo']))
      ).text();
      expect(canonP2).toContain('<link rel="prev" href="https://sarvakosa.com/canon/mikkyo" />');
      expect(canonP2).toContain('<link rel="next" href="https://sarvakosa.com/canon/mikkyo?page=3" />');
    });
  });
});
