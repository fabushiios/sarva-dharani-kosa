import React, { useId, useMemo } from 'react';
import type { DharaniEntry } from '../../types/kosaTypes';
import { extractReaderDisplayTitle } from '../../core/reader/readingPresentation';
import { iastToSiddham } from '../../core/sanskrit/transliterator';
import { resolveTheaterVerseDisplay } from '../../core/theater/theaterFeed';
import { SIDDHAM_OM_BASE_PATH, SIDDHAM_OM_MARK_PATH } from '../common/BrandSealIcon';

export type MantraWheelVariant = 'card' | 'avatar' | 'mini-avatar';

export interface MantraWheelRingsData {
  /** Center sacred Siddhaṃ Bīja (seed syllable); null means use optically centered vector Oṃ */
  centerBijaSiddham: string | null;
  /** Whether the outer ring contains Han characters (uses serif/rare-han font) vs Siddhaṃ */
  outerIsHan: boolean;
  outerRing: string;
  middleRing: string;
  innerRing: string;
  coreRing: string;
  avatarOuterRing: string;
  avatarInnerRing: string;
  miniRing: string;
}

const SIDDHAM_RANGE_RE = /[\u{11580}-\u{115FF}]/u;
const SIDDHAM_MARK_RE = /[\u{115AF}-\u{115C0}\u{115DC}-\u{115DD}]/u;
const HAN_RANGE_RE = /[\u3400-\u9FFF\uF900-\uFAFF\u{20000}-\u{323AF}]/u;
const LATIN_SANSKRIT_RE = /[a-zA-Zāīūṛṝḷṃḥṅñṭḍṇśṣ]/;

/**
 * Splits a string into shaping-safe grapheme clusters so Siddhaṃ combining vowel
 * signs (U+115AF..U+115C0) and virama conjuncts are NEVER severed from their base.
 */
function splitGraphemeSafe(text: string): string[] {
  const codePoints = Array.from(text);
  const clusters: string[] = [];
  for (let i = 0; i < codePoints.length; i++) {
    const ch = codePoints[i];
    if (clusters.length > 0 && SIDDHAM_MARK_RE.test(ch)) {
      clusters[clusters.length - 1] += ch;
      if (ch === '\u{115BF}' && i + 1 < codePoints.length && SIDDHAM_RANGE_RE.test(codePoints[i + 1])) {
        clusters[clusters.length - 1] += codePoints[i + 1];
        i++;
      }
    } else {
      clusters.push(ch);
    }
  }
  return clusters;
}

/**
 * Calibrated em-width estimator for Noto Sans Siddham & Sarva Rare Han / CJK Serif
 * along circular SVG `<textPath>` rings so every ring wraps cleanly ~350° around the disc.
 */
function estimateClusterEmWidth(cluster: string): number {
  if (!cluster) return 0;
  if (/^\s+$/.test(cluster)) return 0.28;
  if (cluster === '𑗂' || cluster === '𑗃') return 0.42;
  if (cluster === '·' || cluster === '•' || cluster === '❖') return 0.46;
  if (HAN_RANGE_RE.test(cluster)) return 1.02;
  if (SIDDHAM_RANGE_RE.test(cluster)) {
    // Noto Sans Siddham akṣaras are tall and slender (~0.62em single, ~0.78em conjunct)
    return cluster.length > 2 ? 0.78 : 0.62;
  }
  return 0.54;
}

function computeRingUnitCapacity(radius: number, fontSize: number, letterSpacing: number, fillRatio = 0.955): number {
  const circumference = 2 * Math.PI * radius;
  return (circumference * fillRatio) / (fontSize + letterSpacing * 0.85);
}

/**
 * Fits real mantra text cleanly around a circular `<textPath>` of exact visual capacity
 * by repeating with a sacred separator when short, or trimming cleanly on a grapheme
 * cluster boundary when long — producing a continuous 360° Dharma-wheel ring without overlap.
 */
