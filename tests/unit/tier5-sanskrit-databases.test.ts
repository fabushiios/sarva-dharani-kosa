/**
 * tests/unit/tier5-sanskrit-databases.test.ts
 *
 * Comprehensive Verification Suite for Milestone M1 — Category I:
 * Sanskrit Originals, Sādhanamālā & Manuscripts (DB17–DB22).
 *
 * Verifies every invariant from PROJECT.md & Explorer 1–3 contracts:
 *  - Contract exports (6 summaries, adapted entries, JSON manifest, 12 proxy hosts)
 *  - File size caps (STRICTLY < 18 MiB for every JSON & generated TS; enrichment < 15 MiB)
 *  - 1:1 lossless JSON <-> TS projection (zero .slice() truncation)
 *  - Strict IAST + BOTH NotoSansSiddham 92-codepoint converters on every verse
 *  - Zero PUA, lone surrogates, BMP compat U+F900..FAFF, unresolved gaiji, TODO/FIXME/lorem ipsum
 *  - Strict `verses: []` isolation for ALL non-Sanskrit witnesses & catalog/lexicon entries
 *  - Zero placeholder meanings or placeholder WordGlosses
 *  - Per-DB domain integrity checks for DB17, DB18, DB19, DB20 (+ enrichment JSON), DB21, DB22
 */
import fs from 'node:fs';
import path from 'node:path';
import { describe, it, expect } from 'vitest';
import {
  TIER5_SANSKRIT_DATABASE_SUMMARIES,
  TIER5_SANSKRIT_ADAPTED_DHARANIS,
  TIER5_SANSKRIT_JSON_MANIFEST,
  TIER5_SANSKRIT_PROXY_HOSTS,
} from '../../src/data/kosa-corpus/tier5-sanskrit-adapter';
import {
  DB17_SADHANAMALA_CORPUS,
  DB18_NGMCP_CORPUS,
  DB18_NGMCP_SOLR_CORPUS,
  DB19_TITUS_CETOM_CORPUS,
  DB20_SANSKRIT_LEXICONS_CORPUS,
  DB21_GANDHARI_CORPUS,
  DB22_SANSKRITDOCUMENTS_CORPUS,
} from '../../src/data/generated/tier5SanskritDatabases';
import { DB20_LEXICON_ENRICHMENT_CORPUS } from '../../src/data/generated/tier5SanskritDb20LexiconEnrichment';
import { iastToSiddham } from '../../src/core/sanskrit/transliterator';
import { iastToSiddhamUnicode } from '../../src/core/transliterator';
import { isProvenancePlaceholderMeaning } from '../../src/core/sanskrit/sanskritLexicon';
import { hasEntryCompleteOriginalSanskrit } from '../../src/core/provenance/fieldProvenance';

const HARD_LIMIT_BYTES = 18 * 1024 * 1024;
const SOFT_LIMIT_BYTES = 15 * 1024 * 1024;

const LONE_SURROGATE_RE =
  /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;
const PUA_RE = /[\uE000-\uF8FF]|[\u{F0000}-\u{10FFFF}]/u;
const BMP_COMPAT_RE = /[\uF900-\uFAFF]/;
const UNRESOLVED_GAIJI_RE =
  /#(?:CB|SD|RJ)-?[0-9A-Za-z]+|\[(?:CB|SD|RJ)[0-9A-Za-z-]+\]/;
const COMMENTARY_LEAK_RE =
  /[（(][^）)]*(?:切|反|去声|上声|平声|入声|去聲|上聲|平聲|入聲)[）)]/;
const TIBETAN_EWTS_LEAK_RE = /\bye\s+ṅharmā\b|\bsarba|\bbidyā|\bbadzra|\boM\b|hU~M/;
const YAHKSA_ARTIFACT_RE = /yaḥkṣa/i;
const FORBIDDEN_SRC_MARKER_RE = /\b(?:TODO|FIXME)\s*:|\blorem ipsum\b/i;

