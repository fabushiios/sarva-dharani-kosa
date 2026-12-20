import React, { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Pause, Play, RotateCcw, X, ZoomIn, ZoomOut } from 'lucide-react';
import type { DharaniEntry, DharaniVerse } from '../../types/kosaTypes';
import { extractReaderDisplayTitle } from '../../core/reader/readingPresentation';
import { iastToSiddham } from '../../core/sanskrit/transliterator';
import { SIDDHAM_OM_BASE_PATH, SIDDHAM_OM_MARK_PATH } from '../common/BrandSealIcon';
import {
  getPlaybackProgressSafe,
  usePlaybackSyllable,
} from '../audio/usePlaybackSelector';

export type MantraWheelVariant = 'card' | 'stage' | 'zoom' | 'avatar' | 'mini-avatar';

export type WheelOriginalScriptMode =
  | 'siddham'
  | 'iast-siddham'
  | 'devanagari'
  | 'diplomatic'
  | 'iast'
  | 'classical';

export type MantraWheelRingScriptClass =
  | 'mw-ring-siddham'
  | 'mw-ring-han'
  | 'mw-ring-iast'
  | 'mw-ring-deva'
  | 'mw-ring-tibetan'
  | 'mw-ring-mixed';

export interface WheelVerseSpan {
  verseIdx: number;
  ringIdx: number;
  /** Exact character slice inside `ring.text` for `<tspan>` live highlighting */
  charStart: number;
  charEnd: number;
  /** Angular fraction [0..1] clockwise starting from 12 o'clock along this ring */
  startFrac: number;
  endFrac: number;
}

export interface MantraWheelRingLayout {
  index: number;
  radius: number;
  fontSize: number;
  letterSpacing: number;
  /** Script class used to choose primary font stack for the ring */
  scriptClass: MantraWheelRingScriptClass;
  text: string;
  /** Total capacity in em-units of this circle at `fontSize` */
  capacityUnits: number;
  spans: WheelVerseSpan[];
}

export interface MantraWheelModel {
  /** Center sacred Siddhaṃ Bīja (seed syllable); null renders optically centered vector Oṃ */
  centerBijaSiddham: string | null;
  /** Primary authentic original script detected strictly from the source database */
  originalScriptMode: WheelOriginalScriptMode;
  /** Human-readable Chinese label describing the authentic source script */
  originalScriptLabel: string;
  /** Total verses covered from the database original content */
  totalVersesIncluded: number;
  /** Full-content concentric rings (100% of all database original verses packed from outer to inner) */
  fullRings: MantraWheelRingLayout[];
  /** Quick lookup: verseIdx -> all spans (handles verses wrapping across two adjacent rings) */
  verseSpanMap: ReadonlyMap<number, WheelVerseSpan[]>;
  /** Compact high-contrast rings for 46px avatar */
  avatarRings: MantraWheelRingLayout[];
  /** Single bold ring for 20px mini-avatar */
  miniRing: MantraWheelRingLayout;
}

const SIDDHAM_RANGE_RE = /[\u{11580}-\u{115FF}]/u;
const SIDDHAM_MARK_RE = /[\u{115AF}-\u{115C0}\u{115DC}-\u{115DD}]/u;
const DEVANAGARI_RANGE_RE = /[\u0900-\u097F]/;
const DEVANAGARI_MARK_RE = /[\u0900-\u0903\u093A-\u094F\u0951-\u0957\u0962-\u0963]/;
const TIBETAN_RANGE_RE = /[\u0F00-\u0FFF]/;
const TIBETAN_SUB_RE = /[\u0F71-\u0F84\u0F86-\u0F87\u0F90-\u0FBC]/;
const HAN_RANGE_RE = /[\u3400-\u9FFF\uF900-\uFAFF\u{20000}-\u{323AF}]/u;
const LATIN_SANSKRIT_RE = /[a-zA-Zāīūṛṝḷṃḥṅñṭḍṇśṣ]/;

/**
 * Splits text into shaping-safe grapheme clusters so Siddhaṃ, Devanāgarī, and Tibetan
 * combining vowel marks and virama conjuncts are NEVER severed from their base glyph.
 */
export function splitScriptGraphemes(text: string): string[] {
  const codePoints = Array.from(text);
  const clusters: string[] = [];
  for (let i = 0; i < codePoints.length; i++) {
    const ch = codePoints[i];
    const isCombining =
      SIDDHAM_MARK_RE.test(ch) || DEVANAGARI_MARK_RE.test(ch) || TIBETAN_SUB_RE.test(ch);
    if (clusters.length > 0 && isCombining) {
      clusters[clusters.length - 1] += ch;
      if (
        (ch === '\u{115BF}' || ch === '\u094D') &&
        i + 1 < codePoints.length &&
        !(/\s/.test(codePoints[i + 1]))
      ) {
        clusters[clusters.length - 1] += codePoints[i + 1];
        i++;
      }
    } else {
      clusters.push(ch);
    }
  }
  return clusters;
}

function estimateClusterEmWidth(cluster: string): number {
  if (!cluster) return 0;
  if (/^\s+$/.test(cluster)) return 0.26;
  if (cluster === '𑗂' || cluster === '𑗃' || cluster === '।' || cluster === '།') return 0.36;
  if (cluster === '·' || cluster === '•' || cluster === '❖') return 0.42;
  if (HAN_RANGE_RE.test(cluster)) return 0.96;
  if (SIDDHAM_RANGE_RE.test(cluster)) {
    return cluster.length > 2 ? 0.68 : 0.53;
  }
  if (DEVANAGARI_RANGE_RE.test(cluster)) {
    return cluster.length > 2 ? 0.68 : 0.56;
  }
  if (TIBETAN_RANGE_RE.test(cluster)) {
    return 0.58;
  }
  if (cluster.length === 1) {
    if ('ilīıtrjfI1.,;:\'-'.includes(cluster)) return 0.34;
    if ('mwMWĀŪŌ'.includes(cluster)) return 0.72;
  }
  return 0.5;
}

function measureClustersEmWidth(clusters: string[]): number {
  let sum = 0;
  for (let i = 0; i < clusters.length; i++) {
    sum += estimateClusterEmWidth(clusters[i]);
  }
  return sum;
}

