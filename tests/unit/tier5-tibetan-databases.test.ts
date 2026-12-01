import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import type { VerseTrackableField } from '../../src/types/kosaTypes';
import {
  DB27_OTDO_FULL_CATALOG_438,
  TIER5_TIBETAN_ADAPTED_DHARANIS,
  TIER5_TIBETAN_DATABASE_SUMMARIES,
  TIER5_TIBETAN_JSON_MANIFEST,
  TIER5_TIBETAN_LOSSLESS_PAIRS,
  TIER5_TIBETAN_PROXY_HOSTS,
} from '../../src/data/kosa-corpus/tier5-tibetan-adapter';
import {
  DB26_BDRC_OPENPECHA_CORPUS,
  DB27_OTDO_CORPUS,
  DB28_LOTSAWA_HOUSE_CORPUS,
} from '../../src/data/generated/tier5TibetanDatabases';
import {
  canChantDharaniEntry,
  hasEntryCompleteOriginalSanskrit,
  hasVerseCompleteOriginalSanskrit,
  isClassicalChineseOnlyEntry,
  resolveEffectiveVerseFields,
  resolveVerseFieldOrigin,
} from '../../src/core/provenance/fieldProvenance';
import { iastToSiddham } from '../../src/core/sanskrit/transliterator';
import { iastToSiddhamUnicode } from '../../src/core/transliterator';
import {
  isProvenancePlaceholderMeaning,
  resolveEffectiveVerseMeaning,
} from '../../src/core/sanskrit/sanskritLexicon';

const ROOT_DIR = process.cwd();
const HARD_SIZE_LIMIT_BYTES = 18 * 1024 * 1024;

const ALL_10_VERSE_FIELDS: readonly VerseTrackableField[] = [
  'iast',
  'siddham',
  'devanagari',
  'classicalTranslitZh',
  'modernPhoneticZh',
  'ipa',
  'prosody',
  'meaningZh',
  'meaningEn',
  'words',
];
const VALID_FIELD_ORIGINS = new Set(['db-original', 'derived-reference', 'mixed']);
const LAZY_VERSE_GETTER_KEYS = [
  'meaningZh',
  'meaningEn',
  'classicalTranslitZh',
  'modernPhoneticZh',
  'words',
] as const;

const IAST_LETTER_CLASS = 'a-zA-ZāīūṛṝḷḹēōṃṁḥṅñṭḍṇśṣĀĪŪṚṜḶḸĒŌṂṀḤṄÑṬḌṆŚṢ';

