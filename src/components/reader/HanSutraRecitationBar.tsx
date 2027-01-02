/**
 * src/components/reader/HanSutraRecitationBar.tsx
 *
 * Shared Classical Chinese Buddhist Sutra Neural Recitation UI & Ruby Annotation System
 * used identically in `InlineOriginalTextPanel` (Main Reader + Fullscreen Original Modal)
 * and `CanonLibrary` (Full CBETA Canon Modal).
 *
 * Provides:
 *  - `HanSutraRecitationToolbarTrigger`: compact toolbar controls (`正音朗读` + `佛经注音` 3-mode toggle)
 *  - `HanSutraRecitationBar`: sticky studio control strip with real-time synchronized `<ruby>` clause
 *    readout, Buddhist审音 calibration chips, first-time ONNX download progress bar + instant-speech
 *    switch, voice/acoustics/speed controls, paragraph stepping, loop, auto-scroll, and WAV export
 *  - `HanRubyParagraphText`: scholarly `<ruby>` inline pinyin renderer (`overrides` = highlight Buddhist
 *    审音 & rare chars only; `all` = annotate every Han character)
 *  - `useHanSutraRecitation`: shared React hook handling engine subscription, Unihan hydration,
 *    auto-scroll sync, and paragraph start triggers
 */

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Volume2,
  Square,
  SkipBack,
  SkipForward,
  Repeat,
  Navigation,
  Download,
  Loader2,
  BookOpenCheck,
  Sparkles,
  Zap,
  X,
  FileDown,
  FileText,
  Printer,
  ChevronDown,
} from 'lucide-react';
import {
  analyzeBuddhistChineseG2p,
  ensureUnihanPinyinLoaded,
  isUnihanPinyinLoaded,
  type HanSyllableToken,
} from '../../core/chinese/buddhistG2p';
import type { LacunaDisplayMode } from '../../core/chinese/cbetaOriginalDisplay';
import { renderLacunaDecoratedSegment } from './OriginalLacunaText';
import {
  HAN_ARTICULATION_PRESETS,
  type HanArticulationPresetId,
} from '../../core/chinese/hanPhoneticBlueprint';
import { hasCachedProgrammaticHanModel } from '../../services/audio/programmaticHanClient';
import {
  hanSutraAudioEngine,
  isProgrammaticHanMode,
  type HanSutraAudioMode,
  type HanSutraParagraphInput,
  type HanSutraPlaybackState,
} from '../../services/audio/hanSutraAudioEngine';
import { ProgrammaticHanArticulationTuner } from '../audio/ProgrammaticHanArticulationTuner';
import {
  useHanActiveChar,
  useHanPlaybackCoarseMeta,
} from '../audio/useHanPlaybackSelector';

export type HanRubyMode = 'off' | 'overrides' | 'all';

const RUBY_MODE_STORAGE_KEY = 'sarva_han_ruby_mode';

function loadSavedRubyMode(): HanRubyMode {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return 'off';
    const raw = window.localStorage.getItem(RUBY_MODE_STORAGE_KEY);
    if (raw === 'overrides' || raw === 'all' || raw === 'off') return raw;
  } catch {
    // ignore
  }
  return 'off';
}

function saveRubyMode(mode: HanRubyMode): void {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      window.localStorage.setItem(RUBY_MODE_STORAGE_KEY, mode);
    }
  } catch {
    // ignore
  }
}

export interface UseHanSutraRecitationParams {
  scriptureId: string;
  scriptureTitle: string;
  paragraphs: ReadonlyArray<HanSutraParagraphInput>;
  enabled: boolean;
  scrollContainerRef?: React.RefObject<HTMLElement | null>;
  paraAttrName?: 'data-orig-para' | 'data-para-idx';
}

