import React, { useState, useEffect, useMemo, useRef, useCallback } from 'react';
import {
  X,
  Share2,
  Download,
  Copy,
  Check,
  QrCode,
  Smartphone,
  Sparkles,
  Grid,
  AlignLeft,
  Rows3,
  Link2,
  Loader2,
  ChevronLeft,
  ChevronRight,
  ChevronDown,
  Layers,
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
  ensureUnihanPinyinLoaded,
  isUnihanPinyinLoaded,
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
  { key: 'showPhoneticIastBracket', label: '拼读附 (IAST)' },
  { key: 'showIast', label: '梵文 IAST' },
  { key: 'showDevanagari', label: '天城梵文' },
  { key: 'showClassicalZh', label: '古汉语音译', zhOnlyLabel: '佛经原文' },
  { key: 'showMeaningZh', label: '汉文意译' },
  { key: 'showMeaningEn', label: 'English 意译' },
  { key: 'showIpa', label: 'IPA 国际音标' },
  { key: 'showBijaSeal', label: '本尊种子字印' },
  { key: 'showHeaderMeta', label: '经号与本尊标签', zhOnlyLabel: '经号与出处标签' },
];

const HAN_RUBY_MODE_OPTIONS: ReadonlyArray<{
  mode: ChantingBookRubyMode;
  label: string;
  shortLabel: string;
  title: string;
}> = [
  {
    mode: 'all',
    label: '全字注音（仁慧草堂）',
    shortLabel: '全字注音',
    title: '逐字标注仁慧草堂佛经标准拼音，唐密咒音与多音字朱砂醒目校注，割註保持小字不注音',
  },
  {
    mode: 'overrides',
    label: '仅标难字审音',
    shortLabel: '难字审音',
    title: '仅标注佛经专读多音字（如南無 nā mó、般若 bō rě、白佛言 bó）与生僻字',
  },
  {
    mode: 'off',
    label: '纯原文不注音',
    shortLabel: '纯原文',
    title: '不显示拼音注音，仅保留古籍原文与小字割註标注',
  },
];

const MAX_CACHED_PAGES = 10;
const INITIAL_VERSE_PICKER_LIMIT = 80;
const INITIAL_BLOCK_PICKER_LIMIT = 120;
const MAX_MULTI_NATIVE_SHARE_FILES = 9;

function yieldToMainThread(): Promise<void> {
  return new Promise((resolve) => window.setTimeout(resolve, 0));
}

