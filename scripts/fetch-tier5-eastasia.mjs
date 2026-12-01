#!/usr/bin/env node
/**
 * scripts/fetch-tier5-eastasia.mjs
 *
 * Master CLI for Milestone M2: Category II — East Asia Databases (DB23–DB25):
 *   - DB23 (`db23_sat_iconography_hbg`): SAT Taishō Zuzō (26 manifests, 3,776 AnnotationLists) + SAT Omeka S (1,970 items) + Digital Hōbōgirin TEI P5 (3,018 master <bibl>) + INBUDS link-only index
 *   - DB24 (`db24_jp_iiif_manuscripts`): Kokusho DB (NIJL) + Kyoto Univ RMDA + Toyo Bunko (DSR, Omeka S Kanjur/Zojo-ji Taishō, ERNEST WEKO3/OAI-PMH) + Ryukoku Univ DA Otani (link-only)
 *   - DB25 (`db25_koryo_tripitaka`): Haeinsa RITK DNS verification + Dongguk Univ KABC Digital Tripitaka Koreana + Lancaster Descriptive Catalogue
 *
 * Usage:
 *   node scripts/fetch-tier5-eastasia.mjs                # Fetch & compile DB23 + DB24 + DB25
 *   node scripts/fetch-tier5-eastasia.mjs --only=db23    # Fetch & compile DB23 only
 *   node scripts/fetch-tier5-eastasia.mjs --only=db24    # Fetch & compile DB24 only
 *   node scripts/fetch-tier5-eastasia.mjs --only=db25    # Fetch & compile DB25 only
 */

import fs from 'node:fs';
import path from 'node:path';
import {
  GENERATED_TS_DIR,
  HARD_MAX_FILE_BYTES,
  PUBLIC_TIER5_DIR,
  assertUnderMaxBytes,
  ensureDir,
} from './lib/tier5-eastasia-utils.mjs';
import { runFetchDb23 } from './lib/tier5-eastasia-db23.mjs';
import { runFetchDb24 } from './lib/tier5-eastasia-db24.mjs';
import { runFetchDb25 } from './lib/tier5-eastasia-db25.mjs';

function parseArgs(argv) {
  let only = null;
  for (const arg of argv.slice(2)) {
    const m = arg.match(/^--only=(db23|db24|db25)$/i);
    if (m) only = m[1].toLowerCase();
  }
  return { only };
}

