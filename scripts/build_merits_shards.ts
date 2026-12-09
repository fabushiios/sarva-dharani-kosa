/**
 * scripts/build_merits_shards.ts
 *
 * Splits the 9.76 MiB `.gz` (41.58 MiB raw) monolithic `public/corpus/merits-index-v2.json.gz`
 * into ultra-lean, on-demand derived shards while keeping `merits-index-v2.json.gz` 100% intact:
 *
 *   1. `public/corpus/merits-stems-v2.json.gz` (~27 KiB .gz):
 *      Minimal canonId -> { t: titleZh, d: targetNamesZh[] } for smart facets.
 *   2. `public/corpus/merits-meta-v2.json.gz` (~450-860 KiB .gz):
 *      All entry summaries, tags, bulletPoints, meritsByObject (WITHOUT the 37.70 MiB evidenceQuotes).
 *   3. `public/corpus/merits-buckets/bucket-<00..3f>.json.gz` (64 hash buckets × ~150 KiB .gz):
 *      Full ScriptureMeritProfile (including verbatim verified evidenceQuotes) keyed by exact entry key,
 *      hashed by bare canonical ID so `loadMeritProfileForEntry(entry)` fetches only ~150 KiB on demand!
 *   4. `public/corpus/merits-buckets/manifest.json.gz`:
 *      Bucket count, version, and summary stats for verification & cache versioning.
 *
 * Usage: npx tsx scripts/build_merits_shards.ts
 */
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

const ROOT_DIR = process.cwd();
const CORPUS_DIR = path.join(ROOT_DIR, 'public', 'corpus');
const MERITS_V2_PATH = path.join(CORPUS_DIR, 'merits-index-v2.json.gz');
const BUCKETS_DIR = path.join(CORPUS_DIR, 'merits-buckets');
const BUCKET_COUNT = 64;

const ANTHOLOGY_IDS = new Set([
  'f28n1071',
  't21n1336',
  't18n0901',
  't18n0899',
  't18n0900',
  't21n1298',
]);

export function normalizeMeritBucketKey(rawKey: string): string {
  return rawKey.trim().replace(/^(?:canon:|canon-scripture-)/, '');
}

