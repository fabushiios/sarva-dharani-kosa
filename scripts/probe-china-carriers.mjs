#!/usr/bin/env node
/**
 * scripts/probe-china-carriers.mjs
 *
 * Real-Time Mainland China Three-Carrier (Telecom / Unicom / Mobile) + Overseas Prober
 * powered by Globalping API (`https://api.globalping.io/v1`).
 *
 * Features:
 * - Probes all verified legal HTTPS entrypoints (`sarvakosa.com` [Cloudflare], `cn.sarvakosa.com` [EdgeOne],
 *   plus any optional carrier-dedicated origins such as `ct`/`cu`/`cm` via `--origins` or `EXTRA_EDGE_ORIGINS`).
 * - Targets authentic Mainland China carrier ASNs:
 *     * CT   (中国电信): AS4134, AS4809, AS23650, AS4812
 *     * CU   (中国联通): AS4837, AS9929, AS17621, AS17623
 *     * CMCC (中国移动): AS9808, AS56040, AS56041, AS56045, AS24445, AS24444
 *     * OVERSEAS (海外): HK, SG, JP, US, DE
 * - Computes availability-first composite scores (penalizing TCP/TLS resets heavily) with
 *   anti-flap hysteresis so dynamic DNS and client priors never oscillate on minor jitter.
 * - Exports pure scoring/classification functions for Vitest unit testing.
 * - Outputs `public/edge-routing.json`, CSV benchmark table, and Markdown report.
 *
 * Usage:
 *   node scripts/probe-china-carriers.mjs \
 *     --write-manifest public/edge-routing.json \
 *     --csv outputs/china-three-carrier-benchmark.csv \
 *     --markdown outputs/china-three-carrier-benchmark.md
 */

import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

export const GLOBALPING_API_BASE = 'https://api.globalping.io/v1';

export const CARRIER_ASN_MAP = {
  CT: new Set([4134, 4809, 23650, 4812, 4816, 17638, 17799, 23724, 134774, 141739]),
  CU: new Set([4837, 9929, 17621, 17622, 17623, 17816, 4808, 10099, 134542, 134543]),
  CMCC: new Set([
    9808, 56040, 56041, 56042, 56044, 56045, 56046, 56047, 56048, 24400, 24444, 24445, 24547,
    38019, 58453, 134810,
  ]),
};

export const CARRIER_LABELS = {
  CT: '中国电信',
  CU: '中国联通',
  CMCC: '中国移动',
  CN_OTHER: '大陆其他网络',
  OVERSEAS: '海外默认',
};

export const DEFAULT_ORIGINS = [
  {
    id: 'cf',
    origin: 'https://sarvakosa.com',
    host: 'sarvakosa.com',
    provider: 'cloudflare',
    labelZh: 'Cloudflare / 主域入口',
    shortLabel: 'CF',
    enabled: true,
    tlsVerified: true,
    priority: 1,
  },
  {
    id: 'eo',
    origin: 'https://cn.sarvakosa.com',
    host: 'cn.sarvakosa.com',
    provider: 'edgeone',
    labelZh: 'EdgeOne 亚太加速',
    shortLabel: 'EO',
    enabled: true,
    tlsVerified: true,
    priority: 2,
  },
];

export const CARRIER_PROBE_GROUPS = [
  {
    carrier: 'CT',
    locations: [
      { country: 'CN', asn: 4134, limit: 3 },
      { country: 'CN', asn: 23650, limit: 2 },
    ],
  },
  {
    carrier: 'CU',
    locations: [
      { country: 'CN', asn: 4837, limit: 3 },
      { country: 'CN', asn: 9929, limit: 2 },
    ],
  },
  {
    carrier: 'CMCC',
    locations: [
      { country: 'CN', asn: 56040, limit: 2 },
      { country: 'CN', asn: 56041, limit: 2 },
      { country: 'CN', asn: 56048, limit: 1 },
      { country: 'CN', asn: 24445, limit: 2 },
    ],
  },
  {
    carrier: 'OVERSEAS',
    locations: [
      { country: 'HK', limit: 1 },
      { country: 'SG', limit: 1 },
      { country: 'US', limit: 1 },
    ],
  },
];