const DharaniShareModalInner: React.FC<DharaniShareModalProps> = ({
  entry,
  scriptConfig,
  playbackState,
  initialVerseIndex = null,
  theme: _theme,
  onClose,
}) => {
  const [mobilePane, setMobilePane] = useState<'controls' | 'preview'>('preview');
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
  // (compact interlinear layout fits dozens of clauses cleanly per phone page).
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

  // Only transliterate visible picker rows on demand (avoids 1,479× eager iastToSiddham on modal open!)
  const visibleVersePreviewItems = useMemo(
    () =>
      entry.verses.slice(0, verseRenderLimit).map((v) => {
        const previewSid = v.siddhamOriginal?.trim() || iastToSiddham(v.iast);
        return {
          id: v.id,
          index: v.index,
          sidSnippet: Array.from(previewSid).slice(0, 8).join(''),
          subText: v.iast || v.classicalTranslitZh,
        };
      }),
    [entry, verseRenderLimit]
  );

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
  const [showBlockPicker, setShowBlockPicker] = useState<boolean>(true);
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

  // Hydrate full 44,692-char Unihan table whenever Classical Chinese Ruby is active
  useEffect(() => {
    if (unihanReady) return;
    if (!isStrictChineseOnly && !layers.showClassicalZh && (!layers.hanRubyMode || layers.hanRubyMode === 'off')) {
      return;
    }
    let alive = true;
    void ensureUnihanPinyinLoaded().then(() => {
      if (alive && isMountedRef.current) setUnihanReady(true);
    });
    return () => {
      alive = false;
    };
  }, [unihanReady, isStrictChineseOnly, layers.showClassicalZh, layers.hanRubyMode]);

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
  // Left/Right arrows switch pages in both modal and fullscreen preview.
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
      if (isTyping || totalPages <= 1) return;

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
    setLayers((prev) => ({ ...prev, hanRubyMode: mode }));
    setCurrentPageIndex(0);
  };

  const applyLayerPreset = (preset: 'core3' | 'siddham-only' | 'chanting' | 'sync-reader') => {
    if (preset === 'core3') {
      setLayers((p) => ({
        ...buildDefaultPosterLayers(false),
        showRainbowLineGuide: p.showRainbowLineGuide,
      }));
    } else if (preset === 'siddham-only') {
      setLayers((p) => ({
        ...p,
        showSiddham: true,
        showModernPhoneticZh: false,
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

    // In-app browsers or iOS without file-share capability require long-pressing individual
    // fullscreen images to save to Photos; jump directly to fullscreen guide mode.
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

    // When multi-page set is compact (<= 9 images, e.g. WeChat Moments / Xiaohongshu),
    // try native multi-image share first so users can share/save the entire carousel in one tap.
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
        // Fall through to single-page share / download below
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
    }
  };

  const activeBookRubyMode: ChantingBookRubyMode = layers.hanRubyMode ?? (isStrictChineseOnly ? 'all' : 'off');
  const activeBookVerseIndices = useMemo(
    () =>
      bookExportScope === 'full'
        ? Array.from({ length: entry.verses.length }, (_, i) => i)
        : sortedVerseIndices,
    [bookExportScope, entry.verses.length, sortedVerseIndices]
  );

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
      rubyMode: isStrictChineseOnly ? activeBookRubyMode : (layers.hanRubyMode ?? 'all'),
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
          `已导出 Word 念诵本（${result.fileName}，Word/WPS 原生拼音注音${auditHint}）`,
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
        onProgress: (donePages, totalPages) => {
          if (isMountedRef.current && !abortCtrl.signal.aborted) {
            setBookExportState({
              kind: 'pdf',
              pageDone: donePages,
              pageTotal: Math.max(1, totalPages),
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
          ? '（部帙宏大已截取前 120 页；如需全卷无限页矢量版，请点「矢量打印 / 另存 PDF」）'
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
      showStatusNotice('已打开高清 A4 矢量念诵本打印窗口（可选择「另存为 PDF」保存无损矢量文件）', 5000);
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
    () => allBlocks.slice(0, blockRenderLimit),
    [allBlocks, blockRenderLimit]
  );

  const isBusy = isPlanning || isRenderingPage;

  return (
    <>
    <div
      className="modal-backdrop"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-label={`生成手机分享海报 · ${entry.titleZh}`}
    >
      <div className="modal-card share-modal-card" onClick={(e) => e.stopPropagation()}>
        <div className="modal-header share-modal-header">
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', minWidth: 0, flex: 1 }}>
            <QrCode size={20} color="var(--accent-vermilion)" style={{ flexShrink: 0 }} />
            <h3
              className="share-modal-title"
              style={{
                fontSize: '1.02rem',
                fontWeight: 700,
                overflow: 'hidden',
                textOverflow: 'ellipsis',
                whiteSpace: 'nowrap',
              }}
            >
              分享海报与注音念诵本（PDF / Word · 扫码听音）· {entry.titleZh}
            </h3>
          </div>
          <button
            id="close-share-modal-btn"
            type="button"
            className="btn-scholarly"
            style={{ flexShrink: 0 }}
            onClick={onClose}
          >
            <X size={16} />
            <span>关闭</span>
          </button>
        </div>

        {/* Mobile Segmented View Switcher */}
        <div className="share-mobile-tab-bar">
          <button
            type="button"
            className={`share-mobile-tab-btn ${mobilePane === 'preview' ? 'active' : ''}`}
            onClick={() => setMobilePane('preview')}
          >
            <Smartphone size={14} />
            <span>
              海报预览{totalPages > 1 ? ` (${clampedPageIndex + 1}/${totalPages}张)` : '与分享'}
            </span>
          </button>
          <button
            type="button"
            className={`share-mobile-tab-btn ${mobilePane === 'controls' ? 'active' : ''}`}
            onClick={() => setMobilePane('controls')}
          >
            <Sparkles size={14} />
            <span>内容与句段设置</span>
          </button>
        </div>

        <div className="share-modal-grid">
          {/* Left Controls Column */}
          <div
            className={`share-controls-pane ${
              mobilePane === 'preview' ? 'is-hidden-mobile' : ''
            }`}
          >
            {/* 1. Mobile Aspect Ratio, Theme & Block Layout */}
            <div className="share-section-box">
              <div className="share-section-head">
                <span className="share-section-title">
                  <Smartphone size={15} color="var(--accent-vermilion)" />
                  <span>1. 手机图片比例、配色与版式</span>
                </span>
                <span className="share-section-hint">超长自动分页 · 固定手机比例免滚动</span>
              </div>

              <div className="share-option-pills">
                <button
                  type="button"
                  className={`script-toggle-chip ${ratio === '9:16' ? 'active' : ''}`}
                  onClick={() => {
                    setRatio('9:16');
                    setCurrentPageIndex(0);
                  }}
                >
                  9:16 标准手机竖屏 (1080×1920)
                </button>
                <button
                  type="button"
                  className={`script-toggle-chip ${ratio === '3:4' ? 'active' : ''}`}
                  onClick={() => {
                    setRatio('3:4');
                    setCurrentPageIndex(0);
                  }}
                >
                  3:4 社交图文比例 (1080×1440)
                </button>
              </div>

              <div
                style={{
                  display: 'flex',
                  flexWrap: 'wrap',
                  gap: '0.6rem',
                  justifyContent: 'space-between',
                }}
              >
                <div className="share-option-pills">
                  <button
                    type="button"
                    className={`preset-mode-pill ${posterTheme === 'xuan-light' ? 'active' : ''}`}
                    onClick={() => setPosterTheme('xuan-light')}
                  >
                    宣纸朱印（浅色）
                  </button>
                  <button
                    type="button"
                    className={`preset-mode-pill ${posterTheme === 'sutra-dark' ? 'active' : ''}`}
                    onClick={() => setPosterTheme('sutra-dark')}
                  >
                    紫金写经（深色）
                  </button>
                  <button
                    id="share-toggle-rainbow-lines-btn"
                    type="button"
                    className={`preset-mode-pill share-rainbow-toggle-pill ${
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
                    <span className="rainbow-swatch-icon" aria-hidden="true" />
                    <span>彩虹防串行：{layers.showRainbowLineGuide !== false ? '开' : '关'}</span>
                  </button>
                </div>

                <div className="share-option-pills">
                  <button
                    id="share-layout-compact-btn"
                    type="button"
                    className={`preset-mode-pill ${
                      effectiveLayoutStyle === 'compact-interlinear' ? 'active' : ''
                    }`}
                    onClick={() => {
                      setLayoutStyle('compact-interlinear');
                      setCurrentPageIndex(0);
                    }}
                    title="仿经折紧凑对音排版：悉昙、IAST、梵音拼读横向逐词对齐排布，单页容纳数十句最省页数"
                  >
                    <Rows3 size={13} />
                    <span>紧凑对音排版</span>
                  </button>
                  <button
                    id="share-layout-verse-rows-btn"
                    type="button"
                    className={`preset-mode-pill ${
                      effectiveLayoutStyle === 'verse-rows' ? 'active' : ''
                    }`}
                    onClick={() => {
                      setLayoutStyle('verse-rows');
                      setCurrentPageIndex(0);
                    }}
                    title="按句纵向排列所选文种与注音层，超长自动分多张标准手机图"
                  >
                    <AlignLeft size={13} />
                    <span>逐句对照排版</span>
                  </button>
                  <button
                    id="share-layout-siddham-blocks-btn"
                    type="button"
                    className={`preset-mode-pill ${
                      effectiveLayoutStyle === 'siddham-blocks' ? 'active' : ''
                    }`}
                    disabled={allBlocks.length === 0}
                    onClick={() => {
                      setLayoutStyle('siddham-blocks');
                      setCurrentPageIndex(0);
                    }}
                    title={
                      allBlocks.length === 0
                        ? '当前条目无悉昙字块，已自动使用逐句排版'
                        : '将每一块勾选的悉昙字与拼读/IAST 排成方格字帖，超长自动分页'
                    }
                  >
                    <Grid size={13} />
                    <span>悉昙字块方格帖</span>
                  </button>
                </div>
              </div>
            </div>

            {/* 2. Arbitrary Script & Phonetic Layer Combination */}
            <div className="share-section-box">
              <div className="share-section-head">
                <span className="share-section-title">
                  <Sparkles size={15} color="var(--accent-gold)" />
                  <span>2. 自由组合图片显示内容（可任意多选）</span>
                </span>
                <div className="share-option-pills">
                  {!isStrictChineseOnly && (
                    <>
                      <button
                        type="button"
                        className="btn-scholarly"
                        style={{ padding: '0.2rem 0.5rem', fontSize: '0.71rem' }}
                        onClick={() => applyLayerPreset('core3')}
                      >
                        悉昙+IAST+拼读
                      </button>
                      <button
                        type="button"
                        className="btn-scholarly"
                        style={{ padding: '0.2rem 0.5rem', fontSize: '0.71rem' }}
                        onClick={() => applyLayerPreset('siddham-only')}
                      >
                        仅悉昙字
                      </button>
                      <button
                        type="button"
                        className="btn-scholarly"
                        style={{ padding: '0.2rem 0.5rem', fontSize: '0.71rem' }}
                        onClick={() => applyLayerPreset('chanting')}
                      >
                        助读全套
                      </button>
                    </>
                  )}
                  <button
                    type="button"
                    className="btn-scholarly"
                    style={{ padding: '0.2rem 0.5rem', fontSize: '0.71rem' }}
                    onClick={() => applyLayerPreset('sync-reader')}
                  >
                    同步阅读页
                  </button>
                </div>
              </div>

              <div className="share-layer-grid">
                {(isStrictChineseOnly
                  ? LAYER_OPTIONS.filter(
                      (o) => o.key === 'showClassicalZh' || o.key === 'showHeaderMeta'
                    )
                  : LAYER_OPTIONS
                ).map((item) => {
                  const isOn = Boolean(layers[item.key]);
                  const label = isStrictChineseOnly && item.zhOnlyLabel ? item.zhOnlyLabel : item.label;
                  return (
                    <button
                      key={item.key}
                      type="button"
                      aria-pressed={isOn}
                      className={`share-layer-check ${isOn ? 'checked' : ''}`}
                      onClick={() => toggleLayer(item.key)}
                    >
                      <span className="share-check-box">{isOn ? '✓' : ''}</span>
                      <span>{label}</span>
                    </button>
                  );
                })}
              </div>

              {(isStrictChineseOnly || layers.showClassicalZh) && (
                <div className="share-ruby-mode-box" role="group" aria-label="仁慧草堂佛经注音模式">
                  <div className="share-ruby-mode-head">
                    <span className="share-ruby-mode-label">
                      <BookOpen size={13} color="var(--accent-vermilion)" />
                      <span>古汉字注音方式（仁慧草堂审音体系）</span>
                    </span>
                    <span className="share-section-hint">同步作用于海报与 PDF / Word 念诵本</span>
                  </div>
                  <div className="share-option-pills">
                    {HAN_RUBY_MODE_OPTIONS.map((opt) => {
                      const active = activeBookRubyMode === opt.mode;
                      return (
                        <button
                          key={opt.mode}
                          id={`share-ruby-mode-${opt.mode}-btn`}
                          type="button"
                          aria-pressed={active}
                          className={`preset-mode-pill ${active ? 'active' : ''}`}
                          onClick={() => setHanRubyMode(opt.mode)}
                          title={opt.title}
                        >
                          {opt.label}
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>

            {/* 3. Verse Selection */}
            <div className="share-section-box">
              <div className="share-section-head">
                <span className="share-section-title">
                  <span>
                    3. 选择句段（已选 {sortedVerseIndices.length} / {entry.verses.length} 句）
                  </span>
                </span>
                <div className="share-option-pills">
                  <button
                    type="button"
                    className="btn-scholarly"
                    style={{ padding: '0.2rem 0.5rem', fontSize: '0.71rem' }}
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
                      className="btn-scholarly"
                      style={{ padding: '0.2rem 0.5rem', fontSize: '0.71rem' }}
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
                    className="btn-scholarly gold"
                    style={{ padding: '0.2rem 0.5rem', fontSize: '0.71rem' }}
                    onClick={() => {
                      setSelectedVerseSet(
                        new Set(Array.from({ length: entry.verses.length }, (_, i) => i))
                      );
                      setCustomBlockSet(null);
                      setCurrentPageIndex(0);
                    }}
                  >
                    全选 ({entry.verses.length}句)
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
                        第{String(v.index).padStart(2, '0')}句
                      </span>
                      <span className="share-verse-preview">
                        <span className="share-verse-sid">{v.sidSnippet}</span>
                        <span className="share-verse-iast">{v.subText}</span>
                      </span>
                    </button>
                  );
                })}
                {entry.verses.length > verseRenderLimit && (
                  <div className="share-block-more-bar">
                    <span className="share-section-hint">
                      当前显示前 {verseRenderLimit} / {entry.verses.length} 句（全量已参与分页）
                    </span>
                    <div className="share-option-pills">
                      <button
                        type="button"
                        className="btn-scholarly"
                        style={{ padding: '0.18rem 0.52rem', fontSize: '0.71rem' }}
                        onClick={() =>
                          setVerseRenderLimit((n) => Math.min(entry.verses.length, n + 100))
                        }
                      >
                        展开更多 (+100)
                      </button>
                      <button
                        type="button"
                        className="btn-scholarly"
                        style={{ padding: '0.18rem 0.52rem', fontSize: '0.71rem' }}
                        onClick={() => setVerseRenderLimit(entry.verses.length)}
                      >
                        全部显示
                      </button>
                    </div>
                  </div>
                )}
              </div>
            </div>

            {/* 4. Granular Per-Block Siddham Selector */}
            {allBlocks.length > 0 && (
              <div className="share-section-box">
                <div className="share-section-head">
                  <span className="share-section-title">
                    <span>
                      4. 逐块点选悉昙字块（已选 {activeBlockCount} / {allBlocks.length} 块）
                    </span>
                  </span>
                  <div className="share-option-pills">
                    <button
                      type="button"
                      className="btn-scholarly"
                      style={{ padding: '0.2rem 0.5rem', fontSize: '0.71rem' }}
                      onClick={() => setCustomBlockSet(null)}
                    >
                      全选字块
                    </button>
                    <button
                      type="button"
                      className="btn-scholarly"
                      style={{ padding: '0.2rem 0.5rem', fontSize: '0.71rem' }}
                      onClick={() =>
                        allBlocks[0] && setCustomBlockSet(new Set([allBlocks[0].id]))
                      }
                    >
                      仅留首块
                    </button>
                    <button
                      type="button"
                      className="btn-scholarly"
                      style={{ padding: '0.2rem 0.5rem', fontSize: '0.71rem' }}
                      onClick={() => setShowBlockPicker((v) => !v)}
                    >
                      {showBlockPicker ? '收起字块面板' : '展开逐块选择'}
                    </button>
                  </div>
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
                            className={`share-siddham-chip ${isSelected ? 'checked' : ''}`}
                            onClick={() => toggleSingleBlock(blk.id)}
                            title={`点击勾选或取消该字块：${blk.iast}`}
                          >
                            <span className="share-check-box">{isSelected ? '✓' : ''}</span>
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
                          为保持流畅，当前展示前 {blockRenderLimit} / {allBlocks.length} 块（全量均会参与海报分页）
                        </span>
                        <div className="share-option-pills">
                          <button
                            type="button"
                            className="btn-scholarly"
                            style={{ padding: '0.18rem 0.52rem', fontSize: '0.71rem' }}
                            onClick={() =>
                              setBlockRenderLimit((n) => Math.min(allBlocks.length, n + 120))
                            }
                          >
                            展开更多 (+120)
                          </button>
                          <button
                            type="button"
                            className="btn-scholarly"
                            style={{ padding: '0.18rem 0.52rem', fontSize: '0.71rem' }}
                            onClick={() => setBlockRenderLimit(allBlocks.length)}
                          >
                            全部显示
                          </button>
                        </div>
                      </div>
                    )}
                  </>
                )}
              </div>
            )}

            {/* 5. QR Target URL & Audio Auto-Play Configuration */}
            <div className="share-section-box">
              <div className="share-section-head">
                <span className="share-section-title">
                  <Link2 size={15} color="var(--accent-lapis)" />
                  <span>5. 右下角二维码、官网与音频聆听设置</span>
                </span>
                <button
                  type="button"
                  className={`script-toggle-chip ${autoListenOnScan ? 'active' : ''}`}
                  onClick={() => setAutoListenOnScan((v) => !v)}
                >
                  {autoListenOnScan ? '✓ 扫码直达音频播放' : '仅打开经文页面'}
                </button>
              </div>

              <div className="share-url-input-row">
                <input
                  type="url"
                  className="text-input"
                  value={baseUrlInput}
                  onChange={(e) => setBaseUrlInput(e.target.value)}
                  placeholder="输入线上网站根地址（默认自动读取当前网址）"
                  aria-label="二维码跳转网站根域名"
                />
                <button
                  type="button"
                  className="btn-scholarly"
                  onClick={handleCopyLink}
                  title="复制二维码完整音频直达链接"
                >
                  {copiedAction === 'link' ? <Check size={14} /> : <Copy size={14} />}
                  <span>{copiedAction === 'link' ? '已复制链接' : '复制链接'}</span>
                </button>
              </div>
              <div className="share-section-hint" style={{ wordBreak: 'break-all' }}>
                底部角落小二维码配官网 {OFFICIAL_WEBSITE_URL} 与小字说明，不影响正文阅读 · 扫码直达：{currentPageSummary?.qrUrl || qrUrl}
              </div>
              {qrFitInfo.isLocalDraftTooLongForQr && (
                <div
                  role="note"
                  style={{
                    marginTop: '0.4rem',
                    padding: '0.45rem 0.65rem',
                    borderRadius: '6px',
                    background: 'var(--accent-gold-soft)',
                    border: '1px solid var(--accent-gold-border)',
                    color: 'var(--text-secondary)',
                    fontSize: '0.75rem',
                    lineHeight: 1.5,
                  }}
                >
                  提示：当前自订草稿文本较长，超出单码可内嵌的二维码容量上限；海报二维码已自动保持官网直达码以避免扫码失败。如需他人扫码直接朗读整段，请先精简所选句段，或导出分享音频/六体对照谱。
                </div>
              )}
            </div>
          </div>

          {/* Right Live Mobile Poster Preview & Multi-Image Switcher */}
          <div
            className={`share-preview-pane ${
              mobilePane === 'controls' ? 'is-hidden-mobile' : ''
            }`}
          >
            <div className="share-preview-header">
              <div className="share-preview-title">
                实时手机海报预览{' '}
                {posterPlan ? `(${posterPlan.canvasWidth} × ${posterPlan.canvasHeight} px)` : ''}
              </div>
              <div className="share-preview-subtitle">
                {totalPages > 1
                  ? `已自动拆分为 ${totalPages} 张标准手机图 · 点击图片全屏放大预览 / 左右滑动切页`
                  : '点击图片可全屏放大预览 · 刚好手机比例免滚动'}
              </div>
            </div>

            {/* Zero-Scroll Exact-Ratio Phone Preview Stage */}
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
                      <span>正在智能分页并渲染高清手机图...</span>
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
                          <span>切换渲染中…</span>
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

            {/* Multi-Image Switcher Bar (Zero Scroll — Tap/Swipe/Jump Between Exact-Ratio Pages) */}
            {posterPlan && totalPages > 1 && currentPageSummary && (
              <div className="share-pager-card" aria-label="多张海报切换导航">
                <div className="share-pager-meta">
                  <span className="share-pager-badge">
                    <Layers size={12} />
                    <span>
                      第 {clampedPageIndex + 1} / {totalPages} 张
                    </span>
                  </span>
                  <span className="share-pager-range">{currentPageSummary.rangeLabelZh}</span>
                </div>

                <div className="share-pager-controls">
                  <button
                    id="share-poster-prev-btn"
                    type="button"
                    className="share-pager-step-btn"
                    disabled={clampedPageIndex <= 0}
                    onClick={goToPrevPage}
                  >
                    <ChevronLeft size={14} />
                    <span>上一张</span>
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
                    className="share-pager-step-btn"
                    disabled={clampedPageIndex >= totalPages - 1}
                    onClick={goToNextPage}
                  >
                    <span>下一张</span>
                    <ChevronRight size={14} />
                  </button>
                </div>
              </div>
            )}

            {/* Batch Export Progress Bar */}
            {batchProgress && (
              <div className="share-batch-progress-box" aria-live="polite">
                <div className="share-batch-progress-head">
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: '0.35rem' }}>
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
                    className="btn-scholarly"
                    style={{ padding: '0.14rem 0.44rem', fontSize: '0.68rem' }}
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

            {/* Status / Save Feedback Banner */}
            {statusNotice && !isFullscreenOpen && (
              <div className="share-status-notice" role="status" aria-live="polite">
                {statusNotice}
              </div>
            )}

            {/* Export & Share Action Buttons */}
            <div className="share-preview-actions">
              {showMobileAlbumUi && (
                <button
                  id="share-poster-save-album-btn"
                  type="button"
                  className="btn-scholarly primary"
                  style={{ width: '100%', padding: '0.56rem 0.9rem', fontSize: '0.84rem' }}
                  disabled={!renderedPoster || isBusy || Boolean(batchProgress)}
                  onClick={handleSaveCurrentToAlbum}
                >
                  <ImageDown size={15} />
                  <span>
                    {totalPages > 1
                      ? `直接保存第 ${clampedPageIndex + 1} 张到手机相册`
                      : '直接保存到手机相册'}
                  </span>
                </button>
              )}

              {canNativeShare && (
                <button
                  id="share-poster-native-btn"
                  type="button"
                  className={`btn-scholarly ${showMobileAlbumUi ? 'gold' : 'primary'}`}
                  style={{ width: '100%', padding: '0.56rem 0.9rem', fontSize: '0.84rem' }}
                  disabled={!renderedPoster || isBusy || Boolean(batchProgress)}
                  onClick={handleNativeShare}
                >
                  <Share2 size={15} />
                  <span>
                    {totalPages > 1 && totalPages <= MAX_MULTI_NATIVE_SHARE_FILES
                      ? `一键分享全部 ${totalPages} 张标准手机图`
                      : totalPages > 1
                        ? `一键分享当前图（第 ${clampedPageIndex + 1}/${totalPages} 张）`
                        : '一键调用手机/系统分享图片'}
                  </span>
                </button>
              )}

              <div className="share-action-row">
                <button
                  id="share-poster-download-btn"
                  type="button"
                  className={`btn-scholarly ${
                    showMobileAlbumUi || canNativeShare ? 'gold' : 'primary'
                  }`}
                  style={{ padding: '0.5rem 0.65rem', fontSize: '0.79rem' }}
                  disabled={!renderedPoster || isBusy || Boolean(batchProgress)}
                  onClick={handleDownloadButtonClick}
                  aria-haspopup={showMobileAlbumUi ? 'dialog' : undefined}
                >
                  <Download size={14} />
                  <span>
                    {showMobileAlbumUi
                      ? totalPages > 1
                        ? `下载选项 (第${clampedPageIndex + 1}张)`
                        : '下载选项'
                      : totalPages > 1
                        ? `下载第 ${clampedPageIndex + 1} 张`
                        : '下载高清 PNG'}
                  </span>
                  {showMobileAlbumUi && <ChevronDown size={13} />}
                </button>

                <button
                  id="share-poster-copy-img-btn"
                  type="button"
                  className="btn-scholarly"
                  style={{ padding: '0.5rem 0.65rem', fontSize: '0.79rem' }}
                  disabled={!renderedPoster || isBusy || Boolean(batchProgress)}
                  onClick={handleCopyImage}
                >
                  {copiedAction === 'image' ? <Check size={14} /> : <Copy size={14} />}
                  <span>
                    {copiedAction === 'image'
                      ? '图片已复制'
                      : totalPages > 1
                        ? '复制当前图'
                        : '复制图片'}
                  </span>
                </button>
              </div>

              {totalPages > 1 && (
                <button
                  id="share-poster-download-all-zip-btn"
                  type="button"
                  className="btn-scholarly gold"
                  style={{ width: '100%', padding: '0.52rem 0.85rem', fontSize: '0.81rem' }}
                  disabled={!posterPlan || isPlanning || Boolean(batchProgress)}
                  onClick={handleDownloadAllZip}
                >
                  <Package size={15} />
                  <span>打包下载全部 {totalPages} 张图片 (ZIP)</span>
                </button>
              )}
            </div>

            {/* Dedicated Ren Hui Cao Tang Chanting Book Export Panel (PDF / Word .docx / Vector Print) */}
            <div
              id="share-chanting-book-export-card"
              className="share-book-export-card"
              role="region"
              aria-label="导出仁慧草堂风格注音念诵本（PDF 与 Word 格式）"
            >
              <div className="share-book-export-head">
                <span className="share-book-export-title">
                  <BookOpen size={14} color="var(--accent-vermilion)" />
                  <span>导出注音念诵本（PDF / Word）</span>
                </span>
                <span className="share-book-export-tag">仁慧草堂式注音</span>
              </div>

              <div className="share-book-export-controls">
                {entry.verses.length > 1 && (
                  <div className="share-book-scope-pills" role="group" aria-label="念诵本导出范围">
                    <button
                      id="share-book-scope-full-btn"
                      type="button"
                      className={`share-book-mini-pill ${bookExportScope === 'full' ? 'active' : ''}`}
                      aria-pressed={bookExportScope === 'full'}
                      onClick={() => setBookExportScope('full')}
                    >
                      整部全文 ({entry.verses.length}句)
                    </button>
                    <button
                      id="share-book-scope-selected-btn"
                      type="button"
                      className={`share-book-mini-pill ${bookExportScope === 'selected' ? 'active' : ''}`}
                      aria-pressed={bookExportScope === 'selected'}
                      onClick={() => setBookExportScope('selected')}
                    >
                      仅已选 ({sortedVerseIndices.length}句)
                    </button>
                  </div>
                )}

                <div className="share-book-scope-pills" role="group" aria-label="念诵本拼音注音样式">
                  {HAN_RUBY_MODE_OPTIONS.map((opt) => (
                    <button
                      key={opt.mode}
                      type="button"
                      className={`share-book-mini-pill ${activeBookRubyMode === opt.mode ? 'active' : ''}`}
                      aria-pressed={activeBookRubyMode === opt.mode}
                      onClick={() => setHanRubyMode(opt.mode)}
                      title={opt.title}
                    >
                      {opt.shortLabel}
                    </button>
                  ))}
                </div>
              </div>

              {bookExportState && (
                <div className="share-batch-progress-box" aria-live="polite">
                  <div className="share-batch-progress-head">
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: '0.35rem' }}>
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
                        className="btn-scholarly"
                        style={{ padding: '0.14rem 0.44rem', fontSize: '0.68rem' }}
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
                            (bookExportState.pageDone / Math.max(1, bookExportState.pageTotal)) * 100
                          )}%`,
                        }}
                      />
                    </div>
                  )}
                </div>
              )}

              <div className="share-book-btn-grid">
                <button
                  id="share-book-export-pdf-btn"
                  type="button"
                  className="btn-scholarly primary share-book-export-btn"
                  disabled={Boolean(bookExportState) || activeBookVerseIndices.length === 0}
                  onClick={handleExportBookPdf}
                  title="直接导出 A4 经折朱丝栏注音 PDF 念诵本（含二维码与佛经审音校核表）"
                >
                  {bookExportState?.kind === 'pdf' ? (
                    <Loader2 size={14} className="spin-icon" />
                  ) : (
                    <FileDown size={14} />
                  )}
                  <span>导出 PDF 念诵本</span>
                </button>

                <button
                  id="share-book-export-word-btn"
                  type="button"
                  className="btn-scholarly gold share-book-export-btn"
                  disabled={Boolean(bookExportState) || activeBookVerseIndices.length === 0}
                  onClick={handleExportBookWord}
                  title="导出原生 Microsoft Word / WPS (.docx) 念诵本，每个汉字带原生可编辑拼音指南，割註小字不注音"
                >
                  {bookExportState?.kind === 'docx' ? (
                    <Loader2 size={14} className="spin-icon" />
                  ) : (
                    <FileText size={14} />
                  )}
                  <span>导出 Word (.docx)</span>
                </button>
              </div>

              <button
                id="share-book-print-vector-btn"
                type="button"
                className="btn-scholarly share-book-print-btn"
                disabled={Boolean(bookExportState) || activeBookVerseIndices.length === 0}
                onClick={handlePrintVectorBook}
                title="打开 A4 矢量打印预览（可在打印对话框选择「另存为 PDF」，适合超长全卷经文无损无限页打印）"
              >
                <Printer size={13} />
                <span>高清矢量打印 / 另存 PDF（支持超长全卷）</span>
              </button>

              <div className="share-book-export-note">
                按仁慧草堂仪轨自动标注全字拼音与唐密审音，括弧割註（二合/引/句号）小字标注不注音，文末附本经难字审音表与扫码听音码。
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
        <div
          className="share-fullscreen-topbar"
          onClick={(e) => e.stopPropagation()}
        >
          <div className="share-fullscreen-meta">
            <span className="share-fullscreen-title" title={entry.titleZh}>
              {entry.titleZh}
            </span>
            <span className="share-fullscreen-sub">
              {totalPages > 1
                ? `第 ${clampedPageIndex + 1} / ${totalPages} 张${
                    currentPageSummary?.rangeLabelZh ? ` · ${currentPageSummary.rangeLabelZh}` : ''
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

        <div
          className="share-fullscreen-bottombar"
          onClick={(e) => e.stopPropagation()}
        >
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
              <span>{showMobileAlbumUi ? '下载选项' : '下载高清 PNG'}</span>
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

    {/* Mobile Download Options Action Sheet (Save to Photo Album vs PNG / Batch / ZIP) */}
    {showMobileDownloadSheet && renderedPoster && (
      <div
        id="share-mobile-download-sheet"
        className="share-download-sheet-backdrop"
        role="dialog"
        aria-modal="true"
        aria-label="选择移动端下载或保存到相册方式"
        onClick={() => setShowMobileDownloadSheet(false)}
      >
        <div
          className="share-download-sheet-card"
          onClick={(e) => e.stopPropagation()}
        >
          <div className="share-download-sheet-handle" aria-hidden="true" />
          <div className="share-download-sheet-header">
            <div className="share-download-sheet-title">
              <Download size={16} color="var(--accent-vermilion)" />
              <span>选择下载 / 保存方式</span>
            </div>
            <button
              id="share-download-sheet-close-btn"
              type="button"
              className="share-download-sheet-close"
              onClick={() => setShowMobileDownloadSheet(false)}
              aria-label="关闭下载选项"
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
                      ? `直接保存第 ${clampedPageIndex + 1} 张到手机相册`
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
                      : `批量保存全部 ${totalPages} 张到手机相册`}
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
                  下载原始高清 PNG 文件至手机「文件 / 下载」目录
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
                    打包下载全部 {totalPages} 张图片 (ZIP)
                  </span>
                  <span className="share-download-option-desc">
                    无损打包为单个 ZIP 压缩文件，方便归档或传输至电脑
                  </span>
                </span>
              </button>
            )}

            <button
              id="share-download-opt-pdf-book"
              type="button"
              className="share-download-option-btn"
              disabled={Boolean(bookExportState) || activeBookVerseIndices.length === 0}
              onClick={handleExportBookPdf}
            >
              <span className="share-download-option-icon">
                <FileDown size={18} />
              </span>
              <span className="share-download-option-body">
                <span className="share-download-option-label">
                  导出 PDF 念诵本（仁慧草堂式注音 · A4）
                </span>
                <span className="share-download-option-desc">
                  朱丝栏 A4 经本排版，逐字审音注音，附扫码听音二维码与本经难字校核表
                </span>
              </span>
            </button>

            <button
              id="share-download-opt-word-book"
              type="button"
              className="share-download-option-btn"
              disabled={Boolean(bookExportState) || activeBookVerseIndices.length === 0}
              onClick={handleExportBookWord}
            >
              <span className="share-download-option-icon">
                <FileText size={18} />
              </span>
              <span className="share-download-option-body">
                <span className="share-download-option-label">
                  导出 Word 念诵本 (.docx 原生拼音)
                </span>
                <span className="share-download-option-desc">
                  Word / WPS 直接打开可二次编辑排版，每个汉字自带原生拼音指南与小字割註
                </span>
              </span>
            </button>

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
                <span className="share-download-option-label">
                  全屏原图长按保存到相册
                </span>
                <span className="share-download-option-desc">
                  展开全屏高清海报，长按图片直接「存储到“照片”」（适配微信等内置浏览器）
                </span>
              </span>
            </button>
          </div>

          <button
            type="button"
            className="btn-scholarly share-download-sheet-cancel"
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
