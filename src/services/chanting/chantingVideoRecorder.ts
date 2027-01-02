/**
 * src/services/chanting/chantingVideoRecorder.ts
 *
 * Real-time HD Canvas + Microphone Audio karaoke video recorder for Chanting Mode ("念诵模式").
 * Draws the user's active mantra title, previous/next ghost lines, active script columns with
 * exact dual-color progress highlighting (已念颜色 vs 当前高亮光晕 vs 未念颜色), live voice
 * waveform bars, and recognized speech caption onto a 1280×720 (16:9) or 720×1280 (9:16) canvas
 * muxed with the user's live microphone track via browser-native `MediaRecorder`.
 */

import {
  getChantingColorPalette,
  type ChantingColorThemeId,
  type ChantingLineTarget,
  type ChantingVideoAspect,
} from '../../core/chanting/chantingAlignmentEngine';
import { parsePhoneticRichSegments } from '../../core/sanskrit/phoneticMapperCore';
import { sanitizeDharaniFileBaseName } from '../../core/share/filenameSanitizer';
import type { TheaterScriptLayerId } from '../../core/theater/theaterInterlinear';

export interface ChantingVideoFrameSnapshot {
  dharaniTitle: string;
  sourceBadge: string;
  theme: 'light' | 'dark';
  colorTheme: ChantingColorThemeId;
  activeLayers: readonly TheaterScriptLayerId[];
  verseNumber: number;
  totalVerses: number;
  segmentIdx: number;
  segmentCount: number;
  lineTarget: ChantingLineTarget | null;
  completedCount: number;
  /** Optional smooth karaoke left-to-right sweep progress [0, 1] on the active syllable */
  activeSyllableFill?: number;
  prevLinesByLayer: Partial<Record<TheaterScriptLayerId, string>>;
  nextLinesByLayer: Partial<Record<TheaterScriptLayerId, string>>;
  recognizedSnippet: string;
  meterLevel: number;
  waveformBars: readonly number[];
  elapsedSec: number;
  /** Optional pre-rasterized Mantra Wheel bitmap rotated clockwise as the video background */
  mantraWheelCanvas?: HTMLCanvasElement | null;
}

export interface RecordedChantingVideo {
  blob: Blob;
  url: string;
  mimeType: string;
  extension: 'mp4' | 'webm';
  fileName: string;
  durationSec: number;
  width: number;
  height: number;
  sizeBytes: number;
}

const PREFERRED_VIDEO_MIMES: ReadonlyArray<{ mime: string; ext: 'mp4' | 'webm' }> = [
  { mime: 'video/mp4;codecs=avc1.42E01E,mp4a.40.2', ext: 'mp4' },
  { mime: 'video/mp4;codecs=avc1,mp4a', ext: 'mp4' },
  { mime: 'video/mp4', ext: 'mp4' },
  { mime: 'video/webm;codecs=vp9,opus', ext: 'webm' },
  { mime: 'video/webm;codecs=vp8,opus', ext: 'webm' },
  { mime: 'video/webm;codecs=vp8', ext: 'webm' },
  { mime: 'video/webm', ext: 'webm' },
];

export function pickSupportedVideoRecorderMimeType(): {
  mimeType: string;
  extension: 'mp4' | 'webm';
} | null {
  if (typeof MediaRecorder === 'undefined') return null;
  const isSupported =
    typeof MediaRecorder.isTypeSupported === 'function'
      ? (m: string) => {
          try {
            return MediaRecorder.isTypeSupported(m);
          } catch {
            return false;
          }
        }
      : () => false;

  for (const cand of PREFERRED_VIDEO_MIMES) {
    if (isSupported(cand.mime)) {
      return { mimeType: cand.mime, extension: cand.ext };
    }
  }
  return { mimeType: 'video/webm', extension: 'webm' };
}

