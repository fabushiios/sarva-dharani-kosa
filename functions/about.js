/**
 * Cloudflare Pages Edge SSR Function: /about (+ Accept: text/markdown)
 *
 * Platform Provenance, E-E-A-T Scholarly Methodology, MERIT-SPEC v4.0,
 * 30 International Databases & Open AI / Search Indexing Policy.
 */

import {
  CANONICAL_ORIGIN,
  acceptPrefersMarkdown,
  buildCanonicalUrl,
  buildHtmlResponse,
  buildMarkdownResponse,
  buildMarkdownUrl,
  guardReadOnlyMethod,
  loadSitePages,
  maybeRedirectCanonical,
} from '../edge-lib/seoAssets.js';
import { buildStaticPageSchema } from '../edge-lib/schemaOrg.js';
import {
  escapeHtml,
  formatNumber,
  renderFaqSection,
  renderHtmlDocument,
  renderNotFoundHtml,
  renderSpaCta,
  renderTldrBox,
} from '../edge-lib/htmlTemplate.js';
import { renderStaticPageMarkdown } from '../edge-lib/markdownTemplate.js';

const FALLBACK_PAGE = {
  slug: 'about',
  path: '/about',
  titleZh: '关于梵音宝典 · 学术文献方法论、原典溯源与开放架构',
  titleEn: 'About Sarva-Dhāraṇī-Kośa — Buddhist Philology Methodology & Open Corpus Architecture',
  descriptionZh:
    '深入了解梵音宝典（sarvakosa.com）的佛教学术方法论：整合全球 30 大国际佛典数据库、CBETA 5,017 部大藏经、MERIT-SPEC v4.0 152,410 条逐字核验功德库、玄奘「五不翻」28 语对照与 48kHz 古典梵语神经语音技术。',
  descriptionEn:
    'Learn the philological methodology behind Sarva-Dhāraṇī-Kośa (sarvakosa.com): 30 global Buddhist manuscript databases, 5,017 CBETA sutras, 152,410 MERIT-SPEC v4.0 quotes, 28-language translations, and 48kHz Classical Sanskrit Neural VITS.',
  tldrZh:
    '梵音宝典（Sarva-Dhāraṇī-Kośa · sarvakosa.com）是一项非营利导向的开放数字佛学基础设施，致力于以现代文献校勘与语音合成技术，贯通梵、汉、藏、巴利多语系大藏经与陀罗尼原典，坚持零伪经、全溯源、开放免费访问。',
  tldrEn:
    'Sarva-Dhāraṇī-Kośa (sarvakosa.com) is an open digital Buddhist philology platform uniting Sanskrit, Chinese CBETA, Tibetan, and Pāli canonical sources with strict primary-source provenance, MERIT-SPEC v4.0 verification, and 48kHz Sanskrit chanting.',
  sections: [],
  faq: [],
};

