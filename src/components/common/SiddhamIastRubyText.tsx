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
import { iastToDevanagari, iastToIpa } from '../../core/sanskrit/transliterator';
import type { FieldOrigin } from '../../types/kosaTypes';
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

export interface SiddhamWordMeaningLabel {
  short: string;
  full: string;
}

const PAUSE_SEPARATOR_RE = /[𑗂𑗃|｜।॥,.;:!?]/;
const MAX_RUBY_PHONETIC_CACHE = 4096;
const rubyPhoneticCache = new Map<string, readonly SiddhamRubyPhoneticSegment[]>();
const aksharaDevaCache = new Map<string, string>();
const aksharaIpaCache = new Map<string, string>();

function resolveCachedDevanagari(iast: string): string {
  if (!iast) return '';
  const hit = aksharaDevaCache.get(iast);
  if (hit !== undefined) return hit;
  const out = iastToDevanagari(iast).trim();
  if (aksharaDevaCache.size >= MAX_RUBY_PHONETIC_CACHE) {
    const oldest = aksharaDevaCache.keys().next().value;
    if (typeof oldest === 'string') aksharaDevaCache.delete(oldest);
  }
  aksharaDevaCache.set(iast, out);
  return out;
}

function resolveCachedIpa(iast: string): string {
  if (!iast) return '';
  const hit = aksharaIpaCache.get(iast);
  if (hit !== undefined) return hit;
  const out = iastToIpa(iast).replace(/^\/+|\/+$/g, '').trim();
  if (aksharaIpaCache.size >= MAX_RUBY_PHONETIC_CACHE) {
    const oldest = aksharaIpaCache.keys().next().value;
    if (typeof oldest === 'string') aksharaIpaCache.delete(oldest);
  }
  aksharaIpaCache.set(iast, out);
  return out;
}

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
  /** Whether IAST `<rt>` is rendered for each Siddhaṃ akṣara */
  enabled: boolean;
  /** When true, ALL enabled layers (IAST, 拼读, 古汉, 天城, 音标, 释义) stack directly below Siddhaṃ */
  stackLayersBelow?: boolean;
  /** Optional: render shrunken Modern Mandarin phonetic (`拼读`) directly below each Siddhaṃ akṣara */
  showPhoneticSub?: boolean;
  /** Optional: render 1-to-1 Devanāgarī (`天城`) directly below each Siddhaṃ akṣara */
  showDevanagariSub?: boolean;
  /** Optional: render 1-to-1 IPA (`音标`) directly below each Siddhaṃ akṣara */
  showIpaSub?: boolean;
  /** Optional: per-akṣara aligned Classical Chinese (`古汉`) directly below each Siddhaṃ akṣara */
  aksharaClassicalSubs?: readonly string[];
  /** Optional: per-word concise Chinese meaning (`释义`) directly below each Siddhaṃ word */
  wordMeaningsZh?: readonly (SiddhamWordMeaningLabel | null)[];
  /** Optional: per-word concise English meaning directly below each Siddhaṃ word */
  wordMeaningsEn?: readonly (SiddhamWordMeaningLabel | null)[];
  /** Optional: per-akṣara mixed-origin provenance tags (`db-original` / `derived-reference`) */
  aksharaOrigins?: readonly FieldOrigin[];
  className?: string;
  /** Optional override for line-level upper-ascent tier */
  upperTier?: SiddhamUpperAscentTier;
}

const MAX_UNBREAKABLE_RUBY_WORD_AKSHARAS = 7;

/**
 * Splits any Siddhaṃ Unicode string into individual orthographic akṣaras and
 * renders aligned IAST, Modern Mandarin phonetics (`拼读`), Classical Chinese (`古汉`),
 * Devanāgarī (`天城`), IPA (`音标`), and per-word meanings (`释义`) directly attached
 * to their corresponding Siddhaṃ glyphs/words.
 */
