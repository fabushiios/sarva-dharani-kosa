import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { FIRST_SCREEN_CORPUS } from '../../src/data/firstScreenCorpus';
import type { DharaniVerse } from '../../src/types/kosaTypes';
import {
  mapAksharaIastSequenceToPhonetics,
  mapSyllableToChinesePhonetics,
  parsePhoneticRichSegments,
} from '../../src/core/sanskrit/phoneticMapper';
import {
  resolveDevanagariAksharaIastRuby,
  resolveSiddhamAksharaIastRuby,
} from '../../src/core/sanskrit/translitPlaybackAlign';
import { resolveTheaterVerseDisplay } from '../../src/core/theater/theaterFeed';
import {
  buildSemanticTheaterVerseSegments,
  buildTheaterInterlinearPlan,
  type TheaterStageLayerFlags,
} from '../../src/core/theater/theaterInterlinear';
import { buildUnifiedGlyphLineModel } from '../../src/core/theater/unifiedGlyphBlocks';
import { buildMultiColumnRecitationCard } from '../../src/core/recitation/recitationStageWindow';
import {
  alignTranscriptToChantingLine,
  buildChantingLineTarget,
  createInitialLineProgress,
  getMandarinPinyinsForChar,
} from '../../src/core/chanting/chantingAlignmentEngine';
import {
  compileSyllablePronunciation,
} from '../../src/core/chanting/phonetic/pronunciationLexicon';
import { PHONE_CLASS_LABELS } from '../../src/core/chanting/phonetic/phoneInventory';
import { TheaterLiveFocalVerse } from '../../src/components/theater/TheaterLiveFocalVerse';
import { VerseBlock } from '../../src/components/reader/VerseBlock';
import { DEFAULT_SCRIPT_CONFIG } from '../../src/services/storage/storageService';

const SIDDHAM_PHONETIC_LAYERS: TheaterStageLayerFlags = {
  showSiddham: true,
  showModernPhoneticZh: true,
  showIast: true,
  showClassicalZh: false,
  showDevanagari: false,
  showMeaningZh: false,
};

const DEVANAGARI_PHONETIC_LAYERS: TheaterStageLayerFlags = {
  showSiddham: false,
  showModernPhoneticZh: true,
  showIast: true,
  showClassicalZh: false,
  showDevanagari: true,
  showMeaningZh: false,
};

const PROSODIC_ONLY_LAYERS: TheaterStageLayerFlags = {
  showSiddham: false,
  showModernPhoneticZh: true,
  showIast: true,
  showClassicalZh: false,
  showDevanagari: false,
  showMeaningZh: false,
};

function makeVerse(iast: string, id = 'ak-test-v1'): DharaniVerse {
  const base = FIRST_SCREEN_CORPUS[0].verses[0];
  return {
    ...base,
    id,
    index: 1,
    iast,
    siddhamOriginal: '',
    devanagariOriginal: '',
    modernPhoneticZh: '',
    classicalTranslitZh: '',
    meaningZh: '',
    words: [],
    fieldSources: {
      iast: 'db-original',
      siddham: 'derived-reference',
      devanagari: 'derived-reference',
      modernPhoneticZh: 'derived-reference',
      classicalTranslitZh: 'derived-reference',
      meaningZh: 'derived-reference',
    },
  };
}

function countFullCoreChars(phonetic: string): number {
  let count = 0;
  for (const seg of parsePhoneticRichSegments(phonetic)) {
    if (seg.kind !== 'normal') continue;
    for (const ch of Array.from(seg.text)) {
      if (/[\u3400-\u9FFF\uF900-\uFAFF]/.test(ch)) {
        count += 1;
      }
    }
  }
  return count;
}

