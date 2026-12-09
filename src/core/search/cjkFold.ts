import { CJK_PHONETIC_GROUPS } from './generated/cjkPhoneticFold';
import { CJK_VARIANT_GROUPS } from './generated/cjkVariantFold';

// Sentinel in Uint16Array meaning "mapped to an astral (>0xFFFF) representative; check astral map"
const ASTRAL_REP_SENTINEL = 0xffff;

let variantBmp: Uint16Array | null = null;
let phoneticBmp: Uint16Array | null = null;
let phoneticAstral: Map<number, string> | null = null;
let phoneticBmpAstralRep: Map<number, string> | null = null;

/**
 * Lazily builds the flat BMP `Uint16Array(65536)` table for Traditional/Simplified/Variant CJK folding.
 * All 7,835 Unihan variant characters + Buddhist shinjitai overrides reside strictly in the BMP.
 * Zero `split('\n')`, zero `Array.from()`, zero intermediate string allocations (~0.2ms on first use).
 */
export function getCjkVariantFoldBmp(): Uint16Array {
  if (variantBmp) return variantBmp;
  const table = new Uint16Array(65536);
  const src = CJK_VARIANT_GROUPS;
  const len = src.length;
  let i = 0;

  while (i < len) {
    // Skip any empty lines
    let c = src.charCodeAt(i);
    if (c === 10) {
      i++;
      continue;
    }
    const rep = c;
    table[rep] = rep;
    i++;
    while (i < len) {
      c = src.charCodeAt(i);
      i++;
      if (c === 10) break;
      table[c] = rep;
    }
  }

  // Buddhist stone-carving & Japanese shinjitai variants absent from Unihan kSimplifiedVariant/kZVariant
  const extraPairs: ReadonlyArray<readonly [number, number]> = [
    [0x8535, 0x85cf], // 蔵 -> 藏
    [0x5fb3, 0x5fb7], // 徳 -> 德
    [0x9304, 0x5f55], // 錄 -> 录
    [0x7f65, 0x7f82], // 罥 -> 羂
  ];
  for (let p = 0; p < extraPairs.length; p++) {
    const variant = extraPairs[p][0];
    const target = extraPairs[p][1];
    const rep = table[target] || target;
    table[variant] = rep;
    if (!table[target]) {
      table[target] = rep;
    }
  }

  variantBmp = table;
  return table;
}

/**
 * Lazily builds the flat BMP `Uint16Array(65536)` table + astral codepoint map for Mandarin phonetic folding.
 * Zero `split('\n')`, zero `Array.from()`, ~2ms on first phonetic fold vs ~106ms eager Map at module boot.
 */
function ensurePhoneticTables(): {
  bmp: Uint16Array;
  astral: Map<number, string>;
  bmpAstralRep: Map<number, string>;
} {
  if (phoneticBmp && phoneticAstral && phoneticBmpAstralRep) {
    return { bmp: phoneticBmp, astral: phoneticAstral, bmpAstralRep: phoneticBmpAstralRep };
  }
  const bmp = new Uint16Array(65536);
  const astral = new Map<number, string>();
  const bmpAstralRep = new Map<number, string>();
  const src = CJK_PHONETIC_GROUPS;
  const len = src.length;
  let i = 0;

  while (i < len) {
    // Advance past "syllable:"
    while (i < len && src.charCodeAt(i) !== 58 /* ':' */) {
      if (src.charCodeAt(i) === 10) break;
      i++;
    }
    if (i >= len) break;
    if (src.charCodeAt(i) === 10) {
      i++;
      continue;
    }
    i++; // skip ':'
    if (i >= len || src.charCodeAt(i) === 10) {
      if (i < len) i++;
      continue;
    }

    const repCp = src.codePointAt(i)!;
    const repIsAstral = repCp > 0xffff;
    const repStr = String.fromCodePoint(repCp);
    i += repIsAstral ? 2 : 1;

    if (repIsAstral) {
      astral.set(repCp, repStr);
    } else {
      bmp[repCp] = repCp;
    }

    while (i < len) {
      const cu = src.charCodeAt(i);
      if (cu === 10) {
        i++;
        break;
      }
      if (cu >= 0xd800 && cu <= 0xdbff && i + 1 < len) {
        const cp = src.codePointAt(i)!;
        astral.set(cp, repStr);
        i += 2;
      } else {
        if (repIsAstral) {
          bmp[cu] = ASTRAL_REP_SENTINEL;
          bmpAstralRep.set(cu, repStr);
        } else {
          bmp[cu] = repCp;
        }
        i++;
      }
    }
  }

  phoneticBmp = bmp;
  phoneticAstral = astral;
  phoneticBmpAstralRep = bmpAstralRep;
  return { bmp, astral, bmpAstralRep };
}

export function getCjkPhoneticFoldBmp(): Uint16Array {
  return ensurePhoneticTables().bmp;
}

/**
 * Fast single-codepoint variant fold for BMP characters (returns original code if unmapped).
 */
