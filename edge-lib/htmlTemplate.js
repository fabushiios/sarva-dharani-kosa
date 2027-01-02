/**
 * edge-lib/htmlTemplate.js
 *
 * Scholarly HTML5 renderer for Edge SSR routes on https://sarvakosa.com.
 * - Parchment (#f8f4eb) / deep ink (#1f1a16) / vermilion (#9e2a2b) / gold (#b07d3b) palette
 * - Automatic prefers-color-scheme: dark + localStorage['sarva_dharani_theme_v1'] sync
 * - ~5.8 KiB inline CSS, zero render-blocking external stylesheets
 * - Answer-first GEO TL;DR box, 1-click SPA deep-link CTA, multi-script verse table,
 *   verified CBETA MERIT-SPEC v4.0 quote cards, semantic breadcrumbs, and strict HTML escaping.
 */

import {
  CANONICAL_ORIGIN,
  MERIT_OBJECT_LABELS,
  MERIT_TAG_TO_SLUG,
  OG_IMAGE_URL,
  ROBOTS_INDEX,
  ROBOTS_NOINDEX,
  SITE_NAME_EN,
  SITE_NAME_FULL,
  SITE_NAME_ZH,
  encodePathSegment,
} from './seoAssets.js';
import { serializeJsonLd } from './schemaOrg.js';
import {
  enrichSeoVerse,
  stripDiacriticsAscii,
  stripSubscriptPhonetics,
} from './sanskritRuntime.js';

/**
 * Escapes HTML text & attribute special characters (`&`, `<`, `>`, `"`, `'`).
 */
export function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export const escapeAttr = escapeHtml;

/**
 * Sanitizes URLs for `href` attributes (permits only http:, https:, or relative `/` paths).
 */
