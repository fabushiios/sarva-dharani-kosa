/**
 * src/core/theater/theaterInterlinear.ts
 *
 * Word/subword-aligned interlinear layout engine for the Douyin Immersive Mantra Theater.
 * Guarantees that whenever >= 2 script layers are active on a verse, wrapped visual lines
 * strictly interleave across distinct script types (e.g. Siddhaṃ -> 拼读 -> IAST -> 古汉 -> 天城)
 * so NO two vertically adjacent visual lines ever share the same script type.
 */

import type { DharaniEntry, DharaniVerse } from '../../types/kosaTypes';
import {
  analyzeSanskritProsody,
  type SyllableAnalysis,
} from '../sanskrit/prosody';
import {
  enrichSyllablesWithPhonetics,
  formatModernPhoneticWithIastOption,
  generateVerseChinesePhonetics,
} from '../sanskrit/phoneticMapperCore';
import {
  alignClassicalTranslitToSyllables,
  alignMeaningToSyllables,
  alignSiddhamAksharasToSyllables,
  alignWhitespaceTokensToSyllables,
  buildDevanagariSyllableTokens,
  buildSiddhamSyllableTokens,
  type AlignedDevanagariSyllableToken,
  type AlignedTranslitToken,
  type AlignedSiddhamSyllableToken,
} from '../sanskrit/translitPlaybackAlign';
import {
  iastToDevanagari,
  iastToSiddham,
} from '../sanskrit/transliterator';
import { resolveVerseFieldOrigin } from '../provenance/fieldProvenanceCore';
import {
  resolveTheaterVerseDisplay,
  type TheaterVerseDisplay,
} from './theaterFeed';

export const THEATER_RAINBOW_PALETTE_SIZE = 16;

/**
 * Deterministic 1-to-1 rainbow color slot (`0..15`) for a 1-based prosodic syllable index.
 * Every Siddhaṃ akṣara, 梵音拼读 syllable, IAST syllable, Classical Chinese glyph, and
 * Devanāgarī akṣara sharing the same syllable index receives the exact same rainbow color.
 * With 16 distinct colors, every character across a full visual line stays uniquely colored.
 */
export function getTheaterRainbowColorIndex(sylIndex: number): number {
  if (!Number.isFinite(sylIndex) || sylIndex <= 0) return 0;
  return (Math.floor(sylIndex) - 1) % THEATER_RAINBOW_PALETTE_SIZE;
}

export interface TheaterStageLayerFlags {
  showSiddham: boolean;
  showModernPhoneticZh: boolean;
  showIast: boolean;
  showClassicalZh: boolean;
  showDevanagari: boolean;
  showMeaningZh: boolean;
}

export type TheaterAlignedLayerId =
  | 'siddham'
  | 'phonetic'
  | 'iast'
  | 'classical'
  | 'devanagari';

export type TheaterScriptLayerId = TheaterAlignedLayerId | 'meaning';

export interface TheaterScriptLayerDef {
  key: keyof TheaterStageLayerFlags;
  id: TheaterScriptLayerId;
  label: string;
}

export const THEATER_SCRIPT_LAYER_DEFS: readonly TheaterScriptLayerDef[] = [
  { key: 'showSiddham', id: 'siddham', label: '悉昙' },
  { key: 'showModernPhoneticZh', id: 'phonetic', label: '拼读' },
  { key: 'showIast', id: 'iast', label: 'IAST' },
  { key: 'showClassicalZh', id: 'classical', label: '古汉' },
  { key: 'showDevanagari', id: 'devanagari', label: '天城' },
  { key: 'showMeaningZh', id: 'meaning', label: '释义' },
] as const;

export const THEATER_ALIGNED_LAYER_IDS: readonly TheaterAlignedLayerId[] = [
  'siddham',
  'phonetic',
  'iast',
  'classical',
  'devanagari',
] as const;

export type EnrichedTheaterSyllable = SyllableAnalysis & { modernZh: string };

