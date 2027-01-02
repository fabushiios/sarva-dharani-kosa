/**
 * src/core/seo/useSeoHead.ts
 *
 * SSR-safe React hook & pure metadata builder that keeps `<title>`, `<meta name="description">`,
 * `<link rel="canonical">`, OpenGraph, Twitter Card, and dynamic `<script id="sdk-dynamic-jsonld">`
 * synchronized with the active workspace tab, dhāraṇī entry, or CBETA sutra.
 *
 * Canonical consolidation rules:
 *   - Default root homepage (`/` with no explicit entry/sutra selection) -> `https://sarvakosa.com/`
 *   - `canon-scripture-<ID>` -> `https://sarvakosa.com/sutra/<ID>`
 *   - Selected dhāraṇī entry -> `https://sarvakosa.com/dharani/<canonicalSlugOrEncodedId>`
 *   - `buddhist-ai` tab -> `https://sarvakosa.com/ai`
 *   - `canon-library` tab -> `https://sarvakosa.com/canon`
 *   - `phonetics-academy` tab -> `https://sarvakosa.com/phonetics`
 *   - `hub` tab -> `https://sarvakosa.com/databases`
 *   - `taisho-explorer` tab -> `https://sarvakosa.com/canon/mikkyo`
 */

import { useEffect, useState } from 'react';
import { CANONICAL_ORIGIN } from '../../data/seo/seoContracts';
import type { ActiveWorkspaceTab, DharaniEntry } from '../../types/kosaTypes';
import { canChantDharaniEntry } from '../provenance/fieldProvenanceCore';
import { normalizeRareCharsForOsFilename } from '../share/filenameSanitizer';

export const SITE_BRAND_ZH = '梵音宝典 · Sarva-Dhāraṇī-Kośa';
export const DEFAULT_SEO_TITLE =
  '梵音宝典 · Sarva-Dhāraṇī-Kośa | 权威梵文陀罗尼全集、CBETA 大藏经与悉昙音义佛学检索系统';
export const DEFAULT_SEO_DESCRIPTION =
  '融合全球 30 大国际佛典数据库（14,522 条梵文陀罗尼与真言）、CBETA 完整大藏经（5,017 部）及 152,410 条原典功德引文的权威泛佛教百科与多体音义对照系统。支持悉昙梵字、天城文、IAST、现代拼读与古汉语音译对照，48kHz 古典梵语神经语音同步跟诵、28 语佛经对照翻译及开源佛学 AI 原典检索。';
export const DEFAULT_SEO_CANONICAL = `${CANONICAL_ORIGIN}/`;

export const DEFAULT_SEO_ROBOTS =
  'index, follow, max-snippet:-1, max-image-preview:large, max-video-preview:-1';
export const NOINDEX_SEO_ROBOTS = 'noindex, follow';
const ORG_ID = `${CANONICAL_ORIGIN}/#organization`;
const LICENSE_URL = `${CANONICAL_ORIGIN}/about#license`;

export interface UseSeoHeadParams {
  activeTab: ActiveWorkspaceTab;
  activeEntry?: DharaniEntry | null;
  /** True when user opened a deep link (`?dharani=` / `?sutra=`) or explicitly selected an entry */
  hasExplicitEntrySelection?: boolean;
  /** True when viewing in-app search results (`/?search=...`) which should be noindex, follow */
  isSearchView?: boolean;
  /** Active search query string when `isSearchView` is true */
  searchQuery?: string;
  /** Optional synchronous entryId -> canonical friendly slug map (e.g. from unit tests or preloaded JSON) */
  canonicalSlugMap?: Record<string, string>;
}

export interface SeoHeadState {
  title: string;
  description: string;
  canonicalUrl: string;
  markdownUrl: string;
  ogType: 'website' | 'article';
  robots: string;
  jsonLd: Record<string, unknown> | null;
}

export interface DharaniAliasMaps {
  idToSlug: Record<string, string>;
  slugToId: Record<string, string>;
}

let cachedAliasMaps: DharaniAliasMaps | null = null;
let aliasFetchPromise: Promise<DharaniAliasMaps | null> | null = null;