export const DEFAULT_PROBE_LOCATIONS = CARRIER_PROBE_GROUPS.flatMap((g) => g.locations);

export function classifyChinaCarrier(asn, networkName = '', country = 'CN') {
  const cc = String(country || '').trim().toUpperCase();
  if (cc && cc !== 'CN') {
    return 'OVERSEAS';
  }
  const numAsn = Number(asn);
  if (Number.isFinite(numAsn)) {
    if (CARRIER_ASN_MAP.CT.has(numAsn)) return 'CT';
    if (CARRIER_ASN_MAP.CU.has(numAsn)) return 'CU';
    if (CARRIER_ASN_MAP.CMCC.has(numAsn)) return 'CMCC';
  }
  const net = String(networkName || '');
  if (/china\s*telecom|chinanet|ctnet/i.test(net)) return 'CT';
  if (/china\s*unicom|cncgroup|china169/i.test(net)) return 'CU';
  if (/china\s*mobile|cmcc|cmnet|mobile\s*communications/i.test(net)) return 'CMCC';
  return 'CN_OTHER';
}

export function classifyEdgeResponseHeaders(headers = {}, providerHint = '') {
  const h = headers && typeof headers === 'object' ? headers : {};
  const eoCache = String(h['eo-cache-status'] || '').trim();
  const cfCache = String(h['cf-cache-status'] || '').trim();
  const hasEo = Boolean(eoCache || h['eo-log-uuid']);
  const isEdgeOne = hasEo || providerHint === 'edgeone';
  const cacheStatus = hasEo ? eoCache : cfCache || eoCache;
  const upperCache = cacheStatus.toUpperCase();
  const cacheHit = upperCache === 'HIT' || upperCache === 'REFRESHHIT' || upperCache === 'REVALIDATED';
  const cfRay = String(h['cf-ray'] || '').trim();
  const cfPop = cfRay.includes('-') ? cfRay.split('-').pop() : '';
  const pop = isEdgeOne
    ? (cfPop ? `EO (origin:${cfPop})` : 'EO')
    : cfPop;
  return {
    providerDetected: isEdgeOne ? 'edgeone' : (cfRay || cfCache ? 'cloudflare' : (providerHint || 'unknown')),
    cacheStatus,
    cacheHit,
    pop,
  };
}

export function percentile(values, p) {
  const clean = values
    .filter((v) => typeof v === 'number' && Number.isFinite(v) && v >= 0)
    .sort((a, b) => a - b);
  if (clean.length === 0) return null;
  if (clean.length === 1) return Math.round(clean[0]);
  const idx = Math.min(clean.length - 1, Math.max(0, Math.ceil((p / 100) * clean.length) - 1));
  return Math.round(clean[idx]);
}

