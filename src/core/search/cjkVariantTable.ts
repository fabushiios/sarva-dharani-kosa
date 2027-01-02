/**
 * src/core/search/cjkVariantTable.ts
 *
 * Lightweight Traditional/Simplified/Variant CJK folding table (`Unihan_Variants`, ~30 KB)
 * isolated from the 150 KB Mandarin phonetic fold table (`cjkPhoneticFold.ts`) so filename
 * sanitization and variant lookups never drag 150 KB of phonetic data into the initial bundle.
 */

import { CJK_VARIANT_GROUPS } from './generated/cjkVariantFold';

let variantBmp: Uint16Array | null = null;
let materializedVariantMap: Map<string, string> | null = null;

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

function materializeVariantMap(): Map<string, string> {
  if (materializedVariantMap) return materializedVariantMap;
  const bmp = getCjkVariantFoldBmp();
  const map = new Map<string, string>();
  for (let c = 0; c < 65536; c++) {
    const m = bmp[c];
    if (m) map.set(String.fromCharCode(c), String.fromCharCode(m));
  }
  materializedVariantMap = map;
  return map;
}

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

if (typeof globalThis !== 'undefined') {
  (globalThis as Record<string, unknown>).__SARVA_CJK_VARIANT_FOLD__ = CJK_VARIANT_FOLD;
}
