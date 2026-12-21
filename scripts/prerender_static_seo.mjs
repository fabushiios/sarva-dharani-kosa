#!/usr/bin/env node
/**
 * scripts/prerender_static_seo.mjs
 *
 * Build-time Static Site Generation (SSG) + Cloudflare Pages `_routes.json` generator.
 *
 * Pre-renders high-value fixed pages, hub indexes, and finite authority detail routes
 * (36 topics, 32 databases, 8 merit categories, 21 canon bulei + Markdown twins) directly
 * into `dist/` by executing the exact Cloudflare Pages Functions handlers against local
 * static shards. Also emits a spec-compliant `dist/_routes.json` (<= 100 combined rules)
 * so Cloudflare Pages serves static assets, SPA shell, `/ort-static/*`, `/models-static/*`,
 * fixed/hub pages, and pre-rendered detail pages directly from CDN at 0 Worker invocations.
 */

import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

const ROOT_DIR = process.cwd();
const DIST_DIR = path.join(ROOT_DIR, 'dist');
const PUBLIC_DIR = path.join(ROOT_DIR, 'public');
const CANONICAL_ORIGIN = 'https://sarvakosa.com';

if (!fs.existsSync(DIST_DIR)) {
  console.error('❌ dist/ does not exist. Run `npm run build` before prerendering static SEO routes.');
  process.exit(1);
}

function createLocalAssetsFetcher() {
  return {
    async fetch(input) {
      const urlStr = typeof input === 'string' ? input : input?.url || '';
      const parsed = new URL(urlStr, CANONICAL_ORIGIN);
      const relPath = decodeURIComponent(parsed.pathname).replace(/^\/+/, '');
      if (!relPath || relPath.includes('..')) {
        return new Response('Not Found', { status: 404 });
      }
      const candidates = [path.join(DIST_DIR, relPath), path.join(PUBLIC_DIR, relPath)];
      const hit = candidates.find((p) => fs.existsSync(p) && fs.statSync(p).isFile());
      if (!hit) {
        return new Response('Not Found', { status: 404 });
      }
      const buf = fs.readFileSync(hit);
      const ct = hit.endsWith('.gz')
        ? 'application/gzip'
        : hit.endsWith('.json')
          ? 'application/json; charset=utf-8'
          : 'application/octet-stream';
      return new Response(buf, {
        status: 200,
        headers: { 'Content-Type': ct },
      });
    },
  };
}

function readGzipJson(relPath) {
  const candidates = [path.join(DIST_DIR, relPath), path.join(PUBLIC_DIR, relPath)];
  const hit = candidates.find((p) => fs.existsSync(p));
  if (!hit) {
    throw new Error(`Missing required SEO shard: ${relPath}`);
  }
  const raw = fs.readFileSync(hit);
  const text = hit.endsWith('.gz') ? zlib.gunzipSync(raw).toString('utf8') : raw.toString('utf8');
  return JSON.parse(text);
}

function writeDistFile(relPath, content) {
  const fullPath = path.join(DIST_DIR, relPath);
  fs.mkdirSync(path.dirname(fullPath), { recursive: true });
  fs.writeFileSync(fullPath, content, 'utf8');
}

function isSafeStaticSlug(seg) {
  return (
    typeof seg === 'string' &&
    seg.length > 0 &&
    seg.length <= 80 &&
    /^[a-zA-Z0-9._-]+$/.test(seg) &&
    !seg.includes('..')
  );
}

async function renderRoute(handler, pathname, params, assets, accept = 'text/html') {
  const url = `${CANONICAL_ORIGIN}${pathname}`;
  const req = new Request(url, {
    method: 'GET',
    headers: { Accept: accept },
  });
  const resp = await handler({
    request: req,
    params,
    env: { ASSETS: assets },
  });
  if (!resp || resp.status !== 200) {
    throw new Error(`Prerender failed for ${pathname} (${accept}): HTTP ${resp?.status ?? 'null'}`);
  }
  const body = await resp.text();
  if (!body || body.trim().length < 64) {
    throw new Error(`Prerender returned unexpectedly short body for ${pathname} (${body.length} chars)`);
  }
  return body;
}

