/**
 * src/core/chinese/cbetaOriginalDisplay.ts
 *
 * Clean display & spacing utilities for CBETA original scripture (`原典`) prose and
 * Dunhuang/ancient manuscript lacunae (`□`, U+25A1).
 *
 * Design principles:
 * - Never strip `□` characters from underlying `p.text` — clipboard copy, literal
 *   search, and raw witness toggle retain 100% CBETA collation fidelity.
 * - Only collapse bogus ASCII spaces left by XML `<lb/>` / `<pb/>` linebreaks
 *   inside consecutive `□` runs and adjacent to CJK Han / fullwidth punctuation.
 * - Strictly preserve Latin, ASCII, numeric, and IAST spacing (`No. 2906`, `(一) `,
 *   Sanskrit transliterations).
 */

export type LacunaDisplayMode = 'compact' | 'raw';

export interface CbetaLacunaStats {
  runCount: number;
  charCount: number;
  maxRunLength: number;
}

export type LacunaSegment =
  | { type: 'text'; text: string }
  | { type: 'lacuna'; count: number; raw: string };

const CJK_FULLWIDTH_PUNCT = '。，、；：！？「」『』《》（）【】〈〉〔〕';

const SPACE_BETWEEN_LACUNAE_RE = /(?<=□)[ \t]+(?=□)/g;
const SPACE_BEFORE_LACUNA_RE = new RegExp(
  `(?<=[\\p{Script=Han}${CJK_FULLWIDTH_PUNCT}])[ \\t]+(?=□)`,
  'gu'
);
const SPACE_AFTER_LACUNA_RE = new RegExp(
  `(?<=□)[ \\t]+(?=[\\p{Script=Han}${CJK_FULLWIDTH_PUNCT}])`,
  'gu'
);
const SPACE_HAN_TO_PUNCT_RE = new RegExp(
  `(?<=\\p{Script=Han})[ \\t]+(?=[${CJK_FULLWIDTH_PUNCT}])`,
  'gu'
);
const SPACE_PUNCT_TO_HAN_RE = new RegExp(
  `(?<=[${CJK_FULLWIDTH_PUNCT}])[ \\t]+(?=\\p{Script=Han})`,
  'gu'
);
const SPACE_PUNCT_TO_PUNCT_RE = new RegExp(
  `(?<=[${CJK_FULLWIDTH_PUNCT}])[ \\t]+(?=[${CJK_FULLWIDTH_PUNCT}])`,
  'gu'
);

const LACUNA_RUN_RE = /□+/g;

/**
 * Collapses stray ASCII spaces/tabs introduced by CBETA XML `<lb/>` / `<pb/>`
 * typesetting breaks inside consecutive `□` runs and adjacent to CJK Han /
 * fullwidth punctuation. Preserves ASCII/Latin/numeric/IAST spacing.
 */
export function normalizeCbetaLacunaAndCjkSpacing(
  text: string,
  opts?: { isDharani?: boolean }
): string {
  if (!text || (!text.includes(' ') && !text.includes('\t'))) return text;

  let out = text
    .replace(SPACE_BETWEEN_LACUNAE_RE, '')
    .replace(SPACE_BEFORE_LACUNA_RE, '')
    .replace(SPACE_AFTER_LACUNA_RE, '');

  if (!opts?.isDharani) {
    out = out
      .replace(SPACE_HAN_TO_PUNCT_RE, '')
      .replace(SPACE_PUNCT_TO_HAN_RE, '')
      .replace(SPACE_PUNCT_TO_PUNCT_RE, '');
  }

  return out;
}

/**
 * Counts consecutive `□` (U+25A1) lacuna spans across scripture paragraphs.
 */
export function countCbetaLacunaStats(
  paragraphs: ReadonlyArray<{ text: string }>
): CbetaLacunaStats {
  let runCount = 0;
  let charCount = 0;
  let maxRunLength = 0;

  for (let i = 0; i < paragraphs.length; i++) {
    const t = paragraphs[i]?.text;
    if (!t || !t.includes('□')) continue;
    LACUNA_RUN_RE.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = LACUNA_RUN_RE.exec(t)) !== null) {
      const len = m[0].length;
      runCount++;
      charCount += len;
      if (len > maxRunLength) maxRunLength = len;
    }
  }

  return { runCount, charCount, maxRunLength };
}

/**
 * Splits a text segment into alternating literal `'text'` and `'lacuna'` (`□+`) runs.
 */
export function splitTextByLacunaRuns(text: string): LacunaSegment[] {
  if (!text || !text.includes('□')) {
    return [{ type: 'text', text }];
  }

  const out: LacunaSegment[] = [];
  LACUNA_RUN_RE.lastIndex = 0;
  let cursor = 0;
  let m: RegExpExecArray | null;

  while ((m = LACUNA_RUN_RE.exec(text)) !== null) {
    if (m.index > cursor) {
      out.push({ type: 'text', text: text.slice(cursor, m.index) });
    }
    const raw = m[0];
    out.push({ type: 'lacuna', count: raw.length, raw });
    cursor = m.index + raw.length;
  }

  if (cursor < text.length) {
    out.push({ type: 'text', text: text.slice(cursor) });
  }

  return out;
}