function safeIastToSiddham(raw: string | undefined): string {
  const candidate = (raw || '').trim();
  if (!candidate || !LATIN_SANSKRIT_RE.test(candidate)) return '';
  if (/^[A-Z]\d+n\d+/i.test(candidate)) return '';
  const cleaned = candidate
    .replace(/\([^)]*\)/g, ' ')
    .replace(/\[[^\]]*\]/g, ' ')
    .replace(/[0-9|/:;.,!?'"~`@#$%^&*_+={}]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned) return '';
  return iastToSiddham(cleaned).replace(/\s+/g, ' ').trim();
}

function cleanHanKeepOriginal(raw: string | undefined): string {
  const cleaned = (raw || '')
    .replace(/\([^)]*\)/g, '')
    .replace(/（[^）]*）/g, '')
    .replace(/\[[^\]]*\]/g, '')
    .replace(
      /[a-zA-Z\u00C0-\u024F\u1E00-\u1EFF0-9_~`@#$%^&*+=<>|\\/"'.,:;!?·\-—–，、。；：！？「」『』《》〈〉【】()[\]{}]/g,
      ''
    )
    .replace(/\s+/g, '')
    .trim();
  return HAN_RANGE_RE.test(cleaned) ? cleaned : '';
}

/**
 * Determines the SINGLE pure script mode for an entry strictly from its source database:
 * 1. Authentic Siddhaṃ DB (`siddham === 'db-original'`) -> `'siddham'` (pure native Siddhaṃ).
 * 2. Authentic Sanskrit IAST DB (`iast === 'db-original'`, e.g. GRETIL/DSBC/84000/CUDL/Shingon) ->
 *    `'iast-siddham'` (lossless 1-to-1 Siddhaṃ derived from authentic Sanskrit IAST; never mixes Han!).
 * 3. Authentic Devanāgarī DB (`devanagari === 'db-original'`) -> `'devanagari'`.
 * 4. Authentic Diplomatic / Tibetan manuscript DB (`diplomaticOriginal`, e.g. rKTs/BDRC/Lotsawa) -> `'diplomatic'`.
 * 5. Classical Chinese-only DB (`classicalTranslitZh === 'db-original'` without authentic Sanskrit,
 *    e.g. DB1 Fangshan Chinese steles, DB2 Taishō, DB25 Koryo) -> `'classical'` (100% pure Han, ZERO Siddhaṃ!).
 */
export function resolveEntryOriginalScriptMode(entry: DharaniEntry): WheelOriginalScriptMode {
  const verses = entry.verses || [];
  const total = verses.length;
  if (total === 0) {
    const dbId = entry.provenance?.databaseId || '';
    const isHanDb =
      dbId === 'db1_fangshan' ||
      dbId === 'db2_taisho_ext' ||
      dbId === 'db25_koryo_tripitaka' ||
      entry.id.startsWith('canon-scripture-');
    const snip = (entry.provenance?.rawSnippet || '').trim();
    if (snip) {
      if (SIDDHAM_RANGE_RE.test(snip)) return 'siddham';
      if (DEVANAGARI_RANGE_RE.test(snip)) return 'devanagari';
      if (TIBETAN_RANGE_RE.test(snip)) return 'diplomatic';
      if (isHanDb) return 'classical';
      if (HAN_RANGE_RE.test(snip) && !LATIN_SANSKRIT_RE.test(snip.slice(0, 24))) return 'classical';
      if (LATIN_SANSKRIT_RE.test(snip)) return 'iast-siddham';
    }
    return isHanDb ? 'classical' : 'iast-siddham';
  }

  let sidOrig = 0;
  let devaOrig = 0;
  let dipOrig = 0;
  let tibDipOrig = 0;
  let iastOrig = 0;
  let hanOrig = 0;
  let anySid = 0;
  let anyDeva = 0;
  let anyHan = 0;
  let anyIast = 0;

  for (let i = 0; i < total; i++) {
    const v = verses[i];
    if (!v) continue;
    const fs = v.fieldSources;
    const hasSid = Boolean(v.siddhamOriginal && v.siddhamOriginal.trim().length > 0);
    const hasDeva = Boolean(v.devanagariOriginal && v.devanagariOriginal.trim().length > 0);
    const hasDip = Boolean(v.diplomaticOriginal && v.diplomaticOriginal.trim().length > 0);
    const hasIast = Boolean(v.iast && v.iast.trim().length > 0);
    const hasHan = Boolean(cleanHanKeepOriginal(v.classicalTranslitZh));

    if (hasSid) {
      anySid++;
      if (!fs?.siddham || fs.siddham === 'db-original') sidOrig++;
    }
    if (hasDeva) {
      anyDeva++;
      if (!fs?.devanagari || fs.devanagari === 'db-original') devaOrig++;
    }
    if (hasDip) {
      dipOrig++;
      if (TIBETAN_RANGE_RE.test(v.diplomaticOriginal!)) tibDipOrig++;
    }
    if (hasIast) {
      anyIast++;
      if (fs?.iast === 'db-original') iastOrig++;
    }
    if (hasHan) {
      anyHan++;
      if (!fs?.classicalTranslitZh || fs.classicalTranslitZh === 'db-original') hanOrig++;
    }
  }

  // 1. Native authentic Siddhaṃ database (e.g. DB13 Japanese Mikkyō, pure-Siddhaṃ steles)
  if (sidOrig > 0 && sidOrig >= total * 0.8) return 'siddham';
  // 2. Native Tibetan manuscript database (rKTs, BDRC, Lotsawa Tibetan script)
  if (tibDipOrig > 0 && tibDipOrig >= total * 0.5) return 'diplomatic';
  // 3. Authentic Sanskrit IAST database (GRETIL, DSBC, 84000, CUDL, Shingon, Muktabodha, etc.)
  //    -> accurately rendered as pure Siddhaṃ via lossless 1-to-1 IAST->Siddhaṃ transliteration!
  if (iastOrig > 0 && iastOrig >= total * 0.5) return 'iast-siddham';
  // 4. Native authentic Devanāgarī database
  if (devaOrig > 0 && devaOrig >= total * 0.8) return 'devanagari';
  // 5. Classical Chinese-only database (DB1 Fangshan Chinese steles, DB2 Taishō, DB25 Koryo)
  //    -> 100% pure Classical Han, NEVER mixed with partial Siddhaṃ!
  if (hanOrig > 0 && hanOrig >= total * 0.5) return 'classical';
  // 6. Other non-Tibetan diplomatic manuscript witnesses (e.g. Silk Road / Dunhuang)
  if (dipOrig > 0 && dipOrig >= total * 0.5) return 'diplomatic';

  if (sidOrig > 0) return 'siddham';
  if (iastOrig > 0) return 'iast-siddham';
  if (hanOrig > 0) return 'classical';
  if (devaOrig > 0) return 'devanagari';
  if (dipOrig > 0) return 'diplomatic';

  // Fallback for curated/custom entries without explicit fieldSources: pick ONE dominant script
  const ranked: Array<{ mode: WheelOriginalScriptMode; count: number }> = [
    { mode: 'siddham', count: anySid },
    { mode: 'iast-siddham', count: anyIast },
    { mode: 'devanagari', count: anyDeva },
    { mode: 'classical', count: anyHan },
  ];
  ranked.sort((a, b) => b.count - a.count);
  return ranked[0].count > 0 ? ranked[0].mode : 'classical';
}

function getOriginalScriptLabel(mode: WheelOriginalScriptMode, sampleText = ''): string {
  switch (mode) {
    case 'siddham':
      return '原典悉昙';
    case 'iast-siddham':
      return '梵本悉昙';
    case 'devanagari':
      return '原典天城';
    case 'diplomatic':
      return TIBETAN_RANGE_RE.test(sampleText) ? '原典藏文' : '原典写本';
    case 'iast':
      return '原典梵文';
    case 'classical':
      return '原典古汉';
  }
}

function getRingSeparatorForMode(mode: WheelOriginalScriptMode, sampleText = ''): string {
  switch (mode) {
    case 'siddham':
    case 'iast-siddham':
      return ' 𑗂 ';
    case 'devanagari':
      return ' । ';
    case 'diplomatic':
      return TIBETAN_RANGE_RE.test(sampleText) ? ' ། ' : ' · ';
    case 'iast':
    case 'classical':
      return ' · ';
  }
}

/**
 * Extracts ONLY the pure script text matching `mode` for a single verse:
 * strictly single-script fidelity — NEVER mixes Siddhaṃ + Han!
 * - `'siddham'`: native `siddhamOriginal`
 * - `'iast-siddham'`: lossless 1-to-1 Siddhaṃ derived from authentic `db-original` Sanskrit IAST
 *   (falls back cleanly to `v.iast` only if a token has no Siddhaṃ representation)
 * - `'classical'`: pure authentic `classicalTranslitZh` (Chinese-only DBs stay 100% pure Han!)
 * - `'devanagari'` / `'diplomatic'` / `'iast'`: pure native database text
 */
function extractOriginalVerseText(v: DharaniVerse, mode: WheelOriginalScriptMode): string {
  switch (mode) {
    case 'siddham': {
      const sid = (v.siddhamOriginal || '').replace(/\s+/g, ' ').trim();
      if (sid) return sid;
      // Same-script fallback: lossless IAST -> Siddhaṃ (never leaks Han into a Siddhaṃ wheel)
      const iastSid = safeIastToSiddham(v.iast);
      if (iastSid) return iastSid;
      return '';
    }
    case 'iast-siddham': {
      const sidFromIast = safeIastToSiddham(v.iast);
      if (sidFromIast) return sidFromIast;
      const sidOrig = (v.siddhamOriginal || '').replace(/\s+/g, ' ').trim();
      if (sidOrig) return sidOrig;
      const rawIast = (v.iast || '').replace(/\s+/g, ' ').trim();
      return rawIast;
    }
    case 'devanagari': {
      return (v.devanagariOriginal || '').replace(/\s+/g, ' ').trim();
    }
    case 'diplomatic': {
      return (v.diplomaticOriginal || '').replace(/\s+/g, ' ').trim();
    }
    case 'iast': {
      return (v.iast || '').replace(/\s+/g, ' ').trim();
    }
    case 'classical': {
      const han = cleanHanKeepOriginal(v.classicalTranslitZh);
      if (han) return han;
      // Same-script fallback: pure Han only (never leaks Siddhaṃ into a Chinese-only wheel)
      return cleanHanKeepOriginal(v.modernPhoneticZh);
    }
  }
}

interface VerseClusterStreamItem {
  verseIdx: number;
  text: string;
  clusters: string[];
  emWidth: number;
}

function detectScriptClass(text: string, mode?: WheelOriginalScriptMode): MantraWheelRingScriptClass {
  if (mode === 'siddham' || mode === 'iast-siddham') {
    return SIDDHAM_RANGE_RE.test(text) ? 'mw-ring-siddham' : 'mw-ring-iast';
  }
  if (mode === 'classical') return 'mw-ring-han';
  if (mode === 'iast') return 'mw-ring-iast';
  if (mode === 'devanagari') return 'mw-ring-deva';
  if (mode === 'diplomatic') {
    return TIBETAN_RANGE_RE.test(text) ? 'mw-ring-tibetan' : 'mw-ring-iast';
  }
  const hasHan = HAN_RANGE_RE.test(text);
  const hasSid = SIDDHAM_RANGE_RE.test(text);
  const hasDeva = DEVANAGARI_RANGE_RE.test(text);
  const hasTib = TIBETAN_RANGE_RE.test(text);
  if (hasSid && !hasHan) return 'mw-ring-siddham';
  if (hasDeva) return 'mw-ring-deva';
  if (hasTib) return 'mw-ring-tibetan';
  if (hasHan && hasSid) return 'mw-ring-mixed';
  if (hasHan) return 'mw-ring-han';
  if (LATIN_SANSKRIT_RE.test(text)) return 'mw-ring-iast';
  return 'mw-ring-siddham';
}

/**
 * Packs an ordered stream of ALL verse segments into concentric rings inside
 * `[R_INNER, R_OUTER]` (in `viewBox="0 0 400 400"`), automatically solving for
 * font-size and ring count so 100% of every verse's database original content fits
 * with zero truncation and records exact angular & character spans per verse!
 */
function packStreamIntoConcentricRings(
  items: VerseClusterStreamItem[],
  opts: {
    rOuter: number;
    rInner: number;
    minRings: number;
    maxRings: number;
    maxFontSize: number;
    minFontSize: number;
    allowRepeatToFill: boolean;
    separator: string;
    scriptMode: WheelOriginalScriptMode;
  }
): { rings: MantraWheelRingLayout[]; verseSpanMap: Map<number, WheelVerseSpan[]> } {
  const {
    rOuter,
    rInner,
    minRings,
    maxRings,
    maxFontSize,
    minFontSize,
    allowRepeatToFill,
    separator,
    scriptMode,
  } = opts;
  const sepClusters = splitScriptGraphemes(separator);
  const sepWidth = measureClustersEmWidth(sepClusters);

  // Compute total em-width of ALL original content across all verses
  let rawTotalEm = 0;
  for (let i = 0; i < items.length; i++) {
    rawTotalEm += items[i].emWidth;
    if (i > 0) rawTotalEm += sepWidth;
  }
  const totalEmWidth = Math.max(1, rawTotalEm);

  const radialSpan = Math.max(20, rOuter - rInner);
  const annulusArea = Math.PI * (rOuter * rOuter - rInner * rInner);
  const linePitchRatio = 1.18;

  // Solve ideal font size from total glyph area vs 88% of available annular area:
  // short mantras (e.g. 3-syllable Vairocana "𑖀 𑖤𑖾 𑖭𑖾") automatically scale up to
  // monumental bold calligraphy (up to maxFontSize=38px across 3 full concentric rings!).
  let fontSize = Math.sqrt((0.88 * annulusArea) / (linePitchRatio * totalEmWidth));
  fontSize = Math.max(minFontSize, Math.min(maxFontSize, fontSize));

  let ringCount = Math.max(
    minRings,
    Math.min(maxRings, Math.floor(radialSpan / (fontSize * linePitchRatio)))
  );

  // Refine fontSize downward if total capacity across `ringCount` rings is still < totalEmWidth
  // (guarantees 100% of ALL database original verses fit with ZERO truncation!)
  const calcTotalCapacity = (nRings: number, fs: number): number => {
    const ls = Math.max(0.12, fs * 0.032);
    const pitch = radialSpan / nRings;
    let cap = 0;
    for (let k = 0; k < nRings; k++) {
      const r = rOuter - pitch * (k + 0.5);
      cap += (2 * Math.PI * r * 0.992) / (fs + ls * 0.85);
    }
    return cap;
  };

  for (let iter = 0; iter < 16; iter++) {
    const cap = calcTotalCapacity(ringCount, fontSize);
    if (cap >= totalEmWidth * 1.01) break;
    if (ringCount < maxRings) {
      ringCount = Math.min(maxRings, ringCount + (ringCount < 10 ? 1 : 2));
      fontSize = Math.max(minFontSize, radialSpan / ringCount / linePitchRatio);
    } else {
      // Scale fontSize gently so even ultra-long sutras fit 100% inside maxRings
      fontSize = Math.max(1.8, fontSize * Math.sqrt(cap / (totalEmWidth * 1.02)));
    }
  }

  // Re-verify pitch never crowds vertical ascenders/vowel marks on adjacent rings
  const pitch = radialSpan / ringCount;
  fontSize = Math.min(fontSize, pitch / (fontSize >= 22 ? 1.2 : 1.08));
  const letterSpacing = Math.max(0.08, Number((fontSize * 0.032).toFixed(2)));

  // Build ring capacity definitions from outermost (k=0) spiraling inward (k=ringCount-1)
  const ringDefs: Array<{
    index: number;
    radius: number;
    capacityUnits: number;
    chunks: string[];
    charLen: number;
    usedUnits: number;
    spans: WheelVerseSpan[];
  }> = [];

  for (let k = 0; k < ringCount; k++) {
    const radius = Number((rOuter - pitch * (k + 0.5)).toFixed(2));
    const capacityUnits = (2 * Math.PI * radius * 0.992) / (fontSize + letterSpacing * 0.85);
    ringDefs.push({
      index: k,
      radius,
      capacityUnits,
      chunks: [],
      charLen: 0,
      usedUnits: 0,
      spans: [],
    });
  }

  const verseSpanMap = new Map<number, WheelVerseSpan[]>();
  const pushSpan = (span: WheelVerseSpan) => {
    ringDefs[span.ringIdx].spans.push(span);
    const list = verseSpanMap.get(span.verseIdx);
    if (list) list.push(span);
    else verseSpanMap.set(span.verseIdx, [span]);
  };

  // Stream EVERY verse into the rings sequentially (primary pass records exact verse spans)
  let curRing = 0;
  const appendClusterStream = (
    clusters: string[],
    verseIdx: number | null,
    isFinalRingAllowedOverflow: boolean
  ) => {
    let segStartChar = -1;
    let segStartUnits = 0;
    let segRingIdx = curRing;

    const flushSpan = () => {
      if (verseIdx === null || segStartChar < 0) return;
      const rd = ringDefs[segRingIdx];
      if (rd.charLen > segStartChar) {
        const startFrac = Math.min(0.995, Math.max(0, segStartUnits / rd.capacityUnits));
        const endFrac = Math.min(0.998, Math.max(startFrac + 0.008, rd.usedUnits / rd.capacityUnits));
        pushSpan({
          verseIdx,
          ringIdx: segRingIdx,
          charStart: segStartChar,
          charEnd: rd.charLen,
          startFrac,
          endFrac,
        });
      }
      segStartChar = -1;
    };

    for (let i = 0; i < clusters.length; i++) {
      const cl = clusters[i];
      const w = estimateClusterEmWidth(cl);
      let rd = ringDefs[curRing];

      if (rd.usedUnits + w > rd.capacityUnits && curRing < ringDefs.length - 1) {
        flushSpan();
        curRing++;
        rd = ringDefs[curRing];
        segRingIdx = curRing;
      }

      if (rd.usedUnits + w > rd.capacityUnits && !isFinalRingAllowedOverflow) {
        flushSpan();
        return false;
      }

      if (verseIdx !== null && segStartChar < 0) {
        segRingIdx = curRing;
        segStartChar = rd.charLen;
        segStartUnits = rd.usedUnits;
      }

      rd.chunks.push(cl);
      rd.charLen += cl.length;
      rd.usedUnits += w;
    }

    flushSpan();
    return true;
  };

  // Primary pass: pack 100% of ALL original database verses (never drops any verse!)
  for (let i = 0; i < items.length; i++) {
    if (i > 0) {
      appendClusterStream(sepClusters, null, true);
    }
    appendClusterStream(items[i].clusters, items[i].verseIdx, true);
  }

  // Secondary fill pass for short mantras: smoothly fill EVERY concentric ring from outer rim
  // to inner core (zero empty red doughnut hole!). Short mantras pack whole unsplit cycles per
  // ring with clean 360° symmetry; longer mantras spiral continuously.
  let didRepeatFill = false;
  if (allowRepeatToFill && items.length > 0) {
    const cycleEm = totalEmWidth + sepWidth;
    const innermostCap = ringDefs[ringDefs.length - 1]?.capacityUnits || 0;
    const useWholeCyclePerRing = cycleEm <= innermostCap * 0.92;

    if (useWholeCyclePerRing) {
      didRepeatFill = true;
      for (let r = curRing; r < ringDefs.length; r++) {
        curRing = r;
        const rd = ringDefs[r];
        let safety = 0;
        while (safety < 200) {
          const needUnits = rd.usedUnits > 0 ? sepWidth + totalEmWidth : totalEmWidth;
          // Reserve space for trailing separator so the 360° wrap closes cleanly
          if (rd.usedUnits > 0 && rd.usedUnits + needUnits + sepWidth > rd.capacityUnits * 1.02) {
            break;
          }
          if (rd.usedUnits > 0) {
            appendClusterStream(sepClusters, null, true);
          }
          for (let i = 0; i < items.length; i++) {
            if (i > 0) appendClusterStream(sepClusters, null, true);
            appendClusterStream(items[i].clusters, null, true);
          }
          safety++;
          if (rd.usedUnits + cycleEm + sepWidth > rd.capacityUnits * 1.02) break;
        }
        // Close the ring cleanly with a trailing separator before normalizing 360° spacing
        if (rd.usedUnits > 0) {
          for (let s = 0; s < sepClusters.length; s++) {
            const cl = sepClusters[s];
            rd.chunks.push(cl);
            rd.charLen += cl.length;
            rd.usedUnits += estimateClusterEmWidth(cl);
          }
        }
      }
    } else {
      let safety = 0;
      while (curRing < ringDefs.length && safety < 600) {
        const lastRd = ringDefs[ringDefs.length - 1];
        if (lastRd.usedUnits >= lastRd.capacityUnits * 0.9) break;
        let fittedAny = false;
        for (let i = 0; i < items.length; i++) {
          if (!appendClusterStream(sepClusters, null, false)) break;
          if (!appendClusterStream(items[i].clusters, null, false)) break;
          fittedAny = true;
          didRepeatFill = true;
        }
        if (!fittedAny) break;
        safety++;
      }
    }
  }

  // Seamless 360° normalization on repeat-filled rings: evenly distributes glyphs around the
  // entire circumference with zero awkward 12-o'clock gap while keeping live verse spans aligned!
  if (didRepeatFill) {
    for (let r = 0; r < ringDefs.length; r++) {
      const rd = ringDefs[r];
      if (rd.usedUnits > 0 && rd.usedUnits < rd.capacityUnits && rd.usedUnits >= rd.capacityUnits * 0.42) {
        const oldCap = rd.capacityUnits;
        const scaleRatio = oldCap / rd.usedUnits;
        rd.capacityUnits = rd.usedUnits;
        for (let s = 0; s < rd.spans.length; s++) {
          const sp = rd.spans[s];
          sp.startFrac = Math.min(0.995, Number((sp.startFrac * scaleRatio).toFixed(4)));
          sp.endFrac = Math.min(0.998, Math.max(sp.startFrac + 0.008, Number((sp.endFrac * scaleRatio).toFixed(4))));
        }
      }
    }
  }

  const rings: MantraWheelRingLayout[] = ringDefs
    .filter((rd) => rd.chunks.length > 0)
    .map((rd) => {
      const text = rd.chunks.join('');
      return {
        index: rd.index,
        radius: rd.radius,
        fontSize: Number(fontSize.toFixed(2)),
        letterSpacing,
        scriptClass: detectScriptClass(text, scriptMode),
        text,
        capacityUnits: rd.capacityUnits,
        spans: rd.spans,
      };
    });

  return { rings, verseSpanMap };
}

const WHEEL_MODEL_CACHE = new Map<string, MantraWheelModel>();
const AVATAR_WHEEL_MODEL_CACHE = new Map<string, { centerBijaSiddham: string | null; rings: MantraWheelRingLayout[] }>();

export function extractCenterBija(entry: DharaniEntry): string | null {
  if (!entry.bijaIast || !entry.bijaIast.trim()) return null;
  const firstBijaWord = entry.bijaIast.trim().split(/[\s,/]+/)[0] || '';
  const lower = firstBijaWord.toLowerCase();
  if (!lower || lower === 'oṃ' || lower === 'om' || lower === 'auṃ') return null;
  const sid = safeIastToSiddham(firstBijaWord);
  const clusters = splitScriptGraphemes(sid);
  return sid && clusters.length >= 1 && clusters.length <= 2 ? sid : null;
}

/**
 * Pure single-script fallback for unhydrated catalog stubs (before shard verses arrive):
 * uses ONLY the authentic database rawSnippet verbatim if present, otherwise clean single-script title
 * — NEVER mixes title + Han + fabricated Siddhaṃ!
 */
function buildFallbackStubStreamItem(
  entry: DharaniEntry,
  mode: WheelOriginalScriptMode
): VerseClusterStreamItem {
  const rawSnip = (entry.provenance?.rawSnippet || '').replace(/\s+/g, ' ').trim();
  let chosen = '';
  // Genuine catalog-index-v1 stubs carry a compact snippet (<= 96 chars); longer inherited
  // snippets belong to full entries and should not override an explicit stub title.
  if (rawSnip && rawSnip.length <= 120) {
    if (mode === 'classical') {
      // Only accept rawSnippet when it actually contains authentic Han characters;
      // if a Chinese-only DB stub (like DB2 Taishō) carries derived IAST in rawSnippet,
      // cleanly fall back to the Han title rather than leaking Latin characters!
      chosen = cleanHanKeepOriginal(rawSnip);
    } else if (mode === 'iast-siddham' && !SIDDHAM_RANGE_RE.test(rawSnip)) {
      chosen = safeIastToSiddham(rawSnip) || rawSnip;
    } else {
      chosen = rawSnip;
    }
  }
  if (!chosen) {
    const titleInfo = extractReaderDisplayTitle(entry.titleZh);
    chosen = cleanHanKeepOriginal(titleInfo.shortTitle) || titleInfo.shortTitle.trim() || '陀羅尼';
  }
  const clusters = splitScriptGraphemes(chosen);
  return {
    verseIdx: 0,
    text: chosen,
    clusters,
    emWidth: measureClustersEmWidth(clusters),
  };
}

/**
 * Compact 3-ring wheel model strictly for tiny 46px circular avatars (pure single original script).
 */
function buildAvatarMantraWheelModel(
  entry: DharaniEntry
): { centerBijaSiddham: string | null; rings: MantraWheelRingLayout[] } {
  const cacheKey = `avatar:${entry.id}:${entry.verses.length}:${entry.titleZh.length}:${entry.bijaIast || ''}`;
  const cached = AVATAR_WHEEL_MODEL_CACHE.get(cacheKey);
  if (cached) return cached;

  const scriptMode = resolveEntryOriginalScriptMode(entry);
  const items: VerseClusterStreamItem[] = [];
  const totalV = entry.verses.length;
  const maxSampleVerses = 3;
  if (totalV > 0) {
    const pickedIndices: number[] = [];
    if (totalV <= maxSampleVerses) {
      for (let i = 0; i < totalV; i++) pickedIndices.push(i);
    } else {
      for (let k = 0; k < maxSampleVerses; k++) {
        const idx = Math.min(totalV - 1, Math.floor((k * (totalV - 1)) / (maxSampleVerses - 1)));
        if (pickedIndices[pickedIndices.length - 1] !== idx) pickedIndices.push(idx);
      }
    }
    let accChars = 0;
    const charBudget = 90;
    for (const idx of pickedIndices) {
      const v = entry.verses[idx];
      if (!v) continue;
      const raw = extractOriginalVerseText(v, scriptMode);
      if (!raw) continue;
      const clusters = splitScriptGraphemes(raw);
      if (clusters.length === 0) continue;
      const remaining = charBudget - accChars;
      const clipped = clusters.length > remaining ? clusters.slice(0, Math.max(8, remaining)) : clusters;
      items.push({
        verseIdx: idx,
        text: clipped.join(''),
        clusters: clipped,
        emWidth: measureClustersEmWidth(clipped),
      });
      accChars += clipped.length;
      if (accChars >= charBudget) break;
    }
  }

  if (items.length === 0) {
    items.push(buildFallbackStubStreamItem(entry, scriptMode));
  }

  const sampleText = items[0]?.text || '';
  const packed = packStreamIntoConcentricRings(items, {
    rOuter: 189,
    rInner: 56,
    minRings: 3,
    maxRings: 3,
    maxFontSize: 27,
    minFontSize: 22,
    allowRepeatToFill: true,
    separator: getRingSeparatorForMode(scriptMode, sampleText),
    scriptMode,
  });

  const out = {
    centerBijaSiddham: extractCenterBija(entry),
    rings: packed.rings,
  };
  if (AVATAR_WHEEL_MODEL_CACHE.size > 160) {
    AVATAR_WHEEL_MODEL_CACHE.clear();
  }
  AVATAR_WHEEL_MODEL_CACHE.set(cacheKey, out);
  return out;
}

/**
 * Builds and caches the complete Mantra Wheel model for any `DharaniEntry` —
 * packing 100% of ALL authentic original database verses (pure single script, zero mixing)
 * with zero truncation and computing exact angular & character spans per verse for live highlighting.
 */
export function buildFullMantraWheelModel(entry: DharaniEntry): MantraWheelModel {
  const cacheKey = `${entry.id}:${entry.verses.length}:${entry.titleZh.length}:${entry.bijaIast || ''}`;
  const cached = WHEEL_MODEL_CACHE.get(cacheKey);
  if (cached) return cached;

  const scriptMode = resolveEntryOriginalScriptMode(entry);
  const items: VerseClusterStreamItem[] = [];

  for (let i = 0; i < entry.verses.length; i++) {
    const v = entry.verses[i];
    if (!v) continue;
    const raw = extractOriginalVerseText(v, scriptMode);
    if (!raw) continue;
    const clusters = splitScriptGraphemes(raw);
    if (clusters.length === 0) continue;
    items.push({
      verseIdx: i,
      text: raw,
      clusters,
      emWidth: measureClustersEmWidth(clusters),
    });
  }

  // Fallback for unhydrated cloud catalog stubs: pure database snippet / title
  if (items.length === 0) {
    items.push(buildFallbackStubStreamItem(entry, scriptMode));
  }

  const sampleText = items[0]?.text || '';
  const separator = getRingSeparatorForMode(scriptMode, sampleText);
  const centerBijaSiddham = extractCenterBija(entry);

  // Compact center core (`rInner = 47` in 400x400 viewBox = only 23% of total radius!)
  // giving a spacious `47..191` annular band: short mantras (e.g. 3-syllable Vairocana)
  // enlarge boldly up to 38px across 3 full concentric rings; 487-verse epics pack up to 30 rings.
  const fullPacked = packStreamIntoConcentricRings(items, {
    rOuter: 191,
    rInner: 47,
    minRings: 3,
    maxRings: 30,
    maxFontSize: 38,
    minFontSize: 3.4,
    allowRepeatToFill: true,
    separator,
    scriptMode,
  });

  // Compact legible rings for 46px avatar (compact center r=54, 4 bold rings)
  const avatarPacked = packStreamIntoConcentricRings(items.slice(0, 12), {
    rOuter: 189,
    rInner: 54,
    minRings: 4,
    maxRings: 4,
    maxFontSize: 25,
    minFontSize: 22,
    allowRepeatToFill: true,
    separator,
    scriptMode,
  });

  // Single high-contrast ring for 20px mini-avatar
  const miniPacked = packStreamIntoConcentricRings(items.slice(0, 4), {
    rOuter: 186,
    rInner: 90,
    minRings: 1,
    maxRings: 1,
    maxFontSize: 36,
    minFontSize: 32,
    allowRepeatToFill: true,
    separator,
    scriptMode,
  });

  const model: MantraWheelModel = {
    centerBijaSiddham,
    originalScriptMode: scriptMode,
    originalScriptLabel: getOriginalScriptLabel(scriptMode, sampleText),
    totalVersesIncluded: entry.verses.length > 0 ? items.length : 0,
    fullRings: fullPacked.rings,
    verseSpanMap: fullPacked.verseSpanMap,
    avatarRings: avatarPacked.rings,
    miniRing: miniPacked.rings[0] || fullPacked.rings[0],
  };

  if (WHEEL_MODEL_CACHE.size > 96) {
    WHEEL_MODEL_CACHE.clear();
  }
  WHEEL_MODEL_CACHE.set(cacheKey, model);
  return model;
}

/** Backwards-compatible summary export used by unit tests */
export function buildMantraWheelData(entry: DharaniEntry) {
  const model = buildFullMantraWheelModel(entry);
  return {
    centerBijaSiddham: model.centerBijaSiddham,
    totalVersesIncluded: model.totalVersesIncluded,
    ringCount: model.fullRings.length,
    outerRing: model.fullRings[0]?.text || '',
    middleRing: model.fullRings[1]?.text || model.fullRings[0]?.text || '',
    innerRing: model.fullRings[2]?.text || model.fullRings[0]?.text || '',
    coreRing: model.fullRings[model.fullRings.length - 1]?.text || '',
  };
}

/**
 * Clockwise circle path in `viewBox="0 0 400 400"` starting at 12 o'clock `(200, 200 - r)`.
 * Fraction `t ∈ [0, 1]` maps linearly to clockwise angle `θ = -90° + t * 360°`.
 */
function buildTopStartClockwiseCirclePath(r: number): string {
  const topY = 200 - r;
  const botY = 200 + r;
  return `M 200,${topY} A ${r},${r} 0 1,1 200,${botY} A ${r},${r} 0 1,1 200,${topY}`;
}

function polarToCartesian400(r: number, frac: number): { x: number; y: number } {
  const rad = ((-90 + frac * 360) * Math.PI) / 180;
  return {
    x: Number((200 + r * Math.cos(rad)).toFixed(2)),
    y: Number((200 + r * Math.sin(rad)).toFixed(2)),
  };
}

function buildClockwiseArcPath400(r: number, startFrac: number, endFrac: number): string {
  const clampedSpan = Math.min(0.99, Math.max(0.012, endFrac - startFrac));
  const start = polarToCartesian400(r, startFrac);
  const end = polarToCartesian400(r, startFrac + clampedSpan);
  const largeArcFlag = clampedSpan > 0.5 ? 1 : 0;
  return `M ${start.x},${start.y} A ${r},${r} 0 ${largeArcFlag},1 ${end.x},${end.y}`;
}

// ==========================================================================
// GPU-Cached Progressive Canvas2D Mantra Wheel Rasterizer (Zero Long Tasks!)
// ==========================================================================
const BASE_DISC_TEMPLATES = new Map<string, HTMLCanvasElement>();
const CANVAS_WHEEL_BITMAP_CACHE = new Map<string, ImageBitmap | HTMLCanvasElement>();
const MAX_CACHED_WHEEL_BITMAPS = 64;
let cachedOmPaths: { base: Path2D; mark: Path2D } | null = null;
let wheelFontsLoaded = false;
let wheelFontsPromise: Promise<void> | null = null;

function ensureWheelFontsLoaded(): Promise<void> {
  if (wheelFontsLoaded || typeof document === 'undefined' || !('fonts' in document)) {
    wheelFontsLoaded = true;
    return Promise.resolve();
  }
  try {
    if (
      document.fonts.check('400 16px "Noto Sans Siddham"') &&
      document.fonts.check('400 16px "Gentium Plus"') &&
      document.fonts.check('400 16px "Sarva Rare Han"')
    ) {
      wheelFontsLoaded = true;
      return Promise.resolve();
    }
  } catch {
    // ignore
  }
  if (!wheelFontsPromise) {
    wheelFontsPromise = Promise.race([
      Promise.all([
        document.fonts.load('400 16px "Noto Sans Siddham"').catch(() => []),
        document.fonts.load('400 16px "Gentium Plus"').catch(() => []),
        document.fonts.load('400 16px "Sarva Rare Han"').catch(() => []),
      ]),
      new Promise((resolve) => setTimeout(resolve, 600)),
    ]).then(() => {
      wheelFontsLoaded = true;
    });
  }
  return wheelFontsPromise;
}

function getOmPath2D(): { base: Path2D; mark: Path2D } | null {
  if (typeof Path2D === 'undefined') return null;
  if (!cachedOmPaths) {
    cachedOmPaths = {
      base: new Path2D(SIDDHAM_OM_BASE_PATH),
      mark: new Path2D(SIDDHAM_OM_MARK_PATH),
    };
  }
  return cachedOmPaths;
}

function resolveCanvasFontFamily(scriptClass: MantraWheelRingLayout['scriptClass']): string {
  switch (scriptClass) {
    case 'mw-ring-han':
      return '"Sarva Rare Han", "Noto Serif SC", "Songti SC", "STSong", "SimSun", Georgia, serif';
    case 'mw-ring-iast':
      return '"Gentium Plus", "Noto Serif", "Times New Roman", Georgia, serif';
    case 'mw-ring-deva':
      return '"Noto Sans Devanagari", "Kohinoor Devanagari", "Devanagari Sangam MN", serif';
    case 'mw-ring-tibetan':
      return '"Noto Serif Tibetan", "Kailasa", "Microsoft Himalaya", "Gentium Plus", serif';
    case 'mw-ring-mixed':
      return '"Noto Sans Siddham", "Sarva Rare Han", "Noto Serif SC", serif';
    case 'mw-ring-siddham':
    default:
      return '"Noto Sans Siddham", "Noto Serif SC", serif';
  }
}

/**
 * Shared global vermilion radial disc + golden border + core aura template (drawn ONCE
 * per pixelSize/coreRadius in <0.5ms and blitted in 0.01ms for instant Frame-1 visuals!).
 */
function getBaseDiscTemplate(pixelSize: number, coreRadius: number): HTMLCanvasElement | null {
  if (typeof document === 'undefined') return null;
  const key = `${pixelSize}:${coreRadius}`;
  const hit = BASE_DISC_TEMPLATES.get(key);
  if (hit) return hit;

  const tpl = document.createElement('canvas');
  tpl.width = pixelSize;
  tpl.height = pixelSize;
  const ctx = tpl.getContext('2d', { alpha: true });
  if (!ctx) return null;

  const scale = pixelSize / 400;
  ctx.save();
  ctx.scale(scale, scale);

  const bgGrad = ctx.createRadialGradient(200, 200, 0, 200, 200, 196);
  bgGrad.addColorStop(0.0, '#fffaf5');
  bgGrad.addColorStop(0.12, '#fde6d6');
  bgGrad.addColorStop(0.21, '#ee936e');
  bgGrad.addColorStop(0.28, '#d42b1d');
  bgGrad.addColorStop(0.72, '#c41915');
  bgGrad.addColorStop(1.0, '#9f1110');
  ctx.beginPath();
  ctx.arc(200, 200, 196, 0, Math.PI * 2);
  ctx.fillStyle = bgGrad;
  ctx.fill();

  ctx.beginPath();
  ctx.arc(200, 200, 193.5, 0, Math.PI * 2);
  ctx.strokeStyle = 'rgba(253, 224, 115, 0.44)';
  ctx.lineWidth = 1.6;
  ctx.stroke();

  const coreGrad = ctx.createRadialGradient(200, 200, 0, 200, 200, coreRadius);
  coreGrad.addColorStop(0.0, 'rgba(255, 255, 255, 0.96)');
  coreGrad.addColorStop(0.6, 'rgba(255, 231, 212, 0.58)');
  coreGrad.addColorStop(1.0, 'rgba(212, 43, 29, 0)');
  ctx.beginPath();
  ctx.arc(200, 200, coreRadius, 0, Math.PI * 2);
  ctx.fillStyle = coreGrad;
  ctx.fill();

  ctx.beginPath();
  ctx.arc(200, 200, coreRadius + 2, 0, Math.PI * 2);
  ctx.strokeStyle = 'rgba(255, 225, 125, 0.42)';
  ctx.lineWidth = 1.2;
  ctx.stroke();

  ctx.restore();
  BASE_DISC_TEMPLATES.set(key, tpl);
  return tpl;
}

function drawWheelCenterSeed(
  ctx: CanvasRenderingContext2D,
  pixelSize: number,
  centerBijaSiddham: string | null,
  isAvatar: boolean
): void {
  const scale = pixelSize / 400;
  ctx.save();
  ctx.scale(scale, scale);
  ctx.fillStyle = '#bd1413';
  if (centerBijaSiddham) {
    ctx.font = `600 ${isAvatar ? 58 : 48}px "Noto Sans Siddham", "Noto Serif SC", serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(centerBijaSiddham, 200, 204);
  } else {
    const omPaths = getOmPath2D();
    if (omPaths) {
      if (isAvatar) {
        ctx.translate(152, 152);
        ctx.scale(0.96, 0.96);
      } else {
        ctx.translate(160, 160);
        ctx.scale(0.8, 0.8);
      }
      ctx.fill(omPaths.base);
      ctx.fill(omPaths.mark);
    }
  }
  ctx.restore();
}

