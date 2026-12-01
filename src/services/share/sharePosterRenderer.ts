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
import { encodeQrMatrix, renderQrToCanvas } from '../../core/share/qrCodeEncoder';

export type PosterAspectRatio = '9:16' | '3:4';
export type PosterThemeId = 'xuan-light' | 'sutra-dark';
export type PosterLayoutStyle = 'verse-rows' | 'siddham-blocks';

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
}

const PALETTES: Record<PosterThemeId, ThemePalette> = {
  'xuan-light': {
    bgTop: '#f8f3e8',
    bgBottom: '#efe5d2',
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
  },
};

const FONT_STACK_ZH_SERIF =
  "'Noto Serif SC', 'Songti SC', 'Source Han Serif SC', 'STSong', 'Sarva Rare Han', serif";
const FONT_STACK_ZH_SANS =
  "'Noto Sans SC', 'PingFang SC', 'Microsoft YaHei', 'Sarva Rare Han', sans-serif";
const FONT_STACK_SIDDHAM =
  "'Noto Sans Siddham', 'Noto Serif Devanagari', 'Sarva Rare Han', serif";
const FONT_STACK_DEVANAGARI =
  "'Noto Serif Devanagari', 'Noto Sans Devanagari', 'Kohinoor Devanagari', serif";
