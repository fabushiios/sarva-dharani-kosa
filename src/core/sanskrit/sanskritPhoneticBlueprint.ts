/**
 * src/core/sanskrit/sanskritPhoneticBlueprint.ts
 *
 * Unified Classical Sanskrit Śikṣā Phonology, Chandas Prosody & Articulatory Blueprint
 * shared by BOTH Programmatic Pronunciation (TTS) and Programmatic Recognition (ASR/Coaching).
 *
 * Eliminates every black-box limitation of external VITS models (`sa.onnx`):
 *  - Complete 52-phone Classical Sanskrit inventory (preserves `ṝ`, `ḷ`, `ḹ`, `ḻ`, never collapses)
 *  - Zero word-final short `a` schwa deletion (`dharma` -> `d-h-a-r-m-a`, never `dharm`)
 *  - Context-aware Śikṣā Anusvāra (`ṃ`) homorganic nasal assimilation (`ŋ/ɲ/ɳ/n/m/ṃ`)
 *  - Classical Visarga (`ḥ`) voiceless breath + configurable half-vowel echo (`namaḥ` -> `na-ma-hᵃ`)
 *  - Authentic geminate consonant closure hold (`buddha`, `sattva`, `tuttāre`)
 *  - Rock-solid isolated vowels & Siddhaṃ bījas (`oṃ`, `hūṃ`, `hrīṃ`, `bhrūṃ`, `u`, `ū`, `phaṭ`)
 *  - Strict Chandas 1:2 Laghu:Guru Mātrā timing + native F0(t) planning (Natural & 136.1 Hz Vedic Svara)
 *  - 18-dim Pāṇinian articulatory feature vectors (Sthāna + Prayatna) & real-time tunable controls
 *  - 1-to-1 bridge to `phoneInventory.ts` (`TrackPhone` / `ZIPA_TOKENS`) for recognition-synthesis synergy
 */

import { analyzeSanskritProsody, type SyllableAnalysis } from './prosody';
import { cleanEditorialIast, normalizeForeignSanskritLoans } from './transliterator';
import { PhoneClass, TrackPhone, type PhoneClassId, type TrackPhoneId } from '../chanting/phonetic/phoneInventory';

export const SANSKRIT_PHONE_SYMBOLS = [
  'sil', // 0: utterance boundary silence
  'sp',  // 1: short word/clause pause
  // 14 Classical Svaras (Vowels)
  'a',   // 2
  'ā',   // 3
  'i',   // 4
  'ī',   // 5
  'u',   // 6
  'ū',   // 7
  'ṛ',   // 8
  'ṝ',   // 9
  'ḷ',   // 10
  'ḹ',   // 11
  'e',   // 12
  'ai',  // 13
  'o',   // 14
  'au',  // 15
  // 5 Velars (Kaṇṭhya)
  'k',   // 16
  'kh',  // 17
  'g',   // 18
  'gh',  // 19
  'ṅ',   // 20
  // 5 Palatals (Tālavya)
  'c',   // 21
  'ch',  // 22
  'j',   // 23
  'jh',  // 24
  'ñ',   // 25
  // 5 Retroflexes (Mūrdhanya)
  'ṭ',   // 26
  'ṭh',  // 27
  'ḍ',   // 28
  'ḍh',  // 29
  'ṇ',   // 30
  // 5 Dentals (Dantya)
  't',   // 31
  'th',  // 32
  'd',   // 33
  'dh',  // 34
  'n',   // 35
  // 5 Labials (Oṣṭhya)
  'p',   // 36
  'ph',  // 37
  'b',   // 38
  'bh',  // 39
  'm',   // 40
  // 4 Semivowels / Liquids (Antaḥstha)
  'y',   // 41
  'r',   // 42
  'l',   // 43
  'v',   // 44
  // 4 Fricatives / Aspirate (Ūṣman)
  'ś',   // 45
  'ṣ',   // 46
  's',   // 47
  'h',   // 48
  // 3 Modifiers / Vedic lateral
  'ṃ',   // 49: resonant anusvāra / candrabindu coda
  'ḥ',   // 50: visarga voiceless glottal breath
  'ḻ',   // 51: Vedic retroflex lateral
] as const;

export type SanskritPhoneSymbol = (typeof SANSKRIT_PHONE_SYMBOLS)[number];
export const SANSKRIT_PHONE_COUNT = SANSKRIT_PHONE_SYMBOLS.length; // 52

export const SANSKRIT_PHONE_TO_ID: Readonly<Record<SanskritPhoneSymbol, number>> = Object.freeze(
  Object.fromEntries(SANSKRIT_PHONE_SYMBOLS.map((sym, idx) => [sym, idx])) as Record<
    SanskritPhoneSymbol,
    number
  >
);

export const ARTICULATORY_FEATURE_DIM = 18;

/**
 * Pāṇinian 18-dim articulatory feature layout per phone:
 *  0: is_vowel
 *  1: is_stop
 *  2: is_nasal
 *  3: is_fricative
 *  4: is_liquid_glide
 *  5: is_silence
 *  6: place_velar
 *  7: place_palatal
 *  8: place_retroflex
 *  9: place_dental
 * 10: place_labial
 * 11: place_glottal
 * 12: voiced
 * 13: aspirated (voiceless or voiced mahāprāṇa)
 * 14: breathy (voiced mahāprāṇa + voiced h)
 * 15: long_vowel
 * 16: nasalized
 * 17: diphthong
 */
export interface SanskritPhoneMeta {
  id: number;
  symbol: SanskritPhoneSymbol;
  isVowel: boolean;
  isLongVowel: boolean;
  isStop: boolean;
  isNasal: boolean;
  isFricative: boolean;
  isLiquidGlide: boolean;
  isSilence: boolean;
  place: 'none' | 'velar' | 'palatal' | 'retroflex' | 'dental' | 'labial' | 'glottal';
  voiced: boolean;
  aspirated: boolean;
  breathy: boolean;
  nasalized: boolean;
  diphthong: boolean;
  /** Default base duration in milliseconds at 1.0x standard reciting tempo */
  baseDurMs: number;
  /** Mapped 37-class TrackPhone in `phoneInventory.ts` for ASR <-> TTS synergy */
  trackPhone: TrackPhoneId;
  /** Mapped 17-class coarse PhoneClass in `phoneInventory.ts` */
  coarseClass: PhoneClassId;
  /** 18-dim Pāṇinian articulatory feature vector */
  features: Float32Array;
}

