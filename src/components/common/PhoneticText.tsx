import React from 'react';
import {
  parsePhoneticRichSegments,
  type PhoneticRichSegment,
} from '../../core/sanskrit/phoneticMapperCore';

interface PhoneticTextProps {
  text: string;
}

const MAX_PHONETIC_SEGMENTS_CACHE = 4096;
const phoneticSegmentsCache = new Map<string, readonly PhoneticRichSegment[]>();

function getCachedPhoneticSegments(text: string): readonly PhoneticRichSegment[] {
  const hit = phoneticSegmentsCache.get(text);
  if (hit) {
    return hit;
  }
  const parsed = parsePhoneticRichSegments(text);
  if (phoneticSegmentsCache.size >= MAX_PHONETIC_SEGMENTS_CACHE) {
    const oldestKey = phoneticSegmentsCache.keys().next().value;
    if (typeof oldestKey === 'string') {
      phoneticSegmentsCache.delete(oldestKey);
    }
  }
  phoneticSegmentsCache.set(text, parsed);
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

export const PhoneticText: React.FC<PhoneticTextProps> = React.memo(PhoneticTextInner);
