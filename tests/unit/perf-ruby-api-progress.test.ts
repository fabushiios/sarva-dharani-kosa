import fs from 'node:fs';
import path from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import {
  annotateSiddhamStringWithIastRuby,
  resolveSiddhamAksharaIastRuby,
} from '../../src/core/sanskrit/translitPlaybackAlign';
import {
  buildTheaterParallelColumnsLayout,
  isIastRubyOverSiddhamActive,
} from '../../src/core/theater/theaterInterlinear';
import { FIRST_SCREEN_CORPUS_BASE as FIRST_SCREEN_CORPUS } from '../../src/data/firstScreenCorpusData';
import { FIRST_SCREEN_HOME_STUBS } from '../../src/data/firstScreenHomeStubs';
import { DouyinMantraTheater } from '../../src/components/theater/DouyinMantraTheater';
import { AudioPlayerBar } from '../../src/components/audio/AudioPlayerBar';
import { VerseBlock } from '../../src/components/reader/VerseBlock';
import { FullDharaniSummaryCard } from '../../src/components/reader/FullDharaniSummaryCard';
import { DEFAULT_SCRIPT_CONFIG } from '../../src/services/storage/storageService';
import type { PlaybackState } from '../../src/services/audio/sanskritAudioEngine';
import type { DatabaseGroupId } from '../../src/core/databases/databaseCatalog';
import { getBrowserOnnxProgress } from '../../src/services/audio/browserOnnxTtsEngine';

const ROOT = path.resolve(__dirname, '../..');

const BASE_PLAYBACK: PlaybackState = {
  isPlaying: false,
  isLoading: false,
  currentVerseIndex: 0,
  activeSyllableIndex: -1,
  currentSyllableInfo: null,
  progress: 0,
  rate: 0.9,
  isLooping: false,
  autoScroll: true,
  engineMode: 'neural-vits-male',
  activePlaybackSource: null,
  onnxStatus: 'idle',
  onnxProgress: {
    phase: 'idle',
    percent: 0,
    loadedBytes: 0,
    totalBytes: 0,
    voice: 'male',
    updatedAt: 0,
  },
  isPreloadingOnnx: false,
  isOfflineReady: false,
  cachedVerseCount: 0,
  neuralStatusMessage: '',
};

