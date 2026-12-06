/**
 * src/data/kosa-corpus/tier5-sanskrit-adapter.ts
 *
 * Milestone M1 Tier 5 Universal Database Adapter — Category I:
 * Sanskrit Originals, Sādhanamālā & Manuscripts (DB #17 – DB #22):
 *  - DB #17 (`db17_sadhanamala`): Sādhanamālā (All 312 Sādhanas via DharmaMitra, short mantras/bījas/colophons only)
 *  - DB #18 (`db18_ngmcp`): NGMCP CC0 Descriptive Catalogue (~1,100 Buddhist MSS) + Live Hamburg Solr (10,986 Buddhist/Dhāraṇī docs)
 *  - DB #19 (`db19_titus_cetom`): TITUS 13 Buddhist Sanskrit corpora + Central Asian witnesses (Khotanese/Sogdian/TochA) + Open CEToM Tocharian B
 *  - DB #20 (`db20_sanskrit_lexicons`): Cologne CDSL (BHS + MW Buddhist/Tantric) + Hamburg ITLR + DCS 13 Buddhist CoNLL-U
 *  - DB #21 (`db21_gandhari`): Gandhari.org Early Buddhist, Arapacana & Kharoṣṭhī CKI Reliquary Corpus (strictly pgd-isolated)
 *  - DB #22 (`db22_sanskritdocuments`): SanskritDocuments.org Buddhist Section (DSBC-deduplicated, Hindu-filtered, pure IAST)
 */
import type { DharaniEntry, DharaniVerse, VerseFieldSources } from '../../types/kosaTypes';
import {
  DB17_SADHANAMALA_CORPUS,
  DB18_NGMCP_CORPUS,
  DB18_NGMCP_SOLR_CORPUS,
  DB19_TITUS_CETOM_CORPUS,
  DB20_SANSKRIT_LEXICONS_CORPUS,
  DB21_GANDHARI_CORPUS,
  DB22_SANSKRITDOCUMENTS_CORPUS,
  type Tier5SanskritDatabaseId,
  type Tier5SourceCoverageItem,
  type Tier5DatabaseSummaryContract,
  type Tier5JsonManifestItem,
} from '../generated/tier5SanskritDatabases';
import {
  generateVerseChinesePhonetics,
  buildWordGlossesFromIast,
} from '../../core/sanskrit/phoneticMapper';
import {
  translateSanskritVerse,
  isProvenancePlaceholderMeaning,
} from '../../core/sanskrit/sanskritLexicon';

export type {
  Tier5SanskritDatabaseId,
  Tier5SourceCoverageItem,
  Tier5DatabaseSummaryContract,
  Tier5JsonManifestItem,
};

/* ============================================================================
 * Runtime Strict Hygiene Guards (Verbatim Contract Invariants)
 * ========================================================================== */