export function computeCarrierMetrics(samples) {
  const list = Array.isArray(samples) ? samples : [];
  const sampleCount = list.length;
  let successCount = 0;
  let resetCount = 0;
  let timeoutCount = 0;
  let cacheHitCount = 0;
  const totals = [];
  const tcps = [];
  const tlss = [];
  const ttfbs = [];

  for (const s of list) {
    if (s.ok) {
      successCount += 1;
      if (typeof s.totalMs === 'number' && Number.isFinite(s.totalMs)) totals.push(s.totalMs);
      if (typeof s.tcpMs === 'number' && Number.isFinite(s.tcpMs)) tcps.push(s.tcpMs);
      if (typeof s.tlsMs === 'number' && Number.isFinite(s.tlsMs)) tlss.push(s.tlsMs);
      if (typeof s.ttfbMs === 'number' && Number.isFinite(s.ttfbMs)) ttfbs.push(s.ttfbMs);
      if (s.cacheHit) cacheHitCount += 1;
    } else {
      const err = String(s.error || '').toLowerCase();
      if (err.includes('reset') || err.includes('econnreset')) resetCount += 1;
      if (err.includes('timeout') || err.includes('timed out')) timeoutCount += 1;
    }
  }

  const failCount = sampleCount - successCount;
  const successRate = sampleCount > 0 ? Number((successCount / sampleCount).toFixed(4)) : 0;
  const p50TotalMs = percentile(totals, 50);
  const p90TotalMs = percentile(totals, 90);
  const p50TcpMs = percentile(tcps, 50);
  const p50TlsMs = percentile(tlss, 50);
  const p50TtfbMs = percentile(ttfbs, 50);
  const cacheHitRate = successCount > 0 ? Number((cacheHitCount / successCount).toFixed(4)) : 0;

  let compositeScore = Number.POSITIVE_INFINITY;
  if (successCount > 0 && p50TotalMs !== null) {
    const p90 = p90TotalMs ?? p50TotalMs;
    const latencyScore = 0.65 * p50TotalMs + 0.35 * p90;
    const availabilityPenalty = (1 - successRate) * 15000;
    compositeScore = Math.round(latencyScore + availabilityPenalty);
  }

  return {
    sampleCount,
    successCount,
    failCount,
    successRate,
    resetCount,
    timeoutCount,
    p50TotalMs,
    p90TotalMs,
    p50TcpMs,
    p50TlsMs,
    p50TtfbMs,
    cacheHitRate,
    compositeScore,
  };
}

export function decideCarrierWinner(carrierId, metricsByOrigin, opts = {}) {
  const minScoreGainMs = opts.minScoreGainMs ?? 120;
  const minScoreGainRatio = opts.minScoreGainRatio ?? 0.12;
  const previousWinnerId = opts.previousWinnerId || null;

  const entries = Object.entries(metricsByOrigin).filter(
    ([, m]) => m && typeof m.sampleCount === 'number' && m.sampleCount > 0
  );

  if (entries.length === 0) {
    const defaultId = carrierId === 'CMCC' ? 'eo' : 'cf';
    const fallbackId = defaultId === 'cf' ? 'eo' : 'cf';
    return {
      recommendedOriginId: defaultId,
      fallbackOriginId: fallbackId,
      switched: false,
      reason: 'No probe samples available; retaining safe carrier default',
    };
  }

  entries.sort((a, b) => {
    const sa = a[1].compositeScore;
    const sb = b[1].compositeScore;
    if (sa !== sb) return sa - sb;
    if (a[1].successRate !== b[1].successRate) return b[1].successRate - a[1].successRate;
    return a[0].localeCompare(b[0]);
  });

  let winnerId = entries[0][0];
  let winnerMetrics = entries[0][1];
  let fallbackId = entries[1]?.[0] || null;
  let reason = '';
  let switched = false;

  // Anti-flap hysteresis: keep previous healthy winner unless challenger beats it by >= 120ms & >= 12%
  if (previousWinnerId && metricsByOrigin[previousWinnerId] && previousWinnerId !== winnerId) {
    const prevM = metricsByOrigin[previousWinnerId];
    const prevHealthy = prevM.successRate >= 0.95 && Number.isFinite(prevM.compositeScore);
    if (prevHealthy && Number.isFinite(winnerMetrics.compositeScore)) {
      const gainMs = prevM.compositeScore - winnerMetrics.compositeScore;
      const gainRatio = prevM.compositeScore > 0 ? gainMs / prevM.compositeScore : 0;
      if (gainMs < minScoreGainMs || gainRatio < minScoreGainRatio) {
        fallbackId = winnerId;
        winnerId = previousWinnerId;
        winnerMetrics = prevM;
        reason = `Hysteresis kept ${previousWinnerId} (score ${prevM.compositeScore} vs challenger ${entries[0][0]} ${entries[0][1].compositeScore}; gain ${gainMs}ms < threshold)`;
      } else {
        switched = true;
      }
    } else {
      switched = true;
    }
  }

  if (!reason) {
    const runner = entries.find(([id]) => id !== winnerId);
    const runnerPart = runner
      ? `; runner-up ${runner[0]} ok=${Math.round(runner[1].successRate * 100)}% p50=${runner[1].p50TotalMs ?? 'N/A'}ms`
      : '';
    reason = `Winner ${winnerId}: ok=${Math.round(winnerMetrics.successRate * 100)}% p50=${winnerMetrics.p50TotalMs ?? 'N/A'}ms p90=${winnerMetrics.p90TotalMs ?? 'N/A'}ms score=${Number.isFinite(winnerMetrics.compositeScore) ? winnerMetrics.compositeScore : 'FAIL'}${runnerPart}`;
  }

  return {
    recommendedOriginId: winnerId,
    fallbackOriginId: fallbackId,
    switched,
    reason,
  };
}

