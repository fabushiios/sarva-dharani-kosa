/**
 * src/core/provenance/fieldProvenanceCore.ts
 *
 * Lightweight zero-lexicon provenance checks & verse display resolution used by
 * Theater Discovery Home, Fullscreen Theater, and SEO metadata without pulling
 * the 577 KB Sanskrit lexicon dictionary onto the initial critical path.
 */

import type {
  DharaniEntry,
  DharaniVerse,
  FieldOrigin,
  VerseTrackableField,
} from '../../types/kosaTypes';
import {
  iastToDevanagari,
  iastToSiddham,
} from '../sanskrit/transliterator';
import {
  formatModernPhoneticWithIastOption,
  generateVerseChinesePhonetics,
} from '../sanskrit/phoneticMapperCore';
import { isProvenancePlaceholderMeaning } from '../sanskrit/lexiconHelpers';

export type EntryFieldOriginState = 'db-original' | 'derived-reference' | 'mixed';

export const TRACKABLE_FIELD_LABELS_ZH: Record<VerseTrackableField, string> = {
  siddham: '悉昙梵字',
  devanagari: '天城梵文',
  iast: '梵文 IAST',
  modernPhoneticZh: '梵音拼读',
  classicalTranslitZh: '古汉语音译',
  ipa: '国际音标 IPA',
  prosody: '轻重音律跟读卡',
  meaningZh: '汉文意译',
  meaningEn: '英文意译',
  words: '逐词词根解析',
};

export function hasOwnConcreteValue(obj: object, prop: string): boolean {
  const desc = Object.getOwnPropertyDescriptor(obj, prop);
  if (!desc || !('value' in desc)) return false;
  const val = desc.value;
  if (typeof val === 'string') return val.trim().length > 0;
  if (Array.isArray(val)) return val.length > 0;
  return Boolean(val);
}

/**
 * Determines whether a specific field on a `DharaniVerse` comes originally from the
 * underlying database (`'db-original'`) or was algorithmically processed/derived (`'derived-reference'`).
 */
export function resolveVerseFieldOrigin(
  verse: DharaniVerse,
  field: VerseTrackableField
): FieldOrigin {
  const explicit = verse.fieldSources?.[field];
  if (explicit) {
    // Guard against placeholder meaning strings even if mislabeled
    if (field === 'meaningZh' && isProvenancePlaceholderMeaning(verse.meaningZh)) {
      return 'derived-reference';
    }
    if (field === 'meaningEn' && isProvenancePlaceholderMeaning(verse.meaningEn)) {
      return 'derived-reference';
    }
    return explicit;
  }

  switch (field) {
    case 'siddham':
      return verse.siddhamOriginal && verse.siddhamOriginal.trim().length > 0
        ? 'db-original'
        : 'derived-reference';
    case 'devanagari':
      return verse.devanagariOriginal && verse.devanagariOriginal.trim().length > 0
        ? 'db-original'
        : 'derived-reference';
    case 'ipa':
    case 'prosody':
      return 'derived-reference';
    case 'iast':
      return verse.iast && verse.iast.trim().length > 0 ? 'db-original' : 'derived-reference';
    case 'modernPhoneticZh':
      // Modern Mandarin homophone guides are derived phonetic aids unless explicitly tagged 'db-original'
      return 'derived-reference';
    case 'classicalTranslitZh':
      return hasOwnConcreteValue(verse, 'classicalTranslitZh') &&
        !String(verse.classicalTranslitZh).startsWith('【GRETIL')
        ? 'db-original'
        : 'derived-reference';
    case 'meaningZh':
      return hasOwnConcreteValue(verse, 'meaningZh') &&
        !isProvenancePlaceholderMeaning(verse.meaningZh)
        ? 'db-original'
        : 'derived-reference';
    case 'meaningEn':
      return hasOwnConcreteValue(verse, 'meaningEn') &&
        !isProvenancePlaceholderMeaning(verse.meaningEn)
        ? 'db-original'
        : 'derived-reference';
    case 'words':
      return hasOwnConcreteValue(verse, 'words') ? 'db-original' : 'derived-reference';
  }
}

