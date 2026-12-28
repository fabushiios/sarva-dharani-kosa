import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { FIRST_SCREEN_CORPUS } from '../../src/data/firstScreenCorpus';
import type { DharaniEntry } from '../../src/types/kosaTypes';
import {
  alignTranscriptToChantingLine,
  buildChantingLineTarget,
  buildProgressFromCount,
  createInitialLineProgress,
  findMultiLineLookaheadMatch,
  getMandarinPinyinsForChar,
  matchNextLineLookahead,
  scorePinyinSimilarity,
  splitModernPhoneticCoreAndSub,
} from '../../src/core/chanting/chantingAlignmentEngine';
import {
  calibrateAcousticTempo,
  createAcousticDetectorState,
  extractAcousticFrameFromAnalyser,
  resetAcousticLineTracking,
  stepAcousticSyllableDetector,
} from '../../src/core/chanting/acousticSyllableDetector';
import {
  buildSemanticTheaterVerseSegments,
  type TheaterStageLayerFlags,
} from '../../src/core/theater/theaterInterlinear';
import { resolveTheaterVerseDisplay } from '../../src/core/theater/theaterFeed';
import {
  buildChantingExportFileName,
  formatChantingDuration,
} from '../../src/services/chanting/chantingVideoRecorder';
import {
  encodeRecordedChantingToWav,
  LiveChantingController,
  mergeInt16ChunksToFloat32,
  type CompletedChantingRecording,
} from '../../src/services/chanting/liveChantingController';
import {
  findNextChantableCollectionEpisode,
  isCollectionEpisodeChantingTargetReady,
  resolveChantingCompletionAction,
} from '../../src/core/chanting/chantingCompletionPolicy';
import {
  clampEntryScopedFocus,
  resolveEntryScopedFocus,
} from '../../src/core/theater/theaterPlaybackPolicy';
import { PhoneticChantSession } from '../../src/core/chanting/phonetic/phoneticChantSession';
import { chantingTargetToLexicon } from '../../src/services/chanting/phoneticChantingEngine';
import type { TheaterSutraCollection } from '../../src/core/theater/theaterSmartFacets';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { ChantingBottomControls } from '../../src/components/chanting/ChantingBottomControls';
import { DouyinMantraTheater } from '../../src/components/theater/DouyinMantraTheater';
import { fuseSpeechProbability } from '../../src/core/chanting/phonetic/acousticSpeechGate';
import { DEFAULT_SCRIPT_CONFIG } from '../../src/services/storage/storageService';
import type { PlaybackState } from '../../src/services/audio/sanskritAudioEngine';

const IDLE_PLAYBACK: PlaybackState = {
  isPlaying: false,
  isLoadingAudio: false,
  currentVerseIndex: null,
  currentSyllableIndex: null,
  currentSyllableIast: null,
  currentSyllableModernZh: null,
  progress: 0,
  rate: 1,
  voice: 'male',
  mode: 'neural-vits-48k',
  omDroneActive: false,
  loopVerse: false,
  autoScroll: true,
  activeEngineLabel: '48kHz 神经梵音',
  onnxStatus: 'idle',
  autoplayBlocked: false,
};

const ALL_LAYERS: TheaterStageLayerFlags = {
  showSiddham: true,
  showModernPhoneticZh: true,
  showIast: true,
  showClassicalZh: true,
  showDevanagari: false,
  showMeaningZh: false,
};

function makeChantingTestEntry(): DharaniEntry {
  const base = FIRST_SCREEN_CORPUS[0];
  return {
    ...base,
    id: 'test-chanting-mantra',
    titleZh: '大佛顶大白伞盖测试真言',
    verses: [
      {
        ...base.verses[0],
        id: 'ch-v1',
        index: 1,
        iast: 'samyaksambuddha',
        modernPhoneticZh: '萨姆呀克桑布达',
        classicalTranslitZh: '三藐三没驮',
        siddhamOriginal: '',
        devanagariOriginal: '',
        fieldSources: {
          iast: 'db-original',
          siddham: 'derived-reference',
          devanagari: 'derived-reference',
          modernPhoneticZh: 'derived-reference',
          classicalTranslitZh: 'db-original',
        },
      },
      {
        ...base.verses[0],
        id: 'ch-v2',
        index: 2,
        iast: 'namaḥ saptānāṃ',
        modernPhoneticZh: '拿玛₍赫₎ 萨₍普₎达南',
        classicalTranslitZh: '曩莫飒哆南',
        siddhamOriginal: '',
        devanagariOriginal: '',
        fieldSources: {
          iast: 'db-original',
          siddham: 'derived-reference',
          devanagari: 'derived-reference',
          modernPhoneticZh: 'derived-reference',
          classicalTranslitZh: 'db-original',
        },
      },
      {
        ...base.verses[0],
        id: 'ch-v3',
        index: 3,
        iast: 'gate gate pāragate',
        modernPhoneticZh: '嘎叠 · 嘎叠 · 巴啦嘎叠',
        classicalTranslitZh: '揭谛揭谛波罗揭谛',
        siddhamOriginal: '',
        devanagariOriginal: '',
        fieldSources: {
          iast: 'db-original',
          siddham: 'derived-reference',
          devanagari: 'derived-reference',
          modernPhoneticZh: 'derived-reference',
          classicalTranslitZh: 'db-original',
        },
      },
    ],
  };
}

function makePureChineseEntry(): DharaniEntry {
  const base = FIRST_SCREEN_CORPUS[0];
  return {
    ...base,
    id: 'test-chanting-pure-zh',
    titleZh: '纯汉文咒句测试',
    verses: [
      {
        ...base.verses[0],
        id: 'zh-v1',
        index: 1,
        iast: '',
        modernPhoneticZh: '',
        classicalTranslitZh: '南无阿弥陀佛',
        siddhamOriginal: '',
        devanagariOriginal: '',
        fieldSources: {
          iast: 'derived-reference',
          siddham: 'derived-reference',
          devanagari: 'derived-reference',
          modernPhoneticZh: 'derived-reference',
          classicalTranslitZh: 'db-original',
        },
      },
    ],
  };
}

