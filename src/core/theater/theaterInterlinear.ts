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
import { buildTheaterHanClauses, stripInlineGlosses } from '../chinese/buddhistG2p';
import {
  resolveTheaterVerseDisplay,
  type TheaterVerseDisplay,
} from './theaterFeed';
import { analyzeTibetanSyllables } from '../tibetan/tibetanPhonology';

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
  showTibetan?: boolean;
}

export type TheaterAlignedLayerId =
  | 'siddham'
  | 'tibetan'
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
  { key: 'showTibetan', id: 'tibetan', label: '藏文' },
  { key: 'showModernPhoneticZh', id: 'phonetic', label: '拼读' },
  { key: 'showIast', id: 'iast', label: 'IAST' },
  { key: 'showClassicalZh', id: 'classical', label: '古汉' },
  { key: 'showDevanagari', id: 'devanagari', label: '天城' },
  { key: 'showMeaningZh', id: 'meaning', label: '释义' },
] as const;

export const THEATER_ALIGNED_LAYER_IDS: readonly TheaterAlignedLayerId[] = [
  'siddham',
  'tibetan',
  'phonetic',
  'iast',
  'classical',
  'devanagari',
] as const;

export const DEFAULT_SANSKRIT_LAYER_ORDER: readonly TheaterScriptLayerId[] = [
  'siddham',
  'phonetic',
  'iast',
  'classical',
  'devanagari',
  'meaning',
  'tibetan',
] as const;

export const DEFAULT_TIBETAN_LAYER_ORDER: readonly TheaterScriptLayerId[] = [
  'tibetan',
  'phonetic',
  'iast',
  'siddham',
  'devanagari',
  'classical',
  'meaning',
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
  /** True when `iast` is rendered as Pinyin-style ruby directly above Siddhaṃ characters instead of a duplicate column */
  isRubyMergedIntoSiddham?: boolean;
  trackCss: string;
}

export interface TheaterParallelColumnsLayout {
  columns: TheaterParallelColumnSpec[];
  /** Only active columns with visible content — rendered side-by-side across 100% stage width */
  expandedColumns: TheaterParallelColumnSpec[];
  /** Disabled layers that DO have content — rendered in a compact top tray so users can re-enable them; unavailable layers are omitted */
  collapsedColumns: TheaterParallelColumnSpec[];
  /** Active `iast` spec when merged as Pinyin-style ruby directly above Siddhaṃ (rendered alongside Siddhaṃ's header toggle) */
  rubyMergedColumn?: TheaterParallelColumnSpec | null;
  /** All layers that currently have non-empty content (expanded + collapsed + ruby-merged) */
  availableColumns: TheaterParallelColumnSpec[];
  gridTemplateColumns: string;
  expandedCount: number;
  activeCount: number;
}

