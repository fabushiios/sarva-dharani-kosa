import fs from 'node:fs';
import { describe, expect, it } from 'vitest';
import * as T1 from '../../src/data/generated/tier1Databases';
import * as T23 from '../../src/data/generated/tier23Databases';
import * as T4 from '../../src/data/generated/tier4Databases';
import { TIER5_SANSKRIT_JSON_MANIFEST } from '../../src/data/kosa-corpus/tier5-sanskrit-adapter';
import { TIER5_EASTASIA_JSON_MANIFEST } from '../../src/data/kosa-corpus/tier5-eastasia-adapter';
import { TIER5_TIBETAN_JSON_MANIFEST } from '../../src/data/kosa-corpus/tier5-tibetan-adapter';
import { TIER5_SILKROAD_PALI_JSON_MANIFEST } from '../../src/data/kosa-corpus/tier5-silkroad-pali-adapter';
import { CAT5_JSON_MANIFEST } from '../../src/data/kosa-corpus/category5-deep-expansion-adapter';

/**
 * Root-cause guard: the bundled TS corpora must be a LOSSLESS projection of the raw JSON
 * databases. Any generator that silently truncates an array (`.slice(0, N)`) of mantras,
 * verses, paragraphs, records… makes this test fail, whichever script wrote the bundle.
 */
const PAIRS: Array<[string, unknown]> = [
  ['public/data/tier1/db1_fangshan.json', T1.DB1_FANGSHAN_CORPUS],
  ['public/data/tier1/db2_taisho_ext.json', T1.DB2_TAISHO_EXT_CORPUS],
  ['public/data/tier1/db3_dsbc_gretil.json', T1.DB3_DSBC_GRETIL_CORPUS],
  ['public/data/tier1/db4_84000.json', T1.DB4_84000_CORPUS],
  ['public/data/tier1/db5_buddhanexus.json', T1.DB5_BUDDHANEXUS_CORPUS],
  ['public/data/tier1/db6_sarit.json', T1.DB6_SARIT_CORPUS],
  ['public/data/tier23/db7_cudl_hidas.json', T23.DB7_CUDL_HIDAS_CORPUS],
  ['public/data/tier23/db8_polyglotta.json', T23.DB8_POLYGLOTTA_CORPUS],
  ['public/data/tier23/db9_rkts.json', T23.DB9_RKTS_CORPUS],
  ['public/data/tier23/db10_all_nibs.json', T23.DB10_ALL_NIBS_CORPUS],
  ['public/data/tier23/db11_idp_dunhuang.json', T23.DB11_IDP_DUNHUANG_CORPUS],
  ['public/data/tier23/db12_muktabodha_ochs.json', T23.DB12_MUKTABODHA_OCHS_CORPUS],
  ['public/data/tier4/db13_jp_mikkyo_siddham.json', T4.DB13_JP_MIKKYO_SIDDHAM_CORPUS],
  ['public/data/tier4/db14_utokyo_skt.json', T4.DB14_UTOKYO_SKT_CORPUS],
  ['public/data/tier4/db15_shingon_visiblemantra.json', T4.DB15_SHINGON_VISIBLEMANTRA_CORPUS],
  ['public/data/tier4/db16_sanskrit_tantra_ext.json', T4.DB16_SANSKRIT_TANTRA_EXT_CORPUS],
];

// Content arrays that must never be shortened in the bundle.
const CONTENT_KEYS = new Set([
  'records', 'mantras', 'extractedMantras', 'extractedMantrasIast', 'paragraphsIast',
  'verses', 'clauses', 'dharanis', 'manuscripts', 'witnesses', 'segments',
  'taishoSiddhamRecords', 'kanripoRecords', 'satZuzoVolumes',
  'visibleMantraRecords', 'shingonCycleRecords',
  'dsbcExtRecords', 'gretilTeiRecords', 'dharmaMitraRecords',
]);

function idOf(x: unknown): string | undefined {
  if (!x || typeof x !== 'object') return undefined;
  const o = x as Record<string, unknown>;
  for (const k of ['id', 'utId', 'recordId', 'fileName', 'filename', 'gretilFile', 'shelfmark']) {
    if (typeof o[k] === 'string') return o[k] as string;
  }
  return undefined;
}

