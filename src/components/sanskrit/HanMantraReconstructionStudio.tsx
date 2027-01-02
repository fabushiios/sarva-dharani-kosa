/**
 * src/components/sanskrit/HanMantraReconstructionStudio.tsx
 *
 * Interactive 6-Layer Sanskrit Phonetic Reconstruction Studio for Classical Chinese
 * Dhāraṇīs that lack a surviving Sanskrit manuscript (Option B Strict Provenance).
 *
 * UX Design Highlights:
 *  - Portaled to `document.body` so Scriptorium/Theater CSS containment never clips the dialog
 *  - Single-screen above-the-fold hierarchy: Header + Multi-Mantra Switcher + Slim Provenance
 *    Bar + Hero Multi-Script Stage (2×2 balanced grid) + Interactive Token Matrix + Inline
 *    Philological Inspector + Compact Collapsible 6-Layer Audit Pipeline
 *  - Live 48kHz Sanskrit recitation with 0.75x slow-follow / 1.0x normal speed toggle,
 *    per-token active speaking glow, and single-token pronunciation preview
 *  - Instant scholarly variant switching (`东密五轮仪轨 haṃ khaṃ` ↔ `中古字面直推 khaṃ kha`)
 */

import '../../styles/han-mantra-reconstructor.css';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  AlertTriangle,
  Check,
  ChevronDown,
  ChevronUp,
  Copy,
  Edit3,
  Layers,
  Sparkles,
  Square,
  Volume2,
  X,
} from 'lucide-react';
import type { DharaniEntry, DharaniVerse } from '../../types/kosaTypes';
import {
  applyReconstructionTokenOverride,
  reconstructHanMantra,
  type HanMantraReconstructionResult,
  type ReconstructedToken,
} from '../../core/sanskrit/hanMantraReconstructor';
import { sanskritAudioEngine } from '../../services/audio/sanskritAudioEngine';

export interface StudioSutraMantraOption {
  id: string;
  ordinalLabel: string;
  title: string;
  zhText: string;
  surroundingProseZh?: string;
}

export interface HanMantraReconstructionStudioProps {
  open: boolean;
  onClose: () => void;
  /** Raw Classical Chinese mantra text to reconstruct */
  zhText: string;
  /** Optional sutra ID (e.g. T19n0961) */
  sutraId?: string;
  /** Optional sutra title for header context */
  sutraTitleZh?: string;
  /** Optional mantra title (e.g. 有情決定成佛真言) */
  mantraTitle?: string;
  /** Optional translator/dynasty string (e.g. 唐 不空译) */
  translatorZh?: string;
  /** Optional surrounding Classical Chinese sutra prose for Layer 5 context cues */
  surroundingProseZh?: string;
  /** Optional list of all mantras in this sutra for instant in-modal switching */
  sutraMantras?: readonly StudioSutraMantraOption[];
  /** Optional ID of initially active mantra inside `sutraMantras` */
  activeMantraId?: string;
  /** Optional in-memory corpus entries for Layer 1 parallel witness search */
  corpusEntries?: readonly DharaniEntry[];
  /** Theme surface: 'dark' in Theater, 'auto' follows document data-theme in Scriptorium */
  theme?: 'dark' | 'light' | 'auto';
  /** Optional callback to open a Layer 1 parallel witness directly */
  onOpenParallelWitness?: (entryId: string) => void;
  /** Optional callback to send reconstructed IAST into 梵音编译台 */
  onSendToCompiler?: (payload: { iast: string; zhSource: string; titleZh: string }) => void;
}

function tierBadgeLabel(tier: ReconstructedToken['tier']): string {
  switch (tier) {
    case 'A-parallel-witness':
      return 'A级证本';
    case 'B-formula-high':
      return 'B级咒核';
    case 'B-phonology-high':
      return 'B级音系';
    case 'C-ambiguous-variant':
      return 'C级异读';
  }
}

function countIastSyllables(iast: string): number {
  const m = iast.match(/ai|au|[aāiīuūṛṝḷḹeēoō]/gi);
  return Math.max(1, m ? m.length : 1);
}

