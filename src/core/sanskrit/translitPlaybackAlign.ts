/**
 * src/core/sanskrit/translitPlaybackAlign.ts
 *
 * Aligns Classical Chinese transliteration (`古汉语音译`), custom Modern Mandarin phonetic guides
 * (`梵音拼读`), and verbatim original Siddhaṃ / Devanāgarī strings onto Sanskrit prosodic syllables
 * (`SyllableAnalysis[]`) so EVERY transliteration & script row highlights accurately in real time
 * during 48kHz audio recitation.
 */

import type { SyllableAnalysis } from './prosody';
import {
  devanagariToIast,
  iastToDevanagari,
  iastToSiddham,
  siddhamToIast,
} from './transliterator';

export interface AlignedTranslitToken {
  kind: 'token' | 'separator';
  text: string;
  firstSylIndex: number;
  lastSylIndex: number;
  iastToSpeak: string;
  /** Exact orthographic akṣara IAST when token text is a Siddhaṃ/Devanāgarī akṣara (e.g. `tyu`, `tpa`, `nne`) */
  aksharaIast?: string;
}

export interface AlignedSiddhamSyllableToken {
  /** Orthographic Siddhaṃ akṣara preserving stacked conjuncts (e.g. `𑖨𑖿𑖐𑖯`, `𑖝𑖿𑖝𑖿𑖪𑖺`) */
  siddham: string;
  /** First 1-based syllable index covered by this akṣara */
  sylIndex: number;
  /** Last 1-based syllable index covered (equals `sylIndex` on exact 1:1 alignment) */
  lastSylIndex: number;
  /** Underlying prosodic syllable IAST (preserved for backward compatibility) */
  iast: string;
  /** Exact orthographic IAST of this Siddhaṃ akṣara (e.g. `tyu`, `tpa`, `nne`, `rva`) */
  aksharaIast: string;
  /** Word index from `SyllableAnalysis` */
  wordIndex: number;
  /** Subword index from `SyllableAnalysis` (advances on spaces and compound hyphens) */
  subwordIndex: number;
  /** True when a visual word/compound gap should render immediately before this akṣara */
  needsWordGap: boolean;
  /** Optional daṇḍa before this akṣara */
  dandaBefore?: '|' | '||';
  /** Optional daṇḍa after this akṣara */
  dandaAfter?: '|' | '||';
  /** Index of the primary syllable in the input `syllables` array */
  arrayIdx: number;
}

const SEPARATORS_RE = /^[\s,.;:!?()[\]{}—–\-|｜।॥\u{115C1}-\u{115D7}，。、；：！？「」『』《》〈〉【】·•]+$/u;
const INLINE_NOTE_STICKY_RE = /(?:（(?:[^（）]|（[^（）]*）){1,160}）|\((?:[^()]|\([^()]*\)){1,160}\))/uy;
const PHONETIC_NOTE_MARKER_RE = /(?:二合|三合|四合|引|去聲|上聲|入聲|彈舌|轉舌|切身)/;
const CONJUNCT_ONSET_OR_CODA_RE =
  /(?:kṣ|jñ|pr|phr|tr|thr|dr|dhr|kr|khr|gr|ghr|br|bhr|śr|ṣṭ|st|sp|sk|sv|tv|dv|dhv|nv|sm|sn|sy|ty|dy|dhy|vy|py|my|ny|ry|ly|hy|bhy|kṣm|str|ndr|nt|nd|mb|mp|ṅg|ṅk|ñc|ñj|ṇṭ|ṇḍ|rk|rg|rt|rd|rp|rb|rm|rv|rś|rṣ|rs)/i;

interface ClassicalAtom {
  kind: 'phonetic' | 'separator';
  text: string;
  explicitCombineCount?: number;
}

function detectCombineNoteCount(noteText: string): number | undefined {
  if (noteText.indexOf('四合') !== -1) return 4;
  if (noteText.indexOf('三合') !== -1) return 3;
  if (noteText.indexOf('二合') !== -1) return 2;
  return undefined;
}

function countCodePoints(str: string): number {
  let count = 0;
  for (let i = 0; i < str.length; ) {
    const cp = str.codePointAt(i) ?? 0;
    i += cp > 0xffff ? 2 : 1;
    count++;
  }
  return count;
}

/**
 * Splits a Classical Chinese transliteration line (e.g. `曩莫薩嚩沒䭾冐地薩怛吠毗藥` or
 * `薩怛嚩（二合）野，摩訶`) into codepoint-safe phonetic glyph atoms (keeping inline phonetic
 * notes like `（二合）` / `（二合、彈舌、去聲、引）` attached to their preceding glyph) and
 * punctuation/space separators.
 */
function tokenizeClassicalTranslit(classicalZh: string): ClassicalAtom[] {
  const atoms: ClassicalAtom[] = [];
  const len = classicalZh.length;
  let i = 0;

  while (i < len) {
    const code = classicalZh.charCodeAt(i);
    if (code === 0xff08 /* '（' */ || code === 40 /* '(' */) {
      INLINE_NOTE_STICKY_RE.lastIndex = i;
      const noteMatch = INLINE_NOTE_STICKY_RE.exec(classicalZh);
      if (noteMatch) {
        const noteText = noteMatch[0];
        const noteCpLen = countCodePoints(noteText);
        const last = atoms[atoms.length - 1];
        // Long editorial/colophon notes (>24 chars without phonetic 二合/三合/引 markers) belong as separators,
        // never expanding into fake Sanskrit phonetic glyphs
        const isLongColophonNote =
          noteCpLen > 24 && !PHONETIC_NOTE_MARKER_RE.test(noteText);
        if (last && last.kind === 'phonetic' && !isLongColophonNote) {
          last.text += noteText;
          const combineCount = detectCombineNoteCount(noteText);
          if (combineCount) {
            last.explicitCombineCount = combineCount;
          }
        } else {
          atoms.push({ kind: 'separator', text: noteText });
        }
        i += noteText.length;
        continue;
      }
    }

    const cp = classicalZh.codePointAt(i) ?? 0;
    const step = cp > 0xffff ? 2 : 1;
    const ch = step === 2 ? classicalZh.slice(i, i + 2) : classicalZh[i];
    if (SEPARATORS_RE.test(ch)) {
      const last = atoms[atoms.length - 1];
      if (last && last.kind === 'separator') {
        last.text += ch;
      } else {
        atoms.push({ kind: 'separator', text: ch });
      }
      i += step;
      continue;
    }

    atoms.push({ kind: 'phonetic', text: ch });
    i += step;
  }

  return atoms;
}

/**
 * Coalesces explicit `二合`/`三合`/`四合` annotated character groups into single phonetic
 * atoms when doing so preserves at least `minTargetGroups` phonetic atoms.
 * Supports standard CBETA suffix notation (`娑嚩（二合）`), prefix-char notation (`娑（二合）嚩`),
 * and medial notation (`悉底（三合）哩`).
 */
function coalesceExplicitCombineAtoms(atoms: ClassicalAtom[], minTargetGroups: number): ClassicalAtom[] {
  let phoneticCount = atoms.filter((a) => a.kind === 'phonetic').length;
  if (phoneticCount <= minTargetGroups) return atoms;

  const out: ClassicalAtom[] = [];
  for (let idx = 0; idx < atoms.length; idx++) {
    const atom = atoms[idx];
    if (
      atom.kind === 'phonetic' &&
      atom.explicitCombineCount &&
      atom.explicitCombineCount >= 2
    ) {
      const wantMerge = atom.explicitCombineCount - 1;
      const canMerge = Math.min(wantMerge, phoneticCount - minTargetGroups);
      // Merge up to `canMerge` immediately preceding contiguous phonetic atoms (no intervening separator)
      let actualMerge = 0;
      while (
        actualMerge < canMerge &&
        out.length - 1 - actualMerge >= 0 &&
        out[out.length - 1 - actualMerge].kind === 'phonetic' &&
        !out[out.length - 1 - actualMerge].explicitCombineCount
      ) {
        actualMerge++;
      }
      // If fewer than `canMerge` preceded (e.g. start of line `娑（二合）嚩` or medial `悉底（三合）哩`),
      // merge the remaining `canMerge - actualMerge` contiguous following phonetic atoms forward!
      const remMerge = canMerge - actualMerge;
      let forwardMerge = 0;
      while (
        forwardMerge < remMerge &&
        idx + 1 + forwardMerge < atoms.length &&
        atoms[idx + 1 + forwardMerge].kind === 'phonetic' &&
        !atoms[idx + 1 + forwardMerge].explicitCombineCount
      ) {
        forwardMerge++;
      }
      if (actualMerge > 0 || forwardMerge > 0) {
        const mergedParts = actualMerge > 0 ? out.splice(out.length - actualMerge, actualMerge) : [];
        let combinedText = mergedParts.map((p) => p.text).join('') + atom.text;
        for (let k = 1; k <= forwardMerge; k++) {
          combinedText += atoms[idx + k].text;
        }
        out.push({
          kind: 'phonetic',
          text: combinedText,
          explicitCombineCount: atom.explicitCombineCount,
        });
        phoneticCount -= actualMerge + forwardMerge;
        idx += forwardMerge;
        continue;
      }
    }
    out.push({ ...atom });
  }
  return out;
}

