/**
 * src/core/theater/theaterEntryHydrator.ts
 *
 * Unified Clause/Verse Hydrator for the Native Douyin Mantra Theater Stage.
 * Converts zero-verse entries across ALL 32 databases — including CBETA 5,043 scriptures,
 * DB25 Koryo Tripitaka, DB21 Gandhari, DB26 BDRC Tibetan Tengyur, DB20 Lexicons,
 * DB19 TITUS, DB18 NGMCP, DB10 ALL-NIBS, DB6 SARIT, and DB28 Lotsawa — into crisp
 * single-line `DharaniVerse[]` rows (with ONLY the authentic original text layer populated)
 * so they render inside the EXACT SAME native Douyin Mantra Theater stage as Sanskrit dhāraṇīs.
 */

import { useCallback, useEffect, useMemo, useState } from 'react';
import type { DharaniEntry, DharaniVerse } from '../../types/kosaTypes';
import { getEntryExpectedTotalVerses } from '../corpus/catalogIndexTypes';
import { buildTheaterHanClauses } from '../chinese/buddhistG2p';
import { edgeFetch } from '../network/edgeOriginRouter';
import {
  buildWordGlossesFromIast,
  generateVerseChinesePhonetics,
} from '../sanskrit/phoneticMapper';
import { translateSanskritVerse } from '../sanskrit/sanskritLexicon';
import { gretilMirrorUrl } from '../sources/citationCheck';
import { collectEntrySources, toProxiedSourceUrl } from '../sources/entrySources';
import {
  cleanGretilSanskritClause,
  parseGretilHtmlDocument,
} from '../sources/gretilParser';
import {
  isStrictClassicalChineseOnlyEntry,
  isStrictClassicalChineseOnlyVerse,
} from '../provenance/chantabilityCheck';
import {
  CBETA_STARTER_SNIPPETS,
  extractCardOriginalExcerpt,
  type TheaterCardKind,
} from './theaterCardKind';
import { extractSutraChapters, type SutraChapter } from './sutraChapters';
import {
  cleanEsukhiaTibetanSource,
  extractCleanTibetanFromRawSnippet,
  extractWorkIdFromEntryId,
  isTibetanDominantText,
  segmentTibetanIntoClauses,
} from '../tibetan/tibetanTextCleaner';
import { buildTibetanVerseEnrichment } from '../tibetan/tibetanPhonology';

const HAN_CHAR_RE = /[\u3400-\u9FFF\uF900-\uFAFF\u{20000}-\u{323AF}]/u;
const HAN_CHAR_GLOBAL_RE = /[\u3400-\u9FFF\uF900-\uFAFF\u{20000}-\u{323AF}]/gu;
const HARD_HAN_PUNCT_RE = /[。！？；\n]/;
const MIXED_DHARANI_BOUNDARY_RE = /(?:莎婆訶|娑嚩訶|娑婆訶|莎訶|娑訶|呪曰|咒曰|陀羅尼曰|陁羅尼曰|真言曰)/;
const DHARANI_PHONETIC_GLYPH_RE = /[唵嗡吽𤙖泮㧊囉囉嚩紇跢怛薩婆訶娑娜謨囊曩摩隸毘陁鉢伽揭膩瑟鬱]/g;
const PROSE_GRAMMAR_RE =
  /[若有能人欲知者矣也則之而以於與為此印指頭節掌腕壇水香火病罪滅除成就佛菩薩善男子世尊修善惡正法眾衆生諸一]/g;
const FULL_VERSES_CACHE = new Map<string, DharaniVerse[]>();
const FULL_CHAPTERS_CACHE = new Map<string, SutraChapter[]>();
const INFLIGHT_HYDRATIONS = new Map<string, Promise<DharaniVerse[]>>();
const MAX_HYDRATED_CACHE = 24;

function inferSegmentedHanClauseKind(
  text: string,
  fallback: 'head' | 'text' | 'dharani'
): 'head' | 'text' | 'dharani' {
  if (fallback === 'head') return 'head';
  const clean = text.trim();
  if (!clean) return fallback;
  if (/[，。！？；：]/.test(clean) && !/(?:唵|那謨|南無|曩莫|跢姪他|怛姪他|莎訶|莎婆訶|娑嚩訶)/.test(clean)) {
    return 'text';
  }
  const hanCount = (clean.match(HAN_CHAR_GLOBAL_RE) || []).length;
  if (hanCount === 0) return fallback;
  const dharaniHits = (clean.match(DHARANI_PHONETIC_GLYPH_RE) || []).length;
  const proseHits = (clean.match(PROSE_GRAMMAR_RE) || []).length;
  if (
    /(?:唵|那謨|南無|囊謨|曩莫|跢姪他|怛姪他|莎訶|莎婆訶|娑嚩訶|嗚𤙖|鳴吽|㧊)/.test(clean) &&
    dharaniHits >= proseHits
  ) {
    return 'dharani';
  }
  if (dharaniHits >= Math.max(3, Math.ceil(hanCount * 0.4)) && proseHits <= 1) {
    return 'dharani';
  }
  if (proseHits >= 2 && proseHits > dharaniHits) {
    return 'text';
  }
  return fallback;
}

/**
 * Detects prepopulated entries (e.g. DB25 Koryo Tripitaka `db25-K0308`, DB13 Kanripo, DB11 Dunhuang)
 * whose `entry.verses` carry ONLY Classical Chinese text (zero Sanskrit IAST / Siddhaṃ / Devanāgarī /
 * modern phonetic / diplomatic lines) in long unsegmented woodblock blocks (> 12 Han chars or multi-sentence).
 */
export function needsExistingHanVersesSegmentation(
  entry: DharaniEntry,
  cardKind?: TheaterCardKind
): boolean {
  if (!entry.verses || entry.verses.length === 0) return false;
  if (cardKind === 'image-folio') return false;

  const strictChineseEntry = isStrictClassicalChineseOnlyEntry(entry);
  let hasLongOrCompoundHan = false;
  for (let i = 0; i < entry.verses.length; i++) {
    const v = entry.verses[i];
    if (!v) continue;
    // Never disturb aligned authentic Sanskrit / Siddhaṃ / Devanāgarī / diplomatic multi-layer verses
    if (!strictChineseEntry) {
      if (
        (v.iast && v.iast.trim()) ||
        (v.siddhamOriginal && v.siddhamOriginal.trim()) ||
        (v.devanagariOriginal && v.devanagariOriginal.trim()) ||
        (v.modernPhoneticZh && v.modernPhoneticZh.trim()) ||
        (v.diplomaticOriginal && v.diplomaticOriginal.trim())
      ) {
        return false;
      }
    } else if (
      (v.siddhamOriginal && v.siddhamOriginal.trim()) ||
      (v.devanagariOriginal && v.devanagariOriginal.trim()) ||
      (v.diplomaticOriginal && v.diplomaticOriginal.trim())
    ) {
      return false;
    }
    const zh = (v.classicalTranslitZh || '').trim();
    if (!zh || !HAN_CHAR_RE.test(zh)) continue;
    if (!hasLongOrCompoundHan) {
      const hanMatches = zh.match(HAN_CHAR_GLOBAL_RE);
      const hanCount = hanMatches ? hanMatches.length : 0;
      const inner = zh.slice(0, Math.max(0, zh.length - 1));
      if (
        hanCount > 12 ||
        HARD_HAN_PUNCT_RE.test(inner) ||
        (hanCount > 8 && MIXED_DHARANI_BOUNDARY_RE.test(inner))
      ) {
        hasLongOrCompoundHan = true;
      }
    }
  }
  return hasLongOrCompoundHan;
}

/**
 * Synchronously splits prepopulated unsegmented pure-Chinese verses (such as DB25 Koryo woodblock
 * blocks of 70–2,493 chars) into crisp <= 12-Han-char single-line theater clauses while preserving
 * original `tangNoteZh`, `meaningZh`, `meaningEn`, `sourceParaIndex`, and accurate dharani/prose kinds.
 */
