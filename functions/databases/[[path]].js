/**
 * Cloudflare Pages Edge SSR Function: /databases & /databases/:dbId (+ .md / Accept: text/markdown)
 *
 * Showcases all 30 Global Buddhist Manuscript & Canon Databases (`DB1–DB30` + GRETIL + CBETA)
 * from `/seo/databases.json.gz`.
 */

import {
  CANONICAL_ORIGIN,
  buildCanonicalUrl,
  buildHtmlResponse,
  buildMarkdownResponse,
  buildMarkdownUrl,
  encodePathSegment,
  guardReadOnlyMethod,
  loadDatabases,
  maybeRedirectCanonical,
  parseRouteRequest,
} from '../../edge-lib/seoAssets.js';
import { buildDatabasesSchema } from '../../edge-lib/schemaOrg.js';
import {
  dharaniHref,
  escapeAttr,
  escapeHtml,
  formatNumber,
  renderHtmlDocument,
  renderNotFoundHtml,
  renderSpaCta,
  renderTldrBox,
  safeHref,
} from '../../edge-lib/htmlTemplate.js';
import {
  renderDatabaseDetailMarkdown,
  renderDatabasesHubMarkdown,
  renderNotFoundMarkdown,
} from '../../edge-lib/markdownTemplate.js';

