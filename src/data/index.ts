import type { DharaniEntry, DharaniVerse } from '../types/kosaTypes';
import { DHARANI_CATEGORIES } from './categories';
import { MAJOR_DHARANIS } from './kosa-corpus/major-dharanis';
import { TEN_SMALL_DHARANIS } from './kosa-corpus/ten-small-dharanis';
import { BUDDHAS_AND_PROTECTORS_DHARANIS } from './kosa-corpus/buddhas-bodhisattvas';
import { EXPANDED_FAMOUS_DHARANIS } from './kosa-corpus/expanded-famous-dharanis';
import { WORLD_ENCYCLOPEDIA_DHARANIS } from './kosa-corpus/world-mantras-encyclopedia';
import { TWELVE_DATABASES_ADAPTED_DHARANIS } from './kosa-corpus/twelve-databases-adapter';
import { TIER4_DATABASES_ADAPTED_DHARANIS } from './kosa-corpus/tier4-databases-adapter';
import { TIER5_SANSKRIT_ADAPTED_DHARANIS } from './kosa-corpus/tier5-sanskrit-adapter';
import { TIER5_EASTASIA_ADAPTED_DHARANIS } from './kosa-corpus/tier5-eastasia-adapter';
import { TIER5_TIBETAN_ADAPTED_DHARANIS } from './kosa-corpus/tier5-tibetan-adapter';
import { TIER5_SILKROAD_PALI_ADAPTED_DHARANIS } from './kosa-corpus/tier5-silkroad-pali-adapter';
import { CAT5_DEEP_EXPANSION_ADAPTED_DHARANIS } from './kosa-corpus/category5-deep-expansion-adapter';
import { GRETIL_CANONICAL_DHARANIS } from './kosa-corpus/gretil-canon-adapter';
import { AUTHORITATIVE_CBETA_RECORDS } from './kosa-generated/cbetaAuthRecords';
import { ALL_GRETIL_MANTRA_RECORDS } from './kosa-generated/gretilAllMantras';
import {
  TAISHO_MIKKYO_FILE_INDEX,
  TOTAL_TAISHO_MIKKYO_DHARANI_BLOCKS,
} from './kosa-generated/taishoMikkyoIndex';

import { buildWordGlossesFromIast } from '../core/sanskrit/phoneticMapper';
import { applyCuratedCanon } from '../core/sources/applyCuratedCanon';

export { DHARANI_CATEGORIES };

function hasCompleteFieldSources(fs: DharaniVerse['fieldSources']): boolean {
  return Boolean(
    fs &&
      fs.iast &&
      fs.siddham &&
      fs.devanagari &&
      fs.classicalTranslitZh &&
      fs.modernPhoneticZh &&
      fs.ipa &&
      fs.prosody &&
      fs.meaningZh &&
      fs.meaningEn &&
      fs.words
  );
}

