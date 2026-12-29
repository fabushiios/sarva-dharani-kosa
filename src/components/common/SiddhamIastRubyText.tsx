import React from 'react';
import {
  annotateSiddhamStringWithIastRuby,
  classifySiddhamUpperTier,
  resolveSiddhamAksharaIastRuby,
  type SiddhamIastRubySegment,
  type SiddhamUpperAscentTier,
} from '../../core/sanskrit/translitPlaybackAlign';
import {
  mapAksharaIastSequenceToPhonetics,
  type AksharaPhoneticInput,
} from '../../core/sanskrit/phoneticMapperCore';
import { PhoneticText } from './PhoneticText';

export interface SiddhamAksharaRubyProps {
  glyph: string;
  fallbackIast?: string;
  enabled: boolean;
  className?: string;
}

/**
 * Renders a single Siddhaṃ akṣara with its orthographic IAST positioned directly
 * above the character's head like Pinyin (`<ruby>` + `<rt>`).
 */
export const SiddhamAksharaRuby: React.FC<SiddhamAksharaRubyProps> = React.memo(
  ({ glyph, fallbackIast, enabled, className }) => {
    if (!enabled) {
      return <>{glyph}</>;
    }
    const rubyIast = resolveSiddhamAksharaIastRuby(glyph, fallbackIast);
    if (!rubyIast) {
      return <>{glyph}</>;
    }
    return (
      <ruby className={className ? `siddham-iast-ruby ${className}` : 'siddham-iast-ruby'}>
        <span className="siddham-ruby-base">{glyph}</span>
        <rt className="siddham-iast-rt">{rubyIast}</rt>
      </ruby>
    );
  }
);

SiddhamAksharaRuby.displayName = 'SiddhamAksharaRuby';

export interface SiddhamRubyPhoneticSegment extends SiddhamIastRubySegment {
  modernZh: string;
}

const PAUSE_SEPARATOR_RE = /[𑗂𑗃|｜।॥,.;:!?]/;
const MAX_RUBY_PHONETIC_CACHE = 4096;
const rubyPhoneticCache = new Map<string, readonly SiddhamRubyPhoneticSegment[]>();

/**
 * Annotates a Siddhaṃ Unicode string into orthographic akṣaras with both exact IAST
 * and 1-to-1 playback-identical Modern Mandarin phonetics (`modernZh`), preserving
 * word boundaries, subword continuity, pause cues, and Pāṇini 8.4.58 assimilation.
 */
export function annotateSiddhamStringWithRubyAndPhonetics(
  text: string
): readonly SiddhamRubyPhoneticSegment[] {
  if (!text) return [];
  const cached = rubyPhoneticCache.get(text);
  if (cached) return cached;

  const baseSegments = annotateSiddhamStringWithIastRuby(text);
  if (baseSegments.length === 0) return [];

  const akSegIndices: number[] = [];
  const inputs: AksharaPhoneticInput[] = [];

  for (let i = 0; i < baseSegments.length; i++) {
    const seg = baseSegments[i];
    if (seg.kind === 'akshara' && seg.iast) {
      const prevIsAk = i > 0 && baseSegments[i - 1].kind === 'akshara' && Boolean(baseSegments[i - 1].iast);
      const nextIsAk =
        i + 1 < baseSegments.length &&
        baseSegments[i + 1].kind === 'akshara' &&
        Boolean(baseSegments[i + 1].iast);
      const isWordStart = !prevIsAk;
      const isWordEnd = !nextIsAk;
      const sameSubwordNext = nextIsAk;
      const acrossPauseNext =
        isWordEnd &&
        (i === baseSegments.length - 1 || PAUSE_SEPARATOR_RE.test(baseSegments[i + 1].siddham));

      akSegIndices.push(i);
      inputs.push({
        iast: seg.iast,
        isWordStart,
        isWordEnd,
        sameSubwordNext,
        acrossPauseNext,
      });
    }
  }

  const mapped = inputs.length > 0 ? mapAksharaIastSequenceToPhonetics(inputs) : [];
  const phoneticBySegIdx = new Map<number, string>();
  for (let k = 0; k < akSegIndices.length; k++) {
    phoneticBySegIdx.set(akSegIndices[k], mapped[k]?.modernZh || '');
  }

  const out: SiddhamRubyPhoneticSegment[] = baseSegments.map((seg, i) => ({
    ...seg,
    modernZh: phoneticBySegIdx.get(i) || '',
  }));

  if (rubyPhoneticCache.size >= MAX_RUBY_PHONETIC_CACHE) {
    const oldestKey = rubyPhoneticCache.keys().next().value;
    if (typeof oldestKey === 'string') {
      rubyPhoneticCache.delete(oldestKey);
    }
  }
  rubyPhoneticCache.set(text, out);
  return out;
}

