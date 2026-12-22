/**
 * src/services/share/mantraGifExporter.ts
 *
 * Renders seamless 360° clockwise looping animated GIFs (GIF89a) for BOTH:
 * - Flat Circular Full-Content Mantra Wheel (平面全本咒轮)
 * - Full-Content 3D Conical Mantra Pagoda (全本 3D 圆锥形咒塔)
 * in ANY user-selected script content mode (纯悉昙 / 纯汉字 / 纯IAST / 混合).
 */

import type { DharaniEntry } from '../../types/kosaTypes';
import { extractReaderDisplayTitle } from '../../core/reader/readingPresentation';
import { sanitizePosterFileBaseName } from '../../core/share/filenameSanitizer';
import { encodeAnimatedGifAsync, type GifFrameInput } from '../../core/share/gifEncoder';
import {
  resolveMantraContentPlan,
  type MantraContentSelection,
} from '../../core/theater/mantraVisualContent';
import {
  buildFullMantraWheelModel,
  ensureWheelFontsLoaded,
  renderMantraWheelToCanvas,
} from '../../components/theater/MantraWheelSvg';
import {
  buildFullConicalPagodaModel,
  renderConicalPagodaFrame,
} from '../../components/theater/Theater3DMantraRings';

export type MantraGifVisualForm = 'wheel' | 'pagoda';

export interface ExportMantraGifOptions {
  entry: DharaniEntry;
  form: MantraGifVisualForm;
  contentSelection?: MantraContentSelection | null;
  themeMode?: 'dark' | 'light';
  /** Output square pixel dimension (default: 800 for crisp HD calligraphy & compact delta-compressed GIFs) */
  size?: number;
  /** Number of frames in one seamless 360° clockwise revolution (default: 36 wheel / 40 pagoda) */
  frameCount?: number;
  /** Delay per frame in centiseconds (default: 7 = 70ms) */
  delayCs?: number;
  /** Pagoda camera pitch tilt angle in degrees (default: 16) */
  pagodaTiltDeg?: number;
  onProgress?: (percent: number, stageLabel: string) => void;
  signal?: AbortSignal;
}

export interface ExportedMantraGifResult {
  blob: Blob;
  filename: string;
  width: number;
  height: number;
  frameCount: number;
  byteLength: number;
}

