import fs from 'node:fs';
import path from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, it, expect } from 'vitest';
import type { DharaniEntry, DharaniVerse, ScriptVisibilityConfig } from '../../src/types/kosaTypes';
import {
  formatModernPhoneticWithIastOption,
  generateVerseChinesePhonetics,
} from '../../src/core/sanskrit/phoneticMapper';
import {
  matchIastOriginalAksharaFlags,
  resolveEffectiveVerseFields,
  resolveEffectiveWordGlosses,
  resolveVerseFieldOrigin,
  resolveVerseMixedSegments,
  summarizeEntryFieldProvenance,
} from '../../src/core/provenance/fieldProvenance';
import { ProvenanceBadge } from '../../src/components/common/ProvenanceBadge';
import { VerseBlock } from '../../src/components/reader/VerseBlock';
import { FullDharaniSummaryCard } from '../../src/components/reader/FullDharaniSummaryCard';
import { BUILTIN_DHARANI_CORPUS } from '../../src/data/index';
import {
  FIRST_SCREEN_CORPUS,
  attachLazyWordsToEntries,
} from '../../src/data/firstScreenCorpus';

describe('Database Original Preservation & Derived-Reference Provenance (fieldProvenance)', () => {
  it('strictly preserves database modernPhoneticZh when present and never overwrites it with algorithmic output', () => {
    const iast = 'oṃ maṇi padme hūṃ';
    const customDbPhonetic = '唵 嘛呢 叭咪 吽（传承专有注音）';
    const algorithmicPhonetic = generateVerseChinesePhonetics(iast, false).modernPhoneticZh;
    expect(customDbPhonetic).not.toBe(algorithmicPhonetic);

    const dbVerse: DharaniVerse = {
      id: 'test-db-orig-1',
      index: 1,
      iast,
      classicalTranslitZh: '唵 摩抳 钵讷铭 吽',
      modernPhoneticZh: customDbPhonetic,
      meaningZh: '嗡！莲华摩尼宝珠，吽！',
      meaningEn: 'Oṃ! O Jewel in the Lotus, Hūṃ!',
      fieldSources: {
        iast: 'db-original',
        classicalTranslitZh: 'db-original',
        modernPhoneticZh: 'db-original',
        meaningZh: 'db-original',
        meaningEn: 'db-original',
        siddham: 'derived-reference',
        devanagari: 'derived-reference',
        ipa: 'derived-reference',
        prosody: 'derived-reference',
        words: 'derived-reference',
      },
    };

    const resolvedPlain = resolveEffectiveVerseFields(dbVerse, false);
    expect(resolvedPlain.modernPhoneticOrigin).toBe('db-original');
    expect(resolvedPlain.modernPhoneticZh).toBe(customDbPhonetic);
    expect(resolvedPlain.classicalTranslitOrigin).toBe('db-original');
    expect(resolvedPlain.classicalTranslitZh).toBe('唵 摩抳 钵讷铭 吽');

    // Enabling (IAST) brackets must keep the original DB Chinese tokens intact rather than regenerating
    const dbVerseTokenAligned: DharaniVerse = {
      ...dbVerse,
      modernPhoneticZh: '嗡 嘛尼 呗美 吽',
    };
    const resolvedWithBrackets = resolveEffectiveVerseFields(dbVerseTokenAligned, true);
    expect(resolvedWithBrackets.modernPhoneticOrigin).toBe('db-original');
    expect(resolvedWithBrackets.modernPhoneticZh).toBe(
      '嗡(oṃ) · 嘛尼(maṇi) · 呗美(padme) · 吽(hūṃ)'
    );
    expect(
      formatModernPhoneticWithIastOption(
        '嗡(oṃ) · 嘛尼(maṇi) · 呗美(padme) · 吽(hūṃ)',
        iast,
        false
      )
    ).toBe('嗡 嘛尼 呗美 吽');
  });

  it('falls back to algorithmic processing ONLY when database lacks the field and marks it as derived-reference', () => {
    const iast = 'gate gate pāragate pārasaṃgate bodhi svāhā';
    const gretilStyleVerse: DharaniVerse = {
      id: 'test-derived-1',
      index: 1,
      iast,
      classicalTranslitZh: '',
      modernPhoneticZh: '',
      meaningZh: '出自哥廷根 GRETIL 原典《般若心经》第 1 句，请参校上列梵文。',
      meaningEn: 'Canonical Sanskrit verse 1 from GRETIL edition.',
      siddhamOriginal: '𑖐𑖝𑖸 𑖐𑖝𑖸',
      fieldSources: {
        iast: 'db-original',
        siddham: 'db-original',
        devanagari: 'derived-reference',
        modernPhoneticZh: 'derived-reference',
        classicalTranslitZh: 'derived-reference',
        ipa: 'derived-reference',
        prosody: 'derived-reference',
        meaningZh: 'derived-reference',
        meaningEn: 'derived-reference',
        words: 'derived-reference',
      },
    };

    const resolved = resolveEffectiveVerseFields(gretilStyleVerse, false);
    const expectedPhon = generateVerseChinesePhonetics(iast, false);

    expect(resolved.iastOrigin).toBe('db-original');
    expect(resolved.siddhamOrigin).toBe('db-original');
    expect(resolved.siddhamText).toBe('𑖐𑖝𑖸 𑖐𑖝𑖸');

    expect(resolved.modernPhoneticOrigin).toBe('derived-reference');
    expect(resolved.modernPhoneticZh).toBe(expectedPhon.modernPhoneticZh);

    expect(resolved.classicalTranslitOrigin).toBe('derived-reference');
    expect(resolved.classicalTranslitZh).toBe('');

    expect(resolved.devanagariOrigin).toBe('derived-reference');
    expect(resolved.ipaOrigin).toBe('derived-reference');

    // Placeholder provenance note is replaced with lexicon reference translation & marked derived-reference
    expect(resolved.meaningZhOrigin).toBe('derived-reference');
    expect(resolved.meaningZh).not.toContain('请参校上列梵文');
    expect(resolved.meaningZh.length).toBeGreaterThan(0);

    const glossRes = resolveEffectiveWordGlosses(gretilStyleVerse);
    expect(glossRes.sectionState).toBe('derived-reference');
    expect(glossRes.words.length).toBeGreaterThan(0);
    expect(glossRes.words.every((w) => w.origin === 'derived-reference')).toBe(true);
  });

  it('distinguishes curated DB originals, mixed witnesses, and derived layers across BUILTIN_DHARANI_CORPUS and all 12 Global Databases', () => {
    // 1. GRETIL Hidas Mahāpratisarā: IAST is GRETIL original, phonetics & translations are derived-reference
    const mahapratisara = BUILTIN_DHARANI_CORPUS.find(
      (e) => e.id === 'canonical-gretil-mahapratisara-hidas'
    );
    expect(mahapratisara).toBeDefined();
    const mpSummary = summarizeEntryFieldProvenance(mahapratisara!);
    expect(mpSummary.byField.iast).toBe('db-original');
    expect(mpSummary.byField.modernPhoneticZh).toBe('derived-reference');
    expect(mpSummary.byField.classicalTranslitZh).toBe('derived-reference');
    expect(mpSummary.byField.meaningZh).toBe('derived-reference');

    // 2. Authoritative DB13 CBETA #SD-* Siddhaṃ records (real XML <cb:tt> glyphs):
    const usnisaDb13 = BUILTIN_DHARANI_CORPUS.find(
      (e) => e.id === 'db13-taisho-sd-T19n0974B_tt_1'
    );
    expect(usnisaDb13).toBeDefined();
    const uSummary = summarizeEntryFieldProvenance(usnisaDb13!);
    expect(uSummary.byField.siddham).toBe('db-original');
    expect(uSummary.byField.classicalTranslitZh).toBe('db-original');
    expect(uSummary.byField.modernPhoneticZh).toBe('derived-reference');
    expect(uSummary.byField.ipa).toBe('derived-reference');
    expect(usnisaDb13!.verses[0].siddhamOriginal).toBeTruthy();

    // 3. Flagship GRETIL Heart Sūtra (first entry): IAST is db-original, derived layers are honestly derived-reference
    const gretilHeart = BUILTIN_DHARANI_CORPUS.find(
      (e) => e.id === 'canonical-gretil-prajnaparamita-hrdaya'
    )!;
    expect(gretilHeart).toBeDefined();
    const heartSummary = summarizeEntryFieldProvenance(gretilHeart);
    expect(heartSummary.byField.iast).toBe('db-original');
    expect(heartSummary.byField.siddham).toBe('derived-reference');
    expect(heartSummary.byField.classicalTranslitZh).toBe('derived-reference');
    expect(heartSummary.byField.modernPhoneticZh).toBe('derived-reference');

    // 4. DB1 Fangshan Stone Sutras (tri-state <cb:tt> #SD-* Siddhaṃ provenance):
    //    (a) User-reported partial <cb:tt> entry F28n1071_pF28p0141a2301:
    //        8 of 26 verses carry stone-carved #SD-* Siddhaṃ tokens ('mixed'), 18 are Chinese-only ('derived-reference')
    const fangshan141 = BUILTIN_DHARANI_CORPUS.find(
      (e) => e.id === 'db1-fangshan-F28n1071_pF28p0141a2301'
    )!;
    expect(fangshan141).toBeDefined();
    expect(fangshan141.provenance.cbetaInterlinearTokens?.length).toBe(8);
    const f141Summary = summarizeEntryFieldProvenance(fangshan141);
    expect(f141Summary.byField.classicalTranslitZh).toBe('db-original');
    expect(f141Summary.byField.siddham).toBe('mixed');
    expect(f141Summary.byField.iast).toBe('derived-reference');
    expect(f141Summary.byField.devanagari).toBe('derived-reference');
    expect(f141Summary.byField.modernPhoneticZh).toBe('derived-reference');
    expect(
      fangshan141.verses.filter((v) => resolveVerseFieldOrigin(v, 'siddham') === 'mixed').length
    ).toBe(8);
    expect(
      fangshan141.verses.filter(
        (v) => resolveVerseFieldOrigin(v, 'siddham') === 'derived-reference'
      ).length
    ).toBe(18);

    //    (b) 100% <cb:tt> Fangshan entries:
    //        - F28n1071_pF28p0003a0201 carries 100% <cb:tt> stone glyphs, where v1 (`namaḥ samantabuddhānāṃ`)
    //          has stone `#SD-D9F9` carved as short `ddha` alongside `<note>引</note>` — so Wave-2 strict
    //          verbatim provenance honestly marks v1 as 'mixed' (with `原刻异文`) and v2 (`bhrūṃ`) as 'db-original'!
    //        - F28n1071_pF28p0099a1501 has 0 stone variants, so siddham & classicalTranslitZh are pure 'db-original'
    //          while Latin IAST remains CBETA <charDecl> #SD-* table Romanization ('derived-reference').
    const fangshan003 = BUILTIN_DHARANI_CORPUS.find(
      (e) => e.id === 'db1-fangshan-F28n1071_pF28p0003a0201'
    )!;
    expect(fangshan003).toBeDefined();
    const f003Summary = summarizeEntryFieldProvenance(fangshan003);
    expect(f003Summary.byField.siddham).toBe('mixed');
    expect(resolveVerseFieldOrigin(fangshan003.verses[0], 'siddham')).toBe('mixed');
    expect(fangshan003.verses[0].tangNoteZh).toContain('原刻异文');
    expect(resolveVerseFieldOrigin(fangshan003.verses[1], 'siddham')).toBe('db-original');
    expect(f003Summary.byField.iast).toBe('derived-reference');
    expect(f003Summary.byField.classicalTranslitZh).toBe('db-original');

    const fangshan099 = BUILTIN_DHARANI_CORPUS.find(
      (e) => e.id === 'db1-fangshan-F28n1071_pF28p0099a1501'
    )!;
    expect(fangshan099).toBeDefined();
    const f099Summary = summarizeEntryFieldProvenance(fangshan099);
    expect(f099Summary.byField.siddham).toBe('db-original');
    expect(f099Summary.byField.iast).toBe('derived-reference');
    expect(f099Summary.byField.classicalTranslitZh).toBe('db-original');

    //    (c) Chinese-only Fangshan entry (no <cb:tt> in CBETA F-canon): siddham & iast are derived-reference
    const fangshanChineseOnly = BUILTIN_DHARANI_CORPUS.find(
      (e) =>
        e.provenance.databaseId === 'db1_fangshan' &&
        (!e.provenance.cbetaInterlinearTokens || e.provenance.cbetaInterlinearTokens.length === 0)
    )!;
    expect(fangshanChineseOnly).toBeDefined();
    expect(summarizeEntryFieldProvenance(fangshanChineseOnly).byField.siddham).toBe(
      'derived-reference'
    );
    expect(summarizeEntryFieldProvenance(fangshanChineseOnly).byField.iast).toBe(
      'derived-reference'
    );
    expect(summarizeEntryFieldProvenance(fangshanChineseOnly).byField.classicalTranslitZh).toBe(
      'db-original'
    );

    // 5. DB2 CBETA Taishō: Chinese-only dhāraṇīs mark IAST as derived-reference; Arapacana honestly marks 5/42 <cb:tt> Siddhaṃ as mixed and Romanized IAST as derived-reference
    const db2Lotus = BUILTIN_DHARANI_CORPUS.find((e) => e.id === 'db2-taisho-T09n0262_001')!;
    expect(db2Lotus).toBeDefined();
    expect(summarizeEntryFieldProvenance(db2Lotus).byField.classicalTranslitZh).toBe('db-original');
    expect(summarizeEntryFieldProvenance(db2Lotus).byField.iast).toBe('derived-reference');
    const db2Arapacana = BUILTIN_DHARANI_CORPUS.find(
      (e) => e.id === 'db2-taisho-T10n0293_arapacana_42'
    )!;
    expect(db2Arapacana).toBeDefined();
    expect(summarizeEntryFieldProvenance(db2Arapacana).byField.siddham).toBe('mixed');
    expect(summarizeEntryFieldProvenance(db2Arapacana).byField.iast).toBe('derived-reference');

    // 6. DB3 DSBC: numeral-only sections stay derived-reference, while sections with verbatim
    //    matched paragraphsDevanagari honestly mark those verses db-original (never stamping iastToDevanagari as db-original)
    const db3NumeralOnly = BUILTIN_DHARANI_CORPUS.find((e) => e.id === 'db3-dsbc-sec-1')!;
    expect(db3NumeralOnly).toBeDefined();
    expect(summarizeEntryFieldProvenance(db3NumeralOnly).byField.devanagari).toBe(
      'derived-reference'
    );
    const db3VerbatimDevaSections = BUILTIN_DHARANI_CORPUS.filter((e) => {
      if (!e.id.startsWith('db3-dsbc-sec-')) return false;
      const devaOrigin = summarizeEntryFieldProvenance(e).byField.devanagari;
      return devaOrigin === 'db-original' || devaOrigin === 'mixed';
    });
    expect(db3VerbatimDevaSections.length).toBeGreaterThanOrEqual(3);
    expect(summarizeEntryFieldProvenance(db3VerbatimDevaSections[0]).byField.iast).toBe('db-original');
    const verbatimDevaVerse = db3VerbatimDevaSections[0].verses.find((v) => Boolean(v.devanagariOriginal));
    expect(verbatimDevaVerse).toBeDefined();
    expect(verbatimDevaVerse!.devanagariOriginal).toMatch(/\p{Script=Devanagari}/u);

    // 7. DB8 TLB: Heart Sutra (vid=1175) has Sanskrit witness (db-original), while reconstructed vid=207 & Tibetan-only Kanjur vid=691 mark IAST as derived-reference
    const db8Heart = BUILTIN_DHARANI_CORPUS.find((e) => e.id === 'db8-polyglotta-vid-1175')!;
    expect(db8Heart).toBeDefined();
    expect(summarizeEntryFieldProvenance(db8Heart).byField.iast).toBe('db-original');
    const db8Reconstructed = BUILTIN_DHARANI_CORPUS.find(
      (e) => e.id === 'db8-polyglotta-vid-207'
    )!;
    expect(db8Reconstructed).toBeDefined();
    expect(summarizeEntryFieldProvenance(db8Reconstructed).byField.iast).toBe('derived-reference');
    const db8KanjurOnly = BUILTIN_DHARANI_CORPUS.find(
      (e) => e.id === 'db8-polyglotta-vid-691'
    )!;
    expect(db8KanjurOnly).toBeDefined();
    expect(summarizeEntryFieldProvenance(db8KanjurOnly).byField.iast).toBe('derived-reference');
    expect(db8KanjurOnly.verses[0].diplomaticOriginal).toBeTruthy();

    // 8. DB9 RKTS, DB10 NIBS & DB11 CEToM preserve original diplomatic witnesses
    const db9Entries = BUILTIN_DHARANI_CORPUS.filter(
      (e) => e.provenance.databaseId === 'db9_rkts'
    );
    expect(db9Entries.length).toBeGreaterThan(0);
    expect(db9Entries[0].verses[0].diplomaticOriginal).toBeTruthy();
    expect(resolveVerseFieldOrigin(db9Entries[0].verses[0], 'iast')).toBe('derived-reference');

    const db10Entries = BUILTIN_DHARANI_CORPUS.filter(
      (e) => e.provenance.databaseId === 'db10_all_nibs'
    );
    expect(db10Entries.length).toBeGreaterThan(0);
    expect(db10Entries.some((e) => Boolean(e.verses[0].diplomaticOriginal))).toBe(true);

    const db11CetomEntries = BUILTIN_DHARANI_CORPUS.filter(
      (e) =>
        e.provenance.databaseId === 'db11_idp_dunhuang' && e.id.startsWith('db11-cetom-')
    );
    expect(db11CetomEntries.length).toBe(13);
    expect(
      db11CetomEntries.filter((e) => Boolean(e.verses[0].diplomaticOriginal)).length
    ).toBe(11);
    expect(
      db11CetomEntries
        .filter((e) => !e.verses[0].diplomaticOriginal)
        .every((e) => summarizeEntryFieldProvenance(e).byField.iast === 'derived-reference')
    ).toBe(true);
    expect(
      db11CetomEntries.some((e) =>
        e.verses.some((v) => resolveVerseFieldOrigin(v, 'iast') === 'mixed')
      )
    ).toBe(true);
  });

  it('renders dual-color mixed ProvenanceBadge and 1:1 matching content segments across all mixed verses and summaries', () => {
    // 1. ProvenanceBadge splits mixed label into .prov-part-orig + .prov-part-sep + .prov-part-ref
    const badgeDefaultHtml = renderToStaticMarkup(
      React.createElement(ProvenanceBadge, { state: 'mixed', compact: true })
    );
    expect(badgeDefaultHtml).toContain('prov-origin-badge is-mixed');
    expect(badgeDefaultHtml).toContain('<span class="prov-part-orig">● 原载</span>');
    expect(badgeDefaultHtml).toContain('<span class="prov-part-sep">+</span>');
    expect(badgeDefaultHtml).toContain('<span class="prov-part-ref">◇ 参考</span>');

    const badgeCustomHtml = renderToStaticMarkup(
      React.createElement(ProvenanceBadge, {
        state: 'mixed',
        compact: true,
        customLabel: '◐ 原載(8組<cb:tt>)+重構參考',
      })
    );
    expect(badgeCustomHtml).toContain('prov-part-orig');
    expect(badgeCustomHtml).toContain('● 原載(8組&lt;cb:tt&gt;)');
    expect(badgeCustomHtml).toContain('<span class="prov-part-ref">◇ 重構參考</span>');

    // 2. DB1 Fangshan mixed verse segment resolution (F28n1071_pF28p0141a2301)
    //    Stone-carved Siddhaṃ splits 1:1 into db-original + derived-reference, while Latin IAST stays derived-reference
    const fangshan141 = BUILTIN_DHARANI_CORPUS.find(
      (e) => e.id === 'db1-fangshan-F28n1071_pF28p0141a2301'
    )!;
    // Verse 1: "namas tryadhvikānāṃ" with <cb:tt> ma=莫 (aligned across word-final sandhi -s)
    const v1IastSegs = resolveVerseMixedSegments(fangshan141.verses[0], 'iast');
    expect(v1IastSegs).toEqual([
      { text: 'namas tryadhvikānāṃ', origin: 'derived-reference' },
    ]);
    const v1SidSegs = resolveVerseMixedSegments(fangshan141.verses[0], 'siddham');
    expect(v1SidSegs).toEqual([
      { text: '𑖡', origin: 'derived-reference' },
      { text: '𑖦𑖭𑖿', origin: 'db-original' },
      { text: ' 𑖝𑖿𑖨𑖿𑖧𑖠𑖿𑖪𑖰𑖎𑖯𑖡𑖯𑖽', origin: 'derived-reference' },
    ]);

    // Verse 12: "mahā raśmi sandite" with <cb:tt> ndi=你 (conjunct akṣara kept intact!)
    const v12SidSegs = resolveVerseMixedSegments(fangshan141.verses[11], 'siddham');
    expect(v12SidSegs).toEqual([
      { text: '𑖦𑖮𑖯 𑖨𑖫𑖿𑖦𑖰 𑖭', origin: 'derived-reference' },
      { text: '𑖡𑖿𑖟𑖰', origin: 'db-original' },
      { text: '𑖝𑖸', origin: 'derived-reference' },
    ]);

    // 3. DB11 CEToM Silk Road Brāhmī fragment (psuv67) mixed segment resolution
    const psuv67 = BUILTIN_DHARANI_CORPUS.find((e) => e.id === 'db11-cetom-psuv67')!;
    const psuvSegs = resolveVerseMixedSegments(psuv67.verses[0], 'iast');
    expect(psuvSegs.some((s) => s.origin === 'db-original' && s.text.includes('udakena'))).toBe(
      true
    );
    expect(
      psuvSegs.some((s) => s.origin === 'derived-reference' && s.text.includes('nayanti'))
    ).toBe(true);

    // 4. Full-corpus Golden Invariant across all entries:
    //    Every mixed verse in the entire corpus MUST resolve to BOTH db-original AND derived-reference
    //    segments with 100% lossless text concatenation!
    let checkedMixedCount = 0;
    for (const entry of BUILTIN_DHARANI_CORPUS) {
      for (const verse of entry.verses) {
        const iastOrigin = resolveVerseFieldOrigin(verse, 'iast');
        const siddhamOrigin = resolveVerseFieldOrigin(verse, 'siddham');
        if (iastOrigin !== 'mixed' && siddhamOrigin !== 'mixed') continue;
        const eff = resolveEffectiveVerseFields(verse, false);
        if (eff.iastOrigin === 'mixed') {
          checkedMixedCount++;
          const segs = resolveVerseMixedSegments(verse, 'iast', false);
          expect(segs.some((s) => s.origin === 'db-original')).toBe(true);
          expect(segs.some((s) => s.origin === 'derived-reference')).toBe(true);
          expect(segs.map((s) => s.text).join('')).toBe(eff.iastText);
        }
        if (eff.siddhamOrigin === 'mixed') {
          checkedMixedCount++;
          const segs = resolveVerseMixedSegments(verse, 'siddham', false);
          expect(segs.some((s) => s.origin === 'db-original')).toBe(true);
          expect(segs.some((s) => s.origin === 'derived-reference')).toBe(true);
          expect(segs.map((s) => s.text).join('')).toBe(eff.siddhamText);
        }
      }
    }
    expect(checkedMixedCount).toBeGreaterThan(4000);

    // 5. SSR DOM check on VerseBlock & FullDharaniSummaryCard
    const defaultConfig: ScriptVisibilityConfig = {
      showFullCombinedSummary: true,
      showDevanagari: true,
      showSiddham: true,
      showIast: true,
      showIpa: true,
      showProsodyMeter: false,
      showClassicalZh: true,
      showModernPhoneticZh: true,
      showPhoneticIastBracket: false,
      showMeaningZh: true,
      showMeaningEn: true,
      showWordGloss: false,
    };

    // Genuine Sanskrit manuscript (psuv67) renders mixed db-original + derived-reference spans
    const verseHtml = renderToStaticMarkup(
      React.createElement(VerseBlock, {
        verse: psuv67.verses[0],
        config: defaultConfig,
        isVersePlaying: false,
        activeSyllableIndex: null,
        verseProgress: 0,
        autoScroll: false,
        onPlayVerse: () => {},
        onPlaySyllable: () => {},
      })
    );
    expect(verseHtml).toContain('<span class="prov-seg-orig"');
    expect(verseHtml).toContain('udakena');
    expect(verseHtml).toContain('prov-seg-ref');

    const summaryHtml = renderToStaticMarkup(
      React.createElement(FullDharaniSummaryCard, {
        entry: psuv67,
        config: defaultConfig,
        initialActiveColumn: 'iast',
        onToggleBracketIast: () => {},
      })
    );
    expect(summaryHtml).toContain('prov-part-orig');
    expect(summaryHtml).toContain('prov-part-ref');
    expect(summaryHtml).toContain('prov-seg-orig');
    expect(summaryHtml).toContain('prov-seg-ref');

    // Partial-note Fangshan entry (fangshan141) renders strictly classical Chinese without reverse-reconstructed Sanskrit
    const fangshanSummaryHtml = renderToStaticMarkup(
      React.createElement(FullDharaniSummaryCard, {
        entry: fangshan141,
        config: defaultConfig,
        onToggleBracketIast: () => {},
      })
    );
    const fangshanClassicalJoined = Array.from(
      fangshanSummaryHtml.matchAll(/class="siddham-classical-sub"[^>]*>([^<]*)<\/span>/g)
    )
      .map((m) => m[1])
      .join('')
      .replace(/\s+/g, '');
    expect(fangshanClassicalJoined).toContain(fangshan141.verses[0].classicalTranslitZh);
    expect(fangshanSummaryHtml).not.toContain('stryadhvikānāṃ');

    // Pure Sanskrit GRETIL entry MUST NOT reverse-transliterate to synthetic 古汉语音译 in Summary or VerseBlock
    const gretilHeart = FIRST_SCREEN_CORPUS.find(
      (e) => e.id === 'canonical-gretil-prajnaparamita-hrdaya'
    )!;
    expect(gretilHeart).toBeDefined();
    const gretilSummaryHtml = renderToStaticMarkup(
      React.createElement(FullDharaniSummaryCard, {
        entry: gretilHeart,
        config: defaultConfig,
        onToggleBracketIast: () => {},
      })
    );
    expect(gretilSummaryHtml).not.toContain('古汉语音译');
    expect(gretilSummaryHtml).not.toContain('钵啰枳若');
    const gretilVerseHtml = renderToStaticMarkup(
      React.createElement(VerseBlock, {
        verse: gretilHeart.verses[0],
        config: defaultConfig,
        isVersePlaying: false,
        isLoadingAudio: false,
        activeSyllableIndex: null,
        verseProgress: 0,
        autoScroll: false,
        onPlayVerse: () => {},
        onPlaySyllable: () => {},
      })
    );
    expect(gretilVerseHtml).not.toContain('古汉语音译');
    expect(gretilVerseHtml).not.toContain('syl-tang-zh');
    expect(gretilVerseHtml).not.toContain('古音：');
  });

  it('preserves fieldSources cleanly across compiled authoritative cloud shards and FIRST_SCREEN_CORPUS', () => {
    expect(FIRST_SCREEN_CORPUS.length).toBeGreaterThanOrEqual(20);
    expect(FIRST_SCREEN_CORPUS[0].id).toBe('db1-fangshan-F28n1071_pF28p0006a1401');
    expect(FIRST_SCREEN_CORPUS[0].verses.length).toBe(487);
    expect(FIRST_SCREEN_CORPUS[0].provenance.cbetaInterlinearTokens?.length).toBe(575);
    expect(
      FIRST_SCREEN_CORPUS.some((e) => e.id === 'canonical-gretil-prajnaparamita-hrdaya')
    ).toBe(true);
    for (const entry of FIRST_SCREEN_CORPUS) {
      for (const v of entry.verses) {
        expect(v.fieldSources).toBeDefined();
      }
    }

    const shardDir = path.join(process.cwd(), 'public', 'corpus');
    expect(fs.existsSync(path.join(shardDir, 'shard-curated.json'))).toBe(false);

    const rawGretil = JSON.parse(
      fs.readFileSync(path.join(shardDir, 'shard-gretil.json'), 'utf8')
    ) as DharaniEntry[];
    const hydratedGretil = attachLazyWordsToEntries(rawGretil);

    const rawMp = rawGretil.find((e) => e.id === 'canonical-gretil-mahapratisara-hidas')!;
    expect(rawMp).toBeDefined();
    // Algorithmic modernPhoneticZh should NOT be baked as an explicit redundant property in shard JSON
    expect(Object.prototype.hasOwnProperty.call(rawMp.verses[0], 'modernPhoneticZh')).toBe(false);

    const hydratedMp = hydratedGretil.find(
      (e) => e.id === 'canonical-gretil-mahapratisara-hidas'
    )!;
    const effMp = resolveEffectiveVerseFields(hydratedMp.verses[0], false);
    expect(effMp.iastOrigin).toBe('db-original');
    expect(effMp.modernPhoneticOrigin).toBe('derived-reference');
    expect(effMp.modernPhoneticZh.length).toBeGreaterThan(0);
    expect(effMp.classicalTranslitOrigin).toBe('derived-reference');
    expect(effMp.classicalTranslitZh).toBe('');
    expect(hydratedMp.verses[0].classicalTranslitZh).toBe('');

    // Verify shard-12db.json preserves originalIastTokens on mixed Fangshan verses
    const raw12Db = JSON.parse(
      fs.readFileSync(path.join(shardDir, 'shard-12db.json'), 'utf8')
    ) as DharaniEntry[];
    const hydrated12Db = attachLazyWordsToEntries(raw12Db);
    const hydratedF141 = hydrated12Db.find(
      (e) => e.id === 'db1-fangshan-F28n1071_pF28p0141a2301'
    )!;
    expect(hydratedF141.verses[0].originalIastTokens).toEqual(['ma']);
    expect(resolveVerseMixedSegments(hydratedF141.verses[0], 'siddham')[1]).toEqual({
      text: '𑖦𑖭𑖿',
      origin: 'db-original',
    });
  });

  it('enforces corpus-wide philological & provenance Golden Invariants across all 30-DB corpus entries', () => {
    expect(BUILTIN_DHARANI_CORPUS.length).toBeGreaterThanOrEqual(10000);

    let db1MixedTtTotal = 0;
    let db1MixedTtMatched = 0;
    const commentaryLeakRe = /[（(][^）)]*(?:切|反|去声|上声|平声|入声)[）)]/;
    const bmpCompatRe = /[\uF900-\uFAFF]/;

    for (const entry of BUILTIN_DHARANI_CORPUS) {
      const dbKey = entry.provenance.databaseId || entry.categoryId;
      expect(bmpCompatRe.test(entry.titleZh), `BMP compat char in titleZh of ${entry.id}`).toBe(
        false
      );

      for (const verse of entry.verses) {
        // 1. 100% stone <cb:tt> token alignment across all DB1 Fangshan mixed verses
        if (dbKey === 'db1_fangshan' && verse.originalIastTokens?.length) {
          db1MixedTtTotal += verse.originalIastTokens.length;
          const res = matchIastOriginalAksharaFlags(verse.iast, verse.originalIastTokens);
          db1MixedTtMatched += res.matchedTokenIndices.length;
        }

        const classicalOrigin = resolveVerseFieldOrigin(verse, 'classicalTranslitZh');
        const classicalDesc = Object.getOwnPropertyDescriptor(verse, 'classicalTranslitZh');
        let classicalText = '';
        if (classicalDesc && 'value' in classicalDesc && typeof classicalDesc.value === 'string' && classicalDesc.value.trim()) {
          classicalText = classicalDesc.value.trim();
        }

        // 2. Zero reverse-transliterated classicalTranslitZh on derived-reference verses
        if (classicalOrigin === 'derived-reference') {
          expect(
            verse.classicalTranslitZh,
            `unexpected reverse-transliterated classicalTranslitZh in ${entry.id}#${verse.index}`
          ).toBe('');
        }

        // 3. Zero parenthetical fanqie/tone commentary leaks in db-original classicalTranslitZh
        expect(
          commentaryLeakRe.test(classicalText),
          `commentary leak in classicalTranslitZh of ${entry.id}#${verse.index}: ${classicalText}`
        ).toBe(false);

        // 4. Zero Tibetan EWTS transliteration artifacts in DB9 (RKTS) Sanskrit IAST
        if (dbKey === 'db9_rkts') {
          expect(verse.iast).not.toMatch(/\bye\s+ṅharmā\b|\bsarba|\bbidyā|\bbadzra/i);
        }

        // 5. Zero BMP compatibility ideographs and zero folio-break yaḥkṣa artifacts across all entries
        expect(
          bmpCompatRe.test(classicalText),
          `BMP compat char in ${entry.id}#${verse.index}`
        ).toBe(false);
        expect(
          verse.iast.replace(/\bvayaḥkṣay[a-zāīūṛṝḷḹēōṃḥṅñṭḍṇśṣ]*/gi, ''),
          `yaḥkṣa artifact in ${entry.id}#${verse.index}`
        ).not.toMatch(/yaḥkṣa/i);
      }
    }

    // Wave-2/3/4 added stone <cb:tt> errata & strict verbatim provenance, honestly moving non-verbatim
    // stone errata (tathattā, nidārśane, kru/kro, veṇū/vaiḍū, varuḍa/varuṇa, garuṇa/garuḍa, etc.)
    // out of originalIastTokens into `原刻异文` while maintaining strict 100% alignment.
    expect(db1MixedTtTotal).toBeGreaterThan(7250);
    expect(db1MixedTtMatched).toBe(db1MixedTtTotal);
  });
});
