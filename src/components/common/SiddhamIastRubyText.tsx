import React from 'react';
import {
  annotateSiddhamStringWithIastRuby,
  classifySiddhamUpperTier,
  resolveSiddhamAksharaIastRuby,
  type SiddhamUpperAscentTier,
} from '../../core/sanskrit/translitPlaybackAlign';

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

export interface SiddhamStringRubyProps {
  text: string;
  enabled: boolean;
  className?: string;
  /** Optional override for line-level upper-ascent tier */
  upperTier?: SiddhamUpperAscentTier;
}

const MAX_UNBREAKABLE_RUBY_WORD_AKSHARAS = 7;

/**
 * Splits any Siddhaṃ Unicode string into individual orthographic akṣaras and
 * renders Pinyin-style IAST `<rt>` directly above each Siddhaṃ character.
 * Contiguous akṣara runs of normal Sanskrit word length (2–7 akṣaras) are grouped
 * inside `.siddham-ruby-word` (`white-space: nowrap`) so narrow drawers never orphan
 * a single syllable mid-word (e.g. `a` | `nā ga te`), while ultra-long samāsa
 * compounds (> 7 akṣaras) remain free to wrap without horizontal overflow.
 */
export const SiddhamStringRuby: React.FC<SiddhamStringRubyProps> = React.memo(
  ({ text, enabled, className, upperTier }) => {
    if (!enabled || !text) {
      return <>{text}</>;
    }
    const segments = annotateSiddhamStringWithIastRuby(text);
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
          rubies.push(
            <ruby key={j} className={rubyClass}>
              <span className="siddham-ruby-base">{ak.siddham}</span>
              <rt className="siddham-iast-rt">{ak.iast}</rt>
            </ruby>
          );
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
