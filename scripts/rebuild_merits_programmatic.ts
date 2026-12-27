#!/usr/bin/env npx tsx
/**
 * scripts/rebuild_merits_programmatic.ts
 *
 * Isomorphic Full-Corpus Programmatic Merit Shard Builder powered by the exact same
 * `src/core/merits/programmaticMeritEngine.ts` that runs live at load time in the browser.
 *
 * Supports `--auto-fetch-hf` (multi-origin load-balanced fetch of the ~2,000 non-excluded
 * candidate CBETA `.json.gz` files) and `--if-needed` (idempotent skip if already built).
 */
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import {
  PROGRAMMATIC_MERIT_ENGINE_MODEL,
  extractLiveScriptureMeritProfile,
  isProgrammaticNonMeritGenre,
} from '../src/core/merits/programmaticMeritEngine';
import { isTranslatorBylineHeading } from '../src/core/merits/meritHighlighter';
import {
  MERIT_TARGET_OBJECTS,
  type MeritEvidenceQuote,
  type MeritTargetObject,
  type MeritsIndexPayload,
  type ScriptureMeritProfile,
} from '../src/services/corpus/meritsService';

const REPO_ROOT = process.cwd();

const GOOGLE_AGENT_UA =
  'Mozilla/5.0 (compatible; Google-Agent; +https://developers.google.com/crawling/docs/crawlers-fetchers/google-agent)';

const CANON_MIRROR_BASES = [
  'https://huggingface.co/bhrum108/sarva-dharani-kosa-tts/resolve/main/canon',
  'https://sarvakosa.com/hf-cdn/canon',
  'https://hf-mirror.com/bhrum108/sarva-dharani-kosa-tts/resolve/main/canon',
];

const BENCHMARK_EXTRA_CIDS = new Set([
  'T26n1536',
  'T22n1425',
  'X65n1277',
  'T01n0034',
  'B15n0088',
]);

const PILOT_BENCHMARK_CIDS = [
  'T20n1153', 'T19n0967', 'T20n1060', 'T14n0450', 'T08n0235',
  'T13n0412', 'T09n0262', 'A114n1504', 'T12n0366',
  'T26n1536', 'T22n1425', 'X65n1277',
  'T12n0360', 'T19n0945', 'T08n0251', 'T19n1022A', 'T14n0501',
  'T01n0018', 'T19n0950', 'T19n0951', 'T19n0952', 'T18n0901',
  'T19n1008', 'T20n1070', 'T18n0849', 'T19n0937', 'T19n0944A',
  'T08n0250', 'T20n1108B', 'T15n0642', 'T13n0407', 'N26n0008',
  'N05n0003', 'T10n0299', 'T21n1285', 'T20n1113B', 'T01n0034',
  'T19n0947', 'T19n0975', 'T19n0976', 'T19n0977', 'T13n0397',
];

const PRESERVED_GRETIL_IDS = new Set([
  'canonical-gretil-karandavyuha',
  'canonical-gretil-grahamatrka',
  'canonical-gretil-mahapratisara',
  'canonical-gretil-ekadasamukha',
]);

const NON_BUDDHIST_GRETIL_IDS = new Set([
  'gretil-bhagavadgita',
  'gretil-mahabharata',
  'gretil-ramayana',
  'gretil-rigveda',
  'gretil-upanishad',
  'gretil-purana',
]);

function readGzJson<T>(fp: string): T {
  const raw = fs.readFileSync(fp);
  const buf = raw[0] === 0x1f && raw[1] === 0x8b ? zlib.gunzipSync(raw) : raw;
  return JSON.parse(buf.toString('utf8')) as T;
}

function stripHtmlLines(htmlStr: string): string[] {
  const noScript = htmlStr
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(?:p|div|li|tr|h[1-6])>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"');
  return noScript
    .split(/\r?\n/)
    .map((l) => l.replace(/\s+/g, ' ').trim())
    .filter(Boolean);
}