const PARALLEL_COLUMN_WEIGHTS: Record<TheaterScriptLayerId, number> = {
  siddham: 1.08,
  tibetan: 1.12,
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

const NON_SPEAKABLE_PUNCT_OR_SPACE_RE =
  /^[\s\p{P}⋯⋮─═~～|`^°○●◎■□◆◇★☆※▲△▼▽\u200B-\u200D\uFEFF]+$/u;
const TRAILING_NON_SPEAKABLE_PUNCT_RE =
  /[\s\p{P}⋯⋮─═~～|`^°○●◎■□◆◇★☆※▲△▼▽\u200B-\u200D\uFEFF]+$/u;

export function hasSpeakableScriptureText(text: string | undefined | null): boolean {
  const stripped = stripInlineGlosses(text || '')
    .replace(/[₍₎]/g, '')
    .trim();
  return stripped.length > 0 && !NON_SPEAKABLE_PUNCT_OR_SPACE_RE.test(stripped);
}

function countSpeakableChars(text: string): number {
  const stripped = stripInlineGlosses(text || '')
    .replace(/[₍₎]/g, '')
    .trim();
  if (!stripped) return 0;
  let count = 0;
  for (const ch of Array.from(stripped)) {
    if (!NON_SPEAKABLE_PUNCT_OR_SPACE_RE.test(ch)) {
      count++;
    }
  }
  return count;
}

/**
 * Merges any punctuation/ellipsis-only fragments (e.g. `……。`, `… … 。`, `。」`, `...`)
 * onto their adjacent speakable clause so a standalone punctuation line can never be emitted.
 */
function mergePunctuationOnlyClauses(clauses: readonly string[]): string[] {
  const merged: string[] = [];
  let leadingPunct = '';
  for (const raw of clauses) {
    const trimmed = (raw || '').trim();
    if (!trimmed) continue;
    if (!hasSpeakableScriptureText(trimmed)) {
      if (merged.length > 0) {
        merged[merged.length - 1] = `${merged[merged.length - 1]}${trimmed}`;
      } else {
        leadingPunct = leadingPunct ? `${leadingPunct}${trimmed}` : trimmed;
      }
      continue;
    }
    merged.push(leadingPunct ? `${leadingPunct}${trimmed}` : trimmed);
    leadingPunct = '';
  }
  return merged;
}

/**
 * Slices plain text into chunks of up to `budget` speakable characters while keeping trailing
 * punctuation/ellipses attached to their preceding chunk (never creating orphan punct lines).
 */
function splitBySpeakableBudget(text: string, budget: number): string[] {
  const safeBudget = Math.max(1, budget);
  const chars = Array.from((text || '').trim());
  if (chars.length === 0) return [];
  const chunks: string[] = [];
  let cur = '';
  let curSpeakable = 0;

  for (const ch of chars) {
    const isPunct = NON_SPEAKABLE_PUNCT_OR_SPACE_RE.test(ch);
    if (!isPunct && curSpeakable >= safeBudget) {
      if (cur.trim()) chunks.push(cur.trim());
      cur = ch;
      curSpeakable = 1;
    } else {
      cur += ch;
      if (!isPunct) curSpeakable++;
    }
  }
  if (cur.trim()) chunks.push(cur.trim());
  return mergePunctuationOnlyClauses(chunks);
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
  for (const part of mergePunctuationOnlyClauses(topLevelParts)) {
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
  const finalClauses = mergePunctuationOnlyClauses(out);
  return finalClauses.length > 0 ? finalClauses : [trimmed];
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
  const isTibetanOnly = Boolean(display.tibetan && !display.iast);
  switch (layerId) {
    case 'tibetan':
      return (display.tibetan || '').trim();
    case 'siddham':
      return (display.siddham || '').trim();
    case 'phonetic':
      return display.modernPhoneticZh;
    case 'iast':
      return isTibetanOnly ? (display.tibetanPhoneticLatin || '') : display.iast;
    case 'classical':
      return display.classicalZh;
    case 'devanagari':
      return isTibetanOnly ? (display.tibetanWylie || '') : display.devanagari;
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
 * True when IAST should be rendered as Pinyin-style `<ruby><rt>` annotations directly above
 * each corresponding Siddhaṃ akṣara instead of a separate redundant IAST row/column.
 */
export function isIastRubyOverSiddhamActive(
  layers: TheaterStageLayerFlags,
  hasSiddhamContent: boolean
): boolean {
  return Boolean(layers.showSiddham && layers.showIast && hasSiddhamContent);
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
    if (Boolean(layers[def.key]) && getLayerDisplayText(display, def.id).trim()) {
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
 * When IAST is rendered inline as Pinyin-style ruby directly over Siddhaṃ, skips the redundant
 * standalone `iast` ghost line so the next distinct layer (e.g. `phonetic` / `classical`) appears.
 */
export function resolveGhostVerseLines(
  display: TheaterVerseDisplay,
  layers: TheaterStageLayerFlags
): TheaterGhostLine[] {
  const rubyInlineActive = isIastRubyOverSiddhamActive(layers, Boolean(display.siddham.trim()));
  const active = resolveActiveLayersForDisplay(display, layers).filter(
    (id) => !(rubyInlineActive && id === 'iast')
  );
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
    tibetan: false,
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
 * When both `siddham` and `iast` are active (and `allowInlineIastRuby !== false`), IAST is
 * rendered directly above each Siddhaṃ character like Pinyin, keeping the `IAST` toggle active
 * alongside the Siddhaṃ column header while reclaiming a full column's horizontal width.
 */
export function buildTheaterParallelColumnsLayout(
  layers: TheaterStageLayerFlags,
  presence: Readonly<Partial<Record<TheaterScriptLayerId, boolean>>>,
  opts?: { allowInlineIastRuby?: boolean; preferredOrder?: readonly TheaterScriptLayerId[] }
): TheaterParallelColumnsLayout {
  let activeCount = 0;
  const rubyInlineActive =
    opts?.allowInlineIastRuby !== false &&
    isIastRubyOverSiddhamActive(layers, Boolean(presence.siddham));

  const baseDefs = opts?.preferredOrder
    ? [
        ...opts.preferredOrder
          .map((id) => THEATER_SCRIPT_LAYER_DEFS.find((d) => d.id === id))
          .filter((d): d is TheaterScriptLayerDef => Boolean(d)),
        ...THEATER_SCRIPT_LAYER_DEFS.filter((d) => !opts.preferredOrder!.includes(d.id)),
      ]
    : THEATER_SCRIPT_LAYER_DEFS;

  const orderedDefs = presence.tibetan
    ? baseDefs
    : baseDefs.filter((d) => d.id !== 'tibetan');

  const columns: TheaterParallelColumnSpec[] = orderedDefs.map((def) => {
    const isOn = Boolean(layers[def.key]);
    const hasContent = Boolean(presence[def.id]);
    const isRubyMergedIntoSiddham = Boolean(rubyInlineActive && def.id === 'iast' && isOn);
    const isExpanded = isOn && hasContent && !isRubyMergedIntoSiddham;
    if (isOn) activeCount++;
    const weight =
      def.id === 'siddham' && rubyInlineActive ? 1.24 : PARALLEL_COLUMN_WEIGHTS[def.id];
    const trackCss = isExpanded ? `minmax(0, ${weight}fr)` : '0px';
    return {
      id: def.id,
      key: def.key,
      label: def.label,
      isOn,
      hasContent,
      isExpanded,
      isRubyMergedIntoSiddham,
      trackCss,
    };
  });

  const expandedColumns = columns.filter((c) => c.isExpanded);
  const collapsedColumns = columns.filter(
    (c) => !c.isExpanded && !c.isRubyMergedIntoSiddham && c.hasContent
  );
  const rubyMergedColumn = columns.find((c) => c.isRubyMergedIntoSiddham) ?? null;
  const availableColumns = columns.filter((c) => c.hasContent);

  return {
    columns,
    expandedColumns,
    collapsedColumns,
    rubyMergedColumn,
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
  opts?: {
    maxSyllablesPerUnit?: number;
    semanticBreakAfterSylIndices?: ReadonlySet<number>;
    skipMeaningGrouping?: boolean;
    disableInlineIastRuby?: boolean;
  }
): TheaterInterlinearPlan {
  const maxSyls = opts?.maxSyllablesPerUnit ?? DEFAULT_MAX_SYLS_PER_UNIT;
  const semanticBreaks = opts?.semanticBreakAfterSylIndices;
  const activeAllLayers = resolveActiveLayersForDisplay(display, layers);
  const rubyInlineActive =
    !opts?.disableInlineIastRuby &&
    isIastRubyOverSiddhamActive(layers, Boolean(display.siddham.trim()));
  const activeAlignedLayers = activeAllLayers.filter(
    (id): id is TheaterAlignedLayerId => id !== 'meaning' && !(rubyInlineActive && id === 'iast')
  );
  const meaningCharLen = Array.from((display.meaningZh || '').trim()).length;
  const interleaveMeaningInUnits =
    !opts?.skipMeaningGrouping &&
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
    //    (honoring semantic compound breaks first so no unit ever straddles a semantic phrase boundary)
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

      // Sub-slice bucket along any explicit semantic compound break indices first
      const preSlices: EnrichedTheaterSyllable[][] = [];
      if (semanticBreaks && semanticBreaks.size > 0 && bucket.length > 1) {
        let cur: EnrichedTheaterSyllable[] = [];
        for (let i = 0; i < bucket.length; i++) {
          cur.push(bucket[i]);
          if (i < bucket.length - 1 && semanticBreaks.has(bucket[i].index)) {
            preSlices.push(cur);
            cur = [];
          }
        }
        if (cur.length > 0) preSlices.push(cur);
      } else {
        preSlices.push(bucket);
      }

      const pieces: EnrichedTheaterSyllable[][] = [];
      for (const pre of preSlices) {
        for (const p of splitOversizedSubwordSyllables(pre, maxSyls)) {
          pieces.push(p);
        }
      }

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
    // Non-IAST fallback (e.g. pure Classical Chinese + Meaning, or raw Siddhaṃ without IAST).
    // When only a single script layer is active (such as Classical Chinese sutras already segmented
    // into crisp single-line clauses by buildTheaterHanClauses), keep the entire clause intact as
    // ONE unit so multi-character Buddhist terms (e.g. 食時 / 般若 / 舍衛) are never split mid-word
    // and rainbow indexing / ruby baselines remain 100% continuous.
    const primaryText = getLayerDisplayText(display, activeAllLayers[0]);
    const isSinglePlainLayer = activeAlignedLayers.length <= 1 && !interleaveMeaningInUnits;
    const approxChunkCount = isSinglePlainLayer
      ? 1
      : Math.max(1, Math.ceil(Array.from(primaryText.trim()).length / 8));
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

/* ==========================================================================
   Semantic Single-Line Chanting Phrase Segmentation
   Splits long prose sūtra sentences (e.g. GRETIL 40–250+ syllable passages)
   into fixed, natural Buddhist Sanskrit chanting phrases (~4–8 syllables,
   1–2 words) purely by semantic & prosodic phrasing — completely independent
   of viewport pixel width or active column count — so every stage line
   renders as ONE crisp single horizontal line without multi-line wrapping.
   ========================================================================== */

export interface TheaterVerseSegment {
  key: string;
  verse: DharaniVerse;
  verseIdx: number;
  segmentIdx: number;
  segmentCount: number;
  /** 1-based first prosodic syllable index in this segment (-1 for non-IAST) */
  firstSylIndex: number;
  /** 1-based last prosodic syllable index in this segment (-1 for non-IAST) */
  lastSylIndex: number;
  syllableCount: number;
  display: TheaterVerseDisplay;
  plan: TheaterInterlinearPlan;
}

export interface TheaterStageWindowItem {
  segment: TheaterVerseSegment;
  distance: number;
}

const SEMANTIC_NO_SPLIT_MAX_SYLS = 9;
const SEMANTIC_MAX_COMPOUND_ATOM_SYLS = 9;
const SEMANTIC_SPLIT_COMPOUND_MAX_SYLS = 8;
const SEMANTIC_IDEAL_PHRASE_SYLS = 6.5;
const SEMANTIC_SOFT_MAX_SYLS = 8;
const SEMANTIC_HARD_MULTIWORD_MAX_SYLS = 9;
const SEMANTIC_PLAIN_NO_SPLIT_CHARS = 14;
const SEMANTIC_PLAIN_TARGET_CHARS = 10;

const SANSKRIT_COMPOUND_STEM_PREFIXES: readonly string[] = [
  'bhikṣu',
  'buddha',
  'bodhi',
  'sattva',
  'mahā',
  'prajñā',
  'pāramitā',
  'vaidūrya',
  'prabha',
  'rāja',
  'rājā',
  'guru',
  'bhaiṣajya',
  'tathāgata',
  'avalokita',
  'loka',
  'dhātu',
  'kṣetra',
  'gaṅgā',
  'nadī',
  'vālukā',
  'samān',
  'dharma',
  'dharmā',
  'skandha',
  'śūnyatā',
  'sarva',
  'mañju',
  'kumāra',
  'bhūta',
  'vajra',
  'padma',
  'maṇi',
  'hṛdaya',
  'sūtra',
  'dhāraṇī',
  'mantra',
  'śata',
  'śatai',
  'sahasra',
  'koṭi',
  'kalpa',
  'deva',
  'nāga',
  'yakṣa',
  'rākṣasa',
  'gandharva',
  'asura',
  'garuḍa',
  'kinnara',
  'mahoraga',
  'cakra',
  'ratna',
  'suvarṇa',
  'ārya',
  'bhagav',
  'vidyā',
  'nirodha',
  'samudaya',
  'mārga',
  'vijñāna',
  'saṃskār',
  'saṃjñā',
  'vedanā',
  'cakṣu',
  'śrotra',
  'ghrāṇa',
  'jihvā',
  'kāya',
  'manas',
  'rūpa',
  'śabda',
  'gandha',
  'rasa',
  'spraṣṭavya',
  'jarā',
  'maraṇa',
  'avidyā',
  'kṣaya',
  'prāpti',
  'ārāme',
  'piṇḍa',
  'nirbhās',
  'samādhi',
  'karuṇā',
  'maitrī',
  'jñāna',
  'amita',
  'aparimita',
  'āyuḥ',
  'sukhāvatī',
];

const SANSKRIT_CLAUSE_STARTERS = new Set([
  'oṃ',
  'om',
  'namo',
  'namaḥ',
  'namas',
  'tadyathā',
  'iha',
  'tasmāt',
  'tasmāc',
  'evam',
  'evaṃ',
  'tatra',
  'atha',
  'yad',
  'yā',
  'yāvan',
  'yāvat',
  'na',
  'no',
  'asti',
  'bhagavān',
  'bhagavate',
  'bhagavatyai',
  'ārya',
  'āryā',
  'āryāvalokiteśvaro',
  'sambahulaiśca',
  'saṃbahulaiśca',
  'saṃbahulaiś',
]);

const SANSKRIT_ENCLITICS_AND_POSTPOSITIONS = new Set([
  'ca',
  'vā',
  'eva',
  'sma',
  'api',
  'hi',
  'tu',
  'khalu',
  'sārdham',
  'iti',
  'nāma',
  'saha',
]);

const SANSKRIT_MANTRA_CLOSERS = new Set([
  'svāhā',
  'svaha',
  'hūṃ',
  'hum',
  'phaṭ',
  'phat',
  'bhrūṃ',
  'hrīḥ',
  'trāṭ',
  'vaṣaṭ',
  'iti',
  'sma',
]);

function normalizeIastWordKey(raw: string): string {
  return raw
    .toLowerCase()
    .replace(/^['’‘`"“”(\[{⟨«]+|['’‘`"“”)\]}⟩»,.;:!?|।॥。，、；：！？]+$/g, '')
    .trim();
}

/**
 * Extracts trailing punctuation strength per whitespace-delimited IAST word index:
 * 3 = hard sentence/verse terminator (`. ! ? | || । ॥ 。 ！ ？`)
 * 2 = clause separator (`, ; : ， ； ： 、`)
 * 0 = none
 */
function extractWordPunctuationStrengths(rawIast: string): Map<number, number> {
  const map = new Map<number, number>();
  if (!rawIast.trim()) return map;
  // Strip standalone dandas and measure trailing punctuation per word token matching analyzeSanskritProsody
  const tokens = rawIast
    .trim()
    .split(/\s+/)
    .filter((tok) => tok.length > 0 && !/^[|।॥]+$/.test(tok));

  for (let i = 0; i < tokens.length; i++) {
    const tok = tokens[i];
    if (/[.!?|।॥。！？]["'’”)\]}]*$/.test(tok)) {
      map.set(i, 3);
    } else if (/[,;:，；：、]["'’”)\]}]*$/.test(tok)) {
      map.set(i, 2);
    }
  }
  return map;
}

/**
 * Splits a monster unhyphenated Sanskrit compound (>= 10 syllables) at ligature-safe AND
 * Buddhist-stem-aware boundaries (e.g., `bhaiṣajyaguru | vaidūryaprabharājāya`,
 * `ardhatrayodaśarbhi | bhikṣuśataiḥ`, `daśagaṅgānadī | vālukāsamāni`).
 */
function splitOversizedCompoundSemantically(
  syls: EnrichedTheaterSyllable[],
  maxSyllables = SEMANTIC_SPLIT_COMPOUND_MAX_SYLS
): EnrichedTheaterSyllable[][] {
  if (syls.length <= SEMANTIC_MAX_COMPOUND_ATOM_SYLS) {
    return [syls];
  }

  const chunkCount = Math.ceil(syls.length / maxSyllables);
  const chunks: EnrichedTheaterSyllable[][] = [];
  let cursor = 0;

  for (let c = 0; c < chunkCount; c++) {
    const remainingChunks = chunkCount - c;
    const remainingSyls = syls.length - cursor;
    if (remainingChunks === 1 || remainingSyls <= SEMANTIC_MAX_COMPOUND_ATOM_SYLS) {
      chunks.push(syls.slice(cursor));
      break;
    }

    const idealLen = Math.round(remainingSyls / remainingChunks);
    const minLen = Math.max(3, remainingSyls - (remainingChunks - 1) * maxSyllables);
    const maxLen = Math.min(maxSyllables, remainingSyls - (remainingChunks - 1) * 3);

    let bestLen = Math.min(maxLen, Math.max(minLen, idealLen));
    let bestScore = -Infinity;

    for (let len = minLen; len <= maxLen; len++) {
      const splitIdx = cursor + len;
      const ligatureScore = scoreLigatureSafeSplit(syls[splitIdx - 1], syls[splitIdx]);
      const rightJoined = syls
        .slice(splitIdx, Math.min(syls.length, splitIdx + 5))
        .map((s) => s.iast.toLowerCase())
        .join('');
      let stemBonus = 0;
      for (const stem of SANSKRIT_COMPOUND_STEM_PREFIXES) {
        if (rightJoined.startsWith(stem)) {
          stemBonus = Math.max(stemBonus, stem.length >= 6 ? 18 : 13);
        }
      }
      const balancePenalty = Math.abs(len - idealLen) * 1.3;
      const totalScore = ligatureScore + stemBonus - balancePenalty;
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

interface SemanticPhraseAtom {
  syls: EnrichedTheaterSyllable[];
  firstSylIndex: number;
  lastSylIndex: number;
  sylCount: number;
  wordLower: string;
  punctStrength: number;
  isHyphenContinued: boolean;
  isCompoundSplit: boolean;
  isClauseStarter: boolean;
  isPostpositionOrEnclitic: boolean;
  isMantraCloser: boolean;
}

function deriveSemanticSanskritRanges(
  rawIast: string,
  enrichedSyllables: EnrichedTheaterSyllable[]
): {
  ranges: Array<{ firstSylIndex: number; lastSylIndex: number }>;
  compoundBreakAfterSyls: Set<number>;
} {
  const compoundBreakAfterSyls = new Set<number>();
  if (enrichedSyllables.length === 0) {
    return { ranges: [], compoundBreakAfterSyls };
  }

  const wordPunctMap = extractWordPunctuationStrengths(rawIast);

  // 1. Group into natural subwords (respecting whitespace & hyphens)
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

  // 2. Build semantic atoms (splitting only monster unhyphenated compounds >= 10 syls)
  const atoms: SemanticPhraseAtom[] = [];
  for (let bIdx = 0; bIdx < subwordBuckets.length; bIdx++) {
    const bucket = subwordBuckets[bIdx];
    const nextBucket = bIdx + 1 < subwordBuckets.length ? subwordBuckets[bIdx + 1] : null;
    const hasHyphenToNext = Boolean(nextBucket && nextBucket[0]?.hyphenBefore);
    const pieces = splitOversizedCompoundSemantically(bucket, SEMANTIC_SPLIT_COMPOUND_MAX_SYLS);

    for (let pIdx = 0; pIdx < pieces.length; pIdx++) {
      const piece = pieces[pIdx];
      const isLastPiece = pIdx === pieces.length - 1;
      const first = piece[0];
      const last = piece[piece.length - 1];
      if (!isLastPiece) {
        compoundBreakAfterSyls.add(last.index);
      }

      const wordLower = normalizeIastWordKey(piece.map((s) => s.iast).join(''));
      let punctStrength = 0;
      if (isLastPiece && !hasHyphenToNext) {
        if (last.dandaAfter) {
          punctStrength = 3;
        } else if (last.wordIndex !== undefined) {
          punctStrength = wordPunctMap.get(last.wordIndex) ?? 0;
        }
      }

      const isClauseStarter =
        pIdx === 0 &&
        !first.hyphenBefore &&
        (SANSKRIT_CLAUSE_STARTERS.has(wordLower) || wordLower.startsWith("n'"));
      const isPostpositionOrEnclitic =
        pIdx === 0 &&
        !first.hyphenBefore &&
        SANSKRIT_ENCLITICS_AND_POSTPOSITIONS.has(wordLower);
      const isMantraCloser = isLastPiece && SANSKRIT_MANTRA_CLOSERS.has(wordLower);

      atoms.push({
        syls: piece,
        firstSylIndex: first.index,
        lastSylIndex: last.index,
        sylCount: piece.length,
        wordLower,
        punctStrength,
        isHyphenContinued: isLastPiece && hasHyphenToNext,
        isCompoundSplit: !isLastPiece,
        isClauseStarter,
        isPostpositionOrEnclitic,
        isMantraCloser,
      });
    }
  }

  const totalSyls = enrichedSyllables.length;
  const hasInternalHardBreak = atoms
    .slice(0, Math.max(0, atoms.length - 1))
    .some((a) => a.punctStrength >= 3);

  // Short intact verse (<= 9 syls without an internal hard sentence terminator) stays 1 single line!
  if (atoms.length <= 1 || (totalSyls <= SEMANTIC_NO_SPLIT_MAX_SYLS && !hasInternalHardBreak)) {
    return {
      ranges: [
        {
          firstSylIndex: enrichedSyllables[0].index,
          lastSylIndex: enrichedSyllables[enrichedSyllables.length - 1].index,
        },
      ],
      compoundBreakAfterSyls,
    };
  }

  // 3. Exact O(N^2) DP optimal semantic single-line phrase partitioning
  const n = atoms.length;
  const prefixSyls = new Array<number>(n + 1).fill(0);
  for (let i = 0; i < n; i++) {
    prefixSyls[i + 1] = prefixSyls[i] + atoms[i].sylCount;
  }

  const dp = new Array<number>(n + 1).fill(Infinity);
  const prevChoice = new Array<number>(n + 1).fill(0);
  dp[0] = 0;

  for (let end = 1; end <= n; end++) {
    for (let start = end - 1; start >= 0; start--) {
      const segSyls = prefixSyls[end] - prefixSyls[start];
      const atomSpan = end - start;

      // Never build a multi-atom segment exceeding hard single-line cap (always allow single indivisible atom)
      if (atomSpan > 1 && segSyls > SEMANTIC_HARD_MULTIWORD_MAX_SYLS) {
        break;
      }

      let segCost = 0;

      // Target sweet-spot 5–8 syllables per crisp single horizontal line
      const diff = segSyls - SEMANTIC_IDEAL_PHRASE_SYLS;
      segCost += diff * diff * 1.9;

      // Overflow penalty above 8 syllables (keeps multi-word phrases compact on 1 line)
      if (atomSpan > 1 && segSyls > SEMANTIC_SOFT_MAX_SYLS) {
        segCost += (segSyls - SEMANTIC_SOFT_MAX_SYLS) * (segSyls - SEMANTIC_SOFT_MAX_SYLS) * 26;
      }

      // Underflow orphan penalty (< 4 syls), relaxed if cleanly bounded by sentence punctuation
      if (segSyls < 4) {
        const prevEndsSentence = start > 0 && atoms[start - 1].punctStrength >= 3;
        const currEndsSentence = atoms[end - 1].punctStrength >= 3 || atoms[end - 1].isMantraCloser;
        const factor = prevEndsSentence || currEndsSentence ? 5 : 18;
        segCost += (4 - segSyls) * factor;
      }

      // Penalize crossing a hard sentence terminator inside the same single line!
      for (let k = start; k < end - 1; k++) {
        if (atoms[k].punctStrength >= 3) {
          segCost += 65;
        } else if (atoms[k].punctStrength === 2 && segSyls >= 7) {
          segCost += 12;
        }
      }

      // Boundary quality at the break AFTER `atoms[end - 1]` (when not at final atom)
      if (end < n) {
        const lastAtom = atoms[end - 1];
        const nextAtom = atoms[end];

        if (lastAtom.punctStrength >= 3) {
          segCost -= 32;
        } else if (lastAtom.punctStrength === 2) {
          segCost -= 16;
        }

        if (lastAtom.isMantraCloser) {
          segCost -= 18;
        }
        if (lastAtom.isPostpositionOrEnclitic) {
          segCost -= 10;
        }
        if (nextAtom.isPostpositionOrEnclitic) {
          // Never strand an enclitic (`ca`, `sma`, `khalu`, `sārdham`, `iti`) at the start of a new line!
          segCost += 42;
        }
        if (nextAtom.isClauseStarter) {
          segCost -= 12;
        }
        if (lastAtom.isHyphenContinued) {
          segCost += 5;
        }
        if (lastAtom.isCompoundSplit) {
          segCost += 14;
        }
      }

      // Small base per-segment bias so 8-syl intact natural clauses don't over-fragment into 4+4 needlessly
      segCost += 6;

      const candidate = dp[start] + segCost;
      if (candidate < dp[end]) {
        dp[end] = candidate;
        prevChoice[end] = start;
      }
    }
  }

  // Backtrack optimal boundaries
  const spans: Array<[number, number]> = [];
  let cursor = n;
  while (cursor > 0) {
    const start = prevChoice[cursor];
    spans.push([start, cursor]);
    cursor = start;
  }
  spans.reverse();

  return {
    ranges: spans.map(([s, e]) => ({
      firstSylIndex: atoms[s].firstSylIndex,
      lastSylIndex: atoms[e - 1].lastSylIndex,
    })),
    compoundBreakAfterSyls,
  };
}

function trimBoundaryMeaningTokens(tokens: AlignedTranslitToken[]): AlignedTranslitToken[] {
  const out = [...tokens];
  const isTrimSep = (t: AlignedTranslitToken) =>
    t.kind === 'separator' && /^[\s，,；;、·]+$/.test(t.text);
  while (out.length > 0 && isTrimSep(out[0])) {
    out.shift();
  }
  while (out.length > 0 && isTrimSep(out[out.length - 1])) {
    out.pop();
  }
  return out;
}

function reconstructSegmentDisplay(
  segUnits: readonly TheaterInterlinearUnit[],
  plan: TheaterInterlinearPlan,
  meaningText: string
): TheaterVerseDisplay {
  const groups: TheaterInterlinearUnit[][] = [];
  for (let i = 0; i < segUnits.length; i++) {
    const u = segUnits[i];
    if (i > 0 && u.joinedWithPrev && groups.length > 0) {
      groups[groups.length - 1].push(u);
    } else {
      groups.push([u]);
    }
  }

  const siddhamParts: string[] = [];
  const devanagariParts: string[] = [];
  const iastParts: string[] = [];
  const phoneticParts: string[] = [];
  const classicalParts: string[] = [];

  for (let gIdx = 0; gIdx < groups.length; gIdx++) {
    const grp = groups[gIdx];
    const isLastGroup = gIdx === groups.length - 1;
    let sidBuf = '';
    let devBuf = '';
    let iastBuf = '';
    let phBuf = '';
    let clBuf = '';

    for (let uIdx = 0; uIdx < grp.length; uIdx++) {
      const u = grp[uIdx];
      const prevInGrp = uIdx > 0 ? grp[uIdx - 1] : null;
      const joinHyphen = Boolean(prevInGrp && prevInGrp.hyphenAfter);
      const isLastInSeg = isLastGroup && uIdx === grp.length - 1;

      if (u.dandaBefore) {
        const dandaSid = u.dandaBefore === '||' ? '𑗃 ' : '𑗂 ';
        const dandaDev = u.dandaBefore === '||' ? '॥ ' : '। ';
        sidBuf += dandaSid;
        devBuf += dandaDev;
        iastBuf += `${u.dandaBefore} `;
      }

      if (u.originalSiddhamTokens && u.originalSiddhamTokens.length > 0) {
        sidBuf += u.originalSiddhamTokens.map((t) => t.text).join('');
      } else if (u.siddham) {
        sidBuf += u.siddham;
      }

      if (u.devanagari) {
        devBuf += u.devanagari;
      }

      if (u.plainIast !== undefined) {
        iastBuf += u.plainIast;
      } else if (u.iastJoined) {
        iastBuf += (joinHyphen ? '-' : '') + u.iastJoined;
      }

      if (u.plainPhonetic !== undefined) {
        phBuf += u.plainPhonetic;
      } else if (plan.canUseInlineModernSyllables && u.syllables.length > 0) {
        phBuf += u.syllables.map((s) => s.modernZh || '').join('');
      } else if (u.fallbackModernTokens && u.fallbackModernTokens.length > 0) {
        phBuf += u.fallbackModernTokens.map((t) => t.text).join('');
      }

      if (u.plainClassical !== undefined) {
        clBuf += u.plainClassical;
      } else if (u.classicalTokens && u.classicalTokens.length > 0) {
        clBuf += u.classicalTokens.map((t) => t.text).join('');
      }

      if (u.dandaAfter) {
        sidBuf += u.dandaAfter === '||' ? ' 𑗃' : ' 𑗂';
        devBuf += u.dandaAfter === '||' ? ' ॥' : ' ।';
        iastBuf += ` ${u.dandaAfter}`;
      } else if (isLastInSeg && u.hyphenAfter) {
        iastBuf += '-';
      }
    }

    if (sidBuf.trim()) siddhamParts.push(sidBuf.trim());
    if (devBuf.trim()) devanagariParts.push(devBuf.trim());
    if (iastBuf.trim()) iastParts.push(iastBuf.trim());
    if (phBuf.trim()) phoneticParts.push(phBuf.trim());
    if (clBuf.trim()) classicalParts.push(clBuf.trim());
  }

  return {
    siddham: siddhamParts.join(' '),
    devanagari: devanagariParts.join(' '),
    iast: iastParts.join(' '),
    modernPhoneticZh: phoneticParts.join(' '),
    classicalZh: classicalParts.join(''),
    meaningZh: meaningText.trim(),
  };
}

function sliceTibetanSyllablesForSegment(
  tibSyls: readonly ReturnType<typeof analyzeTibetanSyllables>[number][],
  totalSyls: number,
  segStartPos0: number,
  segEndPos0: number,
  prevEndExclusive: number,
  isLastSeg: boolean
): {
  slice: { tibetan: string; tibetanPhoneticLatin: string; tibetanWylie: string };
  nextCursor: number;
} {
  const m = tibSyls.length;
  if (m === 0) {
    return {
      slice: { tibetan: '', tibetanPhoneticLatin: '', tibetanWylie: '' },
      nextCursor: prevEndExclusive,
    };
  }
  const safeTotal = Math.max(1, totalSyls);
  const start = prevEndExclusive;
  if (start >= m) {
    return {
      slice: { tibetan: '', tibetanPhoneticLatin: '', tibetanWylie: '' },
      nextCursor: m,
    };
  }
  let end = isLastSeg
    ? m
    : m === safeTotal
      ? Math.min(m, segEndPos0 + 1)
      : Math.min(m, Math.round(((segEndPos0 + 1) / safeTotal) * m));
  if (end <= start) {
    end = Math.min(m, start + 1);
  }
  if (!isLastSeg && end === m && segStartPos0 < safeTotal - 1) {
    end = Math.max(start + 1, m - 1);
  }
  const picked = tibSyls.slice(start, end);
  return {
    slice: {
      tibetan: picked.map((s) => `${s.leadingMark}${s.tibetan}${s.trailingMark}`).join('').trim(),
      tibetanPhoneticLatin: picked.map((s) => s.phoneticLatin).join(' ').trim(),
      tibetanWylie: picked.map((s) => s.wylie).join(' ').trim(),
    },
    nextCursor: end,
  };
}

function splitPlainVerseIntoClauseTexts(
  verse: DharaniVerse,
  display: TheaterVerseDisplay
): { primaryLayer: TheaterScriptLayerId | null; clauses: string[] } {
  const primaryLayer =
    (['classical', 'siddham', 'phonetic', 'devanagari', 'meaning'] as const).find(
      (id) => getLayerDisplayText(display, id).trim().length > 0
    ) || null;
  if (!primaryLayer) return { primaryLayer: null, clauses: [] };

  const primaryText = getLayerDisplayText(display, primaryLayer).trim();
  const isTibetanOnly = Boolean(display.tibetan && !display.iast);
  if (isTibetanOnly) {
    return { primaryLayer, clauses: [primaryText] };
  }
  const spokenPrimary = stripInlineGlosses(primaryText).trim();
  const baseForCheck = spokenPrimary || primaryText;
  const primaryLen = countSpeakableChars(baseForCheck);
  const bodyWithoutTrailingPunct = baseForCheck.replace(TRAILING_NON_SPEAKABLE_PUNCT_RE, '');
  const hasHardZhPunct = /[。！？；!?]/.test(bodyWithoutTrailingPunct);
  if (primaryLen <= SEMANTIC_PLAIN_NO_SPLIT_CHARS && !hasHardZhPunct) {
    return { primaryLayer, clauses: [primaryText] };
  }

  const hasHanInPrimary = /[\u3400-\u9FFF\uF900-\uFAFF\u{20000}-\u{323AF}]/u.test(primaryText);
  if (primaryLayer === 'classical' && hasHanInPrimary) {
    const hanClauses = mergePunctuationOnlyClauses(
      buildTheaterHanClauses([
        { index: 0, text: primaryText, kind: verse.hanClauseKind ?? 'text' },
      ])
        .map((c) => c.text.trim())
        .filter(Boolean)
    );
    return { primaryLayer, clauses: hanClauses.length > 0 ? hanClauses : [primaryText] };
  }

  const rawClauses = splitMeaningIntoClauses(primaryText, SEMANTIC_PLAIN_TARGET_CHARS + 2);
  const rawChunks: string[] = [];
  for (const c of rawClauses) {
    const trimmed = c.trim();
    if (!trimmed) continue;
    if (countSpeakableChars(trimmed) <= SEMANTIC_PLAIN_NO_SPLIT_CHARS) {
      rawChunks.push(trimmed);
    } else {
      rawChunks.push(...splitBySpeakableBudget(trimmed, SEMANTIC_PLAIN_TARGET_CHARS + 2));
    }
  }
  const merged = mergePunctuationOnlyClauses(rawChunks);
  return { primaryLayer, clauses: merged.length > 0 ? merged : [primaryText] };
}

/**
 * Splits a single verse into semantic, chanting-rhythm single-line segments (~4–8 syllables
 * per segment for Sanskrit/Pāli; ~7–12 chars for pure Chinese/Tibetan prose).
 *
 * Completely independent of viewport width, active column count, or layout mode so phrase
 * breaks stay natural, scholarly, and rock-steady while guaranteeing 1-line stage display.
 */
export function buildSemanticTheaterVerseSegments(params: {
  verse: DharaniVerse;
  verseIdx: number;
  display: TheaterVerseDisplay;
  layers: TheaterStageLayerFlags;
}): TheaterVerseSegment[] {
  const { verse, verseIdx, display, layers } = params;

  // Case A: IAST-aligned Sanskrit / Pāli verse
  if (verse.iast && verse.iast.trim()) {
    const rawSyllables = analyzeSanskritProsody(verse.iast);
    const enrichedSyllables =
      rawSyllables.length > 0 ? enrichSyllablesWithPhonetics(rawSyllables) : [];

    if (enrichedSyllables.length > 0) {
      const { ranges, compoundBreakAfterSyls } = deriveSemanticSanskritRanges(
        verse.iast,
        enrichedSyllables
      );

      if (ranges.length <= 1) {
        const singlePlan = buildTheaterInterlinearPlan(verse, display, layers);
        return [
          {
            key: `${verse.id}-seg-0`,
            verse,
            verseIdx,
            segmentIdx: 0,
            segmentCount: 1,
            firstSylIndex: enrichedSyllables[0].index,
            lastSylIndex: enrichedSyllables[enrichedSyllables.length - 1].index,
            syllableCount: enrichedSyllables.length,
            display,
            plan: singlePlan,
          },
        ];
      }

      // Build unified base plan aligned strictly to our semantic compound splits
      const basePlan = buildTheaterInterlinearPlan(verse, display, layers, {
        semanticBreakAfterSylIndices: compoundBreakAfterSyls,
        skipMeaningGrouping: true,
      });

      // Distribute aligned meaning tokens 1-to-1 across semantic segments (preserving hover sync!)
      const meaningBuckets =
        basePlan.meaningTokens.length > 0
          ? distributeAlignedTokensToUnits(basePlan.meaningTokens, ranges)
          : null;
      const fallbackMeaningClauses =
        !meaningBuckets && display.meaningZh.trim()
          ? splitMeaningIntoClauses(display.meaningZh, 18)
          : [];

      const totalSyls = enrichedSyllables.length;
      const segCount = ranges.length;
      const verseTibSyls = display.tibetan?.trim()
        ? analyzeTibetanSyllables(display.tibetan.trim())
        : [];
      let tibCursor = 0;
      const segments: TheaterVerseSegment[] = [];
      let sylCursor = 0;
      let usedFallbackClauseIdx = 0;

      for (let sIdx = 0; sIdx < segCount; sIdx++) {
        const range = ranges[sIdx];
        const segUnits = basePlan.units.filter(
          (u) => u.firstSylIndex >= range.firstSylIndex && u.lastSylIndex <= range.lastSylIndex
        );
        if (segUnits.length === 0) continue;

        const segSyls = segUnits.flatMap((u) => u.syllables);
        const segSylCount = segSyls.length;

        let segMeaningTokens: AlignedTranslitToken[] = [];
        let segMeaningText = '';
        if (meaningBuckets) {
          segMeaningTokens = trimBoundaryMeaningTokens(meaningBuckets[sIdx] || []);
          segMeaningText = segMeaningTokens
            .map((t) => t.text)
            .join('')
            .replace(/^[\s，,；;、·]+|[\s，,；;、·]+$/g, '')
            .trim();
        } else if (fallbackMeaningClauses.length > 0 && usedFallbackClauseIdx < fallbackMeaningClauses.length) {
          const targetEnd =
            sIdx === segCount - 1
              ? fallbackMeaningClauses.length
              : Math.min(
                  fallbackMeaningClauses.length,
                  Math.round(
                    ((sylCursor + segSylCount) / Math.max(1, totalSyls)) * fallbackMeaningClauses.length
                  )
                );
          if (targetEnd > usedFallbackClauseIdx) {
            segMeaningText = fallbackMeaningClauses.slice(usedFallbackClauseIdx, targetEnd).join('');
            usedFallbackClauseIdx = targetEnd;
          }
        }
        const segStartPos0 = sylCursor;
        const segEndPos0 = sylCursor + segSylCount - 1;
        sylCursor += segSylCount;

        const segDisplay = reconstructSegmentDisplay(segUnits, basePlan, segMeaningText);
        if (verseTibSyls.length > 0) {
          const { slice, nextCursor } = sliceTibetanSyllablesForSegment(
            verseTibSyls,
            totalSyls,
            segStartPos0,
            segEndPos0,
            tibCursor,
            sIdx === segCount - 1
          );
          tibCursor = nextCursor;
          if (slice.tibetan) {
            segDisplay.tibetan = slice.tibetan;
            if (display.tibetanPhoneticLatin !== undefined) {
              segDisplay.tibetanPhoneticLatin = slice.tibetanPhoneticLatin;
            }
            if (display.tibetanWylie !== undefined) {
              segDisplay.tibetanWylie = slice.tibetanWylie;
            }
          }
        }
        const segPlan: TheaterInterlinearPlan = {
          ...basePlan,
          enrichedSyllables: segSyls,
          units: segUnits,
          meaningTokens: segMeaningTokens,
          interleaveMeaningInUnits: false,
          density: segSylCount >= 9 ? 'medium' : 'spacious',
        };

        segments.push({
          key: `${verse.id}-seg-${sIdx}`,
          verse,
          verseIdx,
          segmentIdx: sIdx,
          segmentCount: segCount,
          firstSylIndex: range.firstSylIndex,
          lastSylIndex: range.lastSylIndex,
          syllableCount: segSylCount,
          display: segDisplay,
          plan: segPlan,
        });
      }

      if (segments.length > 0) {
        // Normalize segmentIdx/segmentCount in case any empty slice was skipped
        const finalCount = segments.length;
        return segments.map((seg, idx) => ({
          ...seg,
          key: `${verse.id}-seg-${idx}`,
          segmentIdx: idx,
          segmentCount: finalCount,
        }));
      }
    }
  }

  // Case B: Non-IAST pure Chinese / Tibetan / Diplomatic verse
  const basePlan = buildTheaterInterlinearPlan(verse, display, layers);
  const makeSingle = (): TheaterVerseSegment => ({
    key: `${verse.id}-seg-0`,
    verse,
    verseIdx,
    segmentIdx: 0,
    segmentCount: 1,
    firstSylIndex: -1,
    lastSylIndex: -1,
    syllableCount: 0,
    display,
    plan: basePlan,
  });

  // Split pure prose/dhāraṇī along natural Chinese/Tibetan clause boundaries into crisp single lines
  // NEVER clamp by `basePlan.units.length` (in single-layer mode `basePlan.units.length === 1`!),
  // instead slice display fields directly into per-clause segments just like `buildCustomSizedTheaterVerseSegments`.
  const { primaryLayer, clauses: clauseTexts } = splitPlainVerseIntoClauseTexts(verse, display);
  if (!primaryLayer || clauseTexts.length <= 1) {
    return [makeSingle()];
  }

  const totalWeight = clauseTexts.reduce(
    (sum, t) => sum + Math.max(1, Array.from(stripInlineGlosses(t) || t).length),
    0
  );
  const sliceRatio = (raw: string, startRatio: number, endRatio: number): string => {
    const chars = Array.from((raw || '').trim());
    if (chars.length === 0) return '';
    const s = Math.floor(startRatio * chars.length);
    const e = Math.min(chars.length, Math.max(s + 1, Math.round(endRatio * chars.length)));
    return chars.slice(s, e).join('').trim();
  };

  const segCount = clauseTexts.length;
  const out: TheaterVerseSegment[] = [];
  let accWeight = 0;
  for (let sIdx = 0; sIdx < segCount; sIdx++) {
    const cText = clauseTexts[sIdx];
    const w = Math.max(1, Array.from(stripInlineGlosses(cText) || cText).length);
    const startRatio = accWeight / Math.max(1, totalWeight);
    accWeight += w;
    const endRatio = accWeight / Math.max(1, totalWeight);

    const segDisplay: TheaterVerseDisplay = {
      siddham:
        primaryLayer === 'siddham' ? cText : sliceRatio(display.siddham, startRatio, endRatio),
      devanagari:
        primaryLayer === 'devanagari'
          ? cText
          : sliceRatio(display.devanagari, startRatio, endRatio),
      iast: sliceRatio(display.iast, startRatio, endRatio),
      modernPhoneticZh:
        primaryLayer === 'phonetic'
          ? cText
          : sliceRatio(display.modernPhoneticZh, startRatio, endRatio),
      classicalZh:
        primaryLayer === 'classical' ? cText : sliceRatio(display.classicalZh, startRatio, endRatio),
      meaningZh:
        primaryLayer === 'meaning' ? cText : sliceRatio(display.meaningZh, startRatio, endRatio),
      ...(display.tibetan?.trim()
        ? { tibetan: sliceRatio(display.tibetan, startRatio, endRatio) }
        : {}),
    };
    const syntheticVerse: DharaniVerse = {
      ...verse,
      id: `${verse.id}-seg-${sIdx}`,
      classicalTranslitZh: segDisplay.classicalZh,
      modernPhoneticZh: segDisplay.modernPhoneticZh,
      siddhamOriginal: segDisplay.siddham || undefined,
      devanagariOriginal: segDisplay.devanagari || undefined,
      meaningZh: segDisplay.meaningZh,
    };
    out.push({
      key: `${verse.id}-seg-${sIdx}`,
      verse: syntheticVerse,
      verseIdx,
      segmentIdx: sIdx,
      segmentCount: segCount,
      firstSylIndex: -1,
      lastSylIndex: -1,
      syllableCount: 0,
      display: segDisplay,
      plan: buildTheaterInterlinearPlan(syntheticVerse, segDisplay, layers),
    });
  }
  return out.length > 0 ? out : [makeSingle()];
}

/**
 * Splits a single verse into multi-script aligned `TheaterVerseSegment` slices of exact
 * `targetUnitsPerLine` syllables/characters (2..24) while preserving 1-to-1 alignment across
 * all 6 script layers (`悉昙`, `拼读`, `IAST`, `古汉`, `天城`, `释义`) for in-place recitation.
 */
export function buildCustomSizedTheaterVerseSegments(params: {
  verse: DharaniVerse;
  verseIdx: number;
  display: TheaterVerseDisplay;
  layers: TheaterStageLayerFlags;
  targetUnitsPerLine: number;
}): TheaterVerseSegment[] {
  const { verse, verseIdx, display, layers } = params;
  const safeTarget = Math.max(2, Math.min(24, Math.round(params.targetUnitsPerLine || 8)));

  // Case A: IAST-aligned Sanskrit / Pāli verse
  if (verse.iast && verse.iast.trim()) {
    const rawSyllables = analyzeSanskritProsody(verse.iast);
    const enrichedSyllables =
      rawSyllables.length > 0 ? enrichSyllablesWithPhonetics(rawSyllables) : [];

    if (enrichedSyllables.length > 0) {
      if (enrichedSyllables.length <= safeTarget) {
        const singlePlan = buildTheaterInterlinearPlan(verse, display, layers);
        return [
          {
            key: `${verse.id}-rc-${safeTarget}-0`,
            verse,
            verseIdx,
            segmentIdx: 0,
            segmentCount: 1,
            firstSylIndex: enrichedSyllables[0].index,
            lastSylIndex: enrichedSyllables[enrichedSyllables.length - 1].index,
            syllableCount: enrichedSyllables.length,
            display,
            plan: singlePlan,
          },
        ];
      }

      const ranges: Array<{ firstSylIndex: number; lastSylIndex: number }> = [];
      const breakAfterSyls = new Set<number>();
      for (let i = 0; i < enrichedSyllables.length; i += safeTarget) {
        const endIdx = Math.min(enrichedSyllables.length - 1, i + safeTarget - 1);
        ranges.push({
          firstSylIndex: enrichedSyllables[i].index,
          lastSylIndex: enrichedSyllables[endIdx].index,
        });
        if (endIdx < enrichedSyllables.length - 1) {
          breakAfterSyls.add(enrichedSyllables[endIdx].index);
        }
      }

      const basePlan = buildTheaterInterlinearPlan(verse, display, layers, {
        semanticBreakAfterSylIndices: breakAfterSyls,
        skipMeaningGrouping: true,
      });

      const meaningBuckets =
        basePlan.meaningTokens.length > 0
          ? distributeAlignedTokensToUnits(basePlan.meaningTokens, ranges)
          : null;
      const fallbackMeaningClauses =
        !meaningBuckets && display.meaningZh.trim()
          ? splitMeaningIntoClauses(display.meaningZh, 18)
          : [];

      const totalSyls = enrichedSyllables.length;
      const segCount = ranges.length;
      const segments: TheaterVerseSegment[] = [];
      let sylCursor = 0;
      let usedFallbackClauseIdx = 0;

      for (let sIdx = 0; sIdx < segCount; sIdx++) {
        const range = ranges[sIdx];
        const segUnits = basePlan.units.filter(
          (u) => u.firstSylIndex >= range.firstSylIndex && u.lastSylIndex <= range.lastSylIndex
        );
        if (segUnits.length === 0) continue;

        const segSyls = segUnits.flatMap((u) => u.syllables);
        const segSylCount = segSyls.length;

        let segMeaningTokens: AlignedTranslitToken[] = [];
        let segMeaningText = '';
        if (meaningBuckets) {
          segMeaningTokens = trimBoundaryMeaningTokens(meaningBuckets[sIdx] || []);
          segMeaningText = segMeaningTokens
            .map((t) => t.text)
            .join('')
            .replace(/^[\s，,；;、·]+|[\s，,；;、·]+$/g, '')
            .trim();
        } else if (
          fallbackMeaningClauses.length > 0 &&
          usedFallbackClauseIdx < fallbackMeaningClauses.length
        ) {
          const targetEnd =
            sIdx === segCount - 1
              ? fallbackMeaningClauses.length
              : Math.min(
                  fallbackMeaningClauses.length,
                  Math.round(
                    ((sylCursor + segSylCount) / Math.max(1, totalSyls)) *
                      fallbackMeaningClauses.length
                  )
                );
          if (targetEnd > usedFallbackClauseIdx) {
            segMeaningText = fallbackMeaningClauses.slice(usedFallbackClauseIdx, targetEnd).join('');
            usedFallbackClauseIdx = targetEnd;
          }
        }
        sylCursor += segSylCount;

        const segDisplay = reconstructSegmentDisplay(segUnits, basePlan, segMeaningText);
        const segPlan: TheaterInterlinearPlan = {
          ...basePlan,
          enrichedSyllables: segSyls,
          units: segUnits,
          meaningTokens: segMeaningTokens,
          interleaveMeaningInUnits: false,
          density: segSylCount >= 11 ? 'compact' : segSylCount >= 8 ? 'medium' : 'spacious',
        };

        segments.push({
          key: `${verse.id}-rc-${safeTarget}-${segments.length}`,
          verse,
          verseIdx,
          segmentIdx: segments.length,
          segmentCount: segCount,
          firstSylIndex: range.firstSylIndex,
          lastSylIndex: range.lastSylIndex,
          syllableCount: segSylCount,
          display: segDisplay,
          plan: segPlan,
        });
      }

      if (segments.length > 0) {
        const finalCount = segments.length;
        return segments.map((seg, idx) => ({
          ...seg,
          key: `${verse.id}-rc-${safeTarget}-${idx}`,
          segmentIdx: idx,
          segmentCount: finalCount,
        }));
      }
    }
  }

  // Case A2: Pure Tibetan verse — chunk by exact analyzed Tibetan syllable boundaries
  // so `display.tibetan`, romanization, Wylie, Chinese phonetics, and TTS stay 1-to-1 aligned.
  if (display.tibetan && !display.iast) {
    const tibSyls = analyzeTibetanSyllables(display.tibetan);
    if (tibSyls.length > 0) {
      const chunks: (typeof tibSyls)[] = [];
      for (let i = 0; i < tibSyls.length; i += safeTarget) {
        chunks.push(tibSyls.slice(i, i + safeTarget));
      }
      const out: TheaterVerseSegment[] = chunks.map((cSyls, sIdx) => {
        const tibText = cSyls
          .map((s) => `${s.leadingMark}${s.tibetan}${s.trailingMark}`)
          .join('')
          .trim();
        const latinText = cSyls.map((s) => s.phoneticLatin).join(' ');
        const wylieText = cSyls.map((s) => s.wylie).join(' ');
        const zhText = cSyls.map((s) => s.phoneticZh).join(' ');
        const ttsText = cSyls.map((s) => s.ttsIast).join(' ');
        const segDisplay: TheaterVerseDisplay = {
          siddham: '',
          devanagari: '',
          iast: '',
          modernPhoneticZh: zhText,
          classicalZh: '',
          meaningZh: sIdx === 0 ? display.meaningZh : '',
          tibetan: tibText,
          tibetanPhoneticLatin: latinText,
          tibetanWylie: wylieText,
        };
        const syntheticVerse: DharaniVerse = {
          ...verse,
          id: `${verse.id}-rc-${safeTarget}-${sIdx}`,
          diplomaticOriginal: tibText,
          tibetanPhoneticLatin: latinText,
          tibetanWylie: wylieText,
          tibetanTtsIast: ttsText,
          modernPhoneticZh: zhText,
          meaningZh: segDisplay.meaningZh,
        };
        return {
          key: syntheticVerse.id,
          verse: syntheticVerse,
          verseIdx,
          segmentIdx: sIdx,
          segmentCount: chunks.length,
          firstSylIndex: cSyls[0].index,
          lastSylIndex: cSyls[cSyls.length - 1].index,
          syllableCount: cSyls.length,
          display: segDisplay,
          plan: buildTheaterInterlinearPlan(syntheticVerse, segDisplay, layers),
        };
      });
      return out;
    }
  }

  // Case B: Non-IAST pure Chinese / Tibetan / Diplomatic verse — slice exact `safeTarget` characters
  const primaryLayer =
    (['classical', 'siddham', 'phonetic', 'devanagari', 'meaning'] as const).find(
      (id) => getLayerDisplayText(display, id).trim().length > 0
    ) || null;
  if (!primaryLayer) {
    const basePlan = buildTheaterInterlinearPlan(verse, display, layers);
    return [
      {
        key: `${verse.id}-rc-${safeTarget}-0`,
        verse,
        verseIdx,
        segmentIdx: 0,
        segmentCount: 1,
        firstSylIndex: -1,
        lastSylIndex: -1,
        syllableCount: 0,
        display,
        plan: basePlan,
      },
    ];
  }

  const primaryText = getLayerDisplayText(display, primaryLayer).trim();
  const compactPrimary = primaryText.replace(/\s+/g, '');
  const customChunks =
    countSpeakableChars(compactPrimary) <= safeTarget
      ? [compactPrimary]
      : splitBySpeakableBudget(compactPrimary, safeTarget);
  if (customChunks.length <= 1) {
    const basePlan = buildTheaterInterlinearPlan(verse, display, layers);
    return [
      {
        key: `${verse.id}-rc-${safeTarget}-0`,
        verse,
        verseIdx,
        segmentIdx: 0,
        segmentCount: 1,
        firstSylIndex: -1,
        lastSylIndex: -1,
        syllableCount: 0,
        display,
        plan: basePlan,
      },
    ];
  }

  const sliceField = (raw: string, startRatio: number, endRatio: number): string => {
    const chars = Array.from((raw || '').trim());
    if (chars.length === 0) return '';
    const s = Math.floor(startRatio * chars.length);
    const e = Math.min(chars.length, Math.max(s + 1, Math.round(endRatio * chars.length)));
    return chars.slice(s, e).join('').trim();
  };

  const segCount = customChunks.length;
  const out: TheaterVerseSegment[] = [];
  for (let sIdx = 0; sIdx < segCount; sIdx++) {
    const startRatio = sIdx / segCount;
    const endRatio = (sIdx + 1) / segCount;
    const segDisplay: TheaterVerseDisplay = {
      siddham:
        primaryLayer === 'siddham' ? customChunks[sIdx] : sliceField(display.siddham, startRatio, endRatio),
      devanagari:
        primaryLayer === 'devanagari'
          ? customChunks[sIdx]
          : sliceField(display.devanagari, startRatio, endRatio),
      iast: sliceField(display.iast, startRatio, endRatio),
      modernPhoneticZh:
        primaryLayer === 'phonetic'
          ? customChunks[sIdx]
          : sliceField(display.modernPhoneticZh, startRatio, endRatio),
      classicalZh:
        primaryLayer === 'classical'
          ? customChunks[sIdx]
          : sliceField(display.classicalZh, startRatio, endRatio),
      meaningZh:
        primaryLayer === 'meaning' ? customChunks[sIdx] : sliceField(display.meaningZh, startRatio, endRatio),
      ...(display.tibetan?.trim()
        ? { tibetan: sliceField(display.tibetan, startRatio, endRatio) }
        : {}),
    };
    const syntheticVerse: DharaniVerse = {
      ...verse,
      id: `${verse.id}-rc-${safeTarget}-${sIdx}`,
      classicalTranslitZh: segDisplay.classicalZh,
      modernPhoneticZh: segDisplay.modernPhoneticZh,
      siddhamOriginal: segDisplay.siddham || undefined,
      devanagariOriginal: segDisplay.devanagari || undefined,
      meaningZh: segDisplay.meaningZh,
    };
    out.push({
      key: `${verse.id}-rc-${safeTarget}-${sIdx}`,
      verse: syntheticVerse,
      verseIdx,
      segmentIdx: sIdx,
      segmentCount: segCount,
      firstSylIndex: -1,
      lastSylIndex: -1,
      syllableCount: 0,
      display: segDisplay,
      plan: buildTheaterInterlinearPlan(syntheticVerse, segDisplay, layers),
    });
  }
  return out;
}

/**
 * Computes the exact count of semantic single-line segments produced by
 * `buildSemanticTheaterVerseSegments` for one verse (pure, layout-independent, O(1) fast path).
 */
export function countSemanticTheaterVerseSegments(verse: DharaniVerse): number {
  if (verse.iast && verse.iast.trim()) {
    const rawSyllables = analyzeSanskritProsody(verse.iast);
    if (rawSyllables.length > 0) {
      const enrichedSyllables = enrichSyllablesWithPhonetics(rawSyllables);
      if (enrichedSyllables.length > 0) {
        const { ranges } = deriveSemanticSanskritRanges(verse.iast, enrichedSyllables);
        return Math.max(1, ranges.length);
      }
    }
  }
  const disp = resolveTheaterVerseDisplay(verse, false);
  const { primaryLayer, clauses } = splitPlainVerseIntoClauseTexts(verse, disp);
  if (!primaryLayer || clauses.length <= 1) return 1;
  return clauses.length;
}

const VERSE_SEGMENT_PREFIX_CACHE = new WeakMap<
  readonly DharaniVerse[],
  { prefix: number[]; computedUpTo: number }
>();

/**
 * Returns the exact 0-based canonical global semantic segment index of `(verseIdx, segmentIdx)`
 * across `verses`. Uses a lazy incremental WeakMap prefix-sum cache so stepping forward is O(1)
 * amortized and stepping/jumping backward to any earlier line is strictly O(1).
 */
export function resolveGlobalSemanticSegmentIndex(
  verses: readonly DharaniVerse[],
  verseIdx: number,
  segmentIdx: number
): number {
  if (verses.length === 0) return 0;
  const safeVerseIdx = Math.max(0, Math.min(verses.length - 1, verseIdx));
  let entry = VERSE_SEGMENT_PREFIX_CACHE.get(verses);
  if (!entry) {
    entry = { prefix: [0], computedUpTo: 0 };
    VERSE_SEGMENT_PREFIX_CACHE.set(verses, entry);
  }
  while (entry.computedUpTo < safeVerseIdx) {
    const v = verses[entry.computedUpTo];
    const cnt = v ? countSemanticTheaterVerseSegments(v) : 1;
    entry.prefix.push(entry.prefix[entry.computedUpTo] + Math.max(1, cnt));
    entry.computedUpTo++;
  }
  return entry.prefix[safeVerseIdx] + Math.max(0, segmentIdx);
}

/**
 * Builds the local semantic single-line MV stage window (preceding ghost lines, active focal
 * single-line phrase, and following ghost lines) by segmenting ONLY the local ~5 verses (O(1)).
 */
export function buildSemanticStageWindow(params: {
  verses: readonly DharaniVerse[];
  focusVerseIdx: number;
  focusSegmentIdx: number;
  layers: TheaterStageLayerFlags;
  prevCount?: number;
  nextCount?: number;
}): {
  items: TheaterStageWindowItem[];
  focalSegments: TheaterVerseSegment[];
  clampedSegmentIdx: number;
} {
  const {
    verses,
    focusVerseIdx,
    focusSegmentIdx,
    layers,
    prevCount = 2,
    nextCount = 3,
  } = params;

  if (verses.length === 0) {
    return { items: [], focalSegments: [], clampedSegmentIdx: 0 };
  }

  const safeVerseIdx = Math.max(0, Math.min(verses.length - 1, focusVerseIdx));
  const cache = new Map<number, TheaterVerseSegment[]>();
  const getVerseSegments = (vIdx: number): TheaterVerseSegment[] => {
    const hit = cache.get(vIdx);
    if (hit) return hit;
    const v = verses[vIdx];
    if (!v) return [];
    const disp = resolveTheaterVerseDisplay(v, false);
    const segs = buildSemanticTheaterVerseSegments({
      verse: v,
      verseIdx: vIdx,
      display: disp,
      layers,
    });
    cache.set(vIdx, segs);
    return segs;
  };

  const focalSegments = getVerseSegments(safeVerseIdx);
  if (focalSegments.length === 0) {
    return { items: [], focalSegments: [], clampedSegmentIdx: 0 };
  }

  // Negative sentinel (-1) means "land on the last segment of this verse" (when stepping backward)
  const clampedSegmentIdx =
    focusSegmentIdx < 0
      ? focalSegments.length - 1
      : Math.max(0, Math.min(focalSegments.length - 1, focusSegmentIdx));

  const prevReversed: TheaterVerseSegment[] = [];
  for (let s = clampedSegmentIdx - 1; s >= 0 && prevReversed.length < prevCount; s--) {
    prevReversed.push(focalSegments[s]);
  }
  for (
    let vIdx = safeVerseIdx - 1;
    vIdx >= Math.max(0, safeVerseIdx - 3) && prevReversed.length < prevCount;
    vIdx--
  ) {
    const segs = getVerseSegments(vIdx);
    for (let s = segs.length - 1; s >= 0 && prevReversed.length < prevCount; s--) {
      prevReversed.push(segs[s]);
    }
  }
  prevReversed.reverse();

  const nextList: TheaterVerseSegment[] = [];
  for (let s = clampedSegmentIdx + 1; s < focalSegments.length && nextList.length < nextCount; s++) {
    nextList.push(focalSegments[s]);
  }
  for (
    let vIdx = safeVerseIdx + 1;
    vIdx <= Math.min(verses.length - 1, safeVerseIdx + Math.max(3, nextCount)) &&
    nextList.length < nextCount;
    vIdx++
  ) {
    const segs = getVerseSegments(vIdx);
    for (let s = 0; s < segs.length && nextList.length < nextCount; s++) {
      nextList.push(segs[s]);
    }
  }

  const items: TheaterStageWindowItem[] = [
    ...prevReversed.map((seg, idx) => ({
      segment: seg,
      distance: idx - prevReversed.length,
    })),
    {
      segment: focalSegments[clampedSegmentIdx],
      distance: 0,
    },
    ...nextList.map((seg, idx) => ({
      segment: seg,
      distance: idx + 1,
    })),
  ];

  return {
    items,
    focalSegments,
    clampedSegmentIdx,
  };
}