function emitBarrelModule() {
  ensureDir(GENERATED_TS_DIR);

  // Discover all emitted SAT Zuzō parts dynamically (sorted numerically p1, p2, ...)
  const tsFiles = fs.existsSync(GENERATED_TS_DIR) ? fs.readdirSync(GENERATED_TS_DIR) : [];
  const zuzoParts = tsFiles
    .map((f) => {
      const m = f.match(/^tier5EastAsiaDb23ZuzoP(\d+)\.ts$/);
      return m ? { part: parseInt(m[1], 10), file: f, stem: f.replace(/\.ts$/, ''), exportName: `DB23_SAT_ZUZO_P${m[1]}` } : null;
    })
    .filter(Boolean)
    .sort((a, b) => a.part - b.part);

  const hasOmekas = fs.existsSync(path.join(GENERATED_TS_DIR, 'tier5EastAsiaDb23Omekas.ts'));
  const hasHobogirin = fs.existsSync(path.join(GENERATED_TS_DIR, 'tier5EastAsiaDb23Hobogirin.ts'));
  const hasInbuds = fs.existsSync(path.join(GENERATED_TS_DIR, 'tier5EastAsiaDb23Inbuds.ts'));
  const hasDb24 = fs.existsSync(path.join(GENERATED_TS_DIR, 'tier5EastAsiaDb24.ts'));
  const hasDb25 = fs.existsSync(path.join(GENERATED_TS_DIR, 'tier5EastAsiaDb25.ts'));

  const lines = [
    '/* eslint-disable */',
    '// Auto-generated barrel by scripts/fetch-tier5-eastasia.mjs — DO NOT EDIT MANUALLY.',
    '',
  ];

  if (zuzoParts.length > 0) {
    lines.push(
      `export type { SatZuzoVolumeMeta, SatZuzoTreatiseMeta, SatZuzoAnnotationCompact, Db23SatZuzoPartFile } from './${zuzoParts[0].stem}';`
    );
    for (const zp of zuzoParts) {
      lines.push(`import { ${zp.exportName} } from './${zp.stem}';`);
      lines.push(`export { ${zp.exportName} } from './${zp.stem}';`);
    }
    lines.push(
      `export const DB23_SAT_ZUZO_PARTS = [${zuzoParts.map((z) => z.exportName).join(', ')}] as const;`
    );
    lines.push(
      `export const DB23_SAT_ZUZO_PART_FILES = [${zuzoParts.map((z) => `'db23_sat_zuzo_p${z.part}.json'`).join(', ')}] as const;`
    );
    lines.push('');
  }

  if (hasOmekas) {
    lines.push(`export * from './tier5EastAsiaDb23Omekas';`);
  }
  if (hasHobogirin) {
    lines.push(`export * from './tier5EastAsiaDb23Hobogirin';`);
  }
  if (hasInbuds) {
    lines.push(`export * from './tier5EastAsiaDb23Inbuds';`);
  }
  if (hasDb24) {
    lines.push(`export * from './tier5EastAsiaDb24';`);
  }
  if (hasDb25) {
    lines.push(`export * from './tier5EastAsiaDb25';`);
  }
  lines.push('');

  const barrelPath = path.join(GENERATED_TS_DIR, 'tier5EastAsiaDatabases.ts');
  fs.writeFileSync(barrelPath, lines.join('\n'), 'utf8');
  assertUnderMaxBytes(barrelPath, HARD_MAX_FILE_BYTES);
  console.log(`[M2] Updated barrel src/data/generated/tier5EastAsiaDatabases.ts (SAT Zuzō parts: ${zuzoParts.length})`);
}

function verifyAllEmittedFileSizes() {
  const checked = [];
  if (fs.existsSync(PUBLIC_TIER5_DIR)) {
    for (const f of fs.readdirSync(PUBLIC_TIER5_DIR)) {
      if (/^db2[345]_.*\.json$/.test(f)) {
        const p = path.join(PUBLIC_TIER5_DIR, f);
        const bytes = assertUnderMaxBytes(p, HARD_MAX_FILE_BYTES);
        checked.push({ relPath: `public/data/tier5/${f}`, bytes });
      }
    }
  }
  if (fs.existsSync(GENERATED_TS_DIR)) {
    for (const f of fs.readdirSync(GENERATED_TS_DIR)) {
      if (/^tier5EastAsia.*\.ts$/.test(f)) {
        const p = path.join(GENERATED_TS_DIR, f);
        const bytes = assertUnderMaxBytes(p, HARD_MAX_FILE_BYTES);
        checked.push({ relPath: `src/data/generated/${f}`, bytes });
      }
    }
  }
  console.log('\n[M2] Verified ALL emitted files strictly < 18 MiB:');
  for (const item of checked.sort((a, b) => a.relPath.localeCompare(b.relPath))) {
    console.log(`  - ${item.relPath}: ${(item.bytes / 1048576).toFixed(3)} MiB (${item.bytes} bytes)`);
  }
}

async function main() {
  const { only } = parseArgs(process.argv);
  const start = Date.now();
  console.log(`[M2] Starting Tier 5 East Asia live fetcher (target=${only || 'all: db23+db24+db25'})...`);

  if (!only || only === 'db23') {
    await runFetchDb23();
  }
  if (!only || only === 'db24') {
    await runFetchDb24();
  }
  if (!only || only === 'db25') {
    await runFetchDb25();
  }

  emitBarrelModule();
  verifyAllEmittedFileSizes();

  const elapsedSec = ((Date.now() - start) / 1000).toFixed(1);
  console.log(`\n[M2] Completed successfully in ${elapsedSec}s.`);
}

main().catch((err) => {
  console.error('[M2] FATAL ERROR:', err);
  process.exit(1);
});