export function buildRoutingManifest(
  existingManifest,
  carrierResults,
  origins = DEFAULT_ORIGINS,
  generatedAt = new Date().toISOString()
) {
  const base = existingManifest && typeof existingManifest === 'object' ? existingManifest : {};
  const carriersOut = {};

  for (const carrierId of ['CT', 'CU', 'CMCC', 'OVERSEAS']) {
    const entry = carrierResults[carrierId];
    if (!entry) continue;
    const compactMetrics = {};
    for (const [oid, m] of Object.entries(entry.metricsByOrigin || {})) {
      compactMetrics[oid] = {
        successRate: m.successRate,
        p50Ms: m.p50TotalMs,
        p90Ms: m.p90TotalMs,
        sampleCount: m.sampleCount,
      };
    }
    carriersOut[carrierId] = {
      nameZh: CARRIER_LABELS[carrierId] || carrierId,
      recommendedOriginId: entry.decision.recommendedOriginId,
      fallbackOriginId: entry.decision.fallbackOriginId,
      reason: entry.decision.reason,
      metrics: compactMetrics,
    };
  }

  return {
    version: 1,
    generatedAt,
    source: 'globalping-three-carrier-live-probe',
    probePath: '/edge-probe.json',
    cacheTtlMs: base.cacheTtlMs || 600000,
    hedge: base.hedge || {
      minDelayMs: 450,
      maxDelayMs: 1400,
      ewmaMultiplier: 1.8,
    },
    origins: origins.map((o) => ({
      id: o.id,
      origin: o.origin,
      host: o.host,
      provider: o.provider,
      labelZh: o.labelZh,
      shortLabel: o.shortLabel,
      enabled: o.enabled !== false,
      tlsVerified: o.tlsVerified !== false,
      priority: o.priority ?? 10,
    })),
    carriers: carriersOut,
  };
}

function parseOriginsFlag(raw) {
  if (!raw) return [];
  return raw
    .split(',')
    .map((part) => part.trim())
    .filter(Boolean)
    .map((part, idx) => {
      const eq = part.indexOf('=');
      if (eq <= 0) throw new Error(`Invalid origin entry (expected id=https://host): ${part}`);
      const id = part.slice(0, eq).trim();
      const rawUrl = part.slice(eq + 1).trim();
      const u = new URL(rawUrl);
      const known = DEFAULT_ORIGINS.find((d) => d.id === id || d.host === u.hostname.toLowerCase());
      return {
        id,
        origin: u.origin,
        host: u.hostname.toLowerCase(),
        provider: known?.provider || 'carrier-edge',
        labelZh: known?.labelZh || `${id.toUpperCase()} 专线节点`,
        shortLabel: known?.shortLabel || id.toUpperCase(),
        enabled: true,
        tlsVerified: true,
        priority: known?.priority ?? 10 + idx,
      };
    });
}

async function gpFetch(endpoint, options = {}) {
  const headers = {
    'User-Agent': 'sarva-dharani-kosa-carrier-probe/1.0',
    ...(options.body ? { 'Content-Type': 'application/json' } : {}),
  };
  const token = process.env.GLOBALPING_API_TOKEN || '';
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }
  const resp = await fetch(`${GLOBALPING_API_BASE}${endpoint}`, {
    signal: AbortSignal.timeout(20000),
    ...options,
    headers,
  });
  if (!resp.ok) {
    const txt = await resp.text().catch(() => '');
    throw new Error(`Globalping API ${endpoint} HTTP ${resp.status}: ${txt.slice(0, 200)}`);
  }
  return resp.json();
}

