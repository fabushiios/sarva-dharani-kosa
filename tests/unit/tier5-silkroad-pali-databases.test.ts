/**
 * tests/unit/tier5-silkroad-pali-databases.test.ts
 *
 * Comprehensive Independent Verification Suite for Milestone M4 — Tier 5 Category IV:
 *  - DB #29 (`db29_turfan_silkroad`): Silk Road Turfan Sanskrit Fragments (93 sc-data/sf + 2 bilara-data + deduplicated GRETIL TEI + BBAW/IDP/SWTF transparency)
 *  - DB #30 (`db30_suttacentral_paritta`): Theravāda Pali Paritta All 28 Canonical Suttas (bilara-data CC0 Pali+Sujato EN + 21 sc-data ZH + 7 curated scholarly Pali→ZH)
 */
import fs from 'node:fs';
import path from 'node:path';
import { describe, it, expect } from 'vitest';
import type { DharaniEntry, WordGloss } from '../../src/types/kosaTypes';
import {
  TIER5_SILKROAD_PALI_DATABASE_SUMMARIES,
  TIER5_SILKROAD_PALI_ADAPTED_DHARANIS,
  TIER5_SILKROAD_PALI_JSON_MANIFEST,
  TIER5_SILKROAD_PALI_PROXY_HOSTS,
  TIER5_SILKROAD_PALI_ADAPTER_INIT_MS,
} from '../../src/data/kosa-corpus/tier5-silkroad-pali-adapter';
import {
  DB29_TURFAN_SILKROAD_CORPUS,
  DB30_SUTTACENTRAL_PARITTA_CORPUS,
} from '../../src/data/generated/tier5SilkRoadPaliDatabases';
import { iastToSiddham } from '../../src/core/sanskrit/transliterator';
import { iastToSiddhamUnicode } from '../../src/core/transliterator';
import {
  hasEntryCompleteOriginalSanskrit,
  canChantDharaniEntry,
  resolveEffectiveVerseFields,
} from '../../src/core/provenance/fieldProvenance';
import {
  isProvenancePlaceholderMeaning,
  resolveEffectiveVerseMeaning,
} from '../../src/core/sanskrit/sanskritLexicon';

const ROOT = process.cwd();
const HARD_MAX_BYTES = 18 * 1024 * 1024;
const MAX_GENERATED_TS_BYTES = Math.floor(3.5 * 1024 * 1024);

