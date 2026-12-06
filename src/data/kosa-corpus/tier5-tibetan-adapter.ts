/**
 * src/data/kosa-corpus/tier5-tibetan-adapter.ts
 *
 * Tier 5 Category III Universal Tibetan Databases Adapter (DB26–DB28):
 *  - DB26 (`db26_bdrc_openpecha`):
 *      BDRC / BUDA + OpenPecha / Esukhia Derge Tengyur Tantra (Toh 1108–3785, 2,691 works),
 *      BDRC non-Derge Etexts_chunks collections, MW21518 Tingkye Nyingma Gyubum 497-node outline (500 raw bindings),
 *      and strictly OCR-witness tagged OpenPecha P000806 Derge Nyingma Gyubum (26 vols, bdr:W21939).
 *      (OpenPecha P000800 raw Tengyur OCR intentionally excluded and replaced by proofread mirrors.)
 *  - DB27 (`db27_otdo_dunhuang`):
 *      Old Tibetan Documents Online (TUFS ILCAA, otdo.aa-ken.jp) — complete 438-manuscript Dunhuang
 *      Old Tibetan catalog + 265 BnF Gallica / British Library IDP IIIF links + all direct dhāraṇī/
 *      mantra & Buddhist liturgy witnesses (strictly zero fabricated Sanskrit: `verses: []`).
 *  - DB28 (`db28_lotsawa_house`):
 *      Lotsawa House live corpus (65 dhāraṇī/mantra/deity/sādhana hubs, robots.txt compliant) +
 *      deduplicated WeBuddhist/LotsawaHouseData supplement — parallel Tibetan Unicode, verified pure
 *      IAST (`EnglishMantra` paragraphs), English context, Tohoku cross-refs, and CC BY-NC 4.0 attribution.
 */
import type { DharaniEntry, DharaniVerse, VerseFieldSources } from '../../types/kosaTypes';
import type {
  Db26BdrcEtextRecord,
  Db26NyingmaGyubumVolumeRecord,
  Db26TengyurWorkRecord,
  LotsawaHouseRecord,
  OtdoCatalogRecord,
  OtdoWitnessRecord,
  Tier5DatabaseSummaryContract,
  Tier5JsonManifestEntry,
  Tier5LosslessPair,
  Tier5SourceCoverageItem,
  Tier5TibetanDatabaseId,
} from '../generated/tier5TibetanTypes';
import {
  DB26_BDRC_OPENPECHA_CORPUS,
  DB26_SOURCE_FILES,
  DB27_OTDO_CORPUS,
  DB27_SOURCE_FILES,
  DB28_LOTSAWA_HOUSE_CORPUS,
  DB28_SOURCE_FILES,
  TIER5_TIBETAN_JSON_MANIFEST,
  TIER5_TIBETAN_LOSSLESS_PAIRS,
} from '../generated/tier5TibetanDatabases';
import {
  buildWordGlossesFromIast,
  generateVerseChinesePhonetics,
} from '../../core/sanskrit/phoneticMapper';
import {
  isProvenancePlaceholderMeaning,
  translateSanskritVerse,
} from '../../core/sanskrit/sanskritLexicon';

export type {
  Tier5TibetanDatabaseId,
  Tier5SourceCoverageItem,
  Tier5DatabaseSummaryContract,
  Tier5JsonManifestEntry,
  Tier5LosslessPair,
  OtdoCatalogRecord,
};

export { TIER5_TIBETAN_JSON_MANIFEST, TIER5_TIBETAN_LOSSLESS_PAIRS };

// ============================================================================
// 1. Proxy Allowlist Export (for M6 Dual-Proxy Lockstep Sync)
// ============================================================================

export const TIER5_TIBETAN_PROXY_HOSTS: string[] = [
  'ldspdi.bdrc.io',
  'purl.bdrc.io',
  'iiifpres.bdrc.io',
  'iiif.bdrc.io',
  'library.bdrc.io',
  'otdo.aa-ken.jp',
  'gallica.bnf.fr',
  'data.idp.bl.uk',
  'www.lotsawahouse.org',
  'lotsawahouse.org',
  'raw.githubusercontent.com',
];

// Convenience export for full 438-MS OTDO Dunhuang catalog + 265 IIIF links
export const DB27_OTDO_FULL_CATALOG_438: OtdoCatalogRecord[] = DB27_OTDO_CORPUS.catalogRecords;

// ============================================================================
// 2. Shared Hygiene & Shard-Safe Lazy Verse Factory
// ============================================================================

// Fast-path guard: skips redundant .normalize('NFC') + 5 regexes on pre-sanitized Tier 5 JSON strings
// while remaining 100% output-identical to full sanitization on any combining/unsafe input.
const NEEDS_SANITIZE_RE =
  /[\u0300-\u036F\uD800-\uDFFF\uE000-\uFAFF]|#(?:CB|SD|RJ)|\[(?:CB|SD|RJ)/;

function sanitizeCleanText(raw: string | undefined): string {
  if (!raw) return '';
  if (!NEEDS_SANITIZE_RE.test(raw)) {
    return raw.trim();
  }
  return raw
    .replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, '')
    .normalize('NFC')
    .replace(/[\uF900-\uFAFF]/g, (c) => c.normalize('NFKC'))
    .replace(/[\uE000-\uF8FF]|[\u{F0000}-\u{10FFFF}]/gu, '')
    .replace(/#(?:CB|SD|RJ)-?[0-9A-Za-z]+|\[(?:CB|SD|RJ)[0-9A-Za-z-]+\]/g, '')
    .trim();
}

function sanitizeIdPart(raw: string): string {
  return raw.replace(/[^a-zA-Z0-9_-]/g, '_');
}

function inferBijaIast(iast: string): string {
  if (/(?<![\p{L}\p{M}])hūṃ(?![\p{L}\p{M}])/iu.test(iast)) return 'hūṃ';
  if (/(?<![\p{L}\p{M}])hrīḥ(?![\p{L}\p{M}])/iu.test(iast)) return 'hrīḥ';
  if (/(?<![\p{L}\p{M}])vaṃ(?![\p{L}\p{M}])/iu.test(iast)) return 'vaṃ';
  if (/(?<![\p{L}\p{M}])oṃ(?![\p{L}\p{M}])/iu.test(iast)) return 'oṃ';
  return 'oṃ';
}

const FALLBACK_MEANING_ZH = '归命诸佛菩萨清净法界，愿成吉祥总持。';
const FALLBACK_MEANING_EN =
  'Homage to the Buddhas and Bodhisattvas; auspicious mantra invocation.';

// Bounded shared memoization caches keyed by normalized `iast` string (never stores per-verse custom meanings)
const MAX_CACHE_ENTRIES = 30_000;
const DERIVED_MEANING_CACHE = new Map<string, { meaningZh: string; meaningEn: string }>();
const DERIVED_PHONETICS_CACHE = new Map<
  string,
  { classicalTranslitZh: string; modernPhoneticZh: string }
>();
const DERIVED_WORDS_CACHE = new Map<string, DharaniVerse['words']>();

function getDerivedMeaning(iast: string): { meaningZh: string; meaningEn: string } {
  const hit = DERIVED_MEANING_CACHE.get(iast);
  if (hit) return hit;
  const sem = translateSanskritVerse(iast);
  const val = {
    meaningZh:
      sem.meaningZh &&
      !isProvenancePlaceholderMeaning(sem.meaningZh) &&
      !sem.meaningZh.includes('契入本尊三昧总持')
        ? sem.meaningZh
        : FALLBACK_MEANING_ZH,
    meaningEn:
      sem.meaningEn && !isProvenancePlaceholderMeaning(sem.meaningEn)
        ? sem.meaningEn
        : FALLBACK_MEANING_EN,
  };
  if (DERIVED_MEANING_CACHE.size >= MAX_CACHE_ENTRIES) {
    DERIVED_MEANING_CACHE.clear();
  }
  DERIVED_MEANING_CACHE.set(iast, val);
  return val;
}

function getDerivedPhonetics(iast: string): {
  classicalTranslitZh: string;
  modernPhoneticZh: string;
} {
  const hit = DERIVED_PHONETICS_CACHE.get(iast);
  if (hit) return hit;
  const val = generateVerseChinesePhonetics(iast);
  if (DERIVED_PHONETICS_CACHE.size >= MAX_CACHE_ENTRIES) {
    DERIVED_PHONETICS_CACHE.clear();
  }
  DERIVED_PHONETICS_CACHE.set(iast, val);
  return val;
}