export function foldCjkVariantCodePoint(cp: number): number {
  if (cp > 0xffff || cp < 0x2e80) return cp;
  const mapped = getCjkVariantFoldBmp()[cp];
  return mapped || cp;
}

/**
 * Fast single-codepoint phonetic fold (handles both BMP and astral CJK Ext-B..I).
 */
export function foldCjkPhoneticChar(ch: string): string {
  if (!ch) return ch;
  const { bmp, astral, bmpAstralRep } = ensurePhoneticTables();
  const c0 = ch.charCodeAt(0);
  if (c0 < 0x2e80) return ch;
  if (c0 >= 0xd800 && c0 <= 0xdbff && ch.length >= 2) {
    const cp = ch.codePointAt(0)!;
    return astral.get(cp) ?? ch;
  }
  const mapped = bmp[c0];
  if (mapped === 0 || mapped === c0) return ch;
  if (mapped === ASTRAL_REP_SENTINEL) return bmpAstralRep.get(c0) ?? ch;
  return String.fromCharCode(mapped);
}

const CHUNK_LEN = 4096;
const SCRATCH_CODES = new Array<number>(CHUNK_LEN);

function emitBmpFolded(text: string, firstDiff: number, bmp: Uint16Array): string {
  const len = text.length;
  if (len <= CHUNK_LEN) {
    for (let i = 0; i < firstDiff; i++) SCRATCH_CODES[i] = text.charCodeAt(i);
    for (let i = firstDiff; i < len; i++) {
      const c = text.charCodeAt(i);
      const m = c >= 0x2e80 ? bmp[c] : 0;
      SCRATCH_CODES[i] = m || c;
    }
    SCRATCH_CODES.length = len;
    const out = String.fromCharCode.apply(null, SCRATCH_CODES);
    SCRATCH_CODES.length = CHUNK_LEN;
    return out;
  }
  let res = firstDiff > 0 ? text.slice(0, firstDiff) : '';
  for (let start = firstDiff; start < len; start += CHUNK_LEN) {
    const end = start + CHUNK_LEN < len ? start + CHUNK_LEN : len;
    const chunkSize = end - start;
    for (let j = 0; j < chunkSize; j++) {
      const c = text.charCodeAt(start + j);
      const m = c >= 0x2e80 ? bmp[c] : 0;
      SCRATCH_CODES[j] = m || c;
    }
    SCRATCH_CODES.length = chunkSize;
    res += String.fromCharCode.apply(null, SCRATCH_CODES);
  }
  SCRATCH_CODES.length = CHUNK_LEN;
  return res;
}

/**
 * Zero-allocation fast-path Traditional/Simplified/Variant CJK folder.
 * Returns the original string untouched when no character needs folding.
 */
export function foldCjkVariant(text: string): string {
  if (!text) return text;
  const len = text.length;
  const bmp = getCjkVariantFoldBmp();

  // Fast scan: find first code unit that actually changes
  let firstDiff = -1;
  for (let i = 0; i < len; i++) {
    const c = text.charCodeAt(i);
    if (c >= 0x2e80) {
      const m = bmp[c];
      if (m !== 0 && m !== c) {
        firstDiff = i;
        break;
      }
    }
  }
  if (firstDiff === -1) return text;

  return emitBmpFolded(text, firstDiff, bmp);
}

/**
 * Zero-allocation fast-path Mandarin phonetic CJK folder (BMP + astral CJK Ext-B..I).
 * Returns the original string untouched when no character needs folding.
 */
export function foldCjkPhonetic(text: string): string {
  if (!text) return text;
  const len = text.length;
  const { bmp, astral, bmpAstralRep } = ensurePhoneticTables();

  let firstDiff = -1;
  let hasAstral = false;
  for (let i = 0; i < len; i++) {
    const c = text.charCodeAt(i);
    if (c < 0x2e80) continue;
    if (c >= 0xd800 && c <= 0xdbff && i + 1 < len) {
      const cp = text.codePointAt(i)!;
      const mapped = astral.get(cp);
      if (mapped !== undefined) {
        hasAstral = true;
        firstDiff = i;
        break;
      }
      i++;
      continue;
    }
    const m = bmp[c];
    if (m !== 0 && m !== c) {
      if (m === ASTRAL_REP_SENTINEL) hasAstral = true;
      firstDiff = i;
      break;
    }
  }
  if (firstDiff === -1) return text;

  if (!hasAstral) {
    // Verify remainder has no surrogate pairs or astral-rep sentinels
    let hitAstral = false;
    for (let i = firstDiff; i < len; i++) {
      const c = text.charCodeAt(i);
      if (c >= 0xd800 && c <= 0xdbff && i + 1 < len) {
        hitAstral = true;
        break;
      }
      if (c >= 0x2e80 && bmp[c] === ASTRAL_REP_SENTINEL) {
        hitAstral = true;
        break;
      }
    }
    if (!hitAstral) {
      return emitBmpFolded(text, firstDiff, bmp);
    }
  }

  // General UTF-16 + astral path
  let outStr = firstDiff > 0 ? text.slice(0, firstDiff) : '';
  for (let i = firstDiff; i < len; ) {
    const c = text.charCodeAt(i);
    if (c < 0x2e80) {
      outStr += text[i];
      i++;
      continue;
    }
    if (c >= 0xd800 && c <= 0xdbff && i + 1 < len) {
      const cp = text.codePointAt(i)!;
      outStr += astral.get(cp) ?? text.slice(i, i + 2);
      i += 2;
      continue;
    }
    const m = bmp[c];
    if (m === 0 || m === c) {
      outStr += text[i];
    } else if (m === ASTRAL_REP_SENTINEL) {
      outStr += bmpAstralRep.get(c) ?? text[i];
    } else {
      outStr += String.fromCharCode(m);
    }
    i++;
  }
  return outStr;
}