// Exact canonical test regexes from sanskrit-phonetics.test.ts, siddham-accuracy.test.ts, field-provenance.test.ts, m4-integration-ui.test.ts
const NOTO_SANS_SIDDHAM_VALID_RE = /^[\u{11580}-\u{115B5}\u{115B8}-\u{115DD} ]+$/u;
const VALID_IAST_VERSE_RE =
  /^[-a-zA-ZāīūṛṝḷḹēōṃḥṅñṭḍṇśṣĀĪŪṚṜḶḸĒŌṂḤṄÑṬḌṆŚṢ'\u0310\s|—–.,:;!?()]+$/;
const S_IAST_CHAR = 'a-zA-ZāīūṛṝḷḹēōṃṁḥṅñṭḍṇśṣĀĪŪṚṜḶḸĒŌṂḤṄÑṬḌṆŚṢ';
const UNICODE_ENGLISH_LEAK_RE = new RegExp(
  `(?<![${S_IAST_CHAR}])(?:the|and|with|from|this|that|section|chapter|folio|edition|page|translated|sanskrit|tibetan|manuscript|homage|protect|grant|pacify|illness|untimely|death|defeating|buddhas|sentient|beings|accomplish|blessed|awakened|please|remember|rigveda|similar|rhetorical|structure|dieser|zitiert)(?![${S_IAST_CHAR}])`,
  'i'
);
// Regression #1: GRETIL English/German/Latin critical-apparatus & editorial-prose leak guard
const CRITICAL_APPARATUS_PROSE_RE = new RegExp(
  `(?<![${S_IAST_CHAR}])(?:read|reads|reading|mac|pet|krot|unmetrical|dativus|ethicus|preserved|preserves|preceding|starts|continues|most|probably|belongs|italics|italic|verse|verses|prosa|prose|abschnitt|vers|vaktra|third|see|there|in|is|at|here|omit|omits|omitted|colophon|tentative|unclear|facsimile|plate|see\\s+there|most\\s+probably|in\\s+italics|inserts\\s+the\\s+following)(?![${S_IAST_CHAR}])`,
  'i'
);
// Regression #1b: Roman-numeral editorial section headings (e.g. `i.`, `ii.`, `iii.`, `iv.`, `vi.`, `vii.`, `viii.`, `ii verse`)
const ROMAN_NUMERAL_HEADING_RE =
  /(?:^|[\s|(])(?:i{1,3}|iv|vi{0,3}|ix|x)\.(?=$|[\s|),;:!?])|(?:^|\|\s*)(?:i{1,3}|iv|vi{0,3}|ix|x)\s*(?:\(\s*verse\s*\)|\bverse\b)/i;
// Regression #1c: Stray leading colon/semicolon from stripped apparatus prefix
const LEADING_COLON_LEAK_RE = /^\s*[:;]|(?:\|\s*[:;])/;
// Regression #3: Partial-akṣara dot-stub & witness outline letter guard across ALL DB29 & DB30 verses
const PARTIAL_AKSARA_DOT_STUB_RE =
  /(?:^|[\s|(])\.[a-zA-Zāīūṛṝḷḹēōṃḥṅñṭḍṇśṣ]+|[a-zA-Zāīūṛṝḷḹēōṃḥṅñṭḍṇśṣ]+\.[a-zA-Zāīūṛṝḷḹēōṃḥṅñṭḍṇśṣ]+|(?:^|[\s|(])[bcdfghjklmnpqrstvwxyzśṣṭḍṇñṅ]{1,5}\.(?=$|[\s|),;:!?])|(?:^|[\s|(])[a-zA-Zāīūṛṝḷḹēōṃḥṅñṭḍṇśṣ']*(?:(?:kh|gh|ch|jh|ṭh|ḍh|th|dh|ph|bh)|([bcdfghjklmnpqrstvwxyzśṣṭḍṇñṅ])\1|[bgjlvśṣṭḍṇñṅ]|(?<![tmn])y)\.(?=$|[\s|),;:!?])/i;
// Regression #7: DB30 Chinese Uddāna, colophon, translator footnote, inline speaker tag, punctuation & Pali glossary leak guard
const DB30_ZH_LEAK_RE =
  /附註[：:]|其攝頌|攝頌[：:]|終了[。.]?$|完成[。.]?$|[（(][^）)]{1,12}說[：:][）)]|，\s*、|[\u4e00-\u9fff]\.[\u4e00-\u9fff]|[（(][a-zāīūṛṝḷḹṃḥṅñṭḍṇśṣ]{4,}[）)]/i;

const ENCODING_OR_SIGLUM_LEAK_RE =
  /(?:(?<=\s|^)\.[tdnrsmlh]|~n|\^n|"s|`s|-i\b|\+[a-z]|(?<![a-zA-Z])[A-Z]{2,}(?![a-z])|r-i)/;
const BOILERPLATE_RE =
  /\b(?:Based on|Input by|COPYRIGHT|Creative Commons|Final Rubric|Subject\(s\):|miniature|This text has been|All rights reserved|Permanent link)\b|https?:\/\/|\bfunction\s*\(|\$\(\s*["']/i;
const BANNED_FALLBACK_RE =
  /sarva-tathāgata-hṛdaya-dhāraṇī svāhā|munimuni mahāmuni śākyamuni|oṃ namo bhagavate svāhā/i;
const UNRESOLVED_GAIJI_RE = /#(?:CB|SD|RJ)-?[0-9A-Za-z]+|\[(?:CB|SD|RJ)[0-9A-Za-z-]+\]/;
const YAHKSA_RE = /yaḥkṣa/i;
const COMMENTARY_LEAK_RE = /[（(][^）)]*(?:切|反|去声|上声|平声|入声)[）)]/;
const BAD_DERIVED_CLASSICAL_RE = /拿喃|毗耶入/;
const BMP_COMPAT_RE = /[\uF900-\uFAFF]/;
const PUA_RE = /[\uE000-\uF8FF]|[\u{F0000}-\u{10FFFF}]/u;
const LONE_SURROGATE_RE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;
const FORBIDDEN_CODE_TOKEN_RE = /\bTODO\s*:|\bFIXME\s*:|\blorem ipsum\b/i;

const EXPECTED_28_PARITTA_UIDS = [
  'kp5', 'kp6', 'kp7', 'kp8', 'kp9',
  'snp1.6', 'snp1.7', 'snp1.8', 'snp2.1', 'snp2.3', 'snp2.4',
  'an3.155', 'an4.67', 'an10.60', 'an11.15',
  'ja35', 'ja159',
  'sn2.9', 'sn2.10', 'sn11.3', 'sn46.14', 'sn46.15', 'sn46.16', 'sn56.11',
  'dn20', 'dn32', 'mn86', 'mn116',
];

function normalizeTitleForDedup(s: string): string {
  return (s || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\[[^\]]*\]/g, ' ')
    .replace(/\([^)]*\)/g, ' ')
    .replace(/\b(?:plain text|transliteration|chapter\s+\d+|part\s+\d+|vol\.?\s*\d+|section\s+\d+|1\s*-\s*4|1\s+4|buddhist)\b/g, ' ')
    .replace(/[^a-z0-9]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function findVersesByPali(entry: DharaniEntry, paliRe: RegExp) {
  return entry.verses.filter((v) => paliRe.test(v.iast));
}

function findDb30VerseBySegment(uid: string, segKey: string) {
  const rec = DB30_SUTTACENTRAL_PARITTA_CORPUS.parittaSuttas.find((s) => s.uid === uid);
  if (!rec) return undefined;
  const parseSeg = (k: string) => {
    const part = k.split(':')[1] || '';
    const [maj, min] = part.split('.').map((n) => parseInt(n, 10));
    return [Number.isFinite(maj) ? maj : -1, Number.isFinite(min) ? min : -1];
  };
  const [tMaj, tMin] = parseSeg(segKey);
  return rec.verses.find((v) => {
    if (v.segmentStart === segKey || v.segmentEnd === segKey) return true;
    const [sMaj, sMin] = parseSeg(v.segmentStart);
    const [eMaj, eMin] = parseSeg(v.segmentEnd);
    const afterStart = tMaj > sMaj || (tMaj === sMaj && tMin >= sMin);
    const beforeEnd = tMaj < eMaj || (tMaj === eMaj && tMin <= eMin);
    return afterStart && beforeEnd;
  });
}

describe('Tier 5 Category IV (M4): Silk Road Turfan Sanskrit (DB29) & Theravāda Pali Paritta (DB30)', () => {
  it('1. Exports all 4 PROJECT.md contracts, fast adapter init (< 5s), non-empty entries, and transparent BBAW DTA / IDP / SWTF & Jayamaṅgala coverage manifests', () => {
    // Regression #10: Adapter module init must be instantaneous (< 5,000 ms, no synchronous translateSanskritVerse stall!)
    expect(TIER5_SILKROAD_PALI_ADAPTER_INIT_MS).toBeLessThan(5_000);
    expect(TIER5_SILKROAD_PALI_ADAPTED_DHARANIS.length).toBeGreaterThanOrEqual(135);
    expect(TIER5_SILKROAD_PALI_ADAPTED_DHARANIS.every((e) => e.verses.length > 0)).toBe(true);

    expect(TIER5_SILKROAD_PALI_DATABASE_SUMMARIES).toHaveLength(2);
    const db29Sum = TIER5_SILKROAD_PALI_DATABASE_SUMMARIES.find((s) => s.id === 'db29_turfan_silkroad')!;
    const db30Sum = TIER5_SILKROAD_PALI_DATABASE_SUMMARIES.find((s) => s.id === 'db30_suttacentral_paritta')!;
    expect(db29Sum).toBeDefined();
    expect(db30Sum).toBeDefined();

    expect(db29Sum.numericId).toBe(29);
    expect(db29Sum.priorityTier).toBe(5);
    expect(db29Sum.primaryLanguage).toBe('sanskrit');
    expect(db29Sum.totalRecordsCount).toBe(
      DB29_TURFAN_SILKROAD_CORPUS.turfanSfRecords.length +
        DB29_TURFAN_SILKROAD_CORPUS.bilaraSfRecords.length +
        DB29_TURFAN_SILKROAD_CORPUS.gretilTurfanRecords.length
    );

    expect(db30Sum.numericId).toBe(30);
    expect(db30Sum.priorityTier).toBe(5);
    expect(db30Sum.primaryLanguage).toBe('pali');
    expect(db30Sum.totalRecordsCount).toBe(28);

    // Transparent DB29 sourceCoverageManifest accounting
    const m29 = db29Sum.sourceCoverageManifest;
    expect(m29.some((x) => x.status === 'ingested' && x.recordCount === 93 && /sc-data/i.test(x.subSource))).toBe(true);
    expect(m29.some((x) => x.status === 'ingested' && x.recordCount === 2 && /bilara-data/i.test(x.subSource))).toBe(true);
    expect(m29.some((x) => x.status === 'ingested' && x.recordCount >= 10 && /GRETIL/i.test(x.subSource))).toBe(true);
    expect(
      m29.some(
        (x) =>
          x.status === 'replaced-by-mirror' &&
          x.recordCount === 0 &&
          /BBAW/i.test(x.subSource) &&
          /Sogdian|Brāhmī/i.test(x.notes) &&
          /Hoffmann 1939/i.test(x.notes)
      )
    ).toBe(true);
    expect(
      m29.some(
        (x) =>
          x.status === 'offline-or-pending' &&
          x.recordCount === 0 &&
          /IDP|Qalamos/i.test(x.subSource) &&
          /403/.test(x.notes)
      )
    ).toBe(true);
    expect(
      m29.some(
        (x) =>
          x.status === 'offline-or-pending' &&
          x.recordCount === 0 &&
          /SWTF/i.test(x.subSource) &&
          /2026.*2027|Trier/i.test(x.notes) &&
          /woerterbuchnetz/i.test(x.notes)
      )
    ).toBe(true);

    // Transparent DB30 sourceCoverageManifest accounting
    const m30 = db30Sum.sourceCoverageManifest;
    expect(m30.some((x) => x.status === 'ingested' && x.recordCount === 28 && /bilara-data/i.test(x.subSource))).toBe(true);
    expect(m30.some((x) => x.status === 'ingested' && x.recordCount === 21 && /sc-data/i.test(x.subSource))).toBe(true);
    expect(
      m30.some(
        (x) =>
          x.status === 'offline-or-pending' &&
          x.recordCount === 0 &&
          /Jayamaṅgala/i.test(x.subSource) &&
          /404|Not Found/i.test(x.notes)
      )
    ).toBe(true);

    // Proxy hosts & JSON manifest contracts
    expect(TIER5_SILKROAD_PALI_PROXY_HOSTS).toEqual(
      expect.arrayContaining([
        'suttacentral.net',
        'raw.githubusercontent.com',
        'gretil.sub.uni-goettingen.de',
        'turfan.bbaw.de',
      ])
    );
    expect(TIER5_SILKROAD_PALI_JSON_MANIFEST).toHaveLength(2);
    expect(TIER5_SILKROAD_PALI_JSON_MANIFEST.map((m) => m.jsonPath)).toEqual([
      'public/data/tier5/db29_turfan_silkroad.json',
      'public/data/tier5/db30_suttacentral_paritta.json',
    ]);
  }, 60_000);

  it('2. Covers all 93/93 sc-data/sf files, exact 7 CC0 EN alignments, nagsū ii.3 dhāraṇī, zero sf259/sf68 splits, clean shtRefs/sf36 MAV refs, Bower MS clarity, and zero GRETIL overlap', () => {
    expect(DB29_TURFAN_SILKROAD_CORPUS.turfanSfRecords).toHaveLength(93);
    expect(DB29_TURFAN_SILKROAD_CORPUS.bilaraSfRecords).toHaveLength(1);
    expect(DB29_TURFAN_SILKROAD_CORPUS.gretilTurfanRecords.length).toBeGreaterThanOrEqual(10);

    // Verify mismatched upstream <article id> files use filename-derived UIDs!
    const sfUids = new Set(DB29_TURFAN_SILKROAD_CORPUS.turfanSfRecords.map((r) => r.uid));
    for (const expectedUid of ['sf74', 'sf140', 'sf258', 'sf259', 'sf276', 'sf299']) {
      expect(sfUids.has(expectedUid), `missing filename-derived UID ${expectedUid}`).toBe(true);
    }

    // Verify all 7 CC0 English translations are ingested with db-original provenance
    for (const enUid of ['sf89', 'sf151', 'sf152', 'sf154', 'sf168', 'sf238', 'sf259']) {
      const entry = TIER5_SILKROAD_PALI_ADAPTED_DHARANIS.find((e) => e.id === `db29-sc-${enUid}`)!;
      expect(entry, `missing db29-sc-${enUid}`).toBeDefined();
      expect(entry.verses.length).toBeGreaterThan(0);
      expect(entry.verses.every((v) => v.fieldSources?.meaningEn === 'db-original')).toBe(true);
    }

    // Regression #6: Exact EN alignment checks across sf154, sf89, sf168, sf259
    const sf154 = TIER5_SILKROAD_PALI_ADAPTED_DHARANIS.find((e) => e.id === 'db29-sc-sf154')!;
    expect(sf154.verses).toHaveLength(40);
    expect(sf154.verses[0].iast).toMatch(/^evaṃ mayā śrutam/i);
    expect(sf154.verses[0].meaningEn.trim()).not.toMatch(/^Success!?$/i);
    expect(sf154.verses[0].meaningEn).toMatch(/^Thus have I heard/i);

    const sf89 = TIER5_SILKROAD_PALI_ADAPTED_DHARANIS.find((e) => e.id === 'db29-sc-sf89')!;
    expect(sf89.verses).toHaveLength(16);
    expect(sf89.verses[1].meaningEn).toContain('whatever ascetics or brahmins conceive');

    const sf168 = TIER5_SILKROAD_PALI_ADAPTED_DHARANIS.find((e) => e.id === 'db29-sc-sf168')!;
    expect(sf168.verses).toHaveLength(10);

    const sf259 = TIER5_SILKROAD_PALI_ADAPTED_DHARANIS.find((e) => e.id === 'db29-sc-sf259')!;
    expect(sf259.verses).toHaveLength(288);
    expect(sf259.verses[0].meaningEn).toContain('Uruvelā');
    expect(sf259.verses[sf259.verses.length - 1].meaningEn).toContain('Yes, Venerable Sir');

    // Wave 3 Regression: sf238 exact 22:22 Nidāna 1:1 CC0 EN alignment + zero unmatched trailing single quotes
    const sf238 = TIER5_SILKROAD_PALI_ADAPTED_DHARANIS.find((e) => e.id === 'db29-sc-sf238')!;
    expect(sf238.verses).toHaveLength(22);
    expect(sf238.verses[2].meaningEn).toMatch(/What is conditional origination from the beginning/i);
    expect(sf238.verses[6].meaningEn).toMatch(/what is ignorance\?/i);
    expect(sf238.verses[6].meaningEn).toMatch(/This is called ignorance/i);
    expect(sf238.verses[7].meaningEn).toMatch(/What are volitional processes\?/i);
    expect(sf238.verses[7].meaningEn).toMatch(/three volitional processes/i);
    expect(sf238.verses[8].meaningEn).toMatch(/what is consciousness\?/i);
    expect(sf238.verses[8].meaningEn).toMatch(/six consciousnesses/i);
    expect(sf238.verses[10].meaningEn).toMatch(/six sense-spheres/i);
    expect(sf238.verses[10].meaningEn).toMatch(/six internal sense-spheres/i);
    expect(sf238.verses[12].meaningEn).toMatch(/three feelings/i);
    expect(sf238.verses[15].meaningEn).toMatch(/three continuations/i);
    expect(sf238.verses[17].meaningEn).toMatch(/what is old age\?/i);
    expect(sf238.verses[17].meaningEn).toMatch(/What is death\?/i);
    expect(sf238.verses[6].iast).toContain("'jñānam");
    for (const v of sf238.verses) {
      expect(/'(?=$|[\s|,.;:!?])/.test(v.iast), `unmatched trailing single quote in ${v.id}: ${v.iast}`).toBe(false);
    }

    // Regression #4 + Wave 3 Regression: sf259 (54 splits) & sf68 (all 12 folio splits + 5 <span class='del'> mid-word splits)
    const sf259Iast = sf259.verses.map((v) => v.iast).join(' ');
    expect(sf259Iast).toMatch(/urubilvāyāṃ/i);
    expect(sf259Iast).toMatch(/viharati/i);
    expect(sf259Iast).toMatch(/tirobhāvaṃ/i);
    expect(sf259Iast).toMatch(/pratyanubhavati/i);
    expect(sf259Iast).toMatch(/paṇḍitavijñavedanīyaḥ/i);
    expect(sf259Iast).not.toMatch(/\bu\s+rubilvāyāṃ\b/i);
    expect(sf259Iast).not.toMatch(/\bviha\s+rati\b/i);

    const sf68 = TIER5_SILKROAD_PALI_ADAPTED_DHARANIS.find((e) => e.id === 'db29-sc-sf68')!;
    const sf68Iast = sf68.verses.map((v) => v.iast).join(' ');
    expect(sf68Iast).toMatch(/apayāne/i);
    expect(sf68Iast).toMatch(/samanvāgato/i);
    expect(sf68Iast).toMatch(/āsravakṣayam/i);
    expect(sf68Iast).toContain('tomaragrahe');
    expect(sf68Iast).toContain('āryaśrāvakaḥ');
    expect(sf68Iast).toContain('nyasanasaṃkhyāmudrāyāṃ');
    expect(sf68Iast).toContain('karmasthānamanvāgamayituṃ');
    expect(sf68Iast).toContain('prādhāni-kāṃgaiḥ');
    expect(sf68Iast).not.toMatch(
      /\bto\s+maragrahe\b|\bā\s+ryaśrāvaka|\bnyasana\s+saṃkhyāmudrāyāṃ\b|\bkarmasthāna\s+manvāgamayituṃ\b|\bprādhāni-kāṃ\s+gaiḥ/
    );

    // Regression #5: sf36 MAV bilaraReferenceSample (60 non-empty entries, zero empty strings)
    const sf36 = DB29_TURFAN_SILKROAD_CORPUS.turfanSfRecords.find((r) => r.uid === 'sf36')!;
    expect(sf36.bilaraReferenceCount).toBeGreaterThan(500);
    expect(sf36.bilaraReferenceSample).toHaveLength(60);
    expect(sf36.bilaraReferenceSample!.every((s) => typeof s === 'string' && s.trim().length > 0)).toBe(true);
    expect(sf36.bilaraReferenceSample).toContain('MAV 30');

    // Distinct Candrasūtra recensions (Campā vs Wille Śrāvastī)
    const sf276Campa = TIER5_SILKROAD_PALI_ADAPTED_DHARANIS.find((e) => e.id === 'db29-sc-sf276')!;
    const sf276Wille = TIER5_SILKROAD_PALI_ADAPTED_DHARANIS.find((e) => e.id === 'db29-bilara-sf276')!;
    expect(sf276Campa.verses.map((v) => v.iast).join(' ')).toMatch(/caṃpāyāṃ/i);
    expect(sf276Wille.verses.map((v) => v.iast).join(' ')).toMatch(/śrāvastyāṃ/i);

    // Crown jewel protective texts: sf258 snake-bite dhāraṇī, nagsū ii.3 Brahmā Sanatkumāra dhāraṇī, Bower MS Mahāmāyūrī
    const sf258 = TIER5_SILKROAD_PALI_ADAPTED_DHARANIS.find((e) => e.id === 'db29-sc-sf258')!;
    const sf258Iast = sf258.verses.map((v) => v.iast).join(' ');
    expect(sf258Iast).toContain('otuṃbile');
    expect(sf258Iast).toContain('svāhā');

    // Regression #2: nagsū ii.3 primary Brahmā Sanatkumāra apotropaic dhāraṇī presence
    const nagar = TIER5_SILKROAD_PALI_ADAPTED_DHARANIS.find((e) => e.id === 'db29-gretil-nagaropamasUtra')!;
    expect(nagar).toBeDefined();
    const nagarIast = nagar.verses.map((v) => v.iast).join(' ').toLowerCase();
    expect(nagarIast).toContain('purime');
    expect(nagarIast).toMatch(/ghori\s+gandhāri/);
    expect(nagarIast).toContain('alasāpati');
    expect(nagarIast).toContain('padumāpati kumudāpati svāha');

    const bower = TIER5_SILKROAD_PALI_ADAPTED_DHARANIS.find((e) => e.id === 'db29-gretil-bower-manuscript')!;
    expect(bower).toBeDefined();
    expect(bower.titleZh).toContain('第 I–V 部');
    expect(bower.titleZh).toContain('第 VI–VII 部');
    expect(bower.deityZh).toContain('第 VI–VII 部');
    expect(bower.meritsAndSummaryZh).toContain('卷次結構說明');
    const bowerIast = bower.verses.map((v) => v.iast).join(' ');
    expect(bowerIast).toMatch(/mahāmāyūrī/i);
    expect(bowerIast).toMatch(/tadyathā/i);
    expect(bowerIast).toMatch(/svāhā/i);

    // Regression #5: Clean shtRefs (no unmatched parens/brackets, case-insensitive unique per record, >= 150 GRETIL refs)
    const allDb29Records = [
      ...DB29_TURFAN_SILKROAD_CORPUS.turfanSfRecords,
      ...DB29_TURFAN_SILKROAD_CORPUS.bilaraSfRecords,
      ...DB29_TURFAN_SILKROAD_CORPUS.gretilTurfanRecords,
    ];
    for (const r of allDb29Records) {
      const seenLower = new Set<string>();
      for (const ref of r.shtRefs) {
        expect(/[()\[\],;:]/.test(ref), `dirty shtRef "${ref}" in ${r.id}`).toBe(false);
        expect(ref.split('(').length, `unbalanced parens in "${ref}" (${r.id})`).toBe(ref.split(')').length);
        const low = ref.toLowerCase();
        expect(seenLower.has(low), `duplicate case-insensitive shtRef "${ref}" in ${r.id}`).toBe(false);
        seenLower.add(low);
      }
    }
    const totalGretilSht = DB29_TURFAN_SILKROAD_CORPUS.gretilTurfanRecords.reduce(
      (sum, r) => sum + r.shtRefs.length,
      0
    );
    expect(totalGretilSht).toBeGreaterThanOrEqual(150);

    // Direct DB30 Paritta cross-links in DB29 sf records
    const sf140 = DB29_TURFAN_SILKROAD_CORPUS.turfanSfRecords.find((r) => r.uid === 'sf140')!;
    expect(sf140.parallels.db30Paritta).toContain('dn20');
    const sf137 = DB29_TURFAN_SILKROAD_CORPUS.turfanSfRecords.find((r) => r.uid === 'sf137')!;
    expect(sf137.parallels.db30Paritta).toContain('sn11.3');

    // Independent programmatic zero-duplication check against ALL 4 existing repo GRETIL files + sc-data/sf + bilara sf276!
    const existingFiles = new Set<string>();
    const existingTitles = new Set<string>();
    const reg = (f?: string, t?: string) => {
      if (f) existingFiles.add(f.toLowerCase().trim());
      if (t) {
        const nt = normalizeTitleForDedup(t);
        if (nt.length >= 4) existingTitles.add(nt);
      }
    };
    for (const r of JSON.parse(fs.readFileSync(path.join(ROOT, 'public/data/baseline/gretil_auth_records.json'), 'utf8'))) {
      reg(r.fileName || r.filename, r.titleSanskrit);
    }
    const db3 = JSON.parse(fs.readFileSync(path.join(ROOT, 'public/data/tier1/db3_dsbc_gretil.json'), 'utf8'));
    for (const r of db3.gretilExpandedRecords || []) reg(r.filename, r.titleSanskrit);
    const db16 = JSON.parse(fs.readFileSync(path.join(ROOT, 'public/data/tier4/db16_sanskrit_tantra_ext.json'), 'utf8'));
    for (const r of db16.gretilTeiRecords || []) reg(r.fileName, r.titleIast);
    const gamText = fs.readFileSync(path.join(ROOT, 'src/data/kosa-generated/gretilAllMantras.ts'), 'utf8');
    const gamRecords = JSON.parse(
      gamText.match(/export const ALL_GRETIL_MANTRA_RECORDS[^=]*=\s*(\[[\s\S]*\]);/)![1]
    );
    for (const r of gamRecords) reg(r.file, r.titleSanskrit);
    for (const r of DB29_TURFAN_SILKROAD_CORPUS.turfanSfRecords) reg(undefined, r.titleIast);
    reg('sa_candrasUtra.txt', 'Candrasūtra');

    for (const rec of DB29_TURFAN_SILKROAD_CORPUS.gretilTurfanRecords) {
      expect(existingFiles.has(rec.fileName.toLowerCase()), `duplicate GRETIL file ${rec.fileName}`).toBe(false);
      const nt1 = normalizeTitleForDedup(rec.gretilHeaderTitle);
      const nt2 = normalizeTitleForDedup(rec.titleIast);
      expect(existingTitles.has(nt1), `duplicate GRETIL header title ${rec.gretilHeaderTitle}`).toBe(false);
      expect(existingTitles.has(nt2), `duplicate GRETIL work title ${rec.titleIast}`).toBe(false);
    }
  }, 60_000);

  it('3. Covers all 28/28 canonical Pali Paritta suttas, 100% dn32 R2 EN recovery, zero ZH leaks, an4.67/ja35 fidelity, and key Pali↔Chinese alignment anchors', () => {
    const db30Entries = TIER5_SILKROAD_PALI_ADAPTED_DHARANIS.filter(
      (e) => e.provenance.databaseId === 'db30_suttacentral_paritta'
    );
    expect(db30Entries).toHaveLength(28);
    const actualUids = DB30_SUTTACENTRAL_PARITTA_CORPUS.parittaSuttas.map((s) => s.uid);
    expect(actualUids).toEqual(EXPECTED_28_PARITTA_UIDS);

    // dn32 Āṭānāṭiya canonical title & 100% CC0 Sujato English recovery
    const dn32 = db30Entries.find((e) => e.id === 'db30-sc-dn32')!;
    expect(dn32).toBeDefined();
    expect(dn32.titleZh).toContain('阿吒那胝經');
    expect(dn32.titleZh).not.toContain('稻竿經');
    expect(dn32.provenance.manuscriptNotesZh).toContain('稻竿經');
    expect(dn32.verses.length).toBeGreaterThanOrEqual(130);
    expect(dn32.verses.every((v) => v.meaningEn.trim().length > 0 && v.fieldSources?.meaningEn === 'db-original')).toBe(true);

    // Regression #9: dn32 Recitation II 100% segment EN coverage (previously dropped 22 segments!)
    const dn32Seg12_2 = findDb30VerseBySegment('dn32', 'dn32:12.2')!;
    expect(dn32Seg12_2?.meaningEn.toLowerCase()).toContain('four great kings');
    expect(dn32Seg12_2?.meaningZh).toContain('這一夜');

    const dn32Seg12_5 = findDb30VerseBySegment('dn32', 'dn32:12.5')!;
    const dn32Seg12_8 = findDb30VerseBySegment('dn32', 'dn32:12.8')!;
    const dn32OpeningEn = [dn32Seg12_5?.meaningEn, dn32Seg12_8?.meaningEn].join(' ');
    expect(dn32OpeningEn).toContain('confidence in the Buddha');
    expect(dn32OpeningEn).toContain('refrain from killing');

    const dn32Seg12_201 = findDb30VerseBySegment('dn32', 'dn32:12.201')!;
    expect(dn32Seg12_201?.meaningEn.toLowerCase()).toContain('parrots and mynah');

    const dn32Seg12_232 = findDb30VerseBySegment('dn32', 'dn32:12.232')!;
    expect(dn32Seg12_232?.meaningEn).toContain('learn this Āṭānāṭiya protection well');
    expect(dn32Seg12_232?.meaningEn).toContain('malicious intent');

    const dn32Seg12_245 = findDb30VerseBySegment('dn32', 'dn32:12.245')!;
    expect(dn32Seg12_245?.meaningEn).toContain('fierce, cruel, and violent');

    const dn32Seg12_247 = findDb30VerseBySegment('dn32', 'dn32:12.247')!;
    expect(dn32Seg12_247?.meaningEn).toContain('malicious intent');

    const dn32Seg12_271 = findDb30VerseBySegment('dn32', 'dn32:12.271')!;
    expect(dn32Seg12_271?.meaningEn).toContain('This, good fellow, is the Āṭānāṭiya protection');
    expect(dn32Seg12_271?.meaningEn).toContain('guarding, protection, safety, and comfort');

    const dn32Seg12_274 = findDb30VerseBySegment('dn32', 'dn32:12.274')!;
    expect(dn32Seg12_274?.meaningEn.toLowerCase()).toContain('four great kings got up from their seats');

    // Regression #7 & #8: Zero ZH leaks + an4.67 body preserved + ja35 全知火神 + kp5/kp7 hygiene
    const an4_67 = db30Entries.find((e) => e.id === 'db30-sc-an4_67')!;
    expect(an4_67.verses.map((v) => v.meaningZh).join(' ')).toContain('當時，某位比丘在舍衛城被蛇咬死了');

    const ja35 = db30Entries.find((e) => e.id === 'db30-sc-ja35')!;
    expect(ja35.verses[0].meaningZh).toContain('全知火神');
    expect(ja35.verses[0].meaningZh).not.toContain('生主火神');

    for (const kpUid of ['db30-sc-kp5', 'db30-sc-snp2_4']) {
      const kp = db30Entries.find((e) => e.id === kpUid)!;
      const kpV12 = findVersesByPali(kp, /Phuṭṭhassa lokadhammehi/i)[0];
      expect(kpV12).toBeDefined();
      expect(kpV12.index).toBe(12);
      expect(kpV12.meaningZh).toContain('無憂、染安穩');
      expect(kp.verses.some((v) => /，\s*、/.test(v.meaningZh))).toBe(false);
    }

    const kp7 = db30Entries.find((e) => e.id === 'db30-sc-kp7')!;
    expect(kp7.verses.some((v) => v.meaningZh.includes('鬼親戚說'))).toBe(false);
    expect(kp7.verses[3].meaningZh).toContain('願這個（佈施）');

    // Regression #8: Key Pali ↔ Chinese alignment anchors across all drifted suttas
    // dn32 R1 & R2 gāthās + prose boundaries
    const dn32Vipassi = findVersesByPali(dn32, /Vipassissa ca namatthu/i);
    expect(dn32Vipassi).toHaveLength(2);
    for (const v of dn32Vipassi) expect(v.meaningZh).toContain('禮敬毘婆尸');

    const dn32Konagamana = findVersesByPali(dn32, /Koṇāgamanassa namatthu/i);
    expect(dn32Konagamana).toHaveLength(2);
    for (const v of dn32Konagamana) expect(v.meaningZh).toContain('禮敬拘那含牟尼');

    const dn32Peacock = findDb30VerseBySegment('dn32', 'dn32:7.52')!;
    expect(dn32Peacock?.meaningZh).toContain('孔雀');

    const dn32R1Depart = findDb30VerseBySegment('dn32', 'dn32:11.4')!;
    expect(dn32R1Depart?.meaningZh).toContain('四大王起座');
    expect(dn32R1Depart?.meaningZh).not.toContain('終了');

    const dn32R2Alakamanda = findDb30VerseBySegment('dn32', 'dn32:12.233')!;
    expect(dn32R2Alakamanda?.meaningZh).toMatch(/阿了葛曼達|村落或城鎮/);
    expect(dn32R2Alakamanda?.meaningZh).not.toContain('這非經常被聽聞');

    const dn32Closing = findDb30VerseBySegment('dn32', 'dn32:13.5')!;
    expect(dn32Closing?.meaningZh).toContain('這就是世尊所說');

    // Wave 3 Regression (dn32): R1 v6/v7 boundary, Magadha bandits simile (v65/v140), R2 v83/v84 boundary
    const dn32V6 = findDb30VerseBySegment('dn32', 'dn32:2.11')!;
    const dn32V7 = findDb30VerseBySegment('dn32', 'dn32:2.13')!;
    expect(dn32V6?.meaningZh).toContain('大多數夜叉是不離殺生者');
    expect(dn32V6?.meaningZh).not.toContain('有世尊的弟子');
    expect(dn32V7?.meaningZh).toContain('有世尊的弟子');
    expect(dn32V7?.meaningZh).toContain('以沈默同意了');
    expect(dn32V7?.meaningZh.length).toBeGreaterThan(80);
    expect(findDb30VerseBySegment('dn32', 'dn32:9.3')?.meaningZh).toContain('猶如在摩揭陀國王的王國中有大盜');
    expect(findDb30VerseBySegment('dn32', 'dn32:12.242')?.meaningZh).toContain('猶如在摩揭陀國王的王國中有大盜');
    expect(findDb30VerseBySegment('dn32', 'dn32:12.11')?.meaningZh).not.toContain('在那裡，有對世尊這教語無淨信');
    expect(findDb30VerseBySegment('dn32', 'dn32:12.12')?.meaningZh).toMatch(/^在那裡，有對世尊這教語無淨信/);

    // mn86 Childbirth Paritta lead-in, truth-act, Arhatship boundary & closing stanza
    const mn86V38 = findDb30VerseBySegment('mn86', 'mn86:14.6')!;
    expect(mn86V38?.meaningZh).toContain('從施食處返回');
    expect(mn86V38?.meaningZh).not.toContain('那樣的話，鴦掘摩羅');
    const mn86V39 = findDb30VerseBySegment('mn86', 'mn86:15.1')!;
    expect(mn86V39?.meaningZh).toContain('那樣的話，鴦掘摩羅！去見那位婦人');
    const mn86Truth = findDb30VerseBySegment('mn86', 'mn86:15.8')!;
    expect(mn86Truth?.meaningZh).toContain('從我以聖者之生而生後');
    expect(mn86Truth?.meaningZh).toContain('胎兒會平安');
    expect(mn86Truth?.meaningZh).not.toContain('為了托鉢進入舍衛城');
    const mn86V48 = findDb30VerseBySegment('mn86', 'mn86:16.2')!;
    expect(mn86V48?.meaningZh).toContain('成為眾阿羅漢之一');
    const mn86V49 = findDb30VerseBySegment('mn86', 'mn86:17.1')!;
    expect(mn86V49?.meaningZh).not.toContain('成為眾阿羅漢之一');
    const mn86Final = findDb30VerseBySegment('mn86', 'mn86:18.63')!;
    expect(mn86Final?.meaningZh).toContain('已得到三明');

    // mn116 five-mountains dialogue turns (all 5 "Yes, sir." + 3.1/3.2 boundary) & closing Paccekabuddha stanzas
    const mn116 = db30Entries.find((e) => e.id === 'db30-sc-mn116')!;
    for (const yesSeg of ['mn116:2.2', 'mn116:2.5', 'mn116:2.8', 'mn116:2.11', 'mn116:2.14']) {
      expect(findDb30VerseBySegment('mn116', yesSeg)?.meaningZh, `mn116 ${yesSeg}`).toMatch(/是的，大德/);
    }
    const mn116IsigiliSame = findDb30VerseBySegment('mn116', 'mn116:3.1')!;
    expect(mn116IsigiliSame?.meaningZh).toContain('僅這個名稱、僅這個安立');
    expect(mn116IsigiliSame?.meaningZh).not.toContain('五百位辟支佛');
    expect(findDb30VerseBySegment('mn116', 'mn116:3.2')?.meaningZh).toContain('五百位辟支佛');
    const mn116Jeto = findVersesByPali(mn116, /Jeto jayanto padumo uppalo ca/i)[0];
    expect(mn116Jeto?.meaningZh).toContain('居大、若延大');
    const mn116Final = findDb30VerseBySegment('mn116', 'mn116:7.1')!;
    expect(mn116Final?.meaningZh).toContain('辟支佛');
    expect(mn116Final?.meaningZh).not.toMatch(/ariṭṭho|附註/i);

    // an10.60 perceptions, mid-quote boundary (v9/v10) & final recovery
    expect(findDb30VerseBySegment('an10.60', 'an10.60:5.1')?.meaningZh).toContain('無我想');
    const an10_60V9 = findDb30VerseBySegment('an10.60', 'an10.60:7.4')!;
    expect(an10_60V9?.meaningZh).toMatch(/』$/);
    const an10_60V10 = findDb30VerseBySegment('an10.60', 'an10.60:7.5')!;
    expect(an10_60V10?.meaningZh).toMatch(/^像這樣/);
    expect(an10_60V10?.meaningZh).not.toMatch(/^』/);
    const an10_60Pahana = findDb30VerseBySegment('an10.60', 'an10.60:8.1')!;
    expect(an10_60Pahana?.meaningZh).toContain('捨斷想');
    expect(an10_60Pahana?.meaningZh).not.toContain('我將吸氣');
    const an10_60Final = findDb30VerseBySegment('an10.60', 'an10.60:15.1')!;
    expect(an10_60Final?.meaningZh).toContain('痊癒');
    expect(an10_60Final?.meaningZh).not.toContain('其攝頌');

    // sn56.11 Four Noble Truths, 3 rounds & 12 aspects, closing
    expect(findDb30VerseBySegment('sn56.11', 'sn56.11:4.6')?.meaningZh).toContain('苦滅聖諦');
    const sn56_11 = db30Entries.find((e) => e.id === 'db30-sc-sn56_11')!;
    const sn56Rounds = findVersesByPali(sn56_11, /tiparivaṭṭaṃ dvādasākāraṃ/i);
    expect(sn56Rounds.length).toBeGreaterThanOrEqual(1);
    for (const v of sn56Rounds) {
      expect(v.meaningZh).toContain('三轉、十二行相');
      expect(v.meaningZh).not.toContain('五比丘們歡喜');
    }
    expect(findDb30VerseBySegment('sn56.11', 'sn56.11:10.4')?.meaningZh).toContain('歡喜世尊');

    // sn46.14 Buddha's question vs Kassapa's reply
    const sn46_14 = db30Entries.find((e) => e.id === 'db30-sc-sn46_14')!;
    expect(findVersesByPali(sn46_14, /Kacci te, kassapa, khamanīyaṃ/i)[0]?.meaningZh).toContain('你是否能忍受');
    expect(findDb30VerseBySegment('sn46.14', 'sn46.14:2.2')?.meaningZh).toContain('我不能忍受');

    // sn2.10 Rāhu closing gāthā & an3.155 closing gāthā
    const sn2_10Final = findDb30VerseBySegment('sn2.10', 'sn2.10:8.1')!;
    expect(sn2_10Final?.meaningZh).toContain('破裂成七片');
    expect(sn2_10Final?.meaningZh).not.toContain('二則迦葉與摩伽');

    expect(findDb30VerseBySegment('an3.155', 'an3.155:6.1')?.meaningZh).toContain('在佛陀的教說中增長');

    // Verify 21 sc-data ZH = db-original, 7 curated Pali→ZH = derived-reference, ZERO Tantric bīja nonsense
    const scZhSuttas = DB30_SUTTACENTRAL_PARITTA_CORPUS.parittaSuttas.filter((s) => s.hasScDataZh);
    const curatedZhSuttas = DB30_SUTTACENTRAL_PARITTA_CORPUS.parittaSuttas.filter((s) => !s.hasScDataZh);
    expect(scZhSuttas).toHaveLength(21);
    expect(curatedZhSuttas).toHaveLength(7);

    for (const s of curatedZhSuttas) {
      const entry = db30Entries.find((e) => e.id === s.id)!;
      expect(entry.verses.every((v) => v.fieldSources?.meaningZh === 'derived-reference')).toBe(true);
      expect(entry.verses.some((v) => v.meaningZh.includes('风大自在除障种子'))).toBe(false);
    }

    // Verify authentic Pali retroflex ḷ & geminates preserved verbatim in DB30 adapted verses
    const allDb30Iast = db30Entries.flatMap((e) => e.verses.map((v) => v.iast)).join(' ');
    expect(allDb30Iast).toMatch(/daḷhena/i);
    expect(allDb30Iast).toMatch(/virūḷhako/i);
    expect(allDb30Iast).toMatch(/veḷuvane/i);
    expect(allDb30Iast).toMatch(/paññā/i);
    expect(allDb30Iast).toMatch(/saṅghe/i);
  }, 60_000);

  it('4. Enforces 100% lossless JSON ↔ TS projection (exact JSON.stringify parity), JSON < 18 MiB, and every generated .ts <= 3.5 MiB with compact multiline literals (no JSON.parse)', () => {
    const pairs: Array<[string, Record<string, unknown>, string[]]> = [
      [
        TIER5_SILKROAD_PALI_JSON_MANIFEST[0].jsonPath,
        DB29_TURFAN_SILKROAD_CORPUS as unknown as Record<string, unknown>,
        TIER5_SILKROAD_PALI_JSON_MANIFEST[0].contentKeys,
      ],
      [
        TIER5_SILKROAD_PALI_JSON_MANIFEST[1].jsonPath,
        DB30_SUTTACENTRAL_PARITTA_CORPUS as unknown as Record<string, unknown>,
        TIER5_SILKROAD_PALI_JSON_MANIFEST[1].contentKeys,
      ],
    ];

    for (const [jsonPath, tsObj, contentKeys] of pairs) {
      const absJson = path.join(ROOT, jsonPath);
      expect(fs.existsSync(absJson), `missing ${jsonPath}`).toBe(true);
      expect(fs.statSync(absJson).size, `${jsonPath} exceeds 18 MiB`).toBeLessThan(HARD_MAX_BYTES);
      const rawJson = JSON.parse(fs.readFileSync(absJson, 'utf8')) as Record<string, unknown>;

      // Exact byte-identical serialization parity (preserves key order, zero truncation!)
      expect(JSON.stringify(tsObj), `JSON↔TS parity mismatch for ${jsonPath}`).toBe(JSON.stringify(rawJson));

      for (const topKey of contentKeys) {
        if (topKey === 'verses') continue;
        const jsonArr = rawJson[topKey] as Array<{ id: string; verses?: unknown[] }>;
        const tsArr = tsObj[topKey] as Array<{ id: string; verses?: unknown[] }>;
        expect(Array.isArray(jsonArr)).toBe(true);
        expect(Array.isArray(tsArr)).toBe(true);
        expect(tsArr.length, `${jsonPath}.${topKey} truncated`).toBe(jsonArr.length);
        for (let i = 0; i < jsonArr.length; i++) {
          expect(tsArr[i].id).toBe(jsonArr[i].id);
          if (Array.isArray(jsonArr[i].verses)) {
            expect(
              tsArr[i].verses?.length,
              `${jsonPath}.${topKey}[${jsonArr[i].id}].verses truncated`
            ).toBe(jsonArr[i].verses?.length);
          }
        }
      }
    }

    // Dynamic scan of ALL M4 generated TS files (strictly <= 3.5 MiB each, NO giant single-line JSON.parse!) + adapter
    const genDir = path.join(ROOT, 'src/data/generated');
    const genTsFiles = fs
      .readdirSync(genDir)
      .filter((f) => /^tier5SilkRoadPali.*\.ts$/.test(f))
      .sort()
      .map((f) => `src/data/generated/${f}`);
    expect(genTsFiles.length).toBeGreaterThanOrEqual(4);

    for (const rel of genTsFiles) {
      const abs = path.join(ROOT, rel);
      const bytes = fs.statSync(abs).size;
      expect(bytes, `${rel} exceeds 3.5 MiB Vite ssrTransform budget`).toBeLessThanOrEqual(MAX_GENERATED_TS_BYTES);
      expect(bytes, `${rel} exceeds 18 MiB`).toBeLessThan(HARD_MAX_BYTES);
      const text = fs.readFileSync(abs, 'utf8');
      expect(FORBIDDEN_CODE_TOKEN_RE.test(text), `forbidden TODO/FIXME/lorem ipsum in ${rel}`).toBe(false);
      expect(text.includes('JSON.parse('), `disallowed giant JSON.parse() in ${rel}`).toBe(false);
    }

    const adapterAbs = path.join(ROOT, 'src/data/kosa-corpus/tier5-silkroad-pali-adapter.ts');
    expect(fs.existsSync(adapterAbs)).toBe(true);
    expect(fs.statSync(adapterAbs).size).toBeLessThan(HARD_MAX_BYTES);
    expect(FORBIDDEN_CODE_TOKEN_RE.test(fs.readFileSync(adapterAbs, 'utf8'))).toBe(false);
  }, 60_000);

  it('5a. Passes exhaustive philological, apparatus, dot-stub, ZH-leak, dual-Siddhaṃ 92-codepoint, precomputed-meaning & lazy-getter checks on EVERY entry and EVERY verse', () => {
    expect(TIER5_SILKROAD_PALI_ADAPTED_DHARANIS.length).toBeGreaterThanOrEqual(135);

    const seenEntryIds = new Set<string>();
    const seenVerseIds = new Set<string>();
    const violations: string[] = [];
    let totalVersesChecked = 0;

    for (const entry of TIER5_SILKROAD_PALI_ADAPTED_DHARANIS) {
      if (seenEntryIds.has(entry.id)) violations.push(`duplicate entry id: ${entry.id}`);
      seenEntryIds.add(entry.id);

      if (!/^db(?:29|30)-/.test(entry.id)) {
        violations.push(`bad entry id prefix: ${entry.id}`);
      }
      // Regression #10: Unconditional non-empty entry & chanting contract checks
      if (entry.verses.length === 0) {
        violations.push(`zero verses in entry: ${entry.id}`);
      } else {
        if (!hasEntryCompleteOriginalSanskrit(entry)) {
          violations.push(`hasEntryCompleteOriginalSanskrit=false: ${entry.id}`);
        }
        if (!canChantDharaniEntry(entry)) {
          violations.push(`canChantDharaniEntry=false: ${entry.id}`);
        }
      }

      const metaText = [
        entry.titleZh,
        entry.titleSanskritIast,
        entry.titleEnglish,
        entry.meritsAndSummaryZh,
        entry.recitationTipsZh,
        entry.provenance.editionCitation,
        entry.provenance.manuscriptNotesZh,
        entry.provenance.rawSnippet || '',
      ].join(' ');
      if (PUA_RE.test(metaText)) violations.push(`PUA in meta: ${entry.id}`);
      if (BMP_COMPAT_RE.test(metaText)) violations.push(`BMP compat in meta: ${entry.id}`);
      if (LONE_SURROGATE_RE.test(metaText)) violations.push(`lone surrogate in meta: ${entry.id}`);
      if (UNRESOLVED_GAIJI_RE.test(metaText)) violations.push(`unresolved gaiji in meta: ${entry.id}`);

      const isDb30 = entry.provenance.databaseId === 'db30_suttacentral_paritta';

      for (const verse of entry.verses) {
        totalVersesChecked++;
        if (seenVerseIds.has(verse.id)) violations.push(`duplicate verse id: ${verse.id}`);
        seenVerseIds.add(verse.id);

        if (!/^db(?:29|30)-/.test(verse.id)) {
          violations.push(`bad verse id prefix: ${verse.id}`);
        }
        if (verse.fieldSources?.iast !== 'db-original') {
          violations.push(`fieldSources.iast !== db-original: ${verse.id}`);
        }

        // Verify lazy getters remain getters BEFORE access (critical for build_cloud_corpus_shards.ts & fieldProvenance.ts)
        for (const lazyProp of ['classicalTranslitZh', 'modernPhoneticZh', 'words'] as const) {
          const desc = Object.getOwnPropertyDescriptor(verse, lazyProp);
          if (!desc || typeof desc.get !== 'function') {
            violations.push(`missing lazy getter ${lazyProp} on ${verse.id}`);
          }
        }

        // Verify Option A precomputed concrete own strings on meaningZh & meaningEn (zero eager/deferred import stall!)
        const zhDesc = Object.getOwnPropertyDescriptor(verse, 'meaningZh');
        const enDesc = Object.getOwnPropertyDescriptor(verse, 'meaningEn');
        if (!zhDesc || typeof zhDesc.value !== 'string' || zhDesc.value.length === 0) {
          violations.push(`non-concrete or empty meaningZh on ${verse.id}`);
        }
        if (!enDesc || typeof enDesc.value !== 'string' || enDesc.value.length === 0) {
          violations.push(`non-concrete or empty meaningEn on ${verse.id}`);
        }

        const iast = verse.iast;
        if (!VALID_IAST_VERSE_RE.test(iast)) violations.push(`VALID_IAST_VERSE_RE fail: ${verse.id}`);
        if (UNICODE_ENGLISH_LEAK_RE.test(iast)) violations.push(`unicodeEnglishLeakRe fail: ${verse.id}`);
        if (CRITICAL_APPARATUS_PROSE_RE.test(iast)) {
          violations.push(`CRITICAL_APPARATUS_PROSE_RE fail: ${verse.id} :: ${iast.slice(0, 100)}`);
        }
        if (ROMAN_NUMERAL_HEADING_RE.test(iast)) {
          violations.push(`ROMAN_NUMERAL_HEADING_RE fail: ${verse.id} :: ${iast.slice(0, 100)}`);
        }
        if (LEADING_COLON_LEAK_RE.test(iast)) {
          violations.push(`LEADING_COLON_LEAK_RE fail: ${verse.id} :: ${iast.slice(0, 100)}`);
        }
        if (PARTIAL_AKSARA_DOT_STUB_RE.test(iast)) {
          violations.push(`PARTIAL_AKSARA_DOT_STUB_RE fail: ${verse.id} :: ${iast.slice(0, 100)}`);
        }
        if (ENCODING_OR_SIGLUM_LEAK_RE.test(iast)) violations.push(`encodingOrSiglumLeakRe fail: ${verse.id}`);
        if (BOILERPLATE_RE.test(iast)) violations.push(`boilerplateRe fail: ${verse.id}`);
        if (BANNED_FALLBACK_RE.test(iast)) violations.push(`bannedFallbackRe fail: ${verse.id}`);
        if (YAHKSA_RE.test(iast)) violations.push(`yahksaRe fail: ${verse.id}`);
        if (PUA_RE.test(iast) || LONE_SURROGATE_RE.test(iast)) violations.push(`PUA/surrogate in iast: ${verse.id}`);

        // Regression #7 + Wave 3 Regression: DB30 Chinese Uddāna / colophon / footnote / speaker-tag / quote / vocative hygiene
        if (isDb30) {
          if (DB30_ZH_LEAK_RE.test(verse.meaningZh)) {
            violations.push(`DB30_ZH_LEAK_RE fail: ${verse.id} :: ${verse.meaningZh.slice(0, 80)}`);
          }
          if (/^[』」）】]/.test(verse.meaningZh)) {
            violations.push(`DB30 orphaned leading closing-quote/bracket: ${verse.id} :: ${verse.meaningZh.slice(0, 40)}`);
          }
          if (/^[「『]?(?:比丘們！|大德！|親愛的先生！|阿難！)$/.test(verse.meaningZh)) {
            violations.push(`DB30 vocative-only stub: ${verse.id} :: ${verse.meaningZh}`);
          }
          if (/(?<!「)(?:親愛的先生！|大德！|比丘們！)$/.test(verse.meaningZh)) {
            violations.push(`DB30 dangling trailing vocative: ${verse.id} :: ${verse.meaningZh.slice(-30)}`);
          }
        }

        // BOTH Siddhaṃ engines MUST produce pure 92-codepoint NotoSansSiddham
        const sid1 = iastToSiddham(iast);
        const sid2 = iastToSiddhamUnicode(iast);
        if (!NOTO_SANS_SIDDHAM_VALID_RE.test(sid1)) violations.push(`iastToSiddham invalid: ${verse.id}`);
        if (!NOTO_SANS_SIDDHAM_VALID_RE.test(sid2)) violations.push(`iastToSiddhamUnicode invalid: ${verse.id}`);

        const mean = resolveEffectiveVerseMeaning(verse);
        if (!mean.meaningZh || isProvenancePlaceholderMeaning(mean.meaningZh) || mean.meaningZh.includes('契入本尊三昧总持')) {
          violations.push(`bad meaningZh: ${verse.id}`);
        }
        if (!mean.meaningEn || isProvenancePlaceholderMeaning(mean.meaningEn)) {
          violations.push(`bad meaningEn: ${verse.id}`);
        }
        if (PUA_RE.test(mean.meaningZh) || BMP_COMPAT_RE.test(mean.meaningZh) || LONE_SURROGATE_RE.test(mean.meaningZh)) {
          violations.push(`unicode hygiene fail in meaningZh: ${verse.id}`);
        }

        if (violations.length >= 25) break;
      }
      if (violations.length >= 25) break;
    }

    expect(totalVersesChecked).toBeGreaterThan(4500);
    expect(violations, `found ${violations.length} hygiene/provenance violations`).toEqual([]);
  }, 180_000);

  it('5b. Passes exhaustive resolveEffectiveVerseFields(verse, false) provenance & classical/modern phonetic hygiene on EVERY verse', () => {
    const violations: string[] = [];
    let totalVersesChecked = 0;

    for (const entry of TIER5_SILKROAD_PALI_ADAPTED_DHARANIS) {
      for (const verse of entry.verses) {
        totalVersesChecked++;
        const eff = resolveEffectiveVerseFields(verse, false);
        if (COMMENTARY_LEAK_RE.test(eff.classicalTranslitZh)) violations.push(`commentaryLeakRe fail: ${verse.id}`);
        if (BAD_DERIVED_CLASSICAL_RE.test(eff.classicalTranslitZh)) violations.push(`badDerivedClassicalRe fail: ${verse.id}`);
        if (BMP_COMPAT_RE.test(eff.classicalTranslitZh)) violations.push(`bmpCompatRe in classicalZh: ${verse.id}`);
        if (UNRESOLVED_GAIJI_RE.test(eff.classicalTranslitZh)) violations.push(`gaiji in classicalZh: ${verse.id}`);
        if (!eff.meaningZh || isProvenancePlaceholderMeaning(eff.meaningZh)) {
          violations.push(`eff.meaningZh placeholder: ${verse.id}`);
        }
        if (!eff.meaningEn || isProvenancePlaceholderMeaning(eff.meaningEn)) {
          violations.push(`eff.meaningEn placeholder: ${verse.id}`);
        }
        if (violations.length >= 25) break;
      }
      if (violations.length >= 25) break;
    }

    expect(totalVersesChecked).toBeGreaterThan(4500);
    expect(violations, `found ${violations.length} effective-field violations`).toEqual([]);
  }, 300_000);

  it('5c. Passes exhaustive verse.words non-empty gloss checks & post-access lazy-getter integrity on EVERY verse', () => {
    const violations: string[] = [];
    const validatedWordRefs = new Set<WordGloss>();
    let totalVersesChecked = 0;
    let totalWordSlotsChecked = 0;

    for (const entry of TIER5_SILKROAD_PALI_ADAPTED_DHARANIS) {
      for (const verse of entry.verses) {
        totalVersesChecked++;
        const words = verse.words;
        if (!words || words.length === 0) {
          violations.push(`empty words[]: ${verse.id}`);
        } else {
          totalWordSlotsChecked += words.length;
          for (let i = 0; i < words.length; i++) {
            const w = words[i];
            if (validatedWordRefs.has(w)) continue;
            if (!w.meaningZh || w.meaningZh.includes('契入本尊三昧总持') || w.meaningZh === '梵音詞節') {
              violations.push(`bad word gloss (${w.iast}): ${verse.id}`);
              break;
            }
            validatedWordRefs.add(w);
          }
        }

        // Verify lazy getters STILL remain getters after access
        for (const lazyProp of ['classicalTranslitZh', 'modernPhoneticZh', 'words'] as const) {
          const desc = Object.getOwnPropertyDescriptor(verse, lazyProp);
          if (!desc || typeof desc.get !== 'function') {
            violations.push(`post-access lazy getter lost for ${lazyProp} on ${verse.id}`);
          }
        }

        if (violations.length >= 25) break;
      }
      if (violations.length >= 25) break;
    }

    expect(totalVersesChecked).toBeGreaterThan(4500);
    expect(totalWordSlotsChecked).toBeGreaterThan(90000);
    expect(validatedWordRefs.size).toBeGreaterThan(20000);
    expect(violations, `found ${violations.length} word-gloss violations`).toEqual([]);
  }, 300_000);
});