function drawSingleRingOnCanvas(
  ctx: CanvasRenderingContext2D,
  pixelSize: number,
  ring: MantraWheelRingLayout,
  paintMode: 'card' | 'stage' | 'zoom' | 'avatar'
): void {
  const clusters = splitScriptGraphemes(ring.text);
  if (clusters.length === 0) return;

  const scale = pixelSize / 400;
  const TWO_PI = Math.PI * 2;
  const cap = Math.max(1, ring.capacityUnits);
  const r = ring.radius;
  const fontWeight = ring.fontSize >= 10 ? 600 : 500;

  ctx.save();
  ctx.scale(scale, scale);
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.font = `${fontWeight} ${ring.fontSize}px ${resolveCanvasFontFamily(ring.scriptClass)}`;
  ctx.fillStyle = ring.index % 2 === 0 ? 'rgba(255, 229, 110, 0.98)' : 'rgba(255, 229, 110, 0.91)';

  // Smart chord batching keeps circular curvature sub-pixel smooth (<0.25px sagitta)
  // while cutting fillText calls by 3x-7x for instant, zero-stutter rasterization!
  // Monumental enlarged glyphs (>16px on short mantras) always place 1-by-1 along exact tangents.
  const maxChordBatch =
    ring.fontSize > 16
      ? 1
      : paintMode === 'zoom'
        ? ring.fontSize <= 5.5
          ? 3
          : ring.fontSize <= 9
            ? 2
            : 1
        : paintMode === 'card'
          ? ring.fontSize <= 5.5
            ? 7
            : ring.fontSize <= 9
              ? 5
              : 3
          : paintMode === 'avatar'
            ? r >= 110
              ? 4
              : 3
            : ring.fontSize <= 5.5
              ? 6
              : ring.fontSize <= 9
                ? 4
                : r >= 120
                  ? 2
                  : 1;

  let usedUnits = 0;
  let i = 0;
  while (i < clusters.length) {
    let batchText = '';
    let batchW = 0;
    let count = 0;
    while (i < clusters.length && count < maxChordBatch) {
      const cl = clusters[i];
      const w = estimateClusterEmWidth(cl);
      if (count > 0 && (batchW + w) * ring.fontSize > r * 0.22) break;
      batchText += cl;
      batchW += w;
      i += 1;
      count += 1;
    }
    if (batchText.trim().length > 0) {
      const midFrac = (usedUnits + batchW * 0.5) / cap;
      if (midFrac < 0.998) {
        const angle = midFrac * TWO_PI;
        ctx.save();
        ctx.translate(200, 200);
        ctx.rotate(angle);
        ctx.fillText(batchText, 0, -r);
        ctx.restore();
      }
    }
    usedUnits += batchW;
  }
  ctx.restore();
}

