/**
 * src/data/lazyWordGlossRegistry.ts
 *
 * Ultra-tiny zero-dependency registry connecting firstScreenCorpusData's lazy `.words`
 * getter to `wordGlossBuilder.ts` (in the deferred `core-lexicon` chunk) WITHOUT causing
 * Rollup to hoist `firstScreenCorpusData.ts` into `core-lexicon`!
 */
import type { DharaniVerse } from '../types/kosaTypes';

export type LazyWordGlossProvider = (iastVerse: string) => DharaniVerse['words'];

let activeProvider: LazyWordGlossProvider | null = null;

export function registerLazyWordGlossProvider(provider: LazyWordGlossProvider): void {
  activeProvider = provider;
}

export function getLazyWordGlossProvider(): LazyWordGlossProvider | null {
  return activeProvider;
}
