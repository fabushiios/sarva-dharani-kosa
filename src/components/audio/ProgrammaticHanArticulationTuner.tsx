/**
 * src/components/audio/ProgrammaticHanArticulationTuner.tsx
 *
 * Compact, scholarly real-time pronunciation tuning panel for the Native
 * Programmatic Chinese Buddhist Sutra TTS Engine (`Matcha-OT-CFM + Vocos-16kHz -> 48kHz`).
 *
 * Mirrors `ProgrammaticArticulationTuner.tsx`:
 *   - 3 canonical presets: `清净播音` · `庄严讽诵` · `教学明晰`
 *   - Expandable white-box tuning sliders modulating Matcha's DurationPredictor,
 *     OT-CFM latent steadiness, and broadcast mastering EQ in real time.
 */

import React, { useState } from 'react';
import { SlidersHorizontal, RotateCcw, ChevronDown, ChevronUp } from 'lucide-react';
import {
  DEFAULT_HAN_ARTICULATION,
  HAN_ARTICULATION_PRESETS,
  type HanArticulationConfig,
  type HanArticulationPresetId,
} from '../../core/chinese/hanPhoneticBlueprint';
import { hanSutraAudioEngine } from '../../services/audio/hanSutraAudioEngine';

export interface ProgrammaticHanArticulationTunerProps {
  preset?: HanArticulationPresetId;
  articulation?: HanArticulationConfig;
  compact?: boolean;
}

const PRESET_ORDER: readonly HanArticulationPresetId[] = [
  'broadcast-pure',
  'solemn-chant',
  'teaching-clear',
];

interface SliderDef {
  key: keyof Pick<
    HanArticulationConfig,
    | 'elongationRatio'
    | 'conjunctTightness'
    | 'pauseScale'
    | 'timbreSteadiness'
    | 'warmthDb'
    | 'presenceDb'
  >;
  labelZh: string;
  min: number;
  max: number;
  step: number;
  format: (v: number) => string;
}

const TUNER_SLIDERS: readonly SliderDef[] = [
  {
    key: 'elongationRatio',
    labelZh: '引声拉长 (引/長聲)',
    min: 1.0,
    max: 2.1,
    step: 0.05,
    format: (v) => `${v.toFixed(2)}×`,
  },
  {
    key: 'conjunctTightness',
    labelZh: '二合连读 (二合/三合)',
    min: 0.55,
    max: 1.05,
    step: 0.03,
    format: (v) => `${Math.round(v * 100)}%`,
  },
  {
    key: 'pauseScale',
    labelZh: '句逗呼吸停顿',
    min: 0.6,
    max: 1.7,
    step: 0.05,
    format: (v) => `${Math.round(v * 100)}%`,
  },
  {
    key: 'timbreSteadiness',
    labelZh: '语流表现力 / 定静度',
    min: 0.42,
    max: 0.85,
    step: 0.02,
    format: (v) => (v <= 0.56 ? `定静 ${v.toFixed(2)}` : `自然 ${v.toFixed(2)}`),
  },
  {
    key: 'warmthDb',
    labelZh: '播音胸腔暖度',
    min: -1.5,
    max: 2.8,
    step: 0.2,
    format: (v) => `${v >= 0 ? '+' : ''}${v.toFixed(1)} dB`,
  },
  {
    key: 'presenceDb',
    labelZh: '字头清透度',
    min: -1.5,
    max: 2.8,
    step: 0.2,
    format: (v) => `${v >= 0 ? '+' : ''}${v.toFixed(1)} dB`,
  },
];

