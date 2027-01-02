import React, {
  useState,
  useEffect,
  useMemo,
  useRef,
  useCallback,
  useDeferredValue,
  startTransition,
  Suspense,
} from 'react';
import {
  Play,
  Square,
  Bookmark,
  ShieldCheck,
  Sparkles,
  Download,
  FileAudio,
  SlidersHorizontal,
  Loader2,
  BookOpen,
  Share2,
  ScrollText,
  Info,
  ArrowLeft,
  Link2,
  ArrowUpRight,
  Database,
  PanelRight,
  AlignJustify,
  LayoutList,
  X,
  RotateCcw,
  ChevronLeft,
  ChevronRight,
} from 'lucide-react';
import type {
  ActiveWorkspaceTab,
  DharaniEntry,
  ScriptVisibilityConfig,
} from '../../types/kosaTypes';
import type { CanonCatalogItem } from '../../core/canon/canonLibraryTypes';
import { getEffectiveEntryVerseCount } from '../../core/corpus/catalogIndexTypes';
import {
  isProgrammaticEngineMode,
  sanskritAudioEngine,
  type AudioEngineMode,
  type PlaybackState,
} from '../../services/audio/sanskritAudioEngine';
import { ProgrammaticArticulationTuner } from '../audio/ProgrammaticArticulationTuner';
import { useDharaniAudioExport } from '../../services/audio/dharaniAudioExportStore';
import { FullDharaniSummaryCard } from './FullDharaniSummaryCard';
import { VerseBlock } from './VerseBlock';
import { RecitationFlashcardStage } from '../recitation/RecitationFlashcardStage';
import { collectEntrySources } from '../../core/sources/entrySources';
import {
  extractSutraChapters,
  type SutraChapter,
  type SutraChapterMantra,
} from '../../core/theater/sutraChapters';
import type { ProgressiveHydrationStatus } from '../../core/theater/theaterEntryHydrator';
import {
  getDatabaseMeta,
  resolveEntryDatabaseId,
} from '../../core/databases/databaseCatalog';
import {
  canChantDharaniEntry,
  hasEntryCompleteOriginalSanskrit,
  isClassicalChineseOnlyEntry,
  isFangshanReconstructedChantableEntry,
  resolveEntryScriptLayerPresence,
} from '../../core/provenance/fieldProvenance';
import {
  findBacklinksForSanskritEntry,
  findSanskritLinksForEntry,
  type MantraBacklink,
  type MantraWikiLink,
} from '../../core/links/mantraWikiLinkEngine';
import {
  findMeritWikiLinksForEntry,
  lookupOwnMeritProfile,
  resolveMeritWikiLinksOnDemand,
  type MeritWikiLink,
} from '../../core/links/meritWikiLinkEngine';
import {
  getActiveScrollContainer,
  scrollToReaderElement,
} from '../../core/dom/scrollUtils';
import { normalizeRareCharsForOsFilename } from '../../core/share/filenameSanitizer';
import * as meritsServiceModule from '../../services/corpus/meritsService';
import {
  MERIT_TARGET_OBJECTS,
  formatMeritProvenanceLabel,
  loadMeritsEntry,
  lookupFullMerit,
  type MeritEvidenceQuote,
  type MeritObjectSummary,
  type MeritTargetObject,
  type MeritsIndexPayload,
  type ScriptureMeritProfile,
} from '../../services/corpus/meritsService';
import {
  loadUniversalOriginalSource,
  type UniversalLoadedSource,
} from '../../services/sources/universalSourceService';
import {
  MERIT_TARGET_OBJECT_LABELS,
  findMeritMatchesInParagraphs,
  formatMeritArchetypeLabel,
  formatMeritTargetObjectLabel,
  type MeritJumpTarget,
} from '../../core/merits/meritHighlighter';
import {
  PROGRAMMATIC_MERIT_ENGINE_MODEL,
  SHARED_COMPENDIUM_CIDS,
  extractBareCbetaId,
  recognizeLiveScriptureMerits,
} from '../../core/merits/programmaticMeritEngine';
import {
  READING_MODES,
  extractReaderDisplayTitle,
  resolveEffectiveScriptConfig,
  type CompanionTab,
  type ReaderViewLayout,
  type ReadingMode,
} from '../../core/reader/readingPresentation';
import { ReaderCompanionDrawer } from './ReaderCompanionDrawer';
import {
  loadChantSoftGuide,
  loadReaderViewLayout,
  loadReadingMode,
  saveChantSoftGuide,
  saveReaderViewLayout,
  saveReadingMode,
} from '../../services/storage/storageService';
import { lazyWithRetry } from '../../core/network/chunkLoadRecovery';

const CbetaSiddhamInterlinearView = lazyWithRetry(() =>
  import('./CbetaSiddhamInterlinearView').then((m) => ({
    default: m.CbetaSiddhamInterlinearView,
  }))
);
const AuthoritativeSourceModal = lazyWithRetry(() =>
  import('./AuthoritativeSourceModal').then((m) => ({
    default: m.AuthoritativeSourceModal,
  }))
);
const OriginalFullTextModal = lazyWithRetry(() =>
  import('./OriginalFullTextModal').then((m) => ({
    default: m.OriginalFullTextModal,
  }))
);
const InlineOriginalTextPanel = lazyWithRetry(() =>
  import('./InlineOriginalTextPanel').then((m) => ({
    default: m.InlineOriginalTextPanel,
  }))
);
const DharaniShareModal = lazyWithRetry(() =>
  import('../share/DharaniShareModal').then((m) => ({
    default: m.DharaniShareModal,
  }))
);

type MeritsServiceWithBuckets = typeof meritsServiceModule & {
  loadMeritProfileForEntry?: (entry: DharaniEntry) => Promise<ScriptureMeritProfile | null>;
};

export interface ReaderNavigationRequest {
  target: 'hero' | 'dharani' | 'original' | 'summary' | 'interlinear' | 'merits' | 'concordance' | 'verse';
  verseArrayIndex?: number;
  /** Optional merit object filter to pre-apply when landing on the `merits` tab */
  meritObjectFilter?: MeritTargetObject | 'ALL';
  /** Optional specific sub-entity name filter to pre-apply when landing on the `merits` tab */
  meritNameFilter?: string | 'ALL';
  /** Optional exact paragraph highlight target when landing on the `original` tab from a smart-linked merit quote */
  meritJumpTarget?: { paraIndex: number; start?: number; end?: number };
  nonce: number;
}

export type ReaderParallelTab = 'dharani' | 'original' | 'interlinear' | 'merits' | 'notes';

export interface WikiLinkReturnTarget {
  label: string;
  codeId?: string;
}

interface DharaniReaderProps {
  entry: DharaniEntry;
  allEntries?: DharaniEntry[];
  canonCatalog?: CanonCatalogItem[];
  scriptConfig: ScriptVisibilityConfig;
  onScriptConfigChange: (cfg: ScriptVisibilityConfig) => void;
  isBookmarked: boolean;
  onToggleBookmark: () => void;
  playbackState: PlaybackState;
  onPlayAllVerses: () => void;
  onStopPlayback: () => void;
  onPlaySingleVerse: (verseArrayIdx: number) => void;
  onPlaySingleSyllable: (iastSyl: string) => void;
  onNavigateTab?: (tab: ActiveWorkspaceTab) => void;
  navigationRequest?: ReaderNavigationRequest | null;
  onRequestShare?: (entry: DharaniEntry, initialVerseIndex?: number | null) => void;
  onAskBuddhistAi?: (entry: DharaniEntry) => void;
  onOpenWikiLinkEntry?: (targetEntry: DharaniEntry) => void;
  onOpenWikiLinkCanon?: (item: CanonCatalogItem) => void;
  onOpenWikiLinkMeritTarget?: (link: MeritWikiLink) => void;
  onOpenWikiLinkMeritQuote?: (link: MeritWikiLink, quote: MeritEvidenceQuote) => void;
  wikiLinkReturnTarget?: WikiLinkReturnTarget | null;
  onReturnFromWikiLink?: () => void;
  /** Optional preloaded merits index for deterministic SSR / unit tests */
  initialMeritIndex?: MeritsIndexPayload | null;
  /** Optional initial active tab for deterministic SSR / unit tests */
  initialParallelTab?: ReaderParallelTab;
  /** Controlled companion drawer open state (for 3-zone grid coordination with App) */
  companionOpen?: boolean;
  onCompanionOpenChange?: (open: boolean) => void;
  theme?: 'light' | 'dark';
  /** Optional initial recitation mode for deterministic SSR / unit tests */
  initialRecitationMode?: boolean;
  /** Progressive full-text hydration status for ultra-long GRETIL scriptures */
  progressiveHydrationStatus?: ProgressiveHydrationStatus;
  /** Full canonical clause count when progressively hydrating (e.g. 8,708 for Gaṇḍavyūha) */
  expectedTotalVerses?: number;
  /** Retry callback when GRETIL full-text fetch fails or times out */
  onRetryProgressiveHydration?: () => void;
}

const SCRIPT_LAYER_CHECKS: Array<{ key: keyof ScriptVisibilityConfig; label: string }> = [
  { key: 'showFullCombinedSummary', label: '全咒合并总览' },
  { key: 'showSiddham', label: '悉昙梵字' },
  { key: 'showModernPhoneticZh', label: '梵音拼读' },
  { key: 'showDevanagari', label: '天城梵文' },
  { key: 'showIast', label: '梵文 IAST' },
  { key: 'showClassicalZh', label: '古汉语音译' },
  { key: 'showProsodyMeter', label: '逐音节轻重律跟读卡' },
  { key: 'showMeaningZh', label: '汉文释义' },
  { key: 'showMeaningEn', label: '英文释义' },
  { key: 'showWordGloss', label: '逐词词根解析' },
  { key: 'showIpa', label: '国际音标 IPA' },
  { key: 'hideDerivedReference', label: '仅显示数据库原有内容' },
  { key: 'showRainbowLineGuide', label: '柔纹/彩虹防串行' },
];

function truncateCodePoints(text: string, maxCp: number, withEllipsis = true): string {
  const cps = Array.from(text || '');
  if (cps.length <= maxCp) return text || '';
  const sliced = cps.slice(0, maxCp).join('');
  return withEllipsis ? `${sliced}…` : sliced;
}

