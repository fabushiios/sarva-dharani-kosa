import { isSoleScriptureEntry } from '../../core/taishoEntryMatch';
import React, { useState, useMemo, useEffect, useDeferredValue } from 'react';
import {
  Library,
  Search,
  ExternalLink,
  FileCode,
  Loader2,
  X,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  ChevronDown,
} from 'lucide-react';
import type {
  ActiveWorkspaceTab,
  DharaniEntry,
  DharaniVerse,
  ScriptVisibilityConfig,
} from '../../types/kosaTypes';
import type { TaishoMikkyoFileEntry } from '../../data/kosa-generated/taishoMikkyoIndex';
import * as cloudCorpusService from '../../services/corpus/cloudCorpusService';
import {
  fetchAndParseCbetaXmlLive,
  parseCbetaXml,
  type LiveParsedCbetaSutra,
  type LiveParsedDharaniBlock,
} from '../../services/cbeta/cbetaLiveService';
import { loadCanonText } from '../../services/canon/canonLibraryService';
import type { CanonCatalogItem } from '../../core/canon/canonLibraryTypes';
import type { MeritWikiLink } from '../../core/links/meritWikiLinkEngine';
import type { MeritEvidenceQuote } from '../../services/corpus/meritsService';
import {
  sanskritAudioEngine,
  type PlaybackState,
} from '../../services/audio/sanskritAudioEngine';
import {
  generateVerseChinesePhonetics,
  buildWordGlossesFromIast,
} from '../../core/sanskrit/phoneticMapper';
import { translateSanskritVerse } from '../../core/sanskrit/sanskritLexicon';
import { normalizeLiteralSearchText } from '../../core/search/searchEngine';
import {
  DharaniReader,
  type ReaderNavigationRequest,
} from '../reader/DharaniReader';

const DEFAULT_TAISHO_SEED_FILE: TaishoMikkyoFileEntry = {
  id: 'T19n0974B',
  vol: 'T19',
  fileName: 'T19n0974B.xml',
  sizeBytes: 18420,
  titleZh: '佛顶尊胜陀罗尼经',
  titleTrad: '佛頂尊勝陀羅尼經',
  translator: '唐 佛陀波利译',
  dharaniBlockCount: 1,
  blockTitles: ['佛顶尊胜陀罗尼'],
  sampleDharanis: ['曩谟薄伽伐帝 怛喇路枳也 钵啰底尾始瑟吒耶 勃陀耶 薄伽伐帝'],
  rawXmlUrl:
    'https://raw.githubusercontent.com/cbeta-org/xml-p5/master/T/T19/T19n0974B.xml',
  cbetaOnlineUrl: 'https://cbetaonline.dila.edu.tw/zh/T19n0974B',
};

const TAISHO_WINDOW_HALF = 40;
const TAISHO_WINDOW_STEP = 60;

type CloudCorpusWithTaisho = typeof cloudCorpusService & {
  loadTaishoIndexShard?: () => Promise<TaishoMikkyoFileEntry[]>;
};

let cachedTaishoFileIndex: TaishoMikkyoFileEntry[] | null = null;
let taishoFileIndexPromise: Promise<TaishoMikkyoFileEntry[]> | null = null;

function loadTaishoFileIndexAsync(): Promise<TaishoMikkyoFileEntry[]> {
  if (cachedTaishoFileIndex) return Promise.resolve(cachedTaishoFileIndex);
  if (taishoFileIndexPromise) return taishoFileIndexPromise;
  const svc = cloudCorpusService as CloudCorpusWithTaisho;
  taishoFileIndexPromise = (async () => {
    try {
      if (typeof svc.loadTaishoIndexShard === 'function') {
        const list = await svc.loadTaishoIndexShard();
        if (Array.isArray(list) && list.length > 0) {
          cachedTaishoFileIndex = list;
          return list;
        }
      }
      const res = await cloudCorpusService.fetchCachedJsonShard<TaishoMikkyoFileEntry[]>(
        'shard-taisho-index.json'
      );
      if (Array.isArray(res.data) && res.data.length > 0) {
        cachedTaishoFileIndex = res.data;
        return res.data;
      }
    } catch {
      // Fallback to seed item if offline and uncached
    }
    return [DEFAULT_TAISHO_SEED_FILE];
  })();
  return taishoFileIndexPromise;
}

