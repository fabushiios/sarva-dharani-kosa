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
  type EnrichedTheaterSyllable,
  type TheaterAlignedLayerId,
  type TheaterInterlinearPlan,
  type TheaterScriptLayerId,
  type TheaterStageLayerFlags,
} from './theaterInterlinear';
import { iastToDevanagari, iastToSiddham } from '../sanskrit/transliterator';

export interface UnifiedLayerHierarchy {
  /** Primary largest center script layer, or null if no layer has content */
  primaryLayer: TheaterScriptLayerId | null;
  /** Optional small top annotation layer directly above primary (`'iast'` when active alongside another script) */
  topLayer: 'iast' | null;
  /** Compact small annotation layers displayed directly beneath each primary glyph in order */
  bottomLayers: TheaterAlignedLayerId[];
  /** True when `meaning` is enabled alongside at least one script layer and should display on hover */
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

export interface UnifiedGlyphLineModel {
  hierarchy: UnifiedLayerHierarchy;
  atoms: UnifiedGlyphAtom[];
  hasSyllableAlignment: boolean;
  /** Whole-line Chinese meaning fallback for hover tooltip when per-word gloss is absent */
  fallbackLineMeaning?: string;
}

const PRIMARY_PRIORITY: readonly TheaterScriptLayerId[] = [
  'siddham',
  'devanagari',
  'classical',
  'phonetic',
  'iast',
  'meaning',
] as const;

const BOTTOM_ANNOTATION_ORDER: readonly TheaterAlignedLayerId[] = [
  'classical',
  'phonetic',
  'devanagari',
] as const;

const PURE_PUNCT_OR_SPACE_RE =
  /^[\s·•・\-—–_.,;:!?'"()（）\[\]【】{}<>《》〈〉「」『』、。，；：！？｜|/\\।॥𑗂𑗃𑗁\u200B-\u200D\uFEFF]+$/;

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
 * Resolves the unified visual hierarchy (Primary center glyph, Top IAST ruby,
 * Bottom small aligned sub-annotations, and Hover-meaning flag) from any set
 * of active layer IDs.
 */
export function resolveUnifiedLayerHierarchy(
  activeLayers: readonly TheaterScriptLayerId[],
  hasMeaningContent = false
): UnifiedLayerHierarchy {
  const activeSet = new Set<TheaterScriptLayerId>(activeLayers);

  let primaryLayer: TheaterScriptLayerId | null = null;
  for (const candidate of PRIMARY_PRIORITY) {
    if (activeSet.has(candidate)) {
      primaryLayer = candidate;
      break;
    }
  }

  const meaningEnabled = activeSet.has('meaning');
  const meaningAsPrimary = primaryLayer === 'meaning';
  const meaningOnHover =
    meaningEnabled && !meaningAsPrimary && (hasMeaningContent || activeSet.has('meaning'));

  if (!primaryLayer || meaningAsPrimary) {
    return {
      primaryLayer,
      topLayer: null,
      bottomLayers: [],
      meaningOnHover: false,
      meaningAsPrimary,
    };
  }

  const topLayer: 'iast' | null =
    activeSet.has('iast') && primaryLayer !== 'iast' ? 'iast' : null;

  const bottomLayers: TheaterAlignedLayerId[] = [];
  for (const candidate of BOTTOM_ANNOTATION_ORDER) {
    if (candidate !== primaryLayer && activeSet.has(candidate)) {
      bottomLayers.push(candidate);
    }
  }

  return {
    primaryLayer,
    topLayer,
    bottomLayers,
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
        return {
          text: t.text.trim(),
          startPos: a,
          endPos: b,
          iastToSpeak: t.iastToSpeak,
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
        return {
          text: t.siddham.trim(),
          startPos: a,
          endPos: b,
          iastToSpeak: t.iast,
        };
      });
    }
    // Fallback per-syllable transliteration
    return syls.map((s, i) => ({
      text: iastToSiddham(s.iast),
      startPos: i,
      endPos: i,
      iastToSpeak: s.iast,
    }));
  }

  if (layerId === 'devanagari') {
    const aksharas = plan.units
      .flatMap((u) => u.devanagariAksharaTokens || [])
      .filter((t) => hasMeaningfulText(t.devanagari));
    if (aksharas.length > 0) {
      return aksharas.map((t) => {
        const a = clampPos(t.sylIndex);
        const b = Math.max(a, clampPos(t.lastSylIndex));
        return {
          text: t.devanagari.trim(),
          startPos: a,
          endPos: b,
          iastToSpeak: t.iast,
        };
      });
    }
    return syls.map((s, i) => ({
      text: iastToDevanagari(s.iast),
      startPos: i,
      endPos: i,
      iastToSpeak: s.iast,
    }));
  }

  return [];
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
}): UnifiedGlyphLineModel {
  const { verse, display, plan, layers } = params;

  const activeLayers: TheaterScriptLayerId[] = [];
  if (layers.showSiddham && display.siddham.trim()) activeLayers.push('siddham');
  if (layers.showModernPhoneticZh && display.modernPhoneticZh.trim()) activeLayers.push('phonetic');
  if (layers.showIast && display.iast.trim()) activeLayers.push('iast');
  if (layers.showClassicalZh && display.classicalZh.trim()) activeLayers.push('classical');
  if (layers.showDevanagari && display.devanagari.trim()) activeLayers.push('devanagari');
  const hasWordGlosses =
    Array.isArray(verse.words) && verse.words.some((w) => Boolean(w?.meaningZh?.trim()));
  const hasMeaningContent = Boolean(display.meaningZh.trim()) || hasWordGlosses;
  if (layers.showMeaningZh && hasMeaningContent) activeLayers.push('meaning');

  const hierarchy = resolveUnifiedLayerHierarchy(activeLayers, hasMeaningContent);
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
    const spans = extractAlignedSpansForLayer(plan, layerId, sylPosByIndex);
    if (spans.length > 0) {
      spansByLayer.set(layerId, spans);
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
      const trimmed = joined.trim();
      if (trimmed) {
        textByLayer[layerId] = trimmed;
      }
    }

    const iastJoined = syls
      .slice(g.start, g.end + 1)
      .map((s) => s.iast)
      .join('');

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