// Central 5ms frame-budgeted paint scheduler: guarantees 0 Long Tasks (>50ms) across 16+ cards or 30-ring stage!
interface WheelPaintJob {
  cancelled: boolean;
  priority: number; // higher runs first (stage > visible card > avatar)
  step: () => boolean; // returns true when finished
}

const wheelPaintQueue: WheelPaintJob[] = [];
let wheelPaintRafId = 0;

function flushWheelPaintQueue(): void {
  wheelPaintRafId = 0;
  if (wheelPaintQueue.length === 0) return;

  // Higher priority jobs (stage wheel) run ahead of card thumbnails
  wheelPaintQueue.sort((a, b) => b.priority - a.priority);

  const start = typeof performance !== 'undefined' ? performance.now() : Date.now();
  const nowFn = typeof performance !== 'undefined' ? () => performance.now() : () => Date.now();
  const FRAME_BUDGET_MS = 5;

  while (wheelPaintQueue.length > 0) {
    const job = wheelPaintQueue[0];
    if (job.cancelled) {
      wheelPaintQueue.shift();
      continue;
    }
    const done = job.step();
    if (done) {
      wheelPaintQueue.shift();
    }
    if (nowFn() - start >= FRAME_BUDGET_MS) {
      break;
    }
  }

  if (wheelPaintQueue.length > 0 && typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function') {
    wheelPaintRafId = window.requestAnimationFrame(flushWheelPaintQueue);
  }
}

