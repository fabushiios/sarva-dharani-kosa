/**
 * src/core/theater/sutraMantraConsolidation.ts
 *
 * Whole-Sutra Consolidation & Searchable Mantra Deep-Jump Engine:
 *
 * 1. Consolidates Classical-Chinese mantra fragments extracted from multi-mantra or full CBETA
 *    sutras (e.g. DB2 `db2-taisho-T14n0451_001`..`_005`, `db2-taisho-T21n1336_001`..`_274`,
 *    `db2-taisho-T13n0397_*`, `db2-taisho-T16n0665_*`, `db2-taisho-T09n0262_001`, Heart Sutras)
 *    onto their parent full original sutra (`canon-scripture-{cbetaId}`) in Discovery Home,
 *    Swipe Feeds, and Collections — while preserving truly standalone originals (DB1 Fangshan
 *    stone Siddhaṃ anthology, DB13 carved `<cb:tt>` Siddhaṃ records, DB2 T54 lexicons, DB2 T84
 *    Siddhaṃ treatises, and `db2-taisho-T10n0293_arapacana_42` with 83 `#SD-*` Siddhaṃ glyphs).
 *
 * 2. Keeps every embedded mantra individually searchable in search results — clicking a mantra
 *    search result (or opening its `?dharani=` deep link) opens the COMPLETE parent sutra and
 *    automatically seeks the playback progress bar, chapter rail, and 「全卷」 scroll directly to
 *    that exact mantra's position inside its canonical chapter.
 */

import type { DharaniEntry, DharaniVerse } from '../../types/kosaTypes';
import type { CanonCatalogItem } from '../canon/canonLibraryTypes';
import { hasEntryCompleteOriginalSanskrit } from '../provenance/chantabilityCheck';
import { extractReaderDisplayTitle } from '../reader/readingPresentation';
import { foldCjkVariant } from '../search/cjkFold';
import { normalizeRareCharsForOsFilename } from '../share/filenameSanitizer';
import { buildLightweightCanonCardEntry } from './theaterCardKind';
import {
  collectAllSutraMantras,
  extractSutraChapters,
  type FlattenedSutraMantra,
  type SutraChapter,
} from './sutraChapters';

export interface SutraMantraJumpTarget {
  /** Target full sutra entry ID (e.g. `canon-scripture-T14n0451` or `canonical-gretil-mahamayuri`) */
  parentEntryId: string;
  /** Original fragment entry ID that triggered the jump, if redirected from a DB2 fragment */
  sourceMantraEntryId?: string;
  /** 1-based mantra ordinal inside the sutra when known (e.g. 1 for `_001` / `第 1 呪`) */
  mantraOrdinal?: number;
  /** 1-based fascicle/roll hint (e.g. `卷1` -> 1) */
  juanHint?: number;
  /** Human-readable mantra label for toast / status indicators */
  mantraLabelZh: string;
  /** Authentic Classical Chinese / Sanskrit incipit snippets for exact location matching */
  snippetTexts: readonly string[];
  /** Optional direct 0-based verse index if already known synchronously */
  directVerseIdx?: number;
  /** When false (e.g. full-text prose body hit), allow matching prose clauses as well as mantras */
  preferMantraOnly?: boolean;
}

export interface ConsolidatedSutraResolution {
  cbetaId: string;
  parentEntry: DharaniEntry;
  jumpTarget: SutraMantraJumpTarget;
}

export interface LocatedMantraInSutra {
  verseIdx: number;
  matchedMantra?: FlattenedSutraMantra;
  method: 'direct' | 'mantra-text' | 'verse-text' | 'mantra-ordinal' | 'first-dharani' | 'fallback';
}

const HAN_CHAR_RE = /[\u3400-\u9FFF\uF900-\uFAFF\u{20000}-\u{323AF}]/u;
const DB2_TAISHO_FRAGMENT_ID_RE = /^db2-taisho-([A-Z]{1,3}\d{2,3}n\d+[A-Za-z]?)(?:_(\d+))?$/;