export interface LightVerseDisplayFields {
  siddhamText: string;
  siddhamOrigin: FieldOrigin;
  devanagariText: string;
  devanagariOrigin: FieldOrigin;
  iastText: string;
  iastOrigin: FieldOrigin;
  modernPhoneticZh: string;
  modernPhoneticOrigin: FieldOrigin;
  classicalTranslitZh: string;
  classicalTranslitOrigin: FieldOrigin;
}

/**
 * Resolves script & phonetic display fields for Theater live display without invoking
 * IPA generation or the full 37,062-stem Sanskrit semantic lexicon.
 */
export function resolveLightVerseDisplayFields(
  verse: DharaniVerse,
  showPhoneticIastBracket: boolean
): LightVerseDisplayFields {
  const rawSiddhamOrigin = resolveVerseFieldOrigin(verse, 'siddham');
  const hasSiddhamOrig = Boolean(verse.siddhamOriginal?.trim());
  const siddhamText =
    (rawSiddhamOrigin === 'db-original' || rawSiddhamOrigin === 'mixed') && hasSiddhamOrig
      ? verse.siddhamOriginal!.trim()
      : iastToSiddham(verse.iast);
  const siddhamOrigin: FieldOrigin =
    rawSiddhamOrigin === 'db-original' && !hasSiddhamOrig ? 'derived-reference' : rawSiddhamOrigin;

  const rawDevanagariOrigin = resolveVerseFieldOrigin(verse, 'devanagari');
  const hasDevanagariOrig = Boolean(verse.devanagariOriginal?.trim());
  const devanagariText =
    (rawDevanagariOrigin === 'db-original' || rawDevanagariOrigin === 'mixed') && hasDevanagariOrig
      ? verse.devanagariOriginal!.trim()
      : iastToDevanagari(verse.iast);
  const devanagariOrigin: FieldOrigin =
    rawDevanagariOrigin === 'db-original' && !hasDevanagariOrig
      ? 'derived-reference'
      : rawDevanagariOrigin;

  const iastOrigin = resolveVerseFieldOrigin(verse, 'iast');
  const iastText = verse.iast;

  const rawModernOrigin = resolveVerseFieldOrigin(verse, 'modernPhoneticZh');
  const rawClassicalOrigin = resolveVerseFieldOrigin(verse, 'classicalTranslitZh');

  const hasConcreteModern =
    hasOwnConcreteValue(verse, 'modernPhoneticZh') && Boolean(verse.modernPhoneticZh?.trim());
  const hasConcreteClassical =
    hasOwnConcreteValue(verse, 'classicalTranslitZh') &&
    Boolean(verse.classicalTranslitZh?.trim()) &&
    !verse.classicalTranslitZh.startsWith('【GRETIL');
  const hasOriginalClassical =
    (rawClassicalOrigin === 'db-original' || rawClassicalOrigin === 'mixed') &&
    hasConcreteClassical;

  const needAutoModern = !hasConcreteModern;
  const autoPhonetics = needAutoModern
    ? generateVerseChinesePhonetics(verse.iast, showPhoneticIastBracket)
    : null;

  const modernPhoneticZh = hasConcreteModern
    ? formatModernPhoneticWithIastOption(
        verse.modernPhoneticZh,
        verse.iast,
        showPhoneticIastBracket
      )
    : autoPhonetics!.modernPhoneticZh;

  const classicalTranslitZh = hasOriginalClassical ? verse.classicalTranslitZh : '';

  const modernPhoneticOrigin: FieldOrigin =
    rawModernOrigin === 'db-original' && !hasConcreteModern ? 'derived-reference' : rawModernOrigin;
  const classicalTranslitOrigin: FieldOrigin = hasOriginalClassical
    ? rawClassicalOrigin
    : 'derived-reference';

  return {
    siddhamText,
    siddhamOrigin,
    devanagariText,
    devanagariOrigin,
    iastText,
    iastOrigin,
    modernPhoneticZh,
    modernPhoneticOrigin,
    classicalTranslitZh,
    classicalTranslitOrigin,
  };
}

