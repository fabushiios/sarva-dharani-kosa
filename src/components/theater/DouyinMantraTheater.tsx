import '../../styles/theater.css';
import '../../styles/chanting.css';
import '../../styles/han-mantra-reconstructor.css';
import React, {
  Suspense,
  useCallback,
  useDeferredValue,
  useEffect,
  useLayoutEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
} from 'react';
import {
  AlignJustify,
  ArrowLeft,
  BookMarked,
  BookOpen,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Clock,
  Code2,
  Compass,
  Copy,
  Database,
  Download,
  EyeOff,
  FileAudio,
  Flame,
  Globe,
  GraduationCap,
  GripVertical,
  Heart,
  Image as ImageIcon,
  Layers,
  LayoutGrid,
  LayoutList,
  Library,
  Loader2,
  Maximize2,
  Mic,
  Minimize2,
  Moon,
  MoveVertical,
  Pause,
  Play,
  Repeat,
  RotateCcw,
  ScrollText,
  Search,
  Share2,
  SlidersHorizontal,
  Sparkles,
  Sun,
  Trash2,
  Volume2,
  X,
} from 'lucide-react';
import { iastToSiddham } from '../../core/sanskrit/transliterator';
import { isTibetanDominantText } from '../../core/tibetan/tibetanTextCleaner';
import type {
  ActiveWorkspaceTab,
  DharaniEntry,
  DharaniVerse,
  ScriptVisibilityConfig,
} from '../../types/kosaTypes';
import type { CanonCatalogItem } from '../../core/canon/canonLibraryTypes';
import {
  DATABASE_CATALOG_LIST,
  getDatabaseMeta,
  resolveEntryDatabaseId,
  type DatabaseGroupId,
} from '../../core/databases/databaseCatalog';
import type { SearchSuggestionItem } from '../../core/search/searchEngine';
import {
  READING_MODES,
  extractReaderDisplayTitle,
  resolveCuratedClassicPicks,
  resolveEffectiveScriptConfig,
  type ReaderViewLayout,
  type ReadingMode,
} from '../../core/reader/readingPresentation';
import { normalizeRareCharsForOsFilename } from '../../core/share/filenameSanitizer';
import {
  isFangshanReconstructedChantableEntry,
  resolveEntryScriptLayerPresence,
} from '../../core/provenance/fieldProvenanceCore';
import {
  loadChantSoftGuide,
  loadReaderViewLayout,
  loadReadingMode,
  saveChantSoftGuide,
  saveReaderViewLayout,
  saveReadingMode,
} from '../../services/storage/storageService';
import {
  THEATER_CHANNELS,
  accumulateWheelMantraDelta,
  buildCanonTheaterEntries,
  buildTheaterFeedPlaylist,
  resolveTheaterVerseDisplay,
  type TheaterFeedChannel,
  type WheelAccumulatorState,
} from '../../core/theater/theaterFeed';
import {
  buildLightweightCanonCardEntry,
  hasAssociatedImageFolios,
  resolveTheaterCardKind,
  resolveTheaterCardMeta,
} from '../../core/theater/theaterCardKind';
import {
  clampEntryScopedFocus,
  isTheaterPlaybackActive,
  resolveEntryScopedFocus,
  shouldAutoplayAfterEntryTransition,
  shouldAutoplayAfterLineSeek,
  type EntryScopedFocusState,
  type PendingInitialVerseTarget,
  type TheaterEntryAutoplayMode,
} from '../../core/theater/theaterPlaybackPolicy';
import { useTheaterHydratedStageEntry } from '../../core/theater/theaterEntryHydrator';
import {
  isProgrammaticEngineMode,
  sanskritAudioEngine,
  type AudioEngineMode,
  type PlaybackState,
} from '../../services/audio/sanskritAudioEngine';
import { ProgrammaticArticulationTuner } from '../audio/ProgrammaticArticulationTuner';
import { ProgrammaticHanArticulationTuner } from '../audio/ProgrammaticHanArticulationTuner';
import {
  hanSutraAudioEngine,
  isProgrammaticHanMode,
  type HanSutraAudioMode,
} from '../../services/audio/hanSutraAudioEngine';
import { useHanActiveChar, useHanPlaybackCoarseMeta } from '../audio/useHanPlaybackSelector';
import { hasCachedProgrammaticHanModel } from '../../services/audio/programmaticHanClient';
import {
  ensureUnihanPinyinLoaded,
  isUnihanPinyinLoaded,
} from '../../core/chinese/buddhistG2p';
import { TheaterUniversalMediaStage } from './TheaterUniversalMediaStage';
import {
  CHANT_RATE_PRESETS,
  formatChantRateLabel,
  formatChantRateOptionId,
  isRatePresetActive,
} from '../../core/audio/chantRatePresets';
import { useDharaniAudioExport } from '../../services/audio/dharaniAudioExportStore';
import { usePlaybackSelector } from '../audio/usePlaybackSelector';
import type { MeritWikiLink } from '../../core/links/meritWikiLinkEngine';
import {
  loadMeritsEntry,
  type ScriptureMeritProfile,
} from '../../services/corpus/meritsService';
import { collectEntrySources } from '../../core/sources/entrySources';
import { BrandSealIcon } from '../common/BrandSealIcon';
import {
  ensureEntryHydrated,
  isEntryHydrated,
  loadFullCloudCorpus,
} from '../../services/corpus/cloudCorpusService';
import {
  loadChantingSettings,
  loadRecitationSettings,
  loadTheaterParallelColumns,
  loadTheaterSearchHistory,
  pushTheaterSearchHistory,
  removeTheaterSearchHistoryItem,
  saveChantingSettings,
  saveRecitationSettings,
  saveTheaterParallelColumns,
  saveTheaterSearchHistory,
} from '../../services/storage/storageService';
import {
  THEATER_SCRIPT_LAYER_DEFS,
  TheaterLiveFocalVerse,
  type ChantingFocalProgress,
  type ChantingSyllableFeedback,
  type TheaterStageLayerFlags,
  type TheaterStageLayoutMode,
} from './TheaterLiveFocalVerse';
import {
  DEFAULT_SANSKRIT_LAYER_ORDER,
  DEFAULT_TIBETAN_LAYER_ORDER,
  buildSemanticStageWindow,
  buildSemanticTheaterVerseSegments,
  buildTheaterLayerFullCopyText,
  buildTheaterParallelColumnsLayout,
  getLayerDisplayText,
  isIastRubyOverSiddhamActive,
  resolveGhostVerseLines,
  resolveGlobalSemanticSegmentIndex,
  resolveParallelWindowLayerPresence,
  type TheaterScriptLayerId,
} from '../../core/theater/theaterInterlinear';
import {
  buildUnifiedGlyphLineModel,
  countNonGlossHanChars,
  groupUnifiedAtomsByWordMeaning,
  resolveHanSegmentIndexForCharIndex,
  resolveUnifiedLayerHierarchy,
} from '../../core/theater/unifiedGlyphBlocks';
import {
  buildChapterRainbowRailPlan,
  buildRainbowRailSlots,
} from '../../core/theater/theaterRainbowRail';
import {
  collectAllSutraMantras,
  findActiveFlattenedMantraIndex,
  findChapterIndexForVerse,
  findSubSectionIndexForVerse,
  formatCompactVerseCountLabel,
  isMantraDrivenChapterList,
  stripRedundantChapterOrdinalPrefix,
  type SutraChapter,
  type SutraChapterMantra,
} from '../../core/theater/sutraChapters';
import {
  consolidateFeedEntriesToFullSutras,
  isConsolidatedSutraMantraFragment,
  locateMantraVerseIndexInSutra,
  resolveConsolidatedParentSutra,
  type SutraMantraJumpTarget,
} from '../../core/theater/sutraMantraConsolidation';
import { PhoneticText } from '../common/PhoneticText';
import { SiddhamAksharaRuby, SiddhamStringRuby } from '../common/SiddhamIastRubyText';
import { StreamSentinel } from '../common/StreamSentinel';
import {
  TheaterDiscoveryHome,
  type DiscoveryCategoryId,
  type TheaterOpenCardOptions,
} from './TheaterDiscoveryHome';
import * as theaterSmartFacetsMod from '../../core/theater/theaterSmartFacets';
import {
  getEntryClickableSmartTags,
  resolveSutraCollectionForEntry,
  type TheaterClickableSmartTag,
} from '../../core/theater/theaterSmartFacets';
import {
  getCatalogStubHint,
  getEffectiveEntryVerseCount,
} from '../../core/corpus/catalogIndexTypes';
import {
  MantraWheelSvg,
  TheaterBackdropMantraWheel,
  TheaterCornerMantraWheelButton,
  buildFullMantraWheelModel,
  ensureWheelFontsLoaded,
  renderMantraWheelToCanvas,
  type MantraContentSelection,
} from './MantraWheelSvg';
import { MantraWheelZoomModal } from './MantraWheelZoomModal';
import { analyzeTibetanSyllables } from '../../core/tibetan/tibetanPhonology';
import { TheaterBottomRainbowScrubber } from './TheaterBottomRainbowScrubber';
import { TheaterLeftRainbowVerseRail } from './TheaterLeftRainbowVerseRail';
import { TheaterChaptersPanel } from './TheaterChaptersPanel';
import {
  RecitationBottomTileBankZone,
  RecitationDragGhost,
  RecitationFocalDropZones,
  RecitationFocalMask,
} from '../recitation/MultiColumnRecitationZones';
import { useMultiColumnReciteDrag } from '../recitation/useMultiColumnReciteDrag';
import { RecitationBottomControls } from '../recitation/RecitationBottomControls';
import { ChantingBottomControls } from '../chanting/ChantingBottomControls';
import { ChantingExportModal } from '../chanting/ChantingExportModal';
import {
  resolveNextPingPongAnchor,
  resolvePingPongRows,
  type ChantingPingPongAnchor,
} from '../../core/chanting/chantingPingPongSlots';
import {
  buildChantingLineTarget,
  buildProgressFromCount,
  createInitialLineProgress,
  getChantingColorPalette,
  type ChantingColorThemeId,
  type ChantingLineProgressState,
  type ChantingSettings,
} from '../../core/chanting/chantingAlignmentEngine';
import {
  findNextChantableCollectionEpisode,
  isCollectionEpisodeChantingTargetReady,
  resolveChantingCompletionAction,
} from '../../core/chanting/chantingCompletionPolicy';
import {
  LiveChantingController,
  type ActiveRecognitionEngine,
  type ChantingTargetLocation,
  type CompletedChantingRecording,
} from '../../services/chanting/liveChantingController';
import type { ChantingVideoFrameSnapshot } from '../../services/chanting/chantingVideoRecorder';
import type { LineScore, SyllableScore } from '../../core/chanting/phonetic/pronunciationScorer';
import {
  readingStyleLabelZh,
  type ReadingStyleSnapshot,
} from '../../core/chanting/phonetic/readingStyleDetector';
import {
  ensurePhoneRecognizer,
  getPhoneRecognizerStatus,
  retryPhoneRecognizer,
  setActiveChantingRecognitionMode,
  subscribePhoneRecognizerStatus,
  type PhoneRecognizerStatus,
  type PhoneticLiveDiagnostics,
} from '../../services/chanting/phoneticChantingEngine';
import {
  RECITATION_AUTO_ADVANCE_DELAY_MS,
  clampRecitationSeconds,
  clampRecitationUnits,
  formatRecitationCountdown,
  type RecitationPhase,
  type RecitationSettings,
} from '../../core/recitation/recitationEngine';
import {
  buildAllColumnsRecallState,
  createInitialMultiColumnRecitationState,
  getRequiredRecallLayers,
  isMultiColumnContentVisible,
  isMultiColumnRecallBoardVisible,
  multiColumnRecitationReducer,
  shouldMaskMultiColumnFocalContent,
  type MultiColumnRecitationState,
} from '../../core/recitation/multiColumnRecitation';
import {
  buildMultiColumnRecitationCard,
  buildRecitationStageWindow,
  type MultiColumnRecitationCard,
  type RecitationStageCursor,
  type RecitationStageWindowResult,
} from '../../core/recitation/recitationStageWindow';
import { lazyWithRetry } from '../../core/network/chunkLoadRecovery';

const INITIAL_DRAWER_FLOW_LIMIT = 1200;
const STREAM_DRAWER_FLOW_BATCH = 1200;
const INITIAL_DRAWER_VERSE_LIMIT = 48;
const STREAM_DRAWER_VERSE_BATCH = 64;

const InlineOriginalTextPanel = lazyWithRetry(() =>
  import('../reader/InlineOriginalTextPanel').then((m) => ({
    default: m.InlineOriginalTextPanel,
  }))
);
const FullDharaniSummaryCard = lazyWithRetry(() =>
  import('../reader/FullDharaniSummaryCard').then((m) => ({
    default: m.FullDharaniSummaryCard,
  }))
);
const VerseBlock = lazyWithRetry(() =>
  import('../reader/VerseBlock').then((m) => ({
    default: m.VerseBlock,
  }))
);
const InlineCompanionAiPane = lazyWithRetry(() =>
  import('../reader/ReaderCompanionDrawer').then((m) => ({
    default: m.InlineCompanionAiPane,
  }))
);
const TheaterMeritsShowcase = lazyWithRetry(() =>
  import('./TheaterMeritsShowcase').then((m) => ({
    default: m.TheaterMeritsShowcase,
  }))
);
let theaterSearchViewPrefetched = false;
function prefetchTheaterSearchView(): void {
  if (theaterSearchViewPrefetched || typeof window === 'undefined') return;
  theaterSearchViewPrefetched = true;
  void import('./TheaterSearchResultsView').catch(() => {});
}

const TheaterSearchResultsView = lazyWithRetry(() =>
  import('./TheaterSearchResultsView').then((m) => ({
    default: m.TheaterSearchResultsView,
  }))
);
const TheaterCanonReaderModal = lazyWithRetry(() =>
  import('./TheaterCanonReaderModal').then((m) => ({
    default: m.TheaterCanonReaderModal,
  }))
);
const HanMantraReconstructionStudio = lazyWithRetry(() =>
  import('../sanskrit/HanMantraReconstructionStudio').then((m) => ({
    default: m.HanMantraReconstructionStudio,
  }))
);

type SearchEngineMod = typeof import('../../core/search/searchEngine');
let cachedSearchEngineMod: SearchEngineMod | null = null;
let searchEngineModPromise: Promise<SearchEngineMod> | null = null;
function loadSearchEngineModule(): Promise<SearchEngineMod> {
  if (cachedSearchEngineMod) return Promise.resolve(cachedSearchEngineMod);
  if (!searchEngineModPromise) {
    searchEngineModPromise = import('../../core/search/searchEngine').then((m) => {
      cachedSearchEngineMod = m;
      return m;
    });
  }
  return searchEngineModPromise;
}

type CanonCatalogSearchMod = typeof import('../../services/canon/canonCatalogSearchService');
let cachedCanonCatalogSearchMod: CanonCatalogSearchMod | null = null;
let canonCatalogSearchModPromise: Promise<CanonCatalogSearchMod> | null = null;
function loadCanonCatalogSearchModule(): Promise<CanonCatalogSearchMod> {
  if (cachedCanonCatalogSearchMod) return Promise.resolve(cachedCanonCatalogSearchMod);
  if (!canonCatalogSearchModPromise) {
    canonCatalogSearchModPromise = import('../../services/canon/canonCatalogSearchService').then((m) => {
      cachedCanonCatalogSearchMod = m;
      return m;
    });
  }
  return canonCatalogSearchModPromise;
}

type TheaterDrawerTab = 'scroll' | 'chapters' | 'original' | 'merits' | 'ai' | 'collection' | 'library';
export type TheaterViewMode = 'home' | 'search' | 'fullscreen';

export interface TheaterStageState {
  viewMode: TheaterViewMode;
  entry: DharaniEntry | null;
  searchQuery: string;
}

export interface TheaterSyncSignal {
  nonce: number;
  viewMode: TheaterViewMode;
  searchQuery?: string;
  entry?: DharaniEntry | null;
}

export interface DouyinMantraTheaterProps {
  activeEntry: DharaniEntry;
  allEntries: DharaniEntry[];
  canonCatalog: CanonCatalogItem[];
  isLoadingCorpusCatalog?: boolean;
  dbCounts: ReadonlyMap<DatabaseGroupId, number>;
  activeDatabaseId: DatabaseGroupId | 'all';
  onSelectDatabaseId: (dbId: DatabaseGroupId | 'all') => void;
  onSelectEntry: (entryId: string) => void;
  bookmarkedIds: ReadonlySet<string>;
  onToggleBookmark: (entryId: string) => void;
  scriptConfig: ScriptVisibilityConfig;
  onScriptConfigChange: (next: ScriptVisibilityConfig) => void;
  playbackState: PlaybackState;
  onStopPlayback: () => void;
  onPlaySingleSyllable: (iastSyl: string) => void;
  onRequestShare: (entry: DharaniEntry, verseIdx?: number | null) => void;
  onSelectSearchSuggestion?: (item: SearchSuggestionItem) => void;
  onSubmitFullSearch?: (query: string) => void;
  onSwitchToScriptorium: (targetTab?: ActiveWorkspaceTab) => void;
  onAskBuddhistAiFull: (entry: DharaniEntry) => void;
  onOpenWikiLinkEntry?: (targetEntry: DharaniEntry) => void;
  theme: 'light' | 'dark';
  onToggleTheme: () => void;
  initialViewMode?: TheaterViewMode;
  initialSearchQuery?: string;
  initialCategory?: DiscoveryCategoryId;
  initialSmartTagId?: string | null;
  initialFeedIds?: string[] | null;
  initialDrawerTab?: TheaterDrawerTab | null;
  /** Optional initial media stage mode ('folios' opens directly in the IIIF image gallery for hybrid folio entries) */
  initialStageMediaViewMode?: 'auto' | 'folios';
  /** Emitted whenever theater view mode, focused entry (incl. transient CBETA card), or search query changes */
  onStageStateChange?: (state: TheaterStageState) => void;
  /** External Back/Forward (`popstate`) signal synchronizing theater view mode & query without history loops */
  syncSignal?: TheaterSyncSignal | null;
  /** Optional deterministic stage layout mode override for unit tests ('parallel' wide desktop vs 'stacked' mobile) */
  overrideStageLayoutMode?: TheaterStageLayoutMode;
  /** Optional initial speed selector anchor for deterministic SSR/unit tests */
  initialRateMenuAnchor?: 'dock' | 'caption' | null;
  /** Optional deterministic hovered slot index for left rainbow rail SSR/unit tests */
  overrideRainbowHoveredSlotIndex?: number | null;
  /** Optional deterministic hovered slot index for bottom rainbow scrubber SSR/unit tests */
  overrideScrubberHoveredSlotIndex?: number | null;
  /** Optional initial recitation flashcard mode for deterministic SSR/unit tests */
  initialRecitationMode?: boolean;
  /** Optional initial recitation phase for deterministic SSR/unit tests */
  initialRecitationPhase?: RecitationPhase;
  /** Optional initial recitation settings override for deterministic SSR/unit tests */
  initialRecitationSettings?: Partial<RecitationSettings>;
  /** Optional initial focused verse index for deterministic SSR/unit tests */
  initialFocusVerseIdx?: number;
  /** Optional initial stage script layer toggle overrides for deterministic SSR/unit tests */
  initialStageLayers?: Partial<TheaterStageLayerFlags>;
  /** Optional initial voice-tracked chanting mode ("念诵模式") for deterministic SSR/unit tests */
  initialChantingMode?: boolean;
  /** Optional deterministic completed unit count on the focal line in chanting mode for unit tests */
  initialChantingCompletedCount?: number;
  /** Optional deterministic dual-color palette for chanting mode unit tests */
  initialChantingColorTheme?: ChantingColorThemeId;
  /** Optional pre-finalized recording to open the export modal in deterministic SSR/unit tests */
  initialChantingExportModalRecording?: CompletedChantingRecording | null;
}

const PARALLEL_DESKTOP_MIN_VIEWPORT_PX = 961;
const PARALLEL_DESKTOP_MIN_STAGE_PX = 860;

const POPULAR_SEARCH_CHIPS = [
  '大悲咒',
  '大白伞盖',
  '心经',
  '楞严咒',
  '大宝积经',
  '药师咒',
  '佛顶尊胜',
  '金刚经',
  '准提咒',
  '无量寿',
] as const;

interface SanskritApiModelProgressHint {
  isApiActive: boolean;
  percent: number;
  phase: 'idle' | 'runtime' | 'downloading' | 'compiling' | 'ready' | 'error';
  loadedBytes: number;
  totalBytes: number;
}

function formatModelSizeMb(bytes: number): string {
  return (bytes / (1024 * 1024)).toFixed(1);
}

/** Quiet idle/loading whisper — disappears during local playback, but shows real-time Sanskrit ONNX model progress whenever reading via Cloud API */
const TheaterStatusWhisper: React.FC<{
  isPlaying: boolean;
  isLoadingAudio: boolean;
  audioUnlocked: boolean;
  hasMultipleVerses: boolean;
  autoplayBlocked?: boolean;
  playbackError?: string | null;
  loadingText?: string;
  idleText?: string;
  sanskritApiModelProgress?: SanskritApiModelProgressHint | null;
  compact?: boolean;
}> = React.memo(
  ({
    isPlaying,
    isLoadingAudio,
    audioUnlocked,
    hasMultipleVerses,
    autoplayBlocked,
    playbackError,
    loadingText,
    idleText,
    sanskritApiModelProgress,
    compact = false,
  }) => {
    const showSanskritApiProgress = Boolean(
      sanskritApiModelProgress?.isApiActive &&
        sanskritApiModelProgress.phase !== 'ready' &&
        (isPlaying || isLoadingAudio)
    );

    if (showSanskritApiProgress && sanskritApiModelProgress) {
      const pct = Math.max(0, Math.min(100, Math.round(sanskritApiModelProgress.percent)));
      const phase = sanskritApiModelProgress.phase;
      const hasByteMetrics =
        phase === 'downloading' &&
        sanskritApiModelProgress.totalBytes > 0 &&
        sanskritApiModelProgress.loadedBytes > 0;
      const mbSuffix =
        !compact && hasByteMetrics
          ? ` (${formatModelSizeMb(sanskritApiModelProgress.loadedBytes)}/${formatModelSizeMb(sanskritApiModelProgress.totalBytes)} MB)`
          : '';
      const phaseLabel =
        phase === 'compiling'
          ? compact
            ? `编译梵音模型 ${pct}%`
            : `编译本地梵音模型 ${pct}%`
          : phase === 'downloading'
            ? `加载梵音模型 ${pct}%${mbSuffix}`
            : compact
              ? `初始化梵音模型 ${pct}%`
              : `初始化本地梵音模型 ${pct}%`;
      const prefix = isLoadingAudio
        ? compact
          ? 'API 连接中'
          : '云端梵音 API 连接中'
        : compact
          ? 'API 朗读中'
          : '云端梵音 API 朗读中';
      return (
        <div
          id="theater-sanskrit-model-progress"
          className={`theater-live-halo is-api-model-progress ${compact ? 'is-compact' : ''}`}
          role="status"
          aria-live="polite"
          data-onnx-phase={phase}
          data-onnx-percent={pct}
        >
          <Loader2 size={compact ? 11 : 13} className="spin-icon" aria-hidden="true" />
          <span className="theater-model-progress-text">
            {prefix} · {phaseLabel}
          </span>
          <span
            className="theater-model-progress-track"
            role="progressbar"
            aria-label="梵音模型加载进度"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={pct}
          >
            <span
              className="theater-model-progress-fill"
              style={{ width: `${Math.max(4, pct)}%` }}
            />
          </span>
        </div>
      );
    }

    if (isLoadingAudio) {
      return (
        <div className="theater-live-halo is-loading" role="status">
          <Loader2 size={14} className="spin-icon" />
          <span>{loadingText || '正在唤醒 48kHz 古典梵音…'}</span>
        </div>
      );
    }

    if (isPlaying) {
      return null;
    }

    if (autoplayBlocked) {
      return (
        <div className="theater-live-halo is-idle is-unlock-hint" role="status">
          <Play size={11} fill="currentColor" aria-hidden="true" />
          <span>轻触屏幕开启 48kHz 梵音</span>
        </div>
      );
    }

    if (playbackError) {
      return (
        <div className="theater-live-halo is-idle is-error-hint" role="status">
          <Play size={11} fill="currentColor" aria-hidden="true" />
          <span>{playbackError}</span>
        </div>
      );
    }

    return (
      <div className="theater-live-halo is-idle">
        <Play size={11} fill="currentColor" aria-hidden="true" />
        <span>
          {idleText ||
            (audioUnlocked
              ? hasMultipleVerses
                ? '轻触继续持诵 · 拖动词幕选句 · 滚轮/上下滑换咒'
                : '轻触继续持诵 · 滚轮/上下滑切换经咒'
              : hasMultipleVerses
                ? '轻触开启 48kHz 梵音 · 拖动词幕选句 · 滚轮换咒'
                : '轻触开启 48kHz 梵音 · 滚轮/上下滑刷下一咒')}
        </span>
      </div>
    );
  }
);

const DouyinMantraTheaterInner: React.FC<DouyinMantraTheaterProps> = ({
  activeEntry,
  allEntries,
  canonCatalog,
  isLoadingCorpusCatalog = false,
  dbCounts,
  activeDatabaseId,
  onSelectDatabaseId,
  onSelectEntry,
  bookmarkedIds,
  onToggleBookmark,
  scriptConfig,
  onScriptConfigChange,
  playbackState,
  onStopPlayback,
  onPlaySingleSyllable,
  onRequestShare,
  onSwitchToScriptorium,
  onAskBuddhistAiFull,
  onOpenWikiLinkEntry,
  theme,
  onToggleTheme,
  initialViewMode = 'home',
  initialSearchQuery = '',
  initialCategory = 'all',
  initialSmartTagId = null,
  initialFeedIds = null,
  initialDrawerTab = null,
  initialStageMediaViewMode = 'auto',
  onStageStateChange,
  syncSignal = null,
  overrideStageLayoutMode,
  initialRateMenuAnchor = null,
  overrideRainbowHoveredSlotIndex,
  overrideScrubberHoveredSlotIndex,
  initialRecitationMode = false,
  initialRecitationPhase,
  initialRecitationSettings,
  initialFocusVerseIdx = 0,
  initialStageLayers,
  initialChantingMode = false,
  initialChantingCompletedCount,
  initialChantingColorTheme,
  initialChantingExportModalRecording = null,
}) => {
  const [viewMode, setViewMode] = useState<TheaterViewMode>(initialViewMode);
  const [recitationMode, setRecitationMode] = useState<boolean>(
    Boolean(initialRecitationMode) && !initialChantingMode
  );
  const [chantingMode, setChantingMode] = useState<boolean>(Boolean(initialChantingMode));
  const [chantingSettings, setChantingSettings] = useState<ChantingSettings>(() => {
    const stored = loadChantingSettings();
    const defaultAspect =
      typeof window !== 'undefined' && window.innerWidth < PARALLEL_DESKTOP_MIN_VIEWPORT_PX
        ? '9:16'
        : stored.videoAspect;
    return {
      ...stored,
      videoAspect: defaultAspect,
      colorTheme: initialChantingColorTheme ?? stored.colorTheme,
    };
  });
  const [chantingPhase, setChantingPhase] = useState<
    'idle' | 'listening' | 'paused' | 'completed'
  >('idle');
  const [chantingLineProgress, setChantingLineProgress] = useState<ChantingLineProgressState>(
    () => createInitialLineProgress()
  );
  const [chantingLineCompleteFlash, setChantingLineCompleteFlash] = useState<boolean>(false);
  const [chantingPairAnchor, setChantingPairAnchor] =
    useState<ChantingPingPongAnchor | null>(null);
  const [pingPongHintSeen, setPingPongHintSeen] = useState<boolean>(() => {
    if (typeof window === 'undefined') return false;
    try {
      return window.localStorage.getItem('sarva_chant_pingpong_hint_seen_v1') === '1';
    } catch {
      return false;
    }
  });
  const pingPongVisitedSlot1Ref = useRef<boolean>(false);
  const [chantingTelemetry, setChantingTelemetry] = useState<{
    meterLevel: number;
    waveformBars: number[];
    isVoiced: boolean;
    recognizedSnippet: string;
    elapsedSec: number;
    activeEngine: ActiveRecognitionEngine;
    notice: string | null;
  }>({
    meterLevel: 0,
    waveformBars: new Array<number>(16).fill(0.08),
    isVoiced: false,
    recognizedSnippet: '',
    elapsedSec: 0,
    activeEngine: 'hybrid',
    notice: null,
  });
  const [chantingError, setChantingError] = useState<string | null>(null);
  const [phoneModelStatus, setPhoneModelStatus] = useState<PhoneRecognizerStatus>(() =>
    getPhoneRecognizerStatus()
  );
  const [chantingLineScores, setChantingLineScores] = useState<Record<string, LineScore>>({});
  const [lastChantingScore, setLastChantingScore] = useState<{
    segmentKey: string;
    score: LineScore;
    unitLabels: string[];
  } | null>(null);
  const [detectedChantStyle, setDetectedChantStyle] = useState<ReadingStyleSnapshot | null>(null);
  const [activeChantIssue, setActiveChantIssue] = useState<{
    segmentKey: string;
    label: string;
    syllable: SyllableScore;
  } | null>(null);
  const [chantDebugEnabled] = useState<boolean>(() => {
    if (typeof window === 'undefined') return false;
    try {
      return new URLSearchParams(window.location.search).get('chantDebug') === '1';
    } catch {
      return false;
    }
  });
  const [chantLiveDiag, setChantLiveDiag] = useState<PhoneticLiveDiagnostics | null>(null);
  const chantingTargetLabelsRef = useRef<Map<string, string[]>>(new Map());
  const [isFinalizingChantExport, setIsFinalizingChantExport] = useState<boolean>(false);
  const [completedChantRecording, setCompletedChantRecording] = useState<{
    recording: CompletedChantingRecording;
    isFullCompletion: boolean;
  } | null>(() =>
    initialChantingExportModalRecording
      ? { recording: initialChantingExportModalRecording, isFullCompletion: true }
      : null
  );
  const [chantingExportModalOpen, setChantingExportModalOpen] = useState<boolean>(() =>
    Boolean(initialChantingExportModalRecording)
  );
  const [hasPendingChantRecording, setHasPendingChantRecording] = useState<boolean>(false);
  const [chantingCollectionSwitchNotice, setChantingCollectionSwitchNotice] = useState<string | null>(
    null
  );
  const chantingCollectionSwitchNoticeTimerRef = useRef<number | null>(null);
  const chantingCompletedNaturallyRef = useRef<boolean>(
    Boolean(initialChantingExportModalRecording)
  );
  const chantingSeekedAfterCompleteRef = useRef<boolean>(false);
  const chantingPendingCollectionAdvanceRef = useRef<{
    targetEntryId: string;
    collectionTitleZh: string;
    nextEpisodeIndex: number;
    totalCount: number;
    continueListening: boolean;
  } | null>(null);
  const chantingControllerRef = useRef<LiveChantingController | null>(null);
  const chantingAutoAdvanceTimerRef = useRef<number | null>(null);
  const chantingAutoAdvanceTargetKeyRef = useRef<string | null>(null);
  const chantingAnchorEntryIdRef = useRef<string>('');
  const chantingPendingCarryoverRef = useRef<string>('');
  const prevChantSegKeyRef = useRef<string>('');
  const chantingPhaseRef = useRef<'idle' | 'listening' | 'paused' | 'completed'>('idle');
  chantingPhaseRef.current = chantingPhase;
  const chantingStartOrPauseRef = useRef<() => void>(() => {});
  const [recitationSettings, setRecitationSettings] = useState<RecitationSettings>(() => {
    const stored = loadRecitationSettings();
    if (!initialRecitationSettings) return stored;
    return {
      unitsPerLine: clampRecitationUnits(
        initialRecitationSettings.unitsPerLine ?? stored.unitsPerLine
      ),
      useOriginalVerses:
        initialRecitationSettings.useOriginalVerses ?? stored.useOriginalVerses,
      countdownSeconds: clampRecitationSeconds(
        initialRecitationSettings.countdownSeconds ?? stored.countdownSeconds
      ),
    };
  });
  const [recitationCompletedSegKeys, setRecitationCompletedSegKeys] = useState<ReadonlySet<string>>(
    () => new Set()
  );
  const [reciteAdvanceTick, setReciteAdvanceTick] = useState<number>(0);
  const [recitationSession, dispatchRecitation] = useReducer(
    multiColumnRecitationReducer,
    undefined,
    (): MultiColumnRecitationState => {
      const base = createInitialMultiColumnRecitationState(recitationSettings.countdownSeconds);
      if (!initialRecitationPhase) return base;
      if (initialRecitationPhase === 'memorizing') {
        return { ...base, phase: 'memorizing' };
      }
      if (initialRecitationPhase === 'paused') {
        return {
          ...base,
          phase: 'paused',
          pausedFrom: 'memorizing',
          remainingMs: Math.round(base.totalDurationMs * 0.6),
        };
      }
      if (initialRecitationPhase === 'completed') {
        return { ...base, phase: 'completed' };
      }
      return base;
    }
  );
  const isAutoAdvancingReciteRef = useRef<boolean>(false);
  const unifiedStageBodyRef = useRef<HTMLDivElement | null>(null);
  const [returnBrowseMode, setReturnBrowseMode] = useState<'home' | 'search'>(
    initialViewMode === 'search' ? 'search' : 'home'
  );
  const [channel, setChannel] = useState<TheaterFeedChannel>('recommend');
  const [discoveryCategory, setDiscoveryCategory] = useState<DiscoveryCategoryId>(initialCategory);
  const [discoverySmartTagId, setDiscoverySmartTagId] = useState<string | null>(initialSmartTagId);
  const homeFilteredFeedRef = useRef<DharaniEntry[]>([]);
  const [fullscreenFeedIds, setFullscreenFeedIds] = useState<string[] | null>(
    initialFeedIds && initialFeedIds.length > 0 ? initialFeedIds : null
  );
  const initialConsolidatedResolution = useMemo(
    () =>
      initialViewMode === 'fullscreen'
        ? resolveConsolidatedParentSutra(activeEntry, canonCatalog)
        : null,
    // eslint-disable-next-line react-hooks/exhaustive-deps
    []
  );
  const [transientFullscreenEntry, setTransientFullscreenEntry] = useState<DharaniEntry | null>(
    () => initialConsolidatedResolution?.parentEntry ?? null
  );
  const [feedAnchorId, setFeedAnchorId] = useState<string>(
    () => initialConsolidatedResolution?.parentEntry.id ?? activeEntry.id
  );
  const [visitHistory, setVisitHistory] = useState<string[]>([]);
  const [focusPosition, setFocusPosition] = useState<EntryScopedFocusState>(() => ({
    entryId: initialConsolidatedResolution?.parentEntry.id ?? activeEntry.id,
    verseIdx: initialFocusVerseIdx,
    segmentIdx: 0,
  }));
  const pendingInitialVerseIdxRef = useRef<PendingInitialVerseTarget | null>(null);
  const pendingMantraJumpRef = useRef<SutraMantraJumpTarget | null>(
    initialConsolidatedResolution?.jumpTarget ?? null
  );
  const lastRedirectedFragmentIdRef = useRef<string | null>(
    initialConsolidatedResolution ? activeEntry.id : null
  );
  const [mantraJumpNotice, setMantraJumpNotice] = useState<string | null>(null);
  const mantraJumpNoticeTimerRef = useRef<number | null>(null);
  const [drawerTab, setDrawerTab] = useState<TheaterDrawerTab | null>(initialDrawerTab);
  const [acousticOpen, setAcousticOpen] = useState<boolean>(false);
  const [mobileLayerSheetOpen, setMobileLayerSheetOpen] = useState<boolean>(false);
  const [modeSettingsOpen, setModeSettingsOpen] = useState<boolean>(false);
  const [rateMenuAnchor, setRateMenuAnchor] = useState<'dock' | 'caption' | null>(
    initialRateMenuAnchor
  );
  const rateMenuOpen = rateMenuAnchor !== null;
  const [searchOpen, setSearchOpen] = useState<boolean>(false);
  const [searchDraft, setSearchDraft] = useState<string>(initialSearchQuery);
  const [activeSearchQuery, setActiveSearchQuery] = useState<string>(initialSearchQuery);
  const [searchHistory, setSearchHistory] = useState<string[]>(() => loadTheaterSearchHistory());
  const [lazyCanonCatalog, setLazyCanonCatalog] = useState<CanonCatalogItem[]>([]);
  const [loadingCanonCatalog, setLoadingCanonCatalog] = useState<boolean>(
    () => Boolean(initialViewMode === 'search' && canonCatalog.length === 0)
  );
  const [canonModalItem, setCanonModalItem] = useState<CanonCatalogItem | null>(null);
  const [hanReconstructTarget, setHanReconstructTarget] = useState<{
    zhText: string;
    mantraTitle?: string;
    surroundingProseZh?: string;
    activeMantraId?: string;
  } | null>(null);
  const deferredSearch = useDeferredValue(searchDraft);
  const [desktopSearchFocused, setDesktopSearchFocused] = useState<boolean>(false);
  const [slideAnim, setSlideAnim] = useState<'up' | 'down' | null>(null);
  const [dragOffsetY, setDragOffsetY] = useState<number>(0);
  const [wheelModalOpen, setWheelModalOpen] = useState<boolean>(false);
  const [wheelContentSelection, setWheelContentSelection] =
    useState<MantraContentSelection | null>(null);
  const [centerPulse, setCenterPulse] = useState<'play' | 'pause' | null>(null);
  const [heartBurst, setHeartBurst] = useState<{ id: number; x: number; y: number } | null>(null);
  const [audioUnlocked, setAudioUnlocked] = useState<boolean>(false);
  const [fullTitleExpanded, setFullTitleExpanded] = useState<boolean>(false);
  const [mvDragModeMobile, setMvDragModeMobile] = useState<boolean>(false);
  const [mvPreviewVerseIdx, setMvPreviewVerseIdx] = useState<number | null>(null);
  const [mvPreviewSegmentIdx, setMvPreviewSegmentIdx] = useState<number | null>(null);
  const [mvDragDeltaY, setMvDragDeltaY] = useState<number>(0);
  const [railHoveredSlotIdx, setRailHoveredSlotIdx] = useState<number | null>(null);
  const [scrubberHoveredSlotIdx, setScrubberHoveredSlotIdx] = useState<number | null>(null);
  const [isScrubberDragging, setIsScrubberDragging] = useState<boolean>(false);
  const [autoAdvance, setAutoAdvance] = useState<boolean>(true);
  const [cleanScreen, setCleanScreen] = useState<boolean>(false);
  const [isBrowserFullscreen, setIsBrowserFullscreen] = useState<boolean>(false);
  const [measuredParallelDesktop, setMeasuredParallelDesktop] = useState<boolean>(() => {
    if (typeof window === 'undefined') return true;
    return window.innerWidth >= PARALLEL_DESKTOP_MIN_VIEWPORT_PX;
  });
  const [desktopParallelEnabled, setDesktopParallelEnabled] = useState<boolean>(() =>
    loadTheaterParallelColumns()
  );

  const handleToggleDesktopParallel = useCallback(() => {
    setDesktopParallelEnabled((prev) => {
      const next = !prev;
      saveTheaterParallelColumns(next);
      return next;
    });
  }, []);

  // Local visibility overrides for the clean theater stage (default: Siddhaṃ + Phonetic + IAST; Tibetan entries default to Tibetan + Phonetic + Roman)
  const hasExplicitClassicalLayerProp = Boolean(
    initialStageLayers && 'showClassicalZh' in initialStageLayers
  );
  const hasExplicitInitialLayersProp = Boolean(
    initialStageLayers && Object.keys(initialStageLayers).length > 0
  );
  const [userToggledClassicalZh, setUserToggledClassicalZh] = useState<boolean>(false);
  const [stageLayers, setStageLayers] = useState<TheaterStageLayerFlags>({
    showSiddham: true,
    showTibetan: false,
    showModernPhoneticZh: true,
    showIast: true,
    showClassicalZh: false,
    showDevanagari: false,
    showMeaningZh: false,
    ...initialStageLayers,
  });
  const [sanskritLayerOrder, setSanskritLayerOrder] = useState<TheaterScriptLayerId[]>(() => [
    ...DEFAULT_SANSKRIT_LAYER_ORDER,
  ]);
  const [tibetanLayerOrder, setTibetanLayerOrder] = useState<TheaterScriptLayerId[]>(() => [
    ...DEFAULT_TIBETAN_LAYER_ORDER,
  ]);
  const [draggingLayerId, setDraggingLayerId] = useState<TheaterScriptLayerId | null>(null);
  const [dragOverLayerId, setDragOverLayerId] = useState<TheaterScriptLayerId | null>(null);
  const prevIsTibetanPrimaryRef = useRef<boolean | null>(null);
  const layerListGridRef = useRef<HTMLDivElement | null>(null);
  const pointerDragLayerRef = useRef<{
    fromId: TheaterScriptLayerId;
    pointerId: number;
    active: boolean;
  } | null>(null);

  const handleToggleStageLayer = useCallback((key: keyof TheaterStageLayerFlags) => {
    if (key === 'showClassicalZh') setUserToggledClassicalZh(true);
    setStageLayers((prev) => ({ ...prev, [key]: !prev[key] }));
  }, []);

  // Synced Scriptorium (精读) reading mode, flow/cards layout & soft line guide for the 全卷 drawer
  const [drawerReadingMode, setDrawerReadingMode] = useState<ReadingMode>(() => loadReadingMode());
  const [drawerViewLayout, setDrawerViewLayout] = useState<ReaderViewLayout>(() =>
    loadReaderViewLayout()
  );
  const [drawerSoftGuide, setDrawerSoftGuide] = useState<boolean>(() => loadChantSoftGuide());
  const [drawerLayerOverrides, setDrawerLayerOverrides] = useState<
    Partial<ScriptVisibilityConfig>
  >({});
  const [drawerVerseLimit, setDrawerVerseLimit] = useState<number>(INITIAL_DRAWER_VERSE_LIMIT);

  const handleSelectDrawerReadingMode = useCallback((mode: ReadingMode) => {
    setDrawerReadingMode(mode);
    setDrawerLayerOverrides({});
    saveReadingMode(mode);
  }, []);

  const handleSelectDrawerViewLayout = useCallback((layout: ReaderViewLayout) => {
    setDrawerViewLayout(layout);
    saveReaderViewLayout(layout);
  }, []);

  const handleToggleDrawerRainbowGuide = useCallback(() => {
    if (drawerReadingMode === 'philology') {
      const nextVal = !(scriptConfig.showRainbowLineGuide !== false);
      onScriptConfigChange({ ...scriptConfig, showRainbowLineGuide: nextVal });
      setDrawerLayerOverrides((prev) => ({ ...prev, showRainbowLineGuide: nextVal }));
    } else {
      setDrawerSoftGuide((prev) => {
        const nextVal = !prev;
        saveChantSoftGuide(nextVal);
        setDrawerLayerOverrides((ov) => ({ ...ov, showRainbowLineGuide: nextVal }));
        return nextVal;
      });
    }
  }, [drawerReadingMode, scriptConfig, onScriptConfigChange]);

  const handleToggleDrawerHideDerived = useCallback(() => {
    onScriptConfigChange({
      ...scriptConfig,
      hideDerivedReference: !scriptConfig.hideDerivedReference,
    });
  }, [scriptConfig, onScriptConfigChange]);

  // On-demand merits & wiki-linked merits for active mantra
  const [ownMeritProfile, setOwnMeritProfile] = useState<ScriptureMeritProfile | null>(null);
  const [linkedMerits, setLinkedMerits] = useState<MeritWikiLink[]>([]);
  const [loadingMerits, setLoadingMerits] = useState<boolean>(false);

  const stageRef = useRef<HTMLDivElement | null>(null);
  const pendingSegmentTargetRef = useRef<number | null>(null);
  const focalSegmentsRef = useRef<ReturnType<typeof buildSemanticTheaterVerseSegments>>([]);
  const recitationWindowRef = useRef<RecitationStageWindowResult | null>(null);
  const reciteStartOrStopRef = useRef<() => void>(() => {});
  const recitePhaseRef = useRef<RecitationPhase>('idle');
  const stageLayersRef = useRef<TheaterStageLayerFlags>(stageLayers);
  stageLayersRef.current = stageLayers;
  const sanskritLayerOrderRef = useRef<TheaterScriptLayerId[]>(sanskritLayerOrder);
  sanskritLayerOrderRef.current = sanskritLayerOrder;
  const tibetanLayerOrderRef = useRef<TheaterScriptLayerId[]>(tibetanLayerOrder);
  tibetanLayerOrderRef.current = tibetanLayerOrder;

  useEffect(() => {
    if (overrideStageLayoutMode || typeof window === 'undefined') return;
    const evaluate = () => {
      const winWide = window.innerWidth >= PARALLEL_DESKTOP_MIN_VIEWPORT_PX;
      const stageEl = stageRef.current;
      const stageWidth = stageEl ? stageEl.getBoundingClientRect().width : window.innerWidth;
      const next = winWide && (stageWidth === 0 || stageWidth >= PARALLEL_DESKTOP_MIN_STAGE_PX);
      setMeasuredParallelDesktop((prev) => (prev === next ? prev : next));
    };
    evaluate();
    window.addEventListener('resize', evaluate);
    let ro: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined' && stageRef.current) {
      ro = new ResizeObserver(evaluate);
      ro.observe(stageRef.current);
    }
    return () => {
      window.removeEventListener('resize', evaluate);
      ro?.disconnect();
    };
  }, [viewMode, overrideStageLayoutMode]);

  const canUseParallelDesktop = measuredParallelDesktop;
  const stageLayoutMode: TheaterStageLayoutMode =
    overrideStageLayoutMode ?? (canUseParallelDesktop && desktopParallelEnabled ? 'parallel' : 'stacked');
  const isParallelDesktop = stageLayoutMode === 'parallel';
  const isWideDesktopUnified = canUseParallelDesktop && !isParallelDesktop;
  const desktopSearchRef = useRef<HTMLDivElement | null>(null);
  const touchStartRef = useRef<{
    x: number;
    y: number;
    lastX: number;
    lastY: number;
    startTime: number;
    locked: 'vertical' | 'horizontal' | null;
  } | null>(null);
  const wheelStateRef = useRef<WheelAccumulatorState>({
    accumY: 0,
    lastEventTs: 0,
    lastTriggerTs: 0,
  });
  const mvDragRef = useRef<{
    pointerId: number;
    startY: number;
    startVerseIdx: number;
    startSegmentIdx: number;
    active: boolean;
    startedWhilePlaying: boolean;
    currentTargetVerseIdx: number;
    currentTargetSegmentIdx: number;
  } | null>(null);
  const suppressNextTapRef = useRef<boolean>(false);
  const suppressNextTapTimerRef = useRef<number | null>(null);
  const scrubberDragStartedPlayingRef = useRef<boolean>(false);
  const scheduleSuppressNextTap = useCallback((durationMs: number) => {
    suppressNextTapRef.current = true;
    if (suppressNextTapTimerRef.current !== null) {
      window.clearTimeout(suppressNextTapTimerRef.current);
    }
    suppressNextTapTimerRef.current = window.setTimeout(() => {
      suppressNextTapRef.current = false;
      suppressNextTapTimerRef.current = null;
    }, durationMs);
  }, []);
  const manualStopRef = useRef<boolean>(false);
  const wasPlayingRef = useRef<boolean>(false);
  const lastTapRef = useRef<{ time: number; timer: number | null }>({ time: 0, timer: null });
  const audioUnlockedRef = useRef<boolean>(false);
  audioUnlockedRef.current = audioUnlocked;

  const effectiveCanonCatalog = useMemo(
    () => (canonCatalog.length > 0 ? canonCatalog : lazyCanonCatalog),
    [canonCatalog, lazyCanonCatalog]
  );

  const canonTheaterEntries = useMemo(
    () => buildCanonTheaterEntries(effectiveCanonCatalog),
    [effectiveCanonCatalog]
  );

  const canonEntriesByIdMap = useMemo(() => {
    const m = new Map<string, DharaniEntry>();
    for (let i = 0; i < canonTheaterEntries.length; i++) {
      m.set(canonTheaterEntries[i].id, canonTheaterEntries[i]);
    }
    return m;
  }, [canonTheaterEntries]);

  // O(1) entry lookup map rebuilt ONLY when `allEntries` or `canonTheaterEntries` changes
  const allEntriesByIdMap = useMemo(() => {
    const m = new Map<string, DharaniEntry>();
    for (let i = 0; i < allEntries.length; i++) {
      m.set(allEntries[i].id, allEntries[i]);
    }
    for (let i = 0; i < canonTheaterEntries.length; i++) {
      if (!m.has(canonTheaterEntries[i].id)) {
        m.set(canonTheaterEntries[i].id, canonTheaterEntries[i]);
      }
    }
    return m;
  }, [allEntries, canonTheaterEntries]);

  // Stable anchor entry via O(1) map lookup (never O(14,522) linear scan!)
  const anchorEntry = useMemo(
    () =>
      allEntriesByIdMap.get(feedAnchorId) ||
      (activeEntry.id === feedAnchorId ? activeEntry : null),
    [allEntriesByIdMap, feedAnchorId, activeEntry]
  );

  // Build stable ordered playlist for active channel across ALL 32 databases (incl. CBETA)!
  const rawChannelPlaylist = useMemo(
    () =>
      buildTheaterFeedPlaylist({
        channel,
        allEntries,
        activeDatabaseId,
        bookmarkedIds,
        pinnedEntry: channel === 'recommend' ? anchorEntry : null,
        canonCatalog: effectiveCanonCatalog,
      }),
    [channel, allEntries, activeDatabaseId, bookmarkedIds, anchorEntry, effectiveCanonCatalog]
  );

  const channelPlaylist = useMemo(() => {
    if (rawChannelPlaylist.some((e) => e.id === activeEntry.id)) {
      return rawChannelPlaylist;
    }
    if (channel === 'bookmarks' && !bookmarkedIds.has(activeEntry.id)) {
      return rawChannelPlaylist;
    }
    if (channel === 'database' && activeDatabaseId === 'cbeta_canon') {
      return rawChannelPlaylist;
    }
    if (isConsolidatedSutraMantraFragment(activeEntry)) {
      return rawChannelPlaylist;
    }
    return [activeEntry, ...rawChannelPlaylist];
  }, [rawChannelPlaylist, activeEntry, channel, bookmarkedIds, activeDatabaseId]);

  // Inside fullscreen modal, honor the clicked category's or search feed's order (including CBETA!)
  const playlist = useMemo(() => {
    const effectiveTarget =
      viewMode === 'fullscreen' && transientFullscreenEntry ? transientFullscreenEntry : activeEntry;
    if (viewMode === 'fullscreen' && fullscreenFeedIds && fullscreenFeedIds.length > 0) {
      const resolved: DharaniEntry[] = [];
      const seen = new Set<string>();
      for (let i = 0; i < fullscreenFeedIds.length; i++) {
        const id = fullscreenFeedIds[i];
        if (seen.has(id)) continue;
        const found =
          id === effectiveTarget.id
            ? effectiveTarget
            : id === activeEntry.id
              ? activeEntry
              : allEntriesByIdMap.get(id);
        if (found) {
          seen.add(id);
          resolved.push(found);
        }
      }
      if (resolved.length > 0) {
        if (seen.has(effectiveTarget.id)) return resolved;
        return [effectiveTarget, ...resolved];
      }
    }
    if (viewMode === 'fullscreen' && transientFullscreenEntry) {
      return [
        transientFullscreenEntry,
        ...channelPlaylist.filter((e) => e.id !== transientFullscreenEntry.id),
      ];
    }
    return channelPlaylist;
  }, [
    viewMode,
    transientFullscreenEntry,
    fullscreenFeedIds,
    allEntriesByIdMap,
    channelPlaylist,
    activeEntry,
  ]);

  const effectiveActiveId =
    viewMode === 'fullscreen' && transientFullscreenEntry
      ? transientFullscreenEntry.id
      : activeEntry.id;

  const currentFeedIdx = useMemo(() => {
    const found = playlist.findIndex((e) => e.id === effectiveActiveId);
    return found >= 0 ? found : 0;
  }, [playlist, effectiveActiveId]);

  const currentEntry =
    (viewMode === 'fullscreen' && transientFullscreenEntry) ||
    playlist[currentFeedIdx] ||
    activeEntry;
  const nextEntry = currentFeedIdx + 1 < playlist.length ? playlist[currentFeedIdx + 1] : null;
  const historyPrevEntry = useMemo(() => {
    if (visitHistory.length === 0) return null;
    const prevId = visitHistory[visitHistory.length - 1];
    if (!prevId || prevId === currentEntry.id) return null;
    return allEntriesByIdMap.get(prevId) || null;
  }, [visitHistory, currentEntry.id, allEntriesByIdMap]);
  const prevEntry = currentFeedIdx > 0 ? playlist[currentFeedIdx - 1] : historyPrevEntry;

  const currentSutraCollection = useMemo(
    () =>
      resolveSutraCollectionForEntry({
        entry: currentEntry,
        allEntries,
        canonCatalog: effectiveCanonCatalog,
      }),
    [currentEntry, allEntries, effectiveCanonCatalog]
  );

  const nextCollectionEpisodeInfo = useMemo(
    () => findNextChantableCollectionEpisode(currentSutraCollection, currentEntry.id),
    [currentSutraCollection, currentEntry.id]
  );

  const isPlayingCurrentCollection = useMemo(() => {
    if (!currentSutraCollection || !fullscreenFeedIds) return false;
    if (fullscreenFeedIds.length !== currentSutraCollection.episodes.length) return false;
    for (let i = 0; i < fullscreenFeedIds.length; i++) {
      if (fullscreenFeedIds[i] !== currentSutraCollection.episodes[i].id) return false;
    }
    return true;
  }, [currentSutraCollection, fullscreenFeedIds]);

  const lastSyncSignalNonceRef = useRef<number>(syncSignal?.nonce ?? 0);
  useEffect(() => {
    if (!syncSignal || syncSignal.nonce === lastSyncSignalNonceRef.current) return;
    lastSyncSignalNonceRef.current = syncSignal.nonce;
    const nextMode = syncSignal.viewMode;
    if (typeof syncSignal.searchQuery === 'string') {
      setSearchDraft(syncSignal.searchQuery);
      setActiveSearchQuery(syncSignal.searchQuery);
    }
    if (nextMode === 'fullscreen') {
      const consolidated = syncSignal.entry
        ? resolveConsolidatedParentSutra(syncSignal.entry, effectiveCanonCatalog, canonEntriesByIdMap)
        : null;
      if (consolidated) {
        lastRedirectedFragmentIdRef.current = syncSignal.entry!.id;
        pendingMantraJumpRef.current = consolidated.jumpTarget;
        setTransientFullscreenEntry(consolidated.parentEntry);
      } else if (syncSignal.entry && syncSignal.entry.id.startsWith('canon-scripture-')) {
        setTransientFullscreenEntry(syncSignal.entry);
      } else {
        setTransientFullscreenEntry(null);
      }
      setViewMode('fullscreen');
    } else if (nextMode === 'search') {
      setTransientFullscreenEntry(null);
      setReturnBrowseMode('search');
      setViewMode('search');
    } else {
      setTransientFullscreenEntry(null);
      setReturnBrowseMode('home');
      setViewMode('home');
    }
  }, [syncSignal, effectiveCanonCatalog, canonEntriesByIdMap]);

  // If a direct URL deep link (e.g. `?dharani=db2-taisho-T14n0451_001`) hydrates `activeEntry`
  // onto a consolidated mantra fragment after frame 0, redirect seamlessly to its parent full
  // CBETA sutra (`canon-scripture-T14n0451`) and seek the playback progress bar to that mantra.
  useEffect(() => {
    if (viewMode !== 'fullscreen') return;
    if (!isConsolidatedSutraMantraFragment(activeEntry)) {
      if (lastRedirectedFragmentIdRef.current !== null && !transientFullscreenEntry) {
        lastRedirectedFragmentIdRef.current = null;
      }
      return;
    }
    // Enrich pending jump snippets if the fragment finished shard hydration before canon finished
    if (
      pendingMantraJumpRef.current &&
      pendingMantraJumpRef.current.sourceMantraEntryId === activeEntry.id &&
      pendingMantraJumpRef.current.snippetTexts.length === 0 &&
      activeEntry.verses.length > 0
    ) {
      const enriched = resolveConsolidatedParentSutra(
        activeEntry,
        effectiveCanonCatalog,
        canonEntriesByIdMap
      );
      if (enriched) {
        pendingMantraJumpRef.current = enriched.jumpTarget;
      }
    }
    if (lastRedirectedFragmentIdRef.current === activeEntry.id) return;
    const resolved = resolveConsolidatedParentSutra(
      activeEntry,
      effectiveCanonCatalog,
      canonEntriesByIdMap
    );
    if (!resolved) return;
    lastRedirectedFragmentIdRef.current = activeEntry.id;
    pendingMantraJumpRef.current = resolved.jumpTarget;
    setTransientFullscreenEntry(resolved.parentEntry);
  }, [viewMode, activeEntry, effectiveCanonCatalog, canonEntriesByIdMap, transientFullscreenEntry]);

  useEffect(() => {
    if (!onStageStateChange) return;
    onStageStateChange({
      viewMode,
      entry: viewMode === 'fullscreen' ? currentEntry : null,
      searchQuery: activeSearchQuery,
    });
  }, [onStageStateChange, viewMode, currentEntry, activeSearchQuery]);

  const dbMeta = useMemo(
    () => getDatabaseMeta(resolveEntryDatabaseId(currentEntry)),
    [currentEntry]
  );
  const displayTitle = useMemo(
    () => extractReaderDisplayTitle(currentEntry.titleZh),
    [currentEntry.titleZh]
  );
  const activeCardKind = useMemo(() => resolveTheaterCardKind(currentEntry), [currentEntry]);
  const activeCardMeta = useMemo(() => resolveTheaterCardMeta(currentEntry), [currentEntry]);
  const [preferFolioFeed, setPreferFolioFeed] = useState<boolean>(
    () =>
      initialStageMediaViewMode === 'folios' &&
      !initialChantingMode &&
      !initialRecitationMode
  );
  const preferFolioFeedRef = useRef<boolean>(preferFolioFeed);
  preferFolioFeedRef.current = preferFolioFeed;
  const [stageMediaViewMode, setStageMediaViewMode] = useState<'auto' | 'folios'>(() =>
    initialStageMediaViewMode === 'folios' &&
    !initialChantingMode &&
    !initialRecitationMode
      ? 'folios'
      : 'auto'
  );
  // ONLY image-folio cards (and hybrid 高清图卷 toggle / 图文 cards with image folios) use the IIIF gallery stage;
  // ALL Classical Chinese sutras & multilingual original text databases render inside the EXACT SAME native stage!
  const isUniversalMediaStageActive =
    activeCardKind === 'image-folio' ||
    (stageMediaViewMode === 'folios' && activeCardMeta.hasImageFolios);

  const {
    stageEntry,
    stageChapters,
    isHydratingFullText,
    progressiveHydrationStatus,
    expectedTotalVerses,
    retryProgressiveHydration,
  } = useTheaterHydratedStageEntry(
    currentEntry,
    activeCardKind,
    viewMode === 'fullscreen' && !isUniversalMediaStageActive
  );

  // Seamlessly extend an already-playing Sanskrit audio queue in-place when progressive GRETIL
  // full-text hydration finishes (e.g. 60 -> 8,708 clauses) with zero audio stutter or cutoff.
  useEffect(() => {
    if (viewMode !== 'fullscreen' || isUniversalMediaStageActive) return;
    if (stageEntry.verses.length > currentEntry.verses.length) {
      sanskritAudioEngine.extendActiveVerses(stageEntry.id, stageEntry.verses);
    }
  }, [viewMode, isUniversalMediaStageActive, stageEntry.id, stageEntry.verses, currentEntry.verses.length]);

  const currentEntryIdRef = useRef<string>(currentEntry.id);
  currentEntryIdRef.current = currentEntry.id;

  const resolvedEntryFocus = resolveEntryScopedFocus({
    focusState: focusPosition,
    currentEntryId: currentEntry.id,
    stageVersesCount: stageEntry.verses.length,
    pendingInitialVerse: pendingInitialVerseIdxRef.current,
  });
  const focusVerseIdx = resolvedEntryFocus.verseIdx;
  const focusSegmentIdx = resolvedEntryFocus.segmentIdx;

  const setFocusVerseIdx = useCallback((next: number | ((prev: number) => number)) => {
    const entryId = currentEntryIdRef.current;
    setFocusPosition((prev) => {
      const baseVerse = prev.entryId === entryId ? prev.verseIdx : 0;
      const baseSegment = prev.entryId === entryId ? prev.segmentIdx : 0;
      const resolvedVerse = typeof next === 'function' ? next(baseVerse) : next;
      if (prev.entryId === entryId && prev.verseIdx === resolvedVerse) return prev;
      return { entryId, verseIdx: resolvedVerse, segmentIdx: baseSegment };
    });
  }, []);

  const setFocusSegmentIdx = useCallback((next: number | ((prev: number) => number)) => {
    const entryId = currentEntryIdRef.current;
    setFocusPosition((prev) => {
      const baseVerse = prev.entryId === entryId ? prev.verseIdx : 0;
      const baseSegment = prev.entryId === entryId ? prev.segmentIdx : 0;
      const resolvedSeg = typeof next === 'function' ? next(baseSegment) : next;
      if (prev.entryId === entryId && prev.segmentIdx === resolvedSeg) return prev;
      return { entryId, verseIdx: baseVerse, segmentIdx: resolvedSeg };
    });
  }, []);

  const hanAudioClauses = useMemo(
    () =>
      stageEntry.verses.map((v, idx) => ({
        text: v.classicalTranslitZh || '',
        kind: v.hanClauseKind ?? (v.iast?.trim() ? 'dharani' : undefined),
        paraIndex: idx,
      })),
    [stageEntry.verses]
  );

  const shouldPlayEntryAsHan = useCallback(
    (entry: DharaniEntry): boolean => {
      const targetKind = resolveTheaterCardKind(entry);
      if (targetKind === 'image-folio') return false;
      if (targetKind === 'han-sutra') return true;
      const sample = entry.verses.slice(0, 6);
      const hasHanClassical = sample.some((v) =>
        /[\u3400-\u9FFF\uF900-\uFAFF]/.test(v.classicalTranslitZh || '')
      );
      if (targetKind === 'source-text') return hasHanClassical;
      if (!hasHanClassical) return false;
      const isTargetTibetanPrimary =
        getDatabaseMeta(resolveEntryDatabaseId(entry)).primaryLanguage === 'tibetan' ||
        sample.some((v) =>
          Boolean(v.diplomaticOriginal && isTibetanDominantText(v.diplomaticOriginal))
        );
      if (
        !hasExplicitInitialLayersProp &&
        prevIsTibetanPrimaryRef.current !== null &&
        prevIsTibetanPrimaryRef.current !== isTargetTibetanPrimary
      ) {
        return false;
      }
      const order = isTargetTibetanPrimary
        ? tibetanLayerOrderRef.current
        : sanskritLayerOrderRef.current;
      const presence = resolveEntryScriptLayerPresence(entry.verses, {
        includeLexiconMeaningFallback: true,
      });
      const layers = stageLayersRef.current;
      const firstEnabled = order
        .map((id) => THEATER_SCRIPT_LAYER_DEFS.find((d) => d.id === id))
        .find(
          (def): def is (typeof THEATER_SCRIPT_LAYER_DEFS)[number] =>
            Boolean(def && def.id !== 'meaning' && presence[def.id] && layers[def.key])
        );
      return firstEnabled?.id === 'classical';
    },
    [hasExplicitInitialLayersProp]
  );

  const shouldPlayEntryAsTibetan = useCallback(
    (entry: DharaniEntry): boolean => {
      if (shouldPlayEntryAsHan(entry)) return false;
      const sample = entry.verses.slice(0, 6);
      const isTargetTibetanPrimary =
        getDatabaseMeta(resolveEntryDatabaseId(entry)).primaryLanguage === 'tibetan' ||
        sample.some((v) =>
          Boolean(v.diplomaticOriginal && isTibetanDominantText(v.diplomaticOriginal))
        );
      if (!isTargetTibetanPrimary) return false;
      if (
        !hasExplicitInitialLayersProp &&
        prevIsTibetanPrimaryRef.current !== true
      ) {
        return true;
      }
      const presence = resolveEntryScriptLayerPresence(entry.verses, {
        includeLexiconMeaningFallback: true,
      });
      const layers = stageLayersRef.current;
      const firstEnabled = tibetanLayerOrderRef.current
        .map((id) => THEATER_SCRIPT_LAYER_DEFS.find((d) => d.id === id))
        .find(
          (def): def is (typeof THEATER_SCRIPT_LAYER_DEFS)[number] =>
            Boolean(def && def.id !== 'meaning' && presence[def.id] && layers[def.key])
        );
      if (firstEnabled?.id === 'tibetan') return true;
      if (firstEnabled?.id === 'siddham') return false;
      return !sample.some((v) => Boolean(v.iast && v.iast.trim()));
    },
    [shouldPlayEntryAsHan, hasExplicitInitialLayersProp]
  );

  // Coarse Classical Chinese Matcha-Vocos recitation metadata (0 re-renders on per-char / progress ticks!)
  const hanPlaybackState = useHanPlaybackCoarseMeta();
  const [hanRubyMode, setHanRubyModeState] = useState<'off' | 'overrides' | 'all'>(() => {
    try {
      const saved =
        typeof window !== 'undefined'
          ? window.localStorage?.getItem('sarva_theater_han_ruby_mode_v2')
          : null;
      if (saved === 'off' || saved === 'overrides' || saved === 'all') return saved;
    } catch {
      // ignore
    }
    return 'all';
  });
  const [hanUnihanReady, setHanUnihanReady] = useState<boolean>(() => isUnihanPinyinLoaded());
  const [hanExportingWav, setHanExportingWav] = useState<boolean>(false);
  const [sourceAutoReadPlaying, setSourceAutoReadPlaying] = useState<boolean>(false);

  const handleSetHanRubyMode = useCallback((next: 'off' | 'overrides' | 'all') => {
    setHanRubyModeState(next);
    try {
      window.localStorage?.setItem('sarva_theater_han_ruby_mode_v2', next);
    } catch {
      // ignore
    }
  }, []);

  const handleExportHanWav = useCallback(async () => {
    if (hanExportingWav || stageEntry.verses.length === 0) return;
    setHanExportingWav(true);
    try {
      const start = Math.max(0, Math.min(stageEntry.verses.length - 1, focusVerseIdx));
      const slice = stageEntry.verses.slice(start, start + 12);
      await hanSutraAudioEngine.exportClausesWav({
        scriptureTitle: displayTitle.shortTitle,
        clauses: slice.map((v) => ({
          text: v.classicalTranslitZh || '',
          kind: v.hanClauseKind,
        })),
        label: `第${start + 1}-${start + slice.length}句`,
      });
    } catch {
      // non-fatal
    } finally {
      setHanExportingWav(false);
    }
  }, [hanExportingWav, stageEntry.verses, focusVerseIdx, displayTitle.shortTitle]);

  const isTibetanPrimaryEntry = useMemo(() => {
    if (isUniversalMediaStageActive) return false;
    if (dbMeta.primaryLanguage === 'tibetan') return true;
    return stageEntry.verses
      .slice(0, 6)
      .some((v) =>
        Boolean(v.diplomaticOriginal && isTibetanDominantText(v.diplomaticOriginal))
      );
  }, [isUniversalMediaStageActive, dbMeta.primaryLanguage, stageEntry.verses]);

  const isPureTibetanNoSanskrit = useMemo(() => {
    if (!isTibetanPrimaryEntry) return false;
    return !stageEntry.verses
      .slice(0, 6)
      .some((v) => Boolean(v.iast && v.iast.trim()));
  }, [isTibetanPrimaryEntry, stageEntry.verses]);

  const activeLayerOrder = isTibetanPrimaryEntry ? tibetanLayerOrder : sanskritLayerOrder;

  useEffect(() => {
    if (hasExplicitInitialLayersProp) return;
    if (prevIsTibetanPrimaryRef.current === isTibetanPrimaryEntry) return;
    prevIsTibetanPrimaryRef.current = isTibetanPrimaryEntry;
    if (isTibetanPrimaryEntry) {
      setStageLayers({
        showSiddham: false,
        showTibetan: true,
        showModernPhoneticZh: true,
        showIast: true,
        showClassicalZh: false,
        showDevanagari: false,
        showMeaningZh: false,
      });
    } else {
      setStageLayers({
        showSiddham: true,
        showTibetan: false,
        showModernPhoneticZh: true,
        showIast: true,
        showClassicalZh: false,
        showDevanagari: false,
        showMeaningZh: false,
      });
    }
  }, [isTibetanPrimaryEntry, hasExplicitInitialLayersProp]);

  const entryLayerPresence = useMemo(
    () =>
      resolveEntryScriptLayerPresence(stageEntry.verses, {
        includeLexiconMeaningFallback: true,
      }),
    [stageEntry.verses]
  );

  const primaryActiveLayer = useMemo<TheaterScriptLayerId | null>(() => {
    const orderedPresentDefs = activeLayerOrder
      .map((id) => THEATER_SCRIPT_LAYER_DEFS.find((def) => def.id === id))
      .filter((def): def is (typeof THEATER_SCRIPT_LAYER_DEFS)[number] =>
        Boolean(def && entryLayerPresence[def.id])
      );
    const enabledNonMeaning = orderedPresentDefs.find(
      (def) => def.id !== 'meaning' && Boolean(stageLayers[def.key])
    );
    if (enabledNonMeaning) return enabledNonMeaning.id;
    const anyEnabled = orderedPresentDefs.find((def) => Boolean(stageLayers[def.key]));
    return anyEnabled?.id ?? null;
  }, [activeLayerOrder, entryLayerPresence, stageLayers]);

  const isHanPrimaryOverride = useMemo(() => {
    if (isUniversalMediaStageActive || primaryActiveLayer !== 'classical') return false;
    return stageEntry.verses
      .slice(0, 6)
      .some((v) => /[\u3400-\u9FFF\uF900-\uFAFF]/.test(v.classicalTranslitZh || ''));
  }, [isUniversalMediaStageActive, primaryActiveLayer, stageEntry.verses]);

  const isHanAudioCard = useMemo(() => {
    if (isUniversalMediaStageActive) return false;
    if (activeCardKind === 'han-sutra') return true;
    if (isHanPrimaryOverride) return true;
    if (activeCardKind === 'source-text') {
      return stageEntry.verses
        .slice(0, 6)
        .some((v) => /[\u3400-\u9FFF\uF900-\uFAFF]/.test(v.classicalTranslitZh || ''));
    }
    return false;
  }, [isUniversalMediaStageActive, activeCardKind, isHanPrimaryOverride, stageEntry.verses]);

  const hasPureHanStageVerses = useMemo(() => {
    if (isUniversalMediaStageActive) return false;
    if (isHanAudioCard) return true;
    return stageEntry.verses
      .slice(0, 6)
      .some(
        (v) =>
          !(v.iast && v.iast.trim()) &&
          /[\u3400-\u9FFF\uF900-\uFAFF]/.test(v.classicalTranslitZh || '')
      );
  }, [isUniversalMediaStageActive, isHanAudioCard, stageEntry.verses]);

  const isTibetanAudioCard = useMemo(() => {
    if (isUniversalMediaStageActive || isHanAudioCard) return false;
    if (primaryActiveLayer === 'tibetan') return true;
    if (primaryActiveLayer === 'siddham') return false;
    return isPureTibetanNoSanskrit;
  }, [isUniversalMediaStageActive, isHanAudioCard, primaryActiveLayer, isPureTibetanNoSanskrit]);

  const isSourceAutoReadCard =
    !isUniversalMediaStageActive &&
    activeCardKind === 'source-text' &&
    !isHanAudioCard &&
    !isTibetanAudioCard;

  const isHanPlayingThis =
    isHanAudioCard && hanPlaybackState.scriptureId === stageEntry.id && hanPlaybackState.isPlaying;
  const effectiveIsPlaying = isHanAudioCard
    ? isHanPlayingThis
    : isSourceAutoReadCard
      ? sourceAutoReadPlaying
      : playbackState.isPlaying;
  const effectiveIsLoadingAudio = isHanAudioCard
    ? isHanPlayingThis &&
      (hanPlaybackState.isLoadingClause ||
        hanPlaybackState.modelProgress.status === 'downloading' ||
        hanPlaybackState.modelProgress.status === 'compiling')
    : Boolean(playbackState.isLoadingAudio);
  const sanskritApiModelProgress = useMemo<SanskritApiModelProgressHint | null>(() => {
    if (isHanAudioCard || isSourceAutoReadCard) return null;
    if (!effectiveIsPlaying && !effectiveIsLoadingAudio) return null;
    if (playbackState.onnxStatus === 'ready') return null;
    const usingApi =
      playbackState.activePlaybackSource === 'api' ||
      (playbackState.activePlaybackSource !== 'local-onnx' &&
        playbackState.activePlaybackSource !== 'synth' &&
        playbackState.activePlaybackSource !== 'speech' &&
        playbackState.onnxStatus === 'loading');
    if (!usingApi) return null;
    return {
      isApiActive: true,
      percent: Math.max(0, Math.min(100, playbackState.onnxProgress?.percent ?? 2)),
      phase: playbackState.onnxProgress?.phase ?? 'runtime',
      loadedBytes: playbackState.onnxProgress?.loadedBytes ?? 0,
      totalBytes: playbackState.onnxProgress?.totalBytes ?? 0,
    };
  }, [
    isHanAudioCard,
    isSourceAutoReadCard,
    effectiveIsPlaying,
    effectiveIsLoadingAudio,
    playbackState.onnxStatus,
    playbackState.activePlaybackSource,
    playbackState.onnxProgress?.percent,
    playbackState.onnxProgress?.phase,
    playbackState.onnxProgress?.loadedBytes,
    playbackState.onnxProgress?.totalBytes,
  ]);
  const effectiveRate = isHanAudioCard ? hanPlaybackState.rate : playbackState.rate;

  const isBookmarked = bookmarkedIds.has(currentEntry.id);
  const hasReadableSource = useMemo(
    () => collectEntrySources(currentEntry).some((s) => s.exists),
    [currentEntry]
  );
  const curatedPicks = useMemo(() => resolveCuratedClassicPicks(allEntries), [allEntries]);

  const allEntriesRef = useRef(allEntries);
  allEntriesRef.current = allEntries;
  const canonCatalogRef = useRef(effectiveCanonCatalog);
  canonCatalogRef.current = effectiveCanonCatalog;

  const pendingAutoplayEntryIdRef = useRef<string | null>(null);
  const prevResetEntryIdRef = useRef<string>(currentEntry.id);

  const showMantraJumpNotice = useCallback((message: string) => {
    if (mantraJumpNoticeTimerRef.current !== null) {
      window.clearTimeout(mantraJumpNoticeTimerRef.current);
      mantraJumpNoticeTimerRef.current = null;
    }
    setMantraJumpNotice(message);
    if (typeof window !== 'undefined') {
      mantraJumpNoticeTimerRef.current = window.setTimeout(() => {
        mantraJumpNoticeTimerRef.current = null;
        setMantraJumpNotice(null);
      }, 3600);
    }
  }, []);

  useEffect(() => {
    return () => {
      if (mantraJumpNoticeTimerRef.current !== null) {
        window.clearTimeout(mantraJumpNoticeTimerRef.current);
      }
    };
  }, []);

  const resolvePendingMantraJumpNow = useCallback((): number | null => {
    const pendingJump = pendingMantraJumpRef.current;
    if (
      !pendingJump ||
      pendingJump.parentEntryId !== stageEntry.id ||
      isHydratingFullText ||
      stageEntry.verses.length === 0
    ) {
      return null;
    }
    pendingMantraJumpRef.current = null;
    const located = locateMantraVerseIndexInSutra(stageEntry.verses, stageChapters, pendingJump);
    const clamped = Math.max(0, Math.min(stageEntry.verses.length - 1, located.verseIdx));
    pendingInitialVerseIdxRef.current = { entryId: stageEntry.id, verseIdx: clamped };
    setFocusPosition({ entryId: stageEntry.id, verseIdx: clamped, segmentIdx: 0 });
    const label =
      located.matchedMantra?.ordinalLabel
        ? `${located.matchedMantra.ordinalLabel} · ${located.matchedMantra.shortTitle}`
        : pendingJump.mantraLabelZh;
    showMantraJumpNotice(
      `已定位至全经 · ${label}（第 ${clamped + 1}/${stageEntry.verses.length} 句）`
    );
    return clamped;
  }, [stageEntry.id, stageEntry.verses, stageChapters, isHydratingFullText, showMantraJumpNotice]);

  // Once the parent full sutra finishes hydrating, immediately move the playback progress bar,
  // chapter rail, stage verse, and 「全卷」 scroll directly to the searched mantra's exact position.
  useEffect(() => {
    if (viewMode !== 'fullscreen') return;
    resolvePendingMantraJumpNow();
  }, [viewMode, resolvePendingMantraJumpNow]);

  // Reset verse focus, media mode & MV drag state when switching to a different card
  useEffect(() => {
    const entryChanged = prevResetEntryIdRef.current !== currentEntry.id;
    prevResetEntryIdRef.current = currentEntry.id;
    const pending = pendingInitialVerseIdxRef.current;
    const hasPendingJumpForCurrent =
      pendingMantraJumpRef.current !== null &&
      pendingMantraJumpRef.current.parentEntryId === currentEntry.id;
    if (pending && pending.entryId === currentEntry.id) {
      const clamped =
        stageEntry.verses.length > 0
          ? Math.max(0, Math.min(stageEntry.verses.length - 1, pending.verseIdx))
          : Math.max(0, pending.verseIdx);
      setFocusPosition({ entryId: currentEntry.id, verseIdx: clamped, segmentIdx: 0 });
      if (
        stageEntry.verses.length > 0 &&
        !isHydratingFullText &&
        pendingAutoplayEntryIdRef.current !== currentEntry.id
      ) {
        pendingInitialVerseIdxRef.current = null;
      }
    } else if (entryChanged && !hasPendingJumpForCurrent) {
      setFocusPosition((prev) =>
        prev.entryId === currentEntry.id && prev.verseIdx === 0 && prev.segmentIdx === 0
          ? prev
          : { entryId: currentEntry.id, verseIdx: 0, segmentIdx: 0 }
      );
    }
    if (!entryChanged) return;
    setStageMediaViewMode(
      preferFolioFeedRef.current && hasAssociatedImageFolios(currentEntry) ? 'folios' : 'auto'
    );
    setSourceAutoReadPlaying(false);
    setMvPreviewVerseIdx(null);
    setMvPreviewSegmentIdx(null);
    pendingSegmentTargetRef.current = null;
    setMvDragDeltaY(0);
    setFullTitleExpanded(false);
    setWheelContentSelection(null);
    setDrawerVerseLimit(INITIAL_DRAWER_VERSE_LIMIT);
    setRailHoveredSlotIdx(null);
    setScrubberHoveredSlotIdx(null);
    setIsScrubberDragging(false);
  }, [currentEntry.id, stageEntry.verses.length, isHydratingFullText]);

  // Clamp focusVerseIdx ONLY when hydrated verses arrive shorter than the SAME entry's current
  // index (never clamp a stale previous-entry index onto a newly switched shorter mantra!).
  useEffect(() => {
    if (
      focusPosition.entryId !== currentEntry.id ||
      stageEntry.id !== currentEntry.id ||
      stageEntry.verses.length === 0
    ) {
      return;
    }
    if (focusPosition.verseIdx >= stageEntry.verses.length || focusPosition.verseIdx < 0) {
      setFocusPosition((prev) =>
        clampEntryScopedFocus(prev, currentEntry.id, stageEntry.id, stageEntry.verses.length)
      );
    }
  }, [
    currentEntry.id,
    stageEntry.id,
    stageEntry.verses.length,
    focusPosition.entryId,
    focusPosition.verseIdx,
  ]);

  // Lazy-hydrate Unihan table & silently prewarm cached Programmatic Matcha-Vocos engine on Classical Chinese / Chanting cards
  useEffect(() => {
    if (viewMode !== 'fullscreen' || (!hasPureHanStageVerses && !chantingMode)) return;
    let cancelled = false;
    if (!hanUnihanReady) {
      void ensureUnihanPinyinLoaded()
        .then(() => {
          if (!cancelled) setHanUnihanReady(true);
        })
        .catch(() => {
          // Transient chunk failure: unihanLoadPromise resets automatically for next retry
        });
    }
    if (!hasPureHanStageVerses || !isHanAudioCard) {
      return () => {
        cancelled = true;
      };
    }
    void hasCachedProgrammaticHanModel().then((cached) => {
      if (cancelled || !cached) return;
      void hanSutraAudioEngine
        .warmupNeuralModel()
        .then(() => {
          if (!cancelled && stageEntry.verses[0]?.classicalTranslitZh) {
            hanSutraAudioEngine.prewarmClause(stageEntry.verses[0].classicalTranslitZh);
          }
        })
        .catch(() => {});
    });
    return () => {
      cancelled = true;
    };
  }, [viewMode, hasPureHanStageVerses, chantingMode, isHanAudioCard, hanUnihanReady, stageEntry.id]);

  // Clear synced scrubber/rail hover when leaving fullscreen or switching to recitation/universal stage
  useEffect(() => {
    if (viewMode !== 'fullscreen' || recitationMode || isUniversalMediaStageActive) {
      setRailHoveredSlotIdx(null);
      setScrubberHoveredSlotIdx(null);
      setIsScrubberDragging(false);
    }
  }, [viewMode, recitationMode, isUniversalMediaStageActive]);

  // Pre-hydrate active entry immediately if unhydrated; defer upcoming nextEntry prefetch
  // by 2.8s so opening Fullscreen never competes with multi-MB shard decoding or IDB writes!
  useEffect(() => {
    if (viewMode !== 'fullscreen') return;
    if (!currentEntry.id.startsWith('canon-scripture-') && !isEntryHydrated(currentEntry.id)) {
      void ensureEntryHydrated(currentEntry.id);
    }
    if (!isHanAudioCard && (activeCardKind === 'mantra' || isTibetanAudioCard) && stageEntry.verses[0]) {
      sanskritAudioEngine.prewarmSingleVerse(stageEntry.verses[0], {
        preferTibetan: isTibetanAudioCard,
      });
    }
    const timer = window.setTimeout(() => {
      if (nextEntry && !nextEntry.id.startsWith('canon-scripture-') && !isEntryHydrated(nextEntry.id)) {
        void ensureEntryHydrated(nextEntry.id);
      }
      if (
        nextEntry &&
        resolveTheaterCardKind(nextEntry) === 'mantra' &&
        !shouldPlayEntryAsHan(nextEntry) &&
        nextEntry.verses[0]
      ) {
        sanskritAudioEngine.prewarmSingleVerse(nextEntry.verses[0], {
          preferTibetan: shouldPlayEntryAsTibetan(nextEntry),
        });
      }
      const nextCollectionEp = chantingMode && autoAdvance ? nextCollectionEpisodeInfo?.episode : null;
      if (
        nextCollectionEp &&
        nextCollectionEp.id !== nextEntry?.id &&
        !nextCollectionEp.id.startsWith('canon-scripture-') &&
        !isEntryHydrated(nextCollectionEp.id)
      ) {
        void ensureEntryHydrated(nextCollectionEp.id);
      }
    }, 2800);
    return () => window.clearTimeout(timer);
  }, [
    viewMode,
    currentEntry,
    nextEntry,
    activeCardKind,
    isHanAudioCard,
    isTibetanAudioCard,
    shouldPlayEntryAsHan,
    shouldPlayEntryAsTibetan,
    stageEntry.verses,
    chantingMode,
    autoAdvance,
    nextCollectionEpisodeInfo,
  ]);

  // Safety guard: never allow background Sanskrit audio to leak while 古汉字 is the primary mode
  useEffect(() => {
    if (isHanAudioCard && playbackState.isPlaying) {
      onStopPlayback();
    }
  }, [isHanAudioCard, playbackState.isPlaying, onStopPlayback]);

  // If user swiped or opened from search/discovery into a cloud stub or CBETA sutra while actively playing, start reciting once hydrated
  useEffect(() => {
    if (
      isUniversalMediaStageActive ||
      pendingAutoplayEntryIdRef.current !== currentEntry.id ||
      manualStopRef.current ||
      !audioUnlockedRef.current
    ) {
      return;
    }
    if (!isHanAudioCard && (activeCardKind === 'mantra' || isTibetanAudioCard) && stageEntry.verses.length > 0) {
      pendingAutoplayEntryIdRef.current = null;
      const jumpedIdx = resolvePendingMantraJumpNow();
      const pending = pendingInitialVerseIdxRef.current;
      const startIdx =
        jumpedIdx !== null
          ? jumpedIdx
          : pending && pending.entryId === currentEntry.id
            ? Math.max(0, Math.min(stageEntry.verses.length - 1, pending.verseIdx))
            : focusPosition.entryId === currentEntry.id
              ? Math.max(0, Math.min(stageEntry.verses.length - 1, focusPosition.verseIdx))
              : 0;
      if (pending && pending.entryId === currentEntry.id) {
        pendingInitialVerseIdxRef.current = null;
      }
      setFocusPosition({ entryId: currentEntry.id, verseIdx: startIdx, segmentIdx: 0 });
      void sanskritAudioEngine.playVerses(stageEntry.verses, startIdx, false, {
        entryId: currentEntry.id,
        preferTibetan: isTibetanAudioCard,
      });
      return;
    }
    if (isHanAudioCard && !isHydratingFullText && stageEntry.verses.length > 0) {
      pendingAutoplayEntryIdRef.current = null;
      const jumpedIdx = resolvePendingMantraJumpNow();
      const pending = pendingInitialVerseIdxRef.current;
      const startIdx =
        jumpedIdx !== null
          ? jumpedIdx
          : pending && pending.entryId === currentEntry.id
            ? Math.max(0, Math.min(stageEntry.verses.length - 1, pending.verseIdx))
            : focusPosition.entryId === currentEntry.id
              ? Math.max(0, Math.min(stageEntry.verses.length - 1, focusPosition.verseIdx))
              : 0;
      if (pending && pending.entryId === currentEntry.id) {
        pendingInitialVerseIdxRef.current = null;
      }
      setFocusPosition({ entryId: currentEntry.id, verseIdx: startIdx, segmentIdx: 0 });
      manualStopRef.current = false;
      void hanSutraAudioEngine.playClauses({
        scriptureId: stageEntry.id,
        scriptureTitle: extractReaderDisplayTitle(stageEntry.titleZh).shortTitle,
        clauses: hanAudioClauses,
        startClauseIndex: startIdx,
        loopSingleClause: hanPlaybackState.loopParagraph,
        onNaturalComplete: () => {
          if (autoAdvance && !manualStopRef.current) {
            goNextRef.current({ autoplayMode: 'force' });
          }
        },
      });
      return;
    }
    if (isSourceAutoReadCard && stageEntry.verses.length > 0) {
      pendingAutoplayEntryIdRef.current = null;
      manualStopRef.current = false;
      setSourceAutoReadPlaying(true);
    }
  }, [
    currentEntry.id,
    currentEntry.verses,
    activeCardKind,
    isTibetanAudioCard,
    isHanAudioCard,
    isSourceAutoReadCard,
    isHydratingFullText,
    stageEntry,
    hanAudioClauses,
    hanPlaybackState.loopParagraph,
    autoAdvance,
    resolvePendingMantraJumpNow,
    focusPosition.entryId,
    focusPosition.verseIdx,
  ]);

  // Follow live Sanskrit playback verse index cleanly (strictly scoped to current entryId)
  useEffect(() => {
    if (isHanAudioCard || !playbackState.isPlaying || playbackState.currentVerseIndex === null) return;
    if (playbackState.currentEntryId && playbackState.currentEntryId !== stageEntry.id) return;
    const direct = stageEntry.verses[playbackState.currentVerseIndex - 1];
    if (direct && direct.index === playbackState.currentVerseIndex) {
      setFocusVerseIdx(playbackState.currentVerseIndex - 1);
      return;
    }
    const found = stageEntry.verses.findIndex((v) => v.index === playbackState.currentVerseIndex);
    if (found >= 0) setFocusVerseIdx(found);
  }, [
    isHanAudioCard,
    playbackState.isPlaying,
    playbackState.currentVerseIndex,
    playbackState.currentEntryId,
    stageEntry.id,
    stageEntry.verses,
  ]);

  // Follow live Classical Chinese VITS clause index cleanly (only during full-sutra 持诵 playback,
  // NEVER during single-verse 示范 auditions in 念诵 / 背诵 mode!)
  useEffect(() => {
    if (
      !isHanPlayingThis ||
      chantingMode ||
      recitationMode ||
      hanPlaybackState.activeClauseIndex === null ||
      hanPlaybackState.totalClauses !== stageEntry.verses.length
    ) {
      return;
    }
    const idx = Math.max(
      0,
      Math.min(Math.max(0, stageEntry.verses.length - 1), hanPlaybackState.activeClauseIndex)
    );
    setFocusVerseIdx(idx);
  }, [
    isHanPlayingThis,
    chantingMode,
    recitationMode,
    hanPlaybackState.activeClauseIndex,
    hanPlaybackState.totalClauses,
    stageEntry.verses.length,
  ]);

  // Strict Audio↔Screen Text Lock: if stageEntry.verses finishes hydrating or updates while
  // full-sutra Han audio is active in 持诵 mode, immediately re-sync playback to the exact displayed verses.
  // Must NOT hijack single-verse 示范 auditions triggered from 念诵 / 背诵 mode!
  useEffect(() => {
    if (
      !isHanPlayingThis ||
      chantingMode ||
      recitationMode ||
      isHydratingFullText ||
      stageEntry.verses.length === 0
    ) {
      return;
    }
    const activeIdx = hanPlaybackState.activeClauseIndex;
    const expectedText =
      activeIdx !== null ? (stageEntry.verses[activeIdx]?.classicalTranslitZh || '') : '';
    const clausesMismatch =
      hanPlaybackState.totalClauses !== stageEntry.verses.length ||
      (activeIdx !== null &&
        hanPlaybackState.activeClauseText.trim().length > 0 &&
        expectedText.trim().length > 0 &&
        hanPlaybackState.activeClauseText.trim() !== expectedText.trim());
    if (!clausesMismatch) return;

    const resumeIdx = Math.max(0, Math.min(stageEntry.verses.length - 1, focusVerseIdx));
    void hanSutraAudioEngine.playClauses({
      scriptureId: stageEntry.id,
      scriptureTitle: extractReaderDisplayTitle(stageEntry.titleZh).shortTitle,
      clauses: hanAudioClauses,
      startClauseIndex: resumeIdx,
      loopSingleClause: hanPlaybackState.loopParagraph,
      onNaturalComplete: () => {
        if (autoAdvance && !manualStopRef.current) {
          goNextRef.current({ autoplayMode: 'force' });
        }
      },
    });
  }, [
    isHanPlayingThis,
    chantingMode,
    recitationMode,
    isHydratingFullText,
    stageEntry,
    hanAudioClauses,
    hanPlaybackState.totalClauses,
    hanPlaybackState.activeClauseIndex,
    hanPlaybackState.activeClauseText,
    hanPlaybackState.loopParagraph,
    focusVerseIdx,
    autoAdvance,
  ]);

  // Smooth timed auto-advance reading cadence for non-Han multilingual source-text cards
  useEffect(() => {
    if (!isSourceAutoReadCard || !sourceAutoReadPlaying || viewMode !== 'fullscreen') return;
    const total = stageEntry.verses.length;
    if (total <= 1) {
      setSourceAutoReadPlaying(false);
      return;
    }
    const curText = stageEntry.verses[focusVerseIdx]?.classicalTranslitZh || '';
    const dwellMs = Math.max(2200, Math.min(6200, Math.round((curText.length * 95) / Math.max(0.5, effectiveRate))));
    const timer = window.setTimeout(() => {
      if (focusVerseIdx + 1 < total) {
        setFocusVerseIdx(focusVerseIdx + 1);
      } else {
        setSourceAutoReadPlaying(false);
        if (autoAdvance && !manualStopRef.current && nextEntry) {
          goNextRef.current({ autoplayMode: 'force' });
        }
      }
    }, dwellMs);
    return () => window.clearTimeout(timer);
  }, [
    isSourceAutoReadCard,
    sourceAutoReadPlaying,
    viewMode,
    stageEntry.verses,
    focusVerseIdx,
    effectiveRate,
    autoAdvance,
    nextEntry,
  ]);

  // Load merits STRICTLY on demand (NEVER on Discovery Home! Own ~30KB bucket in fullscreen;
  // heavy cross-DB wiki-link engine ONLY when Merits drawer opens or after fullscreen idle settle).
  useEffect(() => {
    if (viewMode !== 'fullscreen') {
      setOwnMeritProfile(null);
      setLinkedMerits([]);
      setLoadingMerits(false);
      return;
    }
    let cancelled = false;
    setOwnMeritProfile(null);
    const cbetaId = currentEntry.provenance.cbetaId || undefined;
    const isCanonSutra = currentEntry.id.startsWith('canon-scripture-');
    void loadMeritsEntry(currentEntry.id, cbetaId)
      .then(async (directProfile) => {
        if (cancelled) return;
        if (directProfile?.hasMerits) {
          setOwnMeritProfile(directProfile);
        }
        if (cbetaId && (isCanonSutra || directProfile?.hasMerits)) {
          try {
            const [{ loadCanonText }, { SHARED_COMPENDIUM_CIDS, extractBareCbetaId, extractLiveScriptureMeritProfile }] =
              await Promise.all([
                import('../../services/canon/canonLibraryService'),
                import('../../core/merits/programmaticMeritEngine'),
              ]);
            if (cancelled) return;
            const bare = extractBareCbetaId(cbetaId);
            if (!bare || (!isCanonSutra && SHARED_COMPENDIUM_CIDS.has(bare))) return;
            const col = bare.match(/^([A-Z]+)/)?.[1] || 'T';
            const canonDoc = await loadCanonText({ id: bare, collection: col });
            if (cancelled || !canonDoc?.paragraphs?.length) return;
            const liveProf = extractLiveScriptureMeritProfile(canonDoc.paragraphs, {
              sourceId: bare,
              title: canonDoc.title || currentEntry.titleZh,
              collection: col,
              dharaniCount: stageEntry.verses.length,
              sourceLang: 'lzh',
              staticProfile: directProfile,
            });
            if (!cancelled && liveProf.hasMerits) {
              setOwnMeritProfile(liveProf);
            }
          } catch {
            // keep static profile if offline
          }
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [viewMode, currentEntry.id, currentEntry.provenance.cbetaId]);

  const linkedMeritsLoadedForRef = useRef<string>('');
  useEffect(() => {
    if (viewMode !== 'fullscreen') {
      linkedMeritsLoadedForRef.current = '';
      return;
    }
    if (linkedMeritsLoadedForRef.current === currentEntry.id) return;

    let cancelled = false;
    let idleTimer: number | null = null;
    const runWikiLinks = async () => {
      if (cancelled) return;
      if (drawerTab === 'merits') setLoadingMerits(true);
      try {
        const mod = await import('../../core/links/meritWikiLinkEngine');
        if (cancelled) return;
        const links = await mod.resolveMeritWikiLinksOnDemand({
          entry: currentEntry,
          allEntries: allEntriesRef.current,
          canonCatalog: canonCatalogRef.current,
        });
        if (!cancelled) {
          linkedMeritsLoadedForRef.current = currentEntry.id;
          setLinkedMerits(links || []);
        }
      } catch {
        // non-fatal
      } finally {
        if (!cancelled) setLoadingMerits(false);
      }
    };

    if (drawerTab === 'merits') {
      void runWikiLinks();
    } else {
      setLinkedMerits([]);
      // Soft background check only after fullscreen settles so opening fullscreen has 0ms merit lag
      idleTimer = window.setTimeout(() => {
        if (!cancelled) void runWikiLinks();
      }, 2200);
    }

    return () => {
      cancelled = true;
      if (idleTimer !== null) window.clearTimeout(idleTimer);
    };
  }, [viewMode, drawerTab, currentEntry]);

  // Audio export hook for MP3 / WAV inside the Acoustic Sheet
  const {
    isExporting,
    exportingFormat,
    progress: exportProgress,
    exportedMp3,
    exportedWav,
    triggerDownload,
  } = useDharaniAudioExport({
    entryId: stageEntry.id,
    dharaniTitle: stageEntry.titleZh,
    verses: stageEntry.verses,
    rate: playbackState.rate,
    voice: playbackState.voice,
    mode: playbackState.mode,
  });

  // Lazily load search engine + full corpus + CBETA canon catalog ONLY when user interacts with Search!
  const [searchEngineReady, setSearchEngineReady] = useState<boolean>(() => Boolean(cachedSearchEngineMod));
  const searchEngaged =
    desktopSearchFocused ||
    searchOpen ||
    viewMode === 'search' ||
    searchDraft.trim().length > 0 ||
    activeSearchQuery.trim().length > 0;

  // Lazily hydrate full 5,043-sutra CBETA catalog when user browses CBETA, 古汉经典, 32-DB library, or Search
  const canonCatalogNeeded =
    searchEngaged ||
    discoveryCategory === 'cbeta_canon' ||
    discoveryCategory === 'kind_han_sutra' ||
    activeDatabaseId === 'cbeta_canon' ||
    drawerTab === 'library';

  useEffect(() => {
    if (!canonCatalogNeeded) return;
    if (canonCatalog.length > 0 || lazyCanonCatalog.length > 0) return;
    let cancelled = false;
    setLoadingCanonCatalog(true);
    void loadCanonCatalogSearchModule()
      .then((mod) => mod.loadCanonCatalog())
      .then((cat) => {
        if (cancelled) return;
        setLazyCanonCatalog(cat);
        if (cachedSearchEngineMod) {
          cachedSearchEngineMod.hydrateCanonCatalogForSearch(cat);
        }
      })
      .catch(() => {})
      .finally(() => {
        if (!cancelled) setLoadingCanonCatalog(false);
      });
    return () => {
      cancelled = true;
    };
  }, [canonCatalogNeeded, canonCatalog.length, lazyCanonCatalog.length]);

  const [taishoSuggestionVersion, setTaishoSuggestionVersion] = useState<number>(0);

  useEffect(() => {
    if (!searchEngaged) return;
    let cancelled = false;
    let unsubscribeTaisho: (() => void) | null = null;
    // Prefetch TheaterSearchResultsView immediately so pressing Enter has 0ms chunk waterfall
    prefetchTheaterSearchView();
    // Eagerly fetch the compact Taishō Mikkyō embedded-mantra index (~1.5 MB gz) so live typing
    // immediately surfaces all 14,480 embedded mantras (e.g. 有情决定成佛真言 -> T19n0961)
    void import('../../services/corpus/cloudCorpusService')
      .then((m) => m.loadTaishoIndexShard())
      .catch(() => []);
    // Yield 650ms before pulling 20+ MiB full-text verse shards so search chunk + CBETA catalog +
    // CBETA full-text search buckets win full network priority first.
    const corpusTimer = window.setTimeout(() => {
      if (!cancelled) void loadFullCloudCorpus();
    }, 650);

    const bindMod = (mod: NonNullable<typeof cachedSearchEngineMod>) => {
      setTaishoSuggestionVersion(mod.getTaishoSearchIndexVersion());
      unsubscribeTaisho = mod.subscribeTaishoSearchIndex(() => {
        if (!cancelled) setTaishoSuggestionVersion(mod.getTaishoSearchIndexVersion());
      });
      if (canonCatalogRef.current.length > 0) {
        mod.hydrateCanonCatalogForSearch(canonCatalogRef.current);
      }
      if (allEntries.length >= 200) {
        mod.scheduleIdleSearchIndexWarmup(allEntries, 300);
      }
    };

    if (!cachedSearchEngineMod) {
      void loadSearchEngineModule().then((mod) => {
        if (cancelled) return;
        setSearchEngineReady(true);
        bindMod(mod);
      });
    } else {
      bindMod(cachedSearchEngineMod);
    }
    return () => {
      cancelled = true;
      window.clearTimeout(corpusTimer);
      if (unsubscribeTaisho) unsubscribeTaisho();
    };
  }, [searchEngaged]);

  // Keep search engine canon index synced when parent provides canonCatalog
  useEffect(() => {
    if (effectiveCanonCatalog.length > 0 && cachedSearchEngineMod) {
      cachedSearchEngineMod.hydrateCanonCatalogForSearch(effectiveCanonCatalog);
    }
  }, [effectiveCanonCatalog, searchEngineReady]);

  // Search suggestions (0 KB search engine loaded until user focuses/types in Search;
  // non-blocking fastColdFallback keeps live typing silky at 60fps even on cold index!)
  const searchSuggestions = useMemo(() => {
    const q = deferredSearch.trim();
    if (!q || !cachedSearchEngineMod) return [];
    return cachedSearchEngineMod.getSearchSuggestions(allEntries, q, 8, 'all', {
      preferDharaniDatabase: true,
      fastColdFallback: typeof window !== 'undefined',
    });
  }, [
    allEntries,
    deferredSearch,
    searchEngineReady,
    effectiveCanonCatalog.length,
    taishoSuggestionVersion,
  ]);

  // Close desktop search dropdown on click outside
  useEffect(() => {
    if (!desktopSearchFocused) return;
    const onDown = (ev: MouseEvent) => {
      if (desktopSearchRef.current && !desktopSearchRef.current.contains(ev.target as Node)) {
        setDesktopSearchFocused(false);
      }
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [desktopSearchFocused]);

  const classicIdSet = useMemo(
    () => new Set(curatedPicks.map((p) => p.entry.id)),
    [curatedPicks]
  );

  const stopPlaybackManually = useCallback(() => {
    manualStopRef.current = true;
    pendingAutoplayEntryIdRef.current = null;
    onStopPlayback();
    hanSutraAudioEngine.stop();
    setSourceAutoReadPlaying(false);
  }, [onStopPlayback]);

  const startChantingFromVerse = useCallback(
    (entry: DharaniEntry, startIdx: number) => {
      if (entry.id === stageEntry.id && isHanAudioCard) {
        hanSutraAudioEngine.unlockFromUserGesture();
      } else {
        sanskritAudioEngine.unlockFromUserGesture();
      }
      if (entry.id === stageEntry.id && isHanAudioCard && isHydratingFullText) {
        manualStopRef.current = false;
        setAudioUnlocked(true);
        audioUnlockedRef.current = true;
        pendingAutoplayEntryIdRef.current = entry.id;
        if (startIdx > 0) {
          pendingInitialVerseIdxRef.current = { entryId: entry.id, verseIdx: startIdx };
        }
        return;
      }
      if (entry.verses.length === 0) return;
      const clamped = Math.max(0, Math.min(entry.verses.length - 1, startIdx));
      manualStopRef.current = false;
      setAudioUnlocked(true);
      audioUnlockedRef.current = true;
      setFocusVerseIdx(clamped);

      if (entry.id === stageEntry.id && isHanAudioCard) {
        onStopPlayback();
        setSourceAutoReadPlaying(false);
        void hanSutraAudioEngine.playClauses({
          scriptureId: entry.id,
          scriptureTitle: extractReaderDisplayTitle(entry.titleZh).shortTitle,
          clauses:
            entry.verses === stageEntry.verses
              ? hanAudioClauses
              : entry.verses.map((v, idx) => ({
                  text: v.classicalTranslitZh || '',
                  kind: v.hanClauseKind ?? (v.iast?.trim() ? 'dharani' : undefined),
                  paraIndex: idx,
                })),
          startClauseIndex: clamped,
          loopSingleClause: hanPlaybackState.loopParagraph,
          onNaturalComplete: () => {
            if (autoAdvance && !manualStopRef.current) {
              goNextRef.current({ autoplayMode: 'force' });
            }
          },
        });
        return;
      }

      if (entry.id === stageEntry.id && isSourceAutoReadCard) {
        onStopPlayback();
        hanSutraAudioEngine.stop();
        setSourceAutoReadPlaying(true);
        return;
      }

      hanSutraAudioEngine.stop();
      setSourceAutoReadPlaying(false);
      void sanskritAudioEngine.playVerses(entry.verses, clamped, false, {
        entryId: entry.id,
        preferTibetan: isTibetanAudioCard,
      });
    },
    [
      stageEntry.id,
      stageEntry.verses,
      hanAudioClauses,
      isHanAudioCard,
      isTibetanAudioCard,
      isHydratingFullText,
      isSourceAutoReadCard,
      onStopPlayback,
      hanPlaybackState.loopParagraph,
      autoAdvance,
    ]
  );

  // Live audio switch: if the user drags a different script layer to #1 while audio is actively
  // playing on the current card, immediately restart from the current verse in the new voice mode.
  const audioModeKey = isHanAudioCard ? 'han' : isTibetanAudioCard ? 'tibetan' : 'sanskrit';
  const prevAudioModeSwitchRef = useRef<{ entryId: string; mode: string } | null>(null);
  useEffect(() => {
    const prev = prevAudioModeSwitchRef.current;
    prevAudioModeSwitchRef.current = { entryId: stageEntry.id, mode: audioModeKey };
    if (!prev || prev.entryId !== stageEntry.id || prev.mode === audioModeKey) return;
    if (!effectiveIsPlaying || isUniversalMediaStageActive || stageEntry.verses.length === 0) return;
    startChantingFromVerse(stageEntry, focusVerseIdx);
  }, [
    stageEntry,
    audioModeKey,
    effectiveIsPlaying,
    isUniversalMediaStageActive,
    focusVerseIdx,
    startChantingFromVerse,
  ]);

  const togglePlayPause = useCallback(() => {
    if (effectiveIsPlaying) {
      stopPlaybackManually();
      setCenterPulse('pause');
      window.setTimeout(() => setCenterPulse(null), 560);
    } else {
      startChantingFromVerse(stageEntry, focusVerseIdx);
      setCenterPulse('play');
      window.setTimeout(() => setCenterPulse(null), 560);
    }
  }, [effectiveIsPlaying, stopPlaybackManually, startChantingFromVerse, stageEntry, focusVerseIdx]);

  const transitionToEntry = useCallback(
    (
      rawTarget: DharaniEntry,
      direction: 'up' | 'down',
      recordHistory: boolean,
      options?: {
        autoplayMode?: TheaterEntryAutoplayMode;
        jumpTarget?: SutraMantraJumpTarget | null;
      }
    ) => {
      if (!rawTarget) return;
      const consolidated = resolveConsolidatedParentSutra(
        rawTarget,
        effectiveCanonCatalog,
        canonEntriesByIdMap
      );
      const target = consolidated ? consolidated.parentEntry : rawTarget;
      const effectiveJump = options?.jumpTarget ?? consolidated?.jumpTarget ?? null;

      // Same parent full sutra with a specific mantra jump target (e.g. picking 第 3 呪 from search
      // while already inside T14n0451): jump the playback progress bar directly to that mantra!
      if (target.id === currentEntry.id) {
        if (effectiveJump) {
          pendingMantraJumpRef.current = effectiveJump;
          const locatedIdx = resolvePendingMantraJumpNow();
          if (locatedIdx !== null && (effectiveIsPlaying || options?.autoplayMode === 'force')) {
            startChantingFromVerse(stageEntry, locatedIdx);
          }
        }
        return;
      }
      const shouldAutoplay = shouldAutoplayAfterEntryTransition({
        autoplayMode: chantingMode ? 'none' : (options?.autoplayMode ?? 'preserve'),
        audioUnlocked: audioUnlockedRef.current,
        isManuallyPaused: manualStopRef.current,
        isActivelyPlaying: effectiveIsPlaying,
        isLoadingPlayback: effectiveIsLoadingAudio,
        hasPendingAutoplayForEntry: pendingAutoplayEntryIdRef.current === currentEntry.id,
      });
      if (consolidated) {
        lastRedirectedFragmentIdRef.current = rawTarget.id;
      }
      setTransientFullscreenEntry(target.id.startsWith('canon-scripture-') ? target : null);
      if (recordHistory) {
        setVisitHistory((prev) => {
          if (prev[prev.length - 1] === currentEntry.id) return prev;
          return [...prev.slice(-29), currentEntry.id];
        });
      }
      setSlideAnim(direction);
      window.setTimeout(() => setSlideAnim(null), 320);
      wasPlayingRef.current = false;
      stopPlaybackManually();
      pendingInitialVerseIdxRef.current = null;
      pendingMantraJumpRef.current = effectiveJump;
      pendingSegmentTargetRef.current = null;
      setFocusPosition({ entryId: target.id, verseIdx: 0, segmentIdx: 0 });
      if (!target.id.startsWith('canon-scripture-')) {
        onSelectEntry(target.id);
      }
      if (!shouldAutoplay || (preferFolioFeedRef.current && hasAssociatedImageFolios(target))) {
        pendingAutoplayEntryIdRef.current = null;
        return;
      }
      const targetKind = resolveTheaterCardKind(target);
      const playTargetAsHan = shouldPlayEntryAsHan(target);
      if (playTargetAsHan) {
        hanSutraAudioEngine.unlockFromUserGesture();
        manualStopRef.current = false;
        if (targetKind === 'mantra' && target.verses.length > 0 && !effectiveJump) {
          pendingAutoplayEntryIdRef.current = null;
          void hanSutraAudioEngine.playClauses({
            scriptureId: target.id,
            scriptureTitle: extractReaderDisplayTitle(target.titleZh).shortTitle,
            clauses: target.verses.map((v, idx) => ({
              text: v.classicalTranslitZh || '',
              kind: v.hanClauseKind ?? (v.iast?.trim() ? 'dharani' : undefined),
              paraIndex: idx,
            })),
            startClauseIndex: 0,
            loopSingleClause: hanPlaybackState.loopParagraph,
            onNaturalComplete: () => {
              if (autoAdvance && !manualStopRef.current) {
                goNextRef.current({ autoplayMode: 'force' });
              }
            },
          });
        } else {
          pendingAutoplayEntryIdRef.current = target.id;
        }
      } else if (targetKind === 'mantra') {
        sanskritAudioEngine.unlockFromUserGesture();
        manualStopRef.current = false;
        if (target.verses.length > 0 && !effectiveJump) {
          pendingAutoplayEntryIdRef.current = null;
          void sanskritAudioEngine.playVerses(target.verses, 0, false, {
            entryId: target.id,
            preferTibetan: shouldPlayEntryAsTibetan(target),
          });
        } else {
          pendingAutoplayEntryIdRef.current = target.id;
        }
      } else if (targetKind === 'han-sutra') {
        hanSutraAudioEngine.unlockFromUserGesture();
        manualStopRef.current = false;
        pendingAutoplayEntryIdRef.current = target.id;
      } else if (targetKind === 'source-text') {
        manualStopRef.current = false;
        pendingAutoplayEntryIdRef.current = target.id;
      } else {
        pendingAutoplayEntryIdRef.current = null;
      }
    },
    [
      chantingMode,
      currentEntry.id,
      effectiveIsPlaying,
      effectiveIsLoadingAudio,
      stopPlaybackManually,
      onSelectEntry,
      effectiveCanonCatalog,
      canonEntriesByIdMap,
      resolvePendingMantraJumpNow,
      startChantingFromVerse,
      stageEntry,
      shouldPlayEntryAsHan,
      shouldPlayEntryAsTibetan,
      hanPlaybackState.loopParagraph,
      autoAdvance,
    ]
  );

  const goNext = useCallback(
    (options?: { autoplayMode?: TheaterEntryAutoplayMode }) => {
      if (nextEntry) {
        transitionToEntry(nextEntry, 'up', true, options);
      }
    },
    [nextEntry, transitionToEntry]
  );

  const goPrev = useCallback(
    (options?: { autoplayMode?: TheaterEntryAutoplayMode }) => {
      if (currentFeedIdx > 0 && playlist[currentFeedIdx - 1]) {
        const target = playlist[currentFeedIdx - 1];
        setVisitHistory((prev) =>
          prev[prev.length - 1] === target.id ? prev.slice(0, -1) : prev
        );
        transitionToEntry(target, 'down', false, options);
        return;
      }
      if (historyPrevEntry) {
        setVisitHistory((prev) => prev.slice(0, -1));
        transitionToEntry(historyPrevEntry, 'down', false, options);
      }
    },
    [currentFeedIdx, playlist, historyPrevEntry, transitionToEntry]
  );

  const goNextRef = useRef(goNext);
  const goPrevRef = useRef(goPrev);
  goNextRef.current = goNext;
  goPrevRef.current = goPrev;

  const handleOpenCardFullscreen = useCallback(
    (
      rawEntry: DharaniEntry,
      categoryFeed: DharaniEntry[],
      initialVerseIdx?: number,
      jumpTarget?: SutraMantraJumpTarget | null,
      options?: TheaterOpenCardOptions
    ) => {
      if (viewMode === 'search' || viewMode === 'home') {
        setReturnBrowseMode(viewMode);
      }
      // Consolidate extracted multi-mantra sutra fragments (e.g. DB2 `db2-taisho-T14n0451_001`)
      // onto their complete parent sutra (`canon-scripture-T14n0451`) and seek the playback
      // progress bar straight to that mantra's position inside the full sutra.
      const consolidated = resolveConsolidatedParentSutra(
        rawEntry,
        effectiveCanonCatalog,
        canonEntriesByIdMap
      );
      const entry = consolidated ? consolidated.parentEntry : rawEntry;
      const effectiveJump = jumpTarget ?? consolidated?.jumpTarget ?? null;
      if (consolidated) {
        lastRedirectedFragmentIdRef.current = rawEntry.id;
      }
      const consolidatedFeed =
        categoryFeed.length > 0
          ? consolidateFeedEntriesToFullSutras(
              categoryFeed,
              effectiveCanonCatalog,
              canonEntriesByIdMap
            )
          : [];
      const isTransientCanon = entry.id.startsWith('canon-scripture-');
      const preferFolio = Boolean(options?.preferFolioStage);
      const shouldOpenInFolioStage = preferFolio && hasAssociatedImageFolios(entry);
      preferFolioFeedRef.current = preferFolio;
      setPreferFolioFeed(preferFolio);
      setStageMediaViewMode(shouldOpenInFolioStage ? 'folios' : 'auto');
      setTransientFullscreenEntry(isTransientCanon ? entry : null);
      setFullscreenFeedIds(consolidatedFeed.length > 0 ? consolidatedFeed.map((e) => e.id) : null);
      setCanonModalItem(null);
      setDrawerTab(null);
      setAcousticOpen(false);
      setMobileLayerSheetOpen(false);
      setRateMenuAnchor(null);
      setWheelModalOpen(false);
      setCleanScreen(false);
      setViewMode('fullscreen');
      setAudioUnlocked(true);
      audioUnlockedRef.current = true;
      manualStopRef.current = false;
      wasPlayingRef.current = false;
      onStopPlayback();
      hanSutraAudioEngine.stop();
      if (!isTransientCanon) {
        onSelectEntry(entry.id);
      }

      // If opening a mantra jump inside the ALREADY hydrated parent full sutra, locate immediately
      let resolvedImmediateIdx: number | null = null;
      if (
        effectiveJump &&
        effectiveJump.parentEntryId === entry.id &&
        entry.id === stageEntry.id &&
        !isHydratingFullText &&
        stageEntry.verses.length > 0
      ) {
        const located = locateMantraVerseIndexInSutra(
          stageEntry.verses,
          stageChapters,
          effectiveJump
        );
        resolvedImmediateIdx = Math.max(
          0,
          Math.min(stageEntry.verses.length - 1, located.verseIdx)
        );
        pendingMantraJumpRef.current = null;
        const label = located.matchedMantra?.ordinalLabel
          ? `${located.matchedMantra.ordinalLabel} · ${located.matchedMantra.shortTitle}`
          : effectiveJump.mantraLabelZh;
        showMantraJumpNotice(
          `已定位至全经 · ${label}（第 ${resolvedImmediateIdx + 1}/${stageEntry.verses.length} 句）`
        );
      } else {
        pendingMantraJumpRef.current = effectiveJump;
      }

      const safeVerseIdx =
        resolvedImmediateIdx !== null
          ? resolvedImmediateIdx
          : typeof initialVerseIdx === 'number' && initialVerseIdx >= 0
            ? initialVerseIdx
            : 0;
      if (safeVerseIdx > 0 || resolvedImmediateIdx !== null) {
        pendingInitialVerseIdxRef.current = { entryId: entry.id, verseIdx: safeVerseIdx };
        setFocusPosition({
          entryId: entry.id,
          verseIdx:
            entry.verses.length > 0 ? Math.min(entry.verses.length - 1, safeVerseIdx) : safeVerseIdx,
          segmentIdx: 0,
        });
        if (effectiveJump && resolvedImmediateIdx === null && effectiveJump.directVerseIdx !== undefined) {
          pendingMantraJumpRef.current = null;
          showMantraJumpNotice(
            `已定位至全经 · ${effectiveJump.mantraLabelZh}（第 ${safeVerseIdx + 1} 句）`
          );
        }
      } else {
        pendingInitialVerseIdxRef.current = null;
        setFocusPosition({ entryId: entry.id, verseIdx: 0, segmentIdx: 0 });
      }
      const targetKind = resolveTheaterCardKind(entry);
      const playEntryAsHan = shouldPlayEntryAsHan(entry);
      if (shouldOpenInFolioStage) {
        pendingAutoplayEntryIdRef.current = null;
        if (!isTransientCanon) {
          void ensureEntryHydrated(entry.id);
        }
      } else if (playEntryAsHan) {
        hanSutraAudioEngine.unlockFromUserGesture();
        manualStopRef.current = false;
        if (targetKind === 'mantra' && entry.verses.length > 0) {
          pendingAutoplayEntryIdRef.current = null;
          const clampedStart = Math.max(0, Math.min(entry.verses.length - 1, safeVerseIdx));
          void hanSutraAudioEngine.playClauses({
            scriptureId: entry.id,
            scriptureTitle: extractReaderDisplayTitle(entry.titleZh).shortTitle,
            clauses: entry.verses.map((v, idx) => ({
              text: v.classicalTranslitZh || '',
              kind: v.hanClauseKind ?? (v.iast?.trim() ? 'dharani' : undefined),
              paraIndex: idx,
            })),
            startClauseIndex: clampedStart,
            loopSingleClause: hanPlaybackState.loopParagraph,
            onNaturalComplete: () => {
              if (autoAdvance && !manualStopRef.current) {
                goNextRef.current({ autoplayMode: 'force' });
              }
            },
          });
        } else {
          pendingAutoplayEntryIdRef.current = entry.id;
          if (!isTransientCanon) {
            void ensureEntryHydrated(entry.id);
          }
        }
      } else if (targetKind === 'mantra' && entry.verses.length > 0) {
        sanskritAudioEngine.unlockFromUserGesture();
        pendingAutoplayEntryIdRef.current = null;
        const clampedStart = Math.max(0, Math.min(entry.verses.length - 1, safeVerseIdx));
        manualStopRef.current = false;
        void sanskritAudioEngine.playVerses(entry.verses, clampedStart, false, {
          entryId: entry.id,
          preferTibetan: shouldPlayEntryAsTibetan(entry),
        });
      } else if (targetKind === 'han-sutra') {
        hanSutraAudioEngine.unlockFromUserGesture();
        pendingAutoplayEntryIdRef.current = entry.id;
        if (!isTransientCanon) {
          void ensureEntryHydrated(entry.id);
        }
      } else if (!isTransientCanon) {
        if (targetKind === 'mantra') {
          sanskritAudioEngine.unlockFromUserGesture();
        }
        pendingAutoplayEntryIdRef.current = targetKind === 'mantra' ? entry.id : null;
        void ensureEntryHydrated(entry.id);
      }
    },
    [
      viewMode,
      onStopPlayback,
      onSelectEntry,
      effectiveCanonCatalog,
      canonEntriesByIdMap,
      stageEntry.id,
      stageEntry.verses,
      stageChapters,
      isHydratingFullText,
      showMantraJumpNotice,
      shouldPlayEntryAsHan,
      shouldPlayEntryAsTibetan,
      hanPlaybackState.loopParagraph,
      autoAdvance,
    ]
  );

  const handleOpenDiscoveryCardFullscreen = useCallback(
    (entry: DharaniEntry, categoryFeed: DharaniEntry[], options?: TheaterOpenCardOptions) => {
      handleOpenCardFullscreen(entry, categoryFeed, undefined, null, options);
    },
    [handleOpenCardFullscreen]
  );

  const disposeChantingSession = useCallback(() => {
    if (chantingAutoAdvanceTimerRef.current !== null) {
      window.clearTimeout(chantingAutoAdvanceTimerRef.current);
      chantingAutoAdvanceTimerRef.current = null;
    }
    if (chantingCollectionSwitchNoticeTimerRef.current !== null) {
      window.clearTimeout(chantingCollectionSwitchNoticeTimerRef.current);
      chantingCollectionSwitchNoticeTimerRef.current = null;
    }
    chantingAutoAdvanceTargetKeyRef.current = null;
    chantingPendingCarryoverRef.current = '';
    chantingPendingCollectionAdvanceRef.current = null;
    chantingCompletedNaturallyRef.current = false;
    chantingSeekedAfterCompleteRef.current = false;
    chantingControllerRef.current?.dispose();
    chantingControllerRef.current = null;
    setHasPendingChantRecording(false);
    setChantingExportModalOpen(false);
    setChantingCollectionSwitchNotice(null);
    setCompletedChantRecording((prev) => {
      if (prev?.recording.video?.url) {
        try {
          URL.revokeObjectURL(prev.recording.video.url);
        } catch {
          // ignore
        }
      }
      return null;
    });
    setChantingPhase('idle');
    setChantingLineProgress(createInitialLineProgress());
    setChantingLineCompleteFlash(false);
    setChantingError(null);
    setChantingLineScores({});
    setLastChantingScore(null);
    setIsFinalizingChantExport(false);
    setChantingTelemetry({
      meterLevel: 0,
      waveformBars: new Array<number>(16).fill(0.08),
      isVoiced: false,
      recognizedSnippet: '',
      elapsedSec: 0,
      activeEngine: 'hybrid',
      notice: null,
    });
  }, []);

  const handleReturnToListenMode = useCallback(() => {
    setModeSettingsOpen(false);
    setMobileLayerSheetOpen(false);
    setAcousticOpen(false);
    setRateMenuAnchor(null);
    if (chantingMode) {
      disposeChantingSession();
      setChantingMode(false);
    }
    if (recitationMode) {
      setRecitationMode(false);
    }
  }, [chantingMode, recitationMode, disposeChantingSession]);

  const handleToggleChantingMode = useCallback(() => {
    setModeSettingsOpen(false);
    setMobileLayerSheetOpen(false);
    setChantingMode((prev) => {
      const next = !prev;
      if (next) {
        stopPlaybackManually();
        setRecitationMode(false);
        setDrawerTab(null);
        setAcousticOpen(false);
        setRateMenuAnchor(null);
        setWheelModalOpen(false);
        setCleanScreen(false);
        setDesktopSearchFocused(false);
        setChantingError(null);
      } else {
        disposeChantingSession();
      }
      return next;
    });
  }, [stopPlaybackManually, disposeChantingSession]);

  const handleOpenChantingFromHome = useCallback(() => {
    if (viewMode === 'search' || viewMode === 'home') {
      setReturnBrowseMode(viewMode);
    }
    setDrawerTab(null);
    setAcousticOpen(false);
    setMobileLayerSheetOpen(false);
    setModeSettingsOpen(false);
    setRateMenuAnchor(null);
    setWheelModalOpen(false);
    setCleanScreen(false);
    setDesktopSearchFocused(false);
    stopPlaybackManually();
    setRecitationMode(false);
    setViewMode('fullscreen');
    setChantingMode(true);
    setChantingError(null);
    if (currentEntry.verses.length === 0 && !currentEntry.id.startsWith('canon-scripture-')) {
      void ensureEntryHydrated(currentEntry.id);
    }
  }, [viewMode, stopPlaybackManually, currentEntry.id, currentEntry.verses.length]);

  const handleToggleRecitationMode = useCallback(() => {
    setModeSettingsOpen(false);
    setMobileLayerSheetOpen(false);
    setRecitationMode((prev) => {
      const next = !prev;
      if (next) {
        stopPlaybackManually();
        disposeChantingSession();
        setChantingMode(false);
        setDrawerTab(null);
        setAcousticOpen(false);
        setRateMenuAnchor(null);
        setWheelModalOpen(false);
        setCleanScreen(false);
        setDesktopSearchFocused(false);
      }
      return next;
    });
  }, [stopPlaybackManually, disposeChantingSession]);

  const handleOpenRecitationFromHome = useCallback(() => {
    if (viewMode === 'search' || viewMode === 'home') {
      setReturnBrowseMode(viewMode);
    }
    setDrawerTab(null);
    setAcousticOpen(false);
    setMobileLayerSheetOpen(false);
    setModeSettingsOpen(false);
    setRateMenuAnchor(null);
    setWheelModalOpen(false);
    setCleanScreen(false);
    setDesktopSearchFocused(false);
    stopPlaybackManually();
    disposeChantingSession();
    setChantingMode(false);
    setViewMode('fullscreen');
    setRecitationMode(true);
    if (currentEntry.verses.length === 0 && !currentEntry.id.startsWith('canon-scripture-')) {
      void ensureEntryHydrated(currentEntry.id);
    }
  }, [viewMode, stopPlaybackManually, disposeChantingSession, currentEntry.id, currentEntry.verses.length]);

  const handleExitFullscreen = useCallback(() => {
    stopPlaybackManually();
    disposeChantingSession();
    setRecitationMode(false);
    setChantingMode(false);
    setDrawerTab(null);
    setAcousticOpen(false);
    setMobileLayerSheetOpen(false);
    setRateMenuAnchor(null);
    setWheelModalOpen(false);
    setCleanScreen(false);
    setDesktopSearchFocused(false);
    setTransientFullscreenEntry(null);
    setViewMode(returnBrowseMode === 'search' && activeSearchQuery.trim() ? 'search' : 'home');
  }, [stopPlaybackManually, disposeChantingSession, returnBrowseMode, activeSearchQuery]);

  const toggleBrowserFullscreen = useCallback(() => {
    if (typeof document === 'undefined') return;
    if (!document.fullscreenElement) {
      void document.documentElement.requestFullscreen?.().catch(() => {});
    } else {
      void document.exitFullscreen?.().catch(() => {});
    }
  }, []);

  useEffect(() => {
    if (typeof document === 'undefined') return;
    const onFsChange = () => setIsBrowserFullscreen(Boolean(document.fullscreenElement));
    document.addEventListener('fullscreenchange', onFsChange);
    return () => document.removeEventListener('fullscreenchange', onFsChange);
  }, []);

  // Auto-advance ("连播") ONLY when a Sanskrit mantra genuinely finishes playing its final verse
  // (NEVER auto-jump on autoplay block, audio synthesis error, or manual stop/interruption!)
  useEffect(() => {
    const wasPlaying = wasPlayingRef.current;
    wasPlayingRef.current = playbackState.isPlaying;
    if (
      !isHanAudioCard &&
      !isSourceAutoReadCard &&
      viewMode === 'fullscreen' &&
      autoAdvance &&
      !playbackState.loopVerse &&
      wasPlaying &&
      !playbackState.isPlaying &&
      !playbackState.isLoadingAudio &&
      !playbackState.autoplayBlocked &&
      !playbackState.error &&
      playbackState.completedNaturally === true &&
      (!playbackState.lastCompletedEntryId ||
        playbackState.lastCompletedEntryId === stageEntry.id) &&
      !manualStopRef.current &&
      nextEntry
    ) {
      const timer = window.setTimeout(() => {
        if (!manualStopRef.current) {
          goNextRef.current({ autoplayMode: 'force' });
        }
      }, 450);
      return () => window.clearTimeout(timer);
    }
  }, [
    isHanAudioCard,
    isSourceAutoReadCard,
    viewMode,
    autoAdvance,
    playbackState.isPlaying,
    playbackState.isLoadingAudio,
    playbackState.autoplayBlocked,
    playbackState.error,
    playbackState.completedNaturally,
    playbackState.lastCompletedEntryId,
    playbackState.loopVerse,
    stageEntry.id,
    nextEntry,
  ]);

  const stepVerse = useCallback(
    (delta: number) => {
      chantingAutoAdvanceTargetKeyRef.current = null;
      if (chantingMode && chantingPhaseRef.current === 'completed') {
        chantingSeekedAfterCompleteRef.current = true;
      }
      if (recitationMode && recitationWindowRef.current) {
        const target =
          delta > 0
            ? recitationWindowRef.current.nextCursor
            : delta < 0
              ? recitationWindowRef.current.prevCursor
              : null;
        if (target) {
          pendingSegmentTargetRef.current = target.segmentIdx;
          setFocusVerseIdx(target.verseIdx);
          setFocusSegmentIdx(target.segmentIdx);
        }
        return;
      }

      const segs = focalSegmentsRef.current;
      const segCount = Math.max(1, segs.length);
      const clampedSeg =
        focusSegmentIdx < 0
          ? segCount - 1
          : Math.max(0, Math.min(segCount - 1, focusSegmentIdx));
      const shouldContinuePlaying = shouldAutoplayAfterLineSeek({
        recitationMode,
        chantingMode,
        isManuallyPaused: manualStopRef.current,
        isActivelyPlaying: effectiveIsPlaying,
        isLoadingPlayback: effectiveIsLoadingAudio,
        hasPendingAutoplayForEntry: pendingAutoplayEntryIdRef.current === currentEntry.id,
      });

      if (delta > 0) {
        if (clampedSeg + 1 < segCount) {
          setFocusSegmentIdx(clampedSeg + 1);
          return;
        }
        if (focusVerseIdx + 1 >= stageEntry.verses.length) return;
        const nextIdx = focusVerseIdx + 1;
        pendingSegmentTargetRef.current = 0;
        setFocusVerseIdx(nextIdx);
        setFocusSegmentIdx(0);
        if (shouldContinuePlaying) {
          startChantingFromVerse(stageEntry, nextIdx);
        }
        return;
      }

      if (delta < 0) {
        if (clampedSeg > 0) {
          setFocusSegmentIdx(clampedSeg - 1);
          return;
        }
        if (focusVerseIdx <= 0) return;
        const prevIdx = focusVerseIdx - 1;
        pendingSegmentTargetRef.current = -1;
        setFocusVerseIdx(prevIdx);
        setFocusSegmentIdx(-1);
        if (shouldContinuePlaying) {
          startChantingFromVerse(stageEntry, prevIdx);
        }
      }
    },
    [
      recitationMode,
      chantingMode,
      currentEntry.id,
      stageEntry,
      focusVerseIdx,
      focusSegmentIdx,
      effectiveIsPlaying,
      effectiveIsLoadingAudio,
      startChantingFromVerse,
    ]
  );

  const handleSeekVerse = useCallback(
    (
      targetIdx: number,
      targetSegmentIdx = 0,
      options?: { wasPlayingWhenDragStarted?: boolean }
    ) => {
      chantingAutoAdvanceTargetKeyRef.current = null;
      if (chantingMode && chantingPhaseRef.current === 'completed') {
        chantingSeekedAfterCompleteRef.current = true;
      }
      const clamped = Math.max(0, Math.min(Math.max(0, stageEntry.verses.length - 1), targetIdx));
      pendingSegmentTargetRef.current = targetSegmentIdx;
      setFocusVerseIdx(clamped);
      setFocusSegmentIdx(targetSegmentIdx);
      if (
        shouldAutoplayAfterLineSeek({
          recitationMode,
          chantingMode,
          isManuallyPaused: manualStopRef.current,
          isActivelyPlaying: effectiveIsPlaying,
          isLoadingPlayback: effectiveIsLoadingAudio,
          hasPendingAutoplayForEntry: pendingAutoplayEntryIdRef.current === currentEntry.id,
          wasPlayingWhenDragStarted: options?.wasPlayingWhenDragStarted,
        })
      ) {
        startChantingFromVerse(stageEntry, clamped);
      }
    },
    [
      currentEntry.id,
      stageEntry,
      recitationMode,
      chantingMode,
      effectiveIsPlaying,
      effectiveIsLoadingAudio,
      startChantingFromVerse,
    ]
  );

  const handleSeekStageSegment = useCallback(
    (
      targetVerseIdx: number,
      targetSegmentIdx: number,
      options?: { wasPlayingWhenDragStarted?: boolean }
    ) => {
      chantingAutoAdvanceTargetKeyRef.current = null;
      if (chantingMode && chantingPhaseRef.current === 'completed') {
        chantingSeekedAfterCompleteRef.current = true;
      }
      if (targetVerseIdx === focusVerseIdx) {
        setFocusSegmentIdx(Math.max(0, targetSegmentIdx));
        return;
      }
      handleSeekVerse(targetVerseIdx, targetSegmentIdx, options);
    },
    [chantingMode, focusVerseIdx, handleSeekVerse]
  );

  // Canonical chapter & embedded mantra navigation + untruncated chapter-scoped 全卷 state
  const hasChapters = stageChapters.length >= 2;
  const allSutraMantras = useMemo(() => collectAllSutraMantras(stageChapters), [stageChapters]);
  const isMantraOnlyChapters = useMemo(
    () => isMantraDrivenChapterList(stageChapters),
    [stageChapters]
  );
  const hasLevel2Mantras = useMemo(
    () => stageChapters.some((ch) => Boolean(ch.mantras && ch.mantras.length > 0)),
    [stageChapters]
  );
  const focusChapterIdx = useMemo(
    () => (hasChapters ? findChapterIndexForVerse(stageChapters, focusVerseIdx) : -1),
    [hasChapters, stageChapters, focusVerseIdx]
  );
  const [viewedScrollChapterIdx, setViewedScrollChapterIdx] = useState<number | null>(null);
  const [viewedScrollSubSectionIdx, setViewedScrollSubSectionIdx] = useState<number | null>(null);
  const [mantraQuickPopoverOpen, setMantraQuickPopoverOpen] = useState<boolean>(false);
  const [drawerFlowLimit, setDrawerFlowLimit] = useState<number>(INITIAL_DRAWER_FLOW_LIMIT);
  const [chapterToast, setChapterToast] = useState<{ label: string; title: string } | null>(null);
  const chapterToastTimerRef = useRef<number | null>(null);
  const drawerSwipeStartYRef = useRef<number | null>(null);

  useEffect(() => {
    setViewedScrollChapterIdx(null);
    setViewedScrollSubSectionIdx(null);
    setMantraQuickPopoverOpen(false);
    setDrawerFlowLimit(INITIAL_DRAWER_FLOW_LIMIT);
    setDrawerVerseLimit(INITIAL_DRAWER_VERSE_LIMIT);
    setChapterToast(null);
    if (chapterToastTimerRef.current !== null) {
      window.clearTimeout(chapterToastTimerRef.current);
      chapterToastTimerRef.current = null;
    }
  }, [stageEntry.id]);

  useEffect(() => {
    return () => {
      if (chapterToastTimerRef.current !== null) {
        window.clearTimeout(chapterToastTimerRef.current);
        chapterToastTimerRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    if (drawerTab === 'chapters' && !hasChapters) {
      setDrawerTab('scroll');
    }
  }, [drawerTab, hasChapters]);

  useEffect(() => {
    if (!hasLevel2Mantras && mantraQuickPopoverOpen) {
      setMantraQuickPopoverOpen(false);
    }
  }, [hasLevel2Mantras, mantraQuickPopoverOpen]);

  useEffect(() => {
    if (!mantraQuickPopoverOpen || typeof document === 'undefined') return;
    const handleOutsidePointerDown = (event: PointerEvent) => {
      const target = event.target as HTMLElement | null;
      if (
        target?.closest(
          '#theater-dock-mantra-popover, #theater-dock-mantra-btn, #theater-mobile-mantra-pill'
        )
      ) {
        return;
      }
      setMantraQuickPopoverOpen(false);
    };
    document.addEventListener('pointerdown', handleOutsidePointerDown, true);
    return () => {
      document.removeEventListener('pointerdown', handleOutsidePointerDown, true);
    };
  }, [mantraQuickPopoverOpen]);

  const showToastBadgeFeedback = useCallback((label: string, title: string) => {
    if (!label || typeof window === 'undefined') return;
    setChapterToast({ label, title });
    if (chapterToastTimerRef.current !== null) {
      window.clearTimeout(chapterToastTimerRef.current);
    }
    chapterToastTimerRef.current = window.setTimeout(() => {
      chapterToastTimerRef.current = null;
      setChapterToast(null);
    }, 2400);
  }, []);

  const showChapterToastFeedback = useCallback(
    (ch: SutraChapter | null | undefined) => {
      if (!ch) return;
      showToastBadgeFeedback(ch.ordinalLabel, ch.shortTitle);
    },
    [showToastBadgeFeedback]
  );

  const handleSelectChapter = useCallback(
    (
      chapterIdx: number,
      targetVerseIdx?: number,
      options?: { wasPlayingWhenDragStarted?: boolean; silentToast?: boolean; closeMobileDrawer?: boolean }
    ) => {
      if (!hasChapters) return;
      const clampedChIdx = Math.max(0, Math.min(stageChapters.length - 1, chapterIdx));
      const ch = stageChapters[clampedChIdx];
      if (!ch) return;
      const verseTarget =
        typeof targetVerseIdx === 'number'
          ? Math.max(ch.startVerseIdx, Math.min(ch.endVerseIdx, targetVerseIdx))
          : ch.startVerseIdx;
      setMvPreviewVerseIdx(null);
      setMvPreviewSegmentIdx(null);
      setIsScrubberDragging(false);
      setMantraQuickPopoverOpen(false);
      setViewedScrollChapterIdx(null);
      setViewedScrollSubSectionIdx(null);
      setDrawerFlowLimit(INITIAL_DRAWER_FLOW_LIMIT);
      setDrawerVerseLimit(INITIAL_DRAWER_VERSE_LIMIT);
      handleSeekVerse(verseTarget, 0, {
        wasPlayingWhenDragStarted: options?.wasPlayingWhenDragStarted,
      });
      if (!options?.silentToast) {
        showChapterToastFeedback(ch);
      }
      if (
        options?.closeMobileDrawer &&
        typeof window !== 'undefined' &&
        window.innerWidth <= 1024
      ) {
        setDrawerTab(null);
      }
    },
    [hasChapters, stageChapters, handleSeekVerse, showChapterToastFeedback]
  );

  const handleSelectSutraMantra = useCallback(
    (
      chapterIdx: number,
      targetVerseIdx: number,
      mantra: Pick<SutraChapterMantra, 'ordinalLabel' | 'shortTitle'>,
      options?: { closeMobileDrawer?: boolean }
    ) => {
      handleSelectChapter(chapterIdx, targetVerseIdx, {
        silentToast: true,
        closeMobileDrawer: options?.closeMobileDrawer,
      });
      showToastBadgeFeedback(mantra.ordinalLabel, mantra.shortTitle);
    },
    [handleSelectChapter, showToastBadgeFeedback]
  );

  const handleStepSutraMantra = useCallback(
    (delta: -1 | 1) => {
      if (allSutraMantras.length === 0) return;
      const activeIdx = findActiveFlattenedMantraIndex(allSutraMantras, focusVerseIdx);
      let targetIdx: number;
      if (activeIdx >= 0) {
        targetIdx = Math.max(0, Math.min(allSutraMantras.length - 1, activeIdx + delta));
      } else if (delta > 0) {
        const next = allSutraMantras.findIndex((m) => m.startVerseIdx > focusVerseIdx);
        targetIdx = next >= 0 ? next : allSutraMantras.length - 1;
      } else {
        let prev = -1;
        for (let i = allSutraMantras.length - 1; i >= 0; i--) {
          if (allSutraMantras[i].startVerseIdx < focusVerseIdx) {
            prev = i;
            break;
          }
        }
        targetIdx = prev >= 0 ? prev : 0;
      }
      const target = allSutraMantras[targetIdx];
      if (!target) return;
      handleSelectSutraMantra(target.chapterIndex, target.startVerseIdx, target);
    },
    [allSutraMantras, focusVerseIdx, handleSelectSutraMantra]
  );

  const handleStepChapter = useCallback(
    (delta: -1 | 1) => {
      if (!hasChapters || focusChapterIdx < 0) return;
      const nextChIdx = focusChapterIdx + delta;
      if (nextChIdx < 0 || nextChIdx >= stageChapters.length) return;
      handleSelectChapter(nextChIdx);
    },
    [hasChapters, focusChapterIdx, stageChapters.length, handleSelectChapter]
  );

  const handleOpenChapterInScroll = useCallback((chapterIdx: number, subSectionIdx?: number) => {
    setViewedScrollChapterIdx(chapterIdx);
    setViewedScrollSubSectionIdx(typeof subSectionIdx === 'number' ? subSectionIdx : null);
    setDrawerFlowLimit(INITIAL_DRAWER_FLOW_LIMIT);
    setDrawerVerseLimit(INITIAL_DRAWER_VERSE_LIMIT);
    setDrawerTab('scroll');
  }, []);

  // Keyboard shortcuts (exact Douyin Web controls: ↑/↓ mantra, Space play/pause, ←/→ verse/segment, [/] or Shift+←/→ chapter, Esc close/exit fullscreen)
  useEffect(() => {
    const onKeyDown = (ev: KeyboardEvent) => {
      const t = ev.target as HTMLElement | null;
      const inInput =
        t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable);
      if (ev.key === 'Escape') {
        if (chantingExportModalOpen) setChantingExportModalOpen(false);
        else if (canonModalItem) setCanonModalItem(null);
        else if (wheelModalOpen) setWheelModalOpen(false);
        else if (searchOpen) setSearchOpen(false);
        else if (desktopSearchFocused) setDesktopSearchFocused(false);
        else if (mantraQuickPopoverOpen) setMantraQuickPopoverOpen(false);
        else if (rateMenuOpen) setRateMenuAnchor(null);
        else if (modeSettingsOpen) setModeSettingsOpen(false);
        else if (mobileLayerSheetOpen) setMobileLayerSheetOpen(false);
        else if (acousticOpen) setAcousticOpen(false);
        else if (drawerTab) setDrawerTab(null);
        else if (cleanScreen) setCleanScreen(false);
        else if (chantingMode) handleToggleChantingMode();
        else if (recitationMode) setRecitationMode(false);
        else if (viewMode === 'fullscreen') handleExitFullscreen();
        return;
      }
      if (chantingMode && viewMode === 'fullscreen' && !chantingExportModalOpen && !inInput) {
        if (ev.code === 'Space' && !ev.metaKey && !ev.ctrlKey && !ev.altKey) {
          ev.preventDefault();
          chantingStartOrPauseRef.current();
        } else if (ev.key === 'ArrowRight' && ev.shiftKey && hasChapters) {
          ev.preventDefault();
          handleStepChapter(1);
        } else if (ev.key === 'ArrowLeft' && ev.shiftKey && hasChapters) {
          ev.preventDefault();
          handleStepChapter(-1);
        } else if (ev.key === 'ArrowRight') {
          ev.preventDefault();
          stepVerse(1);
        } else if (ev.key === 'ArrowLeft') {
          ev.preventDefault();
          stepVerse(-1);
        }
        return;
      }
      if (
        viewMode !== 'fullscreen' ||
        recitationMode ||
        chantingMode ||
        inInput ||
        searchOpen ||
        wheelModalOpen ||
        canonModalItem
      ) {
        return;
      }
      if (ev.key === 'ArrowDown' || ev.key.toLowerCase() === 'j') {
        if (drawerTab) return;
        ev.preventDefault();
        goNextRef.current();
      } else if (ev.key === 'ArrowUp' || ev.key.toLowerCase() === 'k') {
        if (drawerTab) return;
        ev.preventDefault();
        goPrevRef.current();
      } else if (ev.key === ' ') {
        if (drawerTab || isUniversalMediaStageActive) return;
        ev.preventDefault();
        togglePlayPause();
      } else if ((ev.key === ']' || (ev.key === 'ArrowRight' && ev.shiftKey)) && hasChapters) {
        if (drawerTab || isUniversalMediaStageActive) return;
        ev.preventDefault();
        handleStepChapter(1);
      } else if ((ev.key === '[' || (ev.key === 'ArrowLeft' && ev.shiftKey)) && hasChapters) {
        if (drawerTab || isUniversalMediaStageActive) return;
        ev.preventDefault();
        handleStepChapter(-1);
      } else if (ev.key === 'ArrowRight') {
        if (drawerTab || isUniversalMediaStageActive) return;
        ev.preventDefault();
        stepVerse(1);
      } else if (ev.key === 'ArrowLeft') {
        if (drawerTab || isUniversalMediaStageActive) return;
        ev.preventDefault();
        stepVerse(-1);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    viewMode,
    recitationMode,
    chantingMode,
    isUniversalMediaStageActive,
    chantingExportModalOpen,
    handleToggleChantingMode,
    drawerTab,
    searchOpen,
    desktopSearchFocused,
    mantraQuickPopoverOpen,
    rateMenuOpen,
    modeSettingsOpen,
    mobileLayerSheetOpen,
    acousticOpen,
    wheelModalOpen,
    canonModalItem,
    cleanScreen,
    handleExitFullscreen,
    togglePlayPause,
    stepVerse,
    hasChapters,
    handleStepChapter,
  ]);

  // Native non-passive wheel listener on the fullscreen video stage: handles BOTH mouse wheel
  // ticks AND macOS trackpad smooth micro-deltas cleanly, even while desktop side drawer is open!
  useEffect(() => {
    if (viewMode !== 'fullscreen' || recitationMode || chantingMode) return;
    const el = stageRef.current;
    if (!el) return;
    const onNativeWheel = (e: WheelEvent) => {
      if (acousticOpen || rateMenuOpen || searchOpen || wheelModalOpen || mantraQuickPopoverOpen) return;
      const target = e.target as HTMLElement | null;
      if (
        target?.closest(
          '#theater-comments-drawer, #theater-acoustic-popover, #theater-rate-popover, #theater-dock-mantra-popover, #theater-rainbow-verse-rail, .theater-stage-merit-card, #recitation-flashcard-stage, #chant-export-modal, .th-univ-zoom-backdrop, .th-univ-folio-filmstrip, .th-dy-filmstrip-tray'
        )
      ) {
        return;
      }
      const focalScroller = target?.closest(
        '.theater-focal-interlinear-body, .theater-focal-parallel-body, .th-univ-focal-box'
      ) as HTMLElement | null;
      if (focalScroller && focalScroller.scrollHeight > focalScroller.clientHeight + 4) {
        const atTop = focalScroller.scrollTop <= 1;
        const atBottom =
          focalScroller.scrollTop + focalScroller.clientHeight >= focalScroller.scrollHeight - 2;
        if ((e.deltaY > 0 && !atBottom) || (e.deltaY < 0 && !atTop)) {
          return;
        }
      }
      if (Math.abs(e.deltaY) > 0 && Math.abs(e.deltaX) <= Math.abs(e.deltaY) * 1.4) {
        e.preventDefault();
      }
      const dir = accumulateWheelMantraDelta(wheelStateRef.current, {
        deltaX: e.deltaX,
        deltaY: e.deltaY,
        deltaMode: e.deltaMode,
        now: Date.now(),
      });
      if (dir === 'next') {
        goNextRef.current();
      } else if (dir === 'prev') {
        goPrevRef.current();
      }
    };
    el.addEventListener('wheel', onNativeWheel, { passive: false });
    return () => el.removeEventListener('wheel', onNativeWheel);
  }, [
    viewMode,
    recitationMode,
    chantingMode,
    acousticOpen,
    rateMenuOpen,
    searchOpen,
    wheelModalOpen,
    mantraQuickPopoverOpen,
  ]);

  // True MV-style vertical lyrics dragging (navigates smoothly across semantic single-line segments AND verses)
  const handleMvPointerDown = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      if (recitationMode || chantingMode) return;
      if (stageEntry.verses.length <= 1 && focalSegmentsRef.current.length <= 1) return;
      if (acousticOpen || rateMenuOpen || searchOpen || wheelModalOpen) return;
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      if (e.pointerType === 'touch' && !mvDragModeMobile) return;
      const target = e.target as HTMLElement | null;
      if (
        target?.closest(
          'button:not(.theater-verse-ghost), .theater-layer-edge-toggle, .theater-parallel-header-shell, .theater-syl-callout, .theater-empty-state, #theater-rainbow-verse-rail, #theater-rate-popover'
        )
      ) {
        return;
      }
      const clampedSeg = Math.max(
        0,
        Math.min(Math.max(0, focalSegmentsRef.current.length - 1), focusSegmentIdx)
      );
      const startedWhilePlaying = isTheaterPlaybackActive({
        isManuallyPaused: manualStopRef.current,
        isActivelyPlaying: effectiveIsPlaying,
        isLoadingPlayback: effectiveIsLoadingAudio,
        hasPendingAutoplayForEntry: pendingAutoplayEntryIdRef.current === currentEntry.id,
      });
      mvDragRef.current = {
        pointerId: e.pointerId,
        startY: e.clientY,
        startVerseIdx: focusVerseIdx,
        startSegmentIdx: clampedSeg,
        active: false,
        startedWhilePlaying,
        currentTargetVerseIdx: focusVerseIdx,
        currentTargetSegmentIdx: clampedSeg,
      };
    },
    [
      recitationMode,
      chantingMode,
      currentEntry.id,
      stageEntry.verses.length,
      acousticOpen,
      rateMenuOpen,
      searchOpen,
      wheelModalOpen,
      mvDragModeMobile,
      effectiveIsPlaying,
      effectiveIsLoadingAudio,
      focusVerseIdx,
      focusSegmentIdx,
    ]
  );

  const handleMvPointerMove = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      const drag = mvDragRef.current;
      if (!drag || drag.pointerId !== e.pointerId) return;
      const dy = e.clientY - drag.startY;
      if (!drag.active) {
        if (Math.abs(dy) < 10) return;
        drag.active = true;
        if (lastTapRef.current.timer) {
          window.clearTimeout(lastTapRef.current.timer);
          lastTapRef.current.timer = null;
        }
        e.currentTarget.setPointerCapture?.(e.pointerId);
      }
      e.stopPropagation();
      const stepPx = 52;
      const deltaSteps = Math.round(-dy / stepPx);
      const verses = stageEntry.verses;
      const maxVerseIdx = Math.max(0, verses.length - 1);
      const curLayers = stageLayersRef.current;

      const countSegsForVerse = (vIdx: number): number => {
        if (vIdx === drag.startVerseIdx && focalSegmentsRef.current.length > 0) {
          return focalSegmentsRef.current.length;
        }
        const v = verses[vIdx];
        if (!v) return 1;
        return buildSemanticTheaterVerseSegments({
          verse: v,
          verseIdx: vIdx,
          display: resolveTheaterVerseDisplay(v, false),
          layers: curLayers,
        }).length;
      };

      let vIdx = drag.startVerseIdx;
      let sIdx = drag.startSegmentIdx;
      if (deltaSteps > 0) {
        let rem = deltaSteps;
        let curCount = countSegsForVerse(vIdx);
        while (rem > 0) {
          if (sIdx + 1 < curCount) {
            sIdx++;
            rem--;
          } else if (vIdx < maxVerseIdx) {
            vIdx++;
            sIdx = 0;
            curCount = countSegsForVerse(vIdx);
            rem--;
          } else {
            break;
          }
        }
      } else if (deltaSteps < 0) {
        let rem = -deltaSteps;
        while (rem > 0) {
          if (sIdx > 0) {
            sIdx--;
            rem--;
          } else if (vIdx > 0) {
            vIdx--;
            sIdx = Math.max(0, countSegsForVerse(vIdx) - 1);
            rem--;
          } else {
            break;
          }
        }
      }

      drag.currentTargetVerseIdx = vIdx;
      drag.currentTargetSegmentIdx = sIdx;
      const remainder = Math.max(-28, Math.min(28, dy + deltaSteps * stepPx));
      setMvPreviewVerseIdx(vIdx);
      setMvPreviewSegmentIdx(sIdx);
      setMvDragDeltaY(remainder);
    },
    [stageEntry.verses]
  );

  const finishMvDrag = useCallback(
    (e: React.PointerEvent<HTMLDivElement>, commit: boolean) => {
      const drag = mvDragRef.current;
      if (!drag || drag.pointerId !== e.pointerId) return;
      mvDragRef.current = null;
      if (!drag.active) return;
      e.stopPropagation();
      scheduleSuppressNextTap(e.pointerType === 'touch' ? 240 : 140);
      const targetVerseIdx = drag.currentTargetVerseIdx;
      const targetSegIdx = drag.currentTargetSegmentIdx;
      setMvPreviewVerseIdx(null);
      setMvPreviewSegmentIdx(null);
      setMvDragDeltaY(0);
      if (commit && (targetVerseIdx !== focusVerseIdx || targetSegIdx !== focusSegmentIdx)) {
        handleSeekStageSegment(targetVerseIdx, targetSegIdx, {
          wasPlayingWhenDragStarted: drag.startedWhilePlaying,
        });
      }
    },
    [focusVerseIdx, focusSegmentIdx, handleSeekStageSegment, scheduleSuppressNextTap]
  );

  // Mobile native Douyin touch gestures:
  // - Vertical swipe (up/down): switch to next/prev mantra with velocity + distance physics
  // - Horizontal swipe (away from screen edges): step prev/next verse cleanly
  // - Always suppresses synthetic iOS click after swipe so playback never toggles by accident
  const handleTouchStart = useCallback(
    (e: React.TouchEvent<HTMLDivElement>) => {
      if (
        recitationMode ||
        chantingMode ||
        drawerTab ||
        acousticOpen ||
        mobileLayerSheetOpen ||
        modeSettingsOpen ||
        rateMenuOpen ||
        searchOpen ||
        wheelModalOpen ||
        mvDragModeMobile ||
        e.touches.length !== 1
      ) {
        return;
      }
      const target = e.target as HTMLElement | null;
      if (
        target?.closest(
          'button, a, input, select, .theater-fs-top-overlay, .theater-right-rail, #theater-cinema-dock, #theater-video-scrubber, #theater-layer-switches-rail, #theater-rainbow-verse-rail, #theater-rate-popover, .theater-acoustic-popover, #chant-settings-popover, #recite-settings-popover, .theater-parallel-header-shell, #recitation-flashcard-stage, #chant-bottom-dock, #chant-export-modal, .th-dy-filmstrip-tray, .th-univ-zoom-backdrop'
        )
      ) {
        return;
      }
      const touch = e.touches[0];
      touchStartRef.current = {
        x: touch.clientX,
        y: touch.clientY,
        lastX: touch.clientX,
        lastY: touch.clientY,
        startTime: Date.now(),
        locked: null,
      };
    },
    [
      recitationMode,
      chantingMode,
      drawerTab,
      acousticOpen,
      mobileLayerSheetOpen,
      modeSettingsOpen,
      rateMenuOpen,
      searchOpen,
      wheelModalOpen,
      mvDragModeMobile,
    ]
  );

  const handleTouchMove = useCallback((e: React.TouchEvent<HTMLDivElement>) => {
    const start = touchStartRef.current;
    if (!start || e.touches.length !== 1) return;
    const touch = e.touches[0];
    start.lastX = touch.clientX;
    start.lastY = touch.clientY;
    const dx = touch.clientX - start.x;
    const dy = touch.clientY - start.y;
    if (!start.locked) {
      if (Math.abs(dy) > 12 && Math.abs(dy) > Math.abs(dx) * 1.15) {
        start.locked = 'vertical';
      } else if (Math.abs(dx) > 14 && Math.abs(dx) > Math.abs(dy) * 1.25) {
        start.locked = 'horizontal';
      }
      if (start.locked && lastTapRef.current.timer) {
        window.clearTimeout(lastTapRef.current.timer);
        lastTapRef.current.timer = null;
      }
    }
    if (start.locked === 'vertical') {
      const damped = Math.max(-130, Math.min(130, dy * 0.44));
      setDragOffsetY(damped);
    }
  }, []);

  const handleTouchEnd = useCallback(() => {
    const start = touchStartRef.current;
    touchStartRef.current = null;
    setDragOffsetY(0);
    if (!start || !start.locked) {
      return;
    }

    // Suppress any synthetic click event fired by mobile Safari/Chrome after releasing a swipe
    scheduleSuppressNextTap(240);

    const dx = start.lastX - start.x;
    const dy = start.lastY - start.y;
    const elapsedMs = Math.max(1, Date.now() - start.startTime);

    if (start.locked === 'vertical') {
      const absDy = Math.abs(dy);
      const velocityY = absDy / elapsedMs;
      const shouldSwitch = absDy >= 68 || (absDy >= 34 && velocityY >= 0.42);
      if (!shouldSwitch) return;
      if (dy < 0) {
        goNext();
      } else {
        goPrev();
      }
      return;
    }

    if (!isUniversalMediaStageActive && start.locked === 'horizontal' && typeof window !== 'undefined') {
      const safeFromEdges = start.x > 28 && start.x < window.innerWidth - 28;
      if (safeFromEdges && Math.abs(dx) >= 56) {
        stepVerse(dx < 0 ? 1 : -1);
      }
    }
  }, [goNext, goPrev, stepVerse, isUniversalMediaStageActive]);

  // Single tap -> play/pause (or instant Start/Stop in recitation/chanting mode); Double tap -> ❤️ heart/bookmark burst
  const handleStageTap = useCallback(
    (e: React.MouseEvent<HTMLDivElement>) => {
      if (suppressNextTapRef.current || wheelModalOpen) return;
      const target = e.target as HTMLElement | null;

      if (chantingMode) {
        if (
          target?.closest(
            'button, a, input, select, .theater-chant-tok, .theater-right-rail, .theater-caption-zone, #theater-cinema-dock, #theater-video-scrubber, .theater-acoustic-popover, #theater-rate-popover, #theater-dock-mantra-popover, #chant-settings-popover, #theater-rainbow-verse-rail, .theater-layer-edge-toggle, #theater-layer-switches-rail, .theater-parallel-header-shell, #chant-bottom-dock, #chant-export-modal'
          )
        ) {
          return;
        }
        if (mantraQuickPopoverOpen) {
          setMantraQuickPopoverOpen(false);
          return;
        }
        if (modeSettingsOpen) {
          setModeSettingsOpen(false);
          return;
        }
        if (mobileLayerSheetOpen) {
          setMobileLayerSheetOpen(false);
          return;
        }
        if (rateMenuOpen) {
          setRateMenuAnchor(null);
          return;
        }
        if (acousticOpen) {
          setAcousticOpen(false);
          return;
        }
        const wasListening = chantingPhaseRef.current === 'listening';
        const isPausedNow = chantingPhaseRef.current === 'paused';
        if (!wasListening && !isPausedNow && getPhoneRecognizerStatus().state !== 'ready') {
          if (getPhoneRecognizerStatus().state === 'error') {
            setChantingError(null);
            retryPhoneRecognizer();
          } else {
            ensurePhoneRecognizer();
          }
          return;
        }
        chantingStartOrPauseRef.current();
        setCenterPulse(wasListening ? 'pause' : 'play');
        window.setTimeout(() => setCenterPulse(null), 520);
        return;
      }

      if (recitationMode) {
        if (
          target?.closest(
            'button, a, input, select, .theater-right-rail, .theater-caption-zone, #theater-cinema-dock, #theater-video-scrubber, .theater-acoustic-popover, #theater-rate-popover, #theater-dock-mantra-popover, #recite-settings-popover, #theater-rainbow-verse-rail, .theater-layer-edge-toggle, #theater-layer-switches-rail, .theater-parallel-header-shell, #recite-bottom-dock, .recite-mc-slot-col, .recite-mc-bank-col, .recite-mc-stacked-slot-row, .recite-mc-stacked-bank-row, .recite-mc-unified-slot-row, .recite-mc-unified-bank-box, .recite-completed-actions'
          )
        ) {
          return;
        }
        if (mantraQuickPopoverOpen) {
          setMantraQuickPopoverOpen(false);
          return;
        }
        if (modeSettingsOpen) {
          setModeSettingsOpen(false);
          return;
        }
        if (mobileLayerSheetOpen) {
          setMobileLayerSheetOpen(false);
          return;
        }
        if (rateMenuOpen) {
          setRateMenuAnchor(null);
          return;
        }
        if (acousticOpen) {
          setAcousticOpen(false);
          return;
        }
        const wasRunning =
          recitePhaseRef.current === 'memorizing' || recitePhaseRef.current === 'recalling';
        reciteStartOrStopRef.current();
        setCenterPulse(wasRunning ? 'pause' : 'play');
        window.setTimeout(() => setCenterPulse(null), 520);
        return;
      }

      if (
        target?.closest(
          'button, a, input, select, .theater-right-rail, .theater-caption-zone, #theater-video-scrubber, .theater-acoustic-popover, #theater-rate-popover, #theater-dock-mantra-popover, #chant-settings-popover, #recite-settings-popover, #theater-rainbow-verse-rail, .theater-syl-callout, .theater-layer-edge-toggle, #theater-layer-switches-rail, .theater-parallel-header-shell, #recitation-flashcard-stage, #recite-bottom-dock, #chant-bottom-dock'
        )
      ) {
        return;
      }
      if (mantraQuickPopoverOpen) {
        setMantraQuickPopoverOpen(false);
        return;
      }
      if (modeSettingsOpen) {
        setModeSettingsOpen(false);
        return;
      }
      if (mobileLayerSheetOpen) {
        setMobileLayerSheetOpen(false);
        return;
      }
      if (rateMenuOpen) {
        setRateMenuAnchor(null);
        return;
      }
      if (acousticOpen) {
        setAcousticOpen(false);
        return;
      }
      const now = Date.now();
      const prev = lastTapRef.current;
      if (now - prev.time < 260) {
        if (prev.timer) window.clearTimeout(prev.timer);
        lastTapRef.current = { time: 0, timer: null };
        if (!isBookmarked) onToggleBookmark(currentEntry.id);
        const rect = stageRef.current?.getBoundingClientRect();
        const x = rect ? e.clientX - rect.left : 180;
        const y = rect ? e.clientY - rect.top : 300;
        const burstId = Date.now();
        setHeartBurst({ id: burstId, x, y });
        window.setTimeout(() => {
          setHeartBurst((cur) => (cur?.id === burstId ? null : cur));
        }, 720);
      } else {
        const timer = window.setTimeout(() => {
          togglePlayPause();
          lastTapRef.current.timer = null;
        }, 230);
        lastTapRef.current = { time: now, timer };
      }
    },
    [
      chantingMode,
      recitationMode,
      mantraQuickPopoverOpen,
      modeSettingsOpen,
      mobileLayerSheetOpen,
      rateMenuOpen,
      acousticOpen,
      wheelModalOpen,
      isBookmarked,
      onToggleBookmark,
      currentEntry.id,
      togglePlayPause,
    ]
  );

  // Active MV window of surrounding verses (supports live scrubbing / dragging like Apple Music MV!)
  const effectiveDisplayVerseIdx = mvPreviewVerseIdx !== null ? mvPreviewVerseIdx : focusVerseIdx;
  const isMvDragging = mvPreviewVerseIdx !== null;

  const rainbowRailPlan = useMemo(
    () =>
      hasChapters
        ? buildChapterRainbowRailPlan(
            stageChapters,
            stageEntry.verses.length,
            effectiveDisplayVerseIdx
          )
        : buildRainbowRailSlots(stageEntry.verses.length, effectiveDisplayVerseIdx),
    [hasChapters, stageChapters, stageEntry.verses.length, effectiveDisplayVerseIdx]
  );

  const activeDisplayChapterIdx = useMemo(
    () => (hasChapters ? findChapterIndexForVerse(stageChapters, effectiveDisplayVerseIdx) : -1),
    [hasChapters, stageChapters, effectiveDisplayVerseIdx]
  );
  const activeDisplayChapter =
    activeDisplayChapterIdx >= 0 ? stageChapters[activeDisplayChapterIdx] ?? null : null;
  const prevDisplayChapter =
    activeDisplayChapterIdx > 0 ? stageChapters[activeDisplayChapterIdx - 1] ?? null : null;
  const nextDisplayChapter =
    activeDisplayChapterIdx >= 0 && activeDisplayChapterIdx + 1 < stageChapters.length
      ? stageChapters[activeDisplayChapterIdx + 1] ?? null
      : null;

  const activeFlattenedMantraIdx = useMemo(
    () =>
      allSutraMantras.length > 0
        ? findActiveFlattenedMantraIndex(allSutraMantras, effectiveDisplayVerseIdx)
        : -1,
    [allSutraMantras, effectiveDisplayVerseIdx]
  );
  const activeFlattenedMantra =
    activeFlattenedMantraIdx >= 0 ? allSutraMantras[activeFlattenedMantraIdx] ?? null : null;

  const canReconstructCurrentHanMantra = Boolean(
    hasPureHanStageVerses &&
      stageEntry.verses.length > 0 &&
      (activeFlattenedMantra ||
        stageEntry.verses[effectiveDisplayVerseIdx]?.hanClauseKind === 'dharani' ||
        allSutraMantras.length > 0)
  );

  const openHanMantraReconstruction = useCallback(
    (
      explicitMantra?: {
        id?: string;
        title: string;
        startVerseIdx: number;
        endVerseIdx: number;
      } | null
    ) => {
      const nearestPrecedingMantra =
        allSutraMantras.length > 0
          ? [...allSutraMantras]
              .reverse()
              .find((m) => m.startVerseIdx <= effectiveDisplayVerseIdx) ?? allSutraMantras[0]
          : null;
      const target = explicitMantra ?? activeFlattenedMantra ?? nearestPrecedingMantra;
      const verses = stageEntry.verses;
      if (verses.length === 0) return;

      let startIdx = effectiveDisplayVerseIdx;
      let endIdx = effectiveDisplayVerseIdx;
      let mantraTitle: string | undefined;

      if (target) {
        startIdx = Math.max(0, Math.min(verses.length - 1, target.startVerseIdx));
        endIdx = Math.max(startIdx, Math.min(verses.length - 1, target.endVerseIdx));
        mantraTitle = target.title;
      } else {
        // Expand contiguous dharani clauses around focused verse
        while (startIdx > 0 && verses[startIdx - 1]?.hanClauseKind === 'dharani') startIdx--;
        while (endIdx + 1 < verses.length && verses[endIdx + 1]?.hanClauseKind === 'dharani') {
          endIdx++;
        }
      }

      const zhText = verses
        .slice(startIdx, endIdx + 1)
        .map((v) => (v.classicalTranslitZh || '').trim())
        .filter(Boolean)
        .join(' ');
      if (!zhText) return;

      // Gather +-12 surrounding prose verses for Layer 5 context semantic constraints
      const ctxStart = Math.max(0, startIdx - 12);
      const ctxEnd = Math.min(verses.length - 1, endIdx + 12);
      const surroundingParts: string[] = [];
      for (let i = ctxStart; i <= ctxEnd; i++) {
        if (i >= startIdx && i <= endIdx) continue;
        const txt = (verses[i]?.classicalTranslitZh || '').trim();
        if (txt) surroundingParts.push(txt);
      }

      // Pause Chinese voice so 48kHz Sanskrit preview plays cleanly without overlap
      hanSutraAudioEngine.stop();
      setMantraQuickPopoverOpen(false);
      setHanReconstructTarget({
        zhText,
        mantraTitle,
        surroundingProseZh: surroundingParts.join(' '),
        activeMantraId: target?.id,
      });
    },
    [activeFlattenedMantra, allSutraMantras, effectiveDisplayVerseIdx, stageEntry.verses]
  );

  const studioSutraMantras = useMemo(() => {
    if (!hanReconstructTarget || allSutraMantras.length <= 1 || stageEntry.verses.length === 0) {
      return undefined;
    }
    const verses = stageEntry.verses;
    return allSutraMantras.slice(0, 24).map((m) => {
      const s = Math.max(0, Math.min(verses.length - 1, m.startVerseIdx));
      const e = Math.max(s, Math.min(verses.length - 1, m.endVerseIdx));
      const zhText = verses
        .slice(s, e + 1)
        .map((v) => (v.classicalTranslitZh || '').trim())
        .filter(Boolean)
        .join(' ');
      const ctxS = Math.max(0, s - 10);
      const ctxE = Math.min(verses.length - 1, e + 10);
      const prose: string[] = [];
      for (let i = ctxS; i <= ctxE; i++) {
        if (i >= s && i <= e) continue;
        const t = (verses[i]?.classicalTranslitZh || '').trim();
        if (t) prose.push(t);
      }
      return {
        id: m.id,
        ordinalLabel: m.ordinalLabel,
        title: m.title,
        zhText,
        surroundingProseZh: prose.join(' '),
      };
    });
  }, [hanReconstructTarget, allSutraMantras, stageEntry.verses]);

  const resolvedScrollChapterIdx = hasChapters
    ? viewedScrollChapterIdx !== null &&
      viewedScrollChapterIdx >= 0 &&
      viewedScrollChapterIdx < stageChapters.length
      ? viewedScrollChapterIdx
      : Math.max(0, activeDisplayChapterIdx)
    : -1;
  const scrollChapter =
    resolvedScrollChapterIdx >= 0 ? stageChapters[resolvedScrollChapterIdx] ?? null : null;
  const scrollChapterSubs =
    scrollChapter?.subSections && scrollChapter.subSections.length > 1
      ? scrollChapter.subSections
      : null;
  const resolvedScrollSubIdx = useMemo(() => {
    if (!scrollChapter || !scrollChapterSubs) return -1;
    if (viewedScrollSubSectionIdx !== null) {
      if (viewedScrollSubSectionIdx === -1) return -1;
      return Math.max(0, Math.min(scrollChapterSubs.length - 1, viewedScrollSubSectionIdx));
    }
    // For multi-fascicle chapters exceeding 1,800 verses (e.g.《华严经》入法界品 21卷 21,192句),
    // default cleanly to the active fascicle so rendering stays instant (<16ms) with 1-tap fascicle pills
    if (scrollChapter.verseCount > 1800) {
      if (resolvedScrollChapterIdx === activeDisplayChapterIdx) {
        const activeSub = findSubSectionIndexForVerse(scrollChapter, effectiveDisplayVerseIdx);
        return activeSub >= 0 ? activeSub : 0;
      }
      return 0;
    }
    return -1;
  }, [
    scrollChapter,
    scrollChapterSubs,
    viewedScrollSubSectionIdx,
    resolvedScrollChapterIdx,
    activeDisplayChapterIdx,
    effectiveDisplayVerseIdx,
  ]);

  const scrollSlice = useMemo(() => {
    const totalAll = stageEntry.verses.length;
    if (totalAll === 0) {
      return {
        startIdx: 0,
        endIdx: -1,
        totalInScope: 0,
        visibleFlowCount: 0,
        subSection: null,
        summaryTitleOverride: undefined as string | undefined,
        embeddedMantras: undefined as readonly SutraChapterMantra[] | undefined,
        mantraAnnotationByGlobalIdx: new Map<
          number,
          { ordinalLabel: string; title: string; shortTitle: string; isStart: boolean }
        >(),
        flowEntry: stageEntry,
        scopeVerses: stageEntry.verses,
      };
    }

    let startIdx = 0;
    let endIdx = totalAll - 1;
    let subSection: NonNullable<SutraChapter['subSections']>[number] | null = null;
    let summaryTitleOverride: string | undefined;

    if (scrollChapter) {
      if (scrollChapterSubs && resolvedScrollSubIdx >= 0 && scrollChapterSubs[resolvedScrollSubIdx]) {
        subSection = scrollChapterSubs[resolvedScrollSubIdx];
        startIdx = subSection.startVerseIdx;
        endIdx = subSection.endVerseIdx;
        summaryTitleOverride = `${scrollChapter.ordinalLabel} · ${subSection.label}（第 ${startIdx + 1}–${endIdx + 1} 句 · 共 ${subSection.verseCount} 句）`;
      } else {
        startIdx = scrollChapter.startVerseIdx;
        endIdx = scrollChapter.endVerseIdx;
        const juanSuffix = scrollChapter.juanRangeLabel ? ` · ${scrollChapter.juanRangeLabel}` : '';
        const cleanChapterTitle = stripRedundantChapterOrdinalPrefix(
          scrollChapter.title,
          scrollChapter.ordinalLabel
        );
        summaryTitleOverride = `${scrollChapter.ordinalLabel} · ${cleanChapterTitle}${juanSuffix}（第 ${startIdx + 1}–${endIdx + 1} 句 · 共 ${scrollChapter.verseCount} 句）`;
      }
    }

    const totalInScope = Math.max(0, endIdx - startIdx + 1);
    const scopeVerses =
      startIdx === 0 && endIdx === totalAll - 1
        ? stageEntry.verses
        : stageEntry.verses.slice(startIdx, endIdx + 1);

    // Keep 连诵流 silky smooth even on huge single chapters while ensuring active verse is always visible
    const activeRelIdx =
      focusVerseIdx >= startIdx && focusVerseIdx <= endIdx ? focusVerseIdx - startIdx : -1;
    const minNeededForActive = activeRelIdx >= 0 ? activeRelIdx + 120 : 0;
    const effectiveFlowCap = Math.max(drawerFlowLimit, minNeededForActive);
    const visibleFlowCount = Math.min(totalInScope, effectiveFlowCap);
    const flowVerses =
      visibleFlowCount >= scopeVerses.length ? scopeVerses : scopeVerses.slice(0, visibleFlowCount);
    const flowEntry =
      flowVerses === stageEntry.verses ? stageEntry : { ...stageEntry, verses: flowVerses };

    // Collect embedded mantras falling within the active chapter/sub-section scope for inline annotation
    const rawChapterMantras = scrollChapter?.mantras;
    const embeddedMantras =
      rawChapterMantras && rawChapterMantras.length > 0
        ? rawChapterMantras.filter((m) => m.endVerseIdx >= startIdx && m.startVerseIdx <= endIdx)
        : undefined;

    const mantraAnnotationByGlobalIdx = new Map<
      number,
      { ordinalLabel: string; title: string; shortTitle: string; isStart: boolean }
    >();
    if (embeddedMantras && embeddedMantras.length > 0) {
      for (const m of embeddedMantras) {
        for (let vIdx = m.startVerseIdx; vIdx <= m.endVerseIdx; vIdx++) {
          if (!mantraAnnotationByGlobalIdx.has(vIdx)) {
            mantraAnnotationByGlobalIdx.set(vIdx, {
              ordinalLabel: m.ordinalLabel,
              title: m.title,
              shortTitle: m.shortTitle,
              isStart: vIdx === m.startVerseIdx,
            });
          }
        }
      }
    }

    return {
      startIdx,
      endIdx,
      totalInScope,
      visibleFlowCount,
      subSection,
      summaryTitleOverride,
      embeddedMantras: embeddedMantras && embeddedMantras.length > 0 ? embeddedMantras : undefined,
      mantraAnnotationByGlobalIdx,
      flowEntry,
      scopeVerses,
    };
  }, [
    stageEntry,
    scrollChapter,
    scrollChapterSubs,
    resolvedScrollSubIdx,
    focusVerseIdx,
    drawerFlowLimit,
  ]);

  const mvVerseWindow = useMemo(() => {
    const total = stageEntry.verses.length;
    if (total === 0) return [];
    const safeCenter = Math.max(0, Math.min(total - 1, effectiveDisplayVerseIdx));
    const start = Math.max(0, safeCenter - 2);
    const end = Math.min(total - 1, safeCenter + 3);
    const list: Array<{
      verse: DharaniVerse;
      idx: number;
      distance: number;
      display: ReturnType<typeof resolveTheaterVerseDisplay>;
    }> = [];
    for (let i = start; i <= end; i++) {
      const v = stageEntry.verses[i];
      if (!v) continue;
      list.push({
        verse: v,
        idx: i,
        distance: i - safeCenter,
        display: resolveTheaterVerseDisplay(v, false),
      });
    }
    return list;
  }, [stageEntry.verses, effectiveDisplayVerseIdx]);

  const parallelWindowPresence = useMemo(
    () => resolveParallelWindowLayerPresence(mvVerseWindow.map((item) => item.display)),
    [mvVerseWindow]
  );

  const visibleStackedLayerDefs = useMemo(() => {
    const byId = new Map(THEATER_SCRIPT_LAYER_DEFS.map((def) => [def.id, def]));
    const ordered: Array<(typeof THEATER_SCRIPT_LAYER_DEFS)[number]> = [];
    const seen = new Set<TheaterScriptLayerId>();
    for (const id of activeLayerOrder) {
      const def = byId.get(id);
      if (def && parallelWindowPresence[def.id] && !seen.has(def.id)) {
        seen.add(def.id);
        ordered.push(def);
      }
    }
    for (const def of THEATER_SCRIPT_LAYER_DEFS) {
      if (parallelWindowPresence[def.id] && !seen.has(def.id)) {
        seen.add(def.id);
        ordered.push(def);
      }
    }
    return ordered.map((def) => {
      if (!isPureTibetanNoSanskrit) return def;
      if (def.id === 'tibetan') return { ...def, label: '藏文' };
      if (def.id === 'siddham') return { ...def, label: '悉昙' };
      if (def.id === 'phonetic') return { ...def, label: '拼读' };
      if (def.id === 'iast') return { ...def, label: '罗马音' };
      if (def.id === 'devanagari') return { ...def, label: '威利' };
      return def;
    });
  }, [activeLayerOrder, parallelWindowPresence, isPureTibetanNoSanskrit]);

  const handleReorderStageLayer = useCallback(
    (fromId: TheaterScriptLayerId, toVisibleIndex: number) => {
      const visibleIds = visibleStackedLayerDefs.map((d) => d.id);
      const fromVisibleIdx = visibleIds.indexOf(fromId);
      if (fromVisibleIdx === -1) return;
      const clampedTo = Math.max(0, Math.min(visibleIds.length - 1, toVisibleIndex));
      if (fromVisibleIdx === clampedTo) return;
      const nextVisible = [...visibleIds];
      const [moved] = nextVisible.splice(fromVisibleIdx, 1);
      nextVisible.splice(clampedTo, 0, moved);

      const updateOrder = (prev: TheaterScriptLayerId[]) => {
        const visibleSet = new Set(nextVisible);
        const hiddenTail = prev.filter((id) => !visibleSet.has(id));
        return [...nextVisible, ...hiddenTail];
      };
      if (isTibetanPrimaryEntry) {
        setTibetanLayerOrder(updateOrder);
      } else {
        setSanskritLayerOrder(updateOrder);
      }

      // Auto-enable a layer when dragged directly to #1 primary position
      if (clampedTo === 0) {
        const targetDef = THEATER_SCRIPT_LAYER_DEFS.find((d) => d.id === fromId);
        if (targetDef) {
          if (fromId === 'classical') setUserToggledClassicalZh(true);
          setStageLayers((prev) =>
            prev[targetDef.key] ? prev : { ...prev, [targetDef.key]: true }
          );
        }
      }
    },
    [visibleStackedLayerDefs, isTibetanPrimaryEntry]
  );

  // When an entry only possesses ONE script layer (e.g. pure Classical Chinese CBETA / Koryo sutra
  // or pure single-language source text), hide all layer switches and always keep that sole layer ON
  // so it displays cleanly centered just like turning off all other switches in Sanskrit theater!
  const isSingleLayerCard = visibleStackedLayerDefs.length <= 1;

  const effectiveStageLayers = useMemo<TheaterStageLayerFlags>(() => {
    if (visibleStackedLayerDefs.length === 1) {
      const onlyKey = visibleStackedLayerDefs[0].key;
      if (!stageLayers[onlyKey]) {
        return { ...stageLayers, [onlyKey]: true };
      }
    } else if (
      !userToggledClassicalZh &&
      !hasExplicitClassicalLayerProp &&
      !stageLayers.showClassicalZh &&
      parallelWindowPresence.classical
    ) {
      const anyEnabledVisible = visibleStackedLayerDefs.some((def) => stageLayers[def.key]);
      if (!anyEnabledVisible) {
        return { ...stageLayers, showClassicalZh: true };
      }
    }
    return stageLayers;
  }, [
    visibleStackedLayerDefs,
    stageLayers,
    userToggledClassicalZh,
    hasExplicitClassicalLayerProp,
    parallelWindowPresence.classical,
  ]);

  stageLayersRef.current = effectiveStageLayers;

  useEffect(() => {
    chantingControllerRef.current?.updateVisibleSources({
      iast: Boolean(
        effectiveStageLayers.showIast ||
          effectiveStageLayers.showSiddham ||
          effectiveStageLayers.showTibetan
      ),
      phonetic: Boolean(effectiveStageLayers.showModernPhoneticZh),
      classical: Boolean(effectiveStageLayers.showClassicalZh),
    });
  }, [
    effectiveStageLayers.showIast,
    effectiveStageLayers.showSiddham,
    effectiveStageLayers.showTibetan,
    effectiveStageLayers.showModernPhoneticZh,
    effectiveStageLayers.showClassicalZh,
  ]);

  const parallelColumnsLayout = useMemo(() => {
    const raw = buildTheaterParallelColumnsLayout(effectiveStageLayers, parallelWindowPresence, {
      allowInlineIastRuby: !recitationMode,
      preferredOrder: activeLayerOrder,
    });
    if (!isPureTibetanNoSanskrit) return raw;
    const relabel = (col: (typeof raw.columns)[number]) => {
      if (col.id === 'tibetan') return { ...col, label: '藏文' };
      if (col.id === 'siddham') return { ...col, label: '悉昙' };
      if (col.id === 'phonetic') return { ...col, label: '拼读' };
      if (col.id === 'iast') return { ...col, label: '罗马音' };
      if (col.id === 'devanagari') return { ...col, label: '威利' };
      return col;
    };
    return {
      ...raw,
      columns: raw.columns.map(relabel),
      availableColumns: raw.availableColumns.map(relabel),
      expandedColumns: raw.expandedColumns.map(relabel),
      collapsedColumns: raw.collapsedColumns.map(relabel),
      rubyMergedColumn: raw.rubyMergedColumn ? relabel(raw.rubyMergedColumn) : null,
    };
  }, [
    effectiveStageLayers,
    parallelWindowPresence,
    recitationMode,
    activeLayerOrder,
    isPureTibetanNoSanskrit,
  ]);

  // Semantic single-line phrase window: splits long prose sūtra sentences strictly by
  // Buddhist Sanskrit phrasing (independent of viewport width or active column count)
  // so every focal line & ghost row renders cleanly on ONE horizontal line.
  const effectiveDisplaySegmentIdx =
    mvPreviewSegmentIdx !== null ? mvPreviewSegmentIdx : focusSegmentIdx;

  const semanticStageWindow = useMemo(
    () =>
      buildSemanticStageWindow({
        verses: stageEntry.verses,
        focusVerseIdx: effectiveDisplayVerseIdx,
        focusSegmentIdx: effectiveDisplaySegmentIdx,
        layers: effectiveStageLayers,
        prevCount: 2,
        nextCount: chantingMode ? 12 : !isParallelDesktop ? 5 : 3,
      }),
    [
      stageEntry.verses,
      effectiveDisplayVerseIdx,
      effectiveDisplaySegmentIdx,
      effectiveStageLayers,
      chantingMode,
      isParallelDesktop,
    ]
  );

  const recitationStageWindow = useMemo(() => {
    if (!recitationMode) return null;
    return buildRecitationStageWindow({
      verses: stageEntry.verses,
      focusVerseIdx: effectiveDisplayVerseIdx,
      focusSegmentIdx: effectiveDisplaySegmentIdx,
      layers: effectiveStageLayers,
      unitsPerLine: recitationSettings.unitsPerLine,
      useOriginalVerses: recitationSettings.useOriginalVerses,
      prevCount: 2,
    });
  }, [
    recitationMode,
    stageEntry.verses,
    effectiveDisplayVerseIdx,
    effectiveDisplaySegmentIdx,
    effectiveStageLayers,
    recitationSettings.unitsPerLine,
    recitationSettings.useOriginalVerses,
  ]);

  const activeStageItems = recitationStageWindow
    ? recitationStageWindow.items
    : semanticStageWindow.items;
  const focalSegments = recitationStageWindow
    ? recitationStageWindow.focalSegments
    : semanticStageWindow.focalSegments;
  const focalSegmentCount = Math.max(1, focalSegments.length);
  const clampedDisplaySegmentIdx = recitationStageWindow
    ? recitationStageWindow.clampedSegmentIdx
    : semanticStageWindow.clampedSegmentIdx;

  focalSegmentsRef.current = focalSegments;

  const activeRecitationLayers = useMemo<TheaterScriptLayerId[]>(() => {
    if (isParallelDesktop) {
      return parallelColumnsLayout.expandedColumns.map((c) => c.id);
    }
    return visibleStackedLayerDefs
      .filter((def) => effectiveStageLayers[def.key])
      .map((def) => def.id);
  }, [isParallelDesktop, parallelColumnsLayout.expandedColumns, visibleStackedLayerDefs, effectiveStageLayers]);

  const activeRecitationLayersKey = activeRecitationLayers.join(',');

  // ============================================================================
  // Live Voice-Tracked Chanting Mode ("念诵模式") State & Controller Orchestration
  // ============================================================================
  const activeChantingFocalItem = useMemo(
    () => (chantingMode ? activeStageItems.find((it) => it.distance === 0) || null : null),
    [chantingMode, activeStageItems]
  );

  const activeChantingTarget = useMemo(() => {
    void hanUnihanReady;
    return chantingMode && activeChantingFocalItem
      ? buildChantingLineTarget(activeChantingFocalItem.segment)
      : null;
  }, [chantingMode, activeChantingFocalItem, hanUnihanReady]);

  const effectiveChantingProgress = useMemo<ChantingLineProgressState>(() => {
    if (chantingMode && chantingLineCompleteFlash && activeChantingTarget) {
      return {
        ...buildProgressFromCount(activeChantingTarget, activeChantingTarget.units.length, {
          confirmedCount: activeChantingTarget.units.length,
          activeSyllableFill: 1,
        }),
        lineCompleted: true,
      };
    }
    if (
      chantingMode &&
      typeof initialChantingCompletedCount === 'number' &&
      initialChantingCompletedCount > 0 &&
      chantingPhase === 'idle' &&
      chantingLineProgress.completedCount === 0 &&
      activeChantingTarget
    ) {
      return buildProgressFromCount(activeChantingTarget, initialChantingCompletedCount);
    }
    if (
      chantingMode &&
      activeChantingTarget &&
      chantingLineProgress.segmentKey &&
      chantingLineProgress.segmentKey !== activeChantingTarget.segmentKey
    ) {
      return createInitialLineProgress(activeChantingTarget.segmentKey);
    }
    return chantingLineProgress;
  }, [
    chantingMode,
    chantingLineCompleteFlash,
    initialChantingCompletedCount,
    chantingPhase,
    chantingLineProgress,
    activeChantingTarget,
  ]);

  const chantingPrevGhostItem = useMemo(
    () => (chantingMode ? activeStageItems.find((it) => it.distance === -1) || null : null),
    [chantingMode, activeStageItems]
  );

  const chantingNextGhostItem = useMemo(
    () => (chantingMode ? activeStageItems.find((it) => it.distance === 1) || null : null),
    [chantingMode, activeStageItems]
  );

  const upcomingChantingItems = useMemo(
    () =>
      chantingMode
        ? activeStageItems
            .filter((it) => it.distance >= 0)
            .sort((a, b) => a.distance - b.distance)
            .slice(0, 12)
        : [],
    [chantingMode, activeStageItems]
  );

  const upcomingChantingTargets = useMemo(() => {
    void hanUnihanReady;
    return upcomingChantingItems.map((it) => buildChantingLineTarget(it.segment));
  }, [upcomingChantingItems, hanUnihanReady]);

  const canonicalActiveChantSlot = useMemo<0 | 1>(() => {
    if (!chantingMode || !activeChantingFocalItem) return 0;
    const seg = activeChantingFocalItem.segment;
    const globalIdx = resolveGlobalSemanticSegmentIndex(
      stageEntry.verses,
      seg.verseIdx,
      seg.segmentIdx
    );
    return (globalIdx & 1) as 0 | 1;
  }, [chantingMode, activeChantingFocalItem, stageEntry.verses]);

  useLayoutEffect(() => {
    if (!chantingMode || !activeChantingFocalItem) {
      chantingAnchorEntryIdRef.current = '';
      setChantingPairAnchor((prev) => (prev !== null ? null : prev));
      return;
    }
    const entryChanged = chantingAnchorEntryIdRef.current !== currentEntry.id;
    if (entryChanged) {
      chantingAnchorEntryIdRef.current = currentEntry.id;
    }
    const curKey = activeChantingFocalItem.segment.key;
    const nextKey = chantingNextGhostItem?.segment.key ?? null;
    setChantingPairAnchor((prev) =>
      resolveNextPingPongAnchor(entryChanged ? null : prev, {
        activeSegKey: curKey,
        nextSegKey: nextKey,
        preferredSlot: canonicalActiveChantSlot,
      })
    );
  }, [
    chantingMode,
    currentEntry.id,
    activeChantingFocalItem,
    chantingNextGhostItem,
    canonicalActiveChantSlot,
  ]);

  const chantingWheelCanvasRef = useRef<HTMLCanvasElement | null>(null);
  useEffect(() => {
    if (!chantingMode || typeof document === 'undefined') {
      chantingWheelCanvasRef.current = null;
      return;
    }
    let cancelled = false;
    const renderOffscreenWheel = () => {
      if (cancelled) return;
      const canvas = document.createElement('canvas');
      const dim = 640;
      canvas.width = dim;
      canvas.height = dim;
      const ctx = canvas.getContext('2d');
      if (!ctx) return;
      const model = buildFullMantraWheelModel(stageEntry, wheelContentSelection);
      renderMantraWheelToCanvas(ctx, model, dim, 'stage');
      chantingWheelCanvasRef.current = canvas;
    };
    renderOffscreenWheel();
    void ensureWheelFontsLoaded().then(() => {
      if (!cancelled) renderOffscreenWheel();
    });
    return () => {
      cancelled = true;
    };
  }, [chantingMode, stageEntry, wheelContentSelection]);

  const buildCurrentChantingVideoSnapshot = useCallback(
    (completedCountOverride?: number): ChantingVideoFrameSnapshot => {
      const prevMap: Partial<Record<TheaterScriptLayerId, string>> = {};
      const nextMap: Partial<Record<TheaterScriptLayerId, string>> = {};
      for (const l of activeRecitationLayers) {
        if (chantingPrevGhostItem) {
          prevMap[l] = getLayerDisplayText(chantingPrevGhostItem.segment.display, l);
        }
        if (chantingNextGhostItem) {
          nextMap[l] = getLayerDisplayText(chantingNextGhostItem.segment.display, l);
        }
      }
      return {
        dharaniTitle: displayTitle.shortTitle,
        sourceBadge: `@${dbMeta.shortLabelZh} · ${currentEntry.taishoNo}`,
        theme,
        colorTheme: chantingSettings.colorTheme,
        activeLayers: activeRecitationLayers,
        verseNumber: effectiveDisplayVerseIdx + 1,
        totalVerses: Math.max(1, stageEntry.verses.length),
        segmentIdx: clampedDisplaySegmentIdx,
        segmentCount: focalSegmentCount,
        lineTarget: activeChantingTarget,
        completedCount: completedCountOverride ?? effectiveChantingProgress.completedCount,
        activeSyllableFill: effectiveChantingProgress.activeSyllableFill,
        prevLinesByLayer: prevMap,
        nextLinesByLayer: nextMap,
        recognizedSnippet: '',
        meterLevel: 0,
        waveformBars: [],
        elapsedSec: 0,
        mantraWheelCanvas: chantingWheelCanvasRef.current,
      };
    },
    [
      activeRecitationLayers,
      chantingPrevGhostItem,
      chantingNextGhostItem,
      displayTitle.shortTitle,
      dbMeta.shortLabelZh,
      currentEntry.taishoNo,
      stageEntry.verses.length,
      theme,
      chantingSettings.colorTheme,
      effectiveDisplayVerseIdx,
      clampedDisplaySegmentIdx,
      focalSegmentCount,
      activeChantingTarget,
      effectiveChantingProgress.completedCount,
      effectiveChantingProgress.activeSyllableFill,
    ]
  );

  const handleUpdateChantingSettings = useCallback((patch: Partial<ChantingSettings>) => {
    setChantingSettings((prev) => {
      const next: ChantingSettings = { ...prev, ...patch };
      saveChantingSettings(next);
      if (patch.recognitionMode) {
        setActiveChantingRecognitionMode(patch.recognitionMode);
        setPhoneModelStatus(getPhoneRecognizerStatus());
        chantingControllerRef.current?.updateRecognitionMode(patch.recognitionMode);
      }
      if (patch.sensitivity) {
        chantingControllerRef.current?.updateSensitivity(patch.sensitivity);
      }
      if (patch.engine) {
        chantingControllerRef.current?.updateEnginePreference(patch.engine);
      }
      if (patch.pronunciationStandard) {
        chantingControllerRef.current?.updatePronunciationStandard(patch.pronunciationStandard);
      }
      if (patch.practiceMode) {
        chantingControllerRef.current?.updatePracticeMode(patch.practiceMode);
      }
      if (patch.noiseDefense) {
        chantingControllerRef.current?.updateNoiseDefense(patch.noiseDefense);
      }
      return next;
    });
  }, []);

  const showChantingCollectionSwitchNotice = useCallback((message: string) => {
    if (chantingCollectionSwitchNoticeTimerRef.current !== null) {
      window.clearTimeout(chantingCollectionSwitchNoticeTimerRef.current);
      chantingCollectionSwitchNoticeTimerRef.current = null;
    }
    setChantingCollectionSwitchNotice(message);
    chantingCollectionSwitchNoticeTimerRef.current = window.setTimeout(() => {
      chantingCollectionSwitchNoticeTimerRef.current = null;
      setChantingCollectionSwitchNotice(null);
    }, 3400);
  }, []);

  /**
   * Manual-only Export handler: ONLY invoked when the user explicitly clicks the Export button.
   * Finalizes any pending capture, opens ChantingExportModal, and begins on-device video export.
   */
  const handleFinishAndExportChanting = useCallback(
    async (explicitFullCompletion?: boolean) => {
      if (isFinalizingChantExport) return;
      if (chantingAutoAdvanceTimerRef.current !== null) {
        window.clearTimeout(chantingAutoAdvanceTimerRef.current);
        chantingAutoAdvanceTimerRef.current = null;
      }
      const ctrl = chantingControllerRef.current;
      if (!ctrl) {
        if (completedChantRecording) {
          setChantingExportModalOpen(true);
        }
        return;
      }
      const resolvedFullCompletion =
        explicitFullCompletion ??
        (chantingCompletedNaturallyRef.current || chantingPhaseRef.current === 'completed');
      setIsFinalizingChantExport(true);
      try {
        const finalized = await ctrl.finishAndFinalize();
        chantingControllerRef.current = null;
        setHasPendingChantRecording(false);
        setChantingPhase('completed');
        setChantingLineCompleteFlash(false);
        setCompletedChantRecording((prev) => {
          if (prev?.recording.video?.url) {
            try {
              URL.revokeObjectURL(prev.recording.video.url);
            } catch {
              // ignore
            }
          }
          return { recording: finalized, isFullCompletion: resolvedFullCompletion };
        });
        setChantingExportModalOpen(true);
      } finally {
        setIsFinalizingChantExport(false);
      }
    },
    [isFinalizingChantExport, completedChantRecording]
  );

  /**
   * Natural end-of-mantra completion handler:
   * - NEVER automatically opens the export modal or starts video encoding.
   * - If auto-advance ("连播") is enabled AND current entry is inside a sutra collection ("合集")
   *   with a remaining chantable episode, seamlessly switches to the next episode to continue reciting.
   * - Otherwise stops mic capture cleanly and waits for the user to manually export or restart.
   */
  const handleChantingMantraCompleted = useCallback(async () => {
    if (chantingAutoAdvanceTimerRef.current !== null) {
      window.clearTimeout(chantingAutoAdvanceTimerRef.current);
      chantingAutoAdvanceTimerRef.current = null;
    }
    const action = resolveChantingCompletionAction({
      autoAdvance,
      currentSutraCollection,
      currentEntryId: currentEntry.id,
    });

    if (action.kind === 'advance-collection') {
      const wasListening =
        chantingPhaseRef.current === 'listening' && Boolean(chantingControllerRef.current);
      chantingPendingCollectionAdvanceRef.current = {
        targetEntryId: action.nextEpisode.id,
        collectionTitleZh: action.collectionTitleZh,
        nextEpisodeIndex: action.nextEpisodeIndex,
        totalCount: action.totalCount,
        continueListening: wasListening,
      };
      if (wasListening) {
        chantingControllerRef.current?.prepareEntryTransition();
      }
      if (!isPlayingCurrentCollection) {
        setFullscreenFeedIds(action.collectionEpisodes.map((e) => e.id));
      }
      if (
        !action.nextEpisode.id.startsWith('canon-scripture-') &&
        !isEntryHydrated(action.nextEpisode.id)
      ) {
        void ensureEntryHydrated(action.nextEpisode.id);
      }
      const nextShortTitle = extractReaderDisplayTitle(action.nextEpisode.titleZh).shortTitle;
      showChantingCollectionSwitchNotice(
        `已自动切换合集第 ${action.nextEpisodeIndex + 1}/${action.totalCount} 集 · ${nextShortTitle}`
      );
      transitionToEntry(action.nextEpisode, 'up', true, { autoplayMode: 'none' });
      return;
    }

    // Complete quietly WITHOUT opening the export modal or starting video encoding.
    chantingCompletedNaturallyRef.current = true;
    chantingSeekedAfterCompleteRef.current = false;
    setChantingLineCompleteFlash(false);
    const ctrl = chantingControllerRef.current;
    if (ctrl) {
      await ctrl.completeCapture();
      setHasPendingChantRecording(ctrl.hasCapturedRecording());
    }
    setChantingPhase('completed');
  }, [
    autoAdvance,
    currentSutraCollection,
    currentEntry.id,
    isPlayingCurrentCollection,
    showChantingCollectionSwitchNotice,
    transitionToEntry,
  ]);

  const chantingAdvanceContextRef = useRef<{
    focusVerseIdx: number;
    clampedSegmentIdx: number;
    focalSegmentCount: number;
    totalVerses: number;
    upcomingItems: typeof upcomingChantingItems;
    onMantraCompleted: () => Promise<void>;
  }>({
    focusVerseIdx: 0,
    clampedSegmentIdx: 0,
    focalSegmentCount: 1,
    totalVerses: 1,
    upcomingItems: [],
    onMantraCompleted: handleChantingMantraCompleted,
  });
  chantingAdvanceContextRef.current = {
    focusVerseIdx,
    clampedSegmentIdx: clampedDisplaySegmentIdx,
    focalSegmentCount,
    totalVerses: stageEntry.verses.length,
    upcomingItems: upcomingChantingItems,
    onMantraCompleted: handleChantingMantraCompleted,
  };

  const triggerChantingLineAutoAdvance = useCallback(
    (
      carryoverTranscript: string,
      advanceSteps = 1,
      instantAdvance = false,
      nextTargetLocation: ChantingTargetLocation | null = null
    ) => {
      const hadPendingFlash = chantingAutoAdvanceTimerRef.current !== null;
      if (hadPendingFlash) {
        window.clearTimeout(chantingAutoAdvanceTimerRef.current!);
        chantingAutoAdvanceTimerRef.current = null;
      }

      const executeAdvance = () => {
        const ctx = chantingAdvanceContextRef.current;
        if (nextTargetLocation) {
          chantingAutoAdvanceTargetKeyRef.current = nextTargetLocation.segmentKey;
          chantingPendingCarryoverRef.current = carryoverTranscript;
          if (nextTargetLocation.verseIdx !== ctx.focusVerseIdx) {
            pendingSegmentTargetRef.current = nextTargetLocation.segmentIdx;
            setFocusVerseIdx(nextTargetLocation.verseIdx);
            setFocusSegmentIdx(nextTargetLocation.segmentIdx);
          } else {
            setFocusSegmentIdx(nextTargetLocation.segmentIdx);
          }
          return;
        }
        const safeSteps = Math.max(1, advanceSteps);
        if (ctx.upcomingItems.length > safeSteps) {
          const dest = ctx.upcomingItems[safeSteps].segment;
          chantingAutoAdvanceTargetKeyRef.current = dest.key;
          chantingPendingCarryoverRef.current = carryoverTranscript;
          if (dest.verseIdx !== ctx.focusVerseIdx) {
            pendingSegmentTargetRef.current = dest.segmentIdx;
            setFocusVerseIdx(dest.verseIdx);
            setFocusSegmentIdx(dest.segmentIdx);
          } else {
            setFocusSegmentIdx(dest.segmentIdx);
          }
        } else if (safeSteps === 1 && ctx.clampedSegmentIdx + 1 < ctx.focalSegmentCount) {
          chantingAutoAdvanceTargetKeyRef.current = null;
          chantingPendingCarryoverRef.current = carryoverTranscript;
          setFocusSegmentIdx(ctx.clampedSegmentIdx + 1);
        } else if (safeSteps === 1 && ctx.focusVerseIdx + 1 < ctx.totalVerses) {
          chantingAutoAdvanceTargetKeyRef.current = null;
          chantingPendingCarryoverRef.current = carryoverTranscript;
          pendingSegmentTargetRef.current = 0;
          setFocusVerseIdx(ctx.focusVerseIdx + 1);
          setFocusSegmentIdx(0);
        } else {
          // User finished the final sentence: NEVER auto-export; either advance collection or stop quietly.
          chantingAutoAdvanceTargetKeyRef.current = null;
          void ctx.onMantraCompleted();
        }
      };

      if (instantAdvance || hadPendingFlash) {
        // 0ms instant zero-deadtime advance during rapid/continuous chanting!
        setChantingLineCompleteFlash(false);
        executeAdvance();
        return;
      }

      setChantingLineCompleteFlash(true);
      chantingAutoAdvanceTimerRef.current = window.setTimeout(() => {
        chantingAutoAdvanceTimerRef.current = null;
        setChantingLineCompleteFlash(false);
        executeAdvance();
      }, 90);
    },
    []
  );

  const handleRetryPhoneModel = useCallback(() => {
    setChantingError(null);
    retryPhoneRecognizer();
    setPhoneModelStatus(getPhoneRecognizerStatus());
  }, []);

  const handleChantingStartOrPause = useCallback(async () => {
    if (!chantingMode) return;
    if (chantingPhaseRef.current === 'listening') {
      chantingControllerRef.current?.pause();
      setChantingPhase('paused');
      return;
    }
    if (chantingPhaseRef.current === 'paused' && chantingControllerRef.current) {
      chantingControllerRef.current.resume();
      setChantingPhase('listening');
      return;
    }

    const effectiveRecognitionMode =
      chantingSettings.recognitionMode === 'model' ? 'model' : 'programmatic';
    setActiveChantingRecognitionMode(effectiveRecognitionMode);
    const modelSt = getPhoneRecognizerStatus();
    if (effectiveRecognitionMode === 'model' && modelSt.state === 'error') {
      handleRetryPhoneModel();
      return;
    }
    if (effectiveRecognitionMode === 'model' && modelSt.state !== 'ready') {
      ensurePhoneRecognizer();
      setPhoneModelStatus(getPhoneRecognizerStatus());
      return;
    }

    // Ensure full 44,692-char Unihan pinyin table is hydrated before compiling chanting targets
    // so rare ancient Han glyphs resolve on the very first pass without needing a restart.
    let unihanJustHydrated = false;
    if (!isUnihanPinyinLoaded()) {
      try {
        await ensureUnihanPinyinLoaded();
        unihanJustHydrated = true;
        setHanUnihanReady(true);
      } catch {
        // Non-fatal: sync Buddhist lexicon & CJK_PHONETIC_GROUPS still cover 44,355+ chars
      }
    }

    const restartingFromCompletedEnd =
      chantingPhaseRef.current === 'completed' &&
      !chantingSeekedAfterCompleteRef.current &&
      stageEntry.verses.length > 0;

    let startTarget =
      unihanJustHydrated && activeChantingFocalItem
        ? buildChantingLineTarget(activeChantingFocalItem.segment)
        : activeChantingTarget;
    let startUpcomingTargets =
      unihanJustHydrated && upcomingChantingItems.length > 0
        ? upcomingChantingItems.map((it) => buildChantingLineTarget(it.segment))
        : upcomingChantingTargets;
    let startInitialFrame = buildCurrentChantingVideoSnapshot(0);
    if (restartingFromCompletedEnd) {
      chantingAutoAdvanceTargetKeyRef.current = null;
      pendingSegmentTargetRef.current = 0;
      setFocusVerseIdx(0);
      setFocusSegmentIdx(0);
      const freshWin = buildSemanticStageWindow({
        verses: stageEntry.verses,
        focusVerseIdx: 0,
        focusSegmentIdx: 0,
        layers: effectiveStageLayers,
        prevCount: 2,
        nextCount: 12,
      });
      const freshUpcomingItems = freshWin.items
        .filter((it) => it.distance >= 0)
        .sort((a, b) => a.distance - b.distance)
        .slice(0, 12);
      const freshFocalItem = freshWin.items.find((it) => it.distance === 0) || null;
      const freshNextItem = freshWin.items.find((it) => it.distance === 1) || null;
      startTarget = freshFocalItem ? buildChantingLineTarget(freshFocalItem.segment) : null;
      startUpcomingTargets = freshUpcomingItems.map((it) => buildChantingLineTarget(it.segment));
      const freshNextMap: Partial<Record<TheaterScriptLayerId, string>> = {};
      for (const l of activeRecitationLayers) {
        if (freshNextItem) {
          freshNextMap[l] = getLayerDisplayText(freshNextItem.segment.display, l);
        }
      }
      startInitialFrame = {
        ...startInitialFrame,
        verseNumber: 1,
        segmentIdx: 0,
        segmentCount: Math.max(1, freshWin.focalSegments.length),
        lineTarget: startTarget,
        completedCount: 0,
        prevLinesByLayer: {},
        nextLinesByLayer: freshNextMap,
      };
    }

    stopPlaybackManually();
    chantingControllerRef.current?.dispose();
    chantingControllerRef.current = null;
    chantingCompletedNaturallyRef.current = false;
    chantingSeekedAfterCompleteRef.current = false;
    chantingPendingCollectionAdvanceRef.current = null;
    setHasPendingChantRecording(false);
    setChantingExportModalOpen(false);
    setChantingCollectionSwitchNotice(null);
    setChantingError(null);
    setChantingLineCompleteFlash(false);
    setChantingLineScores({});
    setLastChantingScore(null);
    setCompletedChantRecording((prev) => {
      if (prev?.recording.video?.url) {
        try {
          URL.revokeObjectURL(prev.recording.video.url);
        } catch {
          // ignore
        }
      }
      return null;
    });

    setDetectedChantStyle(null);
    setActiveChantIssue(null);
    setChantLiveDiag(null);

    const ctrl = new LiveChantingController({
      onProgressUpdate: (progress) => {
        setChantingError((prev) => (prev ? null : prev));
        setChantingLineProgress(progress);
      },
      onLineCompleted: (progress, carryover, advanceSteps, instantAdvance, nextTargetLocation) => {
        setChantingError((prev) => (prev ? null : prev));
        setChantingLineProgress(progress);
        triggerChantingLineAutoAdvance(carryover, advanceSteps, instantAdvance, nextTargetLocation);
      },
      onLineScored: (segmentKey, score) => {
        setChantingLineScores((prev) => ({ ...prev, [segmentKey]: score }));
        const unitLabels = chantingTargetLabelsRef.current.get(segmentKey) ?? [];
        setLastChantingScore({ segmentKey, score, unitLabels });
      },
      onStyleDetected: (snap) => {
        setDetectedChantStyle(snap);
      },
      onDiagnostics: chantDebugEnabled ? (diag) => setChantLiveDiag(diag) : undefined,
      onTelemetry: (t) => {
        setChantingTelemetry(t);
      },
      onError: (msg) => {
        setChantingError(msg);
      },
    });
    chantingControllerRef.current = ctrl;

    const totalLines = Math.max(1, stageEntry.verses.length);
    const curLayers = stageLayersRef.current;
    const res = await ctrl.start({
      entryId: currentEntry.id,
      target: startTarget,
      upcomingTargets: startUpcomingTargets,
      totalLinesCount: totalLines,
      dharaniTitle: displayTitle.shortTitle,
      engine: chantingSettings.engine,
      recognitionMode: effectiveRecognitionMode,
      sensitivity: chantingSettings.sensitivity,
      pronunciationStandard: chantingSettings.pronunciationStandard,
      practiceMode: chantingSettings.practiceMode ?? 'flow',
      noiseDefense: chantingSettings.noiseDefense ?? 'auto',
      visibleSources: {
        iast: Boolean(curLayers.showIast || curLayers.showSiddham || curLayers.showTibetan),
        phonetic: Boolean(curLayers.showModernPhoneticZh),
        classical: Boolean(curLayers.showClassicalZh),
      },
      videoAspect: chantingSettings.videoAspect,
      initialVideoFrame: startInitialFrame,
    });

    if (res.ok) {
      prevChantSegKeyRef.current = `${currentEntry.id}::${startTarget?.segmentKey ?? ''}`;
      setHasPendingChantRecording(true);
      setChantingPhase('listening');
      setChantingLineProgress(createInitialLineProgress(startTarget?.segmentKey));
    } else {
      chantingControllerRef.current = null;
      setHasPendingChantRecording(false);
      setChantingPhase('idle');
    }
  }, [
    chantingMode,
    chantDebugEnabled,
    handleRetryPhoneModel,
    stopPlaybackManually,
    triggerChantingLineAutoAdvance,
    currentEntry.id,
    stageEntry.verses,
    effectiveStageLayers,
    activeRecitationLayers,
    activeChantingFocalItem,
    activeChantingTarget,
    upcomingChantingItems,
    upcomingChantingTargets,
    displayTitle.shortTitle,
    chantingSettings.engine,
    chantingSettings.recognitionMode,
    chantingSettings.sensitivity,
    chantingSettings.pronunciationStandard,
    chantingSettings.practiceMode,
    chantingSettings.noiseDefense,
    chantingSettings.videoAspect,
    buildCurrentChantingVideoSnapshot,
  ]);
  chantingStartOrPauseRef.current = () => {
    void handleChantingStartOrPause();
  };

  const handleManualSyncChantingUnit = useCallback(
    (targetCompletedCount: number) => {
      if (!activeChantingTarget) return;
      if (chantingControllerRef.current && chantingPhaseRef.current === 'listening') {
        chantingControllerRef.current.syncToSyllableCount(targetCompletedCount);
        return;
      }
      const next = buildProgressFromCount(activeChantingTarget, targetCompletedCount);
      setChantingLineProgress(next);
      if (next.lineCompleted) {
        triggerChantingLineAutoAdvance('', 1, false);
      }
    },
    [activeChantingTarget, triggerChantingLineAutoAdvance]
  );

  const handleResetChantingLine = useCallback(() => {
    chantingAutoAdvanceTargetKeyRef.current = null;
    setChantingLineCompleteFlash(false);
    setChantingLineProgress(createInitialLineProgress());
    if (activeChantingTarget) {
      setChantingLineScores((prev) => {
        if (!(activeChantingTarget.segmentKey in prev)) return prev;
        const copy = { ...prev };
        delete copy[activeChantingTarget.segmentKey];
        return copy;
      });
    }
    if (
      chantingControllerRef.current &&
      (chantingPhaseRef.current === 'listening' || chantingPhaseRef.current === 'paused')
    ) {
      chantingControllerRef.current.setActiveLine(
        activeChantingTarget,
        '',
        upcomingChantingTargets,
        true
      );
    }
  }, [activeChantingTarget, upcomingChantingTargets]);

  const handleRestartChantingAll = useCallback(() => {
    chantingAutoAdvanceTargetKeyRef.current = null;
    disposeChantingSession();
    pendingSegmentTargetRef.current = 0;
    setFocusVerseIdx(0);
    setFocusSegmentIdx(0);
  }, [disposeChantingSession]);

  // Preload on-device phone recognizer & track status as soon as Chanting Mode is entered
  useEffect(() => {
    if (!chantingMode) return;
    ensurePhoneRecognizer();
    const initial = getPhoneRecognizerStatus();
    setPhoneModelStatus(initial);
    return subscribePhoneRecognizerStatus((next) => {
      setPhoneModelStatus(next);
      if (next.state === 'ready') {
        setChantingError(null);
      }
    });
  }, [chantingMode]);

  // Cache human-readable syllable labels per segmentKey for pronunciation feedback chips
  useEffect(() => {
    if (!chantingMode) return;
    for (const t of upcomingChantingTargets) {
      chantingTargetLabelsRef.current.set(
        t.segmentKey,
        t.units.map(
          (u) =>
            (u.iastRaw || u.displayByLayer.phonetic || u.displayByLayer.classical || '').trim() ||
            `#${u.sylIndex}`
        )
      );
    }
  }, [chantingMode, upcomingChantingTargets]);

  // Dispose chanting mic & recorder on MANUAL entry switches; preserve live mic session during
  // automatic collection ("合集连播") transitions!
  const prevChantEntryIdRef = useRef<string>(currentEntry.id);
  useEffect(() => {
    if (prevChantEntryIdRef.current !== currentEntry.id) {
      prevChantEntryIdRef.current = currentEntry.id;
      if (chantingMode) {
        const pendingAdvance = chantingPendingCollectionAdvanceRef.current;
        if (pendingAdvance && pendingAdvance.targetEntryId === currentEntry.id) {
          chantingAutoAdvanceTargetKeyRef.current = null;
          chantingPendingCarryoverRef.current = '';
          setChantingLineProgress(createInitialLineProgress());
          setChantingLineCompleteFlash(false);
          setChantingLineScores({});
          setLastChantingScore(null);
          setActiveChantIssue(null);
          return;
        }
        chantingPendingCollectionAdvanceRef.current = null;
        disposeChantingSession();
      }
    }
  }, [currentEntry.id, chantingMode, disposeChantingSession]);

  // Bind the newly arrived collection episode into the live chanting controller once hydrated
  // and strictly aligned at the opening sentence (verse 0, segment 0).
  useEffect(() => {
    const pendingAdvance = chantingPendingCollectionAdvanceRef.current;
    if (!chantingMode || !pendingAdvance || pendingAdvance.targetEntryId !== currentEntry.id) {
      return;
    }
    const isWaitingCloudMantraHydration =
      activeCardKind === 'mantra' &&
      currentEntry.verses.length === 0 &&
      !currentEntry.id.startsWith('canon-scripture-') &&
      !isEntryHydrated(currentEntry.id);
    if (stageEntry.id !== currentEntry.id || isHydratingFullText || isWaitingCloudMantraHydration) {
      return;
    }
    if (stageEntry.verses.length > 0 && (focusVerseIdx !== 0 || focusSegmentIdx !== 0)) {
      pendingInitialVerseIdxRef.current = null;
      pendingSegmentTargetRef.current = 0;
      setFocusPosition({ entryId: currentEntry.id, verseIdx: 0, segmentIdx: 0 });
      return;
    }
    if (
      activeChantingTarget &&
      isCollectionEpisodeChantingTargetReady({
        targetEntryId: pendingAdvance.targetEntryId,
        currentEntryId: currentEntry.id,
        stageEntryId: stageEntry.id,
        isHydratingFullText,
        isWaitingCloudMantraHydration,
        focusVerseIdx,
        focusSegmentIdx,
        activeTarget: activeChantingTarget,
      })
    ) {
      chantingPendingCollectionAdvanceRef.current = null;
      const ctrl = chantingControllerRef.current;
      prevChantSegKeyRef.current = `${currentEntry.id}::${activeChantingTarget.segmentKey}`;
      if (pendingAdvance.continueListening && ctrl) {
        ctrl.transitionToNextEntry({
          entryId: currentEntry.id,
          dharaniTitle: displayTitle.shortTitle,
          collectionTitle: pendingAdvance.collectionTitleZh,
          totalLinesCount: Math.max(1, stageEntry.verses.length),
          target: activeChantingTarget,
          upcomingTargets: upcomingChantingTargets,
          videoFrame: buildCurrentChantingVideoSnapshot(0),
        });
        setChantingPhase('listening');
      }
      setChantingLineProgress(createInitialLineProgress(activeChantingTarget.segmentKey));
      return;
    }
    // If the episode genuinely has 0 chantable verses even after hydration finished, stop cleanly
    const finishedHydratingEmpty =
      stageEntry.verses.length === 0 &&
      (currentEntry.id.startsWith('canon-scripture-') || isEntryHydrated(currentEntry.id));
    if (finishedHydratingEmpty) {
      chantingPendingCollectionAdvanceRef.current = null;
      const ctrl = chantingControllerRef.current;
      if (ctrl) {
        void ctrl.completeCapture().then(() => {
          setHasPendingChantRecording(ctrl.hasCapturedRecording());
        });
      }
      setChantingPhase('completed');
    }
  }, [
    chantingMode,
    activeCardKind,
    currentEntry.id,
    currentEntry.verses.length,
    stageEntry.id,
    stageEntry.verses.length,
    isHydratingFullText,
    focusVerseIdx,
    focusSegmentIdx,
    activeChantingTarget,
    upcomingChantingTargets,
    displayTitle.shortTitle,
    buildCurrentChantingVideoSnapshot,
  ]);

  // Sync newly focused semantic line into LiveChantingController (0ms pre-rotation aware!)
  useEffect(() => {
    if (!chantingMode) {
      prevChantSegKeyRef.current = '';
      chantingAutoAdvanceTargetKeyRef.current = null;
      return;
    }
    // Let the collection auto-advance binder above hand off the new entry cleanly first
    if (chantingPendingCollectionAdvanceRef.current !== null) {
      return;
    }
    const nextKey = activeChantingTarget?.segmentKey ?? '';
    const scopedKey = `${currentEntry.id}::${nextKey}`;
    if (prevChantSegKeyRef.current === scopedKey) return;
    prevChantSegKeyRef.current = scopedKey;

    const carryover = chantingPendingCarryoverRef.current;
    chantingPendingCarryoverRef.current = '';
    setChantingLineCompleteFlash(false);

    const ctrl = chantingControllerRef.current;
    if (ctrl && (chantingPhaseRef.current === 'listening' || chantingPhaseRef.current === 'paused')) {
      const pendingAutoKey = chantingAutoAdvanceTargetKeyRef.current;
      // If rapid auto-advance already superseded this intermediate render, do not rewind the controller.
      if (
        pendingAutoKey !== null &&
        pendingAutoKey !== nextKey &&
        ctrl.getCurrentTargetKey() === pendingAutoKey
      ) {
        return;
      }
      const isMatchingAutoAdvance = pendingAutoKey !== null && pendingAutoKey === nextKey;
      if (isMatchingAutoAdvance) {
        chantingAutoAdvanceTargetKeyRef.current = null;
      }
      // If controller already pre-rotated synchronously during rapid chanting, `setActiveLine`
      // preserves already-captured syllables & immediately calls `onProgressUpdate`;
      // manual navigation always forces a clean restart with a fresh Conformer/VAD audio boundary.
      ctrl.setActiveLine(
        activeChantingTarget,
        carryover,
        upcomingChantingTargets,
        !isMatchingAutoAdvance
      );
    } else {
      setChantingLineProgress(createInitialLineProgress(activeChantingTarget?.segmentKey));
    }
  }, [chantingMode, currentEntry.id, activeChantingTarget, upcomingChantingTargets]);

  // Keep synchronized HD Video Canvas updated live as user chants or toggles theme/script layers
  useEffect(() => {
    if (!chantingMode || chantingPhase !== 'listening' || !chantingControllerRef.current) return;
    chantingControllerRef.current.updateVideoFrame(buildCurrentChantingVideoSnapshot());
  }, [chantingMode, chantingPhase, buildCurrentChantingVideoSnapshot]);

  useEffect(() => {
    return () => {
      if (chantingAutoAdvanceTimerRef.current !== null) {
        window.clearTimeout(chantingAutoAdvanceTimerRef.current);
      }
      if (chantingCollectionSwitchNoticeTimerRef.current !== null) {
        window.clearTimeout(chantingCollectionSwitchNoticeTimerRef.current);
      }
      chantingControllerRef.current?.dispose();
    };
  }, []);

  useEffect(() => {
    if (!chantingMode || pingPongHintSeen) return;
    const slot = chantingPairAnchor?.activeSlot ?? 0;
    if (slot === 1) {
      pingPongVisitedSlot1Ref.current = true;
    } else if (slot === 0 && pingPongVisitedSlot1Ref.current) {
      setPingPongHintSeen(true);
      try {
        window.localStorage.setItem('sarva_chant_pingpong_hint_seen_v1', '1');
      } catch {
        // Ignore storage quota / privacy mode errors
      }
    }
  }, [chantingMode, chantingPairAnchor?.activeSlot, pingPongHintSeen]);

  const chantingFocalProgressProp = useMemo<ChantingFocalProgress | null>(() => {
    if (!chantingMode || !activeChantingTarget) return null;
    const lineScore = chantingLineScores[activeChantingTarget.segmentKey];
    let syllableFeedback: Record<number, ChantingSyllableFeedback> | undefined;
    if (lineScore && lineScore.syllables.length > 0) {
      syllableFeedback = {};
      for (const s of lineScore.syllables) {
        const unit = activeChantingTarget.units[s.index];
        if (!unit) continue;
        const messageZh =
          s.issues.length > 0
            ? s.issues.map((i) => i.messageZh).join('；')
            : s.status === 'good'
              ? '发音清晰准确'
              : s.status === 'fair'
                ? '发音略有偏差'
                : s.status === 'missed'
                  ? '该音节未检出（漏读）'
                  : '发音偏差较大';
        syllableFeedback[unit.sylIndex] = {
          status: s.status,
          score: s.score,
          messageZh,
        };
      }
    }
    return {
      chantedUpToSylIndex: effectiveChantingProgress.chantedUpToSylIndex,
      activeSylIndex: chantingLineCompleteFlash ? null : effectiveChantingProgress.activeSylIndex,
      chantedUpToCharIndex: effectiveChantingProgress.chantedUpToCharIndex,
      activeCharIndex: chantingLineCompleteFlash ? null : effectiveChantingProgress.activeCharIndex,
      activeSyllableFill: chantingLineCompleteFlash
        ? 1
        : effectiveChantingProgress.activeSyllableFill,
      colorTheme: chantingSettings.colorTheme,
      syllableFeedback,
      onSelectSyllable: (sylIndex) => {
        const idx = activeChantingTarget.units.findIndex((u) => u.sylIndex === sylIndex);
        if (idx >= 0) {
          handleManualSyncChantingUnit(idx + 1);
          const tappedUnit = activeChantingTarget.units[idx];
          if (
            chantingPhaseRef.current !== 'listening' &&
            activeChantingTarget.trackingMode === 'syllable' &&
            tappedUnit?.iastRaw
          ) {
            const matchedScore = lineScore?.syllables.find((s) => s.index === idx);
            if (matchedScore && matchedScore.issues.length > 0) {
              void sanskritAudioEngine.playCoachingAudition(
                tappedUnit.iastRaw,
                matchedScore.issues
              );
            } else if (isProgrammaticEngineMode(sanskritAudioEngine.getState().mode)) {
              void sanskritAudioEngine.playSingleSyllable(tappedUnit.iastRaw);
            }
          }
        }
      },
      onSelectChar: (charIndex) => {
        handleManualSyncChantingUnit(charIndex);
      },
    };
  }, [
    chantingMode,
    activeChantingTarget,
    chantingLineScores,
    effectiveChantingProgress,
    chantingLineCompleteFlash,
    chantingSettings.colorTheme,
    handleManualSyncChantingUnit,
  ]);

  const activeMultiColumnCard = useMemo<MultiColumnRecitationCard | null>(() => {
    if (!recitationMode || !recitationStageWindow?.focalItem) return null;
    const lineIdx = Math.max(0, recitationStageWindow.currentLineNumber - 1);
    return buildMultiColumnRecitationCard(
      recitationStageWindow.focalItem.segment,
      activeRecitationLayers,
      lineIdx,
      { layoutMode: isParallelDesktop ? 'parallel' : 'unified' }
    );
  }, [recitationMode, recitationStageWindow, activeRecitationLayers, isParallelDesktop]);

  // Deterministic SSR support when tests mount DouyinMantraTheater with initialRecitationPhase='recalling'
  const effectiveRecitationSession = useMemo<MultiColumnRecitationState>(() => {
    if (
      recitationMode &&
      initialRecitationPhase === 'recalling' &&
      recitationSession.phase === 'idle' &&
      activeMultiColumnCard &&
      getRequiredRecallLayers(activeMultiColumnCard).length > 0
    ) {
      return {
        ...recitationSession,
        phase: 'recalling',
        remainingMs: 0,
        columns: buildAllColumnsRecallState(activeMultiColumnCard, () => 0.37),
      };
    }
    return recitationSession;
  }, [recitationMode, initialRecitationPhase, recitationSession, activeMultiColumnCard]);

  const activeMultiColumnCardRef = useRef<MultiColumnRecitationCard | null>(activeMultiColumnCard);
  activeMultiColumnCardRef.current = activeMultiColumnCard;
  recitationWindowRef.current = recitationStageWindow;
  recitePhaseRef.current = effectiveRecitationSession.phase;

  const handleReciteDragEnd = useCallback(() => {
    suppressNextTapRef.current = true;
    window.setTimeout(() => {
      suppressNextTapRef.current = false;
    }, 240);
  }, []);

  const multiColumnDrag = useMultiColumnReciteDrag({
    enabled: recitationMode && isMultiColumnRecallBoardVisible(effectiveRecitationSession),
    activeCard: activeMultiColumnCard,
    dispatch: dispatchRecitation,
    onDragInteractionEnd: handleReciteDragEnd,
  });

  const handleUpdateRecitationSettings = useCallback((patch: Partial<RecitationSettings>) => {
    setRecitationSettings((prev) => {
      const next: RecitationSettings = {
        unitsPerLine: clampRecitationUnits(patch.unitsPerLine ?? prev.unitsPerLine),
        useOriginalVerses: patch.useOriginalVerses ?? prev.useOriginalVerses,
        countdownSeconds: clampRecitationSeconds(
          patch.countdownSeconds ?? prev.countdownSeconds
        ),
      };
      saveRecitationSettings(next);
      return next;
    });
  }, []);

  // Sync countdown speed changes cleanly into recitationSession
  useEffect(() => {
    dispatchRecitation({
      type: 'SET_DURATION',
      countdownSeconds: recitationSettings.countdownSeconds,
    });
  }, [recitationSettings.countdownSeconds]);

  // Keep full-size unified ghost lines 1:1 with the focal line while auto-fitting extra-long lines cleanly
  useLayoutEffect(() => {
    if (typeof window === 'undefined' || isParallelDesktop) return;
    const body = unifiedStageBodyRef.current;
    if (!body) return;
    let disposed = false;
    let rafId = 0;

    const fitGhostFlows = () => {
      if (disposed) return;
      const flows = body.querySelectorAll<HTMLElement>('.theater-ghost-unified-flow');
      if (flows.length === 0) return;
      flows.forEach((flow) => {
        flow.style.removeProperty('--th-ghost-fit');
      });
      flows.forEach((flow) => {
        const host = flow.parentElement;
        if (!host) return;
        const avail = host.clientWidth - 16;
        if (avail <= 48) return;
        const firstChild = flow.firstElementChild as HTMLElement | null;
        const childWidth = firstChild
          ? Math.max(firstChild.scrollWidth, firstChild.getBoundingClientRect().width)
          : 0;
        const needed = Math.max(flow.scrollWidth, childWidth);
        if (needed > avail + 1) {
          const minRatio = flow.classList.contains('is-han-unified-ghost-flow') ? 0.28 : 0.56;
          const ratio = Math.max(minRatio, (avail / needed) * 0.96);
          flow.style.setProperty('--th-ghost-fit', ratio.toFixed(3));
        }
      });
    };

    fitGhostFlows();
    let ro: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined') {
      ro = new ResizeObserver(() => {
        if (rafId) window.cancelAnimationFrame(rafId);
        rafId = window.requestAnimationFrame(fitGhostFlows);
      });
      ro.observe(body);
    }
    if (typeof document !== 'undefined' && document.fonts?.ready) {
      void document.fonts.ready.then(() => {
        if (!disposed) fitGhostFlows();
      });
    }
    return () => {
      disposed = true;
      if (rafId) window.cancelAnimationFrame(rafId);
      ro?.disconnect();
    };
  }, [
    isParallelDesktop,
    currentEntry.id,
    effectiveDisplayVerseIdx,
    clampedDisplaySegmentIdx,
    effectiveStageLayers,
    chantingMode,
    recitationMode,
    drawerTab,
  ]);

  // Sync top/left script layer switch toggles live during recalling WITHOUT losing other columns' progress!
  useEffect(() => {
    if (!recitationMode || !activeMultiColumnCard) return;
    dispatchRecitation({
      type: 'SYNC_ACTIVE_LAYERS',
      card: activeMultiColumnCard,
    });
  }, [recitationMode, activeRecitationLayersKey, activeMultiColumnCard]);

  // Reset recitation session when switching entries or manually changing line/unitsPerLine
  // (intentionally excludes script layer toggles so closing/opening a layer never resets progress!)
  const prevReciteAnchorKeyRef = useRef<string>('');
  const currentReciteAnchorKey = `${currentEntry.id}|${recitationMode ? 1 : 0}|${focusVerseIdx}|${clampedDisplaySegmentIdx}|${recitationSettings.unitsPerLine}|${recitationSettings.useOriginalVerses ? 1 : 0}`;

  useEffect(() => {
    if (!recitationMode) {
      prevReciteAnchorKeyRef.current = currentReciteAnchorKey;
      return;
    }
    if (prevReciteAnchorKeyRef.current === currentReciteAnchorKey) return;
    const prevParts = prevReciteAnchorKeyRef.current.split('|');
    const entryChanged = prevParts[0] !== '' && prevParts[0] !== currentEntry.id;
    prevReciteAnchorKeyRef.current = currentReciteAnchorKey;

    if (entryChanged) {
      setRecitationCompletedSegKeys(new Set());
    }
    if (isAutoAdvancingReciteRef.current) {
      isAutoAdvancingReciteRef.current = false;
      return;
    }
    if (initialRecitationPhase && prevParts[0] === '') {
      return;
    }
    dispatchRecitation({ type: 'RESET_FOR_LINE', autoStart: false });
  }, [recitationMode, currentReciteAnchorKey, currentEntry.id, initialRecitationPhase]);

  // Wall-clock precision countdown loop while memorizing
  useEffect(() => {
    if (
      !recitationMode ||
      recitationSession.phase !== 'memorizing' ||
      !activeMultiColumnCardRef.current
    ) {
      return;
    }
    let rafId: number | null = null;
    let lastTs = typeof performance !== 'undefined' ? performance.now() : Date.now();
    let accumDelta = 0;

    const step = (now: number) => {
      const dt = Math.max(0, Math.min(250, now - lastTs));
      lastTs = now;
      accumDelta += dt;
      if (accumDelta >= 45) {
        const sendDelta = accumDelta;
        accumDelta = 0;
        dispatchRecitation({
          type: 'TICK',
          deltaMs: sendDelta,
          card: activeMultiColumnCardRef.current,
        });
      }
      rafId = window.requestAnimationFrame(step);
    };

    rafId = window.requestAnimationFrame(step);
    return () => {
      if (rafId !== null) window.cancelAnimationFrame(rafId);
    };
  }, [recitationMode, recitationSession.phase, focusVerseIdx, clampedDisplaySegmentIdx]);

  // Auto-advance to the next line's countdown in the exact same manner as chanting (completed line moves UP into prev zone!)
  useEffect(() => {
    if (!recitationMode || recitationSession.phase !== 'correct') return;
    const completedSegKey = recitationWindowRef.current?.focalItem?.segment.key;
    if (completedSegKey) {
      setRecitationCompletedSegKeys((prev) => {
        if (prev.has(completedSegKey)) return prev;
        const next = new Set(prev);
        next.add(completedSegKey);
        return next;
      });
    }
    const timer = window.setTimeout(() => {
      const nextCursor = recitationWindowRef.current?.nextCursor ?? null;
      if (nextCursor) {
        isAutoAdvancingReciteRef.current = true;
        pendingSegmentTargetRef.current = nextCursor.segmentIdx;
        setReciteAdvanceTick((t) => t + 1);
        setFocusVerseIdx(nextCursor.verseIdx);
        setFocusSegmentIdx(nextCursor.segmentIdx);
        dispatchRecitation({ type: 'RESET_FOR_LINE', autoStart: true });
      } else {
        dispatchRecitation({ type: 'MARK_COMPLETED' });
      }
    }, RECITATION_AUTO_ADVANCE_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, [recitationMode, recitationSession.phase]);

  const handleReciteStartOrStop = useCallback(() => {
    if (recitationSession.phase === 'memorizing' || recitationSession.phase === 'recalling') {
      dispatchRecitation({ type: 'STOP_PAUSE' });
    } else if (recitationSession.phase === 'completed') {
      isAutoAdvancingReciteRef.current = true;
      setRecitationCompletedSegKeys(new Set());
      pendingSegmentTargetRef.current = 0;
      setReciteAdvanceTick((t) => t + 1);
      setFocusVerseIdx(0);
      setFocusSegmentIdx(0);
      dispatchRecitation({ type: 'RESTART_ALL', autoStart: true });
    } else {
      dispatchRecitation({ type: 'START_OR_RESUME' });
    }
  }, [recitationSession.phase]);
  reciteStartOrStopRef.current = handleReciteStartOrStop;

  const handleReciteJumpCursor = useCallback((cursor: RecitationStageCursor | null) => {
    if (!cursor) return;
    pendingSegmentTargetRef.current = cursor.segmentIdx;
    setFocusVerseIdx(cursor.verseIdx);
    setFocusSegmentIdx(cursor.segmentIdx);
  }, []);

  const handleReciteRestartAll = useCallback(() => {
    isAutoAdvancingReciteRef.current = true;
    setRecitationCompletedSegKeys(new Set());
    pendingSegmentTargetRef.current = 0;
    setReciteAdvanceTick((t) => t + 1);
    setFocusVerseIdx(0);
    setFocusSegmentIdx(0);
    dispatchRecitation({ type: 'RESTART_ALL', autoStart: true });
  }, []);

  // Spacebar toggles Start / Stop while in-place recitation is active
  useEffect(() => {
    if (viewMode !== 'fullscreen' || !recitationMode || typeof window === 'undefined') return;
    const onSpaceKey = (ev: KeyboardEvent) => {
      const t = ev.target as HTMLElement | null;
      if (
        t &&
        (t.tagName === 'INPUT' ||
          t.tagName === 'TEXTAREA' ||
          t.tagName === 'SELECT' ||
          t.isContentEditable)
      ) {
        return;
      }
      if (ev.code === 'Space' && !ev.metaKey && !ev.ctrlKey && !ev.altKey) {
        ev.preventDefault();
        handleReciteStartOrStop();
      }
    };
    window.addEventListener('keydown', onSpaceKey);
    return () => window.removeEventListener('keydown', onSpaceKey);
  }, [viewMode, recitationMode, handleReciteStartOrStop]);

  const prevSegVerseRef = useRef<{ entryId: string; verseIdx: number }>({
    entryId: '',
    verseIdx: -1,
  });

  useEffect(() => {
    const prev = prevSegVerseRef.current;
    const sameVerse = prev.entryId === currentEntry.id && prev.verseIdx === focusVerseIdx;
    if (!sameVerse) {
      prevSegVerseRef.current = { entryId: currentEntry.id, verseIdx: focusVerseIdx };
      const pendingTarget = pendingSegmentTargetRef.current;
      pendingSegmentTargetRef.current = null;
      const resolvedIdx =
        pendingTarget === null
          ? 0
          : pendingTarget < 0
            ? Math.max(0, focalSegments.length - 1)
            : Math.max(0, Math.min(Math.max(0, focalSegments.length - 1), pendingTarget));
      if (focusSegmentIdx !== resolvedIdx) {
        setFocusSegmentIdx(resolvedIdx);
      }
      return;
    }

    const clamped =
      focusSegmentIdx < 0
        ? Math.max(0, focalSegments.length - 1)
        : Math.max(0, Math.min(Math.max(0, focalSegments.length - 1), focusSegmentIdx));
    if (focusSegmentIdx !== clamped) {
      setFocusSegmentIdx(clamped);
    }
  }, [currentEntry.id, focusVerseIdx, focusSegmentIdx, focalSegments.length]);

  // Live audio auto-advance across semantic single-line segments (0 extra re-renders within a segment!)
  const activeFocalVerseNumber = stageEntry.verses[focusVerseIdx]?.index ?? null;
  const playbackSegmentIdx = usePlaybackSelector<number>(
    (state) => {
      if (
        !state.isPlaying ||
        state.currentVerseIndex === null ||
        activeFocalVerseNumber === null ||
        state.currentVerseIndex !== activeFocalVerseNumber
      ) {
        return -1;
      }
      const segs = focalSegmentsRef.current;
      if (segs.length <= 1) return -1;
      const sylIdx = state.currentSyllableIndex;
      if (sylIdx === null || sylIdx <= 0) return 0;
      for (let i = 0; i < segs.length; i++) {
        const seg = segs[i];
        if (seg.firstSylIndex > 0 && sylIdx >= seg.firstSylIndex && sylIdx <= seg.lastSylIndex) {
          return i;
        }
      }
      const lastSeg = segs[segs.length - 1];
      if (lastSeg && lastSeg.lastSylIndex > 0 && sylIdx > lastSeg.lastSylIndex) {
        return segs.length - 1;
      }
      return -1;
    },
    Object.is,
    playbackState.isPlaying && !isMvDragging && focalSegmentCount > 1
  );

  useEffect(() => {
    if (playbackSegmentIdx >= 0 && playbackState.isPlaying && !isMvDragging) {
      setFocusSegmentIdx((prev) => (prev === playbackSegmentIdx ? prev : playbackSegmentIdx));
    }
  }, [playbackSegmentIdx, playbackState.isPlaying, isMvDragging]);

  // Live Han audio auto-advance across semantic single-line segments inside a multi-segment verse
  const liveHanCharForSegment = useHanActiveChar(
    isHanPlayingThis && !isMvDragging && focalSegmentCount > 1,
    stageEntry.id,
    focusVerseIdx
  );
  const hanPlaybackSegmentIdx = useMemo(() => {
    if (!isHanPlayingThis || isMvDragging || focalSegmentCount <= 1 || liveHanCharForSegment === null) {
      return -1;
    }
    const curVerse = stageEntry.verses[focusVerseIdx];
    const fullClassicalText = curVerse?.classicalTranslitZh || '';
    if (!fullClassicalText) return -1;
    return resolveHanSegmentIndexForCharIndex({
      fullClassicalText,
      hanActiveCharIndex: liveHanCharForSegment,
      segments: focalSegments,
      isMantraContext: curVerse?.hanClauseKind === 'dharani' || Boolean(curVerse?.iast?.trim()),
    });
  }, [
    isHanPlayingThis,
    isMvDragging,
    focalSegmentCount,
    liveHanCharForSegment,
    stageEntry.verses,
    focusVerseIdx,
    focalSegments,
  ]);
  useEffect(() => {
    if (isHanPlayingThis && !isMvDragging && hanPlaybackSegmentIdx >= 0) {
      setFocusSegmentIdx((prev) => (prev === hanPlaybackSegmentIdx ? prev : hanPlaybackSegmentIdx));
    }
  }, [isHanPlayingThis, isMvDragging, hanPlaybackSegmentIdx]);

  const [copiedLayerNotice, setCopiedLayerNotice] = useState<{
    layerId: TheaterScriptLayerId;
    label: string;
    verseCount: number;
  } | null>(null);
  const copiedLayerTimerRef = useRef<number | null>(null);

  useEffect(() => {
    setCopiedLayerNotice(null);
    if (copiedLayerTimerRef.current !== null) {
      window.clearTimeout(copiedLayerTimerRef.current);
      copiedLayerTimerRef.current = null;
    }
  }, [currentEntry.id]);

  useEffect(() => {
    return () => {
      if (copiedLayerTimerRef.current !== null) {
        window.clearTimeout(copiedLayerTimerRef.current);
        copiedLayerTimerRef.current = null;
      }
    };
  }, []);

  const entryLayerCopyable = useMemo<Partial<Record<TheaterScriptLayerId, boolean>>>(
    () => resolveEntryScriptLayerPresence(stageEntry.verses),
    [stageEntry.verses]
  );

  const handleCopyStageLayerAll = useCallback(
    async (layerId: TheaterScriptLayerId, label: string) => {
      const { text, verseCount } = buildTheaterLayerFullCopyText(stageEntry, layerId, false);
      if (!text) return;
      let ok = false;
      try {
        if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
          await navigator.clipboard.writeText(text);
          ok = true;
        }
      } catch {
        ok = false;
      }
      if (!ok && typeof document !== 'undefined') {
        try {
          const ta = document.createElement('textarea');
          ta.value = text;
          ta.setAttribute('readonly', 'true');
          ta.style.position = 'fixed';
          ta.style.opacity = '0';
          ta.style.pointerEvents = 'none';
          document.body.appendChild(ta);
          ta.select();
          ok = document.execCommand('copy');
          document.body.removeChild(ta);
        } catch {
          ok = false;
        }
      }
      if (ok) {
        setCopiedLayerNotice({ layerId, label, verseCount });
        if (copiedLayerTimerRef.current !== null) {
          window.clearTimeout(copiedLayerTimerRef.current);
        }
        copiedLayerTimerRef.current = window.setTimeout(() => {
          copiedLayerTimerRef.current = null;
          setCopiedLayerNotice(null);
        }, 2000);
      }
    },
    [stageEntry]
  );

  const activeSmartTags = useMemo(
    () =>
      getEntryClickableSmartTags({
        entry: currentEntry,
        allEntries,
        canonCatalog: effectiveCanonCatalog,
        maxTags: 3,
      }),
    [currentEntry, allEntries, effectiveCanonCatalog]
  );

  // If user switches to an entry without a multi-entry sutra collection while viewing 合集 tab, close cleanly
  useEffect(() => {
    if (drawerTab === 'collection' && !currentSutraCollection) {
      setDrawerTab(null);
    }
  }, [drawerTab, currentSutraCollection]);

  const hasMeritDot = Boolean(ownMeritProfile?.hasMerits || linkedMerits.length > 0);
  const rateLabel = formatChantRateLabel(effectiveRate);

  const toggleRateMenu = useCallback((anchor: 'dock' | 'caption') => {
    setAcousticOpen(false);
    setMobileLayerSheetOpen(false);
    setMantraQuickPopoverOpen(false);
    setRateMenuAnchor((cur) => (cur === anchor ? null : anchor));
  }, []);

  const handleSelectRate = useCallback(
    (nextRate: number) => {
      if (isHanAudioCard) {
        hanSutraAudioEngine.setRate(nextRate);
        setRateMenuAnchor(null);
        return;
      }
      const changed = Math.abs(nextRate - playbackState.rate) > 0.01;
      sanskritAudioEngine.setRate(nextRate);
      setRateMenuAnchor(null);
      if (changed && playbackState.isPlaying && stageEntry.verses.length > 0) {
        startChantingFromVerse(stageEntry, focusVerseIdx);
      }
    },
    [isHanAudioCard, playbackState.rate, playbackState.isPlaying, stageEntry, focusVerseIdx, startChantingFromVerse]
  );

  const handlePickChannel = (nextCh: TheaterFeedChannel, enterFullscreen = false) => {
    setChannel(nextCh);
    setFullscreenFeedIds(null);
    setTransientFullscreenEntry(null);
    setCanonModalItem(null);
    setFeedAnchorId(currentEntry.id);
    setDiscoveryCategory('all');
    setDiscoverySmartTagId(null);
    if (enterFullscreen) {
      setReturnBrowseMode('home');
      setViewMode('fullscreen');
    } else {
      stopPlaybackManually();
      setDrawerTab(null);
      setAcousticOpen(false);
      setMobileLayerSheetOpen(false);
      setRateMenuAnchor(null);
      setReturnBrowseMode('home');
      setViewMode('home');
    }
    const nextList = buildTheaterFeedPlaylist({
      channel: nextCh,
      allEntries,
      activeDatabaseId,
      bookmarkedIds,
      pinnedEntry: nextCh === 'recommend' ? currentEntry : null,
    });
    if (nextList.length > 0 && !nextList.some((e) => e.id === currentEntry.id)) {
      if (enterFullscreen) {
        transitionToEntry(nextList[0], 'up', true);
      } else {
        onSelectEntry(nextList[0].id);
      }
    }
  };

  const handleRunSearch = useCallback(
    (rawQuery: string) => {
      const q = rawQuery.trim();
      if (!q) return;
      setSearchOpen(false);
      setDesktopSearchFocused(false);
      setDrawerTab(null);
      setAcousticOpen(false);
      setMobileLayerSheetOpen(false);
      setRateMenuAnchor(null);
      setWheelModalOpen(false);
      setCanonModalItem(null);
      setTransientFullscreenEntry(null);
      stopPlaybackManually();
      setSearchDraft(q);
      setActiveSearchQuery(q);
      setReturnBrowseMode('search');
      setSearchHistory(pushTheaterSearchHistory(q));
      setViewMode('search');
    },
    [stopPlaybackManually]
  );

  const handleClickSmartTag = useCallback(
    (tag: TheaterClickableSmartTag) => {
      handleRunSearch(tag.searchQuery);
    },
    [handleRunSearch]
  );

  const handleEnterFullscreenFromHome = useCallback(() => {
    const filtered = homeFilteredFeedRef.current;
    if (filtered.length > 0) {
      const target = filtered.find((e) => e.id === currentEntry.id) || filtered[0];
      handleOpenCardFullscreen(target, filtered);
      return;
    }
    handleOpenCardFullscreen(currentEntry, channelPlaylist);
  }, [currentEntry, channelPlaylist, handleOpenCardFullscreen]);

  const handleSelectCollectionEpisode = useCallback(
    (episode: DharaniEntry, episodes: DharaniEntry[]) => {
      setFullscreenFeedIds(episodes.map((e) => e.id));
      if (episode.id === currentEntry.id) return;
      const curIdx = episodes.findIndex((e) => e.id === currentEntry.id);
      const nextIdx = episodes.findIndex((e) => e.id === episode.id);
      const dir: 'up' | 'down' = curIdx >= 0 && nextIdx < curIdx ? 'down' : 'up';
      transitionToEntry(episode, dir, true);
    },
    [currentEntry.id, transitionToEntry]
  );

  const handleBingePlayCollection = useCallback(() => {
    if (!currentSutraCollection) return;
    setAutoAdvance(true);
    setFullscreenFeedIds(currentSutraCollection.episodes.map((e) => e.id));
  }, [currentSutraCollection]);

  const handleExitSearch = useCallback(() => {
    setDesktopSearchFocused(false);
    setCanonModalItem(null);
    setSearchDraft('');
    setActiveSearchQuery('');
    setReturnBrowseMode('home');
    setViewMode('home');
  }, []);

  const handleRemoveHistoryItem = useCallback((kw: string) => {
    setSearchHistory(removeTheaterSearchHistoryItem(kw));
  }, []);

  const handleClearSearchHistory = useCallback(() => {
    saveTheaterSearchHistory([]);
    setSearchHistory([]);
  }, []);

  const handleOpenCanonScriptureInTheater = useCallback(
    (item: CanonCatalogItem, jumpTarget?: SutraMantraJumpTarget | null) => {
      setSearchOpen(false);
      setDesktopSearchFocused(false);
      const cardEntry = buildLightweightCanonCardEntry(item);
      const feed = canonTheaterEntries.some((e) => e.id === cardEntry.id)
        ? canonTheaterEntries
        : [cardEntry, ...canonTheaterEntries];
      handleOpenCardFullscreen(cardEntry, feed, undefined, jumpTarget ?? null);
    },
    [canonTheaterEntries, handleOpenCardFullscreen]
  );

  const handlePickSuggestion = (item: SearchSuggestionItem) => {
    setSearchOpen(false);
    setDesktopSearchFocused(false);
    if (item.entry) {
      const verseIdx =
        typeof item.matchedVerseIndex === 'number' && item.matchedVerseIndex >= 0
          ? item.matchedVerseIndex
          : undefined;
      if (viewMode === 'fullscreen') {
        if (verseIdx !== undefined && verseIdx > 0) {
          pendingInitialVerseIdxRef.current = { entryId: item.entry.id, verseIdx };
        }
        transitionToEntry(item.entry, 'up', true);
      } else {
        handleOpenCardFullscreen(item.entry, channelPlaylist, verseIdx);
      }
      return;
    }
    const targetCanonItem =
      item.canonItem ||
      (item.taishoScriptureId
        ? effectiveCanonCatalog.find((c) => c.id === item.taishoScriptureId)
        : undefined);
    if (targetCanonItem) {
      const jumpTarget: SutraMantraJumpTarget | null = item.embeddedMantra
        ? {
            parentEntryId: `canon-scripture-${targetCanonItem.id}`,
            mantraOrdinal: item.embeddedMantra.mantraOrdinal,
            mantraLabelZh: item.embeddedMantra.mantraLabelZh,
            snippetTexts: item.embeddedMantra.snippetTexts,
            preferMantraOnly: true,
          }
        : null;
      handleOpenCanonScriptureInTheater(targetCanonItem, jumpTarget);
      return;
    }
    // Fallback: keep everything natively inside Douyin search results
    handleRunSearch(item.titleZh.replace(/^《|》$/g, '') || searchDraft);
  };

  const isDrawerFangshanReconstructed = useMemo(
    () => isFangshanReconstructedChantableEntry(currentEntry),
    [currentEntry]
  );

  const fullSummaryConfig = useMemo<ScriptVisibilityConfig>(
    () => ({
      ...resolveEffectiveScriptConfig(
        drawerReadingMode,
        scriptConfig,
        drawerSoftGuide,
        drawerLayerOverrides
      ),
      showFullCombinedSummary: true,
    }),
    [drawerReadingMode, scriptConfig, drawerSoftGuide, drawerLayerOverrides]
  );

  const handleToggleDrawerLayer = useCallback(
    (key: keyof ScriptVisibilityConfig) => {
      const nextVal = !fullSummaryConfig[key];
      setDrawerLayerOverrides((prev) => ({ ...prev, [key]: nextVal }));
      onScriptConfigChange({ ...scriptConfig, [key]: nextVal });
    },
    [fullSummaryConfig, scriptConfig, onScriptConfigChange]
  );

  // Reusable Douyin Search Popover (History + Hot Search when empty; Live Suggestions + Full In-Theater Search when typing)
  const renderSearchSuggestionsDropdown = () => {
    if (!desktopSearchFocused) return null;
    const trimmed = searchDraft.trim();

    if (!trimmed) {
      return (
        <div className="theater-search-popover is-discovery-popover" role="listbox" aria-label="搜索历史与猜你想搜">
          {searchHistory.length > 0 && (
            <div className="theater-popover-block">
              <div className="theater-popover-block-head">
                <span className="theater-popover-block-title">
                  <Clock size={12} aria-hidden="true" />
                  搜索历史
                </span>
                <button
                  type="button"
                  className="theater-popover-clear-btn"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={handleClearSearchHistory}
                >
                  <Trash2 size={11} aria-hidden="true" />
                  <span>清空</span>
                </button>
              </div>
              <div className="theater-history-chip-list">
                {searchHistory.map((kw) => (
                  <span key={kw} className="theater-history-chip">
                    <button
                      type="button"
                      className="theater-history-chip-btn"
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => handleRunSearch(kw)}
                    >
                      {kw}
                    </button>
                    <button
                      type="button"
                      className="theater-history-chip-del"
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => handleRemoveHistoryItem(kw)}
                      aria-label={`删除搜索历史 ${kw}`}
                    >
                      <X size={11} />
                    </button>
                  </span>
                ))}
              </div>
            </div>
          )}

          <div className="theater-popover-block">
            <div className="theater-popover-block-head">
              <span className="theater-popover-block-title">
                <Flame size={12} className="is-flame" aria-hidden="true" />
                猜你想搜
              </span>
            </div>
            <div className="theater-hot-grid">
              {POPULAR_SEARCH_CHIPS.map((kw, idx) => (
                <button
                  key={kw}
                  type="button"
                  className="theater-hot-item"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => handleRunSearch(kw)}
                >
                  <span className={`theater-hot-rank ${idx < 3 ? 'is-top' : ''}`}>{idx + 1}</span>
                  <span className="theater-hot-text">{kw}</span>
                </button>
              ))}
            </div>
          </div>
        </div>
      );
    }

    return (
      <div className="theater-search-popover" role="listbox" aria-label="实时搜索建议">
        <button
          type="button"
          className="theater-search-option is-query-cta"
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => handleRunSearch(trimmed)}
        >
          <span className="theater-search-opt-main">
            <Search size={13} className="theater-search-opt-ico" aria-hidden="true" />
            <span className="theater-search-opt-title">
              搜索「<strong>{trimmed}</strong>」全部经咒与大藏经结果
            </span>
          </span>
          <span className="theater-search-opt-db is-accent">回车直达</span>
        </button>

        {searchSuggestions.map((item, idx) => (
          <button
            key={`${item.kind}-${item.taishoNo}-${idx}`}
            type="button"
            className="theater-search-option"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => handlePickSuggestion(item)}
          >
            <span className="theater-search-opt-main">
              <span className="theater-search-opt-title">
                {normalizeRareCharsForOsFilename(item.titleZh, { normalizeExtA: true })}
              </span>
              {item.taishoNo && (
                <span className="theater-search-opt-code">{item.taishoNo}</span>
              )}
            </span>
            <span className="theater-search-opt-db">{item.dbLabelZh}</span>
          </button>
        ))}
      </div>
    );
  };

  const renderChantingWhisper = () => {
    const pal = getChantingColorPalette(chantingSettings.colorTheme);
    const colors = theme === 'light' ? pal.light : pal.dark;
    const isListening = chantingPhase === 'listening';
    const isPaused = chantingPhase === 'paused';
    const isComplete = chantingPhase === 'completed';
    const modelStatusText = (() => {
      if (phoneModelStatus.state === 'ready') {
        return '点击「开始念诵」开启逐音节精准跟诵与发音纠错';
      }
      if (phoneModelStatus.state === 'error') {
        return `端侧发音模型加载失败（${phoneModelStatus.message}）· 请点击「重试下载模型」`;
      }
      if (phoneModelStatus.state === 'loading') {
        if (phoneModelStatus.total > 0 && phoneModelStatus.loaded >= phoneModelStatus.total) {
          return '端侧发音模型已下载完成，正在初始化推理引擎，请稍候…';
        }
        if (phoneModelStatus.total > 0) {
          const pct = Math.min(99, Math.round((phoneModelStatus.loaded / phoneModelStatus.total) * 100));
          return `正在下载端侧发音模型 ${pct}% · 请等待下载完成后开始念诵`;
        }
        if (phoneModelStatus.loaded > 0) {
          const mb = Math.round(phoneModelStatus.loaded / (1024 * 1024));
          return `正在下载端侧发音模型（已下载 ${mb}MB）· 请等待完成后开始念诵`;
        }
      }
      return '正在准备端侧发音模型 · 请等待下载完成后开始念诵';
    })();

    const activeEngineTag =
      chantingTelemetry.activeEngine === 'phonetic'
        ? '模型识音'
        : chantingTelemetry.activeEngine === 'programmatic'
          ? '程序识音'
          : chantingSettings.recognitionMode === 'model'
            ? '模型识音'
            : '程序识音';

    const hasExportableChant =
      hasPendingChantRecording ||
      Boolean(completedChantRecording) ||
      chantingTelemetry.elapsedSec > 0;

    const statusText = chantingError
      ? chantingError
      : chantingCollectionSwitchNotice
        ? chantingCollectionSwitchNotice
        : chantingLineCompleteFlash
          ? '本句完成'
          : isListening
            ? chantingTelemetry.isVoiced
              ? `${activeEngineTag} · 收音中`
              : `${activeEngineTag} · 待念诵`
            : isPaused
              ? '念诵已暂停'
              : isComplete
                ? hasExportableChant
                  ? '全篇念诵圆满 · 可点击下方「导出视频」保存录制'
                  : '全篇念诵圆满'
                : modelStatusText;

    const activeLineScore = activeChantingTarget
      ? chantingLineScores[activeChantingTarget.segmentKey]
      : undefined;
    const scoreDisplay = activeLineScore
      ? {
          isCurrent: true,
          segmentKey: activeChantingTarget?.segmentKey ?? '',
          score: activeLineScore,
          unitLabels:
            activeChantingTarget?.units.map(
              (u) =>
                (u.iastRaw || u.displayByLayer.phonetic || u.displayByLayer.classical || '').trim() ||
                `#${u.sylIndex}`
            ) ?? [],
        }
      : lastChantingScore
        ? {
            isCurrent: false,
            segmentKey: lastChantingScore.segmentKey,
            score: lastChantingScore.score,
            unitLabels: lastChantingScore.unitLabels,
          }
        : null;
    const scoreIssues = scoreDisplay
      ? scoreDisplay.score.syllables
          .filter((s) => s.status === 'poor' || s.status === 'missed' || s.status === 'fair')
          .slice(0, 2)
      : [];
    const scoreTone = scoreDisplay
      ? scoreDisplay.score.overall >= 85
        ? 'is-good'
        : scoreDisplay.score.overall >= 65
          ? 'is-fair'
          : 'is-poor'
      : '';

    const totalLineUnits = activeChantingTarget?.units.length ?? 0;
    const completedFrac =
      totalLineUnits > 0
        ? chantingLineCompleteFlash
          ? 1
          : Math.max(
              0,
              Math.min(
                1,
                (Math.max(0, effectiveChantingProgress.completedCount - 1) +
                  (effectiveChantingProgress.completedCount > 0
                    ? effectiveChantingProgress.activeSyllableFill
                    : 0)) /
                  totalLineUnits
              )
            )
        : 0;

    return (
      <div
        id="theater-chant-whisper"
        className="theater-chant-whisper-bar"
        role="status"
        aria-live="polite"
      >
        <span
          className={`chant-whisper-status ${chantingError ? 'chant-whisper-error' : ''} ${isListening && chantingTelemetry.isVoiced ? 'is-voiced' : ''}`}
          title={chantingError ? statusText : undefined}
        >
          {isListening ? (
            <span className="chant-live-dot" aria-hidden="true" />
          ) : (
            <Mic size={12} aria-hidden="true" />
          )}
          <span>{statusText}</span>
        </span>

        {isListening && (
          <span className="chant-mini-wave" aria-hidden="true">
            {chantingTelemetry.waveformBars.slice(-8).map((amp, i) => (
              <span
                key={i}
                className="chant-mini-wave-bar"
                style={{ height: `${Math.max(3, Math.round(3 + amp * 15))}px` }}
              />
            ))}
          </span>
        )}

        {isListening && totalLineUnits > 0 && (
          <span
            className="chant-whisper-progress-track"
            aria-label={`本句进度 ${Math.round(completedFrac * 100)}%`}
          >
            <span
              className="chant-whisper-progress-fill"
              style={{
                width: `${Math.round(completedFrac * 100)}%`,
                background: colors.doneColor,
              }}
            />
          </span>
        )}

        {chantingSettings.pronunciationStandard === 'auto' &&
          (detectedChantStyle?.diagnosticCount || scoreDisplay?.score.detectedStyle) && (
            <span
              id="theater-chant-style-pill"
              className={`chant-style-detected-pill ${detectedChantStyle?.locked ? 'is-locked' : ''}`}
              title={
                detectedChantStyle
                  ? `智能识音已自动匹配「${readingStyleLabelZh(detectedChantStyle.style)}」（置信度 ${Math.round(detectedChantStyle.confidence * 100)}%）`
                  : '智能识音自动匹配当前念诵音系'
              }
            >
              识音·
              {readingStyleLabelZh(
                detectedChantStyle?.style ?? scoreDisplay?.score.detectedStyle ?? 'sanskrit'
              )}
            </span>
          )}

        {scoreDisplay && (
          <span
            id="theater-chant-score-strip"
            className="chant-score-strip"
            title={
              scoreIssues.length === 0
                ? '本句各音节发音清晰准确'
                : scoreIssues
                    .map((s) => {
                      const msg =
                        s.issues.map((i) => i.messageZh).join('、') ||
                        (s.status === 'missed' ? '漏读' : '发音偏差');
                      return `${scoreDisplay.unitLabels[s.index] ?? `#${s.index + 1}`}: ${msg}`;
                    })
                    .join('；')
            }
          >
            <span className={`chant-score-badge ${scoreTone}`}>
              {scoreDisplay.isCurrent ? '本句' : '上句'} {Math.round(scoreDisplay.score.overall)}分
            </span>
            {scoreIssues.length === 0 ? (
              <span className="chant-score-issue-chip is-good">发音清晰</span>
            ) : (
              scoreIssues.map((s) => {
                const kind = s.issues[0]?.kind;
                const shortLabel =
                  kind === 'missed'
                    ? '漏读'
                    : kind === 'aspiration-missing'
                      ? '缺送气'
                      : kind === 'aspiration-extra'
                        ? '多送气'
                        : kind === 'retroflex'
                          ? '未卷舌'
                          : kind === 'length-short'
                            ? '长音偏短'
                            : kind === 'voicing'
                              ? '清浊偏'
                              : s.status === 'poor'
                                ? '偏音'
                                : '略偏';
                const label = scoreDisplay.unitLabels[s.index] ?? `#${s.index + 1}`;
                const tip =
                  s.issues.map((i) => i.messageZh).join('；') ||
                  (s.heard ? `听作 /${s.heard}/` : shortLabel);
                const isSelected =
                  activeChantIssue?.segmentKey === scoreDisplay.segmentKey &&
                  activeChantIssue?.syllable.index === s.index;
                return (
                  <button
                    key={s.index}
                    type="button"
                    className={`chant-score-issue-chip is-clickable is-${s.status} ${isSelected ? 'is-selected' : ''}`}
                    title={`${tip} · 点击对比我的发音与标准示范`}
                    onClick={(e) => {
                      e.stopPropagation();
                      setActiveChantIssue((prev) =>
                        prev &&
                        prev.segmentKey === scoreDisplay.segmentKey &&
                        prev.syllable.index === s.index
                          ? null
                          : { segmentKey: scoreDisplay.segmentKey, label, syllable: s }
                      );
                    }}
                  >
                    {label} · {shortLabel}
                  </button>
                );
              })
            )}
          </span>
        )}

        {activeChantIssue && (
          <div
            id="chant-issue-coach-popover"
            className="chant-issue-coach-popover"
            role="dialog"
            aria-label="单字发音对照辅导"
            onClick={(e) => e.stopPropagation()}
            onPointerDown={(e) => e.stopPropagation()}
          >
            <div className="chant-issue-coach-head">
              <strong>
                「{activeChantIssue.label}」 · {Math.round(activeChantIssue.syllable.score)}分
              </strong>
              <button
                type="button"
                className="chant-issue-coach-close"
                aria-label="关闭发音辅导"
                onClick={() => setActiveChantIssue(null)}
              >
                ×
              </button>
            </div>
            <div className="chant-issue-coach-diag">
              {activeChantIssue.syllable.issues.length > 0
                ? activeChantIssue.syllable.issues.map((iss, idx) => (
                    <div key={idx} className="chant-issue-coach-line">
                      <span>{iss.messageZh}</span>
                      {iss.tipZh && <p className="chant-issue-coach-tip">{iss.tipZh}</p>}
                    </div>
                  ))
                : activeChantIssue.syllable.heard && (
                    <div className="chant-issue-coach-line">
                      <span>识别听作 /{activeChantIssue.syllable.heard}/</span>
                    </div>
                  )}
            </div>
            <div className="chant-issue-coach-actions">
              <button
                type="button"
                className="chant-issue-coach-btn"
                disabled={
                  !chantingControllerRef.current?.hasRecordedPcm() ||
                  activeChantIssue.syllable.endFrame <= activeChantIssue.syllable.startFrame
                }
                onClick={() => {
                  const s = activeChantIssue.syllable;
                  void chantingControllerRef.current?.playRecordedSlice(
                    s.startFrame * 20,
                    s.endFrame * 20
                  );
                }}
              >
                ▶ 听我的发音
              </button>
              <button
                type="button"
                className="chant-issue-coach-btn is-ref"
                onClick={() => {
                  if (chantingPhaseRef.current === 'listening') {
                    chantingControllerRef.current?.pause();
                    setChantingPhase('paused');
                  }
                  const targetVerse = stageEntry.verses[effectiveDisplayVerseIdx];
                  const clauseText = targetVerse?.classicalTranslitZh || '';
                  const useHanAudition =
                    isHanAudioCard ||
                    (!(targetVerse?.iast && targetVerse.iast.trim()) &&
                      /[\u3400-\u9FFF\uF900-\uFAFF]/.test(clauseText));
                  if (useHanAudition) {
                    if (clauseText) {
                      hanSutraAudioEngine.unlockFromUserGesture();
                      void hanSutraAudioEngine.playClauses({
                        scriptureId: stageEntry.id,
                        scriptureTitle: displayTitle.shortTitle,
                        clauses: [
                          {
                            text: clauseText,
                            kind: targetVerse?.hanClauseKind,
                            paraIndex: effectiveDisplayVerseIdx,
                          },
                        ],
                        startClauseIndex: 0,
                        loopSingleClause: false,
                      });
                    }
                    return;
                  }
                  sanskritAudioEngine.unlockFromUserGesture();
                  void sanskritAudioEngine.playVerses(
                    stageEntry.verses,
                    effectiveDisplayVerseIdx,
                    true,
                    { entryId: stageEntry.id, preferTibetan: isTibetanAudioCard }
                  );
                }}
              >
                🔊 听标准示范
              </button>
            </div>
          </div>
        )}

        {isListening && chantingTelemetry.recognizedSnippet && (
          <span
            id="theater-chant-recognized-pill"
            className="chant-whisper-recognized"
            title={`本句语音锚点：${chantingTelemetry.recognizedSnippet}`}
          >
            识别：{chantingTelemetry.recognizedSnippet}
          </span>
        )}

        {chantingTelemetry.notice && !chantingError && (
          <span className="chant-whisper-notice">{chantingTelemetry.notice}</span>
        )}

        <span className="chant-whisper-legend" aria-label="念诵双色字体说明">
          <span className="chant-legend-item">
            <span
              className="chant-legend-swatch"
              style={{ background: colors.doneColor }}
              aria-hidden="true"
            />
            <span>{pal.doneLabelZh}</span>
          </span>
          <span className="chant-legend-item">
            <span
              className="chant-legend-swatch"
              style={{ background: colors.pendingColor }}
              aria-hidden="true"
            />
            <span>{pal.pendingLabelZh}</span>
          </span>
        </span>

        {chantDebugEnabled && chantLiveDiag && (
          <div id="chant-debug-hud" className="chant-debug-hud" aria-label="实时声学诊断面板">
            <span>
              {(chantLiveDiag.worker?.backend ?? 'wasm').toUpperCase()} ·{' '}
              {Math.round(chantLiveDiag.worker?.inferenceMs ?? 0)}ms ·{' '}
              {(chantLiveDiag.worker?.windowSec ?? 1.28).toFixed(2)}s
            </span>
            <span>
              AGC×{(chantLiveDiag.worker?.levelerGain ?? 1).toFixed(2)} · VAD{' '}
              {(chantLiveDiag.worker?.vadMean ?? 0).toFixed(2)} · RMS{' '}
              {chantLiveDiag.session.userRefRms.toFixed(3)}
            </span>
            <span>
              CAM {chantLiveDiag.worker?.svEnrolled ? `${(chantLiveDiag.worker.svCosine).toFixed(2)}/${(chantLiveDiag.worker.svGain).toFixed(2)}(P${chantLiveDiag.worker.svPrototypes})` : 'idle'}
            </span>
            <span>
              识音 {readingStyleLabelZh(chantLiveDiag.session.style.style)}(
              {Math.round(chantLiveDiag.session.style.probs.iast * 100)}/
              {Math.round(chantLiveDiag.session.style.probs.phonetic * 100)}/
              {Math.round(chantLiveDiag.session.style.probs.classical * 100)})
            </span>
            <span>
              游标 {chantLiveDiag.session.confirmedGlobal}/{chantLiveDiag.session.bestGlobal} · 杂音{' '}
              {Math.round(chantLiveDiag.session.chatterFrames)}
            </span>
            {chantLiveDiag.session.recentIpa && (
              <span className="chant-debug-ipa">/{chantLiveDiag.session.recentIpa}/</span>
            )}
          </div>
        )}
      </div>
    );
  };

  return (
    <div
      id="douyin-mantra-theater"
      className={`theater-root is-view-${viewMode} ${drawerTab ? 'has-drawer-open' : ''} ${effectiveIsPlaying ? 'is-chanting' : ''} ${cleanScreen ? 'is-clean-screen' : ''} ${recitationMode ? 'is-recitation-mode' : ''} ${chantingMode ? 'is-chanting-mode' : ''} ${hasChapters && !isUniversalMediaStageActive ? 'has-chapters' : ''}`}
      data-theme-mode={theme}
      data-theater-view={viewMode}
      data-recitation-mode={recitationMode ? 'true' : 'false'}
      data-chanting-mode={chantingMode ? 'true' : 'false'}
    >
      {/* 1. Desktop Douyin-Jingxuan Left Navigation Rail (Persistent in both Discovery Home & Search Results!) */}
      {(viewMode === 'home' || viewMode === 'search') && (
        <aside className="theater-left-rail" aria-label="梵音精选主导航">
          <button
            type="button"
            className="theater-brand-btn"
            onClick={() => handlePickChannel('recommend', false)}
            title="梵音精选 · 权威梵文陀罗尼剧场"
          >
            <span className="brand-seal theater-brand-seal" aria-hidden="true">
              <BrandSealIcon />
            </span>
            <span className="theater-brand-text">
              <strong>梵音精选</strong>
              <span>Sarva-Dhāraṇī</span>
            </span>
          </button>

          <nav className="theater-rail-nav" aria-label="精选与推荐">
            <button
              id="theater-nav-home-jingxuan"
              type="button"
              className={`theater-rail-item ${viewMode === 'home' && channel === 'recommend' ? 'active' : ''}`}
              onClick={() => handlePickChannel('recommend', false)}
            >
              <LayoutGrid size={18} aria-hidden="true" />
              <span>精选</span>
            </button>

            <button
              id="theater-nav-enter-fullscreen"
              type="button"
              className="theater-rail-item"
              onClick={handleEnterFullscreenFromHome}
            >
              <Compass size={18} aria-hidden="true" />
              <span>推荐刷咒</span>
            </button>

            <button
              type="button"
              className="theater-rail-item"
              onClick={() => onSwitchToScriptorium('buddhist-ai')}
            >
              <Sparkles size={18} aria-hidden="true" />
              <span>AI 伴读</span>
            </button>
          </nav>

          <div className="theater-rail-divider" role="separator" />

          <nav className="theater-rail-nav" aria-label="我的经库频道">
            {THEATER_CHANNELS.filter((ch) => ch.id !== 'recommend').map((ch) => {
              const active = viewMode === 'home' && channel === ch.id;
              const Icon = ch.id === 'database' ? Database : Heart;
              return (
                <button
                  key={ch.id}
                  id={`theater-channel-desktop-${ch.id}`}
                  type="button"
                  className={`theater-rail-item ${active ? 'active' : ''}`}
                  onClick={() => handlePickChannel(ch.id, false)}
                >
                  <Icon size={17} aria-hidden="true" />
                  <span>{ch.labelZh}</span>
                  {ch.id === 'bookmarks' && bookmarkedIds.size > 0 && (
                    <span className="theater-rail-count">{bookmarkedIds.size}</span>
                  )}
                </button>
              );
            })}
          </nav>

          <div className="theater-rail-divider" role="separator" />

          <nav className="theater-rail-nav is-secondary" aria-label="藏经阁深度工作台">
            <button
              type="button"
              className="theater-rail-item"
              onClick={() => onSwitchToScriptorium('canon-reader')}
            >
              <BookOpen size={17} aria-hidden="true" />
              <span>藏经阁精读</span>
            </button>
            <button
              type="button"
              className="theater-rail-item"
              onClick={() => onSwitchToScriptorium('canon-library')}
            >
              <Library size={17} aria-hidden="true" />
              <span>CBETA 大藏经</span>
            </button>
            <button
              type="button"
              className="theater-rail-item"
              onClick={() => onSwitchToScriptorium('hub')}
            >
              <Globe size={17} aria-hidden="true" />
              <span>30 大佛典库</span>
            </button>
            <button
              type="button"
              className="theater-rail-item"
              onClick={() => onSwitchToScriptorium('phonetics-academy')}
            >
              <GraduationCap size={17} aria-hidden="true" />
              <span>悉昙种子字</span>
            </button>
            <button
              type="button"
              className="theater-rail-item"
              onClick={() => onSwitchToScriptorium('custom-compiler')}
            >
              <Code2 size={17} aria-hidden="true" />
              <span>梵音编译台</span>
            </button>
            <a href="/topic" className="theater-rail-item">
              <BookMarked size={17} aria-hidden="true" />
              <span>佛学百科</span>
            </a>
          </nav>
        </aside>
      )}

      {/* 2. Main Theater Column (Home Grid OR Douyin Search Results OR Edge-to-Edge Fullscreen Cinema Player) */}
      <div className="theater-workspace">
        {viewMode === 'home' || viewMode === 'search' ? (
          <>
            {/* Douyin Jingxuan Home & Search Top Bar (Desktop & Mobile) */}
            <header
              className={`theater-desktop-topbar is-home-topbar ${viewMode === 'search' ? 'is-search-topbar' : ''}`}
            >
              {viewMode === 'search' ? (
                <button
                  id="th-mobile-search-back-btn"
                  type="button"
                  className="th-mobile-search-back"
                  onClick={handleExitSearch}
                  aria-label="返回梵音精选首页"
                >
                  <ArrowLeft size={18} />
                </button>
              ) : (
                <button
                  type="button"
                  className="th-mobile-home-brand"
                  onClick={() => handlePickChannel('recommend', false)}
                  aria-label="梵音精选首页"
                >
                  <span className="brand-seal th-mobile-seal" aria-hidden="true">
                    <BrandSealIcon />
                  </span>
                  <strong>梵音精选</strong>
                </button>
              )}

              <div
                className={`theater-desktop-search ${viewMode === 'search' ? 'is-search-active' : ''}`}
                ref={desktopSearchRef}
              >
                <Search size={15} className="theater-search-icon" aria-hidden="true" />
                <input
                  id="theater-search-input"
                  type="search"
                  className="theater-search-field"
                  placeholder="搜索你感兴趣的经咒、心经、楞严咒、大宝积经、梵文 IAST 或经号…"
                  value={searchDraft}
                  onFocus={() => setDesktopSearchFocused(true)}
                  onChange={(e) => setSearchDraft(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && searchDraft.trim()) {
                      e.preventDefault();
                      handleRunSearch(searchDraft);
                    }
                  }}
                />
                {searchDraft && (
                  <button
                    type="button"
                    className="theater-search-clear"
                    onClick={() => setSearchDraft('')}
                    aria-label="清空搜索"
                  >
                    <X size={14} />
                  </button>
                )}
                <span className="theater-search-divider" aria-hidden="true" />
                <button
                  id="theater-search-submit-btn"
                  type="button"
                  className="theater-search-submit"
                  onClick={() => {
                    if (searchDraft.trim()) {
                      handleRunSearch(searchDraft);
                    } else {
                      setDesktopSearchFocused(true);
                    }
                  }}
                >
                  <Search size={13} aria-hidden="true" />
                  <span>搜索</span>
                </button>
                {renderSearchSuggestionsDropdown()}
              </div>

              <div className="theater-topbar-actions">
                {viewMode === 'home' && (
                  <button
                    id="theater-mobile-search-btn"
                    type="button"
                    className="theater-mobile-icon-btn th-home-mobile-search"
                    onClick={() => setSearchOpen(true)}
                    aria-label="搜索经咒"
                  >
                    <Search size={16} />
                  </button>
                )}

                <button
                  id="btn-switch-to-scriptorium"
                  type="button"
                  className="theater-mode-switch-btn"
                  onClick={() => onSwitchToScriptorium('canon-reader')}
                  title="切换至藏经阁传统三栏精读与校勘视图"
                >
                  <BookOpen size={14} />
                  <span>藏经阁精读</span>
                </button>

                {viewMode === 'home' && (
                  <button
                    id="btn-switch-to-scriptorium-mobile"
                    type="button"
                    className="theater-mobile-scriptorium-pill th-home-mobile-only"
                    onClick={() => onSwitchToScriptorium('canon-reader')}
                  >
                    精读
                  </button>
                )}

                <button
                  id="theater-theme-toggle-btn"
                  type="button"
                  className="theater-icon-pill-btn"
                  onClick={onToggleTheme}
                  title={theme === 'dark' ? '切换宣纸朱砂浅色剧场' : '切换绀纸泥金暗黑剧场'}
                  aria-label={theme === 'dark' ? '切换浅色模式' : '切换深色模式'}
                >
                  {theme === 'dark' ? <Sun size={15} /> : <Moon size={15} />}
                </button>

                <div className="theater-home-practice-group" role="group" aria-label="练习模式入口">
                  <button
                    id="theater-home-chant-btn"
                    type="button"
                    role="switch"
                    aria-checked={false}
                    className="theater-chant-top-switch theater-home-practice-btn"
                    onClick={handleOpenChantingFromHome}
                    title="开启语音识别念诵模式：念到哪字高亮哪字、自动切句并导出视频/音频"
                  >
                    <Mic size={13} aria-hidden="true" />
                    <span>念诵</span>
                  </button>

                  <span className="theater-home-practice-sep" aria-hidden="true" />

                  <button
                    id="theater-home-recite-btn"
                    type="button"
                    role="switch"
                    aria-checked={false}
                    className="theater-recite-top-switch theater-home-practice-btn"
                    onClick={handleOpenRecitationFromHome}
                    title="开启闪卡背诵模式：逐行倒计时记忆与拖字拼背"
                  >
                    <Sparkles size={13} aria-hidden="true" />
                    <span>背诵</span>
                  </button>
                </div>

                <button
                  id="btn-enter-fullscreen-feed"
                  type="button"
                  className="th-home-cta-pill"
                  onClick={handleEnterFullscreenFromHome}
                  title="直接进入梵音全屏沉浸刷咒播放"
                >
                  <Play size={13} fill="currentColor" aria-hidden="true" />
                  <span>沉浸刷咒</span>
                </button>
              </div>
            </header>

            {viewMode === 'search' ? (
              <Suspense
                fallback={
                  <div
                    className="th-search-shell is-streaming th-search-suspense-skeleton"
                    aria-label="正在流式检索全库结果"
                    aria-busy="true"
                  >
                    <div
                      className="th-search-stream-bar is-active"
                      role="progressbar"
                      aria-valuemin={0}
                      aria-valuemax={100}
                      aria-valuenow={26}
                      aria-label="正在流式检索全库 32 大权威佛典与大藏经"
                    >
                      <div className="th-search-stream-bar-fill" style={{ width: '26%' }} />
                    </div>
                    <div className="th-search-tabs-bar">
                      <div className="th-search-primary-tabs">
                        <span className="th-search-primary-tab active">综合</span>
                        <span className="th-search-primary-tab">经咒</span>
                        <span className="th-search-primary-tab">经库</span>
                        <span className="th-search-primary-tab">大藏经</span>
                      </div>
                    </div>
                    <div className="th-search-meta-bar">
                      <span className="th-search-meta-text">
                        正在流式检索「<strong>{activeSearchQuery}</strong>」…
                      </span>
                      <span className="th-search-loading-pill" role="status" aria-live="polite">
                        <Loader2 size={12} className="spin-icon" aria-hidden="true" />
                        <span>正在汇聚 32 大权威数据库与大藏经…</span>
                      </span>
                    </div>
                    <div className="th-search-scroll-area">
                      <div className="th-search-grid">
                        {Array.from({ length: 8 }).map((_, idx) => (
                          <div key={idx} className="th-search-card th-search-skel-card" aria-hidden="true">
                            <div className="th-search-thumb th-skel-shimmer" />
                            <div className="th-search-card-body">
                              <div className="th-skel-line is-lg th-skel-shimmer" />
                              <div className="th-skel-line is-md th-skel-shimmer" />
                              <div className="th-skel-line is-sm th-skel-shimmer" />
                            </div>
                          </div>
                        ))}
                      </div>
                    </div>
                  </div>
                }
              >
                <TheaterSearchResultsView
                  query={activeSearchQuery}
                  allEntries={allEntries}
                  canonCatalog={effectiveCanonCatalog}
                  isLoadingCanonCatalog={loadingCanonCatalog}
                  isLoadingCorpusCatalog={isLoadingCorpusCatalog}
                  bookmarkedIds={bookmarkedIds}
                  activeEntryId={currentEntry.id}
                  onToggleBookmark={onToggleBookmark}
                  onQueryChange={handleRunSearch}
                  onOpenEntryFullscreen={handleOpenCardFullscreen}
                  onOpenCanonScripture={handleOpenCanonScriptureInTheater}
                  onExitSearch={handleExitSearch}
                />
              </Suspense>
            ) : (
              <>
                {/* Mobile Channel Tabs Strip inside Home Mode (Douyin Mobile Style) */}
                <div className="th-mobile-home-channels" role="tablist" aria-label="移动端首页频道">
                  <div className="th-mhc-tabs-group">
                    <button
                      type="button"
                      role="tab"
                      aria-selected={channel === 'recommend'}
                      className={`th-mhc-tab ${channel === 'recommend' ? 'active' : ''}`}
                      onClick={() => handlePickChannel('recommend', false)}
                    >
                      精选
                    </button>
                    <button
                      type="button"
                      role="tab"
                      aria-selected={false}
                      className="th-mhc-tab"
                      onClick={handleEnterFullscreenFromHome}
                    >
                      刷咒
                    </button>
                    <button
                      type="button"
                      role="tab"
                      aria-selected={channel === 'bookmarks'}
                      className={`th-mhc-tab ${channel === 'bookmarks' ? 'active' : ''}`}
                      onClick={() => handlePickChannel('bookmarks', false)}
                    >
                      收藏
                    </button>
                  </div>

                  <div className="th-mhc-quick-modes">
                    <button
                      id="theater-mobile-home-chant-btn"
                      type="button"
                      className="th-mhc-mode-pill is-chant"
                      onClick={handleOpenChantingFromHome}
                      title="开启语音识别念诵模式"
                    >
                      <Mic size={12} aria-hidden="true" />
                      <span>念诵</span>
                    </button>
                    <button
                      id="theater-mobile-home-recite-btn"
                      type="button"
                      className="th-mhc-mode-pill is-recite"
                      onClick={handleOpenRecitationFromHome}
                      title="开启闪卡背诵模式"
                    >
                      <Sparkles size={12} aria-hidden="true" />
                      <span>背诵</span>
                    </button>
                  </div>
                </div>

                {/* 3-Column Douyin Jingxuan Discovery Card Grid */}
                <TheaterDiscoveryHome
                  basePlaylist={channelPlaylist}
                  allEntries={allEntries}
                  canonCatalog={effectiveCanonCatalog}
                  classicIds={classicIdSet}
                  category={discoveryCategory}
                  onCategoryChange={(cat) => {
                    setDiscoveryCategory(cat);
                    setDiscoverySmartTagId(null);
                    if (channel !== 'recommend') {
                      setChannel('recommend');
                    }
                  }}
                  activeSmartTagId={discoverySmartTagId}
                  onSmartTagChange={setDiscoverySmartTagId}
                  onClickSmartTag={handleClickSmartTag}
                  onFilteredFeedChange={(feed) => {
                    homeFilteredFeedRef.current = feed;
                  }}
                  smartFacetsMod={theaterSmartFacetsMod}
                  bookmarkedIds={bookmarkedIds}
                  onToggleBookmark={onToggleBookmark}
                  onOpenCardFullscreen={handleOpenDiscoveryCardFullscreen}
                  activeEntryId={currentEntry.id}
                  emptyKind={channel === 'bookmarks' ? 'bookmarks' : 'default'}
                  onResetToAll={() => {
                    setChannel('recommend');
                    setDiscoveryCategory('all');
                    setDiscoverySmartTagId(null);
                  }}
                />
              </>
            )}
          </>
        ) : (
          /* FULLSCREEN MODAL CINEMA PLAYER (Exact Screenshot 2: douyin.com/jingxuan?modal_id=...) */
          <div className="theater-stage-layout is-fullscreen-layout">
            <div
              ref={stageRef}
              id="theater-video-stage"
              data-stage-layout={stageLayoutMode}
              className={`theater-stage-card is-fullscreen-stage is-stage-${stageLayoutMode} ${isWideDesktopUnified ? 'is-wide-desktop-unified' : ''} ${isUniversalMediaStageActive ? 'is-douyin-photo-stage-card' : ''} ${slideAnim ? `is-slide-${slideAnim}` : ''} ${isMvDragging ? 'is-mv-dragging' : ''}`}
              onTouchStart={handleTouchStart}
              onTouchMove={handleTouchMove}
              onTouchEnd={handleTouchEnd}
              onClick={handleStageTap}
            >
              {/* Ambient Living Sacred Background (Rotating Full-Content Mantra Wheel Backdrop) */}
              <div className="theater-ambient-bg" aria-hidden="true">
                <div className="theater-ambient-orb orb-1" />
                <div className="theater-ambient-orb orb-2" />
                {!isUniversalMediaStageActive ? (
                  <TheaterBackdropMantraWheel
                    entry={stageEntry}
                    isPlaying={effectiveIsPlaying || (chantingMode && chantingPhase === 'listening')}
                    rate={effectiveRate}
                    paused={wheelModalOpen}
                    contentSelection={wheelContentSelection}
                  />
                ) : (
                  <svg className="theater-mandala-watermark" viewBox="0 0 400 400" fill="none">
                    <circle cx="200" cy="200" r="176" stroke="currentColor" strokeWidth="0.8" strokeDasharray="4 6" />
                    <circle cx="200" cy="200" r="138" stroke="currentColor" strokeWidth="0.7" />
                    <circle cx="200" cy="200" r="96" stroke="currentColor" strokeWidth="0.6" strokeDasharray="2 5" />
                    <polygon points="200,32 346,284 54,284" stroke="currentColor" strokeWidth="0.6" />
                    <polygon points="200,368 54,116 346,116" stroke="currentColor" strokeWidth="0.6" />
                  </svg>
                )}
              </div>

              {/* Fullscreen Top-Left Overlay: Circular × Exit + Translucent Search Pill (Exact Screenshot 2!) */}
              <div
                className="theater-fs-top-overlay"
                onClick={(e) => e.stopPropagation()}
              >
                <div className="theater-fs-top-left">
                  <button
                    id="theater-exit-fullscreen-btn"
                    type="button"
                    className="theater-fs-close-btn"
                    onClick={handleExitFullscreen}
                    title={
                      returnBrowseMode === 'search' && activeSearchQuery
                        ? `返回「${activeSearchQuery}」搜索结果 (Esc)`
                        : '返回梵音精选首页 (Esc)'
                    }
                    aria-label={
                      returnBrowseMode === 'search' && activeSearchQuery
                        ? '返回搜索结果'
                        : '返回精选首页'
                    }
                  >
                    <X size={20} />
                  </button>

                  <div className="theater-fs-search-pill" ref={desktopSearchRef}>
                    <input
                      id="theater-fullscreen-search-input"
                      type="search"
                      className="theater-fs-search-input"
                      placeholder="搜索经咒、心经、楞严咒…"
                      value={searchDraft}
                      onFocus={() => setDesktopSearchFocused(true)}
                      onChange={(e) => setSearchDraft(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' && searchDraft.trim()) {
                          e.preventDefault();
                          handleRunSearch(searchDraft);
                        }
                      }}
                    />
                    <button
                      type="button"
                      className="theater-fs-search-btn"
                      onClick={() => {
                        if (searchDraft.trim()) handleRunSearch(searchDraft);
                        else setDesktopSearchFocused(true);
                      }}
                      aria-label="搜索"
                    >
                      <Search size={14} />
                      <span>搜索</span>
                    </button>
                    {renderSearchSuggestionsDropdown()}
                  </div>
                </div>

                {/* Top-Center Unified Practice Mode Segmented Control: 持诵 · 念诵 · 背诵 */}
                {!isUniversalMediaStageActive && (
                  <div className="theater-fs-top-center">
                    <div
                      id="theater-practice-mode-bar"
                      className="theater-practice-segmented"
                      role="group"
                      aria-label="持诵与练习模式"
                    >
                      <button
                        id="theater-listen-mode-btn"
                        type="button"
                        aria-pressed={!chantingMode && !recitationMode}
                        className={`theater-mode-seg-btn is-listen ${!chantingMode && !recitationMode ? 'is-on' : ''}`}
                        onClick={(e) => {
                          e.stopPropagation();
                          handleReturnToListenMode();
                        }}
                        title="正常持诵与跟听视图"
                      >
                        <span>持诵</span>
                      </button>

                      <button
                        id="theater-chant-toggle-btn"
                        type="button"
                        role="switch"
                        aria-checked={chantingMode}
                        aria-label={
                          chantingMode
                            ? '念诵中，点击返回持诵视图'
                            : '开启语音识别念诵模式'
                        }
                        className={`theater-chant-top-switch theater-mode-seg-btn is-chant ${chantingMode ? 'is-on' : ''}`}
                        onClick={(e) => {
                          e.stopPropagation();
                          handleToggleChantingMode();
                        }}
                        title={
                          chantingMode
                            ? '念诵中 · 点击返回正常持诵视图'
                            : '语音跟诵模式：念到哪字高亮哪字、自动切句并支持录制导出'
                        }
                      >
                        {chantingMode && chantingPhase === 'listening' ? (
                          <span className="chant-live-dot" aria-hidden="true" />
                        ) : (
                          <Mic size={12} className="theater-mode-seg-icon" aria-hidden="true" />
                        )}
                        <span>念诵</span>
                      </button>

                      <button
                        id="theater-recite-toggle-btn"
                        type="button"
                        role="switch"
                        aria-checked={recitationMode}
                        aria-label={
                          recitationMode
                            ? '背诵中，点击返回持诵视图'
                            : '开启闪卡背诵模式'
                        }
                        className={`theater-recite-top-switch theater-mode-seg-btn is-recite ${recitationMode ? 'is-on' : ''}`}
                        onClick={(e) => {
                          e.stopPropagation();
                          handleToggleRecitationMode();
                        }}
                        title={
                          recitationMode
                            ? '背诵中 · 点击返回正常持诵视图'
                            : '闪卡背诵模式：逐行倒计时记忆与拖字拼背'
                        }
                      >
                        <Sparkles size={12} className="theater-mode-seg-icon" aria-hidden="true" />
                        <span>背诵</span>
                      </button>
                    </div>
                  </div>
                )}

                {/* Top-right serene utility actions */}
                <div className="theater-fs-top-right">
                  {activeCardKind !== 'image-folio' && activeCardMeta.hasImageFolios && (
                    <button
                      id="theater-toggle-folio-gallery-btn"
                      type="button"
                      className={`theater-fs-pill-btn ${stageMediaViewMode === 'folios' ? 'is-active' : ''}`}
                      onClick={(e) => {
                        e.stopPropagation();
                        setStageMediaViewMode((m) => (m === 'folios' ? 'auto' : 'folios'));
                      }}
                      title="切换查看本条古写本 / 图像部 IIIF 高清图卷"
                    >
                      <ImageIcon size={13} aria-hidden="true" />
                      <span>
                        {stageMediaViewMode === 'folios'
                          ? activeCardKind === 'mantra'
                            ? '返回梵音'
                            : '返回原典'
                          : '高清图卷'}
                      </span>
                    </button>
                  )}

                  <button
                    id="theater-mobile-search-btn"
                    type="button"
                    className="theater-mobile-icon-btn theater-fs-mobile-only"
                    onClick={() => setSearchOpen(true)}
                    aria-label="搜索经咒"
                  >
                    <Search size={16} />
                  </button>

                  <button
                    id="btn-switch-to-scriptorium"
                    type="button"
                    className="theater-fs-pill-btn"
                    onClick={() => onSwitchToScriptorium('canon-reader')}
                    title="切换藏经阁三栏精读"
                  >
                    <BookOpen size={13} />
                    <span>精读</span>
                  </button>

                  <button
                    id="theater-theme-toggle-btn"
                    type="button"
                    className="theater-fs-circle-btn"
                    onClick={onToggleTheme}
                    title={theme === 'dark' ? '切换宣纸朱砂浅色剧场' : '切换绀纸泥金暗黑剧场'}
                    aria-label={theme === 'dark' ? '切换浅色模式' : '切换深色模式'}
                  >
                    {theme === 'dark' ? <Sun size={15} /> : <Moon size={15} />}
                  </button>
                </div>
              </div>

              {/* Mobile Dim Backdrop for Slide-Up Douyin Bottom Sheets (Layers / Acoustic / Speed / Mode Settings / Mantras) */}
              {(mobileLayerSheetOpen ||
                modeSettingsOpen ||
                acousticOpen ||
                rateMenuOpen ||
                mantraQuickPopoverOpen) && (
                <div
                  className="theater-mobile-sheet-backdrop"
                  aria-hidden="true"
                  onClick={(e) => {
                    e.stopPropagation();
                    setMobileLayerSheetOpen(false);
                    setModeSettingsOpen(false);
                    setAcousticOpen(false);
                    setRateMenuAnchor(null);
                    setMantraQuickPopoverOpen(false);
                  }}
                />
              )}

              {/* Left-Edge Floating Rainbow Verse Blocks (Hover: 第几句 + 对应内容; Click: Direct Jump) */}
              {!isUniversalMediaStageActive &&
                stageEntry.verses.length > 0 &&
                !(playlist.length === 0 && channel === 'bookmarks') && (
                <TheaterLeftRainbowVerseRail
                  verses={stageEntry.verses}
                  activeVerseIdx={effectiveDisplayVerseIdx}
                  stageLayers={effectiveStageLayers}
                  theme={theme}
                  isParallelDesktop={isParallelDesktop}
                  onSeekVerse={handleSeekVerse}
                  rainbowPlan={rainbowRailPlan}
                  externalHoveredSlotIndex={
                    overrideScrubberHoveredSlotIndex !== undefined
                      ? overrideScrubberHoveredSlotIndex
                      : scrubberHoveredSlotIdx
                  }
                  externalHoverDragging={isScrubberDragging}
                  onHoverSlotChange={setRailHoveredSlotIdx}
                  overrideHoveredSlotIndex={overrideRainbowHoveredSlotIndex}
                  hidePreviewFromVerseIdx={
                    recitationMode
                      ? isMultiColumnContentVisible(effectiveRecitationSession)
                        ? effectiveDisplayVerseIdx + 1
                        : effectiveDisplayVerseIdx
                      : null
                  }
                />
              )}

              {/* Unified Minimalist Script Layers & Layout Popover (Desktop: floating card above dock; Mobile: slide-up sheet) */}
              {!isUniversalMediaStageActive && !isParallelDesktop && !isSingleLayerCard && visibleStackedLayerDefs.length > 1 && (
                <div
                  id="theater-layer-switches-rail"
                  className={`theater-layer-switches-rail is-minimal-popover ${mobileLayerSheetOpen ? 'is-mobile-sheet-open' : ''}`}
                  role="group"
                  aria-label="文字层显示开关"
                  onClick={(e) => e.stopPropagation()}
                  onPointerDown={(e) => e.stopPropagation()}
                >
                  <div className="theater-layer-sheet-grabber" aria-hidden="true" />
                  <div className="theater-layer-sheet-head">
                    <div className="theater-layer-sheet-title">
                      <Layers size={14} aria-hidden="true" />
                      <span>文字与排版</span>
                      <span className="theater-layer-sheet-badge">
                        {visibleStackedLayerDefs.filter((d) => effectiveStageLayers[d.key]).length}/
                        {visibleStackedLayerDefs.length}
                      </span>
                    </div>
                    <button
                      type="button"
                      className="theater-popover-close"
                      onClick={() => setMobileLayerSheetOpen(false)}
                      aria-label="关闭文字层面板"
                    >
                      <X size={14} />
                    </button>
                  </div>
                  <p className="theater-layer-sheet-hint">拖动排序 · 第一项为主字体与发音</p>
                  <div ref={layerListGridRef} className="theater-layer-sheet-grid">
                    {visibleStackedLayerDefs.map((def, idx) => {
                      const isOn = effectiveStageLayers[def.key];
                      const canCopy = entryLayerCopyable[def.id];
                      const isCopied = copiedLayerNotice?.layerId === def.id;
                      const isPrimaryRow = Boolean(isOn && primaryActiveLayer === def.id);
                      const primaryBadgeText =
                        def.id === 'tibetan'
                          ? '主 · 藏音'
                          : def.id === 'classical' && isHanAudioCard
                            ? '主 · 汉音'
                            : '主 · 梵音';
                      const isDragging = draggingLayerId === def.id;
                      const isDragOver = dragOverLayerId === def.id && draggingLayerId !== def.id;
                      return (
                        <div
                          key={def.id}
                          draggable
                          data-layer-row-id={def.id}
                          data-layer-row-idx={idx}
                          className={`theater-switch-with-copy is-mobile-rail-pair is-layer-${def.id} ${isOn ? 'is-on' : 'is-off'} ${isPrimaryRow ? 'is-primary-layer' : ''} ${isDragging ? 'is-dragging' : ''} ${isDragOver ? 'is-drag-over' : ''}`}
                          onDragStart={(e) => {
                            setDraggingLayerId(def.id);
                            setDragOverLayerId(def.id);
                            try {
                              e.dataTransfer.effectAllowed = 'move';
                              e.dataTransfer.setData('text/plain', def.id);
                            } catch {
                              // ignore in restricted environments
                            }
                          }}
                          onDragOver={(e) => {
                            e.preventDefault();
                            if (dragOverLayerId !== def.id) {
                              setDragOverLayerId(def.id);
                            }
                          }}
                          onDrop={(e) => {
                            e.preventDefault();
                            e.stopPropagation();
                            const droppedId = (draggingLayerId ||
                              e.dataTransfer.getData('text/plain')) as TheaterScriptLayerId;
                            if (droppedId) {
                              handleReorderStageLayer(droppedId, idx);
                            }
                            setDraggingLayerId(null);
                            setDragOverLayerId(null);
                          }}
                          onDragEnd={() => {
                            setDraggingLayerId(null);
                            setDragOverLayerId(null);
                          }}
                        >
                          <button
                            type="button"
                            className="theater-layer-drag-handle"
                            aria-label={`拖动排序${def.label}文字层`}
                            title="按住上下拖动调整顺序，拖到第一项设为默认主字体与发音"
                            onPointerDown={(e) => {
                              e.stopPropagation();
                              pointerDragLayerRef.current = {
                                fromId: def.id,
                                pointerId: e.pointerId,
                                active: true,
                              };
                              setDraggingLayerId(def.id);
                              setDragOverLayerId(def.id);
                              try {
                                e.currentTarget.setPointerCapture(e.pointerId);
                              } catch {
                                // ignore if unsupported
                              }
                            }}
                            onPointerMove={(e) => {
                              const drag = pointerDragLayerRef.current;
                              if (!drag || !drag.active || drag.pointerId !== e.pointerId) return;
                              e.stopPropagation();
                              const grid = layerListGridRef.current;
                              if (!grid) return;
                              const rows = Array.from(
                                grid.querySelectorAll<HTMLElement>('[data-layer-row-id]')
                              );
                              for (const row of rows) {
                                const rect = row.getBoundingClientRect();
                                if (e.clientY >= rect.top && e.clientY <= rect.bottom) {
                                  const hoverId = row.dataset.layerRowId as TheaterScriptLayerId | undefined;
                                  if (hoverId && hoverId !== dragOverLayerId) {
                                    setDragOverLayerId(hoverId);
                                  }
                                  break;
                                }
                              }
                            }}
                            onPointerUp={(e) => {
                              const drag = pointerDragLayerRef.current;
                              if (!drag || !drag.active || drag.pointerId !== e.pointerId) return;
                              e.stopPropagation();
                              const grid = layerListGridRef.current;
                              let targetIdx = idx;
                              if (grid) {
                                const rows = Array.from(
                                  grid.querySelectorAll<HTMLElement>('[data-layer-row-id]')
                                );
                                for (let rIdx = 0; rIdx < rows.length; rIdx++) {
                                  const rect = rows[rIdx].getBoundingClientRect();
                                  if (e.clientY <= rect.bottom || rIdx === rows.length - 1) {
                                    targetIdx = rIdx;
                                    break;
                                  }
                                }
                              }
                              handleReorderStageLayer(drag.fromId, targetIdx);
                              pointerDragLayerRef.current = null;
                              setDraggingLayerId(null);
                              setDragOverLayerId(null);
                            }}
                            onPointerCancel={() => {
                              pointerDragLayerRef.current = null;
                              setDraggingLayerId(null);
                              setDragOverLayerId(null);
                            }}
                          >
                            <GripVertical size={13} aria-hidden="true" />
                          </button>
                          <button
                            id={`theater-layer-toggle-${def.id}`}
                            type="button"
                            role="switch"
                            aria-checked={isOn}
                            aria-label={`${isOn ? '关闭' : '开启'}${def.label}文字层`}
                            title={`点击${isOn ? '隐藏' : '显示'}${def.label}`}
                            className={`theater-layer-edge-toggle is-layer-${def.id} ${isOn ? 'is-on' : 'is-off'}`}
                            onPointerDown={(e) => e.stopPropagation()}
                            onClick={(e) => {
                              e.stopPropagation();
                              handleToggleStageLayer(def.key);
                            }}
                          >
                            <span className="theater-layer-ink-dot" aria-hidden="true" />
                            <span className="theater-layer-switch-label">{def.label}</span>
                            {isPrimaryRow && (
                              <span className="theater-layer-primary-badge">{primaryBadgeText}</span>
                            )}
                          </button>
                          {canCopy && (
                            <button
                              id={`theater-layer-copy-${def.id}`}
                              type="button"
                              className={`theater-layer-copy-btn is-mobile-icon-only is-layer-${def.id} ${isCopied ? 'is-copied' : ''}`}
                              aria-label={`复制全部${def.label}内容`}
                              title={
                                isCopied
                                  ? `已复制全部${def.label}内容`
                                  : `复制全部${def.label}内容（全卷 ${stageEntry.verses.length} 句）`
                              }
                              onPointerDown={(e) => e.stopPropagation()}
                              onClick={(e) => {
                                e.stopPropagation();
                                void handleCopyStageLayerAll(def.id, def.label);
                              }}
                            >
                              {isCopied ? (
                                <Check size={12} aria-hidden="true" />
                              ) : (
                                <Copy size={12} aria-hidden="true" />
                              )}
                            </button>
                          )}
                        </div>
                      );
                    })}
                    {canUseParallelDesktop && (
                      <div className="theater-layer-parallel-slot">
                        <span className="theater-layer-layout-divider" aria-hidden="true" />
                        <div className="theater-layer-layout-row">
                          <span className="theater-layer-layout-heading">排版视图</span>
                          <button
                            id="theater-parallel-toggle-btn"
                            type="button"
                            role="switch"
                            aria-checked={false}
                            aria-label="开启桌面多列并排显示"
                            title="切换多列并排对照显示各文字层（当前：多行合一悉昙与上下标注）"
                            className="theater-layer-edge-toggle is-layer-parallel-mode is-off"
                            onPointerDown={(e) => e.stopPropagation()}
                            onClick={(e) => {
                              e.stopPropagation();
                              setMobileLayerSheetOpen(false);
                              handleToggleDesktopParallel();
                            }}
                          >
                            <span className="theater-layout-seg-opt is-active">合一标注</span>
                            <span className="theater-layout-seg-opt">
                              <LayoutGrid size={11} className="theater-layer-parallel-icon" aria-hidden="true" />
                              <span className="theater-layer-switch-label">多列</span>
                            </span>
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                </div>
              )}

              {/* Subtle Floating Copy Toast Confirmation */}
              {copiedLayerNotice && (
                <div
                  id="theater-layer-copy-toast"
                  className="theater-layer-copy-toast"
                  role="status"
                  aria-live="polite"
                >
                  <Check size={13} aria-hidden="true" />
                  <span>
                    已复制全部「{copiedLayerNotice.label}」内容（共 {copiedLayerNotice.verseCount} 句）
                  </span>
                </div>
              )}

              {/* Subtle Floating Whole-Sutra Mantra Jump Confirmation */}
              {!copiedLayerNotice && mantraJumpNotice && (
                <div
                  id="theater-mantra-jump-toast"
                  className="theater-layer-copy-toast"
                  role="status"
                  aria-live="polite"
                >
                  <Sparkles size={13} aria-hidden="true" />
                  <span>{mantraJumpNotice}</span>
                </div>
              )}

              {/* MV Seek Crosshair Guide shown while dragging lyrics vertically */}
              {isMvDragging && (stageEntry.verses.length > 1 || focalSegmentCount > 1) && (
                <div className="theater-mv-seek-guide" role="status" aria-live="polite">
                  <span className="theater-mv-seek-line" aria-hidden="true" />
                  <span className="theater-mv-seek-pill">
                    <Play size={10} fill="currentColor" aria-hidden="true" />
                    <span>
                      松手定位至 第 {effectiveDisplayVerseIdx + 1} / {stageEntry.verses.length} 句
                      {focalSegmentCount > 1
                        ? ` · ${clampedDisplaySegmentIdx + 1}/${focalSegmentCount} 段`
                        : ''}
                    </span>
                  </span>
                </div>
              )}

              {/* Center Douyin Video Card Stage: IIIF Image Folio Gallery OR Unified Native Lyrics Stage (Mantra + Classical Han + Multilingual Primary Source) */}
              <div
                className={`theater-stage-center-viewport ${isParallelDesktop ? 'is-parallel-desktop' : ''} ${isUniversalMediaStageActive ? 'is-universal-stage is-douyin-photo-mode' : ''}`}
                data-stage-layout={stageLayoutMode}
                data-card-kind={activeCardKind}
                style={
                  isParallelDesktop && !isUniversalMediaStageActive
                    ? ({
                        '--th-parallel-cols': parallelColumnsLayout.gridTemplateColumns,
                      } as React.CSSProperties)
                    : undefined
                }
              >
                {isUniversalMediaStageActive ? (
                  <TheaterUniversalMediaStage
                    entry={currentEntry}
                    forceKind="image-folio"
                    onReturnToMantraStage={
                      activeCardKind !== 'image-folio' && stageMediaViewMode === 'folios'
                        ? () => setStageMediaViewMode('auto')
                        : undefined
                    }
                    onOpenOriginalDrawer={
                      hasReadableSource ? () => setDrawerTab('original') : undefined
                    }
                    autoAdvance={autoAdvance}
                    onNaturalComplete={() => {
                      if (autoAdvance && nextEntry) {
                        goNextRef.current();
                      }
                    }}
                  />
                ) : (
                <section
                  className={`theater-lyrics-stage-pane ${isParallelDesktop ? 'is-parallel-desktop' : ''} ${isSingleLayerCard ? 'is-single-layer-card' : ''}`}
                  aria-label="持诵词幕主舞台"
                >
                  {/* Wide Desktop: Stationary Whisper Slot + Single-Row Top Switches (omitted automatically when only 1 layer exists!) */}
                  {isParallelDesktop && (
                    <div
                      className={
                        isSingleLayerCard
                          ? 'theater-parallel-header-shell is-single-layer-only'
                          : 'theater-parallel-header-shell'
                      }
                      onClick={(e) => e.stopPropagation()}
                      onPointerDown={(e) => e.stopPropagation()}
                    >
                      <div className="theater-parallel-whisper-slot">
                        {chantingMode ? (
                          renderChantingWhisper()
                        ) : recitationMode ? (() => {
                          const reqLayers = getRequiredRecallLayers(activeMultiColumnCard);
                          const solvedCount = reqLayers.filter(
                            (id) => effectiveRecitationSession.columns[id]?.isCorrect
                          ).length;
                          return (
                            <div
                              id="theater-recite-whisper"
                              className="theater-live-halo is-idle is-recite-whisper"
                              role="status"
                            >
                              <Sparkles size={12} aria-hidden="true" />
                              <span>
                                {effectiveRecitationSession.phase === 'memorizing'
                                  ? `记忆倒计时 ${formatRecitationCountdown(effectiveRecitationSession.remainingMs)} · 轻触屏幕停止并隐藏`
                                  : effectiveRecitationSession.phase === 'paused'
                                    ? effectiveRecitationSession.pausedFrom === 'memorizing'
                                      ? `已停止（剩 ${formatRecitationCountdown(effectiveRecitationSession.remainingMs)}）· 轻触屏幕重新显示并继续`
                                      : '已暂停 · 可直接拖字入框或轻触屏幕继续'
                                      : effectiveRecitationSession.phase === 'recalling'
                                        ? `拖动下方各列文字入框（${solvedCount}/${Math.max(1, reqLayers.length)} 列）· 点击列标题可隐藏对应列`
                                        : effectiveRecitationSession.phase === 'correct'
                                          ? '背诵正确！正在切换下一行…'
                                          : effectiveRecitationSession.phase === 'completed'
                                            ? '全篇背诵通关！轻触屏幕可再背一遍'
                                            : '轻触屏幕开始背诵 · 点击列标题可自由切换背诵文字'}
                              </span>
                            </div>
                          );
                        })() : (
                          mvVerseWindow.length > 0 &&
                          !(playlist.length === 0 && channel === 'bookmarks') && (
                            <TheaterStatusWhisper
                              isPlaying={effectiveIsPlaying}
                              isLoadingAudio={effectiveIsLoadingAudio}
                              audioUnlocked={audioUnlocked}
                              hasMultipleVerses={stageEntry.verses.length > 1 || focalSegmentCount > 1}
                              autoplayBlocked={!isHanAudioCard && Boolean(playbackState.autoplayBlocked)}
                              playbackError={isHanAudioCard ? hanPlaybackState.error : playbackState.error}
                              sanskritApiModelProgress={sanskritApiModelProgress}
                              compact={false}
                              loadingText={
                                isHanAudioCard
                                  ? hanPlaybackState.modelProgress.status === 'downloading'
                                    ? `正在缓存 48kHz 古汉播音模型 ${hanPlaybackState.modelProgress.percent}%…`
                                    : '正在合成 48kHz 古汉播音…'
                                  : undefined
                              }
                              idleText={
                                isHanAudioCard
                                  ? stageEntry.verses.length > 1
                                    ? '轻触开启 48kHz 古汉正音 · 拖动词幕选句 · 滚轮/上下滑换经'
                                    : '轻触开启 48kHz 古汉正音 · 滚轮/上下滑切换经典'
                                  : isTibetanAudioCard
                                    ? '轻触开启 48kHz 藏音持诵 · 拖动词幕选句 · 滚轮/上下滑换经'
                                    : isSourceAutoReadCard
                                      ? '轻触开启自动翻句 · 拖动词幕选句 · 滚轮/上下滑切换原典'
                                      : undefined
                              }
                            />
                          )
                        )}
                      </div>

                      {!isSingleLayerCard && parallelColumnsLayout.availableColumns.length > 1 && (
                        <div
                          id="theater-layer-switches-rail"
                          className={`theater-layer-switches-rail is-parallel-top-row ${parallelColumnsLayout.expandedCount === 0 ? 'is-all-compact' : ''} is-cols-${Math.min(6, Math.max(1, parallelColumnsLayout.expandedCount))}`}
                          role="group"
                          aria-label="文字层显示开关"
                          data-layout-mode="parallel"
                          data-expanded-cols={parallelColumnsLayout.expandedCount}
                          onClick={(e) => e.stopPropagation()}
                          onPointerDown={(e) => e.stopPropagation()}
                        >
                          {(parallelColumnsLayout.collapsedColumns.length > 0 || canUseParallelDesktop) && (
                            <div
                              className="theater-parallel-off-tray"
                              aria-label="文字层布局与未展开开关"
                            >
                              {parallelColumnsLayout.collapsedColumns.map((col) => {
                                const canCopy = entryLayerCopyable[col.id];
                                const isCopied = copiedLayerNotice?.layerId === col.id;
                                return (
                                  <div
                                    key={col.id}
                                    className="theater-switch-with-copy is-tray-pair"
                                  >
                                    <button
                                      id={`theater-layer-toggle-${col.id}`}
                                      type="button"
                                      role="switch"
                                      aria-checked={col.isOn}
                                      aria-label={`${col.isOn ? '关闭' : '开启'}${col.label}文字层`}
                                      title={`点击${col.isOn ? '隐藏' : '展开'}${col.label}列`}
                                      className={`theater-layer-edge-toggle is-parallel-tray-toggle is-layer-${col.id} ${col.isOn ? 'is-on' : 'is-off'}`}
                                      onPointerDown={(e) => e.stopPropagation()}
                                      onClick={(e) => {
                                        e.stopPropagation();
                                        handleToggleStageLayer(col.key);
                                      }}
                                    >
                                      <span className="theater-layer-ink-dot" aria-hidden="true" />
                                      <span className="theater-layer-switch-label">+{col.label}</span>
                                    </button>
                                    {canCopy && (
                                      <button
                                        id={`theater-layer-copy-${col.id}`}
                                        type="button"
                                        className={`theater-layer-copy-btn is-tray-copy is-layer-${col.id} ${isCopied ? 'is-copied' : ''}`}
                                        aria-label={`复制全部${col.label}内容`}
                                        title={
                                          isCopied
                                            ? `已复制全部${col.label}内容`
                                            : `复制全部${col.label}内容（全卷 ${stageEntry.verses.length} 句）`
                                        }
                                        onPointerDown={(e) => e.stopPropagation()}
                                        onClick={(e) => {
                                          e.stopPropagation();
                                          void handleCopyStageLayerAll(col.id, col.label);
                                        }}
                                      >
                                        {isCopied ? (
                                          <Check size={11} aria-hidden="true" />
                                        ) : (
                                          <Copy size={11} aria-hidden="true" />
                                        )}
                                      </button>
                                    )}
                                  </div>
                                );
                              })}
                              {canUseParallelDesktop && (
                                <div className="theater-layer-parallel-slot">
                                  {parallelColumnsLayout.collapsedColumns.length > 0 && (
                                    <span
                                      className="theater-layer-layout-divider is-tray-divider"
                                      aria-hidden="true"
                                    />
                                  )}
                                  <button
                                    id="theater-parallel-toggle-btn"
                                    type="button"
                                    role="switch"
                                    aria-checked={true}
                                    aria-label="关闭桌面多列显示，恢复多行合一"
                                    title="关闭多列并排，恢复多行合一悉昙与上下标注视图"
                                    className="theater-layer-edge-toggle is-parallel-tray-toggle is-layer-parallel-mode is-on"
                                    onPointerDown={(e) => e.stopPropagation()}
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      handleToggleDesktopParallel();
                                    }}
                                  >
                                    <LayoutGrid
                                      size={11}
                                      className="theater-layer-parallel-icon"
                                      aria-hidden="true"
                                    />
                                    <span className="theater-layer-switch-label">多列 · 切回合一</span>
                                  </button>
                                </div>
                              )}
                            </div>
                          )}

                          {parallelColumnsLayout.expandedColumns.length > 0 && (
                            <div
                              className={`theater-parallel-active-switches-grid is-cols-${Math.min(6, Math.max(1, parallelColumnsLayout.expandedCount))}`}
                            >
                              {parallelColumnsLayout.expandedColumns.map((col) => {
                                const canCopy = entryLayerCopyable[col.id];
                                const isCopied = copiedLayerNotice?.layerId === col.id;
                                const mergedRubyCol =
                                  col.id === 'siddham' ? parallelColumnsLayout.rubyMergedColumn : null;
                                const canCopyMerged = mergedRubyCol
                                  ? entryLayerCopyable[mergedRubyCol.id]
                                  : false;
                                const isMergedCopied = mergedRubyCol
                                  ? copiedLayerNotice?.layerId === mergedRubyCol.id
                                  : false;
                                return (
                                  <div
                                    key={col.id}
                                    className={`theater-parallel-switch-cell is-layer-${col.id} is-on is-expanded ${mergedRubyCol ? 'has-merged-iast-ruby' : ''}`}
                                    data-col-layer={col.id}
                                    data-col-expanded="true"
                                  >
                                    <div className="theater-switch-with-copy is-header-pair">
                                      <button
                                        id={`theater-layer-toggle-${col.id}`}
                                        type="button"
                                        role="switch"
                                        aria-checked={true}
                                        aria-label={`关闭${col.label}文字层`}
                                        title={`点击隐藏${col.label}列`}
                                        className={`theater-layer-edge-toggle is-parallel-header-toggle is-layer-${col.id} is-on`}
                                        onPointerDown={(e) => e.stopPropagation()}
                                        onClick={(e) => {
                                          e.stopPropagation();
                                          handleToggleStageLayer(col.key);
                                        }}
                                      >
                                        <span className="theater-layer-ink-dot" aria-hidden="true" />
                                        <span className="theater-layer-switch-label">{col.label}</span>
                                      </button>
                                      <button
                                        id={`theater-layer-copy-${col.id}`}
                                        type="button"
                                        disabled={!canCopy}
                                        className={`theater-layer-copy-btn is-header-copy is-layer-${col.id} ${isCopied ? 'is-copied' : ''}`}
                                        aria-label={`复制全部${col.label}内容`}
                                        title={
                                          !canCopy
                                            ? `当前经咒暂无${col.label}内容`
                                            : isCopied
                                              ? `已复制全部${col.label}内容`
                                              : `复制全部${col.label}内容（全卷 ${stageEntry.verses.length} 句）`
                                        }
                                        onPointerDown={(e) => e.stopPropagation()}
                                        onClick={(e) => {
                                          e.stopPropagation();
                                          void handleCopyStageLayerAll(col.id, col.label);
                                        }}
                                      >
                                        {isCopied ? (
                                          <Check size={11} aria-hidden="true" />
                                        ) : (
                                          <Copy size={11} aria-hidden="true" />
                                        )}
                                      </button>
                                      {mergedRubyCol && (
                                        <>
                                          <button
                                            id={`theater-layer-toggle-${mergedRubyCol.id}`}
                                            type="button"
                                            role="switch"
                                            aria-checked={true}
                                            aria-label={`关闭${mergedRubyCol.label}头顶注音`}
                                            title="IAST 正以拼音形式标注于悉昙字头顶 · 点击关闭"
                                            className={`theater-layer-edge-toggle is-parallel-header-toggle is-ruby-companion is-layer-${mergedRubyCol.id} is-on`}
                                            onPointerDown={(e) => e.stopPropagation()}
                                            onClick={(e) => {
                                              e.stopPropagation();
                                              handleToggleStageLayer(mergedRubyCol.key);
                                            }}
                                          >
                                            <span className="theater-layer-ink-dot" aria-hidden="true" />
                                            <span className="theater-layer-switch-label">
                                              {mergedRubyCol.label}注音
                                            </span>
                                          </button>
                                          {canCopyMerged && (
                                            <button
                                              id={`theater-layer-copy-${mergedRubyCol.id}`}
                                              type="button"
                                              className={`theater-layer-copy-btn is-tray-copy is-layer-${mergedRubyCol.id} ${isMergedCopied ? 'is-copied' : ''}`}
                                              aria-label={`复制全部${mergedRubyCol.label}内容`}
                                              title={
                                                isMergedCopied
                                                  ? `已复制全部${mergedRubyCol.label}内容`
                                                  : `复制全部${mergedRubyCol.label}内容（全卷 ${stageEntry.verses.length} 句）`
                                              }
                                              onPointerDown={(e) => e.stopPropagation()}
                                              onClick={(e) => {
                                                e.stopPropagation();
                                                void handleCopyStageLayerAll(
                                                  mergedRubyCol.id,
                                                  mergedRubyCol.label
                                                );
                                              }}
                                            >
                                              {isMergedCopied ? (
                                                <Check size={11} aria-hidden="true" />
                                              ) : (
                                                <Copy size={11} aria-hidden="true" />
                                              )}
                                            </button>
                                          )}
                                        </>
                                      )}
                                    </div>
                                  </div>
                                );
                              })}
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                  )}

                  <div
                    id="theater-mv-lyrics-viewport"
                    className={`theater-lyrics-canvas ${isParallelDesktop ? 'is-parallel-canvas' : ''} ${stageEntry.verses.length > 1 || focalSegmentCount > 1 ? 'is-mv-draggable' : ''} ${isMvDragging ? 'is-dragging' : ''} ${mvDragModeMobile ? 'is-mobile-mv-mode' : ''}`}
                    onPointerDown={handleMvPointerDown}
                    onPointerMove={handleMvPointerMove}
                    onPointerUp={(e) => finishMvDrag(e, true)}
                    onPointerCancel={(e) => finishMvDrag(e, false)}
                    style={
                      dragOffsetY !== 0 || mvDragDeltaY !== 0
                        ? {
                            transform: `translate3d(0, ${dragOffsetY + mvDragDeltaY}px, 0)`,
                            transition: 'none',
                          }
                        : undefined
                    }
                  >
                    {playlist.length === 0 && channel === 'bookmarks' ? (
                      <div className="theater-empty-state">
                        <Heart size={32} opacity={0.45} />
                        <h3>还没有收藏的经咒</h3>
                        <p>双击画面或轻点右侧 ❤️ 即可收藏常诵经咒</p>
                        <button
                          type="button"
                          className="btn-scholarly primary is-pill-cta"
                          onClick={(e) => {
                            e.stopPropagation();
                            handlePickChannel('recommend', false);
                          }}
                        >
                          回到精选首页
                        </button>
                      </div>
                    ) : activeStageItems.length === 0 ? (
                      <div className="theater-verse-focal">
                        <div className="theater-focal-classical">{displayTitle.shortTitle}</div>
                        <div className="theater-focal-meaning">
                          {isHydratingFullText
                            ? '正在加载大藏经原典正文…'
                            : currentEntry.meritsAndSummaryZh || '正在从云端经库加载原典经句…'}
                        </div>
                      </div>
                    ) : (
                      <>
                        {/* Mobile/Narrow: Quiet idle/loading whisper (or chanting / recitation status) inside lyrics canvas */}
                        {!isParallelDesktop &&
                          (chantingMode ? (
                            renderChantingWhisper()
                          ) : recitationMode ? (
                            <div
                              id="theater-recite-whisper"
                              className="theater-live-halo is-idle is-recite-whisper"
                              role="status"
                            >
                              <Sparkles size={11} aria-hidden="true" />
                              <span>
                                {effectiveRecitationSession.phase === 'memorizing'
                                  ? `倒计时 ${formatRecitationCountdown(effectiveRecitationSession.remainingMs)} · 点屏停止`
                                  : effectiveRecitationSession.phase === 'paused'
                                    ? effectiveRecitationSession.pausedFrom === 'memorizing'
                                      ? `已停止（剩 ${formatRecitationCountdown(effectiveRecitationSession.remainingMs)}）· 点屏继续`
                                      : '已暂停 · 可继续拖字或点屏恢复'
                                    : effectiveRecitationSession.phase === 'recalling'
                                      ? '将下方打乱文字拖入上方对应方框'
                                      : effectiveRecitationSession.phase === 'correct'
                                        ? '背诵正确！即将切换下一行…'
                                        : '轻触开始背诵 · 点「字层」切换对应层'}
                              </span>
                            </div>
                          ) : (
                            <TheaterStatusWhisper
                              isPlaying={effectiveIsPlaying}
                              isLoadingAudio={effectiveIsLoadingAudio}
                              audioUnlocked={audioUnlocked}
                              hasMultipleVerses={stageEntry.verses.length > 1 || focalSegmentCount > 1}
                              autoplayBlocked={!isHanAudioCard && Boolean(playbackState.autoplayBlocked)}
                              playbackError={isHanAudioCard ? hanPlaybackState.error : playbackState.error}
                              sanskritApiModelProgress={sanskritApiModelProgress}
                              compact={!isWideDesktopUnified}
                              loadingText={
                                isHanAudioCard
                                  ? hanPlaybackState.modelProgress.status === 'downloading'
                                    ? `正在缓存古汉播音模型 ${hanPlaybackState.modelProgress.percent}%…`
                                    : '正在合成 48kHz 古汉播音…'
                                  : undefined
                              }
                              idleText={
                                isHanAudioCard
                                  ? '轻触开启 48kHz 古汉正音 · 上下滑换经'
                                  : isTibetanAudioCard
                                    ? '轻触开启 48kHz 藏音持诵 · 上下滑换经'
                                    : isSourceAutoReadCard
                                      ? '轻触开启自动翻句 · 上下滑切换原典'
                                      : audioUnlocked
                                        ? '轻触继续持诵 · 上下滑换咒 · 左右滑换句'
                                        : '轻触开启 48kHz 梵音 · 上下滑换咒'
                              }
                            />
                          ))}

                        {/* Semantic Single-Line Draggable MV Lyrics Flow (3-zone balanced layout; 2-slot alternating ping-pong buffer in chanting mode) */}
                        {(() => {
                          const focalItem =
                            activeStageItems.find((it) => it.distance === 0) || null;
                          const anchorMatchesFocal = Boolean(
                            chantingPairAnchor &&
                              focalItem &&
                              chantingPairAnchor.activeSegKey === focalItem.segment.key
                          );
                          const activeChantSlot: 0 | 1 = anchorMatchesFocal
                            ? chantingPairAnchor!.activeSlot
                            : canonicalActiveChantSlot;
                          const [pingPongRow0, pingPongRow1] = resolvePingPongRows({
                            activeItem: focalItem,
                            nextItem: chantingNextGhostItem,
                            activeSlot: activeChantSlot,
                            row0SwapTick: anchorMatchesFocal
                              ? chantingPairAnchor!.row0SwapTick
                              : 0,
                            row1SwapTick: anchorMatchesFocal
                              ? chantingPairAnchor!.row1SwapTick
                              : 0,
                            lastSwappedSlot: anchorMatchesFocal
                              ? chantingPairAnchor!.lastSwappedSlot
                              : null,
                          });
                          const hasSecondSlot = Boolean(chantingNextGhostItem || activeChantSlot === 1);
                          const prevGhosts = activeStageItems.filter((it) => it.distance < 0);
                          const maxNextGhosts = isParallelDesktop ? 3 : 5;
                          const nextGhosts = recitationMode
                            ? []
                            : chantingMode
                              ? activeStageItems.filter(
                                  (it) => it.distance > 1 && it.distance <= maxNextGhosts + 1
                                )
                              : activeStageItems.filter(
                                  (it) => it.distance > 0 && it.distance <= maxNextGhosts
                                );

                          const renderStackedGhostButton = (
                            item: (typeof activeStageItems)[number]
                          ) => {
                            const seg = item.segment;
                            const ghostLines = resolveGhostVerseLines(seg.display, effectiveStageLayers);
                            if (ghostLines.length === 0) return null;
                            const absDist = Math.abs(item.distance);
                            const isSameVerse = seg.verseIdx === effectiveDisplayVerseIdx;
                            const isReciteDone =
                              recitationMode && recitationCompletedSegKeys.has(seg.key);
                            const ghostModel = buildUnifiedGlyphLineModel({
                              verse: seg.verse,
                              display: seg.display,
                              plan: seg.plan,
                              layers: effectiveStageLayers,
                              preferredOrder: activeLayerOrder,
                            });
                            const useUnifiedGhost =
                              ghostModel.hasSyllableAlignment &&
                              ghostModel.hierarchy.primaryLayer !== null &&
                              !ghostModel.hierarchy.meaningAsPrimary;
                            const ghostPrimary = ghostModel.hierarchy.primaryLayer;
                            const ghostTopIsIast = ghostModel.hierarchy.topLayer === 'iast';
                            const ghostBottomLayers = ghostModel.hierarchy.bottomLayers;
                            const fallbackGhostLines = ghostModel.hierarchy.meaningOnHover
                              ? ghostLines.filter((l) => l.layerId !== 'meaning')
                              : ghostLines;
                            const useUnifiedTibetanGhost =
                              !useUnifiedGhost &&
                              Boolean(seg.display.tibetan && !seg.display.iast);
                            const useUnifiedHanGhost =
                              !useUnifiedGhost &&
                              !useUnifiedTibetanGhost &&
                              !ghostModel.hierarchy.meaningAsPrimary &&
                              fallbackGhostLines.length === 1 &&
                              fallbackGhostLines[0].layerId === 'classical' &&
                              /[\u3400-\u9FFF\uF900-\uFAFF]/.test(fallbackGhostLines[0].text);
                            const isUnifiedAnyGhost =
                              useUnifiedGhost || useUnifiedHanGhost || useUnifiedTibetanGhost;

                            return (
                              <button
                                key={`${currentEntry.id}-ghost-${seg.key}`}
                                type="button"
                                className={`theater-verse-ghost ${isUnifiedAnyGhost ? 'is-unified-ghost' : ''} ${useUnifiedHanGhost ? 'is-han-unified-ghost' : ''} ${useUnifiedTibetanGhost ? 'is-tibetan-unified-ghost' : ''} ${item.distance < 0 ? 'is-prev' : 'is-next'} is-dist-${Math.min(3, absDist)} ${isSameVerse ? 'is-same-verse-seg' : ''} ${isReciteDone ? 'is-recite-completed' : ''}`}
                                data-ghost-layers={ghostLines.map((l) => l.layerId).join(',')}
                                data-unified-ghost={isUnifiedAnyGhost ? 'true' : undefined}
                                data-han-unified-ghost={useUnifiedHanGhost ? 'true' : undefined}
                                data-tibetan-unified-ghost={useUnifiedTibetanGhost ? 'true' : undefined}
                                data-verse-idx={seg.verseIdx}
                                data-segment-idx={seg.segmentIdx}
                                data-segment-count={seg.segmentCount}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  if (suppressNextTapRef.current) return;
                                  handleSeekStageSegment(seg.verseIdx, seg.segmentIdx);
                                }}
                                title={
                                  seg.segmentCount > 1
                                    ? `点击跳至第 ${seg.verseIdx + 1} 句 · 第 ${seg.segmentIdx + 1}/${seg.segmentCount} 段`
                                    : `点击跳至第 ${seg.verseIdx + 1} 句`
                                }
                              >
                                {useUnifiedGhost && ghostPrimary && ghostPrimary !== 'meaning' ? (() => {
                                  const ghostMeaningGrouping = ghostModel.hierarchy.meaningBelow
                                    ? groupUnifiedAtomsByWordMeaning(
                                        ghostModel.atoms,
                                        ghostModel.fallbackLineMeaning
                                      )
                                    : null;
                                  const hasGhostWordGroups = Boolean(
                                    ghostMeaningGrouping && ghostMeaningGrouping.groups.length > 0
                                  );
                                  const ghostLineBottomLayers = (() => {
                                    if (ghostBottomLayers.length === 0) return [];
                                    const present = ghostBottomLayers.filter((subLayer) =>
                                      ghostModel.atoms.some((a) =>
                                        Boolean((a.textByLayer[subLayer] || '').trim())
                                      )
                                    );
                                    return present.length > 0 ? present : [ghostBottomLayers[0]];
                                  })();
                                  const renderGhostAtomEl = (
                                    atom: (typeof ghostModel.atoms)[number],
                                    suppressWordGap = false
                                  ) => {
                                    const primaryText = atom.textByLayer[ghostPrimary] || '';
                                    const topIast = ghostTopIsIast
                                      ? atom.textByLayer.iast || atom.iastToSpeak
                                      : '';
                                    return (
                                      <span
                                        key={atom.key}
                                        className={`theater-ghost-unified-atom ${!suppressWordGap && atom.needsWordGapBefore ? 'has-word-gap-before' : ''}`}
                                      >
                                        <span
                                          className={`theater-ghost-unified-main is-layer-${ghostPrimary} ${ghostPrimary === 'siddham' ? `siddham-glyph theater-ghost-siddham${ghostTopIsIast ? ' has-iast-ruby' : ''}` : ghostPrimary === 'tibetan' ? 'tibetan-glyph' : ''}`}
                                          data-layer={ghostPrimary}
                                        >
                                          {ghostPrimary !== 'siddham' && ghostTopIsIast && topIast && (
                                            <span className="theater-ghost-top-iast">{topIast}</span>
                                          )}
                                          {ghostPrimary === 'siddham' ? (
                                            primaryText ? (
                                              atom.lastSylIndex > atom.firstSylIndex ? (
                                                <SiddhamStringRuby
                                                  text={primaryText}
                                                  enabled={ghostTopIsIast}
                                                  className="is-ghost-ruby"
                                                />
                                              ) : (
                                                <SiddhamAksharaRuby
                                                  glyph={primaryText}
                                                  fallbackIast={topIast || atom.iastToSpeak}
                                                  enabled={ghostTopIsIast}
                                                  className="is-ghost-ruby"
                                                />
                                              )
                                            ) : (
                                              '\u00A0'
                                            )
                                          ) : ghostPrimary === 'phonetic' ? (
                                            primaryText ? <PhoneticText text={primaryText} /> : '\u00A0'
                                          ) : (
                                            primaryText || '\u00A0'
                                          )}
                                        </span>
                                        {ghostLineBottomLayers.length > 0 && (
                                          <span
                                            className={`theater-ghost-sub-row is-vertical-stack is-sub-count-${ghostLineBottomLayers.length}`}
                                            data-unified-sub-row="true"
                                            data-unified-sub-stack="vertical"
                                          >
                                            {ghostLineBottomLayers.map((subLayer) => {
                                              const subText = atom.textByLayer[subLayer] || '';
                                              return (
                                                <span
                                                  key={subLayer}
                                                  className={`theater-ghost-unified-sub is-ghost-${subLayer}`}
                                                  data-layer={subLayer}
                                                >
                                                  {subText ? (
                                                    subLayer === 'phonetic' ? (
                                                      <PhoneticText text={subText} />
                                                    ) : (
                                                      subText
                                                    )
                                                  ) : (
                                                    '\u00A0'
                                                  )}
                                                </span>
                                              );
                                            })}
                                          </span>
                                        )}
                                      </span>
                                    );
                                  };

                                  return (
                                    <>
                                      <div
                                        className={`theater-ghost-unified-flow is-unified-subs-${ghostBottomLayers.length} ${hasGhostWordGroups ? 'has-word-meaning-groups' : ''}`}
                                        data-unified-primary={ghostPrimary}
                                      >
                                        {hasGhostWordGroups
                                          ? ghostMeaningGrouping!.groups.map((grp) => (
                                              <span
                                                key={grp.key}
                                                className={`theater-ghost-word-group ${grp.needsWordGapBefore ? 'has-word-gap-before' : ''}`}
                                              >
                                                <span className="theater-ghost-word-atoms">
                                                  {grp.atoms.map(({ atom }, localIdx) =>
                                                    renderGhostAtomEl(atom, localIdx === 0)
                                                  )}
                                                </span>
                                                {grp.meaningShort && (
                                                  <span
                                                    className="theater-ghost-word-meaning"
                                                    data-layer="meaning"
                                                    data-inline-meaning="true"
                                                  >
                                                    {grp.meaningShort}
                                                  </span>
                                                )}
                                              </span>
                                            ))
                                          : ghostModel.atoms.map((atom) => renderGhostAtomEl(atom))}
                                      </div>
                                      {!hasGhostWordGroups &&
                                        ghostMeaningGrouping?.lineFallbackMeaning && (
                                          <span
                                            className="theater-ghost-line-meaning"
                                            data-layer="meaning"
                                            data-inline-meaning="true"
                                          >
                                            {ghostMeaningGrouping.lineFallbackMeaning}
                                          </span>
                                        )}
                                    </>
                                  );
                                })() : useUnifiedTibetanGhost && seg.display.tibetan ? (() => {
                                  const ghostTibSyls = analyzeTibetanSyllables(seg.display.tibetan);
                                  const activeGhostTibLayers: TheaterScriptLayerId[] = [];
                                  if (effectiveStageLayers.showTibetan) activeGhostTibLayers.push('tibetan');
                                  if (effectiveStageLayers.showSiddham) activeGhostTibLayers.push('siddham');
                                  if (effectiveStageLayers.showIast) activeGhostTibLayers.push('iast');
                                  if (effectiveStageLayers.showModernPhoneticZh) activeGhostTibLayers.push('phonetic');
                                  if (effectiveStageLayers.showDevanagari) activeGhostTibLayers.push('devanagari');
                                  const ghostTibH = resolveUnifiedLayerHierarchy(
                                    activeGhostTibLayers,
                                    false,
                                    activeLayerOrder
                                  );
                                  const ghostTibPrimary = ghostTibH.primaryLayer;
                                  const showTop = ghostTibH.topLayer === 'iast';
                                  const getGhostTibText = (
                                    syl: (typeof ghostTibSyls)[number],
                                    layerId: TheaterScriptLayerId
                                  ) => {
                                    if (layerId === 'tibetan') return `${syl.leadingMark}${syl.tibetan}${syl.trailingMark}`;
                                    if (layerId === 'siddham') return iastToSiddham(syl.ttsIast);
                                    if (layerId === 'iast') return syl.phoneticLatin;
                                    if (layerId === 'phonetic') return syl.phoneticZh;
                                    if (layerId === 'devanagari') return syl.wylie;
                                    return '';
                                  };
                                  return (
                                    <div
                                      className={`theater-ghost-unified-flow is-tibetan-unified-ghost-flow is-unified-subs-${ghostTibH.bottomLayers.length}`}
                                      data-unified-primary={ghostTibPrimary ?? 'tibetan'}
                                    >
                                      {ghostTibSyls.map((syl, sIdx) => {
                                        const isAfterShad =
                                          sIdx > 0 && /།/.test(ghostTibSyls[sIdx - 1].trailingMark || '');
                                        return (
                                          <span
                                            key={`${seg.key}-gtib-${syl.index}`}
                                            className={`theater-ghost-unified-atom is-tibetan-atom ${isAfterShad ? 'has-word-gap-before' : ''}`}
                                          >
                                            {showTop && (
                                              <span className="theater-ghost-top-iast">
                                                {syl.phoneticLatin}
                                              </span>
                                            )}
                                            {ghostTibPrimary && (
                                              <span
                                                className={`theater-ghost-unified-main is-layer-${ghostTibPrimary} ${ghostTibPrimary === 'tibetan' ? 'tibetan-glyph' : ghostTibPrimary === 'siddham' ? 'siddham-glyph' : ''}`}
                                                data-layer={ghostTibPrimary}
                                              >
                                                {getGhostTibText(syl, ghostTibPrimary)}
                                              </span>
                                            )}
                                            {ghostTibH.bottomLayers.length > 0 && (
                                              <span className="theater-ghost-sub-row is-vertical-stack">
                                                {ghostTibH.bottomLayers.map((subLayer) => (
                                                  <span
                                                    key={subLayer}
                                                    className={`theater-ghost-unified-sub ${subLayer === 'devanagari' ? 'is-ghost-wylie' : `is-ghost-${subLayer}`}${subLayer === 'tibetan' ? ' tibetan-glyph' : subLayer === 'siddham' ? ' siddham-glyph' : ''}`}
                                                  >
                                                    {getGhostTibText(syl, subLayer)}
                                                  </span>
                                                ))}
                                              </span>
                                            )}
                                          </span>
                                        );
                                      })}
                                    </div>
                                  );
                                })() : useUnifiedHanGhost ? (
                                  <>
                                    <div
                                      className="theater-ghost-unified-flow is-han-unified-ghost-flow"
                                      data-unified-primary="classical"
                                    >
                                      <span
                                        className="theater-ghost-unified-main is-layer-classical is-han-unified-main"
                                        data-layer="classical"
                                      >
                                        {fallbackGhostLines[0].text}
                                      </span>
                                    </div>
                                    {ghostModel.hierarchy.meaningBelow && seg.display.meaningZh && (
                                      <span
                                        className="theater-ghost-line-meaning"
                                        data-layer="meaning"
                                        data-inline-meaning="true"
                                      >
                                        {seg.display.meaningZh}
                                      </span>
                                    )}
                                  </>
                                ) : (
                                  fallbackGhostLines.map((line) =>
                                    line.layerId === 'siddham' ? (
                                      <div
                                        key={line.layerId}
                                        className={`siddham-glyph theater-ghost-siddham ${isIastRubyOverSiddhamActive(effectiveStageLayers, true) ? 'has-iast-ruby' : ''}`}
                                        data-layer="siddham"
                                      >
                                        <SiddhamStringRuby
                                          text={line.text}
                                          enabled={isIastRubyOverSiddhamActive(
                                            effectiveStageLayers,
                                            true
                                          )}
                                          className="is-ghost-ruby"
                                        />
                                      </div>
                                    ) : (
                                      <div
                                        key={line.layerId}
                                        className={`theater-ghost-sub is-ghost-${line.layerId}`}
                                        data-layer={line.layerId}
                                      >
                                        {line.layerId === 'phonetic' ? (
                                          <PhoneticText text={line.text} />
                                        ) : (
                                          line.text
                                        )}
                                      </div>
                                    )
                                  )
                                )}
                              </button>
                            );
                          };

                          const renderParallelGhostRow = (
                            item: (typeof activeStageItems)[number]
                          ) => {
                            const seg = item.segment;
                            const expandedCols = parallelColumnsLayout.expandedColumns;
                            if (expandedCols.length === 0) return null;
                            const hasAnyVisible = expandedCols.some(
                              (col) => getLayerDisplayText(seg.display, col.id).trim().length > 0
                            );
                            if (!hasAnyVisible) return null;
                            const absDist = Math.abs(item.distance);
                            const isSameVerse = seg.verseIdx === effectiveDisplayVerseIdx;
                            const isReciteDone =
                              recitationMode && recitationCompletedSegKeys.has(seg.key);
                            const ghostSiddhamRuby =
                              !recitationMode &&
                              isIastRubyOverSiddhamActive(
                                effectiveStageLayers,
                                Boolean(seg.display.siddham.trim())
                              );
                            return (
                              <button
                                key={`${currentEntry.id}-ghost-${seg.key}`}
                                type="button"
                                className={`theater-verse-ghost is-parallel-row ${item.distance < 0 ? 'is-prev' : 'is-next'} is-dist-${Math.min(3, absDist)} is-cols-${Math.min(6, Math.max(1, expandedCols.length))} ${isSameVerse ? 'is-same-verse-seg' : ''} ${isReciteDone ? 'is-recite-completed' : ''}`}
                                data-ghost-layout="parallel"
                                data-verse-idx={seg.verseIdx}
                                data-segment-idx={seg.segmentIdx}
                                data-segment-count={seg.segmentCount}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  if (suppressNextTapRef.current) return;
                                  handleSeekStageSegment(seg.verseIdx, seg.segmentIdx);
                                }}
                                title={
                                  seg.segmentCount > 1
                                    ? `点击跳至第 ${seg.verseIdx + 1} 句 · 第 ${seg.segmentIdx + 1}/${seg.segmentCount} 段`
                                    : `点击跳至第 ${seg.verseIdx + 1} 句`
                                }
                              >
                                {expandedCols.map((col) => {
                                  const text = getLayerDisplayText(seg.display, col.id).trim();
                                  return (
                                    <span
                                      key={col.id}
                                      className={`theater-parallel-ghost-cell is-layer-${col.id} is-on is-expanded ${col.id === 'siddham' ? `siddham-glyph${ghostSiddhamRuby ? ' has-iast-ruby' : ''}` : ''}`}
                                      data-layer={col.id}
                                    >
                                      {text ? (
                                        col.id === 'phonetic' ? (
                                          <PhoneticText text={text} />
                                        ) : col.id === 'siddham' && ghostSiddhamRuby ? (
                                          <SiddhamStringRuby
                                            text={text}
                                            enabled={true}
                                            className="is-ghost-ruby"
                                          />
                                        ) : (
                                          text
                                        )
                                      ) : null}
                                    </span>
                                  );
                                })}
                              </button>
                            );
                          };

                          const renderGhost = isParallelDesktop
                            ? renderParallelGhostRow
                            : renderStackedGhostButton;

                          const totalActiveChantUnits = activeChantingTarget?.units.length ?? 0;
                          const completedChantUnits = effectiveChantingProgress.completedCount ?? 0;
                          const remainingChantUnits = Math.max(
                            0,
                            totalActiveChantUnits - completedChantUnits
                          );
                          const isRelayReady = Boolean(
                            chantingMode &&
                              hasSecondSlot &&
                              totalActiveChantUnits > 0 &&
                              completedChantUnits > 0 &&
                              (remainingChantUnits <= 2 || chantingLineCompleteFlash)
                          );
                          const relayDirection: 'down' | 'up' =
                            activeChantSlot === 0 ? 'down' : 'up';
                          const relayArrow = relayDirection === 'down' ? '↓' : '↑';
                          const relayChipLabel =
                            relayDirection === 'down' ? '↓ 接下一行' : '↑ 接上一行';

                          const renderChantingPingPongSlot = (
                            slot: typeof pingPongRow0
                          ) => {
                            if (!slot.item) {
                              return (
                                <div
                                  key={`chant-slot-${slot.slotIndex}-empty`}
                                  className={`chant-pair-row chant-pingpong-slot is-slot-${slot.slotIndex} is-pair-empty`}
                                  data-pingpong-slot={slot.slotIndex}
                                  data-slot-role="empty"
                                  aria-hidden="true"
                                />
                              );
                            }
                            const item = slot.item;
                            const role = slot.role;
                            const isActiveSlot = role === 'active';
                            const isWaitingSlot = role === 'waiting';
                            const progressProp: ChantingFocalProgress | null =
                              isActiveSlot
                                ? chantingFocalProgressProp
                                : {
                                    chantedUpToSylIndex: 0,
                                    activeSylIndex: null,
                                    chantedUpToCharIndex: 0,
                                    activeCharIndex: null,
                                    colorTheme: chantingSettings.colorTheme,
                                    onSelectSyllable: () =>
                                      handleSeekStageSegment(
                                        item.segment.verseIdx,
                                        item.segment.segmentIdx
                                      ),
                                    onSelectChar: () =>
                                      handleSeekStageSegment(
                                        item.segment.verseIdx,
                                        item.segment.segmentIdx
                                      ),
                                  };
                            const slotPosLabel = `第 ${item.segment.verseIdx + 1} 句${
                              item.segment.segmentCount > 1
                                ? ` (${item.segment.segmentIdx + 1}/${item.segment.segmentCount})`
                                : ''
                            }`;
                            return (
                              <div
                                key={`${currentEntry.id}-slot-${slot.slotIndex}`}
                                className={[
                                  'chant-pair-row',
                                  'chant-pingpong-slot',
                                  `is-slot-${slot.slotIndex}`,
                                  `is-pair-${role}`,
                                  isRelayReady ? 'is-relay-ready' : '',
                                ]
                                  .filter(Boolean)
                                  .join(' ')}
                                data-pingpong-slot={slot.slotIndex}
                                data-slot-role={role}
                                data-segment-key={item.segment.key}
                                data-relay-ready={isRelayReady ? 'true' : 'false'}
                              >
                                <div className="chant-slot-header">
                                  {isActiveSlot ? (
                                    <>
                                      <div
                                        id="chant-focal-anchor-badge"
                                        className={`chant-focal-anchor-badge ${chantingPhase === 'listening' ? 'is-listening' : chantingPhase === 'paused' ? 'is-paused' : 'is-ready'}`}
                                        aria-live="polite"
                                      >
                                        {chantingPhase === 'listening' ? (
                                          <span className="chant-live-dot" aria-hidden="true" />
                                        ) : (
                                          <span className="chant-anchor-arrow" aria-hidden="true">
                                            {chantingPhase === 'paused'
                                              ? '⏸'
                                              : chantingPhase === 'completed'
                                                ? '✓'
                                                : '▶'}
                                          </span>
                                        )}
                                        <span>
                                          {chantingPhase === 'listening'
                                            ? '正在念诵'
                                            : chantingPhase === 'paused'
                                              ? '已暂停 · 继续此句'
                                              : chantingPhase === 'completed'
                                                ? '本篇圆满'
                                                : '从此句开始'}
                                        </span>
                                        <span className="chant-anchor-sep" aria-hidden="true">
                                          ·
                                        </span>
                                        <span className="chant-anchor-pos">
                                          {`第 ${focusVerseIdx + 1} 句`}
                                          {focalSegmentCount > 1
                                            ? ` (${clampedDisplaySegmentIdx + 1}/${focalSegmentCount})`
                                            : ''}
                                        </span>
                                      </div>
                                      {isRelayReady && (
                                        <span
                                          className="chant-slot-relay-cue"
                                          data-relay-direction={relayDirection}
                                          aria-hidden="true"
                                        >
                                          {relayChipLabel}
                                        </span>
                                      )}
                                    </>
                                  ) : isWaitingSlot ? (
                                    <button
                                      type="button"
                                      className={`chant-slot-next-badge ${isRelayReady ? 'is-relay-ready' : ''}`}
                                      data-relay-direction={relayDirection}
                                      onClick={(e) => {
                                        e.stopPropagation();
                                        handleSeekStageSegment(
                                          item.segment.verseIdx,
                                          item.segment.segmentIdx
                                        );
                                      }}
                                      title={`点击直接跳至${slotPosLabel}`}
                                    >
                                      <span className="chant-next-arrow" aria-hidden="true">
                                        {relayArrow}
                                      </span>
                                      <span>下一句</span>
                                      <span className="chant-anchor-sep" aria-hidden="true">
                                        ·
                                      </span>
                                      <span className="chant-anchor-pos">{slotPosLabel}</span>
                                      {!pingPongHintSeen && (
                                        <>
                                          <span className="chant-slot-hint-sep" aria-hidden="true">
                                            ·
                                          </span>
                                          <span className="chant-slot-hint-text">
                                            念完本行自动接力
                                          </span>
                                        </>
                                      )}
                                    </button>
                                  ) : null}
                                </div>
                                <div
                                  key={
                                    slot.justSwapped
                                      ? `swap-${slot.slotIndex}-${slot.swapTick}-${item.segment.key}`
                                      : `steady-${slot.slotIndex}-${item.segment.key}`
                                  }
                                  className={
                                    slot.justSwapped
                                      ? 'chant-slot-inner is-slot-wheel-swapping'
                                      : 'chant-slot-inner'
                                  }
                                >
                                  <TheaterLiveFocalVerse
                                    verse={item.segment.verse}
                                    display={item.segment.display}
                                    segment={item.segment}
                                    layers={effectiveStageLayers}
                                    layerOrder={activeLayerOrder}
                                    isPlaying={false}
                                    onPlaySingleSyllable={onPlaySingleSyllable}
                                    layoutMode={stageLayoutMode}
                                    parallelColumns={
                                      isParallelDesktop ? parallelColumnsLayout.columns : undefined
                                    }
                                    chantingProgress={progressProp}
                                    hanActiveCharIndex={null}
                                    hanRubyMode={hasPureHanStageVerses ? hanRubyMode : 'off'}
                                    hanUnihanReady={hanUnihanReady}
                                  />
                                </div>
                              </div>
                            );
                          };

                          const focalVerseElement = chantingMode && focalItem ? (
                            <div
                              className={`chant-pair-stack chant-pingpong-stack ${isRelayReady ? 'is-relay-ready' : ''}`}
                              data-active-slot={activeChantSlot}
                              data-relay-direction={relayDirection}
                              data-relay-ready={isRelayReady ? 'true' : 'false'}
                            >
                              {renderChantingPingPongSlot(pingPongRow0)}
                              {hasSecondSlot && (
                                <>
                                  <div
                                    className={`chant-pair-divider ${isRelayReady ? 'is-relay-ready' : ''}`}
                                    data-relay-direction={relayDirection}
                                    aria-hidden="true"
                                  >
                                    <span className="chant-pair-divider-line" />
                                    <span className="chant-pair-divider-chevron">
                                      {relayDirection === 'down' ? '▾' : '▴'}
                                    </span>
                                    <span className="chant-pair-divider-line" />
                                  </div>
                                  {renderChantingPingPongSlot(pingPongRow1)}
                                </>
                              )}
                            </div>
                          ) : focalItem ? (
                            <TheaterLiveFocalVerse
                              key={`${currentEntry.id}-${focalItem.segment.key}`}
                              verse={focalItem.segment.verse}
                              display={focalItem.segment.display}
                              segment={focalItem.segment}
                              layers={effectiveStageLayers}
                              layerOrder={activeLayerOrder}
                              isPlaying={
                                effectiveIsPlaying &&
                                !isMvDragging &&
                                !recitationMode &&
                                !chantingMode
                              }
                              onPlaySingleSyllable={onPlaySingleSyllable}
                              layoutMode={stageLayoutMode}
                              parallelColumns={
                                isParallelDesktop ? parallelColumnsLayout.columns : undefined
                              }
                              chantingProgress={chantingFocalProgressProp}
                              hanScriptureId={isHanAudioCard ? stageEntry.id : null}
                              hanClauseIndex={isHanAudioCard ? focusVerseIdx : null}
                              hanFullClauseText={
                                isHanAudioCard
                                  ? (stageEntry.verses[focusVerseIdx]?.classicalTranslitZh || '')
                                  : null
                              }
                              hanSegmentHanOffset={
                                isHanAudioCard && focalItem.segment.segmentIdx > 0
                                  ? (() => {
                                      const curVerse = stageEntry.verses[focusVerseIdx];
                                      const isMantraCtx =
                                        curVerse?.hanClauseKind === 'dharani' ||
                                        Boolean(curVerse?.iast?.trim());
                                      let offset = 0;
                                      for (let i = 0; i < focalItem.segment.segmentIdx; i++) {
                                        const seg = focalSegments[i];
                                        if (seg) {
                                          offset += countNonGlossHanChars(
                                            seg.display.classicalZh,
                                            isMantraCtx
                                          );
                                        }
                                      }
                                      return offset;
                                    })()
                                  : 0
                              }
                              hanRubyMode={hasPureHanStageVerses ? hanRubyMode : 'off'}
                              hanUnihanReady={hanUnihanReady}
                            />
                          ) : null;

                          const reciteRatio =
                            effectiveRecitationSession.totalDurationMs > 0
                              ? Math.max(
                                  0,
                                  Math.min(
                                    1,
                                    effectiveRecitationSession.remainingMs /
                                      effectiveRecitationSession.totalDurationMs
                                  )
                                )
                              : 0;
                          const showReciteTimerBar =
                            recitationMode &&
                            (effectiveRecitationSession.phase === 'memorizing' ||
                              (effectiveRecitationSession.phase === 'paused' &&
                                effectiveRecitationSession.pausedFrom === 'memorizing'));
                          const isReciteRecalling =
                            recitationMode &&
                            isMultiColumnRecallBoardVisible(effectiveRecitationSession) &&
                            Boolean(activeMultiColumnCard);
                          const showReciteFocalMask =
                            recitationMode &&
                            (effectiveRecitationSession.phase === 'completed' ||
                              shouldMaskMultiColumnFocalContent(effectiveRecitationSession));
                          return (
                            <div
                              ref={unifiedStageBodyRef}
                              className={`theater-mv-stage-body ${isParallelDesktop ? 'is-parallel-stage-body' : ''} ${recitationMode ? 'is-recitation-stage-body' : ''} ${chantingMode ? 'is-chanting-stage-body' : ''}`}
                            >
                              <div
                                key="prev-zone"
                                className="theater-mv-ghost-zone is-prev-zone"
                              >
                                {prevGhosts.map(renderGhost)}
                              </div>

                              {focalItem && (
                                <div
                                  key={
                                    recitationMode
                                      ? `recite-focal-${reciteAdvanceTick}-${focalItem.segment.key}`
                                      : chantingMode
                                        ? `chant-pingpong-${currentEntry.id}`
                                        : 'native-focal'
                                  }
                                  id={recitationMode ? 'recite-focal-stage-band' : undefined}
                                  data-recite-phase={
                                    recitationMode ? effectiveRecitationSession.phase : undefined
                                  }
                                  data-content-visible={
                                    recitationMode
                                      ? isMultiColumnContentVisible(effectiveRecitationSession)
                                        ? 'true'
                                        : 'false'
                                      : undefined
                                  }
                                  data-chant-color={
                                    chantingMode ? chantingSettings.colorTheme : undefined
                                  }
                                  className={[
                                    'theater-mv-focal-zone',
                                    isParallelDesktop ? 'is-parallel-focal-zone' : '',
                                    recitationMode ? 'is-recite-focal-zone' : '',
                                    recitationMode
                                      ? `is-recite-phase-${isReciteRecalling ? 'recalling' : effectiveRecitationSession.phase}`
                                      : '',
                                    recitationMode && reciteAdvanceTick > 0 ? 'is-advancing' : '',
                                    chantingMode ? 'is-chanting-focal-zone' : '',
                                    chantingMode && hasSecondSlot ? 'is-chant-paired' : '',
                                    chantingMode && chantingPhase === 'listening'
                                      ? 'is-chanting-listening'
                                      : '',
                                    chantingMode && chantingLineCompleteFlash
                                      ? 'is-chant-line-complete'
                                      : '',
                                  ]
                                    .filter(Boolean)
                                    .join(' ')}
                                >
                                  {showReciteTimerBar && (
                                    <div
                                      id="recite-focal-timer-bar"
                                      className="recite-focal-timer-track"
                                      aria-hidden="true"
                                    >
                                      <div
                                        className={`recite-focal-timer-fill ${effectiveRecitationSession.phase === 'paused' ? 'is-paused' : ''} ${reciteRatio <= 0.28 ? 'is-urgent' : ''}`}
                                        style={{ width: `${(reciteRatio * 100).toFixed(2)}%` }}
                                      />
                                    </div>
                                  )}

                                  {showReciteFocalMask ? (
                                    <RecitationFocalMask
                                      theme={theme}
                                      session={effectiveRecitationSession}
                                      onRestartAll={handleReciteRestartAll}
                                      onExitRecitation={() => setRecitationMode(false)}
                                    />
                                  ) : isReciteRecalling && activeMultiColumnCard ? (
                                    <RecitationFocalDropZones
                                      theme={theme}
                                      isParallelDesktop={isParallelDesktop}
                                      expandedColumns={parallelColumnsLayout.expandedColumns}
                                      activeLayers={activeRecitationLayers}
                                      card={activeMultiColumnCard}
                                      session={effectiveRecitationSession}
                                      dragVisual={multiColumnDrag.dragVisual}
                                      registerSlotEl={multiColumnDrag.registerSlotEl}
                                      startTilePointerDrag={multiColumnDrag.startTilePointerDrag}
                                      dispatch={dispatchRecitation}
                                    />
                                  ) : recitationMode ? (
                                    <div className="recite-native-focal-pass">
                                      {focalVerseElement}
                                    </div>
                                  ) : (
                                    focalVerseElement
                                  )}
                                </div>
                              )}

                              <div
                                key="next-zone"
                                className={[
                                  'theater-mv-ghost-zone',
                                  'is-next-zone',
                                  recitationMode
                                    ? isReciteRecalling
                                      ? 'is-recite-bank-zone'
                                      : 'is-recite-hidden-next'
                                    : '',
                                ]
                                  .filter(Boolean)
                                  .join(' ')}
                              >
                                {!recitationMode && nextGhosts.map(renderGhost)}
                                {isReciteRecalling && activeMultiColumnCard && (
                                  <RecitationBottomTileBankZone
                                    theme={theme}
                                    isParallelDesktop={isParallelDesktop}
                                    expandedColumns={parallelColumnsLayout.expandedColumns}
                                    activeLayers={activeRecitationLayers}
                                    card={activeMultiColumnCard}
                                    session={effectiveRecitationSession}
                                    dragVisual={multiColumnDrag.dragVisual}
                                    startTilePointerDrag={multiColumnDrag.startTilePointerDrag}
                                    dispatch={dispatchRecitation}
                                  />
                                )}
                              </div>
                            </div>
                          );
                        })()}
                      </>
                    )}
                  </div>
                </section>
                )}
              </div>

            {/* Floating Drag Ghost for Cross-Zone Tile Dragging (Unified Composite or Multi-Column) */}
            {recitationMode && (
              <RecitationDragGhost
                theme={theme}
                dragVisual={multiColumnDrag.dragVisual}
                card={activeMultiColumnCard}
              />
            )}

            {/* Center Tap Play/Pause Ripple Feedback */}
            {centerPulse && (
              <div className="theater-center-pulse" aria-hidden="true">
                {centerPulse === 'play' ? <Play size={34} fill="currentColor" /> : <Pause size={34} fill="currentColor" />}
              </div>
            )}

            {/* Double-Tap Floating Lotus Heart Burst */}
            {heartBurst && (
              <div
                key={heartBurst.id}
                className="theater-heart-burst"
                style={{ left: heartBurst.x, top: heartBurst.y }}
                aria-hidden="true"
              >
                <Heart size={64} fill="currentColor" />
              </div>
            )}

            {/* Desktop Iconic Floating Up / Down Feed Switchers (Douyin Web!) */}
            <div className="theater-desktop-nav-arrows">
              <button
                id="theater-prev-mantra-btn"
                type="button"
                className="theater-arrow-circle"
                disabled={!prevEntry}
                onClick={(e) => {
                  e.stopPropagation();
                  goPrev();
                }}
                title={prevEntry ? `上一咒：${extractReaderDisplayTitle(prevEntry.titleZh).shortTitle} (↑)` : '已是第一条'}
                aria-label="上一条经咒"
              >
                <ChevronUp size={20} />
              </button>
              <button
                id="theater-next-mantra-btn"
                type="button"
                className="theater-arrow-circle"
                disabled={!nextEntry}
                onClick={(e) => {
                  e.stopPropagation();
                  goNext();
                }}
                title={nextEntry ? `下一咒：${extractReaderDisplayTitle(nextEntry.titleZh).shortTitle} (↓)` : '已是最后一条'}
                aria-label="下一条经咒"
              >
                <ChevronDown size={20} />
              </button>
            </div>

            {/* 3. Iconic Douyin Right-Edge Floating Vertical Action Rail */}
            <div
              className="theater-right-rail"
              role="toolbar"
              aria-label="经咒互动工具栏"
              onClick={(e) => e.stopPropagation()}
              onPointerDown={(e) => e.stopPropagation()}
            >
              <button
                id="theater-action-library"
                type="button"
                className="theater-rail-avatar-btn"
                onClick={(e) => {
                  e.stopPropagation();
                  setDrawerTab((cur) => (cur === 'scroll' ? null : 'scroll'));
                }}
                title={`当前经库：${dbMeta.labelZh} · 点击展开全卷经咒`}
              >
                <span className="theater-avatar-seal is-wheel-avatar">
                  <MantraWheelSvg entry={currentEntry} variant="avatar" />
                </span>
                <span className="theater-avatar-plus" aria-hidden="true">藏</span>
              </button>

              <button
                id="theater-action-bookmark"
                type="button"
                className={`theater-rail-action ${isBookmarked ? 'is-liked' : ''}`}
                aria-pressed={isBookmarked}
                onClick={(e) => {
                  e.stopPropagation();
                  onToggleBookmark(currentEntry.id);
                }}
                title={isBookmarked ? '取消收藏' : '收藏本咒'}
              >
                <span className="theater-action-circle">
                  <Heart size={22} fill={isBookmarked ? 'currentColor' : 'none'} />
                </span>
                <span className="theater-action-label">{isBookmarked ? '已收藏' : '收藏'}</span>
              </button>

              <button
                id="theater-action-scroll"
                type="button"
                className={`theater-rail-action ${drawerTab === 'scroll' || drawerTab === 'chapters' || drawerTab === 'original' ? 'is-active' : ''}`}
                onClick={(e) => {
                  e.stopPropagation();
                  const preferredTab =
                    stageEntry.verses.length === 0 && hasReadableSource ? 'original' : 'scroll';
                  setDrawerTab((cur) =>
                    cur === 'scroll' || cur === 'chapters' || cur === 'original' ? null : preferredTab
                  );
                }}
                title={
                  hasChapters
                    ? `展开完整经咒全卷与章节目录（共 ${stageChapters.length} 章 · ${Math.max(stageEntry.verses.length, expectedTotalVerses).toLocaleString()} 句）`
                    : '展开完整经咒全卷与原典'
                }
              >
                <span className="theater-action-circle">
                  <ScrollText size={21} />
                </span>
                <span className="theater-action-label">
                  {formatCompactVerseCountLabel(
                    Math.max(stageEntry.verses.length, expectedTotalVerses)
                  )}
                </span>
              </button>

              <button
                id="theater-action-merits"
                type="button"
                className={`theater-rail-action ${drawerTab === 'merits' ? 'is-active' : ''}`}
                onClick={(e) => {
                  e.stopPropagation();
                  setDrawerTab((cur) => (cur === 'merits' ? null : 'merits'));
                }}
                title="展开原典核验功德利益与双链"
              >
                <span className="theater-action-circle">
                  <Sparkles size={21} />
                  {hasMeritDot && <span className="theater-action-dot" aria-hidden="true" />}
                </span>
                <span className="theater-action-label">功德</span>
              </button>

              <button
                id="theater-action-ai"
                type="button"
                className={`theater-rail-action ${drawerTab === 'ai' ? 'is-active' : ''}`}
                onClick={(e) => {
                  e.stopPropagation();
                  setDrawerTab((cur) => (cur === 'ai' ? null : 'ai'));
                }}
                title="MITRA 佛经 AI 实时伴读"
              >
                <span className="theater-action-circle">
                  <BookOpen size={20} />
                </span>
                <span className="theater-action-label">AI伴读</span>
              </button>

              <button
                id="theater-action-share"
                type="button"
                className="theater-rail-action"
                onClick={(e) => {
                  e.stopPropagation();
                  onRequestShare(stageEntry, focusVerseIdx);
                }}
                title="生成高清经咒分享海报（附二维码）"
              >
                <span className="theater-action-circle">
                  <Share2 size={20} />
                </span>
                <span className="theater-action-label">分享</span>
              </button>

              {!isUniversalMediaStageActive && (
                <TheaterCornerMantraWheelButton
                  entry={stageEntry}
                  isPlaying={effectiveIsPlaying}
                  rate={effectiveRate}
                  isModalOpen={wheelModalOpen}
                  contentSelection={wheelContentSelection}
                  onOpen={() => {
                    setAcousticOpen(false);
                    setMobileLayerSheetOpen(false);
                    setRateMenuAnchor(null);
                    setWheelModalOpen(true);
                  }}
                />
              )}
            </div>

            {/* 4. Bottom-Left Douyin Caption Overlay */}
            <div className="theater-caption-zone">
              <div className="theater-caption-author-row">
                <button
                  type="button"
                  className="theater-author-pill"
                  title={`@${dbMeta.shortLabelZh} · ${currentEntry.taishoNo}`}
                  onClick={(e) => {
                    e.stopPropagation();
                    setDrawerTab('library');
                  }}
                >
                  @{dbMeta.shortLabelZh} · {currentEntry.taishoNo}
                </button>

                {!isUniversalMediaStageActive &&
                  (stageEntry.verses.length > 1 || focalSegmentCount > 1) && (
                    <>
                      <div className="theater-verse-stepper" onClick={(e) => e.stopPropagation()}>
                        <button
                          type="button"
                          disabled={focusVerseIdx <= 0 && clampedDisplaySegmentIdx <= 0}
                          onClick={() => stepVerse(-1)}
                          aria-label={clampedDisplaySegmentIdx > 0 ? '上一段' : '上一句'}
                        >
                          <ChevronLeft size={13} />
                        </button>
                        <span>
                          第 {effectiveDisplayVerseIdx + 1}/{stageEntry.verses.length} 句
                          {focalSegmentCount > 1 && (
                            <em className="theater-segment-badge" data-segment-indicator="true">
                              {' '}· {clampedDisplaySegmentIdx + 1}/{focalSegmentCount}段
                            </em>
                          )}
                        </span>
                        <button
                          type="button"
                          disabled={
                            focusVerseIdx >= stageEntry.verses.length - 1 &&
                            clampedDisplaySegmentIdx >= focalSegmentCount - 1
                          }
                          onClick={() => stepVerse(1)}
                          aria-label={
                            clampedDisplaySegmentIdx + 1 < focalSegmentCount ? '下一段' : '下一句'
                          }
                        >
                          <ChevronRight size={13} />
                        </button>
                      </div>

                      <button
                        id="theater-mobile-mv-drag-toggle"
                        type="button"
                        className={`theater-mv-mode-chip ${mvDragModeMobile ? 'is-active' : ''}`}
                        aria-pressed={mvDragModeMobile}
                        onClick={(e) => {
                          e.stopPropagation();
                          setMvDragModeMobile((v) => !v);
                        }}
                        title={
                          mvDragModeMobile
                            ? '当前为 MV 拖词模式：上下滑动定位咒句，点击切回上下刷咒'
                            : '开启手机端 MV 词幕上下拖动定位模式'
                        }
                      >
                        <MoveVertical size={11} aria-hidden="true" />
                        <span>{mvDragModeMobile ? '拖词中' : '拖词'}</span>
                      </button>
                    </>
                  )}

                <span className="theater-feed-counter">
                  {currentFeedIdx + 1} / {Math.max(1, playlist.length)}
                </span>
              </div>

              <h1
                id="theater-entry-title"
                className="theater-caption-title"
                onClick={(e) => {
                  if (!displayTitle.fullClassicalTitle) return;
                  e.stopPropagation();
                  setFullTitleExpanded((v) => !v);
                }}
                title={displayTitle.fullClassicalTitle || displayTitle.shortTitle}
              >
                {displayTitle.shortTitle}
              </h1>

              {fullTitleExpanded && displayTitle.fullClassicalTitle && (
                <div className="theater-caption-full-title">{displayTitle.fullClassicalTitle}</div>
              )}

              <div className="theater-caption-meta">
                <span className="theater-caption-translator" title={currentEntry.translatorZh}>
                  {currentEntry.translatorZh}
                </span>
                {activeSmartTags.map((tag) => (
                  <button
                    key={tag.id}
                    type="button"
                    className="theater-hashtag-btn"
                    data-smart-tag-id={tag.id}
                    title={`点击搜索「${tag.labelZh}」相关经咒`}
                    onClick={(e) => {
                      e.stopPropagation();
                      handleClickSmartTag(tag);
                    }}
                  >
                    #{tag.shortLabelZh}
                  </button>
                ))}
                <button
                  id="theater-quick-rate-chip"
                  type="button"
                  className={`theater-quick-rate-chip ${rateMenuAnchor === 'caption' ? 'is-open' : ''}`}
                  aria-haspopup="menu"
                  aria-expanded={rateMenuAnchor === 'caption'}
                  aria-label={`念诵速度 ${rateLabel}，点击选择倍速`}
                  onClick={(e) => {
                    e.stopPropagation();
                    toggleRateMenu('caption');
                  }}
                  title="点击选择念诵速度（0.5x–2.0x）"
                >
                  {rateLabel}
                </button>
                {(progressiveHydrationStatus === 'loading' ||
                  progressiveHydrationStatus === 'error') &&
                  expectedTotalVerses > stageEntry.verses.length &&
                  (progressiveHydrationStatus === 'loading' ? (
                    <span
                      id="theater-gretil-hydration-pill"
                      className="theater-progressive-hydration-pill is-loading"
                      role="status"
                      aria-live="polite"
                      title={`正在从 GRETIL 梵本库展开全经（当前已预载开卷 ${stageEntry.verses.length} / ${expectedTotalVerses.toLocaleString()} 句）`}
                    >
                      <Loader2 size={11} className="spin-icon" aria-hidden="true" />
                      <span>
                        展开全本 {stageEntry.verses.length}/{expectedTotalVerses.toLocaleString()} 句…
                      </span>
                    </span>
                  ) : (
                    <button
                      id="theater-gretil-hydration-retry"
                      type="button"
                      className="theater-progressive-hydration-pill is-error"
                      onClick={(e) => {
                        e.stopPropagation();
                        retryProgressiveHydration();
                      }}
                      title="GRETIL 原典全本拉取暂未成功，点击重试展开完整经文"
                    >
                      <RotateCcw size={11} aria-hidden="true" />
                      <span>
                        开卷 {stageEntry.verses.length}/{expectedTotalVerses.toLocaleString()} 句 · 重试全本
                      </span>
                    </button>
                  ))}
              </div>

              {/* Douyin-Style Sutra Collection Bar (图2: 合集：XXX | 共 N 集) for same-sutra multi-mantra series */}
              {currentSutraCollection && (
                <button
                  id="theater-sutra-collection-pill"
                  type="button"
                  className={`theater-collection-bar ${drawerTab === 'collection' ? 'is-open' : ''}`}
                  onClick={(e) => {
                    e.stopPropagation();
                    setDrawerTab((cur) => (cur === 'collection' ? null : 'collection'));
                  }}
                  title={`查看《${currentSutraCollection.tag.labelZh}》合集选集（共 ${currentSutraCollection.totalCount} 集）`}
                >
                  <Layers size={13} className="theater-collection-icon" aria-hidden="true" />
                  <span className="theater-collection-title">
                    合集：{currentSutraCollection.tag.shortLabelZh}
                  </span>
                  <span className="theater-collection-sep" aria-hidden="true">|</span>
                  <span className="theater-collection-count">
                    共 {currentSutraCollection.totalCount} 集
                  </span>
                  <ChevronRight size={13} className="theater-collection-arrow" aria-hidden="true" />
                </button>
              )}
            </div>

            {/* 5. Acoustic & Audio Export Floating Popover (Triggered by Spinning Turntable Disc / 声学 button) */}
            {acousticOpen && (
              <div
                id="theater-acoustic-popover"
                className="theater-acoustic-popover"
                onClick={(e) => e.stopPropagation()}
              >
                <div className="theater-popover-head">
                  <span>
                    <SlidersHorizontal size={13} /> 声学 · 导出
                  </span>
                  <button
                    type="button"
                    className="theater-popover-close"
                    onClick={() => setAcousticOpen(false)}
                    aria-label="关闭声学面板"
                  >
                    <X size={14} />
                  </button>
                </div>

                {isHanAudioCard ? (
                  <>
                    <div className="theater-popover-section">
                      <div className="theater-popover-label">48kHz 古汉播音模型 · Matcha-Vocos 播音级</div>
                      <div className="theater-popover-chips">
                        <button
                          type="button"
                          className={`theater-pop-chip ${hanPlaybackState.loopParagraph ? 'active' : ''}`}
                          onClick={() =>
                            hanSutraAudioEngine.setLoopClause(!hanPlaybackState.loopParagraph)
                          }
                        >
                          <Repeat size={12} />{' '}
                          {hanPlaybackState.loopParagraph ? '单句循环:开' : '单句循环'}
                        </button>
                      </div>

                      <div className="theater-popover-selects">
                        <label className="theater-pop-select-row">
                          <Volume2 size={13} />
                          <select
                            value={hanPlaybackState.mode}
                            onChange={(e) =>
                              hanSutraAudioEngine.setMode(e.target.value as HanSutraAudioMode)
                            }
                          >
                            <option value="programmatic-han-48k">模型古汉播音 · 48kHz (Matcha-Vocos)</option>
                            <option value="programmatic-han-solemn">模型庄严讽诵 · 沉稳持诵</option>
                            <option value="programmatic-han-hall">模型殿堂共鸣 · 石窟立体声场</option>
                            <option value="instant-corrected-speech">⚡ 程序审音朗读 · 零下载秒开</option>
                          </select>
                        </label>
                        <label className="theater-pop-select-row">
                          <span>语速</span>
                          <select
                            value={effectiveRate}
                            onChange={(e) => handleSelectRate(parseFloat(e.target.value))}
                          >
                            {CHANT_RATE_PRESETS.map((preset) => (
                              <option key={preset.value} value={preset.value}>
                                {preset.shortLabel} {preset.nameZh}
                              </option>
                            ))}
                          </select>
                        </label>
                      </div>

                      {isProgrammaticHanMode(hanPlaybackState.mode) && (
                        <ProgrammaticHanArticulationTuner
                          preset={hanPlaybackState.articulationPreset}
                          articulation={hanPlaybackState.articulation}
                          compact
                        />
                      )}
                    </div>

                    <div className="theater-popover-section">
                      <div className="theater-popover-label">佛经审音注音</div>
                      <div className="theater-popover-chips">
                        <button
                          type="button"
                          className={`theater-pop-chip ${hanRubyMode === 'all' ? 'active' : ''}`}
                          onClick={() => handleSetHanRubyMode('all')}
                          title="为全部古汉字上方标注审音拼音（默认开启）"
                        >
                          全字注音
                        </button>
                        <button
                          type="button"
                          className={`theater-pop-chip ${hanRubyMode === 'overrides' ? 'active' : ''}`}
                          onClick={() => handleSetHanRubyMode('overrides')}
                          title="仅为般若/南無/卷第/王舍/降伏/調伏等佛经特读字标注审音"
                        >
                          难字审音
                        </button>
                        <button
                          type="button"
                          className={`theater-pop-chip ${hanRubyMode === 'off' ? 'active' : ''}`}
                          onClick={() => handleSetHanRubyMode('off')}
                          title="仅显示纯净古汉原文"
                        >
                          纯古汉原文
                        </button>
                      </div>
                    </div>

                    <div className="theater-popover-exports">
                      <button
                        type="button"
                        className="theater-pop-chip active"
                        disabled={hanExportingWav || stageEntry.verses.length === 0}
                        onClick={() => void handleExportHanWav()}
                      >
                        {hanExportingWav ? (
                          <>
                            <Loader2 size={12} className="spin-icon" />
                            <span>合成 48kHz WAV…</span>
                          </>
                        ) : (
                          <>
                            <FileAudio size={12} />
                            <span>导出本段 48kHz WAV</span>
                          </>
                        )}
                      </button>
                    </div>
                  </>
                ) : (
                  <>
                    <div className="theater-popover-section">
                      <div className="theater-popover-label">48kHz 梵音声学</div>
                      <div className="theater-popover-chips">
                        <button
                          type="button"
                          className={`theater-pop-chip ${playbackState.voice === 'male' ? 'active' : ''}`}
                          onClick={() => sanskritAudioEngine.setVoice('male')}
                        >
                          浑厚男声
                        </button>
                        <button
                          type="button"
                          className={`theater-pop-chip ${playbackState.voice === 'female' ? 'active' : ''}`}
                          onClick={() => sanskritAudioEngine.setVoice('female')}
                        >
                          清亮女声
                        </button>
                        <button
                          type="button"
                          className={`theater-pop-chip ${playbackState.loopVerse ? 'active' : ''}`}
                          onClick={() => sanskritAudioEngine.setLoopVerse(!playbackState.loopVerse)}
                        >
                          <Repeat size={12} /> {playbackState.loopVerse ? '单句循环:开' : '单句循环'}
                        </button>
                        <button
                          type="button"
                          className={`theater-pop-chip ${playbackState.omDroneActive ? 'active' : ''}`}
                          onClick={() => sanskritAudioEngine.toggleOmDrone()}
                        >
                          {playbackState.omDroneActive ? 'Om共振:开' : 'Om共振场'}
                        </button>
                      </div>

                      <div className="theater-popover-selects">
                        <label className="theater-pop-select-row">
                          <Volume2 size={13} />
                          <select
                            value={playbackState.mode}
                            onChange={(e) =>
                              sanskritAudioEngine.setMode(e.target.value as AudioEngineMode)
                            }
                          >
                            <option value="neural-vits-48k">模型原声 · 48kHz 神经梵音</option>
                            <option value="neural-resonance-hall">模型殿堂 · 立体声场</option>
                            <option value="neural-vedic-chant">模型梵呗 · 沉稳持诵</option>
                            <option value="programmatic-sanskrit-48k">⚡ 程序标准梵音 · 48kHz 零下载</option>
                            <option value="programmatic-sanskrit-vedic">⚡ 程序定调梵呗 · 原生 136.1Hz</option>
                            <option value="programmatic-sanskrit-hall">⚡ 程序殿堂共鸣 · 立体声场</option>
                            <option value="studio-vocal-chant">共振峰电子合成</option>
                            <option value="mandarin-phonetic-guide">普通话谐音领诵</option>
                          </select>
                        </label>
                        <label className="theater-pop-select-row">
                          <span>语速</span>
                          <select
                            value={playbackState.rate}
                            onChange={(e) => handleSelectRate(parseFloat(e.target.value))}
                          >
                            {CHANT_RATE_PRESETS.map((preset) => (
                              <option key={preset.value} value={preset.value}>
                                {preset.shortLabel} {preset.nameZh}
                              </option>
                            ))}
                          </select>
                        </label>
                      </div>
                      {isProgrammaticEngineMode(playbackState.mode) && (
                        <ProgrammaticArticulationTuner
                          preset={playbackState.articulationPreset}
                          articulation={playbackState.articulation}
                          compact
                        />
                      )}
                    </div>

                    {hasPureHanStageVerses && (
                      <div className="theater-popover-section">
                        <div className="theater-popover-label">佛经审音注音</div>
                        <div className="theater-popover-chips">
                          <button
                            type="button"
                            className={`theater-pop-chip ${hanRubyMode === 'all' ? 'active' : ''}`}
                            onClick={() => handleSetHanRubyMode('all')}
                            title="为全部古汉字上方标注审音拼音（默认开启）"
                          >
                            全字注音
                          </button>
                          <button
                            type="button"
                            className={`theater-pop-chip ${hanRubyMode === 'overrides' ? 'active' : ''}`}
                            onClick={() => handleSetHanRubyMode('overrides')}
                            title="仅为般若/南無/卷第/王舍/降伏/調伏等佛经特读字标注审音"
                          >
                            难字审音
                          </button>
                          <button
                            type="button"
                            className={`theater-pop-chip ${hanRubyMode === 'off' ? 'active' : ''}`}
                            onClick={() => handleSetHanRubyMode('off')}
                            title="仅显示纯净古汉原文"
                          >
                            纯古汉原文
                          </button>
                        </div>
                      </div>
                    )}

                    <div className="theater-popover-exports">
                      <button
                        type="button"
                        className="theater-pop-chip active"
                        disabled={isExporting || stageEntry.verses.length === 0}
                        onClick={() => triggerDownload('mp3')}
                      >
                        {isExporting && exportingFormat === 'mp3' ? (
                          <>
                            <Loader2 size={12} className="spin-icon" />
                            <span>MP3 {exportProgress?.percent ?? 5}%</span>
                          </>
                        ) : (
                          <>
                            <Download size={12} />
                            <span>{exportedMp3 ? '保存 MP3' : '下载 MP3'}</span>
                          </>
                        )}
                      </button>
                      <button
                        type="button"
                        className="theater-pop-chip"
                        disabled={isExporting || stageEntry.verses.length === 0}
                        onClick={() => triggerDownload('wav')}
                      >
                        <FileAudio size={12} />
                        <span>{exportedWav ? '保存 WAV' : '无损 WAV'}</span>
                      </button>
                    </div>
                  </>
                )}
              </div>
            )}

            {/* 5b. Interactive Recitation Speed Selector Popover ("念诵速度") */}
            {rateMenuOpen && (
              <div
                id="theater-rate-popover"
                className={`theater-rate-popover is-anchor-${rateMenuAnchor}`}
                role="menu"
                aria-label="选择念诵速度"
                onClick={(e) => e.stopPropagation()}
                onPointerDown={(e) => e.stopPropagation()}
              >
                <div className="theater-rate-popover-head">
                  <div className="theater-rate-popover-title">
                    <span>念诵速度</span>
                    <span className="theater-rate-current-pill">{rateLabel}</span>
                  </div>
                  <button
                    type="button"
                    className="theater-popover-close"
                    onClick={() => setRateMenuAnchor(null)}
                    aria-label="关闭语速选择"
                  >
                    <X size={13} />
                  </button>
                </div>

                <div className="theater-rate-option-list">
                  {CHANT_RATE_PRESETS.map((preset) => {
                    const isSelected = isRatePresetActive(effectiveRate, preset.value);
                    return (
                      <button
                        key={preset.value}
                        id={`theater-${formatChantRateOptionId(preset.value)}`}
                        type="button"
                        role="menuitemradio"
                        aria-checked={isSelected}
                        data-rate={preset.value}
                        className={`theater-rate-option-btn ${isSelected ? 'is-selected' : ''}`}
                        onClick={() => handleSelectRate(preset.value)}
                      >
                        <span className="theater-rate-opt-val">{preset.shortLabel}</span>
                        <span className="theater-rate-opt-text">
                          <span className="theater-rate-opt-name">
                            {preset.nameZh}
                            {preset.isDefault && (
                              <span className="theater-rate-default-tag">默认</span>
                            )}
                          </span>
                          <span className="theater-rate-opt-desc">{preset.descZh}</span>
                        </span>
                        <span className="theater-rate-opt-check" aria-hidden="true">
                          {isSelected ? <Check size={14} /> : null}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            {/* 6. Douyin Fullscreen Bottom Cinema Control Dock + Video Scrubber / In-Place Chanting & Recitation Params */}
            <div
              id="theater-cinema-dock"
              className={`theater-cinema-dock ${recitationMode ? 'is-recite-dock' : ''} ${chantingMode ? 'is-chant-dock' : ''} ${modeSettingsOpen ? 'has-mode-settings-open' : ''} ${hasChapters && !isUniversalMediaStageActive ? 'has-chapter-dock' : ''}`}
              onClick={(e) => e.stopPropagation()}
            >
              {chapterToast && !cleanScreen && (
                <div
                  id="theater-chapter-toast"
                  className="theater-chapter-toast"
                  role="status"
                  aria-live="polite"
                >
                  <span className="theater-chapter-toast-badge">{chapterToast.label}</span>
                  <span className="theater-chapter-toast-title">{chapterToast.title}</span>
                </div>
              )}

              {mantraQuickPopoverOpen && !cleanScreen && hasLevel2Mantras && allSutraMantras.length > 0 && (
                <div
                  id="theater-dock-mantra-popover"
                  className="theater-dock-mantra-popover"
                  role="dialog"
                  aria-label={`经中咒语快捷切换（共 ${allSutraMantras.length} 咒）`}
                  onClick={(e) => e.stopPropagation()}
                >
                  <div className="theater-dock-mantra-popover-head">
                    <div className="theater-dock-mantra-popover-title">
                      <Sparkles size={13} aria-hidden="true" />
                      <strong>经中咒语直达</strong>
                      <span>共 {allSutraMantras.length} 咒</span>
                    </div>
                    <div className="theater-dock-mantra-popover-actions">
                      <button
                        type="button"
                        className="theater-dock-mantra-step-chip"
                        onClick={() => handleStepSutraMantra(-1)}
                        disabled={activeFlattenedMantraIdx === 0}
                        title="上一咒"
                      >
                        <ChevronLeft size={12} aria-hidden="true" />
                        <span>上一咒</span>
                      </button>
                      <button
                        type="button"
                        className="theater-dock-mantra-step-chip"
                        onClick={() => handleStepSutraMantra(1)}
                        disabled={
                          activeFlattenedMantraIdx >= 0 &&
                          activeFlattenedMantraIdx >= allSutraMantras.length - 1
                        }
                        title="下一咒"
                      >
                        <span>下一咒</span>
                        <ChevronRight size={12} aria-hidden="true" />
                      </button>
                      <button
                        type="button"
                        className="theater-dock-mantra-close"
                        onClick={() => setMantraQuickPopoverOpen(false)}
                        aria-label="关闭咒语快捷切换"
                      >
                        <X size={13} />
                      </button>
                    </div>
                  </div>
                  <div className="theater-dock-mantra-popover-body" role="list">
                    {stageChapters.map((ch) => {
                      if (!ch.mantras || ch.mantras.length === 0) return null;
                      const isCurrentCh = ch.index === activeDisplayChapterIdx;
                      return (
                        <div key={ch.id} className="theater-dock-mantra-group" role="listitem">
                          <div
                            className={`theater-dock-mantra-group-head ${isCurrentCh ? 'is-current-ch' : ''}`}
                          >
                            <span className="theater-dock-mantra-group-ord">{ch.ordinalLabel}</span>
                            <span className="theater-dock-mantra-group-title">{ch.title}</span>
                            <span className="theater-dock-mantra-group-count">
                              {ch.mantras.length} 咒
                            </span>
                          </div>
                          <div className="theater-dock-mantra-group-items">
                            {ch.mantras.map((m) => {
                              const isActiveMantra =
                                effectiveDisplayVerseIdx >= m.startVerseIdx &&
                                effectiveDisplayVerseIdx <= m.endVerseIdx;
                              const mRange =
                                m.endVerseIdx === m.startVerseIdx
                                  ? `第 ${m.startVerseIdx + 1} 句`
                                  : `第 ${m.startVerseIdx + 1}–${m.endVerseIdx + 1} 句`;
                              return (
                                <div
                                  key={m.id}
                                  style={{ display: 'flex', alignItems: 'center', gap: 6 }}
                                >
                                  <button
                                    type="button"
                                    data-popover-mantra-id={m.id}
                                    className={`theater-dock-mantra-item ${isActiveMantra ? 'is-active' : ''}`}
                                    style={{ flex: 1 }}
                                    onClick={() =>
                                      handleSelectSutraMantra(ch.index, m.startVerseIdx, m)
                                    }
                                    title={`跳至 ${m.ordinalLabel} · ${m.title}（${mRange}）`}
                                  >
                                    <span className="theater-dock-mantra-item-ord">
                                      {m.ordinalLabel}
                                    </span>
                                    <span className="theater-dock-mantra-item-title">{m.title}</span>
                                    <span className="theater-dock-mantra-item-range">{mRange}</span>
                                  </button>
                                  {hasPureHanStageVerses && (
                                    <button
                                      type="button"
                                      className="theater-reconstruct-pill"
                                      style={{ padding: '4px 8px', fontSize: '0.7rem' }}
                                      onClick={() => openHanMantraReconstruction(m)}
                                      title={`打开「${m.title}」六层学术拟音校勘台（参考拟音）`}
                                    >
                                      <Sparkles size={11} aria-hidden="true" />
                                      <span>拟音</span>
                                    </button>
                                  )}
                                </div>
                              );
                            })}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}

              {/* Dedicated One-Thumb Mobile Chapter / Mantra Control Bar (<= 960px, sits cleanly above chapter scrubber) */}
              {!isUniversalMediaStageActive && hasChapters && activeDisplayChapter && (
                <div
                  id="theater-mobile-chapter-bar"
                  className="theater-mobile-chapter-bar"
                  role="region"
                  aria-label={isMantraOnlyChapters ? '移动端咒语快捷切换条' : '移动端章节快捷切换条'}
                >
                  <button
                    id="theater-mobile-prev-chapter-btn"
                    type="button"
                    className="theater-mobile-chapter-step-btn"
                    disabled={!prevDisplayChapter}
                    onClick={() => handleStepChapter(-1)}
                    aria-label={
                      prevDisplayChapter
                        ? `${isMantraOnlyChapters ? '上一咒' : '上一章'}：${prevDisplayChapter.title}`
                        : isMantraOnlyChapters
                          ? '已是第一咒'
                          : '已是第一章'
                    }
                  >
                    <ChevronLeft size={14} aria-hidden="true" />
                    <span>{isMantraOnlyChapters ? '上咒' : '上章'}</span>
                  </button>

                  <button
                    id="theater-mobile-chapter-pill"
                    type="button"
                    className={`theater-mobile-chapter-pill ${drawerTab === 'chapters' ? 'is-open' : ''}`}
                    onClick={() => {
                      setMantraQuickPopoverOpen(false);
                      setDrawerTab((cur) => (cur === 'chapters' ? null : 'chapters'));
                    }}
                    aria-expanded={drawerTab === 'chapters'}
                    aria-label={`当前${isMantraOnlyChapters ? '咒语' : '章节'}：${activeDisplayChapter.ordinalLabel} ${activeDisplayChapter.title}，共 ${stageChapters.length} ${isMantraOnlyChapters ? '段' : '章'}，点击展开目录`}
                  >
                    <LayoutList size={13} className="theater-mobile-chapter-icon" aria-hidden="true" />
                    <span className="theater-mobile-chapter-ord">
                      {activeDisplayChapter.ordinalLabel}
                    </span>
                    <span className="theater-mobile-chapter-title">
                      {activeDisplayChapter.shortTitle}
                    </span>
                    <span className="theater-mobile-chapter-count">
                      {activeDisplayChapterIdx + 1}/{stageChapters.length}
                    </span>
                    <ChevronDown size={13} className="theater-mobile-chapter-caret" aria-hidden="true" />
                  </button>

                  {hasLevel2Mantras && allSutraMantras.length > 0 && (
                    <button
                      id="theater-mobile-mantra-pill"
                      type="button"
                      className={`theater-mobile-mantra-pill ${mantraQuickPopoverOpen ? 'is-open' : ''} ${activeFlattenedMantra ? 'is-in-mantra' : ''}`}
                      onClick={() => {
                        setAcousticOpen(false);
                        setRateMenuAnchor(null);
                        setMobileLayerSheetOpen(false);
                        setMantraQuickPopoverOpen((v) => !v);
                      }}
                      aria-expanded={mantraQuickPopoverOpen}
                      aria-label={`经中咒语快捷切换（共 ${allSutraMantras.length} 咒）`}
                    >
                      <Sparkles size={12} aria-hidden="true" />
                      <span>
                        {activeFlattenedMantra
                          ? activeFlattenedMantra.ordinalLabel
                          : `${allSutraMantras.length}咒`}
                      </span>
                    </button>
                  )}

                  {canReconstructCurrentHanMantra && (
                    <button
                      id="theater-mobile-reconstruct-btn"
                      type="button"
                      className="theater-reconstruct-pill"
                      style={{ padding: '4px 9px', fontSize: '0.72rem' }}
                      onClick={() => openHanMantraReconstruction()}
                      aria-label="打开无梵本咒语六层学术拟音校勘台"
                      title="无梵本古汉咒语 · 六层学术拟音参考与 48kHz 试听"
                    >
                      <Sparkles size={11} aria-hidden="true" />
                      <span>梵音拟音</span>
                    </button>
                  )}

                  <button
                    id="theater-mobile-next-chapter-btn"
                    type="button"
                    className="theater-mobile-chapter-step-btn is-next"
                    disabled={!nextDisplayChapter}
                    onClick={() => handleStepChapter(1)}
                    aria-label={
                      nextDisplayChapter
                        ? `${isMantraOnlyChapters ? '下一咒' : '下一章'}：${nextDisplayChapter.title}`
                        : isMantraOnlyChapters
                          ? '已是最后一咒'
                          : '已是最后一章'
                    }
                  >
                    <span>{isMantraOnlyChapters ? '下咒' : '下章'}</span>
                    <ChevronRight size={14} aria-hidden="true" />
                  </button>
                </div>
              )}

              {!recitationMode && !chantingMode && !isUniversalMediaStageActive && (
                <TheaterBottomRainbowScrubber
                  verses={stageEntry.verses}
                  totalVerses={stageEntry.verses.length}
                  focusVerseIdx={effectiveDisplayVerseIdx}
                  isPlaying={effectiveIsPlaying}
                  progressSource={isHanAudioCard ? 'han' : 'sanskrit'}
                  theme={theme}
                  rainbowPlan={rainbowRailPlan}
                  externalHoveredSlotIndex={
                    overrideRainbowHoveredSlotIndex !== undefined
                      ? overrideRainbowHoveredSlotIndex
                      : railHoveredSlotIdx
                  }
                  overrideHoveredSlotIndex={overrideScrubberHoveredSlotIndex}
                  onHoverSlotChange={setScrubberHoveredSlotIdx}
                  onDragStateChange={(dragging) => {
                    setIsScrubberDragging(dragging);
                    if (dragging) {
                      scrubberDragStartedPlayingRef.current = isTheaterPlaybackActive({
                        isManuallyPaused: manualStopRef.current,
                        isActivelyPlaying: effectiveIsPlaying,
                        isLoadingPlayback: effectiveIsLoadingAudio,
                        hasPendingAutoplayForEntry:
                          pendingAutoplayEntryIdRef.current === currentEntry.id,
                      });
                    } else {
                      window.setTimeout(() => {
                        scrubberDragStartedPlayingRef.current = false;
                      }, 0);
                    }
                  }}
                  onScrubPreview={(idx) => {
                    setMvPreviewVerseIdx(idx);
                    setMvPreviewSegmentIdx(idx === null ? null : 0);
                  }}
                  onSeekVerse={(verseIdx) => {
                    const startedPlaying = scrubberDragStartedPlayingRef.current;
                    scrubberDragStartedPlayingRef.current = false;
                    handleSeekVerse(verseIdx, 0, { wasPlayingWhenDragStarted: startedPlaying });
                  }}
                  onSelectChapter={(chIdx, targetVerseIdx) => {
                    const startedPlaying = scrubberDragStartedPlayingRef.current;
                    scrubberDragStartedPlayingRef.current = false;
                    handleSelectChapter(chIdx, targetVerseIdx, {
                      wasPlayingWhenDragStarted: startedPlaying,
                    });
                  }}
                />
              )}

              {chantingMode && !isUniversalMediaStageActive ? (
                <ChantingBottomControls
                  theme={theme}
                  phase={chantingPhase}
                  settings={chantingSettings}
                  onUpdateSettings={handleUpdateChantingSettings}
                  phoneModelStatus={phoneModelStatus}
                  activeEngine={chantingTelemetry.activeEngine}
                  onRetryPhoneModel={handleRetryPhoneModel}
                  verses={stageEntry.verses}
                  verseNumber={effectiveDisplayVerseIdx + 1}
                  totalVerses={stageEntry.verses.length}
                  segmentIdx={clampedDisplaySegmentIdx}
                  segmentCount={focalSegmentCount}
                  completedSyllables={
                    effectiveChantingProgress.confirmedCount ??
                    effectiveChantingProgress.completedCount
                  }
                  totalSyllables={activeChantingTarget?.units.length ?? 0}
                  elapsedSec={chantingTelemetry.elapsedSec}
                  hasRecordedAudio={
                    hasPendingChantRecording ||
                    Boolean(completedChantRecording) ||
                    chantingTelemetry.elapsedSec > 0
                  }
                  isFinalizingExport={isFinalizingChantExport}
                  canStepPrev={focusVerseIdx > 0 || clampedDisplaySegmentIdx > 0}
                  canStepNext={
                    focusVerseIdx < stageEntry.verses.length - 1 ||
                    clampedDisplaySegmentIdx < focalSegmentCount - 1
                  }
                  onStartOrPause={() => void handleChantingStartOrPause()}
                  onFinishAndExport={() => void handleFinishAndExportChanting()}
                  onStepPrev={() => stepVerse(-1)}
                  onStepNext={() => stepVerse(1)}
                  onResetLine={handleResetChantingLine}
                  onSeekVerse={(verseIdx) => handleSeekVerse(verseIdx, 0)}
                  rainbowPlan={hasChapters ? rainbowRailPlan : undefined}
                  onSelectChapter={
                    hasChapters
                      ? (chIdx, targetVerseIdx) => handleSelectChapter(chIdx, targetVerseIdx)
                      : undefined
                  }
                  chapterControls={
                    hasChapters && activeDisplayChapter
                      ? {
                          activeChapter: activeDisplayChapter,
                          totalChapters: stageChapters.length,
                          prevChapter: prevDisplayChapter,
                          nextChapter: nextDisplayChapter,
                          isMantraOnly: isMantraOnlyChapters,
                          level2MantraCount: hasLevel2Mantras ? allSutraMantras.length : 0,
                          activeLevel2Mantra: hasLevel2Mantras ? activeFlattenedMantra : null,
                          isMantraPopoverOpen: mantraQuickPopoverOpen,
                          onToggleMantraPopover: () => {
                            setAcousticOpen(false);
                            setModeSettingsOpen(false);
                            setRateMenuAnchor(null);
                            setMobileLayerSheetOpen(false);
                            setMantraQuickPopoverOpen((v) => !v);
                          },
                          isDrawerOpen: drawerTab === 'chapters',
                          onToggleDrawer: () => {
                            setMantraQuickPopoverOpen(false);
                            setDrawerTab((cur) => (cur === 'chapters' ? null : 'chapters'));
                          },
                          onStepChapter: handleStepChapter,
                        }
                      : null
                  }
                  autoAdvance={autoAdvance}
                  onToggleAutoAdvance={() => setAutoAdvance((v) => !v)}
                  inSutraCollection={Boolean(currentSutraCollection)}
                  hasNextCollectionEpisode={Boolean(nextCollectionEpisodeInfo)}
                  collectionLabelZh={currentSutraCollection?.tag.shortLabelZh}
                  onAuditionVerse={
                    stageEntry.verses.length > 0
                      ? () => {
                          const targetVerse = stageEntry.verses[effectiveDisplayVerseIdx];
                          const clauseText = targetVerse?.classicalTranslitZh || '';
                          const useHanAudition =
                            isHanAudioCard ||
                            (!(targetVerse?.iast && targetVerse.iast.trim()) &&
                              /[\u3400-\u9FFF\uF900-\uFAFF]/.test(clauseText));
                          if (useHanAudition) {
                            if (clauseText) {
                              hanSutraAudioEngine.unlockFromUserGesture();
                              void hanSutraAudioEngine.playClauses({
                                scriptureId: stageEntry.id,
                                scriptureTitle: displayTitle.shortTitle,
                                clauses: [
                                  {
                                    text: clauseText,
                                    kind: targetVerse?.hanClauseKind,
                                    paraIndex: effectiveDisplayVerseIdx,
                                  },
                                ],
                                startClauseIndex: 0,
                                loopSingleClause: false,
                              });
                            }
                            return;
                          }
                          sanskritAudioEngine.unlockFromUserGesture();
                          void sanskritAudioEngine.playVerses(
                            stageEntry.verses,
                            effectiveDisplayVerseIdx,
                            true,
                            { entryId: stageEntry.id, preferTibetan: isTibetanAudioCard }
                          );
                        }
                      : undefined
                  }
                  showLayersButton={
                    !isParallelDesktop && !isSingleLayerCard && visibleStackedLayerDefs.length > 1
                  }
                  activeLayersCount={
                    visibleStackedLayerDefs.filter((d) => effectiveStageLayers[d.key]).length
                  }
                  layersOpen={mobileLayerSheetOpen}
                  onToggleLayers={() => {
                    setModeSettingsOpen(false);
                    setAcousticOpen(false);
                    setRateMenuAnchor(null);
                    setMantraQuickPopoverOpen(false);
                    setMobileLayerSheetOpen((v) => !v);
                  }}
                  isParallelLayout={isParallelDesktop && canUseParallelDesktop}
                  onExitParallelLayout={handleToggleDesktopParallel}
                  settingsOpen={modeSettingsOpen}
                  onToggleSettings={() => {
                    setMobileLayerSheetOpen(false);
                    setAcousticOpen(false);
                    setRateMenuAnchor(null);
                    setMantraQuickPopoverOpen(false);
                    setModeSettingsOpen((v) => !v);
                  }}
                  onCloseSettings={() => setModeSettingsOpen(false)}
                  hanRubyMode={hasPureHanStageVerses ? hanRubyMode : undefined}
                  onChangeHanRubyMode={hasPureHanStageVerses ? handleSetHanRubyMode : undefined}
                  isBrowserFullscreen={isBrowserFullscreen}
                  onToggleBrowserFullscreen={toggleBrowserFullscreen}
                />
              ) : recitationMode && !isUniversalMediaStageActive ? (
                <RecitationBottomControls
                  theme={theme}
                  session={effectiveRecitationSession}
                  settings={recitationSettings}
                  onUpdateSettings={handleUpdateRecitationSettings}
                  currentLineNumber={recitationStageWindow?.currentLineNumber ?? 1}
                  totalLines={recitationStageWindow?.totalLineCount ?? 0}
                  canStepPrev={Boolean(recitationStageWindow?.prevCursor)}
                  canStepNext={Boolean(recitationStageWindow?.nextCursor)}
                  hasMultipleVerses={stageEntry.verses.length > 1}
                  onStartOrStop={handleReciteStartOrStop}
                  onStepPrev={() =>
                    handleReciteJumpCursor(recitationStageWindow?.prevCursor ?? null)
                  }
                  onStepNext={() =>
                    handleReciteJumpCursor(recitationStageWindow?.nextCursor ?? null)
                  }
                  onClearSlots={() => dispatchRecitation({ type: 'CLEAR_SLOTS' })}
                  onRememorizeLine={() => dispatchRecitation({ type: 'REMEMORIZE_LINE' })}
                  rainbowPlan={hasChapters ? rainbowRailPlan : undefined}
                  onSelectChapter={
                    hasChapters
                      ? (chIdx, targetVerseIdx) => handleSelectChapter(chIdx, targetVerseIdx)
                      : undefined
                  }
                  chapterControls={
                    hasChapters && activeDisplayChapter
                      ? {
                          activeChapter: activeDisplayChapter,
                          totalChapters: stageChapters.length,
                          prevChapter: prevDisplayChapter,
                          nextChapter: nextDisplayChapter,
                          isMantraOnly: isMantraOnlyChapters,
                          level2MantraCount: hasLevel2Mantras ? allSutraMantras.length : 0,
                          activeLevel2Mantra: hasLevel2Mantras ? activeFlattenedMantra : null,
                          isMantraPopoverOpen: mantraQuickPopoverOpen,
                          onToggleMantraPopover: () => {
                            setAcousticOpen(false);
                            setModeSettingsOpen(false);
                            setRateMenuAnchor(null);
                            setMobileLayerSheetOpen(false);
                            setMantraQuickPopoverOpen((v) => !v);
                          },
                          isDrawerOpen: drawerTab === 'chapters',
                          onToggleDrawer: () => {
                            setMantraQuickPopoverOpen(false);
                            setDrawerTab((cur) => (cur === 'chapters' ? null : 'chapters'));
                          },
                          onStepChapter: handleStepChapter,
                        }
                      : null
                  }
                  onAuditionVerse={
                    stageEntry.verses.length > 0
                      ? () => {
                          const targetVerse = stageEntry.verses[effectiveDisplayVerseIdx];
                          const clauseText = targetVerse?.classicalTranslitZh || '';
                          const useHanAudition =
                            isHanAudioCard ||
                            (!(targetVerse?.iast && targetVerse.iast.trim()) &&
                              /[\u3400-\u9FFF\uF900-\uFAFF]/.test(clauseText));
                          if (useHanAudition) {
                            if (clauseText) {
                              hanSutraAudioEngine.unlockFromUserGesture();
                              void hanSutraAudioEngine.playClauses({
                                scriptureId: stageEntry.id,
                                scriptureTitle: displayTitle.shortTitle,
                                clauses: [
                                  {
                                    text: clauseText,
                                    kind: targetVerse?.hanClauseKind,
                                    paraIndex: effectiveDisplayVerseIdx,
                                  },
                                ],
                                startClauseIndex: 0,
                                loopSingleClause: false,
                              });
                            }
                            return;
                          }
                          sanskritAudioEngine.unlockFromUserGesture();
                          void sanskritAudioEngine.playVerses(
                            stageEntry.verses,
                            effectiveDisplayVerseIdx,
                            true,
                            { entryId: stageEntry.id, preferTibetan: isTibetanAudioCard }
                          );
                        }
                      : undefined
                  }
                  showLayersButton={
                    !isParallelDesktop && !isSingleLayerCard && visibleStackedLayerDefs.length > 1
                  }
                  activeLayersCount={
                    visibleStackedLayerDefs.filter((d) => effectiveStageLayers[d.key]).length
                  }
                  layersOpen={mobileLayerSheetOpen}
                  onToggleLayers={() => {
                    setModeSettingsOpen(false);
                    setAcousticOpen(false);
                    setRateMenuAnchor(null);
                    setMantraQuickPopoverOpen(false);
                    setMobileLayerSheetOpen((v) => !v);
                  }}
                  isParallelLayout={isParallelDesktop && canUseParallelDesktop}
                  onExitParallelLayout={handleToggleDesktopParallel}
                  settingsOpen={modeSettingsOpen}
                  onToggleSettings={() => {
                    setMobileLayerSheetOpen(false);
                    setAcousticOpen(false);
                    setRateMenuAnchor(null);
                    setModeSettingsOpen((v) => !v);
                  }}
                  onCloseSettings={() => setModeSettingsOpen(false)}
                  isBrowserFullscreen={isBrowserFullscreen}
                  onToggleBrowserFullscreen={toggleBrowserFullscreen}
                />
              ) : (
              <div className="theater-dock-bar">
                <div className="theater-dock-left">
                  {!isUniversalMediaStageActive && (
                    <button
                      id="theater-dock-play-btn"
                      type="button"
                      className="theater-dock-icon-btn"
                      onClick={togglePlayPause}
                      aria-label={effectiveIsPlaying ? '暂停持诵' : '开始持诵'}
                      title={effectiveIsPlaying ? '暂停 (Space)' : '播放 (Space)'}
                    >
                      {effectiveIsPlaying ? (
                        <Pause size={16} fill="currentColor" />
                      ) : (
                        <Play size={16} fill="currentColor" />
                      )}
                    </button>
                  )}

                  {!isUniversalMediaStageActive &&
                    (stageEntry.verses.length > 1 || focalSegmentCount > 1) && (
                      <button
                        type="button"
                        className="theater-dock-step-btn"
                        disabled={focusVerseIdx <= 0 && clampedDisplaySegmentIdx <= 0}
                        onClick={() => stepVerse(-1)}
                        aria-label={clampedDisplaySegmentIdx > 0 ? '上一段' : '上一句'}
                      >
                        <ChevronLeft size={14} />
                      </button>
                    )}

                  <span className="theater-dock-time">
                    <span className="theater-dock-time-desktop">
                      {isUniversalMediaStageActive
                        ? `${activeCardMeta.badgeZh} · ${currentFeedIdx + 1} / ${Math.max(1, playlist.length)}`
                        : stageEntry.verses.length > 0
                          ? focalSegmentCount > 1
                            ? `第 ${effectiveDisplayVerseIdx + 1} / ${stageEntry.verses.length} 句 · ${clampedDisplaySegmentIdx + 1}/${focalSegmentCount}段`
                            : `第 ${effectiveDisplayVerseIdx + 1} / ${stageEntry.verses.length} 句`
                          : '经卷'}
                    </span>
                    <span className="theater-dock-time-mobile" aria-hidden="true">
                      {isUniversalMediaStageActive
                        ? `${currentFeedIdx + 1}/${Math.max(1, playlist.length)}`
                        : stageEntry.verses.length > 0
                          ? focalSegmentCount > 1
                            ? `${effectiveDisplayVerseIdx + 1}/${stageEntry.verses.length}·${clampedDisplaySegmentIdx + 1}`
                            : `${effectiveDisplayVerseIdx + 1}/${stageEntry.verses.length}`
                          : '经卷'}
                    </span>
                  </span>

                  {!isUniversalMediaStageActive &&
                    (stageEntry.verses.length > 1 || focalSegmentCount > 1) && (
                      <button
                        type="button"
                        className="theater-dock-step-btn"
                        disabled={
                          focusVerseIdx >= stageEntry.verses.length - 1 &&
                          clampedDisplaySegmentIdx >= focalSegmentCount - 1
                        }
                        onClick={() => stepVerse(1)}
                        aria-label={
                          clampedDisplaySegmentIdx + 1 < focalSegmentCount ? '下一段' : '下一句'
                        }
                      >
                        <ChevronRight size={14} />
                      </button>
                    )}

                  {/* Desktop Douyin-Style Inline Chapter / Mantra Trigger + Quick Switcher */}
                  {!isUniversalMediaStageActive && hasChapters && activeDisplayChapter && (
                    <div
                      id="theater-dock-chapter-controls"
                      className="theater-dock-chapter-controls"
                      role="group"
                      aria-label={isMantraOnlyChapters ? '咒语切换与目录' : '章节切换与目录'}
                    >
                      <span className="theater-dock-chapter-sep" aria-hidden="true" />
                      <button
                        id="theater-dock-chapter-btn"
                        type="button"
                        className={`theater-dock-chapter-trigger ${drawerTab === 'chapters' ? 'is-open' : ''}`}
                        onClick={() => {
                          setMantraQuickPopoverOpen(false);
                          setDrawerTab((cur) => (cur === 'chapters' ? null : 'chapters'));
                        }}
                        aria-expanded={drawerTab === 'chapters'}
                        title={`当前：${activeDisplayChapter.ordinalLabel} ${activeDisplayChapter.title}（共 ${stageChapters.length} ${isMantraOnlyChapters ? '段' : '章'}）· 点击展开${isMantraOnlyChapters ? '咒语' : '章节'}目录`}
                      >
                        <LayoutList size={13} aria-hidden="true" />
                        <span className="theater-dock-chapter-ord">
                          {activeDisplayChapter.ordinalLabel}
                        </span>
                        <span className="theater-dock-chapter-name">
                          {activeDisplayChapter.shortTitle}
                        </span>
                        <ChevronDown size={12} className="theater-dock-chapter-caret" aria-hidden="true" />
                      </button>

                      {hasLevel2Mantras && allSutraMantras.length > 0 && (
                        <button
                          id="theater-dock-mantra-btn"
                          type="button"
                          className={`theater-dock-mantra-trigger ${mantraQuickPopoverOpen ? 'is-open' : ''} ${activeFlattenedMantra ? 'is-in-mantra' : ''}`}
                          onClick={() => {
                            setAcousticOpen(false);
                            setModeSettingsOpen(false);
                            setRateMenuAnchor(null);
                            setMobileLayerSheetOpen(false);
                            setMantraQuickPopoverOpen((v) => !v);
                          }}
                          aria-expanded={mantraQuickPopoverOpen}
                          aria-label={`经中咒语快捷切换（共 ${allSutraMantras.length} 咒）`}
                          title={
                            activeFlattenedMantra
                              ? `当前咒语：${activeFlattenedMantra.ordinalLabel} · ${activeFlattenedMantra.title}（全经共 ${allSutraMantras.length} 咒）· 点击切换`
                              : `全经共含 ${allSutraMantras.length} 段咒语 · 点击快捷定位`
                          }
                        >
                          <Sparkles size={12} aria-hidden="true" />
                          {activeFlattenedMantra ? (
                            <>
                              <span className="theater-dock-mantra-ord">
                                {activeFlattenedMantra.ordinalLabel}
                              </span>
                              <span className="theater-dock-mantra-name">
                                {activeFlattenedMantra.shortTitle}
                              </span>
                            </>
                          ) : (
                            <>
                              <span className="theater-dock-mantra-name">咒语</span>
                              <em className="theater-dock-mantra-badge">
                                {allSutraMantras.length}
                              </em>
                            </>
                          )}
                          <ChevronDown size={11} className="theater-dock-mantra-caret" aria-hidden="true" />
                        </button>
                      )}

                      {canReconstructCurrentHanMantra && (
                        <button
                          id="theater-dock-reconstruct-btn"
                          type="button"
                          className="theater-reconstruct-pill"
                          onClick={() => openHanMantraReconstruction()}
                          aria-label="打开无梵本咒语六层学术拟音校勘台"
                          title="本经无传世梵本 · 打开六层历史音系拟音校勘与 48kHz 梵音试听（参考拟音）"
                        >
                          <Sparkles size={12} aria-hidden="true" />
                          <span>梵音拟音</span>
                        </button>
                      )}

                      <span className="theater-dock-chapter-sep" aria-hidden="true" />

                      {prevDisplayChapter && (
                        <button
                          id="theater-dock-prev-chapter-btn"
                          type="button"
                          className="theater-dock-chapter-step-btn is-prev"
                          onClick={() => handleStepChapter(-1)}
                          aria-label={`${isMantraOnlyChapters ? '上一咒' : '上一章'}：${prevDisplayChapter.title}`}
                          title={`${isMantraOnlyChapters ? '上一咒' : '上一章'}：${prevDisplayChapter.ordinalLabel} · ${prevDisplayChapter.title} ([)`}
                        >
                          <ChevronLeft size={13} aria-hidden="true" />
                          <span className="theater-dock-chapter-step-label">
                            {isMantraOnlyChapters ? '上一咒' : '上一章'}
                          </span>
                        </button>
                      )}

                      <button
                        id="theater-dock-next-chapter-btn"
                        type="button"
                        className="theater-dock-chapter-step-btn is-next"
                        disabled={!nextDisplayChapter}
                        onClick={() => handleStepChapter(1)}
                        aria-label={
                          nextDisplayChapter
                            ? `${isMantraOnlyChapters ? '下一咒' : '下一章'}：${nextDisplayChapter.title}`
                            : isMantraOnlyChapters
                              ? '已是最后一咒'
                              : '已是最后一章'
                        }
                        title={
                          nextDisplayChapter
                            ? `${isMantraOnlyChapters ? '下一咒' : '下一章'}：${nextDisplayChapter.ordinalLabel} · ${nextDisplayChapter.title} (])`
                            : isMantraOnlyChapters
                              ? '已是最后一咒'
                              : '已是最后一章'
                        }
                      >
                        <span>{isMantraOnlyChapters ? '下一咒' : '下一章'}</span>
                        <ChevronRight size={13} aria-hidden="true" />
                      </button>
                    </div>
                  )}

                  {!isUniversalMediaStageActive && !hasChapters && canReconstructCurrentHanMantra && (
                    <button
                      id="theater-dock-reconstruct-btn"
                      type="button"
                      className="theater-reconstruct-pill"
                      onClick={() => openHanMantraReconstruction()}
                      aria-label="打开无梵本咒语六层学术拟音校勘台"
                      title="本经无传世梵本 · 打开六层历史音系拟音校勘与 48kHz 梵音试听（参考拟音）"
                    >
                      <Sparkles size={12} aria-hidden="true" />
                      <span>梵音拟音</span>
                    </button>
                  )}
                </div>

                <div className="theater-dock-right">
                  {!isUniversalMediaStageActive &&
                    !isParallelDesktop &&
                    !isSingleLayerCard &&
                    visibleStackedLayerDefs.length > 1 && (
                      <button
                        id="theater-mobile-layers-btn"
                        type="button"
                        className={`theater-dock-text-btn theater-dock-layers-btn is-always-visible ${mobileLayerSheetOpen ? 'is-open' : ''}`}
                        onClick={() => {
                          setAcousticOpen(false);
                          setModeSettingsOpen(false);
                          setRateMenuAnchor(null);
                          setMantraQuickPopoverOpen(false);
                          setMobileLayerSheetOpen((v) => !v);
                        }}
                        aria-label="切换文字层与全文复制"
                        aria-expanded={mobileLayerSheetOpen}
                        title="切换显示文字层（悉昙/拼读/IAST/古汉/天城/释义）、排版与全文复制"
                      >
                        <Layers size={13} aria-hidden="true" />
                        <span>字层</span>
                        <em className="theater-dock-layers-count">
                          {visibleStackedLayerDefs.filter((d) => effectiveStageLayers[d.key]).length}
                        </em>
                      </button>
                    )}

                  {!isUniversalMediaStageActive && isParallelDesktop && canUseParallelDesktop && (
                    <button
                      type="button"
                      className="theater-dock-text-btn theater-dock-unified-btn"
                      onClick={handleToggleDesktopParallel}
                      title="切回多行合一悉昙标注视图"
                    >
                      <LayoutGrid size={13} aria-hidden="true" />
                      <span>合一</span>
                    </button>
                  )}

                  <button
                    id="theater-dock-acoustic-btn"
                    type="button"
                    className={`theater-dock-text-btn theater-dock-acoustic-btn ${acousticOpen ? 'is-open' : ''}`}
                    onClick={() => {
                      setRateMenuAnchor(null);
                      setMobileLayerSheetOpen(false);
                      setModeSettingsOpen(false);
                      setMantraQuickPopoverOpen(false);
                      setAcousticOpen((v) => !v);
                    }}
                    title={
                      isHanAudioCard
                        ? '48kHz 古汉播音模型（Matcha-Vocos）/ 零下载程序审音、佛经注音与 WAV 导出'
                        : '48kHz 梵音声学风格、语速与 MP3/WAV 导出'
                    }
                    aria-label="打开声学与音频导出设置"
                    aria-expanded={acousticOpen}
                  >
                    <SlidersHorizontal size={13} aria-hidden="true" />
                    <span>声学</span>
                  </button>

                  <button
                    id="theater-dock-rate-btn"
                    type="button"
                    className={`theater-dock-text-btn theater-dock-rate-btn ${rateMenuAnchor === 'dock' ? 'is-on' : ''}`}
                    aria-haspopup="menu"
                    aria-expanded={rateMenuAnchor === 'dock'}
                    aria-label={`念诵速度 ${rateLabel}，点击选择倍速`}
                    onClick={() => {
                      setModeSettingsOpen(false);
                      toggleRateMenu('dock');
                    }}
                    title="点击选择念诵速度（0.5x–2.0x）"
                  >
                    {rateLabel}
                  </button>

                  <span className="theater-dock-divider" aria-hidden="true" />

                  <button
                    id="theater-dock-autoadvance"
                    type="button"
                    className={`theater-dock-switch ${autoAdvance ? 'is-on' : ''}`}
                    role="switch"
                    aria-checked={autoAdvance}
                    onClick={() => setAutoAdvance((v) => !v)}
                    title={autoAdvance ? '自动连播已开启 · 点击关闭' : '诵完本咒自动连播下一咒'}
                  >
                    <Repeat size={13} aria-hidden="true" />
                    <span>连播</span>
                  </button>

                  <button
                    id="theater-dock-cleanscreen"
                    type="button"
                    className={`theater-dock-switch ${cleanScreen ? 'is-on' : ''}`}
                    role="switch"
                    aria-checked={cleanScreen}
                    onClick={() => setCleanScreen((v) => !v)}
                    title={cleanScreen ? '退出清屏模式' : '清屏模式：隐藏四周按钮，专注咒文与梵音'}
                  >
                    <EyeOff size={13} aria-hidden="true" />
                    <span>清屏</span>
                  </button>

                  <button
                    type="button"
                    className="theater-dock-icon-btn theater-dock-fullscreen-btn"
                    onClick={toggleBrowserFullscreen}
                    title={isBrowserFullscreen ? '退出浏览器全屏' : '进入浏览器全屏'}
                    aria-label={isBrowserFullscreen ? '退出浏览器全屏' : '进入浏览器全屏'}
                  >
                    {isBrowserFullscreen ? <Minimize2 size={15} /> : <Maximize2 size={15} />}
                  </button>
                </div>
              </div>
              )}
            </div>

            {/* Chanting Completion & Video/Audio Export Modal (strictly manual trigger) */}
            {chantingExportModalOpen && completedChantRecording && (
              <ChantingExportModal
                theme={theme}
                recording={completedChantRecording.recording}
                isFullCompletion={completedChantRecording.isFullCompletion}
                onRestartChanting={handleRestartChantingAll}
                onClose={() => setChantingExportModalOpen(false)}
              />
            )}

            {/* Enlarged Interactive Mantra Wheel & Full-Content 3D Conical Pagoda Modal */}
            {wheelModalOpen && (
              <MantraWheelZoomModal
                entry={stageEntry}
                activeVerseIdx={effectiveDisplayVerseIdx}
                isPlaying={effectiveIsPlaying}
                rate={effectiveRate}
                themeMode={theme}
                initialForm="wheel"
                contentSelection={wheelContentSelection}
                onContentSelectionChange={setWheelContentSelection}
                onClose={() => setWheelModalOpen(false)}
              />
            )}
          </div>

          {/* 7. Douyin Comments-Style Side / Bottom Drawer (全卷 / 章节 / 原典 / 功德 / AI / 选经库) */}
          {drawerTab && (
            <>
              <div
                className="theater-drawer-backdrop"
                onClick={() => setDrawerTab(null)}
                aria-hidden="true"
              />
              <aside
                id="theater-comments-drawer"
                className="theater-side-drawer"
                aria-label="经咒全卷、章节、功德与伴读抽屉"
              >
                <div
                  className="theater-drawer-drag-zone"
                  onTouchStart={(e) => {
                    drawerSwipeStartYRef.current = e.touches[0]?.clientY ?? null;
                  }}
                  onTouchEnd={(e) => {
                    const startY = drawerSwipeStartYRef.current;
                    drawerSwipeStartYRef.current = null;
                    const endY = e.changedTouches[0]?.clientY;
                    if (startY !== null && typeof endY === 'number' && endY - startY > 64) {
                      setDrawerTab(null);
                    }
                  }}
                >
                  <div className="mobile-sheet-grabber theater-drawer-grabber" aria-hidden="true" />
                  <div className="theater-drawer-header">
                    <div className="theater-drawer-tabs" role="tablist">
                      <button
                        type="button"
                        role="tab"
                        aria-selected={drawerTab === 'scroll'}
                        className={`theater-drawer-tab ${drawerTab === 'scroll' ? 'active' : ''}`}
                        onClick={() => setDrawerTab('scroll')}
                      >
                        全卷
                      </button>
                      {hasChapters && (
                        <button
                          id="theater-drawer-tab-chapters"
                          type="button"
                          role="tab"
                          aria-selected={drawerTab === 'chapters'}
                          className={`theater-drawer-tab ${drawerTab === 'chapters' ? 'active' : ''}`}
                          onClick={() => setDrawerTab('chapters')}
                        >
                          章节
                          <em className="theater-drawer-tab-badge">{stageChapters.length}</em>
                        </button>
                      )}
                      {hasReadableSource && (
                        <button
                          type="button"
                          role="tab"
                          aria-selected={drawerTab === 'original'}
                          className={`theater-drawer-tab ${drawerTab === 'original' ? 'active' : ''}`}
                          onClick={() => setDrawerTab('original')}
                        >
                          原典
                        </button>
                      )}
                      <button
                        type="button"
                        role="tab"
                        aria-selected={drawerTab === 'merits'}
                        className={`theater-drawer-tab ${drawerTab === 'merits' ? 'active' : ''}`}
                        onClick={() => setDrawerTab('merits')}
                      >
                        功德
                      </button>
                      <button
                        type="button"
                        role="tab"
                        aria-selected={drawerTab === 'ai'}
                        className={`theater-drawer-tab ${drawerTab === 'ai' ? 'active' : ''}`}
                        onClick={() => setDrawerTab('ai')}
                      >
                        AI
                      </button>
                      {currentSutraCollection && (
                        <button
                          id="theater-drawer-tab-collection"
                          type="button"
                          role="tab"
                          aria-selected={drawerTab === 'collection'}
                          className={`theater-drawer-tab ${drawerTab === 'collection' ? 'active' : ''}`}
                          onClick={() => setDrawerTab('collection')}
                        >
                          合集
                        </button>
                      )}
                      <button
                        type="button"
                        role="tab"
                        aria-selected={drawerTab === 'library'}
                        className={`theater-drawer-tab ${drawerTab === 'library' ? 'active' : ''}`}
                        onClick={() => setDrawerTab('library')}
                      >
                        选经
                      </button>
                    </div>

                    <button
                      id="btn-close-theater-drawer"
                      type="button"
                      className="theater-drawer-close"
                      onClick={() => setDrawerTab(null)}
                      aria-label="关闭抽屉"
                    >
                      <X size={16} />
                    </button>
                  </div>
                </div>

                <div
                  className={`theater-drawer-body ${drawerTab === 'chapters' ? 'is-chapters-tab' : ''} ${drawerTab === 'scroll' ? 'is-scroll-tab' : ''}`.trim()}
                >
                  {drawerTab === 'chapters' && hasChapters && (
                    <TheaterChaptersPanel
                      chapters={stageChapters}
                      activeChapterIdx={Math.max(0, activeDisplayChapterIdx)}
                      activeVerseIdx={effectiveDisplayVerseIdx}
                      totalVerses={stageEntry.verses.length}
                      isPlaying={effectiveIsPlaying}
                      sutraTitle={displayTitle.shortTitle}
                      onSelectChapter={(chIdx, targetVerseIdx) =>
                        handleSelectChapter(chIdx, targetVerseIdx, { closeMobileDrawer: true })
                      }
                      onSelectMantra={(chIdx, targetVerseIdx, m) =>
                        handleSelectSutraMantra(chIdx, targetVerseIdx, m, { closeMobileDrawer: true })
                      }
                      onOpenChapterInScroll={handleOpenChapterInScroll}
                    />
                  )}

                  {drawerTab === 'scroll' && (
                    <div
                      id="theater-scroll-scriptorium-shell"
                      className={`theater-scroll-drawer-wrap reader-unified-window is-mode-${drawerReadingMode} is-layout-${drawerViewLayout}`}
                      data-reading-mode={drawerReadingMode}
                      data-view-layout={drawerViewLayout}
                    >
                      {hasChapters && scrollChapter && (
                        <div
                          id="theater-scroll-chapter-nav"
                          className="theater-scroll-chapter-nav"
                          role="region"
                          aria-label={isMantraOnlyChapters ? '全卷咒语切换' : '全卷章节切换'}
                        >
                          <div className="theater-scroll-chapter-row">
                            <button
                              type="button"
                              className="theater-scroll-chapter-step"
                              disabled={resolvedScrollChapterIdx <= 0}
                              onClick={() => {
                                const next = Math.max(0, resolvedScrollChapterIdx - 1);
                                setViewedScrollChapterIdx(next);
                                setViewedScrollSubSectionIdx(null);
                                setDrawerFlowLimit(INITIAL_DRAWER_FLOW_LIMIT);
                                setDrawerVerseLimit(INITIAL_DRAWER_VERSE_LIMIT);
                              }}
                              aria-label={
                                isMantraOnlyChapters ? '在全卷中查看上一咒' : '在全卷中查看上一章'
                              }
                              title={isMantraOnlyChapters ? '查看上一咒' : '查看上一章'}
                            >
                              <ChevronLeft size={14} aria-hidden="true" />
                              <span>{isMantraOnlyChapters ? '上咒' : '上章'}</span>
                            </button>

                            <button
                              type="button"
                              className="theater-scroll-chapter-selector"
                              onClick={() => setDrawerTab('chapters')}
                              title={`点击打开${isMantraOnlyChapters ? '咒语' : '章节'}目录（共 ${stageChapters.length} ${isMantraOnlyChapters ? '段' : '章'} · ${stageEntry.verses.length.toLocaleString()} 句完整无截断）`}
                            >
                              <LayoutList size={13} aria-hidden="true" />
                              <span className="theater-scroll-chapter-ord">
                                {scrollChapter.ordinalLabel}
                              </span>
                              <span className="theater-scroll-chapter-title">
                                {stripRedundantChapterOrdinalPrefix(
                                  scrollChapter.title,
                                  scrollChapter.ordinalLabel
                                )}
                              </span>
                              <span className="theater-scroll-chapter-idx">
                                {resolvedScrollChapterIdx + 1}/{stageChapters.length}
                              </span>
                              <ChevronDown size={12} aria-hidden="true" />
                            </button>

                            <button
                              type="button"
                              className="theater-scroll-chapter-step is-next"
                              disabled={resolvedScrollChapterIdx >= stageChapters.length - 1}
                              onClick={() => {
                                const next = Math.min(
                                  stageChapters.length - 1,
                                  resolvedScrollChapterIdx + 1
                                );
                                setViewedScrollChapterIdx(next);
                                setViewedScrollSubSectionIdx(null);
                                setDrawerFlowLimit(INITIAL_DRAWER_FLOW_LIMIT);
                                setDrawerVerseLimit(INITIAL_DRAWER_VERSE_LIMIT);
                              }}
                              aria-label={
                                isMantraOnlyChapters ? '在全卷中查看下一咒' : '在全卷中查看下一章'
                              }
                              title={isMantraOnlyChapters ? '查看下一咒' : '查看下一章'}
                            >
                              <span>{isMantraOnlyChapters ? '下咒' : '下章'}</span>
                              <ChevronRight size={14} aria-hidden="true" />
                            </button>
                          </div>

                          {viewedScrollChapterIdx !== null &&
                            viewedScrollChapterIdx !== activeDisplayChapterIdx && (
                              <div className="theater-scroll-chapter-sync-row">
                                <span className="theater-scroll-chapter-sync-hint">
                                  正在浏览：{scrollChapter.ordinalLabel} · {scrollChapter.shortTitle}
                                </span>
                                <div className="theater-scroll-chapter-sync-actions">
                                  <button
                                    type="button"
                                    className="theater-scroll-sync-chip is-primary"
                                    onClick={() =>
                                      handleSelectChapter(
                                        resolvedScrollChapterIdx,
                                        scrollSlice.startIdx
                                      )
                                    }
                                  >
                                    <Play size={11} fill="currentColor" aria-hidden="true" />
                                    <span>
                                      {isMantraOnlyChapters ? '切至本咒诵读' : '切至本章诵读'}
                                    </span>
                                  </button>
                                  <button
                                    type="button"
                                    className="theater-scroll-sync-chip"
                                    onClick={() => {
                                      setViewedScrollChapterIdx(null);
                                      setViewedScrollSubSectionIdx(null);
                                      setDrawerFlowLimit(INITIAL_DRAWER_FLOW_LIMIT);
                                      setDrawerVerseLimit(INITIAL_DRAWER_VERSE_LIMIT);
                                    }}
                                  >
                                    {isMantraOnlyChapters ? '回到当前咒' : '回到当前章'}
                                  </button>
                                </div>
                              </div>
                            )}

                          {scrollChapter.mantras && scrollChapter.mantras.length > 0 && (
                            <div
                              id="theater-scroll-mantra-strip"
                              className="theater-scroll-mantra-strip"
                              role="group"
                              aria-label={`${scrollChapter.title}内含咒语（共 ${scrollChapter.mantras.length} 咒）`}
                            >
                              <span className="theater-scroll-mantra-label">
                                <Sparkles size={11} aria-hidden="true" />
                                <span>
                                  本{scrollChapter.kind === 'juan' ? '卷' : '章'}咒语
                                </span>
                              </span>
                              {scrollChapter.mantras.map((m) => {
                                const isActiveM =
                                  effectiveDisplayVerseIdx >= m.startVerseIdx &&
                                  effectiveDisplayVerseIdx <= m.endVerseIdx;
                                const mRange =
                                  m.endVerseIdx === m.startVerseIdx
                                    ? `第 ${m.startVerseIdx + 1} 句`
                                    : `第 ${m.startVerseIdx + 1}–${m.endVerseIdx + 1} 句`;
                                return (
                                  <button
                                    key={m.id}
                                    type="button"
                                    className={`theater-scroll-mantra-pill ${isActiveM ? 'is-active' : ''}`}
                                    onClick={() => {
                                      handleSelectSutraMantra(
                                        resolvedScrollChapterIdx,
                                        m.startVerseIdx,
                                        m
                                      );
                                      if (typeof window !== 'undefined') {
                                        window.requestAnimationFrame(() => {
                                          const shell = document.getElementById(
                                            'theater-scroll-scriptorium-shell'
                                          );
                                          if (!shell) return;
                                          const target =
                                            shell.querySelector<HTMLElement>(
                                              `[data-inline-mantra-id="${m.id}"]`
                                            ) ||
                                            shell.querySelector<HTMLElement>(
                                              `[data-play-verse-idx="${m.startVerseIdx}"]`
                                            );
                                          target?.scrollIntoView({
                                            behavior: 'smooth',
                                            block: 'start',
                                          });
                                        });
                                      }
                                    }}
                                    title={`直达 ${m.ordinalLabel} · ${m.title}（${mRange}）`}
                                  >
                                    <span className="theater-scroll-mantra-ord">
                                      {m.ordinalLabel}
                                    </span>
                                    <span className="theater-scroll-mantra-name">
                                      {m.shortTitle}
                                    </span>
                                  </button>
                                );
                              })}
                            </div>
                          )}

                          {scrollChapterSubs && (
                            <div
                              id="theater-scroll-sub-strip"
                              className="theater-scroll-sub-strip"
                              role="tablist"
                              aria-label={`${scrollChapter.title}分卷选择`}
                            >
                              {scrollChapter.verseCount <= 2400 && (
                                <button
                                  type="button"
                                  role="tab"
                                  aria-selected={resolvedScrollSubIdx === -1}
                                  className={`theater-scroll-sub-pill ${resolvedScrollSubIdx === -1 ? 'is-active' : ''}`}
                                  onClick={() => {
                                    setViewedScrollSubSectionIdx(-1);
                                    setDrawerFlowLimit(INITIAL_DRAWER_FLOW_LIMIT);
                                    setDrawerVerseLimit(INITIAL_DRAWER_VERSE_LIMIT);
                                  }}
                                >
                                  本章全{scrollChapterSubs.length}卷
                                </button>
                              )}
                              {scrollChapterSubs.map((sub) => {
                                const isSubSelected = resolvedScrollSubIdx === sub.index;
                                return (
                                  <button
                                    key={sub.id}
                                    type="button"
                                    role="tab"
                                    aria-selected={isSubSelected}
                                    className={`theater-scroll-sub-pill ${isSubSelected ? 'is-active' : ''}`}
                                    onClick={() => {
                                      setViewedScrollSubSectionIdx(sub.index);
                                      setDrawerFlowLimit(INITIAL_DRAWER_FLOW_LIMIT);
                                      setDrawerVerseLimit(INITIAL_DRAWER_VERSE_LIMIT);
                                    }}
                                    title={`${sub.label}（第 ${sub.startVerseIdx + 1}–${sub.endVerseIdx + 1} 句 · 共 ${sub.verseCount} 句）`}
                                  >
                                    {sub.shortLabel}
                                  </button>
                                );
                              })}
                            </div>
                          )}
                        </div>
                      )}

                      <div
                        className="reader-mode-bar is-drawer-compact"
                        role="region"
                        aria-label="全卷阅读心境、版式与文字层切换"
                      >
                        <div className="reader-mode-bar-main">
                          <div className="reader-mode-segmented" role="tablist" aria-label="三境阅读模式">
                            {READING_MODES.map((m) => (
                              <button
                                key={m.id}
                                type="button"
                                role="tab"
                                aria-selected={drawerReadingMode === m.id}
                                className={`reader-mode-pill ${drawerReadingMode === m.id ? 'active' : ''}`}
                                onClick={() => handleSelectDrawerReadingMode(m.id)}
                                title={m.taglineZh}
                              >
                                <span className="reader-mode-label-full">{m.labelZh}</span>
                                <span className="reader-mode-label-short">{m.shortLabelZh}</span>
                              </button>
                            ))}
                          </div>

                          <div className="reader-mode-bar-right">
                            {stageEntry.verses.length > 1 && (
                              <div className="reader-layout-segmented" role="group" aria-label="连诵流与逐句对照切换">
                                <button
                                  type="button"
                                  aria-pressed={drawerViewLayout === 'flow'}
                                  className={`reader-layout-pill ${drawerViewLayout === 'flow' ? 'active' : ''}`}
                                  onClick={() => handleSelectDrawerViewLayout('flow')}
                                  title="连诵流：古籍经折本式连贯通读"
                                >
                                  <AlignJustify size={12} aria-hidden="true" />
                                  <span>连诵流</span>
                                </button>
                                <button
                                  type="button"
                                  aria-pressed={drawerViewLayout === 'cards'}
                                  className={`reader-layout-pill ${drawerViewLayout === 'cards' ? 'active' : ''}`}
                                  onClick={() => handleSelectDrawerViewLayout('cards')}
                                  title="逐句对照：悉昙、拼读、IAST、古汉逐句并列跟诵"
                                >
                                  <LayoutList size={12} aria-hidden="true" />
                                  <span>逐句对照</span>
                                </button>
                              </div>
                            )}

                            <button
                              type="button"
                              aria-pressed={Boolean(fullSummaryConfig.showRainbowLineGuide)}
                              className={`reader-bar-chip ${fullSummaryConfig.showRainbowLineGuide ? 'active' : ''}`}
                              onClick={handleToggleDrawerRainbowGuide}
                              title="开启或关闭柔和防串行行底纹（长咒护眼）"
                            >
                              <span className="rainbow-swatch-icon" aria-hidden="true" />
                              <span>防串行</span>
                            </button>

                            {drawerReadingMode === 'philology' && isDrawerFangshanReconstructed && (
                              <button
                                type="button"
                                aria-pressed={Boolean(fullSummaryConfig.hideDerivedReference)}
                                className={`reader-bar-chip ${fullSummaryConfig.hideDerivedReference ? 'active' : ''}`}
                                onClick={handleToggleDrawerHideDerived}
                                title="切换为仅显示原碑实刻悉昙与古汉语，隐藏林氏法拟构"
                              >
                                <span>
                                  {fullSummaryConfig.hideDerivedReference
                                    ? '● 仅看原典实载'
                                    : '仅看原典实载'}
                                </span>
                              </button>
                            )}
                          </div>
                        </div>

                        {drawerViewLayout === 'cards' &&
                          stageEntry.verses.length > 1 &&
                          (() => {
                            const visibleDrawerLayers = THEATER_SCRIPT_LAYER_DEFS.filter(
                              (
                                layer
                              ): layer is (typeof THEATER_SCRIPT_LAYER_DEFS)[number] & {
                                key: keyof ScriptVisibilityConfig;
                              } =>
                                layer.key !== 'showTibetan' &&
                                (stageEntry.verses.length === 0 || Boolean(entryLayerPresence[layer.id]))
                            );
                            if (visibleDrawerLayers.length <= 1) return null;
                            return (
                              <div className="reader-script-chips-row" role="group" aria-label="全卷快速切换文字层">
                                <span className="reader-script-chips-label">文字层</span>
                                {visibleDrawerLayers.map((layer) => {
                                  const isOn = Boolean(fullSummaryConfig[layer.key]);
                                  return (
                                    <button
                                      key={layer.key}
                                      type="button"
                                      aria-pressed={isOn}
                                      className={`reader-script-mini-pill ${isOn ? 'is-on' : ''}`}
                                      onClick={() => handleToggleDrawerLayer(layer.key)}
                                    >
                                      <span className="reader-script-mini-dot" aria-hidden="true" />
                                      <span>{layer.label}</span>
                                    </button>
                                  );
                                })}
                              </div>
                            );
                          })()}
                      </div>

                      <div className="verses-stack theater-drawer-verses-stack">
                        {(progressiveHydrationStatus === 'loading' ||
                          progressiveHydrationStatus === 'error') &&
                          expectedTotalVerses > stageEntry.verses.length && (
                            <div
                              className={`reader-progressive-hydration-banner is-${progressiveHydrationStatus}`}
                              role="status"
                              aria-live="polite"
                            >
                              {progressiveHydrationStatus === 'loading' ? (
                                <>
                                  <Loader2 size={14} className="spin-icon" aria-hidden="true" />
                                  <span>
                                    正在展开 GRETIL 梵本全经（已载入开卷 {stageEntry.verses.length} /{' '}
                                    {expectedTotalVerses.toLocaleString()} 句）…
                                  </span>
                                </>
                              ) : (
                                <>
                                  <span>
                                    当前仅载入开卷 {stageEntry.verses.length} /{' '}
                                    {expectedTotalVerses.toLocaleString()} 句（全本拉取暂未成功）
                                  </span>
                                  <button
                                    type="button"
                                    className="reader-progressive-retry-btn"
                                    onClick={retryProgressiveHydration}
                                  >
                                    <RotateCcw size={12} aria-hidden="true" />
                                    <span>重试加载全本</span>
                                  </button>
                                </>
                              )}
                            </div>
                          )}
                        <Suspense
                          fallback={
                            <div className="companion-loading-row">
                              <Loader2 size={14} className="spin-icon" />
                              <span>正在加载全咒汇总卷轴…</span>
                            </div>
                          }
                        >
                          {(() => {
                            const drawerConfig: ScriptVisibilityConfig = isSingleLayerCard
                              ? { ...fullSummaryConfig, showClassicalZh: true }
                              : fullSummaryConfig;
                            const drawerActiveVerseIndex = isHanPlayingThis
                              ? hanPlaybackState.activeClauseIndex !== null
                                ? (stageEntry.verses[hanPlaybackState.activeClauseIndex]?.index ??
                                  hanPlaybackState.activeClauseIndex + 1)
                                : null
                              : playbackState.isPlaying
                                ? playbackState.currentVerseIndex
                                : null;

                            if (drawerViewLayout === 'flow' || stageEntry.verses.length <= 1) {
                              const visibleDrawerLayers = THEATER_SCRIPT_LAYER_DEFS.filter(
                                (
                                  layer
                                ): layer is (typeof THEATER_SCRIPT_LAYER_DEFS)[number] & {
                                  key: keyof ScriptVisibilityConfig;
                                } =>
                                  layer.key !== 'showTibetan' &&
                                  (stageEntry.verses.length === 0 || Boolean(entryLayerPresence[layer.id]))
                              );
                              return (
                                <>
                                  <FullDharaniSummaryCard
                                    entry={scrollSlice.flowEntry}
                                    config={drawerConfig}
                                    activeVerseIndex={drawerActiveVerseIndex}
                                    verseArrayIndexOffset={scrollSlice.startIdx}
                                    summaryTitleOverride={scrollSlice.summaryTitleOverride}
                                    scriptLayerControls={
                                      visibleDrawerLayers.length > 1
                                        ? visibleDrawerLayers
                                        : undefined
                                    }
                                    onToggleScriptLayer={handleToggleDrawerLayer}
                                    embeddedMantras={scrollSlice.embeddedMantras}
                                    onPlayVerse={(vIdx) => startChantingFromVerse(stageEntry, vIdx)}
                                    onPlaySyllable={onPlaySingleSyllable}
                                    onToggleBracketIast={() =>
                                      onScriptConfigChange({
                                        ...scriptConfig,
                                        showPhoneticIastBracket:
                                          !scriptConfig.showPhoneticIastBracket,
                                      })
                                    }
                                    onToggleHideDerivedReference={handleToggleDrawerHideDerived}
                                    onToggleRainbowLineGuide={handleToggleDrawerRainbowGuide}
                                    onOpenWikiLinkEntry={(target) => {
                                      setDrawerTab(null);
                                      onOpenWikiLinkEntry?.(target);
                                    }}
                                  />

                                  <StreamSentinel
                                    className="theater-scroll-loadmore-card"
                                    hasMore={
                                      scrollSlice.visibleFlowCount < scrollSlice.totalInScope
                                    }
                                    loadedCount={scrollSlice.visibleFlowCount}
                                    totalCount={scrollSlice.totalInScope}
                                    unitLabel="句"
                                    batchSize={STREAM_DRAWER_FLOW_BATCH}
                                    onLoadMore={() =>
                                      setDrawerFlowLimit((cur) =>
                                        Math.min(
                                          scrollSlice.totalInScope,
                                          Math.max(cur, scrollSlice.visibleFlowCount) +
                                            STREAM_DRAWER_FLOW_BATCH
                                        )
                                      )
                                    }
                                    onLoadAll={() =>
                                      setDrawerFlowLimit(scrollSlice.totalInScope)
                                    }
                                  />

                                  {stageEntry.verses.length > 1 && (
                                    <div className="reader-flow-footer-prompt">
                                      <span>
                                        {hasChapters && scrollChapter
                                          ? `当前阅读：${scrollChapter.ordinalLabel} · ${scrollChapter.shortTitle}（本节 ${scrollSlice.totalInScope} 句 / 全经 ${stageEntry.verses.length.toLocaleString()} 句），点击任意句段即可跟读`
                                          : drawerReadingMode === 'chant'
                                            ? `当前为「持诵境 · 连诵流」（共 ${stageEntry.verses.length} 句），点击任意句段即可跟读`
                                            : `共 ${stageEntry.verses.length} 句 · 如需逐句并列对照、查看轻重律或单句分享`}
                                      </span>
                                      <button
                                        type="button"
                                        className="reader-flow-switch-btn"
                                        onClick={() => handleSelectDrawerViewLayout('cards')}
                                      >
                                        <LayoutList size={13} />
                                        <span>切换逐句对照 →</span>
                                      </button>
                                    </div>
                                  )}
                                </>
                              );
                            }

                            return (
                              <>
                                {scrollSlice.scopeVerses
                                  .slice(0, drawerVerseLimit)
                                  .map((verse, idx) => {
                                    const globalIdx = scrollSlice.startIdx + idx;
                                    const isVersePlaying =
                                      drawerActiveVerseIndex !== null &&
                                      drawerActiveVerseIndex === verse.index;
                                    return (
                                      <VerseBlock
                                        key={verse.id}
                                        verse={verse}
                                        config={drawerConfig}
                                        isVersePlaying={isVersePlaying}
                                        isLoadingAudio={
                                          isVersePlaying ? effectiveIsLoadingAudio : false
                                        }
                                        verseProgress={0}
                                        autoScroll={playbackState.autoScroll}
                                        mantraAnnotation={
                                          scrollSlice.mantraAnnotationByGlobalIdx.get(globalIdx) ??
                                          null
                                        }
                                        onOpenReconstruction={() => {
                                          const matchingMantra = allSutraMantras.find(
                                            (m) =>
                                              globalIdx >= m.startVerseIdx &&
                                              globalIdx <= m.endVerseIdx
                                          );
                                          if (matchingMantra) {
                                            openHanMantraReconstruction(matchingMantra);
                                          } else {
                                            openHanMantraReconstruction({
                                              id: verse.id,
                                              title:
                                                scrollSlice.mantraAnnotationByGlobalIdx.get(
                                                  globalIdx
                                                )?.title ||
                                                verse.tangNoteZh ||
                                                `第 ${verse.index} 句`,
                                              startVerseIdx: globalIdx,
                                              endVerseIdx: globalIdx,
                                            });
                                          }
                                        }}
                                        onPlayVerse={() =>
                                          startChantingFromVerse(stageEntry, globalIdx)
                                        }
                                        onPlaySyllable={onPlaySingleSyllable}
                                        onShareVerse={() => onRequestShare(stageEntry, globalIdx)}
                                      />
                                    );
                                  })}

                                <StreamSentinel
                                  className="verse-card"
                                  hasMore={scrollSlice.scopeVerses.length > drawerVerseLimit}
                                  loadedCount={drawerVerseLimit}
                                  totalCount={scrollSlice.scopeVerses.length}
                                  unitLabel="句"
                                  batchSize={STREAM_DRAWER_VERSE_BATCH}
                                  onLoadMore={() =>
                                    setDrawerVerseLimit((cur) =>
                                      Math.min(
                                        scrollSlice.scopeVerses.length,
                                        cur + STREAM_DRAWER_VERSE_BATCH
                                      )
                                    )
                                  }
                                  onLoadAll={() =>
                                    setDrawerVerseLimit(scrollSlice.scopeVerses.length)
                                  }
                                />
                              </>
                            );
                          })()}
                        </Suspense>

                        {hasChapters && scrollChapter && (() => {
                          const prevScrollCh =
                            resolvedScrollChapterIdx > 0
                              ? stageChapters[resolvedScrollChapterIdx - 1]
                              : null;
                          const nextScrollCh =
                            resolvedScrollChapterIdx >= 0 &&
                            resolvedScrollChapterIdx + 1 < stageChapters.length
                              ? stageChapters[resolvedScrollChapterIdx + 1]
                              : null;
                          const nextScrollSub =
                            scrollChapterSubs &&
                            resolvedScrollSubIdx >= 0 &&
                            resolvedScrollSubIdx + 1 < scrollChapterSubs.length
                              ? scrollChapterSubs[resolvedScrollSubIdx + 1]
                              : null;
                          return (
                            <div className="theater-scroll-chapter-footer">
                              <div className="theater-scroll-chapter-footer-meta">
                                {isMantraOnlyChapters
                                  ? `全经共 ${allSutraMantras.length} 咒`
                                  : `全经共 ${stageChapters.length} 章${allSutraMantras.length > 0 ? ` · 含 ${allSutraMantras.length} 咒` : ''}`}{' '}
                                · {stageEntry.verses.length.toLocaleString()} 句（完整收录无截断）
                              </div>
                              <div className="theater-scroll-chapter-footer-btns">
                                {prevScrollCh && (
                                  <button
                                    type="button"
                                    className="theater-scroll-turn-btn"
                                    onClick={() => {
                                      setViewedScrollChapterIdx(prevScrollCh.index);
                                      setViewedScrollSubSectionIdx(null);
                                      setDrawerFlowLimit(INITIAL_DRAWER_FLOW_LIMIT);
                                      setDrawerVerseLimit(INITIAL_DRAWER_VERSE_LIMIT);
                                    }}
                                  >
                                    <ChevronLeft size={13} aria-hidden="true" />
                                    <span>
                                      {isMantraOnlyChapters ? '上一咒' : '上一章'}：
                                      {prevScrollCh.shortTitle}
                                    </span>
                                  </button>
                                )}
                                {nextScrollSub ? (
                                  <button
                                    type="button"
                                    className="theater-scroll-turn-btn is-primary"
                                    onClick={() => {
                                      setViewedScrollSubSectionIdx(nextScrollSub.index);
                                      setDrawerFlowLimit(INITIAL_DRAWER_FLOW_LIMIT);
                                      setDrawerVerseLimit(INITIAL_DRAWER_VERSE_LIMIT);
                                    }}
                                  >
                                    <span>下一分卷：{nextScrollSub.shortLabel}</span>
                                    <ChevronRight size={13} aria-hidden="true" />
                                  </button>
                                ) : (
                                  nextScrollCh && (
                                    <button
                                      type="button"
                                      className="theater-scroll-turn-btn is-primary"
                                      onClick={() => {
                                        setViewedScrollChapterIdx(nextScrollCh.index);
                                        setViewedScrollSubSectionIdx(null);
                                        setDrawerFlowLimit(INITIAL_DRAWER_FLOW_LIMIT);
                                        setDrawerVerseLimit(INITIAL_DRAWER_VERSE_LIMIT);
                                      }}
                                    >
                                      <span>
                                        {isMantraOnlyChapters ? '下一咒' : '下一章'}：
                                        {nextScrollCh.shortTitle}
                                      </span>
                                      <ChevronRight size={13} aria-hidden="true" />
                                    </button>
                                  )
                                )}
                              </div>
                            </div>
                          );
                        })()}
                      </div>
                    </div>
                  )}

                  {drawerTab === 'original' && hasReadableSource && (
                    <Suspense
                      fallback={
                        <div className="companion-loading-row">
                          <Loader2 size={14} className="spin-icon" />
                          <span>正在加载权威原典正文…</span>
                        </div>
                      }
                    >
                      <InlineOriginalTextPanel
                        entry={currentEntry}
                        mode="inline"
                        onOpenModal={() => onSwitchToScriptorium('canon-reader')}
                        allEntries={allEntries}
                        onOpenWikiLinkEntry={(target) => {
                          setDrawerTab(null);
                          onOpenWikiLinkEntry?.(target);
                        }}
                        meritProfile={ownMeritProfile}
                      />
                    </Suspense>
                  )}

                  {drawerTab === 'merits' && (
                    <Suspense
                      fallback={
                        <div className="companion-loading-row">
                          <Loader2 size={14} className="spin-icon" />
                          <span>正在加载原典核验功德…</span>
                        </div>
                      }
                    >
                      <TheaterMeritsShowcase
                        entry={currentEntry}
                        ownMeritProfile={ownMeritProfile}
                        linkedMerits={linkedMerits}
                        loadingMerits={loadingMerits}
                        hasReadableSource={hasReadableSource}
                        onOpenOriginalTab={() => setDrawerTab('original')}
                        onOpenAiTab={() => setDrawerTab('ai')}
                        onOpenScriptorium={() => onSwitchToScriptorium('canon-reader')}
                      />
                    </Suspense>
                  )}

                  {drawerTab === 'ai' && (
                    <Suspense
                      fallback={
                        <div className="companion-loading-row">
                          <Loader2 size={14} className="spin-icon" />
                          <span>正在唤醒佛学 AI 伴读…</span>
                        </div>
                      }
                    >
                      <InlineCompanionAiPane
                        entry={currentEntry}
                        allEntries={allEntries}
                        canonCatalog={effectiveCanonCatalog}
                        onExpandFullAi={(ent) => {
                          setDrawerTab(null);
                          onSwitchToScriptorium('buddhist-ai');
                          onAskBuddhistAiFull(ent);
                        }}
                      />
                    </Suspense>
                  )}

                  {drawerTab === 'collection' && currentSutraCollection && (
                    <div id="theater-collection-drawer" className="theater-collection-drawer">
                      <div className="theater-collection-head">
                        <div className="theater-collection-head-info">
                          <h3 className="theater-collection-head-title">
                            合集 · {currentSutraCollection.tag.labelZh}
                          </h3>
                          <div className="theater-collection-head-meta">
                            <span>{currentSutraCollection.dbLabelZh}</span>
                            <span aria-hidden="true">·</span>
                            <span>
                              第 {currentSutraCollection.currentIndex + 1} / {currentSutraCollection.totalCount} 集
                            </span>
                          </div>
                        </div>

                        <button
                          id="theater-collection-binge-btn"
                          type="button"
                          className={`theater-collection-cta ${isPlayingCurrentCollection ? 'is-active' : ''}`}
                          onClick={handleBingePlayCollection}
                          title="将本经全部咒语设为当前上下滑动连播队列"
                        >
                          {isPlayingCurrentCollection ? (
                            <>
                              <Check size={13} aria-hidden="true" />
                              <span>连播中</span>
                            </>
                          ) : (
                            <>
                              <Play size={12} fill="currentColor" aria-hidden="true" />
                              <span>连播合集</span>
                            </>
                          )}
                        </button>
                      </div>

                      <div className="theater-collection-episode-list" role="list">
                        {currentSutraCollection.episodes.map((ep, epIdx) => {
                          const isEpPlaying = ep.id === currentEntry.id;
                          const isEpBookmarked = bookmarkedIds.has(ep.id);
                          const epTitleInfo = extractReaderDisplayTitle(ep.titleZh);
                          const epVerses = getEffectiveEntryVerseCount(ep);
                          return (
                            <div
                              key={ep.id}
                              role="listitem"
                              className={`theater-collection-ep-row ${isEpPlaying ? 'is-playing' : ''}`}
                            >
                              <button
                                type="button"
                                className="theater-collection-ep-btn"
                                onClick={() =>
                                  handleSelectCollectionEpisode(ep, currentSutraCollection.episodes)
                                }
                              >
                                <div className="theater-collection-ep-thumb">
                                  <MantraWheelSvg
                                    entry={ep}
                                    variant="mini-avatar"
                                    className="theater-collection-ep-wheel"
                                  />
                                  {isEpPlaying ? (
                                    <span className="theater-collection-playing-scrim">
                                      <span className="theater-eq-bars" aria-hidden="true">
                                        <i />
                                        <i />
                                        <i />
                                      </span>
                                      <span>播放中</span>
                                    </span>
                                  ) : (
                                    <span className="theater-collection-ep-dur">
                                      {epVerses > 0 ? `${epVerses}句` : '原典'}
                                    </span>
                                  )}
                                </div>

                                <div className="theater-collection-ep-info">
                                  <div className="theater-collection-ep-title">
                                    第 {epIdx + 1} 集：{epTitleInfo.shortTitle}
                                  </div>
                                  <div className="theater-collection-ep-meta">
                                    <span>{ep.taishoNo || ep.id}</span>
                                    {ep.translatorZh && (
                                      <>
                                        <span aria-hidden="true">·</span>
                                        <span>{ep.translatorZh}</span>
                                      </>
                                    )}
                                  </div>
                                </div>
                              </button>

                              <button
                                type="button"
                                className={`theater-collection-ep-like ${isEpBookmarked ? 'is-liked' : ''}`}
                                onClick={() => onToggleBookmark(ep.id)}
                                aria-label={isEpBookmarked ? '取消收藏' : '收藏'}
                                title={isEpBookmarked ? '取消收藏' : '收藏'}
                              >
                                <Heart size={13} fill={isEpBookmarked ? 'currentColor' : 'none'} />
                              </button>
                            </div>
                          );
                        })}
                        <div className="theater-collection-end-hint">
                          共收录同经 {currentSutraCollection.totalCount} 篇 · 到底了
                        </div>
                      </div>
                    </div>
                  )}

                  {drawerTab === 'library' && (
                    <div className="theater-library-drawer">
                      {playlist.length > 1 && (
                        <div className="theater-lib-section">
                          <div className="theater-lib-heading">
                            当前连播队列（第 {currentFeedIdx + 1} / {playlist.length} 条）
                          </div>
                          <div className="theater-lib-queue-list">
                            {playlist.slice(0, 60).map((item, qIdx) => {
                              const isCurrentItem = item.id === currentEntry.id;
                              const qTitle = extractReaderDisplayTitle(item.titleZh).shortTitle;
                              return (
                                <button
                                  key={item.id}
                                  type="button"
                                  className={`theater-lib-queue-item ${isCurrentItem ? 'active' : ''}`}
                                  onClick={() => {
                                    if (!isCurrentItem) {
                                      const dir: 'up' | 'down' = qIdx < currentFeedIdx ? 'down' : 'up';
                                      transitionToEntry(item, dir, true);
                                    }
                                    setDrawerTab(null);
                                  }}
                                >
                                  <span className="theater-lib-queue-idx">
                                    {isCurrentItem ? '▶' : qIdx + 1}
                                  </span>
                                  <span className="theater-lib-queue-name">{qTitle}</span>
                                  <span className="theater-lib-queue-code">{item.taishoNo}</span>
                                </button>
                              );
                            })}
                          </div>
                        </div>
                      )}

                      <div className="theater-lib-section">
                        <div className="theater-lib-heading">32 大权威佛典数据库（全库梵音卡）</div>
                        <div className="theater-lib-db-list">
                          {DATABASE_CATALOG_LIST.map((db) => {
                            const cnt =
                              db.id === 'cbeta_canon'
                                ? effectiveCanonCatalog.length || 5043
                                : dbCounts.get(db.id) || 0;
                            const isCurrentDb = activeDatabaseId === db.id;
                            return (
                              <button
                                key={db.id}
                                type="button"
                                className={`theater-lib-db-item ${isCurrentDb ? 'active' : ''}`}
                                onClick={() => {
                                  onSelectDatabaseId(db.id);
                                  setChannel('database');
                                  const nextList = buildTheaterFeedPlaylist({
                                    channel: 'database',
                                    allEntries,
                                    activeDatabaseId: db.id,
                                    bookmarkedIds,
                                    canonCatalog: effectiveCanonCatalog,
                                  });
                                  if (nextList.length > 0) {
                                    setFullscreenFeedIds(nextList.map((e) => e.id));
                                    setFeedAnchorId(nextList[0].id);
                                    transitionToEntry(nextList[0], 'up', true);
                                  }
                                  setDrawerTab(null);
                                }}
                              >
                                <span className="theater-lib-db-name">{db.labelZh}</span>
                                <span className="theater-lib-db-count">{cnt.toLocaleString()}</span>
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    </div>
                  )}
                </div>
              </aside>
            </>
          )}
        </div>
        )}
      </div>

      {/* 8. Mobile Fullscreen Search Sheet (Native Douyin Search — Never Jumps to Scriptorium) */}
      {searchOpen && (
        <div
          className="theater-mobile-search-overlay"
          role="dialog"
          aria-modal="true"
          aria-label="搜索经咒与佛典"
        >
          <div className="theater-mobile-search-bar">
            <Search size={16} className="theater-search-icon" />
            <input
              type="search"
              autoFocus
              className="theater-mobile-search-input"
              placeholder="搜索大悲咒、心经、楞严咒、大宝积经、梵文 IAST…"
              value={searchDraft}
              onChange={(e) => setSearchDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && searchDraft.trim()) {
                  e.preventDefault();
                  handleRunSearch(searchDraft);
                }
              }}
            />
            {searchDraft && (
              <button
                type="button"
                className="theater-search-clear"
                onClick={() => setSearchDraft('')}
                aria-label="清空搜索"
              >
                <X size={15} />
              </button>
            )}
            {searchDraft.trim() ? (
              <button
                type="button"
                className="theater-mobile-search-go"
                onClick={() => handleRunSearch(searchDraft)}
              >
                搜索
              </button>
            ) : (
              <button
                type="button"
                className="theater-mobile-search-cancel"
                onClick={() => setSearchOpen(false)}
              >
                取消
              </button>
            )}
          </div>

          <div className="theater-mobile-search-body">
            {!searchDraft.trim() ? (
              <>
                {searchHistory.length > 0 && (
                  <div className="theater-popular-section">
                    <div className="theater-popover-block-head">
                      <span className="theater-lib-heading">搜索历史</span>
                      <button
                        type="button"
                        className="theater-popover-clear-btn"
                        onClick={handleClearSearchHistory}
                      >
                        <Trash2 size={11} aria-hidden="true" />
                        <span>清空</span>
                      </button>
                    </div>
                    <div className="theater-history-chip-list">
                      {searchHistory.map((kw) => (
                        <span key={kw} className="theater-history-chip">
                          <button
                            type="button"
                            className="theater-history-chip-btn"
                            onClick={() => handleRunSearch(kw)}
                          >
                            {kw}
                          </button>
                          <button
                            type="button"
                            className="theater-history-chip-del"
                            onClick={() => handleRemoveHistoryItem(kw)}
                            aria-label={`删除搜索历史 ${kw}`}
                          >
                            <X size={11} />
                          </button>
                        </span>
                      ))}
                    </div>
                  </div>
                )}

                <div className="theater-popular-section">
                  <div className="theater-lib-heading">热门经咒直搜</div>
                  <div className="theater-popular-chips">
                    {POPULAR_SEARCH_CHIPS.map((kw) => (
                      <button
                        key={kw}
                        type="button"
                        className="theater-pop-chip"
                        onClick={() => handleRunSearch(kw)}
                      >
                        {kw}
                      </button>
                    ))}
                  </div>
                </div>
              </>
            ) : (
              <div className="theater-mobile-results-list">
                <button
                  type="button"
                  className="theater-search-option is-all is-query-cta"
                  onClick={() => handleRunSearch(searchDraft)}
                >
                  <span className="theater-search-opt-main">
                    <Search size={13} className="theater-search-opt-ico" aria-hidden="true" />
                    <span className="theater-search-opt-title">
                      查看「<strong>{searchDraft.trim()}</strong>」全部搜索结果
                    </span>
                  </span>
                  <span className="theater-search-opt-db is-accent">搜索</span>
                </button>
                {searchSuggestions.map((item, idx) => (
                  <button
                    key={`m-${item.kind}-${item.taishoNo}-${idx}`}
                    type="button"
                    className="theater-search-option"
                    onClick={() => handlePickSuggestion(item)}
                  >
                    <span className="theater-search-opt-main">
                      <span className="theater-search-opt-title">
                        {normalizeRareCharsForOsFilename(item.titleZh, { normalizeExtA: true })}
                      </span>
                      {item.taishoNo && (
                        <span className="theater-search-opt-code">{item.taishoNo}</span>
                      )}
                    </span>
                    <span className="theater-search-opt-db">{item.dbLabelZh}</span>
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {/* 9. In-Theater Douyin-Themed CBETA Canon Scripture Reader Modal */}
      {canonModalItem && (
        <Suspense
          fallback={
            <div className="th-canon-modal-backdrop" role="status">
              <div className="th-canon-modal-loading">
                <Loader2 size={18} className="spin-icon" />
                <span>正在打开《{canonModalItem.title}》原典…</span>
              </div>
            </div>
          }
        >
          <TheaterCanonReaderModal
            canonItem={canonModalItem}
            allEntries={allEntries}
            isBookmarked={bookmarkedIds.has(`canon-scripture-${canonModalItem.id}`)}
            onToggleBookmark={onToggleBookmark}
            onClose={() => setCanonModalItem(null)}
            onOpenWikiLinkEntry={(targetEntry) => {
              setCanonModalItem(null);
              if (targetEntry.verses.length > 0) {
                handleOpenCardFullscreen(targetEntry, [targetEntry, ...channelPlaylist]);
              } else {
                onOpenWikiLinkEntry?.(targetEntry);
              }
            }}
            onChantExtractedDharani={(hydratedCanonEntry) => {
              setCanonModalItem(null);
              handleOpenCardFullscreen(hydratedCanonEntry, [hydratedCanonEntry]);
            }}
          />
        </Suspense>
      )}

      {/* 10. 6-Layer Sanskrit Phonetic Reconstruction Studio (Strict Option B Reference Modal) */}
      {hanReconstructTarget && (
        <Suspense fallback={null}>
          <HanMantraReconstructionStudio
            open={true}
            onClose={() => setHanReconstructTarget(null)}
            zhText={hanReconstructTarget.zhText}
            sutraId={stageEntry.provenance?.cbetaId || stageEntry.taishoNo?.split(' ')[0]}
            sutraTitleZh={stageEntry.titleZh}
            mantraTitle={hanReconstructTarget.mantraTitle}
            translatorZh={stageEntry.translatorZh}
            surroundingProseZh={hanReconstructTarget.surroundingProseZh}
            sutraMantras={studioSutraMantras}
            activeMantraId={hanReconstructTarget.activeMantraId}
            corpusEntries={allEntries}
            theme="dark"
            onOpenParallelWitness={(witnessEntryId) => {
              const target = allEntries.find((e) => e.id === witnessEntryId);
              if (target) {
                handleOpenCardFullscreen(target, [target, ...channelPlaylist]);
              }
            }}
          />
        </Suspense>
      )}
    </div>
  );
};

export const DouyinMantraTheater = React.memo(DouyinMantraTheaterInner);