export function getCachedDharaniAliasMaps(): DharaniAliasMaps | null {
  return cachedAliasMaps;
}

export function loadDharaniAliasMapsInBrowser(): Promise<DharaniAliasMaps | null> {
  if (cachedAliasMaps) return Promise.resolve(cachedAliasMaps);
  if (typeof window === 'undefined' || typeof fetch !== 'function') {
    return Promise.resolve(null);
  }
  const proto = window.location?.protocol;
  if (proto !== 'http:' && proto !== 'https:') {
    return Promise.resolve(null);
  }
  if (!aliasFetchPromise) {
    aliasFetchPromise = fetch('/seo/dharani-aliases.json', {
      headers: { Accept: 'application/json' },
    })
      .then((res) => (res.ok ? res.json() : null))
      .then((data: unknown) => {
        if (data && typeof data === 'object') {
          const obj = data as {
            idToSlug?: Record<string, string>;
            slugToId?: Record<string, string>;
          };
          const idToSlug =
            obj.idToSlug && typeof obj.idToSlug === 'object' ? obj.idToSlug : {};
          const slugToId =
            obj.slugToId && typeof obj.slugToId === 'object' ? obj.slugToId : {};
          cachedAliasMaps = { idToSlug, slugToId };
          return cachedAliasMaps;
        }
        return null;
      })
      .catch(() => null);
  }
  return aliasFetchPromise;
}

function loadDharaniAliasMapInBrowser(): Promise<Record<string, string> | null> {
  return loadDharaniAliasMapsInBrowser().then((maps) => (maps ? maps.idToSlug : null));
}

function deriveMarkdownUrl(canonicalUrl: string): string {
  if (!canonicalUrl || canonicalUrl === DEFAULT_SEO_CANONICAL || canonicalUrl.endsWith('/')) {
    return `${CANONICAL_ORIGIN}/llms.txt`;
  }
  return `${canonicalUrl}.md`;
}

function truncateDesc(raw: string, maxLen = 165): string {
  const cleaned = raw.replace(/\s+/g, ' ').trim();
  if (cleaned.length <= maxLen) return cleaned;
  return `${cleaned.slice(0, maxLen - 1).trimEnd()}…`;
}

function buildBreadcrumbList(items: Array<{ name: string; item: string }>): Record<string, unknown> {
  return {
    '@type': 'BreadcrumbList',
    itemListElement: items.map((crumb, idx) => ({
      '@type': 'ListItem',
      position: idx + 1,
      name: crumb.name,
      item: crumb.item,
    })),
  };
}

/**
 * Pure, SSR-safe calculation of SEO head metadata and dynamic JSON-LD for the current SPA state.
 */
export function computeSeoHeadState(params: UseSeoHeadParams): SeoHeadState {
  const base = computeSeoHeadStateInner(params);
  return {
    ...base,
    markdownUrl: deriveMarkdownUrl(base.canonicalUrl),
  };
}

