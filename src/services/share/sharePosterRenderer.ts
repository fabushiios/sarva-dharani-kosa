/**
 * src/services/share/sharePosterRenderer.ts
 *
 * High-DPI Mobile Portrait Poster Renderer (1080px wide) for Sarva-Dhāraṇī-Kośa:
 * - Strictly renders exact phone / social aspect ratios:
 *     - '9:16' -> 1080 × 1920 px (Standard Mobile Full-Screen Portrait)
 *     - '3:4'  -> 1080 × 1440 px (Social Carousel Portrait)
 * - Automatically paginates / splits long dhāraṇīs across multiple exact-ratio
 *   pages so users swipe/switch between pages without ever vertically scrolling
 *   or hitting browser Canvas height limits (e.g. 427-verse Śūraṅgama Mantra).
 * - Two-stage architecture:
 *     1. `planDharaniSharePosterPages(opts)` — fast layout & pagination plan
 *        (zero PNG encoding, O(V + B) complexity, safe for 400+ verses).
 *     2. `renderPlannedPosterPage(plan, pageIndex)` — on-demand high-DPI PNG
 *        rendering for any single page with immediate canvas backing disposal.
 * - Supports Xuan-Paper Light & Indigo-Gold Sūtra Dark themes, Verse-Row &
 *   Siddhaṃ Block Grid layouts, subscript phonetic markers `₍赫₎`, and crisp
 *   per-page ISO/IEC 18004 QR codes linking directly to online audio recitation.
 */

import type { DharaniEntry, DharaniVerse } from '../../types/kosaTypes';
import { resolveEffectiveVerseFields } from '../../core/provenance/fieldProvenance';
import { analyzeSanskritProsody } from '../../core/sanskrit/prosody';
import {
  enrichSyllablesWithPhonetics,
  parsePhoneticRichSegments,
  type PhoneticRichSegment,
} from '../../core/sanskrit/phoneticMapper';
import { iastToDevanagari, iastToSiddham } from '../../core/sanskrit/transliterator';
import {
  drawRoundedRectPath,
  encodeQrMatrix,
  renderQrToCanvas,
} from '../../core/share/qrCodeEncoder';
import { sanitizePosterFileBaseName } from '../../core/share/filenameSanitizer';
import {
  analyzeBuddhistChineseG2p,
  type HanSyllableToken,
} from '../../core/chinese/buddhistG2p';
import {
  shouldAnnotateHanToken,
  type ChantingBookRubyMode,
} from '../../core/share/chantingBookModel';
import { analyzeTibetanSyllables } from '../../core/tibetan/tibetanPhonology';
import { isTibetanDominantText, TIBETAN_CHAR_RE } from '../../core/tibetan/tibetanTextCleaner';

export { sanitizePosterFileBaseName };

export const OFFICIAL_WEBSITE_URL = 'https://sarvakosa.com';

export type PosterAspectRatio = '9:16' | '3:4';
export type PosterThemeId = 'xuan-light' | 'sutra-dark';
export type PosterLayoutStyle = 'compact-interlinear' | 'verse-rows' | 'siddham-blocks';

export type TextMeasureContext = Pick<CanvasRenderingContext2D, 'font' | 'measureText'>;

export interface ShareableSiddhamBlock {
  id: string;
  verseIndex: number;
  verseNumber: number;
  blockIndex: number;
  siddham: string;
  devanagari: string;
  iast: string;
  modernZh: string;
  classicalZh: string;
  ipa: string;
}

export interface PosterLayerSelection {
  showSiddham: boolean;
  showModernPhoneticZh: boolean;
  showPhoneticIastBracket: boolean;
  showIast: boolean;
  showDevanagari: boolean;
  showClassicalZh: boolean;
  showMeaningZh: boolean;
  showMeaningEn: boolean;
  showIpa: boolean;
  showBijaSeal: boolean;
  showHeaderMeta: boolean;
  showRainbowLineGuide?: boolean;
  /** Ren Hui Cao Tang (仁慧草堂) Ruby pinyin mode for Classical Chinese text (`all` | `overrides` | `off`) */
  hanRubyMode?: ChantingBookRubyMode;
}

export const DEFAULT_POSTER_LAYOUT_STYLE: PosterLayoutStyle = 'compact-interlinear';
export const DEFAULT_POSTER_THEME: PosterThemeId = 'xuan-light';
export const POSTER_RAINBOW_CYCLE_LENGTH = 6;

/**
 * Default content layers aligned with the compact interlinear chanting folio style:
 * Siddhaṃ + IAST + Modern Mandarin Phonetics (plus compact header metadata),
 * or Ren Hui Cao Tang full Ruby Classical Chinese for strictly Chinese-only entries.
 */
export function buildDefaultPosterLayers(isStrictChineseOnly: boolean): PosterLayerSelection {
  if (isStrictChineseOnly) {
    return {
      showSiddham: false,
      showModernPhoneticZh: false,
      showPhoneticIastBracket: false,
      showIast: false,
      showDevanagari: false,
      showClassicalZh: true,
      showMeaningZh: false,
      showMeaningEn: false,
      showIpa: false,
      showBijaSeal: false,
      showHeaderMeta: true,
      showRainbowLineGuide: true,
      hanRubyMode: 'all',
    };
  }
  return {
    showSiddham: true,
    showModernPhoneticZh: true,
    showPhoneticIastBracket: false,
    showIast: true,
    showDevanagari: false,
    showClassicalZh: false,
    showMeaningZh: false,
    showMeaningEn: false,
    showIpa: false,
    showBijaSeal: false,
    showHeaderMeta: true,
    showRainbowLineGuide: true,
    hanRubyMode: 'off',
  };
}

export interface RenderSharePosterOptions {
  entry: DharaniEntry;
  selectedVerseIndices: number[];
  selectedBlockIds: Set<string> | null;
  allBlocks: ShareableSiddhamBlock[];
  layers: PosterLayerSelection;
  ratio: PosterAspectRatio;
  theme: PosterThemeId;
  layoutStyle: PosterLayoutStyle;
  qrUrl: string;
  voiceLabelZh: string;
  modeLabelZh: string;
  /** Optional builder to tailor each split page's QR code to that page's starting verse. */
  buildPageQrUrl?: (firstVerseIndex: number, isSingleVersePage: boolean) => string;
}

export interface PosterPageSummary {
  pageIndex: number;
  pageNumber: number;
  totalPages: number;
  startVerseIndex: number;
  firstVerseNumber: number;
  lastVerseNumber: number;
  firstBlockNumber?: number;
  lastBlockNumber?: number;
  itemCount: number;
  rangeLabelZh: string;
  availableBodyHeight: number;
  usedBodyHeight: number;
}

export interface RenderedSharePoster {
  blob: Blob;
  dataUrl: string;
  width: number;
  height: number;
  pageIndex: number;
  pageNumber: number;
  totalPages: number;
  rangeLabelZh: string;
  truncatedVerseCount: number;
  fileName: string;
}

interface ThemePalette {
  bgTop: string;
  bgBottom: string;
  cardBg: string;
  cardElevated: string;
  borderOuter: string;
  borderInner: string;
  textPrimary: string;
  textSecondary: string;
  textMuted: string;
  vermilion: string;
  vermilionSoft: string;
  gold: string;
  goldSoft: string;
  lapis: string;
  jade: string;
  jadeSoft: string;
  sealBg: string;
  sealText: string;
  qrDark: string;
  compactSiddham: string;
  compactIast: string;
  compactPhonetic: string;
  compactPhoneticSub: string;
  compactMeaning: string;
  compactVerseNum: string;
  compactRule: string;
  rainbowFills: readonly [string, string, string, string, string, string];
  rainbowEdges: readonly [string, string, string, string, string, string];
}

const PALETTES: Record<PosterThemeId, ThemePalette> = {
  'xuan-light': {
    bgTop: '#faf6ee',
    bgBottom: '#f2eadb',
    cardBg: 'rgba(253, 251, 247, 0.93)',
    cardElevated: 'rgba(241, 234, 220, 0.9)',
    borderOuter: '#b88b3a',
    borderInner: 'rgba(158, 42, 43, 0.34)',
    textPrimary: '#1d1712',
    textSecondary: '#52453a',
    textMuted: '#7b6b5d',
    vermilion: '#9e2a2b',
    vermilionSoft: 'rgba(158, 42, 43, 0.09)',
    gold: '#8a5f14',
    goldSoft: 'rgba(176, 126, 36, 0.14)',
    lapis: '#1d4e6b',
    jade: '#1f5e3f',
    jadeSoft: 'rgba(35, 97, 66, 0.09)',
    sealBg: '#9e2a2b',
    sealText: '#fff8ee',
    qrDark: '#1c1510',
    compactSiddham: '#171310',
    compactIast: '#1d1814',
    compactPhonetic: '#1547b3',
    compactPhoneticSub: '#486ba6',
    compactMeaning: '#1a7d47',
    compactVerseNum: '#cf2929',
    compactRule: 'rgba(30, 122, 72, 0.34)',
    rainbowFills: [
      'rgba(253, 229, 234, 0.94)',
      'rgba(254, 236, 214, 0.94)',
      'rgba(252, 245, 200, 0.94)',
      'rgba(222, 246, 230, 0.94)',
      'rgba(222, 239, 253, 0.94)',
      'rgba(238, 228, 253, 0.94)',
    ],
    rainbowEdges: [
      'rgba(220, 62, 88, 0.80)',
      'rgba(228, 112, 18, 0.82)',
      'rgba(202, 170, 8, 0.84)',
      'rgba(28, 156, 80, 0.80)',
      'rgba(26, 126, 212, 0.80)',
      'rgba(128, 68, 214, 0.76)',
    ],
  },
  'sutra-dark': {
    bgTop: '#16120f',
    bgBottom: '#0f0c0a',
    cardBg: 'rgba(31, 26, 21, 0.93)',
    cardElevated: 'rgba(43, 36, 29, 0.92)',
    borderOuter: '#d4a64a',
    borderInner: 'rgba(223, 178, 91, 0.32)',
    textPrimary: '#f4ecde',
    textSecondary: '#cbbba3',
    textMuted: '#948370',
    vermilion: '#eb6b63',
    vermilionSoft: 'rgba(224, 93, 86, 0.16)',
    gold: '#e3b760',
    goldSoft: 'rgba(223, 178, 91, 0.16)',
    lapis: '#7ab8e3',
    jade: '#69c999',
    jadeSoft: 'rgba(94, 192, 144, 0.14)',
    sealBg: '#b63332',
    sealText: '#fff8ee',
    qrDark: '#19130e',
    compactSiddham: '#f5ede0',
    compactIast: '#efe2cb',
    compactPhonetic: '#77c2f5',
    compactPhoneticSub: '#a6d4f4',
    compactMeaning: '#6ed49e',
    compactVerseNum: '#f27068',
    compactRule: 'rgba(116, 198, 152, 0.28)',
    rainbowFills: [
      'rgba(116, 36, 58, 0.56)',
      'rgba(118, 64, 22, 0.56)',
      'rgba(104, 90, 22, 0.54)',
      'rgba(24, 92, 58, 0.54)',
      'rgba(26, 74, 118, 0.56)',
      'rgba(76, 48, 122, 0.56)',
    ],
    rainbowEdges: [
      'rgba(246, 86, 132, 0.86)',
      'rgba(250, 152, 58, 0.86)',
      'rgba(238, 210, 62, 0.86)',
      'rgba(64, 210, 134, 0.84)',
      'rgba(76, 178, 252, 0.86)',
      'rgba(176, 130, 250, 0.82)',
    ],
  },
};

export function resolvePosterRainbowColors(
  theme: PosterThemeId,
  lineIndex: number
): { colorIndex: number; fill: string; edge: string } {
  const palette = PALETTES[theme];
  const colorIndex =
    ((lineIndex % POSTER_RAINBOW_CYCLE_LENGTH) + POSTER_RAINBOW_CYCLE_LENGTH) %
    POSTER_RAINBOW_CYCLE_LENGTH;
  return {
    colorIndex,
    fill: palette.rainbowFills[colorIndex],
    edge: palette.rainbowEdges[colorIndex],
  };
}

function drawRainbowBandBackdrop(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  radius: number,
  edgeWidth: number,
  fill: string,
  edge: string
): void {
  if (w <= 0 || h <= 0) return;
  const r = Math.min(radius, h / 2, w / 2);
  ctx.save();
  ctx.beginPath();
  drawRoundedRectPath(ctx, x, y, w, h, r);
  ctx.fillStyle = fill;
  ctx.fill();
  if (edgeWidth > 0) {
    ctx.clip();
    ctx.fillStyle = edge;
    ctx.fillRect(x, y, edgeWidth, h);
  }
  ctx.restore();
}

const FONT_STACK_ZH_SERIF =
  "'Noto Serif SC', 'Songti SC', 'Source Han Serif SC', 'STSong', 'Sarva Rare Han', serif";
const FONT_STACK_ZH_SANS =
  "'Noto Sans SC', 'PingFang SC', 'Microsoft YaHei', 'Sarva Rare Han', sans-serif";
const FONT_STACK_SIDDHAM =
  "'Noto Sans Siddham', 'Noto Serif Devanagari', 'Sarva Rare Han', serif";
const FONT_STACK_TIBETAN =
  "'Noto Serif Tibetan', 'Kailasa', 'Microsoft Himalaya', serif";
const FONT_STACK_DEVANAGARI =
  "'Noto Serif Devanagari', 'Noto Sans Devanagari', 'Kohinoor Devanagari', serif";
const FONT_STACK_IAST =
  "'Gentium Plus', 'Charis SIL', 'Doulos SIL', 'Cambria', 'Lucida Grande', 'Segoe UI', 'DejaVu Sans', Georgia, serif";
const FONT_STACK_IPA =
  "'Gentium Plus', 'Charis SIL', 'Doulos SIL', 'Lucida Grande', 'Segoe UI', 'DejaVu Sans', 'Noto Sans', Georgia, serif";
const FONT_STACK_MONO = "'JetBrains Mono', 'Fira Code', monospace";

const BIJA_SEAL_MAP: Record<string, { siddham: string; iast: string }> = {
  'hrīḥ': { siddham: '\u{115AE}\u{115BF}\u{115A8}\u{115B1}\u{115BE}', iast: 'hrīḥ' },
  'bhrūṃ': { siddham: '\u{115A5}\u{115BF}\u{115A8}\u{115B3}\u{115BC}', iast: 'bhrūṃ' },
  'dhīḥ': { siddham: '\u{115A0}\u{115B1}\u{115BE}', iast: 'dhīḥ' },
  'hūṃ': { siddham: '\u{115AE}\u{115B3}\u{115BC}', iast: 'hūṃ' },
  'śrīṃ': { siddham: '\u{115AB}\u{115BF}\u{115A8}\u{115B1}\u{115BC}', iast: 'śrīṃ' },
  'oṃ': { siddham: '\u{1158C}\u{115BC}', iast: 'oṃ' },
};

function resolveEntryBijaSeal(entry: DharaniEntry): { siddham: string; iast: string } {
  const explicit = entry.bijaIast ? BIJA_SEAL_MAP[entry.bijaIast] : undefined;
  if (explicit) return explicit;
  const hay = `${entry.titleZh} ${entry.titleSanskritIast} ${entry.deityZh}`.toLowerCase();
  if (hay.includes('尊胜') || hay.includes('uṣṇīṣa') || hay.includes('佛顶')) return BIJA_SEAL_MAP['bhrūṃ'];
  if (hay.includes('观音') || hay.includes('大悲') || hay.includes('avalokite') || hay.includes('弥陀')) return BIJA_SEAL_MAP['hrīḥ'];
  if (hay.includes('文殊') || hay.includes('般若') || hay.includes('心经') || hay.includes('prajñā')) return BIJA_SEAL_MAP['dhīḥ'];
  if (hay.includes('金刚') || hay.includes('明王') || hay.includes('vajra') || hay.includes('百字')) return BIJA_SEAL_MAP['hūṃ'];
  if (hay.includes('吉祥') || hay.includes('lakṣmī')) return BIJA_SEAL_MAP['śrīṃ'];
  return BIJA_SEAL_MAP['oṃ'];
}

export function extractEntrySiddhamBlocks(
  entry: DharaniEntry,
  verseIndices: number[],
  showPhoneticIastBracket: boolean
): ShareableSiddhamBlock[] {
  const blocks: ShareableSiddhamBlock[] = [];

  for (const vIdx of verseIndices) {
    const verse = entry.verses[vIdx];
    if (!verse) continue;
    if (
      !(verse.iast && verse.iast.trim()) &&
      verse.diplomaticOriginal &&
      isTibetanDominantText(verse.diplomaticOriginal)
    ) {
      const tibSyls = analyzeTibetanSyllables(verse.diplomaticOriginal);
      tibSyls.forEach((s, gIdx) => {
        const tibText = `${s.leadingMark}${s.tibetan}${s.trailingMark}`.trim() || s.tibetan;
        blocks.push({
          id: `v${vIdx}-b${gIdx}`,
          verseIndex: vIdx,
          verseNumber: verse.index,
          blockIndex: gIdx,
          siddham: tibText,
          devanagari: s.wylie,
          iast: s.phoneticLatin,
          modernZh: showPhoneticIastBracket ? `${s.phoneticZh}(${s.phoneticLatin})` : s.phoneticZh,
          classicalZh: '',
          ipa: s.ipa,
        });
      });
      continue;
    }
    const enriched = enrichSyllablesWithPhonetics(analyzeSanskritProsody(verse.iast));
    if (enriched.length === 0) continue;

    // Group syllables by orthographic subword so Siddhaṃ & Devanāgarī conjunct ligatures remain intact
    const groups: Array<{
      key: number;
      iast: string;
      modernParts: string[];
      classicalZh: string;
      ipaParts: string[];
    }> = [];

    for (const syl of enriched) {
      const swKey = syl.subwordIndex ?? syl.wordIndex ?? syl.index;
      const modPiece = showPhoneticIastBracket ? `${syl.modernZh}(${syl.iast})` : syl.modernZh;
      const last = groups[groups.length - 1];
      if (last && last.key === swKey) {
        last.iast += syl.iast;
        last.modernParts.push(modPiece);
        last.classicalZh += syl.classicalZh;
        last.ipaParts.push(syl.ipa);
      } else {
        groups.push({
          key: swKey,
          iast: syl.iast,
          modernParts: [modPiece],
          classicalZh: syl.classicalZh,
          ipaParts: [syl.ipa],
        });
      }
    }

    // Preserve original Siddham tokens when matching count exists on the verse
    const origSiddhamTokens = verse.siddhamOriginal
      ? verse.siddhamOriginal
          .trim()
          .split(/\s+/)
          .filter((t) => t && t !== '|' && t !== '||' && t !== '\u{115C2}' && t !== '\u{115C3}')
      : [];

    groups.forEach((g, gIdx) => {
      const siddham =
        origSiddhamTokens.length === groups.length && origSiddhamTokens[gIdx]
          ? origSiddhamTokens[gIdx]
          : iastToSiddham(g.iast);
      blocks.push({
        id: `v${vIdx}-b${gIdx}`,
        verseIndex: vIdx,
        verseNumber: verse.index,
        blockIndex: gIdx,
        siddham: siddham || '\u{11580}',
        devanagari: iastToDevanagari(g.iast),
        iast: g.iast,
        modernZh: g.modernParts.join(''),
        classicalZh: g.classicalZh,
        ipa: g.ipaParts.join(' '),
      });
    });
  }

  return blocks;
}

/**
 * Truncates a single line of text with an ellipsis so it never exceeds `maxWidth`.
 */
function truncateSingleLine(
  ctx: TextMeasureContext,
  text: string,
  font: string,
  maxWidth: number
): string {
  const cleaned = text.replace(/\s+/g, ' ').trim();
  if (!cleaned) return '';
  ctx.font = font;
  if (ctx.measureText(cleaned).width <= maxWidth) return cleaned;

  const ellipsis = '…';
  const chars = Array.from(cleaned);
  let out = '';
  for (const ch of chars) {
    const candidate = out + ch + ellipsis;
    if (ctx.measureText(candidate).width > maxWidth) {
      break;
    }
    out += ch;
  }
  return out ? `${out.trimEnd()}${ellipsis}` : ellipsis;
}

/**
 * Wraps plain Unicode text (CJK, Siddhaṃ, Devanāgarī, or IAST) within `maxWidth` pixels.
 */
function wrapPlainTextLines(
  ctx: TextMeasureContext,
  text: string,
  font: string,
  maxWidth: number
): string[] {
  const cleaned = text.replace(/\s+/g, ' ').trim();
  if (!cleaned) return [];
  ctx.font = font;

  // Tokenize into space-separated chunks or CJK character units (including Ext-B–I) while keeping Latin/Indic words together
  const rawTokens =
    cleaned.match(
      /[\u4e00-\u9fff\u3400-\u4dbf\uf900-\ufaff\u{20000}-\u{323af}]|[｜|।॥]|[^\s\u4e00-\u9fff\u3400-\u4dbf\uf900-\ufaff\u{20000}-\u{323af}｜]+|\s+/gu
    ) || [cleaned];

  const lines: string[] = [];
  let current = '';

  const pushBrokenLongToken = (tok: string) => {
    let sub = '';
    for (const ch of Array.from(tok)) {
      const test = sub + ch;
      if (sub && ctx.measureText(test).width > maxWidth) {
        lines.push(sub);
        sub = ch;
      } else {
        sub = test;
      }
    }
    if (sub) current = sub;
  };

  const CLOSING_PUNCT_RE = /^[）)\]】》」』、，。！？：；,.;:!?]+$/;

  for (const tok of rawTokens) {
    if (!current && /^\s+$/.test(tok)) continue;
    const candidate = current + tok;
    if (ctx.measureText(candidate).width <= maxWidth) {
      current = candidate;
    } else if (current.trim() && CLOSING_PUNCT_RE.test(tok.trim())) {
      // Kinsoku: keep closing punctuation attached to current line instead of orphaning on next line
      lines.push((current.trimEnd() + tok.trim()).trimEnd());
      current = '';
    } else {
      if (current.trim()) {
        lines.push(current.trimEnd());
      }
      const trimmedTok = tok.trimStart();
      if (!trimmedTok) {
        current = '';
      } else if (ctx.measureText(trimmedTok).width > maxWidth) {
        current = '';
        pushBrokenLongToken(trimmedTok);
      } else {
        current = trimmedTok;
      }
    }
  }

  if (current.trim()) {
    lines.push(current.trimEnd());
  }
  return lines;
}

