/**
 * Cloudflare Pages Edge SSR Function: /topic & /topic/:slug (+ .md / Accept: text/markdown)
 *
 * Renders the 36 Pan-Buddhist Topical Authority Hubs from `/seo/topics.json.gz`,
 * cross-linked with CBETA sutras, flagship dhāraṇīs, glossary terms, and merit categories.
 */

import {
  CANONICAL_ORIGIN,
  TOPIC_GROUP_META,
  buildCanonicalUrl,
  buildHtmlResponse,
  buildMarkdownResponse,
  buildMarkdownUrl,
  encodePathSegment,
  guardReadOnlyMethod,
  loadCanonCatalog,
  loadDharaniAliases,
  loadMeritsCategories,
  loadTopics,
  maybeRedirectCanonical,
  parseRouteRequest,
} from '../../edge-lib/seoAssets.js';
import {
  buildTopicDetailSchema,
  buildTopicHubSchema,
} from '../../edge-lib/schemaOrg.js';
import {
  dharaniHref,
  escapeAttr,
  escapeHtml,
  renderComparisonTable,
  renderFaqSection,
  renderHtmlDocument,
  renderNotFoundHtml,
  renderSpaCta,
  renderTldrBox,
  safeHref,
} from '../../edge-lib/htmlTemplate.js';
import {
  renderNotFoundMarkdown,
  renderTopicDetailMarkdown,
  renderTopicHubMarkdown,
} from '../../edge-lib/markdownTemplate.js';

async function renderTopicHub(context, route) {
  const { topics } = await loadTopics(context);
  const canonicalUrl = buildCanonicalUrl('/topic');
  const markdownUrl = buildMarkdownUrl('/topic');

  if (route.wantsMarkdown) {
    const md = renderTopicHubMarkdown({ canonicalUrl, topics });
    return buildMarkdownResponse(md, { canonicalUrl, method: route.method });
  }

  const description = `泛佛教权威专题知识库（共 ${topics.length || 36} 大核心专题）：系统涵盖四圣谛八正道、缘起性空、心经、金刚经、法华经、华严经、净土三经、大悲咒、楞严咒、十小咒、禅宗天台密教南传、悉昙梵音与佛教原典功德体系。`;
  const breadcrumbs = [
    { label: '首页', href: '/' },
    { label: '泛佛教专题知识库', href: '/topic' },
  ];

  const sectionsHtml = Object.entries(TOPIC_GROUP_META)
    .map(([groupKey, meta]) => {
      const list = topics.filter((t) => t.group === groupKey);
      if (list.length === 0) return '';
      const cards = list
        .map(
          (t) => `<a class="card" href="/topic/${escapeAttr(encodePathSegment(t.slug))}">
  <div class="card-title">${escapeHtml(t.titleZh)}</div>
  <div class="card-sub">${escapeHtml([t.titleEn, t.sanskritTerm].filter(Boolean).join(' · '))}</div>
  <p class="card-desc">${escapeHtml((t.tldrZh || '').slice(0, 108))}</p>
</a>`
        )
        .join('\n');
      return `<section aria-labelledby="grp-${escapeAttr(groupKey)}">
  <h2 id="grp-${escapeAttr(groupKey)}">${escapeHtml(meta.zh)} · ${escapeHtml(meta.en)} (${list.length})</h2>
  <div class="card-grid">${cards}</div>
</section>`;
    })
    .join('\n');

  const bodyHtml = `<article class="scholarly-doc">
  <div class="doc-kicker">
    <span class="badge badge-accent">${topics.length || 36} 大泛佛教权威专题</span>
    <span class="badge badge-gold">汉传 · 藏传 · 南传 · 梵文原典双语对照</span>
  </div>
  <h1>泛佛教核心专题知识库</h1>
  <p class="subtitle">Pan-Buddhist Scholarly Authority Hubs — Philosophy, Sutras, Dhāraṇīs, Traditions &amp; Practice</p>
  ${renderTldrBox({
    zh: '本专题库围绕佛教核心义理、大乘根本经典、重要陀罗尼与本尊、主要宗派与藏经文献、以及悉昙梵音修持功德五大支柱，构建 36 篇原典实证型双语权威知识页，全面贯通 CBETA 大藏经、14,522 条梵文陀罗尼与 152,410 条功德经证。',
    en: '36 peer-grade bilingual Pan-Buddhist pillar guides spanning Buddhist philosophy, core Mahāyāna and Theravāda scriptures, major dhāraṇīs and deities, canonical traditions, Sanskrit Siddhaṃ phonetics, and MERIT-SPEC v4.0 primary-source merits.',
    citations: ['五大知识支柱 · 36 篇深度双语综述', '原典联动：CBETA 5,017 经 + 30 国际佛典库'],
  })}
  ${renderSpaCta({
    href: '/?tab=buddhist-ai',
    label: '▶ 在交互式阅读器中打开（48kHz 梵音跟诵 / 28语对照 / AI 问答）',
    secondaryLinks: [
      { label: '浏览陀罗尼全集', href: '/dharani' },
      { label: '浏览 CBETA 大藏经', href: '/sutra' },
      { label: '查看佛学常见问题', href: '/faq' },
    ],
  })}
  ${sectionsHtml}
</article>`;

  const html = renderHtmlDocument({
    title: '泛佛教核心专题知识库（36 大专题）· Pan-Buddhist Knowledge Hubs',
    description,
    keywords: '佛教知识,佛学专题,心经,金刚经,法华经,大悲咒,楞严咒,缘起性空,唯识,净土,禅宗,密教,南传佛教',
    canonicalUrl,
    markdownUrl,
    ogType: 'website',
    breadcrumbs,
    jsonLd: buildTopicHubSchema({ canonicalUrl, description, topics, breadcrumbs }),
    bodyHtml,
  });

  return buildHtmlResponse(html, { canonicalUrl, markdownUrl, method: route.method });
}