export interface TheaterInterlinearUnit {
  id: string;
  /** True when this unit continues immediately from the previous unit within a split/hyphenated word */
  joinedWithPrev: boolean;
  /** True when the next unit continues a hyphenated compound (draws trailing `-` on phonetic & IAST) */
  hyphenAfter: boolean;
  /** True when an overly long unhyphenated compound was split cleanly after this unit */
  splitCompoundAfter: boolean;
  dandaBefore?: '|' | '||';
  dandaAfter?: '|' | '||';
  firstSylIndex: number;
  lastSylIndex: number;
  syllables: EnrichedTheaterSyllable[];
  iastJoined: string;
  siddham: string;
  devanagari: string;
  /** Verbatim db-original Siddhaṃ akṣara tokens (preserving `#SD-*` glyphs like `𑗜`) */
  originalSiddhamTokens?: AlignedTranslitToken[];
  /** 1-to-1 orthographic Siddhaṃ akṣara tokens preserving stacked conjuncts */
  siddhamAksharaTokens?: AlignedSiddhamSyllableToken[];
  /** 1-to-1 orthographic Devanāgarī akṣara tokens preserving stacked conjuncts */
  devanagariAksharaTokens?: AlignedDevanagariSyllableToken[];
  /** Plain fallback text per layer for non-IAST verses (when syllables.length === 0) */
  plainPhonetic?: string;
  plainIast?: string;
  plainClassical?: string;
  fallbackModernTokens?: AlignedTranslitToken[];
  classicalTokens?: AlignedTranslitToken[];
  /** Paired meaning clause when interleaving 1 script layer with meaningZh */
  meaningClause?: string;
}

export interface TheaterInterlinearPlan {
  /** All enriched syllables of the verse (empty for non-IAST verses) */
  enrichedSyllables: EnrichedTheaterSyllable[];
  /** Whether inline syllable-level modernZh matches verse.modernPhoneticZh */
  canUseInlineModernSyllables: boolean;
  /** Ordered list of active non-empty aligned layers for this verse */
  activeAlignedLayers: TheaterAlignedLayerId[];
  /** Ordered list of all active non-empty layers (including meaning) */
  activeAllLayers: TheaterScriptLayerId[];
  /** True when meaningZh is paired directly inside each interlinear unit (e.g. Siddhaṃ + 释义 only) */
  interleaveMeaningInUnits: boolean;
  /** Structurally aligned Chinese meaning gloss tokens (for cross-script hover & live recitation) */
  meaningTokens: AlignedTranslitToken[];
  /** Ordered word/subword/phrase interlinear units */
  units: TheaterInterlinearUnit[];
  /** Visual density hint for adaptive multi-band typography */
  density: 'spacious' | 'medium' | 'compact';
}

export interface TheaterGhostLine {
  layerId: TheaterScriptLayerId;
  text: string;
}

export type TheaterStageLayoutMode = 'parallel' | 'stacked';

export interface TheaterParallelColumnSpec {
  id: TheaterScriptLayerId;
  key: keyof TheaterStageLayerFlags;
  label: string;
  isOn: boolean;
  hasContent: boolean;
  isExpanded: boolean;
  trackCss: string;
}

export interface TheaterParallelColumnsLayout {
  columns: TheaterParallelColumnSpec[];
  /** Only active columns with visible content — rendered side-by-side across 100% stage width */
  expandedColumns: TheaterParallelColumnSpec[];
  /** Disabled layers that DO have content — rendered in a compact top tray so users can re-enable them; unavailable layers are omitted */
  collapsedColumns: TheaterParallelColumnSpec[];
  /** All layers that currently have non-empty content (expanded + collapsed) */
  availableColumns: TheaterParallelColumnSpec[];
  gridTemplateColumns: string;
  expandedCount: number;
  activeCount: number;
}

const PARALLEL_COLUMN_WEIGHTS: Record<TheaterScriptLayerId, number> = {
  siddham: 1.05,
  phonetic: 1.2,
  iast: 1.18,
  classical: 0.92,
  devanagari: 1.05,
  meaning: 1.25,
};