/**
 * Common orthographic / Traditional-Simplified / Buddhist transliteration variants between
 * DB2 extracted records and CBETA `.json.gz` paragraphs so mantra incipit matching is exact.
 */
const BUDDHIST_CHAR_FOLD: Readonly<Record<string, string>> = {
  呾: '怛',
  呪: '咒',
  陁: '陀',
  毘: '毗',
  薩: '萨',
  囉: '罗',
  羅: '罗',
  訶: '诃',
  呵: '诃',
  賀: '诃',
  嚩: '婆',
  儞: '尔',
  爾: '尔',
  你: '尔',
  彌: '弥',
  鉢: '钵',
  盧: '卢',
  藥: '药',
  師: '师',
  經: '经',
  願: '愿',
  說: '说',
  諸: '诸',
  無: '无',
  礙: '碍',
  寶: '宝',
  華: '华',
  嚴: '严',
  蓮: '莲',
  觀: '观',
  滿: '满',
  廣: '广',
  頂: '顶',
  勝: '胜',
  滅: '灭',
  護: '护',
  國: '国',
  聖: '圣',
  淨: '净',
  樂: '乐',
  壽: '寿',
  義: '义',
  譯: '译',
  釋: '释',
  總: '总',
  門: '门',
  雜: '杂',
  萬: '万',
  與: '与',
  為: '为',
  於: '于',
  時: '时',
  從: '从',
  來: '来',
  當: '当',
  應: '应',
  聲: '声',
  聞: '闻',
  禮: '礼',
  歸: '归',
  實: '实',
  難: '难',
  離: '离',
  縛: '缚',
  脫: '脱',
  證: '证',
  覺: '觉',
  圓: '圆',
  壇: '坛',
  隨: '随',
  傘: '伞',
  蓋: '盖',
  輪: '轮',
  龍: '龙',
  將: '将',
  惱: '恼',
  災: '灾',
  捨: '舍',
  諦: '帝',
  娑: '莎',
  嗡: '唵',
  謨: '谟',
  娜: '那',
  蘇: '苏',
  剎: '刹',
  菴: '庵',
  麗: '丽',
  數: '数',
  殺: '杀',
  納: '纳',
  覩: '睹',
  鞞: '鞞',
  隸: '隶',
  隷: '隶',
  膩: '腻',
  恥: '耻',
  謎: '谜',
  曬: '晒',
  寠: '娄',
  嚕: '鲁',
  䫂: '多',
  馺: '萨',
  𬀹: '睇',
  𠿒: '诃',
  𭈗: '底',
  𡃤: '罗',
  㘓: '兰',
  㪍: '勃',
  㮹: '底',
};

/**
 * Extracts the parent CBETA ID (e.g. `T14n0451`) if `entry` is a detached Classical-Chinese
 * mantra fragment extracted from a full CBETA sutra, or returns `null` if the entry is a
 * standalone original work or carries unique carved Siddhaṃ/Sanskrit witnesses.
 *
 * Strictly hydration-invariant (depends only on ID & provenance metadata, never on whether
 * lazy cloud shard `verses` have finished hydrating).
 */
export function extractConsolidatedParentCbetaId(entry: DharaniEntry | null | undefined): string | null {
  if (!entry || !entry.id) return null;
  if (entry.id.startsWith('canon-scripture-')) return null;
  // Preserve `db2-taisho-T10n0293_arapacana_42` because it carries 83 authentic `#SD-*` Siddhaṃ glyphs
  if (entry.id === 'db2-taisho-T10n0293_arapacana_42') return null;

  const idMatch = entry.id.match(DB2_TAISHO_FRAGMENT_ID_RE);
  if (!idMatch) return null;

  // Never consolidate if an entry actually carries unique authentic carved Siddhaṃ / complete Sanskrit
  if (
    entry.provenance?.cbetaInterlinearTokens &&
    entry.provenance.cbetaInterlinearTokens.length > 0
  ) {
    return null;
  }
  if (entry.verses.length > 0 && hasEntryCompleteOriginalSanskrit(entry)) {
    return null;
  }

  return (entry.provenance?.cbetaId || idMatch[1] || '').trim() || null;
}

