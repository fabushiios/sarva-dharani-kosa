/**
 * edge-lib/schemaOrg.js
 *
 * Interconnected Schema.org `@graph` JSON-LD builders for all Edge SSR routes
 * on https://sarvakosa.com (梵音宝典 · Sarva-Dhāraṇī-Kośa).
 * Zero npm dependencies; strict XSS-safe JSON-LD serialization.
 */

import {
  CANONICAL_ORIGIN,
  OG_IMAGE_URL,
  SITE_NAME_EN,
  SITE_NAME_FULL,
  SITE_NAME_ZH,
  encodePathSegment,
} from './seoAssets.js';
import {
  cleanDharaniDisplayTitle,
  stripDiacriticsAscii,
} from './sanskritRuntime.js';

const ORG_ID = `${CANONICAL_ORIGIN}/#organization`;
const WEBSITE_ID = `${CANONICAL_ORIGIN}/#website`;
export const LICENSE_URL = 'https://creativecommons.org/licenses/by-nc-sa/4.0/';
export const DATASET_DESCRIPTION_MIN_LENGTH = 50;
export const DATASET_DESCRIPTION_MAX_LENGTH = 5000;

const DATABASE_LICENSE_OVERRIDES = {
  db28_lotsawa_house: 'https://creativecommons.org/licenses/by-nc/4.0/',
  db30_suttacentral_paritta: 'https://creativecommons.org/publicdomain/zero/1.0/',
  db23_sat_iconography_hbg: 'https://creativecommons.org/licenses/by-sa/4.0/',
};

function resolveDatabaseLicenseUrl(db) {
  if (db && typeof db.id === 'string' && DATABASE_LICENSE_OVERRIDES[db.id]) {
    return DATABASE_LICENSE_OVERRIDES[db.id];
  }
  return LICENSE_URL;
}

function codePointLength(str) {
  return Array.from(str).length;
}

function truncateUtf16Safe(str, maxLen) {
  if (str.length <= maxLen) return str;
  let end = Math.max(0, maxLen - 1);
  if (end > 0) {
    const code = str.charCodeAt(end - 1);
    if (code >= 0xd800 && code <= 0xdbff) {
      end -= 1;
    }
  }
  return `${str.slice(0, end).trimEnd()}…`;
}

/**
 * Ensures Google Dataset structured data `description` strings always satisfy
 * the required 50–5,000 character length constraint (>= 50 Unicode code points
 * and <= 5,000 UTF-16 code units).
 */
export function ensureDatasetDescription(rawDesc, fallbackTitle = '', extra = '') {
  let text = String(rawDesc ?? '').replace(/\s+/g, ' ').trim();
  const title = String(fallbackTitle ?? '').replace(/\s+/g, ' ').trim();
  const detail = String(extra ?? '').replace(/\s+/g, ' ').trim();

  if (codePointLength(text) < DATASET_DESCRIPTION_MIN_LENGTH) {
    if (!text && title) {
      text = title;
    } else if (text && title && !text.includes(title)) {
      text = `${title}：${text}`;
    }
  }

  if (codePointLength(text) < DATASET_DESCRIPTION_MIN_LENGTH && detail) {
    const sep = text && !/[。！？.!?]$/.test(text) ? '。' : '';
    text = `${text}${sep}${detail}`;
  }

  if (codePointLength(text) < DATASET_DESCRIPTION_MIN_LENGTH) {
    const sep = text && !/[。！？.!?]$/.test(text) ? '。' : '';
    text = `${text}${sep}收录于梵音宝典（Sarva-Dhāraṇī-Kośa）开放学术泛佛教典籍、CBETA 大藏经与梵文陀罗尼数据库联盟索引。`;
  }

  if (codePointLength(text) < DATASET_DESCRIPTION_MIN_LENGTH) {
    text = `${text} 提供原典出处核验、梵汉多体音义对照与开放学术检索服务。`;
  }

  if (text.length > DATASET_DESCRIPTION_MAX_LENGTH) {
    text = truncateUtf16Safe(text, DATASET_DESCRIPTION_MAX_LENGTH);
  }

  return text;
}

/**
 * Serializes a JSON-LD object safely for embedding inside `<script type="application/ld+json">`.
 * Escapes `<`, `>`, `&`, U+2028, and U+2029 so `</script>` injection is impossible.
 */