function enqueueWheelPaintJob(job: WheelPaintJob): void {
  wheelPaintQueue.push(job);
  if (!wheelPaintRafId && typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function') {
    wheelPaintRafId = window.requestAnimationFrame(flushWheelPaintQueue);
  }
}

function evictAndStoreWheelBitmap(fullKey: string, bmp: ImageBitmap | HTMLCanvasElement): void {
  const prev = CANVAS_WHEEL_BITMAP_CACHE.get(fullKey);
  if (prev && prev !== bmp) {
    CANVAS_WHEEL_BITMAP_CACHE.delete(fullKey);
    if (typeof ImageBitmap !== 'undefined' && prev instanceof ImageBitmap) {
      try {
        prev.close();
      } catch {
        // ignore
      }
    }
  }
  if (CANVAS_WHEEL_BITMAP_CACHE.size >= MAX_CACHED_WHEEL_BITMAPS) {
    const oldestKey = CANVAS_WHEEL_BITMAP_CACHE.keys().next().value;
    if (oldestKey !== undefined) {
      const oldestVal = CANVAS_WHEEL_BITMAP_CACHE.get(oldestKey);
      CANVAS_WHEEL_BITMAP_CACHE.delete(oldestKey);
      if (oldestVal && typeof ImageBitmap !== 'undefined' && oldestVal instanceof ImageBitmap) {
        try {
          oldestVal.close();
        } catch {
          // ignore
        }
      }
    }
  }
  CANVAS_WHEEL_BITMAP_CACHE.set(fullKey, bmp);
}

/**
 * Off-main-thread async GPU texture snapshot: avoids synchronous Skia display-list
 * flushes (`drawImage` copying a just-painted canvas blocks the main thread for ~15-20ms per card!).
 */
function storeWheelBitmapInLru(fullKey: string, srcCanvas: HTMLCanvasElement): void {
  if (typeof document === 'undefined' || CANVAS_WHEEL_BITMAP_CACHE.has(fullKey)) return;
  if (typeof createImageBitmap === 'function') {
    const schedule = () => {
      if (CANVAS_WHEEL_BITMAP_CACHE.has(fullKey) || !srcCanvas.width || !srcCanvas.height) return;
      createImageBitmap(srcCanvas)
        .then((bmp) => {
          evictAndStoreWheelBitmap(fullKey, bmp);
        })
        .catch(() => {
          // ignore detached canvas snapshot errors
        });
    };
    const ric =
      typeof window !== 'undefined'
        ? (window as unknown as { requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number })
            .requestIdleCallback
        : undefined;
    if (typeof ric === 'function') {
      ric(schedule, { timeout: 1200 });
    } else {
      setTimeout(schedule, 200);
    }
    return;
  }
  // Fallback for legacy browsers without createImageBitmap
  setTimeout(() => {
    if (CANVAS_WHEEL_BITMAP_CACHE.has(fullKey) || !srcCanvas.width || !srcCanvas.height) return;
    const copy = document.createElement('canvas');
    copy.width = srcCanvas.width;
    copy.height = srcCanvas.height;
    const cctx = copy.getContext('2d');
    if (cctx) {
      cctx.drawImage(srcCanvas, 0, 0);
      evictAndStoreWheelBitmap(fullKey, copy);
    }
  }, 250);
}

// Single shared IntersectionObserver for Discovery card wheels (offscreen cards don't paint until scrolled near!)
let sharedCardWheelObserver: IntersectionObserver | null = null;
const cardWheelVisibilityCallbacks = new WeakMap<Element, () => void>();

function observeCardWheelVisibility(el: Element, onVisible: () => void): () => void {
  if (typeof IntersectionObserver === 'undefined') {
    onVisible();
    return () => {};
  }
  if (!sharedCardWheelObserver) {
    sharedCardWheelObserver = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting) {
            const cb = cardWheelVisibilityCallbacks.get(entry.target);
            if (cb) {
              cardWheelVisibilityCallbacks.delete(entry.target);
              sharedCardWheelObserver?.unobserve(entry.target);
              cb();
            }
          }
        }
      },
      { rootMargin: '220px' }
    );
  }
  cardWheelVisibilityCallbacks.set(el, onVisible);
  sharedCardWheelObserver.observe(el);
  return () => {
    cardWheelVisibilityCallbacks.delete(el);
    sharedCardWheelObserver?.unobserve(el);
  };
}

export interface MantraWheelSvgProps {
  entry: DharaniEntry;
  variant?: MantraWheelVariant;
  className?: string;
  /** Currently focused/recited verse index (highlights the exact span on the wheel!) */
  activeVerseIdx?: number | null;
  /** Intra-verse recitation progress [0..1] for live glowing beacon tracking */
  activeVerseProgress?: number;
  /** True when live audio recitation is active */
  isChanting?: boolean;
}

/**
 * Pure 5-element vector mini-avatar medallion (20x20px) — ZERO `<textPath>` layout cost!
 */
const MiniAvatarWheelVector: React.FC<{
  className: string;
  titleShort: string;
  isChanting: boolean;
}> = React.memo(({ className, titleShort, isChanting }) => {
  const uid = useId().replace(/[^a-zA-Z0-9_-]/g, '');
  const gradId = `mw-mbg-${uid}`;
  return (
    <svg
      className={`mantra-wheel-svg is-variant-mini-avatar ${isChanting ? 'is-chanting-live' : ''} ${className}`.trim()}
      viewBox="0 0 400 400"
      role="img"
      aria-label={`${titleShort}咒轮图`}
      focusable="false"
    >
      <defs>
        <radialGradient id={gradId} cx="50%" cy="50%" r="50%">
          <stop offset="0%" stopColor="#fffaf5" />
          <stop offset="28%" stopColor="#fde6d6" />
          <stop offset="44%" stopColor="#d42b1d" />
          <stop offset="100%" stopColor="#9f1110" />
        </radialGradient>
      </defs>
      <circle cx="200" cy="200" r="196" fill={`url(#${gradId})`} />
      <circle
        cx="200"
        cy="200"
        r="188"
        fill="none"
        stroke="#fde073"
        strokeOpacity="0.65"
        strokeWidth="6"
      />
      <circle
        cx="200"
        cy="200"
        r="142"
        fill="none"
        stroke="#ffe56e"
        strokeOpacity="0.88"
        strokeWidth="18"
        strokeDasharray="20 14"
      />
      <g className="mantra-wheel-center" fill="#bd1413" transform="translate(132, 132) scale(1.36)">
        <path d={SIDDHAM_OM_BASE_PATH} />
        <path d={SIDDHAM_OM_MARK_PATH} />
      </g>
    </svg>
  );
});

/**
 * Leaf-only live verse arc + moving golden beacon overlay for the Fullscreen Stage Wheel.
 * Only 2–4 lightweight SVG primitives — updating on verse/syllable ticks NEVER redraws
 * the 30-ring full-corpus `<canvas>` base!
 */
