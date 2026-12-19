import React, { useEffect, useId, useMemo, useRef } from 'react';
import type { DharaniEntry, DharaniVerse } from '../../types/kosaTypes';
import { extractReaderDisplayTitle } from '../../core/reader/readingPresentation';
import { iastToSiddham } from '../../core/sanskrit/transliterator';
import { SIDDHAM_OM_BASE_PATH, SIDDHAM_OM_MARK_PATH } from '../common/BrandSealIcon';
import {
  getPlaybackProgressSafe,
  usePlaybackSyllable,
} from '../audio/usePlaybackSelector';

export type MantraWheelVariant = 'card' | 'stage' | 'avatar' | 'mini-avatar';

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
  scriptClass: 'mw-ring-siddham' | 'mw-ring-han' | 'mw-ring-mixed';
  text: string;
  /** Total capacity in em-units of this circle at `fontSize` */
  capacityUnits: number;
  spans: WheelVerseSpan[];
}

export interface MantraWheelModel {
  /** Center sacred Siddhaṃ Bīja (seed syllable); null renders optically centered vector Oṃ */
  centerBijaSiddham: string | null;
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
const DEVANAGARI_MARK_RE = /[\u0900-\u0903\u093A-\u094F\u0951-\u0957\u0962-\u0963]/;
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
  if (/^\s+$/.test(cluster)) return 0.24;
  if (cluster === '𑗂' || cluster === '𑗃') return 0.36;
  if (cluster === '·' || cluster === '•' || cluster === '❖') return 0.38;
  if (HAN_RANGE_RE.test(cluster)) return 0.95;
  if (SIDDHAM_RANGE_RE.test(cluster)) {
    return cluster.length > 2 ? 0.68 : 0.53;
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
  return (raw || '')
    .replace(/\([^)]*\)/g, '')
    .replace(/（[^）]*）/g, '')
    .replace(/\[[^\]]*\]/g, '')
    .replace(/[a-zA-Z0-9_~`@#$%^&*+=<>|\\/"'.,:;!?·\-—–，、。；：！？「」『』《》〈〉【】]/g, '')
    .replace(/\s+/g, '')
    .trim();
}

/**
 * Extracts ALL authentic original database script text for a single verse (zero omissions):
 * preserves original Siddhaṃ (`siddhamOriginal`), original Tibetan/Newari/Brāhmī (`diplomaticOriginal`),
 * original Devanāgarī (`devanagariOriginal`), original Classical Han (`db-original` / `mixed`),
 * and original Sanskrit (`iast` -> Siddhaṃ when source DB is Romanized Sanskrit such as GRETIL/DSBC/CUDL).
 */
function extractOriginalVerseText(v: DharaniVerse): string {
  const parts: string[] = [];

  const sidOrig = (v.siddhamOriginal || '').replace(/\s+/g, ' ').trim();
  if (sidOrig) parts.push(sidOrig);

  const dipOrig = (v.diplomaticOriginal || '').replace(/\s+/g, ' ').trim();
  if (dipOrig) parts.push(dipOrig);

  const devaOrig = (v.devanagariOriginal || '').replace(/\s+/g, ' ').trim();
  if (devaOrig) parts.push(devaOrig);

  const classicalOrigin = v.fieldSources?.classicalTranslitZh;
  const classicalClean =
    classicalOrigin !== 'derived-reference' ? cleanHanKeepOriginal(v.classicalTranslitZh) : '';
  if (classicalClean) parts.push(classicalClean);

  // If the database's original source is Sanskrit IAST (e.g. GRETIL, DSBC, CUDL, Muktabodha)
  // and no native Siddhaṃ/Devanāgarī/Diplomatic field was populated, render its full original
  // Sanskrit text in Siddhaṃ script (falling back to raw IAST if non-Sanskrit).
  if (parts.length === 0 && v.iast) {
    const sidFromIast = safeIastToSiddham(v.iast);
    if (sidFromIast) parts.push(sidFromIast);
    else parts.push(v.iast.replace(/\s+/g, ' ').trim());
  }

  if (parts.length === 0 && v.modernPhoneticZh) {
    const ph = cleanHanKeepOriginal(v.modernPhoneticZh);
    if (ph) parts.push(ph);
  }

  return parts.join(' ').trim();
}

interface VerseClusterStreamItem {
  verseIdx: number;
  text: string;
  clusters: string[];
  emWidth: number;
}

function detectScriptClass(text: string): 'mw-ring-siddham' | 'mw-ring-han' | 'mw-ring-mixed' {
  const hasHan = HAN_RANGE_RE.test(text);
  const hasSid = SIDDHAM_RANGE_RE.test(text);
  if (hasHan && hasSid) return 'mw-ring-mixed';
  if (hasHan) return 'mw-ring-han';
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
  }
): { rings: MantraWheelRingLayout[]; verseSpanMap: Map<number, WheelVerseSpan[]> } {
  const { rOuter, rInner, minRings, maxRings, maxFontSize, minFontSize, allowRepeatToFill } = opts;
  const separator = ' 𑗂 ';
  const sepClusters = splitScriptGraphemes(separator);
  const sepWidth = measureClustersEmWidth(sepClusters);

  // Compute total em-width of ALL original content across all verses
  let totalEmWidth = 0;
  for (let i = 0; i < items.length; i++) {
    totalEmWidth += items[i].emWidth;
    if (i > 0) totalEmWidth += sepWidth;
  }
  totalEmWidth = Math.max(12, totalEmWidth);

  const radialSpan = Math.max(20, rOuter - rInner);
  const annulusArea = Math.PI * (rOuter * rOuter - rInner * rInner);
  const linePitchRatio = 1.18;

  // Solve ideal font size from total glyph area vs 90% of available annular area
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

  for (let iter = 0; iter < 12; iter++) {
    const cap = calcTotalCapacity(ringCount, fontSize);
    if (cap >= totalEmWidth * 1.01) break;
    if (ringCount < maxRings) {
      ringCount = Math.min(maxRings, ringCount + 2);
      fontSize = Math.max(minFontSize, (radialSpan / ringCount) / linePitchRatio);
    } else {
      // Scale fontSize gently so even ultra-long sutras fit 100% inside maxRings
      fontSize = Math.max(1.8, fontSize * Math.sqrt(cap / (totalEmWidth * 1.02)));
    }
  }

  // Re-verify pitch never exceeds radialSpan
  const pitch = radialSpan / ringCount;
  fontSize = Math.min(fontSize, pitch / 1.08);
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

  // Secondary fill pass for short mantras: smoothly repeat the full mantra across remaining
  // inner rings so every wheel has lush, continuous 360° concentric circles (just like a full Dhāraṇī Cakra!)
  if (allowRepeatToFill && items.length > 0) {
    let safety = 0;
    while (curRing < ringDefs.length && safety < 24) {
      const lastRd = ringDefs[ringDefs.length - 1];
      if (lastRd.usedUnits >= lastRd.capacityUnits * 0.9) break;
      let fittedAny = false;
      for (let i = 0; i < items.length; i++) {
        if (!appendClusterStream(sepClusters, null, false)) break;
        if (!appendClusterStream(items[i].clusters, null, false)) break;
        fittedAny = true;
      }
      if (!fittedAny) break;
      safety++;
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
        scriptClass: detectScriptClass(text),
        text,
        capacityUnits: rd.capacityUnits,
        spans: rd.spans,
      };
    });

  return { rings, verseSpanMap };
}

const WHEEL_MODEL_CACHE = new Map<string, MantraWheelModel>();

/**
 * Builds and caches the complete Mantra Wheel model for any `DharaniEntry` —
 * packing 100% of ALL database original verses with zero truncation and computing
 * exact angular & character spans per verse for live recitation highlighting.
 */
export function buildFullMantraWheelModel(entry: DharaniEntry): MantraWheelModel {
  const cacheKey = `${entry.id}:${entry.verses.length}:${entry.titleZh.length}:${entry.bijaIast || ''}`;
  const cached = WHEEL_MODEL_CACHE.get(cacheKey);
  if (cached) return cached;

  const titleInfo = extractReaderDisplayTitle(entry.titleZh);
  const shortTitle = cleanHanKeepOriginal(titleInfo.shortTitle) || titleInfo.shortTitle.trim() || '陀羅尼';

  const items: VerseClusterStreamItem[] = [];

  for (let i = 0; i < entry.verses.length; i++) {
    const v = entry.verses[i];
    if (!v) continue;
    const raw = extractOriginalVerseText(v);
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

  // Fallback for unhydrated cloud catalog stubs: include ALL available original metadata
  if (items.length === 0) {
    const fallbackParts: string[] = [];
    if (shortTitle) fallbackParts.push(shortTitle);
    const snippetHan = cleanHanKeepOriginal(entry.provenance?.rawSnippet);
    if (snippetHan) fallbackParts.push(snippetHan);
    const sidTitle =
      safeIastToSiddham(entry.titleSanskritIast) ||
      safeIastToSiddham(entry.bijaIast) ||
      safeIastToSiddham(entry.provenance?.rawSnippet);
    if (sidTitle) fallbackParts.push(sidTitle);
    if (fallbackParts.length === 0) fallbackParts.push('𑖌𑖼 𑖦𑖜𑖰 𑖢𑖟𑖿𑖦𑖸 𑖮𑖳𑖼');
    const joined = fallbackParts.join(' 𑗂 ');
    const clusters = splitScriptGraphemes(joined);
    items.push({
      verseIdx: 0,
      text: joined,
      clusters,
      emWidth: measureClustersEmWidth(clusters),
    });
  }

  // Center seed syllable (Bīja): prefer explicit entry.bijaIast if concise (1-2 akṣaras);
  // otherwise use optically centered vector Siddhaṃ Oṃ (𑖌𑖼).
  let centerBijaSiddham: string | null = null;
  if (entry.bijaIast && entry.bijaIast.trim()) {
    const firstBijaWord = entry.bijaIast.trim().split(/[\s,/]+/)[0] || '';
    const lower = firstBijaWord.toLowerCase();
    if (lower && lower !== 'oṃ' && lower !== 'om' && lower !== 'auṃ') {
      const sid = safeIastToSiddham(firstBijaWord);
      const clusters = splitScriptGraphemes(sid);
      if (sid && clusters.length >= 1 && clusters.length <= 2) {
        centerBijaSiddham = sid;
      }
    }
  }

  // Compact center core (`rInner = 46` in 400x400 viewBox = only 23% of total radius!)
  // giving a spacious `46..191` annular band holding ALL original verses cleanly.
  const fullPacked = packStreamIntoConcentricRings(items, {
    rOuter: 191,
    rInner: 47,
    minRings: 6,
    maxRings: 30,
    maxFontSize: 16.5,
    minFontSize: 3.4,
    allowRepeatToFill: true,
  });

  // Compact legible rings for 46px avatar (compact center r=52, 4 bold rings)
  const avatarPacked = packStreamIntoConcentricRings(items.slice(0, 12), {
    rOuter: 189,
    rInner: 54,
    minRings: 4,
    maxRings: 4,
    maxFontSize: 25,
    minFontSize: 22,
    allowRepeatToFill: true,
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
  });

  const model: MantraWheelModel = {
    centerBijaSiddham,
    totalVersesIncluded: entry.verses.length > 0 ? items.length : 0,
    fullRings: fullPacked.rings,
    verseSpanMap: fullPacked.verseSpanMap,
    avatarRings: avatarPacked.rings,
    miniRing: miniPacked.rings[0] || fullPacked.rings[0],
  };

  if (WHEEL_MODEL_CACHE.size > 240) {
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
 * Authentic Circular Buddhist Dhāraṇī Cakra (佛教咒轮图) SVG renderer.
 * Features a compact glowing core (`~22%` radius), dynamically packed concentric
 * 360° rings containing 100% of ALL database original verses with zero truncation,
 * and optional real-time glowing highlight on the exact verse/syllable being recited.
 */
export const MantraWheelSvg: React.FC<MantraWheelSvgProps> = React.memo(
  ({
    entry,
    variant = 'card',
    className = '',
    activeVerseIdx = null,
    activeVerseProgress = 0,
    isChanting = false,
  }) => {
    const rawUid = useId();
    const uid = rawUid.replace(/[^a-zA-Z0-9_-]/g, '');

    const model = useMemo(() => buildFullMantraWheelModel(entry), [entry]);

    const gradId = `mw-bg-${uid}`;
    const glowId = `mw-core-${uid}`;
    const hlGlowId = `mw-hlglow-${uid}`;

    const isFull = variant === 'card' || variant === 'stage';
    const isStage = variant === 'stage';
    const isAvatar = variant === 'avatar';
    const isMini = variant === 'mini-avatar';

    const ringsToRender = isFull
      ? model.fullRings
      : isAvatar
        ? model.avatarRings
        : [model.miniRing];

    const activeSpans =
      isStage && activeVerseIdx !== null && activeVerseIdx >= 0
        ? model.verseSpanMap.get(activeVerseIdx) || []
        : [];

    const activeSpanByRing = useMemo(() => {
      if (activeSpans.length === 0) return null;
      const m = new Map<number, WheelVerseSpan>();
      for (const sp of activeSpans) {
        m.set(sp.ringIdx, sp);
      }
      return m;
    }, [activeSpans]);

    // Compute live beacon point gliding along the active verse's exact ring arc
    const liveBeacon = useMemo(() => {
      if (!isStage || activeSpans.length === 0) return null;
      const totalSpanFrac = activeSpans.reduce((acc, s) => acc + Math.max(0.008, s.endFrac - s.startFrac), 0);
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
      const ring = model.fullRings[chosen.ringIdx];
      if (!ring) return null;
      const pt = polarToCartesian400(ring.radius, localFrac);
      return { x: pt.x, y: pt.y, radius: Math.max(3.2, ring.fontSize * 0.62) };
    }, [isStage, activeSpans, activeVerseProgress, model.fullRings]);

    const coreRadius = isMini ? 56 : isAvatar ? 50 : 42;

    return (
      <svg
        className={`mantra-wheel-svg is-variant-${variant} ${isChanting ? 'is-chanting-live' : ''} ${className}`.trim()}
        viewBox="0 0 400 400"
        role="img"
        aria-label={`${extractReaderDisplayTitle(entry.titleZh).shortTitle}咒轮图`}
        focusable="false"
      >
        <defs>
          {/* Compact radiant core (only ~22% of radius!) leaving wide sacred vermilion band for ALL rings */}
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

          {isStage && (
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

        {/* Outer Sacred Disc */}
        <circle cx="200" cy="200" r="196" fill={`url(#${gradId})`} />

        {/* Subtle golden hairline borders */}
        <circle
          cx="200"
          cy="200"
          r="193.5"
          fill="none"
          stroke="#fde073"
          strokeOpacity={isMini ? 0.58 : 0.4}
          strokeWidth={isMini ? 4.5 : 1.6}
        />

        {/* Compact radiant core aura */}
        <circle cx="200" cy="200" r={coreRadius} fill={`url(#${glowId})`} />
        {!isMini && (
          <circle
            cx="200"
            cy="200"
            r={coreRadius + 2}
            fill="none"
            stroke="#ffe17d"
            strokeOpacity="0.4"
            strokeWidth="1.2"
          />
        )}

        {/* Active Verse Glowing Arc Backdrop on Live Stage Wheel */}
        {isStage && activeSpans.length > 0 && (
          <g className="mantra-wheel-active-arcs" filter={`url(#${hlGlowId})`}>
            {activeSpans.map((sp, idx) => {
              const ring = model.fullRings[sp.ringIdx];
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

        {/* Full-Content Concentric Rotated Mantra Rings */}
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

        {/* Live Glowing Beacon gliding along the exact recited syllable position */}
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

        {/* Compact Central Sacred Seed Syllable (Crimson Siddhaṃ Bīja) */}
        <g className="mantra-wheel-center" fill="#bd1413">
          {model.centerBijaSiddham && !isMini ? (
            <text
              x="200"
              y="212"
              textAnchor="middle"
              className="mw-center-bija"
              fontSize={isAvatar ? '58' : '48'}
            >
              {model.centerBijaSiddham}
            </text>
          ) : (
            <g
              transform={
                isMini
                  ? 'translate(132, 132) scale(1.36)'
                  : isAvatar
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
  }
);

export interface TheaterStageMantraWheelProps {
  entry: DharaniEntry;
  activeVerseIdx: number;
  isPlaying: boolean;
  rate: number;
}

/**
 * Leaf-only Fullscreen Left-Wing Rotating Mantra Wheel:
 * - Rotates smoothly clockwise via `requestAnimationFrame` at exact `rate` speed
 *   (no phase jump when user adjusts 0.65x..1.5x recitation speed!).
 * - Subscribes directly to `usePlaybackSyllable` so intra-verse highlight tracking
 *   causes ZERO parent re-renders.
 */
export const TheaterStageMantraWheel: React.FC<TheaterStageMantraWheelProps> = React.memo(
  ({ entry, activeVerseIdx, isPlaying, rate }) => {
    const live = usePlaybackSyllable(isPlaying);
    const rotorRef = useRef<HTMLDivElement | null>(null);
    const angleRef = useRef<number>(0);
    const rateRef = useRef<number>(rate);
    rateRef.current = rate;

    useEffect(() => {
      if (typeof window === 'undefined' || typeof window.requestAnimationFrame !== 'function') {
        return;
      }
      let rafId = 0;
      let lastTs = 0;
      // 9 deg/sec at 1.0x -> 40s per full clockwise revolution, scales strictly linearly with `rate`
      const BASE_DEG_PER_SEC = 9;

      const tick = (ts: number) => {
        if (lastTs > 0) {
          const dt = Math.min(0.1, (ts - lastTs) / 1000);
          angleRef.current = (angleRef.current + BASE_DEG_PER_SEC * Math.max(0.25, rateRef.current) * dt) % 360;
          if (rotorRef.current) {
            rotorRef.current.style.transform = `rotate(${angleRef.current.toFixed(2)}deg)`;
          }
        }
        lastTs = ts;
        rafId = window.requestAnimationFrame(tick);
      };

      rafId = window.requestAnimationFrame(tick);
      return () => {
        if (rafId) window.cancelAnimationFrame(rafId);
      };
    }, []);

    const model = useMemo(() => buildFullMantraWheelModel(entry), [entry]);
    const totalVerses = Math.max(1, entry.verses.length);
    const rateLabel = `${Number.isInteger(rate) ? rate.toFixed(1) : Number(rate).toFixed(2).replace(/0$/, '')}x`;

    const activeVerseProgress = useMemo(() => {
      if (!isPlaying) return 0.5;
      const snap = getPlaybackProgressSafe();
      if (snap.verseProgress > 0) return Math.min(1, Math.max(0, snap.verseProgress));
      const idx = live.currentSyllableIndex;
      if (idx !== null && idx > 0) {
        const v = entry.verses[activeVerseIdx];
        const approxCount = Math.max(4, Math.round((v?.iast?.length || 16) / 3));
        return Math.min(1, Math.max(0.05, (idx - 0.5) / approxCount));
      }
      return 0.15;
    }, [isPlaying, live.currentSyllableIndex, entry.verses, activeVerseIdx]);

    return (
      <div
        id="theater-stage-mantra-wheel"
        className={`theater-stage-wheel-panel ${isPlaying ? 'is-chanting' : ''}`}
        aria-label="实时高亮顺时针旋转全本咒轮"
      >
        <div className="theater-stage-wheel-frame">
          <div ref={rotorRef} className="theater-stage-wheel-rotor">
            <MantraWheelSvg
              entry={entry}
              variant="stage"
              activeVerseIdx={activeVerseIdx}
              activeVerseProgress={activeVerseProgress}
              isChanting={isPlaying}
            />
          </div>
        </div>
        <div className="theater-stage-wheel-caption">
          <span className="tsw-dot" aria-hidden="true" />
          <span>全本咒轮 · {model.fullRings.length} 环</span>
          {entry.verses.length > 0 && (
            <span>
              第 {Math.min(totalVerses, activeVerseIdx + 1)}/{totalVerses} 句
            </span>
          )}
          <span className="tsw-rate">{rateLabel} 顺旋</span>
        </div>
      </div>
    );
  }
);
