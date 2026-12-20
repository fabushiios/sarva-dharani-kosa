/**
 * src/core/sanskrit/wordGlossBuilder.ts
 *
 * Per-word Sanskrit gloss builder connecting phoneticMapperCore and sanskritLexicon
 * in a clean one-way DAG (`core-lexicon -> core-sanskrit`) with zero circular chunk dependency.
 */

import type { FieldOrigin } from '../../types/kosaTypes';
import { cleanEditorialIast } from './transliterator';
import { generateVerseChinesePhonetics } from './phoneticMapperCore';
import { analyzeSanskritWord } from './sanskritLexicon';
import { registerLazyWordGlossProvider } from '../../data/lazyWordGlossRegistry';

/**
 * Automatically generates structured WordGloss[] for any Sanskrit IAST verse line
 * as a derived reference fallback (`origin: 'derived-reference'`) when a database entry
 * does not natively contain per-word glosses.
 */
export function buildWordGlossesFromIast(iastVerse: string): Array<{
  iast: string;
  stem?: string;
  grammar?: string;
  transliterationZh: string;
  meaningZh: string;
  meaningEn?: string;
  origin: FieldOrigin;
}> {
  const cleaned = cleanEditorialIast(iastVerse);
  const rawTokens = cleaned
    .split(/[\s\-—–|॥।,.;!?/()[\]:]+/)
    .map((w) => w.trim())
    .filter((w) => w.length >= 1 && /[a-zA-Zāīūṛṝḷḹṅñṭḍṇśṣṃṁḥ]/.test(w));

  return rawTokens.map((word) => {
    const phon = generateVerseChinesePhonetics(word, false);
    const analysis = analyzeSanskritWord(word);

    return {
      iast: word,
      stem: analysis.stem,
      grammar: analysis.grammar,
      transliterationZh: phon.modernPhoneticZh,
      meaningZh: analysis.meaningZh,
      meaningEn: analysis.meaningEn || undefined,
      origin: 'derived-reference',
    };
  });
}

// Register into the shared lazy verse prototype so any already-loaded entries
// immediately expose full per-word glosses once Scriptorium / Lexicon loads.
registerLazyWordGlossProvider(buildWordGlossesFromIast);
