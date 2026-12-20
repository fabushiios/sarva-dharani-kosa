/**
 * src/core/audio/chantRatePresets.ts
 *
 * Canonical recitation speed presets shared across the Douyin Mantra Theater,
 * Acoustic panel, and Scriptorium AudioPlayerBar.
 *
 * All speeds align with the full [0.5x, 2.0x] synthesis range supported by
 * browser ONNX VITS, HuggingFace neural API, studio vocal synth, and WAV/MP3 export.
 */

export interface ChantRatePreset {
  readonly value: number;
  readonly shortLabel: string;
  readonly nameZh: string;
  readonly descZh: string;
  readonly isDefault?: boolean;
}

export const CHANT_RATE_MIN = 0.5;
export const CHANT_RATE_MAX = 2.0;

export const CHANT_RATE_PRESETS: readonly ChantRatePreset[] = [
  {
    value: 0.5,
    shortLabel: '0.5x',
    nameZh: '逐音慢拆',
    descZh: '半速精听每个悉昙音节与送气',
  },
  {
    value: 0.65,
    shortLabel: '0.65x',
    nameZh: '初学慢速',
    descZh: '慢速拆解合音与卷舌长短音',
  },
  {
    value: 0.75,
    shortLabel: '0.75x',
    nameZh: '缓诵跟读',
    descZh: '舒缓跟读，便于同步校音',
  },
  {
    value: 0.85,
    shortLabel: '0.85x',
    nameZh: '庄严从容',
    descZh: '沉稳庄严，适合定课禅诵',
  },
  {
    value: 1,
    shortLabel: '1.0x',
    nameZh: '标准轻重律',
    descZh: '古典梵音轻重长短格律',
    isDefault: true,
  },
  {
    value: 1.25,
    shortLabel: '1.25x',
    nameZh: '熟诵连持',
    descZh: '流利连贯，适合日常熟诵',
  },
  {
    value: 1.5,
    shortLabel: '1.5x',
    nameZh: '金刚疾诵',
    descZh: '明快紧凑，密持增数',
  },
  {
    value: 1.75,
    shortLabel: '1.75x',
    nameZh: '密持加速',
    descZh: '高节奏熟背连持',
  },
  {
    value: 2,
    shortLabel: '2.0x',
    nameZh: '极速回向',
    descZh: '双倍速快速持诵回向',
  },
] as const;

export const CHANT_RATE_VALUES: readonly number[] = CHANT_RATE_PRESETS.map((p) => p.value);

export function clampChantRate(rate: number): number {
  if (!Number.isFinite(rate)) return 1;
  return Math.max(CHANT_RATE_MIN, Math.min(CHANT_RATE_MAX, rate));
}

export function formatChantRateLabel(rate: number): string {
  const safe = clampChantRate(rate);
  if (Number.isInteger(safe)) {
    return `${safe.toFixed(1)}x`;
  }
  return `${Number(safe).toFixed(2).replace(/0$/, '')}x`;
}

export function formatChantRateOptionId(rate: number): string {
  return `rate-${Math.round(clampChantRate(rate) * 100)}`;
}

export function findClosestChantRatePreset(rate: number): ChantRatePreset {
  const safe = clampChantRate(rate);
  let best = CHANT_RATE_PRESETS[4]; // 1.0x
  let bestDist = Math.abs(safe - best.value);
  for (const preset of CHANT_RATE_PRESETS) {
    const dist = Math.abs(safe - preset.value);
    if (dist < bestDist) {
      best = preset;
      bestDist = dist;
    }
  }
  return best;
}

export function isRatePresetActive(currentRate: number, presetValue: number): boolean {
  return Math.abs(currentRate - presetValue) < 0.03;
}
