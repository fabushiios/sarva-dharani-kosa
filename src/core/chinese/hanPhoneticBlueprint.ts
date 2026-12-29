/**
 * src/core/chinese/hanPhoneticBlueprint.ts
 *
 * White-Box Programmatic Chinese Pronunciation Blueprint & Articulation Controls
 * for the Native Matcha-OT-CFM + Vocos-16kHz Chinese Buddhist Sutra TTS Engine.
 *
 * Mirrors `src/core/sanskrit/sanskritPhoneticBlueprint.ts`:
 *   - Translates Classical Buddhist G2P (`analyzeBuddhistChineseG2p`) into 100% zero-UNK,
 *     heavily-trained Matcha-ZH-EN token IDs (never emitting pad `0` or untrained `:` `3`).
 *   - Computes per-token white-box duration multipliers injected directly into Matcha's
 *     DurationPredictor output BEFORE LengthRegulator & OT-CFM flow:
 *       * `(引)` / `(長聲)` / `(二合引)` Tang Esoteric vowel elongation (`elongationRatio`)
 *       * `(二合)` / `(三合)` Sanskrit-transliteration conjunct glide tightening (`conjunctTightness`)
 *       * Clause-internal comma/semicolon & period breath pauses (`pauseScale`)
 *       * Global syllable cadence (`syllablePacing`)
 *   - Provides 3 curated presets (`broadcast-pure`, `solemn-chant`, `teaching-clear`) and
 *     per-token back-mapping to `g2p.tokens` for exact frame-synced karaoke highlighting.
 */

import type { BuddhistG2pResult } from './buddhistG2p';
import { resolveMatchaZhPinyinId, resolveMatchaZhPunctId, MATCHA_ZH_PUNCT_IDS } from './hanMatchaVocab';

export type HanArticulationPresetId = 'broadcast-pure' | 'solemn-chant' | 'teaching-clear';

export interface HanArticulationConfig {
  /** Global syllable pacing factor (1.0 = natural broadcast; >1.0 = unhurried/solemn; <1.0 = brisk) */
  syllablePacing: number;
  /** Duration multiplier for Tang Esoteric `(引)` / `(長聲)` elongated syllables (1.0..2.2, default 1.45) */
  elongationRatio: number;
  /** Duration multiplier for `(二合)` / `(三合)` lead conjunct syllables (0.55..1.05, default 0.74) */
  conjunctTightness: number;
  /** Duration multiplier for clause punctuation pauses `,` / `;` / `.` (0.55..1.80, default 1.0) */
  pauseScale: number;
  /** OT-CFM latent noise scale controlling timbre expressiveness vs monastic steadiness (0.40..0.90) */
  timbreSteadiness: number;
  /** Gentle 220 Hz broadcast vocal chest warmth shelf in dB (-2.0..+3.0) */
  warmthDb: number;
  /** Gentle 3.4 kHz consonant articulation clarity shelf in dB (-2.0..+3.0) */
  presenceDb: number;
}

export interface HanArticulationPresetInfo {
  id: HanArticulationPresetId;
  labelZh: string;
  shortLabelZh: string;
  descZh: string;
  config: HanArticulationConfig;
}

export const DEFAULT_HAN_ARTICULATION: HanArticulationConfig = Object.freeze({
  syllablePacing: 1.0,
  elongationRatio: 1.45,
  conjunctTightness: 0.74,
  pauseScale: 1.0,
  timbreSteadiness: 0.667,
  warmthDb: 0.8,
  presenceDb: 0.6,
});

export const HAN_ARTICULATION_PRESETS: Readonly<Record<HanArticulationPresetId, HanArticulationPresetInfo>> =
  Object.freeze({
    'broadcast-pure': {
      id: 'broadcast-pure',
      labelZh: '清净播音',
      shortLabelZh: '清净播音',
      descZh: '温润自然的录音棚级播音女声，字正腔圆，兼顾佛经审音与舒朗语流',
      config: { ...DEFAULT_HAN_ARTICULATION },
    },
    'solemn-chant': {
      id: 'solemn-chant',
      labelZh: '庄严讽诵',
      shortLabelZh: '庄严讽诵',
      descZh: '从容定静、声线沉稳，适度延展句逗呼吸与唐密引声，适合随文课诵',
      config: {
        syllablePacing: 1.14,
        elongationRatio: 1.65,
        conjunctTightness: 0.78,
        pauseScale: 1.28,
        timbreSteadiness: 0.54,
        warmthDb: 1.4,
        presenceDb: 0.2,
      },
    },
    'teaching-clear': {
      id: 'teaching-clear',
      labelZh: '教学明晰',
      shortLabelZh: '教学明晰',
      descZh: '字头清透、音节分明，突出难字审音与陀罗尼音译分辨，适合逐字跟读',
      config: {
        syllablePacing: 1.18,
        elongationRatio: 1.55,
        conjunctTightness: 0.82,
        pauseScale: 1.2,
        timbreSteadiness: 0.6,
        warmthDb: 0.4,
        presenceDb: 1.4,
      },
    },
  });

