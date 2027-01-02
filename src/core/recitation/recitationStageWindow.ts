/**
 * src/core/recitation/recitationStageWindow.ts
 *
 * O(1) local multi-script windowing for In-Place Recitation directly inside the
 * native Theater MV stage (`DouyinMantraTheater`):
 * - Keeps ALL 6 parallel/interlinear script layers (`悉昙`, `拼读`, `IAST`, `古汉`, `天城`, `释义`)
 *   1-to-1 rainbow-aligned inside the existing stage with ZERO interface switching.
 * - Strictly hides every line AFTER the current focal line (`nextItems` is always empty).
 * - Displays already-passed / recited lines ABOVE in `.is-prev-zone` exactly like normal view.
 * - Dynamically honors `unitsPerLine` (2..24) in BOTH directions:
 *   - Splits long verses into exact `unitsPerLine` aligned multi-script chunks.
 *   - Groups adjacent short verses up to `unitsPerLine` when `unitsPerLine` exceeds a verse.
 *   - Supports `useOriginalVerses` for the default semantic chanting segmentation.
 */

import type { DharaniVerse } from '../../types/kosaTypes';
import { analyzeProsodyLight } from '../sanskrit/prosody';
import { resolveTheaterVerseDisplay } from '../theater/theaterFeed';
import {
  buildCustomSizedTheaterVerseSegments,
  buildSemanticStageWindow,
  type TheaterScriptLayerId,
  type TheaterStageLayerFlags,
  type TheaterStageWindowItem,
  type TheaterVerseSegment,
} from '../theater/theaterInterlinear';
import {
  resolveAksharaAlignedLayerSpans,
  resolveUnifiedLayerHierarchy,
} from '../theater/unifiedGlyphBlocks';
import { coalesceSubscriptRuns } from '../sanskrit/phoneticMapper';
import {
  resolveDevanagariAksharaIastRuby,
  resolveSiddhamAksharaIastRuby,
} from '../sanskrit/translitPlaybackAlign';
import {
  clampRecitationUnits,
  normalizeRecitationMatchKey,
  tokenizeFallbackPhoneticText,
  type RecitationLineCard,
  type RecitationScriptId,
  type RecitationToken,
} from './recitationEngine';
import { analyzeTibetanSyllables } from '../tibetan/tibetanPhonology';
import { isTibetanDominantText } from '../tibetan/tibetanTextCleaner';

export interface UnifiedRecitationTileContent {
  /** 0-based expected block index matching RecitationBankTile.expectedIndex */
  expectedIndex: number;
  /** Primary (center, largest) layer ID */
  primaryLayer: TheaterScriptLayerId;
  /** Primary main text (e.g. Siddhaṃ akṣara) */
  primaryText: string;
  /** Optional small top IAST annotation directly above primary */
  topIast?: string;
  /** Compact small aligned bottom annotations directly beneath primary (classical / phonetic / devanagari) */
  bottomLayers: Array<{
    layerId: TheaterScriptLayerId;
    text: string;
  }>;
}

export interface MultiColumnRecitationCard {
  lineKey: string;
  lineIndex: number;
  verseIdx: number;
  /** 'parallel' = side-by-side multi-column desktop; 'unified' = all enabled layers merged into ONE composite tile per syllable */
  layoutMode?: 'parallel' | 'unified';
  /** Ordered active layer IDs matching the user's currently-enabled script switches */
  activeLayers: TheaterScriptLayerId[];
  /** Per-layer ordered expected tokens extracted directly from the rendered segment */
  tokensByLayer: Partial<Record<TheaterScriptLayerId, RecitationToken[]>>;
  /** Primary script layer used in unified composite tile mode */
  unifiedPrimaryLayer?: TheaterScriptLayerId | null;
  /** Per-syllable composite tile visual specs indexed by expectedIndex (0..M-1) */
  unifiedTiles?: UnifiedRecitationTileContent[];
  /** Canonical expected token list for unified single-row recall */
  unifiedExpectedTokens?: RecitationToken[];
}

export interface RecitationStageCursor {
  verseIdx: number;
  segmentIdx: number;
}

export interface RecitationStageWindowResult {
  /** Only preceding lines (distance < 0) shown ABOVE in `.is-prev-zone` */
  prevItems: TheaterStageWindowItem[];
  /** Current active focal line shown in `.theater-mv-focal-zone` */
  focalItem: TheaterStageWindowItem | null;
  /** All items inside the window (prevItems + focalItem; NEVER any future lines!) */
  items: TheaterStageWindowItem[];
  /** Active group's segments */
  focalSegments: TheaterVerseSegment[];
  clampedSegmentIdx: number;
  /** Exact cursor for the next recitation line (for auto-advance), or null if at end */
  nextCursor: RecitationStageCursor | null;
  /** Exact cursor for the previous recitation line, or null if at start */
  prevCursor: RecitationStageCursor | null;
  /** Exact 1-based line number & total line count across the mantra */
  currentLineNumber: number;
  totalLineCount: number;
}

interface VerseGroupPlan {
  startVerseIdx: number;
  endVerseIdx: number;
  estimatedUnits: number;
  estimatedSegments: number;
}

