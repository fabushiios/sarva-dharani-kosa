/**
 * tests/e2e/tier5-comprehensive/harness.mjs
 *
 * Shared Opaque-Box E2E Test Harness for Sarva-Dhāraṇī-Kośa
 * (Tier 5: 14 International Databases DB17–DB30 + Category V Deep Expansion + M6 Platform).
 *
 * Design Guarantees:
 *  - Strictly opaque-box: exercises public TS/TSX exports, compiled on-disk artifacts,
 *    Cloudflare Edge Function `onRequest()`, and offline Python corpus/RAG loaders.
 *  - 100% offline & deterministic: zero outbound internet requests.
 *  - Tamper-proof `--root=<dir>` / `E2E_PROJECT_ROOT` isolation:
 *      * `loadTargetModule(rel)` ALWAYS resolves strictly against `ctx.projectRoot` (never falls back!).
 *      * `loadEngineModule(rel)` loads pure verifier utilities from `ctx.projectRoot` when present,
 *        falling back to `REPO_ROOT` ONLY for lightweight external data-only tamper roots.
 *  - Single `tsx/esm/api` `register()` call per process with sequential memoized `import()`.
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { execFileSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export const REPO_ROOT = path.resolve(__dirname, '../../..');

// ---------------------------------------------------------------------------
// Canonical Feature & Database Identifiers (aligned 1:1 with PROJECT.md)
// ---------------------------------------------------------------------------

export const ALL_FEATURE_IDS = Array.from({ length: 26 }, (_, i) => `F${i + 1}`);

export const CANONICAL_12_DB_IDS = [
  'db1_fangshan',
  'db2_taisho_ext',
  'db3_dsbc_gretil',
  'db4_84000',
  'db5_buddhanexus',
  'db6_sarit',
  'db7_cudl_hidas',
  'db8_polyglotta',
  'db9_rkts',
  'db10_all_nibs',
  'db11_idp_dunhuang',
  'db12_muktabodha_ochs',
];

export const CANONICAL_12_REGISTRY_IDS = [
  'db1_fangshan',
  'db2_taisho_ext',
  'db3_dsbc_gretil',
  'db4_84000',
  'db5_buddhanexus',
  'db6_sarit',
  'db7_cudl_hidas',
  'db8_polyglotta',
  'db9_rkts',
  'db10_all_nibs',
  'db11_idp_cetom',
  'db12_ochs_muktabodha',
];

export const TIER4_DB_IDS = [
  'db13_jp_mikkyo_siddham',
  'db14_utokyo_skt',
  'db15_shingon_visiblemantra',
  'db16_sanskrit_tantra_ext',
];

export const TIER5_DB_IDS = [
  // Category I — Sanskrit Originals, Tantras & Manuscripts (M1)
  'db17_sadhanamala',
  'db18_ngmcp',
  'db19_titus_cetom',
  'db20_sanskrit_lexicons',
  'db21_gandhari',
  'db22_sanskritdocuments',
  // Category II — Japanese Mikkyō, IIIF MSS & Tripitaka Koreana (M2)
  'db23_sat_iconography_hbg',
  'db24_jp_iiif_manuscripts',
  'db25_koryo_tripitaka',
  // Category III — Tibetan Tantras, Tengyur, Dunhuang & Lotsawa (M3)
  'db26_bdrc_openpecha',
  'db27_otdo_dunhuang',
  'db28_lotsawa_house',
  // Category IV — Silk Road Turfan & Theravāda Pali Paritta (M4)
  'db29_turfan_silkroad',
  'db30_suttacentral_paritta',
];

export const TIER5_SANSKRIT_DB_IDS = TIER5_DB_IDS.slice(0, 6);
export const TIER5_EASTASIA_DB_IDS = TIER5_DB_IDS.slice(6, 9);
export const TIER5_TIBETAN_DB_IDS = TIER5_DB_IDS.slice(9, 12);
export const TIER5_SILKROAD_PALI_DB_IDS = TIER5_DB_IDS.slice(12, 14);

export const CAT5_TARGET_DB_IDS = [
  'db9_rkts',
  'db13_jp_mikkyo_siddham',
  'db14_utokyo_skt',
  'db16_sanskrit_tantra_ext',
];

export const CANONICAL_28_PARITTA_UIDS = [
  'kp5', 'kp6', 'kp7', 'kp8', 'kp9',
  'snp1.6', 'snp1.7', 'snp1.8', 'snp2.1', 'snp2.3', 'snp2.4',
  'an3.155', 'an4.67', 'an10.60', 'an11.15',
  'ja35', 'ja159',
  'sn2.9', 'sn2.10', 'sn11.3', 'sn46.14', 'sn46.15', 'sn46.16', 'sn56.11',
  'dn20', 'dn32',
  'mn86', 'mn116',
];

export const BASELINE_22_PROXY_HOSTS = [
  'raw.githubusercontent.com',
  'cbdata.dila.edu.tw',
  'cbetaonline.dila.edu.tw',
  'www.dsbcproject.org',
  'dsbcproject.org',
  'gretil.sub.uni-goettingen.de',
  'dharmamitra.org',
  'www2.hf.uio.no',
  'polyglotta.uio.no',
  'www.rkts.org',
  'rkts.org',
  'publicapi.asianlegacylibrary.org',
  'idp.bbaw.de',
  'cetom.univie.ac.at',
  'services.cudl.lib.cam.ac.uk',
  'cudl.lib.cam.ac.uk',
  'ochs-database.netlify.app',
  'dzkimgs.l.u-tokyo.ac.jp',
  '21dzk.l.u-tokyo.ac.jp',
  'visiblemantra.org',
  'huggingface.co',
  'hf-mirror.com',
];

export const REQUIRED_TIER5_PROXY_HOSTS = [
  'catalogue.ngmcp.uni-hamburg.de',
  'titus.uni-frankfurt.de',
  'gandhari.org',
  'sanskritdocuments.org',
  'www.itlr.net',
  'tripitaka.l.u-tokyo.ac.jp',
  'kokusho.nijl.ac.jp',
  'rmda.kulib.kyoto-u.ac.jp',
  'dsr.nii.ac.jp',
  'app.toyobunko-lab.jp',
  'da.library.ryukoku.ac.jp',
  'kabc.dongguk.edu',
  'ldspdi.bdrc.io',
  'purl.bdrc.io',
  'iiifpres.bdrc.io',
  'otdo.aa-ken.jp',
  'www.lotsawahouse.org',
  'suttacentral.net',
];

// ---------------------------------------------------------------------------
// Golden Data Hygiene & Provenance Regex Invariants (PROJECT.md §53–62)
// ---------------------------------------------------------------------------

export const VALID_IAST_VERSE_RE =
  /^[-a-zA-ZāīūṛṝḷḹēōṃḥṅñṭḍṇśṣĀĪŪṚṜḶḸĒŌṂḤṄÑṬḌṆŚṢ'\u0310\s|—–.,:;!?()]+$/;

export const NOTO_SANS_SIDDHAM_VALID_RE = /^[\u{11580}-\u{115B5}\u{115B8}-\u{115DD} ]+$/u;

export const LONE_SURROGATE_RE =
  /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;

export const PUA_RE = /[\uE000-\uF8FF]|[\u{F0000}-\u{10FFFF}]/u;

export const BMP_COMPAT_RE = /[\uF900-\uFAFF]/;

export const UNRESOLVED_GAIJI_RE =
  /#(?:CB|SD|RJ)-?[0-9A-Za-z]+|\[(?:CB|SD|RJ)[0-9A-Za-z-]+\]/;

export const TIER5_CORRUPT_GLYPH_RE =
  /[&ʰ±°ṁṀḻġņç।॥0-9\[\]{}<>\/\\áàâäéèêëíìîïóòôöúùûüÁÀÂÄÉÈÊËÍÌÎÏÓÒÔÖÚÙÛÜ]|[\u0331\u0301]/;

export const TIBETAN_EWTS_LEAK_RE =
  /\b(?:[Yy]e\s+ṅharmā|[Ss]arba|[Bb]idyā|[Bb]adzra)\b|\boM\b|hU~M|swA\s*hA|\bphaT\b|[bcdfghjklmnpqrstvwxyz]\+[a-z]|rcagsaṅ|dgesloṅ|rdorje/;

export const ENGLISH_GERMAN_LEAK_RE =
  /(?<![a-zA-ZāīūṛṝḷḹēōṃṁḥṅñṭḍṇśṣĀĪŪṚṜḶḸĒŌṂḤṄÑṬḌṆŚṢ])(?:the|and|with|from|this|that|section|chapter|folio|edition|page|translated|sanskrit|tibetan|manuscript|homage|protect|grant|pacify|illness|untimely|death|defeating|buddhas|sentient|beings|accomplish|blessed|awakened|please|remember|rigveda|similar|rhetorical|structure|dieser|zitiert)(?![a-zA-ZāīūṛṝḷḹēōṃṁḥṅñṭḍṇśṣĀĪŪṚṜḶḸĒŌṂḤṄÑṬḌṆŚṢ])/i;

export const ENCODING_SIGLUM_LEAK_RE =
  /(?:(?<=\s|^)\.[tdnrsmlh]|~n|\^n|"s|`s|-i\b|\+[a-z]|(?<![a-zA-Z])[A-Z]{2,}(?![a-z])|r-i)/;

export const BOILERPLATE_URL_JS_RE =
  /\b(?:Based on|Input by|COPYRIGHT|Creative Commons|Final Rubric|Subject\(s\):|miniature|This text has been|All rights reserved|Permanent link|End of volume)\b|https?:\/\/|\bfunction\s*\(|\$\(\s*["']/i;

export const BANNED_GENERIC_FALLBACK_RE =
  /sarva-tathāgata-hṛdaya-dhāraṇī svāhā|munimuni mahāmuni śākyamuni|oṃ namo bhagavate svāhā/i;

export const FANQIE_TONE_LEAK_RE =
  /[（(][^）)]*(?:切|反|去声|上声|平声|入声|去聲|上聲|平聲|入聲)[）)]/;

export const TIER5_PROVENANCE_PLACEHOLDER_RE =
  /^(?:出自|From\s+(?:Sādhanamālā|Sadhanamala|NGMCP|TITUS|CEToM|CDSL|Cologne|ITLR|DCS|Gandhari|SanskritDocuments|SAT|Hōbōgirin|Hobogirin|INBUDS|Kokusho|Kyoto|RMDA|Toyo\s+Bunko|Ryukoku|Dongguk|KABC|Koryo|Koryŏ|BDRC|OpenPecha|Esukhia|OTDO|Lotsawa|Turfan|SuttaCentral|Kanripo|DSBC|DharmaMitra|GRETIL|UTokyo|rKTs)|Extracted\s+from|Witness\s+\d+\s+from|Verse\s+\d+\s+of)/i;

export const RAW_HTML_TAG_RE =
  /<(?:script|style|div|span|p|a|table|tr|td|br|!DOCTYPE)\b/i;

export const BYTE_LIMITS = Object.freeze({
  CORPUS_FILE_MAX: 45 * 1024 * 1024,        // 45 MiB hard ceiling on public/corpus/*
  SHARD_12DB_MAX: 47 * 1024 * 1024,         // < 50 MB GitHub warning (DB1-DB12 only)
  MOBILE_PART_RAW_MAX: 12 * 1024 * 1024,    // 12 MiB raw decompressed per *-p{N}.json.gz
  TIER5_JSON_MAX: 18 * 1024 * 1024,         // 18 MiB contract ceiling on public/data/tier5/*.json
  PUBLIC_DATA_HARD_MAX: 20 * 1024 * 1024,   // 20 MiB hard ceiling on public/data/**
  GENERATED_TS_MAX: 18 * 1024 * 1024,       // 18 MiB ceiling on tier5*.ts & category5*.ts
  SEARCH_INDEX_RAW_MAX: 35 * 1024 * 1024,   // 35 MiB raw ceiling if uncompressed JSON exists
  DIST_CF_ASSET_MAX: 24 * 1024 * 1024,      // 24 MiB (< Cloudflare Pages 25 MiB hard limit)
});

export const DEFAULT_LOSSLESS_CONTENT_KEYS = new Set([
  'records', 'mantras', 'extractedMantras', 'extractedMantrasIast', 'paragraphsIast',
  'verses', 'clauses', 'dharanis', 'manuscripts', 'witnesses', 'segments',
  'taishoSiddhamRecords', 'kanripoRecords', 'satZuzoVolumes',
  'visibleMantraRecords', 'shingonCycleRecords',
  'dsbcExtRecords', 'gretilTeiRecords', 'dharmaMitraRecords',
  'sadhanas', 'annotations', 'suttas', 'entries', 'items', 'texts', 'works',
]);

export const DB9_BASELINE_CONCORDANCE_STATS = Object.freeze({
  totalStandardWorks: 16179,
  totalWorksWithSanskritTitle: 4997,
  totalCanonicalCollections: 68,
  dergeZungduItemsCount: 265,
  dergeRgyudItemsCount: 3115,
  tibetanCorpusTextsCount: 3452,
});

// ---------------------------------------------------------------------------
// Single-Process tsx ESM Registration
// ---------------------------------------------------------------------------

let tsxRegistered = false;
let tsxRegisterPromise = null;

export async function ensureTsxRegistered() {
  // Inside Vitest, Vite's native module runner already transpiles .ts/.tsx;
  // registering tsx/esm/api hooks inside a Vitest worker can deadlock or leak IPC handles.
  if (process.env.VITEST) return;
  if (tsxRegistered) return;
  if (!tsxRegisterPromise) {
    tsxRegisterPromise = (async () => {
      const api = await import('tsx/esm/api');
      api.register();
      tsxRegistered = true;
    })();
  }
  await tsxRegisterPromise;
}

export function resolveProjectRoot(cliRoot) {
  return path.resolve(cliRoot || process.env.E2E_PROJECT_ROOT || REPO_ROOT);
}

// ---------------------------------------------------------------------------
// Line-Number-Independent CORS Proxy Host Set Parser
// ---------------------------------------------------------------------------

export function parseHostSetFromSource(src, varName) {
  const directRe = new RegExp(
    `(?:export\\s+)?(?:const|let|var)\\s+${varName}\\s*=\\s*new\\s+Set(?:<[^>]+>)?\\s*\\(\\s*\\[([\\s\\S]*?)\\]\\s*\\)`
  );
  let body = src.match(directRe)?.[1];
  if (!body) {
    const refMatch = src.match(
      new RegExp(
        `(?:export\\s+)?(?:const|let|var)\\s+${varName}\\s*=\\s*new\\s+Set(?:<[^>]+>)?\\s*\\(\\s*([A-Za-z_$][\\w$]*)\\s*\\)`
      )
    );
    if (refMatch) {
      const arrMatch = src.match(
        new RegExp(
          `(?:export\\s+)?(?:const|let|var)\\s+${refMatch[1]}(?:\\s*:[^=]+)?\\s*=\\s*\\[([\\s\\S]*?)\\]`
        )
      );
      body = arrMatch?.[1];
    }
  }
  if (!body) {
    throw new Error(`Unable to parse host Set "${varName}" from proxy source`);
  }
  const stripped = body.replace(/\/\/.*$/gm, '').replace(/\/\*[\s\S]*?\*\//g, '');
  const hosts = [];
  for (const m of stripped.matchAll(/['"]([^'"]+)['"]/g)) {
    const host = m[1].trim().toLowerCase();
    if (host) hosts.push(host);
  }
  return hosts;
}

// ---------------------------------------------------------------------------
// Pure Structural & Philological Helper Functions
// ---------------------------------------------------------------------------

export function scanAllStrings(obj, visitor, pathPrefix = '$') {
  const stack = [[obj, pathPrefix]];
  while (stack.length > 0) {
    const [cur, curPath] = stack.pop();
    if (typeof cur === 'string') {
      if (visitor(cur, curPath) === false) return;
    } else if (Array.isArray(cur)) {
      for (let i = cur.length - 1; i >= 0; i--) {
        stack.push([cur[i], `${curPath}[${i}]`]);
      }
    } else if (cur && typeof cur === 'object') {
      const keys = Object.keys(cur);
      for (let i = keys.length - 1; i >= 0; i--) {
        const k = keys[i];
        stack.push([cur[k], `${curPath}.${k}`]);
      }
    }
  }
}

export function entryTextBlob(entry) {
  if (!entry || typeof entry !== 'object') return '';
  const prov = entry.provenance || {};
  const parts = [
    entry.id,
    entry.titleZh,
    entry.titleSanskritIast,
    entry.taishoNo,
    entry.deityZh,
    entry.sutraSourceZh,
    entry.translatorZh,
    entry.meritsAndSummaryZh,
    prov.databaseId,
    prov.databaseBadgeZh,
    prov.sourceUrl,
    prov.cbetaId,
    prov.rawSnippet,
    prov.attribution,
    prov.license,
    prov.ocrTag,
    prov.witnessType,
    entry.diplomaticOriginal,
    entry.tibetanText,
    entry.notes,
  ];
  if (Array.isArray(entry.verses)) {
    for (let i = 0; i < Math.min(entry.verses.length, 8); i++) {
      const v = entry.verses[i];
      if (!v) continue;
      parts.push(
        v.id,
        v.iast,
        v.classicalTranslitZh,
        v.meaningZh,
        v.meaningEn,
        v.tibetanUnicode,
        v.diplomaticOriginal,
        v.hangulReading
      );
    }
  }
  return parts.filter((x) => typeof x === 'string' && x.length > 0).join(' ');
}

export function findEntriesMatching(entries, dbIdOrPredicate, pattern) {
  const results = [];
  for (const e of entries) {
    if (typeof dbIdOrPredicate === 'string') {
      if ((e.provenance?.databaseId || '') !== dbIdOrPredicate) continue;
    } else if (typeof dbIdOrPredicate === 'function') {
      if (!dbIdOrPredicate(e)) continue;
    }
    if (!pattern) {
      results.push(e);
      continue;
    }
    const blob = entryTextBlob(e);
    if (pattern instanceof RegExp ? pattern.test(blob) : blob.includes(String(pattern))) {
      results.push(e);
    }
  }
  return results;
}

export function formatOffendingCodepoints(str, maxCount = 6) {
  const out = [];
  for (const ch of str) {
    if (!/^[-a-zA-ZāīūṛṝḷḹēōṃḥṅñṭḍṇśṣĀĪŪṚṜḶḸĒŌṂḤṄÑṬḌṆŚṢ'\u0310\s|—–.,:;!?()]$/.test(ch)) {
      const cp = ch.codePointAt(0).toString(16).toUpperCase().padStart(4, '0');
      out.push(`${JSON.stringify(ch)}(U+${cp})`);
      if (out.length >= maxCount) break;
    }
  }
  return out.join(', ');
}

function idOfRecord(x) {
  if (!x || typeof x !== 'object') return undefined;
  for (const k of ['id', 'utId', 'recordId', 'fileName', 'filename', 'gretilFile', 'shelfmark', 'msId', 'bid', 'uid']) {
    if (typeof x[k] === 'string') return x[k];
  }
  return undefined;
}

export function checkLosslessArrayParity(jsonVal, tsVal, contentKeys = DEFAULT_LOSSLESS_CONTENT_KEYS, label = '$') {
  const keySet = contentKeys instanceof Set ? contentKeys : new Set(contentKeys || DEFAULT_LOSSLESS_CONTENT_KEYS);
  const issues = [];

  function walk(json, ts, p) {
    if (Array.isArray(json) && Array.isArray(ts)) {
      const key = p.split('.').pop().replace(/\[.*$/, '');
      if (keySet.has(key) && ts.length > 0 && ts.length < json.length) {
        issues.push(`${p}: TS length ${ts.length} < JSON length ${json.length}`);
      } else if (keySet.has(key) && json.length > 0 && ts.length === 0) {
        issues.push(`${p}: TS array empty (0) while JSON has ${json.length} items`);
      }
      const byId = new Map();
      for (const j of json) {
        const id = idOfRecord(j);
        if (id !== undefined) byId.set(id, j);
      }
      for (let i = 0; i < ts.length; i++) {
        const t = ts[i];
        const id = idOfRecord(t);
        const j = id !== undefined && byId.has(id) ? byId.get(id) : json[i];
        walk(j, t, `${p}[${id ?? i}]`);
      }
      return;
    }
    if (json && ts && typeof json === 'object' && typeof ts === 'object') {
      const visitedKeys = new Set();
      for (const k of Object.keys(ts)) {
        visitedKeys.add(k);
        walk(json[k], ts[k], `${p}.${k}`);
      }
      for (const k of Object.keys(json)) {
        if (visitedKeys.has(k)) continue;
        if (keySet.has(k) && Array.isArray(json[k]) && json[k].length > 0) {
          issues.push(`${p}.${k}: TS missing array while JSON has ${json[k].length} items`);
        }
      }
    }
  }

  walk(jsonVal, tsVal, label);
  return issues;
}

export function sampleDeterministically(items, count) {
  if (!Array.isArray(items) || items.length === 0) return [];
  if (items.length <= count) return items.slice();
  const out = [];
  const step = (items.length - 1) / Math.max(1, count - 1);
  const used = new Set();
  for (let i = 0; i < count; i++) {
    const idx = Math.min(items.length - 1, Math.round(i * step));
    if (!used.has(idx)) {
      used.add(idx);
      out.push(items[idx]);
    }
  }
  return out;
}

export function hasRecordOrMapKey(obj, key) {
  if (!obj || typeof obj !== 'object') return false;
  if (obj instanceof Map) return obj.has(key);
  return Object.prototype.hasOwnProperty.call(obj, key);
}

export function getRecordOrMapValue(obj, key) {
  if (!obj || typeof obj !== 'object') return undefined;
  if (obj instanceof Map) return obj.get(key);
  return Object.prototype.hasOwnProperty.call(obj, key) ? obj[key] : undefined;
}

export function createCleanCbetaProbeEntry(cbetaId, titleZh) {
  return {
    id: `canon-scripture-${cbetaId}`,
    categoryId: 'cbeta-canon',
    titleZh,
    titleSanskritIast: '',
    titleDevanagari: '',
    deityZh: '',
    sutraSourceZh: `${titleZh} (${cbetaId})`,
    taishoNo: cbetaId,
    translatorZh: '',
    meritsAndSummaryZh: '',
    recitationTipsZh: '',
    provenance: {
      sourceType: 'CBETA-XML-P5',
      cbetaId,
      editionCitation: '',
      cbetaRawXmlUrl: '',
      cbetaOnlineUrl: '',
      databaseBadgeZh: '',
      rawSnippet: '',
    },
    verses: [],
  };
}

// ---------------------------------------------------------------------------
// E2EContext Factory (Memoized per projectRoot)
// ---------------------------------------------------------------------------

const contextCache = new Map();

export function createE2EContext(options = {}) {
  const projectRoot = resolveProjectRoot(options.projectRoot);
  if (!fs.existsSync(projectRoot) || !fs.statSync(projectRoot).isDirectory()) {
    throw new Error(`Invalid projectRoot: directory does not exist: ${projectRoot}`);
  }
  if (!options.fresh && contextCache.has(projectRoot)) {
    return contextCache.get(projectRoot);
  }

  const isExternalRoot = projectRoot !== REPO_ROOT;
  const targetModuleCache = new Map();
  const engineModuleCache = new Map();
  const jsonCache = new Map();
  const textCache = new Map();
  const shardEntriesCache = new Map();
  let manifestMemo = null;
  let allEntriesRawMemo = null;
  let allEntriesHydratedMemo = null;
  let builtinCorpusMemo = null;
  let proxyAllowlistMemo = null;
  let reactRuntimeMemo = null;
  let ttsCheckMemo = new Map();
  let ragCheckMemo = new Map();
  const effFieldsCache = new WeakMap();
  let provModMemo = null;

  function resolvePath(relPath) {
    return path.isAbsolute(relPath) ? relPath : path.join(projectRoot, relPath);
  }

  function exists(relPath) {
    return fs.existsSync(resolvePath(relPath));
  }

  function statBytes(relPath) {
    return fs.statSync(resolvePath(relPath)).size;
  }

  function readText(relPath) {
    const abs = resolvePath(relPath);
    if (textCache.has(abs)) {
      return textCache.get(abs);
    }
    const content = fs.readFileSync(abs, 'utf8');
    // Avoid pinning multi-megabyte generated TS/JSON text blobs in memory across full-suite runs
    if (content.length <= 512 * 1024) {
      textCache.set(abs, content);
    }
    return content;
  }

  function readJson(relPath) {
    const abs = resolvePath(relPath);
    if (jsonCache.has(abs)) {
      return jsonCache.get(abs);
    }
    const raw = fs.readFileSync(abs, 'utf8');
    const parsed = JSON.parse(raw);
    if (raw.length <= 2 * 1024 * 1024) {
      jsonCache.set(abs, parsed);
    }
    return parsed;
  }

  function readGzipJson(relPath) {
    const abs = resolvePath(relPath);
    const buf = fs.readFileSync(abs);
    const raw = zlib.gunzipSync(buf);
    return {
      rawBytes: raw.length,
      gzBytes: buf.length,
      data: JSON.parse(raw.toString('utf8')),
    };
  }

  function walkFiles(relDir, predicate = null) {
    const rootDir = resolvePath(relDir);
    if (!fs.existsSync(rootDir)) return [];
    let rootStat;
    try {
      rootStat = fs.statSync(rootDir);
    } catch {
      return [];
    }
    if (!rootStat.isDirectory()) return [];

    const results = [];
    const visitedDirs = new Set();
    try {
      visitedDirs.add(fs.realpathSync(rootDir));
    } catch {
      visitedDirs.add(path.resolve(rootDir));
    }
    const stack = [rootDir];
    while (stack.length > 0) {
      const dir = stack.pop();
      const entries = fs.readdirSync(dir, { withFileTypes: true });
      entries.sort((a, b) => a.name.localeCompare(b.name));
      for (const ent of entries) {
        const abs = path.join(dir, ent.name);
        let isDir = ent.isDirectory();
        let isFile = ent.isFile();
        if (ent.isSymbolicLink()) {
          try {
            const st = fs.statSync(abs);
            isDir = st.isDirectory();
            isFile = st.isFile();
          } catch {
            // Dangling/broken symlink — skip safely without hiding valid entries
            continue;
          }
        }
        if (isDir) {
          let realSub;
          try {
            realSub = fs.realpathSync(abs);
          } catch {
            continue;
          }
          if (!visitedDirs.has(realSub)) {
            visitedDirs.add(realSub);
            stack.push(abs);
          }
        } else if (isFile) {
          const rel = path.relative(projectRoot, abs).split(path.sep).join('/');
          if (!predicate || predicate(rel, abs)) {
            results.push(rel);
          }
        }
      }
    }
    results.sort();
    return results;
  }

  async function importSequential(absPath, cacheMap) {
    if (cacheMap.has(absPath)) return cacheMap.get(absPath);
    await ensureTsxRegistered();
    // Under Vitest, pass absolute path directly so Vite's SSR transformer handles .ts/.tsx;
    // under pure Node ESM + tsx, pass file:// URL so each projectRoot gets a distinct cache key.
    const specifier = process.env.VITEST ? absPath : pathToFileURL(absPath).href;
    const mod = await import(/* @vite-ignore */ specifier);
    cacheMap.set(absPath, mod);
    return mod;
  }

  /**
   * STRICT target loader: ALWAYS resolves against `ctx.projectRoot`.
   * Fails loudly if missing or broken — NEVER falls back to REPO_ROOT!
   */
  async function loadTargetModule(relPath) {
    const abs = resolvePath(relPath);
    if (!fs.existsSync(abs)) {
      throw new Error(`Target module missing in projectRoot (${projectRoot}): ${relPath}`);
    }
    return importSequential(abs, targetModuleCache);
  }

  /**
   * Pure verifier-engine loader: loads from `ctx.projectRoot` when present;
   * falls back to `REPO_ROOT` ONLY if `ctx.isExternalRoot` and `relPath` was
   * intentionally omitted in a lightweight data-only tamper fixture.
   */
  async function loadEngineModule(relPath) {
    const targetAbs = resolvePath(relPath);
    if (fs.existsSync(targetAbs)) {
      return importSequential(targetAbs, engineModuleCache);
    }
    if (isExternalRoot) {
      const repoAbs = path.join(REPO_ROOT, relPath);
      if (fs.existsSync(repoAbs)) {
        return importSequential(repoAbs, engineModuleCache);
      }
    }
    throw new Error(`Engine module not found: ${relPath}`);
  }

  function loadManifest() {
    if (!manifestMemo) {
      manifestMemo = readJson('public/corpus/manifest.json');
    }
    return manifestMemo;
  }

  function loadShardEntries(fileName) {
    if (!shardEntriesCache.has(fileName)) {
      const rel = `public/corpus/${fileName}`;
      if (exists(rel)) {
        shardEntriesCache.set(fileName, readJson(rel));
      } else if (exists(`${rel}.gz`)) {
        shardEntriesCache.set(fileName, readGzipJson(`${rel}.gz`).data);
      } else {
        throw new Error(`Corpus shard missing on disk: ${rel} (and ${rel}.gz)`);
      }
    }
    return shardEntriesCache.get(fileName);
  }

  /**
   * Reads ALL compiled entry shards listed in `public/corpus/manifest.json`.
   * Supports manifest v2.0.0 (`manifest.entryShards[]`) and legacy v1.2.0 (`shards.{curated,global12db,gretil}`).
   */
  async function loadAllEntryShards({ hydrateWords = false } = {}) {
    if (!allEntriesRawMemo) {
      const manifest = loadManifest();
      const shardFiles = [];
      if (Array.isArray(manifest.entryShards) && manifest.entryShards.length > 0) {
        for (const s of manifest.entryShards) {
          shardFiles.push(s.file);
        }
      } else {
        const legacy = manifest.shards || {};
        for (const key of ['curated', 'global12db', 'gretil']) {
          if (legacy[key]?.file) shardFiles.push(legacy[key].file);
        }
      }
      const combined = [];
      for (const f of shardFiles) {
        const arr = loadShardEntries(f);
        if (!Array.isArray(arr)) {
          throw new Error(`Shard ${f} did not parse as an array`);
        }
        for (let i = 0; i < arr.length; i++) {
          combined.push(arr[i]);
        }
      }
      allEntriesRawMemo = combined;
    }

    if (!hydrateWords) return allEntriesRawMemo;

    if (!allEntriesHydratedMemo) {
      const { attachLazyWordsToEntries } = await loadEngineModule('src/data/firstScreenCorpus.ts');
      // Clone shallowly so hydrated lazy-word getters never mutate raw memo
      allEntriesHydratedMemo = attachLazyWordsToEntries(
        allEntriesRawMemo.map((e) => ({
          ...e,
          verses: Array.isArray(e.verses) ? e.verses.map((v) => ({ ...v })) : [],
        }))
      );
    }
    return allEntriesHydratedMemo;
  }

  /**
   * Lazy memoized loader for `BUILTIN_DHARANI_CORPUS` from `src/data/index.ts`.
   * Only invoke in tests explicitly asserting runtime BUILTIN_DHARANI_CORPUS parity.
   */
  async function loadBuiltinCorpus() {
    if (!builtinCorpusMemo) {
      const mod = await loadTargetModule('src/data/index.ts');
      builtinCorpusMemo = mod.BUILTIN_DHARANI_CORPUS;
    }
    return builtinCorpusMemo;
  }

  function parseProxyAllowlists() {
    if (!proxyAllowlistMemo) {
      const viteSrc = readText('vite.config.ts');
      const cfSrc = readText('functions/source-proxy/[[path]].js');
      const viteHosts = parseHostSetFromSource(viteSrc, 'ALLOWED_SOURCE_PROXY_HOSTS');
      const cfHosts = parseHostSetFromSource(cfSrc, 'ALLOWED_HOSTS');
      const viteSet = new Set(viteHosts);
      const cfSet = new Set(cfHosts);
      const onlyInVite = [...viteSet].filter((h) => !cfSet.has(h)).sort();
      const onlyInCf = [...cfSet].filter((h) => !viteSet.has(h)).sort();
      proxyAllowlistMemo = {
        viteHosts,
        cfHosts,
        viteSet,
        cfSet,
        onlyInVite,
        onlyInCf,
        identical: onlyInVite.length === 0 && onlyInCf.length === 0,
      };
    }
    return proxyAllowlistMemo;
  }

  async function renderComponentStatic(Component, props = {}) {
    if (!reactRuntimeMemo) {
      const ReactMod = await import('react');
      const ServerMod = await import('react-dom/server');
      reactRuntimeMemo = {
        React: ReactMod.default || ReactMod,
        renderToStaticMarkup: ServerMod.renderToStaticMarkup || ServerMod.default?.renderToStaticMarkup,
      };
    }
    const { React, renderToStaticMarkup } = reactRuntimeMemo;
    return renderToStaticMarkup(React.createElement(Component, props));
  }

  async function resolveEffectiveVerseFieldsCached(verse) {
    if (effFieldsCache.has(verse)) return effFieldsCache.get(verse);
    if (!provModMemo) {
      provModMemo = await loadEngineModule('src/core/provenance/fieldProvenance.ts');
    }
    const eff = provModMemo.resolveEffectiveVerseFields(verse, false);
    effFieldsCache.set(verse, eff);
    return eff;
  }

  /**
   * 100% offline Python check of `backend/tts_server.py`.
   * Pins `PUBLIC_CORPUS_DIR` strictly to `ctx.projectRoot/public/corpus`.
   * If optional audio dependency `numpy` is absent in the headless test environment,
   * stubs ONLY the unused audio-synthesis module `backend.sanskrit_tts_engine` while
   * executing the real unmodified `backend/tts_server.py` corpus loader & search API.
   */
  function runOfflineTtsCorpusCheck(queries = ['usnisavijaya']) {
    const cacheKey = JSON.stringify(queries);
    if (ttsCheckMemo.has(cacheKey)) {
      return ttsCheckMemo.get(cacheKey);
    }
    const ttsPath = resolvePath('backend/tts_server.py');
    if (!fs.existsSync(ttsPath)) {
      throw new Error(`Missing backend/tts_server.py in ${projectRoot}`);
    }
    const pyScript = `
import importlib.util, json, sys, types
from pathlib import Path

root = Path(sys.argv[1])
queries = json.loads(sys.argv[2])
sys.path.insert(0, str(root))

try:
    import numpy  # noqa: F401
except ModuleNotFoundError:
    # Headless test VM lacks optional audio dep numpy; shim ONLY unused TTS audio symbols
    # so the real backend/tts_server.py corpus loader & search API execute unmodified.
    pkg = types.ModuleType("backend")
    pkg.__path__ = [str(root / "backend")]
    sys.modules.setdefault("backend", pkg)
    shim = types.ModuleType("backend.sanskrit_tts_engine")
    shim.CONS_SET = set()
    shim.MOD_SET = set()
    shim.STANDALONE_SVARAS = set()
    shim.SYLLABLE_OVERRIDES = {}
    shim.TARGET_SAMPLE_RATE = 48000
    shim.VOWEL_SET = set()
    shim.get_tts_engine = lambda *a, **kw: None
    shim.input_to_slp1 = lambda s: s
    shim.resolve_slp1_or_iast_to_slp1 = lambda s: s
    sys.modules["backend.sanskrit_tts_engine"] = shim

spec = importlib.util.spec_from_file_location("sdk_e2e_tts_server", str(root / "backend" / "tts_server.py"))
mod = importlib.util.module_from_spec(spec)
spec.loader.exec_module(mod)

mod.PUBLIC_CORPUS_DIR = root / "public" / "corpus"
mod._CORPUS_INDEX_CACHE = None
cache = mod._get_corpus_index_cache()
entries_by_id = cache.get("entries_by_id", {})
search_idx = cache.get("search_idx", {})

db_counts = {}
prefix_samples = {}
for eid, entry in entries_by_id.items():
    db_id = (entry.get("provenance") or {}).get("databaseId") or entry.get("categoryId") or "unknown"
    db_counts[db_id] = db_counts.get(db_id, 0) + 1
    pfx = eid.split("-")[0]
    if pfx not in prefix_samples:
        prefix_samples[pfx] = eid

query_hits = {}
for q in queries:
    resp = mod.search_corpus_api(q=q, limit=10)
    payload = json.loads(resp.body.decode("utf-8"))
    query_hits[q] = {
        "total": payload.get("total", len(payload.get("results", []))),
        "ids": [r.get("id") for r in payload.get("results", [])],
    }

src_text = (root / "backend" / "tts_server.py").read_text(encoding="utf-8")
print(json.dumps({
    "entriesCount": len(entries_by_id),
    "searchIndexEntriesCount": len(search_idx.get("entries", [])) if isinstance(search_idx, dict) else 0,
    "taishoCount": len(cache.get("taisho_list", [])),
    "dbCounts": db_counts,
    "prefixSamples": prefix_samples,
    "queryHits": query_hits,
    "usesManifestEntryShards": ("manifest.json" in src_text and "entryShards" in src_text),
    "supportsGzipFallback": ("gzip" in src_text and ".gz" in src_text),
}))
`;
    const pyTimeoutMs = Number(process.env.E2E_PYTHON_TIMEOUT_MS || 90_000);
    const stdout = execFileSync('python3', ['-c', pyScript, projectRoot, JSON.stringify(queries)], {
      cwd: projectRoot,
      encoding: 'utf8',
      timeout: pyTimeoutMs,
      maxBuffer: 8 * 1024 * 1024,
      env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1' },
    });
    const lines = stdout.trim().split('\n');
    const parsed = JSON.parse(lines[lines.length - 1]);
    ttsCheckMemo.set(cacheKey, parsed);
    return parsed;
  }

  /**
   * 100% offline Python check of `hf-buddhist-qa-space/rag_corpus.py`.
   * Pre-seeds an isolated temp `SARVA_QA_CACHE_DIR` strictly from `ctx.projectRoot/public/corpus`
   * and sets `SARVA_CORPUS_CDN_BASE=http://127.0.0.1:1` so live network is impossible.
   */
  function runOfflineRagCorpusCheck(queries = ['Uṣṇīṣavijayā']) {
    const cacheKey = JSON.stringify(queries);
    if (ragCheckMemo.has(cacheKey)) {
      return ragCheckMemo.get(cacheKey);
    }
    const ragPath = resolvePath('hf-buddhist-qa-space/rag_corpus.py');
    if (!fs.existsSync(ragPath)) {
      throw new Error(`Missing hf-buddhist-qa-space/rag_corpus.py in ${projectRoot}`);
    }
    const tmpCache = fs.mkdtempSync(path.join(os.tmpdir(), 'sdk-e2e-rag-cache-'));
    try {
      const corpusDir = resolvePath('public/corpus');
      if (fs.existsSync(corpusDir)) {
        const names = fs.readdirSync(corpusDir).sort();
        // Pass 1: symlink every exact file first (plain .json always wins over .json.gz alias)
        for (const name of names) {
          const srcFile = path.join(corpusDir, name);
          if (!fs.statSync(srcFile).isFile()) continue;
          // Zero-copy read-only symlink avoids duplicating 100+ MB of shards into tmpfs/RAM
          const exactDst = path.join(tmpCache, `corpus__${name}`);
          if (!fs.existsSync(exactDst)) {
            fs.symlinkSync(srcFile, exactDst);
          }
        }
        // Pass 2: for *.json.gz, alias corpus__*.json ONLY when plain .json is absent
        for (const name of names) {
          if (!name.endsWith('.json.gz')) continue;
          const srcFile = path.join(corpusDir, name);
          if (!fs.statSync(srcFile).isFile()) continue;
          const plainName = name.slice(0, -3);
          const plainDst = path.join(tmpCache, `corpus__${plainName}`);
          if (!fs.existsSync(plainDst)) {
            fs.symlinkSync(srcFile, plainDst);
          }
        }
      }
      const canonCatalog = resolvePath('public/canon/catalog.json.gz');
      if (fs.existsSync(canonCatalog)) {
        fs.symlinkSync(canonCatalog, path.join(tmpCache, 'canon__catalog.json.gz'));
      }

      const pyScript = `
import importlib.util, json, os, sys
from pathlib import Path

root = Path(sys.argv[1])
queries = json.loads(sys.argv[2])
spec = importlib.util.spec_from_file_location("sdk_e2e_rag_corpus", str(root / "hf-buddhist-qa-space" / "rag_corpus.py"))
mod = importlib.util.module_from_spec(spec)
spec.loader.exec_module(mod)

idx = mod.ServerCorpusRagIndex()
idx.ensure_loaded()
st = idx.stats()

query_results = {}
for q in queries:
    hits = idx.retrieve(q, top_k=8)
    query_results[q] = [
        {
            "id": h.get("id"),
            "title": h.get("title") or h.get("titleZh") or "",
            "source": h.get("source") or h.get("databaseBadge") or "",
            "score": h.get("score"),
        }
        for h in hits
    ]

src_text = (root / "hf-buddhist-qa-space" / "rag_corpus.py").read_text(encoding="utf-8")
print(json.dumps({
    "stats": st,
    "queryResults": query_results,
    "usesManifestEntryShards": ("manifest.json" in src_text and "entryShards" in src_text),
}))
`;
      const pyTimeoutMs = Number(process.env.E2E_PYTHON_TIMEOUT_MS || 90_000);
      const stdout = execFileSync('python3', ['-c', pyScript, projectRoot, JSON.stringify(queries)], {
        cwd: projectRoot,
        encoding: 'utf8',
        timeout: pyTimeoutMs,
        maxBuffer: 8 * 1024 * 1024,
        env: {
          ...process.env,
          PYTHONDONTWRITEBYTECODE: '1',
          SARVA_QA_CACHE_DIR: tmpCache,
          SARVA_CORPUS_CDN_BASE: 'http://127.0.0.1:1',
        },
      });
      const lines = stdout.trim().split('\n');
      const parsed = JSON.parse(lines[lines.length - 1]);
      ragCheckMemo.set(cacheKey, parsed);
      return parsed;
    } finally {
      fs.rmSync(tmpCache, { recursive: true, force: true });
    }
  }

  const ctx = {
    projectRoot,
    repoRoot: REPO_ROOT,
    isExternalRoot,
    resolvePath,
    exists,
    statBytes,
    readText,
    readJson,
    readGzipJson,
    walkFiles,
    loadTargetModule,
    loadEngineModule,
    loadManifest,
    loadShardEntries,
    loadAllEntryShards,
    loadBuiltinCorpus,
    parseProxyAllowlists,
    renderComponentStatic,
    resolveEffectiveVerseFieldsCached,
    runOfflineTtsCorpusCheck,
    runOfflineRagCorpusCheck,
  };

  if (!options.fresh) {
    contextCache.set(projectRoot, ctx);
  }
  return ctx;
}
