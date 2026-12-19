import React, {
  Suspense,
  lazy,
  useCallback,
  useDeferredValue,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import {
  BookMarked,
  BookOpen,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Code2,
  Database,
  Disc3,
  Download,
  FileAudio,
  Flame,
  Globe,
  GraduationCap,
  Heart,
  Library,
  Link2,
  Loader2,
  Moon,
  Pause,
  Play,
  Repeat,
  ScrollText,
  Search,
  Share2,
  SlidersHorizontal,
  Sparkles,
  Sun,
  Volume2,
  X,
} from 'lucide-react';
import type {
  ActiveWorkspaceTab,
  DharaniEntry,
  ScriptVisibilityConfig,
} from '../../types/kosaTypes';
import type { CanonCatalogItem } from '../../core/canon/canonLibraryTypes';
import {
  DATABASE_CATALOG_LIST,
  getDatabaseMeta,
  resolveEntryDatabaseId,
  type DatabaseGroupId,
} from '../../core/databases/databaseCatalog';
import {
  getSearchSuggestions,
  type SearchSuggestionItem,
} from '../../core/search/searchEngine';
import {
  extractReaderDisplayTitle,
  resolveCuratedClassicPicks,
} from '../../core/reader/readingPresentation';
import {
  THEATER_CHANNELS,
  buildTheaterFeedPlaylist,
  resolveTheaterVerseDisplay,
  type TheaterFeedChannel,
} from '../../core/theater/theaterFeed';
import {
  sanskritAudioEngine,
  type AudioEngineMode,
  type PlaybackState,
} from '../../services/audio/sanskritAudioEngine';
import { useDharaniAudioExport } from '../../services/audio/dharaniAudioExportStore';
import {
  usePlaybackProgressBar,
  usePlaybackSyllable,
} from '../audio/usePlaybackSelector';
import {
  resolveMeritWikiLinksOnDemand,
  type MeritWikiLink,
} from '../../core/links/meritWikiLinkEngine';
import {
  loadMeritsEntry,
  type ScriptureMeritProfile,
} from '../../services/corpus/meritsService';
import { collectEntrySources } from '../../core/sources/entrySources';
import { BrandSealIcon } from '../common/BrandSealIcon';
import { PhoneticText } from '../common/PhoneticText';
import { FullDharaniSummaryCard } from '../reader/FullDharaniSummaryCard';
import { InlineCompanionAiPane } from '../reader/ReaderCompanionDrawer';
import {
  ensureEntryHydrated,
  isEntryHydrated,
} from '../../services/corpus/cloudCorpusService';

const InlineOriginalTextPanel = lazy(() =>
  import('../reader/InlineOriginalTextPanel').then((m) => ({
    default: m.InlineOriginalTextPanel,
  }))
);

type TheaterDrawerTab = 'scroll' | 'original' | 'merits' | 'ai' | 'library';

export interface DouyinMantraTheaterProps {
  activeEntry: DharaniEntry;
  allEntries: DharaniEntry[];
  canonCatalog: CanonCatalogItem[];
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
  onSelectSearchSuggestion: (item: SearchSuggestionItem) => void;
  onSubmitFullSearch: (query: string) => void;
  onSwitchToScriptorium: (targetTab?: ActiveWorkspaceTab) => void;
  onAskBuddhistAiFull: (entry: DharaniEntry) => void;
  onOpenWikiLinkEntry?: (targetEntry: DharaniEntry) => void;
  theme: 'light' | 'dark';
  onToggleTheme: () => void;
}

const RATE_STEPS = [0.65, 0.85, 1, 1.25, 1.5] as const;

const POPULAR_SEARCH_CHIPS = [
  '大白伞盖',
  '大悲咒',
  '心经',
  '药师咒',
  '佛顶尊胜',
  '楞严咒',
  '无量寿',
] as const;

const THEATER_LAYER_PILLS = [
  { key: 'showSiddham' as const, label: '悉昙' },
  { key: 'showModernPhoneticZh' as const, label: '拼读' },
  { key: 'showIast' as const, label: 'IAST' },
  { key: 'showClassicalZh' as const, label: '古汉' },
  { key: 'showDevanagari' as const, label: '天城' },
  { key: 'showMeaningZh' as const, label: '释义' },
];

/** Leaf-only subscriber for 60fps syllable spotlight (0 full-tree re-renders) */
const TheaterLiveSyllableHalo: React.FC<{
  isPlaying: boolean;
  isLoadingAudio: boolean;
  audioUnlocked: boolean;
}> = React.memo(({ isPlaying, isLoadingAudio, audioUnlocked }) => {
  const live = usePlaybackSyllable(isPlaying);
  const syl = live.currentSyllableInfo;

  if (isLoadingAudio) {
    return (
      <div className="theater-live-halo is-loading" role="status">
        <Loader2 size={14} className="spin-icon" />
        <span>正在唤醒 48kHz 古典梵音…</span>
      </div>
    );
  }

  if (isPlaying && syl) {
    return (
      <div className="theater-live-halo is-active" aria-live="off">
        <span className="theater-halo-dot" aria-hidden="true" />
        <span className="siddham-glyph theater-halo-siddham">{syl.siddham}</span>
        <span className="theater-halo-iast">{syl.iast}</span>
        {live.currentSyllableModernZh && (
          <span className="theater-halo-zh">
            <PhoneticText text={live.currentSyllableModernZh} />
          </span>
        )}
        <span className="theater-halo-weight">
          {syl.weight === 'guru' ? '— 重2拍' : '⏑ 轻1拍'}
        </span>
      </div>
    );
  }

  if (isPlaying) {
    return (
      <div className="theater-live-halo is-active">
        <span className="theater-halo-dot" aria-hidden="true" />
        <span>48kHz 古典梵音持诵中…</span>
      </div>
    );
  }

  return (
    <div className="theater-live-halo is-idle">
      <Play size={11} fill="currentColor" aria-hidden="true" />
      <span>
        {audioUnlocked
          ? '轻触继续持诵 · 上下滑切换经咒'
          : '轻触开启 48kHz 梵音 · 上下滑刷下一咒'}
      </span>
    </div>
  );
});

/** Video-grade hairline bottom progress scrubber with drag/click verse seek */
const TheaterBottomScrubber: React.FC<{
  totalVerses: number;
  focusVerseIdx: number;
  isPlaying: boolean;
  onSeekVerse: (verseIdx: number) => void;
}> = React.memo(({ totalVerses, focusVerseIdx, isPlaying, onSeekVerse }) => {
  const trackRef = useRef<HTMLDivElement | null>(null);
  const intraFillRef = useRef<HTMLDivElement | null>(null);
  const [draggingIdx, setDraggingIdx] = useState<number | null>(null);

  usePlaybackProgressBar(intraFillRef, {
    active: isPlaying,
    minFraction: 0.02,
    fallbackFraction: 0,
  });

  const safeTotal = Math.max(1, totalVerses);
  const effectiveIdx = draggingIdx !== null ? draggingIdx : focusVerseIdx;
  const macroRatio = safeTotal <= 1 ? (isPlaying ? 1 : 0) : effectiveIdx / (safeTotal - 1);

  const computeIdxFromClientX = useCallback(
    (clientX: number): number => {
      const rect = trackRef.current?.getBoundingClientRect();
      if (!rect || rect.width <= 0) return focusVerseIdx;
      const ratio = Math.min(1, Math.max(0, (clientX - rect.left) / rect.width));
      return Math.min(safeTotal - 1, Math.round(ratio * (safeTotal - 1)));
    },
    [focusVerseIdx, safeTotal]
  );

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    e.stopPropagation();
    const target = e.currentTarget;
    target.setPointerCapture?.(e.pointerId);
    const idx = computeIdxFromClientX(e.clientX);
    setDraggingIdx(idx);
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (draggingIdx === null) return;
    e.stopPropagation();
    setDraggingIdx(computeIdxFromClientX(e.clientX));
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (draggingIdx === null) return;
    e.stopPropagation();
    const finalIdx = computeIdxFromClientX(e.clientX);
    setDraggingIdx(null);
    onSeekVerse(finalIdx);
  };

  return (
    <div
      ref={trackRef}
      id="theater-video-scrubber"
      className={`theater-scrubber-wrap ${draggingIdx !== null ? 'is-dragging' : ''}`}
      role="slider"
      aria-label="咒句进度条（拖动跳转任意句段）"
      aria-valuemin={1}
      aria-valuemax={safeTotal}
      aria-valuenow={effectiveIdx + 1}
      tabIndex={0}
      onClick={(e) => e.stopPropagation()}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onPointerCancel={() => setDraggingIdx(null)}
    >
      {draggingIdx !== null && (
        <div
          className="theater-scrubber-tooltip"
          style={{ left: `${Math.min(92, Math.max(8, macroRatio * 100))}%` }}
        >
          第 {draggingIdx + 1} / {safeTotal} 句
        </div>
      )}
      <div className="theater-scrubber-track">
        {safeTotal > 1 ? (
          <div
            className="theater-scrubber-fill"
            style={{ width: `${Math.max(2, macroRatio * 100)}%` }}
          />
        ) : (
          <div
            ref={intraFillRef}
            className="theater-scrubber-fill is-gpu"
            style={{ transform: 'scaleX(0)' }}
          />
        )}
        <div
          className="theater-scrubber-thumb"
          style={{ left: `${macroRatio * 100}%` }}
        />
      </div>
    </div>
  );
});

