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

/**
 * Splits any Siddhaṃ Unicode string into individual orthographic akṣaras and
 * renders Pinyin-style IAST `<rt>` directly above each Siddhaṃ character.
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
    const content = segments.map((seg, idx) =>
      seg.kind === 'akshara' && seg.iast ? (
        <ruby key={idx} className={rubyClass}>
          <span className="siddham-ruby-base">{seg.siddham}</span>
          <rt className="siddham-iast-rt">{seg.iast}</rt>
        </ruby>
      ) : (
        <React.Fragment key={idx}>{seg.siddham}</React.Fragment>
      )
    );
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
