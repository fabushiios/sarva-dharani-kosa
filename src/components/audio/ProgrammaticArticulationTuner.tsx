/**
 * src/components/audio/ProgrammaticArticulationTuner.tsx
 *
 * Compact, scholarly real-time pronunciation tuning panel for the Zero-Download
 * Programmatic Sanskrit Synthesizer (`programmatic-sanskrit-*`).
 *
 * Lets practitioners and scholars switch between canonical Śikṣā presets or directly
 * tune individual phonetic dimensions (Laghu:Guru 1:2 ratio, retroflexion, voiceless/voiced
 * aspiration, Visarga echo, Anusvāra resonance, sibilant separation, word-final short `a`,
 * and `jñ` reading) with instant zero-retraining audition.
 */

import React, { useState } from 'react';
import { SlidersHorizontal, RotateCcw, Volume2, ChevronDown, ChevronUp } from 'lucide-react';
import {
  ARTICULATION_PRESETS,
  DEFAULT_SANSKRIT_ARTICULATION,
  type ProgrammaticArticulationPresetId,
  type SanskritArticulationConfig,
} from '../../core/sanskrit/sanskritPhoneticBlueprint';
import { sanskritAudioEngine } from '../../services/audio/sanskritAudioEngine';

export interface ProgrammaticArticulationTunerProps {
  preset?: ProgrammaticArticulationPresetId;
  articulation?: SanskritArticulationConfig;
  compact?: boolean;
}

const PRESET_ORDER: readonly ProgrammaticArticulationPresetId[] = [
  'classical-siksha',
  'teaching-hyperclear',
  'vedic-solemn',
];

interface SliderDef {
  key: keyof Pick<
    SanskritArticulationConfig,
    | 'vowelLengthRatio'
    | 'retroflexDepth'
    | 'aspirationStrength'
    | 'breathyStrength'
    | 'visargaEcho'
    | 'anusvaraResonance'
    | 'sibilantClarity'
    | 'inherentAClarity'
  >;
  labelZh: string;
  min: number;
  max: number;
  step: number;
  format: (v: number) => string;
}

const TUNER_SLIDERS: readonly SliderDef[] = [
  {
    key: 'vowelLengthRatio',
    labelZh: '长短拍比 (重:轻)',
    min: 1.5,
    max: 2.5,
    step: 0.05,
    format: (v) => `1:${v.toFixed(2)}`,
  },
  {
    key: 'retroflexDepth',
    labelZh: '卷舌顶音 (ṭ/ḍ/ṇ/ṣ)',
    min: 0.6,
    max: 1.55,
    step: 0.05,
    format: (v) => `${Math.round(v * 100)}%`,
  },
  {
    key: 'aspirationStrength',
    labelZh: '清送气 (kh/th/ph)',
    min: 0.6,
    max: 1.55,
    step: 0.05,
    format: (v) => `${Math.round(v * 100)}%`,
  },
  {
    key: 'breathyStrength',
    labelZh: '浊送气 (bh/dh/gh)',
    min: 0.6,
    max: 1.55,
    step: 0.05,
    format: (v) => `${Math.round(v * 100)}%`,
  },
  {
    key: 'visargaEcho',
    labelZh: '止韵回声 (ḥ)',
    min: 0.0,
    max: 1.15,
    step: 0.05,
    format: (v) => (v < 0.08 ? '纯清气' : `${Math.round(v * 100)}%`),
  },
  {
    key: 'anusvaraResonance',
    labelZh: '随韵鼻鸣 (ṃ/oṃ)',
    min: 0.6,
    max: 1.55,
    step: 0.05,
    format: (v) => `${Math.round(v * 100)}%`,
  },
  {
    key: 'sibilantClarity',
    labelZh: '三嘶音区分 (ś/ṣ/s)',
    min: 0.6,
    max: 1.5,
    step: 0.05,
    format: (v) => `${Math.round(v * 100)}%`,
  },
  {
    key: 'inherentAClarity',
    labelZh: '词尾短 a 饱满度',
    min: 0.7,
    max: 1.35,
    step: 0.05,
    format: (v) => `${Math.round(v * 100)}%`,
  },
];

export const ProgrammaticArticulationTuner: React.FC<ProgrammaticArticulationTunerProps> = ({
  preset = 'classical-siksha',
  articulation,
  compact = false,
}) => {
  const [expanded, setExpanded] = useState(false);
  const cfg = articulation ?? DEFAULT_SANSKRIT_ARTICULATION;

  return (
    <div
      className="programmatic-articulation-tuner"
      style={{
        marginTop: compact ? '0.45rem' : '0.6rem',
        padding: compact ? '0.45rem 0.55rem' : '0.6rem 0.7rem',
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
          <span>程序梵音标准调校（零下载实时生效）</span>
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
          const info = ARTICULATION_PRESETS[pid];
          const active = preset === pid;
          return (
            <button
              key={pid}
              type="button"
              aria-pressed={active}
              title={info.descZh}
              onClick={() => sanskritAudioEngine.setArticulationPreset(pid)}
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
                    sanskritAudioEngine.updateArticulation({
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
              alignItems: 'center',
              justifyContent: 'space-between',
              flexWrap: 'wrap',
              gap: '0.4rem',
              marginTop: '0.2rem',
            }}
          >
            <div style={{ display: 'inline-flex', alignItems: 'center', gap: '0.35rem' }}>
              <span style={{ opacity: 0.85 }}>jñ 读法：</span>
              <button
                type="button"
                onClick={() =>
                  sanskritAudioEngine.updateArticulation({
                    jnaStyle:
                      cfg.jnaStyle === 'classical-palatal' ? 'traditional-gy' : 'classical-palatal',
                  })
                }
                style={{
                  padding: '0.16rem 0.45rem',
                  borderRadius: '6px',
                  fontSize: '0.71rem',
                  cursor: 'pointer',
                  border: '1px solid rgba(160, 140, 110, 0.35)',
                  background: 'transparent',
                  color: 'inherit',
                }}
              >
                {cfg.jnaStyle === 'classical-palatal' ? '古典颚音 [ɟɲ]' : '传统连音 [ɡj]'}
              </button>
            </div>

            <div style={{ display: 'inline-flex', alignItems: 'center', gap: '0.35rem' }}>
              <button
                type="button"
                onClick={() =>
                  void sanskritAudioEngine.playSingleSyllable('oṃ maṇi padme hūṃ namaḥ')
                }
                style={{
                  padding: '0.2rem 0.5rem',
                  borderRadius: '6px',
                  fontSize: '0.71rem',
                  fontWeight: 600,
                  cursor: 'pointer',
                  border: '1px solid var(--accent-vermilion, #c84b31)',
                  background: 'rgba(200, 75, 49, 0.12)',
                  color: 'inherit',
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '0.22rem',
                }}
                title="即时试听当前微调后的程序化梵音效果"
              >
                <Volume2 size={11} />
                <span>试听校音</span>
              </button>
              <button
                type="button"
                onClick={() => sanskritAudioEngine.resetArticulation()}
                style={{
                  padding: '0.2rem 0.45rem',
                  borderRadius: '6px',
                  fontSize: '0.71rem',
                  cursor: 'pointer',
                  border: '1px solid rgba(160, 140, 110, 0.35)',
                  background: 'transparent',
                  color: 'inherit',
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '0.2rem',
                }}
              >
                <RotateCcw size={11} />
                <span>重置</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
