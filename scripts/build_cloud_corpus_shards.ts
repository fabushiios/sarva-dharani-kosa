/**
 * scripts/build_cloud_corpus_shards.ts
 *
 * Bounded Cloud Corpus & Pre-built Search Index Compiler (Manifest v2.0.0):
 * - Preserves 100% of Curated, Global 12-DB (strictly DB1–DB12 = ~45.13 MiB < 50 MB GitHub limit),
 *   GRETIL, Tier 4 (DB13–DB16), Category V Deep Expansion (cat5-*), and Tier 5 (DB17–DB30) shards
 * - Auto-splits any entry shard > 35 MiB raw into `-a.json`, `-b.json`, ...
 * - Emits mobile-Chrome <= 12 MiB raw `.json.gz` sub-shards (`-p0.json.gz`, ...) for every large shard
 * - Hard-fails if any public/corpus/* file > 45 MiB (shard-12db.json > 47 MiB / 50 MB),
 *   any *-pN.json.gz decompresses > 12 MiB, search-index-v1.json > 35 MiB,
 *   or any public/data/** file >= 20 MiB (public/data/tier5/*.json >= 18 MiB)
 */
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import {
  BUILTIN_DHARANI_CORPUS,
  CORPUS_AUTHORITATIVE_STATS,
} from '../src/data/index';
import { TAISHO_MIKKYO_FILE_INDEX } from '../src/data/kosa-generated/taishoMikkyoIndex';
import { SANSKRIT_CORE_LEXICON } from '../src/data/generated/sanskritCoreLexicon';
import {
  classifyDharaniEntryKind,
  normalizeIndexedLiteralText,
  normalizeSearchText,
} from '../src/core/search/searchEngine';
import { exportEntryBaseClassificationForBuild } from '../src/core/catalog/smartDirectoryFacets';
import { isClassicalChineseOnlyEntry } from '../src/core/provenance/fieldProvenance';
import type {
  CatalogIndexV1Payload,
  CompactCatalogEntryRow,
} from '../src/core/corpus/catalogIndexTypes';
import { buildMeritsShards } from './build_merits_shards';
import {
  CANONICAL_DATABASE_IDS,
  UNIFIED_QUADRILINGUAL_GLOSSARY,
} from '../src/data/unifiedCorpusRegistry';
import { searchAllDatabases } from '../src/core/searchEngine';
import type { DharaniEntry, DharaniVerse } from '../src/types/kosaTypes';

const ROOT_DIR = process.cwd();
const OUT_CORPUS_DIR = path.join(ROOT_DIR, 'public', 'corpus');

const MIB = 1024 * 1024;
const RAW_SHARD_AUTO_SPLIT_MAX = 35 * MIB;
const MOBILE_PART_TARGET_BYTES = 10 * MIB; // strictly below 12 MiB hard ceiling
const MOBILE_PART_HARD_MAX = 12 * MIB;
const CORPUS_FILE_HARD_MAX = 45 * MIB;
const SHARD_12DB_HARD_MAX = 47 * MIB;
const SEARCH_INDEX_HARD_MAX = 35 * MIB;
const TIER5_DATA_HARD_MAX = 18 * MIB;
const PUBLIC_DATA_HARD_MAX = 20 * MIB;

const TIER4_DB_SET = new Set([
  'db13_jp_mikkyo_siddham',
  'db14_utokyo_skt',
  'db15_shingon_visiblemantra',
  'db16_sanskrit_tantra_ext',
]);

const TIER5_SANSKRIT_SET = new Set([
  'db17_sadhanamala',
  'db18_ngmcp',
  'db19_titus_cetom',
  'db20_sanskrit_lexicons',
  'db21_gandhari',
  'db22_sanskritdocuments',
]);

const TIER5_EASTASIA_SET = new Set([
  'db23_sat_iconography_hbg',
  'db24_jp_iiif_manuscripts',
  'db25_koryo_tripitaka',
]);

const TIER5_TIBETAN_SET = new Set([
  'db26_bdrc_openpecha',
  'db27_otdo_dunhuang',
  'db28_lotsawa_house',
]);

const TIER5_SILKROAD_PALI_SET = new Set([
  'db29_turfan_silkroad',
  'db30_suttacentral_paritta',
]);

interface EntryShardManifestRecord {
  id: string;
  file: string;
  gzFile: string;
  parts: string[];
  count: number;
  rawBytes: number;
  gzBytes: number;
}

function serializeVerse(v: DharaniVerse, includeWords: boolean): DharaniVerse {
  const wordsDesc = Object.getOwnPropertyDescriptor(v, 'words');
  const hasExplicitWords =
    includeWords &&
    wordsDesc &&
    'value' in wordsDesc &&
    Array.isArray(wordsDesc.value) &&
    wordsDesc.value.length > 0 &&
    v.fieldSources?.words !== 'derived-reference';

  const classicalDesc = Object.getOwnPropertyDescriptor(v, 'classicalTranslitZh');
  const hasClassicalValue = Boolean(
    classicalDesc && 'value' in classicalDesc && classicalDesc.value
  );
  const hasExplicitClassical =
    hasClassicalValue && v.fieldSources?.classicalTranslitZh !== 'derived-reference';

  const modernDesc = Object.getOwnPropertyDescriptor(v, 'modernPhoneticZh');
  const hasModernValue = Boolean(
    modernDesc && 'value' in modernDesc && modernDesc.value
  );
  const hasExplicitModern =
    hasModernValue && v.fieldSources?.modernPhoneticZh === 'db-original';

  const out: Record<string, unknown> = {
    id: v.id,
    index: v.index,
    iast: v.iast,
    meaningZh: v.meaningZh,
    meaningEn: v.meaningEn,
  };
  if (hasExplicitClassical) out.classicalTranslitZh = v.classicalTranslitZh;
  if (hasExplicitModern) out.modernPhoneticZh = v.modernPhoneticZh;
  if (v.tangNoteZh) out.tangNoteZh = v.tangNoteZh;
  if (hasExplicitWords) out.words = wordsDesc.value;
  if (v.fieldSources) {
    out.fieldSources =
      !hasExplicitWords && v.fieldSources.words === 'db-original'
        ? { ...v.fieldSources, words: 'derived-reference' }
        : v.fieldSources;
  }
  if (v.siddhamOriginal) out.siddhamOriginal = v.siddhamOriginal;
  if (v.devanagariOriginal) out.devanagariOriginal = v.devanagariOriginal;
  if (v.diplomaticOriginal) out.diplomaticOriginal = v.diplomaticOriginal;
  if (v.originalIastTokens && v.originalIastTokens.length > 0) {
    out.originalIastTokens = v.originalIastTokens;
  }
  if (v.originalSiddhamTokens && v.originalSiddhamTokens.length > 0) {
    out.originalSiddhamTokens = v.originalSiddhamTokens;
  }
  return out as unknown as DharaniVerse;
}