/**
 * True ONLY when a verse possesses a complete, authentic Sanskrit/Siddhaṃ/Devanāgarī witness
 * (either explicitly `'db-original'` in its source database, or a hand-curated scholarly Sanskrit mantra).
 * Strictly returns `false` on `'mixed'` or `'derived-reference'` verses in DB1/DB2/Canon/Taishō
 * where CBETA only recorded classical Chinese (even with 1-2 isolated `<cb:tt>` glyph notes).
 */
export function hasVerseCompleteOriginalSanskrit(verse: DharaniVerse): boolean {
  if (!verse.iast || !verse.iast.trim()) {
    return false;
  }
  const iastOrigin = resolveVerseFieldOrigin(verse, 'iast');
  const siddhamOrigin = resolveVerseFieldOrigin(verse, 'siddham');
  const devanagariOrigin = resolveVerseFieldOrigin(verse, 'devanagari');
  if (
    iastOrigin === 'db-original' ||
    siddhamOrigin === 'db-original' ||
    devanagariOrigin === 'db-original'
  ) {
    return true;
  }
  if (!/^(?:db\d+-|canon-|taisho-live-)/.test(verse.id)) {
    return true;
  }
  return false;
}

export function hasEntryCompleteOriginalSanskrit(entry: DharaniEntry): boolean {
  return entry.verses.length > 0 && entry.verses.every(hasVerseCompleteOriginalSanskrit);
}

/**
 * True when the underlying database carries authentic stone/manuscript Siddhaṃ (`siddham === 'db-original'`)
 * while Latin IAST (`'derived-reference'`) comes from the CBETA XML `<charDecl>` `#SD-*` Romanization table
 * rather than Latin letters physically carved in the original witness.
 */
export function isCbetaSiddhamRomanizedIast(
  siddhamOrigin: EntryFieldOriginState,
  iastOrigin: EntryFieldOriginState
): boolean {
  return siddhamOrigin === 'db-original' && iastOrigin === 'derived-reference';
}

export function isClassicalChineseOnlyVerse(verse: DharaniVerse): boolean {
  if (resolveVerseFieldOrigin(verse, 'classicalTranslitZh') !== 'db-original') {
    return false;
  }
  if (verse.diplomaticOriginal && verse.diplomaticOriginal.trim().length > 0) {
    return false;
  }
  return !hasVerseCompleteOriginalSanskrit(verse);
}

export function isClassicalChineseOnlyEntry(entry: DharaniEntry): boolean {
  if (entry.verses.length === 0) return false;
  if (hasEntryCompleteOriginalSanskrit(entry)) return false;
  return entry.verses.some(
    (v) =>
      resolveVerseFieldOrigin(v, 'classicalTranslitZh') === 'db-original' &&
      !(v.diplomaticOriginal && v.diplomaticOriginal.trim().length > 0)
  );
}

/**
 * True for DB1 Fangshan Stone Canon (`db1_fangshan`) dhāraṇī entries (excluding prose preface F28n1072)
 * that lack 100% stone-carved `<cb:tt>` on every syllable yet carry Lin Guangming 6-step reconstructed
 * Sanskrit (anchored on F28n1071's 8,297 stone `<cb:tt>` glyphs + 44,000-entry Sanskrit lexicon).
 * Enables full dual-color reading (`● 原典实刻` vs `◇ 林氏法拟构参考`), 48kHz full chanting,
 * and 1-click toggle to strict original-only (`hideDerivedReference`).
 *
 * Strictly FALSE for Chinese CBETA sutras (`canon-scripture-*`) and unannotated non-Fangshan Chinese texts.
 */
