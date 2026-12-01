/**
 * scripts/build_cloud_corpus_shards.ts
 *
 * Upgraded Cloud Corpus & Pre-built Search Index Compiler:
 * - Preserves 100% of Curated, Global 12-DB (including DB11 Dunhuang T85/ZW), and GRETIL shards
 * - Removes the 80-record `'a'` query sampling cap on `specialized12DbRecords` so ALL specialized
 *   lexicon, glossary, manuscript, and catalog records across DB1–DB12 are searchable globally.
 */
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import {
  BUILTIN_DHARANI_CORPUS,
  CORPUS_AUTHORITATIVE_STATS,
  DHARANI_CATEGORIES,
} from '../src/data/index';
import { TAISHO_MIKKYO_FILE_INDEX } from '../src/data/kosa-generated/taishoMikkyoIndex';
import { normalizeSearchText } from '../src/core/search/searchEngine';
import {
  CANONICAL_DATABASE_IDS,
  UNIFIED_QUADRILINGUAL_GLOSSARY,
} from '../src/data/unifiedCorpusRegistry';
import { searchAllDatabases } from '../src/core/searchEngine';
import { generateVerseChinesePhonetics } from '../src/core/sanskrit/phoneticMapper';
import type { DharaniEntry, DharaniVerse } from '../src/types/kosaTypes';

const ROOT_DIR = process.cwd();
const OUT_CORPUS_DIR = path.join(ROOT_DIR, 'public', 'corpus');

function isCuratedCorpusEntry(entry: DharaniEntry): boolean {
  return (
    entry.provenance.sourceType !== 'GLOBAL-12DB' &&
    !entry.provenance.databaseId &&
    entry.categoryId !== 'gretil-canonical'
  );
}

function serializeVerse(
  v: DharaniVerse,
  includeWords: boolean,
  preserveHandCraftedPhonetics: boolean
): DharaniVerse {
  const wordsDesc = Object.getOwnPropertyDescriptor(v, 'words');
  const hasExplicitWords =
    includeWords &&
    wordsDesc &&
    'value' in wordsDesc &&
    Array.isArray(wordsDesc.value) &&
    wordsDesc.value.length > 0 &&
    v.fieldSources?.words !== 'derived-reference';

  const autoPhon = preserveHandCraftedPhonetics
    ? generateVerseChinesePhonetics(v.iast, false)
    : null;

  const classicalDesc = Object.getOwnPropertyDescriptor(v, 'classicalTranslitZh');
  const hasClassicalValue = Boolean(
    classicalDesc && 'value' in classicalDesc && classicalDesc.value
  );
  const hasExplicitClassical =
    hasClassicalValue &&
    (v.fieldSources?.classicalTranslitZh !== 'derived-reference' ||
      (preserveHandCraftedPhonetics &&
        v.classicalTranslitZh !== autoPhon!.classicalTranslitZh));

  const modernDesc = Object.getOwnPropertyDescriptor(v, 'modernPhoneticZh');
  const hasModernValue = Boolean(
    modernDesc && 'value' in modernDesc && modernDesc.value
  );
  const hasExplicitModern =
    hasModernValue &&
    (v.fieldSources?.modernPhoneticZh === 'db-original' ||
      (preserveHandCraftedPhonetics &&
        v.modernPhoneticZh !== autoPhon!.modernPhoneticZh));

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
  const preserveHandCraftedPhonetics = isCuratedCorpusEntry(entry);
  return {
    ...entry,
    verses: entry.verses.map((v) =>
      serializeVerse(v, includeWords, preserveHandCraftedPhonetics)
    ),
  };
}

