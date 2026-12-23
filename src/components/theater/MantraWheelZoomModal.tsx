import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  Check,
  Disc,
  Download,
  Film,
  Loader2,
  Pause,
  Play,
  Pyramid,
  RotateCcw,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import type { DharaniEntry } from '../../types/kosaTypes';
import { extractReaderDisplayTitle } from '../../core/reader/readingPresentation';
import {
  resolveAvailableMantraScripts,
  resolveMantraContentPlan,
  type MantraContentSelection,
  type MantraScriptOptionId,
} from '../../core/theater/mantraVisualContent';
import {
  MantraWheelSvg,
  buildFullMantraWheelModel,
} from './MantraWheelSvg';
import {
  FullConicalPagodaCanvas,
  buildFullConicalPagodaModel,
} from './Theater3DMantraRings';
import { exportMantraAnimatedGif } from '../../services/share/mantraGifExporter';

export type MantraVisualForm = 'wheel' | 'pagoda';

export interface MantraWheelZoomModalProps {
  entry: DharaniEntry;
  activeVerseIdx: number;
  isPlaying: boolean;
  rate: number;
  themeMode?: 'dark' | 'light';
  initialForm?: MantraVisualForm;
  contentSelection: MantraContentSelection | null;
  onContentSelectionChange: (next: MantraContentSelection | null) => void;
  onClose: () => void;
}

interface ReadyGifState {
  url: string;
  filename: string;
  width: number;
  height: number;
  sizeLabel: string;
  frameCount: number;
}