export function isConsolidatedSutraMantraFragment(entry: DharaniEntry | null | undefined): boolean {
  return extractConsolidatedParentCbetaId(entry) !== null;
}

function extractParentSutraTitleFromFragment(entry: DharaniEntry, cbetaId: string): string {
  const fromSource = (entry.sutraSourceZh || '').match(/《([^》]+)》/);
  if (fromSource?.[1]?.trim()) return fromSource[1].trim();
  const fromParen = (entry.titleZh || '').match(/（([^（）]+经|[^（）]+經|[^（）]+集|[^（）]+論|[^（）]+论)）$/);
  if (fromParen?.[1]?.trim()) return fromParen[1].trim();
  const stripped = (entry.titleZh || '')
    .replace(/^【[^】]+】\s*/, '')
    .replace(/（第\s*\d+\s*[呪咒段首]）.*$/, '')
    .replace(/（[^（）]+）$/, '')
    .trim();
  return stripped || cbetaId;
}

function parseMantraOrdinal(entry: DharaniEntry): number | undefined {
  const titleMatch = (entry.titleZh || '').match(/第\s*(\d+)\s*[呪咒段首]/);
  if (titleMatch?.[1]) {
    const n = Number(titleMatch[1]);
    if (Number.isFinite(n) && n >= 1) return n;
  }
  const idMatch = entry.id.match(/_(\d+)$/);
  if (idMatch?.[1]) {
    const n = Number(idMatch[1]);
    if (Number.isFinite(n) && n >= 1) return n;
  }
  return undefined;
}

function parseJuanHint(entry: DharaniEntry): number | undefined {
  const src = `${entry.taishoNo || ''} ${entry.sutraSourceZh || ''}`;
  const m = src.match(/卷\s*(\d+)/);
  if (m?.[1]) {
    const n = Number(m[1]);
    if (Number.isFinite(n) && n >= 1) return n;
  }
  return undefined;
}

