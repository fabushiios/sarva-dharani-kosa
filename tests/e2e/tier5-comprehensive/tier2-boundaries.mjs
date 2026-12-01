/**
 * tests/e2e/tier5-comprehensive/tier2-boundaries.mjs
 *
 * Tier 2: Boundary & Corner Cases, Philological Hygiene, File-Size Ceilings & Coverage Accounting
 * (46 Tests across 8 Categories B1–B8, >= 5 tests per category, 100% of F1–F26 covered).
 * Strictly opaque-box, zero conditional assertion weakening, zero stubs.
 */

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import {
  BANNED_GENERIC_FALLBACK_RE,
  BMP_COMPAT_RE,
  BOILERPLATE_URL_JS_RE,
  BYTE_LIMITS,
  ENCODING_SIGLUM_LEAK_RE,
  ENGLISH_GERMAN_LEAK_RE,
  FANQIE_TONE_LEAK_RE,
  LONE_SURROGATE_RE,
  NOTO_SANS_SIDDHAM_VALID_RE,
  PUA_RE,
  RAW_HTML_TAG_RE,
  TIBETAN_EWTS_LEAK_RE,
  TIER5_CORRUPT_GLYPH_RE,
  TIER5_DB_IDS,
  TIER5_PROVENANCE_PLACEHOLDER_RE,
  UNRESOLVED_GAIJI_RE,
  VALID_IAST_VERSE_RE,
  entryTextBlob,
  formatOffendingCodepoints,
  sampleDeterministically,
  scanAllStrings,
} from './harness.mjs';

const TIER5_DB_SET = new Set(TIER5_DB_IDS);
const VALID_FIELD_ORIGINS = new Set(['db-original', 'derived-reference', 'mixed']);
const VALID_COVERAGE_STATUSES = new Set([
  'ingested',
  'partial-license-link-only',
  'replaced-by-mirror',
  'offline-or-pending',
]);

function isTier5OrCat5Entry(e) {
  return TIER5_DB_SET.has(e?.provenance?.databaseId) || String(e?.id || '').startsWith('cat5-');
}