export function serializeJsonLd(obj) {
  return JSON.stringify(obj)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

function cleanArray(arr) {
  if (!Array.isArray(arr)) return [];
  const seen = new Set();
  const out = [];
  for (const item of arr) {
    if (typeof item === 'string') {
      const t = item.trim();
      if (t && !seen.has(t)) {
        seen.add(t);
        out.push(t);
      }
    }
  }
  return out;
}

export function buildOrganizationNode() {
  return {
    '@type': ['Organization', 'ResearchProject'],
    '@id': ORG_ID,
    name: SITE_NAME_FULL,
    alternateName: [SITE_NAME_ZH, SITE_NAME_EN, 'Sarva Dharani Kosa', '梵音寶典'],
    url: `${CANONICAL_ORIGIN}/`,
    logo: {
      '@type': 'ImageObject',
      url: `${CANONICAL_ORIGIN}/icon-512.png`,
      width: 512,
      height: 512,
    },
    image: OG_IMAGE_URL,
    publishingPrinciples: LICENSE_URL,
    description:
      '融合全球 30 大国际佛典数据库与 CBETA 大藏经（5,017 部）的权威梵文陀罗尼全集、多体悉昙音义对照、152,410 条原典验证功德库与 48kHz 古典梵语神经跟诵平台。',
    knowsAbout: [
      'Buddhism',
      'Mahayana Buddhism',
      'Theravada Buddhism',
      'Vajrayana',
      'Sanskrit',
      'Siddham script',
      'Dharani',
      'Buddhist Mantras',
      'CBETA Taisho Tripitaka',
      'Buddhist Philology',
    ],
  };
}

export function buildWebSiteNode() {
  return {
    '@type': 'WebSite',
    '@id': WEBSITE_ID,
    url: `${CANONICAL_ORIGIN}/`,
    name: SITE_NAME_FULL,
    alternateName: [SITE_NAME_ZH, SITE_NAME_EN],
    inLanguage: ['zh-Hans', 'zh-Hant', 'en', 'sa'],
    publisher: { '@id': ORG_ID },
    potentialAction: {
      '@type': 'SearchAction',
      target: {
        '@type': 'EntryPoint',
        urlTemplate: `${CANONICAL_ORIGIN}/?search={search_term_string}`,
      },
      'query-input': 'required name=search_term_string',
    },
  };
}

export function buildBreadcrumbNode(canonicalUrl, breadcrumbs) {
  const items = Array.isArray(breadcrumbs) ? breadcrumbs : [];
  return {
    '@type': 'BreadcrumbList',
    '@id': `${canonicalUrl}#breadcrumb`,
    itemListElement: items.map((item, idx) => ({
      '@type': 'ListItem',
      position: idx + 1,
      name: item.label,
      item: item.href.startsWith('http')
        ? item.href
        : `${CANONICAL_ORIGIN}${item.href.startsWith('/') ? item.href : `/${item.href}`}`,
    })),
  };
}

export function buildFaqPageNode(canonicalUrl, faqs) {
  if (!Array.isArray(faqs) || faqs.length === 0) return null;
  const entities = [];
  for (const f of faqs) {
    if (!f) continue;
    const q = [f.qZh, f.qEn].filter(Boolean).join(' / ');
    const aParts = [f.aZh, f.aEn].filter(Boolean);
    if (f.citationRef) aParts.push(`原典出处 / Citation: ${f.citationRef}`);
    const a = aParts.join('\n\n');
    if (q && a) {
      entities.push({
        '@type': 'Question',
        name: q,
        acceptedAnswer: {
          '@type': 'Answer',
          text: a,
        },
      });
    }
  }
  if (entities.length === 0) return null;
  return {
    '@type': 'FAQPage',
    '@id': `${canonicalUrl}#faq`,
    url: canonicalUrl,
    mainEntity: entities,
  };
}

export function buildHowToNode(canonicalUrl, name, description, steps) {
  if (!Array.isArray(steps) || steps.length === 0) return null;
  const stepNodes = steps
    .filter((s) => s && (s.nameZh || s.nameEn) && (s.textZh || s.textEn))
    .map((s, idx) => ({
      '@type': 'HowToStep',
      position: idx + 1,
      name: [s.nameZh, s.nameEn].filter(Boolean).join(' — '),
      text: [s.textZh, s.textEn].filter(Boolean).join(' '),
    }));
  if (stepNodes.length === 0) return null;
  return {
    '@type': 'HowTo',
    '@id': `${canonicalUrl}#howto`,
    name,
    description,
    step: stepNodes,
  };
}

function wrapGraph(nodes) {
  return {
    '@context': 'https://schema.org',
    '@graph': nodes.filter(Boolean),
  };
}

/**
 * Dhāraṇī detail page JSON-LD (`ScholarlyArticle` + optional `AudioObject` + `HowTo` + `FAQPage`).
 */
export function buildDharaniDetailSchema({
  entry,
  aliasRecord,
  canonicalUrl,
  description,
  meritProfile,
  breadcrumbs,
}) {
  const nodes = [
    buildOrganizationNode(),
    buildWebSiteNode(),
    buildBreadcrumbNode(canonicalUrl, breadcrumbs),
  ];

  const displayTitle =
    aliasRecord?.shortTitleZh ||
    aliasRecord?.titleZh ||
    cleanDharaniDisplayTitle(entry.titleSimp || entry.titleZh) ||
    entry.id;
  const primarySkt = aliasRecord?.titleSkt || entry.titleSkt || '';
  const headline = [displayTitle, primarySkt && !displayTitle.includes(primarySkt) ? primarySkt : '']
    .filter(Boolean)
    .join(' · ');
  const altNames = cleanArray([
    aliasRecord?.titleZh,
    aliasRecord?.titleTrad,
    aliasRecord?.titleEn,
    aliasRecord?.titleSkt,
    aliasRecord?.titleSkt ? stripDiacriticsAscii(aliasRecord.titleSkt) : '',
    entry.titleZh,
    entry.titleSimp,
    entry.titleSkt,
    entry.titleSkt ? stripDiacriticsAscii(entry.titleSkt) : '',
    entry.titleEn,
  ]);
  const keywords = cleanArray([
    ...(aliasRecord?.keywordsZh || []),
    ...(aliasRecord?.keywordsEn || []),
    primarySkt ? stripDiacriticsAscii(primarySkt) : '',
    entry.deity,
    entry.taishoNo,
    entry.cbetaId,
    entry.dbLabel,
    ...(meritProfile?.tags || []),
    '陀罗尼',
    'Dhāraṇī',
    'Sanskrit',
    '悉昙梵字',
  ]);

  const article = {
    '@type': 'ScholarlyArticle',
    '@id': `${canonicalUrl}#article`,
    url: canonicalUrl,
    mainEntityOfPage: { '@type': 'WebPage', '@id': canonicalUrl },
    headline,
    name: headline,
    alternativeHeadline: aliasRecord?.titleEn || entry.titleEn || primarySkt || undefined,
    alternateName: altNames.length > 0 ? altNames : undefined,
    description,
    inLanguage: ['zh-Hans', 'zh-Hant', 'sa', 'en'],
    identifier: cleanArray([entry.id, entry.taishoNo, entry.cbetaId]),
    image: OG_IMAGE_URL,
    publisher: { '@id': ORG_ID },
    author: { '@id': ORG_ID },
    isAccessibleForFree: true,
    license: LICENSE_URL,
    keywords: keywords.length > 0 ? keywords : undefined,
    citation: cleanArray([entry.editionCitation, entry.sutraSource, entry.sourceUrl]),
    sameAs: cleanArray([
      ...(aliasRecord?.sameAs || []),
      entry.sourceUrl && /^https?:\/\//i.test(entry.sourceUrl) ? entry.sourceUrl : '',
    ]),
    isPartOf: {
      '@type': 'DataCatalog',
      name: entry.dbLabel || SITE_NAME_FULL,
      url: entry.dbId
        ? `${CANONICAL_ORIGIN}/databases/${encodePathSegment(entry.dbId)}`
        : `${CANONICAL_ORIGIN}/databases`,
      creator: { '@id': ORG_ID },
      publisher: { '@id': ORG_ID },
      license: resolveDatabaseLicenseUrl({ id: entry.dbId }),
    },
  };

  if (entry.translator) {
    article.translator = {
      '@type': 'Person',
      name: entry.translator,
    };
  }

  if (entry.deity) {
    article.about = {
      '@type': 'Thing',
      name: entry.deity,
    };
  }

  if (entry.chantable === 1) {
    const audioId = `${canonicalUrl}#audio`;
    const audioPageUrl = `${canonicalUrl}#audio-player`;
    article.audio = { '@id': audioId };
    nodes.push({
      '@type': 'AudioObject',
      '@id': audioId,
      name: `${displayTitle} — 48kHz 古典梵语神经语音跟诵 (Classical Sanskrit Neural VITS)`,
      description: `48kHz Classical Sanskrit Neural VITS chanting audio for ${aliasRecord?.titleEn || entry.titleEn || primarySkt || displayTitle} with synchronized Siddhaṃ, Devanāgarī, IAST, and Chinese phonetics.`,
      inLanguage: 'sa',
      url: audioPageUrl,
      isAccessibleForFree: true,
      license: LICENSE_URL,
      creator: { '@id': ORG_ID },
      publisher: { '@id': ORG_ID },
    });
  }

  nodes.push(article);

  if (aliasRecord?.howToSteps?.length) {
    nodes.push(
      buildHowToNode(
        canonicalUrl,
        `${displayTitle} 念诵修持指南 · Recitation Guide`,
        aliasRecord.tldrZh || description,
        aliasRecord.howToSteps
      )
    );
  }

  if (aliasRecord?.faq?.length) {
    nodes.push(buildFaqPageNode(canonicalUrl, aliasRecord.faq));
  }

  return wrapGraph(nodes);
}

/**
 * Dhāraṇī hub JSON-LD (`CollectionPage` + `ItemList`).
 */
export function buildDharaniHubSchema({ canonicalUrl, description, featured, stats, breadcrumbs }) {
  const items = (Array.isArray(featured) ? featured : []).slice(0, 40).map((f, idx) => ({
    '@type': 'ListItem',
    position: idx + 1,
    name: [f.titleZh, f.titleSkt, f.titleEn].filter(Boolean).join(' · '),
    url: `${CANONICAL_ORIGIN}/dharani/${encodePathSegment(f.slug)}`,
  }));

  return wrapGraph([
    buildOrganizationNode(),
    buildWebSiteNode(),
    buildBreadcrumbNode(canonicalUrl, breadcrumbs),
    {
      '@type': 'CollectionPage',
      '@id': `${canonicalUrl}#page`,
      url: canonicalUrl,
      name: `梵文陀罗尼与真言全集目录 · Dhāraṇī & Mantra Index (${stats?.totalDharanis || 14522})`,
      description,
      isPartOf: { '@id': WEBSITE_ID },
      publisher: { '@id': ORG_ID },
      mainEntity: {
        '@type': 'ItemList',
        numberOfItems: stats?.totalDharanis || items.length,
        itemListElement: items,
      },
    },
  ]);
}

/**
 * Sutra detail JSON-LD (`Book` + `ScholarlyArticle`).
 */
export function buildSutraDetailSchema({
  sutra,
  canonicalUrl,
  description,
  meritProfile,
  buleiMeta,
  breadcrumbs,
}) {
  const titleZh = sutra.tS || sutra.t || sutra.id;
  const altNames = cleanArray([sutra.t, sutra.tS, sutra.id]);
  const keywords = cleanArray([
    sutra.id,
    sutra.col,
    buleiMeta?.nameZh,
    buleiMeta?.nameEn,
    ...(sutra.mt || []),
    ...(meritProfile?.tags || []),
    'CBETA',
    '大藏经',
    'Taishō Tripiṭaka',
  ]);

  const work = {
    '@type': ['Book', 'ScholarlyArticle'],
    '@id': `${canonicalUrl}#work`,
    url: canonicalUrl,
    mainEntityOfPage: { '@type': 'WebPage', '@id': canonicalUrl },
    identifier: sutra.id,
    name: `${titleZh}（${sutra.id}）`,
    headline: `${titleZh} — CBETA 大藏经原典、28语白话对照与功德索引`,
    alternateName: altNames.length > 0 ? altNames : undefined,
    description,
    inLanguage: cleanArray(['lzh', 'zh-Hans', 'zh-Hant', 'en', ...(sutra.tr || [])]),
    image: OG_IMAGE_URL,
    isAccessibleForFree: true,
    license: LICENSE_URL,
    publisher: { '@id': ORG_ID },
    isPartOf: {
      '@type': 'CreativeWorkSeries',
      name: buleiMeta
        ? `CBETA 大藏经 · ${buleiMeta.nameZh}`
        : 'CBETA 汉文大藏经全藏 (Chinese Buddhist Electronic Text Association)',
      url: buleiMeta
        ? `${CANONICAL_ORIGIN}/canon/${encodePathSegment(buleiMeta.id)}`
        : `${CANONICAL_ORIGIN}/canon`,
    },
    keywords: keywords.length > 0 ? keywords : undefined,
    citation: `CBETA ${sutra.id}${sutra.vol ? ` (${sutra.vol})` : ''}`,
    sameAs: [`https://cbetaonline.dila.edu.tw/zh/${encodeURIComponent(sutra.id)}`],
  };

  if (sutra.by) {
    work.translator = {
      '@type': 'Person',
      name: sutra.by,
    };
  }

  return wrapGraph([
    buildOrganizationNode(),
    buildWebSiteNode(),
    buildBreadcrumbNode(canonicalUrl, breadcrumbs),
    work,
  ]);
}

/**
 * Sutra hub JSON-LD.
 */
export function buildSutraHubSchema({ canonicalUrl, description, sutras, totalSutras, breadcrumbs }) {
  const items = (Array.isArray(sutras) ? sutras : []).slice(0, 30).map((s, idx) => ({
    '@type': 'ListItem',
    position: idx + 1,
    name: `${s.tS || s.t} (${s.id})`,
    url: `${CANONICAL_ORIGIN}/sutra/${encodePathSegment(s.id)}`,
  }));

  return wrapGraph([
    buildOrganizationNode(),
    buildWebSiteNode(),
    buildBreadcrumbNode(canonicalUrl, breadcrumbs),
    {
      '@type': 'CollectionPage',
      '@id': `${canonicalUrl}#page`,
      url: canonicalUrl,
      name: `CBETA 汉文大藏经全文检索库（${totalSutras || 5017} 部经典）`,
      description,
      isPartOf: { '@id': WEBSITE_ID },
      publisher: { '@id': ORG_ID },
      mainEntity: {
        '@type': 'ItemList',
        numberOfItems: totalSutras || items.length,
        itemListElement: items,
      },
    },
  ]);
}

/**
 * Topic Hub detail JSON-LD (`ScholarlyArticle` + `FAQPage`).
 */
export function buildTopicDetailSchema({ topic, canonicalUrl, breadcrumbs }) {
  const nodes = [
    buildOrganizationNode(),
    buildWebSiteNode(),
    buildBreadcrumbNode(canonicalUrl, breadcrumbs),
    {
      '@type': 'ScholarlyArticle',
      '@id': `${canonicalUrl}#article`,
      url: canonicalUrl,
      mainEntityOfPage: { '@type': 'WebPage', '@id': canonicalUrl },
      headline: `${topic.titleZh} — ${topic.titleEn}`,
      alternativeHeadline: topic.titleTrad || topic.sanskritTerm || undefined,
      alternateName: cleanArray([
        topic.titleTrad,
        topic.titleEn,
        topic.sanskritTerm,
        topic.paliTerm,
        topic.tibetanTerm,
      ]),
      abstract: topic.tldrZh,
      description: `${topic.tldrZh} ${topic.tldrEn || ''}`.trim(),
      inLanguage: ['zh-Hans', 'zh-Hant', 'en', 'sa'],
      image: OG_IMAGE_URL,
      author: { '@id': ORG_ID },
      publisher: { '@id': ORG_ID },
      isAccessibleForFree: true,
      license: LICENSE_URL,
      keywords: cleanArray([...(topic.keywordsZh || []), ...(topic.keywordsEn || [])]),
      sameAs: cleanArray(topic.sameAs),
      isPartOf: {
        '@type': 'CollectionPage',
        url: `${CANONICAL_ORIGIN}/topic`,
        name: '泛佛教权威专题知识库 · Pan-Buddhist Knowledge Hubs',
      },
    },
  ];

  const faqNode = buildFaqPageNode(canonicalUrl, topic.faq);
  if (faqNode) nodes.push(faqNode);

  return wrapGraph(nodes);
}

/**
 * Topic directory hub JSON-LD.
 */
export function buildTopicHubSchema({ canonicalUrl, description, topics, breadcrumbs }) {
  const items = (Array.isArray(topics) ? topics : []).map((t, idx) => ({
    '@type': 'ListItem',
    position: idx + 1,
    name: `${t.titleZh} — ${t.titleEn}`,
    url: `${CANONICAL_ORIGIN}/topic/${encodePathSegment(t.slug)}`,
  }));

  return wrapGraph([
    buildOrganizationNode(),
    buildWebSiteNode(),
    buildBreadcrumbNode(canonicalUrl, breadcrumbs),
    {
      '@type': 'CollectionPage',
      '@id': `${canonicalUrl}#page`,
      url: canonicalUrl,
      name: '泛佛教核心专题知识库 · Pan-Buddhist Topical Authority Hubs',
      description,
      isPartOf: { '@id': WEBSITE_ID },
      publisher: { '@id': ORG_ID },
      mainEntity: {
        '@type': 'ItemList',
        numberOfItems: items.length,
        itemListElement: items,
      },
    },
  ]);
}

/**
 * Glossary term JSON-LD (`DefinedTerm`).
 */
export function buildGlossaryTermSchema({ term, canonicalUrl, description, breadcrumbs }) {
  const altNames = cleanArray([
    term.iast,
    term.siddham,
    term.deva,
    term.zh,
    term.en,
    term.tibetan,
  ]);

  return wrapGraph([
    buildOrganizationNode(),
    buildWebSiteNode(),
    buildBreadcrumbNode(canonicalUrl, breadcrumbs),
    {
      '@type': 'DefinedTerm',
      '@id': `${canonicalUrl}#term`,
      url: canonicalUrl,
      name: [term.iast, term.zh].filter(Boolean).join(' · '),
      alternateName: altNames.length > 0 ? altNames : undefined,
      termCode: term.slug,
      description,
      inDefinedTermSet: {
        '@type': 'DefinedTermSet',
        '@id': `${CANONICAL_ORIGIN}/glossary#termset`,
        name: '梵音宝典梵汉藏英佛学辞典 · Sanskrit-Chinese-Tibetan-English Buddhist Lexicon',
        url: `${CANONICAL_ORIGIN}/glossary`,
        license: LICENSE_URL,
      },
    },
  ]);
}

/**
 * Glossary hub JSON-LD (`DefinedTermSet`).
 */
export function buildGlossaryHubSchema({ canonicalUrl, description, totalTerms, featured, breadcrumbs }) {
  const sampleTerms = (Array.isArray(featured) ? featured : []).slice(0, 35).map((t) => ({
    '@type': 'DefinedTerm',
    name: [t.iast, t.zh].filter(Boolean).join(' · '),
    termCode: t.slug,
    url: `${CANONICAL_ORIGIN}/glossary/${encodePathSegment(t.slug)}`,
    description: t.definition || t.en || t.zh || undefined,
  }));

  return wrapGraph([
    buildOrganizationNode(),
    buildWebSiteNode(),
    buildBreadcrumbNode(canonicalUrl, breadcrumbs),
    {
      '@type': 'DefinedTermSet',
      '@id': `${CANONICAL_ORIGIN}/glossary#termset`,
      url: canonicalUrl,
      name: `梵汉藏英佛学辞典与梵文词根库（${totalTerms || 37062} 词条）`,
      description,
      inLanguage: ['sa', 'zh-Hans', 'zh-Hant', 'bo', 'en'],
      creator: { '@id': ORG_ID },
      publisher: { '@id': ORG_ID },
      license: LICENSE_URL,
      hasDefinedTerm: sampleTerms,
    },
  ]);
}

/**
 * Merits hub & category JSON-LD (`Dataset` / `CollectionPage`).
 */
export function buildMeritsSchema({ category, categories, stats, canonicalUrl, description, breadcrumbs }) {
  const nodes = [
    buildOrganizationNode(),
    buildWebSiteNode(),
    buildBreadcrumbNode(canonicalUrl, breadcrumbs),
  ];

  const parentMeritsDatasetName = 'CBETA 大藏经与陀罗尼原典功德索引库 (MERIT-SPEC v4.0)';
  const parentMeritsDatasetDesc = ensureDatasetDescription(
    `基于 MERIT-SPEC v4.0 原典逐字核验规范构建的佛教功德百科库，收录 ${
      stats?.withMeritsCount || stats?.totalVerifiedMeritTexts || 3969
    } 部 CBETA 经典与陀罗尼中的 ${
      stats?.verifiedQuoteCount || stats?.totalMeritQuotes || 152410
    } 条逐字经证及八大功德分类。`,
    parentMeritsDatasetName
  );

  if (category) {
    const categoryName = `${category.titleZh}（${category.tagZh}）— ${category.titleEn}`;
    nodes.push({
      '@type': 'Dataset',
      '@id': `${canonicalUrl}#dataset`,
      url: canonicalUrl,
      name: categoryName,
      description: ensureDatasetDescription(description, categoryName, parentMeritsDatasetDesc),
      isAccessibleForFree: true,
      license: LICENSE_URL,
      inLanguage: ['lzh', 'zh-Hans', 'zh-Hant', 'en', 'sa'],
      creator: { '@id': ORG_ID },
      publisher: { '@id': ORG_ID },
      measurementTechnique: 'MERIT-SPEC v4.0 verbatim primary-source CBETA verification',
      keywords: [category.tagZh, category.titleZh, category.titleEn, '佛教功德', 'CBETA 原典引用'],
      distribution: {
        '@type': 'DataDownload',
        encodingFormat: 'text/markdown',
        contentUrl: `${canonicalUrl}.md`,
      },
      isPartOf: {
        '@type': 'Dataset',
        '@id': `${CANONICAL_ORIGIN}/merits#dataset`,
        name: parentMeritsDatasetName,
        url: `${CANONICAL_ORIGIN}/merits`,
        description: parentMeritsDatasetDesc,
        creator: { '@id': ORG_ID },
        publisher: { '@id': ORG_ID },
        license: LICENSE_URL,
        isAccessibleForFree: true,
      },
    });
  } else {
    const hubName = 'CBETA 大藏经与陀罗尼原典功德验证索引库 · MERIT-SPEC v4.0 Buddhist Merits Dataset';
    nodes.push({
      '@type': 'Dataset',
      '@id': `${CANONICAL_ORIGIN}/merits#dataset`,
      url: canonicalUrl,
      name: hubName,
      description: ensureDatasetDescription(description, hubName, parentMeritsDatasetDesc),
      isAccessibleForFree: true,
      license: LICENSE_URL,
      inLanguage: ['lzh', 'zh-Hans', 'zh-Hant', 'en', 'sa'],
      creator: { '@id': ORG_ID },
      publisher: { '@id': ORG_ID },
      measurementTechnique: 'MERIT-SPEC v4.0 verbatim primary-source CBETA verification',
      variableMeasured: (categories || []).map((c) => `${c.tagZh} (${c.totalCount || 0})`),
      keywords: ['佛教功德', '消业灭罪', '增长福慧', '息灾护身', 'CBETA', 'MERIT-SPEC v4.0'],
      distribution: [
        {
          '@type': 'DataDownload',
          encodingFormat: 'text/markdown',
          contentUrl: `${CANONICAL_ORIGIN}/merits.md`,
        },
        {
          '@type': 'DataDownload',
          encodingFormat: 'application/json',
          contentUrl: `${CANONICAL_ORIGIN}/api/geo/stats`,
        },
      ],
    });
  }

  return wrapGraph(nodes);
}

/**
 * Canon & Bulei JSON-LD (`CollectionPage` + `ItemList`).
 */
export function buildCanonSchema({ bulei, buleiList, sutras, totalSutras, canonicalUrl, description, breadcrumbs }) {
  const listItems = bulei
    ? (sutras || []).slice(0, 35).map((s, idx) => ({
        '@type': 'ListItem',
        position: idx + 1,
        name: `${s.tS || s.t} (${s.id})`,
        url: `${CANONICAL_ORIGIN}/sutra/${encodePathSegment(s.id)}`,
      }))
    : (buleiList || []).map((b, idx) => ({
        '@type': 'ListItem',
        position: idx + 1,
        name: `${b.nameZh || b.labelZh} — ${b.nameEn || b.id}`,
        url: `${CANONICAL_ORIGIN}/canon/${encodePathSegment(b.id)}`,
      }));

  return wrapGraph([
    buildOrganizationNode(),
    buildWebSiteNode(),
    buildBreadcrumbNode(canonicalUrl, breadcrumbs),
    {
      '@type': 'CollectionPage',
      '@id': `${canonicalUrl}#page`,
      url: canonicalUrl,
      name: bulei
        ? `CBETA 大藏经 · ${bulei.nameZh || bulei.labelZh} (${bulei.nameEn || bulei.id})`
        : `CBETA 汉文大藏经二十一部类总目（${totalSutras || 5017} 部经典）`,
      description,
      isPartOf: { '@id': WEBSITE_ID },
      publisher: { '@id': ORG_ID },
      mainEntity: {
        '@type': 'ItemList',
        numberOfItems: bulei ? totalSutras || listItems.length : listItems.length,
        itemListElement: listItems,
      },
    },
  ]);
}

/**
 * Databases hub & detail JSON-LD (`DataCatalog` / `Dataset`).
 */
export function buildDatabasesSchema({ db, databases, canonicalUrl, description, breadcrumbs }) {
  const nodes = [
    buildOrganizationNode(),
    buildWebSiteNode(),
    buildBreadcrumbNode(canonicalUrl, breadcrumbs),
  ];

  const catalogName = '全球 30 大国际佛典与梵藏写本数据库联盟 · 30 Global Buddhist Manuscript Databases';
  const defaultCatalogDescription =
    '汇聚全球 30 余家国际佛典与梵藏写本权威数据库，整合房山石经、CBETA 大正藏、GRETIL、DSBC、84000、剑桥 CUDL、BDRC 与南传巴利圣典的联合索引。';

  if (db) {
    const dbLicense = resolveDatabaseLicenseUrl(db);
    const dbName = db.nameEn ? `${db.nameZh} — ${db.nameEn}` : `${db.nameZh || db.id}`;
    nodes.push({
      '@type': 'Dataset',
      '@id': `${canonicalUrl}#dataset`,
      url: canonicalUrl,
      identifier: db.id,
      name: dbName,
      description: ensureDatasetDescription(description, dbName, db.focusZh || ''),
      isAccessibleForFree: true,
      license: dbLicense,
      creator: { '@id': ORG_ID },
      publisher: { '@id': ORG_ID },
      distribution: {
        '@type': 'DataDownload',
        encodingFormat: 'text/markdown',
        contentUrl: `${canonicalUrl}.md`,
      },
      includedInDataCatalog: {
        '@type': 'DataCatalog',
        '@id': `${CANONICAL_ORIGIN}/databases#catalog`,
        name: '全球 30 大国际佛典与写本数据库联盟索引',
        url: `${CANONICAL_ORIGIN}/databases`,
        description: defaultCatalogDescription,
        creator: { '@id': ORG_ID },
        publisher: { '@id': ORG_ID },
        license: LICENSE_URL,
      },
      sameAs: db.officialUrl && /^https?:\/\//i.test(db.officialUrl) ? [db.officialUrl] : undefined,
      spatialCoverage: db.region || undefined,
    });
  } else {
    nodes.push({
      '@type': 'DataCatalog',
      '@id': `${CANONICAL_ORIGIN}/databases#catalog`,
      url: canonicalUrl,
      name: catalogName,
      description: ensureDatasetDescription(description, catalogName, defaultCatalogDescription),
      creator: { '@id': ORG_ID },
      publisher: { '@id': ORG_ID },
      license: LICENSE_URL,
      isAccessibleForFree: true,
      dataset: (databases || []).map((d) => {
        const dUrl = `${CANONICAL_ORIGIN}/databases/${encodePathSegment(d.id)}`;
        const dName = d.nameEn ? `${d.nameZh} (${d.nameEn})` : `${d.nameZh || d.id}`;
        const nameLead = d.nameEn ? `${d.nameZh}（${d.nameEn}）` : `${d.nameZh || d.id}`;
        const regionPart = d.region ? ` — ${d.region}` : '';
        const focus = String(d.focusZh || '').trim();
        const focusText = focus ? `${focus}${/[。！？.!?]$/.test(focus) ? '' : '。'}` : '';
        const countNum = Number(d.count) || 0;
        const chantNum = Number(d.chantableCount) || 0;
        const countPart =
          countNum > 0
            ? `在梵音宝典收录 ${countNum.toLocaleString('en-US')} 条佛典文献${
                chantNum > 0 ? `（含 ${chantNum.toLocaleString('en-US')} 条可跟诵陀罗尼）` : ''
              }。`
            : '已接入梵音宝典开放学术佛典与写本联合索引。';
        const rawDatasetDesc = `${nameLead}${regionPart}：${focusText}${countPart}`;
        return {
          '@type': 'Dataset',
          '@id': `${dUrl}#dataset`,
          identifier: d.id,
          name: dName,
          url: dUrl,
          description: ensureDatasetDescription(rawDatasetDesc, dName),
          creator: { '@id': ORG_ID },
          publisher: { '@id': ORG_ID },
          license: resolveDatabaseLicenseUrl(d),
          isAccessibleForFree: true,
          ...(d.officialUrl && /^https?:\/\//i.test(d.officialUrl) ? { sameAs: [d.officialUrl] } : {}),
          ...(d.region ? { spatialCoverage: d.region } : {}),
        };
      }),
    });
  }

  return wrapGraph(nodes);
}

/**
 * Static informational pages (`/ai`, `/phonetics`, `/faq`, `/about`) JSON-LD.
 */
export function buildStaticPageSchema({ slug, page, faqs, canonicalUrl, description, breadcrumbs }) {
  const pageType = slug === 'about' ? 'AboutPage' : 'WebPage';
  const nodes = [
    buildOrganizationNode(),
    buildWebSiteNode(),
    buildBreadcrumbNode(canonicalUrl, breadcrumbs),
    {
      '@type': pageType,
      '@id': `${canonicalUrl}#page`,
      url: canonicalUrl,
      name: [page?.titleZh, page?.titleEn].filter(Boolean).join(' — '),
      description,
      inLanguage: ['zh-Hans', 'zh-Hant', 'en', 'sa'],
      isPartOf: { '@id': WEBSITE_ID },
      publisher: { '@id': ORG_ID },
      about: { '@id': ORG_ID },
    },
  ];

  const allFaqs = slug === 'faq' ? faqs || page?.faq || [] : page?.faq || [];
  const faqNode = buildFaqPageNode(canonicalUrl, allFaqs);
  if (faqNode) nodes.push(faqNode);

  return wrapGraph(nodes);
}