function serializeEntry(entry: DharaniEntry, includeWords: boolean): DharaniEntry {
  return {
    ...entry,
    verses: entry.verses.map((v) => serializeVerse(v, includeWords)),
  };
}

function writeJsonAndGzip(filePath: string, data: unknown): { rawBytes: number; gzBytes: number } {
  const jsonStr = JSON.stringify(data);
  return writeRawJsonStrAndGzip(filePath, jsonStr);
}

function writeRawJsonStrAndGzip(
  filePath: string,
  jsonStr: string
): { rawBytes: number; gzBytes: number } {
  const rawBuf = Buffer.from(jsonStr, 'utf8');
  const gzBuf = zlib.gzipSync(rawBuf, { level: 9 });
  fs.writeFileSync(filePath, rawBuf);
  fs.writeFileSync(`${filePath}.gz`, gzBuf);
  return { rawBytes: rawBuf.length, gzBytes: gzBuf.length };
}

function writeGzipOnly(gzFilePath: string, data: unknown): { rawBytes: number; gzBytes: number } {
  const jsonStr = JSON.stringify(data);
  const rawBuf = Buffer.from(jsonStr, 'utf8');
  const gzBuf = zlib.gzipSync(rawBuf, { level: 9 });
  fs.writeFileSync(gzFilePath, gzBuf);
  return { rawBytes: rawBuf.length, gzBytes: gzBuf.length };
}

function writeRawJsonStrGzipOnly(
  gzFilePath: string,
  jsonStr: string
): { rawBytes: number; gzBytes: number } {
  const rawBuf = Buffer.from(jsonStr, 'utf8');
  const gzBuf = zlib.gzipSync(rawBuf, { level: 9 });
  fs.writeFileSync(gzFilePath, gzBuf);
  return { rawBytes: rawBuf.length, gzBytes: gzBuf.length };
}

interface PackedItem {
  id: string;
  json: string;
}

/**
 * Packs pre-serialized entry JSON strings into chunks whose JSON array byte length never exceeds `maxBytes`.
 */
function packJsonStringsByBytes(items: PackedItem[], maxBytes: number): PackedItem[][] {
  const chunks: PackedItem[][] = [];
  let current: PackedItem[] = [];
  let currentBytes = 2; // "[]"

  for (const item of items) {
    const itemBytes = Buffer.byteLength(item.json, 'utf8');
    const addedBytes = current.length === 0 ? itemBytes : itemBytes + 1; // comma
    if (current.length > 0 && currentBytes + addedBytes > maxBytes) {
      chunks.push(current);
      current = [item];
      currentBytes = 2 + itemBytes;
    } else {
      current.push(item);
      currentBytes += addedBytes;
    }
  }
  if (current.length > 0) chunks.push(current);
  return chunks;
}

/**
 * Emits a bounded entry shard family:
 * - Auto-splits monolithic `.json` into `-a.json`, `-b.json`, ... if raw JSON exceeds `RAW_SHARD_AUTO_SPLIT_MAX` (35 MiB)
 * - Emits `<= 12 MiB` mobile `.json.gz` sub-shards (`-p0.json.gz`, `-p1.json.gz`, ...) whenever a shard exceeds 10 MiB (or `forceMobileParts`)
 * - Populates `entryShardFileMap` with each entry's smallest `.json.gz` shard file for on-demand hydration!
 */
function emitBoundedEntryShard(
  baseId: string,
  baseStem: string,
  entries: DharaniEntry[],
  entryShardFileMap: Map<string, string>,
  options: { allowSplit?: boolean; forceMobileParts?: boolean } = {}
): EntryShardManifestRecord[] {
  const allowSplit = options.allowSplit !== false;
  const items: PackedItem[] = entries.map((e) => ({ id: e.id, json: JSON.stringify(e) }));
  const totalBytes =
    2 +
    items.reduce((acc, s, idx) => acc + Buffer.byteLength(s.json, 'utf8') + (idx > 0 ? 1 : 0), 0);

  const shardChunks =
    allowSplit && totalBytes > RAW_SHARD_AUTO_SPLIT_MAX
      ? packJsonStringsByBytes(items, RAW_SHARD_AUTO_SPLIT_MAX)
      : [items];

  const out: EntryShardManifestRecord[] = [];
  const multi = shardChunks.length > 1;

  for (let i = 0; i < shardChunks.length; i++) {
    const chunkItems = shardChunks[i];
    const suffix = multi ? `-${String.fromCharCode(97 + i)}` : ''; // -a, -b, -c...
    const shardId = `${baseId}${suffix}`;
    const stem = `${baseStem}${suffix}`;
    const file = `${stem}.json`;
    const gzFile = `${stem}.json.gz`;
    const jsonStr = `[${chunkItems.map((x) => x.json).join(',')}]`;
    const { rawBytes, gzBytes } = writeRawJsonStrAndGzip(path.join(OUT_CORPUS_DIR, file), jsonStr);

    const parts: string[] = [];
    if (options.forceMobileParts || rawBytes > MOBILE_PART_TARGET_BYTES) {
      const mobileChunks = packJsonStringsByBytes(chunkItems, MOBILE_PART_TARGET_BYTES);
      for (let p = 0; p < mobileChunks.length; p++) {
        const partName = `${stem}-p${p}.json.gz`;
        const partJsonStr = `[${mobileChunks[p].map((x) => x.json).join(',')}]`;
        const res = writeRawJsonStrGzipOnly(path.join(OUT_CORPUS_DIR, partName), partJsonStr);
        if (res.rawBytes > MOBILE_PART_HARD_MAX) {
          throw new Error(
            `Mobile sub-shard ${partName} exceeded 12 MiB raw ceiling: ${(res.rawBytes / MIB).toFixed(2)} MiB`
          );
        }
        for (const item of mobileChunks[p]) {
          entryShardFileMap.set(item.id, partName);
        }
        parts.push(partName);
      }
    } else {
      for (const item of chunkItems) {
        entryShardFileMap.set(item.id, gzFile);
      }
    }

    out.push({
      id: shardId,
      file,
      gzFile,
      parts,
      count: chunkItems.length,
      rawBytes,
      gzBytes,
    });
  }

  return out;
}

