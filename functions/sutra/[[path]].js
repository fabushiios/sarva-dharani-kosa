/**
 * Cloudflare Pages Edge SSR Function: /sutra & /sutra/:id (+ .md / Accept: text/markdown)
 *
 * Renders all 5,017 CBETA scriptures from `/seo/canon-catalog.json.gz`,
 * enriched with verified MERIT-SPEC v4.0 verbatim quotes from `/corpus/merits-buckets/`
 * AND on-demand primary CBETA scripture text from Hugging Face CDN (2.5s AbortController timeout,
 * 7d Cloudflare edge cache, graceful offline/test degradation).
 */

import {
  CANONICAL_ORIGIN,
  MERIT_TAG_TO_SLUG,
  buildCanonicalUrl,
  buildHtmlResponse,
  buildMarkdownResponse,
  buildMarkdownUrl,
  encodePathSegment,
  fetchCbetaPrimaryText,
  guardReadOnlyMethod,
  loadCanonCatalog,
  loadDharaniAliases,
  loadMeritProfile,
  loadSitePages,
  loadSpaShellManifest,
  loadSutraCatalogItem,
  maybeRedirectCanonical,
  parseRouteRequest,
} from '../../edge-lib/seoAssets.js';
import {
  buildSutraDetailSchema,
  buildSutraHubSchema,
} from '../../edge-lib/schemaOrg.js';
import {
  dharaniHref,
  escapeAttr,
  escapeHtml,
  formatNumber,
  renderHtmlDocument,
  renderMeritQuotesSection,
  renderNotFoundHtml,
  renderPagination,
  renderSpaCta,
  renderTldrBox,
  safeHref,
} from '../../edge-lib/htmlTemplate.js';
import {
  renderNotFoundMarkdown,
  renderSutraDetailMarkdown,
  renderSutraHubMarkdown,
} from '../../edge-lib/markdownTemplate.js';

const PAGE_SIZE = 50;

const TRANSLATION_LANGUAGE_LABELS = {
  'zh-modern': '现代汉语白话',
  en: 'English',
  ja: '日本語',
  ko: '한국어',
  bo: 'བོད་ཡིག (Tibetan)',
  vi: 'Tiếng Việt',
  th: 'ภาษาไทย',
  fr: 'Français',
  de: 'Deutsch',
  es: 'Español',
  ru: 'Русский',
  pt: 'Português',
  it: 'Italiano',
  hi: 'हिन्दी',
  sa: 'संस्कृतम्',
  my: 'မြန်မာဘာသာ',
  si: 'සිංහල',
  km: 'ភាសាខ្មែរ',
  id: 'Bahasa Indonesia',
  ms: 'Bahasa Melayu',
  ar: 'العربية',
  nl: 'Nederlands',
  pl: 'Polski',
  tr: 'Türkçe',
  uk: 'Українська',
  sv: 'Svenska',
  he: 'עברית',
  mn: 'Монгол',
};