export const ProgrammaticHanArticulationTuner: React.FC<ProgrammaticHanArticulationTunerProps> = ({
  preset = 'broadcast-pure',
  articulation,
  compact = false,
}) => {
  const [expanded, setExpanded] = useState(false);
  const cfg = articulation ?? DEFAULT_HAN_ARTICULATION;

  return (
    <div
      className="programmatic-articulation-tuner programmatic-han-tuner"
      style={{
        marginTop: compact ? '0.45rem' : '0.55rem',
        padding: compact ? '0.45rem 0.55rem' : '0.58rem 0.7rem',
        borderRadius: '10px',
        background: 'rgba(196, 154, 72, 0.08)',
        border: '1px solid rgba(196, 154, 72, 0.24)',
        fontSize: '0.75rem',
      }}
    >
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: '0.4rem',
          marginBottom: '0.4rem',
        }}
      >
        <span style={{ fontWeight: 700, display: 'inline-flex', alignItems: 'center', gap: '0.3rem' }}>
          <SlidersHorizontal size={12} />
          <span>古汉播音模型调校（Matcha-Vocos 播音女声）</span>
        </span>
        <button
          type="button"
          onClick={() => setExpanded((v) => !v)}
          style={{
            border: 'none',
            background: 'transparent',
            color: 'inherit',
            opacity: 0.85,
            cursor: 'pointer',
            display: 'inline-flex',
            alignItems: 'center',
            gap: '0.18rem',
            fontSize: '0.72rem',
            padding: '0.1rem 0.25rem',
          }}
        >
          <span>{expanded ? '收起微调' : '精细微调'}</span>
          {expanded ? <ChevronUp size={12} /> : <ChevronDown size={12} />}
        </button>
      </div>

      <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.32rem' }}>
        {PRESET_ORDER.map((pid) => {
          const info = HAN_ARTICULATION_PRESETS[pid];
          const active = preset === pid;
          return (
            <button
              key={pid}
              type="button"
              aria-pressed={active}
              title={info.descZh}
              onClick={() => hanSutraAudioEngine.setArticulationPreset(pid)}
              style={{
                padding: '0.22rem 0.52rem',
                borderRadius: '999px',
                fontSize: '0.71rem',
                fontWeight: active ? 700 : 500,
                cursor: 'pointer',
                border: active
                  ? '1px solid var(--accent-vermilion, #c84b31)'
                  : '1px solid rgba(160, 140, 110, 0.35)',
                background: active ? 'rgba(200, 75, 49, 0.14)' : 'transparent',
                color: 'inherit',
              }}
            >
              {info.labelZh}
            </button>
          );
        })}
      </div>

      {expanded && (
        <div
          style={{
            marginTop: '0.55rem',
            paddingTop: '0.5rem',
            borderTop: '1px dashed rgba(160, 140, 110, 0.25)',
            display: 'grid',
            gridTemplateColumns: compact ? '1fr' : 'repeat(auto-fit, minmax(175px, 1fr))',
            gap: '0.45rem 0.7rem',
          }}
        >
          {TUNER_SLIDERS.map((s) => {
            const val = cfg[s.key];
            return (
              <label
                key={s.key}
                style={{
                  display: 'flex',
                  flexDirection: 'column',
                  gap: '0.16rem',
                }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', opacity: 0.9 }}>
                  <span>{s.labelZh}</span>
                  <span style={{ fontVariantNumeric: 'tabular-nums', fontWeight: 700 }}>
                    {s.format(val)}
                  </span>
                </div>
                <input
                  type="range"
                  min={s.min}
                  max={s.max}
                  step={s.step}
                  value={val}
                  onChange={(e) =>
                    hanSutraAudioEngine.updateArticulation({
                      [s.key]: parseFloat(e.target.value),
                    })
                  }
                  style={{ width: '100%', accentColor: 'var(--accent-vermilion, #c84b31)' }}
                />
              </label>
            );
          })}

          <div
            style={{
              gridColumn: '1 / -1',
              display: 'flex',
              justifyContent: 'flex-end',
              marginTop: '0.15rem',
            }}
          >
            <button
              type="button"
              onClick={() => hanSutraAudioEngine.resetArticulation()}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: '0.25rem',
                padding: '0.2rem 0.5rem',
                borderRadius: '999px',
                border: '1px solid rgba(160, 140, 110, 0.35)',
                background: 'transparent',
                color: 'inherit',
                cursor: 'pointer',
                fontSize: '0.7rem',
                opacity: 0.85,
              }}
            >
              <RotateCcw size={11} />
              <span>恢复预设默认</span>
            </button>
          </div>
        </div>
      )}
    </div>
  );
};