export function buildChantingExportFileName(
  dharaniTitle: string | undefined | null,
  extension: 'mp4' | 'webm' | 'mp3' | 'wav'
): string {
  const base = sanitizeDharaniFileBaseName(dharaniTitle, '梵音念诵');
  return `${base}_念诵录制.${extension}`;
}

export function formatChantingDuration(seconds: number): string {
  const safe = Math.max(0, Math.floor(Number.isFinite(seconds) ? seconds : 0));
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

function getFontStackForLayer(layer: TheaterScriptLayerId): string {
  switch (layer) {
    case 'siddham':
      return "'Noto Sans Siddham', 'Noto Serif Devanagari', 'Noto Serif SC', serif";
    case 'tibetan':
      return "'Noto Serif Tibetan', 'Jomolhari', 'Kailasa', serif";
    case 'devanagari':
      return "'Noto Serif Devanagari', 'Noto Sans Devanagari', 'Noto Serif SC', serif";
    case 'iast':
      return "'Gentium Plus', 'Charis SIL', Georgia, 'Noto Serif SC', serif";
    case 'classical':
      return "'Noto Serif SC', 'Songti SC', 'Source Han Serif SC', 'Sarva Rare Han', serif";
    case 'phonetic':
    case 'meaning':
    default:
      return "'Noto Sans SC', 'PingFang SC', 'Microsoft YaHei', sans-serif";
  }
}

function getLayerTitleZh(layer: TheaterScriptLayerId): string {
  switch (layer) {
    case 'siddham':
      return '悉昙';
    case 'tibetan':
      return '藏文';
    case 'phonetic':
      return '拼读';
    case 'iast':
      return 'IAST';
    case 'classical':
      return '古汉';
    case 'devanagari':
      return '天城';
    case 'meaning':
      return '释义';
  }
}

function getPrimaryVideoLayers(
  layers: readonly TheaterScriptLayerId[],
  aspect: ChantingVideoAspect
): TheaterScriptLayerId[] {
  const maxCols = aspect === '16:9' ? 3 : 3;
  const filtered = layers.filter((l) => l !== 'meaning');
  const chosen = filtered.length > 0 ? filtered : [...layers];
  return chosen.slice(0, maxCols);
}

interface MeasuredUnitDrawSpec {
  rawText: string;
  segments: Array<{ text: string; isSub: boolean; width: number }>;
  totalWidth: number;
  state: 'done' | 'current' | 'pending';
}

function drawRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
): void {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.arcTo(x + w, y, x + w, y + h, radius);
  ctx.arcTo(x + w, y + h, x, y + h, radius);
  ctx.arcTo(x, y + h, x, y, radius);
  ctx.arcTo(x, y, x + w, y, radius);
  ctx.closePath();
}

/**
 * Draws one synchronized frame of the user's chanting session onto a 2D canvas.
 * Exported standalone so both live MediaRecorder capture and unit/visual tests can render frames cleanly.
 */