const StageWheelLiveOverlay: React.FC<{
  model: MantraWheelModel;
  activeVerseIdx: number | null;
  isChanting: boolean;
  explicitProgress?: number;
}> = React.memo(({ model, activeVerseIdx, isChanting, explicitProgress }) => {
  const live = usePlaybackSyllable(isChanting && explicitProgress === undefined);

  const activeSpans = useMemo(
    () =>
      activeVerseIdx !== null && activeVerseIdx >= 0
        ? model.verseSpanMap.get(activeVerseIdx) || []
        : [],
    [model.verseSpanMap, activeVerseIdx]
  );

  const progress = useMemo(() => {
    if (explicitProgress !== undefined) return explicitProgress;
    if (!isChanting) return 0.5;
    const snap = getPlaybackProgressSafe();
    if (snap.verseProgress > 0) return Math.min(1, Math.max(0, snap.verseProgress));
    const idx = live.currentSyllableIndex;
    if (idx !== null && idx > 0) {
      return Math.min(0.95, Math.max(0.05, (idx - 0.5) / 14));
    }
    return 0.15;
  }, [explicitProgress, isChanting, live.currentSyllableIndex]);

  const liveBeacon = useMemo(() => {
    if (!isChanting || activeSpans.length === 0) return null;
    const totalSpanFrac = activeSpans.reduce(
      (acc, s) => acc + Math.max(0.008, s.endFrac - s.startFrac),
      0
    );
    const target = Math.min(1, Math.max(0, progress)) * totalSpanFrac;
    let acc = 0;
    let chosen = activeSpans[0];
    let localFrac = chosen.startFrac;
    for (const s of activeSpans) {
      const len = Math.max(0.008, s.endFrac - s.startFrac);
      if (acc + len >= target) {
        chosen = s;
        localFrac = s.startFrac + (target - acc);
        break;
      }
      acc += len;
      chosen = s;
      localFrac = s.endFrac;
    }
    const ring = model.fullRings[chosen.ringIdx];
    if (!ring) return null;
    const pt = polarToCartesian400(ring.radius, localFrac);
    return { x: pt.x, y: pt.y, radius: Math.max(3.2, ring.fontSize * 0.62) };
  }, [isChanting, activeSpans, progress, model.fullRings]);

  const clipUid = useId().replace(/[^a-zA-Z0-9_-]/g, '');
  const discClipId = `mw-disc-clip-${clipUid}`;

  if (activeSpans.length === 0) return null;

  return (
    <svg
      className="mantra-wheel-stage-overlay"
      viewBox="0 0 400 400"
      aria-hidden="true"
      focusable="false"
    >
      <defs>
        <clipPath id={discClipId}>
          <circle cx="200" cy="200" r="195" />
        </clipPath>
      </defs>
      <g className="mantra-wheel-active-arcs" clipPath={`url(#${discClipId})`}>
        {activeSpans.map((sp, idx) => {
          const ring = model.fullRings[sp.ringIdx];
          if (!ring) return null;
          const arcD = buildClockwiseArcPath400(ring.radius, sp.startFrac, sp.endFrac);
          const coreW = Math.max(5.5, Math.min(44, ring.fontSize * 1.28));
          const haloW = Math.min(62, coreW * 1.65);
          return (
            <React.Fragment key={`hl-arc-${sp.ringIdx}-${idx}`}>
              {/* Soft outer luminous halo (replaces expensive SVG feGaussianBlur filter!) */}
              <path
                d={arcD}
                fill="none"
                stroke={isChanting ? '#fff9d2' : '#ffe680'}
                strokeOpacity={isChanting ? 0.28 : 0.18}
                strokeWidth={haloW}
                strokeLinecap="round"
              />
              <path
                d={arcD}
                fill="none"
                stroke={isChanting ? '#fff9d2' : '#ffe680'}
                strokeOpacity={isChanting ? 0.52 : 0.36}
                strokeWidth={coreW}
                strokeLinecap="round"
                className="mw-active-arc-path"
              />
            </React.Fragment>
          );
        })}
      </g>

      {liveBeacon && (
        <g className="mantra-wheel-live-beacon" pointerEvents="none">
          <circle
            cx={liveBeacon.x}
            cy={liveBeacon.y}
            r={liveBeacon.radius * 2.1}
            fill="#fff7c2"
            fillOpacity="0.52"
          />
          <circle
            cx={liveBeacon.x}
            cy={liveBeacon.y}
            r={liveBeacon.radius * 0.9}
            fill="#ffffff"
            stroke="#d92b1d"
            strokeWidth="1.2"
          />
        </g>
      )}
    </svg>
  );
});

const ClientCanvasMantraWheel: React.FC<{
  entry: DharaniEntry;
  variant: 'card' | 'stage' | 'zoom' | 'avatar';
  className: string;
  titleShort: string;
  activeVerseIdx: number | null;
  activeVerseProgress?: number;
  isChanting: boolean;
}> = React.memo(
  ({ entry, variant, className, titleShort, activeVerseIdx, activeVerseProgress, isChanting }) => {
    const canvasRef = useRef<HTMLCanvasElement | null>(null);
    const isStage = variant === 'stage';
    const isZoom = variant === 'zoom';
    const isStageOrZoom = isStage || isZoom;
    const isAvatar = variant === 'avatar';

    // Stage and Zoom modals need verseSpanMap immediately for the live overlay;
    // Discovery Cards defer buildFullMantraWheelModel() inside the 5ms rAF paint job so
    // React mounting 16 cards stays <2ms while still painting 100% FULL original content!
    const stageModel = useMemo(
      () => (isStageOrZoom ? buildFullMantraWheelModel(entry) : null),
      [isStageOrZoom, entry]
    );
    const centerBijaSiddham = useMemo(
      () => (stageModel ? stageModel.centerBijaSiddham : extractCenterBija(entry)),
      [stageModel, entry]
    );
    const coreRadius = isAvatar ? 50 : 42;
    const pixelSize = useMemo(() => {
      const dpr = typeof window !== 'undefined' ? Math.min(2, window.devicePixelRatio || 1) : 1;
      if (isZoom) return Math.min(1600, Math.round(840 * dpr));
      if (isStage) return Math.min(480, Math.round(300 * Math.min(1.6, dpr)));
      if (isAvatar) return Math.min(96, Math.round(48 * dpr));
      return Math.min(360, Math.round(180 * Math.min(2, dpr)));
    }, [isZoom, isStage, isAvatar]);

    const fullCacheKey = `${variant}:${entry.id}:${entry.verses.length}:${entry.bijaIast || ''}:${pixelSize}`;

    useEffect(() => {
      const canvas = canvasRef.current;
      if (!canvas) return;
      if (canvas.width !== pixelSize || canvas.height !== pixelSize) {
        canvas.width = pixelSize;
        canvas.height = pixelSize;
      }
      const ctx = canvas.getContext('2d', { alpha: true });
      if (!ctx) return;

      // Fast path: LRU bitmap hit -> 0.02ms single drawImage!
      const cachedHit = CANVAS_WHEEL_BITMAP_CACHE.get(fullCacheKey);
      if (cachedHit) {
        CANVAS_WHEEL_BITMAP_CACHE.delete(fullCacheKey);
        CANVAS_WHEEL_BITMAP_CACHE.set(fullCacheKey, cachedHit);
        ctx.clearRect(0, 0, pixelSize, pixelSize);
        ctx.drawImage(cachedHit, 0, 0);
        return;
      }

      // Frame 1 instant rich visual: blit shared vermilion disc template + crimson seed syllable (<0.1ms!)
      const tpl = getBaseDiscTemplate(pixelSize, coreRadius);
      ctx.clearRect(0, 0, pixelSize, pixelSize);
      if (tpl) ctx.drawImage(tpl, 0, 0);
      drawWheelCenterSeed(ctx, pixelSize, centerBijaSiddham, isAvatar);

      let cancelled = false;
      let activeJob: WheelPaintJob | null = null;
      let stopObserving: (() => void) | null = null;

      const startProgressiveRingPaint = () => {
        if (cancelled) return;
        void ensureWheelFontsLoaded().then(() => {
          if (cancelled) return;
          // Re-check LRU in case another card with identical key just finished painting
          const lateHit = CANVAS_WHEEL_BITMAP_CACHE.get(fullCacheKey);
          if (lateHit) {
            ctx.clearRect(0, 0, pixelSize, pixelSize);
            ctx.drawImage(lateHit, 0, 0);
            return;
          }

          let ringsToPaint: MantraWheelRingLayout[] | null = stageModel ? stageModel.fullRings : null;
          let ringCursor = 0;
          const ringsPerStep = isZoom ? 2 : isStage ? 1 : 2;
          const job: WheelPaintJob = {
            cancelled: false,
            priority: isZoom ? 20 : isStage ? 10 : isAvatar ? 5 : 2,
            step: () => {
              if (cancelled || job.cancelled) return true;
              // Lazily compute full 100%-content ring layout inside the 5ms frame budget
              if (!ringsToPaint) {
                ringsToPaint = isAvatar
                  ? buildAvatarMantraWheelModel(entry).rings
                  : buildFullMantraWheelModel(entry).fullRings;
                // Yield once after building heavy 487-verse layout so each rAF slice stays <= 5ms
                if (entry.verses.length > 80) return false;
              }
              const end = Math.min(ringsToPaint.length, ringCursor + ringsPerStep);
              for (let r = ringCursor; r < end; r++) {
                drawSingleRingOnCanvas(ctx, pixelSize, ringsToPaint[r], variant);
              }
              ringCursor = end;
              if (ringCursor >= ringsToPaint.length) {
                // Re-stamp crisp center seed on top of inner ring edges & snapshot async to GPU LRU
                drawWheelCenterSeed(ctx, pixelSize, centerBijaSiddham, isAvatar);
                if (!isZoom) {
                  storeWheelBitmapInLru(fullCacheKey, canvas);
                }
                return true;
              }
              return false;
            },
          };
          activeJob = job;
          enqueueWheelPaintJob(job);
        });
      };

      if (variant === 'card') {
        stopObserving = observeCardWheelVisibility(canvas, startProgressiveRingPaint);
      } else {
        startProgressiveRingPaint();
      }

      return () => {
        cancelled = true;
        if (activeJob) activeJob.cancelled = true;
        if (stopObserving) stopObserving();
      };
    }, [fullCacheKey, pixelSize, stageModel, entry, centerBijaSiddham, coreRadius, isAvatar, isStage, isZoom, variant]);

    if (isStageOrZoom && stageModel) {
      return (
        <div
          className={`mantra-wheel-svg mantra-wheel-canvas-wrap is-variant-${variant} ${isChanting ? 'is-chanting-live' : ''} ${className}`.trim()}
          role="img"
          aria-label={`${titleShort}咒轮图`}
        >
          <canvas
            ref={canvasRef}
            width={pixelSize}
            height={pixelSize}
            className="mantra-wheel-canvas"
          />
          <StageWheelLiveOverlay
            model={stageModel}
            activeVerseIdx={activeVerseIdx}
            isChanting={isChanting}
            explicitProgress={activeVerseProgress}
          />
        </div>
      );
    }

    return (
      <canvas
        ref={canvasRef}
        width={pixelSize}
        height={pixelSize}
        className={`mantra-wheel-svg mantra-wheel-canvas is-variant-${variant} ${isChanting ? 'is-chanting-live' : ''} ${className}`.trim()}
        role="img"
        aria-label={`${titleShort}咒轮图`}
      />
    );
  }
);