describe('Pillar 3 — Pinyin-Style IAST Directly Above Siddhaṃ Characters', () => {
  it('orthographically annotates Siddhaṃ akṣaras including stacked conjuncts, alternate-U 𑗜, candrabindu, and omits punctuation', () => {
    expect(resolveSiddhamAksharaIastRuby('𑖨')).toBe('ra');
    expect(resolveSiddhamAksharaIastRuby('𑖝𑖿𑖡')).toBe('tna');
    expect(resolveSiddhamAksharaIastRuby('𑖤𑗜')).toBe('bu');
    expect(resolveSiddhamAksharaIastRuby('𑖟𑖿𑖠')).toBe('ddha');
    expect(resolveSiddhamAksharaIastRuby('𑖭')).toBe('sa');
    expect(resolveSiddhamAksharaIastRuby('𑖝𑖿𑖝𑖿𑖪')).toBe('ttva');
    expect(resolveSiddhamAksharaIastRuby('𑖌𑖽')).toBe('oṃ');
    expect(resolveSiddhamAksharaIastRuby('𑗂')).toBe('');
    expect(resolveSiddhamAksharaIastRuby('𑗃')).toBe('');

    const parts = annotateSiddhamStringWithIastRuby('𑖡𑖦𑖾 𑖤𑗜𑖟𑖿𑖠 𑗂');
    const aksharas = parts.filter((p) => p.kind === 'akshara');
    expect(aksharas.map((p) => `${p.siddham}:${p.iast}`)).toEqual([
      '𑖡:na',
      '𑖦𑖾:maḥ',
      '𑖤𑗜:bu',
      '𑖟𑖿𑖠:ddha',
    ]);
    expect(parts.some((p) => p.kind === 'other' && p.siddham.includes('𑗂'))).toBe(true);
  });

  it('merges IAST into Siddhaṃ ruby column by default in Theater parallel mode, preserves companion IAST toggle, and preserves 4 columns when allowInlineIastRuby is false', () => {
    const layers = {
      showSiddham: true,
      showModernPhoneticZh: true,
      showIast: true,
      showClassicalZh: true,
      showDevanagari: false,
      showMeaningZh: false,
    };
    const presence = {
      siddham: true,
      phonetic: true,
      iast: true,
      classical: true,
      devanagari: true,
      meaning: true,
    };

    expect(isIastRubyOverSiddhamActive(layers, true)).toBe(true);
    expect(isIastRubyOverSiddhamActive({ ...layers, showIast: false }, true)).toBe(false);
    expect(isIastRubyOverSiddhamActive({ ...layers, showSiddham: false }, true)).toBe(false);
    expect(isIastRubyOverSiddhamActive(layers, false)).toBe(false);

    const merged = buildTheaterParallelColumnsLayout(layers, presence);
    expect(merged.expandedColumns.map((c) => c.id)).toEqual(['siddham', 'phonetic', 'classical']);
    expect(merged.rubyMergedColumn?.id).toBe('iast');

    // Recitation mode keeps standalone IAST column via allowInlineIastRuby: false
    const recitation = buildTheaterParallelColumnsLayout(layers, presence, {
      allowInlineIastRuby: false,
    });
    expect(recitation.expandedColumns.map((c) => c.id)).toEqual([
      'siddham',
      'phonetic',
      'iast',
      'classical',
    ]);
    expect(recitation.rubyMergedColumn).toBeNull();
  });

  it('renders Pinyin-style <ruby class="siddham-iast-ruby"> in Reader VerseBlock and FullDharaniSummaryCard when showIast is ON, and omits <ruby> when showIast is OFF', () => {
    const fangshan = FIRST_SCREEN_CORPUS[0];
    const verseHtmlOn = renderToStaticMarkup(
      React.createElement(VerseBlock, {
        verse: fangshan.verses[0],
        config: { ...DEFAULT_SCRIPT_CONFIG, showSiddham: true, showIast: true },
        isVersePlaying: false,
        autoScroll: false,
        onPlayVerse: () => {},
        onPlaySyllable: () => {},
        onOpenWordDetail: () => {},
      })
    );
    expect(verseHtmlOn).toContain('<ruby class="siddham-iast-ruby">');
    expect(verseHtmlOn).toContain('<rt class="siddham-iast-rt">');
    expect(verseHtmlOn).toContain('<span class="siddham-ruby-base">𑖤𑗜</span><rt class="siddham-iast-rt">bu</rt>');

    const verseHtmlOff = renderToStaticMarkup(
      React.createElement(VerseBlock, {
        verse: fangshan.verses[0],
        config: { ...DEFAULT_SCRIPT_CONFIG, showSiddham: true, showIast: false },
        isVersePlaying: false,
        autoScroll: false,
        onPlayVerse: () => {},
        onPlaySyllable: () => {},
        onOpenWordDetail: () => {},
      })
    );
    expect(verseHtmlOff).not.toContain('<ruby class="siddham-iast-ruby">');

    const summaryHtmlOn = renderToStaticMarkup(
      React.createElement(FullDharaniSummaryCard, {
        entry: fangshan,
        config: { ...DEFAULT_SCRIPT_CONFIG, showSiddham: true, showIast: true },
        onToggleBracketIast: () => {},
      })
    );
    expect(summaryHtmlOn).toContain('<ruby class="siddham-iast-ruby">');
    expect(summaryHtmlOn).toContain('<rt class="siddham-iast-rt">');

    const summaryHtmlOff = renderToStaticMarkup(
      React.createElement(FullDharaniSummaryCard, {
        entry: fangshan,
        config: { ...DEFAULT_SCRIPT_CONFIG, showSiddham: true, showIast: false },
        onToggleBracketIast: () => {},
      })
    );
    expect(summaryHtmlOff).not.toContain('<ruby class="siddham-iast-ruby">');
  });
});