interface RawPhoneDef {
  sym: SanskritPhoneSymbol;
  kind: 'sil' | 'vowel' | 'stop' | 'nasal' | 'fric' | 'approx';
  place: SanskritPhoneMeta['place'];
  voiced: boolean;
  asp?: boolean;
  breathy?: boolean;
  long?: boolean;
  nasalized?: boolean;
  diphthong?: boolean;
  baseDurMs: number;
  track: TrackPhoneId;
  coarse: PhoneClassId;
}

const RAW_PHONE_DEFS: readonly RawPhoneDef[] = [
  { sym: 'sil', kind: 'sil', place: 'none', voiced: false, baseDurMs: 55, track: TrackPhone.Blank, coarse: PhoneClass.Blank },
  { sym: 'sp',  kind: 'sil', place: 'none', voiced: false, baseDurMs: 48, track: TrackPhone.Blank, coarse: PhoneClass.Blank },
  // Vowels (1:2 short:long ratio preserved directly in baseDurMs!)
  { sym: 'a',   kind: 'vowel', place: 'glottal',   voiced: true, baseDurMs: 96,  track: TrackPhone.A,  coarse: PhoneClass.A },
  { sym: 'ā',   kind: 'vowel', place: 'glottal',   voiced: true, long: true, baseDurMs: 192, track: TrackPhone.AA, coarse: PhoneClass.A },
  { sym: 'i',   kind: 'vowel', place: 'palatal',   voiced: true, baseDurMs: 92,  track: TrackPhone.I,  coarse: PhoneClass.I },
  { sym: 'ī',   kind: 'vowel', place: 'palatal',   voiced: true, long: true, baseDurMs: 184, track: TrackPhone.I,  coarse: PhoneClass.I },
  { sym: 'u',   kind: 'vowel', place: 'labial',    voiced: true, baseDurMs: 94,  track: TrackPhone.U,  coarse: PhoneClass.U },
  { sym: 'ū',   kind: 'vowel', place: 'labial',    voiced: true, long: true, baseDurMs: 188, track: TrackPhone.U,  coarse: PhoneClass.U },
  { sym: 'ṛ',   kind: 'vowel', place: 'retroflex', voiced: true, baseDurMs: 108, track: TrackPhone.R,  coarse: PhoneClass.L },
  { sym: 'ṝ',   kind: 'vowel', place: 'retroflex', voiced: true, long: true, baseDurMs: 205, track: TrackPhone.R,  coarse: PhoneClass.L },
  { sym: 'ḷ',   kind: 'vowel', place: 'dental',    voiced: true, baseDurMs: 108, track: TrackPhone.L,  coarse: PhoneClass.L },
  { sym: 'ḹ',   kind: 'vowel', place: 'dental',    voiced: true, long: true, baseDurMs: 200, track: TrackPhone.L,  coarse: PhoneClass.L },
  { sym: 'e',   kind: 'vowel', place: 'palatal',   voiced: true, long: true, baseDurMs: 178, track: TrackPhone.E,  coarse: PhoneClass.E },
  { sym: 'ai',  kind: 'vowel', place: 'palatal',   voiced: true, long: true, diphthong: true, baseDurMs: 196, track: TrackPhone.A, coarse: PhoneClass.A },
  { sym: 'o',   kind: 'vowel', place: 'labial',    voiced: true, long: true, baseDurMs: 182, track: TrackPhone.O,  coarse: PhoneClass.O },
  { sym: 'au',  kind: 'vowel', place: 'labial',    voiced: true, long: true, diphthong: true, baseDurMs: 200, track: TrackPhone.O, coarse: PhoneClass.O },
  // Velars
  { sym: 'k',   kind: 'stop',  place: 'velar',     voiced: false, baseDurMs: 80, track: TrackPhone.K,  coarse: PhoneClass.K },
  { sym: 'kh',  kind: 'stop',  place: 'velar',     voiced: false, asp: true, baseDurMs: 104, track: TrackPhone.K, coarse: PhoneClass.K },
  { sym: 'g',   kind: 'stop',  place: 'velar',     voiced: true,  baseDurMs: 72, track: TrackPhone.G,  coarse: PhoneClass.K },
  { sym: 'gh',  kind: 'stop',  place: 'velar',     voiced: true,  asp: true, breathy: true, baseDurMs: 108, track: TrackPhone.G, coarse: PhoneClass.K },
  { sym: 'ṅ',   kind: 'nasal', place: 'velar',     voiced: true,  nasalized: true, baseDurMs: 92, track: TrackPhone.NG, coarse: PhoneClass.N },
  // Palatals
  { sym: 'c',   kind: 'stop',  place: 'palatal',   voiced: false, baseDurMs: 78, track: TrackPhone.C,  coarse: PhoneClass.C },
  { sym: 'ch',  kind: 'stop',  place: 'palatal',   voiced: false, asp: true, baseDurMs: 108, track: TrackPhone.C, coarse: PhoneClass.C },
  { sym: 'j',   kind: 'stop',  place: 'palatal',   voiced: true,  baseDurMs: 92, track: TrackPhone.J,  coarse: PhoneClass.C },
  { sym: 'jh',  kind: 'stop',  place: 'palatal',   voiced: true,  asp: true, breathy: true, baseDurMs: 112, track: TrackPhone.J, coarse: PhoneClass.C },
  { sym: 'ñ',   kind: 'nasal', place: 'palatal',   voiced: true,  nasalized: true, baseDurMs: 90, track: TrackPhone.NY, coarse: PhoneClass.N },
  // Retroflexes
  { sym: 'ṭ',   kind: 'stop',  place: 'retroflex', voiced: false, baseDurMs: 86, track: TrackPhone.TT, coarse: PhoneClass.T },
  { sym: 'ṭh',  kind: 'stop',  place: 'retroflex', voiced: false, asp: true, baseDurMs: 106, track: TrackPhone.TT, coarse: PhoneClass.T },
  { sym: 'ḍ',   kind: 'stop',  place: 'retroflex', voiced: true,  baseDurMs: 82, track: TrackPhone.DD, coarse: PhoneClass.T },
  { sym: 'ḍh',  kind: 'stop',  place: 'retroflex', voiced: true,  asp: true, breathy: true, baseDurMs: 108, track: TrackPhone.DD, coarse: PhoneClass.T },
  { sym: 'ṇ',   kind: 'nasal', place: 'retroflex', voiced: true,  nasalized: true, baseDurMs: 88, track: TrackPhone.NN, coarse: PhoneClass.N },
  // Dentals
  { sym: 't',   kind: 'stop',  place: 'dental',    voiced: false, baseDurMs: 84, track: TrackPhone.T,  coarse: PhoneClass.T },
  { sym: 'th',  kind: 'stop',  place: 'dental',    voiced: false, asp: true, baseDurMs: 108, track: TrackPhone.T, coarse: PhoneClass.T },
  { sym: 'd',   kind: 'stop',  place: 'dental',    voiced: true,  baseDurMs: 86, track: TrackPhone.D,  coarse: PhoneClass.T },
  { sym: 'dh',  kind: 'stop',  place: 'dental',    voiced: true,  asp: true, breathy: true, baseDurMs: 100, track: TrackPhone.D, coarse: PhoneClass.T },
  { sym: 'n',   kind: 'nasal', place: 'dental',    voiced: true,  nasalized: true, baseDurMs: 86, track: TrackPhone.N,  coarse: PhoneClass.N },
  // Labials
  { sym: 'p',   kind: 'stop',  place: 'labial',    voiced: false, baseDurMs: 74, track: TrackPhone.P,  coarse: PhoneClass.P },
  { sym: 'ph',  kind: 'stop',  place: 'labial',    voiced: false, asp: true, baseDurMs: 104, track: TrackPhone.P, coarse: PhoneClass.P },
  { sym: 'b',   kind: 'stop',  place: 'labial',    voiced: true,  baseDurMs: 82, track: TrackPhone.B,  coarse: PhoneClass.P },
  { sym: 'bh',  kind: 'stop',  place: 'labial',    voiced: true,  asp: true, breathy: true, baseDurMs: 102, track: TrackPhone.B, coarse: PhoneClass.P },
  { sym: 'm',   kind: 'nasal', place: 'labial',    voiced: true,  nasalized: true, baseDurMs: 84, track: TrackPhone.M,  coarse: PhoneClass.M },
  // Semivowels / Liquids
  { sym: 'y',   kind: 'approx', place: 'palatal',   voiced: true, baseDurMs: 72, track: TrackPhone.J_GLIDE, coarse: PhoneClass.I },
  { sym: 'r',   kind: 'approx', place: 'retroflex', voiced: true, baseDurMs: 60, track: TrackPhone.R, coarse: PhoneClass.L },
  { sym: 'l',   kind: 'approx', place: 'dental',    voiced: true, baseDurMs: 76, track: TrackPhone.L, coarse: PhoneClass.L },
  { sym: 'v',   kind: 'approx', place: 'labial',    voiced: true, baseDurMs: 60, track: TrackPhone.V, coarse: PhoneClass.V },
  // Fricatives & Aspirate
  { sym: 'ś',   kind: 'fric',  place: 'palatal',   voiced: false, baseDurMs: 112, track: TrackPhone.SH,  coarse: PhoneClass.S },
  { sym: 'ṣ',   kind: 'fric',  place: 'retroflex', voiced: false, baseDurMs: 108, track: TrackPhone.SSH, coarse: PhoneClass.S },
  { sym: 's',   kind: 'fric',  place: 'dental',    voiced: false, baseDurMs: 106, track: TrackPhone.S,   coarse: PhoneClass.S },
  { sym: 'h',   kind: 'fric',  place: 'glottal',   voiced: true,  asp: true, breathy: true, baseDurMs: 96, track: TrackPhone.H, coarse: PhoneClass.H },
  // Modifiers & Vedic lateral
  { sym: 'ṃ',   kind: 'nasal',  place: 'labial',    voiced: true,  nasalized: true, baseDurMs: 114, track: TrackPhone.M, coarse: PhoneClass.M },
  { sym: 'ḥ',   kind: 'fric',   place: 'glottal',   voiced: false, asp: true, baseDurMs: 98, track: TrackPhone.H, coarse: PhoneClass.H },
  { sym: 'ḻ',   kind: 'approx', place: 'retroflex', voiced: true,  baseDurMs: 76, track: TrackPhone.L, coarse: PhoneClass.L },
];

