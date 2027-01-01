/**
 * src/components/reader/siddhamUnderAlign.ts
 *
 * Aligns every optional script/gloss layer (Classical Chinese `古汉`, Chinese/English
 * word meanings `释义`, and mixed-origin provenance flags) directly underneath Siddhaṃ
 * akṣaras and words for unified compact rendering inside `FullDharaniSummaryCard`.
 */

import type { DharaniVerse, FieldOrigin } from '../../types/kosaTypes';
import type { ProvenanceTextSegment } from '../../core/provenance/fieldProvenance';
import { analyzeProsodyLight } from '../../core/sanskrit/prosody';
import {
  alignClassicalTranslitToSyllables,
  alignMeaningToSyllables,
  annotateSiddhamStringWithIastRuby,
  type AlignedTranslitToken,
} from '../../core/sanskrit/translitPlaybackAlign';
import { stripDiacritics } from '../../core/sanskrit/transliterator';
import { buildWordGlossesFromIast } from '../../core/sanskrit/wordGlossBuilder';

export interface CompactWordMeaning {
  short: string;
  full: string;
}

export interface VerseUnderLayerAnnotations {
  /** Per-akṣara Classical Chinese (`古汉`) aligned 1-to-1 with Siddhaṃ akṣaras */
  aksharaClassical?: readonly string[];
  /** Per-word concise Chinese meaning (`释义`) aligned 1-to-1 with Siddhaṃ word runs */
  wordMeaningsZh?: readonly (CompactWordMeaning | null)[];
  /** Per-word concise English meaning aligned 1-to-1 with Siddhaṃ word runs */
  wordMeaningsEn?: readonly (CompactWordMeaning | null)[];
  /** Fallback clause-level Chinese meaning when a verse has prose translation with zero word matches */
  fallbackMeaningZh?: string;
  /** Fallback clause-level English meaning when a verse has prose translation with zero word matches */
  fallbackMeaningEn?: string;
}

export interface ResolveVerseUnderLayerOptions {
  needClassical: boolean;
  needMeaningZh: boolean;
  needMeaningEn: boolean;
}

const MAX_UNDER_CACHE = 2048;
const underLayerCache = new Map<string, VerseUnderLayerAnnotations>();

function normalizeMatchKey(iast: string): string {
  return stripDiacritics(iast || '')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '');
}

/**
 * Condenses a scholarly Chinese word gloss into a compact inline label suitable for
 * stacking beneath a Siddhaṃ word while keeping the full gloss for hover tooltips.
 */
