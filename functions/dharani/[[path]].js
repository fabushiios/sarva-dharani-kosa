/**
 * Cloudflare Pages Edge SSR Function: /dharani & /dharani/:slugOrId (+ .md / Accept: text/markdown)
 *
 * SEO/GEO-optimized renderer:
 * - Paginated `/dharani?page=N` & `/dharani?db=...` crawlable index (0 orphan pages)
 * - Clean 301 canonicalization from raw corpus IDs to friendly flagship slugs
 * - High-CTR search-intent `<title>` & `<h1>` without internal `【DB1·...】` prefixes
 * - Answer-first Full Searchable Mantra Text Box (popular Chinese liturgy + Sanskrit IAST +
 *   plain ASCII romanization + subscript-free modern phonetics + 1-click copy)
 * - Inline click-to-play 48kHz Classical Sanskrit Neural Audio (`/api/tts`)
 * - 100% untruncated multi-script verse collation table for flagship & core canon dhāraṇīs
 */

import {
  CANONICAL_ORIGIN,
  ROBOTS_INDEX,
  ROBOTS_NOINDEX,
  buildCanonicalUrl,
  buildHtmlResponse,
  buildMarkdownResponse,
  buildMarkdownUrl,
  buildRedirectResponse,
  encodePathSegment,
  guardReadOnlyMethod,
  loadDharaniAliases,
  loadDharaniById,
  loadDharaniBySlugOrId,
  loadDharaniIndex,
  loadMeritProfile,
  loadSitePages,
  loadSpaShellManifest,
  maybeRedirectCanonical,
  parseRouteRequest,
} from '../../edge-lib/seoAssets.js';
import {
  cleanDharaniDisplayTitle,
  stripDiacriticsAscii,
} from '../../edge-lib/sanskritRuntime.js';
import {
  buildDharaniDetailSchema,
  buildDharaniHubSchema,
} from '../../edge-lib/schemaOrg.js';
import {
  dharaniHref,
  escapeAttr,
  escapeHtml,
  formatNumber,
  renderFaqSection,
  renderFullMantraTextBox,
  renderHtmlDocument,
  renderHowToSection,
  renderMeritQuotesSection,
  renderNotFoundHtml,
  renderPagination,
  renderSpaCta,
  renderTldrBox,
  renderVerseTable,
  safeHref,
} from '../../edge-lib/htmlTemplate.js';
import {
  renderDharaniDetailMarkdown,
  renderDharaniHubMarkdown,
  renderNotFoundMarkdown,
} from '../../edge-lib/markdownTemplate.js';

const HUB_PAGE_SIZE = 50;

const DB_FILTER_PILLS = [
  { id: '', label: '全部全本目录' },
  { id: 'db1_fangshan', label: '房山石经 (DB1)' },
  { id: 'db2_taisho_ext', label: '大正藏古译 (DB2)' },
  { id: 'gretil_canonical', label: 'GRETIL 梵本' },
  { id: 'db3_dsbc_gretil', label: '尼泊尔 DSBC (DB3)' },
  { id: 'db15_shingon_visiblemantra', label: '东密悉昙 (DB15)' },
  { id: 'db30_suttacentral_paritta', label: '南传巴利护卫经 (DB30)' },
  { id: 'db4_84000', label: '84000 甘珠尔 (DB4)' },
  { id: 'db9_rkts', label: '德格陀罗尼集 (DB9)' },
];