function formatByteSize(bytes: number): string {
  if (bytes >= 1024 * 1024) {
    return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  }
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

function triggerBlobDownload(url: string, filename: string): void {
  if (typeof document === 'undefined') return;
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.rel = 'noopener';
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
}

/**
 * Fullscreen Interactive Mantra Wheel & Full-Content 3D Conical Pagoda Lightbox:
 * - Form toggle: 平面咒轮 (Flat Full-Content Wheel) ⇄ 3D圆锥塔 (Full-Content 3D Conical Pagoda)
 * - Script content switcher: 纯悉昙 / 纯汉字 / 纯IAST / 纯天城 / 纯藏文 / 混合 (with sub-script toggles)
 * - Smooth 1.0x–5.0x wheel/button/double-click zoom, drag-to-pan (or drag-to-tilt/spin 3D pagoda at 1x)
 * - Animated GIF89a exporter for the active form & script with live progress & instant save preview
 */
export const MantraWheelZoomModal: React.FC<MantraWheelZoomModalProps> = ({
  entry,
  activeVerseIdx,
  isPlaying,
  rate,
  themeMode = 'dark',
  initialForm = 'wheel',
  contentSelection,
  onContentSelectionChange,
  onClose,
}) => {
  const [visualForm, setVisualForm] = useState<MantraVisualForm>(initialForm);
  const [scale, setScale] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [pagodaTiltDeg, setPagodaTiltDeg] = useState(16);
  const [pagodaManualPhase, setPagodaManualPhase] = useState(0);
  const [rotationPaused, setRotationPaused] = useState(false);
  const [dragging, setDragging] = useState(false);

  const [gifExporting, setGifExporting] = useState(false);
  const [gifProgress, setGifProgress] = useState(0);
  const [gifStageLabel, setGifStageLabel] = useState('');
  const [gifError, setGifError] = useState<string | null>(null);
  const [readyGif, setReadyGif] = useState<ReadyGifState | null>(null);

  const dragOriginRef = useRef<{
    ptrX: number;
    ptrY: number;
    panX: number;
    panY: number;
    tilt: number;
    phase: number;
    mode: 'pan' | 'orbit';
  } | null>(null);
  const viewportRef = useRef<HTMLDivElement | null>(null);
  const rotorRef = useRef<HTMLDivElement | null>(null);
  const animRef = useRef<Animation | null>(null);
  const abortExportRef = useRef<AbortController | null>(null);

  const titleShort = useMemo(
    () => extractReaderDisplayTitle(entry.titleZh).shortTitle,
    [entry.titleZh]
  );

  const availableScripts = useMemo(() => resolveAvailableMantraScripts(entry), [entry]);
  const contentPlan = useMemo(
    () => resolveMantraContentPlan(entry, contentSelection),
    [entry, contentSelection]
  );

  const wheelModel = useMemo(
    () => buildFullMantraWheelModel(entry, contentSelection),
    [entry, contentSelection]
  );
  const pagodaModel = useMemo(
    () => (visualForm === 'pagoda' ? buildFullConicalPagodaModel(entry, contentSelection) : null),
    [visualForm, entry, contentSelection]
  );

  // Clean up object URLs & active GIF jobs on unmount or form/content changes
  useEffect(() => {
    return () => {
      abortExportRef.current?.abort();
    };
  }, []);

  useEffect(() => {
    setReadyGif((prev) => {
      if (prev) URL.revokeObjectURL(prev.url);
      return null;
    });
    setGifError(null);
  }, [entry.id, visualForm, contentPlan.cacheKey]);

  useEffect(() => {
    return () => {
      if (readyGif) {
        URL.revokeObjectURL(readyGif.url);
      }
    };
  }, [readyGif]);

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

  // GPU WAAPI smooth rotation for Flat Mantra Wheel mode
  useEffect(() => {
    if (visualForm !== 'wheel') {
      animRef.current?.cancel();
      animRef.current = null;
      return;
    }
    const el = rotorRef.current;
    if (!el || typeof el.animate !== 'function') return;
    const anim = el.animate(
      [{ transform: 'rotate(0deg)' }, { transform: 'rotate(360deg)' }],
      { duration: 40000, iterations: Infinity, easing: 'linear' }
    );
    anim.playbackRate = Math.max(0.25, rate);
    if (rotationPaused) anim.pause();
    animRef.current = anim;
    return () => {
      anim.cancel();
      animRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visualForm]);

  useEffect(() => {
    const anim = animRef.current;
    if (!anim) return;
    anim.playbackRate = Math.max(0.25, rate);
    if (rotationPaused) anim.pause();
    else anim.play();
  }, [rate, rotationPaused]);

  const clampPan = useCallback((nextX: number, nextY: number, curScale: number) => {
    if (curScale <= 1.01) return { x: 0, y: 0 };
    const limit = Math.round(300 * (curScale - 1));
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

  // Non-passive native wheel listener for crisp pinch/scroll zoom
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
      const canPan = scale > 1.01;
      const canOrbit = visualForm === 'pagoda' && !canPan;
      if (!canPan && !canOrbit) return;
      ev.currentTarget.setPointerCapture(ev.pointerId);
      setDragging(true);
      dragOriginRef.current = {
        ptrX: ev.clientX,
        ptrY: ev.clientY,
        panX: pan.x,
        panY: pan.y,
        tilt: pagodaTiltDeg,
        phase: pagodaManualPhase,
        mode: canPan ? 'pan' : 'orbit',
      };
    },
    [scale, visualForm, pan.x, pan.y, pagodaTiltDeg, pagodaManualPhase]
  );

  const handlePointerMove = useCallback(
    (ev: React.PointerEvent) => {
      const orig = dragOriginRef.current;
      if (!orig) return;
      const dx = ev.clientX - orig.ptrX;
      const dy = ev.clientY - orig.ptrY;
      if (orig.mode === 'pan') {
        setPan(clampPan(orig.panX + dx, orig.panY + dy, scale));
      } else {
        setPagodaManualPhase(orig.phase - dx * 0.011);
        setPagodaTiltDeg(Math.max(-8, Math.min(34, Math.round(orig.tilt + dy * 0.16))));
      }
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
    setPagodaTiltDeg(16);
    setPagodaManualPhase(0);
  }, []);

  const handleSwitchForm = useCallback((nextForm: MantraVisualForm) => {
    setVisualForm(nextForm);
    setScale(1);
    setPan({ x: 0, y: 0 });
  }, []);

  const handleSelectPureScript = useCallback(
    (scriptId: MantraScriptOptionId) => {
      onContentSelectionChange({ mode: scriptId });
    },
    [onContentSelectionChange]
  );

  const handleSelectMixed = useCallback(() => {
    const allIds = availableScripts.map((o) => o.id);
    if (allIds.length < 2) return;
    onContentSelectionChange({ mode: 'mixed', mixedScripts: allIds });
  }, [availableScripts, onContentSelectionChange]);

  const handleToggleMixedSubScript = useCallback(
    (scriptId: MantraScriptOptionId) => {
      const cur = new Set(contentPlan.activeScripts);
      if (cur.has(scriptId)) {
        cur.delete(scriptId);
        const remaining = availableScripts.map((o) => o.id).filter((id) => cur.has(id));
        if (remaining.length <= 1) {
          onContentSelectionChange({ mode: remaining[0] || availableScripts[0].id });
        } else {
          onContentSelectionChange({ mode: 'mixed', mixedScripts: remaining });
        }
      } else {
        cur.add(scriptId);
        const nextList = availableScripts.map((o) => o.id).filter((id) => cur.has(id));
        onContentSelectionChange({ mode: 'mixed', mixedScripts: nextList });
      }
    },
    [availableScripts, contentPlan.activeScripts, onContentSelectionChange]
  );

  const handleExportGif = useCallback(async () => {
    if (gifExporting) {
      abortExportRef.current?.abort();
      setGifExporting(false);
      setGifStageLabel('');
      return;
    }

    const controller = new AbortController();
    abortExportRef.current = controller;
    setGifExporting(true);
    setGifProgress(2);
    setGifStageLabel('准备导出 GIF…');
    setGifError(null);

    try {
      const result = await exportMantraAnimatedGif({
        entry,
        form: visualForm,
        contentSelection,
        themeMode,
        size: 800,
        frameCount: visualForm === 'pagoda' ? 40 : 36,
        delayCs: 7,
        pagodaTiltDeg,
        signal: controller.signal,
        onProgress: (pct, label) => {
          setGifProgress(pct);
          setGifStageLabel(label);
        },
      });

      const url = URL.createObjectURL(result.blob);
      setReadyGif((prev) => {
        if (prev) URL.revokeObjectURL(prev.url);
        return {
          url,
          filename: result.filename,
          width: result.width,
          height: result.height,
          sizeLabel: formatByteSize(result.byteLength),
          frameCount: result.frameCount,
        };
      });
      triggerBlobDownload(url, result.filename);
    } catch (err) {
      if ((err as { name?: string })?.name !== 'AbortError') {
        setGifError(err instanceof Error ? err.message : 'GIF 导出失败，请重试');
      }
    } finally {
      if (abortExportRef.current === controller) {
        abortExportRef.current = null;
      }
      setGifExporting(false);
      setGifStageLabel('');
    }
  }, [gifExporting, entry, visualForm, contentSelection, themeMode, pagodaTiltDeg]);

  const totalVerses = Math.max(1, entry.verses.length);
  const canReset =
    scale > 1.01 ||
    pan.x !== 0 ||
    pan.y !== 0 ||
    (visualForm === 'pagoda' && (pagodaTiltDeg !== 16 || Math.abs(pagodaManualPhase) > 0.02));

  const content = (
    <div
      id="mantra-wheel-zoom-modal"
      className={`mw-zoom-modal-backdrop is-form-${visualForm}`}
      data-visual-form={visualForm}
      data-content-mode={contentPlan.mode}
      role="dialog"
      aria-modal="true"
      aria-label={`${titleShort} ${visualForm === 'pagoda' ? '全本圆锥形咒塔' : '全本咒轮'}放大检视`}
      onClick={(ev) => {
        ev.stopPropagation();
        if (ev.target === ev.currentTarget) onClose();
      }}
      onWheel={(ev) => ev.stopPropagation()}
    >
      {/* Top Header: Title + Badges + Prominent Form Switcher (平面咒轮 ⇄ 3D圆锥塔) + Close */}
      <div className="mw-zoom-modal-header">
        <div className="mw-zoom-modal-title-group">
          <h3 className="mw-zoom-modal-title">{titleShort}</h3>
          <span className="mw-zoom-modal-badge">{contentPlan.labelZh}</span>
          <span className="mw-zoom-modal-badge">
            {visualForm === 'pagoda' && pagodaModel
              ? `全本 ${pagodaModel.tiers.length} 层塔${entry.verses.length > 0 ? ` · 共 ${totalVerses} 句` : ''}`
              : `全本 ${wheelModel.fullRings.length} 环${entry.verses.length > 0 ? ` · 共 ${totalVerses} 句` : ''}`}
          </span>
        </div>

        <div
          id="mw-zoom-form-switcher"
          className="mw-zoom-form-switcher"
          role="tablist"
          aria-label="切换咒轮与3D圆锥形塔形式"
        >
          <button
            id="mw-form-btn-wheel"
            type="button"
            role="tab"
            aria-selected={visualForm === 'wheel'}
            className={`mw-zoom-form-tab ${visualForm === 'wheel' ? 'active' : ''}`}
            onClick={() => handleSwitchForm('wheel')}
          >
            <Disc size={14} aria-hidden="true" />
            <span>平面咒轮</span>
          </button>
          <button
            id="mw-form-btn-pagoda"
            type="button"
            role="tab"
            aria-selected={visualForm === 'pagoda'}
            className={`mw-zoom-form-tab ${visualForm === 'pagoda' ? 'active' : ''}`}
            onClick={() => handleSwitchForm('pagoda')}
          >
            <Pyramid size={14} aria-hidden="true" />
            <span>3D圆锥塔</span>
          </button>
        </div>

        <button
          type="button"
          className="mw-zoom-modal-close"
          onClick={onClose}
          aria-label="关闭放大视图"
          title="关闭 (ESC)"
        >
          <X size={20} />
        </button>
      </div>

      {/* Script Content Switcher Strip: 纯悉昙 / 纯汉字 / 纯IAST / 混合 */}
      <div
        id="mw-zoom-script-bar"
        className="mw-zoom-script-bar"
        role="group"
        aria-label="切换咒轮与圆锥塔内容文字"
        onClick={(ev) => ev.stopPropagation()}
      >
        <span className="mw-zoom-script-caption">内容文字</span>
        <div className="mw-zoom-script-pills">
          {availableScripts.map((opt) => {
            const isSelected = !contentPlan.isMixed && contentPlan.activeScripts[0] === opt.id;
            return (
              <button
                key={opt.id}
                id={`mw-script-btn-${opt.id}`}
                type="button"
                className={`mw-zoom-script-pill ${isSelected ? 'active' : ''}`}
                aria-pressed={isSelected}
                onClick={() => handleSelectPureScript(opt.id)}
              >
                <span>{opt.pureLabelZh}</span>
                {opt.isOriginalDefault && <em className="mw-script-orig-tag">原典</em>}
              </button>
            );
          })}

          {availableScripts.length >= 2 && (
            <button
              id="mw-script-btn-mixed"
              type="button"
              className={`mw-zoom-script-pill is-mixed-btn ${contentPlan.isMixed ? 'active' : ''}`}
              aria-pressed={contentPlan.isMixed}
              onClick={handleSelectMixed}
            >
              <span>混合</span>
            </button>
          )}
        </div>

        {contentPlan.isMixed && availableScripts.length >= 3 && (
          <div className="mw-zoom-mixed-subchips" aria-label="自定义混合包含的文字">
            {availableScripts.map((opt) => {
              const checked = contentPlan.activeScripts.includes(opt.id);
              return (
                <button
                  key={`mix-${opt.id}`}
                  id={`mw-mixed-sub-${opt.id}`}
                  type="button"
                  className={`mw-zoom-subchip ${checked ? 'is-checked' : ''}`}
                  aria-pressed={checked}
                  onClick={() => handleToggleMixedSubScript(opt.id)}
                >
                  {checked && <Check size={11} aria-hidden="true" />}
                  <span>{opt.shortLabelZh}</span>
                </button>
              );
            })}
          </div>
        )}
      </div>

      {/* Main Interactive Viewport: High-DPI Flat Wheel OR Full-Content 3D Conical Pagoda */}
      <div
        ref={viewportRef}
        className={`mw-zoom-modal-viewport ${scale > 1.01 ? 'is-zoomed' : ''} ${visualForm === 'pagoda' && scale <= 1.01 ? 'is-orbitable' : ''} ${dragging ? 'is-dragging' : ''}`}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerUp}
        onDoubleClick={() => updateScale(scale > 1.2 ? 1 : 2.5)}
        onClick={(ev) => {
          ev.stopPropagation();
          if (ev.target === ev.currentTarget && scale <= 1.01 && !dragging) onClose();
        }}
      >
        <div
          className={`mw-zoom-modal-transform ${visualForm === 'pagoda' ? 'is-pagoda-stage' : ''}`}
          style={{
            transform: `translate3d(${pan.x}px, ${pan.y}px, 0) scale(${scale})`,
          }}
        >
          {visualForm === 'wheel' ? (
            <div ref={rotorRef} className="mw-zoom-modal-wheel-rotor">
              <MantraWheelSvg
                entry={entry}
                variant="zoom"
                activeVerseIdx={activeVerseIdx}
                isChanting={isPlaying}
                contentSelection={contentSelection}
              />
            </div>
          ) : (
            pagodaModel && (
              <FullConicalPagodaCanvas
                model={pagodaModel}
                activeVerseIdx={activeVerseIdx}
                isPlaying={isPlaying}
                rate={rate}
                paused={rotationPaused}
                tiltDeg={pagodaTiltDeg}
                manualPhaseRad={pagodaManualPhase}
                themeMode="dark"
              />
            )
          )}
        </div>

        {/* Floating GIF Ready Preview Toast (great on desktop AND mobile/iOS long-press!) */}
        {readyGif && !gifExporting && (
          <div
            id="mw-gif-ready-banner"
            className="mw-gif-ready-banner"
            onClick={(ev) => ev.stopPropagation()}
          >
            <img
              src={readyGif.url}
              alt={readyGif.filename}
              className="mw-gif-ready-thumb"
            />
            <div className="mw-gif-ready-info">
              <strong>高清 GIF 动图已生成</strong>
              <span>
                {readyGif.width}×{readyGif.height} · {readyGif.sizeLabel} · {readyGif.frameCount} 帧循环
              </span>
            </div>
            <button
              type="button"
              className="mw-zoom-ctrl-btn is-accent"
              onClick={() => triggerBlobDownload(readyGif.url, readyGif.filename)}
            >
              <Download size={13} />
              <span>保存 GIF</span>
            </button>
            <button
              type="button"
              className="mw-gif-ready-close"
              onClick={() => {
                URL.revokeObjectURL(readyGif.url);
                setReadyGif(null);
              }}
              aria-label="关闭 GIF 预览提示"
            >
              <X size={13} />
            </button>
          </div>
        )}

        {gifError && (
          <div className="mw-gif-error-toast" role="alert" onClick={(ev) => ev.stopPropagation()}>
            <span>{gifError}</span>
          </div>
        )}
      </div>

      {/* Bottom Interactive Controls + GIF Export */}
      <div className="mw-zoom-modal-controls" onClick={(ev) => ev.stopPropagation()}>
        <button
          type="button"
          className="mw-zoom-ctrl-btn"
          onClick={() => updateScale(scale / 1.35)}
          disabled={scale <= 1.01}
          aria-label="缩小"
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
          aria-label="放大"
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
          disabled={!canReset}
        >
          <RotateCcw size={14} />
          <span>重置</span>
        </button>

        <button
          id="mw-zoom-toggle-form-btn"
          type="button"
          className="mw-zoom-ctrl-btn is-form-switch"
          onClick={() => handleSwitchForm(visualForm === 'wheel' ? 'pagoda' : 'wheel')}
          title={visualForm === 'wheel' ? '切换为全本 3D 圆锥形咒塔' : '切换为全本平面咒轮'}
        >
          {visualForm === 'wheel' ? <Pyramid size={14} /> : <Disc size={14} />}
          <span>{visualForm === 'wheel' ? '切换圆锥塔' : '切换咒轮'}</span>
        </button>

        <button
          id="mw-zoom-export-gif-btn"
          type="button"
          className={`mw-zoom-ctrl-btn is-gif-export ${gifExporting ? 'is-busy' : ''}`}
          onClick={() => void handleExportGif()}
          title={`导出当前${visualForm === 'pagoda' ? '全本圆锥塔' : '全本咒轮'}（${contentPlan.labelZh}）旋转 GIF 动图`}
        >
          {gifExporting ? (
            <>
              <Loader2 size={14} className="spin-icon" />
              <span>{gifProgress}% 取消</span>
            </>
          ) : (
            <>
              <Film size={14} />
              <span>导出 GIF</span>
            </>
          )}
        </button>

        <span className="mw-zoom-modal-hint">
          {gifExporting && gifStageLabel
            ? gifStageLabel
            : visualForm === 'pagoda'
              ? '拖动调节视角 · 滚轮/双击缩放 · ESC 关闭'
              : '滚轮/双击缩放 · 放大后拖动细读 · ESC 关闭'}
        </span>
      </div>
    </div>
  );

  if (typeof document === 'undefined' || !document.body) return content;
  return createPortal(content, document.body);
};
