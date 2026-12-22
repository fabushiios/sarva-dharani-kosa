#!/usr/bin/env node
/**
 * scripts/check-china-readiness.mjs
 *
 * Automated post-build audit verifying Mainland China reachability & Cloudflare Pages quota guards:
 *   1. Zero GFW-blocked domains (fonts.googleapis.com, fonts.gstatic.com, huggingface.co preconnect,
 *      cdn.jsdelivr.net preconnect) in `dist/index.html`.
 *   2. Static zero-Worker assets present: `/ort-static/*`, `/models-static/*`, `/corpus/canon-catalog.json.gz`.
 *   3. Explicit `dist/_routes.json` present and valid (<= 100 combined rules, no invalid mid-path wildcards).
 *   4. `dist/robots.txt` blocks non-SEO Worker endpoints (`/api/tts`, `/api/health`, `/hf-cdn/`) while keeping `/api/geo/` open.
 *   5. `dist/_headers` configures immutable caching for `/ort-static/*` and `/models-static/*`.
 *   6. Every file in `dist/` is <= 24 MiB (Cloudflare Pages hard cap is 25 MiB) and total file count < 20,000.
 */

import fs from 'node:fs';
import path from 'node:path';

const DIST_DIR = path.join(process.cwd(), 'dist');
const MAX_SINGLE_FILE_BYTES = 24 * 1024 * 1024;
const MAX_PAGES_FILES = 20000;

const errors = [];
const warnings = [];

function check(cond, msg) {
  if (!cond) errors.push(msg);
}

if (!fs.existsSync(DIST_DIR)) {
  console.error('❌ [china-audit] dist/ directory not found. Run `npm run build` first.');
  process.exit(1);
}

// 1. Audit dist/index.html for GFW-blocked external boot dependencies
const indexHtmlPath = path.join(DIST_DIR, 'index.html');
check(fs.existsSync(indexHtmlPath), 'Missing dist/index.html');
if (fs.existsSync(indexHtmlPath)) {
  const html = fs.readFileSync(indexHtmlPath, 'utf8');
  for (const blocked of [
    'fonts.googleapis.com',
    'fonts.gstatic.com',
    'rel="preconnect" href="https://huggingface.co"',
    'rel="preconnect" href="https://cdn.jsdelivr.net"',
  ]) {
    check(!html.includes(blocked), `dist/index.html still contains GFW-blocked/slow external reference: ${blocked}`);
  }
}

// 2. Verify static zero-Worker runtime assets
const requiredStaticFiles = [
  'edge-probe.json',
  'edge-routing.json',
  'ort-static/ort.min.js',
  'ort-static/ort-wasm-simd-threaded.mjs',
  'ort-static/ort-wasm-simd-threaded.wasm',
  'models-static/vocabs.json',
  'models-static/onnx_mobile/sa.onnx',
  'models-static/onnx_mobile/sa_female.onnx',
  'corpus/canon-catalog.json.gz',
  'about.html',
  'about.md',
  'topic.html',
  'topic.md',
  'databases.html',
  'merits.html',
  'canon.html',
  'dharani.html',
  'sutra.html',
  'glossary.html',
];
for (const rel of requiredStaticFiles) {
  const full = path.join(DIST_DIR, rel);
  check(fs.existsSync(full) && fs.statSync(full).size > 0, `Missing required static zero-Worker asset: dist/${rel}`);
}

// 3. Verify dist/_routes.json compliance
const routesPath = path.join(DIST_DIR, '_routes.json');
check(fs.existsSync(routesPath), 'Missing dist/_routes.json');
if (fs.existsSync(routesPath)) {
  try {
    const routes = JSON.parse(fs.readFileSync(routesPath, 'utf8'));
    check(routes.version === 1, 'dist/_routes.json version must be 1');
    check(Array.isArray(routes.include) && routes.include.length >= 1, 'dist/_routes.json must have >= 1 include rule');
    check(Array.isArray(routes.exclude), 'dist/_routes.json exclude must be an array');
    const total = (routes.include?.length || 0) + (routes.exclude?.length || 0);
    check(total <= 100, `dist/_routes.json has ${total} rules (Cloudflare Pages max is 100)`);
    for (const rule of [...(routes.include || []), ...(routes.exclude || [])]) {
      check(typeof rule === 'string' && rule.startsWith('/'), `Invalid _routes.json rule: ${rule}`);
      check(rule.length <= 100, `_routes.json rule exceeds 100 chars: ${rule}`);
      const starIdx = rule.indexOf('*');
      if (starIdx !== -1) {
        check(starIdx === rule.length - 1, `_routes.json wildcard must be at end of rule: ${rule}`);
      }
    }
  } catch (e) {
    errors.push(`Failed to parse dist/_routes.json: ${e.message}`);
  }
}