async function runGlobalpingHttpMeasurement(host, reqPath, locations) {
  const created = await gpFetch('/measurements', {
    method: 'POST',
    body: JSON.stringify({
      type: 'http',
      target: host,
      locations,
      measurementOptions: {
        protocol: 'HTTPS',
        request: {
          method: 'HEAD',
          path: reqPath,
        },
      },
    }),
  });
  const id = created.id;
  for (let attempt = 0; attempt < 35; attempt++) {
    await new Promise((r) => setTimeout(r, 1500));
    const data = await gpFetch(`/measurements/${id}`);
    if (data.status !== 'in-progress') {
      return data;
    }
  }
  return gpFetch(`/measurements/${id}`);
}

function escapeCsvCell(v) {
  const s = v === null || v === undefined ? '' : String(v);
  if (/[",\n\r]/.test(s)) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

function formatMarkdownReport(generatedAt, origins, paths, carrierResults, rawRows) {
  if (rawRows.length === 0) return `# 三网测速未完成\n\n时间：${generatedAt}\n\n有效样本为 0；没有测速结论，没有写入路由清单，也不能据此切换 DNS。具体 API 错误见 JSON 的 measurementErrors。\n`;

  const lines = [
    `# 中国大陆三网与海外实时 HTTPS 测速报告`,
    ``,
    `- **测试时间 (UTC)**: ${generatedAt}`,
    `- **探测路径**: ${paths.map((p) => `\`${p}\``).join(', ')}`,
    `- **探测入口**: ${origins.map((o) => `\`${o.id}\` (${o.host})`).join(' vs ')}`,
    `- **总样本数**: ${rawRows.length}`,
    ``,
    `## 三网推荐调度汇总`,
    ``,
    `| 运营商 | 测速候选入口（切换另需健康检查） | 已测备用入口 | 各入口实测 (成功率 / P50 / P90 / 综合分) | 决策说明 |`,
    `| --- | --- | --- | --- | --- |`,
  ];

  for (const cid of ['CT', 'CU', 'CMCC', 'OVERSEAS']) {
    const entry = carrierResults[cid];
    if (!entry) continue;
    const summaryParts = origins.map((o) => {
      const m = entry.metricsByOrigin[o.id];
      if (!m || m.sampleCount === 0) return `${o.shortLabel}: N/A`;
      const pct = Math.round(m.successRate * 100);
      const p50 = m.p50TotalMs !== null ? `${m.p50TotalMs}ms` : 'FAIL';
      const p90 = m.p90TotalMs !== null ? `${m.p90TotalMs}ms` : 'FAIL';
      const sc = Number.isFinite(m.compositeScore) ? m.compositeScore : '∞';
      return `${o.shortLabel}: ${pct}% (${m.successCount}/${m.sampleCount}) P50=${p50} P90=${p90} score=${sc}`;
    });
    lines.push(
      `| ${CARRIER_LABELS[cid]} (${cid}) | \`${entry.decision.recommendedOriginId}\` | ${entry.decision.fallbackOriginId ? `\`${entry.decision.fallbackOriginId}\`` : '未配置'} | ${summaryParts.join('<br>')} | ${entry.decision.reason} |`
    );
  }

  lines.push(
    ``,
    `## 原始节点探测明细`,
    ``,
    `| 运营商 | 城市 | ASN | 网络 | 入口 | 路径 | 结果 | 状态码 | 解析 IP | 总耗时 | TCP | TLS | TTFB | 缓存 | 节点/错误 |`,
    `| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |`
  );

  for (const row of rawRows) {
    lines.push(
      `| ${row.carrier} | ${row.city} | AS${row.asn} | ${row.network} | ${row.originId} | \`${row.path}\` | ${row.ok ? 'OK' : 'FAIL'} | ${row.statusCode ?? '-'} | ${row.resolvedIp || '-'} | ${row.totalMs ?? '-'}ms | ${row.tcpMs ?? '-'}ms | ${row.tlsMs ?? '-'}ms | ${row.ttfbMs ?? '-'}ms | ${row.cacheStatus || '-'} | ${row.ok ? row.pop || '-' : row.error || 'failed'} |`
    );
  }
  lines.push('');
  return lines.join('\n');
}

function parseCliArgs(argv) {
  const args = {
    paths: ['/', '/fonts/GentiumPlus-Regular.woff2'],
    origins: [...DEFAULT_ORIGINS],
    writeManifest: '',
    csvOut: '',
    mdOut: '',
    jsonOut: '',
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--paths' && argv[i + 1]) {
      args.paths = argv[++i]
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
    } else if (a === '--origins' && argv[i + 1]) {
      args.origins = parseOriginsFlag(argv[++i]);
    } else if (a === '--write-manifest' && argv[i + 1]) {
      args.writeManifest = argv[++i];
    } else if (a === '--csv' && argv[i + 1]) {
      args.csvOut = argv[++i];
    } else if (a === '--markdown' && argv[i + 1]) {
      args.mdOut = argv[++i];
    } else if (a === '--json' && argv[i + 1]) {
      args.jsonOut = argv[++i];
    }
  }
  if (process.env.EXTRA_EDGE_ORIGINS) {
    const extra = parseOriginsFlag(process.env.EXTRA_EDGE_ORIGINS);
    for (const item of extra) {
      if (!args.origins.some((o) => o.id === item.id || o.host === item.host)) {
        args.origins.push(item);
      }
    }
  }
  return args;
}