const PURE_PUNCT_OR_SPACE_RE =
  /^[\s\p{P}⋯⋮─═~～|`^°○●◎■□◆◇★☆※▲△▼▽\u200B-\u200D\uFEFF]+$/u;

const SIDDHAM_AKSHARA_RE =
  /[\u{11580}-\u{115B5}](?:\u{115BF}[\u{1158E}-\u{115B5}])*[\u{115B8}-\u{115C0}]*/gu;

const DEVANAGARI_AKSHARA_RE =
  /[\u0904-\u0939\u0958-\u0961](?:\u094D[\u0915-\u0939\u0958-\u095F])*[\u093A-\u094F\u0951-\u0957\u0901-\u0903]*/g;

function isMeaningfulGlyph(text: string): boolean {
  const trimmed = (text || '').trim();
  return trimmed.length > 0 && !PURE_PUNCT_OR_SPACE_RE.test(trimmed);
}

const ALIGNED_MULTICOL_LAYERS: readonly TheaterScriptLayerId[] = [
  'siddham',
  'phonetic',
  'iast',
  'classical',
  'devanagari',
] as const;

interface PositionedLayerSpan {
  text: string;
  startPos: number;
  endPos: number;
  iastToSpeak?: string;
}

/**
 * Extracts positioned spans aligned onto `segment.plan.enrichedSyllables` (`0..N-1`)
 * for any of the 5 phonetically aligned script layers.
 */
function extractPositionedSpansForAlignedLayer(
  segment: TheaterVerseSegment,
  layerId: TheaterScriptLayerId,
  sylPosByIndex: ReadonlyMap<number, number>
): PositionedLayerSpan[] {
  const syls = segment.plan.enrichedSyllables;
  const n = syls.length;
  if (n === 0) return [];

  const clampPos = (sylIdx: number): number => {
    const exact = sylPosByIndex.get(sylIdx);
    if (exact !== undefined) return exact;
    const firstIdx = syls[0].index;
    const lastIdx = syls[n - 1].index;
    if (sylIdx <= firstIdx) return 0;
    if (sylIdx >= lastIdx) return n - 1;
    // Nearest syllable position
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
    const out: PositionedLayerSpan[] = [];
    for (let i = 0; i < n; i++) {
      const text = (syls[i].iast || '').trim();
      if (isMeaningfulGlyph(text)) {
        out.push({ text, startPos: i, endPos: i, iastToSpeak: text });
      }
    }
    return out;
  }

  if (layerId === 'phonetic') {
    if (segment.plan.canUseInlineModernSyllables) {
      const out: PositionedLayerSpan[] = [];
      for (let i = 0; i < n; i++) {
        const cleaned = (syls[i].modernZh || '').replace(/\([^)]*\)/g, '').trim();
        if (isMeaningfulGlyph(cleaned)) {
          out.push({ text: cleaned, startPos: i, endPos: i, iastToSpeak: syls[i].iast });
        }
      }
      if (out.length > 0) return out;
    }
    const fallbackToks = segment.plan.units
      .flatMap((u) => u.fallbackModernTokens || [])
      .filter((t) => t.kind === 'token' && isMeaningfulGlyph(t.text));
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
    const classicalToks = segment.plan.units
      .flatMap((u) => u.classicalTokens || [])
      .filter((t) => t.kind === 'token' && isMeaningfulGlyph(t.text));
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
    const origToks = segment.plan.units
      .flatMap((u) => u.originalSiddhamTokens || [])
      .filter((t) => t.kind === 'token' && isMeaningfulGlyph(t.text));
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
        };
      });
    }
    const aksharas = segment.plan.units
      .flatMap((u) => u.siddhamAksharaTokens || [])
      .filter((t) => isMeaningfulGlyph(t.siddham));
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
        };
      });
    }
    return [];
  }

  if (layerId === 'devanagari') {
    const aksharas = segment.plan.units
      .flatMap((u) => u.devanagariAksharaTokens || [])
      .filter((t) => isMeaningfulGlyph(t.devanagari));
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
        };
      });
    }
    return [];
  }

  return [];
}

/**
 * Extracts exact draggable memorization tokens directly from a rendered `TheaterVerseSegment`
 * so every column's scrambled drag-and-drop tiles match the syllable-aligned units shown on
 * the multi-column stage (e.g. `sattvebhyaḥ` -> `薩` / `怛吠` / `毗藥`, matching `萨` / `₍特₎威` / `₍比₎呀₍赫₎`).
 */
export function extractRecitationTokensFromSegment(
  segment: TheaterVerseSegment,
  layerId: TheaterScriptLayerId
): RecitationToken[] {
  const verseNumber =
    typeof segment.verse.index === 'number' && segment.verse.index > 0
      ? segment.verse.index
      : segment.verseIdx + 1;
  const out: RecitationToken[] = [];

  const pushToken = (rawText: string, iastToSpeak?: string) => {
    const text = (rawText || '').trim();
    if (!isMeaningfulGlyph(text)) return;
    out.push({
      id: `${segment.key}-${layerId}-${out.length}`,
      text,
      matchKey: normalizeRecitationMatchKey(text),
      verseIdx: segment.verseIdx,
      verseNumber,
      iastToSpeak: iastToSpeak?.trim() || undefined,
    });
  };

  if (layerId === 'classical') {
    // Prefer prosody-aligned classical transliteration tokens (e.g. `薩`, `怛吠`, `毗藥`)
    const alignedClassical = segment.plan.units
      .flatMap((u) => u.classicalTokens || [])
      .filter((t) => t.kind === 'token' && isMeaningfulGlyph(t.text));
    if (alignedClassical.length > 0) {
      for (const tok of alignedClassical) {
        pushToken(tok.text, tok.iastToSpeak);
      }
      if (out.length > 0) return out;
    }
    for (const ch of Array.from(segment.display.classicalZh || '')) {
      if (isMeaningfulGlyph(ch)) pushToken(ch);
    }
    return out;
  }

  if (layerId === 'meaning') {
    const alignedMeaning = (segment.plan.meaningTokens || []).filter(
      (t) => t.kind === 'token' && isMeaningfulGlyph(t.text)
    );
    if (alignedMeaning.length > 0) {
      for (const tok of alignedMeaning) {
        pushToken(tok.text, tok.iastToSpeak);
      }
      if (out.length > 0) return out;
    }
    const rawMeaning = (segment.display.meaningZh || '').trim();
    if (!rawMeaning) return out;
    const meaningfulChars = Array.from(rawMeaning).filter((ch) => isMeaningfulGlyph(ch));
    if (meaningfulChars.length <= 12) {
      for (const ch of meaningfulChars) pushToken(ch);
      return out;
    }
    const phrases = rawMeaning
      .split(/[\s，,。、；;：:！？!?·•/｜|（）()「」『』]+/)
      .map((p) => p.trim())
      .filter((p) => isMeaningfulGlyph(p));
    if (phrases.length >= 2 && phrases.length <= 10) {
      for (const p of phrases) pushToken(p);
      return out;
    }
    for (let i = 0; i < meaningfulChars.length; i += 2) {
      pushToken(meaningfulChars.slice(i, i + 2).join(''));
    }
    return out;
  }

  if (layerId === 'phonetic') {
    if (segment.plan.canUseInlineModernSyllables && segment.plan.enrichedSyllables.length > 0) {
      for (const syl of segment.plan.enrichedSyllables) {
        const cleaned = (syl.modernZh || '').replace(/\([^)]*\)/g, '').trim();
        if (isMeaningfulGlyph(cleaned)) {
          pushToken(cleaned, syl.iast);
        }
      }
      if (out.length > 0) return out;
    }

    const fallbackToks = segment.plan.units.flatMap((u) => u.fallbackModernTokens || []);
    if (fallbackToks.length > 0) {
      for (const tok of fallbackToks) {
        if (tok.kind !== 'token') continue;
        for (const piece of tokenizeFallbackPhoneticText(tok.text)) {
          pushToken(piece, tok.iastToSpeak);
        }
      }
      if (out.length > 0) return out;
    }

    for (const piece of tokenizeFallbackPhoneticText(segment.display.modernPhoneticZh || '')) {
      pushToken(piece);
    }
    return out;
  }

  if (layerId === 'iast') {
    if (segment.plan.enrichedSyllables.length > 0) {
      for (const syl of segment.plan.enrichedSyllables) {
        pushToken(syl.iast, syl.iast);
      }
      if (out.length > 0) return out;
    }
    for (const word of (segment.display.iast || '').split(/\s+/)) {
      const clean = word.replace(/^[,.;:!?'"()|]+|[,.;:!?'"()|]+$/g, '');
      if (isMeaningfulGlyph(clean)) pushToken(clean, clean);
    }
    return out;
  }

  if (layerId === 'siddham') {
    const origToks = segment.plan.units.flatMap((u) => u.originalSiddhamTokens || []);
    if (origToks.length > 0) {
      for (const tok of origToks) {
        if (tok.kind === 'token' && isMeaningfulGlyph(tok.text)) {
          pushToken(
            tok.text,
            tok.aksharaIast || resolveSiddhamAksharaIastRuby(tok.text, tok.iastToSpeak) || tok.iastToSpeak
          );
        }
      }
      if (out.length > 0) return out;
    }
    const aksharas = segment.plan.units.flatMap((u) => u.siddhamAksharaTokens || []);
    if (aksharas.length > 0) {
      for (const tok of aksharas) {
        if (isMeaningfulGlyph(tok.siddham)) {
          pushToken(
            tok.siddham,
            tok.aksharaIast || resolveSiddhamAksharaIastRuby(tok.siddham, tok.iast) || tok.iast
          );
        }
      }
      if (out.length > 0) return out;
    }
    const matched = (segment.display.siddham || '').match(SIDDHAM_AKSHARA_RE);
    if (matched && matched.length > 0) {
      for (const ak of matched) pushToken(ak, resolveSiddhamAksharaIastRuby(ak));
      return out;
    }
    for (const ch of Array.from(segment.display.siddham || '')) {
      if (isMeaningfulGlyph(ch)) pushToken(ch);
    }
    return out;
  }

  if (layerId === 'devanagari') {
    const aksharas = segment.plan.units.flatMap((u) => u.devanagariAksharaTokens || []);
    if (aksharas.length > 0) {
      for (const tok of aksharas) {
        if (isMeaningfulGlyph(tok.devanagari)) {
          pushToken(
            tok.devanagari,
            tok.aksharaIast ||
              resolveDevanagariAksharaIastRuby(tok.devanagari, tok.iast) ||
              tok.iast
          );
        }
      }
      if (out.length > 0) return out;
    }
    const matched = (segment.display.devanagari || '').match(DEVANAGARI_AKSHARA_RE);
    if (matched && matched.length > 0) {
      for (const ak of matched) pushToken(ak, resolveDevanagariAksharaIastRuby(ak));
      return out;
    }
    for (const ch of Array.from(segment.display.devanagari || '')) {
      if (isMeaningfulGlyph(ch)) pushToken(ch);
    }
    return out;
  }

  return out;
}

export function buildRecitationLineCardFromSegment(
  segment: TheaterVerseSegment,
  scriptId: RecitationScriptId,
  lineIndex: number
): RecitationLineCard {
  const tokens = extractRecitationTokensFromSegment(segment, scriptId);
  const verseNumber =
    typeof segment.verse.index === 'number' && segment.verse.index > 0
      ? segment.verse.index
      : segment.verseIdx + 1;
  return {
    lineIndex,
    tokens,
    verseNumbers: [verseNumber],
    verseIdx: segment.verseIdx,
    startTokenOffset: 0,
  };
}

/**
 * Builds a synchronized multi-column recitation card containing tokens for EVERY
 * script layer switch currently enabled by the user.
 *
 * Guarantees strict 1-to-1 block correspondence across all active aligned script layers
 * (`悉昙` / `拼读` / `IAST` / `古汉` / `天城`): every active non-empty aligned column has
 * the EXACT same block count `M`, and block `j` in every column corresponds to the exact
 * same akṣara / syllable group `G_j` (e.g. `sattvebhyaḥ` -> 3 blocks across every column:
 * `萨`/`₍特₎威`/`₍比₎呀₍赫₎` <-> `薩`/`怛吠`/`毗藥` <-> `sa`/`ttve`/`bhyaḥ` <-> `𑖭`/`𑖝𑖿𑖝𑖿𑖪𑖸`/`𑖥𑖿𑖧𑖾`).
 */
export function buildMultiColumnRecitationCard(
  segment: TheaterVerseSegment,
  activeLayers: readonly TheaterScriptLayerId[],
  lineIndex: number,
  opts?: { layoutMode?: 'parallel' | 'unified' }
): MultiColumnRecitationCard {
  const verseNumber =
    typeof segment.verse.index === 'number' && segment.verse.index > 0
      ? segment.verse.index
      : segment.verseIdx + 1;
  const tokensByLayer: Partial<Record<TheaterScriptLayerId, RecitationToken[]>> = {};

  const syls = segment.plan.enrichedSyllables;
  const n = syls.length;

  if (n > 0) {
    const sylPosByIndex = new Map<number, number>();
    for (let i = 0; i < n; i++) {
      sylPosByIndex.set(syls[i].index, i);
    }

    const spansByLayer = new Map<TheaterScriptLayerId, PositionedLayerSpan[]>();
    const availableAlignedWithSpans: TheaterScriptLayerId[] = [];
    for (const layerId of ALIGNED_MULTICOL_LAYERS) {
      const spans = extractPositionedSpansForAlignedLayer(segment, layerId, sylPosByIndex);
      if (spans.length > 0) {
        spansByLayer.set(layerId, spans);
        availableAlignedWithSpans.push(layerId);
      }
    }

    // Whenever Siddhaṃ or Devanāgarī is active, align IAST and inline Modern Mandarin
    // phonetics to the exact orthographic akṣara spans so Recitation tiles never put
    // prosodic `tyut`/`pan` onto orthographic `𑖝𑖿𑖧𑖲` (`tyu`) / `𑖝𑖿𑖢` (`tpa`).
    const orthographicAnchor: 'siddham' | 'devanagari' | null =
      activeLayers.includes('siddham') && spansByLayer.has('siddham')
        ? 'siddham'
        : activeLayers.includes('devanagari') && spansByLayer.has('devanagari')
          ? 'devanagari'
          : null;
    if (orthographicAnchor) {
      const { iastSpans, phoneticSpans } = resolveAksharaAlignedLayerSpans(
        segment.plan,
        orthographicAnchor,
        sylPosByIndex
      );
      if (iastSpans.length > 0 && spansByLayer.has('iast')) {
        spansByLayer.set('iast', iastSpans);
      }
      if (
        phoneticSpans.length > 0 &&
        spansByLayer.has('phonetic') &&
        segment.plan.canUseInlineModernSyllables
      ) {
        spansByLayer.set('phonetic', phoneticSpans);
      }
    }

    if (availableAlignedWithSpans.length > 0) {
      // Build a stable, switch-invariant contiguous syllable partition [start..end] across all
      // available aligned layers on the segment so toggling any switch ON/OFF mid-recall NEVER
      // alters block counts or wipes progress in other columns.
      let groups: Array<{ start: number; end: number }> = Array.from({ length: n }, (_, i) => ({
        start: i,
        end: i,
      }));

      const mergeRangeIntoSingleGroup = (startPos: number, endPos: number) => {
        if (startPos >= endPos || groups.length <= 1) return;
        const firstG = groups.findIndex((g) => g.end >= startPos);
        const lastG = groups.findIndex((g) => g.end >= endPos);
        if (firstG === -1 || lastG === -1 || firstG >= lastG) return;
        const merged = { start: groups[firstG].start, end: groups[lastG].end };
        groups = [...groups.slice(0, firstG), merged, ...groups.slice(lastG + 1)];
      };

      // Pass A: merge syllable positions covered by any multi-syllable indivisible span (`firstSylIndex < lastSylIndex`)
      for (const layerId of availableAlignedWithSpans) {
        const spans = spansByLayer.get(layerId) || [];
        for (const sp of spans) {
          if (sp.startPos < sp.endPos) {
            mergeRangeIntoSingleGroup(sp.startPos, sp.endPos);
          }
        }
      }

      // Pass B: if any aligned layer leaves a group empty (gap), merge that group with its
      // closest same-word neighbor so EVERY aligned column has exact 1-to-1 block count!
      let guard = 0;
      while (groups.length > 1 && guard < n + 4) {
        guard++;
        let emptyGroupIdx = -1;
        for (let gIdx = 0; gIdx < groups.length; gIdx++) {
          const g = groups[gIdx];
          const hasGap = availableAlignedWithSpans.some((layerId) => {
            const spans = spansByLayer.get(layerId) || [];
            return !spans.some((sp) => sp.startPos >= g.start && sp.startPos <= g.end);
          });
          if (hasGap) {
            emptyGroupIdx = gIdx;
            break;
          }
        }
        if (emptyGroupIdx === -1) break;

        // Prefer merging with adjacent group sharing the same Sanskrit wordIndex
        const g = groups[emptyGroupIdx];
        const prevIdx = emptyGroupIdx - 1;
        const nextIdx = emptyGroupIdx + 1;
        let mergeTarget = prevIdx >= 0 ? prevIdx : nextIdx;
        if (prevIdx >= 0 && nextIdx < groups.length) {
          const sameWordPrev = syls[groups[prevIdx].end]?.wordIndex === syls[g.start]?.wordIndex;
          const sameWordNext = syls[groups[nextIdx].start]?.wordIndex === syls[g.end]?.wordIndex;
          if (!sameWordPrev && sameWordNext) {
            mergeTarget = nextIdx;
          }
        }
        const a = Math.min(emptyGroupIdx, mergeTarget);
        const b = Math.max(emptyGroupIdx, mergeTarget);
        const merged = { start: groups[a].start, end: groups[b].end };
        groups = [...groups.slice(0, a), merged, ...groups.slice(b + 1)];
      }

      // Pass C: emit EXACTLY `groups.length` aligned tokens for each active aligned layer
      const activeSet = new Set<TheaterScriptLayerId>(activeLayers);
      for (const layerId of availableAlignedWithSpans) {
        if (!activeSet.has(layerId)) continue;
        const spans = spansByLayer.get(layerId) || [];
        const layerTokens: RecitationToken[] = [];
        for (let gIdx = 0; gIdx < groups.length; gIdx++) {
          const g = groups[gIdx];
          const inGroup = spans.filter((sp) => sp.startPos >= g.start && sp.startPos <= g.end);
          let joined = '';
          for (let i = 0; i < inGroup.length; i++) {
            const sp = inGroup[i];
            if (i > 0) {
              const prevSp = inGroup[i - 1];
              const wordChanged =
                syls[prevSp.endPos]?.wordIndex !== syls[sp.startPos]?.wordIndex;
              if (wordChanged && (layerId === 'iast' || layerId === 'phonetic')) {
                joined += ' ';
              }
            }
            joined += sp.text;
          }
          const finalText =
            layerId === 'phonetic' ? coalesceSubscriptRuns(joined.trim()) : joined.trim();
          if (isMeaningfulGlyph(finalText)) {
            const iastToSpeak =
              inGroup
                .map((sp) => sp.iastToSpeak)
                .filter(Boolean)
                .join('') || undefined;
            layerTokens.push({
              id: `${segment.key}-${layerId}-${gIdx}`,
              text: finalText,
              matchKey: normalizeRecitationMatchKey(finalText),
              verseIdx: segment.verseIdx,
              verseNumber,
              iastToSpeak,
            });
          }
        }
        tokensByLayer[layerId] = layerTokens;
      }
    }
  }

  // Fill any remaining active layers (e.g. `meaning`, or non-IAST pure Chinese/Tibetan verses)
  const hasTibetanDisplay =
    n === 0 &&
    Boolean(segment.display.tibetan && isTibetanDominantText(segment.display.tibetan));
  if (hasTibetanDisplay) {
    const tibSyls = analyzeTibetanSyllables(segment.display.tibetan || '');
    if (tibSyls.length > 0) {
      for (const layerId of activeLayers) {
        if (tokensByLayer[layerId]) continue;
        if (layerId === 'siddham') {
          tokensByLayer.siddham = tibSyls.map((s, idx) => {
            const text = `${s.leadingMark}${s.tibetan}${s.trailingMark}`.trim();
            return {
              id: `${segment.key}-siddham-${idx}`,
              text,
              matchKey: normalizeRecitationMatchKey(text),
              verseIdx: segment.verseIdx,
              verseNumber,
              iastToSpeak: s.ttsIast,
            };
          });
        } else if (layerId === 'iast') {
          tokensByLayer.iast = tibSyls.map((s, idx) => ({
            id: `${segment.key}-iast-${idx}`,
            text: s.phoneticLatin,
            matchKey: normalizeRecitationMatchKey(s.phoneticLatin),
            verseIdx: segment.verseIdx,
            verseNumber,
            iastToSpeak: s.ttsIast,
          }));
        } else if (layerId === 'phonetic') {
          tokensByLayer.phonetic = tibSyls.map((s, idx) => ({
            id: `${segment.key}-phonetic-${idx}`,
            text: s.phoneticZh,
            matchKey: normalizeRecitationMatchKey(s.phoneticZh),
            verseIdx: segment.verseIdx,
            verseNumber,
            iastToSpeak: s.ttsIast,
          }));
        } else if (layerId === 'devanagari') {
          tokensByLayer.devanagari = tibSyls.map((s, idx) => ({
            id: `${segment.key}-devanagari-${idx}`,
            text: s.wylie,
            matchKey: normalizeRecitationMatchKey(s.wylie),
            verseIdx: segment.verseIdx,
            verseNumber,
            iastToSpeak: s.ttsIast,
          }));
        }
      }
    }
  }
  for (const layerId of activeLayers) {
    if (!tokensByLayer[layerId]) {
      tokensByLayer[layerId] = extractRecitationTokensFromSegment(segment, layerId);
    }
  }

  // Build unified per-syllable composite tiles (Siddhaṃ largest, IAST small above, classical/phonetic small below)
  const nonEmptyActiveLayers = activeLayers.filter(
    (lid) => (tokensByLayer[lid]?.length ?? 0) > 0
  );
  const unifiedHierarchy = resolveUnifiedLayerHierarchy(
    nonEmptyActiveLayers,
    (tokensByLayer.meaning?.length ?? 0) > 0
  );
  const unifiedPrimaryLayer = unifiedHierarchy.primaryLayer;
  const unifiedTiles: UnifiedRecitationTileContent[] = [];
  const unifiedExpectedTokens: RecitationToken[] = [];

  if (unifiedPrimaryLayer) {
    const primaryToks = tokensByLayer[unifiedPrimaryLayer] ?? [];
    const iastToks =
      unifiedHierarchy.topLayer === 'iast' &&
      tokensByLayer.iast?.length === primaryToks.length
        ? tokensByLayer.iast
        : null;

    for (let idx = 0; idx < primaryToks.length; idx++) {
      const pTok = primaryToks[idx];
      const topIast = iastToks?.[idx]?.text?.trim() || undefined;
      const bottomLayers: Array<{ layerId: TheaterScriptLayerId; text: string }> = [];
      for (const bLayer of unifiedHierarchy.bottomLayers) {
        const bToks = tokensByLayer[bLayer];
        if (bToks && bToks.length === primaryToks.length) {
          const bText = (bToks[idx]?.text || '').trim();
          if (bText) {
            bottomLayers.push({ layerId: bLayer, text: bText });
          }
        }
      }

      unifiedTiles.push({
        expectedIndex: idx,
        primaryLayer: unifiedPrimaryLayer,
        primaryText: pTok.text,
        topIast,
        bottomLayers,
      });

      const matchParts = [pTok.matchKey];
      if (topIast) matchParts.push(normalizeRecitationMatchKey(topIast));
      for (const bl of bottomLayers) {
        matchParts.push(normalizeRecitationMatchKey(bl.text));
      }

      unifiedExpectedTokens.push({
        id: `${segment.key}-unified-${idx}`,
        text: pTok.text,
        matchKey: matchParts.join('|'),
        verseIdx: pTok.verseIdx,
        verseNumber: pTok.verseNumber,
        iastToSpeak: topIast || pTok.iastToSpeak,
      });
    }
  }

  return {
    lineKey: segment.key,
    lineIndex,
    verseIdx: segment.verseIdx,
    layoutMode: opts?.layoutMode ?? 'parallel',
    activeLayers: [...activeLayers],
    tokensByLayer,
    unifiedPrimaryLayer,
    unifiedTiles,
    unifiedExpectedTokens,
  };
}

function estimateVerseUnitCount(verse: DharaniVerse): { count: number; hasIast: boolean } {
  const iast = (verse.iast || '').trim();
  if (iast) {
    const syls = analyzeProsodyLight(iast);
    if (syls.length > 0) return { count: syls.length, hasIast: true };
  }
  const tibTts = (verse.tibetanTtsIast || '').trim();
  if (tibTts) {
    const syls = analyzeProsodyLight(tibTts);
    if (syls.length > 0) return { count: syls.length, hasIast: true };
  }
  const classical = (verse.classicalTranslitZh || '').replace(
    /[\s·•・\-—–_.,;:!?'"()（）\[\]【】、。，；：！？｜|/\\]/g,
    ''
  );
  if (classical) {
    return { count: Array.from(classical).length, hasIast: false };
  }
  const disp = resolveTheaterVerseDisplay(verse, false);
  const fallbackText =
    disp.modernPhoneticZh || disp.siddham || disp.devanagari || disp.meaningZh || '';
  const cleaned = fallbackText.replace(/\s+/g, '');
  return { count: Math.max(1, Array.from(cleaned).length), hasIast: false };
}

function mergeConsecutiveVerses(
  verses: readonly DharaniVerse[],
  startIdx: number,
  endIdx: number
): DharaniVerse {
  if (startIdx === endIdx) return verses[startIdx];
  const slice = verses.slice(startIdx, endIdx + 1);
  const first = slice[0];
  const joinSpace = (vals: Array<string | undefined>) =>
    vals
      .map((s) => (s || '').trim())
      .filter(Boolean)
      .join(' ');
  const joinTight = (vals: Array<string | undefined>) =>
    vals
      .map((s) => (s || '').trim())
      .filter(Boolean)
      .join('');
  const joinMeaning = (vals: Array<string | undefined>) =>
    vals
      .map((s) => (s || '').trim())
      .filter(Boolean)
      .join('；');

  // Preserve original Siddhaṃ tokens only if EVERY verse in the merged group carries them
  const allHaveOriginalSiddham = slice.every((v) => Boolean(v.siddhamOriginal?.trim()));
  const allHaveOriginalDeva = slice.every((v) => Boolean(v.devanagariOriginal?.trim()));
  const allHaveClassical = slice.every((v) => Boolean(v.classicalTranslitZh?.trim()));
  const allPureTibetan = slice.every(
    (v) => !(v.iast && v.iast.trim()) && Boolean(v.diplomaticOriginal?.trim())
  );

  return {
    ...first,
    id: `${first.id}__m${startIdx}_${endIdx}`,
    iast: joinSpace(slice.map((v) => v.iast)),
    siddhamOriginal: allHaveOriginalSiddham
      ? joinSpace(slice.map((v) => v.siddhamOriginal))
      : undefined,
    devanagariOriginal: allHaveOriginalDeva
      ? joinSpace(slice.map((v) => v.devanagariOriginal))
      : undefined,
    ...(allPureTibetan
      ? {
          diplomaticOriginal: joinSpace(slice.map((v) => v.diplomaticOriginal)),
          tibetanPhoneticLatin: joinSpace(slice.map((v) => v.tibetanPhoneticLatin)),
          tibetanWylie: joinSpace(slice.map((v) => v.tibetanWylie)),
          tibetanTtsIast: joinSpace(slice.map((v) => v.tibetanTtsIast)),
        }
      : {}),
    classicalTranslitZh: allHaveClassical
      ? joinTight(slice.map((v) => v.classicalTranslitZh))
      : joinSpace(slice.map((v) => v.classicalTranslitZh)),
    // Clear precomputed modernPhoneticZh when merging IAST verses so the phonetic engine
    // aligns 1-to-1 with the combined IAST syllables cleanly!
    modernPhoneticZh: slice.every((v) => Boolean(v.iast?.trim()))
      ? ''
      : joinSpace(slice.map((v) => v.modernPhoneticZh)),
    meaningZh: joinMeaning(slice.map((v) => v.meaningZh)),
    originalSiddhamTokens: undefined,
  };
}

function buildVerseGroupPlans(
  verses: readonly DharaniVerse[],
  targetUnitsPerLine: number
): VerseGroupPlan[] {
  const safeTarget = clampRecitationUnits(targetUnitsPerLine);
  const plans: VerseGroupPlan[] = [];
  const meta = verses.map(estimateVerseUnitCount);
  let i = 0;

  while (i < verses.length) {
    const cur = meta[i];
    if (cur.count >= safeTarget) {
      plans.push({
        startVerseIdx: i,
        endVerseIdx: i,
        estimatedUnits: cur.count,
        estimatedSegments: Math.max(1, Math.ceil(cur.count / safeTarget)),
      });
      i += 1;
      continue;
    }

    // Greedily merge consecutive short verses with compatible IAST presence up to `safeTarget`
    let sum = cur.count;
    let end = i;
    while (
      end + 1 < verses.length &&
      end - i + 1 < 4 &&
      meta[end + 1].hasIast === cur.hasIast &&
      sum + meta[end + 1].count <= safeTarget
    ) {
      end += 1;
      sum += meta[end].count;
    }

    plans.push({
      startVerseIdx: i,
      endVerseIdx: end,
      estimatedUnits: sum,
      estimatedSegments: 1,
    });
    i = end + 1;
  }

  return plans;
}

/**
 * Builds the O(1) In-Place Recitation window for the native Theater stage:
 * - Shows ONLY `prevItems` above (`.is-prev-zone`) and `focalItem` in the center
 * - NEVER shows any lines after the current focal line (`nextItems` strictly absent)
 * - Honors `unitsPerLine` (splitting long verses & merging short verses cleanly across all 6 scripts)
 */
export function buildRecitationStageWindow(params: {
  verses: readonly DharaniVerse[];
  focusVerseIdx: number;
  focusSegmentIdx: number;
  layers: TheaterStageLayerFlags;
  unitsPerLine: number;
  useOriginalVerses: boolean;
  prevCount?: number;
}): RecitationStageWindowResult {
  const {
    verses,
    focusVerseIdx,
    focusSegmentIdx,
    layers,
    unitsPerLine,
    useOriginalVerses,
    prevCount = 2,
  } = params;

  if (verses.length === 0) {
    return {
      prevItems: [],
      focalItem: null,
      items: [],
      focalSegments: [],
      clampedSegmentIdx: 0,
      nextCursor: null,
      prevCursor: null,
      currentLineNumber: 0,
      totalLineCount: 0,
    };
  }

  const safeVerseIdx = Math.max(0, Math.min(verses.length - 1, focusVerseIdx));

  // Mode 1: Original semantic lines (`原句`) — reuses exact native stage segmentation with nextCount = 0
  if (useOriginalVerses) {
    const win = buildSemanticStageWindow({
      verses,
      focusVerseIdx: safeVerseIdx,
      focusSegmentIdx,
      layers,
      prevCount,
      nextCount: 0,
    });
    const prevItems = win.items.filter((it) => it.distance < 0);
    const focalItem = win.items.find((it) => it.distance === 0) ?? null;

    let nextCursor: RecitationStageCursor | null = null;
    if (win.clampedSegmentIdx + 1 < win.focalSegments.length) {
      nextCursor = { verseIdx: safeVerseIdx, segmentIdx: win.clampedSegmentIdx + 1 };
    } else if (safeVerseIdx + 1 < verses.length) {
      nextCursor = { verseIdx: safeVerseIdx + 1, segmentIdx: 0 };
    }

    let prevCursor: RecitationStageCursor | null = null;
    if (win.clampedSegmentIdx > 0) {
      prevCursor = { verseIdx: safeVerseIdx, segmentIdx: win.clampedSegmentIdx - 1 };
    } else if (safeVerseIdx > 0) {
      prevCursor = { verseIdx: safeVerseIdx - 1, segmentIdx: -1 };
    }

    return {
      prevItems,
      focalItem,
      items: [...prevItems, ...(focalItem ? [focalItem] : [])],
      focalSegments: win.focalSegments,
      clampedSegmentIdx: win.clampedSegmentIdx,
      nextCursor,
      prevCursor,
      currentLineNumber: safeVerseIdx + 1,
      totalLineCount: verses.length,
    };
  }

  // Mode 2: Custom `unitsPerLine` (2..24) — exact multi-script slicing + short-verse grouping
  const safeUnits = clampRecitationUnits(unitsPerLine);
  const groups = buildVerseGroupPlans(verses, safeUnits);
  const activeGroupIdx = Math.max(
    0,
    groups.findIndex((g) => safeVerseIdx >= g.startVerseIdx && safeVerseIdx <= g.endVerseIdx)
  );

  const segmentCache = new Map<number, TheaterVerseSegment[]>();
  const getGroupSegments = (gIdx: number): TheaterVerseSegment[] => {
    const cached = segmentCache.get(gIdx);
    if (cached) return cached;
    const g = groups[gIdx];
    if (!g) return [];
    const mergedVerse = mergeConsecutiveVerses(verses, g.startVerseIdx, g.endVerseIdx);
    const disp = resolveTheaterVerseDisplay(mergedVerse, false);
    const segs = buildCustomSizedTheaterVerseSegments({
      verse: mergedVerse,
      verseIdx: g.startVerseIdx,
      display: disp,
      layers,
      targetUnitsPerLine: safeUnits,
    });
    segmentCache.set(gIdx, segs);
    return segs;
  };

  const focalSegments = getGroupSegments(activeGroupIdx);
  if (focalSegments.length === 0) {
    return {
      prevItems: [],
      focalItem: null,
      items: [],
      focalSegments: [],
      clampedSegmentIdx: 0,
      nextCursor: null,
      prevCursor: null,
      currentLineNumber: 1,
      totalLineCount: 1,
    };
  }

  const clampedSegmentIdx =
    focusSegmentIdx < 0
      ? focalSegments.length - 1
      : Math.max(0, Math.min(focalSegments.length - 1, focusSegmentIdx));

  // Collect at most `prevCount` preceding segments for `.is-prev-zone` ABOVE
  const prevReversed: TheaterVerseSegment[] = [];
  for (let s = clampedSegmentIdx - 1; s >= 0 && prevReversed.length < prevCount; s--) {
    prevReversed.push(focalSegments[s]);
  }
  for (
    let gIdx = activeGroupIdx - 1;
    gIdx >= Math.max(0, activeGroupIdx - 3) && prevReversed.length < prevCount;
    gIdx--
  ) {
    const segs = getGroupSegments(gIdx);
    for (let s = segs.length - 1; s >= 0 && prevReversed.length < prevCount; s--) {
      prevReversed.push(segs[s]);
    }
  }
  prevReversed.reverse();

  const prevItems: TheaterStageWindowItem[] = prevReversed.map((seg, idx) => ({
    segment: seg,
    distance: idx - prevReversed.length,
  }));
  const focalItem: TheaterStageWindowItem = {
    segment: focalSegments[clampedSegmentIdx],
    distance: 0,
  };

  let nextCursor: RecitationStageCursor | null = null;
  if (clampedSegmentIdx + 1 < focalSegments.length) {
    nextCursor = {
      verseIdx: groups[activeGroupIdx].startVerseIdx,
      segmentIdx: clampedSegmentIdx + 1,
    };
  } else if (activeGroupIdx + 1 < groups.length) {
    nextCursor = {
      verseIdx: groups[activeGroupIdx + 1].startVerseIdx,
      segmentIdx: 0,
    };
  }

  let prevCursor: RecitationStageCursor | null = null;
  if (clampedSegmentIdx > 0) {
    prevCursor = {
      verseIdx: groups[activeGroupIdx].startVerseIdx,
      segmentIdx: clampedSegmentIdx - 1,
    };
  } else if (activeGroupIdx > 0) {
    prevCursor = {
      verseIdx: groups[activeGroupIdx - 1].startVerseIdx,
      segmentIdx: -1,
    };
  }

  let linesBefore = 0;
  let totalLineCount = 0;
  for (let gIdx = 0; gIdx < groups.length; gIdx++) {
    const segCount =
      gIdx === activeGroupIdx ? focalSegments.length : groups[gIdx].estimatedSegments;
    if (gIdx < activeGroupIdx) {
      linesBefore += segCount;
    }
    totalLineCount += segCount;
  }

  return {
    prevItems,
    focalItem,
    items: [...prevItems, focalItem],
    focalSegments,
    clampedSegmentIdx,
    nextCursor,
    prevCursor,
    currentLineNumber: linesBefore + clampedSegmentIdx + 1,
    totalLineCount: Math.max(1, totalLineCount),
  };
}
