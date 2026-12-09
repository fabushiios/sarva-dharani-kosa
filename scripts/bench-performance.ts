#!/usr/bin/env npx tsx
/**
 * scripts/bench-performance.ts
 *
 * Reproducible end-to-end performance benchmark suite for Sarva-Dhāraṇī-Kośa (梵音宝典).
 * Measures every search, indexing, faceting, wiki-link, merit highlighting, CJK folding,
 * Sanskrit transliteration/prosody/phonetics/alignment, lexicon analysis workload from the
 * Phase 1 baseline audit, plus dist/ bundle & staging upload footprints, and prints a
 * before-vs-after Markdown comparison table.
 *
 * Usage:
 *   npx tsx scripts/bench-performance.ts
 *   npx tsx scripts/bench-performance.ts --json /tmp/perf-report.json
 *   npx tsx scripts/bench-performance.ts --skip-12db
 */
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { performance } from 'node:perf_hooks';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');
const CORPUS_DIR = path.join(REPO_ROOT, 'public', 'corpus');
const DIST_DIR = path.join(REPO_ROOT, 'dist');

interface BenchRow {
  category: string;
  workload: string;
  baselineMs: number | null;
  baselineLabel?: string;
  measuredMs: number;
  opsPerSec: number;
  iters: number;
  notes?: string;
}

interface FootprintRow {
  metric: string;
  baselineMiB: number;
  measuredMiB: number | null;
  notes?: string;
}

function fmtMs(ms: number): string {
  if (!Number.isFinite(ms)) return 'n/a';
  if (ms >= 1000) return `${(ms / 1000).toFixed(2)} s (${ms.toFixed(1)} ms)`;
  if (ms >= 1) return `${ms.toFixed(2)} ms`;
  if (ms >= 0.001) return `${(ms * 1000).toFixed(1)} µs`;
  return `${(ms * 1e6).toFixed(0)} ns`;
}

function fmtSpeedup(baseline: number | null, measured: number): string {
  if (baseline == null || baseline <= 0) return '—';
  if (measured <= 0) return '>100,000×';
  const ratio = baseline / measured;
  if (ratio >= 1000) return `**${Math.round(ratio).toLocaleString('en-US')}×**`;
  if (ratio >= 10) return `**${ratio.toFixed(1)}×**`;
  if (ratio >= 1.05) return `${ratio.toFixed(2)}×`;
  return `${ratio.toFixed(2)}×`;
}

function loadCorpusFile(file: string): { data: any; gzBytes: number; rawBytes: number } {
  const fullPath = path.join(CORPUS_DIR, file);
  const buf = fs.readFileSync(fullPath);
  if (file.endsWith('.gz')) {
    const raw = zlib.gunzipSync(buf);
    return { data: JSON.parse(raw.toString('utf8')), gzBytes: buf.length, rawBytes: raw.length };
  }
  return { data: JSON.parse(buf.toString('utf8')), gzBytes: 0, rawBytes: buf.length };
}

function loadCorpusFilePreferGz(baseFile: string): { data: any; gzBytes: number; rawBytes: number } {
  const gzName = baseFile.endsWith('.gz') ? baseFile : `${baseFile}.gz`;
  if (fs.existsSync(path.join(CORPUS_DIR, gzName))) {
    return loadCorpusFile(gzName);
  }
  return loadCorpusFile(baseFile);
}

function runBench<T>(fn: () => T, iters = 1): { avgMs: number; totalMs: number; opsPerSec: number; res: T } {
  const t0 = performance.now();
  let res!: T;
  for (let i = 0; i < iters; i++) {
    res = fn();
  }
  const totalMs = performance.now() - t0;
  const avgMs = totalMs / iters;
  const opsPerSec = avgMs > 0 ? 1000 / avgMs : Infinity;
  return { avgMs, totalMs, opsPerSec, res };
}

function walkFiles(dir: string): string[] {
  if (!fs.existsSync(dir)) return [];
  const out: string[] = [];
  const stack = [dir];
  while (stack.length > 0) {
    const cur = stack.pop()!;
    for (const ent of fs.readdirSync(cur, { withFileTypes: true })) {
      const full = path.join(cur, ent.name);
      if (ent.isDirectory()) {
        stack.push(full);
      } else if (ent.isFile()) {
        out.push(full);
      }
    }
  }
  return out;
}

function dirBytes(dir: string): { bytes: number; count: number } {
  const files = walkFiles(dir);
  let bytes = 0;
  for (const f of files) {
    bytes += fs.statSync(f).size;
  }
  return { bytes, count: files.length };
}

const RUNTIME_DATA_ALLOWLIST = new Set<string>([
  'data/tier1/db1_fangshan.json',
  'data/tier1/db3_dsbc_gretil.json',
  'data/tier23/db7_cudl_hidas.json',
  'data/tier23/db8_polyglotta.json',
  'data/tier23/db10_all_nibs.json',
  'data/tier23/db11_idp_dunhuang.json',
  'data/tier23/db12_muktabodha_ochs.json',
  'data/tier4/db13_jp_mikkyo_siddham.json',
  'data/tier4/db14_utokyo_skt.json',
  'data/tier4/db15_shingon_visiblemantra.json',
  'data/tier4/db16_sanskrit_tantra_ext.json',
  'data/tier5/cat5_db14_utokyo_ext.json',
  'data/tier5/db18_ngmcp.json',
  'data/tier5/db23_hobogirin.json',
  'data/tier5/db23_sat_zuzo_p1.json',
  'data/tier5/db23_sat_zuzo_p2.json',
  'data/tier5/db23_sat_zuzo_p3.json',
  'data/tier5/db23_sat_zuzo_p4.json',
  'data/tier5/db25_koryo_tripitaka.json',
  'data/tier5/db27_otdo_dunhuang.json',
]);

