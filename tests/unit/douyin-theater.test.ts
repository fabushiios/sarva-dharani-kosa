import { describe, it, expect } from 'vitest';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import fs from 'node:fs';
import path from 'node:path';
import { FIRST_SCREEN_CORPUS } from '../../src/data/firstScreenCorpus';
import {
  THEATER_CHANNELS,
  buildTheaterFeedPlaylist,
  resolveTheaterVerseDisplay,
} from '../../src/core/theater/theaterFeed';
import { registerCatalogStubHint } from '../../src/core/corpus/catalogIndexTypes';
import {
  loadExperienceMode,
  loadTheme,
} from '../../src/services/storage/storageService';
import { DouyinMantraTheater } from '../../src/components/theater/DouyinMantraTheater';
import { Header } from '../../src/components/layout/Header';
import type { DharaniEntry, ScriptVisibilityConfig } from '../../src/types/kosaTypes';
import type { PlaybackState } from '../../src/services/audio/sanskritAudioEngine';
import type { DatabaseGroupId } from '../../src/core/databases/databaseCatalog';

const ROOT = path.resolve(__dirname, '../..');

const DEFAULT_SCRIPTS: ScriptVisibilityConfig = {
  showFullCombinedSummary: true,
  showSiddham: true,
  showDevanagari: false,
  showIast: true,
  showIpa: false,
  showProsodyMeter: false,
  showClassicalZh: true,
  showModernPhoneticZh: true,
  showPhoneticIastBracket: false,
  showMeaningZh: false,
  showMeaningEn: false,
  showWordGloss: false,
};

const IDLE_PLAYBACK: PlaybackState = {
  isPlaying: false,
  isLoadingAudio: false,
  currentVerseIndex: null,
  currentSyllableIndex: -1,
  currentSyllableInfo: null,
  currentSyllableModernZh: '',
  progress: 0,
  rate: 1,
  loopVerse: false,
  autoScroll: true,
  mode: 'onnx_mms',
  voice: 'male',
  activeEngine: 'idle',
  onnxStatus: 'idle',
  onnxLoadPercent: 0,
  droneEnabled: false,
  autoplayBlocked: false,
};