export function renderChantingVideoFrame(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  snap: ChantingVideoFrameSnapshot,
  aspect: ChantingVideoAspect
): void {
  const isLight = snap.theme === 'light';
  const paletteSpec = getChantingColorPalette(snap.colorTheme);
  const colors = isLight ? paletteSpec.light : paletteSpec.dark;

  const bgTop = isLight ? '#faf6ec' : '#090d16';
  const bgMid = isLight ? '#f4ede0' : '#101626';
  const bgBot = isLight ? '#efe6d5' : '#080b12';
  const inkPrimary = isLight ? '#1f1812' : '#f4eedf';
  const inkSub = isLight ? '#6b5c4d' : '#9ca7ba';
  const ghostColor = isLight ? 'rgba(92, 78, 64, 0.36)' : 'rgba(195, 206, 224, 0.30)';
  const bandBg = isLight ? 'rgba(255, 252, 245, 0.78)' : 'rgba(22, 30, 48, 0.72)';
  const bandBorder = isLight ? 'rgba(176, 132, 64, 0.24)' : 'rgba(228, 186, 100, 0.22)';
  const dividerColor = isLight ? 'rgba(160, 128, 86, 0.20)' : 'rgba(228, 186, 100, 0.14)';

  // 1. Background gradient
  const grad = ctx.createLinearGradient(0, 0, 0, height);
  grad.addColorStop(0, bgTop);
  grad.addColorStop(0.5, bgMid);
  grad.addColorStop(1, bgBot);
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, width, height);

  // Subtle radial warm sanctuary glow
  const glow = ctx.createRadialGradient(
    width * 0.5,
    height * 0.48,
    20,
    width * 0.5,
    height * 0.48,
    Math.max(width, height) * 0.55
  );
  glow.addColorStop(0, isLight ? 'rgba(224, 174, 86, 0.12)' : 'rgba(224, 178, 86, 0.09)');
  glow.addColorStop(1, 'rgba(0, 0, 0, 0)');
  ctx.fillStyle = glow;
  ctx.fillRect(0, 0, width, height);

  // Rotating Mantra Wheel background (exact preview mantra wheel rotated clockwise!)
  ctx.save();
  ctx.translate(width / 2, height * 0.48);
  const wheelCanvas = snap.mantraWheelCanvas;
  if (wheelCanvas && wheelCanvas.width > 0 && wheelCanvas.height > 0) {
    const wheelDiam = Math.min(width, height) * (aspect === '16:9' ? 0.8 : 0.78);
    const angle = (((snap.elapsedSec || 0) % 68) / 68) * Math.PI * 2;
    ctx.rotate(angle);
    ctx.globalAlpha = isLight ? 0.18 : 0.25;
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(wheelCanvas, -wheelDiam / 2, -wheelDiam / 2, wheelDiam, wheelDiam);
  } else {
    ctx.strokeStyle = isLight ? 'rgba(155, 118, 64, 0.08)' : 'rgba(228, 186, 100, 0.07)';
    ctx.lineWidth = 1.2;
    const rOuter = Math.min(width, height) * 0.31;
    ctx.beginPath();
    ctx.arc(0, 0, rOuter, 0, Math.PI * 2);
    ctx.stroke();
    ctx.setLineDash([5, 7]);
    ctx.beginPath();
    ctx.arc(0, 0, rOuter * 0.76, 0, Math.PI * 2);
    ctx.stroke();
    ctx.setLineDash([]);
  }
  ctx.restore();

  const padX = aspect === '16:9' ? 56 : 38;
  const isLandscape = aspect === '16:9';

  // 2. Top Header: Title, Source Badge, Progress & Dual-Color Legend
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'left';

  // Badge pill
  const topY = isLandscape ? 48 : 66;
  ctx.font = `600 ${isLandscape ? 16 : 18}px 'Noto Sans SC', sans-serif`;
  const badgeText = snap.sourceBadge || '梵音宝典 · 念诵模式';
  const badgeW = Math.min(width - padX * 2 - 180, ctx.measureText(badgeText).width + 28);
  drawRoundedRect(ctx, padX, topY - 17, badgeW, 34, 17);
  ctx.fillStyle = isLight ? 'rgba(184, 41, 37, 0.09)' : 'rgba(243, 201, 107, 0.13)';
  ctx.fill();
  ctx.fillStyle = colors.doneColor;
  ctx.fillText(badgeText, padX + 14, topY, badgeW - 24);

  // Dual-color legend on top-right
  ctx.textAlign = 'right';
  ctx.font = `600 ${isLandscape ? 15 : 17}px 'Noto Sans SC', sans-serif`;
  const legendRight = width - padX;
  const pendingLabel = paletteSpec.pendingLabelZh;
  const doneLabel = paletteSpec.doneLabelZh;
  const pendingW = ctx.measureText(pendingLabel).width;
  const doneW = ctx.measureText(doneLabel).width;

  ctx.fillStyle = colors.pendingColor;
  ctx.fillText(pendingLabel, legendRight, topY);
  ctx.beginPath();
  ctx.arc(legendRight - pendingW - 10, topY, 5, 0, Math.PI * 2);
  ctx.fill();

  const doneRight = legendRight - pendingW - 30;
  ctx.fillStyle = colors.doneColor;
  ctx.fillText(doneLabel, doneRight, topY);
  ctx.beginPath();
  ctx.arc(doneRight - doneW - 10, topY, 5, 0, Math.PI * 2);
  ctx.fill();

  // Mantra Title
  ctx.textAlign = 'left';
  const titleY = isLandscape ? 98 : 124;
  ctx.font = `700 ${isLandscape ? 28 : 30}px 'Noto Serif SC', 'Songti SC', serif`;
  ctx.fillStyle = inkPrimary;
  ctx.fillText(snap.dharaniTitle || '梵音持诵', padX, titleY, width - padX * 2 - 160);

  // Verse counter top-right under legend
  ctx.textAlign = 'right';
  ctx.font = `600 ${isLandscape ? 18 : 20}px 'Noto Sans SC', sans-serif`;
  ctx.fillStyle = inkSub;
  const counterText = `第 ${snap.verseNumber} / ${Math.max(1, snap.totalVerses)} 句`;
  ctx.fillText(counterText, width - padX, titleY);

  // Thin top progress bar
  const progY = isLandscape ? 128 : 162;
  const progW = width - padX * 2;
  const ratio =
    snap.totalVerses > 0
      ? Math.min(1, Math.max(0.02, snap.verseNumber / snap.totalVerses))
      : 0;
  drawRoundedRect(ctx, padX, progY, progW, 5, 2.5);
  ctx.fillStyle = isLight ? 'rgba(130, 108, 84, 0.16)' : 'rgba(255, 255, 255, 0.12)';
  ctx.fill();
  drawRoundedRect(ctx, padX, progY, progW * ratio, 5, 2.5);
  ctx.fillStyle = colors.doneColor;
  ctx.fill();

  // 3. Stage Content Zones: Previous Ghost, Focal Dual-Color Band, Next Ghost
  const displayLayers = getPrimaryVideoLayers(snap.activeLayers, aspect);
  const focalCenterY = isLandscape ? height * 0.49 : height * 0.47;
  const focalH = isLandscape ? 210 : Math.max(290, displayLayers.length * 124 + 44);
  const focalTop = focalCenterY - focalH / 2;

  // Focal glass band
  drawRoundedRect(ctx, padX - 10, focalTop, width - (padX - 10) * 2, focalH, 22);
  ctx.fillStyle = bandBg;
  ctx.fill();
  ctx.strokeStyle = bandBorder;
  ctx.lineWidth = 1.5;
  ctx.stroke();

  // Helper to draw an enlarged, crisp teleprompter ghost line row
  const drawGhostBand = (
    y: number,
    linesByLayer: Partial<Record<TheaterScriptLayerId, string>>,
    isNextLine: boolean
  ) => {
    if (displayLayers.length === 0) return;
    const rowColor = isNextLine
      ? isLight
        ? 'rgba(43, 33, 24, 0.72)'
        : 'rgba(244, 238, 223, 0.72)'
      : ghostColor;
    if (isLandscape && displayLayers.length > 1) {
      const colW = (width - padX * 2) / displayLayers.length;
      displayLayers.forEach((layer, idx) => {
        const raw = (linesByLayer[layer] || '').replace(/[₍₎]/g, '').trim();
        if (!raw) return;
        const cx = padX + colW * (idx + 0.5);
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.font = `600 ${layer === 'siddham' ? 36 : 28}px ${getFontStackForLayer(layer)}`;
        ctx.fillStyle = rowColor;
        ctx.fillText(raw, cx, y, colW - 24);
      });
    } else {
      const primary = displayLayers.find((l) => (linesByLayer[l] || '').trim()) || displayLayers[0];
      const raw = (linesByLayer[primary] || '').replace(/[₍₎]/g, '').trim();
      if (!raw) return;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.font = `600 ${primary === 'siddham' ? 38 : 30}px ${getFontStackForLayer(primary)}`;
      ctx.fillStyle = rowColor;
      ctx.fillText(raw, width / 2, y, width - padX * 2 - 20);
    }
  };

  drawGhostBand(focalTop - (isLandscape ? 50 : 68), snap.prevLinesByLayer, false);
  drawGhostBand(focalTop + focalH + (isLandscape ? 50 : 68), snap.nextLinesByLayer, true);

  // Draw one dual-color highlighted syllable strip inside box `(cx, cy, maxWidth)`
  const drawDualColorLayerLine = (
    layer: TheaterScriptLayerId,
    cx: number,
    cy: number,
    maxWidth: number,
    baseFontSize: number
  ) => {
    const target = snap.lineTarget;
    if (!target || target.units.length === 0) return;

    const fontStack = getFontStackForLayer(layer);
    const weight = layer === 'phonetic' || layer === 'classical' ? '700' : '600';

    const buildMeasuredSpecs = (fontSize: number): { specs: MeasuredUnitDrawSpec[]; totalW: number } => {
      const subSize = Math.max(12, Math.round(fontSize * 0.62));
      const specs: MeasuredUnitDrawSpec[] = [];
      let totalW = 0;

      for (let i = 0; i < target.units.length; i++) {
        const u = target.units[i];
        const rawText = u.displayByLayer[layer] || '';
        if (!rawText) continue;

        const state: 'done' | 'current' | 'pending' =
          snap.completedCount > 0 && i === snap.completedCount - 1
            ? 'current'
            : i < snap.completedCount
              ? 'done'
              : 'pending';

        const richSegs =
          layer === 'phonetic'
            ? parsePhoneticRichSegments(rawText)
            : [{ text: rawText, kind: 'normal' as const }];

        const segs: Array<{ text: string; isSub: boolean; width: number }> = [];
        let unitW = 0;
        for (const seg of richSegs) {
          const isSub = seg.kind === 'sub';
          ctx.font = `${weight} ${isSub ? subSize : fontSize}px ${fontStack}`;
          const w = ctx.measureText(seg.text).width;
          segs.push({ text: seg.text, isSub, width: w });
          unitW += w;
        }
        specs.push({ rawText, segments: segs, totalWidth: unitW, state });
        totalW += unitW;
      }

      return { specs, totalW };
    };

    let fontSize = baseFontSize;
    let measured = buildMeasuredSpecs(fontSize);
    if (measured.totalW > maxWidth && measured.totalW > 0) {
      const scale = Math.max(0.48, (maxWidth / measured.totalW) * 0.96);
      fontSize = Math.max(16, Math.round(baseFontSize * scale));
      measured = buildMeasuredSpecs(fontSize);
    }

    if (measured.specs.length === 0) return;
    const subSize = Math.max(12, Math.round(fontSize * 0.62));
    let cursorX = cx - measured.totalW / 2;

    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';

    const activeFill = Math.max(
      0.18,
      Math.min(1, snap.activeSyllableFill ?? 1)
    );

    for (const spec of measured.specs) {
      const unitStartX = cursorX;
      if (spec.state === 'current') {
        const padH = 5;
        const boxH = fontSize * 1.32;
        const sweepW = Math.max(6, (spec.totalWidth + padH * 2) * activeFill);
        drawRoundedRect(ctx, unitStartX - padH, cy - boxH / 2, sweepW, boxH, 9);
        ctx.fillStyle = colors.currentBg;
        ctx.fill();
        ctx.fillStyle = colors.currentBorder;
        ctx.fillRect(unitStartX - 1, cy + boxH / 2 - 4, Math.max(4, spec.totalWidth * activeFill + 2), 3.5);

        // K-song left-to-right text wipe: base pending color + clipped active done color!
        let drawX = unitStartX;
        for (const seg of spec.segments) {
          ctx.font = `${weight} ${seg.isSub ? subSize : fontSize}px ${fontStack}`;
          ctx.fillStyle = colors.pendingColor;
          const yOffset = seg.isSub ? fontSize * 0.22 : 0;
          ctx.fillText(seg.text, drawX, cy + yOffset);
          drawX += seg.width;
        }
        ctx.save();
        ctx.beginPath();
        ctx.rect(unitStartX - 2, cy - fontSize, spec.totalWidth * activeFill + 4, fontSize * 2);
        ctx.clip();
        drawX = unitStartX;
        for (const seg of spec.segments) {
          ctx.font = `${weight} ${seg.isSub ? subSize : fontSize}px ${fontStack}`;
          ctx.fillStyle = colors.currentColor;
          const yOffset = seg.isSub ? fontSize * 0.22 : 0;
          ctx.fillText(seg.text, drawX, cy + yOffset);
          drawX += seg.width;
        }
        ctx.restore();
        cursorX = unitStartX + spec.totalWidth;
        continue;
      }

      const textColor = spec.state === 'done' ? colors.doneColor : colors.pendingColor;

      for (const seg of spec.segments) {
        ctx.font = `${weight} ${seg.isSub ? subSize : fontSize}px ${fontStack}`;
        ctx.fillStyle = textColor;
        const yOffset = seg.isSub ? fontSize * 0.22 : 0;
        ctx.fillText(seg.text, cursorX, cy + yOffset);
        cursorX += seg.width;
      }
    }
  };

  if (isLandscape && displayLayers.length > 1) {
    const innerW = width - padX * 2;
    const colW = innerW / displayLayers.length;
    displayLayers.forEach((layer, idx) => {
      const colLeft = padX + colW * idx;
      const cx = colLeft + colW / 2;

      if (idx > 0) {
        ctx.strokeStyle = dividerColor;
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(colLeft, focalTop + 34);
        ctx.lineTo(colLeft, focalTop + focalH - 34);
        ctx.stroke();
      }

      // Subtle column label at top of focal cell
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.font = `600 13px 'Noto Sans SC', sans-serif`;
      ctx.fillStyle = inkSub;
      ctx.fillText(getLayerTitleZh(layer), cx, focalTop + 28);

      const baseSize =
        layer === 'siddham' ? 46 : layer === 'iast' ? 30 : layer === 'devanagari' ? 42 : 40;
      drawDualColorLayerLine(layer, cx, focalCenterY + 10, colW - 36, baseSize);
    });
  } else {
    const rowStep = focalH / Math.max(1, displayLayers.length);
    displayLayers.forEach((layer, idx) => {
      const cy = focalTop + rowStep * (idx + 0.5);
      const baseSize =
        layer === 'siddham' ? 54 : layer === 'iast' ? 32 : layer === 'devanagari' ? 48 : 44;
      drawDualColorLayerLine(layer, width / 2, cy, width - padX * 2 - 40, baseSize);
    });
  }

  // 4. Bottom Voice Waveform + Live Recognized Subtitle + Watermark
  const bottomZoneY = height - (isLandscape ? 88 : 134);

  // Live recognized speech pill
  if (snap.recognizedSnippet.trim()) {
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.font = `500 ${isLandscape ? 16 : 19}px 'Noto Sans SC', sans-serif`;
    const recText = `念诵识别：${snap.recognizedSnippet.trim().slice(-24)}`;
    const pillW = Math.min(width - padX * 2, ctx.measureText(recText).width + 32);
    drawRoundedRect(ctx, width / 2 - pillW / 2, bottomZoneY - 46, pillW, 32, 16);
    ctx.fillStyle = isLight ? 'rgba(72, 96, 122, 0.10)' : 'rgba(255, 255, 255, 0.08)';
    ctx.fill();
    ctx.fillStyle = inkSub;
    ctx.fillText(recText, width / 2, bottomZoneY - 30, pillW - 24);
  }

  // Animated vocal waveform bars
  const barCount = Math.min(28, Math.max(12, snap.waveformBars.length || 20));
  const barW = isLandscape ? 6 : 7;
  const barGap = isLandscape ? 6 : 7;
  const totalWaveW = barCount * (barW + barGap) - barGap;
  const waveStartX = width / 2 - totalWaveW / 2;
  const waveCenterY = bottomZoneY + 14;
  for (let i = 0; i < barCount; i++) {
    const amp = snap.waveformBars[i] ?? snap.meterLevel * 0.5;
    const h = Math.max(5, Math.min(44, 6 + amp * 40));
    drawRoundedRect(ctx, waveStartX + i * (barW + barGap), waveCenterY - h / 2, barW, h, 3);
    ctx.fillStyle = amp > 0.18 ? colors.doneColor : isLight ? 'rgba(72,96,122,0.28)' : 'rgba(125,150,179,0.28)';
    ctx.fill();
  }

  // Footer timer (left) & brand watermark (right)
  const footerY = height - (isLandscape ? 28 : 44);
  ctx.font = `600 ${isLandscape ? 14 : 16}px 'Noto Sans SC', sans-serif`;
  ctx.fillStyle = inkSub;
  ctx.textAlign = 'left';
  ctx.fillText(`● 念诵录制 ${formatChantingDuration(snap.elapsedSec)}`, padX, footerY);
  ctx.textAlign = 'right';
  ctx.fillText('梵音宝典 · Sarva-Dhāraṇī-Kośa', width - padX, footerY);
}

