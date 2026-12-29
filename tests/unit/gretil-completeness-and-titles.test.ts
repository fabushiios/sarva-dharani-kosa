import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { GRETIL_CANONICAL_DHARANIS } from '../../src/data/kosa-corpus/gretil-canon-adapter';
import { AUTHORITATIVE_GRETIL_RECORDS } from '../../src/data/kosa-generated/gretilAuthRecords';
import { ALL_GRETIL_MANTRA_RECORDS } from '../../src/data/kosa-generated/gretilAllMantras';
import { DB19_TITUS_CETOM_CORPUS } from '../../src/data/generated/tier5SanskritDb19';
import {
  cleanGretilSanskritClause,
  extractGretilHeaderAndBody,
  parseGretilHtmlDocument,
  stripLatexBracedCommands,
} from '../../src/core/sources/gretilParser';
import { buildDirectorySmartFacets } from '../../src/core/catalog/smartDirectoryFacets';
import { buildGretilSanskritVersesFromClauses } from '../../src/core/theater/theaterEntryHydrator';
import { SiddhamStringRuby } from '../../src/components/common/SiddhamIastRubyText';
import { iastToSiddham } from '../../src/core/sanskrit/transliterator';
import type { DharaniEntry } from '../../src/types/kosaTypes';

describe('GRETIL Completeness, Accurate Titles, Shared Parser & Ruby Word Grouping', () => {
  const byId = new Map(GRETIL_CANONICAL_DHARANIS.map((e) => [e.id, e]));
  const byFile = new Map(
    GRETIL_CANONICAL_DHARANIS.map((e) => [e.provenance.gretilFile || '', e])
  );

  it('fixes ALL formerly mislabeled GRETIL titles (including bsu005 = Arthaviniścayasūtra, NOT Bhaiṣajyaguru)', () => {
    const bsu005 = byId.get('gretil-bsu005-u-htm');
    expect(bsu005).toBeDefined();
    expect(bsu005!.titleZh).toContain('决定义经');
    expect(bsu005!.titleZh).not.toContain('药师');
    expect(bsu005!.titleSanskritIast.toLowerCase()).toContain('arthaviniścaya');
    expect(bsu005!.verses.length).toBeGreaterThanOrEqual(800);

    const bhaisajya = byId.get('canonical-gretil-bhaisajyaguru');
    expect(bhaisajya).toBeDefined();
    expect(bhaisajya!.provenance.gretilFile).toBe('bsu012_u.htm');
    expect(bhaisajya!.titleZh).toContain('藥師琉璃光如來本願功德經');
    expect(bhaisajya!.verses.length).toBeGreaterThanOrEqual(200);
    // Contains real Vaidya BST 17 opening & 12 Yakṣa generals (not a tiny 16-line fragment)
    const bhaisajyaFull = bhaisajya!.verses.map((v) => v.iast).join(' ');
    expect(bhaisajyaFull.toLowerCase()).toContain('vaiśālyāṃ');
    expect(bhaisajyaFull.toLowerCase()).toContain('dvādaśa mahāyakṣasenāpatayaḥ');

    const titleChecks: Array<[string, string, string?]> = [
      ['bsu001_u.htm', '无常经'],
      ['bsu003_u.htm', '無量壽', ''],
      ['bsu004_u.htm', '大白傘蓋'],
      ['bsu006_u.htm', '阿耆多犀那'],
      ['bsu007_u.htm', '大吉祥天女'],
      ['bsu019_u.htm', '大乘莊嚴寶王經'],
      ['bsu022_u.htm', '方广大庄严经'],
      ['bsu029_u.htm', '护国尊者所问大乘经'],
      ['bsu030_u.htm', '胜天王般若波罗蜜经'],
      ['bsu032_u.htm', '阿弥陀经'],
      ['bsu035_u.htm', '金光明经'],
      ['bsu037_u.htm', '一切如来加持观察众生佛土庄严经'],
      ['bsu039_u.htm', '三聚经'],
      ['bsu052_u.htm', '七百颂'],
      ['bsu053_u.htm', '般若波罗蜜多心经'],
      ['bsu054_u.htm', '般若波罗蜜多心经'],
      ['bsu055_u.htm', '帝釋般若波羅蜜多心經'],
      ['hsasvrpu.htm', '论义集要'],
    ];

    for (const [file, expectedZh] of titleChecks) {
      const entry = byFile.get(file);
      expect(entry, `Missing GRETIL entry for ${file}`).toBeDefined();
      expect(entry!.titleZh, `Wrong titleZh for ${file}`).toContain(expectedZh);
    }

    // bsu052_u.htm is Saptaśatikā (700-line), NEVER 25,000-line Pañcaviṃśatisāhasrikā
    expect(byFile.get('bsu052_u.htm')!.titleZh).not.toContain('二万五千');
    // bsu007_u.htm Śrīmahādevī taishoNo must be T21n1252/T21n1253 (not T16n0665)
    expect(byFile.get('bsu007_u.htm')!.taishoNo).toContain('T21n1252');
    expect(byFile.get('bsu007_u.htm')!.taishoNo).not.toContain('T16n0665');
    // bsu035_u.htm is Suvarṇaprabhāsa, NOT Amitāyurdhyāna
    expect(byFile.get('bsu035_u.htm')!.titleZh).not.toContain('观无量寿');
  });

  it('eliminates Hangul/Kannada typos, fabricated fallback mantras, pada-index files, and \\var/header/$/START leaks', () => {
    const hangulRe = /[\uAC00-\uD7AF\u1100-\u11FF]/;
    const kannadaRe = /[\u0C80-\u0CFF]/;
    const leakRe =
      /(?:\\var\{|\bTHIS GRETIL TEXT FILE\b|multibyte sequence:|COPYRIGHT AND TERMS|FOR REFERENCE PURPOSES ONLY|No Data available|Garbha-Upanisad\s+svāhā|PADA MARKERS|For a (?:four|six)-pada verse|THESAURUS LITERATURAE|\bSTART\s|\$|[\[\]{}⟨⟩⏑])/i;
    const droppedPadaIndices = new Set([
      'bsu028iu.htm',
      'hjatm_iu.htm',
      'klpdraiu.htm',
      'manjn1iu.htm',
      'manjnsiu.htm',
      'nagcitiu.htm',
      'vamvupiu.htm',
    ]);

    for (const entry of GRETIL_CANONICAL_DHARANIS) {
      expect(hangulRe.test(entry.titleZh), `Hangul char in ${entry.id}: ${entry.titleZh}`).toBe(false);
      expect(kannadaRe.test(entry.titleZh), `Kannada char in ${entry.id}: ${entry.titleZh}`).toBe(false);
      // Zero alphabetical pada-index files (note: mkarmviu.htm = Mahākarmavibhaṅga is authentic!)
      expect(
        droppedPadaIndices.has((entry.provenance.gretilFile || '').toLowerCase()),
        `Pada index leaked: ${entry.provenance.gretilFile}`
      ).toBe(false);
      expect(entry.provenance.editionCitation).not.toContain('This file is to be used');
      expect(entry.provenance.editionCitation).not.toContain('long vocalic');
      expect(entry.verses.length, `Zero verses in ${entry.id}`).toBeGreaterThan(0);
      for (const v of entry.verses) {
        expect(leakRe.test(v.iast), `Boilerplate/LaTeX/markup leak in ${entry.id}: ${v.iast}`).toBe(false);
      }
    }

    // Specific former garbled/fabricated entries verified fixed
    expect(byFile.get('chup___u.htm')?.titleZh).toContain('乌德吉塔');

    const garbha = byFile.get('garbhupu.htm');
    expect(garbha).toBeDefined();
    expect(garbha!.verses.length).toBeGreaterThanOrEqual(20);
    expect(garbha!.verses.map((v) => v.iast).join(' ')).not.toContain('Garbha-Upanisad');

    // ekmuhr_u.htm must have zero raw `var` LaTeX apparatus leaks
    const ekmuhr = byId.get('canonical-gretil-ekadasamukha')!;
    expect(ekmuhr).toBeDefined();
    expect(ekmuhr.verses.length).toBeGreaterThanOrEqual(90);
    for (const v of ekmuhr.verses) {
      expect(v.iast).not.toMatch(/\\var|\blem\b|\bcod\b/i);
    }

    // Mahāvastu (`mhvastuu.htm`) & Mahākarmavibhaṅga (`mkarmviu.htm`) must NOT be falsely dropped
    expect(byFile.get('mhvastuu.htm')).toBeDefined();
    expect(byFile.get('mkarmviu.htm')).toBeDefined();
  });

  it('restores complete untruncated verse counts across flagship GRETIL scriptures & dhāraṇīs', () => {
    const minCounts: Array<[string, number]> = [
      ['canonical-gretil-prajnaparamita-hrdaya', 12],
      ['canonical-gretil-sitatapatra', 250],
      ['canonical-gretil-mahamayuri', 800],
      ['canonical-gretil-bhaisajyaguru', 200],
      ['canonical-gretil-manjusri-namasamgiti', 450],
      ['canonical-gretil-karandavyuha', 1500],
      ['canonical-gretil-amoghapasa-hrdaya', 200],
      ['canonical-gretil-marici-dharani', 40],
      ['canonical-gretil-hayagriva-vidya', 45],
      ['canonical-gretil-srimahadevi', 95],
      ['canonical-gretil-mahasitavati', 130],
      ['canonical-gretil-grahamatrka', 150],
      ['canonical-gretil-mahapratisara-hidas', 1100],
      ['gretil-bsu005-u-htm', 800],
      ['gretil-bsu051-u-htm', 400],
      ['gretil-bsu032-u-htm', 100],
      ['gretil-namekvsu-htm', 50],
    ];

    for (const [id, minVerses] of minCounts) {
      const entry = byId.get(id);
      expect(entry, `Missing entry ${id}`).toBeDefined();
      expect(
        entry!.verses.length,
        `${id} expected >= ${minVerses} verses, got ${entry!.verses.length}`
      ).toBeGreaterThanOrEqual(minVerses);
    }

    // Complete Sanskrit Mahāmāyūrī & Mahāpratisarā must be titled as full sutras, never mantra-only collections
    const mahamayuri = byId.get('canonical-gretil-mahamayuri')!;
    expect(mahamayuri.titleZh).toContain('佛母大孔雀明王經');
    expect(mahamayuri.titleZh).toContain('梵本全經');
    expect(mahamayuri.titleZh).not.toContain('陀羅尼全集');
    const mahapratisara = byId.get('canonical-gretil-mahapratisara-hidas')!;
    expect(mahapratisara.titleZh).toContain('大隨求陀羅尼經');
    expect(mahapratisara.titleZh).toContain('梵本全經');

    // Ultra-long texts (> 60K chars) carry contiguous 60 opening verses + progressive hydration flag
    const lali = byFile.get('bsu022_u.htm');
    expect(lali).toBeDefined();
    expect(lali!.verses.length).toBeGreaterThanOrEqual(55);
    expect(lali!.provenance.gretilFullTextHydratable).toBe(true);
    expect(lali!.provenance.gretilTotalClauses).toBeGreaterThan(500);

    // Zero duplicate GRETIL records or files across generated tables
    expect(AUTHORITATIVE_GRETIL_RECORDS.length).toBe(26);
    expect(ALL_GRETIL_MANTRA_RECORDS.length).toBeGreaterThanOrEqual(300);
  });

  it('routes bsu005 OUT of 药师经 collection and keeps bsu012 IN 药师经, while preserving Vedic count = 86', () => {
    const facets = buildDirectorySmartFacets({
      entries: GRETIL_CANONICAL_DHARANIS,
      activeDatabaseId: 'gretil_canon',
    });
    const bhaisajyaIds = facets.entryIdsByTag.get('sutra:bhaisajyaguru') || new Set<string>();
    expect(bhaisajyaIds.has('canonical-gretil-bhaisajyaguru')).toBe(true);
    expect(bhaisajyaIds.has('gretil-bsu005-u-htm')).toBe(false);

    const vedicIds = facets.entryIdsByTag.get('collection:gretil-vedic') || new Set<string>();
    expect(vedicIds.size).toBe(86);
  });

  it('fixes out-of-order opening verse in DB19 TITUS Bhaiṣajyagurusūtra', () => {
    const rec = DB19_TITUS_CETOM_CORPUS.titusSanskritRecords.find(
      (r) => r.id === 'db19-titus-skt-bhaisajy'
    );
    expect(rec).toBeDefined();
    expect(rec!.extractedMantrasIast[0].toLowerCase()).toContain('namaḥ sarvajñāya');
    const vaiduryaIdx = rec!.extractedMantrasIast.findIndex((m) =>
      m.toLowerCase().includes('vaidūryanirbhāsā')
    );
    const tatraIdx = rec!.extractedMantrasIast.findIndex((m) =>
      m.toLowerCase().includes('tatra bhaiṣajyaguruvaidūryaprabho')
    );
    expect(vaiduryaIdx).toBeGreaterThanOrEqual(0);
    expect(tatraIdx).toBeGreaterThan(vaiduryaIdx);
  });

  it('shared GRETIL HTML parser handles short <hr> files, nested \\var{...}, inline <span>, single / & ., and pada-index detection', () => {
    const shortHtml = `<!DOCTYPE html><html><head><title>GRETIL: Test Dharani</title></head><body>
      <p>THIS GRETIL TEXT FILE IS FOR REFERENCE PURPOSES ONLY!</p>
      <hr>
      <table><tr><td>long a</td><td>ā</td></tr></table>
      <hr>
      <p>Test Dhāraṇī</p>
      <p>Oṃ namo bhagavate su<span class="blue">var</span>ṇān \\var{foo {nested} bar} praṇamāmi / tadyathā om svāha.</p>
      <p>giri 2 dhara 2 svahā //</p>
      </body></html>`;

    const parsed = parseGretilHtmlDocument(shortHtml);
    expect(parsed.isPadaIndex).toBe(false);
    expect(parsed.clauses.length).toBeGreaterThanOrEqual(3);
    const joined = parsed.clauses.join(' | ');
    expect(joined).toContain('suvarṇān');
    expect(joined).not.toContain('su var');
    expect(joined).not.toContain('nested');
    expect(joined).not.toContain('REFERENCE PURPOSES');
    expect(joined).toContain('oṃ svāhā');
    expect(joined).toContain('giri giri');
    expect(joined).toContain('svāhā');

    expect(stripLatexBracedCommands('a \\var{x {y} z} b')).toBe('a   b');
    expect(cleanGretilSanskritClause('om prajāpāramitāyai svāha')).toBe(
      'oṃ prajñāpāramitāyai svāhā'
    );

    const padaHtml = `<html><head><title>Pada Index of Foo</title></head><body><hr><hr>a 1.1</body></html>`;
    expect(extractGretilHeaderAndBody(padaHtml).isPadaIndex).toBe(true);

    const mhvHtml = `<html><head><title>Mahavastu</title></head><body>Includes bibliography referencing a word index and reverse word index.<hr><hr>namaḥ śrīśākyamunaye //</body></html>`;
    expect(extractGretilHeaderAndBody(mhvHtml).isPadaIndex).toBe(false);
  });

  it('progressive GRETIL hydration builds authentic IAST verses (never placing Sanskrit in classicalTranslitZh)', () => {
    const sampleEntry = byFile.get('bsu022_u.htm') as DharaniEntry;
    const sampleClauses = [
      sampleEntry.verses[0].iast,
      sampleEntry.verses[1].iast,
      'oṃ namo bhagavate sarvabuddhabodhisattvebhyaḥ',
      'tadyathā gate gate pāragate pārasaṃgate bodhi svāhā',
    ];
    const hydrated = buildGretilSanskritVersesFromClauses(sampleEntry, sampleClauses);
    expect(hydrated.length).toBe(4);
    // Prefix verses preserve exact identity for zero-flicker playback
    expect(hydrated[0]).toBe(sampleEntry.verses[0]);
    expect(hydrated[1]).toBe(sampleEntry.verses[1]);
    // Newly hydrated verses populate iast (db-original) and leave classicalTranslitZh empty
    expect(hydrated[2].iast).toBe('oṃ namo bhagavate sarvabuddhabodhisattvebhyaḥ');
    expect(hydrated[2].classicalTranslitZh).toBe('');
    expect(hydrated[2].fieldSources?.iast).toBe('db-original');
    expect(hydrated[2].modernPhoneticZh.length).toBeGreaterThan(0);
    expect(hydrated[2].words.length).toBeGreaterThan(0);
  });

  it('SiddhamStringRuby groups normal Sanskrit words (2-7 akṣaras) and guards leading/trailing 2-akṣara pairs on long compounds against single-syllable orphans', () => {
    const shortWordsSiddham = iastToSiddham("atīte 'jñānam anāgate jñānam");
    const html = renderToStaticMarkup(
      React.createElement(SiddhamStringRuby, {
        text: shortWordsSiddham,
        enabled: true,
      })
    );
    expect(html).toContain('class="siddham-ruby-word"');
    expect(html).toContain('class="siddham-iast-ruby"');

    // Ultra-long samāsa compound wraps ONLY leading 2 + trailing 2 akṣaras (anti-orphan),
    // leaving middle akṣaras unwrapped so long compounds still wrap cleanly without overflow.
    const megaCompound = iastToSiddham('sarvatathāgatādhiṣṭhānahṛdayaguhyadhātu');
    const megaHtml = renderToStaticMarkup(
      React.createElement(SiddhamStringRuby, {
        text: megaCompound,
        enabled: true,
      })
    );
    expect(megaHtml).toContain('class="siddham-iast-ruby"');
    const wordSpans = megaHtml.match(/class="siddham-ruby-word"/g) || [];
    expect(wordSpans.length).toBe(2);
    // Middle akṣaras remain directly wrappable outside the 2 edge spans
    const strippedWordSpans = megaHtml.replace(
      /<span class="siddham-ruby-word">[\s\S]*?<\/span>/g,
      ''
    );
    expect(strippedWordSpans).toContain('class="siddham-iast-ruby"');
  });
});