function collectFragmentSnippets(entry: DharaniEntry): string[] {
  const snippets: string[] = [];
  const pushUnique = (raw: string | undefined | null) => {
    const cleaned = (raw || '').replace(/\s+/g, ' ').trim();
    if (!cleaned || !HAN_CHAR_RE.test(cleaned)) return;
    if (!snippets.includes(cleaned)) snippets.push(cleaned);
  };

  if (entry.verses.length > 0) {
    const verseZhList = entry.verses
      .slice(0, 8)
      .map((v) => (v.classicalTranslitZh || '').trim())
      .filter((t) => Boolean(t) && HAN_CHAR_RE.test(t));
    if (verseZhList.length > 0) {
      pushUnique(verseZhList.slice(0, 6).join(''));
      for (let i = 0; i < Math.min(4, verseZhList.length); i++) {
        pushUnique(verseZhList[i]);
      }
    }
  }

  const rawSnippet = (entry.provenance?.rawSnippet || '').trim();
  if (rawSnippet && HAN_CHAR_RE.test(rawSnippet)) {
    const parts = rawSnippet
      .split(/[｜|]+/)
      .map((s) => s.trim())
      .filter((s) => Boolean(s) && HAN_CHAR_RE.test(s));
    if (parts.length > 0) {
      pushUnique(parts.slice(0, 6).join(''));
      for (let i = 0; i < Math.min(4, parts.length); i++) {
        pushUnique(parts[i]);
      }
    } else {
      pushUnique(rawSnippet);
    }
  }

  const tipsQuote = (entry.recitationTipsZh || '').match(/「([^」]{4,180})」/);
  if (tipsQuote?.[1] && HAN_CHAR_RE.test(tipsQuote[1])) {
    const parts = tipsQuote[1]
      .split(/[｜|]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    if (parts.length > 0) {
      pushUnique(parts.slice(0, 6).join(''));
    }
  }

  return snippets;
}

/**
 * Resolves a consolidated mantra fragment (e.g. `db2-taisho-T14n0451_001`) to its parent
 * full CBETA sutra entry (`canon-scripture-T14n0451`) plus a `SutraMantraJumpTarget` so
 * opening the fragment jumps the full sutra's playback progress bar straight to that mantra.
 */
export function resolveConsolidatedParentSutra(
  entry: DharaniEntry | null | undefined,
  canonCatalog?: readonly CanonCatalogItem[],
  canonEntryLookup?: ReadonlyMap<string, DharaniEntry>
): ConsolidatedSutraResolution | null {
  const cbetaId = extractConsolidatedParentCbetaId(entry);
  if (!cbetaId || !entry) return null;

  const parentEntryId = `canon-scripture-${cbetaId}`;
  let parentEntry = canonEntryLookup?.get(parentEntryId) ?? null;

  if (!parentEntry && canonCatalog && canonCatalog.length > 0) {
    const found = canonCatalog.find((c) => c.id === cbetaId);
    if (found) {
      parentEntry = buildLightweightCanonCardEntry(found);
    }
  }

  if (!parentEntry) {
    const col = (cbetaId.match(/^[A-Z]+/) || ['T'])[0];
    const vol = (cbetaId.match(/^([A-Z]{1,3}\d{2,3})n/) || ['', col])[1];
    const title = extractParentSutraTitleFromFragment(entry, cbetaId);
    parentEntry = buildLightweightCanonCardEntry({
      id: cbetaId,
      collection: col,
      vol,
      title,
      byline: entry.translatorZh || 'CBETA 电子佛典协会精校原典',
      dharani: 1,
      chars: 0,
    });
  }

  const displayTitle = extractReaderDisplayTitle(entry.titleZh).shortTitle;
  const mantraOrdinal = parseMantraOrdinal(entry);
  const juanHint = parseJuanHint(entry);
  const snippetTexts = collectFragmentSnippets(entry);

  return {
    cbetaId,
    parentEntry,
    jumpTarget: {
      parentEntryId: parentEntry.id,
      sourceMantraEntryId: entry.id,
      mantraOrdinal,
      juanHint,
      mantraLabelZh: displayTitle || (mantraOrdinal ? `第 ${mantraOrdinal} 呪` : cbetaId),
      snippetTexts,
      preferMantraOnly: true,
    },
  };
}

/**
 * Replaces consolidated multi-mantra fragments in a Discovery/Feed list with their deduplicated
 * parent full sutra cards so users browse complete sutras rather than detached fragments.
 */
export function consolidateFeedEntriesToFullSutras(
  entries: readonly DharaniEntry[],
  canonCatalog?: readonly CanonCatalogItem[],
  canonEntryLookup?: ReadonlyMap<string, DharaniEntry>
): DharaniEntry[] {
  const out: DharaniEntry[] = [];
  const seen = new Set<string>();
  for (let i = 0; i < entries.length; i++) {
    const e = entries[i];
    if (!e) continue;
    const resolved = resolveConsolidatedParentSutra(e, canonCatalog, canonEntryLookup);
    const target = resolved ? resolved.parentEntry : e;
    if (seen.has(target.id)) continue;
    seen.add(target.id);
    out.push(target);
  }
  return out;
}

/**
 * Builds a jump target when a user clicks a CBETA full-text body search hit whose snippet
 * matched a specific passage/mantra inside the scripture (rather than a pure title search).
 */
export function buildCanonBodySearchJumpTarget(params: {
  canonItem: CanonCatalogItem;
  query: string;
  snippets?: readonly string[];
}): SutraMantraJumpTarget | null {
  const { canonItem, query, snippets } = params;
  const q = query.trim();
  if (!q) return null;

  // If the query directly matches the sutra's own title or CBETA ID, open cleanly at the start
  const normQ = normalizeMantraMatchKey(q);
  const normTitle = normalizeMantraMatchKey(canonItem.title || '');
  if (
    !normQ ||
    canonItem.id.toLowerCase() === q.toLowerCase() ||
    (normTitle && normQ.length >= 2 && (normTitle.includes(normQ) || normQ.includes(normTitle)))
  ) {
    return null;
  }

  const validSnippets = (snippets || [])
    .map((s) => s.replace(/^[….\s]+|[….\s]+$/g, '').trim())
    .filter(
      (s) =>
        s.length >= 4 &&
        HAN_CHAR_RE.test(s) &&
        !/^(?:智能标签归类|CBETA|全卷约|收录自)/.test(s)
    );
  if (validSnippets.length === 0) return null;

  return {
    parentEntryId: `canon-scripture-${canonItem.id}`,
    mantraLabelZh: `「${q}」对应经咒段落`,
    snippetTexts: [q, ...validSnippets],
    preferMantraOnly: false,
  };
}

/**
 * Normalizes Classical Chinese or Latin Sanskrit text for resilient mantra/passage matching
 * across DB2 extracted records, CBETA `.json.gz` full texts, and user search snippets.
 */
export function normalizeMantraMatchKey(text: string): string {
  if (!text) return '';
  const withoutNotes = text.replace(/[（(][^）()]{1,16}[）)]/g, '');
  const normalizedRare = normalizeRareCharsForOsFilename(withoutNotes, { normalizeExtA: true });
  if (HAN_CHAR_RE.test(normalizedRare)) {
    const folded = foldCjkVariant(normalizedRare);
    let out = '';
    for (const ch of folded) {
      if (!HAN_CHAR_RE.test(ch)) continue;
      out += BUDDHIST_CHAR_FOLD[ch] ?? ch;
    }
    return out;
  }
  return normalizedRare
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '');
}