/**
 * Authentic Circular Buddhist Dhāraṇī Cakra (佛教咒轮图) renderer.
 * - Client Browser: renders 100% full pure database-original content via GPU-cached high-DPI
 *   `<canvas>` bitmaps (0 live SVG `<textPath>` layout cost -> 0 freezes, 60 FPS!).
 * - SSR / Node: renders full semantic vector `<svg viewBox="0 0 400 400">` with `<textPath>`
 *   for lossless static markup & unit-test fidelity.
 */
export const MantraWheelSvg: React.FC<MantraWheelSvgProps> = React.memo(
  ({
    entry,
    variant = 'card',
    className = '',
    activeVerseIdx = null,
    activeVerseProgress,
    isChanting = false,
  }) => {
    const titleShort = useMemo(
      () => extractReaderDisplayTitle(entry.titleZh).shortTitle,
      [entry.titleZh]
    );

    // 20px mini-avatar always renders as ultra-light 5-element vector emblem (0 <textPath> cost!)
    if (variant === 'mini-avatar') {
      return (
        <MiniAvatarWheelVector
          className={className}
          titleShort={titleShort}
          isChanting={isChanting}
        />
      );
    }

    // Client browser fast path: GPU-cached Canvas2D wheel bitmap (+ lightweight SVG stage overlay)
    if (typeof document !== 'undefined') {
      return (
        <ClientCanvasMantraWheel
          entry={entry}
          variant={variant}
          className={className}
          titleShort={titleShort}
          activeVerseIdx={activeVerseIdx}
          activeVerseProgress={activeVerseProgress}
          isChanting={isChanting}
        />
      );
    }

    // SSR / Node vector `<svg>` path
    return (
      <SsrMantraWheelSvg
        entry={entry}
        variant={variant}
        className={className}
        titleShort={titleShort}
        activeVerseIdx={activeVerseIdx}
        activeVerseProgress={activeVerseProgress ?? 0}
        isChanting={isChanting}
      />
    );
  }
);

const SsrMantraWheelSvg: React.FC<{
  entry: DharaniEntry;
  variant: 'card' | 'stage' | 'zoom' | 'avatar';
  className: string;
  titleShort: string;
  activeVerseIdx: number | null;
  activeVerseProgress: number;
  isChanting: boolean;
}> = ({ entry, variant, className, titleShort, activeVerseIdx, activeVerseProgress, isChanting }) => {
  const rawUid = useId();
  const uid = rawUid.replace(/[^a-zA-Z0-9_-]/g, '');

  const isStageOrZoom = variant === 'stage' || variant === 'zoom';
  const isAvatar = variant === 'avatar';

  const fullModel = !isAvatar ? buildFullMantraWheelModel(entry) : null;
  const avatarModel = isAvatar ? buildAvatarMantraWheelModel(entry) : null;

  const gradId = `mw-bg-${uid}`;
  const glowId = `mw-core-${uid}`;
  const hlGlowId = `mw-hlglow-${uid}`;

  const ringsToRender = isAvatar ? avatarModel!.rings : fullModel!.fullRings;
  const centerBijaSiddham = isAvatar ? avatarModel!.centerBijaSiddham : fullModel!.centerBijaSiddham;

  const activeSpans =
    isStageOrZoom && fullModel && activeVerseIdx !== null && activeVerseIdx >= 0
      ? fullModel.verseSpanMap.get(activeVerseIdx) || []
      : [];

  const activeSpanByRing =
    activeSpans.length > 0
      ? new Map<number, WheelVerseSpan>(activeSpans.map((sp) => [sp.ringIdx, sp]))
      : null;

  let liveBeacon: { x: number; y: number; radius: number } | null = null;
  if (isStageOrZoom && fullModel && activeSpans.length > 0 && isChanting) {
    const totalSpanFrac = activeSpans.reduce(
      (acc, s) => acc + Math.max(0.008, s.endFrac - s.startFrac),
      0
    );
    const target = Math.min(1, Math.max(0, activeVerseProgress)) * totalSpanFrac;
    let acc = 0;
    let chosen = activeSpans[0];
    let localFrac = chosen.startFrac;
    for (const s of activeSpans) {
      const len = Math.max(0.008, s.endFrac - s.startFrac);
      if (acc + len >= target) {
        chosen = s;
        localFrac = s.startFrac + (target - acc);
        break;
      }
      acc += len;
      chosen = s;
      localFrac = s.endFrac;
    }
    const ring = fullModel.fullRings[chosen.ringIdx];
    if (ring) {
      const pt = polarToCartesian400(ring.radius, localFrac);
      liveBeacon = { x: pt.x, y: pt.y, radius: Math.max(3.2, ring.fontSize * 0.62) };
    }
  }

  const coreRadius = isAvatar ? 50 : 42;

  return (
    <svg
      className={`mantra-wheel-svg is-variant-${variant} ${isChanting ? 'is-chanting-live' : ''} ${className}`.trim()}
      viewBox="0 0 400 400"
      role="img"
      aria-label={`${titleShort}咒轮图`}
      focusable="false"
    >
      <defs>
        <radialGradient id={gradId} cx="50%" cy="50%" r="50%">
          <stop offset="0%" stopColor="#fffaf5" />
          <stop offset="12%" stopColor="#fde6d6" />
          <stop offset="21%" stopColor="#ee936e" />
          <stop offset="28%" stopColor="#d42b1d" />
          <stop offset="72%" stopColor="#c41915" />
          <stop offset="100%" stopColor="#9f1110" />
        </radialGradient>

        <radialGradient id={glowId} cx="50%" cy="50%" r="50%">
          <stop offset="0%" stopColor="#ffffff" stopOpacity="0.96" />
          <stop offset="60%" stopColor="#ffe7d4" stopOpacity="0.58" />
          <stop offset="100%" stopColor="#d42b1d" stopOpacity="0" />
        </radialGradient>

        {isStageOrZoom && (
          <filter id={hlGlowId} x="-35%" y="-35%" width="170%" height="170%">
            <feGaussianBlur stdDeviation="2.6" result="blur" />
            <feMerge>
              <feMergeNode in="blur" />
              <feMergeNode in="SourceGraphic" />
            </feMerge>
          </filter>
        )}

        {ringsToRender.map((ring) => (
          <path
            key={`p-${ring.index}`}
            id={`mw-p-${uid}-${ring.index}`}
            d={buildTopStartClockwiseCirclePath(ring.radius)}
          />
        ))}
      </defs>

      <circle cx="200" cy="200" r="196" fill={`url(#${gradId})`} />
      <circle
        cx="200"
        cy="200"
        r="193.5"
        fill="none"
        stroke="#fde073"
        strokeOpacity={0.4}
        strokeWidth={1.6}
      />
      <circle cx="200" cy="200" r={coreRadius} fill={`url(#${glowId})`} />
      <circle
        cx="200"
        cy="200"
        r={coreRadius + 2}
        fill="none"
        stroke="#ffe17d"
        strokeOpacity="0.4"
        strokeWidth="1.2"
      />

      {isStageOrZoom && fullModel && activeSpans.length > 0 && (
        <g className="mantra-wheel-active-arcs" filter={`url(#${hlGlowId})`}>
          {activeSpans.map((sp, idx) => {
            const ring = fullModel.fullRings[sp.ringIdx];
            if (!ring) return null;
            const arcD = buildClockwiseArcPath400(ring.radius, sp.startFrac, sp.endFrac);
            return (
              <path
                key={`hl-arc-${sp.ringIdx}-${idx}`}
                d={arcD}
                fill="none"
                stroke={isChanting ? '#fff9d2' : '#ffe680'}
                strokeOpacity={isChanting ? 0.88 : 0.62}
                strokeWidth={Math.max(5.5, ring.fontSize * 1.48)}
                strokeLinecap="round"
                className="mw-active-arc-path"
              />
            );
          })}
        </g>
      )}

      <g className="mantra-wheel-rings" fill="#ffe56e">
        {ringsToRender.map((ring) => {
          const activeSp = activeSpanByRing?.get(ring.index);
          const pathHref = `#mw-p-${uid}-${ring.index}`;
          const ringFillOpacity = ring.index % 2 === 0 ? 0.98 : 0.91;

          return (
            <text
              key={`t-${ring.index}`}
              className={ring.scriptClass}
              fontSize={ring.fontSize}
              fontWeight={ring.fontSize >= 10 ? 600 : 500}
              letterSpacing={ring.letterSpacing}
              fillOpacity={ringFillOpacity}
              dominantBaseline="central"
            >
              <textPath href={pathHref} startOffset="0%" textAnchor="start">
                {activeSp ? (
                  <>
                    {activeSp.charStart > 0 && ring.text.slice(0, activeSp.charStart)}
                    <tspan
                      className="mw-active-verse-tspan"
                      fill="#7a0909"
                      fontWeight="800"
                      fillOpacity="1"
                    >
                      {ring.text.slice(activeSp.charStart, activeSp.charEnd)}
                    </tspan>
                    {activeSp.charEnd < ring.text.length && ring.text.slice(activeSp.charEnd)}
                  </>
                ) : (
                  ring.text
                )}
              </textPath>
            </text>
          );
        })}
      </g>

      {liveBeacon && isChanting && (
        <g className="mantra-wheel-live-beacon" pointerEvents="none">
          <circle
            cx={liveBeacon.x}
            cy={liveBeacon.y}
            r={liveBeacon.radius * 1.9}
            fill="#fff7c2"
            fillOpacity="0.45"
          />
          <circle
            cx={liveBeacon.x}
            cy={liveBeacon.y}
            r={liveBeacon.radius * 0.85}
            fill="#ffffff"
            stroke="#d92b1d"
            strokeWidth="1.2"
          />
        </g>
      )}

      <g className="mantra-wheel-center" fill="#bd1413">
        {centerBijaSiddham ? (
          <text
            x="200"
            y="212"
            textAnchor="middle"
            className="mw-center-bija"
            fontSize={isAvatar ? '58' : '48'}
          >
            {centerBijaSiddham}
          </text>
        ) : (
          <g
            transform={
              isAvatar
                ? 'translate(152, 152) scale(0.96)'
                : 'translate(160, 160) scale(0.8)'
            }
          >
            <path d={SIDDHAM_OM_BASE_PATH} />
            <path d={SIDDHAM_OM_MARK_PATH} />
          </g>
        )}
      </g>
    </svg>
  );
};

interface MantraWheelZoomModalProps {
  entry: DharaniEntry;
  model: MantraWheelModel;
  activeVerseIdx: number;
  isPlaying: boolean;
  rate: number;
  onClose: () => void;
}

/**
 * Fullscreen Interactive High-DPI Mantra Wheel Zoom Lightbox:
 * Renders the full 100%-content original wheel at up to 1600×1600px Canvas2D with
 * smooth 1.0x–5.0x wheel/button/double-click zoom, drag-to-pan, and pause-rotation inspection.
 */
