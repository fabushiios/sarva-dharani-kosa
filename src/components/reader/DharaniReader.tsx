import React, { useState, useEffect, useMemo, useRef, useCallback, Suspense, lazy } from 'react';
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
} from 'lucide-react';
import type {
  ActiveWorkspaceTab,
  DharaniEntry,
  ScriptVisibilityConfig,
} from '../../types/kosaTypes';
import type { CanonCatalogItem } from '../../core/canon/canonLibraryTypes';
import {
  sanskritAudioEngine,
  type AudioEngineMode,
  type PlaybackState,
} from '../../services/audio/sanskritAudioEngine';
import { useDharaniAudioExport } from '../../services/audio/dharaniAudioExportStore';
import { FullDharaniSummaryCard } from './FullDharaniSummaryCard';
import { VerseBlock } from './VerseBlock';
import { collectEntrySources } from '../../core/sources/entrySources';
import {
  getDatabaseMeta,
  resolveEntryDatabaseId,
} from '../../core/databases/databaseCatalog';
import {
  canChantDharaniEntry,
  hasEntryCompleteOriginalSanskrit,
  isClassicalChineseOnlyEntry,
  isFangshanReconstructedChantableEntry,
} from '../../core/provenance/fieldProvenance';
import {
  findBacklinksForSanskritEntry,
  findSanskritLinksForEntry,
} from '../../core/links/mantraWikiLinkEngine';
import type {
  MeritWikiLink,
  findMeritWikiLinksForEntry as FindMeritWikiLinksFn,
} from '../../core/links/meritWikiLinkEngine';
import {
  getActiveScrollContainer,
  scrollToReaderElement,
} from '../../core/dom/scrollUtils';
import {
  MERIT_TARGET_OBJECTS,
  formatMeritProvenanceLabel,
  getCachedMeritsEntrySync,
  loadMeritsEntry,
  loadMeritsFullIndex,
  lookupFullMerit,
  type MeritArchetype,
  type MeritEvidenceQuote,
  type MeritObjectSummary,
  type MeritTargetObject,
  type MeritsIndexPayload,
  type ScriptureMeritProfile,
} from '../../services/corpus/meritsService';
import {
  getEntryExpectedVerseCount,
  isEntryHydrated,
} from '../../services/corpus/cloudCorpusService';
import type { UniversalLoadedSource } from '../../services/sources/universalSourceService';
import type {
  MeritJumpTarget,
  findMeritMatchesInParagraphs as FindMeritMatchesFn,
} from '../../core/merits/meritHighlighter';
import { shallowEqualObj, usePlaybackSelector } from '../audio/usePlaybackSelector';

let cachedFindMeritWikiLinks: typeof FindMeritWikiLinksFn | null = null;
let meritWikiLinkEnginePromise: Promise<typeof FindMeritWikiLinksFn> | null = null;

function loadMeritWikiLinkFinder(): Promise<typeof FindMeritWikiLinksFn> {
  if (cachedFindMeritWikiLinks) return Promise.resolve(cachedFindMeritWikiLinks);
  if (!meritWikiLinkEnginePromise) {
    meritWikiLinkEnginePromise = import('../../core/links/meritWikiLinkEngine').then((m) => {
      cachedFindMeritWikiLinks = m.findMeritWikiLinksForEntry;
      return m.findMeritWikiLinksForEntry;
    });
  }
  return meritWikiLinkEnginePromise;
}

// In Vitest SSR (`MODE === 'test'`), warm the cached finder immediately so synchronous
// `renderToStaticMarkup(<DharaniReader initialMeritIndex={...} />)` tests resolve wiki-links.
// Vite production builds statically fold `MODE === 'test'` to `false` and tree-shake this out.
if (import.meta.env.MODE === 'test') {
  void loadMeritWikiLinkFinder();
}

function resolveOwnMeritProfile(
  index: MeritsIndexPayload | null,
  entry: DharaniEntry
): ScriptureMeritProfile | null {
  if (!index || !entry) return null;
  const isCanonSutra = entry.id.startsWith('canon-scripture-');
  const own = isCanonSutra
    ? lookupFullMerit(index, entry.id, entry.provenance?.cbetaId)
    : lookupFullMerit(index, entry.id);
  if (!own || !own.hasMerits) return null;
  const summary = (own.shortSummaryZh || own.summaryZh || '').trim();
  if (!summary) return null;
  return own;
}

const MERIT_ARCHETYPE_LABELS: Record<MeritArchetype, string> = {
  DIRECT_ANUSAMSA: '直接功德',
  ENUMERATED_LIST: '列举利益',
  COMPARATIVE_MERIT: '校量功德',
  PROTECTION_VOW: '护法誓愿',
  CONTACT_EFFICACY: '闻佩感应',
  BODHISATTVA_VOW_BENEFIT: '本愿功德',
  PRAISE_EXCELLENCE: '殊胜赞叹',
  RARITY_EXHORTATION: '难遭劝修',
  TRANSFORMATION_SPIRITUAL: '转业证悟',
};