function fitTextToRingUnits(source: string, targetUnits: number, separator: string): string {
  const clean = source.replace(/\s+/g, ' ').trim();
  if (!clean) return '';

  const baseClusters = splitGraphemeSafe(clean);
  if (baseClusters.length === 0) return '';

  const sepClusters = splitGraphemeSafe(separator);
  const out: string[] = [];
  let used = 0;

  let pass = 0;
  while (used < targetUnits && pass < 36) {
    if (pass > 0) {
      for (const sc of sepClusters) {
        const w = estimateClusterEmWidth(sc);
        if (used + w > targetUnits) return out.join('').trim();
        out.push(sc);
        used += w;
      }
    }
    for (const cl of baseClusters) {
      const w = estimateClusterEmWidth(cl);
      if (used + w > targetUnits) {
        return out.join('').trim();
      }
      out.push(cl);
      used += w;
    }
    pass++;
  }

  return out.join('').trim();
}

/**
 * Builds an outer ring with `centerBanner` placed at the exact midpoint so when rendered
 * with `startOffset="50%" textAnchor="middle"` on a 6-o'clock-start circle path, the
 * mantra title sits upright dead-center at 12 o'clock while mantra text wraps 360° around.
 */
function fitCenteredOuterRing(
  centerBanner: string,
  flankingText: string,
  targetUnits: number,
  separator: string
): string {
  const banner = centerBanner.trim();
  const sepW = splitGraphemeSafe(separator).reduce((s, c) => s + estimateClusterEmWidth(c), 0);
  const bannerW = splitGraphemeSafe(banner).reduce((s, c) => s + estimateClusterEmWidth(c), 0);
  const remaining = targetUnits - bannerW - sepW * 2;
  if (!banner || remaining < 12) {
    return fitTextToRingUnits(`${banner}${separator}${flankingText}`, targetUnits, separator);
  }
  const halfUnits = remaining / 2;
  const fullFlank = fitTextToRingUnits(flankingText || banner, remaining + 8, separator);
  const clusters = splitGraphemeSafe(fullFlank);
  const leftOut: string[] = [];
  let leftW = 0;
  let idx = 0;
  while (idx < clusters.length && leftW + estimateClusterEmWidth(clusters[idx]) <= halfUnits) {
    leftOut.push(clusters[idx]);
    leftW += estimateClusterEmWidth(clusters[idx]);
    idx++;
  }
  const rightOut: string[] = [];
  let rightW = 0;
  while (idx < clusters.length && rightW + estimateClusterEmWidth(clusters[idx]) <= halfUnits) {
    rightOut.push(clusters[idx]);
    rightW += estimateClusterEmWidth(clusters[idx]);
    idx++;
  }
  const leftStr = leftOut.join('').trim() || fitTextToRingUnits(flankingText || banner, halfUnits, separator);
  const rightStr = rightOut.join('').trim() || leftStr;
  return `${leftStr}${separator}${banner}${separator}${rightStr}`;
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

function cleanClassicalHan(raw: string | undefined): string {
  return (raw || '')
    .replace(/\([^)]*\)/g, '')
    .replace(/（[^）]*）/g, '')
    .replace(/\[[^\]]*\]/g, '')
    .replace(/[a-zA-Z0-9_~`@#$%^&*+=<>|\\/"'.,:;!?·\-—–，、。；：！？「」『』《》〈〉【】]/g, '')
    .replace(/\s+/g, '')
    .trim();
}

/**
 * Extracts authentic circular ring text & central Siddhaṃ seed syllable directly
 * from a `DharaniEntry`'s real mantra verses (or metadata for unhydrated cloud stubs).
 */
export function buildMantraWheelData(entry: DharaniEntry): MantraWheelRingsData {
  const titleInfo = extractReaderDisplayTitle(entry.titleZh);
  const shortTitle = cleanClassicalHan(titleInfo.shortTitle) || titleInfo.shortTitle.trim() || '陀羅尼';

  const siddhamParts: string[] = [];
  const classicalParts: string[] = [];

  const maxScan = Math.min(entry.verses.length, 16);
  for (let i = 0; i < maxScan; i++) {
    const v = entry.verses[i];
    if (!v) continue;
    const disp = resolveTheaterVerseDisplay(v, false);
    if (disp.siddham) siddhamParts.push(disp.siddham);
    const han = cleanClassicalHan(disp.classicalZh || disp.modernPhoneticZh);
    if (han) classicalParts.push(han);
  }

  const fallbackSiddham =
    safeIastToSiddham(entry.titleSanskritIast) ||
    safeIastToSiddham(entry.bijaIast) ||
    safeIastToSiddham(entry.provenance?.rawSnippet);

  const siddhamCorpus = (siddhamParts.join(' 𑗂 ') || fallbackSiddham || '𑖌𑖼 𑖦𑖜𑖰 𑖢𑖟𑖿𑖦𑖸 𑖮𑖳𑖼').trim();

  const rawSnippetHan = cleanClassicalHan(entry.provenance?.rawSnippet);
  const classicalCorpus =
    classicalParts.join(' · ') ||
    (rawSnippetHan.length >= 4 ? rawSnippetHan : '') ||
    `${shortTitle}${entry.deityZh ? ` · ${cleanClassicalHan(entry.deityZh)}` : ''}`;

  // Center seed syllable (Bīja): prefer explicit entry.bijaIast if concise (1-2 akṣaras);
  // otherwise use optically centered vector Siddhaṃ Oṃ (𑖌𑖼) so it never clips or drifts.
  let centerBijaSiddham: string | null = null;
  if (entry.bijaIast && entry.bijaIast.trim()) {
    const firstBijaWord = entry.bijaIast.trim().split(/[\s,/]+/)[0] || '';
    const lower = firstBijaWord.toLowerCase();
    if (lower && lower !== 'oṃ' && lower !== 'om' && lower !== 'auṃ') {
      const sid = safeIastToSiddham(firstBijaWord);
      const clusters = splitGraphemeSafe(sid);
      if (sid && clusters.length >= 1 && clusters.length <= 2) {
        centerBijaSiddham = sid;
      }
    }
  }

  const outerHasHan = HAN_RANGE_RE.test(classicalCorpus);

  // Offset deeper rings into later parts of the mantra so each ring shows real progression
  const sidClusters = splitGraphemeSafe(siddhamCorpus);
  const offsetSlice = (startRatio: number): string => {
    if (sidClusters.length <= 8) return siddhamCorpus;
    const idx = Math.floor(sidClusters.length * startRatio) % sidClusters.length;
    return `${sidClusters.slice(idx).join('')} 𑗂 ${sidClusters.slice(0, idx).join('')}`;
  };

  const r1Cap = computeRingUnitCapacity(88, 9.2, 0.4);
  const r2Cap = computeRingUnitCapacity(76, 9.4, 0.3);
  const r3Cap = computeRingUnitCapacity(64, 8.9, 0.25);
  const r4Cap = computeRingUnitCapacity(52.5, 8.2, 0.2);

  const avOuterCap = computeRingUnitCapacity(81, 13.5, 0.5);
  const avInnerCap = computeRingUnitCapacity(61.5, 12.0, 0.4);
  const miniCap = computeRingUnitCapacity(76, 17.5, 0.7);

  return {
    centerBijaSiddham,
    outerIsHan: outerHasHan,
    outerRing: outerHasHan
      ? fitCenteredOuterRing(shortTitle.slice(0, 14), classicalCorpus, r1Cap, ' · ')
      : fitTextToRingUnits(siddhamCorpus, r1Cap, ' 𑗂 '),
    middleRing: fitTextToRingUnits(siddhamCorpus, r2Cap, ' 𑗂 '),
    innerRing: fitTextToRingUnits(offsetSlice(0.32), r3Cap, ' 𑗂 '),
    coreRing: fitTextToRingUnits(offsetSlice(0.64), r4Cap, ' 𑗂 '),
    avatarOuterRing: outerHasHan
      ? fitCenteredOuterRing(shortTitle.slice(0, 8), classicalCorpus, avOuterCap, ' · ')
      : fitTextToRingUnits(siddhamCorpus, avOuterCap, ' 𑗂 '),
    avatarInnerRing: fitTextToRingUnits(siddhamCorpus, avInnerCap, ' 𑗂 '),
    miniRing: fitTextToRingUnits(siddhamCorpus, miniCap, ' 𑗂 '),
  };
}

/**
 * Clockwise circle path starting at 6 o'clock (bottom) so `startOffset="50%"`
 * with `textAnchor="middle"` anchors the ring's center upright at 12 o'clock (top),
 * matching classic Buddhist Dhāraṇī Cakra (咒轮图) composition.
 */
function buildBottomStartClockwiseCirclePath(r: number): string {
  const topY = 100 - r;
  const botY = 100 + r;
  return `M 100,${botY} A ${r},${r} 0 1,1 100,${topY} A ${r},${r} 0 1,1 100,${botY}`;
}

export interface MantraWheelSvgProps {
  entry: DharaniEntry;
  variant?: MantraWheelVariant;
  className?: string;
}

/**
 * Authentic Circular Buddhist Dhāraṇī Cakra (佛教咒轮图) SVG renderer.
 * Arranges each mantra's own Siddhaṃ & Classical Chinese content into concentric
 * full-360° clockwise rotated rings around a radiant vermilion-gold halo and central Siddhaṃ Bīja.
 * Used for both Discovery Home preview thumbnails and circular creator avatars.
 */
export const MantraWheelSvg: React.FC<MantraWheelSvgProps> = React.memo(
  ({ entry, variant = 'card', className = '' }) => {
    const rawUid = useId();
    const uid = rawUid.replace(/[^a-zA-Z0-9_-]/g, '');

    const wheel = useMemo(() => buildMantraWheelData(entry), [entry]);

    const gradId = `mw-bg-${uid}`;
    const glowId = `mw-core-${uid}`;
    const r1Id = `mw-r1-${uid}`;
    const r2Id = `mw-r2-${uid}`;
    const r3Id = `mw-r3-${uid}`;
    const r4Id = `mw-r4-${uid}`;

    const isCard = variant === 'card';
    const isAvatar = variant === 'avatar';
    const isMini = variant === 'mini-avatar';

    return (
      <svg
        className={`mantra-wheel-svg is-variant-${variant} ${className}`.trim()}
        viewBox="0 0 200 200"
        role="img"
        aria-label={`${extractReaderDisplayTitle(entry.titleZh).shortTitle}咒轮图`}
        focusable="false"
      >
        <defs>
          {/* Classic Vermilion-Crimson outer mantra band transitioning to luminous ivory-peach center */}
          <radialGradient id={gradId} cx="50%" cy="50%" r="50%">
            <stop offset="0%" stopColor="#fffaf5" />
            <stop offset="22%" stopColor="#fde6d8" />
            <stop offset="39%" stopColor="#f2a280" />
            <stop offset="53%" stopColor="#d93221" />
            <stop offset="76%" stopColor="#c71b16" />
            <stop offset="100%" stopColor="#a71211" />
          </radialGradient>

          {/* Soft inner aureole behind the central seed syllable */}
          <radialGradient id={glowId} cx="50%" cy="50%" r="50%">
            <stop offset="0%" stopColor="#ffffff" stopOpacity="0.96" />
            <stop offset="55%" stopColor="#ffe8d6" stopOpacity="0.55" />
            <stop offset="100%" stopColor="#d93221" stopOpacity="0" />
          </radialGradient>

          {isCard ? (
            <>
              <path id={r1Id} d={buildBottomStartClockwiseCirclePath(88)} />
              <path id={r2Id} d={buildBottomStartClockwiseCirclePath(76)} />
              <path id={r3Id} d={buildBottomStartClockwiseCirclePath(64)} />
              <path id={r4Id} d={buildBottomStartClockwiseCirclePath(52.5)} />
            </>
          ) : isAvatar ? (
            <>
              <path id={r1Id} d={buildBottomStartClockwiseCirclePath(81)} />
              <path id={r2Id} d={buildBottomStartClockwiseCirclePath(61.5)} />
            </>
          ) : (
            <path id={r1Id} d={buildBottomStartClockwiseCirclePath(76)} />
          )}
        </defs>

        {/* Sacred Circular Disc */}
        <circle cx="100" cy="100" r="98" fill={`url(#${gradId})`} />

        {/* Subtle golden hairline borders framing the mantra bands */}
        <circle
          cx="100"
          cy="100"
          r="96.5"
          fill="none"
          stroke="#fde073"
          strokeOpacity={isMini ? 0.55 : 0.36}
          strokeWidth={isMini ? 2.4 : 1.1}
        />
        <circle cx="100" cy="100" r="44" fill={`url(#${glowId})`} />
        {!isMini && (
          <circle
            cx="100"
            cy="100"
            r="45.5"
            fill="none"
            stroke="#ffe17d"
            strokeOpacity="0.32"
            strokeWidth="0.7"
          />
        )}

        {/* Full-360° Rotated Concentric Mantra Rings (Golden ink on sacred vermilion band) */}
        {isCard && (
          <g className="mantra-wheel-rings" fill="#ffe56b">
            <text
              className={wheel.outerIsHan ? 'mw-ring-han' : 'mw-ring-siddham'}
              fontSize="9.2"
              fontWeight="600"
              letterSpacing="0.4"
              dominantBaseline="central"
            >
              <textPath href={`#${r1Id}`} startOffset="50%" textAnchor="middle">
                {wheel.outerRing}
              </textPath>
            </text>

            <text
              className="mw-ring-siddham"
              fontSize="9.4"
              fill="#ffdf5a"
              letterSpacing="0.3"
              dominantBaseline="central"
              transform="rotate(20 100 100)"
            >
              <textPath href={`#${r2Id}`} startOffset="50%" textAnchor="middle">
                {wheel.middleRing}
              </textPath>
            </text>

            <text
              className="mw-ring-siddham"
              fontSize="8.9"
              fill="#ffe470"
              letterSpacing="0.25"
              dominantBaseline="central"
              transform="rotate(-18 100 100)"
            >
              <textPath href={`#${r3Id}`} startOffset="50%" textAnchor="middle">
                {wheel.innerRing}
              </textPath>
            </text>

            <text
              className="mw-ring-siddham"
              fontSize="8.2"
              fill="#ffea8a"
              fillOpacity="0.95"
              letterSpacing="0.2"
              dominantBaseline="central"
              transform="rotate(36 100 100)"
            >
              <textPath href={`#${r4Id}`} startOffset="50%" textAnchor="middle">
                {wheel.coreRing}
              </textPath>
            </text>
          </g>
        )}

        {isAvatar && (
          <g className="mantra-wheel-rings" fill="#ffe56b">
            <text
              className={wheel.outerIsHan ? 'mw-ring-han' : 'mw-ring-siddham'}
              fontSize="13.5"
              fontWeight="700"
              letterSpacing="0.5"
              dominantBaseline="central"
            >
              <textPath href={`#${r1Id}`} startOffset="50%" textAnchor="middle">
                {wheel.avatarOuterRing}
              </textPath>
            </text>
            <text
              className="mw-ring-siddham"
              fontSize="12"
              fill="#ffdf5e"
              letterSpacing="0.4"
              dominantBaseline="central"
              transform="rotate(26 100 100)"
            >
              <textPath href={`#${r2Id}`} startOffset="50%" textAnchor="middle">
                {wheel.avatarInnerRing}
              </textPath>
            </text>
          </g>
        )}

        {isMini && (
          <g className="mantra-wheel-rings" fill="#ffe77a">
            <text
              className="mw-ring-siddham"
              fontSize="17.5"
              fontWeight="700"
              letterSpacing="0.7"
              dominantBaseline="central"
            >
              <textPath href={`#${r1Id}`} startOffset="50%" textAnchor="middle">
                {wheel.miniRing}
              </textPath>
            </text>
          </g>
        )}

        {/* Central Sacred Seed Syllable (Crimson Siddhaṃ Bīja in radiant center) */}
        <g className="mantra-wheel-center" fill="#c01514">
          {wheel.centerBijaSiddham && !isMini ? (
            <text
              x="100"
              y="112"
              textAnchor="middle"
              className="mw-center-bija"
              fontSize={isAvatar ? '50' : '48'}
            >
              {wheel.centerBijaSiddham}
            </text>
          ) : (
            <g transform={isMini ? 'translate(54, 54) scale(0.92)' : 'translate(59, 59) scale(0.82)'}>
              <path d={SIDDHAM_OM_BASE_PATH} />
              <path d={SIDDHAM_OM_MARK_PATH} />
            </g>
          )}
        </g>
      </svg>
    );
  }
);