function computeSeoHeadStateInner(params: UseSeoHeadParams): Omit<SeoHeadState, 'markdownUrl'> {
  const {
    activeTab,
    activeEntry,
    hasExplicitEntrySelection = false,
    isSearchView = false,
    searchQuery = '',
    canonicalSlugMap,
  } = params;

  const trimmedQuery = searchQuery.trim();
  if (isSearchView && trimmedQuery) {
    const canonicalUrl = `${CANONICAL_ORIGIN}/`;
    return {
      title: `检索「${trimmedQuery}」 | ${SITE_BRAND_ZH}`,
      description: `在梵音宝典 30 大国际佛典数据库（14,522 条梵文陀罗尼与真言）及 CBETA 5,017 部大藏经中检索「${trimmedQuery}」的结果。`,
      canonicalUrl,
      ogType: 'website',
      robots: NOINDEX_SEO_ROBOTS,
      jsonLd: null,
    };
  }

  if (activeTab === 'buddhist-ai') {
    const canonicalUrl = `${CANONICAL_ORIGIN}/ai`;
    const title = `佛经原典 AI 问答与全藏检索工作台 | ${SITE_BRAND_ZH}`;
    const description =
      '基于 MITRA-Qwen3.5 与 CBETA 5,017 部大藏经原典 RAG 的开源佛学 AI 问答系统，逐字核验大正藏与梵文陀罗尼出处。';
    return {
      title,
      description,
      canonicalUrl,
      ogType: 'website',
      robots: DEFAULT_SEO_ROBOTS,
      jsonLd: {
        '@context': 'https://schema.org',
        '@graph': [
          {
            '@type': 'WebPage',
            '@id': `${canonicalUrl}#webpage`,
            url: canonicalUrl,
            name: title,
            description,
            isPartOf: { '@id': `${CANONICAL_ORIGIN}/#website` },
            inLanguage: ['zh-Hans', 'zh-Hant', 'en'],
          },
          buildBreadcrumbList([
            { name: '首页', item: DEFAULT_SEO_CANONICAL },
            { name: '佛学 AI 问答', item: canonicalUrl },
          ]),
        ],
      },
    };
  }

  if (activeTab === 'canon-library') {
    const canonicalUrl = `${CANONICAL_ORIGIN}/canon`;
    const title = `CBETA 完整大藏经全文目录（5,017 部 · 26 藏经部类） | ${SITE_BRAND_ZH}`;
    const description =
      '在线检索与阅读 CBETA 完整大藏经 5,017 部经典（大正藏、卍续藏、嘉兴藏、房山石经等 26 部藏经），支持 28 种语言译本对照与 152,410 条功德引文核验。';
    return {
      title,
      description,
      canonicalUrl,
      ogType: 'website',
      robots: DEFAULT_SEO_ROBOTS,
      jsonLd: {
        '@context': 'https://schema.org',
        '@graph': [
          {
            '@type': 'CollectionPage',
            '@id': `${canonicalUrl}#webpage`,
            url: canonicalUrl,
            name: title,
            description,
            isPartOf: { '@id': `${CANONICAL_ORIGIN}/#website` },
          },
          buildBreadcrumbList([
            { name: '首页', item: DEFAULT_SEO_CANONICAL },
            { name: 'CBETA 全部藏经目录', item: canonicalUrl },
          ]),
        ],
      },
    };
  }

  if (activeTab === 'phonetics-academy') {
    const canonicalUrl = `${CANONICAL_ORIGIN}/phonetics`;
    const title = `悉昙十八章、声明学与梵文种子字辞典 | ${SITE_BRAND_ZH}`;
    const description =
      '系统学习唐代悉昙十八章、古典梵语声明学（Śikṣā）发音规则、国际音标 IPA 与悉昙种子字（Bīja）48kHz 真人级神经梵音跟诵。';
    return {
      title,
      description,
      canonicalUrl,
      ogType: 'website',
      robots: DEFAULT_SEO_ROBOTS,
      jsonLd: {
        '@context': 'https://schema.org',
        '@graph': [
          {
            '@type': 'WebPage',
            '@id': `${canonicalUrl}#webpage`,
            url: canonicalUrl,
            name: title,
            description,
            isPartOf: { '@id': `${CANONICAL_ORIGIN}/#website` },
          },
          buildBreadcrumbList([
            { name: '首页', item: DEFAULT_SEO_CANONICAL },
            { name: '悉昙十八章与种子字辞典', item: canonicalUrl },
          ]),
        ],
      },
    };
  }

  if (activeTab === 'hub') {
    const canonicalUrl = `${CANONICAL_ORIGIN}/databases`;
    const title = `全球 30 大国际佛典与梵文写本数据库总览 (DB1–DB30) | ${SITE_BRAND_ZH}`;
    const description =
      '一站式聚合房山石经、CBETA 大正藏、GRETIL、尼泊尔 DSBC、84000 藏文大藏经、剑桥 CUDL 贝叶经、东京大学 SAT 与南传巴利圣典等全球 30 大国际权威佛典数据库。';
    return {
      title,
      description,
      canonicalUrl,
      ogType: 'website',
      robots: DEFAULT_SEO_ROBOTS,
      jsonLd: {
        '@context': 'https://schema.org',
        '@graph': [
          {
            '@type': 'DataCatalog',
            '@id': `${canonicalUrl}#datacatalog`,
            url: canonicalUrl,
            name: title,
            description,
            creator: { '@id': ORG_ID },
            publisher: { '@id': ORG_ID },
            license: LICENSE_URL,
            isAccessibleForFree: true,
            isPartOf: { '@id': `${CANONICAL_ORIGIN}/#website` },
          },
          buildBreadcrumbList([
            { name: '首页', item: DEFAULT_SEO_CANONICAL },
            { name: '全球 30 大数据库', item: canonicalUrl },
          ]),
        ],
      },
    };
  }

  if (activeTab === 'taisho-explorer') {
    const canonicalUrl = `${CANONICAL_ORIGIN}/canon/mikkyo`;
    const title = `大正藏密教部 (T18–T21 · 614 部) 实时原典与陀罗尼解析 | ${SITE_BRAND_ZH}`;
    const description =
      '浏览与检索大正新修大藏经密教部 T18–T21 全部 614 部经典与 14,485 段悉昙/汉音陀罗尼原典。';
    return {
      title,
      description,
      canonicalUrl,
      ogType: 'website',
      robots: DEFAULT_SEO_ROBOTS,
      jsonLd: {
        '@context': 'https://schema.org',
        '@graph': [
          {
            '@type': 'CollectionPage',
            '@id': `${canonicalUrl}#webpage`,
            url: canonicalUrl,
            name: title,
            description,
            isPartOf: { '@id': `${CANONICAL_ORIGIN}/#website` },
          },
          buildBreadcrumbList([
            { name: '首页', item: DEFAULT_SEO_CANONICAL },
            { name: 'CBETA 藏经部类', item: `${CANONICAL_ORIGIN}/canon` },
            { name: '大正藏密教部', item: canonicalUrl },
          ]),
        ],
      },
    };
  }

  // Entry-level canonical consolidation (only when explicitly selected or deep-linked,
  // preserving `/` as the canonical URL for the root homepage!)
  if (activeEntry && hasExplicitEntrySelection) {
    const safeTitleZh =
      normalizeRareCharsForOsFilename(activeEntry.titleZh || '', { normalizeExtA: true }) ||
      activeEntry.titleZh;
    const safeTitleSkt = normalizeRareCharsForOsFilename(
      activeEntry.titleSanskritIast || '',
      { normalizeExtA: true }
    );
    const safeTitleEn = normalizeRareCharsForOsFilename(activeEntry.titleEnglish || '', {
      normalizeExtA: true,
    });
    const isCanonSutra = activeEntry.id.startsWith('canon-scripture-');
    if (isCanonSutra) {
      const cbetaId =
        activeEntry.provenance.cbetaId || activeEntry.id.slice('canon-scripture-'.length);
      const canonicalUrl = `${CANONICAL_ORIGIN}/sutra/${encodeURIComponent(cbetaId)}`;
      const title = `${safeTitleZh}（${cbetaId}）原文、28语对照翻译与功德引文 | ${SITE_BRAND_ZH}`;
      const rawDesc =
        activeEntry.meritsAndSummaryZh ||
        `${safeTitleZh}（${cbetaId}）${activeEntry.translatorZh ? `，${activeEntry.translatorZh}` : ''}。CBETA 大藏经原典全文阅读、28 语对照翻译与经文功德双链核验。`;
      const description = truncateDesc(rawDesc);

      return {
        title,
        description,
        canonicalUrl,
        ogType: 'article',
        robots: DEFAULT_SEO_ROBOTS,
        jsonLd: {
          '@context': 'https://schema.org',
          '@graph': [
            {
              '@type': 'Book',
              '@id': `${canonicalUrl}#sutra`,
              url: canonicalUrl,
              name: safeTitleZh,
              identifier: cbetaId,
              description,
              license: LICENSE_URL,
              isAccessibleForFree: true,
              inLanguage: ['lzh', 'zh-Hans', 'zh-Hant'],
              ...(activeEntry.translatorZh
                ? { translator: { '@type': 'Person', name: activeEntry.translatorZh } }
                : {}),
              isPartOf: { '@id': `${CANONICAL_ORIGIN}/#datacatalog` },
              ...(activeEntry.provenance.cbetaOnlineUrl
                ? { sameAs: [activeEntry.provenance.cbetaOnlineUrl] }
                : {}),
            },
            buildBreadcrumbList([
              { name: '首页', item: DEFAULT_SEO_CANONICAL },
              { name: 'CBETA 藏经目录', item: `${CANONICAL_ORIGIN}/sutra` },
              { name: `${safeTitleZh} (${cbetaId})`, item: canonicalUrl },
            ]),
          ],
        },
      };
    }

    const mappedSlug = canonicalSlugMap?.[activeEntry.id];
    const pathSegment = mappedSlug
      ? encodeURIComponent(mappedSlug)
      : encodeURIComponent(activeEntry.id);
    const canonicalUrl = `${CANONICAL_ORIGIN}/dharani/${pathSegment}`;
    const sktPart = safeTitleSkt ? ` · ${safeTitleSkt}` : '';
    const title = `${safeTitleZh}${sktPart} 梵文咒音、悉昙对照与跟诵 | ${SITE_BRAND_ZH}`;
    const rawDesc =
      activeEntry.meritsAndSummaryZh ||
      `${safeTitleZh}${sktPart}（${activeEntry.taishoNo}）。提供悉昙梵字、天城文、IAST、古汉语音译与现代拼读多体对照，以及 48kHz 古典梵语神经语音跟诵。`;
    const description = truncateDesc(rawDesc);

    const graphNodes: Array<Record<string, unknown>> = [
      {
        '@type': 'ScholarlyArticle',
        '@id': `${canonicalUrl}#article`,
        url: canonicalUrl,
        headline: `${safeTitleZh}${sktPart}`,
        alternativeHeadline: safeTitleEn || safeTitleSkt || undefined,
        description,
        license: LICENSE_URL,
        isAccessibleForFree: true,
        inLanguage: ['sa', 'zh-Hans', 'zh-Hant', 'en'],
        identifier: activeEntry.taishoNo || activeEntry.id,
        ...(activeEntry.provenance.editionCitation
          ? { citation: activeEntry.provenance.editionCitation }
          : {}),
        isPartOf: { '@id': `${CANONICAL_ORIGIN}/#datacatalog` },
      },
      buildBreadcrumbList([
        { name: '首页', item: DEFAULT_SEO_CANONICAL },
        { name: '梵文陀罗尼全集', item: `${CANONICAL_ORIGIN}/dharani` },
        { name: safeTitleZh, item: canonicalUrl },
      ]),
    ];

    if (canChantDharaniEntry(activeEntry)) {
      graphNodes.push({
        '@type': 'AudioObject',
        '@id': `${canonicalUrl}#audio`,
        name: `${safeTitleZh} 48kHz 古典梵语神经语音跟诵`,
        description: `48,000 Hz Classical Sanskrit Neural VITS recitation for ${safeTitleSkt || safeTitleZh}`,
        encodingFormat: 'audio/wav',
        inLanguage: 'sa',
        license: LICENSE_URL,
        creator: { '@id': ORG_ID },
        contentUrl: `${CANONICAL_ORIGIN}/?dharani=${encodeURIComponent(activeEntry.id)}&listen=1`,
      });
    }

    return {
      title,
      description,
      canonicalUrl,
      ogType: 'article',
      robots: DEFAULT_SEO_ROBOTS,
      jsonLd: {
        '@context': 'https://schema.org',
        '@graph': graphNodes,
      },
    };
  }

  return {
    title: DEFAULT_SEO_TITLE,
    description: DEFAULT_SEO_DESCRIPTION,
    canonicalUrl: DEFAULT_SEO_CANONICAL,
    ogType: 'website',
    robots: DEFAULT_SEO_ROBOTS,
    jsonLd: null,
  };
}

