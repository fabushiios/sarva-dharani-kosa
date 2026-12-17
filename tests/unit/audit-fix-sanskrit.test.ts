import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import {
  cleanEditorialIast,
  devanagariToIast,
  iastToDevanagari,
  iastToIpa,
  iastToSiddham,
  siddhamToIast,
  SIDDHAM_CONSONANT_VARGAS,
  SIDDHAM_VARNAMALA_VOWELS,
} from '../../src/core/sanskrit/transliterator';
import {
  devanagariToSlp1,
  ewtsToIast,
  iastToSlp1,
  resolveSlp1OrIastToSlp1,
  siddhamUnicodeToSlp1,
  slp1ToDevanagari,
  slp1ToIast,
  slp1ToIpa,
  slp1ToSiddhamUnicode,
} from '../../src/core/transliterator';
import { analyzeSanskritProsody } from '../../src/core/sanskrit/prosody';
import { analyzeSanskritLine, syllabifySlp1Word } from '../../src/core/prosody';
import {
  formatModernPhoneticWithIastOption,
  generateVerseChinesePhonetics,
  mapSyllableToChinesePhonetics,
} from '../../src/core/sanskrit/phoneticMapper';
import {
  alignClassicalTranslitToSyllables,
  alignWhitespaceTokensToSyllables,
} from '../../src/core/sanskrit/translitPlaybackAlign';
import {
  analyzeSanskritWord,
  getLoadedSanskritLexiconSize,
  translateSanskritVerse,
} from '../../src/core/sanskrit/sanskritLexicon';
import { CONS_MATRIX, SYLLABLE_OVERRIDES, TRAD_WORD_REPLACEMENTS } from '../../src/data/siddhamMatrix';
import { SANSKRIT_CORE_LEXICON } from '../../src/data/generated/sanskritCoreLexicon';
import { UNIFIED_BIJA_LEXICON, decipherBijaSyllable } from '../../src/core/bijaLexiconEngine';
import { SiddhamBijaAcademy } from '../../src/components/SiddhamBijaAcademy';
import { SanskritPhoneticsAcademy } from '../../src/components/guide/SanskritPhoneticsAcademy';
import { CbetaSiddhamInterlinearView } from '../../src/components/reader/CbetaSiddhamInterlinearView';

const ROOT = process.cwd();

