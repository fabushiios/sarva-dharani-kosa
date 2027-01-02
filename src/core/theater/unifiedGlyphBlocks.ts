/**
 * src/core/theater/unifiedGlyphBlocks.ts
 *
 * Shared per-syllable / per-akṣara unified composite display engine for both
 * mobile and desktop Theater views (normal playback, chanting, ghost lines,
 * and unified drag-and-drop recitation tiles).
 *
 * Visual hierarchy whenever multiple script layers are enabled:
 * - Main (largest, center): Siddhaṃ (`siddham`) by default, gracefully falling
 *   back to Devanāgarī -> Classical Han -> Modern Phonetic -> IAST -> Meaning.
 * - Top (small ruby above main): IAST (`iast`) when enabled and not itself main.
 * - Bottom (small 1-to-1 aligned rows directly beneath each main character):
 *   Classical Chinese (`classical`), Modern Phonetic (`phonetic`), and
 *   Devanāgarī (`devanagari`) — whichever are enabled and not main.
 * - Meaning (`meaning`): shown on hover over the corresponding character/word
 *   when enabled alongside any script layer (shown inline only when it is the
 *   sole enabled layer).
 */

import type { DharaniVerse, WordGloss } from '../../types/kosaTypes';
import type { TheaterVerseDisplay } from './theaterFeed';
import {
  splitMeaningIntoClauses,
  THEATER_ALIGNED_LAYER_IDS,
  type EnrichedTheaterSyllable,
  type TheaterAlignedLayerId,
  type TheaterInterlinearPlan,
  type TheaterScriptLayerId,
  type TheaterStageLayerFlags,
} from './theaterInterlinear';
import {
  buildDevanagariSyllableTokens,
  buildSiddhamSyllableTokens,
  resolveDevanagariAksharaIastRuby,
  resolveSiddhamAksharaIastRuby,
} from '../sanskrit/translitPlaybackAlign';
import {
  coalesceSubscriptRuns,
  mapAksharaIastSequenceToPhonetics,
  type AksharaPhoneticInput,
} from '../sanskrit/phoneticMapper';
import { analyzeTibetanSyllables } from '../tibetan/tibetanPhonology';
import { analyzeBuddhistChineseG2p } from '../chinese/buddhistG2p';

export interface UnifiedLayerHierarchy {
  /** Primary largest center script layer, or null if no layer has content */
  primaryLayer: TheaterScriptLayerId | null;
  /** Optional small top annotation layer directly above primary (`'iast'` when active alongside another script) */
  topLayer: 'iast' | null;
  /** Compact small annotation layers displayed directly beneath each primary glyph in order */
  bottomLayers: TheaterAlignedLayerId[];
  /** True when `meaning` is enabled alongside at least one script layer and renders directly beneath each word */
  meaningBelow: boolean;
  /** Legacy compatibility alias: true when meaning is active alongside script layers (also shown in hover callout) */
  meaningOnHover: boolean;
  /** True when `meaning` is the ONLY active layer and must render directly as stage content */
  meaningAsPrimary: boolean;
}

export interface UnifiedGlyphAtom {
  key: string;
  atomIndex: number;
  firstSylIndex: number;
  lastSylIndex: number;
  primarySyllable?: EnrichedTheaterSyllable;
  wordIndex: number;
  needsWordGapBefore: boolean;
  hyphenBefore: boolean;
  hyphenAfter: boolean;
  dandaBefore?: '|' | '||';
  dandaAfter?: '|' | '||';
  textByLayer: Partial<Record<TheaterAlignedLayerId, string>>;
  iastToSpeak: string;
  meaningGloss?: string;
  meaningWordIast?: string;
  meaningGrammar?: string;
  meaningRange?: { firstSylIndex: number; lastSylIndex: number };
}

export interface UnifiedWordMeaningGroup {
  key: string;
  atoms: Array<{ atom: UnifiedGlyphAtom; atomIdx: number }>;
  needsWordGapBefore: boolean;
  firstSylIndex: number;
  lastSylIndex: number;
  wordIast: string;
  meaningShort: string;
  meaningFull: string;
}

export interface UnifiedWordMeaningGroupingResult {
  groups: UnifiedWordMeaningGroup[];
  lineFallbackMeaning?: string;
}

export interface UnifiedGlyphLineModel {
  hierarchy: UnifiedLayerHierarchy;
  atoms: UnifiedGlyphAtom[];
  hasSyllableAlignment: boolean;
  /** Whole-line Chinese meaning fallback when per-word gloss is absent */
  fallbackLineMeaning?: string;
}

const PRIMARY_PRIORITY: readonly TheaterScriptLayerId[] = [
  'siddham',
  'tibetan',
  'devanagari',
  'classical',
  'phonetic',
  'iast',
  'meaning',
] as const;

const BOTTOM_ANNOTATION_ORDER: readonly TheaterAlignedLayerId[] = [
  'phonetic',
  'classical',
  'devanagari',
  'tibetan',
] as const;