function buildFeatures(d: RawPhoneDef): Float32Array {
  const f = new Float32Array(ARTICULATORY_FEATURE_DIM);
  if (d.kind === 'vowel') f[0] = 1;
  if (d.kind === 'stop') f[1] = 1;
  if (d.kind === 'nasal') f[2] = 1;
  if (d.kind === 'fric') f[3] = 1;
  if (d.kind === 'approx') f[4] = 1;
  if (d.kind === 'sil') f[5] = 1;
  if (d.place === 'velar') f[6] = 1;
  if (d.place === 'palatal') f[7] = 1;
  if (d.place === 'retroflex') f[8] = 1;
  if (d.place === 'dental') f[9] = 1;
  if (d.place === 'labial') f[10] = 1;
  if (d.place === 'glottal') f[11] = 1;
  if (d.voiced) f[12] = 1;
  if (d.asp) f[13] = 1;
  if (d.breathy) f[14] = 1;
  if (d.long) f[15] = 1;
  if (d.nasalized) f[16] = 1;
  if (d.diphthong) f[17] = 1;
  // Vocalic liquids ṛ/ṝ/ḷ/ḹ carry partial liquid-approximant articulatory signature
  if (d.sym === 'ṛ' || d.sym === 'ṝ' || d.sym === 'ḷ' || d.sym === 'ḹ') {
    f[4] = 0.65;
  }
  return f;
}

export const SANSKRIT_PHONE_TABLE: readonly SanskritPhoneMeta[] = Object.freeze(
  RAW_PHONE_DEFS.map((d, id) => ({
    id,
    symbol: d.sym,
    isVowel: d.kind === 'vowel',
    isLongVowel: Boolean(d.long),
    isStop: d.kind === 'stop',
    isNasal: d.kind === 'nasal',
    isFricative: d.kind === 'fric',
    isLiquidGlide: d.kind === 'approx',
    isSilence: d.kind === 'sil',
    place: d.place,
    voiced: d.voiced,
    aspirated: Boolean(d.asp),
    breathy: Boolean(d.breathy),
    nasalized: Boolean(d.nasalized),
    diphthong: Boolean(d.diphthong),
    baseDurMs: d.baseDurMs,
    trackPhone: d.track,
    coarseClass: d.coarse,
    features: buildFeatures(d),
  }))
);

export function getSanskritPhoneMeta(id: number): SanskritPhoneMeta {
  return SANSKRIT_PHONE_TABLE[id] ?? SANSKRIT_PHONE_TABLE[0];
}

export function sanskritPhoneToTrackPhone(id: number): TrackPhoneId {
  return getSanskritPhoneMeta(id).trackPhone;
}

// ============================================================================
// Programmatic Articulation Configuration (Direct User & Scholar Tuning!)
// ============================================================================

export type ProgrammaticProsodyStyle = 'natural' | 'vedic-chant' | 'hall';