function sliceCodePoints(text: string | undefined | null, maxCp: number): string {
  if (!text) return '';
  const arr = Array.from(text);
  if (arr.length <= maxCp) return text;
  return `${arr.slice(0, maxCp).join('')}…`;
}

function buildCatalogIndexV1(
  allEntries: DharaniEntry[],
  entryShardFileMap: Map<string, string>
): CatalogIndexV1Payload {
  const categories: string[] = [];
  const catMap = new Map<string, number>();
  const sourceTypes: string[] = [];
  const srcTypeMap = new Map<string, number>();
  const dbIds: string[] = [];
  const dbIdMap = new Map<string, number>();
  const badges: string[] = [];
  const badgeMap = new Map<string, number>();
  const translators: string[] = [];
  const transMap = new Map<string, number>();
  const sutraSources: string[] = [];
  const sutraSrcMap = new Map<string, number>();
  const deities: string[] = [];
  const deityMap = new Map<string, number>();
  const shardFiles: string[] = [];
  const shardFileMap = new Map<string, number>();
  const sutraRuleIds: string[] = [];
  const sutraRuleMap = new Map<string, number>();
  const familyRuleIds: string[] = [];
  const familyRuleMap = new Map<string, number>();
  const collectionTags: CatalogIndexV1Payload['tables']['collectionTags'] = [];
  const collectionTagMap = new Map<string, number>();
  const nativeWorks: CatalogIndexV1Payload['tables']['nativeWorks'] = [];
  const nativeWorkMap = new Map<string, number>();

  const intern = (arr: string[], map: Map<string, number>, val?: string): number => {
    if (!val) return -1;
    let idx = map.get(val);
    if (idx === undefined) {
      idx = arr.length;
      arr.push(val);
      map.set(val, idx);
    }
    return idx;
  };

  const rows: CompactCatalogEntryRow[] = new Array(allEntries.length);

  for (let i = 0; i < allEntries.length; i++) {
    const e = allEntries[i];
    const kind = classifyDharaniEntryKind(e);
    const ek: 0 | 1 | 2 = kind === 'dharani-sanskrit' ? 0 : kind === 'dharani-phonetic' ? 1 : 2;
    const chineseOnly = isClassicalChineseOnlyEntry(e);

    let contentChars = 0;
    const verseSearchPieces: string[] = [];
    let verseSearchLen = 0;
    for (let vi = 0; vi < e.verses.length; vi++) {
      const v = e.verses[vi];
      const classicalDesc = Object.getOwnPropertyDescriptor(v, 'classicalTranslitZh');
      const classicalStr =
        classicalDesc && 'value' in classicalDesc ? String(classicalDesc.value || '') : '';
      const primaryText = chineseOnly
        ? classicalStr.replace(/[（(][^）)]*[）)]|[｜|\s]/g, '')
        : (v.iast || v.diplomaticOriginal || classicalStr).replace(/\s+/g, '');
      contentChars += primaryText.length;

      if (verseSearchLen < 140) {
        const piece = chineseOnly ? classicalStr : `${v.iast || ''} ${classicalStr}`;
        const normP = normalizeIndexedLiteralText(piece);
        if (normP) {
          verseSearchPieces.push(normP);
          verseSearchLen += normP.length + 1;
        }
      }
    }

    const v0 = e.verses[0];
    let previewSnippet = '';
    if (kind === 'sutra-only' || !v0) {
      previewSnippet = sliceCodePoints(
        e.provenance.rawSnippet || e.sutraSourceZh || e.meritsAndSummaryZh,
        88
      );
    } else if (kind === 'dharani-phonetic') {
      const desc = Object.getOwnPropertyDescriptor(v0, 'classicalTranslitZh');
      const zh = desc && 'value' in desc ? String(desc.value || '') : e.provenance.rawSnippet || '';
      previewSnippet = sliceCodePoints(zh || e.sutraSourceZh, 88);
    } else {
      const desc = Object.getOwnPropertyDescriptor(v0, 'classicalTranslitZh');
      const zh = desc && 'value' in desc ? String(desc.value || '') : '';
      previewSnippet = zh
        ? `${sliceCodePoints(v0.iast, 60)} ｜ ${sliceCodePoints(zh, 40)}`
        : sliceCodePoints(v0.iast, 88);
    }

    const prov = e.provenance;
    const pTuple: CompactCatalogEntryRow['p'] = [
      Math.max(0, intern(sourceTypes, srcTypeMap, prov.sourceType || 'GLOBAL-12DB')),
      intern(dbIds, dbIdMap, prov.databaseId),
      intern(badges, badgeMap, prov.databaseBadgeZh),
      prov.cbetaId || undefined,
      prov.gretilFile || undefined,
      prov.cbetaInterlinearTokens && prov.cbetaInterlinearTokens.length > 0 ? 1 : undefined,
    ];
    while (pTuple.length > 3 && pTuple[pTuple.length - 1] === undefined) {
      pTuple.pop();
    }

    const lv = verseSearchPieces.join(' ').slice(0, 160).trim();
    const rawFc = exportEntryBaseClassificationForBuild(e);
    const internedFc: NonNullable<CompactCatalogEntryRow['fc']> = {};
    if (rawFc.s && rawFc.s.length > 0) {
      internedFc.s = rawFc.s.map((sid) => intern(sutraRuleIds, sutraRuleMap, sid));
    }
    if (rawFc.f && rawFc.f.length > 0) {
      internedFc.f = rawFc.f.map((fid) => intern(familyRuleIds, familyRuleMap, fid));
    }
    if (rawFc.c && rawFc.c.length > 0) {
      internedFc.c = rawFc.c.map((ct) => {
        const key = ct[0];
        let idx = collectionTagMap.get(key);
        if (idx === undefined) {
          idx = collectionTags.length;
          collectionTags.push(ct);
          collectionTagMap.set(key, idx);
        }
        return idx;
      });
    }
    if (rawFc.w) {
      const key = rawFc.w[0];
      let idx = nativeWorkMap.get(key);
      if (idx === undefined) {
        idx = nativeWorks.length;
        nativeWorks.push(rawFc.w);
        nativeWorkMap.set(key, idx);
      }
      internedFc.w = idx;
    }
    if (rawFc.k) internedFc.k = rawFc.k;
    const hasFc = Boolean(
      internedFc.s || internedFc.f || internedFc.c || internedFc.w !== undefined || internedFc.k
    );
    const shardFile = entryShardFileMap.get(e.id) || '';

    rows[i] = {
      i: e.id,
      t: e.titleZh,
      ...(e.titleSanskritIast ? { s: e.titleSanskritIast } : {}),
      ...(e.titleEnglish ? { e: e.titleEnglish } : {}),
      cat: Math.max(0, intern(categories, catMap, e.categoryId)),
      ...(e.taishoNo ? { no: e.taishoNo } : {}),
      tr: intern(translators, transMap, e.translatorZh),
      src: intern(sutraSources, sutraSrcMap, e.sutraSourceZh),
      de: intern(deities, deityMap, e.deityZh),
      ...(e.bijaIast ? { bj: e.bijaIast } : {}),
      p: pTuple,
      vc: e.verses.length,
      ek,
      cc: contentChars,
      sh: Math.max(0, intern(shardFiles, shardFileMap, shardFile || 'shard-gretil.json.gz')),
      ...(previewSnippet ? { sn: previewSnippet } : {}),
      ...(lv ? { lv } : {}),
      ...(hasFc ? { fc: internedFc } : {}),
    };
  }

  return {
    version: '1.0.0',
    generatedAt: new Date().toISOString(),
    totalEntries: allEntries.length,
    tables: {
      categories,
      sourceTypes,
      dbIds,
      badges,
      translators,
      sutraSources,
      deities,
      shardFiles,
      sutraRuleIds,
      familyRuleIds,
      collectionTags,
      nativeWorks,
    },
    entries: rows,
  };
}

