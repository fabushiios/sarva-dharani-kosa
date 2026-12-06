import { CJK_PHONETIC_GROUPS } from './generated/cjkPhoneticFold';
import { CJK_VARIANT_GROUPS } from './generated/cjkVariantFold';

/**
 * Character -> representative of its toneless Mandarin syllable (derived from Unicode Unihan).
 * Used for phonetic dhāraṇī transliteration matching and fallback when literal match is absent.
 */
export const CJK_PHONETIC_FOLD: Map<string, string> = (() => {
  const map = new Map<string, string>();
  for (const line of CJK_PHONETIC_GROUPS.split('\n')) {
    const chars = Array.from(line.slice(line.indexOf(':') + 1));
    const rep = chars[0];
    for (const ch of chars) map.set(ch, rep);
  }
  return map;
})();

/**
 * Character -> canonical Traditional/Simplified/Variant representative (derived from Unihan_Variants).
 * Preserves exact lexical identity without collapsing distinct homophones (e.g. 地 != 德 != 的 != 帝).
 */
export const CJK_VARIANT_FOLD: Map<string, string> = (() => {
  const map = new Map<string, string>();
  for (const line of CJK_VARIANT_GROUPS.split('\n')) {
    if (!line) continue;
    const chars = Array.from(line);
    const rep = chars[0];
    for (const ch of chars) map.set(ch, rep);
  }
  // Buddhist stone-carving & Japanese shinjitai variants absent from Unihan kSimplifiedVariant/kZVariant
  const extraPairs: ReadonlyArray<readonly [string, string]> = [
    ['蔵', '藏'],
    ['徳', '德'],
    ['錄', '录'],
    ['罥', '羂'],
  ];
  for (const [variant, target] of extraPairs) {
    const rep = map.get(target) ?? target;
    map.set(variant, rep);
    if (!map.has(target)) {
      map.set(target, rep);
    }
  }
  return map;
})();

// Exact Unicode block coverage verified against all 7,835 variant & 44,355 phonetic Unihan keys (0 outside)
const HAS_CJK_RE = /[\u2E80-\u9FFF\uF900-\uFAFF\u{20000}-\u{323AF}]/u;
const CJK_CHAR_GLOBAL_RE = /[\u2E80-\u9FFF\uF900-\uFAFF\u{20000}-\u{323AF}]/gu;

export function foldCjkPhonetic(text: string): string {
  if (!text || !HAS_CJK_RE.test(text)) return text;
  return text.replace(CJK_CHAR_GLOBAL_RE, (ch) => CJK_PHONETIC_FOLD.get(ch) ?? ch);
}

export function foldCjkVariant(text: string): string {
  if (!text || !HAS_CJK_RE.test(text)) return text;
  return text.replace(CJK_CHAR_GLOBAL_RE, (ch) => CJK_VARIANT_FOLD.get(ch) ?? ch);
}