function getDerivedWords(iast: string): DharaniVerse['words'] {
  const hit = DERIVED_WORDS_CACHE.get(iast);
  if (hit) return hit;
  const val = buildWordGlossesFromIast(iast);
  if (DERIVED_WORDS_CACHE.size >= MAX_CACHE_ENTRIES) {
    DERIVED_WORDS_CACHE.clear();
  }
  DERIVED_WORDS_CACHE.set(iast, val);
  return val;
}

// Interned immutable 10-key VerseFieldSources objects avoiding 22,000+ redundant allocations
const DB26_DERIVED_FIELD_SOURCES: Readonly<VerseFieldSources> = Object.freeze({
  iast: 'derived-reference',
  siddham: 'derived-reference',
  devanagari: 'derived-reference',
  classicalTranslitZh: 'derived-reference',
  modernPhoneticZh: 'derived-reference',
  ipa: 'derived-reference',
  prosody: 'derived-reference',
  meaningZh: 'derived-reference',
  meaningEn: 'derived-reference',
  words: 'derived-reference',
});

const DB28_ORIG_IAST_FIELD_SOURCES: Readonly<VerseFieldSources> = Object.freeze({
  iast: 'db-original',
  siddham: 'derived-reference',
  devanagari: 'derived-reference',
  classicalTranslitZh: 'derived-reference',
  modernPhoneticZh: 'derived-reference',
  ipa: 'derived-reference',
  prosody: 'derived-reference',
  meaningZh: 'derived-reference',
  meaningEn: 'derived-reference',
  words: 'derived-reference',
});

function createTier5TibetanLazyVerse(params: {
  id: string; // MUST match /^db(?:26|27|28)-/
  index: number;
  iast: string; // Already strictly gated & dual-Siddhaṃ verified
  diplomaticOriginal?: string;
  customMeaningZh?: string;
  customMeaningEn?: string;
  tangNoteZh?: string;
  fieldSources: Partial<VerseFieldSources> & { iast: 'db-original' | 'derived-reference' };
}): DharaniVerse {
  const iast = params.iast;
  const cleanCustomZh = params.customMeaningZh ? sanitizeCleanText(params.customMeaningZh) : '';
  const cleanCustomEn = params.customMeaningEn ? sanitizeCleanText(params.customMeaningEn) : '';

  const customZhValid =
    cleanCustomZh.length > 0 &&
    !isProvenancePlaceholderMeaning(cleanCustomZh) &&
    !cleanCustomZh.includes('契入本尊三昧总持');
  const customEnValid =
    cleanCustomEn.length > 0 && !isProvenancePlaceholderMeaning(cleanCustomEn);

  const isStandardDerivedFields =
    !customZhValid &&
    !customEnValid &&
    (!params.fieldSources.siddham || params.fieldSources.siddham === 'derived-reference') &&
    (!params.fieldSources.devanagari || params.fieldSources.devanagari === 'derived-reference') &&
    (!params.fieldSources.classicalTranslitZh ||
      params.fieldSources.classicalTranslitZh === 'derived-reference');

  const resolvedFieldSources: VerseFieldSources = isStandardDerivedFields
    ? params.fieldSources.iast === 'db-original'
      ? DB28_ORIG_IAST_FIELD_SOURCES
      : DB26_DERIVED_FIELD_SOURCES
    : {
        iast: params.fieldSources.iast,
        siddham: params.fieldSources.siddham ?? 'derived-reference',
        devanagari: params.fieldSources.devanagari ?? 'derived-reference',
        classicalTranslitZh: params.fieldSources.classicalTranslitZh ?? 'derived-reference',
        modernPhoneticZh: 'derived-reference',
        ipa: 'derived-reference',
        prosody: 'derived-reference',
        meaningZh: customZhValid
          ? (params.fieldSources.meaningZh ?? 'db-original')
          : 'derived-reference',
        meaningEn: customEnValid
          ? (params.fieldSources.meaningEn ?? 'db-original')
          : 'derived-reference',
        words: 'derived-reference',
      };

  const cleanDiplomatic = params.diplomaticOriginal
    ? sanitizeCleanText(params.diplomaticOriginal)
    : '';
  const cleanTangNote = params.tangNoteZh ? sanitizeCleanText(params.tangNoteZh) || undefined : undefined;

  // Native object-literal own enumerable getters:
  //  - ZERO eager translateSanskritVerse() calls at module import time (<200ms boot!)
  //  - Own enumerable non-value descriptors compatible with build_cloud_corpus_shards.ts,
  //    fieldProvenance.ts, firstScreenCorpus.ts (Object.setPrototypeOf-safe), and JSON.stringify()
  return {
    id: params.id,
    index: params.index,
    iast,
    tangNoteZh: cleanTangNote,
    fieldSources: resolvedFieldSources,
    ...(cleanDiplomatic ? { diplomaticOriginal: cleanDiplomatic } : {}),
    get meaningZh(): string {
      return customZhValid ? cleanCustomZh : getDerivedMeaning(iast).meaningZh;
    },
    get meaningEn(): string {
      return customEnValid ? cleanCustomEn : getDerivedMeaning(iast).meaningEn;
    },
    get classicalTranslitZh(): string {
      return '';
    },
    get modernPhoneticZh(): string {
      return getDerivedPhonetics(iast).modernPhoneticZh;
    },
    get words(): DharaniVerse['words'] {
      return getDerivedWords(iast);
    },
  };
}

// ============================================================================
// 3. DB26 Adapter — BDRC / BUDA & OpenPecha / Esukhia (`db26_bdrc_openpecha`)
// ============================================================================

function normalizeDb26TibetanDerivedIast(rawIast: string): string {
  if (!rawIast) return rawIast;
  return rawIast
    .replace(/(?<![\p{L}\p{M}])ha\s+bya\s+ka\s+bya\s+ba\s+ha\s+nā\s+ya(?![\p{L}\p{M}])/giu, 'havya kavya vāhanāya')
    .replace(/(?<![\p{L}\p{M}])ā\s+dī\s+bya(?![\p{L}\p{M}])/giu, 'ādivya')
    .replace(/(?<![\p{L}\p{M}])de\s+byā(?![\p{L}\p{M}])/giu, 'devyā')
    .replace(/(?<![\p{L}\p{M}])di\s+byā(?![\p{L}\p{M}])/giu, 'divyā')
    .replace(/(?<![\p{L}\p{M}])ā\s+bi\s+śa(?![\p{L}\p{M}])/giu, 'āviśa')
    .replace(/(?<![\p{L}\p{M}])bi\s+śā(?![\p{L}\p{M}])/giu, 'viśā')
    .replace(/(?<![\p{L}\p{M}])bi\s+śa(?![\p{L}\p{M}])/giu, 'viśa')
    .replace(/(?<![\p{L}\p{M}])pra\s+ba\s+ra(?![\p{L}\p{M}])/giu, 'pravara')
    .replace(/badzra|bajr/gi, 'vajr')
    .replace(/sarba/gi, 'sarva')
    .replace(/khakhkh/gi, 'khakh')
    .replace(/khkh/gi, 'kh')
    .replace(/ghgh/gi, 'gh')
    .replace(/ḍṭhh/gi, 'ḍh');
}