function upsertMeta(attrName: 'name' | 'property', attrValue: string, content: string): void {
  if (typeof document === 'undefined' || !document.head) return;
  let el = document.head.querySelector<HTMLMetaElement>(`meta[${attrName}="${attrValue}"]`);
  if (!el) {
    el = document.createElement('meta');
    el.setAttribute(attrName, attrValue);
    document.head.appendChild(el);
  }
  el.setAttribute('content', content);
}

function upsertCanonicalLink(href: string): void {
  if (typeof document === 'undefined' || !document.head) return;
  let el = document.head.querySelector<HTMLLinkElement>('link[rel="canonical"]');
  if (!el) {
    el = document.createElement('link');
    el.setAttribute('rel', 'canonical');
    document.head.appendChild(el);
  }
  el.setAttribute('href', href);
}

function upsertMarkdownAlternateLink(href: string): void {
  if (typeof document === 'undefined' || !document.head) return;
  let el = document.getElementById('sdk-dynamic-md-alternate') as HTMLLinkElement | null;
  if (!el) {
    el = document.createElement('link');
    el.id = 'sdk-dynamic-md-alternate';
    el.setAttribute('rel', 'alternate');
    el.setAttribute('type', 'text/markdown');
    el.setAttribute('title', 'Markdown / AI Citation View');
    document.head.appendChild(el);
  }
  el.setAttribute('href', href);
}