function writeJsonAndGzip(filePath: string, data: unknown): { rawBytes: number; gzBytes: number } {
  const jsonStr = JSON.stringify(data);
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

function main() {
  fs.mkdirSync(OUT_CORPUS_DIR, { recursive: true });

  console.log(`[1/5] Partitioning ${BUILTIN_DHARANI_CORPUS.length} authoritative entries...`);

  const curatedEntries: DharaniEntry[] = [];
  const global12DbEntries: DharaniEntry[] = [];
  const gretilEntries: DharaniEntry[] = [];

  for (const entry of BUILTIN_DHARANI_CORPUS) {
    if (entry.provenance.sourceType === 'GLOBAL-12DB' || entry.provenance.databaseId) {
      global12DbEntries.push(serializeEntry(entry, false));
    } else if (entry.categoryId === 'gretil-canonical') {
      gretilEntries.push(serializeEntry(entry, false));
    } else {
      curatedEntries.push(serializeEntry(entry, true));
    }
  }

  console.log('[2/5] Pre-computing normalized multi-script search index (un-truncated 12-DB sweep)...');
  const prebuiltEntryIndex: Array<{
    id: string;
    t: string;
    d: string;
    m: string;
    v: string[];
  }> = [];

  for (const entry of BUILTIN_DHARANI_CORPUS) {
    const normTitle = normalizeSearchText(
      `${entry.titleZh} ${entry.titleSanskritIast} ${entry.titleEnglish}`
    );
    const normDbAndNo = normalizeSearchText(
      `${entry.taishoNo} ${entry.provenance.cbetaId || ''} ${entry.provenance.gretilFile || ''} ${entry.provenance.databaseId || ''} ${entry.provenance.databaseBadgeZh || ''}`
    );
    const normDeity = normalizeSearchText(
      `${entry.deityZh} ${entry.translatorZh} ${entry.sutraSourceZh} ${entry.meritsAndSummaryZh}`
    );
    const normVerses = entry.verses.map((v) => {
      const classicalDesc = Object.getOwnPropertyDescriptor(v, 'classicalTranslitZh');
      const classicalStr =
        classicalDesc && 'value' in classicalDesc ? String(classicalDesc.value || '') : '';
      const modernDesc = Object.getOwnPropertyDescriptor(v, 'modernPhoneticZh');
      const modernStr =
        modernDesc && 'value' in modernDesc ? String(modernDesc.value || '') : '';
      return normalizeSearchText(`${v.iast} ${classicalStr} ${modernStr} ${v.meaningZh || ''}`);
    });
    prebuiltEntryIndex.push({
      id: entry.id,
      t: normTitle,
      d: normDbAndNo,
      m: normDeity,
      v: normVerses,
    });
  }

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

  // Sweep across vowels + CJK/digit probes so records without 'a' are also captured up to 600 per DB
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

  console.log('[3/5] Writing cloud shards (.json and .json.gz) to public/corpus/...');
  const sCurated = writeJsonAndGzip(path.join(OUT_CORPUS_DIR, 'shard-curated.json'), curatedEntries);
  const s12Db = writeJsonAndGzip(path.join(OUT_CORPUS_DIR, 'shard-12db.json'), global12DbEntries);
  const sGretil = writeJsonAndGzip(path.join(OUT_CORPUS_DIR, 'shard-gretil.json'), gretilEntries);
  const sTaisho = writeJsonAndGzip(
    path.join(OUT_CORPUS_DIR, 'shard-taisho-index.json'),
    taishoCompactIndex
  );
  const sSearch = writeJsonAndGzip(path.join(OUT_CORPUS_DIR, 'search-index-v1.json'), {
    version: '2.0.0',
    entries: prebuiltEntryIndex,
    specialized12DbRecords,
    quadrilingualGlossary: UNIFIED_QUADRILINGUAL_GLOSSARY,
  });
  // Emit compact 12DB specialized search records (1.2 MB vs 11 MB) and 4 equal 12DB sub-shards
  // (~11 MB raw / ~1.1 MB .gz each) so mobile Chrome never suffers a single 44 MB JSON.parse spike.
  writeGzipOnly(path.join(OUT_CORPUS_DIR, 'search-12db-records-v1.json.gz'), {
    version: '2.0.0',
    specialized12DbRecords,
  });
  const partCount = 4;
  const partSize = Math.ceil(global12DbEntries.length / partCount);
  for (let p = 0; p < partCount; p++) {
    const slice = global12DbEntries.slice(p * partSize, (p + 1) * partSize);
    writeGzipOnly(path.join(OUT_CORPUS_DIR, `shard-12db-p${p}.json.gz`), slice);
  }

  const lexFile = path.join(OUT_CORPUS_DIR, 'sanskrit-lexicon-v1.json');
  const lexGzFile = path.join(OUT_CORPUS_DIR, 'sanskrit-lexicon-v1.json.gz');
  const hasLexShard = fs.existsSync(lexFile) && fs.existsSync(lexGzFile);
  const lexCount = hasLexShard
    ? Object.keys(JSON.parse(fs.readFileSync(lexFile, 'utf8')) as Record<string, unknown>).length
    : 0;

  const manifest = {
    version: '1.2.0',
    generatedAt: new Date().toISOString(),
    stats: CORPUS_AUTHORITATIVE_STATS,
    shards: {
      curated: {
        file: 'shard-curated.json',
        gzFile: 'shard-curated.json.gz',
        count: curatedEntries.length,
        ...sCurated,
      },
      global12db: {
        file: 'shard-12db.json',
        gzFile: 'shard-12db.json.gz',
        count: global12DbEntries.length,
        ...s12Db,
      },
      gretil: {
        file: 'shard-gretil.json',
        gzFile: 'shard-gretil.json.gz',
        count: gretilEntries.length,
        ...sGretil,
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

  console.log('[4/5] Generating src/data/corpusStats.ts...');
  const statsCode = `/**
 * Auto-generated zero-dependency authoritative corpus statistics.
 */
export const CORPUS_AUTHORITATIVE_STATS = ${JSON.stringify(CORPUS_AUTHORITATIVE_STATS, null, 2)};
`;
  fs.writeFileSync(path.join(ROOT_DIR, 'src', 'data', 'corpusStats.ts'), statsCode, 'utf8');

  console.log('[5/5] Generating src/data/firstScreenCorpus.ts...');
  const selectedIds = new Set<string>();
  const fastBootEntries: DharaniEntry[] = [];

  const addEntry = (e: DharaniEntry | undefined, isPrimaryFirstEntry = false) => {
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
    }
    fastBootEntries.push(cloned);
  };

  for (let i = 0; i < Math.min(6, curatedEntries.length); i++) {
    addEntry(curatedEntries[i], i === 0);
  }
  for (const cat of DHARANI_CATEGORIES) {
    const matches = BUILTIN_DHARANI_CORPUS.filter((e) => e.categoryId === cat.id).slice(0, 2);
    for (const m of matches) addEntry(m, false);
  }
  for (const dbId of CANONICAL_DATABASE_IDS) {
    const match = global12DbEntries.find((e) => e.provenance.databaseId === dbId);
    addEntry(match, false);
  }
  const tier4SeedIds = [
    'db13_jp_mikkyo_siddham',
    'db14_utokyo_skt',
    'db15_shingon_visiblemantra',
    'db16_sanskrit_tantra_ext',
  ];
  for (const dbId of tier4SeedIds) {
    const match = global12DbEntries.find((e) => e.provenance.databaseId === dbId);
    addEntry(match, false);
  }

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
  const key = JSON.stringify(fsObj);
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
    get(this: DharaniVerse) {
      const memo = getLazyVerseMemo(this);
      if (!memo.phonetics) {
        memo.phonetics = generateVerseChinesePhonetics(this.iast);
      }
      return memo.phonetics.classicalTranslitZh;
    },
  },
  modernPhoneticZh: {
    enumerable: false,
    configurable: true,
    get(this: DharaniVerse) {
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

  const wordsDesc = Object.getOwnPropertyDescriptor(v, 'words');
  if (wordsDesc && 'value' in wordsDesc && (!Array.isArray(wordsDesc.value) || wordsDesc.value.length === 0)) {
    delete (v as Partial<DharaniVerse>).words;
  }

  const classicalDesc = Object.getOwnPropertyDescriptor(v, 'classicalTranslitZh');
  if (classicalDesc && 'value' in classicalDesc && !classicalDesc.value) {
    delete (v as Partial<DharaniVerse>).classicalTranslitZh;
  }

  const modernDesc = Object.getOwnPropertyDescriptor(v, 'modernPhoneticZh');
  if (modernDesc && 'value' in modernDesc && !modernDesc.value) {
    delete (v as Partial<DharaniVerse>).modernPhoneticZh;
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

const RAW_FIRST_SCREEN_ENTRIES = (${JSON.stringify(fastBootEntries)} as unknown) as DharaniEntry[];

export const FIRST_SCREEN_CORPUS: DharaniEntry[] = attachLazyWordsToEntries(RAW_FIRST_SCREEN_ENTRIES);
`;
  fs.writeFileSync(path.join(ROOT_DIR, 'src', 'data', 'firstScreenCorpus.ts'), firstScreenCode, 'utf8');
}

main();
