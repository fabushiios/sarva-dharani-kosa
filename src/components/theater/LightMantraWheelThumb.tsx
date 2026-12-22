/**
 * src/components/theater/LightMantraWheelThumb.tsx
 *
 * Ultra-lightweight (< 3.5 KB) zero-dependency decorative Sacred Mantra Wheel SVG
 * used on Discovery Home cards (`variant="card"` and `variant="mini-avatar"`).
 * Eliminates 67 KB `MantraWheelSvg.tsx`, 41 KB `Theater3DMantraRings.tsx`,
 * 85 KB `core-sanskrit`, and 1.6 MB forced `SarvaRareHan` font loads from First Paint!
 */

import React, { useMemo } from 'react';
import type { DharaniEntry } from '../../types/kosaTypes';

interface WheelPalette {
  ring: string;
  accent: string;
  glow: string;
  bg1: string;
  bg2: string;
}

const WHEEL_PALETTES: readonly WheelPalette[] = [
  { ring: '#f0c46c', accent: '#f8e3aa', glow: 'rgba(240,196,108,0.28)', bg1: '#231710', bg2: '#0f0c14' },
  { ring: '#e87a6c', accent: '#ffd2c8', glow: 'rgba(232,122,108,0.26)', bg1: '#261214', bg2: '#100c14' },
  { ring: '#78b8e8', accent: '#cce8ff', glow: 'rgba(120,184,232,0.26)', bg1: '#101b29', bg2: '#0a0f18' },
  { ring: '#78d4a6', accent: '#ccf6e0', glow: 'rgba(120,212,166,0.24)', bg1: '#0f201a', bg2: '#0a1014' },
  { ring: '#c69df0', accent: '#e8d4ff', glow: 'rgba(198,157,240,0.26)', bg1: '#1c1328', bg2: '#0e0c18' },
  { ring: '#e8a85c', accent: '#ffe0b2', glow: 'rgba(232,168,92,0.28)', bg1: '#251910', bg2: '#100d14' },
];

const SIDDHAM_BIJA_FALLBACKS = ['𑖌𑖽', '𑖮𑖿𑖨𑖱𑖾', '𑖀', '𑖮𑖳𑖽', '𑖝𑖯𑖽', '𑖠𑖱𑖾'] as const;

