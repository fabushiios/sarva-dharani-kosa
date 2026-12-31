import type { DharaniVerse } from '../../types/kosaTypes';
import {
  isStrictClassicalChineseOnlyVerse,
  resolveLightVerseDisplayFields,
  resolveVerseFieldOrigin,
} from '../provenance/fieldProvenanceCore';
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
}

export function resolveTheaterVerseDisplay(
  verse: DharaniVerse,
  showBracketIast = false
): TheaterVerseDisplay {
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
  };
}