// Lazy Map-compatible proxies so existing consumers importing CJK_VARIANT_FOLD / CJK_PHONETIC_FOLD
// incur ZERO boot cost while `.get(ch)` / `.has(ch)` hit the O(1) Uint16Array directly.
let materializedVariantMap: Map<string, string> | null = null;
function materializeVariantMap(): Map<string, string> {
  if (materializedVariantMap) return materializedVariantMap;
  const bmp = getCjkVariantFoldBmp();
  const map = new Map<string, string>();
  for (let c = 0; c < 65536; c++) {
    if (bmp[c]) map.set(String.fromCharCode(c), String.fromCharCode(bmp[c]));
  }
  materializedVariantMap = map;
  return map;
}

let materializedPhoneticMap: Map<string, string> | null = null;
function materializePhoneticMap(): Map<string, string> {
  if (materializedPhoneticMap) return materializedPhoneticMap;
  const { bmp, astral, bmpAstralRep } = ensurePhoneticTables();
  const map = new Map<string, string>();
  for (let c = 0; c < 65536; c++) {
    const m = bmp[c];
    if (!m) continue;
    if (m === ASTRAL_REP_SENTINEL) {
      const s = bmpAstralRep.get(c);
      if (s) map.set(String.fromCharCode(c), s);
    } else {
      map.set(String.fromCharCode(c), String.fromCharCode(m));
    }
  }
  for (const [cp, rep] of astral.entries()) {
    map.set(String.fromCodePoint(cp), rep);
  }
  materializedPhoneticMap = map;
  return map;
}

/**
 * Character -> representative of its toneless Mandarin syllable (derived from Unicode Unihan).
 * Lazily backed by flat Uint16Array(65536) + astral map for 0ms module boot cost.
 */
export const CJK_PHONETIC_FOLD: Map<string, string> = new Proxy(new Map<string, string>(), {
  get(_target, prop) {
    if (prop === 'get') {
      return (ch: string): string | undefined => {
        if (!ch) return undefined;
        const { bmp, astral, bmpAstralRep } = ensurePhoneticTables();
        const c0 = ch.charCodeAt(0);
        if (ch.length === 1) {
          const m = bmp[c0];
          if (!m) return undefined;
          return m === ASTRAL_REP_SENTINEL ? bmpAstralRep.get(c0) : String.fromCharCode(m);
        }
        if (ch.length === 2 && c0 >= 0xd800 && c0 <= 0xdbff) {
          return astral.get(ch.codePointAt(0)!);
        }
        return undefined;
      };
    }
    if (prop === 'has') {
      return (ch: string): boolean => {
        if (!ch) return false;
        const { bmp, astral } = ensurePhoneticTables();
        const c0 = ch.charCodeAt(0);
        if (ch.length === 1) return bmp[c0] !== 0;
        if (ch.length === 2 && c0 >= 0xd800 && c0 <= 0xdbff) return astral.has(ch.codePointAt(0)!);
        return false;
      };
    }
    const real = materializePhoneticMap();
    const val = Reflect.get(real, prop, real);
    return typeof val === 'function' ? val.bind(real) : val;
  },
});

/**
 * Character -> canonical Traditional/Simplified/Variant representative (derived from Unihan_Variants).
 * Lazily backed by flat Uint16Array(65536) for 0ms module boot cost.
 */
export const CJK_VARIANT_FOLD: Map<string, string> = new Proxy(new Map<string, string>(), {
  get(_target, prop) {
    if (prop === 'get') {
      return (ch: string): string | undefined => {
        if (!ch || ch.length !== 1) return undefined;
        const m = getCjkVariantFoldBmp()[ch.charCodeAt(0)];
        return m ? String.fromCharCode(m) : undefined;
      };
    }
    if (prop === 'has') {
      return (ch: string): boolean => {
        if (!ch || ch.length !== 1) return false;
        return getCjkVariantFoldBmp()[ch.charCodeAt(0)] !== 0;
      };
    }
    const real = materializeVariantMap();
    const val = Reflect.get(real, prop, real);
    return typeof val === 'function' ? val.bind(real) : val;
  },
});