async function renderSutraHub(context, route) {
  const [catalog, sitePages] = await Promise.all([
    loadCanonCatalog(context),
    loadSitePages(context),
  ]);
  const buleiList = Array.isArray(sitePages?.buleiList) ? sitePages.buleiList : [];

  const colFilter = (route.url.searchParams.get('col') || '').trim().toUpperCase();
  const filtered = colFilter ? catalog.filter((s) => s.col === colFilter) : catalog;

  const totalSutras = filtered.length;
  const totalPages = Math.max(1, Math.ceil(totalSutras / PAGE_SIZE));
  const rawPage = parseInt(route.url.searchParams.get('page') || '1', 10);
  const page = Number.isFinite(rawPage) && rawPage >= 1 ? Math.min(rawPage, totalPages) : 1;

  // Sort high-signal sutras (Taishō + verified merits + dhāraṇī) first on page 1
  const sorted = [...filtered].sort((a, b) => {
    const scoreA = (a.col === 'T' ? 4 : 0) + (a.hm ? 2 : 0) + (a.dh > 0 ? 1 : 0);
    const scoreB = (b.col === 'T' ? 4 : 0) + (b.hm ? 2 : 0) + (b.dh > 0 ? 1 : 0);
    if (scoreB !== scoreA) return scoreB - scoreA;
    return String(a.id || '').localeCompare(String(b.id || ''));
  });

  const pageSlice = sorted.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE);
  const canonicalPath = page > 1 ? `/sutra?page=${page}` : '/sutra';
  const canonicalUrl = `${CANONICAL_ORIGIN}${canonicalPath}`;
  const markdownUrl = buildMarkdownUrl('/sutra');

  if (route.wantsMarkdown) {
    const md = renderSutraHubMarkdown({
      canonicalUrl: buildCanonicalUrl('/sutra'),
      sutras: pageSlice,
      totalSutras: catalog.length || 5017,
      buleiList,
      page,
    });
    return buildMarkdownResponse(md, {
      canonicalUrl: buildCanonicalUrl('/sutra'),
      method: route.method,
    });
  }

  const description = `完整收录 CBETA 汉文大藏经 ${formatNumber(catalog.length || 5017)} 部经典（大正藏、卍续藏、房山石经、嘉兴藏等 26 部藏经），提供全文检索、30 模式（28 语）逐段对照翻译与 MERIT-SPEC v4.0 原典功德经证双链。`;

  const breadcrumbs = [
    { label: '首页', href: '/' },
    { label: 'CBETA 大藏经全藏', href: '/sutra' },
  ];

  const buleiPills = buleiList
    .map(
      (b) =>
        `<li><a href="/canon/${escapeAttr(encodePathSegment(b.id))}">${escapeHtml(b.nameZh || b.labelZh)}${b.sutraCount ? ` (${formatNumber(b.sutraCount)})` : ''}</a></li>`
    )
    .join('');

  const rowsHtml = pageSlice
    .map((s) => {
      const title = s.tS || s.t || s.id;
      const tags = Array.isArray(s.mt)
        ? s.mt
            .slice(0, 2)
            .map((t) => `<span class="badge badge-gold">${escapeHtml(t)}</span>`)
            .join(' ')
        : '';
      return `<tr>
  <td class="mono"><a href="/sutra/${escapeAttr(encodePathSegment(s.id))}">${escapeHtml(s.id)}</a></td>
  <td><a href="/sutra/${escapeAttr(encodePathSegment(s.id))}"><strong>${escapeHtml(title)}</strong></a>${s.t && s.t !== title ? `<div style="font-size:.82rem;color:var(--muted)">${escapeHtml(s.t)}</div>` : ''}</td>
  <td>${escapeHtml(s.by || '—')}</td>
  <td class="mono">${formatNumber(s.ch || 0)}</td>
  <td class="mono">${formatNumber(s.dh || 0)}</td>
  <td>${tags}${s.ms ? `<div style="font-size:.84rem;color:var(--muted);margin-top:2px">${escapeHtml(s.ms.slice(0, 56))}</div>` : ''}</td>
</tr>`;
    })
    .join('\n');

  const bodyHtml = `<article class="scholarly-doc">
  <div class="doc-kicker">
    <span class="badge badge-accent">CBETA 汉文大藏经全藏</span>
    <span class="badge badge-gold">${escapeHtml(formatNumber(catalog.length || 5017))} 部经典 · 28 语白话对照</span>
  </div>
  <h1>CBETA 汉文大藏经全文检索库</h1>
  <p class="subtitle">Complete Chinese Buddhist Canon (Taishō, Xuzangjing, Fangshan &amp; 26 Collections) — Primary Text, Verified Merits &amp; 28-Language Translations</p>
  ${renderTldrBox({
    zh: `收录全部 ${formatNumber(catalog.length || 5017)} 部 CBETA 汉文大藏经（涵盖大正藏 T 2,459 部、卍续藏 X 1,236 部、嘉兴藏 J、房山石经 F 等 26 部藏经），全面接入原典逐字核验功德索引与 30 模式（28 语）逐段白话译文。`,
    en: `Complete searchable portal to all ${formatNumber(catalog.length || 5017)} CBETA Buddhist scriptures across 26 canon collections, featuring verbatim MERIT-SPEC v4.0 merit quotes, embedded Sanskrit dhāraṇī links, and 28-language parallel translations.`,
    citations: ['数据基准：CBETA 26 藏全目', '功德核验：MERIT-SPEC v4.0（3,476 部经含原典功德经证）'],
  })}
  ${renderSpaCta({
    href: '/?tab=canon-library',
    label: '▶ 在交互式阅读器中打开大藏经全藏库（28语白话对照 / 经文检索 / AI 问答）',
    secondaryLinks: [
      { label: '按 21 部类体系浏览', href: '/canon' },
      { label: '原典功德百科索引', href: '/merits' },
      { label: '泛佛教核心经典专题', href: '/topic' },
    ],
  })}
  ${buleiPills ? `<h2>二十一部类快速导航 · 21 Canon Divisions</h2><ul class="pill-list">${buleiPills}</ul>` : ''}
  <h2>大藏经总目（第 ${page} / ${totalPages} 页 · 共 ${formatNumber(totalSutras)} 部）</h2>
  <div class="table-wrap">
    <table>
      <thead>
        <tr><th>经号</th><th>经名</th><th>译者 / 作者</th><th>字数</th><th>陀罗尼</th><th>原典功德概览</th></tr>
      </thead>
      <tbody>${rowsHtml}</tbody>
    </table>
  </div>
  ${renderPagination('/sutra', page, totalPages, colFilter ? `col=${encodeURIComponent(colFilter)}` : '')}
</article>`;

  const colSuffix = colFilter ? `&col=${encodeURIComponent(colFilter)}` : '';
  const buildPageUrl = (p) =>
    p <= 1
      ? `${CANONICAL_ORIGIN}/sutra${colFilter ? `?col=${encodeURIComponent(colFilter)}` : ''}`
      : `${CANONICAL_ORIGIN}/sutra?page=${p}${colSuffix}`;
  const prevUrl = page > 1 ? buildPageUrl(page - 1) : '';
  const nextUrl = page < totalPages ? buildPageUrl(page + 1) : '';

  const html = renderHtmlDocument({
    title: page > 1 ? `CBETA 大藏经总目（第 ${page} 页）` : 'CBETA 汉文大藏经全藏目录（5,017 部经典）',
    description,
    keywords: 'CBETA,大藏经,大正藏,卍续藏,佛经全文,佛经白话翻译,金刚经,心经,法华经,华严经,地藏经,楞严经',
    canonicalUrl,
    markdownUrl,
    prevUrl,
    nextUrl,
    ogType: 'website',
    breadcrumbs,
    jsonLd: buildSutraHubSchema({
      canonicalUrl,
      description,
      sutras: pageSlice,
      totalSutras: catalog.length || 5017,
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
    const route = parseRouteRequest(context, '/sutra');
    if (route.isIndex) {
      return await renderSutraHub(context, route);
    }

    const fallbackCanonical = buildCanonicalUrl(`/sutra/${encodePathSegment(route.slug)}`);
    const fallbackMd = buildMarkdownUrl(`/sutra/${encodePathSegment(route.slug)}`);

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

    const [sutra, sitePages] = await Promise.all([
      loadSutraCatalogItem(context, route.slug),
      loadSitePages(context),
    ]);

    if (!sutra) {
      const msg = `未在 CBETA 5,017 部大藏经总目中找到编号「${route.slug}」（例如 T08n0251、T08n0235、T09n0262）。`;
      return route.wantsMarkdown
        ? buildMarkdownResponse(
            renderNotFoundMarkdown({
              title: `未找到 CBETA 经典：${route.slug} (404)`,
              message: msg,
              canonicalUrl: fallbackCanonical,
            }),
            { canonicalUrl: fallbackCanonical, status: 404, noindex: true, method: route.method }
          )
        : buildHtmlResponse(
            renderNotFoundHtml({
              title: `未找到 CBETA 经典：${route.slug}`,
              message: msg,
              canonicalUrl: fallbackCanonical,
              markdownUrl: fallbackMd,
              breadcrumbs: [
                { label: '首页', href: '/' },
                { label: '大藏经', href: '/sutra' },
                { label: '未找到 (404)', href: fallbackCanonical },
              ],
            }),
            { canonicalUrl: fallbackCanonical, markdownUrl: fallbackMd, status: 404, noindex: true, method: route.method }
          );
    }

    const canonicalPath = `/sutra/${encodePathSegment(sutra.id)}`;
    const canonicalUrl = buildCanonicalUrl(canonicalPath);
    const markdownUrl = buildMarkdownUrl(canonicalPath);

    const buleiList = Array.isArray(sitePages?.buleiList) ? sitePages.buleiList : [];
    const buleiMeta = buleiList.find((b) => b.id === sutra.bulei) || null;

    // Fetch verified merit profile + on-demand CBETA full primary text (2.5s timeout, graceful degradation) + related sutras + linked flagship dhāraṇīs
    const [meritRes, cbetaRes, catalogRes, aliasesRes, spaAssetsRes] = await Promise.allSettled([
      loadMeritProfile(context, `canon:${sutra.id}`),
      fetchCbetaPrimaryText(sutra.col, sutra.id, 2500),
      loadCanonCatalog(context),
      loadDharaniAliases(context),
      loadSpaShellManifest(context),
    ]);

    const meritProfile = meritRes.status === 'fulfilled' ? meritRes.value : null;
    const cbetaText = cbetaRes.status === 'fulfilled' ? cbetaRes.value : null;
    const allCatalog = catalogRes.status === 'fulfilled' && Array.isArray(catalogRes.value) ? catalogRes.value : [];
    const dharaniAliases = aliasesRes.status === 'fulfilled' ? aliasesRes.value : null;
    const spaAssets = spaAssetsRes.status === 'fulfilled' ? spaAssetsRes.value : null;
    const linkedDharanis = Array.isArray(dharaniAliases?.cbetaToSlugs?.[String(sutra.id || '').toUpperCase()])
      ? dharaniAliases.cbetaToSlugs[String(sutra.id || '').toUpperCase()]
      : [];

    const relatedSutras = allCatalog
      .filter((item) => item.id !== sutra.id && item.bulei === sutra.bulei)
      .slice(0, 8);

    const titleZh = sutra.tS || sutra.t || sutra.id;
    const meritSummary = meritProfile?.summaryZh || sutra.ms || '';

    const tldrZh = [
      `《${titleZh}》（CBETA 经号：${sutra.id}${sutra.vol ? `，${sutra.vol}` : ''}）`,
      sutra.by ? `，题署：${sutra.by}` : '',
      buleiMeta ? `，归属大藏经「${buleiMeta.nameZh || buleiMeta.labelZh}」` : '',
      sutra.ch ? `，全经约 ${formatNumber(sutra.ch)} 字` : '',
      sutra.dh > 0 ? `，内含 ${sutra.dh} 段陀罗尼/真言` : '',
      '。',
      meritSummary ? `原典功德要点：${meritSummary}` : '支持原典校读、28 语白话对照与开源佛学 AI 原典检索。',
    ].join('');

    const tldrEn = [
      `${titleZh} (CBETA ${sutra.id}${sutra.vol ? `, ${sutra.vol}` : ''})`,
      sutra.by ? `attributed to ${sutra.by}` : '',
      buleiMeta?.nameEn ? `in the ${buleiMeta.nameEn} division` : '',
      sutra.ch ? `(${formatNumber(sutra.ch)} Chinese characters${sutra.dh > 0 ? `, ${sutra.dh} embedded dhāraṇī blocks` : ''}).` : '.',
      'Read primary CBETA text, verified MERIT-SPEC v4.0 verbatim merit quotes, and 28-language parallel translations on Sarva-Dhāraṇī-Kośa.',
    ]
      .filter(Boolean)
      .join(' ');

    if (route.wantsMarkdown) {
      const md = renderSutraDetailMarkdown({
        sutra,
        canonicalUrl,
        tldrZh,
        tldrEn,
        meritProfile,
        cbetaText,
        buleiMeta,
        relatedSutras,
      });
      return buildMarkdownResponse(md, { canonicalUrl, method: route.method });
    }

    const description = `${tldrZh} ${tldrEn}`.trim().slice(0, 315);
    const breadcrumbs = [
      { label: '首页', href: '/' },
      { label: '大藏经', href: '/sutra' },
      ...(buleiMeta
        ? [{ label: buleiMeta.nameZh || buleiMeta.labelZh, href: `/canon/${encodePathSegment(buleiMeta.id)}` }]
        : []),
      { label: `${titleZh} (${sutra.id})`, href: canonicalPath },
    ];

    const spaHref = `/?sutra=${encodeURIComponent(sutra.id)}`;
    const cbetaOnlineUrl = `https://cbetaonline.dila.edu.tw/zh/${encodeURIComponent(sutra.id)}`;

    const metaGrid = `<section aria-label="大藏经文献元数据"><div class="meta-grid">
  <dl class="meta-item"><dt>CBETA 经号</dt><dd class="mono">${escapeHtml(sutra.id)}</dd></dl>
  <dl class="meta-item"><dt>原题（繁体）</dt><dd>${escapeHtml(sutra.t || titleZh)}</dd></dl>
  <dl class="meta-item"><dt>藏别与册号</dt><dd>${escapeHtml([sutra.col, sutra.vol].filter(Boolean).join(' · ') || '—')}</dd></dl>
  <dl class="meta-item"><dt>译者 / 作者</dt><dd>${escapeHtml(sutra.by || '—')}</dd></dl>
  <dl class="meta-item"><dt>藏经部类</dt><dd>${buleiMeta ? `<a href="/canon/${escapeAttr(encodePathSegment(buleiMeta.id))}">${escapeHtml(buleiMeta.nameZh || buleiMeta.labelZh)}</a>` : escapeHtml(sutra.bulei || '—')}</dd></dl>
  <dl class="meta-item"><dt>字数与陀罗尼</dt><dd>${formatNumber(sutra.ch || 0)} 字 · ${formatNumber(sutra.dh || 0)} 段陀罗尼</dd></dl>
  <dl class="meta-item"><dt>CBETA 在线原典</dt><dd><a href="${escapeAttr(safeHref(cbetaOnlineUrl))}" target="_blank" rel="noopener noreferrer">${escapeHtml(cbetaOnlineUrl)}</a></dd></dl>
</div></section>`;

    // 28-language translation strip
    const availableLangs =
      Array.isArray(sutra.tr) && sutra.tr.length > 0
        ? sutra.tr
        : ['zh-modern', 'en', 'ja', 'ko', 'bo', 'vi', 'th', 'fr', 'de', 'es'];
    const langPills = availableLangs
      .slice(0, 28)
      .map((code) => `<li class="pill-item">${escapeHtml(TRANSLATION_LANGUAGE_LABELS[code] || code)}</li>`)
      .join('');

    const translationSection = `<section aria-labelledby="trans-heading">
  <h2 id="trans-heading">28 语逐段对照翻译与宣译支持 · 28-Language Parallel Translations</h2>
  <p>本经在交互式阅读器中支持原典繁体、原典简体及现代白话与全球 28 种语言 1:1 逐段对照阅读（遵循玄奘「五不翻」古例，完整保留经中陀罗尼原音）。</p>
  <ul class="pill-list">${langPills}</ul>
  <p><a class="cta-secondary" rel="nofollow" href="${escapeAttr(spaHref)}">🌐 打开 ${escapeHtml(titleZh)} 28 语对照阅读器 →</a></p>
</section>`;

    // On-demand primary CBETA text preview (first ~40 paragraphs + embedded dhāraṇīs)
    let primaryTextHtml = '';
    if (cbetaText && Array.isArray(cbetaText.paragraphs) && cbetaText.paragraphs.length > 0) {
      const previewSlice = cbetaText.paragraphs.slice(0, 40);
      const renderedParas = previewSlice
        .map((pair) => {
          if (!Array.isArray(pair) || pair.length < 2) return '';
          const [kind, rawText] = pair;
          const text = String(rawText || '').trim();
          if (!text) return '';
          if (kind === 'h') return `<h3 class="scripture-h">${escapeHtml(text)}</h3>`;
          if (kind === 'd') return `<div class="scripture-d"><strong>【陀罗尼】</strong> ${escapeHtml(text)}</div>`;
          return `<p class="scripture-p">${escapeHtml(text)}</p>`;
        })
        .filter(Boolean)
        .join('\n');

      const moreNotice =
        cbetaText.paragraphs.length > 40
          ? `<p class="card-sub">以上展示原典前 40 段（全经共 ${formatNumber(cbetaText.paragraphs.length)} 段）。点击「在交互式阅读器中打开」即可完整阅读全经、同步查看 28 语白话对照与功德高亮。</p>`
          : '';

      primaryTextHtml = `<section aria-labelledby="primary-text-heading">
  <h2 id="primary-text-heading">CBETA 大藏经原典正文 · Primary Scripture Text</h2>
  <div class="scripture-body">${renderedParas}</div>
  ${moreNotice}
</section>`;
    } else {
      primaryTextHtml = `<section aria-labelledby="primary-text-heading">
  <h2 id="primary-text-heading">CBETA 原典正文阅读 · Primary Scripture Access</h2>
  <p>本页收录《${escapeHtml(titleZh)}》（${escapeHtml(sutra.id)}）的权威文献著录与原典功德经证；点击下方按钮即可在交互式阅读器中按需即时加载全经 ${formatNumber(sutra.ch || 0)} 字完整原典与 28 语对照译本。</p>
  <p><a class="cta-btn" rel="nofollow" href="${escapeAttr(spaHref)}">📖 立即加载《${escapeHtml(titleZh)}》全文原典</a></p>
</section>`;
    }

    const linkedDharanisHtml =
      linkedDharanis.length > 0
        ? `<section aria-labelledby="canonical-dharanis-heading">
  <h2 id="canonical-dharanis-heading">本经核心陀罗尼完整梵文对照与 48kHz 跟诵 · Canonical Dhāraṇīs in This Sūtra</h2>
  <div class="card-grid">${linkedDharanis
    .map(
      (d) => `<a class="card" href="${escapeAttr(dharaniHref(d.slug))}">
    <div class="card-title">${escapeHtml(d.titleZh)}</div>
    ${d.titleSkt ? `<div class="card-sub iast">${escapeHtml(d.titleSkt)}</div>` : ''}
    <p class="card-desc">查看完整汉译流通原文、悉昙/天城/IAST 四体对照与 48kHz 古典梵音跟诵 →</p>
  </a>`
    )
    .join('')}</div>
</section>`
        : '';

    let embeddedDharaniHtml = '';
    if (cbetaText && Array.isArray(cbetaText.dharani) && cbetaText.dharani.length > 0) {
      const dhItems = cbetaText.dharani
        .slice(0, 15)
        .map(
          (d) => `<div class="quote-card">
  <div><strong>${escapeHtml(d.title || '经中陀罗尼')}</strong></div>
  ${d.siddham ? `<div class="siddham" style="margin:6px 0">${escapeHtml(d.siddham)}</div>` : ''}
  ${d.iast ? `<div class="iast" style="color:var(--accent);margin:4px 0">${escapeHtml(d.iast)}</div>` : ''}
  <div>${escapeHtml(d.text || '')}</div>
</div>`
        )
        .join('\n');
      embeddedDharaniHtml = `<section aria-labelledby="embedded-dh-heading">
  <h2 id="embedded-dh-heading">经中所含陀罗尼与真言 · Embedded Dhāraṇīs (${cbetaText.dharani.length})</h2>
  ${dhItems}
</section>`;
    }

    const meritTagsBadges = Array.isArray(sutra.mt)
      ? sutra.mt.map((t) => {
          const slug = MERIT_TAG_TO_SLUG[t];
          return slug
            ? `<a class="badge badge-gold" href="/merits/${escapeAttr(slug)}">${escapeHtml(t)}</a>`
            : `<span class="badge badge-gold">${escapeHtml(t)}</span>`;
        })
      : [];

    const relatedHtml =
      relatedSutras.length > 0
        ? `<section aria-labelledby="related-sutras-heading">
  <h2 id="related-sutras-heading">同部类相关经典 · Related Sutras</h2>
  <div class="card-grid">${relatedSutras
    .map(
      (rs) => `<a class="card" href="/sutra/${escapeAttr(encodePathSegment(rs.id))}">
    <div class="card-title">${escapeHtml(rs.tS || rs.t)}</div>
    <div class="card-sub mono">${escapeHtml([rs.id, rs.by].filter(Boolean).join(' · '))}</div>
  </a>`
    )
    .join('')}</div>
</section>`
        : '';

    const bodyHtml = `<article class="scholarly-doc">
  <div class="doc-kicker">
    <span class="badge badge-accent mono">${escapeHtml(sutra.id)}</span>
    ${buleiMeta ? `<a class="badge" href="/canon/${escapeAttr(encodePathSegment(buleiMeta.id))}">${escapeHtml(buleiMeta.nameZh || buleiMeta.labelZh)}</a>` : ''}
    ${meritTagsBadges.join('')}
  </div>
  <h1>${escapeHtml(titleZh)}</h1>
  <p class="subtitle">${escapeHtml([sutra.t && sutra.t !== titleZh ? sutra.t : '', sutra.by, `CBETA ${sutra.id}`].filter(Boolean).join(' · '))}</p>
  ${renderTldrBox({
    zh: tldrZh,
    en: tldrEn,
    citations: [`CBETA ${sutra.id}`, sutra.vol ? `卷册：${sutra.vol}` : '', `Canonical: ${canonicalUrl}`],
  })}
  ${renderSpaCta({
    href: spaHref,
    label: '▶ 进入完整精读工作台（48kHz 梵音跟诵 / 28语对照 / AI 伴读）',
    enableInPlaceUpgrade: true,
    secondaryLinks: [
      ...(linkedDharanis[0]
        ? [{ label: `🕉 完整咒文精校：${linkedDharanis[0].titleZh.split('（')[0]}`, href: dharaniHref(linkedDharanis[0].slug) }]
        : []),
      { label: '🤖 就本经向佛学 AI 提问', href: `/?tab=buddhist-ai&ai=${encodeURIComponent(`请基于 CBETA ${sutra.id}《${titleZh}》原典讲解其核心义理与功德`)}` },
      { label: '📚 返回 CBETA 5,017 部总目', href: '/sutra' },
    ],
  })}
  ${linkedDharanisHtml}
  ${metaGrid}
  ${renderMeritQuotesSection(meritProfile)}
  ${primaryTextHtml}
  ${embeddedDharaniHtml}
  ${translationSection}
  ${relatedHtml}
</article>`;

    const jsonLd = buildSutraDetailSchema({
      sutra,
      canonicalUrl,
      description,
      meritProfile,
      buleiMeta,
      breadcrumbs,
    });

    const html = renderHtmlDocument({
      title: `${titleZh}（${sutra.id}）— CBETA 大藏经原典与功德索引`,
      description,
      keywords: [titleZh, sutra.t, sutra.id, sutra.by, ...(sutra.mt || []), 'CBETA', '大藏经', '28语对照'].filter(Boolean).join(','),
      canonicalUrl,
      markdownUrl,
      ogType: 'article',
      breadcrumbs,
      jsonLd,
      bodyHtml,
      ssrBootstrap: {
        kind: 'sutra',
        sutraId: sutra.id,
        canonicalPath,
        spaHref,
        spaAssets,
      },
    });

    return buildHtmlResponse(html, { canonicalUrl, markdownUrl, method: route.method });
  } catch (err) {
    console.error('[SSR 500]', 'functions/sutra/[[path]].js', context?.request?.url || '', err?.stack || String(err));
    const safeCanonical = `${CANONICAL_ORIGIN}/sutra`;
    return buildHtmlResponse(
      renderNotFoundHtml({
        title: '大藏经页面暂时无法加载',
        message: '服务器加载该经典条目时遇到临时异常，请稍后重试或返回大藏经全藏目录。',
        canonicalUrl: safeCanonical,
      }),
      { canonicalUrl: safeCanonical, status: 500, noindex: true }
    );
  }
}

export const onRequestGet = onRequest;
export const onRequestHead = onRequest;