interface CatalogRow {
  id: string;
  collection?: string;
  title?: string;
  dharani?: number;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function downloadCanonGzFile(
  relPath: string,
  destPath: string,
  shardSeed: number,
  hfToken: string
): Promise<void> {
  if (fs.existsSync(destPath) && fs.statSync(destPath).size > 20) {
    return;
  }
  let lastErr: unknown = null;
  for (let attempt = 0; attempt < 9; attempt++) {
    const base = CANON_MIRROR_BASES[(shardSeed + attempt) % CANON_MIRROR_BASES.length];
    const url = `${base}/${relPath}`;
    const headers: Record<string, string> = { 'User-Agent': GOOGLE_AGENT_UA };
    if (hfToken && base.includes('huggingface.co')) {
      headers.Authorization = `Bearer ${hfToken}`;
    }
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 30_000);
    try {
      const resp = await fetch(url, { headers, signal: ctrl.signal, redirect: 'follow' });
      if (!resp.ok) {
        throw new Error(`HTTP ${resp.status} from ${url}`);
      }
      const buf = Buffer.from(await resp.arrayBuffer());
      if (buf.length < 20 || buf[0] !== 0x1f || buf[1] !== 0x8b) {
        const txt = buf.toString('utf8').trim();
        if (txt.startsWith('{') || txt.startsWith('[')) {
          fs.mkdirSync(path.dirname(destPath), { recursive: true });
          const gz = zlib.gzipSync(buf);
          const tmp = `${destPath}.tmp.${process.pid}.${attempt}`;
          fs.writeFileSync(tmp, gz);
          fs.renameSync(tmp, destPath);
          return;
        }
        throw new Error(`Invalid gzip payload (${buf.length}B) from ${url}`);
      }
      fs.mkdirSync(path.dirname(destPath), { recursive: true });
      const tmp = `${destPath}.tmp.${process.pid}.${attempt}`;
      fs.writeFileSync(tmp, buf);
      fs.renameSync(tmp, destPath);
      return;
    } catch (err) {
      lastErr = err;
      await sleep(Math.min(3500, 250 * Math.pow(1.6, attempt)));
    } finally {
      clearTimeout(timer);
    }
  }
  throw new Error(`Failed to fetch ${relPath} across all mirrors: ${String(lastErr)}`);
}

