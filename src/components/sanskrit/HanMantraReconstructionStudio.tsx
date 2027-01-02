/**
 * src/components/sanskrit/HanMantraReconstructionStudio.tsx
 *
 * Interactive 6-Layer Sanskrit Phonetic Reconstruction Studio for Classical Chinese
 * Dhāraṇīs that lack a surviving Sanskrit manuscript (Option B Strict Provenance).
 *
 * Features:
 *  - Live 6-layer academic reconstruction (Siddhaṃ + IAST + Devanāgarī + 拼读 + IPA)
 *  - Interactive token-by-token philological inspector with clickable variant switching
 *    (e.g. toggling `坎` between 五轮 `haṃ` and 中古字面 `khaṃ` with instant re-render & audio!)
 *  - 48kHz Sanskrit recitation playback (`sanskritAudioEngine`) for both full mantra & single tokens
 *  - Transparent 6-layer evidence audit (Layer 1 parallel witnesses, Layer 5 sutra context cues)
 *  - Editable Classical Chinese input box for ad-hoc testing of any mantra
 */

import '../../styles/han-mantra-reconstructor.css';
import React, { useEffect, useMemo, useState } from 'react';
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
      return 'C级异读 · 可切';
  }
}

function buildScholarlyReportMarkdown(
  result: HanMantraReconstructionResult,
  sutraId?: string,
  mantraTitle?: string
): string {
  const header = [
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
  return header;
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
  corpusEntries,
  theme = 'dark',
  onOpenParallelWitness,
  onSendToCompiler,
}) => {
  const [editableZh, setEditableZh] = useState(zhText);
  const [showEditor, setShowEditor] = useState(false);
  const [showLayers, setShowLayers] = useState(true);
  const [selectedTokenId, setSelectedTokenId] = useState<string | null>(null);
  const [tokenOverrides, setTokenOverrides] = useState<Record<string, string>>({});
  const [isPlayingAudio, setIsPlayingAudio] = useState(false);
  const [copiedMode, setCopiedMode] = useState<'iast' | 'report' | null>(null);

  // Sync incoming zhText when switching mantras
  useEffect(() => {
    setEditableZh(zhText);
    setTokenOverrides({});
    setSelectedTokenId(null);
    setShowEditor(false);
  }, [zhText, open]);

  // Stop audio when closing modal
  useEffect(() => {
    if (!open && isPlayingAudio) {
      sanskritAudioEngine.stop();
      setIsPlayingAudio(false);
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
      mantraTitle,
      surroundingProseZh,
      translatorZh,
      corpusEntries,
    });
  }, [open, editableZh, sutraId, mantraTitle, surroundingProseZh, translatorZh, corpusEntries]);

  const result = useMemo(() => {
    if (!baseResult) return null;
    let cur = baseResult;
    for (const [tokId, newIast] of Object.entries(tokenOverrides)) {
      cur = applyReconstructionTokenOverride(cur, tokId, newIast);
    }
    return cur;
  }, [baseResult, tokenOverrides]);

  // Auto-select first C-ambiguous token so user immediately sees scholarly variant controls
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

  // Detect whether five-element 坎佉 quick toggle applies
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

  const handleTogglePlayFull = () => {
    if (isPlayingAudio) {
      sanskritAudioEngine.stop();
      setIsPlayingAudio(false);
      return;
    }
    if (!result.fullIast) return;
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
      });
  };

  const handlePlaySingleToken = (iast: string) => {
    if (!iast) return;
    void sanskritAudioEngine.playSingleSyllable(iast);
  };

  const handleSelectAlternative = (tokenId: string, newIast: string) => {
    if (isPlayingAudio) {
      sanskritAudioEngine.stop();
      setIsPlayingAudio(false);
    }
    setTokenOverrides((prev) => ({
      ...prev,
      [tokenId]: newIast,
    }));
  };

  const handleQuickScheme = (scheme: 'esoteric' | 'literal') => {
    if (!baseResult) return;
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
        : buildScholarlyReportMarkdown(result, sutraId, mantraTitle);
    try {
      await navigator.clipboard.writeText(content);
      setCopiedMode(mode);
      window.setTimeout(() => setCopiedMode(null), 1800);
    } catch {
      // Ignore clipboard permission errors in restricted contexts
    }
  };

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
      <div
        className={`hmr-dialog ${
          (theme === 'auto'
            ? typeof document !== 'undefined' &&
              document.documentElement.getAttribute('data-theme') !== 'dark'
            : theme === 'light')
            ? 'is-light'
            : ''
        }`}
      >
        {/* Header */}
        <div className="hmr-header">
          <div className="hmr-title-group">
            <div className="hmr-title-row">
              <h2 className="hmr-title">
                <Sparkles size={17} />
                <span>六层学术拟音校勘台</span>
              </h2>
              {(sutraId || mantraTitle) && (
                <span className="hmr-source-chip">
                  {[sutraId, mantraTitle].filter(Boolean).join(' · ')}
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
            <X size={18} />
          </button>
        </div>

        {/* Scrollable Body */}
        <div className="hmr-body">
          {/* Strict Provenance Banner */}
          <div className="hmr-provenance-banner">
            <div className="hmr-provenance-text">
              <AlertTriangle size={16} style={{ flexShrink: 0, marginTop: 2 }} />
              <span>{result.provenanceNoticeZh}</span>
            </div>
            <div className="hmr-metrics-strip">
              <span className="hmr-metric-pill">
                综合置信度 {Math.round(result.overallConfidence * 100)}%
              </span>
              {result.tierCounts.A > 0 && (
                <span className="hmr-metric-pill is-tier-a">A级证本 {result.tierCounts.A}</span>
              )}
              <span className="hmr-metric-pill is-tier-b">B级高置信 {result.tierCounts.B}</span>
              {result.tierCounts.C > 0 && (
                <span className="hmr-metric-pill is-tier-c">
                  C级异读 {result.tierCounts.C}（可点选切换）
                </span>
              )}
            </div>
          </div>

          {/* Multi-Script Live Stage */}
          <div className="hmr-stage-card">
            <div className="hmr-stage-siddham" lang="sa-Sidd">
              {result.fullSiddham || '—'}
            </div>
            <div className="hmr-stage-iast" lang="sa-Latn">
              {result.fullIast || '（未能从当前文本提取有效音译音节）'}
            </div>
            <div className="hmr-stage-secondary-grid">
              <div className="hmr-stage-field">
                <span className="hmr-stage-field-label">现代汉音拼读（拟音）</span>
                <span>{result.fullModernPhoneticZh || '—'}</span>
              </div>
              <div className="hmr-stage-field">
                <span className="hmr-stage-field-label">天城体（Devanāgarī）</span>
                <span lang="sa-Deva">{result.fullDevanagari || '—'}</span>
              </div>
              <div className="hmr-stage-field">
                <span className="hmr-stage-field-label">国际音标（IPA）</span>
                <span>{result.fullIpa ? `/${result.fullIpa}/` : '—'}</span>
              </div>
              <div className="hmr-stage-field">
                <span className="hmr-stage-field-label">古汉原典对照</span>
                <span>{result.inputZh}</span>
              </div>
            </div>

            <div className="hmr-stage-actions">
              <button
                type="button"
                className="hmr-btn hmr-btn-primary"
                onClick={handleTogglePlayFull}
                disabled={!result.fullIast}
              >
                {isPlayingAudio ? <Square size={14} /> : <Volume2 size={14} />}
                <span>{isPlayingAudio ? '停止 48kHz 梵音' : '48kHz 梵音试听'}</span>
              </button>
              <button
                type="button"
                className="hmr-btn"
                onClick={() => void handleCopy('iast')}
                disabled={!result.fullIast}
              >
                {copiedMode === 'iast' ? <Check size={14} /> : <Copy size={14} />}
                <span>{copiedMode === 'iast' ? '已复制 IAST' : '复制 IAST'}</span>
              </button>
              <button
                type="button"
                className="hmr-btn"
                onClick={() => void handleCopy('report')}
                disabled={!result.fullIast}
              >
                {copiedMode === 'report' ? <Check size={14} /> : <Copy size={14} />}
                <span>{copiedMode === 'report' ? '已复制校勘报告' : '复制校勘报告'}</span>
              </button>
              {onSendToCompiler && result.fullIast && (
                <button
                  type="button"
                  className="hmr-btn"
                  onClick={() => {
                    onSendToCompiler({
                      iast: result.fullIast,
                      zhSource: result.inputZh,
                      titleZh: mantraTitle || sutraTitleZh || '古汉咒语拟音参考',
                    });
                    onClose();
                  }}
                >
                  <Sparkles size={14} />
                  <span>送入梵音编译台</span>
                </button>
              )}
              <button
                type="button"
                className="hmr-btn"
                onClick={() => setShowEditor((v) => !v)}
              >
                <Edit3 size={14} />
                <span>{showEditor ? '收起原文编辑' : '自定义古汉试测'}</span>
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
          </div>

          {/* Interactive Token-by-Token Alignment Matrix */}
          <div className="hmr-section-header">
            <h3 className="hmr-section-title">
              <span>逐字 / 逐词对音校勘矩阵</span>
              <span style={{ opacity: 0.62, fontWeight: 500, fontSize: '0.76rem' }}>
                （点击任意音节查看依据与切换异读）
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
            {result.tokens.map((tok) => {
              const isSelected = selectedToken?.id === tok.id;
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
                  className={`hmr-token-chip ${tierClass} ${isSelected ? 'is-selected' : ''}`}
                  onClick={() => setSelectedTokenId(tok.id)}
                  aria-pressed={isSelected}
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

          {/* Selected Token Philological Inspector */}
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
                    <span style={{ opacity: 0.78, fontSize: '0.8rem', fontWeight: 500 }}>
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
                      style={{ padding: '4px 10px', fontSize: '0.74rem' }}
                      onClick={() => handlePlaySingleToken(selectedToken.iast)}
                    >
                      <Volume2 size={13} />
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
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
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
                        style={{ padding: '4px 10px', fontSize: '0.74rem' }}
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

          {/* Transparent 6-Layer Audit Pipeline */}
          <div>
            <div className="hmr-section-header" style={{ marginBottom: 8 }}>
              <h3 className="hmr-section-title">
                <Layers size={15} />
                <span>六层还原证据链透明审计</span>
              </h3>
              <button
                type="button"
                className="hmr-btn"
                style={{ padding: '4px 10px', fontSize: '0.74rem' }}
                onClick={() => setShowLayers((v) => !v)}
              >
                {showLayers ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
                <span>{showLayers ? '收起' : '展开'}</span>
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
