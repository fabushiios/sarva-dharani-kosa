import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import {
  CAT5_EXPANSION_SUMMARIES,
  CAT5_DEEP_EXPANSION_ADAPTED_DHARANIS,
  CAT5_DB13_ADAPTED_DHARANIS,
  CAT5_DB9_ADAPTED_DHARANIS,
  CAT5_DB16_ADAPTED_DHARANIS,
  CAT5_DB14_ADAPTED_DHARANIS,
  CAT5_DB14_FULL_CATALOG_525,
  CAT5_JSON_MANIFEST,
  CAT5_PROXY_HOSTS,
} from '../../src/data/kosa-corpus/category5-deep-expansion-adapter';
import { CAT5_DB13_ENTRIES } from '../../src/data/generated/category5Db13';
import { CAT5_DB9_ENTRIES } from '../../src/data/generated/category5Db9';
import { CAT5_DB16_ENTRIES } from '../../src/data/generated/category5Db16';
import { CAT5_DB14_ENTRIES } from '../../src/data/generated/category5Db14';
import {
  hasEntryCompleteOriginalSanskrit,
  isClassicalChineseOnlyEntry,
} from '../../src/core/provenance/fieldProvenance';
import { iastToSiddham } from '../../src/core/sanskrit/transliterator';
import { iastToSiddhamUnicode } from '../../src/core/transliterator';
import { isProvenancePlaceholderMeaning } from '../../src/core/sanskrit/sanskritLexicon';

const STRICT_IAST_RE =
  /^[-a-zA-ZāīūṛṝḷḹēōṃḥṅñṭḍṇśṣĀĪŪṚṜḶḸĒŌṂḤṄÑṬḌṆŚṢ'\u0310\s|—–.,:;!?()]+$/;
const NOTO_SANS_SIDDHAM_VALID_RE = /^[\u{11580}-\u{115B5}\u{115B8}-\u{115DD} ]+$/u;
const LONE_SURROGATE_RE =
  /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;
const PUA_RE = /[\uE000-\uF8FF]|[\u{F0000}-\u{10FFFF}]/u;
const BMP_COMPAT_RE = /[\uF900-\uFAFF]/;
const GAIJI_RE = /#(?:CB|SD|RJ)-?[0-9A-Za-z]+|\[(?:CB|SD|RJ)[0-9A-Za-z-]+\]/;
const FANQIE_RE = /[（(][^）)]*(?:切|反|去聲|去声|上聲|上声|平聲|平声|入聲|入声)[）)]/;
const EWTS_LEAK_RE = /\b(?:ye\s+ṅharmā|sarba|bidyā|badzra|oM|hU~M|swA|phaT)\b/;

