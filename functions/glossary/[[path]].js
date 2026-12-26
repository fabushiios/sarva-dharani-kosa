/**
 * Cloudflare Pages Edge SSR Function: /glossary & /glossary/:term (+ .md / Accept: text/markdown)
 *
 * Dynamically renders all 37,062 Sanskrit stems + 1,023 quadrilingual Buddhist glossary terms
 * + 12 curated Bīja seed syllables from `/seo/glossary-buckets/bucket-<00..1f>.json.gz`
 * and `/seo/glossary-featured.json.gz`.
 */

import {
  CANONICAL_ORIGIN,
  buildCanonicalUrl,
  buildHtmlResponse,
  buildMarkdownResponse,
  buildMarkdownUrl,
  encodePathSegment,
  foldDiacritics,
  guardReadOnlyMethod,
  loadGlossaryFeatured,
  loadGlossaryTerm,
  loadSitePages,
  maybeRedirectCanonical,
  parseRouteRequest,
} from '../../edge-lib/seoAssets.js';
import {
  buildGlossaryHubSchema,
  buildGlossaryTermSchema,
} from '../../edge-lib/schemaOrg.js';
import {
  escapeAttr,
  escapeHtml,
  formatNumber,
  renderHtmlDocument,
  renderNotFoundHtml,
  renderPagination,
  renderSpaCta,
  renderTldrBox,
} from '../../edge-lib/htmlTemplate.js';
import {
  renderGlossaryDetailMarkdown,
  renderGlossaryHubMarkdown,
  renderNotFoundMarkdown,
} from '../../edge-lib/markdownTemplate.js';

const PAGE_SIZE = 60;

