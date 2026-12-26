#!/usr/bin/env node
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { resolveHybridConfigFromEnv } from './lib/cf-preferred-domains.mjs';

export const EXPECTED_TITLE_RE = /梵音宝典|Sarva-Dhāraṇī-Kośa/;

export const DEFAULT_ENTRIES = [
  { host: 'sarvakosa.com', mode: 'html-200' },
  { host: 'cn.sarvakosa.com', mode: 'html-200' },
  { host: 'www.sarvakosa.com', mode: 'canonical-redirect', expectedLocation: 'https://sarvakosa.com/' },
  { host: 'sarva-dharani-kosa.pages.dev', mode: 'html-200' },
];

export function buildDefaultEntries(env = process.env) {
  const hybrid = resolveHybridConfigFromEnv(env);
  if (!hybrid.isApexHybrid) {
    return DEFAULT_ENTRIES;
  }
  const entries = [
    { host: 'sarvakosa.com', mode: 'html-200' },
    { host: 'www.sarvakosa.com', mode: 'canonical-redirect', expectedLocation: 'https://sarvakosa.com/' },
    { host: 'sarva-dharani-kosa.pages.dev', mode: 'html-200' },
  ];
  if (hybrid.retireCnRedirect) {
    entries.push({
      host: 'cn.sarvakosa.com',
      mode: 'canonical-redirect',
      expectedLocation: 'https://sarvakosa.com/',
    });
  }
  return entries;
}

function normalizeRedirectUrl(raw, baseHost) {
  if (!raw) return '';
  try {
    const resolved = new URL(raw, `https://${baseHost}/`);
    return `${resolved.origin}${resolved.pathname}${resolved.search}`;
  } catch {
    return String(raw).trim();
  }
}

export function evaluateEntryResponse(entry, { status, contentType = '', location = null, body = '' }) {
  const mode = entry.mode || 'html-200';
  if (mode === 'canonical-redirect') {
    const expected = normalizeRedirectUrl(entry.expectedLocation, entry.host);
    const actual = normalizeRedirectUrl(location, entry.host);
    const ok = (status === 301 || status === 308) && actual === expected;
    return {
      ok,
      mode,
      expectedLocation: expected,
      location: actual || null,
      title: body.match(/<title>([\s\S]*?)<\/title>/i)?.[1]?.trim() || '',
      reason: ok
        ? `Canonical ${status} redirect -> ${actual}`
        : `Expected 301/308 -> ${expected}, got HTTP ${status}${actual ? ` -> ${actual}` : ''}`,
    };
  }

  const title = body.match(/<title>([\s\S]*?)<\/title>/i)?.[1]?.trim() || '';
  const ok = status === 200 && /text\/html/i.test(contentType) && EXPECTED_TITLE_RE.test(title);
  return {
    ok,
    mode,
    location: location || null,
    title,
    reason: ok
      ? 'HTTP 200 HTML title verified'
      : `Expected HTTP 200 HTML with site title, got HTTP ${status} (${contentType || 'no content-type'})`,
  };
}

export async function checkEdgeEntries(entries = buildDefaultEntries(), fetchImpl = globalThis.fetch, timeoutMs = 20000) {
  const results = await Promise.all(
    entries.map(async (entry) => {
      try {
        const response = await fetchImpl(`https://${entry.host}/`, {
          redirect: 'manual',
          signal: AbortSignal.timeout(timeoutMs),
        });
        const body = await response.text();
        const evaluation = evaluateEntryResponse(entry, {
          status: response.status,
          contentType: response.headers.get('content-type') || '',
          location: response.headers.get('location'),
          body,
        });
        const cfRay = response.headers.get('cf-ray');
        return {
          host: entry.host,
          ...evaluation,
          status: response.status,
          cacheControl: response.headers.get('cache-control'),
          cdnCacheControl: response.headers.get('cdn-cache-control'),
          cfCache: response.headers.get('cf-cache-status') || response.headers.get('x-cache'),
          cfRay,
          cfPop: cfRay && cfRay.includes('-') ? cfRay.split('-').pop() : null,
          edgeMode: response.headers.get('x-sarva-edge-mode'),
          age: response.headers.get('age'),
        };
      } catch (error) {
        return {
          host: entry.host,
          ok: false,
          mode: entry.mode || 'html-200',
          error: error instanceof Error ? error.message : String(error),
        };
      }
    })
  );
  return { observedAt: new Date().toISOString(), results };
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const report = await checkEdgeEntries(buildDefaultEntries(process.env));
  console.log(JSON.stringify(report, null, 2));
  if (report.results.some((result) => !result.ok)) process.exitCode = 1;
}