function collect(json: unknown, ts: unknown, path: string, out: string[]): void {
  if (Array.isArray(json) && Array.isArray(ts)) {
    const key = path.split('.').pop()!.replace(/\[.*$/, '');
    if (CONTENT_KEYS.has(key) && ts.length > 0 && ts.length < json.length) {
      out.push(`${path}: ${ts.length} < ${json.length}`);
    }
    const byId = new Map(json.map((j) => [idOf(j), j]));
    ts.forEach((t, i) => {
      const id = idOf(t);
      const j = id !== undefined && byId.has(id) ? byId.get(id) : json[i];
      collect(j, t, `${path}[${id ?? i}]`, out);
    });
    return;
  }
  if (json && ts && typeof json === 'object' && typeof ts === 'object') {
    for (const k of Object.keys(ts as object)) {
      collect((json as Record<string, unknown>)[k], (ts as Record<string, unknown>)[k], `${path}.${k}`, out);
    }
  }
}

describe('TS corpus bundle is a lossless projection of the raw JSON databases', () => {
  for (const [file, ts] of PAIRS) {
    it(`${file} has no truncated content arrays`, () => {
      expect(ts, `missing export for ${file}`).toBeTruthy();
      const json = JSON.parse(fs.readFileSync(file, 'utf8'));
      const out: string[] = [];
      collect(json, ts, file, out);
      expect(out.slice(0, 20), `${out.length} truncated arrays`).toEqual([]);
    });
  }

  it('registers all Tier 5 & Category V JSON manifests with valid < 18 MiB files and non-empty content arrays', () => {
    const allTier5Manifests = [
      ...TIER5_SANSKRIT_JSON_MANIFEST,
      ...TIER5_EASTASIA_JSON_MANIFEST,
      ...TIER5_TIBETAN_JSON_MANIFEST,
      ...TIER5_SILKROAD_PALI_JSON_MANIFEST,
      ...CAT5_JSON_MANIFEST,
    ];
    expect(allTier5Manifests.length).toBeGreaterThanOrEqual(25);
    const maxBytes = 18 * 1024 * 1024;
    const hasArrayKey = (node: unknown, targetKey: string, depth = 0): boolean => {
      if (!node || typeof node !== 'object' || depth > 4) return false;
      if (Array.isArray(node)) {
        for (let i = 0; i < Math.min(node.length, 25); i++) {
          if (hasArrayKey(node[i], targetKey, depth + 1)) return true;
        }
        return false;
      }
      const obj = node as Record<string, unknown>;
      if (Array.isArray(obj[targetKey])) return true;
      for (const v of Object.values(obj)) {
        if (hasArrayKey(v, targetKey, depth + 1)) return true;
      }
      return false;
    };
    for (const item of allTier5Manifests) {
      expect(fs.existsSync(item.jsonPath), `missing Tier 5 JSON: ${item.jsonPath}`).toBe(true);
      expect(fs.statSync(item.jsonPath).size, `${item.jsonPath} >= 18 MiB`).toBeLessThan(maxBytes);
      const parsed = JSON.parse(fs.readFileSync(item.jsonPath, 'utf8')) as Record<string, unknown>;
      expect(item.contentKeys.length, `${item.jsonPath} has empty contentKeys`).toBeGreaterThan(0);
      const hasTopArray = item.contentKeys.some((k) => Array.isArray(parsed[k]));
      expect(hasTopArray, `${item.jsonPath} must declare at least one top-level content array key`).toBe(true);
      for (const k of item.contentKeys) {
        if (parsed[k] !== undefined) {
          expect(Array.isArray(parsed[k]), `${item.jsonPath}[${k}] must be an array`).toBe(true);
        }
      }
      expect(
        item.contentKeys.some((k) => hasArrayKey(parsed, k)),
        `${item.jsonPath} must contain at least one declared contentKeys array`
      ).toBe(true);
    }
  });
});