export function useHanSutraRecitation({
  scriptureId,
  scriptureTitle,
  paragraphs,
  enabled,
  scrollContainerRef,
  paraAttrName = 'data-orig-para',
}: UseHanSutraRecitationParams) {
  const playback = useHanPlaybackCoarseMeta();
  const [rubyMode, setRubyModeState] = useState<HanRubyMode>(() => loadSavedRubyMode());
  const [unihanReady, setUnihanReady] = useState<boolean>(() => isUnihanPinyinLoaded());
  const [barVisible, setBarVisible] = useState<boolean>(false);
  const [modelCached, setModelCached] = useState<boolean>(false);

  const isThisScriptureActive = playback.scriptureId === scriptureId;
  const isPlayingThis = isThisScriptureActive && playback.isPlaying;
  const activeParaIndex = isThisScriptureActive ? playback.activeParaIndex : null;

  useEffect(() => {
    if (!enabled) return;
    let alive = true;
    void hasCachedProgrammaticHanModel().then((cached) => {
      if (alive) setModelCached(cached);
    });
    return () => {
      alive = false;
    };
  }, [enabled, playback.modelProgress.status]);

  // Hydrate full 44,692-char Unihan table whenever Ruby annotations are turned on
  useEffect(() => {
    if (rubyMode === 'off' || unihanReady) return;
    let alive = true;
    void ensureUnihanPinyinLoaded().then(() => {
      if (alive) setUnihanReady(true);
    });
    return () => {
      alive = false;
    };
  }, [rubyMode, unihanReady]);

  // Auto-scroll active recited paragraph smoothly into view
  useEffect(() => {
    if (!isPlayingThis || !playback.autoScroll || activeParaIndex === null) return;
    const root = scrollContainerRef?.current;
    if (!root || typeof root.querySelector !== 'function') return;
    const el = root.querySelector(`[${paraAttrName}="${activeParaIndex}"]`);
    if (el && typeof el.scrollIntoView === 'function') {
      try {
        el.scrollIntoView({ behavior: 'smooth', block: 'center' });
      } catch {
        // ignore in jsdom
      }
    }
  }, [isPlayingThis, playback.autoScroll, activeParaIndex, scrollContainerRef, paraAttrName]);

  const setRubyMode = useCallback((next: HanRubyMode) => {
    setRubyModeState(next);
    saveRubyMode(next);
  }, []);

  const cycleRubyMode = useCallback(() => {
    setRubyModeState((prev) => {
      const next: HanRubyMode =
        prev === 'off' ? 'overrides' : prev === 'overrides' ? 'all' : 'off';
      saveRubyMode(next);
      return next;
    });
  }, []);

  const startReciting = useCallback(
    async (startParaIndex?: number) => {
      if (!enabled || paragraphs.length === 0) return;
      setBarVisible(true);
      await hanSutraAudioEngine.playScripture({
        scriptureId,
        scriptureTitle,
        paragraphs,
        startParaIndex,
      });
    },
    [enabled, paragraphs, scriptureId, scriptureTitle]
  );

  const togglePlay = useCallback(() => {
    if (isPlayingThis) {
      hanSutraAudioEngine.stop();
    } else {
      const resumePara =
        isThisScriptureActive && playback.activeParaIndex !== null
          ? playback.activeParaIndex
          : undefined;
      void startReciting(resumePara);
    }
  }, [isPlayingThis, isThisScriptureActive, playback.activeParaIndex, startReciting]);

  const closeBar = useCallback(() => {
    if (isPlayingThis) {
      hanSutraAudioEngine.stop();
    }
    setBarVisible(false);
  }, [isPlayingThis]);

  return {
    playback,
    isThisScriptureActive,
    isPlayingThis,
    activeParaIndex,
    rubyMode,
    unihanReady,
    setRubyMode,
    cycleRubyMode,
    barVisible: barVisible || isPlayingThis,
    modelCached,
    startReciting,
    togglePlay,
    closeBar,
  };
}

// ============================================================================
// Toolbar Trigger Buttons (placed cleanly beside ScriptureLanguageSwitcher)
// ============================================================================

export interface HanChantingBookExportMeta {
  title: string;
  subtitle?: string;
  provenanceBadge?: string;
  paragraphs: ReadonlyArray<HanSutraParagraphInput>;
  qrUrl?: string;
}

export interface HanSutraRecitationToolbarTriggerProps {
  isPlaying: boolean;
  isLoading: boolean;
  rubyMode: HanRubyMode;
  modelCached?: boolean;
  onTogglePlay: () => void;
  onCycleRubyMode: () => void;
  exportBookMeta?: HanChantingBookExportMeta;
}

