/**
 * Cloudflare Pages Edge SSR Function: /merits & /merits/:category (+ .md / Accept: text/markdown)
 *
 * Showcases the MERIT-SPEC v4.0 verified Buddhist Merits Encyclopedia
 * (152,410 verbatim CBETA quotes across 3,969 texts and 8 canonical merit categories).
 */

import {
  CANONICAL_ORIGIN,
  MERIT_OBJECT_LABELS,
  buildCanonicalUrl,
  buildHtmlResponse,
  buildMarkdownResponse,
  buildMarkdownUrl,
  encodePathSegment,
  guardReadOnlyMethod,
  loadMeritProfile,
  loadMeritsCategories,
  maybeRedirectCanonical,
  parseRouteRequest,
} from '../../edge-lib/seoAssets.js';
import { buildMeritsSchema } from '../../edge-lib/schemaOrg.js';
import {
  dharaniHref,
  escapeAttr,
  escapeHtml,
  formatNumber,
  renderHtmlDocument,
  renderNotFoundHtml,
  renderSpaCta,
  renderTldrBox,
} from '../../edge-lib/htmlTemplate.js';
import {
  renderMeritsCategoryMarkdown,
  renderMeritsHubMarkdown,
  renderNotFoundMarkdown,
} from '../../edge-lib/markdownTemplate.js';