const DharaniReaderInner: React.FC<DharaniReaderProps> = ({
  entry,
  allEntries = [],
  canonCatalog = [],
  scriptConfig,
  onScriptConfigChange,
  isBookmarked,
  onToggleBookmark,
  playbackState,
  onPlayAllVerses,
  onStopPlayback,
  onPlaySingleVerse,
  onPlaySingleSyllable,
  navigationRequest = null,
  onRequestShare,
  onAskBuddhistAi,
  onOpenWikiLinkEntry,
  onOpenWikiLinkCanon,
  onOpenWikiLinkMeritTarget,
  onOpenWikiLinkMeritQuote,
  wikiLinkReturnTarget = null,
  onReturnFromWikiLink,
  initialMeritIndex,
  initialParallelTab,
  companionOpen: controlledCompanionOpen,
  onCompanionOpenChange,
  theme,
  initialRecitationMode = false,
  progressiveHydrationStatus = 'idle',
  expectedTotalVerses,
  onRetryProgressiveHydration,
}) => {
  const isCanonSutra = entry.id.startsWith('canon-scripture-');
  const hasDharani = entry.verses.length > 0;
  const displayTotalVerseCount = Math.max(
    getEffectiveEntryVerseCount(entry),
    expectedTotalVerses ?? 0
  );
  const resolvedTheme: 'light' | 'dark' =
    theme ??
    (typeof document !== 'undefined' &&
    document.documentElement.getAttribute('data-theme') === 'dark'
      ? 'dark'
      : 'light');
  const [recitationMode, setRecitationMode] = useState<boolean>(Boolean(initialRecitationMode));
  const hasCompleteSanskrit = useMemo(() => hasEntryCompleteOriginalSanskrit(entry), [entry]);
  const isFangshanReconstructed = useMemo(
    () => isFangshanReconstructedChantableEntry(entry),
    [entry]
  );
  const canChant = useMemo(() => canChantDharaniEntry(entry), [entry]);
  const isChineseOnly = useMemo(() => isClassicalChineseOnlyEntry(entry), [entry]);
  const entryScriptLayerPresence = useMemo(
    () =>
      resolveEntryScriptLayerPresence(entry.verses, {
        includeLexiconMeaningFallback: true,
      }),
    [entry.verses]
  );
  const dbId = useMemo(() => resolveEntryDatabaseId(entry), [entry]);
  const dbMeta = useMemo(() => getDatabaseMeta(dbId), [dbId]);
  const displayTitle = useMemo(() => extractReaderDisplayTitle(entry.titleZh), [entry.titleZh]);

  const [readingMode, setReadingModeState] = useState<ReadingMode>(() => loadReadingMode());
  const [viewLayout, setViewLayoutState] = useState<ReaderViewLayout>(() => loadReaderViewLayout());
  const [chantSoftGuide, setChantSoftGuideState] = useState<boolean>(() => loadChantSoftGuide());
  const [manualLayerOverrides, setManualLayerOverrides] = useState<Partial<ScriptVisibilityConfig>>(
    {}
  );
  const [internalCompanionOpen, setInternalCompanionOpen] = useState<boolean>(false);
  const [companionTab, setCompanionTab] = useState<CompanionTab>('merits');
  const companionOpen =
    controlledCompanionOpen !== undefined ? controlledCompanionOpen : internalCompanionOpen;
  const setCompanionOpen = useCallback(
    (next: boolean) => {
      if (controlledCompanionOpen === undefined) {
        setInternalCompanionOpen(next);
      }
      onCompanionOpenChange?.(next);
    },
    [controlledCompanionOpen, onCompanionOpenChange]
  );

  const openCompanionOnTab = useCallback(
    (tab: CompanionTab) => {
      setCompanionTab(tab);
      setCompanionOpen(true);
    },
    [setCompanionOpen]
  );

  const handleSelectReadingMode = useCallback(
    (nextMode: ReadingMode) => {
      setReadingModeState(nextMode);
      saveReadingMode(nextMode);
      setManualLayerOverrides({});
      if (
        nextMode === 'study' &&
        typeof window !== 'undefined' &&
        window.innerWidth >= 1220 &&
        !companionOpen
      ) {
        setCompanionOpen(true);
      }
    },
    [companionOpen, setCompanionOpen]
  );

  const handleSelectViewLayout = useCallback((nextLayout: ReaderViewLayout) => {
    setViewLayoutState(nextLayout);
    saveReaderViewLayout(nextLayout);
  }, []);

  const handleToggleSoftGuide = useCallback(() => {
    setChantSoftGuideState((prev) => {
      const next = !prev;
      saveChantSoftGuide(next);
      setManualLayerOverrides((ov) => ({ ...ov, showRainbowLineGuide: next }));
      return next;
    });
  }, []);

  const effectiveScriptConfig = useMemo<ScriptVisibilityConfig>(
    () =>
      resolveEffectiveScriptConfig(
        readingMode,
        scriptConfig,
        chantSoftGuide,
        manualLayerOverrides
      ),
    [readingMode, scriptConfig, chantSoftGuide, manualLayerOverrides]
  );

  const deferredAllEntries = useDeferredValue(allEntries);
  const deferredCanonCatalog = useDeferredValue(canonCatalog);

  const entrySources = useMemo(() => collectEntrySources(entry), [entry]);
  const firstReadableSource = useMemo(
    () => entrySources.find((s) => s.exists) ?? entrySources[0] ?? null,
    [entrySources]
  );
  const hasReadableSource = entrySources.length > 0;

  // CBETA Canon sutras ALWAYS open directly to their authentic original sutra text (`original`)
  const defaultParallelTab: ReaderParallelTab =
    isCanonSutra
      ? hasReadableSource
        ? 'original'
        : hasDharani
          ? 'dharani'
          : 'notes'
      : hasDharani
        ? 'dharani'
        : hasReadableSource
          ? 'original'
          : 'notes';

  const [activeParallelTab, setActiveParallelTab] = useState<ReaderParallelTab>(
    initialParallelTab ?? defaultParallelTab
  );
  const [showProvenanceModal, setShowProvenanceModal] = useState(false);
  const [showFullTextModal, setShowFullTextModal] = useState(false);
  const [localShareTargetVerse, setLocalShareTargetVerse] = useState<{
    open: boolean;
    verseIdx: number | null;
  }>({ open: false, verseIdx: null });
  const meritIndex = initialMeritIndex ?? null;
  const [singleEntryMeritState, setSingleEntryMeritState] = useState<{
    entryId: string;
    profile: ScriptureMeritProfile | null;
  } | null>(null);
  const [onDemandLinkedMerits, setOnDemandLinkedMerits] = useState<{
    entryId: string;
    links: MeritWikiLink[];
  } | null>(null);
  const [cbetaFallbackMeritState, setCbetaFallbackMeritState] = useState<{
    canonId: string;
    profile: ScriptureMeritProfile | null;
  } | null>(null);
  const [meritJumpTarget, setMeritJumpTarget] = useState<MeritJumpTarget | null>(null);
  const [meritOrigState, setMeritOrigState] = useState<{
    entryId: string;
    source: UniversalLoadedSource;
  } | null>(null);
  const meritOrigSource = meritOrigState?.entryId === entry.id ? meritOrigState.source : null;
  const [meritOrigLoadStatus, setMeritOrigLoadStatus] = useState<
    'idle' | 'loading' | 'loaded' | 'error'
  >('idle');
  const [loadingMeritSentences, setLoadingMeritSentences] = useState<boolean>(false);
  const [showAllMeritSentences, setShowAllMeritSentences] = useState<boolean>(false);
  const [activeMeritObjectFilter, setActiveMeritObjectFilter] = useState<
    MeritTargetObject | 'ALL'
  >('ALL');
  const [activeMeritNameFilter, setActiveMeritNameFilter] = useState<string | 'ALL'>('ALL');
  const [selectedLinkedMeritIdx, setSelectedLinkedMeritIdx] = useState<number>(0);
  const [activeLinkedSubEntityFilter, setActiveLinkedSubEntityFilter] = useState<string | 'ALL'>(
    'ALL'
  );
  const [showAllLinkedMeritQuotes, setShowAllLinkedMeritQuotes] = useState<boolean>(false);
  const [pendingScrollTarget, setPendingScrollTarget] = useState<{
    elementId: string;
    behavior?: ScrollBehavior;
    topGap: number;
    highlight?: boolean;
    nonce: number;
  } | null>(null);
  const moreMenuRef = useRef<HTMLDetailsElement | null>(null);

  // Load ONLY this entry's single ~380 KB merit bucket on demand (zero eager 22.80 MiB index download on boot!)
  useEffect(() => {
    if (initialMeritIndex !== undefined || meritIndex !== null) return;
    const svc = meritsServiceModule as MeritsServiceWithBuckets;
    if (typeof svc.loadMeritProfileForEntry !== 'function') return;
    let cancelled = false;
    const targetId = entry.id;
    svc
      .loadMeritProfileForEntry(entry)
      .then((profile) => {
        if (!cancelled) {
          setSingleEntryMeritState({ entryId: targetId, profile });
        }
      })
      .catch(() => {
        if (!cancelled) {
          setSingleEntryMeritState({ entryId: targetId, profile: null });
        }
      });
    return () => {
      cancelled = true;
    };
  }, [initialMeritIndex, meritIndex, entry]);

  // Resolve cross-scripture wiki-link merits lazily via compact merits-meta-v2 + matched ~380 KB buckets ONLY
  // after singleEntryMeritState has settled with !profile?.hasMerits (0 fetches to the 22.80 MiB monolith!)
  useEffect(() => {
    if (initialMeritIndex !== undefined || meritIndex !== null) return;
    const needsMeritLinks =
      activeParallelTab === 'merits' ||
      activeParallelTab === 'notes' ||
      (companionOpen && (companionTab === 'merits' || companionTab === 'links'));
    if (!needsMeritLinks) return;
    if (singleEntryMeritState?.entryId !== entry.id) return;
    if (singleEntryMeritState.profile?.hasMerits) return;
    let cancelled = false;
    const targetId = entry.id;
    resolveMeritWikiLinksOnDemand({
      entry,
      canonCatalog: deferredCanonCatalog,
      allEntries: deferredAllEntries,
      limit: 6,
    })
      .then((links) => {
        if (!cancelled) {
          setOnDemandLinkedMerits({ entryId: targetId, links });
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [
    initialMeritIndex,
    meritIndex,
    activeParallelTab,
    companionOpen,
    companionTab,
    singleEntryMeritState,
    entry,
    deferredCanonCatalog,
    deferredAllEntries,
  ]);

  useEffect(() => {
    if (typeof document === 'undefined') return;
    const handleOutsideClick = (ev: MouseEvent) => {
      if (moreMenuRef.current?.open && !moreMenuRef.current.contains(ev.target as Node)) {
        moreMenuRef.current.open = false;
      }
    };
    const handleKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape' && moreMenuRef.current?.open) {
        moreMenuRef.current.open = false;
      }
    };
    document.addEventListener('mousedown', handleOutsideClick);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handleOutsideClick);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, []);

  const closeMoreMenu = () => {
    if (moreMenuRef.current) {
      moreMenuRef.current.open = false;
    }
  };

  const staticMeritProfile = useMemo(() => {
    if (meritIndex) return lookupOwnMeritProfile(meritIndex, entry);
    if (singleEntryMeritState?.entryId === entry.id) return singleEntryMeritState.profile;
    return null;
  }, [meritIndex, singleEntryMeritState, entry]);

  const activeMeritSourceId = firstReadableSource?.id ?? entry.provenance.cbetaId ?? entry.id;
  const activeMeritSourceLang =
    meritOrigSource?.lang === 'zh-Hant' ? 'lzh' : meritOrigSource?.lang;
  const canLiveRecognizeOwnScripture = useMemo(() => {
    const isCanonSutra = entry.id.startsWith('canon-scripture-');
    if (isCanonSutra || staticMeritProfile?.hasMerits) return true;
    const bareCid = extractBareCbetaId(firstReadableSource?.id ?? entry.provenance.cbetaId);
    if (bareCid && SHARED_COMPENDIUM_CIDS.has(bareCid)) return false;
    return Boolean(
      firstReadableSource?.exists &&
        (firstReadableSource.kind === 'cbeta' ||
          firstReadableSource.kind === 'canon-gz' ||
          firstReadableSource.kind === 'gretil') &&
        entry.verses.length === 0
    );
  }, [entry.id, entry.verses.length, entry.provenance.cbetaId, firstReadableSource, staticMeritProfile?.hasMerits]);

  const liveReaderMeritRecognition = useMemo(() => {
    if (!meritOrigSource || !canLiveRecognizeOwnScripture) return null;
    return recognizeLiveScriptureMerits(meritOrigSource.paragraphs, {
      sourceId: activeMeritSourceId,
      title: meritOrigSource.title || entry.titleZh,
      sourceLang: activeMeritSourceLang,
      staticProfile: staticMeritProfile,
    });
  }, [
    meritOrigSource,
    canLiveRecognizeOwnScripture,
    activeMeritSourceId,
    activeMeritSourceLang,
    entry.titleZh,
    staticMeritProfile,
  ]);

  const meritProfile = useMemo(() => {
    if (
      liveReaderMeritRecognition &&
      (liveReaderMeritRecognition.profile.hasMerits ||
        liveReaderMeritRecognition.profile.provenance === 'rule-non-merit-genre')
    ) {
      return liveReaderMeritRecognition.profile;
    }
    return staticMeritProfile;
  }, [liveReaderMeritRecognition, staticMeritProfile]);

  const meritSummaryZh = meritProfile?.shortSummaryZh || meritProfile?.summaryZh || '';
  const meritModelLabel =
    meritProfile?.modelUsed || meritProfile?.model || PROGRAMMATIC_MERIT_ENGINE_MODEL;

  const linkedMerits = useMemo<MeritWikiLink[]>(() => {
    if (meritProfile?.hasMerits) return [];
    if (meritIndex) {
      return findMeritWikiLinksForEntry({
        entry,
        meritIndex,
        canonCatalog: deferredCanonCatalog,
        allEntries: deferredAllEntries,
        limit: 6,
      });
    }
    if (onDemandLinkedMerits?.entryId === entry.id) {
      return onDemandLinkedMerits.links;
    }
    return [];
  }, [
    meritProfile?.hasMerits,
    meritIndex,
    onDemandLinkedMerits,
    entry,
    deferredCanonCatalog,
    deferredAllEntries,
  ]);

  const activeLinkedMerit =
    linkedMerits[selectedLinkedMeritIdx] ?? linkedMerits[0] ?? null;

  const linkedSubEntityCounts = useMemo(() => {
    if (!activeLinkedMerit) return [];
    const map = new Map<string, number>();
    for (const q of activeLinkedMerit.scopedQuotes) {
      const nm = q.targetNameZh?.trim();
      if (nm) map.set(nm, (map.get(nm) ?? 0) + 1);
    }
    if (map.size < 2) return [];
    return [...map.entries()]
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], 'zh-Hans-CN'))
      .map(([name, count]) => ({ name, count }));
  }, [activeLinkedMerit]);

  const filteredLinkedMeritQuotes = useMemo(() => {
    if (!activeLinkedMerit) return [];
    if (activeLinkedSubEntityFilter === 'ALL') return activeLinkedMerit.scopedQuotes;
    return activeLinkedMerit.scopedQuotes.filter(
      (q) => q.targetNameZh?.trim() === activeLinkedSubEntityFilter
    );
  }, [activeLinkedMerit, activeLinkedSubEntityFilter]);

  const meritJumpNonceRef = useRef<number>(0);

  useEffect(() => {
    setMeritOrigState(null);
    setMeritOrigLoadStatus('idle');
    setShowAllMeritSentences(false);
    setActiveMeritObjectFilter('ALL');
    setActiveMeritNameFilter('ALL');
    setMeritJumpTarget(null);
    setSelectedLinkedMeritIdx(0);
    setActiveLinkedSubEntityFilter('ALL');
    setShowAllLinkedMeritQuotes(false);
    setShowProvenanceModal(false);
    setShowFullTextModal(false);
    setPendingScrollTarget(null);
    closeMoreMenu();
  }, [entry.id]);

  useEffect(() => {
    setActiveLinkedSubEntityFilter('ALL');
    setShowAllLinkedMeritQuotes(false);
  }, [selectedLinkedMeritIdx]);

  const [meritOrigRetryNonce, setMeritOrigRetryNonce] = useState<number>(0);

  useEffect(() => {
    const needsMeritsOrig =
      activeParallelTab === 'merits' || (companionOpen && companionTab === 'merits');
    if (
      !needsMeritsOrig ||
      !firstReadableSource?.exists ||
      !canLiveRecognizeOwnScripture ||
      meritOrigSource
    ) {
      return;
    }
    let cancelled = false;
    setMeritOrigLoadStatus('loading');
    setLoadingMeritSentences(true);
    const targetEntryId = entry.id;
    loadUniversalOriginalSource(firstReadableSource, entry)
      .then((res) => {
        if (!cancelled) {
          setMeritOrigState({ entryId: targetEntryId, source: res });
          setMeritOrigLoadStatus('loaded');
        }
      })
      .catch(() => {
        if (!cancelled) setMeritOrigLoadStatus('error');
      })
      .finally(() => {
        if (!cancelled) setLoadingMeritSentences(false);
      });
    return () => {
      cancelled = true;
    };
  }, [
    activeParallelTab,
    companionOpen,
    companionTab,
    firstReadableSource,
    canLiveRecognizeOwnScripture,
    meritOrigSource,
    entry,
    meritOrigRetryNonce,
  ]);

  const directMeritMatches = useMemo(() => {
    if (!meritOrigSource) return null;
    if (
      liveReaderMeritRecognition &&
      liveReaderMeritRecognition.matches.sentences.length > 0
    ) {
      return liveReaderMeritRecognition.matches;
    }
    if (!meritProfile?.hasMerits) return null;
    return findMeritMatchesInParagraphs(meritOrigSource.paragraphs, meritProfile, {
      sourceId: activeMeritSourceId,
      sourceLang: activeMeritSourceLang,
    });
  }, [
    meritOrigSource,
    liveReaderMeritRecognition,
    meritProfile,
    activeMeritSourceId,
    activeMeritSourceLang,
  ]);

  useEffect(() => {
    if (
      meritIndex !== null ||
      !meritOrigSource ||
      !meritProfile?.hasMerits ||
      (directMeritMatches?.sentences.length ?? 0) > 0 ||
      firstReadableSource?.kind !== 'cbeta'
    ) {
      return;
    }
    const targetCanonId = firstReadableSource.id;
    if (cbetaFallbackMeritState?.canonId === targetCanonId) return;
    let cancelled = false;
    loadMeritsEntry(targetCanonId, targetCanonId)
      .then((profile) => {
        if (!cancelled) {
          setCbetaFallbackMeritState({ canonId: targetCanonId, profile });
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [
    meritIndex,
    meritOrigSource,
    meritProfile?.hasMerits,
    directMeritMatches,
    firstReadableSource,
    cbetaFallbackMeritState?.canonId,
  ]);

  const aggregatedMeritMatches = useMemo(() => {
    if (!meritOrigSource || !meritProfile?.hasMerits || !directMeritMatches) return null;
    if (directMeritMatches.sentences.length > 0) return directMeritMatches;
    if (firstReadableSource?.kind === 'cbeta') {
      const canonProfile = meritIndex
        ? lookupFullMerit(meritIndex, firstReadableSource.id, firstReadableSource.id)
        : cbetaFallbackMeritState?.canonId === firstReadableSource.id
        ? cbetaFallbackMeritState.profile
        : null;
      if (canonProfile?.hasMerits) {
        const canonMatches = findMeritMatchesInParagraphs(
          meritOrigSource.paragraphs,
          canonProfile,
          {
            sourceId: firstReadableSource.id,
            sourceLang: activeMeritSourceLang,
          }
        );
        if (canonMatches.sentences.length > 0) return canonMatches;
      }
    }
    return directMeritMatches;
  }, [
    meritOrigSource,
    meritProfile?.hasMerits,
    directMeritMatches,
    activeMeritSourceLang,
    firstReadableSource,
    meritIndex,
    cbetaFallbackMeritState,
  ]);

  const aggregatedMeritSentences = aggregatedMeritMatches?.sentences ?? [];
  const meritObjectCounts = useMemo(() => {
    const counts: Array<{ obj: MeritTargetObject; labelZh: string; count: number }> = [];
    for (const obj of MERIT_TARGET_OBJECTS) {
      const count = aggregatedMeritSentences.filter((s) => s.targetObject === obj).length;
      if (count > 0) {
        counts.push({ obj, labelZh: MERIT_TARGET_OBJECT_LABELS[obj], count });
      }
    }
    return counts;
  }, [aggregatedMeritSentences]);

  const meritObjectFilteredSentences = useMemo(() => {
    if (activeMeritObjectFilter === 'ALL') return aggregatedMeritSentences;
    return aggregatedMeritSentences.filter((s) => s.targetObject === activeMeritObjectFilter);
  }, [aggregatedMeritSentences, activeMeritObjectFilter]);

  const meritSubEntityCounts = useMemo(() => {
    // Show 2nd-level sub-entity pills whenever the current selection has 2+ distinct specific dharanis / Buddha names / objects!
    const map = new Map<string, number>();
    for (const s of meritObjectFilteredSentences) {
      const nm = s.targetNameZh?.trim();
      if (nm) {
        map.set(nm, (map.get(nm) ?? 0) + 1);
      }
    }
    if (map.size < 2) return [];
    return [...map.entries()]
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], 'zh-Hans-CN'))
      .map(([name, count]) => ({ name, count }));
  }, [meritObjectFilteredSentences]);

  const filteredMeritSentences = useMemo(() => {
    if (activeMeritNameFilter === 'ALL') return meritObjectFilteredSentences;
    return meritObjectFilteredSentences.filter(
      (s) => s.targetNameZh?.trim() === activeMeritNameFilter
    );
  }, [meritObjectFilteredSentences, activeMeritNameFilter]);

  const meritsByObjectEntries = useMemo(() => {
    const raw = meritProfile?.meritsByObject;
    if (!raw || typeof raw !== 'object') return [];
    const list: Array<{ obj: MeritTargetObject; info: MeritObjectSummary }> = [];
    for (const obj of MERIT_TARGET_OBJECTS) {
      const info = raw[obj];
      if (info && info.quoteCount > 0) {
        list.push({ obj, info });
      }
    }
    return list;
  }, [meritProfile?.meritsByObject]);

  const primaryVerifiedSent = aggregatedMeritSentences[0] ?? null;
  const fallbackValidQuote = useMemo(
    () =>
      meritProfile?.evidenceQuotes?.find(
        (q) =>
          q &&
          q.verified === true &&
          typeof q.paraIndex === 'number' &&
          Number.isInteger(q.paraIndex) &&
          q.paraIndex >= 0 &&
          Boolean(q.quote?.trim())
      ) ?? null,
    [meritProfile]
  );

  const jumpBackToOriginalSentence = (paraIndex: number, start?: number, end?: number) => {
    meritJumpNonceRef.current += 1;
    setMeritJumpTarget({ paraIndex, start, end, nonce: meritJumpNonceRef.current });
    if (companionOpen && hasReadableSource) {
      setCompanionTab('original');
    } else {
      setActiveParallelTab('original');
    }
  };
  const getInitialVisibleVerseLimit = () =>
    typeof window !== 'undefined' && window.innerWidth <= 960 ? 60 : 120;
  const [visibleVerseLimit, setVisibleVerseLimit] = useState<number>(() =>
    getInitialVisibleVerseLimit()
  );
  const loadMoreSentinelRef = useRef<HTMLDivElement | null>(null);
  const lastHandledNavNonceRef = useRef<number>(-1);
  const interlinearTokens = entry.provenance.cbetaInterlinearTokens || [];
  // Show the 悉昙逐字对音 tab for EVERY entry carrying real CBETA XML <cb:tt> #SD-* glyphs & IAST
  // (e.g. all 544 annotated DB1 Fangshan records including F28n1071 0006a14 with 571 tokens!)
  const hasInterlinearTab = interlinearTokens.length > 0;

  // Compute canonical chapters + embedded mantras inside chapter prose once per entry (never on playback ticks)
  // so both Flow (FullDharaniSummaryCard) and Cards (VerseBlock) annotate mantras inline and slice huge sutras cleanly.
  const { readerChapters, readerEmbeddedMantras, readerMantraMap } = useMemo(() => {
    const mantras: SutraChapterMantra[] = [];
    const byIdx = new Map<
      number,
      { ordinalLabel: string; title: string; shortTitle: string; isStart: boolean }
    >();
    let chapters: SutraChapter[] = [];
    if (entry.verses.length >= 24) {
      chapters = extractSutraChapters(entry.verses, { sutraTitle: entry.titleZh });
      for (const ch of chapters) {
        for (const m of ch.mantras || []) {
          mantras.push(m);
          for (let vIdx = m.startVerseIdx; vIdx <= m.endVerseIdx; vIdx++) {
            if (!byIdx.has(vIdx)) {
              byIdx.set(vIdx, {
                ordinalLabel: m.ordinalLabel,
                title: m.title,
                shortTitle: m.shortTitle,
                isStart: vIdx === m.startVerseIdx,
              });
            }
          }
        }
      }
    }
    return { readerChapters: chapters, readerEmbeddedMantras: mantras, readerMantraMap: byIdx };
  }, [entry.verses, entry.titleZh]);

  const useChapterSlicedFlow = entry.verses.length > 240 && readerChapters.length > 1;
  const [flowChapterState, setFlowChapterState] = useState<{ entryId: string; idx: number }>({
    entryId: '',
    idx: 0,
  });
  const activeFlowChapterIdx = useMemo(() => {
    if (!useChapterSlicedFlow) return 0;
    const raw = flowChapterState.entryId === entry.id ? flowChapterState.idx : 0;
    return Math.max(0, Math.min(readerChapters.length - 1, raw));
  }, [useChapterSlicedFlow, flowChapterState, entry.id, readerChapters.length]);

  const setActiveFlowChapterIdx = useCallback(
    (nextIdx: number) => {
      setFlowChapterState({
        entryId: entry.id,
        idx: Math.max(0, Math.min(Math.max(0, readerChapters.length - 1), nextIdx)),
      });
    },
    [entry.id, readerChapters.length]
  );

  useEffect(() => {
    if (!useChapterSlicedFlow || !playbackState.isPlaying || playbackState.currentVerseIndex === null) {
      return;
    }
    const targetArrIdx = entry.verses.findIndex((v) => v.index === playbackState.currentVerseIndex);
    if (targetArrIdx < 0) return;
    const chIdx = readerChapters.findIndex(
      (c) => targetArrIdx >= c.startVerseIdx && targetArrIdx <= c.endVerseIdx
    );
    if (chIdx >= 0 && chIdx !== activeFlowChapterIdx) {
      setActiveFlowChapterIdx(chIdx);
    }
  }, [
    useChapterSlicedFlow,
    playbackState.isPlaying,
    playbackState.currentVerseIndex,
    entry.verses,
    readerChapters,
    activeFlowChapterIdx,
    setActiveFlowChapterIdx,
  ]);

  const activeFlowChapter = useChapterSlicedFlow ? readerChapters[activeFlowChapterIdx] ?? null : null;
  const flowSummarySlice = useMemo(() => {
    if (!activeFlowChapter) {
      return {
        flowEntry: entry,
        verseOffset: 0,
        titleOverride: undefined as string | undefined,
        embeddedMantras: readerEmbeddedMantras.length > 0 ? readerEmbeddedMantras : undefined,
      };
    }
    const slicedVerses = entry.verses.slice(
      activeFlowChapter.startVerseIdx,
      activeFlowChapter.endVerseIdx + 1
    );
    return {
      flowEntry: { ...entry, verses: slicedVerses },
      verseOffset: activeFlowChapter.startVerseIdx,
      titleOverride: `${activeFlowChapter.ordinalLabel} · ${activeFlowChapter.shortTitle}（本节 ${slicedVerses.length} 句 / 全经 ${entry.verses.length.toLocaleString()} 句）`,
      embeddedMantras:
        activeFlowChapter.mantras && activeFlowChapter.mantras.length > 0
          ? activeFlowChapter.mantras
          : undefined,
    };
  }, [activeFlowChapter, entry, readerEmbeddedMantras]);

  // Obsidian-style forward links (for Chinese-only DB1/DB2 entries) & backlinks (for Sanskrit entries).
  // When the full 18,900-entry corpus hydrates in the browser, defer index construction to idle time
  // (and never contend with active audio recitation) so playback & scrolling never stall during render.
  const isLargeBrowserCorpus =
    typeof window !== 'undefined' && deferredAllEntries.length > 200;

  const syncChineseLinks = useMemo<MantraWikiLink[]>(
    () =>
      !isLargeBrowserCorpus && isChineseOnly && deferredAllEntries.length > 0
        ? findSanskritLinksForEntry(entry, deferredAllEntries, 4)
        : [],
    [isLargeBrowserCorpus, isChineseOnly, entry, deferredAllEntries]
  );

  const syncSanskritBacklinks = useMemo<MantraBacklink[]>(
    () =>
      !isLargeBrowserCorpus && hasCompleteSanskrit && deferredAllEntries.length > 0
        ? findBacklinksForSanskritEntry(entry, deferredAllEntries, deferredCanonCatalog, 6)
        : [],
    [isLargeBrowserCorpus, hasCompleteSanskrit, entry, deferredAllEntries, deferredCanonCatalog]
  );

  const [asyncWikiLinks, setAsyncWikiLinks] = useState<{
    entryId: string;
    chineseLinks: MantraWikiLink[];
    backlinks: MantraBacklink[];
  }>({ entryId: '', chineseLinks: [], backlinks: [] });

  useEffect(() => {
    if (!isLargeBrowserCorpus) return;
    let cancelled = false;
    let timerId: number | null = null;
    let idleId: number | null = null;
    const winAny = window as unknown as {
      requestIdleCallback?: (cb: () => void, opts?: { timeout?: number }) => number;
      cancelIdleCallback?: (id: number) => void;
    };

    const runWhenQuiet = () => {
      if (cancelled) return;
      const st = sanskritAudioEngine.getPlaybackCoarseMetaSnapshot();
      if (st.isPlaying || st.isLoadingAudio) {
        timerId = window.setTimeout(() => {
          timerId = null;
          scheduleIdle();
        }, 900);
        return;
      }
      const nextChinese = isChineseOnly
        ? findSanskritLinksForEntry(entry, deferredAllEntries, 4)
        : [];
      const nextBack = hasCompleteSanskrit
        ? findBacklinksForSanskritEntry(entry, deferredAllEntries, deferredCanonCatalog, 6)
        : [];
      if (cancelled) return;
      startTransition(() => {
        setAsyncWikiLinks({
          entryId: entry.id,
          chineseLinks: nextChinese,
          backlinks: nextBack,
        });
      });
    };

    const scheduleIdle = () => {
      if (cancelled) return;
      if (typeof winAny.requestIdleCallback === 'function') {
        idleId = winAny.requestIdleCallback(
          () => {
            idleId = null;
            runWhenQuiet();
          },
          { timeout: 2500 }
        );
      } else {
        timerId = window.setTimeout(() => {
          timerId = null;
          runWhenQuiet();
        }, 200);
      }
    };

    timerId = window.setTimeout(() => {
      timerId = null;
      scheduleIdle();
    }, 350);

    return () => {
      cancelled = true;
      if (timerId !== null) window.clearTimeout(timerId);
      if (idleId !== null && typeof winAny.cancelIdleCallback === 'function') {
        winAny.cancelIdleCallback(idleId);
      }
    };
  }, [
    isLargeBrowserCorpus,
    isChineseOnly,
    hasCompleteSanskrit,
    entry,
    deferredAllEntries,
    deferredCanonCatalog,
  ]);

  const chineseEntrySanskritLinks = isLargeBrowserCorpus
    ? asyncWikiLinks.entryId === entry.id
      ? asyncWikiLinks.chineseLinks
      : []
    : syncChineseLinks;

  const sanskritBacklinks = isLargeBrowserCorpus
    ? asyncWikiLinks.entryId === entry.id
      ? asyncWikiLinks.backlinks
      : []
    : syncSanskritBacklinks;

  const handleOpenFullTextModal = useCallback(() => {
    setShowFullTextModal(true);
  }, []);

  const handleOpenInterlinearTab = useCallback(() => {
    setActiveParallelTab('interlinear');
  }, []);

  const handleToggleBracketIast = useCallback(() => {
    onScriptConfigChange({
      ...scriptConfig,
      showPhoneticIastBracket: !scriptConfig.showPhoneticIastBracket,
    });
  }, [onScriptConfigChange, scriptConfig]);

  const handleToggleHideDerivedReference = useCallback(() => {
    onScriptConfigChange({
      ...scriptConfig,
      hideDerivedReference: !scriptConfig.hideDerivedReference,
    });
  }, [onScriptConfigChange, scriptConfig]);

  const handleToggleRainbowLineGuide = useCallback(() => {
    handleToggleSoftGuide();
    onScriptConfigChange({
      ...scriptConfig,
      showRainbowLineGuide: !effectiveScriptConfig.showRainbowLineGuide,
    });
  }, [handleToggleSoftGuide, onScriptConfigChange, scriptConfig, effectiveScriptConfig.showRainbowLineGuide]);

  const visibleReaderLayerControls = useMemo(
    () =>
      (
        [
          { key: 'showSiddham', id: 'siddham', label: '悉昙', elementId: 'quick-script-toggle-showSiddham' },
          { key: 'showModernPhoneticZh', id: 'phonetic', label: '拼读', elementId: 'quick-script-toggle-showModernPhoneticZh' },
          { key: 'showIast', id: 'iast', label: 'IAST', elementId: 'quick-script-toggle-showIast' },
          { key: 'showClassicalZh', id: 'classical', label: '古汉', elementId: 'quick-script-toggle-showClassicalZh' },
          { key: 'showDevanagari', id: 'devanagari', label: '天城', elementId: 'quick-script-toggle-showDevanagari' },
          { key: 'showMeaningZh', id: 'meaning', label: '释义', elementId: 'quick-script-toggle-showMeaningZh' },
        ] as const
      ).filter((layer) => entry.verses.length === 0 || entryScriptLayerPresence[layer.id]),
    [entry.verses.length, entryScriptLayerPresence]
  );

  const handleToggleReaderLayer = useCallback(
    (key: keyof ScriptVisibilityConfig) => {
      const nextVal = !effectiveScriptConfig[key];
      setManualLayerOverrides((prev) => ({
        ...prev,
        [key]: nextVal,
      }));
      onScriptConfigChange({
        ...scriptConfig,
        [key]: nextVal,
      });
    },
    [effectiveScriptConfig, onScriptConfigChange, scriptConfig]
  );

  const triggerShare = useCallback(
    (verseIdx: number | null = null) => {
      if (!hasDharani) return;
      if (onRequestShare) {
        onRequestShare(entry, verseIdx);
      } else {
        setLocalShareTargetVerse({ open: true, verseIdx });
      }
    },
    [hasDharani, onRequestShare, entry]
  );

  const {
    isExporting,
    exportingFormat,
    progress: exportProgress,
    exportedMp3,
    exportedWav,
    latestExported,
    exportError,
    expectedMp3FileName,
    expectedWavFileName,
    triggerDownload,
  } = useDharaniAudioExport({
    entryId: entry.id,
    dharaniTitle: entry.titleZh,
    verses: entry.verses,
    rate: playbackState.rate,
    voice: playbackState.voice,
    mode: playbackState.mode,
  });

  // Reset active tab ONLY when entry.id actually changes (never clobbering initialParallelTab on mount!)
  const prevTabEntryIdRef = useRef<string>(entry.id);
  useEffect(() => {
    if (prevTabEntryIdRef.current === entry.id) return;
    prevTabEntryIdRef.current = entry.id;
    const nextTab: ReaderParallelTab =
      entry.id.startsWith('canon-scripture-')
        ? hasReadableSource
          ? 'original'
          : entry.verses.length > 0
            ? 'dharani'
            : 'notes'
        : entry.verses.length > 0
          ? 'dharani'
          : hasReadableSource
            ? 'original'
            : 'notes';
    setActiveParallelTab(nextTab);
    setVisibleVerseLimit(getInitialVisibleVerseLimit());
  }, [entry.id, entry.verses.length, hasReadableSource]);

  // Execute each navigationRequest strictly ONCE per unique nonce!
  // Splits tab/limit state transitions from post-render DOM scrolling (`pendingScrollTarget`)
  // so expanding `visibleVerseLimit` or `showFullCombinedSummary` never cancels its own scroll timer!
  useEffect(() => {
    if (
      !navigationRequest ||
      navigationRequest.nonce === lastHandledNavNonceRef.current ||
      typeof document === 'undefined' ||
      typeof window === 'undefined'
    ) {
      return;
    }

    if (navigationRequest.target === 'original') {
      lastHandledNavNonceRef.current = navigationRequest.nonce;
      setActiveParallelTab(hasReadableSource ? 'original' : 'notes');
      if (navigationRequest.meritJumpTarget) {
        meritJumpNonceRef.current += 1;
        setMeritJumpTarget({
          paraIndex: navigationRequest.meritJumpTarget.paraIndex,
          start: navigationRequest.meritJumpTarget.start,
          end: navigationRequest.meritJumpTarget.end,
          nonce: meritJumpNonceRef.current,
        });
        return;
      }
      setPendingScrollTarget({
        elementId: 'reader-hero-section',
        topGap: 10,
        nonce: navigationRequest.nonce,
      });
      return;
    }

    if (navigationRequest.target === 'dharani') {
      if (!hasDharani) return;
      lastHandledNavNonceRef.current = navigationRequest.nonce;
      setActiveParallelTab('dharani');
      return;
    }

    if (navigationRequest.target === 'interlinear') {
      if (!hasInterlinearTab) return;
      lastHandledNavNonceRef.current = navigationRequest.nonce;
      setActiveParallelTab('interlinear');
      return;
    }

    if (navigationRequest.target === 'merits') {
      lastHandledNavNonceRef.current = navigationRequest.nonce;
      setActiveParallelTab('merits');
      if (navigationRequest.meritObjectFilter) {
        setActiveMeritObjectFilter(navigationRequest.meritObjectFilter);
        setShowAllMeritSentences(true);
      }
      if (navigationRequest.meritNameFilter) {
        setActiveMeritNameFilter(navigationRequest.meritNameFilter);
        setShowAllMeritSentences(true);
      }
      return;
    }

    if (navigationRequest.target === 'summary') {
      if (!hasDharani) return;
      lastHandledNavNonceRef.current = navigationRequest.nonce;
      setActiveParallelTab('dharani');
      handleSelectViewLayout('flow');
      if (!scriptConfig.showFullCombinedSummary) {
        onScriptConfigChange({ ...scriptConfig, showFullCombinedSummary: true });
      }
      setPendingScrollTarget({
        elementId: 'full-dharani-combined-summary',
        topGap: 12,
        highlight: true,
        nonce: navigationRequest.nonce,
      });
      return;
    }

    if (navigationRequest.target === 'hero') {
      lastHandledNavNonceRef.current = navigationRequest.nonce;
      setPendingScrollTarget({
        elementId: 'reader-hero-section',
        behavior: 'auto',
        topGap: 10,
        nonce: navigationRequest.nonce,
      });
      return;
    }

    if (
      navigationRequest.target === 'verse' &&
      typeof navigationRequest.verseArrayIndex === 'number'
    ) {
      if (!hasDharani) return;
      const idx = navigationRequest.verseArrayIndex;
      const targetVerse = entry.verses[idx];
      if (!targetVerse) return;
      lastHandledNavNonceRef.current = navigationRequest.nonce;
      setActiveParallelTab('dharani');
      handleSelectViewLayout('cards');
      setVisibleVerseLimit((prev) =>
        idx + 1 > prev ? Math.min(entry.verses.length, idx + 32) : prev
      );
      setPendingScrollTarget({
        elementId: `verse-card-${targetVerse.id}`,
        topGap: 14,
        highlight: true,
        nonce: navigationRequest.nonce,
      });
    }
  }, [navigationRequest, hasDharani, hasInterlinearTab, hasReadableSource, entry.verses, scriptConfig, onScriptConfigChange, handleSelectViewLayout]);

  // Execute pending scroll ONLY after React has committed the target tab / expanded verse limit to the DOM
  useEffect(() => {
    if (!pendingScrollTarget || typeof document === 'undefined' || typeof window === 'undefined') {
      return;
    }
    const targetEl = document.getElementById(pendingScrollTarget.elementId);
    if (!targetEl) {
      return;
    }
    const { elementId, behavior, topGap, highlight } = pendingScrollTarget;
    const timer = window.setTimeout(() => {
      scrollToReaderElement(elementId, { behavior, topGap, highlight });
      setPendingScrollTarget((cur) => (cur?.nonce === pendingScrollTarget.nonce ? null : cur));
    }, 24);
    return () => window.clearTimeout(timer);
  }, [pendingScrollTarget, activeParallelTab, viewLayout, visibleVerseLimit, scriptConfig.showFullCombinedSummary]);

  const currentPlaybackArrayIdx = useMemo(() => {
    if (!playbackState.isPlaying || playbackState.currentVerseIndex === null) return -1;
    const direct = entry.verses[playbackState.currentVerseIndex - 1];
    if (direct && direct.index === playbackState.currentVerseIndex) {
      return playbackState.currentVerseIndex - 1;
    }
    return entry.verses.findIndex((v) => v.index === playbackState.currentVerseIndex);
  }, [playbackState.isPlaying, playbackState.currentVerseIndex, entry.verses]);

  // Smoothly expand visibleVerseLimit ahead of playback in small chunks (12 verses) so React
  // never freezes the main thread mounting 40 heavy VerseBlocks at once or collapses on pause.
  useEffect(() => {
    if (currentPlaybackArrayIdx < 0) return;
    if (currentPlaybackArrayIdx >= visibleVerseLimit - 5 && visibleVerseLimit < entry.verses.length) {
      setVisibleVerseLimit((prev) =>
        Math.min(entry.verses.length, Math.max(prev + 12, currentPlaybackArrayIdx + 12))
      );
    }
  }, [currentPlaybackArrayIdx, visibleVerseLimit, entry.verses.length]);

  const effectiveVerseLimit =
    currentPlaybackArrayIdx >= visibleVerseLimit
      ? Math.min(entry.verses.length, currentPlaybackArrayIdx + 12)
      : visibleVerseLimit;

  useEffect(() => {
    if (
      typeof window === 'undefined' ||
      typeof IntersectionObserver === 'undefined' ||
      activeParallelTab !== 'dharani' ||
      !hasDharani ||
      entry.verses.length <= effectiveVerseLimit
    ) {
      return;
    }
    const sentinel = loadMoreSentinelRef.current;
    if (!sentinel) return;
    const scrollRoot = getActiveScrollContainer();
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((item) => item.isIntersecting)) {
          setVisibleVerseLimit((prev) => Math.min(entry.verses.length, prev + 14));
        }
      },
      {
        root: scrollRoot,
        rootMargin: '420px 0px',
      }
    );
    observer.observe(sentinel);
    return () => observer.disconnect();
  }, [activeParallelTab, hasDharani, entry.id, entry.verses.length, effectiveVerseLimit]);

  const handlePlayAllClick = () => {
    if (hasDharani && activeParallelTab !== 'dharani') {
      setActiveParallelTab('dharani');
    }
    onPlayAllVerses();
  };

  return (
    <div className={`reader-stage-shell ${companionOpen ? 'has-companion-open' : ''}`}>
      <main className="reader-main" aria-label="经咒与数据库原典阅读窗口">
      <section
        id="reader-hero-section"
        className={`reader-unified-window is-mode-${readingMode} is-layout-${viewLayout}`}
        data-reading-mode={readingMode}
        data-view-layout={viewLayout}
      >
        {/* Obsidian-style Return Breadcrumb Bar when arriving via [[wiki-link]] */}
        {wikiLinkReturnTarget && onReturnFromWikiLink && (
          <div className="obsidian-return-banner" role="navigation" aria-label="双链返回导航">
            <button
              type="button"
              className="obsidian-return-btn"
              onClick={onReturnFromWikiLink}
            >
              <ArrowLeft size={14} />
              <span>
                返回双链来源：{wikiLinkReturnTarget.label}
                {wikiLinkReturnTarget.codeId ? ` (${wikiLinkReturnTarget.codeId})` : ''}
              </span>
            </button>
          </div>
        )}

        <header className="reader-clean-header">
          <div className="reader-clean-title-col">
            <div className="reader-clean-meta-pills">
              <span className="reader-db-origin-pill">
                <Database size={12} />
                <span>{dbMeta.labelZh}</span>
              </span>
              <span className="taisho-pill">{entry.taishoNo}</span>
              {hasCompleteSanskrit ? (
                <span className="entry-kind-pill is-sanskrit">含完整梵文底本</span>
              ) : isFangshanReconstructed && interlinearTokens.length > 0 ? (
                <span className="entry-kind-pill is-sanskrit">
                  原刻悉昙 {interlinearTokens.length}字 ＋ 林氏法拟构补全
                </span>
              ) : isFangshanReconstructed ? (
                <span className="entry-kind-pill is-phonetic">
                  林氏法拟构补全参考（可跟诵）
                </span>
              ) : interlinearTokens.length > 0 ? (
                <span className="entry-kind-pill is-phonetic">
                  含 {interlinearTokens.length} 字原载悉昙与字表IAST
                </span>
              ) : null}
            </div>

            <h1 id="reader-entry-title" className="reader-clean-title">
              {displayTitle.shortTitle}
            </h1>

            {displayTitle.fullClassicalTitle && (
              <details className="reader-full-title-details">
                <summary className="reader-full-title-summary" title={displayTitle.fullClassicalTitle}>
                  <span>原典全题：{displayTitle.fullClassicalTitle}</span>
                </summary>
                <div className="reader-full-title-expanded">{displayTitle.fullClassicalTitle}</div>
              </details>
            )}

            <div className="reader-clean-byline">
              {entry.translatorZh}
              {!isChineseOnly && !isCanonSutra && entry.titleSanskritIast && readingMode !== 'chant'
                ? ` · ${entry.titleSanskritIast}`
                : ''}
            </div>
          </div>

          <div className="reader-clean-actions">
            {canChant &&
              (playbackState.isPlaying ? (
                <button
                  id="hero-stop-chant-btn"
                  type="button"
                  className="btn-scholarly primary is-pill-cta"
                  onClick={onStopPlayback}
                >
                  <Square size={14} />
                  <span>{playbackState.isLoadingAudio ? '准备中 · 停止' : '停止跟诵'}</span>
                </button>
              ) : (
                <button
                  id="hero-play-all-btn"
                  type="button"
                  className="btn-scholarly primary is-pill-cta"
                  onMouseEnter={() => {
                    if (entry.verses[0]) sanskritAudioEngine.prewarmSingleVerse(entry.verses[0]);
                    sanskritAudioEngine.prewarmVerses(entry.verses, 3);
                  }}
                  onFocus={() => {
                    if (entry.verses[0]) sanskritAudioEngine.prewarmSingleVerse(entry.verses[0]);
                    sanskritAudioEngine.prewarmVerses(entry.verses, 3);
                  }}
                  onClick={handlePlayAllClick}
                >
                  <Play size={14} />
                  <span>梵音跟诵</span>
                </button>
              ))}

            <button
              id="hero-companion-btn"
              type="button"
              className={`btn-scholarly ${companionOpen ? 'gold' : ''}`}
              aria-pressed={companionOpen}
              onClick={() => setCompanionOpen(!companionOpen)}
              title="展开或收起右侧伴读抽屉（功德 / 原典 / 双链 / AI）"
            >
              <PanelRight size={14} />
              <span>伴读</span>
              {(meritProfile?.hasMerits || Boolean(activeLinkedMerit)) && !companionOpen && (
                <span className="companion-trigger-dot" aria-hidden="true" />
              )}
            </button>

            <button
              id="hero-bookmark-btn"
              type="button"
              className={`btn-scholarly is-icon-quiet ${isBookmarked ? 'gold' : ''}`}
              onClick={onToggleBookmark}
              title={isBookmarked ? '取消收藏' : '收藏本篇'}
              aria-label={isBookmarked ? '取消收藏' : '收藏本篇'}
            >
              <Bookmark size={14} fill={isBookmarked ? 'currentColor' : 'none'} />
              <span className="hero-action-optional-label">{isBookmarked ? '已收藏' : '收藏'}</span>
            </button>

            <details ref={moreMenuRef} className="reader-more-menu">
              <summary className="btn-scholarly is-icon-quiet" title="排版微调、语音导出与版本校勘">
                <SlidersHorizontal size={14} />
                <span className="hero-action-optional-label">更多</span>
              </summary>
              <div
                className="reader-more-mobile-backdrop"
                onClick={closeMoreMenu}
                aria-hidden="true"
              />
              <div className="reader-more-popover">
                <div className="reader-more-mobile-header">
                  <div className="mobile-sheet-grabber" aria-hidden="true" />
                  <div className="reader-more-mobile-bar">
                    <span>显示与工具</span>
                    <button
                      type="button"
                      className="mobile-sheet-close-btn"
                      onClick={closeMoreMenu}
                      aria-label="关闭显示与工具"
                    >
                      <X size={16} />
                    </button>
                  </div>
                </div>
                {canChant && (
                  <div className="reader-more-section">
                    <div className="reader-more-section-title">细项文字层级微调</div>
                    <div className="reader-more-checks-grid">
                      {SCRIPT_LAYER_CHECKS.map((item) => {
                        const checked =
                          item.key === 'showRainbowLineGuide'
                            ? Boolean(effectiveScriptConfig.showRainbowLineGuide)
                            : Boolean(effectiveScriptConfig[item.key]);
                        return (
                          <label key={item.key} className="reader-more-check-item">
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={() => {
                                const nextVal = !checked;
                                if (item.key === 'showRainbowLineGuide') {
                                  handleToggleRainbowLineGuide();
                                  return;
                                }
                                setManualLayerOverrides((prev) => ({
                                  ...prev,
                                  [item.key]: nextVal,
                                }));
                                onScriptConfigChange({
                                  ...scriptConfig,
                                  [item.key]: nextVal,
                                });
                              }}
                            />
                            <span>{item.label}</span>
                          </label>
                        );
                      })}
                    </div>
                  </div>
                )}

                {canChant && (
                  <div className="reader-more-section">
                    <div className="reader-more-section-title">梵音语音与音频导出</div>
                    <div className="reader-more-chips">
                      {(
                        [
                          { id: 'neural-vits-48k', label: '48kHz 神经VITS', isNeural: true },
                          { id: 'neural-resonance-hall', label: '神经·殿堂共鸣', isNeural: true },
                          { id: 'neural-vedic-chant', label: '神经·定调梵呗', isNeural: true },
                          { id: 'programmatic-sanskrit-48k', label: '⚡ 程序标准梵音', isNeural: false },
                          { id: 'programmatic-sanskrit-vedic', label: '⚡ 程序·定调梵呗', isNeural: false },
                          { id: 'programmatic-sanskrit-hall', label: '⚡ 程序·殿堂共鸣', isNeural: false },
                          { id: 'studio-vocal-chant', label: '纯共振峰合成', isNeural: false },
                          { id: 'mandarin-phonetic-guide', label: '普通话谐音领读', isNeural: false },
                        ] as Array<{ id: AudioEngineMode; label: string; isNeural: boolean }>
                      ).map((m) => {
                        const showReadyDot = m.isNeural && playbackState.onnxStatus === 'ready';
                        return (
                          <button
                            key={m.id}
                            type="button"
                            className={`script-toggle-chip ${playbackState.mode === m.id ? 'active' : ''}`}
                            onClick={() => sanskritAudioEngine.setMode(m.id)}
                            title={
                              showReadyDot
                                ? `${m.label}（本地 48kHz 神经模型已加载就绪）`
                                : m.label
                            }
                            style={
                              showReadyDot
                                ? { display: 'inline-flex', alignItems: 'center', gap: '0.32rem' }
                                : undefined
                            }
                          >
                            {showReadyDot && (
                              <span
                                className="audio-onnx-ready-dot"
                                aria-hidden="true"
                              />
                            )}
                            <span>{m.label}</span>
                          </button>
                        );
                      })}
                      <button
                        id="hero-voice-male-btn"
                        type="button"
                        className={`script-toggle-chip ${playbackState.voice === 'male' ? 'active' : ''}`}
                        onClick={() => sanskritAudioEngine.setVoice('male')}
                      >
                        男声
                      </button>
                      <button
                        id="hero-voice-female-btn"
                        type="button"
                        className={`script-toggle-chip ${playbackState.voice === 'female' ? 'active' : ''}`}
                        onClick={() => sanskritAudioEngine.setVoice('female')}
                      >
                        女声
                      </button>
                      <button
                        id="hero-om-drone-btn"
                        type="button"
                        className={`script-toggle-chip ${playbackState.omDroneActive ? 'active' : ''}`}
                        onClick={() => sanskritAudioEngine.toggleOmDrone()}
                      >
                        {playbackState.omDroneActive ? 'Om共振中' : 'Om共振场'}
                      </button>
                    </div>
                    {isProgrammaticEngineMode(playbackState.mode) && (
                      <ProgrammaticArticulationTuner
                        preset={playbackState.articulationPreset}
                        articulation={playbackState.articulation}
                        compact
                      />
                    )}
                    <div style={{ display: 'flex', gap: '0.45rem', flexWrap: 'wrap', marginTop: '0.45rem' }}>
                      <button
                        id="hero-export-mp3-btn"
                        type="button"
                        className="btn-scholarly"
                        disabled={isExporting}
                        onClick={() => {
                          closeMoreMenu();
                          triggerDownload('mp3');
                        }}
                        title={expectedMp3FileName}
                      >
                        <Download size={13} />
                        <span>{exportedMp3 ? '保存 MP3' : '下载 MP3 音频'}</span>
                      </button>
                      <button
                        id="hero-export-wav-btn"
                        type="button"
                        className="btn-scholarly"
                        disabled={isExporting}
                        onClick={() => {
                          closeMoreMenu();
                          triggerDownload('wav');
                        }}
                        title={expectedWavFileName}
                      >
                        <FileAudio size={13} />
                        <span>{exportedWav ? '保存 WAV' : '导出 WAV'}</span>
                      </button>
                    </div>
                  </div>
                )}

                <div className="reader-more-section">
                  <div className="reader-more-section-title">文献操作</div>
                  <div style={{ display: 'flex', gap: '0.45rem', flexWrap: 'wrap' }}>
                    {hasDharani && !isCanonSutra && (
                      <button
                        id="hero-share-poster-btn"
                        type="button"
                        className="btn-scholarly"
                        onClick={() => {
                          closeMoreMenu();
                          triggerShare(null);
                        }}
                      >
                        <Share2 size={13} />
                        <span>生成分享卡片</span>
                      </button>
                    )}
                    {onAskBuddhistAi && (
                      <button
                        id="hero-ask-buddhist-ai-btn"
                        type="button"
                        className="btn-scholarly"
                        onClick={() => {
                          closeMoreMenu();
                          onAskBuddhistAi(entry);
                        }}
                      >
                        <Sparkles size={13} />
                        <span>问佛经 AI</span>
                      </button>
                    )}
                    <button
                      id="hero-open-provenance-btn"
                      type="button"
                      className="btn-scholarly"
                      onClick={() => {
                        closeMoreMenu();
                        setShowProvenanceModal(true);
                      }}
                    >
                      <ShieldCheck size={13} />
                      <span>版本校勘出处</span>
                    </button>
                    {hasReadableSource && (
                      <button
                        id="hero-open-fulltext-btn"
                        type="button"
                        className="btn-scholarly"
                        onClick={() => {
                          closeMoreMenu();
                          setShowFullTextModal(true);
                        }}
                      >
                        <BookOpen size={13} />
                        <span>独立全屏阅读</span>
                      </button>
                    )}
                  </div>
                </div>
              </div>
            </details>
          </div>

          {meritProfile?.hasMerits && meritSummaryZh ? (
            <button
              type="button"
              className="reader-header-merit-strip"
              onClick={() => openCompanionOnTab('merits')}
              title="在右侧伴读抽屉展开完整功德利益与原典核验依据"
            >
              <Sparkles size={13} style={{ flexShrink: 0, color: 'var(--accent-gold)' }} />
              <strong>功德提要：</strong>
              {meritProfile.tags.slice(0, 2).map((tg) => (
                <span key={tg} className="canon-merit-tag">{tg}</span>
              ))}
              <span className="reader-merit-strip-text">{meritSummaryZh}</span>
              <span className="reader-merit-strip-cta">核验原典 →</span>
            </button>
          ) : activeLinkedMerit ? (
            <button
              type="button"
              className="reader-header-merit-strip is-wikilinked"
              onClick={() => openCompanionOnTab('merits')}
              title={`智能双链自《${activeLinkedMerit.targetTitleZh}》（${activeLinkedMerit.targetCodeId}）· 点击在伴读抽屉展开`}
            >
              <Link2 size={13} style={{ flexShrink: 0 }} />
              <strong>双链功德：</strong>
              {activeLinkedMerit.tags.slice(0, 2).map((tg) => (
                <span key={tg} className="canon-merit-tag">{tg}</span>
              ))}
              <span className="reader-merit-strip-text">{activeLinkedMerit.scopedSummaryZh}</span>
              <span className="merit-wikilink-inline-ref">
                [[《{truncateCodePoints(activeLinkedMerit.targetTitleZh, 12)}》{' '}
                {activeLinkedMerit.targetCodeId}]]
              </span>
            </button>
          ) : null}
        </header>

        {canChant && isExporting && (
          <div className="reader-export-progress" role="status">
            <Loader2 size={14} className="spin-icon" />
            <span>正在合成导出 {exportingFormat?.toUpperCase()} ({exportProgress?.percent ?? 5}%)…</span>
          </div>
        )}
        {canChant && exportError && !isExporting && (
          <div className="reader-export-progress is-error" role="alert">
            <span>导出提示：{exportError}</span>
          </div>
        )}
        {canChant && latestExported && !isExporting && (
          <div className="reader-export-progress">
            <span>音频已生成：{latestExported.fileName}</span>
            <a href={latestExported.url} download={latestExported.fileName} className="btn-scholarly primary">
              保存 .{latestExported.format.toUpperCase()}
            </a>
          </div>
        )}

        <nav className="reader-parallel-tabs" role="tablist" aria-label="内容视图切换">
          {isCanonSutra ? (
            <>
              {hasReadableSource && (
                <button
                  id="parallel-tab-original"
                  type="button"
                  role="tab"
                  aria-selected={activeParallelTab === 'original'}
                  className={`reader-parallel-tab ${activeParallelTab === 'original' ? 'active' : ''}`}
                  onClick={() => setActiveParallelTab('original')}
                >
                  <BookOpen size={15} />
                  <span>经文原文</span>
                </button>
              )}
              {hasDharani && (
                <button
                  id="parallel-tab-dharani"
                  type="button"
                  role="tab"
                  aria-selected={activeParallelTab === 'dharani'}
                  className={`reader-parallel-tab ${activeParallelTab === 'dharani' ? 'active' : ''}`}
                  onClick={() => setActiveParallelTab('dharani')}
                >
                  <ScrollText size={15} />
                  <span>经中古汉咒语</span>
                  <span className="parallel-tab-badge">{displayTotalVerseCount}句</span>
                </button>
              )}
            </>
          ) : (
            <>
              {hasDharani && (
                <button
                  id="parallel-tab-dharani"
                  type="button"
                  role="tab"
                  aria-selected={activeParallelTab === 'dharani'}
                  className={`reader-parallel-tab ${activeParallelTab === 'dharani' ? 'active' : ''}`}
                  onClick={() => setActiveParallelTab('dharani')}
                >
                  <ScrollText size={15} />
                  <span>
                    {hasCompleteSanskrit
                      ? '梵本咒文对照'
                      : isFangshanReconstructed
                      ? '咒文对照与跟诵'
                      : interlinearTokens.length > 0
                      ? '古汉与原载悉昙'
                      : '古汉语陀罗尼'}
                  </span>
                  <span className="parallel-tab-badge">{displayTotalVerseCount}句</span>
                </button>
              )}

              {hasReadableSource && (
                <button
                  id="parallel-tab-original"
                  type="button"
                  role="tab"
                  aria-selected={activeParallelTab === 'original'}
                  className={`reader-parallel-tab ${activeParallelTab === 'original' ? 'active' : ''}`}
                  onClick={() => setActiveParallelTab('original')}
                >
                  <BookOpen size={15} />
                  <span>数据库原文</span>
                </button>
              )}
            </>
          )}

          {hasInterlinearTab && (
            <button
              id="parallel-tab-interlinear"
              type="button"
              role="tab"
              aria-selected={activeParallelTab === 'interlinear'}
              className={`reader-parallel-tab ${activeParallelTab === 'interlinear' ? 'active' : ''}`}
              onClick={() => setActiveParallelTab('interlinear')}
            >
              <Sparkles size={15} />
              <span>悉昙逐字对音</span>
              <span className="parallel-tab-badge">{interlinearTokens.length}</span>
            </button>
          )}

          <button
            id="parallel-tab-merits"
            type="button"
            role="tab"
            aria-selected={activeParallelTab === 'merits'}
            className={`reader-parallel-tab ${activeParallelTab === 'merits' ? 'active' : ''}`}
            onClick={() => setActiveParallelTab('merits')}
          >
            <Sparkles size={15} />
            <span>功德利益</span>
            {meritProfile?.hasMerits && meritProfile.tags.length > 0 ? (
              <span className="parallel-tab-badge">{meritProfile.tags[0]}</span>
            ) : activeLinkedMerit ? (
              <span className="parallel-tab-badge is-wikilinked">
                双链 · {activeLinkedMerit.tags[0] || '陀罗尼功德'}
              </span>
            ) : null}
          </button>

          <button
            id="parallel-tab-notes"
            type="button"
            role="tab"
            aria-selected={activeParallelTab === 'notes'}
            className={`reader-parallel-tab ${activeParallelTab === 'notes' ? 'active' : ''}`}
            onClick={() => setActiveParallelTab('notes')}
          >
            <Info size={15} />
            <span>出处与双链</span>
          </button>
        </nav>

        {activeParallelTab === 'dharani' && hasDharani && canChant && (
          <div className="reader-mode-bar" role="region" aria-label="阅读心境、版式与文字层切换">
            <div className="reader-mode-bar-main">
              <div className="reader-mode-segmented" role="tablist" aria-label="三境阅读模式">
                {READING_MODES.map((m) => (
                  <button
                    key={m.id}
                    id={`reading-mode-${m.id}`}
                    type="button"
                    role="tab"
                    aria-selected={readingMode === m.id}
                    className={`reader-mode-pill ${readingMode === m.id ? 'active' : ''}`}
                    onClick={() => handleSelectReadingMode(m.id)}
                    title={m.taglineZh}
                  >
                    <span className="reader-mode-label-full">{m.labelZh}</span>
                    <span className="reader-mode-label-short">{m.shortLabelZh}</span>
                  </button>
                ))}
              </div>

              <div className="reader-mode-bar-right">
                {entry.verses.length > 1 && (
                  <div className="reader-layout-segmented" role="group" aria-label="连诵流与逐句对照切换">
                    <button
                      id="reader-layout-flow"
                      type="button"
                      aria-pressed={viewLayout === 'flow'}
                      className={`reader-layout-pill ${viewLayout === 'flow' ? 'active' : ''}`}
                      onClick={() => handleSelectViewLayout('flow')}
                      title="连诵流：古籍经折本式连贯通读"
                    >
                      <AlignJustify size={13} aria-hidden="true" />
                      <span>连诵流</span>
                    </button>
                    <button
                      id="reader-layout-cards"
                      type="button"
                      aria-pressed={viewLayout === 'cards'}
                      className={`reader-layout-pill ${viewLayout === 'cards' ? 'active' : ''}`}
                      onClick={() => handleSelectViewLayout('cards')}
                      title="逐句对照：悉昙、拼读、IAST、古汉逐句并列跟诵"
                    >
                      <LayoutList size={13} aria-hidden="true" />
                      <span>逐句对照</span>
                    </button>
                  </div>
                )}

                <button
                  id="reader-recite-toggle-btn"
                  type="button"
                  role="switch"
                  aria-checked={recitationMode}
                  className={`reader-recite-top-switch ${recitationMode ? 'is-on' : ''}`}
                  onClick={() => {
                    setRecitationMode((prev) => {
                      const next = !prev;
                      if (next && playbackState.isPlaying) {
                        onStopPlayback();
                      }
                      return next;
                    });
                  }}
                  title={
                    recitationMode
                      ? '关闭闪卡背诵模式，返回正常阅读视图'
                      : '开启闪卡背诵模式：逐行闪卡倒计时记忆与拖字拼背'
                  }
                >
                  <span className="recite-mode-dot" aria-hidden="true" />
                  <span>{recitationMode ? '背诵中' : '背诵'}</span>
                </button>

                <button
                  id="reader-soft-guide-btn"
                  type="button"
                  aria-pressed={Boolean(effectiveScriptConfig.showRainbowLineGuide)}
                  className={`reader-bar-chip ${effectiveScriptConfig.showRainbowLineGuide ? 'active' : ''}`}
                  onClick={handleToggleRainbowLineGuide}
                  title="开启或关闭柔和防串行行底纹（长咒护眼）"
                >
                  <span className="rainbow-swatch-icon" aria-hidden="true" />
                  <span>防串行</span>
                </button>

                {readingMode === 'philology' && isFangshanReconstructed && (
                  <button
                    type="button"
                    aria-pressed={Boolean(effectiveScriptConfig.hideDerivedReference)}
                    className={`reader-bar-chip ${effectiveScriptConfig.hideDerivedReference ? 'active' : ''}`}
                    onClick={handleToggleHideDerivedReference}
                    title="切换为仅显示原碑实刻悉昙与古汉语，隐藏林氏法拟构"
                  >
                    <span>{effectiveScriptConfig.hideDerivedReference ? '● 仅看原典实载' : '仅看原典实载'}</span>
                  </button>
                )}
              </div>
            </div>

            {!recitationMode &&
              viewLayout === 'cards' &&
              entry.verses.length > 1 &&
              visibleReaderLayerControls.length > 0 && (
                <div className="reader-script-chips-row" role="group" aria-label="快速切换显示文字层">
                  <span className="reader-script-chips-label">文字层</span>
                  {visibleReaderLayerControls.map((layer) => {
                    const isOn = Boolean(effectiveScriptConfig[layer.key]);
                    return (
                      <button
                        key={layer.key}
                        id={layer.elementId}
                        type="button"
                        aria-pressed={isOn}
                        className={`reader-script-mini-pill ${isOn ? 'is-on' : ''}`}
                        onClick={() => handleToggleReaderLayer(layer.key)}
                        title={isOn ? `隐藏「${layer.label}」层` : `显示「${layer.label}」层`}
                      >
                        <span className="reader-script-mini-dot" aria-hidden="true" />
                        <span>{layer.label}</span>
                      </button>
                    );
                  })}
                </div>
              )}
          </div>
        )}

        {activeParallelTab === 'dharani' && hasDharani && !canChant && (
          <div className="reader-mode-bar" role="region" aria-label="闪卡背诵开关">
            <div className="reader-mode-bar-main">
              <div className="reader-mode-bar-right">
                <button
                  id="reader-recite-toggle-btn"
                  type="button"
                  role="switch"
                  aria-checked={recitationMode}
                  className={`reader-recite-top-switch ${recitationMode ? 'is-on' : ''}`}
                  onClick={() => setRecitationMode((prev) => !prev)}
                  title={
                    recitationMode
                      ? '关闭闪卡背诵模式，返回正常阅读视图'
                      : '开启闪卡背诵模式：逐行闪卡倒计时记忆与拖字拼背'
                  }
                >
                  <span className="recite-mode-dot" aria-hidden="true" />
                  <span>{recitationMode ? '背诵中' : '背诵'}</span>
                </button>
              </div>
            </div>
          </div>
        )}

        <div className="reader-parallel-body">
          {activeParallelTab === 'original' && hasReadableSource && (
            <Suspense
              fallback={
                <div className="meta-box" style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                  <Loader2 size={15} className="spin-icon" />
                  <span>正在加载数据库原典阅读面板…</span>
                </div>
              }
            >
              <InlineOriginalTextPanel
                entry={entry}
                mode="inline"
                onOpenModal={handleOpenFullTextModal}
                allEntries={allEntries}
                onOpenWikiLinkEntry={onOpenWikiLinkEntry}
                meritProfile={meritProfile}
                meritIndex={meritIndex}
                meritJumpTarget={meritJumpTarget}
              />
            </Suspense>
          )}

          {activeParallelTab === 'original' && !hasReadableSource && (
            <div className="meta-box" style={{ margin: '0.5rem 0' }}>
              <div className="meta-box-label">典籍提示</div>
              <div>本条目暂无外部数据库全文源，请切换至「出处与双链」或「功德利益」查看元数据摘要。</div>
            </div>
          )}

          {activeParallelTab === 'interlinear' && hasInterlinearTab && (
            <div id="reader-interlinear-section">
              <Suspense
                fallback={
                  <div className="meta-box" style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                    <Loader2 size={15} className="spin-icon" />
                    <span>正在加载悉昙逐字对音矩阵…</span>
                  </div>
                }
              >
                <CbetaSiddhamInterlinearView
                  cbetaId={entry.provenance.cbetaId}
                  titleZh={entry.titleZh}
                  tokens={interlinearTokens}
                  onPlaySyllable={onPlaySingleSyllable}
                />
              </Suspense>
            </div>
          )}

          {activeParallelTab === 'merits' && (
            <div id="reader-merits-section" className="reader-merit-panel">
              {meritProfile?.hasMerits && meritSummaryZh ? (
                <div className="reader-merit-hero-card">
                  <div className="canon-modal-merit-head">
                    <span className="canon-modal-merit-title">
                      <Sparkles size={15} /> 经咒核心功德利益
                    </span>
                    <span className="canon-merit-tags">
                      {meritProfile.tags.map((tg) => (
                        <span key={tg} className="canon-merit-tag">{tg}</span>
                      ))}
                    </span>
                    <span className="canon-merit-prov">
                      {formatMeritProvenanceLabel(meritProfile.provenance)}
                    </span>
                  </div>

                  <div className="reader-merit-summary">{meritSummaryZh}</div>

                  {meritProfile.bulletPointsZh.length > 0 && (
                    <ul className="reader-merit-bullets">
                      {meritProfile.bulletPointsZh.map((bp, idx) => (
                        <li key={idx}>{bp}</li>
                      ))}
                    </ul>
                  )}

                  {meritProfile.practiceConditionZh && (
                    <div className="canon-modal-merit-cond">
                      <strong>修持条件与仪轨：</strong>{meritProfile.practiceConditionZh}
                    </div>
                  )}

                  {meritsByObjectEntries.length > 0 && (
                    <div
                      className="merit-by-object-grid"
                      role="region"
                      aria-label="按赞叹与功德对象分类"
                    >
                      {meritsByObjectEntries.map(({ obj, info }) => {
                        const isActive = activeMeritObjectFilter === obj;
                        return (
                          <button
                            key={obj}
                            type="button"
                            className={`merit-by-object-card ${isActive ? 'is-active' : ''}`}
                            data-merit-object-card={obj}
                            onClick={() => {
                              setActiveMeritObjectFilter((cur) => (cur === obj ? 'ALL' : obj));
                              setActiveMeritNameFilter('ALL');
                              setShowAllMeritSentences(true);
                            }}
                            title={`点击筛选「${info.labelZh}」相关原句`}
                          >
                            <div className="merit-by-object-card-head">
                              <span className="merit-object-badge" data-merit-object={obj}>
                                {info.labelZh}
                              </span>
                              <span className="merit-by-object-count">{info.quoteCount} 句</span>
                            </div>
                            {info.summaryZh && (
                              <div className="merit-by-object-summary">{info.summaryZh}</div>
                            )}
                            {info.targetNamesZh && info.targetNamesZh.length > 0 && (
                              <div className="merit-by-object-names">
                                {info.targetNamesZh.slice(0, 6).map((nm) => (
                                  <span key={nm} className="merit-object-name-chip">
                                    {nm}
                                  </span>
                                ))}
                                {info.targetNamesZh.length > 6 && (
                                  <span className="merit-object-name-chip">
                                    +{info.targetNamesZh.length - 6} 项
                                  </span>
                                )}
                              </div>
                            )}
                          </button>
                        );
                      })}
                    </div>
                  )}

                  {primaryVerifiedSent ? (
                    <div className="canon-modal-merit-quote">
                      <span>
                        <strong>核心原典依据：</strong>
                        {primaryVerifiedSent.targetObject &&
                          primaryVerifiedSent.targetObjectLabelZh && (
                            <span
                              className="merit-object-badge"
                              data-merit-object={primaryVerifiedSent.targetObject}
                              style={{ marginRight: '0.35rem' }}
                            >
                              {primaryVerifiedSent.targetObjectLabelZh}
                            </span>
                          )}
                        {primaryVerifiedSent.archetype && primaryVerifiedSent.archetypeLabelZh && (
                          <span
                            className="canon-merit-tag"
                            data-merit-archetype={primaryVerifiedSent.archetype}
                            style={{
                              marginRight: '0.35rem',
                              background: 'var(--accent-lapis-soft, rgba(29, 78, 107, 0.09))',
                              color: 'var(--accent-lapis, #1d4e6b)',
                              borderColor: 'var(--accent-lapis-border, rgba(29, 78, 107, 0.26))',
                            }}
                          >
                            {primaryVerifiedSent.archetypeLabelZh}
                          </span>
                        )}
                        「{primaryVerifiedSent.text}」
                      </span>
                      {hasReadableSource && (
                        <button
                          type="button"
                          className="canon-merit-jump-btn"
                          onClick={() =>
                            jumpBackToOriginalSentence(
                              primaryVerifiedSent.paraIndex,
                              primaryVerifiedSent.start,
                              primaryVerifiedSent.end
                            )
                          }
                        >
                          定位原文高亮该句 →
                        </button>
                      )}
                    </div>
                  ) : (
                    !hasReadableSource &&
                    fallbackValidQuote && (
                      <div className="canon-modal-merit-quote">
                        <span>
                          <strong>核心原典依据：</strong>「{fallbackValidQuote.quote}」
                        </span>
                      </div>
                    )
                  )}

                  <div className="reader-merit-meta-row">
                    <span>提取模型：{meritModelLabel}</span>
                    {(primaryVerifiedSent?.sourceRef ||
                      firstReadableSource?.id ||
                      fallbackValidQuote?.sourceRef) && (
                      <span>
                        · 底本号：
                        {primaryVerifiedSent?.sourceRef ||
                          firstReadableSource?.id ||
                          fallbackValidQuote?.sourceRef}
                      </span>
                    )}
                    {meritOrigSource ? (
                      aggregatedMeritSentences.length > 0 ? (
                        <span>· 已逐字核验原文（{aggregatedMeritSentences.length} 句）</span>
                      ) : (
                        <span>· 当前展示版本未逐字匹配原句</span>
                      )
                    ) : (
                      meritProfile.provenance !== 'llm-grounded-unverified' &&
                      fallbackValidQuote && <span>· 已逐字核验原文</span>
                    )}
                  </div>
                </div>
              ) : activeLinkedMerit ? (
                <div
                  className="reader-merit-hero-card is-wikilinked"
                  data-merit-wikilink-scope={activeLinkedMerit.scope}
                  data-merit-wikilink-target={activeLinkedMerit.targetCodeId}
                >
                  <div className="canon-modal-merit-head">
                    <span className="canon-modal-merit-title">
                      <Link2 size={15} /> 智能双链功德利益
                    </span>
                    <span className="canon-merit-tags">
                      {activeLinkedMerit.tags.map((tg) => (
                        <span key={tg} className="canon-merit-tag">{tg}</span>
                      ))}
                    </span>
                    <span className="merit-wikilink-scope-pill">
                      {activeLinkedMerit.scope === 'dharani-subentity'
                        ? `精准双链陀罗尼专段（${activeLinkedMerit.scopedQuotes.length}/${activeLinkedMerit.totalTargetQuotesCount}句）`
                        : activeLinkedMerit.scope === 'dharani-object'
                        ? `已区分经文与咒语 · 陀罗尼功德（${activeLinkedMerit.scopedQuotes.length}/${activeLinkedMerit.totalTargetQuotesCount}句）`
                        : `同源经文双链功德（${activeLinkedMerit.scopedQuotes.length}句）`}
                    </span>
                  </div>

                  <div className="merit-wikilink-source-row">
                    <span className="merit-wikilink-source-label">
                      <Link2 size={13} />
                      <span>双链经文：</span>
                    </span>
                    <button
                      type="button"
                      className="merit-wikilink-chip"
                      onClick={() => onOpenWikiLinkMeritTarget?.(activeLinkedMerit)}
                      title={`点击前往《${activeLinkedMerit.targetTitleZh}》（${activeLinkedMerit.targetCodeId}）查看完整功德利益`}
                    >
                      <span className="obsidian-bracket">[[</span>
                      <span className="merit-wikilink-chip-title">
                        《{activeLinkedMerit.targetTitleZh}》
                      </span>
                      <span className="merit-wikilink-chip-code">
                        {activeLinkedMerit.targetCodeId}
                      </span>
                      <span className="obsidian-bracket">]]</span>
                      <ArrowUpRight size={13} />
                    </button>
                    <span className="canon-merit-prov">{activeLinkedMerit.matchReason}</span>
                  </div>

                  {linkedMerits.length > 1 && (
                    <div
                      className="merit-wikilink-switcher"
                      role="group"
                      aria-label="切换双链关联同源经本"
                    >
                      <span className="merit-wikilink-switcher-label">
                        关联同源经本（{linkedMerits.length} 部）：
                      </span>
                      {linkedMerits.map((lm, idx) => {
                        const isActive = idx === selectedLinkedMeritIdx;
                        const shortTitle = truncateCodePoints(lm.targetTitleZh, 16);
                        return (
                          <button
                            key={lm.targetKey}
                            type="button"
                            className={`merit-wikilink-switcher-pill ${isActive ? 'active' : ''}`}
                            onClick={() => setSelectedLinkedMeritIdx(idx)}
                            title={`《${lm.targetTitleZh}》（${lm.targetCodeId}）· ${lm.matchReason}`}
                          >
                            <span>
                              《{shortTitle}》 {lm.targetCodeId}
                            </span>
                            <span>({lm.scopedQuotes.length}句)</span>
                          </button>
                        );
                      })}
                    </div>
                  )}

                  <div className="reader-merit-summary">{activeLinkedMerit.scopedSummaryZh}</div>

                  {activeLinkedMerit.scopedBulletPointsZh.length > 0 && (
                    <ul className="reader-merit-bullets">
                      {activeLinkedMerit.scopedBulletPointsZh.map((bp, idx) => (
                        <li key={idx}>{bp}</li>
                      ))}
                    </ul>
                  )}

                  {activeLinkedMerit.practiceConditionZh && (
                    <div className="canon-modal-merit-cond">
                      <strong>修持条件与仪轨：</strong>
                      {activeLinkedMerit.practiceConditionZh}
                    </div>
                  )}

                  {activeLinkedMerit.scopedQuotes[0] && (
                    <div className="canon-modal-merit-quote">
                      <span>
                        <strong>双链核心原典依据：</strong>
                        {activeLinkedMerit.scopedQuotes[0].targetObject &&
                          formatMeritTargetObjectLabel(
                            activeLinkedMerit.scopedQuotes[0].targetObject
                          ) && (
                            <span
                              className="merit-object-badge"
                              data-merit-object={activeLinkedMerit.scopedQuotes[0].targetObject}
                              style={{ marginRight: '0.35rem' }}
                            >
                              {formatMeritTargetObjectLabel(
                                activeLinkedMerit.scopedQuotes[0].targetObject
                              )}
                            </span>
                          )}
                        {activeLinkedMerit.scopedQuotes[0].targetNameZh && (
                          <span
                            className="merit-object-name-chip"
                            style={{ marginRight: '0.35rem' }}
                          >
                            {activeLinkedMerit.scopedQuotes[0].targetNameZh}
                          </span>
                        )}
                        「{activeLinkedMerit.scopedQuotes[0].quote}」
                      </span>
                      <button
                        type="button"
                        className="canon-merit-jump-btn"
                        onClick={() =>
                          onOpenWikiLinkMeritQuote?.(
                            activeLinkedMerit,
                            activeLinkedMerit.scopedQuotes[0]
                          )
                        }
                      >
                        双链定位至《{truncateCodePoints(activeLinkedMerit.targetTitleZh, 14, false)}》原文高亮 →
                      </button>
                    </div>
                  )}

                  <div className="reader-merit-meta-row">
                    <span>
                      本库原典仅载陀罗尼咒文，以上蓝字内容均智能双链自《
                      {activeLinkedMerit.targetTitleZh}》（{activeLinkedMerit.targetCodeId}）
                    </span>
                    <span>
                      · {formatMeritProvenanceLabel(activeLinkedMerit.fullProfile.provenance)}
                    </span>
                    <span>
                      · 提取模型：
                      {activeLinkedMerit.fullProfile.modelUsed ||
                        activeLinkedMerit.fullProfile.model ||
                        'Qwen3.5 / MITRA'}
                    </span>
                  </div>
                </div>
              ) : (
                <div className="meta-box">
                  <div className="meta-box-label">功德利益与原典提要</div>
                  <div>
                    {entry.meritsAndSummaryZh ||
                      '本典籍属目录、音义、律典、论疏或写本残卷等文献，原典正文未另设持诵功德利益专段。'}
                  </div>
                </div>
              )}

              {/* Smart Wiki-Linked Verified Merit Quotes List (rendered in wiki-link blue; click any quote to jump directly to linked sūtra!) */}
              {!meritProfile?.hasMerits &&
                activeLinkedMerit &&
                activeLinkedMerit.scopedQuotes.length > 0 && (
                  <div
                    className="merit-quotes-agg-card is-wikilinked"
                    role="region"
                    aria-label="双链原典功德利益原句汇总"
                  >
                    <div className="merit-quotes-agg-head">
                      <div className="merit-quotes-agg-title">
                        <Link2 size={15} />
                        <span>
                          双链原典
                          {activeLinkedMerit.scope === 'scripture-full'
                            ? '功德利益'
                            : '陀罗尼功德利益'}
                          原句汇总（共 {activeLinkedMerit.scopedQuotes.length} 句）
                        </span>
                      </div>
                      <span className="merit-quotes-agg-hint">
                        摘自双链经文《{activeLinkedMerit.targetTitleZh}》（
                        {activeLinkedMerit.targetCodeId}）· 点击任意一句直达原经高亮定位
                      </span>
                    </div>

                    {linkedSubEntityCounts.length >= 2 && (
                      <div
                        className="merit-wikilink-subentities"
                        role="group"
                        aria-label="按双链经中具体陀罗尼细分筛选"
                      >
                        <span className="merit-subentity-filter-label">
                          经中对应陀罗尼细分（{linkedSubEntityCounts.length}项）：
                        </span>
                        <button
                          type="button"
                          className={`merit-wikilink-subentity-chip ${
                            activeLinkedSubEntityFilter === 'ALL' ? 'active' : ''
                          }`}
                          onClick={() => setActiveLinkedSubEntityFilter('ALL')}
                        >
                          全部 ({activeLinkedMerit.scopedQuotes.length})
                        </button>
                        {linkedSubEntityCounts.slice(0, 20).map(({ name, count }) => (
                          <button
                            key={name}
                            type="button"
                            className={`merit-wikilink-subentity-chip ${
                              activeLinkedSubEntityFilter === name ? 'active' : ''
                            }`}
                            onClick={() => {
                              setActiveLinkedSubEntityFilter((cur) =>
                                cur === name ? 'ALL' : name
                              );
                              setShowAllLinkedMeritQuotes(true);
                            }}
                          >
                            {name} ({count})
                          </button>
                        ))}
                      </div>
                    )}

                    <ol className="merit-quotes-agg-list">
                      {(showAllLinkedMeritQuotes
                        ? filteredLinkedMeritQuotes
                        : filteredLinkedMeritQuotes.slice(0, 12)
                      ).map((q, idx) => {
                        const objLabel = formatMeritTargetObjectLabel(q.targetObject);
                        const archLabel = formatMeritArchetypeLabel(q.archetype);
                        return (
                          <li key={`${activeLinkedMerit.targetKey}-q-${idx}-${q.paraIndex ?? 'x'}`}>
                            <button
                              type="button"
                              className="merit-quote-agg-item is-wikilinked"
                              onClick={() => onOpenWikiLinkMeritQuote?.(activeLinkedMerit, q)}
                              title={`点击双链跳转至《${activeLinkedMerit.targetTitleZh}》原文并高亮定位此句`}
                            >
                              <div className="merit-quote-agg-meta">
                                <span className="merit-quote-agg-num">#{idx + 1}</span>
                                {q.targetObject && objLabel ? (
                                  <span
                                    className="merit-object-badge"
                                    data-merit-object={q.targetObject}
                                  >
                                    {objLabel}
                                  </span>
                                ) : (
                                  <span className="merit-quote-agg-badge">双链原典核验</span>
                                )}
                                {q.targetNameZh && (
                                  <span className="merit-object-name-chip">{q.targetNameZh}</span>
                                )}
                                {q.archetype && archLabel && (
                                  <span
                                    className="canon-merit-tag"
                                    data-merit-archetype={q.archetype}
                                    style={{
                                      background:
                                        'var(--wikilink-blue-soft, rgba(26, 95, 180, 0.08))',
                                      color: 'var(--wikilink-blue, #1a5fb4)',
                                      borderColor:
                                        'var(--wikilink-blue-border, rgba(26, 95, 180, 0.3))',
                                    }}
                                  >
                                    {archLabel}
                                  </span>
                                )}
                                <span className="merit-quote-agg-loc">
                                  {activeLinkedMerit.targetCodeId}
                                  {typeof q.paraIndex === 'number' && q.paraIndex >= 0
                                    ? ` · 第 ${q.paraIndex + 1} 段`
                                    : ''}
                                  {q.sectionHeading ? ` · ${truncateCodePoints(q.sectionHeading, 22, false)}` : ''}
                                </span>
                                <span className="merit-quote-agg-jump">
                                  双链定位原经高亮 →
                                </span>
                              </div>
                              <div className="merit-quote-agg-text">
                                「{truncateCodePoints(q.quote, 260)}」
                              </div>
                            </button>
                          </li>
                        );
                      })}
                    </ol>

                    {filteredLinkedMeritQuotes.length > 12 && (
                      <button
                        type="button"
                        className="btn-scholarly"
                        style={{
                          alignSelf: 'center',
                          fontSize: '0.8rem',
                          color: 'var(--wikilink-blue, #1a5fb4)',
                          borderColor: 'var(--wikilink-blue-border, rgba(26, 95, 180, 0.32))',
                        }}
                        onClick={() => setShowAllLinkedMeritQuotes((v) => !v)}
                      >
                        {showAllLinkedMeritQuotes
                          ? '收起部分双链功德原句'
                          : `展开全部 ${filteredLinkedMeritQuotes.length} 句双链功德原句`}
                      </button>
                    )}
                  </div>
                )}

              {/* Aggregated original scripture merit sentences list -> click any sentence to jump & highlight in original text */}
              {meritProfile?.hasMerits && hasReadableSource && (
                <div className="merit-quotes-agg-card" role="region" aria-label="原典功德利益原句汇总">
                  <div className="merit-quotes-agg-head">
                    <div className="merit-quotes-agg-title">
                      <BookOpen size={15} />
                      <span>
                        原典功德利益原句汇总
                        {aggregatedMeritSentences.length > 0
                          ? `（共 ${aggregatedMeritSentences.length} 句）`
                          : ''}
                      </span>
                    </div>
                    <span className="merit-quotes-agg-hint">
                      {aggregatedMeritSentences.length > 0 ||
                      (!meritOrigSource &&
                        (loadingMeritSentences ||
                          (Boolean(firstReadableSource?.exists) &&
                            meritOrigLoadStatus !== 'error')))
                        ? '均摘自本经原典正文 · 点击任意一句直达原文高亮'
                        : '严格原典逐字核验模式 · 仅呈现逐字核验的功德原句'}
                    </span>
                  </div>

                  {meritObjectCounts.length > 0 && (
                    <div
                      className="merit-object-filter-bar"
                      role="group"
                      aria-label="按赞叹与功德对象筛选"
                    >
                      <button
                        type="button"
                        className={`merit-object-filter-pill ${activeMeritObjectFilter === 'ALL' ? 'active' : ''}`}
                        onClick={() => {
                          setActiveMeritObjectFilter('ALL');
                          setActiveMeritNameFilter('ALL');
                        }}
                      >
                        全部 ({aggregatedMeritSentences.length})
                      </button>
                      {meritObjectCounts.map(({ obj, labelZh, count }) => (
                        <button
                          key={obj}
                          type="button"
                          data-merit-object={obj}
                          className={`merit-object-filter-pill ${activeMeritObjectFilter === obj ? 'active' : ''}`}
                          onClick={() => {
                            setActiveMeritObjectFilter(obj);
                            setActiveMeritNameFilter('ALL');
                            setShowAllMeritSentences(true);
                          }}
                        >
                          {labelZh} ({count})
                        </button>
                      ))}
                    </div>
                  )}

                  {meritSubEntityCounts.length >= 2 && (
                    <div
                      className="merit-subentity-filter-bar"
                      role="group"
                      aria-label="按具体陀罗尼、佛名或对象细分筛选"
                    >
                      <span className="merit-subentity-filter-label">
                        具体对象细分（{meritSubEntityCounts.length}项）：
                      </span>
                      <button
                        type="button"
                        className={`merit-subentity-pill ${activeMeritNameFilter === 'ALL' ? 'active' : ''}`}
                        onClick={() => setActiveMeritNameFilter('ALL')}
                      >
                        全部 ({meritObjectFilteredSentences.length})
                      </button>
                      {meritSubEntityCounts.slice(0, 24).map(({ name, count }) => (
                        <button
                          key={name}
                          type="button"
                          className={`merit-subentity-pill ${activeMeritNameFilter === name ? 'active' : ''}`}
                          onClick={() => {
                            setActiveMeritNameFilter((cur) => (cur === name ? 'ALL' : name));
                            setShowAllMeritSentences(true);
                          }}
                        >
                          {name} ({count})
                        </button>
                      ))}
                    </div>
                  )}

                  {!meritOrigSource &&
                  (loadingMeritSentences ||
                    (Boolean(firstReadableSource?.exists) &&
                      meritOrigLoadStatus !== 'error')) ? (
                    <div className="merit-quotes-agg-loading">
                      <Loader2 size={14} className="spin-icon" />
                      <span>正在从原典正文核验全部功德利益句子…</span>
                    </div>
                  ) : filteredMeritSentences.length > 0 ? (
                    <>
                      <ol className="merit-quotes-agg-list">
                        {(showAllMeritSentences
                          ? filteredMeritSentences
                          : filteredMeritSentences.slice(0, 12)
                        ).map((sent, idx) => (
                          <li key={sent.id}>
                            <button
                              type="button"
                              className="merit-quote-agg-item is-verified"
                              onClick={() =>
                                jumpBackToOriginalSentence(sent.paraIndex, sent.start, sent.end)
                              }
                              title="点击跳回原典正文并高亮定位此句"
                            >
                              <div className="merit-quote-agg-meta">
                                <span className="merit-quote-agg-num">#{idx + 1}</span>
                                {sent.targetObject && sent.targetObjectLabelZh ? (
                                  <span
                                    className="merit-object-badge"
                                    data-merit-object={sent.targetObject}
                                  >
                                    {sent.targetObjectLabelZh}
                                  </span>
                                ) : (
                                  <span className="merit-quote-agg-badge">原典核验</span>
                                )}
                                {sent.targetNameZh && (
                                  <span className="merit-object-name-chip">
                                    {sent.targetNameZh}
                                  </span>
                                )}
                                {sent.archetype && sent.archetypeLabelZh && (
                                  <span
                                    className="canon-merit-tag"
                                    data-merit-archetype={sent.archetype}
                                    style={{
                                      background:
                                        'var(--accent-lapis-soft, rgba(29, 78, 107, 0.09))',
                                      color: 'var(--accent-lapis, #1d4e6b)',
                                      borderColor:
                                        'var(--accent-lapis-border, rgba(29, 78, 107, 0.26))',
                                    }}
                                  >
                                    {sent.archetypeLabelZh}
                                  </span>
                                )}
                                <span className="merit-quote-agg-loc">
                                  第 {sent.paraIndex + 1} 段
                                  {sent.sectionHeading ? ` · ${truncateCodePoints(sent.sectionHeading, 22, false)}` : ''}
                                </span>
                                <span className="merit-quote-agg-jump">回原文高亮 →</span>
                              </div>
                              <div className="merit-quote-agg-text">
                                「{truncateCodePoints(sent.text, 260)}」
                              </div>
                            </button>
                          </li>
                        ))}
                      </ol>

                      {filteredMeritSentences.length > 12 && (
                        <button
                          type="button"
                          className="btn-scholarly"
                          style={{ alignSelf: 'center', fontSize: '0.8rem' }}
                          onClick={() => setShowAllMeritSentences((v) => !v)}
                        >
                          {showAllMeritSentences
                            ? '收起部分功德原句'
                            : `展开全部 ${filteredMeritSentences.length} 句原典功德原句`}
                        </button>
                      )}
                    </>
                  ) : meritOrigLoadStatus === 'error' ? (
                    <div
                      className="merit-quotes-agg-empty"
                      role="alert"
                      style={{
                        padding: '0.6rem 0.78rem',
                        borderRadius: '6px',
                        background: 'var(--accent-vermilion-soft)',
                        border: '1px solid var(--accent-vermilion-border)',
                        color: 'var(--text-primary)',
                        lineHeight: 1.6,
                        justifyContent: 'space-between',
                        flexWrap: 'wrap',
                        gap: '0.5rem',
                      }}
                    >
                      <span>原典全文暂时未能加载，当前无法核验功德原句。请检查网络连接后重试。</span>
                      <button
                        type="button"
                        className="btn-scholarly"
                        style={{ fontSize: '0.78rem', padding: '0.25rem 0.6rem' }}
                        onClick={() => setMeritOrigRetryNonce((n) => n + 1)}
                      >
                        重新加载原典
                      </button>
                    </div>
                  ) : (
                    <div
                      className="merit-quotes-agg-empty"
                      role="status"
                      style={{
                        padding: '0.55rem 0.75rem',
                        borderRadius: '6px',
                        background: 'var(--bg-elevated)',
                        border: '1px dashed var(--border-subtle)',
                        lineHeight: 1.6,
                      }}
                    >
                      <span>
                        当前展示的原典版本中未逐字匹配到经核验的功德利益原句（已停用模糊推断，避免误引序品、仪轨或非功德段落）。您可切换上方「
                        {isCanonSutra ? '经文原文' : '数据库原文'}」查阅原典全文。
                      </span>
                    </div>
                  )}
                </div>
              )}

              {entry.meritsAndSummaryZh && (meritProfile?.hasMerits || Boolean(activeLinkedMerit)) && (
                <div className="meta-box">
                  <div className="meta-box-label">
                    {meritProfile?.hasMerits ? '馆藏传统提要参考' : '本库馆藏原典提要'}
                  </div>
                  <div>{entry.meritsAndSummaryZh}</div>
                </div>
              )}
            </div>
          )}

          {activeParallelTab === 'notes' && (
            <div className="reader-notes-tab-panel">
              {!meritProfile?.hasMerits && linkedMerits.length > 0 && (
                <div className="meta-box">
                  <div
                    className="meta-box-label"
                    style={{ color: 'var(--wikilink-blue, #1a5fb4)' }}
                  >
                    智能双链关联功德经文（共 {linkedMerits.length} 部）
                  </div>
                  <div className="obsidian-wikilink-chips" style={{ marginTop: '0.35rem' }}>
                    {linkedMerits.map((lm) => (
                      <button
                        key={lm.targetKey}
                        type="button"
                        className="merit-wikilink-chip"
                        onClick={() => onOpenWikiLinkMeritTarget?.(lm)}
                        title={`${lm.matchReason} · 点击前往该经功德利益`}
                      >
                        <span className="obsidian-bracket">[[</span>
                        <span className="merit-wikilink-chip-title">《{lm.targetTitleZh}》</span>
                        <span className="merit-wikilink-chip-code">{lm.targetCodeId}</span>
                        <span className="obsidian-bracket">]]</span>
                        <ArrowUpRight size={12} />
                      </button>
                    ))}
                  </div>
                </div>
              )}
              <div className="meta-box">
                <div className="meta-box-label">所属数据库与提要</div>
                <div>{entry.meritsAndSummaryZh}</div>
              </div>
              {entry.recitationTipsZh && canChant && (
                <div className="meta-box">
                  <div className="meta-box-label">声明学持诵要诀</div>
                  <div>{entry.recitationTipsZh}</div>
                </div>
              )}
              <div className="meta-box">
                <div className="meta-box-label">馆藏底本与版本校勘信息</div>
                <div>
                  <div><strong>底本引证：</strong>{entry.provenance.editionCitation}</div>
                  {entry.provenance.manuscriptNotesZh && (
                    <div style={{ marginTop: '0.35rem' }}>
                      <strong>校勘说明：</strong>{entry.provenance.manuscriptNotesZh}
                    </div>
                  )}
                  {entry.provenance.cbetaOnlineUrl && (
                    <div style={{ marginTop: '0.45rem' }}>
                      <a
                        href={entry.provenance.cbetaOnlineUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="orig-link-btn"
                      >
                        前往源库原典页核验 →
                      </a>
                    </div>
                  )}
                </div>
              </div>
            </div>
          )}

          {activeParallelTab === 'dharani' && hasDharani && (
            <div id="reader-dharani-section-anchor" className="verses-stack">
              {(progressiveHydrationStatus === 'loading' ||
                progressiveHydrationStatus === 'error') &&
                displayTotalVerseCount > entry.verses.length && (
                  <div
                    className={`reader-progressive-hydration-banner is-${progressiveHydrationStatus}`}
                    role="status"
                    aria-live="polite"
                  >
                    {progressiveHydrationStatus === 'loading' ? (
                      <>
                        <Loader2 size={14} className="spin-icon" aria-hidden="true" />
                        <span>
                          正在展开 GRETIL 梵本全经（已预载开卷 {entry.verses.length} /{' '}
                          {displayTotalVerseCount.toLocaleString()} 句，可直接阅读与播放）…
                        </span>
                      </>
                    ) : (
                      <>
                        <span>
                          当前仅载入开卷 {entry.verses.length} /{' '}
                          {displayTotalVerseCount.toLocaleString()} 句（GRETIL 全本拉取暂未成功）
                        </span>
                        {onRetryProgressiveHydration && (
                          <button
                            id="btn-reader-retry-gretil-hydration"
                            type="button"
                            className="reader-progressive-retry-btn"
                            onClick={onRetryProgressiveHydration}
                          >
                            <RotateCcw size={12} aria-hidden="true" />
                            <span>重试加载全本</span>
                          </button>
                        )}
                      </>
                    )}
                  </div>
                )}

              {recitationMode ? (
                <RecitationFlashcardStage
                  entry={entry}
                  theme={resolvedTheme}
                  variant="reader"
                  stageLayers={{
                    showSiddham: Boolean(effectiveScriptConfig.showSiddham),
                    showModernPhoneticZh: Boolean(effectiveScriptConfig.showModernPhoneticZh),
                    showIast: Boolean(effectiveScriptConfig.showIast),
                    showClassicalZh: Boolean(effectiveScriptConfig.showClassicalZh),
                    showDevanagari: Boolean(effectiveScriptConfig.showDevanagari),
                    showMeaningZh: Boolean(effectiveScriptConfig.showMeaningZh),
                  }}
                  onPlayVerse={canChant ? onPlaySingleVerse : undefined}
                  onExitRecitation={() => setRecitationMode(false)}
                />
              ) : (
                <>
              {(viewLayout === 'flow' || entry.verses.length <= 1) && (
                <>
                  {useChapterSlicedFlow && activeFlowChapter && (
                    <div
                      className="reader-flow-chapter-bar"
                      role="navigation"
                      aria-label="长篇经典章节切换"
                    >
                      <button
                        type="button"
                        className="reader-flow-chapter-nav-btn"
                        disabled={activeFlowChapterIdx <= 0}
                        onClick={() => setActiveFlowChapterIdx(activeFlowChapterIdx - 1)}
                        aria-label="上一节"
                      >
                        <ChevronLeft size={14} aria-hidden="true" />
                        <span>上一节</span>
                      </button>
                      <select
                        id="reader-flow-chapter-select"
                        className="reader-flow-chapter-select"
                        aria-label="选择章节"
                        value={activeFlowChapterIdx}
                        onChange={(e) => setActiveFlowChapterIdx(Number(e.target.value))}
                      >
                        {readerChapters.map((ch, idx) => (
                          <option key={ch.id} value={idx}>
                            {ch.ordinalLabel} · {ch.shortTitle}（第 {ch.startVerseIdx + 1}–
                            {ch.endVerseIdx + 1} 句）
                          </option>
                        ))}
                      </select>
                      <button
                        type="button"
                        className="reader-flow-chapter-nav-btn"
                        disabled={activeFlowChapterIdx >= readerChapters.length - 1}
                        onClick={() => setActiveFlowChapterIdx(activeFlowChapterIdx + 1)}
                        aria-label="下一节"
                      >
                        <span>下一节</span>
                        <ChevronRight size={14} aria-hidden="true" />
                      </button>
                    </div>
                  )}

                  <FullDharaniSummaryCard
                    entry={flowSummarySlice.flowEntry}
                    config={effectiveScriptConfig}
                    activeVerseIndex={playbackState.isPlaying ? playbackState.currentVerseIndex : null}
                    verseArrayIndexOffset={flowSummarySlice.verseOffset}
                    summaryTitleOverride={flowSummarySlice.titleOverride}
                    scriptLayerControls={visibleReaderLayerControls}
                    onToggleScriptLayer={handleToggleReaderLayer}
                    embeddedMantras={flowSummarySlice.embeddedMantras}
                    onPlayVerse={canChant ? onPlaySingleVerse : undefined}
                    onPlaySyllable={onPlaySingleSyllable}
                    onOpenInterlinearTab={hasInterlinearTab ? handleOpenInterlinearTab : undefined}
                    onToggleBracketIast={handleToggleBracketIast}
                    onToggleHideDerivedReference={handleToggleHideDerivedReference}
                    onToggleRainbowLineGuide={handleToggleRainbowLineGuide}
                    sanskritLinks={chineseEntrySanskritLinks}
                    onOpenWikiLinkEntry={onOpenWikiLinkEntry}
                  />

                  {entry.verses.length > 1 && (
                    <div className="reader-flow-footer-prompt">
                      <span>
                        {readingMode === 'chant'
                          ? `当前为「持诵境 · 连诵流」（共 ${entry.verses.length.toLocaleString()} 句），点击任意句段即可跟读`
                          : `共 ${entry.verses.length.toLocaleString()} 句 · 如需逐句并列对照、查看轻重律或单句分享`}
                      </span>
                      <button
                        id="btn-switch-to-verse-cards"
                        type="button"
                        className="reader-flow-switch-btn"
                        onClick={() => handleSelectViewLayout('cards')}
                      >
                        <LayoutList size={13} />
                        <span>切换逐句对照 →</span>
                      </button>
                    </div>
                  )}
                </>
              )}

              {/* Obsidian-style Backlinks strip on Sanskrit dhāraṇī entries -> visible in Study & Philology modes */}
              {readingMode !== 'chant' &&
                hasCompleteSanskrit &&
                sanskritBacklinks.length > 0 &&
                (onOpenWikiLinkEntry || onOpenWikiLinkCanon) && (
                  <div className="obsidian-wikilink-bar is-backlink-bar" role="region" aria-label="反向双链与他库对照">
                    <div className="obsidian-wikilink-head">
                      <Link2 size={13} />
                      <span>反向双链（关联汉译经文与他库平行证本）：</span>
                    </div>
                    <div className="obsidian-wikilink-chips">
                      {sanskritBacklinks.map((bl) => (
                        <button
                          key={bl.id}
                          type="button"
                          className="obsidian-wikilink-chip is-backlink-chip"
                          onClick={() => {
                            if (bl.kind === 'canon-scripture' && bl.canonItem && onOpenWikiLinkCanon) {
                              onOpenWikiLinkCanon(bl.canonItem);
                            } else if (bl.entry && onOpenWikiLinkEntry) {
                              onOpenWikiLinkEntry(bl.entry);
                            }
                          }}
                          title={`${bl.dbLabel} · ${bl.codeId} · ${bl.reason}`}
                        >
                          <span className="obsidian-bracket">[[</span>
                          <span className="obsidian-link-title">
                            {normalizeRareCharsForOsFilename(bl.titleZh, { normalizeExtA: true }).replace(/^【[^】]+】\s*/, '')}
                          </span>
                          <span className="obsidian-link-db">{bl.dbLabel}</span>
                          <span className="obsidian-bracket">]]</span>
                          <ArrowUpRight size={12} />
                        </button>
                      ))}
                    </div>
                  </div>
                )}

              {(viewLayout === 'cards' || !effectiveScriptConfig.showFullCombinedSummary) &&
                (entry.verses.length > 1 || canChant) && (
                  <>
                    {entry.verses.slice(0, effectiveVerseLimit).map((verse, idx) => {
                      const isVersePlaying =
                        canChant &&
                        playbackState.isPlaying &&
                        playbackState.currentVerseIndex === verse.index;
                      return (
                        <VerseBlock
                          key={verse.id}
                          verse={verse}
                          config={effectiveScriptConfig}
                          isVersePlaying={isVersePlaying}
                          isLoadingAudio={isVersePlaying ? Boolean(playbackState.isLoadingAudio) : false}
                          verseProgress={0}
                          autoScroll={playbackState.autoScroll}
                          mantraAnnotation={readerMantraMap.get(idx) ?? null}
                          sutraContext={{
                            sutraId: entry.provenance?.cbetaId || entry.taishoNo?.split(' ')[0],
                            sutraTitleZh: entry.titleZh,
                            translatorZh: entry.translatorZh,
                            activeMantraId: verse.id,
                            sutraMantras:
                              entry.verses.length > 1 && entry.verses.length <= 24
                                ? entry.verses
                                    .filter(
                                      (v) =>
                                        v.hanClauseKind !== 'head' &&
                                        v.hanClauseKind !== 'text' &&
                                        Boolean(v.classicalTranslitZh?.trim())
                                    )
                                    .map((v, mIdx) => ({
                                      id: v.id,
                                      ordinalLabel: `咒${mIdx + 1}`,
                                      title:
                                        (v.tangNoteZh || `第 ${v.index} 句`)
                                          .replace(/（第\s*\d+\/\d+\s*句）$/, '')
                                          .trim(),
                                      zhText: v.classicalTranslitZh,
                                    }))
                                : undefined,
                          }}
                          onPlayVerse={() => onPlaySingleVerse(idx)}
                          onPlaySyllable={onPlaySingleSyllable}
                          onShareVerse={() => triggerShare(idx)}
                        />
                      );
                    })}

                    {entry.verses.length > effectiveVerseLimit && (
                      <>
                        <div
                          ref={loadMoreSentinelRef}
                          aria-hidden="true"
                          style={{ height: '1px', width: '100%' }}
                        />
                        <div className="verse-card" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.6rem' }}>
                          <span style={{ fontSize: '0.84rem', color: 'var(--text-secondary)' }}>
                            已展开前 {effectiveVerseLimit} / {entry.verses.length} 句（向下滑动自动续载）
                          </span>
                          <div style={{ display: 'flex', gap: '0.5rem' }}>
                            <button
                              id="btn-expand-more-verses"
                              type="button"
                              className="btn-scholarly"
                              onClick={() => setVisibleVerseLimit((prev) => Math.min(entry.verses.length, prev + 120))}
                            >
                              继续展开 120 句
                            </button>
                            <button
                              id="btn-expand-all-verses"
                              type="button"
                              className="btn-scholarly primary"
                              onClick={() => setVisibleVerseLimit(entry.verses.length)}
                            >
                              展开全部 ({entry.verses.length} 句)
                            </button>
                          </div>
                        </div>
                      </>
                    )}
                  </>
                )}
                </>
              )}
            </div>
          )}
        </div>
      </section>

      {showProvenanceModal && (
        <Suspense fallback={null}>
          <AuthoritativeSourceModal
            entry={entry}
            onClose={() => setShowProvenanceModal(false)}
            onOpenFullText={
              hasReadableSource
                ? () => {
                    setShowProvenanceModal(false);
                    setShowFullTextModal(true);
                  }
                : undefined
            }
          />
        </Suspense>
      )}

      {showFullTextModal && (
        <Suspense fallback={null}>
          <OriginalFullTextModal
            entry={entry}
            onClose={() => setShowFullTextModal(false)}
            allEntries={allEntries}
            onOpenWikiLinkEntry={onOpenWikiLinkEntry}
            meritProfile={meritProfile}
            meritIndex={meritIndex}
          />
        </Suspense>
      )}

      {hasDharani && !onRequestShare && localShareTargetVerse.open && (
        <Suspense fallback={null}>
          <DharaniShareModal
            entry={entry}
            scriptConfig={effectiveScriptConfig}
            playbackState={playbackState}
            initialVerseIndex={localShareTargetVerse.verseIdx}
            theme={
              typeof document !== 'undefined' &&
              document.documentElement.getAttribute('data-theme') === 'dark'
                ? 'dark'
                : 'light'
            }
            onClose={() => setLocalShareTargetVerse({ open: false, verseIdx: null })}
          />
        </Suspense>
      )}
    </main>

    <ReaderCompanionDrawer
      open={companionOpen}
      activeTab={companionTab}
      onTabChange={setCompanionTab}
      onClose={() => setCompanionOpen(false)}
      entry={entry}
      allEntries={allEntries}
      canonCatalog={canonCatalog}
      hasMeritIndicator={Boolean(meritProfile?.hasMerits || activeLinkedMerit)}
      hasReadableSource={hasReadableSource}
      onExpandFullAi={onAskBuddhistAi}
      meritsContent={
        companionOpen && companionTab === 'merits' ? (
          <div className="companion-merits-stack">
            {meritProfile?.hasMerits && meritSummaryZh ? (
              <>
                <div className="companion-card is-gold">
                  <div className="companion-card-head">
                    <Sparkles size={14} color="var(--accent-gold)" />
                    <span>经咒核心功德利益</span>
                  </div>
                  {meritProfile.tags.length > 0 && (
                    <div className="companion-tag-row">
                      {meritProfile.tags.slice(0, 5).map((tg) => (
                        <span key={tg} className="canon-merit-tag">{tg}</span>
                      ))}
                    </div>
                  )}
                  <p className="companion-card-text">{meritSummaryZh}</p>
                  {meritProfile.practiceConditionZh && (
                    <div className="companion-cond-box">
                      <strong>修持仪轨：</strong>{meritProfile.practiceConditionZh}
                    </div>
                  )}
                </div>

                {loadingMeritSentences ? (
                  <div className="companion-loading-row">
                    <Loader2 size={14} className="spin-icon" />
                    <span>正在从原典逐字核验功德依据…</span>
                  </div>
                ) : filteredMeritSentences.length > 0 ? (
                  <div className="companion-quotes-list">
                    <div className="companion-section-caption">
                      原典逐字核验（共 {filteredMeritSentences.length} 句 · 点击直达高亮）
                    </div>
                    {filteredMeritSentences.slice(0, 10).map((sent, idx) => (
                      <button
                        key={sent.id}
                        type="button"
                        className="companion-quote-btn"
                        onClick={() =>
                          jumpBackToOriginalSentence(sent.paraIndex, sent.start, sent.end)
                        }
                      >
                        <div className="companion-quote-meta">
                          <span>#{idx + 1} · 第 {sent.paraIndex + 1} 段</span>
                          <span className="companion-quote-jump">定位原典 →</span>
                        </div>
                        <div className="companion-quote-body">
                          「{truncateCodePoints(sent.text, 160)}」
                        </div>
                      </button>
                    ))}
                    {filteredMeritSentences.length > 10 && (
                      <button
                        type="button"
                        className="btn-scholarly"
                        style={{ width: '100%' }}
                        onClick={() => {
                          setCompanionOpen(false);
                          setActiveParallelTab('merits');
                        }}
                      >
                        查看全部 {filteredMeritSentences.length} 句核验原典 →
                      </button>
                    )}
                  </div>
                ) : null}
              </>
            ) : activeLinkedMerit ? (
              <div className="companion-card is-wikilink">
                <div className="companion-card-head">
                  <Link2 size={14} color="var(--wikilink-blue)" />
                  <span>跨经智能双链功德</span>
                </div>
                <button
                  type="button"
                  className="merit-wikilink-chip"
                  style={{ alignSelf: 'flex-start' }}
                  onClick={() => onOpenWikiLinkMeritTarget?.(activeLinkedMerit)}
                >
                  <span className="obsidian-bracket">[[</span>
                  <span className="merit-wikilink-chip-title">《{activeLinkedMerit.targetTitleZh}》</span>
                  <span className="merit-wikilink-chip-code">{activeLinkedMerit.targetCodeId}</span>
                  <span className="obsidian-bracket">]]</span>
                  <ArrowUpRight size={12} />
                </button>
                <p className="companion-card-text">{activeLinkedMerit.scopedSummaryZh}</p>
                {activeLinkedMerit.scopedQuotes.slice(0, 6).map((q, idx) => (
                  <button
                    key={idx}
                    type="button"
                    className="companion-quote-btn"
                    onClick={() => onOpenWikiLinkMeritQuote?.(activeLinkedMerit, q)}
                  >
                    <div className="companion-quote-meta">
                      <span>{activeLinkedMerit.targetCodeId}</span>
                      <span className="companion-quote-jump">双链高亮 →</span>
                    </div>
                    <div className="companion-quote-body">
                      「{truncateCodePoints(q.quote, 150)}」
                    </div>
                  </button>
                ))}
              </div>
            ) : (
              <div className="companion-card">
                <div className="companion-card-head">
                  <Sparkles size={14} />
                  <span>馆藏提要</span>
                </div>
                <p className="companion-card-text">
                  {entry.meritsAndSummaryZh || '本条目暂无独立功德专段提取，可切换「原典」或向「AI」发问了解出处与修持义理。'}
                </p>
              </div>
            )}
          </div>
        ) : null
      }
      originalContent={
        companionOpen && companionTab === 'original' && hasReadableSource ? (
          <Suspense
            fallback={
              <div className="companion-loading-row">
                <Loader2 size={14} className="spin-icon" />
                <span>正在加载原典正文…</span>
              </div>
            }
          >
            <InlineOriginalTextPanel
              entry={entry}
              mode="inline"
              onOpenModal={handleOpenFullTextModal}
              allEntries={allEntries}
              onOpenWikiLinkEntry={onOpenWikiLinkEntry}
              meritProfile={meritProfile}
              meritIndex={meritIndex}
              meritJumpTarget={meritJumpTarget}
            />
          </Suspense>
        ) : null
      }
      linksContent={
        companionOpen && companionTab === 'links' ? (
          <div className="companion-links-stack">
            {chineseEntrySanskritLinks.length > 0 && onOpenWikiLinkEntry && (
              <div className="companion-card">
                <div className="companion-card-head">
                  <Link2 size={14} />
                  <span>对勘权威梵本双链</span>
                </div>
                <div className="companion-link-list">
                  {chineseEntrySanskritLinks.map((lnk) => (
                    <button
                      key={lnk.targetEntry.id}
                      type="button"
                      className="companion-link-item"
                      onClick={() => onOpenWikiLinkEntry(lnk.targetEntry)}
                    >
                      <span className="companion-link-title">
                        [[ {normalizeRareCharsForOsFilename(lnk.targetEntry.titleZh, { normalizeExtA: true }).replace(/^【[^】]+】\s*/, '')} ]]
                      </span>
                      <span className="companion-link-db">{lnk.targetDbLabel} ↗</span>
                    </button>
                  ))}
                </div>
              </div>
            )}

            {sanskritBacklinks.length > 0 && (onOpenWikiLinkEntry || onOpenWikiLinkCanon) && (
              <div className="companion-card">
                <div className="companion-card-head">
                  <Link2 size={14} />
                  <span>他库平行证本与汉译经文</span>
                </div>
                <div className="companion-link-list">
                  {sanskritBacklinks.map((bl) => (
                    <button
                      key={bl.id}
                      type="button"
                      className="companion-link-item"
                      onClick={() => {
                        if (bl.kind === 'canon-scripture' && bl.canonItem && onOpenWikiLinkCanon) {
                          onOpenWikiLinkCanon(bl.canonItem);
                        } else if (bl.entry && onOpenWikiLinkEntry) {
                          onOpenWikiLinkEntry(bl.entry);
                        }
                      }}
                    >
                      <span className="companion-link-title">
                        [[ {normalizeRareCharsForOsFilename(bl.titleZh, { normalizeExtA: true }).replace(/^【[^】]+】\s*/, '')} ]]
                      </span>
                      <span className="companion-link-db">{bl.dbLabel} ↗</span>
                    </button>
                  ))}
                </div>
              </div>
            )}

            <div className="companion-card">
              <div className="companion-card-head">
                <ShieldCheck size={14} />
                <span>版本底本与出处校勘</span>
              </div>
              <div className="companion-card-text">
                <div><strong>所属库：</strong>{dbMeta.labelZh}</div>
                <div style={{ marginTop: '0.35rem' }}><strong>底本引证：</strong>{entry.provenance.editionCitation}</div>
                {entry.provenance.manuscriptNotesZh && (
                  <div style={{ marginTop: '0.35rem' }}><strong>校勘说明：</strong>{entry.provenance.manuscriptNotesZh}</div>
                )}
              </div>
              <div style={{ display: 'flex', gap: '0.45rem', flexWrap: 'wrap', marginTop: '0.5rem' }}>
                <button
                  type="button"
                  className="btn-scholarly"
                  onClick={() => setShowProvenanceModal(true)}
                >
                  完整校勘档案
                </button>
                {entry.provenance.cbetaOnlineUrl && (
                  <a
                    href={entry.provenance.cbetaOnlineUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="btn-scholarly"
                  >
                    源库原典页 ↗
                  </a>
                )}
              </div>
            </div>
          </div>
        ) : null
      }
    />
  </div>
  );
};

export const DharaniReader: React.FC<DharaniReaderProps> = React.memo(DharaniReaderInner);