describe('Orthographic Akṣara ↔ Phonetic Alignment & Pronunciation Integrity', () => {
  it('aligns pratyutpannebhyaḥ 1-to-1 across Siddhaṃ, Devanāgarī, Prosodic, Recitation, Chanting, and UI views', () => {
    const verse = makeVerse('pratyutpannebhyaḥ', 'ak-align-v4');
    const display = resolveTheaterVerseDisplay(verse, false);

    // 1. Unified Theater with Siddhaṃ primary (user screenshot exact scenario)
    const sidPlan = buildTheaterInterlinearPlan(verse, display, SIDDHAM_PHONETIC_LAYERS);
    const sidModel = buildUnifiedGlyphLineModel({
      verse,
      display,
      plan: sidPlan,
      layers: SIDDHAM_PHONETIC_LAYERS,
    });
    expect(sidModel.hierarchy.primaryLayer).toBe('siddham');
    expect(sidModel.atoms.map((a) => a.textByLayer.iast)).toEqual([
      'pra',
      'tyu',
      'tpa',
      'nne',
      'bhyaḥ',
    ]);
    expect(sidModel.atoms.map((a) => a.iastToSpeak)).toEqual([
      'pra',
      'tyu',
      'tpa',
      'nne',
      'bhyaḥ',
    ]);
    expect(sidModel.atoms.map((a) => a.textByLayer.phonetic)).toEqual([
      '₍普₎啦',
      '₍蒂₎尤',
      '₍特₎巴',
      '₍恩₎内',
      '₍比₎呀₍赫₎',
    ]);
    // Every Siddhaṃ akṣara ruby matches atom.textByLayer.iast identically
    for (const atom of sidModel.atoms) {
      expect(resolveSiddhamAksharaIastRuby(atom.textByLayer.siddham || '')).toBe(
        atom.textByLayer.iast
      );
      expect(countFullCoreChars(atom.textByLayer.phonetic || '')).toBe(1);
    }

    // 2. Unified Theater with Devanāgarī primary
    const devPlan = buildTheaterInterlinearPlan(verse, display, DEVANAGARI_PHONETIC_LAYERS);
    const devModel = buildUnifiedGlyphLineModel({
      verse,
      display,
      plan: devPlan,
      layers: DEVANAGARI_PHONETIC_LAYERS,
    });
    expect(devModel.hierarchy.primaryLayer).toBe('devanagari');
    expect(devModel.atoms.map((a) => a.textByLayer.iast)).toEqual([
      'pra',
      'tyu',
      'tpa',
      'nne',
      'bhyaḥ',
    ]);
    expect(devModel.atoms.map((a) => a.textByLayer.phonetic)).toEqual([
      '₍普₎啦',
      '₍蒂₎尤',
      '₍特₎巴',
      '₍恩₎内',
      '₍比₎呀₍赫₎',
    ]);
    for (const atom of devModel.atoms) {
      expect(resolveDevanagariAksharaIastRuby(atom.textByLayer.devanagari || '')).toBe(
        atom.textByLayer.iast
      );
    }

    // 3. Prosodic mode (both Siddhaṃ and Devanāgarī OFF): IAST and Phonetic stay prosodic-aligned
    const proPlan = buildTheaterInterlinearPlan(verse, display, PROSODIC_ONLY_LAYERS);
    const proModel = buildUnifiedGlyphLineModel({
      verse,
      display,
      plan: proPlan,
      layers: PROSODIC_ONLY_LAYERS,
    });
    expect(proModel.atoms.map((a) => a.textByLayer.iast)).toEqual([
      'pra',
      'tyut',
      'pan',
      'ne',
      'bhyaḥ',
    ]);
    expect(proModel.atoms.map((a) => a.textByLayer.phonetic)).toEqual([
      '₍普₎啦',
      '₍蒂₎尤₍特₎',
      '班',
      '内',
      '₍比₎呀₍赫₎',
    ]);

    // 4. Recitation Mode (both unified tiles & parallel columns)
    const seg = buildSemanticTheaterVerseSegments({
      verse,
      verseIdx: 0,
      display,
      layers: SIDDHAM_PHONETIC_LAYERS,
    })[0];
    const reciteCard = buildMultiColumnRecitationCard(
      seg,
      ['siddham', 'iast', 'phonetic'],
      0,
      { layoutMode: 'unified' }
    );
    expect(reciteCard.tokensByLayer.iast?.map((t) => t.text)).toEqual([
      'pra',
      'tyu',
      'tpa',
      'nne',
      'bhyaḥ',
    ]);
    expect(reciteCard.tokensByLayer.phonetic?.map((t) => t.text)).toEqual([
      '₍普₎啦',
      '₍蒂₎尤',
      '₍特₎巴',
      '₍恩₎内',
      '₍比₎呀₍赫₎',
    ]);
    expect(reciteCard.unifiedTiles?.map((t) => t.topIast)).toEqual([
      'pra',
      'tyu',
      'tpa',
      'nne',
      'bhyaḥ',
    ]);
    expect(reciteCard.unifiedExpectedTokens?.map((t) => t.iastToSpeak)).toEqual([
      'pra',
      'tyu',
      'tpa',
      'nne',
      'bhyaḥ',
    ]);

    // 5. Chanting Mode target & ASR alignment
    const chantTarget = buildChantingLineTarget(seg);
    expect(chantTarget.units.map((u) => u.iastRaw)).toEqual([
      'pra',
      'tyu',
      'tpa',
      'nne',
      'bhyaḥ',
    ]);
    expect(chantTarget.units.map((u) => u.displayByLayer.phonetic.trim())).toEqual([
      '₍普₎啦',
      '₍蒂₎尤',
      '₍特₎巴',
      '₍恩₎内',
      '₍比₎呀₍赫₎',
    ]);
    const chantWithSubs = alignTranscriptToChantingLine(
      chantTarget,
      ['普啦蒂尤特巴恩内比呀赫'],
      createInitialLineProgress()
    );
    expect(chantWithSubs.lineCompleted).toBe(true);
    const chantCoresOnly = alignTranscriptToChantingLine(
      chantTarget,
      ['啦尤巴内呀'],
      createInitialLineProgress()
    );
    expect(chantCoresOnly.lineCompleted).toBe(true);

    // 6. Rendered SSR HTML for Stacked Unified, Parallel, Callout, and Reader VerseBlock
    const stackedHtml = renderToStaticMarkup(
      React.createElement(TheaterLiveFocalVerse, {
        verse,
        display,
        layers: SIDDHAM_PHONETIC_LAYERS,
        isPlaying: false,
        onPlaySingleSyllable: () => {},
        layoutMode: 'stacked',
        overrideHoveredRange: { firstSylIndex: 2, lastSylIndex: 2 },
      })
    );
    expect(stackedHtml).toContain('tyu');
    expect(stackedHtml).toContain('tpa');
    expect(stackedHtml).not.toContain('tyut');
    expect(stackedHtml).not.toContain('/t̪jʊt̪/');
    expect(stackedHtml).toContain('/t̪jʊ/');
    expect(stackedHtml).not.toContain('>班<');

    const parallelHtml = renderToStaticMarkup(
      React.createElement(TheaterLiveFocalVerse, {
        verse,
        display,
        layers: SIDDHAM_PHONETIC_LAYERS,
        isPlaying: false,
        onPlaySingleSyllable: () => {},
        layoutMode: 'parallel',
      })
    );
    expect(parallelHtml).toContain('>tyu<');
    expect(parallelHtml).toContain('>tpa<');
    expect(parallelHtml).not.toContain('>tyut<');
    expect(parallelHtml).not.toContain('>pan<');

    const readerHtml = renderToStaticMarkup(
      React.createElement(VerseBlock, {
        verse,
        config: {
          ...DEFAULT_SCRIPT_CONFIG,
          showSiddham: true,
          showIast: true,
          showModernPhoneticZh: true,
          showProsodyMeter: false,
        },
        isVersePlaying: true,
        activeSyllableIndex: 2,
        autoScroll: false,
        onPlayVerse: () => {},
        onPlaySyllable: () => {},
      })
    );
    // Live spotlight & inline Siddhaṃ/IAST/Phonetic rows show authentic akṣara `𑖝𑖿𑖧𑖲` (`tyu`),
    // NEVER broken mid-word halanta `𑖝𑖿𑖧𑖲𑖝𑖿` (`tyut`)
    expect(readerHtml).toContain('𑖝𑖿𑖧𑖲');
    expect(readerHtml).not.toContain('𑖝𑖿𑖧𑖲𑖝𑖿');
    expect(readerHtml).not.toContain('>tyut<');
  });

  it('fixes nasal-onset clusters, unaspirated p+y, diphthongs+nasal, *śv clusters, and geminate nasals vs Varṇakrama', () => {
    const checkWord = (iast: string, expectedIast: string[], expectedPhon: string[]) => {
      const verse = makeVerse(iast, `word-${iast}`);
      const display = resolveTheaterVerseDisplay(verse, false);
      const plan = buildTheaterInterlinearPlan(verse, display, SIDDHAM_PHONETIC_LAYERS);
      const model = buildUnifiedGlyphLineModel({
        verse,
        display,
        plan,
        layers: SIDDHAM_PHONETIC_LAYERS,
      });
      expect(model.atoms.map((a) => a.textByLayer.iast)).toEqual(expectedIast);
      expect(model.atoms.map((a) => a.textByLayer.phonetic)).toEqual(expectedPhon);
    };

    // Nasal-onset akṣaras use `₍恩₎` / `₍昂₎` instead of erroneous `₍尼₎`
    checkWord('maṇḍala', ['ma', 'ṇḍa', 'la'], ['玛', '₍恩₎达', '啦']);
    checkWord('mantra', ['ma', 'ntra'], ['玛', '₍恩特₎啦']);
    checkWord('indrāya', ['i', 'ndrā', 'ya'], ['伊', '₍恩德₎啦', '呀']);
    checkWord('cintāmaṇi', ['ci', 'ntā', 'ma', 'ṇi'], ['吉', '₍恩₎达', '玛', '尼']);
    checkWord('pañca', ['pa', 'ñca'], ['巴', '₍恩₎佳']);
    checkWord('saṅgha', ['sa', 'ṅgha'], ['萨', '₍昂₎嘎']);

    // Palatalized nasal + y preserves `₍尼₎呀`
    checkWord('śūnya', ['śū', 'nya'], ['舒', '₍尼₎呀']);
    checkWord('puṇya', ['pu', 'ṇya'], ['布', '₍尼₎呀']);

    // Unaspirated p before y (`₍比₎呀`) vs aspirated ph before y (`₍批₎呀`)
    checkWord('prāpya', ['prā', 'pya'], ['₍普₎啦', '₍比₎呀']);
    expect(mapSyllableToChinesePhonetics('phya').modernZh).toBe('₍批₎呀');

    // Diphthongs ai/au + nasal preserve open diphthong core + place-of-articulation subscript
    expect(mapSyllableToChinesePhonetics('aiṃ').modernZh).toBe('爱₍姆₎');
    expect(mapSyllableToChinesePhonetics('smaiṃ').modernZh).toBe('₍斯₎麦₍姆₎');
    expect(mapSyllableToChinesePhonetics('hraiṃ').modernZh).toBe('₍赫₎来₍姆₎');
    expect(mapSyllableToChinesePhonetics('hrauṃ').modernZh).toBe('₍赫₎劳₍姆₎');
    expect(mapSyllableToChinesePhonetics('trauṃ').modernZh).toBe('₍特₎劳₍姆₎');
    expect(mapSyllableToChinesePhonetics('vaiṃ').modernZh).toBe('外₍姆₎');
    expect(mapSyllableToChinesePhonetics('gauṃ').modernZh).toBe('高₍姆₎');
    expect(mapSyllableToChinesePhonetics('sain').modernZh).toBe('赛₍恩₎');
    expect(
      mapSyllableToChinesePhonetics('vaiṃ', { nextOnset: ['k'], sameSubwordNext: true }).modernZh
    ).toBe('外₍昂₎');

    // *śv cluster rule applies with preceding consonants (`pārśva`)
    checkWord('pārśva', ['pā', 'rśva'], ['巴', '₍尔湿₎瓦']);

    // Classic consonant-cluster words align cleanly to Brahmic akṣaras
    checkWord('sarva', ['sa', 'rva'], ['萨', '₍尔₎瓦']);
    checkWord('dharma', ['dha', 'rma'], ['达', '₍尔₎玛']);
    checkWord('padme', ['pa', 'dme'], ['巴', '₍德₎美']);
    checkWord('ratna', ['ra', 'tna'], ['啦', '₍特₎拿']);
    checkWord('samyaksaṃbuddhāya', ['sa', 'mya', 'ksaṃ', 'bu', 'ddhā', 'ya'], [
      '萨',
      '₍姆₎呀',
      '₍克₎桑',
      '布',
      '达',
      '呀',
    ]);
    checkWord('utpāda', ['u', 'tpā', 'da'], ['乌', '₍特₎巴', '达']);
    checkWord('bhakti', ['bha', 'kti'], ['巴', '₍克₎帝']);
    checkWord('agni', ['a', 'gni'], ['阿', '₍格₎尼']);

    // Geminate nasals keep nasal closure (`nne` -> `₍恩₎内`, `mma` -> `₍姆₎玛`),
    // while Pāṇini 8.4.46 Varṇakrama post-r doubling (`dharmma`, `sarvva`) still absorbs cleanly
    expect(mapSyllableToChinesePhonetics('nne').modernZh).toBe('₍恩₎内');
    expect(mapSyllableToChinesePhonetics('mma').modernZh).toBe('₍姆₎玛');
    checkWord('dharmma', ['dha', 'rmma'], ['达', '₍尔₎玛']);
    checkWord('sarvva', ['sa', 'rvva'], ['萨', '₍尔₎瓦']);
    checkWord('buddhāya', ['bu', 'ddhā', 'ya'], ['布', '达', '呀']);
  });

  it('compiles vowelless nasal subscripts ₍恩₎ and ₍昂₎ cleanly in chanting pronunciation lexicon', () => {
    const classSigs = (iast: string, modernRaw: string) =>
      compileSyllablePronunciation(
        { iastRaw: iast, modernCoreChars: [], modernSubChars: [], modernRaw, classicalChars: [] },
        getMandarinPinyinsForChar
      ).variants.map((v) => v.phones.map((p) => PHONE_CLASS_LABELS[p.cls]).join(''));

    const ntraSigs = classSigs('ntra', '₍恩特₎啦');
    expect(ntraSigs).toContain('ntla');
    expect(ntraSigs).toContain('tla');

    const ngaSigs = classSigs('ṅga', '₍昂₎嘎');
    expect(ngaSigs).toContain('nka');
    expect(ngaSigs).toContain('ka');

    const tpaSigs = classSigs('tpa', '₍特₎巴');
    expect(tpaSigs).toContain('tpa');
    expect(tpaSigs).toContain('pa');
  });

  it('guarantees 0 akṣara-phonetic mismatches across FIRST_SCREEN_CORPUS and Fangshan F28n1071_pF28p0113a1901', () => {
    let auditedVerses = 0;
    let auditedAtoms = 0;

    const auditVerse = (verse: DharaniVerse) => {
      if (!verse.iast || !verse.iast.trim()) return;
      const display = resolveTheaterVerseDisplay(verse, false);
      if (!display.siddham.trim()) return;
      const plan = buildTheaterInterlinearPlan(verse, display, SIDDHAM_PHONETIC_LAYERS);
      if (plan.enrichedSyllables.length === 0 || !plan.canUseInlineModernSyllables) return;

      const model = buildUnifiedGlyphLineModel({
        verse,
        display,
        plan,
        layers: SIDDHAM_PHONETIC_LAYERS,
      });
      auditedVerses += 1;

      for (const atom of model.atoms) {
        const sid = (atom.textByLayer.siddham || '').trim();
        const iast = (atom.textByLayer.iast || '').trim();
        const phon = (atom.textByLayer.phonetic || '').trim();
        if (!sid) continue;

        auditedAtoms += 1;
        // 1. Exact Siddhaṃ akṣara ruby === atom IAST === atom iastToSpeak on single-syllable atoms
        if (atom.firstSylIndex === atom.lastSylIndex) {
          const expectedRuby = resolveSiddhamAksharaIastRuby(sid, atom.iastToSpeak);
          expect(iast).toBe(expectedRuby);
          expect(atom.iastToSpeak).toBe(expectedRuby);
          // 2. Strict 1-full-char-per-vowel-akṣara isomorphism (never 2-3 full chars on a single
          //    akṣara; standalone vowelless halanta consonants like `𑖘𑖿` (`ṭ`) correctly emit `₍特₎`)
          const coreCount = countFullCoreChars(phon);
          const hasVowelNucleus = /[aāiīuūṛṝḷḹeo]/i.test(iast);
          if (hasVowelNucleus) {
            expect(coreCount).toBe(1);
          } else {
            expect(phon.length).toBeGreaterThan(0);
          }
        }
        // 3. No adjacent uncoalesced subscript runs, no Latin/Katakana/em-dash leaks, 100% BMP-safe
        expect(phon).not.toContain('₎₍');
        expect(phon).not.toMatch(/[a-zA-Z\u30a0-\u30ff—]/);
        for (const ch of phon) {
          expect(ch.codePointAt(0)!).toBeLessThanOrEqual(0xffff);
        }
        // 4. Non-palatal nasal clusters (ṇḍ/nd/nt/ndh/ndr/ntr/ñc/ṇṭ) must never emit `₍尼`
        if (/^(?:ṇḍ|nd|nt|ñc|ṇṭ)/i.test(iast)) {
          expect(phon).not.toContain('₍尼');
        }
      }
    };

    for (const entry of FIRST_SCREEN_CORPUS) {
      for (const verse of entry.verses) {
        auditVerse(verse);
      }
    }

    // Also audit the exact Fangshan stone sutra entry from the user screenshot URL
    const fangshanPath = resolve(process.cwd(), 'public/data/tier1/db1_fangshan.json');
    const fangshanJson = JSON.parse(readFileSync(fangshanPath, 'utf-8')) as {
      records?: Array<{
        id?: string;
        clauses?: Array<{ iast?: string; siddham?: string; textZh?: string }>;
        iastClauses?: string[];
        siddhamClauses?: string[];
      }>;
    };
    const targetRec = fangshanJson.records?.find((r) =>
      String(r.id || '').includes('F28n1071_pF28p0113a1901')
    );
    expect(targetRec).toBeDefined();
    const rawIasts: string[] = [];
    if (Array.isArray(targetRec?.iastClauses)) {
      rawIasts.push(...targetRec.iastClauses);
    } else if (Array.isArray(targetRec?.clauses)) {
      for (const c of targetRec.clauses) {
        if (c?.iast) rawIasts.push(c.iast);
      }
    }
    rawIasts.forEach((iast, idx) => {
      auditVerse(makeVerse(iast, `f28n1071-${idx + 1}`));
    });

    // Also exercise direct sequence mapper on synthetic mixed context
    const seqOut = mapAksharaIastSequenceToPhonetics([
      { iast: 'pra', isWordStart: true, isWordEnd: false, sameSubwordNext: true },
      { iast: 'tyu', isWordStart: false, isWordEnd: false, sameSubwordNext: true },
      { iast: 'tpa', isWordStart: false, isWordEnd: false, sameSubwordNext: true },
      { iast: 'nne', isWordStart: false, isWordEnd: false, sameSubwordNext: true },
      { iast: 'bhyaḥ', isWordStart: false, isWordEnd: true, sameSubwordNext: false },
    ]);
    expect(seqOut.map((x) => x.modernZh)).toEqual(['₍普₎啦', '₍蒂₎尤', '₍特₎巴', '₍恩₎内', '₍比₎呀₍赫₎']);

    expect(auditedVerses).toBeGreaterThanOrEqual(40);
    expect(auditedAtoms).toBeGreaterThanOrEqual(500);
  });
});