export function formatCompactUnderMeaningZh(raw: string): CompactWordMeaning | null {
  const full = (raw || '').replace(/\s+/g, ' ').trim();
  if (!full) return null;

  // Strip explicit `iast(gloss)` wrapper down to the Chinese gloss inside parentheses
  let cleaned = full;
  const explicitWrap = cleaned.match(/^[a-zA-Zāīūṛṝḷḹṅñṭḍṇśṣṃṁḥ'\-]+\s*[（(]([^()（）]+)[）)]$/);
  if (explicitWrap && explicitWrap[1]) {
    cleaned = explicitWrap[1].trim();
  }

  // Strip leading editorial prefix like `悉昙字门总持：`
  cleaned = cleaned.replace(/^悉昙字门总持[：:]\s*/, '');

  // Strip verbose parenthetical explanations for compact inline reading
  const withoutParens = cleaned.replace(/[（(][^()（）]*[）)]/g, '').trim();
  if (withoutParens.length >= 1) {
    cleaned = withoutParens;
  }

  // Trim boundary punctuation
  cleaned = cleaned.replace(/^[，,、；;：:·•\s]+|[！!。，,、；;：:·•\s]+$/g, '').trim();
  if (!cleaned) {
    cleaned = full.replace(/[！!。]+$/g, '').trim();
  }

  // When multiple synonym clauses are chained with 、 / · / ，, keep the concise primary gloss
  if (cleaned.length > 7) {
    const parts = cleaned
      .split(/[、，,；;·•/]/)
      .map((p) => p.trim())
      .filter(Boolean);
    if (parts.length > 1) {
      let acc = parts[0];
      if (acc.length <= 3 && parts[1] && acc.length + parts[1].length <= 7) {
        acc = `${acc}·${parts[1]}`;
      }
      cleaned = acc;
    }
  }

  // Cap ultra-long single phrases cleanly
  if (cleaned.length > 10) {
    cleaned = `${cleaned.slice(0, 9)}…`;
  }

  return cleaned ? { short: cleaned, full } : null;
}

/**
 * Condenses an English word gloss to a compact 1–3 word inline tag beneath a Siddhaṃ word.
 */
export function formatCompactUnderMeaningEn(raw: string): CompactWordMeaning | null {
  const full = (raw || '').replace(/\s+/g, ' ').trim();
  if (!full) return null;

  let cleaned = full.replace(/\([^()]*\)/g, '').trim();
  const primary = cleaned
    .split(/[;,/]/)
    .map((p) => p.trim())
    .filter(Boolean)[0];
  cleaned = (primary || cleaned).replace(/^[.!?\s]+|[.!?\s]+$/g, '').trim();
  if (cleaned.length > 18) {
    cleaned = `${cleaned.slice(0, 17)}…`;
  }
  return cleaned ? { short: cleaned, full } : null;
}

interface SiddhamWordRun {
  akStart: number;
  akEnd: number;
  iast: string;
  normKey: string;
}

function extractSiddhamAksharaRuns(siddhamText: string): {
  akCount: number;
  runs: SiddhamWordRun[];
} {
  const segs = annotateSiddhamStringWithIastRuby(siddhamText);
  const runs: SiddhamWordRun[] = [];
  let akCount = 0;
  let curStart = -1;
  let curIast = '';

  for (let i = 0; i < segs.length; i++) {
    const seg = segs[i];
    if (seg.kind === 'akshara' && seg.iast) {
      if (curStart === -1) curStart = akCount;
      curIast += seg.iast;
      akCount++;
    } else if (curStart !== -1) {
      runs.push({
        akStart: curStart,
        akEnd: akCount - 1,
        iast: curIast,
        normKey: normalizeMatchKey(curIast),
      });
      curStart = -1;
      curIast = '';
    }
  }
  if (curStart !== -1) {
    runs.push({
      akStart: curStart,
      akEnd: akCount - 1,
      iast: curIast,
      normKey: normalizeMatchKey(curIast),
    });
  }
  return { akCount, runs };
}

function mapClassicalTokensToAksharas(
  tokens: readonly AlignedTranslitToken[],
  sylCount: number,
  akCount: number
): string[] {
  const out = new Array<string>(akCount).fill('');
  const phoneticTokens = tokens.filter((t) => t.kind === 'token' && t.text.trim().length > 0);
  if (phoneticTokens.length === 0 || akCount === 0 || sylCount === 0) return out;

  if (akCount === sylCount) {
    for (const tok of phoneticTokens) {
      const idx = Math.max(0, Math.min(akCount - 1, tok.firstSylIndex - 1));
      out[idx] = out[idx] ? `${out[idx]}${tok.text}` : tok.text;
    }
    return out;
  }

  const scale = akCount / Math.max(1, sylCount);
  for (const tok of phoneticTokens) {
    const rawIdx = Math.floor((tok.firstSylIndex - 1) * scale);
    const idx = Math.max(0, Math.min(akCount - 1, rawIdx));
    out[idx] = out[idx] ? `${out[idx]}${tok.text}` : tok.text;
  }
  return out;
}

/**
 * Resolves per-akṣara `古汉` and per-word `释义` (Zh/En) for a verse's Siddhaṃ string.
 * Memoized in a bounded LRU cache so playback ticks and re-renders are O(1).
 */
export function resolveVerseUnderLayerAnnotations(
  verse: DharaniVerse,
  siddhamText: string,
  opts: ResolveVerseUnderLayerOptions
): VerseUnderLayerAnnotations {
  if (!siddhamText || (!opts.needClassical && !opts.needMeaningZh && !opts.needMeaningEn)) {
    return {};
  }

  const cacheKey = `${verse.id}|${opts.needClassical ? 1 : 0}${opts.needMeaningZh ? 1 : 0}${opts.needMeaningEn ? 1 : 0}|${siddhamText.length}|${verse.classicalTranslitZh?.length || 0}|${verse.meaningZh?.length || 0}`;
  const cached = underLayerCache.get(cacheKey);
  if (cached) return cached;

  const { akCount, runs } = extractSiddhamAksharaRuns(siddhamText);
  if (akCount === 0) return {};

  const result: VerseUnderLayerAnnotations = {};
  const needProsody =
    (opts.needClassical && Boolean(verse.classicalTranslitZh?.trim())) ||
    (opts.needMeaningZh && Boolean(verse.meaningZh?.trim()));
  const syls = needProsody ? analyzeProsodyLight(verse.iast || '') : [];

  // 1. Per-akṣara Classical Chinese (`古汉`)
  if (opts.needClassical && verse.classicalTranslitZh?.trim() && syls.length > 0) {
    const aligned = alignClassicalTranslitToSyllables(verse.classicalTranslitZh, syls);
    const mapped = mapClassicalTokensToAksharas(aligned, syls.length, akCount);
    if (mapped.some(Boolean)) {
      result.aksharaClassical = mapped;
    }
  }

  // 2. Per-word Chinese & English Meanings (`释义`)
  if ((opts.needMeaningZh || opts.needMeaningEn) && runs.length > 0) {
    const alignedMeaningTokens =
      opts.needMeaningZh && verse.meaningZh?.trim() && syls.length > 0
        ? alignMeaningToSyllables(verse.meaningZh, syls).filter(
            (t) => t.kind === 'token' && t.text.trim().length > 0
          )
        : [];

    const wordGlosses =
      verse.words && verse.words.length > 0
        ? verse.words
        : verse.iast?.trim()
          ? buildWordGlossesFromIast(verse.iast)
          : [];
    const wordKeys = wordGlosses.map((w) => normalizeMatchKey(w.iast));

    const matchedGlossByRun: Array<(typeof wordGlosses)[number] | null> = new Array(
      runs.length
    ).fill(null);

    if (wordGlosses.length === runs.length) {
      for (let i = 0; i < runs.length; i++) {
        matchedGlossByRun[i] = wordGlosses[i];
      }
    } else if (wordGlosses.length > 0) {
      let wCursor = 0;
      for (let rIdx = 0; rIdx < runs.length; rIdx++) {
        const rKey = runs[rIdx].normKey;
        if (!rKey) continue;
        let hitIdx = -1;
        const scanEnd = Math.min(wordGlosses.length, wCursor + 4);
        for (let w = wCursor; w < scanEnd; w++) {
          const wk = wordKeys[w];
          if (wk && (wk === rKey || wk.includes(rKey) || rKey.includes(wk))) {
            hitIdx = w;
            break;
          }
        }
        if (hitIdx >= 0) {
          matchedGlossByRun[rIdx] = wordGlosses[hitIdx];
          wCursor = hitIdx + 1;
        }
      }
    }

    if (opts.needMeaningZh) {
      const zhByRun: Array<CompactWordMeaning | null> = new Array(runs.length).fill(null);
      if (alignedMeaningTokens.length === runs.length) {
        for (let i = 0; i < runs.length; i++) {
          zhByRun[i] = formatCompactUnderMeaningZh(alignedMeaningTokens[i].text);
        }
      } else {
        for (let i = 0; i < runs.length; i++) {
          const g = matchedGlossByRun[i];
          if (g?.meaningZh) {
            zhByRun[i] = formatCompactUnderMeaningZh(g.meaningZh);
          }
        }
      }
      if (zhByRun.some(Boolean)) {
        result.wordMeaningsZh = zhByRun;
      } else if (verse.meaningZh?.trim()) {
        result.fallbackMeaningZh = verse.meaningZh.trim();
      }
    }

    if (opts.needMeaningEn) {
      const enByRun: Array<CompactWordMeaning | null> = new Array(runs.length).fill(null);
      for (let i = 0; i < runs.length; i++) {
        const g = matchedGlossByRun[i];
        if (g?.meaningEn) {
          enByRun[i] = formatCompactUnderMeaningEn(g.meaningEn);
        }
      }
      if (enByRun.some(Boolean)) {
        result.wordMeaningsEn = enByRun;
      } else if (verse.meaningEn?.trim()) {
        result.fallbackMeaningEn = verse.meaningEn.trim();
      }
    }
  }

  if (underLayerCache.size >= MAX_UNDER_CACHE) {
    const oldest = underLayerCache.keys().next().value;
    if (typeof oldest === 'string') underLayerCache.delete(oldest);
  }
  underLayerCache.set(cacheKey, result);
  return result;
}

/**
 * Joins mixed-origin Siddhaṃ provenance segments into one continuous verse string while
 * recording each akṣara's exact `'db-original' | 'derived-reference'` origin so word-level
 * stacks (e.g. `释义` + `古汉`) never fracture mid-word across a provenance boundary.
 */
export function flattenMixedSiddhamSegments(
  segments: readonly ProvenanceTextSegment[]
): { fullText: string; aksharaOrigins: FieldOrigin[] } {
  let fullText = '';
  const aksharaOrigins: FieldOrigin[] = [];

  for (const seg of segments) {
    if (!seg.text) continue;
    fullText += seg.text;
    const parsed = annotateSiddhamStringWithIastRuby(seg.text);
    const origin: FieldOrigin = seg.origin === 'db-original' ? 'db-original' : 'derived-reference';
    for (const part of parsed) {
      if (part.kind === 'akshara' && part.iast) {
        aksharaOrigins.push(origin);
      }
    }
  }

  return { fullText, aksharaOrigins };
}