/**
 * Manages live offscreen Canvas rendering + browser-native MediaRecorder capture
 * combining the rendered dual-color lyrics video track with the user's microphone audio track.
 */
export class ChantingVideoCanvasRecorder {
  private canvas: HTMLCanvasElement | null = null;
  private ctx: CanvasRenderingContext2D | null = null;
  private recorder: MediaRecorder | null = null;
  private chunks: Blob[] = [];
  private timerId: number | null = null;
  private latestSnapshot: ChantingVideoFrameSnapshot | null = null;
  private aspect: ChantingVideoAspect;
  private width: number;
  private height: number;
  private mimeInfo: { mimeType: string; extension: 'mp4' | 'webm' } | null = null;
  private paused = false;
  private active = false;
  private dharaniTitle = '';

  constructor(aspect: ChantingVideoAspect = '16:9') {
    this.aspect = aspect;
    this.width = aspect === '16:9' ? 1280 : 720;
    this.height = aspect === '16:9' ? 720 : 1280;
  }

  public start(
    audioStream: MediaStream,
    initialSnapshot: ChantingVideoFrameSnapshot
  ): boolean {
    if (typeof document === 'undefined' || typeof MediaRecorder === 'undefined') {
      return false;
    }
    const mimeInfo = pickSupportedVideoRecorderMimeType();
    if (!mimeInfo) return false;

    const canvas = document.createElement('canvas');
    canvas.width = this.width;
    canvas.height = this.height;
    const ctx = canvas.getContext('2d');
    if (!ctx || typeof canvas.captureStream !== 'function') {
      return false;
    }

    this.canvas = canvas;
    this.ctx = ctx;
    this.mimeInfo = mimeInfo;
    this.latestSnapshot = initialSnapshot;
    this.dharaniTitle = initialSnapshot.dharaniTitle;
    this.chunks = [];
    this.paused = false;

    // Paint initial frame immediately before MediaRecorder starts
    renderChantingVideoFrame(ctx, this.width, this.height, initialSnapshot, this.aspect);

    try {
      const videoStream = canvas.captureStream(24);
      const tracks: MediaStreamTrack[] = [
        ...videoStream.getVideoTracks(),
        ...audioStream.getAudioTracks(),
      ];
      const combined = new MediaStream(tracks);
      const recorder = new MediaRecorder(combined, {
        mimeType: mimeInfo.mimeType,
        videoBitsPerSecond: this.aspect === '16:9' ? 2_400_000 : 2_000_000,
        audioBitsPerSecond: 128_000,
      });

      recorder.ondataavailable = (ev: BlobEvent) => {
        if (ev.data && ev.data.size > 0) {
          this.chunks.push(ev.data);
        }
      };

      recorder.start(500);
      this.recorder = recorder;
      this.active = true;

      // ~16 fps steady repaint interval (smooth karaoke video without starving main-thread recognition)
      this.timerId = window.setInterval(() => {
        if (!this.active || this.paused || !this.ctx || !this.latestSnapshot) return;
        renderChantingVideoFrame(
          this.ctx,
          this.width,
          this.height,
          this.latestSnapshot,
          this.aspect
        );
      }, 62);

      return true;
    } catch {
      this.dispose();
      return false;
    }
  }

