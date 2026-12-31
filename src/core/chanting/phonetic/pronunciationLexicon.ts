/**
 * src/core/chanting/phonetic/pronunciationLexicon.ts
 *
 * Compiles every chantable syllable (whatever column the practitioner reads — Sanskrit IAST,
 * 拼读 modern phonetic Chinese, or 古汉 classical transliteration) into a small set of
 * pronunciation VARIANTS expressed in the unified phone layer (`phoneInventory.ts`).
 *
 * Each variant is a plain phone sequence with an entry cost (in nats). Optional elements
 * (codas, anusvāra ṃ, visarga ḥ, Mandarin final nasals/medials, ₍subscript₎ consonants) and
 * accepted accent alternatives are expanded into separate variants so that the decoder graph
 * stays a simple set of linear CTC chains.
 */

import { PhoneClass, TOKEN_TRACK_PHONE, TrackPhone, isTrackVowel, tokenId } from './phoneInventory';

export type PronSource = 'iast' | 'phonetic' | 'classical';

export interface PhoneSpec {
  /** Coarse tracking class (0..16, legacy/backward-compatible) */
  cls: number;
  /** Fine articulatory tracking class (0..36, preserves voicing/retroflex/r-l/sibilants) */
  track: number;
  /** Human-readable label: IAST phoneme (`kh`, `ā`, `ṭ`) or pinyin part (`zh`, `ang`) */
  label: string;
  /** Accepted fine ZIPA token ids for this phone (scoring) */
  fine: number[];
  /** Sanskrit diagnostic flags */
  aspirated?: boolean;
  long?: boolean;
  retroflex?: boolean;
  voiced?: boolean;
}

export interface PronVariant {
  phones: PhoneSpec[];
  /** Entry cost in nats (0 = canonical) */
  cost: number;
  source: PronSource;
  /** Display text of the reading, e.g. `tāṃ` or `dang` */
  text: string;
  /** Other column readings with the identical coarse-class signature (merged into this chain) */
  equivalents?: PronVariant[];
}

export interface SyllablePronunciation {
  variants: PronVariant[];
  /** Per-source fine-articulatory variants (preserves Sanskrit vs 拼读 vs 古汉 contrasts cleanly) */
  variantsBySource?: Record<PronSource, PronVariant[]>;
}

/** Minimal shape of a chanting syllable target needed by the lexicon (subset of ChantingSyllableTarget). */
export interface LexiconSyllableInput {
  iastRaw: string;
  modernCoreChars: string[];
  modernSubChars: string[];
  classicalChars: string[];
  /** Raw 拼读 text with ₍sub₎ markers, preserving order (preferred over core/sub arrays) */
  modernRaw?: string;
  /** Optional context-disambiguated Buddhist G2P toneless pinyins parallel to classicalChars */
  classicalPinyins?: string[];
  /** Optional trailing IAST coda phoneme(s) from the previous syllable (supports akṣara display like pa + ñca / ska + ndhās) */
  prevIastCoda?: string;
}

export type PinyinLookup = (ch: string) => string[];

/** Strictness knobs. Looser lexicons follow sloppy chanting better but also match unrelated speech. */
export interface LexiconOptions {
  /** Multiplier on every non-canonical variant cost */
  costScale: number;
  /** Mandarin readings considered per polyphonic character */
  maxPinyinAlts: number;
  /** Extra cost per rank of a less common Mandarin reading */
  pinyinRankCost: number;
  /** Maximum distinct variants per syllable (all columns) */
  maxVariants: number;
  /**
   * True ONLY for non-initial syllables (`idx > 0`) inside a multi-syllable line (`line.length >= 2`),
   * allowing phrase-final/phrase-internal nasalized `oṃ` / `唵` (`tad ya thā oṃ` -> `[oː/uː/a]`)
   * without ever weakening standalone 1-syllable `oṃ` lines.
   */
  allowNonInitialZeroOnsetNasalDrop?: boolean;
  /** True on multi-syllable lines (`line.length >= 2`) so `嗡 (weng)` assimilates before `玛 (ma)` while 1-syl `oṃ/嗡` stays strict */
  allowMultiSylMedialNasalDrop?: boolean;
}

export const DEFAULT_LEXICON_OPTIONS: LexiconOptions = {
  costScale: 1,
  maxPinyinAlts: 3,
  pinyinRankCost: 0.45,
  maxVariants: 36,
  allowNonInitialZeroOnsetNasalDrop: false,
  allowMultiSylMedialNasalDrop: false,
};

const MAX_VARIANTS_PER_SOURCE = 36;

// ---------------------------------------------------------------------------------------------
// Slot expansion helpers
// ---------------------------------------------------------------------------------------------

/** One position in a pronunciation: a list of alternative phone sequences with costs. */
interface Slot {
  alts: { seq: PhoneSpec[]; cost: number }[];
}

function expandSlots(slots: Slot[], limit: number): { phones: PhoneSpec[]; cost: number }[] {
  let acc: { phones: PhoneSpec[]; cost: number }[] = [{ phones: [], cost: 0 }];
  for (const slot of slots) {
    const next: { phones: PhoneSpec[]; cost: number }[] = [];
    for (const a of acc) {
      for (const alt of slot.alts) {
        next.push({ phones: a.phones.concat(alt.seq), cost: a.cost + alt.cost });
      }
    }
    next.sort((x, y) => x.cost - y.cost);
    acc = next.slice(0, Math.max(limit * 4, 36));
  }
  return acc;
}

/** Merges adjacent phones of identical coarse class (CTC would need a blank between them). */
function mergeAdjacentSameClass(phones: PhoneSpec[]): PhoneSpec[] {
  const out: PhoneSpec[] = [];
  for (const p of phones) {
    const prev = out[out.length - 1];
    if (prev && prev.cls === p.cls) {
      out[out.length - 1] = {
        ...prev,
        label: prev.label + p.label,
        fine: Array.from(new Set([...prev.fine, ...p.fine])),
        aspirated: prev.aspirated || p.aspirated,
        long: prev.long || p.long,
        retroflex: prev.retroflex || p.retroflex,
      };
    } else {
      out.push(p);
    }
  }
  return out;
}

/**
 * Merges adjacent phones ONLY when their fine 37-class `TrackPhone` is identical.
 * Preserves distinct articulatory transitions that share a coarse PhoneClass — e.g.
 * `I + J_GLIDE` (`₍尼₎呀` = `n i j a`, `₍蒂₎央` = `t i j a ŋ`, `₍蒂₎尤` = `t i j o u`)
 * and `U + W` (`₍苏₎瓦` = `s u w a`, `₍图₎瓦` = `t u w a`) — while still collapsing
 * true duplicate track phones like `[M, A, A]` -> `[M, A]`.
 */
function mergeAdjacentSameTrack(phones: PhoneSpec[]): PhoneSpec[] {
  const out: PhoneSpec[] = [];
  for (const p of phones) {
    const prev = out[out.length - 1];
    if (prev && prev.track === p.track) {
      out[out.length - 1] = {
        ...prev,
        label: prev.label + p.label,
        fine: Array.from(new Set([...prev.fine, ...p.fine])),
        aspirated: prev.aspirated || p.aspirated,
        long: prev.long || p.long,
        retroflex: prev.retroflex || p.retroflex,
      };
    } else {
      out.push(p);
    }
  }
  return out;
}

const ids = (chars: string): number[] => Array.from(chars).map((c) => tokenId(c));

function deriveTrackPhone(cls: number, fineIds: number[]): number {
  for (let i = 0; i < fineIds.length; i++) {
    const tp = TOKEN_TRACK_PHONE[fineIds[i]];
    if (tp > 0) return tp;
  }
  switch (cls) {
    case PhoneClass.A: return TrackPhone.A;
    case PhoneClass.E: return TrackPhone.E;
    case PhoneClass.I: return TrackPhone.I;
    case PhoneClass.O: return TrackPhone.O;
    case PhoneClass.U: return TrackPhone.U;
    case PhoneClass.P: return TrackPhone.P;
    case PhoneClass.T: return TrackPhone.T;
    case PhoneClass.K: return TrackPhone.K;
    case PhoneClass.C: return TrackPhone.C;
    case PhoneClass.S: return TrackPhone.S;
    case PhoneClass.H: return TrackPhone.H;
    case PhoneClass.F: return TrackPhone.F;
    case PhoneClass.V: return TrackPhone.V;
    case PhoneClass.M: return TrackPhone.M;
    case PhoneClass.N: return TrackPhone.N;
    case PhoneClass.L: return TrackPhone.L;
    default: return TrackPhone.Blank;
  }
}

function ph(cls: number, label: string, fine: string, flags: Partial<PhoneSpec> = {}): PhoneSpec {
  const fineIds = ids(fine);
  return { cls, track: flags.track ?? deriveTrackPhone(cls, fineIds), label, fine: fineIds, ...flags };
}

const one = (...alts: [PhoneSpec[], number][]): Slot => ({
  alts: alts.map(([seq, cost]) => ({ seq, cost })),
});

// ---------------------------------------------------------------------------------------------
// Sanskrit (IAST)
// ---------------------------------------------------------------------------------------------

const IAST_MULTI = ['kh', 'gh', 'ch', 'jh', 'ṭh', 'ḍh', 'th', 'dh', 'ph', 'bh', 'ai', 'au'];
const IAST_VOWELS = new Set(['a', 'ā', 'i', 'ī', 'u', 'ū', 'ṛ', 'ṝ', 'ḷ', 'ḹ', 'e', 'ai', 'o', 'au']);
const CORONAL_STOPS = new Set(['t', 'th', 'd', 'dh', 'ṭ', 'ṭh', 'ḍ', 'ḍh']);