function getSyllableStructureCounts(syl: SyllableAnalysis): {
  onsetLen: number;
  codaLen: number;
  hasModifier: boolean;
} {
  if (Array.isArray(syl.onset) && Array.isArray(syl.coda)) {
    return {
      onsetLen: syl.onset.length,
      codaLen: syl.coda.length,
      hasModifier: Array.isArray(syl.modifiers) && syl.modifiers.length > 0,
    };
  }
  const cleanAlpha = (syl.iast || '')
    .toLowerCase()
    .replace(/[^a-zāīūṛṝḷḹēōṃṁḥṅñṭḍṇśṣ\u0310]/g, '');
  const hasModifier = /[ṃṁḥ\u0310]/.test(cleanAlpha);
  const noMod = cleanAlpha.replace(/m\u0310|[ṃṁḥ\u0310]/g, '');
  const parts = noMod.split(/[aāiīuūṛṝḷḹeēoō]+/);
  const countCons = (s: string) =>
    s ? s.replace(/(?:kh|gh|ch|jh|ṭh|ḍh|th|dh|ph|bh)/g, 'C').length : 0;
  return {
    onsetLen: countCons(parts[0] || ''),
    codaLen: parts.length > 1 ? countCons(parts[parts.length - 1] || '') : 0,
    hasModifier,
  };
}

function scoreSyllableMultiCharPropensity(
  syl: SyllableAnalysis,
  nextSyl?: SyllableAnalysis
): { score: number; naturalMax: number } {
  const raw = (syl.iast || '').toLowerCase();
  const cleanAlpha = raw.replace(/[^a-zāīūṛṝḷḹēōṃṁḥṅñṭḍṇśṣ\u0310]/g, '');
  const { onsetLen, codaLen, hasModifier } = getSyllableStructureCounts(syl);
  const onsetArr = Array.isArray(syl.onset) ? syl.onset : [];
  const codaArr = Array.isArray(syl.coda) ? syl.coda : [];
  const vowel = (syl.vowel || '').toLowerCase();
  const startsWithTrillR = onsetArr.length > 0 ? onsetArr[0] === 'r' : cleanAlpha.startsWith('r');
  const hasVocalicLiquid = /[ṛṝḷḹ]/.test(vowel || cleanAlpha) && onsetLen >= 1;
  const isHomorganicGeminateOnset =
    onsetArr.length === 2 &&
    onsetArr[0].replace(/h$/, '') === onsetArr[1].replace(/h$/, '');

  let score = 0;
  if (onsetLen >= 2) {
    if (isHomorganicGeminateOnset) {
      // Geminate / homorganic aspirate onsets (e.g. `cchā` -> 蹉) are usually 1 Chinese glyph in Tang translit
      score += 1.0;
    } else {
      score += 3.2 + (onsetLen - 2) * 1.8;
    }
  }
  if (hasVocalicLiquid) {
    // Vocalic `C+ṛ/ṝ/ḷ/ḹ` (e.g. `tṛ` -> 底哩, `kṛ` -> 訖㗚, `mṛ` -> 沒㗚, `bhṛ` -> 勃哩) takes 2 glyphs in Tang translit
    score += 3.15;
  }
  if (codaLen >= 1) {
    const firstCoda = codaArr[0] || '';
    const nextOnsetFirst = nextSyl?.onset?.[0] || '';
    const isNasalCoda = codaLen === 1 && /^[nṇñṅm]$/.test(firstCoda);
    const isSarBeforeV =
      codaLen === 1 &&
      firstCoda === 'r' &&
      onsetArr.length === 1 &&
      onsetArr[0] === 's' &&
      vowel === 'a' &&
      nextOnsetFirst === 'v';
    const isEnteringHomorganicStop =
      codaLen === 1 &&
      !syl.isWordEnd &&
      ((firstCoda === 't' && (nextOnsetFirst === 't' || nextOnsetFirst === 'th' || (onsetArr.length === 0 && vowel === 'u'))) ||
        (firstCoda === 'd' && (nextOnsetFirst === 'd' || nextOnsetFirst === 'dh')));
    const isWordFinalStop =
      Boolean(syl.isWordEnd) && codaLen === 1 && /^[ṭḍtdkpgb]$/.test(firstCoda);

    if (isSarBeforeV) {
      // Middle Chinese entering-tone `薩` carries `sar` in 1 glyph before `嚩/婆` (`va`)
      score += 0.5;
    } else if (isNasalCoda) {
      // Native Chinese nasal finals (`滿/巘/禁/緊/善`) carry nasal codas in 1 glyph
      score += 0.65;
    } else if (isEnteringHomorganicStop) {
      // Entering-tone `沒/悉/薩/嗢` absorb homorganic stop codas (`bud-dha`, `sid-dha`, `sat-tva`, `ut-mā`) in 1 glyph
      score += 0.75;
    } else if (isWordFinalStop) {
      // Word-final unassimilated stop codas (`phaṭ` -> 癹吒, `vaṣaṭ` -> 嚩灑吒) take 2 glyphs
      score += 3.3;
    } else if (codaLen === 1 && firstCoda === 'r') {
      // General medial `-r` coda (`pār/tur/gar`) expands less often than heterorganic onsets, `C+ṛ`, or `phaṭ`
      score += 1.35;
    } else {
      // Other obstruent/sibilant codas (`rat` -> 喝囉怛, `duṣ` -> 訥瑟, `svap` -> 娑嚩鉢) span 2+ glyphs
      score += 2.45 + (codaLen - 1) * 1.5;
      if (startsWithTrillR) {
        // Initial trilled `r-` + stop coda (`rat` -> 喝囉怛) uses 2 chars for `r-` + 1 for coda = 3 chars
        score += 1.75;
      }
    }
  }
  if (CONJUNCT_ONSET_OR_CODA_RE.test(cleanAlpha) && onsetLen < 2 && codaLen < 1) {
    score += 1.5;
  }
  if (hasModifier) {
    const isHighLongNasal =
      (vowel === 'ī' || vowel === 'ū') &&
      Boolean(syl.modifiers?.some((m) => m === 'ṃ' || m === 'm\u0310' || m === '\u0310'));
    // High long nasals (`rīṃ` -> 哩寅, `ṇīṃ` -> 抳滛, `trūṃ` -> 豽嚕唵) routinely take a 2nd glyph in Tang translit;
    // plain `-aṃ/-āṃ/-ḥ` (`莫/𫬠/難/藍/釤`) usually fit in 1 glyph unless paired with a conjunct onset (`bhyaḥ` -> 毗藥)
    score += isHighLongNasal ? 2.65 : 1.2;
  }
  if (syl.weight === 'guru') {
    score += 0.35;
  }

  const naturalMax =
    1 +
    Math.max(0, onsetLen - 1) +
    (hasVocalicLiquid ? 1 : 0) +
    codaLen +
    (hasModifier ? 1 : 0) +
    (startsWithTrillR && codaLen >= 1 ? 1 : 0);
  return { score, naturalMax };
}

/**
 * Aligns a Classical Chinese transliteration string onto Sanskrit prosodic syllables so
 * every syllable index highlights the corresponding Chinese transliteration character(s).
 */
