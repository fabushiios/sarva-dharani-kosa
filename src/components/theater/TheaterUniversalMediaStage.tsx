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
  resolveTheaterCardKind,
  resolveTheaterCardMeta,
  type TheaterCardKind,
} from '../../core/theater/theaterCardKind';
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
  HAN_KOKORO_VOICES,
  type HanKokoroVoiceId,
} from '../../services/audio/chineseKokoroOnnxEngine';
import {
  hanSutraAudioEngine,
  type HanSutraAudioMode,
  type HanSutraParagraphInput,
  type HanSutraPlaybackState,
} from '../../services/audio/hanSutraAudioEngine';
import { sanskritAudioEngine } from '../../services/audio/sanskritAudioEngine';
import { HanRubyParagraphText, type HanRubyMode } from '../reader/HanSutraRecitationBar';

const HAN_CHAR_RE = /[\u3400-\u9FFF\uF900-\uFAFF]/;
const SLIDESHOW_INTERVAL_MS = 4800;
const AUTO_READ_INTERVAL_MS = 4200;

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

    const [loadedSource, setLoadedSource] = useState<UniversalLoadedSource | null>(null);
    const [loadingSource, setLoadingSource] = useState<boolean>(false);
    const [sourceError, setSourceError] = useState<string | null>(null);
    const [reloadNonce, setReloadNonce] = useState<number>(0);

    // Sub-mode toggle inside the card (e.g. flip an image-folio card to read its text/annotations, or vice versa)
    const [viewSubMode, setViewSubMode] = useState<'media' | 'text'>(() =>
      baseKind === 'image-folio' ? 'media' : 'text'
    );

    // Folio gallery state
    const [folioIdx, setFolioIdx] = useState<number>(0);
    const [slideshowPlaying, setSlideshowPlaying] = useState<boolean>(false);
    const [zoomOpen, setZoomOpen] = useState<boolean>(false);
    const [zoomScale, setZoomScale] = useState<number>(1);
    const [brokenImageUrls, setBrokenImageUrls] = useState<ReadonlySet<string>>(() => new Set());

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

    // Reset state cleanly whenever the user swipes to a new Douyin Video Card
    useEffect(() => {
      setLoadedSource(null);
      setSourceError(null);
      setFolioIdx(0);
      setFocusParaIdx(0);
      setSlideshowPlaying(false);
      setAutoReadPlaying(false);
      setZoomOpen(false);
      setZoomScale(1);
      setBrokenImageUrls(new Set());
      setViewSubMode(baseKind === 'image-folio' ? 'media' : 'text');

      // Stop any previous card's Han recitation cleanly on swipe
      if (hanSutraAudioEngine.getState().isPlaying) {
        hanSutraAudioEngine.stop();
      }
      return () => {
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
          // If an image-folio entry returned real folios, start gentle slideshow preview automatically
          if (baseKind === 'image-folio' && res.folios && res.folios.length > 0) {
            setViewSubMode('media');
          } else if (baseKind === 'image-folio' && (!res.folios || res.folios.length === 0)) {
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
    }, [entry, baseKind, reloadNonce]);

    const folios: readonly FolioPreviewItem[] = useMemo(() => {
      return (loadedSource?.folios || []).filter((f) => Boolean(f.imageUrl));
    }, [loadedSource]);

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

    const isShowingFolioGallery = viewSubMode === 'media' && (baseKind === 'image-folio' || folios.length > 0);

    const isThisHanActive = hanPlayback.scriptureId === entry.id;
    const isThisHanPlaying = isThisHanActive && hanPlayback.isPlaying;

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

    // Slideshow timer for Image Folio Douyin Video Cards
    useEffect(() => {
      if (!slideshowPlaying || !isShowingFolioGallery || folios.length <= 1 || zoomOpen) return;
      const timer = window.setInterval(() => {
        setFolioIdx((prev) => {
          if (prev + 1 < folios.length) return prev + 1;
          if (autoAdvance && onNaturalComplete) {
            setSlideshowPlaying(false);
            window.setTimeout(() => onNaturalComplete(), 250);
            return prev;
          }
          return 0;
        });
      }, SLIDESHOW_INTERVAL_MS);
      return () => window.clearInterval(timer);
    }, [slideshowPlaying, isShowingFolioGallery, folios.length, zoomOpen, autoAdvance, onNaturalComplete]);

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
          setSlideshowPlaying((v) => !v);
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

      // Non-Chinese / non-mantra primary source text: toggle timed teleprompter playback
      setAutoReadPlaying((v) => !v);
    }, [
      isShowingFolioGallery,
      folios.length,
      canReciteHan,
      isThisHanPlaying,
      startHanRecitationFrom,
      focusParaIdx,
    ]);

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

    const handleStepFolio = useCallback(
      (delta: number) => {
        if (folios.length <= 1) return;
        setFolioIdx((prev) => (prev + delta + folios.length) % folios.length);
      },
      [folios.length]
    );

    const handleCycleRubyMode = useCallback(() => {
      setRubyMode((prev) => (prev === 'overrides' ? 'all' : prev === 'all' ? 'off' : 'overrides'));
    }, []);

    const handleExportWav = useCallback(async () => {
      if (exportingWav) return;
      setExportingWav(true);
      try {
        if (!isThisHanActive) {
          // Ensure engine knows the current paragraph before exporting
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

    // Live G2P analysis for current Classical Chinese focal clause (shown with Ruby +审音 chips)
    const focalHanG2p: BuddhistG2pResult | null = useMemo(() => {
      if (isThisHanActive && hanPlayback.activeG2p) {
        return hanPlayback.activeG2p;
      }
      if (!canReciteHan || !currentPara || rubyMode === 'off') return null;
      void unihanReady;
      // Keep preview crisp on ultra-long paragraphs by highlighting the opening 64 chars if not actively reciting
      const preview =
        currentPara.text.length > 140 ? `${currentPara.text.slice(0, 140)}…` : currentPara.text;
      return analyzeBuddhistChineseG2p(preview);
    }, [isThisHanActive, hanPlayback.activeG2p, canReciteHan, currentPara, rubyMode, unihanReady]);

    const activeFolio = folios[Math.min(folioIdx, Math.max(0, folios.length - 1))] || null;
    const isActiveFolioBroken = activeFolio ? brokenImageUrls.has(activeFolio.imageUrl) : false;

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

    return (
      <div
        id="theater-universal-media-stage"
        className={`th-univ-stage is-kind-${effectiveKindAttr}`}
        data-universal-stage-kind={effectiveKindAttr}
        onClick={(e) => {
          e.stopPropagation();
          handleTogglePrimaryPlay();
        }}
      >
        {/* Top Floating Glass Control Ribbon */}
        <div
          className="th-univ-top-controls"
          onClick={(e) => e.stopPropagation()}
          onPointerDown={(e) => e.stopPropagation()}
        >
          <span className={`th-univ-mode-badge is-${effectiveKindAttr}`}>
            {effectiveKindAttr === 'image-folio' ? (
              <ImageIcon size={12} aria-hidden="true" />
            ) : effectiveKindAttr === 'han-sutra' ? (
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

          {/* Switch between Folio Gallery <-> Original Text & Notes when folios exist or entry is an image-folio record */}
          {(folios.length > 0 || baseKind === 'image-folio') && (
            <button
              type="button"
              id="th-univ-toggle-folio-text"
              className={`th-univ-pill-btn ${isShowingFolioGallery ? 'is-active' : ''}`}
              onClick={() => setViewSubMode((m) => (m === 'media' ? 'text' : 'media'))}
            >
              {isShowingFolioGallery ? (
                <>
                  <FileText size={12} aria-hidden="true" />
                  <span>查看原典叙录 ({paragraphs.length})</span>
                </>
              ) : (
                <>
                  <ImageIcon size={12} aria-hidden="true" />
                  <span>{folios.length > 0 ? `高清图卷 (${folios.length}幅)` : '返回图卷画廊'}</span>
                </>
              )}
            </button>
          )}

          {/* Han Sutra Ruby & 48kHz Neural Recitation Controls */}
          {!isShowingFolioGallery && canReciteHan && (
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
                <option value="neural-kokoro-48k">48kHz 神经正音</option>
                <option value="neural-kokoro-hall">禅堂共鸣</option>
                <option value="instant-corrected-speech">极速审音(免下载)</option>
              </select>

              <select
                className="th-univ-select"
                aria-label="汉文诵读音色"
                value={hanPlayback.voice}
                onChange={(e) => hanSutraAudioEngine.setVoice(e.target.value as HanKokoroVoiceId)}
              >
                {HAN_KOKORO_VOICES.map((v) => (
                  <option key={v.id} value={v.id}>
                    {v.shortLabel}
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

          {/* Slideshow / Zoom Controls for Image Folio Gallery */}
          {isShowingFolioGallery && (
            <>
              {folios.length > 1 && (
                <button
                  type="button"
                  id="th-univ-slideshow-btn"
                  className={`th-univ-pill-btn is-primary ${slideshowPlaying ? 'is-playing' : ''}`}
                  onClick={() => setSlideshowPlaying((v) => !v)}
                >
                  {slideshowPlaying ? (
                    <Pause size={12} aria-hidden="true" />
                  ) : (
                    <Play size={12} fill="currentColor" aria-hidden="true" />
                  )}
                  <span>{slideshowPlaying ? '暂停画卷' : '幻灯放映'}</span>
                </button>
              )}
              {activeFolio && !isActiveFolioBroken && (
                <button
                  type="button"
                  className="th-univ-pill-btn"
                  onClick={() => {
                    setZoomScale(1.65);
                    setZoomOpen(true);
                  }}
                >
                  <ZoomIn size={12} aria-hidden="true" />
                  <span>高清放大</span>
                </button>
              )}
              {activeFolio?.viewerUrl && (
                <a
                  href={activeFolio.viewerUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="th-univ-pill-btn"
                >
                  <ExternalLink size={12} aria-hidden="true" />
                  <span>馆藏原卷</span>
                </a>
              )}
            </>
          )}

          {/* Auto-read toggle for non-Chinese primary texts */}
          {!isShowingFolioGallery && !canReciteHan && paragraphs.length > 1 && (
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

        {/* First-time 18.6 MB VITS ONNX model download progress bar */}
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
                  ? '正在初始化 18.6MB 48kHz 古汉正音神经引擎（VITS）…'
                  : `首次下载 18.6MB 古汉正音神经模型 ${mp.percent}%${
                      mp.totalBytes > 0 ? ` (${loadedMB}/${totalMB} MB)` : ''
                    } · 缓存后永久秒开`}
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

        {/* MAIN CENTER BODY: Either Fullscreen IIIF Folio Gallery OR Synchronized Original Text Stage */}
        {isShowingFolioGallery ? (
          <div className="th-univ-folio-viewport">
            {loadingSource && folios.length === 0 ? (
              <div className="th-univ-loading-card">
                <Loader2 size={24} className="spin-icon" />
                <span>正在从 {dbMeta.shortLabelZh} 加载高清 IIIF 图卷…</span>
              </div>
            ) : activeFolio && !isActiveFolioBroken ? (
              <div className="th-univ-folio-canvas">
                {folios.length > 1 && (
                  <button
                    type="button"
                    className="th-univ-folio-arrow is-prev"
                    onClick={(e) => {
                      e.stopPropagation();
                      handleStepFolio(-1);
                    }}
                    aria-label="上一幅图卷"
                  >
                    <ChevronLeft size={22} />
                  </button>
                )}

                <figure className="th-univ-folio-figure">
                  <img
                    key={activeFolio.imageUrl}
                    src={activeFolio.imageUrl}
                    alt={activeFolio.label || titleInfo.shortTitle}
                    className={`th-univ-folio-hero-img ${slideshowPlaying ? 'is-ken-burns' : ''}`}
                    onError={() => {
                      setBrokenImageUrls((prev) => {
                        const next = new Set(prev);
                        next.add(activeFolio.imageUrl);
                        return next;
                      });
                    }}
                  />
                  <figcaption className="th-univ-folio-caption">
                    <span className="th-univ-folio-counter">
                      第 {folioIdx + 1} / {folios.length} 幅
                    </span>
                    <span className="th-univ-folio-label">{activeFolio.label}</span>
                    {activeFolio.captionZh && (
                      <span className="th-univ-folio-note">{activeFolio.captionZh}</span>
                    )}
                  </figcaption>
                </figure>

                {folios.length > 1 && (
                  <button
                    type="button"
                    className="th-univ-folio-arrow is-next"
                    onClick={(e) => {
                      e.stopPropagation();
                      handleStepFolio(1);
                    }}
                    aria-label="下一幅图卷"
                  >
                    <ChevronRight size={22} />
                  </button>
                )}

                {folios.length > 1 && (
                  <div
                    className="th-univ-folio-filmstrip"
                    onClick={(e) => e.stopPropagation()}
                    onPointerDown={(e) => e.stopPropagation()}
                  >
                    {folios.slice(0, 24).map((f, idx) => (
                      <button
                        key={`${f.imageUrl}-${idx}`}
                        type="button"
                        className={`th-univ-filmstrip-item ${idx === folioIdx ? 'is-active' : ''}`}
                        onClick={() => setFolioIdx(idx)}
                        title={f.label}
                      >
                        <img src={f.imageUrl} alt={f.label} loading="lazy" />
                        <span>{idx + 1}</span>
                      </button>
                    ))}
                  </div>
                )}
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
                    onClick={() => setReloadNonce((n) => n + 1)}
                  >
                    <RotateCcw size={13} />
                    <span>重试加载 IIIF 图卷</span>
                  </button>
                </div>
              </div>
            )}
          </div>
        ) : (
          /* SYNCHRONIZED ORIGINAL-TEXT DOUYIN TELEPROMPTER STAGE */
          <div className="th-univ-text-viewport" lang={textLangAttr}>
            {/* Subtle status whisper */}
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

            {/* Buddhist 审音 calibration chips for current clause */}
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

            {/* Prev Ghost Paragraph */}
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

            {/* Center Focal Original Text Spotlight */}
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

            {/* Next Ghost Paragraph */}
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

            {/* Paragraph Stepper & Scrubber Bar */}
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
          >
            <div className="th-univ-zoom-toolbar" onClick={(e) => e.stopPropagation()}>
              <span>{activeFolio.label}</span>
              <div className="th-univ-zoom-btns">
                {[1, 1.65, 2.4].map((sc) => (
                  <button
                    key={sc}
                    type="button"
                    className={`th-univ-pill-btn ${zoomScale === sc ? 'is-primary' : ''}`}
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
                src={activeFolio.fullImageUrl || activeFolio.imageUrl}
                alt={activeFolio.label}
                style={{ transform: `scale(${zoomScale})` }}
                className="th-univ-zoom-img"
              />
            </div>
          </div>
        )}
      </div>
    );
  }
);
