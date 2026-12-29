/**
 * src/components/theater/TheaterUniversalMediaStage.tsx
 *
 * Fullscreen Douyin Video Card Stage for ALL Non-Mantra & Hybrid Media Databases:
 *  1. `han-sutra`   — Classical Chinese Buddhist Sutras (CBETA 5,043 texts, DB25 Koryo,
 *                     DB1/DB2/DB13 Han texts): Douyin-style synchronized original-text
 *                     clause teleprompter + 3-mode Buddhist Ruby annotations (`难字审音` /
 *                     `全字注音` / `纯原文`) + 48kHz Kokoro-82M-v1.1-zh neural recitation,
 *                     Hall resonance, instant speech switch, and WAV export.
 *  2. `image-folio` — Manuscript & Iconography Image Galleries (DB23 SAT Zuzoubu 20,691
 *                     plates, DB24 Japan IIIF, DB14 UTokyo Skt, DB7 CUDL Palm-Leaf,
 *                     DB11 IDP Dunhuang, DB27 OTDO Dunhuang): Full-bleed cinema image
 *                     gallery with auto-play slideshow (Ken Burns motion), prev/next folio
 *                     controls, thumbnail filmstrip, high-res zoom lightbox, and instant
 *                     flip to original text/annotations.
 *  3. `source-text` — Multilingual Primary Sources (DB21 Gandhari, DB26 BDRC Tengyur,
 *                     DB20 Sanskrit Lexicons, DB19 TITUS, DB18 NGMCP, DB10 ALL-NIBS,
 *                     DB6 SARIT, DB28 Lotsawa, etc.): Original database text rendered as a
 *                     clause-by-clause Douyin video card with timed auto-advance reading
 *                     and optional 48kHz Han recitation when Chinese text is present.
 */

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  BookOpen,
  BookOpenCheck,
  ChevronLeft,
  ChevronRight,
  Download,
  ExternalLink,
  FileText,
  Grid,
  Image as ImageIcon,
  Loader2,
  Maximize2,
  Pause,
  Play,
  Repeat,
  RotateCcw,
  Sparkles,
  Volume2,
  X,
  Zap,
  ZoomIn,
} from 'lucide-react';
import type { DharaniEntry } from '../../types/kosaTypes';
import { collectEntrySources } from '../../core/sources/entrySources';
import {
  getDatabaseMeta,
  resolveEntryDatabaseId,
} from '../../core/databases/databaseCatalog';
import { extractReaderDisplayTitle } from '../../core/reader/readingPresentation';
import {
  getInstantCoverPreview,
  resolveTheaterCardKind,
  resolveTheaterCardMeta,
  type TheaterCardKind,
} from '../../core/theater/theaterCardKind';
import { toFallbackProxiedImageUrl } from '../../core/theater/theaterCardPreviewLoader';
import type {
  FolioPreviewItem,
  UniversalLoadedSource,
} from '../../services/sources/universalSourceService';
import {
  analyzeBuddhistChineseG2p,
  ensureUnihanPinyinLoaded,
  isUnihanPinyinLoaded,
  type BuddhistG2pResult,
} from '../../core/chinese/buddhistG2p';
import {
  HAN_ARTICULATION_PRESETS,
  type HanArticulationPresetId,
} from '../../core/chinese/hanPhoneticBlueprint';
import {
  hanSutraAudioEngine,
  type HanSutraAudioMode,
  type HanSutraParagraphInput,
  type HanSutraPlaybackState,
} from '../../services/audio/hanSutraAudioEngine';
import { sanskritAudioEngine } from '../../services/audio/sanskritAudioEngine';
import { HanRubyParagraphText, type HanRubyMode } from '../reader/HanSutraRecitationBar';

const HAN_CHAR_RE = /[\u3400-\u9FFF\uF900-\uFAFF]/;
const SLIDESHOW_INTERVAL_MS = 4500;
const AUTO_READ_INTERVAL_MS = 4200;
const MAX_VISIBLE_SEGMENTS = 16;

const HAN_RATE_PRESETS: ReadonlyArray<{ value: number; label: string }> = [
  { value: 0.78, label: '0.78× 慢诵' },
  { value: 0.92, label: '0.92× 庄严' },
  { value: 1.0, label: '1.0× 标准' },
  { value: 1.15, label: '1.15× 流畅' },
];

export interface TheaterUniversalMediaStageProps {
  entry: DharaniEntry;
  /** Optional explicit override (e.g. when a hybrid mantra entry switches to 'image-folio' view) */
  forceKind?: Exclude<TheaterCardKind, 'mantra'>;
  /** When showing folios on a hybrid mantra card, callback to return to Mantra Lyrics stage */
  onReturnToMantraStage?: () => void;
  /** Open the full original text drawer on the right */
  onOpenOriginalDrawer?: () => void;
  /** Whether Douyin auto-advance to next video card is enabled */
  autoAdvance?: boolean;
  /** Notify parent when playback/slideshow naturally finishes the card */
  onNaturalComplete?: () => void;
}

interface StageParagraph {
  idx: number;
  kind: 'head' | 'text' | 'dharani';
  text: string;
}

function buildImmediateFallbackParagraphs(entry: DharaniEntry): StageParagraph[] {
  const out: StageParagraph[] = [];
  const pushText = (text: string | undefined, kind: 'head' | 'text' | 'dharani' = 'text') => {
    const clean = (text || '').trim();
    if (!clean) return;
    if (out.some((p) => p.text === clean)) return;
    out.push({ idx: out.length, kind, text: clean });
  };

  if (entry.verses.length > 0) {
    for (let i = 0; i < Math.min(entry.verses.length, 40); i++) {
      const v = entry.verses[i];
      const text =
        v.classicalTranslitZh?.trim() ||
        v.diplomaticOriginal?.trim() ||
        v.iast?.trim() ||
        v.meaningZh?.trim() ||
        '';
      if (text) pushText(text, 'text');
    }
  }

  if (entry.provenance?.rawSnippet) {
    const lines = entry.provenance.rawSnippet
      .split(/\n+/)
      .map((l) => l.trim())
      .filter((l) => l.length > 0);
    for (const l of lines) pushText(l, 'text');
  }

  if (entry.meritsAndSummaryZh) {
    pushText(entry.meritsAndSummaryZh, 'text');
  }

  if (entry.provenance?.manuscriptNotesZh) {
    pushText(entry.provenance.manuscriptNotesZh, 'text');
  }

  if (out.length === 0) {
    pushText(entry.titleZh, 'head');
    if (entry.sutraSourceZh) pushText(entry.sutraSourceZh, 'text');
  }

  return out;
}

function countHanChars(text: string): number {
  let n = 0;
  for (const ch of text) {
    if (HAN_CHAR_RE.test(ch)) n++;
  }
  return n;
}

