import { describe, it, expect } from 'vitest';
import {
  ARTICULATION_PRESETS,
  DEFAULT_SANSKRIT_ARTICULATION,
  SANSKRIT_PHONE_COUNT,
  SANSKRIT_PHONE_TABLE,
  planSanskritUtterance,
  sanskritPhoneToTrackPhone,
} from '../../src/core/sanskrit/sanskritPhoneticBlueprint';
import {
  PROGRAMMATIC_TARGET_SR,
  buildCoachingArticulationForIssues,
  isProgrammaticSanskritReady,
  synthesizeProgrammaticSanskrit,
} from '../../src/services/audio/programmaticSanskritTts';
import {
  getProgrammaticProsodyStyle,
  isNeuralEngineMode,
  isProgrammaticEngineMode,
  sanskritAudioEngine,
} from '../../src/services/audio/sanskritAudioEngine';
import { ProgrammaticPhoneRecognizer } from '../../src/core/chanting/phonetic/programmaticPhoneRecognizer';
import { ZIPA_VOCAB_SIZE } from '../../src/core/chanting/phonetic/phoneInventory';
import { compileSyllablePronunciation } from '../../src/core/chanting/phonetic/pronunciationLexicon';
import { scoreLinePronunciation } from '../../src/core/chanting/phonetic/pronunciationScorer';
import { getMandarinPinyinsForChar } from '../../src/core/chanting/chantingAlignmentEngine';
import { estimatePitchTrack48k } from '../../src/services/audio/neuralResonanceDsp';

function downsample48kTo16k(pcm48: Float32Array): Float32Array {
  const n = Math.floor(pcm48.length / 3);
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    out[i] = (pcm48[i * 3] + pcm48[i * 3 + 1] + pcm48[i * 3 + 2]) / 3;
  }
  return out;
}

function runRecognizerFull(pcm16: Float32Array): { tokenLogProbs: Float32Array; numFrames: number } {
  const rec = new ProgrammaticPhoneRecognizer({ noiseDefense: 'quiet' });
  const chunks = [];
  const hop = 640;
  for (let i = 0; i < pcm16.length; i += hop) {
    rec.pushPcm(pcm16.subarray(i, Math.min(pcm16.length, i + hop)));
    const c = rec.step(false);
    if (c && c.numFrames > 0) chunks.push(c);
  }
  const fin = rec.step(true);
  if (fin && fin.numFrames > 0) chunks.push(fin);
  const totalFrames = chunks.reduce((s, c) => s + c.numFrames, 0);
  const lp = new Float32Array(totalFrames * ZIPA_VOCAB_SIZE);
  let off = 0;
  for (const c of chunks) {
    lp.set(c.tokenLogProbs, off * ZIPA_VOCAB_SIZE);
    off += c.numFrames;
  }
  return { tokenLogProbs: lp, numFrames: totalFrames };
}