const VALID_IAST_VERSE_RE =
  /^[-a-zA-ZāīūṛṝḷḹēōṃḥṅñṭḍṇśṣĀĪŪṚṜḶḸĒŌṂḤṄÑṬḌṆŚṢ'\u0310\s|—–.,:;!?()]+$/;
const NOTO_SANS_SIDDHAM_VALID_RE = /^[\u{11580}-\u{115B5}\u{115B8}-\u{115DD} ]+$/u;
const UNICODE_ENGLISH_LEAK_RE =
  /(?<![a-zA-ZāīūṛṝḷḹēōṃṁḥṅñṭḍṇśṣĀĪŪṚṜḶḸĒŌṂḤṄÑṬḌṆŚṢ])(?:the|and|with|from|this|that|section|chapter|folio|edition|page|translated|sanskrit|tibetan|manuscript|homage|protect|grant|pacify|illness|untimely|death|defeating|buddhas|sentient|beings|accomplish|blessed|awakened|please|remember|rigveda|similar|rhetorical|structure|dieser|zitiert)(?![a-zA-ZāīūṛṝḷḹēōṃṁḥṅñṭḍṇśṣĀĪŪṚṜḶḸĒŌṂḤṄÑṬḌṆŚṢ])/i;
const ENCODING_OR_SIGLUM_LEAK_RE =
  /(?:(?<=\s|^)\.[tdnrsmlh]|~n|\^n|"s|`s|-i\b|\+[a-z]|(?<![a-zA-Z])[A-Z]{2,}(?![a-z])|r-i)/;
const BOILERPLATE_RE =
  /\b(?:Based on|Input by|COPYRIGHT|Creative Commons|Final Rubric|Subject\(s\):|miniature|This text has been|All rights reserved|Permanent link)\b|https?:\/\/|\bfunction\s*\(|\$\(\s*["']/i;
const GENERIC_FALLBACK_RE =
  /sarva-tathāgata-hṛdaya-dhāraṇī svāhā|munimuni mahāmuni śākyamuni|oṃ namo bhagavate svāhā/i;

const EXPECTED_DB_IDS = [
  'db17_sadhanamala',
  'db18_ngmcp',
  'db19_titus_cetom',
  'db20_sanskrit_lexicons',
  'db21_gandhari',
  'db22_sanskritdocuments',
] as const;

const JSON_TS_PAIRS: Array<[string, unknown]> = [
  ['public/data/tier5/db17_sadhanamala.json', DB17_SADHANAMALA_CORPUS],
  ['public/data/tier5/db18_ngmcp.json', DB18_NGMCP_CORPUS],
  ['public/data/tier5/db18_ngmcp_solr.json', DB18_NGMCP_SOLR_CORPUS],
  ['public/data/tier5/db19_titus_cetom.json', DB19_TITUS_CETOM_CORPUS],
  ['public/data/tier5/db20_sanskrit_lexicons.json', DB20_SANSKRIT_LEXICONS_CORPUS],
  ['public/data/tier5/db20_lexicon_enrichment.json', DB20_LEXICON_ENRICHMENT_CORPUS],
  ['public/data/tier5/db21_gandhari.json', DB21_GANDHARI_CORPUS],
  ['public/data/tier5/db22_sanskritdocuments.json', DB22_SANSKRITDOCUMENTS_CORPUS],
];

function idOf(x: unknown): string | undefined {
  if (!x || typeof x !== 'object') return undefined;
  const o = x as Record<string, unknown>;
  for (const k of ['id', 'utId', 'recordId', 'fileName', 'filename', 'gretilFile', 'shelfmark']) {
    if (typeof o[k] === 'string') return o[k] as string;
  }
  return undefined;
}

function collectTruncations(
  json: unknown,
  ts: unknown,
  contentKeys: Set<string>,
  p: string,
  out: string[]
): void {
  if (Array.isArray(json) && Array.isArray(ts)) {
    const key = p.split('.').pop()!.replace(/\[.*$/, '');
    if (contentKeys.has(key) && ts.length !== json.length) {
      out.push(`${p}: ts(${ts.length}) !== json(${json.length})`);
    }
    const byId = new Map(json.map((j) => [idOf(j), j]));
    ts.forEach((t, i) => {
      const id = idOf(t);
      const j = id !== undefined && byId.has(id) ? byId.get(id) : json[i];
      collectTruncations(j, t, contentKeys, `${p}[${id ?? i}]`, out);
    });
    return;
  }
  if (json && ts && typeof json === 'object' && typeof ts === 'object') {
    for (const k of Object.keys(ts as object)) {
      collectTruncations(
        (json as Record<string, unknown>)[k],
        (ts as Record<string, unknown>)[k],
        contentKeys,
        `${p}.${k}`,
        out
      );
    }
  }
}

describe('Milestone M1 — Tier 5 Category I Sanskrit Databases (DB17–DB22)', () => {
  it('1. Exports all 6 Database Summaries (DB17–DB22), Dynamic 100% Proxy Host Coverage & Transparent sourceCoverageManifests', () => {
    expect(TIER5_SANSKRIT_DATABASE_SUMMARIES).toHaveLength(6);
    expect(TIER5_SANSKRIT_DATABASE_SUMMARIES.map((s) => s.id)).toEqual([...EXPECTED_DB_IDS]);
    expect(TIER5_SANSKRIT_DATABASE_SUMMARIES.map((s) => s.numericId)).toEqual([17, 18, 19, 20, 21, 22]);

    for (const summary of TIER5_SANSKRIT_DATABASE_SUMMARIES) {
      expect(summary.priorityTier).toBe(5);
      expect(summary.totalRecordsCount).toBeGreaterThan(0);
      expect(summary.sourceFiles.length).toBeGreaterThan(0);
      expect(summary.sourceCoverageManifest.length).toBeGreaterThan(0);
      for (const item of summary.sourceCoverageManifest) {
        expect(item.subSource.length).toBeGreaterThan(3);
        expect(item.endpoint).toMatch(/^https?:\/\//);
        expect(item.probeDateUtc).toMatch(/^\d{4}-\d{2}-\d{2}T/);
        expect(item.notes.length).toBeGreaterThan(10);
      }
    }

    // Verify transparent gap & deduplication disclosures in sourceCoverageManifest
    const db19ManifestText = JSON.stringify(
      TIER5_SANSKRIT_DATABASE_SUMMARIES.find((s) => s.id === 'db19_titus_cetom')?.sourceCoverageManifest
    );
    expect(db19ManifestText).toMatch(/401/);
    expect(db19ManifestText).toMatch(/CEToM/i);

    const db20ManifestText = JSON.stringify(
      TIER5_SANSKRIT_DATABASE_SUMMARIES.find((s) => s.id === 'db20_sanskrit_lexicons')?.sourceCoverageManifest
    );
    expect(db20ManifestText).toMatch(/Ch\.1–18\/27|Ch\. 1–18/);
    expect(db20ManifestText).toMatch(/Ch\.1–2\/10|Ch\. 1–2/);

    const db21ManifestText = JSON.stringify(
      TIER5_SANSKRIT_DATABASE_SUMMARIES.find((s) => s.id === 'db21_gandhari')?.sourceCoverageManifest
    );
    expect(db21ManifestText).toMatch(/CKM 268/);
    expect(db21ManifestText).toMatch(/Diśāsauvastikagāthās/);

    const db22ManifestText = JSON.stringify(
      TIER5_SANSKRIT_DATABASE_SUMMARIES.find((s) => s.id === 'db22_sanskritdocuments')?.sourceCoverageManifest
    );
    expect(db22ManifestText).toMatch(/110/);
    expect(db22ManifestText).toMatch(/DSBC/);
    expect(db22ManifestText).toMatch(/adhyardhashataka\.itx/i);
    expect(db22ManifestText).toMatch(/GRETIL|DB3/i);

    // Dynamic 100% proxy-host coverage across ALL adapted entry provenance URLs & database summaries!
    const proxyHostSet = new Set(TIER5_SANSKRIT_PROXY_HOSTS.map((h) => h.toLowerCase()));
    for (const requiredHost of [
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
      'www.sanskrit-linguistics.org',
      'gandhari.org',
      'sanskritdocuments.org',
    ]) {
      expect(proxyHostSet.has(requiredHost), `missing required proxy host ${requiredHost}`).toBe(true);
    }

    const emittedHosts = new Set<string>();
    for (const entry of TIER5_SANSKRIT_ADAPTED_DHARANIS) {
      for (const u of [entry.provenance.gretilRawUrl, entry.provenance.cbetaOnlineUrl]) {
        if (u && /^https?:\/\//.test(u)) {
          emittedHosts.add(new URL(u).hostname.toLowerCase());
        }
      }
    }
    for (const summary of TIER5_SANSKRIT_DATABASE_SUMMARIES) {
      if (summary.websiteUrl) emittedHosts.add(new URL(summary.websiteUrl).hostname.toLowerCase());
      for (const item of summary.sourceCoverageManifest) {
        if (item.endpoint && /^https?:\/\//.test(item.endpoint)) {
          emittedHosts.add(new URL(item.endpoint).hostname.toLowerCase());
        }
      }
    }
    for (const host of emittedHosts) {
      expect(
        proxyHostSet.has(host),
        `Live emitted hostname "${host}" is missing from TIER5_SANSKRIT_PROXY_HOSTS!`
      ).toBe(true);
    }
  });

  it('2. Every emitted JSON & multi-line generated TS file exists, is STRICTLY < 18 MiB, and has zero forbidden markers or Unicode defects', () => {
    const jsonFiles = [
      'public/data/tier5/db17_sadhanamala.json',
      'public/data/tier5/db18_ngmcp.json',
      'public/data/tier5/db18_ngmcp_solr.json',
      'public/data/tier5/db19_titus_cetom.json',
      'public/data/tier5/db20_sanskrit_lexicons.json',
      'public/data/tier5/db20_lexicon_enrichment.json',
      'public/data/tier5/db21_gandhari.json',
      'public/data/tier5/db22_sanskritdocuments.json',
    ];
    for (const rel of jsonFiles) {
      expect(fs.existsSync(rel), `missing ${rel}`).toBe(true);
      const stat = fs.statSync(rel);
      expect(stat.size, `${rel} exceeds 18 MiB`).toBeLessThan(HARD_LIMIT_BYTES);
      expect(stat.size, `${rel} is empty`).toBeGreaterThan(200);
      const raw = fs.readFileSync(rel, 'utf8');
      expect(PUA_RE.test(raw), `PUA found in ${rel}`).toBe(false);
      expect(LONE_SURROGATE_RE.test(raw), `Lone surrogate found in ${rel}`).toBe(false);
      expect(BMP_COMPAT_RE.test(raw), `BMP compat found in ${rel}`).toBe(false);
      expect(UNRESOLVED_GAIJI_RE.test(raw), `Unresolved gaiji found in ${rel}`).toBe(false);
    }

    const tsFiles = fs
      .readdirSync('src/data/generated')
      .filter((f) => f.startsWith('tier5Sanskrit') && f.endsWith('.ts'))
      .map((f) => path.join('src/data/generated', f));
    expect(tsFiles.length).toBeGreaterThanOrEqual(8);

    for (const rel of tsFiles) {
      const stat = fs.statSync(rel);
      expect(stat.size, `${rel} exceeds 18 MiB`).toBeLessThan(HARD_LIMIT_BYTES);
      const raw = fs.readFileSync(rel, 'utf8');
      expect(FORBIDDEN_SRC_MARKER_RE.test(raw), `TODO/FIXME/lorem ipsum in ${rel}`).toBe(false);
      expect(PUA_RE.test(raw), `PUA in ${rel}`).toBe(false);
      expect(LONE_SURROGATE_RE.test(raw), `Lone surrogate in ${rel}`).toBe(false);
      expect(BMP_COMPAT_RE.test(raw), `BMP compat in ${rel}`).toBe(false);
      // Verify multi-line TS chunk emission (no single multi-MB line that stalls Vite SSR sourcemaps!)
      const maxLineLen = raw.split('\n').reduce((mx, l) => Math.max(mx, l.length), 0);
      expect(maxLineLen, `single-line bloat in ${rel} (maxLineLen=${maxLineLen})`).toBeLessThan(12000);
    }
  });

  it('3. Maintains 100% byte-for-byte 1:1 LOSSLESS JSON <-> TS parity across ALL 7 entries in TIER5_SANSKRIT_JSON_MANIFEST', () => {
    expect(TIER5_SANSKRIT_JSON_MANIFEST).toHaveLength(JSON_TS_PAIRS.length);
    for (const [jsonPath, tsVal] of JSON_TS_PAIRS) {
      const manifestItem = TIER5_SANSKRIT_JSON_MANIFEST.find((m) => m.jsonPath === jsonPath);
      expect(manifestItem, `missing manifest entry for ${jsonPath}`).toBeDefined();
      const jsonVal = JSON.parse(fs.readFileSync(jsonPath, 'utf8'));
      const diffs: string[] = [];
      collectTruncations(jsonVal, tsVal, new Set(manifestItem!.contentKeys), jsonPath, diffs);
      expect(diffs.slice(0, 10), `truncations in ${jsonPath}`).toEqual([]);
      expect(tsVal, `deep equality mismatch in ${jsonPath}`).toEqual(jsonVal);
      expect(JSON.stringify(tsVal), `byte-for-byte JSON<->TS mismatch in ${jsonPath}`).toBe(
        JSON.stringify(jsonVal)
      );
    }
  });

  it('4. Enforces strict IAST, NotoSansSiddham 92-codepoint purity, zero leaks, zero placeholders & honest provenance on EVERY entry and verse', () => {
    expect(TIER5_SANSKRIT_ADAPTED_DHARANIS.length).toBeGreaterThan(1500);

    const seenEntryIds = new Set<string>();
    const validDbSet = new Set<string>(EXPECTED_DB_IDS);
    let totalVersesChecked = 0;

    for (const entry of TIER5_SANSKRIT_ADAPTED_DHARANIS) {
      expect(entry.id, `invalid entry.id ${entry.id}`).toMatch(/^db(?:17|18|19|20|21|22)-/);
      expect(seenEntryIds.has(entry.id), `duplicate entry.id ${entry.id}`).toBe(false);
      seenEntryIds.add(entry.id);

      expect(validDbSet.has(entry.provenance.databaseId || ''), `invalid databaseId on ${entry.id}`).toBe(true);
      expect(entry.titleZh.length).toBeGreaterThan(0);
      expect(entry.titleEnglish.length).toBeGreaterThan(0);

      // Check core string fields for PUA / lone surrogates / BMP compat / unresolved gaiji / Greek ῑ
      for (const fieldVal of [
        entry.titleZh,
        entry.titleSanskritIast,
        entry.titleEnglish,
        entry.meritsAndSummaryZh,
        entry.recitationTipsZh,
        entry.provenance.editionCitation,
        entry.provenance.manuscriptNotesZh,
        entry.provenance.rawSnippet || '',
      ]) {
        expect(PUA_RE.test(fieldVal), `PUA in ${entry.id}`).toBe(false);
        expect(LONE_SURROGATE_RE.test(fieldVal), `lone surrogate in ${entry.id}`).toBe(false);
        expect(BMP_COMPAT_RE.test(fieldVal), `BMP compat in ${entry.id}`).toBe(false);
        expect(UNRESOLVED_GAIJI_RE.test(fieldVal), `gaiji in ${entry.id}`).toBe(false);
        expect(fieldVal, `Greek ῑ (U+1FD1) leaked in ${entry.id}`).not.toMatch(/[\u1FD1\u1FD9]/);
      }

      if (entry.verses.length > 0) {
        expect(hasEntryCompleteOriginalSanskrit(entry), `expected authentic Sanskrit provenance on ${entry.id}`).toBe(
          true
        );

        for (const v of entry.verses) {
          totalVersesChecked++;
          expect(v.id, `verse.id prefix violation on ${entry.id}`).toMatch(/^db(?:17|18|19|20|21|22)-/);
          expect(v.iast.trim().length, `empty verse.iast forbidden on ${v.id}`).toBeGreaterThan(0);
          expect(VALID_IAST_VERSE_RE.test(v.iast), `non-IAST char in ${v.id}: "${v.iast}"`).toBe(true);
          expect(v.iast, `forbidden raw artifacts in ${v.id}`).not.toMatch(/[&\[\]\u02B0\u1FD1\u1FD9\u0325\u055A]/);
          expect(UNICODE_ENGLISH_LEAK_RE.test(v.iast), `English/German leak in ${v.id}: "${v.iast}"`).toBe(false);
          expect(ENCODING_OR_SIGLUM_LEAK_RE.test(v.iast), `Encoding/siglum leak in ${v.id}: "${v.iast}"`).toBe(false);
          expect(BOILERPLATE_RE.test(v.iast), `Boilerplate leak in ${v.id}: "${v.iast}"`).toBe(false);
          expect(GENERIC_FALLBACK_RE.test(v.iast), `Generic fallback in ${v.id}: "${v.iast}"`).toBe(false);
          expect(TIBETAN_EWTS_LEAK_RE.test(v.iast), `EWTS leak in ${v.id}: "${v.iast}"`).toBe(false);
          expect(YAHKSA_ARTIFACT_RE.test(v.iast), `yaḥkṣa artifact in ${v.id}: "${v.iast}"`).toBe(false);
          expect(COMMENTARY_LEAK_RE.test(v.classicalTranslitZh), `fanqie leak in ${v.id}`).toBe(false);

          // BOTH Siddhaṃ converters must emit pure 92-codepoint NotoSansSiddham
          const sid1 = iastToSiddham(v.iast);
          const sid2 = iastToSiddhamUnicode(v.iast);
          expect(NOTO_SANS_SIDDHAM_VALID_RE.test(sid1), `iastToSiddham invalid on ${v.id}: "${v.iast}" -> "${sid1}"`).toBe(
            true
          );
          expect(
            NOTO_SANS_SIDDHAM_VALID_RE.test(sid2),
            `iastToSiddhamUnicode invalid on ${v.id}: "${v.iast}" -> "${sid2}"`
          ).toBe(true);

          // Zero placeholder meanings & word glosses
          expect(isProvenancePlaceholderMeaning(v.meaningZh), `placeholder meaningZh on ${v.id}`).toBe(false);
          expect(isProvenancePlaceholderMeaning(v.meaningEn), `placeholder meaningEn on ${v.id}`).toBe(false);
          expect(v.meaningZh).not.toContain('契入本尊三昧总持');
          expect(v.words.length, `empty words[] on ${v.id}`).toBeGreaterThan(0);
          for (const w of v.words) {
            expect(w.meaningZh.length).toBeGreaterThan(0);
            expect(w.meaningZh).not.toContain('契入本尊三昧总持');
            expect(w.meaningZh).not.toBe('梵音詞節');
          }
        }
      } else {
        expect(hasEntryCompleteOriginalSanskrit(entry), `verses:[] must not claim original Sanskrit on ${entry.id}`).toBe(
          false
        );
      }
    }

    expect(totalVersesChecked).toBeGreaterThan(1500);
  });

  it('5. DB17 Sādhanamālā matches EXACT canonical 312 (170 Vol.I + 142 Vol.II), clean deityIast & bijas, zero ritual-prose leaks', () => {
    const db17 = TIER5_SANSKRIT_ADAPTED_DHARANIS.filter((e) => e.provenance.databaseId === 'db17_sadhanamala');
    expect(DB17_SADHANAMALA_CORPUS.stats.vol1Sadhanas).toBe(170);
    expect(DB17_SADHANAMALA_CORPUS.stats.vol2Sadhanas).toBe(142);
    expect(DB17_SADHANAMALA_CORPUS.stats.totalSadhanas).toBe(312);
    expect(DB17_SADHANAMALA_CORPUS.records).toHaveLength(312);
    expect(db17).toHaveLength(312);
    expect(DB17_SADHANAMALA_CORPUS.stats.totalPagesFetched).toBe(116);

    // Canonical GOS landmark alignment (#1 Trisamayarāja, #170 Bhṛkuṭī, #171 Kurukullā, #312 Mahākāla)
    expect(DB17_SADHANAMALA_CORPUS.records[0].startPage).toBe(1);
    expect(DB17_SADHANAMALA_CORPUS.records[0].colophonIast.toLowerCase()).toContain('trisamayarāja');
    expect(DB17_SADHANAMALA_CORPUS.records[0].allNibsRef).toContain('SA00028.001');
    expect(DB17_SADHANAMALA_CORPUS.records[169].volume).toBe(1);
    expect(DB17_SADHANAMALA_CORPUS.records[169].endPage).toBe(342);
    expect(DB17_SADHANAMALA_CORPUS.records[169].colophonIast.toLowerCase()).toContain('bhṛkuṭī');
    expect(DB17_SADHANAMALA_CORPUS.records[170].volume).toBe(2);
    expect(DB17_SADHANAMALA_CORPUS.records[170].startPage).toBe(343);
    expect(DB17_SADHANAMALA_CORPUS.records[170].colophonIast.toLowerCase()).toContain('kurukullā');
    const last = DB17_SADHANAMALA_CORPUS.records[311];
    expect(last.sadhanaNumber).toBe(312);
    expect(last.endPage).toBe(599);
    expect(last.colophonIast.toLowerCase()).toContain('mahākāla');

    const ritualProseLeakRe =
      /(?:ityanena|mantreṇa|svāheti|phaḍiti|[()])|(?<![a-zāīūṛṝḷḹēōṃḥṅñṭḍṇśṣ])(?:tadanu|tadanantaraṃ|pūrvavat|vibhāvya|vibhāvayet|dhyātvā|dadyāt|mudrayet|visarjj?ayet|visarjayed|praveśayet|prapūjayet|bhāvayet|dhyāyet|paṭhan|paṭhitvā|samālikhya|dṛḍhīkuryāt|jāpamantraḥ?)(?![a-zāīūṛṝḷḹēōṃḥṅñṭḍṇśṣ])/i;

    for (const rec of DB17_SADHANAMALA_CORPUS.records) {
      // Zero opening-śloka splits, zero bare samāptā/samāpatam, zero bhagavatyā mālāmantraḥ split
      expect(rec.colophonIast, `false split colophon on #${rec.sadhanaNumber}`).not.toMatch(
        /vakṣye|pravakṣyāmi|likhyate|saṃlikhyate|likhāmi|^samāpt|^samāpat|bhagavatyā\s+mālāmantraḥ/i
      );
      // Zero mangled deityIast titles (`ṃ`, `||`, `kṛtiriyaṃ`)
      expect(rec.deityIast, `mangled deityIast on #${rec.sadhanaNumber}: "${rec.deityIast}"`).not.toMatch(
        /(?:\s[ṃḥ]$|(?:ā|ī|ū|ṭ)ṃ$|\|\||kṛti)/i
      );
      // Zero corrupted bijas (zero bare ṃ/ḥ, zero -ākāra stems, zero mid-word truncations)
      for (const b of rec.bijas) {
        expect(b.length, `bare diacritic bija "${b}" on #${rec.sadhanaNumber}`).toBeGreaterThanOrEqual(2);
        expect(b, `corrupted bija "${b}" on #${rec.sadhanaNumber}`).not.toMatch(
          /^(?:ṃ|ḥ|vajraprā|māyopamā|dhanvā|uklahrīḥ|īlajaṃ|ītakhaṃ|yāmaskaṃ)$/i
        );
      }
      // Every emitted mantra is strictly short (<= 320 chars), zero &/[...], zero ritual prose, zero unbalanced parens
      for (const m of rec.mantras) {
        expect(m.length).toBeLessThanOrEqual(320);
        expect(m).not.toMatch(/[&\[\]]/);
        expect(ritualProseLeakRe.test(m), `ritual prose/paren leak on #${rec.sadhanaNumber}: "${m}"`).toBe(false);
      }
    }

    // Both mantra-bearing sādhanas AND pure-visualization (verses: []) sādhanas represented honestly
    const withVerses = db17.filter((e) => e.verses.length > 0);
    const pureViz = db17.filter((e) => e.verses.length === 0);
    expect(withVerses.length).toBeGreaterThanOrEqual(250);
    expect(pureViz.length).toBeGreaterThan(0);
  });

  it('6. DB18 NGMCP has >= 1,000 Buddhist CC0 MSS, buddhistFlagCount===9505, zero <ref>/editorial/Newari/Hindu/Greek-ῑ/lacuna leaks', () => {
    expect(DB18_NGMCP_CORPUS.records.length).toBeGreaterThanOrEqual(1000);
    expect(DB18_NGMCP_SOLR_CORPUS.solrRecords.length).toBeGreaterThanOrEqual(10900);
    expect(DB18_NGMCP_SOLR_CORPUS.globalStats.totalCatalogDocs).toBeGreaterThan(150000);
    expect(DB18_NGMCP_SOLR_CORPUS.globalStats.dharaniSubjectCount).toBeGreaterThan(1400);
    expect(DB18_NGMCP_CORPUS.summary.buddhistFlagCount).toBe(9505);
    expect(DB18_NGMCP_SOLR_CORPUS.globalStats.buddhistFlagCount).toBe(9505);

    const db18Ids = new Set(DB18_NGMCP_CORPUS.records.map((r) => r.id));
    // Verify Hindu non-Buddhist false positives are excluded
    for (const excludedHinduId of [
      'db18-ms-A_134-8_tmabodha',
      'db18-ms-A_113-3_Yog_r_ava',
      'db18-ms-A_177-11_Mah_k_latantra',
      'db18-ms-A_133-2_Kulasarvasvan_mastotra',
      'db18-ms-A_144-2_A_k_ar_vidhi',
      'db18-ms-A_131-7_Dh_ra_sarasvat_mantra',
      'db18-ms-A_220-7_La_k_vat_ra',
      'db18-ms-B_30-6_La_k_vat_ra',
      'db18-ms-A_437-10_hit_gnimara_avidh_na',
      'db18-ms-A_114-2_Ratnakara_aka',
      'db18-ms-A_114-8_J_nam_l',
      'db18-ms-B_111-9_Nirvikalpakatvav_da',
      'db18-ms-B_195-17_M_t_k_ga_e_ap_j_vidhi',
    ]) {
      expect(db18Ids.has(excludedHinduId), `Hindu non-Buddhist MS leaked: ${excludedHinduId}`).toBe(false);
    }
    // Verify genuine Nepalese Buddhist exceptions remain preserved
    for (const keptBuddhistId of [
      'db18-ms-A_116_2',
      'db18-ms-B_112-4_Catu_p_hatantra',
      'db18-ms-A_139-3_k_r_avatantra',
      'db18-ms-C_15-2_Svayambh_pur_a',
    ]) {
      expect(db18Ids.has(keptBuddhistId), `Genuine Buddhist MS dropped: ${keptBuddhistId}`).toBe(true);
    }

    const db18 = TIER5_SANSKRIT_ADAPTED_DHARANIS.filter((e) => e.provenance.databaseId === 'db18_ngmcp');
    expect(db18.length).toBeGreaterThan(1000);

    const newariLeakRe =
      /(?<![a-zāīūṛṝḷḹēōṃḥṅñṭḍṇśṣ])(?:thva\s+ku(?:hn|nh)u|kuhnu|kunhu|juro|julo|julaṃ|dhālasā|siddhayakā|sidhayakā|siddhayāṅā|yāṅā|yāña|yānāo|coyā|coseṃ|cosyaṃ|dvayakā|thutiyā|nimittina|dhuṃkā|dhūna|vijyāka|gathiṃhmā|bāhālayā|mahāvihārayā|viyājuhā)(?![a-zāīūṛṝḷḹēōṃḥṅñṭḍṇśṣ])/i;
    const editorialLeakRe =
      /(?<![a-zāīūṛṝḷḹēōṃḥṅñṭḍṇśṣ])(?:ref\s+name|ref\s+read|ref\s+for|ftn|illegible|unmetrical|unmetric|hypometrical|stanza|metre|meter|pāda\s+[a-d]|case-ending|missing)(?![a-zāīūṛṝḷḹēōṃḥṅñṭḍṇśṣ])|\b(?:Beginning|End|Colophon|Line)\s*:|\.{2,}|,,|[()]/i;

    for (const r of DB18_NGMCP_CORPUS.records) {
      for (const txt of [
        r.title,
        r.featuresNote || '',
        r.beginningExcerpt || '',
        r.endExcerpt || '',
        r.colophonExcerpt || '',
        r.completeTranscript || '',
      ]) {
        expect(txt, `Greek ῑ in DB18 record ${r.id}`).not.toMatch(/[\u1FD1\u1FD9]/);
      }
    }

    for (const e of db18) {
      for (const v of e.verses) {
        expect(v.iast).not.toMatch(/[\u1FD1\u1FD9]/);
        expect(newariLeakRe.test(v.iast), `Newari colophon leaked in ${v.id}: "${v.iast}"`).toBe(false);
        expect(editorialLeakRe.test(v.iast), `Editorial/<ref>/lacuna/paren leaked in ${v.id}: "${v.iast}"`).toBe(false);
      }
    }

    // Pure Newari/vernacular MSS & Solr group entries strictly emit verses: []
    const solrGroups = db18.filter((e) => e.id.startsWith('db18-solr-group-'));
    expect(solrGroups.length).toBeGreaterThanOrEqual(5);
    for (const sg of solrGroups) {
      expect(sg.verses).toHaveLength(0);
    }
    const pureNonSktIds = new Set(
      DB18_NGMCP_CORPUS.records.filter((r) => r.isPureNonSanskrit).map((r) => r.id)
    );
    expect(pureNonSktIds.size).toBeGreaterThan(15);
    for (const e of db18) {
      if (pureNonSktIds.has(e.id)) {
        expect(e.verses, `Newari/non-Skt MS ${e.id} must have verses: []`).toHaveLength(0);
      }
    }
  });

  it('7. DB19 TITUS + CEToM covers all 13 Buddhist Skt works (zero broken cps parens) + Khotanese/Sogdian/TA/CEToM TB (all non-Skt strictly verses: [])', () => {
    expect(DB19_TITUS_CETOM_CORPUS.titusSanskritRecords).toHaveLength(13);
    expect(DB19_TITUS_CETOM_CORPUS.stats.titusSanskritPagesFetched).toBe(378);
    expect(DB19_TITUS_CETOM_CORPUS.cetomCatalogSummary.tbCount).toBeGreaterThan(8000);
    expect(DB19_TITUS_CETOM_CORPUS.cetomRecords.length).toBeGreaterThanOrEqual(10);

    const db19 = TIER5_SANSKRIT_ADAPTED_DHARANIS.filter((e) => e.provenance.databaseId === 'db19_titus_cetom');
    const sktEntries = db19.filter((e) => e.id.startsWith('db19-titus-skt-'));
    const nonSktEntries = db19.filter((e) => !e.id.startsWith('db19-titus-skt-'));

    expect(sktEntries).toHaveLength(13);
    for (const s of sktEntries) {
      expect(s.verses.length, `${s.id} must have verified Sanskrit verses`).toBeGreaterThan(0);
      for (const v of s.verses) {
        expect(v.iast, `broken Waldschmidt parens or lacuna dot in ${v.id}: "${v.iast}"`).not.toMatch(
          /[()]|\s\.\s/
        );
      }
    }

    // Iconic Sogdian dhāraṇī witnesses & CEToM fragments must exist and strictly have verses: []
    expect(nonSktEntries.some((e) => e.id === 'db19-titus-sogd-sogdn217')).toBe(true);
    expect(nonSktEntries.some((e) => e.id === 'db19-titus-sogd-sogdn221')).toBe(true);
    expect(nonSktEntries.some((e) => e.id === 'db19-cetom-ioltoch624')).toBe(true);
    for (const ns of nonSktEntries) {
      expect(ns.verses, `Non-Sanskrit DB19 entry ${ns.id} must have verses: []`).toHaveLength(0);
      expect((ns.provenance.rawSnippet || '').length).toBeGreaterThan(10);
    }
  });

  it('8. DB20 Cologne BHS/MW + ITLR + DCS enrichment JSON (< 15 MiB) preserves MW Tantric senses & has zero @/leading-comma/\\n leaks', () => {
    const enrichPath = 'public/data/tier5/db20_lexicon_enrichment.json';
    const stat = fs.statSync(enrichPath);
    expect(stat.size).toBeLessThan(SOFT_LIMIT_BYTES);

    const enrich = JSON.parse(fs.readFileSync(enrichPath, 'utf8'));
    expect(enrich.schemaVersion).toBe('1.0.0');
    expect(enrich.counts.bhsRaw).toBe(17839);
    expect(enrich.counts.mwStems).toBeGreaterThan(5000);
    expect(enrich.counts.itlrRaw).toBe(3688);
    expect(enrich.counts.dcsFiles).toBe(151);
    expect(enrich.counts.dcsLemmas).toBeGreaterThan(5000);
    expect(enrich.counts.totalUniqueStems).toBeGreaterThan(20000);

    // Verify MW multi-<L> Tantric/Buddhist sense merging (NEVER first-<L>-wins!)
    expect(enrich.stems['dhāraṇī']?.srcs).toContain('bhs');
    expect(enrich.stems['dhāraṇī']?.srcs).toContain('mw');
    expect(enrich.stems['dhāraṇī']?.en).toMatch(/mystical\s+verse|charm|magic\s+formula/i);
    expect(enrich.stems['bīja']?.en).toMatch(/mystical\s+letter|syllable|Mantra/i);
    expect(enrich.stems['mantra']?.en).toMatch(/mystical\s+verse|magical\s+formula|sacred\s+formula/i);
    expect(enrich.stems['sādhana']?.en).toMatch(/summoning|conjuring|charms/i);
    expect(enrich.stems['maṇḍala']?.en).toMatch(/circle|charmed/i);
    expect(enrich.stems['mudrā']?.en).toMatch(/intertwinings?\s+of\s+the\s+fingers|positions/i);
    expect(enrich.stems['tārā']?.en).toMatch(/Buddhistic?\s+goddess/i);

    // Verify ITLR hwid linkage & DCS U+FFB1->ḷ fix (`kḷp`)
    expect(enrich.stems['jñāna']?.itlrHwid).toBeDefined();
    expect(enrich.stems['kḷp']).toBeDefined();
    const rawEnrich = fs.readFileSync(enrichPath, 'utf8');
    expect(rawEnrich).not.toContain('\uFFB1');
    expect(rawEnrich).not.toContain('\uFFDE');

    // Every stem key must be pure lowercase IAST; zero `@`, leading `, `, `; ;`, `\n` in tib, or blank `zh: ""`
    const pureStemRe = /^[a-zāīūṛṝḷḹṅñṭḍṇśṣṃḥ-]+$/;
    for (const [k, v] of Object.entries(enrich.stems) as Array<[string, { en?: string; zh?: string; tib?: string[] }]>) {
      expect(pureStemRe.test(k), `dirty stem key "${k}"`).toBe(true);
      if (v.en) {
        expect(v.en, `unstripped @ marker on stem "${k}": "${v.en}"`).not.toContain('@');
        expect(v.en, `dangling leading punctuation on stem "${k}": "${v.en}"`).not.toMatch(/^[,;:\s]/);
        expect(v.en, `duplicate semicolon on stem "${k}": "${v.en}"`).not.toMatch(/;\s*;/);
      }
      if (v.tib) {
        for (const t of v.tib) {
          expect(t, `literal newline in tib on stem "${k}": "${t}"`).not.toMatch(/\\n|\n/);
        }
      }
      expect('zh' in v && v.zh === '', `blank zh property on stem "${k}"`).toBe(false);
    }

    // Verify DB20 adapted entries: DCS stanzas have verses[], BHS/MW/ITLR dossiers have verses: []
    const db20 = TIER5_SANSKRIT_ADAPTED_DHARANIS.filter((e) => e.provenance.databaseId === 'db20_sanskrit_lexicons');
    const dcsEntries = db20.filter((e) => e.id.startsWith('db20-dcs-'));
    const lexEntries = db20.filter((e) => !e.id.startsWith('db20-dcs-'));
    expect(dcsEntries).toHaveLength(13);
    for (const d of dcsEntries) expect(d.verses.length).toBeGreaterThan(0);
    expect(lexEntries.length).toBeGreaterThan(300);
    for (const l of lexEntries) expect(l.verses).toHaveLength(0);
    expect(lexEntries.some((l) => l.provenance.gretilRawUrl?.includes('itlr.net/hwid:'))).toBe(true);
  });

  it('9. DB21 Gandhari.org covers CKM 266/267/268(stub)/282, StoBm & CKI 48/176/257/328 with STRICT pgd isolation & ZERO HTML leaks', () => {
    expect(DB21_GANDHARI_CORPUS.stats.ckmCatalogRows).toBeGreaterThan(200);
    const db21 = TIER5_SANSKRIT_ADAPTED_DHARANIS.filter((e) => e.provenance.databaseId === 'db21_gandhari');
    expect(db21.length).toBeGreaterThanOrEqual(25);

    const rawHtmlLeakRe = /physicalLineWrapperDiv|">|<div|<span/i;
    for (const rec of DB21_GANDHARI_CORPUS.records) {
      expect(
        rawHtmlLeakRe.test(rec.diplomaticText),
        `raw HTML leak in DB21 ${rec.id}: "${rec.diplomaticText.slice(0, 120)}"`
      ).toBe(false);
    }

    for (const e of db21) {
      expect(e.verses, `DB21 Gāndhārī entry ${e.id} must strictly emit verses: []`).toHaveLength(0);
      expect(hasEntryCompleteOriginalSanskrit(e)).toBe(false);
      expect(
        rawHtmlLeakRe.test(e.provenance.rawSnippet || ''),
        `raw HTML leak in adapted DB21 ${e.id}`
      ).toBe(false);
    }

    const byCat = new Map(DB21_GANDHARI_CORPUS.records.map((r) => [r.catalogId, r]));
    expect(byCat.get('CKM 266')?.diplomaticText).toMatch(/bhayidave|yakṣaṇa|maṇuśaṇa/i);
    expect(byCat.get('CKM 267')?.diplomaticText.length).toBeGreaterThan(200);
    expect(byCat.get('CKM 268')?.isStub).toBe(true);
    expect(byCat.get('CKM 268')?.diplomaticText).not.toMatch(/a ra pa ca na la da/i); // Zero fabricated Arapacana!
    expect(byCat.get('CKM 282')?.translationEn).toMatch(/refuge|buddha|world/i);
    expect(byCat.get('Schøyen 8a+8b+9b+10b')?.ref).toBe('StoBm');
    expect(byCat.get('CKI 48')?.translationEn?.length).toBeGreaterThan(50);
    expect(byCat.get('CKI 176')?.diplomaticText.length).toBeGreaterThan(30);
    expect(byCat.get('CKI 257')?.diplomaticText.length).toBeGreaterThan(30);
    expect(byCat.get('CKI 328')?.diplomaticText.length).toBeGreaterThan(30);
  });

  it('10. DB22 SanskritDocuments deduplicates 110 DSBC mirrors, keeps 10 unique Buddhist texts, preserves saumya & has zero Hindi/footnote leaks', () => {
    expect(DB22_SANSKRITDOCUMENTS_CORPUS.stats.dsbcSkippedCount).toBe(110);
    expect(DB22_SANSKRITDOCUMENTS_CORPUS.records).toHaveLength(10);
    expect(DB22_SANSKRITDOCUMENTS_CORPUS.stats.saumyaPreservedCount).toBeGreaterThan(0);

    const db22 = TIER5_SANSKRIT_ADAPTED_DHARANIS.filter((e) => e.provenance.databaseId === 'db22_sanskritdocuments');
    expect(db22).toHaveLength(10);

    for (const rec of DB22_SANSKRITDOCUMENTS_CORPUS.records) {
      expect(rec.titleEn).not.toMatch(/bhagavAn\s+buddhadeva\s+kI\s+jaya\s+ho/i);
      expect(rec.titleIast.toLowerCase()).not.toMatch(/^(?:viniyogaḥ|ekākṣarī|oṃ\s+krakucchandāya\s+namaḥ)$/);
    }

    const bdv = DB22_SANSKRITDOCUMENTS_CORPUS.records.find((r) => r.id.includes('buddhadevovijayate'));
    expect(bdv).toBeDefined();
    expect(bdv!.versesIast.join(' ')).not.toMatch(/lubhāvanī|vāsanā|naī|javānī|samajhe|sāṃsārika/i);

    const bdk = DB22_SANSKRITDOCUMENTS_CORPUS.records.find((r) => r.id.includes('bhadrakalpa'));
    expect(bdk).toBeDefined();
    expect(bdk!.versesIast[bdk!.versesIast.length - 1].toLowerCase()).toContain('samāptā');
    expect(bdk!.versesIast.slice(-6).join(' ')).not.toMatch(/guṇārci/i);

    const pmk = DB22_SANSKRITDOCUMENTS_CORPUS.records.find((r) => r.id.includes('prajnaparamitamantrakramah'));
    expect(pmk).toBeDefined();
    expect(pmk!.versesIast[pmk!.versesIast.length - 1].toLowerCase()).not.toBe('mantraḥ');

    const allIast = db22.flatMap((e) => e.verses.map((v) => v.iast)).join(' ');
    expect(allIast).toContain('saumy');
    expect(allIast).not.toContain('soṃy');
    expect(allIast).toMatch(/krakucchandāya\s+namaḥ/i);
  });
});