export function tokenizeIast(raw: string): string[] {
  const s = (raw || '')
    .normalize('NFC')
    .toLowerCase()
    .replace(/ṁ/g, 'ṃ')
    .replace(/[ẖḫ]/g, 'h')
    .replace(/[^a-zāīūṛṝḷḹṅñṭḍṇśṣṃḥ]/g, '');
  const out: string[] = [];
  let i = 0;
  while (i < s.length) {
    const two = s.slice(i, i + 2);
    if (IAST_MULTI.includes(two)) {
      out.push(two);
      i += 2;
    } else {
      out.push(s[i]);
      i += 1;
    }
  }
  return out;
}

const A = PhoneClass.A;
const E = PhoneClass.E;
const I = PhoneClass.I;
const O = PhoneClass.O;
const U = PhoneClass.U;

function sanskritPhoneSlot(p: string): Slot | null {
  switch (p) {
    // Vowels — short `a` is very often realized as schwa [ə] (class E)
    case 'a':
      return one([[ph(A, 'a', 'aɐʌə')], 0], [[ph(E, 'a', 'əɐ')], 0.1]);
    case 'ā':
      return one([[ph(A, 'ā', 'aɑ', { long: true })], 0]);
    case 'i':
      return one([[ph(I, 'i', 'iɪ')], 0]);
    case 'ī':
      return one([[ph(I, 'ī', 'i', { long: true })], 0]);
    case 'u':
      return one([[ph(U, 'u', 'uʊ')], 0], [[ph(O, 'u', 'oʊ')], 1.1]);
    case 'ū':
      return one([[ph(U, 'ū', 'u', { long: true })], 0]);
    case 'ṛ':
    case 'ṝ': {
      const long = p === 'ṝ';
      return one(
        [[ph(PhoneClass.L, p, 'rɾɹ', { retroflex: true }), ph(I, p, 'iɪ', { long })], 0],
        [[ph(PhoneClass.L, p, 'rɾɹ', { retroflex: true }), ph(U, p, 'uʊ', { long })], 0.3],
        [[ph(PhoneClass.L, p, 'rɾɹ', { retroflex: true, long })], 0.5],
        [[ph(I, p, 'iɪ', { long })], 1.2]
      );
    }
    case 'ḷ':
    case 'ḹ': {
      const long = p === 'ḹ';
      return one(
        [[ph(PhoneClass.L, p, 'l'), ph(I, p, 'iɪ', { long })], 0],
        [[ph(PhoneClass.L, p, 'l', { long })], 0.5]
      );
    }
    case 'e':
      return one([[ph(E, 'e', 'eɛ', { long: true })], 0], [[ph(I, 'e', 'eɪ')], 1.1]);
    case 'o':
      return one([[ph(O, 'o', 'oɔ', { long: true })], 0], [[ph(U, 'o', 'oʊ')], 0.45]);
    case 'ai':
      return one([[ph(A, 'ai', 'aɐ'), ph(I, 'ai', 'iɪ')], 0], [[ph(E, 'ai', 'ɛe')], 0.9]);
    case 'au':
      return one([[ph(A, 'au', 'aɐ'), ph(U, 'au', 'uʊ')], 0], [[ph(O, 'au', 'oɔ')], 0.9]);

    // Velars
    case 'k':
      return one([[ph(PhoneClass.K, 'k', 'k', { voiced: false })], 0]);
    case 'kh':
      return one(
        [[ph(PhoneClass.K, 'kh', 'k', { voiced: false, aspirated: true })], 0],
        [[ph(PhoneClass.H, 'kh', 'xχ', { aspirated: true })], 1.2]
      );
    case 'g':
      return one([[ph(PhoneClass.K, 'g', 'g', { voiced: true })], 0]);
    case 'gh':
      return one([[ph(PhoneClass.K, 'gh', 'g', { voiced: true, aspirated: true })], 0]);
    case 'ṅ':
      return one([[ph(PhoneClass.N, 'ṅ', 'ŋ')], 0]);

    // Palatals
    case 'c':
    case 'ch': {
      const asp = p === 'ch';
      return one(
        [[ph(PhoneClass.C, p, 'c', { voiced: false, aspirated: asp })], 0],
        [[ph(PhoneClass.T, p, 'tʈ', { voiced: false }), ph(PhoneClass.S, p, 'ʃɕʂ', { aspirated: asp })], 0],
        [[ph(PhoneClass.S, p, 'ʃɕʂ', { voiced: false, aspirated: asp })], 1.0]
      );
    }
    case 'j':
    case 'jh': {
      const asp = p === 'jh';
      return one(
        [[ph(PhoneClass.C, p, 'ɟ', { voiced: true, aspirated: asp })], 0],
        [[ph(PhoneClass.T, p, 'dɖ', { voiced: true }), ph(PhoneClass.S, p, 'ʒʑʐ', { aspirated: asp })], 0],
        [[ph(PhoneClass.S, p, 'ʒʑʐ', { voiced: true })], 1.0]
      );
    }
    case 'ñ':
      return one([[ph(PhoneClass.N, 'ñ', 'ɲn')], 0]);

    // Retroflexes
    case 'ṭ':
      return one([[ph(PhoneClass.T, 'ṭ', 'ʈ', { voiced: false, retroflex: true })], 0]);
    case 'ṭh':
      return one([[ph(PhoneClass.T, 'ṭh', 'ʈ', { voiced: false, retroflex: true, aspirated: true })], 0]);
    case 'ḍ':
      return one([[ph(PhoneClass.T, 'ḍ', 'ɖᶑ', { voiced: true, retroflex: true })], 0]);
    case 'ḍh':
      return one([[ph(PhoneClass.T, 'ḍh', 'ɖᶑ', { voiced: true, retroflex: true, aspirated: true })], 0]);
    case 'ṇ':
      return one([[ph(PhoneClass.N, 'ṇ', 'ɳ', { retroflex: true })], 0]);

    // Dentals
    case 't':
      return one([[ph(PhoneClass.T, 't', 't', { voiced: false })], 0]);
    case 'th':
      return one([[ph(PhoneClass.T, 'th', 't', { voiced: false, aspirated: true })], 0]);
    case 'd':
      return one([[ph(PhoneClass.T, 'd', 'd', { voiced: true })], 0]);
    case 'dh':
      return one([[ph(PhoneClass.T, 'dh', 'd', { voiced: true, aspirated: true })], 0]);
    case 'n':
      return one([[ph(PhoneClass.N, 'n', 'n')], 0]);

    // Labials
    case 'p':
      return one([[ph(PhoneClass.P, 'p', 'p', { voiced: false })], 0]);
    case 'ph':
      return one(
        [[ph(PhoneClass.P, 'ph', 'p', { voiced: false, aspirated: true })], 0],
        [[ph(PhoneClass.F, 'ph', 'fɸ', { aspirated: true })], 0.6]
      );
    case 'b':
      return one([[ph(PhoneClass.P, 'b', 'b', { voiced: true })], 0]);
    case 'bh':
      return one([[ph(PhoneClass.P, 'bh', 'b', { voiced: true, aspirated: true })], 0]);
    case 'm':
      return one([[ph(PhoneClass.M, 'm', 'm')], 0]);

    // Semivowels, sibilants, h
    case 'y':
      return one([[ph(I, 'y', 'j')], 0]);
    case 'r':
      return one([[ph(PhoneClass.L, 'r', 'rɾɹɽ')], 0]);
    case 'l':
      return one([[ph(PhoneClass.L, 'l', 'lɭ')], 0]);
    case 'v':
      return one(
        [[ph(PhoneClass.V, 'v', 'ʋvβ')], 0],
        [[ph(U, 'v', 'wu')], 0.2],
        [[ph(PhoneClass.P, 'v', 'b')], 2.2]
      );
    case 'ś':
      return one([[ph(PhoneClass.S, 'ś', 'ʃɕ')], 0]);
    case 'ṣ':
      return one([[ph(PhoneClass.S, 'ṣ', 'ʂ', { retroflex: true })], 0]);
    case 's':
      return one([[ph(PhoneClass.S, 's', 's')], 0]);
    case 'h':
      return one([[ph(PhoneClass.H, 'h', 'hɦx')], 0]);
    default:
      return null;
  }
}

/** Extracts the trailing IAST coda consonant phoneme (if any) after the syllable's vowel nucleus. */
export function extractTrailingIastCoda(iastRaw: string): string | null {
  const phonemes = tokenizeIast(iastRaw);
  if (phonemes.length === 0) return null;
  const nucleusIdx = phonemes.findIndex((p) => IAST_VOWELS.has(p));
  if (nucleusIdx < 0 || nucleusIdx >= phonemes.length - 1) return null;
  const last = phonemes[phonemes.length - 1];
  if (IAST_VOWELS.has(last) || last === 'ḥ') return null;
  return last;
}

