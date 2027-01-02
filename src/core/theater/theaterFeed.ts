import type { DharaniVerse } from '../../types/kosaTypes';
import {
  isStrictClassicalChineseOnlyVerse,
  resolveLightVerseDisplayFields,
  resolveVerseFieldOrigin,
} from '../provenance/fieldProvenanceCore';
import { isTibetanDominantText } from '../tibetan/tibetanTextCleaner';
import { iastToSiddham } from '../sanskrit/transliterator';
export {
  THEATER_CHANNELS,
  accumulateWheelMantraDelta,
  buildCanonTheaterEntries,
  buildTheaterFeedPlaylist,
  type TheaterChannelMeta,
  type TheaterFeedChannel,
  type WheelAccumulatorState,
} from './theaterFeedPlaylist';

export interface TheaterVerseDisplay {
  siddham: string;
  devanagari: string;
  iast: string;
  modernPhoneticZh: string;
  classicalZh: string;
  meaningZh: string;
  tibetan?: string;
  tibetanPhoneticLatin?: string;
  tibetanWylie?: string;
}

export function resolveTheaterVerseDisplay(
  verse: DharaniVerse,
  showBracketIast = false
): TheaterVerseDisplay {
  const rawTibDip =
    verse.diplomaticOriginal && isTibetanDominantText(verse.diplomaticOriginal)
      ? verse.diplomaticOriginal.trim()
      : '';

  // Pure Tibetan primary verse (diplomaticOriginal contains Tibetan, no Sanskrit iast)
  if (!(verse.iast && verse.iast.trim()) && rawTibDip) {
    const derivedSiddham = verse.tibetanTtsIast?.trim()
      ? iastToSiddham(verse.tibetanTtsIast.trim())
      : '';
    return {
      siddham: derivedSiddham,
      devanagari: '',
      iast: '',
      modernPhoneticZh: (verse.modernPhoneticZh || '').trim(),
      classicalZh: '',
      meaningZh: (verse.meaningZh || '').trim(),
      tibetan: rawTibDip,
      tibetanPhoneticLatin: (verse.tibetanPhoneticLatin || '').trim(),
      tibetanWylie: (verse.tibetanWylie || '').trim(),
    };
  }
  if (isStrictClassicalChineseOnlyVerse(verse)) {
    const rawSiddhamOrigin = resolveVerseFieldOrigin(verse, 'siddham');
    const origSiddham =
      (rawSiddhamOrigin === 'db-original' || rawSiddhamOrigin === 'mixed') &&
      verse.siddhamOriginal?.trim()
        ? verse.siddhamOriginal.trim()
        : '';
    const origMeaning =
      resolveVerseFieldOrigin(verse, 'meaningZh') === 'db-original'
        ? (verse.meaningZh || '').trim()
        : '';
    return {
      siddham: origSiddham,
      devanagari: '',
      iast: '',
      modernPhoneticZh: '',
      classicalZh: (verse.classicalTranslitZh || '').trim(),
      meaningZh: origMeaning,
      ...(rawTibDip ? { tibetan: rawTibDip } : {}),
    };
  }
  const eff = resolveLightVerseDisplayFields(verse, showBracketIast);
  return {
    siddham: eff.siddhamText.trim(),
    devanagari: eff.devanagariText.trim(),
    iast: eff.iastText.trim(),
    modernPhoneticZh: eff.modernPhoneticZh.trim(),
    classicalZh:
      eff.classicalTranslitOrigin !== 'derived-reference'
        ? eff.classicalTranslitZh.trim()
        : '',
    meaningZh: (verse.meaningZh || '').trim(),
    ...(rawTibDip
      ? {
          tibetan: rawTibDip,
          tibetanPhoneticLatin: (verse.tibetanPhoneticLatin || '').trim(),
          tibetanWylie: (verse.tibetanWylie || '').trim(),
        }
      : {}),
  };
}

