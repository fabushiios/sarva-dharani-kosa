/**
 * Cloudflare Pages Edge SSR Function: /ai (+ Accept: text/markdown)
 *
 * Buddhist AI Scholar Q&A, Primary-Source CBETA RAG Assistant & GEO Machine API Portal.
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
  slug: 'ai',
  path: '/ai',
  titleZh: '开源佛学 AI 原典问答与 GEO 知识检索',
  titleEn: 'Open Buddhist AI Scholar Q&A & Primary-Source RAG Portal',
  descriptionZh:
    '梵音宝典内置基于 CBETA 5,017 部大藏经、14,522 条梵文陀罗尼与 152,410 条原典功德经证的佛学 AI 问答系统，并向全球大模型与搜索引擎开放 llms.txt、OpenAPI 3.1 与 /api/geo 机器检索接口。',
  descriptionEn:
    'Primary-source Buddhist AI assistant grounded in 5,017 CBETA scriptures, 14,522 Sanskrit dhāraṇīs, and 152,410 MERIT-SPEC v4.0 verified merit citations, plus open GEO endpoints for AI systems.',
  tldrZh:
    '梵音宝典佛学 AI 严格锚定 CBETA 大藏经原典、30 大国际梵藏写本库与 MERIT-SPEC v4.0 逐字经证，支持大乘显密教理问答、经号溯源、咒语梵音辨析与实时流式引用；同时通过 /api/geo/*、/llms.txt 与 .md 孪生接口开放零幻觉佛学知识图谱。',
  tldrEn:
    'Sarva-Dhāraṇī-Kośa Buddhist AI grounds every response in verifiable CBETA Taishō/Xuzangjing citations, Sanskrit philology, and MERIT-SPEC v4.0 quotes, while exposing open /api/geo/* REST endpoints, OpenAPI 3.1, and clean .md documents for AI search engines.',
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
    const page = { ...FALLBACK_PAGE, ...(sitePages?.pages?.ai || {}) };
    const stats = sitePages?.stats || {};
    const canonicalUrl = buildCanonicalUrl('/ai');
    const markdownUrl = buildMarkdownUrl('/ai');
    const spaUrl = `${CANONICAL_ORIGIN}/?tab=buddhist-ai`;

    if (wantsMarkdown) {
      const md = renderStaticPageMarkdown({
        slug: 'ai',
        page,
        canonicalUrl,
        spaUrl,
        stats,
      });
      return buildMarkdownResponse(md, { canonicalUrl, method });
    }

    const breadcrumbs = [
      { label: '首页', href: '/' },
      { label: '佛学 AI 与知识检索', href: '/ai' },
    ];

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

    const geoApiSection = `<section aria-labelledby="geo-api-heading">
  <h2 id="geo-api-heading">面向 AI 引擎与开发者的开放知识接口 · Open GEO &amp; RAG Endpoints</h2>
  <p>除交互式网页佛学 AI 外，梵音宝典向 ChatGPT、Claude、Perplexity、Gemini 及学术研究脚本免费开放结构化原典检索与零幻觉经证引用接口：</p>
  <div class="table-wrap">
    <table>
      <thead><tr><th>接口路径 / Endpoint</th><th>格式</th><th>用途说明</th></tr></thead>
      <tbody>
        <tr><td class="mono"><a href="/api/geo/search?q=大悲咒">/api/geo/search?q=&lt;query&gt;</a></td><td>JSON / Markdown</td><td>中英梵多语跨库检索（支持繁简折叠、梵文变音符折叠与大正藏经号直达）</td></tr>
        <tr><td class="mono"><a href="/api/geo/entity?type=dharani&amp;id=great-compassion-mantra">/api/geo/entity?type=&amp;id=</a></td><td>JSON / Markdown</td><td>获取单条陀罗尼、大藏经、专题、辞典或功德的完整学术结构化记录与标准引用</td></tr>
        <tr><td class="mono"><a href="/api/geo/cite?id=T08n0251">/api/geo/cite?id=&lt;cbetaId&gt;</a></td><td>JSON / Markdown</td><td>提取 MERIT-SPEC v4.0 逐字核验 CBETA 原典经证及 APA/Chicago/BibTeX/Markdown 引文</td></tr>
        <tr><td class="mono"><a href="/api/geo/stats">/api/geo/stats</a></td><td>JSON / Markdown</td><td>实时全库统计数据与开放知识发现入口清单</td></tr>
        <tr><td class="mono"><a href="/llms.txt">/llms.txt</a> · <a href="/llms-full.txt">/llms-full.txt</a></td><td>text/markdown</td><td>遵循 llmstxt.org 规范的全站佛学知识导航与 RAG 精华原典汇编</td></tr>
        <tr><td class="mono"><a href="/openapi.json">/openapi.json</a></td><td>OpenAPI 3.1</td><td>GPT Actions / MCP / Function Calling 机器可读接口规范</td></tr>
      </tbody>
    </table>
  </div>
</section>`;

    const bodyHtml = `<article class="scholarly-doc">
  <div class="doc-kicker">
    <span class="badge badge-accent">原典锚定佛学 AI</span>
    <span class="badge badge-gold">CBETA ${escapeHtml(formatNumber(stats.totalSutras || 5017))} 部经 · ${escapeHtml(formatNumber(stats.totalMeritQuotes || 152410))} 条核验经证</span>
  </div>
  <h1>${escapeHtml(page.titleZh)}</h1>
  <p class="subtitle">${escapeHtml(page.titleEn)}</p>
  ${renderTldrBox({
    zh: page.tldrZh,
    en: page.tldrEn,
    citations: ['零幻觉原典引用协议：MERIT-SPEC v4.0 + CBETA ID', '开放接口：/api/geo/* · /llms.txt · /openapi.json'],
  })}
  ${renderSpaCta({
    href: '/?tab=buddhist-ai',
    label: '▶ 立即启动开源佛学 AI 原典问答助手',
    secondaryLinks: [
      { label: '浏览 36 泛佛教权威专题', href: '/topic' },
      { label: '查看佛学常见问题 (FAQ)', href: '/faq' },
      { label: '查看 OpenAPI 3.1 规范', href: '/openapi.json' },
    ],
  })}
  ${sectionsHtml}
  ${geoApiSection}
  ${renderFaqSection(page.faq)}
</article>`;

    const description = page.descriptionZh || page.tldrZh;
    const html = renderHtmlDocument({
      title: `${page.titleZh} · ${page.titleEn}`,
      description,
      keywords: '佛学AI,佛教大模型,CBETA问答,佛经原典检索,RAG,GEO,llms.txt,OpenAPI,陀罗尼AI',
      canonicalUrl,
      markdownUrl,
      ogType: 'website',
      breadcrumbs,
      jsonLd: buildStaticPageSchema({ slug: 'ai', page, canonicalUrl, description, breadcrumbs }),
      bodyHtml,
    });

    return buildHtmlResponse(html, { canonicalUrl, markdownUrl, method });
  } catch (err) {
    console.error('[SSR 500]', 'functions/ai.js', context?.request?.url || '', err?.stack || String(err));
    const safeCanonical = `${CANONICAL_ORIGIN}/ai`;
    return buildHtmlResponse(
      renderNotFoundHtml({ title: '佛学 AI 页面暂时无法加载', canonicalUrl: safeCanonical }),
      { canonicalUrl: safeCanonical, status: 500, noindex: true }
    );
  }
}

export const onRequestGet = onRequest;
export const onRequestHead = onRequest;
