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

import { useEffect, useMemo, useState } from 'react';
import type { DharaniEntry, DharaniVerse } from '../../types/kosaTypes';
import { buildTheaterHanClauses } from '../chinese/buddhistG2p';
import { collectEntrySources } from '../sources/entrySources';
import {
  CBETA_STARTER_SNIPPETS,
  extractCardOriginalExcerpt,
  type TheaterCardKind,
} from './theaterCardKind';
import { extractSutraChapters, type SutraChapter } from './sutraChapters';

const HAN_CHAR_RE = /[\u3400-\u9FFF\uF900-\uFAFF]/;
const FULL_VERSES_CACHE = new Map<string, DharaniVerse[]>();
const FULL_CHAPTERS_CACHE = new Map<string, SutraChapter[]>();
const INFLIGHT_HYDRATIONS = new Map<string, Promise<DharaniVerse[]>>();
const MAX_HYDRATED_CACHE = 24;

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
 * Splits a non-Han multilingual primary source text (Tibetan, Gandhari, Pali, Sanskrit prose,
 * academic lexicon/catalog text) into crisp single-line clauses (~18-44 chars) suitable for
 * the native Douyin focal glass band without horizontal overflow or multi-line boxing.
 */
function splitMultilingualLineIntoClauses(rawLine: string, maxChars = 42): string[] {
  const clean = rawLine.replace(/\s+/g, ' ').trim();
  if (!clean) return [];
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
  for (const sent of sentenceParts) {
    if (Array.from(sent).length <= maxChars) {
      out.push(sent);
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
        out.push(acc.trim());
        acc = tok;
      } else {
        acc = joined;
      }
    }
    if (acc.trim()) out.push(acc.trim());
  }
  return out;
}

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
 * Converts arbitrary multilingual original paragraphs/lines into crisp 1-line `DharaniVerse[]` rows
 * with ZERO truncation, preserving `sourceParaIndex` for clean chapter/section grouping.
 */