const DouyinMantraTheaterInner: React.FC<DouyinMantraTheaterProps> = ({
  activeEntry,
  allEntries,
  canonCatalog,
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
  onSelectSearchSuggestion,
  onSubmitFullSearch,
  onSwitchToScriptorium,
  onAskBuddhistAiFull,
  onOpenWikiLinkEntry,
  theme,
  onToggleTheme,
}) => {
  const [channel, setChannel] = useState<TheaterFeedChannel>('recommend');
  const [focusVerseIdx, setFocusVerseIdx] = useState<number>(0);
  const [drawerTab, setDrawerTab] = useState<TheaterDrawerTab | null>(null);
  const [acousticOpen, setAcousticOpen] = useState<boolean>(false);
  const [searchOpen, setSearchOpen] = useState<boolean>(false);
  const [searchDraft, setSearchDraft] = useState<string>('');
  const deferredSearch = useDeferredValue(searchDraft);
  const [desktopSearchFocused, setDesktopSearchFocused] = useState<boolean>(false);
  const [slideAnim, setSlideAnim] = useState<'up' | 'down' | null>(null);
  const [dragOffsetY, setDragOffsetY] = useState<number>(0);
  const [centerPulse, setCenterPulse] = useState<'play' | 'pause' | null>(null);
  const [heartBurst, setHeartBurst] = useState<{ id: number; x: number; y: number } | null>(null);
  const [audioUnlocked, setAudioUnlocked] = useState<boolean>(false);
  const [fullTitleExpanded, setFullTitleExpanded] = useState<boolean>(false);

  // Local visibility overrides for the clean theater stage (default: Siddhaṃ + Phonetic + IAST + Classical Han)
  const [stageLayers, setStageLayers] = useState({
    showSiddham: true,
    showModernPhoneticZh: true,
    showIast: true,
    showClassicalZh: true,
    showDevanagari: false,
    showMeaningZh: false,
  });

  // On-demand merits & wiki-linked merits for active mantra
  const [ownMeritProfile, setOwnMeritProfile] = useState<ScriptureMeritProfile | null>(null);
  const [linkedMerits, setLinkedMerits] = useState<MeritWikiLink[]>([]);
  const [loadingMerits, setLoadingMerits] = useState<boolean>(false);

  const stageRef = useRef<HTMLDivElement | null>(null);
  const desktopSearchRef = useRef<HTMLDivElement | null>(null);
  const touchStartRef = useRef<{ x: number; y: number; locked: 'vertical' | 'horizontal' | null } | null>(null);
  const wheelCooldownRef = useRef<number>(0);
  const lastTapRef = useRef<{ time: number; timer: number | null }>({ time: 0, timer: null });
  const audioUnlockedRef = useRef<boolean>(false);
  audioUnlockedRef.current = audioUnlocked;

  // Build ordered playlist for active channel
  const playlist = useMemo(
    () =>
      buildTheaterFeedPlaylist({
        channel,
        allEntries,
        activeDatabaseId,
        bookmarkedIds,
        pinnedEntry: activeEntry,
      }),
    [channel, allEntries, activeDatabaseId, bookmarkedIds, activeEntry]
  );

  const currentFeedIdx = useMemo(() => {
    const found = playlist.findIndex((e) => e.id === activeEntry.id);
    return found >= 0 ? found : 0;
  }, [playlist, activeEntry.id]);

  const currentEntry = playlist[currentFeedIdx] || activeEntry;
  const nextEntry = currentFeedIdx + 1 < playlist.length ? playlist[currentFeedIdx + 1] : null;
  const prevEntry = currentFeedIdx > 0 ? playlist[currentFeedIdx - 1] : null;

  const dbMeta = useMemo(
    () => getDatabaseMeta(resolveEntryDatabaseId(currentEntry)),
    [currentEntry]
  );
  const displayTitle = useMemo(
    () => extractReaderDisplayTitle(currentEntry.titleZh),
    [currentEntry.titleZh]
  );
  const isBookmarked = bookmarkedIds.has(currentEntry.id);
  const hasReadableSource = useMemo(
    () => collectEntrySources(currentEntry).some((s) => s.exists),
    [currentEntry]
  );
  const curatedPicks = useMemo(() => resolveCuratedClassicPicks(allEntries), [allEntries]);

  const pendingAutoplayEntryIdRef = useRef<string | null>(null);

  // Reset verse focus & title expand on mantra switch + pre-hydrate & prewarm next mantra
  useEffect(() => {
    setFocusVerseIdx(0);
    setFullTitleExpanded(false);
    if (!currentEntry.id.startsWith('canon-scripture-') && !isEntryHydrated(currentEntry.id)) {
      void ensureEntryHydrated(currentEntry.id);
    }
    if (nextEntry && !nextEntry.id.startsWith('canon-scripture-') && !isEntryHydrated(nextEntry.id)) {
      void ensureEntryHydrated(nextEntry.id);
    }
    if (nextEntry?.verses[0]) {
      sanskritAudioEngine.prewarmSingleVerse(nextEntry.verses[0]);
    }
    if (currentEntry.verses[0]) {
      sanskritAudioEngine.prewarmSingleVerse(currentEntry.verses[0]);
    }
  }, [currentEntry.id, nextEntry]);

  // If user swiped into a cloud stub while audio was already unlocked, start chanting as soon as its shard hydrates
  useEffect(() => {
    if (
      pendingAutoplayEntryIdRef.current === currentEntry.id &&
      currentEntry.verses.length > 0 &&
      audioUnlockedRef.current
    ) {
      pendingAutoplayEntryIdRef.current = null;
      void sanskritAudioEngine.playVerses(currentEntry.verses, 0, false);
    }
  }, [currentEntry.id, currentEntry.verses]);

  // Follow live playback verse index cleanly
  useEffect(() => {
    if (!playbackState.isPlaying || playbackState.currentVerseIndex === null) return;
    const direct = currentEntry.verses[playbackState.currentVerseIndex - 1];
    if (direct && direct.index === playbackState.currentVerseIndex) {
      setFocusVerseIdx(playbackState.currentVerseIndex - 1);
      return;
    }
    const found = currentEntry.verses.findIndex((v) => v.index === playbackState.currentVerseIndex);
    if (found >= 0) setFocusVerseIdx(found);
  }, [playbackState.isPlaying, playbackState.currentVerseIndex, currentEntry.verses]);

  // Load merits lazily (direct bucketed entry + wiki-linked canonical merits)
  useEffect(() => {
    let cancelled = false;
    setOwnMeritProfile(null);
    setLinkedMerits([]);
    const loadAsync = async () => {
      setLoadingMerits(true);
      try {
        const directId = currentEntry.provenance.cbetaId || currentEntry.taishoNo;
        const [entryProfile, directProfile, links] = await Promise.all([
          loadMeritsEntry(currentEntry.id).catch(() => null),
          directId && directId !== currentEntry.id
            ? loadMeritsEntry(directId).catch(() => null)
            : Promise.resolve(null),
          resolveMeritWikiLinksOnDemand({
            entry: currentEntry,
            allEntries,
            canonCatalog,
          }).catch(() => []),
        ]);
        if (cancelled) return;
        const own = entryProfile?.hasMerits
          ? entryProfile
          : directProfile?.hasMerits
            ? directProfile
            : null;
        if (own) setOwnMeritProfile(own);
        setLinkedMerits(links || []);
      } finally {
        if (!cancelled) setLoadingMerits(false);
      }
    };
    void loadAsync();
    return () => {
      cancelled = true;
    };
  }, [currentEntry, allEntries, canonCatalog]);

  // Audio export hook for MP3 / WAV inside the Acoustic Sheet
  const {
    isExporting,
    exportingFormat,
    progress: exportProgress,
    exportedMp3,
    exportedWav,
    triggerDownload,
  } = useDharaniAudioExport({
    entryId: currentEntry.id,
    dharaniTitle: currentEntry.titleZh,
    verses: currentEntry.verses,
    rate: playbackState.rate,
    voice: playbackState.voice,
    mode: playbackState.mode,
  });

  // Search suggestions
  const searchSuggestions = useMemo(() => {
    const q = deferredSearch.trim();
    if (!q) return [];
    return getSearchSuggestions(allEntries, q, 8, 'all', { preferDharaniDatabase: true });
  }, [allEntries, deferredSearch]);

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

  const startChantingFromVerse = useCallback(
    (entry: DharaniEntry, startIdx: number) => {
      if (entry.verses.length === 0) return;
      const clamped = Math.max(0, Math.min(entry.verses.length - 1, startIdx));
      setAudioUnlocked(true);
      audioUnlockedRef.current = true;
      setFocusVerseIdx(clamped);
      void sanskritAudioEngine.playVerses(entry.verses, clamped, false);
    },
    []
  );

  const togglePlayPause = useCallback(() => {
    if (playbackState.isPlaying) {
      onStopPlayback();
      setCenterPulse('pause');
      window.setTimeout(() => setCenterPulse(null), 560);
    } else {
      startChantingFromVerse(currentEntry, focusVerseIdx);
      setCenterPulse('play');
      window.setTimeout(() => setCenterPulse(null), 560);
    }
  }, [playbackState.isPlaying, onStopPlayback, startChantingFromVerse, currentEntry, focusVerseIdx]);

  const jumpToFeedIndex = useCallback(
    (targetIdx: number, direction: 'up' | 'down') => {
      if (targetIdx < 0 || targetIdx >= playlist.length) return;
      const target = playlist[targetIdx];
      if (!target) return;
      setSlideAnim(direction);
      window.setTimeout(() => setSlideAnim(null), 320);
      onStopPlayback();
      onSelectEntry(target.id);
      if (audioUnlockedRef.current) {
        if (target.verses.length > 0) {
          pendingAutoplayEntryIdRef.current = null;
          window.setTimeout(() => {
            void sanskritAudioEngine.playVerses(target.verses, 0, false);
          }, 60);
        } else {
          pendingAutoplayEntryIdRef.current = target.id;
        }
      }
    },
    [playlist, onStopPlayback, onSelectEntry]
  );

  const goNext = useCallback(() => {
    if (currentFeedIdx + 1 < playlist.length) {
      jumpToFeedIndex(currentFeedIdx + 1, 'up');
    }
  }, [currentFeedIdx, playlist.length, jumpToFeedIndex]);

  const goPrev = useCallback(() => {
    if (currentFeedIdx > 0) {
      jumpToFeedIndex(currentFeedIdx - 1, 'down');
    }
  }, [currentFeedIdx, jumpToFeedIndex]);

  const stepVerse = useCallback(
    (delta: number) => {
      if (currentEntry.verses.length <= 1) return;
      const nextIdx = Math.max(
        0,
        Math.min(currentEntry.verses.length - 1, focusVerseIdx + delta)
      );
      if (nextIdx === focusVerseIdx) return;
      setFocusVerseIdx(nextIdx);
      if (playbackState.isPlaying) {
        startChantingFromVerse(currentEntry, nextIdx);
      }
    },
    [currentEntry, focusVerseIdx, playbackState.isPlaying, startChantingFromVerse]
  );

  const handleSeekVerse = useCallback(
    (targetIdx: number) => {
      setFocusVerseIdx(targetIdx);
      if (playbackState.isPlaying || audioUnlockedRef.current) {
        startChantingFromVerse(currentEntry, targetIdx);
      }
    },
    [currentEntry, playbackState.isPlaying, startChantingFromVerse]
  );

  // Keyboard shortcuts (exact Douyin Web controls: ↑/↓ mantra, Space play/pause, ←/→ verse, Esc close)
  useEffect(() => {
    const onKeyDown = (ev: KeyboardEvent) => {
      const t = ev.target as HTMLElement | null;
      const inInput =
        t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable);
      if (ev.key === 'Escape') {
        if (searchOpen) setSearchOpen(false);
        else if (acousticOpen) setAcousticOpen(false);
        else if (drawerTab) setDrawerTab(null);
        return;
      }
      if (inInput || drawerTab || searchOpen) return;
      if (ev.key === 'ArrowDown' || ev.key.toLowerCase() === 'j') {
        ev.preventDefault();
        goNext();
      } else if (ev.key === 'ArrowUp' || ev.key.toLowerCase() === 'k') {
        ev.preventDefault();
        goPrev();
      } else if (ev.key === ' ') {
        ev.preventDefault();
        togglePlayPause();
      } else if (ev.key === 'ArrowRight') {
        ev.preventDefault();
        stepVerse(1);
      } else if (ev.key === 'ArrowLeft') {
        ev.preventDefault();
        stepVerse(-1);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [drawerTab, searchOpen, acousticOpen, goNext, goPrev, togglePlayPause, stepVerse]);

  // Desktop mouse wheel snap on the stage
  const handleStageWheel = useCallback(
    (e: React.WheelEvent<HTMLDivElement>) => {
      if (drawerTab || acousticOpen || searchOpen) return;
      if (Math.abs(e.deltaY) < 28) return;
      const now = Date.now();
      if (now - wheelCooldownRef.current < 680) return;
      wheelCooldownRef.current = now;
      if (e.deltaY > 0) goNext();
      else goPrev();
    },
    [drawerTab, acousticOpen, searchOpen, goNext, goPrev]
  );

  // Mobile vertical touch swipe with live drag follow
  const handleTouchStart = useCallback(
    (e: React.TouchEvent<HTMLDivElement>) => {
      if (drawerTab || acousticOpen || searchOpen || e.touches.length !== 1) return;
      const target = e.target as HTMLElement | null;
      if (target?.closest('button, a, input, select, #theater-video-scrubber')) return;
      const touch = e.touches[0];
      touchStartRef.current = { x: touch.clientX, y: touch.clientY, locked: null };
    },
    [drawerTab, acousticOpen, searchOpen]
  );

  const handleTouchMove = useCallback((e: React.TouchEvent<HTMLDivElement>) => {
    const start = touchStartRef.current;
    if (!start || e.touches.length !== 1) return;
    const touch = e.touches[0];
    const dx = touch.clientX - start.x;
    const dy = touch.clientY - start.y;
    if (!start.locked) {
      if (Math.abs(dy) > 10 && Math.abs(dy) > Math.abs(dx)) {
        start.locked = 'vertical';
      } else if (Math.abs(dx) > 10) {
        start.locked = 'horizontal';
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
    if (!start || start.locked !== 'vertical') {
      setDragOffsetY(0);
      return;
    }
    const finalDrag = dragOffsetY;
    setDragOffsetY(0);
    if (finalDrag < -24) {
      goNext();
    } else if (finalDrag > 24) {
      goPrev();
    }
  }, [dragOffsetY, goNext, goPrev]);

  // Single tap -> play/pause; Double tap -> ❤️ heart/bookmark burst (exact Douyin feel!)
  const handleStageTap = useCallback(
    (e: React.MouseEvent<HTMLDivElement>) => {
      const target = e.target as HTMLElement | null;
      if (target?.closest('button, a, input, select, .theater-right-rail, .theater-caption-zone, #theater-video-scrubber, .theater-acoustic-popover')) {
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
    [acousticOpen, isBookmarked, onToggleBookmark, currentEntry.id, togglePlayPause]
  );

  // Focal verse + prev/next preview verses
  const activeVerse = currentEntry.verses[focusVerseIdx] || currentEntry.verses[0] || null;
  const prevVerse = focusVerseIdx > 0 ? currentEntry.verses[focusVerseIdx - 1] : null;
  const nextVerse =
    focusVerseIdx + 1 < currentEntry.verses.length
      ? currentEntry.verses[focusVerseIdx + 1]
      : null;

  const activeVerseDisplay = useMemo(
    () => (activeVerse ? resolveTheaterVerseDisplay(activeVerse, false) : null),
    [activeVerse]
  );
  const prevVerseDisplay = useMemo(
    () => (prevVerse ? resolveTheaterVerseDisplay(prevVerse, false) : null),
    [prevVerse]
  );
  const nextVerseDisplay = useMemo(
    () => (nextVerse ? resolveTheaterVerseDisplay(nextVerse, false) : null),
    [nextVerse]
  );

  const activeMeritTags = useMemo(() => {
    if (ownMeritProfile?.hasMerits && ownMeritProfile.tags.length > 0) {
      return ownMeritProfile.tags.slice(0, 3);
    }
    if (linkedMerits[0]?.tags?.length) {
      return linkedMerits[0].tags.slice(0, 3);
    }
    return [];
  }, [ownMeritProfile, linkedMerits]);

  const hasMeritDot = Boolean(ownMeritProfile?.hasMerits || linkedMerits.length > 0);
  const rateLabel = `${
    Number.isInteger(playbackState.rate)
      ? playbackState.rate.toFixed(1)
      : Number(playbackState.rate).toFixed(2).replace(/0$/, '')
  }x`;

  const cycleRate = () => {
    const idx = RATE_STEPS.findIndex((r) => Math.abs(r - playbackState.rate) < 0.04);
    sanskritAudioEngine.setRate(RATE_STEPS[(idx + 1) % RATE_STEPS.length]);
  };

  const handlePickChannel = (nextCh: TheaterFeedChannel) => {
    setChannel(nextCh);
    const nextList = buildTheaterFeedPlaylist({
      channel: nextCh,
      allEntries,
      activeDatabaseId,
      bookmarkedIds,
      pinnedEntry: nextCh === 'recommend' ? currentEntry : null,
    });
    if (nextList.length > 0 && !nextList.some((e) => e.id === currentEntry.id)) {
      onStopPlayback();
      onSelectEntry(nextList[0].id);
    }
  };

  const handlePickSuggestion = (item: SearchSuggestionItem) => {
    setSearchOpen(false);
    setDesktopSearchFocused(false);
    setSearchDraft('');
    if (item.entry) {
      onStopPlayback();
      onSelectEntry(item.entry.id);
      return;
    }
    // Non-mantra canon scripture / Taisho opens in Scriptorium reader cleanly
    onSwitchToScriptorium('canon-reader');
    onSelectSearchSuggestion(item);
  };

  const handleRunSearch = (rawQuery: string) => {
    const q = rawQuery.trim();
    if (!q) return;
    setSearchOpen(false);
    setDesktopSearchFocused(false);
    onSwitchToScriptorium('canon-reader');
    onSubmitFullSearch(q);
  };

  const fullSummaryConfig = useMemo<ScriptVisibilityConfig>(
    () => ({
      ...scriptConfig,
      showFullCombinedSummary: true,
      showSiddham: stageLayers.showSiddham,
      showModernPhoneticZh: stageLayers.showModernPhoneticZh,
      showIast: stageLayers.showIast,
      showClassicalZh: stageLayers.showClassicalZh,
      showDevanagari: stageLayers.showDevanagari,
      showMeaningZh: stageLayers.showMeaningZh,
      showRainbowLineGuide: false,
    }),
    [scriptConfig, stageLayers]
  );

  return (
    <div
      id="douyin-mantra-theater"
      className={`theater-root ${drawerTab ? 'has-drawer-open' : ''} ${playbackState.isPlaying ? 'is-chanting' : ''}`}
      data-theme-mode={theme}
    >
      {/* 1. Desktop Douyin-Web Left Navigation Rail */}
      <aside className="theater-left-rail" aria-label="梵音剧场主导航">
        <button
          type="button"
          className="theater-brand-btn"
          onClick={() => handlePickChannel('recommend')}
          title="梵音宝典 · 抖音沉浸刷咒剧场"
        >
          <span className="brand-seal theater-brand-seal" aria-hidden="true">
            <BrandSealIcon />
          </span>
          <span className="theater-brand-text">
            <strong>梵音宝典</strong>
            <span>沉浸剧场</span>
          </span>
        </button>

        <nav className="theater-rail-nav" aria-label="刷咒频道">
          {THEATER_CHANNELS.map((ch) => {
            const active = channel === ch.id;
            const Icon =
              ch.id === 'recommend'
                ? Flame
                : ch.id === 'classics'
                  ? Sparkles
                  : ch.id === 'database'
                    ? Database
                    : Heart;
            return (
              <button
                key={ch.id}
                id={`theater-channel-desktop-${ch.id}`}
                type="button"
                className={`theater-rail-item ${active ? 'active' : ''}`}
                onClick={() => handlePickChannel(ch.id)}
              >
                <Icon size={18} aria-hidden="true" />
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
          <button
            type="button"
            className="theater-rail-item"
            onClick={() => onSwitchToScriptorium('buddhist-ai')}
          >
            <Sparkles size={17} aria-hidden="true" />
            <span>佛经 AI 工作台</span>
          </button>
          <a href="/topic" className="theater-rail-item">
            <BookMarked size={17} aria-hidden="true" />
            <span>佛学百科</span>
          </a>
        </nav>
      </aside>

      {/* 2. Main Theater Column (Top Bar + Stage + Side/Bottom Drawer) */}
      <div className="theater-workspace">
        {/* Desktop Sleek Top Bar */}
        <header className="theater-desktop-topbar">
          <div className="theater-desktop-search" ref={desktopSearchRef}>
            <Search size={15} className="theater-search-icon" aria-hidden="true" />
            <input
              id="theater-search-input"
              type="search"
              className="theater-search-field"
              placeholder="搜索咒语、大悲咒、心经、楞严咒、梵文 IAST 或经号…"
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
            <button
              type="button"
              className="theater-search-submit"
              onClick={() => handleRunSearch(searchDraft)}
            >
              搜索
            </button>

            {desktopSearchFocused && searchDraft.trim() && (
              <div className="theater-search-popover" role="listbox">
                {searchSuggestions.length === 0 ? (
                  <button
                    type="button"
                    className="theater-search-option"
                    onClick={() => handleRunSearch(searchDraft)}
                  >
                    <span>按数据库查看「{searchDraft.trim()}」全库检索结果 →</span>
                  </button>
                ) : (
                  searchSuggestions.map((item, idx) => (
                    <button
                      key={`${item.kind}-${item.taishoNo}-${idx}`}
                      type="button"
                      className="theater-search-option"
                      onClick={() => handlePickSuggestion(item)}
                    >
                      <span className="theater-search-opt-title">{item.titleZh}</span>
                      <span className="theater-search-opt-db">{item.dbLabelZh}</span>
                    </button>
                  ))
                )}
              </div>
            )}
          </div>

          <div className="theater-topbar-actions">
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
          </div>
        </header>

        {/* Stage + Optional Comments-Style Side Drawer */}
        <div className="theater-stage-layout">
          <div
            ref={stageRef}
            id="theater-video-stage"
            className={`theater-stage-card ${slideAnim ? `is-slide-${slideAnim}` : ''}`}
            onWheel={handleStageWheel}
            onTouchStart={handleTouchStart}
            onTouchMove={handleTouchMove}
            onTouchEnd={handleTouchEnd}
            onClick={handleStageTap}
          >
            {/* Ambient Living Sacred Background */}
            <div className="theater-ambient-bg" aria-hidden="true">
              <div className="theater-ambient-orb orb-1" />
              <div className="theater-ambient-orb orb-2" />
              <svg className="theater-mandala-watermark" viewBox="0 0 400 400" fill="none">
                <circle cx="200" cy="200" r="176" stroke="currentColor" strokeWidth="0.8" strokeDasharray="4 6" />
                <circle cx="200" cy="200" r="138" stroke="currentColor" strokeWidth="0.7" />
                <circle cx="200" cy="200" r="96" stroke="currentColor" strokeWidth="0.6" strokeDasharray="2 5" />
                <polygon points="200,32 346,284 54,284" stroke="currentColor" strokeWidth="0.6" />
                <polygon points="200,368 54,116 346,116" stroke="currentColor" strokeWidth="0.6" />
              </svg>
            </div>

            {/* Mobile Translucent Top Overlay Header (Douyin Mobile style!) */}
            <div className="theater-mobile-top-overlay">
              <button
                id="theater-mobile-search-btn"
                type="button"
                className="theater-mobile-icon-btn"
                onClick={(e) => {
                  e.stopPropagation();
                  setSearchOpen(true);
                }}
                aria-label="搜索经咒"
                title="搜索经咒"
              >
                <Search size={18} />
              </button>

              <div className="theater-mobile-channel-tabs" role="tablist" aria-label="刷咒频道">
                {THEATER_CHANNELS.map((ch) => (
                  <button
                    key={ch.id}
                    id={`theater-channel-mobile-${ch.id}`}
                    type="button"
                    role="tab"
                    aria-selected={channel === ch.id}
                    className={`theater-mobile-tab ${channel === ch.id ? 'active' : ''}`}
                    onClick={(e) => {
                      e.stopPropagation();
                      handlePickChannel(ch.id);
                    }}
                  >
                    <span>{ch.shortLabelZh}</span>
                  </button>
                ))}
              </div>

              <div className="theater-mobile-top-right">
                <button
                  id="btn-switch-to-scriptorium-mobile"
                  type="button"
                  className="theater-mobile-scriptorium-pill"
                  onClick={(e) => {
                    e.stopPropagation();
                    onSwitchToScriptorium('canon-reader');
                  }}
                >
                  精读
                </button>
                <button
                  type="button"
                  className="theater-mobile-icon-btn"
                  onClick={(e) => {
                    e.stopPropagation();
                    onToggleTheme();
                  }}
                  aria-label="切换明暗主题"
                >
                  {theme === 'dark' ? <Sun size={16} /> : <Moon size={16} />}
                </button>
              </div>
            </div>

            {/* Center Dynamic Calligraphic Lyrics Stage */}
            <div
              className="theater-lyrics-canvas"
              style={
                dragOffsetY !== 0
                  ? { transform: `translate3d(0, ${dragOffsetY}px, 0)`, transition: 'none' }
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
                      handlePickChannel('recommend');
                    }}
                  >
                    回到推荐剧场
                  </button>
                </div>
              ) : (
                <>
                  {/* Dimmed Previous Verse Preview */}
                  {prevVerseDisplay && (
                    <button
                      type="button"
                      className="theater-verse-ghost is-prev"
                      onClick={(e) => {
                        e.stopPropagation();
                        stepVerse(-1);
                      }}
                      title="跳回上一句"
                    >
                      {stageLayers.showSiddham && prevVerseDisplay.siddham && (
                        <div className="siddham-glyph theater-ghost-siddham">
                          {prevVerseDisplay.siddham}
                        </div>
                      )}
                      <div className="theater-ghost-sub">
                        {prevVerseDisplay.modernPhoneticZh ||
                          prevVerseDisplay.classicalZh ||
                          prevVerseDisplay.iast}
                      </div>
                    </button>
                  )}

                  {/* Leaf Live Syllable Spotlight / Play Prompt */}
                  <TheaterLiveSyllableHalo
                    isPlaying={playbackState.isPlaying}
                    isLoadingAudio={Boolean(playbackState.isLoadingAudio)}
                    audioUnlocked={audioUnlocked}
                  />

                  {/* HERO FOCAL VERSE (Star of the Video Stage!) */}
                  {activeVerseDisplay ? (
                    <div
                      key={`${currentEntry.id}-v-${focusVerseIdx}`}
                      className={`theater-verse-focal ${playbackState.isPlaying ? 'is-glowing' : ''}`}
                    >
                      {stageLayers.showSiddham && activeVerseDisplay.siddham && (
                        <div className="siddham-glyph theater-focal-siddham">
                          {activeVerseDisplay.siddham}
                        </div>
                      )}

                      {stageLayers.showModernPhoneticZh && activeVerseDisplay.modernPhoneticZh && (
                        <div className="theater-focal-phonetic">
                          <PhoneticText text={activeVerseDisplay.modernPhoneticZh} />
                        </div>
                      )}

                      {stageLayers.showIast && activeVerseDisplay.iast && (
                        <div className="theater-focal-iast">{activeVerseDisplay.iast}</div>
                      )}

                      {stageLayers.showClassicalZh && activeVerseDisplay.classicalZh && (
                        <div className="theater-focal-classical">
                          {activeVerseDisplay.classicalZh}
                        </div>
                      )}

                      {stageLayers.showDevanagari && activeVerseDisplay.devanagari && (
                        <div className="theater-focal-devanagari">
                          {activeVerseDisplay.devanagari}
                        </div>
                      )}

                      {stageLayers.showMeaningZh && activeVerseDisplay.meaningZh && (
                        <div className="theater-focal-meaning">
                          {activeVerseDisplay.meaningZh}
                        </div>
                      )}
                    </div>
                  ) : (
                    <div className="theater-verse-focal">
                      <div className="theater-focal-classical">{displayTitle.shortTitle}</div>
                      <div className="theater-focal-meaning">
                        {currentEntry.meritsAndSummaryZh || '点击右侧「原典」阅读完整经文内容'}
                      </div>
                    </div>
                  )}

                  {/* Dimmed Upcoming Verse Preview */}
                  {nextVerseDisplay && (
                    <button
                      type="button"
                      className="theater-verse-ghost is-next"
                      onClick={(e) => {
                        e.stopPropagation();
                        stepVerse(1);
                      }}
                      title="跳至下一句"
                    >
                      {stageLayers.showSiddham && nextVerseDisplay.siddham && (
                        <div className="siddham-glyph theater-ghost-siddham">
                          {nextVerseDisplay.siddham}
                        </div>
                      )}
                      <div className="theater-ghost-sub">
                        {nextVerseDisplay.modernPhoneticZh ||
                          nextVerseDisplay.classicalZh ||
                          nextVerseDisplay.iast}
                      </div>
                    </button>
                  )}
                </>
              )}
            </div>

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
            <div className="theater-right-rail" role="toolbar" aria-label="经咒互动工具栏">
              <button
                id="theater-action-library"
                type="button"
                className="theater-rail-avatar-btn"
                onClick={(e) => {
                  e.stopPropagation();
                  setDrawerTab((cur) => (cur === 'library' ? null : 'library'));
                }}
                title={`当前经库：${dbMeta.labelZh} · 点击切换 32 大佛典库`}
              >
                <span className="theater-avatar-seal">
                  <BrandSealIcon />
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
                className={`theater-rail-action ${drawerTab === 'scroll' || drawerTab === 'original' ? 'is-active' : ''}`}
                onClick={(e) => {
                  e.stopPropagation();
                  setDrawerTab((cur) => (cur === 'scroll' ? null : 'scroll'));
                }}
                title="展开完整经咒全卷与原典"
              >
                <span className="theater-action-circle">
                  <ScrollText size={21} />
                </span>
                <span className="theater-action-label">
                  {currentEntry.verses.length > 0 ? `${currentEntry.verses.length}句` : '全卷'}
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
                  onRequestShare(currentEntry, focusVerseIdx);
                }}
                title="生成高清经咒分享海报（附二维码）"
              >
                <span className="theater-action-circle">
                  <Share2 size={20} />
                </span>
                <span className="theater-action-label">分享</span>
              </button>

              <button
                id="theater-action-disc"
                type="button"
                className={`theater-disc-btn ${playbackState.isPlaying ? 'is-spinning' : ''} ${acousticOpen ? 'is-open' : ''}`}
                onClick={(e) => {
                  e.stopPropagation();
                  setAcousticOpen((v) => !v);
                }}
                title="声学风格、语速、文字层与 MP3/WAV 导出"
                aria-label="打开声学与字幕设置"
              >
                <Disc3 size={22} />
              </button>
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

                {currentEntry.verses.length > 1 && (
                  <div className="theater-verse-stepper" onClick={(e) => e.stopPropagation()}>
                    <button
                      type="button"
                      disabled={focusVerseIdx <= 0}
                      onClick={() => stepVerse(-1)}
                      aria-label="上一句"
                    >
                      <ChevronLeft size={13} />
                    </button>
                    <span>
                      第 {focusVerseIdx + 1}/{currentEntry.verses.length} 句
                    </span>
                    <button
                      type="button"
                      disabled={focusVerseIdx >= currentEntry.verses.length - 1}
                      onClick={() => stepVerse(1)}
                      aria-label="下一句"
                    >
                      <ChevronRight size={13} />
                    </button>
                  </div>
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
                {activeMeritTags.map((tg) => (
                  <button
                    key={tg}
                    type="button"
                    className="theater-hashtag-btn"
                    onClick={(e) => {
                      e.stopPropagation();
                      setDrawerTab('merits');
                    }}
                  >
                    #{tg}
                  </button>
                ))}
                <button
                  type="button"
                  className="theater-quick-rate-chip"
                  onClick={(e) => {
                    e.stopPropagation();
                    cycleRate();
                  }}
                  title="点击循环切换语速"
                >
                  {rateLabel}
                </button>
              </div>
            </div>

            {/* 5. Acoustic, Script Layers & Export Floating Popover (Triggered by Spinning Disc) */}
            {acousticOpen && (
              <div
                id="theater-acoustic-popover"
                className="theater-acoustic-popover"
                onClick={(e) => e.stopPropagation()}
              >
                <div className="theater-popover-head">
                  <span>
                    <SlidersHorizontal size={13} /> 声学 · 字幕 · 导出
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

                <div className="theater-popover-section">
                  <div className="theater-popover-label">剧场字幕文字层</div>
                  <div className="theater-popover-chips">
                    {THEATER_LAYER_PILLS.map((p) => {
                      const on = stageLayers[p.key];
                      return (
                        <button
                          key={p.key}
                          type="button"
                          aria-pressed={on}
                          className={`theater-pop-chip ${on ? 'active' : ''}`}
                          onClick={() =>
                            setStageLayers((prev) => ({ ...prev, [p.key]: !prev[p.key] }))
                          }
                        >
                          {p.label}
                        </button>
                      );
                    })}
                  </div>
                </div>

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
                        <option value="neural-vits-48k">清净原声 · 48kHz 神经梵音</option>
                        <option value="neural-resonance-hall">殿堂共鸣 · 立体声场</option>
                        <option value="neural-vedic-chant">定调梵呗 · 沉稳持诵</option>
                        <option value="studio-vocal-chant">共振峰电子合成</option>
                        <option value="mandarin-phonetic-guide">普通话谐音领诵</option>
                      </select>
                    </label>
                    <label className="theater-pop-select-row">
                      <span>语速</span>
                      <select
                        value={playbackState.rate}
                        onChange={(e) => sanskritAudioEngine.setRate(parseFloat(e.target.value))}
                      >
                        <option value={0.65}>0.65x 初学慢速</option>
                        <option value={0.85}>0.85x 庄严从容</option>
                        <option value={1}>1.0x 标准轻重律</option>
                        <option value={1.25}>1.25x 熟诵连持</option>
                        <option value={1.5}>1.5x 金刚疾诵</option>
                      </select>
                    </label>
                  </div>
                </div>

                <div className="theater-popover-exports">
                  <button
                    type="button"
                    className="theater-pop-chip active"
                    disabled={isExporting || currentEntry.verses.length === 0}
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
                    disabled={isExporting || currentEntry.verses.length === 0}
                    onClick={() => triggerDownload('wav')}
                  >
                    <FileAudio size={12} />
                    <span>{exportedWav ? '保存 WAV' : '无损 WAV'}</span>
                  </button>
                </div>
              </div>
            )}

            {/* 6. Video-Grade Bottom Edge Scrubber Bar */}
            <TheaterBottomScrubber
              totalVerses={currentEntry.verses.length}
              focusVerseIdx={focusVerseIdx}
              isPlaying={playbackState.isPlaying}
              onSeekVerse={handleSeekVerse}
            />
          </div>

          {/* 7. Douyin Comments-Style Side / Bottom Drawer (全卷 / 原典 / 功德 / AI / 选经库) */}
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
                aria-label="经咒全卷、功德与伴读抽屉"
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

                <div className="theater-drawer-body">
                  {drawerTab === 'scroll' && (
                    <div className="theater-scroll-drawer-wrap">
                      <FullDharaniSummaryCard
                        entry={currentEntry}
                        config={fullSummaryConfig}
                        activeVerseIndex={
                          playbackState.isPlaying ? playbackState.currentVerseIndex : focusVerseIdx + 1
                        }
                        onPlayVerse={(vIdx) => startChantingFromVerse(currentEntry, vIdx)}
                        onPlaySyllable={onPlaySingleSyllable}
                        onToggleBracketIast={() =>
                          onScriptConfigChange({
                            ...scriptConfig,
                            showPhoneticIastBracket: !scriptConfig.showPhoneticIastBracket,
                          })
                        }
                        onOpenWikiLinkEntry={(target) => {
                          setDrawerTab(null);
                          onOpenWikiLinkEntry?.(target);
                        }}
                      />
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
                    <div className="companion-merits-stack">
                      {loadingMerits && !ownMeritProfile && linkedMerits.length === 0 ? (
                        <div className="companion-loading-row">
                          <Loader2 size={14} className="spin-icon" />
                          <span>正在核验本篇原典功德与跨经双链…</span>
                        </div>
                      ) : ownMeritProfile?.hasMerits ? (
                        <div className="companion-card is-gold">
                          <div className="companion-card-head">
                            <Sparkles size={14} color="var(--accent-gold)" />
                            <span>经咒核心功德利益</span>
                          </div>
                          {ownMeritProfile.tags.length > 0 && (
                            <div className="companion-tag-row">
                              {ownMeritProfile.tags.slice(0, 6).map((tg) => (
                                <span key={tg} className="canon-merit-tag">{tg}</span>
                              ))}
                            </div>
                          )}
                          <p className="companion-card-text">{ownMeritProfile.summaryZh}</p>
                          {ownMeritProfile.practiceConditionZh && (
                            <div className="companion-cond-box">
                              <strong>修持仪轨：</strong>
                              {ownMeritProfile.practiceConditionZh}
                            </div>
                          )}
                        </div>
                      ) : linkedMerits.length > 0 ? (
                        <div className="companion-card is-wikilink">
                          <div className="companion-card-head">
                            <Link2 size={14} color="var(--wikilink-blue)" />
                            <span>跨经智能双链功德</span>
                          </div>
                          <div className="companion-tag-row">
                            {linkedMerits[0].tags.slice(0, 5).map((tg) => (
                              <span key={tg} className="canon-merit-tag">{tg}</span>
                            ))}
                          </div>
                          <p className="companion-card-text">{linkedMerits[0].scopedSummaryZh}</p>
                          <div className="companion-section-caption">
                            出处：《{linkedMerits[0].targetTitleZh}》({linkedMerits[0].targetCodeId})
                          </div>
                        </div>
                      ) : (
                        <div className="companion-card">
                          <div className="companion-card-head">
                            <Sparkles size={14} />
                            <span>典籍提要</span>
                          </div>
                          <p className="companion-card-text">
                            {currentEntry.meritsAndSummaryZh ||
                              '可切换至「AI」询问本咒渊源与持诵功德，或切入「藏经阁精读」深入考据。'}
                          </p>
                        </div>
                      )}

                      <button
                        type="button"
                        className="btn-scholarly"
                        style={{ width: '100%' }}
                        onClick={() => onSwitchToScriptorium('canon-reader')}
                      >
                        在「藏经阁精读」中核验完整功德原句 →
                      </button>
                    </div>
                  )}

                  {drawerTab === 'ai' && (
                    <InlineCompanionAiPane
                      entry={currentEntry}
                      allEntries={allEntries}
                      canonCatalog={canonCatalog}
                      onExpandFullAi={(ent) => {
                        setDrawerTab(null);
                        onSwitchToScriptorium('buddhist-ai');
                        onAskBuddhistAiFull(ent);
                      }}
                    />
                  )}

                  {drawerTab === 'library' && (
                    <div className="theater-library-drawer">
                      <div className="theater-lib-section">
                        <div className="theater-lib-heading">常用经典名咒 · 一键起诵</div>
                        <div className="theater-lib-classics-grid">
                          {curatedPicks.map((p) => (
                            <button
                              key={p.specId}
                              type="button"
                              className={`theater-lib-classic-btn ${p.entry.id === currentEntry.id ? 'active' : ''}`}
                              onClick={() => {
                                onStopPlayback();
                                onSelectEntry(p.entry.id);
                                setDrawerTab(null);
                              }}
                            >
                              <strong>{p.labelZh}</strong>
                              <span>{p.subZh}</span>
                            </button>
                          ))}
                        </div>
                      </div>

                      <div className="theater-lib-section">
                        <div className="theater-lib-heading">32 大权威佛典数据库</div>
                        <div className="theater-lib-db-list">
                          {DATABASE_CATALOG_LIST.filter((d) => d.id !== 'cbeta_canon').map((db) => {
                            const cnt = dbCounts.get(db.id) || 0;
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
                                  });
                                  if (nextList[0]) {
                                    onStopPlayback();
                                    onSelectEntry(nextList[0].id);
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
      </div>

      {/* 8. Mobile Fullscreen Search Sheet */}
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
              placeholder="搜索大悲咒、心经、楞严咒、梵文 IAST…"
              value={searchDraft}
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
              className="theater-mobile-search-cancel"
              onClick={() => setSearchOpen(false)}
            >
              取消
            </button>
          </div>

          <div className="theater-mobile-search-body">
            {!searchDraft.trim() ? (
              <div className="theater-popular-section">
                <div className="theater-lib-heading">热门经咒直搜</div>
                <div className="theater-popular-chips">
                  {POPULAR_SEARCH_CHIPS.map((kw) => (
                    <button
                      key={kw}
                      type="button"
                      className="theater-pop-chip"
                      onClick={() => setSearchDraft(kw)}
                    >
                      {kw}
                    </button>
                  ))}
                </div>
              </div>
            ) : (
              <div className="theater-mobile-results-list">
                <button
                  type="button"
                  className="theater-search-option is-all"
                  onClick={() => handleRunSearch(searchDraft)}
                >
                  <span>在藏经阁中查看「{searchDraft.trim()}」全部检索结果 →</span>
                </button>
                {searchSuggestions.map((item, idx) => (
                  <button
                    key={`m-${item.kind}-${item.taishoNo}-${idx}`}
                    type="button"
                    className="theater-search-option"
                    onClick={() => handlePickSuggestion(item)}
                  >
                    <span className="theater-search-opt-title">{item.titleZh}</span>
                    <span className="theater-search-opt-db">{item.dbLabelZh}</span>
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
};

export const DouyinMantraTheater = React.memo(DouyinMantraTheaterInner);