function upsertDynamicJsonLd(jsonLd: Record<string, unknown> | null): void {
  if (typeof document === 'undefined' || !document.head) return;
  const existing = document.getElementById('sdk-dynamic-jsonld');
  if (!jsonLd) {
    if (existing) existing.remove();
    return;
  }
  const scriptEl =
    existing instanceof HTMLScriptElement ? existing : document.createElement('script');
  scriptEl.id = 'sdk-dynamic-jsonld';
  scriptEl.type = 'application/ld+json';
  scriptEl.textContent = JSON.stringify(jsonLd).replace(/</g, '\\u003c');
  if (!existing) {
    document.head.appendChild(scriptEl);
  }
}

/**
 * Synchronizes document head SEO/OpenGraph/Twitter/Canonical/Robots/JSON-LD tags in the browser.
 * Safe no-op during Node SSR (`typeof document === 'undefined'`).
 */
export function useSeoHead(params: UseSeoHeadParams): void {
  const {
    activeTab,
    activeEntry,
    hasExplicitEntrySelection = false,
    isSearchView = false,
    searchQuery = '',
    canonicalSlugMap,
  } = params;
  const [loadedAliasMap, setLoadedAliasMap] = useState<Record<string, string> | null>(
    () => cachedAliasMaps?.idToSlug || null
  );

  useEffect(() => {
    if (typeof document === 'undefined') return;
    if (canonicalSlugMap || cachedAliasMaps) return;
    let cancelled = false;
    void loadDharaniAliasMapInBrowser().then((map) => {
      if (!cancelled && map) {
        setLoadedAliasMap(map);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [canonicalSlugMap]);

  useEffect(() => {
    if (typeof document === 'undefined') return;
    const effectiveSlugMap = canonicalSlugMap || loadedAliasMap || undefined;
    const headState = computeSeoHeadState({
      activeTab,
      activeEntry,
      hasExplicitEntrySelection,
      isSearchView,
      searchQuery,
      canonicalSlugMap: effectiveSlugMap,
    });

    document.title = headState.title;
    upsertMeta('name', 'description', headState.description);
    upsertMeta('name', 'robots', headState.robots);
    upsertCanonicalLink(headState.canonicalUrl);
    upsertMarkdownAlternateLink(headState.markdownUrl);
    upsertMeta('property', 'og:type', headState.ogType);
    upsertMeta('property', 'og:title', headState.title);
    upsertMeta('property', 'og:description', headState.description);
    upsertMeta('property', 'og:url', headState.canonicalUrl);
    upsertMeta('name', 'twitter:title', headState.title);
    upsertMeta('name', 'twitter:description', headState.description);
    upsertDynamicJsonLd(headState.jsonLd);
  }, [
    activeTab,
    activeEntry,
    hasExplicitEntrySelection,
    isSearchView,
    searchQuery,
    canonicalSlugMap,
    loadedAliasMap,
  ]);
}