function yieldTick(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

export function buildMantraGifFileName(
  entry: DharaniEntry,
  form: MantraGifVisualForm,
  contentSelection?: MantraContentSelection | null
): string {
  const shortTitle = extractReaderDisplayTitle(entry.titleZh).shortTitle || entry.titleZh;
  const plan = resolveMantraContentPlan(entry, contentSelection);
  const base = sanitizePosterFileBaseName(shortTitle, 24, '梵音咒轮');
  const formTag = form === 'pagoda' ? '圆锥塔' : '咒轮';
  const scriptTag = sanitizePosterFileBaseName(plan.fileTagZh, 16, '原典');
  return `${base}_${formTag}_${scriptTag}.gif`;
}

/**
 * Captures frames and encodes a seamless 360° clockwise infinitely looping HD GIF89a animation
 * for the currently viewed Mantra Wheel or Full-Content 3D Conical Pagoda.
 */
export async function exportMantraAnimatedGif(
  opts: ExportMantraGifOptions
): Promise<ExportedMantraGifResult> {
  const {
    entry,
    form,
    contentSelection = null,
    themeMode = 'dark',
    size = 800,
    delayCs = 7,
    pagodaTiltDeg = 16,
    onProgress,
    signal,
  } = opts;

  if (typeof document === 'undefined') {
    throw new Error('GIF export requires a browser Canvas2D environment');
  }
  if (signal?.aborted) {
    throw new DOMException('GIF export aborted', 'AbortError');
  }

  onProgress?.(2, '正在载入梵汉字库…');
  await ensureWheelFontsLoaded();
  if (signal?.aborted) {
    throw new DOMException('GIF export aborted', 'AbortError');
  }

  const frameCount = opts.frameCount ?? (form === 'pagoda' ? 40 : 36);
  const dim = Math.max(240, Math.min(1080, Math.round(size)));

  const frameCanvas = document.createElement('canvas');
  frameCanvas.width = dim;
  frameCanvas.height = dim;
  const frameCtx = frameCanvas.getContext('2d', { willReadFrequently: true });
  if (!frameCtx) {
    throw new Error('Failed to initialize 2D canvas context for GIF export');
  }

  const frames: GifFrameInput[] = [];
  const TWO_PI = Math.PI * 2;

  if (form === 'wheel') {
    onProgress?.(5, '正在绘制高清全本咒轮…');
    const wheelModel = buildFullMantraWheelModel(entry, contentSelection);
    // Render static disc once at 1.6x oversampling for razor-sharp rotated downsampling!
    const wheelDim = Math.min(1600, Math.round(dim * 1.6));
    const wheelCanvas = document.createElement('canvas');
    wheelCanvas.width = wheelDim;
    wheelCanvas.height = wheelDim;
    const wheelCtx = wheelCanvas.getContext('2d');
    if (!wheelCtx) {
      throw new Error('Failed to initialize offscreen wheel canvas');
    }
    renderMantraWheelToCanvas(wheelCtx, wheelModel, wheelDim, 'zoom');
    await yieldTick();

    const drawSize = Math.round(dim * 0.88);
    const halfDim = dim / 2;

    for (let f = 0; f < frameCount; f++) {
      if (signal?.aborted) {
        throw new DOMException('GIF export aborted', 'AbortError');
      }
      const angle = (f / frameCount) * TWO_PI;

      // Radiant non-black sacred backdrop (never pitch black; eliminates jagged GIF transparency fringes)
      const bgGrad = frameCtx.createRadialGradient(
        halfDim,
        halfDim,
        dim * 0.06,
        halfDim,
        halfDim,
        dim * 0.72
      );
      if (themeMode === 'light') {
        bgGrad.addColorStop(0, '#fffdf2');
        bgGrad.addColorStop(0.58, '#f8e6be');
        bgGrad.addColorStop(1, '#dfc08a');
      } else {
        // Warm Imperial Vermilion-Amber Temple Glow (never black!)
        bgGrad.addColorStop(0, '#e38430');
        bgGrad.addColorStop(0.42, '#9e2b1b');
        bgGrad.addColorStop(0.76, '#751a15');
        bgGrad.addColorStop(1, '#581313');
      }
      frameCtx.fillStyle = bgGrad;
      frameCtx.fillRect(0, 0, dim, dim);

      // Luminous warm solar-gold corona halo radiating behind rotating wheel
      const haloGrad = frameCtx.createRadialGradient(
        halfDim,
        halfDim,
        drawSize * 0.34,
        halfDim,
        halfDim,
        drawSize * 0.58
      );
      haloGrad.addColorStop(0, 'rgba(255, 224, 118, 0.44)');
      haloGrad.addColorStop(0.55, 'rgba(246, 152, 46, 0.22)');
      haloGrad.addColorStop(1, 'rgba(218, 68, 24, 0)');
      frameCtx.fillStyle = haloGrad;
      frameCtx.beginPath();
      frameCtx.arc(halfDim, halfDim, drawSize * 0.58, 0, TWO_PI);
      frameCtx.fill();

      // Rotate clockwise cleanly by exact angular step
      frameCtx.save();
      frameCtx.translate(halfDim, halfDim);
      frameCtx.rotate(angle);
      frameCtx.imageSmoothingEnabled = true;
      frameCtx.imageSmoothingQuality = 'high';
      frameCtx.drawImage(wheelCanvas, -drawSize / 2, -drawSize / 2, drawSize, drawSize);
      frameCtx.restore();

      const imgData = frameCtx.getImageData(0, 0, dim, dim);
      frames.push({ rgba: new Uint8ClampedArray(imgData.data), delayCs });

      const pct = 8 + Math.round(((f + 1) / frameCount) * 32);
      onProgress?.(pct, `正在渲染高清咒轮帧 ${f + 1}/${frameCount}…`);
      if ((f & 3) === 3) await yieldTick();
    }
  } else {
    onProgress?.(5, '正在构建高清全本 3D 圆锥塔…');
    const pagodaModel = buildFullConicalPagodaModel(entry, contentSelection);
    // 1.5× supersampled offscreen render -> crisp high-quality anti-aliased downsample onto output canvas!
    const renderDim = Math.min(1600, Math.round(dim * 1.5));
    const ssCanvas = document.createElement('canvas');
    ssCanvas.width = renderDim;
    ssCanvas.height = renderDim;
    const ssCtx = ssCanvas.getContext('2d');
    if (!ssCtx) {
      throw new Error('Failed to initialize supersampled pagoda canvas');
    }
    await yieldTick();

    for (let f = 0; f < frameCount; f++) {
      if (signal?.aborted) {
        throw new DOMException('GIF export aborted', 'AbortError');
      }
      const frac = f / frameCount;
      const rotationRad = frac * TWO_PI;

      renderConicalPagodaFrame(ssCtx, pagodaModel, {
        pixelSize: renderDim,
        rotationRad,
        tiltDeg: pagodaTiltDeg,
        finialBobPx: 0,
        activeVerseIdx: null,
        isChanting: false,
        themeMode,
        paintBackdrop: true,
      });

      frameCtx.setTransform(1, 0, 0, 1, 0, 0);
      frameCtx.imageSmoothingEnabled = true;
      frameCtx.imageSmoothingQuality = 'high';
      frameCtx.drawImage(ssCanvas, 0, 0, renderDim, renderDim, 0, 0, dim, dim);

      const imgData = frameCtx.getImageData(0, 0, dim, dim);
      frames.push({ rgba: new Uint8ClampedArray(imgData.data), delayCs });

      const pct = 8 + Math.round(((f + 1) / frameCount) * 34);
      onProgress?.(pct, `正在渲染高清圆锥塔帧 ${f + 1}/${frameCount}…`);
      if ((f & 1) === 1) await yieldTick();
    }
  }

  onProgress?.(44, '正在压缩高清 GIF89a 动图…');
  const gifBytes = await encodeAnimatedGifAsync(frames, {
    width: dim,
    height: dim,
    delayCs,
    repeat: 0,
    maxColors: 256,
    dither: true,
    deltaOptimize: true,
    signal,
    onProgress: (encPct) => {
      onProgress?.(44 + Math.round(encPct * 0.56), `正在编码高清 GIF ${encPct}%…`);
    },
  });

  const blob = new Blob([gifBytes.buffer as ArrayBuffer], { type: 'image/gif' });
  const filename = buildMantraGifFileName(entry, form, contentSelection);

  return {
    blob,
    filename,
    width: dim,
    height: dim,
    frameCount,
    byteLength: gifBytes.byteLength,
  };
}