async function main() {
  const args = parseCliArgs(process.argv.slice(2));
  const generatedAt = new Date().toISOString();

  let existingManifest = null;
  if (args.writeManifest && fs.existsSync(args.writeManifest)) {
    try {
      existingManifest = JSON.parse(fs.readFileSync(args.writeManifest, 'utf8'));
    } catch {
      existingManifest = null;
    }
  }

  const rawRows = [];
  const measurementErrors = [];
  for (const reqPath of args.paths) {
    for (const originDesc of args.origins) {
      for (const group of CARRIER_PROBE_GROUPS) {
        console.log(
          `🔎 Probing ${originDesc.id} (${originDesc.host}${reqPath}) [${group.carrier}] via Globalping...`
        );
        let res;
        try {
          res = await runGlobalpingHttpMeasurement(originDesc.host, reqPath, group.locations);
        } catch (err) {
          measurementErrors.push({originId: originDesc.id, path: reqPath, carrier: group.carrier, error: err instanceof Error ? err.message : String(err)});
          console.warn(
            `⚠️ Skipping ${originDesc.id}${reqPath} [${group.carrier}]: ${err instanceof Error ? err.message : String(err)}`
          );
          continue;
        }
        for (const item of res.results || []) {
          const probe = item.probe || {};
          const r = item.result || {};
          const t = r.timings || {};
          const h = r.headers || {};
          const carrier = classifyChinaCarrier(probe.asn, probe.network, probe.country);
          const ok = r.status === 'finished' && r.statusCode >= 200 && r.statusCode < 400;
          const { cacheStatus, cacheHit, pop } = classifyEdgeResponseHeaders(h, originDesc.provider);
          const errSnippet = ok
            ? ''
            : String(r.rawOutput || r.status || 'failed')
                .replace(/\s+/g, ' ')
                .trim()
                .slice(0, 140);

          rawRows.push({
            timestamp: generatedAt,
            carrier,
            country: probe.country || '',
            city: probe.city || '',
            asn: probe.asn || 0,
            network: probe.network || '',
            originId: originDesc.id,
            host: originDesc.host,
            path: reqPath,
            ok,
            statusCode: r.statusCode ?? null,
            resolvedIp: r.resolvedAddress || '',
            totalMs: typeof t.total === 'number' ? Math.round(t.total) : null,
            dnsMs: typeof t.dns === 'number' ? Math.round(t.dns) : null,
            tcpMs: typeof t.tcp === 'number' ? Math.round(t.tcp) : null,
            tlsMs: typeof t.tls === 'number' ? Math.round(t.tls) : null,
            ttfbMs: typeof t.firstByte === 'number' ? Math.round(t.firstByte) : null,
            cacheStatus,
            cacheHit,
            pop,
            error: errSnippet,
          });
        }
      }
    }
  }

  const carrierResults = {};
  for (const carrierId of ['CT', 'CU', 'CMCC', 'OVERSEAS']) {
    const metricsByOrigin = {};
    for (const o of args.origins) {
      const samples = rawRows.filter((r) => r.carrier === carrierId && r.originId === o.id);
      metricsByOrigin[o.id] = computeCarrierMetrics(samples);
    }
    const previousWinnerId = existingManifest?.carriers?.[carrierId]?.recommendedOriginId || null;
    const decision = decideCarrierWinner(carrierId, metricsByOrigin, { previousWinnerId });
    carrierResults[carrierId] = { metricsByOrigin, decision };
  }

  const manifest = buildRoutingManifest(existingManifest, carrierResults, args.origins, generatedAt);

  console.log('\n=== 三网实时探测与调度结论 ===');
  for (const cid of ['CT', 'CU', 'CMCC', 'OVERSEAS']) {
    const c = manifest.carriers[cid];
    if (!c) continue;
    console.log(
      `  • ${c.nameZh} (${cid}): 主用=${c.recommendedOriginId}, 容灾=${c.fallbackOriginId} | ${c.reason}`
    );
  }

  const missingCoverage = CARRIER_PROBE_GROUPS.flatMap(group => args.origins.filter(o => !rawRows.some(r => r.carrier === group.carrier && r.originId === o.id)).map(o => `${group.carrier}/${o.id}`));
  if (args.writeManifest && missingCoverage.length === 0) {
    fs.mkdirSync(path.dirname(path.resolve(args.writeManifest)), { recursive: true });
    fs.writeFileSync(args.writeManifest, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
    console.log(`✅ Updated routing manifest: ${args.writeManifest}`);
  }

  if (args.jsonOut) {
    fs.mkdirSync(path.dirname(path.resolve(args.jsonOut)), { recursive: true });
    fs.writeFileSync(
      args.jsonOut,
      `${JSON.stringify({ generatedAt, complete: missingCoverage.length === 0, missingCoverage, measurementErrors, manifest: missingCoverage.length ? null : manifest, carrierResults, rawRows }, null, 2)}\n`,
      'utf8'
    );
    console.log(`✅ Wrote JSON report: ${args.jsonOut}`);
  }

  if (args.csvOut) {
    const cols = [
      'timestamp',
      'carrier',
      'country',
      'city',
      'asn',
      'network',
      'originId',
      'host',
      'path',
      'ok',
      'statusCode',
      'resolvedIp',
      'totalMs',
      'dnsMs',
      'tcpMs',
      'tlsMs',
      'ttfbMs',
      'cacheStatus',
      'pop',
      'error',
    ];
    const csvLines = [
      cols.join(','),
      ...rawRows.map((row) => cols.map((c) => escapeCsvCell(row[c])).join(',')),
    ];
    fs.mkdirSync(path.dirname(path.resolve(args.csvOut)), { recursive: true });
    fs.writeFileSync(args.csvOut, `${csvLines.join('\n')}\n`, 'utf8');
    console.log(`✅ Wrote CSV report: ${args.csvOut}`);
  }

  if (args.mdOut) {
    const md = formatMarkdownReport(generatedAt, args.origins, args.paths, carrierResults, rawRows);
    fs.mkdirSync(path.dirname(path.resolve(args.mdOut)), { recursive: true });
    fs.writeFileSync(args.mdOut, md, 'utf8');
    console.log(`✅ Wrote Markdown report: ${args.mdOut}`);
  }
  if (missingCoverage.length) throw new Error(`Incomplete probe coverage (${missingCoverage.join(', ')}). No routing manifest written. Check measurementErrors in the JSON report.`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main().catch((err) => {
    console.error('❌ [probe-china-carriers] Failed:', err);
    process.exit(1);
  });
}