export type ProgrammaticArticulationPresetId =
  | 'classical-siksha'    // 正统悉昙梵音（1:2 轻重律，清晰卷舌/送气/止韵回声）
  | 'teaching-hyperclear' // 教学精析模式（强化送气、卷舌、长短音与连字清晰度）
  | 'vedic-solemn';       // 庄严梵呗定调（136.1Hz Ṣaḍja 浑厚平稳，长鼻音共鸣）

export interface SanskritArticulationConfig {
  /** Long:short vowel duration ratio (Pāṇini Chandas standard = 2.0, range 1.4 .. 2.6) */
  vowelLengthRatio: number;
  /** Word-final inherent short `a` clarity (0.5 .. 1.4; 1.0 = full crisp Sanskrit short a) */
  inherentAClarity: number;
  /** Retroflex articulation prominence on ṭ/ṭh/ḍ/ḍh/ṇ/ṣ (0.5 .. 1.6) */
  retroflexDepth: number;
  /** Voiceless aspiration burst/VOT strength on kh/ch/ṭh/th/ph (0.5 .. 1.6) */
  aspirationStrength: number;
  /** Voiced breathy murmur strength on gh/jh/ḍh/dh/bh/h (0.5 .. 1.6) */
  breathyStrength: number;
  /** Classical echoed half-vowel strength after phrase-final Visarga ḥ (0.0 .. 1.2) */
  visargaEcho: number;
  /** Anusvāra / Candrabindu nasal sustain resonance (0.5 .. 1.6) */
  anusvaraResonance: number;
  /** Palatal ś / Retroflex ṣ / Dental s high-frequency separation clarity (0.5 .. 1.5) */
  sibilantClarity: number;
  /** Classical palatal jñ ([ɟɲ]) vs North Indian traditional ([ɡj]) */
  jnaStyle: 'classical-palatal' | 'traditional-gy';
  /** Vocal tract warmth / brightness tilt (-0.25 warm .. +0.25 crisp) */
  timbreBrightness: number;
  /** Tonic base pitch override in Hz (null = voice default: 136.1 Hz male / 204.15 Hz female) */
  tonicHz: number | null;
}

export const DEFAULT_SANSKRIT_ARTICULATION: Readonly<SanskritArticulationConfig> = Object.freeze({
  vowelLengthRatio: 2.0,
  inherentAClarity: 1.0,
  retroflexDepth: 1.0,
  aspirationStrength: 1.0,
  breathyStrength: 1.0,
  visargaEcho: 0.72,
  anusvaraResonance: 1.0,
  sibilantClarity: 1.0,
  jnaStyle: 'classical-palatal',
  timbreBrightness: 0.0,
  tonicHz: null,
});

export const ARTICULATION_PRESETS: Readonly<
  Record<ProgrammaticArticulationPresetId, { labelZh: string; descZh: string; config: SanskritArticulationConfig }>
> = Object.freeze({
  'classical-siksha': {
    labelZh: '正统悉昙标准',
    descZh: '严格 1:2 轻重律、完整保留词尾短 a、清晰卷舌送气与传统止韵回声',
    config: { ...DEFAULT_SANSKRIT_ARTICULATION },
  },
  'teaching-hyperclear': {
    labelZh: '教学逐音精析',
    descZh: '放大清浊送气、卷舌顶音、三嘶音区分与长短音对比，最利于跟学正音',
    config: {
      ...DEFAULT_SANSKRIT_ARTICULATION,
      vowelLengthRatio: 2.25,
      inherentAClarity: 1.2,
      retroflexDepth: 1.38,
      aspirationStrength: 1.35,
      breathyStrength: 1.32,
      visargaEcho: 0.92,
      anusvaraResonance: 1.2,
      sibilantClarity: 1.3,
      timbreBrightness: 0.1,
    },
  },
  'vedic-solemn': {
    labelZh: '庄严梵呗定调',
    descZh: '沉稳饱满的 136.1Hz Ṣaḍja 共鸣与舒缓长鼻音收束，适合静心持诵',
    config: {
      ...DEFAULT_SANSKRIT_ARTICULATION,
      vowelLengthRatio: 2.05,
      inherentAClarity: 1.0,
      retroflexDepth: 1.05,
      aspirationStrength: 1.0,
      breathyStrength: 1.18,
      visargaEcho: 0.6,
      anusvaraResonance: 1.32,
      sibilantClarity: 1.0,
      timbreBrightness: -0.06,
    },
  },
});

// ============================================================================
// Planned Utterance Data Structures
// ============================================================================

export interface PlannedPhone {
  phoneId: number;
  symbol: SanskritPhoneSymbol;
  /** 0-based index into source `SyllableAnalysis[]`, or -1 for pauses/silence */
  syllableIndex: number;
  wordIndex: number;
  /** Exact duration in 10ms acoustic frames (>= 1) */
  durationFrames: number;
  /** Exact start frame index (inclusive) */
  startFrame: number;
  /** Exact end frame index (exclusive) */
  endFrame: number;
  /** Syllable prosodic weight */
  weight: 'guru' | 'laghu';
  isWordStart: boolean;
  isWordEnd: boolean;
  isPhraseFinal: boolean;
  /** True for echoed short vowel appended after phrase-final Visarga ḥ */
  isVisargaEcho?: boolean;
  /** True for second half of a geminate stop/nasal cluster */
  isGeminateHold?: boolean;
  /** True for sacred sustained bīja vowel/nasal (oṃ / hūṃ / hrīṃ / bhrūṃ / trāṃ) */
  isSacredBija?: boolean;
  /** Relative intensity multiplier (1.0 = normal, 0.45 = soft visarga echo) */
  energyScale: number;
}

export interface PlannedSyllableTiming {
  syllableIndex: number;
  startSec: number;
  endSec: number;
  startFrame: number;
  endFrame: number;
}

export interface SanskritAcousticBlueprint {
  phones: PlannedPhone[];
  syllables: SyllableAnalysis[];
  syllableTimings: PlannedSyllableTiming[];
  totalFrames: number;
  frameHopSec: number;
  totalDurationSec: number;
  /** Continuous target F0(t) in Hz for every 10ms frame */
  f0ContourHz: Float32Array;
  /** Expected voicing prior (0..1) per frame */
  voicingPrior: Float32Array;
  /** Effective tonic frequency in Hz */
  tonicHz: number;
}

// ============================================================================
// Śikṣā Phonological Expansion Rules
// ============================================================================

