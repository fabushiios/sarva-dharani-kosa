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

const SCRIPTURE_TITLE_END_CHARS = new Set(
  Array.from('經经論论律疏鈔钞記记釋释傳传懺忏儀仪軌轨咒呪品集錄录讚赞頌颂')
);
const CHAPTER_PARENT_END_CHARS = new Set(Array.from('經经論论律'));
const CHAPTER_HEAD_END_CHARS = new Set(Array.from('品會会章'));
const FASCICLE_NUM_CHARS = new Set(Array.from('第一二三四五六七八九十百千万萬廿卅'));
const FASCICLE_POS_CHARS = new Set(Array.from('上中下初末終终'));

function collectRemainingSpokenHan(g2p: BuddhistG2pResult, fromIdx: number, maxCount: number): string[] {
  const out: string[] = [];
  for (let j = fromIdx; j < g2p.tokens.length && out.length < maxCount; j++) {
    const t = g2p.tokens[j];
    if (t.isGloss) continue;
    if (/^\s+$/.test(t.char)) continue;
    if (!t.isHan) break;
    out.push(t.char);
  }
  return out;
}

function findNextSpokenToken(
  g2p: BuddhistG2pResult,
  fromIdx: number
): { idx: number; isHan: boolean; char: string } | null {
  for (let j = fromIdx + 1; j < g2p.tokens.length; j++) {
    const t = g2p.tokens[j];
    if (t.isGloss) continue;
    if (/^\s+$/.test(t.char)) continue;
    return { idx: j, isHan: t.isHan, char: t.char };
  }
  return null;
}

function getRecentEmittedHanChars(
  g2p: BuddhistG2pResult,
  roles: readonly PlannedHanTokenRole[],
  g2pTokenIndices: readonly number[],
  count: number
): string {
  const chars: string[] = [];
  for (let k = roles.length - 1; k >= 0 && chars.length < count; k--) {
    if (roles[k] !== 'han') break;
    const gi = g2pTokenIndices[k];
    if (gi < 0 || !g2p.tokens[gi]?.isHan) break;
    chars.push(g2p.tokens[gi].char);
  }
  return chars.reverse().join('');
}

/**
 * Detects natural monastic prosodic boundaries inside unpunctuated CBETA headers & bylines:
 *   1. Scripture title + fascicle (`大方廣佛華嚴經 | 卷第一`, `華嚴經 | 卷上`)
 *   2. Scripture title + chapter name (`妙法蓮華經 | 觀世音菩薩普門品`)
 *   3. Chapter name + chapter ordinal (`世間淨眼品 | 第一之一`, `普門品 | 第二十五`)
 *   4. Translator office + name (`姚秦三藏法師 | 鳩摩羅什譯`, `唐于闐國三藏沙門 | 實叉難陀譯`)
 *
 * Inserting a subtle comma pause (`g2pTokenIndices: -1`) reflects authentic liturgical reading
 * cadence and prevents Matcha's duration predictor from swallowing syllables (`嚴經` -> `yīn`,
 * `三藏` -> `藏`) or splitting mid-name (`觀|世音`).
 */
function shouldInsertHeaderProsodyPause(
  g2p: BuddhistG2pResult,
  idx: number,
  hanCount: number,
  roles: readonly PlannedHanTokenRole[],
  g2pTokenIndices: readonly number[]
): boolean {
  if (hanCount < 2 || roles.length === 0) return false;
  const tok = g2p.tokens[idx];
  if (!tok.isHan) return false;
  if (roles[roles.length - 1] !== 'han') return false;
  const prevG2pIdx = g2pTokenIndices[g2pTokenIndices.length - 1];
  const prevChar = prevG2pIdx >= 0 ? g2p.tokens[prevG2pIdx]?.char : '';
  if (!prevChar) return false;

  // 1. Scripture title + fascicle suffix `卷` (`juàn`)
  if (tok.char === '卷' && tok.pinyinNumbered === 'juan4' && SCRIPTURE_TITLE_END_CHARS.has(prevChar)) {
    const nextTok = findNextSpokenToken(g2p, idx);
    if (!nextTok || !nextTok.isHan) return false;
    if (FASCICLE_NUM_CHARS.has(nextTok.char)) return true;
    if (FASCICLE_POS_CHARS.has(nextTok.char)) {
      const afterPos = findNextSpokenToken(g2p, nextTok.idx);
      // Match `…經卷上` / `…經卷中。` / `…經卷下`, while leaving prose like `此經卷中有所說` unbroken
      return !afterPos || !afterPos.isHan;
    }
    return false;
  }

  // 2. Scripture title (`…經/論/律`) followed directly by a multi-char chapter name (`…品`)
  if (hanCount >= 3 && CHAPTER_PARENT_END_CHARS.has(prevChar) && tok.char !== '卷') {
    const ahead = collectRemainingSpokenHan(g2p, idx, 14);
    const pinPos = ahead.indexOf('品');
    if (pinPos >= 2) {
      return true;
    }
  }

  // 3. Chapter title (`…品/會/章`) followed directly by ordinal `第…` (`世間淨眼品 | 第一之一`)
  if (hanCount >= 3 && tok.char === '第' && CHAPTER_HEAD_END_CHARS.has(prevChar)) {
    const nextTok = findNextSpokenToken(g2p, idx);
    if (nextTok && nextTok.isHan && FASCICLE_NUM_CHARS.has(nextTok.char)) {
      return true;
    }
  }

  // 4. Translator byline office (`…三藏法師` / `…三藏沙門`) followed by translator name ending in `譯`/`译`
  if (hanCount >= 4) {
    const recent4 = getRecentEmittedHanChars(g2p, roles, g2pTokenIndices, 4);
    if (
      recent4 === '三藏法師' ||
      recent4 === '三藏法师' ||
      recent4 === '三藏沙門' ||
      recent4 === '三藏沙门'
    ) {
      const ahead = collectRemainingSpokenHan(g2p, idx, 12);
      const lastAhead = ahead[ahead.length - 1];
      if (ahead.length >= 3 && (lastAhead === '譯' || lastAhead === '译')) {
        return true;
      }
    }
  }

  return false;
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
      if (shouldInsertHeaderProsodyPause(g2p, i, hanCount, roles, g2pTokenIndices)) {
        tokenIds.push(MATCHA_ZH_PUNCT_IDS[',']);
        roles.push('punct-comma');
        g2pTokenIndices.push(-1);
        durationMultipliers.push(0.72 * cfg.pauseScale);
      }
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