export interface AdaptiveTitleTier {
  maxLines: number;
  maxFontSize: number;
  minFontSize: number;
}

export interface FittedPosterTitle {
  fontSize: number;
  font: string;
  lineHeight: number;
  lines: string[];
}

/**
 * Adaptively fits a poster title completely within `maxWidth` by progressively shrinking font size
 * across tiers before adding lines, guaranteeing the entire title renders without `…` truncation.
 */
export function fitAdaptivePosterTitle(
  ctx: TextMeasureContext,
  text: string,
  options: {
    maxWidth: number;
    tiers: AdaptiveTitleTier[];
    buildFont: (fontSize: number) => string;
    lineHeightRatio: number;
    hardMinFontSize?: number;
  }
): FittedPosterTitle {
  const cleaned = text.replace(/\s+/g, ' ').trim();
  const { maxWidth, tiers, buildFont, lineHeightRatio } = options;
  const fallbackTier = tiers[tiers.length - 1] ?? {
    maxLines: 3,
    maxFontSize: 28,
    minFontSize: 16,
  };
  const hardMin = Math.max(10, Math.min(options.hardMinFontSize ?? 12, fallbackTier.minFontSize));

  if (!cleaned) {
    const fs = tiers[0]?.maxFontSize ?? fallbackTier.maxFontSize;
    return {
      fontSize: fs,
      font: buildFont(fs),
      lineHeight: Math.round(fs * lineHeightRatio),
      lines: [],
    };
  }

  for (const tier of tiers) {
    const startFs = Math.round(tier.maxFontSize);
    const endFs = Math.round(tier.minFontSize);
    for (let fs = startFs; fs >= endFs; fs--) {
      const font = buildFont(fs);
      const lines = wrapPlainTextLines(ctx, cleaned, font, maxWidth);
      if (lines.length <= tier.maxLines) {
        return {
          fontSize: fs,
          font,
          lineHeight: Math.round(fs * lineHeightRatio),
          lines,
        };
      }
    }
  }

  // Ultra-long title fallback: continue shrinking down to `hardMin` while preserving every character
  const startExtraFs = Math.max(hardMin, Math.round(fallbackTier.minFontSize) - 1);
  let chosenFs = hardMin;
  let chosenFont = buildFont(hardMin);
  let chosenLines = wrapPlainTextLines(ctx, cleaned, chosenFont, maxWidth);

  for (let fs = startExtraFs; fs >= hardMin; fs--) {
    const font = buildFont(fs);
    const lines = wrapPlainTextLines(ctx, cleaned, font, maxWidth);
    chosenFs = fs;
    chosenFont = font;
    chosenLines = lines;
    if (lines.length <= fallbackTier.maxLines + 1) {
      break;
    }
  }

  return {
    fontSize: chosenFs,
    font: chosenFont,
    lineHeight: Math.round(chosenFs * lineHeightRatio),
    lines: chosenLines,
  };
}

interface RichAtom {
  text: string;
  kind: PhoneticRichSegment['kind'];
  width: number;
}

/**
 * Tokenizes & wraps `梵音拼读` text containing `₍...₎` subscript segments without ever splitting a subscript group.
 */
function wrapPhoneticRichLines(
  ctx: TextMeasureContext,
  rawText: string,
  baseFontSize: number,
  maxWidth: number
): RichAtom[][] {
  const segments = parsePhoneticRichSegments(rawText);
  if (segments.length === 0) return [];

  const normalFont = `600 ${baseFontSize}px ${FONT_STACK_ZH_SANS}`;
  const subFont = `600 ${Math.round(baseFontSize * 0.72)}px ${FONT_STACK_ZH_SANS}`;
  const iastFont = `500 ${Math.round(baseFontSize * 0.86)}px ${FONT_STACK_IAST}`;

  const atoms: RichAtom[] = [];
  for (const seg of segments) {
    if (seg.kind === 'sub') {
      ctx.font = subFont;
      atoms.push({ text: seg.text, kind: 'sub', width: ctx.measureText(seg.text).width + 1 });
    } else if (seg.kind === 'iast') {
      ctx.font = iastFont;
      atoms.push({ text: seg.text, kind: 'iast', width: ctx.measureText(seg.text).width + 2 });
    } else {
      ctx.font = normalFont;
      const pieces =
        seg.text.match(
          /\s+|[-｜|]|[\u4e00-\u9fff\u3400-\u4dbf]|[^\s-｜|\u4e00-\u9fff\u3400-\u4dbf]+/g
        ) || [seg.text];
      for (const p of pieces) {
        atoms.push({ text: p, kind: 'normal', width: ctx.measureText(p).width });
      }
    }
  }

  const lines: RichAtom[][] = [];
  let curLine: RichAtom[] = [];
  let curW = 0;

  for (let i = 0; i < atoms.length; i++) {
    const atom = atoms[i];
    if (curLine.length === 0 && /^\s+$/.test(atom.text)) continue;

    if (curW + atom.width <= maxWidth || curLine.length === 0) {
      curLine.push(atom);
      curW += atom.width;
    } else {
      lines.push(curLine);
      if (/^\s+$/.test(atom.text)) {
        curLine = [];
        curW = 0;
      } else {
        curLine = [atom];
        curW = atom.width;
      }
    }
  }
  if (curLine.length > 0) {
    lines.push(curLine);
  }
  return lines;
}

/**
 * Parses and measures a single unbroken phonetic word (with `₍...₎` subscripts and optional `(iast)`).
 */
function measurePhoneticSingleLine(
  ctx: TextMeasureContext,
  rawText: string,
  baseFontSize: number
): { atoms: RichAtom[]; width: number } {
  const segments = parsePhoneticRichSegments(rawText);
  if (segments.length === 0) return { atoms: [], width: 0 };

  const normalFont = `600 ${baseFontSize}px ${FONT_STACK_ZH_SANS}`;
  const subFont = `600 ${Math.round(baseFontSize * 0.72)}px ${FONT_STACK_ZH_SANS}`;
  const iastFont = `500 ${Math.round(baseFontSize * 0.86)}px ${FONT_STACK_IAST}`;

  const atoms: RichAtom[] = [];
  let totalW = 0;
  for (const seg of segments) {
    if (seg.kind === 'sub') {
      ctx.font = subFont;
      const w = ctx.measureText(seg.text).width + 1;
      atoms.push({ text: seg.text, kind: 'sub', width: w });
      totalW += w;
    } else if (seg.kind === 'iast') {
      ctx.font = iastFont;
      const w = ctx.measureText(seg.text).width + 2;
      atoms.push({ text: seg.text, kind: 'iast', width: w });
      totalW += w;
    } else {
      ctx.font = normalFont;
      const w = ctx.measureText(seg.text).width;
      atoms.push({ text: seg.text, kind: 'normal', width: w });
      totalW += w;
    }
  }
  return { atoms, width: Math.ceil(totalW) };
}

function drawPhoneticRichLine(
  ctx: CanvasRenderingContext2D,
  line: RichAtom[],
  x: number,
  baselineY: number,
  baseFontSize: number,
  mainColor: string,
  subColor: string,
  maxWidth?: number
): void {
  const normalFont = `600 ${baseFontSize}px ${FONT_STACK_ZH_SANS}`;
  const subFont = `600 ${Math.round(baseFontSize * 0.72)}px ${FONT_STACK_ZH_SANS}`;
  const iastFont = `500 ${Math.round(baseFontSize * 0.86)}px ${FONT_STACK_IAST}`;

  const rawWidth = line.reduce((s, a) => s + a.width, 0);
  const needsScale = Boolean(maxWidth && rawWidth > maxWidth && rawWidth > 0);

  ctx.save();
  let cursorX = x;
  let drawBaseY = baselineY;
  if (needsScale && maxWidth) {
    ctx.translate(x, baselineY);
    ctx.scale(maxWidth / rawWidth, 1);
    cursorX = 0;
    drawBaseY = 0;
  }

  for (const atom of line) {
    if (atom.kind === 'sub') {
      ctx.font = subFont;
      ctx.fillStyle = subColor;
      ctx.fillText(atom.text, cursorX, drawBaseY + Math.round(baseFontSize * 0.14));
      cursorX += atom.width;
    } else if (atom.kind === 'iast') {
      ctx.font = iastFont;
      ctx.fillStyle = subColor;
      ctx.fillText(atom.text, cursorX, drawBaseY);
      cursorX += atom.width;
    } else {
      ctx.font = normalFont;
      ctx.fillStyle = mainColor;
      ctx.fillText(atom.text, cursorX, drawBaseY);
      cursorX += atom.width;
    }
  }
  ctx.restore();
}

type PreparedVerseRow =
  | {
      kind: 'plain';
      label: string;
      lines: string[];
      font: string;
      lineHeight: number;
      color: string;
      bg?: string;
      accentColor?: string;
    }
  | {
      kind: 'phonetic';
      label: string;
      richLines: RichAtom[][];
      fontSize: number;
      lineHeight: number;
      color: string;
      subColor: string;
      bg: string;
      accentColor: string;
    }
  | {
      kind: 'han-ruby';
      label: string;
      rubyLines: PosterHanRubyAtom[][];
      baseFs: number;
      rubyFs: number;
      lineHeight: number;
      baseColor: string;
      bg: string;
      accentColor: string;
    };

export interface PosterHanRubyAtom {
  token: HanSyllableToken;
  showRuby: boolean;
  width: number;
  badgeWidth: number;
  badgeText?: string;
}

function measurePosterHanRubyAtoms(
  ctx: TextMeasureContext,
  text: string,
  rubyMode: ChantingBookRubyMode,
  baseFs: number,
  rubyFs: number,
  isMantraContext?: boolean
): { atoms: PosterHanRubyAtom[]; totalWidth: number; hasAnyRuby: boolean } {
  const g2p = analyzeBuddhistChineseG2p(
    text,
    typeof isMantraContext === 'boolean' ? { isMantraContext } : undefined
  );
  const baseFont = `600 ${baseFs}px ${FONT_STACK_ZH_SERIF}`;
  const rubyFont = `600 ${rubyFs}px ${FONT_STACK_ZH_SANS}`;
  const glossFs = Math.max(12, Math.round(baseFs * 0.44));
  const glossFont = `600 ${glossFs}px ${FONT_STACK_ZH_SANS}`;

  const atoms: PosterHanRubyAtom[] = [];
  let totalWidth = 0;
  let hasAnyRuby = false;

  for (const tok of g2p.tokens) {
    if (tok.isGloss) {
      const label = tok.glossLabel || tok.char;
      ctx.font = glossFont;
      const tw = Math.ceil(ctx.measureText(label).width);
      const padX = tok.glossKind === 'verse-num' ? 12 : 14;
      const minW = tok.glossKind === 'verse-num' ? Math.round(baseFs * 0.72) : 24;
      const badgeW = Math.max(minW, tw + padX);
      const adv = badgeW + 6;
      atoms.push({
        token: tok,
        showRuby: false,
        width: adv,
        badgeWidth: badgeW,
        badgeText: label,
      });
      totalWidth += adv;
      continue;
    }

    const showRuby = shouldAnnotateHanToken(tok, rubyMode);
    if (showRuby) hasAnyRuby = true;
    ctx.font = baseFont;
    const baseW = Math.ceil(ctx.measureText(tok.char).width);
    let rubyW = 0;
    if (showRuby && rubyFs > 0) {
      ctx.font = rubyFont;
      rubyW = Math.ceil(ctx.measureText(tok.pinyinMarked).width) + 5;
    }
    const adv = tok.isHan
      ? Math.max(baseW + 3, rubyW) + (rubyMode !== 'off' ? 4 : 1)
      : tok.char === ' '
        ? Math.round(baseFs * 0.36)
        : Math.max(baseW + 2, Math.round(baseFs * 0.45));

    atoms.push({
      token: tok,
      showRuby,
      width: adv,
      badgeWidth: 0,
    });
    totalWidth += adv;
  }

  return { atoms, totalWidth, hasAnyRuby };
}

function wrapPosterHanRubyAtoms(
  atoms: readonly PosterHanRubyAtom[],
  maxWidth: number
): PosterHanRubyAtom[][] {
  const lines: PosterHanRubyAtom[][] = [];
  let cur: PosterHanRubyAtom[] = [];
  let curW = 0;
  for (const a of atoms) {
    if (cur.length === 0 && !a.token.isGloss && a.token.char === ' ') continue;
    const isSticky =
      a.token.isGloss || (!a.token.isHan && /^[，。！？；：、」』”’》）】,.!?;:]$/u.test(a.token.char));
    if (cur.length > 0 && curW + a.width > maxWidth && !(isSticky && curW + a.width <= maxWidth + 36)) {
      lines.push(cur);
      cur = [];
      curW = 0;
      if (!a.token.isGloss && a.token.char === ' ') continue;
    }
    cur.push(a);
    curW += a.width;
  }
  if (cur.length > 0) lines.push(cur);
  return lines;
}

function drawPosterHanRubyLine(
  ctx: CanvasRenderingContext2D,
  atoms: readonly PosterHanRubyAtom[],
  startX: number,
  rowTopY: number,
  baseFs: number,
  rubyFs: number,
  palette: ThemePalette,
  theme: PosterThemeId,
  baseColor: string,
  justifyWidth?: number
): number {
  const hasRuby = rubyFs > 0 && atoms.some((a) => a.showRuby);
  const rubyBaseY = rowTopY + rubyFs + 2;
  const charBaseY = rowTopY + (hasRuby ? rubyFs + 8 : 3) + baseFs;

  const baseFont = `600 ${baseFs}px ${FONT_STACK_ZH_SERIF}`;
  const rubyFont = `600 ${rubyFs}px ${FONT_STACK_ZH_SANS}`;
  const rubyBoldFont = `700 ${rubyFs}px ${FONT_STACK_ZH_SANS}`;
  const glossFs = Math.max(12, Math.round(baseFs * 0.44));
  const glossFont = `600 ${glossFs}px ${FONT_STACK_ZH_SANS}`;
  const isDark = theme === 'sutra-dark';

  // Gentle edge-to-edge justification on wrapped non-final paragraph lines so left & right margins align cleanly
  let extraGap = 0;
  if (justifyWidth && atoms.length > 2) {
    let rawW = 0;
    for (const a of atoms) rawW += a.width;
    if (rawW >= justifyWidth * 0.72 && rawW < justifyWidth) {
      extraGap = Math.min(8, (justifyWidth - rawW) / (atoms.length - 1));
    }
  }

  let cx = startX;
  ctx.save();
  for (let i = 0; i < atoms.length; i++) {
    const atom = atoms[i];
    const tok = atom.token;
    const gapAfter = i < atoms.length - 1 ? extraGap : 0;
    if (tok.isGloss) {
      const bw = atom.badgeWidth;
      const bh = Math.round(glossFs * 1.52);
      const bx = cx + 2;
      const by = charBaseY - bh - Math.round(baseFs * 0.14);
      const r = tok.glossKind === 'verse-num' ? bh / 2 : 5;

      let fill = isDark ? 'rgba(255,255,255,0.08)' : 'rgba(120,96,68,0.08)';
      let stroke = isDark ? 'rgba(255,240,210,0.24)' : 'rgba(120,96,68,0.32)';
      let fg = isDark ? 'rgba(236,224,200,0.88)' : '#6e5840';
      if (tok.glossKind === 'verse-num') {
        fill = isDark ? 'rgba(212,169,90,0.16)' : 'rgba(176,122,46,0.12)';
        stroke = isDark ? 'rgba(212,169,90,0.42)' : 'rgba(164,110,42,0.42)';
        fg = isDark ? '#f4dba6' : '#8a5f14';
      } else if (tok.glossKind === 'conjunct') {
        fill = isDark ? 'rgba(217,132,43,0.2)' : 'rgba(196,78,32,0.1)';
        stroke = isDark ? 'rgba(246,202,124,0.45)' : 'rgba(196,78,32,0.38)';
        fg = isDark ? '#f6ca7c' : '#9e3a16';
      } else if (tok.glossKind === 'elongate') {
        fill = isDark ? 'rgba(54,178,138,0.18)' : 'rgba(23,107,83,0.1)';
        stroke = isDark ? 'rgba(142,224,196,0.42)' : 'rgba(23,107,83,0.38)';
        fg = isDark ? '#8ee0c4' : '#176b53';
      }

      ctx.fillStyle = fill;
      ctx.strokeStyle = stroke;
      ctx.lineWidth = 1.1;
      ctx.beginPath();
      drawRoundedRectPath(ctx, bx, by, bw, bh, r);
      ctx.fill();
      ctx.stroke();

      ctx.fillStyle = fg;
      ctx.font = glossFont;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(atom.badgeText || tok.char, bx + bw / 2, by + bh / 2 + 0.5);
      cx += atom.width + gapAfter;
      continue;
    }

    const midX = cx + atom.width / 2;
    if (atom.showRuby && rubyFs > 0) {
      ctx.font = tok.isBuddhistOverride ? rubyBoldFont : rubyFont;
      ctx.fillStyle = tok.isBuddhistOverride ? palette.vermilion : palette.textSecondary;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'alphabetic';
      ctx.fillText(tok.pinyinMarked, midX, rubyBaseY);
    }

    ctx.font = baseFont;
    ctx.fillStyle = tok.isBuddhistOverride && atom.showRuby ? palette.vermilion : baseColor;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'alphabetic';
    ctx.fillText(tok.char, midX, charBaseY);
    cx += atom.width + gapAfter;
  }
  ctx.restore();
  return cx - startX;
}

interface PreparedVerseCard {
  verseIndex: number;
  verseNumber: number;
  rows: PreparedVerseRow[];
  totalHeight: number;
  showBadgeHeader: boolean;
  continuationPart?: number;
  continuationTotal?: number;
}

function computeVerseRowHeight(r: PreparedVerseRow, scale: number): number {
  const labelLineH = Math.round(20 * scale);
  if (r.kind === 'phonetic') {
    const boxH = r.richLines.length * r.lineHeight + Math.round(14 * scale);
    return labelLineH + boxH + Math.round(10 * scale);
  }
  if (r.kind === 'han-ruby') {
    const boxH = r.rubyLines.length * r.lineHeight + Math.round(14 * scale);
    return labelLineH + boxH + Math.round(10 * scale);
  }
  if (r.bg) {
    const boxH = r.lines.length * r.lineHeight + Math.round(14 * scale);
    return labelLineH + boxH + Math.round(10 * scale);
  }
  return labelLineH + r.lines.length * r.lineHeight + Math.round(10 * scale);
}

function computeVerseCardHeight(
  rows: PreparedVerseRow[],
  showBadgeHeader: boolean,
  scale: number
): number {
  const padTop = Math.round(22 * scale);
  const padBottom = Math.round(16 * scale);
  const badgeH = showBadgeHeader ? Math.round(34 * scale) : 0;
  let rowsH = 0;
  for (const r of rows) {
    rowsH += computeVerseRowHeight(r, scale);
  }
  return padTop + badgeH + rowsH + padBottom;
}

/**
 * Splits a single oversized verse card (taller than an entire empty page's body height)
 * into clean continuation sub-cards so no verse can ever overflow into the QR footer.
 */
function splitOversizedVerseCard(
  card: PreparedVerseCard,
  firstBudgetH: number,
  contBudgetH: number,
  scale: number
): PreparedVerseCard[] {
  const parts: PreparedVerseRow[][] = [];
  let currentRows: PreparedVerseRow[] = [];
  let currentBudget = firstBudgetH;

  const flushCurrent = () => {
    if (currentRows.length > 0) {
      parts.push(currentRows);
      currentRows = [];
      currentBudget = contBudgetH;
    }
  };

  const padTop = Math.round(22 * scale);
  const padBottom = Math.round(16 * scale);
  const badgeH = Math.round(34 * scale);
  const labelLineH = Math.round(20 * scale);

  for (const row of card.rows) {
    const candidateRows = [...currentRows, row];
    if (computeVerseCardHeight(candidateRows, true, scale) <= currentBudget) {
      currentRows = candidateRows;
      continue;
    }

    flushCurrent();

    if (computeVerseCardHeight([row], true, scale) <= currentBudget) {
      currentRows = [row];
      continue;
    }

    // Even a single row exceeds the full page budget: split its wrapped lines cleanly.
    const rowChromeH =
      row.kind === 'phonetic' || row.kind === 'han-ruby' || row.bg
        ? labelLineH + Math.round(24 * scale)
        : labelLineH + Math.round(10 * scale);
    const totalLines =
      row.kind === 'phonetic'
        ? row.richLines.length
        : row.kind === 'han-ruby'
          ? row.rubyLines.length
          : row.lines.length;
    let cursor = 0;

    while (cursor < totalLines) {
      const availForLines = Math.max(
        row.lineHeight,
        currentBudget - padTop - badgeH - padBottom - rowChromeH
      );
      const maxLines = Math.max(1, Math.floor(availForLines / row.lineHeight));
      const sliceEnd = Math.min(totalLines, cursor + maxLines);

      const slicedRow: PreparedVerseRow =
        row.kind === 'phonetic'
          ? {
              ...row,
              richLines: row.richLines.slice(cursor, sliceEnd),
            }
          : row.kind === 'han-ruby'
            ? {
                ...row,
                rubyLines: row.rubyLines.slice(cursor, sliceEnd),
              }
            : {
                ...row,
                lines: row.lines.slice(cursor, sliceEnd),
              };

      parts.push([slicedRow]);
      currentBudget = contBudgetH;
      cursor = sliceEnd;
    }
  }

  flushCurrent();

  const totalParts = parts.length;
  return parts.map((rows, idx) => ({
    verseIndex: card.verseIndex,
    verseNumber: card.verseNumber,
    rows,
    showBadgeHeader: true,
    totalHeight: computeVerseCardHeight(rows, true, scale),
    continuationPart: totalParts > 1 ? idx + 1 : undefined,
    continuationTotal: totalParts > 1 ? totalParts : undefined,
  }));
}

