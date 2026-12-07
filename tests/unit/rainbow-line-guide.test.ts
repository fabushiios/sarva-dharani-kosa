import { describe, expect, it } from 'vitest';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  RAINBOW_CYCLE_LENGTH,
  areVisualLineBandsEqual,
  computeVisualLineBands,
  type RawRectBox,
} from '../../src/core/dom/visualLineMeasure';
import { FullDharaniSummaryCard } from '../../src/components/reader/FullDharaniSummaryCard';
import { ScriptControlBar } from '../../src/components/reader/ScriptControlBar';
import { DharaniShareModal } from '../../src/components/share/DharaniShareModal';
import { DEFAULT_SCRIPT_CONFIG } from '../../src/services/storage/storageService';
import { TWELVE_DATABASES_ADAPTED_DHARANIS } from '../../src/data/kosa-corpus/twelve-databases-adapter';
import {
  buildDefaultPosterLayers,
  POSTER_RAINBOW_CYCLE_LENGTH,
  resolvePosterRainbowColors,
} from '../../src/services/share/sharePosterRenderer';
import type { ScriptVisibilityConfig } from '../../src/types/kosaTypes';

function makeRect(top: number, height: number, left = 10, width = 80): RawRectBox {
  return {
    top,
    bottom: top + height,
    left,
    right: left + width,
    width,
    height,
  };
}

describe('visualLineMeasure — Drift-Free Rainbow Line Band Engine', () => {
  it('returns empty bands for single-line blocks so short mantras stay clean', () => {
    const rects: RawRectBox[] = [
      makeRect(108, 19, 20, 60),
      makeRect(112, 14, 82, 16), // subscript .phon-sub
      makeRect(110, 15, 102, 18), // clause number
    ];
    const bands = computeVisualLineBands(rects, 100, 36, 16.5, 30);
    expect(bands).toEqual([]);
  });

  it('clusters main text, .phon-sub subscripts, and .summary-verse-num onto the exact same line with zero phantom splits', () => {
    const containerTop = 200;
    const lineStep = 31;
    const rects: RawRectBox[] = [];

    for (let line = 0; line < 18; line++) {
      const baseTop = containerTop + 8 + line * lineStep;
      // Main CJK syllables across the line
      rects.push(makeRect(baseTop, 19, 16, 120));
      // Sub-syllabic .phon-sub shifted slightly down (bottom: -0.12em)
      rects.push(makeRect(baseTop + 5, 14, 138, 12));
      // Red clause number .summary-verse-num
      rects.push(makeRect(baseTop + 3, 15, 156, 20));
      // Second text fragment on same visual line
      rects.push(makeRect(baseTop, 19, 184, 150));
    }

    const containerHeight = 16 + 18 * lineStep;
    const bands = computeVisualLineBands(rects, containerTop, containerHeight, 16.5, lineStep);

    expect(bands).toHaveLength(18);
    expect(RAINBOW_CYCLE_LENGTH).toBe(6);

    // Every adjacent pair and every consecutive triplet (and every 6-line window) has strictly distinct colors
    for (let i = 0; i < bands.length; i++) {
      expect(bands[i].lineIndex).toBe(i);
      expect(bands[i].colorIndex).toBe(i % RAINBOW_CYCLE_LENGTH);
      if (i > 0) {
        expect(bands[i].colorIndex).not.toBe(bands[i - 1].colorIndex);
        expect(bands[i].top).toBeGreaterThanOrEqual(bands[i - 1].top + bands[i - 1].height);
      }
      if (i > 0 && i < bands.length - 1) {
        // Adjacent two lines and the middle line all have pairwise distinct colors
        const triplet = new Set([
          bands[i - 1].colorIndex,
          bands[i].colorIndex,
          bands[i + 1].colorIndex,
        ]);
        expect(triplet.size).toBe(3);
      }
      expect(bands[i].top).toBeGreaterThanOrEqual(0);
      expect(bands[i].top + bands[i].height).toBeLessThanOrEqual(containerHeight);
    }
  });

  it('remains 100% drift-free over 80 lines even when Siddhaṃ conjuncts create irregular line heights', () => {
    const containerTop = 50;
    const rects: RawRectBox[] = [];
    const expectedMidYs: number[] = [];

    let cursorY = containerTop + 8;
    for (let line = 0; line < 80; line++) {
      // Every 7th line has a tall stacked Siddhaṃ conjunct (+9px taller line box)
      const glyphHeight = line % 7 === 0 ? 31 : 22;
      const lineAdvance = line % 7 === 0 ? 48 : 37;
      rects.push(makeRect(cursorY, glyphHeight, 12, 220));
      rects.push(makeRect(cursorY + 4, 15, 240, 22));
      expectedMidYs.push(cursorY - containerTop + glyphHeight / 2);
      cursorY += lineAdvance;
    }

    const containerHeight = cursorY - containerTop + 10;
    const bands = computeVisualLineBands(rects, containerTop, containerHeight, 22, 40);

    expect(bands).toHaveLength(80);
    // Every single line's text midpoint must sit strictly inside its own rainbow band
    for (let i = 0; i < 80; i++) {
      const midY = expectedMidYs[i];
      expect(midY).toBeGreaterThan(bands[i].top);
      expect(midY).toBeLessThan(bands[i].top + bands[i].height);
    }
  });

  it('areVisualLineBandsEqual avoids unnecessary re-renders within 0.5px tolerance', () => {
    const a = [
      { lineIndex: 0, colorIndex: 0, top: 4, height: 29 },
      { lineIndex: 1, colorIndex: 1, top: 34.5, height: 29 },
    ];
    const almostSame = [
      { lineIndex: 0, colorIndex: 0, top: 4.5, height: 29 },
      { lineIndex: 1, colorIndex: 1, top: 34.5, height: 29.5 },
    ];
    const shifted = [
      { lineIndex: 0, colorIndex: 0, top: 4, height: 29 },
      { lineIndex: 1, colorIndex: 1, top: 36, height: 29 },
    ];
    expect(areVisualLineBandsEqual(a, almostSame)).toBe(true);
    expect(areVisualLineBandsEqual(a, shifted)).toBe(false);
  });
});