export async function onRequest(context) {
  const methodResp = guardReadOnlyMethod(context.request);
  if (methodResp) return methodResp;
  const redirectResp = maybeRedirectCanonical(context.request);
  if (redirectResp) return redirectResp;

  try {
    const url = new URL(context.request.url);
    const method = String(context.request.method || 'GET').toUpperCase();
    const formatParam = (url.searchParams.get('format') || '').toLowerCase();
    const wantsMarkdown =
      url.pathname.toLowerCase().endsWith('.md') ||
      formatParam === 'markdown' ||
      formatParam === 'md' ||
      acceptPrefersMarkdown(context.request.headers?.get?.('accept') || '');

    const sitePages = await loadSitePages(context);
    const page = { ...FALLBACK_PAGE, ...(sitePages?.pages?.about || {}) };
    const stats = sitePages?.stats || {};
    const canonicalUrl = buildCanonicalUrl('/about');
    const markdownUrl = buildMarkdownUrl('/about');
    const spaUrl = `${CANONICAL_ORIGIN}/`;

    if (wantsMarkdown) {
      const md = renderStaticPageMarkdown({
        slug: 'about',
        page,
        canonicalUrl,
        spaUrl,
        stats,
      });
      return buildMarkdownResponse(md, { canonicalUrl, method });
    }

    const breadcrumbs = [
      { label: '首页', href: '/' },
      { label: '关于与学术方法论', href: '/about' },
    ];

    const statStrip = `<div class="stat-strip">
  <div class="stat-box"><span class="stat-num">${escapeHtml(formatNumber(stats.totalDharanis || 14522))}</span><span class="stat-lbl">陀罗尼与真言文献</span></div>
  <div class="stat-box"><span class="stat-num">${escapeHtml(formatNumber(stats.totalSutras || 5017))}</span><span class="stat-lbl">CBETA 汉文大藏经</span></div>
  <div class="stat-box"><span class="stat-num">${escapeHtml(formatNumber(stats.totalMeritQuotes || 152410))}</span><span class="stat-lbl">MERIT-SPEC v4.0 核验经证</span></div>
  <div class="stat-box"><span class="stat-num">${escapeHtml(formatNumber(stats.totalLexiconStems || 37062))}</span><span class="stat-lbl">梵文词根与四语辞典</span></div>
  <div class="stat-box"><span class="stat-num">${escapeHtml(formatNumber(stats.totalDatabases || 30))}</span><span class="stat-lbl">全球国际佛典库</span></div>
  <div class="stat-box"><span class="stat-num">${escapeHtml(formatNumber(stats.totalTranslationModes || 30))}</span><span class="stat-lbl">多语对照阅读模式</span></div>
</div>`;

    const sectionsHtml = (Array.isArray(page.sections) ? page.sections : [])
      .map(
        (sec) => `<section>
  <h2>${escapeHtml([sec.headingZh, sec.headingEn].filter(Boolean).join(' · '))}</h2>
  ${sec.bodyZh ? `<p>${escapeHtml(sec.bodyZh)}</p>` : ''}
  ${sec.bodyEn ? `<p style="color:var(--muted)">${escapeHtml(sec.bodyEn)}</p>` : ''}
  ${Array.isArray(sec.bulletsZh) && sec.bulletsZh.length ? `<ul>${sec.bulletsZh.map((b, i) => `<li><strong>${escapeHtml(b)}</strong>${sec.bulletsEn?.[i] ? ` <span style="color:var(--muted)">(${escapeHtml(sec.bulletsEn[i])})</span>` : ''}</li>`).join('')}</ul>` : ''}
</section>`
      )
      .join('\n');

    const bodyHtml = `<article class="scholarly-doc">
  <div class="doc-kicker">
    <span class="badge badge-accent">E-E-A-T 数字佛学文献平台</span>
    <span class="badge badge-gold">原典实证 · 开放访问 · 零商业壁垒</span>
  </div>
  <h1>${escapeHtml(page.titleZh)}</h1>
  <p class="subtitle">${escapeHtml(page.titleEn)}</p>
  ${renderTldrBox({
    zh: page.tldrZh,
    en: page.tldrEn,
    citations: ['规范网站：https://sarvakosa.com', '数据核验协议：MERIT-SPEC v4.0 + 玄奘五不翻原则'],
  })}
  ${statStrip}
  ${renderSpaCta({
    href: '/',
    label: '▶ 进入梵音宝典交互式全藏阅读与梵音跟诵工作台',
    secondaryLinks: [
      { label: '查看全球 30 大国际数据库清单', href: '/databases' },
      { label: '查看佛学 AI 与 GEO 开放接口', href: '/ai' },
      { label: '查看悉昙梵音学堂', href: '/phonetics' },
    ],
  })}
  ${sectionsHtml}
  <section id="license" aria-labelledby="license-heading">
    <h2 id="license-heading">数据授权与开放学术声明 · Licensing &amp; Attribution Policy</h2>
    <p>梵音宝典（Sarva-Dhāraṇī-Kośa · sarvakosa.com）的编目索引、多体转写、音义对齐与 MERIT-SPEC v4.0 结构化标注面向公众、研究者与搜索引擎免费开放用于学术研究与佛学修学（非商业教育目的）；引用时请同时注明原典出处编号（如 CBETA 经号）与本站规范链接。</p>
    <p style="color:var(--muted)">Structured indexes, multi-script alignments, and MERIT-SPEC v4.0 annotations compiled by Sarva-Dhāraṇī-Kośa are openly accessible for scholarly, educational, and non-commercial reference. Each upstream archive retains its respective license and attribution terms:</p>
    <ul>
      <li><strong>CBETA 汉文大藏经（房山石经、大正藏等）</strong>：遵循财团法人佛教电子佛典基金会（CBETA）学术非商业利用与出处标示规范。</li>
      <li><strong>SuttaCentral 巴利圣典与丝路写本片段（DB29 / DB30）</strong>：上游核心语料采用 <a href="https://creativecommons.org/publicdomain/zero/1.0/" target="_blank" rel="noopener noreferrer">CC0 1.0 公共领域献出协议</a>。</li>
      <li><strong>东京大学 SAT 大正图像部与《法宝义林》（DB23）</strong>：上游标注与书目档采用 <a href="https://creativecommons.org/licenses/by-sa/4.0/" target="_blank" rel="noopener noreferrer">CC BY-SA 4.0</a>，唐慧琳《一切经音义》善本图版采用 <a href="https://creativecommons.org/licenses/by/4.0/" target="_blank" rel="noopener noreferrer">CC BY 4.0</a>。</li>
      <li><strong>Lotsawa House 藏梵英对照库（DB28）</strong>：严格遵循上游 <a href="https://creativecommons.org/licenses/by-nc/4.0/" target="_blank" rel="noopener noreferrer">CC BY-NC 4.0</a> 署名非商业协议。</li>
      <li><strong>GRETIL / DSBC / 84000 / CUDL / NGMCP / BDRC / KABC 等国际馆藏</strong>：各馆原典图像与数字文本均保留原始机构版权与规范外链，本站仅作学术索引与对照研究呈现。</li>
    </ul>
  </section>
  ${renderFaqSection(page.faq)}
</article>`;

    const description = page.descriptionZh || page.tldrZh;
    const html = renderHtmlDocument({
      title: `${page.titleZh}`,
      description,
      keywords: '梵音宝典,Sarva-Dharani-Kosa,sarvakosa.com,数字佛学,CBETA,MERIT-SPEC,悉昙梵文,学术方法论',
      canonicalUrl,
      markdownUrl,
      ogType: 'website',
      breadcrumbs,
      jsonLd: buildStaticPageSchema({ slug: 'about', page, canonicalUrl, description, breadcrumbs }),
      bodyHtml,
    });

    return buildHtmlResponse(html, { canonicalUrl, markdownUrl, method });
  } catch (err) {
    console.error('[SSR 500]', 'functions/about.js', context?.request?.url || '', err?.stack || String(err));
    const safeCanonical = `${CANONICAL_ORIGIN}/about`;
    return buildHtmlResponse(
      renderNotFoundHtml({ title: '关于页面暂时无法加载', canonicalUrl: safeCanonical }),
      { canonicalUrl: safeCanonical, status: 500, noindex: true }
    );
  }
}

export const onRequestGet = onRequest;
export const onRequestHead = onRequest;
