import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_PRODUCTION_ORIGINS,
  EDGE_PROBE_PATH,
  configureEdgeRouterForTest,
  edgeFetch,
  expandEdgeCandidateUrls,
  getEdgeRouterSnapshot,
  getPreferredEdgeOrigin,
  initEdgeOriginRouter,
  isMultiOriginRoutingActive,
  reprobeEdgeOrigins,
  resetEdgeRouterForTests,
  setEdgeRouteMode,
} from '../../src/core/network/edgeOriginRouter';
import {
  buildRoutingManifest,
  classifyChinaCarrier,
  computeCarrierMetrics,
  decideCarrierWinner,
} from '../../scripts/probe-china-carriers.mjs';
import {
  buildCarrierDnsPlan,
  buildTc3AuthorizationHeader,
  certMatchesHostname,
} from '../../scripts/sync-china-carrier-dns.mjs';

const ROOT = process.cwd();

describe('Layer-2 Real-Time Multi-Origin Dynamic Router & Layer-1 Three-Carrier Scheduler', () => {
  const origWindow = (globalThis as Record<string, unknown>).window;
  const origFetch = globalThis.fetch;

  afterEach(() => {
    resetEdgeRouterForTests();
    if (origWindow === undefined) {
      delete (globalThis as Record<string, unknown>).window;
    } else {
      (globalThis as Record<string, unknown>).window = origWindow;
    }
    globalThis.fetch = origFetch;
    vi.restoreAllMocks();
  });

  it('stays strictly inactive on localhost, beta pages.dev, and static.hf.space to avoid cross-environment hash mismatch', async () => {
    for (const host of [
      'localhost',
      'beta.sarva-dharani-kosa.pages.dev',
      'bhrum108-sarva-dharani-kosa.static.hf.space',
    ]) {
      resetEdgeRouterForTests();
      (globalThis as Record<string, unknown>).window = {
        location: { origin: `https://${host}`, hostname: host },
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      };
      initEdgeOriginRouter();
      expect(isMultiOriginRoutingActive()).toBe(false);
      expect(expandEdgeCandidateUrls([`https://${host}/corpus/manifest.json`])).toEqual([
        `https://${host}/corpus/manifest.json`,
      ]);
    }
  });

  it('probes Cloudflare vs EdgeOne using zero-Worker /edge-probe.json, penalizes ECONNRESET, and promotes fastest healthy origin', async () => {
    configureEdgeRouterForTest({
      origins: [...DEFAULT_PRODUCTION_ORIGINS],
      currentPageOrigin: 'https://sarvakosa.com',
      active: true,
    });

    const seenUrls: string[] = [];
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      seenUrls.push(url);
      expect(init?.cache).toBe('no-store');
      expect(url).not.toContain('?'); // Must never bust EdgeOne edge cache with random query params
      if (url.startsWith('https://sarvakosa.com')) {
        throw new TypeError('read ECONNRESET');
      }
      await new Promise((r) => setTimeout(r, 15));
      return new Response(JSON.stringify({ ok: true, v: 1 }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }) as unknown as typeof fetch;

    const snap = await reprobeEdgeOrigins(true);
    expect(seenUrls).toContain(`https://sarvakosa.com${EDGE_PROBE_PATH}`);
    expect(seenUrls).toContain(`https://cn.sarvakosa.com${EDGE_PROBE_PATH}`);
    expect(snap.preferredOriginId).toBe('eo');
    expect(getPreferredEdgeOrigin()).toBe('https://cn.sarvakosa.com');
    expect(snap.statsById.cf.consecutiveFailures).toBe(1);
    expect(snap.statsById.cf.circuitOpenUntil).toBeGreaterThan(Date.now());
    expect(snap.statsById.eo.ewmaMs).toBeGreaterThan(0);

    // Candidate URL expansion must place EdgeOne first and Cloudflare second
    expect(expandEdgeCandidateUrls(['/corpus/catalog-index-v1.json.gz'])).toEqual([
      'https://cn.sarvakosa.com/corpus/catalog-index-v1.json.gz',
      'https://sarvakosa.com/corpus/catalog-index-v1.json.gz',
    ]);
  });

  it('rejects HTTP 200 HTML ISP hijack responses during /edge-probe.json probing', async () => {
    configureEdgeRouterForTest({
      origins: [...DEFAULT_PRODUCTION_ORIGINS],
      currentPageOrigin: 'https://sarvakosa.com',
      active: true,
    });

    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.startsWith('https://sarvakosa.com')) {
        return new Response('<html><body>ISP Portal Hijack</body></html>', {
          status: 200,
          headers: { 'Content-Type': 'text/html; charset=utf-8' },
        });
      }
      return new Response(JSON.stringify({ ok: true, v: 1 }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }) as unknown as typeof fetch;

    const snap = await reprobeEdgeOrigins(true);
    expect(snap.preferredOriginId).toBe('eo');
    expect(snap.statsById.cf.lastError).toContain('HTML');
  });

  it('hedges slow GET requests to the backup origin, aborts the slow loser, and rescues immediately on network error', async () => {
    configureEdgeRouterForTest({
      origins: [...DEFAULT_PRODUCTION_ORIGINS],
      currentPageOrigin: 'https://sarvakosa.com',
      active: true,
    });

    let cfAborted = false;
    globalThis.fetch = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === '/corpus/manifest.json' || url.startsWith('https://sarvakosa.com')) {
        return new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => {
            cfAborted = true;
            reject(new DOMException('Aborted', 'AbortError'));
          });
        });
      }
      return Promise.resolve(
        new Response(JSON.stringify({ rescued: true }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })
      );
    }) as unknown as typeof fetch;

    const resp = await edgeFetch('/corpus/manifest.json', undefined, {
      hedgeDelayMs: 25,
      timeoutMs: 2000,
    });
    expect(resp.ok).toBe(true);
    expect(await resp.json()).toEqual({ rescued: true });
    expect(cfAborted).toBe(true);
    const snap = getEdgeRouterSnapshot();
    expect(snap.hedgeRescues).toBe(1);
    expect(snap.preferredOriginId).toBe('eo');
  });

  it('never concurrently hedges non-idempotent POST requests, using sequential failover only on primary failure', async () => {
    configureEdgeRouterForTest({
      origins: [...DEFAULT_PRODUCTION_ORIGINS],
      currentPageOrigin: 'https://sarvakosa.com',
      active: true,
    });

    const callOrder: string[] = [];
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      callOrder.push(url);
      if (url === '/api/tts' || url.startsWith('https://sarvakosa.com')) {
        throw new Error('simulated TLS reset');
      }
      return new Response(JSON.stringify({ audioBase64Wav: 'ok' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }) as unknown as typeof fetch;

    const resp = await edgeFetch('/api/tts', { method: 'POST', body: '{"text":"om"}' });
    expect(resp.ok).toBe(true);
    expect(callOrder).toEqual(['/api/tts', 'https://cn.sarvakosa.com/api/tts']);
    expect(getEdgeRouterSnapshot().failovers).toBe(1);
  });

  it('supports manual route pinning and switches back to auto mode cleanly', () => {
    configureEdgeRouterForTest({
      origins: [...DEFAULT_PRODUCTION_ORIGINS],
      currentPageOrigin: 'https://sarvakosa.com',
      active: true,
    });

    const pinned = setEdgeRouteMode('manual', 'eo');
    expect(pinned.mode).toBe('manual');
    expect(pinned.pinnedOriginId).toBe('eo');
    expect(getPreferredEdgeOrigin()).toBe('https://cn.sarvakosa.com');

    const auto = setEdgeRouteMode('auto');
    expect(auto.mode).toBe('auto');
    expect(auto.pinnedOriginId).toBeNull();
  });

  it('classifies Mainland China Telecom / Unicom / Mobile ASNs & applies availability-first scoring with anti-flap hysteresis', () => {
    expect(classifyChinaCarrier(4134, 'China Telecom', 'CN')).toBe('CT');
    expect(classifyChinaCarrier(23650, 'CHINANET jiangsu', 'CN')).toBe('CT');
    expect(classifyChinaCarrier(4837, 'CHINA UNICOM China169', 'CN')).toBe('CU');
    expect(classifyChinaCarrier(9929, 'China Unicom Industrial', 'CN')).toBe('CU');
    expect(classifyChinaCarrier(56041, 'China Mobile Communications', 'CN')).toBe('CMCC');
    expect(classifyChinaCarrier(24445, 'Henan Mobile Communications', 'CN')).toBe('CMCC');
    expect(classifyChinaCarrier(13335, 'Cloudflare', 'US')).toBe('OVERSEAS');

    // China Mobile: CF has 50% ECONNRESET resets while EO has 100% success -> EO must decisively win
    const cmCf = computeCarrierMetrics([
      { ok: true, totalMs: 850 },
      { ok: false, error: 'read ECONNRESET' },
      { ok: false, error: 'read ECONNRESET' },
      { ok: true, totalMs: 920 },
    ]);
    const cmEo = computeCarrierMetrics([
      { ok: true, totalMs: 950 },
      { ok: true, totalMs: 1100 },
      { ok: true, totalMs: 780 },
      { ok: true, totalMs: 1200 },
    ]);
    expect(cmEo.compositeScore).toBeLessThan(cmCf.compositeScore);
    const cmDecision = decideCarrierWinner('CMCC', { cf: cmCf, eo: cmEo });
    expect(cmDecision.recommendedOriginId).toBe('eo');
    expect(cmDecision.fallbackOriginId).toBe('cf');

    // Hysteresis: minor 50ms difference must NOT flap healthy previous winner
    const ctCf = computeCarrierMetrics([{ ok: true, totalMs: 800 }, { ok: true, totalMs: 820 }]);
    const ctEo = computeCarrierMetrics([{ ok: true, totalMs: 760 }, { ok: true, totalMs: 770 }]);
    const ctSticky = decideCarrierWinner('CT', { cf: ctCf, eo: ctEo }, { previousWinnerId: 'cf' });
    expect(ctSticky.recommendedOriginId).toBe('cf');
    expect(ctSticky.switched).toBe(false);

    // Manifest generation preserves verified origin registry and carrier summaries
    const manifest = buildRoutingManifest(null, {
      CT: { metricsByOrigin: { cf: ctCf, eo: ctEo }, decision: ctSticky },
      CMCC: { metricsByOrigin: { cf: cmCf, eo: cmEo }, decision: cmDecision },
    });
    expect(manifest.origins.map((o) => o.id)).toEqual(['cf', 'eo']);
    expect(manifest.carriers.CMCC.recommendedOriginId).toBe('eo');
    expect(manifest.carriers.CT.recommendedOriginId).toBe('cf');
  });

  it('enforces TLS SNI certificate hostname checks and generates valid DNSPod 3-carrier plans & TC3 signatures', () => {
    expect(certMatchesHostname({ subjectaltname: 'DNS:sarvakosa.com' }, 'sarvakosa.com')).toBe(true);
    expect(certMatchesHostname({ subjectaltname: 'DNS:*.sarvakosa.com' }, 'cn.sarvakosa.com')).toBe(true);
    expect(certMatchesHostname({ subjectaltname: 'DNS:cn.sarvakosa.com' }, 'sarvakosa.com')).toBe(false);
    expect(certMatchesHostname({ subjectaltname: 'DNS:*.cdn.myqcloud.com' }, 'sarvakosa.com')).toBe(false);

    const plan = buildCarrierDnsPlan(
      {
        generatedAt: '2026-12-18T15:30:00Z',
        carriers: {
          CT: { recommendedOriginId: 'cf', fallbackOriginId: 'eo', reason: 'CT prefers CF' },
          CU: { recommendedOriginId: 'eo', fallbackOriginId: 'cf', reason: 'CU prefers EO' },
          CMCC: { recommendedOriginId: 'eo', fallbackOriginId: 'cf', reason: 'CMCC avoids CF reset' },
          OVERSEAS: { recommendedOriginId: 'cf', fallbackOriginId: 'eo', reason: 'Global CF' },
        },
      },
      { domain: 'sarvakosa.com', subdomain: '@', ttl: 120 }
    );

    const byLine = Object.fromEntries(plan.records.map((r) => [r.recordLine, r]));
    expect(byLine['电信'].originId).toBe('cf');
    expect(byLine['联通'].originId).toBe('eo');
    expect(byLine['移动'].originId).toBe('eo');
    expect(byLine['境外'].originId).toBe('cf');
    expect(byLine['默认'].originId).toBe('cf');

    const tc3 = buildTc3AuthorizationHeader({
      secretId: 'AKID_TEST',
      secretKey: 'SECRET_TEST',
      action: 'DescribeRecordList',
      payload: '{"Domain":"sarvakosa.com"}',
      timestampSec: 1766071800,
    });
    expect(tc3.authorization).toMatch(
      /^TC3-HMAC-SHA256 Credential=AKID_TEST\/\d{4}-\d{2}-\d{2}\/dnspod\/tc3_request, SignedHeaders=content-type;host;x-tc-action, Signature=[0-9a-f]{64}$/
    );
  });

  it('keeps index.html boot probe & failover clean, sw.js v70 CORS-unwrapping safe, and static probe assets valid', () => {
    const indexHtml = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
    expect(indexHtml).toContain('__SARVA_EDGE_BOOT__');
    expect(indexHtml).toContain('/edge-probe.json');
    expect(indexHtml).toContain('cn.sarvakosa.com');
    expect(indexHtml).not.toContain('fonts.googleapis.com');

    const sw = fs.readFileSync(path.join(ROOT, 'public/sw.js'), 'utf8');
    expect(sw).toContain("const SW_VERSION = 'v155'");
    expect(sw).toContain("headers.delete('content-encoding')");
    expect(sw).toContain("headers.delete('content-length')");
    expect(sw).toContain('X-Sarva-Edge-Origin');

    const probeJson = JSON.parse(fs.readFileSync(path.join(ROOT, 'public/edge-probe.json'), 'utf8'));
    expect(probeJson.ok).toBe(true);

    const routingJson = JSON.parse(fs.readFileSync(path.join(ROOT, 'public/edge-routing.json'), 'utf8'));
    expect(routingJson.version).toBe(1);
    expect(routingJson.origins.length).toBeGreaterThanOrEqual(2);
    expect(routingJson.carriers).toHaveProperty('CT');
    expect(routingJson.carriers).toHaveProperty('CU');
    expect(routingJson.carriers).toHaveProperty('CMCC');
  });
});