export function isFangshanReconstructedChantableEntry(entry: DharaniEntry): boolean {
  if (!entry || !entry.verses || entry.verses.length === 0) return false;
  if (entry.id.startsWith('canon-scripture-')) return false;
  if (hasEntryCompleteOriginalSanskrit(entry)) return false;
  if (
    entry.provenance?.cbetaId === 'F28n1072' ||
    entry.id.includes('F28n1072') ||
    entry.id.includes('pF28p0245a0401')
  ) {
    return false;
  }
  return (
    entry.provenance?.databaseId === 'db1_fangshan' &&
    entry.id.startsWith('db1-fangshan-') &&
    entry.verses.every((v) => Boolean(v.iast && v.iast.trim().length > 0))
  );
}

export function isFangshanReconstructedChantableVerse(verse: DharaniVerse): boolean {
  if (hasVerseCompleteOriginalSanskrit(verse)) return false;
  const id = verse.id || '';
  if (id.includes('F28n1072') || id.includes('pF28p0245a0401')) return false;
  return id.startsWith('db1-fangshan-') && Boolean(verse.iast && verse.iast.trim().length > 0);
}

export function canChantDharaniEntry(entry: DharaniEntry): boolean {
  return (
    hasEntryCompleteOriginalSanskrit(entry) ||
    isFangshanReconstructedChantableEntry(entry) ||
    Boolean(entry.verses?.some((v) => Boolean(v.tibetanTtsIast && v.tibetanTtsIast.trim().length > 0)))
  );
}

export function isStrictClassicalChineseOnlyVerse(verse: DharaniVerse): boolean {
  return isClassicalChineseOnlyVerse(verse) && !isFangshanReconstructedChantableVerse(verse);
}

export function isStrictClassicalChineseOnlyEntry(entry: DharaniEntry): boolean {
  return isClassicalChineseOnlyEntry(entry) && !isFangshanReconstructedChantableEntry(entry);
}

export function isStrictClassicalChineseOnlyStub(entry: DharaniEntry): boolean {
  if (entry.verses.length > 0) return false;
  if (entry.id === 'db2-taisho-T10n0293_arapacana_42') return false;
  if (entry.id.startsWith('db2-taisho-')) return true;
  if (entry.id.includes('F28n1072') || entry.id.includes('pF28p0245a0401')) return true;
  if (entry.id.startsWith('cat5-db13-') || entry.id.startsWith('db11-dunhuang-')) return true;
  return false;
}

export interface EntryScriptLayerPresence {
  siddham: boolean;
  phonetic: boolean;
  iast: boolean;
  classical: boolean;
  devanagari: boolean;
  meaning: boolean;
  tibetan?: boolean;
}

/**
 * Fast, short-circuiting check of which script layers actually possess non-empty content
 * across an entry's verses. Used to omit non-existent layer toggles (e.g. `古汉` on
 * Sanskrit-only mantras, or `悉昙`/`IAST`/`天城`/`拼读` on pure Classical Chinese mantras).
 */