describe('Pillar 2 — Live Sanskrit Voice Model Loading Progress During API Playback', () => {
  it('exposes streaming download progress telemetry in browserOnnxTtsEngine', () => {
    const initial = getBrowserOnnxProgress('male');
    expect(initial.voice).toBe('male');
    expect(initial.percent).toBeGreaterThanOrEqual(0);
    expect(initial.percent).toBeLessThanOrEqual(100);

    const engineSrc = fs.readFileSync(
      path.join(ROOT, 'src/services/audio/browserOnnxTtsEngine.ts'),
      'utf8'
    );
    expect(engineSrc).toContain('resp.body.getReader()');
    expect(engineSrc).toContain('subscribeBrowserOnnxProgress');
    expect(engineSrc).toContain("phase: 'downloading'");
    expect(engineSrc).toContain("phase: 'compiling'");
  });

  it('displays live Sanskrit voice model progress bar in DouyinMantraTheater during API playback/loading and hides it once ONNX is ready', () => {
    const active = FIRST_SCREEN_CORPUS[0];
    const dbCounts = new Map<DatabaseGroupId, number>([['db1_fangshan', 1]]);

    const renderWithPlayback = (
      playbackState: PlaybackState,
      mode: 'parallel' | 'stacked' = 'parallel'
    ) =>
      renderToStaticMarkup(
        React.createElement(DouyinMantraTheater, {
          activeEntry: active,
          allEntries: [active],
          canonCatalog: [],
          dbCounts,
          activeDatabaseId: 'db1_fangshan',
          onSelectDatabaseId: () => {},
          onSelectEntry: () => {},
          bookmarkedIds: new Set<string>(),
          onToggleBookmark: () => {},
          scriptConfig: DEFAULT_SCRIPT_CONFIG,
          onScriptConfigChange: () => {},
          playbackState,
          onStopPlayback: () => {},
          onPlaySingleSyllable: () => {},
          onRequestShare: () => {},
          onSelectSearchSuggestion: () => {},
          onSubmitFullSearch: () => {},
          onSwitchToScriptorium: () => {},
          onAskBuddhistAiFull: () => {},
          theme: 'dark',
          onToggleTheme: () => {},
          initialViewMode: 'fullscreen',
          overrideStageLayoutMode: mode,
        })
      );

    const apiPlayingState: PlaybackState = {
      ...BASE_PLAYBACK,
      isPlaying: true,
      activePlaybackSource: 'api',
      onnxStatus: 'loading',
      onnxProgress: {
        phase: 'downloading',
        percent: 58,
        loadedBytes: 11.4 * 1024 * 1024,
        totalBytes: 20.0 * 1024 * 1024,
        voice: 'male',
        updatedAt: Date.now(),
      },
    };

    const desktopHtml = renderWithPlayback(apiPlayingState, 'parallel');
    expect(desktopHtml).toContain('id="theater-sanskrit-model-progress"');
    expect(desktopHtml).toContain('role="progressbar"');
    expect(desktopHtml).toContain('aria-valuenow="58"');
    expect(desktopHtml).toContain('58%');
    expect(desktopHtml).toContain('(11.4/20.0 MB)');
    expect(desktopHtml).toContain('加载梵音模型');
    expect(desktopHtml).toContain('云端梵音 API 朗读中');

    const mobileHtml = renderWithPlayback(apiPlayingState, 'stacked');
    expect(mobileHtml).toContain('id="theater-sanskrit-model-progress"');
    expect(mobileHtml).toContain('58%');

    const readyState: PlaybackState = {
      ...BASE_PLAYBACK,
      isPlaying: true,
      activePlaybackSource: 'local-onnx',
      onnxStatus: 'ready',
      onnxProgress: {
        phase: 'ready',
        percent: 100,
        loadedBytes: 20 * 1024 * 1024,
        totalBytes: 20 * 1024 * 1024,
        voice: 'male',
        updatedAt: Date.now(),
      },
    };
    const readyHtml = renderWithPlayback(readyState, 'parallel');
    expect(readyHtml).not.toContain('id="theater-sanskrit-model-progress"');
  });

  it('displays live Sanskrit model progress bar in Scriptorium AudioPlayerBar during API playback and hides when local ONNX is ready', () => {
    const apiPlayback: PlaybackState = {
      ...BASE_PLAYBACK,
      isPlaying: true,
      activePlaybackSource: 'api',
      onnxStatus: 'loading',
      onnxProgress: {
        phase: 'compiling',
        percent: 93,
        loadedBytes: 19.8 * 1024 * 1024,
        totalBytes: 19.8 * 1024 * 1024,
        voice: 'male',
        updatedAt: Date.now(),
      },
    };

    const htmlApi = renderToStaticMarkup(
      React.createElement(AudioPlayerBar, {
        dharaniTitleZh: '大佛顶大白伞盖陀罗尼',
        playbackState: apiPlayback,
        onPlayAll: () => {},
        onStop: () => {},
        onToggleLoop: () => {},
        onToggleAutoScroll: () => {},
        onChangeRate: () => {},
        onChangeMode: () => {},
      })
    );
    expect(htmlApi).toContain('id="audio-bar-api-model-progress"');
    expect(htmlApi).toContain('role="progressbar"');
    expect(htmlApi).toContain('aria-valuenow="93"');
    expect(htmlApi).toContain('93%');

    const htmlReady = renderToStaticMarkup(
      React.createElement(AudioPlayerBar, {
        dharaniTitleZh: '大佛顶大白伞盖陀罗尼',
        playbackState: {
          ...apiPlayback,
          activePlaybackSource: 'local-onnx',
          onnxStatus: 'ready',
        },
        onPlayAll: () => {},
        onStop: () => {},
        onToggleLoop: () => {},
        onToggleAutoScroll: () => {},
        onChangeRate: () => {},
        onChangeMode: () => {},
      })
    );
    expect(htmlReady).not.toContain('id="audio-bar-api-model-progress"');
  });
});