function isHfSpaceIgnored(relPosix: string, distFilesSet: Set<string>): boolean {
  if (relPosix.startsWith('audio/cache/')) return true;
  if (relPosix.startsWith('data/') && !RUNTIME_DATA_ALLOWLIST.has(relPosix)) return true;
  if (relPosix.startsWith('corpus/') && relPosix.endsWith('.json') && relPosix !== 'corpus/manifest.json') {
    if (
      relPosix.startsWith('corpus/shard-') ||
      relPosix.startsWith('corpus/merits-') ||
      relPosix === 'corpus/search-index-v1.json' ||
      relPosix === 'corpus/sanskrit-lexicon-v1.json' ||
      relPosix === 'corpus/sanskrit-core-lexicon-v1.json' ||
      relPosix === 'corpus/catalog-index-v1.json' ||
      distFilesSet.has(`${relPosix}.gz`)
    ) {
      return true;
    }
  }
  return false;
}

function measureDistFootprint(): {
  available: boolean;
  rows: FootprintRow[];
  initialAssets: Array<{ rel: string; rawKB: number; gzKB: number }>;
  largestDistAssetMiB: number;
  largestDistAssetPath: string;
  largestCfFileMiB: number;
  largestCfFilePath: string;
  totalFiles: number;
} {
  if (!fs.existsSync(DIST_DIR)) {
    return {
      available: false,
      rows: [],
      initialAssets: [],
      largestDistAssetMiB: 0,
      largestDistAssetPath: '',
      largestCfFileMiB: 0,
      largestCfFilePath: '',
      totalFiles: 0,
    };
  }

  const allFiles = walkFiles(DIST_DIR);
  const relSet = new Set(allFiles.map((f) => path.relative(DIST_DIR, f).split(path.sep).join('/')));
  const distTotal = dirBytes(DIST_DIR);
  const assetsTotal = dirBytes(path.join(DIST_DIR, 'assets'));
  const corpusTotal = dirBytes(path.join(DIST_DIR, 'corpus'));
  const dataTotal = dirBytes(path.join(DIST_DIR, 'data'));
  const fontsTotal = dirBytes(path.join(DIST_DIR, 'fonts'));

  let hfUploadBytes = 0;
  let hfUploadFiles = 0;
  let cfUploadBytes = 0;
  let cfUploadFiles = 0;
  let largestAssetBytes = 0;
  let largestAssetPath = '';
  let largestCfBytes = 0;
  let largestCfPath = '';

  for (const full of allFiles) {
    const rel = path.relative(DIST_DIR, full).split(path.sep).join('/');
    const sz = fs.statSync(full).size;

    if (rel.startsWith('assets/') && sz > largestAssetBytes) {
      largestAssetBytes = sz;
      largestAssetPath = rel;
    }

    const ignored = isHfSpaceIgnored(rel, relSet);
    if (!ignored) {
      hfUploadBytes += sz;
      hfUploadFiles++;
    }

    const prunedForCf =
      (rel.startsWith('data/') && !RUNTIME_DATA_ALLOWLIST.has(rel)) ||
      (rel.startsWith('corpus/') &&
        rel.endsWith('.json') &&
        rel !== 'corpus/manifest.json' &&
        relSet.has(`${rel}.gz`));
    if (!prunedForCf) {
      cfUploadBytes += sz;
      cfUploadFiles++;
      if (sz > largestCfBytes) {
        largestCfBytes = sz;
        largestCfPath = rel;
      }
    }
  }

  // Parse dist/index.html for initial boot eager JS + CSS
  const initialAssets: Array<{ rel: string; rawKB: number; gzKB: number }> = [];
  let initialRawBytes = 0;
  let initialGzBytes = 0;
  const indexHtmlPath = path.join(DIST_DIR, 'index.html');
  if (fs.existsSync(indexHtmlPath)) {
    const html = fs.readFileSync(indexHtmlPath, 'utf8');
    const seen = new Set<string>();
    const tagRe = /(?:src|href)=["'](\/assets\/[^"']+\.(?:js|css))["']/g;
    let m: RegExpExecArray | null;
    while ((m = tagRe.exec(html)) !== null) {
      const rel = m[1].replace(/^\/+/, '');
      if (seen.has(rel)) continue;
      seen.add(rel);
      const fp = path.join(DIST_DIR, rel);
      if (fs.existsSync(fp)) {
        const rawBuf = fs.readFileSync(fp);
        const gzBuf = zlib.gzipSync(rawBuf, { level: 9 });
        initialRawBytes += rawBuf.length;
        initialGzBytes += gzBuf.length;
        initialAssets.push({
          rel,
          rawKB: rawBuf.length / 1024,
          gzKB: gzBuf.length / 1024,
        });
      }
    }
  }

  const MiB = 1048576;
  const rows: FootprintRow[] = [
    { metric: 'Total `dist/` on disk', baselineMiB: 302.85, measuredMiB: distTotal.bytes / MiB, notes: `${distTotal.count} files` },
    { metric: '`dist/assets/` (all JS/CSS chunks)', baselineMiB: 65.57, measuredMiB: assetsTotal.bytes / MiB, notes: `${assetsTotal.count} files` },
    { metric: '`dist/data/` (build-only raw JSON)', baselineMiB: 77.81, measuredMiB: dataTotal.bytes / MiB, notes: `${dataTotal.count} files` },
    { metric: '`dist/corpus/`', baselineMiB: 156.77, measuredMiB: corpusTotal.bytes / MiB, notes: `${corpusTotal.count} files` },
    { metric: '`dist/fonts/`', baselineMiB: 2.53, measuredMiB: fontsTotal.bytes / MiB, notes: `${fontsTotal.count} files` },
    { metric: 'Initial boot JS+CSS (raw, from `dist/index.html`)', baselineMiB: 2.84, measuredMiB: initialRawBytes / MiB, notes: `${(initialRawBytes / 1024).toFixed(1)} KB raw` },
    { metric: 'Initial boot JS+CSS (gzip, from `dist/index.html`)', baselineMiB: 0.90, measuredMiB: initialGzBytes / MiB, notes: `${(initialGzBytes / 1024).toFixed(1)} KB gz` },
    { metric: 'HF Static Space effective upload (post `ignore_patterns`)', baselineMiB: 199.0, measuredMiB: hfUploadBytes / MiB, notes: `${hfUploadFiles} files` },
    { metric: 'CF Pages Beta/Prod effective upload (post pruning)', baselineMiB: 199.0, measuredMiB: cfUploadBytes / MiB, notes: `${cfUploadFiles} files (max ${(largestCfBytes / MiB).toFixed(2)} MiB)` },
  ];

  return {
    available: true,
    rows,
    initialAssets,
    largestDistAssetMiB: largestAssetBytes / MiB,
    largestDistAssetPath: largestAssetPath,
    largestCfFileMiB: largestCfBytes / MiB,
    largestCfFilePath: largestCfPath,
    totalFiles: distTotal.count,
  };
}