async function main() {
  const assets = createLocalAssetsFetcher();

  const [
    aboutMod,
    aiMod,
    faqMod,
    phoneticsMod,
    topicMod,
    databasesMod,
    meritsMod,
    canonMod,
    dharaniMod,
    sutraMod,
    glossaryMod,
  ] = await Promise.all([
    import('../functions/about.js'),
    import('../functions/ai.js'),
    import('../functions/faq.js'),
    import('../functions/phonetics.js'),
    import('../functions/topic/[[path]].js'),
    import('../functions/databases/[[path]].js'),
    import('../functions/merits/[[path]].js'),
    import('../functions/canon/[[path]].js'),
    import('../functions/dharani/[[path]].js'),
    import('../functions/sutra/[[path]].js'),
    import('../functions/glossary/[[path]].js'),
  ]);

  let htmlCount = 0;
  let mdCount = 0;
  let totalBytes = 0;

  async function renderPair(handler, routePath, params, outBaseRel) {
    const html = await renderRoute(handler, routePath, params, assets, 'text/html');
    writeDistFile(`${outBaseRel}.html`, html);
    htmlCount += 1;
    totalBytes += Buffer.byteLength(html, 'utf8');

    const mdPath = routePath.endsWith('.md') ? routePath : `${routePath}.md`;
    const mdParams =
      Array.isArray(params?.path) && params.path.length > 0
        ? {
            path: [
              ...params.path.slice(0, -1),
              `${params.path[params.path.length - 1]}.md`,
            ],
          }
        : params;
    const md = await renderRoute(handler, mdPath, mdParams, assets, 'text/markdown');
    writeDistFile(`${outBaseRel}.md`, md);
    mdCount += 1;
    totalBytes += Buffer.byteLength(md, 'utf8');
  }

  // 1. Fixed authority pages (0 Worker invocations — not in _routes.json `include`)
  for (const [slug, mod] of [
    ['about', aboutMod],
    ['ai', aiMod],
    ['faq', faqMod],
    ['phonetics', phoneticsMod],
  ]) {
    await renderPair(mod.onRequest, `/${slug}`, {}, slug);
  }

  // 2. Hub index pages (0 Worker invocations — `/<prefix>/*` only matches `/<prefix>/...`)
  for (const [slug, mod] of [
    ['topic', topicMod],
    ['databases', databasesMod],
    ['merits', meritsMod],
    ['canon', canonMod],
    ['dharani', dharaniMod],
    ['sutra', sutraMod],
    ['glossary', glossaryMod],
  ]) {
    await renderPair(mod.onRequest, `/${slug}`, { path: [] }, slug);
  }

  const excludedDetailRoutes = [];

  // 3. All 36 Topic detail pages
  const topicsShard = readGzipJson('seo/topics.json.gz');
  const topicSlugs = (topicsShard.topics || []).map((t) => t.slug).filter(isSafeStaticSlug);
  for (const slug of topicSlugs) {
    await renderPair(topicMod.onRequest, `/topic/${slug}`, { path: [slug] }, `topic/${slug}`);
    excludedDetailRoutes.push(`/topic/${slug}`);
  }

  // 4. All Database detail pages
  const dbShard = readGzipJson('seo/databases.json.gz');
  const dbIds = (dbShard.databases || [])
    .map((d) => d.id || d.slug)
    .filter(isSafeStaticSlug);
  for (const id of dbIds) {
    await renderPair(databasesMod.onRequest, `/databases/${id}`, { path: [id] }, `databases/${id}`);
    excludedDetailRoutes.push(`/databases/${id}`);
  }

  // 5. All 8 Merit category pages
  const meritsShard = readGzipJson('seo/merits-categories.json.gz');
  const meritSlugs = (meritsShard.categories || [])
    .map((c) => c.slug)
    .filter(isSafeStaticSlug);
  for (const slug of meritSlugs) {
    await renderPair(meritsMod.onRequest, `/merits/${slug}`, { path: [slug] }, `merits/${slug}`);
    excludedDetailRoutes.push(`/merits/${slug}`);
  }

  // 6. All 21 Canon Bulei first pages (HTML + MD emitted into dist/ for static mirrors/China Nginx;
  //    `/canon/*` stays Function-routed on Cloudflare Pages so `?page=2..N` pagination works seamlessly)
  const sitePagesShard = readGzipJson('seo/site-pages.json.gz');
  const buleiIds = (sitePagesShard.buleiList || [])
    .map((b) => b.id || b.slug)
    .filter(isSafeStaticSlug);
  for (const bulei of buleiIds) {
    await renderPair(canonMod.onRequest, `/canon/${bulei}`, { path: [bulei] }, `canon/${bulei}`);
  }

  // 7. Emit explicit Cloudflare Pages `_routes.json` (version: 1, <= 100 combined rules, suffix-only wildcards)
  const includeRules = [
    '/api/*',
    '/qa-api/*',
    '/hf-cdn/*',
    '/ort-cdn/*',
    '/zh-tts-cdn/*',
    '/source-proxy/*',
    '/dharani/*',
    '/sutra/*',
    '/topic/*',
    '/glossary/*',
    '/merits/*',
    '/canon/*',
    '/databases/*',
  ];

  const maxExcludeBudget = 100 - includeRules.length;
  const uniqueExcludes = Array.from(new Set(excludedDetailRoutes))
    .filter((r) => r.length <= 100 && !r.includes('*'))
    .slice(0, maxExcludeBudget);

  const routesManifest = {
    version: 1,
    include: includeRules,
    exclude: uniqueExcludes,
  };

  const totalRules = routesManifest.include.length + routesManifest.exclude.length;
  if (totalRules > 100) {
    throw new Error(`_routes.json exceeded Cloudflare Pages 100-rule limit: ${totalRules}`);
  }

  writeDistFile('_routes.json', `${JSON.stringify(routesManifest, null, 2)}\n`);

  console.log(
    `✅ [ssg-prerender] Pre-rendered ${htmlCount} HTML + ${mdCount} Markdown pages (${(totalBytes / 1024 / 1024).toFixed(2)} MiB) and wrote dist/_routes.json (${includeRules.length} include + ${uniqueExcludes.length} exclude = ${totalRules}/100 rules).`
  );
}

main().catch((err) => {
  console.error('❌ [ssg-prerender] Failed:', err);
  process.exit(1);
});