describe('Pillar 1 — Theoretical-Limit First-Load Speed Architecture', () => {
  it('keeps initial boot path free of opencc-js, core-sanskrit, heavy MantraWheelSvg, and 1.6 MB Sarva Rare Han forced font loads', () => {
    expect(FIRST_SCREEN_HOME_STUBS.length).toBeGreaterThanOrEqual(30);

    const fastBootSrc = fs.readFileSync(path.join(ROOT, 'src/TheaterFastBoot.tsx'), 'utf8');
    expect(fastBootSrc).toContain("from './services/storage/lightPrefsStorage'");
    expect(fastBootSrc).not.toContain("from './services/storage/storageService'");
    expect(fastBootSrc).toContain("from './data/firstScreenHomeStubs'");
    expect(fastBootSrc).not.toContain("from './data/firstScreenCorpusData'");

    const discoverySrc = fs.readFileSync(
      path.join(ROOT, 'src/components/theater/TheaterDiscoveryHome.tsx'),
      'utf8'
    );
    expect(discoverySrc).toContain("from './MantraWheelSvg'");

    const wheelSrc = fs.readFileSync(
      path.join(ROOT, 'src/components/theater/MantraWheelSvg.tsx'),
      'utf8'
    );
    expect(wheelSrc).not.toContain("from '../audio/usePlaybackSelector'");
    expect(wheelSrc).not.toContain('sanskritAudioEngine');
    expect(wheelSrc).not.toContain('document.fonts.load(\'400 16px "Sarva Rare Han"\')');
    expect(wheelSrc).not.toContain('document.fonts.load(\'400 16px "Gentium Plus"\')');

    const tokensCss = fs.readFileSync(path.join(ROOT, 'src/styles/tokens.css'), 'utf8');
    const cjkSansIdx = tokensCss.indexOf("'Noto Sans CJK SC'");
    const rareHanSansIdx = tokensCss.indexOf("'Sarva Rare Han'", cjkSansIdx);
    expect(cjkSansIdx).toBeGreaterThan(-1);
    expect(rareHanSansIdx).toBeGreaterThan(cjkSansIdx);
  });

  it('configures non-blocking index.html fonts/probes, HTTP 103 Early Hints in vite.config.ts, and navigationPreload in sw.js', () => {
    const indexHtml = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
    expect(indexHtml).toMatch(
      /rel="preload"[^>]*href="\/fonts\/NotoSansSiddham-Regular\.woff2"[^>]*fetchpriority="high"/
    );
    expect(indexHtml).toMatch(/rel="prefetch"[^>]*href="\/fonts\/GentiumPlus-Regular\.woff2"/);
    expect(indexHtml).not.toMatch(/rel="preload"[^>]*href="\/fonts\/GentiumPlus-Regular\.woff2"/);
    expect(indexHtml).toContain("window.addEventListener('load', function () {");
    expect(indexHtml).toContain('/edge-probe.json');

    const viteConfig = fs.readFileSync(path.join(ROOT, 'vite.config.ts'), 'utf8');
    expect(viteConfig).toContain("return 'vendor-react';");
    expect(viteConfig).toContain("return 'vendor-icons';");
    expect(viteConfig).toContain('rel=preload; as=style');
    expect(viteConfig).toContain('rel=preload; as=script; crossorigin');

    const swJs = fs.readFileSync(path.join(ROOT, 'public/sw.js'), 'utf8');
    expect(swJs).toContain('navigationPreload');
    expect(swJs).toContain('event.preloadResponse');
  });
});