const MERIT_TARGET_OBJECT_LABELS: Record<MeritTargetObject, string> = {
  SUTRA: '赞叹经典',
  DHARANI: '赞叹陀罗尼',
  BUDDHA_NAME: '称念名号',
  PRACTICE_OFFERING: '修法供养',
  RELIC_IMAGE: '舍利圣像',
  GENERAL_DHARMA: '综合法门',
};

const MERIT_TARGET_OBJECT_SHORT_LABELS: Record<MeritTargetObject, string> = {
  SUTRA: '经典',
  DHARANI: '陀罗尼',
  BUDDHA_NAME: '名号',
  PRACTICE_OFFERING: '修法',
  RELIC_IMAGE: '圣像',
  GENERAL_DHARMA: '法门',
};

function formatMeritArchetypeLabel(archetype?: MeritArchetype | string): string | undefined {
  if (
    typeof archetype !== 'string' ||
    !archetype ||
    !Object.prototype.hasOwnProperty.call(MERIT_ARCHETYPE_LABELS, archetype)
  ) {
    return undefined;
  }
  return MERIT_ARCHETYPE_LABELS[archetype as MeritArchetype];
}

function formatMeritTargetObjectLabel(
  targetObject?: MeritTargetObject | string,
  short = false
): string | undefined {
  if (
    typeof targetObject !== 'string' ||
    !targetObject ||
    !Object.prototype.hasOwnProperty.call(MERIT_TARGET_OBJECT_LABELS, targetObject)
  ) {
    return undefined;
  }
  return short
    ? MERIT_TARGET_OBJECT_SHORT_LABELS[targetObject as MeritTargetObject]
    : MERIT_TARGET_OBJECT_LABELS[targetObject as MeritTargetObject];
}

const InlineOriginalTextPanel = lazy(() =>
  import('./InlineOriginalTextPanel').then((m) => ({ default: m.InlineOriginalTextPanel }))
);
const CbetaSiddhamInterlinearView = lazy(() =>
  import('./CbetaSiddhamInterlinearView').then((m) => ({ default: m.CbetaSiddhamInterlinearView }))
);
const AuthoritativeSourceModal = lazy(() =>
  import('./AuthoritativeSourceModal').then((m) => ({ default: m.AuthoritativeSourceModal }))
);
const OriginalFullTextModal = lazy(() =>
  import('./OriginalFullTextModal').then((m) => ({ default: m.OriginalFullTextModal }))
);
const DharaniShareModal = lazy(() =>
  import('../share/DharaniShareModal').then((m) => ({ default: m.DharaniShareModal }))
);

export interface ReaderNavigationRequest {
  target: 'hero' | 'dharani' | 'original' | 'summary' | 'interlinear' | 'merits' | 'concordance' | 'verse';
  verseArrayIndex?: number;
  /** Optional merit object filter to pre-apply when landing on the `merits` tab */
  meritObjectFilter?: MeritTargetObject | 'ALL';
  /** Optional specific sub-entity name filter to pre-apply when landing on the `merits` tab */
  meritNameFilter?: string | 'ALL';
  /** Optional exact paragraph highlight target when landing on the `original` tab from a smart-linked merit quote */
  meritJumpTarget?: { paraIndex: number; start?: number; end?: number };
  /** If true, do not override a tab the user already manually selected for this entry */
  onlyIfDefaultTab?: boolean;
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
  playbackState?: PlaybackState;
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
];

