#!/usr/bin/env node
/**
 * scripts/fetch-category5-deep-expansion.mjs
 *
 * Unified Category V Deep Expansion Runner (F18–F21):
 *   - DB13 (`db13_jp_mikkyo_siddham`): Full Kanripo T75–T84 multi-roll crawl (`scripts/lib/cat5-db13.mjs`)
 *   - DB9  (`db9_rkts`):               Full Derge Kangyur Tantra Toh 360–845 (`scripts/lib/cat5-db9.mjs`)
 *   - DB16 (`db16_sanskrit_tantra_ext`): Full DSBC + DharmaMitra + GRETIL TEI (`scripts/lib/cat5-db16.mjs`)
 *   - DB14 (`db14_utokyo_skt`):        All 525 UTokyo Sanskrit MSS + composite items (`scripts/lib/cat5-db14.mjs`)
 *
 * Usage:
 *   node scripts/fetch-category5-deep-expansion.mjs [--db=all|db13|db9|db16|db14] [--use-cache|--fresh]
 */
import { pathToFileURL } from 'node:url';
import { buildCat5Db13 } from './lib/cat5-db13.mjs';
import { buildCat5Db9 } from './lib/cat5-db9.mjs';
import { buildCat5Db16 } from './lib/cat5-db16.mjs';
import { buildCat5Db14 } from './lib/cat5-db14.mjs';

function parseArgs(argv) {
  let db = 'all';
  let useCache = true;
  for (const arg of argv) {
    if (arg.startsWith('--db=')) {
      db = arg.slice('--db='.length).trim().toLowerCase();
    } else if (arg === '--fresh' || arg === '--no-cache') {
      useCache = false;
    } else if (arg === '--use-cache' || arg === '--cache') {
      useCache = true;
    }
  }
  return { db, useCache };
}

export async function runCategory5DeepExpansion(options = {}) {
  const db = (options.db || 'all').toLowerCase();
  const useCache = options.useCache !== false;
  const results = {};

  if (db === 'all' || db === 'db13') {
    console.log('[Cat5] Running DB13 Kanripo T75–T84 multi-roll expansion...');
    results.db13 = await buildCat5Db13({ useCache });
  }
  if (db === 'all' || db === 'db9') {
    console.log('[Cat5] Running DB9 rKTs Derge Kangyur Tantra Toh 360–845 expansion...');
    results.db9 = await buildCat5Db9({ useCache });
  }
  if (db === 'all' || db === 'db16') {
    console.log('[Cat5] Running DB16 DSBC + DharmaMitra + GRETIL TEI expansion...');
    results.db16 = await buildCat5Db16({ useCache });
  }
  if (db === 'all' || db === 'db14') {
    console.log('[Cat5] Running DB14 UTokyo 525 Sanskrit MSS expansion...');
    results.db14 = await buildCat5Db14({ useCache });
  }

  console.log('[Cat5] Category V deep expansion complete:', JSON.stringify(
    Object.fromEntries(
      Object.entries(results).map(([k, v]) => [
        k,
        {
          addedEntries: v?.addedEntriesCount ?? v?.addedRubricEntriesCount ?? 0,
          sourceFiles: v?.sourceFiles ?? [],
        },
      ])
    ),
    null,
    2
  ));
  return results;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = parseArgs(process.argv.slice(2));
  runCategory5DeepExpansion(args).catch((err) => {
    console.error('[Cat5] Failed:', err);
    process.exit(1);
  });
}