function hashEntryId(id: string): number {
  let h = 2166136261;
  for (let i = 0; i < id.length; i++) {
    h ^= id.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return Math.abs(h);
}

const SIDDHAM_GLYPH_RE = /[\u{11580}-\u{115AE}\u{115D8}-\u{115DB}][\u{115AF}-\u{115C0}\u{115DC}-\u{115DD}]*/u;

function pickCenterBija(entry: DharaniEntry, hash: number): string {
  const v0 = entry.verses[0];
  const candidate = v0?.siddhamOriginal || entry.titleSanskritIast;
  if (candidate) {
    const m = candidate.match(SIDDHAM_GLYPH_RE);
    if (m && m[0]) return m[0];
  }
  return SIDDHAM_BIJA_FALLBACKS[hash % SIDDHAM_BIJA_FALLBACKS.length];
}

function pickOuterRingSiddham(entry: DharaniEntry): string {
  const v0 = entry.verses[0];
  const raw = (v0?.siddhamOriginal || '').replace(/\s+/g, ' ').trim();
  if (raw && SIDDHAM_GLYPH_RE.test(raw)) {
    return Array.from(raw).slice(0, 32).join('');
  }
  return '𑖌𑖽 𑖦𑖜𑖰 𑖢𑖟𑖿𑖦𑖸 𑖮𑖳𑖽 𑗂 𑖡𑖦𑖺 𑖤𑖲𑖟𑖿𑖠𑖯𑖧 𑗂';
}

export interface LightMantraWheelThumbProps {
  entry: DharaniEntry;
  variant: 'card' | 'mini-avatar';
  className?: string;
}

export const LightMantraWheelThumb: React.FC<LightMantraWheelThumbProps> = React.memo(
  ({ entry, variant, className = '' }) => {
    const { palette, bija, ringText, safeId } = useMemo(() => {
      const h = hashEntryId(entry.id || entry.titleZh || 'sdk');
      return {
        palette: WHEEL_PALETTES[h % WHEEL_PALETTES.length],
        bija: pickCenterBija(entry, h),
        ringText: pickOuterRingSiddham(entry),
        safeId: `lmw-${h.toString(36)}`,
      };
    }, [entry]);

    if (variant === 'mini-avatar') {
      return (
        <svg
          className={`mantra-wheel-svg is-variant-mini-avatar ${className}`}
          viewBox="0 0 40 40"
          width="40"
          height="40"
          aria-hidden="true"
          focusable="false"
        >
          <circle cx="20" cy="20" r="19" fill={palette.bg1} stroke={palette.ring} strokeWidth="1.4" />
          <circle
            cx="20"
            cy="20"
            r="14.5"
            fill="none"
            stroke={palette.ring}
            strokeOpacity="0.45"
            strokeWidth="0.9"
            strokeDasharray="2 2"
          />
          <text
            x="20"
            y="24.5"
            textAnchor="middle"
            fill={palette.accent}
            fontSize="14"
            fontFamily="var(--font-siddham)"
          >
            {bija}
          </text>
        </svg>
      );
    }

    const gradId = `${safeId}-g`;
    const pathId = `${safeId}-p`;
    return (
      <svg
        className={`mantra-wheel-svg is-variant-card ${className}`}
        viewBox="0 0 220 220"
        width="220"
        height="220"
        aria-hidden="true"
        focusable="false"
      >
        <defs>
          <radialGradient id={gradId} cx="50%" cy="50%" r="55%">
            <stop offset="0%" stopColor={palette.glow} />
            <stop offset="58%" stopColor={palette.bg1} stopOpacity="0.92" />
            <stop offset="100%" stopColor={palette.bg2} stopOpacity="0.96" />
          </radialGradient>
          <path
            id={pathId}
            d="M 110,110 m -74,0 a 74,74 0 1,1 148,0 a 74,74 0 1,1 -148,0"
          />
        </defs>

        <circle cx="110" cy="110" r="102" fill={`url(#${gradId})`} stroke={palette.ring} strokeOpacity="0.58" strokeWidth="1.4" />
        <circle cx="110" cy="110" r="93" fill="none" stroke={palette.ring} strokeOpacity="0.28" strokeWidth="0.9" strokeDasharray="3 4" />
        <circle cx="110" cy="110" r="56" fill="none" stroke={palette.ring} strokeOpacity="0.52" strokeWidth="1.15" />
        <circle cx="110" cy="110" r="46" fill={palette.bg1} fillOpacity="0.72" stroke={palette.accent} strokeOpacity="0.34" strokeWidth="0.9" />

        {/* 8-spoke Dharma Chakra geometry */}
        <g stroke={palette.ring} strokeOpacity="0.26" strokeWidth="1">
          <line x1="110" y1="54" x2="110" y2="16" />
          <line x1="110" y1="166" x2="110" y2="204" />
          <line x1="54" y1="110" x2="16" y2="110" />
          <line x1="166" y1="110" x2="204" y2="110" />
          <line x1="70" y1="70" x2="43" y2="43" />
          <line x1="150" y1="150" x2="177" y2="177" />
          <line x1="150" y1="70" x2="177" y2="43" />
          <line x1="70" y1="150" x2="43" y2="177" />
        </g>

        <text
          fill={palette.accent}
          fillOpacity="0.88"
          fontSize="11.5"
          fontFamily="var(--font-siddham)"
          letterSpacing="2.2"
        >
          <textPath href={`#${pathId}`} startOffset="2%">
            {ringText}
          </textPath>
        </text>

        <text
          x="110"
          y="123"
          textAnchor="middle"
          fill={palette.accent}
          fontSize="36"
          fontFamily="var(--font-siddham)"
        >
          {bija}
        </text>
      </svg>
    );
  }
);

LightMantraWheelThumb.displayName = 'LightMantraWheelThumb';