async function ensureCandidateCanonFiles(
  canonDir: string,
  pilotOnly: boolean,
  concurrency = 24
): Promise<void> {
  const hfToken = (process.env.HF_TOKEN || '').trim();
  fs.mkdirSync(canonDir, { recursive: true });
  const catPath = path.join(canonDir, 'catalog.json.gz');
  if (!fs.existsSync(catPath) || fs.statSync(catPath).size <= 20) {
    console.log(`⬇️ Fetching catalog.json.gz into ${canonDir} ...`);
    await downloadCanonGzFile('catalog.json.gz', catPath, 0, hfToken);
  }

  const catalog = readGzJson<CatalogRow[]>(catPath);
  const pilotSet = new Set(PILOT_BENCHMARK_CIDS);
  const queue: Array<{ rel: string; dest: string; seed: number }> = [];

  for (let i = 0; i < catalog.length; i++) {
    const item = catalog[i];
    const cid = item.id;
    const col = item.collection || (cid.match(/^([A-Z]+)/)?.[1] ?? 'T');
    const title = item.title || '';
    if (pilotOnly) {
      if (!pilotSet.has(cid)) continue;
    } else if (
      isProgrammaticNonMeritGenre({ scriptureId: cid, collection: col, title }) &&
      !BENCHMARK_EXTRA_CIDS.has(cid)
    ) {
      continue;
    }
    const dest = path.join(canonDir, 'cbeta', col, `${cid}.json.gz`);
    if (!fs.existsSync(dest) || fs.statSync(dest).size <= 20) {
      queue.push({ rel: `cbeta/${col}/${cid}.json.gz`, dest, seed: i });
    }
  }

  if (queue.length === 0) return;

  const tDl = Date.now();
  console.log(
    `⬇️ Auto-fetching ${queue.length} candidate CBETA scriptures (${concurrency} concurrent workers across 3 mirrors) ...`
  );
  let cursor = 0;
  let completed = 0;

  const workers = Array.from({ length: Math.min(concurrency, queue.length) }, async () => {
    while (true) {
      const idx = cursor++;
      if (idx >= queue.length) break;
      const task = queue[idx];
      await downloadCanonGzFile(task.rel, task.dest, task.seed, hfToken);
      completed++;
      if (completed % 400 === 0 || completed === queue.length) {
        console.log(
          `   fetched ${completed}/${queue.length} (${((Date.now() - tDl) / 1000).toFixed(1)}s)`
        );
      }
    }
  });
  await Promise.all(workers);
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  let canonDir = '/tmp/sarva-canon/canon';
  let pilotOnly = false;
  let autoFetchHf = false;
  let ifNeeded = false;
  let outIndex = path.join(REPO_ROOT, 'public/corpus/merits-index-v2.json.gz');
  let outPatch = path.join(REPO_ROOT, 'public/corpus/merits-catalog-patch.json.gz');

  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--canon-dir' && args[i + 1]) {
      canonDir = path.resolve(args[++i]);
    } else if (args[i] === '--pilot') {
      pilotOnly = true;
      outIndex = '/tmp/pilot-ts-merits-v5.json.gz';
    } else if (args[i] === '--auto-fetch-hf') {
      autoFetchHf = true;
    } else if (args[i] === '--if-needed') {
      ifNeeded = true;
    } else if (args[i] === '--out-index' && args[i + 1]) {
      outIndex = path.resolve(args[++i]);
    } else if (args[i] === '--out-patch' && args[i + 1]) {
      outPatch = path.resolve(args[++i]);
    }
  }

  if (ifNeeded && !pilotOnly && fs.existsSync(outIndex)) {
    try {
      const cur = readGzJson<MeritsIndexPayload>(outIndex);
      if (
        Array.isArray(cur.models) &&
        cur.models[0] === PROGRAMMATIC_MERIT_ENGINE_MODEL &&
        (cur.stats?.verifiedQuoteCount ?? 0) > 10000
      ) {
        console.log(
          `✅ ${path.basename(outIndex)} already built by ${PROGRAMMATIC_MERIT_ENGINE_MODEL} ` +
            `(texts=${cur.stats?.withMeritsCount}, quotes=${cur.stats?.verifiedQuoteCount}); skipping.`
        );
        return;
      }
    } catch {
      // rebuild if unreadable
    }
  }

  const t0 = Date.now();
  if (autoFetchHf) {
    await ensureCandidateCanonFiles(canonDir, pilotOnly);
  }

  const catalog = readGzJson<CatalogRow[]>(path.join(canonDir, 'catalog.json.gz'));
  const targetCatalog = pilotOnly
    ? catalog.filter((c) => PILOT_BENCHMARK_CIDS.includes(c.id))
    : catalog;

  const cbetaProfiles: Record<string, ScriptureMeritProfile> = Object.create(null);

  for (const item of targetCatalog) {
    const cid = item.id;
    const col = item.collection || (cid.match(/^([A-Z]+)/)?.[1] ?? 'T');
    const title = item.title || '';
    const dharaniCount = Number(item.dharani || 0);

    if (isProgrammaticNonMeritGenre({ scriptureId: cid, collection: col, title })) {
      cbetaProfiles[`canon:${cid}`] = extractLiveScriptureMeritProfile([], {
        sourceId: cid,
        collection: col,
        title,
        dharaniCount,
        sourceLang: 'lzh',
      });
      continue;
    }

    const fp = path.join(canonDir, 'cbeta', col, `${cid}.json.gz`);
    if (!fs.existsSync(fp)) {
      if (autoFetchHf) {
        throw new Error(`Missing required candidate CBETA file after --auto-fetch-hf: ${fp}`);
      }
      cbetaProfiles[`canon:${cid}`] = extractLiveScriptureMeritProfile([], {
        sourceId: cid,
        collection: col,
        title,
        dharaniCount,
        sourceLang: 'lzh',
      });
      continue;
    }

    const doc = readGzJson<{ paragraphs?: Array<[string, string]> }>(fp);
    const paras = doc.paragraphs || [];
    const tSutra = Date.now();
    const prof = extractLiveScriptureMeritProfile(paras, {
      sourceId: cid,
      collection: col,
      title,
      dharaniCount,
      sourceLang: 'lzh',
    });
    cbetaProfiles[`canon:${cid}`] = prof;

    if (pilotOnly) {
      const ms = Date.now() - tSutra;
      const dhCnt = prof.meritsByObject?.DHARANI?.quoteCount ?? 0;
      const dhNames = (prof.meritsByObject?.DHARANI?.targetNamesZh ?? []).slice(0, 3);
      console.log(
        `  ${cid.padEnd(10)} (${String(ms).padStart(3)}ms): has=${String(prof.hasMerits).padEnd(5)} ` +
          `prov=${String(prof.provenance).padEnd(20)} q=${String(prof.evidenceQuotes.length).padStart(3)} ` +
          `dh=${String(dhCnt).padStart(2)} names=${JSON.stringify(dhNames)}`
      );
    }
  }

  if (pilotOnly) {
    const pilotEntries: Record<string, ScriptureMeritProfile> = { ...cbetaProfiles };
    if (pilotEntries['canon:T20n1153']) {
      pilotEntries['mahapratisara-mahavidyarajni-complete'] = {
        ...pilotEntries['canon:T20n1153'],
        provenance: 'curated-llm-refined',
      };
    }
    const payload: MeritsIndexPayload = {
      version: '4.0.0',
      specVersion: '4.0',
      models: [PROGRAMMATIC_MERIT_ENGINE_MODEL],
      generatedAt: new Date().toISOString(),
      stats: {
        totalProcessed: Object.keys(pilotEntries).length,
        withMeritsCount: Object.values(pilotEntries).filter((v) => v.hasMerits).length,
        verifiedQuoteCount: Object.values(pilotEntries).reduce(
          (acc, v) => acc + v.evidenceQuotes.length,
          0
        ),
      },
      entries: pilotEntries,
    };
    fs.writeFileSync(outIndex, zlib.gzipSync(Buffer.from(JSON.stringify(payload), 'utf8')));
    console.log(
      `✅ Pilot extracted ${Object.keys(cbetaProfiles).length} sutras in ${((Date.now() - t0) / 1000).toFixed(2)}s -> ${outIndex}`
    );
    return;
  }

  const baseIndexPath = path.join(REPO_ROOT, 'public/corpus/merits-index-v2.json.gz');
  const baseIndex = readGzJson<MeritsIndexPayload>(baseIndexPath);
  const baseEntries = baseIndex.entries || {};
  const mergedEntries: Record<string, ScriptureMeritProfile> = Object.create(null);

  for (const [k, oldProf] of Object.entries(baseEntries)) {
    if (k.startsWith('canon:')) {
      if (cbetaProfiles[k]) {
        mergedEntries[k] = cbetaProfiles[k];
      } else {
        const bareCid = k.slice('canon:'.length);
        const col = bareCid.match(/^([A-Z]+)/)?.[1] ?? '';
        if (isProgrammaticNonMeritGenre({ scriptureId: bareCid, collection: col })) {
          mergedEntries[k] = extractLiveScriptureMeritProfile([], {
            sourceId: bareCid,
            collection: col,
          });
        } else {
          mergedEntries[k] = {
            ...oldProf,
            hasMerits: false,
            summaryZh: '',
            shortSummaryZh: '',
            tags: [],
            bulletPointsZh: [],
            practiceConditionZh: '',
            meritsByObject: {},
            evidenceQuotes: [],
            provenance: 'none',
            model: PROGRAMMATIC_MERIT_ENGINE_MODEL,
            modelUsed: PROGRAMMATIC_MERIT_ENGINE_MODEL,
            specVersion: '4.0',
          };
        }
      }
    } else {
      mergedEntries[k] = { ...oldProf };
    }
  }

  for (const [k, prof] of Object.entries(cbetaProfiles)) {
    mergedEntries[k] = prof;
  }

  const gretilFiles = new Map<string, string[]>();
  for (const relDir of ['public/data/baseline/gretil', 'data/raw/gretil']) {
    const gdir = path.join(REPO_ROOT, relDir);
    if (!fs.existsSync(gdir)) continue;
    for (const fn of fs.readdirSync(gdir).sort()) {
      if (fn.endsWith('.htm') && !gretilFiles.has(fn)) {
        gretilFiles.set(fn, stripHtmlLines(fs.readFileSync(path.join(gdir, fn), 'utf8')));
      }
    }
  }

  const gretilShardPath = path.join(REPO_ROOT, 'public/corpus/shard-gretil.json.gz');
  const gretilMetaById = new Map<string, any>();
  if (fs.existsSync(gretilShardPath)) {
    const gs = readGzJson<any>(gretilShardPath);
    const arr: any[] = Array.isArray(gs) ? gs : gs.entries || [];
    for (const e of arr) {
      if (e?.id) gretilMetaById.set(e.id, e);
    }
  }

  let gretilUpgraded = 0;
  for (const k of Object.keys(mergedEntries)) {
    if (PRESERVED_GRETIL_IDS.has(k)) {
      const cur = { ...mergedEntries[k], specVersion: '4.0' as const };
      if (cur.hasMerits) {
        if (!Array.isArray(cur.bulletPointsZh) || cur.bulletPointsZh.length === 0) {
          cur.bulletPointsZh = [cur.summaryZh || '梵文原典受持功德利益经句核验。'];
        }
        for (const ov of Object.values(cur.meritsByObject || {})) {
          if (ov && (!ov.summaryZh || ov.summaryZh.startsWith('含 '))) {
            ov.summaryZh = cur.summaryZh || ov.summaryZh;
          }
        }
      }
      mergedEntries[k] = cur;
      continue;
    }
    if (NON_BUDDHIST_GRETIL_IDS.has(k)) {
      mergedEntries[k] = extractLiveScriptureMeritProfile([], {
        sourceId: k,
        sourceLang: 'sa-Latn',
      });
      continue;
    }

    const gmeta = gretilMetaById.get(k);
    let gfile = String(gmeta?.provenance?.gretilFile || '').trim();
    if (!gfile) {
      const firstRef = String(mergedEntries[k]?.evidenceQuotes?.[0]?.sourceRef || '');
      if (firstRef.endsWith('.htm')) gfile = firstRef;
    }
    if (gfile && gretilFiles.has(gfile)) {
      const lines = gretilFiles.get(gfile)!;
      const gParas = lines.map((text) => ({ kind: 't', text }));
      mergedEntries[k] = extractLiveScriptureMeritProfile(gParas, {
        sourceId: gfile,
        title: gmeta?.titleZh || k,
        sourceLang: 'sa-Latn',
      });
      gretilUpgraded++;
    }
  }

  const cbetaRefRe = /^[A-Z]{1,2}\d{2,3}n[0-9]{4}[A-Za-z]?$/;
  let aliasedMirrors = 0;
  let propagatedCurated = 0;

  for (const k of Object.keys(mergedEntries)) {
    if (k.startsWith('canon:') || PRESERVED_GRETIL_IDS.has(k) || NON_BUDDHIST_GRETIL_IDS.has(k)) {
      continue;
    }
    const cur = mergedEntries[k];
    const aliasTarget = typeof cur.quotesAliasOf === 'string' ? cur.quotesAliasOf : '';
    let targetCid = '';
    if (aliasTarget.startsWith('canon:')) {
      targetCid = aliasTarget.slice('canon:'.length);
    } else if (k === 'mahapratisara-mahavidyarajni-complete') {
      targetCid = 'T20n1153';
    } else {
      const refs = new Set<string>();
      for (const q of cur.evidenceQuotes || []) {
        const sr = String(q?.sourceRef || '');
        if (cbetaRefRe.test(sr)) refs.add(sr);
      }
      if (refs.size === 1) {
        targetCid = [...refs][0];
      }
    }

    const parentKey = targetCid ? `canon:${targetCid}` : '';
    if (parentKey && cbetaProfiles[parentKey]) {
      const parentProf = cbetaProfiles[parentKey];
      const isDbMirror = /^(?:db2-|db11-|db13-|db15-|db16-)/.test(k);
      if (!parentProf.hasMerits) {
        mergedEntries[k] = {
          hasMerits: false,
          summaryZh: '',
          shortSummaryZh: '',
          tags: [],
          bulletPointsZh: [],
          practiceConditionZh: '',
          meritsByObject: {},
          evidenceQuotes: [],
          provenance: 'none',
          model: PROGRAMMATIC_MERIT_ENGINE_MODEL,
          modelUsed: PROGRAMMATIC_MERIT_ENGINE_MODEL,
          specVersion: '4.0',
        };
      } else if (isDbMirror) {
        mergedEntries[k] = {
          ...parentProf,
          evidenceQuotes: [],
          quotesAliasOf: parentKey,
        };
        aliasedMirrors++;
      } else {
        mergedEntries[k] = {
          ...parentProf,
          provenance: 'curated-llm-refined',
        };
        propagatedCurated++;
      }
    } else {
      const upd: ScriptureMeritProfile = { ...cur, specVersion: '4.0' };
      if (!upd.hasMerits) {
        upd.evidenceQuotes = [];
        upd.meritsByObject = {};
        delete upd.quotesAliasOf;
        upd.model = PROGRAMMATIC_MERIT_ENGINE_MODEL;
        upd.modelUsed = PROGRAMMATIC_MERIT_ENGINE_MODEL;
      } else {
        const seenQt = new Set<string>();
        const cleanQs: MeritEvidenceQuote[] = [];
        for (const q of upd.evidenceQuotes || []) {
          const qt = String(q?.quote || '').trim();
          if (!qt || seenQt.has(qt)) continue;
          seenQt.add(qt);
          const copyQ: MeritEvidenceQuote = { ...q, quote: qt };
          if (copyQ.sectionHeading && isTranslatorBylineHeading(copyQ.sectionHeading)) {
            delete copyQ.sectionHeading;
          }
          cleanQs.push(copyQ);
        }
        cleanQs.sort((a, b) => (a.paraIndex ?? 0) - (b.paraIndex ?? 0));
        upd.evidenceQuotes = cleanQs;
        if (!Array.isArray(upd.bulletPointsZh) || upd.bulletPointsZh.length === 0) {
          upd.bulletPointsZh = [upd.summaryZh || '原典受持功德利益经句核验。'];
        }
        if ((upd.summaryZh || '').includes('听闻受持此经获无量福德利益')) {
          upd.summaryZh = '受持读诵、供养修学本经咒，成就殊胜福慧资粮与护身法益。';
          upd.shortSummaryZh = upd.summaryZh;
        }
        for (const ov of Object.values(upd.meritsByObject || {})) {
          if (ov && (!ov.summaryZh || ov.summaryZh.startsWith('含 '))) {
            ov.summaryZh = upd.summaryZh || ov.summaryZh;
          }
        }
      }
      mergedEntries[k] = upd;
    }
  }

  let withMeritsCount = 0;
  let verifiedQuoteCount = 0;
  let quotesAliasMirrors = 0;
  const quotesByTargetObject: Partial<Record<MeritTargetObject, number>> = {};
  for (const obj of MERIT_TARGET_OBJECTS) quotesByTargetObject[obj] = 0;

  const serializedEntries: Record<string, any> = Object.create(null);
  const patchEntries: Record<string, { s: string; t: string[]; p: string }> = Object.create(null);

  for (const [k, prof] of Object.entries(mergedEntries)) {
    if (prof.hasMerits) {
      withMeritsCount++;
      const sum = (prof.summaryZh || prof.shortSummaryZh || '').trim();
      if (sum) {
        patchEntries[k] = {
          s: sum,
          t: prof.tags || [],
          p: String(prof.provenance || 'llm-grounded'),
        };
      }
    }
    if (prof.quotesAliasOf) quotesAliasMirrors++;
    for (const q of prof.evidenceQuotes || []) {
      if (q.verified === true) verifiedQuoteCount++;
      if (q.targetObject && quotesByTargetObject[q.targetObject] !== undefined) {
        quotesByTargetObject[q.targetObject] = (quotesByTargetObject[q.targetObject] || 0) + 1;
      }
    }

    const row: Record<string, any> = {
      hasMerits: Boolean(prof.hasMerits),
      summaryZh: prof.summaryZh || prof.shortSummaryZh || '',
      bulletPointsZh: prof.bulletPointsZh || [],
      tags: prof.tags || [],
      practiceConditionZh: prof.practiceConditionZh || '',
      meritsByObject: prof.meritsByObject || {},
      evidenceQuotes: prof.evidenceQuotes || [],
      model: prof.model || PROGRAMMATIC_MERIT_ENGINE_MODEL,
      provenance: prof.provenance || 'none',
      specVersion: '4.0',
    };
    if (prof.quotesAliasOf) {
      row.quotesAliasOf = prof.quotesAliasOf;
    }
    serializedEntries[k] = row;
  }

  const finalIndex = {
    version: '4.0.0',
    specVersion: '4.0',
    models: [PROGRAMMATIC_MERIT_ENGINE_MODEL],
    generatedAt: new Date().toISOString(),
    stats: {
      totalProcessed: Object.keys(serializedEntries).length,
      withMeritsCount,
      verifiedQuoteCount,
      v4UpgradedEntries: Object.keys(serializedEntries).length,
      quotesAliasMirrors,
      quotesByTargetObject,
    },
    entries: serializedEntries,
  };

  const catalogPatch = {
    version: '4.0.0',
    entries: patchEntries,
  };

  const idxGz = zlib.gzipSync(Buffer.from(JSON.stringify(finalIndex), 'utf8'), { level: 9 });
  const patchGz = zlib.gzipSync(Buffer.from(JSON.stringify(catalogPatch), 'utf8'), { level: 9 });
  fs.writeFileSync(outIndex, idxGz);
  fs.writeFileSync(outPatch, patchGz);

  console.log(
    JSON.stringify(
      {
        engine: PROGRAMMATIC_MERIT_ENGINE_MODEL,
        elapsedSec: Number(((Date.now() - t0) / 1000).toFixed(2)),
        totalEntries: Object.keys(serializedEntries).length,
        cbetaPositive: Object.entries(serializedEntries).filter(
          ([k, v]) => k.startsWith('canon:') && v.hasMerits
        ).length,
        cbetaRuleNonMerit: Object.entries(serializedEntries).filter(
          ([k, v]) => k.startsWith('canon:') && v.provenance === 'rule-non-merit-genre'
        ).length,
        gretilUpgraded,
        propagatedCurated,
        quotesAliasMirrors,
        withMeritsCount,
        verifiedQuoteCount,
        quotesByTargetObject,
        indexGzMiB: Number((idxGz.length / (1024 * 1024)).toFixed(2)),
        patchGzKiB: Number((patchGz.length / 1024).toFixed(1)),
      },
      null,
      2
    )
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