export function alignClassicalTranslitToSyllables(
  classicalZh: string,
  syllables: SyllableAnalysis[]
): AlignedTranslitToken[] {
  const trimmed = (classicalZh || '').trim();
  if (!trimmed || syllables.length === 0) return [];

  const S = syllables.length;
  const rawAtoms = tokenizeClassicalTranslit(trimmed);
  const atoms = coalesceExplicitCombineAtoms(rawAtoms, S);
  const phoneticIndices: number[] = [];
  atoms.forEach((a, idx) => {
    if (a.kind === 'phonetic') phoneticIndices.push(idx);
  });

  const G = phoneticIndices.length;
  if (G === 0) {
    if (atoms.length > 0 && atoms.every((a) => a.kind === 'separator')) {
      return atoms.map((a) => ({
        kind: 'separator' as const,
        text: a.text,
        firstSylIndex: -1,
        lastSylIndex: -1,
        iastToSpeak: '',
      }));
    }
    return [
      {
        kind: 'token',
        text: trimmed,
        firstSylIndex: syllables[0].index,
        lastSylIndex: syllables[S - 1].index,
        iastToSpeak: syllables.map((s) => s.iast).join(' '),
      },
    ];
  }

  // Case 1: G >= S -> assign >= 1 Chinese glyph(s) to every Sanskrit syllable
  if (G >= S) {
    const alloc = new Array<number>(S).fill(1);
    let extra = G - S;

    if (extra > 0) {
      // Score each syllable's conjunct/coda/modifier propensity so clusters like `dhvaṃ` (`特吻`),
      // `rīṃ` (`哩寅`), `śrā` (`室囉`), `rat` (`喝囉怛`), and `bhyaḥ` (`毗藥`) receive extra glyphs accurately.
      const props = syllables.map((s, idx) => scoreSyllableMultiCharPropensity(s, syllables[idx + 1]));
      while (extra > 0) {
        let bestIdx = 0;
        let bestScore = -Infinity;
        for (let i = 0; i < S; i++) {
          const addedSoFar = alloc[i] - 1;
          const overCapacity = Math.max(0, alloc[i] - props[i].naturalMax + 1);
          // Steeper diminishing penalty once a syllable already received an extra glyph (and harsher above natural capacity)
          const effective = props[i].score - addedSoFar * 3.4 - overCapacity * 2.5;
          if (effective > bestScore) {
            bestScore = effective;
            bestIdx = i;
          }
        }
        alloc[bestIdx] += 1;
        extra -= 1;
      }
    }

    // Build mapping from atom index -> syllable index
    const atomToSyl = new Map<number, number>();
    let gCursor = 0;
    for (let sIdx = 0; sIdx < S; sIdx++) {
      const count = alloc[sIdx];
      for (let k = 0; k < count && gCursor < G; k++) {
        atomToSyl.set(phoneticIndices[gCursor], sIdx);
        gCursor++;
      }
    }

    const result: AlignedTranslitToken[] = [];
    for (let aIdx = 0; aIdx < atoms.length; aIdx++) {
      const atom = atoms[aIdx];
      if (atom.kind === 'separator') {
        result.push({
          kind: 'separator',
          text: atom.text,
          firstSylIndex: -1,
          lastSylIndex: -1,
          iastToSpeak: '',
        });
        continue;
      }
      const sIdx = atomToSyl.get(aIdx) ?? S - 1;
      const syl = syllables[sIdx];
      const prev = result[result.length - 1];
      if (prev && prev.kind === 'token' && prev.firstSylIndex === syl.index && prev.lastSylIndex === syl.index) {
        prev.text += atom.text;
      } else {
        result.push({
          kind: 'token',
          text: atom.text,
          firstSylIndex: syl.index,
          lastSylIndex: syl.index,
          iastToSpeak: syl.iast,
        });
      }
    }
    return result;
  }

  // Case 2: G < S -> map each syllable proportionally onto the G Chinese glyphs
  const glyphSylRange: Array<{ first: number; last: number; iastParts: string[] }> = Array.from(
    { length: G },
    () => ({ first: Number.POSITIVE_INFINITY, last: -1, iastParts: [] })
  );

  for (let sIdx = 0; sIdx < S; sIdx++) {
    const gIdx = Math.min(G - 1, Math.floor((sIdx * G) / S));
    const syl = syllables[sIdx];
    const slot = glyphSylRange[gIdx];
    if (syl.index < slot.first) slot.first = syl.index;
    if (syl.index > slot.last) slot.last = syl.index;
    slot.iastParts.push(syl.iast);
  }

  const atomToGlyphPos = new Map<number, number>();
  phoneticIndices.forEach((aIdx, gPos) => atomToGlyphPos.set(aIdx, gPos));

  return atoms.map((atom, aIdx) => {
    if (atom.kind === 'separator') {
      return {
        kind: 'separator',
        text: atom.text,
        firstSylIndex: -1,
        lastSylIndex: -1,
        iastToSpeak: '',
      };
    }
    const gPos = atomToGlyphPos.get(aIdx) ?? 0;
    const slot = glyphSylRange[gPos];
    return {
      kind: 'token',
      text: atom.text,
      firstSylIndex: Number.isFinite(slot.first) ? slot.first : syllables[0].index,
      lastSylIndex: slot.last >= 0 ? slot.last : syllables[S - 1].index,
      iastToSpeak: slot.iastParts.join('') || syllables[0].iast,
    };
  });
}

