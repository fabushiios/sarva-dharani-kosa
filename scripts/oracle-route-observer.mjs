#!/usr/bin/env node
// Bounded, read-only route observations from the Oracle VPS. Never writes DNS.
// Monitors Cloudflare root apex, Cloudflare SaaS fallback origin (for cn.sarvakosa.com),
// Cloudflare Pages origin, live cn.sarvakosa.com (preferred domain), and an optional
// explicit preferred domain candidate (`CF_OBSERVER_PREFERRED_TARGET`).
import https from 'node:https';
import fs from 'node:fs';
import path from 'node:path';
import { performance } from 'node:perf_hooks';

const stateDir =
  process.env.STATE_DIRECTORY ||
  process.env.ROUTE_OBSERVER_STATE ||
  '/var/lib/sarvakosa-route-observer';

const fallbackTarget = (process.env.CF_FALLBACK_TARGET || 'fallback.sarvakosa.com').trim();
const preferredTarget = (process.env.CF_OBSERVER_PREFERRED_TARGET || '').trim();

const targets = [
  { id: 'public-root', connect: 'sarvakosa.com', host: 'sarvakosa.com' },
  { id: 'cf-saas-fallback-cn', connect: fallbackTarget, host: 'cn.sarvakosa.com' },
  { id: 'cloudflare-pages-origin', connect: 'sarva-dharani-kosa.pages.dev', host: 'sarva-dharani-kosa.pages.dev' },
  { id: 'public-cn', connect: 'cn.sarvakosa.com', host: 'cn.sarvakosa.com' },
];

if (preferredTarget) {
  targets.push({ id: 'cf-preferred-cn', connect: preferredTarget, host: 'cn.sarvakosa.com' });
}

function probe(t) {
  return new Promise((resolve) => {
    const start = performance.now();
    let done = false;
    let body = '';
    let timer;
    const finish = (ok, details = {}) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve({ id: t.id, ok, elapsedMs: Math.round(performance.now() - start), ...details });
      req.destroy();
    };
    const req = https.request(
      {
        hostname: t.connect,
        servername: t.host,
        port: 443,
        path: '/',
        method: 'GET',
        rejectUnauthorized: true,
        headers: {
          Host: t.host,
          Accept: 'text/html',
          'User-Agent': 'sarvakosa-route-observer/2.0',
        },
      },
      (res) => {
        const cfRay = res.headers['cf-ray'] || null;
        const headers = {
          status: res.statusCode,
          redirect: res.headers.location || null,
          cache: res.headers['cf-cache-status'] || null,
          cfPop: cfRay && String(cfRay).includes('-') ? String(cfRay).split('-').pop() : null,
          edgeMode: res.headers['x-sarva-edge-mode'] || null,
        };
        if (res.statusCode !== 200) {
          finish(false, headers);
          return;
        }
        if (!String(res.headers['content-type'] || '').includes('text/html')) {
          finish(false, { ...headers, error: 'Expected HTML' });
          return;
        }
        res.setEncoding('utf8');
        res.on('data', (chunk) => {
          body += chunk;
          if (/<title[^>]*>[^<]*(?:梵音宝典|Sarva-Dhāraṇī-Kośa)/i.test(body)) {
            finish(true, headers);
          } else if (body.length > 32768) {
            finish(false, { ...headers, error: 'Site title not found in first 32 KiB' });
          }
        });
        res.on('end', () => finish(false, { ...headers, error: 'Expected site title missing' }));
        res.on('error', (e) => finish(false, { ...headers, error: e.message }));
      }
    );
    req.on('error', (e) => finish(false, { error: e.message }));
    timer = setTimeout(() => finish(false, { error: '10 second deadline exceeded' }), 10000);
    req.end();
  });
}

fs.mkdirSync(stateDir, { recursive: true, mode: 0o700 });
const statePath = path.join(stateDir, 'status.json');
let history = [];
try {
  history = JSON.parse(fs.readFileSync(statePath, 'utf8')).history || [];
} catch {}

async function cycle() {
  const row = { at: new Date().toISOString(), results: await Promise.all(targets.map(probe)) };
  history = [...history.slice(-59), row];
  const state = {
    version: 2,
    mode: 'observations-only',
    strategy: 'cloudflare-saas-preferred-domains',
    source: 'oracle-phoenix-single-vantage',
    dnsWrites: false,
    intervalSeconds: 60,
    history,
  };
  fs.writeFileSync(statePath + '.tmp', JSON.stringify(state, null, 2) + '\n', { mode: 0o600 });
  fs.renameSync(statePath + '.tmp', statePath);
  if (process.argv.includes('--once')) process.stdout.write(JSON.stringify(row, null, 2) + '\n');
}

await cycle();
if (!process.argv.includes('--once')) setInterval(() => cycle().catch(() => {}), 60000);