export function segmentPrepopulatedHanVerses(entry: DharaniEntry): DharaniVerse[] {
  const cacheKey = `${entry.id}::seg-v1::${entry.verses.length}`;
  const cached = FULL_VERSES_CACHE.get(cacheKey);
  if (cached && cached.length > 0) return cached;

  const out: DharaniVerse[] = [];
  for (let vIdx = 0; vIdx < entry.verses.length; vIdx++) {
    const orig = entry.verses[vIdx];
    const rawZh = (orig?.classicalTranslitZh || '').trim();
    if (!rawZh) continue;
    const stripDerived = isStrictClassicalChineseOnlyVerse(orig);
    const sanitizedBase: DharaniVerse = stripDerived
      ? { ...orig, iast: '', modernPhoneticZh: '', meaningZh: '', meaningEn: '', words: [] }
      : orig;
    const baseKind: 'head' | 'text' | 'dharani' = orig.hanClauseKind ?? 'dharani';
    const clauses = buildTheaterHanClauses([{ index: vIdx, text: rawZh, kind: baseKind }]);
    if (clauses.length === 0) {
      if (!/^[\s\p{P}⋯⋮─═~～|`^°○●◎■□◆◇★☆※▲△▼▽\u200B-\u200D\uFEFF]+$/u.test(rawZh)) {
        out.push({ ...sanitizedBase, index: out.length + 1, sourceParaIndex: orig.sourceParaIndex ?? vIdx });
      }
      continue;
    }
    for (let cIdx = 0; cIdx < clauses.length; cIdx++) {
      const clause = clauses[cIdx];
      const clauseKind = inferSegmentedHanClauseKind(clause.text, baseKind);
      const nextIndex = out.length + 1;
      out.push({
        ...sanitizedBase,
        id: `${orig.id || `${entry.id}-v${vIdx + 1}`}-c${cIdx + 1}`,
        index: nextIndex,
        classicalTranslitZh: clause.text,
        hanClauseKind: clauseKind,
        sourceParaIndex: orig.sourceParaIndex ?? vIdx,
      });
    }
  }

  const finalVerses = out.length > 0 ? out : entry.verses;
  putHydratedCache(cacheKey, finalVerses, entry.titleZh);
  return finalVerses;
}

function putHydratedCache(key: string, verses: DharaniVerse[], sutraTitle?: string): void {
  if (FULL_VERSES_CACHE.size >= MAX_HYDRATED_CACHE) {
    const oldest = FULL_VERSES_CACHE.keys().next().value;
    if (oldest !== undefined) {
      FULL_VERSES_CACHE.delete(oldest);
      FULL_CHAPTERS_CACHE.delete(oldest);
    }
  }
  FULL_VERSES_CACHE.set(key, verses);
  FULL_CHAPTERS_CACHE.set(key, extractSutraChapters(verses, { sutraTitle }));
}

function makeSingleLayerVerse(
  entryId: string,
  index1Based: number,
  text: string,
  hanClauseKind?: 'head' | 'text' | 'dharani',
  sourceParaIndex?: number
): DharaniVerse {
  return {
    id: `${entryId}-u-v${index1Based}`,
    index: index1Based,
    iast: '',
    siddhamOriginal: '',
    devanagariOriginal: '',
    modernPhoneticZh: '',
    classicalTranslitZh: text,
    meaningZh: '',
    meaningEn: '',
    words: [],
    ...(hanClauseKind ? { hanClauseKind } : {}),
    ...(typeof sourceParaIndex === 'number' ? { sourceParaIndex } : {}),
    fieldSources: {
      iast: 'derived-reference',
      siddham: 'derived-reference',
      devanagari: 'derived-reference',
      modernPhoneticZh: 'derived-reference',
      classicalTranslitZh: 'db-original',
      meaningZh: 'derived-reference',
    },
  };
}

/**
 * Builds a pure Tibetan `DharaniVerse` keeping `iast: ''` (zero fabricated Sanskrit)
 * while populating authentic `diplomaticOriginal` Tibetan script plus derived
 * `tibetanPhoneticLatin`, `tibetanWylie`, `modernPhoneticZh`, and 1-to-1 `tibetanTtsIast`.
 */
export function makeTibetanLayerVerse(
  entryId: string,
  index1Based: number,
  cleanTibetanClause: string,
  kind?: 'head' | 'text' | 'dharani',
  sourceParaIndex?: number
): DharaniVerse {
  const enr = buildTibetanVerseEnrichment(cleanTibetanClause);
  return {
    id: `${entryId}-bo-v${index1Based}`,
    index: index1Based,
    iast: '',
    siddhamOriginal: '',
    devanagariOriginal: '',
    classicalTranslitZh: '',
    diplomaticOriginal: enr.diplomaticOriginal,
    tibetanPhoneticLatin: enr.tibetanPhoneticLatin,
    tibetanWylie: enr.tibetanWylie,
    tibetanTtsIast: enr.tibetanTtsIast,
    modernPhoneticZh: enr.modernPhoneticZh,
    meaningZh: '',
    meaningEn: '',
    words: [],
    ...(kind ? { hanClauseKind: kind } : {}),
    ...(typeof sourceParaIndex === 'number' ? { sourceParaIndex } : {}),
    fieldSources: {
      iast: 'derived-reference',
      siddham: 'derived-reference',
      devanagari: 'derived-reference',
      modernPhoneticZh: 'derived-reference',
      classicalTranslitZh: 'derived-reference',
      meaningZh: 'derived-reference',
    },
  };
}

export function buildTibetanVersesFromParagraphs(
  entryId: string,
  paragraphs: ReadonlyArray<string | { text: string; kind?: 'head' | 'text' | 'dharani' }>,
  workIdHint?: string | null
): DharaniVerse[] {
  const out: DharaniVerse[] = [];
  for (let i = 0; i < paragraphs.length; i++) {
    const item = paragraphs[i];
    const rawText = typeof item === 'string' ? item : item?.text || '';
    const kind = typeof item === 'string' ? undefined : item?.kind;
    const cleaned = cleanEsukhiaTibetanSource(rawText, workIdHint);
    if (!cleaned) continue;
    const clauses = segmentTibetanIntoClauses(cleaned, 11);
    for (let j = 0; j < clauses.length; j++) {
      out.push(makeTibetanLayerVerse(entryId, out.length + 1, clauses[j], kind, i));
    }
  }
  return out;
}

export async function buildTibetanVersesFromParagraphsStreaming(
  entryId: string,
  paragraphs: ReadonlyArray<string | { text: string; kind?: 'head' | 'text' | 'dharani' }>,
  workIdHint?: string | null,
  onPartialVerses?: (versesSoFar: DharaniVerse[]) => void
): Promise<DharaniVerse[]> {
  if (paragraphs.length <= 80) {
    return buildTibetanVersesFromParagraphs(entryId, paragraphs, workIdHint);
  }
  const out: DharaniVerse[] = [];
  let nextEmitThreshold = 48;
  await runFrameBudgetedLoop(
    paragraphs.length,
    (i) => {
      const item = paragraphs[i];
      const rawText = typeof item === 'string' ? item : item?.text || '';
      const kind = typeof item === 'string' ? undefined : item?.kind;
      const cleaned = cleanEsukhiaTibetanSource(rawText, workIdHint);
      if (!cleaned) return;
      const clauses = segmentTibetanIntoClauses(cleaned, 11);
      for (let j = 0; j < clauses.length; j++) {
        out.push(makeTibetanLayerVerse(entryId, out.length + 1, clauses[j], kind, i));
      }
      if (onPartialVerses && out.length >= nextEmitThreshold && i + 1 < paragraphs.length) {
        onPartialVerses(out.slice());
        nextEmitThreshold = Math.min(out.length * 4, out.length + 1600);
      }
    },
    { budgetMs: 7, checkInterval: 12 }
  );
  return out;
}

const PURE_PUNCT_ONLY_RE = /^[\s\p{P}⋯⋮─═~～|`^°○●◎■□◆◇★☆※▲△▼▽\u200B-\u200D\uFEFF]+$/u;

/**
 * Splits a non-Han multilingual primary source text (Tibetan, Gandhari, Pali, Sanskrit prose,
 * academic lexicon/catalog text) into crisp single-line clauses (~18-44 chars) suitable for
 * the native Douyin focal glass band without horizontal overflow or multi-line boxing.
 */
function splitMultilingualLineIntoClauses(rawLine: string, maxChars = 42): string[] {
  const clean = rawLine.replace(/\s+/g, ' ').trim();
  if (!clean || PURE_PUNCT_ONLY_RE.test(clean)) return [];
  if (HAN_CHAR_RE.test(clean)) {
    const hanClauses = buildTheaterHanClauses([{ index: 0, text: clean, kind: 'text' }]);
    if (hanClauses.length > 0) return hanClauses.map((c) => c.text);
  }
  if (Array.from(clean).length <= maxChars) return [clean];

  // Split by sentence/shad/danda delimiters first
  const sentenceParts = clean
    .split(/(?<=[。！？；.!?;।॥།])\s+/u)
    .map((s) => s.trim())
    .filter(Boolean);

  const out: string[] = [];
  const pushClause = (piece: string) => {
    const t = piece.trim();
    if (!t) return;
    if (PURE_PUNCT_ONLY_RE.test(t)) {
      if (out.length > 0) {
        out[out.length - 1] = `${out[out.length - 1]}${t}`;
      }
      return;
    }
    out.push(t);
  };
  for (const sent of sentenceParts) {
    if (Array.from(sent).length <= maxChars) {
      pushClause(sent);
      continue;
    }
    // Split on spaces (Latin/Pali/Gandhari) or Tibetan tsheg `་`
    const hasTsheg = sent.includes('་') && !sent.includes(' ');
    const tokens = hasTsheg ? sent.split(/(?<=་)/) : sent.split(/\s+/);
    let acc = '';
    for (const tok of tokens) {
      if (!tok) continue;
      const joined = acc ? (hasTsheg ? `${acc}${tok}` : `${acc} ${tok}`) : tok;
      if (acc && Array.from(joined).length > maxChars) {
        pushClause(acc);
        acc = tok;
      } else {
        acc = joined;
      }
    }
    if (acc.trim()) pushClause(acc);
  }
  return out;
}

import { runFrameBudgetedLoop } from '../network/streamingJsonLoader';

/**
 * Converts Classical Chinese scripture paragraphs into crisp 1-line `DharaniVerse[]` rows
 * (`<= 12` spoken Han chars per clause) with ZERO truncation (complete 80-fascicle Avataṃsaka,
 * 200-fascicle Mahāprajñāpāramitā, etc.), preserving `dharani`/`head`/`text` kind & original
 * `sourceParaIndex` metadata so canonical chapters (`品`/`卷`) and Tang Esoteric審音 stay 100% intact.
 */
export function buildHanVersesFromParagraphs(
  entryId: string,
  paragraphs: ReadonlyArray<{ index: number; text: string; kind: 'head' | 'text' | 'dharani' }>
): DharaniVerse[] {
  const clauses = buildTheaterHanClauses(paragraphs);
  const out = new Array<DharaniVerse>(clauses.length);
  for (let idx = 0; idx < clauses.length; idx++) {
    const c = clauses[idx];
    out[idx] = makeSingleLayerVerse(entryId, idx + 1, c.text, c.kind, c.paraIndex);
  }
  return out;
}

/**
 * Frame-budgeted streaming builder for ultra-large Classical Chinese scriptures (e.g. 80-fascicle
 * Avataṃsaka or 600-fascicle Mahāprajñāpāramitā): emits the opening batch immediately (<10ms)
 * via `onPartialVerses` so stage playback starts without blocking, then streams remaining paragraphs
 * in <= 7ms cooperative slices without ever causing a main-thread Long Task or heap spike.
 */
export async function buildHanVersesFromParagraphsStreaming(
  entryId: string,
  paragraphs: ReadonlyArray<{ index: number; text: string; kind: 'head' | 'text' | 'dharani' }>,
  onPartialVerses?: (versesSoFar: DharaniVerse[]) => void
): Promise<DharaniVerse[]> {
  if (paragraphs.length <= 160) {
    return buildHanVersesFromParagraphs(entryId, paragraphs);
  }

  const out: DharaniVerse[] = [];
  let nextEmitThreshold = 96;
  const BATCH_PARAS = 48;
  const totalBatches = Math.ceil(paragraphs.length / BATCH_PARAS);

  await runFrameBudgetedLoop(
    totalBatches,
    (bIdx) => {
      const start = bIdx * BATCH_PARAS;
      const end = Math.min(paragraphs.length, start + BATCH_PARAS);
      const slice = paragraphs.slice(start, end);
      const clauses = buildTheaterHanClauses(slice);
      for (let k = 0; k < clauses.length; k++) {
        const c = clauses[k];
        out.push(makeSingleLayerVerse(entryId, out.length + 1, c.text, c.kind, c.paraIndex));
      }
      if (onPartialVerses && out.length >= nextEmitThreshold && end < paragraphs.length) {
        onPartialVerses(out.slice());
        nextEmitThreshold = Math.min(out.length * 4, out.length + 3200);
      }
    },
    { budgetMs: 7, checkInterval: 1 }
  );

  return out;
}

/**
 * Converts arbitrary multilingual original paragraphs/lines into crisp 1-line `DharaniVerse[]` rows
 * with ZERO truncation, preserving `sourceParaIndex` and optional `head`/`text`/`dharani` kind
 * for clean chapter & mantra extraction across Sanskrit, Tibetan, Pali, and multilingual texts.
 */
export function buildSourceTextVersesFromParagraphs(
  entryId: string,
  paragraphs: ReadonlyArray<string | { text: string; kind?: 'head' | 'text' | 'dharani' }>
): DharaniVerse[] {
  const out: DharaniVerse[] = [];
  for (let i = 0; i < paragraphs.length; i++) {
    const item = paragraphs[i];
    const rawText = typeof item === 'string' ? item : item?.text || '';
    const kind = typeof item === 'string' ? undefined : item?.kind;
    const clauses = splitMultilingualLineIntoClauses(rawText);
    for (let j = 0; j < clauses.length; j++) {
      out.push(makeSingleLayerVerse(entryId, out.length + 1, clauses[j], kind, i));
    }
  }
  return out;
}

export async function buildSourceTextVersesFromParagraphsStreaming(
  entryId: string,
  paragraphs: ReadonlyArray<string | { text: string; kind?: 'head' | 'text' | 'dharani' }>,
  onPartialVerses?: (versesSoFar: DharaniVerse[]) => void
): Promise<DharaniVerse[]> {
  if (paragraphs.length <= 160) {
    return buildSourceTextVersesFromParagraphs(entryId, paragraphs);
  }
  const out: DharaniVerse[] = [];
  let nextEmitThreshold = 96;
  await runFrameBudgetedLoop(
    paragraphs.length,
    (i) => {
      const item = paragraphs[i];
      const rawText = typeof item === 'string' ? item : item?.text || '';
      const kind = typeof item === 'string' ? undefined : item?.kind;
      const clauses = splitMultilingualLineIntoClauses(rawText);
      for (let j = 0; j < clauses.length; j++) {
        out.push(makeSingleLayerVerse(entryId, out.length + 1, clauses[j], kind, i));
      }
      if (onPartialVerses && out.length >= nextEmitThreshold && i + 1 < paragraphs.length) {
        onPartialVerses(out.slice());
        nextEmitThreshold = Math.min(out.length * 4, out.length + 3200);
      }
    },
    { budgetMs: 7, checkInterval: 16 }
  );
  return out;
}

function makeLazyGretilSanskritVerse(params: {
  id: string;
  index: number;
  iast: string;
  tangNoteZh: string;
}): DharaniVerse {
  let cachedPhonetics: { classicalTranslitZh: string; modernPhoneticZh: string } | null = null;
  let cachedWords: DharaniVerse['words'] | null = null;
  let cachedMeaning: { meaningZh: string; meaningEn: string } | null = null;

  const getPhon = () => {
    if (!cachedPhonetics) {
      cachedPhonetics = generateVerseChinesePhonetics(params.iast);
    }
    return cachedPhonetics;
  };
  const getMeaning = () => {
    if (!cachedMeaning) {
      cachedMeaning = translateSanskritVerse(params.iast);
    }
    return cachedMeaning;
  };

  const verse = {
    id: params.id,
    index: params.index,
    iast: params.iast,
    tangNoteZh: params.tangNoteZh,
    fieldSources: {
      iast: 'db-original',
      siddham: 'derived-reference',
      devanagari: 'derived-reference',
      classicalTranslitZh: 'derived-reference',
      modernPhoneticZh: 'derived-reference',
      ipa: 'derived-reference',
      prosody: 'derived-reference',
      meaningZh: 'derived-reference',
      meaningEn: 'derived-reference',
      words: 'derived-reference',
    },
  } as DharaniVerse;

  Object.defineProperties(verse, {
    classicalTranslitZh: {
      enumerable: true,
      configurable: true,
      get() {
        return '';
      },
    },
    modernPhoneticZh: {
      enumerable: true,
      configurable: true,
      get() {
        return getPhon().modernPhoneticZh;
      },
    },
    meaningZh: {
      enumerable: true,
      configurable: true,
      get() {
        return getMeaning().meaningZh;
      },
    },
    meaningEn: {
      enumerable: true,
      configurable: true,
      get() {
        return getMeaning().meaningEn;
      },
    },
    words: {
      enumerable: true,
      configurable: true,
      get() {
        if (!cachedWords) {
          cachedWords = buildWordGlossesFromIast(params.iast);
        }
        return cachedWords;
      },
    },
  });

  return verse;
}

/**
 * Compiles parsed GRETIL Sanskrit clauses into proper IAST `DharaniVerse[]` rows
 * (populating `iast` with `db-original`, keeping `classicalTranslitZh` empty, and lazily
 * computing modern phonetics, word glosses, and semantics on demand for instant hydration
 * of multi-thousand-clause Sanskrit treatises). Preserves existing leading `entry.verses`
 * object identities whenever the opening prefix aligns so live playback never flickers.
 */
export function buildGretilSanskritVersesFromClauses(
  entry: DharaniEntry,
  rawClauses: ReadonlyArray<string>
): DharaniVerse[] {
  const cleanedClauses: string[] = [];
  for (let i = 0; i < rawClauses.length; i++) {
    const cleaned = cleanGretilSanskritClause(rawClauses[i] || '');
    if (cleaned.length >= 3) {
      cleanedClauses.push(cleaned);
    }
  }
  if (cleanedClauses.length === 0) return entry.verses;

  const gretilFile = entry.provenance?.gretilFile || entry.id;
  const totalCount = cleanedClauses.length;
  const note = `GRETIL 梵文原典档案：${gretilFile}（完整流式展开全本共 ${totalCount} 句）`;
  const norm = (s: string) => s.toLowerCase().replace(/\s+/g, ' ').trim();

  const out = new Array<DharaniVerse>(totalCount);
  for (let idx = 0; idx < totalCount; idx++) {
    const cleanLine = cleanedClauses[idx];
    const existing = idx < entry.verses.length ? entry.verses[idx] : undefined;
    if (existing && existing.iast && norm(existing.iast) === norm(cleanLine)) {
      out[idx] = existing;
      continue;
    }
    out[idx] = makeLazyGretilSanskritVerse({
      id: `${entry.id}-v${idx + 1}`,
      index: idx + 1,
      iast: cleanLine,
      tangNoteZh: note,
    });
  }
  return out;
}

function isSpaFallbackHtml(text: string): boolean {
  return (
    /^\s*<!doctype\s+html/i.test(text) &&
    (/<div\s+id=["']root["']/i.test(text) || /sarva-dharani-kosa/i.test(text))
  );
}

const LOCAL_BASELINE_GRETIL_FILES = new Set([
  'amoghapu.htm',
  'bsu003_u.htm',
  'bsu004_u.htm',
  'bsu007_u.htm',
  'bsu012_u.htm',
  'bsu017_u.htm',
  'bsu019_u.htm',
  'bsu035_u.htm',
  'dhvajkeu.htm',
  'ekmuhr_u.htm',
  'ganphrdu.htm',
  'grahmdhu.htm',
  'mahama_u.htm',
  'mahpratu.htm',
  'manivdhu.htm',
  'manjn1pu.htm',
  'maricdhu.htm',
  'mekhdh_u.htm',
  'mmayuvru.htm',
  'msitvatu.htm',
  'prajnhsu.htm',
  'psarkdhu.htm',
  'sarvttsu.htm',
  'tarb108u.htm',
  'vadhdhdu.htm',
  'vajvidhu.htm',
  'vjviddhu.htm',
]);

async function fetchValidGretilHtmlCandidate(
  candidate: string,
  signal?: AbortSignal,
  timeoutMs = 15_000
): Promise<string | null> {
  try {
    const resp = await edgeFetch(
      candidate,
      signal ? { signal } : undefined,
      {
        timeoutMs,
        rejectHtml: false,
      }
    );
    if (!resp.ok) return null;
    const text = await resp.text();
    if (!text || text.trim().length < 80) return null;
    if (
      (candidate.startsWith('/source-proxy/') || candidate.startsWith('/data/')) &&
      isSpaFallbackHtml(text)
    ) {
      return null;
    }
    return text;
  } catch {
    return null;
  }
}

/**
 * Races two GRETIL HTML fetch candidates with a staggered hedge delay so Mainland China users
 * get sub-second responses via Cloudflare edge-cached `/source-proxy/` (zero 40s GitHub stalls)
 * while overseas/static/dev hosts seamlessly promote direct `raw.githubusercontent.com` if the
 * proxy is unmounted or slow.
 */
async function raceHedgedGretilCandidates(
  primaryUrl: string,
  secondaryUrl: string,
  hedgeDelayMs = 900
): Promise<string> {
  const ac1 = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const ac2 = typeof AbortController !== 'undefined' ? new AbortController() : null;

  return new Promise<string>((resolve) => {
    let settled = false;
    let primaryDone = false;
    let secondaryStarted = false;
    let secondaryDone = false;
    let timer: ReturnType<typeof setTimeout> | null = null;

    const finish = (html: string) => {
      if (settled) return;
      settled = true;
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
      ac1?.abort();
      ac2?.abort();
      resolve(html);
    };

    const startSecondary = () => {
      if (settled || secondaryStarted) return;
      secondaryStarted = true;
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
      void fetchValidGretilHtmlCandidate(secondaryUrl, ac2?.signal, 15_000).then((html) => {
        secondaryDone = true;
        if (html) {
          finish(html);
        } else if (primaryDone) {
          finish('');
        }
      });
    };

    timer = setTimeout(startSecondary, hedgeDelayMs);

    void fetchValidGretilHtmlCandidate(primaryUrl, ac1?.signal, 15_000).then((html) => {
      primaryDone = true;
      if (html) {
        finish(html);
      } else if (secondaryStarted) {
        if (secondaryDone) finish('');
      } else {
        startSecondary();
      }
    });
  });
}

/**
 * Progressively hydrates ultra-long GRETIL Sanskrit entries (`provenance.gretilFullTextHydratable`)
 * from the bundled local baseline (when available), Cloudflare edge-cached `/source-proxy/`, or
 * the authoritative Göttingen GRETIL GitHub mirror into the complete, untruncated `DharaniVerse[]`
 * while Frame 0 renders & chants the preloaded opening 60 verses seamlessly.
 */
export async function hydrateFullGretilSanskritVerses(
  entry: DharaniEntry,
  options?: { forceRetry?: boolean }
): Promise<DharaniVerse[]> {
  const rawUrl = entry.provenance?.gretilRawUrl?.trim();
  if (!rawUrl) return entry.verses;

  const cacheKey = `${entry.id}::gretil-full`;
  if (!options?.forceRetry) {
    const cached = FULL_VERSES_CACHE.get(cacheKey);
    if (cached && cached.length > entry.verses.length) return cached;
  }

  const inflight = INFLIGHT_HYDRATIONS.get(cacheKey);
  if (inflight) return inflight;

  const task = (async (): Promise<DharaniVerse[]> => {
    try {
      const fileBase = (entry.provenance?.gretilFile || rawUrl.split('/').pop() || '').toLowerCase();
      const localCandidate =
        fileBase && LOCAL_BASELINE_GRETIL_FILES.has(fileBase)
          ? `/data/baseline/gretil/${fileBase}`
          : null;
      const mirrorUrl = gretilMirrorUrl(rawUrl);
      const proxiedMirrorUrl = toProxiedSourceUrl(mirrorUrl);
      const proxiedRawUrl = rawUrl !== mirrorUrl ? toProxiedSourceUrl(rawUrl) : null;

      let html = '';

      // 1. Same-origin bundled baseline .htm (instant zero-proxy static hit)
      if (localCandidate) {
        html = (await fetchValidGretilHtmlCandidate(localCandidate, undefined, 12_000)) || '';
      }

      // 2. China-first hedged race: Cloudflare 7-day edge-cached `/source-proxy/` vs direct GitHub mirror
      if (!html) {
        if (proxiedMirrorUrl !== mirrorUrl) {
          html = await raceHedgedGretilCandidates(proxiedMirrorUrl, mirrorUrl, 900);
        } else {
          html = (await fetchValidGretilHtmlCandidate(mirrorUrl, undefined, 15_000)) || '';
        }
      }

      // 3. Final upstream Göttingen GRETIL fallback via `/source-proxy/`
      if (!html && proxiedRawUrl && proxiedRawUrl !== proxiedMirrorUrl) {
        html = (await fetchValidGretilHtmlCandidate(proxiedRawUrl, undefined, 15_000)) || '';
      }

      if (html) {
        const parsed = parseGretilHtmlDocument(html, { maxWordsPerClause: 24 });
        if (parsed.clauses.length > entry.verses.length) {
          const verses = buildGretilSanskritVersesFromClauses(entry, parsed.clauses);
          if (verses.length > entry.verses.length) {
            putHydratedCache(cacheKey, verses, entry.titleZh);
            return verses;
          }
        }
      }
    } catch {
      // Non-fatal: preloaded opening verses remain fully active and playable
    }
    return entry.verses;
  })().finally(() => {
    INFLIGHT_HYDRATIONS.delete(cacheKey);
  });

  INFLIGHT_HYDRATIONS.set(cacheKey, task);
  return task;
}

const PROGRESSIVE_FULL_SUTRA_ID_PREFIXES = [
  'db3-dsbc-book-',
  'db4-84000-',
  'db5-buddhanexus-',
  'db6-sarit-',
  'db9-rkts-',
  'cat5-db9-',
  'db12-dharma-',
  'db16-dsbc-ext-',
  'cat5-db16-dsbc-',
  'cat5-db16-gretil-',
  'db19-titus-skt-',
  'db29-gretil-',
  'db29-sc-',
  'db30-sc-',
];

const PROGRESSIVE_FULL_SUTRA_SOURCE_KINDS = new Set([
  'gretil',
  'dsbc',
  'tei-84000',
  'buddhanexus-json',
  'tei-sarit',
  'rkts-etext',
  'dharma-muktabodha',
  'titus-html',
  'turfan-dta',
  'suttacentral-json',
]);

/**
 * Identifies whole-sutra entries across non-CBETA databases (DB3/4/5/6/9/12/16/19/29/30)
 * whose preloaded `entry.verses` currently store only extracted mantra excerpts so Theater
 * can progressively hydrate the COMPLETE untruncated sutra (with chapters + embedded mantras)
 * while keeping Frame 0 instant and playable. Strictly leaves standalone single-mantra entries
 * (DB1 Fangshan, DB2 Taisho single mantras, DB13/DB15 single mantras, curated mantras) untouched.
 */
export function shouldProgressivelyHydrateFullSutra(
  entry: DharaniEntry,
  cardKind: TheaterCardKind
): boolean {
  if (!entry || cardKind === 'image-folio' || entry.verses.length === 0) return false;
  if (entry.provenance?.gretilFullTextHydratable) return false;
  const rawUrl = entry.provenance?.gretilRawUrl?.trim();
  if (!rawUrl || !/^https?:\/\//i.test(rawUrl)) return false;
  return PROGRESSIVE_FULL_SUTRA_ID_PREFIXES.some((prefix) => entry.id.startsWith(prefix));
}

/**
 * Progressively hydrates full untruncated sutra text for non-CBETA database entries whose
 * preloaded shard verses only contain extracted mantras (e.g. DB4 84000 TEI, DB5 BuddhaNexus,
 * DB6 SARIT, DB9 Kangyur, DB16 DSBC / GRETIL TEI, DB19 TITUS, DB29 Turfan, DB30 Pali Paritta).
 */
export async function hydrateProgressiveFullSutraVerses(
  entry: DharaniEntry,
  cardKind: TheaterCardKind
): Promise<DharaniVerse[]> {
  if (!shouldProgressivelyHydrateFullSutra(entry, cardKind)) return entry.verses;

  const cacheKey = `${entry.id}::full-sutra`;
  const cached = FULL_VERSES_CACHE.get(cacheKey);
  if (cached && cached.length > entry.verses.length) return cached;

  const inflight = INFLIGHT_HYDRATIONS.get(cacheKey);
  if (inflight) return inflight;

  const task = (async (): Promise<DharaniVerse[]> => {
    try {
      const sources = collectEntrySources(entry);
      const primary = sources.find(
        (s) => s.exists && PROGRESSIVE_FULL_SUTRA_SOURCE_KINDS.has(s.kind)
      );
      if (!primary) return entry.verses;

      const { loadUniversalOriginalSource } = await import(
        '../../services/sources/universalSourceService'
      );
      const res = await loadUniversalOriginalSource(primary, entry);
      if (!res || !Array.isArray(res.paragraphs) || res.paragraphs.length === 0) {
        return entry.verses;
      }

      const typedParas: Array<{ text: string; kind: 'head' | 'text' | 'dharani' }> = [];
      for (const p of res.paragraphs) {
        const t = (p?.text || '').trim();
        if (!t) continue;
        // Skip synthetic wrapper headers produced by local fallback records
        if (/^本数据库(?:完整|原始)录文|^【所属数据库与出处】|^【版本说明】/.test(t)) continue;
        const rawKind = (p as { kind?: string } | null)?.kind;
        const kind: 'head' | 'text' | 'dharani' =
          rawKind === 'head' || rawKind === 'h'
            ? 'head'
            : rawKind === 'dharani' || rawKind === 'd'
              ? 'dharani'
              : 'text';
        typedParas.push({ text: t, kind });
      }
      if (typedParas.length === 0) return entry.verses;

      const sample = typedParas.slice(0, 6).map((p) => p.text).join('');
      const isHan = cardKind === 'han-sutra' || HAN_CHAR_RE.test(sample);
      const isSanskritIast = !isHan && res.lang === 'sa-Latn';
      const isTibetan =
        !isHan && !isSanskritIast && (res.lang === 'bo' || isTibetanDominantText(sample));

      const verses = isHan
        ? await buildHanVersesFromParagraphsStreaming(
            entry.id,
            typedParas.map((p, idx) => ({ index: idx, text: p.text, kind: p.kind }))
          )
        : isSanskritIast
          ? buildGretilSanskritVersesFromClauses(
              entry,
              typedParas.map((p) => p.text)
            )
          : isTibetan
            ? await buildTibetanVersesFromParagraphsStreaming(
                entry.id,
                typedParas.map((p) => p.text),
                extractWorkIdFromEntryId(entry.id)
              )
            : await buildSourceTextVersesFromParagraphsStreaming(entry.id, typedParas);

      const prevChars = entry.verses.reduce(
        (acc, v) => acc + (v.iast || v.diplomaticOriginal || v.classicalTranslitZh || '').length,
        0
      );
      const nextChars = verses.reduce(
        (acc, v) => acc + (v.iast || v.diplomaticOriginal || v.classicalTranslitZh || '').length,
        0
      );
      // Only upgrade when the hydrated full sutra contains genuinely richer prose than the preloaded mantra excerpts
      if (verses.length > entry.verses.length + 4 && nextChars > prevChars * 1.2) {
        putHydratedCache(cacheKey, verses, entry.titleZh);
        return verses;
      }
    } catch {
      // Non-fatal: preloaded verses remain intact and playable
    }
    return entry.verses;
  })().finally(() => {
    INFLIGHT_HYDRATIONS.delete(cacheKey);
  });

  INFLIGHT_HYDRATIONS.set(cacheKey, task);
  return task;
}

/**
 * Synchronous frame-0 verse builder using STRICTLY authentic original scripture text
 * (NEVER app descriptions or `meritsAndSummaryZh` marketing blurbs!).
 * For CBETA scriptures outside the 12 flagship starter excerpts (e.g. T19n1008),
 * returns `[]` until the real `.json.gz` scripture finishes hydrating (~100ms),
 * guaranteeing zero mismatch between displayed text and recited audio.
 */
export function buildStarterTheaterVerses(
  entry: DharaniEntry,
  cardKind: TheaterCardKind
): DharaniVerse[] {
  if (entry.verses.length > 0) {
    return needsExistingHanVersesSegmentation(entry, cardKind)
      ? segmentPrepopulatedHanVerses(entry)
      : entry.verses;
  }

  const cached = FULL_VERSES_CACHE.get(entry.id);
  if (cached && cached.length > 0) return cached;

  const cbetaId = entry.provenance?.cbetaId?.trim();
  const authenticSnippet =
    (cbetaId && CBETA_STARTER_SNIPPETS[cbetaId]) ||
    (entry.provenance?.rawSnippet || '').trim() ||
    '';

  if (authenticSnippet) {
    const dbId = entry.provenance?.databaseId || '';
    const isTibetanEntry =
      dbId === 'db26_bdrc_openpecha' ||
      dbId === 'db27_otdo_dunhuang' ||
      dbId === 'db9_rkts';
    if (isTibetanEntry || isTibetanDominantText(authenticSnippet)) {
      const cleanTib = extractCleanTibetanFromRawSnippet(
        authenticSnippet,
        extractWorkIdFromEntryId(entry.id)
      );
      if (cleanTib) {
        const tibVerses = buildTibetanVersesFromParagraphs(
          entry.id,
          [cleanTib],
          extractWorkIdFromEntryId(entry.id)
        );
        if (tibVerses.length > 0) return tibVerses;
      }
    }
    if (cardKind === 'han-sutra' || HAN_CHAR_RE.test(authenticSnippet)) {
      const hanVerses = buildHanVersesFromParagraphs(entry.id, [
        { index: 0, text: authenticSnippet, kind: 'text' },
      ]);
      if (hanVerses.length > 0) return hanVerses;
    }
    return buildSourceTextVersesFromParagraphs(entry.id, [authenticSnippet]);
  }

  // Pure Classical Chinese sutras without a starter excerpt stay empty during the ~100ms
  // hydration fetch so UI metadata/descriptions can NEVER be displayed or recited as scripture.
  if (cardKind === 'han-sutra') {
    return [];
  }

  // Non-Han multilingual primary sources (e.g. Gandhari / Tibetan / Pali) show authentic title/citation on frame 0
  const fallbackMeta =
    extractCardOriginalExcerpt(entry) ||
    entry.titleZh.replace(/^[《「]|[》」]$/g, '').trim();
  if (!fallbackMeta) return [];
  return buildSourceTextVersesFromParagraphs(entry.id, [fallbackMeta]);
}

const STREAM_PARTIAL_LISTENERS = new Map<string, Set<(verses: DharaniVerse[]) => void>>();

function notifyStreamPartialVerses(entryId: string, verses: DharaniVerse[]): void {
  const subs = STREAM_PARTIAL_LISTENERS.get(entryId);
  if (!subs || subs.size === 0) return;
  for (const fn of subs) {
    try {
      fn(verses);
    } catch {
      // ignore subscriber error
    }
  }
}

/**
 * Asynchronously loads the complete original text for a zero-verse entry (CBETA `.json.gz`
 * or Universal Original Source across all 30 DBs) and compiles it into crisp 1-line verses
 * using cooperative frame-budgeted streaming so ultra-long sutras emit opening clauses in <10ms.
 */
export async function hydrateFullTheaterVerses(
  entry: DharaniEntry,
  cardKind: TheaterCardKind,
  options?: { onPartialVerses?: (versesSoFar: DharaniVerse[]) => void }
): Promise<DharaniVerse[]> {
  if (entry.verses.length > 0) {
    return needsExistingHanVersesSegmentation(entry, cardKind)
      ? segmentPrepopulatedHanVerses(entry)
      : entry.verses;
  }

  const cached = FULL_VERSES_CACHE.get(entry.id);
  if (cached && cached.length > 0) return cached;

  if (options?.onPartialVerses) {
    let subs = STREAM_PARTIAL_LISTENERS.get(entry.id);
    if (!subs) {
      subs = new Set();
      STREAM_PARTIAL_LISTENERS.set(entry.id, subs);
    }
    subs.add(options.onPartialVerses);
  }

  const cleanupListener = () => {
    if (options?.onPartialVerses) {
      const subs = STREAM_PARTIAL_LISTENERS.get(entry.id);
      if (subs) {
        subs.delete(options.onPartialVerses);
        if (subs.size === 0) STREAM_PARTIAL_LISTENERS.delete(entry.id);
      }
    }
  };

  const inflight = INFLIGHT_HYDRATIONS.get(entry.id);
  if (inflight) {
    return inflight.finally(cleanupListener);
  }

  const onPartial = (partial: DharaniVerse[]) => notifyStreamPartialVerses(entry.id, partial);

  const task = (async (): Promise<DharaniVerse[]> => {
    try {
      const cbetaId = entry.provenance?.cbetaId?.trim();
      if (
        cardKind === 'han-sutra' &&
        cbetaId &&
        (entry.id.startsWith('canon-scripture-') || entry.provenance?.databaseId === 'cbeta_canon')
      ) {
        const col = (cbetaId.match(/^[A-Z]+/) || ['T'])[0];
        const { loadCanonText } = await import('../../services/canon/canonLibraryService');
        const doc = await loadCanonText({ id: cbetaId, collection: col });
        if (doc && Array.isArray(doc.paragraphs) && doc.paragraphs.length > 0) {
          const mapped = doc.paragraphs
            .filter((p) => Array.isArray(p) && typeof p[1] === 'string' && p[1].trim().length > 0)
            .map((p, idx) => ({
              index: idx,
              text: p[1].trim(),
              kind: (p[0] === 'h' ? 'head' : p[0] === 'd' ? 'dharani' : 'text') as
                | 'head'
                | 'text'
                | 'dharani',
            }));
          const verses = await buildHanVersesFromParagraphsStreaming(entry.id, mapped, onPartial);
          if (verses.length > 0) {
            putHydratedCache(entry.id, verses, doc.title || entry.titleZh);
            return verses;
          }
        }
      }

      const sources = collectEntrySources(entry);
      const primary = sources.find((s) => s.exists) ?? sources[0];
      if (primary) {
        const { loadUniversalOriginalSource } = await import(
          '../../services/sources/universalSourceService'
        );
        const res = await loadUniversalOriginalSource(primary, entry);
        if (res && Array.isArray(res.paragraphs) && res.paragraphs.length > 0) {
          const typedParas: Array<{ text: string; kind: 'head' | 'text' | 'dharani' }> = [];
          for (const p of res.paragraphs) {
            const t = (p?.text || '').trim();
            if (!t) continue;
            const rawKind = (p as { kind?: string } | null)?.kind;
            const kind: 'head' | 'text' | 'dharani' =
              rawKind === 'head' || rawKind === 'h'
                ? 'head'
                : rawKind === 'dharani' || rawKind === 'd'
                  ? 'dharani'
                  : 'text';
            typedParas.push({ text: t, kind });
          }

          if (typedParas.length > 0) {
            const sample = typedParas
              .slice(0, 5)
              .map((p) => p.text)
              .join('');
            const isHan = cardKind === 'han-sutra' || HAN_CHAR_RE.test(sample);
            const isTibetan =
              !isHan && (res.lang === 'bo' || isTibetanDominantText(sample));
            const isGretilSanskrit =
              !isHan &&
              !isTibetan &&
              res.lang === 'sa-Latn' &&
              (entry.provenance?.sourceType === 'GRETIL/DSBC' || Boolean(entry.provenance?.gretilRawUrl));
            const verses = isHan
              ? await buildHanVersesFromParagraphsStreaming(
                  entry.id,
                  typedParas.map((p, idx) => ({ index: idx, text: p.text, kind: p.kind })),
                  onPartial
                )
              : isTibetan
                ? await buildTibetanVersesFromParagraphsStreaming(
                    entry.id,
                    typedParas,
                    extractWorkIdFromEntryId(entry.id),
                    onPartial
                  )
                : isGretilSanskrit
                  ? buildGretilSanskritVersesFromClauses(
                      entry,
                      typedParas.map((p) => p.text)
                    )
                  : await buildSourceTextVersesFromParagraphsStreaming(
                      entry.id,
                      typedParas,
                      onPartial
                    );
            if (verses.length > 0) {
              putHydratedCache(entry.id, verses, entry.titleZh);
              return verses;
            }
          }
        }
      }
    } catch {
      // Non-fatal: starter verses remain active if available
    }
    return buildStarterTheaterVerses(entry, cardKind);
  })().finally(() => {
    INFLIGHT_HYDRATIONS.delete(entry.id);
    STREAM_PARTIAL_LISTENERS.delete(entry.id);
  });

  INFLIGHT_HYDRATIONS.set(entry.id, task);
  return task.finally(cleanupListener);
}

const EMPTY_CHAPTERS: readonly SutraChapter[] = [];

export type ProgressiveHydrationStatus = 'idle' | 'loading' | 'hydrated' | 'error';

/**
 * React hook returning an entry guaranteed to carry crisp single-line `verses` for
 * `han-sutra`, `source-text`, progressive GRETIL Sanskrit, and progressive whole-sutra
 * non-CBETA database cards (authentic starter verses when available + seamless background
 * hydration of the complete CBETA / GRETIL / 84000 / DSBC / BuddhaNexus / SARIT / Kangyur
 * scripture) plus canonical `chapters` (`品`/`卷`/`章`/`分`/Sanskrit `Parivarta`/`Paṭala`/`Prakaraṇa`
 * or mantra-safe reading sections with all embedded mantras annotated inside).
 *
 * `isHydratingFullText` is SYNCHRONOUSLY `true` on Frame 0 (and immediately upon entry switch)
 * ONLY for zero-verse cards until full text hydration settles for `entry.id`, preventing autoplay
 * from reciting temporary starter excerpts; progressive full-sutra cards already carry authentic
 * preloaded verses so `isHydratingFullText` stays `false` for instant zero-stall playback.
 */
export function useTheaterHydratedStageEntry(
  entry: DharaniEntry,
  cardKind: TheaterCardKind,
  enabled: boolean
): {
  stageEntry: DharaniEntry;
  stageChapters: readonly SutraChapter[];
  isHydratingFullText: boolean;
  progressiveHydrationStatus: ProgressiveHydrationStatus;
  expectedTotalVerses: number;
  retryProgressiveHydration: () => void;
} {
  const needsZeroVerseSynthesis = enabled && entry.verses.length === 0 && cardKind !== 'image-folio';
  const needsGretilProgressiveHydration =
    enabled &&
    !needsZeroVerseSynthesis &&
    cardKind !== 'image-folio' &&
    Boolean(entry.provenance?.gretilFullTextHydratable && entry.provenance?.gretilRawUrl);
  const needsWholeSutraProgressiveHydration =
    enabled &&
    !needsZeroVerseSynthesis &&
    !needsGretilProgressiveHydration &&
    shouldProgressivelyHydrateFullSutra(entry, cardKind);

  const progressiveCacheKey = needsGretilProgressiveHydration
    ? `${entry.id}::gretil-full`
    : needsWholeSutraProgressiveHydration
      ? `${entry.id}::full-sutra`
      : null;

  const [retryState, setRetryState] = useState<{ entryId: string; nonce: number }>({
    entryId: '',
    nonce: 0,
  });
  const effectiveRetryNonce = retryState.entryId === entry.id ? retryState.nonce : 0;
  const retryProgressiveHydration = useCallback(() => {
    setRetryState((prev) => ({
      entryId: entry.id,
      nonce: prev.entryId === entry.id ? prev.nonce + 1 : 1,
    }));
  }, [entry.id]);

  const needsPrepopulatedHanSeg = useMemo(
    () =>
      enabled &&
      !needsZeroVerseSynthesis &&
      !needsGretilProgressiveHydration &&
      !needsWholeSutraProgressiveHydration &&
      needsExistingHanVersesSegmentation(entry, cardKind),
    [
      enabled,
      needsZeroVerseSynthesis,
      needsGretilProgressiveHydration,
      needsWholeSutraProgressiveHydration,
      entry,
      cardKind,
    ]
  );

  const prepopulatedSegmentedVerses = useMemo<DharaniVerse[] | null>(
    () => (needsPrepopulatedHanSeg ? segmentPrepopulatedHanVerses(entry) : null),
    [needsPrepopulatedHanSeg, entry]
  );

  const starterVerses = useMemo(
    () =>
      needsZeroVerseSynthesis
        ? buildStarterTheaterVerses(entry, cardKind)
        : prepopulatedSegmentedVerses ?? entry.verses,
    [needsZeroVerseSynthesis, prepopulatedSegmentedVerses, entry, cardKind]
  );

  const [hydratedState, setHydratedState] = useState<{
    entryId: string;
    verses: DharaniVerse[];
    settled: boolean;
    retryNonce: number;
  } | null>(() => {
    if (needsZeroVerseSynthesis) {
      const hit = FULL_VERSES_CACHE.get(entry.id);
      return hit ? { entryId: entry.id, verses: hit, settled: true, retryNonce: 0 } : null;
    }
    if (progressiveCacheKey) {
      const hit = FULL_VERSES_CACHE.get(progressiveCacheKey);
      return hit && hit.length > entry.verses.length
        ? { entryId: entry.id, verses: hit, settled: true, retryNonce: 0 }
        : null;
    }
    return null;
  });

  useEffect(() => {
    if (needsZeroVerseSynthesis) {
      const cached = FULL_VERSES_CACHE.get(entry.id);
      if (cached && cached.length > 0) {
        setHydratedState({
          entryId: entry.id,
          verses: cached,
          settled: true,
          retryNonce: effectiveRetryNonce,
        });
        return;
      }

      let cancelled = false;
      void hydrateFullTheaterVerses(entry, cardKind, {
        onPartialVerses: (partialVerses) => {
          if (!cancelled && partialVerses.length > 0) {
            setHydratedState({
              entryId: entry.id,
              verses: partialVerses,
              settled: false,
              retryNonce: effectiveRetryNonce,
            });
          }
        },
      }).then((verses) => {
        if (!cancelled) {
          setHydratedState({
            entryId: entry.id,
            verses,
            settled: true,
            retryNonce: effectiveRetryNonce,
          });
        }
      });

      return () => {
        cancelled = true;
      };
    }

    if (progressiveCacheKey) {
      if (effectiveRetryNonce === 0) {
        const cached = FULL_VERSES_CACHE.get(progressiveCacheKey);
        if (cached && cached.length > entry.verses.length) {
          setHydratedState({
            entryId: entry.id,
            verses: cached,
            settled: true,
            retryNonce: effectiveRetryNonce,
          });
          return;
        }
      }

      let cancelled = false;
      const promise = needsGretilProgressiveHydration
        ? hydrateFullGretilSanskritVerses(entry, { forceRetry: effectiveRetryNonce > 0 })
        : hydrateProgressiveFullSutraVerses(entry, cardKind);
      void promise.then((verses) => {
        if (!cancelled) {
          setHydratedState({
            entryId: entry.id,
            verses,
            settled: true,
            retryNonce: effectiveRetryNonce,
          });
        }
      });

      return () => {
        cancelled = true;
      };
    }

    return;
  }, [
    needsZeroVerseSynthesis,
    needsGretilProgressiveHydration,
    progressiveCacheKey,
    entry,
    cardKind,
    effectiveRetryNonce,
  ]);

  const cachedNow = needsZeroVerseSynthesis
    ? FULL_VERSES_CACHE.get(entry.id) ?? null
    : progressiveCacheKey
      ? FULL_VERSES_CACHE.get(progressiveCacheKey) ?? null
      : null;

  const isSettledForEntry =
    !needsZeroVerseSynthesis ||
    Boolean(cachedNow && cachedNow.length > 0) ||
    (hydratedState !== null && hydratedState.entryId === entry.id && hydratedState.settled);

  const stageEntry = useMemo<DharaniEntry>(() => {
    if (prepopulatedSegmentedVerses && prepopulatedSegmentedVerses !== entry.verses) {
      return { ...entry, verses: prepopulatedSegmentedVerses };
    }
    if (progressiveCacheKey) {
      const hydrated =
        cachedNow && cachedNow.length > entry.verses.length
          ? cachedNow
          : hydratedState &&
              hydratedState.entryId === entry.id &&
              hydratedState.verses.length > entry.verses.length
            ? hydratedState.verses
            : null;
      if (!hydrated) return entry;
      return { ...entry, verses: hydrated };
    }
    if (!needsZeroVerseSynthesis) return entry;
    const verses =
      cachedNow && cachedNow.length > 0
        ? cachedNow
        : hydratedState && hydratedState.entryId === entry.id && hydratedState.verses.length > 0
          ? hydratedState.verses
          : starterVerses;
    if (verses === entry.verses) return entry;
    return { ...entry, verses };
  }, [
    prepopulatedSegmentedVerses,
    progressiveCacheKey,
    needsZeroVerseSynthesis,
    entry,
    cachedNow,
    hydratedState,
    starterVerses,
  ]);

  const stageChapters = useMemo<readonly SutraChapter[]>(() => {
    if (stageEntry.verses.length === 0) return EMPTY_CHAPTERS;
    if (needsPrepopulatedHanSeg) {
      const segKey = `${entry.id}::seg-v1::${entry.verses.length}`;
      const cachedSegCh = FULL_CHAPTERS_CACHE.get(segKey);
      if (cachedSegCh) return cachedSegCh;
    }
    if (progressiveCacheKey && cachedNow === stageEntry.verses) {
      const cachedProgCh = FULL_CHAPTERS_CACHE.get(progressiveCacheKey);
      if (cachedProgCh) return cachedProgCh;
    }
    const cachedCh = FULL_CHAPTERS_CACHE.get(stageEntry.id);
    if (cachedCh && cachedNow === stageEntry.verses) {
      return cachedCh;
    }
    return extractSutraChapters(stageEntry.verses, { sutraTitle: stageEntry.titleZh });
  }, [
    needsPrepopulatedHanSeg,
    progressiveCacheKey,
    entry.id,
    entry.verses.length,
    stageEntry.id,
    stageEntry.titleZh,
    stageEntry.verses,
    cachedNow,
  ]);

  const expectedTotalVerses = Math.max(
    stageEntry.verses.length,
    getEntryExpectedTotalVerses(entry)
  );

  const progressiveHydrationStatus: ProgressiveHydrationStatus = !needsGretilProgressiveHydration
    ? 'idle'
    : stageEntry.verses.length > entry.verses.length
      ? 'hydrated'
      : hydratedState !== null &&
          hydratedState.entryId === entry.id &&
          hydratedState.settled &&
          hydratedState.retryNonce === effectiveRetryNonce
        ? 'error'
        : 'loading';

  return {
    stageEntry,
    stageChapters,
    isHydratingFullText: needsZeroVerseSynthesis && !isSettledForEntry,
    progressiveHydrationStatus,
    expectedTotalVerses,
    retryProgressiveHydration,
  };
}

/**
 * Shared GRETIL progressive hydration hook for `藏经阁精读` (`App.tsx` / `DharaniReader` /
 * `SidebarFilter` / `DharaniShareModal`). Shares `FULL_VERSES_CACHE` with `useTheaterHydratedStageEntry`
 * so switching between Theater and Scriptorium reuses already-hydrated 8,708-clause scriptures in 0ms.
 */
export function useGretilProgressiveHydration(
  entry: DharaniEntry | null | undefined,
  enabled: boolean
): {
  hydratedEntry: DharaniEntry | null | undefined;
  hydrationStatus: ProgressiveHydrationStatus;
  expectedTotalVerses: number;
  retryHydration: () => void;
} {
  const needsGretilHydration = Boolean(
    enabled &&
      entry &&
      entry.verses.length > 0 &&
      entry.provenance?.gretilFullTextHydratable &&
      entry.provenance?.gretilRawUrl
  );
  const cacheKey = needsGretilHydration && entry ? `${entry.id}::gretil-full` : null;
  const entryId = entry?.id ?? '';

  const [retryState, setRetryState] = useState<{ entryId: string; nonce: number }>({
    entryId: '',
    nonce: 0,
  });
  const effectiveRetryNonce = retryState.entryId === entryId ? retryState.nonce : 0;
  const retryHydration = useCallback(() => {
    setRetryState((prev) => ({
      entryId,
      nonce: prev.entryId === entryId ? prev.nonce + 1 : 1,
    }));
  }, [entryId]);

  const [state, setState] = useState<{
    entryId: string;
    verses: DharaniVerse[];
    settled: boolean;
    retryNonce: number;
  } | null>(() => {
    if (!cacheKey || !entry) return null;
    const hit = FULL_VERSES_CACHE.get(cacheKey);
    return hit && hit.length > entry.verses.length
      ? { entryId: entry.id, verses: hit, settled: true, retryNonce: 0 }
      : null;
  });

  useEffect(() => {
    if (!needsGretilHydration || !entry || !cacheKey) return;
    if (effectiveRetryNonce === 0) {
      const cached = FULL_VERSES_CACHE.get(cacheKey);
      if (cached && cached.length > entry.verses.length) {
        setState({
          entryId: entry.id,
          verses: cached,
          settled: true,
          retryNonce: effectiveRetryNonce,
        });
        return;
      }
    }

    let cancelled = false;
    void hydrateFullGretilSanskritVerses(entry, { forceRetry: effectiveRetryNonce > 0 }).then(
      (verses) => {
        if (!cancelled) {
          setState({
            entryId: entry.id,
            verses,
            settled: true,
            retryNonce: effectiveRetryNonce,
          });
        }
      }
    );

    return () => {
      cancelled = true;
    };
  }, [needsGretilHydration, entry, cacheKey, effectiveRetryNonce]);

  const cachedNow = cacheKey ? FULL_VERSES_CACHE.get(cacheKey) ?? null : null;

  const hydratedEntry = useMemo(() => {
    if (!entry || !needsGretilHydration) return entry;
    const full =
      cachedNow && cachedNow.length > entry.verses.length
        ? cachedNow
        : state && state.entryId === entry.id && state.verses.length > entry.verses.length
          ? state.verses
          : null;
    if (!full) return entry;
    return { ...entry, verses: full };
  }, [entry, needsGretilHydration, cachedNow, state]);

  const expectedTotalVerses = Math.max(
    hydratedEntry?.verses.length ?? 0,
    getEntryExpectedTotalVerses(entry)
  );

  const hydrationStatus: ProgressiveHydrationStatus = !needsGretilHydration
    ? 'idle'
    : hydratedEntry && entry && hydratedEntry.verses.length > entry.verses.length
      ? 'hydrated'
      : state !== null &&
          entry &&
          state.entryId === entry.id &&
          state.settled &&
          state.retryNonce === effectiveRetryNonce
        ? 'error'
        : 'loading';

  return {
    hydratedEntry,
    hydrationStatus,
    expectedTotalVerses,
    retryHydration,
  };
}