export function buildSourceTextVersesFromParagraphs(
  entryId: string,
  paragraphs: ReadonlyArray<string>
): DharaniVerse[] {
  const out: DharaniVerse[] = [];
  for (let i = 0; i < paragraphs.length; i++) {
    const clauses = splitMultilingualLineIntoClauses(paragraphs[i]);
    for (let j = 0; j < clauses.length; j++) {
      out.push(makeSingleLayerVerse(entryId, out.length + 1, clauses[j], undefined, i));
    }
  }
  return out;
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
  if (entry.verses.length > 0) return entry.verses;

  const cached = FULL_VERSES_CACHE.get(entry.id);
  if (cached && cached.length > 0) return cached;

  const cbetaId = entry.provenance?.cbetaId?.trim();
  const authenticSnippet =
    (cbetaId && CBETA_STARTER_SNIPPETS[cbetaId]) ||
    (entry.provenance?.rawSnippet || '').trim() ||
    '';

  if (authenticSnippet) {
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

/**
 * Asynchronously loads the complete original text for a zero-verse entry (CBETA `.json.gz`
 * or Universal Original Source across all 30 DBs) and compiles it into crisp 1-line verses.
 */
export async function hydrateFullTheaterVerses(
  entry: DharaniEntry,
  cardKind: TheaterCardKind
): Promise<DharaniVerse[]> {
  if (entry.verses.length > 0) return entry.verses;

  const cached = FULL_VERSES_CACHE.get(entry.id);
  if (cached && cached.length > 0) return cached;

  const inflight = INFLIGHT_HYDRATIONS.get(entry.id);
  if (inflight) return inflight;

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
          const verses = buildHanVersesFromParagraphs(entry.id, mapped);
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
            const verses = isHan
              ? buildHanVersesFromParagraphs(
                  entry.id,
                  typedParas.map((p, idx) => ({ index: idx, text: p.text, kind: p.kind }))
                )
              : buildSourceTextVersesFromParagraphs(
                  entry.id,
                  typedParas.map((p) => p.text)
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
  });

  INFLIGHT_HYDRATIONS.set(entry.id, task);
  return task;
}

const EMPTY_CHAPTERS: readonly SutraChapter[] = [];

/**
 * React hook returning an entry guaranteed to carry crisp single-line `verses` for
 * `han-sutra` and `source-text` cards (authentic starter verses when available + seamless
 * background hydration of the complete CBETA / original database scripture) plus
 * canonical `chapters` (`品`/`卷`/`章`/`分` or balanced sections for ultra-long texts).
 *
 * `isHydratingFullText` is SYNCHRONOUSLY `true` on Frame 0 (and immediately upon entry switch)
 * until full text hydration settles for `entry.id`, preventing autoplay from ever reciting
 * temporary starter excerpts instead of the real full scripture!
 */
export function useTheaterHydratedStageEntry(
  entry: DharaniEntry,
  cardKind: TheaterCardKind,
  enabled: boolean
): {
  stageEntry: DharaniEntry;
  stageChapters: readonly SutraChapter[];
  isHydratingFullText: boolean;
} {
  const needsSynthesis = enabled && entry.verses.length === 0 && cardKind !== 'image-folio';

  const starterVerses = useMemo(
    () => (needsSynthesis ? buildStarterTheaterVerses(entry, cardKind) : entry.verses),
    [needsSynthesis, entry, cardKind]
  );

  const [hydratedState, setHydratedState] = useState<{
    entryId: string;
    verses: DharaniVerse[];
    settled: boolean;
  } | null>(() => {
    if (!needsSynthesis) return null;
    const hit = FULL_VERSES_CACHE.get(entry.id);
    return hit ? { entryId: entry.id, verses: hit, settled: true } : null;
  });

  useEffect(() => {
    if (!needsSynthesis) {
      return;
    }
    const cached = FULL_VERSES_CACHE.get(entry.id);
    if (cached && cached.length > 0) {
      setHydratedState({ entryId: entry.id, verses: cached, settled: true });
      return;
    }

    let cancelled = false;
    void hydrateFullTheaterVerses(entry, cardKind).then((verses) => {
      if (!cancelled) {
        setHydratedState({ entryId: entry.id, verses, settled: true });
      }
    });

    return () => {
      cancelled = true;
    };
  }, [needsSynthesis, entry, cardKind]);

  const cachedNow = needsSynthesis ? FULL_VERSES_CACHE.get(entry.id) ?? null : null;
  const isSettledForEntry =
    !needsSynthesis ||
    Boolean(cachedNow && cachedNow.length > 0) ||
    (hydratedState !== null && hydratedState.entryId === entry.id && hydratedState.settled);

  const stageEntry = useMemo<DharaniEntry>(() => {
    if (!needsSynthesis) return entry;
    const verses =
      cachedNow && cachedNow.length > 0
        ? cachedNow
        : hydratedState && hydratedState.entryId === entry.id && hydratedState.verses.length > 0
          ? hydratedState.verses
          : starterVerses;
    if (verses === entry.verses) return entry;
    return { ...entry, verses };
  }, [needsSynthesis, entry, cachedNow, hydratedState, starterVerses]);

  const stageChapters = useMemo<readonly SutraChapter[]>(() => {
    if (stageEntry.verses.length === 0) return EMPTY_CHAPTERS;
    const cachedCh = FULL_CHAPTERS_CACHE.get(stageEntry.id);
    if (cachedCh && cachedNow === stageEntry.verses) {
      return cachedCh;
    }
    return extractSutraChapters(stageEntry.verses, { sutraTitle: stageEntry.titleZh });
  }, [stageEntry.id, stageEntry.titleZh, stageEntry.verses, cachedNow]);

  return {
    stageEntry,
    stageChapters,
    isHydratingFullText: needsSynthesis && !isSettledForEntry,
  };
}
