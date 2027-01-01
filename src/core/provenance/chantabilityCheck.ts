/**
 * src/core/provenance/chantabilityCheck.ts
 *
 * Zero-dependency Sanskrit provenance & chantability predicates used on the
 * ultra-fast Discovery Home boot path without pulling `transliterator.ts` /
 * `phoneticMapperCore.ts` (`core-sanskrit` chunk) onto First Paint.
 */

import type {
  DharaniEntry,
  DharaniVerse,
  FieldOrigin,
  VerseTrackableField,
} from '../../types/kosaTypes';

const PLACEHOLDER_MEANING_RE =
  /^(?:暂无|待补|待补充|无|略|未译|—|-|N\/A|TBD|\(no translation\))$/i;

export function hasOwnConcreteValue(obj: object, prop: string): boolean {
  const desc = Object.getOwnPropertyDescriptor(obj, prop);
  if (!desc || !('value' in desc)) return false;
  const val = desc.value;
  if (typeof val === 'string') return val.trim().length > 0;
  if (Array.isArray(val)) return val.length > 0;
  return Boolean(val);
}

function isLightPlaceholderMeaning(text: string | undefined | null): boolean {
  const t = (text || '').trim();
  if (!t) return true;
  if (PLACEHOLDER_MEANING_RE.test(t)) return true;
  return t.startsWith('【待补充') || t.startsWith('【暂无');
}

export function resolveVerseFieldOriginLight(
  verse: DharaniVerse,
  field: VerseTrackableField
): FieldOrigin {
  const explicit = verse.fieldSources?.[field];
  if (explicit) {
    if (field === 'meaningZh' && isLightPlaceholderMeaning(verse.meaningZh)) {
      return 'derived-reference';
    }
    if (field === 'meaningEn' && isLightPlaceholderMeaning(verse.meaningEn)) {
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
      return 'derived-reference';
    case 'classicalTranslitZh':
      return hasOwnConcreteValue(verse, 'classicalTranslitZh') &&
        !String(verse.classicalTranslitZh).startsWith('【GRETIL')
        ? 'db-original'
        : 'derived-reference';
    case 'meaningZh':
      return hasOwnConcreteValue(verse, 'meaningZh') &&
        !isLightPlaceholderMeaning(verse.meaningZh)
        ? 'db-original'
        : 'derived-reference';
    case 'meaningEn':
      return hasOwnConcreteValue(verse, 'meaningEn') &&
        !isLightPlaceholderMeaning(verse.meaningEn)
        ? 'db-original'
        : 'derived-reference';
    case 'words':
      return hasOwnConcreteValue(verse, 'words') ? 'db-original' : 'derived-reference';
  }
}

export function hasVerseCompleteOriginalSanskrit(verse: DharaniVerse): boolean {
  if (!verse.iast || !verse.iast.trim()) {
    return false;
  }
  const iastOrigin = resolveVerseFieldOriginLight(verse, 'iast');
  const siddhamOrigin = resolveVerseFieldOriginLight(verse, 'siddham');
  const devanagariOrigin = resolveVerseFieldOriginLight(verse, 'devanagari');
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
  if (verse.id.includes('F28n1072') || verse.id.includes('pF28p0245a0401')) return false;
  return verse.id.startsWith('db1-fangshan-') && Boolean(verse.iast && verse.iast.trim().length > 0);
}

export function canChantDharaniEntry(entry: DharaniEntry): boolean {
  return hasEntryCompleteOriginalSanskrit(entry) || isFangshanReconstructedChantableEntry(entry);
}

export function isClassicalChineseOnlyVerseLight(verse: DharaniVerse): boolean {
  if (resolveVerseFieldOriginLight(verse, 'classicalTranslitZh') !== 'db-original') {
    return false;
  }
  if (verse.diplomaticOriginal && verse.diplomaticOriginal.trim().length > 0) {
    return false;
  }
  return !hasVerseCompleteOriginalSanskrit(verse);
}

export function isClassicalChineseOnlyEntryLight(entry: DharaniEntry): boolean {
  if (entry.verses.length === 0) return false;
  if (hasEntryCompleteOriginalSanskrit(entry)) return false;
  return entry.verses.some(
    (v) =>
      resolveVerseFieldOriginLight(v, 'classicalTranslitZh') === 'db-original' &&
      !(v.diplomaticOriginal && v.diplomaticOriginal.trim().length > 0)
  );
}

/**
 * True when a verse is strictly Classical Chinese in its original witness (no authentic
 * original Sanskrit/Siddhaṃ/Devanāgarī and NOT an authorized Fangshan stone-reconstructed
 * entry). Derived/reconstructed Siddhaṃ, IAST, Devanāgarī, and Sanskrit Mandarin phonetics
 * MUST NOT be displayed or chanted on these verses.
 */
export function isStrictClassicalChineseOnlyVerse(verse: DharaniVerse): boolean {
  return isClassicalChineseOnlyVerseLight(verse) && !isFangshanReconstructedChantableVerse(verse);
}

/**
 * True when an entry is strictly Classical Chinese in its original witness (e.g. DB2 Taishō
 * ancient Chinese transliterations, CBETA Chinese sutras, Koryo woodblocks, Kanripo/Dunhuang
 * Chinese texts) — excluding authorized DB1 Fangshan stone-carved entries.
 */
export function isStrictClassicalChineseOnlyEntry(entry: DharaniEntry): boolean {
  return isClassicalChineseOnlyEntryLight(entry) && !isFangshanReconstructedChantableEntry(entry);
}

/**
 * Hydration-invariant stub check for unhydrated zero-verse entries whose original edition
 * is strictly Classical Chinese without authentic original Siddhaṃ/Sanskrit.
 */
export function isStrictClassicalChineseOnlyStub(entry: DharaniEntry): boolean {
  if (entry.verses.length > 0) return false;
  if (entry.id === 'db2-taisho-T10n0293_arapacana_42') return false;
  if (entry.id.startsWith('db2-taisho-')) return true;
  if (entry.id.includes('F28n1072') || entry.id.includes('pF28p0245a0401')) return true;
  if (entry.id.startsWith('cat5-db13-') || entry.id.startsWith('db11-dunhuang-')) return true;
  return false;
}