function buildPreparedVerseCards(
  ctx: TextMeasureContext,
  opts: RenderSharePosterOptions,
  palette: ThemePalette,
  scale: number,
  cardInnerWidth: number
): PreparedVerseCard[] {
  const cards: PreparedVerseCard[] = [];
  const selectedBlockSet = opts.selectedBlockIds;

  // O(V + B) index of blocks by verseIndex (critical for 400+ verse dhāraṇīs)
  const blocksByVerse = new Map<number, ShareableSiddhamBlock[]>();
  for (const blk of opts.allBlocks) {
    let list = blocksByVerse.get(blk.verseIndex);
    if (!list) {
      list = [];
      blocksByVerse.set(blk.verseIndex, list);
    }
    list.push(blk);
  }

  for (const vIdx of opts.selectedVerseIndices) {
    const verse: DharaniVerse | undefined = opts.entry.verses[vIdx];
    if (!verse) continue;

    const verseBlocks = blocksByVerse.get(vIdx) ?? [];
    const activeBlocks = selectedBlockSet
      ? verseBlocks.filter((b) => selectedBlockSet.has(b.id))
      : verseBlocks;

    if (selectedBlockSet && verseBlocks.length > 0 && activeBlocks.length === 0) {
      continue;
    }

    const isPartialVerse =
      selectedBlockSet !== null &&
      verseBlocks.length > 0 &&
      activeBlocks.length < verseBlocks.length;

    const eff = resolveEffectiveVerseFields(verse, opts.layers.showPhoneticIastBracket);

    const siddhamStr = isPartialVerse
      ? activeBlocks.map((b) => b.siddham).join(' ')
      : eff.siddhamText;
    const devanagariStr = isPartialVerse
      ? activeBlocks.map((b) => b.devanagari).join(' ')
      : eff.devanagariText;
    const iastStr = isPartialVerse ? activeBlocks.map((b) => b.iast).join(' ') : eff.iastText;
    const modernStr = isPartialVerse
      ? activeBlocks.map((b) => b.modernZh).join(' ')
      : eff.modernPhoneticZh;
    const classicalStr =
      eff.classicalTranslitOrigin !== 'derived-reference' ? eff.classicalTranslitZh : '';
    const ipaStr = isPartialVerse ? activeBlocks.map((b) => b.ipa).join(' ') : eff.ipaText;

    const rows: PreparedVerseRow[] = [];
    const textWrapW = cardInnerWidth - 48;

    if (opts.layers.showSiddham && siddhamStr.trim()) {
      const fSize = Math.round(44 * scale);
      const isTibStr = TIBETAN_CHAR_RE.test(siddhamStr);
      const font = `400 ${fSize}px ${isTibStr ? FONT_STACK_TIBETAN : FONT_STACK_SIDDHAM}`;
      const lines = wrapPlainTextLines(ctx, siddhamStr, font, textWrapW);
      if (lines.length > 0) {
        rows.push({
          kind: 'plain',
          label: isTibStr ? '藏文原典' : '悉昙梵字',
          lines,
          font,
          lineHeight: Math.round(fSize * (isTibStr ? 1.75 : 1.48)),
          color: palette.vermilion,
        });
      }
    }

    if (opts.layers.showDevanagari && devanagariStr.trim()) {
      const fSize = Math.round(33 * scale);
      const font = `600 ${fSize}px ${FONT_STACK_DEVANAGARI}`;
      const lines = wrapPlainTextLines(ctx, devanagariStr, font, textWrapW);
      if (lines.length > 0) {
        rows.push({
          kind: 'plain',
          label: '天城梵文',
          lines,
          font,
          lineHeight: Math.round(fSize * 1.46),
          color: palette.textPrimary,
        });
      }
    }

    if (opts.layers.showIast && iastStr.trim()) {
      const fSize = Math.round(29 * scale);
      const font = `600 ${fSize}px ${FONT_STACK_IAST}`;
      const lines = wrapPlainTextLines(ctx, iastStr, font, textWrapW);
      if (lines.length > 0) {
        rows.push({
          kind: 'plain',
          label: '梵文 IAST',
          lines,
          font,
          lineHeight: Math.round(fSize * 1.42),
          color: palette.lapis,
        });
      }
    }

    if (opts.layers.showModernPhoneticZh && modernStr.trim()) {
      const fSize = Math.round(28 * scale);
      const richLines = wrapPhoneticRichLines(ctx, modernStr, fSize, textWrapW - 22);
      if (richLines.length > 0) {
        rows.push({
          kind: 'phonetic',
          label: '梵音拼读',
          richLines,
          fontSize: fSize,
          lineHeight: Math.round(fSize * 1.52),
          color: palette.jade,
          subColor: palette.textSecondary,
          bg: palette.jadeSoft,
          accentColor: palette.jade,
        });
      }
    }

    if (opts.layers.showClassicalZh && classicalStr.trim()) {
      const fSize = Math.round(28 * scale);
      const hanRubyMode: ChantingBookRubyMode = opts.layers.hanRubyMode ?? 'off';
      const isChineseOnlyEntry =
        !siddhamStr.trim() && !devanagariStr.trim() && !iastStr.trim() && !modernStr.trim();
      const rubyFs = hanRubyMode === 'off' ? 0 : Math.round(14 * scale);
      const isMantraCtx = verse.hanClauseKind === 'dharani' ? true : undefined;
      const measured = measurePosterHanRubyAtoms(
        ctx,
        classicalStr,
        hanRubyMode,
        fSize,
        rubyFs,
        isMantraCtx
      );
      const hasGloss = measured.atoms.some((a) => a.token.isGloss);
      if (hanRubyMode !== 'off' || hasGloss) {
        const rubyLines = wrapPosterHanRubyAtoms(measured.atoms, textWrapW - 22);
        if (rubyLines.length > 0) {
          const effectiveRubyFs = measured.hasAnyRuby ? rubyFs : 0;
          rows.push({
            kind: 'han-ruby',
            label:
              hanRubyMode === 'all'
                ? '佛经原文 · 全字注音'
                : hanRubyMode === 'overrides'
                  ? '佛经原文 · 难字审音'
                  : isChineseOnlyEntry
                    ? '佛经原文'
                    : '古汉语音译',
            rubyLines,
            baseFs: fSize,
            rubyFs: effectiveRubyFs,
            lineHeight:
              effectiveRubyFs > 0
                ? Math.round(fSize + effectiveRubyFs + 18 * scale)
                : Math.round(fSize * 1.48),
            baseColor: isChineseOnlyEntry ? palette.textPrimary : palette.vermilion,
            bg: palette.vermilionSoft,
            accentColor: palette.vermilion,
          });
        }
      } else {
        const font = `700 ${fSize}px ${FONT_STACK_ZH_SERIF}`;
        const lines = wrapPlainTextLines(ctx, classicalStr, font, textWrapW - 22);
        if (lines.length > 0) {
          rows.push({
            kind: 'plain',
            label: isChineseOnlyEntry ? '佛经原文' : '古汉语音译',
            lines,
            font,
            lineHeight: Math.round(fSize * 1.48),
            color: palette.vermilion,
            bg: palette.vermilionSoft,
            accentColor: palette.vermilion,
          });
        }
      }
    }

    if (opts.layers.showIpa && ipaStr.trim()) {
      const fSize = Math.round(23 * scale);
      const font = `400 ${fSize}px ${FONT_STACK_IPA}`;
      const lines = wrapPlainTextLines(ctx, `/${ipaStr}/`, font, textWrapW);
      if (lines.length > 0) {
        rows.push({
          kind: 'plain',
          label: '国际音标 IPA',
          lines,
          font,
          lineHeight: Math.round(fSize * 1.38),
          color: palette.textSecondary,
        });
      }
    }

    if (opts.layers.showMeaningZh && eff.meaningZh.trim()) {
      const fSize = Math.round(25 * scale);
      const font = `500 ${fSize}px ${FONT_STACK_ZH_SERIF}`;
      const lines = wrapPlainTextLines(ctx, `意译：${eff.meaningZh}`, font, textWrapW - 22);
      if (lines.length > 0) {
        rows.push({
          kind: 'plain',
          label: '汉文意译',
          lines,
          font,
          lineHeight: Math.round(fSize * 1.46),
          color: palette.textPrimary,
          bg: palette.goldSoft,
          accentColor: palette.gold,
        });
      }
    }

    if (opts.layers.showMeaningEn && eff.meaningEn.trim()) {
      const fSize = Math.round(22 * scale);
      const font = `400 italic ${fSize}px ${FONT_STACK_IAST}`;
      const lines = wrapPlainTextLines(ctx, eff.meaningEn, font, textWrapW);
      if (lines.length > 0) {
        rows.push({
          kind: 'plain',
          label: 'English',
          lines,
          font,
          lineHeight: Math.round(fSize * 1.4),
          color: palette.textSecondary,
        });
      }
    }

    if (rows.length === 0) continue;

    const showBadgeHeader = opts.selectedVerseIndices.length > 1 || verse.index > 1;
    cards.push({
      verseIndex: vIdx,
      verseNumber: verse.index,
      rows,
      showBadgeHeader,
      totalHeight: computeVerseCardHeight(rows, showBadgeHeader, scale),
    });
  }

  return cards;
}

interface GridMetrics {
  cols: number;
  tileW: number;
  tileH: number;
  gap: number;
}

function computeGridMetrics(
  blockCount: number,
  layers: PosterLayerSelection,
  innerWidth: number,
  scale: number
): GridMetrics {
  const cols = blockCount <= 4 ? 2 : 3;
  const gap = Math.round(18 * scale);
  const tileW = Math.floor((innerWidth - gap * (cols - 1)) / cols);
  let tileH = Math.round(52 * scale);
  if (layers.showSiddham) tileH += Math.round(82 * scale);
  if (layers.showDevanagari) tileH += Math.round(40 * scale);
  if (layers.showModernPhoneticZh) tileH += Math.round(42 * scale);
  if (layers.showIast) tileH += Math.round(36 * scale);
  if (layers.showIpa) tileH += Math.round(30 * scale);
  tileH = Math.max(Math.round(136 * scale), tileH);
  return { cols, tileW, tileH, gap };
}

export interface CompactTypography {
  siddhamFs: number;
  siddhamSlot: number;
  devaFs: number;
  devaSlot: number;
  iastFs: number;
  iastSlot: number;
  phonFs: number;
  phonSlot: number;
  classicalFs: number;
  classicalSlot: number;
  ipaFs: number;
  ipaSlot: number;
  meaningZhFs: number;
  meaningZhLineH: number;
  meaningEnFs: number;
  meaningEnLineH: number;
  numFs: number;
  wordGap: number;
  clauseGap: number;
  padTop: number;
  padBottom: number;
}

function computeCompactTypography(scale: number): CompactTypography {
  return {
    siddhamFs: Math.round(32 * scale),
    siddhamSlot: Math.round(36 * scale),
    devaFs: Math.round(24 * scale),
    devaSlot: Math.round(29 * scale),
    iastFs: Math.round(24 * scale),
    iastSlot: Math.round(28 * scale),
    phonFs: Math.round(23 * scale),
    phonSlot: Math.round(30 * scale),
    classicalFs: Math.round(22 * scale),
    classicalSlot: Math.round(27 * scale),
    ipaFs: Math.round(17 * scale),
    ipaSlot: Math.round(22 * scale),
    meaningZhFs: Math.round(19 * scale),
    meaningZhLineH: Math.round(25 * scale),
    meaningEnFs: Math.round(17 * scale),
    meaningEnLineH: Math.round(22 * scale),
    numFs: Math.round(18 * scale),
    wordGap: Math.round(18 * scale),
    clauseGap: Math.round(24 * scale),
    padTop: Math.round(5 * scale),
    padBottom: Math.round(8 * scale),
  };
}

export interface CompactInterlinearToken {
  verseIndex: number;
  verseNumber: number;
  isLastInVerse: boolean;
  showVerseNum: boolean;
  siddham?: string;
  devanagari?: string;
  iast?: string;
  modernRich?: RichAtom[];
  classicalZh?: string;
  /** Single-line Classical Chinese Ren Hui Cao Tang Ruby + inline gloss atoms */
  hanRubyAtoms?: PosterHanRubyAtom[];
  /** Multi-line wrapped Classical Chinese Ren Hui Cao Tang Ruby + inline gloss lines */
  wrappedHanRubyLines?: PosterHanRubyAtom[][];
  hanRubyBaseFs?: number;
  hanRubyFs?: number;
  hanRubyLineH?: number;
  hanRubyJustifyWidth?: number;
  hanRubyIsHeading?: boolean;
  ipa?: string;
  /** Wrapped plain lines for long Chinese-only clauses that exceed a single line */
  wrappedPlainLines?: string[];
  contentWidth: number;
  /** Width of the primary row where the inline red clause number sits snugly */
  numAnchorWidth: number;
  numWidth: number;
  totalWidth: number;
}

export interface CompactInterlinearBand {
  tokens: CompactInterlinearToken[];
  meaningZhLines: string[];
  meaningEnLines: string[];
  hasSiddham: boolean;
  hasDevanagari: boolean;
  hasIast: boolean;
  hasModernPhonetic: boolean;
  hasClassicalZh: boolean;
  hasHanRuby?: boolean;
  hanRubyLineH?: number;
  hasIpa: boolean;
  wrappedPlainColorKind?: 'classical' | 'meaningZh' | 'meaningEn';
  wrappedPlainLineCount: number;
  bandHeight: number;
  firstVerseIndex: number;
  firstVerseNumber: number;
  lastVerseNumber: number;
}

function computeCompactBandHeight(
  band: Omit<CompactInterlinearBand, 'bandHeight'>,
  typo: CompactTypography
): number {
  let h = typo.padTop;
  if (band.wrappedPlainLineCount > 0) {
    const lh =
      band.hasHanRuby && band.hanRubyLineH
        ? band.hanRubyLineH
        : band.wrappedPlainColorKind === 'meaningEn'
          ? typo.meaningEnLineH
          : band.wrappedPlainColorKind === 'meaningZh'
            ? typo.meaningZhLineH
            : typo.classicalSlot;
    h += band.wrappedPlainLineCount * lh;
  } else {
    if (band.hasSiddham) h += typo.siddhamSlot;
    if (band.hasDevanagari) h += typo.devaSlot;
    if (band.hasIast) h += typo.iastSlot;
    if (band.hasModernPhonetic) h += typo.phonSlot;
    if (band.hasClassicalZh) {
      h += band.hasHanRuby && band.hanRubyLineH ? band.hanRubyLineH : typo.classicalSlot;
    }
    if (band.hasIpa) h += typo.ipaSlot;
  }
  if (band.meaningZhLines.length > 0) {
    h += 2 + band.meaningZhLines.length * typo.meaningZhLineH;
  }
  if (band.meaningEnLines.length > 0) {
    h += 2 + band.meaningEnLines.length * typo.meaningEnLineH;
  }
  h += typo.padBottom;
  return h;
}

/**
 * Splits an oversized compact band (e.g., an extraordinarily verbose meaning or Chinese passage)
 * so it can never overflow a phone-ratio page boundary.
 */
function splitOversizedCompactBand(
  band: CompactInterlinearBand,
  firstBudgetH: number,
  contBudgetH: number,
  typo: CompactTypography
): CompactInterlinearBand[] {
  if (band.bandHeight <= firstBudgetH) return [band];

  const out: CompactInterlinearBand[] = [];
  let budget = firstBudgetH;

  // Case 1a: Wrapped multi-line Han Ruby band (long Classical Chinese clause with Ruby / inline glosses)
  const firstWrappedRubyLines = band.tokens[0]?.wrappedHanRubyLines;
  if (band.wrappedPlainLineCount > 0 && band.tokens.length === 1 && firstWrappedRubyLines) {
    const tok = band.tokens[0];
    const allLines = firstWrappedRubyLines;
    const lh = band.hanRubyLineH || tok.hanRubyLineH || typo.classicalSlot;
    let cursor = 0;
    while (cursor < allLines.length) {
      const avail = Math.max(lh, budget - typo.padTop - typo.padBottom);
      const maxLines = Math.max(1, Math.floor(avail / lh));
      const slice = allLines.slice(cursor, cursor + maxLines);
      const isLastSlice = cursor + maxLines >= allLines.length;
      const base: Omit<CompactInterlinearBand, 'bandHeight'> = {
        ...band,
        tokens: [
          {
            ...tok,
            wrappedHanRubyLines: slice,
            isLastInVerse: isLastSlice && tok.isLastInVerse,
            showVerseNum: isLastSlice && tok.showVerseNum,
          },
        ],
        meaningZhLines: isLastSlice ? band.meaningZhLines : [],
        meaningEnLines: isLastSlice ? band.meaningEnLines : [],
        wrappedPlainLineCount: slice.length,
      };
      const candidateH = computeCompactBandHeight(base, typo);
      if (isLastSlice && candidateH > budget && (band.meaningZhLines.length > 0 || band.meaningEnLines.length > 0)) {
        const textOnly: Omit<CompactInterlinearBand, 'bandHeight'> = {
          ...base,
          meaningZhLines: [],
          meaningEnLines: [],
        };
        out.push({ ...textOnly, bandHeight: computeCompactBandHeight(textOnly, typo) });
        budget = contBudgetH;
        const meaningOnly: Omit<CompactInterlinearBand, 'bandHeight'> = {
          ...band,
          tokens: [],
          hasSiddham: false,
          hasDevanagari: false,
          hasIast: false,
          hasModernPhonetic: false,
          hasClassicalZh: false,
          hasHanRuby: false,
          hanRubyLineH: undefined,
          hasIpa: false,
          wrappedPlainLineCount: 0,
        };
        out.push(
          ...splitOversizedCompactBand(
            { ...meaningOnly, bandHeight: computeCompactBandHeight(meaningOnly, typo) },
            budget,
            contBudgetH,
            typo
          )
        );
      } else {
        out.push({ ...base, bandHeight: candidateH });
      }
      cursor += maxLines;
      budget = contBudgetH;
    }
    return out;
  }

  // Case 1b: Wrapped multi-line plain band (long Chinese-only clause or meaning)
  const firstWrappedLines = band.tokens[0]?.wrappedPlainLines;
  if (band.wrappedPlainLineCount > 0 && band.tokens.length === 1 && firstWrappedLines) {
    const tok = band.tokens[0];
    const allLines = firstWrappedLines;
    const lh =
      band.wrappedPlainColorKind === 'meaningEn'
        ? typo.meaningEnLineH
        : band.wrappedPlainColorKind === 'meaningZh'
          ? typo.meaningZhLineH
          : typo.classicalSlot;
    let cursor = 0;
    while (cursor < allLines.length) {
      const avail = Math.max(lh, budget - typo.padTop - typo.padBottom);
      const maxLines = Math.max(1, Math.floor(avail / lh));
      const slice = allLines.slice(cursor, cursor + maxLines);
      const isLastSlice = cursor + maxLines >= allLines.length;
      const base: Omit<CompactInterlinearBand, 'bandHeight'> = {
        ...band,
        tokens: [
          {
            ...tok,
            wrappedPlainLines: slice,
            isLastInVerse: isLastSlice && tok.isLastInVerse,
            showVerseNum: isLastSlice && tok.showVerseNum,
          },
        ],
        meaningZhLines: isLastSlice ? band.meaningZhLines : [],
        meaningEnLines: isLastSlice ? band.meaningEnLines : [],
        wrappedPlainLineCount: slice.length,
      };
      const candidateH = computeCompactBandHeight(base, typo);
      if (isLastSlice && candidateH > budget && (band.meaningZhLines.length > 0 || band.meaningEnLines.length > 0)) {
        // Emit text slice first, then meaning lines in next chunk
        const textOnly: Omit<CompactInterlinearBand, 'bandHeight'> = {
          ...base,
          meaningZhLines: [],
          meaningEnLines: [],
        };
        out.push({ ...textOnly, bandHeight: computeCompactBandHeight(textOnly, typo) });
        budget = contBudgetH;
        const meaningOnly: Omit<CompactInterlinearBand, 'bandHeight'> = {
          ...band,
          tokens: [],
          hasSiddham: false,
          hasDevanagari: false,
          hasIast: false,
          hasModernPhonetic: false,
          hasClassicalZh: false,
          hasIpa: false,
          wrappedPlainLineCount: 0,
        };
        out.push(
          ...splitOversizedCompactBand(
            { ...meaningOnly, bandHeight: computeCompactBandHeight(meaningOnly, typo) },
            budget,
            contBudgetH,
            typo
          )
        );
      } else {
        out.push({ ...base, bandHeight: candidateH });
      }
      cursor += maxLines;
      budget = contBudgetH;
    }
    return out;
  }

  // Case 2: Word-aligned band whose attached meaningZh/meaningEn lines caused overflow
  const coreBase: Omit<CompactInterlinearBand, 'bandHeight'> = {
    ...band,
    meaningZhLines: [],
    meaningEnLines: [],
  };
  const coreH = computeCompactBandHeight(coreBase, typo);
  if (band.tokens.length > 0) {
    out.push({ ...coreBase, bandHeight: coreH });
    budget = contBudgetH;
  }

  const emitExtraLines = (lines: string[], kind: 'meaningZh' | 'meaningEn') => {
    const lh = kind === 'meaningZh' ? typo.meaningZhLineH : typo.meaningEnLineH;
    let cursor = 0;
    while (cursor < lines.length) {
      const avail = Math.max(lh, budget - typo.padTop - typo.padBottom - 4);
      const maxLines = Math.max(1, Math.floor(avail / lh));
      const slice = lines.slice(cursor, cursor + maxLines);
      const base: Omit<CompactInterlinearBand, 'bandHeight'> = {
        tokens: [],
        meaningZhLines: kind === 'meaningZh' ? slice : [],
        meaningEnLines: kind === 'meaningEn' ? slice : [],
        hasSiddham: false,
        hasDevanagari: false,
        hasIast: false,
        hasModernPhonetic: false,
        hasClassicalZh: false,
        hasIpa: false,
        wrappedPlainLineCount: 0,
        firstVerseIndex: band.firstVerseIndex,
        firstVerseNumber: band.firstVerseNumber,
        lastVerseNumber: band.lastVerseNumber,
      };
      out.push({ ...base, bandHeight: computeCompactBandHeight(base, typo) });
      cursor += maxLines;
      budget = contBudgetH;
    }
  };

  if (band.meaningZhLines.length > 0) emitExtraLines(band.meaningZhLines, 'meaningZh');
  if (band.meaningEnLines.length > 0) emitExtraLines(band.meaningEnLines, 'meaningEn');
  return out.length > 0 ? out : [band];
}

/**
 * Builds dense, continuous word-aligned horizontal interlinear bands (inspired by traditional
 * Fangshan / Buddhist chanting folios) so dozens of clauses fit cleanly on one phone screen.
 */