function printDistReport(footprint: ReturnType<typeof measureDistFootprint>): void {
  console.log('\n## 2. Build Bundle & Staging Upload Footprint (`dist/`)\n');
  if (!footprint.available) {
    console.log('_`dist/` not found — run `npm run build` first to capture bundle & upload metrics._\n');
    return;
  }
  console.log('| Metric | Phase 1 Baseline | Measured | Reduction | Notes |');
  console.log('|---|---:|---:|---:|---|');
  for (const f of footprint.rows) {
    const mStr = f.measuredMiB != null ? `${f.measuredMiB.toFixed(2)} MiB` : 'n/a';
    const ratioStr =
      f.measuredMiB != null && f.measuredMiB > 0
        ? `${(f.baselineMiB / f.measuredMiB).toFixed(1)}×`
        : f.measuredMiB === 0
        ? '**∞ (100% removed)**'
        : '—';
    console.log(`| ${f.metric} | ${f.baselineMiB.toFixed(2)} MiB | ${mStr} | ${ratioStr} | ${f.notes ?? ''} |`);
  }
  console.log(
    `\n- **Largest \`dist/assets/\` file**: \`${footprint.largestDistAssetPath}\` (${footprint.largestDistAssetMiB.toFixed(2)} MiB — CF 24 MiB limit ${footprint.largestDistAssetMiB <= 24 ? 'PASS' : 'FAIL'})`
  );
  console.log(
    `- **Largest CF upload file**: \`${footprint.largestCfFilePath}\` (${footprint.largestCfFileMiB.toFixed(2)} MiB — CF 24 MiB limit ${footprint.largestCfFileMiB <= 24 ? 'PASS' : 'FAIL'})`
  );
  if (footprint.initialAssets.length > 0) {
    console.log('- **Initial Boot Assets (`dist/index.html`)**:');
    for (const a of footprint.initialAssets) {
      console.log(`  - \`${a.rel}\`: ${a.rawKB.toFixed(1)} KB raw / ${a.gzKB.toFixed(1)} KB gz`);
    }
  }
}

function buildIastSampleOfLength(pool: string[], targetLen: number, saltIdx: number): string {
  const parts: string[] = [];
  let len = 0;
  let idx = saltIdx % pool.length;
  while (len < targetLen + 32) {
    const v = pool[idx % pool.length];
    parts.push(v);
    len += v.length + 3;
    idx++;
  }
  const joined = parts.join(' | ');
  if (joined.length <= targetLen) return joined;
  // Cut cleanly near targetLen without splitting combining marks
  let cut = targetLen;
  while (cut > 0 && /[\u0300-\u036f]/.test(joined[cut])) cut--;
  return joined.slice(0, cut);
}