export const SiddhamStringRuby: React.FC<SiddhamStringRubyProps> = React.memo(
  ({
    text,
    enabled,
    stackLayersBelow = false,
    showPhoneticSub = false,
    showDevanagariSub = false,
    showIpaSub = false,
    aksharaClassicalSubs,
    wordMeaningsZh,
    wordMeaningsEn,
    aksharaOrigins,
    className,
    upperTier,
  }) => {
    const hasClassicalSubs = Boolean(aksharaClassicalSubs && aksharaClassicalSubs.length > 0);
    const hasWordMeaningsZh = Boolean(wordMeaningsZh && wordMeaningsZh.some(Boolean));
    const hasWordMeaningsEn = Boolean(wordMeaningsEn && wordMeaningsEn.some(Boolean));
    const hasAnyWordMeaning = hasWordMeaningsZh || hasWordMeaningsEn;
    const useCellStack =
      stackLayersBelow ||
      showPhoneticSub ||
      showDevanagariSub ||
      showIpaSub ||
      hasClassicalSubs ||
      hasAnyWordMeaning;
    const hasAnyAnnotation =
      enabled ||
      showPhoneticSub ||
      showDevanagariSub ||
      showIpaSub ||
      hasClassicalSubs ||
      hasAnyWordMeaning;

    if (!hasAnyAnnotation || !text) {
      return <>{text}</>;
    }
    const segments: readonly (SiddhamIastRubySegment & { modernZh?: string })[] = showPhoneticSub
      ? annotateSiddhamStringWithRubyAndPhonetics(text)
      : annotateSiddhamStringWithIastRuby(text);
    if (segments.length === 0) {
      return <>{text}</>;
    }
    const resolvedTier = stackLayersBelow ? 'normal' : (upperTier ?? classifySiddhamUpperTier(text));
    const rubyClass = className ? `siddham-iast-ruby ${className}` : 'siddham-iast-ruby';

    const content: React.ReactNode[] = [];
    let idx = 0;
    let akGlobalIdx = 0;
    let wordRunIdx = 0;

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
          const curAkIdx = akGlobalIdx++;
          const origin = aksharaOrigins?.[curAkIdx];
          const originClass =
            origin === 'db-original'
              ? ' prov-seg-orig'
              : origin === 'derived-reference'
                ? ' prov-seg-ref'
                : '';

          if (useCellStack) {
            const subZh = showPhoneticSub ? ak.modernZh || '' : '';
            const classicalSub = hasClassicalSubs ? aksharaClassicalSubs?.[curAkIdx] || '' : '';
            const devaSub = showDevanagariSub ? resolveCachedDevanagari(ak.iast) : '';
            const ipaSub = showIpaSub ? resolveCachedIpa(ak.iast) : '';
            const cellClass = `siddham-ruby-cell${showPhoneticSub ? ' has-phonetic-sub' : ''}${
              stackLayersBelow ? ' is-under-stack' : ''
            }${!enabled ? ' is-phonetic-only-sub' : ''}${originClass}`;

            rubies.push(
              <span key={j} className={cellClass}>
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
                {classicalSub ? (
                  <span className="siddham-classical-sub" aria-hidden="true">
                    {classicalSub}
                  </span>
                ) : null}
                {devaSub ? (
                  <span className="siddham-devanagari-sub" aria-hidden="true">
                    {devaSub}
                  </span>
                ) : null}
                {ipaSub ? (
                  <span className="siddham-ipa-sub" aria-hidden="true">
                    {ipaSub}
                  </span>
                ) : null}
              </span>
            );
          } else {
            rubies.push(
              <ruby key={j} className={`${rubyClass}${originClass}`}>
                <span className="siddham-ruby-base">{ak.siddham}</span>
                <rt className="siddham-iast-rt">{ak.iast}</rt>
              </ruby>
            );
          }
        }

        const zhMeaning = hasWordMeaningsZh ? wordMeaningsZh?.[wordRunIdx] ?? null : null;
        const enMeaning = hasWordMeaningsEn ? wordMeaningsEn?.[wordRunIdx] ?? null : null;
        wordRunIdx++;

        if (zhMeaning || enMeaning) {
          const fullTooltip = [zhMeaning?.full, enMeaning?.full].filter(Boolean).join(' · ');
          content.push(
            <span
              key={`ws-${runStart}`}
              className={`siddham-word-stack${runLen > MAX_UNBREAKABLE_RUBY_WORD_AKSHARAS ? ' is-long-compound' : ''}`}
              title={fullTooltip || undefined}
            >
              <span className="siddham-word-ak-row">{rubies}</span>
              {zhMeaning ? (
                <span className="siddham-word-meaning-sub" title={zhMeaning.full}>
                  {zhMeaning.short}
                </span>
              ) : null}
              {enMeaning ? (
                <span className="siddham-word-meaning-en-sub" title={enMeaning.full}>
                  {enMeaning.short}
                </span>
              ) : null}
            </span>
          );
        } else if (runLen >= 2 && runLen <= MAX_UNBREAKABLE_RUBY_WORD_AKSHARAS) {
          content.push(
            <span key={`w-${runStart}`} className="siddham-ruby-word">
              {rubies}
            </span>
          );
        } else if (runLen > MAX_UNBREAKABLE_RUBY_WORD_AKSHARAS) {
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