async function renderDatabasesHub(context, route, databases) {
  const canonicalUrl = buildCanonicalUrl('/databases');
  const markdownUrl = buildMarkdownUrl('/databases');

  if (route.wantsMarkdown) {
    const md = renderDatabasesHubMarkdown({ canonicalUrl, databases });
    return buildMarkdownResponse(md, { canonicalUrl, method: route.method });
  }

  const totalEntries = databases.reduce((sum, d) => sum + (Number(d.count) || 0), 0);
  const totalChantable = databases.reduce((sum, d) => sum + (Number(d.chantableCount) || 0), 0);
  const description = `全球 ${databases.length || 30} 大国际佛典与梵藏写本数据库联盟目录：整合房山石经、大正藏、GRETIL、DSBC、84000、剑桥 CUDL、敦煌 IDP/BnF、尼泊尔 NGMCP、高丽藏 KABC、BDRC 丹珠尔与南传 SuttaCentral 巴利护卫经。`;

  const breadcrumbs = [
    { label: '首页', href: '/' },
    { label: '全球 30 大国际佛典数据库', href: '/databases' },
  ];

  // Group by tier preserving natural order
  const tiers = [];
  const tierMap = new Map();
  for (const d of databases) {
    const tierKey = d.tier || 'Global Databases';
    if (!tierMap.has(tierKey)) {
      const list = [];
      tierMap.set(tierKey, list);
      tiers.push([tierKey, list]);
    }
    tierMap.get(tierKey).push(d);
  }

  const tiersHtml = tiers
    .map(
      ([tierLabel, list]) => `<section aria-labelledby="tier-${escapeAttr(tierLabel)}">
  <h2 id="tier-${escapeAttr(tierLabel)}">${escapeHtml(tierLabel)} (${list.length})</h2>
  <div class="card-grid">${list
    .map(
      (d) => `<a class="card" href="/databases/${escapeAttr(encodePathSegment(d.id))}">
    <div class="card-title">${escapeHtml(d.nameZh)}</div>
    <div class="card-sub">${escapeHtml([d.nameEn, d.region].filter(Boolean).join(' · '))}</div>
    <p class="card-desc">${escapeHtml((d.focusZh || '').slice(0, 96))}</p>
    <div style="margin-top:8px;font-size:.8rem;color:var(--gold)">收录 ${formatNumber(d.count || 0)} 条 · 可跟诵 ${formatNumber(d.chantableCount || 0)} 条</div>
  </a>`
    )
    .join('')}</div>
</section>`
    )
    .join('\n');

  const bodyHtml = `<article class="scholarly-doc">
  <div class="doc-kicker">
    <span class="badge badge-accent">全球 ${databases.length || 30} 大国际佛典数据库</span>
    <span class="badge badge-gold">梵文 · 汉文 · 藏文 · 巴利 · 敦煌写本跨库互联</span>
  </div>
  <h1>全球 30 大国际佛典与写本数据库联盟</h1>
  <p class="subtitle">30 International Buddhist Canon &amp; Manuscript Databases Integrated into Sarva-Dhāraṇī-Kośa</p>
  ${renderTldrBox({
    zh: `梵音宝典打通横跨东亚、南亚、欧洲与北美的 ${databases.length || 30} 个权威学术佛典与写本库（总计 ${formatNumber(totalEntries || 14522)} 条文献记录，其中 ${formatNumber(totalChantable || 8537)} 条具备 48kHz 古典梵语跟诵能力），提供统一文献著录与原典外链核验。`,
    en: `Unified philological federation of ${databases.length || 30} premier Buddhist manuscript and canon archives worldwide (Fangshan, Taishō, GRETIL, DSBC, 84000, Cambridge CUDL, NGMCP, SAT, KABC, BDRC, SuttaCentral, and more).`,
    citations: ['开放学术索引：30 大数据库全链路溯源'],
  })}
  ${renderSpaCta({
    href: '/?tab=hub',
    label: '▶ 在交互式阅读器中切换与检索 30 大国际数据库',
    secondaryLinks: [
      { label: '阅读全球写本数据库深度导览专题', href: '/topic/global-buddhist-manuscript-databases' },
      { label: '浏览陀罗尼全集', href: '/dharani' },
    ],
  })}
  ${tiersHtml}
</article>`;

  const html = renderHtmlDocument({
    title: '全球 30 大国际佛典与写本数据库联盟 · 30 Global Buddhist Databases',
    description,
    keywords: '佛典数据库,房山石经,大正藏,GRETIL,DSBC,84000,CUDL,NGMCP,SAT大正藏,高丽藏,BDRC,SuttaCentral',
    canonicalUrl,
    markdownUrl,
    ogType: 'website',
    breadcrumbs,
    jsonLd: buildDatabasesSchema({ databases, canonicalUrl, description, breadcrumbs }),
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
    const route = parseRouteRequest(context, '/databases');
    const data = await loadDatabases(context);
    const databases = data.databases || [];

    if (route.isIndex) {
      return await renderDatabasesHub(context, route, databases);
    }

    const fallbackCanonical = buildCanonicalUrl(`/databases/${encodePathSegment(route.slug)}`);
    const fallbackMd = buildMarkdownUrl(`/databases/${encodePathSegment(route.slug)}`);
    const lower = route.slug.toLowerCase();
    const db = databases.find((d) => d.id === route.slug || d.id.toLowerCase() === lower);

    if (!db) {
      const msg = `未在 30 大国际佛典数据库联盟中找到编号「${route.slug}」。请返回数据库总目浏览。`;
      return route.wantsMarkdown
        ? buildMarkdownResponse(
            renderNotFoundMarkdown({
              title: `未找到数据库：${route.slug} (404)`,
              message: msg,
              canonicalUrl: fallbackCanonical,
            }),
            { canonicalUrl: fallbackCanonical, status: 404, noindex: true, method: route.method }
          )
        : buildHtmlResponse(
            renderNotFoundHtml({
              title: `未找到佛典数据库：${route.slug}`,
              message: msg,
              canonicalUrl: fallbackCanonical,
              markdownUrl: fallbackMd,
              breadcrumbs: [
                { label: '首页', href: '/' },
                { label: '国际数据库', href: '/databases' },
                { label: '未找到 (404)', href: fallbackCanonical },
              ],
            }),
            { canonicalUrl: fallbackCanonical, markdownUrl: fallbackMd, status: 404, noindex: true, method: route.method }
          );
    }

    const canonicalPath = `/databases/${encodePathSegment(db.id)}`;
    const canonicalUrl = buildCanonicalUrl(canonicalPath);
    const markdownUrl = buildMarkdownUrl(canonicalPath);

    if (route.wantsMarkdown) {
      const md = renderDatabaseDetailMarkdown({ db, canonicalUrl });
      return buildMarkdownResponse(md, { canonicalUrl, method: route.method });
    }

    const description = `${db.nameZh}（${db.nameEn}）— 隶属 ${db.tier || '全球佛典联盟'}（${db.region || ''}），在梵音宝典收录 ${formatNumber(db.count || 0)} 条佛典文献（含 ${formatNumber(db.chantableCount || 0)} 条 48kHz 梵语跟诵）。${db.focusZh || ''}`.slice(0, 315);

    const breadcrumbs = [
      { label: '首页', href: '/' },
      { label: '国际数据库', href: '/databases' },
      { label: db.nameZh, href: canonicalPath },
    ];

    const samples = Array.isArray(db.sampleEntries) ? db.sampleEntries : [];
    const isCbetaCanon = db.id === 'cbeta_canon';
    const sampleRows = samples
      .map((e) => {
        const entryHref = isCbetaCanon
          ? `/sutra/${encodePathSegment(e.id)}`
          : dharaniHref(e.slug || e.id);
        return `<tr>
  <td><a href="${escapeAttr(entryHref)}"><strong>${escapeHtml(e.titleZh || e.id)}</strong></a></td>
  <td class="iast">${escapeHtml(e.titleSkt || '—')}</td>
  <td class="mono">${escapeHtml(e.taishoNo || '—')}</td>
  <td class="mono"><a href="${escapeAttr(entryHref)}">${isCbetaCanon ? '阅读原典 →' : '查看校勘 →'}</a></td>
</tr>`;
      })
      .join('\n');

    const siblingPills = databases
      .filter((d) => d.id !== db.id)
      .slice(0, 14)
      .map(
        (d) =>
          `<li><a href="/databases/${escapeAttr(encodePathSegment(d.id))}">${escapeHtml(d.nameZh)}</a></li>`
      )
      .join('');

    const bodyHtml = `<article class="scholarly-doc">
  <div class="doc-kicker">
    <span class="badge badge-accent mono">${escapeHtml(db.id)}</span>
    ${db.tier ? `<span class="badge badge-gold">${escapeHtml(db.tier)}</span>` : ''}
    ${db.region ? `<span class="badge">${escapeHtml(db.region)}</span>` : ''}
  </div>
  <h1>${escapeHtml(db.nameZh)}</h1>
  <p class="subtitle">${escapeHtml(db.nameEn || '')}</p>
  ${renderTldrBox({
    zh: `${db.nameZh}（${db.region || '国际学术库'}）在梵音宝典收录 ${formatNumber(db.count || 0)} 条文献（其中 ${formatNumber(db.chantableCount || 0)} 条支持 48kHz 古典梵语神经跟诵）。学术侧重：${db.focusZh || '权威佛典与写本数字化整理。'}`,
    en: `${db.nameEn} (${db.tier || 'International Buddhist Archive'}, ${db.region || 'Global'}): ${formatNumber(db.count || 0)} records indexed in Sarva-Dhāraṇī-Kośa (${formatNumber(db.chantableCount || 0)} chantable in 48kHz Classical Sanskrit).`,
    citations: [
      `数据库标识：${db.id}`,
      db.officialUrl ? `官方站点：${db.officialUrl}` : '',
    ],
  })}
  ${renderSpaCta({
    href: `/?tab=hub&db=${encodeURIComponent(db.id)}`,
    label: `▶ 在交互式阅读器中筛选浏览「${db.nameZh}」全部文献`,
    secondaryLinks: [
      ...(db.officialUrl && /^https?:\/\//i.test(db.officialUrl)
        ? [{ label: '🌐 访问原始学术数据库官网 ↗', href: db.officialUrl }]
        : []),
      { label: '返回 30 大国际数据库总目', href: '/databases' },
    ],
  })}
  <div class="meta-grid">
    <dl class="meta-item"><dt>数据库编号</dt><dd class="mono">${escapeHtml(db.id)}</dd></dl>
    <dl class="meta-item"><dt>联盟层级 / Tier</dt><dd>${escapeHtml(db.tier || '—')}</dd></dl>
    <dl class="meta-item"><dt>地区 / 机构</dt><dd>${escapeHtml(db.region || '—')}</dd></dl>
    <dl class="meta-item"><dt>收录规模</dt><dd>${formatNumber(db.count || 0)} 条文献（${formatNumber(db.chantableCount || 0)} 条支持梵音跟诵）</dd></dl>
    ${db.officialUrl && /^https?:\/\//i.test(db.officialUrl) ? `<dl class="meta-item"><dt>官方门户</dt><dd><a href="${escapeAttr(safeHref(db.officialUrl))}" target="_blank" rel="noopener noreferrer">${escapeHtml(db.officialUrl)}</a></dd></dl>` : ''}
  </div>
  ${samples.length > 0 ? `<section aria-labelledby="samples-heading">
    <h2 id="samples-heading">代表性收录经咒与写本 · Representative Entries (${samples.length})</h2>
    <div class="table-wrap">
      <table>
        <thead><tr><th>文献标题</th><th>梵文 IAST</th><th>藏经号</th><th>详页</th></tr></thead>
        <tbody>${sampleRows}</tbody>
      </table>
    </div>
  </section>` : ''}
  <section aria-labelledby="other-dbs">
    <h2 id="other-dbs">其他国际佛典数据库 · Partner Archives</h2>
    <ul class="pill-list">${siblingPills}</ul>
  </section>
</article>`;

    const html = renderHtmlDocument({
      title: `${db.nameZh} (${db.nameEn}) — 国际佛典数据库档案`,
      description,
      keywords: [db.nameZh, db.nameEn, db.id, db.region, '佛典数据库', '梵文写本'].filter(Boolean).join(','),
      canonicalUrl,
      markdownUrl,
      ogType: 'article',
      breadcrumbs,
      jsonLd: buildDatabasesSchema({ db, databases, canonicalUrl, description, breadcrumbs }),
      bodyHtml,
    });

    return buildHtmlResponse(html, { canonicalUrl, markdownUrl, method: route.method });
  } catch (err) {
    console.error('[SSR 500]', 'functions/databases/[[path]].js', context?.request?.url || '', err?.stack || String(err));
    const safeCanonical = `${CANONICAL_ORIGIN}/databases`;
    return buildHtmlResponse(
      renderNotFoundHtml({
        title: '数据库档案暂时无法加载',
        message: '加载国际数据库档案时遇到临时异常，请返回总目重试。',
        canonicalUrl: safeCanonical,
      }),
      { canonicalUrl: safeCanonical, status: 500, noindex: true }
    );
  }
}

export const onRequestGet = onRequest;
export const onRequestHead = onRequest;
