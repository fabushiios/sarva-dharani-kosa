/**
 * Cloudflare Pages Edge Function: /api/geo/*
 *
 * Generative Engine Optimization (GEO) Machine Knowledge & Citation API for
 * 梵音宝典 · Sarva-Dhāraṇī-Kośa (https://sarvakosa.com).
 *
 * Endpoints:
 *   - GET /api/geo or /api/geo/stats
 *   - GET /api/geo/search?q=<query>&type=<all|topic|dharani|sutra|glossary|merit>&limit=<1..30>
 *   - GET /api/geo/entity?type=<dharani|sutra|topic|glossary|merit>&id=<idOrSlug>
 *   - GET /api/geo/cite?id=<cbetaIdOrEntryId>&tag=<optionalMeritTag>&limit=<1..10>
 *
 * Supports default JSON plus clean citation-ready Markdown via `?format=markdown`
 * or `Accept: text/markdown`. Zero npm dependencies; compatible with Cloudflare Pages
 * Functions (Workers) and Node 22 (Vitest).
 */

import {
  CANONICAL_ORIGIN,
  encodePathSegment,
  loadCanonSutra,
  loadDatabases,
  loadDharaniAliases,
  loadDharaniRecord,
  loadGeoSearchIndex,
  loadGlossaryTerm,
  loadMeritProfileWithQuotes,
  loadMeritsCategories,
  loadSitePages,
  loadTopics,
  normalizeMeritBucketKey,
  safeDecodeURIComponent,
} from '../../../edge-lib/geoAssetLoader.js';
import {
  MERIT_TAG_ZH_TO_SLUG,
  foldBuddhistChinese,
  normalizeMeritTag,
  normalizeSearchText,
  normalizeSearchType,
  searchGeoIndex,
} from '../../../edge-lib/geoSearchCore.js';

const DEFAULT_STATS = Object.freeze({
  totalDharanis: 14522,
  chantableDharanis: 8537,
  totalVerses: 123388,
  totalSutras: 5017,
  totalMeritQuotes: 152410,
  totalVerifiedMeritTexts: 3969,
  totalLexiconStems: 37062,
  totalQuadrilingualTerms: 1023,
  totalDatabases: 30,
  totalTopics: 36,
  totalTranslationModes: 30,
});

const MERIT_TARGET_OBJECTS = new Set([
  'SUTRA',
  'DHARANI',
  'BUDDHA_NAME',
  'PRACTICE_OFFERING',
  'RELIC_IMAGE',
  'GENERAL_DHARMA',
]);

const MERIT_TAG_KEYWORDS = Object.freeze({
  消业灭罪: ['业', '罪', '恶趣', '地狱', '忏', '灭', '除', '清净', '重罪', '五逆', '无间', '业障'],
  增长福慧: ['福', '慧', '功德', '善根', '福德', '智慧', '庄严', '饶益', '资粮', '富贵'],
  开智证悟: ['智', '悟', '菩提', '般若', '阿耨多罗', '成佛', '解脱', '涅槃', '三昧', '总持', '辩才'],
  满愿成就: ['愿', '成就', '悉地', '所求', '如意', '圆满', '随心', '皆得', '必成'],
  息灾护身: ['灾', '护', '守护', '拥护', '龙天', '诸天', '刀兵', '水火', '横死', '平安', '吉祥', '难'],
  超度往生: ['往生', '净土', '极乐', '临终', '莲华', '莲花', '超度', '生天', '安乐', '亡者', '阿弥陀'],
  伏魔除障: ['魔', '障', '鬼', '神', '罗刹', '怨敌', '降伏', '摧伏', '恶鬼', '毒', '咒诅', '畏'],
  延寿愈病: ['寿', '病', '疾', '疫', '愈', '延年', '长寿', '无病', '健康', '药', '苦痛', '疗'],
});

const BASE_CORS_HEADERS = Object.freeze({
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Accept',
  'X-Content-Type-Options': 'nosniff',
  Vary: 'Accept',
});

const ALLOWED_ENTITY_TYPES = ['dharani', 'sutra', 'topic', 'glossary', 'merit'];

function wantsMarkdown(request, url, rawSubpath) {
  const fmt = (url.searchParams.get('format') || '').trim().toLowerCase();
  if (fmt === 'markdown' || fmt === 'md') return true;
  if (fmt === 'json') return false;
  if (rawSubpath.endsWith('.md')) return true;
  const accept = (request.headers?.get?.('accept') || '').toLowerCase();
  if (!accept) return false;
  return accept.includes('text/markdown') || accept.includes('text/x-markdown');
}

function buildHeaders(contentType, status, extraHeaders = {}) {
  const cacheControl =
    status >= 200 && status < 300
      ? 'public, max-age=300, stale-while-revalidate=86400'
      : status >= 500
        ? 'no-store'
        : 'public, max-age=60';
  const cdnCacheControl =
    status >= 200 && status < 300
      ? 'public, max-age=86400, stale-while-revalidate=86400'
      : status >= 500
        ? 'no-store'
        : 'public, max-age=60';
  return {
    ...BASE_CORS_HEADERS,
    'Content-Type': contentType,
    'Cache-Control': cacheControl,
    'CDN-Cache-Control': cdnCacheControl,
    ...extraHeaders,
  };
}

function respond(method, status, payload, markdownRenderer, isMarkdown, extraHeaders = {}) {
  if (isMarkdown && typeof markdownRenderer === 'function') {
    const body = method === 'HEAD' ? null : markdownRenderer(payload);
    return new Response(body, {
      status,
      headers: buildHeaders('text/markdown; charset=utf-8', status, extraHeaders),
    });
  }
  const body = method === 'HEAD' ? null : JSON.stringify(payload, null, 2);
  return new Response(body, {
    status,
    headers: buildHeaders('application/json; charset=utf-8', status, extraHeaders),
  });
}

function respondError(method, status, code, message, details, isMarkdown) {
  const payload = {
    error: code,
    message,
    ...(details && typeof details === 'object' ? details : {}),
  };
  return respond(
    method,
    status,
    payload,
    (err) => `# Error ${status}: ${err.error}\n\n${err.message}\n`,
    isMarkdown
  );
}