export const TIER2_TESTS = [
  // =========================================================================
  // CATEGORY B1 — Strict IAST Character-Set Purity (5 Tests)
  // =========================================================================
  {
    id: 'T2-IAST-01',
    tier: 2,
    category: 'B1',
    features: ['F1', 'F2', 'F3', 'F6', 'F15', 'F16', 'F17', 'F19', 'F20', 'F21', 'F23'],
    baseline: true,
    title: 'Every non-empty verse.iast across ALL compiled entry shards matches VALID_IAST_VERSE_RE',
    async run(ctx) {
      const entries = await ctx.loadAllEntryShards();
      assert.ok(entries.length >= 4283, `Expected >= 4283 entries, got ${entries.length}`);
      const failures = [];
      let checked = 0;
      for (const e of entries) {
        for (const v of e.verses || []) {
          if (typeof v.iast !== 'string' || v.iast.length === 0) continue;
          checked++;
          if (v.iast.trim().length === 0) {
            failures.push(`${e.id}/${v.id}: whitespace-only verse.iast`);
          } else if (!VALID_IAST_VERSE_RE.test(v.iast)) {
            failures.push(`${e.id}/${v.id}: invalid chars [${formatOffendingCodepoints(v.iast)}] in ${JSON.stringify(v.iast.slice(0, 72))}`);
          }
          if (failures.length >= 15) break;
        }
        if (failures.length >= 15) break;
      }
      assert.ok(checked > 5000, `Expected > 5000 non-empty IAST verses audited, got ${checked}`);
      assert.deepEqual(failures, [], `Invalid IAST verses:\n${failures.join('\n')}`);
    },
  },
  {
    id: 'T2-IAST-02',
    tier: 2,
    category: 'B1',
    features: ['F1', 'F3', 'F5', 'F8', 'F16', 'F17', 'F19', 'F20', 'F21'],
    baseline: false,
    title: 'Zero TIER5_CORRUPT_GLYPH_RE (&, ʰ U+02B0, ±, °, pgd marks, ṁ, digits, brackets) in Tier 5 & Cat V verse.iast',
    async run(ctx) {
      const entries = await ctx.loadAllEntryShards();
      const t5Entries = entries.filter(isTier5OrCat5Entry);
      assert.ok(t5Entries.length >= 200, `Expected >= 200 Tier 5 & Cat V entries in shards, got ${t5Entries.length}`);
      const failures = [];
      let checked = 0;
      for (const e of t5Entries) {
        for (const v of e.verses || []) {
          if (!v.iast) continue;
          checked++;
          if (TIER5_CORRUPT_GLYPH_RE.test(v.iast)) {
            failures.push(`${e.id}/${v.id}: corrupt glyph [${formatOffendingCodepoints(v.iast)}] in ${JSON.stringify(v.iast.slice(0, 72))}`);
            if (failures.length >= 15) break;
          }
        }
        if (failures.length >= 15) break;
      }
      assert.ok(checked >= 100, `Expected >= 100 Tier 5 / Cat V IAST verses audited, got ${checked}`);
      assert.deepEqual(failures, [], `Tier 5 corrupt IAST glyphs detected:\n${failures.join('\n')}`);
    },
  },
  {
    id: 'T2-IAST-03',
    tier: 2,
    category: 'B1',
    features: ['F1', 'F2', 'F3', 'F4', 'F5', 'F6', 'F7', 'F8', 'F9', 'F10', 'F11', 'F12', 'F13', 'F14', 'F15', 'F16', 'F17', 'F18', 'F19', 'F20', 'F21'],
    baseline: false,
    title: 'Deep-scan all compiled public/data/tier5/*.json IAST fields for strict VALID_IAST_VERSE_RE purity',
    async run(ctx) {
      const jsonFiles = ctx.walkFiles('public/data/tier5', (rel) => rel.endsWith('.json'));
      assert.ok(jsonFiles.length >= 14, `Expected >= 14 compiled JSON files in public/data/tier5/, found ${jsonFiles.length}`);
      const iastFieldRe =
        /\.(?:extractedMantras|extractedMantrasIast|normalizedIast\w*|versesIast|mantras|bijas|headwordIast|iast)(?:\[\d+\])?$/;
      const failures = [];
      let scannedStrings = 0;
      for (const rel of jsonFiles) {
        const parsed = ctx.readJson(rel);
        scanAllStrings(parsed, (val, p) => {
          if (!val || val.trim().length === 0) return true;
          if (!iastFieldRe.test(p)) return true;
          scannedStrings++;
          if (!VALID_IAST_VERSE_RE.test(val) || TIER5_CORRUPT_GLYPH_RE.test(val)) {
            failures.push(`${rel}${p}: [${formatOffendingCodepoints(val)}] ${JSON.stringify(val.slice(0, 72))}`);
          }
          return failures.length < 15;
        });
        if (failures.length >= 15) break;
      }
      assert.ok(scannedStrings >= 50, `Expected >= 50 IAST strings in public/data/tier5/*.json, got ${scannedStrings}`);
      assert.deepEqual(failures, [], `Dirty IAST strings in raw public/data/tier5/*.json:\n${failures.join('\n')}`);
    },
  },
  {
    id: 'T2-IAST-04',
    tier: 2,
    category: 'B1',
    features: ['F17'],
    baseline: false,
    title: 'DB30 Pali Paritta boundary: zero ṁ, zero SuttaCentral segment keys, zero asterisks/bracketed footnotes',
    async run(ctx) {
      const entries = await ctx.loadAllEntryShards();
      const db30 = entries.filter((e) => e.provenance?.databaseId === 'db30_suttacentral_paritta');
      assert.ok(db30.length >= 28, `Expected >= 28 Paritta entries, got ${db30.length}`);
      const segKeyRe = /\b(?:kp|snp|an|sn|dn|mn|ja)\d+(?:\.\d+)?:\d/i;
      const failures = [];
      for (const e of db30) {
        for (const v of e.verses || []) {
          if (!v.iast) continue;
          if (/[ṁṀ]/.test(v.iast)) failures.push(`${e.id}/${v.id}: ṁ instead of ṃ`);
          if (segKeyRe.test(v.iast)) failures.push(`${e.id}/${v.id}: leaked segment key in verse.iast`);
          if (/\*|\[\d+\]/.test(v.iast)) failures.push(`${e.id}/${v.id}: leaked footnote marker in verse.iast`);
        }
      }
      assert.deepEqual(failures.slice(0, 15), [], `DB30 Pali boundary violations:\n${failures.slice(0, 15).join('\n')}`);
    },
  },
  {
    id: 'T2-IAST-05',
    tier: 2,
    category: 'B1',
    features: ['F1', 'F3', 'F19', 'F20', 'F21', 'F26'],
    baseline: true,
    title: 'Zero folio-break yaḥkṣa artifacts and zero unexpanded scribal repetition numerals across ALL shards',
    async run(ctx) {
      const entries = await ctx.loadAllEntryShards();
      const failures = [];
      for (const e of entries) {
        for (const v of e.verses || []) {
          if (!v.iast) continue;
          if (/yaḥkṣa/i.test(v.iast)) failures.push(`${e.id}/${v.id}: yaḥkṣa artifact`);
          if (/\b[a-zāīūṛ]+\s+2\b/i.test(v.iast)) failures.push(`${e.id}/${v.id}: unexpanded repetition numeral 2`);
        }
      }
      assert.deepEqual(failures.slice(0, 15), [], `Folio/scribal artifacts detected:\n${failures.slice(0, 15).join('\n')}`);
    },
  },

  // =========================================================================
  // CATEGORY B2 — NotoSansSiddham 92-Codepoint Purity via Both Engines (5 Tests)
  // =========================================================================
  {
    id: 'T2-SID-01',
    tier: 2,
    category: 'B2',
    features: ['F1', 'F2', 'F3', 'F6', 'F15', 'F16', 'F17', 'F19', 'F20', 'F21'],
    baseline: true,
    title: '100% of non-empty verse.iast across ALL shards pass BOTH iastToSiddham & iastToSiddhamUnicode 92-cp purity',
    async run(ctx) {
      const entries = await ctx.loadAllEntryShards();
      const sktTr = await ctx.loadEngineModule('src/core/sanskrit/transliterator.ts');
      const coreTr = await ctx.loadEngineModule('src/core/transliterator.ts');
      const failures = [];
      const verifiedIast = new Set();
      let checked = 0;
      for (const e of entries) {
        for (const v of e.verses || []) {
          if (!v.iast || v.iast.trim().length === 0) continue;
          checked++;
          if (verifiedIast.has(v.iast)) continue;
          const s1 = sktTr.iastToSiddham(v.iast);
          const s2 = coreTr.iastToSiddhamUnicode(v.iast);
          if (!NOTO_SANS_SIDDHAM_VALID_RE.test(s1)) {
            failures.push(`iastToSiddham failed ${e.id}/${v.id}: ${v.iast.slice(0, 50)} -> ${s1.slice(0, 50)}`);
          } else if (!NOTO_SANS_SIDDHAM_VALID_RE.test(s2)) {
            failures.push(`iastToSiddhamUnicode failed ${e.id}/${v.id}: ${v.iast.slice(0, 50)} -> ${s2.slice(0, 50)}`);
          } else {
            verifiedIast.add(v.iast);
          }
          if (failures.length >= 15) break;
        }
        if (failures.length >= 15) break;
      }
      assert.ok(checked > 5000, `Expected > 5000 Siddhaṃ checks, got ${checked}`);
      assert.deepEqual(failures, [], `NotoSansSiddham purity violations:\n${failures.join('\n')}`);
    },
  },
  {
    id: 'T2-SID-02',
    tier: 2,
    category: 'B2',
    features: ['F1', 'F3', 'F17', 'F26'],
    baseline: true,
    title: 'Dual Siddhaṃ engine corner glyphs: Candrabindu (U+0310), vocalic ḷ/ḹ, Pali ḷ/ḷh, Muktabodha & TITUS forms',
    async run(ctx) {
      const sktTr = await ctx.loadEngineModule('src/core/sanskrit/transliterator.ts');
      const coreTr = await ctx.loadEngineModule('src/core/transliterator.ts');
      const samples = [
        'hūm\u0310',
        'om\u0310',
        'kḷpta kḹ',
        'pāḷi kāḷa veḷuvane mūḷha maṅgalaṃ',
        'oṃ bhṛṃ trāṃ hūṃ',
        'bodhi buddha bhaya atha khalv',
        'namo tassa bhagavato arahato sammāsambuddhassa',
      ];
      for (const s of samples) {
        const out1 = sktTr.iastToSiddham(s);
        const out2 = coreTr.iastToSiddhamUnicode(s);
        assert.ok(NOTO_SANS_SIDDHAM_VALID_RE.test(out1), `iastToSiddham failed corner glyph "${s}" -> "${out1}"`);
        assert.ok(NOTO_SANS_SIDDHAM_VALID_RE.test(out2), `iastToSiddhamUnicode failed corner glyph "${s}" -> "${out2}"`);
      }
      // Verify Candrabindu emits Siddham Candrabindu U+115BC (𑖼), never raw Latin U+0310
      const cb = sktTr.iastToSiddham('hūm\u0310');
      assert.ok(cb.includes('\u{115BC}'), `Expected Siddham Candrabindu U+115BC for hūm\\u0310, got ${cb}`);
      assert.ok(!cb.includes('\u0310'), 'Raw combining U+0310 tofu leaked into Siddhaṃ output');
    },
  },
  {
    id: 'T2-SID-03',
    tier: 2,
    category: 'B2',
    features: ['F18', 'F26'],
    baseline: true,
    title: 'Every non-empty verse.siddhamOriginal across ALL shards strictly matches NOTO_SANS_SIDDHAM_VALID_RE',
    async run(ctx) {
      const entries = await ctx.loadAllEntryShards();
      const failures = [];
      let checked = 0;
      for (const e of entries) {
        for (const v of e.verses || []) {
          if (!v.siddhamOriginal) continue;
          checked++;
          if (!NOTO_SANS_SIDDHAM_VALID_RE.test(v.siddhamOriginal)) {
            failures.push(`${e.id}/${v.id}: invalid siddhamOriginal ${v.siddhamOriginal.slice(0, 40)}`);
          }
        }
      }
      assert.ok(checked >= 100, `Expected >= 100 siddhamOriginal witnesses audited, got ${checked}`);
      assert.deepEqual(failures.slice(0, 15), [], `Invalid siddhamOriginal:\n${failures.slice(0, 15).join('\n')}`);
    },
  },
  {
    id: 'T2-SID-04',
    tier: 2,
    category: 'B2',
    features: ['F17', 'F24'],
    baseline: true,
    title: 'NFD vs NFC diacritic parity across BOTH Siddhaṃ transliteration engines',
    async run(ctx) {
      const sktTr = await ctx.loadEngineModule('src/core/sanskrit/transliterator.ts');
      const coreTr = await ctx.loadEngineModule('src/core/transliterator.ts');
      for (const s of ['oṃ maṇi padme hūṃ', 'āryāvalokiteśvarāya', 'karaṇīyamatthakusalena']) {
        const nfc = s.normalize('NFC');
        const nfd = s.normalize('NFD');
        const a1 = sktTr.iastToSiddham(nfc);
        const b1 = sktTr.iastToSiddham(nfd);
        const a2 = coreTr.iastToSiddhamUnicode(nfc);
        const b2 = coreTr.iastToSiddhamUnicode(nfd);
        assert.equal(b1, a1, `iastToSiddham NFD!=NFC for "${s}"`);
        assert.equal(b2, a2, `iastToSiddhamUnicode NFD!=NFC for "${s}"`);
        assert.ok(NOTO_SANS_SIDDHAM_VALID_RE.test(a1));
        assert.ok(NOTO_SANS_SIDDHAM_VALID_RE.test(a2));
      }
    },
  },
  {
    id: 'T2-SID-05',
    tier: 2,
    category: 'B2',
    features: ['F1', 'F3', 'F5', 'F8'],
    baseline: true,
    title: 'Non-redundancy proof: VALID_IAST_VERSE_RE rejects upstream corrupt tokens silently dropped by iastToSiddham',
    async run(ctx) {
      const sktTr = await ctx.loadEngineModule('src/core/sanskrit/transliterator.ts');
      const corruptSamples = ['oṃ bhṛ&', 'bodʰi', '±P°p°', 's̱ g̱ ṭ́ ḏ'];
      for (const raw of corruptSamples) {
        assert.equal(VALID_IAST_VERSE_RE.test(raw), false, `VALID_IAST_VERSE_RE MUST reject corrupt token: ${raw}`);
        assert.equal(TIER5_CORRUPT_GLYPH_RE.test(raw), true, `TIER5_CORRUPT_GLYPH_RE MUST flag corrupt token: ${raw}`);
        // Confirm why dual check matters: iastToSiddham never throws on them
        assert.equal(typeof sktTr.iastToSiddham(raw), 'string');
      }
    },
  },

  // =========================================================================
  // CATEGORY B3 — Unicode Hygiene: Zero PUA, Surrogates, BMP Compat, Gaiji & Markup (5 Tests)
  // =========================================================================
  {
    id: 'T2-UNI-01',
    tier: 2,
    category: 'B3',
    features: ['F22', 'F23', 'F26'],
    baseline: true,
    title: 'Recursive Unicode sweep across ALL compiled corpus shards asserts zero PUA & zero lone surrogates',
    async run(ctx) {
      const entries = await ctx.loadAllEntryShards();
      const failures = [];
      for (const e of entries) {
        scanAllStrings(
          e,
          (val, p) => {
            if (PUA_RE.test(val)) failures.push(`PUA at ${p}`);
            if (LONE_SURROGATE_RE.test(val)) failures.push(`Lone surrogate at ${p}`);
            return failures.length < 15;
          },
          e.id || '$'
        );
        if (failures.length >= 15) break;
      }
      assert.deepEqual(failures, [], `PUA/surrogate violations in compiled corpus shards:\n${failures.join('\n')}`);
    },
  },
  {
    id: 'T2-UNI-02',
    tier: 2,
    category: 'B3',
    features: ['F1', 'F7', 'F13', 'F16', 'F18', 'F23'],
    baseline: false,
    title: 'Raw text scan of public/data/tier5/*.json & src/data/generated/{tier5*,category5*}.ts: zero PUA/lone surrogates',
    async run(ctx) {
      const jsonFiles = ctx.walkFiles('public/data/tier5', (rel) => rel.endsWith('.json'));
      const tsFiles = ctx.walkFiles('src/data/generated', (rel) => /(?:tier5|category5).*\.ts$/i.test(rel));
      assert.ok(jsonFiles.length >= 14, `Expected >= 14 public/data/tier5/*.json files, got ${jsonFiles.length}`);
      assert.ok(tsFiles.length >= 5, `Expected >= 5 generated tier5/category5 .ts files, got ${tsFiles.length}`);

      const failures = [];
      for (const rel of [...jsonFiles, ...tsFiles]) {
        const raw = ctx.readText(rel);
        if (LONE_SURROGATE_RE.test(raw)) failures.push(`${rel}: lone UTF-16 surrogate`);
        if (PUA_RE.test(raw)) failures.push(`${rel}: PUA character`);
      }
      assert.deepEqual(failures, [], `Unicode corruption in Tier 5 artifacts:\n${failures.join('\n')}`);
    },
  },
  {
    id: 'T2-UNI-03',
    tier: 2,
    category: 'B3',
    features: ['F12', 'F18', 'F26'],
    baseline: true,
    title: 'Zero BMP CJK Compatibility Ideographs (U+F900–U+FAFF) across titleZh, classicalTranslitZh & metadata',
    async run(ctx) {
      const entries = await ctx.loadAllEntryShards();
      const failures = [];
      const derivedCandidates = [];
      for (const e of entries) {
        if (isTier5OrCat5Entry(e)) {
          scanAllStrings(
            e,
            (val, p) => {
              if (BMP_COMPAT_RE.test(val)) {
                failures.push(`${p}: BMP compat char`);
              }
              return failures.length < 15;
            },
            e.id || '$'
          );
        } else {
          for (const field of [
            'titleZh',
            'sutraSourceZh',
            'meritsAndSummaryZh',
            'deityZh',
            'translatorZh',
            'recitationTipsZh',
            'notes',
          ]) {
            if (BMP_COMPAT_RE.test(e[field] || '')) {
              failures.push(`${e.id}.${field}: BMP compat char`);
            }
          }
        }
        for (const v of e.verses || []) {
          const rawCl = v.classicalTranslitZh || '';
          if (rawCl.trim().length > 0 && !rawCl.startsWith('【GRETIL')) {
            if (BMP_COMPAT_RE.test(rawCl)) {
              failures.push(`${e.id}/${v.id}.classicalTranslitZh: BMP compat char`);
            }
          } else if (v.iast) {
            derivedCandidates.push([e.id, v]);
          }
          if (BMP_COMPAT_RE.test(v.meaningZh || '')) {
            failures.push(`${e.id}/${v.id}.meaningZh: BMP compat char`);
          }
        }
        if (failures.length >= 15) break;
      }
      for (const [eid, v] of sampleDeterministically(derivedCandidates, 200)) {
        const eff = await ctx.resolveEffectiveVerseFieldsCached(v);
        if (BMP_COMPAT_RE.test(eff.classicalTranslitZh || '')) {
          failures.push(`${eid}/${v.id}.derivedClassicalTranslitZh: BMP compat char`);
        }
      }
      assert.deepEqual(failures, [], `BMP compatibility ideographs leaked:\n${failures.join('\n')}`);
    },
  },
  {
    id: 'T2-UNI-04',
    tier: 2,
    category: 'B3',
    features: ['F12', 'F18', 'F23'],
    baseline: true,
    title: 'Zero unresolved CBETA/Siddhaṃ/Rañjanā gaiji (#CB/#SD/#RJ) across all compiled entries',
    async run(ctx) {
      const entries = await ctx.loadAllEntryShards();
      const failures = [];
      const derivedCandidates = [];
      for (const e of entries) {
        if (UNRESOLVED_GAIJI_RE.test(e.titleZh || '')) failures.push(`${e.id}.titleZh`);
        if (UNRESOLVED_GAIJI_RE.test(e.provenance?.rawSnippet || '')) failures.push(`${e.id}.provenance.rawSnippet`);
        for (const v of e.verses || []) {
          const rawCl = v.classicalTranslitZh || '';
          if (rawCl.trim().length > 0 && !rawCl.startsWith('【GRETIL')) {
            if (UNRESOLVED_GAIJI_RE.test(rawCl)) failures.push(`${e.id}/${v.id}.classicalTranslitZh`);
          } else if (v.iast) {
            derivedCandidates.push([e.id, v]);
          }
          if (UNRESOLVED_GAIJI_RE.test(v.iast || '')) failures.push(`${e.id}/${v.id}.iast`);
        }
        if (failures.length >= 15) break;
      }
      for (const [eid, v] of sampleDeterministically(derivedCandidates, 200)) {
        const eff = await ctx.resolveEffectiveVerseFieldsCached(v);
        if (UNRESOLVED_GAIJI_RE.test(eff.classicalTranslitZh || '')) {
          failures.push(`${eid}/${v.id}.derivedClassicalTranslitZh`);
        }
      }
      assert.deepEqual(failures, [], `Unresolved gaiji tags leaked:\n${failures.join('\n')}`);
    },
  },
  {
    id: 'T2-UNI-05',
    tier: 2,
    category: 'B3',
    features: ['F1', 'F2', 'F3', 'F6', 'F7', 'F8', 'F10', 'F11', 'F12', 'F13', 'F14', 'F15', 'F16', 'F17', 'F18', 'F19', 'F20', 'F21'],
    baseline: false,
    title: 'Zero raw HTML tags, soft-hyphens (U+00AD), or BOM (U+FEFF) across all Tier 5 & Cat V records',
    async run(ctx) {
      const entries = await ctx.loadAllEntryShards();
      const t5Entries = entries.filter(isTier5OrCat5Entry);
      assert.ok(t5Entries.length >= 200, `Expected >= 200 Tier 5 & Cat V entries, got ${t5Entries.length}`);
      const failures = [];
      const checkStr = (val, label) => {
        if (!val) return;
        if (RAW_HTML_TAG_RE.test(val)) failures.push(`${label}: raw HTML tag`);
        if (val.includes('\u00AD')) failures.push(`${label}: soft hyphen U+00AD`);
        if (val.includes('\uFEFF')) failures.push(`${label}: BOM U+FEFF`);
      };
      for (const e of t5Entries) {
        checkStr(e.titleZh, `${e.id}.titleZh`);
        checkStr(e.titleSanskritIast, `${e.id}.titleSanskritIast`);
        for (const v of e.verses || []) {
          checkStr(v.iast, `${e.id}/${v.id}.iast`);
          checkStr(v.classicalTranslitZh, `${e.id}/${v.id}.classicalTranslitZh`);
          checkStr(v.meaningZh, `${e.id}/${v.id}.meaningZh`);
          checkStr(v.meaningEn, `${e.id}/${v.id}.meaningEn`);
        }
        if (failures.length >= 15) break;
      }
      assert.deepEqual(failures, [], `Markup/BOM/soft-hyphen leaks in Tier 5 & Cat V:\n${failures.join('\n')}`);
    },
  },

  // =========================================================================
  // CATEGORY B4 — Zero Fabricated Sanskrit & Strict Provenance Boundaries (6 Tests)
  // =========================================================================
  {
    id: 'T2-PROV-01',
    tier: 2,
    category: 'B4',
    features: ['F1', 'F2', 'F3', 'F4', 'F5', 'F6', 'F7', 'F8', 'F9', 'F10', 'F11', 'F12', 'F13', 'F14', 'F15', 'F16', 'F17', 'F18', 'F19', 'F20', 'F21'],
    baseline: false,
    title: 'Every Tier 5 & Cat V verse.id matches /^db\\d+-/ with explicit valid verse.fieldSources',
    async run(ctx) {
      const entries = await ctx.loadAllEntryShards();
      const t5Entries = entries.filter(isTier5OrCat5Entry);
      assert.ok(t5Entries.length >= 200, `Expected >= 200 Tier 5 & Cat V entries, got ${t5Entries.length}`);
      const failures = [];
      let verseCount = 0;
      for (const e of t5Entries) {
        for (const v of e.verses || []) {
          verseCount++;
          if (!/^db\d+-/.test(String(v.id || ''))) {
            failures.push(`${e.id}/${v.id}: verse.id does not match /^db\\d+-/ (bypasses fieldProvenance.ts:1235!)`);
          }
          if (!v.fieldSources || typeof v.fieldSources !== 'object' || Object.keys(v.fieldSources).length === 0) {
            failures.push(`${e.id}/${v.id}: missing explicit fieldSources`);
          } else {
            for (const [k, origin] of Object.entries(v.fieldSources)) {
              if (!VALID_FIELD_ORIGINS.has(origin)) {
                failures.push(`${e.id}/${v.id}.fieldSources.${k}: invalid origin "${origin}"`);
              }
            }
            if (typeof v.iast === 'string' && v.iast.trim().length > 0 && !VALID_FIELD_ORIGINS.has(v.fieldSources.iast)) {
              failures.push(`${e.id}/${v.id}.fieldSources.iast: missing/invalid origin "${v.fieldSources.iast}" for non-empty verse.iast`);
            }
            if (
              typeof v.classicalTranslitZh === 'string' &&
              v.classicalTranslitZh.trim().length > 0 &&
              !v.classicalTranslitZh.startsWith('【GRETIL') &&
              !VALID_FIELD_ORIGINS.has(v.fieldSources.classicalTranslitZh)
            ) {
              failures.push(
                `${e.id}/${v.id}.fieldSources.classicalTranslitZh: missing/invalid origin "${v.fieldSources.classicalTranslitZh}" for non-empty classicalTranslitZh`
              );
            }
          }
          if (failures.length >= 15) break;
        }
        if (failures.length >= 15) break;
      }
      assert.ok(verseCount >= 200, `Expected >= 200 Tier 5 & Cat V verses audited, got ${verseCount}`);
      assert.deepEqual(failures, [], `Strict verse provenance violations:\n${failures.join('\n')}`);
    },
  },
  {
    id: 'T2-PROV-02',
    tier: 2,
    category: 'B4',
    features: ['F12', 'F18'],
    baseline: false,
    title: 'CJK-only entries (DB25 Koryŏ & Cat V DB13 Kanripo) never fabricate verse.iast and mark classicalTranslitZh db-original',
    async run(ctx) {
      const entries = await ctx.loadAllEntryShards();
      const provMod = await ctx.loadEngineModule('src/core/provenance/fieldProvenance.ts');
      const db25 = entries.filter((e) => e.provenance?.databaseId === 'db25_koryo_tripitaka');
      const cat5Db13 = entries.filter((e) => e.id.startsWith('cat5-db13-'));
      assert.ok(db25.length >= 50, `Expected >= 50 DB25 Koryŏ entries, got ${db25.length}`);
      assert.ok(cat5Db13.length >= 50, `Expected >= 50 Cat V DB13 Kanripo entries, got ${cat5Db13.length}`);

      const failures = [];
      for (const e of [...db25, ...cat5Db13]) {
        if (provMod.hasEntryCompleteOriginalSanskrit(e)) {
          failures.push(`${e.id}: CJK-only entry falsely claims original Sanskrit`);
        }
        for (const v of e.verses || []) {
          if (v.iast && v.iast.trim().length > 0) {
            failures.push(`${e.id}/${v.id}: fabricated verse.iast on CJK-only entry`);
          }
          if (v.classicalTranslitZh && v.classicalTranslitZh.trim().length > 0) {
            if (v.fieldSources?.classicalTranslitZh !== 'db-original') {
              failures.push(`${e.id}/${v.id}: classicalTranslitZh must be db-original`);
            }
          }
        }
        if ((e.verses || []).some((v) => v.classicalTranslitZh && v.classicalTranslitZh.trim().length > 0)) {
          if (!provMod.isClassicalChineseOnlyEntry(e)) {
            failures.push(`${e.id}: expected isClassicalChineseOnlyEntry === true`);
          }
        }
        if (failures.length >= 15) break;
      }
      assert.deepEqual(failures, [], `CJK-only provenance violations:\n${failures.join('\n')}`);
    },
  },
  {
    id: 'T2-PROV-03',
    tier: 2,
    category: 'B4',
    features: ['F7', 'F9', 'F10', 'F11', 'F20'],
    baseline: false,
    title: 'Japanese catalog / SAT Zuzō / IIIF-only records (DB23 Zuzō/INBUDS, DB24, untranscribed MS 0200) emit zero fabricated iast',
    async run(ctx) {
      const entries = await ctx.loadAllEntryShards();
      const provMod = await ctx.loadEngineModule('src/core/provenance/fieldProvenance.ts');
      const db24 = entries.filter((e) => e.provenance?.databaseId === 'db24_jp_iiif_manuscripts');
      const db23Catalog = entries.filter(
        (e) =>
          e.provenance?.databaseId === 'db23_sat_iconography_hbg' &&
          !/(?:^|-)hbg(?:-|$)|hobogirin|hōbōgirin|hobotei/i.test(e.id)
      );
      assert.ok(db24.length >= 20, `Expected >= 20 DB24 Japanese IIIF entries, got ${db24.length}`);
      assert.ok(db23Catalog.length >= 5, `Expected >= 5 DB23 SAT Zuzō / INBUDS entries, got ${db23Catalog.length}`);

      const failures = [];
      for (const e of [...db24, ...db23Catalog]) {
        if (provMod.hasEntryCompleteOriginalSanskrit(e)) {
          failures.push(`${e.id}: Japanese catalog/IIIF entry falsely claims original Sanskrit`);
        }
        for (const v of e.verses || []) {
          if (v.iast && v.iast.trim().length > 0) {
            failures.push(`${e.id}/${v.id}: fabricated verse.iast on catalog/IIIF entry`);
          }
        }
        if (failures.length >= 15) break;
      }
      assert.deepEqual(failures, [], `Japanese catalog/IIIF fabricated Sanskrit violations:\n${failures.join('\n')}`);
    },
  },
  {
    id: 'T2-PROV-04',
    tier: 2,
    category: 'B4',
    features: ['F13', 'F14'],
    baseline: false,
    title: 'Old Tibetan (DB27) & OCR witnesses (DB26 P000806) never claim original Sanskrit or leak OCR glyphs',
    async run(ctx) {
      const entries = await ctx.loadAllEntryShards();
      const provMod = await ctx.loadEngineModule('src/core/provenance/fieldProvenance.ts');
      const db27 = entries.filter((e) => e.provenance?.databaseId === 'db27_otdo_dunhuang');
      const db26 = entries.filter((e) => e.provenance?.databaseId === 'db26_bdrc_openpecha');
      assert.ok(db27.length >= 10, `Expected >= 10 DB27 OTDO entries, got ${db27.length}`);
      assert.ok(db26.length >= 20, `Expected >= 20 DB26 BDRC/OpenPecha entries, got ${db26.length}`);

      const failures = [];
      for (const e of db27) {
        if (provMod.hasEntryCompleteOriginalSanskrit(e)) {
          failures.push(`${e.id}: Old Tibetan OTDO witness falsely claims original Classical Sanskrit`);
        }
        for (const v of e.verses || []) {
          if (v.iast && v.iast.trim().length > 0) {
            failures.push(`${e.id}/${v.id}: fabricated verse.iast on Old Tibetan witness`);
          }
        }
      }
      for (const e of db26) {
        const isOcr = /P000806|ocr/i.test(JSON.stringify(e.provenance || {}) + e.id);
        for (const v of e.verses || []) {
          if (v.iast && (/[%]|བཛཔ/.test(v.iast) || (isOcr && v.fieldSources?.iast === 'db-original'))) {
            failures.push(`${e.id}/${v.id}: OCR witness claimed db-original iast or leaked OCR glyph`);
          }
        }
      }
      assert.deepEqual(failures.slice(0, 15), [], `Tibetan/OCR provenance violations:\n${failures.slice(0, 15).join('\n')}`);
    },
  },
  {
    id: 'T2-PROV-05',
    tier: 2,
    category: 'B4',
    features: ['F5'],
    baseline: false,
    title: 'Gāndhārī pgd-only witnesses (DB21) keep pgd diacritics isolated and never claim Classical Sanskrit db-original',
    async run(ctx) {
      const entries = await ctx.loadAllEntryShards();
      const db21 = entries.filter((e) => e.provenance?.databaseId === 'db21_gandhari');
      assert.ok(db21.length >= 5, `Expected >= 5 DB21 Gandhari entries, got ${db21.length}`);
      const failures = [];
      for (const e of db21) {
        for (const v of e.verses || []) {
          if (v.iast && /[\u0331\u0301]|s̱|g̱|ṭ́|ḏ/.test(v.iast)) {
            failures.push(`${e.id}/${v.id}: pgd diacritic leaked into verse.iast`);
          }
          if (v.fieldSources?.siddham === 'db-original' || v.fieldSources?.devanagari === 'db-original') {
            failures.push(`${e.id}/${v.id}: Gāndhārī witness falsely claims Siddhaṃ/Devanāgarī db-original`);
          }
        }
      }
      assert.deepEqual(failures, [], `Gāndhārī script-isolation violations:\n${failures.join('\n')}`);
    },
  },
  {
    id: 'T2-PROV-06',
    tier: 2,
    category: 'B4',
    features: ['F22', 'F26'],
    baseline: true,
    title: 'Mixed-origin lossless segment identity across ALL shards via resolveVerseMixedSegments()',
    async run(ctx) {
      const entries = await ctx.loadAllEntryShards();
      const provMod = await ctx.loadEngineModule('src/core/provenance/fieldProvenance.ts');
      let mixedVerified = 0;
      const failures = [];
      for (const e of entries) {
        for (const v of e.verses || []) {
          const iastMixed = provMod.resolveVerseFieldOrigin(v, 'iast') === 'mixed';
          const sidMixed = provMod.resolveVerseFieldOrigin(v, 'siddham') === 'mixed';
          if (!iastMixed && !sidMixed) continue;
          const eff = await ctx.resolveEffectiveVerseFieldsCached(v);
          if (eff.iastOrigin === 'mixed') {
            const segs = provMod.resolveVerseMixedSegments(v, 'iast', false);
            const joined = segs.map((s) => s.text).join('');
            const hasOrig = segs.some((s) => s.origin === 'db-original');
            const hasDer = segs.some((s) => s.origin === 'derived-reference');
            if (joined !== eff.iastText || !hasOrig || !hasDer) {
              failures.push(`${e.id}/${v.id}: iast mixed segments mismatch`);
            }
            mixedVerified++;
          }
          if (eff.siddhamOrigin === 'mixed') {
            const segs = provMod.resolveVerseMixedSegments(v, 'siddham', false);
            const joined = segs.map((s) => s.text).join('');
            const hasOrig = segs.some((s) => s.origin === 'db-original');
            const hasDer = segs.some((s) => s.origin === 'derived-reference');
            if (joined !== eff.siddhamText || !hasOrig || !hasDer) {
              failures.push(`${e.id}/${v.id}: siddham mixed segments mismatch`);
            }
            mixedVerified++;
          }
          if (failures.length >= 15) break;
        }
        if (failures.length >= 15) break;
      }
      assert.ok(mixedVerified >= 500, `Expected >= 500 mixed-origin verses verified, got ${mixedVerified}`);
      assert.deepEqual(failures, [], `Mixed-segment lossless violations:\n${failures.join('\n')}`);
    },
  },

  // =========================================================================
  // CATEGORY B5 — Linguistic Contamination, Fanqie & Placeholder Barriers (6 Tests)
  // =========================================================================
  {
    id: 'T2-LEAK-01',
    tier: 2,
    category: 'B5',
    features: ['F13', 'F14', 'F15', 'F21'],
    baseline: true,
    title: 'Zero Tibetan EWTS transliteration leaks across ALL verse.iast in ALL compiled shards',
    async run(ctx) {
      const entries = await ctx.loadAllEntryShards();
      const failures = [];
      for (const e of entries) {
        for (const v of e.verses || []) {
          if (!v.iast) continue;
          if (TIBETAN_EWTS_LEAK_RE.test(v.iast)) {
            failures.push(`${e.id}/${v.id}: EWTS leak in ${JSON.stringify(v.iast.slice(0, 72))}`);
            if (failures.length >= 15) break;
          }
        }
        if (failures.length >= 15) break;
      }
      assert.deepEqual(failures, [], `Tibetan EWTS leaks detected:\n${failures.join('\n')}`);
    },
  },
  {
    id: 'T2-LEAK-02',
    tier: 2,
    category: 'B5',
    features: ['F1', 'F2', 'F3', 'F6', 'F15', 'F16', 'F19'],
    baseline: true,
    title: 'Zero English / German prose leaks across ALL verse.iast in ALL compiled shards',
    async run(ctx) {
      const entries = await ctx.loadAllEntryShards();
      const failures = [];
      for (const e of entries) {
        for (const v of e.verses || []) {
          if (!v.iast) continue;
          if (ENGLISH_GERMAN_LEAK_RE.test(v.iast)) {
            failures.push(`${e.id}/${v.id}: prose leak in ${JSON.stringify(v.iast.slice(0, 72))}`);
            if (failures.length >= 15) break;
          }
        }
        if (failures.length >= 15) break;
      }
      assert.deepEqual(failures, [], `English/German prose leaks detected:\n${failures.join('\n')}`);
    },
  },
  {
    id: 'T2-LEAK-03',
    tier: 2,
    category: 'B5',
    features: ['F1', 'F3', 'F6', 'F16', 'F19', 'F20'],
    baseline: true,
    title: 'Zero encoding/siglum, boilerplate/URL/JS, or banned generic fallback mantras in ALL verse.iast',
    async run(ctx) {
      const entries = await ctx.loadAllEntryShards();
      const failures = [];
      for (const e of entries) {
        for (const v of e.verses || []) {
          if (!v.iast) continue;
          if (ENCODING_SIGLUM_LEAK_RE.test(v.iast)) {
            failures.push(`${e.id}/${v.id}: siglum leak in ${JSON.stringify(v.iast.slice(0, 72))}`);
          } else if (BOILERPLATE_URL_JS_RE.test(v.iast)) {
            failures.push(`${e.id}/${v.id}: boilerplate/URL/JS leak in ${JSON.stringify(v.iast.slice(0, 72))}`);
          } else if (BANNED_GENERIC_FALLBACK_RE.test(v.iast)) {
            failures.push(`${e.id}/${v.id}: banned generic fallback in ${JSON.stringify(v.iast.slice(0, 72))}`);
          }
          if (failures.length >= 15) break;
        }
        if (failures.length >= 15) break;
      }
      assert.deepEqual(failures, [], `Contamination leaks detected:\n${failures.join('\n')}`);
    },
  },
  {
    id: 'T2-LEAK-04',
    tier: 2,
    category: 'B5',
    features: ['F12', 'F18'],
    baseline: true,
    title: 'Zero simplified/traditional fanqie & tone parenthetical leaks in ALL classicalTranslitZh',
    async run(ctx) {
      const entries = await ctx.loadAllEntryShards();
      const failures = [];
      const derivedCandidates = [];
      for (const e of entries) {
        for (const v of e.verses || []) {
          const rawCl = v.classicalTranslitZh || '';
          if (rawCl.trim().length > 0 && !rawCl.startsWith('【GRETIL')) {
            if (FANQIE_TONE_LEAK_RE.test(rawCl)) {
              failures.push(`${e.id}/${v.id}: fanqie leak in ${JSON.stringify(rawCl.slice(0, 60))}`);
              if (failures.length >= 15) break;
            }
          } else if (v.iast) {
            derivedCandidates.push([e.id, v]);
          }
        }
        if (failures.length >= 15) break;
      }
      for (const [eid, v] of sampleDeterministically(derivedCandidates, 200)) {
        const eff = await ctx.resolveEffectiveVerseFieldsCached(v);
        if (FANQIE_TONE_LEAK_RE.test(eff.classicalTranslitZh || '')) {
          failures.push(`${eid}/${v.id}: fanqie leak in derived classicalTranslitZh`);
        }
      }
      assert.deepEqual(failures, [], `Fanqie/tone leaks detected:\n${failures.join('\n')}`);
    },
  },
  {
    id: 'T2-LEAK-05',
    tier: 2,
    category: 'B5',
    features: ['F4', 'F15', 'F17', 'F26'],
    baseline: true,
    title: 'Zero provenance-only placeholder verse translations (meaningZh & meaningEn) across ALL shards',
    async run(ctx) {
      const entries = await ctx.loadAllEntryShards();
      const lexMod = await ctx.loadEngineModule('src/core/sanskrit/sanskritLexicon.ts');
      const failures = [];
      for (const e of entries) {
        for (const v of e.verses || []) {
          const eff = lexMod.resolveEffectiveVerseMeaning(v);
          if (!eff.meaningZh || eff.meaningZh.trim().length === 0) {
            failures.push(`${e.id}/${v.id}: empty effective meaningZh`);
          }
          if (lexMod.isProvenancePlaceholderMeaning(v.meaningZh || '') || TIER5_PROVENANCE_PLACEHOLDER_RE.test(v.meaningZh || '') || (v.meaningZh || '').includes('契入本尊三昧总持')) {
            failures.push(`${e.id}/${v.id}: placeholder meaningZh=${JSON.stringify(v.meaningZh)}`);
          }
          if (lexMod.isProvenancePlaceholderMeaning(v.meaningEn || '') || TIER5_PROVENANCE_PLACEHOLDER_RE.test(v.meaningEn || '')) {
            failures.push(`${e.id}/${v.id}: placeholder meaningEn=${JSON.stringify(v.meaningEn)}`);
          }
          if (failures.length >= 15) break;
        }
        if (failures.length >= 15) break;
      }
      assert.deepEqual(failures, [], `Placeholder verse meanings detected:\n${failures.join('\n')}`);
    },
  },
  {
    id: 'T2-LEAK-06',
    tier: 2,
    category: 'B5',
    features: ['F4', 'F17', 'F26'],
    baseline: true,
    title: 'Hydrated WordGloss audit (100% curated + Tier 5/Cat V + sampled DB1–16): non-empty & zero banned placeholders',
    async run(ctx) {
      const rawEntries = await ctx.loadAllEntryShards();
      const { attachLazyWordsToEntries } = await ctx.loadEngineModule('src/data/firstScreenCorpus.ts');
      const curated = rawEntries.filter((e) => !e.provenance?.databaseId || e.provenance.databaseId === 'curated_core');
      const tier5Cat5 = rawEntries.filter(isTier5OrCat5Entry);
      const otherEntries = rawEntries.filter((e) => e.provenance?.databaseId && !isTier5OrCat5Entry(e));
      const otherSample = sampleDeterministically(otherEntries, 150);

      // Audit 100% of verses for ALL curated & Tier 5/Cat V entries (no .slice(0, 3) truncation!)
      const auditSet = attachLazyWordsToEntries([
        ...[...curated, ...tier5Cat5].map((e) => ({
          ...e,
          verses: Array.isArray(e.verses) ? e.verses.map((v) => ({ ...v })) : [],
        })),
        ...otherSample.map((e) => ({
          ...e,
          verses: Array.isArray(e.verses) ? e.verses.slice(0, 3).map((v) => ({ ...v })) : [],
        })),
      ]);

      const failures = [];
      const seenIast = new Set();
      let versesChecked = 0;

      // Also sweep ALL own pre-baked v.words arrays across remaining DB1–DB16 entries (zero lazy cost)
      for (const e of otherEntries) {
        for (const v of e.verses || []) {
          const ownDesc = Object.getOwnPropertyDescriptor(v, 'words');
          if (!ownDesc || !Array.isArray(ownDesc.value) || ownDesc.value.length === 0) continue;
          for (const w of ownDesc.value) {
            const m = String(w?.meaningZh || '').trim();
            if (!m || m.includes('契入本尊三昧总持') || m === '梵音詞節') {
              failures.push(`${e.id}/${v.id} word "${w?.iast}": banned/empty pre-baked gloss "${m}"`);
              break;
            }
          }
          if (failures.length >= 15) break;
        }
        if (failures.length >= 15) break;
      }

      for (const e of auditSet) {
        if (failures.length >= 15) break;
        for (const v of e.verses || []) {
          const ownWordsDesc = Object.getOwnPropertyDescriptor(v, 'words');
          const hasOwnWords = Boolean(ownWordsDesc && Array.isArray(ownWordsDesc.value));
          const hasIast = typeof v.iast === 'string' && v.iast.trim().length > 0;
          if (!hasOwnWords && !hasIast) continue;

          // Always audit explicit own pre-baked v.words BEFORE seenIast dedup!
          if (!hasOwnWords) {
            if (seenIast.has(v.iast)) continue;
            seenIast.add(v.iast);
          }
          versesChecked++;
          const words = hasOwnWords ? ownWordsDesc.value : (v.words || []);
          if (hasIast && words.length === 0) {
            failures.push(`${e.id}/${v.id}: empty words array for non-empty iast`);
            continue;
          }
          for (const w of words) {
            const m = String(w?.meaningZh || '').trim();
            if (!m || m.includes('契入本尊三昧总持') || m === '梵音詞節') {
              failures.push(`${e.id}/${v.id} word "${w?.iast}": banned/empty gloss "${m}"`);
              break;
            }
          }
          if (failures.length >= 15) break;
        }
      }
      assert.ok(versesChecked >= 200, `Expected >= 200 hydrated/pre-baked verses audited, got ${versesChecked}`);
      assert.deepEqual(failures, [], `Banned/empty WordGloss detected:\n${failures.join('\n')}`);
    },
  },

  // =========================================================================
  // CATEGORY B6 — Query, Input & Prototype-Safe Invalid-ID Boundaries (7 Tests)
  // =========================================================================
  {
    id: 'T2-QRY-01',
    tier: 2,
    category: 'B6',
    features: ['F24'],
    baseline: true,
    title: 'Empty & whitespace-only inputs across search, transliterator & wiki-link APIs never throw',
    async run(ctx) {
      const entries = await ctx.loadAllEntryShards();
      const searchMod = await ctx.loadEngineModule('src/core/search/searchEngine.ts');
      const sktTr = await ctx.loadEngineModule('src/core/sanskrit/transliterator.ts');
      const coreTr = await ctx.loadEngineModule('src/core/transliterator.ts');
      const wikiMod = await ctx.loadEngineModule('src/core/links/mantraWikiLinkEngine.ts');

      for (const q of ['', '   \t\n  ']) {
        const res = searchMod.searchAllByDatabase(entries, [], q);
        assert.equal(res.totalCount, 0, `Expected 0 hits for empty query ${JSON.stringify(q)}`);
        assert.equal(
          searchMod.filterDharanis(entries, {
            query: q,
            scope: 'all',
            categoryId: 'all',
            onlyBookmarked: false,
            bookmarkedIds: new Set(),
            sourceFilter: 'all',
          }).length,
          entries.length
        );
        assert.equal(searchMod.normalizeSearchText(q).trim(), '');
        assert.equal(sktTr.iastToSiddham(q), '');
        assert.equal(coreTr.iastToSiddhamUnicode(q), '');
        assert.equal(sktTr.iastToDevanagari(q), '');
        assert.deepEqual(
          wikiMod.findSanskritLinksForParagraph({ sourceCbetaId: '', sourceTitle: '', paragraphText: q, allEntries: entries }),
          []
        );
        assert.ok(
          Array.isArray(
            wikiMod.findSanskritLinksForParagraph({ sourceCbetaId: 'T20n1060', sourceTitle: '', paragraphText: q, allEntries: entries })
          )
        );
      }
    },
  },
  {
    id: 'T2-QRY-02',
    tier: 2,
    category: 'B6',
    features: ['F24'],
    baseline: true,
    title: 'Pathological 2,160-char query executes across public APIs in < 1000 ms (zero ReDoS)',
    async run(ctx) {
      const entries = await ctx.loadAllEntryShards();
      const searchMod = await ctx.loadEngineModule('src/core/search/searchEngine.ts');
      const sktTr = await ctx.loadEngineModule('src/core/sanskrit/transliterator.ts');
      const coreTr = await ctx.loadEngineModule('src/core/transliterator.ts');
      const wikiMod = await ctx.loadEngineModule('src/core/links/mantraWikiLinkEngine.ts');

      // Warm up one-time search-doc & Sanskrit 4-gram link index caches so timer strictly measures ReDoS query latency
      searchMod.searchAllByDatabase(entries, [], 'oṃ');
      wikiMod.findSanskritLinksForParagraph({
        sourceCbetaId: 'T20n1060',
        sourceTitle: 'warmup',
        paragraphText: '唵 娑婆訶',
        allEntries: entries,
      });

      const huge = 'oṃ maṇi padme hūṃ '.repeat(120);
      assert.equal(huge.length, 2160);
      const cpu0 = process.cpuUsage();
      searchMod.searchAllByDatabase(entries, [], huge);
      searchMod.filterDharanis(entries, {
        query: huge,
        scope: 'all',
        categoryId: 'all',
        onlyBookmarked: false,
        bookmarkedIds: new Set(),
        sourceFilter: 'all',
      });
      searchMod.normalizeSearchText(huge);
      const sid1 = sktTr.iastToSiddham(huge);
      const sid2 = coreTr.iastToSiddhamUnicode(huge);
      wikiMod.findSanskritLinksForParagraph({
        sourceCbetaId: 'T20n1060',
        sourceTitle: 'test',
        paragraphText: huge,
        allEntries: entries,
      });
      const cpuDelta = process.cpuUsage(cpu0);
      const cpuMs = (cpuDelta.user + cpuDelta.system) / 1000;

      assert.ok(NOTO_SANS_SIDDHAM_VALID_RE.test(sid1), 'Huge input Siddhaṃ 1 invalid');
      assert.ok(NOTO_SANS_SIDDHAM_VALID_RE.test(sid2), 'Huge input Siddhaṃ 2 invalid');
      assert.ok(cpuMs < 1000, `Pathological 2,160-char query consumed ${cpuMs.toFixed(1)} ms CPU (>= 1000 ms ReDoS threshold)`);
    },
  },
  {
    id: 'T2-QRY-03',
    tier: 2,
    category: 'B6',
    features: ['F24'],
    baseline: true,
    title: 'Punctuation, regex metacharacters & XSS payloads never throw or match via unescaped regex wildcards',
    async run(ctx) {
      const entries = await ctx.loadAllEntryShards();
      const searchMod = await ctx.loadEngineModule('src/core/search/searchEngine.ts');
      const wikiMod = await ctx.loadEngineModule('src/core/links/mantraWikiLinkEngine.ts');

      for (const q of ['!!!???...|||---()[]{}', '.*+?^${}()|[]\\', '<script>alert(1)</script>']) {
        const res = searchMod.searchAllByDatabase(entries, [], q);
        assert.equal(res.totalCount, 0, `Unexpected search hit for pathological query ${q}: ${res.totalCount}`);
        assert.deepEqual(
          wikiMod.findSanskritLinksForParagraph({ sourceCbetaId: 'T00n0000', sourceTitle: '', paragraphText: q, allEntries: entries }),
          []
        );
      }
    },
  },
  {
    id: 'T2-QRY-04',
    tier: 2,
    category: 'B6',
    features: ['F24'],
    baseline: true,
    title: 'Mixed CJK+IAST+Tibetan+Siddhaṃ+NFD input safety & exact NFD/NFC normalizeSearchText invariance',
    async run(ctx) {
      const entries = await ctx.loadAllEntryShards();
      const searchMod = await ctx.loadEngineModule('src/core/search/searchEngine.ts');
      const sktTr = await ctx.loadEngineModule('src/core/sanskrit/transliterator.ts');
      const wikiMod = await ctx.loadEngineModule('src/core/links/mantraWikiLinkEngine.ts');

      const mixed = '大悲咒 oṃ ཨོཾ་མ་ཎི་པདྨེ་ཧཱུྃ 𑖌𑖽 ' + 'āryāvalokiteśvarāya'.normalize('NFD');
      const res = searchMod.searchAllByDatabase(entries, [], mixed);
      assert.equal(typeof res.totalCount, 'number');
      assert.equal(typeof sktTr.iastToSiddham(mixed), 'string');
      assert.ok(
        Array.isArray(
          wikiMod.findSanskritLinksForParagraph({ sourceCbetaId: 'T20n1060', sourceTitle: '', paragraphText: mixed, allEntries: entries })
        )
      );

      for (const term of ['dhāraṇī', 'sādhanamālā', 'uṣṇīṣavijayā']) {
        assert.equal(
          searchMod.normalizeSearchText(term.normalize('NFD')),
          searchMod.normalizeSearchText(term.normalize('NFC')),
          `NFD/NFC search normalization drift for ${term}`
        );
      }
    },
  },
  {
    id: 'T2-QRY-05A',
    tier: 2,
    category: 'B6',
    features: ['F22', 'F24'],
    baseline: true,
    title: 'Baseline invalid DB ID rejection & prototype-safe normalizeDatabaseGroupId',
    async run(ctx) {
      const reg = await ctx.loadTargetModule('src/data/unifiedCorpusRegistry.ts');
      const cat = await ctx.loadTargetModule('src/core/databases/databaseCatalog.ts');

      for (const bad of ['db99_invalid', '', '   ', 'db0_bad']) {
        assert.equal(reg.resolveDatabaseId(bad), null, `resolveDatabaseId(${JSON.stringify(bad)}) must be null`);
        assert.equal(reg.getDatabaseSummary(bad), null, `getDatabaseSummary(${JSON.stringify(bad)}) must be null`);
        assert.equal(cat.normalizeDatabaseGroupId(bad), null, `normalizeDatabaseGroupId(${JSON.stringify(bad)}) must be null`);
      }
      for (const protoKey of ['__proto__', 'constructor', 'toString', 'hasOwnProperty']) {
        assert.equal(cat.normalizeDatabaseGroupId(protoKey), null, `normalizeDatabaseGroupId(${protoKey}) must be null`);
      }
    },
  },
  {
    id: 'T2-QRY-05',
    tier: 2,
    category: 'B6',
    features: ['F22', 'F24'],
    baseline: false,
    title: 'Prototype-pollution fix gate: resolveDatabaseId & resolveTier1DatabaseId reject __proto__/constructor/toString',
    async run(ctx) {
      const reg = await ctx.loadTargetModule('src/data/unifiedCorpusRegistry.ts');
      const t1Svc = await ctx.loadTargetModule('src/services/tier1CorpusService.ts');
      for (const protoKey of ['__proto__', 'constructor', 'toString', 'hasOwnProperty']) {
        assert.equal(
          reg.resolveDatabaseId(protoKey),
          null,
          `Prototype lookup vulnerability in resolveDatabaseId(${JSON.stringify(protoKey)}): returned non-null`
        );
        assert.equal(
          reg.getDatabaseSummary(protoKey),
          null,
          `Prototype lookup vulnerability in getDatabaseSummary(${JSON.stringify(protoKey)}): returned non-null`
        );
        assert.equal(
          t1Svc.resolveTier1DatabaseId(protoKey),
          null,
          `Prototype lookup vulnerability in resolveTier1DatabaseId(${JSON.stringify(protoKey)}): returned non-null`
        );
      }
    },
  },
  {
    id: 'T2-QRY-06',
    tier: 2,
    category: 'B6',
    features: ['F22'],
    baseline: false,
    title: 'Legacy 12-DB vs Extended 30-DB boundary isolation in resolveDatabaseId vs normalizeDatabaseGroupId',
    async run(ctx) {
      const reg = await ctx.loadTargetModule('src/data/unifiedCorpusRegistry.ts');
      const cat = await ctx.loadTargetModule('src/core/databases/databaseCatalog.ts');

      // Legacy M4 resolveDatabaseId stays strictly bounded to DB1..DB12
      assert.equal(reg.resolveDatabaseId('db17_sadhanamala'), null, 'resolveDatabaseId must stay bounded to 12 canonical DBs');
      assert.equal(reg.resolveDatabaseId(30), null, 'resolveDatabaseId(30) must return null');
      assert.equal(reg.resolveDatabaseId('db1_fangshan'), 'db1_fangshan');

      // Extended 33-group catalog resolves all Tier 5 DB IDs
      assert.equal(cat.normalizeDatabaseGroupId('db17_sadhanamala'), 'db17_sadhanamala');
      assert.equal(cat.normalizeDatabaseGroupId('db30_suttacentral_paritta'), 'db30_suttacentral_paritta');
    },
  },

  // =========================================================================
  // CATEGORY B7 — File-Size, Mobile Chrome, Cloudflare Pages & Git Hygiene (7 Tests)
  // =========================================================================
  {
    id: 'T2-SIZE-01',
    tier: 2,
    category: 'B7',
    features: ['F23'],
    baseline: false,
    title: 'GitHub file-size guard: every public/corpus/* file <= 45 MiB & shard-12db.json <= 47 MiB (< 50 MB)',
    async run(ctx) {
      const files = ctx.walkFiles('public/corpus');
      assert.ok(files.length >= 10, `Expected >= 10 files in public/corpus/, got ${files.length}`);
      const oversized = [];
      for (const rel of files) {
        const size = ctx.statBytes(rel);
        if (rel === 'public/corpus/shard-12db.json') {
          if (size > BYTE_LIMITS.SHARD_12DB_MAX || size >= 50_000_000) {
            oversized.push(`${rel}: ${(size / 1048576).toFixed(2)} MiB (> 47 MiB / 50 MB GitHub warning)`);
          }
        } else if (size > BYTE_LIMITS.CORPUS_FILE_MAX) {
          oversized.push(`${rel}: ${(size / 1048576).toFixed(2)} MiB > 45 MiB`);
        }
      }
      assert.deepEqual(oversized, [], `Oversized public/corpus/ files:\n${oversized.join('\n')}`);
      const db12Size = ctx.statBytes('public/corpus/shard-12db.json');
      assert.ok(
        db12Size <= BYTE_LIMITS.SHARD_12DB_MAX && db12Size < 50_000_000,
        `shard-12db.json is ${(db12Size / 1048576).toFixed(2)} MiB (> 47 MiB / 50 MB ceiling)`
      );
    },
  },
  {
    id: 'T2-SIZE-02',
    tier: 2,
    category: 'B7',
    features: ['F23'],
    baseline: false,
    title: 'Mobile Chrome low-RAM guard: every public/corpus/*-p[0-9]*.json.gz decompresses to <= 12 MiB raw',
    async run(ctx) {
      const parts = ctx.walkFiles('public/corpus', (rel) => /-p\d+\.json\.gz$/.test(rel));
      assert.ok(parts.length >= 4, `Expected >= 4 mobile sub-shards, got ${parts.length}`);
      const oversized = [];
      for (const rel of parts) {
        const { rawBytes, data } = ctx.readGzipJson(rel);
        assert.ok(Array.isArray(data) && data.length > 0, `Mobile sub-shard ${rel} must be a non-empty JSON array`);
        if (rawBytes > BYTE_LIMITS.MOBILE_PART_RAW_MAX) {
          oversized.push(`${rel}: raw ${(rawBytes / 1048576).toFixed(2)} MiB > 12 MiB`);
        }
      }
      assert.deepEqual(oversized, [], `Mobile sub-shards exceeding 12 MiB raw limit:\n${oversized.join('\n')}`);
    },
  },
  {
    id: 'T2-SIZE-03',
    tier: 2,
    category: 'B7',
    features: ['F1', 'F7', 'F13', 'F16', 'F18', 'F23'],
    baseline: false,
    title: 'Every public/data/tier5/*.json < 18 MiB and every public/data/** file < 20 MiB',
    async run(ctx) {
      const tier5Files = ctx.walkFiles('public/data/tier5', (rel) => rel.endsWith('.json'));
      assert.ok(tier5Files.length >= 14, `Expected >= 14 Tier 5 JSON files, got ${tier5Files.length}`);
      const violations = [];
      for (const rel of tier5Files) {
        const size = ctx.statBytes(rel);
        if (size >= BYTE_LIMITS.TIER5_JSON_MAX) {
          violations.push(`${rel}: ${(size / 1048576).toFixed(2)} MiB >= 18 MiB`);
        }
      }
      for (const rel of ctx.walkFiles('public/data')) {
        const size = ctx.statBytes(rel);
        if (size >= BYTE_LIMITS.PUBLIC_DATA_HARD_MAX) {
          violations.push(`${rel}: ${(size / 1048576).toFixed(2)} MiB >= 20 MiB`);
        }
      }
      assert.deepEqual(violations, [], `public/data file-size violations:\n${violations.join('\n')}`);
    },
  },
  {
    id: 'T2-SIZE-04',
    tier: 2,
    category: 'B7',
    features: ['F1', 'F7', 'F13', 'F16', 'F18', 'F25'],
    baseline: false,
    title: 'Every generated src/data/generated/{tier5*,category5*}.ts file is strictly < 18 MiB',
    async run(ctx) {
      const tsFiles = ctx.walkFiles('src/data/generated', (rel) => /(?:tier5|category5).*\.ts$/i.test(rel));
      assert.ok(tsFiles.length >= 5, `Expected >= 5 generated Tier 5/Cat V TS files, got ${tsFiles.length}`);
      const violations = [];
      for (const rel of tsFiles) {
        const size = ctx.statBytes(rel);
        if (size >= BYTE_LIMITS.GENERATED_TS_MAX) {
          violations.push(`${rel}: ${(size / 1048576).toFixed(2)} MiB >= 18 MiB`);
        }
      }
      assert.deepEqual(violations, [], `Oversized generated TS bundles:\n${violations.join('\n')}`);
    },
  },
  {
    id: 'T2-SIZE-05',
    tier: 2,
    category: 'B7',
    features: ['F23', 'F25'],
    baseline: true,
    title: 'search-index-v1.json <= 35 MiB (or valid .gz) & Cloudflare Pages dist/** < 24 MiB hard ceiling',
    async run(ctx) {
      if (ctx.exists('public/corpus/search-index-v1.json')) {
        const sz = ctx.statBytes('public/corpus/search-index-v1.json');
        assert.ok(sz <= BYTE_LIMITS.SEARCH_INDEX_RAW_MAX, `search-index-v1.json is ${(sz / 1048576).toFixed(2)} MiB (> 35 MiB)`);
      } else {
        assert.ok(ctx.exists('public/corpus/search-index-v1.json.gz'), 'Missing search-index-v1.json(.gz)');
        const { data } = ctx.readGzipJson('public/corpus/search-index-v1.json.gz');
        assert.ok(data && typeof data === 'object', 'search-index-v1.json.gz invalid JSON');
      }

      const requireDist = process.env.E2E_REQUIRE_DIST === '1';
      if (requireDist) {
        assert.ok(ctx.exists('dist'), 'E2E_REQUIRE_DIST=1 set but dist/ is missing');
      }
      if (ctx.exists('dist')) {
        assert.ok(ctx.exists('dist/_headers'), 'Missing dist/_headers');
        const distFiles = ctx.walkFiles('dist');
        assert.ok(distFiles.length > 0, 'dist/ is empty');
        const violations = [];
        for (const rel of distFiles) {
          const sz = ctx.statBytes(rel);
          if (sz >= BYTE_LIMITS.DIST_CF_ASSET_MAX) {
            violations.push(`${rel}: ${(sz / 1048576).toFixed(2)} MiB >= 24 MiB (Cloudflare deletion risk!)`);
          }
        }
        assert.deepEqual(violations, [], `Cloudflare Pages 24 MiB dist/ violations:\n${violations.join('\n')}`);
      }
    },
  },
  {
    id: 'T2-SIZE-06A',
    tier: 2,
    category: 'B7',
    features: ['F25'],
    baseline: true,
    title: 'Baseline Git hygiene: .gitignore excludes .agents/ and zero .agents/ files are git-tracked',
    async run(ctx) {
      const gi = ctx.readText('.gitignore');
      assert.match(gi, /^\.agents\/?$/m, '.gitignore missing .agents/ rule');
      if (ctx.exists('.git')) {
        const trackedAgents = execFileSync('git', ['ls-files', '.agents/'], {
          cwd: ctx.projectRoot,
          encoding: 'utf8',
          timeout: 15_000,
        }).trim();
        assert.equal(trackedAgents, '', `.agents/ files must NEVER be git-tracked:\n${trackedAgents}`);
      }
    },
  },
  {
    id: 'T2-SIZE-06',
    tier: 2,
    category: 'B7',
    features: ['F25'],
    baseline: false,
    title: 'Tier 5 Git hygiene: .gitignore excludes both .agents/ and data/raw/tier5/ with 0 tracked files',
    async run(ctx) {
      const gi = ctx.readText('.gitignore');
      assert.match(gi, /^\.agents\/?$/m, '.gitignore missing .agents/ rule');
      assert.match(gi, /^data\/raw\/tier5\/?$/m, '.gitignore missing data/raw/tier5/ rule');
      if (ctx.exists('.git')) {
        const trackedAgents = execFileSync('git', ['ls-files', '.agents/'], {
          cwd: ctx.projectRoot,
          encoding: 'utf8',
          timeout: 15_000,
        }).trim();
        const trackedRaw = execFileSync('git', ['ls-files', 'data/raw/tier5/'], {
          cwd: ctx.projectRoot,
          encoding: 'utf8',
          timeout: 15_000,
        }).trim();
        assert.equal(trackedAgents, '', `.agents/ files must NEVER be git-tracked:\n${trackedAgents}`);
        assert.equal(trackedRaw, '', `data/raw/tier5/ files must NEVER be git-tracked:\n${trackedRaw}`);
      }
    },
  },

  // =========================================================================
  // CATEGORY B8 — Transparent sourceCoverageManifest Gap & License Accounting (5 Tests)
  // =========================================================================
  {
    id: 'T2-COV-01',
    tier: 2,
    category: 'B8',
    features: ['F1', 'F2', 'F3', 'F4', 'F5', 'F6', 'F7', 'F8', 'F9', 'F10', 'F11', 'F12', 'F13', 'F14', 'F15', 'F16', 'F17', 'F22'],
    baseline: false,
    title: 'All 14 TIER5_DATABASE_SUMMARIES define valid schema-compliant sourceCoverageManifest arrays',
    async run(ctx) {
      const reg = await ctx.loadTargetModule('src/data/unifiedCorpusRegistry.ts');
      const summaries = reg.TIER5_DATABASE_SUMMARIES;
      assert.ok(Array.isArray(summaries) && summaries.length === 14, `Expected 14 TIER5_DATABASE_SUMMARIES, got ${summaries?.length}`);
      for (const s of summaries) {
        assert.ok(Array.isArray(s.sourceCoverageManifest) && s.sourceCoverageManifest.length >= 1, `${s.id} missing sourceCoverageManifest`);
        for (const item of s.sourceCoverageManifest) {
          assert.ok(typeof item.subSource === 'string' && item.subSource.trim().length > 0, `${s.id} manifest item missing subSource`);
          assert.ok(VALID_COVERAGE_STATUSES.has(item.status), `${s.id}/${item.subSource} invalid status: ${item.status}`);
          assert.match(String(item.endpoint || ''), /^https?:\/\//, `${s.id}/${item.subSource} invalid endpoint URL: ${item.endpoint}`);
          assert.match(String(item.probeDateUtc || ''), /^\d{4}-\d{2}-\d{2}/, `${s.id}/${item.subSource} invalid ISO probeDateUtc: ${item.probeDateUtc}`);
          assert.ok(typeof item.recordCount === 'number' && Number.isFinite(item.recordCount) && item.recordCount >= 0, `${s.id}/${item.subSource} invalid recordCount`);
          assert.ok(typeof item.notes === 'string' && item.notes.trim().length >= 10, `${s.id}/${item.subSource} notes too short (< 10 chars)`);
        }
      }
    },
  },
  {
    id: 'T2-COV-02',
    tier: 2,
    category: 'B8',
    features: ['F3', 'F12', 'F16'],
    baseline: false,
    title: 'Offline/auth-walled sources recorded: Haeinsa RITK (db25), TITUS Tocharian B 401 (db19), BBAW DTA & SWTF (db29)',
    async run(ctx) {
      const reg = await ctx.loadTargetModule('src/data/unifiedCorpusRegistry.ts');
      const byId = new Map((reg.TIER5_DATABASE_SUMMARIES || []).map((s) => [s.id, s]));

      const db25Cov = JSON.stringify(byId.get('db25_koryo_tripitaka')?.sourceCoverageManifest || []);
      assert.match(db25Cov, /haeinsa|ritk|sutra\.re\.kr|104\.247\.81\.99/i, 'db25 missing Haeinsa RITK mirror accounting');
      assert.match(db25Cov, /replaced-by-mirror/i, 'db25 Haeinsa RITK must use replaced-by-mirror');

      const db19Cov = JSON.stringify(byId.get('db19_titus_cetom')?.sourceCoverageManifest || []);
      assert.match(db19Cov, /etcc|401|tocharian\s*b/i, 'db19 missing TITUS Tocharian B HTTP 401 accounting');
      assert.match(db19Cov, /cetom/i, 'db19 must note CEToM mirror');

      const db29Cov = JSON.stringify(byId.get('db29_turfan_silkroad')?.sourceCoverageManifest || []);
      assert.match(db29Cov, /dta|turfan\.bbaw\.de/i, 'db29 missing BBAW DTA accounting');
      assert.match(db29Cov, /swtf|2026|2027|trier/i, 'db29 missing SWTF 2026–2027 Trier accounting');
    },
  },
  {
    id: 'T2-COV-03',
    tier: 2,
    category: 'B8',
    features: ['F4', 'F9', 'F11'],
    baseline: false,
    title: 'License-gated & partial sources recorded: INBUDS (db23), Ryukoku DA (db24) & DCS chapter gaps (db20)',
    async run(ctx) {
      const reg = await ctx.loadTargetModule('src/data/unifiedCorpusRegistry.ts');
      const byId = new Map((reg.TIER5_DATABASE_SUMMARIES || []).map((s) => [s.id, s]));

      const inbuds = (byId.get('db23_sat_iconography_hbg')?.sourceCoverageManifest || []).find((m) =>
        /inbuds/i.test(`${m.subSource} ${m.endpoint} ${m.notes}`)
      );
      assert.ok(inbuds && inbuds.status === 'partial-license-link-only', 'db23 INBUDS must be partial-license-link-only');

      const ryukoku = (byId.get('db24_jp_iiif_manuscripts')?.sourceCoverageManifest || []).find((m) =>
        /ryukoku|龍谷|龙谷/i.test(`${m.subSource} ${m.endpoint} ${m.notes}`)
      );
      assert.ok(ryukoku && ryukoku.status === 'partial-license-link-only', 'db24 Ryukoku must be partial-license-link-only');

      const db20Cov = JSON.stringify(byId.get('db20_sanskrit_lexicons')?.sourceCoverageManifest || []);
      assert.match(db20Cov, /dcs/i, 'db20 missing DCS sourceCoverageManifest entry');
      assert.match(db20Cov, /chapter|gap|incomplete|saddharmapu|laṅkāvatāra|缺/i, 'db20 missing DCS incomplete chapter gap note');
    },
  },
  {
    id: 'T2-COV-04',
    tier: 2,
    category: 'B8',
    features: ['F13'],
    baseline: false,
    title: 'OpenPecha OCR discipline recorded in db26: P000800 avoided (replaced-by-mirror) & P000806 OCR-tagged',
    async run(ctx) {
      const reg = await ctx.loadTargetModule('src/data/unifiedCorpusRegistry.ts');
      const db26 = (reg.TIER5_DATABASE_SUMMARIES || []).find((s) => s.id === 'db26_bdrc_openpecha');
      assert.ok(db26, 'Missing db26_bdrc_openpecha summary');
      const covBlob = JSON.stringify(db26.sourceCoverageManifest || []);
      assert.match(covBlob, /P000800/, 'db26 manifest must document P000800 avoidance');
      assert.match(covBlob, /P000806/, 'db26 manifest must document P000806 Nyingma Gyubum OCR witness');
      assert.match(covBlob, /ocr/i, 'db26 manifest must explicitly note OCR provenance');
    },
  },
  {
    id: 'T2-COV-05',
    tier: 2,
    category: 'B8',
    features: ['F3', 'F4', 'F9', 'F11', 'F12', 'F13', 'F16', 'F22'],
    baseline: false,
    title: 'Manifest truthfulness: ingested items have recordCount > 0, offline-or-pending never fabricates ingested counts',
    async run(ctx) {
      const reg = await ctx.loadTargetModule('src/data/unifiedCorpusRegistry.ts');
      const summaries = reg.TIER5_DATABASE_SUMMARIES;
      assert.ok(Array.isArray(summaries) && summaries.length === 14, 'Expected 14 TIER5_DATABASE_SUMMARIES');

      const allItems = [];
      for (const s of summaries) {
        for (const item of s.sourceCoverageManifest || []) {
          allItems.push({ dbId: s.id, ...item });
          if (item.status === 'ingested') {
            assert.ok(item.recordCount > 0, `Ingested subSource ${s.id}/${item.subSource} cannot have recordCount === 0`);
          }
          if (item.status === 'offline-or-pending') {
            assert.equal(item.recordCount, 0, `Offline/pending subSource ${s.id}/${item.subSource} cannot claim recordCount=${item.recordCount}`);
          }
        }
      }
      const nonIngested = allItems.filter((x) => x.status !== 'ingested');
      assert.ok(nonIngested.length >= 6, `Expected >= 6 transparently accounted gap/license/mirror items across DB17–DB30, got ${nonIngested.length}`);
    },
  },
];