describe('Chanting Mode (念诵模式): Voice Tracking, Dual-Color Highlight & Export', () => {
  it('resolves Mandarin Unihan pinyins and Buddhist polyphones and splits phonetic subscripts cleanly', () => {
    expect(getMandarinPinyinsForChar('南')).toContain('na');
    expect(getMandarinPinyinsForChar('无')).toContain('mo');
    expect(getMandarinPinyinsForChar('没')).toContain('mo');
    expect(getMandarinPinyinsForChar('驮')).toContain('tuo');
    expect(getMandarinPinyinsForChar('薩')).toContain('sa');

    expect(scorePinyinSimilarity('sa', 'sa')).toBeGreaterThan(0.9);
    expect(scorePinyinSimilarity('mo', 'mu')).toBeGreaterThan(0.8);
    expect(scorePinyinSimilarity('san', 'sang')).toBeGreaterThan(0.8);

    const parsed = splitModernPhoneticCoreAndSub('拿玛₍赫₎ 萨₍普₎达南');
    expect(parsed.coreChars).toEqual(['拿', '玛', '萨', '达', '南']);
    expect(parsed.subChars).toEqual(['赫', '普']);
  });

  it('tracks incremental chanting syllable-by-syllable across phonetic homophones, classical Han, subscripts, and IAST', () => {
    const entry = makeChantingTestEntry();

    // Verse 1: samyaksambuddha -> 5 Sanskrit syllables: sa-myak-sam-bud-dha
    const v1Seg = buildSemanticTheaterVerseSegments({
      verse: entry.verses[0],
      verseIdx: 0,
      display: resolveTheaterVerseDisplay(entry.verses[0], false),
      layers: ALL_LAYERS,
    })[0];
    const target1 = buildChantingLineTarget(v1Seg);
    expect(target1.trackingMode).toBe('syllable');
    expect(target1.units.length).toBe(5);

    // Partial Mandarin ASR with homophone mistakes: "撒木亚克" -> should advance partway, NOT finish line
    const p1 = alignTranscriptToChantingLine(target1, ['撒木亚克'], createInitialLineProgress());
    expect(p1.completedCount).toBeGreaterThanOrEqual(2);
    expect(p1.completedCount).toBeLessThan(target1.units.length);
    expect(p1.lineCompleted).toBe(false);
    expect(p1.activeSylIndex).toBe(target1.units[p1.completedCount - 1].sylIndex);

    // Repeating an earlier syllable never moves highlight backward (strict monotonicity)
    const pRepeat = alignTranscriptToChantingLine(target1, ['萨'], p1);
    expect(pRepeat.completedCount).toBe(p1.completedCount);

    // Unrelated stray noise word never triggers a jump
    const pNoise = alignTranscriptToChantingLine(target1, ['今天天气不错'], p1);
    expect(pNoise.completedCount).toBe(p1.completedCount);

    // Completing the line with realistic homophone ASR ("撒木亚克三部达") completes the entire line!
    const pDone = alignTranscriptToChantingLine(target1, ['撒木亚克三部达'], p1);
    expect(pDone.completedCount).toBe(target1.units.length);
    expect(pDone.lineCompleted).toBe(true);

    // Reading Classical Chinese column ("三妙三莫陀") also tracks to 100% completion!
    const pClassical = alignTranscriptToChantingLine(
      target1,
      ['三妙三莫陀'],
      createInitialLineProgress()
    );
    expect(pClassical.completedCount).toBe(target1.units.length);
    expect(pClassical.lineCompleted).toBe(true);

    // Reading Sanskrit/Latin ASR ("samyak sambuddha") also completes the line!
    const pIast = alignTranscriptToChantingLine(
      target1,
      ['samyak sambuddha'],
      createInitialLineProgress()
    );
    expect(pIast.completedCount).toBe(target1.units.length);
    expect(pIast.lineCompleted).toBe(true);

    // Verse 2 with subscripts: namaḥ saptānāṃ -> 拿玛₍赫₎ 萨₍普₎达南
    const v2Seg = buildSemanticTheaterVerseSegments({
      verse: entry.verses[1],
      verseIdx: 1,
      display: resolveTheaterVerseDisplay(entry.verses[1], false),
      layers: ALL_LAYERS,
    })[0];
    const target2 = buildChantingLineTarget(v2Seg);
    // Saying WITHOUT subscripts ("那马萨达难") completes cleanly
    const pNoSub = alignTranscriptToChantingLine(
      target2,
      ['那马萨达难'],
      createInitialLineProgress()
    );
    expect(pNoSub.lineCompleted).toBe(true);
    // Saying WITH subscripts ("拿玛赫萨普达南") absorbs subscripts cleanly and completes
    const pWithSub = alignTranscriptToChantingLine(
      target2,
      ['拿玛赫萨普达南'],
      createInitialLineProgress()
    );
    expect(pWithSub.lineCompleted).toBe(true);

    // Continuous carryover across line boundary: extra words after verse 1 stay unconsumed for verse 2
    const pOverflow = alignTranscriptToChantingLine(
      target1,
      ['三藐三没驮拿玛萨达南'],
      createInitialLineProgress()
    );
    expect(pOverflow.lineCompleted).toBe(true);
    expect(pOverflow.consumedChars).toBeLessThan('三藐三没驮拿玛萨达南'.length);
    const carryover = '三藐三没驮拿玛萨达南'.slice(pOverflow.consumedChars);
    expect(carryover).toContain('拿玛');
  });

  it('tracks non-IAST pure Chinese verses character-by-character in Chanting Mode', () => {
    const pureZh = makePureChineseEntry();
    const seg = buildSemanticTheaterVerseSegments({
      verse: pureZh.verses[0],
      verseIdx: 0,
      display: resolveTheaterVerseDisplay(pureZh.verses[0], false),
      layers: ALL_LAYERS,
    })[0];
    const target = buildChantingLineTarget(seg);
    expect(target.trackingMode).toBe('char');
    expect(target.units.length).toBe(6);

    const mid = alignTranscriptToChantingLine(target, ['南无阿弥'], createInitialLineProgress());
    expect(mid.completedCount).toBe(4);
    expect(mid.chantedUpToCharIndex).toBe(4);
    expect(mid.activeCharIndex).toBe(4);
    expect(mid.lineCompleted).toBe(false);

    const end = alignTranscriptToChantingLine(target, ['南无阿弥陀佛'], mid);
    expect(end.completedCount).toBe(6);
    expect(end.lineCompleted).toBe(true);
  });

  it('acoustic syllable detector rejects short clicks & hiss while detecting genuine voiced chanting syllables', () => {
    const state = createAcousticDetectorState();

    // Ambient silence calibration
    for (let t = 0; t < 200; t += 20) {
      const res = stepAcousticSyllableDetector(
        state,
        { speechRms: 0.006, fullRms: 0.008, spectralFlatness: 0.85, nowMs: t },
        { sensitivity: 'balanced', currentWeight: 'laghu' }
      );
      expect(res.syllableDetected).toBe(false);
    }

    // 1. Short percussive click (20ms) -> rejected!
    const click = stepAcousticSyllableDetector(
      state,
      { speechRms: 0.14, fullRms: 0.18, spectralFlatness: 0.3, nowMs: 220 },
      { sensitivity: 'balanced', currentWeight: 'laghu' }
    );
    expect(click.syllableDetected).toBe(false);

    // 2. Flat broadband hiss (high flatness) -> rejected!
    let hissDetected = false;
    for (let t = 260; t <= 420; t += 20) {
      const res = stepAcousticSyllableDetector(
        state,
        { speechRms: 0.09, fullRms: 0.12, spectralFlatness: 0.92, nowMs: t },
        { sensitivity: 'balanced', currentWeight: 'laghu' }
      );
      if (res.syllableDetected) hissDetected = true;
    }
    expect(hissDetected).toBe(false);

    // 3. Genuine voiced syllable 1 (~140ms tonal vowel) -> detected exactly once!
    let detections = 0;
    for (let t = 460; t <= 600; t += 20) {
      const res = stepAcousticSyllableDetector(
        state,
        { speechRms: 0.11, fullRms: 0.13, spectralFlatness: 0.22, nowMs: t },
        { sensitivity: 'balanced', currentWeight: 'laghu' }
      );
      if (res.syllableDetected) detections += 1;
    }
    expect(detections).toBe(1);

    // Brief valley -> voiced syllable 2 -> detected!
    for (let t = 620; t <= 680; t += 20) {
      stepAcousticSyllableDetector(
        state,
        { speechRms: 0.008, fullRms: 0.01, spectralFlatness: 0.8, nowMs: t },
        { sensitivity: 'balanced', currentWeight: 'laghu' }
      );
    }
    for (let t = 700; t <= 840; t += 20) {
      const res = stepAcousticSyllableDetector(
        state,
        { speechRms: 0.12, fullRms: 0.14, spectralFlatness: 0.2, nowMs: t },
        { sensitivity: 'balanced', currentWeight: 'laghu' }
      );
      if (res.syllableDetected) detections += 1;
    }
    expect(detections).toBe(2);

    // Extended silence after chanting -> phrasePauseDetected triggers cleanly
    let pauseHit = false;
    for (let t = 860; t <= 1400; t += 40) {
      const res = stepAcousticSyllableDetector(
        state,
        { speechRms: 0.006, fullRms: 0.008, spectralFlatness: 0.82, nowMs: t },
        { sensitivity: 'balanced', currentWeight: 'laghu' }
      );
      if (res.phrasePauseDetected) pauseHit = true;
    }
    expect(pauseHit).toBe(true);

    resetAcousticLineTracking(state);
    expect(state.hadAnyVoiceSinceReset).toBe(false);
  });

  it('encodes captured Int16 PCM chanting audio into valid WAV bytes and sanitizes video/audio filenames', () => {
    expect(buildChantingExportFileName('《大佛顶大白伞盖总持陀罗尼》', 'mp4')).toBe(
      '《大佛顶大白伞盖总持陀罗尼》_念诵录制.mp4'
    );
    expect(buildChantingExportFileName('大佛顶/大白伞盖:咒?', 'mp4')).toBe(
      '大佛顶·大白伞盖·咒·_念诵录制.mp4'
    );
    expect(buildChantingExportFileName('心经', 'mp3')).toBe('心经_念诵录制.mp3');
    expect(formatChantingDuration(83)).toBe('01:23');

    const chunk1 = new Int16Array([0, 8192, 16384, -8192, -16384]);
    const chunk2 = new Int16Array([4096, -4096, 0]);
    const merged = mergeInt16ChunksToFloat32([chunk1, chunk2]);
    expect(merged.length).toBe(8);
    expect(merged[2]).toBeCloseTo(0.5, 2);

    const mockRecording: CompletedChantingRecording = {
      dharaniTitle: '心经咒',
      durationSec: 1.5,
      sampleRate: 48000,
      pcmMono: new Float32Array(4800),
      video: null,
      videoSupported: false,
      completedLinesCount: 2,
      totalLinesCount: 2,
      engineUsed: 'asr',
      timeline: [],
    };
    const wav = encodeRecordedChantingToWav(mockRecording);
    expect(wav.fileName).toBe('心经咒_念诵录制.wav');
    expect(wav.blob.type).toBe('audio/wav');
    expect(wav.blob.size).toBeGreaterThan(44);
  });

  it('renders top 念诵 switch, dual-color chanted/current/pending classes across columns, bottom chanting dock, and export modal in DouyinMantraTheater', () => {
    const entry = makeChantingTestEntry();

    // 1. Home view renders #theater-home-chant-btn beside #theater-home-recite-btn
    const homeHtml = renderToStaticMarkup(
      React.createElement(DouyinMantraTheater, {
        activeEntry: entry,
        allEntries: [entry],
        canonCatalog: [],
        dbCounts: new Map(),
        activeDatabaseId: 'db1_fangshan',
        onSelectDatabaseId: () => {},
        onSelectEntry: () => {},
        bookmarkedIds: new Set(),
        onToggleBookmark: () => {},
        scriptConfig: DEFAULT_SCRIPT_CONFIG,
        onScriptConfigChange: () => {},
        playbackState: IDLE_PLAYBACK,
        onStopPlayback: () => {},
        onPlaySingleSyllable: () => {},
        onRequestShare: () => {},
        onSwitchToScriptorium: () => {},
        onAskBuddhistAiFull: () => {},
        theme: 'light',
        onToggleTheme: () => {},
        initialViewMode: 'home',
      })
    );
    expect(homeHtml).toContain('id="theater-home-chant-btn"');
    expect(homeHtml).toContain('id="theater-home-recite-btn"');

    // 2. Fullscreen Chanting Mode mid-line (completed 3 of 5 syllables on verse 1)
    const chantingHtml = renderToStaticMarkup(
      React.createElement(DouyinMantraTheater, {
        activeEntry: entry,
        allEntries: [entry],
        canonCatalog: [],
        dbCounts: new Map(),
        activeDatabaseId: 'db1_fangshan',
        onSelectDatabaseId: () => {},
        onSelectEntry: () => {},
        bookmarkedIds: new Set(),
        onToggleBookmark: () => {},
        scriptConfig: DEFAULT_SCRIPT_CONFIG,
        onScriptConfigChange: () => {},
        playbackState: IDLE_PLAYBACK,
        onStopPlayback: () => {},
        onPlaySingleSyllable: () => {},
        onRequestShare: () => {},
        onSwitchToScriptorium: () => {},
        onAskBuddhistAiFull: () => {},
        theme: 'light',
        onToggleTheme: () => {},
        initialViewMode: 'fullscreen',
        overrideStageLayoutMode: 'parallel',
        initialChantingMode: true,
        initialChantingCompletedCount: 3,
        initialChantingColorTheme: 'vermilion-indigo',
        initialStageLayers: ALL_LAYERS,
      })
    );

    expect(chantingHtml).toContain('data-chanting-mode="true"');
    expect(chantingHtml).toContain('id="theater-chant-toggle-btn"');
    expect(chantingHtml).toContain('is-chanting-focal-zone');
    expect(chantingHtml).toContain('id="chant-focal-anchor-badge"');
    expect(chantingHtml).toContain('从此句开始');
    expect(chantingHtml).toContain('念诵中');
    expect(chantingHtml).toContain('id="theater-chant-whisper"');
    expect(chantingHtml).toContain('data-chanting-follow="true"');
    expect(chantingHtml).toContain('data-chant-color="vermilion-indigo"');
    expect(chantingHtml).toContain('--chant-fill:');
    // In Chanting Mode, auto-floating scholarly callout badge is suppressed so it never obscures the previous verse
    expect(chantingHtml).not.toContain('class="theater-syl-callout"');
    // Strict tri-state dual-color classes present simultaneously: past done (Color A), current spotlight, and upcoming pending (Color B)!
    expect(chantingHtml).toContain('is-chant-done');
    expect(chantingHtml).toContain('is-chant-current');
    expect(chantingHtml).toContain('is-chant-pending');
    // Native bottom chanting dock controls + mobile/desktop bottom rainbow progress bar present
    expect(chantingHtml).toContain('id="theater-video-scrubber"');
    expect(chantingHtml).toContain('data-practice-mode="chant"');
    expect(chantingHtml).toContain('data-intra-fill="0.656"');
    expect(chantingHtml).toContain('id="chant-bottom-dock"');
    expect(chantingHtml).toContain('id="chant-start-pause-btn"');
    expect(chantingHtml).toContain('id="chant-model-status"');
    expect(chantingHtml).toContain('id="chant-standard-select"');
    expect(chantingHtml).not.toContain('id="chant-engine-select"');
    expect(chantingHtml).not.toContain('id="chant-sensitivity-select"');
    expect(chantingHtml).toContain('id="chant-aspect-toggle-btn"');

    // 3. Export Studio Modal renders Video, MP3, and WAV download controls when finalized
    const finalizedMock: CompletedChantingRecording = {
      dharaniTitle: entry.titleZh,
      durationSec: 42,
      sampleRate: 48000,
      pcmMono: new Float32Array(2400),
      video: {
        blob: new Blob(['mock-video'], { type: 'video/mp4' }),
        url: 'blob:mock-chant-video',
        mimeType: 'video/mp4',
        extension: 'mp4',
        fileName: '大佛顶大白伞盖测试真言_念诵录制.mp4',
        durationSec: 42,
        width: 1280,
        height: 720,
        sizeBytes: 2457600,
      },
      videoSupported: true,
      completedLinesCount: 3,
      totalLinesCount: 3,
      engineUsed: 'phonetic',
      timeline: [],
    };

    const exportHtml = renderToStaticMarkup(
      React.createElement(DouyinMantraTheater, {
        activeEntry: entry,
        allEntries: [entry],
        canonCatalog: [],
        dbCounts: new Map(),
        activeDatabaseId: 'db1_fangshan',
        onSelectDatabaseId: () => {},
        onSelectEntry: () => {},
        bookmarkedIds: new Set(),
        onToggleBookmark: () => {},
        scriptConfig: DEFAULT_SCRIPT_CONFIG,
        onScriptConfigChange: () => {},
        playbackState: IDLE_PLAYBACK,
        onStopPlayback: () => {},
        onPlaySingleSyllable: () => {},
        onRequestShare: () => {},
        onSwitchToScriptorium: () => {},
        onAskBuddhistAiFull: () => {},
        theme: 'light',
        onToggleTheme: () => {},
        initialViewMode: 'fullscreen',
        overrideStageLayoutMode: 'parallel',
        initialChantingMode: true,
        initialChantingExportModalRecording: finalizedMock,
      })
    );

    expect(exportHtml).toContain('id="chant-export-modal"');
    expect(exportHtml).toContain('全篇念诵圆满');
    expect(exportHtml).toContain('端侧音素精准跟诵');
    expect(exportHtml).toContain('id="chant-export-video-preview"');
    expect(exportHtml).toContain('id="chant-export-video-btn"');
    expect(exportHtml).toContain('id="chant-export-mp3-btn"');
    expect(exportHtml).toContain('id="chant-export-wav-btn"');
    expect(exportHtml).toContain('导出念诵视频 (MP4');
    expect(exportHtml).toContain('导出念诵音频 MP3');
  });

  it('K-song upgrade: completes 3-syllable lines on trailing nasal drop (果蒂南->锅底), matches ASR homophones (牙科三步道), triggers next-line lookahead, and flows smoothly on single-breath legato chanting', () => {
    const kSongEntry: DharaniEntry = {
      ...makeChantingTestEntry(),
      verses: [
        {
          id: 'ks-v1',
          index: 1,
          iast: 'samyaksaṃbuddha',
          classicalZh: '三藐三沒馱',
          modernZh: '萨姆呀克 桑布达',
          meaningZh: '正等正觉',
        },
        {
          id: 'ks-v2',
          index: 2,
          iast: 'koṭīnāṃ',
          classicalZh: '句致南',
          modernZh: '果蒂南',
          meaningZh: '俱胝众',
        },
        {
          id: 'ks-v3',
          index: 3,
          iast: 'saśrāvaka saṃghānāṃ',
          classicalZh: '薩室囉囀迦僧伽南',
          modernZh: '萨₍希₎啦瓦嘎 桑嘎南',
          meaningZh: '声闻僧众',
        },
      ],
    };

    const seg1 = buildSemanticTheaterVerseSegments({
      verse: kSongEntry.verses[0],
      verseIdx: 0,
      display: resolveTheaterVerseDisplay(kSongEntry.verses[0], false),
      layers: ALL_LAYERS,
    })[0];
    const seg2 = buildSemanticTheaterVerseSegments({
      verse: kSongEntry.verses[1],
      verseIdx: 1,
      display: resolveTheaterVerseDisplay(kSongEntry.verses[1], false),
      layers: ALL_LAYERS,
    })[0];
    const seg3 = buildSemanticTheaterVerseSegments({
      verse: kSongEntry.verses[2],
      verseIdx: 2,
      display: resolveTheaterVerseDisplay(kSongEntry.verses[2], false),
      layers: ALL_LAYERS,
    })[0];

    const t1 = buildChantingLineTarget(seg1);
    const t2 = buildChantingLineTarget(seg2);
    const t3 = buildChantingLineTarget(seg3);

    // 1. Real-world Chrome ASR mangling from user screenshot: "萨牙科三步道" completes samyaksaṃbuddha (达 ~ 道)!
    expect(scorePinyinSimilarity('dao', 'da')).toBeGreaterThanOrEqual(0.8);
    const p1Done = alignTranscriptToChantingLine(t1, ['萨牙科三步道'], createInitialLineProgress());
    expect(p1Done.lineCompleted).toBe(true);

    // 2. Real-world 3-syllable stall fix: "果蒂南" when ASR only outputs "锅底" and drops trailing nasal "南"
    const p2Mid = alignTranscriptToChantingLine(t2, ['锅底'], createInitialLineProgress(), {
      isFinalOrPause: false,
    });
    expect(p2Mid.completedCount).toBe(2);
    expect(p2Mid.lineCompleted).toBe(false);
    // Once user pauses or ASR finalizes -> completes 3-syllable line cleanly instead of freezing at 2/3!
    const p2Finish = alignTranscriptToChantingLine(t2, ['锅底'], p2Mid, {
      isFinalOrPause: true,
    });
    expect(p2Finish.lineCompleted).toBe(true);

    // 3. Anti-stall Next-Line Lookahead: if user already moved on to "萨希啦瓦嘎", lookahead catches it & carries over!
    const lookHit = matchNextLineLookahead(t3, ['锅底萨拉瓦嘎桑嘎南'], 'balanced');
    expect(lookHit.matched).toBe(true);
    expect(lookHit.matchedCount).toBeGreaterThanOrEqual(2);
    expect(lookHit.carryoverTranscript).toContain('萨拉瓦嘎');
    const lookMiss = matchNextLineLookahead(t3, ['今天天气不错'], 'balanced');
    expect(lookMiss.matched).toBe(false);

    // 4. K-song single-breath continuous monotone legato flow: ZERO amplitude dip still glides across 3 syllables!
    const acState = createAcousticDetectorState();
    calibrateAcousticTempo(acState, 240);
    let legatoDetections = 0;
    let maxFillObserved = 0;
    for (let t = 0; t <= 920; t += 20) {
      const step = stepAcousticSyllableDetector(
        acState,
        {
          speechRms: 0.08,
          fullRms: 0.1,
          spectralFlatness: 0.22,
          zeroCrossingRate: 0.12,
          vocalHarmonicShare: 0.72,
          nowMs: t,
        },
        { sensitivity: 'balanced', currentWeight: 'laghu' }
      );
      if (step.syllableDetected) legatoDetections += 1;
      if (step.activeSyllableFill > maxFillObserved) maxFillObserved = step.activeSyllableFill;
    }
    expect(legatoDetections).toBeGreaterThanOrEqual(3);
    expect(maxFillObserved).toBeGreaterThan(0.8);

    // And the instant the user stops voicing, zero spurious syllables fire during silence!
    const detectionsBeforeSilence = legatoDetections;
    for (let t = 940; t <= 1800; t += 20) {
      const step = stepAcousticSyllableDetector(
        acState,
        { speechRms: 0.005, fullRms: 0.007, spectralFlatness: 0.85, nowMs: t },
        { sensitivity: 'balanced', currentWeight: 'laghu' }
      );
      if (step.syllableDetected) legatoDetections += 1;
    }
    expect(legatoDetections).toBe(detectionsBeforeSilence);
  });

  it('tracks ultra-fast 9–10 syl/s chanting via 60fps formant spectral flux and catches up across multiple lines simultaneously', () => {
    // 1. Ultra-fast flat-volume 9.6 syl/s chanting (104ms per syllable, ZERO amplitude dip!)
    const rapidState = createAcousticDetectorState();
    let rapidDetections = 0;
    let fluxTriggers = 0;
    for (let stepIdx = 0; stepIdx <= 66; stepIdx++) {
      const t = stepIdx * 16; // 60fps (~1056ms total)
      // Simulate phonetic formant transitions every ~104ms (at t=112, 208, 304, 400, 496, 592, 688, 784, 880, 976)
      const mod = t % 96;
      const isTransitionFrame = t >= 96 && mod === 16;
      const isRisingLead = t >= 96 && mod === 0;
      const spectralFlux = isTransitionFrame ? 0.36 : isRisingLead ? 0.14 : 0.05;
      const step = stepAcousticSyllableDetector(
        rapidState,
        {
          speechRms: 0.09,
          fullRms: 0.11,
          spectralFlatness: 0.20,
          zeroCrossingRate: 0.14,
          vocalHarmonicShare: 0.74,
          spectralFlux,
          nowMs: t,
        },
        { sensitivity: 'balanced', currentWeight: 'laghu' }
      );
      if (step.syllableDetected) {
        rapidDetections += 1;
        if (step.triggerReason === 'flux') fluxTriggers += 1;
      }
    }
    // Must dynamically shatter the old 4 syl/s cap and track 8+ syllables in ~1 second!
    expect(rapidDetections).toBeGreaterThanOrEqual(8);
    expect(fluxTriggers).toBeGreaterThanOrEqual(5);
    expect(rapidState.tempoMsPerLaghu).toBeLessThan(135);

    // 2. Multi-line 5-line sliding window rapid catch-up across lines +1 and +2 in one fast burst
    const multiEntry: DharaniEntry = {
      ...makeChantingTestEntry(),
      verses: [
        {
          id: 'ml-v1',
          index: 1,
          iast: 'koṭīnāṃ',
          classicalZh: '句致南',
          modernZh: '果蒂南',
          meaningZh: '俱胝众',
        },
        {
          id: 'ml-v2',
          index: 2,
          iast: 'saśrāvaka saṃghānāṃ',
          classicalZh: '薩室囉囀迦僧伽南',
          modernZh: '萨₍希₎啦瓦嘎 桑嘎南',
          meaningZh: '声闻僧众',
        },
        {
          id: 'ml-v3',
          index: 3,
          iast: 'namo loke arhatāṃ',
          classicalZh: '曩謨路計囉曷擔',
          modernZh: '拿摩 洛给 阿尔哈当',
          meaningZh: '礼敬世间阿罗汉',
        },
        {
          id: 'ml-v4',
          index: 4,
          iast: 'namaḥ srotāpannānāṃ',
          classicalZh: '曩莫素囉跢半曩南',
          modernZh: '拿玛₍赫₎ 斯洛达班拿南',
          meaningZh: '礼敬预流圣众',
        },
      ],
    };

    const targets = multiEntry.verses.map((v, idx) =>
      buildChantingLineTarget(
        buildSemanticTheaterVerseSegments({
          verse: v,
          verseIdx: idx,
          display: resolveTheaterVerseDisplay(v, false),
          layers: ALL_LAYERS,
        })[0]
      )
    );

    // Fast chanter already zipped past line 0 & line 1 and is currently chanting line 2 ("拿摩洛给阿尔哈当")!
    const jump2 = findMultiLineLookaheadMatch(
      targets,
      ['萨拉瓦嘎桑嘎南拿摩洛给阿尔哈当'],
      'balanced'
    );
    expect(jump2.matched).toBe(true);
    expect(jump2.lineOffset).toBe(2);
    expect(jump2.carryoverTranscript).toContain('拿摩洛给');

    // Unrelated speech never triggers multi-line jump
    const noJump = findMultiLineLookaheadMatch(targets, ['今天天气真好啊'], 'balanced');
    expect(noJump.matched).toBe(false);
  });

  it('prevents premature line jumps on repetitive Buddhist openings (namo/namaḥ), sustained vowels, vibrato bin jitter, and unrelated final speech', () => {
    // 1. Repetitive Śūraṅgama lines: saying "拿摩洛给" on Line 0 MUST NOT teleport to Line 3 ("namo loke samyaggatānāṃ")!
    const repEntry: DharaniEntry = {
      ...makeChantingTestEntry(),
      verses: [
        {
          id: 'rep-v1',
          index: 1,
          iast: 'namo loke arhatāṃ',
          classicalZh: '曩謨路計囉曷擔',
          modernZh: '拿摩 洛给 阿尔哈当',
          meaningZh: '礼敬世间阿罗汉',
        },
        {
          id: 'rep-v2',
          index: 2,
          iast: 'namaḥ srotāpannānāṃ',
          classicalZh: '曩莫素囉跢半曩南',
          modernZh: '拿玛₍赫₎ 斯洛达班拿南',
          meaningZh: '礼敬预流圣众',
        },
        {
          id: 'rep-v3',
          index: 3,
          iast: 'namaḥ sakṛdāgāmināṃ',
          classicalZh: '曩莫薩訖哩陀伽彌南',
          modernZh: '拿玛₍赫₎ 萨格里达嘎密南',
          meaningZh: '礼敬一来圣众',
        },
        {
          id: 'rep-v4',
          index: 4,
          iast: 'namo loke samyaggatānāṃ',
          classicalZh: '曩謨路計三藐伽跢南',
          modernZh: '拿摩 洛给 萨姆雅嘎达南',
          meaningZh: '礼敬世间正行众',
        },
      ],
    };

    const repTargets = repEntry.verses.map((v, idx) =>
      buildChantingLineTarget(
        buildSemanticTheaterVerseSegments({
          verse: v,
          verseIdx: idx,
          display: resolveTheaterVerseDisplay(v, false),
          layers: ALL_LAYERS,
        })[0]
      )
    );

    // User says opening "拿摩洛给" on Line 0 -> MUST stay on Line 0 (not teleport to Line 3!)
    const noTeleport = findMultiLineLookaheadMatch(repTargets, ['拿摩洛给'], 'balanced');
    expect(noTeleport.matched).toBe(false);

    // User says only "拿玛" on Line 1 -> MUST NOT skip ahead to Line 2 ("namaḥ sakṛdāgāmināṃ")!
    const noRepPrefixSkip = findMultiLineLookaheadMatch(repTargets.slice(1), ['拿玛'], 'balanced');
    expect(noRepPrefixSkip.matched).toBe(false);

    // Once user actually chants distinctive post-prefix syllables of Line 2 ("拿玛萨格里达"), lookahead DOES confirm!
    const genuineDistinctiveAdvance = findMultiLineLookaheadMatch(
      repTargets.slice(1),
      ['拿玛萨格里达'],
      'balanced'
    );
    expect(genuineDistinctiveAdvance.matched).toBe(true);
    expect(genuineDistinctiveAdvance.lineOffset).toBe(1);

    // 2. Sustained single vowel with vibrato (~480ms held "嗡————") MUST NOT machine-gun syllables or collapse tempo!
    const heldState = createAcousticDetectorState();
    let heldDetections = 0;
    for (let stepIdx = 0; stepIdx <= 30; stepIdx++) {
      const t = stepIdx * 16; // 480ms sustained vowel
      const vibratoRms = 0.085 + Math.sin(stepIdx * 0.7) * 0.008;
      const vibratoFlux = 0.03 + (stepIdx % 2 === 0 ? 0.03 : 0.01);
      const step = stepAcousticSyllableDetector(
        heldState,
        {
          speechRms: vibratoRms,
          fullRms: vibratoRms * 1.15,
          spectralFlatness: 0.18,
          zeroCrossingRate: 0.10,
          vocalHarmonicShare: 0.78,
          spectralFlux: vibratoFlux,
          nowMs: t,
        },
        { sensitivity: 'balanced', currentWeight: 'guru' }
      );
      if (step.syllableDetected) heldDetections += 1;
    }
    expect(heldDetections).toBe(1);
    expect(heldState.tempoMsPerLaghu).toBeGreaterThanOrEqual(200);

    // 3. Unrelated final ASR speech after acoustic pre-stepping MUST NOT falsely complete a 3-syllable line!
    const shortTarget = buildChantingLineTarget(
      buildSemanticTheaterVerseSegments({
        verse: {
          id: 'short-v',
          index: 1,
          iast: 'koṭīnāṃ',
          classicalZh: '句致南',
          modernZh: '果蒂南',
          meaningZh: '俱胝众',
        },
        verseIdx: 0,
        display: resolveTheaterVerseDisplay(
          {
            id: 'short-v',
            index: 1,
            iast: 'koṭīnāṃ',
            classicalZh: '句致南',
            modernZh: '果蒂南',
            meaningZh: '俱胝众',
          },
          false
        ),
        layers: ALL_LAYERS,
      })[0]
    );
    const acousticPreStepped = buildProgressFromCount(shortTarget, 2);
    const unrelatedFinal = alignTranscriptToChantingLine(
      shortTarget,
      ['今天天气不错'],
      acousticPreStepped,
      { isFinalOrPause: true }
    );
    expect(unrelatedFinal.lineCompleted).toBe(false);
    expect(unrelatedFinal.completedCount).toBe(2);

    // 4. 8-band Formant Spectral Flux: F0 pitch jitter inside one band yields ~0 flux, whereas real vowel shift fires sharp flux!
    const prevBands = new Float32Array(8);
    const timeDomain = new Float32Array(1024).fill(0.1);
    const freqPitchA = new Uint8Array(512);
    const freqPitchB = new Uint8Array(512);
    const freqVowelShift = new Uint8Array(512);
    // At 48kHz / 512 bins, binHz = 46.875Hz -> bins 4 & 5 are both inside band 0 (150–300Hz)
    freqPitchA[4] = 220;
    freqPitchB[5] = 220;
    // Bin 30 (~1406Hz) sits in band 4 (1200–1700Hz) -> genuine F2 formant jump!
    freqVowelShift[30] = 220;
    extractAcousticFrameFromAnalyser(timeDomain, freqPitchA, 48000, 0, prevBands);
    const vibratoFrame = extractAcousticFrameFromAnalyser(
      timeDomain,
      freqPitchB,
      48000,
      16,
      prevBands
    );
    const vowelShiftFrame = extractAcousticFrameFromAnalyser(
      timeDomain,
      freqVowelShift,
      48000,
      32,
      prevBands
    );
    expect(vibratoFrame.spectralFlux ?? 1).toBeLessThan(0.05);
    expect(vowelShiftFrame.spectralFlux ?? 0).toBeGreaterThan(0.45);
  });

  it('truthfully displays model-switching state in ChantingBottomControls, preserves anti-jitter CSS layout locks, and protects monotone chanting in speech gate', () => {
    const noop = () => {};
    const baseProps = {
      theme: 'dark' as const,
      phase: 'listening' as const,
      settings: {
        recognitionMode: 'model' as const,
        sensitivity: 'balanced' as const,
        enginePreference: 'auto' as const,
        pronunciationStandard: 'auto' as const,
        noiseDefense: 'auto' as const,
        practiceMode: 'recite' as const,
        showClassicalLayer: false,
        videoAspect: '9:16' as const,
        videoResolution: '1080p' as const,
        videoFormat: 'mp4' as const,
      },
      phoneModelStatus: { state: 'loading' as const, loaded: 35_000_000, total: 70_000_000 },
      verseNumber: 1,
      totalVerses: 20,
      segmentIdx: 0,
      segmentCount: 1,
      completedSyllables: 2,
      totalSyllables: 6,
      elapsedSec: 12,
      hasRecordedAudio: false,
      isFinalizingExport: false,
      canStepPrev: false,
      canStepNext: true,
      onStartOrPause: noop,
      onFinishAndExport: noop,
      onStepPrev: noop,
      onStepNext: noop,
      onResetLine: noop,
      onAuditionVerse: noop,
      isBrowserFullscreen: false,
      onToggleBrowserFullscreen: noop,
      onUpdateSettings: noop,
    };

    // While model is still downloading and programmatic is temporarily active, badge MUST NOT falsely claim 模型精准!
    const htmlLoading = renderToStaticMarkup(
      React.createElement(ChantingBottomControls, { ...baseProps, activeEngine: 'programmatic' })
    );
    expect(htmlLoading).toContain('加载模型 50%');
    expect(htmlLoading).not.toContain('模型精准');

    // Once model worker is ready and live engine switched to phonetic, badge shows 模型精准
    const htmlReady = renderToStaticMarkup(
      React.createElement(ChantingBottomControls, {
        ...baseProps,
        activeEngine: 'phonetic',
        phoneModelStatus: { state: 'ready', loadMs: 800, backend: 'wasm' },
      })
    );
    expect(htmlReady).toContain('模型精准');

    // Anti-jitter CSS invariants: fixed single-line whisper bar height & zero 3D rotateX/scale wobble on slots
    const css = readFileSync(resolve(process.cwd(), 'src/styles/chanting.css'), 'utf8');
    expect(css).toMatch(/\.theater-chant-whisper-bar\s*\{[\s\S]*?height:\s*34px;/);
    expect(css).toMatch(/\.theater-chant-whisper-bar\s*\{[\s\S]*?flex-wrap:\s*nowrap;/);
    expect(css).not.toContain('rotateX(-18deg)');
    expect(css).not.toContain('scale(0.985)');

    // Monotone chanting vowel protection in fuseSpeechProbability (high periodicity + dipped conversational VAD)
    expect(fuseSpeechProbability(0.84, 0.06)).toBeGreaterThanOrEqual(0.55);
    expect(fuseSpeechProbability(0.10, 0.05)).toBeLessThan(0.08);
  });

  it('never auto-exports on completion, auto-advances inside a sutra collection when 连播 is ON, and opens video export strictly on manual export trigger', async () => {
    const ep1: DharaniEntry = {
      ...makeChantingTestEntry(),
      id: 'db1-fangshan-F28n1071_ep1',
      titleZh: '大佛顶大白伞盖总持陀罗尼（第一会）',
    };
    const ep2ImageFolio: DharaniEntry = {
      ...makeChantingTestEntry(),
      id: 'db23-zuzo-vol1-p1',
      titleZh: '白伞盖图像版画',
      verses: [],
      provenance: {
        ...makeChantingTestEntry().provenance,
        databaseId: 'db23_sat_iconography_hbg',
        gretilRawUrl: 'https://example.org/iiif/zuzoubu/manifest.json',
      },
    };
    const ep3: DharaniEntry = {
      ...makeChantingTestEntry(),
      id: 'db1-fangshan-F28n1071_ep3',
      titleZh: '大佛顶大白伞盖总持陀罗尼（第二会）',
    };

    const collection: TheaterSutraCollection = {
      tag: {
        id: 'sutra:f28n1071',
        kind: 'sutra',
        labelZh: '释教最上乘秘密藏陀罗尼集',
        shortLabelZh: '秘密藏陀罗尼集',
        searchQuery: '释教最上乘秘密藏陀罗尼集',
        count: 3,
      },
      dbId: 'db1_fangshan',
      dbLabelZh: '房山石经',
      episodes: [ep1, ep2ImageFolio, ep3],
      currentIndex: 0,
      totalCount: 3,
    };

    // 1. Inside a collection with 连播 ON -> automatically advance to the next chantable episode (skipping pure image folios)
    const nextAction = resolveChantingCompletionAction({
      autoAdvance: true,
      currentSutraCollection: collection,
      currentEntryId: ep1.id,
    });
    expect(nextAction.kind).toBe('advance-collection');
    if (nextAction.kind === 'advance-collection') {
      expect(nextAction.nextEpisode.id).toBe(ep3.id);
      expect(nextAction.nextEpisodeIndex).toBe(2);
      expect(nextAction.collectionEpisodes.map((e) => e.id)).toEqual([
        ep1.id,
        ep2ImageFolio.id,
        ep3.id,
      ]);
      expect(nextAction.collectionTitleZh).toBe('秘密藏陀罗尼集');
    }

    // 2. Final episode of a collection even with 连播 ON -> complete quietly without auto-export
    const lastAction = resolveChantingCompletionAction({
      autoAdvance: true,
      currentSutraCollection: { ...collection, currentIndex: 2 },
      currentEntryId: ep3.id,
    });
    expect(lastAction.kind).toBe('complete-without-export');
    expect(findNextChantableCollectionEpisode({ ...collection, currentIndex: 2 }, ep3.id)).toBeNull();

    // 3. Inside a collection with 连播 OFF -> do NOT auto-switch and do NOT auto-export
    const singleModeAction = resolveChantingCompletionAction({
      autoAdvance: false,
      currentSutraCollection: collection,
      currentEntryId: ep1.id,
    });
    expect(singleModeAction.kind).toBe('complete-without-export');

    // 4. Standalone mantra outside any collection (even with 连播 ON) -> do NOT jump to unrelated feed item and do NOT auto-export
    const standaloneAction = resolveChantingCompletionAction({
      autoAdvance: true,
      currentSutraCollection: null,
      currentEntryId: ep1.id,
    });
    expect(standaloneAction.kind).toBe('complete-without-export');

    // 5. ChantingBottomControls renders synced 连播 switch + completed-state manual 导出视频 & 再念一遍 controls
    const noop = () => {};
    const completedDockHtml = renderToStaticMarkup(
      React.createElement(ChantingBottomControls, {
        theme: 'light',
        phase: 'completed',
        settings: {
          recognitionMode: 'programmatic',
          sensitivity: 'balanced',
          engine: 'auto',
          pronunciationStandard: 'auto',
          noiseDefense: 'auto',
          practiceMode: 'flow',
          colorTheme: 'vermilion-indigo',
          videoAspect: '9:16',
        },
        verseNumber: 3,
        totalVerses: 3,
        segmentIdx: 0,
        segmentCount: 1,
        completedSyllables: 5,
        totalSyllables: 5,
        elapsedSec: 1064,
        hasRecordedAudio: true,
        isFinalizingExport: false,
        canStepPrev: true,
        canStepNext: false,
        onStartOrPause: noop,
        onFinishAndExport: noop,
        onStepPrev: noop,
        onStepNext: noop,
        onResetLine: noop,
        autoAdvance: true,
        onToggleAutoAdvance: noop,
        inSutraCollection: true,
        hasNextCollectionEpisode: true,
        collectionLabelZh: '秘密藏陀罗尼集',
        isBrowserFullscreen: false,
        onToggleBrowserFullscreen: noop,
        onUpdateSettings: noop,
      })
    );
    expect(completedDockHtml).toContain('id="chant-finish-export-btn"');
    expect(completedDockHtml).toContain('导出视频');
    expect(completedDockHtml).toContain('is-ready-export');
    expect(completedDockHtml).toContain('再念一遍');
    expect(completedDockHtml).toContain('id="chant-dock-autoadvance"');
    expect(completedDockHtml).toContain('id="chant-settings-autoadvance-btn"');
    expect(completedDockHtml).toContain('自动连播');

    // 6. LiveChantingController quiet completion stops capture without discarding PCM/video until manual finishAndFinalize()
    const telemetryEvents: Array<{ elapsedSec: number; isVoiced: boolean }> = [];
    const ctrl = new LiveChantingController({
      onProgressUpdate: noop,
      onLineCompleted: noop,
      onTelemetry: (t) => telemetryEvents.push({ elapsedSec: t.elapsedSec, isVoiced: t.isVoiced }),
      onError: noop,
    });
    const internal = ctrl as unknown as {
      state: 'idle' | 'listening' | 'paused' | 'completed';
      activeElapsedMs: number;
      lastResumeWallMs: number;
      pcmChunks: Int16Array[];
      pcmSampleCount: number;
      sampleRate: number;
      dharaniTitle: string;
      currentEntryId: string;
      countedEntryIds: Set<string>;
      totalLinesCount: number;
      completedLinesSet: Set<string>;
    };
    internal.state = 'listening';
    internal.activeElapsedMs = 4500;
    internal.lastResumeWallMs = performance.now();
    internal.sampleRate = 16000;
    internal.pcmChunks = [new Int16Array(1600).fill(1200)];
    internal.pcmSampleCount = 1600;
    internal.dharaniTitle = ep1.titleZh;
    internal.currentEntryId = ep1.id;
    internal.countedEntryIds = new Set([ep1.id]);
    internal.totalLinesCount = 3;
    internal.completedLinesSet.add(`${ep1.id}::0:0`);

    // Seamlessly transitioning to Episode 3 inside a collection preserves session and accumulates line count cleanly
    const seg3 = buildSemanticTheaterVerseSegments({
      verse: ep3.verses[0],
      verseIdx: 0,
      display: resolveTheaterVerseDisplay(ep3.verses[0], false),
      layers: ALL_LAYERS,
    })[0];
    const target3 = buildChantingLineTarget(seg3);
    ctrl.prepareEntryTransition();
    ctrl.transitionToNextEntry({
      entryId: ep3.id,
      dharaniTitle: ep3.titleZh,
      collectionTitle: '秘密藏陀罗尼集',
      totalLinesCount: ep3.verses.length,
      target: target3,
      upcomingTargets: [target3],
      videoFrame: {
        dharaniTitle: ep3.titleZh,
        sourceBadge: '@房山石经',
        theme: 'light',
        colorTheme: 'vermilion-indigo',
        activeLayers: ['siddham', 'phonetic', 'iast'],
        verseNumber: 1,
        totalVerses: ep3.verses.length,
        segmentIdx: 0,
        segmentCount: 1,
        lineTarget: target3,
        completedCount: 0,
        prevLinesByLayer: {},
        nextLinesByLayer: {},
        recognizedSnippet: '',
        meterLevel: 0,
        waveformBars: [],
        elapsedSec: 4.5,
      },
    });
    expect(internal.totalLinesCount).toBe(3 + ep3.verses.length);
    expect(internal.dharaniTitle).toBe('秘密藏陀罗尼集');

    await ctrl.completeCapture();
    expect(ctrl.hasCapturedRecording()).toBe(true);
    expect(telemetryEvents.length).toBeGreaterThanOrEqual(1);
    expect(telemetryEvents[telemetryEvents.length - 1].isVoiced).toBe(false);

    // Manual export later finalizes the preserved buffers cleanly
    const finalized = await ctrl.finishAndFinalize();
    expect(finalized.dharaniTitle).toBe('秘密藏陀罗尼集');
    expect(finalized.pcmMono.length).toBe(1600);
    expect(finalized.totalLinesCount).toBe(3 + ep3.verses.length);
    expect(finalized.completedLinesCount).toBe(1);

    // 7. Source-level invariant in DouyinMantraTheater: end-of-mantra completion routes through
    //    handleChantingMantraCompleted (never auto-calling handleFinishAndExportChanting) and
    //    ChantingExportModal is strictly gated behind chantingExportModalOpen.
    const theaterSrc = readFileSync(
      resolve(process.cwd(), 'src/components/theater/DouyinMantraTheater.tsx'),
      'utf8'
    );
    expect(theaterSrc).toContain('void ctx.onMantraCompleted();');
    expect(theaterSrc).not.toContain('void ctx.finishFn(true);');
    expect(theaterSrc).toContain('{chantingExportModalOpen && completedChantRecording && (');
    expect(theaterSrc).toContain('onClose={() => setChantingExportModalOpen(false)}');
  });

  it('starts a shorter next mantra at verse 1 (never jumping to its last line) and avoids cross-mantra pronCache collisions in continuous chanting', () => {
    const entryAId = 'db1-fangshan-F28n1071_pF28p0116b1101'; // 12 verses (不空羂索自在王陀羅尼)
    const entryBId = 'db1-fangshan-F28n1071_pF28p0116b1901'; // 10 verses (不空羂索心陀羅尼)

    // 1. Render 1 immediately after Entry A (verse 12 / idx 11) switches to Entry B (10 verses):
    //    even before any effect commits, resolveEntryScopedFocus MUST return verse 0, segment 0
    //    (NEVER leaking Entry A's idx 11 or clamping it to Entry B's final line idx 9!).
    const stalePrevFocus = { entryId: entryAId, verseIdx: 11, segmentIdx: 2 };
    const resolvedB = resolveEntryScopedFocus({
      focusState: stalePrevFocus,
      currentEntryId: entryBId,
      stageVersesCount: 10,
      pendingInitialVerse: null,
    });
    expect(resolvedB).toEqual({ verseIdx: 0, segmentIdx: 0, isStaleEntry: true });

    // Explicit initialVerseIdx for Entry B is respected and safely clamped
    const resolvedPending = resolveEntryScopedFocus({
      focusState: stalePrevFocus,
      currentEntryId: entryBId,
      stageVersesCount: 10,
      pendingInitialVerse: { entryId: entryBId, verseIdx: 3 },
    });
    expect(resolvedPending).toEqual({ verseIdx: 3, segmentIdx: 0, isStaleEntry: true });

    // 2. Hydration clamp MUST strictly no-op when focusState still belongs to Entry A
    //    (preventing the old effect race where setFocusVerseIdx(9) overwrote setFocusVerseIdx(0)!).
    expect(clampEntryScopedFocus(stalePrevFocus, entryBId, entryBId, 10)).toBe(stalePrevFocus);
    // And once focusState belongs to Entry B at verse 0, clamp preserves verse 0!
    const freshBFocus = { entryId: entryBId, verseIdx: 0, segmentIdx: 0 };
    expect(clampEntryScopedFocus(freshBFocus, entryBId, entryBId, 10)).toBe(freshBFocus);
    // Clamping still protects same-entry shortening (e.g. starter verses shorter after hydration)
    expect(
      clampEntryScopedFocus({ entryId: entryBId, verseIdx: 14, segmentIdx: 0 }, entryBId, entryBId, 10)
    ).toEqual({ entryId: entryBId, verseIdx: 9, segmentIdx: 0 });

    // 3. Collection auto-advance binder readiness guard rejects stale non-zero targets & unhydrated stubs
    expect(
      isCollectionEpisodeChantingTargetReady({
        targetEntryId: entryBId,
        currentEntryId: entryBId,
        stageEntryId: entryBId,
        isHydratingFullText: false,
        isWaitingCloudMantraHydration: false,
        focusVerseIdx: 9,
        focusSegmentIdx: 0,
        activeTarget: { verseIdx: 9, segmentIdx: 0 },
      })
    ).toBe(false);
    expect(
      isCollectionEpisodeChantingTargetReady({
        targetEntryId: entryBId,
        currentEntryId: entryBId,
        stageEntryId: entryBId,
        isHydratingFullText: false,
        isWaitingCloudMantraHydration: true,
        focusVerseIdx: 0,
        focusSegmentIdx: 0,
        activeTarget: { verseIdx: 0, segmentIdx: 0 },
      })
    ).toBe(false);
    expect(
      isCollectionEpisodeChantingTargetReady({
        targetEntryId: entryBId,
        currentEntryId: entryBId,
        stageEntryId: entryBId,
        isHydratingFullText: false,
        isWaitingCloudMantraHydration: false,
        focusVerseIdx: 0,
        focusSegmentIdx: 0,
        activeTarget: { verseIdx: 0, segmentIdx: 0 },
      })
    ).toBe(true);

    // 4. Cross-mantra PhoneticChantSession pronCache regression:
    //    Mantra A and Mantra B share identical segmentKeys ("3:0", "4:0", "7:0", "9:0") with the SAME
    //    syllable counts (5, 5, 1, 2) but totally different Sanskrit words (bodhisattvāya vs amoghapāśa,
    //    oṃ vs hūṃ, hūṃ hūṃ vs svāhā). Replacing lines on entry switch MUST compile Mantra B's lexicon,
    //    never returning Mantra A's cached pronunciation!
    const buildTarget = (verseIdx: number, iast: string, modernPhoneticZh: string) =>
      buildChantingLineTarget(
        buildSemanticTheaterVerseSegments({
          verse: {
            ...makeChantingTestEntry().verses[0],
            id: `v-${verseIdx}-${iast}`,
            index: verseIdx + 1,
            iast,
            modernPhoneticZh,
            classicalTranslitZh: '',
          },
          verseIdx,
          display: resolveTheaterVerseDisplay(
            {
              ...makeChantingTestEntry().verses[0],
              id: `v-${verseIdx}-${iast}`,
              index: verseIdx + 1,
              iast,
              modernPhoneticZh,
              classicalTranslitZh: '',
            },
            false
          ),
          layers: ALL_LAYERS,
        })[0]
      );

    const mantraATargets = [
      buildTarget(7, 'oṃ', '嗡'),
      buildTarget(9, 'hūṃ hūṃ', '吽 吽'),
    ];
    const mantraBTargets = [
      buildTarget(7, 'hūṃ', '吽'),
      buildTarget(9, 'svāhā', '斯瓦 哈'),
    ];

    const session = new PhoneticChantSession(
      mantraATargets.map(chantingTargetToLexicon),
      getMandarinPinyinsForChar,
      {},
      {},
      mantraATargets.map((t) => t.segmentKey)
    );
    const getPronSignature = (s: PhoneticChantSession) => {
      const prons = (
        s as unknown as {
          pronunciations: Array<{
            variants: Array<{ text: string; phones: Array<{ label: string; track: number }> }>;
          }>;
        }
      ).pronunciations;
      return prons.map(
        (p) =>
          `${p.variants[0]?.text ?? ''}:${p.variants[0]?.phones.map((ph) => `${ph.label}#${ph.track}`).join(',') ?? ''}`
      );
    };
    const sigA = getPronSignature(session);

    session.replaceLines(
      mantraBTargets.map(chantingTargetToLexicon),
      mantraBTargets.map((t) => t.segmentKey),
      session.latestFrame,
      false
    );
    const sigB = getPronSignature(session);

    const freshSessionB = new PhoneticChantSession(
      mantraBTargets.map(chantingTargetToLexicon),
      getMandarinPinyinsForChar,
      {},
      {},
      mantraBTargets.map((t) => t.segmentKey)
    );
    const expectedSigB = getPronSignature(freshSessionB);

    expect(sigB.length).toBe(3);
    expect(sigB.every((x) => x.length > 2)).toBe(true);
    expect(sigB).toEqual(expectedSigB);
    expect(sigB).not.toEqual(sigA);

    // 5. Source-level guardrails in DouyinMantraTheater: entry-scoped focus & collection readiness guard wired
    const theaterSrc = readFileSync(
      resolve(process.cwd(), 'src/components/theater/DouyinMantraTheater.tsx'),
      'utf8'
    );
    expect(theaterSrc).toContain('resolveEntryScopedFocus({');
    expect(theaterSrc).toContain('clampEntryScopedFocus(prev, currentEntry.id, stageEntry.id');
    expect(theaterSrc).toContain('setFocusPosition({ entryId: target.id, verseIdx: 0, segmentIdx: 0 });');
    expect(theaterSrc).toContain('isCollectionEpisodeChantingTargetReady({');
  });
});