describe('Wave 2A Sanskrit, Siddhaṃ, Lexicon, Prosody, Alignment & Academy Audit Fixes', () => {
  describe('1. Lexicon Hygiene (Core TS + Extended JSON/GZ)', () => {
    it('maintains >41,000 stems with zero CDSL proofread tags, zero unbalanced parens, and zero profane/absurd MT traps', () => {
      expect(getLoadedSanskritLexiconSize()).toBeGreaterThan(41000);

      const extRaw = fs.readFileSync(path.join(ROOT, 'public/corpus/sanskrit-lexicon-v1.json'), 'utf8');
      const extLex = JSON.parse(extRaw) as Record<string, [string, string?, string?]>;

      const cdslRe = /\{\{|\}\}|\|\|\||\[Page|https?:\/\/|AnnaRybakova|Jim Funderburk/i;
      const profaneMtRe =
        /淫媒罪|他妈|丁字裤|驱逐舰|火供魔|抗母|不是揭帝|无法无法|耳根软|韩元|十一路|牛饮|癌症鹿轮|办公室神父|展览会|神父|体育|不怎么样|冷淡|好看|英俊|漂亮|小老婆|刁滑|隶圉|教练机|教练|私营|便宜货|滑头|粘乎乎|伤残人员|传票|跨接器|冒牌|稀松|当事人|仲裁机构|运动员|资本家|马虎|油漆|汉奸|货车|球场|杂技演员|玩意/;

      for (const dict of [SANSKRIT_CORE_LEXICON, extLex]) {
        for (const [k, tuple] of Object.entries(dict)) {
          const zh = String(tuple[0] || '');
          const en = String(tuple[1] || '');
          expect(cdslRe.test(zh) || cdslRe.test(en), `CDSL markup leaked on ${k}`).toBe(false);
          expect(profaneMtRe.test(zh), `Corrupted MT leaked on ${k}: ${zh}`).toBe(false);
          expect(zh === '一样' || zh.startsWith('一样、'), `Ditto '一样' leaked on ${k}`).toBe(false);
          const openCn = (zh.match(/（/g) || []).length;
          const closeCn = (zh.match(/）/g) || []).length;
          expect(openCn, `Unbalanced Chinese parens on ${k}: ${zh}`).toBe(closeCn);
        }
      }

      // Key curated Buddhist definitions repaired (Wave 2 + Wave 3)
      expect(SANSKRIT_CORE_LEXICON['amita']?.[0]).toContain('无量');
      expect(SANSKRIT_CORE_LEXICON['abhayaṃkara']?.[0]).toContain('施无畏');
      expect(SANSKRIT_CORE_LEXICON['bhakti']?.[0]).toContain('虔信');
      expect(SANSKRIT_CORE_LEXICON['aprasāda']?.[0]).toContain('不信');
      expect(SANSKRIT_CORE_LEXICON['baddha']?.[0]).toContain('系缚');
      expect(SANSKRIT_CORE_LEXICON['adhipati']?.[0]).toContain('增上主');
      expect(SANSKRIT_CORE_LEXICON['adhimukta']?.[0]).toContain('胜解');
      expect(SANSKRIT_CORE_LEXICON['śūla']?.[0]).toContain('痛');
      expect(SANSKRIT_CORE_LEXICON['haṃ']?.[0]).toContain('风大');
      expect(SANSKRIT_CORE_LEXICON['haṃ']?.[0]).toContain('空大');
      expect(SANSKRIT_CORE_LEXICON['nidarśana']?.[0]).toContain('示现');
      expect(SANSKRIT_CORE_LEXICON['suprabha']?.[0]).toContain('妙光');
      expect(SANSKRIT_CORE_LEXICON['brahma']?.[0]).toContain('梵');
      expect(SANSKRIT_CORE_LEXICON['ṛddhipāda']?.[0]).toContain('四神足');
      expect(SANSKRIT_CORE_LEXICON['śīta']?.[1]).not.toBe('sail');
      expect(SANSKRIT_CORE_LEXICON['ūrdhvagati']?.[0]).toContain('上趣');
      expect(SANSKRIT_CORE_LEXICON['vidhyati']?.[0]).toContain('射穿');
      expect(SANSKRIT_CORE_LEXICON['prāpta']?.[0]).toContain('证得');
      expect(SANSKRIT_CORE_LEXICON['jvālin']?.[1]).not.toContain('!!');
      expect(SANSKRIT_CORE_LEXICON['mantrasādhaka']?.[0]).toContain('持明行者');
      expect(SANSKRIT_CORE_LEXICON['vimale']).toBeUndefined();
      expect(extLex['vimale']).toBeUndefined();
    });
  });

  describe('2. Sanskrit Lexicon Engine (Parenthetical Split, Feminine Stemming, DP Compounds & POS)', () => {
    it('never slices mid-parenthesis when translating glosses with internal `/` (fixes 22,469 unclosed paren bug)', () => {
      const verses = [
        'pañca ṣaṭ sapta aṣṭa daśa koṭi',
        'oṃ gate gate pāragate pārasaṃgate bodhi svāhā',
        'namaḥ sarvatathāgatānām | namaḥ sarvabuddhabodhisattvebhyaḥ',
        'a ka kha ga gha va ha kṣa',
      ];
      for (const v of verses) {
        const res = translateSanskritVerse(v);
        const openCn = (res.meaningZh.match(/（/g) || []).length;
        const closeCn = (res.meaningZh.match(/）/g) || []).length;
        expect(openCn, `Unbalanced （） in: ${res.meaningZh}`).toBe(closeCn);
        const openEn = (res.meaningZh.match(/\(/g) || []).length;
        const closeEn = (res.meaningZh.match(/\)/g) || []).length;
        expect(openEn, `Unbalanced () in: ${res.meaningZh}`).toBe(closeEn);
      }
      // Verify numerals keep complete parenthetical gloss
      const numZh = translateSanskritVerse('pañca ṣaṭ aṣṭa koṭi').meaningZh;
      expect(numZh).not.toMatch(/（[^）]*$/);
      expect(numZh).not.toMatch(/（[^）]*，/);
    });

    it('stems feminine dative -āyai and feminine accusative -īṃ/-īm accurately', () => {
      for (const w of ['aparājitāyai', 'uṣṇīṣavijayāyai', 'tārāyai', 'prajñāpāramitāyai', 'vasudhārāyai', 'devatāyai']) {
        const a = analyzeSanskritWord(w);
        expect(a.sourceLayer, `word=${w}`).not.toBe('dhatu_mantra');
        expect(a.grammar, `word=${w}`).toContain('Dat.');
      }

      const bm = analyzeSanskritWord('bandhanamokṣaṇīṃ');
      expect(bm.sourceLayer).not.toBe('dhatu_mantra');
      expect(bm.meaningZh).not.toContain('归命');
      expect(bm.meaningZh).toContain('解脱');

      for (const w of ['devīṃ', 'dhāraṇīṃ', 'dhāraṇīm', 'gāyatrīm', 'pṛthivīṃ']) {
        const a = analyzeSanskritWord(w);
        expect(a.sourceLayer, `word=${w}`).not.toBe('dhatu_mantra');
      }
    });

    it('stops r-stealing on rāja compounds, fixes samudgate -ate false-stemming, noun-as-Impv POS, avagraha & quantifiers', () => {
      const med = analyzeSanskritWord('bhaiṣajyaguruvaiḍūryaprabharājāya');
      expect(med.stem).toContain('rāja');
      expect(med.meaningZh).toContain('王');
      expect(med.meaningZh).not.toContain('来诣');

      const sam = analyzeSanskritWord('samudgate');
      expect(sam.meaningZh).not.toContain('器箧');
      expect(sam.grammar).not.toContain('Ātmanepada');

      // Nouns ending in -uru/-ara/-aya must NOT be tagged Impv.
      for (const noun of ['guru', 'para', 'mara', 'advaya']) {
        expect(analyzeSanskritWord(noun).grammar, `noun=${noun}`).not.toContain('Impv.');
      }

      // Avagraha & top-500 corpus stems
      expect(analyzeSanskritWord("so'ham").sourceLayer).not.toBe('dhatu_mantra');
      expect(analyzeSanskritWord("te'pi").sourceLayer).not.toBe('dhatu_mantra');
      expect(analyzeSanskritWord("ko'pi").sourceLayer).not.toBe('dhatu_mantra');
      for (const stem of ['gṛhṇa', 'pratīccha', 'ātma', 'yāvad', 'ucyate', 'ānaya', 'vande', 'pūja', 'padme', 'marma', 'śūla']) {
        expect(analyzeSanskritWord(stem).sourceLayer, `stem=${stem}`).not.toBe('dhatu_mantra');
      }

      // No duplicated quantifiers or raw '+' joiners in English compound glosses
      const genPl = analyzeSanskritWord('sarvatathāgatānām');
      expect(genPl.meaningZh).not.toContain('诸一切');
      expect(genPl.meaningEn.toLowerCase()).not.toContain('all all');
      expect(genPl.meaningEn).not.toContain(' + ');

      const datPl = analyzeSanskritWord('sarvabuddhabodhisattvebhyaḥ');
      expect(datPl.meaningZh).not.toContain('向诸一切');
      expect(datPl.meaningEn).not.toContain(' + ');
    });
  });

  describe('3. Transliterators (Title-Case SLP1, oṃkāra IPA, Vedic Accents, Siddhaṃ Modifiers & EWTS)', () => {
    it('never corrupts Title-Case IAST words as SLP1 while preserving genuine SLP1 cells', () => {
      const titleCases: Array<[string, string]> = [
        ['Namo', 'namo'],
        ['Padma', 'padma'],
        ['Deva', 'deva'],
        ['Sutra', 'sutra'],
        ['Tara', 'tara'],
        ['Kali', 'kali'],
        ['Cakra', 'cakra'],
        ['Jina', 'jina'],
        ['Ratna', 'ratna'],
        ['Sarva', 'sarva'],
        ['Avalokita', 'avalokita'],
        ['Indra', 'indra'],
        ['Bala', 'bala'],
      ];
      for (const [inp, expectedIast] of titleCases) {
        const slp = resolveSlp1OrIastToSlp1(inp);
        expect(slp1ToIast(slp), `input=${inp}`).toBe(expectedIast);
      }
      // Genuine SLP1 single-syllable & nasal-cluster cells remain intact
      expect(resolveSlp1OrIastToSlp1('La')).toBe('La');
      expect(resolveSlp1OrIastToSlp1('Nka')).toBe('Nka');
      expect(resolveSlp1OrIastToSlp1('Yca')).toBe('Yca');
      expect(resolveSlp1OrIastToSlp1('Rwa')).toBe('Rwa');
      expect(resolveSlp1OrIastToSlp1('CO')).toBe('CO');
      expect(resolveSlp1OrIastToSlp1('BrUM')).toBe('BrUM');
    });

    it('applies Pāṇini 8.4.58 velar parasavarṇa on word-internal oṃkāra/hūṃkāra while keeping standalone oṃ/hūṃ labial', () => {
      expect(iastToIpa('oṃkāra')).toContain('ŋk');
      expect(iastToIpa('hūṃkāra')).toContain('ŋk');
      expect(iastToIpa('oṃ namaḥ')).toMatch(/^oːm\s+n̪/);
      expect(iastToIpa('hūṃ phaṭ')).toMatch(/^ɦuːm\s+pʰ/);
    });

    it('handles Vedic accents before Devanāgarī mātrās and maps Devanāgarī digits 0-9', () => {
      expect(devanagariToIast('क\u0951ा')).toBe('kā');
      expect(devanagariToSlp1('क\u0951ा')).toBe('kA');
      expect(devanagariToIast('ॐ नमः १२३')).toBe('oṃ namaḥ 123');
    });

    it('handles Siddhaṃ elided avagraha modifiers, verse numbers between dandas, punctuation 𑗁, and word-boundary oM', () => {
      // No stray post-space combining Siddhaṃ modifier (dotted-circle tofu)
      const sidElided = iastToSiddham("aurasādhike 'ṃśukādyā");
      expect(sidElided).not.toMatch(/\s[\u{115BC}-\u{115BE}]/u);
      expect(sidElided).toContain('𑖀𑖽');

      const sidStray = iastToSiddham('rūdrāyanamaḥ ḥ ṃtradādu');
      expect(sidStray).not.toMatch(/(?:^|\s)[\u{115BC}-\u{115BE}]/u);

      // Digits between dandas collapse cleanly to double danda without adjacent single dandas
      expect(iastToSiddham('namo | 2 | svāhā')).toBe('𑖡𑖦𑖺 𑗃 𑖭𑖿𑖪𑖯𑖮𑖯');
      expect(slp1ToSiddhamUnicode('namo | 2 | svAhA')).toBe('𑖡𑖦𑖺 𑗃 𑖭𑖿𑖪𑖯𑖮𑖯');

      // Siddhaṃ auspicious sign U+115C1 𑗁 never leaks into SLP1/IAST
      expect(siddhamUnicodeToSlp1('𑗁 𑖌𑖽 𑖭𑖿𑖪𑖯𑖮𑖯 𑗃')).not.toMatch(/[\u{11580}-\u{115FF}]/u);
      expect(slp1ToDevanagari('ioM')).toBe('इओं');
      expect(slp1ToDevanagari('oMkAra')).toBe('ओंकार');
      expect(slp1ToDevanagari('oM')).toBe('ॐ');
    });

    it('handles EWTS ~n, candrabindu ~M`, and Tibetan b->v transcriptions', () => {
      expect(ewtsToIast('oM ga ga na ga~n+dza')).toBe('oṃ ga ga na gañja');
      expect(ewtsToIast('oM hU~M`')).toBe('oṃ hūm\u0310');
      expect(ewtsToIast('oM sa rba bi dza ya bA rA hI')).toBe('oṃ sarva vijaya vārāhī');
    });

    it('includes canonical 50th Varṇamālā letter kṣa and fixes Japanese 気 typo in SIDDHAM_CONSONANT_VARGAS', () => {
      const allCons = SIDDHAM_CONSONANT_VARGAS.flatMap((v) => v.letters);
      expect(allCons).toHaveLength(34);
      expect(allCons.some((l) => l.iast === 'kṣa' && l.siddham === '𑖎𑖿𑖬')).toBe(true);
      expect(JSON.stringify(SIDDHAM_CONSONANT_VARGAS)).not.toContain('気');
      expect(SIDDHAM_VARNAMALA_VOWELS.length).toBe(17);
      const da = allCons.find((l) => l.iast === 'ḍa')!;
      const na = allCons.find((l) => l.iast === 'ṇa')!;
      expect(da.tangTranslitZh).not.toBe(na.tangTranslitZh);
    });
  });

  describe('4. Phonetics Matrix, Homorganic Codas, Prosody & Playback Alignment', () => {
    it('purges ño->尿, cṛ->室哩, pra->般若, truncated tāre/tuttāre/ture, phantom 哈/(重), and fixes Tang homorganic codas', () => {
      expect(CONS_MATRIX['Y'].t[6]).not.toBe('尿');
      expect(CONS_MATRIX['c'].t[3]).not.toBe('室哩');
      expect(SYLLABLE_OVERRIDES['pra'].t).toBe('钵啰');
      expect(TRAD_WORD_REPLACEMENTS['tAre']).toBe('多隶');
      expect(TRAD_WORD_REPLACEMENTS['tuttAre']).toBe('都怛多隶');
      expect(TRAD_WORD_REPLACEMENTS['ture']).toBe('都隶');
      expect(TRAD_WORD_REPLACEMENTS['BrUM']).toBe('勃笼');
      expect(TRAD_WORD_REPLACEMENTS['padme']).toBe('钵讷铭');
      expect(CONS_MATRIX['B'].m.join('')).not.toContain('(重)');
      expect(CONS_MATRIX['D'].m.join('')).not.toContain('哈');
      expect(CONS_MATRIX['K'].m.join('')).not.toContain('尻');
      expect(CONS_MATRIX['s'].m[7]).toBe('扫');
      expect(CONS_MATRIX['s'].t[7]).toBe('扫');
      expect(CONS_MATRIX['s'].m.join('') + CONS_MATRIX['s'].t.join('')).not.toContain('骚');
      expect(CONS_MATRIX['v'].m[5]).toBe('外');
      expect(CONS_MATRIX['v'].t[5]).toBe('吠');
      expect(CONS_MATRIX['v'].m.join('') + CONS_MATRIX['v'].t.join('')).not.toContain('歪');

      expect(mapSyllableToChinesePhonetics('ño').classicalZh).not.toContain('尿');
      expect(mapSyllableToChinesePhonetics('cṛ').classicalZh).not.toBe('室哩');
      expect(mapSyllableToChinesePhonetics('sau')).toEqual({ classicalZh: '扫', modernZh: '扫' });
      expect(generateVerseChinesePhonetics('mahāsau vyavadhana', false).modernPhoneticZh).toBe(
        '玛哈扫 ₍维₎呀瓦达拿'
      );
      expect(generateVerseChinesePhonetics('saumye saumye', false).modernPhoneticZh).toBe(
        '扫₍姆₎耶 扫₍姆₎耶'
      );
      expect(generateVerseChinesePhonetics('sauḥ', false).modernPhoneticZh).toBe('扫₍忽₎');
      expect(mapSyllableToChinesePhonetics('vai')).toEqual({ classicalZh: '吠', modernZh: '外' });
      expect(generateVerseChinesePhonetics('viśālā ca śāntā vai', false).modernPhoneticZh).toBe(
        '维沙啦 佳 善达 外'
      );
      expect(generateVerseChinesePhonetics('vairocanā', false).modernPhoneticZh).toBe('外洛佳拿');
      expect(generateVerseChinesePhonetics('vaiḍūrya', false).modernPhoneticZh).toBe('外杜₍哩₎呀');
      expect(generateVerseChinesePhonetics('devaiḥ', false).modernPhoneticZh).toBe('叠外₍希₎');
      expect(mapSyllableToChinesePhonetics('ṣaṃ').modernZh).toBe('商');
      expect(mapSyllableToChinesePhonetics('ṣāṃ').modernZh).toBe('商');
      expect(generateVerseChinesePhonetics('teṣāṃ sarveṣāṃ', false).modernPhoneticZh).toBe(
        '叠商 萨₍尔₎威商'
      );
      expect(generateVerseChinesePhonetics('uṣṇīṣaṃ', false).modernPhoneticZh).toBe('乌₍师₎尼商');
      expect(generateVerseChinesePhonetics('teṣāṃ sarveṣāṃ uṣṇīṣaṃ', false).modernPhoneticZh).not.toContain('伤');

      const backendEngineSrc = fs.readFileSync(path.join(ROOT, 'backend/sanskrit_tts_engine.py'), 'utf8');
      expect(backendEngineSrc).not.toContain('"骚"');
      expect(backendEngineSrc).not.toContain('"歪"');

      // Tang homorganic codas by place of articulation (never labial 没 for dental d, never double/triple 怛)
      expect(generateVerseChinesePhonetics('siddha', false).classicalTranslitZh).toBe('悉讷驮');
      expect(generateVerseChinesePhonetics('siddhi', false).classicalTranslitZh).toBe('悉讷地');
      expect(generateVerseChinesePhonetics('gacchāmi', false).classicalTranslitZh).toBe('誐遮车(引)弭');
      expect(generateVerseChinesePhonetics('sattva', false).classicalTranslitZh).toBe('萨怛嚩');
      expect(generateVerseChinesePhonetics('tattvā', false).classicalTranslitZh).toBe('怛怛嚩(引)');

      // Curly apostrophe stripped properly in formatModernPhoneticWithIastOption
      expect(formatModernPhoneticWithIastOption('拿摩 (namo’stu)', "namo'stu", false)).toBe('拿摩');
    });

    it('preserves post-consonantal candrabindu (tāl̐, y̐, v̐), Vedic ḻ retroflex badge, and cross-word Chandas prosody', () => {
      const tal = analyzeSanskritProsody('tāl\u0310');
      expect(tal[0].modifiers).toContain('\u0310');
      expect(tal[0].iast).toBe('tāl\u0310');
      expect(tal[0].siddham).toBe('𑖝𑖯𑖩𑖿𑖼');

      const yCandra = analyzeSanskritProsody('y\u0310');
      expect(yCandra[0].modifiers).toContain('\u0310');
      expect(yCandra[0].vowel).toBe('');

      const vedicL = analyzeSanskritProsody('īḷe');
      expect(vedicL[1].features.some((f) => f.code === 'retroflex')).toBe(true);

      // Legacy prosody.ts cross-word saṃyoge guru & vowel-initial resyllabification
      const bodhiSvaha = analyzeSanskritLine('bodhi svāhā');
      expect(bodhiSvaha.words[0].syllables[1].weight).toBe('Guru');
      const punarApi = analyzeSanskritLine('punar api');
      expect(punarApi.words[0].syllables[1].weight).toBe('Laghu');
    });

    it('fixes classical alignment on namo ratnatrayāya, >24-char notes, forward (二合), unspaced ||, and trailing (IAST)', () => {
      const ratSyls = analyzeSanskritProsody('namo ratnatrayāya');
      const ratAligned = alignClassicalTranslitToSyllables('南無喝囉怛那哆囉夜耶', ratSyls).filter(
        (t) => t.kind === 'token'
      );
      const bySyl = new Map<number, string>();
      for (const tok of ratAligned) {
        bySyl.set(tok.firstSylIndex, (bySyl.get(tok.firstSylIndex) || '') + tok.text);
      }
      expect(ratSyls.map((s) => `${s.iast}:${bySyl.get(s.index) || ''}`)).toEqual([
        'na:南',
        'mo:無',
        'rat:喝囉怛',
        'na:那',
        'tra:哆囉',
        'yā:夜',
        'ya:耶',
      ]);

      // >24 char colophon note must stay a separator, not split into Sanskrit syllables
      const longNoteZh = '唵（京都勸修寺藏本（參考 高野山釋迦文院藏本 高野山寶龜院藏本））莎訶';
      const longAligned = alignClassicalTranslitToSyllables(longNoteZh, analyzeSanskritProsody('oṃ svāhā'));
      expect(longAligned.some((t) => t.kind === 'separator' && t.text.includes('京都勸修寺藏本'))).toBe(true);
      expect(longAligned.map((t) => t.text).join('')).toBe(longNoteZh);

      // Forward (二合) when placed on first char after separator
      const fwdZh = '娑（二合）嚩訶';
      const fwdAligned = alignClassicalTranslitToSyllables(fwdZh, analyzeSanskritProsody('svāhā'));
      const fwdTokens = fwdAligned.filter((t) => t.kind === 'token');
      expect(fwdTokens[0].text).toBe('娑（二合）嚩');

      // Unspaced || and trailing (IAST) fallback annotation
      const wsSyls = analyzeSanskritProsody('buddhāya namo');
      const unspaced = alignWhitespaceTokensToSyllables('布达呀||拿摩', wsSyls).filter((t) => t.kind === 'token');
      expect(unspaced.map((t) => t.text)).toEqual(['布达呀', '拿摩']);

      const withFallback = alignWhitespaceTokensToSyllables('布达呀 拿摩 (buddhāya namo)', wsSyls).filter(
        (t) => t.kind === 'token'
      );
      expect(withFallback.map((t) => t.text)).toEqual(['布达呀', '拿摩']);
    });
  });

  describe('5. Bīja Lexicon, Academies, Interlinear Partial-Mapping Guard & Standalone HTML Engine', () => {
    it('purges Hangul, Katakana, Devanāgarī-English थ्री-kaya, and CJK-in-EN from UNIFIED_BIJA_LEXICON', () => {
      const serialized = JSON.stringify(UNIFIED_BIJA_LEXICON);
      expect(serialized).not.toMatch(/[\uAC00-\uD7AF]/); // Zero Hangul
      expect(serialized).not.toMatch(/[\u30A1-\u30FA\u30FC-\u30FF]/); // Zero Katakana letters (excluding CJK interpunct ・ U+30FB)
      expect(serialized).not.toContain('триmātṛkā');
      expect(serialized).not.toContain('थ्री-kaya');
      expect(serialized).not.toContain('and欢喜');
      expect(serialized).not.toContain('地哩');
      expect(serialized).not.toContain('yāna / vāk');

      const svaha = decipherBijaSyllable('svāhā').entry!;
      expect(svaha.meterSymbol).toBe('— —');
      const dhih = decipherBijaSyllable('dhīḥ').entry!;
      expect(dhih.ipa).toContain('d̪');
      expect(dhih.tangChinese).toContain('諦');
      const om = decipherBijaSyllable('oṃ').entry!;
      expect(om.buddhistMeaning).toMatch(/trikāya/i);
      expect(om.tangChinese).not.toMatch(/唵\s*\/\s*唵/);

      // Every bīja entry has populated ipa & modernChinese
      for (const b of UNIFIED_BIJA_LEXICON) {
        expect(b.ipa, `missing ipa on ${b.bijaIast}`).toBeTruthy();
        expect(b.modernChinese, `missing modernChinese on ${b.bijaIast}`).toBeTruthy();
      }
    });

    it('renders SiddhamBijaAcademy without raw backticks or legacy audio engine and with keyboard a11y, and renders CbetaSiddhamInterlinearView partial-mapping fallback', () => {
      const bijaHtml = renderToStaticMarkup(React.createElement(SiddhamBijaAcademy));
      expect(bijaHtml).not.toContain('`十八章`');
      expect(bijaHtml).not.toContain('`T84n2701');
      expect(bijaHtml).not.toContain('`DB12`');
      expect(bijaHtml).toContain('role="button"');
      expect(bijaHtml).toContain('tabindex="0"');

      const bijaSrc = fs.readFileSync(path.join(ROOT, 'src/components/SiddhamBijaAcademy.tsx'), 'utf8');
      expect(bijaSrc).not.toContain("from '../services/sanskritAudioEngine'");

      const phonAcadHtml = renderToStaticMarkup(
        React.createElement(SanskritPhoneticsAcademy, { onPlaySyllable: () => {} })
      );
      expect(phonAcadHtml).toContain('kṣa');
      expect(phonAcadHtml).toContain('𑖎𑖿𑖬');

      // Partial CBETA mapping (e.g. T20n1113B kuru where SD-A642 was omitted -> siddham is only `𑖎𑖲`)
      const interlinearHtml = renderToStaticMarkup(
        React.createElement(CbetaSiddhamInterlinearView, {
          cbetaId: 'T20n1113B',
          titleZh: '青頸大悲心陀羅尼',
          tokens: [
            {
              sdRefs: ['SD-D5B5'],
              siddham: '𑗁',
              iast: '',
              zh: '',
              tangPronunciationNote: '',
              tangMeaningGloss: '',
            },
            {
              sdRefs: ['SD-A444', 'SD-A642'],
              siddham: '𑖎𑖲',
              iast: 'kuru',
              zh: '俱嚧',
              tangPronunciationNote: '',
              tangMeaningGloss: '',
            },
          ],
          onPlaySyllable: () => {},
        })
      );
      // Empty IAST token is disabled, partial kuru token renders full `𑖎𑖲𑖨𑖲` with ◇ 字形参考 badge
      expect(interlinearHtml).toContain('disabled=""');
      expect(interlinearHtml).toContain('𑖎𑖲𑖨𑖲');
      expect(interlinearHtml).toContain('◇ 字形参考');
    });

    it('keeps root & public sanskrit_phonetic_engine.html byte-identical, Burmese-free, and fully synced', () => {
      const rootHtml = fs.readFileSync(path.join(ROOT, 'sanskrit_phonetic_engine.html'), 'utf8');
      const pubHtml = fs.readFileSync(path.join(ROOT, 'public/sanskrit_phonetic_engine.html'), 'utf8');
      expect(rootHtml).toBe(pubHtml);
      expect(rootHtml.includes('\u1009')).toBe(false);
      expect(rootHtml).not.toContain("'尿'");
      expect(rootHtml).not.toContain("'骚'");
      expect(rootHtml).not.toContain("'歪'");
      expect(rootHtml).toMatch(/id="sharePosterPreviewImg"[^>]*src="data:image\/gif;base64,/);

      const scriptMatch = rootHtml.match(/<script>([\s\S]*?)<\/script>/);
      expect(scriptMatch).not.toBeNull();
      const mod13 = scriptMatch![1].slice(0, scriptMatch![1].indexOf('let audioCtx = null;'));
      const ctx: Record<string, unknown> = {};
      vm.createContext(ctx);
      vm.runInContext(
        mod13 +
          '\nthis.__e = { inputToSlp1, slp1ToIast, slp1ToDevanagari, slp1ToSiddham, parseAndTransliterateWord, CONS_MATRIX, VOWEL_MAP, SYLLABLE_OVERRIDES };',
        ctx
      );
      const e = ctx.__e as {
        inputToSlp1: (s: string, m?: string) => string;
        slp1ToIast: (s: string) => string;
        slp1ToDevanagari: (s: string) => string;
        slp1ToSiddham: (s: string) => string;
        parseAndTransliterateWord: (s: string, o?: Record<string, unknown>) => { tradWord: string };
        CONS_MATRIX: Record<string, unknown>;
        VOWEL_MAP: Record<string, unknown>;
        SYLLABLE_OVERRIDES: Record<string, unknown>;
      };

      expect(Object.keys(e.CONS_MATRIX)).toHaveLength(34);
      expect(Object.keys(e.VOWEL_MAP)).toHaveLength(14);
      expect(Object.keys(e.SYLLABLE_OVERRIDES)).toHaveLength(30);

      // Siddhaṃ input round-trips cleanly
      const sidSlp = e.inputToSlp1('𑖌𑖽 𑖦𑖜𑖰 𑖢𑖟𑖿𑖦𑖸 𑖮𑖳𑖽', 'strict');
      expect(e.slp1ToIast(sidSlp)).toBe('oṃ maṇi padme hūṃ');
      // Candrabindu, vocalic ḷ, Vedic ळ, Burmese-free kaṃca, non-prajñā pravartaya, hyphen-free Siddhaṃ
      expect(e.slp1ToIast(e.inputToSlp1('am\u0310', 'strict'))).toBe('am\u0310');
      expect(e.slp1ToSiddham(e.inputToSlp1('kḷpta', 'strict'))).toBe('𑖎𑖿𑖩𑖴𑖢𑖿𑖝');
      expect(e.slp1ToDevanagari(e.inputToSlp1('kāḷī', 'strict'))).toBe('काळी');
      expect(e.slp1ToSiddham(e.inputToSlp1('śrī-bhagavān', 'strict'))).not.toContain('-');
      expect(e.parseAndTransliterateWord(e.inputToSlp1('kaṃca', 'strict')).tradWord).toBe('迦若遮');
      expect(e.parseAndTransliterateWord(e.inputToSlp1('pravartaya', 'strict')).tradWord).toBe('钵啰嚩啰多耶');
      expect(e.parseAndTransliterateWord(e.inputToSlp1('bhaiṣajye', 'strict')).tradWord).toBe('鞞杀逝');
      expect(rootHtml).toContain('vaiḍūryaprabharājāya');
      expect(rootHtml).not.toContain("t = '唵/暗'");
      expect(rootHtml).not.toContain('firstSid.slice(0, 4)');
      expect(rootHtml).toContain('/[AIUFXeEoO]/'.slice(0, 12));
    });
  });

  describe('8. Phase 2A Deep Sanskrit Audit Regressions (Lexicon, Engine, Bīja, Translit/IPA, Prosody, Phonetics, Alignment)', () => {
    it('scrubs remaining lexicon MT traps, non-BMP glyphs, dead hyphenated keys, and restores authoritative Buddhist terms', () => {
      const extPath = path.join(ROOT, 'public/corpus/sanskrit-lexicon-v1.json');
      const extLex = JSON.parse(fs.readFileSync(extPath, 'utf-8')) as Record<string, [string, string?, string?]>;
      const allEntries = [...Object.entries(SANSKRIT_CORE_LEXICON), ...Object.entries(extLex)];

      const phase2BadZh = /潜水夫病|艾滋病|经费观众|寒喧语|极种类|缺乏方面|截止截至|画儿|演技|邮件|故障|脱销|未婚女孩子|瘪螺痧|抢劫案/;
      const phase2Foreign = /\b(?:offrande|le temps que|la paix sur toi|das Bilden|dem Bauche|Griff am Messer|Ebenbild)\b/i;

      for (const [k, [zh, en]] of allEntries) {
        expect(k.includes('-'), `Unreachable hyphenated key "${k}"`).toBe(false);
        for (const ch of zh) {
          expect(ch.codePointAt(0)!, `Non-BMP char in lexicon key "${k}"`).toBeLessThanOrEqual(0xffff);
        }
        expect(phase2BadZh.test(zh), `Residual MT trap in "${k}": ${zh}`).toBe(false);
        if (en) {
          expect(phase2Foreign.test(en), `French/German leak in "${k}": ${en}`).toBe(false);
        }
      }

      expect(analyzeSanskritWord('tripiṭaka').meaningZh).toContain('三藏');
      expect(analyzeSanskritWord('triratna').meaningZh).toContain('三宝');
      expect(analyzeSanskritWord('śramaṇa').meaningZh).toContain('沙门');
      expect(analyzeSanskritWord('praṇamati').meaningZh).toContain('顶礼');
      expect(analyzeSanskritWord('araṇa').meaningZh).toContain('无诤');
      expect(analyzeSanskritWord('apraṇihita').meaningZh).toContain('无愿');
      expect(analyzeSanskritWord('akṛtaka').meaningZh).toContain('无为');
      expect(analyzeSanskritWord('svaḥ').meaningZh).toContain('天界');
      expect(analyzeSanskritWord('trāḥ').meaningZh).toContain('宝部种子');
      expect(analyzeSanskritWord('svāter').meaningZh).toContain('亢宿');
    });

    it('fixes sanskritLexicon.ts compound headGlossEn, ṇatva genitives, Arapacana, and double homage-to', () => {
      const vai = analyzeSanskritWord('vaiḍūryaprabharājāya');
      expect(vai.meaningEn).toMatch(/to\/for\b/i);
      expect(vai.meaningEn).toMatch(/king|sovereign/i);
      expect(vai.meaningEn).not.toMatch(/\+\s*to$/i);

      const matrinam = analyzeSanskritWord('mātṝṇām');
      expect(matrinam.grammar).toContain('Gen. Pl.');

      const arapacana = translateSanskritVerse('oṃ a ra pa ca na dhīḥ');
      expect(arapacana.meaningZh).toContain('悉昙字门总持');
      expect(arapacana.meaningZh).not.toContain('以及');
      expect(arapacana.meaningZh).not.toContain('不、非、无');

      const homage = translateSanskritVerse('oṃ namo bhagavate');
      expect(homage.meaningEn).not.toMatch(/homage to\s+to\b/i);
    });

    it('fixes translitPlaybackAlign.ts medial 三合 merge, colophon separator G===0, and Siddhaṃ/numeric separators', () => {
      const striSyls = analyzeSanskritProsody('strīṃ hūṃ');
      const aligned = alignClassicalTranslitToSyllables('悉底（三合）哩吽', striSyls);
      const tokens = aligned.filter((t) => t.kind === 'token');
      expect(tokens).toHaveLength(2);
      expect(tokens[0].text).toBe('悉底（三合）哩');
      expect(tokens[1].text).toBe('吽');

      const colophonOnly = alignClassicalTranslitToSyllables(
        '（此咒出自大藏经密教部唐不空三藏奉诏译本全文凡一百零八句）',
        analyzeSanskritProsody('oṃ')
      );
      expect(colophonOnly.every((t) => t.kind === 'separator')).toBe(true);

      const sidAligned = alignWhitespaceTokensToSyllables(
        '1. 𑖌𑖽 𑖮𑖳𑖽 𑗂 （三身）',
        analyzeSanskritProsody('oṃ hūṃ')
      );
      const sidToks = sidAligned.filter((t) => t.kind === 'token');
      expect(sidToks.map((t) => t.text)).toEqual(['𑖌𑖽', '𑖮𑖳𑖽']);
    });

    it('fixes bijaLexiconEngine.ts attributions, hrīḥ/hrīṃ separation, exact matching, and full-sequence prosody', () => {
      const ram = UNIFIED_BIJA_LEXICON.find((e) => e.bijaIast === 'raṃ')!;
      expect(ram.deity).not.toMatch(/Rāgarāja|Ratnasaṃbhava/);

      const ah = UNIFIED_BIJA_LEXICON.find((e) => e.bijaIast === 'āḥ')!;
      expect(ah.buddhistMeaning).toContain('sthiti');
      expect(ah.buddhistMeaning).not.toContain('exhalation');
      expect(ah.tangChinese).not.toMatch(/噁\s*\(阿\)\s*\/\s*阿/);

      const hrih = UNIFIED_BIJA_LEXICON.find((e) => e.bijaIast === 'hrīḥ')!;
      const hrim = UNIFIED_BIJA_LEXICON.find((e) => e.bijaIast === 'hrīṃ')!;
      expect(hrih.uddharaCodeNames).not.toContain('māyābīja');
      expect(hrim.uddharaCodeNames).not.toContain('hrīḥ');
      expect(hrim.uddharaCodeNames).not.toContain('hriH');

      const krim = UNIFIED_BIJA_LEXICON.find((e) => e.bijaIast === 'krīṃ')!;
      expect(krim.uddharaCodeNames).not.toContain('bīja');

      for (const e of UNIFIED_BIJA_LEXICON) {
        expect(e.modernChinese || '').not.toMatch(/[₍₎]/);
      }

      expect(decipherBijaSyllable('/').status).toBe('not_found');
      expect(decipherBijaSyllable('aḥ').status).toBe('not_found');
      expect(decipherBijaSyllable('阿').entry?.bijaIast).toBe('a');

      const maniRes = decipherBijaSyllable('oṃ maṇi padme hūṃ');
      expect(maniRes.prosodyAnalysis.words).toHaveLength(4);
    });

    it('unifies IPA across both transliterators and fixes SLP1 L->ḻ, o~->ॐ, Title-Case 3-letter words, EWTS, and cleanEditorialIast 2 ||', () => {
      expect(slp1ToIast('La')).toBe('ḻa');
      expect(slp1ToDevanagari('o~')).toBe('ॐ');
      expect(resolveSlp1OrIastToSlp1('Pra')).toBe('pra');
      expect(resolveSlp1OrIastToSlp1('Sva')).toBe('sva');
      expect(resolveSlp1OrIastToSlp1('Jna')).toBe('jna');
      expect(resolveSlp1OrIastToSlp1('Jña')).toBe('jYa');
      expect(devanagariToIast('ऩऱऴ')).toBe('naraḻa');
      expect(devanagariToSlp1('क॰')).toBe('ka');
      expect(ewtsToIast("b+wa ka'a 'a bau ShaT")).toBe('va kā a vauṣaṭ');
      expect(cleanEditorialIast('oṃ svāhā 2 ||')).toBe('oṃ svāhā 2 ||');

      // 100% IPA parity between primary sanskrit/transliterator and legacy core/transliterator
      const ipaPairs = ['buddha', 'pañca', 'citta', 'guru', 'rāja', 'hūṃ', 'oṃ maṇi padme hūṃ'];
      for (const w of ipaPairs) {
        expect(iastToIpa(w)).toBe(slp1ToIpa(iastToSlp1(w, 'strict')));
      }
      expect(slp1ToIpa('a||b')).toBe('ɐ‖b');

      // Varṇamālā philology fixes
      expect(SIDDHAM_CONSONANT_VARGAS[1].vargaNameZh).toBe('硬腭部 (遮字门)');
      expect(SIDDHAM_CONSONANT_VARGAS[2].letters[3].tangTranslitZh).toBe('荼');
      expect(SIDDHAM_CONSONANT_VARGAS[5].letters[1].articulationPlaceZh).toContain('顶音');
      expect(SIDDHAM_CONSONANT_VARGAS[5].letters[5].bijaMeaningZh).toContain('Ṣaṇḍha');
    });

    it('fixes prosody pause boundaries, halanta matraCount=0, oMkAra, sattvāṃś, phaṭ \'pi, and bare halanta phoneticMapper', () => {
      const commaProsody = analyzeSanskritProsody('bodhi, svāhā');
      expect(commaProsody[1].iast).toBe('dhi');
      expect(commaProsody[1].weight).toBe('laghu');

      const bareHalanta = analyzeSanskritProsody('ṭ');
      expect(bareHalanta[0].matraCount).toBe(0);

      expect(syllabifySlp1Word('oMkAra')[0].isOm).toBeFalsy();
      const sattvams = syllabifySlp1Word('sattvAMS');
      expect(sattvams).toHaveLength(2);
      expect(sattvams[1].coda).toBe('S');

      const phatPi = analyzeSanskritLine("phaṭ 'pi", { mode: 'strict' });
      expect(phatPi.words[0].syllables[0].weight).toBe('Guru');

      // Bare halanta never fabricates inherent 'a'
      expect(mapSyllableToChinesePhonetics('ṭ')).toEqual({ modernZh: '₍特₎', classicalZh: '吒' });
      expect(mapSyllableToChinesePhonetics('k')).toEqual({ modernZh: '₍克₎', classicalZh: '羯' });
      // oḥ visarga + post-consonantal candrabindu + matrix fixes
      expect(mapSyllableToChinesePhonetics('namoḥ'.slice(2)).modernZh).toBe('摩₍豁₎');
      expect(mapSyllableToChinesePhonetics('hoḥ').modernZh).toBe('霍₍豁₎');
      expect(mapSyllableToChinesePhonetics('tāl\u0310').modernZh).toBe('达₍尔恩₎');
      expect(mapSyllableToChinesePhonetics('gṛ').classicalZh).toBe('屹哩');
      expect(mapSyllableToChinesePhonetics('jo').modernZh).toBe('卓');
      expect(mapSyllableToChinesePhonetics('klīṃ').classicalZh).toBe('吉哩');
      expect(mapSyllableToChinesePhonetics('hrīṃ').classicalZh).toBe('纥林');
      expect(SYLLABLE_OVERRIDES['BrUM'].t).toBe('勃笼');
      expect(TRAD_WORD_REPLACEMENTS['BEzajye']).toBe('鞞杀逝');
    });

    it('resolves Pāṇini 8.4.46 post-r geminates, Siddhaṃ orthography, BHS folded variants & -adbhyaḥ/-manto/-ayiṣyāmi inflections without dhatu_mantra fallback', () => {
      const cases: Array<[string, string]> = [
        ['dharmma', '正法'],
        ['kīrtti', '誉'],
        ['mūrtti', '尊身'],
        ['kṣettra', '田'],
        ['cchinda', '断除'],
        ['siddhyantu', '成就'],
        ['buddhāvilokite', '佛所观照'],
        ['senapataye', '大将'],
        ['vibhuṣita', '庄严'],
        ['mahākaruṇikāya', '大悲'],
        ['praptāya', '证得'],
        ['veśramaṇāya', '毗沙门'],
        ['saṃcūdayāmi', '警策'],
        ['bhaved', '愿成为'],
        ['arhadbhyaḥ', '阿罗汉'],
        ['āyuṣmanto', '具寿'],
        ['pravartate', '运转'],
        ['māvarttayiṣyāmi', '转诵'],
        ['kīrttayiṣyami', '我当'],
        ['vimale', '离垢'],
        ['suprabhe', '妙光'],
        ['nidarśane', '示现'],
      ];
      for (const [token, expectedZh] of cases) {
        const res = analyzeSanskritWord(token);
        expect(res.sourceLayer, `token=${token}`).not.toBe('dhatu_mantra');
        expect(res.meaningZh, `token=${token}`).toContain(expectedZh);
      }
      // Declarative 1st-person verb derived from imperative stem must not retain stray exclamation mark
      expect(analyzeSanskritWord('saṃcūdayāmi').meaningZh).not.toMatch(/[！!]$/);
    });

    it('resolves Wave-4 classical/BHS inflections, external sandhi, enclitics (-īti/-ety/-o\'ham), ṇatva, and epenthesis without dhatu_mantra fallback', () => {
      const wave4Cases: Array<[string, string]> = [
        ['bodhisatvo', '菩萨'],
        ['bhikṣubhir', '比丘'],
        ['bhikṣuṇā', '比丘'],
        ['bhagavatpādau', '世尊双足'],
        ['nirvāṇadhātau', '涅槃'],
        ['śikṣitavyaṃ', '修学'],
        ['kariṣyati', '成就'],
        ['kariṣyāmīti', '如是'],
        ['bhadantety', '大德'],
        ["svabhāvaśuddho'ham", '自性清净'],
        ['āstīrṇakaṭhinād', '功德衣'],
        ['sarvaśatrūn', '怨敌'],
        ['bhikṣavaś', '比丘'],
        ['nirudhyante', '寂灭'],
        ['vipācayet', '化导'],
        ['svayaṃkṛtañ', '自'],
        ['bhaviṣyaty', '当成'],
        ['vajariṇa', '金刚'],
        ['āhāriṇyā', '食精气'],
        ['lakṣaṇair', '相'],
        ['dharmeṣv', '正法'],
        ['hetus', '因'],
        ['tasmād', '是故'],
        ['yajṇopavīta', '圣线'],
        ['muṇca', '释放'],
        ['saṅhara', '摄'],
      ];
      for (const [token, expectedZh] of wave4Cases) {
        const res = analyzeSanskritWord(token);
        expect(res.sourceLayer, `Wave-4 token=${token}`).not.toBe('dhatu_mantra');
        expect(res.meaningZh, `Wave-4 token=${token}`).toContain(expectedZh);
      }
    });
  });
});