describe('Category V Deep Expansion (M5: DB13, DB9, DB16, DB14)', () => {
  it('satisfies exact M5 adapter export contracts, summaries, and ID uniqueness', () => {
    expect(CAT5_EXPANSION_SUMMARIES).toHaveLength(4);
    expect(CAT5_EXPANSION_SUMMARIES.map((s) => s.targetDatabaseId).sort()).toEqual([
      'db13_jp_mikkyo_siddham',
      'db14_utokyo_skt',
      'db16_sanskrit_tantra_ext',
      'db9_rkts',
    ]);

    expect(CAT5_DB13_ADAPTED_DHARANIS.length).toBeGreaterThanOrEqual(200);
    expect(CAT5_DB9_ADAPTED_DHARANIS.length).toBeGreaterThanOrEqual(400);
    expect(CAT5_DB16_ADAPTED_DHARANIS.length).toBeGreaterThanOrEqual(1000);
    expect(CAT5_DB14_ADAPTED_DHARANIS.length).toBe(320);
    expect(CAT5_DB14_FULL_CATALOG_525).toHaveLength(525);
    expect(CAT5_PROXY_HOSTS.length).toBeGreaterThan(0);

    const entryIds = new Set<string>();
    const verseIds = new Set<string>();
    for (const entry of CAT5_DEEP_EXPANSION_ADAPTED_DHARANIS) {
      expect(entry.id).toMatch(/^cat5-db(?:9|13|14|16)-/);
      expect(entryIds.has(entry.id), `duplicate entry id: ${entry.id}`).toBe(false);
      entryIds.add(entry.id);
      expect(['db9_rkts', 'db13_jp_mikkyo_siddham', 'db14_utokyo_skt', 'db16_sanskrit_tantra_ext']).toContain(
        entry.provenance.databaseId
      );
      for (const v of entry.verses) {
        expect(v.id).toMatch(/^db(?:9|13|14|16)-t5-/);
        expect(verseIds.has(v.id), `duplicate verse id: ${v.id}`).toBe(false);
        verseIds.add(v.id);
        expect(v.fieldSources).toBeDefined();
      }
    }
  });

  it('enforces < 18 MiB file sizes and 1:1 lossless JSON <-> TS parity across all Category V files', () => {
    const MAX_BYTES = 18 * 1024 * 1024;
    expect(CAT5_JSON_MANIFEST.length).toBe(6);

    let db13JsonCount = 0;
    let db9JsonCount = 0;
    let db16JsonCount = 0;
    let db14JsonCount = 0;
    let db14CatalogCount = 0;

    for (const item of CAT5_JSON_MANIFEST) {
      const fullPath = path.resolve(process.cwd(), item.jsonPath);
      expect(fs.existsSync(fullPath), `missing ${item.jsonPath}`).toBe(true);
      const size = fs.statSync(fullPath).size;
      expect(size, `${item.jsonPath} exceeds 18 MiB`).toBeLessThan(MAX_BYTES);

      const parsed = JSON.parse(fs.readFileSync(fullPath, 'utf-8'));
      for (const key of item.contentKeys) {
        expect(Array.isArray(parsed[key]), `${item.jsonPath}[${key}] is not array`).toBe(true);
      }

      if (item.jsonPath.includes('cat5_db13')) db13JsonCount += parsed.entries.length;
      if (item.jsonPath.includes('cat5_db9')) db9JsonCount += parsed.entries.length;
      if (item.jsonPath.includes('cat5_db16')) db16JsonCount += parsed.entries.length;
      if (item.jsonPath.includes('cat5_db14')) {
        db14JsonCount += parsed.entries.length;
        db14CatalogCount += parsed.fullCatalog525.length;
      }
    }

    expect(CAT5_DB13_ENTRIES.length).toBe(db13JsonCount);
    expect(CAT5_DB9_ENTRIES.length).toBe(db9JsonCount);
    expect(CAT5_DB16_ENTRIES.length).toBe(db16JsonCount);
    expect(CAT5_DB14_ENTRIES.length).toBe(db14JsonCount);
    expect(CAT5_DB14_FULL_CATALOG_525.length).toBe(db14CatalogCount);
  });

  it('enforces honest provenance separation: zero fabricated Sanskrit on DB13 and authentic original Sanskrit on DB14/DB16', () => {
    for (const e of CAT5_DB13_ADAPTED_DHARANIS) {
      expect(hasEntryCompleteOriginalSanskrit(e), `DB13 ${e.id} must not claim original Sanskrit`).toBe(false);
      if (e.verses.length > 0) {
        expect(isClassicalChineseOnlyEntry(e), `DB13 ${e.id} should be classical-Chinese-only`).toBe(true);
        for (const v of e.verses) {
          expect(v.iast).toBe('');
          expect(v.classicalTranslitZh.length).toBeGreaterThan(0);
          expect(FANQIE_RE.test(v.classicalTranslitZh), `fanqie leak in ${e.id}`).toBe(false);
        }
      }
    }

    for (const e of CAT5_DB14_ADAPTED_DHARANIS) {
      expect(e.verses.length).toBeGreaterThan(0);
      expect(hasEntryCompleteOriginalSanskrit(e), `DB14 ${e.id} must have original Sanskrit`).toBe(true);
    }

    for (const e of CAT5_DB16_ADAPTED_DHARANIS) {
      expect(e.verses.length).toBeGreaterThan(0);
      expect(hasEntryCompleteOriginalSanskrit(e), `DB16 ${e.id} must have original Sanskrit`).toBe(true);
    }

    for (const e of CAT5_DB9_ADAPTED_DHARANIS) {
      expect(hasEntryCompleteOriginalSanskrit(e), `DB9 ${e.id} derives IAST from Tibetan`).toBe(false);
    }
  });

  it('guarantees strict IAST, dual-engine NotoSansSiddham 92-codepoint purity, zero Unicode defects, and zero placeholder meanings across 100% of unique verses', () => {
    const checkedIast = new Set<string>();

    for (const entry of CAT5_DEEP_EXPANSION_ADAPTED_DHARANIS) {
      const metaBlob = `${entry.titleZh} ${entry.titleSanskritIast} ${entry.meritsAndSummaryZh} ${entry.provenance.rawSnippet || ''}`;
      expect(LONE_SURROGATE_RE.test(metaBlob), `lone surrogate in ${entry.id}`).toBe(false);
      expect(PUA_RE.test(metaBlob), `PUA in ${entry.id}`).toBe(false);
      expect(BMP_COMPAT_RE.test(metaBlob), `BMP compat in ${entry.id}`).toBe(false);
      expect(GAIJI_RE.test(metaBlob), `gaiji tag in ${entry.id}`).toBe(false);

      for (const v of entry.verses) {
        const iast = v.iast;
        if (iast) {
          if (!checkedIast.has(iast)) {
            checkedIast.add(iast);
            expect(STRICT_IAST_RE.test(iast), `non-IAST in ${entry.id} ${v.id}: "${iast.slice(0, 80)}"`).toBe(true);
            expect(EWTS_LEAK_RE.test(iast), `EWTS leak in ${entry.id} ${v.id}: "${iast.slice(0, 80)}"`).toBe(false);
            const s1 = iastToSiddham(iast);
            const s2 = iastToSiddhamUnicode(iast);
            expect(NOTO_SANS_SIDDHAM_VALID_RE.test(s1), `invalid Siddham in ${v.id}: "${iast}" -> "${s1}"`).toBe(true);
            expect(NOTO_SANS_SIDDHAM_VALID_RE.test(s2), `invalid M1 Siddham in ${v.id}: "${iast}" -> "${s2}"`).toBe(true);
            expect(isProvenancePlaceholderMeaning(v.meaningZh), `placeholder meaningZh in ${v.id}: ${v.meaningZh}`).toBe(false);
            expect(isProvenancePlaceholderMeaning(v.meaningEn), `placeholder meaningEn in ${v.id}: ${v.meaningEn}`).toBe(false);
            expect(v.meaningZh).not.toContain('契入本尊三昧总持');
          }
        } else {
          expect(isProvenancePlaceholderMeaning(v.meaningZh), `placeholder meaningZh in ${v.id}`).toBe(false);
          expect(isProvenancePlaceholderMeaning(v.meaningEn), `placeholder meaningEn in ${v.id}`).toBe(false);
        }
      }
    }

    expect(checkedIast.size).toBeGreaterThan(15000);
  });
});