function synthesizeDharaniTldr(entry, aliasRecord, cleanTitleZh) {
  const titleZh = aliasRecord?.titleZh || cleanTitleZh || entry.id;
  const titleSkt = aliasRecord?.titleSkt || entry.titleSkt || '';
  const titleEn = aliasRecord?.titleEn || entry.titleEn || '';
  const taishoNo = aliasRecord?.taishoNo || entry.taishoNo || '';
  const bija = aliasRecord?.bija || entry.bija || '';

  const tldrZh =
    aliasRecord?.tldrZh ||
    [
      `《${titleZh}》`,
      titleSkt && !titleSkt.includes(titleZh) ? `（梵文：${titleSkt}）` : '',
      entry.sutraSource ? `出自${entry.sutraSource}` : '',
      entry.translator ? `，${entry.translator}` : '',
      entry.deity ? `，本尊为${entry.deity}` : '',
      bija ? `，种子字为 ${bija}` : '',
      entry.verseCount ? `，共收录 ${entry.verseCount} 句多体梵文对照咒文` : '',
      entry.chantable === 1 ? '，支持 48kHz 古典梵语神经语音同步跟诵。' : '。',
      entry.summaryZh ? ` ${entry.summaryZh.slice(0, 140)}` : '',
    ]
      .join('')
      .trim();

  const tldrEn =
    aliasRecord?.tldrEn ||
    [
      titleEn || titleSkt || titleZh,
      taishoNo ? `(${taishoNo})` : '',
      entry.deity ? `associated with ${entry.deity}` : '',
      entry.dbLabel ? `from ${entry.dbLabel}` : '',
      entry.verseCount
        ? `featuring ${entry.verseCount} multi-script verses (Siddhaṃ, Devanāgarī, IAST, IPA & Chinese phonetics)`
        : '',
      entry.chantable === 1 ? 'with 48kHz Classical Sanskrit Neural VITS chanting.' : '.',
    ]
      .filter(Boolean)
      .join(' ')
      .replace(/\s+\./g, '.');

  return { tldrZh, tldrEn };
}

function renderPathPagination(basePath, page, totalPages) {
  if (totalPages <= 1) return '';
  const pageHref = (p) => (p <= 1 ? basePath : `${basePath}/page/${p}`);
  const parts = [];
  if (page > 1) {
    parts.push(`<a href="${escapeAttr(pageHref(page - 1))}" rel="prev">← 上一页</a>`);
  }
  const start = Math.max(1, page - 2);
  const end = Math.min(totalPages, page + 2);
  if (start > 1) {
    parts.push(`<a href="${escapeAttr(pageHref(1))}">1</a>`);
    if (start > 2) parts.push('<span>…</span>');
  }
  for (let p = start; p <= end; p++) {
    if (p === page) {
      parts.push(`<span class="current" aria-current="page">${p}</span>`);
    } else {
      parts.push(`<a href="${escapeAttr(pageHref(p))}">${p}</a>`);
    }
  }
  if (end < totalPages) {
    if (end < totalPages - 1) parts.push('<span>…</span>');
    parts.push(`<a href="${escapeAttr(pageHref(totalPages))}">${totalPages}</a>`);
  }
  if (page < totalPages) {
    parts.push(`<a href="${escapeAttr(pageHref(page + 1))}" rel="next">下一页 →</a>`);
  }
  return `<nav class="pager" aria-label="分页导航">${parts.join('')}</nav>`;
}