function cleanStaleGeneratedShards() {
  if (!fs.existsSync(OUT_CORPUS_DIR)) return;
  for (const name of fs.readdirSync(OUT_CORPUS_DIR)) {
    if (
      /^shard-(?:curated|tier4|cat5-expansion|tier5-[a-z-]+)(?:-[a-z]|-p\d+)?\.json(?:\.gz)?$/.test(name) ||
      /^shard-12db-p\d+\.json\.gz$/.test(name)
    ) {
      fs.unlinkSync(path.join(OUT_CORPUS_DIR, name));
    }
  }
}

function buildCompactPrebuiltSearchIndex(
  entries: DharaniEntry[],
  maxVersesPerEntry: number,
  maxVerseCharsPerEntry: number
) {
  const prebuiltEntryIndex: Array<{
    id: string;
    t: string;
    d: string;
    m: string;
    v: string[];
  }> = [];

  for (const entry of entries) {
    const normTitle = normalizeSearchText(
      `${entry.titleZh} ${entry.titleSanskritIast} ${entry.titleEnglish}`
    );
    const normDbAndNo = normalizeSearchText(
      `${entry.taishoNo} ${entry.provenance.cbetaId || ''} ${entry.provenance.gretilFile || ''} ${entry.provenance.databaseId || ''} ${entry.provenance.databaseBadgeZh || ''}`
    );
    const normDeity = normalizeSearchText(
      `${entry.deityZh} ${entry.translatorZh} ${entry.sutraSourceZh} ${entry.meritsAndSummaryZh.slice(0, 260)}`
    );

    const normVerses: string[] = [];
    const seenVerseNorm = new Set<string>();
    let verseCharsUsed = 0;
    const maxV = Math.min(entry.verses.length, maxVersesPerEntry);

    for (let i = 0; i < maxV; i++) {
      const v = entry.verses[i];
      const classicalDesc = Object.getOwnPropertyDescriptor(v, 'classicalTranslitZh');
      const classicalStr =
        classicalDesc && 'value' in classicalDesc ? String(classicalDesc.value || '') : '';
      const modernDesc = Object.getOwnPropertyDescriptor(v, 'modernPhoneticZh');
      const modernStr =
        modernDesc && 'value' in modernDesc ? String(modernDesc.value || '') : '';
      const norm = normalizeSearchText(`${v.iast} ${classicalStr} ${modernStr}`);
      if (!norm || seenVerseNorm.has(norm)) continue;
      if (verseCharsUsed + norm.length > maxVerseCharsPerEntry && normVerses.length >= 1) {
        break;
      }
      seenVerseNorm.add(norm);
      normVerses.push(norm);
      verseCharsUsed += norm.length;
    }

    prebuiltEntryIndex.push({
      id: entry.id,
      t: normTitle,
      d: normDbAndNo,
      m: normDeity,
      v: normVerses,
    });
  }

  return prebuiltEntryIndex;
}

function walkFilesRecursive(dir: string): string[] {
  const results: string[] = [];
  if (!fs.existsSync(dir)) return results;
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, ent.name);
    if (ent.isDirectory()) {
      results.push(...walkFilesRecursive(full));
    } else if (ent.isFile()) {
      results.push(full);
    }
  }
  return results;
}

function verifyHardFileSizeGuards() {
  for (const name of fs.readdirSync(OUT_CORPUS_DIR)) {
    const full = path.join(OUT_CORPUS_DIR, name);
    if (!fs.statSync(full).isFile()) continue;
    const size = fs.statSync(full).size;
    if (name === 'shard-12db.json') {
      if (size > SHARD_12DB_HARD_MAX || size >= 50_000_000) {
        throw new Error(
          `HARD FAIL: public/corpus/shard-12db.json is ${(size / MIB).toFixed(2)} MiB (> 47 MiB / 50 MB GitHub warning)`
        );
      }
    } else if (name === 'search-index-v1.json') {
      if (size > SEARCH_INDEX_HARD_MAX) {
        throw new Error(
          `HARD FAIL: public/corpus/search-index-v1.json is ${(size / MIB).toFixed(2)} MiB (> 35 MiB ceiling)`
        );
      }
    } else if (size > CORPUS_FILE_HARD_MAX) {
      throw new Error(
        `HARD FAIL: public/corpus/${name} is ${(size / MIB).toFixed(2)} MiB (> 45 MiB hard limit)`
      );
    }
  }

  const publicDataDir = path.join(ROOT_DIR, 'public', 'data');
  for (const full of walkFilesRecursive(publicDataDir)) {
    const rel = path.relative(ROOT_DIR, full);
    const size = fs.statSync(full).size;
    if (rel.startsWith(path.join('public', 'data', 'tier5')) && rel.endsWith('.json') && size >= TIER5_DATA_HARD_MAX) {
      throw new Error(`HARD FAIL: ${rel} is ${(size / MIB).toFixed(2)} MiB (>= 18 MiB Tier 5 limit)`);
    }
    if (size >= PUBLIC_DATA_HARD_MAX) {
      throw new Error(`HARD FAIL: ${rel} is ${(size / MIB).toFixed(2)} MiB (>= 20 MiB Cloudflare limit)`);
    }
  }
}