function buildCompactInterlinearBands(
  ctx: TextMeasureContext,
  opts: RenderSharePosterOptions,
  scale: number,
  innerWidth: number
): CompactInterlinearBand[] {
  const typo = computeCompactTypography(scale);
  const selectedBlockSet = opts.selectedBlockIds;

  const hasWordLayer =
    opts.layers.showSiddham ||
    opts.layers.showDevanagari ||
    opts.layers.showIast ||
    opts.layers.showModernPhoneticZh ||
    opts.layers.showClassicalZh ||
    opts.layers.showIpa;
  const hasAnyLayer = hasWordLayer || opts.layers.showMeaningZh || opts.layers.showMeaningEn;
  if (!hasAnyLayer) return [];

  const isRenHuiHanMode =
    Boolean(opts.layers.showClassicalZh) &&
    !opts.layers.showSiddham &&
    !opts.layers.showIast &&
    !opts.layers.showDevanagari &&
    !opts.layers.showModernPhoneticZh;
  const showClauseNumbers =
    !isRenHuiHanMode && (opts.entry.verses.length > 1 || opts.selectedVerseIndices.length > 1);
  const effectiveClauseGap = isRenHuiHanMode ? 2 : typo.clauseGap;

  // Dedicated Ren Hui Cao Tang continuous paragraph & atom-by-atom line wrapping for pure Classical Chinese sutras:
  // merges consecutive flowing clauses into full-width book lines so there are ZERO ragged 40–50% right-hand gaps,
  // while cleanly separating true chapter/scroll/translator headings and dhāraṇī transitions.
  if (
    isRenHuiHanMode &&
    !opts.layers.showIpa &&
    !opts.layers.showMeaningZh &&
    !opts.layers.showMeaningEn
  ) {
    const hanRubyMode: ChantingBookRubyMode = opts.layers.hanRubyMode ?? 'all';
    const baseFs = Math.round(31 * scale);
    const rubyFs = hanRubyMode === 'off' ? 0 : Math.round(14 * scale);
    const rubyLineH =
      rubyFs > 0 ? Math.round(baseFs + rubyFs + 12 * scale) : Math.round(baseFs * 1.44);
    const bandPadV = Math.round(6 * scale); // crisp uniform 3px top + 3px bottom rhythm

    const looksLikeStandaloneHeading = (txt: string): boolean => {
      const t = txt.trim();
      if (!t || t.length > 48) return false;
      if (/[，。！？；：「」『』（）()]/u.test(t)) return false;
      return /(?:卷[上中下第\d一二三四五六七八九十]+|奉詔譯|三藏.+譯|品第[一二三四五六七八九十百千]+|經卷|經$)/u.test(
        t
      );
    };

    type AtomWithVerse = {
      atom: PosterHanRubyAtom;
      verseIndex: number;
      verseNumber: number;
    };

    const renHuiBands: CompactInterlinearBand[] = [];
    let segKind: 'head' | 'text' | 'dharani' | null = null;
    let segItems: AtomWithVerse[] = [];

    const flushSegment = () => {
      if (!segKind || segItems.length === 0) {
        segKind = null;
        segItems = [];
        return;
      }

      const isHeading = segKind === 'head';
      const rawAtoms = segItems.map((it) => it.atom);
      const wrapped = wrapPosterHanRubyAtoms(rawAtoms, innerWidth);

      // Map each wrapped atom back to its exact source verse index/number in O(N)
      let metaCursor = 0;
      for (let li = 0; li < wrapped.length; li++) {
        const lineAtoms = wrapped[li];
        if (lineAtoms.length === 0) continue;

        let firstIdx = segItems[Math.min(metaCursor, segItems.length - 1)].verseIndex;
        let firstNum = segItems[Math.min(metaCursor, segItems.length - 1)].verseNumber;
        let lastNum = firstNum;
        let matchedFirst = false;

        for (const a of lineAtoms) {
          while (metaCursor < segItems.length && segItems[metaCursor].atom !== a) {
            metaCursor++;
          }
          if (metaCursor < segItems.length) {
            const m = segItems[metaCursor];
            if (!matchedFirst) {
              firstIdx = m.verseIndex;
              firstNum = m.verseNumber;
              matchedFirst = true;
            }
            lastNum = m.verseNumber;
            metaCursor++;
          }
        }

        let lineW = 0;
        let hasRubyInLine = false;
        for (const a of lineAtoms) {
          lineW += a.width;
          if (a.showRuby) hasRubyInLine = true;
        }
        const effectiveRubyFs = hasRubyInLine ? rubyFs : 0;
        const lineH =
          effectiveRubyFs > 0 ? rubyLineH : Math.round(baseFs * 1.44);
        const shouldJustify = !isHeading && li < wrapped.length - 1;

        const tok: CompactInterlinearToken = {
          verseIndex: firstIdx,
          verseNumber: firstNum,
          isLastInVerse: true,
          showVerseNum: false,
          classicalZh: lineAtoms.map((a) => a.token.char).join(''),
          hanRubyAtoms: lineAtoms,
          hanRubyBaseFs: baseFs,
          hanRubyFs: effectiveRubyFs,
          hanRubyLineH: lineH,
          hanRubyJustifyWidth: shouldJustify ? innerWidth : undefined,
          hanRubyIsHeading: isHeading || undefined,
          contentWidth: shouldJustify ? innerWidth : Math.min(innerWidth, lineW),
          numAnchorWidth: Math.min(innerWidth, lineW),
          numWidth: 0,
          totalWidth: shouldJustify ? innerWidth : Math.min(innerWidth, lineW),
        };

        renHuiBands.push({
          tokens: [tok],
          meaningZhLines: [],
          meaningEnLines: [],
          hasSiddham: false,
          hasDevanagari: false,
          hasIast: false,
          hasModernPhonetic: false,
          hasClassicalZh: true,
          hasHanRuby: true,
          hanRubyLineH: lineH,
          hasIpa: false,
          wrappedPlainLineCount: 0,
          bandHeight: lineH + bandPadV,
          firstVerseIndex: firstIdx,
          firstVerseNumber: firstNum,
          lastVerseNumber: lastNum,
        });
      }

      segKind = null;
      segItems = [];
    };

    const isCompleteHeadingEnd = (accText: string, nextHeadTxt: string | null): boolean => {
      const t = accText.trim();
      if (!t) return true;
      if (
        nextHeadTxt &&
        /^(?:經?卷[上中下第\d一二三四五六七八九十]+|奉?詔?譯|第[一二三四五六七八九十百千]+)$/u.test(
          nextHeadTxt
        )
      ) {
        return false;
      }
      if (
        /(?:卷[上中下第\d一二三四五六七八九十]+|奉詔譯|譯|品第[一二三四五六七八九十百千]+|分第[一二三四五六七八九十百千]+|會第[一二三四五六七八九十百千]+|第[一二三四五六七八九十百千]+|[。！？：])$/u.test(
          t
        )
      ) {
        return true;
      }
      if (
        nextHeadTxt &&
        /^(?:大唐|唐|宋|元|明|隋|梁|姚秦|後秦|失譯|西晉|東晉|北涼|開府|序品|卷[上中下第])/u.test(
          nextHeadTxt
        )
      ) {
        return true;
      }
      if (Array.from(t).length >= 44 && (!nextHeadTxt || Array.from(nextHeadTxt).length > 4)) {
        return true;
      }
      return !nextHeadTxt;
    };

    const resolvedClauses: Array<{
      vIdx: number;
      verseNumber: number;
      txt: string;
      kind: 'head' | 'text' | 'dharani';
    }> = [];
    for (const vIdx of opts.selectedVerseIndices) {
      const verse = opts.entry.verses[vIdx];
      if (!verse) continue;
      const eff = resolveEffectiveVerseFields(verse, opts.layers.showPhoneticIastBracket);
      const txt = eff.classicalTranslitZh.trim();
      if (!txt) continue;

      const kind: 'head' | 'text' | 'dharani' =
        verse.hanClauseKind === 'head' ||
        (verse.hanClauseKind !== 'dharani' && looksLikeStandaloneHeading(txt))
          ? 'head'
          : (verse.hanClauseKind ?? 'text');
      resolvedClauses.push({ vIdx, verseNumber: verse.index, txt, kind });
    }

    let headAccText = '';
    for (let ci = 0; ci < resolvedClauses.length; ci++) {
      const { vIdx, verseNumber, txt, kind } = resolvedClauses[ci];

      if (kind === 'head') {
        if (segKind !== null && segKind !== 'head') {
          flushSegment();
          headAccText = '';
        }
        const measured = measurePosterHanRubyAtoms(ctx, txt, hanRubyMode, baseFs, rubyFs, false);
        segKind = 'head';
        for (const atom of measured.atoms) {
          segItems.push({ atom, verseIndex: vIdx, verseNumber });
        }
        headAccText += txt;
        const nextClause = resolvedClauses[ci + 1];
        const nextHeadTxt = nextClause && nextClause.kind === 'head' ? nextClause.txt : null;
        if (isCompleteHeadingEnd(headAccText, nextHeadTxt)) {
          flushSegment();
          headAccText = '';
        }
        continue;
      }

      if (segKind !== null && segKind !== kind) {
        flushSegment();
        headAccText = '';
      }

      const isMantraCtx = kind === 'dharani' ? true : undefined;
      const measured = measurePosterHanRubyAtoms(
        ctx,
        txt,
        hanRubyMode,
        baseFs,
        rubyFs,
        isMantraCtx
      );
      segKind = kind;
      for (const atom of measured.atoms) {
        segItems.push({ atom, verseIndex: vIdx, verseNumber });
      }
    }
    flushSegment();
    return renHuiBands;
  }

  // O(V + B) index of blocks by verseIndex
  const blocksByVerse = new Map<number, ShareableSiddhamBlock[]>();
  for (const blk of opts.allBlocks) {
    let list = blocksByVerse.get(blk.verseIndex);
    if (!list) {
      list = [];
      blocksByVerse.set(blk.verseIndex, list);
    }
    list.push(blk);
  }

  const siddhamFont = `400 ${typo.siddhamFs}px ${FONT_STACK_SIDDHAM}`;
  const tibetanFont = `400 ${typo.siddhamFs}px ${FONT_STACK_TIBETAN}`;
  const devaFont = `600 ${typo.devaFs}px ${FONT_STACK_DEVANAGARI}`;
  const iastFont = `600 ${typo.iastFs}px ${FONT_STACK_IAST}`;
  const classicalFont = `600 ${typo.classicalFs}px ${FONT_STACK_ZH_SERIF}`;
  const ipaFont = `400 ${typo.ipaFs}px ${FONT_STACK_IPA}`;
  const meaningZhFont = `500 ${typo.meaningZhFs}px ${FONT_STACK_ZH_SANS}`;
  const meaningEnFont = `400 italic ${typo.meaningEnFs}px ${FONT_STACK_IAST}`;
  const numFont = `700 ${typo.numFs}px ${FONT_STACK_MONO}`;

  const measureVerseNumWidth = (verseNum: number): number => {
    if (!showClauseNumbers) return 0;
    ctx.font = numFont;
    return Math.ceil(ctx.measureText(String(verseNum)).width) + Math.round(7 * scale);
  };

  // Cache effective verse meanings for completed clauses on each band
  const verseMeaningZhByIdx = new Map<number, { verseNumber: number; text: string }>();
  const verseMeaningEnByIdx = new Map<number, { verseNumber: number; text: string }>();

  const bands: CompactInterlinearBand[] = [];
  let curTokens: CompactInterlinearToken[] = [];
  let curWidth = 0;

  const finalizeCurrentBand = () => {
    if (curTokens.length === 0) return;

    let hasSiddham = false;
    let hasDevanagari = false;
    let hasIast = false;
    let hasModernPhonetic = false;
    let hasClassicalZh = false;
    let hasHanRuby = false;
    let maxHanRubyLineH = 0;
    let hasIpa = false;

    const finishedZhPieces: string[] = [];
    const finishedEnPieces: string[] = [];

    for (const t of curTokens) {
      if (t.siddham) hasSiddham = true;
      if (t.devanagari) hasDevanagari = true;
      if (t.iast) hasIast = true;
      if (t.modernRich && t.modernRich.length > 0) hasModernPhonetic = true;
      if (t.classicalZh) hasClassicalZh = true;
      if (t.hanRubyAtoms && t.hanRubyAtoms.length > 0) {
        hasHanRuby = true;
        maxHanRubyLineH = Math.max(maxHanRubyLineH, t.hanRubyLineH ?? typo.classicalSlot);
      }
      if (t.ipa) hasIpa = true;

      if (t.isLastInVerse) {
        if (opts.layers.showMeaningZh) {
          const mz = verseMeaningZhByIdx.get(t.verseIndex);
          if (mz && mz.text) {
            finishedZhPieces.push(showClauseNumbers ? `${mz.verseNumber} ${mz.text}` : mz.text);
          }
        }
        if (opts.layers.showMeaningEn) {
          const me = verseMeaningEnByIdx.get(t.verseIndex);
          if (me && me.text) {
            finishedEnPieces.push(showClauseNumbers ? `${me.verseNumber} ${me.text}` : me.text);
          }
        }
      }
    }

    const meaningZhLines =
      finishedZhPieces.length > 0
        ? wrapPlainTextLines(ctx, finishedZhPieces.join('  '), meaningZhFont, innerWidth)
        : [];
    const meaningEnLines =
      finishedEnPieces.length > 0
        ? wrapPlainTextLines(ctx, finishedEnPieces.join('  '), meaningEnFont, innerWidth)
        : [];

    const firstTok = curTokens[0];
    const lastTok = curTokens[curTokens.length - 1];
    const base: Omit<CompactInterlinearBand, 'bandHeight'> = {
      tokens: curTokens,
      meaningZhLines,
      meaningEnLines,
      hasSiddham,
      hasDevanagari,
      hasIast,
      hasModernPhonetic,
      hasClassicalZh,
      hasHanRuby: hasHanRuby || undefined,
      hanRubyLineH: hasHanRuby ? maxHanRubyLineH : undefined,
      hasIpa,
      wrappedPlainLineCount: 0,
      firstVerseIndex: firstTok.verseIndex,
      firstVerseNumber: firstTok.verseNumber,
      lastVerseNumber: lastTok.verseNumber,
    };
    bands.push({
      ...base,
      bandHeight: computeCompactBandHeight(base, typo),
    });

    curTokens = [];
    curWidth = 0;
  };

  const pushFlowToken = (tok: CompactInterlinearToken) => {
    const gap =
      curTokens.length === 0
        ? 0
        : curTokens[curTokens.length - 1].isLastInVerse
          ? effectiveClauseGap
          : typo.wordGap;
    if (curTokens.length > 0 && curWidth + gap + tok.totalWidth > innerWidth) {
      finalizeCurrentBand();
    }
    const nextGap =
      curTokens.length === 0
        ? 0
        : curTokens[curTokens.length - 1].isLastInVerse
          ? effectiveClauseGap
          : typo.wordGap;
    curTokens.push(tok);
    curWidth = curTokens.length === 1 ? tok.totalWidth : curWidth + nextGap + tok.totalWidth;
  };

  for (const vIdx of opts.selectedVerseIndices) {
    const verse: DharaniVerse | undefined = opts.entry.verses[vIdx];
    if (!verse) continue;

    const verseBlocks = blocksByVerse.get(vIdx) ?? [];
    const activeBlocks = selectedBlockSet
      ? verseBlocks.filter((b) => selectedBlockSet.has(b.id))
      : verseBlocks;

    if (selectedBlockSet && verseBlocks.length > 0 && activeBlocks.length === 0) {
      continue;
    }

    const eff = resolveEffectiveVerseFields(verse, opts.layers.showPhoneticIastBracket);
    if (opts.layers.showMeaningZh && eff.meaningZh.trim()) {
      verseMeaningZhByIdx.set(vIdx, { verseNumber: verse.index, text: eff.meaningZh.trim() });
    }
    if (opts.layers.showMeaningEn && eff.meaningEn.trim()) {
      verseMeaningEnByIdx.set(vIdx, { verseNumber: verse.index, text: eff.meaningEn.trim() });
    }

    // Case A: Word-aligned Sanskrit / Siddhaṃ / Phonetic tokens
    if (hasWordLayer && activeBlocks.length > 0) {
      for (let bIdx = 0; bIdx < activeBlocks.length; bIdx++) {
        const blk = activeBlocks[bIdx];
        const isLast = bIdx === activeBlocks.length - 1;

        let maxW = 0;
        let siddhamW = 0;
        let devaW = 0;
        let iastW = 0;
        let phonW = 0;
        let classicalW = 0;
        let ipaW = 0;
        let siddham: string | undefined;
        let devanagari: string | undefined;
        let iast: string | undefined;
        let modernRich: RichAtom[] | undefined;
        let classicalZh: string | undefined;
        let ipa: string | undefined;

        if (opts.layers.showSiddham && blk.siddham.trim()) {
          siddham = blk.siddham.trim();
          ctx.font = TIBETAN_CHAR_RE.test(siddham) ? tibetanFont : siddhamFont;
          siddhamW = Math.ceil(ctx.measureText(siddham).width) + 2;
          maxW = Math.max(maxW, siddhamW);
        }
        if (opts.layers.showDevanagari && blk.devanagari.trim()) {
          devanagari = blk.devanagari.trim();
          ctx.font = devaFont;
          devaW = Math.ceil(ctx.measureText(devanagari).width) + 2;
          maxW = Math.max(maxW, devaW);
        }
        if (opts.layers.showIast && blk.iast.trim()) {
          iast = blk.iast.trim();
          ctx.font = iastFont;
          iastW = Math.ceil(ctx.measureText(iast).width) + 4;
          maxW = Math.max(maxW, iastW);
        }
        if (opts.layers.showModernPhoneticZh && blk.modernZh.trim()) {
          const measured = measurePhoneticSingleLine(ctx, blk.modernZh.trim(), typo.phonFs);
          if (measured.atoms.length > 0) {
            modernRich = measured.atoms;
            phonW = measured.width;
            maxW = Math.max(maxW, phonW);
          }
        }
        if (
          opts.layers.showClassicalZh &&
          eff.classicalTranslitOrigin !== 'derived-reference' &&
          activeBlocks.length === 1 &&
          eff.classicalTranslitZh.trim()
        ) {
          classicalZh = eff.classicalTranslitZh.trim();
          ctx.font = classicalFont;
          classicalW = Math.ceil(ctx.measureText(classicalZh).width) + 2;
          maxW = Math.max(maxW, classicalW);
        }
        if (opts.layers.showIpa && blk.ipa.trim()) {
          ipa = `/${blk.ipa.trim()}/`;
          ctx.font = ipaFont;
          ipaW = Math.ceil(ctx.measureText(ipa).width) + 2;
          maxW = Math.max(maxW, ipaW);
        }

        if (maxW === 0) continue;

        const numWidth = isLast ? measureVerseNumWidth(verse.index) : 0;
        const rawAnchorW =
          phonW || iastW || classicalW || siddhamW || devaW || ipaW || maxW;
        const clampedContentW = Math.min(maxW, Math.max(120, innerWidth - numWidth));
        const clampedAnchorW = Math.min(rawAnchorW, clampedContentW);
        const totalWidth = Math.min(innerWidth, Math.max(clampedContentW, clampedAnchorW + numWidth));
        pushFlowToken({
          verseIndex: vIdx,
          verseNumber: verse.index,
          isLastInVerse: isLast,
          showVerseNum: isLast && showClauseNumbers,
          siddham,
          devanagari,
          iast,
          modernRich,
          classicalZh,
          ipa,
          contentWidth: clampedContentW,
          numAnchorWidth: clampedAnchorW,
          numWidth,
          totalWidth,
        });
      }
      continue;
    }

    // Case B: Pure Chinese-only verse OR meaning-only layer selection
    const plainText =
      opts.layers.showClassicalZh && eff.classicalTranslitZh.trim()
        ? eff.classicalTranslitZh.trim()
        : opts.layers.showMeaningZh && eff.meaningZh.trim()
          ? eff.meaningZh.trim()
          : opts.layers.showMeaningEn && eff.meaningEn.trim()
            ? eff.meaningEn.trim()
            : '';
    if (!plainText) continue;

    const plainKind: 'classical' | 'meaningZh' | 'meaningEn' =
      opts.layers.showClassicalZh && eff.classicalTranslitZh.trim()
        ? 'classical'
        : opts.layers.showMeaningZh && eff.meaningZh.trim()
          ? 'meaningZh'
          : 'meaningEn';
    const activeFont =
      plainKind === 'classical'
        ? classicalFont
        : plainKind === 'meaningZh'
          ? meaningZhFont
          : meaningEnFont;

    const numWidth = measureVerseNumWidth(verse.index);

    // Ren Hui Cao Tang Ruby + inline 割註 gloss rendering for Classical Chinese sutras
    if (plainKind === 'classical') {
      const hanRubyMode: ChantingBookRubyMode = opts.layers.hanRubyMode ?? 'off';
      const isRenHuiHanOnly =
        !opts.layers.showSiddham &&
        !opts.layers.showIast &&
        !opts.layers.showDevanagari &&
        !opts.layers.showModernPhoneticZh;
      const baseFs = isRenHuiHanOnly
        ? Math.round(32 * scale)
        : hanRubyMode !== 'off'
          ? Math.round(26 * scale)
          : typo.classicalFs;
      const rubyFs = hanRubyMode === 'off' ? 0 : Math.round((isRenHuiHanOnly ? 15 : 13) * scale);
      const isMantraCtx = verse.hanClauseKind === 'dharani' ? true : undefined;
      const measured = measurePosterHanRubyAtoms(
        ctx,
        plainText,
        hanRubyMode,
        baseFs,
        rubyFs,
        isMantraCtx
      );
      const hasGloss = measured.atoms.some((a) => a.token.isGloss);
      if (hanRubyMode !== 'off' || hasGloss || isRenHuiHanOnly) {
        const effectiveRubyFs = measured.hasAnyRuby ? rubyFs : 0;
        const rubyLineH =
          effectiveRubyFs > 0
            ? Math.round(baseFs + effectiveRubyFs + (isRenHuiHanOnly ? 18 : 15) * scale)
            : isRenHuiHanOnly
              ? Math.round(baseFs * 1.48)
              : typo.classicalSlot;
        if (measured.totalWidth + numWidth <= innerWidth) {
          pushFlowToken({
            verseIndex: vIdx,
            verseNumber: verse.index,
            isLastInVerse: true,
            showVerseNum: showClauseNumbers,
            classicalZh: plainText,
            hanRubyAtoms: measured.atoms,
            hanRubyBaseFs: baseFs,
            hanRubyFs: effectiveRubyFs,
            hanRubyLineH: rubyLineH,
            contentWidth: measured.totalWidth,
            numAnchorWidth: measured.totalWidth,
            numWidth,
            totalWidth: measured.totalWidth + numWidth,
          });
          continue;
        }

        // Wrapped multi-line Han Ruby clause band
        finalizeCurrentBand();
        const wrappedRuby = wrapPosterHanRubyAtoms(
          measured.atoms,
          Math.max(160, innerWidth - numWidth)
        );
        if (wrappedRuby.length === 0) continue;

        const extraMeaningZh =
          opts.layers.showMeaningZh && eff.meaningZh.trim()
            ? wrapPlainTextLines(
                ctx,
                showClauseNumbers ? `${verse.index} ${eff.meaningZh.trim()}` : eff.meaningZh.trim(),
                meaningZhFont,
                innerWidth
              )
            : [];
        const extraMeaningEn =
          opts.layers.showMeaningEn && eff.meaningEn.trim()
            ? wrapPlainTextLines(
                ctx,
                showClauseNumbers ? `${verse.index} ${eff.meaningEn.trim()}` : eff.meaningEn.trim(),
                meaningEnFont,
                innerWidth
              )
            : [];

        const tok: CompactInterlinearToken = {
          verseIndex: vIdx,
          verseNumber: verse.index,
          isLastInVerse: true,
          showVerseNum: showClauseNumbers,
          classicalZh: plainText,
          wrappedHanRubyLines: wrappedRuby,
          hanRubyBaseFs: baseFs,
          hanRubyFs: effectiveRubyFs,
          hanRubyLineH: rubyLineH,
          contentWidth: innerWidth - numWidth,
          numAnchorWidth: innerWidth - numWidth,
          numWidth,
          totalWidth: innerWidth,
        };
        const base: Omit<CompactInterlinearBand, 'bandHeight'> = {
          tokens: [tok],
          meaningZhLines: extraMeaningZh,
          meaningEnLines: extraMeaningEn,
          hasSiddham: false,
          hasDevanagari: false,
          hasIast: false,
          hasModernPhonetic: false,
          hasClassicalZh: true,
          hasHanRuby: true,
          hanRubyLineH: rubyLineH,
          hasIpa: false,
          wrappedPlainColorKind: 'classical',
          wrappedPlainLineCount: wrappedRuby.length,
          firstVerseIndex: vIdx,
          firstVerseNumber: verse.index,
          lastVerseNumber: verse.index,
        };
        bands.push({
          ...base,
          bandHeight: computeCompactBandHeight(base, typo),
        });
        continue;
      }
    }

    ctx.font = activeFont;
    const singleW = Math.ceil(ctx.measureText(plainText).width);

    if (plainKind === 'classical' && singleW + numWidth <= innerWidth) {
      pushFlowToken({
        verseIndex: vIdx,
        verseNumber: verse.index,
        isLastInVerse: true,
        showVerseNum: showClauseNumbers,
        classicalZh: plainText,
        contentWidth: singleW,
        numAnchorWidth: singleW,
        numWidth,
        totalWidth: singleW + numWidth,
      });
    } else {
      // Multi-line wrapped plain clause band
      finalizeCurrentBand();
      const numberedPrefix =
        showClauseNumbers && plainKind !== 'classical' ? `${verse.index} ${plainText}` : plainText;
      const wrapped = wrapPlainTextLines(
        ctx,
        numberedPrefix,
        activeFont,
        plainKind === 'classical' ? Math.max(160, innerWidth - numWidth) : innerWidth
      );
      if (wrapped.length === 0) continue;

      const extraMeaningZh =
        plainKind === 'classical' && opts.layers.showMeaningZh && eff.meaningZh.trim()
          ? wrapPlainTextLines(
              ctx,
              showClauseNumbers ? `${verse.index} ${eff.meaningZh.trim()}` : eff.meaningZh.trim(),
              meaningZhFont,
              innerWidth
            )
          : [];
      const extraMeaningEn =
        plainKind !== 'meaningEn' && opts.layers.showMeaningEn && eff.meaningEn.trim()
          ? wrapPlainTextLines(
              ctx,
              showClauseNumbers ? `${verse.index} ${eff.meaningEn.trim()}` : eff.meaningEn.trim(),
              meaningEnFont,
              innerWidth
            )
          : [];

      const tok: CompactInterlinearToken = {
        verseIndex: vIdx,
        verseNumber: verse.index,
        isLastInVerse: true,
        showVerseNum: plainKind === 'classical' && showClauseNumbers,
        wrappedPlainLines: wrapped,
        contentWidth: innerWidth - (plainKind === 'classical' ? numWidth : 0),
        numAnchorWidth: innerWidth - (plainKind === 'classical' ? numWidth : 0),
        numWidth: plainKind === 'classical' ? numWidth : 0,
        totalWidth: innerWidth,
      };
      const base: Omit<CompactInterlinearBand, 'bandHeight'> = {
        tokens: [tok],
        meaningZhLines: extraMeaningZh,
        meaningEnLines: extraMeaningEn,
        hasSiddham: false,
        hasDevanagari: false,
        hasIast: false,
        hasModernPhonetic: false,
        hasClassicalZh: plainKind === 'classical',
        hasIpa: false,
        wrappedPlainColorKind: plainKind,
        wrappedPlainLineCount: wrapped.length,
        firstVerseIndex: vIdx,
        firstVerseNumber: verse.index,
        lastVerseNumber: verse.index,
      };
      bands.push({
        ...base,
        bandHeight: computeCompactBandHeight(base, typo),
      });
    }
  }

  finalizeCurrentBand();
  return bands;
}