async function renderMeritsHub(context, route, meritsData) {
  const categories = meritsData.categories || [];
  const stats = meritsData.stats || {};
  const targetObjects = meritsData.targetObjects || {};
  const canonicalUrl = buildCanonicalUrl('/merits');
  const markdownUrl = buildMarkdownUrl('/merits');

  if (route.wantsMarkdown) {
    const md = renderMeritsHubMarkdown({ canonicalUrl, categories, stats });
    return buildMarkdownResponse(md, { canonicalUrl, method: route.method });
  }

  const totalQuotes = stats.verifiedQuoteCount || stats.totalMeritQuotes || 152410;
  const verifiedTexts = stats.withMeritsCount || stats.totalVerifiedMeritTexts || 3969;
  const description = `基于 MERIT-SPEC v4.0 原典逐字核验规范构建的佛教功德百科库，收录 ${formatNumber(verifiedTexts)} 部 CBETA 经典与陀罗尼的 ${formatNumber(totalQuotes)} 条逐字经证，涵盖消业灭罪、增长福慧、开智证悟、满愿成就、息灾护身、超度往生、伏魔除障与延寿愈病八大分类。`;

  const breadcrumbs = [
    { label: '首页', href: '/' },
    { label: '原典功德百科', href: '/merits' },
  ];

  const objEntries = Object.entries(targetObjects);
  const objHtml =
    objEntries.length > 0
      ? `<section aria-labelledby="obj-heading">
  <h2 id="obj-heading">六大功德归属对象消歧 · 6 Merit Target Objects (MERIT-SPEC v4.0)</h2>
  <div class="stat-strip">${objEntries
    .map(
      ([k, cnt]) =>
        `<div class="stat-box"><span class="stat-num">${escapeHtml(formatNumber(cnt))}</span><span class="stat-lbl">${escapeHtml(MERIT_OBJECT_LABELS[k] || k)}</span></div>`
    )
    .join('')}</div>
</section>`
      : '';

  const catCards = categories
    .map(
      (c) => `<a class="card" href="/merits/${escapeAttr(encodePathSegment(c.slug))}">
  <div class="card-title">${escapeHtml(c.titleZh)} <span class="badge badge-gold">${escapeHtml(c.tagZh)}</span></div>
  <div class="card-sub">${escapeHtml(c.titleEn || '')} · ${formatNumber(c.totalCount || 0)} 部典籍</div>
  <p class="card-desc">${escapeHtml((c.summaryZh || '').slice(0, 108))}</p>
</a>`
    )
    .join('\n');

  const bodyHtml = `<article class="scholarly-doc">
  <div class="doc-kicker">
    <span class="badge badge-accent">MERIT-SPEC v4.0 原典实证</span>
    <span class="badge badge-gold">${escapeHtml(formatNumber(totalQuotes))} 条逐字核验经证</span>
  </div>
  <h1>佛教经咒原典功德百科索引库</h1>
  <p class="subtitle">MERIT-SPEC v4.0 Verified Buddhist Merits Encyclopedia — 152,410 Verbatim CBETA Quotes</p>
  ${renderTldrBox({
    zh: `每一条功德条目均严格对照 CBETA 汉文大藏经与国际梵本原典逐字核验（MERIT-SPEC v4.0），精准区分经典功德、陀罗尼真言、佛菩萨名号、修持供养、塔像舍利与正法通义六大对象，杜绝伪经与无据臆测。`,
    en: `Every merit claim is verbatim-verified against primary CBETA Buddhist canon sources under MERIT-SPEC v4.0 (${formatNumber(totalQuotes)} verified quotes across ${formatNumber(verifiedTexts)} texts), disambiguating 6 target objects across 8 canonical merit categories.`,
    citations: [`核验经证：${formatNumber(totalQuotes)} 条`, `覆盖典籍：${formatNumber(verifiedTexts)} 部`],
  })}
  ${renderSpaCta({
    href: '/?tab=canon-library',
    label: '▶ 在交互式阅读器中按功德标签筛选全藏经与陀罗尼',
    secondaryLinks: [
      { label: '阅读佛教功德百科总论专题', href: '/topic/buddhist-merits-encyclopedia' },
      { label: '浏览 CBETA 5,017 部藏经', href: '/sutra' },
    ],
  })}
  <h2>八大核心功德分类 · 8 Canonical Merit Categories</h2>
  <div class="card-grid">${catCards}</div>
  ${objHtml}
</article>`;

  const html = renderHtmlDocument({
    title: '佛教原典功德百科索引库 · MERIT-SPEC v4.0 Buddhist Merits',
    description,
    keywords: '佛教功德,消业灭罪,增长福慧,开智证悟,满愿成就,息灾护身,超度往生,伏魔除障,延寿愈病,CBETA原典经证',
    canonicalUrl,
    markdownUrl,
    ogType: 'website',
    breadcrumbs,
    jsonLd: buildMeritsSchema({ categories, stats, canonicalUrl, description, breadcrumbs }),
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
    const route = parseRouteRequest(context, '/merits');
    const meritsData = await loadMeritsCategories(context);
    const categories = meritsData.categories || [];

    if (route.isIndex) {
      return await renderMeritsHub(context, route, meritsData);
    }

    const fallbackCanonical = buildCanonicalUrl(`/merits/${encodePathSegment(route.slug)}`);
    const fallbackMd = buildMarkdownUrl(`/merits/${encodePathSegment(route.slug)}`);

    const lower = route.slug.toLowerCase();
    const category = categories.find(
      (c) => c.slug === route.slug || c.slug.toLowerCase() === lower || c.tagZh === route.slug
    );

    if (!category) {
      const msg = `未找到编号为「${route.slug}」的功德分类。当前支持八大标准原典功德分类，请返回功德百科总目查看。`;
      return route.wantsMarkdown
        ? buildMarkdownResponse(
            renderNotFoundMarkdown({
              title: `未找到功德分类：${route.slug} (404)`,
              message: msg,
              canonicalUrl: fallbackCanonical,
            }),
            { canonicalUrl: fallbackCanonical, status: 404, noindex: true, method: route.method }
          )
        : buildHtmlResponse(
            renderNotFoundHtml({
              title: `未找到功德分类：${route.slug}`,
              message: msg,
              canonicalUrl: fallbackCanonical,
              markdownUrl: fallbackMd,
              breadcrumbs: [
                { label: '首页', href: '/' },
                { label: '原典功德库', href: '/merits' },
                { label: '未找到 (404)', href: fallbackCanonical },
              ],
            }),
            { canonicalUrl: fallbackCanonical, markdownUrl: fallbackMd, status: 404, noindex: true, method: route.method }
          );
    }

    const canonicalPath = `/merits/${encodePathSegment(category.slug)}`;
    const canonicalUrl = buildCanonicalUrl(canonicalPath);
    const markdownUrl = buildMarkdownUrl(canonicalPath);

    // Enrich with live verbatim CBETA quotes from top 3 sutras (bounded to 3 bucket fetches)
    const topSutras = Array.isArray(category.topSutras) ? category.topSutras : [];
    const topDharanis = Array.isArray(category.topDharanis) ? category.topDharanis : [];
    const sampleProfiles = await Promise.all(
      topSutras.slice(0, 3).map(async (s) => ({
        sutra: s,
        profile: await loadMeritProfile(context, `canon:${s.id}`),
      }))
    );

    const sampleQuotes = [];
    for (const { sutra, profile } of sampleProfiles) {
      if (!profile || !Array.isArray(profile.evidenceQuotes)) continue;
      for (const q of profile.evidenceQuotes.slice(0, 2)) {
        if (q && q.quote) {
          sampleQuotes.push({
            sutraId: sutra.id,
            sutraTitle: sutra.titleZh || sutra.id,
            quote: q.quote,
            sourceRef: q.sourceRef || `CBETA ${sutra.id}`,
            targetObject: q.targetObject,
          });
        }
      }
    }

    if (route.wantsMarkdown) {
      const md = renderMeritsCategoryMarkdown({ category, canonicalUrl, sampleQuotes });
      return buildMarkdownResponse(md, { canonicalUrl, method: route.method });
    }

    const description = `${category.titleZh}（${category.tagZh}）— 收录 ${formatNumber(category.totalCount || 0)} 部 CBETA 经典与陀罗尼的 MERIT-SPEC v4.0 原典逐字核验功德经证。${category.summaryZh || ''}`.slice(0, 315);

    const breadcrumbs = [
      { label: '首页', href: '/' },
      { label: '原典功德库', href: '/merits' },
      { label: `${category.titleZh}（${category.tagZh}）`, href: canonicalPath },
    ];

    const quotesHtml =
      sampleQuotes.length > 0
        ? `<section aria-labelledby="sample-quotes">
  <h2 id="sample-quotes">代表性 CBETA 原典逐字核验经证 · Sample Verbatim Quotes</h2>
  ${sampleQuotes
    .map(
      (q) => `<div class="quote-card">
    <blockquote>「${escapeHtml(q.quote)}」</blockquote>
    <div class="quote-meta">
      <span class="badge badge-gold">✓ MERIT-SPEC v4.0 Verified</span>
      <a href="/sutra/${escapeAttr(encodePathSegment(q.sutraId))}">${escapeHtml(q.sutraTitle)} (${escapeHtml(q.sutraId)})</a>
      ${q.sourceRef ? `<span>${escapeHtml(q.sourceRef)}</span>` : ''}
    </div>
  </div>`
    )
    .join('\n')}
</section>`
        : '';

    const sutrasTable =
      topSutras.length > 0
        ? `<section aria-labelledby="top-sutras">
  <h2 id="top-sutras">核心大藏经原典推荐 · Top Verified CBETA Sutras (${topSutras.length})</h2>
  <div class="table-wrap">
    <table>
      <thead><tr><th>CBETA ID</th><th>经名</th><th>译者/作者</th><th>核验经证</th><th>功德综述</th></tr></thead>
      <tbody>${topSutras
        .map(
          (s) => `<tr>
        <td class="mono"><a href="/sutra/${escapeAttr(encodePathSegment(s.id))}">${escapeHtml(s.id)}</a></td>
        <td><a href="/sutra/${escapeAttr(encodePathSegment(s.id))}"><strong>${escapeHtml(s.titleZh || s.id)}</strong></a></td>
        <td>${escapeHtml(s.byline || '—')}</td>
        <td class="mono">${formatNumber(s.quoteCount || 0)}</td>
        <td>${escapeHtml(s.summaryZh || '—')}</td>
      </tr>`
        )
        .join('')}</tbody>
    </table>
  </div>
</section>`
        : '';

    const dhTable =
      topDharanis.length > 0
        ? `<section aria-labelledby="top-dh">
  <h2 id="top-dh">核心陀罗尼与真言推荐 · Top Verified Dhāraṇīs (${topDharanis.length})</h2>
  <div class="table-wrap">
    <table>
      <thead><tr><th>经咒名称</th><th>梵文 IAST</th><th>核验经证</th><th>功德综述</th></tr></thead>
      <tbody>${topDharanis
        .map(
          (d) => `<tr>
        <td><a href="${escapeAttr(dharaniHref(d.slug || d.id))}"><strong>${escapeHtml(d.titleZh || d.id)}</strong></a></td>
        <td class="iast">${escapeHtml(d.titleSkt || '—')}</td>
        <td class="mono">${formatNumber(d.quoteCount || 0)}</td>
        <td>${escapeHtml(d.summaryZh || '—')}</td>
      </tr>`
        )
        .join('')}</tbody>
    </table>
  </div>
</section>`
        : '';

    const siblingLinks = categories
      .filter((c) => c.slug !== category.slug)
      .map(
        (c) =>
          `<li><a href="/merits/${escapeAttr(encodePathSegment(c.slug))}">${escapeHtml(c.titleZh)}（${escapeHtml(c.tagZh)}）</a></li>`
      )
      .join('');

    const bodyHtml = `<article class="scholarly-doc">
  <div class="doc-kicker">
    <span class="badge badge-accent">${escapeHtml(category.tagZh)}</span>
    <span class="badge badge-gold">${escapeHtml(formatNumber(category.totalCount || 0))} 部原典收录 · MERIT-SPEC v4.0</span>
  </div>
  <h1>${escapeHtml(category.titleZh)}（${escapeHtml(category.tagZh)}）</h1>
  <p class="subtitle">${escapeHtml(category.titleEn || '')}</p>
  ${renderTldrBox({
    zh: category.summaryZh,
    en: category.summaryEn,
    citations: [`功德标签：${category.tagZh}`, `核验典籍数：${formatNumber(category.totalCount || 0)}`, `Canonical: ${canonicalUrl}`],
  })}
  ${renderSpaCta({
    href: `/?tab=canon-library&merit=${encodeURIComponent(category.tagZh)}`,
    label: `▶ 在交互式阅读器中筛选全部「${category.tagZh}」原典与真言`,
    secondaryLinks: [
      { label: '返回八大功德总目', href: '/merits' },
      { label: '就本功德向佛学 AI 提问', href: `/?tab=buddhist-ai&ai=${encodeURIComponent(`佛经中关于「${category.tagZh}」有哪些最具代表性的经典与陀罗尼原典依据？`)}` },
    ],
  })}
  ${quotesHtml}
  ${sutrasTable}
  ${dhTable}
  ${siblingLinks ? `<section aria-labelledby="other-merits"><h2 id="other-merits">其他七大功德分类</h2><ul class="pill-list">${siblingLinks}</ul></section>` : ''}
</article>`;

    const html = renderHtmlDocument({
      title: `${category.titleZh}（${category.tagZh}）— 佛教原典功德索引`,
      description,
      keywords: [category.tagZh, category.titleZh, category.titleEn, '佛教功德', 'CBETA原典', '陀罗尼功德'].filter(Boolean).join(','),
      canonicalUrl,
      markdownUrl,
      ogType: 'article',
      breadcrumbs,
      jsonLd: buildMeritsSchema({ category, categories, stats: meritsData.stats, canonicalUrl, description, breadcrumbs }),
      bodyHtml,
    });

    return buildHtmlResponse(html, { canonicalUrl, markdownUrl, method: route.method });
  } catch (err) {
    console.error('[SSR 500]', 'functions/merits/[[path]].js', context?.request?.url || '', err?.stack || String(err));
    const safeCanonical = `${CANONICAL_ORIGIN}/merits`;
    return buildHtmlResponse(
      renderNotFoundHtml({
        title: '功德索引暂时无法加载',
        message: '加载原典功德分类时遇到临时异常，请返回功德百科总目重试。',
        canonicalUrl: safeCanonical,
      }),
      { canonicalUrl: safeCanonical, status: 500, noindex: true }
    );
  }
}

export const onRequestGet = onRequest;
export const onRequestHead = onRequest;