export const TheaterUniversalMediaStage: React.FC<TheaterUniversalMediaStageProps> = React.memo(
  ({
    entry,
    forceKind,
    onReturnToMantraStage,
    onOpenOriginalDrawer,
    autoAdvance = false,
    onNaturalComplete,
  }) => {
    const dbId = useMemo(() => resolveEntryDatabaseId(entry), [entry]);
    const dbMeta = useMemo(() => getDatabaseMeta(dbId), [dbId]);
    const titleInfo = useMemo(() => extractReaderDisplayTitle(entry.titleZh), [entry.titleZh]);
    const cardMeta = useMemo(() => resolveTheaterCardMeta(entry), [entry]);

    const baseKind: Exclude<TheaterCardKind, 'mantra'> = useMemo(() => {
      if (forceKind) return forceKind;
      const k = resolveTheaterCardKind(entry);
      return k === 'mantra' ? 'source-text' : k;
    }, [entry, forceKind]);

    const instantCover = useMemo(() => getInstantCoverPreview(entry), [entry]);

    const [loadedSource, setLoadedSource] = useState<UniversalLoadedSource | null>(null);
    const [loadingSource, setLoadingSource] = useState<boolean>(false);
    const [sourceError, setSourceError] = useState<string | null>(null);
    const [reloadNonce, setReloadNonce] = useState<number>(0);

    // Sub-mode toggle inside the card (e.g. flip an image-folio card to read its text/annotations, or vice versa)
    const [viewSubMode, setViewSubMode] = useState<'media' | 'text'>(() =>
      baseKind === 'image-folio' ? 'media' : 'text'
    );

    // Douyin Photo Carousel state
    const [folioIdx, setFolioIdx] = useState<number>(0);
    const [slideshowPlaying, setSlideshowPlaying] = useState<boolean>(true);
    const [slideTick, setSlideTick] = useState<number>(0);
    const [filmstripOpen, setFilmstripOpen] = useState<boolean>(false);
    const [zoomOpen, setZoomOpen] = useState<boolean>(false);
    const [zoomScale, setZoomScale] = useState<number>(1.75);
    const [proxiedUrls, setProxiedUrls] = useState<ReadonlySet<string>>(() => new Set());
    const [brokenImageUrls, setBrokenImageUrls] = useState<ReadonlySet<string>>(() => new Set());
    const [tapFlash, setTapFlash] = useState<'play' | 'pause' | null>(null);
    const [dragOffsetX, setDragOffsetX] = useState<number>(0);
    const [isDraggingX, setIsDraggingX] = useState<boolean>(false);

    const swipeRef = useRef<{
      pointerId: number;
      startX: number;
      startY: number;
      startTime: number;
      lockedAxis: 'none' | 'x' | 'y';
      width: number;
    } | null>(null);
    const lastTapRef = useRef<number>(0);
    const tapFlashTimerRef = useRef<number | null>(null);
    const suppressNextClickRef = useRef<boolean>(false);
    const photoViewportRef = useRef<HTMLDivElement | null>(null);

    // Text / Sutra clause teleprompter state
    const [focusParaIdx, setFocusParaIdx] = useState<number>(0);
    const [rubyMode, setRubyMode] = useState<HanRubyMode>('overrides');
    const [unihanReady, setUnihanReady] = useState<boolean>(() => isUnihanPinyinLoaded());
    const [exportingWav, setExportingWav] = useState<boolean>(false);
    const [autoReadPlaying, setAutoReadPlaying] = useState<boolean>(false);

    // Subscribe to our 48kHz Classical Chinese neural recitation engine
    const [hanPlayback, setHanPlayback] = useState<HanSutraPlaybackState>(() =>
      hanSutraAudioEngine.getState()
    );

    useEffect(() => {
      const unsub = hanSutraAudioEngine.subscribe((next) => setHanPlayback(next));
      return unsub;
    }, []);

    // Hydrate full 44,692-char Unihan table when Ruby annotations are visible
    useEffect(() => {
      if (rubyMode === 'off' || unihanReady) return;
      let alive = true;
      void ensureUnihanPinyinLoaded().then(() => {
        if (alive) setUnihanReady(true);
      });
      return () => {
        alive = false;
      };
    }, [rubyMode, unihanReady]);

    // Reset state cleanly whenever the user swipes vertically to a new Douyin post
    useEffect(() => {
      setLoadedSource(null);
      setSourceError(null);
      setFolioIdx(0);
      setFocusParaIdx(0);
      setSlideshowPlaying(true);
      setSlideTick((t) => t + 1);
      setFilmstripOpen(false);
      setAutoReadPlaying(false);
      setZoomOpen(false);
      setZoomScale(1.75);
      setProxiedUrls(new Set());
      setBrokenImageUrls(new Set());
      setTapFlash(null);
      setDragOffsetX(0);
      setIsDraggingX(false);
      setViewSubMode(baseKind === 'image-folio' ? 'media' : 'text');

      if (hanSutraAudioEngine.getState().isPlaying) {
        hanSutraAudioEngine.stop();
      }
      return () => {
        if (tapFlashTimerRef.current !== null) {
          window.clearTimeout(tapFlashTimerRef.current);
          tapFlashTimerRef.current = null;
        }
        if (hanSutraAudioEngine.getState().scriptureId === entry.id) {
          hanSutraAudioEngine.stop();
        }
      };
    }, [entry.id, baseKind]);

    // Load complete original database text & IIIF folios via `universalSourceService`
    useEffect(() => {
      if (typeof window === 'undefined') return;
      const refs = collectEntrySources(entry).filter((r) => r.exists);
      if (refs.length === 0) return;

      const preferredRef =
        baseKind === 'image-folio'
          ? refs.find((r) => /iiif|zuzo|cudl|idp|utokyo|kokusho|otdo/i.test(r.kind)) || refs[0]
          : refs[0];

      let cancelled = false;
      setLoadingSource(true);
      setSourceError(null);

      void import('../../services/sources/universalSourceService')
        .then(({ loadUniversalOriginalSource }) => loadUniversalOriginalSource(preferredRef, entry))
        .then((res) => {
          if (cancelled) return;
          setLoadedSource(res);
          const hasAnyMedia = Boolean(
            (res.folios && res.folios.length > 0) || instantCover?.imageUrl
          );
          if (baseKind === 'image-folio' && hasAnyMedia) {
            setViewSubMode('media');
          } else if (baseKind === 'image-folio' && !hasAnyMedia) {
            setViewSubMode('text');
          }
        })
        .catch((err: unknown) => {
          if (cancelled) return;
          setSourceError(err instanceof Error ? err.message : '原典数据加载超时，已显示本地摘录');
        })
        .finally(() => {
          if (!cancelled) setLoadingSource(false);
        });

      return () => {
        cancelled = true;
      };
    }, [entry, baseKind, reloadNonce, instantCover?.imageUrl]);

    // Show Frame-0 instant cover immediately while full multi-plate folios stream in
    const folios: readonly FolioPreviewItem[] = useMemo(() => {
      const remote = (loadedSource?.folios || []).filter((f) => Boolean(f.imageUrl));
      if (remote.length > 0) return remote;
      if (instantCover?.imageUrl) {
        return [
          {
            label: titleInfo.shortTitle,
            imageUrl: instantCover.imageUrl,
            fullImageUrl: instantCover.imageUrl.replace(/\/full\/\d+,\//, '/full/1600,/'),
            viewerUrl: entry.provenance?.cbetaOnlineUrl || instantCover.imageUrl,
            captionZh: dbMeta.shortLabelZh,
          },
        ];
      }
      return [];
    }, [loadedSource, instantCover, titleInfo.shortTitle, entry.provenance?.cbetaOnlineUrl, dbMeta.shortLabelZh]);

    const resolveEffectiveImgUrl = useCallback(
      (rawUrl: string): string => {
        if (!rawUrl) return '';
        if (proxiedUrls.has(rawUrl)) {
          return toFallbackProxiedImageUrl(rawUrl) || rawUrl;
        }
        return rawUrl;
      },
      [proxiedUrls]
    );

    const handleImageErrorWithProxyRetry = useCallback(
      (rawUrl: string) => {
        if (!rawUrl) return;
        if (!proxiedUrls.has(rawUrl) && toFallbackProxiedImageUrl(rawUrl)) {
          setProxiedUrls((prev) => {
            const next = new Set(prev);
            next.add(rawUrl);
            return next;
          });
          return;
        }
        setBrokenImageUrls((prev) => {
          const next = new Set(prev);
          next.add(rawUrl);
          return next;
        });
      },
      [proxiedUrls]
    );

    const paragraphs: StageParagraph[] = useMemo(() => {
      if (loadedSource && loadedSource.paragraphs.length > 0) {
        const cleaned: StageParagraph[] = [];
        for (let i = 0; i < loadedSource.paragraphs.length; i++) {
          const p = loadedSource.paragraphs[i];
          const t = (p.text || '').trim();
          if (!t) continue;
          cleaned.push({ idx: cleaned.length, kind: p.kind, text: t });
        }
        if (cleaned.length > 0) return cleaned;
      }
      return buildImmediateFallbackParagraphs(entry);
    }, [loadedSource, entry]);

    const hanParagraphInputs: HanSutraParagraphInput[] = useMemo(
      () => paragraphs.map((p) => ({ index: p.idx, kind: p.kind, text: p.text })),
      [paragraphs]
    );

    const hasSubstantialHanText = useMemo(() => {
      const sample = paragraphs
        .slice(0, 6)
        .map((p) => p.text)
        .join('');
      return countHanChars(sample) >= 4;
    }, [paragraphs]);

    const canReciteHan =
      baseKind === 'han-sutra' ||
      cardMeta.supportsHanRecitation ||
      loadedSource?.lang === 'zh-Hant' ||
      hasSubstantialHanText;

    const isShowingFolioGallery =
      viewSubMode === 'media' && (baseKind === 'image-folio' || folios.length > 0);

    const isThisHanActive = hanPlayback.scriptureId === entry.id;
    const isThisHanPlaying = isThisHanActive && hanPlayback.isPlaying;

    const safeFolioIdx = Math.min(folioIdx, Math.max(0, folios.length - 1));
    const activeFolio = folios[safeFolioIdx] || null;
    const isActiveFolioBroken = activeFolio ? brokenImageUrls.has(activeFolio.imageUrl) : false;

    const triggerTapFlash = useCallback((kind: 'play' | 'pause') => {
      setTapFlash(kind);
      if (tapFlashTimerRef.current !== null) {
        window.clearTimeout(tapFlashTimerRef.current);
      }
      tapFlashTimerRef.current = window.setTimeout(() => {
        setTapFlash(null);
        tapFlashTimerRef.current = null;
      }, 540);
    }, []);

    const jumpToFolio = useCallback(
      (nextIndex: number) => {
        if (folios.length <= 0) return;
        const clamped = ((nextIndex % folios.length) + folios.length) % folios.length;
        setFolioIdx(clamped);
        setSlideTick((t) => t + 1);
      },
      [folios.length]
    );

    const handleStepFolio = useCallback(
      (delta: number) => {
        if (folios.length <= 1) return;
        setFolioIdx((prev) => (prev + delta + folios.length) % folios.length);
        setSlideTick((t) => t + 1);
      },
      [folios.length]
    );

    // Preload immediate previous & next slides in the background for 0ms Douyin swipe transitions
    useEffect(() => {
      if (typeof window === 'undefined' || !isShowingFolioGallery || folios.length <= 1) return;
      const neighbors = [
        folios[(safeFolioIdx + 1) % folios.length],
        folios[(safeFolioIdx - 1 + folios.length) % folios.length],
      ];
      for (const n of neighbors) {
        if (n?.imageUrl && !brokenImageUrls.has(n.imageUrl)) {
          const img = new window.Image();
          img.referrerPolicy = 'no-referrer';
          img.src = resolveEffectiveImgUrl(n.imageUrl);
        }
      }
    }, [isShowingFolioGallery, folios, safeFolioIdx, brokenImageUrls, resolveEffectiveImgUrl]);

    // Follow active Han recitation paragraph automatically
    useEffect(() => {
      if (isThisHanPlaying && hanPlayback.activeParaIndex !== null) {
        setFocusParaIdx(
          Math.max(0, Math.min(paragraphs.length - 1, hanPlayback.activeParaIndex))
        );
      }
    }, [isThisHanPlaying, hanPlayback.activeParaIndex, paragraphs.length]);

    // Natural auto-advance when Han recitation finishes
    const wasHanPlayingRef = useRef<boolean>(false);
    useEffect(() => {
      const prev = wasHanPlayingRef.current;
      wasHanPlayingRef.current = isThisHanPlaying;
      if (
        prev &&
        !isThisHanPlaying &&
        autoAdvance &&
        !hanPlayback.loopParagraph &&
        !hanPlayback.error &&
        isThisHanActive &&
        hanPlayback.activeParaIndex !== null &&
        hanPlayback.activeParaIndex >= paragraphs.length - 1
      ) {
        onNaturalComplete?.();
      }
    }, [
      isThisHanPlaying,
      autoAdvance,
      hanPlayback.loopParagraph,
      hanPlayback.error,
      isThisHanActive,
      hanPlayback.activeParaIndex,
      paragraphs.length,
      onNaturalComplete,
    ]);

    // Douyin Photo Carousel Auto-Play Timer (syncs 1:1 with the animated segmented progress bar)
    useEffect(() => {
      if (
        !slideshowPlaying ||
        !isShowingFolioGallery ||
        folios.length <= 1 ||
        zoomOpen ||
        isDraggingX
      ) {
        return;
      }
      const timer = window.setTimeout(() => {
        setFolioIdx((prev) => {
          if (prev + 1 < folios.length) {
            setSlideTick((t) => t + 1);
            return prev + 1;
          }
          if (autoAdvance && onNaturalComplete) {
            setSlideshowPlaying(false);
            window.setTimeout(() => onNaturalComplete(), 220);
            return prev;
          }
          setSlideTick((t) => t + 1);
          return 0;
        });
      }, SLIDESHOW_INTERVAL_MS);
      return () => window.clearTimeout(timer);
    }, [
      slideshowPlaying,
      isShowingFolioGallery,
      folios.length,
      zoomOpen,
      isDraggingX,
      safeFolioIdx,
      slideTick,
      autoAdvance,
      onNaturalComplete,
    ]);

    // Keyboard ArrowLeft / ArrowRight / Space / Escape for Douyin Photo Carousel
    useEffect(() => {
      if (typeof window === 'undefined' || !isShowingFolioGallery) return;
      const onKeyDown = (ev: KeyboardEvent) => {
        const tag = (ev.target as HTMLElement | null)?.tagName;
        if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
        if (ev.key === 'Escape' && zoomOpen) {
          ev.preventDefault();
          setZoomOpen(false);
          return;
        }
        if (ev.key === 'ArrowRight') {
          ev.preventDefault();
          handleStepFolio(1);
        } else if (ev.key === 'ArrowLeft') {
          ev.preventDefault();
          handleStepFolio(-1);
        } else if (ev.key === ' ' && !zoomOpen && folios.length > 1) {
          ev.preventDefault();
          setSlideshowPlaying((prev) => {
            const next = !prev;
            triggerTapFlash(next ? 'play' : 'pause');
            return next;
          });
        }
      };
      window.addEventListener('keydown', onKeyDown);
      return () => window.removeEventListener('keydown', onKeyDown);
    }, [isShowingFolioGallery, zoomOpen, folios.length, handleStepFolio, triggerTapFlash]);

    // Timed auto-reading timer for non-Chinese multilingual original text cards
    useEffect(() => {
      if (!autoReadPlaying || isShowingFolioGallery || paragraphs.length <= 1) return;
      const timer = window.setInterval(() => {
        setFocusParaIdx((prev) => {
          if (prev + 1 < paragraphs.length) return prev + 1;
          setAutoReadPlaying(false);
          if (autoAdvance && onNaturalComplete) {
            window.setTimeout(() => onNaturalComplete(), 300);
          }
          return prev;
        });
      }, AUTO_READ_INTERVAL_MS);
      return () => window.clearInterval(timer);
    }, [autoReadPlaying, isShowingFolioGallery, paragraphs.length, autoAdvance, onNaturalComplete]);

    const startHanRecitationFrom = useCallback(
      (startIdx: number) => {
        if (hanParagraphInputs.length === 0) return;
        sanskritAudioEngine.stop();
        setAutoReadPlaying(false);
        const clamped = Math.max(0, Math.min(hanParagraphInputs.length - 1, startIdx));
        setFocusParaIdx(clamped);
        void hanSutraAudioEngine.playScripture({
          scriptureId: entry.id,
          scriptureTitle: titleInfo.shortTitle,
          paragraphs: hanParagraphInputs,
          startParaIndex: clamped,
        });
      },
      [entry.id, titleInfo.shortTitle, hanParagraphInputs]
    );

    const handleTogglePrimaryPlay = useCallback(() => {
      if (isShowingFolioGallery) {
        if (folios.length > 1) {
          setSlideshowPlaying((v) => {
            const next = !v;
            triggerTapFlash(next ? 'play' : 'pause');
            return next;
          });
        } else if (canReciteHan) {
          if (isThisHanPlaying) hanSutraAudioEngine.stop();
          else startHanRecitationFrom(focusParaIdx);
        }
        return;
      }

      if (canReciteHan) {
        if (isThisHanPlaying) {
          hanSutraAudioEngine.stop();
        } else {
          startHanRecitationFrom(focusParaIdx);
        }
        return;
      }

      setAutoReadPlaying((v) => !v);
    }, [
      isShowingFolioGallery,
      folios.length,
      canReciteHan,
      isThisHanPlaying,
      startHanRecitationFrom,
      focusParaIdx,
      triggerTapFlash,
    ]);

    // Horizontal touch/mouse swipe handler for Douyin Photo Carousel (preserves vertical swipe for feed switching!)
    const handlePhotoPointerDown = useCallback(
      (e: React.PointerEvent<HTMLDivElement>) => {
        if (folios.length <= 1 || zoomOpen) return;
        if (e.button !== 0 && e.pointerType === 'mouse') return;
        const width = photoViewportRef.current?.clientWidth || window.innerWidth || 390;
        swipeRef.current = {
          pointerId: e.pointerId,
          startX: e.clientX,
          startY: e.clientY,
          startTime: performance.now(),
          lockedAxis: 'none',
          width,
        };
      },
      [folios.length, zoomOpen]
    );

    const handlePhotoPointerMove = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
      const s = swipeRef.current;
      if (!s || s.pointerId !== e.pointerId) return;
      const dx = e.clientX - s.startX;
      const dy = e.clientY - s.startY;
      if (s.lockedAxis === 'none') {
        if (Math.hypot(dx, dy) < 9) return;
        if (Math.abs(dx) > Math.abs(dy) * 1.15) {
          s.lockedAxis = 'x';
          setIsDraggingX(true);
          try {
            e.currentTarget.setPointerCapture(e.pointerId);
          } catch {
            // ignore
          }
        } else {
          s.lockedAxis = 'y';
          return;
        }
      }
      if (s.lockedAxis === 'x') {
        e.stopPropagation();
        const atStart = safeFolioIdx === 0 && dx > 0;
        const atEnd = safeFolioIdx === folios.length - 1 && dx < 0;
        setDragOffsetX(atStart || atEnd ? dx * 0.3 : dx);
      }
    }, [safeFolioIdx, folios.length]);

    const finishPhotoSwipe = useCallback(
      (e: React.PointerEvent<HTMLDivElement>, commit: boolean) => {
        const s = swipeRef.current;
        if (!s || s.pointerId !== e.pointerId) return;
        swipeRef.current = null;
        if (s.lockedAxis === 'x') {
          e.stopPropagation();
          suppressNextClickRef.current = true;
          window.setTimeout(() => {
            suppressNextClickRef.current = false;
          }, 80);
          const dx = e.clientX - s.startX;
          const dt = Math.max(1, performance.now() - s.startTime);
          const velocity = Math.abs(dx) / dt;
          const threshold = Math.min(110, s.width * 0.16);
          if (commit && (Math.abs(dx) >= threshold || (Math.abs(dx) >= 28 && velocity > 0.32))) {
            if (dx < 0 && safeFolioIdx + 1 < folios.length) {
              jumpToFolio(safeFolioIdx + 1);
            } else if (dx > 0 && safeFolioIdx > 0) {
              jumpToFolio(safeFolioIdx - 1);
            }
          }
        }
        setIsDraggingX(false);
        setDragOffsetX(0);
      },
      [safeFolioIdx, folios.length, jumpToFolio]
    );

    const handlePhotoCanvasClick = useCallback(
      (e: React.MouseEvent<HTMLDivElement>) => {
        e.stopPropagation();
        if (suppressNextClickRef.current) return;
        const now = performance.now();
        if (now - lastTapRef.current < 270 && activeFolio && !isActiveFolioBroken) {
          // Double-tap -> open high-res inspection zoom
          lastTapRef.current = 0;
          setZoomScale(1.85);
          setZoomOpen(true);
          return;
        }
        lastTapRef.current = now;
        handleTogglePrimaryPlay();
      },
      [activeFolio, isActiveFolioBroken, handleTogglePrimaryPlay]
    );

    const handleStepParagraph = useCallback(
      (delta: number) => {
        if (paragraphs.length <= 1) return;
        const nextIdx = Math.max(0, Math.min(paragraphs.length - 1, focusParaIdx + delta));
        if (nextIdx === focusParaIdx) return;
        setFocusParaIdx(nextIdx);
        if (isThisHanPlaying) {
          startHanRecitationFrom(nextIdx);
        }
      },
      [paragraphs.length, focusParaIdx, isThisHanPlaying, startHanRecitationFrom]
    );

    const handleCycleRubyMode = useCallback(() => {
      setRubyMode((prev) => (prev === 'overrides' ? 'all' : prev === 'all' ? 'off' : 'overrides'));
    }, []);

    const handleExportWav = useCallback(async () => {
      if (exportingWav) return;
      setExportingWav(true);
      try {
        if (!isThisHanActive) {
          startHanRecitationFrom(focusParaIdx);
        }
        await hanSutraAudioEngine.exportParagraphWav();
      } finally {
        setExportingWav(false);
      }
    }, [exportingWav, isThisHanActive, startHanRecitationFrom, focusParaIdx]);

    const clampedParaIdx = Math.max(0, Math.min(Math.max(0, paragraphs.length - 1), focusParaIdx));
    const currentPara = paragraphs[clampedParaIdx] || null;
    const prevPara = clampedParaIdx > 0 ? paragraphs[clampedParaIdx - 1] : null;
    const nextPara = clampedParaIdx + 1 < paragraphs.length ? paragraphs[clampedParaIdx + 1] : null;

    const focalHanG2p: BuddhistG2pResult | null = useMemo(() => {
      if (isThisHanActive && hanPlayback.activeG2p) {
        return hanPlayback.activeG2p;
      }
      if (!canReciteHan || !currentPara || rubyMode === 'off') return null;
      void unihanReady;
      const preview =
        currentPara.text.length > 140 ? `${currentPara.text.slice(0, 140)}…` : currentPara.text;
      return analyzeBuddhistChineseG2p(preview);
    }, [isThisHanActive, hanPlayback.activeG2p, canReciteHan, currentPara, rubyMode, unihanReady]);

    const mp = hanPlayback.modelProgress;
    const isHanNeuralMode = hanPlayback.mode !== 'instant-corrected-speech';
    const isModelBusy =
      isThisHanActive &&
      isHanNeuralMode &&
      (mp.status === 'downloading' || mp.status === 'compiling');
    const loadedMB = (mp.loadedBytes / (1024 * 1024)).toFixed(1);
    const totalMB = (Math.max(mp.totalBytes, mp.loadedBytes) / (1024 * 1024)).toFixed(0);

    const rubyLabel =
      rubyMode === 'off' ? '纯原文' : rubyMode === 'overrides' ? '难字审音' : '全字注音';

    const effectiveKindAttr = isShowingFolioGallery ? 'image-folio' : baseKind;
    const textLangAttr =
      loadedSource?.lang === 'bo' || dbMeta.primaryLanguage === 'tibetan'
        ? 'bo'
        : loadedSource?.lang === 'zh-Hant' || canReciteHan
          ? 'zh-Hant'
          : 'sa-Latn';

    // Sliding window of Douyin segmented progress bars so even 36-plate scrolls stay legible & clickable
    const segmentWindow = useMemo(() => {
      const total = folios.length;
      if (total <= MAX_VISIBLE_SEGMENTS) {
        return { start: 0, end: total };
      }
      const half = Math.floor(MAX_VISIBLE_SEGMENTS / 2);
      const start = Math.max(0, Math.min(total - MAX_VISIBLE_SEGMENTS, safeFolioIdx - half));
      return { start, end: start + MAX_VISIBLE_SEGMENTS };
    }, [folios.length, safeFolioIdx]);

    const activeEffectiveUrl = activeFolio ? resolveEffectiveImgUrl(activeFolio.imageUrl) : '';
    const activeFullRawUrl = activeFolio ? (activeFolio.fullImageUrl || activeFolio.imageUrl) : '';
    const activeFullEffectiveUrl = activeFullRawUrl ? resolveEffectiveImgUrl(activeFullRawUrl) : '';

    return (
      <div
        id="theater-universal-media-stage"
        className={`th-univ-stage is-kind-${effectiveKindAttr} ${isShowingFolioGallery ? 'is-douyin-photo-stage' : ''}`}
        data-universal-stage-kind={effectiveKindAttr}
        data-douyin-photo-carousel={isShowingFolioGallery ? 'true' : undefined}
        onClick={(e) => {
          if (isShowingFolioGallery) return;
          e.stopPropagation();
          handleTogglePrimaryPlay();
        }}
      >
        {/* DOUYIN PHOTO CAROUSEL MODE (Full-bleed blurred backdrop + horizontal swipe + segmented progress bar) */}
        {isShowingFolioGallery ? (
          <div
            ref={photoViewportRef}
            className={`th-dy-photo-viewport ${isDraggingX ? 'is-dragging' : ''}`}
            onPointerDown={handlePhotoPointerDown}
            onPointerMove={handlePhotoPointerMove}
            onPointerUp={(e) => finishPhotoSwipe(e, true)}
            onPointerCancel={(e) => finishPhotoSwipe(e, false)}
            onClick={handlePhotoCanvasClick}
          >
            {/* Full-bleed Ambient Blurred Photo Backdrop (Signature Douyin图文 Immersion) */}
            {activeFolio && !isActiveFolioBroken && activeEffectiveUrl && (
              <div className="th-dy-ambient-layer" aria-hidden="true">
                <img
                  key={`bg-${activeEffectiveUrl}`}
                  src={activeEffectiveUrl}
                  alt=""
                  referrerPolicy="no-referrer"
                  className="th-dy-ambient-bg"
                />
                <div className="th-dy-ambient-scrim" />
              </div>
            )}

            {/* Minimal Floating Top HUD Pill (Counter + Quick Actions without obscuring the artwork) */}
            <div
              className="th-dy-top-hud"
              onClick={(e) => e.stopPropagation()}
              onPointerDown={(e) => e.stopPropagation()}
            >
              {folios.length > 0 && (
                <span className="th-dy-counter-pill" aria-live="polite">
                  <ImageIcon size={12} aria-hidden="true" />
                  <span>
                    {safeFolioIdx + 1} / {folios.length}
                  </span>
                </span>
              )}

              {onReturnToMantraStage && (
                <button
                  type="button"
                  className="th-dy-hud-btn is-accent"
                  onClick={onReturnToMantraStage}
                >
                  <Volume2 size={12} aria-hidden="true" />
                  <span>返回梵音</span>
                </button>
              )}

              <button
                type="button"
                id="th-univ-toggle-folio-text"
                className="th-dy-hud-btn"
                onClick={() => setViewSubMode('text')}
              >
                <FileText size={12} aria-hidden="true" />
                <span>原典叙录</span>
              </button>

              {activeFolio && !isActiveFolioBroken && (
                <button
                  type="button"
                  className="th-dy-hud-btn"
                  onClick={() => {
                    setZoomScale(1.85);
                    setZoomOpen(true);
                  }}
                >
                  <ZoomIn size={12} aria-hidden="true" />
                  <span>高清放大</span>
                </button>
              )}

              {folios.length > 1 && (
                <button
                  type="button"
                  className={`th-dy-hud-btn ${filmstripOpen ? 'is-active' : ''}`}
                  onClick={() => setFilmstripOpen((v) => !v)}
                  aria-expanded={filmstripOpen}
                >
                  <Grid size={12} aria-hidden="true" />
                  <span>全部图版</span>
                </button>
              )}

              {activeFolio?.viewerUrl && (
                <a
                  href={activeFolio.viewerUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="th-dy-hud-btn"
                >
                  <ExternalLink size={12} aria-hidden="true" />
                  <span>馆藏原卷</span>
                </a>
              )}
            </div>

            {/* Center Full-Frame Photo Canvas */}
            {loadingSource && folios.length === 0 ? (
              <div className="th-univ-loading-card">
                <Loader2 size={24} className="spin-icon" />
                <span>正在从 {dbMeta.shortLabelZh} 加载高清 IIIF 图卷…</span>
              </div>
            ) : activeFolio && !isActiveFolioBroken ? (
              <div className="th-dy-slide-stage">
                {folios.length > 1 && (
                  <button
                    type="button"
                    className="th-dy-nav-arrow is-prev"
                    onClick={(e) => {
                      e.stopPropagation();
                      handleStepFolio(-1);
                    }}
                    aria-label="上一张图卷"
                  >
                    <ChevronLeft size={24} />
                  </button>
                )}

                <figure
                  className="th-dy-photo-figure"
                  style={
                    dragOffsetX !== 0
                      ? {
                          transform: `translate3d(${dragOffsetX}px, 0, 0)`,
                          transition: 'none',
                        }
                      : undefined
                  }
                >
                  <img
                    key={`hero-${activeEffectiveUrl}`}
                    src={activeEffectiveUrl}
                    alt={activeFolio.label || titleInfo.shortTitle}
                    referrerPolicy="no-referrer"
                    draggable={false}
                    className="th-dy-hero-img"
                    onError={() => handleImageErrorWithProxyRetry(activeFolio.imageUrl)}
                  />
                </figure>

                {folios.length > 1 && (
                  <button
                    type="button"
                    className="th-dy-nav-arrow is-next"
                    onClick={(e) => {
                      e.stopPropagation();
                      handleStepFolio(1);
                    }}
                    aria-label="下一张图卷"
                  >
                    <ChevronRight size={24} />
                  </button>
                )}

                {/* Douyin Centered Tap Play/Pause Feedback Ripple */}
                {tapFlash && (
                  <div className="th-dy-tap-indicator" aria-hidden="true">
                    {tapFlash === 'pause' ? (
                      <Pause size={34} fill="currentColor" />
                    ) : (
                      <Play size={34} fill="currentColor" />
                    )}
                  </div>
                )}

                {/* Bottom Overlay Stack: Subtle Plate Caption + Optional Filmstrip Drawer + Douyin Segmented Progress Bar */}
                <div
                  className="th-dy-bottom-chrome"
                  onClick={(e) => e.stopPropagation()}
                  onPointerDown={(e) => e.stopPropagation()}
                >
                  {/* Current plate label & iconographic annotation pill */}
                  <div className="th-dy-slide-caption">
                    <span className="th-dy-slide-title">{activeFolio.label}</span>
                    {activeFolio.captionZh && (
                      <span className="th-dy-slide-note">{activeFolio.captionZh}</span>
                    )}
                    {loadingSource && folios.length === 1 && (
                      <span className="th-dy-slide-loading-dot">
                        <Loader2 size={11} className="spin-icon" aria-hidden="true" />
                        <span>加载全卷图版中…</span>
                      </span>
                    )}
                  </div>

                  {/* Collapsible High-Speed Filmstrip Drawer for multi-plate manuscripts */}
                  {filmstripOpen && folios.length > 1 && (
                    <div className="th-dy-filmstrip-tray" role="listbox" aria-label="图版快速跳转">
                      {folios.map((f, idx) => {
                        const thumbUrl = resolveEffectiveImgUrl(f.imageUrl);
                        return (
                          <button
                            key={`${f.imageUrl}-${idx}`}
                            type="button"
                            role="option"
                            aria-selected={idx === safeFolioIdx}
                            className={`th-univ-filmstrip-item ${idx === safeFolioIdx ? 'is-active' : ''}`}
                            onClick={() => jumpToFolio(idx)}
                            title={f.label}
                          >
                            <img
                              src={thumbUrl}
                              alt={f.label}
                              loading="lazy"
                              referrerPolicy="no-referrer"
                              onError={() => handleImageErrorWithProxyRetry(f.imageUrl)}
                            />
                            <span>{idx + 1}</span>
                          </button>
                        );
                      })}
                    </div>
                  )}

                  {/* Signature Douyin Segmented Photo Progress Bar */}
                  {folios.length > 1 && (
                    <div
                      className="th-dy-progress-bar"
                      role="tablist"
                      aria-label={`图集进度：第 ${safeFolioIdx + 1} 张，共 ${folios.length} 张`}
                    >
                      <button
                        type="button"
                        id="th-univ-slideshow-btn"
                        className="th-dy-play-mini-btn"
                        onClick={() => {
                          setSlideshowPlaying((v) => {
                            const next = !v;
                            triggerTapFlash(next ? 'play' : 'pause');
                            return next;
                          });
                        }}
                        aria-label={slideshowPlaying ? '暂停图文轮播' : '播放图文轮播'}
                        title={slideshowPlaying ? '暂停自动轮播' : '继续自动轮播'}
                      >
                        {slideshowPlaying ? (
                          <Pause size={11} fill="currentColor" />
                        ) : (
                          <Play size={11} fill="currentColor" />
                        )}
                      </button>

                      <div className="th-dy-segments-track">
                        {folios.slice(segmentWindow.start, segmentWindow.end).map((f, offset) => {
                          const idx = segmentWindow.start + offset;
                          const isPast = idx < safeFolioIdx;
                          const isActive = idx === safeFolioIdx;
                          return (
                            <button
                              key={`seg-${idx}-${f.imageUrl}`}
                              type="button"
                              role="tab"
                              aria-selected={isActive}
                              aria-label={`切换到第 ${idx + 1} 张图卷`}
                              className={`th-dy-seg ${isPast ? 'is-past' : ''} ${isActive ? 'is-active' : ''}`}
                              onClick={() => jumpToFolio(idx)}
                            >
                              {isActive ? (
                                <span
                                  key={`fill-${idx}-${slideTick}`}
                                  className={`th-dy-seg-fill ${slideshowPlaying && !zoomOpen && !isDraggingX ? 'is-running' : 'is-paused'}`}
                                  style={{ animationDuration: `${SLIDESHOW_INTERVAL_MS}ms` }}
                                />
                              ) : isPast ? (
                                <span className="th-dy-seg-fill is-done" />
                              ) : null}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  )}
                </div>
              </div>
            ) : (
              <div className="th-univ-folio-fallback-card" onClick={(e) => e.stopPropagation()}>
                <ImageIcon size={28} opacity={0.65} />
                <h3>{titleInfo.shortTitle}</h3>
                <p>
                  {sourceError ||
                    '外部 IIIF 图像服务器暂未返回可直显图版，可切换查看本条完整数据库原典与图像标注叙录。'}
                </p>
                <div className="th-univ-fallback-actions">
                  <button
                    type="button"
                    className="th-univ-pill-btn is-primary"
                    onClick={() => setViewSubMode('text')}
                  >
                    <FileText size={13} />
                    <span>查看数据库原典叙录</span>
                  </button>
                  <button
                    type="button"
                    className="th-univ-pill-btn"
                    onClick={() => {
                      setBrokenImageUrls(new Set());
                      setProxiedUrls(new Set());
                      setReloadNonce((n) => n + 1);
                    }}
                  >
                    <RotateCcw size={13} />
                    <span>重试加载 IIIF 图卷</span>
                  </button>
                </div>
              </div>
            )}
          </div>
        ) : (
          /* ORIGINAL TEXT / ICONOGRAPHIC ANNOTATIONS VIEW (when user toggles "原典叙录" from a photo folio or text card) */
          <>
            <div
              className="th-univ-top-controls"
              onClick={(e) => e.stopPropagation()}
              onPointerDown={(e) => e.stopPropagation()}
            >
              <span className={`th-univ-mode-badge is-${effectiveKindAttr}`}>
                {effectiveKindAttr === 'han-sutra' ? (
                  <BookOpen size={12} aria-hidden="true" />
                ) : (
                  <FileText size={12} aria-hidden="true" />
                )}
                <span>{cardMeta.badgeZh}</span>
              </span>

              {onReturnToMantraStage && (
                <button
                  type="button"
                  className="th-univ-pill-btn is-accent"
                  onClick={onReturnToMantraStage}
                >
                  <Volume2 size={12} aria-hidden="true" />
                  <span>返回梵音持诵</span>
                </button>
              )}

              {(folios.length > 0 || baseKind === 'image-folio') && (
                <button
                  type="button"
                  id="th-univ-toggle-folio-text"
                  className="th-univ-pill-btn is-primary"
                  onClick={() => setViewSubMode('media')}
                >
                  <ImageIcon size={12} aria-hidden="true" />
                  <span>{folios.length > 0 ? `返回图集 (${folios.length}张)` : '返回图卷画廊'}</span>
                </button>
              )}

              {canReciteHan && (
                <>
                  <button
                    type="button"
                    id="th-univ-han-play-btn"
                    className={`th-univ-pill-btn is-primary ${isThisHanPlaying ? 'is-playing' : ''}`}
                    onClick={handleTogglePrimaryPlay}
                  >
                    {hanPlayback.isLoadingClause && isThisHanPlaying ? (
                      <Loader2 size={12} className="spin-icon" aria-hidden="true" />
                    ) : isThisHanPlaying ? (
                      <Pause size={12} aria-hidden="true" />
                    ) : (
                      <Play size={12} fill="currentColor" aria-hidden="true" />
                    )}
                    <span>
                      {hanPlayback.isLoadingClause && isThisHanPlaying
                        ? '正音合成中…'
                        : isThisHanPlaying
                          ? '暂停正音'
                          : '48kHz 正音朗读'}
                    </span>
                  </button>

                  <button
                    type="button"
                    id="th-univ-ruby-toggle-btn"
                    className={`th-univ-pill-btn ${rubyMode !== 'off' ? 'is-gold' : ''}`}
                    onClick={handleCycleRubyMode}
                    title="切换佛经注音：难字审音 → 全字注音 → 纯原文"
                  >
                    <BookOpenCheck size={12} aria-hidden="true" />
                    <span>{rubyLabel}</span>
                  </button>

                  <select
                    className="th-univ-select"
                    aria-label="汉文正音朗读声场"
                    value={hanPlayback.mode}
                    onChange={(e) => hanSutraAudioEngine.setMode(e.target.value as HanSutraAudioMode)}
                  >
                    <option value="programmatic-han-48k">⚡ 程序古汉正音 · 48kHz</option>
                    <option value="programmatic-han-solemn">⚡ 程序庄严讽诵</option>
                    <option value="programmatic-han-hall">⚡ 程序殿堂共鸣</option>
                    <option value="instant-corrected-speech">极速审音(免下载)</option>
                  </select>

                  <select
                    className="th-univ-select"
                    aria-label="程序汉字诵读风格"
                    value={hanPlayback.articulationPreset}
                    onChange={(e) =>
                      hanSutraAudioEngine.setArticulationPreset(
                        e.target.value as HanArticulationPresetId
                      )
                    }
                  >
                    {(Object.values(HAN_ARTICULATION_PRESETS)).map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.shortLabelZh}
                      </option>
                    ))}
                  </select>

                  <select
                    className="th-univ-select"
                    aria-label="汉文朗读语速"
                    value={String(
                      HAN_RATE_PRESETS.reduce((best, p) =>
                        Math.abs(p.value - hanPlayback.rate) < Math.abs(best.value - hanPlayback.rate)
                          ? p
                          : best
                      ).value
                    )}
                    onChange={(e) => hanSutraAudioEngine.setRate(Number(e.target.value))}
                  >
                    {HAN_RATE_PRESETS.map((r) => (
                      <option key={r.value} value={String(r.value)}>
                        {r.label}
                      </option>
                    ))}
                  </select>

                  <button
                    type="button"
                    className={`th-univ-pill-btn ${hanPlayback.loopParagraph ? 'is-gold' : ''}`}
                    onClick={() => hanSutraAudioEngine.toggleLoopParagraph()}
                    title={hanPlayback.loopParagraph ? '单段循环：开' : '开启单段循环跟读'}
                    aria-pressed={hanPlayback.loopParagraph}
                  >
                    <Repeat size={12} aria-hidden="true" />
                  </button>

                  {isHanNeuralMode && (
                    <button
                      type="button"
                      className="th-univ-pill-btn"
                      disabled={exportingWav}
                      onClick={() => void handleExportWav()}
                      title="导出当前段落 48kHz WAV 音频"
                      aria-label="导出当前段落 WAV"
                    >
                      {exportingWav ? (
                        <Loader2 size={12} className="spin-icon" aria-hidden="true" />
                      ) : (
                        <Download size={12} aria-hidden="true" />
                      )}
                    </button>
                  )}
                </>
              )}

              {!canReciteHan && paragraphs.length > 1 && (
                <button
                  type="button"
                  id="th-univ-autoread-btn"
                  className={`th-univ-pill-btn is-primary ${autoReadPlaying ? 'is-playing' : ''}`}
                  onClick={() => setAutoReadPlaying((v) => !v)}
                >
                  {autoReadPlaying ? (
                    <Pause size={12} aria-hidden="true" />
                  ) : (
                    <Play size={12} fill="currentColor" aria-hidden="true" />
                  )}
                  <span>{autoReadPlaying ? '暂停放映' : '自动翻段放映'}</span>
                </button>
              )}

              {onOpenOriginalDrawer && (
                <button
                  type="button"
                  className="th-univ-pill-btn"
                  onClick={onOpenOriginalDrawer}
                  title="在右侧展开完整原典全文卷轴"
                >
                  <Maximize2 size={12} aria-hidden="true" />
                  <span>全文卷轴</span>
                </button>
              )}
            </div>

            {isModelBusy && (
              <div
                className="th-univ-model-progress"
                onClick={(e) => e.stopPropagation()}
                role="status"
              >
                <div className="th-univ-model-progress-row">
                  <Loader2 size={12} className="spin-icon" aria-hidden="true" />
                  <span>
                    {mp.status === 'compiling'
                      ? '正在启动 48kHz 程序古汉正音引擎（Matcha-Vocos）…'
                      : `首次缓存 48kHz 程序古汉播音模型 ${mp.percent}%${
                          mp.totalBytes > 0 ? ` (${loadedMB}/${totalMB} MB)` : ''
                        } · 缓存后永久离线秒开`}
                  </span>
                  <button
                    type="button"
                    className="th-univ-instant-btn"
                    onClick={() => hanSutraAudioEngine.setMode('instant-corrected-speech')}
                  >
                    <Zap size={11} aria-hidden="true" />
                    <span>先用极速审音</span>
                  </button>
                </div>
                <div className="th-univ-progress-track">
                  <div
                    className="th-univ-progress-fill"
                    style={{ width: `${Math.max(5, mp.status === 'compiling' ? 100 : mp.percent)}%` }}
                  />
                </div>
              </div>
            )}

            <div className="th-univ-text-viewport" lang={textLangAttr}>
              <div className="th-univ-whisper">
                {loadingSource ? (
                  <>
                    <Loader2 size={12} className="spin-icon" aria-hidden="true" />
                    <span>正在加载 {dbMeta.shortLabelZh} 完整原典正文…</span>
                  </>
                ) : isThisHanPlaying ? (
                  <>
                    <Volume2 size={12} aria-hidden="true" />
                    <span>
                      正在 48kHz 正音朗读 · 第 {clampedParaIdx + 1} / {paragraphs.length} 段
                      {hanPlayback.totalClauses > 1
                        ? ` · 第 ${(hanPlayback.activeClauseIndex ?? 0) + 1}/${hanPlayback.totalClauses} 句`
                        : ''}
                      {mp.status === 'ready' && isHanNeuralMode
                        ? ' · VITS 48kHz WASM'
                        : ''}
                    </span>
                  </>
                ) : (
                  <>
                    <Play size={11} fill="currentColor" aria-hidden="true" />
                    <span>
                      {canReciteHan
                        ? '轻触画面开启 48kHz 汉文正音朗读 · 滚轮/上下滑刷下一条经典'
                        : '轻触画面自动逐段放映原典 · 滚轮/上下滑切换下一条文献'}
                    </span>
                  </>
                )}
              </div>

              {focalHanG2p && focalHanG2p.highlights.length > 0 && (
                <div
                  className="th-univ-override-chips"
                  onClick={(e) => e.stopPropagation()}
                  aria-label="本句佛经审音校核"
                >
                  <Sparkles size={12} aria-hidden="true" />
                  <span>佛经正音：</span>
                  {focalHanG2p.highlights.slice(0, 4).map((h, idx) => (
                    <span key={`${h.text}-${idx}`} className="th-univ-override-chip" title={h.note}>
                      {h.text} <strong>{h.pinyinMarked}</strong>
                    </span>
                  ))}
                </div>
              )}

              {prevPara && (
                <button
                  type="button"
                  className="th-univ-ghost-para is-prev"
                  onClick={(e) => {
                    e.stopPropagation();
                    handleStepParagraph(-1);
                  }}
                >
                  {prevPara.text.length > 84 ? `${prevPara.text.slice(0, 84)}…` : prevPara.text}
                </button>
              )}

              <div className={`th-univ-focal-box ${isThisHanPlaying ? 'is-reciting' : ''}`}>
                {isThisHanPlaying && hanPlayback.activeG2p ? (
                  <div className="th-univ-focal-text is-live-clause" lang="zh-Hant">
                    {hanPlayback.activeG2p.tokens.map((tok, i) =>
                      tok.isGloss ? (
                        <span
                          key={i}
                          className={`han-ruby-gloss is-gloss-${tok.glossKind || 'editorial'}`}
                          data-gloss-kind={tok.glossKind || 'editorial'}
                          title={tok.glossTipZh}
                        >
                          {tok.glossLabel || tok.char}
                        </span>
                      ) : rubyMode !== 'off' &&
                        tok.isHan &&
                        tok.pinyinMarked &&
                        (rubyMode === 'all' || tok.isBuddhistOverride) ? (
                        <ruby
                          key={i}
                          className={tok.isBuddhistOverride ? 'han-ruby is-override' : 'han-ruby'}
                          title={tok.overrideNote || tok.pinyinMarked}
                        >
                          {tok.char}
                          <rt>{tok.pinyinMarked}</rt>
                        </ruby>
                      ) : (
                        <React.Fragment key={i}>{tok.char}</React.Fragment>
                      )
                    )}
                  </div>
                ) : currentPara ? (
                  <div className="th-univ-focal-text">
                    {canReciteHan && rubyMode !== 'off' ? (
                      <HanRubyParagraphText
                        text={
                          currentPara.text.length > 260
                            ? `${currentPara.text.slice(0, 260)}…`
                            : currentPara.text
                        }
                        mode={rubyMode}
                        unihanReady={unihanReady}
                      />
                    ) : currentPara.text.length > 340 ? (
                      `${currentPara.text.slice(0, 340)}…`
                    ) : (
                      currentPara.text
                    )}
                  </div>
                ) : null}
              </div>

              {nextPara && (
                <button
                  type="button"
                  className="th-univ-ghost-para is-next"
                  onClick={(e) => {
                    e.stopPropagation();
                    handleStepParagraph(1);
                  }}
                >
                  {nextPara.text.length > 84 ? `${nextPara.text.slice(0, 84)}…` : nextPara.text}
                </button>
              )}

              {paragraphs.length > 1 && (
                <div
                  className="th-univ-para-nav"
                  onClick={(e) => e.stopPropagation()}
                  onPointerDown={(e) => e.stopPropagation()}
                >
                  <button
                    type="button"
                    className="th-univ-step-btn"
                    disabled={clampedParaIdx <= 0}
                    onClick={() => handleStepParagraph(-1)}
                    aria-label="上一段原典"
                  >
                    <ChevronLeft size={14} />
                    <span>上一段</span>
                  </button>

                  <input
                    type="range"
                    className="th-univ-para-range"
                    aria-label="原典段落进度"
                    min={0}
                    max={Math.max(0, paragraphs.length - 1)}
                    value={clampedParaIdx}
                    onChange={(e) => {
                      const next = Number(e.target.value);
                      setFocusParaIdx(next);
                      if (isThisHanPlaying) startHanRecitationFrom(next);
                    }}
                  />

                  <span className="th-univ-para-counter">
                    {clampedParaIdx + 1} / {paragraphs.length} 段
                  </span>

                  <button
                    type="button"
                    className="th-univ-step-btn"
                    disabled={clampedParaIdx >= paragraphs.length - 1}
                    onClick={() => handleStepParagraph(1)}
                    aria-label="下一段原典"
                  >
                    <span>下一段</span>
                    <ChevronRight size={14} />
                  </button>
                </div>
              )}

              {hanPlayback.error && isThisHanActive && (
                <div className="th-univ-error-pill" onClick={(e) => e.stopPropagation()}>
                  <span>{hanPlayback.error}</span>
                  {isHanNeuralMode && (
                    <button
                      type="button"
                      className="th-univ-instant-btn"
                      onClick={() => hanSutraAudioEngine.setMode('instant-corrected-speech')}
                    >
                      切换极速审音
                    </button>
                  )}
                </div>
              )}
            </div>
          </>
        )}

        {/* High-Res Folio Lightbox Zoom Modal */}
        {zoomOpen && activeFolio && (
          <div
            className="th-univ-zoom-backdrop"
            role="dialog"
            aria-modal="true"
            aria-label={`高清放大查看 ${activeFolio.label}`}
            onClick={(e) => {
              e.stopPropagation();
              setZoomOpen(false);
            }}
            onWheel={(e) => {
              e.stopPropagation();
              if (e.ctrlKey || Math.abs(e.deltaY) > 0) {
                setZoomScale((prev) =>
                  Math.max(1, Math.min(4, Number((prev - e.deltaY * 0.0018).toFixed(2))))
                );
              }
            }}
          >
            <div className="th-univ-zoom-toolbar" onClick={(e) => e.stopPropagation()}>
              <span className="th-univ-zoom-title">
                {activeFolio.label} ({safeFolioIdx + 1}/{folios.length})
              </span>
              <div className="th-univ-zoom-btns">
                {folios.length > 1 && (
                  <>
                    <button
                      type="button"
                      className="th-univ-pill-btn"
                      onClick={() => handleStepFolio(-1)}
                      aria-label="上一张高清图"
                    >
                      <ChevronLeft size={14} />
                    </button>
                    <button
                      type="button"
                      className="th-univ-pill-btn"
                      onClick={() => handleStepFolio(1)}
                      aria-label="下一张高清图"
                    >
                      <ChevronRight size={14} />
                    </button>
                  </>
                )}
                {[1, 1.85, 2.8, 3.8].map((sc) => (
                  <button
                    key={sc}
                    type="button"
                    className={`th-univ-pill-btn ${Math.abs(zoomScale - sc) < 0.15 ? 'is-primary' : ''}`}
                    onClick={() => setZoomScale(sc)}
                  >
                    {sc}×
                  </button>
                ))}
                <button
                  type="button"
                  className="th-univ-pill-btn"
                  onClick={() => setZoomOpen(false)}
                  aria-label="关闭高清放大"
                >
                  <X size={14} />
                </button>
              </div>
            </div>
            <div className="th-univ-zoom-scroll" onClick={(e) => e.stopPropagation()}>
              <img
                src={activeFullEffectiveUrl}
                alt={activeFolio.label}
                referrerPolicy="no-referrer"
                style={{ transform: `scale(${zoomScale})` }}
                className="th-univ-zoom-img"
                onError={() => handleImageErrorWithProxyRetry(activeFullRawUrl)}
              />
            </div>
          </div>
        )}
      </div>
    );
  }
);