export interface PlannedPosterPage extends PosterPageSummary {
  isContinuation: boolean;
  headerBottomY: number;
  qrUrl: string;
  compactBands: CompactInterlinearBand[];
  /**
   * Per-gap vertical adjustment (px) applied between consecutive compact bands on this page.
   * Negative = gentle squeeze of inter-band padding so one more band fits instead of leaving a
   * band-sized blank above the footer; positive = small justify stretch on non-final pages.
   */
  compactBandGapAdjust?: number;
  verseCards: PreparedVerseCard[];
  gridBlocks: ShareableSiddhamBlock[];
  gridBlockStartIndex: number;
}

export interface SharePosterPlan {
  opts: RenderSharePosterOptions;
  isCompactInterlinear: boolean;
  isRenHuiHanPoster: boolean;
  canvasWidth: number;
  canvasHeight: number;
  padX: number;
  innerWidth: number;
  scale: number;
  palette: ThemePalette;
  totalPages: number;
  pages: PlannedPosterPage[];
  firstHeader: {
    topY: number;
    titleFontSize: number;
    titleFont: string;
    titleLineHeight: number;
    titleLines: string[];
    sktTitleFont: string;
    sktLineHeight: number;
    sktTitleLines: string[];
    metaRowH: number;
    bottomY: number;
    sealSize: number;
  };
  contHeader: {
    topY: number;
    titleFontSize: number;
    titleFont: string;
    titleLineHeight: number;
    titleLines: string[];
    titleMaxW: number;
    titleLine: string;
    bottomY: number;
  };
  footer: {
    height: number;
    bottomMargin: number;
    qrSize: number;
  };
  compactTypography: CompactTypography;
  gridMetrics: GridMetrics;
  fileBaseName: string;
  ratioSlug: '9x16' | '3x4';
}

function buildPageRangeLabelForVerses(cards: PreparedVerseCard[]): string {
  if (cards.length === 0) return '海报封面';
  const first = cards[0];
  const last = cards[cards.length - 1];
  const pad2 = (n: number) => String(n).padStart(2, '0');
  if (first.verseNumber === last.verseNumber) {
    if (first.continuationPart && first.continuationTotal) {
      return `第 ${pad2(first.verseNumber)} 句 (${first.continuationPart}/${first.continuationTotal})`;
    }
    return `第 ${pad2(first.verseNumber)} 句`;
  }
  return `第 ${pad2(first.verseNumber)}–${pad2(last.verseNumber)} 句`;
}

function buildPageRangeLabelForCompactBands(bands: CompactInterlinearBand[]): string {
  if (bands.length === 0) return '海报封面';
  const first = bands[0];
  const last = bands[bands.length - 1];
  const pad2 = (n: number) => String(n).padStart(2, '0');
  if (first.firstVerseNumber === last.lastVerseNumber) {
    return `第 ${pad2(first.firstVerseNumber)} 句`;
  }
  return `第 ${pad2(first.firstVerseNumber)}–${pad2(last.lastVerseNumber)} 句`;
}

function resolvePageQrUrl(
  opts: RenderSharePosterOptions,
  startVerseIndex: number,
  isSingleVersePage: boolean
): string {
  if (opts.buildPageQrUrl) {
    return opts.buildPageQrUrl(startVerseIndex, isSingleVersePage);
  }
  return opts.qrUrl;
}

/**
 * Computes the complete, exact-aspect-ratio multi-page layout plan without encoding any PNGs.
 * Every planned page strictly fits within 1080×1920 (9:16) or 1080×1440 (3:4).
 */
export function planDharaniSharePosterPages(
  opts: RenderSharePosterOptions,
  externalMeasureCtx?: TextMeasureContext
): SharePosterPlan {
  const canvasWidth = 1080;
  const canvasHeight = opts.ratio === '3:4' ? 1440 : 1920;
  const ratioSlug: '9x16' | '3x4' = opts.ratio === '3:4' ? '3x4' : '9x16';
  const palette = PALETTES[opts.theme];
  const isCompactInterlinear = opts.layoutStyle === 'compact-interlinear';
  const isRenHuiHanPoster =
    Boolean(opts.layers.showClassicalZh) &&
    !opts.layers.showSiddham &&
    !opts.layers.showIast &&
    !opts.layers.showDevanagari &&
    !opts.layers.showModernPhoneticZh;
  const padX = isRenHuiHanPoster ? 62 : isCompactInterlinear ? 54 : 68;
  const innerWidth = canvasWidth - padX * 2; // 956px in Ren Hui Han mode, 972px in compact mode, 944px in card/grid modes

  // Ultra-compact locked corner QR & official website footer:
  // compressed to minimal vertical footprint while keeping >= 2px integer QR modules for reliable scanning.
  const footer =
    opts.ratio === '3:4'
      ? { height: 92, bottomMargin: 38, qrSize: 82 }
      : { height: 96, bottomMargin: 40, qrSize: 86 };

  let ownedMeasureCanvas: HTMLCanvasElement | null = null;
  let mCtx: TextMeasureContext | null = externalMeasureCtx ?? null;

  if (!mCtx) {
    if (typeof document === 'undefined') {
      throw new Error('缺少 Canvas 测量上下文，无法规划分享图片分页');
    }
    ownedMeasureCanvas = document.createElement('canvas');
    ownedMeasureCanvas.width = canvasWidth;
    ownedMeasureCanvas.height = 120;
    mCtx = ownedMeasureCanvas.getContext('2d');
    if (!mCtx) {
      throw new Error('浏览器不支持 Canvas 绘图，无法导出分享图片');
    }
  }

  try {
    // 1. Measure Page-1 Header with adaptive font scaling (long titles shrink cleanly, never truncated with `…`)
    const headerTopY = isCompactInterlinear
      ? opts.ratio === '3:4'
        ? 44
        : 48
      : opts.ratio === '3:4'
        ? 62
        : 70;
    const sealSize = isCompactInterlinear ? 84 : opts.ratio === '3:4' ? 118 : 128;
    const sealReserveW = opts.layers.showBijaSeal ? sealSize + 20 : 0;
    const titleMaxW = innerWidth - sealReserveW;

    const firstTitleTiers: AdaptiveTitleTier[] = isCompactInterlinear
      ? opts.ratio === '3:4'
        ? [
            { maxLines: 1, maxFontSize: 29, minFontSize: 26 },
            { maxLines: 2, maxFontSize: 25, minFontSize: 20 },
            { maxLines: 3, maxFontSize: 21, minFontSize: 16 },
            { maxLines: 4, maxFontSize: 17, minFontSize: 13 },
          ]
        : [
            { maxLines: 1, maxFontSize: 31, minFontSize: 28 },
            { maxLines: 2, maxFontSize: 27, minFontSize: 22 },
            { maxLines: 3, maxFontSize: 23, minFontSize: 17 },
            { maxLines: 4, maxFontSize: 18, minFontSize: 14 },
          ]
      : opts.ratio === '3:4'
        ? [
            { maxLines: 2, maxFontSize: 40, minFontSize: 26 },
            { maxLines: 3, maxFontSize: 26, minFontSize: 19 },
            { maxLines: 4, maxFontSize: 19, minFontSize: 15 },
          ]
        : [
            { maxLines: 2, maxFontSize: 44, minFontSize: 30 },
            { maxLines: 3, maxFontSize: 30, minFontSize: 22 },
            { maxLines: 4, maxFontSize: 22, minFontSize: 17 },
          ];

    const fittedTitle = fitAdaptivePosterTitle(mCtx, opts.entry.titleZh, {
      maxWidth: titleMaxW,
      tiers: firstTitleTiers,
      buildFont: (fs) => `700 ${fs}px ${FONT_STACK_ZH_SERIF}`,
      lineHeightRatio: isCompactInterlinear ? 1.24 : 1.28,
      hardMinFontSize: isCompactInterlinear ? 12 : 13,
    });
    const titleFontSize = fittedTitle.fontSize;
    const titleFont = fittedTitle.font;
    const titleLines = fittedTitle.lines;
    const titleLineHeight = fittedTitle.lineHeight;

    let sktTitleFont = `italic ${opts.ratio === '3:4' ? 22 : 25}px ${FONT_STACK_IAST}`;
    let sktLineH = Math.round((opts.ratio === '3:4' ? 22 : 25) * 1.34);
    let sktTitleLines: string[] = [];
    if (!isCompactInterlinear && opts.entry.titleSanskritIast?.trim()) {
      const fittedSkt = fitAdaptivePosterTitle(mCtx, opts.entry.titleSanskritIast, {
        maxWidth: titleMaxW,
        tiers:
          opts.ratio === '3:4'
            ? [
                { maxLines: 1, maxFontSize: 22, minFontSize: 17 },
                { maxLines: 2, maxFontSize: 18, minFontSize: 15 },
                { maxLines: 3, maxFontSize: 15, minFontSize: 13 },
              ]
            : [
                { maxLines: 2, maxFontSize: 25, minFontSize: 18 },
                { maxLines: 3, maxFontSize: 18, minFontSize: 14 },
              ],
        buildFont: (fs) => `italic ${fs}px ${FONT_STACK_IAST}`,
        lineHeightRatio: 1.34,
        hardMinFontSize: 12,
      });
      sktTitleFont = fittedSkt.font;
      sktLineH = fittedSkt.lineHeight;
      sktTitleLines = fittedSkt.lines;
    }

    const renHuiHomageH = isRenHuiHanPoster ? 32 : 0;
    const metaRowH = isCompactInterlinear
      ? opts.layers.showHeaderMeta || isRenHuiHanPoster
        ? 30
        : 0
      : opts.layers.showHeaderMeta || isRenHuiHanPoster
        ? 44
        : 0;
    const headerContentH = isCompactInterlinear
      ? renHuiHomageH + titleLines.length * titleLineHeight + metaRowH + 18
      : renHuiHomageH +
        metaRowH +
        titleLines.length * titleLineHeight +
        (sktTitleLines.length > 0 ? sktTitleLines.length * sktLineH + 6 : 0) +
        22;
    const firstHeaderBottomY =
      headerTopY +
      Math.max(
        headerContentH,
        opts.layers.showBijaSeal ? sealSize + 12 : isCompactInterlinear ? 54 : 88
      );

    // 2. Measure Continuation Header (Pages 2..N: compact adaptive running header + page indicator, zero truncation)
    const contPageBadgeReserveW = isCompactInterlinear ? 148 : 208;
    const contTitleMaxW = Math.max(220, innerWidth - contPageBadgeReserveW);
    const fittedContTitle = fitAdaptivePosterTitle(mCtx, opts.entry.titleZh, {
      maxWidth: contTitleMaxW,
      tiers: isCompactInterlinear
        ? [
            { maxLines: 1, maxFontSize: 21, minFontSize: 16 },
            { maxLines: 2, maxFontSize: 17, minFontSize: 13 },
            { maxLines: 3, maxFontSize: 13, minFontSize: 11 },
          ]
        : [
            { maxLines: 1, maxFontSize: 27, minFontSize: 19 },
            { maxLines: 2, maxFontSize: 20, minFontSize: 14 },
            { maxLines: 3, maxFontSize: 14, minFontSize: 12 },
          ],
      buildFont: (fs) => `700 ${fs}px ${FONT_STACK_ZH_SERIF}`,
      lineHeightRatio: 1.22,
      hardMinFontSize: 11,
    });
    const contTitleLine = fittedContTitle.lines.join('');
    const contTitleBlockH = Math.max(
      isCompactInterlinear ? 26 : 32,
      fittedContTitle.lines.length * fittedContTitle.lineHeight
    );
    const contHeaderH = isCompactInterlinear
      ? Math.max(40, contTitleBlockH + 12)
      : opts.layers.showHeaderMeta
        ? Math.max(76, contTitleBlockH + 38)
        : Math.max(54, contTitleBlockH + 18);
    const contHeaderBottomY = headerTopY + contHeaderH;

    // 3. Available body heights (guaranteed breathing room above compact corner QR footer)
    // Compact: 10px matches the draw-time `topBuffer`, plus a 6px hairline gap above the footer
    // (each band already carries its own `padBottom`), so no band-sized blank is wasted.
    const bodyVerticalBuffer = isCompactInterlinear ? 16 : 32;
    const firstAvailableBodyH = Math.max(
      260,
      canvasHeight - firstHeaderBottomY - footer.height - footer.bottomMargin - bodyVerticalBuffer
    );
    const contAvailableBodyH = Math.max(
      260,
      canvasHeight - contHeaderBottomY - footer.height - footer.bottomMargin - bodyVerticalBuffer
    );

    const activeGridBlocks = opts.selectedBlockIds
      ? opts.allBlocks.filter((b) => opts.selectedBlockIds!.has(b.id))
      : opts.allBlocks;

    const useGridLayout =
      opts.layoutStyle === 'siddham-blocks' && activeGridBlocks.length > 0;

    // Pick crisp readable scale:
    // - If everything fits cleanly on 1 page at a gentle single-page scale, keep it as 1 page.
    // - Otherwise lock to a crisp book-like multi-page scale and auto-split cleanly.
    const singlePageCandidateScales = [1.04, 0.96, 0.88];
    const multiPageDefaultScale = isCompactInterlinear
      ? opts.ratio === '3:4'
        ? 0.92
        : 0.98
      : opts.ratio === '3:4'
        ? 0.88
        : 0.94;

    let chosenScale = multiPageDefaultScale;
    let chosenVerseCards: PreparedVerseCard[] = [];
    let chosenCompactBands: CompactInterlinearBand[] = [];
    let chosenGridMetrics: GridMetrics = computeGridMetrics(
      activeGridBlocks.length,
      opts.layers,
      innerWidth,
      chosenScale
    );

    const pages: PlannedPosterPage[] = [];

    if (isCompactInterlinear) {
      // Compact interlinear horizontal-band layout (Image-2 style)
      let fitsSinglePage = false;
      if (opts.selectedVerseIndices.length <= 24) {
        const compactSingleScales = [1.1, 1.02, 0.96];
        for (const sc of compactSingleScales) {
          const bands = buildCompactInterlinearBands(mCtx, opts, sc, innerWidth);
          const totalH = bands.reduce((acc, b) => acc + b.bandHeight, 0);
          if (totalH <= firstAvailableBodyH) {
            chosenScale = sc;
            chosenCompactBands = bands;
            fitsSinglePage = true;
            break;
          }
        }
      }

      if (!fitsSinglePage) {
        chosenScale = multiPageDefaultScale;
        chosenCompactBands = buildCompactInterlinearBands(mCtx, opts, chosenScale, innerWidth);
      }

      const compactTypo = computeCompactTypography(chosenScale);
      let currentBands: CompactInterlinearBand[] = [];
      let currentUsedH = 0;

      // Max px each inter-band gap may be tightened (≈40% of the band's own top+bottom padding),
      // so a page fills its last row instead of leaving a band-sized blank above the footer.
      const maxGapSqueeze = Math.max(2, Math.round((compactTypo.padTop + compactTypo.padBottom) * 0.4));
      // Max px each gap may be loosened on non-final pages to spread small leftovers evenly.
      const maxGapStretch = Math.max(2, Math.round(6 * chosenScale));

      const pushCompactPage = (
        bandsForPage: CompactInterlinearBand[],
        rawUsedH: number,
        isFinalPage = false
      ) => {
        const pageIndex = pages.length;
        const isCont = pageIndex > 0;
        const availH = isCont ? contAvailableBodyH : firstAvailableBodyH;
        const gaps = bandsForPage.length - 1;
        let gapAdjust = 0;
        if (gaps > 0 && rawUsedH > availH) {
          gapAdjust = -Math.ceil((rawUsedH - availH) / gaps);
        } else if (gaps > 0 && !isFinalPage && rawUsedH < availH) {
          gapAdjust = Math.min(maxGapStretch, Math.floor((availH - rawUsedH) / gaps));
        }
        const usedH = rawUsedH + gapAdjust * Math.max(0, gaps);
        const firstBand = bandsForPage[0];
        const lastBand = bandsForPage[bandsForPage.length - 1];
        const distinctVerses = new Set<number>();
        for (const b of bandsForPage) {
          if (b.tokens.length > 0) {
            for (const t of b.tokens) distinctVerses.add(t.verseIndex);
          } else {
            distinctVerses.add(b.firstVerseIndex);
          }
        }
        pages.push({
          pageIndex,
          pageNumber: pageIndex + 1,
          totalPages: 0, // filled below
          isContinuation: isCont,
          headerBottomY: isCont ? contHeaderBottomY : firstHeaderBottomY,
          availableBodyHeight: availH,
          usedBodyHeight: usedH,
          startVerseIndex: firstBand.firstVerseIndex,
          firstVerseNumber: firstBand.firstVerseNumber,
          lastVerseNumber: lastBand.lastVerseNumber,
          itemCount: bandsForPage.length,
          rangeLabelZh: buildPageRangeLabelForCompactBands(bandsForPage),
          qrUrl: resolvePageQrUrl(opts, firstBand.firstVerseIndex, distinctVerses.size === 1),
          compactBands: bandsForPage,
          compactBandGapAdjust: gapAdjust,
          verseCards: [],
          gridBlocks: [],
          gridBlockStartIndex: 0,
        });
      };

      const getCompactBudget = () =>
        pages.length === 0 ? firstAvailableBodyH : contAvailableBodyH;

      /** True if `h` fits on the current page, allowing a gentle squeeze across its inter-band gaps. */
      const fitsOnCurrentPage = (h: number) => {
        const budget = getCompactBudget();
        const gapsAfterAdd = currentBands.length; // (n + 1) bands → n gaps
        return currentUsedH + h <= budget + gapsAfterAdd * maxGapSqueeze;
      };

      for (const rawBand of chosenCompactBands) {
        if (fitsOnCurrentPage(rawBand.bandHeight)) {
          currentBands.push(rawBand);
          currentUsedH += rawBand.bandHeight;
          continue;
        }

        if (currentBands.length > 0) {
          pushCompactPage(currentBands, currentUsedH);
          currentBands = [];
          currentUsedH = 0;
        }

        const freshBudget = getCompactBudget();
        if (rawBand.bandHeight <= freshBudget) {
          currentBands = [rawBand];
          currentUsedH = rawBand.bandHeight;
          continue;
        }

        const splitBands = splitOversizedCompactBand(
          rawBand,
          freshBudget,
          contAvailableBodyH,
          compactTypo
        );
        for (const sb of splitBands) {
          if (currentBands.length === 0 || fitsOnCurrentPage(sb.bandHeight)) {
            currentBands.push(sb);
            currentUsedH += sb.bandHeight;
          } else {
            pushCompactPage(currentBands, currentUsedH);
            currentBands = [sb];
            currentUsedH = sb.bandHeight;
          }
        }
      }

      if (currentBands.length > 0) {
        pushCompactPage(currentBands, currentUsedH, true);
      }
    } else if (useGridLayout) {
      let fitsSinglePage = false;
      for (const sc of singlePageCandidateScales) {
        const gm = computeGridMetrics(activeGridBlocks.length, opts.layers, innerWidth, sc);
        const totalRows = Math.max(1, Math.ceil(activeGridBlocks.length / gm.cols));
        const totalH = totalRows * gm.tileH + Math.max(0, totalRows - 1) * gm.gap;
        if (totalH <= firstAvailableBodyH) {
          chosenScale = sc;
          chosenGridMetrics = gm;
          fitsSinglePage = true;
          break;
        }
      }

      if (!fitsSinglePage) {
        chosenScale = multiPageDefaultScale;
        chosenGridMetrics = computeGridMetrics(
          activeGridBlocks.length,
          opts.layers,
          innerWidth,
          chosenScale
        );
      }

      const { cols, tileH, gap } = chosenGridMetrics;
      const rowsPerFirstPage = Math.max(
        1,
        Math.floor((firstAvailableBodyH + gap) / (tileH + gap))
      );
      const rowsPerContPage = Math.max(
        1,
        Math.floor((contAvailableBodyH + gap) / (tileH + gap))
      );

      let cursor = 0;
      let pageIndex = 0;
      while (cursor < activeGridBlocks.length) {
        const isCont = pageIndex > 0;
        const maxRows = isCont ? rowsPerContPage : rowsPerFirstPage;
        const availH = isCont ? contAvailableBodyH : firstAvailableBodyH;
        const hdrBottomY = isCont ? contHeaderBottomY : firstHeaderBottomY;
        const chunk = activeGridBlocks.slice(cursor, cursor + maxRows * cols);
        const chunkRows = Math.max(1, Math.ceil(chunk.length / cols));
        const usedH = chunkRows * tileH + Math.max(0, chunkRows - 1) * gap;

        const firstBlk = chunk[0];
        const lastBlk = chunk[chunk.length - 1];
        const startBlockNum = cursor + 1;
        const endBlockNum = cursor + chunk.length;
        const distinctVerses = new Set(chunk.map((b) => b.verseIndex));

        pages.push({
          pageIndex,
          pageNumber: pageIndex + 1,
          totalPages: 0, // filled below
          isContinuation: isCont,
          headerBottomY: hdrBottomY,
          availableBodyHeight: availH,
          usedBodyHeight: usedH,
          startVerseIndex: firstBlk.verseIndex,
          firstVerseNumber: firstBlk.verseNumber,
          lastVerseNumber: lastBlk.verseNumber,
          firstBlockNumber: startBlockNum,
          lastBlockNumber: endBlockNum,
          itemCount: chunk.length,
          rangeLabelZh:
            startBlockNum === endBlockNum
              ? `字块 #${startBlockNum}`
              : `字块 #${startBlockNum}–#${endBlockNum}`,
          qrUrl: resolvePageQrUrl(opts, firstBlk.verseIndex, distinctVerses.size === 1),
          compactBands: [],
          verseCards: [],
          gridBlocks: chunk,
          gridBlockStartIndex: cursor,
        });

        cursor += chunk.length;
        pageIndex += 1;
      }
    } else {
      // Verse-rows layout
      // Fast heuristic: only attempt single-page shrinking when selected verses <= 10
      // (avoids redundant 3x measurement passes on 427-verse dhāraṇīs!)
      let fitsSinglePage = false;
      if (opts.selectedVerseIndices.length <= 10) {
        for (const sc of singlePageCandidateScales) {
          const cards = buildPreparedVerseCards(mCtx, opts, palette, sc, innerWidth);
          const gap = Math.round(18 * sc);
          const totalH =
            cards.reduce((acc, c) => acc + c.totalHeight, 0) +
            Math.max(0, cards.length - 1) * gap;
          if (totalH <= firstAvailableBodyH) {
            chosenScale = sc;
            chosenVerseCards = cards;
            fitsSinglePage = true;
            break;
          }
        }
      }

      if (!fitsSinglePage) {
        chosenScale = multiPageDefaultScale;
        chosenVerseCards = buildPreparedVerseCards(mCtx, opts, palette, chosenScale, innerWidth);
      }

      const gap = Math.round(18 * chosenScale);
      let currentCards: PreparedVerseCard[] = [];
      let currentUsedH = 0;

      const pushPage = (cardsForPage: PreparedVerseCard[], usedH: number) => {
        const pageIndex = pages.length;
        const isCont = pageIndex > 0;
        const firstCard = cardsForPage[0];
        const lastCard = cardsForPage[cardsForPage.length - 1];
        const distinctVerses = new Set(cardsForPage.map((c) => c.verseIndex));
        pages.push({
          pageIndex,
          pageNumber: pageIndex + 1,
          totalPages: 0, // filled below
          isContinuation: isCont,
          headerBottomY: isCont ? contHeaderBottomY : firstHeaderBottomY,
          availableBodyHeight: isCont ? contAvailableBodyH : firstAvailableBodyH,
          usedBodyHeight: usedH,
          startVerseIndex: firstCard.verseIndex,
          firstVerseNumber: firstCard.verseNumber,
          lastVerseNumber: lastCard.verseNumber,
          itemCount: cardsForPage.length,
          rangeLabelZh: buildPageRangeLabelForVerses(cardsForPage),
          qrUrl: resolvePageQrUrl(opts, firstCard.verseIndex, distinctVerses.size === 1),
          compactBands: [],
          verseCards: cardsForPage,
          gridBlocks: [],
          gridBlockStartIndex: 0,
        });
      };

      const getCurrentPageBudget = () =>
        pages.length === 0 ? firstAvailableBodyH : contAvailableBodyH;

      for (const rawCard of chosenVerseCards) {
        const budget = getCurrentPageBudget();
        const nextUsed =
          currentCards.length === 0 ? rawCard.totalHeight : currentUsedH + gap + rawCard.totalHeight;

        if (nextUsed <= budget) {
          currentCards.push(rawCard);
          currentUsedH = nextUsed;
          continue;
        }

        // Current page already has content -> flush it and start a fresh continuation page
        if (currentCards.length > 0) {
          pushPage(currentCards, currentUsedH);
          currentCards = [];
          currentUsedH = 0;
        }

        const freshBudget = getCurrentPageBudget();
        if (rawCard.totalHeight <= freshBudget) {
          currentCards = [rawCard];
          currentUsedH = rawCard.totalHeight;
          continue;
        }

        // Single card exceeds even an empty page -> split cleanly across continuation sub-cards
        const subCards = splitOversizedVerseCard(
          rawCard,
          freshBudget,
          contAvailableBodyH,
          chosenScale
        );
        for (const sub of subCards) {
          const subBudget = getCurrentPageBudget();
          const subNextUsed =
            currentCards.length === 0 ? sub.totalHeight : currentUsedH + gap + sub.totalHeight;
          if (subNextUsed <= subBudget) {
            currentCards.push(sub);
            currentUsedH = subNextUsed;
          } else {
            if (currentCards.length > 0) {
              pushPage(currentCards, currentUsedH);
            }
            currentCards = [sub];
            currentUsedH = sub.totalHeight;
          }
        }
      }

      if (currentCards.length > 0) {
        pushPage(currentCards, currentUsedH);
      }
    }

    // Fallback: if all text layers were unchecked, still emit 1 clean cover/QR page
    if (pages.length === 0) {
      const firstVerseIdx = opts.selectedVerseIndices[0] ?? 0;
      const firstVerseNum = opts.entry.verses[firstVerseIdx]?.index ?? 1;
      pages.push({
        pageIndex: 0,
        pageNumber: 1,
        totalPages: 1,
        isContinuation: false,
        headerBottomY: firstHeaderBottomY,
        availableBodyHeight: firstAvailableBodyH,
        usedBodyHeight: 0,
        startVerseIndex: firstVerseIdx,
        firstVerseNumber: firstVerseNum,
        lastVerseNumber: firstVerseNum,
        itemCount: 0,
        rangeLabelZh: '经题与扫码卡',
        qrUrl: resolvePageQrUrl(opts, firstVerseIdx, opts.selectedVerseIndices.length === 1),
        compactBands: [],
        verseCards: [],
        gridBlocks: [],
        gridBlockStartIndex: 0,
      });
    }

    const totalPages = pages.length;
    for (const p of pages) {
      p.totalPages = totalPages;
    }

    const fileBaseName = sanitizePosterFileBaseName(opts.entry.titleZh, 32, '梵音分享卡');

    return {
      opts,
      isCompactInterlinear,
      isRenHuiHanPoster,
      canvasWidth,
      canvasHeight,
      padX,
      innerWidth,
      scale: chosenScale,
      palette,
      totalPages,
      pages,
      firstHeader: {
        topY: headerTopY,
        titleFontSize,
        titleFont,
        titleLineHeight,
        titleLines,
        sktTitleFont,
        sktLineHeight: sktLineH,
        sktTitleLines,
        metaRowH,
        bottomY: firstHeaderBottomY,
        sealSize,
      },
      contHeader: {
        topY: headerTopY,
        titleFontSize: fittedContTitle.fontSize,
        titleFont: fittedContTitle.font,
        titleLineHeight: fittedContTitle.lineHeight,
        titleLines: fittedContTitle.lines,
        titleMaxW: contTitleMaxW,
        titleLine: contTitleLine,
        bottomY: contHeaderBottomY,
      },
      footer,
      compactTypography: computeCompactTypography(chosenScale),
      gridMetrics: chosenGridMetrics,
      fileBaseName,
      ratioSlug,
    };
  } finally {
    if (ownedMeasureCanvas) {
      ownedMeasureCanvas.width = 0;
      ownedMeasureCanvas.height = 0;
    }
  }
}