export function resolveEntryScriptLayerPresence(
  verses: readonly DharaniVerse[],
  opts?: { includeLexiconMeaningFallback?: boolean }
): EntryScriptLayerPresence {
  const includeLexiconMeaningFallback = Boolean(opts?.includeLexiconMeaningFallback);
  const presence: EntryScriptLayerPresence = {
    siddham: false,
    phonetic: false,
    iast: false,
    classical: false,
    devanagari: false,
    meaning: false,
  };

  for (let i = 0; i < verses.length; i++) {
    const v = verses[i];
    if (!v) continue;

    if (
      presence.siddham &&
      presence.tibetan &&
      presence.phonetic &&
      presence.iast &&
      presence.classical &&
      presence.devanagari &&
      presence.meaning
    ) {
      break;
    }

    const hasTibDip = Boolean(v.diplomaticOriginal && /[\u0F00-\u0FFF]/.test(v.diplomaticOriginal));
    if (hasTibDip) {
      presence.tibetan = true;
    }

    const isPureTibetan = !(v.iast && v.iast.trim()) && hasTibDip;
    if (isPureTibetan) {
      presence.tibetan = true;
      if (v.tibetanTtsIast && v.tibetanTtsIast.trim().length > 0) {
        presence.siddham = true; // optional derived Siddhaṃ transliteration toggle
      }
      if (v.tibetanPhoneticLatin && v.tibetanPhoneticLatin.trim().length > 0) {
        presence.iast = true; // top romanization ruby toggle (labeled '罗马音')
      }
      if (v.modernPhoneticZh && v.modernPhoneticZh.trim().length > 0) {
        presence.phonetic = true; // bottom Chinese phonetic guide (labeled '拼读')
      }
      if (v.tibetanWylie && v.tibetanWylie.trim().length > 0) {
        presence.devanagari = true; // optional EWTS Wylie toggle (labeled '威利')
      }
      if (v.meaningZh && v.meaningZh.trim().length > 0) {
        presence.meaning = true;
      }
      continue;
    }

    const strictChineseOnly = isStrictClassicalChineseOnlyVerse(v);

    if (!presence.classical) {
      const rawClassicalOrigin = resolveVerseFieldOrigin(v, 'classicalTranslitZh');
      const hasConcreteClassical =
        hasOwnConcreteValue(v, 'classicalTranslitZh') &&
        Boolean(v.classicalTranslitZh?.trim()) &&
        !v.classicalTranslitZh.startsWith('【GRETIL');
      if (
        (rawClassicalOrigin === 'db-original' || rawClassicalOrigin === 'mixed') &&
        hasConcreteClassical
      ) {
        presence.classical = true;
      }
    }

    if (strictChineseOnly) {
      // Strict provenance (Option B): when the original witness carries ONLY Classical Chinese
      // without original Sanskrit/Siddhaṃ, never surface derived Siddhaṃ/IAST/Devanāgarī/phonetics.
      // Preserve authentic carved mixed Siddhaṃ ONLY when explicitly present (`siddhamOriginal`).
      if (!presence.siddham) {
        const rawSiddhamOrigin = resolveVerseFieldOrigin(v, 'siddham');
        if (
          (rawSiddhamOrigin === 'db-original' || rawSiddhamOrigin === 'mixed') &&
          Boolean(v.siddhamOriginal?.trim())
        ) {
          presence.siddham = true;
        }
      }
      if (!presence.meaning && resolveVerseFieldOrigin(v, 'meaningZh') === 'db-original') {
        if ((v.meaningZh || '').trim().length > 0) {
          presence.meaning = true;
        }
      }
      continue;
    }

    const iastTrimmed = (v.iast || '').trim();
    if (!presence.iast && iastTrimmed.length > 0) {
      presence.iast = true;
    }

    if (!presence.meaning) {
      if ((v.meaningZh || '').trim().length > 0 || (includeLexiconMeaningFallback && iastTrimmed.length > 0)) {
        presence.meaning = true;
      }
    }

    if (!presence.siddham) {
      const rawSiddhamOrigin = resolveVerseFieldOrigin(v, 'siddham');
      const hasOrig =
        (rawSiddhamOrigin === 'db-original' || rawSiddhamOrigin === 'mixed') &&
        Boolean(v.siddhamOriginal?.trim());
      if (hasOrig || (iastTrimmed.length > 0 && iastToSiddham(iastTrimmed).trim().length > 0)) {
        presence.siddham = true;
      }
    }

    if (!presence.devanagari) {
      const rawDevanagariOrigin = resolveVerseFieldOrigin(v, 'devanagari');
      const hasOrig =
        (rawDevanagariOrigin === 'db-original' || rawDevanagariOrigin === 'mixed') &&
        Boolean(v.devanagariOriginal?.trim());
      if (hasOrig || (iastTrimmed.length > 0 && iastToDevanagari(iastTrimmed).trim().length > 0)) {
        presence.devanagari = true;
      }
    }

    if (!presence.phonetic) {
      const hasConcreteModern =
        hasOwnConcreteValue(v, 'modernPhoneticZh') && Boolean(v.modernPhoneticZh?.trim());
      if (
        hasConcreteModern ||
        (iastTrimmed.length > 0 &&
          generateVerseChinesePhonetics(iastTrimmed, false).modernPhoneticZh.trim().length > 0)
      ) {
        presence.phonetic = true;
      }
    }
  }

  return presence;
}