function attachLazyWordsIfNeeded(v: DharaniVerse): DharaniVerse {
  const wordsDesc = Object.getOwnPropertyDescriptor(v, 'words');
  const hasGetterWords = Boolean(wordsDesc && typeof wordsDesc.get === 'function');

  // Fast path: lazy-getter verses that already carry complete (interned) fieldSources stay untouched
  if (hasGetterWords && hasCompleteFieldSources(v.fieldSources)) {
    return v;
  }

  const classicalDesc = Object.getOwnPropertyDescriptor(v, 'classicalTranslitZh');
  const explicitWords =
    !hasGetterWords && Array.isArray(v.words) && v.words.length > 0 ? v.words : null;
  const allAutoWords =
    explicitWords !== null && explicitWords.every((w) => w.origin === 'derived-reference');

  const computedFieldSources: DharaniVerse['fieldSources'] = hasCompleteFieldSources(v.fieldSources)
    ? v.fieldSources
    : {
        iast: v.fieldSources?.iast ?? 'db-original',
        siddham: v.fieldSources?.siddham ?? (v.siddhamOriginal ? 'db-original' : 'derived-reference'),
        devanagari:
          v.fieldSources?.devanagari ?? (v.devanagariOriginal ? 'db-original' : 'derived-reference'),
        classicalTranslitZh:
          v.fieldSources?.classicalTranslitZh ??
          (classicalDesc && 'value' in classicalDesc && classicalDesc.value
            ? 'db-original'
            : 'derived-reference'),
        modernPhoneticZh: v.fieldSources?.modernPhoneticZh ?? 'derived-reference',
        ipa: v.fieldSources?.ipa ?? 'derived-reference',
        prosody: v.fieldSources?.prosody ?? 'derived-reference',
        meaningZh: v.fieldSources?.meaningZh ?? 'db-original',
        meaningEn: v.fieldSources?.meaningEn ?? 'db-original',
        words:
          v.fieldSources?.words ??
          (explicitWords && !allAutoWords ? 'db-original' : 'derived-reference'),
      };

  if (hasGetterWords) {
    v.fieldSources = computedFieldSources;
    return v;
  }

  if (explicitWords) {
    return {
      ...v,
      fieldSources: computedFieldSources,
      words: explicitWords.map((w) => ({
        ...w,
        origin: w.origin ?? 'db-original',
      })),
    };
  }

  // Non-Sanskrit witnesses with empty IAST keep plain empty words array (zero fabricated glosses)
  if (!v.iast || !v.iast.trim()) {
    return {
      ...v,
      fieldSources: computedFieldSources,
      words: [],
    };
  }

  let cachedWords: DharaniVerse['words'] | null = null;
  const clone = { ...v, fieldSources: computedFieldSources };
  Object.defineProperty(clone, 'words', {
    enumerable: true,
    configurable: true,
    get() {
      if (!cachedWords) {
        cachedWords = buildWordGlossesFromIast(v.iast);
      }
      return cachedWords;
    },
  });
  return clone;
}

const RAW_BUILTIN_DHARANI_CORPUS: DharaniEntry[] = [
  ...MAJOR_DHARANIS,
  ...TEN_SMALL_DHARANIS,
  ...BUDDHAS_AND_PROTECTORS_DHARANIS,
  ...EXPANDED_FAMOUS_DHARANIS,
  ...WORLD_ENCYCLOPEDIA_DHARANIS,
  ...TWELVE_DATABASES_ADAPTED_DHARANIS,
  ...TIER4_DATABASES_ADAPTED_DHARANIS,
  ...CAT5_DEEP_EXPANSION_ADAPTED_DHARANIS,
  ...TIER5_SANSKRIT_ADAPTED_DHARANIS,
  ...TIER5_EASTASIA_ADAPTED_DHARANIS,
  ...TIER5_TIBETAN_ADAPTED_DHARANIS,
  ...TIER5_SILKROAD_PALI_ADAPTED_DHARANIS,
  ...GRETIL_CANONICAL_DHARANIS,
];

// Hand-authored entries are served with their source database's wording (applyCuratedCanon).
export const BUILTIN_DHARANI_CORPUS: DharaniEntry[] = RAW_BUILTIN_DHARANI_CORPUS.map(applyCuratedCanon).map(
  (entry) => ({
    ...entry,
    verses: entry.verses.map(attachLazyWordsIfNeeded),
  })
);

export const CORPUS_AUTHORITATIVE_STATS = {
  totalCuratedAndCanonicalEntries: BUILTIN_DHARANI_CORPUS.length,
  cbetaDownloadedXmlCount: AUTHORITATIVE_CBETA_RECORDS.length,
  cbetaSiddhamInterlinearTokensCount: AUTHORITATIVE_CBETA_RECORDS.reduce(
    (sum, r) => sum + r.interlinearTokens.length,
    0
  ),
  gretilDownloadedManuscriptsCount: ALL_GRETIL_MANTRA_RECORDS.length,
  taishoMikkyoIndexedScripturesCount: TAISHO_MIKKYO_FILE_INDEX.length,
  taishoMikkyoTotalDharaniBlocks: TOTAL_TAISHO_MIKKYO_DHARANI_BLOCKS,
  cbetaSiddhamGaijiTotalMapped: 2240,
};