export function hashMeritKeyToBucketHex(rawKey: string): string {
  const bare = normalizeMeritBucketKey(rawKey);
  let h = 2166136261;
  for (let i = 0; i < bare.length; i++) {
    h ^= bare.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return ((h >>> 0) % BUCKET_COUNT).toString(16).padStart(2, '0');
}

function isPrimaryCanonId(canonId: string): boolean {
  const m = canonId.match(/^([A-Z]+)(\d+)/);
  if (!m) return false;
  const col = m[1];
  const vol = parseInt(m[2], 10);
  if (col === 'T') return vol >= 1 && vol <= 21;
  return col === 'F' || col === 'N';
}

function writeGzJson(outPath: string, payload: unknown): { rawBytes: number; gzBytes: number } {
  const raw = Buffer.from(JSON.stringify(payload), 'utf8');
  const gz = zlib.gzipSync(raw, { level: 9 });
  fs.writeFileSync(outPath, gz);
  return { rawBytes: raw.length, gzBytes: gz.length };
}

export function buildMeritsShards() {
  if (!fs.existsSync(MERITS_V2_PATH)) {
    throw new Error(`Missing source merits index: ${MERITS_V2_PATH}`);
  }

  const parsed = JSON.parse(zlib.gunzipSync(fs.readFileSync(MERITS_V2_PATH)).toString('utf8')) as {
    version?: string;
    specVersion?: string;
    models?: string[];
    model?: string;
    generatedAt?: string;
    stats?: Record<string, unknown>;
    entries: Record<string, Record<string, unknown>>;
  };

  const entries = parsed.entries || {};
  const sutras: Record<string, { t: string; d: string[] }> = {};
  const metaEntries: Record<string, Record<string, unknown>> = {};
  const buckets: Array<Record<string, Record<string, unknown>>> = Array.from(
    { length: BUCKET_COUNT },
    () => ({})
  );

  let totalEntryCount = 0;
  for (const [rawKey, prof] of Object.entries(entries)) {
    if (!prof || typeof prof !== 'object') continue;
    totalEntryCount += 1;

    // 1. Place full entry in its deterministic 64-way hash bucket
    const hex = hashMeritKeyToBucketHex(rawKey);
    const bIdx = parseInt(hex, 16);
    buckets[bIdx][rawKey] = prof;

    // 2. Build lightweight metadata-only entry (omit heavy evidenceQuotes!)
    const { evidenceQuotes, ...rest } = prof;
    let quoteCount = Array.isArray(evidenceQuotes) ? evidenceQuotes.length : 0;
    if (quoteCount === 0 && typeof prof.quotesAliasOf === 'string' && prof.quotesAliasOf.trim()) {
      const aliasTarget = entries[prof.quotesAliasOf.trim()];
      if (aliasTarget && Array.isArray(aliasTarget.evidenceQuotes)) {
        quoteCount = aliasTarget.evidenceQuotes.length;
      }
    }
    // Preserve any DHARANI sub-entity targetNameZh present in evidenceQuotes but truncated from
    // meritsByObject.DHARANI.targetNamesZh (16 sutras incl. T18n0901 & T19n0952) so meta-only
    // wiki-link candidate discovery has 100% parity with the full monolithic index.
    const mboForMeta = prof.meritsByObject as
      | Record<string, { targetNamesZh?: string[] }>
      | undefined;
    const mboDharaniNames = new Set(
      Array.isArray(mboForMeta?.DHARANI?.targetNamesZh)
        ? mboForMeta!.DHARANI!.targetNamesZh!.map((s) => (typeof s === 'string' ? s.trim() : '')).filter(Boolean)
        : []
    );
    const extraDharaniNames: string[] = [];
    const seenExtraDharani = new Set<string>();
    if (Array.isArray(evidenceQuotes)) {
      for (const q of evidenceQuotes as Array<{ targetObject?: string; targetNameZh?: string }>) {
        if (q?.targetObject === 'DHARANI' && typeof q.targetNameZh === 'string') {
          const nm = q.targetNameZh.trim();
          if (nm && !mboDharaniNames.has(nm) && !seenExtraDharani.has(nm)) {
            seenExtraDharani.add(nm);
            extraDharaniNames.push(nm);
          }
        }
      }
    }
    metaEntries[rawKey] = {
      ...rest,
      evidenceQuotes: [],
      quoteCount,
      ...(extraDharaniNames.length > 0 ? { dharaniTargetNamesZh: extraDharaniNames } : {}),
    };

    // 3. Extract tiny primary-canon DHARANI targetNameZh stems
    if (rawKey.startsWith('canon:') && prof.hasMerits) {
      const canonId = rawKey.slice(6);
      if (canonId && !ANTHOLOGY_IDS.has(canonId.toLowerCase()) && isPrimaryCanonId(canonId)) {
        const names = new Set<string>();
        const mbo = prof.meritsByObject as
          | Record<string, { targetNamesZh?: string[] }>
          | undefined;
        if (Array.isArray(mbo?.DHARANI?.targetNamesZh)) {
          for (const nm of mbo!.DHARANI!.targetNamesZh!) {
            if (typeof nm === 'string' && nm.trim()) names.add(nm.trim());
          }
        }
        if (Array.isArray(evidenceQuotes)) {
          for (const q of evidenceQuotes as Array<{ targetObject?: string; targetNameZh?: string }>) {
            if (q?.targetObject === 'DHARANI' && typeof q.targetNameZh === 'string' && q.targetNameZh.trim()) {
              names.add(q.targetNameZh.trim());
            }
          }
        }
        if (names.size > 0) {
          const fallbackTitle =
            (Array.isArray(mbo?.SUTRA?.targetNamesZh)
              ? mbo!.SUTRA!.targetNamesZh!.find(
                  (n) => typeof n === 'string' && Array.from(n.trim()).length >= 4
                )
              : '') || '';
          sutras[canonId] = {
            t: fallbackTitle,
            d: Array.from(names),
          };
        }
      }
    }
  }

  fs.mkdirSync(BUCKETS_DIR, { recursive: true });
  let totalBucketGz = 0;
  let maxBucketGz = 0;
  const bucketStats: Record<string, { count: number; gzBytes: number }> = {};

  for (let i = 0; i < BUCKET_COUNT; i++) {
    const hex = i.toString(16).padStart(2, '0');
    const outPath = path.join(BUCKETS_DIR, `bucket-${hex}.json.gz`);
    const res = writeGzJson(outPath, {
      version: parsed.version || '4.0.0',
      specVersion: parsed.specVersion || '4.0',
      bucket: hex,
      entries: buckets[i],
    });
    totalBucketGz += res.gzBytes;
    if (res.gzBytes > maxBucketGz) maxBucketGz = res.gzBytes;
    bucketStats[hex] = {
      count: Object.keys(buckets[i]).length,
      gzBytes: res.gzBytes,
    };
  }

  writeGzJson(path.join(BUCKETS_DIR, 'manifest.json.gz'), {
    version: parsed.version || '4.0.0',
    specVersion: parsed.specVersion || '4.0',
    generatedAt: parsed.generatedAt || new Date().toISOString(),
    bucketCount: BUCKET_COUNT,
    totalEntries: totalEntryCount,
    totalBucketGzBytes: totalBucketGz,
    maxBucketGzBytes: maxBucketGz,
    buckets: bucketStats,
  });

  const stemsRes = writeGzJson(path.join(CORPUS_DIR, 'merits-stems-v2.json.gz'), {
    version: parsed.version || '4.0.0',
    generatedAt: parsed.generatedAt || new Date().toISOString(),
    sutras,
  });

  const metaRes = writeGzJson(path.join(CORPUS_DIR, 'merits-meta-v2.json.gz'), {
    version: parsed.version || '4.0.0',
    specVersion: parsed.specVersion || '4.0',
    models: parsed.models,
    model: parsed.model,
    generatedAt: parsed.generatedAt || new Date().toISOString(),
    stats: parsed.stats,
    entries: metaEntries,
  });

  console.log(
    `[merits-shards] merits-stems-v2.json.gz: ${Object.keys(sutras).length} sutras | ${(stemsRes.rawBytes / 1024).toFixed(1)} KiB raw -> ${(stemsRes.gzBytes / 1024).toFixed(1)} KiB .gz`
  );
  console.log(
    `[merits-shards] merits-meta-v2.json.gz: ${Object.keys(metaEntries).length} entries | ${(metaRes.rawBytes / 1024).toFixed(1)} KiB raw -> ${(metaRes.gzBytes / 1024).toFixed(1)} KiB .gz`
  );
  console.log(
    `[merits-shards] merits-buckets (64 files + manifest): total ${(totalBucketGz / 1024 / 1024).toFixed(2)} MiB .gz | avg ${(totalBucketGz / BUCKET_COUNT / 1024).toFixed(1)} KiB | max ${(maxBucketGz / 1024).toFixed(1)} KiB`
  );
}

const isDirectRun =
  typeof process !== 'undefined' &&
  process.argv[1] &&
  path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname);

if (isDirectRun) {
  buildMeritsShards();
}