/** Compiles one IAST syllable (e.g. `tāṃ`, `srot`, `pan`) into pronunciation variants. */
export function compileIastSyllable(
  iastRaw: string,
  prevIastCoda?: string | null,
  allowZeroOnsetNasalDrop = false
): PronVariant[] {
  const phonemes = tokenizeIast(iastRaw);
  if (phonemes.length === 0) return [];
  const nucleusIdx = phonemes.findIndex((p) => IAST_VOWELS.has(p));
  const slots: Slot[] = [];
  const hasCoronalYPalatalSandhi =
    Boolean(prevIastCoda && CORONAL_STOPS.has(prevIastCoda)) && phonemes[0] === 'y';

  if (prevIastCoda) {
    // Allow akṣara-aligned onset carry-over (e.g. `pa` + `ñca`, `ska` + `ndhās`) when prosody
    // placed the nasal/stop coda on the preceding metrical syllable (`pañ` + `ca`, `skan` + `dhās`).
    const codaSlot =
      prevIastCoda === 'ṃ'
        ? one([[ph(PhoneClass.M, 'ṃ', 'mŋnɲɳ')], 0.25], [[ph(PhoneClass.N, 'ṃ', 'ŋnmɲɳ')], 0.25], [[], 0])
        : sanskritPhoneSlot(prevIastCoda);
    if (codaSlot) {
      const carryAlts =
        prevIastCoda === 'ṃ'
          ? codaSlot.alts
          : [{ seq: [], cost: 0 }, ...codaSlot.alts.map((a) => ({ seq: a.seq, cost: a.cost + 0.25 }))];
      slots.push({ alts: carryAlts });
    }
  }
  phonemes.forEach((p, idx) => {
    if (p === 'ṃ') {
      // Standalone 1-syllable `oṃ`/`aṃ`/`uṃ` NEVER drops its nasal coda (prevents trailing vowels
      // from triggering a standalone `oṃ` line). Phrase-internal/phrase-final `oṃ` in multi-syllable
      // lines (`tad ya thā oṃ`) frequently coalesces into nasalized `[oː]` / `[uː]`.
      const prevVowel = idx > 0 ? phonemes[idx - 1] : '';
      const hasOGlide = prevVowel === 'o' || prevVowel === 'ū';
      if (nucleusIdx === 0 && phonemes.length <= 2 && !allowZeroOnsetNasalDrop) {
        const alts: [PhoneSpec[], number][] = [
          [[ph(PhoneClass.M, 'ṃ', 'mŋnɲɳ')], 0],
          [[ph(PhoneClass.N, 'ṃ', 'ŋnmɲɳ')], 0],
        ];
        if (hasOGlide) {
          // Chanted `oṃ` frequently transitions `o -> ʊ -> m/ŋ` (`oʊm`), emitting a brief U glide before the nasal.
          alts.push(
            [[ph(U, 'o', 'uʊw'), ph(PhoneClass.M, 'ṃ', 'mŋnɲɳ')], 0.1],
            [[ph(U, 'o', 'uʊw'), ph(PhoneClass.N, 'ṃ', 'ŋnmɲɳ')], 0.1]
          );
        }
        slots.push(one(...alts));
      } else {
        const dropCost = nucleusIdx === 0 && phonemes.length <= 2 ? 0.75 : 0.7;
        const alts: [PhoneSpec[], number][] = [
          [[ph(PhoneClass.M, 'ṃ', 'mŋnɲɳ')], 0],
          [[ph(PhoneClass.N, 'ṃ', 'ŋnmɲɳ')], 0],
          [[], dropCost],
        ];
        if (hasOGlide) {
          alts.push(
            [[ph(U, 'o', 'uʊw'), ph(PhoneClass.M, 'ṃ', 'mŋnɲɳ')], 0.1],
            [[ph(U, 'o', 'uʊw'), ph(PhoneClass.N, 'ṃ', 'ŋnmɲɳ')], 0.1]
          );
        }
        slots.push(one(...alts));
      }
      return;
    }
    if (p === 'ḥ') {
      // A released visarga may echo the preceding vowel (maḥ -> ma-ha).
      // Keep the release inside this syllable, and still require the /h/ before an echo.
      const release = ph(PhoneClass.H, 'ḥ', 'hɦx');
      const coda = one([[release], 0], [[], 0.5]);
      const vowel = phonemes[idx - 1];
      if (idx === phonemes.length - 1 && IAST_VOWELS.has(vowel)) {
        const echo = sanskritPhoneSlot(vowel)?.alts[0]?.seq;
        if (echo?.length === 1 && isTrackVowel(echo[0].track)) {
          coda.alts.push({ seq: [release, { ...echo[0], long: false }], cost: 0.2 });
        }
      }
      slots.push(coda);
      return;
    }
    const slot = sanskritPhoneSlot(p);
    if (!slot) return;
    // Sanskrit palatal Sandhi: coronal stop coda + `y` (`tad + ya -> tədʒa / tədʒi`)
    if (idx === 0 && p === 'y' && hasCoronalYPalatalSandhi) {
      slot.alts.push(
        { seq: [ph(PhoneClass.S, 'y', 'ʒʑʃɕ', { voiced: true })], cost: 0.35 },
        { seq: [ph(PhoneClass.C, 'y', 'ɟc', { voiced: true })], cost: 0.35 }
      );
    }
    if (idx === 1 && (p === 'a' || p === 'ā') && hasCoronalYPalatalSandhi) {
      slot.alts.push({ seq: [ph(I, p, 'iɪ')], cost: 0.45 });
    }
    // Post-rhotic velar/glottal fortition (`ar + ha -> aɾxa / aɾkʰa`)
    if (idx === 0 && p === 'h' && prevIastCoda === 'r') {
      slot.alts.push({ seq: [ph(PhoneClass.K, 'h', 'k', { aspirated: true })], cost: 0.85 });
    }
    // Coarticulatory labialization of glottal/velar `h` immediately before close-rounded `u`/`ū`
    // (`hu`, `hū`, `hūṃ` -> `[hʷ / ɸʷ]`, classic Japanese-style bilabial fricative realization).
    // Strictly scoped to `h` followed by `u`/`ū` (never `ha`/`he`/`hi`/`ho`, and `F` is never
    // linked to `U`, so bare `u`/`oṃ` and `mu` remain strictly rejected on `hu`).
    const nextP = idx + 1 < phonemes.length ? phonemes[idx + 1] : '';
    if (p === 'h' && (nextP === 'u' || nextP === 'ū')) {
      slot.alts.push({ seq: [ph(PhoneClass.F, 'h', 'ɸf')], cost: 0.65 });
    }
    const isCoda = nucleusIdx >= 0 && idx > nucleusIdx && !IAST_VOWELS.has(p);
    const isPreOnsetStopOrNasalOrRepha =
      nucleusIdx >= 2 &&
      idx < nucleusIdx - 1 &&
      (p === 'r' ||
        p === 'n' ||
        p === 'm' ||
        p === 'ṅ' ||
        p === 'ñ' ||
        p === 'ṇ' ||
        (['k', 'g', 'c', 'j', 'ṭ', 'ḍ', 't', 'd', 'p', 'b'].includes(p) &&
          ['k', 'kh', 'g', 'gh', 'ṅ', 'c', 'ch', 'j', 'jh', 'ñ', 'ṭ', 'ṭh', 'ḍ', 'ḍh', 'ṇ', 't', 'th', 'd', 'dh', 'n', 'p', 'ph', 'b', 'bh', 'm'].includes(nextP)));
    if (isCoda || isPreOnsetStopOrNasalOrRepha) {
      // Coda consonants (`ar`, `pan`, `sat`) and unreleased pre-onset stops/nasals/rephas
      // inside orthographic akṣara clusters (`tpa`, `rva`, `ntra`, `dme`, `mbu`, `ptā`, `nne`)
      // are frequently coalesced or swallowed across syllable boundaries in natural chanting.
      slot.alts.push({ seq: [], cost: 0.7 });
    }
    slots.push(slot);
  });
  const text = (iastRaw || '').normalize('NFC');
  const out: PronVariant[] = [];
  for (const v of expandSlots(slots, MAX_VARIANTS_PER_SOURCE)) {
    const mergedTrack = mergeAdjacentSameTrack(v.phones);
    out.push({
      phones: mergedTrack,
      cost: v.cost,
      source: 'iast' as const,
      text,
    });
    const mergedCoarse = mergeAdjacentSameClass(mergedTrack);
    if (mergedCoarse.length < mergedTrack.length) {
      out.push({
        phones: mergedCoarse,
        cost: v.cost + 0.12,
        source: 'iast' as const,
        text,
      });
    }
  }
  out.sort((a, b) => a.cost - b.cost);
  return out;
}

// ---------------------------------------------------------------------------------------------
// Mandarin (pinyin) — used for 拼读 and 古汉 columns
// ---------------------------------------------------------------------------------------------

const PINYIN_INITIALS = ['zh', 'ch', 'sh', 'b', 'p', 'm', 'f', 'd', 't', 'n', 'l', 'g', 'k', 'h', 'j', 'q', 'x', 'r', 'z', 'c', 's'];

function affricate(label: string, stopFine: string, fricFine: string, allowFastStop = false): Slot {
  const s = one(
    [[ph(PhoneClass.T, label, stopFine), ph(PhoneClass.S, label, fricFine)], 0],
    [[ph(PhoneClass.C, label, 'cɟ')], 0],
    [[ph(PhoneClass.S, label, fricFine)], 0.85]
  );
  if (allowFastStop) {
    s.alts.push({ seq: [ph(PhoneClass.T, label, stopFine)], cost: 1.65 });
  }
  return s;
}