function buildBigramSet(norm: string): Set<string> {
  const chars = Array.from(norm);
  const set = new Set<string>();
  for (let i = 0; i + 1 < chars.length; i++) {
    set.add(chars[i] + chars[i + 1]);
  }
  return set;
}

function computeBigramContainment(needleBigrams: ReadonlySet<string>, candidateText: string): number {
  if (needleBigrams.size === 0 || candidateText.length < 2) return 0;
  let hits = 0;
  for (const bg of needleBigrams) {
    if (candidateText.includes(bg)) hits += 1;
  }
  return hits / needleBigrams.size;
}

function getVerseSearchableText(v: DharaniVerse): string {
  return (v.classicalTranslitZh || v.iast || v.diplomaticOriginal || '').trim();
}

/**
 * Deterministically locates the exact 0-based verse index of a target mantra (or body hit)
 * inside a hydrated full sutra's `verses` and `chapters`, so the playback progress bar,
 * chapter rail, and 「全卷」 scroll jump straight to the right verse.
 */
export function locateMantraVerseIndexInSutra(
  verses: readonly DharaniVerse[],
  chapters: readonly SutraChapter[],
  jumpTarget: SutraMantraJumpTarget
): LocatedMantraInSutra {
  if (!verses || verses.length === 0) {
    return { verseIdx: 0, method: 'fallback' };
  }

  if (
    typeof jumpTarget.directVerseIdx === 'number' &&
    jumpTarget.directVerseIdx >= 0 &&
    jumpTarget.directVerseIdx < verses.length
  ) {
    return { verseIdx: jumpTarget.directVerseIdx, method: 'direct' };
  }

  const allMantras = collectAllSutraMantras(chapters);
  const normSnippets = jumpTarget.snippetTexts
    .map((s) => normalizeMantraMatchKey(s))
    .filter((s) => s.length >= 2);

  // Build focused opening needle (<= 36 chars) and clause needles for resilient matching
  const primaryNeedle = normSnippets.length > 0 ? Array.from(normSnippets[0]).slice(0, 36).join('') : '';
  const prefix12 = primaryNeedle ? Array.from(primaryNeedle).slice(0, 12).join('') : '';
  const prefix6 = primaryNeedle ? Array.from(primaryNeedle).slice(0, 6).join('') : '';
  const clauseNeedles = normSnippets
    .slice(1, 5)
    .map((s) => Array.from(s).slice(0, 20).join(''))
    .filter((s) => s.length >= 3);
  const primaryBigrams = primaryNeedle.length >= 3 ? buildBigramSet(primaryNeedle) : new Set<string>();
  const preferMantra = jumpTarget.preferMantraOnly !== false;

  // Pass 1: Match against annotated embedded mantras (`SutraChapterMantra`) in chapters
  if (preferMantra && allMantras.length > 0 && primaryNeedle.length >= 2) {
    let bestScore = 0;
    let bestMantra: FlattenedSutraMantra | null = null;

    for (let i = 0; i < allMantras.length; i++) {
      const m = allMantras[i];
      const end = Math.min(verses.length - 1, Math.min(m.endVerseIdx, m.startVerseIdx + 24));
      let joinedRaw = '';
      for (let vIdx = m.startVerseIdx; vIdx <= end; vIdx++) {
        joinedRaw += getVerseSearchableText(verses[vIdx]);
      }
      const candNorm = normalizeMantraMatchKey(joinedRaw);
      const titleNorm = normalizeMantraMatchKey(m.title || '');
      if (!candNorm && !titleNorm) continue;

      let score = 0;
      if (candNorm) {
        if (prefix12.length >= 6 && candNorm.startsWith(prefix12)) {
          score += 130;
        } else if (prefix6.length >= 4 && candNorm.startsWith(prefix6)) {
          score += 95;
        } else if (prefix12.length >= 6 && candNorm.includes(prefix12)) {
          score += 85;
        } else if (prefix6.length >= 4 && candNorm.includes(prefix6)) {
          score += 55;
        }

        for (let c = 0; c < clauseNeedles.length; c++) {
          if (candNorm.includes(clauseNeedles[c])) {
            score += Math.min(30, 12 + clauseNeedles[c].length * 2);
          }
        }

        if (primaryBigrams.size > 0) {
          const overlap = computeBigramContainment(primaryBigrams, candNorm);
          score += overlap * 80;
        }
      }

      // Also match against the extracted mantra title (critical for Taishō Mikkyō blockTitles when block index >= 3)
      if (titleNorm && !/^(?:第\d+[段首]?[咒真言陀罗尼]|真言|神咒|陀罗尼|大明|心咒)$/.test(titleNorm)) {
        for (let sIdx = 0; sIdx < normSnippets.length; sIdx++) {
          const sn = normSnippets[sIdx];
          if (sn.length < 3) continue;
          if (titleNorm === sn) {
            score = Math.max(score, 128);
          } else if (titleNorm.length >= 4 && sn.length >= 4 && (titleNorm.includes(sn) || sn.includes(titleNorm))) {
            const matchLen = Math.min(titleNorm.length, sn.length);
            score = Math.max(score, Math.min(118, 72 + matchLen * 4));
          }
        }
      }

      // Gentle ordinal tie-breaker when multiple mantras share similar opening invocations (e.g. `怛姪他`)
      if (jumpTarget.mantraOrdinal && score >= 28) {
        const dist = Math.abs(i + 1 - jumpTarget.mantraOrdinal);
        score += Math.max(0, 10 - dist * 2);
      }

      if (score > bestScore) {
        bestScore = score;
        bestMantra = m;
      }
    }

    if (bestMantra && bestScore >= 36) {
      return {
        verseIdx: bestMantra.startVerseIdx,
        matchedMantra: bestMantra,
        method: 'mantra-text',
      };
    }
  }

  // Pass 2: Sliding-window scan across all verses (handles short chapterless sutras like Heart Sutra,
  // Taishō intro sentences right before a mantra block, AND full-text body search snippet jumps)
  if (primaryNeedle.length >= 2) {
    const normVerses = verses.map((v) => normalizeMantraMatchKey(getVerseSearchableText(v)));
    let bestScore = 0;
    let bestIdx = -1;

    for (let i = 0; i < verses.length; i++) {
      if (!normVerses[i]) continue;
      const winEnd = Math.min(verses.length - 1, i + 4);
      let winNorm = '';
      for (let j = i; j <= winEnd; j++) {
        winNorm += normVerses[j];
      }
      if (!winNorm) continue;

      let score = 0;
      const isDharani = verses[i].hanClauseKind === 'dharani';

      if (prefix12.length >= 6 && winNorm.startsWith(prefix12)) {
        score += 125;
      } else if (prefix6.length >= 4 && winNorm.startsWith(prefix6)) {
        score += 90;
      } else if (primaryNeedle.length >= 4 && normVerses[i].includes(primaryNeedle)) {
        score += 95;
      } else if (prefix12.length >= 6 && normVerses[i].includes(prefix12)) {
        score += 80;
      } else if (prefix6.length >= 4 && normVerses[i].includes(prefix6)) {
        score += 55;
      } else if (primaryNeedle.length <= 10 && normVerses[i].includes(primaryNeedle)) {
        score += 75;
      } else if (winNorm.includes(prefix6) && prefix6.length >= 4) {
        // Only credit if the match starts inside verse[i], avoiding off-by-N earlier windows
        if (normVerses[i].length > 0 && winNorm.indexOf(prefix6) < normVerses[i].length) {
          score += 50;
        }
      }

      for (let c = 0; c < clauseNeedles.length; c++) {
        if (normVerses[i].includes(clauseNeedles[c])) {
          score = Math.max(score, 68 + Math.min(20, clauseNeedles[c].length * 2));
        }
      }

      if (score === 0 && primaryBigrams.size > 0 && normVerses[i].length >= 2) {
        // Require verse[i] itself to participate in the match so an earlier dharani verse cannot
        // steal credit for a match that only starts 2-4 verses later in `winNorm`!
        const selfOverlap = computeBigramContainment(primaryBigrams, normVerses[i]);
        if (selfOverlap > 0) {
          const overlap = computeBigramContainment(primaryBigrams, winNorm);
          if (overlap >= 0.45) {
            score += overlap * 65;
          }
        }
      }

      if (score > 0 && preferMantra && isDharani) {
        score += 24;
      }

      if (score > bestScore) {
        bestScore = score;
        bestIdx = i;
      }
    }

    if (bestIdx >= 0 && bestScore >= 36) {
      // Find enclosing chapter mantra if the matched verse falls inside one
      const enclosing = allMantras.find(
        (m) => bestIdx >= m.startVerseIdx && bestIdx <= m.endVerseIdx
      );
      if (preferMantra && enclosing) {
        return {
          verseIdx: enclosing.startVerseIdx,
          matchedMantra: enclosing,
          method: 'verse-text',
        };
      }
      // If we matched the intro line right before a mantra (e.g. "说有情决定成佛真言曰："),
      // snap straight to that immediately following mantra's start verse!
      if (preferMantra && verses[bestIdx].hanClauseKind !== 'dharani') {
        const immediatelyFollowing = allMantras.find(
          (m) => m.startVerseIdx > bestIdx && m.startVerseIdx <= bestIdx + 3
        );
        if (immediatelyFollowing) {
          return {
            verseIdx: immediatelyFollowing.startVerseIdx,
            matchedMantra: immediatelyFollowing,
            method: 'verse-text',
          };
        }
        for (let k = bestIdx + 1; k <= Math.min(verses.length - 1, bestIdx + 3); k++) {
          if (verses[k].hanClauseKind === 'dharani') {
            return {
              verseIdx: k,
              method: 'verse-text',
            };
          }
        }
      }
      return {
        verseIdx: bestIdx,
        matchedMantra: enclosing,
        method: 'verse-text',
      };
    }
  }

  // Pass 3: Ordinal fallback against annotated chapter mantras
  if (preferMantra && jumpTarget.mantraOrdinal && allMantras.length > 0) {
    const picked = allMantras[Math.min(allMantras.length - 1, Math.max(0, jumpTarget.mantraOrdinal - 1))];
    return {
      verseIdx: picked.startVerseIdx,
      matchedMantra: picked,
      method: 'mantra-ordinal',
    };
  }

  // Pass 4: First dharani verse in the sutra if specifically jumping to a mantra
  if (preferMantra) {
    const firstDharaniIdx = verses.findIndex((v) => v.hanClauseKind === 'dharani');
    if (firstDharaniIdx >= 0) {
      return { verseIdx: firstDharaniIdx, method: 'first-dharani' };
    }
  }

  return { verseIdx: 0, method: 'fallback' };
}