// 4. Verify dist/robots.txt hardening
const robotsPath = path.join(DIST_DIR, 'robots.txt');
check(fs.existsSync(robotsPath), 'Missing dist/robots.txt');
if (fs.existsSync(robotsPath)) {
  const robots = fs.readFileSync(robotsPath, 'utf8');
  for (const rule of [
    'Disallow: /api/tts',
    'Disallow: /api/syllable/',
    'Disallow: /api/health',
    'Disallow: /hf-cdn/',
    'Disallow: /models-static/',
    'Disallow: /ort-static/',
  ]) {
    check(robots.includes(rule), `dist/robots.txt missing Worker-protection rule: ${rule}`);
  }
  check(!robots.includes('Disallow: /api/geo/'), 'dist/robots.txt must NOT disallow /api/geo/');
}

// 5. Verify dist/_headers
const headersPath = path.join(DIST_DIR, '_headers');
check(fs.existsSync(headersPath), 'Missing dist/_headers');
if (fs.existsSync(headersPath)) {
  const hdrs = fs.readFileSync(headersPath, 'utf8');
  check(hdrs.includes('/ort-static/*'), 'dist/_headers missing /ort-static/* immutable rule');
  check(hdrs.includes('/models-static/*'), 'dist/_headers missing /models-static/* immutable rule');
  check(hdrs.includes('/edge-probe.json'), 'dist/_headers missing /edge-probe.json rule');
  const sMaxAgeMatch = hdrs.match(/s-maxage=(\d+)/);
  check(
    Boolean(sMaxAgeMatch && Number(sMaxAgeMatch[1]) >= 300),
    'dist/_headers missing s-maxage>=300 for EdgeOne HTML caching'
  );
  check(hdrs.includes('CDN-Cache-Control:'), 'dist/_headers missing CDN-Cache-Control for edge caching');
  check(hdrs.includes('Timing-Allow-Origin: *'), 'dist/_headers missing Timing-Allow-Origin: * for cross-origin latency telemetry');
}

// 6. Walk dist/ for Cloudflare Pages 25 MiB single-file & 20,000 total-file limits
let fileCount = 0;
let totalBytes = 0;
let maxFile = { rel: '', bytes: 0 };

function walk(dir) {
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, ent.name);
    if (ent.isDirectory()) {
      walk(full);
    } else if (ent.isFile()) {
      const sz = fs.statSync(full).size;
      const rel = path.relative(DIST_DIR, full).replace(/\\/g, '/');
      fileCount += 1;
      totalBytes += sz;
      if (sz > maxFile.bytes) {
        maxFile = { rel, bytes: sz };
      }
      if (sz > MAX_SINGLE_FILE_BYTES) {
        errors.push(`File exceeds 24 MiB safety threshold: dist/${rel} (${(sz / 1024 / 1024).toFixed(2)} MiB)`);
      }
    }
  }
}
walk(DIST_DIR);
check(fileCount < MAX_PAGES_FILES, `dist/ has ${fileCount} files (Cloudflare Pages cap is ${MAX_PAGES_FILES})`);

if (fs.existsSync(path.join(DIST_DIR, 'corpus', 'merits-index-v2.json.gz'))) {
  warnings.push('dist/corpus/merits-index-v2.json.gz is still present (22.8 MiB); prune it before Cloudflare Pages deploy.');
}

for (const w of warnings) {
  console.warn(`⚠️ [china-audit] ${w}`);
}

if (errors.length > 0) {
  console.error('❌ [china-audit] Failed with the following issues:');
  for (const e of errors) {
    console.error(`  - ${e}`);
  }
  process.exit(1);
}

console.log(
  `✅ [china-audit] Passed! dist/ has ${fileCount} files (${(totalBytes / 1024 / 1024).toFixed(1)} MiB total; largest file: ${maxFile.rel} = ${(maxFile.bytes / 1024 / 1024).toFixed(2)} MiB < 24 MiB), 0 GFW-blocked boot domains, static ORT/ONNX/catalog & _routes.json verified.`
);