function mandarinInitialSlot(ini: string): Slot | null {
  switch (ini) {
    case 'b':
      return one([[ph(PhoneClass.P, 'b', 'pb')], 0]);
    case 'p':
      return one([[ph(PhoneClass.P, 'p', 'p')], 0]);
    case 'm':
      return one([[ph(PhoneClass.M, 'm', 'm')], 0]);
    case 'f':
      return one([[ph(PhoneClass.F, 'f', 'fɸ')], 0], [[ph(PhoneClass.H, 'f', 'h')], 1.5]);
    case 'd':
      return one([[ph(PhoneClass.T, 'd', 'td')], 0]);
    case 't':
      return one([[ph(PhoneClass.T, 't', 't')], 0]);
    case 'n':
      return one([[ph(PhoneClass.N, 'n', 'n')], 0], [[ph(PhoneClass.L, 'n', 'l')], 0.55]);
    case 'l':
      return one([[ph(PhoneClass.L, 'l', 'lɾ')], 0], [[ph(PhoneClass.N, 'l', 'n')], 0.55]);
    case 'g':
      return one([[ph(PhoneClass.K, 'g', 'kg')], 0]);
    case 'k':
      return one([[ph(PhoneClass.K, 'k', 'k')], 0], [[ph(PhoneClass.H, 'k', 'xh')], 1.1]);
    case 'h':
      return one([[ph(PhoneClass.H, 'h', 'xhχħ')], 0]);
    case 'j':
      return affricate('j', 't', 'ɕʃ');
    case 'q':
      return affricate('q', 't', 'ɕʃ');
    case 'x':
      return one([[ph(PhoneClass.S, 'x', 'ɕʃsç')], 0], [[ph(PhoneClass.S, 'x', 's')], 0.35]);
    case 'zh':
      return one(
        [[ph(PhoneClass.T, 'zh', 'ʈt'), ph(PhoneClass.S, 'zh', 'ʂʃ')], 0],
        [[ph(PhoneClass.T, 'zh', 't'), ph(PhoneClass.S, 'zh', 's')], 0.25],
        [[ph(PhoneClass.C, 'zh', 'cɟ')], 0],
        [[ph(PhoneClass.S, 'zh', 'ʂʃs')], 0.85],
        [[ph(PhoneClass.T, 'zh', 'ʈt')], 1.65]
      );
    case 'ch':
      return one(
        [[ph(PhoneClass.T, 'ch', 'ʈt'), ph(PhoneClass.S, 'ch', 'ʂʃ')], 0],
        [[ph(PhoneClass.T, 'ch', 't'), ph(PhoneClass.S, 'ch', 's')], 0.25],
        [[ph(PhoneClass.C, 'ch', 'cɟ')], 0],
        [[ph(PhoneClass.S, 'ch', 'ʂʃs')], 0.85]
      );
    case 'sh':
      return one([[ph(PhoneClass.S, 'sh', 'ʂʃs')], 0], [[ph(PhoneClass.S, 'sh', 's')], 0.3]);
    case 'r':
      return one(
        [[ph(PhoneClass.S, 'r', 'ʐʒz')], 0],
        [[ph(PhoneClass.L, 'r', 'ɻɹrl')], 0],
        [[ph(PhoneClass.I, 'r', 'jʝ')], 0.72]
      );
    case 'z':
      return affricate('z', 't', 's', true);
    case 'c':
      return affricate('c', 't', 's');
    case 's':
      return one([[ph(PhoneClass.S, 's', 's')], 0]);
    default:
      return null;
  }
}

const V_A = (l: string) => ph(A, l, 'aɑɐ');
const V_AA = (l: string) => ph(A, l, 'ɑa', { track: TrackPhone.AA });
const V_E_SCHWA = (l: string) => ph(E, l, 'ɤəɛe'); // TrackPhone.SCHWA (e, en, eng, er)
const V_E_FRONT = (l: string) => ph(E, l, 'eɛəɤ'); // TrackPhone.E (ei, ie, ue, uei, ian)
const V_I = (l: string) => ph(I, l, 'ijɪy');
const V_O = (l: string) => ph(O, l, 'oɔ');
const V_U = (l: string) => ph(U, l, 'uwʊ');
const G_W = (l: string) => ph(U, l, 'wuʊ'); // TrackPhone.W (zero-onset w-)
const G_Y = (l: string) => ph(I, l, 'jiɪ'); // TrackPhone.J_GLIDE (zero-onset y-)
const V_Y = (l: string) => ph(I, l, 'yɥi');
const C_N = (l: string) => ph(PhoneClass.N, l, l === 'ng' ? 'ŋn' : 'nŋ');

/**
 * Optional final nasal (`-n` / `-ng`).
 * - Standalone zero-onset finals without a medial (`ong`, `an`, `en`, `ang`, `eng`, `in`, `ing`, `vn`)
 *   keep their nasal coda by default so 1-syllable `oṃ` / `唵` never degenerates into a bare single
 *   vowel (`[u]`, `[o]`, `[a]`), except when `allowZeroOnsetDrop` is enabled on non-initial syllables
 *   of a multi-syllable line (`怛姪他唵`).
 * - Zero-onset finals WITH a medial (`weng = ueng`, `wang`, `yan`) still retain their 2-phone glide+vowel
 *   core (`[W, O/E]`, `[W, A]`, `[Y, E/A]`) when the nasal assimilates into a following nasal (`嗡玛 -> wɔ ma`).
 */
const nasalCoda = (
  l: string,
  zeroOnset = false,
  hasMedial = false,
  allowZeroOnsetDrop = false,
  allowMedialZeroDrop = false
): Slot =>
  zeroOnset && !hasMedial && !allowZeroOnsetDrop
    ? one([[C_N(l)], 0])
    : one(
        [[C_N(l)], 0],
        [[], zeroOnset ? (hasMedial ? (allowMedialZeroDrop ? 0.55 : 2.2) : 0.75) : 0.45]
      );
/** Medial glide that fast chanting often drops (`duo` -> `do`), except when it is the syllable's only onset (`ya`, `wa`). */
const medial = (p: PhoneSpec, zeroOnset = false, dropCost = 0.55): Slot =>
  zeroOnset ? one([[p], 0]) : one([[p], 0], [[], dropCost]);