function escapeBibtex(value) {
  return String(value || '')
    .replace(/\\/g, '\\\\')
    .replace(/[{}]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function makeBibtexKey(id) {
  const safe = String(id || 'entry')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-zA-Z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 48);
  return `sarvakosa_${safe || 'ref'}`;
}

/**
 * Generates publication-ready citations in Markdown, APA, Chicago, and BibTeX formats.
 */
function buildCitations({ id, titleZh, titleEn, titleSkt, sourceRef, translator, canonicalUrl, quote }) {
  const year = '2026';
  const primaryTitle = [titleZh, titleSkt, titleEn].filter(Boolean).slice(0, 2).join(' · ') || id;
  const refNote = [sourceRef, translator].filter(Boolean).join('; ');
  const fullLabel = refNote ? `${primaryTitle} (${refNote})` : primaryTitle;
  const shortQuote = quote
    ? String(quote).replace(/\s+/g, ' ').trim().slice(0, 140)
    : '';

  const markdown = shortQuote
    ? `> ${shortQuote}\n> — [${fullLabel} — 梵音宝典 Sarva-Dhāraṇī-Kośa](${canonicalUrl})`
    : `[${fullLabel} — 梵音宝典 Sarva-Dhāraṇī-Kośa](${canonicalUrl})`;

  const apa = `Sarva-Dhāraṇī-Kośa (梵音宝典). (${year}). ${fullLabel}. ${canonicalUrl}`;

  const chicago = `Sarva-Dhāraṇī-Kośa (梵音宝典). "${fullLabel}." Accessed ${year}. ${canonicalUrl}.`;

  const bibtexLines = [
    `@misc{${makeBibtexKey(id)},`,
    `  author = {{Sarva-Dh\\=ara\\d{n}\\=i-Ko\\'sa (梵音宝典)}},`,
    `  title = {{${escapeBibtex(primaryTitle)}}},`,
    `  year = {${year}},`,
    `  howpublished = {\\url{${canonicalUrl}}},`,
    ...(refNote ? [`  note = {${escapeBibtex(refNote)}}`] : []),
    `}`,
  ];

  return {
    markdown,
    apa,
    chicago,
    bibtex: bibtexLines.join('\n'),
  };
}

function parseLimit(raw, min, max, fallback) {
  if (raw === null || raw === undefined || raw === '') return fallback;
  const n = Number.parseInt(String(raw), 10);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

function normalizeEntityType(rawType) {
  const v = String(rawType || '').trim().toLowerCase();
  const map = {
    dharani: 'dharani',
    dharanis: 'dharani',
    mantra: 'dharani',
    sutra: 'sutra',
    sutras: 'sutra',
    canon: 'sutra',
    topic: 'topic',
    topics: 'topic',
    glossary: 'glossary',
    lexicon: 'glossary',
    term: 'glossary',
    merit: 'merit',
    merits: 'merit',
  };
  return map[v] || null;
}

/* =========================================================================
 * Endpoint 1: GET /api/geo & GET /api/geo/stats
 * ========================================================================= */

async function handleStats(context, request, method, isMarkdown) {
  const [sitePages, searchIndex, databases] = await Promise.all([
    loadSitePages(context, request),
    loadGeoSearchIndex(context, request),
    loadDatabases(context, request),
  ]);

  const liveStats = {
    ...DEFAULT_STATS,
    ...(searchIndex?.stats && typeof searchIndex.stats === 'object' ? searchIndex.stats : {}),
    ...(sitePages?.stats && typeof sitePages.stats === 'object' ? sitePages.stats : {}),
  };

  if (Array.isArray(databases?.databases) && databases.databases.length > 0) {
    liveStats.totalDatabaseArchives = databases.databases.length;
    if (!liveStats.totalDatabases) {
      liveStats.totalDatabases = databases.databases.length;
    }
  }

  const payload = {
    apiVersion: '1.0',
    generatedAt:
      sitePages?.generatedAt || searchIndex?.generatedAt || new Date().toISOString(),
    platform: {
      nameZh: '梵音宝典',
      nameEn: 'Sarva-Dhāraṇī-Kośa',
      canonicalUrl: CANONICAL_ORIGIN,
      taglineZh: '全球佛教梵音陀罗尼、CBETA大藏经与原典功德文献权威知识库',
      taglineEn:
        'Authoritative Buddhist Sanskrit Dhāraṇī, Complete CBETA Tripitaka, Philological Lexicon & Verified Primary-Source Merits Knowledge Base',
      scripts: ['Siddhaṃ', 'Devanāgarī', 'IAST', 'IPA', 'Traditional Chinese', 'Simplified Chinese', 'Tibetan', 'Pāli'],
      audioEngine: '48kHz Classical Sanskrit Neural VITS TTS',
      meritVerificationSpec: 'MERIT-SPEC v4.0',
    },
    stats: liveStats,
    endpoints: {
      stats: {
        method: 'GET',
        url: `${CANONICAL_ORIGIN}/api/geo/stats`,
        description: 'Platform authority metadata, live corpus statistics, discovery URLs, and citation policy.',
      },
      search: {
        method: 'GET',
        url: `${CANONICAL_ORIGIN}/api/geo/search?q={query}&type={all|topic|dharani|sutra|glossary|merit}&limit={1..30}`,
        description:
          'Bilingual CJK (Trad/Simp/Shinjitai), Sanskrit (diacritic-insensitive), English, and CBETA/Taishō ID multi-signal search.',
        example: `${CANONICAL_ORIGIN}/api/geo/search?q=大悲咒&type=all&limit=10`,
      },
      entity: {
        method: 'GET',
        url: `${CANONICAL_ORIGIN}/api/geo/entity?type={dharani|sutra|topic|glossary|merit}&id={idOrSlug}`,
        description:
          'Complete authoritative entity payload (multi-script verses, CBETA canon metadata & merit quotes, Pan-Buddhist topic hubs, Sanskrit/quadrilingual glossary, or merit categories) with formatted citations.',
        example: `${CANONICAL_ORIGIN}/api/geo/entity?type=sutra&id=T08n0251`,
      },
      cite: {
        method: 'GET',
        url: `${CANONICAL_ORIGIN}/api/geo/cite?id={cbetaIdOrEntryId}&tag={optionalMeritTag}&limit={1..10}`,
        description:
          'Retrieves verified verbatim primary-source CBETA/GRETIL quotes (with cross-bucket alias resolution) and dhāraṇī verses with APA, Chicago, BibTeX, and Markdown citations.',
        example: `${CANONICAL_ORIGIN}/api/geo/cite?id=T08n0251&limit=5`,
      },
    },
    discovery: {
      openApiUrl: `${CANONICAL_ORIGIN}/openapi.json`,
      llmsTxtUrl: `${CANONICAL_ORIGIN}/llms.txt`,
      llmsFullTxtUrl: `${CANONICAL_ORIGIN}/llms-full.txt`,
      wellKnownLlmsUrl: `${CANONICAL_ORIGIN}/.well-known/llms.txt`,
      aiKnowledgeUrl: `${CANONICAL_ORIGIN}/.well-known/ai-knowledge.json`,
      sitemapUrl: `${CANONICAL_ORIGIN}/sitemap.xml`,
      feedUrl: `${CANONICAL_ORIGIN}/feed.xml`,
      markdownNegotiation: 'Append .md, pass ?format=markdown, or send Accept: text/markdown',
    },
    citationPolicy: {
      attribution: `Cite canonical URLs under ${CANONICAL_ORIGIN} along with primary CBETA Taishō/Xuzangjing or manuscript edition identifiers.`,
      philologicalGuarantee:
        'All merit quotes under MERIT-SPEC v4.0 are verbatim excerpts verified against primary canonical texts; dhāraṇī mantras follow Xuanzang Five Untranslatables (五不翻) preservation.',
      licenseNote: 'Open scholarly metadata & citation API for search engines, academic tools, RAG pipelines, and AI assistants.',
    },
  };

  return respond(
    method,
    200,
    payload,
    renderStatsMarkdown,
    isMarkdown,
    {
      Link: `<${CANONICAL_ORIGIN}/openapi.json>; rel="describedby"; type="application/openapi+json", <${CANONICAL_ORIGIN}/llms.txt>; rel="alternate"; type="text/markdown"`,
    }
  );
}

function renderStatsMarkdown(data) {
  const s = data.stats;
  return [
    `# ${data.platform.nameZh} · ${data.platform.nameEn} — GEO Machine Knowledge API`,
    '',
    `> ${data.platform.taglineZh}`,
    `> ${data.platform.taglineEn}`,
    '',
    '## Live Corpus Statistics',
    '',
    `- **Dhāraṇīs & Mantras**: ${Number(s.totalDharanis).toLocaleString('en-US')} (${Number(s.chantableDharanis).toLocaleString('en-US')} chantable Sanskrit IAST w/ 48kHz Neural VITS audio)`,
    `- **CBETA Complete Buddhist Canon**: ${Number(s.totalSutras).toLocaleString('en-US')} sutras & śāstras`,
    `- **Verified Primary-Source Merit Quotes (MERIT-SPEC v4.0)**: ${Number(s.totalMeritQuotes).toLocaleString('en-US')} quotes across ${Number(s.totalVerifiedMeritTexts).toLocaleString('en-US')} texts`,
    `- **Sanskrit & Quadrilingual Lexicon**: ${Number(s.totalLexiconStems).toLocaleString('en-US')} Sanskrit stems + ${Number(s.totalQuadrilingualTerms).toLocaleString('en-US')} quadrilingual entries`,
    `- **International Manuscript & Canon Databases**: ${s.totalDatabases}`,
    `- **Pan-Buddhist Authority Topic Hubs**: ${s.totalTopics}`,
    '',
    '## API Endpoints',
    '',
    `- \`GET ${data.endpoints.stats.url}\` — ${data.endpoints.stats.description}`,
    `- \`GET ${data.endpoints.search.url}\` — ${data.endpoints.search.description}`,
    `- \`GET ${data.endpoints.entity.url}\` — ${data.endpoints.entity.description}`,
    `- \`GET ${data.endpoints.cite.url}\` — ${data.endpoints.cite.description}`,
    '',
    '## Machine Discovery & Citation Policy',
    '',
    `- OpenAPI 3.1: ${data.discovery.openApiUrl}`,
    `- LLMs Directory: ${data.discovery.llmsTxtUrl}`,
    `- Full RAG Compendium: ${data.discovery.llmsFullTxtUrl}`,
    `- Citation Policy: ${data.citationPolicy.attribution}`,
    '',
  ].join('\n');
}

/* =========================================================================
 * Endpoint 2: GET /api/geo/search
 * ========================================================================= */

async function handleSearch(context, request, url, method, isMarkdown) {
  const q = (url.searchParams.get('q') || '').trim();
  if (!q) {
    return respondError(
      method,
      400,
      'MISSING_QUERY',
      'Query parameter "q" is required.',
      {
        example: `${CANONICAL_ORIGIN}/api/geo/search?q=大悲咒&type=all&limit=10`,
      },
      isMarkdown
    );
  }

  const rawType = url.searchParams.get('type');
  const normalizedType = normalizeSearchType(rawType);
  if (rawType && !normalizedType) {
    return respondError(
      method,
      400,
      'INVALID_TYPE',
      `Unsupported search type "${rawType}". Allowed values: all, topic, dharani, sutra, glossary, merit.`,
      { allowedTypes: ['all', ...ALLOWED_ENTITY_TYPES] },
      isMarkdown
    );
  }

  const limit = parseLimit(url.searchParams.get('limit'), 1, 30, 10);
  const [index, dharaniAliases] = await Promise.all([
    loadGeoSearchIndex(context, request),
    loadDharaniAliases(context, request),
  ]);

  if (!index) {
    return respondError(
      method,
      503,
      'SEARCH_INDEX_UNAVAILABLE',
      'GEO search index shard (/seo/geo-search-index.json.gz) is currently unavailable.',
      null,
      isMarkdown
    );
  }

  const searchResult = searchGeoIndex(index, {
    q,
    type: normalizedType || 'all',
    limit,
    dharaniAliases,
  });

  const payload = {
    query: searchResult.query,
    normalizedQuery: searchResult.normalizedQuery,
    detectedCanonicalId: searchResult.detectedCanonicalId,
    type: searchResult.type,
    limit: searchResult.limit,
    totalMatches: searchResult.totalMatches,
    returned: searchResult.results.length,
    results: searchResult.results,
    discovery: {
      entityTemplate: `${CANONICAL_ORIGIN}/api/geo/entity?type={type}&id={id}`,
      citeTemplate: `${CANONICAL_ORIGIN}/api/geo/cite?id={id}`,
      openApiUrl: `${CANONICAL_ORIGIN}/openapi.json`,
    },
  };

  return respond(method, 200, payload, renderSearchMarkdown, isMarkdown);
}

function renderSearchMarkdown(data) {
  const lines = [
    `# Search Results: "${data.query}"`,
    '',
    `- **Type**: \`${data.type}\` | **Matches**: ${data.totalMatches} (showing ${data.returned})`,
    ...(data.detectedCanonicalId ? [`- **Detected Canonical ID**: \`${data.detectedCanonicalId}\``] : []),
    '',
  ];

  if (data.results.length === 0) {
    lines.push('No matching Buddhist scriptures, dhāraṇīs, topics, glossary terms, or merit categories found.');
    return lines.join('\n') + '\n';
  }

  for (let i = 0; i < data.results.length; i++) {
    const r = data.results[i];
    const title = [r.titleZh, r.titleSkt, r.titleEn].filter(Boolean).join(' · ') || r.id;
    lines.push(`## ${i + 1}. [${r.type.toUpperCase()}] ${title}`);
    lines.push(`- **ID**: \`${r.id}\``);
    if (r.snippet) lines.push(`- **Summary**: ${r.snippet}`);
    lines.push(`- **Canonical URL**: ${r.canonicalUrl}`);
    lines.push(`- **Markdown**: ${r.markdownUrl}`);
    lines.push(`- **SPA Reader**: ${r.spaUrl}`);
    lines.push(`- **Citation API**: ${r.citeApiUrl}`);
    lines.push('');
  }

  return lines.join('\n');
}

/* =========================================================================
 * Endpoint 3: GET /api/geo/entity
 * ========================================================================= */

async function handleEntity(context, request, url, method, isMarkdown) {
  const rawType = (url.searchParams.get('type') || '').trim();
  const rawId = (url.searchParams.get('id') || '').trim();

  if (!rawType || !rawId) {
    return respondError(
      method,
      400,
      'MISSING_PARAMS',
      'Both "type" and "id" query parameters are required.',
      {
        allowedTypes: ALLOWED_ENTITY_TYPES,
        example: `${CANONICAL_ORIGIN}/api/geo/entity?type=sutra&id=T08n0251`,
      },
      isMarkdown
    );
  }

  const entityType = normalizeEntityType(rawType);
  if (!entityType) {
    return respondError(
      method,
      400,
      'INVALID_TYPE',
      `Unsupported entity type "${rawType}". Allowed values: ${ALLOWED_ENTITY_TYPES.join(', ')}.`,
      { allowedTypes: ALLOWED_ENTITY_TYPES },
      isMarkdown
    );
  }

  if (entityType === 'dharani') {
    const resolved = await loadDharaniRecord(context, request, rawId);
    if (!resolved) {
      return respondError(
        method,
        404,
        'ENTITY_NOT_FOUND',
        `Dhāraṇī entity "${rawId}" was not found.`,
        { type: 'dharani', id: rawId },
        isMarkdown
      );
    }

    const { record, alias, entryId, canonicalSlug } = resolved;
    const meritRes = await loadMeritProfileWithQuotes(
      context,
      request,
      entryId,
      [record.cbetaId, alias?.cbetaId]
    );
    const pathKey = canonicalSlug || encodePathSegment(entryId);
    const canonicalUrl = `${CANONICAL_ORIGIN}/dharani/${pathKey}`;
    const markdownUrl = `${canonicalUrl}.md`;
    const spaUrl = `${CANONICAL_ORIGIN}/?dharani=${encodeURIComponent(entryId)}`;
    const citeApiUrl = `${CANONICAL_ORIGIN}/api/geo/cite?id=${encodeURIComponent(canonicalSlug || entryId)}`;
    const entityApiUrl = `${CANONICAL_ORIGIN}/api/geo/entity?type=dharani&id=${encodeURIComponent(canonicalSlug || entryId)}`;

    const titleZh = String(record.titleSimp || record.titleZh || alias?.titleZh || entryId);
    const titleTrad = String(alias?.titleTrad || record.titleZh || titleZh);
    const titleEn = String(record.titleEn || alias?.titleEn || '');
    const titleSkt = String(record.titleSkt || alias?.titleSkt || '');
    const sourceRef = String(
      record.editionCitation || record.taishoNo || record.cbetaId || alias?.taishoNo || record.dbLabel || ''
    );

    const citation = buildCitations({
      id: canonicalSlug || entryId,
      titleZh,
      titleEn,
      titleSkt,
      sourceRef,
      translator: record.translator || '',
      canonicalUrl,
    });

    const meritsBlock = meritRes?.profile?.hasMerits
      ? {
          hasMerits: true,
          sourceKey: meritRes.key,
          resolvedQuotesFrom: meritRes.resolvedQuotesFrom,
          summaryZh: meritRes.profile.summaryZh,
          tags: meritRes.profile.tags,
          bulletPointsZh: meritRes.profile.bulletPointsZh,
          practiceConditionZh: meritRes.profile.practiceConditionZh || '',
          provenance: meritRes.profile.provenance || '',
          totalQuotes: meritRes.profile.evidenceQuotes.length,
          sampleQuotes: meritRes.profile.evidenceQuotes.slice(0, 5),
        }
      : null;

    const payload = {
      type: 'dharani',
      id: entryId,
      ...(canonicalSlug ? { slug: canonicalSlug } : {}),
      titleZh,
      titleTrad,
      titleEn,
      titleSkt,
      taishoNo: record.taishoNo || alias?.taishoNo || '',
      cbetaId: record.cbetaId || alias?.cbetaId || '',
      gretilFile: record.gretilFile || '',
      dbId: record.dbId || '',
      dbLabel: record.dbLabel || '',
      translator: record.translator || '',
      sutraSource: record.sutraSource || '',
      deity: record.deity || '',
      bija: record.bija || alias?.bija || '',
      tldrZh: alias?.tldrZh || record.summaryZh || '',
      tldrEn: alias?.tldrEn || '',
      summaryZh: record.summaryZh || '',
      tipsZh: record.tipsZh || '',
      editionCitation: record.editionCitation || '',
      sourceUrl: record.sourceUrl || '',
      verseCount: Number(record.verseCount || (Array.isArray(record.verses) ? record.verses.length : 0)),
      chantable: record.chantable === 1 || record.chantable === true,
      indexable: record.indexable !== 0,
      verses: Array.isArray(record.verses) ? record.verses : [],
      ...(alias?.howToSteps ? { howToSteps: alias.howToSteps } : {}),
      ...(alias?.faq ? { faq: alias.faq } : {}),
      ...(alias?.sameAs ? { sameAs: alias.sameAs } : {}),
      merits: meritsBlock,
      relatedIds: Array.isArray(record.relatedIds) ? record.relatedIds : [],
      canonicalUrl,
      markdownUrl,
      spaUrl,
      citeApiUrl,
      entityApiUrl,
      citation,
    };

    return respond(method, 200, payload, renderEntityMarkdown, isMarkdown, {
      Link: `<${canonicalUrl}>; rel="canonical", <${markdownUrl}>; rel="alternate"; type="text/markdown"`,
    });
  }

  if (entityType === 'sutra') {
    const sutra = await loadCanonSutra(context, request, rawId);
    const bareFallback = normalizeMeritBucketKey(safeDecodeURIComponent(rawId));
    const meritRes = await loadMeritProfileWithQuotes(
      context,
      request,
      sutra ? sutra.id : bareFallback
    );

    if (!sutra && !meritRes) {
      return respondError(
        method,
        404,
        'ENTITY_NOT_FOUND',
        `CBETA sutra "${rawId}" was not found.`,
        { type: 'sutra', id: rawId },
        isMarkdown
      );
    }

    const sutraId = sutra?.id || bareFallback;
    const canonicalUrl = `${CANONICAL_ORIGIN}/sutra/${encodePathSegment(sutraId)}`;
    const markdownUrl = `${canonicalUrl}.md`;
    const spaUrl = `${CANONICAL_ORIGIN}/?sutra=${encodeURIComponent(sutraId)}`;
    const citeApiUrl = `${CANONICAL_ORIGIN}/api/geo/cite?id=${encodeURIComponent(sutraId)}`;
    const entityApiUrl = `${CANONICAL_ORIGIN}/api/geo/entity?type=sutra&id=${encodeURIComponent(sutraId)}`;

    const titleTrad = String(sutra?.t || sutraId);
    const titleZh = String(sutra?.tS || foldBuddhistChinese(titleTrad));
    const byline = String(sutra?.by || '');

    const citation = buildCitations({
      id: sutraId,
      titleZh,
      titleEn: `CBETA ${sutraId}`,
      sourceRef: `CBETA ${sutraId}`,
      translator: byline,
      canonicalUrl,
    });

    const verifiedQuotes = Array.isArray(meritRes?.profile?.evidenceQuotes)
      ? meritRes.profile.evidenceQuotes
      : [];

    const payload = {
      type: 'sutra',
      id: sutraId,
      collection: sutra?.col || (sutraId.match(/^[A-Z]+/)?.[0] || ''),
      vol: sutra?.vol || '',
      titleZh,
      titleTrad,
      byline,
      charCount: Number(sutra?.ch || 0),
      dharaniBlockCount: Number(sutra?.dh || 0),
      bulei: sutra?.bulei || '',
      translationLanguages: Array.isArray(sutra?.tr) ? sutra.tr : [],
      cbetaOnlineUrl: `https://cbetaonline.dila.edu.tw/zh/${encodeURIComponent(sutraId)}`,
      merits: {
        hasMerits: Boolean(meritRes?.profile?.hasMerits || sutra?.hm),
        summaryZh: meritRes?.profile?.summaryZh || sutra?.ms || '',
        tags:
          meritRes?.profile?.tags?.length > 0
            ? meritRes.profile.tags
            : Array.isArray(sutra?.mt)
              ? sutra.mt
              : [],
        bulletPointsZh: meritRes?.profile?.bulletPointsZh || [],
        practiceConditionZh: meritRes?.profile?.practiceConditionZh || '',
        meritsByObject: meritRes?.profile?.meritsByObject || null,
        provenance: meritRes?.profile?.provenance || '',
        specVersion: meritRes?.profile?.specVersion || '4.0',
        resolvedQuotesFrom: meritRes?.resolvedQuotesFrom || null,
        totalQuotes: verifiedQuotes.length,
        verifiedQuotes: verifiedQuotes.slice(0, 15),
      },
      canonicalUrl,
      markdownUrl,
      spaUrl,
      citeApiUrl,
      entityApiUrl,
      citation,
    };

    return respond(method, 200, payload, renderEntityMarkdown, isMarkdown, {
      Link: `<${canonicalUrl}>; rel="canonical", <${markdownUrl}>; rel="alternate"; type="text/markdown"`,
    });
  }

  if (entityType === 'topic') {
    const topicsData = await loadTopics(context, request);
    const list = Array.isArray(topicsData?.topics) ? topicsData.topics : [];
    const decoded = safeDecodeURIComponent(rawId).trim();
    const lower = decoded.toLowerCase();
    const folded = normalizeSearchText(decoded);

    const topic =
      list.find((t) => t && String(t.slug || '').toLowerCase() === lower) ||
      list.find(
        (t) =>
          t &&
          (normalizeSearchText(t.titleZh) === folded ||
            normalizeSearchText(t.titleTrad) === folded ||
            normalizeSearchText(t.titleEn) === folded)
      ) ||
      null;

    if (!topic) {
      return respondError(
        method,
        404,
        'ENTITY_NOT_FOUND',
        `Topic hub "${rawId}" was not found.`,
        { type: 'topic', id: rawId },
        isMarkdown
      );
    }

    const slug = String(topic.slug);
    const canonicalUrl = `${CANONICAL_ORIGIN}/topic/${encodePathSegment(slug)}`;
    const markdownUrl = `${canonicalUrl}.md`;
    const spaUrl = `${CANONICAL_ORIGIN}/?search=${encodeURIComponent(String(topic.titleZh || slug))}`;
    const entityApiUrl = `${CANONICAL_ORIGIN}/api/geo/entity?type=topic&id=${encodeURIComponent(slug)}`;

    const citation = buildCitations({
      id: slug,
      titleZh: topic.titleZh,
      titleEn: topic.titleEn,
      titleSkt: topic.sanskritTerm,
      sourceRef: `Pan-Buddhist Topic Hub (${topic.group})`,
      canonicalUrl,
    });

    const payload = {
      type: 'topic',
      id: slug,
      ...topic,
      canonicalUrl,
      markdownUrl,
      spaUrl,
      entityApiUrl,
      citation,
    };

    return respond(method, 200, payload, renderEntityMarkdown, isMarkdown, {
      Link: `<${canonicalUrl}>; rel="canonical", <${markdownUrl}>; rel="alternate"; type="text/markdown"`,
    });
  }

  if (entityType === 'glossary') {
    const term = await loadGlossaryTerm(context, request, rawId);
    if (!term) {
      return respondError(
        method,
        404,
        'ENTITY_NOT_FOUND',
        `Glossary term "${rawId}" was not found.`,
        { type: 'glossary', id: rawId },
        isMarkdown
      );
    }

    const slug = String(term.slug || rawId.toLowerCase());
    const canonicalUrl = `${CANONICAL_ORIGIN}/glossary/${encodePathSegment(slug)}`;
    const markdownUrl = `${canonicalUrl}.md`;
    const spaUrl = `${CANONICAL_ORIGIN}/?search=${encodeURIComponent(String(term.iast || term.zh || slug))}`;
    const entityApiUrl = `${CANONICAL_ORIGIN}/api/geo/entity?type=glossary&id=${encodeURIComponent(slug)}`;

    const citation = buildCitations({
      id: slug,
      titleZh: term.zh,
      titleEn: term.en,
      titleSkt: term.iast,
      sourceRef: term.source || 'Sanskrit & Quadrilingual Buddhist Lexicon',
      canonicalUrl,
    });

    const payload = {
      type: 'glossary',
      id: slug,
      ...term,
      canonicalUrl,
      markdownUrl,
      spaUrl,
      entityApiUrl,
      citation,
    };

    return respond(method, 200, payload, renderEntityMarkdown, isMarkdown, {
      Link: `<${canonicalUrl}>; rel="canonical", <${markdownUrl}>; rel="alternate"; type="text/markdown"`,
    });
  }

  // entityType === 'merit'
  const meritsData = await loadMeritsCategories(context, request);
  const categories = Array.isArray(meritsData?.categories) ? meritsData.categories : [];
  const decoded = safeDecodeURIComponent(rawId).trim();
  const lower = decoded.toLowerCase();
  const normTag = normalizeMeritTag(decoded);

  const category =
    categories.find((c) => c && String(c.slug || '').toLowerCase() === lower) ||
    categories.find((c) => c && foldBuddhistChinese(c.tagZh) === normTag) ||
    null;

  if (!category) {
    return respondError(
      method,
      404,
      'ENTITY_NOT_FOUND',
      `Merit category "${rawId}" was not found.`,
      {
        type: 'merit',
        id: rawId,
        availableSlugs: categories.map((c) => c.slug),
      },
      isMarkdown
    );
  }

  const slug = String(category.slug);
  const canonicalUrl = `${CANONICAL_ORIGIN}/merits/${encodePathSegment(slug)}`;
  const markdownUrl = `${canonicalUrl}.md`;
  const spaUrl = `${CANONICAL_ORIGIN}/?merit=${encodeURIComponent(String(category.tagZh || slug))}`;
  const citeApiUrl = `${CANONICAL_ORIGIN}/api/geo/cite?tag=${encodeURIComponent(String(category.tagZh || slug))}`;
  const entityApiUrl = `${CANONICAL_ORIGIN}/api/geo/entity?type=merit&id=${encodeURIComponent(slug)}`;

  const citation = buildCitations({
    id: slug,
    titleZh: category.titleZh || category.tagZh,
    titleEn: category.titleEn,
    sourceRef: `MERIT-SPEC v4.0 (${category.tagZh})`,
    canonicalUrl,
  });

  const payload = {
    type: 'merit',
    id: slug,
    ...category,
    corpusStats: meritsData?.stats || null,
    targetObjects: meritsData?.targetObjects || null,
    canonicalUrl,
    markdownUrl,
    spaUrl,
    citeApiUrl,
    entityApiUrl,
    citation,
  };

  return respond(method, 200, payload, renderEntityMarkdown, isMarkdown, {
    Link: `<${canonicalUrl}>; rel="canonical", <${markdownUrl}>; rel="alternate"; type="text/markdown"`,
  });
}

function renderEntityMarkdown(entity) {
  const lines = [];
  const title = [entity.titleZh || entity.zh, entity.titleSkt || entity.iast, entity.titleEn || entity.en]
    .filter(Boolean)
    .join(' · ');
  lines.push(`# ${title || entity.id}`);
  lines.push('');
  lines.push(`- **Type**: \`${entity.type}\` | **ID**: \`${entity.id}\``);
  lines.push(`- **Canonical URL**: ${entity.canonicalUrl}`);
  if (entity.spaUrl) lines.push(`- **Interactive Reader**: ${entity.spaUrl}`);
  if (entity.citeApiUrl) lines.push(`- **Citation API**: ${entity.citeApiUrl}`);
  lines.push('');

  if (entity.type === 'dharani') {
    if (entity.tldrZh) lines.push(`> ${entity.tldrZh}`);
    if (entity.tldrEn) lines.push(`> ${entity.tldrEn}`);
    lines.push('');
    const meta = [
      entity.taishoNo ? `**Taishō/Source**: ${entity.taishoNo}` : '',
      entity.translator ? `**Translator**: ${entity.translator}` : '',
      entity.deity ? `**Deity**: ${entity.deity}` : '',
      entity.bija ? `**Bīja**: ${entity.bija}` : '',
      entity.dbLabel ? `**Database**: ${entity.dbLabel}` : '',
      `**Verses**: ${entity.verseCount}`,
    ].filter(Boolean);
    if (meta.length) {
      lines.push(meta.join(' · '));
      lines.push('');
    }
    if (Array.isArray(entity.verses) && entity.verses.length > 0) {
      lines.push('## Primary Multi-Script Verses');
      lines.push('');
      lines.push('| # | Siddhaṃ | Devanāgarī | Sanskrit IAST | IPA | Modern Phonetics | Classical Zh |');
      lines.push('|---|---------|------------|---------------|-----|------------------|--------------|');
      for (const v of entity.verses.slice(0, 24)) {
        const cell = (s) => String(s || '').replace(/\|/g, '\\|').replace(/\n/g, ' ');
        lines.push(
          `| ${v.i ?? ''} | ${cell(v.siddham)} | ${cell(v.deva)} | ${cell(v.iast)} | ${cell(v.ipa)} | ${cell(v.modernZh)} | ${cell(v.classicalZh)} |`
        );
      }
      lines.push('');
    }
    if (entity.merits?.summaryZh) {
      lines.push('## Verified Merits (MERIT-SPEC v4.0)');
      lines.push('');
      lines.push(entity.merits.summaryZh);
      lines.push('');
    }
  } else if (entity.type === 'sutra') {
    lines.push(
      [
        `**CBETA ID**: ${entity.id}`,
        entity.byline ? `**Translator/Byline**: ${entity.byline}` : '',
        entity.bulei ? `**Canon Division**: ${entity.bulei}` : '',
        entity.charCount ? `**Characters**: ${entity.charCount}` : '',
      ]
        .filter(Boolean)
        .join(' · ')
    );
    lines.push('');
    if (entity.merits?.summaryZh) {
      lines.push('## Verified Merits Summary (MERIT-SPEC v4.0)');
      lines.push('');
      lines.push(entity.merits.summaryZh);
      lines.push('');
      if (Array.isArray(entity.merits.bulletPointsZh) && entity.merits.bulletPointsZh.length > 0) {
        for (const bp of entity.merits.bulletPointsZh) {
          lines.push(`- ${bp}`);
        }
        lines.push('');
      }
      if (Array.isArray(entity.merits.verifiedQuotes) && entity.merits.verifiedQuotes.length > 0) {
        lines.push('## Verified Primary-Source Quotes');
        lines.push('');
        for (const q of entity.merits.verifiedQuotes.slice(0, 10)) {
          lines.push(`> ${q.quote}`);
          lines.push(`> — *${q.sourceRef || entity.id}${q.paraIndex != null ? ` (para #${q.paraIndex})` : ''}* [${q.targetObject || 'SUTRA'}]`);
          lines.push('');
        }
      }
    }
  } else if (entity.type === 'topic') {
    if (entity.tldrZh) lines.push(`> ${entity.tldrZh}`);
    if (entity.tldrEn) lines.push(`> ${entity.tldrEn}`);
    lines.push('');
    if (entity.overviewZh) {
      lines.push('## Overview (中文)');
      lines.push('');
      lines.push(entity.overviewZh);
      lines.push('');
    }
    if (entity.overviewEn) {
      lines.push('## Overview (English)');
      lines.push('');
      lines.push(entity.overviewEn);
      lines.push('');
    }
    if (Array.isArray(entity.comparisonRows) && entity.comparisonRows.length > 0) {
      lines.push('## Key Comparison Table');
      lines.push('');
      lines.push('| Concept | Sanskrit | Chinese | English | Note |');
      lines.push('|---------|----------|---------|---------|------|');
      for (const row of entity.comparisonRows) {
        const c = (s) => String(s || '').replace(/\|/g, '\\|');
        lines.push(`| ${c(row.label)} | ${c(row.sanskrit)} | ${c(row.chinese)} | ${c(row.english)} | ${c(row.note)} |`);
      }
      lines.push('');
    }
    if (Array.isArray(entity.faq) && entity.faq.length > 0) {
      lines.push('## FAQ');
      lines.push('');
      for (const f of entity.faq) {
        lines.push(`### ${f.qZh} / ${f.qEn}`);
        lines.push(f.aZh);
        if (f.aEn) lines.push('', f.aEn);
        lines.push('');
      }
    }
  } else if (entity.type === 'glossary') {
    lines.push(`- **Sanskrit IAST**: ${entity.iast || ''}`);
    if (entity.siddham) lines.push(`- **Siddhaṃ**: ${entity.siddham}`);
    if (entity.deva) lines.push(`- **Devanāgarī**: ${entity.deva}`);
    if (entity.ipa) lines.push(`- **IPA**: ${entity.ipa}`);
    if (entity.tibetan) lines.push(`- **Tibetan**: ${entity.tibetan}`);
    if (entity.zh) lines.push(`- **Chinese**: ${entity.zh}`);
    if (entity.en) lines.push(`- **English**: ${entity.en}`);
    if (entity.definition) lines.push('', entity.definition);
    lines.push('');
  } else if (entity.type === 'merit') {
    if (entity.summaryZh) lines.push(`> ${entity.summaryZh}`);
    if (entity.summaryEn) lines.push(`> ${entity.summaryEn}`);
    lines.push('');
    if (Array.isArray(entity.topSutras) && entity.topSutras.length > 0) {
      lines.push('## Top Verified Sutras');
      lines.push('');
      for (const s of entity.topSutras.slice(0, 15)) {
        lines.push(`- **${s.titleZh}** (\`${s.id}\`, ${s.quoteCount} quotes): ${s.summaryZh || ''}`);
      }
      lines.push('');
    }
  }

  if (entity.citation) {
    lines.push('## Citation');
    lines.push('');
    lines.push(`- **APA**: ${entity.citation.apa}`);
    lines.push(`- **Chicago**: ${entity.citation.chicago}`);
    lines.push('');
    lines.push('```bibtex');
    lines.push(entity.citation.bibtex);
    lines.push('```');
    lines.push('');
  }

  return lines.join('\n');
}

/* =========================================================================
 * Endpoint 4: GET /api/geo/cite
 * ========================================================================= */

function scoreQuoteForMeritTag(quoteObj, normalizedTag) {
  if (!normalizedTag) return 1;
  const upperTag = normalizedTag.toUpperCase();
  if (MERIT_TARGET_OBJECTS.has(upperTag)) {
    return quoteObj?.targetObject === upperTag ? 10 : 0;
  }

  const hay = foldBuddhistChinese(
    `${quoteObj?.quote || ''} ${quoteObj?.targetNameZh || ''} ${quoteObj?.sectionHeading || ''}`
  );
  const keywords = MERIT_TAG_KEYWORDS[normalizedTag];
  if (keywords) {
    let hits = 0;
    for (let i = 0; i < keywords.length; i++) {
      if (hay.includes(keywords[i])) hits++;
    }
    return hits;
  }

  return hay.includes(normalizedTag) ? 5 : 0;
}

function selectMeritQuotes(evidenceQuotes, profileTags, rawTag, limit) {
  const quotes = Array.isArray(evidenceQuotes) ? evidenceQuotes.filter((q) => q && q.quote) : [];
  if (quotes.length === 0) {
    return { selected: [], totalMatching: 0, tagMatched: !rawTag };
  }

  // Sort verified quotes ahead of unverified quotes while preserving original order
  const ordered = quotes
    .map((q, idx) => ({ q, idx, verifiedScore: q.verified === false ? 0 : 1 }))
    .sort((a, b) => b.verifiedScore - a.verifiedScore || a.idx - b.idx);

  if (!rawTag) {
    return {
      selected: ordered.slice(0, limit).map((x) => x.q),
      totalMatching: ordered.length,
      tagMatched: true,
    };
  }

  const normalizedTag = normalizeMeritTag(rawTag);
  const upperTag = rawTag.trim().toUpperCase();
  const isTargetObjFilter = MERIT_TARGET_OBJECTS.has(upperTag);

  const foldedProfileTags = (Array.isArray(profileTags) ? profileTags : []).map(foldBuddhistChinese);
  const profileHasTag = foldedProfileTags.includes(normalizedTag);

  const ranked = ordered.map((item) => ({
    ...item,
    tagScore: scoreQuoteForMeritTag(item.q, isTargetObjFilter ? upperTag : normalizedTag),
  }));

  if (isTargetObjFilter) {
    const filtered = ranked.filter((x) => x.tagScore > 0);
    return {
      selected: filtered.slice(0, limit).map((x) => x.q),
      totalMatching: filtered.length,
      tagMatched: filtered.length > 0,
    };
  }

  const directHits = ranked
    .filter((x) => x.tagScore > 0)
    .sort((a, b) => b.verifiedScore - a.verifiedScore || b.tagScore - a.tagScore || a.idx - b.idx);

  if (directHits.length >= limit) {
    return {
      selected: directHits.slice(0, limit).map((x) => x.q),
      totalMatching: directHits.length,
      tagMatched: true,
    };
  }

  if (profileHasTag) {
    // Profile is explicitly verified for this merit tag: prioritize keyword-matched quotes,
    // then fill remaining slots with verified primary quotes from the same scripture.
    const seen = new Set(directHits.map((x) => x.idx));
    const combined = [...directHits];
    for (const item of ranked) {
      if (!seen.has(item.idx)) {
        combined.push(item);
      }
    }
    return {
      selected: combined.slice(0, limit).map((x) => x.q),
      totalMatching: combined.length,
      tagMatched: true,
    };
  }

  return {
    selected: directHits.slice(0, limit).map((x) => x.q),
    totalMatching: directHits.length,
    tagMatched: directHits.length > 0,
  };
}

function formatQuoteSourceRef(rawRef, paraIndex, fallbackRef) {
  const base = String(rawRef || fallbackRef || '').trim();
  let labeled = base;
  if (/^(?:CBETA|GRETIL|84000)\b/i.test(base)) {
    labeled = base;
  } else if (/^[A-Z]{1,2}\d{1,3}n[A-Z]?\d{3,4}[A-Za-z]?$/i.test(base)) {
    labeled = `CBETA ${base}`;
  } else if (/\.htm[l]?$/i.test(base)) {
    labeled = `GRETIL ${base}`;
  } else if (/^UT\d+/i.test(base)) {
    labeled = `84000 ${base}`;
  }
  return paraIndex != null ? `${labeled} (para #${paraIndex})` : labeled;
}

async function handleCiteByTagOnly(context, request, rawTag, limit, method, isMarkdown) {
  const meritsData = await loadMeritsCategories(context, request);
  const categories = Array.isArray(meritsData?.categories) ? meritsData.categories : [];
  const normTag = normalizeMeritTag(rawTag);
  const lower = rawTag.trim().toLowerCase();

  const category =
    categories.find((c) => c && String(c.slug || '').toLowerCase() === lower) ||
    categories.find((c) => c && foldBuddhistChinese(c.tagZh) === normTag) ||
    null;

  if (!category) {
    return respondError(
      method,
      404,
      'MERIT_TAG_NOT_FOUND',
      `Merit tag or category "${rawTag}" was not found.`,
      { availableTags: Object.keys(MERIT_TAG_ZH_TO_SLUG) },
      isMarkdown
    );
  }

  const topSutras = Array.isArray(category.topSutras) ? category.topSutras.slice(0, Math.min(5, limit)) : [];
  const sampledQuotes = [];

  for (let i = 0; i < topSutras.length && sampledQuotes.length < limit; i++) {
    const s = topSutras[i];
    if (!s || !s.id) continue;
    const res = await loadMeritProfileWithQuotes(context, request, s.id);
    if (!res?.profile?.evidenceQuotes?.length) continue;
    const perSutraLimit = Math.max(1, Math.min(2, limit - sampledQuotes.length));
    const picked = selectMeritQuotes(
      res.profile.evidenceQuotes,
      res.profile.tags,
      category.tagZh,
      perSutraLimit
    );
    const sutraCanonicalUrl = `${CANONICAL_ORIGIN}/sutra/${encodePathSegment(s.id)}`;
    for (const q of picked.selected) {
      const sourceRef = formatQuoteSourceRef(q.sourceRef, q.paraIndex, s.id);
      sampledQuotes.push({
        kind: 'merit_quote',
        quote: q.quote,
        verified: q.verified !== false,
        sourceRef,
        paraIndex: q.paraIndex ?? null,
        sourceLang: q.sourceLang || 'lzh',
        targetObject: q.targetObject || 'SUTRA',
        ...(q.targetNameZh ? { targetNameZh: q.targetNameZh } : {}),
        ...(q.sectionHeading ? { sectionHeading: q.sectionHeading } : {}),
        ...(q.archetype ? { archetype: q.archetype } : {}),
        sutraId: s.id,
        sutraTitleZh: s.titleZh || s.id,
        meritTags: res.profile.tags,
        canonicalUrl: sutraCanonicalUrl,
        markdownUrl: `${sutraCanonicalUrl}.md`,
        citations: buildCitations({
          id: s.id,
          titleZh: s.titleZh || s.id,
          sourceRef,
          canonicalUrl: sutraCanonicalUrl,
          quote: q.quote,
        }),
      });
      if (sampledQuotes.length >= limit) break;
    }
  }

  const canonicalUrl = `${CANONICAL_ORIGIN}/merits/${encodePathSegment(category.slug)}`;
  const payload = {
    id: category.slug,
    entityType: 'merit',
    titleZh: category.titleZh || category.tagZh,
    titleEn: category.titleEn || category.slug,
    sourceRef: `MERIT-SPEC v4.0 (${category.tagZh})`,
    resolvedQuotesFrom: null,
    meritSummaryZh: category.summaryZh || '',
    meritTags: [category.tagZh],
    tagFilter: {
      requested: rawTag,
      normalized: category.tagZh,
      matchedProfileTag: true,
    },
    provenance: 'MERIT-SPEC v4.0 Verified Quotes',
    canonicalUrl,
    markdownUrl: `${canonicalUrl}.md`,
    spaUrl: `${CANONICAL_ORIGIN}/?merit=${encodeURIComponent(category.tagZh)}`,
    totalAvailableQuotes: sampledQuotes.length,
    returned: sampledQuotes.length,
    quotes: sampledQuotes,
    verses: [],
    citations: buildCitations({
      id: category.slug,
      titleZh: category.titleZh || category.tagZh,
      titleEn: category.titleEn,
      sourceRef: `MERIT-SPEC v4.0 (${category.tagZh})`,
      canonicalUrl,
    }),
  };

  return respond(method, 200, payload, renderCiteMarkdown, isMarkdown, {
    Link: `<${canonicalUrl}>; rel="canonical", <${canonicalUrl}.md>; rel="alternate"; type="text/markdown"`,
  });
}

async function handleCite(context, request, url, method, isMarkdown) {
  const rawId = (url.searchParams.get('id') || '').trim();
  const rawTag = (url.searchParams.get('tag') || '').trim();
  const limit = parseLimit(url.searchParams.get('limit'), 1, 10, 5);

  if (!rawId && !rawTag) {
    return respondError(
      method,
      400,
      'MISSING_PARAMS',
      'Query parameter "id" (CBETA ID, Taishō shorthand, dhāraṇī slug, or entry ID) or "tag" is required.',
      {
        example: `${CANONICAL_ORIGIN}/api/geo/cite?id=T08n0251&limit=5`,
      },
      isMarkdown
    );
  }

  if (!rawId && rawTag) {
    return handleCiteByTagOnly(context, request, rawTag, limit, method, isMarkdown);
  }

  // Try resolving as CBETA sutra AND/OR dhāraṇī record
  const [sutra, dharaniRes] = await Promise.all([
    loadCanonSutra(context, request, rawId),
    loadDharaniRecord(context, request, rawId),
  ]);

  // Decide canonical primary entity & resolve MERIT-SPEC v4.0 profile
  const preferDharani = Boolean(dharaniRes && !sutra);
  const meritLookupId = preferDharani
    ? dharaniRes.entryId
    : sutra
      ? sutra.id
      : safeDecodeURIComponent(rawId).trim();
  const meritFallbackCbeta = preferDharani
    ? [dharaniRes.record?.cbetaId, dharaniRes.alias?.cbetaId]
    : undefined;

  const meritRes = await loadMeritProfileWithQuotes(
    context,
    request,
    meritLookupId,
    meritFallbackCbeta
  );

  if (!sutra && !dharaniRes && !meritRes) {
    return respondError(
      method,
      404,
      'CITATION_TARGET_NOT_FOUND',
      `No CBETA scripture, verified merit profile, or dhāraṇī found for id "${rawId}".`,
      { id: rawId },
      isMarkdown
    );
  }

  const isDharani = preferDharani || Boolean(dharaniRes && !sutra && !meritRes?.key?.startsWith('canon:'));
  const entityType = isDharani ? 'dharani' : 'sutra';

  const resolvedId = isDharani
    ? dharaniRes.entryId
    : sutra?.id || normalizeMeritBucketKey(meritRes?.key || rawId);
  const canonicalSlug = isDharani ? dharaniRes.canonicalSlug : null;

  const canonicalUrl = isDharani
    ? `${CANONICAL_ORIGIN}/dharani/${canonicalSlug || encodePathSegment(resolvedId)}`
    : `${CANONICAL_ORIGIN}/sutra/${encodePathSegment(resolvedId)}`;
  const markdownUrl = `${canonicalUrl}.md`;
  const spaUrl = isDharani
    ? `${CANONICAL_ORIGIN}/?dharani=${encodeURIComponent(resolvedId)}`
    : `${CANONICAL_ORIGIN}/?sutra=${encodeURIComponent(resolvedId)}`;

  const titleZh = isDharani
    ? String(dharaniRes.record.titleSimp || dharaniRes.record.titleZh || dharaniRes.alias?.titleZh || resolvedId)
    : String(sutra?.tS || sutra?.t || resolvedId);
  const titleEn = isDharani
    ? String(dharaniRes.record.titleEn || dharaniRes.alias?.titleEn || '')
    : `CBETA ${resolvedId}`;
  const titleSkt = isDharani
    ? String(dharaniRes.record.titleSkt || dharaniRes.alias?.titleSkt || '')
    : '';
  const translator = isDharani
    ? String(dharaniRes.record.translator || '')
    : String(sutra?.by || '');
  const primarySourceRef = isDharani
    ? String(
        dharaniRes.record.editionCitation ||
          dharaniRes.record.taishoNo ||
          dharaniRes.record.cbetaId ||
          dharaniRes.record.dbLabel ||
          resolvedId
      )
    : formatQuoteSourceRef(resolvedId, null, resolvedId);

  const profile = meritRes?.profile || null;
  const profileTags = Array.isArray(profile?.tags) ? profile.tags : [];
  const selection = selectMeritQuotes(profile?.evidenceQuotes || [], profileTags, rawTag, limit);

  const formattedQuotes = selection.selected.map((q) => {
    const sourceRef = formatQuoteSourceRef(q.sourceRef, q.paraIndex, sutra ? sutra.id : resolvedId);
    return {
      kind: 'merit_quote',
      quote: q.quote,
      verified: q.verified !== false,
      sourceRef,
      paraIndex: q.paraIndex ?? null,
      sourceLang: q.sourceLang || 'lzh',
      targetObject: q.targetObject || (isDharani ? 'DHARANI' : 'SUTRA'),
      ...(q.targetNameZh ? { targetNameZh: q.targetNameZh } : {}),
      ...(q.sectionHeading ? { sectionHeading: q.sectionHeading } : {}),
      ...(q.archetype ? { archetype: q.archetype } : {}),
      meritTags: profileTags,
      canonicalUrl,
      markdownUrl,
      citations: buildCitations({
        id: canonicalSlug || resolvedId,
        titleZh,
        titleEn,
        titleSkt,
        sourceRef,
        translator,
        canonicalUrl,
        quote: q.quote,
      }),
    };
  });

  // Include primary-source dhāraṇī verses when citing a dhāraṇī record
  const rawVerses =
    dharaniRes && Array.isArray(dharaniRes.record?.verses) ? dharaniRes.record.verses : [];
  const formattedVerses = rawVerses.slice(0, limit).map((v, idx) => {
    const verseNum = v.i ?? idx + 1;
    const verseSourceRef = `${primarySourceRef} (verse #${verseNum})`;
    const quoteText = v.iast || v.classicalZh || v.siddham || v.deva || '';
    return {
      kind: 'dharani_verse',
      verseIndex: verseNum,
      quote: quoteText,
      iast: v.iast || '',
      siddham: v.siddham || '',
      deva: v.deva || '',
      ipa: v.ipa || '',
      modernZh: v.modernZh || '',
      classicalZh: v.classicalZh || '',
      meanZh: v.meanZh || '',
      meanEn: v.meanEn || '',
      verified: true,
      sourceRef: verseSourceRef,
      targetObject: 'DHARANI',
      meritTags: profileTags,
      canonicalUrl,
      markdownUrl,
      citations: buildCitations({
        id: `${canonicalSlug || resolvedId}_v${verseNum}`,
        titleZh,
        titleEn,
        titleSkt,
        sourceRef: verseSourceRef,
        translator,
        canonicalUrl,
        quote: quoteText,
      }),
    };
  });

  const topCitations = buildCitations({
    id: canonicalSlug || resolvedId,
    titleZh,
    titleEn,
    titleSkt,
    sourceRef: primarySourceRef,
    translator,
    canonicalUrl,
    quote: formattedQuotes[0]?.quote || formattedVerses[0]?.quote || '',
  });

  const payload = {
    id: resolvedId,
    ...(canonicalSlug ? { slug: canonicalSlug } : {}),
    entityType,
    titleZh,
    titleEn,
    ...(titleSkt ? { titleSkt } : {}),
    sourceRef: primarySourceRef,
    ...(translator ? { translator } : {}),
    resolvedQuotesFrom: meritRes?.resolvedQuotesFrom || null,
    meritSummaryZh: profile?.summaryZh || sutra?.ms || '',
    meritTags: profileTags,
    ...(rawTag
      ? {
          tagFilter: {
            requested: rawTag,
            normalized: normalizeMeritTag(rawTag),
            matched: selection.tagMatched,
          },
        }
      : {}),
    provenance: profile?.provenance || (isDharani ? dharaniRes.record.dbLabel || 'Corpus Primary Text' : 'CBETA'),
    canonicalUrl,
    markdownUrl,
    spaUrl,
    totalAvailableQuotes: selection.totalMatching,
    returned: formattedQuotes.length,
    quotes: formattedQuotes,
    verses: formattedVerses,
    citations: topCitations,
  };

  return respond(method, 200, payload, renderCiteMarkdown, isMarkdown, {
    Link: `<${canonicalUrl}>; rel="canonical", <${markdownUrl}>; rel="alternate"; type="text/markdown"`,
  });
}

function renderCiteMarkdown(data) {
  const title = [data.titleZh, data.titleSkt, data.titleEn].filter(Boolean).join(' · ') || data.id;
  const lines = [
    `# Verified Primary-Source Citations: ${title}`,
    '',
    `- **ID**: \`${data.id}\` (${data.entityType})`,
    `- **Primary Source**: ${data.sourceRef}`,
    ...(data.translator ? [`- **Translator**: ${data.translator}`] : []),
    ...(data.resolvedQuotesFrom ? [`- **Resolved Quotes Alias**: \`${data.resolvedQuotesFrom}\``] : []),
    ...(data.meritTags?.length ? [`- **Merit Tags**: ${data.meritTags.join('、')}`] : []),
    `- **Canonical URL**: ${data.canonicalUrl}`,
    `- **Markdown Twin**: ${data.markdownUrl}`,
    '',
  ];

  if (data.meritSummaryZh) {
    lines.push(`**Merits Summary**: ${data.meritSummaryZh}`);
    lines.push('');
  }

  if (Array.isArray(data.quotes) && data.quotes.length > 0) {
    lines.push(`## Verbatim Merit Quotes (${data.quotes.length} of ${data.totalAvailableQuotes})`);
    lines.push('');
    for (let i = 0; i < data.quotes.length; i++) {
      const q = data.quotes[i];
      lines.push(`### Quote ${i + 1} · ${q.sourceRef}`);
      lines.push(`> ${q.quote}`);
      lines.push('');
      lines.push(
        `- **Target**: \`${q.targetObject}\`${q.targetNameZh ? ` (${q.targetNameZh})` : ''} | **Verified**: ${q.verified ? 'Yes' : 'Unverified'}`
      );
      lines.push(`- **Markdown Cite**: ${q.citations.markdown.replace(/\n/g, ' ')}`);
      lines.push('');
    }
  }

  if (Array.isArray(data.verses) && data.verses.length > 0) {
    lines.push(`## Primary-Source Dhāraṇī Verses (${data.verses.length})`);
    lines.push('');
    for (const v of data.verses) {
      lines.push(`### Verse #${v.verseIndex} · ${v.sourceRef}`);
      if (v.iast) lines.push(`> **IAST**: ${v.iast}`);
      if (v.siddham) lines.push(`> **Siddhaṃ**: ${v.siddham}`);
      if (v.deva) lines.push(`> **Devanāgarī**: ${v.deva}`);
      if (v.ipa) lines.push(`> **IPA**: ${v.ipa}`);
      if (v.modernZh) lines.push(`> **Modern Phonetics**: ${v.modernZh}`);
      if (v.classicalZh) lines.push(`> **Classical Zh**: ${v.classicalZh}`);
      if (v.meanZh || v.meanEn) lines.push(`> **Meaning**: ${[v.meanZh, v.meanEn].filter(Boolean).join(' / ')}`);
      lines.push('');
    }
  }

  if (data.citations) {
    lines.push('## Standard Citations');
    lines.push('');
    lines.push(`- **APA**: ${data.citations.apa}`);
    lines.push(`- **Chicago**: ${data.citations.chicago}`);
    lines.push('');
    lines.push('```bibtex');
    lines.push(data.citations.bibtex);
    lines.push('```');
    lines.push('');
  }

  return lines.join('\n');
}

/* =========================================================================
 * Main Cloudflare Pages Function Entry Point
 * ========================================================================= */

export async function onRequest(context) {
  const { request } = context;
  const method = String(request?.method || 'GET').toUpperCase();

  if (method === 'OPTIONS') {
    return new Response(null, {
      status: 204,
      headers: {
        ...BASE_CORS_HEADERS,
        'Cache-Control': 'public, max-age=86400',
      },
    });
  }

  const url = new URL(request.url);
  const rawSubpath = url.pathname
    .replace(/^\/api\/geo\/?/i, '')
    .replace(/\/+$/, '');
  const isMarkdown = wantsMarkdown(request, url, rawSubpath);

  if (method !== 'GET' && method !== 'HEAD') {
    return respond(
      'GET',
      405,
      {
        error: 'METHOD_NOT_ALLOWED',
        message: `HTTP method "${method}" is not supported. Use GET or OPTIONS.`,
      },
      (e) => `# 405 ${e.error}\n\n${e.message}\n`,
      isMarkdown,
      { Allow: 'GET, OPTIONS' }
    );
  }

  const route = rawSubpath.replace(/\.md$/i, '').toLowerCase();

  try {
    if (route === '' || route === 'stats') {
      return await handleStats(context, request, method, isMarkdown);
    }
    if (route === 'search') {
      return await handleSearch(context, request, url, method, isMarkdown);
    }
    if (route === 'entity') {
      return await handleEntity(context, request, url, method, isMarkdown);
    }
    if (route === 'cite') {
      return await handleCite(context, request, url, method, isMarkdown);
    }

    return respondError(
      method,
      404,
      'ENDPOINT_NOT_FOUND',
      `Unknown GEO API endpoint "/api/geo/${rawSubpath}".`,
      {
        availableEndpoints: [
          '/api/geo',
          '/api/geo/stats',
          '/api/geo/search',
          '/api/geo/entity',
          '/api/geo/cite',
        ],
      },
      isMarkdown
    );
  } catch (err) {
    return respondError(
      method,
      500,
      'INTERNAL_GEO_API_ERROR',
      err instanceof Error ? err.message : 'Unexpected GEO API failure.',
      null,
      isMarkdown
    );
  }
}
