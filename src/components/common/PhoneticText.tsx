import React from 'react';
import {
  parsePhoneticRichSegments,
  type PhoneticRichSegment,
} from '../../core/sanskrit/phoneticMapper';

interface PhoneticTextProps {
  text: string;
}

const PHONETIC_SEGMENT_CACHE = new Map<string, PhoneticRichSegment[]>();
const PHONETIC_CACHE_MAX = 2000;

function getCachedPhoneticSegments(text: string): PhoneticRichSegment[] {
  const cached = PHONETIC_SEGMENT_CACHE.get(text);
  if (cached) return cached;
  const parsed = parsePhoneticRichSegments(text);
  if (PHONETIC_SEGMENT_CACHE.size >= PHONETIC_CACHE_MAX) {
    const oldest = PHONETIC_SEGMENT_CACHE.keys().next().value;
    if (oldest !== undefined) PHONETIC_SEGMENT_CACHE.delete(oldest);
  }
  PHONETIC_SEGMENT_CACHE.set(text, parsed);
  return parsed;
}

/**
 * Renders modern Sino-Sanskrit phonetic notation with scholarly Śikṣā typography:
 * - Vowelless sub-syllabic segments (`₍赫₎` Visarga -ḥ, `₍尔₎` Virāma coda, `₍斯₎` conjunct onset)
 *   are rendered as typographic subscripts `<sub className="phon-sub">赫</sub>` without visible brackets.
 * - Optional parenthesized `(iast)` annotations are styled cleanly with `--font-iast`.
 */
const PhoneticTextInner: React.FC<PhoneticTextProps> = ({ text }) => {
  if (!text) return null;
  if (!text.includes('₍') && !text.includes('(')) {
    return <>{text}</>;
  }

  const segments = getCachedPhoneticSegments(text);
  return (
    <>
      {segments.map((seg, idx) => {
        if (seg.kind === 'sub') {
          return (
            <sub key={idx} className="phon-sub">
              {seg.text}
            </sub>
          );
        }
        if (seg.kind === 'iast') {
          return (
            <span key={idx} className="phon-iast-paren">
              {seg.text}
            </span>
          );
        }
        return <React.Fragment key={idx}>{seg.text}</React.Fragment>;
      })}
    </>
  );
};

export const PhoneticText = React.memo(PhoneticTextInner);
