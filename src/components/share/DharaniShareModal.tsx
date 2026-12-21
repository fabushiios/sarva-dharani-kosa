import React, { useState, useEffect, useMemo, useRef, useCallback } from 'react';
import {
  X,
  Share2,
  Download,
  Copy,
  Check,
  QrCode,
  Grid,
  AlignLeft,
  Rows3,
  Link2,
  Loader2,
  ChevronLeft,
  ChevronRight,
  ChevronDown,
  Package,
  Maximize2,
  ZoomIn,
  ZoomOut,
  ImageDown,
  Images,
  BookOpen,
  FileText,
  FileDown,
  Printer,
  SlidersHorizontal,
  ListChecks,
  Image as ImageIcon,
} from 'lucide-react';
import '../../styles/shareModal.css';
import type { DharaniEntry, ScriptVisibilityConfig } from '../../types/kosaTypes';
import type {
  AudioEngineMode,
  PlaybackState,
} from '../../services/audio/sanskritAudioEngine';
import {
  analyzeCustomShareUrlFit,
  buildDharaniShareUrl,
  getDefaultShareBaseUrl,
} from '../../core/share/shareUrlCodec';
import {
  detectMobileEnvironment,
  getAlbumSaveOptionSubtitleZh,
  isShareAbortError,
  MAX_IOS_ALBUM_SHARE_BATCH,
  saveImagesToMobileAlbum,
  shouldOfferMobileAlbumOptions,
  type MobileEnvironmentInfo,
  type PosterImageItem,
} from '../../core/share/mobileAlbumSave';
import { buildStoreZipBlob } from '../../core/share/zipArchive';
import {
  buildDefaultPosterLayers,
  buildPosterPageFileName,
  buildPosterZipFileName,
  DEFAULT_POSTER_LAYOUT_STYLE,
  DEFAULT_POSTER_THEME,
  extractEntrySiddhamBlocks,
  OFFICIAL_WEBSITE_URL,
  planDharaniSharePosterPages,
  renderPlannedPosterPage,
  type PosterAspectRatio,
  type PosterLayerSelection,
  type PosterLayoutStyle,
  type PosterThemeId,
  type RenderedSharePoster,
  type SharePosterPlan,
} from '../../services/share/sharePosterRenderer';
import { iastToSiddham } from '../../core/sanskrit/transliterator';
import { PhoneticText } from '../common/PhoneticText';
import {
  isClassicalChineseOnlyEntry,
  isFangshanReconstructedChantableEntry,
} from '../../core/provenance/fieldProvenance';
import {
  analyzeBuddhistChineseG2p,
  ensureUnihanPinyinLoaded,
  isUnihanPinyinLoaded,
  type HanSyllableToken,
} from '../../core/chinese/buddhistG2p';
import type { ChantingBookRubyMode } from '../../core/share/chantingBookModel';

export interface DharaniShareModalProps {
  entry: DharaniEntry;
  scriptConfig: ScriptVisibilityConfig;
  playbackState: PlaybackState;
  initialVerseIndex?: number | null;
  theme: 'light' | 'dark';
  onClose: () => void;
}

type ShareStudioMode = 'poster' | 'book';
type AccordionPanelId = 'none' | 'range' | 'advanced';
type LayerPresetId = 'core3' | 'siddham-only' | 'chanting' | 'sync-reader' | 'custom';

const MODE_LABELS_ZH: Record<AudioEngineMode, string> = {
  'neural-vits-48k': '48kHz 神经VITS',
  'neural-resonance-hall': '48kHz 神经·殿堂共鸣',
  'neural-vedic-chant': '48kHz 神经·定调梵呗',
  'studio-vocal-chant': '136.1Hz 共振峰合成',
  'mandarin-phonetic-guide': '现代梵音领诵',
  'indic-devanagari-tts': '天城文语音',
};

type BooleanPosterLayerKey = Exclude<keyof PosterLayerSelection, 'hanRubyMode'>;

const LAYER_OPTIONS: Array<{ key: BooleanPosterLayerKey; label: string; zhOnlyLabel?: string }> = [
  { key: 'showSiddham', label: '悉昙梵字' },
  { key: 'showModernPhoneticZh', label: '梵音拼读' },
  { key: 'showIast', label: '梵文 IAST' },
  { key: 'showClassicalZh', label: '古汉语音译', zhOnlyLabel: '佛经原文' },
  { key: 'showMeaningZh', label: '汉文意译' },
  { key: 'showDevanagari', label: '天城梵文' },
  { key: 'showPhoneticIastBracket', label: '拼读附 (IAST)' },
  { key: 'showMeaningEn', label: 'English 意译' },
  { key: 'showIpa', label: 'IPA 音标' },
  { key: 'showBijaSeal', label: '种子字印' },
  { key: 'showHeaderMeta', label: '经号标签', zhOnlyLabel: '经号与出处' },
];

const LAYER_PRESETS: ReadonlyArray<{
  id: Exclude<LayerPresetId, 'custom'>;
  label: string;
  title: string;
}> = [
  { id: 'core3', label: '标准三行', title: '悉昙梵字 + IAST 转写 + 现代梵音拼读' },
  { id: 'siddham-only', label: '纯悉昙', title: '仅保留悉昙梵字，极简法帖风格' },
  { id: 'chanting', label: '助读全套', title: '悉昙 + IAST + 拼读 + 古汉音译 + 汉文意译' },
  { id: 'sync-reader', label: '同阅读页', title: '同步当前阅读页开启的所有文种层' },
];

const HAN_RUBY_MODE_OPTIONS: ReadonlyArray<{
  mode: ChantingBookRubyMode;
  label: string;
  shortLabel: string;
  title: string;
}> = [
  {
    mode: 'all',
    label: '全字注音',
    shortLabel: '全字注音',
    title: '逐字标注仁慧草堂佛经标准拼音，唐密咒音与多音字朱砂醒目校注，割註保持小字不注音',
  },
  {
    mode: 'overrides',
    label: '难字审音',
    shortLabel: '难字审音',
    title: '仅标注佛经专读多音字（如南無 nā mó、般若 bō rě、白佛言 bó）与生僻字',
  },
  {
    mode: 'off',
    label: '纯原文',
    shortLabel: '纯原文',
    title: '不显示拼音注音，仅保留古籍原文与小字割註标注',
  },
];

const RARE_CJK_PREVIEW_RE = /[\u3400-\u4DBF\u{20000}-\u{323AF}]/u;
const MAX_CACHED_PAGES = 10;
const INITIAL_VERSE_PICKER_LIMIT = 80;
const INITIAL_BLOCK_PICKER_LIMIT = 120;
const MAX_MULTI_NATIVE_SHARE_FILES = 9;

function yieldToMainThread(): Promise<void> {
  return new Promise((resolve) => window.setTimeout(resolve, 0));
}

function shouldShowPreviewRuby(tok: HanSyllableToken, mode: ChantingBookRubyMode): boolean {
  if (mode === 'off') return false;
  if (tok.isGloss || !tok.isHan || !tok.pinyinMarked) return false;
  if (mode === 'all') return true;
  return Boolean(tok.isBuddhistOverride || RARE_CJK_PREVIEW_RE.test(tok.char));
}

function detectActiveLayerPreset(
  layers: PosterLayerSelection,
  scriptConfig: ScriptVisibilityConfig
): LayerPresetId {
  const isCore3 =
    layers.showSiddham &&
    layers.showModernPhoneticZh &&
    layers.showIast &&
    !layers.showDevanagari &&
    !layers.showClassicalZh &&
    !layers.showMeaningZh &&
    !layers.showMeaningEn &&
    !layers.showIpa &&
    !layers.showPhoneticIastBracket;
  if (isCore3) return 'core3';

  const isSiddhamOnly =
    layers.showSiddham &&
    !layers.showModernPhoneticZh &&
    !layers.showIast &&
    !layers.showDevanagari &&
    !layers.showClassicalZh &&
    !layers.showMeaningZh &&
    !layers.showMeaningEn &&
    !layers.showIpa;
  if (isSiddhamOnly) return 'siddham-only';

  const isChanting =
    layers.showSiddham &&
    layers.showModernPhoneticZh &&
    layers.showIast &&
    !layers.showDevanagari &&
    layers.showClassicalZh &&
    layers.showMeaningZh &&
    !layers.showMeaningEn &&
    !layers.showIpa;
  if (isChanting) return 'chanting';

  const matchesReader =
    Boolean(layers.showSiddham) === Boolean(scriptConfig.showSiddham) &&
    Boolean(layers.showModernPhoneticZh) === Boolean(scriptConfig.showModernPhoneticZh) &&
    Boolean(layers.showPhoneticIastBracket) === Boolean(scriptConfig.showPhoneticIastBracket) &&
    Boolean(layers.showIast) === Boolean(scriptConfig.showIast) &&
    Boolean(layers.showDevanagari) === Boolean(scriptConfig.showDevanagari) &&
    Boolean(layers.showClassicalZh) === Boolean(scriptConfig.showClassicalZh) &&
    Boolean(layers.showMeaningZh) === Boolean(scriptConfig.showMeaningZh) &&
    Boolean(layers.showMeaningEn) === Boolean(scriptConfig.showMeaningEn) &&
    Boolean(layers.showIpa) === Boolean(scriptConfig.showIpa);
  if (matchesReader) return 'sync-reader';

  return 'custom';
}