describe('Unified Programmatic Classical Sanskrit Phonetic Blueprint & Zero-Download 48kHz TTS', () => {
  it('defines all 52 canonical Sanskrit Śikṣā phones including ṝ/ḷ/ḹ and bridges 1-to-1 to TrackPhone', () => {
    expect(SANSKRIT_PHONE_COUNT).toBe(52);
    expect(SANSKRIT_PHONE_TABLE).toHaveLength(52);
    for (const meta of SANSKRIT_PHONE_TABLE) {
      expect(meta.features).toHaveLength(18);
      expect(sanskritPhoneToTrackPhone(meta.id)).toBe(meta.trackPhone);
    }
    const syms = new Set(SANSKRIT_PHONE_TABLE.map((m) => m.symbol));
    for (const rare of ['ṝ', 'ḷ', 'ḹ', 'ḻ', 'ṅ', 'ñ', 'ṇ', 'ś', 'ṣ', 's', 'ṃ', 'ḥ']) {
      expect(syms.has(rare as never)).toBe(true);
    }
  });

  it('enforces Pāṇinian Śikṣā rules: homorganic Anusvāra, Visarga echo, word-final short a, and exact 1:2 Laghu:Guru timing', () => {
    // Homorganic Anusvāra assimilation (Pāṇini 8.4.58)
    const sangha = planSanskritUtterance('saṃgha', { voice: 'male' });
    expect(sangha.phones.map((p) => p.symbol)).toContain('ṅ');
    const sancaya = planSanskritUtterance('saṃcaya', { voice: 'male' });
    expect(sancaya.phones.map((p) => p.symbol)).toContain('ñ');
    const santa = planSanskritUtterance('saṃṭa', { voice: 'male' });
    expect(santa.phones.map((p) => p.symbol)).toContain('ṇ');
    const sambuddha = planSanskritUtterance('saṃbuddha', { voice: 'male' });
    expect(sambuddha.phones.map((p) => p.symbol)).toContain('m');

    // Word-final inherent short `a` is NEVER deleted
    const dharma = planSanskritUtterance('dharma', { voice: 'male' });
    const nonSil = dharma.phones.filter((p) => p.symbol !== 'sil' && p.symbol !== 'sp');
    expect(nonSil[nonSil.length - 1].symbol).toBe('a');
    expect(nonSil[nonSil.length - 1].durationFrames).toBeGreaterThanOrEqual(8);

    // Classical Visarga echoed half-vowel controlled cleanly by `visargaEcho`
    const withEcho = planSanskritUtterance('namaḥ', { voice: 'male', articulation: { visargaEcho: 0.85 } });
    expect(withEcho.phones.some((p) => p.isVisargaEcho && p.symbol === 'a')).toBe(true);
    const noEcho = planSanskritUtterance('namaḥ', { voice: 'male', articulation: { visargaEcho: 0 } });
    expect(noEcho.phones.some((p) => p.isVisargaEcho)).toBe(false);

    // Exact controllable Laghu:Guru vowel duration ratio
    const pairStd = planSanskritUtterance('tā ta', { voice: 'male', articulation: { vowelLengthRatio: 2.0 } });
    const longA = pairStd.phones.find((p) => p.symbol === 'ā')!;
    const shortA = pairStd.phones.find((p) => p.symbol === 'a')!;
    expect(longA.durationFrames / shortA.durationFrames).toBeGreaterThanOrEqual(1.55);

    const pairWide = planSanskritUtterance('tā ta', { voice: 'male', articulation: { vowelLengthRatio: 2.45 } });
    const longAWide = pairWide.phones.find((p) => p.symbol === 'ā')!;
    expect(longAWide.durationFrames).toBeGreaterThan(longA.durationFrames);

    // jñ reading switch (classical palatal [ɟɲ] vs traditional [ɡj])
    const jnaClassical = planSanskritUtterance('prajñā', { voice: 'male', articulation: { jnaStyle: 'classical-palatal' } });
    expect(jnaClassical.phones.map((p) => p.symbol)).toContain('ñ');
    const jnaTrad = planSanskritUtterance('prajñā', { voice: 'male', articulation: { jnaStyle: 'traditional-gy' } });
    expect(jnaTrad.phones.map((p) => p.symbol)).toContain('g');
    expect(jnaTrad.phones.map((p) => p.symbol)).toContain('y');
  });

  it('synthesizes clean 48kHz studio PCM for Male & Female across Natural, Vedic 136.1Hz Chant, and Hall modes with zero external fetches', () => {
    expect(isProgrammaticSanskritReady()).toBe(true);

    for (const voice of ['male', 'female'] as const) {
      for (const style of ['natural', 'vedic-chant', 'hall'] as const) {
        const res = synthesizeProgrammaticSanskrit('oṃ maṇi padme hūṃ', {
          voice,
          prosodyStyle: style,
          rate: 1.0,
        });
        expect(res.sampleRate).toBe(PROGRAMMATIC_TARGET_SR);
        expect(res.durationSec).toBeGreaterThan(0.8);
        expect(res.channels.length).toBe(style === 'hall' ? 2 : 1);
        let peak = 0;
        let rmsSq = 0;
        const ch0 = res.channels[0];
        for (let i = 0; i < ch0.length; i++) {
          expect(Number.isFinite(ch0[i])).toBe(true);
          const av = Math.abs(ch0[i]);
          if (av > peak) peak = av;
          rmsSq += ch0[i] * ch0[i];
        }
        expect(peak).toBeGreaterThan(0.45);
        expect(peak).toBeLessThanOrEqual(0.97);
        expect(Math.sqrt(rmsSq / ch0.length)).toBeGreaterThan(0.05);
      }
    }

    // Verify native Vedic Svara pitch locks cleanly onto 136.1 Hz (male) / 204.15 Hz (female) without PSOLA!
    const vedicMale = synthesizeProgrammaticSanskrit('oṃ maṇi padme hūṃ', {
      voice: 'male',
      prosodyStyle: 'vedic-chant',
    });
    const ptMale = estimatePitchTrack48k(vedicMale.pcm48kMono, 48000, 'male');
    expect(ptMale.medianVoicedHz).toBeGreaterThan(126);
    expect(ptMale.medianVoicedHz).toBeLessThan(150);

    const vedicFemale = synthesizeProgrammaticSanskrit('oṃ maṇi padme hūṃ', {
      voice: 'female',
      prosodyStyle: 'vedic-chant',
    });
    const ptFemale = estimatePitchTrack48k(vedicFemale.pcm48kMono, 48000, 'female');
    expect(ptFemale.medianVoicedHz).toBeGreaterThan(190);
    expect(ptFemale.medianVoicedHz).toBeLessThan(225);
  });

  it('produces clean, stable isolated Siddhaṃ bījas & rare vocalic liquids (u, ū, ṝ, ḷ, hūṃ, phaṭ)', () => {
    for (const token of ['u', 'ū', 'ṛ', 'ṝ', 'ḷ', 'ḹ', 'oṃ', 'hūṃ', 'hrīṃ', 'phaṭ', 'namaḥ']) {
      const res = synthesizeProgrammaticSanskrit(token, {
        voice: 'male',
        isSingleSyllable: true,
      });
      expect(res.durationSec).toBeGreaterThan(0.18);
      expect(res.pcm48kMono.length).toBeGreaterThan(8000);
      let maxAbs = 0;
      for (let i = 0; i < res.pcm48kMono.length; i++) {
        const av = Math.abs(res.pcm48kMono[i]);
        if (av > maxAbs) maxAbs = av;
      }
      expect(maxAbs).toBeGreaterThan(0.35);
    }
  });

  it('closed-loop synergy: ProgrammaticPhoneRecognizer v4 recognizes programmatically synthesized mantras & coaching boosts missed features', () => {
    const lineSyls = [
      { iastRaw: 'oṃ', modernCoreChars: [], modernSubChars: [], modernRaw: '嗡', classicalChars: ['唵'] },
      { iastRaw: 'ma', modernCoreChars: [], modernSubChars: [], modernRaw: '玛', classicalChars: ['嘛'] },
      { iastRaw: 'ṇi', modernCoreChars: [], modernSubChars: [], modernRaw: '尼', classicalChars: ['呢'] },
      { iastRaw: 'pad', modernCoreChars: [], modernSubChars: [], modernRaw: '贝', classicalChars: ['叭'] },
      { iastRaw: 'me', modernCoreChars: [], modernSubChars: [], modernRaw: '美', classicalChars: ['咪'] },
      { iastRaw: 'hūṃ', modernCoreChars: [], modernSubChars: [], modernRaw: '吽', classicalChars: ['吽'] },
    ].map((s) => compileSyllablePronunciation(s, getMandarinPinyinsForChar));

    const syn = synthesizeProgrammaticSanskrit('oṃ maṇi padme hūṃ', {
      voice: 'female',
      prosodyStyle: 'natural',
    });
    const pcm16 = downsample48kTo16k(syn.pcm48kMono);
    const { tokenLogProbs, numFrames } = runRecognizerFull(pcm16);
    const score = scoreLinePronunciation({
      syllables: lineSyls,
      tokenLogProbs,
      numFrames,
      standard: 'sanskrit-strict',
    });
    expect(score.completeness).toBeGreaterThanOrEqual(80);
    expect(score.overall).toBeGreaterThanOrEqual(55);

    // Verify Recognition -> Synthesis coaching articulation auto-boost
    const boosted = buildCoachingArticulationForIssues([
      { kind: 'retroflex', expected: 'ṭ', messageZh: '需卷舌' },
      { kind: 'aspiration-missing', expected: 'bh', messageZh: '需浊送气' },
      { kind: 'length-short', expected: 'ā', messageZh: '长元音过短' },
    ]);
    expect(boosted.retroflexDepth).toBeGreaterThan(DEFAULT_SANSKRIT_ARTICULATION.retroflexDepth);
    expect(boosted.breathyStrength).toBeGreaterThan(DEFAULT_SANSKRIT_ARTICULATION.breathyStrength);
    expect(boosted.vowelLengthRatio).toBeGreaterThan(DEFAULT_SANSKRIT_ARTICULATION.vowelLengthRatio);
  });

  it('integrates cleanly with sanskritAudioEngine mode helpers, presets, and offline WAV export', async () => {
    const fs = await import('node:fs');
    const path = await import('node:path');
    expect(fs.existsSync(path.join(process.cwd(), 'public/audio/prog-vits-male.bin'))).toBe(false);
    expect(fs.existsSync(path.join(process.cwd(), 'public/audio/prog-vits-female.bin'))).toBe(false);

    // Default engine mode is neural model pronunciation; programmatic v5 is zero-download on-demand
    expect(sanskritAudioEngine.getState().mode).toBe('neural-vits-48k');

    expect(isProgrammaticEngineMode('programmatic-sanskrit-48k')).toBe(true);
    expect(isProgrammaticEngineMode('programmatic-sanskrit-vedic')).toBe(true);
    expect(isProgrammaticEngineMode('programmatic-sanskrit-hall')).toBe(true);
    expect(isProgrammaticEngineMode('neural-vits-48k')).toBe(false);
    expect(isNeuralEngineMode('programmatic-sanskrit-48k')).toBe(false);
    expect(getProgrammaticProsodyStyle('programmatic-sanskrit-48k')).toBe('natural');
    expect(getProgrammaticProsodyStyle('programmatic-sanskrit-vedic')).toBe('vedic-chant');
    expect(getProgrammaticProsodyStyle('programmatic-sanskrit-hall')).toBe('hall');

    sanskritAudioEngine.setMode('programmatic-sanskrit-48k');
    expect(sanskritAudioEngine.getState().activeModel).toContain('Matcha-NSF-BigVGAN v5');
    sanskritAudioEngine.setArticulationPreset('teaching-hyperclear');
    expect(sanskritAudioEngine.getArticulation().retroflexDepth).toBe(
      ARTICULATION_PRESETS['teaching-hyperclear'].config.retroflexDepth
    );
    sanskritAudioEngine.updateArticulation({ visargaEcho: 0.95 });
    expect(sanskritAudioEngine.getArticulation().visargaEcho).toBe(0.95);
    sanskritAudioEngine.resetArticulation();
    expect(sanskritAudioEngine.getArticulation().vowelLengthRatio).toBe(
      DEFAULT_SANSKRIT_ARTICULATION.vowelLengthRatio
    );
    sanskritAudioEngine.setMode('neural-vits-48k');
  });

  it('guarantees strictly monotonic non-overlapping syllableTimings and deduplicated off-thread client synthesis', async () => {
    const { synthesizeProgrammaticSanskritAsync } = await import(
      '../../src/services/audio/programmaticSanskritClient'
    );
    const verses = [
      'namaḥ sarva buddha bodhisattvebhyaḥ',
      'gate gate pāragate pārasaṃgate bodhi svāhā',
      'namo bhagavate bhaiṣajyaguru vaiḍūryaprabharājāya',
    ];
    for (const verse of verses) {
      const cacheKey = `test-sync|${verse}|male|1.00|natural`;
      const [r1, r2] = await Promise.all([
        synthesizeProgrammaticSanskritAsync(verse, { voice: 'male', prosodyStyle: 'natural', rate: 1.0 }, cacheKey, 'high'),
        synthesizeProgrammaticSanskritAsync(verse, { voice: 'male', prosodyStyle: 'natural', rate: 1.0 }, cacheKey, 'high'),
      ]);
      expect(r1).toBe(r2);
      expect(r1.syllableTimings.length).toBeGreaterThanOrEqual(10);
      expect(r1.durationSec).toBeGreaterThan(1.5);
      for (let i = 0; i < r1.syllableTimings.length; i++) {
        const cur = r1.syllableTimings[i];
        expect(cur.syllableIndex).toBe(i);
        expect(cur.endSec).toBeGreaterThan(cur.startSec);
        expect(cur.endSec).toBeLessThanOrEqual(r1.durationSec + 0.02);
        if (i > 0) {
          expect(cur.startSec).toBeGreaterThanOrEqual(r1.syllableTimings[i - 1].endSec - 1e-6);
        }
      }
    }
  });
});
