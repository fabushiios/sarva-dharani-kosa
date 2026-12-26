/**
 * Cloudflare Pages Edge SSR Function: /faq (+ Accept: text/markdown)
 *
 * Comprehensive Pan-Buddhist & Platform FAQ Hub with full Schema.org `FAQPage` JSON-LD.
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
  renderFaqSection,
  renderHtmlDocument,
  renderNotFoundHtml,
  renderSpaCta,
  renderTldrBox,
} from '../edge-lib/htmlTemplate.js';
import { renderStaticPageMarkdown } from '../edge-lib/markdownTemplate.js';

const FALLBACK_PAGE = {
  slug: 'faq',
  path: '/faq',
  titleZh: '佛教经咒、大藏经与梵音宝典常见问题权威解答 (FAQ)',
  titleEn: 'Pan-Buddhist & Sarva-Dhāraṇī-Kośa Frequently Asked Questions',
  descriptionZh:
    '汇总佛教经典、大悲咒/楞严咒/十小咒念诵正音、悉昙梵字与天城文区别、CBETA 大藏经检索、MERIT-SPEC v4.0 原典功德核验及 48kHz 古典梵语神经语音使用等高频核心问答。',
  descriptionEn:
    'Authoritative bilingual answers to the most frequently asked questions about Buddhist scriptures, Sanskrit dhāraṇī chanting, Siddhaṃ phonetics, CBETA Taishō citations, and MERIT-SPEC v4.0 merits.',
  tldrZh:
    '本页精选佛教核心义理、陀罗尼真言读音修持、汉藏南传藏经对照以及梵音宝典技术架构等高频问答，每条解答均标注 CBETA 大藏经或国际梵典原典出处，适合修学者查阅与搜索引擎/AI 引用。',
  tldrEn:
    'Primary-source bilingual FAQ covering Buddhist doctrine, mantra pronunciation, Siddhaṃ orthography, CBETA canon lookup, and Sarva-Dhāraṇī-Kośa features, with explicit canonical citations.',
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
    const page = { ...FALLBACK_PAGE, ...(sitePages?.pages?.faq || {}) };
    const globalFaqs = Array.isArray(sitePages?.faqs) && sitePages.faqs.length > 0
      ? sitePages.faqs
      : Array.isArray(page.faq)
        ? page.faq
        : [];
    const stats = sitePages?.stats || {};
    const canonicalUrl = buildCanonicalUrl('/faq');
    const markdownUrl = buildMarkdownUrl('/faq');
    const spaUrl = `${CANONICAL_ORIGIN}/?tab=buddhist-ai`;

    if (wantsMarkdown) {
      const md = renderStaticPageMarkdown({
        slug: 'faq',
        page,
        canonicalUrl,
        spaUrl,
        faqs: globalFaqs,
        stats,
      });
      return buildMarkdownResponse(md, { canonicalUrl, method });
    }

    const breadcrumbs = [
      { label: '首页', href: '/' },
      { label: '常见问题权威解答 (FAQ)', href: '/faq' },
    ];

    const sectionsHtml = (Array.isArray(page.sections) ? page.sections : [])
      .map(
        (sec) => `<section>
  <h2>${escapeHtml([sec.headingZh, sec.headingEn].filter(Boolean).join(' · '))}</h2>
  ${sec.bodyZh ? `<p>${escapeHtml(sec.bodyZh)}</p>` : ''}
  ${sec.bodyEn ? `<p style="color:var(--muted)">${escapeHtml(sec.bodyEn)}</p>` : ''}
</section>`
      )
      .join('\n');

    const bodyHtml = `<article class="scholarly-doc">
  <div class="doc-kicker">
    <span class="badge badge-accent">佛学与平台权威 FAQ</span>
    <span class="badge badge-gold">收录 ${globalFaqs.length} 条原典双语问答</span>
  </div>
  <h1>${escapeHtml(page.titleZh)}</h1>
  <p class="subtitle">${escapeHtml(page.titleEn)}</p>
  ${renderTldrBox({
    zh: page.tldrZh,
    en: page.tldrEn,
    citations: [`共计 ${globalFaqs.length} 条精选双语问答`, '支持 Schema.org FAQPage 与原典出处核验'],
  })}
  ${renderSpaCta({
    href: '/?tab=buddhist-ai',
    label: '▶ 没找到您的问题？直接向开源佛学 AI 原典问答助手提问',
    secondaryLinks: [
      { label: '浏览 36 泛佛教专题知识库', href: '/topic' },
      { label: '查阅陀罗尼全集', href: '/dharani' },
      { label: '查阅 CBETA 5,017 部藏经', href: '/sutra' },
    ],
  })}
  ${sectionsHtml}
  ${renderFaqSection(globalFaqs, `核心佛学与平台问答总集 (${globalFaqs.length}) · Complete Bilingual FAQ`)}
</article>`;

    const description = page.descriptionZh || page.tldrZh;
    const html = renderHtmlDocument({
      title: `${page.titleZh}`,
      description,
      keywords: '佛教常见问题,念咒问答,大悲咒怎么念,楞严咒梵文,悉昙是什么,CBETA怎么查,佛教功德依据,FAQ',
      canonicalUrl,
      markdownUrl,
      ogType: 'website',
      breadcrumbs,
      jsonLd: buildStaticPageSchema({
        slug: 'faq',
        page,
        faqs: globalFaqs,
        canonicalUrl,
        description,
        breadcrumbs,
      }),
      bodyHtml,
    });

    return buildHtmlResponse(html, { canonicalUrl, markdownUrl, method });
  } catch (err) {
    console.error('[SSR 500]', 'functions/faq.js', context?.request?.url || '', err?.stack || String(err));
    const safeCanonical = `${CANONICAL_ORIGIN}/faq`;
    return buildHtmlResponse(
      renderNotFoundHtml({ title: '常见问题页面暂时无法加载', canonicalUrl: safeCanonical }),
      { canonicalUrl: safeCanonical, status: 500, noindex: true }
    );
  }
}

export const onRequestGet = onRequest;
export const onRequestHead = onRequest;