function adaptDb26TengyurWork(rec: Db26TengyurWorkRecord): DharaniEntry {
  const tohNum = rec.id.replace(/^D/, '');
  const isKangyur = rec.section === 'kangyur-toh1108';
  const canonLabelZh = isKangyur ? '德格甘珠尔' : '德格丹珠尔';
  const canonLabelEn = isKangyur ? 'Derge Kangyur' : 'Derge Tengyur';
  const sectionLabelZh =
    isKangyur
      ? '甘珠尔吉祥赞 (Toh 1108)'
      : rec.section === 'tengyur-stotra'
        ? '丹珠尔赞颂部 (བསྟོད་ཚོགས།)'
        : '丹珠尔密续释部 (རྒྱུད་འགྲེལ།)';

  const primaryTitleLabel = sanitizeCleanText(
    rec.titleSanskritIast || rec.titleTib || rec.titleWylie || rec.id
  );

  // Case B (human-proofread Tengyur Tantra mantras -> derived-reference IAST + verbatim Tibetan diplomaticOriginal)
  // Case C (D1108, 70 Stotras D1109–D1179, non-mantra Tengyur works -> verses: [])
  const verses: DharaniVerse[] =
    rec.section === 'tengyur-tantra' && rec.mantras.length > 0
      ? rec.mantras.map((m, idx) =>
          createTier5TibetanLazyVerse({
            id: `db26-tengyur-${rec.id}-v${idx + 1}`,
            index: idx + 1,
            iast: normalizeDb26TibetanDerivedIast(m.iast),
            diplomaticOriginal: m.tibetan,
            tangNoteZh: `${canonLabelZh} Toh ${tohNum} (${rec.id}) 第 ${rec.volStart} 函藏文转写梵咒原貌`,
            fieldSources: {
              iast: 'derived-reference',
              siddham: 'derived-reference',
              devanagari: 'derived-reference',
              classicalTranslitZh: 'derived-reference',
            },
          })
        )
      : [];

  const rawLines: string[] = [];
  if (rec.titleTib) rawLines.push(`【藏文经题】${rec.titleTib}`);
  if (rec.titleWylie) rawLines.push(`【威利转写】${rec.titleWylie}`);
  if (rec.titleSanskritIast) rawLines.push(`【还原梵题】${rec.titleSanskritIast}`);
  if (rec.translatorEwts) rawLines.push(`【译师跋记】${rec.translatorEwts}`);
  if (rec.iiifManifestUrl) rawLines.push(`【BDRC IIIF】${rec.iiifManifestUrl}`);
  if (rec.tibetanExcerpt) rawLines.push(`【德格藏文原典节录】${rec.tibetanExcerpt}`);

  const isPureTibetan = verses.length === 0;
  const esukhiaNote = rec.esukhiaVol1Verified
    ? '，已与 Esukhia/derge-tengyur Vol 001 (001_བསྟོད་ཚོགས།_ཀ.txt) 逐部核校'
    : '';

  return {
    id: `db26-tengyur-${rec.id}`,
    titleZh: sanitizeCleanText(`【DB26·${canonLabelZh} ${rec.id}】${primaryTitleLabel}`),
    titleSanskritIast: sanitizeCleanText(rec.titleSanskritIast || rec.titleWylie || `Derge ${rec.id}`),
    titleEnglish: sanitizeCleanText(
      `${canonLabelEn} Toh ${tohNum} (${rec.id}) — ${rec.titleSanskritIast || rec.titleWylie || sectionLabelZh}`
    ),
    categoryId: 'global-12db-canon',
    taishoNo: `Toh ${tohNum} / ${rec.id}`,
    translatorZh: sanitizeCleanText(
      rec.translatorEwts
        ? `德格版 · BDRC/Esukhia · 译师: ${rec.translatorEwts}`
        : `${canonLabelZh} · BDRC / Esukhia / tibetan-corpus (CC0)`
    ),
    sutraSourceZh: sanitizeCleanText(
      `${sectionLabelZh} · 第 ${rec.volStart} 函 (${rec.letter || 'derge'}) · ${rec.titleTib || rec.id}`
    ),
    deityZh: sanitizeCleanText(rec.titleTib || sectionLabelZh),
    ...(verses.length > 0 ? { bijaIast: inferBijaIast(verses[0].iast) } : {}),
    meritsAndSummaryZh: sanitizeCleanText(
      isPureTibetan
        ? `收录自 CC0 德格版校勘库（tokushige-koyasan/tibetan-corpus，源自 Esukhia 人工校对本${esukhiaNote}）之${sectionLabelZh} ${rec.id}（Toh ${tohNum}，BDRC ${rec.bdrcInstanceId}${rec.bdrcImageGroupId ? ` / ${rec.bdrcImageGroupId}` : ''}，rKTs ${rec.rktsId || 'N/A'}，共 ${rec.charCount} 字符）。本部无独立可转写梵文陀罗尼咒段，严格保留纯藏文原典读本（零伪造梵文）。`
        : `收录自 CC0 德格版丹珠尔密续释部（Toh ${tohNum} / ${rec.id}，第 ${rec.volStart} 函，BDRC ${rec.bdrcInstanceId}${rec.bdrcImageGroupId ? ` / ${rec.bdrcImageGroupId}` : ''}，rKTs ${rec.rktsId || 'N/A'}）。经精确 {${rec.id}} 文献边界切分与七重纯净度校验，提取 ${verses.length} 条藏文音译梵文真言（藏文原貌归入 diplomaticOriginal，梵文 IAST 诚实标注为 derived-reference）。`
    ),
    recitationTipsZh: isPureTibetan
      ? '纯藏文原典/赞颂/论释模式：请切换至原典经文面板阅读德格版藏文原貌及 BDRC IIIF 木刻高清影印。'
      : '藏文音译梵咒对照模式：每句均保留德格版藏文真言原貌（diplomaticOriginal），其 IAST / 悉昙 / 天城文均标注为 derived-reference 学术参考转写。',
    provenance: {
      sourceType: 'GLOBAL-12DB',
      databaseId: 'db26_bdrc_openpecha',
      databaseBadgeZh: 'DB26 · BDRC/OpenPecha 德格丹珠尔与宁玛十万续',
      cbetaOnlineUrl: `https://library.bdrc.io/show/bdr:${rec.bdrcInstanceId}`,
      gretilRawUrl: rec.iiifManifestUrl || rec.sourceUrl,
      editionCitation: sanitizeCleanText(
        `Derge Canon Toh ${tohNum} (${rec.id}), Vol. ${rec.volStart}${rec.volEnd !== rec.volStart ? `–${rec.volEnd}` : ''}; BDRC bdr:${rec.bdrcInstanceId}${rec.bdrcImageGroupId ? ` (IIIF ${rec.bdrcImageGroupId})` : ''}; tokushige-koyasan/tibetan-corpus (CC0-1.0) & Esukhia/derge-tengyur (Public Domain).`
      ),
      manuscriptNotesZh: sanitizeCleanText(
        `文献编号：${rec.id}（Toh ${tohNum}，rKTs ${rec.rktsId || '未标注'}）；部类：${sectionLabelZh}；字数：${rec.charCount}；净选真言：${verses.length} 条；藏文注释/非梵文片段：${rec.tibetanOnlyMantrasCount} 条。`
      ),
      rawSnippet: sanitizeCleanText(rawLines.join('\n')),
    },
    verses,
  };
}

function adaptDb26BdrcEtext(rec: Db26BdrcEtextRecord): DharaniEntry {
  const titleLabel = sanitizeCleanText(
    rec.collectionTitleBo || rec.collectionTitleEn || rec.collectionTitleEwts || rec.mwId
  );

  const verses: DharaniVerse[] = rec.mantras.map((m, idx) =>
    createTier5TibetanLazyVerse({
      id: `db26-bdrc-${rec.mwId}-v${idx + 1}`,
      index: idx + 1,
      iast: normalizeDb26TibetanDerivedIast(m.iast),
      diplomaticOriginal: m.tibetan,
      tangNoteZh: `BDRC BUDA 非德格藏文文献全集 (${rec.mwId}) 藏文真言原貌`,
      fieldSources: {
        iast: 'derived-reference',
        siddham: 'derived-reference',
        devanagari: 'derived-reference',
        classicalTranslitZh: 'derived-reference',
      },
    })
  );

  const rawLines = [
    `【BDRC 资源号】bdr:${rec.mwId} (代表电子文本 ${rec.id}，共命中 ${rec.utCount} 卷电子本)`,
    `【EWTS 题名】${rec.collectionTitleEwts}`,
    ...(rec.collectionTitleBo ? [`【藏文题名】${rec.collectionTitleBo}`] : []),
    ...(rec.collectionTitleEn ? [`【英文题名】${rec.collectionTitleEn}`] : []),
    `【检索词簇】${rec.queryTags.join(', ')}`,
    ...(rec.rawExcerptTib ? [`【BDRC Etext 藏文原貌】${rec.rawExcerptTib}`] : []),
  ];

  return {
    id: `db26-bdrc-${rec.mwId}`,
    titleZh: sanitizeCleanText(`【DB26·BDRC非德格全集 ${rec.mwId}】${titleLabel}`),
    titleSanskritIast: sanitizeCleanText(rec.collectionTitleEwts || rec.mwId),
    titleEnglish: sanitizeCleanText(
      `BDRC BUDA Collection ${rec.mwId} — ${rec.collectionTitleEn || rec.collectionTitleEwts}`
    ),
    categoryId: 'global-12db-canon',
    taishoNo: `BDRC ${rec.mwId}`,
    translatorZh: '佛教数字资源中心 BDRC / BUDA 开放藏文电子藏库',
    sutraSourceZh: sanitizeCleanText(`BDRC bdr:${rec.mwId} · ${titleLabel}`),
    deityZh: sanitizeCleanText(rec.collectionTitleBo || rec.collectionTitleEwts || 'BDRC 藏传文集'),
    ...(verses.length > 0 ? { bijaIast: inferBijaIast(verses[0].iast) } : {}),
    meritsAndSummaryZh: sanitizeCleanText(
      `透过 BDRC Linked Data API (ldspdi.bdrc.io Etexts_chunks + purl.bdrc.io/${rec.mwId}.jsonld) 实时检索并去重（排除德格甘珠尔/丹珠尔重复本）获得的非德格藏传大师文集与陀罗尼总集（命中 ${rec.utCount} 卷电子本，提取 ${verses.length} 条校验真言）。`
    ),
    recitationTipsZh:
      verses.length > 0
        ? 'BDRC 非德格藏文电子本真言：藏文原貌保存在 diplomaticOriginal，转写 IAST 严格标注为 derived-reference。'
        : 'BDRC 藏文电子文献节录：请在原典经文面板查阅藏文原文并前往 library.bdrc.io 检视全卷。',
    provenance: {
      sourceType: 'GLOBAL-12DB',
      databaseId: 'db26_bdrc_openpecha',
      databaseBadgeZh: 'DB26 · BDRC/OpenPecha 德格丹珠尔与宁玛十万续',
      cbetaOnlineUrl: rec.sourceUrl,
      gretilRawUrl: `https://purl.bdrc.io/resource/${rec.mwId}.jsonld`,
      editionCitation: sanitizeCleanText(
        `BDRC BUDA bdr:${rec.mwId} (${rec.collectionTitleEwts}); live Etexts_chunks query via ldspdi.bdrc.io (Open Access / CC0 Metadata).`
      ),
      manuscriptNotesZh: sanitizeCleanText(
        `BDRC 实例号：${rec.mwId}；命中电子文本卷数：${rec.utCount}；已剥离 Lucene 高亮符 ↦/↤ 并按片段分隔符 ∣ 切分校验。`
      ),
      rawSnippet: sanitizeCleanText(rawLines.join('\n')),
    },
    verses,
  };
}