export function buildPosterPageFileName(plan: SharePosterPlan, pageIndex: number): string {
  const safeIdx = Math.max(0, Math.min(plan.totalPages - 1, pageIndex));
  const pageNumber = safeIdx + 1;
  if (plan.totalPages <= 1) {
    return `${plan.fileBaseName}_梵音分享卡_${plan.ratioSlug}.png`;
  }
  const padDigits = Math.max(2, String(plan.totalPages).length);
  const pageStr = String(pageNumber).padStart(padDigits, '0');
  return `${plan.fileBaseName}_第${pageStr}张_共${plan.totalPages}张_${plan.ratioSlug}.png`;
}

export function buildPosterZipFileName(plan: SharePosterPlan): string {
  return `${plan.fileBaseName}_全套${plan.totalPages}张_${plan.ratioSlug}.zip`;
}

function drawOrnamentalFrame(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  palette: ThemePalette,
  isRenHuiHanPoster = false,
  theme: PosterThemeId = 'xuan-light'
): void {
  const bgGrad = ctx.createLinearGradient(0, 0, 0, height);
  if (isRenHuiHanPoster && theme === 'xuan-light') {
    // Authentic Ren Hui Cao Tang warm bright Xuan chanting-book paper
    bgGrad.addColorStop(0, '#fffdf7');
    bgGrad.addColorStop(1, '#f8f2e4');
  } else {
    bgGrad.addColorStop(0, palette.bgTop);
    bgGrad.addColorStop(1, palette.bgBottom);
  }
  ctx.fillStyle = bgGrad;
  ctx.fillRect(0, 0, width, height);

  // Subtle top lotus radial glow
  const glow = ctx.createRadialGradient(width / 2, 160, 20, width / 2, 160, 520);
  glow.addColorStop(0, palette.goldSoft);
  glow.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = glow;
  ctx.fillRect(0, 0, width, 720);

  // Outer & inner traditional manuscript borders (朱丝双栏)
  const m1 = 28;
  const m2 = 38;
  ctx.strokeStyle = palette.borderOuter;
  ctx.lineWidth = isRenHuiHanPoster ? 3.2 : 2.5;
  ctx.strokeRect(m1, m1, width - m1 * 2, height - m1 * 2);

  ctx.strokeStyle = isRenHuiHanPoster
    ? theme === 'sutra-dark'
      ? 'rgba(218, 120, 110, 0.45)'
      : 'rgba(158, 42, 43, 0.44)'
    : palette.borderInner;
  ctx.lineWidth = 1.25;
  ctx.strokeRect(m2, m2, width - m2 * 2, height - m2 * 2);

  if (isRenHuiHanPoster) {
    // Authentic Ren Hui Cao Tang four-corner Zhu-Si-Lan square ornaments
    const cSize = 16;
    ctx.strokeStyle = palette.vermilion;
    ctx.lineWidth = 1.8;
    const sqCorners: Array<[number, number]> = [
      [m1, m1],
      [width - m1 - cSize, m1],
      [m1, height - m1 - cSize],
      [width - m1 - cSize, height - m1 - cSize],
    ];
    for (const [cx, cy] of sqCorners) {
      ctx.strokeRect(cx, cy, cSize, cSize);
    }
    return;
  }

  // Corner auspicious L-brackets
  const cornerLen = 28;
  ctx.strokeStyle = palette.vermilion;
  ctx.lineWidth = 4;
  const corners: Array<[number, number, number, number]> = [
    [m1 - 2, m1 - 2, 1, 1],
    [width - m1 + 2, m1 - 2, -1, 1],
    [m1 - 2, height - m1 + 2, 1, -1],
    [width - m1 + 2, height - m1 + 2, -1, -1],
  ];
  for (const [cx, cy, dx, dy] of corners) {
    ctx.beginPath();
    ctx.moveTo(cx, cy + dy * cornerLen);
    ctx.lineTo(cx, cy);
    ctx.lineTo(cx + dx * cornerLen, cy);
    ctx.stroke();
  }
}

function drawFirstPageHeader(
  ctx: CanvasRenderingContext2D,
  plan: SharePosterPlan,
  page: PlannedPosterPage
): void {
  const {
    opts,
    isCompactInterlinear,
    isRenHuiHanPoster,
    palette,
    padX,
    innerWidth,
    canvasWidth,
    firstHeader,
  } = plan;

  if (isCompactInterlinear) {
    const sealReserveW = opts.layers.showBijaSeal ? firstHeader.sealSize + 20 : 0;
    const titleMaxW = innerWidth - sealReserveW;
    const centered = !opts.layers.showBijaSeal;
    const textX = centered ? canvasWidth / 2 : padX;

    let curY = firstHeader.topY;
    ctx.save();
    ctx.textAlign = centered ? 'center' : 'left';
    ctx.textBaseline = 'alphabetic';

    if (isRenHuiHanPoster) {
      ctx.font = `600 18px ${FONT_STACK_ZH_SERIF}`;
      ctx.fillStyle = palette.gold;
      ctx.fillText('南無本師釋迦牟尼佛', textX, curY + 20, titleMaxW);
      curY += 32;
    }

    ctx.font = firstHeader.titleFont;
    ctx.fillStyle = isRenHuiHanPoster ? palette.vermilion : palette.textPrimary;
    for (const line of firstHeader.titleLines) {
      curY += Math.round(firstHeader.titleLineHeight * 0.84);
      ctx.fillText(line, textX, curY, titleMaxW);
      curY += Math.round(firstHeader.titleLineHeight * 0.16);
    }

    if (opts.layers.showHeaderMeta || isRenHuiHanPoster) {
      const pageSuffix = page.totalPages > 1 ? ` · 第 ${page.pageNumber}/${page.totalPages} 页` : '';
      const rubyMode = opts.layers.hanRubyMode ?? 'all';
      const rubyEditionTag =
        rubyMode === 'all'
          ? '古籍全字注音'
          : rubyMode === 'overrides'
            ? '佛经审音正读版'
            : '清净古籍原文';
      const rawMeta = isRenHuiHanPoster
        ? `${opts.entry.taishoNo ? `${opts.entry.taishoNo} · ` : ''}${rubyEditionTag}${pageSuffix}`
        : `${opts.entry.taishoNo} · ${opts.entry.deityZh}${pageSuffix}`;
      const metaFont = `600 18px ${FONT_STACK_ZH_SANS}`;
      const metaText = truncateSingleLine(ctx, rawMeta, metaFont, titleMaxW);
      ctx.font = metaFont;
      ctx.fillStyle = palette.gold;
      ctx.fillText(metaText, textX, curY + 21, titleMaxW);
      curY += firstHeader.metaRowH;
    } else if (page.totalPages > 1) {
      // Subtle inline page badge in top-right when meta line is hidden
      const tag = `第 ${page.pageNumber}/${page.totalPages} 页`;
      ctx.font = `700 17px ${FONT_STACK_MONO}`;
      ctx.fillStyle = palette.compactVerseNum;
      ctx.textAlign = 'right';
      ctx.fillText(tag, canvasWidth - padX, firstHeader.bottomY - 12);
    }

    if (opts.layers.showBijaSeal) {
      const seal = resolveEntryBijaSeal(opts.entry);
      const sealSize = firstHeader.sealSize;
      const sx = canvasWidth - padX - sealSize;
      const sy = firstHeader.topY;

      ctx.fillStyle = palette.sealBg;
      ctx.beginPath();
      drawRoundedRectPath(ctx, sx, sy, sealSize, sealSize, 12);
      ctx.fill();

      ctx.strokeStyle = 'rgba(255, 248, 238, 0.55)';
      ctx.lineWidth = 2;
      ctx.beginPath();
      drawRoundedRectPath(ctx, sx + 5, sy + 5, sealSize - 10, sealSize - 10, 8);
      ctx.stroke();

      ctx.fillStyle = palette.sealText;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.font = `400 ${Math.round(sealSize * 0.44)}px ${FONT_STACK_SIDDHAM}`;
      ctx.fillText(seal.siddham, sx + sealSize / 2, sy + Math.round(sealSize * 0.47));
      ctx.font = `700 ${Math.round(sealSize * 0.17)}px ${FONT_STACK_IAST}`;
      ctx.fillText(seal.iast, sx + sealSize / 2, sy + Math.round(sealSize * 0.82));
    }

    const dividerY = firstHeader.bottomY - 4;
    ctx.strokeStyle = palette.borderOuter;
    ctx.lineWidth = isRenHuiHanPoster ? 1.8 : 1.2;
    ctx.beginPath();
    ctx.moveTo(padX, dividerY);
    ctx.lineTo(canvasWidth - padX, dividerY);
    ctx.stroke();
    if (isRenHuiHanPoster) {
      ctx.strokeStyle = palette.borderInner;
      ctx.lineWidth = 0.9;
      ctx.beginPath();
      ctx.moveTo(padX, dividerY + 4);
      ctx.lineTo(canvasWidth - padX, dividerY + 4);
      ctx.stroke();
    }
    ctx.restore();
    return;
  }

  const sealReserveW = opts.layers.showBijaSeal ? firstHeader.sealSize + 24 : 0;
  const titleMaxW = innerWidth - sealReserveW;

  let curY = firstHeader.topY;

  if (isRenHuiHanPoster) {
    ctx.save();
    ctx.textAlign = 'left';
    ctx.textBaseline = 'alphabetic';
    ctx.font = `600 18px ${FONT_STACK_ZH_SERIF}`;
    ctx.fillStyle = palette.gold;
    ctx.fillText('南無本師釋迦牟尼佛', padX, curY + 20, titleMaxW);
    ctx.restore();
    curY += 32;
  }

  if (opts.layers.showHeaderMeta || isRenHuiHanPoster) {
    const pagePillText = page.totalPages > 1 ? `第 ${page.pageNumber}/${page.totalPages} 页` : '';
    let pagePillW = 0;
    if (pagePillText) {
      ctx.font = `700 20px ${FONT_STACK_MONO}`;
      pagePillW = Math.ceil(ctx.measureText(pagePillText).width) + 28;
    }

    const badgeMaxW = pagePillW > 0 ? Math.max(180, titleMaxW - pagePillW - 12) : titleMaxW;
    const rubyMode = opts.layers.hanRubyMode ?? 'all';
    const rubyEditionTag =
      rubyMode === 'all'
        ? '古籍全字注音'
        : rubyMode === 'overrides'
          ? '佛经审音正读版'
          : '清净古籍原文';
    const rawBadge = isRenHuiHanPoster
      ? `${opts.entry.taishoNo ? `${opts.entry.taishoNo}  ·  ` : ''}${rubyEditionTag}`
      : `${opts.entry.taishoNo}  ·  本尊：${opts.entry.deityZh}`;
    const badgeText = truncateSingleLine(
      ctx,
      rawBadge,
      `600 21px ${FONT_STACK_ZH_SANS}`,
      badgeMaxW - 28
    );
    ctx.font = `600 21px ${FONT_STACK_ZH_SANS}`;
    const bw = Math.min(badgeMaxW, Math.ceil(ctx.measureText(badgeText).width) + 30);

    ctx.fillStyle = palette.vermilionSoft;
    ctx.beginPath();
    drawRoundedRectPath(ctx, padX, curY, bw, 35, 8);
    ctx.fill();
    ctx.strokeStyle = palette.borderInner;
    ctx.lineWidth = 1;
    ctx.stroke();

    ctx.fillStyle = palette.vermilion;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillText(badgeText, padX + 15, curY + 18, bw - 22);

    if (pagePillText) {
      const px = padX + bw + 10;
      ctx.fillStyle = palette.goldSoft;
      ctx.beginPath();
      drawRoundedRectPath(ctx, px, curY, pagePillW, 35, 8);
      ctx.fill();
      ctx.strokeStyle = palette.borderOuter;
      ctx.lineWidth = 1;
      ctx.stroke();

      ctx.fillStyle = palette.gold;
      ctx.font = `700 20px ${FONT_STACK_MONO}`;
      ctx.textAlign = 'center';
      ctx.fillText(pagePillText, px + pagePillW / 2, curY + 18);
      ctx.textAlign = 'left';
    }

    curY += firstHeader.metaRowH;
  }

  ctx.textAlign = 'left';
  ctx.textBaseline = 'alphabetic';
  ctx.font = firstHeader.titleFont;
  ctx.fillStyle = isRenHuiHanPoster ? palette.vermilion : palette.textPrimary;
  for (const line of firstHeader.titleLines) {
    curY += Math.round(firstHeader.titleLineHeight * 0.84);
    ctx.fillText(line, padX, curY);
    curY += Math.round(firstHeader.titleLineHeight * 0.16);
  }

  if (firstHeader.sktTitleLines.length > 0) {
    ctx.font = firstHeader.sktTitleFont;
    ctx.fillStyle = palette.gold;
    const sktStep = firstHeader.sktLineHeight;
    for (const sLine of firstHeader.sktTitleLines) {
      curY += Math.round(sktStep * 0.86);
      ctx.fillText(sLine, padX, curY, titleMaxW);
      curY += Math.round(sktStep * 0.14);
    }
  }

  // Right-side Vermilion Bīja Seal
  if (opts.layers.showBijaSeal) {
    const seal = resolveEntryBijaSeal(opts.entry);
    const sealSize = firstHeader.sealSize;
    const sx = canvasWidth - padX - sealSize;
    const sy = firstHeader.topY + 2;

    ctx.save();
    ctx.fillStyle = palette.sealBg;
    ctx.beginPath();
    drawRoundedRectPath(ctx, sx, sy, sealSize, sealSize, 16);
    ctx.fill();

    ctx.strokeStyle = 'rgba(255, 248, 238, 0.55)';
    ctx.lineWidth = 2.5;
    ctx.beginPath();
    drawRoundedRectPath(ctx, sx + 7, sy + 7, sealSize - 14, sealSize - 14, 10);
    ctx.stroke();

    ctx.fillStyle = palette.sealText;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.font = `400 ${Math.round(sealSize * 0.42)}px ${FONT_STACK_SIDDHAM}`;
    ctx.fillText(seal.siddham, sx + sealSize / 2, sy + Math.round(sealSize * 0.48));

    ctx.font = `700 ${Math.round(sealSize * 0.155)}px ${FONT_STACK_IAST}`;
    ctx.fillText(seal.iast, sx + sealSize / 2, sy + Math.round(sealSize * 0.83));
    ctx.restore();
  }

  // Header divider
  const dividerY = firstHeader.bottomY - 6;
  ctx.strokeStyle = palette.borderOuter;
  ctx.lineWidth = isRenHuiHanPoster ? 1.8 : 1.4;
  ctx.beginPath();
  ctx.moveTo(padX, dividerY);
  ctx.lineTo(canvasWidth - padX, dividerY);
  ctx.stroke();
  if (isRenHuiHanPoster) {
    ctx.strokeStyle = palette.borderInner;
    ctx.lineWidth = 0.9;
    ctx.beginPath();
    ctx.moveTo(padX, dividerY + 4);
    ctx.lineTo(canvasWidth - padX, dividerY + 4);
    ctx.stroke();
  }

  // If showHeaderMeta was off on a multi-page set, stamp a subtle page pill on the divider
  if (!opts.layers.showHeaderMeta && !isRenHuiHanPoster && page.totalPages > 1) {
    const tag = `第 ${page.pageNumber} / ${page.totalPages} 页`;
    ctx.save();
    ctx.font = `700 18px ${FONT_STACK_MONO}`;
    const tw = ctx.measureText(tag).width + 24;
    const tx = canvasWidth / 2 - tw / 2;
    ctx.fillStyle = palette.bgTop;
    ctx.fillRect(tx, dividerY - 12, tw, 24);
    ctx.fillStyle = palette.gold;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(tag, canvasWidth / 2, dividerY);
    ctx.restore();
  }
}