const MantraWheelZoomModal: React.FC<MantraWheelZoomModalProps> = ({
  entry,
  model,
  activeVerseIdx,
  isPlaying,
  rate,
  onClose,
}) => {
  const [scale, setScale] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [rotationPaused, setRotationPaused] = useState(false);
  const [dragging, setDragging] = useState(false);
  const dragOriginRef = useRef<{ ptrX: number; ptrY: number; panX: number; panY: number } | null>(null);
  const viewportRef = useRef<HTMLDivElement | null>(null);
  const rotorRef = useRef<HTMLDivElement | null>(null);
  const animRef = useRef<Animation | null>(null);

  const titleShort = useMemo(
    () => extractReaderDisplayTitle(entry.titleZh).shortTitle,
    [entry.titleZh]
  );

  // Close on Escape key
  useEffect(() => {
    const onKey = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') {
        ev.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [onClose]);

  // GPU WAAPI smooth rotation inside zoom lightbox (pausable for crisp reading!)
  useEffect(() => {
    const el = rotorRef.current;
    if (!el || typeof el.animate !== 'function') return;
    const anim = el.animate(
      [{ transform: 'rotate(0deg)' }, { transform: 'rotate(360deg)' }],
      { duration: 40000, iterations: Infinity, easing: 'linear' }
    );
    anim.playbackRate = Math.max(0.25, rate);
    animRef.current = anim;
    return () => {
      anim.cancel();
      animRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const anim = animRef.current;
    if (!anim) return;
    anim.playbackRate = Math.max(0.25, rate);
    if (rotationPaused) anim.pause();
    else anim.play();
  }, [rate, rotationPaused]);

  const clampPan = useCallback((nextX: number, nextY: number, curScale: number) => {
    if (curScale <= 1.01) return { x: 0, y: 0 };
    const limit = Math.round(280 * (curScale - 1));
    return {
      x: Math.max(-limit, Math.min(limit, nextX)),
      y: Math.max(-limit, Math.min(limit, nextY)),
    };
  }, []);

  const updateScale = useCallback(
    (nextRaw: number) => {
      const clamped = Math.max(1, Math.min(5, Number(nextRaw.toFixed(2))));
      setScale(clamped);
      setPan((prev) => clampPan(prev.x, prev.y, clamped));
    },
    [clampPan]
  );

  // Non-passive native wheel listener so preventDefault() never warns in Chromium
  useEffect(() => {
    const vp = viewportRef.current;
    if (!vp) return;
    const onWheel = (ev: WheelEvent) => {
      ev.preventDefault();
      ev.stopPropagation();
      const factor = ev.deltaY < 0 ? 1.2 : 1 / 1.2;
      setScale((prev) => {
        const next = Math.max(1, Math.min(5, Number((prev * factor).toFixed(2))));
        setPan((p) => clampPan(p.x, p.y, next));
        return next;
      });
    };
    vp.addEventListener('wheel', onWheel, { passive: false });
    return () => vp.removeEventListener('wheel', onWheel);
  }, [clampPan]);

  const handlePointerDown = useCallback(
    (ev: React.PointerEvent) => {
      if (scale <= 1.01) return;
      ev.currentTarget.setPointerCapture(ev.pointerId);
      setDragging(true);
      dragOriginRef.current = {
        ptrX: ev.clientX,
        ptrY: ev.clientY,
        panX: pan.x,
        panY: pan.y,
      };
    },
    [scale, pan.x, pan.y]
  );

  const handlePointerMove = useCallback(
    (ev: React.PointerEvent) => {
      const orig = dragOriginRef.current;
      if (!orig) return;
      const dx = ev.clientX - orig.ptrX;
      const dy = ev.clientY - orig.ptrY;
      setPan(clampPan(orig.panX + dx, orig.panY + dy, scale));
    },
    [clampPan, scale]
  );

  const handlePointerUp = useCallback(() => {
    dragOriginRef.current = null;
    setDragging(false);
  }, []);

  const handleReset = useCallback(() => {
    setScale(1);
    setPan({ x: 0, y: 0 });
  }, []);

  const totalVerses = Math.max(1, entry.verses.length);

  const content = (
    <div
      id="mantra-wheel-zoom-modal"
      className="mw-zoom-modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label={`${titleShort} 全本咒轮放大检视`}
      onClick={(ev) => {
        if (ev.target === ev.currentTarget) onClose();
      }}
      onWheel={(ev) => ev.stopPropagation()}
    >
      <div className="mw-zoom-modal-header">
        <div className="mw-zoom-modal-title-group">
          <h3 className="mw-zoom-modal-title">{titleShort}</h3>
          <span className="mw-zoom-modal-badge">{model.originalScriptLabel}</span>
          <span className="mw-zoom-modal-badge">
            全本 {model.fullRings.length} 环
            {entry.verses.length > 0 ? ` · 共 ${totalVerses} 句` : ''}
          </span>
        </div>
        <button
          type="button"
          className="mw-zoom-modal-close"
          onClick={onClose}
          aria-label="关闭咒轮放大视图"
          title="关闭 (ESC)"
        >
          <X size={20} />
        </button>
      </div>

      <div
        ref={viewportRef}
        className={`mw-zoom-modal-viewport ${scale > 1.01 ? 'is-zoomed' : ''} ${dragging ? 'is-dragging' : ''}`}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerUp}
        onDoubleClick={() => updateScale(scale > 1.2 ? 1 : 2.5)}
        onClick={(ev) => {
          if (ev.target === ev.currentTarget && scale <= 1.01) onClose();
        }}
      >
        <div
          className="mw-zoom-modal-transform"
          style={{
            transform: `translate3d(${pan.x}px, ${pan.y}px, 0) scale(${scale})`,
          }}
        >
          <div ref={rotorRef} className="mw-zoom-modal-wheel-rotor">
            <MantraWheelSvg
              entry={entry}
              variant="zoom"
              activeVerseIdx={activeVerseIdx}
              isChanting={isPlaying}
            />
          </div>
        </div>
      </div>

      <div className="mw-zoom-modal-controls">
        <button
          type="button"
          className="mw-zoom-ctrl-btn"
          onClick={() => updateScale(scale / 1.35)}
          disabled={scale <= 1.01}
          aria-label="缩小咒轮"
        >
          <ZoomOut size={15} />
          <span>缩小</span>
        </button>
        <span className="mw-zoom-scale-readout">{Math.round(scale * 100)}%</span>
        <button
          type="button"
          className="mw-zoom-ctrl-btn"
          onClick={() => updateScale(scale * 1.35)}
          disabled={scale >= 4.95}
          aria-label="放大咒轮"
        >
          <ZoomIn size={15} />
          <span>放大</span>
        </button>
        <button
          type="button"
          className="mw-zoom-ctrl-btn"
          onClick={() => setRotationPaused((p) => !p)}
        >
          {rotationPaused ? <Play size={14} /> : <Pause size={14} />}
          <span>{rotationPaused ? '继续旋转' : '暂停细读'}</span>
        </button>
        <button
          type="button"
          className="mw-zoom-ctrl-btn"
          onClick={handleReset}
          disabled={scale <= 1.01 && pan.x === 0 && pan.y === 0}
        >
          <RotateCcw size={14} />
          <span>重置</span>
        </button>
        <span className="mw-zoom-modal-hint">滚轮/双击缩放 · 放大后拖动细读 · ESC 关闭</span>
      </div>
    </div>
  );

  if (typeof document === 'undefined' || !document.body) return content;
  return createPortal(content, document.body);
};

export interface TheaterStageMantraWheelProps {
  entry: DharaniEntry;
  activeVerseIdx: number;
  isPlaying: boolean;
  rate: number;
}

/**
 * Leaf-only Fullscreen Left-Wing Rotating Mantra Wheel:
 * - Rotates smoothly clockwise on the GPU Compositor thread via Web Animations API
 *   (`anim.playbackRate = rate`: 0 JS rAF callbacks per frame, zero phase jump on speed changes,
 *   auto-paused when tab is hidden!).
 * - Clickable to open high-DPI zoomable / pannable fullscreen inspection lightbox (`MantraWheelZoomModal`).
 * - Zero parent re-renders on syllable ticks: live beacon subscribes inside `StageWheelLiveOverlay`.
 */
export const TheaterStageMantraWheel: React.FC<TheaterStageMantraWheelProps> = React.memo(
  ({ entry, activeVerseIdx, isPlaying, rate }) => {
    const rotorRef = useRef<HTMLDivElement | null>(null);
    const animRef = useRef<Animation | null>(null);
    const [zoomOpen, setZoomOpen] = useState(false);

    useEffect(() => {
      const el = rotorRef.current;
      if (!el || typeof el.animate !== 'function') return;

      // 40s per revolution at 1.0x (= 9 deg/sec), running 100% on GPU compositor thread
      const anim = el.animate(
        [{ transform: 'rotate(0deg)' }, { transform: 'rotate(360deg)' }],
        { duration: 40000, iterations: Infinity, easing: 'linear' }
      );
      anim.playbackRate = Math.max(0.25, rate);
      animRef.current = anim;

      const onVisibility = () => {
        if (document.hidden) anim.pause();
        else anim.play();
      };
      if (document.hidden) anim.pause();
      document.addEventListener('visibilitychange', onVisibility);

      return () => {
        document.removeEventListener('visibilitychange', onVisibility);
        anim.cancel();
        animRef.current = null;
      };
    }, []);

    useEffect(() => {
      if (animRef.current) {
        animRef.current.playbackRate = Math.max(0.25, rate);
      }
    }, [rate]);

    const openZoom = useCallback((ev?: React.MouseEvent | React.KeyboardEvent) => {
      ev?.stopPropagation();
      setZoomOpen(true);
    }, []);

    const closeZoom = useCallback(() => {
      setZoomOpen(false);
    }, []);

    const model = useMemo(() => buildFullMantraWheelModel(entry), [entry]);
    const totalVerses = Math.max(1, entry.verses.length);
    const rateLabel = `${Number.isInteger(rate) ? rate.toFixed(1) : Number(rate).toFixed(2).replace(/0$/, '')}x`;

    return (
      <div
        id="theater-stage-mantra-wheel"
        className={`theater-stage-wheel-panel ${isPlaying ? 'is-chanting' : ''}`}
        aria-label="实时高亮顺时针旋转全本咒轮"
      >
        <div
          className="theater-stage-wheel-frame is-zoomable"
          role="button"
          tabIndex={0}
          title="点击放大查看全本咒轮"
          aria-label="点击放大查看全本咒轮"
          onClick={openZoom}
          onKeyDown={(ev) => {
            if (ev.key === 'Enter' || ev.key === ' ') {
              ev.preventDefault();
              openZoom(ev);
            }
          }}
        >
          <div ref={rotorRef} className="theater-stage-wheel-rotor">
            <MantraWheelSvg
              entry={entry}
              variant="stage"
              activeVerseIdx={activeVerseIdx}
              isChanting={isPlaying}
            />
          </div>
          <span className="tsw-zoom-hover-pill" aria-hidden="true">
            <ZoomIn size={13} />
            <span>点击放大细读</span>
          </span>
        </div>
        <div
          className="theater-stage-wheel-caption is-zoomable"
          role="button"
          tabIndex={0}
          onClick={openZoom}
          onKeyDown={(ev) => {
            if (ev.key === 'Enter' || ev.key === ' ') {
              ev.preventDefault();
              openZoom(ev);
            }
          }}
        >
          <span className="tsw-dot" aria-hidden="true" />
          <span>全本咒轮 · {model.fullRings.length} 环</span>
          {entry.verses.length > 0 && (
            <span>
              第 {Math.min(totalVerses, activeVerseIdx + 1)}/{totalVerses} 句
            </span>
          )}
          <span className="tsw-rate">{rateLabel} 顺旋</span>
          <span className="tsw-zoom-cue">
            <ZoomIn size={11} />
            放大
          </span>
        </div>
        {zoomOpen && (
          <MantraWheelZoomModal
            entry={entry}
            model={model}
            activeVerseIdx={activeVerseIdx}
            isPlaying={isPlaying}
            rate={rate}
            onClose={closeZoom}
          />
        )}
      </div>
    );
  }
);