function main() {
  fs.mkdirSync(OUT_CORPUS_DIR, { recursive: true });
  cleanStaleGeneratedShards();

  console.log(`[1/5] Partitioning ${BUILTIN_DHARANI_CORPUS.length} authoritative entries across bounded shards...`);

  const gretilEntries: DharaniEntry[] = [];
  const global12DbEntries: DharaniEntry[] = [];
  const tier4Entries: DharaniEntry[] = [];
  const cat5Entries: DharaniEntry[] = [];
  const tier5SanskritEntries: DharaniEntry[] = [];
  const tier5EastAsiaEntries: DharaniEntry[] = [];
  const tier5TibetanEntries: DharaniEntry[] = [];
  const tier5SilkRoadPaliEntries: DharaniEntry[] = [];

  for (const entry of BUILTIN_DHARANI_CORPUS) {
    const dbId = entry.provenance.databaseId || '';
    if (entry.id.startsWith('cat5-')) {
      cat5Entries.push(serializeEntry(entry, false));
    } else if (TIER5_SANSKRIT_SET.has(dbId)) {
      tier5SanskritEntries.push(serializeEntry(entry, false));
    } else if (TIER5_EASTASIA_SET.has(dbId)) {
      tier5EastAsiaEntries.push(serializeEntry(entry, false));
    } else if (TIER5_TIBETAN_SET.has(dbId)) {
      tier5TibetanEntries.push(serializeEntry(entry, false));
    } else if (TIER5_SILKROAD_PALI_SET.has(dbId)) {
      tier5SilkRoadPaliEntries.push(serializeEntry(entry, false));
    } else if (TIER4_DB_SET.has(dbId)) {
      tier4Entries.push(serializeEntry(entry, false));
    } else if (entry.provenance.sourceType === 'GLOBAL-12DB' || dbId) {
      global12DbEntries.push(serializeEntry(entry, false));
    } else if (entry.categoryId === 'gretil-canonical' || entry.id.startsWith('gretil-')) {
      gretilEntries.push(serializeEntry(entry, false));
    } else {
      throw new Error(
        `Unattributed non-database entry found in BUILTIN_DHARANI_CORPUS: ${entry.id}`
      );
    }
  }

  const totalPartitioned =
    gretilEntries.length +
    global12DbEntries.length +
    tier4Entries.length +
    cat5Entries.length +
    tier5SanskritEntries.length +
    tier5EastAsiaEntries.length +
    tier5TibetanEntries.length +
    tier5SilkRoadPaliEntries.length;

  if (totalPartitioned !== BUILTIN_DHARANI_CORPUS.length) {
    throw new Error(
      `Partition mismatch: ${totalPartitioned} !== ${BUILTIN_DHARANI_CORPUS.length}`
    );
  }

  console.log(
    `  -> gretil=${gretilEntries.length}, 12db=${global12DbEntries.length}, tier4=${tier4Entries.length}, cat5=${cat5Entries.length}, t5-skt=${tier5SanskritEntries.length}, t5-ea=${tier5EastAsiaEntries.length}, t5-tib=${tier5TibetanEntries.length}, t5-srp=${tier5SilkRoadPaliEntries.length}`
  );

  console.log('[2/5] Pre-computing normalized multi-script search index (bounded <= 35 MiB)...');

  const taishoFullTextPath = path.resolve('data/raw/taisho/dharani-fulltext.json');
  const taishoFullText: Record<string, string> = fs.existsSync(taishoFullTextPath)
    ? JSON.parse(fs.readFileSync(taishoFullTextPath, 'utf8'))
    : {};
  const taishoCompactIndex = TAISHO_MIKKYO_FILE_INDEX.map((ts) => ({
    ...ts,
    normHay: normalizeSearchText(
      `${ts.id} ${ts.titleZh} ${ts.titleTrad} ${ts.translator} ${(ts.blockTitles || []).join(' ')} ${taishoFullText[ts.id] || ts.sampleDharanis.join(' ')}`
    ),
  }));

  const PROBE_SEEDS = ['', 'a', 'i', 'u', 'e', 'o', 'T', '1', '经', '咒'];
  const seenSpecializedKeys = new Set<string>();
  const specialized12DbRecords: Array<{
    id: string;
    dbId: string;
    databaseNumber: number;
    title: string;
    subtitle: string;
    sanskritIast?: string;
    chineseText?: string;
    tibetanText?: string;
    snippet: string;
    canonicalRefs?: string[];
    normHay: string;
  }> = [];

  for (const dbId of CANONICAL_DATABASE_IDS) {
    for (const seed of PROBE_SEEDS) {
      const hits = searchAllDatabases(seed, { dbId, limit: 500 });
      for (const h of hits) {
        const uniq = `${h.dbId}:${h.id}`;
        if (seenSpecializedKeys.has(uniq)) continue;
        seenSpecializedKeys.add(uniq);
        specialized12DbRecords.push({
          id: h.id,
          dbId: h.dbId,
          databaseNumber: h.databaseNumber,
          title: h.title,
          subtitle: h.subtitle,
          sanskritIast: h.sanskritIast,
          chineseText: h.chineseText,
          tibetanText: h.tibetanText,
          snippet: h.snippet,
          canonicalRefs: h.canonicalRefs,
          normHay: normalizeSearchText(
            `${h.id} ${h.title} ${h.subtitle} ${h.sanskritIast || ''} ${h.chineseText || ''} ${h.tibetanText || ''} ${h.snippet} ${(h.canonicalRefs || []).join(' ')}`
          ),
        });
      }
    }
  }

  let prebuiltEntryIndex = buildCompactPrebuiltSearchIndex(BUILTIN_DHARANI_CORPUS, 16, 1200);
  let searchPayload = {
    version: '2.0.0',
    entries: prebuiltEntryIndex,
    specialized12DbRecords,
    quadrilingualGlossary: UNIFIED_QUADRILINGUAL_GLOSSARY,
  };
  let searchJsonStr = JSON.stringify(searchPayload);
  if (Buffer.byteLength(searchJsonStr, 'utf8') > 33 * MIB) {
    prebuiltEntryIndex = buildCompactPrebuiltSearchIndex(BUILTIN_DHARANI_CORPUS, 6, 480);
    searchPayload = {
      version: '2.0.0',
      entries: prebuiltEntryIndex,
      specialized12DbRecords,
      quadrilingualGlossary: UNIFIED_QUADRILINGUAL_GLOSSARY,
    };
    searchJsonStr = JSON.stringify(searchPayload);
  }
  if (Buffer.byteLength(searchJsonStr, 'utf8') > 34 * MIB) {
    prebuiltEntryIndex = buildCompactPrebuiltSearchIndex(BUILTIN_DHARANI_CORPUS, 2, 180);
    searchPayload = {
      version: '2.0.0',
      entries: prebuiltEntryIndex,
      specialized12DbRecords,
      quadrilingualGlossary: UNIFIED_QUADRILINGUAL_GLOSSARY,
    };
    searchJsonStr = JSON.stringify(searchPayload);
  }

  console.log('[3/5] Writing bounded cloud shards (.json, .json.gz, and <=12 MiB mobile sub-shards)...');
  const entryShardFileMap = new Map<string, string>();
  const entryShards: EntryShardManifestRecord[] = [
    ...emitBoundedEntryShard('gretil', 'shard-gretil', gretilEntries, entryShardFileMap, {
      allowSplit: false,
    }),
    ...emitBoundedEntryShard('global12db', 'shard-12db', global12DbEntries, entryShardFileMap, {
      allowSplit: false,
      forceMobileParts: true,
    }),
    ...emitBoundedEntryShard('tier4', 'shard-tier4', tier4Entries, entryShardFileMap),
    ...emitBoundedEntryShard('cat5-expansion', 'shard-cat5-expansion', cat5Entries, entryShardFileMap),
    ...emitBoundedEntryShard(
      'tier5-sanskrit',
      'shard-tier5-sanskrit',
      tier5SanskritEntries,
      entryShardFileMap
    ),
    ...emitBoundedEntryShard(
      'tier5-eastasia',
      'shard-tier5-eastasia',
      tier5EastAsiaEntries,
      entryShardFileMap
    ),
    ...emitBoundedEntryShard(
      'tier5-tibetan',
      'shard-tier5-tibetan',
      tier5TibetanEntries,
      entryShardFileMap
    ),
    ...emitBoundedEntryShard(
      'tier5-silkroad-pali',
      'shard-tier5-silkroad-pali',
      tier5SilkRoadPaliEntries,
      entryShardFileMap
    ),
  ];

  const sGretil = entryShards.find((s) => s.id === 'gretil')!;
  const s12Db = entryShards.find((s) => s.id === 'global12db')!;

  const sTaisho = writeJsonAndGzip(
    path.join(OUT_CORPUS_DIR, 'shard-taisho-index.json'),
    taishoCompactIndex
  );
  const sSearch = writeRawJsonStrAndGzip(
    path.join(OUT_CORPUS_DIR, 'search-index-v1.json'),
    searchJsonStr
  );
  writeGzipOnly(path.join(OUT_CORPUS_DIR, 'search-12db-records-v1.json.gz'), {
    version: '2.0.0',
    specialized12DbRecords,
  });

  // Emit ultra-compact startup catalog index for ALL 14,789 entries (single request!)
  console.log('[3b/5] Writing compact startup catalog-index-v1.json.gz & sanskrit-core-lexicon-v1.json.gz...');
  const catalogPayload = buildCatalogIndexV1(BUILTIN_DHARANI_CORPUS, entryShardFileMap);
  const sCatalog = writeJsonAndGzip(
    path.join(OUT_CORPUS_DIR, 'catalog-index-v1.json'),
    catalogPayload
  );
  console.log(
    `  [catalog] catalog-index-v1.json: ${catalogPayload.totalEntries} entries | ${(sCatalog.rawBytes / MIB).toFixed(2)} MiB raw | ${(sCatalog.gzBytes / 1024).toFixed(1)} KiB .gz`
  );

  // Emit standalone core Sanskrit lexicon JSON(.gz) so browser initial JS drops 403 KiB static import
  const coreLexCount = Object.keys(SANSKRIT_CORE_LEXICON).length;
  const sCoreLex = writeJsonAndGzip(
    path.join(OUT_CORPUS_DIR, 'sanskrit-core-lexicon-v1.json'),
    SANSKRIT_CORE_LEXICON
  );
  console.log(
    `  [lexicon] sanskrit-core-lexicon-v1.json: ${coreLexCount} stems | ${(sCoreLex.rawBytes / 1024).toFixed(1)} KiB raw | ${(sCoreLex.gzBytes / 1024).toFixed(1)} KiB .gz`
  );

  // Keep sharded merits files in sync when merits-index-v2.json.gz is present
  if (fs.existsSync(path.join(OUT_CORPUS_DIR, 'merits-index-v2.json.gz'))) {
    buildMeritsShards();
  }

  const lexFile = path.join(OUT_CORPUS_DIR, 'sanskrit-lexicon-v1.json');
  const lexGzFile = path.join(OUT_CORPUS_DIR, 'sanskrit-lexicon-v1.json.gz');
  const hasLexShard = fs.existsSync(lexFile) && fs.existsSync(lexGzFile);
  const lexCount = hasLexShard
    ? Object.keys(JSON.parse(fs.readFileSync(lexFile, 'utf8')) as Record<string, unknown>).length
    : 0;

  const manifest = {
    version: '2.0.0',
    generatedAt: new Date().toISOString(),
    stats: CORPUS_AUTHORITATIVE_STATS,
    entryShards,
    shards: {
      gretil: {
        file: sGretil.file,
        gzFile: sGretil.gzFile,
        count: sGretil.count,
        rawBytes: sGretil.rawBytes,
        gzBytes: sGretil.gzBytes,
      },
      global12db: {
        file: s12Db.file,
        gzFile: s12Db.gzFile,
        count: s12Db.count,
        rawBytes: s12Db.rawBytes,
        gzBytes: s12Db.gzBytes,
      },
      catalogIndex: {
        file: 'catalog-index-v1.json',
        gzFile: 'catalog-index-v1.json.gz',
        count: catalogPayload.totalEntries,
        ...sCatalog,
      },
      taishoIndex: {
        file: 'shard-taisho-index.json',
        gzFile: 'shard-taisho-index.json.gz',
        count: taishoCompactIndex.length,
        ...sTaisho,
      },
      searchIndex: {
        file: 'search-index-v1.json',
        gzFile: 'search-index-v1.json.gz',
        count: prebuiltEntryIndex.length,
        ...sSearch,
      },
      sanskritCoreLexicon: {
        file: 'sanskrit-core-lexicon-v1.json',
        gzFile: 'sanskrit-core-lexicon-v1.json.gz',
        count: coreLexCount,
        ...sCoreLex,
      },
      ...(hasLexShard
        ? {
            sanskritLexicon: {
              file: 'sanskrit-lexicon-v1.json',
              gzFile: 'sanskrit-lexicon-v1.json.gz',
              count: lexCount,
              rawBytes: fs.statSync(lexFile).size,
              gzBytes: fs.statSync(lexGzFile).size,
            },
          }
        : {}),
    },
  };
  writeJsonAndGzip(path.join(OUT_CORPUS_DIR, 'manifest.json'), manifest);

  verifyHardFileSizeGuards();

  for (const s of entryShards) {
    console.log(
      `  [shard] ${s.file}: ${s.count} entries | ${(s.rawBytes / MIB).toFixed(2)} MiB raw | ${(s.gzBytes / MIB).toFixed(2)} MiB .gz | parts=${s.parts.length}`
    );
  }
  console.log(
    `  [index] search-index-v1.json: ${prebuiltEntryIndex.length} entries | ${(sSearch.rawBytes / MIB).toFixed(2)} MiB raw | ${(sSearch.gzBytes / MIB).toFixed(2)} MiB .gz`
  );

  console.log('[4/5] Generating src/data/corpusStats.ts...');
  const statsCode = `/**
 * Auto-generated zero-dependency authoritative corpus statistics.
 */
export const CORPUS_AUTHORITATIVE_STATS = ${JSON.stringify(CORPUS_AUTHORITATIVE_STATS, null, 2)};
`;
  fs.writeFileSync(path.join(ROOT_DIR, 'src', 'data', 'corpusStats.ts'), statsCode, 'utf8');

  console.log('[5/5] Generating compact palette-encoded src/data/firstScreenCorpus.ts...');
  const selectedIds = new Set<string>();
  const fastBootEntries: DharaniEntry[] = [];

  const addEntry = (e: DharaniEntry | undefined, isPrimaryFirstEntry = false, compactSeed = false) => {
    if (!e || selectedIds.has(e.id)) return;
    selectedIds.add(e.id);
    const cloned = serializeEntry(e, isPrimaryFirstEntry);
    if (!isPrimaryFirstEntry) {
      cloned.provenance = {
        ...cloned.provenance,
        rawSnippet: cloned.provenance.rawSnippet
          ? Array.from(cloned.provenance.rawSnippet).slice(0, 260).join('')
          : undefined,
        cbetaInterlinearTokens: cloned.provenance.cbetaInterlinearTokens
          ? cloned.provenance.cbetaInterlinearTokens.slice(0, 12)
          : undefined,
      };
      if (compactSeed && cloned.verses.length > 3) {
        cloned.verses = cloned.verses.slice(0, 3);
      }
    }
    fastBootEntries.push(cloned);
  };

  // Seed primary landing entry first: DB1 Fangshan Śūraṅgama Dhāraṇī (F28n1071 · 卷2 0006a14, 487 verses + 575 stone Siddhaṃ tokens)
  const DEFAULT_FIRST_SCREEN_ENTRY_ID = 'db1-fangshan-F28n1071_pF28p0006a1401';
  const primaryFirstEntry = global12DbEntries.find(
    (e) => e.id === DEFAULT_FIRST_SCREEN_ENTRY_ID
  );
  if (!primaryFirstEntry) {
    throw new Error(`Missing primary first-screen entry: ${DEFAULT_FIRST_SCREEN_ENTRY_ID}`);
  }
  addEntry(primaryFirstEntry, true, false);

  // Seed flagship GRETIL authoritative Sanskrit entries (keep Heart Sūtra complete)
  for (let i = 0; i < Math.min(6, gretilEntries.length); i++) {
    addEntry(gretilEntries[i], false, i > 0);
  }
  for (const dbId of CANONICAL_DATABASE_IDS) {
    if (dbId === 'db1_fangshan') continue;
    const match = global12DbEntries.find((e) => e.provenance.databaseId === dbId);
    addEntry(match, false, true);
  }
  for (const dbId of TIER4_DB_SET) {
    const match = tier4Entries.find((e) => e.provenance.databaseId === dbId);
    addEntry(match, false, true);
  }
  const allTier5SeedPools: Array<[Iterable<string>, DharaniEntry[]]> = [
    [TIER5_SANSKRIT_SET, tier5SanskritEntries],
    [TIER5_EASTASIA_SET, tier5EastAsiaEntries],
    [TIER5_TIBETAN_SET, tier5TibetanEntries],
    [TIER5_SILKROAD_PALI_SET, tier5SilkRoadPaliEntries],
  ];
  for (const [idSet, pool] of allTier5SeedPools) {
    for (const dbId of idSet) {
      const match = pool.find((e) => e.provenance.databaseId === dbId);
      addEntry(match, false, true);
    }
  }

  // Deduplicate repeated `fieldSources` into a tiny palette & pack `cbetaInterlinearTokens` into tuples
  // -> shrinks `src/data/firstScreenCorpus.ts` by ~240 KiB with 100% bit-identical runtime objects!
  const fsPalette: Array<NonNullable<DharaniVerse['fieldSources']>> = [];
  const fsPaletteMap = new Map<string, number>();
  const compactBootEntries = fastBootEntries.map((entry) => {
    const prov = { ...entry.provenance } as Record<string, unknown>;
    if (Array.isArray(entry.provenance.cbetaInterlinearTokens)) {
      const packedTokens = entry.provenance.cbetaInterlinearTokens.map((tk) => {
        const tuple: unknown[] = [
          tk.sdRefs || [],
          tk.siddham || '',
          tk.iast || '',
          tk.zh || '',
          tk.tangPronunciationNote || '',
          tk.tangMeaningGloss || '',
        ];
        while (tuple.length > 4 && tuple[tuple.length - 1] === '') {
          tuple.pop();
        }
        return tuple;
      });
      delete prov.cbetaInterlinearTokens;
      prov.__tt = packedTokens;
    }

    const compactVerses = entry.verses.map((v) => {
      const obj = { ...v } as Record<string, unknown>;
      if (v.fieldSources) {
        const k = JSON.stringify(v.fieldSources);
        let idx = fsPaletteMap.get(k);
        if (idx === undefined) {
          idx = fsPalette.length;
          fsPalette.push(v.fieldSources);
          fsPaletteMap.set(k, idx);
        }
        delete obj.fieldSources;
        obj.__fs = idx;
      }
      return obj;
    });

    return {
      ...entry,
      provenance: prov,
      verses: compactVerses,
    };
  });

  const packedPayloadJson = JSON.stringify({
    p: fsPalette,
    e: compactBootEntries,
  });

  const firstScreenCode = `import type { DharaniEntry, DharaniVerse } from '../types/kosaTypes';
import {
  buildWordGlossesFromIast,
  generateVerseChinesePhonetics,
} from '../core/sanskrit/phoneticMapper';

interface LazyVerseMemo {
  phonetics?: { classicalTranslitZh: string; modernPhoneticZh: string };
  words?: DharaniVerse['words'];
}

const LAZY_VERSE_CACHE = new WeakMap<DharaniVerse, LazyVerseMemo>();
const FIELD_SOURCES_INTERN_POOL = new Map<string, NonNullable<DharaniVerse['fieldSources']>>();

function internFieldSources(
  fsObj: DharaniVerse['fieldSources']
): DharaniVerse['fieldSources'] {
  if (!fsObj) return fsObj;
  // Fast 10-char unique fingerprint (no JSON.stringify per verse!):
  // 'db-original'[1] === 'b', 'derived-reference'[1] === 'e', 'mixed'[1] === 'i'
  const key =
    (fsObj.iast ? fsObj.iast[1] : '_') +
    (fsObj.siddham ? fsObj.siddham[1] : '_') +
    (fsObj.devanagari ? fsObj.devanagari[1] : '_') +
    (fsObj.classicalTranslitZh ? fsObj.classicalTranslitZh[1] : '_') +
    (fsObj.modernPhoneticZh ? fsObj.modernPhoneticZh[1] : '_') +
    (fsObj.ipa ? fsObj.ipa[1] : '_') +
    (fsObj.prosody ? fsObj.prosody[1] : '_') +
    (fsObj.words ? fsObj.words[1] : '_') +
    (fsObj.meaningZh ? fsObj.meaningZh[1] : '_') +
    (fsObj.meaningEn ? fsObj.meaningEn[1] : '_');
  let cached = FIELD_SOURCES_INTERN_POOL.get(key);
  if (!cached) {
    cached = Object.freeze(fsObj);
    FIELD_SOURCES_INTERN_POOL.set(key, cached);
  }
  return cached;
}

function getLazyVerseMemo(v: DharaniVerse): LazyVerseMemo {
  let memo = LAZY_VERSE_CACHE.get(v);
  if (!memo) {
    memo = {};
    LAZY_VERSE_CACHE.set(v, memo);
  }
  return memo;
}

const LAZY_VERSE_PROTO: object = {};
Object.defineProperties(LAZY_VERSE_PROTO, {
  classicalTranslitZh: {
    enumerable: false,
    configurable: true,
    get() {
      return '';
    },
  },
  modernPhoneticZh: {
    enumerable: false,
    configurable: true,
    get(this: DharaniVerse) {
      if (!this.iast || !this.iast.trim()) return '';
      const memo = getLazyVerseMemo(this);
      if (!memo.phonetics) {
        memo.phonetics = generateVerseChinesePhonetics(this.iast);
      }
      return memo.phonetics.modernPhoneticZh;
    },
  },
  words: {
    enumerable: false,
    configurable: true,
    get(this: DharaniVerse) {
      if (!this.iast || !this.iast.trim()) return [];
      const memo = getLazyVerseMemo(this);
      if (!memo.words) {
        memo.words = buildWordGlossesFromIast(this.iast);
      }
      return memo.words;
    },
  },
});

export function attachLazyWordsToVerse(v: DharaniVerse): DharaniVerse {
  if (v.fieldSources) {
    v.fieldSources = internFieldSources(v.fieldSources);
  }

  if (Object.prototype.hasOwnProperty.call(v, 'words')) {
    const wordsDesc = Object.getOwnPropertyDescriptor(v, 'words');
    if (wordsDesc && 'value' in wordsDesc && (!Array.isArray(wordsDesc.value) || wordsDesc.value.length === 0)) {
      delete (v as Partial<DharaniVerse>).words;
    }
  }

  if (Object.prototype.hasOwnProperty.call(v, 'classicalTranslitZh')) {
    const classicalDesc = Object.getOwnPropertyDescriptor(v, 'classicalTranslitZh');
    if (classicalDesc && 'value' in classicalDesc && !classicalDesc.value) {
      delete (v as Partial<DharaniVerse>).classicalTranslitZh;
    }
  }

  if (Object.prototype.hasOwnProperty.call(v, 'modernPhoneticZh')) {
    const modernDesc = Object.getOwnPropertyDescriptor(v, 'modernPhoneticZh');
    if (modernDesc && 'value' in modernDesc && !modernDesc.value) {
      delete (v as Partial<DharaniVerse>).modernPhoneticZh;
    }
  }

  if (Object.getPrototypeOf(v) !== LAZY_VERSE_PROTO) {
    Object.setPrototypeOf(v, LAZY_VERSE_PROTO);
  }
  return v;
}

export function attachLazyWordsToEntries(entries: DharaniEntry[]): DharaniEntry[] {
  for (let i = 0; i < entries.length; i++) {
    const verses = entries[i].verses;
    for (let j = 0; j < verses.length; j++) {
      attachLazyWordsToVerse(verses[j]);
    }
  }
  return entries;
}

function decodeFirstScreenBundle(rawJson: string): DharaniEntry[] {
  const parsed = JSON.parse(rawJson) as {
    p: Array<NonNullable<DharaniVerse['fieldSources']>>;
    e: Array<DharaniEntry & {
      provenance: DharaniEntry['provenance'] & { __tt?: Array<unknown[]> };
      verses: Array<DharaniVerse & { __fs?: number }>;
    }>;
  };
  const palette = parsed.p.map((fs) => internFieldSources(fs));
  for (let i = 0; i < parsed.e.length; i++) {
    const entry = parsed.e[i];
    const tt = entry.provenance.__tt;
    if (Array.isArray(tt)) {
      entry.provenance.cbetaInterlinearTokens = tt.map((t) => ({
        sdRefs: Array.isArray(t[0]) ? (t[0] as string[]) : [],
        siddham: String(t[1] || ''),
        iast: String(t[2] || ''),
        zh: String(t[3] || ''),
        tangPronunciationNote: String(t[4] || ''),
        tangMeaningGloss: String(t[5] || ''),
      }));
      delete entry.provenance.__tt;
    }
    for (let j = 0; j < entry.verses.length; j++) {
      const v = entry.verses[j];
      if (typeof v.__fs === 'number') {
        v.fieldSources = palette[v.__fs];
        delete v.__fs;
      }
      attachLazyWordsToVerse(v);
    }
  }
  return parsed.e;
}

export const FIRST_SCREEN_CORPUS: DharaniEntry[] = decodeFirstScreenBundle(${JSON.stringify(packedPayloadJson)});
`;
  const firstScreenPath = path.join(ROOT_DIR, 'src', 'data', 'firstScreenCorpus.ts');
  fs.writeFileSync(firstScreenPath, firstScreenCode, 'utf8');
  console.log(
    `  [first-screen] src/data/firstScreenCorpus.ts: ${fastBootEntries.length} entries | ${(fs.statSync(firstScreenPath).size / 1024).toFixed(1)} KiB`
  );
}

main();
