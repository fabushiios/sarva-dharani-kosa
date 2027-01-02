/**
 * src/data/lazyVerseProto.ts
 *
 * Ultra-lightweight (~2.5 KB) shared prototype & fieldSources interner for
 * lazy on-demand verse phonetics & word-gloss hydration.
 *
 * Decoupled from `firstScreenCorpusData.ts` (474 KB) so `cloudCorpusService.ts`
 * can hydrate streamed cloud shards without bundling 474 KB of static first-screen data!
 */

import type { DharaniEntry, DharaniVerse, VerseFieldSources } from '../types/kosaTypes';
import { generateVerseChinesePhonetics } from '../core/sanskrit/phoneticMapperCore';
import { getLazyWordGlossProvider } from './lazyWordGlossRegistry';

interface LazyVerseMemo {
  phonetics?: { classicalTranslitZh: string; modernPhoneticZh: string };
  words?: DharaniVerse['words'];
}

const LAZY_VERSE_CACHE = new WeakMap<DharaniVerse, LazyVerseMemo>();
const FIELD_SOURCES_INTERN_POOL = new Map<string, Readonly<VerseFieldSources>>();

function fieldSourcesKey(fsObj: VerseFieldSources): string {
  return (
    (fsObj.siddham || '') +
    '|' +
    (fsObj.devanagari || '') +
    '|' +
    (fsObj.iast || '') +
    '|' +
    (fsObj.modernPhoneticZh || '') +
    '|' +
    (fsObj.classicalTranslitZh || '') +
    '|' +
    (fsObj.ipa || '') +
    '|' +
    (fsObj.prosody || '') +
    '|' +
    (fsObj.meaningZh || '') +
    '|' +
    (fsObj.meaningEn || '') +
    '|' +
    (fsObj.words || '')
  );
}

export function internFieldSources(
  fsObj: DharaniVerse['fieldSources']
): DharaniVerse['fieldSources'] {
  if (!fsObj) return fsObj;
  const key = fieldSourcesKey(fsObj);
  let cached = FIELD_SOURCES_INTERN_POOL.get(key);
  if (!cached) {
    cached = Object.freeze(fsObj);
    FIELD_SOURCES_INTERN_POOL.set(key, cached);
  }
  return cached;
}

function getLazyVerseMemo(v: DharaniVerse): LazyVerseMemo {
  let memo = LAZY_VERSE_CACHE.get(v);
  if (!memo) {
    memo = {};
    LAZY_VERSE_CACHE.set(v, memo);
  }
  return memo;
}

const LAZY_VERSE_PROTO: object = {};
Object.defineProperties(LAZY_VERSE_PROTO, {
  classicalTranslitZh: {
    enumerable: false,
    configurable: true,
    get() {
      return '';
    },
  },
  modernPhoneticZh: {
    enumerable: false,
    configurable: true,
    get(this: DharaniVerse) {
      if (!this.iast || !this.iast.trim()) return '';
      const memo = getLazyVerseMemo(this);
      if (!memo.phonetics) {
        memo.phonetics = generateVerseChinesePhonetics(this.iast);
      }
      return memo.phonetics.modernPhoneticZh;
    },
  },
  words: {
    enumerable: false,
    configurable: true,
    get(this: DharaniVerse) {
      if (!this.iast || !this.iast.trim()) return [];
      const memo = getLazyVerseMemo(this);
      if (!memo.words) {
        const provider = getLazyWordGlossProvider();
        if (!provider) return [];
        memo.words = provider(this.iast);
      }
      return memo.words;
    },
  },
});

const hasOwn = Object.prototype.hasOwnProperty;

export function attachLazyWordsToVerse(v: DharaniVerse): DharaniVerse {
  if (v.fieldSources) {
    v.fieldSources = internFieldSources(v.fieldSources);
  }

  if (hasOwn.call(v, 'words')) {
    const w = (v as Partial<DharaniVerse>).words;
    if (!Array.isArray(w) || w.length === 0) {
      delete (v as Partial<DharaniVerse>).words;
    }
  }

  if (hasOwn.call(v, 'classicalTranslitZh') && !v.classicalTranslitZh) {
    delete (v as Partial<DharaniVerse>).classicalTranslitZh;
  }

  if (hasOwn.call(v, 'modernPhoneticZh') && !v.modernPhoneticZh) {
    delete (v as Partial<DharaniVerse>).modernPhoneticZh;
  }

  if (Object.getPrototypeOf(v) !== LAZY_VERSE_PROTO) {
    Object.setPrototypeOf(v, LAZY_VERSE_PROTO);
  }
  return v;
}

export function attachLazyWordsToEntries(entries: DharaniEntry[]): DharaniEntry[] {
  for (let i = 0; i < entries.length; i++) {
    const verses = entries[i].verses;
    if (!Array.isArray(verses)) continue;
    for (let j = 0; j < verses.length; j++) {
      attachLazyWordsToVerse(verses[j]);
    }
  }
  return entries;
}
