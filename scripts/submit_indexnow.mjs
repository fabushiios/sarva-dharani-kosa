#!/usr/bin/env node
/**
 * scripts/submit_indexnow.mjs
 *
 * Zero-dependency IndexNow URL submission script for https://sarvakosa.com.
 * Reads generated XML sitemaps in `public/sitemap-*.xml` (or explicit `--urls`),
 * validates host/key parity, chunks into <= 10,000-URL batches per IndexNow spec,
 * and posts to `https://api.indexnow.org/indexnow` (Bing / ChatGPT Search, Yandex,
 * Naver, Seznam, Yep).
 *
 * Usage:
 *   node scripts/submit_indexnow.mjs --dry-run
 *   node scripts/submit_indexnow.mjs --limit 200 --dry-run
 *   node scripts/submit_indexnow.mjs --urls https://sarvakosa.com/,https://sarvakosa.com/topic/heart-sutra
 */
import fs from 'node:fs';
import path from 'node:path';

const DEFAULT_HOST = 'sarvakosa.com';
const DEFAULT_KEY = 'a8c4e7f19b2d406581c3a5e9d7f2b406';
const DEFAULT_ENDPOINT = 'https://api.indexnow.org/indexnow';
const MAX_BATCH_SIZE = 10_000;

function parseArgs(argv) {
  const opts = {
    host: DEFAULT_HOST,
    key: DEFAULT_KEY,
    endpoint: DEFAULT_ENDPOINT,
    publicDir: path.resolve(process.cwd(), 'public'),
    dryRun: false,
    limit: 0,
    urls: [],
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--dry-run') {
      opts.dryRun = true;
    } else if (arg === '--host' && argv[i + 1]) {
      opts.host = argv[++i].trim();
    } else if (arg.startsWith('--host=')) {
      opts.host = arg.slice('--host='.length).trim();
    } else if (arg === '--key' && argv[i + 1]) {
      opts.key = argv[++i].trim();
    } else if (arg.startsWith('--key=')) {
      opts.key = arg.slice('--key='.length).trim();
    } else if (arg === '--endpoint' && argv[i + 1]) {
      opts.endpoint = argv[++i].trim();
    } else if (arg.startsWith('--endpoint=')) {
      opts.endpoint = arg.slice('--endpoint='.length).trim();
    } else if (arg === '--public-dir' && argv[i + 1]) {
      opts.publicDir = path.resolve(argv[++i]);
    } else if (arg.startsWith('--public-dir=')) {
      opts.publicDir = path.resolve(arg.slice('--public-dir='.length));
    } else if (arg === '--limit' && argv[i + 1]) {
      opts.limit = Math.max(0, Number.parseInt(argv[++i], 10) || 0);
    } else if (arg.startsWith('--limit=')) {
      opts.limit = Math.max(0, Number.parseInt(arg.slice('--limit='.length), 10) || 0);
    } else if (arg === '--urls' && argv[i + 1]) {
      opts.urls.push(
        ...argv[++i]
          .split(',')
          .map((u) => u.trim())
          .filter(Boolean)
      );
    } else if (arg.startsWith('--urls=')) {
      opts.urls.push(
        ...arg
          .slice('--urls='.length)
          .split(',')
          .map((u) => u.trim())
          .filter(Boolean)
      );
    } else if (arg === '--help' || arg === '-h') {
      console.log(
        'Usage: node scripts/submit_indexnow.mjs [--dry-run] [--host sarvakosa.com] [--key <hex>] [--limit N] [--urls u1,u2]'
      );
      process.exit(0);
    }
  }
  return opts;
}

function unescapeXml(str) {
  return str
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'");
}

function collectSitemapUrls(publicDir, host) {
  if (!fs.existsSync(publicDir)) return [];
  const files = fs
    .readdirSync(publicDir)
    .filter((f) => /^sitemap-[a-z0-9-]+\.xml$/i.test(f))
    .sort();
  if (files.length === 0 && fs.existsSync(path.join(publicDir, 'sitemap.xml'))) {
    files.push('sitemap.xml');
  }

  const seen = new Set();
  const urls = [];
  const locRe = /<loc>([^<]+)<\/loc>/g;

  for (const file of files) {
    const xml = fs.readFileSync(path.join(publicDir, file), 'utf8');
    if (xml.includes('<sitemapindex')) continue;
    let m;
    while ((m = locRe.exec(xml)) !== null) {
      const candidate = unescapeXml(m[1].trim());
      try {
        const parsed = new URL(candidate);
        if (parsed.hostname.toLowerCase() !== host.toLowerCase()) continue;
        if (!seen.has(parsed.href)) {
          seen.add(parsed.href);
          urls.push(parsed.href);
        }
      } catch {
        // skip invalid URL
      }
    }
  }
  return urls;
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const keyFile = path.join(opts.publicDir, `${opts.key}.txt`);
  if (!fs.existsSync(keyFile)) {
    throw new Error(`Missing IndexNow key verification file: ${keyFile}`);
  }
  const keyContent = fs.readFileSync(keyFile, 'utf8').trim();
  if (keyContent !== opts.key) {
    throw new Error(`IndexNow key file mismatch in ${keyFile}: expected ${opts.key}, got ${keyContent}`);
  }

  let urlList =
    opts.urls.length > 0
      ? opts.urls.filter((u) => {
          try {
            return new URL(u).hostname.toLowerCase() === opts.host.toLowerCase();
          } catch {
            return false;
          }
        })
      : collectSitemapUrls(opts.publicDir, opts.host);

  if (opts.limit > 0) {
    urlList = urlList.slice(0, opts.limit);
  }

  if (urlList.length === 0) {
    throw new Error(`No valid URLs found for host ${opts.host}`);
  }

  const keyLocation = `https://${opts.host}/${opts.key}.txt`;
  const batches = [];
  for (let i = 0; i < urlList.length; i += MAX_BATCH_SIZE) {
    batches.push(urlList.slice(i, i + MAX_BATCH_SIZE));
  }

  console.log(
    `[indexnow] host=${opts.host} keyLocation=${keyLocation} totalUrls=${urlList.length} batches=${batches.length} dryRun=${opts.dryRun}`
  );

  for (let b = 0; b < batches.length; b++) {
    const payload = {
      host: opts.host,
      key: opts.key,
      keyLocation,
      urlList: batches[b],
    };
    if (opts.dryRun) {
      console.log(
        `[indexnow][dry-run] batch ${b + 1}/${batches.length}: ${batches[b].length} URLs (sample: ${batches[b].slice(0, 3).join(', ')})`
      );
      continue;
    }

    const resp = await fetch(opts.endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json; charset=utf-8' },
      body: JSON.stringify(payload),
    });
    const bodyText = await resp.text().catch(() => '');
    if (resp.status !== 200 && resp.status !== 202) {
      throw new Error(
        `IndexNow batch ${b + 1}/${batches.length} failed with HTTP ${resp.status}: ${bodyText.slice(0, 200)}`
      );
    }
    console.log(
      `[indexnow] batch ${b + 1}/${batches.length} accepted (HTTP ${resp.status}, ${batches[b].length} URLs)`
    );
  }
}

main().catch((err) => {
  console.error(`[indexnow] ERROR: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
});