function buildScholarlyReportMarkdown(
  result: HanMantraReconstructionResult,
  sutraId?: string,
  mantraTitle?: string
): string {
  return [
    `# 无梵本古汉咒语 · 六层学术拟音校勘报告（参考拟音 / 非原典）`,
    sutraId || mantraTitle
      ? `- 出处：${[sutraId, mantraTitle].filter(Boolean).join(' · ')}`
      : null,
    `- 译师音系：${result.translatorEraLabelZh}`,
    `- 古汉原文：${result.inputZh}`,
    `- 拟音 IAST：${result.fullIast}`,
    `- 悉昙体：${result.fullSiddham}`,
    `- 天城体：${result.fullDevanagari}`,
    `- 现代拼读：${result.fullModernPhoneticZh}`,
    `- 整体置信度：${Math.round(result.overallConfidence * 100)}%（A级 ${result.tierCounts.A} / B级 ${result.tierCounts.B} / C级异读 ${result.tierCounts.C}）`,
    '',
    '## 逐词校勘与异读说明',
    ...result.tokens.map((t) => {
      const alts =
        t.alternatives.length > 0
          ? ` | 异读：${t.alternatives.map((a) => `${a.iast}（${a.labelZh}）`).join('；')}`
          : '';
      return `- **${t.zhSource}** → \`${t.iast}\`（${tierBadgeLabel(t.tier)} ${Math.round(t.confidence * 100)}%）：${t.rationaleZh}${alts}`;
    }),
    '',
    `> 注：${result.provenanceNoticeZh}`,
  ]
    .filter((line): line is string => line !== null)
    .join('\n');
}