function mandarinFinalSlots(
  final: string,
  initial: string,
  allowZeroOnsetDrop = false,
  allowMedialZeroDrop = false,
  allowERounding = true
): Slot[] | null {
  const apicalInitial = ['z', 'c', 's', 'zh', 'ch', 'sh', 'r'].includes(initial);
  const labialInitial = ['b', 'p', 'm', 'f'].includes(initial);
  const palatalInitial = ['j', 'q', 'x'].includes(initial);
  const zeroOnset = initial === '';
  // After Mandarin alveolo-palatals j/q/x ([tɕ/tɕʰ/ɕ]), orthographic medial -i- is coarticulated
  // directly into the palatal consonant in IPA/ZIPA (e.g. 皆=[tɕɛ], 見=[tɕɛn], 香=[ɕaŋ]).
  const medialI = () => medial(zeroOnset ? G_Y('i') : V_I('i'), zeroOnset, palatalInitial ? 0.15 : 0.55);
  const medialU = () => medial(zeroOnset ? G_W('u') : V_U('u'), zeroOnset, 0.55);
  switch (final) {
    case 'a':
      return [one([[V_A('a')], 0])];
    case 'o':
      return labialInitial
        ? [one([[V_O('o')], 0], [[V_U('o'), V_O('o')], 0], [[V_U('o')], 0.25], [[V_E_SCHWA('o')], 1.1])]
        : [one([[V_O('o')], 0], [[V_E_SCHWA('o')], 1.1])];
    case 'e':
      // Mandarin /ɤ/ (close-mid back unrounded) naturally rounds to [o/ɔ] before/after
      // rounded syllables (e.g. ₍特₎隆 -> t̪oluŋ, ₍格₎啦 -> koːla, ₍德₎旺 -> toːwaːn, 乌₍特₎ -> uːt̪ɔ).
      // Only enable on primary `e`-final readings (`allowERounding`) so secondary fallbacks like
      // `嘎` (`ga/ka/ge`) never generate double-hop `[K, O]` variants matching unrelated `不空` (`kɔŋ`).
      return allowERounding
        ? [one([[V_E_SCHWA('e')], 0], [[V_O('e')], 0.35])]
        : [one([[V_E_SCHWA('e')], 0])];
    case 'i':
      if (apicalInitial) {
        return [one([[], 0.3], [[ph(I, 'i', 'ɨɯiɪ')], 0], [[ph(E, 'i', 'əɘ')], 0.2], [[ph(PhoneClass.L, 'i', 'ɹɻ')], 0.2])];
      }
      return zeroOnset
        ? [one([[V_I('i')], 0], [[G_Y('i'), V_I('i')], 0.05])]
        : [one([[V_I('i')], 0])];
    case 'u':
      return zeroOnset
        ? [one([[V_U('u')], 0], [[G_W('u'), V_U('u')], 0.05], [[V_O('u')], 1.1])]
        : [one([[V_U('u')], 0], [[V_O('u')], 1.1])];
    case 'v':
      return zeroOnset
        ? [one([[V_Y('ü')], 0], [[G_Y('ü'), V_Y('ü')], 0.1], [[V_U('ü')], 1.0])]
        : [one([[V_Y('ü')], 0], [[V_U('ü')], 1.0])];
    case 'er':
      return [
        one(
          [[V_E_SCHWA('er'), ph(PhoneClass.L, 'er', 'ɻɹr')], 0],
          [[V_A('er'), ph(PhoneClass.L, 'er', 'ɻɹr')], 0.4],
          [[ph(PhoneClass.L, 'er', 'ɻɹr')], 0.45],
          [[V_E_SCHWA('er')], 0.8]
        ),
      ];
    case 'ai':
      return [
        one(
          [[V_A('ai'), V_I('ai')], 0],
          [[V_E_FRONT('ai'), V_I('ai')], 0.45],
          [[V_A('ai')], 0.65],
          [[ph(E, 'ai', 'ɛe')], 0.85]
        ),
      ];
    case 'ei':
      return [
        one(
          [[V_E_FRONT('ei'), V_I('ei')], 0],
          [[V_E_FRONT('ei')], 0.35],
          [[V_A('ei'), V_I('ei')], 0.45]
        ),
      ];
    case 'ao':
      return [
        one(
          [[V_A('ao'), V_U('ao')], 0],
          [[V_A('ao'), V_O('ao')], 0],
          [[V_O('ao'), V_U('ao')], 0.45],
          [[V_AA('ao')], 0.90],
          [[V_O('ao')], 0.95]
        ),
      ];
    case 'ou':
      return [
        one(
          [[V_O('ou'), V_U('ou')], 0],
          [[V_O('ou')], 0.5],
          [[V_E_SCHWA('ou'), V_U('ou')], 0.5],
          [[V_U('ou')], 0.75]
        ),
      ];
    case 'an':
      return [one([[V_A('an')], 0]), nasalCoda('n', zeroOnset, false, allowZeroOnsetDrop)];
    case 'en':
      return [one([[V_E_SCHWA('en')], 0], [[V_A('en')], 1.0]), nasalCoda('n', zeroOnset, false, allowZeroOnsetDrop)];
    case 'ang':
      return [one([[V_A('ang')], 0]), nasalCoda('ng', zeroOnset, false, allowZeroOnsetDrop)];
    case 'eng':
      return [one([[V_E_SCHWA('eng')], 0], [[V_O('eng')], 1.0]), nasalCoda('ng', zeroOnset, false, allowZeroOnsetDrop)];
    case 'ong':
      return [
        one([[V_U('ong')], 0], [[V_O('ong')], 0], [[V_E_SCHWA('ong')], 0.5]),
        nasalCoda('ng', zeroOnset, false, allowZeroOnsetDrop),
      ];
    case 'om':
      return [
        one([[V_O('om')], 0], [[V_O('om'), V_U('om')], 0.1]),
        one([[ph(PhoneClass.M, 'm', 'm')], 0]),
      ];
    case 'um':
      return [
        one([[V_U('um')], 0], [[V_O('um')], 0.1], [[V_O('um'), V_U('um')], 0.2]),
        one([[ph(PhoneClass.M, 'm', 'm')], 0]),
      ];
    case 'ia':
      return [medialI(), one([[V_A('a')], 0])];
    case 'ie':
      return [medialI(), one([[V_E_FRONT('e')], 0], [[V_I('ie')], 1.15])];
    case 'iao':
      return [
        medialI(),
        one(
          [[V_A('ao'), V_U('ao')], 0],
          [[V_A('ao'), V_O('ao')], 0],
          [[V_O('ao'), V_U('ao')], 0.45],
          [[V_AA('ao')], 0.90],
          [[V_O('ao')], 0.95]
        ),
      ];
    case 'iu':
    case 'iou':
      return [medialI(), one([[V_O('ou'), V_U('ou')], 0], [[V_U('u')], 0.3], [[V_O('o')], 0.6])];
    case 'ian':
      return [
        medialI(),
        one([[V_E_FRONT('a')], 0], [[V_A('a')], 0], [[V_I('a')], 0.55]),
        nasalCoda('n', zeroOnset, true),
      ];
    case 'in':
      return [one([[V_I('in')], 0]), nasalCoda('n', zeroOnset, false, allowZeroOnsetDrop)];
    case 'iang':
      return [medialI(), one([[V_A('ang')], 0]), nasalCoda('ng', zeroOnset, true)];
    case 'ing':
      return [one([[V_I('ing')], 0]), nasalCoda('ng', zeroOnset, false, allowZeroOnsetDrop)];
    case 'iong':
      return [medialI(), one([[V_U('ong')], 0], [[V_O('ong')], 0]), nasalCoda('ng', zeroOnset, true)];
    case 'ua':
      return zeroOnset
        ? [one([[G_W('u'), V_A('a')], 0], [[G_W('u'), V_O('a')], 0.55])]
        : [medialU(), one([[V_A('a')], 0])];
    case 'uo':
      return zeroOnset
        ? [medialU(), one([[V_O('o')], 0], [[V_E_SCHWA('o')], 0.55], [[V_U('o')], 0.45])]
        : [
            one(
              [[V_U('u'), V_O('o')], 0],
              [[V_O('o')], 0.3],
              [[V_U('u')], 0.35],
              [[V_U('u'), V_E_SCHWA('o')], 0.65],
              [[V_E_SCHWA('o')], 0.7]
            ),
          ];
    case 'uai':
      return [medialU(), one([[V_A('ai'), V_I('ai')], 0])];
    case 'ui':
    case 'uei':
      if (zeroOnset && allowZeroOnsetDrop) {
        return [
          one(
            [[G_W('u'), V_E_FRONT('ei'), V_I('ei')], 0],
            [[G_W('u'), V_E_FRONT('ei')], 0.3],
            [[G_W('u'), V_I('i')], 0.3],
            [[V_E_FRONT('ei'), V_I('ei')], 0.65]
          ),
        ];
      }
      return [medialU(), one([[V_E_FRONT('ei'), V_I('ei')], 0], [[V_E_FRONT('ei')], 0.3], [[V_I('i')], 0.3])];
    case 'uan':
      return [medialU(), one([[V_A('an')], 0]), nasalCoda('n', zeroOnset, true)];
    case 'un':
    case 'uen':
      return [medialU(), one([[V_E_SCHWA('en')], 0], [[], 0.4]), nasalCoda('n', zeroOnset, true)];
    case 'uang':
      return [medialU(), one([[V_A('ang')], 0], [[V_O('ang')], 0.45]), nasalCoda('ng', zeroOnset, true)];
    case 'ueng':
      return [
        medialU(),
        one([[V_E_SCHWA('eng')], 0], [[V_O('eng')], 0.25]),
        nasalCoda('ng', zeroOnset, true, false, allowMedialZeroDrop),
      ];
    case 've':
    case 'ue':
      return [
        zeroOnset
          ? one([[V_Y('ü')], 0], [[G_Y('ü')], 0.25], [[G_Y('ü'), V_U('ü')], 0.3])
          : one(
              [[V_Y('ü')], 0],
              [[G_Y('ü')], 0.25],
              [[G_Y('ü'), V_U('ü')], 0.3],
              [[], palatalInitial ? 0.15 : 0.55]
            ),
        one([[V_E_FRONT('e')], 0], [[V_E_SCHWA('e')], 0.45]),
      ];
    case 'van':
      return [
        zeroOnset
          ? one([[V_Y('ü')], 0], [[G_Y('ü')], 0.25], [[G_Y('ü'), V_U('ü')], 0.3])
          : one(
              [[V_Y('ü')], 0],
              [[G_Y('ü')], 0.25],
              [[G_Y('ü'), V_U('ü')], 0.3],
              [[], palatalInitial ? 0.15 : 0.55]
            ),
        one([[V_E_FRONT('a')], 0], [[V_A('a')], 0]),
        nasalCoda('n', zeroOnset, true),
      ];
    case 'vn':
      return [
        one([[V_Y('ün')], 0], [[V_I('ün')], 0.35], [[G_Y('ün'), V_I('ün')], 0.3], [[V_U('ün')], 0.45]),
        nasalCoda('n', zeroOnset, false, allowZeroOnsetDrop),
      ];
    default:
      return null;
  }
}

/** Normalizes y-/w- spellings and j/q/x+u into canonical finals. */
function canonicalPinyin(raw: string): { initial: string; final: string } | null {
  let s = (raw || '').toLowerCase().normalize('NFC').replace(/ü|u:/g, 'v').replace(/[^a-z]/g, '');
  if (!s) return null;
  if (s === 'm' || s === 'n' || s === 'ng' || s === 'hm' || s === 'hng') {
    return { initial: '', final: s };
  }
  let initial = '';
  for (const ini of PINYIN_INITIALS) {
    if (s.startsWith(ini)) {
      initial = ini;
      s = s.slice(ini.length);
      break;
    }
  }
  if (!initial) {
    if (s.startsWith('y')) {
      const rest = s.slice(1);
      if (rest.startsWith('u')) s = 'v' + rest.slice(1);
      else if (rest.startsWith('i')) s = rest;
      else s = 'i' + rest;
    } else if (s.startsWith('w')) {
      const rest = s.slice(1);
      s = rest.startsWith('u') ? rest : 'u' + rest;
    }
  }
  if (['j', 'q', 'x'].includes(initial) && s.startsWith('u')) s = 'v' + s.slice(1);
  if (s === 'iu') s = 'iou';
  if (s === 'ui') s = 'uei';
  if (s === 'un' && !['j', 'q', 'x'].includes(initial)) s = 'uen';
  return { initial, final: s };
}