const SACRED_BIJA_RE = /^(?:o[ṃṁm]|hū[ṃṁm]|hrī[ṃṁm]|śrī[ṃṁm]|bhrū[ṃṁm]|trā[ṃṁm]|klī[ṃṁm]|krī[ṃṁm]|ai[ṃṁm]|āḥ|hūṃ|oṃ)$/i;
const VOWEL_SYM_SET = new Set<SanskritPhoneSymbol>([
  'a', 'ā', 'i', 'ī', 'u', 'ū', 'ṛ', 'ṝ', 'ḷ', 'ḹ', 'e', 'ai', 'o', 'au',
]);

/** Maps any vowel to its classical Śikṣā Visarga echo vowel (short counterpart / offglide). */
function visargaEchoVowelFor(prevVowel: SanskritPhoneSymbol): SanskritPhoneSymbol {
  switch (prevVowel) {
    case 'a':
    case 'ā':
      return 'a';
    case 'i':
    case 'ī':
    case 'e':
    case 'ai':
      return 'i';
    case 'u':
    case 'ū':
    case 'o':
    case 'au':
      return 'u';
    case 'ṛ':
    case 'ṝ':
      return 'i';
    case 'ḷ':
    case 'ḹ':
      return 'i';
    default:
      return 'a';
  }
}

/** Homorganic nasal assimilation of Anusvāra (`ṃ`) before following Sparśa stop per Pāṇini 8.4.58. */
function assimilateAnusvara(
  nextSym: SanskritPhoneSymbol | null,
  prevVowel: SanskritPhoneSymbol | null,
  isBijaOrFinal: boolean
): SanskritPhoneSymbol {
  if (!nextSym || nextSym === 'sil' || nextSym === 'sp') {
    // At phrase end or in sacred bījas (oṃ, hūṃ, hrīṃ, nāṃ), traditional chanting closes warmly to labial m/ṃ
    return isBijaOrFinal || prevVowel === 'o' || prevVowel === 'u' || prevVowel === 'ū' ? 'm' : 'ṃ';
  }
  const meta = SANSKRIT_PHONE_TABLE[SANSKRIT_PHONE_TO_ID[nextSym]];
  if (meta.isStop) {
    switch (meta.place) {
      case 'velar':     return 'ṅ';
      case 'palatal':   return 'ñ';
      case 'retroflex': return 'ṇ';
      case 'dental':    return 'n';
      case 'labial':    return 'm';
      default:          return 'ṃ';
    }
  }
  if (meta.isNasal) return nextSym;
  return 'ṃ';
}

const IAST_DIGRAPHS = new Set(['kh', 'gh', 'ch', 'jh', 'ṭh', 'ḍh', 'th', 'dh', 'ph', 'bh', 'ai', 'au']);

function rawTokenToSanskritSymbol(tok: string): SanskritPhoneSymbol | null {
  const t = tok.normalize('NFC').toLowerCase();
  if (t === 'ṁ' || t === 'm\u0310' || t === '\u0310' || t === 'ँ') return 'ṃ';
  if (t === 'ē') return 'e';
  if (t === 'ō') return 'o';
  if (t in SANSKRIT_PHONE_TO_ID) return t as SanskritPhoneSymbol;
  return null;
}

/** Extracts clean canonical phone symbols from a single SyllableAnalysis (preserving onset/vowel/mod/coda). */
function extractRawSyllableSymbols(syl: SyllableAnalysis): SanskritPhoneSymbol[] {
  const out: SanskritPhoneSymbol[] = [];
  if (syl.onset || syl.modifiers || syl.coda) {
    for (const c of syl.onset ?? []) {
      const sym = rawTokenToSanskritSymbol(c);
      if (sym) out.push(sym);
    }
    if (syl.vowel) {
      const vs = rawTokenToSanskritSymbol(syl.vowel);
      if (vs) out.push(vs);
    }
    for (const m of syl.modifiers ?? []) {
      const ms = rawTokenToSanskritSymbol(m);
      if (ms) out.push(ms);
    }
    for (const c of syl.coda ?? []) {
      const cs = rawTokenToSanskritSymbol(c);
      if (cs) out.push(cs);
    }
    if (out.length > 0) return out;
  }

  // Fallback: tokenize syl.iast directly
  const cleaned = normalizeForeignSanskritLoans(cleanEditorialIast(syl.iast || ''))
    .normalize('NFC')
    .toLowerCase();
  let i = 0;
  while (i < cleaned.length) {
    const two = cleaned.slice(i, i + 2);
    if (IAST_DIGRAPHS.has(two)) {
      out.push(two as SanskritPhoneSymbol);
      i += 2;
      continue;
    }
    const sym = rawTokenToSanskritSymbol(cleaned[i]);
    if (sym) out.push(sym);
    i += 1;
  }
  return out;
}

export interface PlanSanskritOptions {
  voice: 'male' | 'female';
  rate?: number;
  prosodyStyle?: ProgrammaticProsodyStyle;
  articulation?: Partial<SanskritArticulationConfig>;
  isSingleSyllable?: boolean;
  /** Optional pre-analyzed syllables (avoids re-running prosody analysis) */
  syllables?: SyllableAnalysis[];
}

export const FRAME_HOP_SEC = 256 / 24000; // 10.6667 ms @ 24 kHz (256 samples/frame, exact HN-Vocos hop)

/**
 * Compiles any Sanskrit IAST/Devanāgarī/Siddhaṃ verse or single syllable into a complete,
 * frame-exact acoustic & prosodic blueprint ready for neural HNM synthesis and ASR alignment.
 */