const FONT_STACK_IAST = "'Gentium Plus', 'Charis SIL', 'Cambria', Georgia, serif";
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

  // Tokenize into space-separated chunks or CJK character units while keeping Latin/Indic words together
  const rawTokens =
    cleaned.match(
      /[\u4e00-\u9fff\u3400-\u4dbf\uf900-\ufaff]|[｜|।॥]|[^\s\u4e00-\u9fff\u3400-\u4dbf\uf900-\ufaff｜]+|\s+/g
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

function drawPhoneticRichLine(
  ctx: CanvasRenderingContext2D,
  line: RichAtom[],
  x: number,
  baselineY: number,
  baseFontSize: number,
  mainColor: string,
  subColor: string
): void {
  const normalFont = `600 ${baseFontSize}px ${FONT_STACK_ZH_SANS}`;
  const subFont = `600 ${Math.round(baseFontSize * 0.72)}px ${FONT_STACK_ZH_SANS}`;
  const iastFont = `500 ${Math.round(baseFontSize * 0.86)}px ${FONT_STACK_IAST}`;

  let cursorX = x;
  for (const atom of line) {
    if (atom.kind === 'sub') {
      ctx.font = subFont;
      ctx.fillStyle = subColor;
      ctx.fillText(atom.text, cursorX, baselineY + Math.round(baseFontSize * 0.14));
      cursorX += atom.width;
    } else if (atom.kind === 'iast') {
      ctx.font = iastFont;
      ctx.fillStyle = subColor;
      ctx.fillText(atom.text, cursorX, baselineY);
      cursorX += atom.width;
    } else {
      ctx.font = normalFont;
      ctx.fillStyle = mainColor;
      ctx.fillText(atom.text, cursorX, baselineY);
      cursorX += atom.width;
    }
  }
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
    };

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
      row.kind === 'phonetic' || row.bg
        ? labelLineH + Math.round(24 * scale)
        : labelLineH + Math.round(10 * scale);
    const totalLines = row.kind === 'phonetic' ? row.richLines.length : row.lines.length;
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
    const classicalStr = isPartialVerse
      ? activeBlocks.map((b) => b.classicalZh).join(' ')
      : eff.classicalTranslitZh;
    const ipaStr = isPartialVerse ? activeBlocks.map((b) => b.ipa).join(' ') : eff.ipaText;

    const rows: PreparedVerseRow[] = [];
    const textWrapW = cardInnerWidth - 48;

    if (opts.layers.showSiddham && siddhamStr.trim()) {
      const fSize = Math.round(44 * scale);
      const font = `400 ${fSize}px ${FONT_STACK_SIDDHAM}`;
      const lines = wrapPlainTextLines(ctx, siddhamStr, font, textWrapW);
      if (lines.length > 0) {
        rows.push({
          kind: 'plain',
          label: '悉昙梵字',
          lines,
          font,
          lineHeight: Math.round(fSize * 1.48),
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
      const font = `700 ${fSize}px ${FONT_STACK_ZH_SERIF}`;
      const lines = wrapPlainTextLines(ctx, classicalStr, font, textWrapW - 22);
      if (lines.length > 0) {
        rows.push({
          kind: 'plain',
          label: '古汉语音译',
          lines,
          font,
          lineHeight: Math.round(fSize * 1.48),
          color: palette.vermilion,
          bg: palette.vermilionSoft,
          accentColor: palette.vermilion,
        });
      }
    }

    if (opts.layers.showIpa && ipaStr.trim()) {
      const fSize = Math.round(23 * scale);
      const font = `500 ${fSize}px ${FONT_STACK_MONO}`;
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
  if (layers.showClassicalZh) tileH += Math.round(38 * scale);
  if (layers.showIast) tileH += Math.round(36 * scale);
  if (layers.showIpa) tileH += Math.round(30 * scale);
  tileH = Math.max(Math.round(136 * scale), tileH);
  return { cols, tileW, tileH, gap };
}

export interface PlannedPosterPage extends PosterPageSummary {
  isContinuation: boolean;
  headerBottomY: number;
  qrUrl: string;
  verseCards: PreparedVerseCard[];
  gridBlocks: ShareableSiddhamBlock[];
  gridBlockStartIndex: number;
}

export interface SharePosterPlan {
  opts: RenderSharePosterOptions;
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
    titleFont: string;
    titleLineHeight: number;
    titleLines: string[];
    sktTitleFont: string;
    sktTitleLines: string[];
    metaRowH: number;
    bottomY: number;
    sealSize: number;
  };
  contHeader: {
    topY: number;
    titleLine: string;
    bottomY: number;
  };
  footer: {
    height: number;
    bottomMargin: number;
    qrSize: number;
  };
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
  const padX = 68;
  const innerWidth = canvasWidth - padX * 2; // 944px

  const footer =
    opts.ratio === '3:4'
      ? { height: 236, bottomMargin: 46, qrSize: 184 }
      : { height: 276, bottomMargin: 52, qrSize: 216 };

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
    // 1. Measure Page-1 Header (auto-steps down font size for very long sutra titles)
    const headerTopY = opts.ratio === '3:4' ? 62 : 70;
    const sealSize = opts.ratio === '3:4' ? 118 : 128;
    const sealReserveW = opts.layers.showBijaSeal ? sealSize + 24 : 0;
    const titleMaxW = innerWidth - sealReserveW;

    let titleFontSize = opts.ratio === '3:4' ? 40 : 44;
    let titleFont = `700 ${titleFontSize}px ${FONT_STACK_ZH_SERIF}`;
    let titleLines = wrapPlainTextLines(mCtx, opts.entry.titleZh, titleFont, titleMaxW);

    if (titleLines.length > 2) {
      titleFontSize = opts.ratio === '3:4' ? 32 : 36;
      titleFont = `700 ${titleFontSize}px ${FONT_STACK_ZH_SERIF}`;
      titleLines = wrapPlainTextLines(mCtx, opts.entry.titleZh, titleFont, titleMaxW);
    }
    const maxTitleLines = opts.ratio === '3:4' ? 2 : 3;
    if (titleLines.length > maxTitleLines) {
      const kept = titleLines.slice(0, maxTitleLines - 1);
      const remainder = titleLines.slice(maxTitleLines - 1).join('');
      kept.push(truncateSingleLine(mCtx, remainder, titleFont, titleMaxW));
      titleLines = kept;
    }
    const titleLineHeight = Math.round(titleFontSize * 1.3);

    const sktFontSize = opts.ratio === '3:4' ? 22 : 25;
    const sktTitleFont = `italic ${sktFontSize}px ${FONT_STACK_IAST}`;
    const maxSktLines = opts.ratio === '3:4' && titleLines.length >= 2 ? 1 : 2;
    let sktTitleLines = wrapPlainTextLines(
      mCtx,
      opts.entry.titleSanskritIast,
      sktTitleFont,
      titleMaxW
    );
    if (sktTitleLines.length > maxSktLines) {
      const kept = sktTitleLines.slice(0, maxSktLines - 1);
      const remainder = sktTitleLines.slice(maxSktLines - 1).join(' ');
      kept.push(truncateSingleLine(mCtx, remainder, sktTitleFont, titleMaxW));
      sktTitleLines = kept;
    }

    const metaRowH = opts.layers.showHeaderMeta ? 44 : 0;
    const sktLineH = Math.round(sktFontSize * 1.36);
    const headerContentH =
      metaRowH +
      titleLines.length * titleLineHeight +
      (sktTitleLines.length > 0 ? sktTitleLines.length * sktLineH + 6 : 0) +
      22;
    const firstHeaderBottomY =
      headerTopY + Math.max(headerContentH, opts.layers.showBijaSeal ? sealSize + 18 : 88);

    // 2. Measure Continuation Header (Pages 2..N: compact running header + page indicator pill)
    const contTitleFont = `700 28px ${FONT_STACK_ZH_SERIF}`;
    const contPageBadgeReserveW = 210;
    const contTitleLine = truncateSingleLine(
      mCtx,
      opts.entry.titleZh,
      contTitleFont,
      innerWidth - contPageBadgeReserveW
    );
    const contHeaderH = opts.layers.showHeaderMeta ? 84 : 62;
    const contHeaderBottomY = headerTopY + contHeaderH;

    // 3. Available body heights (guaranteed 18px top & 18px bottom breathing room above QR footer)
    const bodyVerticalBuffer = 36;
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
    // - If everything fits cleanly on 1 page at 1.04 / 0.96 / 0.88, keep it as 1 page.
    // - Otherwise lock to a comfortable book-like multi-page scale and auto-split cleanly.
    const singlePageCandidateScales = [1.04, 0.96, 0.88];
    const multiPageDefaultScale = opts.ratio === '3:4' ? 0.88 : 0.94;

    let chosenScale = multiPageDefaultScale;
    let chosenVerseCards: PreparedVerseCard[] = [];
    let chosenGridMetrics: GridMetrics = computeGridMetrics(
      activeGridBlocks.length,
      opts.layers,
      innerWidth,
      chosenScale
    );

    const pages: PlannedPosterPage[] = [];

    if (useGridLayout) {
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
        verseCards: [],
        gridBlocks: [],
        gridBlockStartIndex: 0,
      });
    }

    const totalPages = pages.length;
    for (const p of pages) {
      p.totalPages = totalPages;
    }

    const fileBaseName =
      opts.entry.titleZh.replace(/[\\/:*?"<>|\s]+/g, '_').slice(0, 32) || '梵音分享卡';

    return {
      opts,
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
        titleFont,
        titleLineHeight,
        titleLines,
        sktTitleFont,
        sktTitleLines,
        metaRowH,
        bottomY: firstHeaderBottomY,
        sealSize,
      },
      contHeader: {
        topY: headerTopY,
        titleLine: contTitleLine,
        bottomY: contHeaderBottomY,
      },
      footer,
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
  palette: ThemePalette
): void {
  const bgGrad = ctx.createLinearGradient(0, 0, 0, height);
  bgGrad.addColorStop(0, palette.bgTop);
  bgGrad.addColorStop(1, palette.bgBottom);
  ctx.fillStyle = bgGrad;
  ctx.fillRect(0, 0, width, height);

  // Subtle top lotus radial glow
  const glow = ctx.createRadialGradient(width / 2, 160, 20, width / 2, 160, 520);
  glow.addColorStop(0, palette.goldSoft);
  glow.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = glow;
  ctx.fillRect(0, 0, width, 720);

  // Outer & inner traditional manuscript borders
  const m1 = 28;
  const m2 = 38;
  ctx.strokeStyle = palette.borderOuter;
  ctx.lineWidth = 2.5;
  ctx.strokeRect(m1, m1, width - m1 * 2, height - m1 * 2);

  ctx.strokeStyle = palette.borderInner;
  ctx.lineWidth = 1.2;
  ctx.strokeRect(m2, m2, width - m2 * 2, height - m2 * 2);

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
  const { opts, palette, padX, innerWidth, canvasWidth, firstHeader } = plan;
  const sealReserveW = opts.layers.showBijaSeal ? firstHeader.sealSize + 24 : 0;
  const titleMaxW = innerWidth - sealReserveW;

  let curY = firstHeader.topY;

  if (opts.layers.showHeaderMeta) {
    const pagePillText = page.totalPages > 1 ? `第 ${page.pageNumber}/${page.totalPages} 页` : '';
    let pagePillW = 0;
    if (pagePillText) {
      ctx.font = `700 20px ${FONT_STACK_MONO}`;
      pagePillW = Math.ceil(ctx.measureText(pagePillText).width) + 28;
    }

    const badgeMaxW = pagePillW > 0 ? Math.max(180, titleMaxW - pagePillW - 12) : titleMaxW;
    const badgeText = truncateSingleLine(
      ctx,
      `${opts.entry.taishoNo}  ·  本尊：${opts.entry.deityZh}`,
      `600 21px ${FONT_STACK_ZH_SANS}`,
      badgeMaxW - 28
    );
    ctx.font = `600 21px ${FONT_STACK_ZH_SANS}`;
    const bw = Math.min(badgeMaxW, Math.ceil(ctx.measureText(badgeText).width) + 30);

    ctx.fillStyle = palette.vermilionSoft;
    ctx.beginPath();
    ctx.roundRect(padX, curY, bw, 35, 8);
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
      ctx.roundRect(px, curY, pagePillW, 35, 8);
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
  ctx.fillStyle = palette.textPrimary;
  for (const line of firstHeader.titleLines) {
    curY += Math.round(firstHeader.titleLineHeight * 0.84);
    ctx.fillText(line, padX, curY);
    curY += Math.round(firstHeader.titleLineHeight * 0.16);
  }

  if (firstHeader.sktTitleLines.length > 0) {
    ctx.font = firstHeader.sktTitleFont;
    ctx.fillStyle = palette.gold;
    const sktStep = opts.ratio === '3:4' ? 30 : 34;
    for (const sLine of firstHeader.sktTitleLines) {
      curY += Math.round(sktStep * 0.86);
      ctx.fillText(sLine, padX, curY);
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
    ctx.roundRect(sx, sy, sealSize, sealSize, 16);
    ctx.fill();

    ctx.strokeStyle = 'rgba(255, 248, 238, 0.55)';
    ctx.lineWidth = 2.5;
    ctx.beginPath();
    ctx.roundRect(sx + 7, sy + 7, sealSize - 14, sealSize - 14, 10);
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
  ctx.lineWidth = 1.4;
  ctx.beginPath();
  ctx.moveTo(padX, dividerY);
  ctx.lineTo(canvasWidth - padX, dividerY);
  ctx.stroke();

  // If showHeaderMeta was off on a multi-page set, stamp a subtle page pill on the divider
  if (!opts.layers.showHeaderMeta && page.totalPages > 1) {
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
  const { opts, palette, padX, canvasWidth, contHeader } = plan;
  const topY = contHeader.topY;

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
  ctx.roundRect(pillX, pillY, pillW, pillH, 20);
  ctx.fill();

  ctx.fillStyle = '#fff8ee';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(pageText, pillX + pillW / 2, pillY + pillH / 2 + 1);
  ctx.restore();

  // Left-side compact running title & optional metadata subtitle
  ctx.save();
  ctx.textAlign = 'left';
  ctx.textBaseline = 'alphabetic';
  ctx.font = `700 28px ${FONT_STACK_ZH_SERIF}`;
  ctx.fillStyle = palette.textPrimary;
  ctx.fillText(contHeader.titleLine, padX, topY + 32, Math.max(120, pillX - padX - 18));

  if (opts.layers.showHeaderMeta) {
    const subText = truncateSingleLine(
      ctx,
      `${opts.entry.taishoNo}  ·  ${page.rangeLabelZh}`,
      `600 19px ${FONT_STACK_ZH_SANS}`,
      pillX - padX - 18
    );
    ctx.font = `600 19px ${FONT_STACK_ZH_SANS}`;
    ctx.fillStyle = palette.gold;
    ctx.fillText(subText, padX, topY + 62);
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

function drawFooter(
  ctx: CanvasRenderingContext2D,
  plan: SharePosterPlan,
  page: PlannedPosterPage
): void {
  const { opts, palette, padX, innerWidth, canvasHeight, footer } = plan;
  const footerY = canvasHeight - footer.bottomMargin - footer.height;
  const isCompact = opts.ratio === '3:4';

  ctx.save();
  ctx.fillStyle = palette.cardElevated;
  ctx.beginPath();
  ctx.roundRect(padX, footerY, innerWidth, footer.height, 20);
  ctx.fill();
  ctx.strokeStyle = palette.borderOuter;
  ctx.lineWidth = 2;
  ctx.stroke();

  const qrSize = footer.qrSize;
  const qrX = padX + innerWidth - qrSize - (isCompact ? 26 : 30);
  const qrY = footerY + Math.round((footer.height - qrSize) / 2);

  const qrMatrix = encodeQrMatrix(page.qrUrl);
  renderQrToCanvas(ctx, qrMatrix, {
    x: qrX,
    y: qrY,
    size: qrSize,
    darkColor: palette.qrDark,
    lightColor: '#ffffff',
    quietZoneModules: 3,
    cornerRadius: 12,
  });

  const leftX = padX + (isCompact ? 28 : 34);
  const leftMaxW = qrX - leftX - 24;

  // Pill badge
  const pillY = footerY + (isCompact ? 22 : 28);
  const pillH = isCompact ? 34 : 38;
  const pillW = Math.min(leftMaxW, isCompact ? 270 : 296);
  ctx.fillStyle = palette.vermilion;
  ctx.beginPath();
  ctx.roundRect(leftX, pillY, pillW, pillH, pillH / 2);
  ctx.fill();
  ctx.fillStyle = '#fff8ee';
  ctx.font = `700 ${isCompact ? 19 : 21}px ${FONT_STACK_ZH_SANS}`;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillText('♪ 扫码直达 · 在线聆听梵音', leftX + 20, pillY + pillH / 2 + 1, pillW - 28);

  ctx.textBaseline = 'alphabetic';
  ctx.fillStyle = palette.textPrimary;
  ctx.font = `700 ${isCompact ? 28 : 31}px ${FONT_STACK_ZH_SERIF}`;
  ctx.fillText('识别右侧二维码听诵本咒', leftX, footerY + (isCompact ? 96 : 114), leftMaxW);

  ctx.fillStyle = palette.textSecondary;
  ctx.font = `500 ${isCompact ? 20 : 22}px ${FONT_STACK_ZH_SANS}`;
  ctx.fillText(
    `音源：${opts.modeLabelZh} · ${opts.voiceLabelZh}`,
    leftX,
    footerY + (isCompact ? 130 : 154),
    leftMaxW
  );

  const scopeText =
    page.totalPages > 1
      ? `本图：${page.rangeLabelZh}（第 ${page.pageNumber}/${page.totalPages} 张）`
      : opts.selectedVerseIndices.length === 1
        ? `定位：第 ${String(page.firstVerseNumber).padStart(2, '0')} 句梵音跟读`
        : `定位：共选 ${opts.selectedVerseIndices.length} / ${opts.entry.verses.length} 句同步跟诵`;
  ctx.fillStyle = palette.gold;
  ctx.font = `600 ${isCompact ? 20 : 22}px ${FONT_STACK_ZH_SANS}`;
  ctx.fillText(scopeText, leftX, footerY + (isCompact ? 164 : 194), leftMaxW);

  ctx.fillStyle = palette.textMuted;
  ctx.font = `500 ${isCompact ? 18 : 19}px ${FONT_STACK_ZH_SANS}`;
  ctx.fillText(
    '梵音宝典 · Sarva-Dhāraṇī-Kośa (12大梵典库精校)',
    leftX,
    footerY + (isCompact ? 204 : 240),
    leftMaxW
  );
  ctx.restore();
}

/**
 * Renders one exact-aspect-ratio page from a precomputed `SharePosterPlan` to a PNG Blob & data URL.
 */
export async function renderPlannedPosterPage(
  plan: SharePosterPlan,
  pageIndex: number
): Promise<RenderedSharePoster> {
  if (typeof document !== 'undefined' && 'fonts' in document) {
    try {
      await document.fonts.ready;
    } catch {
      // Proceed cleanly with fallback fonts
    }
  }

  const safePageIdx = Math.max(0, Math.min(plan.totalPages - 1, pageIndex));
  const page = plan.pages[safePageIdx];
  const { opts, canvasWidth, canvasHeight, padX, innerWidth, palette, scale } = plan;

  const canvas = document.createElement('canvas');
  canvas.width = canvasWidth;
  canvas.height = canvasHeight;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('无法初始化分享海报画布');
  }

  try {
    drawOrnamentalFrame(ctx, canvasWidth, canvasHeight, palette);

    // 1. Header
    if (page.isContinuation) {
      drawContinuationHeader(ctx, plan, page);
    } else {
      drawFirstPageHeader(ctx, plan, page);
    }

    // 2. Body Content (strictly bounded within [headerBottomY + 18, footerY - 18])
    const verticalOffset =
      plan.totalPages === 1 && page.usedBodyHeight > 0
        ? Math.min(36, Math.max(0, Math.floor((page.availableBodyHeight - page.usedBodyHeight) * 0.16)))
        : 0;
    let bodyY = page.headerBottomY + 18 + verticalOffset;

    if (page.gridBlocks.length > 0) {
      const { cols, tileW, tileH, gap } = plan.gridMetrics;

      page.gridBlocks.forEach((blk, localIdx) => {
        const globalNum = page.gridBlockStartIndex + localIdx + 1;
        const col = localIdx % cols;
        const row = Math.floor(localIdx / cols);
        const tx = padX + col * (tileW + gap);
        const ty = bodyY + row * (tileH + gap);

        ctx.save();
        ctx.fillStyle = palette.cardBg;
        ctx.beginPath();
        ctx.roundRect(tx, ty, tileW, tileH, 14);
        ctx.fill();
        ctx.strokeStyle = palette.borderInner;
        ctx.lineWidth = 1.4;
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
          ctx.font = `400 ${fs}px ${FONT_STACK_SIDDHAM}`;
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
          if (richLines[0]) {
            const totalLineW = richLines[0].reduce((s, a) => s + a.width, 0);
            ctx.textAlign = 'left';
            ctx.textBaseline = 'alphabetic';
            drawPhoneticRichLine(
              ctx,
              richLines[0],
              centerX - totalLineW / 2,
              innerY + Math.round(26 * scale),
              fs,
              palette.jade,
              palette.textSecondary
            );
            ctx.textAlign = 'center';
          }
          innerY += Math.round(40 * scale);
        }

        if (opts.layers.showClassicalZh && blk.classicalZh) {
          const fs = Math.round(24 * scale);
          ctx.font = `700 ${fs}px ${FONT_STACK_ZH_SERIF}`;
          ctx.fillStyle = palette.vermilion;
          ctx.textBaseline = 'middle';
          ctx.fillText(
            `古：${blk.classicalZh}`,
            centerX,
            innerY + Math.round(17 * scale),
            maxTileTextW
          );
          innerY += Math.round(36 * scale);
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
          ctx.font = `500 ${fs}px ${FONT_STACK_MONO}`;
          ctx.fillStyle = palette.textMuted;
          ctx.textBaseline = 'middle';
          ctx.fillText(`[${blk.ipa}]`, centerX, innerY + Math.round(13 * scale), maxTileTextW);
        }

        ctx.restore();
      });
    } else if (page.verseCards.length > 0) {
      const gap = Math.round(18 * scale);

      for (const card of page.verseCards) {
        ctx.save();
        ctx.fillStyle = palette.cardBg;
        ctx.beginPath();
        ctx.roundRect(padX, bodyY, innerWidth, card.totalHeight, 16);
        ctx.fill();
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
          ctx.fillText(badgeLabel, rx, ry + Math.round(16 * scale));
          ry += Math.round(34 * scale);
        }

        for (const r of card.rows) {
          ctx.font = `700 ${Math.round(17 * scale)}px ${FONT_STACK_ZH_SANS}`;
          ctx.fillStyle = palette.textMuted;
          ctx.textAlign = 'left';
          ctx.textBaseline = 'alphabetic';
          ctx.fillText(r.label, rx, ry + Math.round(14 * scale));
          ry += Math.round(20 * scale);

          if (r.kind === 'phonetic') {
            const boxH = r.richLines.length * r.lineHeight + Math.round(14 * scale);
            ctx.fillStyle = r.bg;
            ctx.beginPath();
            ctx.roundRect(rx, ry, rowInnerW, boxH, 8);
            ctx.fill();
            ctx.fillStyle = r.accentColor;
            ctx.fillRect(rx, ry, 4, boxH);

            let lineBaseY = ry + Math.round(r.fontSize * 1.12);
            for (const rLine of r.richLines) {
              drawPhoneticRichLine(
                ctx,
                rLine,
                rx + 14,
                lineBaseY,
                r.fontSize,
                r.color,
                r.subColor
              );
              lineBaseY += r.lineHeight;
            }
            ry += boxH + Math.round(10 * scale);
          } else if (r.bg) {
            const fMatch = r.font.match(/(\d+)px/);
            const fPx = fMatch ? Number(fMatch[1]) : Math.round(26 * scale);
            const boxH = r.lines.length * r.lineHeight + Math.round(14 * scale);
            ctx.fillStyle = r.bg;
            ctx.beginPath();
            ctx.roundRect(rx, ry, rowInnerW, boxH, 8);
            ctx.fill();
            if (r.accentColor) {
              ctx.fillStyle = r.accentColor;
              ctx.fillRect(rx, ry, 4, boxH);
            }

            ctx.font = r.font;
            ctx.fillStyle = r.color;
            let lineBaseY = ry + Math.round(fPx * 1.14);
            for (const line of r.lines) {
              ctx.fillText(line, rx + 14, lineBaseY);
              lineBaseY += r.lineHeight;
            }
            ry += boxH + Math.round(10 * scale);
          } else {
            const fMatch = r.font.match(/(\d+)px/);
            const fPx = fMatch ? Number(fMatch[1]) : Math.round(32 * scale);
            ctx.font = r.font;
            ctx.fillStyle = r.color;
            let lineBaseY = ry + Math.round(fPx * 1.06);
            for (const line of r.lines) {
              ctx.fillText(line, rx, lineBaseY);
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
      ctx.roundRect(padX, bodyY + 40, innerWidth, 160, 16);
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

    // 3. Bottom QR Code & Audio Listening Card
    drawFooter(ctx, plan, page);

    const dataUrl = canvas.toDataURL('image/png');
    const blob = await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob((b) => {
        if (b) resolve(b);
        else reject(new Error('生成 PNG 图像数据失败'));
      }, 'image/png');
    });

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
 * Convenience helper: plans & renders page 0 (kept for API compatibility).
 */
export async function renderDharaniSharePoster(
  opts: RenderSharePosterOptions
): Promise<RenderedSharePoster> {
  const plan = planDharaniSharePosterPages(opts);
  return renderPlannedPosterPage(plan, 0);
}