  public updateSnapshot(snapshot: ChantingVideoFrameSnapshot): void {
    this.latestSnapshot = snapshot;
    this.dharaniTitle = snapshot.dharaniTitle;
  }

  public updateTelemetry(
    waveformBars: readonly number[],
    meterLevel: number,
    elapsedSec: number,
    recognizedSnippet: string
  ): void {
    if (!this.latestSnapshot) return;
    this.latestSnapshot = {
      ...this.latestSnapshot,
      waveformBars,
      meterLevel,
      elapsedSec,
      recognizedSnippet,
    };
  }

  public pause(): void {
    this.paused = true;
    if (this.recorder && this.recorder.state === 'recording') {
      try {
        this.recorder.pause();
      } catch {
        // ignore browsers without pause support
      }
    }
  }

  public resume(): void {
    this.paused = false;
    if (this.recorder && this.recorder.state === 'paused') {
      try {
        this.recorder.resume();
      } catch {
        // ignore
      }
    }
  }

  public async stop(durationSec: number): Promise<RecordedChantingVideo | null> {
    this.active = false;
    if (this.timerId !== null) {
      window.clearInterval(this.timerId);
      this.timerId = null;
    }

    const recorder = this.recorder;
    const mimeInfo = this.mimeInfo;
    this.recorder = null;

    if (!recorder || !mimeInfo) {
      this.dispose();
      return null;
    }

    await new Promise<void>((resolve) => {
      const done = () => resolve();
      if (recorder.state === 'inactive') {
        resolve();
        return;
      }
      recorder.addEventListener('stop', done, { once: true });
      try {
        recorder.stop();
      } catch {
        resolve();
      }
      window.setTimeout(done, 1500);
    });

    const parts = this.chunks.slice();
    this.chunks = [];
    this.canvas = null;
    this.ctx = null;

    if (parts.length === 0) return null;
    const blob = new Blob(parts, { type: mimeInfo.mimeType });
    if (blob.size === 0) return null;

    const url =
      typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function'
        ? URL.createObjectURL(blob)
        : '';

    return {
      blob,
      url,
      mimeType: mimeInfo.mimeType,
      extension: mimeInfo.extension,
      fileName: buildChantingExportFileName(this.dharaniTitle, mimeInfo.extension),
      durationSec,
      width: this.width,
      height: this.height,
      sizeBytes: blob.size,
    };
  }

  public dispose(): void {
    this.active = false;
    if (this.timerId !== null) {
      window.clearInterval(this.timerId);
      this.timerId = null;
    }
    if (this.recorder && this.recorder.state !== 'inactive') {
      try {
        this.recorder.stop();
      } catch {
        // ignore
      }
    }
    this.recorder = null;
    this.chunks = [];
    this.canvas = null;
    this.ctx = null;
    this.latestSnapshot = null;
  }
}