const DharaniReaderInner: React.FC<DharaniReaderProps> = ({
  entry,
  allEntries = [],
  canonCatalog = [],
  scriptConfig,
  onScriptConfigChange,
  isBookmarked,
  onToggleBookmark,
  playbackState: externalPlaybackState,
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
}) => {
  // Subscribe ONLY to verse-level playback state (never 60fps syllableProgress/verseProgress!)
  const livePlaybackSlice = usePlaybackSelector(
    (s) => ({
      isPlaying: s.isPlaying,
      isLoadingAudio: Boolean(s.isLoadingAudio),
      currentVerseIndex: s.currentVerseIndex,
      mode: s.mode,
      voice: s.voice,
      rate: s.rate,
      omDroneActive: s.omDroneActive,
      autoScroll: s.autoScroll,
    }),
    shallowEqualObj,
    externalPlaybackState === undefined
  );
  const playbackSlice = externalPlaybackState
    ? {
        isPlaying: externalPlaybackState.isPlaying,
        isLoadingAudio: Boolean(externalPlaybackState.isLoadingAudio),
        currentVerseIndex: externalPlaybackState.currentVerseIndex,
        mode: externalPlaybackState.mode,
        voice: externalPlaybackState.voice,
        rate: externalPlaybackState.rate,
        omDroneActive: externalPlaybackState.omDroneActive,
        autoScroll: externalPlaybackState.autoScroll,
      }
    : livePlaybackSlice;

  const isCanonSutra = entry.id.startsWith('canon-scripture-');
  const expectedVerseCount = !isCanonSutra ? getEntryExpectedVerseCount(entry.id) : 0;
  const isEntryHydratingVerses =
    !isCanonSutra &&
    entry.verses.length === 0 &&
    expectedVerseCount > 0 &&
    !isEntryHydrated(entry.id);
  const hasDharani = entry.verses.length > 0;
  const hasCompleteSanskrit = useMemo(() => hasEntryCompleteOriginalSanskrit(entry), [entry]);
  const isFangshanReconstructed = useMemo(
    () => isFangshanReconstructedChantableEntry(entry),
    [entry]
  );
  const canChant = useMemo(() => canChantDharaniEntry(entry), [entry]);
  const isChineseOnly = useMemo(() => isClassicalChineseOnlyEntry(entry), [entry]);
  const dbId = useMemo(() => resolveEntryDatabaseId(entry), [entry]);
  const dbMeta = useMemo(() => getDatabaseMeta(dbId), [dbId]);

  // CBETA Canon sutras ALWAYS open directly to their authentic original sutra text (`original`)
  const defaultParallelTab: ReaderParallelTab =
    isCanonSutra || (!hasDharani && !isEntryHydratingVerses) ? 'original' : 'dharani';

  const [activeParallelTab, setActiveParallelTab] = useState<ReaderParallelTab>(
    initialParallelTab ?? defaultParallelTab
  );
  const userSelectedTabForEntryRef = useRef<string | null>(null);
  const selectParallelTab = useCallback(
    (tab: ReaderParallelTab) => {
      userSelectedTabForEntryRef.current = entry.id;
      setActiveParallelTab(tab);
    },
    [entry.id]
  );
  const [meritHighlighterFn, setMeritHighlighterFn] = useState<
    typeof FindMeritMatchesFn | null
  >(null);
  const [showProvenanceModal, setShowProvenanceModal] = useState(false);
  const [showFullTextModal, setShowFullTextModal] = useState(false);
  const [localShareTargetVerse, setLocalShareTargetVerse] = useState<{
    open: boolean;
    verseIdx: number | null;
  }>({ open: false, verseIdx: null });
  const [meritIndex, setMeritIndex] = useState<MeritsIndexPayload | null>(
    initialMeritIndex ?? null
  );
  const [singleEntryMerit, setSingleEntryMerit] = useState<{
    entryId: string;
    loaded: boolean;
    profile: ScriptureMeritProfile | null;
  }>(() => ({
    entryId: entry.id,
    loaded: false,
    profile: getCachedMeritsEntrySync(entry.id, entry.provenance.cbetaId),
  }));
  const [meritJumpTarget, setMeritJumpTarget] = useState<MeritJumpTarget | null>(null);
  const [meritOrigSource, setMeritOrigSource] = useState<UniversalLoadedSource | null>(null);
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

  // Step 1: Load ONLY this entry's ~175 KiB merit bucket on demand (zero bytes on initial dharani paint!)
  useEffect(() => {
    if (initialMeritIndex !== undefined) return;
    const cached = getCachedMeritsEntrySync(entry.id, entry.provenance.cbetaId);
    if (cached) {
      setSingleEntryMerit({ entryId: entry.id, loaded: true, profile: cached });
      return;
    }
    if (
      activeParallelTab !== 'merits' &&
      activeParallelTab !== 'original' &&
      activeParallelTab !== 'notes'
    ) {
      setSingleEntryMerit({ entryId: entry.id, loaded: false, profile: null });
      return;
    }
    let cancelled = false;
    loadMeritsEntry(entry.id, entry.provenance.cbetaId)
      .then((profile) => {
        if (!cancelled) {
          setSingleEntryMerit({ entryId: entry.id, loaded: true, profile });
        }
      })
      .catch(() => {
        if (!cancelled) {
          setSingleEntryMerit({ entryId: entry.id, loaded: true, profile: null });
        }
      });
    return () => {
      cancelled = true;
    };
  }, [initialMeritIndex, entry.id, entry.provenance.cbetaId, activeParallelTab]);

  const [meritWikiLinkFinder, setMeritWikiLinkFinder] = useState<
    typeof FindMeritWikiLinksFn | null
  >(() => cachedFindMeritWikiLinks);

  // Step 2: Only if this entry lacks native own merits AND the user explicitly opens Merits/Notes,
  // lazily load the full merits index + 88 KiB meritWikiLinkEngine chunk in parallel.
  useEffect(() => {
    if (initialMeritIndex !== undefined && meritWikiLinkFinder) return;
    if (initialMeritIndex === undefined) {
      if (activeParallelTab !== 'merits' && activeParallelTab !== 'notes') return;
      if (singleEntryMerit.entryId !== entry.id || !singleEntryMerit.loaded) return;
      if (singleEntryMerit.profile?.hasMerits) return;
    }
    let cancelled = false;
    Promise.all([
      meritIndex ? Promise.resolve(meritIndex) : loadMeritsFullIndex(),
      meritWikiLinkFinder ? Promise.resolve(meritWikiLinkFinder) : loadMeritWikiLinkFinder(),
    ])
      .then(([idx, finder]) => {
        if (cancelled) return;
        if (finder && !meritWikiLinkFinder) setMeritWikiLinkFinder(() => finder);
        if (idx && !meritIndex) setMeritIndex(idx);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [initialMeritIndex, meritIndex, meritWikiLinkFinder, activeParallelTab, singleEntryMerit, entry.id]);

  // Strict own merit lookup; when absent, automatically resolve smart cross-scripture wiki-linked merits!
  const meritProfile = useMemo(() => {
    if (meritIndex) return resolveOwnMeritProfile(meritIndex, entry);
    if (singleEntryMerit.entryId === entry.id && singleEntryMerit.profile) {
      // Honor strict own-profile rules (never cross-attribute anthology/Fangshan chunks)
      return resolveOwnMeritProfile(
        {
          version: '2.0',
          generatedAt: '',
          entries: {
            [entry.id]: singleEntryMerit.profile,
            ...(entry.provenance.cbetaId
              ? { [`canon:${entry.provenance.cbetaId}`]: singleEntryMerit.profile }
              : {}),
          },
        },
        entry
      );
    }
    return null;
  }, [meritIndex, singleEntryMerit, entry]);
  const meritSummaryZh = meritProfile?.shortSummaryZh || meritProfile?.summaryZh || '';
  const meritModelLabel = meritProfile?.modelUsed || meritProfile?.model || 'Qwen3.5 / MITRA';

  const activeMeritWikiLinkFinder = meritWikiLinkFinder ?? cachedFindMeritWikiLinks;
  const linkedMerits = useMemo<MeritWikiLink[]>(() => {
    if (meritProfile?.hasMerits || !meritIndex || !activeMeritWikiLinkFinder) return [];
    return activeMeritWikiLinkFinder({
      entry,
      meritIndex,
      canonCatalog,
      allEntries,
      limit: 6,
    });
  }, [meritProfile?.hasMerits, meritIndex, activeMeritWikiLinkFinder, entry, canonCatalog, allEntries]);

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

  const entrySources = useMemo(() => collectEntrySources(entry), [entry]);
  const firstReadableSource = useMemo(
    () => entrySources.find((s) => s.exists) ?? entrySources[0] ?? null,
    [entrySources]
  );
  const hasReadableSource = entrySources.length > 0;
  const meritJumpNonceRef = useRef<number>(0);

  useEffect(() => {
    setMeritOrigSource(null);
    setMeritOrigLoadStatus('idle');
    setShowAllMeritSentences(false);
    setActiveMeritObjectFilter('ALL');
    setActiveMeritNameFilter('ALL');
    setMeritJumpTarget(null);
    setSelectedLinkedMeritIdx(0);
    setActiveLinkedSubEntityFilter('ALL');
    setShowAllLinkedMeritQuotes(false);
  }, [entry.id]);

  useEffect(() => {
    setActiveLinkedSubEntityFilter('ALL');
    setShowAllLinkedMeritQuotes(false);
  }, [selectedLinkedMeritIdx]);

  useEffect(() => {
    if (
      activeParallelTab !== 'merits' ||
      !firstReadableSource?.exists ||
      !meritProfile?.hasMerits ||
      meritOrigSource
    ) {
      return;
    }
    let cancelled = false;
    setMeritOrigLoadStatus('loading');
    setLoadingMeritSentences(true);
    Promise.all([
      import('../../services/sources/universalSourceService').then((m) =>
        m.loadUniversalOriginalSource(firstReadableSource, entry)
      ),
      meritHighlighterFn
        ? Promise.resolve(meritHighlighterFn)
        : import('../../core/merits/meritHighlighter').then(
            (m) => m.findMeritMatchesInParagraphs
          ),
    ])
      .then(([res, matcherFn]) => {
        if (!cancelled) {
          if (!meritHighlighterFn) {
            setMeritHighlighterFn(() => matcherFn);
          }
          setMeritOrigSource(res);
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
    firstReadableSource,
    meritProfile?.hasMerits,
    meritOrigSource,
    meritHighlighterFn,
    entry,
  ]);

  const activeMeritSourceId = firstReadableSource?.id ?? entry.provenance.cbetaId ?? entry.id;
  const activeMeritSourceLang =
    meritOrigSource?.lang === 'zh-Hant' ? 'lzh' : meritOrigSource?.lang;

  const aggregatedMeritMatches = useMemo(() => {
    if (!meritOrigSource || !meritProfile?.hasMerits || !meritHighlighterFn) return null;
    const direct = meritHighlighterFn(meritOrigSource.paragraphs, meritProfile, {
      sourceId: activeMeritSourceId,
      sourceLang: activeMeritSourceLang,
    });
    if (direct.sentences.length > 0) return direct;
    if (firstReadableSource?.kind === 'cbeta' && meritIndex) {
      const canonProfile = lookupFullMerit(
        meritIndex,
        firstReadableSource.id,
        firstReadableSource.id
      );
      if (canonProfile?.hasMerits) {
        const canonMatches = meritHighlighterFn(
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
    return direct;
  }, [
    meritOrigSource,
    meritProfile,
    meritHighlighterFn,
    activeMeritSourceId,
    activeMeritSourceLang,
    firstReadableSource,
    meritIndex,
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
    setActiveParallelTab('original');
  };
  const getInitialVisibleVerseLimit = () =>
    typeof window !== 'undefined' && window.innerWidth <= 960 ? 10 : 16;
  const [visibleVerseLimit, setVisibleVerseLimit] = useState<number>(() =>
    getInitialVisibleVerseLimit()
  );
  const loadMoreSentinelRef = useRef<HTMLDivElement | null>(null);
  const lastHandledNavNonceRef = useRef<number>(-1);
  const interlinearTokens = entry.provenance.cbetaInterlinearTokens || [];
  // Show the 悉昙逐字对音 tab for EVERY entry carrying real CBETA XML <cb:tt> #SD-* glyphs & IAST
  // (e.g. all 544 annotated DB1 Fangshan records including F28n1071 0006a14 with 571 tokens!)
  const hasInterlinearTab = interlinearTokens.length > 0;

  // Obsidian-style forward links (for Chinese-only DB1/DB2 entries) & backlinks (for Sanskrit entries)
  const chineseEntrySanskritLinks = useMemo(
    () =>
      isChineseOnly && allEntries.length > 0
        ? findSanskritLinksForEntry(entry, allEntries, 4)
        : [],
    [isChineseOnly, entry, allEntries]
  );

  const sanskritBacklinks = useMemo(
    () =>
      hasCompleteSanskrit && allEntries.length > 0
        ? findBacklinksForSanskritEntry(entry, allEntries, canonCatalog, 6)
        : [],
    [hasCompleteSanskrit, entry, allEntries, canonCatalog]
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
    rate: playbackSlice.rate,
    voice: playbackSlice.voice,
    mode: playbackSlice.mode,
  });

  // Reset active tab ONLY when entry.id actually changes (never clobbering initialParallelTab
  // on mount or user tab clicks while a deep-linked stub hydrates verses!)
  const prevTabEntryIdRef = useRef<string>(entry.id);
  useEffect(() => {
    if (prevTabEntryIdRef.current === entry.id) return;
    prevTabEntryIdRef.current = entry.id;
    userSelectedTabForEntryRef.current = null;
    const expectedCount = !entry.id.startsWith('canon-scripture-')
      ? getEntryExpectedVerseCount(entry.id)
      : 0;
    const willHaveVerses = entry.verses.length > 0 || expectedCount > 0;
    setActiveParallelTab(entry.id.startsWith('canon-scripture-') || !willHaveVerses ? 'original' : 'dharani');
    setVisibleVerseLimit(getInitialVisibleVerseLimit());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [entry.id]);

  // Execute each navigationRequest strictly ONCE per unique nonce!
  // Fixes the bug where clicking "同步跟诵" triggered a re-render that re-fired a stale `{ target: 'original' }` request!
  useEffect(() => {
    if (
      !navigationRequest ||
      navigationRequest.nonce === lastHandledNavNonceRef.current ||
      typeof document === 'undefined' ||
      typeof window === 'undefined'
    ) {
      return;
    }
    lastHandledNavNonceRef.current = navigationRequest.nonce;

    if (navigationRequest.target === 'original') {
      setActiveParallelTab('original');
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
      const timer = window.setTimeout(
        () => scrollToReaderElement('reader-hero-section', { topGap: 10 }),
        30
      );
      return () => window.clearTimeout(timer);
    }

    if (navigationRequest.target === 'dharani' && hasDharani) {
      if (
        navigationRequest.onlyIfDefaultTab &&
        userSelectedTabForEntryRef.current === entry.id
      ) {
        return;
      }
      setActiveParallelTab('dharani');
      return;
    }

    if (navigationRequest.target === 'interlinear' && hasInterlinearTab) {
      setActiveParallelTab('interlinear');
      return;
    }

    if (navigationRequest.target === 'merits') {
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

    if (navigationRequest.target === 'summary' && hasDharani) {
      setActiveParallelTab('dharani');
      if (!scriptConfig.showFullCombinedSummary) {
        onScriptConfigChange({ ...scriptConfig, showFullCombinedSummary: true });
      }
      const timer = window.setTimeout(
        () => scrollToReaderElement('full-dharani-combined-summary', { topGap: 12, highlight: true }),
        45
      );
      return () => window.clearTimeout(timer);
    }

    if (navigationRequest.target === 'hero') {
      const timer = window.setTimeout(
        () => scrollToReaderElement('reader-hero-section', { behavior: 'auto', topGap: 10 }),
        16
      );
      return () => window.clearTimeout(timer);
    }

    if (
      navigationRequest.target === 'verse' &&
      typeof navigationRequest.verseArrayIndex === 'number' &&
      hasDharani
    ) {
      setActiveParallelTab('dharani');
      const idx = navigationRequest.verseArrayIndex;
      const targetVerse = entry.verses[idx];
      if (!targetVerse) return;
      if (idx + 1 > visibleVerseLimit) {
        setVisibleVerseLimit(Math.min(entry.verses.length, idx + 32));
      }
      const timer = window.setTimeout(
        () => scrollToReaderElement(`verse-card-${targetVerse.id}`, { topGap: 14, highlight: true }),
        55
      );
      return () => window.clearTimeout(timer);
    }
  }, [navigationRequest, hasDharani, hasInterlinearTab, entry.verses, visibleVerseLimit, scriptConfig, onScriptConfigChange]);

  const currentPlaybackArrayIdx = useMemo(() => {
    if (!playbackSlice.isPlaying || playbackSlice.currentVerseIndex === null) return -1;
    const direct = entry.verses[playbackSlice.currentVerseIndex - 1];
    if (direct && direct.index === playbackSlice.currentVerseIndex) {
      return playbackSlice.currentVerseIndex - 1;
    }
    return entry.verses.findIndex((v) => v.index === playbackSlice.currentVerseIndex);
  }, [playbackSlice.isPlaying, playbackSlice.currentVerseIndex, entry.verses]);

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
          setVisibleVerseLimit((prev) => Math.min(entry.verses.length, prev + 24));
        }
      },
      {
        root: scrollRoot,
        rootMargin: '1200px 0px',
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
    <main className="reader-main" aria-label="经咒与数据库原典阅读窗口">
      <section id="reader-hero-section" className="reader-unified-window">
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
              {entry.titleZh}
            </h1>

            <div className="reader-clean-byline">
              {entry.translatorZh}
              {!isChineseOnly && !isCanonSutra && entry.titleSanskritIast
                ? ` · ${entry.titleSanskritIast}`
                : ''}
            </div>

            {meritProfile?.hasMerits && meritSummaryZh ? (
              <button
                type="button"
                className="reader-header-merit-strip"
                onClick={() => setActiveParallelTab('merits')}
                title="点击展开完整功德利益与原典依据"
              >
                <Sparkles size={13} style={{ flexShrink: 0, color: 'var(--accent-vermilion, #9a4418)' }} />
                <strong>功德利益：</strong>
                {meritProfile.tags.slice(0, 2).map((tg) => (
                  <span key={tg} className="canon-merit-tag">{tg}</span>
                ))}
                <span>{meritSummaryZh}</span>
              </button>
            ) : activeLinkedMerit ? (
              <button
                type="button"
                className="reader-header-merit-strip is-wikilinked"
                onClick={() => setActiveParallelTab('merits')}
                title={`智能双链自《${activeLinkedMerit.targetTitleZh}》（${activeLinkedMerit.targetCodeId}）· 点击展开完整双链功德利益`}
              >
                <Link2 size={13} style={{ flexShrink: 0 }} />
                <strong>双链功德：</strong>
                {activeLinkedMerit.tags.slice(0, 2).map((tg) => (
                  <span key={tg} className="canon-merit-tag">{tg}</span>
                ))}
                <span>{activeLinkedMerit.scopedSummaryZh}</span>
                <span className="merit-wikilink-inline-ref">
                  [[《{activeLinkedMerit.targetTitleZh.slice(0, 14)}
                  {activeLinkedMerit.targetTitleZh.length > 14 ? '…' : ''}》{' '}
                  {activeLinkedMerit.targetCodeId}]]
                </span>
              </button>
            ) : null}
          </div>

          <div className="reader-clean-actions">
            {canChant &&
              (playbackSlice.isPlaying ? (
                <button
                  id="hero-stop-chant-btn"
                  type="button"
                  className="btn-scholarly primary"
                  onClick={onStopPlayback}
                >
                  <Square size={14} />
                  <span>{playbackSlice.isLoadingAudio ? '准备中 · 停止' : '停止跟诵'}</span>
                </button>
              ) : (
                <button
                  id="hero-play-all-btn"
                  type="button"
                  className="btn-scholarly primary"
                  onMouseEnter={() => sanskritAudioEngine.prewarmVerses(entry.verses, 3)}
                  onFocus={() => sanskritAudioEngine.prewarmVerses(entry.verses, 3)}
                  onClick={handlePlayAllClick}
                >
                  <Play size={14} />
                  <span>梵音跟诵</span>
                </button>
              ))}

            <button
              id="hero-bookmark-btn"
              type="button"
              className={`btn-scholarly ${isBookmarked ? 'gold' : ''}`}
              onClick={onToggleBookmark}
            >
              <Bookmark size={14} />
              <span>{isBookmarked ? '已收藏' : '收藏'}</span>
            </button>

            <details className="reader-more-menu">
              <summary className="btn-scholarly">
                <SlidersHorizontal size={14} />
                <span>显示与工具</span>
              </summary>
              <div className="reader-more-popover">
                {canChant && (
                  <div className="reader-more-section">
                    <div className="reader-more-section-title">显示文字层级</div>
                    <div className="reader-more-checks-grid">
                      {SCRIPT_LAYER_CHECKS.map((item) => {
                        const checked = Boolean(scriptConfig[item.key]);
                        return (
                          <label key={item.key} className="reader-more-check-item">
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={() =>
                                onScriptConfigChange({
                                  ...scriptConfig,
                                  [item.key]: !checked,
                                })
                              }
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
                          { id: 'neural-vits-48k', label: '48kHz 神经VITS' },
                          { id: 'neural-resonance-hall', label: '神经·殿堂共鸣' },
                          { id: 'neural-vedic-chant', label: '神经·定调梵呗' },
                          { id: 'studio-vocal-chant', label: '纯共振峰合成' },
                          { id: 'mandarin-phonetic-guide', label: '普通话谐音领读' },
                        ] as Array<{ id: AudioEngineMode; label: string }>
                      ).map((m) => (
                        <button
                          key={m.id}
                          type="button"
                          className={`script-toggle-chip ${playbackSlice.mode === m.id ? 'active' : ''}`}
                          onClick={() => sanskritAudioEngine.setMode(m.id)}
                        >
                          {m.label}
                        </button>
                      ))}
                      <button
                        id="hero-voice-male-btn"
                        type="button"
                        className={`script-toggle-chip ${playbackSlice.voice === 'male' ? 'active' : ''}`}
                        onClick={() => sanskritAudioEngine.setVoice('male')}
                      >
                        男声
                      </button>
                      <button
                        id="hero-voice-female-btn"
                        type="button"
                        className={`script-toggle-chip ${playbackSlice.voice === 'female' ? 'active' : ''}`}
                        onClick={() => sanskritAudioEngine.setVoice('female')}
                      >
                        女声
                      </button>
                      <button
                        id="hero-om-drone-btn"
                        type="button"
                        className={`script-toggle-chip ${playbackSlice.omDroneActive ? 'active' : ''}`}
                        onClick={() => sanskritAudioEngine.toggleOmDrone()}
                      >
                        {playbackSlice.omDroneActive ? 'Om共振中' : 'Om共振场'}
                      </button>
                    </div>
                    <div style={{ display: 'flex', gap: '0.45rem', flexWrap: 'wrap', marginTop: '0.45rem' }}>
                      <button
                        id="hero-export-mp3-btn"
                        type="button"
                        className="btn-scholarly"
                        disabled={isExporting}
                        onClick={() => triggerDownload('mp3')}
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
                        onClick={() => triggerDownload('wav')}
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
                        onClick={() => triggerShare(null)}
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
                        onClick={() => onAskBuddhistAi(entry)}
                      >
                        <Sparkles size={13} />
                        <span>问佛经 AI</span>
                      </button>
                    )}
                    <button
                      id="hero-open-provenance-btn"
                      type="button"
                      className="btn-scholarly"
                      onClick={() => setShowProvenanceModal(true)}
                    >
                      <ShieldCheck size={13} />
                      <span>版本校勘出处</span>
                    </button>
                    {hasReadableSource && (
                      <button
                        id="hero-open-fulltext-btn"
                        type="button"
                        className="btn-scholarly"
                        onClick={() => setShowFullTextModal(true)}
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
                  onClick={() => selectParallelTab('original')}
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
                  onClick={() => selectParallelTab('dharani')}
                >
                  <ScrollText size={15} />
                  <span>经中古汉咒语</span>
                  <span className="parallel-tab-badge">{entry.verses.length}句</span>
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
                  onClick={() => selectParallelTab('dharani')}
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
                  <span className="parallel-tab-badge">{entry.verses.length}句</span>
                </button>
              )}

              {hasReadableSource && (
                <button
                  id="parallel-tab-original"
                  type="button"
                  role="tab"
                  aria-selected={activeParallelTab === 'original'}
                  className={`reader-parallel-tab ${activeParallelTab === 'original' ? 'active' : ''}`}
                  onClick={() => selectParallelTab('original')}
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
              onClick={() => selectParallelTab('interlinear')}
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
            onClick={() => selectParallelTab('merits')}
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
            onClick={() => selectParallelTab('notes')}
          >
            <Info size={15} />
            <span>出处与双链</span>
          </button>
        </nav>

        <div className="reader-parallel-body">
          {activeParallelTab === 'original' && hasReadableSource && (
            <Suspense fallback={<div style={{ padding: '1.5rem', textAlign: 'center', color: 'var(--text-secondary)' }}>正在载入原典全文面板…</div>}>
              <InlineOriginalTextPanel
                entry={entry}
                mode="inline"
                onOpenModal={() => setShowFullTextModal(true)}
                allEntries={allEntries}
                onOpenWikiLinkEntry={onOpenWikiLinkEntry}
                meritProfile={meritProfile}
                meritIndex={meritIndex}
                meritJumpTarget={meritJumpTarget}
              />
            </Suspense>
          )}

          {activeParallelTab === 'interlinear' && hasInterlinearTab && (
            <div id="reader-interlinear-section">
              <Suspense fallback={<div style={{ padding: '1.5rem', textAlign: 'center', color: 'var(--text-secondary)' }}>正在载入悉昙逐字对音矩阵…</div>}>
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
                        const shortTitle =
                          lm.targetTitleZh.length > 16
                            ? `${lm.targetTitleZh.slice(0, 16)}…`
                            : lm.targetTitleZh;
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
                        双链定位至《{activeLinkedMerit.targetTitleZh.slice(0, 14)}》原文高亮 →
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
                                  {q.sectionHeading ? ` · ${q.sectionHeading.slice(0, 22)}` : ''}
                                </span>
                                <span className="merit-quote-agg-jump">
                                  双链定位原经高亮 →
                                </span>
                              </div>
                              <div className="merit-quote-agg-text">
                                「{q.quote.length > 260 ? `${q.quote.slice(0, 260)}…` : q.quote}」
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
                                  {sent.sectionHeading ? ` · ${sent.sectionHeading.slice(0, 22)}` : ''}
                                </span>
                                <span className="merit-quote-agg-jump">回原文高亮 →</span>
                              </div>
                              <div className="merit-quote-agg-text">
                                「{sent.text.length > 260 ? `${sent.text.slice(0, 260)}…` : sent.text}」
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

          {activeParallelTab === 'dharani' && isEntryHydratingVerses && (
            <div className="verse-card" role="status" style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '0.55rem', padding: '1.5rem', color: 'var(--text-secondary)' }}>
              <Loader2 size={16} className="spin-icon" />
              <span>正在载入本篇陀罗尼咒文（共 {expectedVerseCount} 句）…</span>
            </div>
          )}

          {activeParallelTab === 'dharani' && hasDharani && (
            <div id="reader-dharani-section-anchor" className="verses-stack">
              <FullDharaniSummaryCard
                entry={entry}
                config={scriptConfig}
                activeVerseIndex={playbackSlice.isPlaying ? playbackSlice.currentVerseIndex : null}
                onPlayVerse={canChant ? onPlaySingleVerse : undefined}
                onPlaySyllable={onPlaySingleSyllable}
                onOpenInterlinearTab={hasInterlinearTab ? () => setActiveParallelTab('interlinear') : undefined}
                onToggleBracketIast={() =>
                  onScriptConfigChange({
                    ...scriptConfig,
                    showPhoneticIastBracket: !scriptConfig.showPhoneticIastBracket,
                  })
                }
                onToggleHideDerivedReference={() =>
                  onScriptConfigChange({
                    ...scriptConfig,
                    hideDerivedReference: !scriptConfig.hideDerivedReference,
                  })
                }
                sanskritLinks={chineseEntrySanskritLinks}
                onOpenWikiLinkEntry={onOpenWikiLinkEntry}
              />

              {/* Obsidian-style Backlinks strip on Sanskrit dhāraṇī entries -> linked Chinese sutras & other DB witnesses */}
              {hasCompleteSanskrit &&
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
                            {bl.titleZh.replace(/^【[^】]+】\s*/, '')}
                          </span>
                          <span className="obsidian-link-db">{bl.dbLabel}</span>
                          <span className="obsidian-bracket">]]</span>
                          <ArrowUpRight size={12} />
                        </button>
                      ))}
                    </div>
                  </div>
                )}

              {(entry.verses.length > 1 || canChant) &&
                entry.verses.slice(0, effectiveVerseLimit).map((verse, idx) => {
                  const isVersePlaying =
                    canChant &&
                    playbackSlice.isPlaying &&
                    playbackSlice.currentVerseIndex === verse.index;
                  return (
                    <VerseBlock
                      key={verse.id}
                      verse={verse}
                      config={scriptConfig}
                      isVersePlaying={isVersePlaying}
                      isLoadingAudio={isVersePlaying ? playbackSlice.isLoadingAudio : false}
                      activeSyllableIndex={
                        externalPlaybackState
                          ? (isVersePlaying ? externalPlaybackState.currentSyllableIndex : null)
                          : undefined
                      }
                      verseProgress={
                        externalPlaybackState
                          ? (isVersePlaying ? externalPlaybackState.verseProgress : 0)
                          : undefined
                      }
                      autoScroll={playbackSlice.autoScroll}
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
          <OriginalFullTextModal entry={entry} onClose={() => setShowFullTextModal(false)} />
        </Suspense>
      )}

      {hasDharani && !onRequestShare && localShareTargetVerse.open && (
        <Suspense fallback={null}>
          <DharaniShareModal
            entry={entry}
            scriptConfig={scriptConfig}
            playbackState={externalPlaybackState}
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
  );
};

export const DharaniReader = React.memo(DharaniReaderInner);