/** Compiles one toneless pinyin syllable into slots (null if unparseable). */
export function pinyinToSlots(
  raw: string,
  allowZeroOnsetDrop = false,
  allowMedialZeroDrop = false,
  allowERounding = true
): Slot[] | null {
  const parsed = canonicalPinyin(raw);
  if (!parsed) return null;
  const { initial, final } = parsed;
  if (!initial && ['m', 'n', 'ng', 'hm', 'hng'].includes(final)) {
    return [one([[ph(final.includes('m') ? PhoneClass.M : PhoneClass.N, final, 'mnŋ')], 0])];
  }
  const slots: Slot[] = [];
  if (initial) {
    const iniSlot = mandarinInitialSlot(initial);
    if (!iniSlot) return null;
    if (initial === 'h' && (final === 'u' || final.startsWith('u'))) {
      iniSlot.alts.push({ seq: [ph(PhoneClass.F, 'h', 'ɸf')], cost: 0.65 });
    }
    slots.push(iniSlot);
  }
  const finalSlots = mandarinFinalSlots(final, initial, allowZeroOnsetDrop, allowMedialZeroDrop, allowERounding);
  if (!finalSlots) return null;
  slots.push(...finalSlots);
  return slots;
}

/** First consonant of a pinyin syllable — used for vowelless ₍subscript₎ characters (`₍赫₎` -> h, `₍尔₎` -> r, `₍恩₎` -> n, `₍昂₎` -> ng). */
function pinyinInitialOnlySlots(raw: string): Slot[] {
  const parsed = canonicalPinyin(raw);
  if (!parsed) return [];
  if (parsed.initial) {
    const s = mandarinInitialSlot(parsed.initial);
    return s ? [s] : [];
  }
  if (parsed.final === 'er') {
    return [one([[ph(PhoneClass.L, 'er', 'ɻɹrl')], 0])];
  }
  if (parsed.final === 'en' || parsed.final === 'an') {
    return [one([[ph(PhoneClass.N, 'n', 'nɲɳŋ')], 0])];
  }
  if (parsed.final === 'ang' || parsed.final === 'eng') {
    return [one([[ph(PhoneClass.N, 'ng', 'ŋn')], 0])];
  }
  return [];
}

interface CharItem {
  ch: string;
  sub: boolean;
  pinyins?: string[];
}

/** Parses a 拼读 string like `₍希₎啦` / `阿₍尔₎` into ordered core/sub characters. */
export function parseModernPhonetic(raw: string): CharItem[] {
  const out: CharItem[] = [];
  let inSub = false;
  for (const ch of Array.from(raw)) {
    if (ch === '₍') inSub = true;
    else if (ch === '₎') inSub = false;
    else if (/[\u3400-\u9fff\uf900-\ufaff\u{20000}-\u{323af}]/u.test(ch)) out.push({ ch, sub: inSub });
  }
  return out;
}

function compileCharSequence(
  items: CharItem[],
  lookup: PinyinLookup,
  source: PronSource,
  opts: LexiconOptions
): PronVariant[] {
  const slots: Slot[] = [];
  const textParts: string[] = [];
  let missingCore = 0;
  const coreItems = items.filter((it) => !it.sub);
  const allowZeroDrop = Boolean(opts.allowNonInitialZeroOnsetNasalDrop) && coreItems.length === 1;
  const allowMedialZeroDrop = Boolean(opts.allowMultiSylMedialNasalDrop) && coreItems.length === 1;
  let coreOrdinal = 0;

  for (const { ch, sub, pinyins: itemPinyins } of items) {
    if (!sub) {
      const isFirstOfMultiCore = coreItems.length >= 2 && coreOrdinal === 0;
      const isLastOfMultiCore = coreItems.length >= 2 && coreOrdinal === coreItems.length - 1;
      coreOrdinal += 1;
      const pys = (itemPinyins && itemPinyins.length > 0 ? itemPinyins : lookup(ch)).slice(
        0,
        opts.maxPinyinAlts
      );
      const alts: { seq: PhoneSpec[]; cost: number }[] = [];
      pys.forEach((py, rank) => {
        const s = pinyinToSlots(
          py,
          allowZeroDrop || coreOrdinal > 1,
          allowMedialZeroDrop || coreOrdinal > 1,
          rank === 0
        );
        if (!s) return;
        const perPyCap = rank === 0 && coreItems.length === 1 ? 36 : 8;
        const seenTrackSigs = new Set<string>();
        let pushedForPy = 0;
        for (const v of expandSlots(s, perPyCap)) {
          const merged = mergeAdjacentSameTrack(v.phones);
          const sig = merged.map((p) => p.track).join(',');
          if (seenTrackSigs.has(sig)) continue;
          seenTrackSigs.add(sig);
          alts.push({
            seq: merged,
            cost: v.cost * opts.costScale + opts.pinyinRankCost * rank,
          });
          pushedForPy += 1;
          if (pushedForPy >= perPyCap) break;
        }
        // Fast-chanting 2-char onset-cluster reduction (e.g. `克哩` -> `kli`, `訖哩` -> `qli`, `斯洛` -> `slo`)
        if (isFirstOfMultiCore && rank === 0) {
          const iniOnly = pinyinInitialOnlySlots(py);
          for (const iv of expandSlots(iniOnly, 2)) {
            if (iv.phones.length > 0) {
              alts.push({ seq: iv.phones, cost: (iv.cost + 0.55) * opts.costScale });
            }
          }
        }
        // Fast-chanting 2-char coda reduction (e.g. `达德` -> `tad` `[T, A, T]`)
        if (isLastOfMultiCore && rank === 0) {
          const parsed = canonicalPinyin(py);
          if (parsed && parsed.final === 'e' && ['d', 't', 'k', 'g', 'b', 'p'].includes(parsed.initial)) {
            const codaOnly = pinyinInitialOnlySlots(py);
            for (const cv of expandSlots(codaOnly, 2)) {
              if (cv.phones.length > 0) {
                alts.push({ seq: cv.phones, cost: (cv.cost + 0.45) * opts.costScale });
              }
            }
          }
        }
      });
      if (alts.length === 0) {
        missingCore += 1;
        continue;
      }
      textParts.push(pys[0]);
      slots.push({ alts });
    } else {
      const pys = lookup(ch);
      if (pys.length === 0) continue;
      const alts: { seq: PhoneSpec[]; cost: number }[] = [];
      const byTrack = new Map<string, { seq: PhoneSpec[]; cost: number }>();
      const pushAlt = (seq: PhoneSpec[], cost: number) => {
        const sig = seq.map((p) => p.track).join(',');
        const existing = byTrack.get(sig);
        if (existing) {
          if (cost < existing.cost) Object.assign(existing, { seq, cost });
          return;
        }
        const alt = { seq, cost };
        byTrack.set(sig, alt);
        alts.push(alt);
      };
      // 1. Vowelless initial consonant (e.g. `₍斯₎干` -> `skan`, `₍普₎啦` -> `pla`, `阿₍尔₎` -> `ar`)
      const initialSlots = pinyinInitialOnlySlots(pys[0]);
      for (const v of expandSlots(initialSlots, 3)) {
        if (v.phones.length > 0) pushAlt(v.phones, v.cost * opts.costScale);
      }
      // 2. Full Mandarin syllable (practitioners naturally read `斯干` as `sī gān`, `达斯` as `dá sī`, `普啦` as `pǔ lā`)
      // Subscripts use the same ranked dictionary as the main text. E.g. 赫 has
      // both he and ha. Taking only the first reading penalized a valid 玛₍赫₎.
      pys.slice(0, opts.maxPinyinAlts).forEach((py, rank) => {
        const fullSlots = pinyinToSlots(py, false, false, rank === 0);
        if (!fullSlots) return;
        for (const v of expandSlots(fullSlots, 4).slice(0, 4)) {
          if (v.phones.length > 0) {
            pushAlt(v.phones, (v.cost + 0.15) * opts.costScale + rank * opts.pinyinRankCost);
            // Soft low-RMS subscript nasal onsets (`₍尼₎呀` -> soft `n` read as `m` before `i j a`)
            // frequently show labial/coronal nasal murmur confusion in the compact acoustic model.
            // Scoped strictly to 2+ phone subscript nasals paired with a core character so standalone
            // 2-phone `mā` / `na` remain 100% distinct (`na on mā` still strictly rejected).
            if (
              rank === 0 &&
              coreItems.length >= 1 &&
              v.phones.length >= 2 &&
              (v.phones[0].track === TrackPhone.N || v.phones[0].track === TrackPhone.M)
            ) {
              const altNasal =
                v.phones[0].track === TrackPhone.N
                  ? ph(PhoneClass.M, v.phones[0].label, 'm')
                  : ph(PhoneClass.N, v.phones[0].label, 'n');
              pushAlt(
                [altNasal, ...v.phones.slice(1)],
                (v.cost + 0.72) * opts.costScale
              );
            }
          }
        }
      });
      // 3. Omitted subscript (fast chanting often drops weak subscript consonants)
      pushAlt([], 0.45 * opts.costScale);
      if (alts.length <= 1) continue;
      textParts.push(`(${pys[0]})`);
      slots.push({ alts });
    }
  }
  if (slots.length === 0) return [];
  // Unrecognized classical characters (e.g. CJK Ext-B `秫` in `秫嚕`) must never silently
  // truncate into a zero-cost partial reading (`[L U]`) that matches wrong syllables.
  if (source === 'classical' && missingCore > 0 && missingCore >= slots.length) {
    return [];
  }
  const missingPen = missingCore * 1.6;
  const text = textParts.join(' ');
  const expanded = expandSlots(slots, MAX_VARIANTS_PER_SOURCE);
  const out: PronVariant[] = [];
  for (const v of expanded) {
    if (coreItems.length >= 2) {
      // Preserve distinct per-character vowel peaks (e.g. `膩寅` = `n i <blk> i n`)
      out.push({
        phones: v.phones,
        cost: v.cost + missingPen,
        source,
        text,
      });
      const coalescedTrack = mergeAdjacentSameTrack(v.phones);
      if (coalescedTrack.length < v.phones.length) {
        out.push({
          phones: coalescedTrack,
          cost: v.cost + missingPen + 0.12 * opts.costScale,
          source,
          text,
        });
      }
      const coalesced = mergeAdjacentSameClass(v.phones);
      if (coalesced.length < coalescedTrack.length) {
        out.push({
          phones: coalesced,
          cost: v.cost + missingPen + 0.2 * opts.costScale,
          source,
          text,
        });
      }
    } else {
      const mergedTrack = mergeAdjacentSameTrack(v.phones);
      out.push({
        phones: mergedTrack,
        cost: v.cost + missingPen,
        source,
        text,
      });
      // Also emit fast-speech coarse-coalesced variant when distinct fine phones share a coarse
      // class (e.g. `₍尼₎呀`: `[N, I, J_GLIDE, A]` + fast `[N, I, A]`, `₍苏₎瓦`: `[S, U, W, A]` + `[S, U, A]`).
      const mergedCoarse = mergeAdjacentSameClass(mergedTrack);
      if (mergedCoarse.length < mergedTrack.length) {
        out.push({
          phones: mergedCoarse,
          cost: v.cost + missingPen + 0.12 * opts.costScale,
          source,
          text,
        });
      }
    }
  }
  out.sort((a, b) => a.cost - b.cost);
  return out;
}