export function planSanskritUtterance(
  iastOrText: string,
  opts: PlanSanskritOptions
): SanskritAcousticBlueprint {
  const cfg: SanskritArticulationConfig = {
    ...DEFAULT_SANSKRIT_ARTICULATION,
    ...(opts.articulation ?? {}),
  };
  const rate = Math.max(0.5, Math.min(2.2, opts.rate ?? 1.0));
  const prosodyStyle: ProgrammaticProsodyStyle = opts.prosodyStyle ?? 'natural';
  const syllables =
    opts.syllables && opts.syllables.length > 0
      ? opts.syllables
      : analyzeSanskritProsody(iastOrText || 'oṃ');

  const isSingle = Boolean(opts.isSingleSyllable) || syllables.length <= 1;

  interface DraftPhone {
    sym: SanskritPhoneSymbol;
    syllableIndex: number;
    wordIndex: number;
    weight: 'guru' | 'laghu';
    isWordStart: boolean;
    isWordEnd: boolean;
    isPhraseFinal: boolean;
    isVisargaEcho?: boolean;
    isGeminateHold?: boolean;
    isSacredBija?: boolean;
    energyScale: number;
    pauseAfterMs?: number;
  }

  // Pass 1: Gather raw symbols per syllable so lookahead context (for Anusvāra & Geminates) is exact
  const sylRawSyms = syllables.map((s) => extractRawSyllableSymbols(s));
  const drafts: DraftPhone[] = [];

  // Leading clean silence pad (30 ms = 3 frames)
  drafts.push({
    sym: 'sil',
    syllableIndex: -1,
    wordIndex: -1,
    weight: 'laghu',
    isWordStart: false,
    isWordEnd: false,
    isPhraseFinal: false,
    energyScale: 1.0,
  });

  for (let si = 0; si < syllables.length; si++) {
    const syl = syllables[si];
    const rawSyms = sylRawSyms[si];
    const wordIdx = syl.wordIndex ?? si;
    const isWordStart = Boolean(syl.isWordStart ?? (si === 0 || (syllables[si - 1].wordIndex ?? si - 1) !== wordIdx));
    const isWordEnd = Boolean(syl.isWordEnd ?? (si === syllables.length - 1 || (syllables[si + 1].wordIndex ?? si + 1) !== wordIdx));
    const hasDandaAfter = Boolean(syl.dandaAfter);
    const isLastSyl = si === syllables.length - 1;
    const isPhraseFinal = isLastSyl || hasDandaAfter;
    const isSacredBija = SACRED_BIJA_RE.test((syl.iast || '').trim());

    // Look ahead to the very first phone of the next syllable (for homorganic ṃ assimilation)
    const nextSylFirstSym: SanskritPhoneSymbol | null =
      !isPhraseFinal && si + 1 < syllables.length && sylRawSyms[si + 1].length > 0
        ? sylRawSyms[si + 1][0]
        : null;

    let lastVowelInSyl: SanskritPhoneSymbol = 'a';

    for (let pi = 0; pi < rawSyms.length; pi++) {
      let sym = rawSyms[pi];
      const nextInSyl = pi + 1 < rawSyms.length ? rawSyms[pi + 1] : null;
      const nextSym = nextInSyl ?? (!isPhraseFinal ? nextSylFirstSym : null);

      // Handle jñ pronunciation style (traditional-gy -> g + y; classical-palatal -> j + ñ)
      if (sym === 'j' && nextInSyl === 'ñ' && cfg.jnaStyle === 'traditional-gy') {
        drafts.push({
          sym: 'g',
          syllableIndex: si,
          wordIndex: wordIdx,
          weight: syl.weight,
          isWordStart: isWordStart && pi === 0,
          isWordEnd: false,
          isPhraseFinal: false,
          isSacredBija,
          energyScale: 1.0,
        });
        drafts.push({
          sym: 'y',
          syllableIndex: si,
          wordIndex: wordIdx,
          weight: syl.weight,
          isWordStart: false,
          isWordEnd: false,
          isPhraseFinal: false,
          isSacredBija,
          energyScale: 1.0,
        });
        pi += 1; // consumed ñ
        continue;
      }

      if (VOWEL_SYM_SET.has(sym)) {
        lastVowelInSyl = sym;
      }

      // Context-aware Śikṣā Anusvāra (`ṃ`) realization
      if (sym === 'ṃ') {
        sym = assimilateAnusvara(nextSym, lastVowelInSyl, isSacredBija || isPhraseFinal);
      }

      // Check geminate hold (same stop/nasal directly repeated across syllable or within word)
      const prevDraft = drafts[drafts.length - 1];
      const isGeminate =
        prevDraft &&
        prevDraft.sym === sym &&
        !SANSKRIT_PHONE_TABLE[SANSKRIT_PHONE_TO_ID[sym]].isVowel &&
        !SANSKRIT_PHONE_TABLE[SANSKRIT_PHONE_TO_ID[sym]].isSilence;

      drafts.push({
        sym,
        syllableIndex: si,
        wordIndex: wordIdx,
        weight: syl.weight,
        isWordStart: isWordStart && pi === 0,
        isWordEnd: isWordEnd && pi === rawSyms.length - 1,
        isPhraseFinal: isPhraseFinal && pi === rawSyms.length - 1,
        isGeminateHold: Boolean(isGeminate),
        isSacredBija,
        energyScale: 1.0,
      });

      // Classical Visarga (`ḥ`) phrase-final echoed half-vowel (`namaḥ` -> `na-ma-hᵃ`)
      if (sym === 'ḥ' && cfg.visargaEcho > 0.08 && (isPhraseFinal || isWordEnd || isSingle)) {
        const echoVowel = visargaEchoVowelFor(lastVowelInSyl);
        drafts.push({
          sym: echoVowel,
          syllableIndex: si,
          wordIndex: wordIdx,
          weight: 'laghu',
          isWordStart: false,
          isWordEnd: isWordEnd,
          isPhraseFinal,
          isVisargaEcho: true,
          energyScale: 0.34 + 0.28 * Math.min(1.2, cfg.visargaEcho),
        });
      }
    }

    // Insert inter-clause / danda / word-boundary breath pause
    if (!isLastSyl) {
      if (syl.dandaAfter === '||') {
        drafts.push({
          sym: 'sp',
          syllableIndex: -1,
          wordIndex: -1,
          weight: 'laghu',
          isWordStart: false,
          isWordEnd: false,
          isPhraseFinal: false,
          energyScale: 1.0,
          pauseAfterMs: 175,
        });
      } else if (syl.dandaAfter === '|') {
        drafts.push({
          sym: 'sp',
          syllableIndex: -1,
          wordIndex: -1,
          weight: 'laghu',
          isWordStart: false,
          isWordEnd: false,
          isPhraseFinal: false,
          energyScale: 1.0,
          pauseAfterMs: 105,
        });
      } else if (isWordEnd && !syl.hyphenBefore && syllables[si + 1] && !syllables[si + 1].hyphenBefore) {
        // Subtle 22 ms word boundary breath/release separation in chanting (keeps words intelligible!)
        drafts.push({
          sym: 'sp',
          syllableIndex: -1,
          wordIndex: -1,
          weight: 'laghu',
          isWordStart: false,
          isWordEnd: false,
          isPhraseFinal: false,
          energyScale: 1.0,
          pauseAfterMs: 24,
        });
      }
    }
  }

  // Trailing clean silence decay pad (60 ms = 6 frames)
  drafts.push({
    sym: 'sil',
    syllableIndex: -1,
    wordIndex: -1,
    weight: 'laghu',
    isWordStart: false,
    isWordEnd: false,
    isPhraseFinal: false,
    energyScale: 1.0,
    pauseAfterMs: 65,
  });

  // Pass 2: Compute exact Chandas durations in 10ms frames!
  const tempoScale = 1.0 / rate;
  const chantSlowdown = prosodyStyle === 'vedic-chant' ? 1.16 : 1.0;
  const singleBoost = isSingle ? 1.18 : 1.0;

  const phones: PlannedPhone[] = [];
  let frameCursor = 0;

  for (let i = 0; i < drafts.length; i++) {
    const d = drafts[i];
    const phoneId = SANSKRIT_PHONE_TO_ID[d.sym];
    const meta = SANSKRIT_PHONE_TABLE[phoneId];
    let durMs = d.pauseAfterMs ?? meta.baseDurMs;

    if (meta.isSilence) {
      if (i === 0) durMs = 30;
      else durMs = (d.pauseAfterMs ?? 50) * Math.min(1.35, Math.max(0.65, tempoScale));
    } else if (d.isVisargaEcho) {
      // Soft classical echoed vowel: ~40..72 ms proportional to visargaEcho
      durMs = (36 + 34 * Math.min(1.2, cfg.visargaEcho)) * tempoScale * chantSlowdown;
    } else if (meta.isVowel) {
      // Exact Pāṇinian 1:2 short:long duration scaling
      const shortBase = d.sym === 'ṛ' || d.sym === 'ḷ' ? 105 : 92;
      if (meta.isLongVowel) {
        durMs = shortBase * cfg.vowelLengthRatio;
        if (meta.diphthong) durMs *= 1.06;
      } else {
        durMs = shortBase;
        // Word-final inherent short `a` retention clarity!
        if (d.sym === 'a' && d.isWordEnd) {
          durMs *= cfg.inherentAClarity * 1.08;
        } else if (d.weight === 'guru') {
          // Positional Guru (closed syllable before conjunct/coda): slight rhythmic weight
          durMs *= 1.08;
        }
      }
      if (d.isSacredBija) durMs *= 1.15;
      else if (d.isPhraseFinal) durMs *= meta.isLongVowel ? 1.14 : 1.04;
      durMs *= tempoScale * chantSlowdown * singleBoost;
    } else {
      // Consonants & Modifiers
      if (meta.isStop && meta.aspirated && !meta.breathy) {
        durMs *= 0.78 + 0.24 * cfg.aspirationStrength;
      } else if (meta.breathy) {
        durMs *= 0.8 + 0.22 * cfg.breathyStrength;
      } else if (d.sym === 'ṃ' || (meta.isNasal && d.isWordEnd)) {
        durMs *= 0.82 + 0.22 * cfg.anusvaraResonance;
        if (d.isSacredBija) durMs *= 1.22;
      } else if (d.sym === 'ḥ') {
        durMs *= 0.85 + 0.2 * cfg.aspirationStrength;
      } else if (meta.isFricative) {
        durMs *= 0.88 + 0.14 * cfg.sibilantClarity;
      }

      if (d.isGeminateHold) {
        durMs *= 0.82; // combined pair ~= 1.82x single stop hold
      }
      if (d.isPhraseFinal && !d.isSacredBija && (meta.isNasal || meta.isFricative)) {
        durMs *= 1.14;
      }
      // Consonant compression is milder than vowel compression when speaking fast
      const consTempo = Math.pow(tempoScale, 0.72);
      durMs *= consTempo * (prosodyStyle === 'vedic-chant' ? 1.05 : 1.0) * (isSingle ? 1.08 : 1.0);
    }

    const durationFrames = Math.max(meta.isSilence ? 2 : 3, Math.round(durMs / (FRAME_HOP_SEC * 1000)));
    const startFrame = frameCursor;
    const endFrame = frameCursor + durationFrames;
    frameCursor = endFrame;

    phones.push({
      phoneId,
      symbol: d.sym,
      syllableIndex: d.syllableIndex,
      wordIndex: d.wordIndex,
      durationFrames,
      startFrame,
      endFrame,
      weight: d.weight,
      isWordStart: d.isWordStart,
      isWordEnd: d.isWordEnd,
      isPhraseFinal: d.isPhraseFinal,
      isVisargaEcho: d.isVisargaEcho,
      isGeminateHold: d.isGeminateHold,
      isSacredBija: d.isSacredBija,
      energyScale: d.energyScale,
    });
  }

  const totalFrames = Math.max(4, frameCursor);

  // Pass 3: Build exact per-syllable timing windows (0 ms alignment drift!)
  const sylMinFrame = new Int32Array(syllables.length).fill(-1);
  const sylMaxFrame = new Int32Array(syllables.length).fill(-1);
  for (const p of phones) {
    if (p.syllableIndex >= 0 && p.syllableIndex < syllables.length) {
      if (sylMinFrame[p.syllableIndex] === -1) sylMinFrame[p.syllableIndex] = p.startFrame;
      sylMaxFrame[p.syllableIndex] = p.endFrame;
    }
  }
  const syllableTimings: PlannedSyllableTiming[] = syllables.map((_, idx) => {
    const sf = sylMinFrame[idx] >= 0 ? sylMinFrame[idx] : 0;
    const ef = sylMaxFrame[idx] > sf ? sylMaxFrame[idx] : Math.min(totalFrames, sf + 10);
    return {
      syllableIndex: idx,
      startFrame: sf,
      endFrame: ef,
      startSec: sf * FRAME_HOP_SEC,
      endSec: ef * FRAME_HOP_SEC,
    };
  });

  // Pass 4: Build continuous F0(t) & voicing prior curves natively!
  // Male tonic: Cosmic Ṣaḍja Sa = 136.1 Hz; Female tonic: Pa = 204.15 Hz (natural warm Sanskrit female = ~212 Hz)
  const defaultTonicHz =
    opts.voice === 'female'
      ? prosodyStyle === 'vedic-chant'
        ? 204.15
        : 214.0
      : prosodyStyle === 'vedic-chant'
        ? 136.1
        : 138.0;
  const tonicHz = cfg.tonicHz && cfg.tonicHz >= 75 && cfg.tonicHz <= 360 ? cfg.tonicHz : defaultTonicHz;

  const f0ContourHz = new Float32Array(totalFrames);
  const voicingPrior = new Float32Array(totalFrames);

  // Compute global phrase span for gentle natural declination
  const speechStart = syllableTimings.length > 0 ? syllableTimings[0].startFrame : 0;
  const speechEnd =
    syllableTimings.length > 0 ? syllableTimings[syllableTimings.length - 1].endFrame : totalFrames;
  const speechSpan = Math.max(1, speechEnd - speechStart);

  for (const p of phones) {
    const meta = SANSKRIT_PHONE_TABLE[p.phoneId];
    for (let f = p.startFrame; f < p.endFrame; f++) {
      const rel = (f - p.startFrame) / Math.max(1, p.durationFrames - 1);
      const phrasePos = Math.max(0, Math.min(1, (f - speechStart) / speechSpan));

      // Voicing prior
      if (meta.isSilence) {
        voicingPrior[f] = 0;
      } else if (meta.isVowel || meta.isNasal || meta.isLiquidGlide) {
        voicingPrior[f] = 1;
      } else if (meta.voiced) {
        // Voiced stops & h: voiced throughout (slight dip during burst)
        voicingPrior[f] = meta.isStop && rel > 0.55 && rel < 0.72 ? 0.72 : 0.94;
      } else {
        voicingPrior[f] = 0;
      }

      // Target F0 contour (semitones relative to tonicHz)
      let st = 0;
      if (prosodyStyle === 'vedic-chant') {
        // Native Vedic Svara contour on Cosmic Sa (136.1 Hz / 204.15 Hz):
        // - Laghu steady on tonic Sa (0 st)
        // - Guru rises smoothly in solemn Svarita (+1.35 st -> 0 st)
        // - Final Nyāsa cadence settles cleanly onto pure tonic Sa (0 st -> -0.15 st)
        // - Sacred bīja (oṃ / hūṃ) opens gently +0.4 st and settles deep on pure Sa
        if (p.isPhraseFinal) {
          st = (1 - rel) * (p.weight === 'guru' ? 0.55 : 0.18) - 0.12 * rel;
        } else if (p.isSacredBija) {
          st = 0.42 * Math.sin(Math.PI * Math.min(1, rel * 1.15));
        } else if (p.weight === 'guru' && meta.isVowel) {
          st = 1.32 * Math.sin(Math.PI * Math.pow(rel, 0.78));
        } else {
          st = 0.08 * Math.sin(Math.PI * rel);
        }
        // Subtle organic chant vibrato (~4.8 Hz, ±0.09 semitones on long sustained vowels/nasals)
        if ((meta.isLongVowel || meta.isNasal) && p.durationFrames >= 12) {
          const vibEnv = Math.min(1, rel * 2.2) * Math.min(1, (1 - rel) * 3.0);
          st += Math.sin(2 * Math.PI * 4.8 * f * FRAME_HOP_SEC) * 0.09 * vibEnv;
        }
      } else {
        // Natural Classical Sanskrit Declamation:
        // Gentle opening rise, dignified Guru prominence (+1.1 st), smooth phrase declination (-1.6 st)
        const decl = 0.9 * Math.sin(Math.PI * Math.min(1, phrasePos * 1.05)) - 1.55 * phrasePos;
        const sylArch =
          p.weight === 'guru' && meta.isVowel
            ? 0.95 * Math.sin(Math.PI * Math.pow(rel, 0.85))
            : meta.isVowel
              ? 0.35 * Math.sin(Math.PI * rel)
              : 0;
        const wordLift = p.isWordStart ? 0.45 * (1 - rel) : 0;
        const finalCadence = p.isPhraseFinal ? -1.1 * rel : 0;
        // Voiced breathy aspirates (bh/dh/gh) naturally depress F0 by ~0.7 st at onset (authentic Sanskrit acoustics!)
        const breathyDip = meta.breathy ? -0.65 * (1 - 0.4 * rel) : 0;
        st = decl + sylArch + wordLift + finalCadence + breathyDip;

        if ((meta.isLongVowel || meta.isNasal) && p.durationFrames >= 14) {
          const vibEnv = Math.min(1, rel * 2.0) * Math.min(1, (1 - rel) * 3.0);
          st += Math.sin(2 * Math.PI * 5.1 * f * FRAME_HOP_SEC) * 0.07 * vibEnv;
        }
      }

      f0ContourHz[f] = tonicHz * Math.pow(2, st / 12);
    }
  }

  // Smooth F0 contour across phone boundaries (5-frame triangular kernel) for silky pitch continuity
  if (totalFrames >= 5) {
    const sm = new Float32Array(totalFrames);
    for (let f = 0; f < totalFrames; f++) {
      const f_2 = f0ContourHz[Math.max(0, f - 2)];
      const f_1 = f0ContourHz[Math.max(0, f - 1)];
      const f0 = f0ContourHz[f];
      const f1 = f0ContourHz[Math.min(totalFrames - 1, f + 1)];
      const f2 = f0ContourHz[Math.min(totalFrames - 1, f + 2)];
      sm[f] = 0.1 * f_2 + 0.2 * f_1 + 0.4 * f0 + 0.2 * f1 + 0.1 * f2;
    }
    f0ContourHz.set(sm);
  }

  return {
    phones,
    syllables,
    syllableTimings,
    totalFrames,
    frameHopSec: FRAME_HOP_SEC,
    totalDurationSec: totalFrames * FRAME_HOP_SEC,
    f0ContourHz,
    voicingPrior,
    tonicHz,
  };
}