async function main() {
  const args = process.argv.slice(2);
  let jsonOutPath: string | null = null;
  let skip12db = false;
  let distOnly = false;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--json' && args[i + 1]) {
      jsonOutPath = args[++i];
    } else if (args[i] === '--skip-12db') {
      skip12db = true;
    } else if (args[i] === '--dist-only') {
      distOnly = true;
    }
  }

  if (distOnly) {
    const footprint = measureDistFootprint();
    printDistReport(footprint);
    if (jsonOutPath) {
      fs.writeFileSync(jsonOutPath, JSON.stringify({ generatedAt: new Date().toISOString(), footprint }, null, 2), 'utf8');
      console.log(`\nWrote JSON report to ${jsonOutPath}`);
    }
    return;
  }

  const rows: BenchRow[] = [];
  const record = (
    category: string,
    workload: string,
    baselineMs: number | null,
    measuredMs: number,
    iters: number,
    notes?: string,
    baselineLabel?: string
  ) => {
    const opsPerSec = measuredMs > 0 ? 1000 / measuredMs : Infinity;
    rows.push({ category, workload, baselineMs, baselineLabel, measuredMs, opsPerSec, iters, notes });
  };

  // 0. Measure cjkFold module init FIRST before any transitive imports
  const tCjk0 = performance.now();
  const cjkFold = await import(pathToFileURL(path.join(REPO_ROOT, 'src/core/search/cjkFold.ts')).href);
  const cjkFoldInitMs = performance.now() - tCjk0;
  record('CJK Folding', '`cjkFold` module init (cold import)', 106.17, cjkFoldInitMs, 1, 'boot import cost');

  // 1. Load live corpus shards
  const tLoad0 = performance.now();
  const manifest = loadCorpusFile('manifest.json').data;
  const allEntries: any[] = [];
  const iastPool: string[] = [];
  let totalRawShardBytes = 0;
  let totalVerses = 0;

  for (const s of manifest.entryShards) {
    const loaded = loadCorpusFilePreferGz(s.file);
    totalRawShardBytes += loaded.rawBytes;
    for (const e of loaded.data) {
      allEntries.push(e);
      const verses = e.verses || [];
      totalVerses += verses.length;
      for (const v of verses) {
        if (typeof v.iast === 'string' && v.iast.length >= 60 && v.iast.length <= 450 && iastPool.length < 400) {
          iastPool.push(v.iast);
        }
      }
    }
  }
  const taishoLoaded = loadCorpusFilePreferGz('shard-taisho-index.json');
  const spec12Loaded = loadCorpusFile('search-12db-records-v1.json.gz');
  const meritsLoaded = loadCorpusFile('merits-index-v2.json.gz');
  const meritsKeys = Object.keys(meritsLoaded.data.entries || {});

  // Build deterministic 5,017-item CBETA CanonCatalogItem[] matching Phase 1 baseline fixture
  const taishoById = new Map<string, any>(taishoLoaded.data.map((t: any) => [t.id, t]));
  const canonCatalog: any[] = [];
  for (const k of meritsKeys) {
    if (!k.startsWith('canon:')) continue;
    const cid = k.slice(6);
    const colMatch = cid.match(/^([A-Z]{1,2})(\d{2,3})n/);
    const col = colMatch ? colMatch[1] : 'T';
    const vol = colMatch ? `${colMatch[1]}${colMatch[2]}` : 'T01';
    const ts = taishoById.get(cid);
    const prof = meritsLoaded.data.entries[k];
    canonCatalog.push({
      id: cid,
      collection: col,
      vol,
      title: ts?.titleTrad || ts?.titleZh || prof?.summaryZh?.slice(0, 16) || `大藏經經典 ${cid}`,
      byline: ts?.translator || '唐 三藏法師譯',
      chars: 12000,
      dharani: ts ? (ts.dharaniCount || 2) : (col === 'F' ? 1 : 0),
    });
  }
  while (canonCatalog.length < 5017) {
    const idx = canonCatalog.length + 1;
    canonCatalog.push({
      id: `X${String((idx % 88) + 1).padStart(2, '0')}n${String(idx).padStart(4, '0')}`,
      collection: 'X',
      vol: `X${String((idx % 88) + 1).padStart(2, '0')}`,
      title: `卍續藏經疏鈔第${idx}部`,
      byline: '宋 沙門撰',
      chars: 8500,
      dharani: 0,
    });
  }
  if (canonCatalog.length > 5017) canonCatalog.length = 5017;
  const corpusLoadMs = performance.now() - tLoad0;

  // Dynamic imports of all core modules
  const mod = (rel: string) => import(pathToFileURL(path.join(REPO_ROOT, rel)).href);
  const searchMod = await mod('src/core/search/searchEngine.ts');
  const transMod = await mod('src/core/sanskrit/transliterator.ts');
  const coreTransMod = await mod('src/core/transliterator.ts');
  const prosodyMod = await mod('src/core/sanskrit/prosody.ts');
  const phonMod = await mod('src/core/sanskrit/phoneticMapper.ts');
  const lexMod = await mod('src/core/sanskrit/sanskritLexicon.ts');
  const facetMod = await mod('src/core/catalog/smartDirectoryFacets.ts');
  const mantraLinkMod = await mod('src/core/links/mantraWikiLinkEngine.ts');
  const meritLinkMod = await mod('src/core/links/meritWikiLinkEngine.ts');
  const meritHiMod = await mod('src/core/merits/meritHighlighter.ts');
  const canonLibMod = await mod('src/services/canon/canonLibraryService.ts');
  const alignMod = await mod('src/core/sanskrit/translitPlaybackAlign.ts');

  searchMod.hydrateTaishoSearchIndex(taishoLoaded.data);
  searchMod.hydrateCloudSearchIndex(spec12Loaded.data);
  searchMod.hydrateCanonCatalogForSearch(canonCatalog);

  // 2. CJK Folding & Normalization
  const sampleZh960 =
    '大佛頂如來密因修證了義諸菩薩萬行首楞嚴經觀世音菩薩廣大圓滿無礙大悲心陀羅尼經南無喝囉怛那哆囉夜耶南無阿唎耶婆盧羯帝爍鉢囉耶菩提薩埵婆耶摩訶薩埵婆耶摩訶迦盧尼迦耶'.repeat(
      12
    );
  {
    const r1 = runBench(() => cjkFold.foldCjkVariant(sampleZh960), 1000);
    record('CJK Folding', `\`foldCjkVariant\` (${sampleZh960.length}c)`, 0.1757, r1.avgMs, 1000);

    const r2 = runBench(() => cjkFold.foldCjkPhonetic(sampleZh960), 1000);
    record('CJK Folding', `\`foldCjkPhonetic\` (${sampleZh960.length}c)`, null, r2.avgMs, 1000);

    const r3 = runBench(() => {
      let s = '';
      for (let i = 0; i < 1000; i++) s += searchMod.normalizeLiteralSearchText(sampleZh960[i % sampleZh960.length]);
      return s;
    }, 20);
    record('CJK Folding', '`normalizeLiteralSearchText` (1-char ×1000)', 3.51, r3.avgMs, 20);
  }

  // 3. Search Engine (Cold, Uncached Warm, and Cached Warm)
  {
    const heapPre = process.memoryUsage().heapUsed;
    const coldLit = runBench(() => searchMod.searchAllByDatabase(allEntries, canonCatalog, '大白伞盖', 250), 1);
    const heapDeltaMB = (process.memoryUsage().heapUsed - heapPre) / 1048576;
    record(
      'Search Engine',
      'COLD literal index `searchAllByDatabase("大白伞盖")`',
      7191.5,
      coldLit.avgMs,
      1,
      `hits=${coldLit.res.totalCount}, heap=${heapDeltaMB >= 0 ? '+' : ''}${heapDeltaMB.toFixed(1)} MB`
    );

    const heapPrePhon = process.memoryUsage().heapUsed;
    const coldMiss = runBench(() => searchMod.searchAllByDatabase(allEntries, canonCatalog, 'xyznotfound99', 250), 1);
    const phonDeltaMB = (process.memoryUsage().heapUsed - heapPrePhon) / 1048576;
    record(
      'Search Engine',
      'COLD ASCII miss `searchAllByDatabase("xyznotfound99")`',
      3700.3,
      coldMiss.avgMs,
      1,
      `hits=${coldMiss.res.totalCount}, heap=${phonDeltaMB >= 0 ? '+' : ''}${phonDeltaMB.toFixed(1)} MB`
    );

    const warmSpecs: Array<{ label: string; query: string; baselineMs: number; baselineLabel?: string }> = [
      { label: '1-char `"大"`', query: '大', baselineMs: 1008.9 },
      { label: 'CJK miss `"不存在咒语测试"`', query: '不存在咒语测试', baselineMs: 378.83 },
      { label: 'IAST multi `"om mani padme hum"`', query: 'om mani padme hum', baselineMs: 258.48 },
      { label: 'Devanāgarī `"ॐ मणि पद्मे हूँ"`', query: 'ॐ मणि पद्मे हूँ', baselineMs: 147.5, baselineLabel: '132.9–162.1 ms' },
      { label: 'Siddhaṃ `"𑖌𑖽 𑖦𑖜𑖰 𑖢𑖟𑖿𑖦𑖸 𑖮𑖳𑖽"`', query: '𑖌𑖽 𑖦𑖜𑖰 𑖢𑖟𑖿𑖦𑖸 𑖮𑖳𑖽', baselineMs: 147.5, baselineLabel: '132.9–162.1 ms' },
      { label: 'Suffix relax `"深沙大将咒"`', query: '深沙大将咒', baselineMs: 147.5, baselineLabel: '132.9–162.1 ms' },
      { label: 'Phonetic paste `"南无喝啰怛那哆啰夜耶"`', query: '南无喝啰怛那哆啰夜耶', baselineMs: 147.5, baselineLabel: '132.9–162.1 ms' },
      { label: 'Cluster `"楞严咒"`', query: '楞严咒', baselineMs: 87.0, baselineLabel: '61.8–112.3 ms' },
      { label: 'IAST `"sitatapatra"`', query: 'sitatapatra', baselineMs: 87.0, baselineLabel: '61.8–112.3 ms' },
    ];

    for (const spec of warmSpecs) {
      const firstCall = runBench(() => searchMod.searchAllByDatabase(allEntries, canonCatalog, spec.query, 250), 1);
      record(
        'Search (Uncached)',
        `Warm uncached ${spec.label}`,
        spec.baselineMs,
        firstCall.avgMs,
        1,
        `hits=${firstCall.res.totalCount}, mode=${firstCall.res.mode}`,
        spec.baselineLabel
      );

      const repeatIters = firstCall.avgMs > 20 ? 5 : 50;
      const repeatCall = runBench(() => searchMod.searchAllByDatabase(allEntries, canonCatalog, spec.query, 250), repeatIters);
      record(
        'Search (Repeat)',
        `Warm repeat ${spec.label}`,
        spec.baselineMs,
        repeatCall.avgMs,
        repeatIters,
        `hits=${repeatCall.res.totalCount}`,
        spec.baselineLabel
      );
    }

    // Live-typing suggestions (uncached + repeat)
    const sugSpecs = [
      { label: '`"大"`', q: '大', limit: 8 },
      { label: '`"大悲"`', q: '大悲', limit: 8 },
      { label: '`"大悲咒"`', q: '大悲咒', limit: 8 },
      { label: '`"sitatapatra"`', q: 'sitatapatra', limit: 24 },
      { label: '`"xyznotfound99"`', q: 'xyznotfound99', limit: 24 },
    ];
    for (const s of sugSpecs) {
      const rFirst = runBench(
        () => searchMod.getSearchSuggestions(allEntries, s.q, s.limit, 'all', { preferDharaniDatabase: true }),
        1
      );
      record(
        'Live Suggestions',
        `\`getSearchSuggestions(${s.label})\` [1st]`,
        127.0,
        rFirst.avgMs,
        1,
        `count=${rFirst.res.length}`,
        '90.0–164.0 ms'
      );
      const rRep = runBench(
        () => searchMod.getSearchSuggestions(allEntries, s.q, s.limit, 'all', { preferDharaniDatabase: true }),
        20
      );
      record(
        'Live Suggestions',
        `\`getSearchSuggestions(${s.label})\` [repeat]`,
        127.0,
        rRep.avgMs,
        20,
        `count=${rRep.res.length}`,
        '90.0–164.0 ms'
      );
    }

    const rFilt = runBench(
      () =>
        searchMod.filterDharanis(allEntries, {
          query: '大悲咒',
          categoryId: 'all',
          onlyBookmarked: false,
          bookmarkedIds: new Set(),
          sourceFilter: 'all',
        }),
      5
    );
    record('Directory Filter', '`filterDharanis("大悲咒")`', 81.83, rFilt.avgMs, 5, `matched=${rFilt.res.length}`);

    const rDir = runBench(() => searchMod.filterEntriesInDatabaseDirectory(allEntries, 'vajra'), 5);
    record('Directory Filter', '`filterEntriesInDatabaseDirectory("vajra")`', 40.85, rDir.avgMs, 5, `matched=${rDir.res.length}`);

    const rCatCold = runBench(() => canonLibMod.filterCatalog(canonCatalog, '大悲咒'), 1);
    record('Canon Catalog', '`filterCatalog(5,017, "大悲咒")` [cold]', 226.8, rCatCold.avgMs, 1, `matched=${rCatCold.res.length}`);

    const rCatWarm = runBench(() => canonLibMod.filterCatalog(canonCatalog, '大悲咒'), 20);
    record('Canon Catalog', '`filterCatalog(5,017, "大悲咒")` [warm]', 7.27, rCatWarm.avgMs, 20, `matched=${rCatWarm.res.length}`);

    const rCatMiss = runBench(() => canonLibMod.filterCatalog(canonCatalog, '不存在经'), 20);
    record('Canon Catalog', '`filterCatalog(5,017, "不存在经")` [warm miss]', 14.99, rCatMiss.avgMs, 20, `matched=${rCatMiss.res.length}`);
  }

  // 4. 12-DB Unified Search Engine
  if (!skip12db) {
    try {
      const legacySearch = await mod('src/core/searchEngine.ts');
      const db12Specs: Array<[string, number]> = [
        ['观世音', 1000.4],
        ['svaha', 827.8],
        ['sitatapatra', 620.8],
        ['xyznotfound99', 357.5],
      ];
      for (const [q, base] of db12Specs) {
        const rFirst = runBench(() => legacySearch.searchAllDatabases(q), 1);
        record('12-DB Search', `\`searchAllDatabases("${q}")\` [1st]`, base, rFirst.avgMs, 1, `hits=${rFirst.res.length}`);
        const repIters = rFirst.avgMs > 50 ? 3 : 25;
        const rRep = runBench(() => legacySearch.searchAllDatabases(q), repIters);
        record('12-DB Search', `\`searchAllDatabases("${q}")\` [repeat]`, base, rRep.avgMs, repIters, `hits=${rRep.res.length}`);
      }
    } catch (err: any) {
      console.warn(`[WARN] Skipping src/core/searchEngine.ts benchmark: ${err?.message || err}`);
    }
  }

  // 5. Smart Directory Facets (14,522 entries + 5,017 canon)
  {
    const rCold = runBench(() => facetMod.buildDirectorySmartFacets({ entries: allEntries, activeDatabaseId: 'all' }), 1);
    record('Smart Facets', '`buildDirectorySmartFacets(14,522)` [cold]', 4853.5, rCold.avgMs, 1);

    const rWarm = runBench(() => facetMod.buildDirectorySmartFacets({ entries: allEntries, activeDatabaseId: 'all' }), 20);
    record('Smart Facets', '`buildDirectorySmartFacets(14,522)` [warm]', 87.27, rWarm.avgMs, 20);

    const rCanCold = runBench(() => facetMod.buildCanonCatalogSmartFacets(canonCatalog), 1);
    record('Smart Facets', '`buildCanonCatalogSmartFacets(5,017)` [cold]', 325.5, rCanCold.avgMs, 1);

    const rCanWarm = runBench(() => facetMod.buildCanonCatalogSmartFacets(canonCatalog), 20);
    record('Smart Facets', '`buildCanonCatalogSmartFacets(5,017)` [warm]', 68.07, rCanWarm.avgMs, 20);
  }

  // 6. Wiki-Links & Merit Highlighter
  {
    const sampleParaZh =
      '南無薩怛他蘇伽多耶阿囉訶帝三藐三菩陀寫薩怛他佛陀俱胝瑟尼釤南無薩婆勃陀勃地薩跢鞞弊';
    const rLinkCold = runBench(
      () => mantraLinkMod.findSanskritLinksForParagraph({ paragraphText: sampleParaZh, allEntries }),
      1
    );
    record('Wiki-Links', '`findSanskritLinksForParagraph` [cold 4-gram idx]', 478.27, rLinkCold.avgMs, 1, `links=${rLinkCold.res.length}`);

    const rLinkWarm = runBench(
      () => mantraLinkMod.findSanskritLinksForParagraph({ paragraphText: sampleParaZh, allEntries }),
      50
    );
    record('Wiki-Links', '`findSanskritLinksForParagraph` [warm]', 0.0841, rLinkWarm.avgMs, 50, `links=${rLinkWarm.res.length}`);

    // Zero-hit worst-case entry (forces full scan in baseline)
    const zeroBacklinkEntry = {
      id: 'bench-zero-backlink-skt-99999',
      databaseId: 'db3_dsbc_gretil',
      titleZh: '无反向引用孤本陀罗尼基准条目',
      titleSanskrit: 'Anupalabdha-Bench-Dhāraṇī',
      categoryId: 'misc',
      verses: [{ iast: 'oṃ anupalabdha bench dhāraṇī svāhā' }],
    };
    const rBackCold = runBench(
      () => mantraLinkMod.findBacklinksForSanskritEntry(zeroBacklinkEntry as any, allEntries, canonCatalog, 6),
      1
    );
    record('Wiki-Links', '`findBacklinksForSanskritEntry` (0-hit worst) [1st]', 639.47, rBackCold.avgMs, 1, `hits=${rBackCold.res.length}`);

    const rBackWarm = runBench(
      () => mantraLinkMod.findBacklinksForSanskritEntry(zeroBacklinkEntry as any, allEntries, canonCatalog, 6),
      20
    );
    record('Wiki-Links', '`findBacklinksForSanskritEntry` (0-hit worst) [warm]', 639.47, rBackWarm.avgMs, 20, `hits=${rBackWarm.res.length}`);

    const meritsPayload = meritsLoaded.data;
    const nonMeritEntry = allEntries.find((e) => e.id.startsWith('db1-fangshan-')) || allEntries[100];
    const rMeritCold = runBench(
      () =>
        meritLinkMod.findMeritWikiLinksForEntry({
          entry: nonMeritEntry,
          meritIndex: meritsPayload,
          canonCatalog,
          allEntries,
        }),
      1
    );
    record('Wiki-Links', '`findMeritWikiLinksForEntry` [cold]', 142.84, rMeritCold.avgMs, 1, `links=${rMeritCold.res.length}`);

    const rMeritWarm = runBench(
      () =>
        meritLinkMod.findMeritWikiLinksForEntry({
          entry: nonMeritEntry,
          meritIndex: meritsPayload,
          canonCatalog,
          allEntries,
        }),
      50
    );
    record('Wiki-Links', '`findMeritWikiLinksForEntry` [warm]', 3.74, rMeritWarm.avgMs, 50, `links=${rMeritWarm.res.length}`);

    // Merit Highlighter fixture (matching #10: 56 quotes, 455 paras)
    let richProfile: any = null;
    for (const [, p] of Object.entries(meritsPayload.entries) as any[]) {
      if (
        p?.hasMerits &&
        Array.isArray(p.evidenceQuotes) &&
        p.evidenceQuotes.filter((q: any) => q.verified && typeof q.paraIndex === 'number').length >= 6
      ) {
        richProfile = p;
        break;
      }
    }
    if (richProfile) {
      const quotes = richProfile.evidenceQuotes.filter((q: any) => q.verified && typeof q.paraIndex === 'number');
      const maxPIdx = Math.max(...quotes.map((q: any) => q.paraIndex), 20) + 10;
      const filler =
        '爾時世尊告阿難言：若有善男子善女人，受持讀誦此陀羅尼，書寫佩帶，一切罪障悉皆消滅，諸佛菩薩常所護念，無量功德不可思議。'.repeat(
          6
        );
      const fakeParas = Array.from({ length: maxPIdx + 1 }, (_, i) => ({
        kind: 't',
        text: `${filler}（第${i}段）`,
      }));
      quotes.forEach((q: any, idx: number) => {
        const targetIdx = idx % 2 === 0 ? q.paraIndex : Math.min(maxPIdx, q.paraIndex + 3);
        fakeParas[targetIdx].text = filler.slice(0, 120) + q.quote + filler.slice(120, 360);
      });
      const rHi = runBench(() => meritHiMod.findMeritMatchesInParagraphs(fakeParas, richProfile), 10);
      record(
        'Merit Highlighter',
        `\`findMeritMatchesInParagraphs\` (${quotes.length}q, ${fakeParas.length}p)`,
        391.57,
        rHi.avgMs,
        10
      );
    }
  }

  // 7. Sanskrit Transliteration, Prosody, Phonetics & Alignment
  {
    const medIast =
      'namo ratnatrayāya | nama āryāvalokiteśvarāya bodhisattvāya mahāsattvāya mahākāruṇikāya | tadyathā oṃ avaloka lokātikrānta ehy ehi mahābodhisattva sarva-duḥkha-praśamana svāhā ||'; // 177 chars
    const fallbackPool = iastPool.length >= 20 ? iastPool : [medIast];
    const medPool = Array.from({ length: 40 }, (_, i) => buildIastSampleOfLength(fallbackPool, 177, i * 3));
    const midPool = Array.from({ length: 20 }, (_, i) => buildIastSampleOfLength(fallbackPool, 549, i * 7 + 5));
    const longPool = Array.from({ length: 10 }, (_, i) => buildIastSampleOfLength(fallbackPool, 4320, i * 11 + 2));

    const benchUncachedAndCached = (
      fnName: string,
      fn: (s: string) => any,
      pool: string[],
      lenLabel: string,
      baselineMs: number
    ) => {
      // Uncached: each iteration gets a distinct authentic Sanskrit sample
      let idx = 0;
      const rUnc = runBench(() => fn(pool[idx++ % pool.length]), pool.length);
      record('Transliteration (Uncached)', `\`${fnName}\` (${lenLabel})`, baselineMs, rUnc.avgMs, pool.length);

      // Warm/cached: repeated call on exact same sample
      fn(pool[0]);
      const rWarm = runBench(() => fn(pool[0]), 500);
      record('Transliteration (Cached)', `\`${fnName}\` (${lenLabel})`, baselineMs, rWarm.avgMs, 500);
    };

    benchUncachedAndCached('iastToDevanagari', transMod.iastToDevanagari, medPool, '177c', 0.2877);
    benchUncachedAndCached('iastToDevanagari', transMod.iastToDevanagari, midPool, '549c', 2.76);
    benchUncachedAndCached('iastToDevanagari', transMod.iastToDevanagari, longPool, '4,320c', 82.52);

    benchUncachedAndCached('iastToSiddham', transMod.iastToSiddham, medPool, '177c', 0.278);
    benchUncachedAndCached('iastToSiddham', transMod.iastToSiddham, midPool, '549c', 3.32);
    benchUncachedAndCached('iastToSiddham', transMod.iastToSiddham, longPool, '4,320c', 26.1);

    benchUncachedAndCached('iastToIpa', transMod.iastToIpa, medPool, '177c', 0.258);
    benchUncachedAndCached('iastToIpa', transMod.iastToIpa, midPool, '549c', 3.82);
    benchUncachedAndCached('iastToIpa', transMod.iastToIpa, longPool, '4,320c', 51.7);

    // Prosody & Chinese Phonetics (uncached + cached)
    {
      let i1 = 0;
      const rP177 = runBench(() => prosodyMod.analyzeSanskritProsody(medPool[i1++ % medPool.length]), 20);
      record('Prosody & Phonetics', '`analyzeSanskritProsody` (177c) [uncached]', 3.62, rP177.avgMs, 20);
      const rP177w = runBench(() => prosodyMod.analyzeSanskritProsody(medPool[0]), 200);
      record('Prosody & Phonetics', '`analyzeSanskritProsody` (177c) [warm]', 3.62, rP177w.avgMs, 200);

      let i2 = 0;
      const rP549 = runBench(() => prosodyMod.analyzeSanskritProsody(midPool[i2++ % midPool.length]), 10);
      record('Prosody & Phonetics', '`analyzeSanskritProsody` (549c) [uncached]', 7.48, rP549.avgMs, 10);

      let i3 = 0;
      const rPh177 = runBench(() => phonMod.generateVerseChinesePhonetics(medPool[i3++ % medPool.length], true), 20);
      record('Prosody & Phonetics', '`generateVerseChinesePhonetics` (177c) [uncached]', 3.89, rPh177.avgMs, 20);
      const rPh177w = runBench(() => phonMod.generateVerseChinesePhonetics(medPool[0], true), 200);
      record('Prosody & Phonetics', '`generateVerseChinesePhonetics` (177c) [warm]', 3.89, rPh177w.avgMs, 200);

      let i4 = 0;
      const rPh549 = runBench(() => phonMod.generateVerseChinesePhonetics(midPool[i4++ % midPool.length], true), 10);
      record('Prosody & Phonetics', '`generateVerseChinesePhonetics` (549c) [uncached]', 9.89, rPh549.avgMs, 10);

      const rGloss = runBench(() => phonMod.buildWordGlossesFromIast(medIast), 50);
      record('Prosody & Phonetics', '`buildWordGlossesFromIast` (177c)', 4.86, rGloss.avgMs, 50);
    }

    // EWTS & Alignment
    const ewtsSample =
      'oM ba dz+ra sat+wa sa ma ya ma nu pA la ya / ba dz+ra sat+wa twe no pa ti Sh+Tha / d+ri Dho me b+ha wa / su to Sh+yo me b+ha wa / su po Sh+yo me b+ha wa / a nu rak+to me b+ha wa / sar+ba sid+d+hi m+me pra ya ts+tsha /';
    const rEwts = runBench(() => coreTransMod.ewtsToIast(ewtsSample), 500);
    record('Transliteration (Uncached)', `\`ewtsToIast\` (${ewtsSample.length}c)`, 0.1954, rEwts.avgMs, 500);

    const alignSyls = prosodyMod.analyzeSanskritProsody(longPool[0].slice(0, 1200));
    const longClassicalZh =
      '南無薩怛他蘇伽多耶阿囉訶帝三藐三菩陀寫薩怛他佛陀俱胝瑟尼釤南無薩婆勃陀勃地薩跢鞞弊（二合）'.repeat(6);
    const rAlign = runBench(() => alignMod.alignClassicalTranslitToSyllables(longClassicalZh, alignSyls), 20);
    record(
      'Prosody & Phonetics',
      `\`alignClassicalTranslit\` (${longClassicalZh.length}c → ${alignSyls.length} syls)`,
      6.26,
      rAlign.avgMs,
      20
    );

    // 8. Sanskrit Lexicon
    const directWords = ['buddha', 'dharma', 'saṃgha', 'vajra', 'padma', 'svāhā', 'tathāgata', 'bodhisattva', 'prajñā', 'karuṇā'];
    const inflectedWords = ['buddhāya', 'dharmāya', 'saṃghāya', 'bhagavate', 'tathāgatānām', 'bodhisattvebhyaḥ', 'avalokiteśvarāya', 'sarvasattvānām', 'mahākāruṇikāya', 'apratihate'];
    const compoundWords = [
      'sarvatathāgatoṣṇīṣasitātapatrāparājitā',
      'mahāpratyaṅgirāvidyārājñī',
      'sarvaduṣṭapraduṣṭānām',
      'sarvagrahotsādanī',
      'vajravidāraṇanāmadhāraṇī',
      'cintāmaṇicakravartin',
      'aparimitāyurjñānasuviniścitatejorāja',
      'samantabhadramahābodhisattvāya',
      'sarvapāpaviśodhanī',
      'mahāmaṇivipulavimānasupratiṣṭhita',
    ];
    const missWords = ['khakhakhāhi', 'cilicilihulu', 'ṭuruṭuru', 'jhalaṃjhalaṃ', 'huluḥhuluphaṭ', 'kilikilivajra', 'sarasarasirisiri', 'curucurumuru', 'bhrūṃbhrūṃtrūṃ', 'kaṭakaṭamaṭamaṭa'];

    // Use uppercase variants to ensure cold cache entries (matching #10 fixture)
    const rLexComp = runBench(() => {
      for (const w of compoundWords) lexMod.analyzeSanskritWord(w.toUpperCase());
    }, 1);
    record('Sanskrit Lexicon', '`analyzeSanskritWord` COLD (10 Samāsa compounds)', 33.32, rLexComp.avgMs, 1);

    const rLexMiss = runBench(() => {
      for (const w of missWords) lexMod.analyzeSanskritWord(w.toUpperCase());
    }, 1);
    record('Sanskrit Lexicon', '`analyzeSanskritWord` COLD (10 mantra misses)', 15.08, rLexMiss.avgMs, 1);

    const rLexInfl = runBench(() => {
      for (const w of inflectedWords) lexMod.analyzeSanskritWord(w.toUpperCase());
    }, 1);
    record('Sanskrit Lexicon', '`analyzeSanskritWord` COLD (10 inflected)', 3.87, rLexInfl.avgMs, 1);

    const rLexDir = runBench(() => {
      for (const w of directWords) lexMod.analyzeSanskritWord(w.toUpperCase());
    }, 1);
    record('Sanskrit Lexicon', '`analyzeSanskritWord` COLD (10 direct stems)', 0.25, rLexDir.avgMs, 1);

    const rTrCold = runBench(() => lexMod.translateSanskritVerse(medIast.toUpperCase()), 1);
    record('Sanskrit Lexicon', '`translateSanskritVerse` (177c) [cold]', 7.57, rTrCold.avgMs, 1);

    const rTrWarm = runBench(() => lexMod.translateSanskritVerse(medIast.toUpperCase()), 1000);
    record('Sanskrit Lexicon', '`translateSanskritVerse` (177c) [warm]', 0.0015, rTrWarm.avgMs, 1000);
  }

  // 9. Dist / Bundle / Upload Footprint
  const footprint = measureDistFootprint();

  // Print clean Markdown Report
  console.log('# Sarva-Dhāraṇī-Kośa Performance Benchmark Report\n');
  console.log(
    `- **Corpus Scale**: ${allEntries.length.toLocaleString('en-US')} entries, ${totalVerses.toLocaleString('en-US')} verses (${(totalRawShardBytes / 1048576).toFixed(1)} MiB raw JSON), ${canonCatalog.length.toLocaleString('en-US')} CBETA canon items, ${taishoLoaded.data.length} Taishō works, ${lexMod.getLoadedSanskritLexiconSize().toLocaleString('en-US')} Sanskrit stems (loaded in ${fmtMs(corpusLoadMs)})`
  );
  console.log(`- **Runtime**: Node ${process.version}, peak heap ${(process.memoryUsage().heapUsed / 1048576).toFixed(1)} MiB\n`);

  console.log('## 1. Algorithmic & Runtime Latency (Before vs After)\n');
  console.log('| Category | Workload | Phase 1 Baseline | Measured | Speedup | Notes |');
  console.log('|---|---|---:|---:|---:|---|');
  for (const r of rows) {
    const baseStr = r.baselineLabel ?? (r.baselineMs != null ? fmtMs(r.baselineMs) : '—');
    console.log(
      `| ${r.category} | ${r.workload} | ${baseStr} | ${fmtMs(r.measuredMs)} | ${fmtSpeedup(r.baselineMs, r.measuredMs)} | ${r.notes ?? ''} |`
    );
  }

  printDistReport(footprint);

  if (jsonOutPath) {
    fs.writeFileSync(
      jsonOutPath,
      JSON.stringify(
        {
          generatedAt: new Date().toISOString(),
          nodeVersion: process.version,
          corpus: {
            entries: allEntries.length,
            verses: totalVerses,
            canonCatalog: canonCatalog.length,
            taishoWorks: taishoLoaded.data.length,
            lexiconStems: lexMod.getLoadedSanskritLexiconSize(),
          },
          benchmarks: rows,
          footprint,
        },
        null,
        2
      ),
      'utf8'
    );
    console.log(`\nWrote JSON report to ${jsonOutPath}`);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
