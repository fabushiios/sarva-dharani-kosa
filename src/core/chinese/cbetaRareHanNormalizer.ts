/**
 * src/core/chinese/cbetaRareHanNormalizer.ts
 *
 * Authoritative CBETA rare-to-standard Han variant normalizer (matching CBETA Online's
 * default 「通用字」 display policy).
 *
 * Replaces rare CBETA woodblock variant characters in CJK Extension A (`U+3400–U+4DBF`),
 * CJK Compatibility Ideographs (`U+F900–U+FAFF`), and Supplementary Planes 2–3
 * (`U+20000–U+323AF`, CJK Ext B–I + Compatibility Supplement) with their official single-BMP
 * CBETA standard character (e.g. `𪗇 → 臍`, `𢔌 → 俾`, `𦟛 → 傭`, `𦓷 → 耘`, `𤻲 → 療`,
 * `𡺲 → 峻`, `䟽 → 疏`) so scriptures render cleanly across every OS/font stack, display
 * complete Ruby pinyin, synthesize accurately in Han TTS, and align reliably in live
 * voice recitation.
 *
 * Fast-path: 99.9%+ of standard BMP strings hit the single regex pre-check and return
 * immediately with zero allocations.
 */
import { CBETA_RARE_HAN_NORM_PAIRS } from './generated/cbetaRareHanNormMap';

/**
 * Matches any UTF-16 code unit that could begin a mapped rare character:
 * - CJK Extension A: `U+3400–U+4DBF`
 * - CJK Compatibility Ideographs: `U+F900–U+FAFF`
 * - High surrogates for Unicode Planes 2–3 (`U+20000–U+33FFF`): `\uD840–\uD88F`
 */
const RARE_CBETA_HAN_PRECHECK_RE = /[\u3400-\u4DBF\uF900-\uFAFF\uD840-\uD88F]/;

let rareToNormMap: Map<string, string> | null = null;

function getRareToNormMap(): Map<string, string> {
  if (rareToNormMap) return rareToNormMap;
  const map = new Map<string, string>();
  const cps = Array.from(CBETA_RARE_HAN_NORM_PAIRS);
  for (let i = 0; i + 1 < cps.length; i += 2) {
    map.set(cps[i], cps[i + 1]);
  }
  rareToNormMap = map;
  return map;
}

/**
 * Looks up the official CBETA standard BMP character for a single rare CJK character,
 * or returns `undefined` if no authoritative mapping exists (or if the character is
 * an intentionally preserved esoteric dhāraṇī transliteration glyph).
 */
export function lookupCbetaRareHanNorm(ch: string): string | undefined {
  if (!ch || !RARE_CBETA_HAN_PRECHECK_RE.test(ch)) return undefined;
  return getRareToNormMap().get(ch);
}

/**
 * Normalizes rare CBETA woodblock variant characters (CJK Ext-A / Compat / Ext B–I)
 * inside Classical Chinese sutra prose & headings to their official CBETA standard BMP
 * characters (`通用字`). Leaves common BMP characters and unmapped esoteric glyphs intact.
 */
export function normalizeCbetaRareHanText(text: string): string {
  if (!text || !RARE_CBETA_HAN_PRECHECK_RE.test(text)) return text;
  const map = getRareToNormMap();
  let changed = false;
  let out = '';
  for (const ch of text) {
    const mapped = map.get(ch);
    if (mapped !== undefined) {
      out += mapped;
      changed = true;
    } else {
      out += ch;
    }
  }
  return changed ? out : text;
}