/**
 * Recognition -> Synthesis Mutual Synergy Helper:
 * Translates diagnosed `PronunciationIssue[]` from `ProgrammaticPhoneRecognizer` / `PronunciationScorer`
 * into an automatically boosted `SanskritArticulationConfig` so coaching audition emphasizes the exact
 * classical Sanskrit phonetic distinctions the practitioner missed.
 */
export function buildCoachingArticulationForIssues(
  issues: readonly { kind: string; expected?: string }[],
  base: Partial<SanskritArticulationConfig> = {}
): SanskritArticulationConfig {
  const cfg: SanskritArticulationConfig = {
    ...DEFAULT_SANSKRIT_ARTICULATION,
    ...base,
  };
  for (const iss of issues) {
    if (iss.kind === 'retroflex') {
      cfg.retroflexDepth = Math.max(cfg.retroflexDepth, 1.48);
      cfg.sibilantClarity = Math.max(cfg.sibilantClarity, 1.32);
    } else if (iss.kind === 'aspiration-missing') {
      const exp = (iss.expected || '').toLowerCase();
      if (/^(gh|jh|ḍh|dh|bh|h)$/.test(exp)) {
        cfg.breathyStrength = Math.max(cfg.breathyStrength, 1.46);
      } else {
        cfg.aspirationStrength = Math.max(cfg.aspirationStrength, 1.48);
      }
    } else if (iss.kind === 'length-short') {
      cfg.vowelLengthRatio = Math.max(cfg.vowelLengthRatio, 2.38);
    } else if (iss.kind === 'substitution' || iss.kind === 'voicing') {
      cfg.inherentAClarity = Math.max(cfg.inherentAClarity, 1.2);
      cfg.sibilantClarity = Math.max(cfg.sibilantClarity, 1.25);
    }
  }
  return cfg;
}