describe('Douyin Immersive Mantra Theater', () => {
  it('keeps SSR storage defaults non-breaking (scriptorium & light in Node)', () => {
    expect(loadExperienceMode()).toBe('scriptorium');
    expect(loadTheme()).toBe('light');
  });

  it('builds deduplicated swipeable playlists across all 4 channels including unhydrated cloud stubs', () => {
    const sample = FIRST_SCREEN_CORPUS[0];
    expect(sample).toBeTruthy();

    const syntheticStub: DharaniEntry = {
      ...sample,
      id: 'stub-db3-test-mantra',
      titleZh: '云端测试陀罗尼',
      provenance: {
        ...sample.provenance,
        databaseId: 'db3_dsbc_gretil',
      },
      verses: [],
    };
    registerCatalogStubHint(syntheticStub, {
      verseCount: 12,
      hasSanskrit: true,
    });

    const combined = [...FIRST_SCREEN_CORPUS, syntheticStub];
    const recommend = buildTheaterFeedPlaylist({
      channel: 'recommend',
      allEntries: combined,
      activeDatabaseId: 'db1_fangshan',
      bookmarkedIds: new Set([sample.id]),
      pinnedEntry: sample,
    });
    expect(recommend.length).toBeGreaterThanOrEqual(2);
    expect(recommend[0].id).toBe(sample.id);
    expect(new Set(recommend.map((e) => e.id)).size).toBe(recommend.length);
    expect(recommend.some((e) => e.id === syntheticStub.id)).toBe(true);

    const dbOnly = buildTheaterFeedPlaylist({
      channel: 'database',
      allEntries: combined,
      activeDatabaseId: 'db3_dsbc_gretil',
      bookmarkedIds: new Set(),
    });
    expect(dbOnly.some((e) => e.id === syntheticStub.id)).toBe(true);
    expect(dbOnly.every((e) => e.provenance.databaseId === 'db3_dsbc_gretil' || e.id.startsWith('db3'))).toBe(true);

    const bookmarks = buildTheaterFeedPlaylist({
      channel: 'bookmarks',
      allEntries: combined,
      activeDatabaseId: 'all',
      bookmarkedIds: new Set([sample.id]),
    });
    expect(bookmarks.map((e) => e.id)).toEqual([sample.id]);

    const classics = buildTheaterFeedPlaylist({
      channel: 'classics',
      allEntries: combined,
      activeDatabaseId: 'all',
      bookmarkedIds: new Set(),
    });
    expect(classics.length).toBeGreaterThanOrEqual(1);
    expect(THEATER_CHANNELS.map((c) => c.id)).toEqual([
      'recommend',
      'classics',
      'database',
      'bookmarks',
    ]);
  });

  it('resolves clean multi-script verse display fields for the living lyrics stage', () => {
    const firstVerse = FIRST_SCREEN_CORPUS[0].verses[0];
    const display = resolveTheaterVerseDisplay(firstVerse, false);
    expect(display.iast.length).toBeGreaterThan(0);
    expect(display.siddham.length).toBeGreaterThan(0);
    expect(display.modernPhoneticZh.length).toBeGreaterThan(0);
  });

  it('renders complete Douyin theater stage, right action rail, scrubber, and scriptorium exit in both dark & light themes', () => {
    const active = FIRST_SCREEN_CORPUS[0];
    const dbCounts = new Map<DatabaseGroupId, number>([['db1_fangshan', FIRST_SCREEN_CORPUS.length]]);

    const renderMode = (theme: 'dark' | 'light') =>
      renderToStaticMarkup(
        React.createElement(DouyinMantraTheater, {
          activeEntry: active,
          allEntries: FIRST_SCREEN_CORPUS,
          canonCatalog: [],
          dbCounts,
          activeDatabaseId: 'db1_fangshan',
          onSelectDatabaseId: () => {},
          onSelectEntry: () => {},
          bookmarkedIds: new Set<string>(),
          onToggleBookmark: () => {},
          scriptConfig: DEFAULT_SCRIPTS,
          onScriptConfigChange: () => {},
          playbackState: IDLE_PLAYBACK,
          onStopPlayback: () => {},
          onPlaySingleSyllable: () => {},
          onRequestShare: () => {},
          onSelectSearchSuggestion: () => {},
          onSubmitFullSearch: () => {},
          onSwitchToScriptorium: () => {},
          onAskBuddhistAiFull: () => {},
          theme,
          onToggleTheme: () => {},
        })
      );

    const darkHtml = renderMode('dark');
    expect(darkHtml).toContain('data-theme-mode="dark"');
    expect(darkHtml).toContain('id="theater-video-stage"');
    expect(darkHtml).toContain('id="theater-video-scrubber"');
    expect(darkHtml).toContain('id="btn-switch-to-scriptorium"');
    expect(darkHtml).toContain('id="btn-switch-to-scriptorium-mobile"');
    expect(darkHtml).toContain('id="theater-theme-toggle-btn"');
    expect(darkHtml).toContain('id="theater-mobile-search-btn"');
    for (const actionId of [
      'theater-action-library',
      'theater-action-bookmark',
      'theater-action-scroll',
      'theater-action-merits',
      'theater-action-ai',
      'theater-action-share',
      'theater-action-disc',
    ]) {
      expect(darkHtml).toContain(`id="${actionId}"`);
    }
    for (const ch of THEATER_CHANNELS) {
      expect(darkHtml).toContain(ch.labelZh);
    }
    expect(darkHtml).not.toContain('audio-onnx-ready-dot');

    const lightHtml = renderMode('light');
    expect(lightHtml).toContain('data-theme-mode="light"');
  });

  it('renders quick-return Douyin Theater button in Header while preserving SEO/AI links & popover', () => {
    const html = renderToStaticMarkup(
      React.createElement(Header, {
        searchQuery: '',
        onSearchChange: () => {},
        allEntries: FIRST_SCREEN_CORPUS,
        canonCatalogCount: 0,
        onSelectSuggestion: () => {},
        activeTab: 'canon-reader',
        onTabChange: () => {},
        theme: 'dark',
        onToggleTheme: () => {},
        onEnterTheaterMode: () => {},
      })
    );
    expect(html).toContain('id="header-theater-mode-btn"');
    expect(html).toContain('抖音剧场');
    expect(html).toContain('id="header-buddhist-ai-shortcut"');
    expect(html).toContain('id="header-seo-encyclopedia-link"');
    expect(html).toContain('header-tools-popover');
  });

  it('loads theater.css after scriptorium.css and includes dark-default pre-paint boot script', () => {
    const mainTsx = fs.readFileSync(path.join(ROOT, 'src/main.tsx'), 'utf8');
    const scriptoriumIdx = mainTsx.indexOf("./styles/scriptorium.css");
    const theaterIdx = mainTsx.indexOf("./styles/theater.css");
    expect(scriptoriumIdx).toBeGreaterThan(-1);
    expect(theaterIdx).toBeGreaterThan(scriptoriumIdx);

    const indexHtml = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
    expect(indexHtml).toContain("sarva_dharani_theme_v1");
    expect(indexHtml).toContain("document.documentElement.setAttribute('data-theme', mode)");
  });
});
