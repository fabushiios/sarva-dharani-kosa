/**
 * Cloudflare Pages Edge SSR Function: /dharani & /dharani/:slugOrId (+ .md / Accept: text/markdown)
 */

import {
  CANONICAL_ORIGIN,
  ROBOTS_INDEX,
  ROBOTS_NOINDEX,
  buildCanonicalUrl,
  buildHtmlResponse,
  buildMarkdownResponse,
  buildMarkdownUrl,
  encodePathSegment,
  guardReadOnlyMethod,
  loadDharaniAliases,
  loadDharaniById,
  loadDharaniBySlugOrId,
  loadMeritProfile,
  loadSitePages,
  maybeRedirectCanonical,
  parseRouteRequest,
} from '../../edge-lib/seoAssets.js';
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
  renderHtmlDocument,
  renderHowToSection,
  renderMeritQuotesSection,
  renderNotFoundHtml,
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

function synthesizeDharaniTldr(entry, aliasRecord) {
  const titleZh = entry.titleSimp || entry.titleZh || entry.id;
  const tldrZh =
    aliasRecord?.tldrZh ||
    [
      `《${titleZh}》`,
      entry.titleSkt ? `（梵文：${entry.titleSkt}）` : '',
      entry.sutraSource ? `出自${entry.sutraSource}` : '',
      entry.translator ? `，${entry.translator}` : '',
      entry.deity ? `，本尊为${entry.deity}` : '',
      entry.bija ? `，种子字为 ${entry.bija}` : '',
      entry.verseCount ? `，共收录 ${entry.verseCount} 句多体梵文对照咒文` : '',
      entry.chantable === 1 ? '，支持 48kHz 古典梵语神经语音同步跟诵。' : '。',
      entry.summaryZh ? ` ${entry.summaryZh.slice(0, 140)}` : '',
    ]
      .join('')
      .trim();

  const tldrEn =
    aliasRecord?.tldrEn ||
    [
      entry.titleEn || entry.titleSkt || titleZh,
      entry.taishoNo ? `(${entry.taishoNo})` : '',
      entry.deity ? `associated with ${entry.deity}` : '',
      entry.dbLabel ? `from ${entry.dbLabel}` : '',
      entry.verseCount ? `featuring ${entry.verseCount} multi-script verses (Siddhaṃ, Devanāgarī, IAST, IPA & Chinese phonetics)` : '',
      entry.chantable === 1 ? 'with 48kHz Classical Sanskrit Neural VITS chanting.' : '.',
    ]
      .filter(Boolean)
      .join(' ')
      .replace(/\s+\./g, '.');

  return { tldrZh, tldrEn };
}