async function renderDharaniHub(context, route, { pathDb = '', pathPage = 0 } = {}) {
  const [aliases, sitePages, allIndexRows] = await Promise.all([
    loadDharaniAliases(context),
    loadSitePages(context),
    loadDharaniIndex(context),
  ]);
  const featured = Array.isArray(aliases?.featured) ? aliases.featured : [];
  const stats = sitePages?.stats || {};

  const dbFilter = (pathDb || route.url.searchParams.get('db') || '').trim();
  const filteredRows = dbFilter
    ? allIndexRows.filter((row) => Array.isArray(row) && row[4] === dbFilter)
    : allIndexRows;

  const totalIndexed = filteredRows.length;
  const totalPages = Math.max(1, Math.ceil(totalIndexed / HUB_PAGE_SIZE));
  const rawPage = pathPage || parseInt(route.url.searchParams.get('page') || '1', 10);
  const page = Number.isFinite(rawPage) && rawPage >= 1 ? Math.min(rawPage, totalPages) : 1;

  const basePath = dbFilter ? `/dharani/db/${encodePathSegment(dbFilter)}` : '/dharani';
  const buildHubUrl = (p) => `${CANONICAL_ORIGIN}${p <= 1 ? basePath : `${basePath}/page/${p}`}`;
  const canonicalUrl = buildHubUrl(page);
  const prevUrl = page > 1 ? buildHubUrl(page - 1) : '';
  const nextUrl = page < totalPages ? buildHubUrl(page + 1) : '';
  const markdownUrl = buildMarkdownUrl('/dharani');

  if (route.wantsMarkdown) {
    const md = renderDharaniHubMarkdown({ canonicalUrl: buildCanonicalUrl('/dharani'), featured, stats });
    return buildMarkdownResponse(md, { canonicalUrl: buildCanonicalUrl('/dharani'), method: route.method });
  }

  const description = `梵音宝典收录横跨全球 30 大国际佛典数据库的 ${formatNumber(stats.totalDharanis || 14522)} 条梵文陀罗尼与真言（${formatNumber(stats.chantableDharanis || 8537)} 部支持 48kHz 古典梵语神经语音跟诵），涵盖大悲咒、楞严咒、佛顶尊胜、宝箧印、大随求、光明真言、十小咒、六字大明咒与南传巴利护卫经完整原文对照。`;

  const breadcrumbs = [
    { label: '首页', href: '/' },
    { label: '陀罗尼与真言全集', href: '/dharani' },
  ];

  const statStrip = `<div class="stat-strip">
  <div class="stat-box"><span class="stat-num">${escapeHtml(formatNumber(stats.totalDharanis || 14522))}</span><span class="stat-lbl">收录陀罗尼与真言</span></div>
  <div class="stat-box"><span class="stat-num">${escapeHtml(formatNumber(stats.chantableDharanis || 8537))}</span><span class="stat-lbl">48kHz 梵音跟诵</span></div>
  <div class="stat-box"><span class="stat-num">${escapeHtml(formatNumber(stats.totalVerses || 123388))}</span><span class="stat-lbl">多体校勘咒句</span></div>
  <div class="stat-box"><span class="stat-num">${escapeHtml(formatNumber(stats.totalDatabases || 30))}</span><span class="stat-lbl">国际佛典数据库</span></div>
</div>`;

  const showFlagshipCards = page === 1 && !dbFilter;
  const cards = showFlagshipCards
    ? featured
        .map(
          (f) => `<a class="card" href="${escapeAttr(dharaniHref(f.slug))}">
  <div class="card-title">${escapeHtml(f.titleZh || f.slug)}</div>
  <div class="card-sub iast">${escapeHtml([f.titleSkt, f.taishoNo || f.cbetaId].filter(Boolean).join(' · '))}</div>
  <p class="card-desc">${escapeHtml(f.tldrZh ? f.tldrZh.slice(0, 96) : f.titleEn || '')}</p>
</a>`
        )
        .join('\n')
    : '';

  const filterPillsHtml = `<ul class="pill-list" aria-label="按权威数据库筛选">${DB_FILTER_PILLS.map((p) => {
    const href = p.id ? `/dharani/db/${encodePathSegment(p.id)}` : '/dharani';
    const isActive = dbFilter === p.id;
    return `<li><a href="${escapeAttr(href)}"${isActive ? ' style="background:var(--accent);color:#fffdf8;border-color:var(--accent);font-weight:700"' : ''}>${escapeHtml(p.label)}</a></li>`;
  }).join('')}</ul>`;

  const pageSlice = filteredRows.slice((page - 1) * HUB_PAGE_SIZE, page * HUB_PAGE_SIZE);
  const directoryRowsHtml = pageSlice
    .map((row) => {
      const [slugOrId, titleZh, titleSkt, taishoNo, dbId, verseCount, chantable] = row;
      const href = dharaniHref(slugOrId);
      return `<tr>
  <td><a href="${escapeAttr(href)}"><strong>${escapeHtml(titleZh || slugOrId)}</strong></a>${titleSkt ? `<div class="iast" style="font-size:.84rem;color:var(--muted)">${escapeHtml(titleSkt)}</div>` : ''}</td>
  <td class="mono">${escapeHtml(taishoNo || dbId || '—')}</td>
  <td class="mono">${formatNumber(verseCount || 0)} 句</td>
  <td>${chantable === 1 ? '<span class="badge badge-gold">48kHz 梵音</span>' : '<span class="badge">文献全本</span>'}</td>
</tr>`;
    })
    .join('\n');

  const directorySection =
    pageSlice.length > 0
      ? `<section aria-labelledby="all-dharani-heading">
  <h2 id="all-dharani-heading">完整可检索陀罗尼全目（第 ${page} / ${totalPages} 页 · 共 ${formatNumber(totalIndexed)} 部全本）</h2>
  ${filterPillsHtml}
  <div class="table-wrap">
    <table>
      <thead>
        <tr><th>咒名与梵文转写</th><th>藏经号 / 来源库</th><th>咒句数</th><th>支持模式</th></tr>
      </thead>
      <tbody>${directoryRowsHtml}</tbody>
    </table>
  </div>
  ${renderPathPagination(basePath, page, totalPages)}
</section>`
      : '';

  const bodyHtml = `<article class="scholarly-doc">
  <div class="doc-kicker">
    <span class="badge badge-accent">14,522 条梵文陀罗尼全集</span>
    <span class="badge badge-gold">悉昙 · 天城文 · IAST · IPA · 48kHz 梵音</span>
  </div>
  <h1>${page > 1 ? `梵文陀罗尼与佛教真言全集目录（第 ${page} 页）` : '梵文陀罗尼与佛教真言全集目录'}</h1>
  <p class="subtitle iast">Sarva-Dhāraṇī-Kośa — Comprehensive Multilingual Buddhist Dhāraṇī &amp; Mantra Corpus</p>
  ${renderTldrBox({
    zh: '梵音宝典整合全球 30 大国际佛典数据库（房山石经、大正藏密教部、GRETIL、DSBC、84000、敦煌写本、高丽藏、甘珠尔/丹珠尔、南传巴利护卫经等），提供 14,522 条陀罗尼真言的四体梵文精校、古今汉语音译、原典功德双链及 48kHz 古典梵语神经语音跟诵。',
    en: 'The definitive open philological index of 14,522 Buddhist dhāraṇīs and mantras across 30 international canon and manuscript databases, with Siddhaṃ, Devanāgarī, IAST, IPA, Tang/modern Chinese phonetics, verified CBETA merit citations, and 48kHz Classical Sanskrit Neural VITS chanting.',
    citations: ['数据规模：14,522 条文献 / 123,388 句咒文', '协议：MERIT-SPEC v4.0 + 30 Global Databases'],
  })}
  ${renderSpaCta({
    href: '/?tab=canon-reader',
    label: '▶ 在交互式阅读器中打开（48kHz 梵音跟诵 / 28语对照 / AI 问答）',
    secondaryLinks: [
      { label: '按 30 国际数据库浏览', href: '/databases' },
      { label: '按原典功德分类检索', href: '/merits' },
      { label: '悉昙梵音与种子字学堂', href: '/phonetics' },
    ],
  })}
  ${page === 1 ? statStrip : ''}
  ${showFlagshipCards ? `<h2>核心经典陀罗尼与高频真言 · Flagship Dhāraṇīs &amp; Mantras (${featured.length})</h2><div class="card-grid">${cards}</div>` : ''}
  ${directorySection}
</article>`;

  const html = renderHtmlDocument({
    title:
      page > 1
        ? `梵文陀罗尼与佛教真言全集目录（第 ${page} 页） · Dhāraṇī Index`
        : '梵文陀罗尼与佛教真言全集目录（大悲咒/楞严咒/十小咒/尊胜咒）',
    description,
    keywords: '陀罗尼,梵文真言,大悲咒全文,楞严咒全文,佛顶尊胜陀罗尼,宝箧印陀罗尼,光明真言,十小咒,六字大明咒,往生咒,悉昙梵字,IAST,48kHz梵语跟诵',
    canonicalUrl,
    markdownUrl,
    prevUrl,
    nextUrl,
    ogType: 'website',
    breadcrumbs,
    jsonLd: buildDharaniHubSchema({ canonicalUrl, description, featured, stats, breadcrumbs }),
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
    const route = parseRouteRequest(context, '/dharani');
    if (route.isIndex) {
      return await renderDharaniHub(context, route);
    }

    // Path-based hub pagination & DB filtering: /dharani/page/:n, /dharani/db/:dbId, /dharani/db/:dbId/page/:n
    const pageMatch = route.slug.match(/^page\/(\d+)$/);
    if (pageMatch) {
      return await renderDharaniHub(context, route, { pathPage: parseInt(pageMatch[1], 10) });
    }
    const dbMatch = route.slug.match(/^db\/([a-z0-9_-]+)(?:\/page\/(\d+))?$/i);
    if (dbMatch) {
      return await renderDharaniHub(context, route, {
        pathDb: dbMatch[1],
        pathPage: dbMatch[2] ? parseInt(dbMatch[2], 10) : 1,
      });
    }

    const fallbackCanonical = buildCanonicalUrl(`/dharani/${encodePathSegment(route.slug)}`);
    const fallbackMd = buildMarkdownUrl(`/dharani/${encodePathSegment(route.slug)}`);

    if (route.isInvalid) {
      return route.wantsMarkdown
        ? buildMarkdownResponse(
            renderNotFoundMarkdown({ canonicalUrl: fallbackCanonical }),
            { canonicalUrl: fallbackCanonical, status: 404, noindex: true, method: route.method }
          )
        : buildHtmlResponse(
            renderNotFoundHtml({ canonicalUrl: fallbackCanonical, markdownUrl: fallbackMd }),
            { canonicalUrl: fallbackCanonical, markdownUrl: fallbackMd, status: 404, noindex: true, method: route.method }
          );
    }

    const resolved = await loadDharaniBySlugOrId(context, route.slug);
    if (!resolved || !resolved.entry) {
      const msg = `未在 14,522 条梵文陀罗尼库中找到标识为「${route.slug}」的条目。您可以前往陀罗尼总目浏览或直接全库检索。`;
      return route.wantsMarkdown
        ? buildMarkdownResponse(
            renderNotFoundMarkdown({
              title: `未找到陀罗尼条目：${route.slug} (404)`,
              message: msg,
              canonicalUrl: fallbackCanonical,
            }),
            { canonicalUrl: fallbackCanonical, status: 404, noindex: true, method: route.method }
          )
        : buildHtmlResponse(
            renderNotFoundHtml({
              title: `未找到陀罗尼条目：${route.slug}`,
              message: msg,
              canonicalUrl: fallbackCanonical,
              markdownUrl: fallbackMd,
              breadcrumbs: [
                { label: '首页', href: '/' },
                { label: '陀罗尼库', href: '/dharani' },
                { label: '未找到 (404)', href: fallbackCanonical },
              ],
            }),
            { canonicalUrl: fallbackCanonical, markdownUrl: fallbackMd, status: 404, noindex: true, method: route.method }
          );
    }

    const { entry, aliasRecord, aliases, canonicalSlug, canonicalPath } = resolved;

    // 301-consolidate raw flagship corpus IDs (e.g. /dharani/db1-fangshan-F27n1050_...) to canonical friendly slugs
    if (!route.wantsMarkdown && canonicalSlug && route.slug !== canonicalSlug) {
      const host = route.url.hostname.toLowerCase();
      const targetOrigin =
        host === 'sarvakosa.com' || host === 'www.sarvakosa.com' ? CANONICAL_ORIGIN : route.url.origin;
      return buildRedirectResponse(
        `${targetOrigin}/dharani/${encodePathSegment(canonicalSlug)}`,
        301,
        route.method
      );
    }

    const canonicalUrl = buildCanonicalUrl(canonicalPath);
    const markdownUrl = buildMarkdownUrl(canonicalPath);
    const isThinStub = entry.indexable === 0;

    // Fetch merits (try entry-specific -> entry.cbetaId -> aliasRecord.cbetaId) & up to 4 related entries in parallel
    const relatedIds = Array.isArray(entry.relatedIds) ? entry.relatedIds.slice(0, 6) : [];
    const aliasCbetaId =
      aliasRecord?.cbetaId && aliasRecord.cbetaId !== entry.cbetaId ? aliasRecord.cbetaId : null;
    const [entryMerit, canonMerit, aliasCanonMerit, spaAssets, ...relatedRaw] = await Promise.all([
      loadMeritProfile(context, entry.id),
      entry.cbetaId ? loadMeritProfile(context, `canon:${entry.cbetaId}`) : Promise.resolve(null),
      aliasCbetaId ? loadMeritProfile(context, `canon:${aliasCbetaId}`) : Promise.resolve(null),
      loadSpaShellManifest(context),
      ...relatedIds.slice(0, 4).map((rid) => loadDharaniById(context, rid)),
    ]);

    const meritProfile = entryMerit?.hasMerits
      ? entryMerit
      : canonMerit?.hasMerits
        ? canonMerit
        : aliasCanonMerit?.hasMerits
          ? aliasCanonMerit
          : null;
    const relatedEntries = relatedRaw.filter(Boolean).map((r) => ({
      ...r,
      slug: r.slug || aliases?.idToSlug?.[r.id] || undefined,
    }));

    // Clean, high-CTR SERP title resolution (never leak internal 【DB1·房山石经】 prefixes into flagship or primary H1/title)
    const cleanRawZh = cleanDharaniDisplayTitle(entry.titleSimp || entry.titleZh || entry.id);
    const titleZh = aliasRecord?.titleZh || cleanRawZh || entry.id;
    const titleTrad =
      aliasRecord?.titleTrad ||
      (entry.titleZh && cleanDharaniDisplayTitle(entry.titleZh) !== titleZh
        ? cleanDharaniDisplayTitle(entry.titleZh)
        : '');
    const titleSkt = aliasRecord?.titleSkt || entry.titleSkt || '';
    const titleEn = aliasRecord?.titleEn || entry.titleEn || '';
    const taishoNo = aliasRecord?.taishoNo || entry.taishoNo || '';
    const cbetaId = aliasRecord?.cbetaId || entry.cbetaId || '';
    const bija = aliasRecord?.bija || entry.bija || '';

    const { tldrZh, tldrEn } = synthesizeDharaniTldr(entry, aliasRecord, cleanRawZh);

    if (route.wantsMarkdown) {
      const md = renderDharaniDetailMarkdown({
        entry,
        aliasRecord,
        canonicalUrl,
        tldrZh,
        tldrEn,
        meritProfile,
        relatedEntries,
      });
      return buildMarkdownResponse(md, {
        canonicalUrl,
        noindex: isThinStub,
        method: route.method,
      });
    }

    const shortTaisho = taishoNo ? taishoNo.split('·')[0].trim() : '';
    const shortCleanZh = titleZh.length > 36 ? `${titleZh.slice(0, 35)}…` : titleZh;
    const pageTitle = aliasRecord?.shortTitleZh
      ? aliasRecord.shortTitleZh
      : aliasRecord
        ? `${shortCleanZh}全文注音与梵文对照${shortTaisho ? `（${shortTaisho}）` : ''}`
        : `${shortCleanZh}全文与梵文悉昙对照${shortTaisho ? `（${shortTaisho}）` : ''}`;

    const popularOpening = aliasRecord?.popularZh
      ? `原文：「${aliasRecord.popularZh.replace(/\s+/g, ' ').slice(0, 52)}…」`
      : '';
    const description = [tldrZh, popularOpening, tldrEn].filter(Boolean).join(' ').trim().slice(0, 310);

    const asciiTitleSkt = titleSkt ? stripDiacriticsAscii(titleSkt) : '';
    const keywords = [
      titleZh,
      titleTrad && titleTrad !== titleZh ? titleTrad : '',
      titleSkt,
      asciiTitleSkt && asciiTitleSkt.toLowerCase() !== titleSkt.toLowerCase() ? asciiTitleSkt : '',
      titleEn,
      taishoNo,
      cbetaId,
      entry.deity,
      ...(aliasRecord?.keywordsZh || []),
      ...(aliasRecord?.keywordsEn || []),
      '梵文陀罗尼',
      '悉昙梵字',
    ]
      .filter(Boolean)
      .slice(0, 18)
      .join(',');

    const breadcrumbs = [
      { label: '首页', href: '/' },
      { label: '陀罗尼库', href: '/dharani' },
      { label: shortCleanZh, href: canonicalPath },
    ];

    const spaHref = `/?dharani=${encodeURIComponent(entry.id)}`;
    const secondaryLinks = [];
    if (entry.chantable === 1) {
      secondaryLinks.push({
        label: '🔊 在交互工作台逐音节跟诵 (48kHz)',
        href: `${spaHref}&listen=1`,
      });
    }
    if (cbetaId) {
      secondaryLinks.push({
        label: `📖 查看所属原典大藏经 (${cbetaId})`,
        href: `/sutra/${encodePathSegment(cbetaId)}`,
      });
    }
    if (entry.dbId) {
      secondaryLinks.push({
        label: `🏛 来源数据库：${entry.dbLabel || entry.dbId}`,
        href: `/databases/${encodePathSegment(entry.dbId)}`,
      });
    }

    const metaPairs = [
      ['条目编号 / Entry ID', `<span class="mono">${escapeHtml(entry.id)}</span>`],
      [
        '来源数据库 / Database',
        entry.dbId
          ? `<a href="/databases/${escapeAttr(encodePathSegment(entry.dbId))}">${escapeHtml(entry.dbLabel || entry.dbId)}</a>`
          : escapeHtml(entry.dbLabel || '—'),
      ],
      ['藏经号 / Canon No.', escapeHtml(taishoNo || '—')],
      [
        'CBETA 原典编号',
        cbetaId
          ? `<a href="/sutra/${escapeAttr(encodePathSegment(cbetaId))}" class="mono">${escapeHtml(cbetaId)}</a>`
          : '—',
      ],
      ['历代译者 / Translator', escapeHtml(entry.translator || '—')],
      ['出处经典 / Sūtra Source', escapeHtml(entry.sutraSource || '—')],
      ['本尊 / Deity', escapeHtml(entry.deity || '—')],
      ['种子字 / Bīja', bija ? `<span class="iast">${escapeHtml(bija)}</span>` : '—'],
      [
        '咒句与语音 / Audio',
        `${formatNumber(entry.verseCount || 0)} 句 · ${entry.chantable === 1 ? '支持 48kHz 梵语神经跟诵' : '文献著录模式'}`,
      ],
      ['版本著录 / Edition', escapeHtml(entry.editionCitation || '—')],
    ];

    if (entry.sourceUrl && /^https?:\/\//i.test(entry.sourceUrl)) {
      metaPairs.push([
        '原典外链 / External Source',
        `<a href="${escapeAttr(safeHref(entry.sourceUrl))}" target="_blank" rel="noopener noreferrer">${escapeHtml(entry.sourceUrl)}</a>`,
      ]);
    }

    const metaGridHtml = `<section aria-label="文献著录元数据"><div class="meta-grid">${metaPairs
      .map(([k, v]) => `<dl class="meta-item"><dt>${escapeHtml(k)}</dt><dd>${v}</dd></dl>`)
      .join('')}</div></section>`;

    const editionNotesHtml =
      aliasRecord?.editionNotesZh || aliasRecord?.editionNotesEn
        ? `<section aria-labelledby="edition-heading">
  <h2 id="edition-heading">版本对勘与传承源流 · Textual Recensions &amp; Lineage</h2>
  ${aliasRecord.editionNotesZh ? `<p>${escapeHtml(aliasRecord.editionNotesZh)}</p>` : ''}
  ${aliasRecord.editionNotesEn ? `<p style="color:var(--muted);font-size:.94rem">${escapeHtml(aliasRecord.editionNotesEn)}</p>` : ''}
</section>`
        : '';

    const summaryHtml =
      entry.summaryZh || entry.tipsZh
        ? `<section aria-labelledby="summary-heading">
  <h2 id="summary-heading">经咒源流与读音校注 · Provenance &amp; Recitation Notes</h2>
  ${entry.summaryZh ? `<p>${escapeHtml(entry.summaryZh)}</p>` : ''}
  ${entry.tipsZh ? `<p><strong>诵持与梵音提示：</strong>${escapeHtml(entry.tipsZh)}</p>` : ''}
</section>`
        : '';

    const relatedHtml =
      relatedEntries.length > 0
        ? `<section aria-labelledby="related-heading">
  <h2 id="related-heading">相关陀罗尼与平行异本 · Related Dhāraṇīs</h2>
  <div class="card-grid">${relatedEntries
    .map((r) => {
      const relAlias = r.slug ? aliases?.featured?.find((f) => f.slug === r.slug) : null;
      const relTitle = relAlias?.titleZh || cleanDharaniDisplayTitle(r.titleSimp || r.titleZh || r.id);
      return `<a class="card" href="${escapeAttr(dharaniHref(r.slug || r.id))}">
    <div class="card-title">${escapeHtml(relTitle)}</div>
    <div class="card-sub iast">${escapeHtml([relAlias?.titleSkt || r.titleSkt, relAlias?.taishoNo || r.taishoNo || r.dbLabel].filter(Boolean).join(' · '))}</div>
  </a>`;
    })
    .join('')}</div>
</section>`
        : '';

    const badges = [
      entry.dbLabel ? { text: entry.dbLabel, cls: 'badge-accent' } : null,
      taishoNo ? { text: taishoNo, cls: 'badge-gold' } : null,
      entry.chantable === 1 ? { text: '48kHz 梵音可跟诵', cls: 'badge-gold' } : null,
      bija ? { text: `种子字 ${bija}`, cls: '' } : null,
    ].filter(Boolean);

    const subtitleClean = [
      titleSkt && !titleSkt.startsWith('Fangshan ') ? titleSkt : '',
      titleEn && !titleEn.startsWith('Fangshan Stone Canon') ? titleEn : '',
    ]
      .filter(Boolean)
      .join(' — ');

    const bodyHtml = `<article class="scholarly-doc">
  <div class="doc-kicker">${badges
    .map((b) => `<span class="badge ${escapeAttr(b.cls)}">${escapeHtml(b.text)}</span>`)
    .join('')}</div>
  <h1>${escapeHtml(titleZh)}${titleTrad && titleTrad !== titleZh ? ` <span style="font-weight:400;font-size:.72em;color:var(--muted)">(${escapeHtml(titleTrad)})</span>` : ''}</h1>
  ${subtitleClean ? `<p class="subtitle iast">${escapeHtml(subtitleClean)}</p>` : ''}
  ${renderTldrBox({
    zh: tldrZh,
    en: tldrEn,
    citations: [
      entry.editionCitation ? `文献著录：${entry.editionCitation}` : '',
      cbetaId ? `CBETA：${cbetaId}` : '',
      `Canonical: ${canonicalUrl}`,
    ],
  })}
  ${renderFullMantraTextBox({
    titleZh: titleZh.replace(/（[^）]+）/g, '').trim() || shortCleanZh,
    popularZh: aliasRecord?.popularZh || '',
    popularTrad: aliasRecord?.popularTrad || '',
    popularSource: aliasRecord?.popularSource || '',
    popularSktIast: aliasRecord?.popularSktIast || '',
    verses: entry.verses,
    chantable: entry.chantable,
  })}
  ${renderSpaCta({
    href: spaHref,
    label: '▶ 进入完整精读工作台（48kHz 梵音跟诵 / 28语对照 / AI 伴读）',
    secondaryLinks,
    enableInPlaceUpgrade: true,
  })}
  ${renderVerseTable(entry.verses, entry.verseCount, { chantable: entry.chantable })}
  ${editionNotesHtml}
  ${metaGridHtml}
  ${summaryHtml}
  ${renderHowToSection(aliasRecord?.howToSteps)}
  ${renderMeritQuotesSection(meritProfile)}
  ${relatedHtml}
  ${renderFaqSection(aliasRecord?.faq)}
</article>`;

    const jsonLd = buildDharaniDetailSchema({
      entry,
      aliasRecord,
      canonicalUrl,
      description,
      meritProfile,
      breadcrumbs,
    });

    const html = renderHtmlDocument({
      title: pageTitle,
      description,
      keywords,
      canonicalUrl,
      markdownUrl,
      robots: isThinStub ? ROBOTS_NOINDEX : ROBOTS_INDEX,
      ogType: 'article',
      breadcrumbs,
      jsonLd,
      bodyHtml,
      ssrBootstrap: {
        kind: 'dharani',
        entryId: entry.id,
        canonicalPath,
        spaHref,
        spaAssets,
      },
    });

    return buildHtmlResponse(html, {
      canonicalUrl,
      markdownUrl,
      noindex: isThinStub,
      method: route.method,
    });
  } catch (err) {
    console.error('[SSR 500]', 'functions/dharani/[[path]].js', context?.request?.url || '', err?.stack || String(err));
    const safeCanonical = `${CANONICAL_ORIGIN}/dharani`;
    return buildHtmlResponse(
      renderNotFoundHtml({
        title: '页面暂时无法加载',
        message: '服务器处理该陀罗尼条目时遇到临时异常，请稍后重试或返回陀罗尼全集目录。',
        canonicalUrl: safeCanonical,
      }),
      { canonicalUrl: safeCanonical, status: 500, noindex: true }
    );
  }
}

export const onRequestGet = onRequest;
export const onRequestHead = onRequest;