// ---------------------------------------------------------------------------------------------
// Public entry
// ---------------------------------------------------------------------------------------------

export const PRON_SOURCE_BIT: Record<PronSource, number> = {
  iast: 1,
  phonetic: 2,
  classical: 4,
};

function variantSignature(v: PronVariant): string {
  return v.phones.map((p) => p.cls).join(',');
}

function variantTrackSignature(v: PronVariant): string {
  return v.phones.map((p) => p.track).join(',');
}

function dedupeByTrack(vars: PronVariant[], limit: number): PronVariant[] {
  const sorted = vars.filter((v) => v.phones.length > 0).sort((a, b) => a.cost - b.cost);
  const seen = new Set<string>();
  const out: PronVariant[] = [];
  for (const v of sorted) {
    const sig = variantTrackSignature(v);
    if (seen.has(sig)) continue;
    seen.add(sig);
    out.push(v);
    if (out.length >= limit) break;
  }
  return out;
}

export interface TrackGraphVariant {
  classes: number[];
  cost: number;
  /** Bitmask of PRON_SOURCE_BIT (`1 = iast, 2 = phonetic, 4 = classical`) */
  sourceMask: number;
}

/**
 * Collects fine 37-phone variants across all columns with source bitmasks preserved so
 * online reading-style biases can weight Sanskrit vs 拼读 vs 古汉 dynamically without rebuilding the graph.
 */
export function collectTrackVariants(
  pron: SyllablePronunciation,
  maxVariants = 36
): TrackGraphVariant[] {
  const all: PronVariant[] = pron.variantsBySource
    ? [
        ...pron.variantsBySource.iast,
        ...pron.variantsBySource.phonetic,
        ...pron.variantsBySource.classical,
      ]
    : pron.variants;
  const sourceRank: Record<PronSource, number> = { iast: 0, phonetic: 1, classical: 2 };
  const sorted = all
    .filter((v) => v.phones.length > 0)
    .sort((a, b) => a.cost - b.cost || sourceRank[a.source] - sourceRank[b.source]);

  const bySig = new Map<string, TrackGraphVariant>();
  const out: TrackGraphVariant[] = [];
  for (const v of sorted) {
    const sig = variantTrackSignature(v);
    const bit = PRON_SOURCE_BIT[v.source];
    const existing = bySig.get(sig);
    if (existing) {
      // Prevent high-cost fallbacks (e.g. `叠 -> T I` at 1.15) from hijacking a 0-cost hidden
      // Classical reading (`帝 -> T I`), while keeping IAST + Phonetic variants merged cleanly.
      const isPureClassical = existing.sourceMask === PRON_SOURCE_BIT.classical;
      if (!isPureClassical || v.cost <= existing.cost + 0.45) {
        existing.sourceMask |= bit;
      }
      if (v.cost < existing.cost) existing.cost = v.cost;
      continue;
    }
    if (out.length >= maxVariants) continue;
    const entry: TrackGraphVariant = {
      classes: v.phones.map((p) => p.track),
      cost: v.cost,
      sourceMask: bit,
    };
    bySig.set(sig, entry);
    out.push(entry);
  }
  return out;
}

/**
 * Compiles the union of all column readings for one chanting syllable.
 * - `variants`: coarse-class deduplicated union (backward compatible with 17-class graph & tests).
 * - `variantsBySource`: per-source fine-track deduplicated lists (preserves Sanskrit vs 拼读 vs 古汉).
 */