const PAREN_IAST_SEP_RE =
  /^\s*\([a-zA-ZāīūṛṝḷḹēōṅñṭḍṇśṣṃṁḥḻĀĪŪṚṜḶḸĒŌṄÑṬḌṆŚṢṂṀḤḺ\u0310\s'’|/.,;-]+\)\s*$/;
const NUMERIC_OR_NOTE_SEP_RE =
  /^\s*(?:[\d\u0966-\u096F]+[.)、。]?|\(\s*[\d\u0966-\u096F]+\s*\)|（[^（）]*）)\s*$/u;
const WS_TOKEN_SPLIT_RE =
  /(\s*\([a-zA-ZāīūṛṝḷḹēōṅñṭḍṇśṣṃṁḥḻĀĪŪṚṜḶḸĒŌṄÑṬḌṆŚṢṂṀḤḺ\u0310\s'’|/.,;-]+\)|\s*(?:·|\|\||\|+|｜|।+|॥+|[\u{115C1}-\u{115D7}]+)\s*|\s+)/u;

/**
 * Aligns an arbitrary whitespace/word-separated transliteration or script string
 * (such as curated `modernPhoneticZh`, `db-original` Siddhaṃ, or `db-original` Devanāgarī)
 * onto prosodic syllables so playback ALWAYS highlights the active spoken token cleanly.
 */
export function alignWhitespaceTokensToSyllables(
  rawText: string,
  syllables: SyllableAnalysis[]
): AlignedTranslitToken[] {
  const trimmed = (rawText || '').trim();
  if (!trimmed || syllables.length === 0) return [];

  // Keep space-containing parenthesized Latin/IAST annotations (e.g. verse-level fallback
  // `拿摩 布达呀 (namo buddhāya)`) intact as a single separator atom rather than splitting into fake spoken words,
  // treat standalone verse numbers (`1.`, `(123)`, `१`) & spaced fullwidth Chinese parentheticals (`（三身）`)
  // as non-spoken separators, and split on BOTH spaced and unspaced daṇḍa/Siddhaṃ/middot separators.
  const parts = trimmed.split(WS_TOKEN_SPLIT_RE).filter(Boolean);
  const wordPartIndices: number[] = [];
  parts.forEach((p, idx) => {
    if (!SEPARATORS_RE.test(p) && !PAREN_IAST_SEP_RE.test(p) && !NUMERIC_OR_NOTE_SEP_RE.test(p)) {
      wordPartIndices.push(idx);
    }
  });

  if (wordPartIndices.length === 0) return [];

  // Group syllables by orthographic wordIndex (matching whitespace-delimited Sanskrit words)
  const wordGroups: Array<{ firstSylIndex: number; lastSylIndex: number; iast: string }> = [];
  let lastWordKey: number | null = null;
  for (const s of syllables) {
    const wk = s.wordIndex ?? s.subwordIndex ?? s.index;
    const last = wordGroups[wordGroups.length - 1];
    if (last && lastWordKey === wk) {
      last.lastSylIndex = s.index;
      last.iast += s.iast;
    } else {
      lastWordKey = wk;
      wordGroups.push({
        firstSylIndex: s.index,
        lastSylIndex: s.index,
        iast: s.iast,
      });
    }
  }

  const W = wordPartIndices.length;
  const G = wordGroups.length;
  const S = syllables.length;
  const partMapping = new Map<number, { first: number; last: number; iast: string }>();

  if (W === G) {
    for (let i = 0; i < W; i++) {
      partMapping.set(wordPartIndices[i], {
        first: wordGroups[i].firstSylIndex,
        last: wordGroups[i].lastSylIndex,
        iast: wordGroups[i].iast,
      });
    }
  } else if (W >= S) {
    for (let i = 0; i < W; i++) {
      const sIdx = Math.min(S - 1, Math.floor((i * S) / W));
      partMapping.set(wordPartIndices[i], {
        first: syllables[sIdx].index,
        last: syllables[sIdx].index,
        iast: syllables[sIdx].iast,
      });
    }
  } else {
    const buckets: Array<{ first: number; last: number; iastParts: string[] }> = Array.from(
      { length: W },
      () => ({ first: Number.POSITIVE_INFINITY, last: -1, iastParts: [] })
    );
    for (let sIdx = 0; sIdx < S; sIdx++) {
      const wPos = Math.min(W - 1, Math.floor((sIdx * W) / S));
      const syl = syllables[sIdx];
      const b = buckets[wPos];
      if (syl.index < b.first) b.first = syl.index;
      if (syl.index > b.last) b.last = syl.index;
      b.iastParts.push(syl.iast);
    }
    for (let i = 0; i < W; i++) {
      const b = buckets[i];
      partMapping.set(wordPartIndices[i], {
        first: Number.isFinite(b.first) ? b.first : syllables[0].index,
        last: b.last >= 0 ? b.last : syllables[S - 1].index,
        iast: b.iastParts.join('') || syllables[0].iast,
      });
    }
  }

  return parts.map((p, idx) => {
    const mapped = partMapping.get(idx);
    if (!mapped) {
      return {
        kind: 'separator',
        text: p,
        firstSylIndex: -1,
        lastSylIndex: -1,
        iastToSpeak: '',
      };
    }
    return {
      kind: 'token',
      text: p,
      firstSylIndex: mapped.first,
      lastSylIndex: mapped.last,
      iastToSpeak: mapped.iast,
    };
  });
}

/**
 * Matches a single orthographic Siddhaṃ akṣara (`U+11580..U+115FF`):
 * - Independent vowel (`U+11580..U+1158D`, `U+115D8..U+115DB`) or consonant conjunct stack
 *   (`C + Nukta? + (Virāma + C + Nukta?)*`, including post-consonantal vocalic `ḷ`/`ḹ` = `𑖿𑖩𑖴`/`𑖿𑖩𑖵`)
 * - Optional vowel mātrās (`U+115AF..U+115B5`, `U+115B8..U+115BB`, `U+115DC..U+115DD`) and
 *   combining modifiers (Candrabindu `U+115BC`, Anusvāra `U+115BD`, Visarga `U+115BE`)
 * - Optional word-final halanta coda cluster(s) (e.g. `𑖝𑖯𑖦𑖿`, `𑖢𑖿𑖝𑖰𑖨𑖿`, `𑖎𑖴𑖝𑖿𑖭𑖿`, `𑖝𑖯𑖩𑖿𑖼`)
 *   so every Siddhaṃ character unit maps 1:1 to a Sanskrit prosodic syllable without breaking ligatures.
 */
export const SIDDHAM_AKSHARA_RE =
  /[\u{11580}-\u{115AE}\u{115D8}-\u{115DB}]\u{115C0}?(?:\u{115BF}[\u{1158E}-\u{115AE}\u{115D8}-\u{115DB}]\u{115C0}?)*(?:\u{115BF}(?![\u{1158E}-\u{115AE}\u{115D8}-\u{115DB}]))?[\u{115AF}-\u{115BE}\u{115C0}\u{115DC}-\u{115DD}]*(?:[\u{1158E}-\u{115AE}]\u{115C0}?(?:\u{115BF}[\u{1158E}-\u{115AE}]\u{115C0}?)*\u{115BF}(?![\u{1158E}-\u{115AE}\u{115D8}-\u{115DB}])[\u{115BC}-\u{115BE}]*)*/gu;

const HAS_SIDDHAM_LETTER_RE = /[\u{11580}-\u{115B5}\u{115D8}-\u{115DD}]/u;
const SIDDHAM_AKSHARA_RUBY_CACHE = new Map<string, string>();
const SIDDHAM_AKSHARA_RUBY_CACHE_MAX = 4096;

/**
 * Resolves the exact orthographic IAST string to display like Pinyin directly above a single
 * Siddhaṃ akṣara (e.g. `𑖨` -> `ra`, `𑖝𑖿𑖡` -> `tna`, `𑖤𑗜` -> `bu`, `𑖟𑖿𑖠` -> `ddha`,
 * `𑖝𑖿𑖝𑖿𑖪` -> `ttva`). Using `siddhamToIast` on the glyph itself avoids prosodic syllable
 * mismatches where clusters like `rat-na` or `sat-tva` split differently from Siddhaṃ ligatures.
 */
export function resolveSiddhamAksharaIastRuby(
  siddhamGlyph: string,
  fallbackIast?: string
): string {
  const glyph = (siddhamGlyph || '').trim();
  if (!glyph || !HAS_SIDDHAM_LETTER_RE.test(glyph)) {
    return '';
  }

  let converted = SIDDHAM_AKSHARA_RUBY_CACHE.get(glyph);
  if (converted === undefined) {
    converted = siddhamToIast(glyph)
      .replace(/\|+/g, '')
      .replace(/\s+/g, ' ')
      .trim();
    if (SIDDHAM_AKSHARA_RUBY_CACHE.size >= SIDDHAM_AKSHARA_RUBY_CACHE_MAX) {
      SIDDHAM_AKSHARA_RUBY_CACHE.clear();
    }
    SIDDHAM_AKSHARA_RUBY_CACHE.set(glyph, converted);
  }

  if (converted) return converted;
  return (fallbackIast || '').trim();
}

export type SiddhamUpperAscentTier = 'normal' | 'tall' | 'stacked';

/**
 * Tall upper Siddhaṃ vowel/nasal marks that rise significantly above the base
 * headline (`i` 𑖰, `ī` 𑖱, `e` 𑖸, `ai` 𑖹, `o` 𑖺, `au` 𑖻, `candrabindu` 𑖼,
 * `anusvāra` 𑖽, and tall independent vowels `ai`/`au` 𑖋/𑖍).
 */
const SIDDHAM_STACKED_UPPER_RE =
  /(?:[\u{115B0}\u{115B1}\u{115B8}-\u{115BB}\u{1158B}\u{1158C}\u{1158D}][\u{115C0}\u{115DC}\u{115DD}]?[\u{115BC}\u{115BD}])/u;
const SIDDHAM_TALL_UPPER_RE = /[\u{115B0}\u{115B1}\u{115B8}-\u{115BD}\u{1158B}\u{1158D}]/u;

/**
 * Classifies a Siddhaṃ line/akṣara into 3 upper-ascent tiers so Pinyin-style
 * IAST ruby sits snugly just above the character head with a crisp hairline gap:
 * - `'normal'`: standard consonants & side/subjoined vowels (`ā`, `u`, `ū`, `ṛ`)
 * - `'tall'`: single tall upper plumes (`i`, `ī`, `e`, `ai`, `o`, `au`, `ṃ`, `m̐`)
 * - `'stacked'`: upper vowel + nasal mark stacked together (e.g. `smaiṃ`, `vīṃ`, `oṃ`)
 */
export function classifySiddhamUpperTier(siddhamText: string): SiddhamUpperAscentTier {
  if (!siddhamText) return 'normal';
  if (SIDDHAM_STACKED_UPPER_RE.test(siddhamText)) return 'stacked';
  if (SIDDHAM_TALL_UPPER_RE.test(siddhamText)) return 'tall';
  return 'normal';
}

export interface SiddhamIastRubySegment {
  kind: 'akshara' | 'other';
  siddham: string;
  iast: string;
}

/**
 * Splits any Siddhaṃ Unicode string into individual orthographic akṣaras + non-akṣara
 * separators (` `, `𑗂`, `𑗃`, etc.), attaching exact Pinyin-style IAST ruby to every akṣara.
 */
export function annotateSiddhamStringWithIastRuby(
  siddhamText: string
): SiddhamIastRubySegment[] {
  if (!siddhamText || !HAS_SIDDHAM_LETTER_RE.test(siddhamText)) {
    return siddhamText ? [{ kind: 'other', siddham: siddhamText, iast: '' }] : [];
  }

  const out: SiddhamIastRubySegment[] = [];
  let cursor = 0;

  for (const m of siddhamText.matchAll(SIDDHAM_AKSHARA_RE)) {
    const start = m.index ?? 0;
    if (start > cursor) {
      out.push({ kind: 'other', siddham: siddhamText.slice(cursor, start), iast: '' });
    }
    const ak = m[0];
    if (ak) {
      out.push({
        kind: 'akshara',
        siddham: ak,
        iast: resolveSiddhamAksharaIastRuby(ak),
      });
    }
    cursor = start + ak.length;
  }

  if (cursor < siddhamText.length) {
    out.push({ kind: 'other', siddham: siddhamText.slice(cursor), iast: '' });
  }

  return out;
}

/**
 * Builds 1-to-1 orthographic Siddhaṃ akṣara tokens aligned to Sanskrit prosodic syllables.
 * Each subword is transliterated intact via `iastToSiddham` first so stacked conjunct ligatures
 * (`𑖨𑖿𑖐𑖯` for `mār-gā`, `𑖝𑖿𑖝𑖿𑖪𑖺` for `sat-tvo`, `𑖢𑖿𑖝𑖰𑖨𑖿` for `prāp-tir`) stay 100% intact,
 * then sliced on exact Siddhaṃ akṣara boundaries so every character highlights individually
 * in sync with live syllable playback instead of highlighting an entire multi-syllable word at once.
 */
export function buildSiddhamSyllableTokens(
  syllables: SyllableAnalysis[],
  verbatimSiddham?: string
): AlignedSiddhamSyllableToken[] {
  if (syllables.length === 0) return [];

  const subwordGroups: Array<{ key: number; startArrayIdx: number; items: SyllableAnalysis[] }> = [];
  for (let i = 0; i < syllables.length; i++) {
    const syl = syllables[i];
    const swKey = syl.subwordIndex ?? syl.wordIndex ?? syl.index;
    const last = subwordGroups[subwordGroups.length - 1];
    if (last && last.key === swKey) {
      last.items.push(syl);
    } else {
      subwordGroups.push({ key: swKey, startArrayIdx: i, items: [syl] });
    }
  }

  const out: AlignedSiddhamSyllableToken[] = [];

  for (let gIdx = 0; gIdx < subwordGroups.length; gIdx++) {
    const { key: swKey, startArrayIdx, items } = subwordGroups[gIdx];
    const swIast = items.map((s) => s.iast).join('');
    const swSiddham = iastToSiddham(swIast);
    const aksharas = swSiddham
      ? Array.from(swSiddham.matchAll(SIDDHAM_AKSHARA_RE), (m) => m[0])
      : [];

    if (aksharas.length === items.length && aksharas.join('') === swSiddham) {
      for (let j = 0; j < items.length; j++) {
        const syl = items[j];
        out.push({
          siddham: aksharas[j],
          sylIndex: syl.index,
          lastSylIndex: syl.index,
          iast: syl.iast,
          aksharaIast: resolveSiddhamAksharaIastRuby(aksharas[j], syl.iast),
          wordIndex: syl.wordIndex ?? syl.index,
          subwordIndex: swKey,
          needsWordGap: gIdx > 0 && j === 0,
          dandaBefore: syl.dandaBefore,
          dandaAfter: syl.dandaAfter,
          arrayIdx: startArrayIdx + j,
        });
      }
      continue;
    }

    if (aksharas.length > 0) {
      if (aksharas.length >= items.length) {
        for (let k = 0; k < aksharas.length; k++) {
          const sPos = Math.min(items.length - 1, Math.floor((k * items.length) / aksharas.length));
          const syl = items[sPos];
          out.push({
            siddham: aksharas[k],
            sylIndex: syl.index,
            lastSylIndex: syl.index,
            iast: syl.iast,
            aksharaIast: resolveSiddhamAksharaIastRuby(aksharas[k], syl.iast),
            wordIndex: syl.wordIndex ?? syl.index,
            subwordIndex: swKey,
            needsWordGap: gIdx > 0 && k === 0,
            dandaBefore: k === 0 ? items[0].dandaBefore : undefined,
            dandaAfter: k === aksharas.length - 1 ? items[items.length - 1].dandaAfter : undefined,
            arrayIdx: startArrayIdx + sPos,
          });
        }
      } else {
        const buckets: Array<{ first: number; last: number; firstPos: number; iastParts: string[] }> =
          Array.from({ length: aksharas.length }, () => ({
            first: Number.POSITIVE_INFINITY,
            last: -1,
            firstPos: -1,
            iastParts: [],
          }));
        for (let j = 0; j < items.length; j++) {
          const akPos = Math.min(
            aksharas.length - 1,
            Math.floor((j * aksharas.length) / items.length)
          );
          const b = buckets[akPos];
          if (items[j].index < b.first) {
            b.first = items[j].index;
            b.firstPos = j;
          }
          if (items[j].index > b.last) b.last = items[j].index;
          b.iastParts.push(items[j].iast);
        }
        for (let k = 0; k < aksharas.length; k++) {
          const b = buckets[k];
          const primaryPos = b.firstPos >= 0 ? b.firstPos : 0;
          const primary = items[primaryPos];
          const fallbackIast = b.iastParts.join('') || primary.iast;
          out.push({
            siddham: aksharas[k],
            sylIndex: Number.isFinite(b.first) ? b.first : items[0].index,
            lastSylIndex: b.last >= 0 ? b.last : items[items.length - 1].index,
            iast: fallbackIast,
            aksharaIast: resolveSiddhamAksharaIastRuby(aksharas[k], fallbackIast),
            wordIndex: primary.wordIndex ?? primary.index,
            subwordIndex: swKey,
            needsWordGap: gIdx > 0 && k === 0,
            dandaBefore: k === 0 ? items[0].dandaBefore : undefined,
            dandaAfter: k === aksharas.length - 1 ? items[items.length - 1].dandaAfter : undefined,
            arrayIdx: startArrayIdx + primaryPos,
          });
        }
      }
      continue;
    }

    // Defensive fallback if `iastToSiddham` yielded no Siddhaṃ akṣaras
    for (let j = 0; j < items.length; j++) {
      const syl = items[j];
      const fallbackSid = syl.siddham || iastToSiddham(syl.iast);
      out.push({
        siddham: fallbackSid,
        sylIndex: syl.index,
        lastSylIndex: syl.index,
        iast: syl.iast,
        aksharaIast: resolveSiddhamAksharaIastRuby(fallbackSid, syl.iast) || syl.iast,
        wordIndex: syl.wordIndex ?? syl.index,
        subwordIndex: swKey,
        needsWordGap: gIdx > 0 && j === 0,
        dandaBefore: syl.dandaBefore,
        dandaAfter: syl.dandaAfter,
        arrayIdx: startArrayIdx + j,
      });
    }
  }

  // When a mixed/original verse provides verbatim Siddhaṃ (e.g. CBETA `#SD-*` with alternate-U `𑗜`),
  // overlay exact witness akṣaras 1:1 when the akṣara count matches so zero authentic glyphs are altered.
  const trimmedVerbatim = (verbatimSiddham || '').trim();
  if (trimmedVerbatim) {
    const origAks = Array.from(trimmedVerbatim.matchAll(SIDDHAM_AKSHARA_RE), (m) => m[0]);
    if (origAks.length === out.length) {
      for (let i = 0; i < out.length; i++) {
        out[i].siddham = origAks[i];
        out[i].aksharaIast = resolveSiddhamAksharaIastRuby(origAks[i], out[i].iast);
      }
    }
  }

  return out;
}

/**
 * Aligns a verbatim `db-original` Siddhaṃ Unicode string (preserving authentic alternate vowels/mātrās
 * like `𑗜`/`𑗘` and original spacing/daṇḍas) onto Sanskrit prosodic syllables akṣara-by-akṣara,
 * so original Siddhaṃ witnesses also highlight one character at a time during recitation.
 */
export function alignSiddhamAksharasToSyllables(
  rawSiddham: string,
  syllables: SyllableAnalysis[]
): AlignedTranslitToken[] {
  const trimmed = (rawSiddham || '').trim();
  if (!trimmed || syllables.length === 0) return [];

  const parts: Array<{ kind: 'akshara' | 'separator'; text: string }> = [];
  const aksharaPartIndices: number[] = [];
  let cursor = 0;

  for (const m of trimmed.matchAll(SIDDHAM_AKSHARA_RE)) {
    const start = m.index ?? 0;
    if (start > cursor) {
      parts.push({ kind: 'separator', text: trimmed.slice(cursor, start) });
    }
    if (m[0].length > 0) {
      aksharaPartIndices.push(parts.length);
      parts.push({ kind: 'akshara', text: m[0] });
    }
    cursor = start + m[0].length;
  }
  if (cursor < trimmed.length) {
    parts.push({ kind: 'separator', text: trimmed.slice(cursor) });
  }

  const A = aksharaPartIndices.length;
  if (A === 0) {
    return alignWhitespaceTokensToSyllables(trimmed, syllables);
  }

  const S = syllables.length;
  const partMapping = new Map<number, { first: number; last: number; iast: string }>();

  if (A === S) {
    for (let k = 0; k < A; k++) {
      partMapping.set(aksharaPartIndices[k], {
        first: syllables[k].index,
        last: syllables[k].index,
        iast: syllables[k].iast,
      });
    }
  } else if (A > S) {
    for (let k = 0; k < A; k++) {
      const sIdx = Math.min(S - 1, Math.floor((k * S) / A));
      partMapping.set(aksharaPartIndices[k], {
        first: syllables[sIdx].index,
        last: syllables[sIdx].index,
        iast: syllables[sIdx].iast,
      });
    }
  } else {
    const buckets: Array<{ first: number; last: number; iastParts: string[] }> = Array.from(
      { length: A },
      () => ({ first: Number.POSITIVE_INFINITY, last: -1, iastParts: [] })
    );
    for (let sIdx = 0; sIdx < S; sIdx++) {
      const aPos = Math.min(A - 1, Math.floor((sIdx * A) / S));
      const syl = syllables[sIdx];
      const b = buckets[aPos];
      if (syl.index < b.first) b.first = syl.index;
      if (syl.index > b.last) b.last = syl.index;
      b.iastParts.push(syl.iast);
    }
    for (let k = 0; k < A; k++) {
      const b = buckets[k];
      partMapping.set(aksharaPartIndices[k], {
        first: Number.isFinite(b.first) ? b.first : syllables[0].index,
        last: b.last >= 0 ? b.last : syllables[S - 1].index,
        iast: b.iastParts.join('') || syllables[0].iast,
      });
    }
  }

  return parts.map((p, idx) => {
    const mapped = partMapping.get(idx);
    if (!mapped) {
      return {
        kind: 'separator',
        text: p.text,
        firstSylIndex: -1,
        lastSylIndex: -1,
        iastToSpeak: '',
      };
    }
    const akIast = resolveSiddhamAksharaIastRuby(p.text, mapped.iast) || mapped.iast;
    return {
      kind: 'token',
      text: p.text,
      firstSylIndex: mapped.first,
      lastSylIndex: mapped.last,
      iastToSpeak: akIast,
      aksharaIast: akIast,
    };
  });
}

export interface SiddhamSyllableWordGroup {
  key: string;
  dandaBefore?: '|' | '||';
  dandaAfter?: '|' | '||';
  items: Array<{ tok: AlignedSiddhamSyllableToken; flatIdx: number }>;
}

/**
 * Groups 1-to-1 Siddhaṃ akṣara tokens by orthographic subword so multi-syllable words
 * (like `prāptir` or `samudaya`) stay visually intact on a single line without mid-word wrapping,
 * while every individual akṣara inside still highlights one-by-one.
 */
export function groupSiddhamSyllableTokensBySubword(
  tokens: AlignedSiddhamSyllableToken[]
): SiddhamSyllableWordGroup[] {
  const groups: SiddhamSyllableWordGroup[] = [];
  for (let i = 0; i < tokens.length; i++) {
    const tok = tokens[i];
    const last = groups[groups.length - 1];
    const prevTok = last ? last.items[last.items.length - 1].tok : null;
    const canJoinPrev =
      Boolean(last && prevTok) &&
      !tok.needsWordGap &&
      !tok.dandaBefore &&
      !prevTok!.dandaAfter &&
      prevTok!.subwordIndex === tok.subwordIndex;

    if (canJoinPrev && last) {
      last.items.push({ tok, flatIdx: i });
      if (tok.dandaAfter) last.dandaAfter = tok.dandaAfter;
    } else {
      groups.push({
        key: `${tok.subwordIndex}-${i}`,
        dandaBefore: tok.dandaBefore,
        dandaAfter: tok.dandaAfter,
        items: [{ tok, flatIdx: i }],
      });
    }
  }
  return groups;
}

export type GroupedOriginalSiddhamChunk =
  | { kind: 'word'; key: string; items: Array<{ tok: AlignedTranslitToken; flatIdx: number }> }
  | { kind: 'separator'; key: string; text: string };

/**
 * Groups `alignSiddhamAksharasToSyllables` output into intact word chunks separated by
 * whitespace (handled via flex container gap) or visible Siddhaṃ daṇḍa/punctuation tokens.
 */
export function groupAlignedSiddhamTokensByWord(
  tokens: AlignedTranslitToken[]
): GroupedOriginalSiddhamChunk[] {
  const chunks: GroupedOriginalSiddhamChunk[] = [];
  let currentWord: Array<{ tok: AlignedTranslitToken; flatIdx: number }> = [];

  const flushWord = (endIdx: number) => {
    if (currentWord.length > 0) {
      chunks.push({ kind: 'word', key: `w-${currentWord[0].flatIdx}-${endIdx}`, items: currentWord });
      currentWord = [];
    }
  };

  for (let i = 0; i < tokens.length; i++) {
    const tok = tokens[i];
    if (tok.kind === 'separator') {
      flushWord(i);
      const visible = tok.text.trim();
      if (visible) {
        chunks.push({ kind: 'separator', key: `sep-${i}`, text: visible });
      }
    } else {
      currentWord.push({ tok, flatIdx: i });
    }
  }
  flushWord(tokens.length);
  return chunks;
}

export interface AlignedDevanagariSyllableToken {
  /** Orthographic Devanāgarī akṣara preserving stacked conjuncts (e.g. `स्मिन्`, `स्त्यां`, `त्त्वैर्`) */
  devanagari: string;
  /** First 1-based syllable index covered by this akṣara */
  sylIndex: number;
  /** Last 1-based syllable index covered (equals `sylIndex` on exact 1:1 alignment) */
  lastSylIndex: number;
  /** Underlying prosodic syllable IAST (preserved for backward compatibility) */
  iast: string;
  /** Exact orthographic IAST of this Devanāgarī akṣara (e.g. `tyu`, `tpa`, `nne`, `rva`) */
  aksharaIast: string;
  /** Word index from `SyllableAnalysis` */
  wordIndex: number;
  /** Subword index from `SyllableAnalysis` */
  subwordIndex: number;
  /** True when a visual word/compound gap should render immediately before this akṣara */
  needsWordGap: boolean;
  /** Optional daṇḍa before this akṣara */
  dandaBefore?: '|' | '||';
  /** Optional daṇḍa after this akṣara */
  dandaAfter?: '|' | '||';
  /** Index of the primary syllable in the input `syllables` array */
  arrayIdx: number;
}

/**
 * Matches a single orthographic Devanāgarī akṣara (`U+0900..U+097F`):
 * - Sacred Om (`ॐ` U+0950) with optional modifiers
 * - Optional leading avagraha `ऽ` (`U+093D`), followed by an independent vowel or consonant
 *   conjunct stack (`C + Nukta? + (Virāma + (ZWJ|ZWNJ)? + C + Nukta?)*`), including sandhi
 *   elision stacks (`न्ऽआ`, `त्ऽऐ`)
 * - Optional vowel mātrās and combining signs (Candrabindu, Anusvāra, Visarga, Vedic accents)
 * - Optional word-final halant coda cluster(s) (e.g. `स्मिन्`, `वान्`, `त्त्वैर्`, `प्तिर्`, `कृत्स्`)
 */
export const DEVANAGARI_AKSHARA_RE =
  /\u0950[\u0900-\u0903\u0951-\u0954]*|\u093D?(?:[\u0904-\u0914\u0960-\u0961\u0972-\u0977]|[\u0915-\u0939\u0958-\u095F\u0978-\u097F]\u093C?(?:\u094D[\u200C\u200D]?[\u0915-\u0939\u0958-\u095F\u0978-\u097F]\u093C?)*(?:\u094D\u093D[\u0904-\u0914\u0960-\u0961\u0972-\u0977]|\u094D(?![\u0915-\u0939\u0958-\u095F\u0978-\u097F]))?)[\u093A-\u093B\u093E-\u094C\u094E-\u094F\u0955-\u0957\u0962-\u0963\u0900-\u0903\u0951-\u0954]*(?:[\u0915-\u0939\u0958-\u095F\u0978-\u097F]\u093C?(?:\u094D[\u200C\u200D]?[\u0915-\u0939\u0958-\u095F\u0978-\u097F]\u093C?)*\u094D(?![\u0915-\u0939\u0958-\u095F\u0978-\u097F\u093D])[\u0900-\u0903\u0951-\u0954]*)*/gu;

const HAS_DEVANAGARI_LETTER_RE = /[\u0904-\u0939\u0950\u0958-\u0961\u0972-\u097F]/;
const DEVANAGARI_AKSHARA_RUBY_CACHE = new Map<string, string>();
const DEVANAGARI_AKSHARA_RUBY_CACHE_MAX = 4096;

/**
 * Resolves the exact orthographic IAST string for a single Devanāgarī akṣara
 * (e.g. `त्यु` -> `tyu`, `त्प` -> `tpa`, `न्ने` -> `nne`, `र्व` -> `rva`, `ॐ` -> `oṃ`).
 */
export function resolveDevanagariAksharaIastRuby(
  devanagariGlyph: string,
  fallbackIast?: string
): string {
  const glyph = (devanagariGlyph || '').trim();
  if (!glyph || !HAS_DEVANAGARI_LETTER_RE.test(glyph)) {
    return '';
  }

  let converted = DEVANAGARI_AKSHARA_RUBY_CACHE.get(glyph);
  if (converted === undefined) {
    converted = devanagariToIast(glyph)
      .replace(/\|+/g, '')
      .replace(/\s+/g, ' ')
      .trim();
    if (DEVANAGARI_AKSHARA_RUBY_CACHE.size >= DEVANAGARI_AKSHARA_RUBY_CACHE_MAX) {
      DEVANAGARI_AKSHARA_RUBY_CACHE.clear();
    }
    DEVANAGARI_AKSHARA_RUBY_CACHE.set(glyph, converted);
  }

  if (converted) return converted;
  return (fallbackIast || '').trim();
}

export interface DevanagariIastRubySegment {
  kind: 'akshara' | 'other';
  devanagari: string;
  iast: string;
}

/**
 * Splits any Devanāgarī string into individual orthographic akṣaras + separators,
 * attaching exact orthographic IAST to every akṣara.
 */
export function annotateDevanagariStringWithIastRuby(
  devanagariText: string
): DevanagariIastRubySegment[] {
  if (!devanagariText || !HAS_DEVANAGARI_LETTER_RE.test(devanagariText)) {
    return devanagariText ? [{ kind: 'other', devanagari: devanagariText, iast: '' }] : [];
  }

  const out: DevanagariIastRubySegment[] = [];
  let cursor = 0;

  for (const m of devanagariText.matchAll(DEVANAGARI_AKSHARA_RE)) {
    const start = m.index ?? 0;
    if (start > cursor) {
      out.push({ kind: 'other', devanagari: devanagariText.slice(cursor, start), iast: '' });
    }
    const ak = m[0];
    if (ak) {
      out.push({
        kind: 'akshara',
        devanagari: ak,
        iast: resolveDevanagariAksharaIastRuby(ak),
      });
    }
    cursor = start + ak.length;
  }

  if (cursor < devanagariText.length) {
    out.push({ kind: 'other', devanagari: devanagariText.slice(cursor), iast: '' });
  }

  return out;
}

/**
 * Builds 1-to-1 orthographic Devanāgarī akṣara tokens aligned to Sanskrit prosodic syllables.
 * Transliterates each subword intact first so Devanāgarī conjunct ligatures (`स्त्यां`, `त्त्वैर्`)
 * remain unbroken, then slices on exact akṣara boundaries for rainbow correspondence & karaoke.
 */
export function buildDevanagariSyllableTokens(
  syllables: SyllableAnalysis[],
  verbatimDevanagari?: string
): AlignedDevanagariSyllableToken[] {
  if (syllables.length === 0) return [];

  const subwordGroups: Array<{ key: number; startArrayIdx: number; items: SyllableAnalysis[] }> = [];
  for (let i = 0; i < syllables.length; i++) {
    const syl = syllables[i];
    const swKey = syl.subwordIndex ?? syl.wordIndex ?? syl.index;
    const last = subwordGroups[subwordGroups.length - 1];
    if (last && last.key === swKey) {
      last.items.push(syl);
    } else {
      subwordGroups.push({ key: swKey, startArrayIdx: i, items: [syl] });
    }
  }

  const out: AlignedDevanagariSyllableToken[] = [];

  for (let gIdx = 0; gIdx < subwordGroups.length; gIdx++) {
    const { key: swKey, startArrayIdx, items } = subwordGroups[gIdx];
    const swIast = items.map((s) => s.iast).join('');
    const swDeva = iastToDevanagari(swIast);
    const aksharas = swDeva
      ? Array.from(swDeva.matchAll(DEVANAGARI_AKSHARA_RE), (m) => m[0])
      : [];

    if (aksharas.length === items.length && aksharas.join('') === swDeva) {
      for (let j = 0; j < items.length; j++) {
        const syl = items[j];
        out.push({
          devanagari: aksharas[j],
          sylIndex: syl.index,
          lastSylIndex: syl.index,
          iast: syl.iast,
          aksharaIast: resolveDevanagariAksharaIastRuby(aksharas[j], syl.iast),
          wordIndex: syl.wordIndex ?? syl.index,
          subwordIndex: swKey,
          needsWordGap: gIdx > 0 && j === 0,
          dandaBefore: syl.dandaBefore,
          dandaAfter: syl.dandaAfter,
          arrayIdx: startArrayIdx + j,
        });
      }
      continue;
    }

    if (aksharas.length > 0) {
      if (aksharas.length >= items.length) {
        for (let k = 0; k < aksharas.length; k++) {
          const sPos = Math.min(items.length - 1, Math.floor((k * items.length) / aksharas.length));
          const syl = items[sPos];
          out.push({
            devanagari: aksharas[k],
            sylIndex: syl.index,
            lastSylIndex: syl.index,
            iast: syl.iast,
            aksharaIast: resolveDevanagariAksharaIastRuby(aksharas[k], syl.iast),
            wordIndex: syl.wordIndex ?? syl.index,
            subwordIndex: swKey,
            needsWordGap: gIdx > 0 && k === 0,
            dandaBefore: k === 0 ? items[0].dandaBefore : undefined,
            dandaAfter: k === aksharas.length - 1 ? items[items.length - 1].dandaAfter : undefined,
            arrayIdx: startArrayIdx + sPos,
          });
        }
      } else {
        const buckets: Array<{ first: number; last: number; firstPos: number; iastParts: string[] }> =
          Array.from({ length: aksharas.length }, () => ({
            first: Number.POSITIVE_INFINITY,
            last: -1,
            firstPos: -1,
            iastParts: [],
          }));
        for (let j = 0; j < items.length; j++) {
          const akPos = Math.min(
            aksharas.length - 1,
            Math.floor((j * aksharas.length) / items.length)
          );
          const b = buckets[akPos];
          if (items[j].index < b.first) {
            b.first = items[j].index;
            b.firstPos = j;
          }
          if (items[j].index > b.last) b.last = items[j].index;
          b.iastParts.push(items[j].iast);
        }
        for (let k = 0; k < aksharas.length; k++) {
          const b = buckets[k];
          const primaryPos = b.firstPos >= 0 ? b.firstPos : 0;
          const primary = items[primaryPos];
          const fallbackIast = b.iastParts.join('') || primary.iast;
          out.push({
            devanagari: aksharas[k],
            sylIndex: Number.isFinite(b.first) ? b.first : items[0].index,
            lastSylIndex: b.last >= 0 ? b.last : items[items.length - 1].index,
            iast: fallbackIast,
            aksharaIast: resolveDevanagariAksharaIastRuby(aksharas[k], fallbackIast),
            wordIndex: primary.wordIndex ?? primary.index,
            subwordIndex: swKey,
            needsWordGap: gIdx > 0 && k === 0,
            dandaBefore: k === 0 ? items[0].dandaBefore : undefined,
            dandaAfter: k === aksharas.length - 1 ? items[items.length - 1].dandaAfter : undefined,
            arrayIdx: startArrayIdx + primaryPos,
          });
        }
      }
      continue;
    }

    for (let j = 0; j < items.length; j++) {
      const syl = items[j];
      const fallbackDeva = syl.devanagari || iastToDevanagari(syl.iast);
      out.push({
        devanagari: fallbackDeva,
        sylIndex: syl.index,
        lastSylIndex: syl.index,
        iast: syl.iast,
        aksharaIast: resolveDevanagariAksharaIastRuby(fallbackDeva, syl.iast) || syl.iast,
        wordIndex: syl.wordIndex ?? syl.index,
        subwordIndex: swKey,
        needsWordGap: gIdx > 0 && j === 0,
        dandaBefore: syl.dandaBefore,
        dandaAfter: syl.dandaAfter,
        arrayIdx: startArrayIdx + j,
      });
    }
  }

  const trimmedVerbatim = (verbatimDevanagari || '').trim();
  if (trimmedVerbatim) {
    const origAks = Array.from(trimmedVerbatim.matchAll(DEVANAGARI_AKSHARA_RE), (m) => m[0]);
    if (origAks.length === out.length) {
      for (let i = 0; i < out.length; i++) {
        out[i].devanagari = origAks[i];
        out[i].aksharaIast = resolveDevanagariAksharaIastRuby(origAks[i], out[i].iast);
      }
    }
  }

  return out;
}

/**
 * Aligns a verbatim `db-original` Devanāgarī Unicode string onto Sanskrit prosodic syllables
 * akṣara-by-akṣara while preserving original spacing, daṇḍas, and punctuation losslessly.
 */
export function alignDevanagariAksharasToSyllables(
  rawDevanagari: string,
  syllables: SyllableAnalysis[]
): AlignedTranslitToken[] {
  const trimmed = (rawDevanagari || '').trim();
  if (!trimmed || syllables.length === 0) return [];

  const parts: Array<{ kind: 'akshara' | 'separator'; text: string }> = [];
  const aksharaPartIndices: number[] = [];
  let cursor = 0;

  for (const m of trimmed.matchAll(DEVANAGARI_AKSHARA_RE)) {
    const start = m.index ?? 0;
    if (start > cursor) {
      parts.push({ kind: 'separator', text: trimmed.slice(cursor, start) });
    }
    if (m[0].length > 0) {
      aksharaPartIndices.push(parts.length);
      parts.push({ kind: 'akshara', text: m[0] });
    }
    cursor = start + m[0].length;
  }
  if (cursor < trimmed.length) {
    parts.push({ kind: 'separator', text: trimmed.slice(cursor) });
  }

  const A = aksharaPartIndices.length;
  if (A === 0) {
    return alignWhitespaceTokensToSyllables(trimmed, syllables);
  }

  const S = syllables.length;
  const partMapping = new Map<number, { first: number; last: number; iast: string }>();

  if (A === S) {
    for (let k = 0; k < A; k++) {
      partMapping.set(aksharaPartIndices[k], {
        first: syllables[k].index,
        last: syllables[k].index,
        iast: syllables[k].iast,
      });
    }
  } else if (A > S) {
    for (let k = 0; k < A; k++) {
      const sIdx = Math.min(S - 1, Math.floor((k * S) / A));
      partMapping.set(aksharaPartIndices[k], {
        first: syllables[sIdx].index,
        last: syllables[sIdx].index,
        iast: syllables[sIdx].iast,
      });
    }
  } else {
    const buckets: Array<{ first: number; last: number; iastParts: string[] }> = Array.from(
      { length: A },
      () => ({ first: Number.POSITIVE_INFINITY, last: -1, iastParts: [] })
    );
    for (let sIdx = 0; sIdx < S; sIdx++) {
      const aPos = Math.min(A - 1, Math.floor((sIdx * A) / S));
      const syl = syllables[sIdx];
      const b = buckets[aPos];
      if (syl.index < b.first) b.first = syl.index;
      if (syl.index > b.last) b.last = syl.index;
      b.iastParts.push(syl.iast);
    }
    for (let k = 0; k < A; k++) {
      const b = buckets[k];
      partMapping.set(aksharaPartIndices[k], {
        first: Number.isFinite(b.first) ? b.first : syllables[0].index,
        last: b.last >= 0 ? b.last : syllables[S - 1].index,
        iast: b.iastParts.join('') || syllables[0].iast,
      });
    }
  }

  return parts.map((p, idx) => {
    const mapped = partMapping.get(idx);
    if (!mapped) {
      return {
        kind: 'separator',
        text: p.text,
        firstSylIndex: -1,
        lastSylIndex: -1,
        iastToSpeak: '',
      };
    }
    return {
      kind: 'token',
      text: p.text,
      firstSylIndex: mapped.first,
      lastSylIndex: mapped.last,
      iastToSpeak: mapped.iast,
    };
  });
}

const IAST_GLOSS_ITEM_RE =
  /([a-zA-ZāīūṛṝḷḹēōṅñṭḍṇśṣṃṁḥḻĀĪŪṚṜḶḸĒŌṄÑṬḌṆŚṢṂṀḤḺ\u0310'’-]{1,40})\s*(\((?:[^()]|\([^()]*\)){1,180}\)|（(?:[^（）]|（[^（）]*）){1,180}）)/gu;
const HAS_CJK_RE = /[\u3400-\u9FFF\uF900-\uFAFF]/;
const HOMAGE_MEANING_RE = /^(?:(嗡(?:（[^）]*）)?[！!]\s*))?(归命顶礼)(.+?)([！!。]?)$/u;

function normalizeIastAlignmentKey(raw: string): string {
  const cleaned = raw
    .toLowerCase()
    .normalize('NFC')
    .replace(/['’\-.,;:!?|｜।॥\s]/g, '')
    .replace(/ṁ/g, 'ṃ');
  return cleaned === 'om' ? 'oṃ' : cleaned;
}

function splitTopLevelByDelimiter(
  text: string,
  isDelimiter: (ch: string) => boolean
): Array<{ kind: 'segment' | 'sep'; text: string }> {
  const out: Array<{ kind: 'segment' | 'sep'; text: string }> = [];
  let buf = '';
  let depth = 0;

  for (const ch of Array.from(text)) {
    if (ch === '（' || ch === '(' || ch === '「' || ch === '『') {
      depth++;
      buf += ch;
    } else if (ch === '）' || ch === ')' || ch === '」' || ch === '』') {
      depth = Math.max(0, depth - 1);
      buf += ch;
    } else if (depth === 0 && isDelimiter(ch)) {
      if (buf) {
        out.push({ kind: 'segment', text: buf });
        buf = '';
      }
      const prev = out[out.length - 1];
      if (prev && prev.kind === 'sep') {
        prev.text += ch;
      } else {
        out.push({ kind: 'sep', text: ch });
      }
    } else {
      buf += ch;
    }
  }
  if (buf) {
    out.push({ kind: 'segment', text: buf });
  }
  return out;
}

/**
 * Aligns structured Chinese meaning glosses (`释义`) onto Sanskrit prosodic syllables ONLY
 * when an exact, lossless structural correspondence exists:
 * 1. Explicit `iast(gloss)` sequences (e.g. `悉昙字门总持：ṣṭa(六度满行清净)、sarva(一切、普皆遍满)...`)
 * 2. Homage clause formulas (`[嗡！]归命顶礼<word1>·<word2>...！`) matching word count 1-to-1
 * 3. Word-by-word comma/semicolon glosses matching exact Sanskrit word or subword count
 *
 * Returns `[]` for free-translation prose so unaligned meanings never highlight misleading slices.
 */
export function alignMeaningToSyllables(
  meaningZh: string,
  syllables: SyllableAnalysis[]
): AlignedTranslitToken[] {
  const raw = meaningZh || '';
  if (!raw.trim() || syllables.length === 0) return [];

  interface SylGroup {
    firstArrIdx: number;
    lastArrIdx: number;
    firstSylIndex: number;
    lastSylIndex: number;
    iast: string;
    normKey: string;
  }

  const buildGroups = (bySubword: boolean): SylGroup[] => {
    const groups: SylGroup[] = [];
    let lastKey: number | null = null;
    for (let i = 0; i < syllables.length; i++) {
      const syl = syllables[i];
      const key = bySubword
        ? (syl.subwordIndex ?? syl.wordIndex ?? syl.index)
        : (syl.wordIndex ?? syl.subwordIndex ?? syl.index);
      const prev = groups[groups.length - 1];
      if (prev && lastKey === key) {
        prev.lastArrIdx = i;
        prev.lastSylIndex = syl.index;
        prev.iast += syl.iast;
        prev.normKey = normalizeIastAlignmentKey(prev.iast);
      } else {
        lastKey = key;
        groups.push({
          firstArrIdx: i,
          lastArrIdx: i,
          firstSylIndex: syl.index,
          lastSylIndex: syl.index,
          iast: syl.iast,
          normKey: normalizeIastAlignmentKey(syl.iast),
        });
      }
    }
    return groups;
  };

  const wordGroups = buildGroups(false);
  const subwordGroups = buildGroups(true);
  const normSylKeys = syllables.map((s) => normalizeIastAlignmentKey(s.iast));

  // Mode 1: Explicit `iast(gloss)` items (e.g. `悉昙字门总持：ṣṭa(六度满行清净)、sarva(...)`)
  const explicitMatches: Array<{
    start: number;
    end: number;
    fullText: string;
    normKey: string;
  }> = [];
  for (const m of raw.matchAll(IAST_GLOSS_ITEM_RE)) {
    const fullText = m[0];
    const iastKey = m[1];
    const parenPart = m[2];
    if (!HAS_CJK_RE.test(parenPart)) continue;
    const normKey = normalizeIastAlignmentKey(iastKey);
    if (!normKey) continue;
    const start = m.index ?? 0;
    explicitMatches.push({
      start,
      end: start + fullText.length,
      fullText,
      normKey,
    });
  }

  if (explicitMatches.length > 0) {
    const out: AlignedTranslitToken[] = [];
    let strCursor = 0;
    let sylCursor = 0;
    let matchedCount = 0;

    const findMatchFrom = (
      normKey: string,
      fromSyl: number
    ): { firstArr: number; lastArr: number; iast: string } | null => {
      for (const wg of wordGroups) {
        if (wg.firstArrIdx >= fromSyl && wg.normKey === normKey) {
          return { firstArr: wg.firstArrIdx, lastArr: wg.lastArrIdx, iast: wg.iast };
        }
      }
      for (const sw of subwordGroups) {
        if (sw.firstArrIdx >= fromSyl && sw.normKey === normKey) {
          return { firstArr: sw.firstArrIdx, lastArr: sw.lastArrIdx, iast: sw.iast };
        }
      }
      for (let i = fromSyl; i < syllables.length; i++) {
        let acc = '';
        let iastAcc = '';
        const maxSpan = Math.min(syllables.length, i + 6);
        for (let j = i; j < maxSpan; j++) {
          acc += normSylKeys[j];
          iastAcc += syllables[j].iast;
          if (acc === normKey) {
            return { firstArr: i, lastArr: j, iast: iastAcc };
          }
          if (acc.length >= normKey.length) break;
        }
      }
      return null;
    };

    for (const item of explicitMatches) {
      const hit = findMatchFrom(item.normKey, sylCursor);
      if (!hit) continue;
      if (item.start > strCursor) {
        out.push({
          kind: 'separator',
          text: raw.slice(strCursor, item.start),
          firstSylIndex: -1,
          lastSylIndex: -1,
          iastToSpeak: '',
        });
      }
      out.push({
        kind: 'token',
        text: item.fullText,
        firstSylIndex: syllables[hit.firstArr].index,
        lastSylIndex: syllables[hit.lastArr].index,
        iastToSpeak: hit.iast,
      });
      strCursor = item.end;
      sylCursor = hit.lastArr + 1;
      matchedCount++;
    }

    if (matchedCount > 0) {
      if (strCursor < raw.length) {
        out.push({
          kind: 'separator',
          text: raw.slice(strCursor),
          firstSylIndex: -1,
          lastSylIndex: -1,
          iastToSpeak: '',
        });
      }
      return out;
    }
  }

  // Mode 2: Homage formula (`[嗡！]归命顶礼<w1>·<w2>...！`)
  const homageMatch = raw.match(HOMAGE_MEANING_RE);
  if (homageMatch && !/[，,；;]/.test(homageMatch[3])) {
    const omPart = homageMatch[1] || '';
    const homageVerb = homageMatch[2];
    const body = homageMatch[3];
    const trailingPunct = homageMatch[4] || '';

    const hasOmPrefix = omPart.length > 0;
    const expectedPrefixWords = hasOmPrefix ? 2 : 1;
    const omWordOk = !hasOmPrefix || wordGroups[0]?.normKey === 'oṃ';
    const namoWord = wordGroups[hasOmPrefix ? 1 : 0]?.normKey || '';
    const namoWordOk = /^(?:namo|namaḥ|nama|namas)$/.test(namoWord);

    if (omWordOk && namoWordOk) {
      const bodyPieces = splitTopLevelByDelimiter(body, (ch) => ch === '·');
      const bodySegs = bodyPieces.filter((p) => p.kind === 'segment' && p.text.trim().length > 0);
      const targetGroups =
        expectedPrefixWords + bodySegs.length === wordGroups.length
          ? wordGroups
          : expectedPrefixWords + bodySegs.length === subwordGroups.length
            ? subwordGroups
            : null;

      if (targetGroups && bodySegs.length >= 1) {
        const out: AlignedTranslitToken[] = [];
        let gIdx = 0;
        if (hasOmPrefix) {
          const g = targetGroups[gIdx++];
          out.push({
            kind: 'token',
            text: omPart,
            firstSylIndex: g.firstSylIndex,
            lastSylIndex: g.lastSylIndex,
            iastToSpeak: g.iast,
          });
        }
        {
          const g = targetGroups[gIdx++];
          out.push({
            kind: 'token',
            text: homageVerb,
            firstSylIndex: g.firstSylIndex,
            lastSylIndex: g.lastSylIndex,
            iastToSpeak: g.iast,
          });
        }
        for (const piece of bodyPieces) {
          if (piece.kind === 'sep' || !piece.text.trim()) {
            out.push({
              kind: 'separator',
              text: piece.text,
              firstSylIndex: -1,
              lastSylIndex: -1,
              iastToSpeak: '',
            });
          } else {
            const g = targetGroups[gIdx++];
            out.push({
              kind: 'token',
              text: piece.text,
              firstSylIndex: g.firstSylIndex,
              lastSylIndex: g.lastSylIndex,
              iastToSpeak: g.iast,
            });
          }
        }
        if (trailingPunct) {
          out.push({
            kind: 'separator',
            text: trailingPunct,
            firstSylIndex: -1,
            lastSylIndex: -1,
            iastToSpeak: '',
          });
        }
        return out;
      }
    }
  }

  // Mode 3: Word-by-word comma/semicolon glosses matching exact Sanskrit word or subword count
  const rawPieces = splitTopLevelByDelimiter(
    raw,
    (ch) => ch === '，' || ch === ',' || ch === '；' || ch === ';'
  );
  const pieces: Array<{ kind: 'segment' | 'sep'; text: string }> = [];
  for (let i = 0; i < rawPieces.length; i++) {
    const p = rawPieces[i];
    if (i === 0 && p.kind === 'segment') {
      const omBang = p.text.match(/^(嗡(?:（[^）]*）)?[！!])(\s*)(.+)$/u);
      if (omBang && wordGroups[0]?.normKey === 'oṃ') {
        pieces.push({ kind: 'segment', text: omBang[1] });
        if (omBang[2]) pieces.push({ kind: 'sep', text: omBang[2] });
        pieces.push({ kind: 'segment', text: omBang[3] });
        continue;
      }
    }
    pieces.push(p);
  }

  const nonEmptySegs = pieces.filter((p) => p.kind === 'segment' && p.text.trim().length > 0);
  if (nonEmptySegs.length >= 2) {
    const targetGroups =
      nonEmptySegs.length === wordGroups.length
        ? wordGroups
        : nonEmptySegs.length === subwordGroups.length
          ? subwordGroups
          : null;

    if (targetGroups) {
      let gIdx = 0;
      return pieces.map((p) => {
        if (p.kind === 'sep' || !p.text.trim()) {
          return {
            kind: 'separator' as const,
            text: p.text,
            firstSylIndex: -1,
            lastSylIndex: -1,
            iastToSpeak: '',
          };
        }
        const g = targetGroups[gIdx++];
        return {
          kind: 'token' as const,
          text: p.text,
          firstSylIndex: g.firstSylIndex,
          lastSylIndex: g.lastSylIndex,
          iastToSpeak: g.iast,
        };
      });
    }
  }

  return [];
}