export interface EmbeddedMantraSearchMatch {
  mantra: FlattenedSutraMantra;
  chapterTitle: string;
  chapterOrdinal: string;
  snippet: string;
  score: number;
}

const EMBEDDED_CHAPTERS_SEARCH_CACHE = new WeakMap<readonly DharaniVerse[], readonly SutraChapter[]>();

/**
 * Searches the annotated embedded mantras inside a multi-mantra full sutra (`verses.length >= 24`,
 * `>= 2` embedded mantras) so users can find specific mantras inside a sutra in search results
 * and click straight into the full sutra's playback progress bar at `mantra.startVerseIdx`.
 */
export function extractEmbeddedMantraMatchesForEntry(
  entry: DharaniEntry,
  query: string,
  maxMatches = 6
): EmbeddedMantraSearchMatch[] {
  if (!entry || !entry.verses || entry.verses.length < 24) return [];
  const normQ = normalizeMantraMatchKey(query);
  if (normQ.length < 2) return [];

  let chapters = EMBEDDED_CHAPTERS_SEARCH_CACHE.get(entry.verses);
  if (!chapters) {
    chapters = extractSutraChapters(entry.verses, { sutraTitle: entry.titleZh });
    EMBEDDED_CHAPTERS_SEARCH_CACHE.set(entry.verses, chapters);
  }
  const allMantras = collectAllSutraMantras(chapters);
  if (allMantras.length < 2) return [];

  const matches: EmbeddedMantraSearchMatch[] = [];
  for (let i = 0; i < allMantras.length; i++) {
    const m = allMantras[i];
    const normTitle = normalizeMantraMatchKey(m.title);
    const normExcerpt = normalizeMantraMatchKey(m.excerpt);
    let score = 0;
    let snippet = m.excerpt || m.title;

    if (normTitle.includes(normQ)) {
      score = 120;
    } else if (normExcerpt.includes(normQ)) {
      score = 95;
    } else {
      const scanEnd = Math.min(entry.verses.length - 1, Math.min(m.endVerseIdx, m.startVerseIdx + 40));
      for (let vIdx = m.startVerseIdx; vIdx <= scanEnd; vIdx++) {
        const raw = getVerseSearchableText(entry.verses[vIdx]);
        if (!raw) continue;
        if (normalizeMantraMatchKey(raw).includes(normQ)) {
          score = 80;
          snippet = raw;
          break;
        }
      }
    }

    if (score > 0) {
      matches.push({
        mantra: m,
        chapterTitle: m.chapterTitle || '',
        chapterOrdinal: m.chapterOrdinalLabel || '',
        snippet,
        score,
      });
    }
  }

  if (matches.length === 0) return [];
  matches.sort((a, b) => b.score - a.score || a.mantra.startVerseIdx - b.mantra.startVerseIdx);
  return matches.slice(0, maxMatches);
}

