import fs from 'node:fs';
import path from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import App from '../../src/App';
import { AudioPlayerBar } from '../../src/components/audio/AudioPlayerBar';
import {
  extractReaderDisplayTitle,
  resolveCuratedClassicPicks,
  resolveEffectiveScriptConfig,
} from '../../src/core/reader/readingPresentation';
import { DEFAULT_SCRIPT_CONFIG } from '../../src/services/storage/storageService';
import { FIRST_SCREEN_CORPUS } from '../../src/data/firstScreenCorpus';
import type { PlaybackState } from '../../src/services/audio/sanskritAudioEngine';

const ROOT = path.resolve(__dirname, '../..');

const IDLE_PLAYBACK: PlaybackState = {
  isPlaying: false,
  isLoadingAudio: false,
  autoplayBlocked: false,
  currentVerseIndex: null,
  currentSyllableIndex: -1,
  currentSyllableInfo: null,
  currentSyllableModernZh: '',
  currentSyllableClassicalZh: '',
  verseProgress: 0,
  rate: 1,
  loopVerse: false,
  autoScroll: true,
  mode: 'neural-vits-48k',
  voice: 'male',
  omDroneActive: false,
  onnxStatus: 'idle',
};

describe('Digital Scriptorium UI Redesign', () => {
  it('extractReaderDisplayTitle shortens long Fangshan scroll titles while preserving full classical title', () => {
    const raw =
      '【DB1·房山】大佛頂如來廣放光明聚現大白傘盖遍覆三千界摩訶悉怛多鉢怛囉金剛無礙大道場最勝無比大威德金輪帝殊羅施都攝一切大明王陀羅尼經';
    const res = extractReaderDisplayTitle(raw);
    expect(res.shortTitle.length).toBeLessThan(30);
    expect(res.shortTitle).not.toContain('【DB1');
    expect(res.fullClassicalTitle).toContain('大佛頂如來廣放光明聚現大白傘盖遍覆三千界');
  });

  it('resolveEffectiveScriptConfig applies 3-mode progressive disclosure defaults cleanly', () => {
    const chantCfg = resolveEffectiveScriptConfig('chant', DEFAULT_SCRIPT_CONFIG, false, {});
    expect(chantCfg.showClassicalZh).toBe(true);
    expect(chantCfg.showModernPhoneticZh).toBe(true);
    expect(chantCfg.showSiddham).toBe(true);
    expect(chantCfg.showIast).toBe(true);
    expect(chantCfg.showDevanagari).toBe(false);
    expect(chantCfg.showIpa).toBe(false);
    expect(chantCfg.showProsodyMeter).toBe(false);
    expect(chantCfg.showWordGloss).toBe(false);
    expect(chantCfg.showRainbowLineGuide).toBe(false);

    const chantSoftOn = resolveEffectiveScriptConfig('chant', DEFAULT_SCRIPT_CONFIG, true, {});
    expect(chantSoftOn.showRainbowLineGuide).toBe(true);

    const studyCfg = resolveEffectiveScriptConfig('study', DEFAULT_SCRIPT_CONFIG, false, {});
    expect(studyCfg.showSiddham).toBe(true);
    expect(studyCfg.showDevanagari).toBe(true);
    expect(studyCfg.showIast).toBe(true);
    expect(studyCfg.showMeaningZh).toBe(true);
    expect(studyCfg.showIpa).toBe(false);

    const philologyCfg = resolveEffectiveScriptConfig('philology', DEFAULT_SCRIPT_CONFIG, false, {});
    expect(philologyCfg.showSiddham).toBe(true);
    expect(philologyCfg.showDevanagari).toBe(true);
    expect(philologyCfg.showIast).toBe(true);
    expect(philologyCfg.showIpa).toBe(true);
    expect(philologyCfg.showWordGloss).toBe(true);
    expect(philologyCfg.showProsodyMeter).toBe(true);
  });

  it('resolveCuratedClassicPicks locates classic mantras from first-screen corpus', () => {
    const picks = resolveCuratedClassicPicks(FIRST_SCREEN_CORPUS);
    expect(picks.length).toBeGreaterThanOrEqual(1);
    expect(picks.some((p) => p.labelZh.includes('大白伞盖'))).toBe(true);
  });

  it('renders App SSR with 3-mode bar, instant script layer chips, unified Flow view, Companion trigger, and streamlined sidebar without 4-box clutter', () => {
    const html = renderToStaticMarkup(React.createElement(App));
    expect(html).toContain('data-reading-mode="chant"');
    expect(html).toContain('data-view-layout="flow"');
    expect(html).toContain('id="reading-mode-chant"');
    expect(html).toContain('id="reading-mode-study"');
    expect(html).toContain('id="reading-mode-philology"');
    expect(html).toContain('id="reader-layout-flow"');
    expect(html).toContain('id="reader-layout-cards"');
    expect(html).toContain('逐句对照');
    expect(html).toContain('id="quick-script-toggle-showSiddham"');
    expect(html).toContain('id="quick-script-toggle-showIast"');
    expect(html).toContain('id="hero-companion-btn"');
    expect(html).toContain('id="sidebar-quick-classics-btn"');
    expect(html).not.toContain('sidebar-quick-collections');
    expect(html).toContain('class="google-search-kbd"');
    expect(html).toContain('id="full-dharani-combined-summary"');
    expect(html).toContain('id="btn-switch-to-verse-cards"');
    // Flow view should not duplicate individual VerseBlock cards below FullDharaniSummaryCard
    expect(html).not.toContain('id="verse-card-');
  });

  it('renders Floating Chanting Capsule without raw engineering jargon (sa.onnx / VITS / HF)', () => {
    const html = renderToStaticMarkup(
      React.createElement(AudioPlayerBar, {
        entryId: FIRST_SCREEN_CORPUS[0].id,
        dharaniTitleZh: FIRST_SCREEN_CORPUS[0].titleZh,
        verses: FIRST_SCREEN_CORPUS[0].verses,
        playbackState: IDLE_PLAYBACK,
        onPlayAll: () => {},
        onStop: () => {},
        onToggleLoop: () => {},
        onToggleAutoScroll: () => {},
        onChangeRate: () => {},
        onChangeMode: () => {},
        onSharePoster: () => {},
      })
    );
    expect(html).toContain('is-floating-capsule');
    expect(html).toContain('id="audio-bar-rate-cycle-btn"');
    expect(html).toContain('id="audio-bar-settings-toggle-btn"');
    expect(html).toContain('id="audio-bar-download-mp3-btn"');
    expect(html).toContain('id="audio-bar-download-wav-btn"');
    expect(html).toContain('清净原声 · 48kHz 神经梵音');
    expect(html).not.toContain('sa.onnx');
    expect(html).not.toContain('HF 云端');
  });

  it('code-splits initial theater-home.css in src/main.tsx, loads scriptorium.css last in App.tsx, and eliminates the 136px left script-label column', () => {
    const mainTsx = fs.readFileSync(path.join(ROOT, 'src/main.tsx'), 'utf8');
    expect(mainTsx).toContain("import './styles/theater-home.css';");
    expect(mainTsx).not.toContain("import './styles/scriptorium.css';");
    const appTsx = fs.readFileSync(path.join(ROOT, 'src/App.tsx'), 'utf8');
    const componentsIdx = appTsx.indexOf('./styles/components.css');
    const scriptoriumIdx = appTsx.indexOf('./styles/scriptorium.css');
    expect(scriptoriumIdx).toBeGreaterThan(-1);
    expect(scriptoriumIdx).toBeGreaterThan(componentsIdx);
    const css = fs.readFileSync(path.join(ROOT, 'src/styles/scriptorium.css'), 'utf8');
    expect(css).toContain('.reader-stage-shell.has-companion-open');
    expect(css).toContain('.reader-mode-bar');
    expect(css).toContain('.reader-companion-drawer');
    expect(css).toContain('.audio-bar-inner.is-floating-capsule');
    expect(css).toContain('.reader-unified-window .script-row');
    expect(css).toContain('flex-direction: column;');
  });
});