function drawContinuationHeader(
  ctx: CanvasRenderingContext2D,
  plan: SharePosterPlan,
  page: PlannedPosterPage
): void {
  const { opts, isCompactInterlinear, isRenHuiHanPoster, palette, padX, canvasWidth, contHeader } =
    plan;
  const topY = contHeader.topY;

  if (isCompactInterlinear) {
    ctx.save();
    const pageText = `第 ${page.pageNumber}/${page.totalPages} 页`;
    ctx.font = `700 18px ${FONT_STACK_MONO}`;
    const pageTextW = Math.ceil(ctx.measureText(pageText).width);
    const rightX = canvasWidth - padX;
    ctx.fillStyle = isRenHuiHanPoster ? palette.gold : palette.compactVerseNum;
    ctx.textAlign = 'right';
    ctx.textBaseline = 'alphabetic';
    ctx.fillText(pageText, rightX, topY + 23);

    if ((opts.layers.showHeaderMeta || isRenHuiHanPoster) && contHeader.titleLines.length >= 2) {
      ctx.font = `600 13px ${FONT_STACK_ZH_SANS}`;
      ctx.fillStyle = palette.gold;
      ctx.fillText(page.rangeLabelZh, rightX, topY + 41, Math.max(120, pageTextW + 16));
    }

    const maxLeftW = Math.min(contHeader.titleMaxW, Math.max(180, rightX - pageTextW - padX - 18));
    ctx.font = contHeader.titleFont;
    ctx.fillStyle = isRenHuiHanPoster ? palette.vermilion : palette.textPrimary;
    ctx.textAlign = 'left';
    let curY = topY + (contHeader.titleLines.length === 1 ? 4 : 1);
    for (const line of contHeader.titleLines) {
      curY += Math.round(contHeader.titleLineHeight * 0.84);
      ctx.fillText(line, padX, curY, maxLeftW);
      curY += Math.round(contHeader.titleLineHeight * 0.16);
    }

    const dividerY = contHeader.bottomY - 4;
    ctx.strokeStyle = palette.borderOuter;
    ctx.lineWidth = isRenHuiHanPoster ? 1.5 : 1.1;
    ctx.beginPath();
    ctx.moveTo(padX, dividerY);
    ctx.lineTo(canvasWidth - padX, dividerY);
    ctx.stroke();
    if (isRenHuiHanPoster) {
      ctx.strokeStyle = palette.borderInner;
      ctx.lineWidth = 0.8;
      ctx.beginPath();
      ctx.moveTo(padX, dividerY + 3.5);
      ctx.lineTo(canvasWidth - padX, dividerY + 3.5);
      ctx.stroke();
    }
    ctx.restore();
    return;
  }

  // Right-side page indicator pill
  const pageText = `第 ${page.pageNumber} / ${page.totalPages} 页`;
  ctx.save();
  ctx.font = `700 21px ${FONT_STACK_MONO}`;
  const pillW = Math.max(150, Math.ceil(ctx.measureText(pageText).width) + 34);
  const pillH = 40;
  const pillX = canvasWidth - padX - pillW;
  const pillY = topY + 4;

  ctx.fillStyle = palette.vermilion;
  ctx.beginPath();
  drawRoundedRectPath(ctx, pillX, pillY, pillW, pillH, 20);
  ctx.fill();

  ctx.fillStyle = '#fff8ee';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(pageText, pillX + pillW / 2, pillY + pillH / 2 + 1);
  ctx.restore();

  // Left-side compact adaptive running title & optional metadata subtitle (zero truncation)
  ctx.save();
  ctx.textAlign = 'left';
  ctx.textBaseline = 'alphabetic';
  ctx.font = contHeader.titleFont;
  ctx.fillStyle = palette.textPrimary;
  const leftMaxW = Math.min(contHeader.titleMaxW, Math.max(120, pillX - padX - 18));
  let curY = topY + 4;
  for (const line of contHeader.titleLines) {
    curY += Math.round(contHeader.titleLineHeight * 0.84);
    ctx.fillText(line, padX, curY, leftMaxW);
    curY += Math.round(contHeader.titleLineHeight * 0.16);
  }

  if (opts.layers.showHeaderMeta) {
    const subText = truncateSingleLine(
      ctx,
      `${opts.entry.taishoNo}  ·  ${page.rangeLabelZh}`,
      `600 19px ${FONT_STACK_ZH_SANS}`,
      leftMaxW
    );
    ctx.font = `600 19px ${FONT_STACK_ZH_SANS}`;
    ctx.fillStyle = palette.gold;
    ctx.fillText(subText, padX, Math.max(curY + 24, topY + 60));
  }
  ctx.restore();

  // Divider line
  const dividerY = contHeader.bottomY - 6;
  ctx.strokeStyle = palette.borderOuter;
  ctx.lineWidth = 1.4;
  ctx.beginPath();
  ctx.moveTo(padX, dividerY);
  ctx.lineTo(canvasWidth - padX, dividerY);
  ctx.stroke();
}

/**
 * Uniformly compact, non-intrusive bottom footer with a small corner QR code on the bottom-right,
 * official website URL (`https://sarvakosa.com`), and quiet small-print explanation on the left.
 */
function drawFooter(
  ctx: CanvasRenderingContext2D,
  plan: SharePosterPlan,
  page: PlannedPosterPage
): void {
  const { opts, palette, padX, innerWidth, canvasHeight, footer } = plan;
  const footerY = canvasHeight - footer.bottomMargin - footer.height;
  const isRatio34 = opts.ratio === '3:4';

  ctx.save();

  // Quiet hairline separator separating scripture content from ultra-compact corner footer
  ctx.strokeStyle = palette.borderInner;
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(padX, footerY);
  ctx.lineTo(padX + innerWidth, footerY);
  ctx.stroke();

  // Ultra-compact crisp QR code tucked tightly in bottom-right corner
  const qrSize = footer.qrSize;
  const qrX = padX + innerWidth - qrSize;
  const qrY = footerY + Math.round((footer.height - qrSize) / 2) + 2;

  let qrMatrix;
  try {
    qrMatrix = encodeQrMatrix(page.qrUrl);
  } catch {
    qrMatrix = encodeQrMatrix(OFFICIAL_WEBSITE_URL);
  }
  renderQrToCanvas(ctx, qrMatrix, {
    x: qrX,
    y: qrY,
    size: qrSize,
    darkColor: palette.qrDark,
    lightColor: '#ffffff',
    quietZoneModules: 2,
    cornerRadius: 6,
  });

  // Delicate frame around the compact corner QR code
  ctx.strokeStyle = palette.borderInner;
  ctx.lineWidth = 0.9;
  ctx.beginPath();
  drawRoundedRectPath(ctx, qrX, qrY, qrSize, qrSize, 6);
  ctx.stroke();

  // Ultra-compact 2-line fixed official website & audio note on left
  const leftX = padX;
  const leftMaxW = Math.max(200, qrX - leftX - 16);
  const midY = footerY + Math.round(footer.height / 2) + 2;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'alphabetic';

  // Line 1: Fixed Brand + Official Website URL + Scan hint
  const fsSite = isRatio34 ? 16 : 17;
  const brandPrefix = '梵音宝典 · ';
  const scanSuffix = ' · 扫码听诵';
  const brandFont = `600 ${fsSite}px ${FONT_STACK_ZH_SANS}`;
  const urlFont = `700 ${fsSite}px ${FONT_STACK_MONO}`;
  const suffixFont = `500 ${fsSite - 1}px ${FONT_STACK_ZH_SANS}`;
  const line1Y = midY - 7;

  ctx.font = brandFont;
  const prefixW = ctx.measureText(brandPrefix).width;
  ctx.fillStyle = palette.textSecondary;
  ctx.fillText(brandPrefix, leftX, line1Y, leftMaxW);

  ctx.font = urlFont;
  const urlW = ctx.measureText(OFFICIAL_WEBSITE_URL).width;
  if (prefixW < leftMaxW - 60) {
    ctx.fillStyle = palette.lapis;
    ctx.fillText(OFFICIAL_WEBSITE_URL, leftX + prefixW, line1Y, leftMaxW - prefixW);
  }

  if (prefixW + urlW + 70 < leftMaxW) {
    ctx.font = suffixFont;
    ctx.fillStyle = palette.textMuted;
    ctx.fillText(scanSuffix, leftX + prefixW + urlW, line1Y, leftMaxW - prefixW - urlW);
  }

  // Line 2: Ultra-compact single-line page / legend note
  const scopeText =
    page.totalPages > 1
      ? `第 ${page.pageNumber}/${page.totalPages} 页 · ${page.rangeLabelZh}`
      : opts.selectedVerseIndices.length === 1
        ? `第 ${String(page.firstVerseNumber).padStart(2, '0')} 句跟读`
        : `共 ${opts.selectedVerseIndices.length} 句同步跟诵`;
  const fsSub = isRatio34 ? 13 : 14;
  const line2Y = midY + 19;
  ctx.font = `500 ${fsSub}px ${FONT_STACK_ZH_SANS}`;
  ctx.fillStyle = palette.textMuted;
  ctx.fillText(
    plan.isRenHuiHanPoster
      ? `${scopeText} · 朱色为佛经审音 · 割註略过`
      : `${scopeText} · ${opts.modeLabelZh}（${opts.voiceLabelZh}）`,
    leftX,
    line2Y,
    leftMaxW
  );

  ctx.restore();
}

/**
 * Renders Image-2-style compact interlinear horizontal bands:
 * word-aligned Siddhaṃ, Devanāgarī, IAST, blue Mandarin phonetics, classical zh, IPA,
 * inline vermilion clause numbers, optional emerald-green meanings, and fine hairline rules.
 */
function drawCompactInterlinearBands(
  ctx: CanvasRenderingContext2D,
  plan: SharePosterPlan,
  page: PlannedPosterPage,
  startY: number
): void {
  const { opts, palette, padX, innerWidth, scale, compactTypography: typo } = plan;
  const useRainbow = opts.layers.showRainbowLineGuide !== false;
  const gapAdjust = page.compactBandGapAdjust ?? 0;
  const bandBoxX = padX - 10;
  const bandBoxW = innerWidth + 18;

  const siddhamFont = `400 ${typo.siddhamFs}px ${FONT_STACK_SIDDHAM}`;
  const tibetanFont = `400 ${typo.siddhamFs}px ${FONT_STACK_TIBETAN}`;
  const devaFont = `600 ${typo.devaFs}px ${FONT_STACK_DEVANAGARI}`;
  const iastFont = `600 ${typo.iastFs}px ${FONT_STACK_IAST}`;
  const classicalFont = `600 ${typo.classicalFs}px ${FONT_STACK_ZH_SERIF}`;
  const ipaFont = `400 ${typo.ipaFs}px ${FONT_STACK_IPA}`;
  const meaningZhFont = `500 ${typo.meaningZhFs}px ${FONT_STACK_ZH_SANS}`;
  const meaningEnFont = `400 italic ${typo.meaningEnFs}px ${FONT_STACK_IAST}`;
  const numFont = `700 ${typo.numFs}px ${FONT_STACK_MONO}`;
  const numPadX = Math.round(4 * scale);

  let y = startY;
  let visualRowIdx = 0;

  for (let bandIdx = 0; bandIdx < page.compactBands.length; bandIdx++) {
    const band = page.compactBands[bandIdx];
    const isLastBand = bandIdx === page.compactBands.length - 1;
    const bandTop = y;
    const bandPadTop = plan.isRenHuiHanPoster ? Math.round(3 * scale) : typo.padTop;
    let rowY = bandTop + bandPadTop;

    ctx.save();
    ctx.textAlign = 'left';
    ctx.textBaseline = 'alphabetic';

    const wrappedLines = band.tokens[0]?.wrappedPlainLines;
    const wrappedRubyLines = band.tokens[0]?.wrappedHanRubyLines;
    const isMultiLineWrappedPlain = Boolean(
      band.wrappedPlainLineCount > 1 && band.tokens.length === 1 && (wrappedLines || wrappedRubyLines)
    );

    if (useRainbow && !isMultiLineWrappedPlain) {
      const { fill, edge } = resolvePosterRainbowColors(opts.theme, visualRowIdx++);
      const bandBoxH = Math.max(
        12,
        isLastBand ? band.bandHeight - 3 : band.bandHeight + gapAdjust - 4
      );
      drawRainbowBandBackdrop(ctx, bandBoxX, bandTop + 1, bandBoxW, bandBoxH, 8, 5, fill, edge);
    }

    if (band.wrappedPlainLineCount > 0 && band.tokens.length === 1 && wrappedRubyLines) {
      const tok = band.tokens[0];
      const baseFs = tok.hanRubyBaseFs ?? typo.classicalFs;
      const rubyFs = tok.hanRubyFs ?? 0;
      const lh = band.hanRubyLineH ?? tok.hanRubyLineH ?? typo.classicalSlot;
      for (let i = 0; i < wrappedRubyLines.length; i++) {
        if (useRainbow && isMultiLineWrappedPlain) {
          const { fill, edge } = resolvePosterRainbowColors(opts.theme, visualRowIdx++);
          drawRainbowBandBackdrop(
            ctx,
            bandBoxX,
            rowY - 1,
            bandBoxW,
            Math.max(10, lh - 2),
            6,
            4.5,
            fill,
            edge
          );
        }
        const drawnW = drawPosterHanRubyLine(
          ctx,
          wrappedRubyLines[i],
          padX,
          rowY,
          baseFs,
          rubyFs,
          palette,
          opts.theme,
          palette.textPrimary
        );
        if (i === wrappedRubyLines.length - 1 && tok.showVerseNum) {
          const hasRubyInLine = rubyFs > 0 && wrappedRubyLines[i].some((a) => a.showRuby);
          const charBaseY = rowY + (hasRubyInLine ? rubyFs + 8 : 3) + baseFs;
          ctx.font = numFont;
          ctx.fillStyle = palette.compactVerseNum;
          ctx.fillText(String(tok.verseNumber), padX + Math.min(tok.contentWidth, drawnW) + numPadX, charBaseY);
        }
        rowY += lh;
      }
    } else if (band.wrappedPlainLineCount > 0 && band.tokens.length === 1 && wrappedLines) {
      const tok = band.tokens[0];
      const kind = band.wrappedPlainColorKind ?? 'classical';
      const font =
        kind === 'meaningEn' ? meaningEnFont : kind === 'meaningZh' ? meaningZhFont : classicalFont;
      const color =
        kind === 'meaningEn'
          ? palette.textSecondary
          : kind === 'meaningZh'
            ? palette.compactMeaning
            : palette.textPrimary;
      const lh =
        kind === 'meaningEn'
          ? typo.meaningEnLineH
          : kind === 'meaningZh'
            ? typo.meaningZhLineH
            : typo.classicalSlot;

      const lines = wrappedLines;
      for (let i = 0; i < lines.length; i++) {
        if (useRainbow && isMultiLineWrappedPlain) {
          const { fill, edge } = resolvePosterRainbowColors(opts.theme, visualRowIdx++);
          drawRainbowBandBackdrop(
            ctx,
            bandBoxX,
            rowY - 1,
            bandBoxW,
            Math.max(10, lh - 2),
            6,
            4.5,
            fill,
            edge
          );
        }
        ctx.font = font;
        ctx.fillStyle = color;
        const baseY = rowY + Math.round(lh * 0.78);
        ctx.fillText(lines[i], padX, baseY, tok.contentWidth);
        if (i === lines.length - 1 && tok.showVerseNum) {
          const lineW = Math.min(tok.contentWidth, Math.ceil(ctx.measureText(lines[i]).width));
          ctx.font = numFont;
          ctx.fillStyle = palette.compactVerseNum;
          ctx.fillText(String(tok.verseNumber), padX + lineW + numPadX, baseY);
        }
        rowY += lh;
      }
    } else if (band.tokens.length > 0) {
      let siddhamBaseY: number | null = null;
      let devaBaseY: number | null = null;
      let iastBaseY: number | null = null;
      let phonBaseY: number | null = null;
      let classicalTopY: number | null = null;
      let classicalBaseY: number | null = null;
      let ipaBaseY: number | null = null;

      if (band.hasSiddham) {
        siddhamBaseY = rowY + Math.round(typo.siddhamSlot * 0.78);
        rowY += typo.siddhamSlot;
      }
      if (band.hasDevanagari) {
        devaBaseY = rowY + Math.round(typo.devaSlot * 0.78);
        rowY += typo.devaSlot;
      }
      if (band.hasIast) {
        iastBaseY = rowY + Math.round(typo.iastSlot * 0.78);
        rowY += typo.iastSlot;
      }
      if (band.hasModernPhonetic) {
        phonBaseY = rowY + Math.round(typo.phonSlot * 0.76);
        rowY += typo.phonSlot;
      }
      if (band.hasClassicalZh) {
        classicalTopY = rowY;
        const cSlotH = band.hasHanRuby && band.hanRubyLineH ? band.hanRubyLineH : typo.classicalSlot;
        classicalBaseY = rowY + Math.round(cSlotH * (band.hasHanRuby ? 0.8 : 0.78));
        rowY += cSlotH;
      }
      if (band.hasIpa) {
        ipaBaseY = rowY + Math.round(typo.ipaSlot * 0.78);
        rowY += typo.ipaSlot;
      }

      // Align crisp vermilion clause number alongside the primary chanting line (Phonetic > IAST > Classical > Siddhaṃ)
      const numBaseY =
        phonBaseY ?? iastBaseY ?? classicalBaseY ?? siddhamBaseY ?? devaBaseY ?? ipaBaseY ?? rowY;

      let cursorX = padX;
      for (const tok of band.tokens) {
        if (tok.siddham && siddhamBaseY !== null) {
          ctx.font = TIBETAN_CHAR_RE.test(tok.siddham) ? tibetanFont : siddhamFont;
          ctx.fillStyle = palette.compactSiddham;
          ctx.fillText(tok.siddham, cursorX, siddhamBaseY, tok.contentWidth);
        }
        if (tok.devanagari && devaBaseY !== null) {
          ctx.font = devaFont;
          ctx.fillStyle = palette.textPrimary;
          ctx.fillText(tok.devanagari, cursorX, devaBaseY, tok.contentWidth);
        }
        if (tok.iast && iastBaseY !== null) {
          ctx.font = iastFont;
          ctx.fillStyle = palette.compactIast;
          ctx.fillText(tok.iast, cursorX, iastBaseY, tok.contentWidth);
        }
        if (tok.modernRich && tok.modernRich.length > 0 && phonBaseY !== null) {
          drawPhoneticRichLine(
            ctx,
            tok.modernRich,
            cursorX,
            phonBaseY,
            typo.phonFs,
            palette.compactPhonetic,
            palette.compactPhoneticSub,
            tok.contentWidth
          );
        }
        if (tok.hanRubyAtoms && tok.hanRubyAtoms.length > 0 && classicalTopY !== null) {
          const baseFs = tok.hanRubyBaseFs ?? typo.classicalFs;
          const rubyFs = tok.hanRubyFs ?? 0;
          drawPosterHanRubyLine(
            ctx,
            tok.hanRubyAtoms,
            cursorX,
            classicalTopY,
            baseFs,
            rubyFs,
            palette,
            opts.theme,
            tok.hanRubyIsHeading ? palette.vermilion : palette.textPrimary,
            tok.hanRubyJustifyWidth
          );
        } else if (tok.classicalZh && classicalBaseY !== null) {
          ctx.font = classicalFont;
          ctx.fillStyle = palette.vermilion;
          ctx.fillText(tok.classicalZh, cursorX, classicalBaseY, tok.contentWidth);
        }
        if (tok.ipa && ipaBaseY !== null) {
          ctx.font = ipaFont;
          ctx.fillStyle = palette.textMuted;
          ctx.fillText(tok.ipa, cursorX, ipaBaseY, tok.contentWidth);
        }

        if (tok.showVerseNum) {
          ctx.font = numFont;
          ctx.fillStyle = palette.compactVerseNum;
          ctx.fillText(String(tok.verseNumber), cursorX + tok.numAnchorWidth + numPadX, numBaseY);
        }

        cursorX +=
          tok.totalWidth +
          (tok.isLastInVerse
            ? plan.isRenHuiHanPoster
              ? 2
              : typo.clauseGap
            : typo.wordGap);
      }
    }

    if (band.meaningZhLines.length > 0) {
      rowY += 2;
      for (const mLine of band.meaningZhLines) {
        if (useRainbow && isMultiLineWrappedPlain) {
          const { fill, edge } = resolvePosterRainbowColors(opts.theme, visualRowIdx++);
          drawRainbowBandBackdrop(
            ctx,
            bandBoxX,
            rowY - 1,
            bandBoxW,
            Math.max(10, typo.meaningZhLineH - 2),
            6,
            4.5,
            fill,
            edge
          );
        }
        ctx.font = meaningZhFont;
        ctx.fillStyle = palette.compactMeaning;
        ctx.fillText(mLine, padX, rowY + Math.round(typo.meaningZhLineH * 0.78), innerWidth);
        rowY += typo.meaningZhLineH;
      }
    }

    if (band.meaningEnLines.length > 0) {
      rowY += 2;
      for (const eLine of band.meaningEnLines) {
        if (useRainbow && isMultiLineWrappedPlain) {
          const { fill, edge } = resolvePosterRainbowColors(opts.theme, visualRowIdx++);
          drawRainbowBandBackdrop(
            ctx,
            bandBoxX,
            rowY - 1,
            bandBoxW,
            Math.max(10, typo.meaningEnLineH - 2),
            6,
            4.5,
            fill,
            edge
          );
        }
        ctx.font = meaningEnFont;
        ctx.fillStyle = palette.textSecondary;
        ctx.fillText(eLine, padX, rowY + Math.round(typo.meaningEnLineH * 0.78), innerWidth);
        rowY += typo.meaningEnLineH;
      }
    }

    // Fine horizontal hairline divider under every interlinear band when plain paper mode is used
    // (in rainbow mode, the rounded 6-color bands themselves establish clean visual separation)
    if (!useRainbow) {
      const ruleY = bandTop + band.bandHeight - 2 + Math.round(gapAdjust / 2);
      ctx.strokeStyle = palette.compactRule;
      ctx.lineWidth = 1.1;
      ctx.beginPath();
      ctx.moveTo(padX, ruleY);
      ctx.lineTo(padX + innerWidth, ruleY);
      ctx.stroke();
    }

    ctx.restore();
    y += band.bandHeight + gapAdjust;
  }
}