export const HanMantraReconstructionStudio: React.FC<HanMantraReconstructionStudioProps> = ({
  open,
  onClose,
  zhText,
  sutraId,
  sutraTitleZh,
  mantraTitle,
  translatorZh,
  surroundingProseZh,
  sutraMantras,
  activeMantraId,
  corpusEntries,
  theme = 'dark',
  onOpenParallelWitness,
  onSendToCompiler,
}) => {
  const [selectedMantraId, setSelectedMantraId] = useState<string | undefined>(activeMantraId);
  const [editableZh, setEditableZh] = useState(zhText);
  const [activeTitle, setActiveTitle] = useState<string | undefined>(mantraTitle);
  const [activeProse, setActiveProse] = useState<string | undefined>(surroundingProseZh);
  const [showEditor, setShowEditor] = useState(false);
  const [showLayers, setShowLayers] = useState(false);
  const [selectedTokenId, setSelectedTokenId] = useState<string | null>(null);
  const [tokenOverrides, setTokenOverrides] = useState<Record<string, string>>({});
  const [isPlayingAudio, setIsPlayingAudio] = useState(false);
  const [playbackRate, setPlaybackRate] = useState<0.75 | 1.0>(1.0);
  const [speakingTokenIdx, setSpeakingTokenIdx] = useState<number | null>(null);
  const [copiedMode, setCopiedMode] = useState<'iast' | 'report' | null>(null);
  const prevEngineRateRef = useRef<number | null>(null);

  // Sync incoming props when opening or switching parent mantra
  useEffect(() => {
    setSelectedMantraId(activeMantraId);
    setEditableZh(zhText);
    setActiveTitle(mantraTitle);
    setActiveProse(surroundingProseZh);
    setTokenOverrides({});
    setSelectedTokenId(null);
    setShowEditor(false);
    setSpeakingTokenIdx(null);
  }, [zhText, mantraTitle, surroundingProseZh, activeMantraId, open]);

  // Stop audio and restore playback rate when closing modal
  useEffect(() => {
    if (!open && isPlayingAudio) {
      sanskritAudioEngine.stop();
      setIsPlayingAudio(false);
      setSpeakingTokenIdx(null);
      if (prevEngineRateRef.current !== null) {
        sanskritAudioEngine.setRate(prevEngineRateRef.current);
        prevEngineRateRef.current = null;
      }
    }
  }, [open, isPlayingAudio]);

  // Close on Escape
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  const baseResult = useMemo(() => {
    if (!open) return null;
    return reconstructHanMantra({
      zhText: editableZh,
      sutraId,
      mantraTitle: activeTitle,
      surroundingProseZh: activeProse,
      translatorZh,
      corpusEntries,
    });
  }, [open, editableZh, sutraId, activeTitle, activeProse, translatorZh, corpusEntries]);

  const result = useMemo(() => {
    if (!baseResult) return null;
    let cur = baseResult;
    for (const [tokId, newIast] of Object.entries(tokenOverrides)) {
      cur = applyReconstructionTokenOverride(cur, tokId, newIast);
    }
    return cur;
  }, [baseResult, tokenOverrides]);

  // Precompute cumulative syllable ranges for live speaking token highlight
  const tokenSyllableRanges = useMemo(() => {
    if (!result) return [];
    const ranges: Array<{ start: number; end: number }> = [];
    let cursor = 1;
    for (const tok of result.tokens) {
      const syls = tok.iast ? countIastSyllables(tok.iast) : 0;
      ranges.push({ start: cursor, end: cursor + Math.max(0, syls - 1) });
      cursor += syls;
    }
    return ranges;
  }, [result]);

  // Subscribe to sanskritAudioEngine live syllable index while previewing
  useEffect(() => {
    if (!isPlayingAudio || tokenSyllableRanges.length === 0) {
      setSpeakingTokenIdx(null);
      return;
    }
    const unsub = sanskritAudioEngine.subscribe((st) => {
      if (!st.isPlaying) {
        setSpeakingTokenIdx(null);
        return;
      }
      const sylIdx = st.currentSyllableIndex;
      if (sylIdx === null) return;
      const found = tokenSyllableRanges.findIndex((r) => sylIdx >= r.start && sylIdx <= r.end);
      if (found >= 0) setSpeakingTokenIdx(found);
    });
    return unsub;
  }, [isPlayingAudio, tokenSyllableRanges]);

  // Auto-select first C-ambiguous token so scholarly variant controls are immediately visible
  const selectedToken = useMemo(() => {
    if (!result || result.tokens.length === 0) return null;
    if (selectedTokenId) {
      const found = result.tokens.find((t) => t.id === selectedTokenId);
      if (found) return found;
    }
    return (
      result.tokens.find((t) => t.tier === 'C-ambiguous-variant') ||
      result.tokens.find((t) => t.alternatives.length > 0) ||
      result.tokens[0]
    );
  }, [result, selectedTokenId]);

  const hasFiveElementKanQie = useMemo(() => {
    if (!baseResult) return false;
    const kan = baseResult.tokens.find((t) => t.zhSource === '坎');
    const qie = baseResult.tokens.find((t) => t.zhSource === '佉');
    return Boolean(kan && qie);
  }, [baseResult]);

  const isLiteralKanQieMode = useMemo(() => {
    if (!result || !hasFiveElementKanQie) return false;
    const kan = result.tokens.find((t) => t.zhSource === '坎');
    const qie = result.tokens.find((t) => t.zhSource === '佉');
    return kan?.iast === 'khaṃ' && qie?.iast === 'kha';
  }, [result, hasFiveElementKanQie]);

  if (!open || !result) return null;

  const stopPreviewPlayback = () => {
    sanskritAudioEngine.stop();
    setIsPlayingAudio(false);
    setSpeakingTokenIdx(null);
    if (prevEngineRateRef.current !== null) {
      sanskritAudioEngine.setRate(prevEngineRateRef.current);
      prevEngineRateRef.current = null;
    }
  };

  const handleTogglePlayFull = () => {
    if (isPlayingAudio) {
      stopPreviewPlayback();
      return;
    }
    if (!result.fullIast) return;
    const curState = sanskritAudioEngine.getState();
    prevEngineRateRef.current = curState.rate;
    sanskritAudioEngine.setRate(playbackRate);
    const synthVerse: DharaniVerse = {
      id: `hmr-live-${Date.now()}`,
      index: 1,
      iast: result.fullIast,
      classicalTranslitZh: result.inputZh,
      modernPhoneticZh: result.fullModernPhoneticZh,
      meaningZh: '',
      meaningEn: '',
      words: [],
    };
    setIsPlayingAudio(true);
    void sanskritAudioEngine
      .playVerses([synthVerse], 0, true, { entryId: 'hmr-reconstruction-preview' })
      .finally(() => {
        setIsPlayingAudio(false);
        setSpeakingTokenIdx(null);
        if (prevEngineRateRef.current !== null) {
          sanskritAudioEngine.setRate(prevEngineRateRef.current);
          prevEngineRateRef.current = null;
        }
      });
  };

  const handleSwitchSutraMantra = (opt: StudioSutraMantraOption) => {
    if (isPlayingAudio) stopPreviewPlayback();
    setSelectedMantraId(opt.id);
    setEditableZh(opt.zhText);
    setActiveTitle(opt.title);
    setActiveProse(opt.surroundingProseZh);
    setTokenOverrides({});
    setSelectedTokenId(null);
  };

  const handlePlaySingleToken = (iast: string) => {
    if (!iast) return;
    void sanskritAudioEngine.playSingleSyllable(iast);
  };

  const handleSelectAlternative = (tokenId: string, newIast: string) => {
    if (isPlayingAudio) stopPreviewPlayback();
    setTokenOverrides((prev) => ({
      ...prev,
      [tokenId]: newIast,
    }));
  };

  const handleQuickScheme = (scheme: 'esoteric' | 'literal') => {
    if (!baseResult) return;
    if (isPlayingAudio) stopPreviewPlayback();
    const kan = baseResult.tokens.find((t) => t.zhSource === '坎');
    const qie = baseResult.tokens.find((t) => t.zhSource === '佉');
    if (!kan || !qie) return;
    if (scheme === 'esoteric') {
      setTokenOverrides((prev) => {
        const next = { ...prev };
        delete next[kan.id];
        delete next[qie.id];
        return next;
      });
    } else {
      setTokenOverrides((prev) => ({
        ...prev,
        [kan.id]: 'khaṃ',
        [qie.id]: 'kha',
      }));
    }
  };

  const handleCopy = async (mode: 'iast' | 'report') => {
    const content =
      mode === 'iast'
        ? result.fullIast
        : buildScholarlyReportMarkdown(result, sutraId, activeTitle);
    try {
      await navigator.clipboard.writeText(content);
      setCopiedMode(mode);
      window.setTimeout(() => setCopiedMode(null), 1800);
    } catch {
      // Ignore clipboard permission errors in restricted contexts
    }
  };

  const isLightSurface =
    theme === 'auto'
      ? typeof document !== 'undefined' &&
        document.documentElement.getAttribute('data-theme') !== 'dark'
      : theme === 'light';

  const modalContent = (
    <div
      className="hmr-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="无梵本古汉咒语六层学术拟音校勘台"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className={`hmr-dialog ${isLightSurface ? 'is-light' : ''}`}>
        {/* 1. Compact Header */}
        <div className="hmr-header">
          <div className="hmr-title-group">
            <div className="hmr-title-row">
              <h2 className="hmr-title">
                <Sparkles size={16} />
                <span>六层学术拟音校勘台</span>
              </h2>
              {(sutraId || activeTitle) && (
                <span className="hmr-source-chip">
                  {[sutraId, activeTitle].filter(Boolean).join(' · ')}
                </span>
              )}
            </div>
            <p className="hmr-subtitle">
              {[sutraTitleZh, result.translatorEraLabelZh].filter(Boolean).join(' · ')}
            </p>
          </div>
          <button
            type="button"
            className="hmr-close-btn"
            onClick={onClose}
            aria-label="关闭拟音校勘台"
          >
            <X size={17} />
          </button>
        </div>

        {/* 2. Optional In-Modal Multi-Mantra Switcher (zero modal close needed!) */}
        {sutraMantras && sutraMantras.length > 1 && (
          <div className="hmr-mantra-switcher" role="tablist" aria-label="切换本经其他咒语">
            <span className="hmr-mantra-switcher-label">本经共 {sutraMantras.length} 咒：</span>
            {sutraMantras.map((opt) => {
              const isAct =
                selectedMantraId === opt.id ||
                (!selectedMantraId && opt.zhText.trim() === editableZh.trim());
              return (
                <button
                  key={opt.id}
                  type="button"
                  role="tab"
                  aria-selected={isAct}
                  className={`hmr-mantra-tab ${isAct ? 'is-active' : ''}`}
                  onClick={() => handleSwitchSutraMantra(opt)}
                >
                  <span>{opt.ordinalLabel}</span>
                  <span>{opt.title}</span>
                </button>
              );
            })}
          </div>
        )}

        {/* 3. Main Scrollable Canvas (ergonomically tuned to fit all key tools above the fold) */}
        <div className="hmr-body">
          {/* Slim Single-Row Provenance + Confidence Strip */}
          <div className="hmr-provenance-banner">
            <div className="hmr-provenance-text">
              <AlertTriangle size={14} style={{ flexShrink: 0 }} />
              <span>
                {result.parallelWitnesses.length > 0
                  ? '已关联平行证本参照 · 以下为学术拟音参考（非原典）'
                  : '无传世梵本 · 六层历史音系拟音参考（非原典），标黄处可点击切换异读'}
              </span>
            </div>
            <div className="hmr-metrics-strip">
              <span className="hmr-metric-pill">
                置信度 {Math.round(result.overallConfidence * 100)}%
              </span>
              {result.tierCounts.A > 0 && (
                <span className="hmr-metric-pill is-tier-a">A级证本 {result.tierCounts.A}</span>
              )}
              <span className="hmr-metric-pill is-tier-b">B级高置信 {result.tierCounts.B}</span>
              {result.tierCounts.C > 0 && (
                <span className="hmr-metric-pill is-tier-c">
                  C级异读 {result.tierCounts.C}
                </span>
              )}
            </div>
          </div>

          {/* Hero Multi-Script Live Stage */}
          <div className="hmr-stage-card">
            <div className="hmr-stage-siddham" lang="sa-Sidd">
              {result.fullSiddham || '—'}
            </div>
            <div className="hmr-stage-iast" lang="sa-Latn">
              {result.fullIast || '（未能从当前文本提取有效音译音节）'}
            </div>

            <div className="hmr-stage-actions">
              <button
                type="button"
                className="hmr-btn hmr-btn-primary"
                onClick={handleTogglePlayFull}
                disabled={!result.fullIast}
              >
                {isPlayingAudio ? <Square size={13} /> : <Volume2 size={13} />}
                <span>{isPlayingAudio ? '停止 48kHz 梵音' : '48kHz 梵音试听'}</span>
              </button>

              <div className="hmr-speed-group" role="group" aria-label="试听语速">
                {([0.75, 1.0] as const).map((rate) => (
                  <button
                    key={rate}
                    type="button"
                    className={`hmr-speed-btn ${playbackRate === rate ? 'is-active' : ''}`}
                    onClick={() => {
                      setPlaybackRate(rate);
                      if (isPlayingAudio) sanskritAudioEngine.setRate(rate);
                    }}
                    title={rate === 0.75 ? '0.75x 慢速清晰跟读' : '1.0x 标准语速'}
                  >
                    {rate === 0.75 ? '0.75x 慢读' : '1.0x 原速'}
                  </button>
                ))}
              </div>

              <button
                type="button"
                className="hmr-btn"
                onClick={() => void handleCopy('iast')}
                disabled={!result.fullIast}
              >
                {copiedMode === 'iast' ? <Check size={13} /> : <Copy size={13} />}
                <span>{copiedMode === 'iast' ? '已复制 IAST' : '复制 IAST'}</span>
              </button>
              <button
                type="button"
                className="hmr-btn"
                onClick={() => void handleCopy('report')}
                disabled={!result.fullIast}
              >
                {copiedMode === 'report' ? <Check size={13} /> : <Copy size={13} />}
                <span>{copiedMode === 'report' ? '已复制报告' : '校勘报告'}</span>
              </button>
              {onSendToCompiler && result.fullIast && (
                <button
                  type="button"
                  className="hmr-btn"
                  onClick={() => {
                    onSendToCompiler({
                      iast: result.fullIast,
                      zhSource: result.inputZh,
                      titleZh: activeTitle || sutraTitleZh || '古汉咒语拟音参考',
                    });
                    onClose();
                  }}
                >
                  <Sparkles size={13} />
                  <span>送入编译台</span>
                </button>
              )}
              <button
                type="button"
                className="hmr-btn"
                onClick={() => setShowEditor((v) => !v)}
              >
                <Edit3 size={13} />
                <span>{showEditor ? '收起试测' : '自定义试测'}</span>
              </button>
            </div>

            {showEditor && (
              <div className="hmr-custom-editor">
                <textarea
                  className="hmr-custom-textarea"
                  value={editableZh}
                  onChange={(e) => {
                    setEditableZh(e.target.value);
                    setTokenOverrides({});
                  }}
                  placeholder="粘贴任意古汉音译咒语（支持带二合/三合/引音注），实时进行六层梵音拟音校勘…"
                />
              </div>
            )}

            {/* Balanced 2x2 Script Metadata Grid */}
            <div className="hmr-stage-secondary-grid">
              <div className="hmr-stage-field">
                <span className="hmr-stage-field-label">现代汉音拼读（拟音）</span>
                <span className="hmr-stage-field-value">{result.fullModernPhoneticZh || '—'}</span>
              </div>
              <div className="hmr-stage-field">
                <span className="hmr-stage-field-label">天城体（Devanāgarī）</span>
                <span className="hmr-stage-field-value" lang="sa-Deva">
                  {result.fullDevanagari || '—'}
                </span>
              </div>
              <div className="hmr-stage-field">
                <span className="hmr-stage-field-label">古汉原典对照</span>
                <span className="hmr-stage-field-value">{result.inputZh}</span>
              </div>
              <div className="hmr-stage-field">
                <span className="hmr-stage-field-label">国际音标（IPA）</span>
                <span className="hmr-stage-field-value">
                  {result.fullIpa ? `/${result.fullIpa}/` : '—'}
                </span>
              </div>
            </div>
          </div>

          {/* Above-the-Fold Interactive Token-by-Token Alignment Matrix */}
          <div className="hmr-section-header">
            <h3 className="hmr-section-title">
              <span>逐字 / 逐词对音校勘矩阵</span>
              <span style={{ opacity: 0.58, fontWeight: 500, fontSize: '0.73rem' }}>
                （点击查看依据与异读 · 双击单音试听）
              </span>
            </h3>
            {hasFiveElementKanQie && (
              <div className="hmr-preset-toggle">
                <button
                  type="button"
                  className={`hmr-preset-btn ${!isLiteralKanQieMode ? 'is-active' : ''}`}
                  onClick={() => handleQuickScheme('esoteric')}
                >
                  东密五轮仪轨（haṃ khaṃ）
                </button>
                <button
                  type="button"
                  className={`hmr-preset-btn ${isLiteralKanQieMode ? 'is-active' : ''}`}
                  onClick={() => handleQuickScheme('literal')}
                >
                  中古字面直推（khaṃ kha）
                </button>
              </div>
            )}
          </div>

          <div className="hmr-token-grid">
            {result.tokens.map((tok, idx) => {
              const isSelected = selectedToken?.id === tok.id;
              const isSpeaking = speakingTokenIdx === idx;
              const tierClass =
                tok.tier === 'A-parallel-witness'
                  ? 'is-tier-a'
                  : tok.tier === 'C-ambiguous-variant'
                    ? 'is-tier-c'
                    : 'is-tier-b';
              return (
                <button
                  key={tok.id}
                  type="button"
                  className={`hmr-token-chip ${tierClass} ${isSelected ? 'is-selected' : ''} ${
                    isSpeaking ? 'is-speaking' : ''
                  }`}
                  onClick={() => setSelectedTokenId(tok.id)}
                  onDoubleClick={() => handlePlaySingleToken(tok.iast)}
                  aria-pressed={isSelected}
                  title={`点击查看「${tok.zhSource}」校勘依据；双击试听 ${tok.iast}`}
                >
                  <span className="hmr-token-zh">
                    {tok.zhSource}
                    {tok.inlineNotes.length > 0 ? `(${tok.inlineNotes.join('')})` : ''}
                  </span>
                  <span className="hmr-token-siddham" lang="sa-Sidd">
                    {tok.siddham || '·'}
                  </span>
                  <span className="hmr-token-iast" lang="sa-Latn">
                    {tok.iast || '未映射'}
                  </span>
                  <span className={`hmr-token-badge ${tierClass}`}>
                    {tok.tier === 'C-ambiguous-variant'
                      ? `异读 ${Math.round(tok.confidence * 100)}%`
                      : `${Math.round(tok.confidence * 100)}%`}
                  </span>
                </button>
              );
            })}
          </div>

          {/* Inline Selected Token Philological Inspector */}
          {selectedToken && (
            <div className="hmr-inspector-card">
              <div className="hmr-inspector-top">
                <div className="hmr-inspector-head">
                  <span>
                    「{selectedToken.zhSource}」 → {selectedToken.iast || '未映射'}
                  </span>
                  {selectedToken.siddham && (
                    <span className="hmr-token-siddham" lang="sa-Sidd">
                      {selectedToken.siddham}
                    </span>
                  )}
                  {selectedToken.glossZh && (
                    <span style={{ opacity: 0.76, fontSize: '0.77rem', fontWeight: 500 }}>
                      · {selectedToken.glossZh}
                    </span>
                  )}
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                  <span className="hmr-metric-pill">
                    第 {selectedToken.primaryLayer} 层 · {tierBadgeLabel(selectedToken.tier)}（
                    {Math.round(selectedToken.confidence * 100)}%）
                  </span>
                  {selectedToken.iast && (
                    <button
                      type="button"
                      className="hmr-btn"
                      style={{ padding: '3px 9px', fontSize: '0.72rem' }}
                      onClick={() => handlePlaySingleToken(selectedToken.iast)}
                    >
                      <Volume2 size={12} />
                      <span>单音试听</span>
                    </button>
                  )}
                </div>
              </div>
              <p className="hmr-inspector-rationale">{selectedToken.rationaleZh}</p>

              {selectedToken.alternatives.length > 0 && (
                <div className="hmr-alt-list">
                  {selectedToken.alternatives.map((alt) => (
                    <button
                      key={alt.iast}
                      type="button"
                      className="hmr-alt-btn"
                      onClick={() => handleSelectAlternative(selectedToken.id, alt.iast)}
                    >
                      <div className="hmr-alt-main">
                        <span className="hmr-alt-label">
                          备选异读：{alt.iast} · {alt.labelZh}
                        </span>
                        <span className="hmr-alt-desc">{alt.rationaleZh}</span>
                      </div>
                      <span className="hmr-alt-action">点击切换</span>
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* Layer 1 Parallel Witnesses (when discovered) */}
          {result.parallelWitnesses.length > 0 && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              <h3 className="hmr-section-title">第 1 层 · 全站权威库平行证本对照</h3>
              {result.parallelWitnesses.map((w) => (
                <div key={w.entryId} className="hmr-witness-card">
                  <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
                    <strong>
                      {w.titleZh}（{w.databaseBadgeZh}）
                    </strong>
                    <span>相似度 {Math.round(w.similarity * 100)}%</span>
                  </div>
                  <div style={{ fontFamily: 'Georgia, serif' }}>{w.matchedIast}</div>
                  {onOpenParallelWitness && (
                    <div>
                      <button
                        type="button"
                        className="hmr-btn"
                        style={{ padding: '3px 9px', fontSize: '0.72rem' }}
                        onClick={() => {
                          onOpenParallelWitness(w.entryId);
                          onClose();
                        }}
                      >
                        跳转查看权威证本原典 →
                      </button>
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}

          {/* Compact 1-Row Collapsible 6-Layer Audit Pipeline */}
          <div>
            <div className="hmr-pipeline-bar">
              <div className="hmr-pipeline-pills">
                <span
                  style={{
                    fontSize: '0.74rem',
                    fontWeight: 700,
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 4,
                    marginRight: 3,
                  }}
                >
                  <Layers size={13} />
                  <span>六层证据链</span>
                </span>
                {result.activeLayers.map((l) => (
                  <span
                    key={l.layer}
                    className={`hmr-pipeline-pill ${l.active ? 'is-active' : ''}`}
                    title={l.summaryZh}
                  >
                    L{l.layer} {l.nameZh.replace(/与.*|检索|标注|约束/, '')}
                    {l.active ? ' ✓' : ''}
                  </span>
                ))}
              </div>
              <button
                type="button"
                className="hmr-btn"
                style={{ padding: '3px 9px', fontSize: '0.71rem' }}
                onClick={() => setShowLayers((v) => !v)}
              >
                {showLayers ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
                <span>{showLayers ? '收起详情' : '展开证据链'}</span>
              </button>
            </div>
            {showLayers && (
              <div className="hmr-layers-grid">
                {result.activeLayers.map((l) => (
                  <div key={l.layer} className={`hmr-layer-card ${l.active ? 'is-active' : ''}`}>
                    <div className="hmr-layer-head">
                      <span className="hmr-layer-num">第 {l.layer} 层</span>
                      <span>{l.nameZh}</span>
                    </div>
                    <div style={{ opacity: 0.84 }}>{l.summaryZh}</div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );

  if (typeof document !== 'undefined' && document.body) {
    return createPortal(modalContent, document.body);
  }
  return modalContent;
};