export function clampHanArticulationConfig(
  partial?: Partial<HanArticulationConfig> | null
): HanArticulationConfig {
  const src = { ...DEFAULT_HAN_ARTICULATION, ...(partial ?? {}) };
  const clamp = (v: number, lo: number, hi: number, fb: number) =>
    Number.isFinite(v) ? Math.max(lo, Math.min(hi, v)) : fb;
  return {
    syllablePacing: clamp(src.syllablePacing, 0.75, 1.4, DEFAULT_HAN_ARTICULATION.syllablePacing),
    elongationRatio: clamp(src.elongationRatio, 1.0, 2.2, DEFAULT_HAN_ARTICULATION.elongationRatio),
    conjunctTightness: clamp(src.conjunctTightness, 0.55, 1.05, DEFAULT_HAN_ARTICULATION.conjunctTightness),
    pauseScale: clamp(src.pauseScale, 0.55, 1.8, DEFAULT_HAN_ARTICULATION.pauseScale),
    timbreSteadiness: clamp(src.timbreSteadiness, 0.4, 0.9, DEFAULT_HAN_ARTICULATION.timbreSteadiness),
    warmthDb: clamp(src.warmthDb, -2.0, 3.0, DEFAULT_HAN_ARTICULATION.warmthDb),
    presenceDb: clamp(src.presenceDb, -2.0, 3.0, DEFAULT_HAN_ARTICULATION.presenceDb),
  };
}

export type PlannedHanTokenRole =
  | 'han'
  | 'elongated'
  | 'conjunct-lead'
  | 'punct-comma'
  | 'punct-period'
  | 'synthetic-end';

export interface PlannedHanCharTiming {
  /** Index into `g2p.tokens` (the exact character displayed in Ruby UI) */
  tokenIdx: number;
  /** Exact start time in seconds inside the synthesized 48 kHz PCM buffer */
  startSec: number;
  /** Exact end time in seconds inside the synthesized 48 kHz PCM buffer */
  endSec: number;
}

export interface HanAcousticPlan {
  tokenIds: number[];
  roles: PlannedHanTokenRole[];
  /** Index into `g2p.tokens`, or `-1` for synthetic closure punctuation */
  g2pTokenIndices: number[];
  /** Per-token duration multiplier applied inside Matcha DurationPredictor hook */
  durationMultipliers: number[];
  /** Total spoken Han character count */
  hanCount: number;
  config: HanArticulationConfig;
}

/**
 * Compiles a `BuddhistG2pResult` into a white-box Matcha-ZH-EN acoustic plan
 * with exact per-token duration multipliers and 0% UNK / 0% untrained IDs.
 */
export function planHanUtterance(
  g2p: BuddhistG2pResult,
  configOverride?: Partial<HanArticulationConfig>
): HanAcousticPlan {
  const cfg = clampHanArticulationConfig(configOverride);
  const tokenIds: number[] = [];
  const roles: PlannedHanTokenRole[] = [];
  const g2pTokenIndices: number[] = [];
  const durationMultipliers: number[] = [];
  let hanCount = 0;

  for (let i = 0; i < g2p.tokens.length; i++) {
    const tok = g2p.tokens[i];
    if (tok.isGloss) {
      // Inline editorial/phonetic glosses like `(二合)`, `(引)`, `(一)` are NEVER spoken aloud.
      // Verse-number glosses like `(一)` act as a subtle rhythmic breath boundary if preceded by Han.
      if (
        tok.glossKind === 'verse-num' &&
        tokenIds.length > 0 &&
        roles[roles.length - 1] !== 'punct-comma' &&
        roles[roles.length - 1] !== 'punct-period'
      ) {
        tokenIds.push(MATCHA_ZH_PUNCT_IDS[',']);
        roles.push('punct-comma');
        g2pTokenIndices.push(-1);
        durationMultipliers.push(cfg.pauseScale);
      }
      continue;
    }

    if (tok.isHan) {
      const id = resolveMatchaZhPinyinId(tok.pinyinNumbered);
      if (id === null) continue;
      tokenIds.push(id);
      g2pTokenIndices.push(i);
      hanCount++;

      if (tok.isElongated) {
        roles.push('elongated');
        durationMultipliers.push(cfg.elongationRatio);
      } else if (tok.conjunctRole === 'lead') {
        roles.push('conjunct-lead');
        durationMultipliers.push(cfg.conjunctTightness);
      } else {
        roles.push('han');
        durationMultipliers.push(1.0);
      }
      continue;
    }

    // Spoken punctuation -> safe heavily-trained pause token (collapse consecutive punctuation)
    const pid = resolveMatchaZhPunctId(tok.char);
    if (
      pid !== null &&
      tokenIds.length > 0 &&
      roles[roles.length - 1] !== 'punct-comma' &&
      roles[roles.length - 1] !== 'punct-period'
    ) {
      const isPeriod =
        pid === MATCHA_ZH_PUNCT_IDS['.'] ||
        pid === MATCHA_ZH_PUNCT_IDS['!'] ||
        pid === MATCHA_ZH_PUNCT_IDS['?'];
      tokenIds.push(pid);
      roles.push(isPeriod ? 'punct-period' : 'punct-comma');
      g2pTokenIndices.push(i);
      durationMultipliers.push(cfg.pauseScale);
    }
  }

  // Ensure a clean terminal period so Matcha lands naturally on sentence-final cadence
  // without clipping the final vowel decay.
  if (hanCount > 0) {
    const lastRole = roles[roles.length - 1];
    if (lastRole !== 'punct-period' && lastRole !== 'punct-comma') {
      tokenIds.push(MATCHA_ZH_PUNCT_IDS['.']);
      roles.push('synthetic-end');
      g2pTokenIndices.push(-1);
      durationMultipliers.push(Math.min(1.0, cfg.pauseScale));
    }
  }

  return {
    tokenIds,
    roles,
    g2pTokenIndices,
    durationMultipliers,
    hanCount,
    config: cfg,
  };
}