export function safeHref(rawUrl, fallback = '/') {
  const s = String(rawUrl || '').trim();
  if (!s) return fallback;
  if (s.startsWith('/') && !s.startsWith('//')) return s;
  if (/^https?:\/\//i.test(s)) return s;
  return fallback;
}

export function formatNumber(n) {
  const num = Number(n);
  if (!Number.isFinite(num)) return '';
  return num.toLocaleString('en-US');
}

const BASE_CSS = `@font-face{font-family:'GentiumPlus';src:url('/fonts/GentiumPlus-Regular.woff2') format('woff2');font-display:swap}
@font-face{font-family:'NotoSansSiddham';src:url('/fonts/NotoSansSiddham-Regular.woff2') format('woff2');font-display:swap}
:root,html[data-theme="light"]{--bg:#f4efe4;--sf:#fdfbf6;--sfa:#efe8da;--ink:#1c1612;--muted:#685b4e;--accent:#9b2929;--ach:#7f1f1f;--gold:#8c6218;--gdb:rgba(176,128,38,.11);--border:rgba(102,78,52,.18);--sh:0 2px 12px rgba(42,30,16,.06)}
@media(prefers-color-scheme:dark){:root:not([data-theme="light"]){--bg:#0f1117;--sf:#161922;--sfa:#1e222e;--ink:#f2ece0;--muted:#9a9184;--accent:#e1645c;--ach:#eb7870;--gold:#e0b662;--gdb:rgba(224,182,98,.13);--border:rgba(255,255,255,.09);--sh:0 4px 20px rgba(0,0,0,.38)}}
html[data-theme="dark"]{--bg:#0f1117;--sf:#161922;--sfa:#1e222e;--ink:#f2ece0;--muted:#9a9184;--accent:#e1645c;--ach:#eb7870;--gold:#e0b662;--gdb:rgba(224,182,98,.13);--border:rgba(255,255,255,.09);--sh:0 4px 20px rgba(0,0,0,.38)}
*,*::before,*::after{box-sizing:border-box}
body{margin:0;background:var(--bg);color:var(--ink);font:16px/1.72 -apple-system,BlinkMacSystemFont,'PingFang SC','Noto Sans SC',system-ui,sans-serif}
a{color:var(--accent);text-decoration:none}a:hover{text-decoration:underline}
.siddham{font-family:'NotoSansSiddham','Noto Sans Siddham',serif;font-size:1.3em;line-height:1.5}
.deva{font-family:'Noto Serif Devanagari',serif;font-size:1.1em}
.iast{font-family:'GentiumPlus',Georgia,serif;font-size:1.04em}
.mono{font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:.89em}
.site-header{position:sticky;top:0;z-index:30;background:var(--sf);border-bottom:1px solid var(--border);box-shadow:var(--sh);backdrop-filter:blur(12px)}
.header-inner{max-width:1280px;margin:0 auto;padding:9px 16px;display:flex;flex-wrap:nowrap;align-items:center;justify-content:space-between;gap:12px}
.brand-link{display:inline-flex;align-items:center;gap:9px;color:var(--ink);font-weight:700;font-size:1rem;white-space:nowrap;flex-shrink:0}
.brand-link:hover{text-decoration:none;color:var(--accent)}
.brand-seal{display:inline-flex;align-items:center;justify-content:center;width:32px;height:32px;border-radius:8px;background:var(--accent);color:#fffdf8;overflow:hidden;line-height:1;flex-shrink:0}
.brand-seal svg{width:100%;height:100%;display:block}
.brand-sub{font-weight:500;color:var(--muted);font-size:.82rem}
.header-search{display:flex;align-items:center;gap:4px;flex:1 1 240px;max-width:460px;min-width:0;height:36px;padding:2px 3px 2px 12px;border:1px solid var(--border);border-radius:999px;background:var(--bg)}
.header-search:focus-within{border-color:var(--accent)}
.header-search input{flex:1;min-width:0;border:none;outline:none;background:transparent;color:var(--ink);font-size:.88rem}
.header-search button{padding:5px 14px;border:none;border-radius:999px;background:var(--accent);color:#fffdf8;cursor:pointer;font-size:.82rem;font-weight:600;white-space:nowrap}
.header-search button:hover{background:var(--ach)}
.header-actions{display:flex;align-items:center;gap:6px;flex-shrink:0}
.hdr-btn{display:inline-flex;align-items:center;gap:5px;height:32px;padding:0 10px;border-radius:8px;border:1px solid var(--border);background:var(--sfa);color:var(--ink);font-size:.82rem;font-weight:600;white-space:nowrap;cursor:pointer;text-decoration:none!important}
.hdr-btn:hover{border-color:var(--accent);color:var(--accent)}
.hdr-btn-theater{background:transparent;border-color:rgba(225,100,92,.35);color:var(--accent)}
.hdr-theme-btn{width:32px;padding:0;justify-content:center;font-size:.95rem}
.hdr-menu{position:relative}
.hdr-menu summary{list-style:none}.hdr-menu summary::-webkit-details-marker{display:none}
.hdr-popover{position:absolute;right:0;top:calc(100% + 6px);min-width:210px;padding:6px;border-radius:10px;border:1px solid var(--border);background:var(--sf);box-shadow:var(--sh);display:flex;flex-direction:column;gap:2px;z-index:40;max-height:72vh;overflow-y:auto}
.hdr-popover a{padding:7px 10px;border-radius:7px;color:var(--ink);font-size:.84rem;text-decoration:none}
.hdr-popover a:hover{background:var(--sfa);color:var(--accent)}
@media(max-width:960px){.brand-sub,.hdr-btn-theater{display:none}}
@media(max-width:768px){.header-inner{flex-wrap:wrap;padding:8px 12px;gap:8px}.header-search{order:3;flex:1 1 100%;max-width:none}.hdr-btn{padding:0 8px;font-size:.78rem}}
.container{max-width:1060px;margin:0 auto;padding:16px 18px 48px}
.breadcrumb{max-width:1060px;margin:12px auto 0;padding:0 18px;font-size:.85rem;color:var(--muted)}
.breadcrumb ol{list-style:none;margin:0;padding:0;display:flex;flex-wrap:wrap;gap:6px;align-items:center}
.breadcrumb li+li::before{content:'›';margin-right:6px;color:var(--gold)}.breadcrumb a{color:var(--muted)}
article.scholarly-doc{background:var(--sf);border:1px solid var(--border);border-radius:12px;padding:24px 26px;box-shadow:var(--sh)}
@media(max-width:640px){article.scholarly-doc{padding:16px 14px}}
.doc-kicker{display:flex;flex-wrap:wrap;gap:7px;margin-bottom:9px}
.badge{display:inline-flex;align-items:center;padding:2px 9px;border-radius:999px;font-size:.79rem;font-weight:600;background:var(--sfa);color:var(--ink);border:1px solid var(--border)}
.badge-accent{background:rgba(155,41,41,.1);color:var(--accent);border-color:rgba(155,41,41,.28)}
.badge-gold{background:var(--gdb);color:var(--gold);border-color:rgba(176,128,38,.35)}
h1{margin:0 0 8px;font:700 clamp(1.5rem,2.7vw,2.1rem)/1.28 'Noto Serif SC','Songti SC',Georgia,serif}
.subtitle{margin:0 0 16px;font-size:1rem;color:var(--muted)}
h2{margin:28px 0 11px;padding-bottom:6px;border-bottom:1px solid var(--border);font:700 1.24rem/1.35 'Noto Serif SC','Songti SC',Georgia,serif}
h3{margin:18px 0 8px;font-size:1.05rem}
.tldr-box{margin:16px 0 20px;padding:15px 17px;border-radius:10px;background:var(--gdb);border:1px solid rgba(176,128,38,.35);border-left:4px solid var(--gold)}
.tldr-label{font-size:.8rem;font-weight:700;letter-spacing:.04em;text-transform:uppercase;color:var(--gold);margin-bottom:5px}
.tldr-zh{margin:0 0 7px}.tldr-en{margin:0;font-size:.92rem;color:var(--muted)}
.tldr-meta{margin-top:9px;padding-top:7px;border-top:1px dashed var(--border);font-size:.83rem;color:var(--muted);display:flex;flex-wrap:wrap;gap:5px 14px}
.cta-banner{margin:18px 0 24px;padding:15px 18px;border-radius:10px;background:linear-gradient(135deg,rgba(155,41,41,.09),rgba(176,128,38,.11));border:1px solid rgba(155,41,41,.28)}
.cta-btn{display:inline-flex;align-items:center;gap:7px;padding:10px 17px;border-radius:9px;background:var(--accent);color:#fffdf8!important;font-weight:700;font-size:.95rem;text-decoration:none!important}
.cta-btn:hover{background:var(--ach)}
.cta-sub{font-size:.87rem;color:var(--muted);margin:5px 0 0}
.cta-links{display:flex;flex-wrap:wrap;gap:7px;margin-top:8px}
.cta-secondary{display:inline-flex;padding:5px 11px;border-radius:8px;border:1px solid var(--border);background:var(--sf);color:var(--ink);font-size:.85rem}
.cta-secondary:hover{border-color:var(--accent);color:var(--accent);text-decoration:none}
.meta-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(210px,1fr));gap:10px 16px;margin:14px 0 20px;padding:13px 15px;background:var(--sfa);border:1px solid var(--border);border-radius:10px}
.meta-item dt{font-size:.77rem;font-weight:700;color:var(--muted);text-transform:uppercase;margin:0}
.meta-item dd{margin:2px 0 0;font-size:.93rem;word-break:break-word}
.table-wrap{overflow-x:auto;margin:12px 0 20px;border:1px solid var(--border);border-radius:10px}
table{width:100%;border-collapse:collapse;font-size:.9rem;background:var(--sf)}
th,td{padding:9px 11px;border-bottom:1px solid var(--border);text-align:left;vertical-align:top}
th{background:var(--sfa);font-weight:700;white-space:nowrap}tr:last-child td{border-bottom:none}
.card-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(260px,1fr));gap:12px;margin:14px 0 22px}
.card{display:block;padding:14px 15px;border-radius:10px;border:1px solid var(--border);background:var(--sf);color:var(--ink)}
.card:hover{border-color:var(--gold);text-decoration:none}
.card-title{font-weight:700;font-size:.98rem;color:var(--accent);margin:0 0 4px}
.card-sub{font-size:.85rem;color:var(--muted);margin:0 0 5px}.card-desc{font-size:.87rem;margin:0}
.quote-card{margin:11px 0;padding:13px 15px;border-radius:10px;background:var(--sfa);border:1px solid var(--border);border-left:3px solid var(--accent)}
.quote-card blockquote{margin:0 0 7px;font-family:'Noto Serif SC','Songti SC',Georgia,serif;font-size:1rem}
.quote-meta{font-size:.81rem;color:var(--muted);display:flex;flex-wrap:wrap;gap:5px 11px;align-items:center}
.scripture-body{margin:12px 0;padding:16px 18px;border-radius:10px;background:var(--bg);border:1px solid var(--border);font-family:'Noto Serif SC','Songti SC',Georgia,serif}
.scripture-h{font-weight:700;color:var(--accent);margin:14px 0 7px;font-size:1.05rem}
.scripture-p{margin:0 0 9px;text-indent:2em;line-height:1.88}
.scripture-d{margin:9px 0;padding:9px 13px;border-left:3px solid var(--gold);background:var(--gdb);border-radius:6px}
.pill-list{display:flex;flex-wrap:wrap;gap:7px;list-style:none;margin:9px 0 16px;padding:0}
.pill-list a,.pill-item{display:inline-flex;align-items:center;padding:4px 11px;border-radius:999px;background:var(--sfa);border:1px solid var(--border);color:var(--ink);font-size:.86rem}
.pill-list a:hover{border-color:var(--accent);color:var(--accent);text-decoration:none}
.faq-list details{margin:9px 0;padding:11px 15px;border:1px solid var(--border);border-radius:10px;background:var(--sfa)}
.faq-list summary{cursor:pointer;font-weight:700}.faq-body{margin-top:7px;font-size:.93rem}
.step-list{padding-left:20px;margin:10px 0 18px}.step-list li{margin:9px 0}
.pager{display:flex;flex-wrap:wrap;gap:7px;justify-content:center;margin:22px 0 6px}
.pager a,.pager span{padding:5px 11px;border:1px solid var(--border);border-radius:8px;font-size:.86rem}
.pager .current{background:var(--accent);color:#fffdf8;border-color:var(--accent);font-weight:700}
.stat-strip{display:grid;grid-template-columns:repeat(auto-fit,minmax(145px,1fr));gap:9px;margin:14px 0 20px}
.stat-box{padding:11px 12px;border-radius:10px;background:var(--sfa);border:1px solid var(--border);text-align:center}
.stat-num{font-size:1.3rem;font-weight:700;color:var(--accent);display:block}.stat-lbl{font-size:.79rem;color:var(--muted)}
.not-found-box{text-align:center;padding:32px 16px}
.mantra-fulltext-box{margin:18px 0 22px;padding:16px 18px;border-radius:11px;background:var(--sfa);border:1px solid var(--border)}
.mantra-fulltext-head{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:8px;margin-bottom:10px}
.mantra-fulltext-head h2{margin:0;padding:0;border:none;font-size:1.14rem}
.mantra-copy-actions{display:flex;flex-wrap:wrap;gap:6px}
.mantra-copy-btn{padding:5px 10px;border-radius:7px;border:1px solid var(--border);background:var(--sf);color:var(--ink);font-size:.82rem;cursor:pointer;font-weight:600}
.mantra-copy-btn:hover{border-color:var(--accent);color:var(--accent)}
.mantra-text-block{margin:10px 0 0;padding:12px 14px;border-radius:8px;background:var(--sf);border:1px solid var(--border)}
.mantra-text-label{font-size:.78rem;font-weight:700;color:var(--gold);margin-bottom:4px;letter-spacing:.02em}
.mantra-text-body{margin:0;line-height:1.85;word-break:break-word;font-family:'Noto Serif SC','Songti SC',Georgia,serif}
.mantra-text-body.iast{font-family:'GentiumPlus',Georgia,serif;font-size:1rem}
.mantra-text-body.ascii{font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:.86rem;color:var(--muted)}
.ssr-audio-bar{display:flex;flex-wrap:wrap;align-items:center;gap:8px 12px;margin:14px 0 18px;padding:11px 15px;border-radius:10px;background:var(--gdb);border:1px solid rgba(176,128,38,.35)}
.ssr-audio-btn{display:inline-flex;align-items:center;gap:6px;padding:7px 14px;border-radius:8px;border:none;background:var(--accent);color:#fffdf8;font-weight:700;font-size:.88rem;cursor:pointer}
.ssr-audio-btn:hover{background:var(--ach)}
.ssr-audio-btn.secondary{background:var(--sf);color:var(--ink);border:1px solid var(--border)}
.ssr-audio-btn.secondary:hover{border-color:var(--accent);color:var(--accent)}
.ssr-audio-status{font-size:.84rem;color:var(--muted)}
.verse-play-btn{display:inline-flex;align-items:center;justify-content:center;width:28px;height:28px;border-radius:50%;border:1px solid var(--border);background:var(--sfa);color:var(--accent);cursor:pointer;font-size:.82rem;margin-left:4px;vertical-align:middle}
.verse-play-btn:hover,.verse-play-btn.active{background:var(--accent);color:#fffdf8;border-color:var(--accent)}
tr.playing-verse{background:var(--gdb)}
.site-footer{border-top:1px solid var(--border);background:transparent;padding:18px 18px 30px;color:var(--muted);font-size:.78rem}
.footer-inner{max-width:1060px;margin:0 auto;display:grid;gap:8px}
.footer-links{display:flex;flex-wrap:wrap;gap:6px 14px}.footer-links a{color:var(--muted)}.footer-links a:hover{color:var(--accent);text-decoration:none}`;

function serializeSafeInlineJson(payload) {
  return JSON.stringify(payload)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

/**
 * Wraps route body HTML into a complete, valid, SEO/GEO-optimized HTML5 document.
 */
export function renderHtmlDocument({
  title,
  description,
  keywords = '',
  canonicalUrl,
  markdownUrl,
  prevUrl = '',
  nextUrl = '',
  robots = ROBOTS_INDEX,
  ogType = 'article',
  jsonLd = null,
  breadcrumbs = [],
  bodyHtml = '',
  lang = 'zh-CN',
  ssrBootstrap = null,
}) {
  const safeCanonical = canonicalUrl || `${CANONICAL_ORIGIN}/`;
  const safeMd = markdownUrl || `${CANONICAL_ORIGIN}/llms.txt`;
  const fullTitle = title.includes(SITE_NAME_ZH) ? title : `${title} | ${SITE_NAME_FULL}`;
  const cleanDesc = String(description || '').replace(/\s+/g, ' ').trim().slice(0, 320);

  const breadcrumbHtml =
    Array.isArray(breadcrumbs) && breadcrumbs.length > 0
      ? `<nav aria-label="面包屑" class="breadcrumb"><ol>${breadcrumbs
          .map((item, idx) => {
            const isLast = idx === breadcrumbs.length - 1;
            if (isLast) {
              return `<li aria-current="page">${escapeHtml(item.label)}</li>`;
            }
            return `<li><a href="${escapeAttr(safeHref(item.href))}">${escapeHtml(item.label)}</a></li>`;
          })
          .join('')}</ol></nav>`
      : '';

  const jsonLdScript = jsonLd
    ? `<script type="application/ld+json">${serializeJsonLd(jsonLd)}</script>`
    : '';

  const paginationLinks = [
    prevUrl ? `<link rel="prev" href="${escapeAttr(prevUrl)}" />` : '',
    nextUrl ? `<link rel="next" href="${escapeAttr(nextUrl)}" />` : '',
  ]
    .filter(Boolean)
    .join('\n');

  const themeToggleScript = `<script>(function(){var b=document.getElementById('ssr-theme-toggle');if(!b)return;function s(){var t=document.documentElement.getAttribute('data-theme')==='light'?'light':'dark';b.textContent=t==='light'?'☾':'☀';}s();b.addEventListener('click',function(){var n=document.documentElement.getAttribute('data-theme')==='light'?'dark':'light';document.documentElement.setAttribute('data-theme',n);var mc=document.querySelector('meta[name="theme-color"]');if(mc)mc.setAttribute('content',n==='dark'?'#0f1117':'#f4efe4');try{localStorage.setItem('sarva_dharani_theme_v1',n);}catch(_e){}s();});})();</script>`;

  const progressiveUpgradeHtml = ssrBootstrap
    ? `
<div id="root" hidden></div>
<script id="sdk-ssr-bootstrap" type="application/json">${serializeSafeInlineJson(ssrBootstrap)}</script>
<script>(function(){
var boot=null;try{var el=document.getElementById('sdk-ssr-bootstrap');if(el&&el.textContent)boot=JSON.parse(el.textContent);}catch(_e){}
var mounted=false,revealed=false;
window.__SDK_REVEAL_SPA__=function(){
  if(revealed)return;revealed=true;
  var css=document.getElementById('sdk-ssr-base-css');if(css)css.disabled=true;
  var sh=document.getElementById('ssr-prerender-shell');if(sh)sh.hidden=true;
  var rt=document.getElementById('root');if(rt)rt.hidden=false;
};
window.__SDK_MOUNT_SPA__=function(fallbackHref){
  if(mounted)return;mounted=true;
  var a=boot&&boot.spaAssets;
  if(!a||!Array.isArray(a.scripts)||a.scripts.length===0){if(fallbackHref)window.location.href=fallbackHref;return;}
  try{sessionStorage.setItem('sdk_interactive_session','1');}catch(_e){}
  (a.preloads||[]).forEach(function(h){var l=document.createElement('link');l.rel='modulepreload';l.href=h;document.head.appendChild(l);});
  (a.styles||[]).forEach(function(h){var l=document.createElement('link');l.rel='stylesheet';l.href=h;document.head.appendChild(l);});
  a.scripts.forEach(function(s){var sc=document.createElement('script');sc.type='module';sc.crossOrigin='anonymous';sc.src=s;document.head.appendChild(sc);});
  if(fallbackHref){setTimeout(function(){if(!revealed)window.location.href=fallbackHref;},10000);}
};
document.addEventListener('click',function(e){
  if(e.defaultPrevented||e.button!==0||e.metaKey||e.ctrlKey||e.shiftKey||e.altKey)return;
  var target=e.target&&e.target.closest?e.target.closest('a[data-spa-upgrade="1"]'):null;
  if(!target)return;
  var a=boot&&boot.spaAssets;if(!a||!Array.isArray(a.scripts)||a.scripts.length===0)return;
  e.preventDefault();
  target.textContent='正在打开完整精读工作台…';
  window.__SDK_MOUNT_SPA__(target.getAttribute('href')||(boot&&boot.spaHref)||'/');
});
try{if(sessionStorage.getItem('sdk_interactive_session')==='1'){window.__SDK_MOUNT_SPA__(null);}}catch(_e){}
})();</script>`
    : '';

  const shellContent = `<header class="site-header">
  <div class="header-inner">
    <a class="brand-link" href="/">
      <span class="brand-seal" aria-hidden="true"><svg viewBox="0 0 100 100" width="100%" height="100%" fill="currentColor" aria-hidden="true" focusable="false"><path d="M59.86 86Q52.37 86 45.52 81.16Q38.68 76.32 34.17 65.98Q32.71 62.56 31.18 60.19Q29.65 57.83 27.58 56.01Q25.5 54.19 22.3 52.37L23.25 50.11Q27.32 52 30.31 53.79Q33.29 55.57 35.51 57.64Q37.73 59.72 39.52 62.59Q41.3 65.47 42.97 69.55Q44.43 73.19 45.74 75.33Q47.05 77.48 48.47 78.57Q49.89 79.67 51.67 79.99Q53.46 80.32 55.93 80.32Q61.03 80.32 64.09 77.63Q67.14 74.93 67.14 70.71Q67.14 67.29 65.32 65.51Q63.5 63.72 60.96 63.72Q58.92 63.72 57.46 64.52Q56.01 65.32 54.55 66.85L48 62.27L63.29 46.18Q60.45 46.11 58.23 45.38Q56.01 44.65 54.11 43.92Q52.22 43.19 50.62 43.19Q47.05 43.19 47.05 46.47Q47.05 47.63 47.78 48.69Q48.51 49.75 49.53 50.55L48.58 52.07Q43.78 50.62 41.77 48.4Q39.77 46.18 39.77 43.19Q39.77 40.21 41.41 38.57Q43.05 36.93 46.03 36.93Q48.22 36.93 50.18 37.62Q52.15 38.32 54.51 39.04Q56.88 39.77 60.16 39.77Q62.7 39.77 65.76 38.93Q68.82 38.1 71.15 36.71L77.7 41.3L60.59 59.35Q63.94 60.37 67.04 62.59Q70.13 64.81 72.13 67.73Q74.13 70.64 74.13 73.84Q74.13 77.41 72.35 80.14Q70.57 82.87 67.36 84.43Q64.16 86 59.86 86Z"/><path d="M55.71 23.9 49.09 19.39 55.93 14 62.49 18.59ZM57.97 32.13Q53.97 32.13 50.36 30.16Q46.76 28.2 43.12 24.41L45.01 22.74Q47.78 25.14 49.89 26.16Q52 27.18 54.19 27.18Q57.03 27.18 59.86 25.58Q62.7 23.97 65.4 21.28L71.95 25.87Q68.82 28.71 65.32 30.42Q61.83 32.13 57.97 32.13Z"/></svg></span>
      <span>${escapeHtml(SITE_NAME_ZH)} <span class="brand-sub">· ${escapeHtml(SITE_NAME_EN)}</span></span>
    </a>
    <form class="header-search" action="/" method="get" role="search">
      <input type="search" name="search" aria-label="检索经咒、梵文或经号" placeholder="搜经咒 / 梵文 / 经号…" />
      <button type="submit">搜索</button>
    </form>
    <div class="header-actions">
      <a class="hdr-btn hdr-btn-theater" href="/?mode=theater" rel="nofollow">▶ 梵音剧场</a>
      <a class="hdr-btn" href="/?tab=ai" rel="nofollow">AI 伴读</a>
      <a class="hdr-btn" href="/topic">佛学百科</a>
      <details class="hdr-menu">
        <summary class="hdr-btn">藏经阁 ▾</summary>
        <nav class="hdr-popover" aria-label="藏经阁与佛典目录">
          <a href="/">经咒精读工作台</a>
          <a href="/dharani">陀罗尼全集</a>
          <a href="/sutra">CBETA 大藏经</a>
          <a href="/topic">佛学专题百科</a>
          <a href="/glossary">梵汉辞典</a>
          <a href="/merits">功德汇编</a>
          <a href="/canon">21 部类目录</a>
          <a href="/databases">30 国际数据库</a>
          <a href="/phonetics">悉昙梵音学堂</a>
          <a href="/ai">佛学 AI 问答</a>
          <a href="/faq">常见问题</a>
          <a href="/about">关于与来源</a>
        </nav>
      </details>
      <button id="ssr-theme-toggle" type="button" class="hdr-btn hdr-theme-btn" aria-label="切换深浅色主题" title="切换深浅色主题">☀</button>
    </div>
  </div>
</header>
${breadcrumbHtml}
<main class="container" id="main-content">
${bodyHtml}
</main>
<footer class="site-footer">
  <div class="footer-inner">
    <div class="footer-links" aria-label="站点导航">
      <a href="/">交互式阅读器</a>
      <a href="/dharani">陀罗尼总目</a>
      <a href="/sutra">CBETA 5,017 部藏经</a>
      <a href="/topic">36 泛佛教专题</a>
      <a href="/glossary">梵汉藏英辞典</a>
      <a href="/merits">原典功德库</a>
      <a href="/canon">21 部类目录</a>
      <a href="/databases">30 国际数据库</a>
      <a href="/phonetics">悉昙梵音学堂</a>
      <a href="/ai">开源佛学 AI</a>
      <a href="/faq">常见问答</a>
      <a href="/about">关于与来源</a>
    </div>
    <div>© ${escapeHtml(SITE_NAME_FULL)} (<a href="${CANONICAL_ORIGIN}/">sarvakosa.com</a>) · 权威梵文陀罗尼全集、CBETA 大藏经与悉昙音义佛学研究平台</div>
  </div>
</footer>`;

  return `<!doctype html>
<html lang="${escapeAttr(lang)}" data-theme="dark">
<head>
<script async src="https://www.googletagmanager.com/gtm.js?id=GTM-M7BGQS87"></script>
<script>
  window.dataLayer = window.dataLayer || [];
  function gtag(){dataLayer.push(arguments);}
  gtag('js', new Date());
</script>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0, viewport-fit=cover" />
<title>${escapeHtml(fullTitle)}</title>
<meta name="description" content="${escapeAttr(cleanDesc)}" />
${keywords ? `<meta name="keywords" content="${escapeAttr(keywords)}" />\n` : ''}<meta name="author" content="${escapeAttr(SITE_NAME_FULL)}" />
<meta name="robots" content="${escapeAttr(robots)}" />
<meta name="theme-color" content="#0f1117" />
<link rel="canonical" href="${escapeAttr(safeCanonical)}" />
${paginationLinks ? `${paginationLinks}\n` : ''}<link rel="alternate" type="text/markdown" title="Markdown / AI Citation View" href="${escapeAttr(safeMd)}" />
<link rel="alternate" type="text/markdown" title="LLMs Knowledge Directory" href="${CANONICAL_ORIGIN}/llms.txt" />
<link rel="alternate" type="text/markdown" title="LLMs Full Knowledge Corpus" href="${CANONICAL_ORIGIN}/llms-full.txt" />
<link rel="describedby" type="application/openapi+json" title="OpenAPI 3.1 Specification" href="${CANONICAL_ORIGIN}/openapi.json" />
<link rel="alternate" type="application/atom+xml" title="${escapeAttr(SITE_NAME_ZH)}专题更新" href="${CANONICAL_ORIGIN}/feed.xml" />
<link rel="sitemap" type="application/xml" title="Sitemap" href="${CANONICAL_ORIGIN}/sitemap.xml" />
<link rel="icon" type="image/svg+xml" href="/favicon.svg" />
<link rel="apple-touch-icon" href="/apple-touch-icon.png" />
<link rel="manifest" href="/manifest.webmanifest" />
<meta property="og:type" content="${escapeAttr(ogType)}" />
<meta property="og:site_name" content="${escapeAttr(SITE_NAME_FULL)}" />
<meta property="og:title" content="${escapeAttr(fullTitle)}" />
<meta property="og:description" content="${escapeAttr(cleanDesc)}" />
<meta property="og:url" content="${escapeAttr(safeCanonical)}" />
<meta property="og:image" content="${escapeAttr(OG_IMAGE_URL)}" />
<meta property="og:image:width" content="1200" />
<meta property="og:image:height" content="630" />
<meta property="og:locale" content="zh_CN" />
<meta property="og:locale:alternate" content="zh_TW" />
<meta property="og:locale:alternate" content="en_US" />
<meta name="twitter:card" content="summary_large_image" />
<meta name="twitter:title" content="${escapeAttr(fullTitle)}" />
<meta name="twitter:description" content="${escapeAttr(cleanDesc)}" />
<meta name="twitter:image" content="${escapeAttr(OG_IMAGE_URL)}" />
<link rel="preload" href="/fonts/GentiumPlus-Regular.woff2" as="font" type="font/woff2" crossorigin />
<link rel="preload" href="/fonts/NotoSansSiddham-Regular.woff2" as="font" type="font/woff2" crossorigin />
<script>try{var t=localStorage.getItem('sarva_dharani_theme_v1');var m=t==='light'||t==='dark'?t:'dark';document.documentElement.setAttribute('data-theme',m);var mc=document.querySelector('meta[name="theme-color"]');if(mc)mc.setAttribute('content',m==='dark'?'#0f1117':'#f4efe4');}catch(_e){}</script>
<style id="sdk-ssr-base-css">${BASE_CSS}</style>
${jsonLdScript}
</head>
<body>
${ssrBootstrap ? `<div id="ssr-prerender-shell">\n${shellContent}\n</div>${progressiveUpgradeHtml}` : shellContent}
${themeToggleScript}
</body>
</html>`;
}

/**
 * Renders the Answer-First GEO TL;DR Box in the opening ~100 words of an article.
 */
export function renderTldrBox({ zh, en, citations = [], badges = [] }) {
  const badgeHtml =
    badges.length > 0
      ? `<div class="doc-kicker" style="margin-bottom:8px">${badges
          .map((b) => `<span class="badge ${escapeAttr(b.cls || '')}">${escapeHtml(b.text)}</span>`)
          .join('')}</div>`
      : '';
  const citeHtml =
    citations.filter(Boolean).length > 0
      ? `<div class="tldr-meta">${citations
          .filter(Boolean)
          .map((c) => `<span>${escapeHtml(c)}</span>`)
          .join('')}</div>`
      : '';
  return `<section class="tldr-box" aria-label="核心摘要 TL;DR">
  <div class="tldr-label">核心摘要 · Scholarly TL;DR</div>
  ${badgeHtml}
  ${zh ? `<p class="tldr-zh">${escapeHtml(zh)}</p>` : ''}
  ${en ? `<p class="tldr-en">${escapeHtml(en)}</p>` : ''}
  ${citeHtml}
</section>`;
}

/**
 * Renders the prominent 1-click SPA deep-link CTA banner.
 * Marks query-parameter SPA launcher links (`/?...`) with `rel="nofollow"` so crawlers
 * concentrate crawl budget on clean canonical SSR routes (`/dharani/:slug`, `/sutra/:id`, etc.).
 */
export function renderSpaCta({
  href,
  label = '▶ 进入完整精读工作台（48kHz 梵音跟诵 / 28语对照 / AI 伴读）',
  sublabel = '开启完整交互精读工作台：实时 48kHz 古典梵语神经跟诵、多体音义切换、28 语对照翻译、原典功德双链与佛学 AI 伴读。',
  secondaryLinks = [],
  enableInPlaceUpgrade = false,
}) {
  const linkRelAttr = (target) => {
    const safe = safeHref(target);
    if (safe.startsWith('/?')) return ' rel="nofollow"';
    if (/^https?:\/\//i.test(safe)) return ' rel="noopener noreferrer" target="_blank"';
    return '';
  };

  const secHtml =
    secondaryLinks.length > 0
      ? `<div class="cta-links">${secondaryLinks
          .map(
            (l) =>
              `<a class="cta-secondary" href="${escapeAttr(safeHref(l.href))}"${linkRelAttr(l.href)}>${escapeHtml(l.label)}</a>`
          )
          .join('')}</div>`
      : '';

  const upgradeAttr = enableInPlaceUpgrade ? ' data-spa-upgrade="1"' : '';

  return `<aside class="cta-banner" aria-label="交互式阅读器入口">
  <div>
    <a class="cta-btn" href="${escapeAttr(safeHref(href))}"${linkRelAttr(href)}${upgradeAttr}>${escapeHtml(label)}</a>
    ${sublabel ? `<p class="cta-sub">${escapeHtml(sublabel)}</p>` : ''}
    ${secHtml}
  </div>
</aside>`;
}

/**
 * Renders the Answer-First Full Searchable Mantra Text Box (popular Chinese liturgy,
 * classical collation, full Sanskrit IAST, ASCII diacritic-free romanization, and
 * subscript-free modern Chinese phonetics) plus optional inline 48kHz audio controls.
 *
 * All text variants remain directly visible in SSR HTML so Googlebot matches verbatim
 * mantra queries across Simplified Chinese, Traditional Chinese, IAST, and plain ASCII.
 */
export function renderFullMantraTextBox({
  titleZh = '',
  popularZh = '',
  popularTrad = '',
  popularSource = '',
  popularSktIast = '',
  verses = [],
  chantable = 0,
} = {}) {
  const safeVerses = Array.isArray(verses) ? verses.filter(Boolean) : [];
  const joinedIast = popularSktIast || safeVerses.map((v) => String(v.iast || '').trim()).filter(Boolean).join(' ');
  const asciiIast = joinedIast ? stripDiacriticsAscii(joinedIast) : '';
  const joinedClassical = safeVerses
    .map((v) => String(v.classicalZh || '').trim())
    .filter(Boolean)
    .join(' ');
  const joinedModernClean = safeVerses
    .map((v) => stripSubscriptPhonetics(v.modernZh || ''))
    .filter(Boolean)
    .join(' ');

  const primaryZhText = String(popularZh || '').trim() || joinedClassical;
  const distinctTrad =
    popularTrad && popularTrad.trim() && popularTrad.trim() !== primaryZhText ? popularTrad.trim() : '';

  if (!primaryZhText && !joinedIast) return '';

  const blocks = [];
  if (primaryZhText) {
    blocks.push(`<div class="mantra-text-block">
  <div class="mantra-text-label">${popularZh ? '通行汉传咒文全文（简体）' : '原典古汉语音译全文'}${popularSource ? ` · ${escapeHtml(popularSource)}` : ''}</div>
  <p class="mantra-text-body" id="mantra-copy-zh">${escapeHtml(primaryZhText)}</p>
</div>`);
  }
  if (distinctTrad) {
    blocks.push(`<div class="mantra-text-block">
  <div class="mantra-text-label">通行汉传咒文全文（繁体 / 傳統漢字）</div>
  <p class="mantra-text-body">${escapeHtml(distinctTrad)}</p>
</div>`);
  }
  if (joinedIast) {
    blocks.push(`<div class="mantra-text-block">
  <div class="mantra-text-label">完整古典梵文转写（Sanskrit IAST）</div>
  <p class="mantra-text-body iast" id="mantra-copy-iast">${escapeHtml(joinedIast)}</p>
</div>`);
  }
  if (asciiIast && asciiIast.toLowerCase() !== joinedIast.toLowerCase()) {
    blocks.push(`<div class="mantra-text-block">
  <div class="mantra-text-label">无变音符号拉丁拼写（Plain ASCII Romanization）</div>
  <p class="mantra-text-body ascii">${escapeHtml(asciiIast)}</p>
</div>`);
  }
  if (joinedModernClean) {
    blocks.push(`<div class="mantra-text-block">
  <div class="mantra-text-label">现代汉语连续注音拼读</div>
  <p class="mantra-text-body">${escapeHtml(joinedModernClean)}</p>
</div>`);
  }

  const copyButtons = [
    primaryZhText
      ? '<button type="button" class="mantra-copy-btn" data-copy-target="mantra-copy-zh">📋 复制汉译全文</button>'
      : '',
    joinedIast
      ? '<button type="button" class="mantra-copy-btn" data-copy-target="mantra-copy-iast">📋 复制梵文 IAST</button>'
      : '',
  ]
    .filter(Boolean)
    .join('');

  const audioBar =
    chantable === 1 && safeVerses.some((v) => v.iast)
      ? `<div class="ssr-audio-bar" id="audio-player" role="region" aria-label="48kHz 古典梵语跟诵播放器">
  <button type="button" class="ssr-audio-btn" id="ssr-play-all-btn">🔊 本页试听 48kHz 古典梵音</button>
  <button type="button" class="ssr-audio-btn secondary" id="ssr-rate-btn" data-rate="1.0">语速：1.0×</button>
  <span class="ssr-audio-status" id="ssr-audio-status">点击即可按句实时合成古典梵语神经语音（无需离开当前页面）</span>
</div>`
      : '';

  return `<section class="mantra-fulltext-box" aria-labelledby="fulltext-heading">
  <div class="mantra-fulltext-head">
    <h2 id="fulltext-heading">${escapeHtml(titleZh ? `${titleZh}完整咒文速览` : '完整咒文速览')} · Full Searchable Mantra Text</h2>
    ${copyButtons ? `<div class="mantra-copy-actions">${copyButtons}</div>` : ''}
  </div>
  ${audioBar}
  ${blocks.join('\n')}
</section>`;
}

const SSR_INLINE_PLAYER_SCRIPT = `<script>(function(){
var btns=document.querySelectorAll('.mantra-copy-btn');
for(var i=0;i<btns.length;i++){(function(b){b.addEventListener('click',function(){
  var el=document.getElementById(b.getAttribute('data-copy-target')||'');
  if(!el||!navigator.clipboard)return;
  var orig=b.textContent;
  navigator.clipboard.writeText(el.textContent||'').then(function(){b.textContent='✓ 已复制';setTimeout(function(){b.textContent=orig;},1600);}).catch(function(){});
});})(btns[i]);}
var playAll=document.getElementById('ssr-play-all-btn');
var rateBtn=document.getElementById('ssr-rate-btn');
var statusEl=document.getElementById('ssr-audio-status');
var vBtns=Array.prototype.slice.call(document.querySelectorAll('.verse-play-btn'));
if(!vBtns.length)return;
var audio=new Audio(),rate=1.0,seqIdx=-1,seqActive=false;
function setStatus(t){if(statusEl)statusEl.textContent=t;}
function clearHighlight(){
  var trs=document.querySelectorAll('tr.playing-verse');
  for(var j=0;j<trs.length;j++)trs[j].classList.remove('playing-verse');
  for(var k=0;k<vBtns.length;k++)vBtns[k].classList.remove('active');
}
function stopAll(){
  seqActive=false;seqIdx=-1;audio.pause();clearHighlight();
  if(playAll)playAll.textContent='🔊 本页试听 48kHz 古典梵音';
  setStatus('已停止播放');
}
function playVerse(idx,cont){
  if(idx<0||idx>=vBtns.length){stopAll();return;}
  var b=vBtns[idx],iast=b.getAttribute('data-iast')||'';
  if(!iast){if(cont)playVerse(idx+1,true);return;}
  seqIdx=idx;seqActive=!!cont;clearHighlight();
  b.classList.add('active');
  var tr=b.closest('tr');if(tr){tr.classList.add('playing-verse');}
  if(playAll&&cont)playAll.textContent='⏹ 停止连续跟诵';
  setStatus('正在合成并播放第 '+(idx+1)+' / '+vBtns.length+' 句…');
  var q='/api/tts?text='+encodeURIComponent(iast)+'&voice=male&rate='+rate+'&format=';
  audio.onerror=function(){
    if(audio.src.indexOf('format=mp3')!==-1){audio.src=q+'wav';audio.play().catch(function(){});}
    else{setStatus('音频暂忙，请点击上方「在交互式阅读器中打开」使用本地 ONNX 引擎');stopAll();}
  };
  audio.onended=function(){if(seqActive)playVerse(seqIdx+1,true);else{clearHighlight();setStatus('第 '+(idx+1)+' 句播放完成');}};
  audio.src=q+'mp3';
  audio.play().catch(function(){setStatus('浏览器限制了播放，请再次点击按钮');});
}
for(var m=0;m<vBtns.length;m++){(function(idx){vBtns[idx].addEventListener('click',function(){
  if(seqIdx===idx&&!audio.paused){stopAll();}else{playVerse(idx,false);}
});})(m);}
if(playAll){playAll.addEventListener('click',function(){if(seqActive&&!audio.paused){stopAll();}else{playVerse(0,true);}});}
if(rateBtn){rateBtn.addEventListener('click',function(){rate=rate===1.0?0.8:rate===0.8?0.9:1.0;rateBtn.textContent='语速：'+rate.toFixed(1)+'×';});}
})();</script>`;

/**
 * Renders the full Multi-Script Dhāraṇī Verse Table with optional inline 48kHz click-to-play buttons.
 */
export function renderVerseTable(verses, totalVerseCount = 0, { chantable = 0 } = {}) {
  if (!Array.isArray(verses) || verses.length === 0) return '';
  const enrichedVerses = verses.map((v) => enrichSeoVerse(v));
  const hasModern = enrichedVerses.some((v) => v && v.modernZh);
  const hasClassical = enrichedVerses.some((v) => v && v.classicalZh);
  const hasMeaning = enrichedVerses.some((v) => v && (v.meanZh || v.meanEn));
  const enableAudio = chantable === 1 && enrichedVerses.some((v) => v && v.iast);

  const rows = enrichedVerses
    .map((v, idx) => {
      const num = v.i != null ? v.i : idx + 1;
      const playBtn =
        enableAudio && v.iast
          ? `<button type="button" class="verse-play-btn" data-iast="${escapeAttr(v.iast)}" aria-label="播放第 ${escapeAttr(num)} 句梵音" title="播放第 ${escapeAttr(num)} 句 48kHz 梵音">🔊</button>`
          : '';
      const iastBlock = [
        v.iast ? `<div class="iast"><strong>${escapeHtml(v.iast)}</strong>${playBtn}</div>` : '',
        v.ipa ? `<div class="mono" style="color:var(--muted)">${escapeHtml(v.ipa)}</div>` : '',
      ].join('');
      const meanBlock = [
        v.meanZh ? `<div>${escapeHtml(v.meanZh)}</div>` : '',
        v.meanEn ? `<div style="color:var(--muted);font-size:.86rem">${escapeHtml(v.meanEn)}</div>` : '',
      ].join('');
      return `<tr>
  <td class="mono">${escapeHtml(num)}</td>
  <td class="siddham">${escapeHtml(v.siddham || '—')}</td>
  <td class="deva">${escapeHtml(v.deva || '—')}</td>
  <td>${iastBlock || '—'}</td>
  ${hasModern ? `<td>${escapeHtml(v.modernZh || '—')}</td>` : ''}
  ${hasClassical ? `<td>${escapeHtml(v.classicalZh || '—')}</td>` : ''}
  ${hasMeaning ? `<td>${meanBlock || '—'}</td>` : ''}
</tr>`;
    })
    .join('\n');

  const truncatedNote =
    totalVerseCount > enrichedVerses.length
      ? `<p class="card-sub">当前页面展示前 ${enrichedVerses.length} 句（全咒共 ${formatNumber(totalVerseCount)} 句）；点击上方「在交互式阅读器中打开」可浏览完整全部咒句并逐句跟诵。</p>`
      : `<p class="card-sub">本页完整收录全咒全部 ${formatNumber(enrichedVerses.length)} 句，无截断对照。</p>`;

  return `<section aria-labelledby="verses-heading">
  <h2 id="verses-heading">多体梵文咒句音义对照表 · Multi-Script Verse Collation</h2>
  ${truncatedNote}
  <div class="table-wrap">
    <table>
      <thead>
        <tr>
          <th>#</th>
          <th>悉昙梵字 (Siddhaṃ)</th>
          <th>天城文 (Devanāgarī)</th>
          <th>梵文 IAST &amp; IPA</th>
          ${hasModern ? '<th>现代汉语拼读</th>' : ''}
          ${hasClassical ? '<th>古汉语音译</th>' : ''}
          ${hasMeaning ? '<th>汉英逐句释义</th>' : ''}
        </tr>
      </thead>
      <tbody>
${rows}
      </tbody>
    </table>
  </div>
  ${SSR_INLINE_PLAYER_SCRIPT}
</section>`;
}

/**
 * Renders verified MERIT-SPEC v4.0 primary-source CBETA merit quotes & tag badges.
 */
export function renderMeritQuotesSection(
  meritProfile,
  { title = '原典验证功德与经证摘录 · Verified CBETA Merit Quotes (MERIT-SPEC v4.0)', maxQuotes = 12 } = {}
) {
  if (!meritProfile || !meritProfile.hasMerits) return '';
  const summary = meritProfile.summaryZh || meritProfile.shortSummaryZh || '';
  const tags = Array.isArray(meritProfile.tags) ? meritProfile.tags : [];
  const bullets = Array.isArray(meritProfile.bulletPointsZh) ? meritProfile.bulletPointsZh : [];
  const quotes = Array.isArray(meritProfile.evidenceQuotes) ? meritProfile.evidenceQuotes : [];

  const tagPills =
    tags.length > 0
      ? `<ul class="pill-list">${tags
          .map((t) => {
            const slug = MERIT_TAG_TO_SLUG[t];
            return slug
              ? `<li><a href="/merits/${escapeAttr(slug)}"># ${escapeHtml(t)}</a></li>`
              : `<li class="pill-item"># ${escapeHtml(t)}</li>`;
          })
          .join('')}</ul>`
      : '';

  const bulletsHtml =
    bullets.length > 0
      ? `<ul>${bullets.slice(0, 8).map((b) => `<li>${escapeHtml(b)}</li>`).join('')}</ul>`
      : '';

  const objEntries =
    meritProfile.meritsByObject && typeof meritProfile.meritsByObject === 'object'
      ? Object.entries(meritProfile.meritsByObject).filter(([, v]) => v && v.summaryZh)
      : [];
  const objHtml =
    objEntries.length > 0
      ? `<div class="meta-grid">${objEntries
          .map(([k, v]) => {
            const label = v.labelZh || MERIT_OBJECT_LABELS[k] || k;
            const targets = Array.isArray(v.targetNamesZh) && v.targetNamesZh.length
              ? `（${v.targetNamesZh.slice(0, 4).join('、')}）`
              : '';
            return `<dl class="meta-item"><dt>${escapeHtml(label)}${escapeHtml(targets)}</dt><dd>${escapeHtml(v.summaryZh)}</dd></dl>`;
          })
          .join('')}</div>`
      : '';

  const quotesHtml =
    quotes.length > 0
      ? quotes
          .slice(0, maxQuotes)
          .map((q) => {
            const objLbl = q.targetObject ? MERIT_OBJECT_LABELS[q.targetObject] || q.targetObject : '';
            return `<div class="quote-card">
  <blockquote>「${escapeHtml(q.quote)}」</blockquote>
  <div class="quote-meta">
    ${q.verified !== false ? '<span class="badge badge-gold">✓ CBETA 原典逐字核验</span>' : ''}
    ${q.sourceRef ? `<span>出处：${escapeHtml(q.sourceRef)}</span>` : ''}
    ${objLbl ? `<span>对象：${escapeHtml(objLbl)}</span>` : ''}
    ${q.targetNameZh ? `<span>专称：${escapeHtml(q.targetNameZh)}</span>` : ''}
  </div>
</div>`;
          })
          .join('\n')
      : '';

  return `<section aria-labelledby="merits-heading">
  <h2 id="merits-heading">${escapeHtml(title)}</h2>
  ${summary ? `<p><strong>功德综述：</strong>${escapeHtml(summary)}</p>` : ''}
  ${meritProfile.practiceConditionZh ? `<p class="card-sub"><strong>受持条件：</strong>${escapeHtml(meritProfile.practiceConditionZh)}</p>` : ''}
  ${tagPills}
  ${bulletsHtml}
  ${objHtml}
  ${quotesHtml}
</section>`;
}

/**
 * Renders bilingual FAQ items with semantic `<details open>` elements.
 */
export function renderFaqSection(faqs, heading = '常见问题与原典解答 · Frequently Asked Questions') {
  if (!Array.isArray(faqs) || faqs.length === 0) return '';
  const items = faqs
    .filter((f) => f && (f.qZh || f.qEn))
    .map((f) => {
      const q = [f.qZh, f.qEn].filter(Boolean).join(' — ');
      return `<details open>
  <summary>${escapeHtml(q)}</summary>
  <div class="faq-body">
    ${f.aZh ? `<p>${escapeHtml(f.aZh)}</p>` : ''}
    ${f.aEn ? `<p style="color:var(--muted)">${escapeHtml(f.aEn)}</p>` : ''}
    ${f.citationRef ? `<p class="mono" style="color:var(--gold);font-size:.84rem">原典出处 / Reference: ${escapeHtml(f.citationRef)}</p>` : ''}
  </div>
</details>`;
    })
    .join('\n');

  return `<section class="faq-list" aria-labelledby="faq-heading">
  <h2 id="faq-heading">${escapeHtml(heading)}</h2>
  ${items}
</section>`;
}

/**
 * Renders HowTo recitation steps.
 */
export function renderHowToSection(steps, heading = '修持念诵步骤 · How to Recite') {
  if (!Array.isArray(steps) || steps.length === 0) return '';
  const lis = steps
    .map(
      (s) => `<li><strong>${escapeHtml([s.nameZh, s.nameEn].filter(Boolean).join(' · '))}</strong>：${escapeHtml(s.textZh || '')}${s.textEn ? `<div style="color:var(--muted);font-size:.9rem">${escapeHtml(s.textEn)}</div>` : ''}</li>`
    )
    .join('\n');
  return `<section aria-labelledby="howto-heading">
  <h2 id="howto-heading">${escapeHtml(heading)}</h2>
  <ol class="step-list">${lis}</ol>
</section>`;
}

/**
 * Renders multi-script / doctrinal comparison table for Topic Hubs.
 */
export function renderComparisonTable(rows, heading = '核心名相与多语对照表 · Comparative Table') {
  if (!Array.isArray(rows) || rows.length === 0) return '';
  const hasSkt = rows.some((r) => r && r.sanskrit);
  const hasNote = rows.some((r) => r && r.note);
  const trs = rows
    .map(
      (r) => `<tr>
  <td><strong>${escapeHtml(r.label || '')}</strong></td>
  ${hasSkt ? `<td class="iast">${escapeHtml(r.sanskrit || '—')}</td>` : ''}
  <td>${escapeHtml(r.chinese || '—')}</td>
  <td>${escapeHtml(r.english || '—')}</td>
  ${hasNote ? `<td>${escapeHtml(r.note || '—')}</td>` : ''}
</tr>`
    )
    .join('\n');
  return `<section aria-labelledby="cmp-heading">
  <h2 id="cmp-heading">${escapeHtml(heading)}</h2>
  <div class="table-wrap">
    <table>
      <thead>
        <tr>
          <th>项目 / Term</th>
          ${hasSkt ? '<th>梵文 / 巴利 (Sanskrit / Pāli)</th>' : ''}
          <th>汉译 / 义理</th>
          <th>English</th>
          ${hasNote ? '<th>原典与注记</th>' : ''}
        </tr>
      </thead>
      <tbody>${trs}</tbody>
    </table>
  </div>
</section>`;
}

/**
 * Renders clean pagination links (`?page=N`).
 */
export function renderPagination(basePath, page, totalPages, extraQuery = '') {
  if (totalPages <= 1) return '';
  const qPrefix = extraQuery ? `?${extraQuery}&page=` : '?page=';
  const pageHref = (p) => (p <= 1 ? (extraQuery ? `${basePath}?${extraQuery}` : basePath) : `${basePath}${qPrefix}${p}`);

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

/**
 * Renders a clean, helpful scholarly 404 HTML page (`noindex, follow`, status 404).
 */
export function renderNotFoundHtml({
  title = '未找到对应经咒或条目 (404)',
  message = '您访问的经咒编号、佛学专题或辞典词条暂未收录于当前索引中。请使用下方检索或浏览主要佛典栏目。',
  canonicalUrl = `${CANONICAL_ORIGIN}/`,
  markdownUrl = `${CANONICAL_ORIGIN}/llms.txt`,
  breadcrumbs = [
    { label: '首页', href: '/' },
    { label: '未找到页面 (404)', href: canonicalUrl },
  ],
  suggestedLinks = [
    { label: '陀罗尼与真言全集', href: '/dharani' },
    { label: 'CBETA 5,017 部大藏经', href: '/sutra' },
    { label: '36 泛佛教专题知识库', href: '/topic' },
    { label: '梵汉藏英佛学辞典', href: '/glossary' },
    { label: '原典功德分类索引', href: '/merits' },
    { label: '进入交互式阅读器', href: '/' },
  ],
}) {
  const linksHtml = suggestedLinks
    .map((l) => `<li><a href="${escapeAttr(safeHref(l.href))}">${escapeHtml(l.label)}</a></li>`)
    .join('');

  const bodyHtml = `<article class="scholarly-doc not-found-box">
  <span class="badge badge-accent">HTTP 404 · Not Found</span>
  <h1 style="margin-top:12px">${escapeHtml(title)}</h1>
  <p class="subtitle">${escapeHtml(message)}</p>
  <form action="/" method="get" style="display:flex;justify-content:center;gap:8px;max-width:460px;margin:20px auto">
    <input type="search" name="search" placeholder="搜索经名、陀罗尼、梵文 IAST 或 CBETA 经号…" style="flex:1;padding:10px 12px;border:1px solid var(--border);border-radius:8px;background:var(--bg);color:var(--ink)" />
    <button type="submit" class="cta-btn" style="border:none;cursor:pointer">全库检索</button>
  </form>
  <ul class="pill-list" style="justify-content:center;margin-top:22px">${linksHtml}</ul>
</article>`;

  return renderHtmlDocument({
    title,
    description: message,
    canonicalUrl,
    markdownUrl,
    robots: ROBOTS_NOINDEX,
    ogType: 'website',
    breadcrumbs,
    bodyHtml,
  });
}

/**
 * Helper to build a safe link to `/dharani/:slugOrId`.
 */
export function dharaniHref(idOrSlug) {
  return `/dharani/${encodePathSegment(idOrSlug)}`;
}