interface TaishoCanonExplorerProps {
  initialScriptureId?: string | null;
  allEntries: DharaniEntry[];
  canonCatalog?: CanonCatalogItem[];
  scriptConfig: ScriptVisibilityConfig;
  onScriptConfigChange: (updated: ScriptVisibilityConfig) => void;
  bookmarkedIds: Set<string>;
  onToggleBookmark: (id: string) => void;
  playbackState: PlaybackState;
  onNavigateTab?: (tab: ActiveWorkspaceTab) => void;
  onActiveEntryChange?: (entry: DharaniEntry) => void;
  onAskBuddhistAi?: (entry: DharaniEntry) => void;
  onOpenWikiLinkEntry?: (targetEntry: DharaniEntry) => void;
  onOpenWikiLinkCanon?: (item: CanonCatalogItem) => void;
  onOpenWikiLinkMeritTarget?: (link: MeritWikiLink) => void;
  onOpenWikiLinkMeritQuote?: (link: MeritWikiLink, quote: MeritEvidenceQuote) => void;
}

const TaishoCanonExplorerInner: React.FC<TaishoCanonExplorerProps> = ({
  initialScriptureId,
  allEntries,
  canonCatalog = [],
  scriptConfig,
  onScriptConfigChange,
  bookmarkedIds,
  onToggleBookmark,
  playbackState,
  onNavigateTab,
  onActiveEntryChange,
  onAskBuddhistAi,
  onOpenWikiLinkEntry,
  onOpenWikiLinkCanon,
  onOpenWikiLinkMeritTarget,
  onOpenWikiLinkMeritQuote,
}) => {
  const [taishoFileIndex, setTaishoFileIndex] = useState<TaishoMikkyoFileEntry[]>(
    () => cachedTaishoFileIndex ?? [DEFAULT_TAISHO_SEED_FILE]
  );
  const [selectedVol, setSelectedVol] = useState<'ALL' | 'T18' | 'T19' | 'T20' | 'T21'>('ALL');
  const [query, setQuery] = useState('');
  const deferredQuery = useDeferredValue(query);
  const [extraBefore, setExtraBefore] = useState(0);
  const [extraAfter, setExtraAfter] = useState(0);
  const [mobileDrawerOpen, setMobileDrawerOpen] = useState(false);
  const [navRequest, setNavRequest] = useState<ReaderNavigationRequest | null>(null);
  const [selectedFile, setSelectedFile] = useState<TaishoMikkyoFileEntry>(() => {
    const initialList = cachedTaishoFileIndex ?? [DEFAULT_TAISHO_SEED_FILE];
    if (initialScriptureId) {
      const found = initialList.find((f) => f.id === initialScriptureId);
      if (found) return found;
    }
    return initialList.find((f) => f.id === 'T19n0974B') || initialList[0];
  });
  const [selectedMantraIdx, setSelectedMantraIdx] = useState(0);
  const [liveSutra, setLiveSutra] = useState<LiveParsedCbetaSutra | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    loadTaishoFileIndexAsync()
      .then((list) => {
        if (cancelled || list.length === 0) return;
        setTaishoFileIndex(list);
        setSelectedFile((prev) => {
          const targetId = initialScriptureId || prev.id;
          return (
            list.find((f) => f.id === targetId) ||
            list.find((f) => f.id === 'T19n0974B') ||
            list[0]
          );
        });
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [initialScriptureId]);

  useEffect(() => {
    if (initialScriptureId) {
      const found = taishoFileIndex.find((f) => f.id === initialScriptureId);
      if (found) {
        setSelectedFile(found);
        setSelectedMantraIdx(0);
        setNavRequest({ target: 'hero', nonce: Date.now() });
      }
    }
  }, [initialScriptureId, taishoFileIndex]);

  useEffect(() => {
    setSelectedMantraIdx(0);
  }, [selectedFile.id]);

  useEffect(() => {
    setExtraBefore(0);
    setExtraAfter(0);
  }, [selectedVol, deferredQuery]);

  const totalDharaniBlocks = useMemo(
    () =>
      taishoFileIndex.length > 1
        ? taishoFileIndex.reduce((acc, item) => acc + (item.dharaniBlockCount || 0), 0)
        : 14485,
    [taishoFileIndex]
  );

  const filteredFiles = useMemo(() => {
    const q = normalizeLiteralSearchText(deferredQuery);
    return taishoFileIndex.filter((item) => {
      if (selectedVol !== 'ALL' && item.vol !== selectedVol) return false;
      if (!q) return true;
      const hay = normalizeLiteralSearchText(
        `${item.id} ${item.titleZh} ${item.titleTrad} ${item.translator} ${(item.blockTitles || []).join(' ')} ${(item.sampleDharanis || []).join(' ')}`
      );
      return hay.includes(q);
    });
  }, [taishoFileIndex, selectedVol, deferredQuery]);

  const currentFileIdx = useMemo(
    () => filteredFiles.findIndex((f) => f.id === selectedFile.id),
    [filteredFiles, selectedFile.id]
  );

  const { windowStart, windowEnd, visibleFiles } = useMemo(() => {
    const total = filteredFiles.length;
    if (total === 0) {
      return { windowStart: 0, windowEnd: 0, visibleFiles: [] as TaishoMikkyoFileEntry[] };
    }
    const anchor = currentFileIdx >= 0 ? currentFileIdx : 0;
    const start = Math.max(0, anchor - TAISHO_WINDOW_HALF - extraBefore);
    const end = Math.min(
      total,
      Math.max(anchor + TAISHO_WINDOW_HALF, TAISHO_WINDOW_HALF * 2) + extraAfter
    );
    return {
      windowStart: start,
      windowEnd: end,
      visibleFiles: filteredFiles.slice(start, end),
    };
  }, [filteredFiles, currentFileIdx, extraBefore, extraAfter]);

  useEffect(() => {
    let cancelled = false;
    setLiveSutra(null);
    setLoading(true);
    setError(null);

    const loadScriptureWithFallbacks = async (): Promise<LiveParsedCbetaSutra> => {
      // 1. Prefer CDN/same-origin prebuilt CBETA canon shard (fast & China-accessible via /hf-cdn/canon/)
      try {
        const canonFile = await loadCanonText({ id: selectedFile.id, collection: 'T' });
        if (canonFile && Array.isArray(canonFile.paragraphs) && canonFile.paragraphs.length > 0) {
          const dharaniBlocks: LiveParsedDharaniBlock[] = [];
          let lastHeading: string | undefined;
          const fullParagraphs = canonFile.paragraphs.map(([k, txt]) => {
            const kind: 'head' | 'dharani' | 'text' =
              k === 'h' ? 'head' : k === 'd' ? 'dharani' : 'text';
            if (kind === 'head' && txt.trim().length <= 42) {
              lastHeading = txt.trim();
            } else if (kind === 'dharani' && txt.trim()) {
              const trimmed = txt.trim();
              const clauses = trimmed
                .split(/[。！？；\n]+/)
                .map((s) => s.trim())
                .filter(Boolean);
              const extractedNotes = Array.from(
                new Set(
                  (
                    trimmed.match(
                      /[（(](?:二合|三合|引|轉舌|转舌|彈舌|弹舌|上|去|入|重|輕|轻|長|长|短|反|切|音[^）)]{0,6})[）)]/g
                    ) || []
                  ).map((n) => n.slice(1, -1))
                )
              );
              dharaniBlocks.push({
                index: dharaniBlocks.length + 1,
                blockTitleZh: lastHeading,
                text: trimmed,
                clauses: clauses.length > 0 ? clauses : [trimmed],
                tangNotes: extractedNotes,
              });
            }
            return { kind, text: txt };
          });
          const bodyPreviewText = fullParagraphs
            .filter((p) => p.kind === 'text')
            .slice(0, 6)
            .map((p) => p.text)
            .join('\n')
            .slice(0, 520);
          return {
            id: selectedFile.id,
            vol: selectedFile.vol,
            titleZh: canonFile.title || selectedFile.titleZh,
            translator: canonFile.byline || selectedFile.translator,
            cbetaOnlineUrl: `https://cbetaonline.dila.edu.tw/zh/${selectedFile.id}`,
            rawXmlUrl: selectedFile.rawXmlUrl,
            dharaniBlocks,
            fullParagraphs,
            bodyPreviewText,
            rawXmlSnippet: fullParagraphs.slice(0, 6).map((p) => p.text).join('\n'),
          };
        }
      } catch {
        // Fall through to XML proxy / direct GitHub XML
      }

      // 2. Try same-origin /source-proxy/ before direct GitHub raw URL
      try {
        const proxyResp = await fetch(
          `/source-proxy/?url=${encodeURIComponent(selectedFile.rawXmlUrl)}`
        );
        if (proxyResp.ok) {
          const xmlText = await proxyResp.text();
          if (xmlText && !/^\s*<!doctype\s+html/i.test(xmlText)) {
            return parseCbetaXml(
              selectedFile.id,
              selectedFile.vol,
              xmlText,
              selectedFile.rawXmlUrl
            );
          }
        }
      } catch {
        // Fall through to direct GitHub raw fetch
      }

      return fetchAndParseCbetaXmlLive(selectedFile.id, selectedFile.vol, selectedFile.rawXmlUrl);
    };

    loadScriptureWithFallbacks()
      .then((res) => {
        if (!cancelled) {
          setLiveSutra(res);
          setLoading(false);
        }
      })
      .catch((err: unknown) => {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : '解析 CBETA XML 失败');
          setLoading(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [selectedFile]);

  const standaloneTaishoEntries = useMemo<DharaniEntry[]>(() => {
    const escapedId = selectedFile.id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const exactIdRe = new RegExp(`(?<![A-Za-z0-9])${escapedId}(?![A-Za-z0-9])`, 'i');
    const targetUpper = selectedFile.id.toUpperCase();
    // Strictly require real verse content (`verses.length > 0`) and exclude DB23 Hōbōgirin
    // empty-verse pointer records so curated matching never hijacks CBETA dhāraṇī blocks.
    const exactCuratedEntries = allEntries.filter(
      (e) =>
        e.verses.length > 0 &&
        e.provenance.databaseId !== 'db2_taisho_ext' &&
        e.provenance.databaseId !== 'db23_sat_iconography_hbg' &&
        ((e.provenance.cbetaId || '').toUpperCase() === targetUpper ||
          exactIdRe.test(e.taishoNo)) &&
        isSoleScriptureEntry(e, selectedFile.id)
    );

    const blocks: LiveParsedDharaniBlock[] =
      liveSutra && liveSutra.dharaniBlocks.length > 0
        ? liveSutra.dharaniBlocks
        : selectedFile.sampleDharanis.map((txt, i) => ({
            index: i + 1,
            blockTitleZh: undefined,
            text: txt,
            clauses: [txt],
            tangNotes: [] as string[],
            siddhamText: undefined,
            iastText: undefined,
          }));

    if (exactCuratedEntries.length > 0 && blocks.length <= exactCuratedEntries.length) {
      return exactCuratedEntries;
    }

    const buildStandaloneBlockEntry = (
      blk: LiveParsedDharaniBlock,
      totalBlocks: number
    ): DharaniEntry => {
      const hasDbIast = Boolean(blk.iastText && blk.iastText.trim().length > 0);
      const hasDbSiddham = Boolean(
        blk.siddhamText && /[\u{11580}-\u{115FF}]/u.test(blk.siddhamText)
      );
      const clauses = blk.clauses && blk.clauses.length > 0 ? blk.clauses : [blk.text];
      const rawIastClauses = hasDbIast
        ? blk
            .iastText!.split(/\s*\|\|?\s*/)
            .map((s) => s.trim())
            .filter(Boolean)
        : [];
      const rawSiddhamClauses = hasDbSiddham
        ? blk
            .siddhamText!.split(/\s*(?:𑗃|𑗂|\|\|?|\n)+\s*/)
            .map((s) => s.trim())
            .filter(Boolean)
        : [];

      const verses: DharaniVerse[] = clauses.map((clauseZh, cIdx) => {
        const clauseHasDbIast =
          hasDbIast && (rawIastClauses.length === clauses.length || clauses.length === 1);
        const clauseHasDbSiddham =
          hasDbSiddham &&
          (clauses.length === 1 || rawSiddhamClauses.length === clauses.length);
        const matchedIast = clauseHasDbIast
          ? rawIastClauses.length === clauses.length
            ? rawIastClauses[cIdx]
            : blk.iastText!.trim()
          : '';
        const matchedSiddham = clauseHasDbSiddham
          ? rawSiddhamClauses.length === clauses.length
            ? rawSiddhamClauses[cIdx]
            : blk.siddhamText!.trim()
          : undefined;
        const phonetics = matchedIast ? generateVerseChinesePhonetics(matchedIast) : null;
        const sem = matchedIast ? translateSanskritVerse(matchedIast) : null;

        return {
          id: `${selectedFile.id}-b${blk.index}-v${cIdx + 1}`,
          index: cIdx + 1,
          iast: matchedIast,
          siddhamOriginal: matchedSiddham,
          classicalTranslitZh: clauseZh || phonetics?.classicalTranslitZh || '',
          modernPhoneticZh: phonetics?.modernPhoneticZh || '',
          meaningZh: sem?.meaningZh || '',
          meaningEn: sem?.meaningEn || '',
          tangNoteZh:
            cIdx === 0 && blk.tangNotes.length > 0
              ? blk.tangNotes.join('；')
              : `《${selectedFile.titleZh}》第 ${blk.index} 则真言 · 第 ${cIdx + 1}/${clauses.length} 句（${selectedFile.translator}）`,
          words: matchedIast ? buildWordGlossesFromIast(matchedIast) : [],
          fieldSources: {
            siddham: clauseHasDbSiddham ? 'db-original' : 'derived-reference',
            devanagari: 'derived-reference',
            iast: clauseHasDbIast ? 'db-original' : 'derived-reference',
            modernPhoneticZh: 'derived-reference',
            classicalTranslitZh: 'db-original',
            ipa: 'derived-reference',
            prosody: 'derived-reference',
            meaningZh: 'derived-reference',
            meaningEn: 'derived-reference',
            words: 'derived-reference',
          },
        };
      });

      const rubricLabel = blk.blockTitleZh
        ? ` · ${blk.blockTitleZh}`
        : totalBlocks > 1
        ? ` · 第 ${blk.index}/${totalBlocks} 则独立真言`
        : '';

      return {
        id: `taisho-live-${selectedFile.id}-b${blk.index}`,
        categoryId: 'prajna-sutra-hrdaya',
        titleZh: `${selectedFile.id} 《${selectedFile.titleZh}》${rubricLabel}`,
        titleSanskritIast: `Taishō ${selectedFile.id}${totalBlocks > 1 ? ` · Mantra #${blk.index}` : ''} (${selectedFile.titleTrad || selectedFile.titleZh})`,
        titleEnglish: `Taishō Esoteric Canon ${selectedFile.id} (${selectedFile.vol})${totalBlocks > 1 ? ` — Standalone Dhāraṇī #${blk.index}/${totalBlocks}` : ''}`,
        taishoNo: `${selectedFile.id} (${selectedFile.vol})`,
        translatorZh: selectedFile.translator,
        sutraSourceZh: `《大正新修大藏经》${selectedFile.vol} 册密教部《${selectedFile.titleZh}》`,
        deityZh: blk.blockTitleZh || '密教部三宝诸尊',
        bijaIast: 'oṃ',
        meritsAndSummaryZh: `大正新修大藏经·密教部 ${selectedFile.vol} 册《${selectedFile.titleZh}》（${selectedFile.translator}）。本经共含 ${totalBlocks} 则原典真言，页面已同时呈现整卷经典原文全文与当前第 ${blk.index}/${totalBlocks} 则真言多体发音解析。`,
        recitationTipsZh: `对照上方整卷原文与下方唐宋古汉语音译、现代梵音拼读持诵。`,
        provenance: {
          sourceType: 'CBETA-XML-P5',
          cbetaId: selectedFile.id,
          cbetaRawXmlUrl: selectedFile.rawXmlUrl,
          cbetaOnlineUrl: `https://cbetaonline.dila.edu.tw/zh/${selectedFile.id}`,
          editionCitation: `Taishō Tripiṭaka Vol. ${selectedFile.vol}, No. ${selectedFile.id}, Dhāraṇī #${blk.index} (${selectedFile.translator})`,
          manuscriptNotesZh: `实时解析自 CBETA XML-P5 (${selectedFile.id}.xml)。`,
          rawSnippet: blk.text,
        },
        verses,
      };
    };

    if (blocks.length > 0) {
      const perBlockEntries = blocks.map((blk) =>
        buildStandaloneBlockEntry(blk, blocks.length)
      );
      if (exactCuratedEntries.length === 0) {
        return perBlockEntries;
      }
      const normKey = (s: string) =>
        s.replace(/[\s，。、；：！？（）()\[\]「」『』《》〈〉·]/g, '').slice(0, 24);
      const curatedTextKeys = exactCuratedEntries
        .map((e) => normKey(e.verses.map((v) => v.classicalTranslitZh).join('')))
        .filter((k) => k.length >= 6);
      const dedupedBlocks = perBlockEntries.filter((blkEntry) => {
        const blkKey = normKey(blkEntry.verses.map((v) => v.classicalTranslitZh).join(''));
        if (blkKey.length < 6) return true;
        return !curatedTextKeys.some((ck) => ck.includes(blkKey) || blkKey.includes(ck));
      });
      return [...exactCuratedEntries, ...dedupedBlocks];
    }

    // Pure Chinese ritual scripture without <p cb:type="dharani">: pass `verses: []` so DharaniReader
    // hides all Dharani-specific controls and displays the full original ritual text cleanly!
    return [
      {
        id: `taisho-live-${selectedFile.id}`,
        categoryId: 'prajna-sutra-hrdaya',
        titleZh: `${selectedFile.id} 《${selectedFile.titleZh}》`,
        titleSanskritIast: `Taishō ${selectedFile.id} · ${selectedFile.titleTrad || selectedFile.titleZh}`,
        titleEnglish: `Taishō Tripiṭaka Esoteric Canon ${selectedFile.id} (${selectedFile.vol})`,
        taishoNo: `${selectedFile.id} (${selectedFile.vol})`,
        translatorZh: selectedFile.translator,
        sutraSourceZh: `《大正新修大藏经》${selectedFile.vol} 册密教部《${selectedFile.titleZh}》`,
        deityZh: '密教部坛法仪轨原典',
        meritsAndSummaryZh: `大正新修大藏经·密教部 ${selectedFile.vol} 册《${selectedFile.titleZh}》（${selectedFile.translator}）。本卷为不含独立陀罗尼段落之纯汉文坛法仪轨，已自动隐藏陀罗尼专属栏目并直接为您展开整卷原典全文。`,
        recitationTipsZh: '',
        provenance: {
          sourceType: 'CBETA-XML-P5',
          cbetaId: selectedFile.id,
          cbetaRawXmlUrl: selectedFile.rawXmlUrl,
          cbetaOnlineUrl: `https://cbetaonline.dila.edu.tw/zh/${selectedFile.id}`,
          editionCitation: `Taishō Tripiṭaka Vol. ${selectedFile.vol}, No. ${selectedFile.id} (${selectedFile.translator})`,
          manuscriptNotesZh: `实时解析自 CBETA XML-P5 (${selectedFile.id}.xml) 原典全文。`,
          rawSnippet: liveSutra?.rawXmlSnippet,
        },
        verses: [],
      },
    ];
  }, [allEntries, selectedFile, liveSutra]);

  const unifiedTaishoEntry =
    standaloneTaishoEntries[Math.min(selectedMantraIdx, standaloneTaishoEntries.length - 1)] ||
    standaloneTaishoEntries[0];

  useEffect(() => {
    onActiveEntryChange?.(unifiedTaishoEntry);
  }, [onActiveEntryChange, unifiedTaishoEntry]);

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>
      <div className="section-panel" style={{ padding: '0.95rem 1.2rem' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.75rem' }}>
          <div style={{ minWidth: 0 }}>
            <h2 style={{ fontSize: '1.14rem', display: 'flex', alignItems: 'center', gap: '0.45rem' }}>
              <Library size={19} color="var(--accent-vermilion)" style={{ flexShrink: 0 }} />
              <span>
                大正新修大藏经·密教部全集（T18–T21 共 {taishoFileIndex.length > 1 ? taishoFileIndex.length : 614} 经 ·{' '}
                {totalDharaniBlocks.toLocaleString()} 段真言）
              </span>
            </h2>
            <p style={{ fontSize: '0.81rem', color: 'var(--text-secondary)', marginTop: '0.2rem' }}>
              全量呈现 614 部密教部经典整卷原文；含真言经典同步展示陀罗尼多体对照，纯汉文仪轨直接展示纯净原文。
            </p>
          </div>
          {liveSutra && (
            <div style={{ display: 'flex', gap: '0.45rem', flexWrap: 'wrap' }}>
              <a
                href={liveSutra.cbetaOnlineUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="btn-scholarly primary"
              >
                <ExternalLink size={14} />
                <span>CBETA 阅藏</span>
              </a>
              <a
                href={liveSutra.rawXmlUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="btn-scholarly"
              >
                <FileCode size={14} />
                <span>原始 XML</span>
              </a>
            </div>
          )}
        </div>
      </div>

      <div className="canon-reader-grid">
        <div className="mobile-catalog-bar">
          <button
            type="button"
            className="mobile-catalog-trigger-btn"
            onClick={() => setMobileDrawerOpen(true)}
          >
            <Library size={15} />
            <span>密教部目录 · {filteredFiles.length}经</span>
          </button>

          <div className="mobile-catalog-nav-group">
            <button
              type="button"
              className="mobile-step-btn"
              disabled={currentFileIdx <= 0}
              onClick={() => {
                if (currentFileIdx > 0) {
                  sanskritAudioEngine.stop();
                  setSelectedFile(filteredFiles[currentFileIdx - 1]);
                }
              }}
            >
              <ChevronLeft size={14} />
              <span className="mobile-step-label">上一经</span>
            </button>

            <button
              type="button"
              className="mobile-step-btn"
              disabled={currentFileIdx < 0 || currentFileIdx >= filteredFiles.length - 1}
              onClick={() => {
                if (currentFileIdx >= 0 && currentFileIdx < filteredFiles.length - 1) {
                  sanskritAudioEngine.stop();
                  setSelectedFile(filteredFiles[currentFileIdx + 1]);
                }
              }}
            >
              <span className="mobile-step-label">下一经</span>
              <ChevronRight size={14} />
            </button>
          </div>
        </div>

        <div
          className={`mobile-drawer-backdrop ${mobileDrawerOpen ? 'is-open' : ''}`}
          onClick={() => setMobileDrawerOpen(false)}
          aria-hidden="true"
        />

        <aside className={`sidebar-panel ${mobileDrawerOpen ? 'is-mobile-open' : ''}`}>
          <div className="sidebar-mobile-drawer-header">
            <span className="sidebar-mobile-drawer-title">
              大正藏密教部目录 ({filteredFiles.length}经)
            </span>
            <button
              type="button"
              className="sidebar-mobile-close-btn"
              onClick={() => setMobileDrawerOpen(false)}
            >
              <X size={14} />
              <span>收起</span>
            </button>
          </div>

          <div className="sidebar-section">
            <div className="sidebar-section-header">
              <span>大正藏密教部册别筛选</span>
              <span className="sidebar-count-pill">
                {filteredFiles.length} / {taishoFileIndex.length > 1 ? taishoFileIndex.length : 614} 经
              </span>
            </div>
            <div style={{ display: 'flex', gap: '0.3rem', flexWrap: 'wrap', marginBottom: '0.4rem' }}>
              {(['ALL', 'T18', 'T19', 'T20', 'T21'] as const).map((vol) => (
                <button
                  key={vol}
                  id={`taisho-vol-btn-${vol}`}
                  type="button"
                  className={`source-chip-btn ${selectedVol === vol ? 'active' : ''}`}
                  onClick={() => setSelectedVol(vol)}
                >
                  {vol === 'ALL'
                    ? `全部 (${taishoFileIndex.length > 1 ? taishoFileIndex.length : 614})`
                    : `${vol} 册`}
                </button>
              ))}
            </div>
            <div style={{ position: 'relative', display: 'flex', alignItems: 'center' }}>
              <Search
                size={14}
                style={{ position: 'absolute', left: '0.65rem', color: 'var(--text-muted)' }}
              />
              <input
                id="taisho-index-search-input"
                type="search"
                className="header-search-input"
                style={{ paddingLeft: '2rem', paddingRight: '0.75rem', fontSize: '0.8rem' }}
                placeholder="搜经名/咒句/译者，如：秽迹、雨宝、不空..."
                value={query}
                onChange={(e) => setQuery(e.target.value)}
              />
            </div>
          </div>

          <div className="catalog-entry-list">
            {windowStart > 0 && (
              <div className="sidebar-window-more-wrap">
                <button
                  type="button"
                  className="sidebar-window-more-btn"
                  onClick={() => setExtraBefore((n) => n + TAISHO_WINDOW_STEP)}
                >
                  <ChevronUp size={13} />
                  <span>向上展开更早经目（前有 {windowStart} 经）</span>
                </button>
              </div>
            )}
            {visibleFiles.map((item) => {
              const active = item.id === selectedFile.id;
              return (
                <button
                  key={item.id}
                  id={`taisho-file-item-${item.id}`}
                  type="button"
                  className={`catalog-entry-item ${active ? 'selected' : ''}`}
                  onClick={() => {
                    sanskritAudioEngine.stop();
                    setSelectedFile(item);
                    setMobileDrawerOpen(false);
                    setNavRequest({ target: 'hero', nonce: Date.now() });
                  }}
                >
                  <div className="catalog-item-top">
                    <span className="catalog-taisho-tag">{item.id}</span>
                    {item.dharaniBlockCount > 0 ? (
                      <span className="badge-siddham-tt">
                        原文+真言 {item.dharaniBlockCount} 段
                      </span>
                    ) : (
                      <span className="badge-pure-sutra">纯仪轨原文</span>
                    )}
                  </div>
                  <div className="catalog-item-title-zh">{item.titleZh}</div>
                  <div
                    style={{
                      fontSize: '0.74rem',
                      color: 'var(--text-muted)',
                      whiteSpace: 'nowrap',
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                    }}
                  >
                    {item.translator}
                  </div>
                </button>
              );
            })}
            {windowEnd < filteredFiles.length && (
              <div className="sidebar-window-more-wrap">
                <button
                  type="button"
                  className="sidebar-window-more-btn"
                  onClick={() => setExtraAfter((n) => n + TAISHO_WINDOW_STEP)}
                >
                  <ChevronDown size={13} />
                  <span>向下加载更多（剩余 {filteredFiles.length - windowEnd} 经）</span>
                </button>
              </div>
            )}
          </div>
        </aside>

        <div style={{ display: 'flex', flexDirection: 'column', gap: '1rem', minWidth: 0 }}>
          {loading && (
            <div
              className="section-panel"
              style={{
                padding: '0.9rem',
                textAlign: 'center',
                color: 'var(--text-secondary)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                gap: '0.5rem',
              }}
            >
              <Loader2 size={16} className="spin-icon" />
              <span>
                正在加载《{selectedFile.id} · {selectedFile.titleZh}》原典全文...
              </span>
            </div>
          )}

          {error && (
            <div className="meta-box" style={{ borderLeftColor: 'var(--accent-vermilion)' }}>
              <div className="meta-box-label">加载提示</div>
              <div>{error}</div>
            </div>
          )}

          {standaloneTaishoEntries.length > 1 && (
            <div className="section-panel" style={{ padding: '0.75rem 1rem' }}>
              <div
                style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  flexWrap: 'wrap',
                  gap: '0.5rem',
                  marginBottom: '0.5rem',
                }}
              >
                <span style={{ fontSize: '0.82rem', fontWeight: 600, color: 'var(--text-primary)' }}>
                  本经共含 {standaloneTaishoEntries.length} 则独立真言 · 点击切换单咒精解：
                </span>
                <span style={{ fontSize: '0.75rem', color: 'var(--text-muted)' }}>
                  当前：{Math.min(selectedMantraIdx + 1, standaloneTaishoEntries.length)} /{' '}
                  {standaloneTaishoEntries.length}
                </span>
              </div>
              <div
                style={{
                  display: 'flex',
                  gap: '0.35rem',
                  flexWrap: 'wrap',
                  maxHeight: '8.5rem',
                  overflowY: 'auto',
                }}
              >
                {standaloneTaishoEntries.map((item, idx) => {
                  const isActive = idx === Math.min(selectedMantraIdx, standaloneTaishoEntries.length - 1);
                  const shortLabel = item.titleZh
                    .replace(new RegExp(`^${selectedFile.id}\\s*《[^》]+》\\s*[·]?\\s*`), '')
                    .trim();
                  return (
                    <button
                      key={item.id}
                      type="button"
                      className={`source-chip-btn ${isActive ? 'active' : ''}`}
                      onClick={() => {
                        sanskritAudioEngine.stop();
                        setSelectedMantraIdx(idx);
                        setNavRequest({ target: 'hero', nonce: Date.now() });
                      }}
                    >
                      {idx + 1}. {shortLabel || item.titleZh}（{item.verses.length}句）
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          <DharaniReader
            entry={unifiedTaishoEntry}
            allEntries={allEntries}
            canonCatalog={canonCatalog}
            scriptConfig={scriptConfig}
            onScriptConfigChange={onScriptConfigChange}
            isBookmarked={bookmarkedIds.has(unifiedTaishoEntry.id)}
            onToggleBookmark={() => onToggleBookmark(unifiedTaishoEntry.id)}
            playbackState={playbackState}
            onPlayAllVerses={() =>
              sanskritAudioEngine.playVerses(unifiedTaishoEntry.verses, 0, false)
            }
            onStopPlayback={() => sanskritAudioEngine.stop()}
            onPlaySingleVerse={(verseIdx) =>
              sanskritAudioEngine.playVerses(unifiedTaishoEntry.verses, verseIdx, true)
            }
            onPlaySingleSyllable={(iastSyl) =>
              sanskritAudioEngine.playSingleSyllable(iastSyl)
            }
            onNavigateTab={onNavigateTab}
            navigationRequest={navRequest}
            onAskBuddhistAi={onAskBuddhistAi}
            onOpenWikiLinkEntry={onOpenWikiLinkEntry}
            onOpenWikiLinkCanon={onOpenWikiLinkCanon}
            onOpenWikiLinkMeritTarget={onOpenWikiLinkMeritTarget}
            onOpenWikiLinkMeritQuote={onOpenWikiLinkMeritQuote}
          />
        </div>
      </div>
    </div>
  );
};

export const TaishoCanonExplorer = React.memo(TaishoCanonExplorerInner);
