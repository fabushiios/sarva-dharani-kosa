import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  cleanEsukhiaTibetanSource,
  extractCleanTibetanFromRawSnippet,
  extractWorkIdFromEntryId,
  groupTibetanClausesIntoParagraphs,
  isTibetanDominantText,
  normalizeTibetanUnicode,
  resolveDergeCorpusTextUrl,
  segmentTibetanIntoClauses,
} from '../../src/core/tibetan/tibetanTextCleaner';
import {
  analyzeTibetanSyllables,
  buildTibetanLiturgicalTtsIast,
  buildTibetanVerseEnrichment,
} from '../../src/core/tibetan/tibetanPhonology';
import { analyzeSanskritProsody } from '../../src/core/sanskrit/prosody';
import { buildTibetanVersesFromParagraphs } from '../../src/core/theater/theaterEntryHydrator';
import {
  canChantDharaniEntry,
  resolveEntryScriptLayerPresence,
} from '../../src/core/provenance/fieldProvenanceCore';
import { resolveTheaterVerseDisplay } from '../../src/core/theater/theaterFeed';
import { getLayerDisplayText } from '../../src/core/theater/theaterInterlinear';
import { buildFullMantraWheelModel } from '../../src/components/theater/MantraWheelSvg';
import { getVerseSpeakableIast } from '../../src/services/audio/sanskritAudioEngine';
import {
  hasAssociatedImageFolios,
  resolveTheaterCardKind,
  resolveTheaterCardMeta,
} from '../../src/core/theater/theaterCardKind';
import { buildChantingLineTarget } from '../../src/core/chanting/chantingAlignmentEngine';
import { buildMultiColumnRecitationCard } from '../../src/core/recitation/recitationStageWindow';
import {
  buildSemanticStageWindow,
  buildSemanticTheaterVerseSegments,
  buildTheaterInterlinearPlan,
  DEFAULT_THEATER_STAGE_LAYERS,
  DEFAULT_TIBETAN_LAYER_ORDER,
} from '../../src/core/theater/theaterInterlinear';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  buildUnifiedGlyphLineModel,
  mapHanCharIndexToUnifiedSyllableIndex,
  resolveHanSegmentIndexForCharIndex,
  resolveUnifiedLayerHierarchy,
} from '../../src/core/theater/unifiedGlyphBlocks';
import { TheaterLiveFocalVerse } from '../../src/components/theater/TheaterLiveFocalVerse';
import { extractEntrySiddhamBlocks } from '../../src/services/share/sharePosterRenderer';
import type { DharaniEntry } from '../../src/types/kosaTypes';

const ROOT = path.resolve(__dirname, '../..');

const RAW_D1108_SAMPLE = `[V:101]
[278a.2]པ་རྫོགས་སོ།། {D1108}༄༅། །རྒྱ་གར་སྐད་དུ། རཏྣ་ཏྲི་སྭ་སྟི་གཱ་ཐཱ། བོད་སྐད་དུ། དཀོན་མཆོག་གསུམ་གྱི་བཀྲ་ཤིས་ཀྱི་ཚིགས་སུ་བཅད་པ། དཀོན་མཆོག་གསུམ་ལ་ཕྱག་འཚལ་ལོ། །ཆེ་བའི་ཆེ་མཆོག་
[278a.3]སྟོན་མཆོག་བླ་ན་མེད། །ཆོས་རྗེ་ཉི་མ་རྒྱལ་བའི་བྱིན་བརླབས་ཀྱིས། །བདུད་དང་བགེགས་རིགས་གནོད་པའི་དགྲ་ཞི་སྟེ། །རྟག་ཏུ་དཔལ་གནས་ཉིན་མཚན་བཀྲ་ཤིས་ཤོག །
[278a.4]ཆོས་ཉིད་བདེན་པའི་ཆོས་མཆོག་བླ་ན་མེད། །དམ་ཆོས་བདུད་རྩི་བདེན་
[278a.5]བའི་བྱིན་བརླབས་ཀྱིས། །ཉེས་པའི་སྐྱོན་བྲལ་དགེ་ཚོགས་རྣམ་འཕེལ་བ། །རྟག་ཏུ་དཔལ་གནས་ཉིན་མཚན་བཀྲ་ཤིས་ཤོག །
[278a.6]ནད་མེད་བདེ་སྐྱིད་ལྡན་པར་ཤོག །དཀོན་མཆོག་གསུམ་གྱི་བཀྲ་ཤིས་ཀྱི་ཚིགས་སུ་བཅད་པ། བཅོམ་ལྡན་འདས་ཀྱིས་ཁྱིམ་བདག་དེས་བ་ལ་གསུངས་པ་རྫོགས་{སྷོ,སོ}།། །།རྒྱ་གར་གྱི་མཁན་པོ་ཛི་ན་མི་ཏྲ་དང་།
[V:102]
[1a]
[1a.1]༄༅། །དྲི་མེད་འོད་ཤྲཱི་བཞུགས་སོ།།
[1b.1]{D845}{D845-1}༄༅༅། །རྒྱ་གར་སྐད་དུ། བི་མ་ལ་པྲ་བྷཱ།`;