const DharaniShareModalInner: React.FC<DharaniShareModalProps> = ({
  entry,
  scriptConfig,
  playbackState,
  initialVerseIndex = null,
  theme,
  onClose,
}) => {
  const [studioMode, setStudioMode] = useState<ShareStudioMode>('poster');
  const [openPanel, setOpenPanel] = useState<AccordionPanelId>('none');
  const [showBookVersePicker, setShowBookVersePicker] = useState<boolean>(false);
  const [bookRubyMode, setBookRubyMode] = useState<ChantingBookRubyMode>('all');

  const [ratio, setRatio] = useState<PosterAspectRatio>('9:16');
  const [posterTheme, setPosterTheme] = useState<PosterThemeId>(DEFAULT_POSTER_THEME);
  const [layoutStyle, setLayoutStyle] = useState<PosterLayoutStyle>(DEFAULT_POSTER_LAYOUT_STYLE);

  const isStrictChineseOnly = useMemo(
    () => isClassicalChineseOnlyEntry(entry) && !isFangshanReconstructedChantableEntry(entry),
    [entry]
  );

  // Default to the compact interlinear chanting-folio content (Siddhaṃ + IAST + Modern Phonetics)
  const [layers, setLayers] = useState<PosterLayerSelection>(() => ({
    ...buildDefaultPosterLayers(
      isClassicalChineseOnlyEntry(entry) && !isFangshanReconstructedChantableEntry(entry)
    ),
    showRainbowLineGuide: scriptConfig.showRainbowLineGuide !== false,
  }));

  // Initialize selected verses: single verse if launched from a VerseBlock, otherwise full mantra
  const [selectedVerseSet, setSelectedVerseSet] = useState<Set<number>>(() => {
    if (
      typeof initialVerseIndex === 'number' &&
      initialVerseIndex >= 0 &&
      initialVerseIndex < entry.verses.length
    ) {
      return new Set([initialVerseIndex]);
    }
    return new Set(Array.from({ length: entry.verses.length }, (_, i) => i));
  });

  const [verseRenderLimit, setVerseRenderLimit] = useState<number>(() =>
    typeof initialVerseIndex === 'number' && initialVerseIndex >= INITIAL_VERSE_PICKER_LIMIT
      ? Math.min(entry.verses.length, initialVerseIndex + 40)
      : INITIAL_VERSE_PICKER_LIMIT
  );

  const sortedVerseIndices = useMemo(
    () => Array.from(selectedVerseSet).sort((a, b) => a - b),
    [selectedVerseSet]
  );

  // Lazy-transliterate visible verse rows ONLY when a verse picker is opened
  const isVersePickerVisible = openPanel === 'range' || showBookVersePicker;
  const visibleVersePreviewItems = useMemo(() => {
    if (!isVersePickerVisible) return [];
    return entry.verses.slice(0, verseRenderLimit).map((v) => {
      const previewSid = v.siddhamOriginal?.trim() || iastToSiddham(v.iast);
      return {
        id: v.id,
        index: v.index,
        sidSnippet: Array.from(previewSid).slice(0, 8).join(''),
        subText: v.iast || v.classicalTranslitZh,
      };
    });
  }, [entry, verseRenderLimit, isVersePickerVisible]);

  // Extract individual Siddham orthographic blocks for all selected verses
  const allBlocks = useMemo(
    () =>
      extractEntrySiddhamBlocks(
        entry,
        sortedVerseIndices,
        layers.showPhoneticIastBracket
      ),
    [entry, sortedVerseIndices, layers.showPhoneticIastBracket]
  );

  // `null` means all extracted blocks in selected verses are active; otherwise explicit subset
  const [customBlockSet, setCustomBlockSet] = useState<Set<string> | null>(null);
  const [showBlockPicker, setShowBlockPicker] = useState<boolean>(false);
  const [blockRenderLimit, setBlockRenderLimit] = useState<number>(INITIAL_BLOCK_PICKER_LIMIT);

  // Reset block subset & display window if verse selection changes and invalidates IDs
  useEffect(() => {
    setBlockRenderLimit(INITIAL_BLOCK_PICKER_LIMIT);
    setCustomBlockSet((prev) => {
      if (!prev) return null;
      const validIds = new Set(allBlocks.map((b) => b.id));
      const kept = Array.from(prev).filter((id) => validIds.has(id));
      return kept.length === 0 || kept.length === allBlocks.length ? null : new Set(kept);
    });
  }, [allBlocks]);

  const effectiveLayoutStyle: PosterLayoutStyle =
    layoutStyle === 'siddham-blocks' && allBlocks.length === 0 ? 'verse-rows' : layoutStyle;

  const [baseUrlInput, setBaseUrlInput] = useState<string>(() => getDefaultShareBaseUrl());
  const [autoListenOnScan, setAutoListenOnScan] = useState<boolean>(true);

  const buildPageQrUrl = useCallback(
    (startVerseIdx: number, isSingleVersePage: boolean) => {
      const isSingle = isSingleVersePage && entry.verses.length > 1;
      return buildDharaniShareUrl({
        baseUrl: baseUrlInput,
        entry,
        listen: autoListenOnScan,
        startVerseIndex: startVerseIdx,
        singleVerse: isSingle,
        voice: playbackState.voice,
        mode: playbackState.mode,
      });
    },
    [baseUrlInput, entry, autoListenOnScan, playbackState.voice, playbackState.mode]
  );

  const qrFitInfo = useMemo(() => {
    const firstVerse = sortedVerseIndices.length > 0 ? sortedVerseIndices[0] : 0;
    const isSingleVerse = sortedVerseIndices.length === 1 && entry.verses.length > 1;
    return analyzeCustomShareUrlFit({
      baseUrl: baseUrlInput,
      entry,
      listen: autoListenOnScan,
      startVerseIndex: firstVerse,
      singleVerse: isSingleVerse,
      voice: playbackState.voice,
      mode: playbackState.mode,
    });
  }, [baseUrlInput, entry, autoListenOnScan, playbackState.voice, playbackState.mode, sortedVerseIndices]);

  const qrUrl = qrFitInfo.url;

  // Two-stage paginated state:
  // 1) `posterPlan` holds fast layout pagination for ALL pages (zero PNGs encoded yet).
  // 2) `pageCacheRef` caches up to MAX_CACHED_PAGES rendered PNG pages on demand.
  const [posterPlan, setPosterPlan] = useState<SharePosterPlan | null>(null);
  const [currentPageIndex, setCurrentPageIndex] = useState<number>(0);
  const [renderedPoster, setRenderedPoster] = useState<RenderedSharePoster | null>(null);
  const [isPlanning, setIsPlanning] = useState<boolean>(true);
  const [isRenderingPage, setIsRenderingPage] = useState<boolean>(true);
  const [renderError, setRenderError] = useState<string | null>(null);
  const [copiedAction, setCopiedAction] = useState<'image' | 'link' | null>(null);
  const [statusNotice, setStatusNotice] = useState<string | null>(null);
  const [isFullscreenOpen, setIsFullscreenOpen] = useState<boolean>(false);
  const [fullscreenZoomed, setFullscreenZoomed] = useState<boolean>(false);
  const [fullscreenAlbumSaveGuide, setFullscreenAlbumSaveGuide] = useState<boolean>(false);
  const [showMobileDownloadSheet, setShowMobileDownloadSheet] = useState<boolean>(false);
  const [mobileEnv, setMobileEnv] = useState<MobileEnvironmentInfo>(() =>
    detectMobileEnvironment()
  );
  const [viewportWidth, setViewportWidth] = useState<number>(() =>
    typeof window !== 'undefined' ? window.innerWidth : 0
  );
  const [batchProgress, setBatchProgress] = useState<{
    done: number;
    total: number;
    mode: 'zip' | 'share' | 'album';
  } | null>(null);
  const [unihanReady, setUnihanReady] = useState<boolean>(() => isUnihanPinyinLoaded());
  const [bookExportScope, setBookExportScope] = useState<'full' | 'selected'>(() =>
    typeof initialVerseIndex === 'number' && entry.verses.length > 1 ? 'full' : 'selected'
  );
  const [bookExportState, setBookExportState] = useState<{
    kind: 'pdf' | 'docx' | 'print';
    pageDone: number;
    pageTotal: number;
  } | null>(null);

  const pageCacheRef = useRef<Map<number, RenderedSharePoster>>(new Map());
  const isMountedRef = useRef<boolean>(true);
  const batchCancelledRef = useRef<boolean>(false);
  const bookExportAbortRef = useRef<AbortController | null>(null);
  const copiedTimerRef = useRef<number | null>(null);
  const noticeTimerRef = useRef<number | null>(null);
  const touchStartRef = useRef<{ x: number; y: number } | null>(null);
  const didSwipeRef = useRef<boolean>(false);
  const fullscreenTouchStartRef = useRef<{ x: number; y: number } | null>(null);

  // Hydrate full 44,692-char Unihan table whenever Classical Chinese Ruby or Book tab is active
  useEffect(() => {
    if (unihanReady) return;
    if (
      studioMode !== 'book' &&
      !isStrictChineseOnly &&
      !layers.showClassicalZh &&
      (!layers.hanRubyMode || layers.hanRubyMode === 'off')
    ) {
      return;
    }
    let alive = true;
    void ensureUnihanPinyinLoaded().then(() => {
      if (alive && isMountedRef.current) setUnihanReady(true);
    });
    return () => {
      alive = false;
    };
  }, [unihanReady, studioMode, isStrictChineseOnly, layers.showClassicalZh, layers.hanRubyMode]);

  useEffect(() => {
    isMountedRef.current = true;
    const syncViewport = () => {
      if (!isMountedRef.current) return;
      setViewportWidth(window.innerWidth);
      setMobileEnv(detectMobileEnvironment());
    };
    if (typeof window !== 'undefined') {
      syncViewport();
      window.addEventListener('resize', syncViewport);
    }
    return () => {
      isMountedRef.current = false;
      batchCancelledRef.current = true;
      if (bookExportAbortRef.current) {
        bookExportAbortRef.current.abort();
        bookExportAbortRef.current = null;
      }
      if (typeof window !== 'undefined') {
        window.removeEventListener('resize', syncViewport);
      }
      if (copiedTimerRef.current !== null) {
        window.clearTimeout(copiedTimerRef.current);
        copiedTimerRef.current = null;
      }
      if (noticeTimerRef.current !== null) {
        window.clearTimeout(noticeTimerRef.current);
        noticeTimerRef.current = null;
      }
    };
  }, []);

  const showMobileAlbumUi = useMemo(
    () => shouldOfferMobileAlbumOptions(mobileEnv, viewportWidth),
    [mobileEnv, viewportWidth]
  );

  const putPageInCache = useCallback((pageIdx: number, rendered: RenderedSharePoster) => {
    const cache = pageCacheRef.current;
    if (cache.has(pageIdx)) {
      cache.delete(pageIdx);
    }
    cache.set(pageIdx, rendered);
    while (cache.size > MAX_CACHED_PAGES) {
      const oldestKey = cache.keys().next().value;
      if (typeof oldestKey === 'number') {
        cache.delete(oldestKey);
      } else {
        break;
      }
    }
  }, []);

  const canNativeShare = useMemo(() => {
    return typeof navigator !== 'undefined' && typeof navigator.share === 'function';
  }, []);

  const totalPages = posterPlan?.totalPages ?? 1;
  const clampedPageIndex = Math.max(0, Math.min(totalPages - 1, currentPageIndex));
  const currentPageSummary = posterPlan?.pages[clampedPageIndex] ?? null;

  const openFullscreenPreview = useCallback(
    (withAlbumGuide = false) => {
      if (!renderedPoster) return;
      setShowMobileDownloadSheet(false);
      setFullscreenZoomed(false);
      setFullscreenAlbumSaveGuide(withAlbumGuide);
      setIsFullscreenOpen(true);
    },
    [renderedPoster]
  );

  const closeFullscreenPreview = useCallback(() => {
    setIsFullscreenOpen(false);
    setFullscreenZoomed(false);
    setFullscreenAlbumSaveGuide(false);
  }, []);

  const goToPrevPage = useCallback(() => {
    setFullscreenZoomed(false);
    setCurrentPageIndex((prev) => Math.max(0, prev - 1));
  }, []);

  const goToNextPage = useCallback(() => {
    setFullscreenZoomed(false);
    setCurrentPageIndex((prev) => Math.min(Math.max(0, totalPages - 1), prev + 1));
  }, [totalPages]);

  // Keyboard shortcuts: Escape closes topmost overlay first (download sheet -> fullscreen -> modal);
  // Left/Right arrows switch pages in poster mode and fullscreen preview.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (showMobileDownloadSheet) {
          setShowMobileDownloadSheet(false);
          return;
        }
        if (isFullscreenOpen) {
          closeFullscreenPreview();
          return;
        }
        onClose();
        return;
      }
      const target = e.target as HTMLElement | null;
      const isTyping =
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable);
      if (isTyping || totalPages <= 1 || (studioMode !== 'poster' && !isFullscreenOpen)) return;

      if (e.key === 'ArrowLeft') {
        e.preventDefault();
        goToPrevPage();
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        goToNextPage();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [
    onClose,
    totalPages,
    studioMode,
    goToPrevPage,
    goToNextPage,
    showMobileDownloadSheet,
    isFullscreenOpen,
    closeFullscreenPreview,
  ]);

  // Stage 1: Debounced fast pagination planning (re-runs on any option change)
  useEffect(() => {
    if (sortedVerseIndices.length === 0) {
      setPosterPlan(null);
      setRenderedPoster(null);
      setIsPlanning(false);
      setIsRenderingPage(false);
      return;
    }

    let cancelled = false;
    setIsPlanning(true);
    setRenderError(null);

    const timer = window.setTimeout(async () => {
      try {
        if (typeof document !== 'undefined' && 'fonts' in document) {
          try {
            if (typeof document.fonts.load === 'function') {
              await Promise.allSettled([
                document.fonts.load("400 20px 'Gentium Plus'"),
                document.fonts.load("700 20px 'Gentium Plus'"),
              ]);
            }
            await document.fonts.ready;
          } catch {
            // Proceed with fallback fonts
          }
        }
        if (cancelled) return;

        const plan = planDharaniSharePosterPages({
          entry,
          selectedVerseIndices: sortedVerseIndices,
          selectedBlockIds: customBlockSet,
          allBlocks,
          layers,
          ratio,
          theme: posterTheme,
          layoutStyle: effectiveLayoutStyle,
          qrUrl,
          buildPageQrUrl,
          voiceLabelZh: playbackState.voice === 'female' ? '古典女声' : '古典男声',
          modeLabelZh: MODE_LABELS_ZH[playbackState.mode] || '48kHz 神经VITS',
        });

        if (cancelled) return;
        pageCacheRef.current.clear();
        setPosterPlan(plan);
        setCurrentPageIndex((prev) => Math.max(0, Math.min(plan.totalPages - 1, prev)));
      } catch (err: unknown) {
        if (!cancelled) {
          setRenderError(err instanceof Error ? err.message : String(err));
          setPosterPlan(null);
          setRenderedPoster(null);
        }
      } finally {
        if (!cancelled) {
          setIsPlanning(false);
        }
      }
    }, 80);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [
    entry,
    sortedVerseIndices,
    customBlockSet,
    allBlocks,
    layers,
    ratio,
    posterTheme,
    effectiveLayoutStyle,
    qrUrl,
    buildPageQrUrl,
    playbackState.voice,
    playbackState.mode,
    unihanReady,
  ]);

  // Stage 2: On-demand rendering of the active page + silent neighbor pre-warming
  useEffect(() => {
    if (!posterPlan) {
      setIsRenderingPage(false);
      return;
    }

    const targetIdx = Math.max(0, Math.min(posterPlan.totalPages - 1, currentPageIndex));
    const cached = pageCacheRef.current.get(targetIdx);

    let cancelled = false;
    let prewarmTimer: number | null = null;

    const schedulePrewarmNeighbors = () => {
      if (posterPlan.totalPages <= 1) return;
      prewarmTimer = window.setTimeout(async () => {
        const neighborIndices = [targetIdx + 1, targetIdx - 1].filter(
          (i) => i >= 0 && i < posterPlan.totalPages && !pageCacheRef.current.has(i)
        );
        for (const nIdx of neighborIndices) {
          if (cancelled) return;
          try {
            const res = await renderPlannedPosterPage(posterPlan, nIdx);
            if (!cancelled) {
              putPageInCache(nIdx, res);
            }
          } catch {
            // Silent prewarm failure; main render path surfaces errors if needed
          }
          await yieldToMainThread();
        }
      }, 60);
    };

    if (cached) {
      setRenderedPoster(cached);
      setIsRenderingPage(false);
      setRenderError(null);
      schedulePrewarmNeighbors();
      return () => {
        cancelled = true;
        if (prewarmTimer !== null) window.clearTimeout(prewarmTimer);
      };
    }

    setIsRenderingPage(true);
    setRenderError(null);

    renderPlannedPosterPage(posterPlan, targetIdx)
      .then((res) => {
        if (cancelled) return;
        putPageInCache(targetIdx, res);
        setRenderedPoster(res);
        schedulePrewarmNeighbors();
      })
      .catch((err: unknown) => {
        if (!cancelled) {
          setRenderError(err instanceof Error ? err.message : String(err));
        }
      })
      .finally(() => {
        if (!cancelled) {
          setIsRenderingPage(false);
        }
      });

    return () => {
      cancelled = true;
      if (prewarmTimer !== null) window.clearTimeout(prewarmTimer);
    };
  }, [posterPlan, currentPageIndex, putPageInCache]);

  const toggleLayer = (key: BooleanPosterLayerKey) => {
    setLayers((prev) => ({ ...prev, [key]: !prev[key] }));
  };

  const setHanRubyMode = (mode: ChantingBookRubyMode) => {
    setBookRubyMode(mode);
    setLayers((prev) => ({ ...prev, hanRubyMode: mode }));
    setCurrentPageIndex(0);
  };

  const applyLayerPreset = (preset: Exclude<LayerPresetId, 'custom'>) => {
    if (preset === 'core3') {
      setLayers((p) => ({
        ...buildDefaultPosterLayers(false),
        showRainbowLineGuide: p.showRainbowLineGuide,
        hanRubyMode: p.hanRubyMode,
      }));
    } else if (preset === 'siddham-only') {
      setLayers((p) => ({
        ...p,
        showSiddham: true,
        showModernPhoneticZh: false,
        showPhoneticIastBracket: false,
        showIast: false,
        showDevanagari: false,
        showClassicalZh: false,
        showMeaningZh: false,
        showMeaningEn: false,
        showIpa: false,
      }));
    } else if (preset === 'chanting') {
      setLayers((p) => ({
        ...p,
        showSiddham: true,
        showModernPhoneticZh: true,
        showPhoneticIastBracket: false,
        showIast: true,
        showDevanagari: false,
        showClassicalZh: true,
        showMeaningZh: true,
        showMeaningEn: false,
        showIpa: false,
      }));
    } else {
      setLayers((p) => ({
        ...p,
        showSiddham: scriptConfig.showSiddham,
        showModernPhoneticZh: scriptConfig.showModernPhoneticZh,
        showPhoneticIastBracket: scriptConfig.showPhoneticIastBracket,
        showIast: scriptConfig.showIast,
        showDevanagari: scriptConfig.showDevanagari,
        showClassicalZh: scriptConfig.showClassicalZh,
        showMeaningZh: scriptConfig.showMeaningZh,
        showMeaningEn: scriptConfig.showMeaningEn,
        showIpa: scriptConfig.showIpa,
        showRainbowLineGuide: scriptConfig.showRainbowLineGuide !== false,
      }));
    }
    setCurrentPageIndex(0);
  };

  const toggleVerse = (idx: number) => {
    setSelectedVerseSet((prev) => {
      const next = new Set(prev);
      if (next.has(idx)) {
        if (next.size > 1) next.delete(idx);
      } else {
        next.add(idx);
      }
      return next;
    });
  };

  const toggleSingleBlock = (blockId: string) => {
    setCustomBlockSet((prev) => {
      const base = prev ? new Set(prev) : new Set(allBlocks.map((b) => b.id));
      if (base.has(blockId)) {
        if (base.size > 1) {
          base.delete(blockId);
        }
      } else {
        base.add(blockId);
      }
      return base.size === allBlocks.length ? null : base;
    });
  };

  const showStatusNotice = useCallback((message: string, durationMs = 4200) => {
    if (!isMountedRef.current || !message) return;
    setStatusNotice(message);
    if (noticeTimerRef.current !== null) {
      window.clearTimeout(noticeTimerRef.current);
    }
    noticeTimerRef.current = window.setTimeout(() => {
      noticeTimerRef.current = null;
      if (isMountedRef.current) setStatusNotice(null);
    }, durationMs);
  }, []);

  const triggerBlobDownload = (blob: Blob, fileName: string) => {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = fileName;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    window.setTimeout(() => URL.revokeObjectURL(url), 4000);
  };

  const handleDownloadCurrentPng = () => {
    if (!renderedPoster) return;
    setShowMobileDownloadSheet(false);
    triggerBlobDownload(renderedPoster.blob, renderedPoster.fileName);
    showStatusNotice('已开始下载高清海报 PNG 文件', 2600);
  };

  const handleDownloadButtonClick = () => {
    if (!renderedPoster || isBusy || Boolean(batchProgress)) return;
    if (showMobileAlbumUi) {
      setShowMobileDownloadSheet(true);
      return;
    }
    handleDownloadCurrentPng();
  };

  const albumBatchRange = useMemo(() => {
    if (mobileEnv.isIOS && totalPages > MAX_IOS_ALBUM_SHARE_BATCH) {
      const start = Math.max(0, Math.min(clampedPageIndex, totalPages - MAX_IOS_ALBUM_SHARE_BATCH));
      const end = Math.min(totalPages, start + MAX_IOS_ALBUM_SHARE_BATCH);
      return { start, end, count: end - start, isSlicedForIos: true };
    }
    return { start: 0, end: totalPages, count: totalPages, isSlicedForIos: false };
  }, [mobileEnv.isIOS, totalPages, clampedPageIndex]);

  const handleSaveCurrentToAlbum = async () => {
    if (!renderedPoster || batchProgress) return;
    setShowMobileDownloadSheet(false);

    const result = await saveImagesToMobileAlbum(
      [{ blob: renderedPoster.blob, fileName: renderedPoster.fileName }],
      mobileEnv,
      { triggerDownload: triggerBlobDownload }
    );
    if (!isMountedRef.current) return;

    if (result.outcome === 'long-press-fallback') {
      setFullscreenZoomed(false);
      setFullscreenAlbumSaveGuide(true);
      setIsFullscreenOpen(true);
      showStatusNotice(result.messageZh, 5500);
      return;
    }
    if (result.outcome !== 'cancelled' && result.messageZh) {
      showStatusNotice(result.messageZh, 4500);
    }
  };

  const handleSaveAllToAlbum = async () => {
    if (!posterPlan || posterPlan.totalPages <= 1 || batchProgress) return;
    setShowMobileDownloadSheet(false);

    if (mobileEnv.isInAppBrowser || (mobileEnv.isIOS && !mobileEnv.canNativeFileShare)) {
      if (renderedPoster) {
        setFullscreenZoomed(false);
        setFullscreenAlbumSaveGuide(true);
        setIsFullscreenOpen(true);
      }
      showStatusNotice(
        '当前浏览器请长按高清海报选择「存储到“照片” / 保存图片」，左右滑动即可逐张保存',
        5500
      );
      return;
    }

    const { start, end, count } = albumBatchRange;
    batchCancelledRef.current = false;
    setBatchProgress({ done: 0, total: count, mode: 'album' });

    try {
      const items: PosterImageItem[] = [];
      for (let idx = start; idx < end; idx++) {
        if (batchCancelledRef.current) return;
        const cached = pageCacheRef.current.get(idx);
        const pagePoster = cached ?? (await renderPlannedPosterPage(posterPlan, idx));
        putPageInCache(idx, pagePoster);
        items.push({ blob: pagePoster.blob, fileName: pagePoster.fileName });
        if (isMountedRef.current && !batchCancelledRef.current) {
          setBatchProgress({ done: idx - start + 1, total: count, mode: 'album' });
        }
        if (!cached) {
          await yieldToMainThread();
        }
      }

      if (batchCancelledRef.current) return;
      if (isMountedRef.current) {
        setBatchProgress(null);
      }

      const result = await saveImagesToMobileAlbum(items, mobileEnv, {
        triggerDownload: triggerBlobDownload,
        isCancelled: () => batchCancelledRef.current,
      });
      if (!isMountedRef.current) return;

      if (result.outcome === 'long-press-fallback') {
        if (renderedPoster) {
          setFullscreenZoomed(false);
          setFullscreenAlbumSaveGuide(true);
          setIsFullscreenOpen(true);
        }
        showStatusNotice(result.messageZh, 5500);
      } else if (result.outcome !== 'cancelled' && result.messageZh) {
        showStatusNotice(result.messageZh, 4800);
      }
    } catch (err: unknown) {
      if (isMountedRef.current && !batchCancelledRef.current && !isShareAbortError(err)) {
        setRenderError(err instanceof Error ? err.message : String(err));
      }
    } finally {
      if (isMountedRef.current) {
        setBatchProgress(null);
      }
    }
  };

  const handleDownloadAllZip = async () => {
    if (!posterPlan || posterPlan.totalPages <= 1 || batchProgress) return;
    setShowMobileDownloadSheet(false);
    batchCancelledRef.current = false;
    setBatchProgress({ done: 0, total: posterPlan.totalPages, mode: 'zip' });

    try {
      const zipFiles: Array<{ name: string; data: Uint8Array }> = [];
      for (let i = 0; i < posterPlan.totalPages; i++) {
        if (batchCancelledRef.current) return;
        const cached = pageCacheRef.current.get(i);
        const pagePoster =
          cached ?? (await renderPlannedPosterPage(posterPlan, i, { skipDataUrl: true }));
        const buf = await pagePoster.blob.arrayBuffer();
        zipFiles.push({
          name: buildPosterPageFileName(posterPlan, i),
          data: new Uint8Array(buf),
        });
        if (isMountedRef.current && !batchCancelledRef.current) {
          setBatchProgress({ done: i + 1, total: posterPlan.totalPages, mode: 'zip' });
        }
        if ((i + 1) % 2 === 0) {
          await yieldToMainThread();
        }
      }

      if (batchCancelledRef.current) return;
      const zipBlob = buildStoreZipBlob(zipFiles);
      triggerBlobDownload(zipBlob, buildPosterZipFileName(posterPlan));
    } catch (err: unknown) {
      if (isMountedRef.current && !batchCancelledRef.current) {
        setRenderError(err instanceof Error ? err.message : String(err));
      }
    } finally {
      if (isMountedRef.current) {
        setBatchProgress(null);
      }
    }
  };

  const isUserAbortError = isShareAbortError;

  const handleNativeShare = async () => {
    if (!renderedPoster || !posterPlan || batchProgress) return;

    if (posterPlan.totalPages > 1 && posterPlan.totalPages <= MAX_MULTI_NATIVE_SHARE_FILES) {
      batchCancelledRef.current = false;
      setBatchProgress({ done: 0, total: posterPlan.totalPages, mode: 'share' });
      let cancelledByUser = false;
      try {
        const pngFiles: File[] = [];
        for (let i = 0; i < posterPlan.totalPages; i++) {
          if (batchCancelledRef.current) {
            cancelledByUser = true;
            return;
          }
          const cached = pageCacheRef.current.get(i);
          const pagePoster = cached ?? (await renderPlannedPosterPage(posterPlan, i));
          putPageInCache(i, pagePoster);
          pngFiles.push(
            new File([pagePoster.blob], pagePoster.fileName, { type: 'image/png' })
          );
          if (isMountedRef.current && !batchCancelledRef.current) {
            setBatchProgress({ done: i + 1, total: posterPlan.totalPages, mode: 'share' });
          }
          await yieldToMainThread();
        }
        if (batchCancelledRef.current) {
          cancelledByUser = true;
          return;
        }
        if (isMountedRef.current) {
          setBatchProgress(null);
        }

        if (navigator.canShare && navigator.canShare({ files: pngFiles })) {
          await navigator.share({
            files: pngFiles,
            title: `${entry.titleZh} · 全套 ${posterPlan.totalPages} 张梵音分享卡`,
            text: `扫码聆听《${entry.titleZh}》48kHz 古典梵语持诵`,
          });
          return;
        }
      } catch (err: unknown) {
        if (isUserAbortError(err)) return;
      } finally {
        if (isMountedRef.current) {
          setBatchProgress(null);
        }
      }
      if (cancelledByUser) return;
    }

    try {
      const pngFile = new File([renderedPoster.blob], renderedPoster.fileName, {
        type: 'image/png',
      });
      if (navigator.canShare && navigator.canShare({ files: [pngFile] })) {
        await navigator.share({
          files: [pngFile],
          title:
            totalPages > 1
              ? `${entry.titleZh} · 第 ${clampedPageIndex + 1}/${totalPages} 张`
              : `${entry.titleZh} · 梵音分享卡`,
          text: `扫码聆听《${entry.titleZh}》48kHz 古典梵语持诵`,
        });
        return;
      }
      await navigator.share({
        title: `${entry.titleZh} · 梵音宝典`,
        text: `点击聆听《${entry.titleZh}》48kHz 古典梵语持诵`,
        url: currentPageSummary?.qrUrl || qrUrl,
      });
    } catch (err: unknown) {
      if (isUserAbortError(err)) return;
      handleDownloadCurrentPng();
    }
  };

  const scheduleClearCopiedAction = () => {
    if (copiedTimerRef.current !== null) {
      window.clearTimeout(copiedTimerRef.current);
    }
    copiedTimerRef.current = window.setTimeout(() => {
      copiedTimerRef.current = null;
      if (isMountedRef.current) setCopiedAction(null);
    }, 2000);
  };

  const handleCopyImage = async () => {
    if (!renderedPoster || !navigator.clipboard?.write || typeof ClipboardItem === 'undefined') {
      handleDownloadCurrentPng();
      return;
    }
    try {
      await navigator.clipboard.write([
        new ClipboardItem({ 'image/png': renderedPoster.blob }),
      ]);
      if (isMountedRef.current) {
        setCopiedAction('image');
        scheduleClearCopiedAction();
        showStatusNotice('已复制高清海报图片到剪贴板', 2200);
      }
    } catch {
      handleDownloadCurrentPng();
    }
  };

  const handleCopyLink = async () => {
    const linkText = currentPageSummary?.qrUrl || qrUrl;
    let ok = false;
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(linkText);
        ok = true;
      }
    } catch {
      ok = false;
    }
    if (!ok && typeof document !== 'undefined') {
      try {
        const ta = document.createElement('textarea');
        ta.value = linkText;
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        ok = document.execCommand('copy');
        document.body.removeChild(ta);
      } catch {
        ok = false;
      }
    }
    if (ok && isMountedRef.current) {
      setCopiedAction('link');
      scheduleClearCopiedAction();
      showStatusNotice('已复制扫码听音直达链接', 2200);
    }
  };

  const activeBookRubyMode: ChantingBookRubyMode = bookRubyMode;

  const activeBookVerseIndices = useMemo(
    () =>
      bookExportScope === 'full'
        ? Array.from({ length: entry.verses.length }, (_, i) => i)
        : sortedVerseIndices,
    [bookExportScope, entry.verses.length, sortedVerseIndices]
  );

  // Lightweight live A4 booklet miniature preview (runs only when Book tab is visible)
  const bookPreviewLines = useMemo(() => {
    const firstIndices = activeBookVerseIndices.slice(0, 3);
    const verses = firstIndices
      .map((i) => entry.verses[i])
      .filter((v): v is NonNullable<typeof v> => Boolean(v));
    return verses.map((v) => {
      const classical = (v.classicalTranslitZh || '').trim();
      const siddham = isStrictChineseOnly
        ? ''
        : (v.siddhamOriginal?.trim() || (v.iast ? iastToSiddham(v.iast) : ''));
      const iast = isStrictChineseOnly ? '' : (v.iast || '').trim();
      const snippetHan = Array.from(classical).slice(0, 26).join('');
      const hanTokens: HanSyllableToken[] =
        snippetHan.length > 0 ? analyzeBuddhistChineseG2p(snippetHan).tokens : [];
      return {
        id: v.id,
        index: v.index,
        siddham: Array.from(siddham).slice(0, 18).join(''),
        iast: iast.length > 44 ? `${iast.slice(0, 44)}…` : iast,
        hanTokens,
      };
    });
  }, [entry.verses, activeBookVerseIndices, isStrictChineseOnly, unihanReady]);

  const handleCancelBookExport = () => {
    if (bookExportAbortRef.current) {
      bookExportAbortRef.current.abort();
      bookExportAbortRef.current = null;
    }
    setBookExportState(null);
    showStatusNotice('已取消当前念诵本导出', 2400);
  };

  const buildChantingBookDocumentAsync = async () => {
    await ensureUnihanPinyinLoaded();
    if (isMountedRef.current && !unihanReady) {
      setUnihanReady(true);
    }
    const { buildChantingBookFromEntry } = await import('../../core/share/chantingBookModel');
    const firstIdx = activeBookVerseIndices[0] ?? 0;
    const bookQrUrl = buildPageQrUrl(firstIdx, activeBookVerseIndices.length === 1);
    return buildChantingBookFromEntry({
      entry,
      selectedVerseIndices: activeBookVerseIndices,
      layers: {
        showSiddham: layers.showSiddham,
        showDevanagari: layers.showDevanagari,
        showIast: layers.showIast,
        showModernPhoneticZh: layers.showModernPhoneticZh,
        showClassicalZh: layers.showClassicalZh,
        showIpa: layers.showIpa,
        showMeaningZh: layers.showMeaningZh,
        showMeaningEn: layers.showMeaningEn,
      },
      rubyMode: activeBookRubyMode,
      qrUrl: bookQrUrl,
      officialSiteUrl: OFFICIAL_WEBSITE_URL,
    });
  };

  const handleExportBookWord = async () => {
    if (bookExportState || activeBookVerseIndices.length === 0) return;
    setShowMobileDownloadSheet(false);
    setBookExportState({ kind: 'docx', pageDone: 0, pageTotal: 1 });
    try {
      const [doc, { buildChantingBookDocx }, { triggerBookBlobDownload, shareBookFileNatively }] =
        await Promise.all([
          buildChantingBookDocumentAsync(),
          import('../../core/share/docxBookExporter'),
          import('../../core/share/pdfBookExporter'),
        ]);
      const result = buildChantingBookDocx(doc);
      if (!isMountedRef.current) return;

      if (showMobileAlbumUi && canNativeShare) {
        const outcome = await shareBookFileNatively(
          result.blob,
          result.fileName,
          `${doc.title} · 佛经正音念诵本 (Word)`
        );
        if (outcome === 'cancelled') return;
      } else {
        triggerBookBlobDownload(result.blob, result.fileName);
      }
      if (isMountedRef.current) {
        const auditHint =
          doc.auditGlossary.length > 0 ? `，附 ${doc.auditGlossary.length} 处佛经审音校核表` : '';
        showStatusNotice(
          `已导出 Word 念诵本（${result.fileName}，原生拼音注音${auditHint}）`,
          4800
        );
      }
    } catch (err: unknown) {
      if (isMountedRef.current && !isUserAbortError(err)) {
        showStatusNotice(
          `Word 念诵本导出失败：${err instanceof Error ? err.message : String(err)}`,
          4500
        );
      }
    } finally {
      if (isMountedRef.current) {
        setBookExportState(null);
      }
    }
  };

  const handleExportBookPdf = async () => {
    if (bookExportState || activeBookVerseIndices.length === 0) return;
    setShowMobileDownloadSheet(false);
    const abortCtrl = new AbortController();
    bookExportAbortRef.current = abortCtrl;
    setBookExportState({ kind: 'pdf', pageDone: 0, pageTotal: 1 });
    try {
      const [doc, pdfMod] = await Promise.all([
        buildChantingBookDocumentAsync(),
        import('../../core/share/pdfBookExporter'),
      ]);
      if (abortCtrl.signal.aborted) return;

      const result = await pdfMod.renderChantingBookPdf(doc, {
        signal: abortCtrl.signal,
        onProgress: (donePages, totalPagesCount) => {
          if (isMountedRef.current && !abortCtrl.signal.aborted) {
            setBookExportState({
              kind: 'pdf',
              pageDone: donePages,
              pageTotal: Math.max(1, totalPagesCount),
            });
          }
        },
      });
      if (!isMountedRef.current || abortCtrl.signal.aborted) return;

      if (showMobileAlbumUi && canNativeShare) {
        const outcome = await pdfMod.shareBookFileNatively(
          result.blob,
          result.fileName,
          `${doc.title} · 佛经正音念诵本 (A4 PDF)`
        );
        if (outcome === 'cancelled') return;
      } else {
        pdfMod.triggerBookBlobDownload(result.blob, result.fileName);
      }
      if (isMountedRef.current) {
        const truncHint = result.truncatedByPageCap
          ? '（部帙宏大已截取前 120 页；全卷无限页请用「高清矢量打印 / 另存 PDF」）'
          : '';
        showStatusNotice(
          `已导出 A4 PDF 念诵本（共 ${result.pageCount} 页）${truncHint}`,
          result.truncatedByPageCap ? 6500 : 4800
        );
      }
    } catch (err: unknown) {
      if (isMountedRef.current && !abortCtrl.signal.aborted && !isUserAbortError(err)) {
        const msg = err instanceof Error ? err.message : String(err);
        if (!/已取消|Abort/i.test(msg)) {
          showStatusNotice(`PDF 念诵本导出失败：${msg}`, 4800);
        }
      }
    } finally {
      if (bookExportAbortRef.current === abortCtrl) {
        bookExportAbortRef.current = null;
      }
      if (isMountedRef.current) {
        setBookExportState(null);
      }
    }
  };

  const handlePrintVectorBook = async () => {
    if (bookExportState || activeBookVerseIndices.length === 0) return;
    setShowMobileDownloadSheet(false);
    setBookExportState({ kind: 'print', pageDone: 1, pageTotal: 1 });
    try {
      const [doc, { openPrintableVectorChantingBook }] = await Promise.all([
        buildChantingBookDocumentAsync(),
        import('../../core/share/pdfBookExporter'),
      ]);
      if (!isMountedRef.current) return;
      openPrintableVectorChantingBook(doc);
      showStatusNotice('已打开高清 A4 矢量打印窗口（可选择「另存为 PDF」保存无损文件）', 5000);
    } catch (err: unknown) {
      if (isMountedRef.current) {
        showStatusNotice(
          `打开矢量打印失败：${err instanceof Error ? err.message : String(err)}`,
          4500
        );
      }
    } finally {
      if (isMountedRef.current) {
        setBookExportState(null);
      }
    }
  };

  const handlePreviewTouchStart = (e: React.TouchEvent) => {
    didSwipeRef.current = false;
    if (totalPages <= 1 || e.touches.length !== 1) return;
    touchStartRef.current = {
      x: e.touches[0].clientX,
      y: e.touches[0].clientY,
    };
  };

  const handlePreviewTouchEnd = (e: React.TouchEvent) => {
    if (totalPages <= 1 || !touchStartRef.current || e.changedTouches.length === 0) return;
    const dx = e.changedTouches[0].clientX - touchStartRef.current.x;
    const dy = e.changedTouches[0].clientY - touchStartRef.current.y;
    touchStartRef.current = null;
    if (Math.abs(dx) >= 42 && Math.abs(dx) > Math.abs(dy) * 1.25) {
      didSwipeRef.current = true;
      if (dx < 0) goToNextPage();
      else goToPrevPage();
    }
  };

  const handlePosterPreviewClick = () => {
    if (didSwipeRef.current) {
      didSwipeRef.current = false;
      return;
    }
    openFullscreenPreview(false);
  };

  const handleFullscreenTouchStart = (e: React.TouchEvent) => {
    if (fullscreenZoomed || totalPages <= 1 || e.touches.length !== 1) return;
    fullscreenTouchStartRef.current = {
      x: e.touches[0].clientX,
      y: e.touches[0].clientY,
    };
  };

  const handleFullscreenTouchEnd = (e: React.TouchEvent) => {
    if (
      fullscreenZoomed ||
      totalPages <= 1 ||
      !fullscreenTouchStartRef.current ||
      e.changedTouches.length === 0
    ) {
      return;
    }
    const dx = e.changedTouches[0].clientX - fullscreenTouchStartRef.current.x;
    const dy = e.changedTouches[0].clientY - fullscreenTouchStartRef.current.y;
    fullscreenTouchStartRef.current = null;
    if (Math.abs(dx) >= 46 && Math.abs(dx) > Math.abs(dy) * 1.25) {
      if (dx < 0) goToNextPage();
      else goToPrevPage();
    }
  };

  const activeBlockCount = customBlockSet ? customBlockSet.size : allBlocks.length;
  const visiblePickerBlocks = useMemo(
    () => (showBlockPicker ? allBlocks.slice(0, blockRenderLimit) : []),
    [allBlocks, blockRenderLimit, showBlockPicker]
  );

  const visibleLayerOptions = useMemo(
    () =>
      isStrictChineseOnly
        ? LAYER_OPTIONS.filter((o) => o.key === 'showClassicalZh' || o.key === 'showHeaderMeta')
        : LAYER_OPTIONS,
    [isStrictChineseOnly]
  );

  const activeLayerCount = useMemo(
    () => visibleLayerOptions.filter((o) => Boolean(layers[o.key])).length,
    [visibleLayerOptions, layers]
  );

  const activePreset = useMemo(
    () => detectActiveLayerPreset(layers, scriptConfig),
    [layers, scriptConfig]
  );

  const rangeSummaryLabel = useMemo(() => {
    const versePart =
      sortedVerseIndices.length === entry.verses.length
        ? `全部 ${entry.verses.length} 句`
        : sortedVerseIndices.length === 1
          ? entry.verses.length > 1
            ? `第 ${entry.verses[sortedVerseIndices[0]]?.index ?? sortedVerseIndices[0] + 1} 句 / 共 ${entry.verses.length} 句`
            : `第 ${entry.verses[sortedVerseIndices[0]]?.index ?? sortedVerseIndices[0] + 1} 句`
          : `已选 ${sortedVerseIndices.length}/${entry.verses.length} 句`;
    if (customBlockSet && allBlocks.length > 0) {
      return `${versePart} · ${activeBlockCount}/${allBlocks.length}字块`;
    }
    return versePart;
  }, [sortedVerseIndices, entry.verses, customBlockSet, allBlocks.length, activeBlockCount]);

  useEffect(() => {
    if (openPanel === 'none' || typeof document === 'undefined') return;
    const panelId =
      openPanel === 'range' ? 'share-accordion-range' : 'share-accordion-advanced';
    const raf = window.requestAnimationFrame(() => {
      const el = document.getElementById(panelId);
      if (el && typeof el.scrollIntoView === 'function') {
        el.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      }
    });
    return () => window.cancelAnimationFrame(raf);
  }, [openPanel]);

  const activeRubyDescription =
    HAN_RUBY_MODE_OPTIONS.find((opt) => opt.mode === activeBookRubyMode)?.title ?? '';

  const isBusy = isPlanning || isRenderingPage;
  const hasRangeControls = entry.verses.length > 1 || allBlocks.length > 0;
  const showInlinePosterRuby = isStrictChineseOnly || Boolean(layers.showClassicalZh);

  return (
    <>
      <div
        className="modal-backdrop share-modal-backdrop"
        data-theme={theme}
        onClick={onClose}
        role="dialog"
        aria-modal="true"
        aria-label={`分享海报与注音念诵本 · ${entry.titleZh}`}
      >
        <div className="modal-card share-modal-card" onClick={(e) => e.stopPropagation()}>
          {/* Unified Compact Header */}
          <header className="share-studio-header">
            <div className="share-header-brand">
              <span className="share-header-seal" aria-hidden="true">
                <QrCode size={16} />
              </span>
              <div className="share-header-title-wrap">
                <h3 className="share-modal-title" title={entry.titleZh}>
                  {entry.titleZh}
                </h3>
              </div>
            </div>

            <div className="share-mode-switcher" role="tablist" aria-label="分享输出模式">
              <button
                id="share-mode-poster-tab"
                type="button"
                role="tab"
                aria-selected={studioMode === 'poster'}
                className={`share-mode-tab ${studioMode === 'poster' ? 'active' : ''}`}
                onClick={() => setStudioMode('poster')}
              >
                <ImageIcon size={14} />
                <span>分享海报</span>
                {totalPages > 1 && <span className="share-mode-badge">{totalPages}张</span>}
              </button>
              <button
                id="share-mode-book-tab"
                type="button"
                role="tab"
                aria-selected={studioMode === 'book'}
                className={`share-mode-tab ${studioMode === 'book' ? 'active' : ''}`}
                onClick={() => setStudioMode('book')}
              >
                <BookOpen size={14} />
                <span>注音念诵本</span>
                <span className="share-mode-badge">PDF·Word</span>
              </button>
            </div>

            <div className="share-header-actions">
              <button
                id="share-header-copy-link-btn"
                type="button"
                className={`share-ghost-btn ${copiedAction === 'link' ? 'is-copied' : ''}`}
                onClick={handleCopyLink}
                title="复制扫码听音直达链接"
              >
                {copiedAction === 'link' ? <Check size={14} /> : <Link2 size={14} />}
                <span>{copiedAction === 'link' ? '已复制' : '复制链接'}</span>
              </button>
              <button
                id="close-share-modal-btn"
                type="button"
                className="share-close-btn"
                onClick={onClose}
                aria-label="关闭分享窗口"
                title="关闭 (Esc)"
              >
                <X size={17} />
              </button>
            </div>
          </header>

          {/* ============================================================
              TAB 1: POSTER SHARE STUDIO (Hero Preview + Streamlined Controls)
              ============================================================ */}
          <div
            id="share-poster-studio-panel"
            className="share-studio-body share-poster-layout"
            role="tabpanel"
            aria-labelledby="share-mode-poster-tab"
            hidden={studioMode !== 'poster'}
          >
            {/* Left: Hero Live Poster Stage */}
            <div className="share-stage-pane">
              <div className="share-phone-stage">
                {totalPages > 1 && (
                  <button
                    id="share-poster-prev-edge-btn"
                    type="button"
                    className="share-stage-nav-btn prev"
                    disabled={clampedPageIndex <= 0}
                    onClick={goToPrevPage}
                    aria-label="上一张图片"
                    title="上一张图片 (←)"
                  >
                    <ChevronLeft size={18} />
                  </button>
                )}

                <div
                  className="share-phone-frame"
                  onTouchStart={handlePreviewTouchStart}
                  onTouchEnd={handlePreviewTouchEnd}
                >
                  <div
                    className={`share-poster-viewport ${
                      ratio === '3:4' ? 'ratio-3-4' : 'ratio-9-16'
                    }`}
                  >
                    {isBusy && !renderedPoster ? (
                      <div className="share-poster-placeholder">
                        <Loader2 size={24} className="spin-icon" />
                        <span>正在生成高清海报…</span>
                      </div>
                    ) : renderError ? (
                      <div className="share-poster-error">渲染失败：{renderError}</div>
                    ) : renderedPoster ? (
                      <>
                        <img
                          id="share-poster-preview-img"
                          src={renderedPoster.dataUrl}
                          alt={`${entry.titleZh} 梵音分享海报 第 ${clampedPageIndex + 1} / ${totalPages} 张（点击全屏预览）`}
                          className="share-poster-img share-poster-img-clickable"
                          onClick={handlePosterPreviewClick}
                          title="点击全屏放大预览海报"
                        />
                        <button
                          id="share-poster-fullscreen-btn"
                          type="button"
                          className="share-poster-expand-badge"
                          onClick={(e) => {
                            e.stopPropagation();
                            openFullscreenPreview(false);
                          }}
                          aria-label="全屏放大预览分享海报"
                          title="点击全屏放大预览"
                        >
                          <Maximize2 size={12} />
                          <span>全屏</span>
                        </button>
                        {isBusy && (
                          <div className="share-poster-updating-pill" aria-live="polite">
                            <Loader2 size={13} className="spin-icon" />
                            <span>更新中…</span>
                          </div>
                        )}
                      </>
                    ) : null}
                  </div>
                </div>

                {totalPages > 1 && (
                  <button
                    id="share-poster-next-edge-btn"
                    type="button"
                    className="share-stage-nav-btn next"
                    disabled={clampedPageIndex >= totalPages - 1}
                    onClick={goToNextPage}
                    aria-label="下一张图片"
                    title="下一张图片 (→)"
                  >
                    <ChevronRight size={18} />
                  </button>
                )}
              </div>

              {/* Compact Inline Pager & Resolution Hint */}
              <div className="share-stage-caption">
                {posterPlan && totalPages > 1 && currentPageSummary ? (
                  <div className="share-compact-pager" aria-label="多张海报切换导航">
                    <button
                      id="share-poster-prev-btn"
                      type="button"
                      className="share-pager-icon-btn"
                      disabled={clampedPageIndex <= 0}
                      onClick={goToPrevPage}
                      aria-label="上一张"
                    >
                      <ChevronLeft size={15} />
                    </button>

                    {totalPages <= 7 ? (
                      <div className="share-pager-pills" role="tablist" aria-label="选择海报页码">
                        {posterPlan.pages.map((p) => (
                          <button
                            key={p.pageIndex}
                            type="button"
                            role="tab"
                            aria-selected={p.pageIndex === clampedPageIndex}
                            className={`share-pager-num-btn ${
                              p.pageIndex === clampedPageIndex ? 'active' : ''
                            }`}
                            onClick={() => setCurrentPageIndex(p.pageIndex)}
                            title={`第 ${p.pageNumber} 张 · ${p.rangeLabelZh}`}
                          >
                            {p.pageNumber}
                          </button>
                        ))}
                      </div>
                    ) : (
                      <select
                        id="share-poster-page-select"
                        className="share-pager-select"
                        value={clampedPageIndex}
                        onChange={(e) => setCurrentPageIndex(Number(e.target.value))}
                        aria-label="快速跳转至指定图片"
                      >
                        {posterPlan.pages.map((p) => (
                          <option key={p.pageIndex} value={p.pageIndex}>
                            第 {p.pageNumber}/{totalPages} 张 · {p.rangeLabelZh}
                          </option>
                        ))}
                      </select>
                    )}

                    <button
                      id="share-poster-next-btn"
                      type="button"
                      className="share-pager-icon-btn"
                      disabled={clampedPageIndex >= totalPages - 1}
                      onClick={goToNextPage}
                      aria-label="下一张"
                    >
                      <ChevronRight size={15} />
                    </button>
                  </div>
                ) : null}

                <div className="share-stage-meta-line">
                  <span>
                    {totalPages > 1 && currentPageSummary
                      ? `第 ${clampedPageIndex + 1}/${totalPages} 张 · ${currentPageSummary.rangeLabelZh} · 点击图片可全屏放大预览`
                      : `点击图片可全屏放大预览${
                          posterPlan ? ` · ${posterPlan.canvasWidth}×${posterPlan.canvasHeight}` : ''
                        }`}
                  </span>
                </div>
              </div>
            </div>

            {/* Right: Streamlined Controls + Pinned Export Footer */}
            <div className="share-studio-sidebar">
              <div className="share-studio-controls">
                {/* Essential Control 1: Content Preset (or Ruby Mode for Classical Chinese) */}
                {!isStrictChineseOnly ? (
                  <div className="share-control-group">
                    <div className="share-control-label-row">
                      <span className="share-control-label">显示内容</span>
                      <span className="share-control-meta">
                        {activePreset === 'custom' ? `自定义 · 已选 ${activeLayerCount} 项` : `已选 ${activeLayerCount} 项`}
                      </span>
                    </div>
                    <div className="share-segmented cols-4" role="group" aria-label="快捷内容方案">
                      {LAYER_PRESETS.map((preset) => (
                        <button
                          key={preset.id}
                          type="button"
                          aria-pressed={activePreset === preset.id}
                          className={`share-seg-btn ${activePreset === preset.id ? 'active' : ''}`}
                          onClick={() => applyLayerPreset(preset.id)}
                          title={preset.title}
                        >
                          {preset.label}
                        </button>
                      ))}
                    </div>
                  </div>
                ) : null}

                {/* Inline Ruby Mode Selector (only when Chinese text is displayed) */}
                {showInlinePosterRuby && (
                  <div className="share-control-group">
                    <div className="share-control-label-row">
                      <span className="share-control-label">古汉注音</span>
                      <span className="share-control-meta">仁慧草堂审音</span>
                    </div>
                    <div className="share-segmented cols-3" role="group" aria-label="海报古汉注音模式">
                      {HAN_RUBY_MODE_OPTIONS.map((opt) => {
                        const active = activeBookRubyMode === opt.mode;
                        return (
                          <button
                            key={opt.mode}
                            id={`share-poster-ruby-mode-${opt.mode}-btn`}
                            type="button"
                            aria-pressed={active}
                            className={`share-seg-btn ${active ? 'active' : ''}`}
                            onClick={() => setHanRubyMode(opt.mode)}
                            title={opt.title}
                          >
                            {opt.shortLabel}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}

                {/* Essential Control 2: Ratio + Theme on a single balanced 2-column row */}
                <div className="share-control-pair">
                  <div className="share-control-group">
                    <span className="share-control-label">画幅</span>
                    <div className="share-segmented cols-2" role="group" aria-label="海报比例">
                      <button
                        type="button"
                        aria-pressed={ratio === '9:16'}
                        className={`share-seg-btn ${ratio === '9:16' ? 'active' : ''}`}
                        onClick={() => {
                          setRatio('9:16');
                          setCurrentPageIndex(0);
                        }}
                      >
                        9:16 竖屏
                      </button>
                      <button
                        type="button"
                        aria-pressed={ratio === '3:4'}
                        className={`share-seg-btn ${ratio === '3:4' ? 'active' : ''}`}
                        onClick={() => {
                          setRatio('3:4');
                          setCurrentPageIndex(0);
                        }}
                      >
                        3:4 卡片
                      </button>
                    </div>
                  </div>

                  <div className="share-control-group">
                    <span className="share-control-label">配色</span>
                    <div className="share-segmented cols-2" role="group" aria-label="海报配色">
                      <button
                        type="button"
                        aria-pressed={posterTheme === 'xuan-light'}
                        className={`share-seg-btn ${posterTheme === 'xuan-light' ? 'active' : ''}`}
                        onClick={() => setPosterTheme('xuan-light')}
                      >
                        <span className="share-theme-dot light" aria-hidden="true" />
                        <span>宣纸</span>
                      </button>
                      <button
                        type="button"
                        aria-pressed={posterTheme === 'sutra-dark'}
                        className={`share-seg-btn ${posterTheme === 'sutra-dark' ? 'active' : ''}`}
                        onClick={() => setPosterTheme('sutra-dark')}
                      >
                        <span className="share-theme-dot dark" aria-hidden="true" />
                        <span>紫金</span>
                      </button>
                    </div>
                  </div>
                </div>

                {/* Essential Control 3: Layout Style + Rainbow Guide */}
                <div className="share-control-group">
                  <div className="share-control-label-row">
                    <span className="share-control-label">排版样式</span>
                    <button
                      id="share-toggle-rainbow-lines-btn"
                      type="button"
                      className={`share-rainbow-chip ${
                        layers.showRainbowLineGuide !== false ? 'active' : ''
                      }`}
                      aria-pressed={layers.showRainbowLineGuide !== false}
                      onClick={() =>
                        setLayers((prev) => ({
                          ...prev,
                          showRainbowLineGuide: prev.showRainbowLineGuide === false,
                        }))
                      }
                      title="开启后分享图片每行自动带 6 色柔和彩虹底纹，念诵长咒不串行"
                    >
                      <span className="share-rainbow-dot" aria-hidden="true" />
                      <span>彩虹防串行：{layers.showRainbowLineGuide !== false ? '开' : '关'}</span>
                    </button>
                  </div>
                  <div
                    className={`share-segmented ${allBlocks.length > 0 ? 'cols-3' : 'cols-2'}`}
                    role="group"
                    aria-label="排版方式"
                  >
                    <button
                      id="share-layout-compact-btn"
                      type="button"
                      aria-pressed={effectiveLayoutStyle === 'compact-interlinear'}
                      className={`share-seg-btn ${
                        effectiveLayoutStyle === 'compact-interlinear' ? 'active' : ''
                      }`}
                      onClick={() => {
                        setLayoutStyle('compact-interlinear');
                        setCurrentPageIndex(0);
                      }}
                      title="仿经折紧凑对音排版，单页容纳最多句段"
                    >
                      <Rows3 size={13} />
                      <span>紧凑对音</span>
                    </button>
                    <button
                      id="share-layout-verse-rows-btn"
                      type="button"
                      aria-pressed={effectiveLayoutStyle === 'verse-rows'}
                      className={`share-seg-btn ${
                        effectiveLayoutStyle === 'verse-rows' ? 'active' : ''
                      }`}
                      onClick={() => {
                        setLayoutStyle('verse-rows');
                        setCurrentPageIndex(0);
                      }}
                      title="按句纵向排列所选文种与注音层"
                    >
                      <AlignLeft size={13} />
                      <span>逐句对照</span>
                    </button>
                    {allBlocks.length > 0 && (
                      <button
                        id="share-layout-siddham-blocks-btn"
                        type="button"
                        aria-pressed={effectiveLayoutStyle === 'siddham-blocks'}
                        className={`share-seg-btn ${
                          effectiveLayoutStyle === 'siddham-blocks' ? 'active' : ''
                        }`}
                        onClick={() => {
                          setLayoutStyle('siddham-blocks');
                          setCurrentPageIndex(0);
                        }}
                        title="将悉昙字与拼读/IAST 排成方格字帖"
                      >
                        <Grid size={13} />
                        <span>方格字帖</span>
                      </button>
                    )}
                  </div>
                </div>

                {/* Progressive Disclosure Accordions (Collapsed by default for clean focus) */}
                <div className="share-accordions">
                  {hasRangeControls && (
                    <div
                      id="share-accordion-range"
                      className={`share-accordion ${openPanel === 'range' ? 'is-open' : ''}`}
                    >
                      <button
                        type="button"
                        className="share-accordion-trigger"
                        aria-expanded={openPanel === 'range'}
                        onClick={() =>
                          setOpenPanel((cur) => (cur === 'range' ? 'none' : 'range'))
                        }
                      >
                        <span className="share-accordion-title">
                          <ListChecks size={14} />
                          <span>句段与字块范围</span>
                        </span>
                        <span className="share-accordion-right">
                          <span className="share-accordion-summary">{rangeSummaryLabel}</span>
                          <ChevronDown size={14} className="share-accordion-chevron" />
                        </span>
                      </button>

                      {openPanel === 'range' && (
                        <div className="share-accordion-body">
                          {entry.verses.length > 1 && (
                            <>
                              <div className="share-mini-toolbar">
                                <span className="share-mini-label">
                                  句段（{sortedVerseIndices.length}/{entry.verses.length}）
                                </span>
                                <div className="share-mini-actions">
                                  <button
                                    type="button"
                                    className="share-mini-btn"
                                    onClick={() => {
                                      setSelectedVerseSet(new Set([0]));
                                      setCustomBlockSet(null);
                                      setCurrentPageIndex(0);
                                    }}
                                  >
                                    仅首句
                                  </button>
                                  {entry.verses.length > 3 && (
                                    <button
                                      type="button"
                                      className="share-mini-btn"
                                      onClick={() => {
                                        setSelectedVerseSet(new Set([0, 1, 2]));
                                        setCustomBlockSet(null);
                                        setCurrentPageIndex(0);
                                      }}
                                    >
                                      前 3 句
                                    </button>
                                  )}
                                  <button
                                    type="button"
                                    className="share-mini-btn is-accent"
                                    onClick={() => {
                                      setSelectedVerseSet(
                                        new Set(
                                          Array.from({ length: entry.verses.length }, (_, i) => i)
                                        )
                                      );
                                      setCustomBlockSet(null);
                                      setCurrentPageIndex(0);
                                    }}
                                  >
                                    全选
                                  </button>
                                </div>
                              </div>

                              <div className="share-verse-list">
                                {visibleVersePreviewItems.map((v, idx) => {
                                  const checked = selectedVerseSet.has(idx);
                                  return (
                                    <button
                                      key={v.id}
                                      type="button"
                                      aria-pressed={checked}
                                      className={`share-verse-row ${checked ? 'checked' : ''}`}
                                      onClick={() => toggleVerse(idx)}
                                    >
                                      <span className="share-check-box">{checked ? '✓' : ''}</span>
                                      <span className="share-verse-num">
                                        {String(v.index).padStart(2, '0')}
                                      </span>
                                      <span className="share-verse-preview">
                                        {v.sidSnippet && (
                                          <span className="share-verse-sid">{v.sidSnippet}</span>
                                        )}
                                        <span className="share-verse-iast">{v.subText}</span>
                                      </span>
                                    </button>
                                  );
                                })}
                                {entry.verses.length > verseRenderLimit && (
                                  <div className="share-block-more-bar">
                                    <span className="share-section-hint">
                                      前 {verseRenderLimit} / {entry.verses.length} 句
                                    </span>
                                    <div className="share-mini-actions">
                                      <button
                                        type="button"
                                        className="share-mini-btn"
                                        onClick={() =>
                                          setVerseRenderLimit((n) =>
                                            Math.min(entry.verses.length, n + 100)
                                          )
                                        }
                                      >
                                        +100 句
                                      </button>
                                      <button
                                        type="button"
                                        className="share-mini-btn"
                                        onClick={() => setVerseRenderLimit(entry.verses.length)}
                                      >
                                        全部
                                      </button>
                                    </div>
                                  </div>
                                )}
                              </div>
                            </>
                          )}

                          {allBlocks.length > 0 && (
                            <div className="share-sub-disclosure">
                              <div className="share-mini-toolbar">
                                <button
                                  type="button"
                                  className="share-sub-toggle"
                                  aria-expanded={showBlockPicker}
                                  onClick={() => setShowBlockPicker((v) => !v)}
                                >
                                  <ChevronDown
                                    size={13}
                                    className={showBlockPicker ? 'is-rotated' : ''}
                                  />
                                  <span>
                                    逐块筛选悉昙字块（{activeBlockCount}/{allBlocks.length}）
                                  </span>
                                </button>
                                {showBlockPicker && (
                                  <div className="share-mini-actions">
                                    <button
                                      type="button"
                                      className="share-mini-btn"
                                      onClick={() => setCustomBlockSet(null)}
                                    >
                                      全选
                                    </button>
                                    <button
                                      type="button"
                                      className="share-mini-btn"
                                      onClick={() =>
                                        allBlocks[0] &&
                                        setCustomBlockSet(new Set([allBlocks[0].id]))
                                      }
                                    >
                                      仅首块
                                    </button>
                                  </div>
                                )}
                              </div>

                              {showBlockPicker && (
                                <>
                                  <div className="share-siddham-grid">
                                    {visiblePickerBlocks.map((blk) => {
                                      const isSelected = customBlockSet
                                        ? customBlockSet.has(blk.id)
                                        : true;
                                      return (
                                        <button
                                          key={blk.id}
                                          type="button"
                                          aria-pressed={isSelected}
                                          className={`share-siddham-chip ${
                                            isSelected ? 'checked' : ''
                                          }`}
                                          onClick={() => toggleSingleBlock(blk.id)}
                                          title={`点击勾选或取消：${blk.iast}`}
                                        >
                                          <span className="share-check-box">
                                            {isSelected ? '✓' : ''}
                                          </span>
                                          <span className="share-chip-sid">{blk.siddham}</span>
                                          <span className="share-chip-phon">
                                            <PhoneticText text={blk.modernZh} />
                                          </span>
                                          <span className="share-chip-iast">{blk.iast}</span>
                                        </button>
                                      );
                                    })}
                                  </div>
                                  {allBlocks.length > blockRenderLimit && (
                                    <div className="share-block-more-bar">
                                      <span className="share-section-hint">
                                        前 {blockRenderLimit} / {allBlocks.length} 块
                                      </span>
                                      <div className="share-mini-actions">
                                        <button
                                          type="button"
                                          className="share-mini-btn"
                                          onClick={() =>
                                            setBlockRenderLimit((n) =>
                                              Math.min(allBlocks.length, n + 120)
                                            )
                                          }
                                        >
                                          +120 块
                                        </button>
                                        <button
                                          type="button"
                                          className="share-mini-btn"
                                          onClick={() => setBlockRenderLimit(allBlocks.length)}
                                        >
                                          全部
                                        </button>
                                      </div>
                                    </div>
                                  )}
                                </>
                              )}
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                  )}

                  {/* Accordion 2: Granular Layers & QR Settings */}
                  <div
                    id="share-accordion-advanced"
                    className={`share-accordion ${openPanel === 'advanced' ? 'is-open' : ''}`}
                  >
                    <button
                      type="button"
                      className="share-accordion-trigger"
                      aria-expanded={openPanel === 'advanced'}
                      onClick={() =>
                        setOpenPanel((cur) => (cur === 'advanced' ? 'none' : 'advanced'))
                      }
                    >
                      <span className="share-accordion-title">
                        <SlidersHorizontal size={14} />
                        <span>自定义显示项与二维码</span>
                      </span>
                      <span className="share-accordion-right">
                        <span className="share-accordion-summary">
                          {activeLayerCount} 项 · {autoListenOnScan ? '扫码听音' : '仅开经页'}
                        </span>
                        <ChevronDown size={14} className="share-accordion-chevron" />
                      </span>
                    </button>

                    {openPanel === 'advanced' && (
                      <div className="share-accordion-body">
                        <div className="share-chip-cloud" role="group" aria-label="自定义显示层">
                          {visibleLayerOptions.map((item) => {
                            const isOn = Boolean(layers[item.key]);
                            const label =
                              isStrictChineseOnly && item.zhOnlyLabel
                                ? item.zhOnlyLabel
                                : item.label;
                            return (
                              <button
                                key={item.key}
                                type="button"
                                aria-pressed={isOn}
                                className={`share-tag-chip ${isOn ? 'checked' : ''}`}
                                onClick={() => toggleLayer(item.key)}
                              >
                                <span className="share-tag-check" aria-hidden="true">
                                  {isOn ? '✓' : '+'}
                                </span>
                                <span>{label}</span>
                              </button>
                            );
                          })}
                        </div>

                        <div className="share-qr-settings-block">
                          <div className="share-qr-toggle-row">
                            <span className="share-mini-label">右下角二维码行为</span>
                            <button
                              type="button"
                              aria-pressed={autoListenOnScan}
                              className={`share-mini-btn ${autoListenOnScan ? 'is-accent' : ''}`}
                              onClick={() => setAutoListenOnScan((v) => !v)}
                            >
                              {autoListenOnScan ? '✓ 扫码直达听音' : '仅打开经文页'}
                            </button>
                          </div>

                          <div className="share-url-input-row">
                            <input
                              type="url"
                              className="share-url-input"
                              value={baseUrlInput}
                              onChange={(e) => setBaseUrlInput(e.target.value)}
                              placeholder={OFFICIAL_WEBSITE_URL}
                              aria-label="二维码跳转网站根域名"
                            />
                            <button
                              type="button"
                              className="share-mini-btn"
                              onClick={handleCopyLink}
                            >
                              {copiedAction === 'link' ? '已复制' : '复制'}
                            </button>
                          </div>

                          {qrFitInfo.isLocalDraftTooLongForQr && (
                            <div className="share-qr-warn-note" role="note">
                              自订草稿超出单码容量，二维码已自动保持官网直达码以避免扫码失败。
                            </div>
                          )}
                        </div>
                      </div>
                    )}
                  </div>
                </div>
              </div>

              {/* Pinned Bottom Export Action Footer */}
              <div className="share-studio-footer">
                {batchProgress && (
                  <div className="share-batch-progress-box" aria-live="polite">
                    <div className="share-batch-progress-head">
                      <span className="share-inline-spinner">
                        <Loader2 size={13} className="spin-icon" />
                        <span>
                          {batchProgress.mode === 'zip'
                            ? '正在打包全套图片'
                            : batchProgress.mode === 'album'
                              ? '正在准备保存至手机相册'
                              : '正在准备多图分享'}{' '}
                          ({batchProgress.done} / {batchProgress.total})
                        </span>
                      </span>
                      <button
                        type="button"
                        className="share-mini-btn"
                        onClick={() => {
                          batchCancelledRef.current = true;
                        }}
                      >
                        取消
                      </button>
                    </div>
                    <div className="share-batch-progress-track">
                      <div
                        className="share-batch-progress-fill"
                        style={{
                          width: `${Math.round(
                            (batchProgress.done / Math.max(1, batchProgress.total)) * 100
                          )}%`,
                        }}
                      />
                    </div>
                  </div>
                )}

                {statusNotice && !isFullscreenOpen && studioMode === 'poster' && (
                  <div className="share-status-notice" role="status" aria-live="polite">
                    {statusNotice}
                  </div>
                )}

                <div className="share-cta-stack">
                  {/* Single Unmistakable Primary Action */}
                  {showMobileAlbumUi ? (
                    <button
                      id="share-poster-save-album-btn"
                      type="button"
                      className="share-btn share-btn-primary"
                      disabled={!renderedPoster || isBusy || Boolean(batchProgress)}
                      onClick={handleSaveCurrentToAlbum}
                    >
                      <ImageDown size={16} />
                      <span>
                        {totalPages > 1
                          ? `保存第 ${clampedPageIndex + 1} 张到相册`
                          : '保存到手机相册'}
                      </span>
                    </button>
                  ) : canNativeShare ? (
                    <button
                      id="share-poster-native-btn"
                      type="button"
                      className="share-btn share-btn-primary"
                      disabled={!renderedPoster || isBusy || Boolean(batchProgress)}
                      onClick={handleNativeShare}
                    >
                      <Share2 size={16} />
                      <span>
                        {totalPages > 1 && totalPages <= MAX_MULTI_NATIVE_SHARE_FILES
                          ? `一键分享全部 ${totalPages} 张海报`
                          : totalPages > 1
                            ? `分享第 ${clampedPageIndex + 1}/${totalPages} 张海报`
                            : '一键分享海报'}
                      </span>
                    </button>
                  ) : (
                    <button
                      id="share-poster-download-btn"
                      type="button"
                      className="share-btn share-btn-primary"
                      disabled={!renderedPoster || isBusy || Boolean(batchProgress)}
                      onClick={handleDownloadButtonClick}
                    >
                      <Download size={16} />
                      <span>
                        {totalPages > 1
                          ? `下载第 ${clampedPageIndex + 1} 张高清 PNG`
                          : '下载高清海报 PNG'}
                      </span>
                    </button>
                  )}

                  {/* Secondary Utility Row (Always max 2-3 calm buttons) */}
                  <div className="share-cta-row">
                    {showMobileAlbumUi ? (
                      <>
                        {canNativeShare ? (
                          <button
                            id="share-poster-native-btn"
                            type="button"
                            className="share-btn share-btn-secondary"
                            disabled={!renderedPoster || isBusy || Boolean(batchProgress)}
                            onClick={handleNativeShare}
                          >
                            <Share2 size={14} />
                            <span>系统分享</span>
                          </button>
                        ) : (
                          <button
                            id="share-poster-copy-img-btn"
                            type="button"
                            className="share-btn share-btn-secondary"
                            disabled={!renderedPoster || isBusy || Boolean(batchProgress)}
                            onClick={handleCopyImage}
                          >
                            {copiedAction === 'image' ? <Check size={14} /> : <Copy size={14} />}
                            <span>{copiedAction === 'image' ? '已复制' : '复制图片'}</span>
                          </button>
                        )}
                        <button
                          id="share-poster-download-btn"
                          type="button"
                          className="share-btn share-btn-secondary"
                          disabled={!renderedPoster || isBusy || Boolean(batchProgress)}
                          onClick={handleDownloadButtonClick}
                          aria-haspopup="dialog"
                        >
                          <Download size={14} />
                          <span>更多保存</span>
                          <ChevronDown size={13} />
                        </button>
                      </>
                    ) : canNativeShare ? (
                      <>
                        <button
                          id="share-poster-download-btn"
                          type="button"
                          className="share-btn share-btn-secondary"
                          disabled={!renderedPoster || isBusy || Boolean(batchProgress)}
                          onClick={handleDownloadButtonClick}
                        >
                          <Download size={14} />
                          <span>{totalPages > 1 ? `下载第 ${clampedPageIndex + 1} 张` : '下载 PNG'}</span>
                        </button>
                        <button
                          id="share-poster-copy-img-btn"
                          type="button"
                          className="share-btn share-btn-secondary"
                          disabled={!renderedPoster || isBusy || Boolean(batchProgress)}
                          onClick={handleCopyImage}
                        >
                          {copiedAction === 'image' ? <Check size={14} /> : <Copy size={14} />}
                          <span>{copiedAction === 'image' ? '已复制' : '复制图片'}</span>
                        </button>
                      </>
                    ) : (
                      <>
                        <button
                          id="share-poster-copy-img-btn"
                          type="button"
                          className="share-btn share-btn-secondary"
                          disabled={!renderedPoster || isBusy || Boolean(batchProgress)}
                          onClick={handleCopyImage}
                        >
                          {copiedAction === 'image' ? <Check size={14} /> : <Copy size={14} />}
                          <span>{copiedAction === 'image' ? '已复制图片' : '复制图片'}</span>
                        </button>
                        {totalPages > 1 ? (
                          <button
                            id="share-poster-download-all-zip-btn"
                            type="button"
                            className="share-btn share-btn-secondary"
                            disabled={!posterPlan || isPlanning || Boolean(batchProgress)}
                            onClick={handleDownloadAllZip}
                          >
                            <Package size={14} />
                            <span>打包 {totalPages} 张 ZIP</span>
                          </button>
                        ) : (
                          <button
                            type="button"
                            className="share-btn share-btn-secondary"
                            onClick={() => setStudioMode('book')}
                          >
                            <BookOpen size={14} />
                            <span>导出 PDF / Word</span>
                          </button>
                        )}
                      </>
                    )}
                  </div>

                  {/* Multi-page ZIP button when native share is also present on desktop */}
                  {totalPages > 1 && canNativeShare && !showMobileAlbumUi && (
                    <button
                      id="share-poster-download-all-zip-btn"
                      type="button"
                      className="share-btn share-btn-subtle"
                      disabled={!posterPlan || isPlanning || Boolean(batchProgress)}
                      onClick={handleDownloadAllZip}
                    >
                      <Package size={14} />
                      <span>打包下载全部 {totalPages} 张海报 (ZIP)</span>
                    </button>
                  )}
                </div>
              </div>
            </div>
          </div>

          {/* ============================================================
              TAB 2: REN HUI CAO TANG CHANTING BOOK STUDIO (PDF / Word / Print)
              ============================================================ */}
          <div
            id="share-chanting-book-export-card"
            className="share-studio-body share-book-layout"
            role="tabpanel"
            aria-labelledby="share-mode-book-tab"
            aria-label="导出仁慧草堂风格注音念诵本（PDF 与 Word 格式）"
            hidden={studioMode !== 'book'}
          >
            {/* Left: Tactile A4 Zhu-Si-Lan Miniature Preview */}
            <div className="share-book-stage">
              <div className="share-a4-folio" aria-hidden="true">
                <div className="share-a4-frame">
                  <div className="share-a4-header">
                    <span className="share-a4-badge">仁慧草堂式正音经本</span>
                    <div className="share-a4-title">
                      {Array.from(entry.titleZh).length > 26
                        ? `${Array.from(entry.titleZh).slice(0, 26).join('')}…`
                        : entry.titleZh}
                    </div>
                    <div className="share-a4-meta">
                      A4 朱丝栏 · {activeBookVerseIndices.length} 句 ·{' '}
                      {HAN_RUBY_MODE_OPTIONS.find((o) => o.mode === activeBookRubyMode)?.label}
                    </div>
                  </div>

                  <div className="share-a4-content">
                    {bookPreviewLines.map((line) => (
                      <div key={line.id} className="share-a4-verse">
                        {line.siddham && (
                          <div className="share-a4-siddham">{line.siddham}</div>
                        )}
                        {line.iast && <div className="share-a4-iast">{line.iast}</div>}
                        {line.hanTokens.length > 0 && (
                          <div className="share-a4-han-line">
                            {line.hanTokens.map((tok, tIdx) => {
                              if (tok.isGloss) {
                                return (
                                  <span key={tIdx} className="share-a4-gloss">
                                    {tok.char}
                                  </span>
                                );
                              }
                              const showRt = shouldShowPreviewRuby(tok, activeBookRubyMode);
                              return showRt ? (
                                <ruby
                                  key={tIdx}
                                  className={`share-a4-ruby ${
                                    tok.isBuddhistOverride ? 'is-override' : ''
                                  }`}
                                >
                                  {tok.char}
                                  <rt>{tok.pinyinMarked}</rt>
                                </ruby>
                              ) : (
                                <span key={tIdx} className="share-a4-char">
                                  {tok.char}
                                </span>
                              );
                            })}
                          </div>
                        )}
                      </div>
                    ))}
                  </div>

                  <div className="share-a4-footer">
                    <span>附：本经难字审音校核表</span>
                    <span className="share-a4-qr-stub">
                      <QrCode size={14} />
                      <span>扫码听音</span>
                    </span>
                  </div>
                </div>
              </div>
              <div className="share-stage-meta-line">
                <span>自动附扫码听音二维码与本经佛经审音校核表，括弧割註小字不注音</span>
              </div>
            </div>

            {/* Right: Clean Book Settings + 3 Direct Export Format Cards */}
            <div className="share-book-sidebar">
              <div className="share-studio-controls">
                {entry.verses.length > 1 && (
                  <div className="share-control-group">
                    <div className="share-control-label-row">
                      <span className="share-control-label">导出范围</span>
                      {bookExportScope === 'selected' && (
                        <button
                          type="button"
                          className="share-inline-link"
                          onClick={() => setShowBookVersePicker((v) => !v)}
                        >
                          {showBookVersePicker ? '收起句段' : '调整已选句段'}
                        </button>
                      )}
                    </div>
                    <div className="share-segmented cols-2" role="group" aria-label="念诵本导出范围">
                      <button
                        id="share-book-scope-full-btn"
                        type="button"
                        className={`share-seg-btn ${bookExportScope === 'full' ? 'active' : ''}`}
                        aria-pressed={bookExportScope === 'full'}
                        onClick={() => {
                          setBookExportScope('full');
                          setShowBookVersePicker(false);
                        }}
                      >
                        整部全文 ({entry.verses.length}句)
                      </button>
                      <button
                        id="share-book-scope-selected-btn"
                        type="button"
                        className={`share-seg-btn ${
                          bookExportScope === 'selected' ? 'active' : ''
                        }`}
                        aria-pressed={bookExportScope === 'selected'}
                        onClick={() => setBookExportScope('selected')}
                      >
                        仅已选 ({sortedVerseIndices.length}句)
                      </button>
                    </div>

                    {bookExportScope === 'selected' && showBookVersePicker && (
                      <div className="share-book-verse-drawer">
                        <div className="share-verse-list">
                          {visibleVersePreviewItems.map((v, idx) => {
                            const checked = selectedVerseSet.has(idx);
                            return (
                              <button
                                key={v.id}
                                type="button"
                                aria-pressed={checked}
                                className={`share-verse-row ${checked ? 'checked' : ''}`}
                                onClick={() => toggleVerse(idx)}
                              >
                                <span className="share-check-box">{checked ? '✓' : ''}</span>
                                <span className="share-verse-num">
                                  {String(v.index).padStart(2, '0')}
                                </span>
                                <span className="share-verse-preview">
                                  {v.sidSnippet && (
                                    <span className="share-verse-sid">{v.sidSnippet}</span>
                                  )}
                                  <span className="share-verse-iast">{v.subText}</span>
                                </span>
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    )}
                  </div>
                )}

                <div className="share-control-group">
                  <div className="share-control-label-row">
                    <span className="share-control-label">拼音注音方式</span>
                    <span className="share-control-meta">仁慧草堂审音体系</span>
                  </div>
                  <div className="share-segmented cols-3" role="group" aria-label="念诵本拼音注音样式">
                    {HAN_RUBY_MODE_OPTIONS.map((opt) => {
                      const active = activeBookRubyMode === opt.mode;
                      return (
                        <button
                          key={opt.mode}
                          id={`share-ruby-mode-${opt.mode}-btn`}
                          type="button"
                          className={`share-seg-btn ${active ? 'active' : ''}`}
                          aria-pressed={active}
                          onClick={() => setHanRubyMode(opt.mode)}
                          title={opt.title}
                        >
                          {opt.shortLabel}
                        </button>
                      );
                    })}
                  </div>
                  <p className="share-control-desc">{activeRubyDescription}</p>
                </div>

                {bookExportState && (
                  <div className="share-batch-progress-box" aria-live="polite">
                    <div className="share-batch-progress-head">
                      <span className="share-inline-spinner">
                        <Loader2 size={13} className="spin-icon" />
                        <span>
                          {bookExportState.kind === 'pdf'
                            ? `正在排版 A4 PDF 念诵本 (${bookExportState.pageDone} / ${bookExportState.pageTotal} 页)`
                            : bookExportState.kind === 'docx'
                              ? '正在生成 Word (.docx) 原生注音念诵本…'
                              : '正在准备高清矢量打印页面…'}
                        </span>
                      </span>
                      {bookExportState.kind === 'pdf' && (
                        <button
                          type="button"
                          className="share-mini-btn"
                          onClick={handleCancelBookExport}
                        >
                          取消
                        </button>
                      )}
                    </div>
                    {bookExportState.kind === 'pdf' && (
                      <div className="share-batch-progress-track">
                        <div
                          className="share-batch-progress-fill"
                          style={{
                            width: `${Math.round(
                              (bookExportState.pageDone / Math.max(1, bookExportState.pageTotal)) *
                                100
                            )}%`,
                          }}
                        />
                      </div>
                    )}
                  </div>
                )}

                {statusNotice && !isFullscreenOpen && studioMode === 'book' && (
                  <div className="share-status-notice" role="status" aria-live="polite">
                    {statusNotice}
                  </div>
                )}

                <div className="share-book-export-list">
                  <button
                    id="share-book-export-pdf-btn"
                    type="button"
                    className="share-format-card is-primary"
                    disabled={Boolean(bookExportState) || activeBookVerseIndices.length === 0}
                    onClick={handleExportBookPdf}
                  >
                    <span className="share-format-icon">
                      {bookExportState?.kind === 'pdf' ? (
                        <Loader2 size={18} className="spin-icon" />
                      ) : (
                        <FileDown size={18} />
                      )}
                    </span>
                    <span className="share-format-body">
                      <span className="share-format-title">导出 A4 PDF 念诵本</span>
                      <span className="share-format-desc">
                        朱丝栏经本排版 · 直接阅读或打印，附二维码与审音表
                      </span>
                    </span>
                  </button>

                  <button
                    id="share-book-export-word-btn"
                    type="button"
                    className="share-format-card is-gold"
                    disabled={Boolean(bookExportState) || activeBookVerseIndices.length === 0}
                    onClick={handleExportBookWord}
                  >
                    <span className="share-format-icon">
                      {bookExportState?.kind === 'docx' ? (
                        <Loader2 size={18} className="spin-icon" />
                      ) : (
                        <FileText size={18} />
                      )}
                    </span>
                    <span className="share-format-body">
                      <span className="share-format-title">导出 Word 念诵本 (.docx)</span>
                      <span className="share-format-desc">
                        Word / WPS 原生拼音指南 · 可自由二次编辑与排版
                      </span>
                    </span>
                  </button>

                  <button
                    id="share-book-print-vector-btn"
                    type="button"
                    className="share-format-card"
                    disabled={Boolean(bookExportState) || activeBookVerseIndices.length === 0}
                    onClick={handlePrintVectorBook}
                  >
                    <span className="share-format-icon">
                      <Printer size={18} />
                    </span>
                    <span className="share-format-body">
                      <span className="share-format-title">高清矢量打印 / 另存 PDF</span>
                      <span className="share-format-desc">
                        无损矢量引擎 · 适合超长全卷经文无限页打印
                      </span>
                    </span>
                  </button>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* Fullscreen Poster Preview Lightbox */}
      {isFullscreenOpen && renderedPoster && (
        <div
          id="share-poster-fullscreen-lightbox"
          className="share-fullscreen-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label={`全屏预览分享海报 · ${entry.titleZh}`}
          onClick={() => {
            if (!fullscreenZoomed) closeFullscreenPreview();
          }}
        >
          <div className="share-fullscreen-topbar" onClick={(e) => e.stopPropagation()}>
            <div className="share-fullscreen-meta">
              <span className="share-fullscreen-title" title={entry.titleZh}>
                {entry.titleZh}
              </span>
              <span className="share-fullscreen-sub">
                {totalPages > 1
                  ? `第 ${clampedPageIndex + 1} / ${totalPages} 张${
                      currentPageSummary?.rangeLabelZh
                        ? ` · ${currentPageSummary.rangeLabelZh}`
                        : ''
                    }`
                  : posterPlan
                    ? `${posterPlan.canvasWidth} × ${posterPlan.canvasHeight} px`
                    : '高清分享海报'}
              </span>
            </div>

            <div className="share-fullscreen-top-actions">
              <button
                id="share-fullscreen-zoom-btn"
                type="button"
                className="share-fullscreen-pill-btn"
                onClick={() => setFullscreenZoomed((z) => !z)}
                aria-pressed={fullscreenZoomed}
                title={fullscreenZoomed ? '还原适应全屏' : '放大查看原图细节'}
              >
                {fullscreenZoomed ? <ZoomOut size={15} /> : <ZoomIn size={15} />}
                <span>{fullscreenZoomed ? '适应全屏' : '放大细节'}</span>
              </button>

              <button
                id="share-fullscreen-close-btn"
                type="button"
                className="share-fullscreen-pill-btn close"
                onClick={closeFullscreenPreview}
                aria-label="关闭全屏预览"
                title="关闭全屏预览 (Esc)"
              >
                <X size={16} />
                <span>关闭</span>
              </button>
            </div>
          </div>

          {fullscreenAlbumSaveGuide && (
            <div
              id="share-fullscreen-album-guide"
              className="share-fullscreen-album-guide"
              onClick={(e) => e.stopPropagation()}
              role="status"
            >
              <ImageDown size={15} />
              <span>
                请<strong>长按下方高清海报图片</strong>，在系统菜单中选择「存储到“照片”」或「保存图片」即可直接存入手机相册
              </span>
            </div>
          )}

          <div
            className={`share-fullscreen-stage ${fullscreenZoomed ? 'is-zoomed' : ''}`}
            onTouchStart={handleFullscreenTouchStart}
            onTouchEnd={handleFullscreenTouchEnd}
          >
            {totalPages > 1 && !fullscreenZoomed && (
              <button
                id="share-fullscreen-prev-btn"
                type="button"
                className="share-fullscreen-nav-btn prev"
                disabled={clampedPageIndex <= 0}
                onClick={(e) => {
                  e.stopPropagation();
                  goToPrevPage();
                }}
                aria-label="上一张海报"
                title="上一张 (←)"
              >
                <ChevronLeft size={24} />
              </button>
            )}

            <div
              className={`share-fullscreen-img-wrap ${fullscreenZoomed ? 'is-zoomed' : ''}`}
              onClick={(e) => e.stopPropagation()}
            >
              <img
                id="share-fullscreen-img"
                src={renderedPoster.dataUrl}
                alt={`${entry.titleZh} 高清全屏分享海报 第 ${clampedPageIndex + 1} / ${totalPages} 张`}
                className={`share-fullscreen-img ${fullscreenZoomed ? 'is-zoomed' : ''}`}
                onDoubleClick={() => setFullscreenZoomed((z) => !z)}
                title="双击可切换放大 / 适应全屏"
              />
              {isBusy && (
                <div className="share-poster-updating-pill" aria-live="polite">
                  <Loader2 size={13} className="spin-icon" />
                  <span>渲染中…</span>
                </div>
              )}
            </div>

            {totalPages > 1 && !fullscreenZoomed && (
              <button
                id="share-fullscreen-next-btn"
                type="button"
                className="share-fullscreen-nav-btn next"
                disabled={clampedPageIndex >= totalPages - 1}
                onClick={(e) => {
                  e.stopPropagation();
                  goToNextPage();
                }}
                aria-label="下一张海报"
                title="下一张 (→)"
              >
                <ChevronRight size={24} />
              </button>
            )}
          </div>

          {statusNotice && (
            <div
              className="share-fullscreen-toast"
              onClick={(e) => e.stopPropagation()}
              role="status"
              aria-live="polite"
            >
              {statusNotice}
            </div>
          )}

          <div className="share-fullscreen-bottombar" onClick={(e) => e.stopPropagation()}>
            {totalPages > 1 && (
              <div className="share-fullscreen-pager">
                <button
                  type="button"
                  className="share-fullscreen-pill-btn"
                  disabled={clampedPageIndex <= 0}
                  onClick={goToPrevPage}
                >
                  <ChevronLeft size={15} />
                  <span>上一张</span>
                </button>
                <span className="share-fullscreen-page-count">
                  {clampedPageIndex + 1} / {totalPages}
                </span>
                <button
                  type="button"
                  className="share-fullscreen-pill-btn"
                  disabled={clampedPageIndex >= totalPages - 1}
                  onClick={goToNextPage}
                >
                  <span>下一张</span>
                  <ChevronRight size={15} />
                </button>
              </div>
            )}

            <div className="share-fullscreen-actions">
              {showMobileAlbumUi && (
                <button
                  id="share-fullscreen-save-album-btn"
                  type="button"
                  className="share-fullscreen-pill-btn primary"
                  disabled={isBusy || Boolean(batchProgress)}
                  onClick={handleSaveCurrentToAlbum}
                >
                  <ImageDown size={15} />
                  <span>保存到相册</span>
                </button>
              )}

              <button
                id="share-fullscreen-download-btn"
                type="button"
                className={`share-fullscreen-pill-btn ${showMobileAlbumUi ? '' : 'primary'}`}
                disabled={isBusy || Boolean(batchProgress)}
                onClick={handleDownloadButtonClick}
              >
                <Download size={15} />
                <span>{showMobileAlbumUi ? '更多保存' : '下载高清 PNG'}</span>
              </button>

              {canNativeShare && (
                <button
                  id="share-fullscreen-share-btn"
                  type="button"
                  className="share-fullscreen-pill-btn"
                  disabled={isBusy || Boolean(batchProgress)}
                  onClick={handleNativeShare}
                >
                  <Share2 size={15} />
                  <span>分享</span>
                </button>
              )}

              {!showMobileAlbumUi && (
                <button
                  id="share-fullscreen-copy-btn"
                  type="button"
                  className="share-fullscreen-pill-btn"
                  disabled={isBusy || Boolean(batchProgress)}
                  onClick={handleCopyImage}
                >
                  {copiedAction === 'image' ? <Check size={15} /> : <Copy size={15} />}
                  <span>{copiedAction === 'image' ? '已复制' : '复制图片'}</span>
                </button>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Mobile Download Options Action Sheet (Direct Save to Photo Album vs PNG / Batch / ZIP) */}
      {showMobileDownloadSheet && renderedPoster && (
        <div
          id="share-mobile-download-sheet"
          className="share-download-sheet-backdrop"
          data-theme={theme}
          role="dialog"
          aria-modal="true"
          aria-label="选择移动端下载或保存到相册方式"
          onClick={() => setShowMobileDownloadSheet(false)}
        >
          <div className="share-download-sheet-card" onClick={(e) => e.stopPropagation()}>
            <div className="share-download-sheet-handle" aria-hidden="true" />
            <div className="share-download-sheet-header">
              <div className="share-download-sheet-title">
                <Download size={16} color="var(--accent-vermilion)" />
                <span>选择保存方式</span>
              </div>
              <button
                id="share-download-sheet-close-btn"
                type="button"
                className="share-download-sheet-close"
                onClick={() => setShowMobileDownloadSheet(false)}
                aria-label="关闭保存选项"
              >
                <X size={16} />
              </button>
            </div>

            <div className="share-download-sheet-options">
              <button
                id="share-download-opt-album"
                type="button"
                className="share-download-option-btn recommended"
                disabled={isBusy || Boolean(batchProgress)}
                onClick={handleSaveCurrentToAlbum}
              >
                <span className="share-download-option-icon recommended">
                  <ImageDown size={18} />
                </span>
                <span className="share-download-option-body">
                  <span className="share-download-option-label-row">
                    <span className="share-download-option-label">
                      {totalPages > 1
                        ? `保存第 ${clampedPageIndex + 1} 张到手机相册`
                        : '直接保存到手机相册'}
                    </span>
                    <span className="share-download-option-badge">推荐</span>
                  </span>
                  <span className="share-download-option-desc">
                    {getAlbumSaveOptionSubtitleZh(mobileEnv, 1)}
                  </span>
                </span>
              </button>

              {totalPages > 1 && (
                <button
                  id="share-download-opt-album-all"
                  type="button"
                  className="share-download-option-btn"
                  disabled={isBusy || Boolean(batchProgress)}
                  onClick={handleSaveAllToAlbum}
                >
                  <span className="share-download-option-icon">
                    <Images size={18} />
                  </span>
                  <span className="share-download-option-body">
                    <span className="share-download-option-label">
                      {albumBatchRange.isSlicedForIos
                        ? `批量保存本组 ${albumBatchRange.count} 张到相册（第 ${albumBatchRange.start + 1}–${albumBatchRange.end} 张）`
                        : `批量保存全部 ${totalPages} 张到相册`}
                    </span>
                    <span className="share-download-option-desc">
                      {getAlbumSaveOptionSubtitleZh(mobileEnv, albumBatchRange.count)}
                    </span>
                  </span>
                </button>
              )}

              <button
                id="share-download-opt-png"
                type="button"
                className="share-download-option-btn"
                disabled={isBusy || Boolean(batchProgress)}
                onClick={handleDownloadCurrentPng}
              >
                <span className="share-download-option-icon">
                  <Download size={18} />
                </span>
                <span className="share-download-option-body">
                  <span className="share-download-option-label">
                    {totalPages > 1
                      ? `下载第 ${clampedPageIndex + 1} 张高清 PNG 文件`
                      : '下载高清 PNG 文件'}
                  </span>
                  <span className="share-download-option-desc">
                    保存原始高清图片至手机「文件 / 下载」目录
                  </span>
                </span>
              </button>

              {totalPages > 1 && (
                <button
                  id="share-download-opt-zip"
                  type="button"
                  className="share-download-option-btn"
                  disabled={!posterPlan || isPlanning || Boolean(batchProgress)}
                  onClick={handleDownloadAllZip}
                >
                  <span className="share-download-option-icon">
                    <Package size={18} />
                  </span>
                  <span className="share-download-option-body">
                    <span className="share-download-option-label">
                      打包下载全部 {totalPages} 张 (ZIP)
                    </span>
                    <span className="share-download-option-desc">
                      无损打包为单个压缩文件，方便归档或传至电脑
                    </span>
                  </span>
                </button>
              )}

              <button
                id="share-download-opt-longpress"
                type="button"
                className="share-download-option-btn"
                disabled={isBusy}
                onClick={() => openFullscreenPreview(true)}
              >
                <span className="share-download-option-icon">
                  <Maximize2 size={18} />
                </span>
                <span className="share-download-option-body">
                  <span className="share-download-option-label">全屏原图长按保存到相册</span>
                  <span className="share-download-option-desc">
                    适配微信等内置浏览器，长按高清原图即可存储到照片
                  </span>
                </span>
              </button>
            </div>

            <button
              type="button"
              className="share-btn share-btn-secondary share-download-sheet-cancel"
              onClick={() => setShowMobileDownloadSheet(false)}
            >
              取消
            </button>
          </div>
        </div>
      )}
    </>
  );
};

export const DharaniShareModal: React.FC<DharaniShareModalProps> = React.memo(
  DharaniShareModalInner,
  (prev, next) =>
    prev.entry === next.entry &&
    prev.scriptConfig === next.scriptConfig &&
    prev.initialVerseIndex === next.initialVerseIndex &&
    prev.theme === next.theme &&
    prev.onClose === next.onClose &&
    prev.playbackState.voice === next.playbackState.voice &&
    prev.playbackState.mode === next.playbackState.mode
);