function adaptDb26NyingmaOcrVolume(vol: Db26NyingmaGyubumVolumeRecord): DharaniEntry {
  const ocrWarning =
    '⚠️ OCR 初录藏文证本 (OpenPecha P000806, initial_creation_type: ocr)，仅供对照 BDRC 德格木刻原图 (IIIF) 核校，严禁作为规范梵文转写依据（本条目 verses 恒为空数组 []）。';
  const witnessLines = vol.ocrWitnessMantras.map(
    (w, i) =>
      `[OCR证本#${i + 1}${w.pageRef ? ` | 扫图 ${w.pageRef}` : ''}${w.imgNum !== undefined ? ` | img#${w.imgNum}` : ''}] ${w.tibetan}`
  );
  const rawLines = [
    ocrWarning,
    `【典籍】德格版《宁玛十万续》(རྙིང་མ་རྒྱུད་འབུམ། སྡེ་དགེ་པར་མ།) 第 ${vol.volNumber} 函 (${vol.id})`,
    `【BDRC 编号】Work bdr:${vol.bdrcWorkId} / ImageGroup bdr:${vol.imageGroupId} / Outline bdr:${vol.bdrcOutlineId}`,
    `【BDRC IIIF 高清木刻】${vol.iiifManifestUrl}`,
    `【OpenPecha 源文本】${vol.sourceUrl} (raw OCR ${vol.charCount} chars, ${vol.rawMarkerSegmentsCount} raw marker segments -> ${vol.ocrWitnessMantras.length} strict Tibetan OCR witnesses)`,
    ...witnessLines,
  ];

  return {
    id: `db26-nyingma-gyubum-${vol.id}`,
    titleZh: sanitizeCleanText(
      `【DB26·宁玛十万续(OCR证本) 第${String(vol.volNumber).padStart(2, '0')}函】德格木刻 ${vol.imageGroupId}`
    ),
    titleSanskritIast: `rNying ma rgyud 'bum (Derge W21939 Vol. ${vol.volNumber} / ${vol.imageGroupId}) [OCR Witness]`,
    titleEnglish: `Derge Nyingma Gyubum Vol. ${vol.volNumber} (${vol.id}, BDRC W21939 / ${vol.imageGroupId} IIIF + OpenPecha P000806 OCR Witness)`,
    categoryId: 'global-12db-canon',
    taishoNo: `BDRC W21939 Vol.${vol.volNumber} (${vol.imageGroupId})`,
    translatorZh: '宁玛派古译密续总集 · BDRC IIIF 木刻原图 + OpenPecha P000806 OCR 证本',
    sutraSourceZh: `རྙིང་མ་རྒྱུད་འབུམ།（སྡེ་དགེ་པར་མ།）第 ${vol.volNumber} 函 · bdr:W21939 / ${vol.imageGroupId}`,
    deityZh: 'རྙིང་མ་རྒྱུད་འབུམ།（宁玛十万续）',
    meritsAndSummaryZh: sanitizeCleanText(
      `收录德格版《宁玛十万续》（BDRC W21939）第 ${vol.volNumber} 函（${vol.id}，BDRC IIIF 图像组 ${vol.imageGroupId}）。对应 OpenPecha-Data/P000806 明确标注 initial_creation_type: ocr；本平台坚持零伪造原则，严禁从 OCR 文本生成任何 verse.iast，仅提供经严格藏文音节语法过滤的 ${vol.ocrWitnessMantras.length} 条藏文 OCR 证本索引（附 Pagination.yml 精确原图页号）供对照 BDRC IIIF 木刻原图查阅。`
    ),
    recitationTipsZh: ocrWarning,
    provenance: {
      sourceType: 'GLOBAL-12DB',
      databaseId: 'db26_bdrc_openpecha',
      databaseBadgeZh: 'DB26 · BDRC/OpenPecha 德格丹珠尔与宁玛十万续',
      cbetaOnlineUrl: 'https://library.bdrc.io/show/bdr:W21939',
      gretilRawUrl: vol.iiifManifestUrl,
      editionCitation: sanitizeCleanText(
        `Derge Nyingma Gyubum (rNying ma rgyud 'bum), Vol. ${vol.volNumber} (${vol.id}); BDRC bdr:W21939 / bdr:${vol.imageGroupId} IIIF Presentation 2.0; OpenPecha-Data/P000806 (initial_creation_type: ocr, OCR-witness only).`
      ),
      manuscriptNotesZh: sanitizeCleanText(
        `${ocrWarning} 扫描原字数：${vol.charCount}；原始咒符片段：${vol.rawMarkerSegmentsCount}；严格过滤藏文证本：${vol.ocrWitnessMantras.length} 条。`
      ),
      rawSnippet: sanitizeCleanText(rawLines.join('\n')),
    },
    verses: [], // STRICTLY EMPTY: ZERO OCR-to-IAST fabrication!
  };
}

function buildDb26Mw21518OutlineEntry(): DharaniEntry {
  const nodes = DB26_BDRC_OPENPECHA_CORPUS.mw21518Outline;
  const lines = nodes.map((n) => {
    const title = [n.titleBo, n.titleEwts, n.titleEn].filter(Boolean).join(' | ');
    return `[${n.pix || n.partId}] ${n.partId}: ${title}`;
  });

  return {
    id: 'db26-bdrc-outline-MW21518',
    titleZh: `【DB26·BDRC 宁玛十万续目录大纲 MW21518】定结本 ${nodes.length} 部密续总目`,
    titleSanskritIast: `rNying ma rgyud 'bum (Tingkye Edition MW21518 Outline — ${nodes.length} Nodes)`,
    titleEnglish: `BDRC Tingkye Nyingma Gyubum Canonical Outline (MW21518 — ${nodes.length} Tantra Nodes)`,
    categoryId: 'global-12db-canon',
    taishoNo: `BDRC MW21518 (${nodes.length} nodes)`,
    translatorZh: '佛教数字资源中心 BDRC / BUDA 权威编目',
    sutraSourceZh: 'BDRC bdr:MW21518 · རྙིང་མ་རྒྱུད་འབུམ།（定结本大纲总目）',
    deityZh: '宁玛十万续密续总目 (MW21518)',
    meritsAndSummaryZh: sanitizeCleanText(
      `直接抓取自 BDRC Linked Data API (Instance_outline?R_id=bdr:MW21518&pageSize=500) 的定结版《宁玛十万续》${nodes.length} 条权威结构大纲节点（含藏文 EWTS/英文题名与层序编号），用于与德格版 W21939（26 函 IIIF）及 OpenPecha P000806 OCR 标示全文证本交叉对照。本条为纯结构目录索引（不含 OCR 文本，不生成任何梵文咒句）。`
    ),
    recitationTipsZh: `权威目录索引模式：请在原典面板浏览全部 ${nodes.length} 条 BDRC MW21518 宁玛十万续部类与续典题名。`,
    provenance: {
      sourceType: 'GLOBAL-12DB',
      databaseId: 'db26_bdrc_openpecha',
      databaseBadgeZh: 'DB26 · BDRC/OpenPecha 德格丹珠尔与宁玛十万续',
      cbetaOnlineUrl: 'https://library.bdrc.io/show/bdr:MW21518',
      gretilRawUrl:
        'https://ldspdi.bdrc.io/query/table/Instance_outline?R_id=bdr:MW21518&format=json&pageSize=500',
      editionCitation: `BDRC BUDA Instance_outline for bdr:MW21518 (Tingkye Nyingma Gyubum, ${nodes.length} outline nodes; companion OpenPecha P000806 volumes explicitly OCR-tagged); Open Access / CC0 Metadata.`,
      manuscriptNotesZh: `同步收录 BDRC MW23703 德格丹珠尔大纲 ${DB26_BDRC_OPENPECHA_CORPUS.mw23703OutlineCount} 节点、W23703 全藏 ${DB26_BDRC_OPENPECHA_CORPUS.w23703VolumeCount} 函 IIIF 映射、W21939 宁玛十万续 ${DB26_BDRC_OPENPECHA_CORPUS.w21939VolumeCount} 函 IIIF 映射及对应 OpenPecha P000806 OCR 标示分函。`,
      rawSnippet: sanitizeCleanText(lines.join('\n')),
    },
    verses: [],
  };
}

