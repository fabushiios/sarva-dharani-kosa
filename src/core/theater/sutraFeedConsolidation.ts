/**
 * src/core/theater/sutraFeedConsolidation.ts
 *
 * Lightweight zero-table whole-sutra feed consolidation helpers used by First-Screen
 * Discovery Home so the initial boot bundle never pulls in the 197 KB CJK variant
 * table (`cjk-fold`) or full chapter/mantra matching machinery.
 */

import type { DharaniEntry } from '../../types/kosaTypes';
import type { CanonCatalogItem } from '../canon/canonLibraryTypes';
import { hasEntryCompleteOriginalSanskrit } from '../provenance/chantabilityCheck';
import { extractReaderDisplayTitle } from '../reader/readingPresentation';
import { buildLightweightCanonCardEntry } from './theaterCardKind';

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

const HAN_CHAR_RE = /[\u3400-\u9FFF\uF900-\uFAFF\u{20000}-\u{323AF}]/u;
const DB2_TAISHO_FRAGMENT_ID_RE = /^db2-taisho-([A-Z]{1,3}\d{2,3}n\d+[A-Za-z]?)(?:_(\d+))?$/;

/**
 * Extracts the parent CBETA ID (e.g. `T14n0451`) if `entry` is a detached Classical-Chinese
 * mantra fragment extracted from a full CBETA sutra, or returns `null` if the entry is a
 * standalone original work or carries unique carved Siddhaṃ/Sanskrit witnesses.
 *
 * Strictly hydration-invariant (depends only on ID & provenance metadata, never on whether
 * lazy cloud shard `verses` have finished hydrating).
 */
export function extractConsolidatedParentCbetaId(
  entry: DharaniEntry | null | undefined
): string | null {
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

export function isConsolidatedSutraMantraFragment(
  entry: DharaniEntry | null | undefined
): boolean {
  return extractConsolidatedParentCbetaId(entry) !== null;
}

function extractParentSutraTitleFromFragment(entry: DharaniEntry, cbetaId: string): string {
  const fromSource = (entry.sutraSourceZh || '').match(/《([^》]+)》/);
  if (fromSource?.[1]?.trim()) return fromSource[1].trim();
  const fromParen = (entry.titleZh || '').match(
    /（([^（）]+经|[^（）]+經|[^（）]+集|[^（）]+論|[^（）]+论)）$/
  );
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