describe('Rainbow Line Guide UI & Config Integration', () => {
  const baseConfig: ScriptVisibilityConfig = {
    ...DEFAULT_SCRIPT_CONFIG,
    showProsodyMeter: false,
    showWordGloss: false,
  };

  it('enables showRainbowLineGuide by default in DEFAULT_SCRIPT_CONFIG', () => {
    expect(DEFAULT_SCRIPT_CONFIG.showRainbowLineGuide).toBe(true);
  });

  it('renders rainbow toggle button & enabled RainbowLineGuide hosts in FullDharaniSummaryCard (standard + strict Chinese-only views)', () => {
    const entry = TWELVE_DATABASES_ADAPTED_DHARANIS.find((e) =>
      e.id.includes('pF28p0113a1901')
    );
    expect(entry).toBeDefined();

    const htmlOn = renderToStaticMarkup(
      React.createElement(FullDharaniSummaryCard, {
        entry: entry!,
        config: { ...baseConfig, showRainbowLineGuide: true },
        onToggleBracketIast: () => {},
        onToggleRainbowLineGuide: () => {},
        onPlayVerse: () => {},
      })
    );
    expect(htmlOn).toContain('id="summary-toggle-rainbow-lines-btn"');
    expect(htmlOn).toContain('彩虹防串行：开');
    expect(htmlOn).toContain('rainbow-guide-host is-rainbow-enabled');

    const htmlOff = renderToStaticMarkup(
      React.createElement(FullDharaniSummaryCard, {
        entry: entry!,
        config: { ...baseConfig, showRainbowLineGuide: false },
        onToggleBracketIast: () => {},
        onToggleRainbowLineGuide: () => {},
        onPlayVerse: () => {},
      })
    );
    expect(htmlOff).toContain('彩虹防串行：关');
    expect(htmlOff).not.toContain('is-rainbow-enabled');

    const htmlStrict = renderToStaticMarkup(
      React.createElement(FullDharaniSummaryCard, {
        entry: entry!,
        config: { ...baseConfig, hideDerivedReference: true, showRainbowLineGuide: true },
        onToggleBracketIast: () => {},
        onToggleHideDerivedReference: () => {},
        onToggleRainbowLineGuide: () => {},
      })
    );
    expect(htmlStrict).toContain('id="summary-toggle-rainbow-lines-btn"');
    expect(htmlStrict).toContain('彩虹防串行：开');
    expect(htmlStrict).toContain('rainbow-guide-host is-rainbow-enabled');
  });

  it('renders rainbow toggle pill in ScriptControlBar', () => {
    const html = renderToStaticMarkup(
      React.createElement(ScriptControlBar, {
        config: baseConfig,
        onChange: () => {},
        hasSiddhamInterlinear: false,
        interlinearCount: 0,
        readerSubMode: 'verses',
        onReaderSubModeChange: () => {},
      })
    );
    expect(html).toContain('id="toggle-script-showRainbowLineGuide"');
    expect(html).toContain('彩虹防串行');
  });

  it('enables rainbow poster backgrounds by default and guarantees 6 distinct hues across both themes', () => {
    expect(buildDefaultPosterLayers(false).showRainbowLineGuide).toBe(true);
    expect(buildDefaultPosterLayers(true).showRainbowLineGuide).toBe(true);
    expect(POSTER_RAINBOW_CYCLE_LENGTH).toBe(6);

    for (const theme of ['xuan-light', 'sutra-dark'] as const) {
      const fills = new Set<string>();
      const edges = new Set<string>();
      for (let i = 0; i < 18; i++) {
        const c = resolvePosterRainbowColors(theme, i);
        expect(c.colorIndex).toBe(i % POSTER_RAINBOW_CYCLE_LENGTH);
        if (i < POSTER_RAINBOW_CYCLE_LENGTH) {
          fills.add(c.fill);
          edges.add(c.edge);
        }
        if (i > 0) {
          const prev = resolvePosterRainbowColors(theme, i - 1);
          expect(c.fill).not.toBe(prev.fill);
          expect(c.edge).not.toBe(prev.edge);
        }
        if (i > 0 && i < 17) {
          const prev = resolvePosterRainbowColors(theme, i - 1);
          const next = resolvePosterRainbowColors(theme, i + 1);
          expect(new Set([prev.fill, c.fill, next.fill]).size).toBe(3);
        }
      }
      expect(fills.size).toBe(POSTER_RAINBOW_CYCLE_LENGTH);
      expect(edges.size).toBe(POSTER_RAINBOW_CYCLE_LENGTH);
    }
  });

  it('renders rainbow toggle control in DharaniShareModal inheriting reader config', () => {
    const entry = TWELVE_DATABASES_ADAPTED_DHARANIS.find((e) =>
      e.id.includes('pF28p0113a1901')
    );
    expect(entry).toBeDefined();

    const idlePlayback = {
      isPlaying: false,
      currentVerseIndex: null,
      currentSyllableIndex: null,
      currentSyllableInfo: null,
      currentSyllableClassicalZh: '',
      currentSyllableModernZh: '',
      syllableProgress: 0,
      verseProgress: 0,
      rate: 1,
      loopVerse: false,
      autoScroll: true,
      mode: 'neural-vits-48k' as const,
      voice: 'male' as const,
      omDroneActive: false,
      backendOnline: true,
    };

    const htmlOn = renderToStaticMarkup(
      React.createElement(DharaniShareModal, {
        entry: entry!,
        scriptConfig: { ...baseConfig, showRainbowLineGuide: true },
        playbackState: idlePlayback,
        theme: 'light',
        onClose: () => {},
      })
    );
    expect(htmlOn).toContain('id="share-toggle-rainbow-lines-btn"');
    expect(htmlOn).toContain('彩虹防串行：开');

    const htmlOff = renderToStaticMarkup(
      React.createElement(DharaniShareModal, {
        entry: entry!,
        scriptConfig: { ...baseConfig, showRainbowLineGuide: false },
        playbackState: idlePlayback,
        theme: 'light',
        onClose: () => {},
      })
    );
    expect(htmlOff).toContain('id="share-toggle-rainbow-lines-btn"');
    expect(htmlOff).toContain('彩虹防串行：关');
  });
});