export const HanSutraRecitationToolbarTrigger: React.FC<HanSutraRecitationToolbarTriggerProps> =
  React.memo(
    ({
      isPlaying,
      isLoading,
      rubyMode,
      modelCached,
      onTogglePlay,
      onCycleRubyMode,
      exportBookMeta,
    }) => {
      const rubyLabel =
        rubyMode === 'off' ? '佛经注音' : rubyMode === 'overrides' ? '难字审音' : '全字注音';

      const [menuOpen, setMenuOpen] = useState(false);
      const [bookRubyMode, setBookRubyMode] = useState<HanRubyMode>('all');
      const [exportState, setExportState] = useState<{
        kind: 'pdf' | 'docx' | 'print';
        done: number;
        total: number;
      } | null>(null);
      const [exportToast, setExportToast] = useState<string | null>(null);
      const menuRef = useRef<HTMLDivElement | null>(null);
      const abortRef = useRef<AbortController | null>(null);
      const mountedRef = useRef(true);

      useEffect(() => {
        mountedRef.current = true;
        return () => {
          mountedRef.current = false;
          if (abortRef.current) {
            abortRef.current.abort();
            abortRef.current = null;
          }
        };
      }, []);

      useEffect(() => {
        if (!menuOpen) return;
        const onDocClick = (e: MouseEvent) => {
          if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
            setMenuOpen(false);
          }
        };
        const onKey = (e: KeyboardEvent) => {
          if (e.key === 'Escape') setMenuOpen(false);
        };
        document.addEventListener('mousedown', onDocClick);
        window.addEventListener('keydown', onKey);
        return () => {
          document.removeEventListener('mousedown', onDocClick);
          window.removeEventListener('keydown', onKey);
        };
      }, [menuOpen]);

      const canExportBook = Boolean(exportBookMeta && exportBookMeta.paragraphs.length > 0);

      const buildReaderBookDoc = useCallback(async () => {
        if (!exportBookMeta) return null;
        await ensureUnihanPinyinLoaded();
        const { buildChantingBookFromHanParagraphs } = await import(
          '../../core/share/chantingBookModel'
        );
        return buildChantingBookFromHanParagraphs({
          title: exportBookMeta.title,
          subtitle: exportBookMeta.subtitle,
          provenanceBadge: exportBookMeta.provenanceBadge,
          paragraphs: exportBookMeta.paragraphs,
          rubyMode: bookRubyMode,
          qrUrl:
            exportBookMeta.qrUrl ||
            (typeof window !== 'undefined' ? window.location.href : 'https://sarvakosa.com'),
        });
      }, [exportBookMeta, bookRubyMode]);

      const handleExportWord = useCallback(async () => {
        if (exportState || !canExportBook) return;
        setExportToast(null);
        setExportState({ kind: 'docx', done: 0, total: 1 });
        try {
          const [doc, { buildChantingBookDocx }, { triggerBookBlobDownload }] = await Promise.all([
            buildReaderBookDoc(),
            import('../../core/share/docxBookExporter'),
            import('../../core/share/pdfBookExporter'),
          ]);
          if (!doc || !mountedRef.current) return;
          const res = buildChantingBookDocx(doc);
          triggerBookBlobDownload(res.blob, res.fileName);
          if (mountedRef.current) {
            setExportToast(`已导出 Word 念诵本（${doc.auditGlossary.length} 处佛经审音表）`);
          }
        } catch (err: unknown) {
          if (mountedRef.current) {
            setExportToast(`导出失败：${err instanceof Error ? err.message : String(err)}`);
          }
        } finally {
          if (mountedRef.current) setExportState(null);
        }
      }, [exportState, canExportBook, buildReaderBookDoc]);

      const handleExportPdf = useCallback(async () => {
        if (exportState || !canExportBook) return;
        setExportToast(null);
        const ctrl = new AbortController();
        abortRef.current = ctrl;
        setExportState({ kind: 'pdf', done: 0, total: 1 });
        try {
          const [doc, pdfMod] = await Promise.all([
            buildReaderBookDoc(),
            import('../../core/share/pdfBookExporter'),
          ]);
          if (!doc || ctrl.signal.aborted || !mountedRef.current) return;
          const res = await pdfMod.renderChantingBookPdf(doc, {
            signal: ctrl.signal,
            onProgress: (donePages, totalPages) => {
              if (mountedRef.current && !ctrl.signal.aborted) {
                setExportState({ kind: 'pdf', done: donePages, total: Math.max(1, totalPages) });
              }
            },
          });
          if (ctrl.signal.aborted || !mountedRef.current) return;
          pdfMod.triggerBookBlobDownload(res.blob, res.fileName);
          if (mountedRef.current) {
            setExportToast(
              res.truncatedByPageCap
                ? `已导出前 ${res.pageCount} 页 PDF（全卷无损无限页请用「矢量打印 / 另存 PDF」）`
                : `已导出 A4 PDF 念诵本（共 ${res.pageCount} 页）`
            );
          }
        } catch (err: unknown) {
          if (mountedRef.current && !ctrl.signal.aborted) {
            setExportToast(`导出失败：${err instanceof Error ? err.message : String(err)}`);
          }
        } finally {
          if (abortRef.current === ctrl) abortRef.current = null;
          if (mountedRef.current) setExportState(null);
        }
      }, [exportState, canExportBook, buildReaderBookDoc]);

      const handlePrintVector = useCallback(async () => {
        if (exportState || !canExportBook) return;
        setExportToast(null);
        setExportState({ kind: 'print', done: 1, total: 1 });
        try {
          const [doc, { openPrintableVectorChantingBook }] = await Promise.all([
            buildReaderBookDoc(),
            import('../../core/share/pdfBookExporter'),
          ]);
          if (!doc || !mountedRef.current) return;
          openPrintableVectorChantingBook(doc);
          if (mountedRef.current) {
            setExportToast('已打开 A4 高清矢量打印预览，可选择「另存为 PDF」');
          }
        } catch (err: unknown) {
          if (mountedRef.current) {
            setExportToast(`打开打印失败：${err instanceof Error ? err.message : String(err)}`);
          }
        } finally {
          if (mountedRef.current) setExportState(null);
        }
      }, [exportState, canExportBook, buildReaderBookDoc]);

      return (
        <div className="han-recite-toolbar-group" role="group" aria-label="汉文经典正音朗读与注音">
          <button
            type="button"
            className={`btn-scholarly han-recite-trigger-btn ${isPlaying ? 'primary is-playing' : ''}`}
            onClick={onTogglePlay}
            title={
              isPlaying
                ? '停止汉文正音朗读'
                : modelCached
                  ? '使用已缓存的 48kHz 汉文神经正音引擎朗读本经（秒开）'
                  : '开启 48kHz 汉文佛经正音神经朗读（经五层审音校核，杜绝多音字误读）'
            }
            aria-pressed={isPlaying}
          >
            {isLoading ? (
              <Loader2 size={13} className="spin" aria-hidden="true" />
            ) : isPlaying ? (
              <Square size={12} aria-hidden="true" />
            ) : (
              <Volume2 size={13} aria-hidden="true" />
            )}
            <span>{isPlaying ? '停止朗读' : '正音朗读'}</span>
          </button>

          <button
            type="button"
            className={`btn-scholarly han-ruby-toggle-btn ${rubyMode !== 'off' ? 'gold is-active' : ''}`}
            onClick={onCycleRubyMode}
            title="切换佛经注音显示：关闭 → 仅标佛经审音难字 → 全文逐字注音"
            aria-pressed={rubyMode !== 'off'}
          >
            <BookOpenCheck size={13} aria-hidden="true" />
            <span>{rubyLabel}</span>
          </button>

          {canExportBook && (
            <div className="han-book-export-wrap" ref={menuRef}>
              <button
                type="button"
                className={`btn-scholarly han-book-export-trigger ${menuOpen ? 'gold is-active' : ''}`}
                onClick={() => setMenuOpen((v) => !v)}
                aria-expanded={menuOpen}
                aria-haspopup="menu"
                title="导出佛经注音念诵本（支持 PDF、Word .docx 与高清矢量打印）"
              >
                {exportState ? (
                  <Loader2 size={13} className="spin" aria-hidden="true" />
                ) : (
                  <FileDown size={13} aria-hidden="true" />
                )}
                <span>念诵本</span>
                <ChevronDown size={11} aria-hidden="true" />
              </button>

              {menuOpen && (
                <div
                  className="han-book-export-popover"
                  role="menu"
                  aria-label="导出注音念诵本格式菜单"
                >
                  <div className="han-book-popover-head">
                    <span>佛经注音念诵本</span>
                    <button
                      type="button"
                      className="han-book-popover-close"
                      onClick={() => setMenuOpen(false)}
                      aria-label="关闭导出菜单"
                    >
                      <X size={13} />
                    </button>
                  </div>

                  <div className="han-book-popover-ruby-row" role="group" aria-label="导出拼音注音模式">
                    {(
                      [
                        { mode: 'all', label: '全字注音' },
                        { mode: 'overrides', label: '仅标难字' },
                        { mode: 'off', label: '纯原文' },
                      ] as const
                    ).map((opt) => (
                      <button
                        key={opt.mode}
                        type="button"
                        className={`han-book-ruby-chip ${bookRubyMode === opt.mode ? 'active' : ''}`}
                        aria-pressed={bookRubyMode === opt.mode}
                        onClick={() => setBookRubyMode(opt.mode)}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>

                  {exportState && (
                    <div className="han-book-popover-progress" aria-live="polite">
                      <span>
                        {exportState.kind === 'pdf'
                          ? `正在排版 PDF (${exportState.done}/${exportState.total} 页)…`
                          : exportState.kind === 'docx'
                            ? '正在生成 Word (.docx)…'
                            : '正在打开打印预览…'}
                      </span>
                      {exportState.kind === 'pdf' && (
                        <button
                          type="button"
                          className="han-book-ruby-chip"
                          onClick={() => {
                            abortRef.current?.abort();
                            setExportState(null);
                            setExportToast('已取消导出');
                          }}
                        >
                          取消
                        </button>
                      )}
                    </div>
                  )}

                  <button
                    type="button"
                    role="menuitem"
                    className="han-book-menu-item primary"
                    disabled={Boolean(exportState)}
                    onClick={handleExportPdf}
                  >
                    <FileDown size={14} aria-hidden="true" />
                    <span className="han-book-menu-text">
                      <strong>导出 PDF 念诵本 (A4 朱丝栏)</strong>
                      <small>逐字注音 · 小字割註 · 附扫码听音码与审音表</small>
                    </span>
                  </button>

                  <button
                    type="button"
                    role="menuitem"
                    className="han-book-menu-item"
                    disabled={Boolean(exportState)}
                    onClick={handleExportWord}
                  >
                    <FileText size={14} aria-hidden="true" />
                    <span className="han-book-menu-text">
                      <strong>导出 Word 念诵本 (.docx)</strong>
                      <small>Word / WPS 原生拼音指南，可二次排版编辑</small>
                    </span>
                  </button>

                  <button
                    type="button"
                    role="menuitem"
                    className="han-book-menu-item"
                    disabled={Boolean(exportState)}
                    onClick={handlePrintVector}
                  >
                    <Printer size={14} aria-hidden="true" />
                    <span className="han-book-menu-text">
                      <strong>高清矢量打印 / 另存 PDF</strong>
                      <small>无损文字可选，适合超长全卷经文无限页输出</small>
                    </span>
                  </button>

                  {exportToast && (
                    <div className="han-book-popover-toast" role="status">
                      {exportToast}
                    </div>
                  )}
                </div>
              )}
            </div>
          )}
        </div>
      );
    }
  );

// ============================================================================
// Sticky Live Recitation Studio Control Bar
// ============================================================================

export interface HanSutraRecitationBarProps {
  playback: HanSutraPlaybackState;
  isThisScriptureActive: boolean;
  onTogglePlay: () => void;
  onClose: () => void;
}

const RATE_PRESETS: ReadonlyArray<{ value: number; label: string }> = [
  { value: 0.78, label: '0.78× 慢诵' },
  { value: 0.92, label: '0.92× 庄严' },
  { value: 1.0, label: '1.0× 标准' },
  { value: 1.15, label: '1.15× 流畅' },
];

export const HanSutraRecitationBar: React.FC<HanSutraRecitationBarProps> = React.memo(
  ({ playback, isThisScriptureActive, onTogglePlay, onClose }) => {
    const [exporting, setExporting] = useState(false);

    const isPlaying = isThisScriptureActive && playback.isPlaying;
    const isNeuralMode = playback.mode !== 'instant-corrected-speech';
    const mp = playback.modelProgress;
    const isModelBusy =
      isNeuralMode && (mp.status === 'downloading' || mp.status === 'compiling');

    const loadedMB = (mp.loadedBytes / (1024 * 1024)).toFixed(1);
    const totalMB = (Math.max(mp.totalBytes, mp.loadedBytes) / (1024 * 1024)).toFixed(0);

    const handleExportPara = useCallback(async () => {
      if (exporting) return;
      setExporting(true);
      try {
        await hanSutraAudioEngine.exportParagraphWav();
      } finally {
        setExporting(false);
      }
    }, [exporting]);

    return (
      <div
        className="han-recite-bar"
        role="region"
        aria-label="汉文经典正音神经朗读控制台"
        dir="ltr"
      >
        <div className="han-recite-bar-top">
          <div className="han-recite-bar-controls">
            <button
              type="button"
              className={`btn-scholarly primary han-recite-main-btn`}
              onClick={onTogglePlay}
            >
              {playback.isLoadingClause && isPlaying ? (
                <Loader2 size={13} className="spin" aria-hidden="true" />
              ) : isPlaying ? (
                <Square size={12} aria-hidden="true" />
              ) : (
                <Volume2 size={13} aria-hidden="true" />
              )}
              <span>
                {playback.isLoadingClause && isPlaying
                  ? '合成中…'
                  : isPlaying
                    ? '停止'
                    : '继续朗读'}
              </span>
            </button>

            <button
              type="button"
              className="btn-scholarly han-recite-icon-btn"
              onClick={() => hanSutraAudioEngine.stepParagraph(-1)}
              title="上一段"
              aria-label="跳至上一段朗读"
            >
              <SkipBack size={13} aria-hidden="true" />
            </button>

            <button
              type="button"
              className="btn-scholarly han-recite-icon-btn"
              onClick={() => hanSutraAudioEngine.stepParagraph(1)}
              title="下一段"
              aria-label="跳至下一段朗读"
            >
              <SkipForward size={13} aria-hidden="true" />
            </button>

            <select
              className="han-recite-select"
              aria-label="朗读引擎与声场模式"
              value={playback.mode}
              onChange={(e) => hanSutraAudioEngine.setMode(e.target.value as HanSutraAudioMode)}
            >
              <option value="programmatic-han-48k">模型古汉播音 · 48kHz (Matcha-Vocos)</option>
              <option value="programmatic-han-solemn">模型庄严讽诵 · 沉稳持诵</option>
              <option value="programmatic-han-hall">模型殿堂共鸣 · 石窟立体声场</option>
              <option value="instant-corrected-speech">⚡ 程序审音朗读（零下载秒开）</option>
            </select>

            <select
              className="han-recite-select"
              aria-label="古汉模型诵读风格"
              value={playback.articulationPreset}
              onChange={(e) =>
                hanSutraAudioEngine.setArticulationPreset(
                  e.target.value as HanArticulationPresetId
                )
              }
            >
              {Object.values(HAN_ARTICULATION_PRESETS).map((p) => (
                <option key={p.id} value={p.id}>
                  {p.shortLabelZh}
                </option>
              ))}
            </select>

            <select
              className="han-recite-select han-recite-rate-select"
              aria-label="朗读语速"
              value={String(
                RATE_PRESETS.reduce((best, p) =>
                  Math.abs(p.value - playback.rate) < Math.abs(best.value - playback.rate)
                    ? p
                    : best
                ).value
              )}
              onChange={(e) => hanSutraAudioEngine.setRate(Number(e.target.value))}
            >
              {RATE_PRESETS.map((r) => (
                <option key={r.value} value={String(r.value)}>
                  {r.label}
                </option>
              ))}
            </select>

            <button
              type="button"
              className={`btn-scholarly han-recite-icon-btn ${playback.loopParagraph ? 'gold' : ''}`}
              onClick={() => hanSutraAudioEngine.toggleLoopParagraph()}
              title={playback.loopParagraph ? '已开启单段循环' : '开启单段循环跟读'}
              aria-pressed={playback.loopParagraph}
            >
              <Repeat size={13} aria-hidden="true" />
            </button>

            <button
              type="button"
              className={`btn-scholarly han-recite-icon-btn ${playback.autoScroll ? 'gold' : ''}`}
              onClick={() => hanSutraAudioEngine.toggleAutoScroll()}
              title={playback.autoScroll ? '自动跟随滚动已开启' : '开启自动跟随滚动'}
              aria-pressed={playback.autoScroll}
            >
              <Navigation size={13} aria-hidden="true" />
            </button>

            {isNeuralMode && (
              <button
                type="button"
                className="btn-scholarly han-recite-icon-btn"
                disabled={exporting || playback.activeParaIndex === null}
                onClick={handleExportPara}
                title="导出当前朗读段落为 48kHz 无损 WAV 音频"
                aria-label="导出当前段落 WAV 音频"
              >
                {exporting ? (
                  <Loader2 size={13} className="spin" aria-hidden="true" />
                ) : (
                  <Download size={13} aria-hidden="true" />
                )}
              </button>
            )}
          </div>

          <button
            type="button"
            className="han-recite-close-btn"
            onClick={onClose}
            aria-label="关闭汉文正音朗读栏"
            title="关闭朗读栏"
          >
            <X size={14} aria-hidden="true" />
          </button>
        </div>

        {/* White-box Programmatic Han Articulation Tuner */}
        {isProgrammaticHanMode(playback.mode) && (
          <ProgrammaticHanArticulationTuner
            preset={playback.articulationPreset}
            articulation={playback.articulation}
          />
        )}

        {/* First-time Matcha-Vocos model download / cache progress bar with instant-speech escape hatch */}
        {isModelBusy && (
          <div className="han-recite-progress-row">
            <div className="han-recite-progress-info">
              <Loader2 size={12} className="spin" aria-hidden="true" />
              <span>
                {mp.status === 'compiling'
                  ? '正在启动 48kHz 古汉播音模型（Matcha-Vocos）…'
                  : `首次缓存 48kHz 古汉播音模型 ${mp.percent}%${
                      mp.totalBytes > 0 ? ` (${loadedMB}/${totalMB} MB)` : ''
                    } · 缓存后永久离线秒开`}
              </span>
              <button
                type="button"
                className="han-recite-instant-switch"
                onClick={() => hanSutraAudioEngine.setMode('instant-corrected-speech')}
              >
                <Zap size={11} aria-hidden="true" />
                <span>先用程序审音试听</span>
              </button>
            </div>
            <div className="han-recite-progress-track" aria-hidden="true">
              <div
                className="han-recite-progress-fill"
                style={{ width: `${Math.max(4, mp.status === 'compiling' ? 100 : mp.percent)}%` }}
              />
            </div>
          </div>
        )}

        {/* Error banner with one-click fallback */}
        {playback.error && (
          <div className="han-recite-error-row" role="alert">
            <span>{playback.error}</span>
            {isNeuralMode && (
              <button
                type="button"
                className="han-recite-instant-switch"
                onClick={() => hanSutraAudioEngine.setMode('instant-corrected-speech')}
              >
                <Zap size={11} aria-hidden="true" />
                <span>切换程序审音（零下载）</span>
              </button>
            )}
          </div>
        )}

        {/* Live Synchronized Clause Ruby Readout & Buddhist 审音 Verification Chips */}
        {isThisScriptureActive && playback.activeG2p && (
          <div className="han-recite-live-clause">
            <div className="han-recite-live-meta">
              <span className="han-recite-para-badge">
                第 {(playback.activeParaIndex ?? 0) + 1} 段 ·{' '}
                {(playback.activeClauseIndex ?? 0) + 1}/{Math.max(1, playback.totalClauses)} 句
              </span>
              {playback.modelProgress.status === 'ready' && isNeuralMode && (
                <span className="han-recite-engine-badge">
                  Matcha-Vocos 48kHz 模型
                </span>
              )}
              {!isNeuralMode && (
                <span className="han-recite-engine-badge">
                  ⚡ 程序审音 · 零下载
                </span>
              )}
              {playback.activeG2p.highlights.length > 0 && (
                <div className="han-recite-override-chips" aria-label="本句佛经审音校核">
                  <Sparkles size={11} aria-hidden="true" />
                  {playback.activeG2p.highlights.slice(0, 4).map((h, i) => (
                    <span
                      key={`${h.text}-${i}`}
                      className="han-recite-override-chip"
                      title={h.note}
                    >
                      {h.text} <strong>{h.pinyinMarked}</strong>
                    </span>
                  ))}
                </div>
              )}
            </div>

            <HanReciteLiveClauseTokens
              tokens={playback.activeG2p.tokens}
              enabled={isPlaying}
              scriptureId={playback.scriptureId}
              clauseIndex={playback.activeClauseIndex}
            />
          </div>
        )}
      </div>
    );
  }
);

const HanReciteLiveClauseTokens: React.FC<{
  tokens: readonly HanSyllableToken[];
  enabled: boolean;
  scriptureId: string | null;
  clauseIndex: number | null;
}> = React.memo(({ tokens, enabled, scriptureId, clauseIndex }) => {
  const activeCharIdx = useHanActiveChar(enabled, scriptureId, clauseIndex);
  return (
    <div className="han-recite-live-ruby-line" lang="zh-Hant">
      {tokens.map((tok, i) => {
        const isActive = enabled && activeCharIdx === i;
        if (tok.isGloss) {
          return (
            <span
              key={i}
              className={`han-ruby-gloss is-gloss-${tok.glossKind || 'editorial'}`}
              data-gloss-kind={tok.glossKind || 'editorial'}
              title={tok.glossTipZh}
            >
              {tok.glossLabel || tok.char}
            </span>
          );
        }
        if (tok.isHan && tok.pinyinMarked) {
          return (
            <ruby
              key={i}
              className={`han-ruby${tok.isBuddhistOverride ? ' is-override' : ''}${isActive ? ' is-active-char' : ''}`}
              data-active-char={isActive ? 'true' : undefined}
              title={tok.overrideNote || tok.pinyinMarked}
            >
              {tok.char}
              <rt>{tok.pinyinMarked}</rt>
            </ruby>
          );
        }
        return (
          <span key={i} className="han-ruby-punct">
            {tok.char}
          </span>
        );
      })}
    </div>
  );
});

// ============================================================================
// Inline Scholarly Ruby Text Renderer for Scripture Paragraphs
// ============================================================================

const RARE_CJK_RE = /[\u3400-\u4DBF\u{20000}-\u{323AF}]/u;

export const HanRubyParagraphText: React.FC<{
  text: string;
  mode: Exclude<HanRubyMode, 'off'>;
  unihanReady: boolean;
  isMantraContext?: boolean;
  lacunaDisplayMode?: LacunaDisplayMode;
}> = React.memo(({ text, mode, unihanReady, isMantraContext, lacunaDisplayMode = 'compact' }) => {
  const tokens: HanSyllableToken[] = useMemo(() => {
    void unihanReady; // recompute once Unihan table finishes lazy hydration
    return analyzeBuddhistChineseG2p(
      text,
      typeof isMantraContext === 'boolean' ? { isMantraContext } : undefined
    ).tokens;
  }, [text, unihanReady, isMantraContext]);

  const nodes: React.ReactNode[] = [];
  for (let i = 0; i < tokens.length; ) {
    const tok = tokens[i];
    if (tok.isGloss) {
      nodes.push(
        <span
          key={i}
          className={`han-ruby-gloss is-gloss-${tok.glossKind || 'editorial'}`}
          data-gloss-kind={tok.glossKind || 'editorial'}
          title={tok.glossTipZh}
        >
          {tok.glossLabel || tok.char}
        </span>
      );
      i++;
      continue;
    }
    if (!tok.isHan && tok.char === '□') {
      let j = i + 1;
      while (j < tokens.length && !tokens[j].isGloss && !tokens[j].isHan && tokens[j].char === '□') {
        j++;
      }
      const rawRun = '□'.repeat(j - i);
      nodes.push(
        <React.Fragment key={`lac-${i}`}>
          {renderLacunaDecoratedSegment(rawRun, `ruby-lac-${i}`, lacunaDisplayMode)}
        </React.Fragment>
      );
      i = j;
      continue;
    }
    if (!tok.isHan || !tok.pinyinMarked) {
      nodes.push(<React.Fragment key={i}>{tok.char}</React.Fragment>);
      i++;
      continue;
    }
    const shouldAnnotate =
      mode === 'all' || tok.isBuddhistOverride || RARE_CJK_RE.test(tok.char);
    if (!shouldAnnotate) {
      nodes.push(<React.Fragment key={i}>{tok.char}</React.Fragment>);
      i++;
      continue;
    }
    nodes.push(
      <ruby
        key={i}
        className={tok.isBuddhistOverride ? 'han-ruby is-override' : 'han-ruby'}
        title={tok.overrideNote || tok.pinyinMarked}
      >
        {tok.char}
        <rt>{tok.pinyinMarked}</rt>
      </ruby>
    );
    i++;
  }

  return <>{nodes}</>;
});