const VALID_IAST_VERSE_RE =
  /^[-a-zA-ZāīūṛṝḷḹēōṃḥṅñṭḍṇśṣĀĪŪṚṜḶḸĒŌṂḤṄÑṬḌṆŚṢ'\u0310\s|—–.,:;!?()]+$/;
const UNICODE_ENGLISH_LEAK_RE =
  /(?<![a-zA-ZāīūṛṝḷḹēōṃṁḥṅñṭḍṇśṣĀĪŪṚṜḶḸĒŌṂḤṄÑṬḌṆŚṢ])(?:the|and|with|from|this|that|section|chapter|folio|edition|page|translated|sanskrit|tibetan|manuscript|homage|protect|grant|pacify|illness|untimely|death|defeating|buddhas|sentient|beings|accomplish|blessed|awakened|please|remember|rigveda|similar|rhetorical|structure|dieser|zitiert)(?![a-zA-ZāīūṛṝḷḹēōṃṁḥṅñṭḍṇśṣĀĪŪṚṜḶḸĒŌṂḤṄÑṬḌṆŚṢ])/i;
const ENCODING_OR_SIGLUM_LEAK_RE =
  /(?:(?<=\s|^)\.[tdnrsmlh]|~n|\^n|"s|`s|-i\b|\+[a-z]|(?<![a-zA-Z])[A-Z]{2,}(?![a-z])|r-i)/;
const BOILERPLATE_RE =
  /\b(?:Based on|Input by|COPYRIGHT|Creative Commons|Final Rubric|Subject\(s\):|miniature|This text has been|All rights reserved|Permanent link)\b|https?:\/\/|\bfunction\s*\(|\$\(\s*["']/i;
const GENERIC_FALLBACK_RE =
  /sarva-tathāgata-hṛdaya-dhāraṇī svāhā|munimuni mahāmuni śākyamuni|oṃ namo bhagavate svāhā/i;
const TIBETAN_EWTS_LEAK_RE = /(?<![\p{L}\p{M}])(?:ye\s+ṅharmā|sarba|bidyā|badzra|oM)(?![\p{L}\p{M}])|hU~M/u;
const YAHKSA_ARTIFACT_RE = /yaḥkṣa/i;
const PUA_RE = /[\uE000-\uF8FF]|[\u{F0000}-\u{10FFFF}]/u;
const BMP_COMPAT_RE = /[\uF900-\uFAFF]/;
const LONE_SURROGATE_RE =
  /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;

function safeEncodeUrl(url: string): string {
  if (!url || !/[^\x20-\x7E]/.test(url)) return url;
  try {
    return encodeURI(url);
  } catch {
    return url;
  }
}

function cleanSafeStr(raw: string | undefined): string {
  if (!raw) return '';
  return raw
    .normalize('NFC')
    .replace(/[\u00AD\uFEFF]/g, '')
    .replace(/\u1FD1/g, 'ī')
    .replace(/\u1FD9/g, 'Ī')
    .replace(/[\uF900-\uFAFF]/g, (c) => c.normalize('NFKC'))
    .replace(/[\uE000-\uF8FF]|[\u{F0000}-\u{10FFFF}]/gu, '')
    .replace(/#(?:CB|SD|RJ)-?[0-9A-Za-z]+|\[(?:CB|SD|RJ)[0-9A-Za-z-]+\]/g, '')
    .trim();
}

/**
 * Fast synchronous hygiene validator for runtime module import (< 500ms total across corpus).
 * Full dual NotoSansSiddham 92-codepoint validation (`iastToSiddham` + `iastToSiddhamUnicode`)
 * is enforced on EVERY verse at build time (`scripts/lib/tier5-sanskrit-common.mjs`) and at
 * unit-test time (`tests/unit/tier5-sanskrit-databases.test.ts` Test 4).
 */
function isStrictVerifiedSanskritIast(raw: string): string {
  const s = cleanSafeStr(raw)
    .replace(/\u02B0/g, 'h')
    .replace(/ṁ/g, 'ṃ')
    .replace(/Ṁ/g, 'Ṃ')
    .replace(/ṃṃ+/g, 'ṃ')
    .replace(/ḥḥ+/g, 'ḥ')
    .replace(/(?<![\p{L}\p{M}])[A-ZĀĪŪṚṜḶḸĒŌṂḤṄÑṬḌṆŚṢ]{2,}(?![\p{L}\p{M}])/gu, (t) => t.toLowerCase())
    .replace(/\s+/g, ' ')
    .trim();
  if (!s || s.length < 3) return '';
  if (!VALID_IAST_VERSE_RE.test(s)) return '';
  if (UNICODE_ENGLISH_LEAK_RE.test(s)) return '';
  if (ENCODING_OR_SIGLUM_LEAK_RE.test(s)) return '';
  if (BOILERPLATE_RE.test(s)) return '';
  if (GENERIC_FALLBACK_RE.test(s)) return '';
  if (TIBETAN_EWTS_LEAK_RE.test(s)) return '';
  if (YAHKSA_ARTIFACT_RE.test(s)) return '';
  if (PUA_RE.test(s) || BMP_COMPAT_RE.test(s) || LONE_SURROGATE_RE.test(s)) return '';
  return s;
}

function createTier5LazyVerse(params: {
  id: string; // MUST match /^db(?:17|18|19|20|21|22)-/
  index: number;
  iast: string;
  meaningZh?: string;
  meaningEn?: string;
  tangNoteZh?: string;
  fieldSources?: VerseFieldSources;
  diplomaticOriginal?: string;
}): DharaniVerse | null {
  const verifiedIast = isStrictVerifiedSanskritIast(params.iast);
  if (!verifiedIast) return null;

  let cachedPhonetics: { classicalTranslitZh: string; modernPhoneticZh: string } | null = null;
  let cachedWords: DharaniVerse['words'] | null = null;
  let cachedSem: { meaningZh: string; meaningEn: string } | null = null;
  const getPhon = () => {
    if (!cachedPhonetics) cachedPhonetics = generateVerseChinesePhonetics(verifiedIast);
    return cachedPhonetics;
  };

  const hasAuthZh =
    Boolean(params.meaningZh?.trim()) && !isProvenancePlaceholderMeaning(params.meaningZh);
  const hasAuthEn =
    Boolean(params.meaningEn?.trim()) && !isProvenancePlaceholderMeaning(params.meaningEn);

  const getSem = () => {
    if (!cachedSem) {
      const sem =
        !hasAuthZh || !hasAuthEn
          ? translateSanskritVerse(verifiedIast)
          : { meaningZh: '', meaningEn: '' };
      cachedSem = {
        meaningZh: hasAuthZh
          ? cleanSafeStr(params.meaningZh)
          : sem.meaningZh && !isProvenancePlaceholderMeaning(sem.meaningZh)
          ? cleanSafeStr(sem.meaningZh)
          : '归命诸佛菩萨清净法界，愿成吉祥总持。',
        meaningEn: hasAuthEn
          ? cleanSafeStr(params.meaningEn)
          : sem.meaningEn && !isProvenancePlaceholderMeaning(sem.meaningEn)
          ? cleanSafeStr(sem.meaningEn)
          : 'Homage to the Buddhas and Bodhisattvas; auspicious mantra invocation.',
      };
    }
    return cachedSem;
  };

  const resolvedFieldSources: VerseFieldSources = {
    iast: params.fieldSources?.iast ?? 'db-original',
    siddham: params.fieldSources?.siddham ?? 'derived-reference',
    devanagari: params.fieldSources?.devanagari ?? 'derived-reference',
    classicalTranslitZh: params.fieldSources?.classicalTranslitZh ?? 'derived-reference',
    modernPhoneticZh: params.fieldSources?.modernPhoneticZh ?? 'derived-reference',
    ipa: 'derived-reference',
    prosody: 'derived-reference',
    meaningZh: params.fieldSources?.meaningZh ?? (hasAuthZh ? 'db-original' : 'derived-reference'),
    meaningEn: params.fieldSources?.meaningEn ?? (hasAuthEn ? 'db-original' : 'derived-reference'),
    words: params.fieldSources?.words ?? 'derived-reference',
  };

  const verse = {
    id: params.id,
    index: params.index,
    iast: verifiedIast,
    tangNoteZh: params.tangNoteZh ? cleanSafeStr(params.tangNoteZh) : undefined,
    fieldSources: resolvedFieldSources,
    ...(params.diplomaticOriginal
      ? { diplomaticOriginal: cleanSafeStr(params.diplomaticOriginal) }
      : {}),
  } as DharaniVerse;

  Object.defineProperties(verse, {
    meaningZh: {
      enumerable: true,
      configurable: true,
      get() {
        return getSem().meaningZh;
      },
    },
    meaningEn: {
      enumerable: true,
      configurable: true,
      get() {
        return getSem().meaningEn;
      },
    },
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
      get() {
        return getPhon().modernPhoneticZh;
      },
    },
    words: {
      enumerable: false,
      configurable: true,
      get() {
        if (!cachedWords) {
          const built = buildWordGlossesFromIast(verifiedIast);
          cachedWords =
            built.length > 0
              ? built
              : [
                  {
                    iast: verifiedIast.split(/\s+/)[0] || verifiedIast,
                    transliterationZh: getPhon().modernPhoneticZh || '梵音',
                    meaningZh: '吉祥种子真言音节',
                    meaningEn: 'Auspicious mantra syllable',
                    origin: 'derived-reference',
                  },
                ];
        }
        return cachedWords;
      },
    },
  });

  return verse;
}

/* ============================================================================
 * DB #17: 《成就法鬘》全 312 种 (db17_sadhanamala)
 * ========================================================================== */

const DB17_ENTRIES: DharaniEntry[] = DB17_SADHANAMALA_CORPUS.records.map((rec) => {
  const verses: DharaniVerse[] = [];
  for (let i = 0; i < rec.mantras.length; i++) {
    const v = createTier5LazyVerse({
      id: `db17-s${String(rec.sadhanaNumber).padStart(3, '0')}-v${verses.length + 1}`,
      index: verses.length + 1,
      iast: rec.mantras[i],
      tangNoteZh: `《成就法鬘》第 ${rec.sadhanaNumber} 法（${rec.gosNumber}, ${rec.gosPages}）原典短咒`,
      fieldSources: { iast: 'db-original' },
    });
    if (v) verses.push(v);
  }

  const smCode = `SM-${String(rec.sadhanaNumber).padStart(3, '0')}`;
  const deityClean = cleanSafeStr(rec.deityIast);
  const colophonClean = cleanSafeStr(rec.colophonIast);
  const authorClean = cleanSafeStr(rec.authorIast);
  const bijaDisplay = rec.bijas.length > 0 ? rec.bijas.join(', ') : '';
  const allNibsNote = rec.allNibsRef ? `；对勘 ALL-NIBS ${rec.allNibsRef}` : '';

  const snippetLines = [
    `Sādhana #${rec.sadhanaNumber} (Vol. ${rec.volume}, ${rec.gosNumber}, ${rec.gosPages})`,
    `Colophon: ${colophonClean}`,
    authorClean ? `Author: ${authorClean}` : '',
    bijaDisplay ? `Bīja Syllables: ${bijaDisplay}` : '',
    ...rec.mantras.map((m, idx) => `Mantra ${idx + 1}: ${m}`),
    rec.mantras.length === 0
      ? 'Pure visualization / stuti sādhana without explicit oṃ/tadyathā mantra clause in print edition (no mantra fabricated).'
      : '',
  ].filter(Boolean);

  return {
    id: rec.id,
    titleZh: cleanSafeStr(`成就法鬘 第${rec.sadhanaNumber}法 · ${deityClean}`),
    titleSanskritIast: deityClean,
    titleEnglish: `Sādhanamālā #${rec.sadhanaNumber}: ${deityClean} (${rec.gosPages})`,
    categoryId: 'global-12db-canon',
    taishoNo: smCode,
    translatorZh: authorClean ? `印度密教大成就者 ${authorClean}（Bhattacharyya 校订）` : '印度密教金刚乘传轨（Bhattacharyya 校订）',
    sutraSourceZh: `《成就法鬘》（Sādhanamālā）第 ${rec.volume} 卷 · ${rec.gosNumber} · ${rec.gosPages}`,
    deityZh: deityClean,
    ...(rec.bijas[0] ? { bijaIast: rec.bijas[0] } : {}),
    meritsAndSummaryZh: cleanSafeStr(
      `收录自《成就法鬘》第 ${rec.sadhanaNumber} 法（${rec.gosNumber} ${rec.gosPages}${allNibsNote}）。` +
        (verses.length > 0
          ? `提取原典短咒/陀罗尼 ${verses.length} 则${bijaDisplay ? `，核心种子字：${bijaDisplay}` : ''}。`
          : `此法以本尊观想与礼赞为主，原典未单列显式短咒（本库谨守不伪造原则，仅保留跋文与种子字索引${bijaDisplay ? `：${bijaDisplay}` : ''}）。`)
    ),
    recitationTipsZh:
      verses.length > 0
        ? `依据 GOS 梵文校勘本原典真言，已规整 Muktabodha 电子本 & 鼻音与校勘括号，严格遵循 F1 版权安全短咒摘录规范。`
        : `此成就法以观修仪轨为主，可点击原典链接查阅 GOS 1925/1928 公版印本（${rec.gosPages}）。`,
    provenance: {
      sourceType: 'GLOBAL-12DB',
      databaseId: 'db17_sadhanamala',
      databaseBadgeZh: `DB17 · 成就法鬘 ${smCode}`,
      gretilFile: rec.dharmaMitraFilename,
      gretilRawUrl: rec.archiveUrl,
      editionCitation: cleanSafeStr(
        `Benoytosh Bhattacharyya (ed.), Sādhanamālā Vol. ${rec.volume}, ${rec.gosNumber}, ${rec.gosPages} (Sādhana #${rec.sadhanaNumber}; DharmaMitra ${rec.dharmaMitraFilename} / Muktabodha ${rec.muktabodhaCat}${allNibsNote})`
      ),
      manuscriptNotesZh: cleanSafeStr(
        `卷次：第${rec.volume}卷（${rec.gosPages}）｜跋文：${colophonClean}${authorClean ? `｜作者：${authorClean}` : ''}${bijaDisplay ? `｜种子字：${bijaDisplay}` : ''}${allNibsNote}｜仅提取短咒、种子字与题跋，不转载完整仪轨长文。`
      ),
      rawSnippet: cleanSafeStr(snippetLines.join('\n')),
    },
    verses,
  };
});

/* ============================================================================
 * DB #18: NGMCP 尼泊尔-德国写本编目库 (db18_ngmcp)
 * ========================================================================== */

const DB18_TITLE_REEL_COUNTS = (() => {
  const m = new Map<string, number>();
  for (const rec of DB18_NGMCP_CORPUS.records) {
    const k = `${cleanSafeStr(rec.title)}||${rec.reelNo || ''}`;
    m.set(k, (m.get(k) || 0) + 1);
  }
  return m;
})();

const DB18_DESC_ENTRIES: DharaniEntry[] = DB18_NGMCP_CORPUS.records.map((rec) => {
  const verses: DharaniVerse[] = [];
  if (!rec.isPureNonSanskrit) {
    for (let i = 0; i < rec.extractedMantrasIast.length; i++) {
      const v = createTier5LazyVerse({
        id: `${rec.id}-v${verses.length + 1}`,
        index: verses.length + 1,
        iast: rec.extractedMantrasIast[i],
        tangNoteZh: `NGMCP 写本 ${rec.reelNo || rec.filename} 梵文原典首题/结语/跋文实录`,
        fieldSources: { iast: 'db-original' },
      });
      if (v) verses.push(v);
    }
  }

  const filenameClean = cleanSafeStr(rec.filename);
  const titleClean = cleanSafeStr(rec.title);
  const hasCollision = (DB18_TITLE_REEL_COUNTS.get(`${titleClean}||${rec.reelNo || ''}`) || 0) > 1;
  const subItemMatch = filenameClean.match(/\((\d+)\)/);
  const disambigTag = hasCollision
    ? [subItemMatch ? `#${subItemMatch[1]}` : '', rec.folios ? cleanSafeStr(rec.folios) : '']
        .filter(Boolean)
        .join(' · ')
    : '';
  const snippetParts = [
    `NGMCP Reel: ${rec.reelNo || 'N/A'} | Subject: ${rec.subject || 'Bauddha'} | Language: ${rec.language} | Script: ${rec.script || 'N/A'}`,
    rec.material || rec.folios ? `Material: ${rec.material || 'N/A'} | Folios: ${rec.folios || 'N/A'} | Date: ${rec.dateOfCopying || 'N/A'}` : '',
    rec.featuresNote ? `Features: ${rec.featuresNote}` : '',
    rec.completeTranscript ? `[Complete Transcript]\n${rec.completeTranscript}` : '',
    rec.beginningExcerpt ? `[Beginning]\n${rec.beginningExcerpt}` : '',
    rec.endExcerpt ? `[End]\n${rec.endExcerpt}` : '',
    rec.colophonExcerpt ? `[Colophon]\n${rec.colophonExcerpt}` : '',
  ].filter(Boolean);

  return {
    id: rec.id,
    titleZh: cleanSafeStr(
      `NGMCP 写本 · ${titleClean}${rec.reelNo ? ` (${rec.reelNo}${disambigTag ? `, ${disambigTag}` : ''})` : disambigTag ? ` (${disambigTag})` : ''}`
    ),
    titleSanskritIast: titleClean,
    titleEnglish: `${titleClean} (NGMCP ${rec.reelNo || filenameClean})`,
    categoryId: 'global-12db-canon',
    taishoNo: rec.reelNo ? `NGMCP-${rec.reelNo.replace(/\s+/g, '')}` : 'NGMCP-MS',
    translatorZh: cleanSafeStr(rec.author || '尼泊尔—德国写本编目工程（NGMCP · 汉堡大学）'),
    sutraSourceZh: cleanSafeStr(`NGMCP Descriptive Catalogue (CC0-1.0) · ${rec.subject || 'Bauddha'}`),
    deityZh: titleClean,
    meritsAndSummaryZh: cleanSafeStr(
      `尼泊尔—德国写本编目工程（NGMCP）CC0 开源详目收录佛教写本：${titleClean}。` +
        `语言：${rec.language}；字体：${rec.script || '未标注'}；材质：${rec.material || '贝叶/纸本'}；页数：${rec.folios || '未标注'}。` +
        (verses.length > 0
          ? `已提取并校验原典梵文首题/咒句/跋文 ${verses.length} 条。`
          : `本写本为尼瓦尔语/编目详目见证（不伪造梵文咒句），完整原文首尾摘录见原典面板。`)
    ),
    recitationTipsZh:
      verses.length > 0
        ? `原典摘录自 NGMCP CC0 写本详目，已将写本中希腊字母 iota-macron (U+1FD1/U+1FD9) 修正为标准拉丁 ī/Ī 并严格隔离尼瓦尔语散文与校勘脚注。`
        : `此条目为写本编目/非梵文外交转写见证，请于「原典对照」面板查阅完整 Beginning / End / Colophon 摘录与汉堡档案链接。`,
    provenance: {
      sourceType: 'GLOBAL-12DB',
      databaseId: 'db18_ngmcp',
      databaseBadgeZh: `DB18 · NGMCP ${rec.reelNo || 'CC0'}`,
      gretilFile: filenameClean,
      gretilRawUrl: rec.receiveUrl || rec.archiveUrl,
      cbetaOnlineUrl: rec.githubUrl,
      editionCitation: cleanSafeStr(
        `NGMCP Descriptive Catalogue (INDOLOGY/NGMCP-Descriptive-Catalogue, CC0-1.0), Reel ${rec.reelNo || 'N/A'}${rec.accessionNo ? `, Acc. ${rec.accessionNo}` : ''}, ${rec.placeOfDeposit || 'NAK Kathmandu / Hamburg University'}`
      ),
      manuscriptNotesZh: cleanSafeStr(
        `胶卷号：${rec.reelNo || '未详'}｜主题：${rec.subject || 'Bauddha'}｜语言：${rec.language}｜字体：${rec.script || '未详'}｜分类：${rec.categories.join(', ') || 'Bauddha'}｜档案链接：${rec.archiveUrl}${rec.receiveUrl ? `｜MyCoRe：${rec.receiveUrl}` : ''}`
      ),
      rawSnippet: cleanSafeStr(snippetParts.join('\n')),
    },
    verses,
  };
});

// Group the 10,986 live Hamburg Solr Buddhist & Dhāraṇī catalog docs by primary subject
// (strictly avoiding 10,986 empty stub entries while keeping every Solr record losslessly in DB18_NGMCP_SOLR_CORPUS!)
const DB18_SOLR_GROUP_ENTRIES: DharaniEntry[] = (() => {
  const groups = new Map<string, typeof DB18_NGMCP_SOLR_CORPUS.solrRecords>();
  for (const doc of DB18_NGMCP_SOLR_CORPUS.solrRecords) {
    let bucket = 'Other Bauddha';
    const joined = doc.subjects.join(' | ');
    if (joined.includes('Dhāraṇī')) bucket = 'Dhāraṇī';
    else if (joined.includes('Bauddhasūtra')) bucket = 'Bauddhasūtra';
    else if (joined.includes('Tantra')) bucket = 'Tantra';
    else if (joined.includes('Stotra')) bucket = 'Stotra';
    else if (joined.includes('Avadāna')) bucket = 'Avadāna';
    else if (joined.includes('Karmakāṇḍa')) bucket = 'Karmakāṇḍa';
    else if (joined.includes('Mantra')) bucket = 'Mantra';
    else if (joined.includes('Śāstra') || joined.includes('Philosophy')) bucket = 'Bauddha Śāstra';

    const list = groups.get(bucket) || [];
    list.push(doc);
    groups.set(bucket, list);
  }

  const out: DharaniEntry[] = [];
  for (const [bucket, docs] of Array.from(groups.entries()).sort((a, b) => b[1].length - a[1].length)) {
    const slug = bucket.toLowerCase().replace(/[^a-z0-9]+/g, '-');
    const previewLines = docs
      .slice(0, 40)
      .map(
        (d) =>
          `[${d.reel || d.id}] ${d.title || '(Untitled)'} (${d.languages.join('/') || 'Skt'} · ${d.scripts.join('/') || 'MS'}) -> ${d.receiveUrl}`
      );
    out.push({
      id: `db18-solr-group-${slug}`,
      titleZh: cleanSafeStr(`NGMCP 汉堡大学在线编目总索引 · ${bucket} 类写本（共 ${docs.length} 件）`),
      titleSanskritIast: `NGMCP Hamburg Live Solr Catalog — ${bucket} (${docs.length} MSS)`,
      titleEnglish: `NGMCP Live Hamburg Solr Index: ${bucket} Manuscripts (${docs.length} catalog records)`,
      categoryId: 'global-12db-canon',
      taishoNo: `NGMCP-SOLR-${slug.toUpperCase().slice(0, 12)}`,
      translatorZh: '汉堡大学亚非学院 NGMCP 实时 Solr 编目系统',
      sutraSourceZh: `catalogue.ngmcp.uni-hamburg.de (${DB18_NGMCP_SOLR_CORPUS.globalStats.totalCatalogDocs} total MSS)`,
      deityZh: `NGMCP ${bucket} 写本编目群`,
      meritsAndSummaryZh: cleanSafeStr(
        `实时抓取自汉堡大学 NGMCP Solr 接口（查询：buddhist:1 OR subject_Label:Dhāraṇī，全库共 ${DB18_NGMCP_SOLR_CORPUS.globalStats.totalCatalogDocs} 件写本，其中佛教与陀罗尼写本 ${DB18_NGMCP_SOLR_CORPUS.solrRecords.length} 件）。` +
          `本编目分组涵盖「${bucket}」类写本共 ${docs.length} 件，全部元数据已 100% 无损保存于 db18_ngmcp_solr.json。`
      ),
      recitationTipsZh: '此条目为汉堡大学 NGMCP 编目汇总索引（不伪造梵文正文），请查阅下方写本胶卷号与 MyCoRe 永久链接。',
      provenance: {
        sourceType: 'GLOBAL-12DB',
        databaseId: 'db18_ngmcp',
        databaseBadgeZh: `DB18 · NGMCP Solr (${docs.length}件)`,
        gretilRawUrl: 'https://catalogue.ngmcp.uni-hamburg.de/',
        editionCitation: cleanSafeStr(
          `NGMCP Hamburg University Live Solr API (query: buddhist:1 OR subject_Label:Dhāraṇī; ${docs.length} ${bucket} records out of ${DB18_NGMCP_SOLR_CORPUS.solrRecords.length} total Buddhist/Dhāraṇī docs)`
        ),
        manuscriptNotesZh: cleanSafeStr(
          `分组：${bucket}｜数量：${docs.length} 件｜全馆总计：${DB18_NGMCP_SOLR_CORPUS.globalStats.totalCatalogDocs} 件（印度系 ${DB18_NGMCP_SOLR_CORPUS.globalStats.indicDocs} + 藏文系 ${DB18_NGMCP_SOLR_CORPUS.globalStats.tibetanDocs}；Dhāraṇī 主题 ${DB18_NGMCP_SOLR_CORPUS.globalStats.dharaniSubjectCount} 件）`
        ),
        rawSnippet: cleanSafeStr(previewLines.join('\n')),
      },
      verses: [],
    });
  }
  return out;
})();

const DB18_ENTRIES: DharaniEntry[] = [...DB18_DESC_ENTRIES, ...DB18_SOLR_GROUP_ENTRIES];

/* ============================================================================
 * DB #19: TITUS 印欧语与中亚佛典库 + CEToM 吐火罗语乙库 (db19_titus_cetom)
 * ========================================================================== */

const DB19_TITUS_SKT_ENTRIES: DharaniEntry[] = DB19_TITUS_CETOM_CORPUS.titusSanskritRecords.map(
  (rec) => {
    const verses: DharaniVerse[] = [];
    for (let i = 0; i < rec.extractedMantrasIast.length; i++) {
      const v = createTier5LazyVerse({
        id: `db19-skt-${rec.corpusId}-v${verses.length + 1}`,
        index: verses.length + 1,
        iast: rec.extractedMantrasIast[i],
        tangNoteZh: `TITUS 法兰克福大学原典 ${rec.corpusId}（${rec.pagesFetched}/${rec.totalPages} 页校勘本）`,
        fieldSources: { iast: 'db-original' },
      });
      if (v) verses.push(v);
    }

    return {
      id: rec.id,
      titleZh: cleanSafeStr(rec.titleZh),
      titleSanskritIast: cleanSafeStr(rec.titleIast),
      titleEnglish: cleanSafeStr(rec.titleEn),
      categoryId: 'global-12db-canon',
      taishoNo: rec.taishoRef,
      translatorZh: '法兰克福大学 TITUS 佛教梵语语料库',
      sutraSourceZh: cleanSafeStr(rec.edition),
      deityZh: cleanSafeStr(rec.titleIast),
      meritsAndSummaryZh: cleanSafeStr(
        `全量遍历 TITUS 开放梵文佛典「${rec.titleIast}」全部 ${rec.pagesFetched}/${rec.totalPages} 页，提取并规整（U+02B0 ʰ→h、U+0325 r̥→ṛ、U+055A ՚→'）原典真言、陀罗尼与核心经句 ${verses.length} 条。`
      ),
      recitationTipsZh: '原典源自法兰克福大学 TITUS 开放学术校勘本，已完全转换为标准 IAST 与 NotoSansSiddham 悉昙字库编码。',
      provenance: {
        sourceType: 'GLOBAL-12DB',
        databaseId: 'db19_titus_cetom',
        databaseBadgeZh: `DB19 · TITUS 梵本 (${rec.corpusId})`,
        gretilRawUrl: rec.samplePageUrl,
        cbetaOnlineUrl: rec.url,
        editionCitation: cleanSafeStr(`${rec.edition} (${rec.url})`),
        manuscriptNotesZh: cleanSafeStr(
          `语料代号：${rec.corpusId}｜抓取页数：${rec.pagesFetched}/${rec.totalPages}｜对勘号：${rec.taishoRef}｜原始网址：${rec.url}`
        ),
        rawSnippet: cleanSafeStr(rec.extractedMantrasIast.join('\n')),
      },
      verses,
    };
  }
);

const DB19_TITUS_CA_ENTRIES: DharaniEntry[] = [];
for (const rec of DB19_TITUS_CETOM_CORPUS.titusCentralAsianRecords) {
  DB19_TITUS_CA_ENTRIES.push({
    id: rec.id,
    titleZh: cleanSafeStr(rec.titleZh),
    titleSanskritIast: cleanSafeStr(`${rec.languageName} — ${rec.corpusId} (${rec.pageRange})`),
    titleEnglish: cleanSafeStr(rec.titleEn),
    categoryId: 'global-12db-canon',
    taishoNo: `TITUS-${rec.languageCode.toUpperCase()}`,
    translatorZh: '法兰克福大学 TITUS 丝路中亚语语料库',
    sutraSourceZh: cleanSafeStr(rec.edition),
    deityZh: cleanSafeStr(rec.languageName),
    meritsAndSummaryZh: cleanSafeStr(
      `收录自 TITUS 中亚佛典语料库（${rec.languageName}，ISO 639-3: ${rec.languageCode}），覆盖 ${rec.pagesFetched} 页写本（${rec.pageRange}）。` +
        `本库严格恪守语种隔离原则，将原始中亚语外交转写完整保存于原典面板，绝不伪造梵文转写或混入悉昙转换引擎。`
    ),
    recitationTipsZh: `非梵语中亚古语见证（${rec.languageName}），请于「原典对照」面板查阅原始外交转写与 TITUS 链接。`,
    provenance: {
      sourceType: 'GLOBAL-12DB',
      databaseId: 'db19_titus_cetom',
      databaseBadgeZh: `DB19 · TITUS ${rec.languageCode.toUpperCase()}`,
      gretilRawUrl: rec.url,
      editionCitation: cleanSafeStr(`${rec.edition} (${rec.pageRange})`),
      manuscriptNotesZh: cleanSafeStr(
        `语言：${rec.languageName} (${rec.languageCode})｜页码范围：${rec.pageRange}｜抓取页数：${rec.pagesFetched}｜严谨隔离非梵语文本（verses: []）。`
      ),
      rawSnippet: cleanSafeStr(rec.diplomaticText),
    },
    verses: [],
  });

  // Also emit dedicated high-visibility witness entries for iconic Sogdian dhāraṇīs (Padmacintāmaṇi 217, Nīlakaṇṭha 221, etc.)
  for (const kp of rec.keyPageExtracts || []) {
    const slug = kp.file.replace(/\.htm$/i, '');
    DB19_TITUS_CA_ENTRIES.push({
      id: `db19-titus-sogd-${slug}`,
      titleZh: cleanSafeStr(`佛教粟特语敦煌古陀罗尼写本 · ${kp.label}`),
      titleSanskritIast: cleanSafeStr(`Buddhist Sogdian Witness — ${kp.label}`),
      titleEnglish: cleanSafeStr(`Buddhist Sogdian Manuscript: ${kp.label} (TITUS ${kp.file})`),
      categoryId: 'global-12db-canon',
      taishoNo: `TITUS-${slug.toUpperCase()}`,
      translatorZh: '法兰克福大学 TITUS 佛教粟特语敦煌写本库',
      sutraSourceZh: cleanSafeStr(rec.edition),
      deityZh: cleanSafeStr(kp.label),
      meritsAndSummaryZh: cleanSafeStr(
        `敦煌出土唐代佛教粟特语（Sogdian）古陀罗尼珍稀写本：${kp.label}（TITUS ${kp.file}）。` +
          `保留原汁原味的粟特语外交转写（含 β/γ/δ/š/ž），严格不混入梵文 IAST 与悉昙引擎。`
      ),
      recitationTipsZh: '粟特语古写本外交转写见证（verses: []），请于「原典对照」面板研读。',
      provenance: {
        sourceType: 'GLOBAL-12DB',
        databaseId: 'db19_titus_cetom',
        databaseBadgeZh: `DB19 · 粟特语 ${slug}`,
        gretilRawUrl: `https://titus.uni-frankfurt.de/texte/etcs/iran/miran/sogd/sogdnswc/${kp.file}`,
        editionCitation: cleanSafeStr(`${rec.edition} — ${kp.label} (${kp.file})`),
        manuscriptNotesZh: cleanSafeStr(`语言：Buddhist Sogdian (sog)｜文件：${kp.file}｜原典专页提取，严格隔离非梵语转写。`),
        rawSnippet: cleanSafeStr(kp.text),
      },
      verses: [],
    });
  }
}

const DB19_CETOM_ENTRIES: DharaniEntry[] = [
  // Full CEToM ?manuscripts catalog summary entry
  {
    id: 'db19-cetom-catalog-overview',
    titleZh: cleanSafeStr(
      `CEToM 维也纳大学吐火罗语乙佛典总目（${DB19_TITUS_CETOM_CORPUS.cetomCatalogSummary.tbCount} 件 TB / ${DB19_TITUS_CETOM_CORPUS.cetomCatalogSummary.buddhistTbCount} 件佛教写本）`
    ),
    titleSanskritIast: 'CEToM Tocharian B Buddhist Manuscript Catalog (University of Vienna)',
    titleEnglish: `CEToM Open Tocharian B Catalog (${DB19_TITUS_CETOM_CORPUS.cetomCatalogSummary.tbCount} TB MSS, ${DB19_TITUS_CETOM_CORPUS.cetomCatalogSummary.mantraStotraMagicTb} Mantra/Stotra/Magic)`,
    categoryId: 'global-12db-canon',
    taishoNo: 'CETOM-TB-IDX',
    translatorZh: '维也纳大学语言学系（CEToM · Melanie Malzahn 等）',
    sutraSourceZh: 'Comprehensive Edition of Tocharian Manuscripts (https://cetom.univie.ac.at/?manuscripts)',
    deityZh: '吐火罗语乙（龟兹语）佛教写本群',
    meritsAndSummaryZh: cleanSafeStr(
      `因 TITUS 吐火罗语乙专区（etcc/toch/tochb/tochb.htm）返回 HTTP ${DB19_TITUS_CETOM_CORPUS.stats.titusTochBProbeStatus} 访问受限，本库无缝对接维也纳大学完全开放的 CEToM 语料库。` +
        `单次抓取 ?manuscripts 静态总目共索引 ${DB19_TITUS_CETOM_CORPUS.cetomCatalogSummary.totalLinks} 件写本，其中吐火罗语乙（TB）${DB19_TITUS_CETOM_CORPUS.cetomCatalogSummary.tbCount} 件、双语 Skt.;TB ${DB19_TITUS_CETOM_CORPUS.cetomCatalogSummary.bilingualSktTb} 件、佛教文献 ${DB19_TITUS_CETOM_CORPUS.cetomCatalogSummary.buddhistTbCount} 件、赞颂/真言/护咒类 ${DB19_TITUS_CETOM_CORPUS.cetomCatalogSummary.mantraStotraMagicTb} 件。`
    ),
    recitationTipsZh: '吐火罗语乙编目索引与学术归属说明（遵守 CEToM robots.txt Crawl-delay 规范），原典面板列出核心真言/赞颂残卷直链。',
    provenance: {
      sourceType: 'GLOBAL-12DB',
      databaseId: 'db19_titus_cetom',
      databaseBadgeZh: 'DB19 · CEToM 吐火罗语乙总目',
      gretilRawUrl: 'https://cetom.univie.ac.at/?manuscripts',
      editionCitation:
        'CEToM (Comprehensive Edition of Tocharian Manuscripts), Institut für Sprachwissenschaft, University of Vienna (https://cetom.univie.ac.at/?manuscripts)',
      manuscriptNotesZh: cleanSafeStr(
        `总编目：${DB19_TITUS_CETOM_CORPUS.cetomCatalogSummary.totalLinks} 件｜TB：${DB19_TITUS_CETOM_CORPUS.cetomCatalogSummary.tbCount}｜TA：${DB19_TITUS_CETOM_CORPUS.cetomCatalogSummary.taCount}｜佛教 TB：${DB19_TITUS_CETOM_CORPUS.cetomCatalogSummary.buddhistTbCount}｜真言/赞颂/咒术 TB：${DB19_TITUS_CETOM_CORPUS.cetomCatalogSummary.mantraStotraMagicTb}｜精选深度采集 ${DB19_TITUS_CETOM_CORPUS.cetomRecords.length} 件。`
      ),
      rawSnippet: cleanSafeStr(
        DB19_TITUS_CETOM_CORPUS.cetomCatalogSummary.highlightedIds
          .map((h) => `${h.signature} (?m-${h.id}): ${h.summary} -> https://cetom.univie.ac.at/?m-${h.id}`)
          .join('\n')
      ),
    },
    verses: [],
  },
  // Curated representative CEToM Tocharian B Buddhist fragments
  ...DB19_TITUS_CETOM_CORPUS.cetomRecords.map(
    (rec): DharaniEntry => ({
      id: rec.id,
      titleZh: cleanSafeStr(`吐火罗语乙（龟兹语）写本 · ${rec.signature} · ${rec.topicZh}`),
      titleSanskritIast: cleanSafeStr(`${rec.signature} — ${rec.workTitle}`),
      titleEnglish: cleanSafeStr(`CEToM Tocharian B ${rec.signature}: ${rec.workTitle}`),
      categoryId: 'global-12db-canon',
      taishoNo: `CETOM-${rec.cetomId.toUpperCase()}`,
      translatorZh: cleanSafeStr(rec.editor || '维也纳大学 CEToM 编辑组'),
      sutraSourceZh: cleanSafeStr(`CEToM University of Vienna · ${rec.collection || 'Tocharian B'}`),
      deityZh: cleanSafeStr(rec.workTitle),
      meritsAndSummaryZh: cleanSafeStr(
        `维也纳大学 CEToM 吐火罗语乙（Tocharian B / 龟兹语）佛教写本残卷：${rec.signature}（${rec.topicZh}）。` +
          `馆藏：${rec.collection || '未详'}；出土地：${rec.findSpot || '丝绸之路北道'}；体裁：${rec.genre || '佛教文献'}。严格保留原始吐火罗语外交转写${rec.translationEn ? '与英文学术译文' : ''}，不伪造梵文。`
      ),
      recitationTipsZh: '吐火罗语乙原典外交转写见证（verses: []），请于「原典对照」面板查阅原文、译文及维也纳大学正式引文格式。',
      provenance: {
        sourceType: 'GLOBAL-12DB',
        databaseId: 'db19_titus_cetom',
        databaseBadgeZh: `DB19 · CEToM ${rec.signature}`,
        gretilRawUrl: rec.url,
        editionCitation: cleanSafeStr(rec.citeAs),
        manuscriptNotesZh: cleanSafeStr(
          `编号：${rec.signature}｜语言：${rec.language} (txb)｜体裁：${rec.genre || 'Buddhist'}｜出土地：${rec.findSpot || 'N/A'}｜材质：${rec.material || 'N/A'}｜引用归属：${rec.citeAs}`
        ),
        rawSnippet: cleanSafeStr(
          [
            `[CEToM ${rec.signature} — ${rec.workTitle}]`,
            `Cite as: ${rec.citeAs}`,
            rec.diplomaticText ? `\n[Tocharian B Transcription]\n${rec.diplomaticText}` : '',
            rec.translationEn ? `\n[English Translation]\n${rec.translationEn}` : '',
          ]
            .filter(Boolean)
            .join('\n')
        ),
      },
      verses: [],
    })
  ),
];

const DB19_ENTRIES: DharaniEntry[] = [
  ...DB19_TITUS_SKT_ENTRIES,
  ...DB19_TITUS_CA_ENTRIES,
  ...DB19_CETOM_ENTRIES,
];

/* ============================================================================
 * DB #20: DCS 梵文语料库 + 科隆 CDSL 辞典群 + 汉堡 ITLR 印藏语汇库 (db20_sanskrit_lexicons)
 * ========================================================================== */

const DB20_DCS_ENTRIES: DharaniEntry[] = DB20_SANSKRIT_LEXICONS_CORPUS.dcsBuddhistStanzas.map(
  (rec) => {
    const verses: DharaniVerse[] = [];
    for (let i = 0; i < rec.versesIast.length; i++) {
      const v = createTier5LazyVerse({
        id: `${rec.id}-v${verses.length + 1}`,
        index: verses.length + 1,
        iast: rec.versesIast[i],
        tangNoteZh: `DCS CoNLL-U 佛教梵文语料库 ${rec.folder}（${rec.filesCount} 个校注文件）`,
        fieldSources: { iast: 'db-original' },
      });
      if (v) verses.push(v);
    }

    return {
      id: rec.id,
      titleZh: cleanSafeStr(rec.titleZh),
      titleSanskritIast: cleanSafeStr(rec.folder),
      titleEnglish: cleanSafeStr(rec.titleEn),
      categoryId: 'global-12db-canon',
      taishoNo: `DCS-${rec.folder.slice(0, 12)}`,
      translatorZh: 'Oliver Hellwig · Digital Corpus of Sanskrit (DCS, CC-BY-4.0)',
      sutraSourceZh: cleanSafeStr(`DCS CoNLL-U (${rec.filesCount} files) — ${rec.coverageNote}`),
      deityZh: cleanSafeStr(rec.folder),
      meritsAndSummaryZh: cleanSafeStr(
        `源自 Digital Corpus of Sanskrit (DCS) 词法形态标注语料库（${rec.filesCount} 个 CoNLL-U 文件）。覆盖范围说明：${rec.coverageNote}。已修正语料库中 U+FFB1→ḷ 与 U+FFDE→ṝ 字符损毁，并提取原典礼赞与核心梵文偈颂 ${verses.length} 条。`
      ),
      recitationTipsZh: 'DCS 语料库经文均经词形还原与严格 IAST/悉昙校验，完整词频表已并入 db20_lexicon_enrichment.json。',
      provenance: {
        sourceType: 'GLOBAL-12DB',
        databaseId: 'db20_sanskrit_lexicons',
        databaseBadgeZh: `DB20 · DCS ${rec.folder}`,
        gretilRawUrl: rec.githubDirUrl,
        cbetaOnlineUrl: rec.dcsPortalUrl,
        editionCitation: cleanSafeStr(
          `Oliver Hellwig, Digital Corpus of Sanskrit (OliverHellwig/sanskrit, CC-BY-4.0), ${rec.folder} (${rec.filesCount} CoNLL-U files; ${rec.coverageNote})`
        ),
        manuscriptNotesZh: cleanSafeStr(
          `目录：${rec.folder}｜CoNLL-U 文件数：${rec.filesCount}｜章节说明：${rec.coverageNote}`
        ),
        rawSnippet: cleanSafeStr(rec.versesIast.join('\n')),
      },
      verses,
    };
  }
);

const DB20_BHS_ENTRIES: DharaniEntry[] = DB20_SANSKRIT_LEXICONS_CORPUS.bhsEsotericEntries.map(
  (rec) => ({
    id: rec.id,
    titleZh: cleanSafeStr(`科隆 BHS 佛教混合梵语词条 · ${rec.headwordIast}`),
    titleSanskritIast: cleanSafeStr(rec.headwordIast),
    titleEnglish: cleanSafeStr(`Edgerton BHS Dictionary: ${rec.headwordIast} (L.${rec.L})`),
    categoryId: 'global-12db-canon',
    taishoNo: `BHS-L${rec.L}`,
    translatorZh: 'Franklin Edgerton · 科隆大学梵文辞典库 (CDSL, CC-BY-SA-4.0)',
    sutraSourceZh: 'Cologne Digital Sanskrit Dictionaries — Buddhist Hybrid Sanskrit Dictionary (bhs.txt)',
    deityZh: cleanSafeStr(rec.headwordIast),
    meritsAndSummaryZh: cleanSafeStr(
      `埃杰顿《佛教混合梵语辞典》（Edgerton BHS, L.${rec.L}）权威释义：${rec.en}。` +
        (rec.tib.length > 0 ? `藏文对译：${rec.tib.join(' / ')}。` : '') +
        (rec.ls.length > 0 ? `原典出处：${rec.ls.join(', ')}。` : '')
    ),
    recitationTipsZh: '此条目为科隆 CDSL 词典权威义项档案（verses: []），完整 17,839 条 BHS 词干已合入 db20_lexicon_enrichment.json。',
    provenance: {
      sourceType: 'GLOBAL-12DB',
      databaseId: 'db20_sanskrit_lexicons',
      databaseBadgeZh: `DB20 · BHS L.${rec.L}`,
      gretilRawUrl: rec.lookupUrl,
      editionCitation: cleanSafeStr(
        `Franklin Edgerton, Buddhist Hybrid Sanskrit Grammar and Dictionary (Cologne CDSL csl-orig bhs.txt, CC-BY-SA-4.0), L.${rec.L}, k1=${rec.slp1}`
      ),
      manuscriptNotesZh: cleanSafeStr(
        `词头：${rec.headwordIast} (SLP1: ${rec.slp1})${rec.pos ? `｜词性：${rec.pos}` : ''}${rec.tib.length ? `｜藏译：${rec.tib.join(', ')}` : ''}${rec.ls.length ? `｜文献：${rec.ls.join(', ')}` : ''}`
      ),
      rawSnippet: cleanSafeStr(
        [
          `Headword: ${rec.headwordIast} (SLP1: ${rec.slp1}, L.${rec.L})`,
          rec.pos ? `POS: ${rec.pos}` : '',
          `Gloss: ${rec.en}`,
          rec.tib.length > 0 ? `Tibetan (<tib>): ${rec.tib.join(' ; ')}` : '',
          rec.ls.length > 0 ? `Citations (<ls>): ${rec.ls.join(' ; ')}` : '',
          `Excerpt: ${rec.snippet}`,
          `Cologne Live Lookup: ${rec.lookupUrl}`,
        ]
          .filter(Boolean)
          .join('\n')
      ),
    },
    verses: [],
  })
);

const DB20_MW_ENTRIES: DharaniEntry[] = DB20_SANSKRIT_LEXICONS_CORPUS.mwBuddhistEntries.map(
  (rec) => ({
    id: rec.id,
    titleZh: cleanSafeStr(`科隆 MW 梵英辞典佛教义项 · ${rec.headwordIast}`),
    titleSanskritIast: cleanSafeStr(rec.headwordIast),
    titleEnglish: cleanSafeStr(`Monier-Williams Buddhist/Tantric Entry: ${rec.headwordIast} (L.${rec.L})`),
    categoryId: 'global-12db-canon',
    taishoNo: `MW-L${rec.L}`,
    translatorZh: 'Monier-Williams · 科隆大学梵文辞典库 (CDSL, CC-BY-SA-4.0)',
    sutraSourceZh: 'Cologne Digital Sanskrit Dictionaries — Monier-Williams Sanskrit-English Dictionary (mw.txt)',
    deityZh: cleanSafeStr(rec.headwordIast),
    meritsAndSummaryZh: cleanSafeStr(
      `莫尼尔-威廉姆斯《梵英大辞典》（Cologne MW, L.${rec.L}）按同词头多义项归并提取佛教/密教核心释义：${rec.en}。` +
        (rec.ls.length > 0 ? `引证文献：${rec.ls.join(', ')}。` : '')
    ),
    recitationTipsZh: '此条目为科隆 MW 辞典佛教/密教多义项归并档案（verses: []），全部 7,200+ 佛教词干已合入 db20_lexicon_enrichment.json。',
    provenance: {
      sourceType: 'GLOBAL-12DB',
      databaseId: 'db20_sanskrit_lexicons',
      databaseBadgeZh: `DB20 · MW L.${rec.L}`,
      gretilRawUrl: rec.lookupUrl,
      editionCitation: cleanSafeStr(
        `Sir Monier Monier-Williams, A Sanskrit-English Dictionary (Cologne CDSL csl-orig mw.txt, CC-BY-SA-4.0), L.${rec.L}, k1=${rec.slp1}`
      ),
      manuscriptNotesZh: cleanSafeStr(
        `词头：${rec.headwordIast} (SLP1: ${rec.slp1})${rec.pos ? `｜词性：${rec.pos}` : ''}${rec.ls.length ? `｜引证：${rec.ls.join(', ')}` : ''}`
      ),
      rawSnippet: cleanSafeStr(
        [
          `Headword: ${rec.headwordIast} (SLP1: ${rec.slp1}, L.${rec.L})`,
          rec.pos ? `POS: ${rec.pos}` : '',
          `Buddhist/Tantric Senses:\n${rec.snippet}`,
          `Cologne Live Lookup: ${rec.lookupUrl}`,
        ]
          .filter(Boolean)
          .join('\n')
      ),
    },
    verses: [],
  })
);

const DB20_ITLR_HW_COUNTS = (() => {
  const m = new Map<string, number>();
  for (const rec of DB20_SANSKRIT_LEXICONS_CORPUS.itlrBuddhistEntries) {
    const k = cleanSafeStr(rec.headwordIast);
    m.set(k, (m.get(k) || 0) + 1);
  }
  return m;
})();

const DB20_ITLR_ENTRIES: DharaniEntry[] = DB20_SANSKRIT_LEXICONS_CORPUS.itlrBuddhistEntries.map(
  (rec) => {
    const hwClean = cleanSafeStr(rec.headwordIast);
    const hasHomograph = (DB20_ITLR_HW_COUNTS.get(hwClean) || 0) > 1;
    const senseTag = hasHomograph
      ? `（${rec.bod[0] ? `${cleanSafeStr(rec.bod[0])} · ` : ''}#${rec.hwid}）`
      : '';
    return {
    id: rec.id,
    titleZh: cleanSafeStr(`汉堡大学 ITLR 印藏语汇 · ${hwClean}${senseTag}`),
    titleSanskritIast: hwClean,
    titleEnglish: cleanSafeStr(`Hamburg ITLR (hwid:${rec.hwid}): ${rec.headwordIast}`),
    categoryId: 'global-12db-canon',
    taishoNo: `ITLR-${rec.hwid}`,
    translatorZh: '汉堡大学 Indo-Tibetan Lexical Resource (ITLR · Orna Almogi / Kiyonori Nagasaki)',
    sutraSourceZh: `Hamburg University ITLR (itlr_20230509.json) · ${rec.type}`,
    deityZh: cleanSafeStr(rec.headwordIast),
    meritsAndSummaryZh: cleanSafeStr(
      `汉堡大学印藏佛学语汇资源库（ITLR hwid:${rec.hwid}，类型：${rec.type}）：` +
        (rec.bod.length > 0 ? `藏文对译（bod）：${rec.bod.join(' / ')}。` : '') +
        (rec.eng.length > 0 ? `英译：${rec.eng.join('; ')}。` : '') +
        (rec.keyinfo.length > 0 ? `学术注记：${rec.keyinfo[0]}` : '')
    ),
    recitationTipsZh: '此条目为汉堡大学 ITLR 梵藏英三语对照词条档案（verses: []），直链官方 https://www.itlr.net/hwid 永久页。',
    provenance: {
      sourceType: 'GLOBAL-12DB',
      databaseId: 'db20_sanskrit_lexicons',
      databaseBadgeZh: `DB20 · ITLR #${rec.hwid}`,
      gretilRawUrl: rec.url,
      editionCitation: cleanSafeStr(
        `Indo-Tibetan Lexical Resource (ITLR, Hamburg University), hwid:${rec.hwid} (${rec.url})`
      ),
      manuscriptNotesZh: cleanSafeStr(
        `词头：${rec.headwordIast}｜分类：${rec.type}｜藏文 bod：${rec.bod.join(' / ') || '无'}｜英文：${rec.eng.join('; ') || '无'}｜永久链接：${rec.url}`
      ),
      rawSnippet: cleanSafeStr(
        [
          `ITLR hwid:${rec.hwid} (${rec.type}) — ${rec.headwordIast}`,
          rec.bod.length > 0 ? `Tibetan (bod): ${rec.bod.join(' ; ')}` : '',
          rec.eng.length > 0 ? `English: ${rec.eng.join(' ; ')}` : '',
          ...rec.keyinfo.map((k) => `Key Info: ${k}`),
          `Permalink: ${rec.url}`,
        ]
          .filter(Boolean)
          .join('\n')
      ),
    },
    verses: [],
  };
  }
);

const DB20_ENTRIES: DharaniEntry[] = [
  ...DB20_DCS_ENTRIES,
  ...DB20_BHS_ENTRIES,
  ...DB20_MW_ENTRIES,
  ...DB20_ITLR_ENTRIES,
];

/* ============================================================================
 * DB #21: Gandhari.org 犍陀罗语早期佛典与佉卢文铭文库 (db21_gandhari)
 *   STRICT ISOLATION: EVERY entry emits `verses: []` (ZERO Gāndhārī in verse.iast!)
 * ========================================================================== */

const DB21_ENTRIES: DharaniEntry[] = DB21_GANDHARI_CORPUS.records.map((rec) => ({
  id: rec.id,
  titleZh: cleanSafeStr(rec.titleZh),
  titleSanskritIast: cleanSafeStr(`${rec.catalogId} (${rec.ref}) — Gāndhārī Prakrit`),
  titleEnglish: cleanSafeStr(rec.titleEn),
  categoryId: 'global-12db-canon',
  taishoNo: rec.catalogId.replace(/\s+/g, '-'),
  translatorZh: 'Stefan Baums & Andrew Glass · Gandhari.org',
  sutraSourceZh: cleanSafeStr(`Gandhari.org ${rec.catalogId} · ${rec.sourceCitation}`),
  deityZh: cleanSafeStr(rec.catalogId),
  meritsAndSummaryZh: cleanSafeStr(rec.summaryZh),
  recitationTipsZh: rec.isStub
    ? `诚实编目见证：Gandhari.org 当前仅公开编目占位（不伪造任何四十二字门或犍陀罗语正文），请查阅原典外链。`
    : `早期犍陀罗语（ISO 639-3: pgd，佉卢文 Kharoṣṭhī）原典外交转写，严格与梵语 IAST/悉昙引擎隔离（verses: []），请于「原典对照」面板研读原语与英文对译。`,
  provenance: {
    sourceType: 'GLOBAL-12DB',
    databaseId: 'db21_gandhari',
    databaseBadgeZh: `DB21 · 犍陀罗 ${rec.catalogId}`,
    gretilRawUrl: safeEncodeUrl(rec.viewerUrl),
    cbetaOnlineUrl: safeEncodeUrl(rec.catalogUrl),
    editionCitation: cleanSafeStr(
      `Gandhari.org (Baums & Glass), ${rec.catalogId} (txtID=${rec.txtID}, ednID=${rec.ednID}; ${rec.sourceCitation})`
    ),
    manuscriptNotesZh: cleanSafeStr(
      `编号：${rec.catalogId} (${rec.ref})｜类型：${rec.kind}｜语种：${rec.languageCode} (${rec.scriptName})｜来源：${rec.sourceCitation}｜严格隔离 pgd 非梵语外交符号（s̱/g̱/ṭ́/ʔ）。`
    ),
    rawSnippet: cleanSafeStr(
      [
        `[${rec.catalogId} / ${rec.ref} — ${rec.scriptName}]`,
        `Source: ${rec.sourceCitation}`,
        rec.diplomaticText ? `\n[Gāndhārī Diplomatic Text (pgd)]\n${rec.diplomaticText}` : '',
        rec.translationEn ? `\n[Gandhari.org English Translation]\n${rec.translationEn}` : '',
      ]
        .filter(Boolean)
        .join('\n')
    ),
  },
  verses: [],
}));

/* ============================================================================
 * DB #22: SanskritDocuments.org 佛教赞颂与陀罗尼专区 (db22_sanskritdocuments)
 * ========================================================================== */

function groupShortLinesForUi(lines: string[], maxGroupLen = 220): string[] {
  // For 1,000-Buddha litanies with short uniform `oṃ ... namaḥ` lines, pack up to 4 per verse
  // with ` | ` while preserving 100% of every single line!
  if (lines.length <= 120) return lines;
  const out: string[] = [];
  let buf: string[] = [];
  let curLen = 0;
  for (const line of lines) {
    const addLen = (buf.length > 0 ? 3 : 0) + line.length;
    if (buf.length > 0 && (buf.length >= 4 || curLen + addLen > maxGroupLen)) {
      out.push(buf.join(' | '));
      buf = [line];
      curLen = line.length;
    } else {
      buf.push(line);
      curLen += addLen;
    }
  }
  if (buf.length > 0) out.push(buf.join(' | '));
  return out;
}

const DB22_ENTRIES: DharaniEntry[] = DB22_SANSKRITDOCUMENTS_CORPUS.records.map((rec) => {
  const displayLines = groupShortLinesForUi(rec.versesIast);
  const verses: DharaniVerse[] = [];
  for (let i = 0; i < displayLines.length; i++) {
    const v = createTier5LazyVerse({
      id: `${rec.id}-v${verses.length + 1}`,
      index: verses.length + 1,
      iast: displayLines[i],
      tangNoteZh: `SanskritDocuments.org 原典 ${rec.fileName}（ITRANS → 标准 IAST 精确转换）`,
      fieldSources: { iast: 'db-original' },
    });
    if (v) verses.push(v);
  }

  return {
    id: rec.id,
    titleZh: cleanSafeStr(rec.titleZh),
    titleSanskritIast: cleanSafeStr(rec.titleIast || rec.titleEn),
    titleEnglish: cleanSafeStr(`${rec.titleEn} (SanskritDocuments.org)`),
    categoryId: 'global-12db-canon',
    taishoNo: `SD-${rec.fileName.replace(/\.itx$/i, '').slice(0, 14)}`,
    translatorZh: cleanSafeStr(rec.transliteratedBy || 'SanskritDocuments.org 志愿者团队'),
    sutraSourceZh: cleanSafeStr(`SanskritDocuments.org /sanskrit/buddha/ · ${rec.fileName}`),
    deityZh: cleanSafeStr(rec.titleEn),
    meritsAndSummaryZh: cleanSafeStr(
      `采集自 SanskritDocuments.org 佛教专区（全区 120 份 .itx 已去重 110 份 DSBC 镜像并剔除印度教混入文本），` +
        `本篇《${rec.titleEn}》为独有佛教梵文赞颂/真言仪轨（原典 ${rec.totalLines} 行，整编为 ${verses.length} 节标准 IAST 与悉昙对照）。` +
        (rec.transliteratedBy ? `录入者：${rec.transliteratedBy}。` : '')
    ),
    recitationTipsZh:
      '原典经 ITRANS 严格转换（保护 saumya 等复合词并剔除印地语/英文注记），完整归属 SanskritDocuments.org 与原始录入者。',
    provenance: {
      sourceType: 'GLOBAL-12DB',
      databaseId: 'db22_sanskritdocuments',
      databaseBadgeZh: `DB22 · SanskritDocs`,
      gretilFile: rec.fileName,
      gretilRawUrl: rec.itxUrl,
      cbetaOnlineUrl: rec.htmlUrl,
      editionCitation: cleanSafeStr(
        `SanskritDocuments.org (${rec.urlPath}), Transliterated by: ${rec.transliteratedBy}${rec.proofreadBy ? `; Proofread by: ${rec.proofreadBy}` : ''}${rec.lastUpdated ? ` (${rec.lastUpdated})` : ''}`
      ),
      manuscriptNotesZh: cleanSafeStr(
        `文件：${rec.fileName}｜分类：${rec.category || 'buddha'}｜录入：${rec.transliteratedBy}${rec.acknowledge ? `｜鸣谢：${rec.acknowledge}` : ''}｜原档链接：${rec.itxUrl}`
      ),
      rawSnippet: cleanSafeStr(rec.versesIast.slice(0, 60).join('\n')),
    },
    verses,
  };
});

/* ============================================================================
 * Required M1 -> M6 Contract Exports (PROJECT.md § Interface Contracts)
 * ========================================================================== */

export const TIER5_SANSKRIT_DATABASE_SUMMARIES: Tier5DatabaseSummaryContract[] = [
  {
    id: 'db17_sadhanamala',
    numericId: 17,
    priorityTier: 5,
    nameZh: '成就法鬘全 312 种密续真言专集 (Sādhanamālā)',
    nameEn: 'Sādhanamālā — All 312 Tantric Sādhanas (GOS XXVI & XLI)',
    institution: 'Gaekwad Oriental Series / DharmaMitra / ALL-NIBS Cross-Ref',
    websiteUrl: 'https://dharmamitra.org/',
    primaryLanguage: 'sanskrit',
    licenseSummary: 'GOS 1925/1928 Public Domain print editions; short canonical mantras/bījas/colophons index only',
    dataStatus: 'live-ingested',
    totalRecordsCount: DB17_SADHANAMALA_CORPUS.records.length,
    mantraEntriesCount: DB17_ENTRIES.filter((e) => e.verses.length > 0).length,
    sourceFiles: ['public/data/tier5/db17_sadhanamala.json'],
    sourceCoverageManifest: DB17_SADHANAMALA_CORPUS.sourceCoverageManifest,
  },
  {
    id: 'db18_ngmcp',
    numericId: 18,
    priorityTier: 5,
    nameZh: 'NGMCP 尼泊尔-德国写本编目库（CC0 详目 + 汉堡 Solr）',
    nameEn: 'NGMCP Nepal-German Manuscript Cataloguing Project (CC0 + Live Solr)',
    institution: 'Universität Hamburg (AAI) & National Archives Kathmandu',
    websiteUrl: 'https://catalogue.ngmcp.uni-hamburg.de/',
    primaryLanguage: 'multilingual',
    licenseSummary: 'CC0-1.0 (INDOLOGY/NGMCP-Descriptive-Catalogue) + Live Hamburg University Solr API',
    dataStatus: 'live-catalog-iiif',
    totalRecordsCount:
      DB18_NGMCP_CORPUS.records.length + DB18_NGMCP_SOLR_CORPUS.solrRecords.length,
    mantraEntriesCount: DB18_ENTRIES.filter((e) => e.verses.length > 0).length,
    sourceFiles: [
      'public/data/tier5/db18_ngmcp.json',
      'public/data/tier5/db18_ngmcp_solr.json',
    ],
    sourceCoverageManifest: DB18_NGMCP_CORPUS.sourceCoverageManifest,
  },
  {
    id: 'db19_titus_cetom',
    numericId: 19,
    priorityTier: 5,
    nameZh: 'TITUS 印欧语中亚佛典库 + CEToM 吐火罗语乙库',
    nameEn: 'TITUS Buddhist Sanskrit & Central Asian Corpora + Open CEToM Tocharian B',
    institution: 'Goethe-Universität Frankfurt (TITUS) & Universität Wien (CEToM)',
    websiteUrl: 'https://titus.uni-frankfurt.de/',
    primaryLanguage: 'multilingual',
    licenseSummary: 'Open academic reference (TITUS etcs/ + University of Vienna CEToM with full citation attribution)',
    dataStatus: 'live-hybrid-with-gaps',
    totalRecordsCount:
      DB19_TITUS_CETOM_CORPUS.titusSanskritRecords.length +
      DB19_TITUS_CETOM_CORPUS.titusCentralAsianRecords.length +
      DB19_TITUS_CETOM_CORPUS.cetomCatalogSummary.tbCount,
    mantraEntriesCount: DB19_ENTRIES.filter((e) => e.verses.length > 0).length,
    sourceFiles: ['public/data/tier5/db19_titus_cetom.json'],
    sourceCoverageManifest: DB19_TITUS_CETOM_CORPUS.sourceCoverageManifest,
  },
  {
    id: 'db20_sanskrit_lexicons',
    numericId: 20,
    priorityTier: 5,
    nameZh: 'DCS 梵文语料库 + 科隆辞典群 (BHS/MW) + 汉堡 ITLR 印藏语汇库',
    nameEn: 'DCS Buddhist CoNLL-U + Cologne CDSL (BHS/MW) + Hamburg ITLR',
    institution: 'Universität zu Köln (CDSL), Universität Hamburg (ITLR) & Oliver Hellwig (DCS)',
    websiteUrl: 'https://www.sanskrit-lexicon.uni-koeln.de/',
    primaryLanguage: 'multilingual',
    licenseSummary: 'CC-BY-SA-4.0 (Cologne CDSL), CC-BY-4.0 (DCS), Academic Open Reference (Hamburg ITLR)',
    dataStatus: 'live-hybrid-with-gaps',
    totalRecordsCount: DB20_SANSKRIT_LEXICONS_CORPUS.stats.totalUniqueStems,
    mantraEntriesCount: DB20_ENTRIES.filter((e) => e.verses.length > 0).length,
    sourceFiles: [
      'public/data/tier5/db20_sanskrit_lexicons.json',
      'public/data/tier5/db20_lexicon_enrichment.json',
    ],
    sourceCoverageManifest: DB20_SANSKRIT_LEXICONS_CORPUS.sourceCoverageManifest,
  },
  {
    id: 'db21_gandhari',
    numericId: 21,
    priorityTier: 5,
    nameZh: 'Gandhari.org 犍陀罗语早期佛典与佉卢文铭文库',
    nameEn: 'Gandhari.org Early Buddhist Manuscripts, Arapacana & Kharoṣṭhī Inscriptions',
    institution: 'LMU Munich & University of Washington (Stefan Baums & Andrew Glass)',
    websiteUrl: 'https://gandhari.org/',
    primaryLanguage: 'gandhari',
    licenseSummary: 'Academic Open Access (robots.txt compliant; strictly isolated pgd diplomatic witnesses)',
    dataStatus: 'live-hybrid-with-gaps',
    totalRecordsCount: DB21_GANDHARI_CORPUS.records.length,
    mantraEntriesCount: 0, // Strictly pgd diplomatic witnesses — zero fabricated Sanskrit!
    sourceFiles: ['public/data/tier5/db21_gandhari.json'],
    sourceCoverageManifest: DB21_GANDHARI_CORPUS.sourceCoverageManifest,
  },
  {
    id: 'db22_sanskritdocuments',
    numericId: 22,
    priorityTier: 5,
    nameZh: 'SanskritDocuments.org 佛教赞颂与真言仪轨专区',
    nameEn: 'SanskritDocuments.org Buddhist Stotra & Dhāraṇī Archive (DSBC-Deduplicated)',
    institution: 'SanskritDocuments.org Volunteer Archive',
    websiteUrl: 'https://sanskritdocuments.org/sanskrit/buddha/',
    primaryLanguage: 'sanskrit',
    licenseSummary: 'Personal study & academic research with full SanskritDocuments.org & volunteer attribution',
    dataStatus: 'live-ingested',
    totalRecordsCount: DB22_SANSKRITDOCUMENTS_CORPUS.records.length,
    mantraEntriesCount: DB22_ENTRIES.filter((e) => e.verses.length > 0).length,
    sourceFiles: ['public/data/tier5/db22_sanskritdocuments.json'],
    sourceCoverageManifest: DB22_SANSKRITDOCUMENTS_CORPUS.sourceCoverageManifest,
  },
];

export const TIER5_SANSKRIT_ADAPTED_DHARANIS: DharaniEntry[] = [
  ...DB17_ENTRIES,
  ...DB18_ENTRIES,
  ...DB19_ENTRIES,
  ...DB20_ENTRIES,
  ...DB21_ENTRIES,
  ...DB22_ENTRIES,
];

export const TIER5_SANSKRIT_JSON_MANIFEST: Tier5JsonManifestItem[] = [
  {
    jsonPath: 'public/data/tier5/db17_sadhanamala.json',
    contentKeys: ['records', 'mantras', 'bijas'],
  },
  {
    jsonPath: 'public/data/tier5/db18_ngmcp.json',
    contentKeys: ['records', 'extractedMantrasIast'],
  },
  {
    jsonPath: 'public/data/tier5/db18_ngmcp_solr.json',
    contentKeys: ['solrRecords'],
  },
  {
    jsonPath: 'public/data/tier5/db19_titus_cetom.json',
    contentKeys: [
      'titusSanskritRecords',
      'titusCentralAsianRecords',
      'cetomRecords',
      'extractedMantrasIast',
    ],
  },
  {
    jsonPath: 'public/data/tier5/db20_sanskrit_lexicons.json',
    contentKeys: [
      'dcsBuddhistStanzas',
      'bhsEsotericEntries',
      'mwBuddhistEntries',
      'itlrBuddhistEntries',
      'versesIast',
    ],
  },
  {
    jsonPath: 'public/data/tier5/db20_lexicon_enrichment.json',
    contentKeys: ['itlrNoSkt'],
  },
  {
    jsonPath: 'public/data/tier5/db21_gandhari.json',
    contentKeys: ['records'],
  },
  {
    jsonPath: 'public/data/tier5/db22_sanskritdocuments.json',
    contentKeys: ['records', 'versesIast'],
  },
];

export const TIER5_SANSKRIT_PROXY_HOSTS: string[] = [
  'dharmamitra.org',
  'archive.org',
  'github.com',
  'raw.githubusercontent.com',
  'catalogue.ngmcp.uni-hamburg.de',
  'www-archiv.fdm.uni-hamburg.de',
  'titus.uni-frankfurt.de',
  'cetom.univie.ac.at',
  'www.sanskrit-lexicon.uni-koeln.de',
  'www.itlr.net',
  'sanskrit-linguistics.org',
  'www.sanskrit-linguistics.org',
  'gandhari.org',
  'sanskritdocuments.org',
];
