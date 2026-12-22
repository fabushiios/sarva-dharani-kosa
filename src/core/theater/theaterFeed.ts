import type { DharaniVerse } from '../../types/kosaTypes';
import {
  resolveLightVerseDisplayFields,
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