async function renderDharaniHub(context, route) {
  const [aliases, sitePages] = await Promise.all([
    loadDharaniAliases(context),
    loadSitePages(context),
  ]);
  const featured = Array.isArray(aliases?.featured) ? aliases.featured : [];
  const stats = sitePages?.stats || {};
  const canonicalUrl = buildCanonicalUrl('/dharani');
  const markdownUrl = buildMarkdownUrl('/dharani');

  if (route.wantsMarkdown) {
    const md = renderDharaniHubMarkdown({ canonicalUrl, featured, stats });
    return buildMarkdownResponse(md, { canonicalUrl, method: route.method });
  }

  const description = `梵音宝典收录横跨全球 30 大国际佛典数据库的 ${formatNumber(stats.totalDharanis || 14522)} 条梵文陀罗尼与真言（${formatNumber(stats.chantableDharanis || 8537)} 部支持 48kHz 古典梵语神经语音跟诵），涵盖大悲咒、楞严咒、佛顶尊胜、宝箧印、大随求、光明真言、十小咒与南传巴利护卫经。`;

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

  const cards = featured
    .map(
      (f) => `<a class="card" href="${escapeAttr(dharaniHref(f.slug))}">
  <div class="card-title">${escapeHtml(f.titleZh || f.slug)}</div>
  <div class="card-sub iast">${escapeHtml([f.titleSkt, f.taishoNo || f.cbetaId].filter(Boolean).join(' · '))}</div>
  <p class="card-desc">${escapeHtml(f.tldrZh ? f.tldrZh.slice(0, 96) : f.titleEn || '')}</p>
</a>`
    )
    .join('\n');

  const bodyHtml = `<article class="scholarly-doc">
  <div class="doc-kicker">
    <span class="badge badge-accent">14,522 条梵文陀罗尼全集</span>
    <span class="badge badge-gold">悉昙 · 天城文 · IAST · IPA · 48kHz 梵音</span>
  </div>
  <h1>梵文陀罗尼与佛教真言全集目录</h1>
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
  ${statStrip}
  <h2>核心经典陀罗尼与高频真言 · Flagship Dhāraṇīs &amp; Mantras (${featured.length})</h2>
  <div class="card-grid">${cards || '<p>正在载入精选陀罗尼索引…</p>'}</div>
</article>`;

  const html = renderHtmlDocument({
    title: '梵文陀罗尼与佛教真言全集目录 · Dhāraṇī & Mantra Index',
    description,
    keywords: '陀罗尼,梵文真言,大悲咒,楞严咒,佛顶尊胜陀罗尼,宝箧印陀罗尼,光明真言,十小咒,悉昙梵字,IAST,48kHz梵语跟诵',
    canonicalUrl,
    markdownUrl,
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

    const { entry, aliasRecord, aliases, canonicalPath } = resolved;
    const canonicalUrl = buildCanonicalUrl(canonicalPath);
    const markdownUrl = buildMarkdownUrl(canonicalPath);
    const isThinStub = entry.indexable === 0;

    // Fetch merits (try entry-specific -> entry.cbetaId -> aliasRecord.cbetaId) & up to 4 related entries in parallel
    const relatedIds = Array.isArray(entry.relatedIds) ? entry.relatedIds.slice(0, 6) : [];
    const aliasCbetaId =
      aliasRecord?.cbetaId && aliasRecord.cbetaId !== entry.cbetaId ? aliasRecord.cbetaId : null;
    const [entryMerit, canonMerit, aliasCanonMerit, ...relatedRaw] = await Promise.all([
      loadMeritProfile(context, entry.id),
      entry.cbetaId ? loadMeritProfile(context, `canon:${entry.cbetaId}`) : Promise.resolve(null),
      aliasCbetaId ? loadMeritProfile(context, `canon:${aliasCbetaId}`) : Promise.resolve(null),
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

    const { tldrZh, tldrEn } = synthesizeDharaniTldr(entry, aliasRecord);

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

    const titleZh = entry.titleSimp || entry.titleZh || entry.id;
    const pageTitle = [titleZh, entry.titleSkt, entry.taishoNo].filter(Boolean).join(' · ');
    const description = `${tldrZh} ${tldrEn}`.trim().slice(0, 310);
    const keywords = [
      titleZh,
      entry.titleZh !== titleZh ? entry.titleZh : '',
      entry.titleSkt,
      entry.titleEn,
      entry.taishoNo,
      entry.cbetaId,
      entry.deity,
      ...(aliasRecord?.keywordsZh || []),
      ...(aliasRecord?.keywordsEn || []),
      '梵文陀罗尼',
      '悉昙梵字',
    ]
      .filter(Boolean)
      .slice(0, 16)
      .join(',');

    const breadcrumbs = [
      { label: '首页', href: '/' },
      { label: '陀罗尼库', href: '/dharani' },
      { label: titleZh, href: canonicalPath },
    ];

    const spaHref = `/?dharani=${encodeURIComponent(entry.id)}`;
    const secondaryLinks = [];
    if (entry.chantable === 1) {
      secondaryLinks.push({
        label: '🔊 立即启动 48kHz 古典梵语跟诵',
        href: `${spaHref}&listen=1`,
      });
    }
    if (entry.cbetaId) {
      secondaryLinks.push({
        label: `📖 查看所属原典大藏经 (${entry.cbetaId})`,
        href: `/sutra/${encodePathSegment(entry.cbetaId)}`,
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
      ['来源数据库 / Database', entry.dbId ? `<a href="/databases/${escapeAttr(encodePathSegment(entry.dbId))}">${escapeHtml(entry.dbLabel || entry.dbId)}</a>` : escapeHtml(entry.dbLabel || '—')],
      ['藏经号 / Canon No.', escapeHtml(entry.taishoNo || '—')],
      ['CBETA 原典编号', entry.cbetaId ? `<a href="/sutra/${escapeAttr(encodePathSegment(entry.cbetaId))}" class="mono">${escapeHtml(entry.cbetaId)}</a>` : '—'],
      ['历代译者 / Translator', escapeHtml(entry.translator || '—')],
      ['出处经典 / Sūtra Source', escapeHtml(entry.sutraSource || '—')],
      ['本尊 / Deity', escapeHtml(entry.deity || '—')],
      ['种子字 / Bīja', entry.bija ? `<span class="iast">${escapeHtml(entry.bija)}</span>` : '—'],
      ['咒句与语音 / Audio', `${formatNumber(entry.verseCount || 0)} 句 · ${entry.chantable === 1 ? '支持 48kHz 梵语神经跟诵' : '文献著录模式'}`],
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
    .map(
      (r) => `<a class="card" href="${escapeAttr(dharaniHref(r.slug || r.id))}">
    <div class="card-title">${escapeHtml(r.titleSimp || r.titleZh)}</div>
    <div class="card-sub iast">${escapeHtml([r.titleSkt, r.taishoNo || r.dbLabel].filter(Boolean).join(' · '))}</div>
  </a>`
    )
    .join('')}</div>
</section>`
        : '';

    const badges = [
      entry.dbLabel ? { text: entry.dbLabel, cls: 'badge-accent' } : null,
      entry.taishoNo ? { text: entry.taishoNo, cls: 'badge-gold' } : null,
      entry.chantable === 1 ? { text: '48kHz 梵音可跟诵', cls: 'badge-gold' } : null,
      entry.bija ? { text: `种子字 ${entry.bija}`, cls: '' } : null,
    ].filter(Boolean);

    const bodyHtml = `<article class="scholarly-doc">
  <div class="doc-kicker">${badges
    .map((b) => `<span class="badge ${escapeAttr(b.cls)}">${escapeHtml(b.text)}</span>`)
    .join('')}</div>
  <h1>${escapeHtml(titleZh)}${entry.titleZh && entry.titleZh !== titleZh ? ` <span style="font-weight:400;font-size:.72em;color:var(--muted)">(${escapeHtml(entry.titleZh)})</span>` : ''}</h1>
  <p class="subtitle iast">${escapeHtml([entry.titleSkt, entry.titleEn].filter(Boolean).join(' — '))}</p>
  ${renderTldrBox({
    zh: tldrZh,
    en: tldrEn,
    citations: [
      entry.editionCitation ? `文献著录：${entry.editionCitation}` : '',
      entry.cbetaId ? `CBETA：${entry.cbetaId}` : '',
      `Canonical: ${canonicalUrl}`,
    ],
  })}
  ${renderSpaCta({
    href: spaHref,
    label: '▶ 在交互式阅读器中打开（48kHz 梵音跟诵 / 28语对照 / AI 问答）',
    secondaryLinks,
  })}
  ${metaGridHtml}
  ${renderVerseTable(entry.verses, entry.verseCount)}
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
    });

    return buildHtmlResponse(html, {
      canonicalUrl,
      markdownUrl,
      noindex: isThinStub,
      method: route.method,
    });
  } catch (err) {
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