export function compileSyllablePronunciation(
  syl: LexiconSyllableInput,
  lookup: PinyinLookup,
  options: Partial<LexiconOptions> = {}
): SyllablePronunciation {
  const opts: LexiconOptions = { ...DEFAULT_LEXICON_OPTIONS, ...options };
  const modernItems: CharItem[] = syl.modernRaw
    ? parseModernPhonetic(syl.modernRaw)
    : [
        ...syl.modernCoreChars.map((ch) => ({ ch, sub: false })),
        ...syl.modernSubChars.map((ch) => ({ ch, sub: true })),
      ];
  const iastRawVars = compileIastSyllable(
    syl.iastRaw,
    syl.prevIastCoda,
    Boolean(opts.allowNonInitialZeroOnsetNasalDrop)
  )
    .slice(0, MAX_VARIANTS_PER_SOURCE)
    .map((v) => (opts.costScale === 1 ? v : { ...v, cost: v.cost * opts.costScale }));
  const phoneticCompiled = compileCharSequence(modernItems, lookup, 'phonetic', opts);
  // Bridge Mandarin orthography gaps where Standard Mandarin lacks an exact phoneme present in IAST:
  //  1. Final anusvāra (`ṃ`/`ṁ`, e.g. `trūṃ`/`oṃ`/`hūṃ`/`saṃ`): Mandarin `-ng`/`-n` naturally surfaces as `-m`.
  //  2. Historical Mandarin velar palatalization (`k/kh/g/gh + i/ī` -> `基/奇/吉` j/q, `h + i/ī` -> `希` x):
  //     Standard Mandarin has no `/ki/`, `/gi/`, `/hi/` syllables, so 拼读 must write `基/奇/吉/希` while
  //     Sanskrit IAST (`ki/gi/hi`), Cantonese/Southern dialects (`基=gei1, 希=hei1`), and TTS speak velar `[k/g/h]`.
  //     Conditioning strictly on `iastRaw` preserves full rejection of velars on true palatal/sibilant targets (`ji/ci/śi/si`).
  //  3. Initial velar nasal (`ṅ + V`, e.g. `ṅa/ṅi/ṅu` -> `昂/₍昂₎伊`): Sanskrit & Southern Chinese retain onset `/ŋ/`.
  const iastTokens = tokenizeIast(syl.iastRaw);
  const iastEndsWithAnusvara = /[ṃṁ]\s*$/u.test((syl.iastRaw || '').normalize('NFC').toLowerCase());
  const iastEndsWithVisarga = iastTokens.length > 0 && iastTokens[iastTokens.length - 1] === 'ḥ';
  let velarStopBeforeI: 'k' | 'kh' | 'g' | 'gh' | null = null;
  let hasHBeforeI = false;
  for (let i = 0; i + 1 < iastTokens.length; i++) {
    const cur = iastTokens[i];
    const nxt = iastTokens[i + 1];
    if (nxt === 'i' || nxt === 'ī') {
      if (cur === 'k' || cur === 'kh' || cur === 'g' || cur === 'gh') {
        velarStopBeforeI = cur;
      } else if (cur === 'h') {
        hasHBeforeI = true;
      }
    }
  }
  const hasInitialVelarNasal = iastTokens.length >= 2 && iastTokens[0] === 'ṅ';

  const phoneticAugmented: PronVariant[] = [...phoneticCompiled];
  if (iastEndsWithAnusvara) {
    const mPhone = ph(PhoneClass.M, 'ṃ', 'm');
    for (const v of phoneticCompiled) {
      if (v.phones.length >= 2 && v.cost <= 0.6) {
        const last = v.phones[v.phones.length - 1];
        if (last.track === TrackPhone.NG || last.track === TrackPhone.N) {
          phoneticAugmented.push({
            phones: [...v.phones.slice(0, -1), mPhone],
            cost: v.cost + 0.12 * opts.costScale,
            source: 'phonetic',
            text: v.text,
          });
        }
      }
    }
  }
  if (velarStopBeforeI) {
    const isVoiced = velarStopBeforeI === 'g' || velarStopBeforeI === 'gh';
    const isAsp = velarStopBeforeI === 'kh' || velarStopBeforeI === 'gh';
    const velarPhone = ph(PhoneClass.K, velarStopBeforeI, isVoiced ? 'gk' : 'k', {
      voiced: isVoiced,
      aspirated: isAsp,
    });
    const snapshot = phoneticAugmented.slice();
    for (const v of snapshot) {
      if (v.cost > 0.8) continue;
      for (let i = 0; i < v.phones.length; i++) {
        if (
          i + 2 < v.phones.length &&
          v.phones[i].track === TrackPhone.T &&
          v.phones[i + 1].track === TrackPhone.SH &&
          v.phones[i + 2].track === TrackPhone.I
        ) {
          phoneticAugmented.push({
            phones: [...v.phones.slice(0, i), velarPhone, ...v.phones.slice(i + 2)],
            cost: v.cost + 0.08 * opts.costScale,
            source: 'phonetic',
            text: v.text,
          });
          break;
        }
        if (
          i + 1 < v.phones.length &&
          v.phones[i].track === TrackPhone.C &&
          v.phones[i + 1].track === TrackPhone.I
        ) {
          phoneticAugmented.push({
            phones: [...v.phones.slice(0, i), velarPhone, ...v.phones.slice(i + 1)],
            cost: v.cost + 0.08 * opts.costScale,
            source: 'phonetic',
            text: v.text,
          });
          break;
        }
      }
    }
  }
  if (hasHBeforeI) {
    const hPhone = ph(PhoneClass.H, 'h', 'hɦx');
    const snapshot = phoneticAugmented.slice();
    for (const v of snapshot) {
      if (v.cost > 0.8) continue;
      for (let i = 0; i + 1 < v.phones.length; i++) {
        if (v.phones[i].track === TrackPhone.SH && v.phones[i + 1].track === TrackPhone.I) {
          const nextPhones = v.phones.slice();
          nextPhones[i] = hPhone;
          if (iastEndsWithVisarga && nextPhones[nextPhones.length - 1].track === TrackPhone.SH) {
            nextPhones[nextPhones.length - 1] = hPhone;
          }
          phoneticAugmented.push({
            phones: nextPhones,
            cost: v.cost + 0.08 * opts.costScale,
            source: 'phonetic',
            text: v.text,
          });
          break;
        }
      }
    }
  }
  if (hasInitialVelarNasal) {
    const snapshot = phoneticAugmented.slice();
    for (const v of snapshot) {
      if (v.cost > 0.8 || v.phones.length < 2) continue;
      if (v.phones[0].track === TrackPhone.A && v.phones[1].track === TrackPhone.NG) {
        const nextPhones =
          v.phones.length === 2
            ? [v.phones[1], v.phones[0]]
            : [v.phones[1], ...v.phones.slice(2)];
        phoneticAugmented.push({
          phones: nextPhones,
          cost: v.cost + 0.12 * opts.costScale,
          source: 'phonetic',
          text: v.text,
        });
      }
    }
  }
  // 4. Fast-connected dark-liquid coarticulation on stop+liquid+rounded-vowel+nasal syllables
  //    (e.g. `trūṃ / ₍特₎隆`, `bhrūṃ`, `drūṃ`): velarized `[ɫ/ɹʷ]` blends into the rounded vowel
  //    glide (`[t̪ o ʊ m]` / `[t̪ o m]`) while preserving all 3-4 structural phones (stop + rounded
  //    vowel + nasal coda), keeping `hūṃ`, `oṃ`, and unrelated speech strictly rejected.
  const hasStopLiquidRoundedNasal =
    iastTokens.length >= 4 &&
    /^(?:[ptkbdgṭḍ]h?)$/.test(iastTokens[0]) &&
    (iastTokens[1] === 'r' || iastTokens[1] === 'l') &&
    (iastTokens[2] === 'u' || iastTokens[2] === 'ū' || iastTokens[2] === 'o') &&
    ['ṃ', 'm', 'n', 'ṇ', 'ṅ'].includes(iastTokens[3]);
  const iastAugmented: PronVariant[] = [...iastRawVars];
  if (hasStopLiquidRoundedNasal) {
    const addDarkLiquidAlts = (list: PronVariant[], source: PronSource) => {
      const snapshot = list.slice();
      for (const v of snapshot) {
        if (v.cost > 0.45 || v.phones.length !== 4) continue;
        const [p0, p1, p2, p3] = v.phones;
        if (
          (p1.track === TrackPhone.L || p1.track === TrackPhone.R) &&
          (p2.track === TrackPhone.O || p2.track === TrackPhone.U) &&
          (p3.track === TrackPhone.M || p3.track === TrackPhone.N || p3.track === TrackPhone.NG)
        ) {
          list.push({
            phones: [p0, V_O('o'), V_U('u'), p3],
            cost: v.cost + 0.40 * opts.costScale,
            source,
            text: v.text,
          });
          list.push({
            phones: [p0, p2, p3],
            cost: v.cost + 0.52 * opts.costScale,
            source,
            text: v.text,
          });
          if (p2.track === TrackPhone.U) {
            list.push({
              phones: [p0, V_O('o'), p3],
              cost: v.cost + 0.52 * opts.costScale,
              source,
              text: v.text,
            });
          }
        }
      }
    };
    addDarkLiquidAlts(phoneticAugmented, 'phonetic');
    addDarkLiquidAlts(iastAugmented, 'iast');
  }
  // 5. Unstressed Sanskrit short-`a` central-vowel (*saṃvṛta* [ə/ɤ/ɐ]) realization in 拼读 mode:
  //    IAST compilation already pairs short `a` (`ta`, `ga`, `na`, `ka`, ...) with `SCHWA` (cost 0.10),
  //    but when OnlineReadingStyleDetector locks onto `modern` (`拼读`), `达` (`da`) / `嘎` (`ga`)
  //    previously kept only open `[A]`, falsely flagging natural rapid chanting of `tathāgatāya`
  //    (`tɤ`/`kɤ`/`tə`/`kə`) as `偏音`. Condition strictly on short IAST `'a'` (never long `'ā'`,
  //    `'i'`, `'u'`, `'e'`, `'o'`) so `tɤ` on `ti`/`tā` stays strictly penalized/rejected.
  const hasUnstressedShortA =
    iastTokens.length >= 2 &&
    iastTokens[iastTokens.length - 1] === 'a' &&
    !iastEndsWithAnusvara &&
    !iastEndsWithVisarga;
  if (hasUnstressedShortA) {
    const reducedA = ph(PhoneClass.E, 'a', 'əɤɐa'); // TrackPhone.SCHWA, fine omits front [e]
    const snapshot = phoneticAugmented.slice();
    for (const v of snapshot) {
      if (v.cost > 0.35 || v.phones.length < 2) continue;
      const last = v.phones[v.phones.length - 1];
      if (last.track === TrackPhone.A) {
        phoneticAugmented.push({
          phones: [...v.phones.slice(0, -1), reducedA],
          cost: v.cost + 0.16 * opts.costScale,
          source: 'phonetic',
          text: v.text,
        });
      }
    }
  }
  const iastDedupVars = dedupeByTrack(iastAugmented, MAX_VARIANTS_PER_SOURCE);
  const phoneticRawVars = dedupeByTrack(phoneticAugmented, MAX_VARIANTS_PER_SOURCE);
  const classicalItems: CharItem[] = syl.classicalChars.map((ch, idx) => {
    const ctxPy = syl.classicalPinyins?.[idx];
    if (!ctxPy) return { ch, sub: false };
    const merged = [ctxPy, ...lookup(ch).filter((p) => p !== ctxPy)];
    return { ch, sub: false, pinyins: merged };
  });
  const classicalRawUnfiltered = compileCharSequence(
    classicalItems,
    lookup,
    'classical',
    opts
  ).slice(0, MAX_VARIANTS_PER_SOURCE);

  const primaryPool = [...iastDedupVars, ...phoneticRawVars];
  const primaryIsMultiPhoneOnly =
    primaryPool.some((v) => v.phones.length >= 2) &&
    !primaryPool.some((v) => v.phones.length === 1 && isTrackVowel(v.phones[0].track));
  const classicalRawVars = primaryIsMultiPhoneOnly
    ? classicalRawUnfiltered.filter(
        (v) => !(v.phones.length === 1 && isTrackVowel(v.phones[0].track))
      )
    : classicalRawUnfiltered;

  const variantsBySource: Record<PronSource, PronVariant[]> = {
    iast: iastDedupVars,
    phonetic: dedupeByTrack(phoneticRawVars, MAX_VARIANTS_PER_SOURCE),
    classical: dedupeByTrack(classicalRawVars, MAX_VARIANTS_PER_SOURCE),
  };

  const pool: PronVariant[] = [
    ...iastDedupVars,
    ...phoneticRawVars,
    ...classicalRawVars,
  ].filter((v) => v.phones.length > 0);

  const sourceRank: Record<PronSource, number> = { iast: 0, phonetic: 1, classical: 2 };
  pool.sort((a, b) => a.cost - b.cost || sourceRank[a.source] - sourceRank[b.source]);
  const bySig = new Map<string, PronVariant>();
  const variants: PronVariant[] = [];
  for (const v of pool) {
    const sig = variantSignature(v);
    const existing = bySig.get(sig);
    if (existing) {
      (existing.equivalents ??= []).push(v);
      continue;
    }
    if (variants.length >= opts.maxVariants) continue;
    bySig.set(sig, v);
    variants.push(v);
  }
  return { variants, variantsBySource };
}
