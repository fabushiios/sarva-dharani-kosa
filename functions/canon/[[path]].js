/**
 * Cloudflare Pages Edge SSR Function: /canon & /canon/:bulei (+ .md / Accept: text/markdown)
 *
 * Renders the 21 CBETA Canon Divisions (`CBETA_BULEI_LIST`) and paginated scripture listings
 * from `/seo/site-pages.json.gz` and `/seo/canon-catalog.json.gz`.
 */

import {
  CANONICAL_ORIGIN,
  buildCanonicalUrl,
  buildHtmlResponse,
  buildMarkdownResponse,
  buildMarkdownUrl,
  encodePathSegment,
  guardReadOnlyMethod,
  loadCanonCatalog,
  loadSitePages,
  maybeRedirectCanonical,
  parseRouteRequest,
} from '../../edge-lib/seoAssets.js';
import { buildCanonSchema } from '../../edge-lib/schemaOrg.js';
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
  renderCanonBuleiMarkdown,
  renderCanonHubMarkdown,
  renderNotFoundMarkdown,
} from '../../edge-lib/markdownTemplate.js';

const PAGE_SIZE = 60;

const FALLBACK_BULEI_LIST = [
  { id: 'mikkyo', nameZh: '密教部类', nameEn: 'Esoteric / Mikkyō Division', descriptionZh: 'T18–T21 · 密宗根本续部、房山石经密咒与梵藏陀罗尼经轨。' },
  { id: 'prajna', nameZh: '般若部类', nameEn: 'Prajñāpāramitā Division', descriptionZh: 'T05–T08 · 大般若经、金刚经、心经等般若空性经典。' },
  { id: 'lotus', nameZh: '法华部类', nameEn: 'Lotus Sūtra Division', descriptionZh: 'T09a · 妙法莲华经及法华三部经系。' },
  { id: 'avatamsaka', nameZh: '华严部类', nameEn: 'Avataṃsaka Division', descriptionZh: 'T09b–T10 · 大方广佛华严经六十卷、八十卷与四十卷普贤行愿品。' },
  { id: 'pureland', nameZh: '净土宗部类', nameEn: 'Pure Land Division', descriptionZh: 'T12 · T47 · T83 · 净土三经五经及历代净土祖师著疏。' },
  { id: 'chan', nameZh: '禅宗部类', nameEn: 'Chan / Zen Division', descriptionZh: 'T47–T48 · T80–T82 · 六祖坛经、历代禅师语录与传灯录。' },
  { id: 'agama', nameZh: '阿含部类', nameEn: 'Āgama Division', descriptionZh: 'T01–T02 · 四阿含经与南传尼柯耶早期佛典。' },
  { id: 'jataka', nameZh: '本缘部类', nameEn: 'Jātaka & Avadāna Division', descriptionZh: 'T03–T04 · 佛本生故事、譬喻经与佛陀本传。' },
  { id: 'ratnakuta', nameZh: '宝积部类', nameEn: 'Ratnakūṭa Division', descriptionZh: 'T11–T12a · 大宝积经四十九会诸大乘经典。' },
  { id: 'nirvana', nameZh: '涅槃部类', nameEn: 'Nirvāṇa Division', descriptionZh: 'T12b · 大般涅槃经与如来藏常住佛性经典。' },
  { id: 'mahasamghata', nameZh: '大集部类', nameEn: 'Mahāsaṃnipāta Division', descriptionZh: 'T13 · 大方等大集经、地藏十轮经与地藏本愿经。' },
  { id: 'sutra-samnipata', nameZh: '经集部类', nameEn: 'Sūtra-saṃnipāta Division', descriptionZh: 'T14–T17 · 药师经、维摩诘经、楞伽经、圆觉经、金光明经等。' },
  { id: 'vinaya', nameZh: '律部类', nameEn: 'Vinaya Division', descriptionZh: 'T22–T24 · 声闻四部广律、梵网经与菩萨戒本。' },
  { id: 'sutra-sastra', nameZh: '释经论部类', nameEn: 'Sūtra Commentaries Division', descriptionZh: 'T25–T26a · 大智度论、十地经论等大乘释经大论。' },
  { id: 'abhidharma', nameZh: '毗昙部类', nameEn: 'Abhidharma Division', descriptionZh: 'T26b–T29 · 阿毗达磨大毗婆沙论与俱舍论。' },
  { id: 'madhyamaka', nameZh: '中观部类', nameEn: 'Madhyamaka Division', descriptionZh: 'T30a · 龙树中论、十二门论、百论与三论宗典籍。' },
  { id: 'yogacara', nameZh: '瑜伽部类', nameEn: 'Yogācāra Division', descriptionZh: 'T30b–T31 · 瑜伽师地论、摄大乘论与成唯识论。' },
  { id: 'sastra-samnipata', nameZh: '论集部类', nameEn: 'Śāstra-saṃnipāta Division', descriptionZh: 'T32 · 大乘起信论、宝性论与诸大乘宗论。' },
  { id: 'history', nameZh: '史传与目录部类', nameEn: 'History & Catalogues Division', descriptionZh: 'T49–T52 · T55 · 高僧传、历代佛典目录与佛教史传。' },
  { id: 'encyclopedia', nameZh: '事汇与悉昙部类', nameEn: 'Encyclopedias & Siddhaṃ Division', descriptionZh: 'T53–T54 · T84 · 翻译名义集、一切经音义及悉昙字书。' },
  { id: 'dunhuang-extra', nameZh: '新编与古逸部类', nameEn: 'Dunhuang & Apocrypha Division', descriptionZh: 'T85 敦煌古逸写本、丝路梵本与藏外文献。' },
];

