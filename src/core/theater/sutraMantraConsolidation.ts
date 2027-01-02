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
import { foldCjkVariant } from '../search/cjkFold';
import { normalizeRareCharsForOsFilename } from '../share/filenameSanitizer';
import {
  collectAllSutraMantras,
  extractSutraChapters,
  type FlattenedSutraMantra,
  type SutraChapter,
} from './sutraChapters';
import type { SutraMantraJumpTarget } from './sutraFeedConsolidation';

export {
  consolidateFeedEntriesToFullSutras,
  extractConsolidatedParentCbetaId,
  isConsolidatedSutraMantraFragment,
  resolveConsolidatedParentSutra,
  type ConsolidatedSutraResolution,
  type SutraMantraJumpTarget,
} from './sutraFeedConsolidation';

export interface LocatedMantraInSutra {
  verseIdx: number;
  matchedMantra?: FlattenedSutraMantra;
  method: 'direct' | 'mantra-text' | 'verse-text' | 'mantra-ordinal' | 'first-dharani' | 'fallback';
}

const HAN_CHAR_RE = /[\u3400-\u9FFF\uF900-\uFAFF\u{20000}-\u{323AF}]/u;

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