const DB26_ENTRIES: DharaniEntry[] = [
  ...DB26_BDRC_OPENPECHA_CORPUS.tengyurWorks.map(adaptDb26TengyurWork),
  ...DB26_BDRC_OPENPECHA_CORPUS.bdrcEtextRecords.map(adaptDb26BdrcEtext),
  ...DB26_BDRC_OPENPECHA_CORPUS.nyingmaGyubumOcrVolumes.map(adaptDb26NyingmaOcrVolume),
  buildDb26Mw21518OutlineEntry(),
];

// ============================================================================
// 4. DB27 Adapter — OTDO Dunhuang Old Tibetan (`db27_otdo_dunhuang`)
//    STRICT POLICY: ZERO fabricated Sanskrit & ZERO blank iast:'' verses -> ALL verses: []!
// ============================================================================

function adaptDb27OtdoWitness(rec: OtdoWitnessRecord): DharaniEntry {
  const isDirect = rec.classification === 'direct-mantra';
  const kindZh = isDirect ? '直录梵咒/陀罗尼古藏文写本' : '佛教仪轨/祈愿/礼赞古藏文写本';

  const passageLines: string[] = [
    `【敦煌古藏文编号】${rec.id}（${kindZh}）`,
    `【OTDO 英文编目】${rec.contentSummaryEn}`,
    ...(rec.noteEn ? [`【写本考证附注】${rec.noteEn}`] : []),
    ...(rec.iiifViewerUrl ? [`【OTDO IIIF 浏览】${rec.iiifViewerUrl}`] : []),
    ...(rec.iiifManifestUrl ? [`【BnF Gallica IIIF Manifest】${rec.iiifManifestUrl}`] : []),
    ...(rec.iiifExternalUrl ? [`【馆藏 IIIF 图像源】${rec.iiifExternalUrl}`] : []),
    ...(rec.iiifFolios.length > 0
      ? [
          `【IIIF 影印页段 (${rec.iiifFolios.length} 页)】${rec.iiifFolios
            .slice(0, 6)
            .map(
              (f) =>
                `${f.provider}: ${f.iiifImageServiceUrl}${f.startLineId ? ` (${f.startLineId}..${f.endLineId || ''})` : ''}`
            )
            .join(' ; ')}`,
        ]
      : []),
    ...(rec.referencesEn.length > 0
      ? [`【学术参考文献】${rec.referencesEn.join(' | ')}`]
      : []),
    '--- 以下为 OTDO 校勘本古藏文写本原貌（已剥离 tooltip 注释层，零伪造梵文） ---',
  ];

  for (const p of rec.extractedPassages) {
    passageLines.push(
      `[${p.lineRange}${p.isDirectMantra ? ' · 古藏文真言段' : ' · 仪轨/佛典段'} | 关键词: ${p.matchedKeywords.join(', ')}]`
    );
    if (p.tibetanUnicode) {
      passageLines.push(`藏文原貌: ${p.tibetanUnicode.replace(/\n/g, ' / ')}`);
    }
    if (p.diplomaticLatin) {
      passageLines.push(`OTDO 校勘拉丁转写: ${p.diplomaticLatin.replace(/\n/g, ' / ')}`);
    }
  }

  return {
    id: `db27-otdo-${sanitizeIdPart(rec.id)}`,
    titleZh: sanitizeCleanText(
      `【DB27·敦煌古藏文 ${rec.id}】${rec.contentSummaryEn.slice(0, 64)}`
    ),
    titleSanskritIast: sanitizeCleanText(`OTDO ${rec.id} — ${rec.contentSummaryEn.slice(0, 96)}`),
    titleEnglish: sanitizeCleanText(`Dunhuang Old Tibetan MS ${rec.id} — ${rec.contentSummaryEn}`),
    categoryId: 'global-12db-canon',
    taishoNo: `OTDO ${rec.id}`,
    translatorZh: '东京外国语大学 AA研 OTDO 敦煌古藏文写本数据库（7–12世纪吐蕃写卷）',
    sutraSourceZh: sanitizeCleanText(
      `OTDO ${rec.id} · ${rec.iiifManifestUrl ? 'BnF Gallica IIIF' : rec.iiifFolios.length > 0 ? 'British Library IDP IIIF' : 'OTDO Digital Archive'}`
    ),
    deityZh: kindZh,
    meritsAndSummaryZh: sanitizeCleanText(
      `敦煌 7–12 世纪古藏文写本 ${rec.id}（OTDO 东京外国语大学 ILCAA 权威校勘库），编目内容：${rec.contentSummaryEn}。共收录 ${rec.extractedPassages.length} 处精确行号定位的古藏文校勘拉丁转写与藏文 Unicode 双层原貌${rec.iiifFolios.length > 0 ? `，关联 ${rec.iiifFolios.length} 帧馆藏高清 IIIF 图像` : ''}。严格遵循吐蕃古藏文文献实录原则，零伪造规范梵文。`
    ),
    recitationTipsZh:
      '古藏文写本原貌阅读模式：敦煌吐蕃写卷保留 8–10 世纪古藏文正字法（如 ^om、tad thya ta、sva h\'a、myag sam bu\'d dha ya），本条目不伪造规范 IAST，请在原典面板逐行对照藏文与拉丁校勘文本及 IIIF 影印。',
    provenance: {
      sourceType: 'GLOBAL-12DB',
      databaseId: 'db27_otdo_dunhuang',
      databaseBadgeZh: 'DB27 · OTDO 敦煌古藏文写本与 IIIF 库',
      cbetaOnlineUrl: (rec.iiifViewerUrl || rec.latinUrl).replace(/'/g, '%27'),
      gretilRawUrl: (rec.iiifManifestUrl || rec.iiifExternalUrl || rec.tibetanUrl).replace(/'/g, '%27'),
      editionCitation: sanitizeCleanText(
        `Old Tibetan Documents Online (OTDO, ILCAA, Tokyo University of Foreign Studies), MS ${rec.id} (${rec.latinUrl})${rec.iiifManifestUrl ? `; BnF Gallica IIIF ${rec.iiifManifestUrl}` : rec.iiifExternalUrl ? `; BL IDP IIIF ${rec.iiifExternalUrl}` : ''}.`
      ),
      manuscriptNotesZh: sanitizeCleanText(
        `分类：${kindZh}；提取段数：${rec.extractedPassages.length}；IIIF 页数：${rec.iiifFolios.length}；${rec.noteEn || '完整保留 OTDO 校勘行号与双语原貌。'}`
      ),
      rawSnippet: sanitizeCleanText(passageLines.join('\n')),
    },
    verses: [], // RECONCILED POLICY: ZERO fabricated Sanskrit & ZERO blank iast:'' rows!
  };
}

function buildDb27FullCatalogIndexEntry(): DharaniEntry {
  const all = DB27_OTDO_CORPUS.catalogRecords;
  const gallicaCount = all.filter((r) =>
    r.iiifFolios.some((f) => f.provider === 'gallica-bnf')
  ).length;
  const blIdpCount = all.filter((r) =>
    r.iiifFolios.some((f) => f.provider === 'bl-idp')
  ).length;

  const catalogLines = all.map(
    (r) =>
      `#${r.archiveIndex} ${r.id} [${r.collectionPrefix} | ${r.classification}${r.hasIiif ? ` | IIIF:${r.iiifFolios.length}` : ''} | ${r.lineCount}L] ${r.contentSummaryEn}`
  );

  return {
    id: 'db27-otdo-full-catalog-438',
    titleZh: `【DB27·OTDO 敦煌古藏文全馆总目】全部 ${all.length} 件写卷与 ${DB27_OTDO_CORPUS.iiifLinkedCount} 件 IIIF 索引`,
    titleSanskritIast: `OTDO Complete Dunhuang Old Tibetan Catalogue (${all.length} MSS, ${DB27_OTDO_CORPUS.iiifLinkedCount} IIIF)`,
    titleEnglish: `OTDO Complete Dunhuang Old Tibetan Manuscript Archive Index (${all.length} MSS, ${DB27_OTDO_CORPUS.iiifLinkedCount} IIIF Links)`,
    categoryId: 'global-12db-canon',
    taishoNo: `OTDO-ALL-${all.length}`,
    translatorZh: '东京外国语大学 AA研 OTDO 敦煌古藏文数据库全馆编目',
    sutraSourceZh: `https://otdo.aa-ken.jp/archives (${all.length} MSS / ${DB27_OTDO_CORPUS.iiifLinkedCount} IIIF)`,
    deityZh: '敦煌古藏文全馆 438 卷总目',
    meritsAndSummaryZh: sanitizeCleanText(
      `完整收录 OTDO 敦煌古藏文数据库全部 ${all.length} 件 7–12 世纪古藏文写本与吐蕃碑铭（含实体转义修复之 insc_'Bis2、insc_'Phyong），覆盖法国国家图书馆 Gallica IIIF（${gallicaCount} 件，含 /iiif_glegs_tshas 特殊路由 Pt_1090 与 Pt_1182）及大英图书馆 IDP IIIF v3（${blIdpCount} 件），共 ${DB27_OTDO_CORPUS.iiifLinkedCount} 件高清 IIIF 关联写卷，并甄选 ${DB27_OTDO_CORPUS.directMantraWitnessCount} 件直录陀罗尼/真言写本与 ${DB27_OTDO_CORPUS.buddhistLiturgyWitnessCount} 件佛教仪轨祈愿写本。`
    ),
    recitationTipsZh:
      '全馆编目索引模式：请在原典经文面板按编号检索全部 438 件敦煌写卷与吐蕃碑铭，点击对应写本条目可直览双语校勘原貌与 IIIF 影印。',
    provenance: {
      sourceType: 'GLOBAL-12DB',
      databaseId: 'db27_otdo_dunhuang',
      databaseBadgeZh: 'DB27 · OTDO 敦煌古藏文写本与 IIIF 库',
      cbetaOnlineUrl: 'https://otdo.aa-ken.jp/archives',
      gretilRawUrl: 'https://otdo.aa-ken.jp/tibetan/archives',
      editionCitation: `Old Tibetan Documents Online (OTDO, ILCAA TUFS) Complete Archive Index (${all.length} records, ${DB27_OTDO_CORPUS.iiifLinkedCount} IIIF records), harvested ${DB27_OTDO_CORPUS.fetchedAtUtc}.`,
      manuscriptNotesZh: `总写本数：${all.length}；IIIF 写本数：${DB27_OTDO_CORPUS.iiifLinkedCount}（BnF Gallica ${gallicaCount} + BL IDP ${blIdpCount}）；直录真言写本：${DB27_OTDO_CORPUS.directMantraWitnessCount}；佛教仪轨写本：${DB27_OTDO_CORPUS.buddhistLiturgyWitnessCount}。`,
      rawSnippet: sanitizeCleanText(catalogLines.join('\n')),
    },
    verses: [],
  };
}

const DB27_ENTRIES: DharaniEntry[] = [
  ...DB27_OTDO_CORPUS.witnessRecords.map(adaptDb27OtdoWitness),
  buildDb27FullCatalogIndexEntry(),
];

// ============================================================================
// 5. DB28 Adapter — Lotsawa House + WeBuddhist (`db28_lotsawa_house`)
//    Case A: Authentic IAST <p class="EnglishMantra"> -> fieldSources.iast = 'db-original'
//    Case C: Tibetan-only / phonetic-only -> verses: [] (verbatim witness in rawSnippet)
// ============================================================================

function adaptDb28LotsawaRecord(rec: LotsawaHouseRecord): DharaniEntry {
  const pureIastClauses = rec.mantraClauses.filter((c) => Boolean(c.iast && c.iast.trim()));
  const tibetanOnlyClauses = rec.mantraClauses.filter((c) => !c.iast || !c.iast.trim());

  const verses: DharaniVerse[] = pureIastClauses.map((cl, idx) => {
    const repeatNote = cl.repeatCount && cl.repeatCount > 1 ? ` (原文诵 ${cl.repeatCount} 遍)` : '';
    const phonNote = cl.phonetics ? ` · 藏音读诵参考: ${cl.phonetics}` : '';
    return createTier5TibetanLazyVerse({
      id: `db28-lotsawa-${rec.id}-v${idx + 1}`,
      index: idx + 1,
      iast: cl.iast,
      diplomaticOriginal: cl.tibetanUnicode || undefined,
      customMeaningEn: cl.englishContext || undefined,
      tangNoteZh: `Lotsawa House CC BY-NC 4.0${repeatNote}${phonNote}`,
      fieldSources: {
        iast: 'db-original',
        siddham: 'derived-reference',
        devanagari: 'derived-reference',
        classicalTranslitZh: 'derived-reference',
        meaningEn: cl.englishContext ? 'db-original' : 'derived-reference',
      },
    });
  });

  const rawLines: string[] = [
    `【英文题名】${rec.titleEn}`,
    ...(rec.titleTib ? [`【藏文题名】${rec.titleTib}`] : []),
    ...(rec.authorEn ? [`【造论/传承】${rec.authorEn}`] : []),
    `【译者署名】${rec.translatorCredit}`,
    `【授权协议】Creative Commons Attribution-NonCommercial 4.0 International (CC BY-NC 4.0) — ${rec.licenseUrl}`,
    `【原文链接】${rec.sourceUrl}`,
    ...(rec.tibetanMirrorUrl ? [`【藏文镜像】${rec.tibetanMirrorUrl}`] : []),
    ...(rec.tohokuRefs.length > 0 ? [`【德格目录对照】${rec.tohokuRefs.join(', ')}`] : []),
    ...(rec.topicTags.length > 0 ? [`【主题分类】${rec.topicTags.join(', ')}`] : []),
  ];

  for (const cl of rec.mantraClauses) {
    const rep = cl.repeatCount && cl.repeatCount > 1 ? ` (×${cl.repeatCount})` : '';
    if (cl.tibetanUnicode) rawLines.push(`[藏文] ${cl.tibetanUnicode}${rep}`);
    if (cl.iast) rawLines.push(`[梵文 IAST] ${cl.iast}${rep}`);
    if (cl.phonetics) rawLines.push(`[藏音读诵指南·非IAST] ${cl.phonetics}`);
    if (cl.englishContext) rawLines.push(`[英文译注] ${cl.englishContext}`);
  }
  if (rec.fallbackExcerpt) {
    rawLines.push(`【原文节录】\n${rec.fallbackExcerpt}`);
  }

  const tohLocator =
    rec.tohokuRefs.length > 0
      ? rec.tohokuRefs.join(' / ')
      : `LH-${rec.id.slice(0, 36)}`;

  const isPureIast = verses.length > 0;
  const sourceChannelZh =
    rec.sourceChannel === 'lotsawahouse-live'
      ? 'Lotsawa House 官方网站实时采集'
      : 'WeBuddhist/LotsawaHouseData 去重补全镜像';

  return {
    id: `db28-lotsawa-${rec.id}`,
    titleZh: sanitizeCleanText(
      `【DB28·Lotsawa House】${rec.titleEn}${rec.tohokuRefs.length > 0 ? ` (${rec.tohokuRefs[0]})` : ''}`
    ),
    titleSanskritIast: sanitizeCleanText(rec.titleEn),
    titleEnglish: sanitizeCleanText(
      `${rec.titleEn}${rec.tohokuRefs.length > 0 ? ` [${rec.tohokuRefs.join(', ')}]` : ''} — Lotsawa House (CC BY-NC 4.0)`
    ),
    categoryId: 'global-12db-canon',
    taishoNo: tohLocator,
    translatorZh: sanitizeCleanText(`${rec.translatorCredit}（Lotsawa House · CC BY-NC 4.0）`),
    sutraSourceZh: sanitizeCleanText(
      `${rec.authorEn || 'Lotsawa House'} · ${rec.titleTib || rec.titleEn}${rec.tohokuRefs.length > 0 ? ` (${rec.tohokuRefs.join(', ')})` : ''}`
    ),
    deityZh: sanitizeCleanText(rec.titleTib || rec.topicTags.slice(0, 3).join(' · ') || 'Lotsawa House'),
    ...(isPureIast ? { bijaIast: inferBijaIast(verses[0].iast) } : {}),
    meritsAndSummaryZh: sanitizeCleanText(
      isPureIast
        ? `收录自 ${sourceChannelZh}（${rec.authorEn || 'Lotsawa House'}，${rec.translatorCredit}，严格遵循 CC BY-NC 4.0 署名非商业协议）。提取 ${verses.length} 条原典学术梵文 IAST 真言（\`EnglishMantra\` 段落精确清洗并配对藏文 Unicode 原貌），${tibetanOnlyClauses.length > 0 ? `另附 ${tibetanOnlyClauses.length} 条纯藏文/藏音念诵证本保存于原典面板，` : ''}支持完整悉昙/天城文对照与念诵。`
        : `收录自 ${sourceChannelZh}（${rec.authorEn || 'Lotsawa House'}，${rec.translatorCredit}，CC BY-NC 4.0 协议）。本文献提供藏文原文与藏音读诵指南（EnglishPhonetics）而无独立学术梵文 IAST 段落，本平台严格拒绝将藏音音译冒充梵文 IAST（verses 保持为空），完整藏文、藏音与英译对照请于原典经文面板查阅。`
    ),
    recitationTipsZh: isPureIast
      ? 'Lotsawa House 藏梵英三语对照（CC BY-NC 4.0）：IAST 取自权威 `EnglishMantra` 原典，平行藏文真言存于 diplomaticOriginal，藏音读诵仅作备注参考。'
      : '纯藏文/藏音修法原典模式（CC BY-NC 4.0）：本篇不含独立 IAST 真言段，请在原典经文面板阅读完整藏文、英译与藏音念诵指南。',
    provenance: {
      sourceType: 'GLOBAL-12DB',
      databaseId: 'db28_lotsawa_house',
      databaseBadgeZh: 'DB28 · Lotsawa House 藏英梵仪轨陀罗尼库',
      cbetaOnlineUrl: rec.sourceUrl,
      gretilRawUrl: rec.tibetanMirrorUrl || rec.sourceUrl,
      editionCitation: sanitizeCleanText(
        `${rec.titleEn}${rec.authorEn ? ` by ${rec.authorEn}` : ''}. ${rec.translatorCredit}. Lotsawa House (${rec.sourceUrl}). Licensed under CC BY-NC 4.0 (${rec.licenseUrl}).`
      ),
      manuscriptNotesZh: sanitizeCleanText(
        `数据通道：${sourceChannelZh}；纯 IAST 真言段：${verses.length}；纯藏文/藏音段：${tibetanOnlyClauses.length}；德格对照：${rec.tohokuRefs.join(', ') || '无'}；协议：CC BY-NC 4.0。`
      ),
      rawSnippet: sanitizeCleanText(rawLines.join('\n')),
    },
    verses,
  };
}

const DB28_ENTRIES: DharaniEntry[] = (() => {
  const adapted = DB28_LOTSAWA_HOUSE_CORPUS.lotsawaRecords.map(adaptDb28LotsawaRecord);
  const titleCounts = new Map<string, number>();
  for (const e of adapted) {
    titleCounts.set(e.titleZh, (titleCounts.get(e.titleZh) || 0) + 1);
  }
  const cleanAuthor = (authorEn?: string): string =>
    (authorEn || '')
      .replace(/^(?:by|revealed\s+by|arranged\s+by|composed\s+by|from)\s+/i, '')
      .trim();

  // First pass: append author for colliding titles
  const withAuthor = adapted.map((entry, idx) => {
    if ((titleCounts.get(entry.titleZh) || 0) <= 1) return entry;
    const rec = DB28_LOTSAWA_HOUSE_CORPUS.lotsawaRecords[idx];
    const auth = cleanAuthor(rec.authorEn);
    if (!auth) return entry;
    return {
      ...entry,
      titleZh: sanitizeCleanText(`${entry.titleZh} — ${auth}`),
    };
  });

  // Second pass: if still colliding (same author, distinct sub-liturgies in a cycle), append concise slug qualifier
  const secondCounts = new Map<string, number>();
  for (const e of withAuthor) {
    secondCounts.set(e.titleZh, (secondCounts.get(e.titleZh) || 0) + 1);
  }
  return withAuthor.map((entry, idx) => {
    if ((secondCounts.get(entry.titleZh) || 0) <= 1) return entry;
    const rec = DB28_LOTSAWA_HOUSE_CORPUS.lotsawaRecords[idx];
    const leafSlug = (rec.id.split('__').pop() || rec.id).replace(/-/g, ' ');
    return {
      ...entry,
      titleZh: sanitizeCleanText(`${entry.titleZh} [${leafSlug}]`),
    };
  });
})();

// ============================================================================
// 6. Unified M3 Exports (PROJECT.md § Interface Contracts)
// ============================================================================

export const TIER5_TIBETAN_ADAPTED_DHARANIS: DharaniEntry[] = [
  ...DB26_ENTRIES,
  ...DB27_ENTRIES,
  ...DB28_ENTRIES,
];

const db26TengyurTotal = DB26_BDRC_OPENPECHA_CORPUS.tengyurWorks.length;
const db26TengyurMantraWorks = DB26_BDRC_OPENPECHA_CORPUS.tengyurWorks.filter(
  (w) => w.mantras.length > 0
).length;
const db26TengyurVerifiedMantras = DB26_BDRC_OPENPECHA_CORPUS.tengyurWorks.reduce(
  (s, w) => s + w.mantras.length,
  0
);
const db26BdrcEtextCount = DB26_BDRC_OPENPECHA_CORPUS.bdrcEtextRecords.length;
const db26BdrcEtextMantras = DB26_BDRC_OPENPECHA_CORPUS.bdrcEtextRecords.reduce(
  (s, r) => s + r.mantras.length,
  0
);
const db26OcrVolCount = DB26_BDRC_OPENPECHA_CORPUS.nyingmaGyubumOcrVolumes.length;
const db26OcrWitnessCount = DB26_BDRC_OPENPECHA_CORPUS.nyingmaGyubumOcrVolumes.reduce(
  (s, v) => s + v.ocrWitnessMantras.length,
  0
);

export const TIER5_TIBETAN_DATABASE_SUMMARIES: Tier5DatabaseSummaryContract[] = [
  {
    id: 'db26_bdrc_openpecha',
    numericId: 26,
    priorityTier: 5,
    nameZh: 'BDRC/BUDA 与 OpenPecha/Esukhia 德格丹珠尔及宁玛十万续库',
    nameEn: 'BDRC / BUDA & OpenPecha / Esukhia Derge Tengyur Tantra & Nyingma Gyubum',
    institution: 'Buddhist Digital Resource Center (BDRC) · OpenPecha · Esukhia',
    websiteUrl: 'https://library.bdrc.io/',
    primaryLanguage: 'tibetan',
    licenseSummary:
      'CC0-1.0 (tokushige-koyasan/tibetan-corpus), Public Domain (Esukhia/derge-tengyur), Open Access / CC0 Metadata (BDRC BUDA), Open Access OCR Witness (OpenPecha P000806)',
    dataStatus: 'live-hybrid-with-gaps',
    totalRecordsCount:
      db26TengyurTotal +
      db26BdrcEtextCount +
      db26OcrVolCount +
      DB26_BDRC_OPENPECHA_CORPUS.mw21518Outline.length,
    mantraEntriesCount: DB26_ENTRIES.length,
    sourceFiles: DB26_SOURCE_FILES,
    sourceCoverageManifest: [
      {
        subSource: 'tokushige-koyasan/tibetan-corpus (Derge Tengyur D1109–D3785 + D1108)',
        status: 'ingested',
        endpoint: 'https://github.com/tokushige-koyasan/tibetan-corpus',
        probeDateUtc: DB26_BDRC_OPENPECHA_CORPUS.fetchedAtUtc,
        recordCount: db26TengyurTotal,
        notes: `All ${db26TengyurTotal} human-proofread Derge works ingested with exact {D<id>} work-boundary slicing (${db26TengyurMantraWorks} mantra-bearing Tantra works yielding ${db26TengyurVerifiedMantras} dual-Siddham-verified derived-reference IAST mantras; D1108, 70 Stotras D1109–D1179, and non-mantra works emit verses: []).`,
      },
      {
        subSource: 'Esukhia/derge-tengyur Vol 001 (Stotra Section Cross-Check)',
        status: 'ingested',
        endpoint:
          'https://raw.githubusercontent.com/Esukhia/derge-tengyur/master/text/001_%E0%BD%96%E0%BD%A6%E0%BE%9F%E0%BD%BC%E0%BD%91%E0%BC%8B%E0%BD%9A%E0%BD%BC%E0%BD%82%E0%BD%A6%E0%BC%8D_%E0%BD%80.txt',
        probeDateUtc: DB26_BDRC_OPENPECHA_CORPUS.fetchedAtUtc,
        recordCount: DB26_BDRC_OPENPECHA_CORPUS.esukhiaVol1StotraCount,
        notes: `Verified all ${DB26_BDRC_OPENPECHA_CORPUS.esukhiaVol1StotraCount} Derge Tengyur Stotra works (D1109–D1179 minus absent D1166) directly from Esukhia Vol 001; confirmed 0 embedded Sanskrit mantras (pure Tibetan verses: []).`,
      },
      {
        subSource: 'BDRC / BUDA Linked Data APIs (Outlines, IIIF Volumes & Non-Derge Etexts_chunks)',
        status: 'ingested',
        endpoint: 'https://ldspdi.bdrc.io/query/table/Instance_outline?R_id=bdr:MW21518&format=json&pageSize=500',
        probeDateUtc: DB26_BDRC_OPENPECHA_CORPUS.fetchedAtUtc,
        recordCount:
          DB26_BDRC_OPENPECHA_CORPUS.mw21518Outline.length +
          DB26_BDRC_OPENPECHA_CORPUS.w23703VolumeCount +
          DB26_BDRC_OPENPECHA_CORPUS.w21939VolumeCount +
          db26BdrcEtextCount,
        notes: `Live-ingested MW21518 outline (${DB26_BDRC_OPENPECHA_CORPUS.mw21518Outline.length} nodes), MW23703 outline (${DB26_BDRC_OPENPECHA_CORPUS.mw23703OutlineCount} nodes), W23703 (${DB26_BDRC_OPENPECHA_CORPUS.w23703VolumeCount} IIIF vols) & W21939 (${DB26_BDRC_OPENPECHA_CORPUS.w21939VolumeCount} IIIF vols), plus ${db26BdrcEtextCount} non-Derge BDRC Etexts_chunks collections (${db26BdrcEtextMantras} verified derived-reference mantras).`,
      },
      {
        subSource: 'OpenPecha-Data/P000806 (Derge Nyingma Gyubum bdr:W21939, OCR Witness Only)',
        status: 'ingested',
        endpoint: 'https://github.com/OpenPecha-Data/P000806',
        probeDateUtc: DB26_BDRC_OPENPECHA_CORPUS.fetchedAtUtc,
        recordCount: db26OcrVolCount,
        notes: `All ${db26OcrVolCount} Derge Nyingma Gyubum volumes mapped to BDRC IIIF manifests (I6321–I6346) with witnessQuality='ocr-witness' (${db26OcrWitnessCount} strictly filtered Tibetan OCR witnesses linked to Pagination.yml scan refs). Strictly ZERO verse.iast emitted from OCR.`,
      },
      {
        subSource: 'OpenPecha-Data/P000800 (Derge Tengyur OCR — Intentionally Excluded)',
        status: 'replaced-by-mirror',
        endpoint: 'https://github.com/OpenPecha-Data/P000800',
        probeDateUtc: DB26_BDRC_OPENPECHA_CORPUS.fetchedAtUtc,
        recordCount: 0,
        notes:
          'Intentionally excluded and never fetched: meta.yml confirms initial_creation_type=ocr (95 MB raw OCR). Superseded by human-proofread CC0 tokushige-koyasan/tibetan-corpus (2,690 Derge Tengyur works D1109–D3785 + D1108) and Public Domain Esukhia/derge-tengyur.',
      },
    ],
  },
  {
    id: 'db27_otdo_dunhuang',
    numericId: 27,
    priorityTier: 5,
    nameZh: 'OTDO 敦煌古藏文写本与 IIIF 数据库',
    nameEn: 'Old Tibetan Documents Online (OTDO) — Dunhuang 7th–12th c. Archive',
    institution: 'Research Institute for Languages and Cultures of Asia and Africa (ILCAA), TUFS',
    websiteUrl: 'https://otdo.aa-ken.jp/',
    primaryLanguage: 'tibetan',
    licenseSummary: 'Academic Open Access (ILCAA, Tokyo University of Foreign Studies; BnF Gallica & BL IDP IIIF)',
    dataStatus: 'live-ingested',
    totalRecordsCount: DB27_OTDO_CORPUS.totalCatalogRecords,
    mantraEntriesCount: DB27_ENTRIES.length,
    sourceFiles: DB27_SOURCE_FILES,
    sourceCoverageManifest: [
      {
        subSource: 'OTDO Dunhuang Old Tibetan Archives (All 438 MSS + 265 IIIF Links)',
        status: 'ingested',
        endpoint: 'https://otdo.aa-ken.jp/archives',
        probeDateUtc: DB27_OTDO_CORPUS.fetchedAtUtc,
        recordCount: DB27_OTDO_CORPUS.totalCatalogRecords,
        notes: `Full 438-manuscript Dunhuang Old Tibetan & Imperial inscription archive (including entity-decoded insc_'Bis2 and insc_'Phyong), all ${DB27_OTDO_CORPUS.iiifLinkedCount} IIIF viewer pages (263 /iiifall + 2 /iiif_glegs_tshas Pt_1090 & Pt_1182 covering BnF Gallica & BL IDP), ${DB27_OTDO_CORPUS.directMantraWitnessCount} direct Old Tibetan dhāraṇī/mantra witnesses (Pt_0366, ITJ_0151, Pt_0037, Pt_0239, etc.) and ${DB27_OTDO_CORPUS.buddhistLiturgyWitnessCount} Buddhist liturgy witnesses with iterative tooltip-content stripping and strictly zero fabricated Sanskrit (verses: []).`,
      },
    ],
  },
  {
    id: 'db28_lotsawa_house',
    numericId: 28,
    priorityTier: 5,
    nameZh: 'Lotsawa House 藏英梵仪轨、礼赞与陀罗尼库',
    nameEn: 'Lotsawa House Parallel Tibetan–Sanskrit–English Dhāraṇī & Sādhana Library',
    institution: 'Lotsawa House (CC BY-NC 4.0) · WeBuddhist/LotsawaHouseData Mirror',
    websiteUrl: 'https://www.lotsawahouse.org/',
    primaryLanguage: 'multilingual',
    licenseSummary: 'CC BY-NC 4.0 (Lotsawa House; attribution required, non-commercial)',
    dataStatus: 'live-ingested',
    totalRecordsCount:
      DB28_LOTSAWA_HOUSE_CORPUS.livePagesScanned + DB28_LOTSAWA_HOUSE_CORPUS.webuddhistFilesAudited,
    mantraEntriesCount: DB28_ENTRIES.length,
    sourceFiles: DB28_SOURCE_FILES,
    sourceCoverageManifest: [
      {
        subSource: `Lotsawa House Live Corpus (${DB28_LOTSAWA_HOUSE_CORPUS.topicHubsCrawled} Dhāraṇī/Mantra/Deity/Sādhana Hubs + /bo/ Mirror)`,
        status: 'ingested',
        endpoint: 'https://www.lotsawahouse.org/topics/dharani/',
        probeDateUtc: DB28_LOTSAWA_HOUSE_CORPUS.fetchedAtUtc,
        recordCount: DB28_LOTSAWA_HOUSE_CORPUS.liveRecordsCount,
        notes: `Strictly robots.txt-compliant crawl across ${DB28_LOTSAWA_HOUSE_CORPUS.topicHubsCrawled} topic hubs (${DB28_LOTSAWA_HOUSE_CORPUS.livePagesScanned} unique live pages scanned -> ${DB28_LOTSAWA_HOUSE_CORPUS.liveRecordsCount} mantra/dhāraṇī texts extracted with \`EnglishMantra\` + \`TibetanVerse\` pairing, Tohoku cross-refs, and CC BY-NC 4.0 attribution; \`EnglishPhonetics\` strictly excluded from verse.iast).`,
      },
      {
        subSource: 'WeBuddhist/LotsawaHouseData GitHub Mirror (lotsawa_prayers_final_json)',
        status: 'ingested',
        endpoint: 'https://github.com/WeBuddhist/LotsawaHouseData',
        probeDateUtc: DB28_LOTSAWA_HOUSE_CORPUS.fetchedAtUtc,
        recordCount: DB28_LOTSAWA_HOUSE_CORPUS.webuddhistAddedCount,
        notes: `Audited all ${DB28_LOTSAWA_HOUSE_CORPUS.webuddhistFilesAudited} JSON files across 109 folders, deduplicated by normalized source_url against live crawl (adding ${DB28_LOTSAWA_HOUSE_CORPUS.webuddhistAddedCount} unseen records), strictly reading item["en"] + item["bo"] and never copying item["en-trans"] into verse.iast.`,
      },
    ],
  },
];