async function renderGlossaryHub(context, route) {
  const [featuredData, sitePages] = await Promise.all([
    loadGlossaryFeatured(context),
    loadSitePages(context),
  ]);
  const allFeatured = Array.isArray(featuredData?.featured) ? featuredData.featured : [];
  const totalTerms = featuredData?.totalTerms || sitePages?.stats?.totalLexiconStems || 37062;
  const seedSyllables = Array.isArray(sitePages?.seedSyllables) ? sitePages.seedSyllables : [];

  const catFilter = (route.url.searchParams.get('cat') || '').trim();
  const filtered = catFilter
    ? allFeatured.filter((t) => String(t.category || '').toLowerCase() === catFilter.toLowerCase())
    : allFeatured;

  const totalPages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  const rawPage = parseInt(route.url.searchParams.get('page') || '1', 10);
  const page = Number.isFinite(rawPage) && rawPage >= 1 ? Math.min(rawPage, totalPages) : 1;
  const slice = filtered.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE);

  const canonicalPath = page > 1 ? `/glossary?page=${page}` : '/glossary';
  const canonicalUrl = `${CANONICAL_ORIGIN}${canonicalPath}`;
  const markdownUrl = buildMarkdownUrl('/glossary');

  if (route.wantsMarkdown) {
    const md = renderGlossaryHubMarkdown({
      canonicalUrl: buildCanonicalUrl('/glossary'),
      totalTerms,
      featured: slice,
      page,
    });
    return buildMarkdownResponse(md, {
      canonicalUrl: buildCanonicalUrl('/glossary'),
      method: route.method,
    });
  }

  const description = `权威梵汉藏英佛学辞典与梵文词根总库，整合 ${formatNumber(totalTerms)} 条古典梵语词根、1,023 条四语对照名相（大正藏 T54 梵汉辞书、84000、翻译名义大集 Mahāvyutpatti）及 12 大密教根本种子字（Bīja）。`;
  const breadcrumbs = [
    { label: '首页', href: '/' },
    { label: '梵汉藏英佛学辞典', href: '/glossary' },
  ];

  const rowsHtml = slice
    .map(
      (t) => `<tr>
  <td class="iast"><a href="/glossary/${escapeAttr(encodePathSegment(t.slug))}"><strong>${escapeHtml(t.iast || t.slug)}</strong></a></td>
  <td class="siddham">${escapeHtml(t.siddham || '—')}</td>
  <td class="deva">${escapeHtml(t.deva || '—')}</td>
  <td>${escapeHtml(t.zh || '—')}</td>
  <td>${escapeHtml(t.en || '—')}</td>
  <td>${escapeHtml(t.tibetan || '—')}</td>
</tr>`
    )
    .join('\n');

  const seedSection =
    page === 1 && seedSyllables.length > 0
      ? `<section aria-labelledby="bija-heading">
  <h2 id="bija-heading">十二根本密教种子字速查 · 12 Curated Bīja Seed Syllables</h2>
  <div class="card-grid">${seedSyllables
    .map(
      (b) => `<a class="card" href="/glossary/${escapeAttr(encodePathSegment(foldDiacritics(b.iast || b.id)))}">
    <div class="card-title"><span class="siddham">${escapeHtml(b.siddham || '')}</span> <span class="iast">${escapeHtml(b.iast || '')}</span> · ${escapeHtml(b.tangChinese || '')}</div>
    <div class="card-sub">${escapeHtml(b.deity || '')}</div>
    <p class="card-desc">${escapeHtml((b.aksaraMukhaMeaning || '').slice(0, 80))}</p>
  </a>`
    )
    .join('')}</div>
</section>`
      : '';

  const bodyHtml = `<article class="scholarly-doc">
  <div class="doc-kicker">
    <span class="badge badge-accent">${escapeHtml(formatNumber(totalTerms))} 梵文词根与四语辞典</span>
    <span class="badge badge-gold">悉昙 · 天城文 · IAST · 汉译 · 藏文 · English</span>
  </div>
  <h1>梵汉藏英佛学辞典与梵文词根库</h1>
  <p class="subtitle">Multilingual Buddhist Glossary — Sanskrit (Siddhaṃ / Devanāgarī / IAST), Chinese, Tibetan &amp; English</p>
  ${renderTldrBox({
    zh: `汇总大正藏 T54 梵汉辞书、翻译名义大集（Mahāvyutpatti）、佛光大辞典、Edgerton 佛教混合梵语词典（BHS）、Monier-Williams 梵英辞典与 84000 术语库，涵盖 ${formatNumber(totalTerms)} 条梵文词根与 1,023 条四语对照核心佛学名相。`,
    en: `Comprehensive quadrilingual Buddhist lexicon uniting ${formatNumber(totalTerms)} Sanskrit stems, 1,023 Sanskrit-Chinese-Tibetan-English terms (Taishō T54, Mahāvyutpatti, 84000, Edgerton BHS, Monier-Williams), and 12 esoteric Bīja seed syllables.`,
    citations: [`总词条规模：${formatNumber(totalTerms)} 梵文词根`, '权威来源：Mahāvyutpatti · CBETA T54 · 84000 · BHS · MW'],
  })}
  ${renderSpaCta({
    href: '/?tab=phonetics-academy',
    label: '▶ 在交互式阅读器中打开（48kHz 梵音跟诵 / 28语对照 / AI 问答）',
    secondaryLinks: [
      { label: '悉昙梵音与种子字学堂', href: '/phonetics' },
      { label: '泛佛教核心专题', href: '/topic' },
    ],
  })}
  ${seedSection}
  <h2>精选四语核心佛学名相（第 ${page} / ${totalPages} 页 · 共 ${formatNumber(filtered.length)} 条核心精编）</h2>
  <div class="table-wrap">
    <table>
      <thead>
        <tr><th>梵文 IAST</th><th>悉昙</th><th>天城文</th><th>汉译</th><th>English</th><th>藏文</th></tr>
      </thead>
      <tbody>${rowsHtml}</tbody>
    </table>
  </div>
  ${renderPagination('/glossary', page, totalPages, catFilter ? `cat=${encodeURIComponent(catFilter)}` : '')}
</article>`;

  const catSuffix = catFilter ? `&cat=${encodeURIComponent(catFilter)}` : '';
  const buildPageUrl = (p) =>
    p <= 1
      ? `${CANONICAL_ORIGIN}/glossary${catFilter ? `?cat=${encodeURIComponent(catFilter)}` : ''}`
      : `${CANONICAL_ORIGIN}/glossary?page=${p}${catSuffix}`;
  const prevUrl = page > 1 ? buildPageUrl(page - 1) : '';
  const nextUrl = page < totalPages ? buildPageUrl(page + 1) : '';

  const html = renderHtmlDocument({
    title: page > 1 ? `梵汉藏英佛学辞典（第 ${page} 页）` : '梵汉藏英佛学辞典与梵文词根库 · Buddhist Sanskrit Glossary',
    description,
    keywords: '佛教辞典,梵汉词典,梵文词汇,悉昙梵字,种子字,般若,涅槃,菩提,陀罗尼,Mahavyutpatti,Sanskrit Buddhist Glossary',
    canonicalUrl,
    markdownUrl,
    prevUrl,
    nextUrl,
    ogType: 'website',
    breadcrumbs,
    jsonLd: buildGlossaryHubSchema({
      canonicalUrl,
      description,
      totalTerms,
      featured: slice,
      breadcrumbs,
    }),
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
    const route = parseRouteRequest(context, '/glossary');
    if (route.isIndex) {
      return await renderGlossaryHub(context, route);
    }

    const fallbackCanonical = buildCanonicalUrl(`/glossary/${encodePathSegment(route.slug)}`);
    const fallbackMd = buildMarkdownUrl(`/glossary/${encodePathSegment(route.slug)}`);

    if (route.isInvalid) {
      return route.wantsMarkdown
        ? buildMarkdownResponse(renderNotFoundMarkdown({ canonicalUrl: fallbackCanonical }), {
            canonicalUrl: fallbackCanonical,
            status: 404,
            noindex: true,
            method: route.method,
          })
        : buildHtmlResponse(
            renderNotFoundHtml({ canonicalUrl: fallbackCanonical, markdownUrl: fallbackMd }),
            { canonicalUrl: fallbackCanonical, markdownUrl: fallbackMd, status: 404, noindex: true, method: route.method }
          );
    }

    const result = await loadGlossaryTerm(context, route.slug);
    if (!result || !result.term) {
      const msg = `未在 37,062 条梵汉佛学辞典中找到词条「${route.slug}」。请使用梵文 IAST 词根（如 prajna、bodhisattva、dharani、om）或前往辞典总目浏览。`;
      return route.wantsMarkdown
        ? buildMarkdownResponse(
            renderNotFoundMarkdown({
              title: `未找到佛学词条：${route.slug} (404)`,
              message: msg,
              canonicalUrl: fallbackCanonical,
            }),
            { canonicalUrl: fallbackCanonical, status: 404, noindex: true, method: route.method }
          )
        : buildHtmlResponse(
            renderNotFoundHtml({
              title: `未找到佛学词条：${route.slug}`,
              message: msg,
              canonicalUrl: fallbackCanonical,
              markdownUrl: fallbackMd,
              breadcrumbs: [
                { label: '首页', href: '/' },
                { label: '梵汉辞典', href: '/glossary' },
                { label: '未找到 (404)', href: fallbackCanonical },
              ],
            }),
            { canonicalUrl: fallbackCanonical, markdownUrl: fallbackMd, status: 404, noindex: true, method: route.method }
          );
    }

    const { term, bucket } = result;
    const canonicalPath = `/glossary/${encodePathSegment(term.slug)}`;
    const canonicalUrl = buildCanonicalUrl(canonicalPath);
    const markdownUrl = buildMarkdownUrl(canonicalPath);

    // Grab up to 8 neighboring terms from same bucket for internal linking
    const relatedTerms = Object.values(bucket || {})
      .filter((t) => t && t.slug && t.slug !== term.slug && (t.isFeatured || t.zh))
      .slice(0, 8);

    if (route.wantsMarkdown) {
      const md = renderGlossaryDetailMarkdown({ term, canonicalUrl, relatedTerms });
      return buildMarkdownResponse(md, { canonicalUrl, method: route.method });
    }

    const displayTitle = [term.iast || term.slug, term.zh].filter(Boolean).join(' · ');
    const tldrZh = [
      `梵文名相 ${term.iast || term.slug}`,
      term.siddham ? `（悉昙：${term.siddham}` : '（',
      term.deva ? `${term.siddham ? ' / ' : ''}天城文：${term.deva}` : '',
      '）',
      term.zh ? `汉译「${term.zh}」` : '',
      term.tibetan ? `，藏译「${term.tibetan}」` : '',
      term.en ? `，英译 ${term.en}` : '',
      '。',
      term.definition || '',
    ]
      .join('')
      .replace('（）', '');

    const tldrEn = `${term.iast || term.slug} (${[term.deva, term.ipa].filter(Boolean).join(', ') || 'Sanskrit Buddhist term'}): ${term.en || term.zh || 'Recorded in the Sarva-Dhāraṇī-Kośa Multilingual Buddhist Lexicon'}.`;
    const description = `${tldrZh} ${tldrEn}`.trim().slice(0, 315);

    const breadcrumbs = [
      { label: '首页', href: '/' },
      { label: '梵汉藏英辞典', href: '/glossary' },
      { label: displayTitle, href: canonicalPath },
    ];

    const refsHtml =
      Array.isArray(term.refs) && term.refs.length > 0
        ? `<section aria-labelledby="refs-heading">
  <h2 id="refs-heading">原典与辞书参引 · Philological References</h2>
  <ul>${term.refs.map((r) => `<li>${escapeHtml(r)}</li>`).join('')}</ul>
</section>`
        : '';

    const relatedHtml =
      relatedTerms.length > 0
        ? `<section aria-labelledby="rel-terms-heading">
  <h2 id="rel-terms-heading">相关梵汉词条 · Related Lexicon Entries</h2>
  <ul class="pill-list">${relatedTerms
    .map(
      (rt) =>
        `<li><a href="/glossary/${escapeAttr(encodePathSegment(rt.slug))}"><span class="iast">${escapeHtml(rt.iast || rt.slug)}</span>${rt.zh ? ` · ${escapeHtml(rt.zh)}` : ''}</a></li>`
    )
    .join('')}</ul>
</section>`
        : '';

    const bodyHtml = `<article class="scholarly-doc">
  <div class="doc-kicker">
    <span class="badge badge-accent">梵汉藏英佛学辞典</span>
    ${term.category ? `<span class="badge badge-gold">${escapeHtml(term.category)}</span>` : ''}
    ${term.source ? `<span class="badge">${escapeHtml(term.source)}</span>` : ''}
  </div>
  <h1><span class="iast">${escapeHtml(term.iast || term.slug)}</span>${term.zh ? ` · ${escapeHtml(term.zh)}` : ''}</h1>
  <p class="subtitle">${escapeHtml([term.en, term.tibetan].filter(Boolean).join(' · '))}</p>
  ${renderTldrBox({
    zh: tldrZh,
    en: tldrEn,
    citations: [term.source ? `文献来源：${term.source}` : '', `Canonical: ${canonicalUrl}`],
  })}
  ${renderSpaCta({
    href: `/?search=${encodeURIComponent(term.iast || term.zh || term.slug)}`,
    label: `▶ 在交互式阅读器中检索包含「${term.iast || term.zh || term.slug}」的全部经咒`,
    secondaryLinks: [
      { label: '🤖 让佛学 AI 深度讲解本词条', href: `/?tab=buddhist-ai&ai=${encodeURIComponent(`请讲解佛教梵文名相 ${term.iast || term.slug}（${term.zh || ''}）的词源、原典出处与义理`)}` },
      { label: '📖 返回梵汉辞典总目', href: '/glossary' },
    ],
  })}
  <section aria-labelledby="script-matrix">
    <h2 id="script-matrix">多体梵字与四语对照 · Multi-Script &amp; Quadrilingual Matrix</h2>
    <div class="table-wrap">
      <table>
        <thead>
          <tr><th>悉昙 Siddhaṃ</th><th>天城文 Devanāgarī</th><th>梵文 IAST</th><th>国际音标 IPA</th><th>汉译</th><th>English</th><th>藏文 Tibetan</th></tr>
        </thead>
        <tbody>
          <tr>
            <td class="siddham">${escapeHtml(term.siddham || '—')}</td>
            <td class="deva">${escapeHtml(term.deva || '—')}</td>
            <td class="iast"><strong>${escapeHtml(term.iast || term.slug)}</strong></td>
            <td class="mono">${escapeHtml(term.ipa || '—')}</td>
            <td>${escapeHtml(term.zh || '—')}</td>
            <td>${escapeHtml(term.en || '—')}</td>
            <td>${escapeHtml(term.tibetan || '—')}</td>
          </tr>
        </tbody>
      </table>
    </div>
  </section>
  ${term.definition ? `<section aria-labelledby="def-heading"><h2 id="def-heading">词义详释 · Scholarly Definition</h2><p>${escapeHtml(term.definition)}</p></section>` : ''}
  ${refsHtml}
  ${relatedHtml}
</article>`;

    const jsonLd = buildGlossaryTermSchema({ term, canonicalUrl, description, breadcrumbs });

    const html = renderHtmlDocument({
      title: `${displayTitle} — 梵汉藏英佛学辞典`,
      description,
      keywords: [term.iast, term.zh, term.en, term.tibetan, term.category, '佛教辞典', '梵文词根'].filter(Boolean).join(','),
      canonicalUrl,
      markdownUrl,
      ogType: 'article',
      breadcrumbs,
      jsonLd,
      bodyHtml,
    });

    return buildHtmlResponse(html, { canonicalUrl, markdownUrl, method: route.method });
  } catch (err) {
    console.error('[SSR 500]', 'functions/glossary/[[path]].js', context?.request?.url || '', err?.stack || String(err));
    const safeCanonical = `${CANONICAL_ORIGIN}/glossary`;
    return buildHtmlResponse(
      renderNotFoundHtml({
        title: '辞典词条暂时无法加载',
        message: '加载辞典词条时遇到临时异常，请返回梵汉辞典总目重试。',
        canonicalUrl: safeCanonical,
      }),
      { canonicalUrl: safeCanonical, status: 500, noindex: true }
    );
  }
}

export const onRequestGet = onRequest;
export const onRequestHead = onRequest;