function resolveBuleiList(sitePages, catalog) {
  const fromSite = Array.isArray(sitePages?.buleiList) && sitePages.buleiList.length > 0
    ? sitePages.buleiList
    : FALLBACK_BULEI_LIST;

  const counts = new Map();
  for (const s of catalog) {
    if (s && s.bulei) counts.set(s.bulei, (counts.get(s.bulei) || 0) + 1);
  }
  return fromSite.map((b) => ({
    ...b,
    nameZh: b.nameZh || b.labelZh || b.id,
    nameEn: b.nameEn || b.id,
    sutraCount: b.sutraCount || counts.get(b.id) || 0,
  }));
}

async function renderCanonHub(context, route, buleiList, totalSutras) {
  const canonicalUrl = buildCanonicalUrl('/canon');
  const markdownUrl = buildMarkdownUrl('/canon');

  if (route.wantsMarkdown) {
    const md = renderCanonHubMarkdown({ canonicalUrl, buleiList, totalSutras });
    return buildMarkdownResponse(md, { canonicalUrl, method: route.method });
  }

  const description = `CBETA 汉文大藏经二十一部类总目：系统索引密教部、般若部、法华部、华严部、净土部、禅宗部、阿含部、中观瑜伽唯识等 ${formatNumber(totalSutras)} 部佛典，支持原典校读、功德核验与 28 语白话对照。`;
  const breadcrumbs = [
    { label: '首页', href: '/' },
    { label: '大藏经二十一部类', href: '/canon' },
  ];

  const cardsHtml = buleiList
    .map(
      (b) => `<a class="card" href="/canon/${escapeAttr(encodePathSegment(b.id))}">
  <div class="card-title">${escapeHtml(b.nameZh)} <span class="badge badge-gold">${formatNumber(b.sutraCount)} 部</span></div>
  <div class="card-sub">${escapeHtml(b.nameEn)}</div>
  <p class="card-desc">${escapeHtml(b.descriptionZh || '')}</p>
</a>`
    )
    .join('\n');

  const bodyHtml = `<article class="scholarly-doc">
  <div class="doc-kicker">
    <span class="badge badge-accent">CBETA 汉文大藏经</span>
    <span class="badge badge-gold">21 部类体系 · ${escapeHtml(formatNumber(totalSutras))} 部经典</span>
  </div>
  <h1>CBETA 大藏经二十一部类总目</h1>
  <p class="subtitle">21 Canonical Divisions of the Chinese Buddhist Tripiṭaka — Mikkyō, Prajñā, Lotus, Avataṃsaka, Pure Land, Chan &amp; More</p>
  ${renderTldrBox({
    zh: `按传统大藏经二十一部类架构组织全部 ${formatNumber(totalSutras)} 部 CBETA 经典，涵盖密教、般若、法华、华严、净土、禅宗、阿含、律藏及中观唯识诸论，每部经典均直通原典全文、MERIT-SPEC v4.0 功德经证与 28 语对照阅读器。`,
    en: `Explore all ${formatNumber(totalSutras)} CBETA Buddhist scriptures organized across 21 canonical divisions, from Esoteric Mikkyō (T18–T21) and Prajñāpāramitā to Pure Land, Chan, Madhyamaka, and Yogācāra.`,
    citations: ['部类标准：大正新修大藏经与 CBETA 21 部类体系'],
  })}
  ${renderSpaCta({
    href: '/?tab=canon-library',
    label: '▶ 在交互式阅读器中按部类浏览全藏经（28语白话对照 / 全经检索）',
    secondaryLinks: [
      { label: '查看全部 5,017 部藏经总表', href: '/sutra' },
      { label: '阅读 CBETA 大正藏检索指南专题', href: '/topic/cbeta-taisho-tripitaka-guide' },
    ],
  })}
  <h2>二十一部类导航 · 21 Canon Divisions</h2>
  <div class="card-grid">${cardsHtml}</div>
</article>`;

  const html = renderHtmlDocument({
    title: 'CBETA 汉文大藏经二十一部类总目 · 21 Buddhist Canon Divisions',
    description,
    keywords: '大藏经部类,密教部,般若部,法华部,华严部,净土部,禅宗部,阿含部,唯识部,CBETA大正藏',
    canonicalUrl,
    markdownUrl,
    ogType: 'website',
    breadcrumbs,
    jsonLd: buildCanonSchema({ buleiList, totalSutras, canonicalUrl, description, breadcrumbs }),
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
    const route = parseRouteRequest(context, '/canon');
    const [sitePages, catalog] = await Promise.all([
      loadSitePages(context),
      loadCanonCatalog(context),
    ]);
    const buleiList = resolveBuleiList(sitePages, catalog);
    const totalAllSutras = catalog.length || sitePages?.stats?.totalSutras || 5017;

    if (route.isIndex) {
      return await renderCanonHub(context, route, buleiList, totalAllSutras);
    }

    const fallbackCanonical = buildCanonicalUrl(`/canon/${encodePathSegment(route.slug)}`);
    const fallbackMd = buildMarkdownUrl(`/canon/${encodePathSegment(route.slug)}`);
    const lower = route.slug.toLowerCase();
    const bulei = buleiList.find((b) => b.id === route.slug || b.id.toLowerCase() === lower);

    if (!bulei) {
      const msg = `未找到编号为「${route.slug}」的大藏经部类。请返回二十一部类总目选择（如 mikkyo、prajna、lotus、pureland、chan）。`;
      return route.wantsMarkdown
        ? buildMarkdownResponse(
            renderNotFoundMarkdown({
              title: `未找到大藏经部类：${route.slug} (404)`,
              message: msg,
              canonicalUrl: fallbackCanonical,
            }),
            { canonicalUrl: fallbackCanonical, status: 404, noindex: true, method: route.method }
          )
        : buildHtmlResponse(
            renderNotFoundHtml({
              title: `未找到大藏经部类：${route.slug}`,
              message: msg,
              canonicalUrl: fallbackCanonical,
              markdownUrl: fallbackMd,
              breadcrumbs: [
                { label: '首页', href: '/' },
                { label: '大藏经部类', href: '/canon' },
                { label: '未找到 (404)', href: fallbackCanonical },
              ],
            }),
            { canonicalUrl: fallbackCanonical, markdownUrl: fallbackMd, status: 404, noindex: true, method: route.method }
          );
    }

    const matchingSutras = catalog
      .filter((s) => s.bulei === bulei.id)
      .sort((a, b) => {
        const sA = (a.col === 'T' ? 4 : 0) + (a.hm ? 2 : 0) + (a.dh > 0 ? 1 : 0);
        const sB = (b.col === 'T' ? 4 : 0) + (b.hm ? 2 : 0) + (b.dh > 0 ? 1 : 0);
        if (sB !== sA) return sB - sA;
        return String(a.id || '').localeCompare(String(b.id || ''));
      });

    const totalCount = matchingSutras.length || bulei.sutraCount || 0;
    const totalPages = Math.max(1, Math.ceil(matchingSutras.length / PAGE_SIZE));
    const rawPage = parseInt(route.url.searchParams.get('page') || '1', 10);
    const page = Number.isFinite(rawPage) && rawPage >= 1 ? Math.min(rawPage, totalPages) : 1;
    const slice = matchingSutras.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE);

    const basePath = `/canon/${encodePathSegment(bulei.id)}`;
    const canonicalPath = page > 1 ? `${basePath}?page=${page}` : basePath;
    const canonicalUrl = `${CANONICAL_ORIGIN}${canonicalPath}`;
    const markdownUrl = buildMarkdownUrl(basePath);

    if (route.wantsMarkdown) {
      const md = renderCanonBuleiMarkdown({
        bulei,
        sutras: slice,
        totalCount,
        canonicalUrl: buildCanonicalUrl(basePath),
        page,
      });
      return buildMarkdownResponse(md, {
        canonicalUrl: buildCanonicalUrl(basePath),
        method: route.method,
      });
    }

    const description = `CBETA 大藏经「${bulei.nameZh}」（${bulei.nameEn}）共收录 ${formatNumber(totalCount)} 部经典。${bulei.descriptionZh || ''}`.slice(0, 315);
    const breadcrumbs = [
      { label: '首页', href: '/' },
      { label: '大藏经部类', href: '/canon' },
      { label: bulei.nameZh, href: basePath },
    ];

    const rowsHtml = slice
      .map((s) => {
        const t = s.tS || s.t || s.id;
        return `<tr>
  <td class="mono"><a href="/sutra/${escapeAttr(encodePathSegment(s.id))}">${escapeHtml(s.id)}</a></td>
  <td><a href="/sutra/${escapeAttr(encodePathSegment(s.id))}"><strong>${escapeHtml(t)}</strong></a></td>
  <td>${escapeHtml(s.by || '—')}</td>
  <td class="mono">${formatNumber(s.ch || 0)}</td>
  <td class="mono">${formatNumber(s.dh || 0)}</td>
  <td>${escapeHtml((s.ms || '').slice(0, 56) || (s.hm ? '含原典功德经证' : '—'))}</td>
</tr>`;
      })
      .join('\n');

    const siblingPills = buleiList
      .filter((b) => b.id !== bulei.id)
      .map(
        (b) =>
          `<li><a href="/canon/${escapeAttr(encodePathSegment(b.id))}">${escapeHtml(b.nameZh)}</a></li>`
      )
      .join('');

    const bodyHtml = `<article class="scholarly-doc">
  <div class="doc-kicker">
    <span class="badge badge-accent">CBETA 藏经部类</span>
    <span class="badge badge-gold">${escapeHtml(formatNumber(totalCount))} 部经典</span>
  </div>
  <h1>CBETA 大藏经 · ${escapeHtml(bulei.nameZh)}</h1>
  <p class="subtitle">${escapeHtml(bulei.nameEn)}</p>
  ${renderTldrBox({
    zh: bulei.descriptionZh || `收录 CBETA 汉文大藏经「${bulei.nameZh}」全部 ${formatNumber(totalCount)} 部经典，提供原文校读、MERIT-SPEC v4.0 功德核验与 28 语白话对照。`,
    en: `${bulei.nameEn} of the CBETA Chinese Buddhist Canon (${formatNumber(totalCount)} scriptures), with verified verbatim merit quotes and 28-language parallel reading.`,
    citations: [`部类标识：${bulei.id}`, `收录规模：${formatNumber(totalCount)} 部`],
  })}
  ${renderSpaCta({
    href: '/?tab=canon-library',
    label: `▶ 在交互式阅读器中研读「${bulei.nameZh}」原典与 28 语译文`,
    secondaryLinks: [{ label: '返回二十一部类总目', href: '/canon' }],
  })}
  <h2>本部类经典目录（第 ${page} / ${totalPages} 页 · 共 ${formatNumber(totalCount)} 部）</h2>
  <div class="table-wrap">
    <table>
      <thead><tr><th>CBETA ID</th><th>经名</th><th>译者 / 作者</th><th>字数</th><th>陀罗尼</th><th>功德概览</th></tr></thead>
      <tbody>${rowsHtml || '<tr><td colspan="6">本部类暂无索引条目</td></tr>'}</tbody>
    </table>
  </div>
  ${renderPagination(basePath, page, totalPages)}
  <section aria-labelledby="other-bulei">
    <h2 id="other-bulei">其他大藏经部类 · Other Canon Divisions</h2>
    <ul class="pill-list">${siblingPills}</ul>
  </section>
</article>`;

    const buildPageUrl = (p) =>
      p <= 1 ? `${CANONICAL_ORIGIN}${basePath}` : `${CANONICAL_ORIGIN}${basePath}?page=${p}`;
    const prevUrl = page > 1 ? buildPageUrl(page - 1) : '';
    const nextUrl = page < totalPages ? buildPageUrl(page + 1) : '';

    const html = renderHtmlDocument({
      title: `CBETA ${bulei.nameZh}（${bulei.nameEn}）— 大藏经部类目录`,
      description,
      keywords: [bulei.nameZh, bulei.nameEn, 'CBETA', '大藏经', '大正藏'].join(','),
      canonicalUrl,
      markdownUrl,
      prevUrl,
      nextUrl,
      ogType: 'website',
      breadcrumbs,
      jsonLd: buildCanonSchema({
        bulei,
        buleiList,
        sutras: slice,
        totalSutras: totalCount,
        canonicalUrl,
        description,
        breadcrumbs,
      }),
      bodyHtml,
    });

    return buildHtmlResponse(html, { canonicalUrl, markdownUrl, method: route.method });
  } catch (err) {
    console.error('[SSR 500]', 'functions/canon/[[path]].js', context?.request?.url || '', err?.stack || String(err));
    const safeCanonical = `${CANONICAL_ORIGIN}/canon`;
    return buildHtmlResponse(
      renderNotFoundHtml({
        title: '大藏经部类页面暂时无法加载',
        message: '加载大藏经部类数据时发生临时异常，请返回总目重试。',
        canonicalUrl: safeCanonical,
      }),
      { canonicalUrl: safeCanonical, status: 500, noindex: true }
    );
  }
}

export const onRequestGet = onRequest;
export const onRequestHead = onRequest;