function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : '');
    reader.onerror = () => reject(new Error('读取 PNG 预览数据失败'));
    reader.readAsDataURL(blob);
  });
}

/**
 * Renders one exact-aspect-ratio page from a precomputed `SharePosterPlan` to a PNG Blob & data URL.
 */
export async function renderPlannedPosterPage(
  plan: SharePosterPlan,
  pageIndex: number,
  renderOptions?: { skipDataUrl?: boolean }
): Promise<RenderedSharePoster> {
  if (typeof document !== 'undefined' && 'fonts' in document) {
    try {
      if (typeof document.fonts.load === 'function') {
        await Promise.allSettled([
          document.fonts.load("400 20px 'Gentium Plus'"),
          document.fonts.load("700 20px 'Gentium Plus'"),
        ]);
      }
      await document.fonts.ready;
    } catch {
      // Proceed cleanly with fallback fonts
    }
  }

  const safePageIdx = Math.max(0, Math.min(plan.totalPages - 1, pageIndex));
  const page = plan.pages[safePageIdx];
  const { opts, isCompactInterlinear, canvasWidth, canvasHeight, padX, innerWidth, palette, scale } =
    plan;
  const useRainbow = opts.layers.showRainbowLineGuide !== false;

  const canvas = document.createElement('canvas');
  canvas.width = canvasWidth;
  canvas.height = canvasHeight;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('无法初始化分享海报画布');
  }

  try {
    drawOrnamentalFrame(
      ctx,
      canvasWidth,
      canvasHeight,
      palette,
      plan.isRenHuiHanPoster,
      opts.theme
    );

    // 1. Header
    if (page.isContinuation) {
      drawContinuationHeader(ctx, plan, page);
    } else {
      drawFirstPageHeader(ctx, plan, page);
    }

    // 2. Body Content (strictly bounded above the compact corner QR footer)
    const topBuffer = isCompactInterlinear ? 10 : 16;
    const verticalOffset =
      !isCompactInterlinear && plan.totalPages === 1 && page.usedBodyHeight > 0
        ? Math.min(36, Math.max(0, Math.floor((page.availableBodyHeight - page.usedBodyHeight) * 0.16)))
        : 0;
    let bodyY = page.headerBottomY + topBuffer + verticalOffset;

    if (page.compactBands.length > 0) {
      drawCompactInterlinearBands(ctx, plan, page, bodyY);
    } else if (page.gridBlocks.length > 0) {
      const { cols, tileW, tileH, gap } = plan.gridMetrics;

      page.gridBlocks.forEach((blk, localIdx) => {
        const globalNum = page.gridBlockStartIndex + localIdx + 1;
        const col = localIdx % cols;
        const row = Math.floor(localIdx / cols);
        const tx = padX + col * (tileW + gap);
        const ty = bodyY + row * (tileH + gap);

        ctx.save();
        if (useRainbow) {
          const { fill, edge } = resolvePosterRainbowColors(opts.theme, row);
          drawRainbowBandBackdrop(ctx, tx, ty, tileW, tileH, 14, 5, fill, edge);
        } else {
          ctx.fillStyle = palette.cardBg;
          ctx.beginPath();
          drawRoundedRectPath(ctx, tx, ty, tileW, tileH, 14);
          ctx.fill();
        }
        ctx.beginPath();
        drawRoundedRectPath(ctx, tx, ty, tileW, tileH, 14);
        ctx.strokeStyle = palette.borderInner;
        ctx.lineWidth = 1.3;
        ctx.stroke();

        // Top global index tag
        ctx.fillStyle = palette.textMuted;
        ctx.font = `600 ${Math.round(17 * scale)}px ${FONT_STACK_MONO}`;
        ctx.textAlign = 'left';
        ctx.textBaseline = 'top';
        ctx.fillText(`#${globalNum}`, tx + 14, ty + 10);

        let innerY = ty + Math.round(28 * scale);
        const centerX = tx + tileW / 2;
        const maxTileTextW = tileW - 24;
        ctx.textAlign = 'center';

        if (opts.layers.showSiddham) {
          const fs = Math.round(58 * scale);
          ctx.font = `400 ${fs}px ${TIBETAN_CHAR_RE.test(blk.siddham) ? FONT_STACK_TIBETAN : FONT_STACK_SIDDHAM}`;
          ctx.fillStyle = palette.vermilion;
          ctx.textBaseline = 'middle';
          ctx.fillText(blk.siddham, centerX, innerY + Math.round(38 * scale), maxTileTextW);
          innerY += Math.round(80 * scale);
        }

        if (opts.layers.showDevanagari) {
          const fs = Math.round(28 * scale);
          ctx.font = `600 ${fs}px ${FONT_STACK_DEVANAGARI}`;
          ctx.fillStyle = palette.textPrimary;
          ctx.textBaseline = 'middle';
          ctx.fillText(blk.devanagari, centerX, innerY + Math.round(18 * scale), maxTileTextW);
          innerY += Math.round(38 * scale);
        }

        if (opts.layers.showModernPhoneticZh && blk.modernZh) {
          const fs = Math.round(26 * scale);
          const richLines = wrapPhoneticRichLines(ctx, blk.modernZh, fs, maxTileTextW);
          if (richLines.length === 1 && richLines[0]) {
            const totalLineW = richLines[0].reduce((s, a) => s + a.width, 0);
            const drawW = Math.min(totalLineW, maxTileTextW);
            ctx.textAlign = 'left';
            ctx.textBaseline = 'alphabetic';
            drawPhoneticRichLine(
              ctx,
              richLines[0],
              centerX - drawW / 2,
              innerY + Math.round(26 * scale),
              fs,
              palette.jade,
              palette.textSecondary,
              maxTileTextW
            );
            ctx.textAlign = 'center';
          } else if (richLines.length > 1) {
            const multiFs = Math.max(14, Math.round(18 * scale));
            const compactRichLines = wrapPhoneticRichLines(ctx, blk.modernZh, multiFs, maxTileTextW);
            const linesToDraw = compactRichLines.slice(0, 2);
            if (compactRichLines.length > 2) {
              // Merge overflow tail into line 2 and let drawPhoneticRichLine scale to maxTileTextW
              linesToDraw[1] = [
                ...linesToDraw[1],
                ...compactRichLines.slice(2).flat(),
              ];
            }
            ctx.textAlign = 'left';
            ctx.textBaseline = 'alphabetic';
            linesToDraw.forEach((rLine, li) => {
              const lw = rLine.reduce((s, a) => s + a.width, 0);
              const drawW = Math.min(lw, maxTileTextW);
              drawPhoneticRichLine(
                ctx,
                rLine,
                centerX - drawW / 2,
                innerY + Math.round((15 + li * 20) * scale),
                multiFs,
                palette.jade,
                palette.textSecondary,
                maxTileTextW
              );
            });
            ctx.textAlign = 'center';
          }
          innerY += Math.round(40 * scale);
        }

        if (opts.layers.showIast) {
          const fs = Math.round(24 * scale);
          ctx.font = `600 ${fs}px ${FONT_STACK_IAST}`;
          ctx.fillStyle = palette.lapis;
          ctx.textBaseline = 'middle';
          ctx.fillText(blk.iast, centerX, innerY + Math.round(16 * scale), maxTileTextW);
          innerY += Math.round(34 * scale);
        }

        if (opts.layers.showIpa && blk.ipa) {
          const fs = Math.round(19 * scale);
          ctx.font = `400 ${fs}px ${FONT_STACK_IPA}`;
          ctx.fillStyle = palette.textMuted;
          ctx.textBaseline = 'middle';
          ctx.fillText(`[${blk.ipa}]`, centerX, innerY + Math.round(13 * scale), maxTileTextW);
        }

        ctx.restore();
      });
    } else if (page.verseCards.length > 0) {
      const gap = Math.round(18 * scale);

      for (let cardIdx = 0; cardIdx < page.verseCards.length; cardIdx++) {
        const card = page.verseCards[cardIdx];
        const hasMultiLineRow = card.rows.some((r) =>
          r.kind === 'phonetic'
            ? r.richLines.length >= 2
            : r.kind === 'han-ruby'
              ? r.rubyLines.length >= 2
              : r.lines.length >= 2
        );

        ctx.save();
        if (useRainbow && page.verseCards.length >= 2) {
          const cardRainbow = resolvePosterRainbowColors(opts.theme, cardIdx);
          drawRainbowBandBackdrop(
            ctx,
            padX,
            bodyY,
            innerWidth,
            card.totalHeight,
            16,
            6,
            hasMultiLineRow ? palette.cardBg : cardRainbow.fill,
            cardRainbow.edge
          );
        } else {
          ctx.fillStyle = palette.cardBg;
          ctx.beginPath();
          drawRoundedRectPath(ctx, padX, bodyY, innerWidth, card.totalHeight, 16);
          ctx.fill();
        }
        ctx.beginPath();
        drawRoundedRectPath(ctx, padX, bodyY, innerWidth, card.totalHeight, 16);
        ctx.strokeStyle = palette.borderInner;
        ctx.lineWidth = 1.4;
        ctx.stroke();

        let ry = bodyY + Math.round(22 * scale);
        const rx = padX + 24;
        const rowInnerW = innerWidth - 48;

        if (card.showBadgeHeader) {
          const badgeLabel =
            card.continuationPart && card.continuationTotal
              ? `第 ${String(card.verseNumber).padStart(2, '0')} 句 · 续 ${card.continuationPart}/${card.continuationTotal}`
              : `第 ${String(card.verseNumber).padStart(2, '0')} 句`;
          ctx.font = `700 ${Math.round(20 * scale)}px ${FONT_STACK_MONO}`;
          ctx.fillStyle = palette.vermilion;
          ctx.textAlign = 'left';
          ctx.textBaseline = 'alphabetic';
          ctx.fillText(badgeLabel, rx, ry + Math.round(16 * scale), rowInnerW);
          ry += Math.round(34 * scale);
        }

        for (const r of card.rows) {
          ctx.font = `700 ${Math.round(17 * scale)}px ${FONT_STACK_ZH_SANS}`;
          ctx.fillStyle = palette.textMuted;
          ctx.textAlign = 'left';
          ctx.textBaseline = 'alphabetic';
          ctx.fillText(r.label, rx, ry + Math.round(14 * scale), rowInnerW);
          ry += Math.round(20 * scale);

          if (r.kind === 'phonetic') {
            const boxH = r.richLines.length * r.lineHeight + Math.round(14 * scale);
            const usePerLineRainbow = useRainbow && r.richLines.length >= 2;
            if (!usePerLineRainbow) {
              ctx.fillStyle = r.bg;
              ctx.beginPath();
              drawRoundedRectPath(ctx, rx, ry, rowInnerW, boxH, 8);
              ctx.fill();
              ctx.fillStyle = r.accentColor;
              ctx.fillRect(rx, ry, 4, boxH);
            }

            let lineBaseY = ry + Math.round(r.fontSize * 1.12);
            for (let li = 0; li < r.richLines.length; li++) {
              if (usePerLineRainbow) {
                const { fill, edge } = resolvePosterRainbowColors(opts.theme, li);
                drawRainbowBandBackdrop(
                  ctx,
                  rx,
                  ry + 4 + li * r.lineHeight,
                  rowInnerW,
                  Math.max(10, r.lineHeight - 3),
                  6,
                  4.5,
                  fill,
                  edge
                );
              }
              drawPhoneticRichLine(
                ctx,
                r.richLines[li],
                rx + 14,
                lineBaseY,
                r.fontSize,
                r.color,
                r.subColor,
                rowInnerW - 22
              );
              lineBaseY += r.lineHeight;
            }
            ry += boxH + Math.round(10 * scale);
          } else if (r.kind === 'han-ruby') {
            const boxH = r.rubyLines.length * r.lineHeight + Math.round(14 * scale);
            const usePerLineRainbow = useRainbow && r.rubyLines.length >= 2;
            if (!usePerLineRainbow) {
              ctx.fillStyle = r.bg;
              ctx.beginPath();
              drawRoundedRectPath(ctx, rx, ry, rowInnerW, boxH, 8);
              ctx.fill();
              ctx.fillStyle = r.accentColor;
              ctx.fillRect(rx, ry, 4, boxH);
            }

            let lineTopY = ry + Math.round(6 * scale);
            for (let li = 0; li < r.rubyLines.length; li++) {
              if (usePerLineRainbow) {
                const { fill, edge } = resolvePosterRainbowColors(opts.theme, li);
                drawRainbowBandBackdrop(
                  ctx,
                  rx,
                  ry + 4 + li * r.lineHeight,
                  rowInnerW,
                  Math.max(10, r.lineHeight - 3),
                  6,
                  4.5,
                  fill,
                  edge
                );
              }
              drawPosterHanRubyLine(
                ctx,
                r.rubyLines[li],
                rx + 14,
                lineTopY,
                r.baseFs,
                r.rubyFs,
                palette,
                opts.theme,
                r.baseColor
              );
              lineTopY += r.lineHeight;
            }
            ry += boxH + Math.round(10 * scale);
          } else if (r.bg) {
            const fMatch = r.font.match(/(\d+)px/);
            const fPx = fMatch ? Number(fMatch[1]) : Math.round(26 * scale);
            const boxH = r.lines.length * r.lineHeight + Math.round(14 * scale);
            const usePerLineRainbow = useRainbow && r.lines.length >= 2;
            if (!usePerLineRainbow) {
              ctx.fillStyle = r.bg;
              ctx.beginPath();
              drawRoundedRectPath(ctx, rx, ry, rowInnerW, boxH, 8);
              ctx.fill();
              if (r.accentColor) {
                ctx.fillStyle = r.accentColor;
                ctx.fillRect(rx, ry, 4, boxH);
              }
            }

            let lineBaseY = ry + Math.round(fPx * 1.14);
            for (let li = 0; li < r.lines.length; li++) {
              if (usePerLineRainbow) {
                const { fill, edge } = resolvePosterRainbowColors(opts.theme, li);
                drawRainbowBandBackdrop(
                  ctx,
                  rx,
                  ry + 4 + li * r.lineHeight,
                  rowInnerW,
                  Math.max(10, r.lineHeight - 3),
                  6,
                  4.5,
                  fill,
                  edge
                );
              }
              ctx.font = r.font;
              ctx.fillStyle = r.color;
              ctx.fillText(r.lines[li], rx + 14, lineBaseY, rowInnerW - 22);
              lineBaseY += r.lineHeight;
            }
            ry += boxH + Math.round(10 * scale);
          } else {
            const fMatch = r.font.match(/(\d+)px/);
            const fPx = fMatch ? Number(fMatch[1]) : Math.round(32 * scale);
            const usePerLineRainbow = useRainbow && r.lines.length >= 2;
            let lineBaseY = ry + Math.round(fPx * 1.06);
            for (let li = 0; li < r.lines.length; li++) {
              if (usePerLineRainbow) {
                const { fill, edge } = resolvePosterRainbowColors(opts.theme, li);
                drawRainbowBandBackdrop(
                  ctx,
                  rx - 10,
                  ry + 1 + li * r.lineHeight,
                  rowInnerW + 18,
                  Math.max(10, r.lineHeight - 3),
                  6,
                  4.5,
                  fill,
                  edge
                );
              }
              ctx.font = r.font;
              ctx.fillStyle = r.color;
              ctx.fillText(r.lines[li], rx, lineBaseY, rowInnerW);
              lineBaseY += r.lineHeight;
            }
            ry += r.lines.length * r.lineHeight + Math.round(10 * scale);
          }
        }

        ctx.restore();
        bodyY += card.totalHeight + gap;
      }
    } else {
      // Empty-layer notice card
      ctx.save();
      ctx.fillStyle = palette.cardBg;
      ctx.beginPath();
      drawRoundedRectPath(ctx, padX, bodyY + 40, innerWidth, 160, 16);
      ctx.fill();
      ctx.strokeStyle = palette.borderInner;
      ctx.lineWidth = 1.4;
      ctx.stroke();

      ctx.fillStyle = palette.textSecondary;
      ctx.font = `600 26px ${FONT_STACK_ZH_SANS}`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(
        '请在左侧勾选至少一项要展示的梵字或注音内容',
        canvasWidth / 2,
        bodyY + 120
      );
      ctx.restore();
    }

    // 3. Bottom Compact Corner QR & Official Site Footer
    drawFooter(ctx, plan, page);

    // Single-pass PNG encode via `toBlob` (avoids encoding 1080x1920 PNG twice with `toDataURL` + `toBlob`)
    const blob = await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob((b) => {
        if (b) resolve(b);
        else reject(new Error('生成 PNG 图像数据失败'));
      }, 'image/png');
    });
    const dataUrl = renderOptions?.skipDataUrl
      ? ''
      : typeof FileReader !== 'undefined'
        ? await blobToDataUrl(blob)
        : canvas.toDataURL('image/png');

    return {
      blob,
      dataUrl,
      width: canvasWidth,
      height: canvasHeight,
      pageIndex: page.pageIndex,
      pageNumber: page.pageNumber,
      totalPages: page.totalPages,
      rangeLabelZh: page.rangeLabelZh,
      truncatedVerseCount: 0,
      fileName: buildPosterPageFileName(plan, page.pageIndex),
    };
  } finally {
    // Free GPU/RAM backing store immediately (critical on mobile & multi-page batch exports)
    canvas.width = 0;
    canvas.height = 0;
  }
}

/**
 * Font-ready-safe async planner: awaits `document.fonts.ready` before measuring Siddhaṃ/Rare-Han
 * text widths so first-render pagination always matches the drawn webfont glyph metrics.
 */
export async function planDharaniSharePosterPagesAsync(
  opts: RenderSharePosterOptions,
  externalMeasureCtx?: TextMeasureContext
): Promise<SharePosterPlan> {
  if (!externalMeasureCtx && typeof document !== 'undefined' && 'fonts' in document) {
    try {
      await document.fonts.ready;
    } catch {
      // Proceed cleanly with fallback fonts
    }
  }
  return planDharaniSharePosterPages(opts, externalMeasureCtx);
}

/**
 * Convenience helper: waits for webfonts, plans & renders page 0 (kept for API compatibility).
 */
export async function renderDharaniSharePoster(
  opts: RenderSharePosterOptions
): Promise<RenderedSharePoster> {
  const plan = await planDharaniSharePosterPagesAsync(opts);
  return renderPlannedPosterPage(plan, 0);
}