const DEFAULT_MAX_SYLS_PER_UNIT = 5;
const PURE_WHITESPACE_RE = /^\s+$/;
const LEADING_OPEN_PUNCT_RE = /^[\s([{"'「『《〈【（]+$/;

/**
 * Scores how cleanly a Sanskrit subword can be split between `leftLast` and `rightFirst`
 * without breaking Siddhaṃ/Devanāgarī consonant conjunct ligatures.
 */
function scoreLigatureSafeSplit(
  leftLast: EnrichedTheaterSyllable,
  rightFirst: EnrichedTheaterSyllable
): number {
  const codaLen = leftLast.coda?.length ?? 0;
  const modLen = leftLast.modifiers?.length ?? 0;
  const nextOnsetLen = rightFirst.onset?.length ?? 0;

  if (codaLen === 0 && modLen === 0 && nextOnsetLen <= 1) return 10;
  if (codaLen === 0 && nextOnsetLen <= 1) return 8;
  if (codaLen === 0) return 5;
  if (nextOnsetLen <= 1) return 2;
  return 0;
}

/**
 * Splits an oversized unhyphenated Sanskrit subword (> maxSyllables) into balanced
 * chunks (<= maxSyllables) at clean non-conjunct syllable boundaries so no single
 * interlinear column ever wraps internally or overflows narrow screens.
 */
export function splitOversizedSubwordSyllables(
  syls: EnrichedTheaterSyllable[],
  maxSyllables = DEFAULT_MAX_SYLS_PER_UNIT
): EnrichedTheaterSyllable[][] {
  if (syls.length <= maxSyllables) {
    return [syls];
  }

  const chunkCount = Math.ceil(syls.length / maxSyllables);
  const chunks: EnrichedTheaterSyllable[][] = [];
  let cursor = 0;

  for (let c = 0; c < chunkCount; c++) {
    const remainingChunks = chunkCount - c;
    const remainingSyls = syls.length - cursor;
    if (remainingChunks === 1 || remainingSyls <= maxSyllables) {
      chunks.push(syls.slice(cursor));
      break;
    }

    const idealLen = Math.round(remainingSyls / remainingChunks);
    const minLen = Math.max(2, remainingSyls - (remainingChunks - 1) * maxSyllables);
    const maxLen = Math.min(maxSyllables, remainingSyls - (remainingChunks - 1) * 2);

    let bestLen = Math.min(maxLen, Math.max(minLen, idealLen));
    let bestScore = -Infinity;

    for (let len = minLen; len <= maxLen; len++) {
      const splitIdx = cursor + len;
      const ligatureScore = scoreLigatureSafeSplit(syls[splitIdx - 1], syls[splitIdx]);
      const balancePenalty = Math.abs(len - idealLen) * 1.1;
      const totalScore = ligatureScore - balancePenalty;
      if (totalScore > bestScore) {
        bestScore = totalScore;
        bestLen = len;
      }
    }

    chunks.push(syls.slice(cursor, cursor + bestLen));
    cursor += bestLen;
  }

  return chunks;
}

/**
 * Distributes aligned transliteration tokens (`classicalZh` or curated `modernPhoneticZh`)
 * across interlinear units without losing or duplicating any visible character.
 */
function distributeAlignedTokensToUnits(
  tokens: AlignedTranslitToken[],
  units: Array<{ firstSylIndex: number; lastSylIndex: number }>
): AlignedTranslitToken[][] {
  const buckets: AlignedTranslitToken[][] = units.map(() => []);
  if (tokens.length === 0 || units.length === 0) return buckets;

  const findUnitForSyl = (sylIndex: number, minUnit: number): number => {
    for (let u = minUnit; u < units.length; u++) {
      if (sylIndex >= units[u].firstSylIndex && sylIndex <= units[u].lastSylIndex) {
        return u;
      }
    }
    for (let u = minUnit; u < units.length; u++) {
      if (sylIndex <= units[u].lastSylIndex) return u;
    }
    return units.length - 1;
  };

  let lastUnitIdx = 0;

  for (let i = 0; i < tokens.length; i++) {
    const tok = tokens[i];
    if (tok.kind === 'token') {
      const target = findUnitForSyl(tok.firstSylIndex, lastUnitIdx);
      buckets[target].push(tok);
      lastUnitIdx = target;
      continue;
    }

    // Separator handling: omit pure inter-column whitespace, keep punctuation attached cleanly
    if (PURE_WHITESPACE_RE.test(tok.text)) {
      const prevTok = i > 0 ? tokens[i - 1] : null;
      const nextTok = i + 1 < tokens.length ? tokens[i + 1] : null;
      if (
        prevTok?.kind === 'token' &&
        nextTok?.kind === 'token' &&
        findUnitForSyl(nextTok.firstSylIndex, lastUnitIdx) === lastUnitIdx
      ) {
        buckets[lastUnitIdx].push(tok);
      }
      continue;
    }

    if (LEADING_OPEN_PUNCT_RE.test(tok.text)) {
      let nextTokenUnit = lastUnitIdx;
      for (let j = i + 1; j < tokens.length; j++) {
        if (tokens[j].kind === 'token') {
          nextTokenUnit = findUnitForSyl(tokens[j].firstSylIndex, lastUnitIdx);
          break;
        }
      }
      buckets[nextTokenUnit].push(tok);
      continue;
    }

    buckets[lastUnitIdx].push(tok);
  }

  return buckets;
}

/**
 * Splits a Chinese meaning string at top-level clause punctuation (outside parentheses)
 * so word-by-word glosses (e.g. GRETIL sutras) align 1-to-1 with Sanskrit units without
 * ever breaking parenthetical annotations like `（度彼岸、究竟圆满）`.
 */
export function splitMeaningIntoClauses(meaningZh: string, maxCharsPerClause = 22): string[] {
  const trimmed = (meaningZh || '').trim();
  if (!trimmed) return [];

  const topLevelParts: string[] = [];
  let buf = '';
  let parenDepth = 0;

  for (const ch of Array.from(trimmed)) {
    buf += ch;
    if (ch === '（' || ch === '(' || ch === '「' || ch === '『') {
      parenDepth++;
    } else if (ch === '）' || ch === ')' || ch === '」' || ch === '』') {
      parenDepth = Math.max(0, parenDepth - 1);
    } else if (parenDepth === 0 && /[，,；;。！？!?]/u.test(ch)) {
      const piece = buf.trim();
      if (piece) topLevelParts.push(piece);
      buf = '';
    }
  }
  if (buf.trim()) {
    topLevelParts.push(buf.trim());
  }

  const out: string[] = [];
  for (const part of topLevelParts) {
    const chars = Array.from(part);
    if (chars.length <= maxCharsPerClause) {
      out.push(part);
      continue;
    }
    // Only subdivide genuinely long prose clauses (> maxCharsPerClause), preferring boundaries outside parentheses
    const splitPoints: number[] = [];
    let depth = 0;
    for (let i = 0; i < chars.length; i++) {
      const ch = chars[i];
      if (ch === '（' || ch === '(') depth++;
      else if (ch === '）' || ch === ')') depth = Math.max(0, depth - 1);
      else if (depth === 0 && /[、·\s]/u.test(ch) && i >= 6 && i <= chars.length - 4) {
        splitPoints.push(i + 1);
      }
    }
    if (splitPoints.length > 0) {
      const mid = Math.floor(chars.length / 2);
      let best = splitPoints[0];
      for (const sp of splitPoints) {
        if (Math.abs(sp - mid) < Math.abs(best - mid)) best = sp;
      }
      const left = chars.slice(0, best).join('').trim();
      const right = chars.slice(best).join('').trim();
      if (left) out.push(left);
      if (right) out.push(right);
    } else {
      out.push(part);
    }
  }
  return out.length > 0 ? out : [trimmed];
}

function splitPlainTextIntoChunks(text: string, targetCount: number): string[] {
  const trimmed = (text || '').trim();
  if (!trimmed) return Array.from({ length: Math.max(1, targetCount) }, () => '');

  const hasSpaces = /\s+/.test(trimmed);
  const atoms = hasSpaces ? trimmed.split(/\s+/).filter(Boolean) : Array.from(trimmed);
  const count = Math.max(1, Math.min(targetCount, atoms.length));
  const out: string[] = [];
  for (let i = 0; i < count; i++) {
    const start = Math.floor((i * atoms.length) / count);
    const end = Math.floor(((i + 1) * atoms.length) / count);
    const slice = atoms.slice(start, end);
    out.push(hasSpaces ? slice.join(' ') : slice.join(''));
  }
  while (out.length < targetCount) {
    out.push('');
  }
  return out;
}

export function getLayerDisplayText(
  display: TheaterVerseDisplay,
  layerId: TheaterScriptLayerId
): string {
  switch (layerId) {
    case 'siddham':
      return display.siddham;
    case 'phonetic':
      return display.modernPhoneticZh;
    case 'iast':
      return display.iast;
    case 'classical':
      return display.classicalZh;
    case 'devanagari':
      return display.devanagari;
    case 'meaning':
      return display.meaningZh;
  }
}

export interface TheaterLayerCopyResult {
  text: string;
  verseCount: number;
}

/**
 * Builds the complete plain-text content for a specific script layer across ALL verses
 * of a mantra/sūtra entry (for the one-click copy button next to each script switch).
 */
export function buildTheaterLayerFullCopyText(
  entry: DharaniEntry | null | undefined,
  layerId: TheaterScriptLayerId,
  showBracketIast = false
): TheaterLayerCopyResult {
  if (!entry || !Array.isArray(entry.verses) || entry.verses.length === 0) {
    return { text: '', verseCount: 0 };
  }
  const lines: string[] = [];
  for (let i = 0; i < entry.verses.length; i++) {
    const v = entry.verses[i];
    if (!v) continue;
    const display = resolveTheaterVerseDisplay(v, showBracketIast);
    const piece = getLayerDisplayText(display, layerId).trim();
    if (piece) {
      lines.push(piece);
    }
  }
  return {
    text: lines.join('\n'),
    verseCount: lines.length,
  };
}

/**
 * Resolves the enabled non-empty layers for a verse in canonical display order.
 */
export function resolveActiveLayersForDisplay(
  display: TheaterVerseDisplay,
  layers: TheaterStageLayerFlags
): TheaterScriptLayerId[] {
  const out: TheaterScriptLayerId[] = [];
  for (const def of THEATER_SCRIPT_LAYER_DEFS) {
    if (layers[def.key] && getLayerDisplayText(display, def.id).trim()) {
      out.push(def.id);
    }
  }
  return out;
}

/**
 * Resolves up to 2 distinct single-line layers for surrounding MV ghost verses.
 * Always picks the first 2 distinct enabled non-empty layers in canonical order so:
 * - Ghost-to-ghost boundary: line2 !== line1
 * - Ghost-to-focal boundary: line2 !== focalFirstLayer (line1)
 * - Focal-to-ghost boundary: focalLastLayer !== line1 (when >= 2 layers are active)
 */
export function resolveGhostVerseLines(
  display: TheaterVerseDisplay,
  layers: TheaterStageLayerFlags
): TheaterGhostLine[] {
  const active = resolveActiveLayersForDisplay(display, layers);
  return active.slice(0, 2).map((layerId) => ({
    layerId,
    text: getLayerDisplayText(display, layerId),
  }));
}

/**
 * Checks which script layers have non-empty content across the visible MV verse window
 * so parallel column widths stay rock-steady when stepping between adjacent verses.
 */
export function resolveParallelWindowLayerPresence(
  displays: readonly TheaterVerseDisplay[]
): Record<TheaterScriptLayerId, boolean> {
  const presence: Record<TheaterScriptLayerId, boolean> = {
    siddham: false,
    phonetic: false,
    iast: false,
    classical: false,
    devanagari: false,
    meaning: false,
  };
  for (const def of THEATER_SCRIPT_LAYER_DEFS) {
    presence[def.id] = displays.some((d) => getLayerDisplayText(d, def.id).trim().length > 0);
  }
  return presence;
}

/**
 * Builds the synchronized CSS Grid track layout for wide desktop parallel display.
 * Only active layers with visible content occupy column tracks (spanning 100% width with
 * zero blank space for disabled layers); disabled layers that DO have content live in a
 * compact top tray, while layers without content are omitted completely.
 */
export function buildTheaterParallelColumnsLayout(
  layers: TheaterStageLayerFlags,
  presence: Readonly<Record<TheaterScriptLayerId, boolean>>
): TheaterParallelColumnsLayout {
  let activeCount = 0;

  const columns: TheaterParallelColumnSpec[] = THEATER_SCRIPT_LAYER_DEFS.map((def) => {
    const isOn = Boolean(layers[def.key]);
    const hasContent = Boolean(presence[def.id]);
    const isExpanded = isOn && hasContent;
    if (isOn) activeCount++;
    const trackCss = isExpanded ? `minmax(0, ${PARALLEL_COLUMN_WEIGHTS[def.id]}fr)` : '0px';
    return {
      id: def.id,
      key: def.key,
      label: def.label,
      isOn,
      hasContent,
      isExpanded,
      trackCss,
    };
  });

  const expandedColumns = columns.filter((c) => c.isExpanded);
  const collapsedColumns = columns.filter((c) => !c.isExpanded && c.hasContent);
  const availableColumns = columns.filter((c) => c.hasContent);

  return {
    columns,
    expandedColumns,
    collapsedColumns,
    availableColumns,
    gridTemplateColumns: expandedColumns.map((c) => c.trackCss).join(' '),
    expandedCount: expandedColumns.length,
    activeCount,
  };
}

/**
 * Builds the complete aligned interlinear plan for a focal verse.
 */
export function buildTheaterInterlinearPlan(
  verse: DharaniVerse,
  display: TheaterVerseDisplay,
  layers: TheaterStageLayerFlags,
  opts?: { maxSyllablesPerUnit?: number }
): TheaterInterlinearPlan {
  const maxSyls = opts?.maxSyllablesPerUnit ?? DEFAULT_MAX_SYLS_PER_UNIT;
  const activeAllLayers = resolveActiveLayersForDisplay(display, layers);
  const activeAlignedLayers = activeAllLayers.filter(
    (id): id is TheaterAlignedLayerId => id !== 'meaning'
  );
  const meaningCharLen = Array.from((display.meaningZh || '').trim()).length;
  const interleaveMeaningInUnits =
    activeAllLayers.includes('meaning') &&
    meaningCharLen > 0 &&
    (activeAlignedLayers.length === 1 || meaningCharLen > 24);

  const rawSyllables = verse.iast ? analyzeSanskritProsody(verse.iast) : [];
  const enrichedSyllables: EnrichedTheaterSyllable[] =
    rawSyllables.length > 0 ? enrichSyllablesWithPhonetics(rawSyllables) : [];

  let canUseInlineModernSyllables = false;
  if (verse.iast && enrichedSyllables.length > 0) {
    const concrete = (verse.modernPhoneticZh || '').trim();
    if (!concrete) {
      canUseInlineModernSyllables = true;
    } else {
      const normalizedConcrete = formatModernPhoneticWithIastOption(concrete, verse.iast, false)
        .replace(/\s+/g, ' ')
        .trim();
      const autoPlain = generateVerseChinesePhonetics(verse.iast, false)
        .modernPhoneticZh.replace(/\s+/g, ' ')
        .trim();
      canUseInlineModernSyllables = normalizedConcrete === autoPlain;
    }
  }

  let units: TheaterInterlinearUnit[] = [];

  if (enrichedSyllables.length > 0) {
    // 1. Group syllables by subwordIndex (hyphen & whitespace delimited Sanskrit subwords)
    const subwordBuckets: EnrichedTheaterSyllable[][] = [];
    let lastSwKey: number | null = null;
    for (const syl of enrichedSyllables) {
      const swKey = syl.subwordIndex ?? syl.wordIndex ?? syl.index;
      if (lastSwKey !== null && lastSwKey === swKey) {
        subwordBuckets[subwordBuckets.length - 1].push(syl);
      } else {
        lastSwKey = swKey;
        subwordBuckets.push([syl]);
      }
    }

    // 2. Split any oversized unhyphenated compounds (> maxSyls) at ligature-safe boundaries
    const rawUnits: Array<{
      syls: EnrichedTheaterSyllable[];
      joinedWithPrev: boolean;
      splitCompoundAfter: boolean;
      hyphenAfter: boolean;
    }> = [];

    for (let bIdx = 0; bIdx < subwordBuckets.length; bIdx++) {
      const bucket = subwordBuckets[bIdx];
      const nextBucket = bIdx + 1 < subwordBuckets.length ? subwordBuckets[bIdx + 1] : null;
      const hasHyphenToNext = Boolean(nextBucket && nextBucket[0]?.hyphenBefore);
      const hasHyphenFromPrev = Boolean(bucket[0]?.hyphenBefore);

      const pieces = splitOversizedSubwordSyllables(bucket, maxSyls);
      for (let pIdx = 0; pIdx < pieces.length; pIdx++) {
        const isFirstPiece = pIdx === 0;
        const isLastPiece = pIdx === pieces.length - 1;
        rawUnits.push({
          syls: pieces[pIdx],
          joinedWithPrev: !isFirstPiece || hasHyphenFromPrev,
          splitCompoundAfter: !isLastPiece,
          hyphenAfter: isLastPiece && hasHyphenToNext,
        });
      }
    }

    // 3. Build aligned units + distribute Siddhaṃ akṣaras, Classical Chinese & fallback Modern Phonetic tokens
    const unitRanges = rawUnits.map((u) => ({
      firstSylIndex: u.syls[0].index,
      lastSylIndex: u.syls[u.syls.length - 1].index,
    }));

    const siddhamOrigin = resolveVerseFieldOrigin(verse, 'siddham');
    const hasOriginalSiddham =
      Boolean(verse.siddhamOriginal?.trim()) &&
      Boolean(display.siddham.trim()) &&
      (siddhamOrigin === 'db-original' || siddhamOrigin === 'mixed');

    const originalSiddhamAligned = hasOriginalSiddham
      ? alignSiddhamAksharasToSyllables(display.siddham, rawSyllables)
      : [];
    const originalSiddhamByUnit =
      originalSiddhamAligned.length > 0
        ? distributeAlignedTokensToUnits(originalSiddhamAligned, unitRanges)
        : null;

    const siddhamAksharaAll = !hasOriginalSiddham
      ? buildSiddhamSyllableTokens(enrichedSyllables)
      : [];
    const siddhamAksharaByUnit: AlignedSiddhamSyllableToken[][] | null =
      siddhamAksharaAll.length > 0 ? unitRanges.map(() => []) : null;
    if (siddhamAksharaByUnit) {
      let uCursor = 0;
      for (const tok of siddhamAksharaAll) {
        while (
          uCursor + 1 < unitRanges.length &&
          tok.sylIndex > unitRanges[uCursor].lastSylIndex
        ) {
          uCursor++;
        }
        siddhamAksharaByUnit[uCursor].push(tok);
      }
    }

    const devanagariAksharaAll =
      layers.showDevanagari && display.devanagari.trim()
        ? buildDevanagariSyllableTokens(enrichedSyllables, display.devanagari)
        : [];
    const devanagariAksharaByUnit: AlignedDevanagariSyllableToken[][] | null =
      devanagariAksharaAll.length > 0 ? unitRanges.map(() => []) : null;
    if (devanagariAksharaByUnit) {
      let uCursor = 0;
      for (const tok of devanagariAksharaAll) {
        while (
          uCursor + 1 < unitRanges.length &&
          tok.sylIndex > unitRanges[uCursor].lastSylIndex
        ) {
          uCursor++;
        }
        devanagariAksharaByUnit[uCursor].push(tok);
      }
    }

    const fallbackModernAligned =
      !canUseInlineModernSyllables && display.modernPhoneticZh
        ? alignWhitespaceTokensToSyllables(display.modernPhoneticZh, rawSyllables)
        : [];
    const fallbackModernByUnit =
      fallbackModernAligned.length > 0
        ? distributeAlignedTokensToUnits(fallbackModernAligned, unitRanges)
        : null;

    const classicalAligned = display.classicalZh
      ? alignClassicalTranslitToSyllables(display.classicalZh, rawSyllables)
      : [];
    const classicalByUnit =
      classicalAligned.length > 0
        ? distributeAlignedTokensToUnits(classicalAligned, unitRanges)
        : null;

    units = rawUnits.map((u, idx) => {
      const iastJoined = u.syls.map((s) => s.iast).join('');
      const first = u.syls[0];
      const last = u.syls[u.syls.length - 1];
      const origSid = originalSiddhamByUnit ? originalSiddhamByUnit[idx] : undefined;
      const origSidText = origSid && origSid.length > 0 ? origSid.map((t) => t.text).join('') : '';
      return {
        id: `${verse.id}-il-${idx}`,
        joinedWithPrev: u.joinedWithPrev,
        hyphenAfter: u.hyphenAfter,
        splitCompoundAfter: u.splitCompoundAfter,
        dandaBefore: first.dandaBefore,
        dandaAfter: last.dandaAfter,
        firstSylIndex: first.index,
        lastSylIndex: last.index,
        syllables: u.syls,
        iastJoined,
        siddham: origSidText || iastToSiddham(iastJoined),
        devanagari: iastToDevanagari(iastJoined),
        originalSiddhamTokens: origSid,
        siddhamAksharaTokens: siddhamAksharaByUnit ? siddhamAksharaByUnit[idx] : undefined,
        devanagariAksharaTokens: devanagariAksharaByUnit ? devanagariAksharaByUnit[idx] : undefined,
        fallbackModernTokens: fallbackModernByUnit ? fallbackModernByUnit[idx] : undefined,
        classicalTokens: classicalByUnit ? classicalByUnit[idx] : undefined,
      };
    });

    // Pair meaningZh clauses across units when meaningZh is interleaved
    if (interleaveMeaningInUnits && units.length > 0) {
      const clauses = splitMeaningIntoClauses(display.meaningZh, 22);
      if (clauses.length === units.length) {
        for (let uIdx = 0; uIdx < units.length; uIdx++) {
          units[uIdx].meaningClause = clauses[uIdx].replace(/[，,]\s*$/, '');
        }
      } else if (clauses.length > units.length) {
        for (let uIdx = 0; uIdx < units.length; uIdx++) {
          const cStart = Math.floor((uIdx * clauses.length) / units.length);
          const cEnd = Math.floor(((uIdx + 1) * clauses.length) / units.length);
          units[uIdx].meaningClause = clauses.slice(cStart, Math.max(cStart + 1, cEnd)).join('');
        }
      } else {
        const grouped: TheaterInterlinearUnit[] = [];
        for (let uIdx = 0; uIdx < units.length; uIdx++) {
          const clauseIdx = Math.min(
            clauses.length - 1,
            Math.floor((uIdx * clauses.length) / units.length)
          );
          const unit = units[uIdx];
          const prev = grouped[grouped.length - 1];
          const prevClauseIdx = prev
            ? Math.min(clauses.length - 1, Math.floor(((uIdx - 1) * clauses.length) / units.length))
            : -1;
          if (
            prev &&
            prevClauseIdx === clauseIdx &&
            prev.syllables.length + unit.syllables.length <= maxSyls + 1
          ) {
            prev.syllables = [...prev.syllables, ...unit.syllables];
            prev.lastSylIndex = unit.lastSylIndex;
            prev.iastJoined = `${prev.iastJoined} ${unit.iastJoined}`.trim();
            prev.siddham = `${prev.siddham} ${unit.siddham}`.trim();
            prev.devanagari = `${prev.devanagari} ${unit.devanagari}`.trim();
            prev.hyphenAfter = unit.hyphenAfter;
            prev.splitCompoundAfter = unit.splitCompoundAfter;
            if (unit.dandaAfter) prev.dandaAfter = unit.dandaAfter;
            if (unit.originalSiddhamTokens) {
              prev.originalSiddhamTokens = [
                ...(prev.originalSiddhamTokens || []),
                { kind: 'separator', text: ' ', firstSylIndex: -1, lastSylIndex: -1, iastToSpeak: '' },
                ...unit.originalSiddhamTokens,
              ];
            }
            if (unit.siddhamAksharaTokens) {
              prev.siddhamAksharaTokens = [
                ...(prev.siddhamAksharaTokens || []),
                ...unit.siddhamAksharaTokens,
              ];
            }
            if (unit.devanagariAksharaTokens) {
              prev.devanagariAksharaTokens = [
                ...(prev.devanagariAksharaTokens || []),
                ...unit.devanagariAksharaTokens,
              ];
            }
            if (unit.fallbackModernTokens) {
              prev.fallbackModernTokens = [
                ...(prev.fallbackModernTokens || []),
                ...unit.fallbackModernTokens,
              ];
            }
            if (unit.classicalTokens) {
              prev.classicalTokens = [...(prev.classicalTokens || []), ...unit.classicalTokens];
            }
          } else {
            grouped.push({
              ...unit,
              meaningClause: prevClauseIdx !== clauseIdx ? clauses[clauseIdx] : '',
            });
          }
        }
        units = grouped;
      }
    }
  } else if (activeAllLayers.length > 0) {
    // Non-IAST fallback (e.g. pure Classical Chinese + Meaning, or raw Siddhaṃ without IAST)
    const primaryText = getLayerDisplayText(display, activeAllLayers[0]);
    const approxChunkCount = Math.max(
      1,
      Math.ceil(Array.from(primaryText.trim()).length / 8)
    );
    const siddhamChunks = display.siddham
      ? splitPlainTextIntoChunks(display.siddham, approxChunkCount)
      : [];
    const devanagariChunks = display.devanagari
      ? splitPlainTextIntoChunks(display.devanagari, approxChunkCount)
      : [];
    const phoneticChunks = display.modernPhoneticZh
      ? splitPlainTextIntoChunks(display.modernPhoneticZh, approxChunkCount)
      : [];
    const iastChunks = display.iast
      ? splitPlainTextIntoChunks(display.iast, approxChunkCount)
      : [];
    const classicalChunks = display.classicalZh
      ? splitPlainTextIntoChunks(display.classicalZh, approxChunkCount)
      : [];
    const meaningChunks =
      interleaveMeaningInUnits && display.meaningZh
        ? splitPlainTextIntoChunks(display.meaningZh, approxChunkCount)
        : [];

    units = Array.from({ length: approxChunkCount }, (_, idx) => ({
      id: `${verse.id}-plain-${idx}`,
      joinedWithPrev: false,
      hyphenAfter: false,
      splitCompoundAfter: false,
      firstSylIndex: -1,
      lastSylIndex: -1,
      syllables: [],
      iastJoined: iastChunks[idx] || '',
      siddham: siddhamChunks[idx] || '',
      devanagari: devanagariChunks[idx] || '',
      plainPhonetic: phoneticChunks[idx] || '',
      plainIast: iastChunks[idx] || '',
      plainClassical: classicalChunks[idx] || '',
      meaningClause: meaningChunks[idx] || undefined,
    }));
  }

  const meaningTokens =
    display.meaningZh && rawSyllables.length > 0
      ? alignMeaningToSyllables(display.meaningZh, rawSyllables)
      : [];

  // Adaptive typography density based on verse length and active stack height
  const sylCount = enrichedSyllables.length || Math.ceil(Array.from(display.classicalZh || '').length);
  const stackDepth = activeAlignedLayers.length + (interleaveMeaningInUnits ? 1 : 0);
  const density: 'spacious' | 'medium' | 'compact' =
    sylCount >= 30 || (sylCount >= 20 && stackDepth >= 3) || stackDepth >= 4
      ? 'compact'
      : sylCount >= 15 || stackDepth >= 3
        ? 'medium'
        : 'spacious';

  return {
    enrichedSyllables,
    canUseInlineModernSyllables,
    activeAlignedLayers,
    activeAllLayers,
    interleaveMeaningInUnits,
    meaningTokens,
    units,
    density,
  };
}
