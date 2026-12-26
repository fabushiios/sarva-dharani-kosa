/**
 * Cloudflare Pages Edge SSR Function: /phonetics (+ Accept: text/markdown)
 *
 * Sanskrit Siddhaṃ (悉昙), Devanāgarī, IAST, IPA, Tang Transliteration & 48kHz Neural VITS Academy,
 * featuring the complete 12 Curated Esoteric Bīja Seed Syllables table.
 */

import {
  CANONICAL_ORIGIN,
  acceptPrefersMarkdown,
  buildCanonicalUrl,
  buildHtmlResponse,
  buildMarkdownResponse,
  buildMarkdownUrl,
  encodePathSegment,
  foldDiacritics,
  guardReadOnlyMethod,
  loadSitePages,
  maybeRedirectCanonical,
} from '../edge-lib/seoAssets.js';
import { buildStaticPageSchema } from '../edge-lib/schemaOrg.js';
import {
  escapeAttr,
  escapeHtml,
  renderFaqSection,
  renderHtmlDocument,
  renderNotFoundHtml,
  renderSpaCta,
  renderTldrBox,
} from '../edge-lib/htmlTemplate.js';
import { renderStaticPageMarkdown } from '../edge-lib/markdownTemplate.js';

const FALLBACK_PAGE = {
  slug: 'phonetics',
  path: '/phonetics',
  titleZh: '悉昙梵音学堂 · 古典梵语正音、种子字与 48kHz 神经发声指南',
  titleEn: 'Sanskrit & Siddhaṃ Phonetics Academy — IAST, IPA, Tang Transliteration & 48kHz VITS',
  descriptionZh:
    '系统解析古典梵语五位辅音、十四摩多韵母、悉昙梵字（Siddhaṃ）、天城文（Devanāgarī）、IAST/IPA 音标、唐代不空/义净音译规范、十二根本密教种子字（Bīja）及 48kHz 古典梵语神经语音合成技术。',
  descriptionEn:
    'Complete scholarly guide to Classical Sanskrit phonology, Siddhaṃ & Devanāgarī orthography, Tang Dynasty Chinese transliteration rules, 12 curated Bīja seed syllables, and 48kHz Neural VITS chanting.',
  tldrZh:
    '梵音宝典悉昙学堂完整对照悉昙体（Unicode U+11580–U+115FF）、天城文、IAST 转写、国际音标 IPA、唐密古汉语音译（空海 T84《悉昙字母并释义》/安然《悉昙藏》）与现代汉语拟音，并提供 48kHz 古典梵语男女双声神经语音逐音节跟诵。',
  tldrEn:
    'Master Buddhist Sanskrit chanting with parallel Siddhaṃ, Devanāgarī, IAST, IPA, Tang Dynasty Chinese phonetics (Kūkai T84n2701, Annen T84n2702), 12 primary Bīja seed syllables, and 48kHz Neural VITS recitation.',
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
    const page = { ...FALLBACK_PAGE, ...(sitePages?.pages?.phonetics || {}) };
    const stats = sitePages?.stats || {};
    const seedSyllables = Array.isArray(sitePages?.seedSyllables) ? sitePages.seedSyllables : [];
    const canonicalUrl = buildCanonicalUrl('/phonetics');
    const markdownUrl = buildMarkdownUrl('/phonetics');
    const spaUrl = `${CANONICAL_ORIGIN}/?tab=phonetics-academy`;

    if (wantsMarkdown) {
      const md = renderStaticPageMarkdown({
        slug: 'phonetics',
        page,
        canonicalUrl,
        spaUrl,
        seedSyllables,
        stats,
      });
      return buildMarkdownResponse(md, { canonicalUrl, method });
    }

    const breadcrumbs = [
      { label: '首页', href: '/' },
      { label: '悉昙梵音学堂', href: '/phonetics' },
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

    const seedTableHtml =
      seedSyllables.length > 0
        ? `<section aria-labelledby="bija-table-heading">
  <h2 id="bija-table-heading">十二根本密教种子字全表 · 12 Curated Esoteric Bīja Seed Syllables</h2>
  <p>下表整合空海《梵字悉昙字母并释义》（T84n2701）、安然《悉昙藏》（T84n2702）与 CBETA 悉昙码（SD-*），呈现十二大根本种子字的多体对照与字门义理：</p>
  <div class="table-wrap">
    <table>
      <thead>
        <tr>
          <th>悉昙</th>
          <th>天城文</th>
          <th>IAST / IPA</th>
          <th>唐译 / 现代拼读</th>
          <th>本尊与部族</th>
          <th>字门密义与 T84 文献注记</th>
        </tr>
      </thead>
      <tbody>
        ${seedSyllables
          .map(
            (b) => `<tr>
          <td class="siddham">${escapeHtml(b.siddham || '—')}</td>
          <td class="deva">${escapeHtml(b.devanagari || '—')}</td>
          <td><a class="iast" href="/glossary/${escapeAttr(encodePathSegment(foldDiacritics(b.iast || b.id)))}"><strong>${escapeHtml(b.iast || '—')}</strong></a><div class="mono" style="color:var(--muted)">${escapeHtml(b.ipa || '')}</div></td>
          <td><div>${escapeHtml(b.tangChinese || '—')}</div><div style="color:var(--muted);font-size:.86rem">${escapeHtml(b.modernPhonetic || '')}</div></td>
          <td><div><strong>${escapeHtml(b.deity || '—')}</strong></div><div style="color:var(--muted);font-size:.84rem">${escapeHtml(b.buddhaFamily || '')}</div></td>
          <td><div>${escapeHtml(b.aksaraMukhaMeaning || '—')}</div>${b.kukaiT84Note ? `<div style="color:var(--muted);font-size:.84rem;margin-top:4px">${escapeHtml(b.kukaiT84Note)}</div>` : ''}</td>
        </tr>`
          )
          .join('\n')}
      </tbody>
    </table>
  </div>
</section>`
        : '';

    const bodyHtml = `<article class="scholarly-doc">
  <div class="doc-kicker">
    <span class="badge badge-accent">悉昙体 · 天城文 · IAST · IPA</span>
    <span class="badge badge-gold">48kHz 古典梵语神经语音合成</span>
  </div>
  <h1>${escapeHtml(page.titleZh)}</h1>
  <p class="subtitle">${escapeHtml(page.titleEn)}</p>
  ${renderTldrBox({
    zh: page.tldrZh,
    en: page.tldrEn,
    citations: ['语音文献依据：T84n2701 空海《悉昙字母并释义》· T84n2702 安然《悉昙藏》', '覆盖 8,537 部可跟诵梵文真言'],
  })}
  ${renderSpaCta({
    href: '/?tab=phonetics-academy',
    label: '▶ 打开交互式悉昙梵音学堂（点字听音 / 34×14 悉昙摩多矩阵 / 逐音节跟诵）',
    secondaryLinks: [
      { label: '阅读悉昙梵音完整导览专题', href: '/topic/sanskrit-siddham-phonetics-guide' },
      { label: '阅读种子字与曼荼罗专题', href: '/topic/bija-seed-syllables-mandala' },
      { label: '浏览梵汉藏英佛学辞典', href: '/glossary' },
    ],
  })}
  ${seedTableHtml}
  ${sectionsHtml}
  ${renderFaqSection(page.faq)}
</article>`;

    const description = page.descriptionZh || page.tldrZh;
    const html = renderHtmlDocument({
      title: `${page.titleZh} · Sanskrit & Siddhaṃ Phonetics`,
      description,
      keywords: '悉昙梵字,梵文发音,古典梵语,种子字,Bija,IAST,IPA,天城文,唐密悉昙,48kHz梵语朗读',
      canonicalUrl,
      markdownUrl,
      ogType: 'article',
      breadcrumbs,
      jsonLd: buildStaticPageSchema({ slug: 'phonetics', page, canonicalUrl, description, breadcrumbs }),
      bodyHtml,
    });

    return buildHtmlResponse(html, { canonicalUrl, markdownUrl, method });
  } catch (err) {
    console.error('[SSR 500]', 'functions/phonetics.js', context?.request?.url || '', err?.stack || String(err));
    const safeCanonical = `${CANONICAL_ORIGIN}/phonetics`;
    return buildHtmlResponse(
      renderNotFoundHtml({ title: '悉昙梵音学堂页面暂时无法加载', canonicalUrl: safeCanonical }),
      { canonicalUrl: safeCanonical, status: 500, noindex: true }
    );
  }
}

export const onRequestGet = onRequest;
export const onRequestHead = onRequest;