const RAW_D1109_SAMPLE = `[V:1]
[1b.1]{D1109}༄༅༅། །རྒྱ་གར་སྐད་དུ། བི་ཤིཥྚ་སྟ་བཿ། བོད་སྐད་དུ། ཁྱད་པར་དུ་འཕགས་པའི་བསྟོད་པ། དེ་བཞིན་གཤེགས་པ་ཐམས་ཅད་ལ་ཕྱག་འཚལ་ལོ། །
[3a.6]ཁྱབ་འཇུག་གིས་ནི་སྒྱུ་བྱས་ནས། །
[3b]
[3b.1]པ་བརྒྱ་བྱིན་སྒྲོགས་པར་གྱུར། །
[4a.1]{D1110}༄༅། །རྒྱ་གར་སྐད་དུ།`;

describe('Tibetan Display, Cleaner, Phonology & 48kHz Audio Parity', () => {
  it('bundles Noto Serif Tibetan variable WOFF2 webfont and wires CSS tokens + SW v155', () => {
    const fontPath = path.join(ROOT, 'public/fonts/NotoSerifTibetan-Variable.woff2');
    expect(fs.existsSync(fontPath)).toBe(true);
    const buf = fs.readFileSync(fontPath);
    expect(buf.subarray(0, 4).toString('ascii')).toBe('wOF2');
    expect(buf.byteLength).toBeGreaterThan(100_000);
    expect(buf.byteLength).toBeLessThan(1_500_000);

    const licensePath = path.join(ROOT, 'public/fonts/NotoSerifTibetan-LICENSE.txt');
    expect(fs.existsSync(licensePath)).toBe(true);

    const indexCss = fs.readFileSync(path.join(ROOT, 'src/index.css'), 'utf8');
    expect(indexCss).toContain("font-family: 'Noto Serif Tibetan'");
    expect(indexCss).toContain('/fonts/NotoSerifTibetan-Variable.woff2');

    const tokensCss = fs.readFileSync(path.join(ROOT, 'src/styles/tokens.css'), 'utf8');
    expect(tokensCss).toContain('--font-tibetan:');

    const baseCss = fs.readFileSync(path.join(ROOT, 'src/styles/base.css'), 'utf8');
    expect(baseCss).toContain('.tibetan-glyph');

    const swJs = fs.readFileSync(path.join(ROOT, 'public/sw.js'), 'utf8');
    expect(swJs).toContain("const SW_VERSION = 'v155';");
  });

  it('cleans Esukhia/Derge apparatus, slices exact work boundaries, and rejoins broken folio lines', () => {
    const cleanedD1108 = cleanEsukhiaTibetanSource(RAW_D1108_SAMPLE, 'D1108');
    expect(cleanedD1108).not.toContain('[V:101]');
    expect(cleanedD1108).not.toContain('[278a.2]');
    expect(cleanedD1108).not.toContain('[278a.3]');
    expect(cleanedD1108).not.toContain('{D1108}');
    expect(cleanedD1108).not.toContain('{D845}');
    expect(cleanedD1108).not.toContain('སྷོ');
    expect(cleanedD1108).not.toContain('དྲི་མེད་འོད་ཤྲཱི');
    expect(cleanedD1108).toContain('རྫོགས་སོ');
    expect(cleanedD1108).toContain('ཆེ་མཆོག་སྟོན་མཆོག'); // joined across [278a.3]
    expect(cleanedD1108).toContain('བདེན་བའི་བྱིན་བརླབས་ཀྱིས'); // joined across [278a.5]
    expect(cleanedD1108.startsWith('༄༅། །')).toBe(true);

    const cleanedD1109 = cleanEsukhiaTibetanSource(RAW_D1109_SAMPLE, 'D1109');
    expect(cleanedD1109).not.toContain('{D1109}');
    expect(cleanedD1109).not.toContain('{D1110}');
    expect(cleanedD1109).not.toContain('[3b]');
    expect(cleanedD1109).not.toContain('[3b.1]');
    expect(cleanedD1109).toContain('ཁྱད་པར་དུ་འཕགས་པའི་བསྟོད་པ');

    // Deprecated precomposed Tibetan NFC decomposition
    expect(normalizeTibetanUnicode('\u0F57\u0F43')).toBe('\u0F56\u0FB7\u0F42\u0FB7');

    // Work id & URL resolver
    expect(extractWorkIdFromEntryId('db26-tengyur-D1108')).toBe('D1108');
    expect(resolveDergeCorpusTextUrl('D1108')).toContain('/kangyur/D1108.txt');
    expect(resolveDergeCorpusTextUrl('D1109')).toContain('/tengyur/D1109.txt');
  });

  it('extracts clean Tibetan from DB26 rawSnippet without Chinese metadata headers', () => {
    const rawSnippet = [
      '【藏文经题】དཀོན་མཆོག་གསུམ་གྱི་བཀྲ་ཤིས་ཀྱི་ཚིགས་སུ་བཅད་པ',
      '【威利转写】dkon mchog gsum gyi bkra shis',
      '【德格藏文原典节录】༄༅། །རྒྱ་གར་སྐད་དུ། རཏྣ་ཏྲི་སྭ་སྟི་གཱ་ཐཱ།',
    ].join('\n');
    const extracted = extractCleanTibetanFromRawSnippet(rawSnippet, 'D1108');
    expect(extracted).not.toContain('【藏文经题】');
    expect(extracted).not.toContain('dkon mchog');
    expect(isTibetanDominantText(extracted)).toBe(true);
    expect(extracted).toContain('རཏྣ་ཏྲི་སྭ་སྟི་གཱ་ཐཱ');
  });

  it('segments D1108 into clean rhythmic clauses and groups paragraphs cleanly for 原典', () => {
    const cleaned = cleanEsukhiaTibetanSource(RAW_D1108_SAMPLE, 'D1108');
    const clauses = segmentTibetanIntoClauses(cleaned, 11);
    expect(clauses.length).toBeGreaterThanOrEqual(8);
    for (const c of clauses) {
      expect(c).not.toMatch(/[\[\]{}]/);
      expect(c.length).toBeGreaterThan(2);
    }
    const paras = groupTibetanClausesIntoParagraphs(clauses, 4);
    expect(paras.length).toBeGreaterThanOrEqual(2);
    expect(paras[0].kind).toBe('head');
  });

  it('guarantees strict 1-to-1 syllable alignment with analyzeSanskritProsody across D1108, D1109 & classic mantras', () => {
    const samples = [
      ...segmentTibetanIntoClauses(cleanEsukhiaTibetanSource(RAW_D1108_SAMPLE, 'D1108'), 11),
      ...segmentTibetanIntoClauses(cleanEsukhiaTibetanSource(RAW_D1109_SAMPLE, 'D1109'), 11),
      'ཨོཾ་མ་ཎི་པདྨེ་ཧཱུྃ',
      'བཛྲ་གུ་རུ་པདྨ་སིདྡྷི་ཧཱུྃ',
      'རཏྣ་ཏྲི་སྭ་སྟི་གཱ་ཐཱ',
    ];
    for (const clause of samples) {
      const enr = buildTibetanVerseEnrichment(clause);
      expect(enr.syllables.length).toBeGreaterThan(0);
      expect(analyzeSanskritProsody(enr.tibetanTtsIast).length).toBe(enr.syllables.length);
      for (const syl of enr.syllables) {
        expect(syl.wylie.length).toBeGreaterThan(0);
        expect(syl.phoneticLatin.length).toBeGreaterThan(0);
        expect(syl.phoneticZh.length).toBeGreaterThan(0);
        expect(syl.ipa.length).toBeGreaterThan(0);
        expect(analyzeSanskritProsody(syl.ttsIast).length).toBe(1);
      }
    }

    const mani = buildTibetanVerseEnrichment('ཨོཾ་མ་ཎི་པདྨེ་ཧཱུྃ');
    expect(mani.modernPhoneticZh).toContain('嗡');
    expect(mani.modernPhoneticZh).toContain('吽');
    expect(mani.tibetanPhoneticLatin).toContain('oṃ');
    expect(mani.tibetanPhoneticLatin).toContain('hūṃ');

    const ratna = analyzeTibetanSyllables('རཏྣ་ཏྲི་སྭ་སྟི་གཱ་ཐཱ');
    expect(ratna.length).toBe(7);
    expect(ratna.map((s) => s.phoneticLatin).join(' ')).toBe('ra tna tri sva sti gā thā');
  });

  it('hydrates Tibetan entries with zero fabricated Sanskrit, full layer presence, chantability, and Tibetan Mantra Wheel rings', () => {
    const cleaned = cleanEsukhiaTibetanSource(RAW_D1108_SAMPLE, 'D1108');
    const verses = buildTibetanVersesFromParagraphs('db26-tengyur-D1108', [cleaned], 'D1108');
    expect(verses.length).toBeGreaterThan(5);
    for (const v of verses) {
      expect(v.iast).toBe('');
      expect(v.classicalTranslitZh).toBe('');
      expect(v.diplomaticOriginal).toBeTruthy();
      expect(v.tibetanPhoneticLatin).toBeTruthy();
      expect(v.tibetanWylie).toBeTruthy();
      expect(v.tibetanTtsIast).toBeTruthy();
      expect(v.modernPhoneticZh).toBeTruthy();
      expect(getVerseSpeakableIast(v)).toBe(v.tibetanTtsIast);
    }

    const entry: DharaniEntry = {
      id: 'db26-tengyur-D1108',
      titleZh: '【DB26·德格甘珠尔 D1108】Ratna tri sva sti gāthā',
      titleSanskritIast: 'Ratna tri sva sti gāthā',
      titleEnglish: 'Derge Kangyur Toh 1108 (D1108)',
      categoryId: 'global-12db-canon',
      taishoNo: 'Toh 1108 / D1108',
      translatorZh: '德格版 · BDRC/Esukhia',
      sutraSourceZh: '甘珠尔吉祥赞 (Toh 1108)',
      deityZh: 'དཀོན་མཆོག་གསུམ་གྱི་བཀྲ་ཤིས་ཀྱི་ཚིགས་སུ་བཅད་པ',
      meritsAndSummaryZh: 'test',
      recitationTipsZh: 'test',
      provenance: {
        sourceType: 'GLOBAL-12DB',
        databaseId: 'db26_bdrc_openpecha',
        editionCitation: 'Derge D1108',
        manuscriptNotesZh: 'test',
      },
      verses,
    };

    expect(canChantDharaniEntry(entry)).toBe(true);
    const presence = resolveEntryScriptLayerPresence(entry.verses);
    expect(presence.tibetan).toBe(true); // 藏文原文层
    expect(presence.siddham).toBe(true); // 可选衍生悉昙转写层（字层中开启）
    expect(presence.iast).toBe(true); // 罗马音
    expect(presence.phonetic).toBe(true); // 藏音拼读
    expect(presence.devanagari).toBe(true); // 威利 EWTS
    expect(presence.classical).toBe(false);

    const disp = resolveTheaterVerseDisplay(verses[0]);
    expect(disp.tibetan).toBe(verses[0].diplomaticOriginal);
    expect(disp.iast).toBe('');
    expect(getLayerDisplayText(disp, 'tibetan')).toBe(verses[0].diplomaticOriginal);
    expect(/[\u{11580}-\u{115FF}]/u.test(disp.siddham)).toBe(true);
    expect(getLayerDisplayText(disp, 'siddham')).toBe(disp.siddham);
    expect(getLayerDisplayText(disp, 'iast')).toBe(verses[0].tibetanPhoneticLatin);
    expect(getLayerDisplayText(disp, 'phonetic')).toBe(verses[0].modernPhoneticZh);
    expect(getLayerDisplayText(disp, 'devanagari')).toBe(verses[0].tibetanWylie);

    const wheel = buildFullMantraWheelModel(entry);
    expect(wheel.fullRings.length).toBeGreaterThan(0);
    expect(wheel.fullRings.every((r) => r.scriptClass === 'mw-ring-tibetan')).toBe(true);
    expect(wheel.fullRings.some((r) => /[\u0F00-\u0FFF]/.test(r.text))).toBe(true);
  });

  it('produces accurate EWTS Wylie with inherent root/Sanskrit a and keeps Derge IIIF works on chanting stage', () => {
    const header = analyzeTibetanSyllables('རྒྱ་གར་སྐད་དུ། རཏྣ་ཏྲི་སྭ་སྟི་གཱ་ཐཱ།');
    expect(header.map((s) => s.wylie)).toEqual([
      'rgya',
      'gar',
      'skad',
      'du',
      'ra',
      't+na',
      'tri',
      'swa',
      'sti',
      'gA',
      'thA',
    ]);
    expect(analyzeTibetanSyllables('དཔལ').map((s) => s.wylie)).toEqual(['dpal']);
    expect(analyzeTibetanSyllables('གཡས').map((s) => s.wylie)).toEqual(['g.yas']);

    const d1109WithManifest: DharaniEntry = {
      id: 'db26-tengyur-D1109',
      titleZh: '【DB26·德格丹珠尔 D1109】Viśiṣṭa stavaḥ',
      titleSanskritIast: 'Viśiṣṭa stavaḥ',
      titleEnglish: 'Derge Tengyur Toh 1109 (D1109)',
      categoryId: 'global-12db-canon',
      taishoNo: 'Toh 1109 / D1109',
      translatorZh: '德格版 · BDRC/Esukhia',
      sutraSourceZh: '丹珠尔赞颂部 (Toh 1109)',
      deityZh: 'ཁྱད་པར་དུ་འཕགས་པའི་བསྟོད་པ',
      meritsAndSummaryZh: 'test',
      recitationTipsZh: 'test',
      provenance: {
        sourceType: 'GLOBAL-12DB',
        databaseId: 'db26_bdrc_openpecha',
        editionCitation: 'Derge D1109',
        manuscriptNotesZh: 'test',
        gretilRawUrl: 'https://iiifpres.bdrc.io/bdr:I1KG12650/manifest',
      },
      verses: [],
    };
    expect(hasAssociatedImageFolios(d1109WithManifest)).toBe(true);
    expect(resolveTheaterCardKind(d1109WithManifest)).toBe('source-text');
    const meta = resolveTheaterCardMeta(d1109WithManifest);
    expect(meta.hasImageFolios).toBe(true);
    expect(meta.badgeZh).toBe('藏文原典 · 附高清图卷');
  });

  it('parses anusvara & visarga, detects Sanskrit title segments, and avoids 阿 fallback on Sanskrit conjuncts', () => {
    // Anusvara (ཾ) & visarga (ཿ) must NOT be swallowed as vowels
    expect(analyzeTibetanSyllables('རཾ').map((s) => s.phoneticLatin)).toEqual(['raṃ']);
    expect(analyzeTibetanSyllables('བཿ').map((s) => s.phoneticLatin)).toEqual(['baḥ']);
    expect(analyzeTibetanSyllables('བཿ').map((s) => s.wylie)).toEqual(['baH']);
    expect(analyzeTibetanSyllables('ནམཿ').map((s) => s.phoneticLatin.toLowerCase()).join('')).toContain('ḥ');
    expect(analyzeTibetanSyllables('སྭཱ་ཧཱཾ').map((s) => s.phoneticLatin)).toEqual(['svā', 'hāṃ']);

    // D1109 Sanskrit title after `རྒྱ་གར་སྐད་དུ།`
    const d1109Header = analyzeTibetanSyllables('༄༅༅། །རྒྱ་གར་སྐད་དུ། བི་ཤིཥྚ་སྟ་བཿ།');
    expect(d1109Header.map((s) => s.tibetan)).toEqual([
      'རྒྱ',
      'གར',
      'སྐད',
      'དུ',
      'བི',
      'ཤི',
      'ཥྚ',
      'སྟ',
      'བཿ',
    ]);
    const shta = d1109Header.find((s) => s.tibetan === 'ཥྚ')!;
    expect(shta.phoneticLatin).toBe('ṣṭa');
    expect(shta.phoneticZh).toBe('吒');
    expect(shta.phoneticZh).not.toBe('阿');
    expect(shta.wylie).toBe('Sh+Ta');

    const sta = d1109Header.find((s) => s.tibetan === 'སྟ')!;
    expect(sta.phoneticLatin).toBe('sta');
    expect(sta.phoneticZh).toBe('答');

    const bah = d1109Header.find((s) => s.tibetan === 'བཿ')!;
    expect(bah.phoneticLatin).toBe('baḥ');
    expect(bah.phoneticZh).toBe('巴');
    expect(bah.wylie).toBe('baH');

    // Ends Sanskrit segment cleanly on `བོད`
    const fullHeader = analyzeTibetanSyllables('རྒྱ་གར་སྐད་དུ། བི་ཤིཥྚ་སྟ་བཿ། བོད་སྐད་དུ།');
    const bod = fullHeader.find((s) => s.tibetan === 'བོད')!;
    expect(bod.isSanskritLoan).toBe(false);
    expect(bod.phoneticLatin).toBe('bö');

    // Zero '阿' fallbacks across common Sanskrit conjuncts in Tibetan script
    const conjunctSamples = [
      'ཥྚ', 'ཀྵ', 'ཛྙ', 'པྲ', 'བྷ', 'དྷ', 'གྷ', 'ཤྲ', 'སྭ', 'སྟ',
      'ནྡྷ', 'མྦྷ', 'ཎྜ', 'ཙྪ', 'ཏྠ', 'སྟི', 'ཀྲ', 'གྲ', 'ཏྲ', 'དྲ',
    ];
    for (const conj of conjunctSamples) {
      const syls = analyzeTibetanSyllables(`རྒྱ་གར་སྐད་དུ། ${conj}།`);
      const target = syls[syls.length - 1];
      expect(target.phoneticZh, `Conjunct ${conj} (${target.phoneticLatin}) should not fall back to 阿`).not.toBe('阿');
    }
  });

  it('provides 1-to-1 Tibetan parity in 念诵 (chanting), 背诵 (recitation), and 分享 (share poster blocks)', () => {
    const clause = '༄༅༅། །རྒྱ་གར་སྐད་དུ། བི་ཤིཥྚ་སྟ་བཿ།';
    const verses = buildTibetanVersesFromParagraphs('db26-tengyur-D1109', [clause], 'D1109');
    expect(verses.length).toBeGreaterThan(0);

    const activeLayers = {
      ...DEFAULT_THEATER_STAGE_LAYERS,
      siddham: true,
      iast: true,
      phonetic: true,
      devanagari: true,
      classical: false,
      meaning: false,
    };
    const win = buildSemanticStageWindow({
      verses,
      focusVerseIdx: 0,
      focusSegmentIdx: 0,
      layers: activeLayers,
    });
    expect(win.focalSegments.length).toBeGreaterThan(0);
    const focalSeg = win.focalSegments[0];
    const expectedLen = analyzeTibetanSyllables(verses[0].diplomaticOriginal!).length;

    // 1. Voice Follow-Along (念诵)
    const chantingTarget = buildChantingLineTarget(focalSeg);
    expect(chantingTarget.trackingMode).toBe('syllable');
    expect(chantingTarget.units.length).toBe(expectedLen);
    expect(chantingTarget.units.some((u) => u.displayByLayer.siddham.includes('ཥྚ'))).toBe(true);
    expect(chantingTarget.units.find((u) => u.displayByLayer.siddham.includes('ཥྚ'))?.displayByLayer.phonetic).toBe('吒');

    // 2. Recitation Flashcard (背诵)
    const reciteCard = buildMultiColumnRecitationCard(
      focalSeg,
      ['siddham', 'iast', 'phonetic', 'devanagari'],
      0
    );
    expect(reciteCard.tokensByLayer.siddham?.length).toBe(expectedLen);
    expect(reciteCard.tokensByLayer.iast?.length).toBe(expectedLen);
    expect(reciteCard.tokensByLayer.phonetic?.length).toBe(expectedLen);
    expect(reciteCard.tokensByLayer.devanagari?.length).toBe(expectedLen);
    expect(reciteCard.unifiedTiles.length).toBe(expectedLen);

    // 3. Share Poster (分享)
    const mockEntry: DharaniEntry = {
      id: 'db26-tengyur-D1109',
      titleZh: '【DB26·德格丹珠尔 D1109】Viśiṣṭa stavaḥ',
      titleSanskritIast: 'Viśiṣṭa stavaḥ',
      titleEnglish: 'Viśiṣṭa stavaḥ',
      categoryId: 'global-12db-canon',
      taishoNo: 'Toh 1109 / D1109',
      translatorZh: '德格版 · BDRC/Esukhia',
      sutraSourceZh: '丹珠尔赞颂部',
      deityZh: 'Viśiṣṭa stavaḥ',
      meritsAndSummaryZh: 'test',
      recitationTipsZh: 'test',
      provenance: {
        sourceType: 'GLOBAL-12DB',
        databaseId: 'db26_bdrc_openpecha',
        editionCitation: 'Derge D1109',
        manuscriptNotesZh: 'test',
      },
      verses,
    };
    const blocks = extractEntrySiddhamBlocks(mockEntry, [0], false);
    expect(blocks.length).toBe(expectedLen);
    expect(blocks.some((b) => b.siddham.includes('ཥྚ') && b.iast === 'ṣṭa' && b.modernZh === '吒' && b.devanagari === 'Sh+Ta')).toBe(true);
  });

  it('keeps hybrid Tibetan+Sanskrit entries (D1516) Tibetan-primary by default and supports drag-reordering siddham/classical to #1 with matching pronunciation', () => {
    const d1516Verse = {
      id: 'd1516-v0',
      order: 1,
      iast: 'oṃ āḥ sthā nāṃ me rakṣa hūṃ',
      diplomaticOriginal: 'ཨོཾ་ཨཱཿསྠཱ་ནཱཾ་མེ་རཀྵ་ཧཱུཾ',
      modernPhoneticZh: '嗡 啊 斯塔 南 梅 惹克沙 吽',
      classicalTranslitZh: '唵 阿 悉他 喃 弭 啰乞叉 吽',
      meaningZh: '守护我处',
      words: [],
    };

    // 1. Both authentic Sanskrit AND Tibetan layers are preserved in display & presence
    const disp = resolveTheaterVerseDisplay(d1516Verse);
    expect(disp.tibetan).toBe(d1516Verse.diplomaticOriginal);
    expect(disp.iast).toBe(d1516Verse.iast);
    expect(/[\u{11580}-\u{115FF}]/u.test(disp.siddham)).toBe(true);
    expect(disp.classicalZh).toBe(d1516Verse.classicalTranslitZh);
    expect(disp.meaningZh).toBe(d1516Verse.meaningZh);

    const presence = resolveEntryScriptLayerPresence([d1516Verse]);
    expect(presence.tibetan).toBe(true);
    expect(presence.siddham).toBe(true);
    expect(presence.iast).toBe(true);
    expect(presence.phonetic).toBe(true);
    expect(presence.classical).toBe(true);

    // 2. Default Tibetan-primary hierarchy puts tibetan at #1
    const tibFirst = resolveUnifiedLayerHierarchy(
      ['tibetan', 'siddham', 'phonetic', 'iast', 'classical'],
      false,
      DEFAULT_TIBETAN_LAYER_ORDER
    );
    expect(tibFirst.primaryLayer).toBe('tibetan');
    expect(tibFirst.topLayer).toBe('iast');
    expect(tibFirst.bottomLayers).toEqual(['phonetic', 'siddham', 'classical']);

    // 3. Dragging siddham to #1 matches screenshot: huge Siddhaṃ, IAST ruby above, Tibetan/phonetic below
    const sidFirst = resolveUnifiedLayerHierarchy(
      ['tibetan', 'siddham', 'phonetic', 'iast', 'classical'],
      false,
      ['siddham', 'tibetan', 'phonetic', 'iast', 'devanagari', 'classical', 'meaning']
    );
    expect(sidFirst.primaryLayer).toBe('siddham');
    expect(sidFirst.topLayer).toBe('iast');
    expect(sidFirst.bottomLayers).toEqual(['tibetan', 'phonetic', 'classical']);

    // 4. Dragging classical Han to #1 clears topLayer so 古汉字 sits huge on top & ALL others stack below
    const hanFirst = resolveUnifiedLayerHierarchy(
      ['tibetan', 'siddham', 'phonetic', 'iast', 'classical'],
      false,
      ['classical', 'siddham', 'phonetic', 'iast', 'tibetan', 'devanagari', 'meaning']
    );
    expect(hanFirst.primaryLayer).toBe('classical');
    expect(hanFirst.topLayer).toBeNull();
    expect(hanFirst.bottomLayers).toEqual(['siddham', 'phonetic', 'iast', 'tibetan']);

    // 5. buildUnifiedGlyphLineModel populates Tibetan atoms on hybrid D1516 when showTibetan is ON
    const layers = {
      ...DEFAULT_THEATER_STAGE_LAYERS,
      showTibetan: true,
      showSiddham: true,
      showIast: true,
      showModernPhoneticZh: true,
    };
    const plan = buildTheaterInterlinearPlan(d1516Verse, disp, layers);
    const model = buildUnifiedGlyphLineModel({
      verse: d1516Verse,
      display: disp,
      plan,
      layers,
      preferredOrder: DEFAULT_TIBETAN_LAYER_ORDER,
    });
    expect(model.hierarchy.primaryLayer).toBe('tibetan');
    expect(model.atoms.length).toBeGreaterThan(0);
    expect(model.atoms.some((a) => /[\u0F00-\u0FFF]/.test(a.textByLayer.tibetan || ''))).toBe(true);

    // 6. Audio routing returns Tibetan phonology when preferTibetan=true, Sanskrit IAST when false
    const tibSpeakable = getVerseSpeakableIast(d1516Verse, true);
    const sktSpeakable = getVerseSpeakableIast(d1516Verse, false);
    expect(sktSpeakable).toBe(d1516Verse.iast);
    expect(tibSpeakable.length).toBeGreaterThan(0);
    expect(tibSpeakable).not.toBe(sktSpeakable);
  });

  it('advances 古汉字 unified-atom highlight and segment index in sync with hanActiveCharIndex (incl. 二合 glosses)', () => {
    // 1. 大白伞盖 single-segment verse: 曩莫阿曩誐弭南 (7 Han chars -> 7 atoms)
    const usnisaVerse = {
      id: 'usnisa-v9',
      order: 9,
      iast: 'namaḥ anāgaminām',
      modernPhoneticZh: '拿 玛赫 阿 拿 嘎 米 南',
      classicalTranslitZh: '曩莫阿曩誐弭南',
      meaningZh: '',
      words: [],
    };
    const uLayers = {
      ...DEFAULT_THEATER_STAGE_LAYERS,
      showClassicalZh: true,
      showSiddham: true,
      showModernPhoneticZh: true,
      showIast: true,
    };
    const uDisplay = resolveTheaterVerseDisplay(usnisaVerse);
    const uPlan = buildTheaterInterlinearPlan(usnisaVerse, uDisplay, uLayers);
    const uModel = buildUnifiedGlyphLineModel({
      verse: usnisaVerse,
      display: uDisplay,
      plan: uPlan,
      layers: uLayers,
      preferredOrder: ['classical', 'siddham', 'phonetic', 'iast'],
    });
    const walkedSyls = [0, 1, 2, 3, 4, 5, 6].map((charIdx) =>
      mapHanCharIndexToUnifiedSyllableIndex({
        fullClassicalText: usnisaVerse.classicalTranslitZh,
        hanActiveCharIndex: charIdx,
        atoms: uModel.atoms,
        isMantraContext: true,
      })
    );
    expect(walkedSyls.length).toBe(7);
    expect(new Set(walkedSyls).size).toBeGreaterThanOrEqual(5);
    expect(walkedSyls[0]).toBe(uModel.atoms[0].firstSylIndex);
    expect(walkedSyls[6]).toBe(uModel.atoms[uModel.atoms.length - 1].firstSylIndex);

    // 2. Render TheaterLiveFocalVerse with hanActiveCharIndex = 0, 1, 2 -> spoken 古汉字 advances
    const renderAt = (charIdx: number) =>
      renderToStaticMarkup(
        React.createElement(TheaterLiveFocalVerse, {
          verse: usnisaVerse,
          display: uDisplay,
          layers: uLayers,
          layerOrder: ['classical', 'siddham', 'phonetic', 'iast'],
          isPlaying: true,
          hanScriptureId: 'usnisa-test',
          hanClauseIndex: 0,
          hanActiveCharIndex: charIdx,
          hanFullClauseText: usnisaVerse.classicalTranslitZh,
          onPlaySingleSyllable: () => {},
        })
      );
    const html0 = renderAt(0);
    const html1 = renderAt(1);
    const html2 = renderAt(2);
    expect(html0).toMatch(/theater-k-tok is-classical is-spoken[^>]*>[\s\S]*?曩/);
    expect(html1).toMatch(/theater-k-tok is-classical is-spoken[^>]*>[\s\S]*?莫/);
    expect(html2).toMatch(/theater-k-tok is-classical is-spoken[^>]*>[\s\S]*?阿/);

    // 3. Multi-segment 大悲咒 with (二合) gloss: seg 0 = 曩謨囉怛曩, seg 1 = 怛囉夜野
    const dabeizhouFull = '曩謨囉怛曩(二合)怛囉(二合)夜野';
    const segs = [
      { display: { classicalZh: '曩謨囉怛曩(二合)' } },
      { display: { classicalZh: '怛囉(二合)夜野' } },
    ];
    expect(
      resolveHanSegmentIndexForCharIndex({
        fullClassicalText: dabeizhouFull,
        hanActiveCharIndex: 0,
        segments: segs,
        isMantraContext: true,
      })
    ).toBe(0);
    expect(
      resolveHanSegmentIndexForCharIndex({
        fullClassicalText: dabeizhouFull,
        hanActiveCharIndex: 4,
        segments: segs,
        isMantraContext: true,
      })
    ).toBe(0);
    expect(
      resolveHanSegmentIndexForCharIndex({
        fullClassicalText: dabeizhouFull,
        hanActiveCharIndex: 9,
        segments: segs,
        isMantraContext: true,
      })
    ).toBe(1);
  });

  it('preserves Tibetan across all semantic segments of D1516 v2 and produces authentic Tibetan liturgical mantra pronunciation', () => {
    const d1516V2 = {
      id: 'db26-tengyur-D1516-v3',
      index: 3,
      iast: 'oṃ suṃ bha ni suṃ bha kā yi kaṃ hūṃ hūṃ phaṭ',
      diplomaticOriginal: 'ཨོཾ་སུཾ་བྷ་ནི་སུཾ་བྷ་ཀཱ་ཡི་ཀཾ་ཧཱུཾ་ཧཱུཾ་ཕཊ',
      modernPhoneticZh: '嗡 孙 巴 尼 孙 巴 嘎 伊 甘 吽 吽 帕',
      classicalTranslitZh: '',
      meaningZh: '',
      words: [],
    };
    const disp = resolveTheaterVerseDisplay(d1516V2);
    const segs = buildSemanticTheaterVerseSegments({
      verse: d1516V2,
      verseIdx: 2,
      display: disp,
      layers: {
        ...DEFAULT_THEATER_STAGE_LAYERS,
        showTibetan: true,
        showSiddham: false,
        showIast: true,
        showModernPhoneticZh: true,
      },
    });
    expect(segs.length).toBeGreaterThanOrEqual(2);
    for (const seg of segs) {
      expect(seg.display.tibetan?.trim().length || 0).toBeGreaterThan(0);
    }
    expect(segs[0].display.tibetan).toContain('ཨོཾ་སུཾ་བྷ');
    expect(segs[segs.length - 1].display.tibetan).toContain('ཕཊ');
    const joinedTibSyls = segs.flatMap((s) => analyzeTibetanSyllables(s.display.tibetan || ''));
    expect(joinedTibSyls.length).toBe(12);

    // Liturgical Tibetan chant phonology differs authentically from Classical Sanskrit IAST
    const tibLit = buildTibetanLiturgicalTtsIast(d1516V2.diplomaticOriginal);
    expect(tibLit).toBe('oṃ suṅ ba ni suṅ ba kā yi kaṅ hūṅ hūṅ pe');
    expect(analyzeSanskritProsody(tibLit).length).toBe(12);
    expect(getVerseSpeakableIast(d1516V2, true)).toBe(tibLit);
    expect(getVerseSpeakableIast(d1516V2, false)).toBe(d1516V2.iast);

    // Verify additional iconic liturgical mantra forms (āḥ→ā, svāhā→sohā, dme→me, kṣa→śa, rva→va, sthā→tā)
    expect(buildTibetanLiturgicalTtsIast('ཨོཾ་ཨཱཿསྠཱ་ནཱཾ་མེ་རཀྵ་ཧཱུཾ')).toBe(
      'oṃ ā tā nāṅ me ra śa hūṅ'
    );
    expect(buildTibetanLiturgicalTtsIast('ཨོཾ་མ་ཎི་པདྨེ་ཧཱུྃ')).toBe('oṃ ma ni pa me hūṅ');
    expect(buildTibetanLiturgicalTtsIast('སྭཱ་ཧཱ')).toBe('so hā');
  });
});