// Exact canonical repository hygiene regexes (expanded with Iteration 1 Auditor/Reviewer/Challenger guards)
const NOTO_SANS_SIDDHAM_VALID_RE = /^[\u{11580}-\u{115B5}\u{115B8}-\u{115DD} ]+$/u;
const VALID_IAST_VERSE_RE =
  /^[-a-zA-ZāīūṛṝḷḹēōṃḥṅñṭḍṇśṣĀĪŪṚṜḶḸĒŌṂḤṄÑṬḌṆŚṢ'\u0310\s|—–.,:;!?()]+$/;
const LONE_SURROGATE_RE =
  /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;
const PUA_RE = /[\uE000-\uF8FF]|[\u{F0000}-\u{10FFFF}]/u;
const BMP_COMPAT_RE = /[\uF900-\uFAFF]/;
const UNRESOLVED_GAIJI_RE = /#(?:CB|SD|RJ)-?[0-9A-Za-z]+|\[(?:CB|SD|RJ)[0-9A-Za-z-]+\]/;
const BANNED_FALLBACK_RE =
  /sarva-tathāgata-hṛdaya-dhāraṇī svāhā|munimuni mahāmuni śākyamuni|oṃ namo bhagavate svāhā/i;
const UNICODE_ENGLISH_LEAK_RE = new RegExp(
  `(?<![${IAST_LETTER_CLASS}])(?:the|and|with|from|this|that|they|them|their|merge|indivisibly|dissolve|dissolves|protector|protectors|chant|seal|union|seven|impairments|breakages|obstructing|elemental|section|chapter|folio|edition|page|translated|sanskrit|tibetan|manuscript|homage|protect|grant|pacify|illness|untimely|death|defeating|buddhas|sentient|beings|accomplish|blessed|awakened|please|remember|rigveda|similar|rhetorical|structure|dieser|zitiert)(?![${IAST_LETTER_CLASS}])`,
  'i'
);
const BOILERPLATE_RE =
  /\b(?:Based on|Input by|COPYRIGHT|Creative Commons|Final Rubric|Subject\(s\):|miniature|This text has been|All rights reserved|Permanent link)\b|https?:\/\/|\bfunction\s*\(|\$\(\s*["']/i;
const ENCODING_OR_SIGLUM_LEAK_RE =
  /(?:(?<=\s|^)\.[tdnrsmlh]|~n|\^n|"s|`s|-i\b|\+[a-z]|(?<![a-zA-Z])[A-Z]{2,}(?![a-z])|r-i)/;
const TIBETAN_EWTS_LEAK_RE = new RegExp(
  [
    `(?<![${IAST_LETTER_CLASS}])ye\\s+ṅharmā(?![${IAST_LETTER_CLASS}])`,
    `ṅh`,
    `(?<![${IAST_LETTER_CLASS}])(?:sarbb?|bidy|badzr|bajr)`,
    `(?<![${IAST_LETTER_CLASS}])oM(?![${IAST_LETTER_CLASS}])`,
    `hU~M|swA\\s*hA|phaT|rcagsaṅ|dgesloṅ|rdorje|bcom\\s*ldan|thams\\s*cad|byaṅ\\s*chub|gzuṅs|sṅags`,
  ].join('|'),
  'i'
);
const FANQIE_TONE_LEAK_RE = /[（(][^）)]*(?:切|反|去聲|去声|上聲|上声|平聲|平声|入聲|入声)[）)]/;

// DB26 Unicode-bounded orthography, join-rule, boundary & Tibetan-prose regression guards
const DB26_NGH_RE = /ṅh/i;
const DB26_BAJR_SARB_BIDY_RE = /(?:bajr|sarb|bidy)/i;
const DB26_SH_OR_NON_SKT_RE = /[fqwxz]|sh|ṣh|śh/i;
const DB26_UNJOINED_JOIN_RULES_RE = new RegExp(
  `(?<![${IAST_LETTER_CLASS}])(?:svā\\s+hā|ma\\s+hā|na\\s+maḥ|ta\\s+dya\\s+thā|tad\\s+ya\\s+thā|tadya\\s+thā|dhā\\s+ra\\s+ṇī)(?![${IAST_LETTER_CLASS}])`,
  'i'
);
const DB26_TIBETAN_PROSE_RE = new RegExp(
  [
    `(?<![${IAST_LETTER_CLASS}])(?:la\\s+sogs|thugs\\s+kar|spyi\\s+bor|magrin\\s+par|rcibs\\s+drug|che\\s+ge|yaṅ\\s+na|glaṅ\\s+chen|stag\\s+gi|thal\\s+bas|keṅ\\s+rus|ko\\s+lpags|barcon\\s+agrus|smras|gadoṅ|rluṅ|seṅ|sbyar)(?![${IAST_LETTER_CLASS}])`,
    `(?<![${IAST_LETTER_CLASS}])[${IAST_LETTER_CLASS}]+(?:gs|bs|ms|ṅs)(?![${IAST_LETTER_CLASS}])`,
  ].join('|'),
  'i'
);
const DB26_TIB_INTERLINEAR_RE = /[་༌]{3,}/;
const DB26_UNCLOSED_WORK_TAG_RE = /\{D\d+[a-z]?/;

// DB28 strict philological & zero-leak guards
const DB28_NON_SANSKRIT_LETTERS_RE = /[fqwxz]/i;
const DB28_NON_IAST_DIGRAPHS_RE = /(?:sh|ṣh|śh|chh|ng|dz|zh)/i;
const DB28_PUNCT_OR_PARENS_RE = /[().,:;!?—–]/;
const DB28_BROKEN_ENCODING_RE = /ṛi|yidyā/i;
const DB28_MISSING_VISARGA_RE = new RegExp(
  `(?<![${IAST_LETTER_CLASS}])(?:āh|hrīh)(?![${IAST_LETTER_CLASS}])`,
  'i'
);
const DB28_TIBETAN_PHONETIC_LEAK_RE = new RegExp(
  `(?<![${IAST_LETTER_CLASS}])(?:benza|pema|soha|hung|sarwa|tendrel|nye\\s+tsok|tamche|tötreng|totreng|dra\\s+gek|jung\\s+po|hring|hrīng|pheng|singdroma|balingta|lhen|lhan|racha|ratsa|bed|artsik|nirtsik|trom|khyirakhiṅ|trig\\s+nan|please\\s+protect|lady\\s+ablaze|abhishekat|protector|they\\s+merge|indivisibly|etc|vajrasattvaetc)(?![${IAST_LETTER_CLASS}])`,
  'i'
);

// DB27 & global HTML entity + raw HTML paragraph tag guards
const HTML_ENTITY_LEAK_RE = /&(?:#x[0-9a-fA-F]+|#[0-9]+|amp|lt|gt|quot|apos|nbsp|ndash|mdash);/;
const RAW_HTML_PARAGRAPH_TAG_RE = /<p\s+class=/i;

const BASE_CONTENT_KEYS = new Set([
  'records',
  'mantras',
  'extractedMantras',
  'extractedMantrasIast',
  'paragraphsIast',
  'verses',
  'clauses',
  'dharanis',
  'manuscripts',
  'witnesses',
  'segments',
]);

function idOf(x: unknown): string | undefined {
  if (!x || typeof x !== 'object') return undefined;
  const o = x as Record<string, unknown>;
  for (const k of ['id', 'utId', 'mwId', 'partId', 'recordId', 'shelfmark']) {
    if (typeof o[k] === 'string') return o[k] as string;
  }
  return undefined;
}

function collectTruncations(
  json: unknown,
  ts: unknown,
  curPath: string,
  contentKeys: Set<string>,
  out: string[]
): void {
  if (Array.isArray(json) && Array.isArray(ts)) {
    const key = curPath.split('.').pop()!.replace(/\[.*$/, '');
    if (contentKeys.has(key) && ts.length < json.length) {
      out.push(`${curPath}: ${ts.length} < ${json.length}`);
    }
    const byId = new Map(json.map((j) => [idOf(j), j]));
    ts.forEach((t, i) => {
      const id = idOf(t);
      const j = id !== undefined && byId.has(id) ? byId.get(id) : json[i];
      collectTruncations(j, t, `${curPath}[${id ?? i}]`, contentKeys, out);
    });
    return;
  }
  if (json && ts && typeof json === 'object' && typeof ts === 'object') {
    for (const k of Object.keys(json as object)) {
      collectTruncations(
        (json as Record<string, unknown>)[k],
        (ts as Record<string, unknown>)[k],
        `${curPath}.${k}`,
        contentKeys,
        out
      );
    }
  }
}

describe('Milestone M3 — Category III Tibetan Databases (DB26–DB28)', () => {
  describe('Suite 1 — Contract, Summary Completeness, sourceFiles Alignment & ID Uniqueness', () => {
    it('exports 3 Tier 5 Tibetan database summaries matching Tier5DatabaseSummaryContract with aligned sourceFiles', () => {
      expect(TIER5_TIBETAN_DATABASE_SUMMARIES).toHaveLength(3);
      expect(TIER5_TIBETAN_DATABASE_SUMMARIES.map((s) => s.id)).toEqual([
        'db26_bdrc_openpecha',
        'db27_otdo_dunhuang',
        'db28_lotsawa_house',
      ]);
      expect(TIER5_TIBETAN_DATABASE_SUMMARIES.map((s) => s.numericId)).toEqual([26, 27, 28]);

      const validStatuses = new Set([
        'ingested',
        'partial-license-link-only',
        'replaced-by-mirror',
        'offline-or-pending',
      ]);

      const summaryJsonPaths: string[] = [];
      for (const s of TIER5_TIBETAN_DATABASE_SUMMARIES) {
        expect(s.priorityTier).toBe(5);
        expect(s.sourceFiles.length).toBeGreaterThan(0);
        expect(s.sourceCoverageManifest.length).toBeGreaterThan(0);
        expect(s.totalRecordsCount).toBeGreaterThan(0);
        expect(s.mantraEntriesCount).toBeGreaterThan(0);

        for (const sf of s.sourceFiles) {
          expect(
            sf.startsWith('public/'),
            `sourceFile must be relative to public/data/tier5/: ${sf}`
          ).toBe(false);
          const relPath = `public/data/tier5/${sf}`;
          expect(fs.existsSync(path.join(ROOT_DIR, relPath)), `Missing sourceFile ${relPath}`).toBe(
            true
          );
          summaryJsonPaths.push(relPath);
        }

        for (const m of s.sourceCoverageManifest) {
          expect(validStatuses.has(m.status)).toBe(true);
          expect(m.probeDateUtc).toMatch(/^\d{4}-\d{2}-\d{2}$/);
          expect(m.endpoint).toMatch(/^https?:\/\//);
          expect(m.notes.trim().length).toBeGreaterThan(10);
          expect(
            RAW_HTML_PARAGRAPH_TAG_RE.test(m.notes),
            `raw HTML <p class= tag in manifest notes of ${s.id}`
          ).toBe(false);
        }
      }

      // Exact 1:1 alignment between summaries.sourceFiles and TIER5_TIBETAN_JSON_MANIFEST
      expect([...summaryJsonPaths].sort()).toEqual(
        TIER5_TIBETAN_JSON_MANIFEST.map((m) => m.jsonPath).sort()
      );

      // DB26 MUST transparently document OpenPecha P000800 exclusion & P000806 OCR-witness policy
      const db26Summary = TIER5_TIBETAN_DATABASE_SUMMARIES[0];
      const p800Item = db26Summary.sourceCoverageManifest.find((c) =>
        c.subSource.includes('P000800')
      );
      expect(p800Item).toBeDefined();
      expect(p800Item?.status).toBe('replaced-by-mirror');
      expect(p800Item?.recordCount).toBe(0);

      const p806Item = db26Summary.sourceCoverageManifest.find((c) =>
        c.subSource.includes('P000806')
      );
      expect(p806Item).toBeDefined();
      expect(p806Item?.notes.toLowerCase()).toContain('ocr');

      // DB28 summary MUST reflect live dynamic hub count (65), never stale '61'
      const db28Summary = TIER5_TIBETAN_DATABASE_SUMMARIES[2];
      expect(db28Summary.sourceCoverageManifest[0].subSource).toContain(
        String(DB28_LOTSAWA_HOUSE_CORPUS.topicHubsCrawled)
      );
      expect(db28Summary.sourceCoverageManifest[0].subSource).not.toContain('61');
    });

    it('exports all required proxy hosts for BDRC, OTDO, Gallica, BL IDP, Lotsawa House & GitHub raw', () => {
      const expectedHosts = [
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
      for (const h of expectedHosts) {
        expect(TIER5_TIBETAN_PROXY_HOSTS).toContain(h);
      }
    });

    it('enforces globally unique entry/verse IDs, matching databaseIds, and all 10 VerseTrackableField keys on 100% of verses', () => {
      expect(TIER5_TIBETAN_ADAPTED_DHARANIS.length).toBeGreaterThan(2800);
      const seenEntryIds = new Set<string>();
      const seenVerseIds = new Set<string>();

      for (const entry of TIER5_TIBETAN_ADAPTED_DHARANIS) {
        expect(seenEntryIds.has(entry.id), `duplicate entry ID ${entry.id}`).toBe(false);
        seenEntryIds.add(entry.id);
        expect(entry.provenance.sourceType).toBe('GLOBAL-12DB');

        if (entry.id.startsWith('db26-')) {
          expect(entry.provenance.databaseId).toBe('db26_bdrc_openpecha');
        } else if (entry.id.startsWith('db27-')) {
          expect(entry.provenance.databaseId).toBe('db27_otdo_dunhuang');
        } else if (entry.id.startsWith('db28-')) {
          expect(entry.provenance.databaseId).toBe('db28_lotsawa_house');
        } else {
          throw new Error(`Unexpected entry ID prefix: ${entry.id}`);
        }

        for (const v of entry.verses) {
          expect(v.id).toMatch(/^db(?:26|27|28)-/);
          expect(seenVerseIds.has(v.id), `duplicate verse ID ${v.id}`).toBe(false);
          seenVerseIds.add(v.id);
          expect(v.fieldSources, `missing fieldSources in ${v.id}`).toBeDefined();
          for (const field of ALL_10_VERSE_FIELDS) {
            const origin = v.fieldSources?.[field];
            expect(
              origin !== undefined && VALID_FIELD_ORIGINS.has(origin),
              `missing/invalid fieldSources.${field} in ${v.id}: ${String(origin)}`
            ).toBe(true);
          }
        }
      }
    });
  });

  describe('Suite 2 — File Size Guard (< 18 MiB), 1:1 deepStrictEqual Parity & Zero HTML Entity Leaks', () => {
    it('ensures every emitted DB26–DB28 JSON and generated TS file is strictly < 18 MiB', () => {
      expect(TIER5_TIBETAN_JSON_MANIFEST.length).toBeGreaterThanOrEqual(3);

      for (const item of TIER5_TIBETAN_JSON_MANIFEST) {
        const fullPath = path.join(ROOT_DIR, item.jsonPath);
        expect(fs.existsSync(fullPath), `Missing JSON ${item.jsonPath}`).toBe(true);
        const bytes = fs.statSync(fullPath).size;
        expect(bytes, `${item.jsonPath} size ${bytes} >= 18 MiB`).toBeLessThan(
          HARD_SIZE_LIMIT_BYTES
        );
        expect(() => JSON.parse(fs.readFileSync(fullPath, 'utf8'))).not.toThrow();
      }

      const genDir = path.join(ROOT_DIR, 'src', 'data', 'generated');
      const tsFiles = fs
        .readdirSync(genDir)
        .filter((f) => /^tier5Tibetan.*\.ts$/.test(f));
      expect(tsFiles.length).toBeGreaterThanOrEqual(4);
      for (const f of tsFiles) {
        const bytes = fs.statSync(path.join(genDir, f)).size;
        expect(bytes, `${f} size ${bytes} >= 18 MiB`).toBeLessThan(HARD_SIZE_LIMIT_BYTES);
      }
    });

    it('verifies exact 1:1 assert.deepStrictEqual lossless JSON<->TS parity and zero undecoded HTML entities across all 5 JSONs', () => {
      expect(TIER5_TIBETAN_LOSSLESS_PAIRS.length).toBe(TIER5_TIBETAN_JSON_MANIFEST.length);
      for (const pair of TIER5_TIBETAN_LOSSLESS_PAIRS) {
        const json = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, pair.jsonPath), 'utf8'));
        const contentKeys = new Set([...BASE_CONTENT_KEYS, ...pair.contentKeys]);
        const truncations: string[] = [];
        collectTruncations(json, pair.tsData, pair.jsonPath, contentKeys, truncations);
        expect(truncations.slice(0, 20), `${pair.jsonPath} had truncations`).toEqual([]);
        // Exact 1:1 lossless deep equality (keys, values, arrays, order)
        assert.deepStrictEqual(pair.tsData, json);
      }

      // Deep recursive HTML entity audit across ALL 3 corpora (all 5 JSON payloads)
      const entityHits: string[] = [];
      const walkEntities = (val: unknown, trail: string) => {
        if (entityHits.length >= 20) return;
        if (typeof val === 'string') {
          if (HTML_ENTITY_LEAK_RE.test(val)) {
            entityHits.push(`${trail}: ${val.slice(0, 80)}`);
          }
        } else if (Array.isArray(val)) {
          val.forEach((x, i) => walkEntities(x, `${trail}[${i}]`));
        } else if (val && typeof val === 'object') {
          for (const [k, v] of Object.entries(val)) walkEntities(v, `${trail}.${k}`);
        }
      };
      walkEntities(DB26_BDRC_OPENPECHA_CORPUS, 'db26');
      walkEntities(DB27_OTDO_CORPUS, 'db27');
      walkEntities(DB28_LOTSAWA_HOUSE_CORPUS, 'db28');
      expect(entityHits, 'Undecoded HTML entities in M3 corpora').toEqual([]);
    });
  });

  describe('Suite 3 — Strict Provenance Honesty, 3-Case Policy & Own Enumerable Lazy-Getter Guard', () => {
    it('enforces honest derived-reference provenance on DB26 and empty verses on OCR/Stotra/D1108/outline entries', () => {
      const db26Entries = TIER5_TIBETAN_ADAPTED_DHARANIS.filter(
        (e) => e.provenance.databaseId === 'db26_bdrc_openpecha'
      );
      expect(db26Entries.length).toBeGreaterThanOrEqual(2700);

      let mantraEntryCount = 0;
      let ocrVolCount = 0;
      let stotraCount = 0;

      for (const e of db26Entries) {
        // DB26 Tibetan-script sources NEVER falsely claim original Sanskrit IAST or Classical Chinese
        expect(hasEntryCompleteOriginalSanskrit(e), `DB26 ${e.id} falsely claims original Skt`).toBe(false);
        expect(canChantDharaniEntry(e), `DB26 ${e.id} falsely chantable`).toBe(false);
        expect(isClassicalChineseOnlyEntry(e), `DB26 ${e.id} misclassified as Zh-only`).toBe(false);

        if (e.id.startsWith('db26-nyingma-gyubum-')) {
          ocrVolCount++;
          expect(e.verses, `OCR vol ${e.id} must emit verses: []`).toHaveLength(0);
          expect(e.provenance.rawSnippet).toContain('P000806');
          expect(e.provenance.rawSnippet).toContain('ocr');
        }
        if (e.id === 'db26-tengyur-D1108' || e.id === 'db26-bdrc-outline-MW21518') {
          expect(e.verses, `${e.id} must emit verses: []`).toHaveLength(0);
        }
        if (/^db26-tengyur-D11(?:09|[1-7]\d)$/.test(e.id)) {
          stotraCount++;
          expect(e.verses, `Stotra ${e.id} must emit verses: []`).toHaveLength(0);
        }

        if (e.verses.length > 0) {
          mantraEntryCount++;
          for (const v of e.verses) {
            expect(v.fieldSources?.iast).toBe('derived-reference');
            expect(hasVerseCompleteOriginalSanskrit(v)).toBe(false);
            expect(v.diplomaticOriginal && v.diplomaticOriginal.trim().length > 0).toBe(true);
          }
        }
      }

      expect(ocrVolCount).toBe(26);
      expect(stotraCount).toBe(70);
      expect(mantraEntryCount).toBeGreaterThan(1000);
    });

    it('enforces strictly zero fabricated Sanskrit (verses: []) across ALL DB27 OTDO Dunhuang entries', () => {
      const db27Entries = TIER5_TIBETAN_ADAPTED_DHARANIS.filter(
        (e) => e.provenance.databaseId === 'db27_otdo_dunhuang'
      );
      expect(db27Entries.length).toBeGreaterThanOrEqual(40);

      for (const e of db27Entries) {
        expect(e.verses, `DB27 ${e.id} must have verses: []`).toHaveLength(0);
        expect(hasEntryCompleteOriginalSanskrit(e)).toBe(false);
        expect(canChantDharaniEntry(e)).toBe(false);
        expect(isClassicalChineseOnlyEntry(e)).toBe(false);
        expect((e.provenance.rawSnippet || '').trim().length).toBeGreaterThan(20);
      }
    });

    it('enforces Case A db-original Sanskrit on authentic DB28 Lotsawa mantras, CC BY-NC 4.0, and Case C empty verses on Tibetan-only texts', () => {
      const db28Entries = TIER5_TIBETAN_ADAPTED_DHARANIS.filter(
        (e) => e.provenance.databaseId === 'db28_lotsawa_house'
      );
      expect(db28Entries.length).toBeGreaterThan(150);

      let pureIastEntries = 0;
      let tibetanOnlyEntries = 0;

      for (const e of db28Entries) {
        expect(e.provenance.editionCitation).toContain('CC BY-NC 4.0');
        expect(isClassicalChineseOnlyEntry(e)).toBe(false);

        if (e.verses.length > 0) {
          pureIastEntries++;
          expect(hasEntryCompleteOriginalSanskrit(e)).toBe(true);
          expect(canChantDharaniEntry(e)).toBe(true);
          for (const v of e.verses) {
            expect(v.fieldSources?.iast).toBe('db-original');
          }
        } else {
          tibetanOnlyEntries++;
          expect(hasEntryCompleteOriginalSanskrit(e)).toBe(false);
          expect(canChantDharaniEntry(e)).toBe(false);
          expect((e.provenance.rawSnippet || '').trim().length).toBeGreaterThan(20);
        }
      }

      expect(pureIastEntries).toBeGreaterThan(100);
      expect(tibetanOnlyEntries).toBeGreaterThan(0);
    });

    it('enforces own enumerable lazy getters for meaningZh, meaningEn, classicalTranslitZh, modernPhoneticZh & words across 100% of verses (zero eager import stall)', () => {
      let checked = 0;
      for (const entry of TIER5_TIBETAN_ADAPTED_DHARANIS) {
        for (const v of entry.verses) {
          checked++;
          for (const prop of LAZY_VERSE_GETTER_KEYS) {
            const desc = Object.getOwnPropertyDescriptor(v, prop);
            expect(desc, `Missing own descriptor for ${prop} on ${v.id}`).toBeDefined();
            expect(typeof desc?.get, `${prop} on ${v.id} must be a getter`).toBe('function');
            expect('value' in (desc || {}), `${prop} on ${v.id} must NOT be an eager data value`).toBe(
              false
            );
            expect(
              desc?.enumerable,
              `${prop} on ${v.id} must be enumerable for shard/JSON serialization`
            ).toBe(true);
            expect(desc?.configurable, `${prop} on ${v.id} must be configurable`).toBe(true);
          }
        }
      }
      expect(checked).toBeGreaterThan(10000);

      // Verify JSON.stringify() and resolveVerseFieldOrigin() work seamlessly with own enumerable getters
      const sampleDb26 = TIER5_TIBETAN_ADAPTED_DHARANIS.find(
        (e) => e.provenance.databaseId === 'db26_bdrc_openpecha' && e.verses.length > 0
      )!;
      const sampleDb28 = TIER5_TIBETAN_ADAPTED_DHARANIS.find(
        (e) => e.provenance.databaseId === 'db28_lotsawa_house' && e.verses.length > 0
      )!;
      for (const sample of [sampleDb26.verses[0], sampleDb28.verses[0]]) {
        const serialized = JSON.parse(JSON.stringify(sample));
        expect(typeof serialized.meaningZh).toBe('string');
        expect(serialized.meaningZh.trim().length).toBeGreaterThan(0);
        expect(typeof serialized.meaningEn).toBe('string');
        expect(serialized.meaningEn.trim().length).toBeGreaterThan(0);
        expect(resolveVerseFieldOrigin(sample, 'meaningZh')).toBe(sample.fieldSources?.meaningZh);
        expect(resolveVerseFieldOrigin(sample, 'meaningEn')).toBe(sample.fieldSources?.meaningEn);
      }
    });
  });

  describe('Suite 4 — Global Hygiene Audit Across 100% of Emitted Entries & 100% Unique IASTs (Zero Sampling)', () => {
    it('enforces zero PUA, lone surrogates, BMP compat ideographs, unresolved gaiji, raw <p class=, EWTS/English/boilerplate/siglum/fanqie leaks', () => {
      let totalVersesChecked = 0;
      const checkedPhonIast = new Set<string>();
      let effChecked = 0;

      for (const entry of TIER5_TIBETAN_ADAPTED_DHARANIS) {
        const meta = [
          entry.titleZh,
          entry.titleSanskritIast,
          entry.titleEnglish,
          entry.translatorZh,
          entry.sutraSourceZh,
          entry.deityZh,
          entry.meritsAndSummaryZh,
          entry.recitationTipsZh,
          entry.provenance.editionCitation,
          entry.provenance.manuscriptNotesZh,
          entry.provenance.rawSnippet || '',
        ].join('\n');
        expect(LONE_SURROGATE_RE.test(meta), `lone surrogate in ${entry.id}`).toBe(false);
        expect(PUA_RE.test(meta), `PUA in ${entry.id}`).toBe(false);
        expect(BMP_COMPAT_RE.test(meta), `BMP compat in ${entry.id}`).toBe(false);
        expect(UNRESOLVED_GAIJI_RE.test(meta), `unresolved gaiji in ${entry.id}`).toBe(false);
        expect(RAW_HTML_PARAGRAPH_TAG_RE.test(meta), `raw <p class= HTML tag in ${entry.id}`).toBe(
          false
        );

        for (const v of entry.verses) {
          totalVersesChecked++;
          expect(v.iast.trim().length, `empty iast in ${v.id}`).toBeGreaterThan(0);
          expect(LONE_SURROGATE_RE.test(v.iast), `lone surrogate in ${v.id}`).toBe(false);
          expect(PUA_RE.test(v.iast), `PUA in ${v.id}`).toBe(false);
          expect(BMP_COMPAT_RE.test(v.iast), `BMP compat in ${v.id}`).toBe(false);
          expect(VALID_IAST_VERSE_RE.test(v.iast), `invalid IAST char in ${v.id}: "${v.iast}"`).toBe(
            true
          );
          expect(UNICODE_ENGLISH_LEAK_RE.test(v.iast), `English leak in ${v.id}: "${v.iast}"`).toBe(
            false
          );
          expect(BOILERPLATE_RE.test(v.iast), `boilerplate leak in ${v.id}: "${v.iast}"`).toBe(false);
          expect(
            ENCODING_OR_SIGLUM_LEAK_RE.test(v.iast),
            `siglum/encoding leak in ${v.id}: "${v.iast}"`
          ).toBe(false);
          expect(TIBETAN_EWTS_LEAK_RE.test(v.iast), `EWTS leak in ${v.id}: "${v.iast}"`).toBe(false);
          expect(BANNED_FALLBACK_RE.test(v.iast), `banned fallback in ${v.id}: "${v.iast}"`).toBe(
            false
          );
          expect(v.iast, `yaḥkṣa in ${v.id}`).not.toMatch(/yaḥkṣa/i);

          const verseAux = `${v.diplomaticOriginal || ''}\n${v.tangNoteZh || ''}`;
          expect(LONE_SURROGATE_RE.test(verseAux), `lone surrogate in aux ${v.id}`).toBe(false);
          expect(PUA_RE.test(verseAux), `PUA in aux ${v.id}`).toBe(false);
          expect(BMP_COMPAT_RE.test(verseAux), `BMP compat in aux ${v.id}`).toBe(false);
          expect(UNRESOLVED_GAIJI_RE.test(verseAux), `unresolved gaiji in aux ${v.id}`).toBe(false);

          // Audit 100% of unique v.iast through classicalTranslitZh (ZERO modulo sampling!)
          if (!checkedPhonIast.has(v.iast)) {
            checkedPhonIast.add(v.iast);
            const zh = v.classicalTranslitZh;
            expect(FANQIE_TONE_LEAK_RE.test(zh), `fanqie leak in ${v.id}`).toBe(false);
            expect(zh, `bad Tang translit in ${v.id}`).not.toMatch(/拿喃|毗耶入/);
            expect(BMP_COMPAT_RE.test(zh), `BMP compat in zh ${v.id}`).toBe(false);
            expect(PUA_RE.test(zh), `PUA in zh ${v.id}`).toBe(false);
            expect(LONE_SURROGATE_RE.test(zh), `lone surrogate in zh ${v.id}`).toBe(false);

            // Spot-check full 5-engine resolveEffectiveVerseFields integration
            if (effChecked < 100) {
              effChecked++;
              const eff = resolveEffectiveVerseFields(v, false);
              expect(eff.classicalTranslitZh.length).toBeGreaterThan(0);
              expect(eff.siddhamText.length).toBeGreaterThan(0);
            }
          }
        }
      }

      expect(totalVersesChecked).toBeGreaterThan(10000);
      expect(checkedPhonIast.size).toBeGreaterThan(5000);
    });
  });

  describe('Suite 5 — Dual-Engine NotoSansSiddham 92-Codepoint Purity (100% Unique Verses)', () => {
    it('guarantees BOTH iastToSiddham() and iastToSiddhamUnicode() produce strictly valid NotoSansSiddham for every unique verse', () => {
      const checkedIast = new Set<string>();
      let verseCount = 0;

      for (const entry of TIER5_TIBETAN_ADAPTED_DHARANIS) {
        for (const v of entry.verses) {
          verseCount++;
          if (checkedIast.has(v.iast)) continue;
          checkedIast.add(v.iast);

          const s1 = iastToSiddham(v.iast);
          const s2 = iastToSiddhamUnicode(v.iast);
          expect(
            NOTO_SANS_SIDDHAM_VALID_RE.test(s1),
            `Invalid iastToSiddham in ${v.id}: "${v.iast}" -> "${s1}"`
          ).toBe(true);
          expect(
            NOTO_SANS_SIDDHAM_VALID_RE.test(s2),
            `Invalid iastToSiddhamUnicode in ${v.id}: "${v.iast}" -> "${s2}"`
          ).toBe(true);
        }
      }

      expect(verseCount).toBeGreaterThan(10000);
      expect(checkedIast.size).toBeGreaterThan(5000);
    });
  });

  describe('Suite 6 — Zero Placeholder Meanings & Zero Banned Word Glosses (100% Unique + Custom Meanings, Zero Sampling)', () => {
    it('ensures every unique verse and custom-meaning verse has substantive meaningZh/meaningEn and valid word glosses', () => {
      const checkedMeaningKeys = new Set<string>();
      const checkedWordsIast = new Set<string>();

      for (const entry of TIER5_TIBETAN_ADAPTED_DHARANIS) {
        for (const v of entry.verses) {
          const hasCustomMeaning =
            v.fieldSources?.meaningZh === 'db-original' ||
            v.fieldSources?.meaningEn === 'db-original';
          const meaningKey = hasCustomMeaning ? `${v.id}||${v.iast}` : v.iast;

          if (!checkedMeaningKeys.has(meaningKey)) {
            checkedMeaningKeys.add(meaningKey);
            const mZh = v.meaningZh;
            const mEn = v.meaningEn;
            expect(isProvenancePlaceholderMeaning(mZh), `placeholder meaningZh in ${v.id}`).toBe(
              false
            );
            expect(isProvenancePlaceholderMeaning(mEn), `placeholder meaningEn in ${v.id}`).toBe(
              false
            );
            expect(mZh, `banned phrase in ${v.id}`).not.toContain('契入本尊三昧总持');
            const effM = resolveEffectiveVerseMeaning(v);
            expect(effM.meaningZh.trim().length).toBeGreaterThan(0);
            expect(effM.meaningEn.trim().length).toBeGreaterThan(0);
          }

          if (!checkedWordsIast.has(v.iast)) {
            checkedWordsIast.add(v.iast);
            const words = v.words;
            expect(words.length, `empty words in ${v.id}`).toBeGreaterThan(0);
            for (const w of words) {
              expect(w.meaningZh.trim().length).toBeGreaterThan(0);
              expect(w.meaningZh).not.toContain('契入本尊三昧总持');
              expect(w.meaningZh).not.toBe('梵音詞節');
            }
          }
        }
      }

      expect(checkedMeaningKeys.size).toBeGreaterThan(5000);
      expect(checkedWordsIast.size).toBeGreaterThan(5000);
    });
  });

  describe('Suite 7 — Zero TODO:/FIXME:/lorem ipsum Across All M3 src/ Files', () => {
    it('ensures zero placeholder/TODO/FIXME markers leaked into generated or adapter TS files', () => {
      const genDir = path.join(ROOT_DIR, 'src', 'data', 'generated');
      const m3SrcFiles = [
        ...fs
          .readdirSync(genDir)
          .filter((f) => /^tier5Tibetan.*\.ts$/.test(f))
          .map((f) => path.join(genDir, f)),
        path.join(ROOT_DIR, 'src', 'data', 'kosa-corpus', 'tier5-tibetan-adapter.ts'),
      ];
      expect(m3SrcFiles.length).toBeGreaterThanOrEqual(5);

      for (const file of m3SrcFiles) {
        const txt = fs.readFileSync(file, 'utf8');
        expect(txt, `TODO: found in ${file}`).not.toMatch(/\bTODO\s*:/i);
        expect(txt, `FIXME: found in ${file}`).not.toMatch(/\bFIXME\s*:/i);
        expect(txt, `lorem ipsum found in ${file}`).not.toMatch(/\blorem ipsum\b/i);
      }
    });
  });

  describe('Suite 8 — Comprehensive Philological, Provenance & Iteration 1 Regression Matrix (DB26, DB27, DB28)', () => {
    const byId = new Map(TIER5_TIBETAN_ADAPTED_DHARANIS.map((e) => [e.id, e]));

    it('DB26: verifies 2,691 Derge works, unclosed work tags, Unicode joins, vimale, zero ṅh/bajr/sarb/bidy/sh/glosses/Tibetan prose', () => {
      expect(DB26_BDRC_OPENPECHA_CORPUS.tengyurWorks.length).toBe(2691);
      expect(DB26_BDRC_OPENPECHA_CORPUS.esukhiaVol1StotraCount).toBe(70);
      expect(DB26_BDRC_OPENPECHA_CORPUS.w23703VolumeCount).toBeGreaterThanOrEqual(213);
      expect(DB26_BDRC_OPENPECHA_CORPUS.w21939VolumeCount).toBe(26);
      expect(DB26_BDRC_OPENPECHA_CORPUS.mw21518Outline.length).toBeGreaterThanOrEqual(450);

      // MW21518 outline recitationTipsZh uses dynamic exact count (497), never stale '500'
      const outline = byId.get('db26-bdrc-outline-MW21518');
      expect(outline).toBeDefined();
      expect(outline!.recitationTipsZh).toContain(
        String(DB26_BDRC_OPENPECHA_CORPUS.mw21518Outline.length)
      );
      expect(outline!.recitationTipsZh).not.toContain('500');

      // Exact work-boundary slicing: D1600 MUST NOT inherit D1599a's closing mantra
      const d1600 = byId.get('db26-tengyur-D1600');
      expect(d1600).toBeDefined();
      const d1600Iast = (d1600?.verses || []).map((v) => v.iast).join(' | ');
      expect(d1600Iast).not.toMatch(/hriṃ\s+hriṃ\s+khriṃ/i);

      // Unclosed work-tag regression (D1193, D1899, D3779 + ALL 2,691 Tengyur works)
      for (const workId of ['D1193', 'D1899', 'D3779']) {
        const entry = byId.get(`db26-tengyur-${workId}`);
        expect(entry, `Missing DB26 entry ${workId}`).toBeDefined();
        expect(DB26_UNCLOSED_WORK_TAG_RE.test(entry!.provenance.rawSnippet || '')).toBe(false);
      }
      for (const w of DB26_BDRC_OPENPECHA_CORPUS.tengyurWorks) {
        expect(
          DB26_UNCLOSED_WORK_TAG_RE.test(w.tibetanExcerpt),
          `Unclosed {D tag leaked in ${w.id} tibetanExcerpt`
        ).toBe(false);
        expect(w.tibetanExcerpt, `Stray brace in ${w.id} tibetanExcerpt`).not.toMatch(/[{}]/);
        // Clean EWTS titleSanskritIast: zero bajr/sarb/bidy/ṅh/backtick
        if (w.titleSanskritIast) {
          expect(
            DB26_BAJR_SARB_BIDY_RE.test(w.titleSanskritIast),
            `bajr/sarb/bidy in ${w.id} titleSanskritIast: "${w.titleSanskritIast}"`
          ).toBe(false);
          expect(
            DB26_NGH_RE.test(w.titleSanskritIast),
            `ṅh in ${w.id} titleSanskritIast: "${w.titleSanskritIast}"`
          ).toBe(false);
          expect(
            w.titleSanskritIast,
            `stray backtick in ${w.id} titleSanskritIast: "${w.titleSanskritIast}"`
          ).not.toContain('`');
        }
      }

      // D1180 mantra spot-check (now properly joined svāhā)
      const d1180 = byId.get('db26-tengyur-D1180');
      expect(d1180).toBeDefined();
      const d1180Iast = (d1180?.verses || []).map((v) => v.iast).join(' | ');
      expect(d1180Iast).toContain('picu');
      expect(d1180Iast).toContain('vajra');
      expect(d1180Iast).toContain('svāhā');

      // D1630-v6 woodblock ངྷ -> dh fix & MW22082 སིངྷ -> siṃha fix
      const d1630 = byId.get('db26-tengyur-D1630');
      expect(d1630).toBeDefined();
      expect(d1630!.verses.some((v) => v.iast.includes('sarva dharmā'))).toBe(true);
      const mw22082 = byId.get('db26-bdrc-MW22082');
      expect(mw22082).toBeDefined();
      expect(mw22082!.verses.some((v) => v.iast.includes('siṃha'))).toBe(true);

      // D1785 '#' stripping & Tibetan commentary rejection
      const d1785 = byId.get('db26-tengyur-D1785');
      expect(d1785).toBeDefined();
      const d1785Iast = (d1785?.verses || []).map((v) => v.iast).join(' | ');
      expect(d1785Iast).not.toContain('#');
      expect(d1785Iast).not.toMatch(/\byod\b/i);

      // D1341 Tibetan deity list purged; MW11577 preserves pure Sanskrit mantras with 0 interlinear glosses
      const d1341 = byId.get('db26-tengyur-D1341');
      expect(d1341).toBeDefined();
      expect(d1341!.verses.every((v) => !/gadoṅ|glaṅ|thal\s+bas|thod\s+pa/i.test(v.iast))).toBe(true);
      const mw11577 = byId.get('db26-bdrc-MW11577');
      expect(mw11577).toBeDefined();
      expect(mw11577!.verses.length).toBeGreaterThan(150);

      // Global 100% DB26 verse philological scan
      let vimaleChecked = 0;
      for (const e of TIER5_TIBETAN_ADAPTED_DHARANIS.filter(
        (x) => x.provenance.databaseId === 'db26_bdrc_openpecha'
      )) {
        for (const v of e.verses) {
          expect(DB26_NGH_RE.test(v.iast), `ṅh leak in ${v.id}: "${v.iast}"`).toBe(false);
          expect(
            DB26_BAJR_SARB_BIDY_RE.test(v.iast),
            `bajr/sarb/bidy leak in ${v.id}: "${v.iast}"`
          ).toBe(false);
          expect(
            DB26_SH_OR_NON_SKT_RE.test(v.iast),
            `sh/[fqwxz] leak in ${v.id}: "${v.iast}"`
          ).toBe(false);
          expect(
            DB26_UNJOINED_JOIN_RULES_RE.test(v.iast),
            `Unjoined syllable rule in ${v.id}: "${v.iast}"`
          ).toBe(false);
          expect(
            DB26_TIBETAN_PROSE_RE.test(v.iast),
            `Tibetan prose leak in ${v.id}: "${v.iast}"`
          ).toBe(false);
          expect(
            DB26_TIB_INTERLINEAR_RE.test(v.diplomaticOriginal || ''),
            `Interlinear tsheg gloss in ${v.id}`
          ).toBe(false);
          expect(
            DB26_UNCLOSED_WORK_TAG_RE.test(v.diplomaticOriginal || ''),
            `Unclosed {D tag in ${v.id}`
          ).toBe(false);
          // Vocative vimale regression: བི་མ་ལེ MUST yield vimale, NEVER vimala
          if (
            v.diplomaticOriginal?.includes('བི་མ་ལེ') &&
            !v.diplomaticOriginal.includes('བི་མ་ལ་')
          ) {
            vimaleChecked++;
            expect(v.iast, `བི་མ་ལེ corrupted in ${v.id}: "${v.iast}"`).toContain('vimale');
          }
        }
      }
      expect(vimaleChecked).toBeGreaterThan(5);

      // BDRC non-Derge collections stripped of Lucene ↦/↤ and ∣
      expect(DB26_BDRC_OPENPECHA_CORPUS.bdrcEtextRecords.length).toBeGreaterThanOrEqual(5);
      for (const rec of DB26_BDRC_OPENPECHA_CORPUS.bdrcEtextRecords) {
        expect(rec.rawExcerptTib).not.toMatch(/[↦↤\u2223]/);
      }

      // OpenPecha P000806 26 volumes mapped to I6321..I6346
      expect(DB26_BDRC_OPENPECHA_CORPUS.nyingmaGyubumOcrVolumes.length).toBe(26);
      expect(byId.get('db26-nyingma-gyubum-v001')?.provenance.gretilRawUrl).toContain('I6321');
    });

    it('DB27: verifies all 438 OTDO MSS (incl. insc_\'Bis2 & insc_\'Phyong), 265 IIIF links, Pt_1285 decoded entity & key witnesses', () => {
      expect(DB27_OTDO_FULL_CATALOG_438.length).toBe(438);
      expect(DB27_OTDO_CORPUS.iiifLinkedCount).toBe(265);

      const catIds = new Set(DB27_OTDO_FULL_CATALOG_438.map((r) => r.id));
      expect(catIds.has("insc_'Bis2")).toBe(true);
      expect(catIds.has("insc_'Phyong")).toBe(true);

      // Challenger 1 regression: Pt_1285 startLineId MUST decode doc_v1&#039; -> doc_v1'
      const pt1285Cat = DB27_OTDO_FULL_CATALOG_438.find((r) => r.id === 'Pt_1285');
      const pt1285Wit = DB27_OTDO_CORPUS.witnessRecords.find((r) => r.id === 'Pt_1285');
      expect(pt1285Cat).toBeDefined();
      expect(pt1285Wit).toBeDefined();
      expect(pt1285Cat!.iiifFolios.some((f) => f.startLineId === "doc_v1'")).toBe(true);
      expect(pt1285Wit!.iiifFolios.some((f) => f.startLineId === "doc_v1'")).toBe(true);
      expect(JSON.stringify(pt1285Cat)).not.toContain('&#039;');
      expect(JSON.stringify(pt1285Wit)).not.toContain('&#039;');

      // Verify both /iiif_glegs_tshas routes & both IIIF providers (BnF Gallica + BL IDP)
      const pt1090 = DB27_OTDO_FULL_CATALOG_438.find((r) => r.id === 'Pt_1090');
      const pt1182 = DB27_OTDO_FULL_CATALOG_438.find((r) => r.id === 'Pt_1182');
      expect(pt1090?.iiifRouteType).toBe('iiif_glegs_tshas');
      expect(pt1182?.iiifRouteType).toBe('iiif_glegs_tshas');
      expect(pt1090?.iiifFolios.length).toBeGreaterThan(0);
      expect(pt1182?.iiifFolios.length).toBeGreaterThan(0);

      const hasGallica = DB27_OTDO_FULL_CATALOG_438.some((r) =>
        r.iiifFolios.some((f) => f.provider === 'gallica-bnf')
      );
      const hasBlIdp = DB27_OTDO_FULL_CATALOG_438.some((r) =>
        r.iiifFolios.some((f) => f.provider === 'bl-idp')
      );
      expect(hasGallica).toBe(true);
      expect(hasBlIdp).toBe(true);

      // Core Dunhuang dhāraṇī/mantra witnesses present with verbatim text & zero tooltip duplication
      for (const msId of ['Pt_0366', 'ITJ_0151', 'Pt_0037', 'Pt_0239', 'Or_15000_0076', 'S_12243']) {
        const entry = byId.get(`db27-otdo-${msId}`);
        expect(entry, `Missing DB27 witness ${msId}`).toBeDefined();
        const raw = entry?.provenance.rawSnippet || '';
        expect(raw).not.toContain('yongsuyongs su');
        expect(raw).not.toContain("འཕགས'p[h]ags");
      }

      const pt366 = byId.get('db27-otdo-Pt_0366');
      expect(pt366?.provenance.rawSnippet).toContain('tad thya ta');
      expect(pt366?.provenance.gretilRawUrl).toContain('gallica.bnf.fr');
    });

    it('DB28: verifies Auditor #1 fix, inline <em> rescue/rejection, repeat collapser, Tohoku refs & zero phonetic/English/digraph/paren leaks', () => {
      const amoghapasha = byId.get('db28-lotsawa-words-of-the-buddha__amoghapasha-dharani');
      expect(amoghapasha).toBeDefined();
      expect(amoghapasha?.taishoNo).toContain('Toh 682');
      expect(amoghapasha?.verses.length).toBeGreaterThan(0);

      for (const slug of [
        'words-of-the-buddha__avalokiteshvara-dharani',
        'words-of-the-buddha__amitayus-dharani',
        'words-of-the-buddha__vajravidarana-dharani-nyingma',
        'tibetan-masters__chogyal-pakpa-lodro-gyaltsen__parnashavari-dharani',
        'words-of-the-buddha__marici-dharani',
      ]) {
        const entry = byId.get(`db28-lotsawa-${slug}`);
        expect(entry, `Missing DB28 dhāraṇī ${slug}`).toBeDefined();
        expect(entry!.verses.length).toBeGreaterThan(0);
      }

      // 1. Non-conditional Case C guard for blazing-vajra-fire (NEVER silently skip!)
      const blazing = byId.get('db28-lotsawa-tibetan-masters__mipham__blazing-vajra-fire');
      expect(blazing).toBeDefined();
      expect(blazing!.verses).toHaveLength(0);
      expect(blazing!.provenance.rawSnippet).toContain('ཨོཾ');

      // 2. Auditor Blocking Finding #1 regression: prayer-shower-of-blessings MUST be Case C (verses: [])
      const shower = byId.get(
        'db28-lotsawa-tibetan-masters__khenchen-ngawang-palzang__prayer-shower-of-blessings'
      );
      expect(shower).toBeDefined();
      expect(shower!.verses).toHaveLength(0);
      expect(shower!.provenance.rawSnippet).toContain('ཨོཾ། སྐྱོབས་པ་སངས་རྒྱས་འོད་དཔག་མེད');

      // 3. Inline <em> rescue & embedded Tibetan/English rejection regressions
      const chime = byId.get(
        'db28-lotsawa-tibetan-masters__dudjom-rinpoche__condensed-chime-phakme-nyingtik'
      );
      expect(chime).toBeDefined();
      expect(chime!.verses.some((v) => v.iast === 'jaḥ hūṃ baṃ hoḥ')).toBe(true);
      expect(chime!.verses.every((v) => !/they\s+merge|indivisibly/i.test(v.iast))).toBe(true);

      const kshiti = byId.get(
        'db28-lotsawa-tibetan-masters__mipham__kshitigarbha-visualization-mantra'
      );
      expect(kshiti).toBeDefined();
      expect(kshiti!.verses.some((v) => v.iast === 'jaḥ hūṃ baṃ hoḥ')).toBe(true);
      expect(kshiti!.verses.some((v) => v.iast === 'oṃ kṣiharaja svāhā')).toBe(true);

      const tendrel = byId.get('db28-lotsawa-tibetan-masters__terton-sogyal__brief-tendrel-nyesel');
      expect(tendrel).toBeDefined();
      expect(tendrel!.verses.length).toBeGreaterThan(0);
      expect(tendrel!.verses.every((v) => !/tendrel|nye\s+tsok|tamche/i.test(v.iast))).toBe(true);

      const mahashvasa = byId.get('db28-lotsawa-words-of-the-buddha__mahashvasa');
      expect(mahashvasa).toBeDefined();
      expect(mahashvasa!.verses.every((v) => v.iast !== 'svāhā')).toBe(true);

      const sangdu = byId.get(
        'db28-lotsawa-tibetan-masters__minling-terchen__brilliant-essence-lama-sangdu'
      );
      expect(sangdu).toBeDefined();
      expect(sangdu!.verses.map((v) => v.iast).join(' ')).not.toMatch(
        /dra\s+gek|jung\s+po|wāsham|\bhring\b|\bbed\b|\bracha\b|\blhen\b/i
      );

      const vasudhara = byId.get('db28-lotsawa-words-of-the-buddha__vasudhara-dharani');
      expect(vasudhara).toBeDefined();
      expect(vasudhara!.verses.some((v) => v.iast.includes('niṣpādani'))).toBe(true);
      expect(vasudhara!.verses.every((v) => !/[()]/.test(v.iast))).toBe(true);

      // 4. Multi-clause repeat collapser regressions (was 120 = 30x4 and 67/77 = 11x6)
      const boundless = byId.get('db28-lotsawa-words-of-the-buddha__sutra-boundless-life');
      expect(boundless).toBeDefined();
      expect(boundless!.verses).toHaveLength(4);
      expect(boundless!.verses[0].tangNoteZh).toContain('30');

      const dorjeDermo = byId.get('db28-lotsawa-words-of-the-buddha__dorje-dermo-dharani');
      expect(dorjeDermo).toBeDefined();
      expect(dorjeDermo!.verses.length).toBeGreaterThan(0);
      expect(dorjeDermo!.verses.length).toBeLessThanOrEqual(20);
      expect(dorjeDermo!.verses.some((v) => (v.tangNoteZh || '').includes('9'))).toBe(true);

      // Verify WeBuddhist supplement merged without duplicating live URLs
      expect(DB28_LOTSAWA_HOUSE_CORPUS.topicHubsCrawled).toBe(65);
      expect(DB28_LOTSAWA_HOUSE_CORPUS.webuddhistFilesAudited).toBe(277);
      expect(DB28_LOTSAWA_HOUSE_CORPUS.webuddhistAddedCount).toBeGreaterThan(0);

      // 5. Exhaustive DB28 zero-leak invariant across 100% of emitted DB28 verses
      for (const e of TIER5_TIBETAN_ADAPTED_DHARANIS.filter(
        (x) => x.provenance.databaseId === 'db28_lotsawa_house'
      )) {
        for (const v of e.verses) {
          expect(
            DB28_TIBETAN_PHONETIC_LEAK_RE.test(v.iast),
            `Tibetan phonetic/English leak in ${v.id}: "${v.iast}"`
          ).toBe(false);
          expect(
            DB28_NON_SANSKRIT_LETTERS_RE.test(v.iast),
            `Non-Sanskrit [fqwxz] in ${v.id}: "${v.iast}"`
          ).toBe(false);
          expect(
            DB28_NON_IAST_DIGRAPHS_RE.test(v.iast),
            `Non-IAST digraph in ${v.id}: "${v.iast}"`
          ).toBe(false);
          expect(
            DB28_PUNCT_OR_PARENS_RE.test(v.iast),
            `Inline parens/punct in ${v.id}: "${v.iast}"`
          ).toBe(false);
          expect(
            DB28_BROKEN_ENCODING_RE.test(v.iast),
            `Broken encoding ṛi/yidyā in ${v.id}: "${v.iast}"`
          ).toBe(false);
          expect(
            DB28_MISSING_VISARGA_RE.test(v.iast),
            `Missing visarga in ${v.id}: "${v.iast}"`
          ).toBe(false);
        }
      }
    });
  });
});
