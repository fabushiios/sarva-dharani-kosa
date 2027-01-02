import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  HF_CHINA_MIRROR_BASE,
  HF_MODEL_CDN_BASE,
  getBrowserOnnxAssetCandidateUrls,
  getBrowserOnnxOrtUrls,
  sendHfKeepAliveBeacon,
} from '../../src/services/audio/browserOnnxTtsEngine';
import { startBuddhistQaKeepAliveBeacon } from '../../src/services/ai/buddhistQaService';
import {
  SEO_ASSET_CACHE_MAX_ENTRIES,
  buildHtmlResponse,
  buildMarkdownResponse,
} from '../../edge-lib/seoAssets.js';
import { GEO_BUCKET_CACHE_MAX_ENTRIES } from '../../edge-lib/geoAssetLoader.js';
import { onRequest as hfCdnOnRequest } from '../../functions/hf-cdn/[[path]].js';
import { onRequest as ortCdnOnRequest } from '../../functions/ort-cdn/[[path]].js';
import { onRequest as sourceProxyOnRequest } from '../../functions/source-proxy/[[path]].js';
import { onRequest as geoApiOnRequest } from '../../functions/api/geo/[[path]].js';

const ROOT = process.cwd();

describe('Plan 1 + Plan 2 Cloudflare Worker Offloading & Mainland China Optimization', () => {
  const origWindow = (globalThis as Record<string, unknown>).window;
  const origFetch = globalThis.fetch;

  afterEach(() => {
    if (origWindow === undefined) {
      delete (globalThis as Record<string, unknown>).window;
    } else {
      (globalThis as Record<string, unknown>).window = origWindow;
    }
    globalThis.fetch = origFetch;
    vi.restoreAllMocks();
  });

  it('removes all GFW-blocked external boot references from index.html and switches translation script fonts to China-accessible fonts.loli.net', () => {
    const indexHtml = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
    expect(indexHtml).not.toContain('fonts.googleapis.com');
    expect(indexHtml).not.toContain('fonts.gstatic.com');
    expect(indexHtml).not.toContain('rel="preconnect" href="https://huggingface.co"');
    expect(indexHtml).not.toContain('rel="preconnect" href="https://cdn.jsdelivr.net"');

    const transSvc = fs.readFileSync(
      path.join(ROOT, 'src/services/translations/scriptureTranslationService.ts'),
      'utf8'
    );
    expect(transSvc).not.toContain('https://fonts.googleapis.com');
    expect(transSvc).toContain('https://fonts.loli.net/css2');
    expect(transSvc).toContain("link.media = 'print'");
  });

  it('keeps sanskrit_phonetic_engine.html and public/sanskrit_phonetic_engine.html byte-identical with static /ort-static/ and /models-static/ priority', () => {
    const rootHtml = fs.readFileSync(path.join(ROOT, 'sanskrit_phonetic_engine.html'), 'utf8');
    const pubHtml = fs.readFileSync(path.join(ROOT, 'public/sanskrit_phonetic_engine.html'), 'utf8');
    expect(rootHtml).toBe(pubHtml);
    expect(rootHtml).toContain("'/ort-static/ort.min.js'");
    expect(rootHtml).toContain('/models-static/${rel}');
    expect(rootHtml).toContain('isCloudflarePagesOrigin()');
  });

  it('prioritizes zero-Worker static /ort-static/ and /models-static/ assets and China mirrors in browserOnnxTtsEngine', () => {
    const ortUrls = getBrowserOnnxOrtUrls();
    expect(ortUrls[0]).toBe('/ort-static/ort.min.js');
    expect(ortUrls[1]).toContain('registry.npmmirror.com');
    expect(ortUrls.indexOf('/ort-cdn/ort.min.js')).toBeGreaterThan(0);

    (globalThis as Record<string, unknown>).window = {
      location: {
        origin: 'https://beta.sarva-dharani-kosa.pages.dev',
        hostname: 'beta.sarva-dharani-kosa.pages.dev',
      },
    };

    const saCandidates = getBrowserOnnxAssetCandidateUrls(`${HF_MODEL_CDN_BASE}/onnx_mobile/sa.onnx`);
    expect(saCandidates[0]).toBe('https://beta.sarva-dharani-kosa.pages.dev/models-static/onnx_mobile/sa.onnx');
    expect(saCandidates[1]).toBe('https://beta.sarva-dharani-kosa.pages.dev/hf-cdn/onnx_mobile/sa.onnx');
    expect(saCandidates[2]).toBe(`${HF_CHINA_MIRROR_BASE}/onnx_mobile/sa.onnx`);
    expect(saCandidates[3]).toBe(`${HF_MODEL_CDN_BASE}/onnx_mobile/sa.onnx`);

    const vocabCandidates = getBrowserOnnxAssetCandidateUrls(`${HF_MODEL_CDN_BASE}/vocabs.json`);
    expect(vocabCandidates[0]).toBe('https://beta.sarva-dharani-kosa.pages.dev/models-static/vocabs.json');

    // Non-static large studio model falls back cleanly to /hf-cdn/ without broken /models-static/ 404
    const studioCandidates = getBrowserOnnxAssetCandidateUrls(`${HF_MODEL_CDN_BASE}/onnx/sa.onnx`);
    expect(studioCandidates[0]).toBe('https://beta.sarva-dharani-kosa.pages.dev/hf-cdn/onnx/sa.onnx');
  });

  it('skips passive keepalive Worker beacons on Cloudflare Pages origins (delegated to GitHub Actions hf-keepalive.yml)', async () => {
    const fetchSpy = vi.fn(async () => new Response('{"status":"ok"}', { status: 200 }));
    globalThis.fetch = fetchSpy as unknown as typeof fetch;
    (globalThis as Record<string, unknown>).window = {
      location: {
        origin: 'https://sarvakosa.com',
        hostname: 'sarvakosa.com',
      },
    };

    sendHfKeepAliveBeacon();
    startBuddhistQaKeepAliveBeacon();
    await new Promise((r) => setTimeout(r, 20));
    expect(fetchSpy).not.toHaveBeenCalled();

    const appSource = fs.readFileSync(path.join(ROOT, 'src/App.tsx'), 'utf8');
    expect(appSource).not.toContain('startBuddhistQaKeepAliveBeacon(');
  });

  it('hardens public/robots.txt against non-SEO compute/proxy endpoints while keeping /api/geo/ open', () => {
    const robots = fs.readFileSync(path.join(ROOT, 'public/robots.txt'), 'utf8');
    for (const rule of [
      'Disallow: /api/tts',
      'Disallow: /api/syllable/',
      'Disallow: /api/health',
      'Disallow: /hf-cdn/',
      'Disallow: /models-static/',
      'Disallow: /ort-static/',
      'Disallow: /qa-api/',
    ]) {
      expect(robots).toContain(rule);
    }
    expect(robots).not.toContain('Disallow: /api/geo/');
  });

  it('enforces bounded Worker isolate memory caches (<= 10 entries) and emits CDN-Cache-Control on SSR, GEO, and proxy Functions', async () => {
    expect(SEO_ASSET_CACHE_MAX_ENTRIES).toBeLessThanOrEqual(10);
    expect(GEO_BUCKET_CACHE_MAX_ENTRIES).toBeLessThanOrEqual(10);

    const htmlResp = buildHtmlResponse('<html>ok</html>', {
      canonicalUrl: 'https://sarvakosa.com/about',
      markdownUrl: 'https://sarvakosa.com/about.md',
      status: 200,
    });
    expect(htmlResp.headers.get('CDN-Cache-Control')).toContain('max-age=604800');
    expect(htmlResp.headers.get('Vary')).toBe('Accept');

    const mdResp = buildMarkdownResponse('# About', {
      canonicalUrl: 'https://sarvakosa.com/about',
      status: 200,
    });
    expect(mdResp.headers.get('CDN-Cache-Control')).toContain('max-age=604800');

    const geoResp = await geoApiOnRequest({
      request: new Request('https://sarvakosa.com/api/geo/stats'),
      params: { path: ['stats'] },
      env: {},
    });
    expect(geoResp.status).toBe(200);
    expect(geoResp.headers.get('CDN-Cache-Control')).toContain('max-age=86400');

    globalThis.fetch = vi.fn(async () => new Response('ok', { status: 200 })) as unknown as typeof fetch;

    const hfImmResp = await hfCdnOnRequest({
      request: new Request('https://sarvakosa.com/hf-cdn/onnx_mobile/sa.onnx'),
      params: { path: ['onnx_mobile', 'sa.onnx'] },
    });
    expect(hfImmResp.headers.get('CDN-Cache-Control')).toContain('max-age=2592000');
    expect(hfImmResp.headers.get('CDN-Cache-Control')).toContain('immutable');

    const hfManifestResp = await hfCdnOnRequest({
      request: new Request('https://sarvakosa.com/hf-cdn/translations/manifest.json.gz'),
      params: { path: ['translations', 'manifest.json.gz'] },
    });
    expect(hfManifestResp.headers.get('CDN-Cache-Control')).toBe('public, max-age=300, stale-while-revalidate=600');

    const ortResp = await ortCdnOnRequest({
      request: new Request('https://sarvakosa.com/ort-cdn/ort.min.js'),
      params: { path: ['ort.min.js'] },
    });
    expect(ortResp.headers.get('CDN-Cache-Control')).toContain('max-age=31536000');

    const srcResp = await sourceProxyOnRequest({
      request: new Request(
        `https://sarvakosa.com/source-proxy/?url=${encodeURIComponent('https://raw.githubusercontent.com/cbeta-org/xml-p5/master/T/T08/T08n0251.xml')}`
      ),
      params: {},
    });
    expect(srcResp.headers.get('CDN-Cache-Control')).toContain('max-age=604800');

    // @ts-expect-error JS Cloudflare edge function module
    const { onRequest: zhTtsCdnOnRequest } = await import('../../functions/zh-tts-cdn/[[path]].js');
    const zhTtsResp = await zhTtsCdnOnRequest({
      request: new Request('https://sarvakosa.com/zh-tts-cdn/xiao_ya.onnx'),
      params: { path: ['xiao_ya.onnx'] },
    });
    expect(zhTtsResp.headers.get('Cache-Control')).toContain('s-maxage=604800');
    expect(zhTtsResp.headers.get('CDN-Cache-Control')).toContain('max-age=604800');
    expect(zhTtsResp.headers.get('Timing-Allow-Origin')).toBe('*');

    const viteCfg = fs.readFileSync(path.join(ROOT, 'vite.config.ts'), 'utf8');
    expect(viteCfg).toContain('Cache-Control: public, max-age=0, must-revalidate');
    expect(viteCfg).toContain('CDN-Cache-Control: public, max-age=0, must-revalidate');
    expect(viteCfg).toContain('CDN-Cache-Control: public, max-age=1800, stale-while-revalidate=86400');
    expect(viteCfg).toContain("  ! CDN-Cache-Control");
  });

  it('upgrades public/sw.js to v151 with navigationPreload, Network-First HTML shell, Cache-First support for /audio/, /ort-static/, /models-static/, and multi-origin hedged failover', () => {
    const sw = fs.readFileSync(path.join(ROOT, 'public/sw.js'), 'utf8');
    expect(sw).toContain("const SW_VERSION = 'v151'");
    expect(sw).toContain('navigationPreload');
    expect(sw).toContain('handleNetworkFirstNavigation');
    expect(sw).toContain("pathname.startsWith('/audio/')");
    expect(sw).toContain("pathname.startsWith('/ort-static/')");
    expect(sw).toContain("pathname.startsWith('/models-static/')");
    expect(sw).toContain('fetchWithMultiOriginHedge');
    expect(sw).toContain("p === '/edge-probe.json'");
  });
});