export async function onRequest(context) {
  const methodResp = guardReadOnlyMethod(context.request);
  if (methodResp) return methodResp;
  const redirectResp = maybeRedirectCanonical(context.request);
  if (redirectResp) return redirectResp;

  try {
    const route = parseRouteRequest(context, '/topic');
    if (route.isIndex) {
      return await renderTopicHub(context, route);
    }

    const fallbackCanonical = buildCanonicalUrl(`/topic/${encodePathSegment(route.slug)}`);
    const fallbackMd = buildMarkdownUrl(`/topic/${encodePathSegment(route.slug)}`);

    const { topics } = await loadTopics(context);
    const slugLower = route.slug.toLowerCase();
    const topic = topics.find((t) => t.slug === route.slug || t.slug.toLowerCase() === slugLower);

    if (!topic) {
      const msg = `未找到编号为「${route.slug}」的泛佛教专题。请返回专题总目浏览全部 ${topics.length || 36} 篇权威专题。`;
      return route.wantsMarkdown
        ? buildMarkdownResponse(
            renderNotFoundMarkdown({
              title: `未找到佛学专题：${route.slug} (404)`,
              message: msg,
              canonicalUrl: fallbackCanonical,
            }),
            { canonicalUrl: fallbackCanonical, status: 404, noindex: true, method: route.method }
          )
        : buildHtmlResponse(
            renderNotFoundHtml({
              title: `未找到佛学专题：${route.slug}`,
              message: msg,
              canonicalUrl: fallbackCanonical,
              markdownUrl: fallbackMd,
              breadcrumbs: [
                { label: '首页', href: '/' },
                { label: '佛学专题', href: '/topic' },
                { label: '未找到 (404)', href: fallbackCanonical },
              ],
            }),
            { canonicalUrl: fallbackCanonical, markdownUrl: fallbackMd, status: 404, noindex: true, method: route.method }
          );
    }

    const canonicalPath = `/topic/${encodePathSegment(topic.slug)}`;
    const canonicalUrl = buildCanonicalUrl(canonicalPath);
    const markdownUrl = buildMarkdownUrl(canonicalPath);

    // Resolve cross-links cleanly
    const [catalog, aliases, meritsData] = await Promise.all([
      loadCanonCatalog(context),
      loadDharaniAliases(context),
      loadMeritsCategories(context),
    ]);

    const sutraMap = new Map(catalog.map((s) => [s.id, s]));
    const relatedSutras = (Array.isArray(topic.relatedSutraIds) ? topic.relatedSutraIds : []).map(
      (id) => sutraMap.get(id) || { id, t: id, tS: id }
    );

    const featuredDhMap = new Map((aliases?.featured || []).map((f) => [f.slug, f]));
    const relatedDharanis = (Array.isArray(topic.relatedDharaniSlugs) ? topic.relatedDharaniSlugs : []).map(
      (slug) => featuredDhMap.get(slug) || { slug, titleZh: slug }
    );

    const meritCatMap = new Map((meritsData?.categories || []).map((c) => [c.slug, c]));
    const relatedMerits = (Array.isArray(topic.relatedMeritSlugs) ? topic.relatedMeritSlugs : [])
      .map((slug) => meritCatMap.get(slug))
      .filter(Boolean);

    if (route.wantsMarkdown) {
      const md = renderTopicDetailMarkdown({
        topic,
        canonicalUrl,
        relatedSutras,
        relatedDharanis,
        relatedMerits,
      });
      return buildMarkdownResponse(md, { canonicalUrl, method: route.method });
    }

    const groupInfo = TOPIC_GROUP_META[topic.group] || { zh: topic.group, en: topic.group };
    const description = `${topic.tldrZh} ${topic.tldrEn || ''}`.trim().slice(0, 315);
    const keywords = [...(topic.keywordsZh || []), ...(topic.keywordsEn || [])].slice(0, 16).join(',');

    const breadcrumbs = [
      { label: '首页', href: '/' },
      { label: '佛学专题', href: '/topic' },
      { label: topic.titleZh, href: canonicalPath },
    ];

    const keyPointsHtml =
      Array.isArray(topic.keyPointsZh) && topic.keyPointsZh.length > 0
        ? `<section aria-labelledby="kp-heading">
  <h2 id="kp-heading">核心义理与实修要点 · Key Takeaways</h2>
  <ul>${topic.keyPointsZh
    .map((p, i) => {
      const en = topic.keyPointsEn?.[i];
      return `<li><strong>${escapeHtml(p)}</strong>${en ? `<div style="color:var(--muted);font-size:.9rem">${escapeHtml(en)}</div>` : ''}</li>`;
    })
    .join('')}</ul>
</section>`
        : '';

    const relatedSutrasHtml =
      relatedSutras.length > 0
        ? `<section aria-labelledby="rel-sutra-heading">
  <h2 id="rel-sutra-heading">关联 CBETA 原典大藏经 · Primary CBETA Sutras</h2>
  <div class="card-grid">${relatedSutras
    .map(
      (s) => `<a class="card" href="/sutra/${escapeAttr(encodePathSegment(s.id))}">
    <div class="card-title">${escapeHtml(s.tS || s.t || s.id)}</div>
    <div class="card-sub mono">${escapeHtml([s.id, s.by].filter(Boolean).join(' · '))}</div>
  </a>`
    )
    .join('')}</div>
</section>`
        : '';

    const relatedDhHtml =
      relatedDharanis.length > 0
        ? `<section aria-labelledby="rel-dh-heading">
  <h2 id="rel-dh-heading">关联陀罗尼与真言 · Related Dhāraṇīs &amp; Mantras</h2>
  <div class="card-grid">${relatedDharanis
    .map(
      (d) => `<a class="card" href="${escapeAttr(dharaniHref(d.slug))}">
    <div class="card-title">${escapeHtml(d.titleZh || d.slug)}</div>
    <div class="card-sub iast">${escapeHtml([d.titleSkt, d.taishoNo].filter(Boolean).join(' · '))}</div>
  </a>`
    )
    .join('')}</div>
</section>`
        : '';

    const glossaryTerms = Array.isArray(topic.relatedGlossaryTerms) ? topic.relatedGlossaryTerms : [];
    const glossaryHtml =
      glossaryTerms.length > 0
        ? `<section aria-labelledby="rel-gl-heading">
  <h2 id="rel-gl-heading">核心梵汉佛学名相 · Related Glossary Terms</h2>
  <ul class="pill-list">${glossaryTerms
    .map(
      (term) =>
        `<li><a class="iast" href="/glossary/${escapeAttr(encodePathSegment(term.toLowerCase()))}">${escapeHtml(term)}</a></li>`
    )
    .join('')}</ul>
</section>`
        : '';

    const meritsHtml =
      relatedMerits.length > 0
        ? `<section aria-labelledby="rel-merit-heading">
  <h2 id="rel-merit-heading">关联原典功德分类 · Related Merit Categories</h2>
  <ul class="pill-list">${relatedMerits
    .map(
      (m) =>
        `<li><a href="/merits/${escapeAttr(encodePathSegment(m.slug))}">${escapeHtml(m.titleZh)}（${escapeHtml(m.tagZh)}）</a></li>`
    )
    .join('')}</ul>
</section>`
        : '';

    const sameAsLinks = (Array.isArray(topic.sameAs) ? topic.sameAs : []).filter((u) => /^https?:\/\//i.test(u));
    const sameAsHtml =
      sameAsLinks.length > 0
        ? `<section aria-labelledby="auth-refs">
  <h2 id="auth-refs">国际学术权威标识 · External Authority References</h2>
  <ul class="pill-list">${sameAsLinks
    .map(
      (u) =>
        `<li><a href="${escapeAttr(safeHref(u))}" target="_blank" rel="noopener noreferrer">${escapeHtml(u)}</a></li>`
    )
    .join('')}</ul>
</section>`
        : '';

    const siblingTopics = topics.filter((t) => t.group === topic.group && t.slug !== topic.slug).slice(0, 6);
    const siblingsHtml =
      siblingTopics.length > 0
        ? `<section aria-labelledby="sib-topics">
  <h2 id="sib-topics">同系列专题延伸阅读 · Related Pillar Topics</h2>
  <ul class="pill-list">${siblingTopics
    .map(
      (st) =>
        `<li><a href="/topic/${escapeAttr(encodePathSegment(st.slug))}">${escapeHtml(st.titleZh)}</a></li>`
    )
    .join('')}</ul>
</section>`
        : '';

    const termBadges = [
      { text: groupInfo.zh, cls: 'badge-accent' },
      topic.sanskritTerm ? { text: `梵: ${topic.sanskritTerm}`, cls: 'badge-gold' } : null,
      topic.paliTerm ? { text: `巴: ${topic.paliTerm}`, cls: '' } : null,
      topic.tibetanTerm ? { text: `藏: ${topic.tibetanTerm}`, cls: '' } : null,
    ].filter(Boolean);

    const bodyHtml = `<article class="scholarly-doc">
  <div class="doc-kicker">${termBadges
    .map((b) => `<span class="badge ${escapeAttr(b.cls)}">${escapeHtml(b.text)}</span>`)
    .join('')}</div>
  <h1>${escapeHtml(topic.titleZh)}${topic.titleTrad && topic.titleTrad !== topic.titleZh ? ` <span style="font-weight:400;font-size:.7em;color:var(--muted)">(${escapeHtml(topic.titleTrad)})</span>` : ''}</h1>
  <p class="subtitle">${escapeHtml(topic.titleEn || '')}</p>
  ${renderTldrBox({
    zh: topic.tldrZh,
    en: topic.tldrEn,
    citations: [
      `专题分类：${groupInfo.zh} (${groupInfo.en})`,
      topic.sanskritTerm ? `Sanskrit: ${topic.sanskritTerm}` : '',
      `Canonical: ${canonicalUrl}`,
    ],
  })}
  ${renderSpaCta({
    href: `/?search=${encodeURIComponent(topic.titleZh)}`,
    label: '▶ 在交互式阅读器中打开（48kHz 梵音跟诵 / 28语对照 / AI 问答）',
    secondaryLinks: [
      { label: `🤖 就「${topic.titleZh}」咨询开源佛学 AI`, href: `/?tab=buddhist-ai&ai=${encodeURIComponent(`请系统讲解「${topic.titleZh}」的佛教原典出处与核心义理`)}` },
      { label: '📚 返回 36 泛佛教专题总目', href: '/topic' },
    ],
  })}
  <section aria-labelledby="overview-heading">
    <h2 id="overview-heading">原典学术综述 · Scholarly Overview</h2>
    <p>${escapeHtml(topic.overviewZh || '')}</p>
    ${topic.overviewEn ? `<p style="color:var(--muted)">${escapeHtml(topic.overviewEn)}</p>` : ''}
  </section>
  ${keyPointsHtml}
  ${renderComparisonTable(topic.comparisonRows)}
  ${relatedSutrasHtml}
  ${relatedDhHtml}
  ${glossaryHtml}
  ${meritsHtml}
  ${renderFaqSection(topic.faq)}
  ${sameAsHtml}
  ${siblingsHtml}
</article>`;

    const jsonLd = buildTopicDetailSchema({ topic, canonicalUrl, breadcrumbs });

    const html = renderHtmlDocument({
      title: `${topic.titleZh} — ${topic.titleEn}`,
      description,
      keywords,
      canonicalUrl,
      markdownUrl,
      ogType: 'article',
      breadcrumbs,
      jsonLd,
      bodyHtml,
    });

    return buildHtmlResponse(html, { canonicalUrl, markdownUrl, method: route.method });
  } catch (err) {
    console.error('[SSR 500]', 'functions/topic/[[path]].js', context?.request?.url || '', err?.stack || String(err));
    const safeCanonical = `${CANONICAL_ORIGIN}/topic`;
    return buildHtmlResponse(
      renderNotFoundHtml({
        title: '佛学专题暂时无法加载',
        message: '加载专题数据时发生临时错误，请返回专题总目重试。',
        canonicalUrl: safeCanonical,
      }),
      { canonicalUrl: safeCanonical, status: 500, noindex: true }
    );
  }
}

export const onRequestGet = onRequest;
export const onRequestHead = onRequest;