const PURE_PUNCT_OR_SPACE_RE =
  /^[\s\p{P}⋯⋮─═~～|`^°○●◎■□◆◇★☆※▲△▼▽\u200B-\u200D\uFEFF]+$/u;

function hasMeaningfulText(text: string | undefined | null): boolean {
  const trimmed = (text || '').trim();
  return trimmed.length > 0 && !PURE_PUNCT_OR_SPACE_RE.test(trimmed);
}

function normalizeLookupWord(raw: string): string {
  return (raw || '')
    .normalize('NFC')
    .toLowerCase()
    .replace(/[^a-zāīūṛṝḷḹṅñṭḍṇśṣṃṁḥ]/g, '');
}

/**
 * Condenses a Chinese word gloss for crisp inline display beneath stage glyphs while
 * preserving the full gloss for tooltips and scholarly callouts.
 */
export function formatCompactStageMeaningZh(raw: string): string {
  const full = (raw || '').replace(/\s+/g, ' ').trim();
  if (!full) return '';

  let cleaned = full;
  const explicitWrap = cleaned.match(/^[a-zA-Zāīūṛṝḷḹṅñṭḍṇśṣṃṁḥ'\-]+\s*[（(]([^()（）]+)[）)]$/);
  if (explicitWrap && explicitWrap[1]) {
    cleaned = explicitWrap[1].trim();
  }
  cleaned = cleaned.replace(/^悉昙字门总持[：:]\s*/, '');
  const withoutParens = cleaned.replace(/[（(][^()（）]*[）)]/g, '').trim();
  if (withoutParens.length >= 1) {
    cleaned = withoutParens;
  }
  cleaned = cleaned.replace(/^[，,、；;：:·•\s]+|[！!。，,、；;：:·•\s]+$/g, '').trim();
  if (!cleaned) {
    cleaned = full.replace(/[！!。]+$/g, '').trim();
  }
  if (cleaned.length > 8) {
    const parts = cleaned
      .split(/[、，,；;·•/]/)
      .map((p) => p.trim())
      .filter(Boolean);
    if (parts.length > 1) {
      let acc = parts[0];
      if (acc.length <= 3 && parts[1] && acc.length + parts[1].length <= 8) {
        acc = `${acc}·${parts[1]}`;
      }
      cleaned = acc;
    }
  }
  if (cleaned.length > 11) {
    cleaned = `${cleaned.slice(0, 10)}…`;
  }
  return cleaned;
}

/**
 * Groups unified per-syllable stage atoms into word-level clusters with their
 * aligned concise Chinese meaning (`meaningShort`) directly underneath each word.
 * Falls back cleanly to a single centered line meaning when only whole-line prose exists.
 */
export function groupUnifiedAtomsByWordMeaning(
  atoms: readonly UnifiedGlyphAtom[],
  fallbackLineMeaning?: string
): UnifiedWordMeaningGroupingResult {
  if (atoms.length === 0) {
    return { groups: [], lineFallbackMeaning: fallbackLineMeaning?.trim() || undefined };
  }

  const rawGroups: Array<{
    atoms: Array<{ atom: UnifiedGlyphAtom; atomIdx: number }>;
    wordIndex: number;
    meaningRangeKey: string;
    meaningFull: string;
    wordIast: string;
    firstSylIndex: number;
    lastSylIndex: number;
    needsWordGapBefore: boolean;
  }> = [];

  for (let i = 0; i < atoms.length; i++) {
    const atom = atoms[i];
    const gloss = (atom.meaningGloss || '').trim();
    const rangeKey = atom.meaningRange
      ? `${atom.meaningRange.firstSylIndex}-${atom.meaningRange.lastSylIndex}`
      : '';
    const prev = rawGroups[rawGroups.length - 1];
    const sameWord = Boolean(prev && prev.wordIndex === atom.wordIndex);
    const sameExplicitRange = Boolean(
      prev &&
        rangeKey &&
        prev.meaningRangeKey === rangeKey &&
        gloss &&
        prev.meaningFull === gloss
    );

    if (prev && (sameWord || sameExplicitRange)) {
      prev.atoms.push({ atom, atomIdx: i });
      prev.lastSylIndex = Math.max(prev.lastSylIndex, atom.lastSylIndex);
      if (!prev.meaningFull && gloss) prev.meaningFull = gloss;
      if (!prev.wordIast && atom.meaningWordIast) prev.wordIast = atom.meaningWordIast;
      else if (sameWord && !atom.meaningWordIast && atom.iastToSpeak) {
        prev.wordIast += atom.iastToSpeak;
      }
    } else {
      rawGroups.push({
        atoms: [{ atom, atomIdx: i }],
        wordIndex: atom.wordIndex,
        meaningRangeKey: rangeKey,
        meaningFull: gloss,
        wordIast: atom.meaningWordIast || atom.iastToSpeak || '',
        firstSylIndex: atom.firstSylIndex,
        lastSylIndex: atom.lastSylIndex,
        needsWordGapBefore: atom.needsWordGapBefore,
      });
    }
  }

  // Merge adjacent groups that share identical gloss strings (e.g. multi-word clause fallback)
  const merged: typeof rawGroups = [];
  for (const g of rawGroups) {
    const prev = merged[merged.length - 1];
    if (prev && g.meaningFull && prev.meaningFull === g.meaningFull && g.meaningFull.length > 6) {
      prev.atoms.push(...g.atoms);
      prev.lastSylIndex = Math.max(prev.lastSylIndex, g.lastSylIndex);
      prev.wordIast = [prev.wordIast, g.wordIast].filter(Boolean).join(' ');
    } else {
      merged.push(g);
    }
  }

  const trimmedFallback = (fallbackLineMeaning || '').trim();
  // If the entire multi-word line collapsed to a single fallback prose gloss, show it cleanly as a line meaning
  if (
    merged.length === 1 &&
    rawGroups.length >= 2 &&
    trimmedFallback &&
    merged[0].meaningFull === trimmedFallback
  ) {
    return { groups: [], lineFallbackMeaning: trimmedFallback };
  }

  const groups: UnifiedWordMeaningGroup[] = merged.map((g, gIdx) => ({
    key: `uwg-${gIdx}-${g.firstSylIndex}-${g.lastSylIndex}`,
    atoms: g.atoms,
    needsWordGapBefore: gIdx > 0 ? g.needsWordGapBefore || true : false,
    firstSylIndex: g.firstSylIndex,
    lastSylIndex: g.lastSylIndex,
    wordIast: g.wordIast,
    meaningShort: g.meaningFull ? formatCompactStageMeaningZh(g.meaningFull) : '',
    meaningFull: g.meaningFull,
  }));

  if (!groups.some((g) => Boolean(g.meaningShort))) {
    return { groups: [], lineFallbackMeaning: trimmedFallback || undefined };
  }

  return { groups };
}

/**
 * Resolves the unified visual hierarchy (Primary center glyph, Top IAST ruby,
 * Bottom small aligned sub-annotations, and Inline Below-Word Meaning flag) from
 * any set of active layer IDs.
 */
export function resolveUnifiedLayerHierarchy(
  activeLayers: readonly TheaterScriptLayerId[],
  hasMeaningContent = false,
  preferredOrder?: readonly TheaterScriptLayerId[]
): UnifiedLayerHierarchy {
  const activeSet = new Set<TheaterScriptLayerId>(activeLayers);
  const useCustomOrder = Boolean(preferredOrder && preferredOrder.length > 0);

  let primaryLayer: TheaterScriptLayerId | null = null;
  if (useCustomOrder) {
    const order = preferredOrder!;
    for (const candidate of order) {
      if (candidate !== 'meaning' && activeSet.has(candidate)) {
        primaryLayer = candidate;
        break;
      }
    }
    if (!primaryLayer && activeSet.has('meaning')) {
      primaryLayer = 'meaning';
    }
    if (!primaryLayer) {
      for (const candidate of PRIMARY_PRIORITY) {
        if (activeSet.has(candidate)) {
          primaryLayer = candidate;
          break;
        }
      }
    }
  } else {
    for (const candidate of PRIMARY_PRIORITY) {
      if (activeSet.has(candidate)) {
        primaryLayer = candidate;
        break;
      }
    }
  }

  const meaningEnabled = activeSet.has('meaning');
  const meaningAsPrimary = primaryLayer === 'meaning';
  const meaningBelow =
    meaningEnabled && !meaningAsPrimary && (hasMeaningContent || activeSet.has('meaning'));
  const meaningOnHover = meaningBelow;

  if (!primaryLayer || meaningAsPrimary) {
    return {
      primaryLayer,
      topLayer: null,
      bottomLayers: [],
      meaningBelow: false,
      meaningOnHover: false,
      meaningAsPrimary,
    };
  }

  // When 古汉字 (classical) is explicitly dragged to #1 primary, keep it clean & large on top and
  // stack ALL other active layers (including IAST, Siddhaṃ, phonetic, etc.) neatly below!
  const topLayer: 'iast' | null =
    !(useCustomOrder && preferredOrder![0] === 'classical') &&
    activeSet.has('iast') &&
    primaryLayer !== 'iast'
      ? 'iast'
      : null;

  const bottomLayers: TheaterAlignedLayerId[] = [];
  if (useCustomOrder) {
    const seen = new Set<TheaterScriptLayerId>();
    for (const candidate of preferredOrder!) {
      if (
        candidate !== 'meaning' &&
        candidate !== primaryLayer &&
        candidate !== topLayer &&
        activeSet.has(candidate) &&
        !seen.has(candidate)
      ) {
        seen.add(candidate);
        bottomLayers.push(candidate as TheaterAlignedLayerId);
      }
    }
    for (const candidate of THEATER_ALIGNED_LAYER_IDS) {
      if (
        candidate !== primaryLayer &&
        candidate !== topLayer &&
        activeSet.has(candidate) &&
        !seen.has(candidate)
      ) {
        seen.add(candidate);
        bottomLayers.push(candidate);
      }
    }
  } else {
    for (const candidate of BOTTOM_ANNOTATION_ORDER) {
      if (candidate !== primaryLayer && activeSet.has(candidate)) {
        bottomLayers.push(candidate);
      }
    }
  }

  return {
    primaryLayer,
    topLayer,
    bottomLayers,
    meaningBelow,
    meaningOnHover,
    meaningAsPrimary: false,
  };
}

/**
 * Returns true when Modern Phonetic (`phonetic`, 梵音拼读参考) should be wrapped
 * in parentheses `(...)` so readers can distinguish it immediately from
 * coexisting Classical Chinese (`classical`, 原典古汉字).
 */
export function shouldParenthesizePhoneticSub(params: {
  primaryLayer: TheaterScriptLayerId | null;
  bottomLayers: readonly TheaterScriptLayerId[];
  classicalLayerActive?: boolean;
}): boolean {
  return (
    params.primaryLayer === 'classical' ||
    params.bottomLayers.includes('classical') ||
    Boolean(params.classicalLayerActive)
  );
}

export function isAlreadyParenthesized(text: string): boolean {
  const trimmed = (text || '').trim();
  return (
    (trimmed.startsWith('(') && trimmed.endsWith(')')) ||
    (trimmed.startsWith('（') && trimmed.endsWith('）'))
  );
}

interface PositionedSpan {
  text: string;
  startPos: number;
  endPos: number;
  iastToSpeak?: string;
  /** Exact orthographic akṣara IAST when extracted from Siddhaṃ or Devanāgarī */
  aksharaIast?: string;
}

function extractAlignedSpansForLayer(
  plan: TheaterInterlinearPlan,
  layerId: TheaterAlignedLayerId,
  sylPosByIndex: ReadonlyMap<number, number>
): PositionedSpan[] {
  const syls = plan.enrichedSyllables;
  const n = syls.length;
  if (n === 0) return [];

  const clampPos = (sylIdx: number): number => {
    const exact = sylPosByIndex.get(sylIdx);
    if (exact !== undefined) return exact;
    if (sylIdx <= syls[0].index) return 0;
    if (sylIdx >= syls[n - 1].index) return n - 1;
    let best = 0;
    let bestDist = Infinity;
    for (let i = 0; i < n; i++) {
      const d = Math.abs(syls[i].index - sylIdx);
      if (d < bestDist) {
        bestDist = d;
        best = i;
      }
    }
    return best;
  };

  if (layerId === 'iast') {
    const out: PositionedSpan[] = [];
    for (let i = 0; i < n; i++) {
      const text = (syls[i].iast || '').trim();
      if (hasMeaningfulText(text)) {
        out.push({ text, startPos: i, endPos: i, iastToSpeak: text });
      }
    }
    return out;
  }

  if (layerId === 'phonetic') {
    if (plan.canUseInlineModernSyllables) {
      const out: PositionedSpan[] = [];
      for (let i = 0; i < n; i++) {
        const cleaned = (syls[i].modernZh || '').replace(/\([^)]*\)/g, '').trim();
        if (hasMeaningfulText(cleaned)) {
          out.push({ text: cleaned, startPos: i, endPos: i, iastToSpeak: syls[i].iast });
        }
      }
      if (out.length > 0) return out;
    }
    const fallbackToks = plan.units
      .flatMap((u) => u.fallbackModernTokens || [])
      .filter((t) => t.kind === 'token' && hasMeaningfulText(t.text));
    if (fallbackToks.length > 0) {
      return fallbackToks.map((t) => {
        const a = clampPos(t.firstSylIndex);
        const b = Math.max(a, clampPos(t.lastSylIndex));
        return {
          text: t.text.replace(/\([^)]*\)/g, '').trim(),
          startPos: a,
          endPos: b,
          iastToSpeak: t.iastToSpeak,
        };
      });
    }
    return [];
  }

  if (layerId === 'classical') {
    const classicalToks = plan.units
      .flatMap((u) => u.classicalTokens || [])
      .filter((t) => t.kind === 'token' && hasMeaningfulText(t.text));
    if (classicalToks.length > 0) {
      return classicalToks.map((t) => {
        const a = clampPos(t.firstSylIndex);
        const b = Math.max(a, clampPos(t.lastSylIndex));
        return {
          text: t.text.trim(),
          startPos: a,
          endPos: b,
          iastToSpeak: t.iastToSpeak,
        };
      });
    }
    return [];
  }

  if (layerId === 'siddham') {
    const origToks = plan.units
      .flatMap((u) => u.originalSiddhamTokens || [])
      .filter((t) => t.kind === 'token' && hasMeaningfulText(t.text));
    if (origToks.length > 0) {
      return origToks.map((t) => {
        const a = clampPos(t.firstSylIndex);
        const b = Math.max(a, clampPos(t.lastSylIndex));
        const text = t.text.trim();
        const akIast =
          t.aksharaIast || resolveSiddhamAksharaIastRuby(text, t.iastToSpeak) || t.iastToSpeak;
        return {
          text,
          startPos: a,
          endPos: b,
          iastToSpeak: akIast,
          aksharaIast: akIast,
        };
      });
    }
    const aksharas = plan.units
      .flatMap((u) => u.siddhamAksharaTokens || [])
      .filter((t) => hasMeaningfulText(t.siddham));
    if (aksharas.length > 0) {
      return aksharas.map((t) => {
        const a = clampPos(t.sylIndex);
        const b = Math.max(a, clampPos(t.lastSylIndex));
        const text = t.siddham.trim();
        const akIast = t.aksharaIast || resolveSiddhamAksharaIastRuby(text, t.iast) || t.iast;
        return {
          text,
          startPos: a,
          endPos: b,
          iastToSpeak: akIast,
          aksharaIast: akIast,
        };
      });
    }
    // Fallback via intact subword Siddhaṃ akṣara builder (preserves stacked conjunct ligatures)
    return buildSiddhamSyllableTokens(syls).map((t) => {
      const a = clampPos(t.sylIndex);
      const b = Math.max(a, clampPos(t.lastSylIndex));
      const text = t.siddham.trim();
      const akIast = t.aksharaIast || resolveSiddhamAksharaIastRuby(text, t.iast) || t.iast;
      return {
        text,
        startPos: a,
        endPos: b,
        iastToSpeak: akIast,
        aksharaIast: akIast,
      };
    });
  }

  if (layerId === 'devanagari') {
    const aksharas = plan.units
      .flatMap((u) => u.devanagariAksharaTokens || [])
      .filter((t) => hasMeaningfulText(t.devanagari));
    if (aksharas.length > 0) {
      return aksharas.map((t) => {
        const a = clampPos(t.sylIndex);
        const b = Math.max(a, clampPos(t.lastSylIndex));
        const text = t.devanagari.trim();
        const akIast = t.aksharaIast || resolveDevanagariAksharaIastRuby(text, t.iast) || t.iast;
        return {
          text,
          startPos: a,
          endPos: b,
          iastToSpeak: akIast,
          aksharaIast: akIast,
        };
      });
    }
    return buildDevanagariSyllableTokens(syls).map((t) => {
      const a = clampPos(t.sylIndex);
      const b = Math.max(a, clampPos(t.lastSylIndex));
      const text = t.devanagari.trim();
      const akIast = t.aksharaIast || resolveDevanagariAksharaIastRuby(text, t.iast) || t.iast;
      return {
        text,
        startPos: a,
        endPos: b,
        iastToSpeak: akIast,
        aksharaIast: akIast,
      };
    });
  }

  return [];
}

function buildAksharaAlignedSpansFromAnchor(
  plan: TheaterInterlinearPlan,
  anchorSpans: readonly PositionedSpan[]
): {
  iastSpans: PositionedSpan[];
  phoneticSpans: PositionedSpan[];
  classicalTexts: string[];
} {
  const syls = plan.enrichedSyllables;
  if (anchorSpans.length === 0 || syls.length === 0) {
    return { iastSpans: [], phoneticSpans: [], classicalTexts: [] };
  }

  const inputs: AksharaPhoneticInput[] = anchorSpans.map((sp, idx) => {
    const firstSyl = syls[sp.startPos];
    const lastSyl = syls[sp.endPos] ?? firstSyl;
    const nextSp = idx + 1 < anchorSpans.length ? anchorSpans[idx + 1] : undefined;
    const nextFirstSyl = nextSp ? syls[nextSp.startPos] : undefined;
    const prevSp = idx > 0 ? anchorSpans[idx - 1] : undefined;
    const prevLastSyl = prevSp ? syls[prevSp.endPos] : undefined;

    const sameSubwordNext = Boolean(
      nextFirstSyl &&
        lastSyl &&
        lastSyl.subwordIndex !== undefined &&
        lastSyl.subwordIndex === nextFirstSyl.subwordIndex
    );
    const sameSubwordPrev = Boolean(
      prevLastSyl &&
        firstSyl &&
        firstSyl.subwordIndex !== undefined &&
        firstSyl.subwordIndex === prevLastSyl.subwordIndex
    );
    const acrossPauseNext = Boolean(lastSyl?.dandaAfter || nextFirstSyl?.dandaBefore);
    const akIast = (sp.aksharaIast || sp.iastToSpeak || firstSyl?.iast || '').trim();

    return {
      iast: akIast,
      isWordStart: !sameSubwordPrev && Boolean(firstSyl?.isWordStart),
      isWordEnd: !sameSubwordNext && Boolean(lastSyl?.isWordEnd),
      sameSubwordNext,
      acrossPauseNext,
    };
  });

  const mapped = mapAksharaIastSequenceToPhonetics(inputs);
  const iastSpans: PositionedSpan[] = [];
  const phoneticSpans: PositionedSpan[] = [];
  const classicalTexts: string[] = [];

  for (let i = 0; i < anchorSpans.length; i++) {
    const sp = anchorSpans[i];
    const akIast = inputs[i].iast;
    const modernZh = mapped[i]?.modernZh || '';
    const classicalZh = mapped[i]?.classicalZh || '';
    classicalTexts.push(classicalZh);

    if (hasMeaningfulText(akIast)) {
      iastSpans.push({
        text: akIast,
        startPos: sp.startPos,
        endPos: sp.endPos,
        iastToSpeak: akIast,
        aksharaIast: akIast,
      });
    }
    if (hasMeaningfulText(modernZh)) {
      phoneticSpans.push({
        text: modernZh,
        startPos: sp.startPos,
        endPos: sp.endPos,
        iastToSpeak: akIast,
        aksharaIast: akIast,
      });
    }
  }

  return { iastSpans, phoneticSpans, classicalTexts };
}

export interface AksharaAlignedSpan {
  text: string;
  startPos: number;
  endPos: number;
  iastToSpeak?: string;
}

/**
 * Resolves positioned orthographic-akṣara-aligned `iast` and `phonetic` spans from the
 * active Siddhaṃ or Devanāgarī anchor layer on a `TheaterInterlinearPlan`.
 * Shared by Unified Theater display and Multi-Column / Unified Recitation cards.
 */
export function resolveAksharaAlignedLayerSpans(
  plan: TheaterInterlinearPlan,
  anchorLayer: 'siddham' | 'devanagari',
  sylPosByIndex: ReadonlyMap<number, number>
): { iastSpans: AksharaAlignedSpan[]; phoneticSpans: AksharaAlignedSpan[] } {
  const anchorSpans = extractAlignedSpansForLayer(plan, anchorLayer, sylPosByIndex);
  if (anchorSpans.length === 0) {
    return { iastSpans: [], phoneticSpans: [] };
  }
  const { iastSpans, phoneticSpans } = buildAksharaAlignedSpansFromAnchor(plan, anchorSpans);
  return { iastSpans, phoneticSpans };
}

export interface AksharaAlignedSyllableText {
  iast: string;
  modernZh: string;
  classicalZh: string;
}

/**
 * Resolves a per-`sylIndex` map of orthographic akṣara-aligned IAST and Modern Mandarin
 * phonetics anchored to Siddhaṃ or Devanāgarī akṣaras.
 *
 * Shared single-source-of-truth for Parallel Theater columns, Chanting ASR targets & video export,
 * hover callouts, and Recitation tiles so `tyu` ALWAYS pairs with `₍蒂₎尤` and `tpa` ALWAYS pairs
 * with `₍特₎巴` whenever Siddhaṃ or Devanāgarī akṣaras are displayed.
 */
export function resolvePlanAksharaPhoneticMap(
  plan: TheaterInterlinearPlan,
  anchorLayer: 'siddham' | 'devanagari'
): Map<number, AksharaAlignedSyllableText> {
  const out = new Map<number, AksharaAlignedSyllableText>();
  const syls = plan.enrichedSyllables;
  const n = syls.length;
  if (n === 0) return out;

  const sylPosByIndex = new Map<number, number>();
  for (let i = 0; i < n; i++) {
    sylPosByIndex.set(syls[i].index, i);
  }

  const anchorSpans = extractAlignedSpansForLayer(plan, anchorLayer, sylPosByIndex);
  if (anchorSpans.length === 0) return out;

  const { iastSpans, phoneticSpans, classicalTexts } = buildAksharaAlignedSpansFromAnchor(
    plan,
    anchorSpans
  );

  // Bucket per syllable position (1:1 for 99%+ of lines; gracefully merges if multiple akṣaras share a syl)
  const iastBuckets: string[][] = Array.from({ length: n }, () => []);
  const phonBuckets: string[][] = Array.from({ length: n }, () => []);
  const clsBuckets: string[][] = Array.from({ length: n }, () => []);

  for (let i = 0; i < anchorSpans.length; i++) {
    const sp = anchorSpans[i];
    const akIast = iastSpans[i]?.text || sp.aksharaIast || '';
    const mod = phoneticSpans[i]?.text || '';
    const cls = classicalTexts[i] || '';
    if (sp.startPos === sp.endPos) {
      if (akIast) iastBuckets[sp.startPos].push(akIast);
      if (mod) phonBuckets[sp.startPos].push(mod);
      if (cls) clsBuckets[sp.startPos].push(cls);
    } else {
      // Multi-syllable anchor span (rare): attach to first syllable and leave followers falling back cleanly
      if (akIast) iastBuckets[sp.startPos].push(akIast);
      if (mod) phonBuckets[sp.startPos].push(mod);
      if (cls) clsBuckets[sp.startPos].push(cls);
    }
  }

  for (let i = 0; i < n; i++) {
    const iast = iastBuckets[i].join('').trim();
    const modernZh = coalesceSubscriptRuns(phonBuckets[i].join('').trim());
    const classicalZh = clsBuckets[i].join('').trim();
    if (iast || modernZh) {
      out.set(syls[i].index, {
        iast: iast || syls[i].iast,
        modernZh: modernZh || syls[i].modernZh,
        classicalZh,
      });
    }
  }

  return out;
}

interface ResolvedWordGlossEntry {
  wordIndex: number;
  wordIast: string;
  firstSylIndex: number;
  lastSylIndex: number;
  meaningZh: string;
  grammar?: string;
}

function buildWordGlossLookup(
  verse: DharaniVerse,
  display: TheaterVerseDisplay,
  plan: TheaterInterlinearPlan
): Map<number, ResolvedWordGlossEntry> {
  const byWordIdx = new Map<number, ResolvedWordGlossEntry>();
  const syls = plan.enrichedSyllables;
  if (syls.length === 0) return byWordIdx;

  // Group syllables by wordIndex to determine each Sanskrit word's IAST & syllable bounds
  const wordsInLine: Array<{
    wordIndex: number;
    wordIast: string;
    normKey: string;
    firstSylIndex: number;
    lastSylIndex: number;
  }> = [];

  for (const s of syls) {
    const wIdx = typeof s.wordIndex === 'number' ? s.wordIndex : 0;
    const prev = wordsInLine[wordsInLine.length - 1];
    if (prev && prev.wordIndex === wIdx) {
      prev.wordIast += (s.hyphenBefore ? '-' : '') + s.iast;
      prev.normKey = normalizeLookupWord(prev.wordIast);
      prev.lastSylIndex = s.index;
    } else {
      wordsInLine.push({
        wordIndex: wIdx,
        wordIast: s.iast,
        normKey: normalizeLookupWord(s.iast),
        firstSylIndex: s.index,
        lastSylIndex: s.index,
      });
    }
  }

  // Tier 1: Explicit verse.words[] glosses (match by normalized IAST, then positional fallback)
  const verseWords: WordGloss[] = Array.isArray(verse.words) ? verse.words : [];
  if (verseWords.length > 0) {
    const glossByNorm = new Map<string, WordGloss[]>();
    for (const wg of verseWords) {
      const m = (wg?.meaningZh || '').trim();
      if (!m) continue;
      const key = normalizeLookupWord(wg.iast);
      if (!key) continue;
      const list = glossByNorm.get(key) || [];
      list.push(wg);
      glossByNorm.set(key, list);
    }

    const usedCounts = new Map<string, number>();
    for (let i = 0; i < wordsInLine.length; i++) {
      const w = wordsInLine[i];
      const exactList = glossByNorm.get(w.normKey);
      let matched: WordGloss | undefined;
      if (exactList && exactList.length > 0) {
        const useIdx = usedCounts.get(w.normKey) ?? 0;
        matched = exactList[Math.min(useIdx, exactList.length - 1)];
        usedCounts.set(w.normKey, useIdx + 1);
      } else if (verseWords.length === wordsInLine.length && verseWords[i]?.meaningZh?.trim()) {
        matched = verseWords[i];
      } else {
        // Substring match for hyphenated or split compound halves
        for (const wg of verseWords) {
          if (!wg?.meaningZh?.trim()) continue;
          const wgNorm = normalizeLookupWord(wg.iast);
          if (wgNorm && w.normKey.length >= 3 && (wgNorm.includes(w.normKey) || w.normKey.includes(wgNorm))) {
            matched = wg;
            break;
          }
        }
      }

      if (matched && matched.meaningZh.trim()) {
        byWordIdx.set(w.wordIndex, {
          wordIndex: w.wordIndex,
          wordIast: w.wordIast,
          firstSylIndex: w.firstSylIndex,
          lastSylIndex: w.lastSylIndex,
          meaningZh: matched.meaningZh.trim(),
          grammar: matched.grammar?.trim() || undefined,
        });
      }
    }
  }

  // Tier 2: Aligned meaningTokens from `alignMeaningToSyllables(display.meaningZh, ...)`
  for (const w of wordsInLine) {
    if (byWordIdx.has(w.wordIndex)) continue;
    const overlapping = plan.meaningTokens.filter(
      (tok) =>
        tok.kind === 'token' &&
        tok.text.trim().length > 0 &&
        tok.firstSylIndex <= w.lastSylIndex &&
        tok.lastSylIndex >= w.firstSylIndex
    );
    if (overlapping.length > 0) {
      const combined = overlapping.map((t) => t.text.trim()).join(' · ');
      const minSyl = Math.min(...overlapping.map((t) => t.firstSylIndex));
      const maxSyl = Math.max(...overlapping.map((t) => t.lastSylIndex));
      byWordIdx.set(w.wordIndex, {
        wordIndex: w.wordIndex,
        wordIast: w.wordIast,
        firstSylIndex: minSyl,
        lastSylIndex: maxSyl,
        meaningZh: combined,
      });
    }
  }

  // Tier 3: Split meaning clauses proportionally across words when line meaning is prose
  const fullMeaning = (display.meaningZh || '').trim();
  if (fullMeaning && byWordIdx.size < wordsInLine.length) {
    const clauses = splitMeaningIntoClauses(fullMeaning, 22);
    for (let i = 0; i < wordsInLine.length; i++) {
      const w = wordsInLine[i];
      if (byWordIdx.has(w.wordIndex)) continue;
      const clause =
        clauses.length === wordsInLine.length
          ? clauses[i]
          : clauses.length > 1
            ? clauses[Math.min(clauses.length - 1, Math.floor((i * clauses.length) / wordsInLine.length))]
            : fullMeaning;
      if (clause && clause.trim()) {
        byWordIdx.set(w.wordIndex, {
          wordIndex: w.wordIndex,
          wordIast: w.wordIast,
          firstSylIndex: w.firstSylIndex,
          lastSylIndex: w.lastSylIndex,
          meaningZh: clause.trim(),
        });
      }
    }
  }

  return byWordIdx;
}

/**
 * Builds the 1-to-1 per-syllable/per-akṣara unified glyph model for rendering
 * in Theater focal verses, chanting cards, and stacked ghost lines.
 */
export function buildUnifiedGlyphLineModel(params: {
  verse: DharaniVerse;
  display: TheaterVerseDisplay;
  plan: TheaterInterlinearPlan;
  layers: TheaterStageLayerFlags;
  preferredOrder?: readonly TheaterScriptLayerId[];
}): UnifiedGlyphLineModel {
  const { verse, display, plan, layers, preferredOrder } = params;

  const activeLayers: TheaterScriptLayerId[] = [];
  if (layers.showSiddham && display.siddham.trim()) activeLayers.push('siddham');
  if (layers.showTibetan && display.tibetan?.trim()) activeLayers.push('tibetan');
  if (layers.showModernPhoneticZh && display.modernPhoneticZh.trim()) activeLayers.push('phonetic');
  if (layers.showIast && display.iast.trim()) activeLayers.push('iast');
  if (layers.showClassicalZh && display.classicalZh.trim()) activeLayers.push('classical');
  if (layers.showDevanagari && display.devanagari.trim()) activeLayers.push('devanagari');
  const hasWordGlosses =
    Array.isArray(verse.words) && verse.words.some((w) => Boolean(w?.meaningZh?.trim()));
  const hasMeaningContent = Boolean(display.meaningZh.trim()) || hasWordGlosses;
  if (layers.showMeaningZh && hasMeaningContent) activeLayers.push('meaning');

  const hierarchy = resolveUnifiedLayerHierarchy(activeLayers, hasMeaningContent, preferredOrder);
  const fallbackLineMeaning = display.meaningZh.trim() || undefined;

  const syls = plan.enrichedSyllables;
  const n = syls.length;
  if (n === 0 || !hierarchy.primaryLayer || hierarchy.meaningAsPrimary) {
    return {
      hierarchy,
      atoms: [],
      hasSyllableAlignment: false,
      fallbackLineMeaning,
    };
  }

  const sylPosByIndex = new Map<number, number>();
  for (let i = 0; i < n; i++) {
    sylPosByIndex.set(syls[i].index, i);
  }

  // Layers actively displayed inside each unified glyph atom
  const layersToAlign: TheaterAlignedLayerId[] = [];
  if (hierarchy.primaryLayer !== 'meaning') {
    layersToAlign.push(hierarchy.primaryLayer);
  }
  if (hierarchy.topLayer && !layersToAlign.includes(hierarchy.topLayer)) {
    layersToAlign.push(hierarchy.topLayer);
  }
  for (const bl of hierarchy.bottomLayers) {
    if (!layersToAlign.includes(bl)) {
      layersToAlign.push(bl);
    }
  }

  const spansByLayer = new Map<TheaterAlignedLayerId, PositionedSpan[]>();
  for (const layerId of layersToAlign) {
    if (layerId === 'tibetan') {
      const tibRaw = (display.tibetan || '').trim();
      if (tibRaw) {
        const tibSyls = analyzeTibetanSyllables(tibRaw);
        if (tibSyls.length > 0) {
          const tibSpans: PositionedSpan[] = [];
          if (tibSyls.length === n) {
            for (let i = 0; i < n; i++) {
              const s = tibSyls[i];
              tibSpans.push({
                text: `${s.leadingMark}${s.tibetan}${s.trailingMark}`.trim() || s.tibetan,
                startPos: i,
                endPos: i,
                iastToSpeak: s.ttsIast,
              });
            }
          } else {
            // Proportional monotonic mapping when hybrid Tibetan & Sanskrit syllable counts differ slightly
            for (let ti = 0; ti < tibSyls.length; ti++) {
              const s = tibSyls[ti];
              const mappedStart = Math.min(n - 1, Math.floor((ti * n) / tibSyls.length));
              const mappedEnd = Math.min(
                n - 1,
                Math.max(mappedStart, Math.ceil(((ti + 1) * n) / tibSyls.length) - 1)
              );
              const text = `${s.leadingMark}${s.tibetan}${s.trailingMark}`.trim() || s.tibetan;
              if (
                tibSpans.length > 0 &&
                tibSpans[tibSpans.length - 1].startPos === mappedStart &&
                tibSpans[tibSpans.length - 1].endPos === mappedEnd
              ) {
                const prev = tibSpans[tibSpans.length - 1];
                prev.text = `${prev.text}${text}`;
                prev.iastToSpeak = `${prev.iastToSpeak || ''} ${s.ttsIast}`.trim();
              } else {
                tibSpans.push({
                  text,
                  startPos: mappedStart,
                  endPos: mappedEnd,
                  iastToSpeak: s.ttsIast,
                });
              }
            }
          }
          if (tibSpans.length > 0) {
            spansByLayer.set('tibetan', tibSpans);
          }
        }
      }
      continue;
    }
    const spans = extractAlignedSpansForLayer(plan, layerId, sylPosByIndex);
    if (spans.length > 0) {
      spansByLayer.set(layerId, spans);
    }
  }

  // Whenever an orthographic Brahmic script (Siddhaṃ or Devanāgarī) is the primary glyph layer,
  // re-derive the aligned IAST, inline Modern Mandarin phonetics, and click-to-audition IAST
  // directly from the primary akṣara boundaries so top IAST, center glyph, bottom phonetics,
  // and single-tile audition ALWAYS agree 1-to-1 (e.g. `pratyutpannebhyaḥ`: `pra/₍普₎啦`,
  // `tyu/₍蒂₎尤`, `tpa/₍特₎巴`, `nne/₍恩₎内`, `bhyaḥ/₍比₎呀₍赫₎`). When neither Siddhaṃ nor
  // Devanāgarī is active, all layers remain aligned to Chandas prosodic syllables.
  const orthographicAnchorLayer: 'siddham' | 'devanagari' | null =
    hierarchy.primaryLayer === 'siddham' || hierarchy.primaryLayer === 'devanagari'
      ? hierarchy.primaryLayer
      : null;
  let alignedIastSpansForSpeak: PositionedSpan[] | null = null;
  if (orthographicAnchorLayer) {
    const anchorSpans = spansByLayer.get(orthographicAnchorLayer);
    if (anchorSpans && anchorSpans.length > 0) {
      const { iastSpans, phoneticSpans } = buildAksharaAlignedSpansFromAnchor(plan, anchorSpans);
      if (iastSpans.length > 0) {
        alignedIastSpansForSpeak = iastSpans;
        if (layersToAlign.includes('iast')) {
          spansByLayer.set('iast', iastSpans);
        }
      }
      if (
        phoneticSpans.length > 0 &&
        layersToAlign.includes('phonetic') &&
        plan.canUseInlineModernSyllables
      ) {
        spansByLayer.set('phonetic', phoneticSpans);
      }
    }
  }

  // Partition syllables into 1-to-1 glyph groups (merging only when an active layer has a
  // multi-syllable indivisible span such as a fused classical transliteration or conjunct)
  let groups: Array<{ start: number; end: number }> = Array.from({ length: n }, (_, i) => ({
    start: i,
    end: i,
  }));

  const mergeRange = (startPos: number, endPos: number) => {
    if (startPos >= endPos || groups.length <= 1) return;
    const firstG = groups.findIndex((g) => g.end >= startPos);
    const lastG = groups.findIndex((g) => g.end >= endPos);
    if (firstG === -1 || lastG === -1 || firstG >= lastG) return;
    const merged = { start: groups[firstG].start, end: groups[lastG].end };
    groups = [...groups.slice(0, firstG), merged, ...groups.slice(lastG + 1)];
  };

  for (const layerId of layersToAlign) {
    const spans = spansByLayer.get(layerId) || [];
    for (const sp of spans) {
      if (sp.startPos < sp.endPos) {
        mergeRange(sp.startPos, sp.endPos);
      }
    }
  }

  const wordGlossMap = hierarchy.meaningOnHover
    ? buildWordGlossLookup(verse, display, plan)
    : new Map<number, ResolvedWordGlossEntry>();

  const atoms: UnifiedGlyphAtom[] = [];
  for (let gIdx = 0; gIdx < groups.length; gIdx++) {
    const g = groups[gIdx];
    const firstSyl = syls[g.start];
    const lastSyl = syls[g.end];
    const prevGroupLastSyl = gIdx > 0 ? syls[groups[gIdx - 1].end] : null;
    const nextGroupFirstSyl = gIdx + 1 < groups.length ? syls[groups[gIdx + 1].start] : null;

    const textByLayer: Partial<Record<TheaterAlignedLayerId, string>> = {};
    for (const layerId of layersToAlign) {
      const spans = spansByLayer.get(layerId) || [];
      const inGroup = spans.filter((sp) => sp.startPos >= g.start && sp.startPos <= g.end);
      let joined = '';
      for (let i = 0; i < inGroup.length; i++) {
        const sp = inGroup[i];
        if (i > 0) {
          const prevSp = inGroup[i - 1];
          const wordChanged = syls[prevSp.endPos]?.wordIndex !== syls[sp.startPos]?.wordIndex;
          if (wordChanged && (layerId === 'iast' || layerId === 'phonetic')) {
            joined += ' ';
          }
        }
        joined += sp.text;
      }
      const trimmed = layerId === 'phonetic' ? coalesceSubscriptRuns(joined.trim()) : joined.trim();
      if (trimmed) {
        textByLayer[layerId] = trimmed;
      }
    }

    let iastJoined = '';
    if (alignedIastSpansForSpeak) {
      const speakInGroup = alignedIastSpansForSpeak.filter(
        (sp) => sp.startPos >= g.start && sp.startPos <= g.end
      );
      for (let i = 0; i < speakInGroup.length; i++) {
        const sp = speakInGroup[i];
        if (i > 0) {
          const prevSp = speakInGroup[i - 1];
          if (syls[prevSp.endPos]?.wordIndex !== syls[sp.startPos]?.wordIndex) {
            iastJoined += ' ';
          }
        }
        iastJoined += sp.text;
      }
      iastJoined = iastJoined.trim();
    }
    if (!iastJoined) {
      iastJoined = syls
        .slice(g.start, g.end + 1)
        .map((s) => s.iast)
        .join('');
    }

    const wordIdx = typeof firstSyl.wordIndex === 'number' ? firstSyl.wordIndex : 0;
    const needsWordGapBefore = Boolean(
      prevGroupLastSyl &&
        firstSyl.wordIndex !== prevGroupLastSyl.wordIndex &&
        !firstSyl.hyphenBefore
    );
    const hyphenBefore = Boolean(prevGroupLastSyl && firstSyl.hyphenBefore);
    const hyphenAfter = Boolean(nextGroupFirstSyl && nextGroupFirstSyl.hyphenBefore);

    // Resolve word/syllable hover gloss when meaning is enabled
    let meaningGloss: string | undefined;
    let meaningWordIast: string | undefined;
    let meaningGrammar: string | undefined;
    let meaningRange: { firstSylIndex: number; lastSylIndex: number } | undefined;

    if (hierarchy.meaningOnHover) {
      const exactMeaningTok = plan.meaningTokens.find(
        (tok) =>
          tok.kind === 'token' &&
          tok.text.trim().length > 0 &&
          tok.firstSylIndex <= lastSyl.index &&
          tok.lastSylIndex >= firstSyl.index
      );
      const wordEntry = wordGlossMap.get(wordIdx);
      if (exactMeaningTok) {
        meaningGloss = exactMeaningTok.text.trim();
        meaningWordIast = exactMeaningTok.iastToSpeak?.trim() || wordEntry?.wordIast || iastJoined;
        meaningGrammar = wordEntry?.grammar;
        meaningRange = {
          firstSylIndex: exactMeaningTok.firstSylIndex,
          lastSylIndex: exactMeaningTok.lastSylIndex,
        };
      } else if (wordEntry) {
        meaningGloss = wordEntry.meaningZh;
        meaningWordIast = wordEntry.wordIast;
        meaningGrammar = wordEntry.grammar;
        meaningRange = {
          firstSylIndex: wordEntry.firstSylIndex,
          lastSylIndex: wordEntry.lastSylIndex,
        };
      } else if (fallbackLineMeaning) {
        meaningGloss = fallbackLineMeaning;
        meaningWordIast = iastJoined;
        meaningRange = {
          firstSylIndex: firstSyl.index,
          lastSylIndex: lastSyl.index,
        };
      }
    }

    atoms.push({
      key: `${verse.id}-ua-${firstSyl.index}-${gIdx}`,
      atomIndex: gIdx,
      firstSylIndex: firstSyl.index,
      lastSylIndex: lastSyl.index,
      primarySyllable: firstSyl,
      wordIndex: wordIdx,
      needsWordGapBefore,
      hyphenBefore,
      hyphenAfter,
      dandaBefore: firstSyl.dandaBefore,
      dandaAfter: lastSyl.dandaAfter,
      textByLayer,
      iastToSpeak: iastJoined,
      meaningGloss,
      meaningWordIast,
      meaningGrammar,
      meaningRange,
    });
  }

  return {
    hierarchy,
    atoms,
    hasSyllableAlignment: atoms.length > 0,
    fallbackLineMeaning,
  };
}

/**
 * Counts non-gloss Han characters in a Classical Chinese clause or segment using Buddhist G2P
 * so gloss annotations like `(二合)` are excluded identically between display and TTS.
 */
export function countNonGlossHanChars(text: string, isMantraContext = false): number {
  const trimmed = (text || '').trim();
  if (!trimmed) return 0;
  const tokens = analyzeBuddhistChineseG2p(
    trimmed,
    isMantraContext ? { isMantraContext: true } : undefined
  ).tokens;
  let count = 0;
  for (let i = 0; i < tokens.length; i++) {
    if (tokens[i].isHan && !tokens[i].isGloss) count++;
  }
  return count;
}

/**
 * Maps a 0-based `g2p.tokens` index emitted by `hanSutraAudioEngine` onto the 0-based ordinal
 * among non-gloss Han characters in `fullClassicalText`.
 */
export function resolveHanActiveOrdinal(
  fullClassicalText: string,
  hanActiveCharIndex: number | null,
  isMantraContext = false
): { ordinal: number; totalHan: number } | null {
  if (hanActiveCharIndex === null || hanActiveCharIndex < 0) return null;
  const trimmed = (fullClassicalText || '').trim();
  if (!trimmed) return null;
  const tokens = analyzeBuddhistChineseG2p(
    trimmed,
    isMantraContext ? { isMantraContext: true } : undefined
  ).tokens;
  let totalHan = 0;
  let ordinalAtOrBefore = -1;
  for (let i = 0; i < tokens.length; i++) {
    if (tokens[i].isHan && !tokens[i].isGloss) {
      if (i <= hanActiveCharIndex) {
        ordinalAtOrBefore = totalHan;
      }
      totalHan++;
    }
  }
  if (totalHan === 0) return null;
  const ordinal =
    ordinalAtOrBefore < 0 ? 0 : Math.min(totalHan - 1, Math.max(0, ordinalAtOrBefore));
  return { ordinal, totalHan };
}

function extractNonGlossHanString(text: string, isMantraContext = false): string {
  const trimmed = (text || '').trim();
  if (!trimmed) return '';
  const tokens = analyzeBuddhistChineseG2p(
    trimmed,
    isMantraContext ? { isMantraContext: true } : undefined
  ).tokens;
  let out = '';
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    if (t.isHan && !t.isGloss) out += t.char;
  }
  return out;
}

/**
 * Maps a live `hanSutraAudioEngine` token index (`g2p.tokens`) onto the matching unified-atom
 * `firstSylIndex` so multi-script mantras in 古汉字-primary mode highlight character-by-character.
 */
export function mapHanCharIndexToUnifiedSyllableIndex(params: {
  fullClassicalText: string;
  hanActiveCharIndex: number | null;
  atoms: readonly UnifiedGlyphAtom[];
  segmentHanOffset?: number;
  segmentClassicalText?: string;
  segmentIdx?: number;
  segmentCount?: number;
  isMantraContext?: boolean;
}): number | null {
  const {
    fullClassicalText,
    hanActiveCharIndex,
    atoms,
    segmentHanOffset,
    segmentClassicalText,
    segmentIdx,
    segmentCount,
    isMantraContext = false,
  } = params;
  if (atoms.length === 0) return null;
  const ordInfo = resolveHanActiveOrdinal(fullClassicalText, hanActiveCharIndex, isMantraContext);
  if (!ordInfo) return null;
  const { ordinal, totalHan } = ordInfo;

  let segStartOrd = 0;
  if (typeof segmentHanOffset === 'number' && segmentHanOffset >= 0) {
    segStartOrd = segmentHanOffset;
  } else if (
    segmentCount &&
    segmentCount > 1 &&
    segmentIdx &&
    segmentIdx > 0 &&
    segmentClassicalText
  ) {
    const fullHanStr = extractNonGlossHanString(fullClassicalText, isMantraContext);
    const segHanStr = extractNonGlossHanString(segmentClassicalText, isMantraContext);
    if (segHanStr) {
      const approxStart = Math.max(
        0,
        Math.min(
          Math.max(0, fullHanStr.length - segHanStr.length),
          Math.floor((segmentIdx / segmentCount) * totalHan) - 2
        )
      );
      const found = fullHanStr.indexOf(segHanStr, approxStart);
      if (found >= 0) {
        segStartOrd = found;
      } else {
        const fallbackFound = fullHanStr.indexOf(segHanStr);
        segStartOrd =
          fallbackFound >= 0 ? fallbackFound : Math.floor((segmentIdx / segmentCount) * totalHan);
      }
    } else {
      segStartOrd = Math.floor((segmentIdx / segmentCount) * totalHan);
    }
  }

  const atomHanCounts = atoms.map((a) =>
    countNonGlossHanChars(a.textByLayer.classical || '', isMantraContext)
  );
  let segAtomTotal = 0;
  for (let i = 0; i < atomHanCounts.length; i++) {
    segAtomTotal += atomHanCounts[i];
  }

  if (ordinal < segStartOrd) return 0;

  const segSpan =
    segAtomTotal > 0
      ? segAtomTotal
      : Math.max(1, countNonGlossHanChars(segmentClassicalText || '', isMantraContext));
  if (ordinal >= segStartOrd + segSpan) {
    return atoms[atoms.length - 1].lastSylIndex + 1;
  }

  const localOrd = ordinal - segStartOrd;
  if (segAtomTotal > 0) {
    let cursor = 0;
    for (let i = 0; i < atoms.length; i++) {
      const cnt = atomHanCounts[i];
      if (cnt <= 0) continue;
      if (localOrd < cursor + cnt) {
        return atoms[i].firstSylIndex;
      }
      cursor += cnt;
    }
    return atoms[atoms.length - 1].firstSylIndex;
  }

  const propIdx = Math.min(atoms.length - 1, Math.floor((localOrd / segSpan) * atoms.length));
  return atoms[propIdx].firstSylIndex;
}

/**
 * Resolves which display segment index (`0..segments.length-1`) contains the currently spoken
 * Han character ordinal during live `hanSutraAudioEngine` playback.
 */
export function resolveHanSegmentIndexForCharIndex(params: {
  fullClassicalText: string;
  hanActiveCharIndex: number | null;
  segments: readonly { display: { classicalZh: string } }[];
  isMantraContext?: boolean;
}): number {
  const { fullClassicalText, hanActiveCharIndex, segments, isMantraContext = false } = params;
  if (segments.length <= 1) return -1;
  const ordInfo = resolveHanActiveOrdinal(fullClassicalText, hanActiveCharIndex, isMantraContext);
  if (!ordInfo) return -1;
  const { ordinal } = ordInfo;
  let cumulative = 0;
  for (let i = 0; i < segments.length; i++) {
    const segCount = Math.max(
      1,
      countNonGlossHanChars(segments[i].display.classicalZh, isMantraContext)
    );
    cumulative += segCount;
    if (ordinal < cumulative) return i;
  }
  return segments.length - 1;
}