export interface SiddhamStringRubyProps {
  text: string;
  /** Whether Pinyin-style IAST `<rt>` is rendered directly above each Siddhaṃ akṣara */
  enabled: boolean;
  /** Optional: render shrunken Modern Mandarin phonetic (`拼读`) directly below each Siddhaṃ akṣara, matching playback stage */
  showPhoneticSub?: boolean;
  className?: string;
  /** Optional override for line-level upper-ascent tier */
  upperTier?: SiddhamUpperAscentTier;
}

const MAX_UNBREAKABLE_RUBY_WORD_AKSHARAS = 7;

/**
 * Splits any Siddhaṃ Unicode string into individual orthographic akṣaras and
 * renders Pinyin-style IAST `<rt>` directly above each Siddhaṃ character and/or
 * shrunken Modern Mandarin phonetics (`拼读`) directly below each character.
 * Contiguous akṣara runs of normal Sanskrit word length (2–7 akṣaras) are grouped
 * inside `.siddham-ruby-word` (`white-space: nowrap`) so narrow drawers never orphan
 * a single syllable mid-word (e.g. `a` | `nā ga te`), while ultra-long samāsa
 * compounds (> 7 akṣaras) remain free to wrap without horizontal overflow.
 */
export const SiddhamStringRuby: React.FC<SiddhamStringRubyProps> = React.memo(
  ({ text, enabled, showPhoneticSub = false, className, upperTier }) => {
    if ((!enabled && !showPhoneticSub) || !text) {
      return <>{text}</>;
    }
    const segments: readonly (SiddhamIastRubySegment & { modernZh?: string })[] = showPhoneticSub
      ? annotateSiddhamStringWithRubyAndPhonetics(text)
      : annotateSiddhamStringWithIastRuby(text);
    if (segments.length === 0) {
      return <>{text}</>;
    }
    const resolvedTier = upperTier ?? classifySiddhamUpperTier(text);
    const rubyClass = className ? `siddham-iast-ruby ${className}` : 'siddham-iast-ruby';

    const content: React.ReactNode[] = [];
    let idx = 0;
    while (idx < segments.length) {
      const seg = segments[idx];
      if (seg.kind === 'akshara' && seg.iast) {
        const runStart = idx;
        while (
          idx < segments.length &&
          segments[idx].kind === 'akshara' &&
          Boolean(segments[idx].iast)
        ) {
          idx++;
        }
        const runLen = idx - runStart;
        const rubies: React.ReactNode[] = [];
        for (let j = runStart; j < idx; j++) {
          const ak = segments[j];
          if (showPhoneticSub) {
            const subZh = ak.modernZh || '';
            rubies.push(
              <span
                key={j}
                className={`siddham-ruby-cell has-phonetic-sub${enabled ? '' : ' is-phonetic-only-sub'}`}
              >
                {enabled ? (
                  <ruby className={rubyClass}>
                    <span className="siddham-ruby-base">{ak.siddham}</span>
                    <rt className="siddham-iast-rt">{ak.iast}</rt>
                  </ruby>
                ) : (
                  <span className="siddham-ruby-base">{ak.siddham}</span>
                )}
                {subZh ? (
                  <span className="siddham-phonetic-sub" aria-hidden="true">
                    <PhoneticText text={subZh} />
                  </span>
                ) : null}
              </span>
            );
          } else {
            rubies.push(
              <ruby key={j} className={rubyClass}>
                <span className="siddham-ruby-base">{ak.siddham}</span>
                <rt className="siddham-iast-rt">{ak.iast}</rt>
              </ruby>
            );
          }
        }
        if (runLen >= 2 && runLen <= MAX_UNBREAKABLE_RUBY_WORD_AKSHARAS) {
          content.push(
            <span key={`w-${runStart}`} className="siddham-ruby-word">
              {rubies}
            </span>
          );
        } else if (runLen > MAX_UNBREAKABLE_RUBY_WORD_AKSHARAS) {
          // Keep ultra-long samāsa compounds wrappable in the middle while preventing
          // lonely 1-akṣara orphans at the leading/trailing edge (e.g. `tī | tā nā ga ta...`).
          content.push(
            <span key={`w-head-${runStart}`} className="siddham-ruby-word">
              {rubies.slice(0, 2)}
            </span>,
            ...rubies.slice(2, runLen - 2),
            <span key={`w-tail-${runStart}`} className="siddham-ruby-word">
              {rubies.slice(runLen - 2)}
            </span>
          );
        } else {
          content.push(...rubies);
        }
      } else {
        content.push(<React.Fragment key={idx}>{seg.siddham}</React.Fragment>);
        idx++;
      }
    }

    if (resolvedTier === 'normal') {
      return <>{content}</>;
    }
    return (
      <span className="siddham-ruby-tier-scope" data-siddham-upper-tier={resolvedTier}>
        {content}
      </span>
    );
  }
);

SiddhamStringRuby.displayName = 'SiddhamStringRuby';
